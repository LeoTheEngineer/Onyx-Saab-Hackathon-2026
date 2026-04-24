"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Header } from "@/components/mil/Header";
import { Panel } from "@/components/mil/Panel";
import { LineChart, type LineChartSeries } from "@/components/mil/LineChart";
import {
  compareVersions,
  getBrain,
  getBrainProgression,
  getLeaderboard,
  listAttackSets,
  listBrains,
  type AttackSet,
  type Brain,
  type BrainProgression,
  type CompareResponse,
  type LeaderboardRow,
} from "@/lib/api";

interface FlatVersion {
  brain_id: string;
  brain_name: string;
  version_id: string;
  version_number: number;
  matches: number;
  win_rate: number | undefined;
}

const COLORS = [
  "#4ade80",
  "#60a5fa",
  "#f472b6",
  "#fbbf24",
  "#a78bfa",
  "#fb7185",
  "#34d399",
];

type Metric = "win_rate" | "avg_fitness" | "capital_survival_rate" | "avg_casualties";

const METRIC_LABELS: Record<Metric, string> = {
  win_rate: "Win rate",
  avg_fitness: "Avg fitness",
  capital_survival_rate: "Capital survival",
  avg_casualties: "Avg casualties",
};

function buildChart(p: BrainProgression | null, metric: Metric) {
  if (!p || p.versions.length === 0) {
    return {
      series: [] as LineChartSeries[],
      xLabels: [] as string[],
      yMax: 1,
      yFormat: (v: number) => `${v}`,
    };
  }
  const sorted = [...p.versions].sort((a, b) => a.version_number - b.version_number);
  const xLabels = sorted.map((v) => `v${v.version_number}`);

  const isRate = metric === "win_rate" || metric === "capital_survival_rate";
  const yMax = isRate ? 1 : metric === "avg_casualties" ? 20000 : 100;
  const yFormat = isRate
    ? (v: number) => `${Math.round(v * 100)}%`
    : (v: number) => v.toLocaleString("en-US");

  const setIds = [...p.attack_sets.map((s) => s.set_id), "__global__"];
  const labels: Record<string, string> = Object.fromEntries([
    ...p.attack_sets.map((s) => [s.set_id, s.name]),
    ["__global__", "All sets"],
  ]);

  const series: LineChartSeries[] = setIds
    .map((sid, i) => ({
      id: sid,
      label: labels[sid],
      color: COLORS[i % COLORS.length],
      points: sorted.map((v) => {
        const cell = p.matrix[v.version_id]?.[sid];
        const raw = cell ? (cell as Record<string, number | undefined>)[metric] : null;
        return { x: v.version_number, y: raw === undefined ? null : raw };
      }),
    }))
    .filter((s) => s.points.some((pt) => pt.y !== null));

  return { series, xLabels, yMax, yFormat };
}

export default function ProgressionPage() {
  return (
    <Suspense fallback={<div className="p-6 text-dim text-xs">loading…</div>}>
      <ProgressionPageInner />
    </Suspense>
  );
}

function ProgressionPageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const urlTab = searchParams.get("tab") as "per" | "compare" | "board" | null;
  const urlBrain = searchParams.get("brain") ?? "";
  const urlMetric = searchParams.get("metric") as Metric | null;

  const [tab, setTab] = useState<"per" | "compare" | "board">(urlTab ?? "per");
  const [brains, setBrains] = useState<Brain[]>([]);
  const [sets, setSets] = useState<AttackSet[]>([]);
  const [brainId, setBrainId] = useState<string>(urlBrain);
  const [progression, setProgression] = useState<BrainProgression | null>(null);
  const [metric, setMetric] = useState<Metric>(urlMetric ?? "win_rate");
  const [board, setBoard] = useState<LeaderboardRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // Compare tab state
  const [selectedVersionIds, setSelectedVersionIds] = useState<Set<string>>(new Set());
  const [compareSetId, setCompareSetId] = useState<string>("");
  const [compareData, setCompareData] = useState<CompareResponse | null>(null);
  const [allVersions, setAllVersions] = useState<FlatVersion[]>([]);

  useEffect(() => {
    Promise.all([listBrains(), listAttackSets(), getLeaderboard()])
      .then(async ([b, s, lb]) => {
        setBrains(b.brains);
        setSets(s.sets);
        setBoard(lb.rows);
        if (!brainId && b.brains[0]) setBrainId(b.brains[0].brain_id);

        // Load every brain's versions in parallel — hackathon scale is fine
        const details = await Promise.all(
          b.brains.map((br) => getBrain(br.brain_id).catch(() => null)),
        );
        const flat: FlatVersion[] = [];
        for (const d of details) {
          if (!d) continue;
          for (const v of d.versions) {
            flat.push({
              brain_id: d.brain_id,
              brain_name: d.name,
              version_id: v.version_id,
              version_number: v.version_number,
              matches: v.scorecard.matches ?? 0,
              win_rate: v.scorecard.win_rate,
            });
          }
        }
        setAllVersions(flat);
      })
      .catch((e) => setError(String(e)));
  }, []);

  useEffect(() => {
    if (!brainId) return;
    setLoading(true);
    getBrainProgression(brainId)
      .then(setProgression)
      .catch((e) => setError(String(e)))
      .finally(() => setLoading(false));
  }, [brainId]);

  const chart = useMemo(() => buildChart(progression, metric), [progression, metric]);

  // Mirror selections into URL
  useEffect(() => {
    const params = new URLSearchParams();
    if (tab !== "per") params.set("tab", tab);
    if (brainId) params.set("brain", brainId);
    if (metric !== "win_rate") params.set("metric", metric);
    const qs = params.toString();
    const target = qs ? `/progression?${qs}` : "/progression";
    if (window.location.pathname + window.location.search !== target) {
      router.replace(target);
    }
  }, [tab, brainId, metric, router]);

  const toggleVersionId = (vid: string) => {
    setSelectedVersionIds((prev) => {
      const next = new Set(prev);
      if (next.has(vid)) next.delete(vid);
      else next.add(vid);
      return next;
    });
  };

  const onRunCompare = async () => {
    if (selectedVersionIds.size < 2) return;
    setError(null);
    try {
      const res = await compareVersions(
        Array.from(selectedVersionIds),
        compareSetId || undefined,
      );
      setCompareData(res);
    } catch (e) {
      setError(String(e));
    }
  };

  return (
    <div className="min-h-screen flex flex-col">
      <Header />
      <main className="flex-1 p-6 max-w-[1500px] mx-auto w-full">
        <div className="mb-6">
          <h1 className="mil-heading text-2xl mb-1">≡ PROGRESSION</h1>
          <p className="text-dim text-sm tracking-wider">
            BRAIN IMPROVEMENT OVER VERSIONS // PROOF THE AI IS LEARNING
          </p>
        </div>

        {error && (
          <div className="mil-panel mb-4 p-3 border-red-900/50">
            <span className="text-danger text-xs">⚠ {error}</span>
          </div>
        )}

        <div className="mil-nav mb-4">
          {([
            ["per", "PER-BRAIN"],
            ["compare", "COMPARE"],
            ["board", "LEADERBOARD"],
          ] as const).map(([k, lbl]) => (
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

        {tab === "per" && (
          <Panel title="PER-BRAIN PROGRESSION">
            <div className="flex items-center gap-3 mb-3">
              <label className="text-xs">
                <span className="mil-label block mb-1">Brain</span>
                <select
                  className="mil-select"
                  value={brainId}
                  onChange={(e) => setBrainId(e.target.value)}
                >
                  {brains.map((b) => (
                    <option key={b.brain_id} value={b.brain_id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-xs">
                <span className="mil-label block mb-1">Metric</span>
                <select
                  className="mil-select"
                  value={metric}
                  onChange={(e) => setMetric(e.target.value as Metric)}
                >
                  {(Object.keys(METRIC_LABELS) as Metric[]).map((k) => (
                    <option key={k} value={k}>
                      {METRIC_LABELS[k]}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {loading && (
              <div className="text-dim text-xs p-4">loading...</div>
            )}

            {!loading && chart.series.length === 0 && (
              <div className="text-center py-10 px-4 border border-dashed border-mil">
                <div className="text-2xl text-dim mb-2">○</div>
                <div className="mil-heading text-sm mb-1">
                  No progression data yet
                </div>
                <div className="text-xs text-dim">
                  Train this brain on at least one attack set in /training to see the curve.
                </div>
              </div>
            )}

            {!loading && chart.series.length > 0 && (
              <>
                <LineChart
                  series={chart.series}
                  xLabels={chart.xLabels}
                  yMax={chart.yMax}
                  yFormat={chart.yFormat}
                />
                <div className="flex gap-4 flex-wrap mt-3 text-[11px]">
                  {chart.series.map((s) => (
                    <span key={s.id} className="flex items-center gap-1">
                      <span
                        className="inline-block w-3 h-3"
                        style={{ background: s.color }}
                      />
                      {s.label}
                    </span>
                  ))}
                </div>
              </>
            )}
          </Panel>
        )}

        {tab === "compare" && (
          <Panel title="HEAD-TO-HEAD COMPARISON">
            <div className="text-[11px] text-dim mb-3">
              Pick any two or more versions across any brains. Optionally narrow
              to one attack set.
            </div>
            <div className="grid grid-cols-[1fr_300px] gap-3 mb-3">
              <div>
                <div className="mil-label mb-1">
                  Versions ({selectedVersionIds.size} selected)
                </div>
                {allVersions.length === 0 ? (
                  <div className="text-[11px] text-dim italic p-2">
                    No brain versions exist yet.
                  </div>
                ) : (
                  <div className="max-h-64 overflow-y-auto border border-mil">
                    {brains.map((b) => {
                      const rows = allVersions.filter((v) => v.brain_id === b.brain_id);
                      if (rows.length === 0) return null;
                      return (
                        <div key={b.brain_id} className="border-b border-mil last:border-b-0">
                          <div className="text-[10px] text-dim bg-surface-1 px-2 py-1 font-mono">
                            {b.name}
                          </div>
                          {rows.map((v) => {
                            const picked = selectedVersionIds.has(v.version_id);
                            const wrStr =
                              v.win_rate !== undefined && v.matches > 0
                                ? `${Math.round(v.win_rate * 100)}% wins`
                                : `${v.matches} matches`;
                            return (
                              <label
                                key={v.version_id}
                                className="flex items-center gap-2 px-2 py-1 text-[11px] cursor-pointer hover:bg-surface-1"
                                style={{
                                  background: picked ? "var(--surface-2)" : undefined,
                                }}
                              >
                                <input
                                  type="checkbox"
                                  checked={picked}
                                  onChange={() => toggleVersionId(v.version_id)}
                                  className="accent-green-400"
                                />
                                <span className="flex-1">v{v.version_number}</span>
                                <span className="text-dim text-[10px]">{wrStr}</span>
                              </label>
                            );
                          })}
                        </div>
                      );
                    })}
                  </div>
                )}
                <div className="flex gap-1 mt-2">
                  <button
                    type="button"
                    className="mil-btn mil-btn-sm"
                    onClick={() => setSelectedVersionIds(new Set())}
                  >
                    CLEAR
                  </button>
                  <span className="text-[10px] text-dim self-center ml-2">
                    {selectedVersionIds.size < 2
                      ? "pick at least 2"
                      : `${selectedVersionIds.size} versions selected`}
                  </span>
                </div>
              </div>
              <div>
                <div className="mil-label mb-1">Attack set (optional)</div>
                <select
                  className="mil-select"
                  value={compareSetId}
                  onChange={(e) => setCompareSetId(e.target.value)}
                >
                  <option value="">All sets</option>
                  {sets.map((s) => (
                    <option key={s.set_id} value={s.set_id}>
                      {s.name}
                    </option>
                  ))}
                </select>
                <button
                  onClick={onRunCompare}
                  disabled={selectedVersionIds.size < 2}
                  className="mil-btn mil-btn-primary w-full mt-3"
                >
                  COMPARE
                </button>
              </div>
            </div>

            {compareData && compareData.columns.length > 0 ? (
              <div>
                <div className="text-xs text-dim mb-2">
                  Filter: {compareData.attack_set_name ?? "All sets"}
                </div>
                {(["win_rate", "avg_fitness", "capital_survival_rate", "avg_casualties"] as const).map((key) => {
                  const max = Math.max(
                    ...compareData.columns.map(
                      (c) => (c.scorecard as Record<string, number | undefined>)[key] ?? 0,
                    ),
                  );
                  const isRate = key === "win_rate" || key === "capital_survival_rate";
                  return (
                    <div key={key} className="mb-4">
                      <div className="mil-label mb-2">{METRIC_LABELS[key as Metric]}</div>
                      {compareData.columns.map((c) => {
                        const v = (c.scorecard as Record<string, number | undefined>)[key] ?? 0;
                        const w = max > 0 ? (v / max) * 100 : 0;
                        return (
                          <div
                            key={c.version_id}
                            className="flex items-center gap-2 mb-1"
                          >
                            <Link
                              href={`/brains?id=${c.brain_id}&v=${c.version_id}`}
                              className="w-48 text-xs text-accent no-underline hover:underline"
                            >
                              {c.brain_name} v{c.version_number}
                            </Link>
                            <div className="flex-1 h-3 bg-surface-1">
                              <div
                                style={{
                                  width: `${w}%`,
                                  background: "var(--accent)",
                                  height: "100%",
                                }}
                              />
                            </div>
                            <span className="w-20 font-mono text-[11px] text-right">
                              {isRate ? `${Math.round(v * 100)}%` : v.toFixed(1)}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            ) : compareData ? (
              <div className="text-dim text-xs p-4">
                No matches for the selected filter.
              </div>
            ) : (
              <div className="text-dim text-xs p-4">
                Pick versions and press COMPARE.
              </div>
            )}
          </Panel>
        )}

        {tab === "board" && (
          <Panel title="LEADERBOARD (BEST WIN RATE ACROSS BRAINS)">
            {board.length === 0 ? (
              <div className="text-center py-10 px-4 border border-dashed border-mil">
                <div className="text-2xl text-dim mb-2">○</div>
                <div className="mil-heading text-sm mb-1">No matches yet</div>
                <div className="text-xs text-dim">
                  Train at least one brain to see leaderboard rankings.
                </div>
              </div>
            ) : (
              <table className="mil-table">
                <thead>
                  <tr>
                    <th>BRAIN</th>
                    <th>BEST VERSION</th>
                    <th>ACTIVE</th>
                    <th>WIN RATE</th>
                    <th>MATCHES</th>
                    <th>TOTAL VERSIONS</th>
                  </tr>
                </thead>
                <tbody>
                  {board.map((r) => (
                    <tr key={r.brain_id} className="cursor-pointer hover:bg-surface-1"
                        onClick={() => (window.location.href = `/brains?id=${r.brain_id}`)}>
                      <td>
                        <Link href={`/brains?id=${r.brain_id}`}
                              className="mil-value text-accent no-underline hover:underline"
                              onClick={(e) => e.stopPropagation()}>
                          {r.brain_name}
                        </Link>
                      </td>
                      <td className="font-mono">v{r.best_version_number}</td>
                      <td className="font-mono">
                        {r.active_version_number
                          ? `v${r.active_version_number}`
                          : "—"}
                      </td>
                      <td className="font-mono mil-value-accent">
                        {(r.win_rate * 100).toFixed(0)}%
                      </td>
                      <td className="font-mono">{r.matches}</td>
                      <td className="font-mono">{r.total_versions}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Panel>
        )}
      </main>
    </div>
  );
}
