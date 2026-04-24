# 05 — Testing

We don't have a formal pytest suite running in CI for this hackathon, so testing is a mix of cheap automated checks and a manual walkthrough.

## 1. Syntax / import sanity (cheap, run after code changes)

```bash
# Backend imports cleanly
docker compose exec backend python -c "
from src.domain.value_objects.attack_set import AttackSet, AttackSetSource
from src.infrastructure.persistence.models import AttackSetModel
from src.infrastructure.persistence.repos import SqlAttackSetRepo
from src.infrastructure.api.routes import attack_sets
from src.infrastructure.api.schemas import AttackSetResponse, AttackSetDetailResponse
print('OK')
"

# Backend boots without error
docker compose logs backend --tail 50 | grep -i "error\|traceback" || echo 'no boot errors'

# Frontend type-checks
docker compose exec frontend npx tsc --noEmit
```

If any of these fail, fix before moving on.

## 2. Repo round-trip (no API)

```bash
docker compose exec backend python -c "
from src.infrastructure.persistence.repos import SqlAttackSetRepo, SqlSettingsRepo
from src.domain.value_objects.attack_set import AttackSet, AttackSetSource

settings_id = SqlSettingsRepo().get_active().settings_id
repo = SqlAttackSetRepo()

s = AttackSet.new(settings_id=settings_id, name='unit-test set')
repo.save(s)
got = repo.get(s.set_id)
assert got is not None and got.name == 'unit-test set', 'round-trip failed'

repo.add_plan(s.set_id, 'fake-plan-id-1')
repo.add_plan(s.set_id, 'fake-plan-id-2')
repo.add_plan(s.set_id, 'fake-plan-id-1')   # duplicate \u2014 should be ignored
got = repo.get(s.set_id)
assert got.plan_ids == ['fake-plan-id-1', 'fake-plan-id-2'], f'membership wrong: {got.plan_ids}'

repo.remove_plan(s.set_id, 'fake-plan-id-1')
got = repo.get(s.set_id)
assert got.plan_ids == ['fake-plan-id-2'], f'remove failed: {got.plan_ids}'

repo.delete(s.set_id)
assert repo.get(s.set_id) is None, 'delete failed'
print('repo round-trip OK')
"
```

## 3. API smoke test

```bash
SET_ID=$(curl -s -X POST http://localhost:8000/api/v1/attack-sets \
  -H 'content-type: application/json' \
  -d '{"name": "api smoke", "description": "test", "tags": []}' | jq -r .set_id)
echo "created $SET_ID"

curl -s -X POST "http://localhost:8000/api/v1/attack-sets/$SET_ID/generate" \
  -H 'content-type: application/json' \
  -d '{"mode": "random", "count": 4, "seed": 42}' | jq '{plan_count, source, first_plan_name: .plans[0].name}'

curl -s "http://localhost:8000/api/v1/attack-sets" | jq '.sets[] | {set_id, name, plan_count}'

curl -s -X DELETE "http://localhost:8000/api/v1/attack-sets/$SET_ID" -w "%{http_code}\n"
```

Expected:
- `plan_count: 4`, `source: "random"`, a non-empty plan name
- the new set appears in the list
- delete returns 200 or 204

## 4. AI generation smoke (only if `ANTHROPIC_API_KEY` is set)

```bash
SET_ID=$(curl -s -X POST http://localhost:8000/api/v1/attack-sets \
  -H 'content-type: application/json' \
  -d '{"name": "ai test"}' | jq -r .set_id)

curl -s -X POST "http://localhost:8000/api/v1/attack-sets/$SET_ID/generate" \
  -H 'content-type: application/json' \
  -d '{"mode": "ai", "count": 2, "prompt": "Bomber wave on capital"}' \
  | jq '{plan_count, source, plans: [.plans[].name]}'
```

Expected: 2 plans with distinct names, `source: "ai_generated"`.

## 5. Migration script

```bash
docker compose exec backend python -m scripts.migrate_to_attack_sets
# Verify
curl -s http://localhost:8000/api/v1/attack-sets | jq '.sets | length, [.sets[].name]'
# Re-run \u2014 should be idempotent (count stays the same)
docker compose exec backend python -m scripts.migrate_to_attack_sets
curl -s http://localhost:8000/api/v1/attack-sets | jq '.sets | length'
```

## 6. Manual UI walkthrough

**Setup:** open `http://localhost:3000` in browser, devtools console open.

| Step | Action | Pass condition |
|---|---|---|
| 1 | Navigate to /attacks via nav | Page loads, lists backfilled sets |
| 2 | Click a collapsed set header | Expands, shows plan list |
| 3 | Click "+ NEW SET", enter name, CREATE | New set appears at top, auto-expanded |
| 4 | Pick "Random", count 6, seed 99, GENERATE | Spinner shows, then plans appear |
| 5 | Pick "AI", prompt "drone swarm at Nordvik", GENERATE INTO SET (count 2) | 2 AI plans appear; set source becomes MIXED |
| 6 | Click DEL on a single plan inside a set | Plan removed from set; plan still exists in API |
| 7 | Click DEL on a set, CONFIRM | Set vanishes; its plans still exist via /attack-plans |
| 8 | Navigate to /training | Set picker dropdown lists all sets |
| 9 | Pick a set, START TRAINING | Job starts and completes successfully |
| 10 | Reload page | All sets/plans persist (DB write worked) |

## 7. Regression checks

Walk through pre-existing flows to make sure Feature 1 didn't break them:

- [ ] `/evaluation`: pick a plan from the (still-existing) plan dropdown, run, replay loads.
- [ ] `/knowledge`: doctrine, patterns, playbooks, matches tabs all populate.
- [ ] `/settings`: list + activate + create still work.

## 8. Failure modes to verify gracefully

| Failure | Expected behavior |
|---|---|
| Generate with mode=ai but no `ANTHROPIC_API_KEY` | 500 with clear error message; UI shows the error |
| Generate with count=200 | 400 with "count too high" (cap at 50) |
| Delete a set that doesn't exist | 404 |
| Add a plan id that doesn't exist to a set | Allowed (plan ids are not foreign-keyed); shows as "missing" in detail hydration |
| Two browser tabs both expanding the same set | Both render; last write to set membership wins (acceptable for hackathon) |

## When all green

- Mark Feature 1 done in the rollout plan.
- Move to Feature 2 (Brains).
- Do NOT skip the manual UI walkthrough \u2014 backend tests passing while the UI is broken is the most common regression mode for this kind of work.
