"use client";

import { useRef, useEffect } from "react";
import {
  faJetFighterUp,
  faPlane,
  faPaperPlane,
} from "@fortawesome/free-solid-svg-icons";
import type { Replay, ReplayTick } from "@/lib/api";
import { IconLegend } from "./IconLegend";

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

// ===== Design #1 palette =====
const COL_BG = "#0f0f0f";
const COL_GRID = "rgba(67, 71, 79, 0.35)"; // border-variant
const COL_WATER = "rgba(27, 61, 109, 0.08)"; // NATO blue tint
const COL_LAND_N = "rgba(34, 42, 56, 0.55)";
const COL_COAST_N = "rgba(138, 169, 224, 0.45)";
const COL_LAND_S = "rgba(56, 42, 30, 0.55)";
const COL_COAST_S = "rgba(250, 189, 0, 0.35)";
const COL_LABEL = "rgba(229, 226, 225, 0.06)";

const COL_FRIENDLY = "#9cf0ff"; // tactical cyan
const COL_FRIENDLY_DIM = "#00daf3";
const COL_HOSTILE = "#ffb4ab"; // soft red
const COL_HOSTILE_DIM = "#ff8a80";
const COL_GOLD = "#fabd00";
const COL_RED_DEEP = "#93000a";
const COL_TEXT = "#e5e2e1";
const COL_TEXT_DIM = "#8d909a";

// ===== FontAwesome icon paths =====
// icon.icon = [width, height, ligatures, unicode, pathData]
function pathOf(icon: typeof faPlane): string {
  const raw = icon.icon[4];
  return Array.isArray(raw) ? raw[0] : (raw as string);
}
const ICON_JET = {
  w: faJetFighterUp.icon[0] as number,
  h: faJetFighterUp.icon[1] as number,
  path: pathOf(faJetFighterUp),
  // Nose points UP (-Y) in the icon's native coord space.
  baseAngle: -Math.PI / 2,
};
const ICON_PLANE = {
  w: faPlane.icon[0] as number,
  h: faPlane.icon[1] as number,
  path: pathOf(faPlane),
  // Nose points RIGHT (+X).
  baseAngle: 0,
};
const ICON_PAPER = {
  w: faPaperPlane.icon[0] as number,
  h: faPaperPlane.icon[1] as number,
  path: pathOf(faPaperPlane),
  // Paper plane travels up-right (~ -π/4 from +X).
  baseAngle: -Math.PI / 4,
};

// Path2D cache — one per path string, reused every frame.
const PATH_CACHE = new Map<string, Path2D>();
function getPath(d: string): Path2D {
  let p = PATH_CACHE.get(d);
  if (!p) {
    p = new Path2D(d);
    PATH_CACHE.set(d, p);
  }
  return p;
}

function lerp(a: number, b: number, t: number) {
  return a + (b - a) * t;
}

function healthColor(h: number): string {
  if (h > 0.66) return COL_FRIENDLY;
  if (h > 0.33) return COL_GOLD;
  return COL_HOSTILE;
}

/**
 * TacticalMap renders the battlefield. It uses an internal requestAnimationFrame
 * loop that reads `tickFloat` from a ref instead of React state to keep the
 * canvas at 60fps without triggering React re-renders on every frame.
 *
 * `fit` controls how the map sizes inside its parent:
 *   - "width"   : canvas matches parent width, height grows by aspect ratio.
 *                 Use when the parent's height is content-driven (Panels).
 *   - "contain" : canvas fits fully inside both parent dimensions (letterboxed
 *                 if needed). Use when the parent has a fixed height so the
 *                 map can't overflow vertically.
 */
export function TacticalMap({
  replay,
  tickFloatRef,
  fit = "width",
}: {
  replay: Replay | null;
  tickFloatRef: React.MutableRefObject<number>;
  fit?: "width" | "contain";
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const sizeRef = useRef<{ w: number; h: number }>({ w: 800, h: 624 });
  const rafRef = useRef<number | null>(null);
  const bgRef = useRef<HTMLCanvasElement | null>(null);
  const bgSizeRef = useRef<{ w: number; h: number }>({ w: 0, h: 0 });

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const applySize = () => {
      const rect = container.getBoundingClientRect();
      const ratio = THEATER_W / THEATER_H;
      let w = Math.max(200, Math.floor(rect.width));
      let h = Math.floor(w / ratio);

      if (fit === "contain") {
        const availH = Math.floor(rect.height);
        // Letterbox: if width-based height would overflow, scale to fit height.
        if (availH > 50 && availH < h) {
          h = availH;
          w = Math.floor(h * ratio);
        }
      }

      if (sizeRef.current.w !== w || sizeRef.current.h !== h) {
        sizeRef.current = { w, h };
        canvas.width = w;
        canvas.height = h;
        if (fit === "contain") {
          // Imperative pixel sizing — outer div fills parent, canvas is
          // centered inside with explicit dimensions.
          canvas.style.width = `${w}px`;
          canvas.style.height = `${h}px`;
        }
      }
    };

    applySize();
    const ro = new ResizeObserver(applySize);
    ro.observe(container);
    return () => ro.disconnect();
  }, [fit]);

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

  if (fit === "contain") {
    return (
      <div
        ref={containerRef}
        className="relative w-full h-full flex items-center justify-center overflow-hidden"
        style={{ background: COL_BG }}
      >
        <canvas ref={canvasRef} className="block" />
        <IconLegend />
      </div>
    );
  }

  return (
    <div ref={containerRef} className="relative" style={{ background: COL_BG }}>
      <canvas
        ref={canvasRef}
        className="block w-full"
        style={{ aspectRatio: `${THEATER_W}/${THEATER_H}` }}
      />
      <IconLegend />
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
    ctx.fillStyle = COL_TEXT_DIM;
    ctx.font = "11px 'JetBrains Mono', monospace";
    ctx.textAlign = "center";
    ctx.fillText("[ NO REPLAY ]", w / 2, h / 2);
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

  drawHud(
    ctx, w, intTick,
    tickA.aircraft as unknown as Aircraft[],
    tickA.locations as unknown as MapLocation[],
  );
}

function drawBackground(ctx: CanvasRenderingContext2D, w: number, h: number) {
  // Base — matte charcoal
  ctx.fillStyle = COL_BG;
  ctx.fillRect(0, 0, w, h);

  // Subtle blue-tinted water wash across the strait band
  const grad = ctx.createLinearGradient(0, h * 0.3, 0, h * 0.7);
  grad.addColorStop(0, "rgba(27, 61, 109, 0.0)");
  grad.addColorStop(0.5, COL_WATER);
  grad.addColorStop(1, "rgba(27, 61, 109, 0.0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Tactical grid — 100px squares in surface-3 gray
  ctx.strokeStyle = COL_GRID;
  ctx.lineWidth = 0.5;
  for (let x = 0; x < w; x += Math.max(40, w / 20)) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }
  for (let y = 0; y < h; y += Math.max(40, w / 20)) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  const sy = (y: number) => (y / THEATER_H) * h;

  // Northern landmass — slate with faint blue coast (friendly)
  ctx.fillStyle = COL_LAND_N;
  ctx.strokeStyle = COL_COAST_N;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(w, 0);
  ctx.lineTo(w, sy(300));
  ctx.quadraticCurveTo(w * 0.5, sy(380), 0, sy(350));
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Southern landmass — slate with warm gold coast (hostile)
  ctx.fillStyle = COL_LAND_S;
  ctx.strokeStyle = COL_COAST_S;
  ctx.beginPath();
  ctx.moveTo(0, h);
  ctx.lineTo(w, h);
  ctx.lineTo(w, sy(1050));
  ctx.quadraticCurveTo(w * 0.5, sy(1010), 0, sy(1060));
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Theater label — matte, low-contrast, Space Grotesk vibe
  ctx.fillStyle = COL_LABEL;
  ctx.font = "bold 18px 'Space Grotesk', sans-serif";
  ctx.textAlign = "center";
  ctx.fillText("BOREAL  PASSAGE", w / 2, h * 0.56);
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
    const friendlyColor = isNorth ? COL_FRIENDLY : COL_HOSTILE;
    const archetype = loc.archetype;
    const health = loc.health_fraction ?? 1;

    if (archetype === "air_base" || archetype === "forward_base") {
      drawAirbaseSymbol(ctx, lx, ly, friendlyColor, !!loc.is_destroyed);

      if (loc.is_launch_disabled && !loc.is_destroyed) {
        ctx.strokeStyle = COL_HOSTILE;
        ctx.setLineDash([3, 3]);
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(lx, ly, 16, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      if (loc.is_destroyed) {
        ctx.strokeStyle = COL_HOSTILE;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(lx - 9, ly - 9);
        ctx.lineTo(lx + 9, ly + 9);
        ctx.moveTo(lx + 9, ly - 9);
        ctx.lineTo(lx - 9, ly + 9);
        ctx.stroke();
      }
    } else {
      // City / capital — heavy square frame
      const isCapital = archetype === "capital";
      const size = isCapital ? 13 : 9;
      const fill = loc.is_destroyed
        ? "#2a0a0a"
        : isCapital
          ? COL_GOLD
          : friendlyColor;
      ctx.fillStyle = fill;
      ctx.fillRect(lx - size / 2, ly - size / 2, size, size);
      ctx.strokeStyle = "#000";
      ctx.lineWidth = 1;
      ctx.strokeRect(lx - size / 2, ly - size / 2, size, size);

      if (isCapital) {
        ctx.strokeStyle = loc.is_destroyed ? COL_HOSTILE : COL_GOLD;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(lx, ly, size + 5, 0, Math.PI * 2);
        ctx.stroke();
      }

      if (loc.is_destroyed) {
        ctx.strokeStyle = COL_HOSTILE;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(lx - 10, ly - 10);
        ctx.lineTo(lx + 10, ly + 10);
        ctx.moveTo(lx + 10, ly - 10);
        ctx.lineTo(lx - 10, ly + 10);
        ctx.stroke();
      }
    }

    if (struckIds.has(loc.id)) {
      ctx.strokeStyle = COL_HOSTILE;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(lx, ly, 20, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Health bar
    if (health < 0.999 && !loc.is_destroyed) {
      const barW = 28;
      const barH = 3;
      const bx = lx - barW / 2;
      const by = ly - 20;
      ctx.fillStyle = "rgba(0,0,0,0.7)";
      ctx.fillRect(bx - 1, by - 1, barW + 2, barH + 2);
      ctx.fillStyle = "rgba(255,255,255,0.12)";
      ctx.fillRect(bx, by, barW, barH);
      ctx.fillStyle = healthColor(health);
      ctx.fillRect(bx, by, barW * health, barH);
    }

    // Label
    ctx.fillStyle = "rgba(229, 226, 225, 0.7)";
    ctx.font =
      archetype === "capital"
        ? "bold 9px 'Inter', sans-serif"
        : "9px 'Inter', sans-serif";
    ctx.textAlign = "center";
    const label = loc.name.replace(" (Capital X)", "").replace(" (Capital Y)", "");
    ctx.fillText(label.toUpperCase(), lx, ly + 22);

    if ((loc.casualties ?? 0) > 0 && (archetype === "capital" || archetype === "major_city")) {
      ctx.fillStyle = COL_HOSTILE;
      ctx.font = "bold 9px 'JetBrains Mono', monospace";
      ctx.fillText(`☠ ${formatCount(loc.casualties ?? 0)}`, lx, ly + 32);
    }

    if (
      (archetype === "air_base" || archetype === "forward_base") &&
      (loc.max_aircraft_capacity ?? 0) > 0
    ) {
      ctx.fillStyle = COL_TEXT_DIM;
      ctx.font = "9px 'JetBrains Mono', monospace";
      ctx.fillText(
        `✈ ${loc.aircraft_count ?? 0}/${loc.max_aircraft_capacity ?? 0}`,
        lx,
        ly + 32,
      );
    }
  }
}

// Airbase symbol: pentagonal shield (MIL-flavor) with inset bar for the runway.
function drawAirbaseSymbol(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  color: string,
  destroyed: boolean,
) {
  const r = 11;
  ctx.fillStyle = destroyed ? "#2a0a0a" : color;
  ctx.strokeStyle = "#000";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cx, cy - r);
  ctx.lineTo(cx + r * 0.95, cy - r * 0.3);
  ctx.lineTo(cx + r * 0.6, cy + r * 0.9);
  ctx.lineTo(cx - r * 0.6, cy + r * 0.9);
  ctx.lineTo(cx - r * 0.95, cy - r * 0.3);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  if (!destroyed) {
    // Runway slit (MIL-STD-like)
    ctx.fillStyle = "#0a0a0a";
    ctx.fillRect(cx - 5, cy - 1, 10, 2);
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
    const color = a.side === "north" ? COL_FRIENDLY : COL_HOSTILE;
    const dimColor = a.side === "north" ? COL_FRIENDLY_DIM : COL_HOSTILE_DIM;

    let alpha = 1.0;
    if (!wasAirborne && willBeAirborne) alpha = subTick;
    else if (wasAirborne && !willBeAirborne) {
      alpha = 1 - subTick;
      if (willBeDestroyed) {
        // Gold destruction flash
        ctx.fillStyle = `rgba(250, 189, 0, ${subTick})`;
        ctx.beginPath();
        ctx.arc(sx(bx), sy(by), 10 * (0.5 + 0.5 * subTick), 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.globalAlpha = Math.max(0.2, alpha);

    // Heading angle (screen-space)
    const dx = bx - ax;
    const dy = by - ay;
    const dist = Math.sqrt(dx * dx + dy * dy);
    // When stationary, default heading by side so orientation looks sensible.
    const heading =
      dist > 0.1
        ? Math.atan2(dy, dx)
        : a.side === "north"
          ? Math.PI / 2    // north side → nose south (attacking down)
          : -Math.PI / 2;  // south side → nose north

    // Pick icon per type
    //   combat_plane → fighter jet (nose-up, base 90°)
    //   bomber       → paper plane (up-right, base 45°)
    //   uav          → plane (nose-right, base 0°)
    //   drone_swarm  → V-cluster of 3 small planes (same silhouette as UAV)
    let icon = ICON_JET;
    let size = 15;
    if (a.type === "bomber") {
      icon = ICON_PAPER;
      size = 16;
    } else if (a.type === "uav") {
      icon = ICON_PLANE;
      size = 14;
    } else if (a.type === "drone_swarm") {
      drawDroneSwarm(ctx, cx, cy, heading, color, dimColor);
      drawStatusRings(ctx, a, cx, cy, 10, color);
      ctx.globalAlpha = 1;
      continue;
    } else if (a.type === "combat_plane") {
      icon = ICON_JET;
      size = 15;
    }

    drawIconRotated(
      ctx,
      icon.path,
      icon.w,
      icon.h,
      cx,
      cy,
      size,
      heading - icon.baseAngle,
      color,
      dimColor,
    );

    drawStatusRings(ctx, a, cx, cy, size * 0.8, color);
  }

  ctx.globalAlpha = 1.0;
}

function drawIconRotated(
  ctx: CanvasRenderingContext2D,
  pathStr: string,
  iconW: number,
  iconH: number,
  cx: number,
  cy: number,
  targetSize: number,
  rotation: number,
  fill: string,
  stroke: string,
) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rotation);
  const scale = targetSize / Math.max(iconW, iconH);
  ctx.scale(scale, scale);
  ctx.translate(-iconW / 2, -iconH / 2);
  const p = getPath(pathStr);
  ctx.fillStyle = fill;
  ctx.fill(p);
  ctx.lineWidth = 8;
  ctx.strokeStyle = "#000";
  ctx.stroke(p);
  ctx.lineWidth = 3;
  ctx.strokeStyle = stroke;
  ctx.stroke(p);
  ctx.restore();
}

function drawDroneSwarm(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  heading: number,
  color: string,
  dimColor: string,
) {
  // 3 small planes in a V-formation along the heading vector.
  const forward = { x: Math.cos(heading), y: Math.sin(heading) };
  const side = { x: -forward.y, y: forward.x };
  const lead = 4;    // lead aircraft forward offset
  const trail = 4;   // trailing pair backward offset
  const spread = 7;  // lateral spread for the trailing pair
  const positions = [
    { x: cx + forward.x * lead, y: cy + forward.y * lead },
    { x: cx - forward.x * trail + side.x * spread, y: cy - forward.y * trail + side.y * spread },
    { x: cx - forward.x * trail - side.x * spread, y: cy - forward.y * trail - side.y * spread },
  ];
  const rotation = heading - ICON_PLANE.baseAngle;
  for (const p of positions) {
    drawIconRotated(
      ctx,
      ICON_PLANE.path,
      ICON_PLANE.w,
      ICON_PLANE.h,
      p.x,
      p.y,
      9,
      rotation,
      color,
      dimColor,
    );
  }
}

function drawStatusRings(
  ctx: CanvasRenderingContext2D,
  a: Aircraft,
  cx: number,
  cy: number,
  r: number,
  _friendlyColor: string,
) {
  if (a.fuel < 0.3) {
    ctx.strokeStyle = COL_GOLD;
    ctx.setLineDash([2, 2]);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, r + 3, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  if (a.damage_level && a.damage_level !== "none") {
    ctx.strokeStyle = COL_HOSTILE;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, r + 5, 0, Math.PI * 2);
    ctx.stroke();
  }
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
      // Engagement marker — gold crosshair + ring
      ctx.strokeStyle = COL_GOLD;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(bx, by, 14, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(bx - 18, by);
      ctx.lineTo(bx - 10, by);
      ctx.moveTo(bx + 10, by);
      ctx.lineTo(bx + 18, by);
      ctx.moveTo(bx, by - 18);
      ctx.lineTo(bx, by - 10);
      ctx.moveTo(bx, by + 10);
      ctx.lineTo(bx, by + 18);
      ctx.stroke();
    }
  }
}

const PARKED_RANGE_KM = 10;

function isTrulyAirborne(a: Aircraft, bases: MapLocation[]): boolean {
  if (!AIRBORNE_STATES.has(a.state)) return false;
  // Treat anything within PARKED_RANGE_KM of a base as parked, regardless
  // of the backend's state enum. Guards against ghost "damaged"/"engaged"
  // aircraft that never got their state reset after landing.
  const [ax, ay] = a.position;
  for (const b of bases) {
    const [bx, by] = b.position;
    const dx = ax - bx;
    const dy = ay - by;
    if (dx * dx + dy * dy <= PARKED_RANGE_KM * PARKED_RANGE_KM) return false;
  }
  return true;
}

function drawHud(
  ctx: CanvasRenderingContext2D,
  w: number,
  intTick: number,
  aircraft: Aircraft[],
  locations: MapLocation[],
) {
  const bases = locations.filter(
    (l) => l.archetype === "air_base" || l.archetype === "forward_base",
  );
  let friendlyAirborne = 0;
  let hostileAirborne = 0;
  for (const a of aircraft) {
    if (!isTrulyAirborne(a, bases)) continue;
    if (a.side === "north") friendlyAirborne += 1;
    else hostileAirborne += 1;
  }

  ctx.font = "11px 'JetBrains Mono', monospace";
  ctx.fillStyle = COL_FRIENDLY;
  ctx.textAlign = "left";
  ctx.fillText(`T+${String(intTick).padStart(4, "0")}`, 10, 18);
  ctx.textAlign = "right";
  ctx.fillStyle = COL_FRIENDLY;
  ctx.fillText(`FRIENDLY ${friendlyAirborne}`, w - 90, 18);
  ctx.fillStyle = COL_HOSTILE;
  ctx.fillText(`HOSTILE ${hostileAirborne}`, w - 10, 18);
}

function formatCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return `${n}`;
}
