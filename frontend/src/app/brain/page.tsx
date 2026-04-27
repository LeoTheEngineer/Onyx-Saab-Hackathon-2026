"use client";

/**
 * BRAIN — Phase 7 redesigned brain workspace.
 *
 * Layout:
 *   ┌────────────┬──────────────────────────────────────────┐
 *   │ Brain list │  Selected brain detail                   │
 *   │ + create   │  ─ header (name + active version)        │
 *   │ buttons    │  ─ versions strip                        │
 *   │            │  ─ two-column: doctrine | rule library   │
 *   │            │  ─ LLM chat panel                        │
 *   │            │  ─ action row (compress / activate / …)  │
 *   └────────────┴──────────────────────────────────────────┘
 *
 * Page is non-scrollable. List + detail body scroll independently.
 *
 * The chat is ephemeral (Q5): conversation lives in component state and
 * resets on reload. Backend is stateless — frontend replays history.
 */

import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { Header } from "@/components/mil/Header";
import { useToast } from "@/components/mil/Toast";
import {
  activateBrainVersion,
  brainChat,
  compressBrainVersion,
  createBrain,
  deleteBrainVersion,
  getBrain,
  getBrainVersion,
  listBrains,
  listMatches,
  type Brain,
  type BrainChatTurn,
  type BrainDetail,
  type BrainRule,
  type BrainVersion,
  type BrainVersionDetail,
  type DoctrineEntry,
} from "@/lib/api";

export default function BrainPage() {
  return (
    <Suspense fallback={<BrainSkeleton />}>
      <BrainInner />
    </Suspense>
  );
}

function BrainSkeleton() {
  return (
    <div className="h-screen flex flex-col">
      <Header />
      <div className="flex-1 flex items-center justify-center text-dim text-xs">
        loading…
      </div>
    </div>
  );
}

function BrainInner() {
  const router = useRouter();
  const params = useSearchParams();
  const selectedBrainId = params.get("id") ?? "";
  const selectedVersionId = params.get("v") ?? "";

  const [brains, setBrains] = useState<Brain[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loadingList, setLoadingList] = useState(true);

  const refreshList = async () => {
    try {
      const r = await listBrains();
      setBrains(r.brains);
      // If nothing selected, pick the first.
      if (!selectedBrainId && r.brains[0]) {
        setSelected(r.brains[0].brain_id, "");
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

  const setSelected = (brainId: string, versionId: string) => {
    const next = new URLSearchParams();
    if (brainId) next.set("id", brainId);
    if (versionId) next.set("v", versionId);
    router.replace(`/brain${next.toString() ? `?${next.toString()}` : ""}`);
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
        {/* LEFT — brain list */}
        <BrainListRail
          brains={brains}
          loading={loadingList}
          selectedId={selectedBrainId}
          onSelect={(b) => setSelected(b.brain_id, "")}
          onCreated={async () => {
            await refreshList();
          }}
        />
        {/* RIGHT — detail */}
        <div className="flex-1 flex flex-col" style={{ minWidth: 0 }}>
          {selectedBrainId ? (
            <BrainDetailView
              key={selectedBrainId}
              brainId={selectedBrainId}
              versionIdParam={selectedVersionId}
              onVersion={(vid) => setSelected(selectedBrainId, vid)}
              onAfterMutation={refreshList}
            />
          ) : (
            <div className="flex-1 flex items-center justify-center text-dim text-xs">
              {loadingList ? "loading…" : "Select a brain on the left."}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}

// ===========================================================================
// LEFT RAIL — brain list + create
// ===========================================================================

function BrainListRail({
  brains,
  loading,
  selectedId,
  onSelect,
  onCreated,
}: {
  brains: Brain[];
  loading: boolean;
  selectedId: string;
  onSelect: (b: Brain) => void;
  onCreated: () => void | Promise<void>;
}) {
  const toast = useToast();
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");

  const onCreate = async () => {
    if (!newName.trim()) return;
    setCreating(true);
    try {
      await createBrain({ name: newName.trim() });
      setNewName("");
      await onCreated();
      toast.push({ kind: "success", message: "Brain created" });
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
        width: 280,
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
          BRAINS · {brains.length}
        </span>
      </div>

      {/* Create */}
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
          placeholder="new brain name"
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
        {!loading && brains.length === 0 && (
          <div className="p-3 text-[11px] text-dim">
            No brains yet. Create one above, then train it from SIMULATION ▸ TRAIN.
          </div>
        )}
        {brains.map((b) => {
          const active = b.brain_id === selectedId;
          return (
            <button
              key={b.brain_id}
              onClick={() => onSelect(b)}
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
                {b.name}
              </div>
              <div className="text-[10px] text-dim font-mono mt-0.5">
                {b.active_version_number
                  ? `v${b.active_version_number} · ${b.total_versions} version${b.total_versions === 1 ? "" : "s"}`
                  : "empty · 0 versions"}
                {b.best_win_rate !== null && b.best_win_rate !== undefined
                  ? ` · best ${Math.round(b.best_win_rate * 100)}% wins`
                  : ""}
              </div>
            </button>
          );
        })}
      </div>
    </aside>
  );
}

// ===========================================================================
// DETAIL — header + versions strip + doctrine + rules + chat + actions
// ===========================================================================

function BrainDetailView({
  brainId,
  versionIdParam,
  onVersion,
  onAfterMutation,
}: {
  brainId: string;
  versionIdParam: string;
  onVersion: (vid: string) => void;
  onAfterMutation: () => void | Promise<void>;
}) {
  const router = useRouter();
  const toast = useToast();
  const [detail, setDetail] = useState<BrainDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [matchCount, setMatchCount] = useState<number | null>(null);
  const [lastMatchId, setLastMatchId] = useState<string | null>(null);

  const refresh = async () => {
    setLoading(true);
    try {
      const d = await getBrain(brainId);
      setDetail(d);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    refresh();
    // Match-history fetch lives in the second effect (after `detail` is
    // known) so we can filter to THIS brain's playbooks in one shot. The
    // earlier "preview count" call was redundant — getBrain returns fast
    // now (after the brain-detail endpoint optimisation), so we don't
    // need to render an interim approximate count.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [brainId]);

  // Once detail is known, refine match count to brain-specific.
  useEffect(() => {
    if (!detail) return;
    let cancelled = false;
    (async () => {
      try {
        const r = await listMatches(200);
        if (cancelled) return;
        const pbIds = new Set(detail.versions.map((v) => v.playbook_id));
        const mine = r.matches.filter((m) => {
          const pb =
            (m as Record<string, unknown>).defense_playbook_id;
          return typeof pb === "string" && pbIds.has(pb);
        });
        setMatchCount(mine.length);
        // Pick the most recent for the "PLAY LAST MATCH" button.
        if (mine.length > 0) {
          // Heuristic: rows are ordered by created_at desc by default
          // (per the API's listMatches). Take the first.
          const head = mine[0] as Record<string, unknown>;
          setLastMatchId(String(head.match_id ?? ""));
        } else {
          setLastMatchId(null);
        }
      } catch {
        // ignore
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [detail]);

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
        {error ?? "brain not found"}
      </div>
    );
  }

  const selectedV: BrainVersion | null =
    detail.versions.find((v) => v.version_id === versionIdParam) ??
    detail.versions.find((v) => v.version_id === detail.active_version_id) ??
    detail.versions.at(-1) ??
    null;

  const onSelectVersion = (vid: string) => onVersion(vid);

  const onActivate = async () => {
    if (!selectedV) return;
    setBusy(true);
    try {
      await activateBrainVersion(brainId, selectedV.version_id);
      await refresh();
      await onAfterMutation();
      toast.push({
        kind: "success",
        message: `Activated v${selectedV.version_number}`,
      });
    } catch (e) {
      toast.push({ kind: "error", message: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const onCompress = async () => {
    if (!selectedV) return;
    setBusy(true);
    try {
      const r = await compressBrainVersion(brainId, selectedV.version_id);
      if (!r.ok) {
        toast.push({ kind: "error", message: r.error ?? "compress failed" });
      } else if (r.doctrine_removed === 0 && r.rules_removed === 0) {
        toast.push({
          message: `v${selectedV.version_number} library already clean`,
        });
      } else {
        toast.push({
          kind: "success",
          message: `v${selectedV.version_number}: −${r.doctrine_removed} doctrine, −${r.rules_removed} rules`,
        });
      }
      await refresh();
    } catch (e) {
      toast.push({ kind: "error", message: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const onDeleteVersion = async () => {
    if (!selectedV) return;
    if (selectedV.version_id === detail.active_version_id) {
      toast.push({
        kind: "error",
        message: "Activate a different version first",
      });
      return;
    }
    if (!confirm(`Delete v${selectedV.version_number}?`)) return;
    setBusy(true);
    try {
      await deleteBrainVersion(brainId, selectedV.version_id);
      await refresh();
      await onAfterMutation();
      toast.push({ message: `Deleted v${selectedV.version_number}` });
    } catch (e) {
      toast.push({ kind: "error", message: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const goPlayLastMatch = () => {
    if (!lastMatchId) return;
    router.push(`/simulation?mode=replay&match=${encodeURIComponent(lastMatchId)}`);
  };

  const goNewEval = () => {
    router.push(
      `/simulation?mode=evaluate&brain=${encodeURIComponent(brainId)}&version=${encodeURIComponent(selectedV?.version_id ?? "")}`,
    );
  };

  // Always available — works on empty brains too. The /simulation TRAIN
  // mode reads the `brain` query param and pre-selects the brain in its
  // form. Empty brains start at version 1 after the first training run.
  const goTrain = () => {
    router.push(
      `/simulation?mode=train&brain=${encodeURIComponent(brainId)}`,
    );
  };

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
          <div className="text-[14px] font-bold truncate" style={{ color: "#e5e2e1" }}>
            {detail.name}
          </div>
          <div className="text-[10px] text-dim font-mono">
            {detail.brain_id} · {detail.total_versions} version{detail.total_versions === 1 ? "" : "s"}
            {matchCount !== null ? ` · ${matchCount} match${matchCount === 1 ? "" : "es"} played` : ""}
          </div>
        </div>
        <div className="flex gap-2 flex-shrink-0">
          <button
            onClick={goTrain}
            className="mil-btn mil-btn-sm mil-btn-primary"
            title="Train this brain (works on empty brains — creates v1)"
          >
            ⚡ TRAIN
          </button>
          <button
            onClick={goNewEval}
            disabled={!selectedV}
            className="mil-btn mil-btn-sm"
          >
            ▶ RUN NEW EVAL
          </button>
          <button
            onClick={goPlayLastMatch}
            disabled={!lastMatchId}
            className="mil-btn mil-btn-sm"
          >
            ⏵ PLAY LAST MATCH
          </button>
        </div>
      </div>

      {/* Versions strip */}
      <div
        className="flex-shrink-0 px-3 py-2 flex items-center gap-1 overflow-x-auto"
        style={{ borderBottom: "1px solid var(--mil)" }}
      >
        <span className="text-[10px] text-dim mr-2 tracking-[0.18em] uppercase">
          VERSIONS
        </span>
        {detail.versions.length === 0 && (
          <span className="text-[11px] text-dim">
            No versions yet — train this brain to create v1.
          </span>
        )}
        {detail.versions.map((v) => {
          const isActive = v.version_id === detail.active_version_id;
          const isSelected = v.version_id === selectedV?.version_id;
          return (
            <button
              key={v.version_id}
              onClick={() => onSelectVersion(v.version_id)}
              className="px-2 py-1 text-[11px] font-mono whitespace-nowrap"
              style={{
                background: isSelected ? "rgba(0,229,255,0.08)" : "transparent",
                border: isSelected
                  ? "1px solid var(--cyan)"
                  : "1px solid var(--mil)",
                color: isSelected ? "var(--cyan)" : "#c4c6d0",
              }}
              title={
                v.scorecard.win_rate !== undefined
                  ? `Win rate ${Math.round(v.scorecard.win_rate * 100)}% over ${v.scorecard.matches ?? 0} matches`
                  : "Untested version"
              }
            >
              {isActive ? "● " : ""}v{v.version_number}
            </button>
          );
        })}
      </div>

      {selectedV ? (
        <DetailBody
          brainId={brainId}
          brainName={detail.name}
          version={selectedV}
          isActive={selectedV.version_id === detail.active_version_id}
          busy={busy}
          onActivate={onActivate}
          onCompress={onCompress}
          onDeleteVersion={onDeleteVersion}
        />
      ) : (
        <div className="flex-1 flex flex-col items-center justify-center gap-3 text-center px-6">
          <div className="text-[12px] text-dim leading-relaxed max-w-md">
            This brain has no trained versions yet. Pick an attack set and
            press TRAIN — the orchestrator will run sims, accumulate
            doctrine + rules, and create v1.
          </div>
          <button
            onClick={goTrain}
            className="mil-btn mil-btn-primary"
          >
            ⚡ TRAIN THIS BRAIN
          </button>
          <Link
            href="/data"
            className="text-[10px] text-dim no-underline"
          >
            need an attack set first? → /data
          </Link>
        </div>
      )}
    </div>
  );
}

// ===========================================================================
// Detail body — doctrine | rules | chat
// ===========================================================================

function DetailBody({
  brainId,
  brainName,
  version,
  isActive,
  busy,
  onActivate,
  onCompress,
  onDeleteVersion,
}: {
  brainId: string;
  brainName: string;
  version: BrainVersion;
  isActive: boolean;
  busy: boolean;
  onActivate: () => void;
  onCompress: () => void;
  onDeleteVersion: () => void;
}) {
  return (
    <div
      className="flex-1 flex flex-col"
      style={{ minHeight: 0, overflow: "hidden" }}
    >
      {/* Library + chat — three columns, fills remaining height */}
      <div
        className="flex-1 grid"
        style={{
          gridTemplateColumns: "1fr 1fr 1.1fr",
          minHeight: 0,
          overflow: "hidden",
        }}
      >
        <DoctrinePanel version={version} />
        <RulesPanel rules={version.rules ?? []} />
        <ChatPanel
          brainId={brainId}
          brainName={brainName}
          version={version}
        />
      </div>

      {/* Action row */}
      <div
        className="flex-shrink-0 px-3 py-2 flex items-center gap-2"
        style={{
          borderTop: "1px solid var(--mil)",
          background: "#161616",
        }}
      >
        <span className="text-[10px] text-dim tracking-[0.18em] uppercase mr-2">
          v{version.version_number}{isActive ? " · ACTIVE" : ""}
        </span>
        {!isActive && (
          <button
            onClick={onActivate}
            disabled={busy}
            className="mil-btn mil-btn-sm mil-btn-primary"
          >
            ACTIVATE
          </button>
        )}
        <button
          onClick={onCompress}
          disabled={busy}
          className="mil-btn mil-btn-sm"
          title="LLM-driven idempotent cleanup of doctrine + rules. Safe to repeat."
        >
          {busy ? "◌ WORKING…" : "✦ COMPRESS LIBRARY"}
        </button>
        {!isActive && (
          <button
            onClick={onDeleteVersion}
            disabled={busy}
            className="mil-btn mil-btn-sm"
            style={{ color: "#ffb4ab" }}
          >
            DELETE
          </button>
        )}
        <Link
          href={`/brains?id=${encodeURIComponent(brainId)}`}
          className="ml-auto text-[10px] text-dim no-underline"
        >
          full editor →
        </Link>
      </div>
    </div>
  );
}

// ===========================================================================
// Doctrine panel — fetches full entries via getBrainVersion and renders
// them grouped by category, collapsible per group.
// ===========================================================================

function DoctrinePanel({ version }: { version: BrainVersion }) {
  const [detail, setDetail] = useState<BrainVersionDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

  // Refetch whenever the selected version changes — entries are
  // version-bound (doctrine_entry_ids snapshot at brain-version save).
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    getBrainVersion(version.brain_id, version.version_id)
      .then((d) => {
        if (!cancelled) setDetail(d);
      })
      .catch((e) => {
        if (!cancelled) setError(String(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [version.brain_id, version.version_id]);

  const grouped = useMemo(() => {
    const m = new Map<string, DoctrineEntry[]>();
    for (const e of detail?.doctrine_entries ?? []) {
      const cat = e.category || "general";
      if (!m.has(cat)) m.set(cat, []);
      m.get(cat)!.push(e);
    }
    // Sort categories alphabetically; within each, sort by confidence desc.
    return Array.from(m.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([cat, entries]) => [
        cat,
        entries
          .slice()
          .sort((a, b) => (b.confidence_score ?? 0) - (a.confidence_score ?? 0)),
      ] as const);
  }, [detail]);

  const toggleCategory = (cat: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(cat)) next.delete(cat);
      else next.add(cat);
      return next;
    });
  };

  const totalEntries = detail?.doctrine_entries.length ?? version.doctrine_entry_count;

  return (
    <section
      className="flex flex-col"
      style={{
        borderRight: "1px solid var(--mil)",
        minHeight: 0,
        overflow: "hidden",
      }}
    >
      <div
        className="px-3 h-10 flex items-center justify-between flex-shrink-0"
        style={{
          borderBottom: "1px solid var(--mil)",
          background: "#161616",
        }}
      >
        <span
          className="font-bold tracking-[0.18em] uppercase text-[11px]"
          style={{ color: "var(--cyan)" }}
        >
          DOCTRINE · {totalEntries}
        </span>
        {grouped.length > 0 && (
          <span className="text-[10px] text-dim font-mono">
            {grouped.length} categor{grouped.length === 1 ? "y" : "ies"}
          </span>
        )}
      </div>
      <div className="flex-1 overflow-y-auto p-2 space-y-1">
        {loading && (
          <div className="text-[11px] text-dim p-2">loading entries…</div>
        )}
        {error && (
          <div className="text-[11px] text-danger p-2">⚠ {error}</div>
        )}
        {!loading && !error && grouped.length === 0 && (
          <div className="text-[11px] text-dim leading-relaxed p-2">
            No doctrine entries yet. Train this brain (or any brain in this
            scenario) to accumulate doctrine — the analyzer + observer write
            principles each match.
          </div>
        )}
        {grouped.map(([cat, entries]) => {
          const isCollapsed = collapsed.has(cat);
          return (
            <div key={cat}>
              <button
                onClick={() => toggleCategory(cat)}
                className="w-full text-left px-2 py-1 flex items-center justify-between gap-2"
                style={{
                  background: "rgba(0,229,255,0.04)",
                  borderLeft: "2px solid var(--cyan)",
                }}
              >
                <span className="text-[10px] tracking-[0.16em] uppercase font-bold text-cyan truncate">
                  {cat}
                </span>
                <span className="text-[10px] text-dim font-mono flex-shrink-0">
                  {entries.length} · {isCollapsed ? "+" : "−"}
                </span>
              </button>
              {!isCollapsed && (
                <div className="space-y-1 mt-1 mb-2">
                  {entries.map((e) => (
                    <DoctrineEntryRow key={e.entry_id} entry={e} />
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function DoctrineEntryRow({ entry }: { entry: DoctrineEntry }) {
  const conf = entry.confidence_score ?? 0;
  const confColor =
    conf >= 0.7 ? "var(--cyan)" : conf >= 0.4 ? "var(--gold)" : "#8d909a";
  const supporters = entry.supporting_match_ids?.length ?? 0;
  return (
    <div
      className="p-2 text-[11px]"
      style={{
        background: "rgba(28,27,27,0.4)",
        borderLeft: `2px solid ${confColor}`,
      }}
    >
      <div className="leading-relaxed" style={{ color: "#e5e2e1" }}>
        {entry.principle_text}
      </div>
      <div className="text-[10px] text-dim font-mono mt-1 flex items-center gap-2 flex-wrap">
        <span style={{ color: confColor }}>
          conf {(conf * 100).toFixed(0)}%
        </span>
        <span>· {supporters} supporter{supporters === 1 ? "" : "s"}</span>
        {entry.version > 1 && <span>· v{entry.version}</span>}
        {entry.human_edited && <span>· ✎ human</span>}
      </div>
    </div>
  );
}

// ===========================================================================
// Rules panel
// ===========================================================================

function RulesPanel({ rules }: { rules: BrainRule[] }) {
  const playbookCount = rules.filter((r) => r.source === "playbook_derived").length;
  const observerCount = rules.filter((r) => r.source === "observer_proposed").length;

  return (
    <section
      className="flex flex-col"
      style={{
        borderRight: "1px solid var(--mil)",
        minHeight: 0,
        overflow: "hidden",
      }}
    >
      <div
        className="px-3 h-10 flex items-center justify-between flex-shrink-0"
        style={{
          borderBottom: "1px solid var(--mil)",
          background: "#161616",
        }}
      >
        <span
          className="font-bold tracking-[0.18em] uppercase text-[11px]"
          style={{ color: "var(--cyan)" }}
        >
          RULES · {rules.length}
        </span>
        <span className="text-[10px] text-dim font-mono">
          <span style={{ color: "var(--cyan)" }}>{playbookCount}</span>P /{" "}
          <span style={{ color: "var(--gold)" }}>{observerCount}</span>O
        </span>
      </div>
      <div className="flex-1 overflow-y-auto p-3 space-y-2">
        {rules.length === 0 && (
          <div className="text-[11px] text-dim leading-relaxed">
            No structured rules. Train this brain to derive rules from its
            playbook; the Observer LLM also proposes rules each training run.
          </div>
        )}
        {rules.map((r) => (
          <div
            key={r.name}
            className="text-[11px] font-mono p-2"
            style={{
              background: "rgba(28,27,27,0.4)",
              borderLeft: `2px solid ${
                r.source === "observer_proposed" ? "var(--gold)" : "var(--cyan)"
              }`,
            }}
          >
            <div className="flex justify-between items-start mb-1 gap-2">
              <span className="text-foreground font-bold break-all">
                {r.name}
              </span>
              <span className="text-[9px] text-dim flex-shrink-0">
                pri {r.priority}
              </span>
            </div>
            <div className="text-dim text-[10px] break-all">
              <span className="text-cyan">when:</span>{" "}
              {JSON.stringify(r.when)}
            </div>
            <div className="text-dim text-[10px] break-all">
              <span className="text-cyan">do:</span>{" "}
              {JSON.stringify(r.action)}
            </div>
            <div className="text-[9px] text-dim mt-0.5">
              src: {r.source.replace("_", " ")} · cd {r.cooldown_ticks}t · conf{" "}
              {(r.confidence ?? 0).toFixed(2)}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

// ===========================================================================
// Chat panel — first-person Q&A with the brain
// ===========================================================================

function ChatPanel({
  brainId,
  brainName,
  version,
}: {
  brainId: string;
  brainName: string;
  version: BrainVersion;
}) {
  const [convo, setConvo] = useState<BrainChatTurn[]>([]);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [costSoFar, setCostSoFar] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);

  // Reset conversation when the version changes — the brain's "self" is
  // version-bound. Per Q5, no persistence across reloads either.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    setConvo([]);
    setCostSoFar(0);
  }, [version.version_id]);

  // Auto-scroll on new messages
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [convo, sending]);

  const onSend = async () => {
    const text = draft.trim();
    if (!text || sending) return;
    const next: BrainChatTurn[] = [...convo, { role: "user", content: text }];
    setConvo(next);
    setDraft("");
    setSending(true);
    try {
      const r = await brainChat(brainId, version.version_id, next);
      setConvo([...next, { role: "assistant", content: r.reply }]);
      setCostSoFar((c) => c + r.cost_usd);
    } catch (e) {
      setConvo([
        ...next,
        {
          role: "assistant",
          content: `[chat failed: ${String(e)}]`,
        },
      ]);
    } finally {
      setSending(false);
    }
  };

  const suggestions = useMemo(
    () => [
      "Walk me through how you'd defend the capital against a bomber wave.",
      "What's the biggest gap in your current rule library?",
      "Which of your doctrine entries has the strongest evidence?",
      "If you had one more rule, what would it be?",
    ],
    [],
  );

  return (
    <section
      className="flex flex-col"
      style={{ minHeight: 0, overflow: "hidden" }}
    >
      <div
        className="px-3 h-10 flex items-center justify-between flex-shrink-0"
        style={{
          borderBottom: "1px solid var(--mil)",
          background: "#161616",
        }}
      >
        <span
          className="font-bold tracking-[0.18em] uppercase text-[11px]"
          style={{ color: "var(--cyan)" }}
        >
          ASK {brainName.toUpperCase()}
        </span>
        <span className="text-[10px] text-dim font-mono">
          ${costSoFar.toFixed(4)} · sonnet · ephemeral
        </span>
      </div>

      <div ref={scrollRef} className="flex-1 overflow-y-auto p-3 space-y-2">
        {convo.length === 0 && (
          <div className="text-[11px] text-dim leading-relaxed">
            <p className="mb-2">
              Ask me anything about how I'd react, what I've learned, or where
              my library has gaps. I see my full doctrine + rule library — I
              won't invent things I don't have.
            </p>
            <div className="space-y-1">
              {suggestions.map((s, i) => (
                <button
                  key={i}
                  onClick={() => setDraft(s)}
                  className="block w-full text-left p-2 text-[10px]"
                  style={{
                    background: "rgba(28,27,27,0.4)",
                    border: "1px solid var(--mil)",
                    color: "#c4c6d0",
                  }}
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}
        {convo.map((m, i) => (
          <ChatMessage key={i} turn={m} />
        ))}
        {sending && (
          <div className="text-[10px] text-dim italic px-2">thinking…</div>
        )}
      </div>

      <div
        className="flex-shrink-0 p-2 flex gap-2"
        style={{ borderTop: "1px solid var(--mil)" }}
      >
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              onSend();
            }
          }}
          rows={2}
          className="mil-input flex-1 text-[11px] resize-none"
          placeholder="Ask the brain… (Enter to send, Shift+Enter for newline)"
          disabled={sending}
        />
        <button
          onClick={onSend}
          disabled={sending || !draft.trim()}
          className="mil-btn mil-btn-primary mil-btn-sm self-stretch px-4"
        >
          {sending ? "…" : "SEND"}
        </button>
      </div>
    </section>
  );
}

function ChatMessage({ turn }: { turn: BrainChatTurn }) {
  const isUser = turn.role === "user";
  return (
    <div
      className="p-2 text-[11px] leading-relaxed whitespace-pre-wrap"
      style={{
        background: isUser
          ? "rgba(0,229,255,0.05)"
          : "rgba(28,27,27,0.4)",
        borderLeft: isUser
          ? "2px solid var(--cyan)"
          : "2px solid var(--gold)",
        color: "#e5e2e1",
      }}
    >
      <div
        className="text-[9px] tracking-[0.18em] uppercase mb-1"
        style={{ color: isUser ? "var(--cyan)" : "var(--gold)" }}
      >
        {isUser ? "YOU" : "BRAIN"}
      </div>
      {turn.content}
    </div>
  );
}
