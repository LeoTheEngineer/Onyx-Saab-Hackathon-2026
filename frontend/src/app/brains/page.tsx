"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Header } from "@/components/mil/Header";
import { Panel, MetricRow } from "@/components/mil/Panel";
import { TypeToConfirm } from "@/components/mil/TypeToConfirm";
import { ConfirmButton } from "@/components/mil/ConfirmButton";
import { EmptyState } from "@/components/mil/EmptyState";
import { InlineEdit } from "@/components/mil/InlineEdit";
import { useToast } from "@/components/mil/Toast";
import {
  activateBrainVersion,
  branchBrain,
  compressBrainVersion,
  createBrain,
  deleteBrain,
  deleteBrainVersion,
  getBrain,
  getBrainVersion,
  listBrains,
  updateBrain,
  type Brain,
  type BrainDetail,
  type BrainRule,
  type BrainVersion,
  type BrainVersionDetail,
} from "@/lib/api";

function fmtPct(v: number | null | undefined): string {
  if (v === null || v === undefined) return "—";
  return `${Math.round(v * 100)}%`;
}

function BrainRulesPanel({ rules }: { rules: BrainRule[] }) {
  const [expanded, setExpanded] = useState(false);
  const playbookCount = rules.filter((r) => r.source === "playbook_derived").length;
  const observerCount = rules.filter((r) => r.source === "observer_proposed").length;
  const humanCount = rules.filter((r) => r.source === "human").length;

  if (rules.length === 0) {
    return (
      <div>
        <div className="mil-label mb-1">RULE LIBRARY</div>
        <div className="text-[11px] text-dim">
          No structured rules yet. Train this brain to derive rules from its
          playbook; the Observer LLM also proposes rules during training.
        </div>
      </div>
    );
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <div className="mil-label">
          RULE LIBRARY · {rules.length} rule{rules.length === 1 ? "" : "s"}
        </div>
        <button
          className="mil-btn mil-btn-sm"
          onClick={() => setExpanded((e) => !e)}
        >
          {expanded ? "− COLLAPSE" : "+ EXPAND"}
        </button>
      </div>
      <div className="text-[10px] text-dim mb-2 flex gap-3 flex-wrap">
        <span>
          <span className="text-cyan">{playbookCount}</span> playbook-derived
        </span>
        <span>
          <span className="text-gold">{observerCount}</span> observer-proposed
        </span>
        {humanCount > 0 && (
          <span>
            <span className="text-foreground">{humanCount}</span> human-edited
          </span>
        )}
      </div>
      {expanded && (
        <div className="space-y-2 max-h-80 overflow-y-auto">
          {rules.map((r) => (
            <div
              key={r.name}
              className="text-[11px] font-mono p-2"
              style={{
                background: "rgba(28,27,27,0.4)",
                borderLeft: `2px solid ${r.source === "observer_proposed" ? "var(--gold)" : "var(--cyan)"}`,
              }}
            >
              <div className="flex justify-between items-center mb-1">
                <span className="text-foreground font-bold">{r.name}</span>
                <span className="text-[10px] text-dim">
                  pri {r.priority} · cd {r.cooldown_ticks}t · conf{" "}
                  {(r.confidence ?? 0).toFixed(2)} · {r.source.replace("_", " ")}
                </span>
              </div>
              <div className="text-dim">
                <span className="text-cyan">when:</span>{" "}
                {JSON.stringify(r.when)}
              </div>
              <div className="text-dim">
                <span className="text-cyan">do:</span>{" "}
                {JSON.stringify(r.action)}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function summarizeDelta(v: BrainVersion, prev: BrainVersion | undefined): string {
  if (!prev) return v.notes || "initial";
  const dDoc = v.doctrine_entry_count - prev.doctrine_entry_count;
  const wrCur = v.scorecard.win_rate;
  const wrPrev = prev.scorecard.win_rate;
  const parts: string[] = [];
  if (dDoc !== 0) parts.push(`${dDoc > 0 ? "+" : ""}${dDoc} doctrine`);
  if (wrCur !== undefined && wrPrev !== undefined) {
    const d = Math.round((wrCur - wrPrev) * 100);
    if (d !== 0) parts.push(`${d > 0 ? "+" : ""}${d}% win rate`);
  }
  return parts.length ? parts.join(", ") : v.notes || "no delta";
}

function BrainsList({
  brains,
  newName,
  setNewName,
  newDescription,
  setNewDescription,
  creating,
  onCreate,
  onSelect,
}: {
  brains: Brain[];
  newName: string;
  setNewName: (s: string) => void;
  newDescription: string;
  setNewDescription: (s: string) => void;
  creating: boolean;
  onCreate: () => void;
  onSelect: (id: string) => void;
}) {
  return (
    <div className="grid grid-cols-[340px_1fr] gap-4">
      <div className="space-y-4">
        <Panel title="+ NEW BRAIN">
          <div className="space-y-2">
            <div>
              <div className="mil-label mb-1">Name</div>
              <input
                className="mil-input"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Capital Sentinel"
              />
            </div>
            <div>
              <div className="mil-label mb-1">Description</div>
              <textarea
                className="mil-textarea"
                rows={2}
                value={newDescription}
                onChange={(e) => setNewDescription(e.target.value)}
                placeholder="Optional — what's this brain's philosophy"
              />
            </div>
            <button
              onClick={onCreate}
              disabled={creating || !newName.trim()}
              className="mil-btn mil-btn-primary w-full"
            >
              {creating ? "◌ CREATING..." : "CREATE BRAIN"}
            </button>
            <p className="text-[10px] text-dim mt-1">
              A brand-new brain has no versions. Train it in <Link href="/training" className="text-accent">/training</Link> to add v1.
            </p>
          </div>
        </Panel>
      </div>

      <Panel title={`BRAINS (${brains.length})`}>
        {brains.length === 0 ? (
          <EmptyState
            title="No brains yet"
            description="Use the form to create your first brain. A brain is a named, versioned AI defender."
          />
        ) : (
          <table className="mil-table">
            <thead>
              <tr>
                <th>NAME</th>
                <th>VERSIONS</th>
                <th>ACTIVE</th>
                <th>BEST WIN RATE</th>
                <th>STATUS</th>
              </tr>
            </thead>
            <tbody>
              {brains.map((b) => (
                <tr
                  key={b.brain_id}
                  className="cursor-pointer hover:bg-surface-1"
                  onClick={() => onSelect(b.brain_id)}
                >
                  <td>
                    <div className="mil-value">{b.name}</div>
                    <div className="text-[10px] text-dim">{b.brain_id}</div>
                  </td>
                  <td className="font-mono">{b.total_versions}</td>
                  <td className="font-mono">
                    {b.active_version_number ? `v${b.active_version_number}` : "—"}
                  </td>
                  <td className="font-mono mil-value-accent">{fmtPct(b.best_win_rate)}</td>
                  <td>
                    <span
                      className={`mil-badge ${
                        b.status === "active"
                          ? "mil-badge-win"
                          : b.status === "archived"
                          ? "mil-badge-dim"
                          : "mil-badge-running"
                      }`}
                    >
                      {b.status.toUpperCase()}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
    </div>
  );
}

function BrainDetailView({
  brainId,
  versionIdParam,
  onBack,
  onDeleted,
  onBranchedTo,
}: {
  brainId: string;
  versionIdParam: string | null;
  onBack: () => void;
  onDeleted: () => void;
  onBranchedTo: (newBrainId: string) => void;
}) {
  const toast = useToast();
  const [detail, setDetail] = useState<BrainDetail | null>(null);
  const [selectedVersionId, setSelectedVersionId] = useState<string>("");
  const [versionDetail, setVersionDetail] = useState<BrainVersionDetail | null>(null);
  const [parentDetail, setParentDetail] = useState<BrainVersionDetail | null>(null);
  const [showDiff, setShowDiff] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [confirmingDeleteBrain, setConfirmingDeleteBrain] = useState(false);
  const [forking, setForking] = useState(false);
  const [forkName, setForkName] = useState("");

  const refresh = async () => {
    setLoading(true);
    try {
      const d = await getBrain(brainId);
      setDetail(d);
      const initialVersion =
        versionIdParam ?? d.active_version_id ?? d.versions.at(-1)?.version_id ?? "";
      setSelectedVersionId(initialVersion);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [brainId]);

  useEffect(() => {
    if (!selectedVersionId) {
      setVersionDetail(null);
      setParentDetail(null);
      return;
    }
    setParentDetail(null);
    getBrainVersion(brainId, selectedVersionId)
      .then(async (v) => {
        setVersionDetail(v);
        if (v.parent_version_id) {
          try {
            const p = await getBrainVersion(brainId, v.parent_version_id);
            setParentDetail(p);
          } catch {
            // Parent might belong to a different brain (fork case) — skip silently
            setParentDetail(null);
          }
        }
      })
      .catch((e) => setError(String(e)));
  }, [brainId, selectedVersionId]);

  const onActivate = async (vid: string) => {
    setError(null);
    const v = detail?.versions.find((x) => x.version_id === vid);
    try {
      await activateBrainVersion(brainId, vid);
      await refresh();
      toast.push({
        kind: "success",
        message: `Activated v${v?.version_number ?? "?"}`,
      });
    } catch (e) {
      setError(String(e));
      toast.push({ kind: "error", message: String(e) });
    }
  };

  const [compressing, setCompressing] = useState<string | null>(null);
  const onCompress = async (vid: string) => {
    const v = detail?.versions.find((x) => x.version_id === vid);
    setError(null);
    setCompressing(vid);
    try {
      const r = await compressBrainVersion(brainId, vid);
      if (!r.ok) {
        toast.push({ kind: "error", message: r.error ?? "compress failed" });
      } else if (r.doctrine_removed === 0 && r.rules_removed === 0) {
        toast.push({
          message: `v${v?.version_number ?? "?"} library already clean`,
        });
      } else {
        toast.push({
          kind: "success",
          message: `v${v?.version_number ?? "?"} compressed: −${r.doctrine_removed} doctrine, −${r.rules_removed} rules`,
        });
      }
      await refresh();
    } catch (e) {
      setError(String(e));
      toast.push({ kind: "error", message: String(e) });
    } finally {
      setCompressing(null);
    }
  };

  const onDeleteVersion = async (vid: string) => {
    setError(null);
    const v = detail?.versions.find((x) => x.version_id === vid);
    try {
      await deleteBrainVersion(brainId, vid);
      await refresh();
      toast.push({
        message: `Deleted v${v?.version_number ?? "?"}`,
      });
    } catch (e) {
      setError(String(e));
      toast.push({ kind: "error", message: String(e) });
    }
  };

  const onDoDelete = async () => {
    const name = detail?.name;
    try {
      await deleteBrain(brainId);
      toast.push({ message: `Deleted brain "${name ?? brainId}"` });
      onDeleted();
    } catch (e) {
      setError(String(e));
      setConfirmingDeleteBrain(false);
      toast.push({ kind: "error", message: String(e) });
    }
  };

  const onDoFork = async () => {
    if (!detail || !selectedVersionId || !forkName.trim()) return;
    try {
      const newBrain = await branchBrain({
        source_brain_id: brainId,
        source_version_id: selectedVersionId,
        new_name: forkName.trim(),
      });
      setForking(false);
      setForkName("");
      toast.push({
        kind: "success",
        message: `Forked into "${newBrain.name}"`,
      });
      onBranchedTo(newBrain.brain_id);
    } catch (e) {
      setError(String(e));
      toast.push({ kind: "error", message: String(e) });
    }
  };

  if (loading && !detail) {
    return (
      <Panel title="LOADING">
        <div className="text-dim text-xs p-4">loading brain...</div>
      </Panel>
    );
  }
  if (!detail) {
    return (
      <Panel title="NOT FOUND">
        <div className="text-danger text-xs p-4">brain not found</div>
        <button onClick={onBack} className="mil-btn mil-btn-sm mt-2">
          ← back
        </button>
      </Panel>
    );
  }

  const versions = detail.versions;
  const selectedV = versions.find((v) => v.version_id === selectedVersionId) ?? null;

  return (
    <div className="space-y-4">
      {error && (
        <div className="mil-panel p-3 border-red-900/50">
          <span className="text-danger text-xs">⚠ {error}</span>
        </div>
      )}

      <Panel
        title={
          <span className="inline-flex items-center gap-1">
            <span>■</span>
            <InlineEdit
              value={detail.name}
              onSubmit={async (next) => {
                await updateBrain(detail.brain_id, { name: next });
                await refresh();
              }}
              label="Rename brain"
            />
          </span>
        }
        badge={detail.status.toUpperCase()}
      >
        <div className="flex justify-between items-start mb-3">
          <div className="flex-1 pr-4">
            <div className="text-xs text-dim mb-1">
              {detail.brain_id}
              {detail.parent_brain_id && (
                <span className="ml-2">
                  · forked from {detail.parent_brain_id.substring(0, 12)}
                </span>
              )}
            </div>
            <div className="text-xs">
              <InlineEdit
                value={detail.description}
                onSubmit={async (next) => {
                  await updateBrain(detail.brain_id, { description: next });
                  await refresh();
                }}
                emptyLabel="add description…"
                multiline
                label="Edit description"
              />
            </div>
          </div>
          <div className="flex gap-2">
            <button onClick={onBack} className="mil-btn mil-btn-sm">
              ← back
            </button>
            <button
              className="mil-btn mil-btn-sm mil-btn-danger"
              onClick={() => setConfirmingDeleteBrain(true)}
            >
              DELETE BRAIN
            </button>
          </div>
        </div>
      </Panel>

      <div className="grid grid-cols-[340px_1fr] gap-4">
        <Panel title={`VERSIONS (${versions.length})`}>
          {versions.length === 0 ? (
            <EmptyState
              title="No versions yet"
              description="Train this brain in /training to add v1."
              ctaLabel="GO TO TRAINING →"
              ctaHref="/training"
            />
          ) : (
            <div className="space-y-1 max-h-[480px] overflow-y-auto">
              {versions.map((v, i) => {
                const prev = i > 0 ? versions[i - 1] : undefined;
                const active = v.version_id === detail.active_version_id;
                const selected = v.version_id === selectedVersionId;
                return (
                  <div
                    key={v.version_id}
                    className="mil-panel p-2 cursor-pointer"
                    onClick={() => setSelectedVersionId(v.version_id)}
                    style={{
                      background: selected ? "var(--surface-2)" : undefined,
                      borderLeft: active
                        ? "3px solid var(--accent)"
                        : "3px solid transparent",
                    }}
                  >
                    <div className="flex justify-between items-center">
                      <div>
                        <span className="mil-value-accent text-sm">
                          {active ? "● " : "○ "}v{v.version_number}
                        </span>
                        {active && (
                          <span className="ml-1 text-[10px] text-accent">active</span>
                        )}
                      </div>
                      <div className="text-[10px] text-dim font-mono">
                        {v.scorecard.matches
                          ? `${v.scorecard.wins ?? 0}/${v.scorecard.matches} wins`
                          : "no matches"}
                      </div>
                    </div>
                    <div className="text-[10px] text-dim mt-1">
                      {summarizeDelta(v, prev)}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          {selectedV && versions.length > 0 && (
            <>
              <hr className="mil-divider" />
              {forking ? (
                <div className="space-y-2">
                  <div className="mil-label">Fork name</div>
                  <input
                    className="mil-input"
                    placeholder="Aggressive Variant"
                    value={forkName}
                    onChange={(e) => setForkName(e.target.value)}
                  />
                  <div className="flex gap-1">
                    <button
                      className="mil-btn mil-btn-sm mil-btn-primary flex-1"
                      onClick={onDoFork}
                      disabled={!forkName.trim()}
                    >
                      CREATE FORK
                    </button>
                    <button
                      className="mil-btn mil-btn-sm flex-1"
                      onClick={() => setForking(false)}
                    >
                      CANCEL
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  className="mil-btn mil-btn-sm w-full"
                  onClick={() => setForking(true)}
                >
                  FORK v{selectedV.version_number} AS NEW BRAIN
                </button>
              )}
            </>
          )}
        </Panel>

        <Panel
          title={
            selectedV
              ? `v${selectedV.version_number} — ${
                  selectedV.version_id === detail.active_version_id ? "ACTIVE" : "INACTIVE"
                }`
              : "SELECT A VERSION"
          }
        >
          {!selectedV ? (
            <p className="text-dim text-xs">Pick a version on the left.</p>
          ) : !versionDetail ? (
            <p className="text-dim text-xs">loading version...</p>
          ) : (
            <div className="space-y-3">
              <div>
                <div className="text-[11px] text-dim font-mono">
                  {selectedV.version_id}
                </div>
                {selectedV.notes && (
                  <div className="text-xs text-dim mt-1">{selectedV.notes}</div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <div className="mil-label mb-1">SCORECARD</div>
                  <MetricRow
                    label="Matches"
                    value={selectedV.scorecard.matches ?? 0}
                  />
                  <MetricRow
                    label="Wins"
                    value={`${selectedV.scorecard.wins ?? 0} / ${selectedV.scorecard.matches ?? 0}`}
                    accent
                  />
                  <MetricRow
                    label="Win rate"
                    value={fmtPct(selectedV.scorecard.win_rate)}
                  />
                  <MetricRow
                    label="Avg fitness"
                    value={(selectedV.scorecard.avg_fitness ?? 0).toFixed(1)}
                  />
                  <MetricRow
                    label="Capital saved"
                    value={fmtPct(selectedV.scorecard.capital_survival_rate)}
                  />
                </div>
                <div>
                  <div className="mil-label mb-1">PLAYBOOK</div>
                  {versionDetail.playbook ? (
                    <>
                      <div className="text-sm mil-value">{versionDetail.playbook.name}</div>
                      <div className="text-[11px] text-dim mb-2">
                        {(versionDetail.playbook.standing_orders as unknown[]).length} standing orders ·{" "}
                        {(versionDetail.playbook.triggers as unknown[]).length} triggers
                      </div>
                      <Link
                        href={`/knowledge`}
                        className="text-[10px] text-accent underline"
                      >
                        view in knowledge →
                      </Link>
                    </>
                  ) : (
                    <div className="text-xs text-dim">(missing)</div>
                  )}
                </div>
              </div>

              {parentDetail && (
                <>
                  <hr className="mil-divider" />
                  {(() => {
                    const curIds = new Set(versionDetail.doctrine_entry_ids);
                    const parentIds = new Set(parentDetail.doctrine_entry_ids);
                    const added = versionDetail.doctrine_entries.filter(
                      (d) => !parentIds.has(d.entry_id),
                    );
                    const removed = parentDetail.doctrine_entries.filter(
                      (d) => !curIds.has(d.entry_id),
                    );
                    const unchangedCount = versionDetail.doctrine_entries.filter(
                      (d) => parentIds.has(d.entry_id),
                    ).length;
                    const curSo = (versionDetail.playbook?.standing_orders as unknown[] | undefined)?.length ?? 0;
                    const parSo = (parentDetail.playbook?.standing_orders as unknown[] | undefined)?.length ?? 0;
                    const curTrig = (versionDetail.playbook?.triggers as unknown[] | undefined)?.length ?? 0;
                    const parTrig = (parentDetail.playbook?.triggers as unknown[] | undefined)?.length ?? 0;
                    const noChange = added.length === 0 && removed.length === 0 && curSo === parSo && curTrig === parTrig;
                    return (
                      <div>
                        <div className="flex items-center justify-between mb-2">
                          <div className="mil-label">
                            CHANGES FROM v{parentDetail.version_number}
                          </div>
                          <button
                            className="mil-btn mil-btn-sm"
                            onClick={() => setShowDiff((v) => !v)}
                          >
                            {showDiff ? "HIDE" : "SHOW"}
                          </button>
                        </div>
                        {showDiff && (
                          <div className="space-y-2 text-[11px]">
                            {noChange ? (
                              <div className="text-dim italic">
                                No doctrine or playbook changes.
                              </div>
                            ) : null}
                            {added.length > 0 && (
                              <div>
                                <div className="text-[10px] text-accent mb-1">
                                  + {added.length} doctrine added
                                </div>
                                <div className="space-y-1">
                                  {added.map((d) => (
                                    <div
                                      key={d.entry_id}
                                      className="mil-panel p-2"
                                      style={{
                                        borderLeft: "3px solid var(--accent)",
                                      }}
                                    >
                                      <span className="mil-badge mil-badge-dim text-[9px] mr-1">
                                        {d.category}
                                      </span>
                                      {d.principle_text}
                                    </div>
                                  ))}
                                </div>
                              </div>
                            )}
                            {removed.length > 0 && (
                              <div>
                                <div className="text-[10px] text-danger mb-1">
                                  − {removed.length} doctrine removed
                                </div>
                                <div className="space-y-1">
                                  {removed.map((d) => (
                                    <div
                                      key={d.entry_id}
                                      className="mil-panel p-2 text-dim"
                                      style={{
                                        borderLeft: "3px solid var(--danger)",
                                      }}
                                    >
                                      <span className="mil-badge mil-badge-dim text-[9px] mr-1">
                                        {d.category}
                                      </span>
                                      <span className="line-through">
                                        {d.principle_text}
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            )}
                            {unchangedCount > 0 && (
                              <div className="text-[10px] text-dim">
                                {unchangedCount} unchanged
                              </div>
                            )}
                            {(curSo !== parSo || curTrig !== parTrig) && (
                              <div className="text-[10px] text-dim border-t border-mil pt-2">
                                playbook: standing orders {parSo} → {curSo}
                                {curSo !== parSo && ` (${curSo > parSo ? "+" : ""}${curSo - parSo})`}
                                {" · "}
                                triggers {parTrig} → {curTrig}
                                {curTrig !== parTrig && ` (${curTrig > parTrig ? "+" : ""}${curTrig - parTrig})`}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </>
              )}

              <hr className="mil-divider" />

              <div>
                <div className="mil-label mb-1">
                  DOCTRINE SNAPSHOT ({versionDetail.doctrine_entries.length} active rules)
                </div>
                <div className="space-y-1 max-h-48 overflow-y-auto">
                  {versionDetail.doctrine_entries.length === 0 ? (
                    <div className="text-[11px] text-dim italic">
                      No doctrine yet. Train against more attacks to grow it.
                    </div>
                  ) : (
                    versionDetail.doctrine_entries.map((d) => (
                      <div key={d.entry_id} className="text-[11px]">
                        <span className="mil-badge mil-badge-dim text-[9px] mr-1">
                          {d.category}
                        </span>
                        {d.principle_text}
                      </div>
                    ))
                  )}
                </div>
              </div>

              <hr className="mil-divider" />

              <BrainRulesPanel rules={selectedV.rules ?? []} />

              <hr className="mil-divider" />

              <div className="flex gap-2 flex-wrap items-center">
                {selectedV.version_id !== detail.active_version_id && (
                  <button
                    className="mil-btn mil-btn-sm mil-btn-primary"
                    onClick={() => onActivate(selectedV.version_id)}
                  >
                    ACTIVATE v{selectedV.version_number}
                  </button>
                )}
                <button
                  className="mil-btn mil-btn-sm"
                  onClick={() => onCompress(selectedV.version_id)}
                  disabled={compressing === selectedV.version_id}
                  title="LLM-driven idempotent cleanup of this version's doctrine + rules. Safe to press repeatedly."
                >
                  {compressing === selectedV.version_id
                    ? "◌ COMPRESSING…"
                    : "✦ COMPRESS LIBRARY"}
                </button>
                {selectedV.version_id !== detail.active_version_id && (
                  <ConfirmButton
                    label={`DELETE v${selectedV.version_number}`}
                    onConfirm={() => onDeleteVersion(selectedV.version_id)}
                  />
                )}
                <span className="text-[10px] text-dim ml-auto">
                  Matches played by this version: {versionDetail.match_ids.length}
                </span>
              </div>
            </div>
          )}
        </Panel>
      </div>

      <TypeToConfirm
        open={confirmingDeleteBrain}
        expected={detail?.name ?? ""}
        title="Delete brain"
        description={
          <>
            This will permanently delete{" "}
            <span className="text-foreground">{detail?.name}</span> and all{" "}
            <span className="text-foreground">{detail?.total_versions ?? 0}</span>{" "}
            of its version(s). Match results and playbooks remain in the
            database but become orphaned. Cannot be undone.
          </>
        }
        onConfirm={onDoDelete}
        onClose={() => setConfirmingDeleteBrain(false)}
      />
    </div>
  );
}

function BrainsPageInner() {
  const router = useRouter();
  const toast = useToast();
  const searchParams = useSearchParams();
  const brainId = searchParams.get("id");
  const versionId = searchParams.get("v");

  const [brains, setBrains] = useState<Brain[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [creating, setCreating] = useState(false);

  const refresh = async () => {
    try {
      const r = await listBrains();
      setBrains(r.brains);
    } catch (e) {
      setError(String(e));
    }
  };

  useEffect(() => {
    refresh();
  }, []);

  const onCreate = async () => {
    if (!newName.trim()) return;
    setCreating(true);
    setError(null);
    try {
      const b = await createBrain({
        name: newName.trim(),
        description: newDescription.trim(),
      });
      setNewName("");
      setNewDescription("");
      await refresh();
      toast.push({ kind: "success", message: `Created brain "${b.name}"` });
      router.push(`/brains?id=${b.brain_id}`);
    } catch (e) {
      setError(String(e));
      toast.push({ kind: "error", message: String(e) });
    } finally {
      setCreating(false);
    }
  };

  const headerInfo = useMemo(
    () => (
      <div className="mb-6">
        <h1 className="mil-heading text-2xl mb-1">■ BRAINS</h1>
        <p className="text-dim text-sm tracking-wider">
          NAMED VERSIONED AI DEFENDERS // TRAIN ADDS A NEW VERSION
        </p>
      </div>
    ),
    [],
  );

  return (
    <div className="min-h-screen flex flex-col">
      <Header />
      <main className="flex-1 p-6 max-w-[1600px] mx-auto w-full">
        {headerInfo}
        {error && (
          <div className="mil-panel mb-4 p-3 border-red-900/50">
            <span className="text-danger text-xs">⚠ {error}</span>
          </div>
        )}
        {brainId ? (
          <BrainDetailView
            brainId={brainId}
            versionIdParam={versionId}
            onBack={() => router.push("/brains")}
            onDeleted={() => {
              router.push("/brains");
              refresh();
            }}
            onBranchedTo={(id) => router.push(`/brains?id=${id}`)}
          />
        ) : (
          <BrainsList
            brains={brains}
            newName={newName}
            setNewName={setNewName}
            newDescription={newDescription}
            setNewDescription={setNewDescription}
            creating={creating}
            onCreate={onCreate}
            onSelect={(id) => router.push(`/brains?id=${id}`)}
          />
        )}
      </main>
    </div>
  );
}

export default function BrainsPage() {
  return (
    <Suspense fallback={<div className="p-6 text-dim text-xs">loading...</div>}>
      <BrainsPageInner />
    </Suspense>
  );
}
