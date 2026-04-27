"use client";

/**
 * SettingsDrawer — slide-in panel from the right edge, opened by the
 * gear icon in the Header. Hosts the scenario / settings management that
 * used to live on the deleted /settings page.
 *
 * Keeps interactions narrow: list scenarios, activate one, create new,
 * delete unused. Anything more advanced links over to the (now hidden
 * but still routable) `/settings` page as a fallback.
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  activateSettings,
  createSettingsFromScenario,
  deleteSettings,
  listSettings,
  type Settings,
} from "@/lib/api";
import { useToast } from "./Toast";

export function SettingsDrawer({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const toast = useToast();
  const [items, setItems] = useState<Settings[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [newName, setNewName] = useState("Boreal Passage — Custom");
  const [error, setError] = useState<string | null>(null);

  const refresh = async () => {
    try {
      const r = await listSettings();
      setItems(r.settings);
      setActiveId(r.active_id);
    } catch (e) {
      setError(String(e));
    }
  };

  useEffect(() => {
    if (open) {
      refresh();
    }
  }, [open]);

  // Close on Escape — common drawer affordance.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const onActivate = async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      await activateSettings(id);
      await refresh();
      toast.push({ kind: "success", message: "Scenario activated" });
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const onCreate = async () => {
    if (!newName.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await createSettingsFromScenario({ name: newName.trim() });
      await refresh();
      toast.push({ kind: "success", message: "Scenario created" });
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const onDelete = async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      await deleteSettings(id);
      await refresh();
      toast.push({ message: "Scenario deleted" });
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {/* Scrim — click to close */}
      <div
        onClick={onClose}
        style={{
          position: "fixed",
          inset: 0,
          background: "rgba(0,0,0,0.55)",
          zIndex: 50,
        }}
      />
      {/* Drawer */}
      <aside
        style={{
          position: "fixed",
          top: 0,
          right: 0,
          bottom: 0,
          width: 420,
          maxWidth: "92vw",
          background: "#131313",
          borderLeft: "1px solid var(--cyan)",
          zIndex: 60,
          display: "flex",
          flexDirection: "column",
        }}
      >
        {/* Header */}
        <div
          className="px-4 h-12 flex items-center justify-between flex-shrink-0"
          style={{ borderBottom: "1px solid var(--mil)" }}
        >
          <span
            className="font-bold tracking-[0.18em] uppercase text-[12px]"
            style={{ color: "var(--cyan)" }}
          >
            ⚙ SETTINGS / SCENARIOS
          </span>
          <button
            onClick={onClose}
            className="px-2 py-1 text-[12px] font-mono"
            style={{ color: "var(--text-dim)", border: "1px solid var(--mil)" }}
          >
            CLOSE ✕
          </button>
        </div>

        {/* Body — scrolls internally */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {error && (
            <div
              className="p-2 text-[11px] text-danger"
              style={{ border: "1px solid #5c1f1f" }}
            >
              ⚠ {error}
            </div>
          )}

          <div>
            <div className="mil-label mb-2">CREATE FROM DEFAULT SCENARIO</div>
            <div className="flex gap-2">
              <input
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                className="mil-input flex-1"
                placeholder="Scenario name"
              />
              <button
                onClick={onCreate}
                disabled={busy || !newName.trim()}
                className="mil-btn mil-btn-primary mil-btn-sm"
              >
                + CREATE
              </button>
            </div>
          </div>

          <hr className="mil-divider" />

          <div>
            <div className="mil-label mb-2">SCENARIOS · {items.length}</div>
            <div className="space-y-1">
              {items.map((s) => {
                const isActive = s.settings_id === activeId;
                return (
                  <div
                    key={s.settings_id}
                    className="p-2 flex items-center justify-between gap-2"
                    style={{
                      background: isActive
                        ? "rgba(28,27,27,0.7)"
                        : "transparent",
                      borderLeft: isActive
                        ? "2px solid var(--cyan)"
                        : "2px solid transparent",
                    }}
                  >
                    <div className="min-w-0 flex-1">
                      <div
                        className="text-[12px] truncate"
                        style={{
                          color: isActive ? "var(--cyan)" : "#e5e2e1",
                        }}
                      >
                        {isActive ? "● " : "○ "}
                        {s.name}
                      </div>
                      <div className="text-[10px] text-dim font-mono truncate">
                        {s.settings_id}
                      </div>
                    </div>
                    <div className="flex gap-1">
                      {!isActive && (
                        <button
                          onClick={() => onActivate(s.settings_id)}
                          disabled={busy}
                          className="mil-btn mil-btn-sm text-[10px]"
                        >
                          USE
                        </button>
                      )}
                      {!isActive && (
                        <button
                          onClick={() => onDelete(s.settings_id)}
                          disabled={busy}
                          className="mil-btn mil-btn-sm text-[10px]"
                          style={{ color: "#ffb4ab" }}
                        >
                          DEL
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
              {items.length === 0 && (
                <div className="text-[11px] text-dim">No scenarios yet.</div>
              )}
            </div>
          </div>

          <hr className="mil-divider" />

          <div className="text-[10px] text-dim leading-snug">
            Need to edit resources, engagement params, or scenario JSON?
            The full editor lives at{" "}
            <Link
              href="/settings"
              className="text-accent"
              onClick={onClose}
            >
              /settings
            </Link>
            .
          </div>
        </div>
      </aside>
    </>
  );
}
