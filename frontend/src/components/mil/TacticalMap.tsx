"use client";

import { useRef, useEffect } from "react";
import type { Replay, ReplayTick } from "@/lib/api";

const THEATER_W = 1667;
const THEATER_H = 1300;

type Aircraft = {
  id: string;
  type: string;
  side: string;
  position: [number, number];
  state: string;
  fuel: number;
  ammo: number;
  damage_level?: string;
};

type MapLocation = {
  id: string;
  name: string;
  side: string;
  position: [number, number];
  archetype: string;
  is_destroyed?: boolean;
  is_launch_disabled?: boolean;
  is_capital?: boolean;
  casualties?: number;
  population?: number;
  health_fraction?: number;
  aircraft_count?: number;
  max_aircraft_capacity?: number;
};

type MapEvent = {
  type: string;
  position_km?: [number, number];
  target_id?: string;
  casualties?: number;
  location_id?: string;
};

const AIRBORNE_STATES = new Set(["airborne", "damaged", "engaged"]);

function lerp(a: number, b: number, t: number) {
  return a + (b - a) * t;
}

function healthColor(h: number): string {
  // green → yellow → red as health decreases
  if (h > 0.66) return "#4ade80";
  if (h > 0.33) return "#fbbf24";
  return "#ef4444";
}

/**
 * TacticalMap renders the battlefield. It uses an internal requestAnimationFrame
 * loop that reads `tickFloat` from a ref instead of React state to keep the
 * canvas at 60fps without triggering React re-renders on every frame.
 *
 * `currentTickFloat` (state) is reserved for the parent — the parent passes in
 * a `tickFloatRef` that it updates imperatively.
 */
export function TacticalMap({
  replay,
  tickFloatRef,
}: {
  replay: Replay | null;
  tickFloatRef: React.MutableRefObject<number>;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const sizeRef = useRef<{ w: number; h: number }>({ w: 800, h: 624 });
  const rafRef = useRef<number | null>(null);
  // Cached static background (grid + landmasses + "BOREAL PASSAGE" label).
  const bgRef = useRef<HTMLCanvasElement | null>(null);
  const bgSizeRef = useRef<{ w: number; h: number }>({ w: 0, h: 0 });

  // Resize handling: observe container once, write the current dims into a ref.
  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const applySize = () => {
      const rect = container.getBoundingClientRect();
      const w = Math.max(200, Math.floor(rect.width));
      const h = Math.floor((w / THEATER_W) * THEATER_H);
      if (sizeRef.current.w !== w || sizeRef.current.h !== h) {
        sizeRef.current = { w, h };
        canvas.width = w;
        canvas.height = h;
      }
    };

    applySize();
    const ro = new ResizeObserver(applySize);
    ro.observe(container);
    return () => ro.disconnect();
  }, []);

  // Main render loop — started once per replay, reads tickFloatRef each frame.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const render = () => {
      const { w, h } = sizeRef.current;
      drawFrame(ctx, w, h, replay, tickFloatRef.current, bgRef, bgSizeRef);
      rafRef.current = requestAnimationFrame(render);
    };
    rafRef.current = requestAnimationFrame(render);
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    };
  }, [replay, tickFloatRef]);

  return (
    <div ref={containerRef} className="relative">
      <canvas
        ref={canvasRef}
        className="block w-full"
        style={{ aspectRatio: `${THEATER_W}/${THEATER_H}` }}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function drawFrame(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  replay: Replay | null,
  tickFloat: number,
  bgRef: React.MutableRefObject<HTMLCanvasElement | null>,
  bgSizeRef: React.MutableRefObject<{ w: number; h: number }>,
) {
  if (w === 0 || h === 0) return;

  // Static background is expensive (grid + landmasses + labels) — cache it.
  if (!bgRef.current || bgSizeRef.current.w !== w || bgSizeRef.current.h !== h) {
    const bg = document.createElement("canvas");
    bg.width = w;
    bg.height = h;
    const bctx = bg.getContext("2d");
    if (bctx) drawBackground(bctx, w, h);
    bgRef.current = bg;
    bgSizeRef.current = { w, h };
  }
  ctx.drawImage(bgRef.current, 0, 0);

  if (!replay) {
    ctx.fillStyle = "rgba(74, 222, 128, 0.3)";
    ctx.font = "10px monospace";
    ctx.textAlign = "center";
    ctx.fillText("[ NO REPLAY ]", w / 2, h / 2 + 50);
    return;
  }

  const maxTick = replay.ticks.length - 1;
  const clamped = Math.max(0, Math.min(maxTick, tickFloat));
  const intTick = Math.floor(clamped);
  const subTick = clamped - intTick;
  const tickA: ReplayTick = replay.ticks[intTick];
  const tickB: ReplayTick | undefined = replay.ticks[Math.min(maxTick, intTick + 1)];

  drawLocations(
    ctx,
    w,
    h,
    tickA.locations as unknown as MapLocation[],
    tickA.events as unknown as MapEvent[],
  );

  drawAircraft(
    ctx,
    w,
    h,
    tickA.aircraft as unknown as Aircraft[],
    tickB ? (tickB.aircraft as unknown as Aircraft[]) : null,
    subTick,
  );

  drawEvents(ctx, w, h, tickA.events as unknown as MapEvent[]);

  drawHud(ctx, w, intTick, tickA.aircraft as unknown as Aircraft[]);
}

function drawBackground(ctx: CanvasRenderingContext2D, w: number, h: number) {
  ctx.fillStyle = "#05100a";
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = "rgba(74, 222, 128, 0.04)";
  ctx.lineWidth = 0.5;
  for (let x = 0; x < w; x += 40) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }
  for (let y = 0; y < h; y += 40) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  const sy = (y: number) => (y / THEATER_H) * h;

  ctx.fillStyle = "rgba(34, 80, 50, 0.25)";
  ctx.strokeStyle = "rgba(74, 222, 128, 0.3)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(w, 0);
  ctx.lineTo(w, sy(300));
  ctx.quadraticCurveTo(w * 0.5, sy(380), 0, sy(350));
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = "rgba(60, 40, 25, 0.25)";
  ctx.strokeStyle = "rgba(200, 130, 70, 0.3)";
  ctx.beginPath();
  ctx.moveTo(0, h);
  ctx.lineTo(w, h);
  ctx.lineTo(w, sy(1050));
  ctx.quadraticCurveTo(w * 0.5, sy(1010), 0, sy(1060));
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = "rgba(74, 222, 128, 0.08)";
  ctx.font = "bold 16px monospace";
  ctx.textAlign = "center";
  ctx.fillText("BOREAL PASSAGE", w / 2, h * 0.56);
}

function drawLocations(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  locations: MapLocation[],
  events: MapEvent[],
) {
  const sx = (x: number) => (x / THEATER_W) * w;
  const sy = (y: number) => (y / THEATER_H) * h;

  // Pulse red tint on locations that were struck this tick.
  const struckIds = new Set<string>();
  for (const ev of events) {
    if (
      ev.type === "civilian_casualties" ||
      ev.type === "weapons_delivered" ||
      ev.type === "location_destroyed" ||
      ev.type === "launch_disabled" ||
      ev.type === "parked_aircraft_destroyed"
    ) {
      const id = (ev.target_id ?? ev.location_id) as string | undefined;
      if (id) struckIds.add(id);
    }
  }

  for (const loc of locations) {
    const [x, y] = loc.position;
    const lx = sx(x);
    const ly = sy(y);
    const isNorth = loc.side === "north";
    const color = isNorth ? "#4ade80" : "#fb923c";
    const archetype = loc.archetype;
    const health = loc.health_fraction ?? 1;

    if (archetype === "air_base" || archetype === "forward_base") {
      // Triangle (airbase)
      ctx.fillStyle = loc.is_destroyed ? "#4b1f1f" : color;
      ctx.beginPath();
      ctx.moveTo(lx, ly - 10);
      ctx.lineTo(lx - 9, ly + 7);
      ctx.lineTo(lx + 9, ly + 7);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = "#000";
      ctx.lineWidth = 1;
      ctx.stroke();

      // Launch disabled: red dashed ring
      if (loc.is_launch_disabled && !loc.is_destroyed) {
        ctx.strokeStyle = "#ef4444";
        ctx.setLineDash([3, 3]);
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(lx, ly, 14, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Destroyed: red X
      if (loc.is_destroyed) {
        ctx.strokeStyle = "#ef4444";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(lx - 8, ly - 8);
        ctx.lineTo(lx + 8, ly + 8);
        ctx.moveTo(lx + 8, ly - 8);
        ctx.lineTo(lx - 8, ly + 8);
        ctx.stroke();
      }
    } else {
      // City / capital (square)
      const isCapital = archetype === "capital";
      const size = isCapital ? 11 : 8;
      let fill: string = isCapital ? "#fbbf24" : "#b8e6c6";
      if (loc.is_destroyed) fill = "#4b1f1f";
      ctx.fillStyle = fill;
      ctx.strokeStyle = "#000";
      ctx.fillRect(lx - size / 2, ly - size / 2, size, size);
      ctx.strokeRect(lx - size / 2, ly - size / 2, size, size);

      if (isCapital) {
        ctx.strokeStyle = loc.is_destroyed ? "#ef4444" : fill;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(lx, ly, size + 4, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Destroyed city: red X
      if (loc.is_destroyed) {
        ctx.strokeStyle = "#ef4444";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(lx - 9, ly - 9);
        ctx.lineTo(lx + 9, ly + 9);
        ctx.moveTo(lx + 9, ly - 9);
        ctx.lineTo(lx - 9, ly + 9);
        ctx.stroke();
      }
    }

    // Struck-this-tick pulse
    if (struckIds.has(loc.id)) {
      ctx.strokeStyle = "rgba(239, 68, 68, 0.75)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(lx, ly, 18, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Health bar: only draw when damaged to avoid clutter.
    if (health < 0.999 && !loc.is_destroyed) {
      const barW = 26;
      const barH = 3;
      const bx = lx - barW / 2;
      const by = ly - 18;
      ctx.fillStyle = "rgba(0,0,0,0.6)";
      ctx.fillRect(bx - 1, by - 1, barW + 2, barH + 2);
      ctx.fillStyle = "rgba(255,255,255,0.15)";
      ctx.fillRect(bx, by, barW, barH);
      ctx.fillStyle = healthColor(health);
      ctx.fillRect(bx, by, barW * health, barH);
    }

    // Label
    ctx.fillStyle = "rgba(184, 230, 198, 0.65)";
    ctx.font = archetype === "capital" ? "bold 9px monospace" : "8px monospace";
    ctx.textAlign = "center";
    const label = loc.name.replace(" (Capital X)", "").replace(" (Capital Y)", "");
    ctx.fillText(label.toUpperCase(), lx, ly + 20);

    // Casualties readout under cities
    if ((loc.casualties ?? 0) > 0 && (archetype === "capital" || archetype === "major_city")) {
      ctx.fillStyle = "#ef4444";
      ctx.font = "bold 8px monospace";
      ctx.fillText(`☠ ${formatCount(loc.casualties ?? 0)}`, lx, ly + 30);
    }

    // Aircraft-on-ground readout on bases
    if (
      (archetype === "air_base" || archetype === "forward_base") &&
      (loc.max_aircraft_capacity ?? 0) > 0
    ) {
      ctx.fillStyle = "rgba(156, 163, 175, 0.75)";
      ctx.font = "8px monospace";
      ctx.fillText(
        `✈ ${loc.aircraft_count ?? 0}/${loc.max_aircraft_capacity ?? 0}`,
        lx,
        ly + 30,
      );
    }
  }
}

function drawAircraft(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  aircraftA: Aircraft[],
  aircraftB: Aircraft[] | null,
  subTick: number,
) {
  const sx = (x: number) => (x / THEATER_W) * w;
  const sy = (y: number) => (y / THEATER_H) * h;

  const byIdB = new Map<string, Aircraft>();
  if (aircraftB) for (const a of aircraftB) byIdB.set(a.id, a);

  for (const a of aircraftA) {
    const b = byIdB.get(a.id);
    const wasAirborne = AIRBORNE_STATES.has(a.state);
    const willBeAirborne = b ? AIRBORNE_STATES.has(b.state) : wasAirborne;
    const wasDestroyed = a.state === "destroyed";
    const willBeDestroyed = b && b.state === "destroyed";

    if (wasDestroyed && !willBeDestroyed) continue;
    if (!wasAirborne && !willBeAirborne) continue;

    const [ax, ay] = a.position;
    const [bx, by] = b ? b.position : a.position;
    const px = lerp(ax, bx, subTick);
    const py = lerp(ay, by, subTick);
    const cx = sx(px);
    const cy = sy(py);
    const color = a.side === "north" ? "#22d3ee" : "#fb923c";

    let alpha = 1.0;
    if (!wasAirborne && willBeAirborne) alpha = subTick;
    else if (wasAirborne && !willBeAirborne) {
      alpha = 1 - subTick;
      if (willBeDestroyed) {
        ctx.fillStyle = `rgba(251, 191, 36, ${subTick})`;
        ctx.beginPath();
        ctx.arc(sx(bx), sy(by), 8 * (0.5 + 0.5 * subTick), 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.globalAlpha = Math.max(0.15, alpha);

    // Heading indicator
    const dx = bx - ax;
    const dy = by - ay;
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (dist > 0.1) {
      const ndx = dx / dist;
      const ndy = dy / dist;
      ctx.strokeStyle = color;
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + ndx * 8, cy + ndy * 8);
      ctx.stroke();
    }

    // Dot
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(cx, cy, 3.5, 0, Math.PI * 2);
    ctx.fill();

    // Bomber ring
    if (a.type === "bomber") {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(cx, cy, 6, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Low fuel warning
    if (a.fuel < 0.3) {
      ctx.strokeStyle = "#ef4444";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(cx, cy, 8, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Damaged indicator
    if (a.damage_level && a.damage_level !== "none") {
      ctx.strokeStyle = "#fbbf24";
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.arc(cx, cy, 9, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  ctx.globalAlpha = 1.0;
}

function drawEvents(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  events: MapEvent[],
) {
  const sx = (x: number) => (x / THEATER_W) * w;
  const sy = (y: number) => (y / THEATER_H) * h;

  for (const ev of events) {
    if (ev.type === "engagement" && ev.position_km) {
      const bx = sx(ev.position_km[0]);
      const by = sy(ev.position_km[1]);
      ctx.strokeStyle = "#fbbf24";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(bx, by, 12, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
}

function drawHud(
  ctx: CanvasRenderingContext2D,
  w: number,
  intTick: number,
  aircraft: Aircraft[],
) {
  ctx.fillStyle = "rgba(74, 222, 128, 0.7)";
  ctx.font = "10px monospace";
  ctx.textAlign = "left";
  ctx.fillText(`T+${String(intTick).padStart(4, "0")}`, 8, 16);
  ctx.textAlign = "right";
  const airborneCount = aircraft.filter((a) => AIRBORNE_STATES.has(a.state)).length;
  ctx.fillText(`AIRBORNE: ${airborneCount}`, w - 8, 16);
}

function formatCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return `${n}`;
}
