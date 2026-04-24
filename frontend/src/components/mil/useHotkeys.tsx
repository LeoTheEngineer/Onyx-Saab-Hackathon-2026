"use client";

import { useEffect } from "react";

export type HotkeyHandler = (e: KeyboardEvent) => void;

/**
 * Attach keyboard shortcuts at document level. Each entry is [key, handler].
 * Key strings mirror KeyboardEvent.key (e.g. " " for space, "ArrowLeft").
 * Modifiers can be prefixed: "shift+ArrowLeft", "ctrl+k", "shift+?".
 * Handlers are skipped when focus is in an input/textarea/select/contenteditable,
 * unless `allowInEditable: true` is set.
 */
export function useHotkeys(
  bindings: Array<[string, HotkeyHandler]>,
  opts: { enabled?: boolean; allowInEditable?: boolean } = {},
) {
  const { enabled = true, allowInEditable = false } = opts;
  useEffect(() => {
    if (!enabled) return;
    const byKey = new Map<string, HotkeyHandler>();
    for (const [key, h] of bindings) byKey.set(normalize(key), h);

    const onKey = (e: KeyboardEvent) => {
      if (!allowInEditable) {
        const t = e.target as HTMLElement | null;
        if (t) {
          const tag = t.tagName;
          if (
            tag === "INPUT" ||
            tag === "TEXTAREA" ||
            tag === "SELECT" ||
            t.isContentEditable
          ) {
            return;
          }
        }
      }
      const k = keyFromEvent(e);
      const h = byKey.get(k);
      if (h) {
        h(e);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, allowInEditable, JSON.stringify(bindings.map(([k]) => k))]);
}

function normalize(spec: string): string {
  const parts = spec.split("+").map((p) => p.trim().toLowerCase());
  const key = parts.pop() ?? "";
  const mods = new Set(parts);
  return `${mods.has("ctrl") ? "c" : ""}${mods.has("shift") ? "s" : ""}${mods.has("alt") ? "a" : ""}|${keyName(key)}`;
}

function keyFromEvent(e: KeyboardEvent): string {
  return `${e.ctrlKey || e.metaKey ? "c" : ""}${e.shiftKey ? "s" : ""}${e.altKey ? "a" : ""}|${keyName(e.key.toLowerCase())}`;
}

function keyName(k: string): string {
  // Normalize a few common aliases
  if (k === " ") return "space";
  if (k === "arrowleft") return "left";
  if (k === "arrowright") return "right";
  if (k === "arrowup") return "up";
  if (k === "arrowdown") return "down";
  return k;
}
