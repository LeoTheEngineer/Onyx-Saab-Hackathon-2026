"use client";

import { useRef, useState } from "react";

type Point = { x: number; y: number | null };
export type LineChartSeries = { id: string; label: string; color: string; points: Point[] };

export function LineChart({
  series,
  xLabels,
  yMax = 1,
  height = 300,
  yFormat,
}: {
  series: LineChartSeries[];
  xLabels: string[];
  yMax?: number;
  height?: number;
  yFormat?: (v: number) => string;
}) {
  const width = 720;
  const padL = 56;
  const padR = 16;
  const padT = 16;
  const padB = 32;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;

  const n = xLabels.length;
  const xAt = (i: number) =>
    n <= 1 ? padL + innerW / 2 : padL + (i / (n - 1)) * innerW;
  const yAt = (v: number) =>
    padT + innerH - (Math.max(0, Math.min(yMax, v)) / yMax) * innerH;

  const fmt = yFormat ?? ((v) => `${Math.round(v * 100)}%`);

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * yMax);

  const svgRef = useRef<SVGSVGElement | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  // Convert mouse X (in CSS pixels, relative to the SVG) into a viewBox X
  // position, then find the nearest data-column index. This has to account
  // for the fact that the SVG is sized by its container (width="100%").
  const onMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!svgRef.current || n === 0) return;
    const rect = svgRef.current.getBoundingClientRect();
    const scale = width / rect.width;
    const cursorX = (e.clientX - rect.left) * scale;
    // Find closest index
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < n; i++) {
      const d = Math.abs(xAt(i) - cursorX);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    setHoverIdx(best);
  };

  const onMouseLeave = () => setHoverIdx(null);

  const tooltipLines =
    hoverIdx !== null
      ? series
          .map((s) => ({
            label: s.label,
            color: s.color,
            y: s.points[hoverIdx]?.y ?? null,
          }))
          .filter((t) => t.y !== null)
      : [];

  const tooltipX = hoverIdx !== null ? xAt(hoverIdx) : 0;

  return (
    <div className="relative">
      <svg
        ref={svgRef}
        width="100%"
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="progression chart"
        onMouseMove={onMouseMove}
        onMouseLeave={onMouseLeave}
      >
        {/* Y grid */}
        {yTicks.map((t, i) => {
          const y = yAt(t);
          return (
            <g key={i}>
              <line
                x1={padL}
                x2={width - padR}
                y1={y}
                y2={y}
                stroke="var(--surface-2)"
                strokeWidth={1}
              />
              <text
                x={padL - 8}
                y={y + 4}
                fontSize={10}
                textAnchor="end"
                fill="var(--text-dim)"
              >
                {fmt(t)}
              </text>
            </g>
          );
        })}

        {/* X labels */}
        {xLabels.map((lbl, i) => (
          <text
            key={i}
            x={xAt(i)}
            y={height - 8}
            fontSize={10}
            textAnchor="middle"
            fill="var(--text-dim)"
          >
            {lbl}
          </text>
        ))}

        {/* Hover guide line */}
        {hoverIdx !== null && (
          <line
            x1={tooltipX}
            x2={tooltipX}
            y1={padT}
            y2={padT + innerH}
            stroke="var(--accent)"
            strokeWidth={1}
            strokeDasharray="3 3"
            opacity={0.5}
          />
        )}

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
                <path
                  key={i}
                  d={d}
                  fill="none"
                  stroke={s.color}
                  strokeWidth={1.5}
                />
              ))}
              {s.points.map((p, i) =>
                p.y === null ? null : (
                  <circle
                    key={i}
                    cx={xAt(i)}
                    cy={yAt(p.y)}
                    r={hoverIdx === i ? 5 : 3}
                    fill={s.color}
                    stroke="var(--surface-0)"
                    strokeWidth={1}
                  />
                ),
              )}
            </g>
          );
        })}
      </svg>

      {/* Tooltip */}
      {hoverIdx !== null && tooltipLines.length > 0 && (
        <div
          className="absolute pointer-events-none mil-panel px-2 py-1 text-[10px]"
          style={{
            // Position by the % of viewBox width. We know the chart uses 100% width.
            left: `calc(${(tooltipX / width) * 100}% + 10px)`,
            top: padT + 8,
            minWidth: 160,
            background: "var(--surface-0)",
            border: "1px solid var(--border-mil)",
          }}
        >
          <div className="mil-value-accent mb-1">{xLabels[hoverIdx]}</div>
          {tooltipLines.map((t) => (
            <div key={t.label} className="flex items-center gap-1 leading-tight">
              <span
                className="inline-block w-2 h-2"
                style={{ background: t.color }}
              />
              <span className="flex-1 text-dim">{t.label}</span>
              <span className="font-mono">{fmt(t.y as number)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
