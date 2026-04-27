"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Header } from "@/components/mil/Header";
import { Panel } from "@/components/mil/Panel";
import { EmptyState } from "@/components/mil/EmptyState";
import { ConfirmButton } from "@/components/mil/ConfirmButton";
import { InlineEdit } from "@/components/mil/InlineEdit";
import { useToast } from "@/components/mil/Toast";
import { ATTACK_PROMPT_CHIPS, PromptChips } from "@/components/mil/PromptChips";
import {
  addPlanToSet,
  createAttackSet,
  deleteAttackSet,
  generateIntoSet,
  getAttackSet,
  getGenerateStatus,
  listAttackSets,
  removePlanFromSet,
  updateAttackSet,
  type AttackSet,
  type AttackSetDetail,
  type GenerateStatus,
} from "@/lib/api";

type GenMode = "random" | "ai";

export default function AttacksPage() {
  const toast = useToast();
  const [sets, setSets] = useState<AttackSet[]>([]);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<AttackSetDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [newName, setNewName] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [creating, setCreating] = useState(false);
  const [createAndGenerate, setCreateAndGenerate] = useState(true);
  const [createGenMode, setCreateGenMode] = useState<GenMode>("random");
  const [createGenCount, setCreateGenCount] = useState(8);
  const [createGenPrompt, setCreateGenPrompt] = useState(
    "Multi-wave bomber attack on Arktholm with drone swarm feints.",
  );

  const [genMode, setGenMode] = useState<GenMode>("random");
  const [genCount, setGenCount] = useState(8);
  // Start at 0 so server and client render identically; seed once on mount.
  const [genSeed, setGenSeed] = useState<number>(0);
  useEffect(() => {
    setGenSeed(Date.now() % 10000);
  }, []);
  const [genPrompt, setGenPrompt] = useState(
    "Multi-wave bomber attack on Arktholm with drone swarm feints.",
  );
  const [generating, setGenerating] = useState(false);
  // Per-set generation status from the backend's polling endpoint. Keyed by
  // set_id so a status badge can render on each row in the list.
  const [statusBySet, setStatusBySet] = useState<Record<string, GenerateStatus>>({});
  const pollerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const activePollSetIdRef = useRef<string | null>(null);

  const refresh = async () => {
    try {
      const res = await listAttackSets();
      setSets(res.sets);
    } catch (e) {
      setError(String(e));
    }
  };

  useEffect(() => {
    refresh();
  }, []);

  const expand = async (setId: string) => {
    if (expandedId === setId) {
      setExpandedId(null);
      setDetail(null);
      return;
    }
    setExpandedId(setId);
    setDetail(null);
    setLoadingDetail(true);
    try {
      const d = await getAttackSet(setId);
      setDetail(d);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoadingDetail(false);
    }
  };

  const onCreateSet = async () => {
    if (!newName.trim()) return;
    if (createAndGenerate && createGenMode === "ai" && !createGenPrompt.trim()) {
      setError("AI prompt is required to generate plans.");
      return;
    }
    setCreating(true);
    setError(null);
    try {
      const created = await createAttackSet({
        name: newName.trim(),
        description: newDescription.trim(),
      });
      if (createAndGenerate) {
        await generateIntoSet(created.set_id, {
          mode: createGenMode,
          count: createGenCount,
          seed:
            createGenMode === "random"
              ? Date.now() % 100000
              : undefined,
          prompt: createGenMode === "ai" ? createGenPrompt : undefined,
        });
      }
      setNewName("");
      setNewDescription("");
      await refresh();
      await expand(created.set_id);
      toast.push({
        kind: "success",
        message: `Created "${created.name}"${
          createAndGenerate ? ` with ${createGenCount} ${createGenMode === "ai" ? "AI" : "random"} plans` : ""
        }`,
      });
    } catch (e) {
      setError(String(e));
      toast.push({ kind: "error", message: String(e) });
    } finally {
      setCreating(false);
    }
  };

  const stopPolling = () => {
    if (pollerRef.current) {
      clearInterval(pollerRef.current);
      pollerRef.current = null;
    }
    activePollSetIdRef.current = null;
  };

  const startPolling = (setId: string) => {
    stopPolling();
    activePollSetIdRef.current = setId;
    const tick = async () => {
      if (activePollSetIdRef.current !== setId) return;
      try {
        const [status, fresh] = await Promise.all([
          getGenerateStatus(setId),
          getAttackSet(setId),
        ]);
        setStatusBySet((prev) => ({ ...prev, [setId]: status }));
        // If this set is currently expanded, refresh its detail so plans
        // appear live in the UI as the backend persists each one.
        if (expandedId === setId) {
          setDetail(fresh);
        }
        if (!status.in_progress) {
          stopPolling();
          await refresh();
          if (status.failed > 0) {
            toast.push({
              kind: "error",
              message: `Generation finished with ${status.failed} failure${status.failed === 1 ? "" : "s"} (${status.completed}/${status.requested} succeeded)`,
            });
          } else if (status.completed > 0) {
            toast.push({
              kind: "success",
              message: `Generated ${status.completed} plan${status.completed === 1 ? "" : "s"}`,
            });
          }
        }
      } catch (e) {
        setError(String(e));
        stopPolling();
      }
    };
    tick();
    pollerRef.current = setInterval(tick, 2000);
  };

  // Stop the poller on unmount.
  useEffect(() => {
    return () => stopPolling();
  }, []);

  const onGenerate = async () => {
    if (!expandedId) return;
    if (genMode === "ai" && !genPrompt.trim()) {
      setError("Prompt required for AI mode.");
      return;
    }
    setGenerating(true);
    setError(null);
    try {
      const res = await generateIntoSet(expandedId, {
        mode: genMode,
        count: genCount,
        seed: genMode === "random" ? genSeed : undefined,
        prompt: genMode === "ai" ? genPrompt : undefined,
      });
      if (genMode === "random") {
        // Random returns the hydrated set immediately
        if (res.set) setDetail(res.set);
        setGenSeed((s) => s + genCount + 1);
        await refresh();
        toast.push({
          kind: "success",
          message: `Generated ${res.completed} random plan${res.completed === 1 ? "" : "s"}`,
        });
      } else {
        // AI mode is async — kick off polling so plans appear live
        toast.push({
          message: `AI generation started · ${res.requested} plans queued`,
        });
        // Optimistic status so the UI shows "0/N · in progress" instantly
        setStatusBySet((prev) => ({
          ...prev,
          [expandedId]: {
            set_id: expandedId,
            in_progress: true,
            requested: res.requested,
            completed: 0,
            failed: 0,
            remaining: res.requested,
            errors: [],
            mode: "ai",
            started_at: res.started_at ?? null,
            finished_at: null,
            current_plan_count: detail?.plans.length ?? 0,
          },
        }));
        startPolling(expandedId);
      }
    } catch (e) {
      setError(String(e));
      toast.push({ kind: "error", message: String(e) });
    } finally {
      setGenerating(false);
    }
  };

  const onRemovePlan = async (planId: string) => {
    if (!expandedId) return;
    try {
      await removePlanFromSet(expandedId, planId);
      const d = await getAttackSet(expandedId);
      setDetail(d);
      await refresh();
    } catch (e) {
      setError(String(e));
    }
  };

  const onRenameSet = async (setId: string, name: string) => {
    try {
      await updateAttackSet(setId, { name });
      await refresh();
      if (expandedId === setId) {
        const d = await getAttackSet(setId);
        setDetail(d);
      }
    } catch (e) {
      setError(String(e));
    }
  };

  const onUpdateDescription = async (setId: string, description: string) => {
    try {
      await updateAttackSet(setId, { description });
      await refresh();
      if (expandedId === setId) {
        const d = await getAttackSet(setId);
        setDetail(d);
      }
    } catch (e) {
      setError(String(e));
    }
  };

  const onDeleteSet = async (setId: string) => {
    // Snapshot before deletion so UNDO can recreate
    const snap = sets.find((s) => s.set_id === setId);
    let snapPlanIds: string[] = [];
    if (snap) {
      try {
        const d = await getAttackSet(setId);
        snapPlanIds = d.plans.map((p) => p.plan_id);
      } catch {
        snapPlanIds = [];
      }
    }
    try {
      await deleteAttackSet(setId);
      if (expandedId === setId) {
        setExpandedId(null);
        setDetail(null);
      }
      await refresh();
      toast.push({
        message: `Deleted "${snap?.name ?? setId}"`,
        undo: snap
          ? {
              onUndo: async () => {
                const recreated = await createAttackSet({
                  name: snap.name,
                  description: snap.description,
                  tags: snap.tags,
                });
                for (const pid of snapPlanIds) {
                  try {
                    await addPlanToSet(recreated.set_id, pid);
                  } catch {
                    // plan may have been deleted since — ignore
                  }
                }
                await refresh();
                toast.push({
                  kind: "success",
                  message: `Restored "${snap.name}"`,
                });
              },
            }
          : undefined,
      });
    } catch (e) {
      setError(String(e));
      toast.push({ kind: "error", message: String(e) });
    }
  };

  return (
    <div className="min-h-screen flex flex-col">
      <Header />
      <main className="flex-1 p-6 max-w-[1600px] mx-auto w-full">
        <div className="mb-6">
          <h1 className="mil-heading text-2xl mb-1">⌕ ATTACK LIBRARY</h1>
          <p className="text-dim text-sm tracking-wider">
            NAMED COLLECTIONS OF ENEMY SCENARIOS // TRAIN AGAINST SETS
          </p>
        </div>

        {error && (
          <div className="mil-panel mb-4 p-3 border-red-900/50">
            <span className="text-danger text-xs">⚠ {error}</span>
          </div>
        )}

        <div className="grid grid-cols-[340px_1fr] gap-4">
          {/* LEFT: create */}
          <div className="space-y-4">
            <Panel title="+ NEW SET">
              <div className="space-y-2">
                <div>
                  <div className="mil-label mb-1">Name</div>
                  <input
                    className="mil-input"
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder="Bomber Saturation"
                  />
                </div>
                <div>
                  <div className="mil-label mb-1">Description</div>
                  <textarea
                    className="mil-textarea"
                    rows={2}
                    value={newDescription}
                    onChange={(e) => setNewDescription(e.target.value)}
                    placeholder="Optional — describes the scenario shape"
                  />
                </div>

                <label className="flex items-start gap-2 text-xs p-2 border border-mil cursor-pointer"
                       style={{ background: createAndGenerate ? "var(--surface-2)" : undefined }}>
                  <input
                    type="checkbox"
                    checked={createAndGenerate}
                    onChange={(e) => setCreateAndGenerate(e.target.checked)}
                    className="accent-cyan-400 mt-0.5"
                  />
                  <span>
                    <span className="mil-value">Also generate plans now</span>
                    <span className="text-dim text-[10px] block">
                      Uncheck to create an empty set you'll populate later.
                    </span>
                  </span>
                </label>

                {createAndGenerate && (
                  <div className="space-y-2 pl-2 border-l-2 border-mil">
                    <div className="flex gap-1">
                      <button
                        type="button"
                        onClick={() => setCreateGenMode("random")}
                        className={`mil-btn mil-btn-sm flex-1 ${
                          createGenMode === "random" ? "mil-btn-primary" : ""
                        }`}
                      >
                        RANDOM
                      </button>
                      <button
                        type="button"
                        onClick={() => setCreateGenMode("ai")}
                        className={`mil-btn mil-btn-sm flex-1 ${
                          createGenMode === "ai" ? "mil-btn-primary" : ""
                        }`}
                      >
                        AI
                      </button>
                    </div>
                    <div>
                      <div className="mil-label mb-1">
                        Count <span className="text-dim">(max 50)</span>
                      </div>
                      <input
                        type="number"
                        className="mil-input"
                        value={createGenCount}
                        min={1}
                        max={50}
                        onChange={(e) =>
                          setCreateGenCount(
                            Math.max(1, Math.min(50, Number(e.target.value))),
                          )
                        }
                      />
                    </div>
                    {createGenMode === "ai" && (
                      <div>
                        <div className="mil-label mb-1">Prompt</div>
                        <PromptChips
                          chips={ATTACK_PROMPT_CHIPS}
                          onPick={setCreateGenPrompt}
                        />
                        <textarea
                          className="mil-textarea"
                          rows={10}
                          value={createGenPrompt}
                          onChange={(e) => setCreateGenPrompt(e.target.value)}
                          placeholder="Tap a preset above or paste detailed research notes / a multi-phase attack description."
                        />
                        <p className="text-[10px] text-warn mt-1">
                          Requires ANTHROPIC_API_KEY. One LLM call per plan.
                        </p>
                      </div>
                    )}
                  </div>
                )}

                <button
                  onClick={onCreateSet}
                  disabled={creating || !newName.trim()}
                  className="mil-btn mil-btn-primary w-full"
                >
                  {creating
                    ? "◌ CREATING..."
                    : createAndGenerate
                    ? `CREATE SET + ${createGenCount} ${
                        createGenMode === "ai" ? "AI" : "RANDOM"
                      } PLANS`
                    : "CREATE EMPTY SET"}
                </button>
              </div>
            </Panel>

            <Panel title="HOW IT WORKS">
              <div className="text-[11px] text-dim space-y-2 leading-relaxed">
                <p>
                  An <span className="text-foreground">attack set</span> is a named,
                  reusable group of enemy plans.
                </p>
                <p>Create a set, then generate plans into it (Random or AI).</p>
                <p>
                  Later in <Link href="/training" className="text-accent">Training</Link>,
                  pick the set — every plan runs against your defender.
                </p>
              </div>
            </Panel>
          </div>

          {/* RIGHT: sets list */}
          <div className="space-y-4">
            <Panel
              title={`ATTACK SETS (${sets.length})`}
              actions={
                <button onClick={refresh} className="mil-btn mil-btn-sm">
                  ↻
                </button>
              }
            >
              {sets.length === 0 ? (
                <EmptyState
                  title="No attack sets yet"
                  description="Use the CREATE SET panel on the left, then generate plans into it."
                />
              ) : (
                <div className="space-y-2">
                  {sets.map((s) => {
                    const isExpanded = expandedId === s.set_id;
                    return (
                      <div key={s.set_id} className="mil-panel">
                        <div
                          className="flex items-center justify-between p-3 hover:bg-surface-1"
                          style={{
                            background: isExpanded ? "var(--surface-2)" : undefined,
                          }}
                        >
                          <div className="flex items-center gap-2 flex-1 min-w-0">
                            <button
                              className="mil-value-accent text-xs cursor-pointer"
                              onClick={() => expand(s.set_id)}
                              title={isExpanded ? "Collapse" : "Expand"}
                            >
                              {isExpanded ? "▾" : "▸"}
                            </button>
                            <div className="flex-1 min-w-0">
                              <div className="mil-value text-sm" onClick={(e) => e.stopPropagation()}>
                                <InlineEdit
                                  value={s.name}
                                  onSubmit={(next) => onRenameSet(s.set_id, next)}
                                  label="Rename set"
                                />
                              </div>
                              <div className="text-[10px] text-dim">
                                {s.plan_count} plans · {s.source}
                                {s.description ? ` · ${s.description.substring(0, 60)}` : ""}
                              </div>
                            </div>
                          </div>
                          <div
                            className="flex items-center gap-1"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {statusBySet[s.set_id]?.in_progress && (
                              <span className="mil-badge mil-badge-running">
                                ◌ {statusBySet[s.set_id].completed}/
                                {statusBySet[s.set_id].requested}
                              </span>
                            )}
                            <span className="mil-badge mil-badge-dim">
                              {s.source.substring(0, 4).toUpperCase()}
                            </span>
                            <ConfirmButton
                              label="DEL"
                              onConfirm={() => onDeleteSet(s.set_id)}
                            />
                          </div>
                        </div>

                        {isExpanded && (
                          <div className="border-t border-mil p-3 space-y-3">
                            {loadingDetail && !detail ? (
                              <div className="text-[11px] text-dim">loading...</div>
                            ) : detail ? (
                              <>
                                <div>
                                  <div className="mil-label mb-1">Description</div>
                                  <div className="text-xs">
                                    <InlineEdit
                                      value={detail.description}
                                      onSubmit={(next) =>
                                        onUpdateDescription(detail.set_id, next)
                                      }
                                      emptyLabel="add description…"
                                      multiline
                                      label="Edit description"
                                    />
                                  </div>
                                </div>

                                {/* Live generation progress */}
                                {(() => {
                                  const st = statusBySet[s.set_id];
                                  if (!st || !st.in_progress) return null;
                                  const pct =
                                    st.requested > 0
                                      ? ((st.completed + st.failed) / st.requested) * 100
                                      : 0;
                                  return (
                                    <div className="mil-panel p-2">
                                      <div className="flex justify-between text-[11px] mb-1">
                                        <span className="mil-value-accent">
                                          ◌ AI generating plans ({st.mode})
                                        </span>
                                        <span className="text-dim font-mono">
                                          {/*
                                            Numerator must match the bar
                                            (completed + failed). Showing
                                            only `completed` made the bar
                                            look out of sync whenever a
                                            generation failed — and the
                                            operator on the demo saw the
                                            bar move past "1/10" while the
                                            text stuck. Show both totals.
                                          */}
                                          {st.completed + st.failed}/{st.requested}
                                          {st.failed > 0 ? (
                                            <>
                                              {" "}
                                              <span style={{ color: "#ffb4ab" }}>
                                                ({st.completed} ok · {st.failed} failed)
                                              </span>
                                            </>
                                          ) : null}
                                        </span>
                                      </div>
                                      <div className="h-1.5 bg-surface-1 overflow-hidden">
                                        <div
                                          className="h-full transition-all"
                                          style={{
                                            width: `${pct}%`,
                                            background: "var(--accent)",
                                          }}
                                        />
                                      </div>
                                      <div className="text-[10px] text-dim mt-1">
                                        Plans appear live as each one finishes.
                                      </div>
                                    </div>
                                  );
                                })()}

                                {/* Plans list */}
                                <div>
                                  <div className="mil-label mb-2">
                                    PLANS ({detail.plans.length})
                                  </div>
                                  <div className="space-y-1 max-h-64 overflow-y-auto">
                                    {detail.plans.length === 0 ? (
                                      <div className="text-[11px] text-dim italic">
                                        Empty set — use GENERATE below.
                                      </div>
                                    ) : (
                                      detail.plans.map((p) => (
                                        <div
                                          key={p.plan_id}
                                          className="flex items-center justify-between px-2 py-1 text-[11px] hover:bg-surface-1"
                                        >
                                          <div className="flex-1">
                                            <div className="mil-value">{p.name}</div>
                                            <div className="text-[10px] text-dim font-mono">
                                              {p.actions.length} actions ·{" "}
                                              {p.pattern_id?.substring(0, 12) ?? "—"}
                                            </div>
                                          </div>
                                          <button
                                            className="mil-btn mil-btn-sm"
                                            onClick={() => onRemovePlan(p.plan_id)}
                                            title="Remove from set (plan stays in library)"
                                          >
                                            REMOVE
                                          </button>
                                        </div>
                                      ))
                                    )}
                                  </div>
                                </div>

                                <hr className="mil-divider" />

                                {/* Generate into set */}
                                <div>
                                  <div className="mil-label mb-2">GENERATE INTO SET</div>
                                  <div className="flex gap-1 mb-2">
                                    <button
                                      onClick={() => setGenMode("random")}
                                      className={`mil-btn mil-btn-sm flex-1 ${
                                        genMode === "random" ? "mil-btn-primary" : ""
                                      }`}
                                    >
                                      RANDOM
                                    </button>
                                    <button
                                      onClick={() => setGenMode("ai")}
                                      className={`mil-btn mil-btn-sm flex-1 ${
                                        genMode === "ai" ? "mil-btn-primary" : ""
                                      }`}
                                    >
                                      AI
                                    </button>
                                  </div>
                                  {genMode === "random" ? (
                                    <div className="grid grid-cols-2 gap-2">
                                      <div>
                                        <div className="mil-label mb-1">Count</div>
                                        <input
                                          type="number"
                                          className="mil-input"
                                          value={genCount}
                                          min={1}
                                          max={50}
                                          onChange={(e) =>
                                            setGenCount(Number(e.target.value))
                                          }
                                        />
                                      </div>
                                      <div>
                                        <div className="mil-label mb-1">Seed</div>
                                        <input
                                          type="number"
                                          className="mil-input"
                                          value={genSeed}
                                          onChange={(e) =>
                                            setGenSeed(Number(e.target.value))
                                          }
                                        />
                                      </div>
                                    </div>
                                  ) : (
                                    <div className="space-y-2">
                                      <div>
                                        <div className="mil-label mb-1">Count</div>
                                        <input
                                          type="number"
                                          className="mil-input"
                                          value={genCount}
                                          min={1}
                                          max={50}
                                          onChange={(e) =>
                                            setGenCount(Number(e.target.value))
                                          }
                                        />
                                      </div>
                                      <div>
                                        <div className="mil-label mb-1">Prompt</div>
                                        <PromptChips
                                          chips={ATTACK_PROMPT_CHIPS}
                                          onPick={setGenPrompt}
                                        />
                                        <textarea
                                          className="mil-textarea"
                                          rows={10}
                                          value={genPrompt}
                                          onChange={(e) => setGenPrompt(e.target.value)}
                                          placeholder="Tap a preset above or paste detailed research notes / a multi-phase attack description."
                                        />
                                      </div>
                                      <p className="text-[10px] text-warn">
                                        Requires ANTHROPIC_API_KEY. One LLM call per plan.
                                      </p>
                                    </div>
                                  )}
                                  {(() => {
                                    const liveStatus = statusBySet[s.set_id];
                                    const isLive = !!liveStatus?.in_progress;
                                    const busy = generating || isLive;
                                    const label = generating
                                      ? "◌ STARTING…"
                                      : isLive
                                      ? `◌ GENERATING ${liveStatus.completed}/${liveStatus.requested}`
                                      : `GENERATE ${genCount} ${
                                          genMode === "ai" ? "AI" : "RANDOM"
                                        } PLANS`;
                                    return (
                                      <button
                                        onClick={onGenerate}
                                        disabled={busy}
                                        className="mil-btn mil-btn-primary w-full mt-2"
                                      >
                                        {label}
                                      </button>
                                    );
                                  })()}
                                </div>
                              </>
                            ) : null}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </Panel>
          </div>
        </div>
      </main>
    </div>
  );
}
