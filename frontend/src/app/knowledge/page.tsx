"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Header } from "@/components/mil/Header";
import { Panel } from "@/components/mil/Panel";
import { EmptyState } from "@/components/mil/EmptyState";
import {
  getBrainKnowledge,
  listBrains,
  type Brain,
  type BrainKnowledge,
} from "@/lib/api";

type Tab = "doctrine" | "playbook" | "matches" | "patterns";

function fmtPct(v: number | undefined | null): string {
  if (v === null || v === undefined) return "—";
  return `${Math.round(v * 100)}%`;
}

export default function KnowledgePage() {
  return (
    <Suspense fallback={<div className="p-6 text-dim text-xs">loading…</div>}>
      <KnowledgePageInner />
    </Suspense>
  );
}

function KnowledgePageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const urlBrainId = searchParams.get("brain") ?? "";
  const urlTab = (searchParams.get("tab") as Tab | null) ?? null;

  const [brains, setBrains] = useState<Brain[]>([]);
  const [brainId, setBrainId] = useState<string>(urlBrainId);
  const [data, setData] = useState<BrainKnowledge | null>(null);
  const [tab, setTab] = useState<Tab>(urlTab ?? "doctrine");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    listBrains()
      .then((r) => {
        setBrains(r.brains);
        // If no brain picked via URL, pick the first one
        if (!brainId && r.brains[0]) setBrainId(r.brains[0].brain_id);
      })
      .catch((e) => setError(String(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Mirror selection into URL so reload + share work.
  useEffect(() => {
    const params = new URLSearchParams();
    if (brainId) params.set("brain", brainId);
    if (tab !== "doctrine") params.set("tab", tab);
    const qs = params.toString();
    const target = qs ? `/knowledge?${qs}` : "/knowledge";
    if (window.location.pathname + window.location.search !== target) {
      router.replace(target);
    }
  }, [brainId, tab, router]);

  useEffect(() => {
    if (!brainId) {
      setData(null);
      return;
    }
    setLoading(true);
    getBrainKnowledge(brainId)
      .then(setData)
      .catch((e) => setError(String(e)))
      .finally(() => setLoading(false));
  }, [brainId]);

  return (
    <div className="min-h-screen flex flex-col">
      <Header />
      <main className="flex-1 p-6 max-w-[1700px] mx-auto w-full">
        <div className="mb-6">
          <h1 className="mil-heading text-2xl mb-1">⌧ KNOWLEDGE</h1>
          <p className="text-dim text-sm tracking-wider">
            EVERYTHING A BRAIN HAS LEARNED // DOCTRINE · PLAYBOOK · MATCHES · PATTERNS
          </p>
        </div>

        {error && (
          <div className="mil-panel mb-4 p-3 border-red-900/50">
            <span className="text-danger text-xs">⚠ {error}</span>
          </div>
        )}

        {brains.length === 0 ? (
          <EmptyState
            title="No brains yet"
            description="Create a brain and train it — this page will then show everything it knows."
            ctaLabel="GO TO BRAINS →"
            ctaHref="/brains"
          />
        ) : (
          <div className="grid grid-cols-[260px_1fr] gap-4">
            {/* Brain rail */}
            <Panel title={`BRAINS (${brains.length})`}>
              <div className="space-y-1">
                {brains.map((b) => {
                  const selected = b.brain_id === brainId;
                  return (
                    <button
                      key={b.brain_id}
                      onClick={() => setBrainId(b.brain_id)}
                      className="w-full text-left p-2 mil-panel text-[11px] hover:bg-surface-1"
                      style={{
                        background: selected ? "var(--surface-2)" : undefined,
                        borderLeft: selected
                          ? "3px solid var(--accent)"
                          : "3px solid transparent",
                      }}
                    >
                      <div className="mil-value">{b.name}</div>
                      <div className="text-[10px] text-dim">
                        {b.total_versions} version{b.total_versions === 1 ? "" : "s"}
                        {b.active_version_number
                          ? ` · active v${b.active_version_number}`
                          : ""}
                        {b.best_win_rate !== null
                          ? ` · ${fmtPct(b.best_win_rate)} wins`
                          : ""}
                      </div>
                    </button>
                  );
                })}
              </div>
            </Panel>

            {/* Main column */}
            <div className="space-y-4">
              {loading && !data && (
                <Panel title="LOADING">
                  <div className="text-dim text-xs p-4">loading brain knowledge…</div>
                </Panel>
              )}

              {data && (
                <>
                  <Panel
                    title={data.brain.name}
                    badge={
                      data.brain.active_version_number
                        ? `ACTIVE v${data.brain.active_version_number}`
                        : "EMPTY"
                    }
                  >
                    <div className="grid grid-cols-4 gap-4 text-xs">
                      <div>
                        <div className="mil-label">Versions</div>
                        <div className="mil-value-accent text-2xl">
                          {data.versions.length}
                        </div>
                      </div>
                      <div>
                        <div className="mil-label">Doctrine</div>
                        <div className="mil-value-accent text-2xl">
                          {data.doctrine_entries.length}
                        </div>
                        <div className="text-[10px] text-dim">active rules</div>
                      </div>
                      <div>
                        <div className="mil-label">Matches</div>
                        <div className="mil-value-accent text-2xl">
                          {data.matches.length}
                        </div>
                        <div className="text-[10px] text-dim">
                          {data.matches.filter((m) => m.outcome === "WIN").length} wins
                        </div>
                      </div>
                      <div>
                        <div className="mil-label">Patterns faced</div>
                        <div className="mil-value-accent text-2xl">
                          {data.patterns.length}
                        </div>
                      </div>
                    </div>
                    {data.brain.description && (
                      <>
                        <hr className="mil-divider" />
                        <div className="text-xs text-dim">{data.brain.description}</div>
                      </>
                    )}
                  </Panel>

                  <div className="mil-nav">
                    {(
                      [
                        ["doctrine", "DOCTRINE"],
                        ["playbook", "PLAYBOOK"],
                        ["matches", "MATCHES"],
                        ["patterns", "PATTERNS"],
                      ] as const
                    ).map(([k, lbl]) => (
                      <button
                        key={k}
                        className="mil-nav-item"
                        data-state={tab === k ? "active" : "inactive"}
                        onClick={() => setTab(k)}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>

                  {tab === "doctrine" && (
                    <Panel
                      title={`ACTIVE DOCTRINE (${data.doctrine_entries.length})`}
                    >
                      <div className="text-[11px] text-dim mb-3">
                        Snapshot from{" "}
                        {data.brain.active_version_number
                          ? `v${data.brain.active_version_number}`
                          : "the active version"}
                        . Other versions may have had different snapshots.
                      </div>
                      {data.doctrine_entries.length === 0 ? (
                        <EmptyState
                          title="No doctrine yet"
                          description="Train this brain on more attack sets to grow its doctrine."
                          ctaLabel="GO TO TRAINING →"
                          ctaHref="/training"
                        />
                      ) : (
                        <div className="space-y-2">
                          {data.doctrine_entries.map((d) => (
                            <div key={d.entry_id} className="mil-panel p-3">
                              <div className="flex justify-between items-start mb-1">
                                <span className="mil-badge mil-badge-dim">
                                  {d.category}
                                </span>
                                <span className="text-[10px] text-dim font-mono">
                                  v{d.version} · conf{" "}
                                  {Math.round(d.confidence_score * 100)}%
                                  {d.human_edited && " · EDITED"}
                                </span>
                              </div>
                              <div className="text-sm mil-value mb-1">
                                {d.principle_text}
                              </div>
                              <div className="text-[10px] text-muted mt-1">
                                supported by {d.supporting_match_ids.length}{" "}
                                match{d.supporting_match_ids.length === 1 ? "" : "es"}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </Panel>
                  )}

                  {tab === "playbook" && (
                    <Panel title="ACTIVE PLAYBOOK">
                      {!data.playbook ? (
                        <EmptyState
                          title="No playbook yet"
                          description="Train this brain once to generate its first playbook."
                          ctaLabel="GO TO TRAINING →"
                          ctaHref="/training"
                        />
                      ) : (
                        <div className="space-y-3">
                          <div>
                            <div className="mil-label">Name</div>
                            <div className="text-sm mil-value">
                              {data.playbook.name}
                            </div>
                          </div>
                          {data.playbook.description && (
                            <div>
                              <div className="mil-label">Description</div>
                              <div className="text-xs">
                                {data.playbook.description}
                              </div>
                            </div>
                          )}
                          {data.playbook.doctrine_notes && (
                            <div>
                              <div className="mil-label">Doctrine notes</div>
                              <div className="text-xs text-dim">
                                {data.playbook.doctrine_notes}
                              </div>
                            </div>
                          )}
                          <hr className="mil-divider" />
                          <div>
                            <div className="mil-label mb-2">
                              STANDING ORDERS (
                              {data.playbook.standing_orders.length})
                            </div>
                            <div className="space-y-1 max-h-[240px] overflow-y-auto">
                              {data.playbook.standing_orders.map(
                                (o: Record<string, unknown>, i: number) => (
                                  <div
                                    key={i}
                                    className="mil-panel p-2 text-[11px]"
                                  >
                                    <div className="flex justify-between">
                                      <span className="text-accent">
                                        {String(o.name)}
                                      </span>
                                      <span className="mil-badge mil-badge-dim">
                                        {String(o.type)}
                                      </span>
                                    </div>
                                    <div className="text-dim mt-1">
                                      {String(o.count)}× {String(o.aircraft_type)}
                                    </div>
                                  </div>
                                ),
                              )}
                            </div>
                          </div>
                          <div>
                            <div className="mil-label mb-2">
                              TRIGGERS ({data.playbook.triggers.length})
                            </div>
                            <div className="space-y-1 max-h-[280px] overflow-y-auto">
                              {data.playbook.triggers.map(
                                (t: Record<string, unknown>, i: number) => {
                                  const when = t.when as
                                    | { condition?: string }
                                    | undefined;
                                  const action = t.action as
                                    | { type?: string }
                                    | undefined;
                                  return (
                                    <div
                                      key={i}
                                      className="mil-panel p-2 text-[11px]"
                                    >
                                      <div className="flex justify-between">
                                        <span className="text-accent">
                                          {String(t.name)}
                                        </span>
                                        <span className="text-[9px] text-dim">
                                          pri {String(t.priority)}
                                        </span>
                                      </div>
                                      <div className="text-dim mt-1 font-mono">
                                        WHEN: {when?.condition}
                                        <br />
                                        DO: {action?.type}
                                      </div>
                                    </div>
                                  );
                                },
                              )}
                            </div>
                          </div>
                        </div>
                      )}
                    </Panel>
                  )}

                  {tab === "matches" && (
                    <Panel title={`MATCHES (${data.matches.length})`}>
                      {data.matches.length === 0 ? (
                        <EmptyState
                          title="No matches yet"
                          description="Train or evaluate this brain to populate its match history."
                        />
                      ) : (
                        <div className="max-h-[600px] overflow-y-auto">
                          <table className="mil-table">
                            <thead>
                              <tr>
                                <th>MATCH</th>
                                <th>VERSION</th>
                                <th>OUTCOME</th>
                                <th>FITNESS</th>
                                <th>CASUALTIES</th>
                                <th>CAPITAL</th>
                              </tr>
                            </thead>
                            <tbody>
                              {data.matches.map((m) => (
                                <tr key={m.match_id}>
                                  <td className="font-mono text-[10px]">
                                    <Link
                                      href={`/evaluation?match=${m.match_id}`}
                                      className="text-accent underline no-underline hover:underline"
                                      title="Open replay in Evaluation"
                                    >
                                      {m.match_id.substring(0, 12)}
                                    </Link>
                                  </td>
                                  <td className="font-mono">
                                    {m.version_number && data.brain.brain_id ? (
                                      <Link
                                        href={`/brains?id=${data.brain.brain_id}`}
                                        className="text-accent no-underline hover:underline"
                                      >
                                        v{m.version_number}
                                      </Link>
                                    ) : (
                                      "—"
                                    )}
                                  </td>
                                  <td>
                                    <span
                                      className={`mil-badge ${
                                        m.outcome === "WIN"
                                          ? "mil-badge-win"
                                          : m.outcome === "LOSS"
                                          ? "mil-badge-loss"
                                          : "mil-badge-timeout"
                                      }`}
                                    >
                                      {m.outcome}
                                    </span>
                                  </td>
                                  <td className="font-mono mil-value-accent">
                                    {m.fitness_score.toFixed(1)}
                                  </td>
                                  <td className="font-mono">
                                    {m.total_civilian_casualties.toLocaleString("en-US")}
                                  </td>
                                  <td>{m.capital_survived ? "✓" : "✗"}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </Panel>
                  )}

                  {tab === "patterns" && (
                    <Panel title={`ATTACK PATTERNS FACED (${data.patterns.length})`}>
                      {data.patterns.length === 0 ? (
                        <EmptyState
                          title="No patterns faced yet"
                          description="Train this brain against attack sets — each distinct attack shape becomes a pattern."
                        />
                      ) : (
                        <div className="max-h-[600px] overflow-y-auto">
                          <table className="mil-table">
                            <thead>
                              <tr>
                                <th>DESCRIPTION</th>
                                <th>WAVES</th>
                                <th>MATCHES</th>
                                <th>WINS</th>
                                <th>WIN RATE</th>
                                <th>BEST FITNESS</th>
                              </tr>
                            </thead>
                            <tbody>
                              {data.patterns.map((p) => (
                                <tr key={p.pattern_id}>
                                  <td className="text-xs">
                                    {p.canonical_description}
                                  </td>
                                  <td className="font-mono">{p.wave_count}</td>
                                  <td className="font-mono">
                                    {p.matches_against_brain}
                                  </td>
                                  <td className="font-mono">
                                    {p.wins_against_brain}
                                  </td>
                                  <td className="font-mono mil-value-accent">
                                    {fmtPct(p.win_rate)}
                                  </td>
                                  <td className="font-mono">
                                    {p.best_fitness.toFixed(1)}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </Panel>
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
