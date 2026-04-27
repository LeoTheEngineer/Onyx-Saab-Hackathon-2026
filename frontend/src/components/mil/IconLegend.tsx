"use client";

/**
 * IconLegend — explains every glyph, ring, and color used on the TacticalMap.
 *
 * Three exports:
 *  - <IconLegend/>        : in-map overlay button + dropdown (anchored to
 *                           top-right of the parent TacticalMap).
 *  - <MapLegendModal/>    : centered modal popup of the same content. Use
 *                           when you want a discoverable button somewhere
 *                           OFF the map (e.g. in a side rail).
 *  - <MapLegendButton/>   : self-contained pill button that opens the modal.
 *
 * Adding a new icon = adding one row to ROWS.
 */

import { useEffect, useState } from "react";

const ROWS: Array<{ glyph: React.ReactNode; label: string; meaning: string }> = [
  // ===== Sides / colors =====
  {
    glyph: <Swatch fill="#9cf0ff" />,
    label: "FRIENDLY",
    meaning: "Cyan = Country X (north / defender) — your forces.",
  },
  {
    glyph: <Swatch fill="#ffb4ab" />,
    label: "HOSTILE",
    meaning: "Red = Country Y (south / attacker).",
  },
  {
    glyph: <Swatch fill="#fabd00" />,
    label: "AI / EVENT",
    meaning: "Gold marks AI-driven highlights and active engagements.",
  },

  // ===== Ground assets =====
  {
    glyph: <Capital />,
    label: "CAPITAL",
    meaning: "Capital city — losing this ends the match (LOSS).",
  },
  {
    glyph: <City />,
    label: "MAJOR CITY",
    meaning: "Population centre — civilian casualties hurt fitness.",
  },
  {
    glyph: <Airbase />,
    label: "AIR BASE / HQ",
    meaning:
      "Pentagonal shield = airfield. Aircraft live, refuel, rearm, and repair here.",
  },
  {
    glyph: <Airbase destroyed />,
    label: "BASE DESTROYED",
    meaning: "Dark fill, no runway slit — base inoperable, parked aircraft lost.",
  },

  // ===== Aircraft icons =====
  {
    glyph: <Glyph icon="combat" />,
    label: "COMBAT PLANE",
    meaning: "Fighter jet silhouette. Air-to-air dominant; escorts and intercepts.",
  },
  {
    glyph: <Glyph icon="bomber" />,
    label: "BOMBER",
    meaning: "Paper-plane silhouette. Heavy weapons; primary striker.",
  },
  {
    glyph: <Glyph icon="uav" />,
    label: "UAV",
    meaning: "Slim arrow. Cheap missile carrier; attrition tool.",
  },
  {
    glyph: <Glyph icon="swarm" />,
    label: "DRONE SWARM",
    meaning: "Three-arrow V-formation. Kamikaze; saturates point defence.",
  },

  // ===== Status rings =====
  {
    glyph: <Ring color="#fabd00" dashed />,
    label: "BINGO FUEL",
    meaning: "Gold dashed ring = fuel below 30 %, RTB imminent.",
  },
  {
    glyph: <Ring color="#ffb4ab" />,
    label: "DAMAGED",
    meaning: "Solid red ring = aircraft took combat damage; speed reduced.",
  },
  {
    glyph: <Engagement />,
    label: "ENGAGEMENT",
    meaning: "Gold crosshair = missile exchange happening this tick.",
  },
];

export function IconLegend() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="absolute top-2 right-2 z-10 px-2 py-1 text-[11px] font-mono tracking-wider"
        style={{
          background: "rgba(15,15,15,0.85)",
          border: "1px solid var(--cyan)",
          color: "var(--cyan)",
        }}
        aria-label="toggle map legend"
      >
        {open ? "× CLOSE" : "? LEGEND"}
      </button>
      {open && (
        <div
          className="absolute top-10 right-2 z-10 max-h-[78%] overflow-y-auto"
          style={{
            background: "rgba(15,15,15,0.95)",
            border: "1px solid var(--cyan)",
            width: 320,
          }}
        >
          <div
            className="px-3 py-2 text-[11px] font-bold tracking-[0.16em] uppercase"
            style={{
              borderBottom: "1px solid var(--mil)",
              color: "var(--cyan)",
            }}
          >
            Map Legend
          </div>
          <ul className="text-[11px] leading-snug">
            {ROWS.map((row, i) => (
              <li
                key={i}
                className="flex items-start gap-3 px-3 py-2"
                style={{
                  borderBottom: "1px solid #1c1b1b",
                  background: i % 2 ? "transparent" : "rgba(28,27,27,0.4)",
                }}
              >
                <div
                  className="flex-shrink-0 flex items-center justify-center"
                  style={{ width: 28, height: 28 }}
                >
                  {row.glyph}
                </div>
                <div className="flex-1">
                  <div
                    className="text-[10px] font-bold tracking-[0.14em] uppercase"
                    style={{ color: "#e5e2e1" }}
                  >
                    {row.label}
                  </div>
                  <div className="text-[10px] mt-0.5" style={{ color: "#c4c6d0" }}>
                    {row.meaning}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

// =====================================================================
// MapLegendModal — centered popup, same rows as the in-map overlay.
// Use this when the calling surface isn't a TacticalMap (side rails,
// config bars, etc.) so users still have a discoverable explainer.
// =====================================================================

export function MapLegendModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  // Close on Escape — common modal affordance.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <>
      {/* Scrim — click outside to close */}
      <div
        onClick={onClose}
        style={{
          position: "fixed",
          inset: 0,
          background: "rgba(0,0,0,0.6)",
          zIndex: 70,
        }}
      />
      <div
        style={{
          position: "fixed",
          top: "50%",
          left: "50%",
          transform: "translate(-50%, -50%)",
          width: 440,
          maxWidth: "92vw",
          maxHeight: "82vh",
          background: "#131313",
          border: "1px solid var(--cyan)",
          zIndex: 80,
          display: "flex",
          flexDirection: "column",
        }}
      >
        <div
          className="px-4 h-12 flex items-center justify-between flex-shrink-0"
          style={{
            borderBottom: "1px solid var(--mil)",
            background: "#161616",
          }}
        >
          <span
            className="font-bold tracking-[0.18em] uppercase text-[12px]"
            style={{ color: "var(--cyan)" }}
          >
            ⓘ MAP SYMBOLS
          </span>
          <button
            onClick={onClose}
            className="px-2 py-1 text-[12px] font-mono"
            style={{ color: "var(--text-dim)", border: "1px solid var(--mil)" }}
          >
            CLOSE ✕
          </button>
        </div>
        <ul className="flex-1 overflow-y-auto text-[11px] leading-snug">
          {ROWS.map((row, i) => (
            <li
              key={i}
              className="flex items-start gap-3 px-4 py-2"
              style={{
                borderBottom: "1px solid #1c1b1b",
                background: i % 2 ? "transparent" : "rgba(28,27,27,0.4)",
              }}
            >
              <div
                className="flex-shrink-0 flex items-center justify-center"
                style={{ width: 32, height: 32 }}
              >
                {row.glyph}
              </div>
              <div className="flex-1">
                <div
                  className="text-[10px] font-bold tracking-[0.14em] uppercase"
                  style={{ color: "#e5e2e1" }}
                >
                  {row.label}
                </div>
                <div
                  className="text-[10px] mt-0.5 leading-relaxed"
                  style={{ color: "#c4c6d0" }}
                >
                  {row.meaning}
                </div>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}

// =====================================================================
// MapLegendButton — drop-in trigger. Renders a tactical "ⓘ" pill that
// opens the modal. Owns its own open state, so consumers don't have to.
// =====================================================================

export function MapLegendButton({
  label = "ⓘ INFO",
  className,
}: {
  label?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={
          className ??
          "px-2 py-1 text-[10px] font-mono tracking-wider"
        }
        style={
          className
            ? undefined
            : {
                background: "transparent",
                border: "1px solid var(--mil)",
                color: "var(--text-dim)",
              }
        }
        title="What do the map symbols mean?"
      >
        {label}
      </button>
      <MapLegendModal open={open} onClose={() => setOpen(false)} />
    </>
  );
}

// =====================================================================
// Inline mini-glyphs — same style as the actual map renderers, in SVG.
// =====================================================================

function Swatch({ fill }: { fill: string }) {
  return (
    <div
      style={{ width: 18, height: 18, background: fill, border: "1px solid #000" }}
    />
  );
}

function Ring({ color, dashed }: { color: string; dashed?: boolean }) {
  return (
    <svg width="22" height="22" viewBox="0 0 22 22">
      <circle
        cx="11"
        cy="11"
        r="8"
        fill="none"
        stroke={color}
        strokeWidth="1.4"
        strokeDasharray={dashed ? "2 2" : undefined}
      />
    </svg>
  );
}

function Engagement() {
  return (
    <svg width="22" height="22" viewBox="0 0 22 22">
      <circle cx="11" cy="11" r="7" fill="none" stroke="#fabd00" strokeWidth="1.4" />
      <line x1="0" y1="11" x2="3" y2="11" stroke="#fabd00" strokeWidth="1.4" />
      <line x1="19" y1="11" x2="22" y2="11" stroke="#fabd00" strokeWidth="1.4" />
      <line x1="11" y1="0" x2="11" y2="3" stroke="#fabd00" strokeWidth="1.4" />
      <line x1="11" y1="19" x2="11" y2="22" stroke="#fabd00" strokeWidth="1.4" />
    </svg>
  );
}

function Capital() {
  return (
    <svg width="22" height="22" viewBox="0 0 22 22">
      <circle cx="11" cy="11" r="7" fill="#9cf0ff" stroke="#000" />
      <path d="M11 5 L13 11 L11 17 L9 11 Z" fill="#0f0f0f" />
    </svg>
  );
}

function City() {
  return (
    <svg width="22" height="22" viewBox="0 0 22 22">
      <circle cx="11" cy="11" r="5.5" fill="#c4c6d0" stroke="#000" />
    </svg>
  );
}

function Airbase({ destroyed = false }: { destroyed?: boolean }) {
  const fill = destroyed ? "#2a0a0a" : "#9cf0ff";
  return (
    <svg width="22" height="22" viewBox="0 0 22 22">
      <polygon
        points="11,1 21,8 18,20 4,20 1,8"
        fill={fill}
        stroke="#000"
        strokeWidth="1"
      />
      {!destroyed && <rect x="6" y="10" width="10" height="2" fill="#0a0a0a" />}
    </svg>
  );
}

function Glyph({ icon }: { icon: "combat" | "bomber" | "uav" | "swarm" }) {
  const color = "#9cf0ff";
  if (icon === "combat") {
    return (
      <svg width="22" height="22" viewBox="0 0 22 22">
        <path
          d="M11 2 L13 11 L18 14 L13 14 L13 19 L11 17 L9 19 L9 14 L4 14 L9 11 Z"
          fill={color}
          stroke="#000"
          strokeWidth="0.5"
        />
      </svg>
    );
  }
  if (icon === "bomber") {
    return (
      <svg width="22" height="22" viewBox="0 0 22 22">
        <path
          d="M3 19 L19 3 L13 9 L17 13 L11 11 L9 17 L7 11 Z"
          fill={color}
          stroke="#000"
          strokeWidth="0.5"
        />
      </svg>
    );
  }
  if (icon === "uav") {
    return (
      <svg width="22" height="22" viewBox="0 0 22 22">
        <path
          d="M11 3 L13 16 L11 14 L9 16 Z"
          fill={color}
          stroke="#000"
          strokeWidth="0.5"
        />
      </svg>
    );
  }
  // swarm: 3 small triangles
  return (
    <svg width="22" height="22" viewBox="0 0 22 22">
      <path d="M11 2 L13 8 L9 8 Z" fill={color} />
      <path d="M5 14 L7 19 L3 19 Z" fill={color} />
      <path d="M17 14 L19 19 L15 19 Z" fill={color} />
    </svg>
  );
}
