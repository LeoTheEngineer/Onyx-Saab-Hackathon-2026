"use client";

/**
 * BATTLE — slow real-time controller workspace.
 *
 * Three "rooms" share one battle session:
 *   - REALTIME : tactical map + sim clock + 3 LLM-generated counter-actions
 *                that the operator picks from. Picks are queued for the next
 *                deterministic tick.
 *   - 24H      : ATO summary, intel feed, planning assumptions, recommendations
 *                that should bubble up to 72H.
 *   - 72H      : lessons-learned timeline, doctrine-impact preview, scorecard.
 *
 * The sub-nav uses ?room= state. Session id lives in ?session=. Setup flow
 * is shown when no session is selected; session list is offered as well so
 * existing sessions can be resumed.
 *
 * Pacing default: 5 real-sec/tick × tick_minutes=5 → 1 real-min ≈ 1 sim-hour.
 * LLM advisor default: every 15 real-sec → ~3 ticks at default pace.
 */

import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useRouter, useSearchParams } from "next/navigation";

import { Header } from "@/components/mil/Header";
import { TacticalMap } from "@/components/mil/TacticalMap";
import { EmptyState } from "@/components/mil/EmptyState";
import {
  addBattleRecommendation,
  getBattle,
  injectBattleIntel,
  listAttackPlans,
  listBattles,
  listBrains,
  pauseBattle,
  pickBattleSuggestion,
  resumeBattle,
  startBattle,
  stopBattle,
  type AttackPlan,
  type BattleSession,
  type BattleSessionSummary,
  type BattleSuggestionItem,
  type Brain,
  type Replay,
  type ReplayTick,
  type SimulationMetrics,
} from "@/lib/api";

type Room = "realtime" | "24h" | "72h";

const ROOMS: Array<{ id: Room; label: string; sub: string }> = [
  { id: "realtime", label: "REALTIME", sub: "EXECUTION ROOM" },
  { id: "24h", label: "24H PLAN", sub: "ATO + INTEL" },
  { id: "72h", label: "72H PLAN", sub: "LESSONS + DOCTRINE" },
];

export default function BattlePage() {
  return (
    <Suspense fallback={<BattleSkeleton />}>
      <BattleInner />
    </Suspense>
  );
}

function BattleSkeleton() {
  return (
    <div className="h-screen flex flex-col">
      <Header />
      <div className="flex-1 flex items-center justify-center text-dim text-xs">
        loading…
      </div>
    </div>
  );
}

function BattleInner() {
  const router = useRouter();
  const params = useSearchParams();
  const sessionId = params.get("session") ?? "";
  const roomParam = (params.get("room") as Room) ?? "realtime";
  const room: Room = ROOMS.some((r) => r.id === roomParam) ? roomParam : "realtime";

  const setRoom = (r: Room) => {
    const next = new URLSearchParams(params.toString());
    next.set("room", r);
    router.replace(`/battle?${next.toString()}`);
  };

  const setSession = (id: string | null) => {
    const next = new URLSearchParams(params.toString());
    if (id) next.set("session", id);
    else next.delete("session");
    router.replace(`/battle?${next.toString()}`);
  };

  return (
    <div className="h-screen flex flex-col" style={{ overflow: "hidden" }}>
      <Header />
      {sessionId ? (
        <ActiveBattle sessionId={sessionId} room={room} setRoom={setRoom} setSession={setSession} />
      ) : (
        <SetupScreen onStarted={(id) => setSession(id)} />
      )}
    </div>
  );
}

// ===========================================================================
// SETUP SCREEN — pick brain + attack plan + pacing, then start
// ===========================================================================

function SetupScreen({ onStarted }: { onStarted: (sessionId: string) => void }) {
  const [brains, setBrains] = useState<Brain[]>([]);
  const [plans, setPlans] = useState<AttackPlan[]>([]);
  const [recent, setRecent] = useState<BattleSessionSummary[]>([]);

  const [brainId, setBrainId] = useState("");
  const [planId, setPlanId] = useState("");
  const [realSecPerTick, setRealSecPerTick] = useState(5);
  const [advisorIntervalSec, setAdvisorIntervalSec] = useState(15);
  const [maxTicks, setMaxTicks] = useState(240);

  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([listBrains(), listAttackPlans(), listBattles()])
      .then(([br, pl, b]) => {
        setBrains(br.brains);
        setPlans(pl.plans);
        setRecent(b.sessions);
        if (br.brains[0]) setBrainId(br.brains[0].brain_id);
        if (pl.plans[0]) setPlanId(pl.plans[0].plan_id);
      })
      .catch((e) => setError(String(e)));
  }, []);

  const onStart = async () => {
    if (!brainId || !planId) return;
    setStarting(true);
    setError(null);
    try {
      const r = await startBattle({
        brain_id: brainId,
        attack_plan_id: planId,
        real_seconds_per_tick: realSecPerTick,
        advisor_interval_seconds: advisorIntervalSec,
        max_ticks: maxTicks,
      });
      onStarted(r.session_id);
    } catch (e) {
      setError(String(e));
    } finally {
      setStarting(false);
    }
  };

  const brain = brains.find((b) => b.brain_id === brainId);
  const plan = plans.find((p) => p.plan_id === planId);
  const oneSimHourPerRealMin = realSecPerTick * 60; // sim minutes per real minute

  return (
    <main className="flex-1 overflow-y-auto">
      <div className="max-w-[1300px] mx-auto p-6">
        <div className="mb-5">
          <h1 className="mil-heading text-2xl mb-1">⚔ BATTLE — CONTROLLER WORKSPACE</h1>
          <p className="text-dim text-[12px] tracking-[0.16em]">
            SLOW REAL-TIME · HUMAN IN THE LOOP · LLM ADVISORY
          </p>
        </div>

        {error && (
          <div
            className="mb-4 p-3 text-[11px]"
            style={{
              background: "rgba(93,0,10,0.25)",
              border: "1px solid #5c1f1f",
              color: "#ffb4ab",
            }}
          >
            ⚠ {error}
          </div>
        )}

        <div className="grid grid-cols-3 gap-4 mb-4">
          <div className="mil-panel p-4">
            <div className="mil-label mb-3">1 · BRAIN</div>
            <select
              value={brainId}
              onChange={(e) => setBrainId(e.target.value)}
              className="mil-select w-full mb-2"
              disabled={brains.length === 0}
            >
              {brains.length === 0 && <option value="">no brains available</option>}
              {brains.map((b) => (
                <option key={b.brain_id} value={b.brain_id}>
                  {b.name}
                  {b.active_version_number ? ` (v${b.active_version_number})` : " (empty)"}
                </option>
              ))}
            </select>
            {brain && (
              <div className="text-[10px] text-dim mt-2">
                {brain.description || "(no description)"}
              </div>
            )}
          </div>

          <div className="mil-panel p-4">
            <div className="mil-label mb-3">2 · ENEMY ATTACK PLAN (FEED)</div>
            <select
              value={planId}
              onChange={(e) => setPlanId(e.target.value)}
              className="mil-select w-full mb-2"
              disabled={plans.length === 0}
            >
              {plans.length === 0 && <option value="">no plans available</option>}
              {plans.map((p) => (
                <option key={p.plan_id} value={p.plan_id}>
                  [{p.source.substring(0, 3).toUpperCase()}] {p.name}
                </option>
              ))}
            </select>
            {plan && (
              <div className="text-[10px] text-dim mt-2">
                {plan.description || "(no description)"} · {plan.actions.length} actions
              </div>
            )}
          </div>

          <div className="mil-panel p-4">
            <div className="mil-label mb-3">3 · PACING</div>
            <div className="space-y-2 text-[11px]">
              <label className="block">
                <span className="text-dim">Real seconds per tick</span>
                <input
                  type="number"
                  min={1}
                  max={60}
                  step={0.5}
                  value={realSecPerTick}
                  onChange={(e) => setRealSecPerTick(Number(e.target.value))}
                  className="mil-input w-full mt-1"
                />
              </label>
              <label className="block">
                <span className="text-dim">Advisor interval (real seconds)</span>
                <input
                  type="number"
                  min={5}
                  max={300}
                  step={1}
                  value={advisorIntervalSec}
                  onChange={(e) => setAdvisorIntervalSec(Number(e.target.value))}
                  className="mil-input w-full mt-1"
                />
              </label>
              <label className="block">
                <span className="text-dim">Max ticks</span>
                <input
                  type="number"
                  min={20}
                  max={2000}
                  step={10}
                  value={maxTicks}
                  onChange={(e) => setMaxTicks(Number(e.target.value))}
                  className="mil-input w-full mt-1"
                />
              </label>
              <div className="text-[10px] text-dim pt-1">
                ≈ {oneSimHourPerRealMin.toFixed(0)} sim-min per real-min ·
                ~{((maxTicks * realSecPerTick) / 60).toFixed(0)} real-min full run
              </div>
            </div>
          </div>
        </div>

        <button
          onClick={onStart}
          disabled={starting || !brainId || !planId}
          className="mil-btn mil-btn-primary w-full py-3"
        >
          {starting ? "◌ STARTING…" : "▶ START BATTLE SESSION"}
        </button>

        {recent.length > 0 && (
          <div className="mt-8">
            <div className="mil-label mb-2">RECENT SESSIONS · {recent.length}</div>
            <div className="space-y-1">
              {recent.slice(0, 10).map((s) => (
                <a
                  key={s.session_id}
                  href={`/battle?session=${s.session_id}&room=realtime`}
                  className="block p-2 text-[11px] font-mono no-underline hover:bg-[rgba(0,229,255,0.04)]"
                  style={{
                    background: "rgba(28,27,27,0.4)",
                    borderLeft:
                      s.status === "running"
                        ? "2px solid var(--gold)"
                        : s.status === "completed"
                          ? "2px solid var(--cyan)"
                          : s.status === "failed"
                            ? "2px solid #ffb4ab"
                            : "2px solid var(--text-dim)",
                  }}
                >
                  <span className="text-foreground">{s.session_id}</span>
                  <span className="text-dim mx-2">·</span>
                  <span style={{ color: "var(--cyan)" }}>{s.status.toUpperCase()}</span>
                  <span className="text-dim mx-2">·</span>
                  <span className="text-dim">
                    tick {s.current_tick}/{s.max_ticks}
                  </span>
                  {s.outcome && (
                    <>
                      <span className="text-dim mx-2">·</span>
                      <span>{s.outcome}</span>
                    </>
                  )}
                </a>
              ))}
            </div>
          </div>
        )}
      </div>
    </main>
  );
}

// ===========================================================================
// ACTIVE BATTLE — sub-nav + room content + shared session polling
// ===========================================================================

function ActiveBattle({
  sessionId,
  room,
  setRoom,
  setSession,
}: {
  sessionId: string;
  room: Room;
  setRoom: (r: Room) => void;
  setSession: (id: string | null) => void;
}) {
  const [session, setSessionData] = useState<BattleSession | null>(null);
  const [allTicks, setAllTicks] = useState<ReplayTick[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [sessionLost, setSessionLost] = useState(false);
  const [loadingInitial, setLoadingInitial] = useState(true);
  const tickFloatRef = useRef(0);
  const lastSeenTickRef = useRef(-1);

  // ---- polling loop: incremental tick fetch + full meta refresh ----
  // Battle sessions are in-memory only on the backend; if the backend reloads
  // (dev hot-reload) or restarts, the session id we hold is no longer valid
  // and every poll returns 404. Detect that, stop polling, and surface a
  // clear "session was lost" message so the user can start a new one.
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    setAllTicks([]);
    lastSeenTickRef.current = -1;
    tickFloatRef.current = 0;
    setLoadingInitial(true);
    setError(null);
    setSessionLost(false);

    const poll = async () => {
      if (cancelled) return;
      let stop = false;
      try {
        const s = await getBattle(sessionId, lastSeenTickRef.current);
        if (cancelled) return;
        if (s.tick_history.length > 0) {
          const newest = Math.max(...s.tick_history.map((t) => t.tick));
          lastSeenTickRef.current = Math.max(lastSeenTickRef.current, newest);
          setAllTicks((prev) => mergeTickHistory(prev, s.tick_history));
        }
        // Strip tick_history from the cached session — we already accumulated.
        setSessionData({ ...s, tick_history: [] });
        setLoadingInitial(false);
        setError(null);
      } catch (e) {
        if (cancelled) return;
        const msg = String(e);
        if (msg.includes("404")) {
          setSessionLost(true);
          setLoadingInitial(false);
          stop = true; // give up — backend no longer knows this session
        } else {
          setError(msg);
        }
      }
      if (!cancelled && !stop) timer = setTimeout(poll, 1000);
    };
    poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [sessionId]);

  // ---- smooth tick interpolation: ramp tickFloat toward latest tick ----
  useEffect(() => {
    if (allTicks.length === 0) return;
    const target = allTicks.length - 1;
    let raf = 0;
    let lastTime = performance.now();
    const speed = 1 / Math.max(0.5, session?.real_seconds_per_tick ?? 5);
    const step = (now: number) => {
      const dt = (now - lastTime) / 1000;
      lastTime = now;
      const cur = tickFloatRef.current;
      if (cur >= target) {
        tickFloatRef.current = target;
        return;
      }
      tickFloatRef.current = Math.min(target, cur + dt * speed);
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [allTicks.length, session?.real_seconds_per_tick]);

  const replay: Replay | null = useMemo(() => {
    if (allTicks.length === 0) return null;
    return {
      match_id: sessionId,
      outcome: session?.outcome ?? "RUNNING",
      total_ticks: allTicks.length,
      ticks: allTicks,
      metrics: {} as SimulationMetrics,
    };
  }, [allTicks, sessionId, session?.outcome]);

  const onLeave = () => setSession(null);

  if (sessionLost) {
    return (
      <main className="flex-1 flex items-center justify-center p-8">
        <div
          className="mil-panel max-w-[520px] w-full p-6 text-center"
          style={{ borderColor: "#5c1f1f" }}
        >
          <div className="text-[12px] tracking-[0.18em] uppercase font-bold mb-3" style={{ color: "#ffb4ab" }}>
            ⚠ Session lost
          </div>
          <div className="text-[12px] text-dim leading-relaxed mb-4">
            The backend no longer knows about session{" "}
            <span className="font-mono" style={{ color: "var(--cyan)" }}>
              {sessionId}
            </span>
            . Battle sessions are kept in memory only — the backend likely
            restarted (dev hot-reload, container restart, or crash). Start a
            new session to continue.
          </div>
          <button
            onClick={onLeave}
            className="mil-btn mil-btn-primary w-full"
          >
            ← BACK TO SETUP
          </button>
        </div>
      </main>
    );
  }

  return (
    <>
      <RoomSubTabs current={room} onChange={setRoom} />
      <SessionTopBar session={session} onLeave={onLeave} loadingInitial={loadingInitial} />
      {error && (
        <div
          className="px-4 py-2 text-[11px]"
          style={{
            background: "rgba(93,0,10,0.25)",
            borderBottom: "1px solid #5c1f1f",
            color: "#ffb4ab",
          }}
        >
          ⚠ {error}
        </div>
      )}
      <main className="flex-1 flex" style={{ minHeight: 0, overflow: "hidden" }}>
        {room === "realtime" && (
          <RealtimeRoom session={session} replay={replay} tickFloatRef={tickFloatRef} />
        )}
        {room === "24h" && <PlanRoom24H session={session} />}
        {room === "72h" && <PlanRoom72H session={session} />}
      </main>
    </>
  );
}

function RoomSubTabs({
  current,
  onChange,
}: {
  current: Room;
  onChange: (r: Room) => void;
}) {
  return (
    <div
      className="flex items-center gap-1 px-4 h-10 flex-shrink-0"
      style={{ borderBottom: "1px solid var(--mil)", background: "#161616" }}
    >
      {ROOMS.map((r) => {
        const active = r.id === current;
        return (
          <button
            key={r.id}
            onClick={() => onChange(r.id)}
            className="px-3 h-full text-[11px] tracking-[0.18em] uppercase font-bold flex items-center gap-2"
            style={{
              color: active ? "var(--cyan)" : "var(--text-dim)",
              borderBottom: active ? "2px solid var(--cyan)" : "2px solid transparent",
              background: active ? "rgba(0,229,255,0.04)" : "transparent",
            }}
          >
            {r.label}
            <span
              className="text-[9px] tracking-[0.12em] font-normal"
              style={{ color: active ? "var(--text-dim)" : "#5a5d65" }}
            >
              · {r.sub}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function SessionTopBar({
  session,
  onLeave,
  loadingInitial,
}: {
  session: BattleSession | null;
  onLeave: () => void;
  loadingInitial: boolean;
}) {
  const [busy, setBusy] = useState(false);

  const onPause = async () => {
    if (!session) return;
    setBusy(true);
    try {
      await pauseBattle(session.session_id);
    } finally {
      setBusy(false);
    }
  };
  const onResume = async () => {
    if (!session) return;
    setBusy(true);
    try {
      await resumeBattle(session.session_id);
    } finally {
      setBusy(false);
    }
  };
  const onStop = async () => {
    if (!session) return;
    if (!confirm(`Stop battle session ${session.session_id}?`)) return;
    setBusy(true);
    try {
      await stopBattle(session.session_id);
    } finally {
      setBusy(false);
    }
  };

  const statusColor =
    session?.status === "running"
      ? "var(--gold)"
      : session?.status === "paused"
        ? "var(--text-dim)"
        : session?.status === "completed"
          ? "var(--cyan)"
          : session?.status === "failed"
            ? "#ffb4ab"
            : "var(--text-dim)";

  const simTime = session ? formatSimClock(session.sim_time_minutes) : "--:--";
  const realElapsed = session
    ? Math.floor((session.current_tick * session.real_seconds_per_tick))
    : 0;

  return (
    <div
      className="px-3 py-2 flex items-center gap-4 flex-shrink-0 text-[11px] font-mono"
      style={{ borderBottom: "1px solid var(--mil)", background: "#131313" }}
    >
      <span className="text-dim tracking-[0.18em] uppercase">SESSION</span>
      <span style={{ color: "var(--cyan)" }}>{session?.session_id ?? "…"}</span>
      <span className="text-dim">·</span>
      <span
        className="px-2 py-0.5 uppercase tracking-[0.16em] font-bold"
        style={{ border: `1px solid ${statusColor}`, color: statusColor }}
      >
        {session?.status ?? (loadingInitial ? "loading…" : "?")}
      </span>
      <span className="text-dim">·</span>
      <span>
        SIM CLOCK <span style={{ color: "var(--cyan)" }}>{simTime}</span>
      </span>
      <span className="text-dim">·</span>
      <span>
        TICK{" "}
        <span style={{ color: "var(--cyan)" }}>
          {session?.current_tick ?? 0}
        </span>
        /{session?.max_ticks ?? 0}
      </span>
      <span className="text-dim">·</span>
      <span>REAL +{formatSeconds(realElapsed)}</span>
      <span className="text-dim">·</span>
      <span>
        ADVISOR {session?.advisor_calls ?? 0} calls · ${(session?.advisor_cost_usd ?? 0).toFixed(4)}
      </span>

      <div className="ml-auto flex items-center gap-2">
        {session && session.status === "running" && (
          <button
            onClick={onPause}
            disabled={busy}
            className="mil-btn mil-btn-sm"
            title="Pause the wall-clock pacer"
          >
            ▌▌ PAUSE
          </button>
        )}
        {session && session.status === "paused" && (
          <button
            onClick={onResume}
            disabled={busy}
            className="mil-btn mil-btn-sm"
            style={{ color: "var(--gold)" }}
          >
            ▶ RESUME
          </button>
        )}
        {session &&
          (session.status === "running" || session.status === "paused") && (
            <button
              onClick={onStop}
              disabled={busy}
              className="mil-btn mil-btn-sm"
              style={{ color: "#ffb4ab", borderColor: "#5c1f1f" }}
            >
              ■ STOP
            </button>
          )}
        <button onClick={onLeave} className="mil-btn mil-btn-sm">
          ← LEAVE
        </button>
      </div>
    </div>
  );
}

// ===========================================================================
// REALTIME ROOM — map + suggestions + action log
// ===========================================================================

function RealtimeRoom({
  session,
  replay,
  tickFloatRef,
}: {
  session: BattleSession | null;
  replay: Replay | null;
  tickFloatRef: React.MutableRefObject<number>;
}) {
  const [picking, setPicking] = useState<number | null>(null);
  const [pickError, setPickError] = useState<string | null>(null);

  const onPick = async (idx: number) => {
    if (!session || !session.current_suggestions) return;
    setPicking(idx);
    setPickError(null);
    try {
      await pickBattleSuggestion(session.session_id, {
        suggestion_id: session.current_suggestions.suggestion_id,
        index: idx,
      });
    } catch (e) {
      setPickError(String(e));
    } finally {
      setPicking(null);
    }
  };

  const cur = session?.current_suggestions;
  const alreadyPicked = cur?.chosen_index !== null && cur?.chosen_index !== undefined;

  return (
    <>
      {/* CENTER — full-bleed map */}
      <div
        className="flex-1 flex items-center justify-center"
        style={{ minWidth: 0, background: "#0f0f0f" }}
      >
        {replay ? (
          <div className="w-full h-full p-2">
            <TacticalMap replay={replay} tickFloatRef={tickFloatRef} fit="contain" />
          </div>
        ) : (
          <EmptyState
            title="Awaiting first tick"
            description="The simulation thread is warming up. Battle ticks should begin within a few seconds."
          />
        )}
      </div>

      {/* RIGHT RAIL — live advisor suggestions */}
      <aside
        className="flex-shrink-0 flex flex-col"
        style={{
          width: 380,
          borderLeft: "1px solid var(--mil)",
          background: "#131313",
        }}
      >
        <div
          className="h-10 px-3 flex items-center text-[11px] tracking-[0.18em] uppercase font-bold flex-shrink-0"
          style={{
            color: "var(--cyan)",
            borderBottom: "1px solid var(--mil)",
            background: "#161616",
          }}
        >
          LIVE ADVISOR
          <span className="ml-auto text-[10px] text-dim normal-case tracking-normal">
            every {session?.advisor_interval_seconds ?? 15}s
          </span>
        </div>

        <div className="flex-1 overflow-y-auto p-3 space-y-3">
          {!cur && (
            <div className="text-[11px] text-dim">
              No suggestions yet. The advisor calls the LLM every{" "}
              {session?.advisor_interval_seconds ?? 15} seconds of real time —
              first batch will appear shortly after the session starts.
            </div>
          )}

          {cur && (
            <>
              <div>
                <div className="mil-label mb-1">SITUATION · TICK {cur.tick}</div>
                <div
                  className="text-[11px] leading-relaxed p-2"
                  style={{ background: "rgba(28,27,27,0.4)", color: "var(--text-dim)" }}
                >
                  {cur.situation || "(no situation summary)"}
                </div>
              </div>

              {pickError && (
                <div
                  className="p-2 text-[11px] text-danger"
                  style={{ border: "1px solid #5c1f1f" }}
                >
                  ⚠ {pickError}
                </div>
              )}

              <div className="mil-label">SUGGESTED COUNTER-ACTIONS</div>

              {cur.items.length === 0 && (
                <div className="text-[11px] text-dim">
                  Advisor returned no executable suggestions this round.
                </div>
              )}

              {cur.items.map((item, i) => (
                <SuggestionCard
                  key={i}
                  item={item}
                  index={i}
                  picked={cur.chosen_index === i}
                  disabled={alreadyPicked || picking !== null || session?.status !== "running"}
                  onPick={() => onPick(i)}
                  pending={picking === i}
                />
              ))}

              {alreadyPicked && (
                <div className="text-[10px] text-dim italic">
                  Action queued. Next advisor call refreshes suggestions.
                </div>
              )}
            </>
          )}
        </div>
      </aside>
    </>
  );
}

function SuggestionCard({
  item,
  index,
  picked,
  disabled,
  pending,
  onPick,
}: {
  item: BattleSuggestionItem;
  index: number;
  picked: boolean;
  disabled: boolean;
  pending: boolean;
  onPick: () => void;
}) {
  const urgencyColor =
    item.urgency === "high"
      ? "#ffb4ab"
      : item.urgency === "medium"
        ? "var(--gold)"
        : "var(--text-dim)";
  const cmd = item.command;
  const cmdSummary = [
    cmd.type.toUpperCase(),
    cmd.aircraft_type !== "any" ? cmd.aircraft_type : null,
    cmd.count > 1 ? `x${cmd.count}` : null,
    cmd.from_base ? `from ${cmd.from_base}` : null,
    cmd.intercept_target ? `→ ${cmd.intercept_target}` : null,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <div
      className="p-2"
      style={{
        background: picked ? "rgba(0,229,255,0.08)" : "rgba(28,27,27,0.4)",
        border: picked ? "1px solid var(--cyan)" : "1px solid var(--mil)",
      }}
    >
      <div className="flex items-start gap-2 mb-1">
        <span
          className="text-[9px] px-1.5 py-0.5 font-bold tracking-[0.16em] uppercase flex-shrink-0"
          style={{ border: `1px solid ${urgencyColor}`, color: urgencyColor }}
        >
          {item.urgency}
        </span>
        <span className="text-[11px] font-bold" style={{ color: "var(--cyan)" }}>
          {index + 1}. {item.title}
        </span>
      </div>
      <div className="text-[10px] text-dim leading-relaxed mb-1">{item.rationale}</div>
      <div className="text-[10px] font-mono text-dim mb-2">→ {cmdSummary}</div>
      <button
        onClick={onPick}
        disabled={disabled}
        className="mil-btn mil-btn-sm w-full"
        style={
          picked
            ? { color: "var(--cyan)", borderColor: "var(--cyan)" }
            : undefined
        }
      >
        {pending ? "◌ QUEUEING…" : picked ? "✓ EXECUTED" : "▶ EXECUTE"}
      </button>
    </div>
  );
}

// ===========================================================================
// 24H ROOM — ATO summary + intel feed + planning assumptions
// ===========================================================================

function PlanRoom24H({ session }: { session: BattleSession | null }) {
  const [intelKind, setIntelKind] = useState("new_threat");
  const [intelText, setIntelText] = useState("");
  const [recText, setRecText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const onInjectIntel = async () => {
    if (!session || !intelText.trim()) return;
    setBusy(true);
    setErr(null);
    try {
      await injectBattleIntel(session.session_id, {
        kind: intelKind,
        summary: intelText.trim(),
      });
      setIntelText("");
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  };

  const onAddRec = async () => {
    if (!session || !recText.trim()) return;
    setBusy(true);
    setErr(null);
    try {
      await addBattleRecommendation(session.session_id, { text: recText.trim() });
      setRecText("");
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  };

  const ato = session?.ato_summary;
  const intel = (session?.intel_log ?? []).slice().reverse();

  return (
    <div className="flex-1 grid grid-cols-3 gap-3 p-3 overflow-hidden">
      {/* LEFT — ATO summary */}
      <section className="flex flex-col mil-panel" style={{ minHeight: 0 }}>
        <div className="mil-panel-header">CURRENT ATO</div>
        <div className="mil-panel-body overflow-y-auto space-y-3">
          {!ato ? (
            <div className="text-[11px] text-dim">No ATO loaded.</div>
          ) : (
            <>
              <div>
                <div className="mil-label">PLAN</div>
                <div className="text-[12px]" style={{ color: "var(--cyan)" }}>
                  {ato.plan_name}
                </div>
                <div className="text-[10px] text-dim mt-1">{ato.description}</div>
              </div>
              <div>
                <div className="mil-label mb-1">ACTIONS · {ato.total_actions}</div>
                <div className="text-[11px] font-mono space-y-0.5">
                  {Object.entries(ato.by_aircraft_type).map(([k, v]) => (
                    <div key={k} className="flex justify-between">
                      <span className="text-dim">{k}</span>
                      <span>{v}</span>
                    </div>
                  ))}
                </div>
              </div>
              <div>
                <div className="mil-label mb-1">TIMELINE BUCKETS</div>
                <div className="text-[11px] font-mono space-y-0.5">
                  <BucketRow label="Early" count={ato.timeline_buckets.early} total={ato.total_actions} />
                  <BucketRow label="Mid" count={ato.timeline_buckets.mid} total={ato.total_actions} />
                  <BucketRow label="Late" count={ato.timeline_buckets.late} total={ato.total_actions} />
                </div>
                <div className="text-[10px] text-dim mt-2">
                  Last action at sim tick {ato.last_action_tick} (~{formatSimClock(ato.last_action_tick * (session?.tick_minutes ?? 5))} elapsed)
                </div>
              </div>
            </>
          )}
        </div>
      </section>

      {/* CENTER — intel feed */}
      <section className="flex flex-col mil-panel" style={{ minHeight: 0 }}>
        <div className="mil-panel-header">INTEL FEED</div>
        <div className="mil-panel-body overflow-y-auto space-y-2">
          {intel.length === 0 ? (
            <div className="text-[11px] text-dim">
              No intel yet. Significant battle events flow in here automatically.
            </div>
          ) : (
            intel.map((i, idx) => (
              <div
                key={idx}
                className="p-2 text-[11px]"
                style={{
                  background: "rgba(28,27,27,0.4)",
                  borderLeft:
                    i.kind === "civilian_casualties" || i.kind === "location_destroyed"
                      ? "2px solid #ffb4ab"
                      : i.kind === "weapons_delivered" || i.kind === "launch_disabled"
                        ? "2px solid var(--gold)"
                        : "2px solid var(--cyan)",
                }}
              >
                <div className="flex justify-between text-[10px] text-dim mb-0.5 font-mono">
                  <span>{i.kind.toUpperCase()}</span>
                  <span>T{i.tick}</span>
                </div>
                <div>{i.summary}</div>
              </div>
            ))
          )}
        </div>
        <div
          className="px-3 py-2 flex-shrink-0 space-y-2"
          style={{ borderTop: "1px solid var(--mil)", background: "#0f0f0f" }}
        >
          <div className="mil-label">INJECT INTEL</div>
          <div className="flex gap-2">
            <select
              value={intelKind}
              onChange={(e) => setIntelKind(e.target.value)}
              className="mil-select text-[10px]"
              style={{ width: 130 }}
            >
              <option value="new_threat">new_threat</option>
              <option value="new_weapon">new_weapon</option>
              <option value="performance_change">performance_change</option>
              <option value="tactic_change">tactic_change</option>
              <option value="other">other</option>
            </select>
            <input
              type="text"
              value={intelText}
              onChange={(e) => setIntelText(e.target.value)}
              placeholder="e.g. New long-range AAM identified on bomber escorts"
              className="mil-input flex-1 text-[11px]"
            />
            <button
              onClick={onInjectIntel}
              disabled={busy || !intelText.trim() || !session}
              className="mil-btn mil-btn-sm"
            >
              + ADD
            </button>
          </div>
          {err && <div className="text-danger text-[10px]">⚠ {err}</div>}
        </div>
      </section>

      {/* RIGHT — assumptions + recommendations to feed 72H */}
      <section className="flex flex-col mil-panel" style={{ minHeight: 0 }}>
        <div className="mil-panel-header">PLANNING STATE</div>
        <div className="mil-panel-body overflow-y-auto space-y-3">
          <div>
            <div className="mil-label mb-1">ASSUMPTIONS</div>
            <ul className="space-y-1">
              {(session?.planning_assumptions ?? []).map((a, i) => (
                <li
                  key={i}
                  className="text-[11px] p-1.5"
                  style={{ background: "rgba(28,27,27,0.4)" }}
                >
                  · {a}
                </li>
              ))}
            </ul>
          </div>
          <div>
            <div className="mil-label mb-1">RECOMMENDATIONS → 72H</div>
            <ul className="space-y-1 mb-2">
              {(session?.recommendations_24h ?? []).length === 0 && (
                <li className="text-[11px] text-dim italic">none yet</li>
              )}
              {(session?.recommendations_24h ?? []).map((r, i) => (
                <li
                  key={i}
                  className="text-[11px] p-1.5"
                  style={{
                    background: "rgba(28,27,27,0.4)",
                    borderLeft: "2px solid var(--gold)",
                  }}
                >
                  ⇡ {r}
                </li>
              ))}
            </ul>
            <textarea
              rows={2}
              value={recText}
              onChange={(e) => setRecText(e.target.value)}
              placeholder="e.g. Tighten CAP rotation around capital — current ATO over-commits early"
              className="mil-input w-full text-[11px]"
            />
            <button
              onClick={onAddRec}
              disabled={busy || !recText.trim() || !session}
              className="mil-btn mil-btn-sm w-full mt-1"
            >
              ⇡ FORWARD TO 72H
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}

function BucketRow({ label, count, total }: { label: string; count: number; total: number }) {
  const pct = total > 0 ? (count / total) * 100 : 0;
  return (
    <div>
      <div className="flex justify-between">
        <span className="text-dim">{label}</span>
        <span>
          {count} ({pct.toFixed(0)}%)
        </span>
      </div>
      <div style={{ height: 3, background: "rgba(67,71,79,0.35)", marginTop: 2 }}>
        <div
          style={{
            height: "100%",
            width: `${pct}%`,
            background: "var(--cyan)",
          }}
        />
      </div>
    </div>
  );
}

// ===========================================================================
// 72H ROOM — lessons + scorecard + doctrine impact
// ===========================================================================

function PlanRoom72H({ session }: { session: BattleSession | null }) {
  const lessons = (session?.lessons_log ?? []).slice().reverse();
  const recs = session?.recommendations_24h ?? [];
  const totalCost = session?.advisor_cost_usd ?? 0;
  const totalCalls = session?.advisor_calls ?? 0;
  const simHours = (session?.sim_time_minutes ?? 0) / 60;

  return (
    <div className="flex-1 grid grid-cols-3 gap-3 p-3 overflow-hidden">
      {/* LEFT — scorecard / metadata */}
      <section className="flex flex-col mil-panel" style={{ minHeight: 0 }}>
        <div className="mil-panel-header">SESSION SCORECARD</div>
        <div className="mil-panel-body overflow-y-auto space-y-3 text-[11px] font-mono">
          <ScorecardRow label="Status" value={(session?.status ?? "?").toUpperCase()} />
          <ScorecardRow label="Outcome" value={session?.outcome ?? "—"} />
          <ScorecardRow label="Sim time elapsed" value={`${simHours.toFixed(2)} h`} />
          <ScorecardRow label="Ticks completed" value={`${session?.current_tick ?? 0}/${session?.max_ticks ?? 0}`} />
          <ScorecardRow label="Operator picks" value={String(session?.action_log.length ?? 0)} />
          <ScorecardRow label="Intel events" value={String(session?.intel_log.length ?? 0)} />
          <ScorecardRow label="Lessons recorded" value={String(session?.lessons_log.length ?? 0)} />
          <hr className="mil-divider" />
          <ScorecardRow label="LLM advisor calls" value={String(totalCalls)} />
          <ScorecardRow label="LLM cost (USD)" value={`$${totalCost.toFixed(4)}`} />
          <ScorecardRow
            label="Advisor cadence"
            value={`every ${session?.advisor_interval_seconds ?? 15}s real`}
          />
        </div>
      </section>

      {/* CENTER — lessons timeline */}
      <section className="flex flex-col mil-panel" style={{ minHeight: 0 }}>
        <div className="mil-panel-header">LESSONS TIMELINE · {lessons.length}</div>
        <div className="mil-panel-body overflow-y-auto space-y-2">
          {lessons.length === 0 ? (
            <div className="text-[11px] text-dim">
              No lessons recorded yet. Operator picks, significant battle events,
              and the final outcome populate this feed.
            </div>
          ) : (
            lessons.map((l, idx) => {
              const stripe =
                l.kind === "user"
                  ? "var(--cyan)"
                  : l.kind === "ai"
                    ? "var(--gold)"
                    : "var(--text-dim)";
              return (
                <div
                  key={idx}
                  className="p-2 text-[11px]"
                  style={{
                    background: "rgba(28,27,27,0.4)",
                    borderLeft: `2px solid ${stripe}`,
                  }}
                >
                  <div className="flex justify-between text-[10px] text-dim mb-1 font-mono">
                    <span style={{ color: stripe }}>{l.kind.toUpperCase()}</span>
                    <span>T{l.tick}</span>
                  </div>
                  <div>{l.summary}</div>
                </div>
              );
            })
          )}
        </div>
      </section>

      {/* RIGHT — doctrine impact preview */}
      <section className="flex flex-col mil-panel" style={{ minHeight: 0 }}>
        <div className="mil-panel-header">DOCTRINE FEEDBACK</div>
        <div className="mil-panel-body overflow-y-auto space-y-3 text-[11px]">
          <div>
            <div className="mil-label mb-1">FORWARDED FROM 24H · {recs.length}</div>
            {recs.length === 0 ? (
              <div className="text-dim italic">
                No recommendations forwarded yet. Use the 24H room to send observations
                that should be considered for next-cycle doctrine updates.
              </div>
            ) : (
              <ul className="space-y-1">
                {recs.map((r, i) => (
                  <li
                    key={i}
                    className="p-1.5"
                    style={{
                      background: "rgba(28,27,27,0.4)",
                      borderLeft: "2px solid var(--gold)",
                    }}
                  >
                    {r}
                  </li>
                ))}
              </ul>
            )}
          </div>
          <hr className="mil-divider" />
          <div>
            <div className="mil-label mb-1">NEXT-CYCLE PREVIEW</div>
            <div className="text-dim leading-relaxed">
              These lessons + recommendations feed into the next-cycle planning loop.
              In production, the doctrine synthesizer would weigh them against
              accumulated brain knowledge to decide additions, reinforcements, and
              supersessions.
            </div>
            <div className="text-dim leading-relaxed mt-2">
              For now this is a preview — the brain is not auto-modified during
              a Battle session. Use the existing TRAIN flow to fold these
              insights into a new brain version.
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

function ScorecardRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between">
      <span className="text-dim">{label}</span>
      <span>{value}</span>
    </div>
  );
}

// ===========================================================================
// helpers
// ===========================================================================

function mergeTickHistory(prev: ReplayTick[], incoming: ReplayTick[]): ReplayTick[] {
  if (incoming.length === 0) return prev;
  const seen = new Set(prev.map((t) => t.tick));
  const additions = incoming.filter((t) => !seen.has(t.tick));
  if (additions.length === 0) return prev;
  return [...prev, ...additions].sort((a, b) => a.tick - b.tick);
}

function formatSimClock(simMinutes: number): string {
  const h = Math.floor(simMinutes / 60);
  const m = Math.floor(simMinutes % 60);
  return `${String(h).padStart(2, "0")}h${String(m).padStart(2, "0")}m`;
}

function formatSeconds(s: number): string {
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return `${m}m${String(sec).padStart(2, "0")}s`;
}
