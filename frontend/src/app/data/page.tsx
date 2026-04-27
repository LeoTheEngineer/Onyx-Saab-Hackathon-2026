"use client";

/**
 * DATA — Phase 7 input dataset workspace.
 *
 * Scope (per Q1/Q3): just attack plans + sets. Doctrine + rules live in
 * Brain. Scenario settings live behind the gear icon. Knowledge tab gone.
 *
 * Layout:
 *   ┌────────────────┬──────────────────────────────────────┐
 *   │ ATTACK SETS    │ Selected set's plans + actions       │
 *   │ + create form  │  ─ plan list (click = inspect json)  │
 *   │ + list         │  ─ generate random / AI into set     │
 *   └────────────────┴──────────────────────────────────────┘
 *
 * Non-scrollable. Both columns scroll independently.
 *
 * Advanced editing (per-plan composition, removing plans, set rename)
 * links to the legacy /attacks page so we don't reproduce 768 lines of
 * forms in this Phase 7 cut.
 */

import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { Header } from "@/components/mil/Header";
import { useToast } from "@/components/mil/Toast";
import {
  createAttackSet,
  deleteAttackSet,
  generateIntoSet,
  getAttackSet,
  getGenerateStatus,
  listAttackSets,
  type AttackPlan,
  type AttackSet,
  type AttackSetDetail,
  type GenerateStatus,
} from "@/lib/api";

const POLL_INTERVAL_MS = 1500;

export default function DataPage() {
  return (
    <Suspense fallback={<DataSkeleton />}>
      <DataInner />
    </Suspense>
  );
}

function DataSkeleton() {
  return (
    <div className="h-screen flex flex-col">
      <Header />
      <div className="flex-1 flex items-center justify-center text-dim text-xs">
        loading…
      </div>
    </div>
  );
}

function DataInner() {
  const router = useRouter();
  const params = useSearchParams();
  const selectedSetId = params.get("set") ?? "";

  const [sets, setSets] = useState<AttackSet[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loadingList, setLoadingList] = useState(true);

  const refreshList = async () => {
    try {
      const r = await listAttackSets();
      setSets(r.sets);
      if (!selectedSetId && r.sets[0]) {
        setSelected(r.sets[0].set_id);
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setLoadingList(false);
    }
  };

  useEffect(() => {
    refreshList();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setSelected = (id: string) => {
    const next = new URLSearchParams();
    if (id) next.set("set", id);
    router.replace(`/data${next.toString() ? `?${next.toString()}` : ""}`);
  };

  return (
    <div className="h-screen flex flex-col" style={{ overflow: "hidden" }}>
      <Header />
      {error && (
        <div
          className="px-4 py-2 text-[11px] flex-shrink-0"
          style={{
            background: "rgba(93,0,10,0.25)",
            borderBottom: "1px solid #5c1f1f",
            color: "#ffb4ab",
          }}
        >
          ⚠ {error}
        </div>
      )}
      <main
        className="flex-1 flex"
        style={{ minHeight: 0, overflow: "hidden" }}
      >
        <SetsRail
          sets={sets}
          loading={loadingList}
          selectedId={selectedSetId}
          onSelect={(s) => setSelected(s.set_id)}
          onCreated={refreshList}
        />
        <div className="flex-1 flex flex-col" style={{ minWidth: 0 }}>
          {selectedSetId ? (
            <SetDetailView
              key={selectedSetId}
              setId={selectedSetId}
              onAfterMutation={refreshList}
              onDeleted={() => {
                setSelected("");
                refreshList();
              }}
            />
          ) : (
            <div className="flex-1 flex items-center justify-center text-dim text-xs">
              {loadingList
                ? "loading…"
                : sets.length === 0
                  ? "Create an attack set on the left to start."
                  : "Select an attack set on the left."}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}

// ===========================================================================
// LEFT — sets list + create
// ===========================================================================

function SetsRail({
  sets,
  loading,
  selectedId,
  onSelect,
  onCreated,
}: {
  sets: AttackSet[];
  loading: boolean;
  selectedId: string;
  onSelect: (s: AttackSet) => void;
  onCreated: () => void | Promise<void>;
}) {
  const toast = useToast();
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");

  const onCreate = async () => {
    if (!newName.trim()) return;
    setCreating(true);
    try {
      await createAttackSet({ name: newName.trim() });
      setNewName("");
      await onCreated();
      toast.push({ kind: "success", message: "Attack set created" });
    } catch (e) {
      toast.push({ kind: "error", message: String(e) });
    } finally {
      setCreating(false);
    }
  };

  return (
    <aside
      className="flex-shrink-0 flex flex-col"
      style={{
        width: 320,
        borderRight: "1px solid var(--mil)",
        background: "#131313",
      }}
    >
      <div
        className="px-3 h-10 flex items-center flex-shrink-0"
        style={{
          borderBottom: "1px solid var(--mil)",
          background: "#161616",
        }}
      >
        <span
          className="font-bold tracking-[0.18em] uppercase text-[11px]"
          style={{ color: "var(--cyan)" }}
        >
          ATTACK SETS · {sets.length}
        </span>
      </div>

      <div
        className="p-2 flex gap-1 flex-shrink-0"
        style={{ borderBottom: "1px solid var(--mil)" }}
      >
        <input
          type="text"
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") onCreate();
          }}
          placeholder="new set name"
          className="mil-input flex-1 text-[11px]"
        />
        <button
          onClick={onCreate}
          disabled={creating || !newName.trim()}
          className="mil-btn mil-btn-primary mil-btn-sm"
        >
          +
        </button>
      </div>

      <div className="flex-1 overflow-y-auto">
        {loading && (
          <div className="p-3 text-[11px] text-dim">loading…</div>
        )}
        {!loading && sets.length === 0 && (
          <div className="p-3 text-[11px] text-dim">
            Create your first attack set above. Then generate plans into it (random or AI-crafted).
          </div>
        )}
        {sets.map((s) => {
          const active = s.set_id === selectedId;
          return (
            <button
              key={s.set_id}
              onClick={() => onSelect(s)}
              className="w-full text-left p-3"
              style={{
                background: active ? "rgba(0,229,255,0.06)" : "transparent",
                borderLeft: active
                  ? "2px solid var(--cyan)"
                  : "2px solid transparent",
                borderBottom: "1px solid #1c1b1b",
              }}
            >
              <div
                className="text-[12px] truncate"
                style={{ color: active ? "var(--cyan)" : "#e5e2e1" }}
              >
                {s.name}
              </div>
              <div className="text-[10px] text-dim font-mono mt-0.5">
                {s.plan_count} plan{s.plan_count === 1 ? "" : "s"} ·{" "}
                {s.source}
              </div>
            </button>
          );
        })}
      </div>

      <div
        className="p-2 flex-shrink-0 text-[10px] text-dim"
        style={{ borderTop: "1px solid var(--mil)" }}
      >
        For per-plan editing, jump to the{" "}
        <Link href="/attacks" className="text-accent">
          legacy editor
        </Link>
        .
      </div>
    </aside>
  );
}

// ===========================================================================
// RIGHT — set detail: plans + generators
// ===========================================================================

type GenMode = "random" | "ai";

function SetDetailView({
  setId,
  onAfterMutation,
  onDeleted,
}: {
  setId: string;
  onAfterMutation: () => void | Promise<void>;
  onDeleted: () => void;
}) {
  const toast = useToast();
  const [detail, setDetail] = useState<AttackSetDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [genStatus, setGenStatus] = useState<GenerateStatus | null>(null);

  // Generator form state
  const [mode, setMode] = useState<GenMode>("random");
  const [count, setCount] = useState(4);
  const [seed, setSeed] = useState(1);
  const [aiPrompt, setAiPrompt] = useState("");
  const [starting, setStarting] = useState(false);

  // Inspector state — clicked plan to view its JSON
  const [inspectingPlan, setInspectingPlan] = useState<AttackPlan | null>(null);

  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const refresh = async () => {
    setLoading(true);
    try {
      const d = await getAttackSet(setId);
      setDetail(d);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    refresh();
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setId]);

  const startPoll = () => {
    if (pollRef.current) clearInterval(pollRef.current);
    const tick = async () => {
      try {
        const s = await getGenerateStatus(setId);
        setGenStatus(s);
        if (!s.in_progress) {
          if (pollRef.current) clearInterval(pollRef.current);
          pollRef.current = null;
          await refresh();
          await onAfterMutation();
          if (s.failed > 0) {
            toast.push({
              kind: "error",
              message: `Generation done: ${s.completed} ok, ${s.failed} failed`,
            });
          } else {
            toast.push({
              kind: "success",
              message: `Generated ${s.completed} new plan${s.completed === 1 ? "" : "s"}`,
            });
          }
        }
      } catch (e) {
        if (pollRef.current) clearInterval(pollRef.current);
        pollRef.current = null;
        toast.push({ kind: "error", message: String(e) });
      }
    };
    pollRef.current = setInterval(tick, POLL_INTERVAL_MS);
    tick();
  };

  const onGenerate = async () => {
    if (mode === "ai" && !aiPrompt.trim()) {
      toast.push({ kind: "error", message: "Enter a prompt for AI generation" });
      return;
    }
    setStarting(true);
    try {
      const res = await generateIntoSet(setId, {
        mode,
        count,
        seed,
        prompt: mode === "ai" ? aiPrompt.trim() : undefined,
      });
      if (res.status === "completed") {
        await refresh();
        await onAfterMutation();
        toast.push({
          kind: "success",
          message: `Generated ${res.completed} plan${res.completed === 1 ? "" : "s"}`,
        });
      } else {
        // started — poll until done
        startPoll();
      }
    } catch (e) {
      toast.push({ kind: "error", message: String(e) });
    } finally {
      setStarting(false);
    }
  };

  const onDelete = async () => {
    if (!detail) return;
    if (!confirm(`Delete attack set "${detail.name}"? Plans inside remain.`)) return;
    try {
      await deleteAttackSet(setId);
      toast.push({ message: "Set deleted" });
      onDeleted();
    } catch (e) {
      toast.push({ kind: "error", message: String(e) });
    }
  };

  const inProgress = !!genStatus?.in_progress;

  if (loading && !detail) {
    return (
      <div className="flex-1 flex items-center justify-center text-dim text-xs">
        loading…
      </div>
    );
  }

  if (!detail) {
    return (
      <div className="flex-1 flex items-center justify-center text-dim text-xs">
        {error ?? "set not found"}
      </div>
    );
  }

  return (
    <div
      className="flex-1 flex flex-col"
      style={{ minHeight: 0, overflow: "hidden" }}
    >
      {/* Header strip */}
      <div
        className="flex-shrink-0 px-4 py-2 flex items-center justify-between gap-4"
        style={{
          borderBottom: "1px solid var(--mil)",
          background: "#161616",
        }}
      >
        <div className="min-w-0">
          <div
            className="text-[14px] font-bold truncate"
            style={{ color: "#e5e2e1" }}
          >
            {detail.name}
          </div>
          <div className="text-[10px] text-dim font-mono">
            {detail.set_id} · {detail.plans.length} plans · src {detail.source}
          </div>
        </div>
        <div className="flex gap-2 flex-shrink-0">
          <Link
            href={`/attacks?set=${encodeURIComponent(setId)}`}
            className="mil-btn mil-btn-sm no-underline"
          >
            EDIT IN LEGACY →
          </Link>
          <button
            onClick={onDelete}
            disabled={inProgress}
            className="mil-btn mil-btn-sm"
            style={{ color: "#ffb4ab" }}
          >
            DELETE SET
          </button>
        </div>
      </div>

      {/* Body — generator + plans list (two rows) */}
      <div
        className="flex-1 grid"
        style={{
          gridTemplateColumns: "1fr",
          gridTemplateRows: "auto minmax(0, 1fr)",
          minHeight: 0,
        }}
      >
        <GeneratorBar
          mode={mode}
          setMode={setMode}
          count={count}
          setCount={setCount}
          seed={seed}
          setSeed={setSeed}
          aiPrompt={aiPrompt}
          setAiPrompt={setAiPrompt}
          starting={starting}
          inProgress={inProgress}
          genStatus={genStatus}
          onGenerate={onGenerate}
        />

        <div
          className="flex flex-col"
          style={{ minHeight: 0, overflow: "hidden" }}
        >
          <div
            className="px-3 h-10 flex items-center flex-shrink-0"
            style={{
              borderBottom: "1px solid var(--mil)",
              background: "#161616",
            }}
          >
            <span
              className="font-bold tracking-[0.18em] uppercase text-[11px]"
              style={{ color: "var(--cyan)" }}
            >
              PLANS · {detail.plans.length}
            </span>
          </div>
          <div className="flex-1 grid" style={{ gridTemplateColumns: "1fr 1fr", minHeight: 0 }}>
            <div
              className="overflow-y-auto"
              style={{ borderRight: "1px solid var(--mil)" }}
            >
              {detail.plans.length === 0 ? (
                <div className="p-3 text-[11px] text-dim">
                  No plans in this set yet. Use the generator above.
                </div>
              ) : (
                detail.plans.map((p) => {
                  const active = inspectingPlan?.plan_id === p.plan_id;
                  return (
                    <button
                      key={p.plan_id}
                      onClick={() => setInspectingPlan(p)}
                      className="w-full text-left p-2"
                      style={{
                        background: active
                          ? "rgba(0,229,255,0.06)"
                          : "transparent",
                        borderLeft: active
                          ? "2px solid var(--cyan)"
                          : "2px solid transparent",
                        borderBottom: "1px solid #1c1b1b",
                      }}
                    >
                      <div
                        className="text-[11px] truncate"
                        style={{ color: active ? "var(--cyan)" : "#e5e2e1" }}
                      >
                        [{p.source.substring(0, 3).toUpperCase()}] {p.name}
                      </div>
                      <div className="text-[10px] text-dim font-mono">
                        {p.actions.length} actions · {p.plan_id}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
            <PlanInspector plan={inspectingPlan ?? detail.plans[0] ?? null} />
          </div>
        </div>
      </div>
    </div>
  );
}

function GeneratorBar({
  mode,
  setMode,
  count,
  setCount,
  seed,
  setSeed,
  aiPrompt,
  setAiPrompt,
  starting,
  inProgress,
  genStatus,
  onGenerate,
}: {
  mode: GenMode;
  setMode: (m: GenMode) => void;
  count: number;
  setCount: (n: number) => void;
  seed: number;
  setSeed: (n: number) => void;
  aiPrompt: string;
  setAiPrompt: (s: string) => void;
  starting: boolean;
  inProgress: boolean;
  genStatus: GenerateStatus | null;
  onGenerate: () => void;
}) {
  const pct = useMemo(() => {
    if (!genStatus || genStatus.requested === 0) return 0;
    return Math.round(
      ((genStatus.completed + genStatus.failed) / genStatus.requested) * 100,
    );
  }, [genStatus]);

  return (
    <div
      className="px-3 py-2 flex-shrink-0 flex items-end gap-3 flex-wrap"
      style={{
        borderBottom: "1px solid var(--mil)",
        background: "#161616",
      }}
    >
      <div>
        <div className="mil-label mb-1">Mode</div>
        <div className="flex">
          <button
            onClick={() => setMode("random")}
            className="mil-btn mil-btn-sm"
            style={{
              background: mode === "random" ? "var(--cyan)" : "transparent",
              color: mode === "random" ? "#0f0f0f" : "var(--text-dim)",
            }}
          >
            RANDOM
          </button>
          <button
            onClick={() => setMode("ai")}
            className="mil-btn mil-btn-sm"
            style={{
              background: mode === "ai" ? "var(--cyan)" : "transparent",
              color: mode === "ai" ? "#0f0f0f" : "var(--text-dim)",
            }}
          >
            AI
          </button>
        </div>
      </div>

      <div>
        <div className="mil-label mb-1">Count</div>
        <input
          type="number"
          min={1}
          max={32}
          value={count}
          onChange={(e) =>
            setCount(Math.max(1, Math.min(32, Number(e.target.value) || 1)))
          }
          className="mil-input text-[11px]"
          style={{ width: 70 }}
        />
      </div>

      {mode === "random" ? (
        <div>
          <div className="mil-label mb-1">Base seed</div>
          <input
            type="number"
            value={seed}
            onChange={(e) => setSeed(Number(e.target.value) || 0)}
            className="mil-input text-[11px]"
            style={{ width: 90 }}
          />
        </div>
      ) : (
        <div className="flex-1 min-w-[280px]">
          <div className="mil-label mb-1">AI prompt</div>
          <input
            type="text"
            value={aiPrompt}
            onChange={(e) => setAiPrompt(e.target.value)}
            placeholder="e.g. saturation bomber waves with drone-swarm decoys"
            className="mil-input text-[11px] w-full"
          />
        </div>
      )}

      <button
        onClick={onGenerate}
        disabled={starting || inProgress}
        className="mil-btn mil-btn-primary mil-btn-sm"
      >
        {starting
          ? "◌ STARTING…"
          : inProgress
            ? "◌ GENERATING…"
            : `▶ GENERATE ${count}`}
      </button>

      {genStatus && (
        <div className="flex items-center gap-2 text-[10px] text-dim font-mono ml-auto">
          {inProgress ? (
            <>
              <div
                style={{
                  width: 120,
                  height: 6,
                  background: "rgba(67, 71, 79, 0.35)",
                  position: "relative",
                }}
              >
                <div
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    height: "100%",
                    width: `${pct}%`,
                    background: "var(--cyan)",
                    transition: "width 0.3s linear",
                  }}
                />
              </div>
              {/*
                The bar advances on completed+failed but the text used to
                show only `completed/requested` — which made the bar look
                "ahead" of the count and confused the operator. Show the
                same numerator the bar uses, with a breakdown so the user
                sees how many actually succeeded.
              */}
              <span>
                {genStatus.completed + genStatus.failed}/{genStatus.requested}
                {genStatus.failed > 0 && (
                  <>
                    {" "}
                    <span style={{ color: "#ffb4ab" }}>
                      ({genStatus.failed} failed)
                    </span>
                  </>
                )}
              </span>
            </>
          ) : (
            <span>last: {genStatus.completed} ok / {genStatus.failed} failed</span>
          )}
        </div>
      )}
    </div>
  );
}

function PlanInspector({ plan }: { plan: AttackPlan | null }) {
  if (!plan) {
    return (
      <div className="p-3 text-[11px] text-dim">
        Select a plan on the left to inspect its JSON.
      </div>
    );
  }
  return (
    <div className="overflow-y-auto p-3 text-[11px] font-mono">
      <div className="text-foreground font-bold mb-1">{plan.name}</div>
      <div className="text-dim text-[10px] mb-2">
        {plan.plan_id} · {plan.source} · {plan.actions.length} actions
      </div>
      {plan.description && (
        <div className="text-dim mb-2 leading-relaxed">{plan.description}</div>
      )}
      <pre
        className="text-[10px] leading-snug"
        style={{
          background: "rgba(28,27,27,0.4)",
          padding: "8px",
          whiteSpace: "pre-wrap",
          wordBreak: "break-word",
        }}
      >
        {JSON.stringify(plan.actions, null, 2)}
      </pre>
    </div>
  );
}
