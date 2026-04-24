# Flight and Engagement Dynamics — Gap Analysis (2026-04-22)

## Context

Leo flagged that evaluation replays sometimes show an enemy aircraft flying
past a friendly fighter without being shot down or even deterred, and the
tactical map doesn't communicate when locations take damage. This note
documents the gaps that were observed, the fixes shipped in this pass, and
the remaining gaps that need design work.

## Fixes shipped this pass

### 1. Engagement range is now an explicit parameter
**File:** `backend/src/domain/value_objects/engagement_result.py`,
`backend/src/domain/services/simulation_engine.py`

Before, the BVR engagement radius was computed as
`pk_optimal_range * 100 + 50`, which coupled a *probability* to a *distance*.
Tuning the Pk curve unintentionally resized the no-escape footprint.

Now `EngagementParams.engagement_range_km` (default `95.0`) and
`wvr_range_km` (default `25.0`) are first-class inputs, tunable via
`settings.engagement_params.engagement_range_km`.

### 2. Aircraft can engage more than one bandit per tick
**File:** `backend/src/domain/services/engagement_engine.py`

This is the main root cause of the "fly past without being shot" artifact:
`resolve_engagements` used to take each airborne aircraft off the board after
its first pairing each tick. With 5-minute ticks, a CAP fighter at 950 km/h
covers ~80 km and can realistically vector onto and fire at more than one
target in that span. Under the old model, a CAP engaged with bomber A would
let bomber B slip past untouched.

New model: each aircraft can initiate up to
`params.max_engagements_per_tick` (default **2**) engagements per tick. The
engine now runs multiple priority-sorted assignment passes; duplicate pairs
are prevented via `resolved_pairs`.

### 3. Pk is distance-aware
**File:** `backend/src/domain/services/engagement_engine.py`

Old `_effective_pk` ignored range and always used `pk_optimal_range` as the
base. Now:

- Inside `wvr_range_km`: lerp between `pk_wvr` (close) and `pk_optimal_range`.
- Between WVR and 60% of max range: `pk_optimal_range` (no penalty).
- Past optimal out to max: lerp down to `pk_max_range` (long shots miss).

This means a bandit caught at 20 km takes a much more lethal shot than one
at 90 km — so fighters that close on bandits before firing actually benefit.

### 4. Location health is exposed to the UI
**Files:** `backend/src/domain/entities/location.py`,
`frontend/src/components/mil/TacticalMap.tsx`

`Location.to_dict()` now emits `health_fraction` (0..1) derived from how
close weapon hits are to the one-shot `DESTROY_LOCATION` thresholds, plus
casualty ratio for cities, plus launch-capacity / refuel degradation for
bases.

Map overlays added:
- Red-filling health bar above any damaged location
- Red pulse ring on locations struck this tick
- Civilian-casualty readout (`☠ 12k`) under cities
- Parked-aircraft count (`✈ 4/12`) under bases
- Red "X" on destroyed locations, dashed red ring on launch-disabled bases

### 5. Battlefield view performance
**Files:** `frontend/src/components/mil/TacticalMap.tsx`,
`frontend/src/app/evaluation/page.tsx`

Three changes:
1. **Imperative playback ref.** `tickFloat` is held in a `useRef` inside the
   evaluation page. The raf loop writes to the ref directly and only bumps
   React state when the integer tick changes — so the page component
   re-renders at tick cadence (~2 Hz at 1×) instead of 60 Hz. Previously
   every animation frame forced the evaluation page, comms log, and
   metrics panel to re-render.
2. **Cached static background.** Grid, landmass polygons, and the
   "BOREAL PASSAGE" label now render once into an offscreen canvas and are
   blitted each frame, instead of re-building paths 60 times a second.
3. **ResizeObserver instead of per-frame layout.** The canvas width is
   measured via `ResizeObserver`, not `getBoundingClientRect` in the render
   loop — so we stop forcing layout on every frame.

## Remaining gaps (not fixed this pass — need discussion)

### A. Intercept geometry is ignored
The engine checks "are these two aircraft within 95 km *at the end of the
tick*". It has no concept of closing/opening aspect, intercept vectors, or
closing-speed windows. Two planes crossing perpendicular at 1600 km/h of
combined speed may pass through each other's range *within* a tick and
still end the tick >95 km apart.

**Possible fix:** During `resolve_engagements`, check the minimum distance
between the line segments the two aircraft travel this tick, not just
endpoint-to-endpoint. That is, replace `pairwise_distances(fa_pos, ea_pos)`
with a "min distance between two segments" test.

### B. Movement is a straight line toward `target_position`
`movement.advance_aircraft` always drives aircraft straight at their current
target. Real interceptors lead the target, fly a collision course, and pull
for a merge. Against a fast bomber passing a stationary CAP, the current
model sends the CAP to *where the bomber was*, not where it *will be*,
so the CAP may never actually reach the bandit.

**Possible fix:** When an aircraft's `target_id` points to another
aircraft, compute a lead-pursuit point based on the target's velocity and
the interceptor's speed. This is a ~30-line change in `movement.py`.

### C. No "keep closing" behavior after first salvo
A fighter that fires missiles at a bandit 90 km out gets a lousy Pk. There's
no logic that says "fire once, then close for a follow-up WVR shot". The
current multi-round loop inside `_resolve_one` fires all rounds at the same
distance. This is partially mitigated by (2) above (multi-bandit engagements
across ticks), but for one-on-one fights against tough matchups we still
lose the natural "stern-chase kill" dynamic.

### D. Detection has no radar horizon or terrain masking
`detect_threats` is a flat 400 km ring around every operational base.
Low-flying bombers, electronic warfare, and chaff don't exist. For the
hackathon scope this is probably fine, but it means stealth/EW playbooks
can't be meaningfully modeled.

### E. Strikers auto-RTB even when defenders are on their tail
`strike_resolver.resolve_strikes` auto-RTBs the striker with ammo=0 after
delivering. Defender CAPs chasing a striker after delivery is realistic —
we already handle that, but the striker has no flare/chaff / last-ditch
evasion modifier. A `defensive_maneuver_bonus` applied to `_effective_pk`
when the defender is ammo-out and RTB-ing would capture "struck the target
but made it home".

### F. Playbook condition `asset_health_below` is a rough proxy
`playbook_executor._check_asset_health` only fires on `is_destroyed` or
`casualty_multiplier > 1.5`. With the new `health_fraction` on Location,
this condition can now be written as a proper
`loc.health_fraction < threshold` check, letting playbooks scramble extra
CAP when the capital's health drops below, say, 0.7.

### G. No "ROE gate" on engagement
Currently a friendly with ammo will always engage the nearest enemy in
range. There's no concept of "positive ID required" or "wait for
commit order". For more nuanced strategies we'd want a ROE flag on each
aircraft that the playbook can raise/lower (`weapons_tight` vs
`weapons_free`).

## Suggested next sprint

The highest-leverage outstanding items are (A) and (B): segment-based range
testing and lead-pursuit movement. Together they should eliminate the rest
of the "visibly flew past without being engaged" artifacts. (F) is a cheap
win that makes the health-bar data useful to the playbook LLM, not just
the human observer.
