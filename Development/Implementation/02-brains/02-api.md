# 02 — API

## Schemas

Add to `backend/src/infrastructure/api/schemas.py`:

```python
class BrainVersionResponse(BaseModel):
    version_id: str
    brain_id: str
    settings_id: str
    version_number: int
    playbook_id: str
    playbook_name: str                   # hydrated for display
    doctrine_entry_count: int            # hydrated; full list available via detail
    training_job_id: str | None
    parent_version_id: str | None
    notes: str
    scorecard: dict
    created_at: str


class BrainVersionDetailResponse(BrainVersionResponse):
    doctrine_entry_ids: list[str]
    doctrine_entries: list[DoctrineEntryResponse]
    playbook: DefensePlaybookResponse
    match_ids: list[str]


class BrainResponse(BaseModel):
    brain_id: str
    settings_id: str
    name: str
    description: str
    active_version_id: str | None
    active_version_number: int | None    # hydrated
    parent_brain_id: str | None
    parent_version_id: str | None
    status: str
    tags: list[str]
    total_versions: int
    best_win_rate: float | None          # across all versions \u2014 for quick ranking
    created_at: str


class BrainListResponse(BaseModel):
    brains: list[BrainResponse]


class BrainDetailResponse(BrainResponse):
    versions: list[BrainVersionResponse]
    active_version: BrainVersionDetailResponse | None


class CreateBrainRequest(BaseModel):
    name: str
    description: str = ""
    tags: list[str] = []


class UpdateBrainRequest(BaseModel):
    name: str | None = None
    description: str | None = None
    tags: list[str] | None = None
    status: Literal["active", "archived"] | None = None


class BranchBrainRequest(BaseModel):
    """Fork a specific version of a source brain into a brand new brain."""
    source_brain_id: str
    source_version_id: str
    new_name: str
    new_description: str = ""
```

## Routes

Create `backend/src/infrastructure/api/routes/brains.py`.

### Endpoint list

| Method | Path | Purpose |
|---|---|---|
| GET    | `/api/v1/brains` | list brains for active settings |
| POST   | `/api/v1/brains` | create empty brain |
| GET    | `/api/v1/brains/{brain_id}` | detail, hydrated with versions + active version |
| PATCH  | `/api/v1/brains/{brain_id}` | rename / re-describe / re-tag / archive |
| DELETE | `/api/v1/brains/{brain_id}` | delete brain AND all its versions (cascading) |
| POST   | `/api/v1/brains/branch` | fork a brain/version into a new brain |
| GET    | `/api/v1/brains/{brain_id}/versions` | list versions ascending |
| GET    | `/api/v1/brains/{brain_id}/versions/{version_id}` | version detail (doctrine entries + playbook + matches) |
| POST   | `/api/v1/brains/{brain_id}/versions/{version_id}/activate` | set this version as active |
| DELETE | `/api/v1/brains/{brain_id}/versions/{version_id}` | delete a version (only if not active) |

### Key endpoint bodies

#### Create brain

```python
@router.post("/brains", response_model=BrainResponse)
def create_brain(body: CreateBrainRequest, kb: KnowledgeBasePort = Depends(get_kb)) -> BrainResponse:
    settings = kb.settings.get_active()
    if not settings:
        raise HTTPException(400, "no active settings")
    b = Brain.new(settings_id=settings.settings_id, name=body.name, description=body.description)
    b.tags = body.tags
    kb.brains.save(b)
    return _brain_to_response(b, kb)
```

#### List

```python
@router.get("/brains", response_model=BrainListResponse)
def list_brains(
    include_archived: bool = False,
    kb: KnowledgeBasePort = Depends(get_kb),
) -> BrainListResponse:
    settings = kb.settings.get_active()
    if not settings:
        return BrainListResponse(brains=[])
    brains = kb.brains.list_by_settings(settings.settings_id, include_archived=include_archived)
    # Sort: active first, then most-recently-created
    brains.sort(key=lambda b: (b.status.value != "active", -_ts(b.created_at)))
    return BrainListResponse(brains=[_brain_to_response(b, kb) for b in brains])
```

Helper:

```python
def _brain_to_response(b: Brain, kb: KnowledgeBasePort) -> BrainResponse:
    versions = kb.brain_versions.list_by_brain(b.brain_id)
    active_v = kb.brain_versions.get(b.active_version_id) if b.active_version_id else None
    best_win_rate = None
    for v in versions:
        wr = v.scorecard.get("win_rate")
        if wr is not None and (best_win_rate is None or wr > best_win_rate):
            best_win_rate = wr
    return BrainResponse(
        brain_id=b.brain_id,
        settings_id=b.settings_id,
        name=b.name,
        description=b.description,
        active_version_id=b.active_version_id,
        active_version_number=active_v.version_number if active_v else None,
        parent_brain_id=b.parent_brain_id,
        parent_version_id=b.parent_version_id,
        status=b.status.value,
        tags=b.tags,
        total_versions=len(versions),
        best_win_rate=best_win_rate,
        created_at=b.created_at,
    )
```

#### Activate version

```python
@router.post("/brains/{brain_id}/versions/{version_id}/activate")
def activate_version(brain_id: str, version_id: str, kb: KnowledgeBasePort = Depends(get_kb)):
    if not kb.brains.set_active_version(brain_id, version_id):
        raise HTTPException(404, "brain or version not found, or version doesn't belong to this brain")
    return {"ok": True, "brain_id": brain_id, "active_version_id": version_id}
```

#### Branch

```python
@router.post("/brains/branch", response_model=BrainDetailResponse)
def branch_brain(body: BranchBrainRequest, kb: KnowledgeBasePort = Depends(get_kb)):
    src_brain = kb.brains.get(body.source_brain_id)
    src_version = kb.brain_versions.get(body.source_version_id)
    if not src_brain or not src_version or src_version.brain_id != src_brain.brain_id:
        raise HTTPException(404, "source brain or version not found")

    new_brain = Brain.new(
        settings_id=src_brain.settings_id,
        name=body.new_name,
        description=body.new_description,
        parent_brain_id=src_brain.brain_id,
        parent_version_id=src_version.version_id,
    )

    # Copy the source version as v1 of the new brain (same playbook + doctrine snapshot)
    new_version = BrainVersion.new(
        brain_id=new_brain.brain_id,
        settings_id=new_brain.settings_id,
        version_number=1,
        playbook_id=src_version.playbook_id,
        doctrine_entry_ids=list(src_version.doctrine_entry_ids),
        training_job_id=None,
        parent_version_id=src_version.version_id,    # cross-brain parent pointer
        notes=f"Branched from {src_brain.name} v{src_version.version_number}",
        scorecard={},   # fresh slate; user will retrain
    )
    new_brain.active_version_id = new_version.version_id
    new_brain.status = BrainStatus.ACTIVE

    kb.brains.save(new_brain)
    kb.brain_versions.save(new_version)
    return _brain_detail_response(new_brain, kb)
```

#### Version detail

```python
@router.get("/brains/{brain_id}/versions/{version_id}",
            response_model=BrainVersionDetailResponse)
def get_version_detail(brain_id: str, version_id: str, kb: KnowledgeBasePort = Depends(get_kb)):
    v = kb.brain_versions.get(version_id)
    if not v or v.brain_id != brain_id:
        raise HTTPException(404, "version not found")
    playbook = kb.defense_playbooks.get(v.playbook_id)
    if not playbook:
        raise HTTPException(500, f"playbook {v.playbook_id} referenced by version but missing")
    doctrine_entries = [kb.doctrine.get(eid) for eid in v.doctrine_entry_ids]
    doctrine_entries = [e for e in doctrine_entries if e is not None]
    matches = kb.match_results.list_by_playbook(v.playbook_id)   # scoped to this version via playbook
    return BrainVersionDetailResponse(
        **_version_to_response(v, kb).dict(),
        doctrine_entry_ids=v.doctrine_entry_ids,
        doctrine_entries=[_doctrine_to_response(e) for e in doctrine_entries],
        playbook=_playbook_to_response(playbook),
        match_ids=[m.match_id for m in matches],
    )
```

Note: `list_by_playbook` isn't unique-to-version (two versions could conceivably point at the same playbook after a no-op training). If that matters, filter by `brain_version_id` on the match row directly after Feature 3 starts writing that column.

### Cascade on delete

Deleting a brain deletes all its versions:

```python
@router.delete("/brains/{brain_id}")
def delete_brain(brain_id: str, kb: KnowledgeBasePort = Depends(get_kb)):
    versions = kb.brain_versions.list_by_brain(brain_id)
    for v in versions:
        kb.brain_versions.delete(v.version_id)
    if not kb.brains.delete(brain_id):
        raise HTTPException(404, "brain not found")
    return {"ok": True, "deleted_versions": len(versions)}
```

**Does NOT delete** the referenced playbooks or match results \u2014 those stay as history.

## Wiring into main.py

```python
from src.infrastructure.api.routes import brains
# ...
app.include_router(brains.router)
```

## Knowledge summary addition

Update `GET /api/v1/knowledge/summary` to include brain counts:

```python
counts["brains"] = kb.brains.count_by_settings(settings_id)
```

## Frontend API client

Add to `frontend/src/lib/api.ts`:

```typescript
export interface BrainScorecard {
  matches?: number;
  wins?: number;
  losses?: number;
  timeouts?: number;
  win_rate?: number;
  avg_fitness?: number;
  avg_casualties?: number;
  capital_survival_rate?: number;
}

export interface BrainVersion {
  version_id: string;
  brain_id: string;
  settings_id: string;
  version_number: number;
  playbook_id: string;
  playbook_name: string;
  doctrine_entry_count: number;
  training_job_id: string | null;
  parent_version_id: string | null;
  notes: string;
  scorecard: BrainScorecard;
  created_at: string;
}

export interface BrainVersionDetail extends BrainVersion {
  doctrine_entry_ids: string[];
  doctrine_entries: DoctrineEntry[];
  playbook: DefensePlaybook;
  match_ids: string[];
}

export interface Brain {
  brain_id: string;
  settings_id: string;
  name: string;
  description: string;
  active_version_id: string | null;
  active_version_number: number | null;
  parent_brain_id: string | null;
  parent_version_id: string | null;
  status: "active" | "empty" | "archived";
  tags: string[];
  total_versions: number;
  best_win_rate: number | null;
  created_at: string;
}

export interface BrainDetail extends Brain {
  versions: BrainVersion[];
  active_version: BrainVersionDetail | null;
}

export async function listBrains(includeArchived = false): Promise<{ brains: Brain[] }> {
  const q = includeArchived ? "?include_archived=true" : "";
  const r = await fetch(`${API_BASE}/brains${q}`);
  if (!r.ok) throw new Error(await r.text());
  return r.json();
}

export async function getBrain(id: string): Promise<BrainDetail> {
  const r = await fetch(`${API_BASE}/brains/${id}`);
  if (!r.ok) throw new Error(await r.text());
  return r.json();
}

export async function createBrain(body: {
  name: string; description?: string; tags?: string[];
}): Promise<Brain> {
  const r = await fetch(`${API_BASE}/brains`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(await r.text());
  return r.json();
}

export async function deleteBrain(id: string): Promise<void> {
  const r = await fetch(`${API_BASE}/brains/${id}`, { method: "DELETE" });
  if (!r.ok) throw new Error(await r.text());
}

export async function activateBrainVersion(brainId: string, versionId: string): Promise<void> {
  const r = await fetch(`${API_BASE}/brains/${brainId}/versions/${versionId}/activate`,
                        { method: "POST" });
  if (!r.ok) throw new Error(await r.text());
}

export async function getBrainVersion(
  brainId: string, versionId: string,
): Promise<BrainVersionDetail> {
  const r = await fetch(`${API_BASE}/brains/${brainId}/versions/${versionId}`);
  if (!r.ok) throw new Error(await r.text());
  return r.json();
}

export async function branchBrain(body: {
  source_brain_id: string;
  source_version_id: string;
  new_name: string;
  new_description?: string;
}): Promise<BrainDetail> {
  const r = await fetch(`${API_BASE}/brains/branch`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(await r.text());
  return r.json();
}
```

## Smoke test

```bash
BRAIN_ID=$(curl -s -X POST http://localhost:8000/api/v1/brains \
  -H 'content-type: application/json' \
  -d '{"name": "smoke brain", "description": "api test"}' | jq -r .brain_id)

curl -s http://localhost:8000/api/v1/brains | jq '.brains[] | {brain_id, name, total_versions, status}'
curl -s "http://localhost:8000/api/v1/brains/$BRAIN_ID" | jq '{name, total_versions, active_version}'
curl -s -X DELETE "http://localhost:8000/api/v1/brains/$BRAIN_ID" | jq
```

Expected: create → 200, list includes it with `total_versions=0` and `status=empty`, delete returns `{"ok": true, "deleted_versions": 0}`.
