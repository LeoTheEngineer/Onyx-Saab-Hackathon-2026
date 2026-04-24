# 03 — Testing

## 1. Import sanity

```bash
docker compose exec backend python -c "
from src.application.progression_service import (
    progression_for_brain, compare_versions, leaderboard,
)
from src.infrastructure.api.routes import progression
print('OK')
"

docker compose exec frontend npx tsc --noEmit
```

## 2. Aggregation round-trip (synthetic data)

Skip if you already have real training data. Otherwise:

```bash
# Spin up 2-3 brains and train each on 1-2 attack sets (uses Feature 3 train endpoint)
BRAIN_ID=$(curl -s http://localhost:8000/api/v1/brains | jq -r '.brains[0].brain_id')
SET_ID=$(curl -s http://localhost:8000/api/v1/attack-sets | jq -r '.sets[0].set_id')

# Train twice in a row to create v2, v3 under the same brain
for i in 1 2; do
  JOB_ID=$(curl -s -X POST http://localhost:8000/api/v1/training/train \
    -H 'content-type: application/json' \
    -d "{\"brain_id\": \"$BRAIN_ID\", \"attack_set_id\": \"$SET_ID\"}" | jq -r .job_id)
  echo "started $JOB_ID"
  while true; do
    S=$(curl -s "http://localhost:8000/api/v1/training/jobs/$JOB_ID" | jq -r .status)
    [[ "$S" == "completed" || "$S" == "failed" ]] && break
    sleep 2
  done
done
```

## 3. Progression endpoint

```bash
curl -s "http://localhost:8000/api/v1/progression/brains/$BRAIN_ID" | jq '{
  brain_name,
  versions: [.versions[] | {v: .version_number, notes}],
  sets: [.attack_sets[] | .name],
  matrix_shape: [.matrix | to_entries[] | {version: .key, set_scorecards: (.value | keys)}]
}'
```

Expected: `versions` has 2\u20133 entries, `sets` at least one, `matrix` has a row per version with keys = set_ids + `__global__`.

## 4. Compare endpoint

```bash
V_IDS=$(curl -s "http://localhost:8000/api/v1/progression/brains/$BRAIN_ID" \
  | jq -r '.versions | map(.version_id) | join(",")')

curl -s "http://localhost:8000/api/v1/progression/compare?brain_version_ids=$V_IDS&attack_set_id=$SET_ID" \
  | jq '{
    set_name: .attack_set_name,
    rows: [.columns[] | {brain: .brain_name, v: .version_number, wins: .scorecard.wins, win_rate: .scorecard.win_rate}]
  }'
```

Expected: one row per version in the order given; `wins` and `win_rate` populated.

## 5. Leaderboard

```bash
curl -s http://localhost:8000/api/v1/progression/leaderboard \
  | jq '.rows[] | {brain_name, win_rate, best_version_number, matches}'
```

Expected: rows sorted by `win_rate` descending; only brains with at least one match appear.

## 6. UI walkthrough

1. Navigate to `/progression` \u2192 Per-Brain tab selected by default.
2. Dropdown lists every brain; select each one:
   - Chart renders lines for each attack set the brain has matches against, plus "All sets".
   - Over multiple training rounds, the line should trend upward if the brain is actually improving.
3. Change Metric dropdown to "Avg fitness" \u2192 Y axis rescales to 0\u2013100.
4. Change Metric to "Avg casualties" \u2192 Y axis rescales to a big number.
5. Click "Compare" tab \u2192 pick 2+ versions from different brains \u2192 bars render.
6. Click "Leaderboard" tab \u2192 table sorted by win rate.
7. Nav has PROGRESSION between BRAINS and EVALUATE.
8. Overview page has a "Best win rate" stat card showing the top row from the leaderboard.

## 7. Edge cases

| Scenario | Expected |
|---|---|
| Brain with 1 version | Chart shows single dot per series; no line |
| Brain with 0 matches | "not enough data yet" empty state |
| Set referenced in progression but deleted since | Skipped in the matrix (no row); chart still draws other sets |
| Two brains with identical win rates on leaderboard | Tie is fine \u2014 sort is stable so order is creation-time |
| Compare with only 1 version selected | Empty or warning \u2014 "pick at least 2 versions" |

## 8. Regression set

- [ ] /attacks, /brains, /training, /evaluation all still work.
- [ ] /knowledge still loads.
- [ ] Creating a new brain via /brains doesn't break /progression (just empty chart).
