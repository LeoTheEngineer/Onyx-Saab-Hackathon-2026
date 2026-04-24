# 05 — Testing

## 1. Import / boot sanity

```bash
docker compose exec backend python -c "
from src.domain.value_objects.brain import Brain, BrainVersion, BrainStatus
from src.infrastructure.persistence.models import BrainModel, BrainVersionModel
from src.infrastructure.persistence.repos import SqlBrainRepo, SqlBrainVersionRepo
from src.infrastructure.api.routes import brains
from src.infrastructure.api.schemas import BrainResponse, BrainDetailResponse, BrainVersionResponse
from src.application.brain_service import build_scorecard
print('OK')
"

docker compose logs backend --tail 80 | grep -i 'error\|traceback' || echo 'no boot errors'

docker compose exec frontend npx tsc --noEmit
```

## 2. Repo round-trip

See the test snippet in `01-data-model.md` under "Test this layer." Rerun until green.

## 3. Migration dry-run check

Before running the migration, verify the expected shape:

```bash
docker compose exec backend python -c "
from src.infrastructure.persistence.repos import SqlSettingsRepo, SqlDefensePlaybookRepo
for s in SqlSettingsRepo().list_all():
    pbs = SqlDefensePlaybookRepo().list_by_settings(s.settings_id)
    print(f'{s.name}: {len(pbs)} playbooks')
"
```

Then run:

```bash
docker compose exec backend python -m scripts.migrate_to_brains
```

Verify counts match:

```bash
curl -s http://localhost:8000/api/v1/brains | jq '.brains | length'
curl -s http://localhost:8000/api/v1/brains | jq '[.brains[].total_versions] | add'
```

Total versions across all brains should equal total legacy playbooks across all settings.

## 4. Idempotency of migration

Run migration twice, confirm no duplicates:

```bash
docker compose exec backend python -m scripts.migrate_to_brains
BEFORE=$(curl -s http://localhost:8000/api/v1/brains | jq '[.brains[].total_versions] | add')
docker compose exec backend python -m scripts.migrate_to_brains
AFTER=$(curl -s http://localhost:8000/api/v1/brains | jq '[.brains[].total_versions] | add')
[[ "$BEFORE" == "$AFTER" ]] && echo 'idempotent OK' || echo 'DUPLICATED \u2014 investigate'
```

## 5. API smoke

```bash
# Create
BRAIN_ID=$(curl -s -X POST http://localhost:8000/api/v1/brains \
  -H 'content-type: application/json' \
  -d '{"name": "test brain"}' | jq -r .brain_id)

# List
curl -s http://localhost:8000/api/v1/brains | jq '.brains | map(.name)'

# Detail (empty brain \u2014 no versions)
curl -s "http://localhost:8000/api/v1/brains/$BRAIN_ID" \
  | jq '{name, total_versions, active_version_id, status}'

# Activate a missing version (should 404)
curl -s -o /dev/null -w "%{http_code}\n" \
  -X POST "http://localhost:8000/api/v1/brains/$BRAIN_ID/versions/bvr-nope/activate"

# Delete
curl -s -X DELETE "http://localhost:8000/api/v1/brains/$BRAIN_ID" | jq
```

Expected:
- `total_versions: 0`, `status: "empty"`.
- Missing-version activate returns 404.
- Delete returns `{"ok": true, "deleted_versions": 0}`.

## 6. Branch flow

Requires at least one brain with a version (so run migration first):

```bash
SRC_BRAIN=$(curl -s http://localhost:8000/api/v1/brains | jq -r '.brains[0].brain_id')
SRC_VERSION=$(curl -s "http://localhost:8000/api/v1/brains/$SRC_BRAIN" \
  | jq -r '.active_version_id')

curl -s -X POST http://localhost:8000/api/v1/brains/branch \
  -H 'content-type: application/json' \
  -d "{\"source_brain_id\": \"$SRC_BRAIN\", \"source_version_id\": \"$SRC_VERSION\",
       \"new_name\": \"Branched Brain\", \"new_description\": \"test branch\"}" \
  | jq '{brain_id, name, total_versions, parent_brain_id}'
```

Expected: `total_versions: 1`, `parent_brain_id` equals `$SRC_BRAIN`.

## 7. UI walkthrough

1. Load `/brains` \u2192 lists at least "Legacy Brain" after migration.
2. Click the brain \u2192 detail view opens with versions in chronological order.
3. Click an older version \u2192 right panel updates with that version's doctrine/playbook/matches.
4. Click "ACTIVATE" on an older version \u2192 badge moves, list sort updates on back-nav.
5. Click "FORK" \u2192 modal, enter name, submit \u2192 navigates to new brain detail.
6. Create a brand-new brain via the top-level "+ NEW BRAIN" form \u2192 appears with status=empty.
7. Delete a brain \u2192 inline confirm \u2192 returns to list, brain gone.
8. `/evaluation`: select the Legacy Brain \u2192 playbook dropdown auto-fills; run evaluation \u2192 same replay as before migration.

## 8. Regression set

- [ ] /attacks (Feature 1) still lists sets and generates plans.
- [ ] /training still runs a job with the (still-single-playbook-based) flow.
- [ ] /knowledge still shows doctrine, patterns, playbooks, matches.
- [ ] /settings still works.

## 9. Failure modes

| Scenario | Expected |
|---|---|
| Delete active version of a brain | 400 with "activate a different version first" |
| Delete a brain with versions | cascades; all versions deleted; playbooks and matches untouched |
| Activate a version from a different brain | 404 (sanity check in `set_active_version`) |
| Branch from non-existent version | 404 |
| Fresh DB (no pre-existing playbooks) | migration runs cleanly, creates 0 brains |
| Re-run migration after manual rename | brain keeps renamed state (migration should NOT overwrite existing name \u2014 verify) |

## Done

When all boxes check, mark Feature 2 complete. The system now has:
- Attack Sets as the unit of enemy scenarios (Feature 1).
- Brains + Versions as the unit of AI defenders (Feature 2).

Feature 3 rewrites Train to use both as its inputs.
