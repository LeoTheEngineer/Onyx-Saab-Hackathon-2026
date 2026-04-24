# 02 — Frontend

## New page: `/progression`

Create `frontend/src/app/progression/page.tsx`.

### Layout

```
\u250c\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2510
\u2502 \u2261 PROGRESSION                                                              \u2502
\u2502 Proof the AI is improving. Win rate per brain across versions.             \u2502
\u251c\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2524
\u2502 [ PER-BRAIN ]  [ COMPARE ]  [ LEADERBOARD ]                               \u2502
\u251c\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2524
\u2502 Brain: [Capital Sentinel \u25be]     Metric: [Win rate \u25be]   [\u21bb refresh]            \u2502
\u2502                                                                           \u2502
\u2502 100% \u2500\u252c\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500                  \u2502
\u2502       \u2502         Drone Feints                                             \u2502
\u2502  75%  \u253c             \u2022\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2022                              \u2502
\u2502       \u2502  \u2022\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2022                                              \u2502
\u2502  50%  \u253c                                                                  \u2502
\u2502       \u2502     \u2022\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2022       Bomber Saturation         \u2502
\u2502  25%  \u253c           \u2022\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2022                                        \u2502
\u2502       \u2502                                                                   \u2502
\u2502   0%  \u2514\u2500\u2500\u2500\u2500\u2500\u2500\u252c\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2534\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u252c\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500           \u2502
\u2502              v1           v2           v3                                \u2502
\u2502                                                                           \u2502
\u2502 Legend:                                                                   \u2502
\u2502   \u2022 Bomber Saturation  \u2022 Drone Feints  \u2022 All sets                          \u2502
\u2514\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2518
```

### Tabs

- **Per-Brain** \u2014 line chart, default tab.
- **Compare** \u2014 pick multiple versions, horizontal bars per metric.
- **Leaderboard** \u2014 table of brains sorted by best win rate.

## In-house line chart

Don't pull in `recharts`. Write a tiny SVG component that takes:

```typescript
type Series = {
  id: string;
  label: string;
  color: string;
  points: { x: number; y: number | null }[];   // y in [0, 1]
};
```

Put it at `frontend/src/components/mil/LineChart.tsx`:

```tsx
"use client";

type Point = { x: number; y: number | null };
type Series = { id: string; label: string; color: string; points: Point[] };

export function LineChart({
  series, xLabels, yMax = 1, height = 280, yFormat,
}: {
  series: Series[];
  xLabels: string[];
  yMax?: number;
  height?: number;
  yFormat?: (v: number) => string;
}) {
  const width = 640;
  const padL = 48, padR = 16, padT = 12, padB = 32;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;

  const n = xLabels.length;
  const xAt = (i: number) =>
    n <= 1 ? padL + innerW / 2 : padL + (i / (n - 1)) * innerW;
  const yAt = (v: number) =>
    padT + innerH - (Math.max(0, Math.min(yMax, v)) / yMax) * innerH;

  const fmt = yFormat ?? ((v) => `${Math.round(v * 100)}%`);

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * yMax);

  return (
    <svg width="100%" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="progression">
      {/* Grid */}
      {yTicks.map((t, i) => {
        const y = yAt(t);
        return (
          <g key={i}>
            <line x1={padL} x2={width - padR} y1={y} y2={y}
                  stroke="var(--surface-2)" strokeWidth={1} />
            <text x={padL - 6} y={y + 4} fontSize={10} textAnchor="end"
                  fill="var(--dim)">{fmt(t)}</text>
          </g>
        );
      })}

      {/* X labels */}
      {xLabels.map((lbl, i) => (
        <text key={i} x={xAt(i)} y={height - 8} fontSize={10}
              textAnchor="middle" fill="var(--dim)">{lbl}</text>
      ))}

      {/* Lines */}
      {series.map((s) => {
        const segments: string[] = [];
        let cur: string[] = [];
        s.points.forEach((p, i) => {
          if (p.y === null || Number.isNaN(p.y)) {
            if (cur.length) segments.push(cur.join(" "));
            cur = [];
            return;
          }
          const cmd = cur.length === 0 ? "M" : "L";
          cur.push(`${cmd}${xAt(i)},${yAt(p.y)}`);
        });
        if (cur.length) segments.push(cur.join(" "));
        return (
          <g key={s.id}>
            {segments.map((d, i) => (
              <path key={i} d={d} fill="none" stroke={s.color} strokeWidth={1.5} />
            ))}
            {s.points.map((p, i) =>
              p.y === null ? null : (
                <circle key={i} cx={xAt(i)} cy={yAt(p.y)} r={3}
                        fill={s.color} stroke="var(--surface-0)" strokeWidth={1} />
              ),
            )}
          </g>
        );
      })}
    </svg>
  );
}
```

## Page wire-up

```tsx
"use client";

import { useEffect, useMemo, useState } from "react";
import { Header } from "@/components/mil/Header";
import { Panel } from "@/components/mil/Panel";
import { LineChart } from "@/components/mil/LineChart";
import {
  compareVersions, getBrainProgression, getLeaderboard, listBrains,
  type Brain, type BrainProgression, type CompareResponse, type LeaderboardRow,
} from "@/lib/api";

const COLORS = ["#4ade80", "#60a5fa", "#f472b6", "#fbbf24", "#a78bfa", "#fb7185"];

type Metric = "win_rate" | "avg_fitness" | "capital_survival_rate" | "avg_casualties";

export default function ProgressionPage() {
  const [tab, setTab] = useState<"per" | "compare" | "board">("per");
  const [brains, setBrains] = useState<Brain[]>([]);
  const [brainId, setBrainId] = useState<string>("");
  const [progression, setProgression] = useState<BrainProgression | null>(null);
  const [metric, setMetric] = useState<Metric>("win_rate");
  const [board, setBoard] = useState<LeaderboardRow[]>([]);

  useEffect(() => {
    listBrains().then((r) => {
      setBrains(r.brains);
      if (r.brains[0]) setBrainId(r.brains[0].brain_id);
    });
    getLeaderboard().then((r) => setBoard(r.rows));
  }, []);

  useEffect(() => {
    if (!brainId) return;
    getBrainProgression(brainId).then(setProgression);
  }, [brainId]);

  const chart = useMemo(() => buildChart(progression, metric), [progression, metric]);

  return (
    <div className="min-h-screen flex flex-col">
      <Header />
      <main className="flex-1 p-6 max-w-[1400px] mx-auto w-full">
        <div className="mb-6">
          <h1 className="mil-heading text-2xl mb-1">\u2261 PROGRESSION</h1>
          <p className="text-dim text-sm tracking-wider">
            BRAIN IMPROVEMENT OVER VERSIONS // WIN RATE BY ATTACK SET
          </p>
        </div>

        <div className="mil-nav mb-4">
          {([["per","PER-BRAIN"],["compare","COMPARE"],["board","LEADERBOARD"]] as const)
            .map(([k, lbl]) => (
              <button key={k} className="mil-nav-item"
                      data-state={tab === k ? "active" : "inactive"}
                      onClick={() => setTab(k)}>{lbl}</button>
            ))}
        </div>

        {tab === "per" && (
          <Panel title="PER-BRAIN PROGRESSION">
            <div className="flex items-center gap-3 mb-3">
              <label className="text-xs">
                <span className="mil-label block mb-1">Brain</span>
                <select className="mil-select" value={brainId}
                        onChange={(e) => setBrainId(e.target.value)}>
                  {brains.map((b) => (
                    <option key={b.brain_id} value={b.brain_id}>{b.name}</option>
                  ))}
                </select>
              </label>
              <label className="text-xs">
                <span className="mil-label block mb-1">Metric</span>
                <select className="mil-select" value={metric}
                        onChange={(e) => setMetric(e.target.value as Metric)}>
                  <option value="win_rate">Win rate</option>
                  <option value="avg_fitness">Avg fitness</option>
                  <option value="capital_survival_rate">Capital survival</option>
                  <option value="avg_casualties">Avg casualties</option>
                </select>
              </label>
            </div>
            {chart.series.length === 0 ? (
              <div className="text-dim text-xs p-8 text-center">
                [ not enough data yet \u2014 train this brain on at least one set ]
              </div>
            ) : (
              <>
                <LineChart series={chart.series} xLabels={chart.xLabels}
                           yMax={chart.yMax} yFormat={chart.yFormat} />
                <div className="flex gap-4 flex-wrap mt-3 text-[11px]">
                  {chart.series.map((s) => (
                    <span key={s.id} className="flex items-center gap-1">
                      <span className="inline-block w-3 h-3"
                            style={{ background: s.color }} />
                      {s.label}
                    </span>
                  ))}
                </div>
              </>
            )}
          </Panel>
        )}

        {tab === "compare" && <CompareTab brains={brains} />}

        {tab === "board" && (
          <Panel title="LEADERBOARD (BEST WIN RATE ACROSS BRAINS)">
            <table className="mil-table">
              <thead>
                <tr>
                  <th>BRAIN</th><th>BEST VERSION</th><th>ACTIVE</th>
                  <th>WIN RATE</th><th>MATCHES</th><th>TOTAL VERSIONS</th>
                </tr>
              </thead>
              <tbody>
                {board.map((r) => (
                  <tr key={r.brain_id}>
                    <td className="mil-value">{r.brain_name}</td>
                    <td className="font-mono">v{r.best_version_number}</td>
                    <td className="font-mono">
                      {r.active_version_number ? `v${r.active_version_number}` : "\u2014"}
                    </td>
                    <td className="font-mono mil-value-accent">
                      {(r.win_rate * 100).toFixed(0)}%
                    </td>
                    <td className="font-mono">{r.matches}</td>
                    <td className="font-mono">{r.total_versions}</td>
                  </tr>
                ))}
                {board.length === 0 && (
                  <tr><td colSpan={6} className="text-center text-dim py-6">[ empty ]</td></tr>
                )}
              </tbody>
            </table>
          </Panel>
        )}
      </main>
    </div>
  );
}

function buildChart(p: BrainProgression | null, metric: Metric) {
  if (!p || p.versions.length === 0) {
    return { series: [] as any[], xLabels: [] as string[], yMax: 1, yFormat: (v: number) => `${v}` };
  }
  const sorted = [...p.versions].sort((a, b) => a.version_number - b.version_number);
  const xLabels = sorted.map((v) => `v${v.version_number}`);

  const isRate = metric === "win_rate" || metric === "capital_survival_rate";
  const yMax = isRate ? 1 : metric === "avg_casualties" ? 20000 : 100;
  const yFormat = isRate
    ? (v: number) => `${Math.round(v * 100)}%`
    : (v: number) => v.toLocaleString();

  // One series per attack set + one for __global__.
  const setIds = [...p.attack_sets.map((s) => s.set_id), "__global__"];
  const labels: Record<string, string> = Object.fromEntries([
    ...p.attack_sets.map((s) => [s.set_id, s.name]),
    ["__global__", "All sets"],
  ]);

  const series = setIds.map((sid, i) => ({
    id: sid,
    label: labels[sid],
    color: COLORS[i % COLORS.length],
    points: sorted.map((v) => {
      const cell = p.matrix[v.version_id]?.[sid];
      const raw = cell ? (cell as any)[metric] : null;
      return { x: v.version_number, y: raw === undefined ? null : raw };
    }),
  })).filter((s) => s.points.some((pt) => pt.y !== null));

  return { series, xLabels, yMax, yFormat };
}
```

### Compare tab

```tsx
function CompareTab({ brains }: { brains: Brain[] }) {
  const [selectedVersions, setSelectedVersions] = useState<string[]>([]);
  const [setId, setSetId] = useState<string>("");
  const [data, setData] = useState<CompareResponse | null>(null);
  // ...
  const run = async () => {
    if (selectedVersions.length < 2) return;
    const res = await compareVersions(selectedVersions, setId || undefined);
    setData(res);
  };
  // Render: multi-select of version_ids across all brains,
  // set dropdown, "COMPARE" button, then:
  // Horizontal bars for win_rate, avg_fitness, capital_survival_rate, avg_casualties
  // one row per column.
  return (
    <Panel title="HEAD-TO-HEAD COMPARISON">
      {/* ... simplify: pick versions via a flat dropdown list with brain name prefix ... */}
      {/* Ship a working-but-ugly version first. */}
    </Panel>
  );
}
```

Exact compare UI: horizontal bar chart per metric. Each row is a `version_id` with brain name + version number as label. Bar width is scaled to the max value in the column group.

Example metric rendering (pseudo):

```tsx
{["win_rate", "avg_fitness", "capital_survival_rate"].map((key) => {
  const max = Math.max(...data.columns.map((c) => (c.scorecard as any)[key] ?? 0));
  return (
    <div key={key} className="mb-3">
      <div className="mil-label mb-1">{key.toUpperCase()}</div>
      {data.columns.map((c) => {
        const v = (c.scorecard as any)[key] ?? 0;
        const w = max > 0 ? (v / max) * 100 : 0;
        return (
          <div key={c.version_id} className="flex items-center gap-2 mb-1">
            <span className="w-40 text-xs">{c.brain_name} v{c.version_number}</span>
            <div className="flex-1 h-3 bg-surface-1">
              <div style={{ width: `${w}%`, background: "var(--accent)", height: "100%" }} />
            </div>
            <span className="w-16 font-mono text-[11px]">
              {key.includes("rate") ? `${Math.round(v * 100)}%` : v.toFixed(1)}
            </span>
          </div>
        );
      })}
    </div>
  );
})}
```

## Nav update

```typescript
const NAV = [
  { href: "/", label: "OVERVIEW" },
  { href: "/training", label: "TRAIN" },
  { href: "/attacks", label: "ATTACKS" },
  { href: "/brains", label: "BRAINS" },
  { href: "/progression", label: "PROGRESSION" },    // NEW
  { href: "/evaluation", label: "EVALUATE" },
  { href: "/knowledge", label: "KNOWLEDGE" },
  { href: "/settings", label: "SETTINGS" },
];
```

## Overview page update

Replace or add a stat card showing "best win rate across all brains":

```tsx
<Panel title="BEST WIN RATE">
  <div className="text-3xl mil-value-accent font-bold">
    {board[0] ? `${Math.round(board[0].win_rate * 100)}%` : "\u2014"}
  </div>
  <div className="text-dim text-[10px]">
    {board[0] ? `${board[0].brain_name} v${board[0].best_version_number}` : "no matches yet"}
  </div>
</Panel>
```

Load `board` via `getLeaderboard()` on mount.

## Done criteria

- [ ] `/progression` renders without errors.
- [ ] Per-Brain tab: dropdown lists brains; chart draws lines per set + global when data exists.
- [ ] Metric dropdown switches Y axis and rescales.
- [ ] Compare tab lets you pick \u22652 versions and renders horizontal bars.
- [ ] Leaderboard tab table sorts by win rate desc.
- [ ] Nav includes PROGRESSION.
- [ ] Overview stat card shows current best.
- [ ] No visual breakage on narrow windows (\u2265 1200px is fine for hackathon).
