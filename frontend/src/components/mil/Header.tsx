"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { useMounted } from "./useMounted";

const NAV = [
  { href: "/", label: "OVERVIEW" },
  { href: "/training", label: "TRAIN" },
  { href: "/attacks", label: "ATTACKS" },
  { href: "/brains", label: "BRAINS" },
  { href: "/progression", label: "PROGRESSION" },
  { href: "/evaluation", label: "EVALUATE" },
  { href: "/knowledge", label: "KNOWLEDGE" },
  { href: "/settings", label: "SETTINGS" },
];

/** Client-only ticking clock. Rendered inside <ClientOnlyClock/> which is
 *  itself gated on useMounted() — so during SSR + first hydration pass this
 *  entire component does not exist in the DOM and cannot mismatch. */
function ClientOnlyClock() {
  const [now, setNow] = useState<Date>(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);
  return (
    <span className="text-accent mil-glow">
      {now.toISOString().split(".")[0].replace("T", " ")}Z
    </span>
  );
}

export function Header() {
  const pathname = usePathname();
  const mounted = useMounted();

  return (
    <header className="border-b border-mil-bright bg-surface-0">
      <div className="px-4 py-2 flex items-center justify-between border-b border-mil">
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-2">
            <span className="mil-dot mil-dot-active" />
            <span className="mil-heading text-sm">BOREAL PASSAGE</span>
            <span className="text-dim text-xs tracking-widest">// C2 CONSOLE</span>
          </div>
        </div>
        <div className="flex items-center gap-4 text-xs">
          <span className="text-dim">CLASSIFIED // HACKATHON-USE</span>
          {/* Render nothing on SSR + first client render; swap in after mount.
              This guarantees zero mismatches even across stale bundles. */}
          {mounted ? <ClientOnlyClock /> : <span className="text-accent mil-glow">—</span>}
        </div>
      </div>
      <nav className="mil-nav px-4">
        {NAV.map((item) => (
          <Link
            key={item.href}
            href={item.href}
            data-state={pathname === item.href ? "active" : "inactive"}
            className="mil-nav-item no-underline"
          >
            {item.label}
          </Link>
        ))}
      </nav>
    </header>
  );
}
