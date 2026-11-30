import clsx from "clsx";
import { Check } from "@phosphor-icons/react";
import { useEffect, useState } from "react";

const STAGES = ["Fetching video details", "Getting transcript", "Finding viral moments", "Preparing clips"];
const TIPS = [
  "Hooks under 8 words stop the scroll best.",
  "Post 1–2 clips a day for 2 weeks to find what works.",
  "Clips between 25–45 seconds get the most completions.",
  "Big captions = more watch time on mute.",
  "A face in the first frame lifts click-through.",
  "Remove fillers to make clips feel 20% faster.",
];

/** Branded animated pipeline shown while AI works: listen → scan → stack clips. */
export function ProcessingAnimation({ stage, progress, queued }: { stage: string; progress: number; queued?: boolean }) {
  const idx = Math.max(0, STAGES.indexOf(stage));
  const [tip, setTip] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTip((x) => (x + 1) % TIPS.length), 4500);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="flex flex-col items-center gap-6">
      <div className="relative flex h-36 w-64 items-center justify-center">
        {/* stage 0-1: waveform (listening) */}
        <div className={clsx("absolute flex h-16 items-center gap-1.5 transition-opacity duration-500", idx <= 1 ? "opacity-100" : "opacity-0")}>
          {Array.from({ length: 14 }).map((_, i) => (
            <span
              key={i}
              className="grad-brand block w-1.5 rounded-full"
              style={{ height: 56, animation: `wave 1s ease-in-out ${(i % 7) * 0.09}s infinite`, transformOrigin: "center" }}
            />
          ))}
        </div>
        {/* stage 2: sparkles scanning a transcript */}
        <div className={clsx("absolute w-56 space-y-2 transition-opacity duration-500", idx === 2 ? "opacity-100" : "opacity-0")}>
          {[90, 70, 84, 60].map((w, i) => (
            <div key={i} className="relative h-2.5 overflow-hidden rounded-full bg-surface-3" style={{ width: `${w}%` }}>
              <div className="sheen absolute inset-0" />
            </div>
          ))}
          <span className="absolute -right-2 -top-4 text-2xl" style={{ animation: "float-up 1.6s ease-in-out infinite alternate" }}>✨</span>
        </div>
        {/* stage 3: clips stacking */}
        <div className={clsx("absolute flex items-end gap-2.5 transition-opacity duration-500", idx >= 3 ? "opacity-100" : "opacity-0")}>
          {[0, 1, 2].map((i) => (
            <span
              key={i}
              className="grad-brand block h-24 w-14 rounded-xl shadow-xl"
              style={{ animation: `float-up .7s cubic-bezier(.2,1.3,.4,1) ${i * 0.15}s both` }}
            />
          ))}
        </div>
      </div>
      <div className="w-full max-w-sm space-y-2.5">
        {STAGES.map((s, i) => {
          const done = i < idx || progress >= 100;
          const active = i === idx && !queued;
          return (
            <div key={s} className={clsx("flex items-center gap-3 text-sm transition", i > idx && "opacity-45")}>
              <span
                className={clsx(
                  "flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-bold transition",
                  done ? "bg-emerald-500 text-white" : active ? "grad-brand text-white" : "bg-surface-3 text-ink-3",
                )}
              >
                {done ? <Check weight="bold" className="h-3.5 w-3.5" /> : i + 1}
              </span>
              <span className={clsx(active && "font-semibold")}>{s}</span>
              {active && <span className="ml-auto h-2 w-2 animate-ping rounded-full bg-brand" />}
            </div>
          );
        })}
      </div>
      <p key={tip} className="anim-rise text-center text-xs text-ink-3">💡 {TIPS[tip]}</p>
    </div>
  );
}
