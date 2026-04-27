"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Header } from "@/components/mil/Header";
import { Panel, MetricRow } from "@/components/mil/Panel";
import { useMounted } from "@/components/mil/useMounted";
import {
  getActiveSettings,
  getKnowledgeSummary,
  getLeaderboard,
  listTrainingJobs,
  type LeaderboardRow,
  type SettingsDetail,
  type TrainingJob,
} from "@/lib/api";

function fmtRelative(iso: string): string {
  const d = new Date(iso);
  const ms = Date.now() - d.getTime();
  if (ms < 60_000) return `${Math.round(ms / 1000)}s ago`;
  if (ms < 3600_000) return `${Math.round(ms / 60_000)}m ago`;
  if (ms < 86400_000) return `${Math.round(ms / 3600_000)}h ago`;
  return iso.substring(0, 10);
}

export default function Home() {
  const mounted = useMounted();
  const [settings, setSettings] = useState<SettingsDetail | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [board, setBoard] = useState<LeaderboardRow[]>([]);
  const [lastJob, setLastJob] = useState<TrainingJob | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([
      getActiveSettings(),
      getKnowledgeSummary(),
      getLeaderboard(),
      listTrainingJobs(),
    ])
      .then(([s, kb, lb, jobs]) => {
        setSettings(s);
        setCounts(kb.counts);
        setBoard(lb.rows);
        const completed = jobs.jobs.filter(
          (j) => j.status === "completed" && j.completed_at,
        );
        completed.sort((a, b) =>
          (b.completed_at ?? "").localeCompare(a.completed_at ?? ""),
        );
        setLastJob(completed[0] ?? null);
      })
      .catch((e) => setError(String(e)));
  }, []);

  const top = board[0] ?? null;

  return (
    <div className="min-h-screen flex flex-col">
      <Header />
      <main className="flex-1 p-6 max-w-[1400px] mx-auto w-full">
        <div className="mb-6">
          <h1 className="mil-heading text-2xl mb-1">COMMAND OVERVIEW</h1>
          <p className="text-dim text-sm tracking-wider">
            AIR DEFENSE SIMULATION // LLM-DRIVEN DOCTRINE LEARNING
          </p>
        </div>

        {error && (
          <div className="mil-panel mb-4 p-3 border-red-900/50">
            <span className="text-danger text-xs">⚠ {error}</span>
          </div>
        )}

        {/* Progress-oriented stat cards */}
        <div className="grid grid-cols-4 gap-4 mb-6">
          <Link
            href={top ? `/brains?id=${top.brain_id}` : "/brains"}
            className="no-underline"
          >
            <Panel title="TOP BRAIN" className="hover:bg-surface-1 cursor-pointer transition-colors">
              <div className="text-sm mil-value-accent font-bold mb-1">
                {top?.brain_name ?? "—"}
              </div>
              <div className="text-[10px] text-dim">
                {top
                  ? `v${top.best_version_number} · ${top.matches} matches`
                  : "no trained brains yet"}
              </div>
            </Panel>
          </Link>

          <Link href="/compare" className="no-underline">
            <Panel title="BEST WIN RATE" className="hover:bg-surface-1 cursor-pointer transition-colors">
              <div className="text-3xl mil-value-accent font-bold">
                {top ? `${Math.round(top.win_rate * 100)}%` : "—"}
              </div>
              <div className="text-dim text-[10px]">
                {top
                  ? `${top.brain_name} v${top.best_version_number}`
                  : "train a brain"}
              </div>
            </Panel>
          </Link>

          <Link
            href={
              lastJob?.result_brain_version_id && lastJob?.brain_id
                ? `/brains?id=${lastJob.brain_id}&v=${lastJob.result_brain_version_id}`
                : "/training"
            }
            className="no-underline"
          >
            <Panel title="LAST TRAINING" className="hover:bg-surface-1 cursor-pointer transition-colors">
              <div className="text-sm mil-value-accent font-bold mb-1">
                {lastJob && lastJob.result_summary
                  ? `${lastJob.result_summary.wins ?? 0}/${lastJob.result_summary.total_matches ?? 0} wins`
                  : "—"}
              </div>
              <div className="text-[10px] text-dim" suppressHydrationWarning>
                {lastJob && lastJob.completed_at
                  ? mounted
                    ? fmtRelative(lastJob.completed_at)
                    : lastJob.completed_at.substring(0, 10)
                  : "no training yet"}
              </div>
            </Panel>
          </Link>

          <Link href="/brains" className="no-underline">
            <Panel title="LIBRARY" className="hover:bg-surface-1 cursor-pointer transition-colors">
              <div className="text-3xl mil-value-accent font-bold">
                {counts.brains ?? 0}
              </div>
              <div className="text-dim text-[10px]">
                brains · {counts.attack_sets ?? 0} sets ·{" "}
                {counts.attack_plans ?? 0} plans
              </div>
            </Panel>
          </Link>
        </div>

        {/* What this is */}
        <Panel title="WHAT THIS SYSTEM IS">
          <div className="text-xs text-dim leading-relaxed space-y-2">
            <p>
              The system simulates air defense scenarios deterministically. You control the
              scenario (map, resources, engagement rules), generate or write attack plans,
              and train LLM-authored defense playbooks against them. Every simulation outcome
              is analyzed by an LLM and lessons are written into a growing knowledge base of
              doctrine entries. Over time, new playbooks are generated from the accumulated
              doctrine — the system gets smarter with every match.
            </p>
            <p>
              Simulations are <span className="text-accent">deterministic</span> given the triple
              (attack plan, defense playbook, settings). One simulation per pair — no variance
              to average away. Robustness comes from running against many different attack plans.
            </p>
          </div>
        </Panel>

        <div className="mt-4 grid grid-cols-3 gap-4">
          <Panel title="▶ TEST THE DEFENSE">
            <div className="text-xs text-dim space-y-2 leading-relaxed">
              <p>Run a single attack against a single defense. See the outcome, watch the replay.</p>
            </div>
            <Link href="/evaluation"
                  className="mil-btn mil-btn-primary block text-center mt-3 no-underline">
              GO TO EVALUATE →
            </Link>
          </Panel>

          <Panel title="⚡ TRAIN THE DEFENSE">
            <div className="text-xs text-dim space-y-2 leading-relaxed">
              <p>
                Generate attack sets (random batches or AI-crafted). Train a playbook against
                them. Doctrine grows.
              </p>
            </div>
            <Link href="/training"
                  className="mil-btn mil-btn-primary block text-center mt-3 no-underline">
              GO TO TRAIN →
            </Link>
          </Panel>

          <Panel title="⌧ INSPECT KNOWLEDGE">
            <div className="text-xs text-dim space-y-2 leading-relaxed">
              <p>Browse doctrine, attack patterns, playbooks, and the full match history.</p>
            </div>
            <Link href="/knowledge"
                  className="mil-btn mil-btn-primary block text-center mt-3 no-underline">
              OPEN KNOWLEDGE →
            </Link>
          </Panel>
        </div>

        {/* Workflows */}
        <div className="mt-6">
          <h2 className="mil-heading text-sm mb-3">TYPICAL WORKFLOWS</h2>

          <div className="grid grid-cols-2 gap-4">
            <Panel title="A — FIRST TRAINING RUN">
              <ol className="text-xs text-dim space-y-2 list-decimal list-inside leading-relaxed">
                <li>
                  Go to <Link href="/attacks" className="text-accent">Attacks</Link>.
                  Create a set ("Bomber Saturation"), then generate 8 random plans into it.
                </li>
                <li>
                  Go to <Link href="/brains" className="text-accent">Brains</Link>.
                  Create a brain ("Capital Sentinel").
                </li>
                <li>
                  Go to <Link href="/training" className="text-accent">Train</Link>.
                  Pick the brain, pick the set, leave save mode on{" "}
                  <span className="text-foreground">New version</span>. Press TRAIN.
                </li>
                <li>
                  Result card links you straight to the new version in /brains.
                </li>
              </ol>
            </Panel>

            <Panel title="B — TRAIN HARDER, SEE PROGRESSION">
              <ol className="text-xs text-dim space-y-2 list-decimal list-inside leading-relaxed">
                <li>
                  Generate a second AI-crafted set in
                  <Link href="/attacks" className="text-accent"> Attacks</Link> with a
                  prompt that describes a different attack shape.
                </li>
                <li>Train the same brain on each set (one job per set).</li>
                <li>
                  Open <Link href="/compare" className="text-accent">Compare</Link>.
                  Pick two versions of the brain (older + newer) against the same attack
                  set; you'll see them play out side by side.
                </li>
              </ol>
            </Panel>

            <Panel title="C — COMPARE STRATEGIES">
              <ol className="text-xs text-dim space-y-2 list-decimal list-inside leading-relaxed">
                <li>
                  In <Link href="/brains" className="text-accent">Brains</Link>, fork your
                  trained brain into "Aggressive Variant".
                </li>
                <li>
                  Train the fork in <Link href="/training" className="text-accent">Train</Link>{" "}
                  with a different extra prompt ("prioritize standoff interception").
                </li>
                <li>
                  In <Link href="/compare" className="text-accent">Compare</Link>, pick
                  one version from each brain plus a shared attack plan. Both run in
                  parallel and you watch their replays side by side.
                </li>
              </ol>
            </Panel>

            <Panel title="D — STRESS TEST A BRAIN">
              <ol className="text-xs text-dim space-y-2 list-decimal list-inside leading-relaxed">
                <li>
                  Generate 3–5 sets of varied attack shapes in
                  <Link href="/attacks" className="text-accent"> Attacks</Link>.
                </li>
                <li>Train the same brain on all of them (one run per set).</li>
                <li>
                  In <Link href="/compare" className="text-accent">Compare</Link>, run
                  the brain against the toughest plan from each set. A robust brain
                  should win in every pairing, not just one.
                </li>
              </ol>
            </Panel>
          </div>
        </div>

        <Panel title="WHERE IS EVERYTHING STORED">
          <div className="text-xs text-dim leading-relaxed space-y-1 mt-2">
            <MetricRow label="Database" value="SQLite at data/simulations.db" />
            <MetricRow
              label="Tables"
              value="settings, attack_plans, attack_sets, attack_patterns, brains, brain_versions, defense_playbooks, match_results, doctrine_entries, training_jobs"
            />
            <MetricRow label="Scope" value="All data is per-settings. Switch settings to work on a different scenario." />
            <MetricRow label="Determinism" value="RNG seed = hash(attack_plan_id + defense_playbook_id + settings_id)" />
          </div>
        </Panel>

      </main>
    </div>
  );
}
