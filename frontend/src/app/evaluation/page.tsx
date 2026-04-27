"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Header } from "@/components/mil/Header";
import { Panel, MetricRow, OutcomeBadge } from "@/components/mil/Panel";
import { TacticalMap } from "@/components/mil/TacticalMap";
import { ReplayControls, type PlaybackSpeed, msPerTickFor } from "@/components/mil/ReplayControls";
import { EmptyState } from "@/components/mil/EmptyState";
import { useHotkeys } from "@/components/mil/useHotkeys";
import {
  getMatch,
  getReplay,
  listAttackPlans,
  listAttackSets,
  listBrains,
  runEvaluation,
  type AttackPlan,
  type AttackSet,
  type Brain,
  type BrainDetail,
  type MatchResult,
  type Replay,
} from "@/lib/api";

export default function EvaluationPage() {
  return (
    <Suspense fallback={<div className="p-6 text-dim text-xs">loading…</div>}>
      <EvaluationPageInner />
    </Suspense>
  );
}

function EvaluationPageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const preselectMatchId = searchParams.get("match");
  const urlSet = searchParams.get("set") ?? "";
  const urlBrain = searchParams.get("brain") ?? "";
  const urlVersion = searchParams.get("version") ?? "";
  const urlPlan = searchParams.get("plan") ?? "";

  const [plans, setPlans] = useState<AttackPlan[]>([]);
  const [sets, setSets] = useState<AttackSet[]>([]);
  const [filterSetId, setFilterSetId] = useState<string>(urlSet);
  const [brains, setBrains] = useState<Brain[]>([]);
  const [brainId, setBrainId] = useState<string>(urlBrain);
  const [brainDetails, setBrainDetails] = useState<Record<string, BrainDetail>>({});
  const [versionId, setVersionId] = useState<string>(urlVersion);
  const brainDetail: BrainDetail | null = brainId ? brainDetails[brainId] ?? null : null;
  const [attackId, setAttackId] = useState<string>(urlPlan);
  const [analyze, setAnalyze] = useState(false);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<MatchResult | null>(null);
  const [replay, setReplay] = useState<Replay | null>(null);
  // Integer tick for UI (slider + events log). Updated at most ~10 Hz during
  // playback so React doesn't re-render this page every animation frame.
  const [displayTick, setDisplayTick] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [speed, setSpeed] = useState<PlaybackSpeed>(1);
  const [error, setError] = useState<string | null>(null);

  // Continuous tick used by the canvas for smooth interpolation.
  // Mutated imperatively by the raf loop; not a React dep.
  const tickFloatRef = useRef<number>(0);

  useEffect(() => {
    Promise.all([listAttackPlans(), listBrains(), listAttackSets()])
      .then(([p, br, st]) => {
        setPlans(p.plans);
        setBrains(br.brains);
        setSets(st.sets);
        // Only auto-select if the URL didn't specify
        if (!attackId && !preselectMatchId && p.plans[0]) {
          setAttackId(p.plans[0].plan_id);
        }
        if (!brainId && !preselectMatchId && br.brains[0]) {
          setBrainId(br.brains[0].brain_id);
        }
        // Versions arrive inline with listBrains, so the version dropdown
        // can populate immediately — no per-brain getBrain calls needed.
        const map: Record<string, BrainDetail> = {};
        for (const b of br.brains) {
          map[b.brain_id] = { ...b, active_version: null };
        }
        setBrainDetails(map);
      })
      .catch((e) => setError(String(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Mirror selection into URL (skip when loading a preselected match — that
  // flow owns the URL via ?match=X).
  useEffect(() => {
    if (preselectMatchId) return;
    const params = new URLSearchParams();
    if (filterSetId) params.set("set", filterSetId);
    if (brainId) params.set("brain", brainId);
    if (versionId) params.set("version", versionId);
    if (attackId) params.set("plan", attackId);
    const qs = params.toString();
    const target = qs ? `/evaluation?${qs}` : "/evaluation";
    if (window.location.pathname + window.location.search !== target) {
      router.replace(target);
    }
  }, [filterSetId, brainId, versionId, attackId, preselectMatchId, router]);

  // Derived: plans filtered to a single set, or all plans
  const filteredPlans: AttackPlan[] = (() => {
    if (!filterSetId) return plans;
    const s = sets.find((x) => x.set_id === filterSetId);
    if (!s) return plans;
    const allowed = new Set(s.plan_ids);
    return plans.filter((p) => allowed.has(p.plan_id));
  })();

  // If the currently-picked attack is outside the filtered set, reset to the first match.
  useEffect(() => {
    if (!attackId) return;
    if (!filteredPlans.some((p) => p.plan_id === attackId)) {
      setAttackId(filteredPlans[0]?.plan_id ?? "");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterSetId]);

  // Preselect from ?match=X — fetch match + replay and show result immediately,
  // plus preselect the brain/version/plan that produced it.
  useEffect(() => {
    if (!preselectMatchId) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError(null);
      try {
        const m = await getMatch(preselectMatchId);
        if (cancelled) return;
        setResult(m);
        setAttackId(m.attack_plan_id);
        // Locate which brain+version owns m.defense_playbook_id using the
        // single inlined-versions list response.
        const br = await listBrains();
        if (cancelled) return;
        const detailMap: Record<string, BrainDetail> = {};
        for (const b of br.brains) {
          detailMap[b.brain_id] = { ...b, active_version: null };
        }
        setBrainDetails(detailMap);
        for (const b of br.brains) {
          const v = b.versions.find((x) => x.playbook_id === m.defense_playbook_id);
          if (v) {
            setBrainId(b.brain_id);
            setVersionId(v.version_id);
            break;
          }
        }
        const rep = await getReplay(preselectMatchId);
        if (cancelled) return;
        setReplay(rep);
        tickFloatRef.current = 0;
        setDisplayTick(0);
      } catch (e) {
        if (!cancelled) setError(String(e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preselectMatchId]);

  // Default the version when brain changes (or once details finish loading).
  // Respect an existing versionId if it belongs to this brain (URL restore).
  useEffect(() => {
    if (!brainId) {
      setVersionId("");
      return;
    }
    const d = brainDetails[brainId];
    if (!d) return;   // detail not loaded yet — initial mount fetch will trigger this again
    const vFromUrl = d.versions.find((v) => v.version_id === versionId);
    if (!vFromUrl) {
      const initial =
        d.active_version_id ?? d.versions.at(-1)?.version_id ?? "";
      setVersionId(initial);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [brainId, brainDetails]);

  // Resolve playbook from selected version (1-to-1 with version).
  const selectedVersion = brainDetail?.versions.find((v) => v.version_id === versionId) ?? null;
  const playbookId = selectedVersion?.playbook_id ?? "";

  const togglePlay = useCallback(() => setIsPlaying((p) => !p), []);

  const seekTo = useCallback((t: number) => {
    tickFloatRef.current = t;
    setDisplayTick(Math.floor(t));
  }, []);

  // Keyboard shortcuts: space=play/pause, arrows=step, shift+arrows=step-10, Home/End=start/end
  useHotkeys(
    replay
      ? [
          ["space", (e) => { e.preventDefault(); togglePlay(); }],
          ["left", (e) => { e.preventDefault(); seekTo(Math.max(0, displayTick - 1)); setIsPlaying(false); }],
          ["right", (e) => { e.preventDefault(); seekTo(Math.min(replay.ticks.length - 1, displayTick + 1)); setIsPlaying(false); }],
          ["shift+left", (e) => { e.preventDefault(); seekTo(Math.max(0, displayTick - 10)); setIsPlaying(false); }],
          ["shift+right", (e) => { e.preventDefault(); seekTo(Math.min(replay.ticks.length - 1, displayTick + 10)); setIsPlaying(false); }],
          ["home", (e) => { e.preventDefault(); seekTo(0); setIsPlaying(false); }],
          ["end", (e) => { e.preventDefault(); seekTo(replay.ticks.length - 1); setIsPlaying(false); }],
        ]
      : [],
    { enabled: !!replay },
  );

  const rafRef = useRef<number | null>(null);
  const lastTimeRef = useRef<number>(0);

  useEffect(() => {
    if (!replay || !isPlaying) {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
      return;
    }
    const maxTick = replay.ticks.length - 1;
    lastTimeRef.current = 0;
    let lastStateTick = Math.floor(tickFloatRef.current);

    const step = (now: number) => {
      if (lastTimeRef.current === 0) lastTimeRef.current = now;
      const dt = now - lastTimeRef.current;
      lastTimeRef.current = now;

      const msPerTick = msPerTickFor(speed);
      const delta = dt / msPerTick;
      let next = tickFloatRef.current + delta;
      if (next >= maxTick) {
        next = maxTick;
        tickFloatRef.current = next;
        setDisplayTick(maxTick);
        setIsPlaying(false);
        return;
      }
      tickFloatRef.current = next;

      const floored = Math.floor(next);
      if (floored !== lastStateTick) {
        lastStateTick = floored;
        setDisplayTick(floored);
      }

      rafRef.current = requestAnimationFrame(step);
    };

    rafRef.current = requestAnimationFrame(step);

    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    };
  }, [isPlaying, replay, speed]);

  const onRun = async () => {
    if (!attackId || !playbookId) return;
    setLoading(true);
    setError(null);
    setReplay(null);
    seekTo(0);
    try {
      const res = await runEvaluation({
        attack_plan_id: attackId,
        defense_playbook_id: playbookId,
        analyze,
      });
      setResult(res);
      const rep = await getReplay(res.match_id);
      setReplay(rep);
      seekTo(0);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  };

  const currentTick = displayTick;
  const currentEvents: Array<Record<string, unknown>> =
    replay && replay.ticks[currentTick] ? (replay.ticks[currentTick].events as Array<Record<string, unknown>>) : [];

  return (
    <div className="min-h-screen flex flex-col">
      <Header />
      <main className="flex-1 p-6 max-w-[1800px] mx-auto w-full">
        <div className="mb-6 flex items-end justify-between">
          <div>
            <h1 className="mil-heading text-2xl mb-1">SIMULATION</h1>
            <p className="text-dim text-[11px] tracking-[0.18em] uppercase">
              BRAIN VERSION × ATTACK PLAN // DETERMINISTIC OUTCOME // FULL REPLAY
            </p>
          </div>
          {replay && (
            <div className="flex items-center gap-2">
              <span className="mil-dot mil-dot-active" />
              <span className="text-[11px] tracking-[0.14em] uppercase text-cyan">
                LIVE FEED ACTIVE
              </span>
            </div>
          )}
        </div>

        {error && (
          <div className="mil-panel mb-4 p-3" style={{ borderColor: "#5c1f1f" }}>
            <span className="text-danger text-xs">⚠ {error}</span>
          </div>
        )}

        <div className="grid grid-cols-[320px_minmax(0,1fr)_380px] gap-4 items-start">
          <Panel title="CONFIG">
            <div className="space-y-3">
              <div>
                <div className="mil-label mb-1">Attack set</div>
                <select
                  value={filterSetId}
                  onChange={(e) => setFilterSetId(e.target.value)}
                  className="mil-select"
                  disabled={sets.length === 0}
                >
                  <option value="">— All sets —</option>
                  {sets.map((s) => (
                    <option key={s.set_id} value={s.set_id}>
                      {s.name} ({s.plan_count} plans)
                    </option>
                  ))}
                </select>
                <p className="text-[10px] text-dim mt-1 h-3">
                  {filterSetId
                    ? `${filteredPlans.length} of ${plans.length} plans`
                    : `${sets.length} sets · ${plans.length} total plans`}
                </p>
              </div>

              <div>
                <div className="mil-label mb-1">Attack plan</div>
                <select value={attackId} onChange={(e) => setAttackId(e.target.value)} className="mil-select">
                  {filteredPlans.length === 0 && <option value="">no plans match</option>}
                  {filteredPlans.length > 0 && <option value="">— Select —</option>}
                  {filteredPlans.map((p) => (
                    <option key={p.plan_id} value={p.plan_id}>
                      [{p.source.substring(0, 3).toUpperCase()}] {p.name}
                    </option>
                  ))}
                </select>
                <p className="text-[10px] text-dim mt-1 h-3">
                  {filteredPlans.length} plan{filteredPlans.length === 1 ? "" : "s"} available
                </p>
              </div>

              <div>
                <div className="mil-label mb-1">Brain</div>
                <select
                  value={brainId}
                  onChange={(e) => setBrainId(e.target.value)}
                  className="mil-select"
                  disabled={brains.length === 0}
                >
                  {brains.length === 0 && <option value="">no brains yet</option>}
                  {brains.length > 0 && !brainId && <option value="">— Select —</option>}
                  {brains.map((b) => (
                    <option key={b.brain_id} value={b.brain_id}>
                      {b.name}
                      {b.active_version_number ? ` (v${b.active_version_number})` : " (empty)"}
                    </option>
                  ))}
                </select>
                <p className="text-[10px] text-dim mt-1 h-3">
                  {brains.length} brain{brains.length === 1 ? "" : "s"}
                </p>
              </div>

              <div>
                <div className="mil-label mb-1">Version</div>
                <select
                  value={versionId}
                  onChange={(e) => setVersionId(e.target.value)}
                  className="mil-select"
                  disabled={!brainDetail || brainDetail.versions.length === 0}
                >
                  {!brainId && <option value="">select a brain first</option>}
                  {brainId && !brainDetail && <option value="">loading…</option>}
                  {brainDetail && brainDetail.versions.length === 0 && (
                    <option value="">no versions yet</option>
                  )}
                  {brainDetail?.versions.map((v) => {
                    const isActive = v.version_id === brainDetail.active_version_id;
                    const wr = v.scorecard.win_rate;
                    const wrStr = wr !== undefined ? ` · ${Math.round(wr * 100)}% wins` : "";
                    return (
                      <option key={v.version_id} value={v.version_id}>
                        v{v.version_number}
                        {isActive ? " (active)" : ""}
                        {wrStr}
                      </option>
                    );
                  })}
                </select>
                <p className="text-[10px] text-dim mt-1 h-3">
                  {selectedVersion
                    ? `${selectedVersion.scorecard.matches ?? 0} matches · ${selectedVersion.doctrine_entry_count} doctrine rules`
                    : ""}
                </p>
              </div>

              <label className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={analyze}
                  onChange={(e) => setAnalyze(e.target.checked)}
                  style={{ accentColor: "var(--cyan)" }}
                />
                <span>Include AI analysis (~$0.10, API key required)</span>
              </label>

              <button
                onClick={onRun}
                disabled={loading || !attackId || !playbookId}
                className="mil-btn mil-btn-primary w-full"
              >
                {loading ? "◌ SIMULATING..." : "▶ RUN EVALUATION"}
              </button>
            </div>
          </Panel>

          <div className="space-y-2 min-w-0">
            <Panel title="TACTICAL DISPLAY" badge={replay ? "LIVE" : "STANDBY"}>
              <div className="mil-brackets">
                <TacticalMap replay={replay} tickFloatRef={tickFloatRef} />
              </div>
            </Panel>
            <ReplayControls
              totalTicks={replay ? replay.ticks.length - 1 : 0}
              currentTick={currentTick}
              isPlaying={isPlaying}
              speed={speed}
              tickMinutes={5}
              onTickChange={seekTo}
              onTogglePlay={togglePlay}
              onSpeedChange={setSpeed}
            />
            {replay && (
              <Panel title="COMMS LOG" badge={`T+${currentTick}`}>
                <div className="max-h-52 overflow-y-auto space-y-0.5 text-[10px] font-mono">
                  {currentEvents.length === 0 ? (
                    <div className="text-dim">[ no events ]</div>
                  ) : (
                    currentEvents.slice(0, 60).map((evt, i) => (
                      <div
                        key={i}
                        className="break-words px-1 py-0.5"
                        style={{
                          background: i % 2 === 0 ? "transparent" : "#151515",
                          color: "var(--text-dim)",
                        }}
                      >
                        <span className="text-cyan">[{String(evt.type).toUpperCase()}]</span>{" "}
                        {_formatEventSummary(evt)}
                      </div>
                    ))
                  )}
                </div>
              </Panel>
            )}
          </div>

          <div className="space-y-4">
            {brains.length === 0 ? (
              <Panel title="SETUP NEEDED">
                <EmptyState
                  title="No brains yet"
                  description="Create and train a brain to run evaluations."
                  ctaLabel="GO TO BRAINS →"
                  ctaHref="/brains"
                />
              </Panel>
            ) : brainId && brainDetail && brainDetail.versions.length === 0 ? (
              <Panel title="SETUP NEEDED">
                <EmptyState
                  title="Brain has no versions"
                  description={`Train ${brainDetail.name} to add v1 before evaluating.`}
                  ctaLabel="GO TO TRAINING →"
                  ctaHref="/training"
                />
              </Panel>
            ) : result ? (
              <>
                <Panel title="OUTCOME" actions={<OutcomeBadge outcome={result.outcome} />}>
                  <div className="mb-3">
                    {brainDetail && selectedVersion && (
                      <div className="text-[11px] mil-value-accent mb-1">
                        {brainDetail.name} v{selectedVersion.version_number}
                        {" × "}
                        {plans.find((p) => p.plan_id === attackId)?.name ?? "—"}
                      </div>
                    )}
                    <div className="mil-label">Match ID</div>
                    <div className="font-mono text-[10px] text-dim">{result.match_id}</div>
                  </div>
                  <MetricRow label="Fitness" value={result.fitness_score.toFixed(1)} accent />
                  <MetricRow
                    label="Capital Survived"
                    value={result.metrics.capital_survived ? "YES" : "NO"}
                    accent={result.metrics.capital_survived}
                  />
                  <MetricRow
                    label="Civilian Casualties"
                    value={result.metrics.total_civilian_casualties.toLocaleString("en-US")}
                  />
                  <MetricRow label="Cities Defended" value={`${result.metrics.cities_defended} / 3`} />
                  <MetricRow label="Aircraft Lost" value={result.metrics.aircraft_lost} />
                  <MetricRow label="Aircraft Remaining" value={result.metrics.aircraft_remaining} />
                  <MetricRow label="Bases Lost" value={result.metrics.bases_lost} />
                  <MetricRow label="Parked Destroyed" value={result.metrics.parked_aircraft_destroyed} />
                  <MetricRow label="Engagements" value={result.metrics.total_engagements} />
                  <MetricRow label="Enemy Deterred" value={result.metrics.enemy_sorties_deterred} />
                  <MetricRow
                    label="Air Denial"
                    value={`${(result.metrics.air_denial_score * 100).toFixed(0)}%`}
                  />
                  <MetricRow label="Sorties Flown" value={result.metrics.sorties_flown} />
                </Panel>

                {result.ai_analysis_text && (
                  <Panel title="AI ANALYSIS" variant="ai">
                    <div className="max-h-[440px] overflow-y-auto pr-1">
                      <div className="text-xs text-dim leading-relaxed whitespace-pre-wrap">
                        {result.ai_analysis_text}
                      </div>
                      {result.ai_takeaways.length > 0 && (
                        <>
                          <hr className="mil-divider" />
                          <div className="mil-label mb-2">TAKEAWAYS</div>
                          {result.ai_takeaways.map((t, i) => (
                            <div key={i} className="mb-2 text-xs">
                              <div className="text-gold">{t.principle}</div>
                              <div className="text-[10px] text-dim">
                                confidence: {(t.confidence * 100).toFixed(0)}% · tags: {t.tags.join(", ")}
                              </div>
                            </div>
                          ))}
                        </>
                      )}
                    </div>
                  </Panel>
                )}
              </>
            ) : (
              <Panel title="INSTRUCTIONS">
                <div className="space-y-2 text-xs text-dim leading-relaxed">
                  <p>
                    Pick an attack plan, pick a brain and a version, then press RUN EVALUATION.
                  </p>
                  <p>
                    The simulation is deterministic: the same (brain version × attack) pair
                    always produces the same outcome and replay.
                  </p>
                  <p>
                    Use the playback controls to scrub through the replay. Aircraft move in
                    interpolated real-time between ticks.
                  </p>
                </div>
              </Panel>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}

function _formatEventSummary(evt: Record<string, unknown>): string {
  const t = evt.type as string;
  if (t === "launch") return `${evt.aircraft_id} from ${evt.from_base}`;
  if (t === "landed") return `${evt.aircraft_id} landed at ${evt.base_name}`;
  if (t === "engagement") {
    const o = evt.outcomes as { attacker: string; defender: string } | undefined;
    return `${evt.attacker_id} vs ${evt.defender_id} → ${o?.attacker ?? "?"} / ${o?.defender ?? "?"}`;
  }
  if (t === "aircraft_destroyed") return `${evt.aircraft_id} (${evt.cause})`;
  if (t === "civilian_casualties") return `${evt.location_name}: +${evt.casualties}`;
  if (t === "weapons_delivered") return `${evt.attacker_id} → ${evt.target_name}: ${evt.weapons_delivered}× ${evt.weapon_type}`;
  if (t === "pilot_reflex") return `${evt.aircraft_id} ${evt.reflex} → ${evt.action}`;
  if (t === "playbook_trigger_fired") return `${evt.trigger_name} (${evt.commands_issued} cmds)`;
  return JSON.stringify(evt).substring(0, 150);
}
