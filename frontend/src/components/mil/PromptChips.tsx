"use client";

/**
 * A row of one-click chips that replace the contents of a prompt textarea.
 * Used on /attacks (attack prompts) and /training (extra playbook prompts)
 * to give users a fast entry point instead of staring at an empty field.
 */
export function PromptChips({
  chips,
  onPick,
  label = "Presets",
}: {
  chips: string[];
  onPick: (prompt: string) => void;
  label?: string;
}) {
  return (
    <div className="mb-2">
      <div className="text-[10px] text-dim mb-1">{label}</div>
      <div className="flex flex-wrap gap-1">
        {chips.map((c) => (
          <button
            key={c}
            type="button"
            className="mil-btn mil-btn-sm text-[10px]"
            onClick={() => onPick(c)}
            title={`Use preset: ${c}`}
          >
            {c}
          </button>
        ))}
      </div>
    </div>
  );
}

export const ATTACK_PROMPT_CHIPS = [
  "Multi-wave bomber attack on Arktholm with drone swarm feints.",
  "Decapitation strike by UAV on the capital.",
  "Drone feints on eastern city + main bomber strike on Arktholm.",
  "Multi-axis attack: bombers west, UAVs east, drone swarm center.",
  "Bomber + UAV escort targeting air base at Northern Vanguard.",
  "Continuous drone swarm saturation on all major cities.",
];

export const TRAINING_EXTRA_PROMPT_CHIPS = [
  "Prioritize bomber interception at long range.",
  "Conserve fuel — keep reserves above 40%.",
  "Protect air bases first, then cities.",
  "Aggressive forward CAP over the strait.",
  "Hold 50% reserve for second-wave attacks.",
  "Intercept drone swarms before they reach cities.",
];
