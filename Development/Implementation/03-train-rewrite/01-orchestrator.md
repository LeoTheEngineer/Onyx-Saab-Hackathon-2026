# 01 — Orchestrator

## Goal

Reshape `backend/src/application/training_orchestrator.py` so that a job is about **a Brain and an Attack Set**, not a bag of plan ids and a playbook.

## New training job config

Extend `TrainingJobModel` in `backend/src/infrastructure/persistence/models.py`:

```python
class TrainingJobModel(DBBase):
    __tablename__ = "training_jobs"
    job_id = Column(String, primary_key=True)
    settings_id = Column(String, nullable=False, index=True)
    status = Column(String, nullable=False)
    progress_current = Column(Integer, default=0)
    progress_total = Column(Integer, default=0)
    config_json = Column(Text, nullable=False)
    result_summary_json = Column(Text, nullable=True)
    started_at = Column(String, nullable=False)
    completed_at = Column(String, nullable=True)
    error_message = Column(Text, nullable=True)
    # NEW columns (all nullable so pre-existing rows still load)
    brain_id = Column(String, nullable=True, index=True)
    source_version_id = Column(String, nullable=True)
    attack_set_id = Column(String, nullable=True, index=True)
    result_brain_version_id = Column(String, nullable=True, index=True)
    save_mode = Column(String, nullable=True)       # "new_version" | "overwrite" | "fork_brain"
```

SQLite will add these as nullable columns automatically on startup via `create_all`.

## Save modes

```python
from enum import Enum

class TrainingSaveMode(str, Enum):
    NEW_VERSION = "new_version"
    OVERWRITE = "overwrite"
    FORK_BRAIN = "fork_brain"
```

Put this in `backend/src/application/training_orchestrator.py` alongside the existing dataclasses.

## New `start_job` signature

```python
def start_job(
    self,
    settings: Settings,
    brain_id: str,
    attack_set_id: str,
    *,
    save_mode: TrainingSaveMode = TrainingSaveMode.NEW_VERSION,
    source_version_id: str | None = None,   # if None, use brain.active_version_id
    new_brain_name: str | None = None,      # required when save_mode == FORK_BRAIN
    extra_playbook_prompt: str = "",
) -> str:
```

Validation at job start (raise `ValueError` \u2014 routes translate to HTTP 400/404):

```python
brain = self._kb.brains.get(brain_id)
if not brain:
    raise ValueError(f"brain {brain_id} not found")

attack_set = self._kb.attack_sets.get(attack_set_id)
if not attack_set:
    raise ValueError(f"attack set {attack_set_id} not found")
if not attack_set.plan_ids:
    raise ValueError(f"attack set {attack_set_id} is empty")

if save_mode == TrainingSaveMode.OVERWRITE and not source_version_id and not brain.active_version_id:
    raise ValueError("overwrite mode requires an existing version on the brain")

if save_mode == TrainingSaveMode.FORK_BRAIN and not new_brain_name:
    raise ValueError("fork_brain mode requires new_brain_name")

effective_source_version_id = source_version_id or brain.active_version_id
```

Persist these into `config_json` so `_run_job` can read them without re-parsing arguments:

```python
config = {
    "settings_id": settings.settings_id,
    "brain_id": brain_id,
    "attack_set_id": attack_set_id,
    "save_mode": save_mode.value,
    "source_version_id": effective_source_version_id,
    "new_brain_name": new_brain_name,
    "extra_playbook_prompt": extra_playbook_prompt,
    # Resolved at start for determinism; re-resolving later could shift if set mutates
    "attack_plan_ids": list(attack_set.plan_ids),
}
```

Also write the new columns on `TrainingJobModel` insert:

```python
session.add(TrainingJobModel(
    ...,
    brain_id=brain_id,
    source_version_id=effective_source_version_id,
    attack_set_id=attack_set_id,
    save_mode=save_mode.value,
    progress_total=len(attack_set.plan_ids),
))
```

## `_run_job` rewrite

Sketch:

```python
async def _run_job(self, job_id: str, settings: Settings, config: dict) -> None:
    self._update_job_status(job_id, status="running")
    try:
        brain_id = config["brain_id"]
        save_mode = TrainingSaveMode(config["save_mode"])
        source_version_id: str | None = config.get("source_version_id")

        brain = self._kb.brains.get(brain_id)
        source_version = (
            self._kb.brain_versions.get(source_version_id)
            if source_version_id else None
        )

        # 1. Resolve or generate the playbook for this run
        source_playbook = None
        if source_version:
            source_playbook = self._kb.defense_playbooks.get(source_version.playbook_id)

        # Generate a new playbook from current doctrine. Always new playbook row;
        # save_mode controls whether it lives on the source version or a fresh one.
        new_playbook = await self._pb_gen.generate(
            settings,
            self._kb.doctrine.list_active(settings.settings_id),
            [],
            config.get("extra_playbook_prompt", ""),
        )
        if source_playbook and save_mode == TrainingSaveMode.OVERWRITE:
            # Overwrite: keep the original playbook_id, but refresh contents
            new_playbook.playbook_id = source_playbook.playbook_id
            new_playbook.parent_playbook_id = source_playbook.parent_playbook_id
        elif source_playbook:
            new_playbook.parent_playbook_id = source_playbook.playbook_id
        self._kb.defense_playbooks.save(new_playbook)

        # 2. Load plans from the set snapshot
        plans = [self._kb.attack_plans.get(pid) for pid in config["attack_plan_ids"]]
        plans = [p for p in plans if p is not None]
        if not plans:
            raise ValueError("attack set resolved to no plans")

        # 3. Run simulations in parallel (unchanged from current code)
        loop = asyncio.get_running_loop()
        max_workers = max(1, (os.cpu_count() or 4) - 1)
        sim_args = [(settings, p, new_playbook) for p in plans]
        plan_by_match_id: dict[str, object] = {}
        matches: list[MatchResult] = []

        with ProcessPoolExecutor(max_workers=max_workers) as pool:
            futures = [loop.run_in_executor(pool, _run_one_sim, a) for a in sim_args]
            for i, fut in enumerate(futures):
                m: MatchResult = await fut
                plan_by_match_id[m.match_id] = plans[i]
                matches.append(m)
                self._update_job_status(job_id, progress_current=i + 1)

        # 4. LLM analysis (unchanged)
        takeaways_collected: list[tuple[str, AITakeaway]] = []
        async def _analyze(match, plan):
            try:
                analysis, takeaways = await self._analyzer.analyze(
                    match, plan.name, new_playbook.name
                )
                match.ai_analysis_text = analysis
                match.ai_takeaways = takeaways
                match.analysis_completed_at = _now()
                for t in takeaways:
                    takeaways_collected.append((match.match_id, t))
            except Exception as e:
                match.ai_analysis_text = f"[Analysis failed: {e}]"

        await asyncio.gather(*[_analyze(m, plan_by_match_id[m.match_id]) for m in matches])

        # 5. Synthesize doctrine updates
        doctrine_updates = {}
        try:
            existing_doctrine = self._kb.doctrine.list_active(settings.settings_id)
            doctrine_updates = await self._synth.synthesize(
                settings_id=settings.settings_id,
                existing_doctrine=existing_doctrine,
                recent_takeaways=takeaways_collected[:50],
            )
            self._apply_doctrine_updates(settings.settings_id, doctrine_updates)
        except Exception as e:
            doctrine_updates = {"error": str(e)}

        # 6. Resolve target brain version (this is the NEW part)
        from src.application.brain_service import build_scorecard
        scorecard = build_scorecard(matches)
        doctrine_ids_now = [
            e.entry_id for e in self._kb.doctrine.list_active(settings.settings_id)
        ]

        result_brain_id: str
        result_version_id: str

        if save_mode == TrainingSaveMode.OVERWRITE:
            # Replace source version in place
            v = self._kb.brain_versions.get(source_version.version_id)
            v.playbook_id = new_playbook.playbook_id
            v.doctrine_entry_ids = doctrine_ids_now
            v.scorecard = scorecard
            v.training_job_id = job_id
            v.notes = _summarize_deltas(source_version, v, doctrine_updates, new_playbook)
            self._kb.brain_versions.save(v)
            result_brain_id = brain.brain_id
            result_version_id = v.version_id

        elif save_mode == TrainingSaveMode.FORK_BRAIN:
            new_brain = Brain.new(
                settings_id=settings.settings_id,
                name=config["new_brain_name"],
                description=f"Forked from {brain.name} at {_now()}",
                parent_brain_id=brain.brain_id,
                parent_version_id=source_version.version_id if source_version else None,
            )
            self._kb.brains.save(new_brain)
            v = BrainVersion.new(
                brain_id=new_brain.brain_id,
                settings_id=settings.settings_id,
                version_number=1,
                playbook_id=new_playbook.playbook_id,
                doctrine_entry_ids=doctrine_ids_now,
                training_job_id=job_id,
                parent_version_id=source_version.version_id if source_version else None,
                notes="Initial version from fork",
                scorecard=scorecard,
            )
            self._kb.brain_versions.save(v)
            self._kb.brains.set_active_version(new_brain.brain_id, v.version_id)
            result_brain_id = new_brain.brain_id
            result_version_id = v.version_id

        else:  # NEW_VERSION
            version_number = self._kb.brain_versions.next_version_number(brain.brain_id)
            v = BrainVersion.new(
                brain_id=brain.brain_id,
                settings_id=settings.settings_id,
                version_number=version_number,
                playbook_id=new_playbook.playbook_id,
                doctrine_entry_ids=doctrine_ids_now,
                training_job_id=job_id,
                parent_version_id=source_version.version_id if source_version else None,
                notes=_summarize_deltas(source_version, None, doctrine_updates, new_playbook),
                scorecard=scorecard,
            )
            self._kb.brain_versions.save(v)
            self._kb.brains.set_active_version(brain.brain_id, v.version_id)
            result_brain_id = brain.brain_id
            result_version_id = v.version_id

        # 7. Stamp brain_version_id onto each match row
        for m in matches:
            m.brain_version_id = result_version_id
            self._kb.match_results.upsert(m)
            self._kb.attack_patterns.update_champion(
                m.pattern_id, m.match_id,
                m.defense_playbook_id, m.fitness_score,
            )

        # 8. Job summary
        summary = {
            "brain_id": result_brain_id,
            "brain_version_id": result_version_id,
            "playbook_id": new_playbook.playbook_id,
            "matches_created": [m.match_id for m in matches],
            "total_matches": len(matches),
            "wins": sum(1 for m in matches if m.outcome.value == "WIN"),
            "losses": sum(1 for m in matches if m.outcome.value == "LOSS"),
            "timeouts": sum(1 for m in matches if m.outcome.value == "TIMEOUT"),
            "avg_fitness": (
                sum(m.fitness_score for m in matches) / len(matches) if matches else 0.0
            ),
            "scorecard": scorecard,
            "doctrine_updates": {
                "additions": len(doctrine_updates.get("additions", [])),
                "reinforcements": len(doctrine_updates.get("reinforcements", [])),
                "supersessions": len(doctrine_updates.get("supersessions", [])),
            },
            "prev_scorecard": (source_version.scorecard if source_version else None),
        }
        # Write new job row columns too
        self._update_job_status(
            job_id,
            status="completed",
            result_summary=summary,
            completed_at=_now(),
            result_brain_version_id=result_version_id,
        )

    except Exception as e:
        self._update_job_status(job_id, status="failed",
                                error_message=str(e), completed_at=_now())
```

## Delta summary helper

```python
def _summarize_deltas(
    source: BrainVersion | None,
    _placeholder,
    doctrine_updates: dict,
    new_playbook,
) -> str:
    """Short human-readable note of what changed this version."""
    if source is None:
        return "initial version"
    parts: list[str] = []
    additions = len(doctrine_updates.get("additions", []) or [])
    supers = len(doctrine_updates.get("supersessions", []) or [])
    if additions:
        parts.append(f"+{additions} doctrine")
    if supers:
        parts.append(f"{supers} superseded")
    # Playbook size delta (rough proxy for "playbook meaningfully changed")
    # If we have the source playbook:
    # Skip for now; Feature 5 polish can enrich this.
    return ", ".join(parts) if parts else "retrained, no doctrine changes"
```

## Update `_update_job_status`

Add support for new columns:

```python
def _update_job_status(
    self,
    job_id: str,
    status: str | None = None,
    progress_current: int | None = None,
    progress_total: int | None = None,
    result_summary: dict | None = None,
    completed_at: str | None = None,
    error_message: str | None = None,
    result_brain_version_id: str | None = None,   # NEW
) -> None:
    session = get_session()
    try:
        m = session.query(TrainingJobModel).get(job_id)
        if not m:
            return
        if status: m.status = status
        if progress_current is not None: m.progress_current = progress_current
        if progress_total is not None: m.progress_total = progress_total
        if result_summary is not None: m.result_summary_json = json.dumps(result_summary)
        if completed_at is not None: m.completed_at = completed_at
        if error_message is not None: m.error_message = error_message
        if result_brain_version_id is not None: m.result_brain_version_id = result_brain_version_id
        session.commit()
    finally:
        session.close()
```

## Update `get_job_status` / `list_jobs` to return the new columns

Include `brain_id`, `attack_set_id`, `source_version_id`, `result_brain_version_id`, `save_mode` in the dicts returned. Frontend uses them for the "Current Job" card and for navigating to the newly created Brain version.

## Legacy path (backward compat)

Keep the old `start_job(settings, attack_plan_ids, defense_playbook_id, extra_playbook_prompt)` as a **separate method** named `start_legacy_job` that the old route still calls. It won't produce a BrainVersion. Mark it deprecated in its docstring. Don't delete it \u2014 removal happens in Feature 5 polish only if nothing depends on it.

## Test this layer

Because the orchestrator is async and long-running, the cheap test is end-to-end via the HTTP route (see `02-api.md` and `04-testing.md`). Unit-testing `_summarize_deltas` and helper functions is fine:

```bash
docker compose exec backend python -c "
from src.application.brain_service import build_scorecard
from src.domain.value_objects.match_result import MatchResult, SimulationOutcome
from src.domain.value_objects.metrics import SimulationMetrics

# Fake a tiny match list
def make_match(outcome, fit, casualties=0):
    return MatchResult(
        match_id='m1', settings_id='s', attack_plan_id='a', pattern_id='p',
        defense_playbook_id='pb', outcome=SimulationOutcome(outcome),
        fitness_score=fit,
        metrics=SimulationMetrics(
            total_civilian_casualties=casualties, time_to_first_casualty=None,
            cities_defended=3, capital_survived=(outcome=='WIN'),
            aircraft_lost=0, aircraft_remaining=10, aircraft_damaged_in_repair=0,
            bases_lost=0, bases_remaining=3, parked_aircraft_destroyed=0,
            total_engagements=0, engagements_won=0, engagement_win_rate=0.0,
            missiles_fired=0, missiles_hit=0,
            enemy_sorties_deterred=0, enemy_weapons_jettisoned=0,
            enemy_mission_kills=0, air_denial_score=0.0,
            sorties_flown=0, fuel_efficiency=0.0,
            response_time_avg=0.0, total_ticks=50,
        ),
        event_log=[], ai_analysis_text='', ai_takeaways=[],
        created_at='2026-04-22T00:00:00Z',
    )

sc = build_scorecard([make_match('WIN', 80, 0), make_match('LOSS', 30, 200)])
print(sc)
assert sc['matches'] == 2 and sc['wins'] == 1 and sc['win_rate'] == 0.5
print('build_scorecard OK')
"
```
