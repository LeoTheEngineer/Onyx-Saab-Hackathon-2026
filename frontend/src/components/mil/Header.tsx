"use client";

/**
 * Phase 7 single-row header.
 *
 * Layout:  [BRAND] · · · · · · · [TABS] · · · · · · · [CLOCK] [⚙]
 *
 * - 4 top-level tabs only: Simulation, Compare, Data, Brain.
 *   (Settings moved behind the gear icon. Live Arena dropped from nav per Q2.
 *    Old routes like /evaluation, /training, /attacks, /knowledge stay alive
 *    but unlinked during the soft cutover.)
 * - The gear opens a `SettingsDrawer` modal — kept light so we never need
 *   to navigate away from the current task.
 * - Active state matches BOTH the exact path and any nested sub-tab path
 *   (e.g. `/simulation` and `/simulation?mode=train` both highlight the
 *   Simulation tab).
 */

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { useMounted } from "./useMounted";
import { SettingsDrawer } from "./SettingsDrawer";

const NAV: Array<{ href: string; label: string; matches: (p: string) => boolean }> = [
  {
    href: "/simulation",
    label: "SIMULATION",
    matches: (p) => p === "/simulation" || p.startsWith("/simulation/"),
  },
  {
    href: "/compare",
    label: "COMPARE",
    matches: (p) => p === "/compare" || p.startsWith("/compare/"),
  },
  {
    href: "/data",
    label: "DATA",
    matches: (p) => p === "/data" || p.startsWith("/data/"),
  },
  {
    href: "/brain",
    label: "BRAIN",
    matches: (p) => p === "/brain" || p.startsWith("/brain/"),
  },
  {
    href: "/battle",
    label: "BATTLE",
    matches: (p) => p === "/battle" || p.startsWith("/battle/"),
  },
];

function ClientOnlyClock() {
  const [now, setNow] = useState<Date>(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);
  return (
    <span
      className="font-mono text-[11px] tracking-[0.08em] tabular-nums"
      style={{ color: "var(--cyan)" }}
    >
      {now.toISOString().split(".")[0].replace("T", " ")}Z
    </span>
  );
}

export function Header() {
  const pathname = usePathname();
  const mounted = useMounted();
  const [settingsOpen, setSettingsOpen] = useState(false);

  return (
    <header
      className="bg-bg flex-shrink-0"
      style={{ borderBottom: "1px solid var(--mil)" }}
    >
      <div className="px-4 h-12 flex items-center gap-6">
        {/* BRAND ------------------------------------------------------- */}
        <Link
          href="/simulation"
          className="flex items-center gap-2 no-underline flex-shrink-0"
        >
          <span className="mil-dot mil-dot-active" />
          <span
            className="font-display text-[14px] font-bold tracking-[0.16em] uppercase"
            style={{
              fontFamily:
                "var(--font-space-grotesk), 'Space Grotesk', sans-serif",
              color: "#ffffff",
            }}
          >
            BOREAL PASSAGE
          </span>
        </Link>

        {/* TABS — centered ------------------------------------------- */}
        <nav className="flex-1 flex items-center justify-center gap-1">
          {NAV.map((item) => {
            const active = item.matches(pathname);
            return (
              <Link
                key={item.href}
                href={item.href}
                className="px-4 py-2 text-[12px] tracking-[0.18em] uppercase font-bold no-underline"
                style={{
                  color: active ? "var(--cyan)" : "var(--text-dim)",
                  borderBottom: active
                    ? "2px solid var(--cyan)"
                    : "2px solid transparent",
                  transition: "color 0.1s",
                }}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>

        {/* RIGHT UTILITIES ------------------------------------------- */}
        <div className="flex items-center gap-3 flex-shrink-0">
          {mounted ? <ClientOnlyClock /> : <span className="text-dim text-[11px]">—</span>}
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            aria-label="Open settings"
            className="px-2 py-1 text-[14px] leading-none"
            style={{
              border: "1px solid var(--mil)",
              color: "var(--text-dim)",
              background: "transparent",
            }}
          >
            ⚙
          </button>
        </div>
      </div>

      <SettingsDrawer
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
      />
    </header>
  );
}
