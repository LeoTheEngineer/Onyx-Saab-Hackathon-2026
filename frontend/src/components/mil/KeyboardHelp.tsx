"use client";

import { useState } from "react";
import { useHotkeys } from "./useHotkeys";

/**
 * Global "?" overlay listing available keyboard shortcuts. Mounted once in
 * the layout (or individual pages) — press Shift+/ (= ?) to toggle.
 */
export function KeyboardHelp() {
  const [open, setOpen] = useState(false);

  useHotkeys(
    [
      ["?", (e) => { e.preventDefault(); setOpen((v) => !v); }],
      ["shift+?", (e) => { e.preventDefault(); setOpen((v) => !v); }],
      ["escape", () => setOpen(false)],
    ],
    { allowInEditable: false },
  );

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/70"
      onClick={() => setOpen(false)}
    >
      <div
        className="mil-panel p-5 max-w-md w-full"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mil-heading text-sm mb-3">KEYBOARD SHORTCUTS</div>
        <Section title="REPLAY (when /evaluation has a replay loaded)">
          <Kb keys="Space" label="play / pause" />
          <Kb keys="← / →" label="step one tick back / forward" />
          <Kb keys="Shift + ← / →" label="step 10 ticks" />
          <Kb keys="Home / End" label="jump to start / end" />
        </Section>
        <Section title="FORMS">
          <Kb keys="Enter" label="submit primary action (rename, create, etc.)" />
          <Kb keys="Esc" label="cancel inline edit / close modal" />
        </Section>
        <Section title="GLOBAL">
          <Kb keys="?" label="open / close this help" />
        </Section>
        <div className="text-right mt-3">
          <button className="mil-btn mil-btn-sm" onClick={() => setOpen(false)}>
            CLOSE
          </button>
        </div>
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mb-3">
      <div className="mil-label mb-1">{title}</div>
      <div className="space-y-1">{children}</div>
    </div>
  );
}

function Kb({ keys, label }: { keys: string; label: string }) {
  return (
    <div className="flex items-center gap-2 text-xs">
      <span className="font-mono text-[11px] mil-panel px-2 py-0.5 border border-mil">
        {keys}
      </span>
      <span className="text-dim">{label}</span>
    </div>
  );
}
