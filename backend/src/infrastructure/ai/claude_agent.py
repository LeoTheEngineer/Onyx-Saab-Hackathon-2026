"""
Claude agent implementing LLMAgentPort. Handles:
- Prompt caching via anthropic-beta header
- JSON parse + repair retry
- Global concurrency limit (bounds in-flight requests across the whole app)
- Retry with exponential backoff on 429/5xx
"""

from __future__ import annotations

import asyncio
import json
import os
import random
import re

import httpx

from src.domain.ports.llm_agent import LLMAgentPort, LLMMessage, LLMResponse


ANTHROPIC_API_URL = "https://api.anthropic.com/v1/messages"
DEFAULT_MODEL = "claude-haiku-4-5-20251001"

# Bound concurrent requests so parallel generators + parallel match analyzers
# don't saturate the rate limit. Tune via ANTHROPIC_MAX_CONCURRENCY.
# 16 lets a 24-plan AI batch finish in 2 waves instead of 3 with the prior cap
# of 8; combined with shorter retries below this halves wall-clock on big jobs.
_MAX_CONCURRENCY = int(os.environ.get("ANTHROPIC_MAX_CONCURRENCY", "16"))
# Fewer retries with tighter backoff: a single transient 429 only costs ~3s
# instead of ~15s. Big batches drop a few plans rather than block on retries.
_DEFAULT_RETRIES = int(os.environ.get("ANTHROPIC_MAX_RETRIES", "2"))

# Created lazily so we bind to the active event loop at first use.
_semaphore: asyncio.Semaphore | None = None


def _get_semaphore() -> asyncio.Semaphore:
    global _semaphore
    if _semaphore is None:
        _semaphore = asyncio.Semaphore(_MAX_CONCURRENCY)
    return _semaphore


class ClaudeAgent(LLMAgentPort):
    def __init__(
        self,
        api_key: str | None = None,
        model: str | None = None,
        timeout_seconds: float = 120.0,
    ) -> None:
        self._api_key = api_key or os.environ.get("ANTHROPIC_API_KEY", "")
        self._model = model or os.environ.get("ANTHROPIC_MODEL", DEFAULT_MODEL)
        self._timeout = timeout_seconds

    async def call(
        self,
        system_prompt: str,
        messages: list[LLMMessage],
        max_tokens: int = 4096,
        temperature: float = 1.0,
        use_cache: bool = True,
        stream: bool = False,
    ) -> LLMResponse:
        if not self._api_key:
            raise ValueError("ANTHROPIC_API_KEY not set")

        payload = self._build_payload(
            system_prompt, messages, max_tokens, temperature, use_cache,
        )

        # Global concurrency cap so N parallel callers don't exceed rate limits.
        async with _get_semaphore():
            data = await self._post_with_retries(
                payload, headers=self._headers(use_cache),
            )
        return self._parse_response(data)

    async def _post_with_retries(self, payload: dict, headers: dict) -> dict:
        """POST to Anthropic with exponential backoff on 429 / 5xx."""
        last_err: str = ""
        async with httpx.AsyncClient(timeout=self._timeout) as client:
            for attempt in range(_DEFAULT_RETRIES + 1):
                try:
                    response = await client.post(
                        ANTHROPIC_API_URL, headers=headers, json=payload,
                    )
                except (httpx.ConnectError, httpx.ReadTimeout, httpx.RemoteProtocolError) as e:
                    last_err = f"network error: {e}"
                    if attempt >= _DEFAULT_RETRIES:
                        break
                    await asyncio.sleep(_backoff_seconds(attempt))
                    continue

                if response.status_code == 429 or response.status_code >= 500:
                    last_err = f"Anthropic API {response.status_code}: {response.text[:300]}"
                    if attempt >= _DEFAULT_RETRIES:
                        break
                    # Respect Retry-After when provided
                    ra = response.headers.get("retry-after")
                    try:
                        wait = float(ra) if ra is not None else _backoff_seconds(attempt)
                    except ValueError:
                        wait = _backoff_seconds(attempt)
                    await asyncio.sleep(wait)
                    continue

                if response.status_code >= 400:
                    # 4xx other than 429 — don't retry, surface the error
                    raise ValueError(
                        f"Anthropic API {response.status_code}: {response.text}"
                    )

                return response.json()

        raise ValueError(f"Anthropic API failed after retries: {last_err}")

    async def call_json(
        self,
        system_prompt: str,
        messages: list[LLMMessage],
        max_tokens: int = 4096,
        temperature: float = 1.0,
        use_cache: bool = True,
    ) -> tuple[dict, LLMResponse]:
        """Call, parse as JSON, retry once on failure with a repair prompt."""
        resp = await self.call(system_prompt, messages, max_tokens, temperature, use_cache)
        parsed = _try_extract_json(resp.content)
        if parsed is not None:
            return parsed, resp

        # Retry with repair instruction
        repair_messages = list(messages) + [
            LLMMessage(role="assistant", content=resp.content),
            LLMMessage(
                role="user",
                content=(
                    "Your last response was not valid JSON. "
                    "Respond again with ONLY the valid JSON object, no prose, no markdown fences."
                ),
            ),
        ]
        resp2 = await self.call(system_prompt, repair_messages, max_tokens, temperature, use_cache)
        parsed2 = _try_extract_json(resp2.content)
        if parsed2 is None:
            raise ValueError(f"LLM did not return valid JSON after retry: {resp2.content[:500]}")
        return parsed2, resp2

    # ==== Helpers ====

    def _headers(self, use_cache: bool) -> dict:
        h = {
            "x-api-key": self._api_key,
            "anthropic-version": "2023-06-01",
            "content-type": "application/json",
        }
        if use_cache:
            h["anthropic-beta"] = "prompt-caching-2024-07-31"
        return h

    def _build_payload(
        self,
        system_prompt: str,
        messages: list[LLMMessage],
        max_tokens: int,
        temperature: float,
        use_cache: bool,
    ) -> dict:
        # System prompt as cacheable block if caching enabled
        if use_cache and system_prompt:
            system_blocks = [
                {"type": "text", "text": system_prompt,
                 "cache_control": {"type": "ephemeral"}},
            ]
        else:
            system_blocks = system_prompt

        # Messages — support cache breakpoints on user/assistant messages
        built_messages = []
        for m in messages:
            if use_cache and m.cacheable:
                built_messages.append({
                    "role": m.role,
                    "content": [
                        {"type": "text", "text": m.content,
                         "cache_control": {"type": "ephemeral"}},
                    ],
                })
            else:
                built_messages.append({"role": m.role, "content": m.content})

        return {
            "model": self._model,
            "max_tokens": max_tokens,
            "temperature": temperature,
            "system": system_blocks,
            "messages": built_messages,
        }

    def _parse_response(self, data: dict) -> LLMResponse:
        content = ""
        for block in data.get("content", []):
            if block.get("type") == "text":
                content += block.get("text", "")
        usage = data.get("usage", {})
        return LLMResponse(
            content=content.strip(),
            input_tokens=usage.get("input_tokens", 0),
            output_tokens=usage.get("output_tokens", 0),
            cached_tokens=usage.get("cache_read_input_tokens", 0),
            stop_reason=data.get("stop_reason", ""),
            raw=data,
        )


def _backoff_seconds(attempt: int) -> float:
    """Exponential backoff with jitter: 1s, 2s (+/-20%) — capped at 4s."""
    base = min(2 ** attempt, 4)
    return base * (0.8 + 0.4 * random.random())


def _try_extract_json(text: str) -> dict | None:
    """
    Parse JSON from a response. Tolerates:
      - Markdown code fences (```json ... ``` or ``` ... ```)
      - TRUNCATED responses where the closing fence is missing because the
        model hit max_tokens mid-output (this was the dominant failure mode
        for AI batch generations: 7/10 attack plans cut off mid-actions).
      - Prose wrappers (model says "Here you go:" before the JSON).
      - Slightly malformed tail (trailing comma, unterminated string at the
        end of a truncated response): we attempt a balanced-bracket repair.
    """
    if not text:
        return None
    text = text.strip()

    # Strip markdown fences. First try matching a CLOSED fence (full
    # response). If that fails, the response is likely truncated — strip
    # the leading fence only and let the repair pass below try its luck.
    if text.startswith("```"):
        match = re.search(r"```(?:json)?\s*(.*?)\s*```", text, re.DOTALL)
        if match:
            text = match.group(1).strip()
        else:
            text = re.sub(r"^```(?:json)?\s*", "", text, flags=re.DOTALL).strip()
            # No closing fence present. Drop a stray trailing ``` if any.
            text = re.sub(r"\s*```\s*$", "", text).strip()

    # Try direct parse
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        pass

    # Find the first {...} block (largest brace match).
    brace_match = re.search(r"\{.*\}", text, re.DOTALL)
    if brace_match:
        candidate = brace_match.group(0)
        try:
            return json.loads(candidate)
        except json.JSONDecodeError:
            repaired = _repair_truncated_json(candidate)
            if repaired is not None:
                return repaired

    # No closing brace at all: the response was cut off before the model
    # could even balance its first object. Try repairing the raw text.
    if "{" in text:
        repaired = _repair_truncated_json(text[text.find("{") :])
        if repaired is not None:
            return repaired
    return None


def _repair_truncated_json(text: str) -> dict | None:
    """
    Best-effort repair for JSON that was truncated mid-output (max_tokens hit).
    Strategy: walk forward tracking string state and bracket depth, find the
    longest prefix ending at a "safe" boundary (after a complete object/array
    element), then append the missing closing brackets.

    Conservative — returns None when the repair would require guessing field
    values. Never raises.
    """
    in_string = False
    escape = False
    stack: list[str] = []
    last_safe_end = -1   # exclusive end of longest balanced/closeable prefix

    for i, ch in enumerate(text):
        if in_string:
            if escape:
                escape = False
            elif ch == "\\":
                escape = True
            elif ch == '"':
                in_string = False
                # End of a string literal — safe boundary if it's a value.
            continue

        if ch == '"':
            in_string = True
        elif ch in "{[":
            stack.append(ch)
        elif ch in "}]":
            if not stack:
                return None  # malformed beyond repair
            opener = stack.pop()
            if (opener == "{" and ch != "}") or (opener == "[" and ch != "]"):
                return None
            if not stack:
                # Top-level close — can't repair past this.
                last_safe_end = i + 1
                break
            last_safe_end = i + 1
        elif ch == "," and not in_string:
            # Comma at depth >= 1 marks the end of one element.
            last_safe_end = i

    if last_safe_end <= 0:
        return None

    prefix = text[:last_safe_end].rstrip().rstrip(",")
    # Re-scan the prefix to figure out what's still open.
    depth_stack: list[str] = []
    in_str = False
    esc = False
    for ch in prefix:
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
            continue
        if ch == '"':
            in_str = True
        elif ch in "{[":
            depth_stack.append(ch)
        elif ch in "}]":
            if depth_stack:
                depth_stack.pop()

    closer = ""
    for opener in reversed(depth_stack):
        closer += "}" if opener == "{" else "]"

    candidate = prefix + closer
    try:
        return json.loads(candidate)
    except json.JSONDecodeError:
        return None
