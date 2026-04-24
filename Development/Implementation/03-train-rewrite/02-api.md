# 02 — API

## Schemas

Add to `backend/src/infrastructure/api/schemas.py`:

```python
class TrainRequest(BaseModel):
    brain_id: str
    attack_set_id: str
    save_mode: Literal["new_version", "overwrite", "fork_brain"] = "new_version"
    source_version_id: str | None = None
    new_brain_name: str | None = None
    extra_playbook_prompt: str = ""


class TrainResponse(BaseModel):
    job_id: str
    brain_id: str
    attack_set_id: str
    save_mode: str
    progress_total: int


class TrainingJobDetail(BaseModel):
    job_id: str
    settings_id: str
    status: str
    progress_current: int
    progress_total: int
    started_at: str
    completed_at: str | None
    error: str | None
    # Brain/Set context (nullable for legacy jobs)
    brain_id: str | None
    attack_set_id: str | None
    source_version_id: str | None
    result_brain_version_id: str | None
    save_mode: str | None
    result_summary: dict | None
```

## Routes

Extend `backend/src/infrastructure/api/routes/training.py` with a new endpoint. Keep the legacy endpoint in place \u2014 it's used by the minimally-updated Training page from Feature 1.

```python
@router.post("/training/train", response_model=TrainResponse)
def train(
    body: TrainRequest,
    kb: KnowledgeBasePort = Depends(get_kb),
    orchestrator: TrainingOrchestrator = Depends(get_orchestrator),
) -> TrainResponse:
    settings = kb.settings.get_active()
    if not settings:
        raise HTTPException(400, "no active settings")
    try:
        job_id = orchestrator.start_job(
            settings=settings,
            brain_id=body.brain_id,
            attack_set_id=body.attack_set_id,
            save_mode=TrainingSaveMode(body.save_mode),
            source_version_id=body.source_version_id,
            new_brain_name=body.new_brain_name,
            extra_playbook_prompt=body.extra_playbook_prompt,
        )
    except ValueError as e:
        raise HTTPException(400, str(e))

    job = orchestrator.get_job_status(job_id)
    return TrainResponse(
        job_id=job_id,
        brain_id=body.brain_id,
        attack_set_id=body.attack_set_id,
        save_mode=body.save_mode,
        progress_total=job["progress_total"] if job else 0,
    )
```

### Job detail endpoint

Update the existing `GET /api/v1/training/jobs/{job_id}` to return the new fields. The orchestrator's `get_job_status` already includes them; just mirror them in the response:

```python
@router.get("/training/jobs/{job_id}", response_model=TrainingJobDetail)
def get_job(
    job_id: str,
    orchestrator: TrainingOrchestrator = Depends(get_orchestrator),
) -> TrainingJobDetail:
    job = orchestrator.get_job_status(job_id)
    if not job:
        raise HTTPException(404, "job not found")
    return TrainingJobDetail(**job)
```

### Legacy endpoint \u2014 keep and delegate

The current `POST /api/v1/training/start` (the one Feature 1's training page calls) should keep working. It calls `orchestrator.start_legacy_job(...)` which internally does the same work but does **not** create a BrainVersion. Mark the route with a deprecation note:

```python
@router.post("/training/start", deprecated=True)
def start_training_legacy(body: StartTrainingRequest, ...):
    # ... unchanged body, calls start_legacy_job
    pass
```

## Frontend API client

Add to `frontend/src/lib/api.ts`:

```typescript
export type SaveMode = "new_version" | "overwrite" | "fork_brain";

export interface TrainRequest {
  brain_id: string;
  attack_set_id: string;
  save_mode?: SaveMode;
  source_version_id?: string;
  new_brain_name?: string;
  extra_playbook_prompt?: string;
}

export interface TrainResponse {
  job_id: string;
  brain_id: string;
  attack_set_id: string;
  save_mode: SaveMode;
  progress_total: number;
}

export interface TrainingJobDetail {
  job_id: string;
  settings_id: string;
  status: "pending" | "running" | "completed" | "failed";
  progress_current: number;
  progress_total: number;
  started_at: string;
  completed_at: string | null;
  error: string | null;
  brain_id: string | null;
  attack_set_id: string | null;
  source_version_id: string | null;
  result_brain_version_id: string | null;
  save_mode: SaveMode | null;
  result_summary: Record<string, unknown> | null;
}

export async function train(body: TrainRequest): Promise<TrainResponse> {
  const r = await fetch(`${API_BASE}/training/train`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(await r.text());
  return r.json();
}

export async function getTrainingJobDetail(jobId: string): Promise<TrainingJobDetail> {
  const r = await fetch(`${API_BASE}/training/jobs/${jobId}`);
  if (!r.ok) throw new Error(await r.text());
  return r.json();
}
```

## Smoke test

Needs at least one Brain (from Feature 2 migration) and one Attack Set (from Feature 1):

```bash
BRAIN_ID=$(curl -s http://localhost:8000/api/v1/brains | jq -r '.brains[0].brain_id')
SET_ID=$(curl -s http://localhost:8000/api/v1/attack-sets | jq -r '.sets[0].set_id')

JOB_ID=$(curl -s -X POST http://localhost:8000/api/v1/training/train \
  -H 'content-type: application/json' \
  -d "{\"brain_id\": \"$BRAIN_ID\", \"attack_set_id\": \"$SET_ID\", \"save_mode\": \"new_version\"}" \
  | jq -r .job_id)

echo "waiting on $JOB_ID"
while true; do
  STATUS=$(curl -s "http://localhost:8000/api/v1/training/jobs/$JOB_ID" | jq -r .status)
  echo "  $STATUS"
  [[ "$STATUS" == "completed" || "$STATUS" == "failed" ]] && break
  sleep 2
done

curl -s "http://localhost:8000/api/v1/training/jobs/$JOB_ID" | jq '{
  status,
  result_brain_version_id,
  wins: .result_summary.wins,
  losses: .result_summary.losses,
  doctrine_updates: .result_summary.doctrine_updates
}'

# Verify new version appeared
curl -s "http://localhost:8000/api/v1/brains/$BRAIN_ID" | jq '{
  total_versions, active_version_id
}'
```

Expected: job completes, `result_brain_version_id` is a `bvr-*`, brain's `total_versions` incremented.

## Fork mode smoke

```bash
curl -s -X POST http://localhost:8000/api/v1/training/train \
  -H 'content-type: application/json' \
  -d "{
    \"brain_id\": \"$BRAIN_ID\",
    \"attack_set_id\": \"$SET_ID\",
    \"save_mode\": \"fork_brain\",
    \"new_brain_name\": \"Fork test\"
  }" | jq
```

Expected: job starts; on completion, a new brain with `parent_brain_id == BRAIN_ID` exists with 1 version.

## Overwrite mode smoke

Use the active version of an existing brain:

```bash
VERSION_ID=$(curl -s "http://localhost:8000/api/v1/brains/$BRAIN_ID" | jq -r .active_version_id)
BEFORE_COUNT=$(curl -s "http://localhost:8000/api/v1/brains/$BRAIN_ID" | jq .total_versions)

curl -s -X POST http://localhost:8000/api/v1/training/train \
  -H 'content-type: application/json' \
  -d "{\"brain_id\": \"$BRAIN_ID\", \"attack_set_id\": \"$SET_ID\",
       \"save_mode\": \"overwrite\", \"source_version_id\": \"$VERSION_ID\"}" | jq .job_id

# ... wait for completion ...

AFTER_COUNT=$(curl -s "http://localhost:8000/api/v1/brains/$BRAIN_ID" | jq .total_versions)
[[ "$BEFORE_COUNT" == "$AFTER_COUNT" ]] && echo "overwrite OK (no new version)" || echo "overwrite BROKEN"
```
