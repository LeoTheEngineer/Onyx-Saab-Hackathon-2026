# 04 — Testing

## 1. Sanity imports

```bash
docker compose exec backend python -c "
from src.application.training_orchestrator import TrainingOrchestrator, TrainingSaveMode
from src.application.brain_service import build_scorecard
from src.infrastructure.api.routes import training
print('OK')
"

docker compose exec frontend npx tsc --noEmit
```

## 2. End-to-end: new_version mode

Preconditions: at least one Brain with \u22651 version, one Attack Set with \u22651 plan.

```bash
BRAIN_ID=$(curl -s http://localhost:8000/api/v1/brains | jq -r '.brains[0].brain_id')
SET_ID=$(curl -s http://localhost:8000/api/v1/attack-sets | jq -r '.sets[0].set_id')

BEFORE_VERSIONS=$(curl -s "http://localhost:8000/api/v1/brains/$BRAIN_ID" | jq .total_versions)
echo "Before: $BEFORE_VERSIONS versions"

JOB=$(curl -s -X POST http://localhost:8000/api/v1/training/train \
  -H 'content-type: application/json' \
  -d "{\"brain_id\": \"$BRAIN_ID\", \"attack_set_id\": \"$SET_ID\"}")
JOB_ID=$(echo $JOB | jq -r .job_id)
echo "Started job $JOB_ID"

# Poll
while true; do
  J=$(curl -s "http://localhost:8000/api/v1/training/jobs/$JOB_ID")
  S=$(echo $J | jq -r .status)
  P=$(echo $J | jq -r '"\(.progress_current)/\(.progress_total)"')
  echo "  $S  $P"
  [[ "$S" == "completed" || "$S" == "failed" ]] && break
  sleep 2
done

# Verify
AFTER_VERSIONS=$(curl -s "http://localhost:8000/api/v1/brains/$BRAIN_ID" | jq .total_versions)
echo "After: $AFTER_VERSIONS versions"
[[ "$AFTER_VERSIONS" -eq $((BEFORE_VERSIONS + 1)) ]] && echo 'OK' || echo 'BROKEN'

curl -s "http://localhost:8000/api/v1/training/jobs/$JOB_ID" | jq '{
  result_brain_version_id,
  wins: .result_summary.wins,
  total_matches: .result_summary.total_matches,
  doctrine_updates: .result_summary.doctrine_updates,
  save_mode
}'
```

Expected:
- `total_versions` goes up by 1.
- `result_brain_version_id` is a `bvr-*`.
- `save_mode: "new_version"`.

## 3. brain_version_id stamped on matches

```bash
JOB_ID=...   # from step 2
VERSION_ID=$(curl -s "http://localhost:8000/api/v1/training/jobs/$JOB_ID" | jq -r .result_brain_version_id)
curl -s "http://localhost:8000/api/v1/training/jobs/$JOB_ID" \
  | jq -r '.result_summary.matches_created[]' \
  | while read mid; do
      actual=$(curl -s "http://localhost:8000/api/v1/evaluation/matches/$mid" | jq -r .brain_version_id)
      [[ "$actual" == "$VERSION_ID" ]] && echo "$mid: OK" || echo "$mid: MISSING ($actual)"
    done
```

(If your evaluation/match detail endpoint has a different path, substitute it.)

## 4. Overwrite mode

```bash
BEFORE=$(curl -s "http://localhost:8000/api/v1/brains/$BRAIN_ID" | jq .total_versions)
ACTIVE_V=$(curl -s "http://localhost:8000/api/v1/brains/$BRAIN_ID" | jq -r .active_version_id)

curl -s -X POST http://localhost:8000/api/v1/training/train \
  -H 'content-type: application/json' \
  -d "{\"brain_id\": \"$BRAIN_ID\", \"attack_set_id\": \"$SET_ID\",
       \"save_mode\": \"overwrite\", \"source_version_id\": \"$ACTIVE_V\"}" | jq .job_id

# wait for completion...

AFTER=$(curl -s "http://localhost:8000/api/v1/brains/$BRAIN_ID" | jq .total_versions)
[[ "$BEFORE" == "$AFTER" ]] && echo "OK \u2014 no new version" || echo "BROKEN \u2014 version count changed"
```

## 5. Fork mode

```bash
curl -s -X POST http://localhost:8000/api/v1/training/train \
  -H 'content-type: application/json' \
  -d "{\"brain_id\": \"$BRAIN_ID\", \"attack_set_id\": \"$SET_ID\",
       \"save_mode\": \"fork_brain\",
       \"new_brain_name\": \"Forked Sentinel\"}" | jq .job_id

# wait...

# New brain should exist with parent_brain_id == BRAIN_ID
curl -s http://localhost:8000/api/v1/brains \
  | jq ".brains[] | select(.parent_brain_id == \"$BRAIN_ID\") | {name, total_versions}"
```

Expected: one entry, `total_versions: 1`.

## 6. Legacy endpoint still works

Hit the old `POST /api/v1/training/start` with a list of plan ids (bypassing brain/set entirely):

```bash
PLAN_IDS=$(curl -s http://localhost:8000/api/v1/attack-plans | jq -r '.plans[:2] | [.[].plan_id] | @json')
PLAYBOOK_ID=$(curl -s http://localhost:8000/api/v1/defense-playbooks | jq -r '.playbooks[0].playbook_id')

curl -s -X POST http://localhost:8000/api/v1/training/start \
  -H 'content-type: application/json' \
  -d "{\"attack_plan_ids\": $PLAN_IDS, \"defense_playbook_id\": \"$PLAYBOOK_ID\",
       \"extra_playbook_prompt\": \"\"}" | jq .job_id
```

Expected: returns `job_id`; job eventually completes. No crash, no regression from Feature 1's flow.

## 7. UI walkthrough

1. Open `/training` \u2192 Brain dropdown lists brains; Set dropdown lists sets.
2. Select a brain \u2192 Source version dropdown populates.
3. Select a set \u2192 submit button label reads `\u26a1 TRAIN <brain> \u2192 v<n> ON <k> PLANS`.
4. Click submit \u2192 Current Job card appears; progress bar fills in real-time.
5. On completion \u2192 Result card shows `v3 \u2192 v4`, wins delta, and a `VIEW NEW VERSION \u2192` link.
6. Click link \u2192 navigates to `/brains?id=...&v=...`; the new version is highlighted.
7. Switch save mode to "Overwrite" \u2192 submit label changes to "RETRAIN v3".
8. Switch save mode to "Fork as new brain" \u2192 new-name input appears; empty name blocks submit.
9. Refresh the page \u2192 Job history table shows the three completed jobs with brain/set/version columns.

## 8. Edge cases

| Scenario | Expected |
|---|---|
| Pick a brain with 0 versions | Source dropdown hidden; save mode forced to new_version |
| Pick an empty set | Submit disabled with "set has no plans" message |
| Overwrite + brain with no versions | Radio disabled |
| Fork + no name | Submit disabled |
| Network error mid-training | Job transitions to "failed"; UI shows the error text |
| Close the browser mid-training | Job continues; on reload, active_job_id lost but Job History shows it |

## 9. Regression set

- [ ] /attacks list + generator still work.
- [ ] /brains list + detail + activate/fork still work.
- [ ] /evaluation: pick a brain (Feature 2) \u2192 playbook auto-fills \u2192 run completes.
- [ ] /knowledge still loads without crashing.
- [ ] /settings still works.

## 10. Clean-up

There will now be a lot of BrainVersions from testing. If needed:

```bash
docker compose exec backend python -c "
from src.infrastructure.persistence.database import get_session
from src.infrastructure.persistence.models import BrainVersionModel
s = get_session()
# Example: delete versions created by a specific test brain
s.query(BrainVersionModel).filter(BrainVersionModel.brain_id.like('brn-test%')).delete(
    synchronize_session=False
)
s.commit()
s.close()
"
```

Don't do this on the hackathon demo DB without thinking twice.
