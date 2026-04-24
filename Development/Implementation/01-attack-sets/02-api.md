# 02 — API

## Schemas

Add to `backend/src/infrastructure/api/schemas.py`:

```python
class AttackSetResponse(BaseModel):
    set_id: str
    settings_id: str
    name: str
    description: str
    source: str
    plan_ids: list[str]
    plan_count: int
    tags: list[str]
    generator_prompt: str
    created_at: str


class AttackSetDetailResponse(AttackSetResponse):
    """Hydrated \u2014 includes the full AttackPlan objects, not just ids."""
    plans: list[AttackPlanResponse]


class AttackSetListResponse(BaseModel):
    sets: list[AttackSetResponse]


class CreateAttackSetRequest(BaseModel):
    name: str
    description: str = ""
    tags: list[str] = []


class UpdateAttackSetRequest(BaseModel):
    name: str | None = None
    description: str | None = None
    tags: list[str] | None = None


class GenerateIntoSetRequest(BaseModel):
    mode: Literal["random", "ai"]
    count: int = 8
    seed: int | None = None        # required for mode=random
    prompt: str | None = None      # required for mode=ai
```

## Routes

Create `backend/src/infrastructure/api/routes/attack_sets.py`. Follow the pattern of the existing `attack_plans.py` route file — same imports, same `APIRouter` style, same dependency injection via `Depends(get_kb)`.

### Route list

| Method | Path | Purpose |
|---|---|---|
| GET    | `/api/v1/attack-sets` | list sets for the active settings |
| POST   | `/api/v1/attack-sets` | create an empty set |
| GET    | `/api/v1/attack-sets/{set_id}` | detail, hydrated with plans |
| PATCH  | `/api/v1/attack-sets/{set_id}` | update name/description/tags |
| DELETE | `/api/v1/attack-sets/{set_id}` | delete set (plans remain) |
| POST   | `/api/v1/attack-sets/{set_id}/generate` | add N plans via random or AI |
| POST   | `/api/v1/attack-sets/{set_id}/plans/{plan_id}` | add an existing plan to the set |
| DELETE | `/api/v1/attack-sets/{set_id}/plans/{plan_id}` | remove plan from set |

### Key endpoint: generate-into-set

This replaces the current ad-hoc `/attack-plans/generate/random` and `/attack-plans/generate/ai` flow (see `frontend/src/app/training/page.tsx:159-180`). Those endpoints stay (don't break existing callers), but add this set-aware wrapper:

```python
@router.post("/attack-sets/{set_id}/generate", response_model=AttackSetDetailResponse)
def generate_into_set(
    set_id: str,
    body: GenerateIntoSetRequest,
    kb: KnowledgeBasePort = Depends(get_kb),
    llm: LLMAgentPort = Depends(get_llm),
) -> AttackSetDetailResponse:
    s = kb.attack_sets.get(set_id)
    if not s:
        raise HTTPException(404, f"attack set {set_id} not found")

    settings = kb.settings.get(s.settings_id)
    if not settings:
        raise HTTPException(500, "settings missing for set")

    if body.mode == "random":
        if body.seed is None:
            body.seed = int(datetime.now().timestamp()) % 100000
        plans = generate_random_attack_plans(
            settings=settings,
            count=body.count,
            seed=body.seed,
        )
    elif body.mode == "ai":
        if not body.prompt:
            raise HTTPException(400, "prompt required for mode=ai")
        # AI generation: one plan per call today. Fan out:
        plans = []
        for i in range(body.count):
            variation_prompt = (
                f"{body.prompt}\n\nVariation {i+1} of {body.count}: "
                f"make this meaningfully different from other variations."
            )
            plan = llm.generate_attack_plan(settings=settings, user_prompt=variation_prompt)
            plans.append(plan)
    else:
        raise HTTPException(400, f"unknown mode: {body.mode}")

    # Tag plans so we can trace set membership even if set is later deleted
    for p in plans:
        if f"set:{set_id}" not in p.tags:
            p.tags = list(p.tags) + [f"set:{set_id}"]
        kb.attack_plans.save(p)
        kb.attack_sets.add_plan(set_id, p.plan_id)

    # Update set source if it was previously a different generator
    s = kb.attack_sets.get(set_id)   # reload after mutations
    if s.source == AttackSetSource.MANUAL:
        s.source = AttackSetSource.RANDOM if body.mode == "random" else AttackSetSource.AI_GENERATED
    elif (
        (s.source == AttackSetSource.RANDOM and body.mode == "ai") or
        (s.source == AttackSetSource.AI_GENERATED and body.mode == "random")
    ):
        s.source = AttackSetSource.MIXED
    if body.mode == "ai" and not s.generator_prompt:
        s.generator_prompt = body.prompt
    kb.attack_sets.save(s)

    return _hydrate(s, kb)
```

### Hydration helper

```python
def _hydrate(s: AttackSet, kb: KnowledgeBasePort) -> AttackSetDetailResponse:
    plans = [kb.attack_plans.get(pid) for pid in s.plan_ids]
    plans = [p for p in plans if p is not None]  # skip dangling ids
    return AttackSetDetailResponse(
        set_id=s.set_id,
        settings_id=s.settings_id,
        name=s.name,
        description=s.description,
        source=s.source.value,
        plan_ids=s.plan_ids,
        plan_count=len(plans),
        tags=s.tags,
        generator_prompt=s.generator_prompt,
        created_at=s.created_at,
        plans=[_plan_to_response(p) for p in plans],
    )
```

Reuse the existing `_plan_to_response` helper from `attack_plans.py` — extract it to a shared module if it's private there.

## Wiring into main.py

Add the router import and include:

```python
from src.infrastructure.api.routes import attack_sets
# ...
app.include_router(attack_sets.router)
```

Follow the exact style already used for `attack_plans`, `training`, etc. in `backend/src/infrastructure/api/main.py`.

## Knowledge summary endpoint

The Overview page reads `GET /api/v1/knowledge/summary` (see `frontend/src/app/page.tsx:14-21`). Add `attack_sets` count to that response:

```python
# in knowledge.py route
counts = {
    "attack_plans": kb.attack_plans.count_by_settings(settings_id),
    "attack_sets": kb.attack_sets.count_by_settings(settings_id),   # NEW
    "attack_patterns": kb.attack_patterns.count_by_settings(settings_id),
    # ...
}
```

## Error handling

- 404 on unknown `set_id`
- 400 on invalid generate request (missing prompt for AI, count > 50, etc.)
- Cascade rule: **deleting a set does NOT delete its plans**. Plans outlive sets. Decision: plans are owned by settings, not sets; sets are mutable groupings.

## Frontend API client

Add to `frontend/src/lib/api.ts`:

```typescript
export interface AttackSet {
  set_id: string;
  settings_id: string;
  name: string;
  description: string;
  source: string;
  plan_ids: string[];
  plan_count: number;
  tags: string[];
  generator_prompt: string;
  created_at: string;
}

export interface AttackSetDetail extends AttackSet {
  plans: AttackPlan[];
}

export async function listAttackSets(): Promise<{ sets: AttackSet[] }> {
  const r = await fetch(`${API_BASE}/attack-sets`);
  if (!r.ok) throw new Error(await r.text());
  return r.json();
}

export async function getAttackSet(id: string): Promise<AttackSetDetail> {
  const r = await fetch(`${API_BASE}/attack-sets/${id}`);
  if (!r.ok) throw new Error(await r.text());
  return r.json();
}

export async function createAttackSet(body: {
  name: string; description?: string; tags?: string[];
}): Promise<AttackSet> {
  const r = await fetch(`${API_BASE}/attack-sets`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(await r.text());
  return r.json();
}

export async function deleteAttackSet(id: string): Promise<void> {
  const r = await fetch(`${API_BASE}/attack-sets/${id}`, { method: "DELETE" });
  if (!r.ok) throw new Error(await r.text());
}

export async function generateIntoSet(
  id: string,
  body: { mode: "random" | "ai"; count: number; seed?: number; prompt?: string },
): Promise<AttackSetDetail> {
  const r = await fetch(`${API_BASE}/attack-sets/${id}/generate`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(await r.text());
  return r.json();
}
```

## Smoke test

After wiring, confirm with curl (or the API docs at `http://localhost:8000/docs`):

```bash
# 1. create
SET_ID=$(curl -s -X POST http://localhost:8000/api/v1/attack-sets \
  -H 'content-type: application/json' \
  -d '{"name": "smoke test", "description": "", "tags": []}' | jq -r .set_id)

# 2. populate with random plans
curl -s -X POST "http://localhost:8000/api/v1/attack-sets/$SET_ID/generate" \
  -H 'content-type: application/json' \
  -d '{"mode": "random", "count": 4, "seed": 42}' | jq '.plan_count, .plans[0].name'

# 3. fetch
curl -s "http://localhost:8000/api/v1/attack-sets/$SET_ID" | jq '.plan_count'

# 4. clean up
curl -s -X DELETE "http://localhost:8000/api/v1/attack-sets/$SET_ID"
```

Expected: creation succeeds, `plan_count` = 4, deletion returns 204/200.
