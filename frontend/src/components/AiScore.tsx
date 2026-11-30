import { Eye, Lightning, MagicWand, Waveform } from "@phosphor-icons/react";
import clsx from "clsx";
import type { Clip } from "../lib/types";

const RUBRIC: [keyof NonNullable<Clip["ai"]>, string, string][] = [
  ["hook", "Hook", "First 3 seconds stop the scroll"],
  ["standalone", "Makes sense alone", "No earlier context needed"],
  ["payoff", "Payoff", "Delivers an insight, punchline or reveal"],
  ["emotion", "Emotion", "Humour, shock, inspiration…"],
  ["share", "Shareable", "Worth sending to a friend"],
];
const SIGNALS: [keyof NonNullable<Clip["ai"]>, string, string, typeof Eye][] = [
  ["audience", "Viewers rewatch", "YouTube “most replayed” for this part", Eye],
  ["energy", "Energy", "Laughs, raised voices, applause", Waveform],
  ["text", "Pace & hook words", "Fast, punchy wording", Lightning],
];

function Bar({ label, hint, value, icon: Icon }: { label: string; hint: string; value: number; icon?: typeof Eye }) {
  const pct = Math.max(4, Math.min(100, value * 10));
  return (
    <div title={hint}>
      <div className="mb-1 flex items-center justify-between text-xs">
        <span className="flex items-center gap-1 font-medium text-ink-2">{Icon && <Icon className="h-3.5 w-3.5" />}{label}</span>
        <span className="tabular font-semibold">{value.toFixed(1)}</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-surface-3">
        <div className={clsx("h-full rounded-full transition-all duration-700", value >= 7.5 ? "grad-brand" : value >= 5 ? "bg-ink-3" : "bg-red-400/70")} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

/** Tags like "Most replayed", "Strong hook" shown on cards and rows. */
export function AiTags({ clip, max = 2, className }: { clip: Clip; max?: number; className?: string }) {
  const tags = clip.ai?.tags ?? [];
  if (!tags.length) return null;
  return (
    <div className={clsx("flex flex-wrap gap-1", className)}>
      {tags.slice(0, max).map((t) => (
        <span key={t} className="inline-flex items-center gap-1 rounded-full bg-brand/12 px-2 py-0.5 text-[10px] font-semibold text-violet-600 dark:text-violet-300">
          {t === "Most replayed" ? <Eye className="h-3 w-3" /> : <Lightning weight="fill" className="h-3 w-3" />}{t}
        </span>
      ))}
    </div>
  );
}

/** Why the AI picked this clip: rubric from the AI judge + real-world signals. */
export function ScoreBreakdown({ clip }: { clip: Clip }) {
  const ai = clip.ai ?? {};
  const rubric = RUBRIC.filter(([k]) => typeof ai[k] === "number");
  const signals = SIGNALS.filter(([k]) => typeof ai[k] === "number");
  return (
    <div className="space-y-3" data-testid="score-breakdown">
      {(ai.verdict || clip.reason) && (
        <p className="text-sm text-ink-2"><MagicWand weight="fill" className="mr-1 inline h-3.5 w-3.5 text-brand" />{ai.verdict || clip.reason}</p>
      )}
      <AiTags clip={clip} max={5} />
      {rubric.length > 0 && (
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {rubric.map(([k, l, h]) => <Bar key={k} label={l} hint={h} value={ai[k] as number} />)}
        </div>
      )}
      {signals.length > 0 && (
        <div className="grid grid-cols-1 gap-2.5 border-t border-line pt-3 sm:grid-cols-2">
          {signals.map(([k, l, h, I]) => <Bar key={k} label={l} hint={h} value={ai[k] as number} icon={I} />)}
        </div>
      )}
      {!rubric.length && !signals.length && !clip.reason && <p className="text-sm text-ink-3">No score details for this clip.</p>}
    </div>
  );
}
