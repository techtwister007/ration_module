import { useMemo } from "react";
import type { Template, Word } from "../lib/types";

/** CSS approximation of the server's ASS caption templates (same parameters). */
export function pageWords(words: Word[], perPage: number): Word[][] {
  const pages: Word[][] = [];
  let cur: Word[] = [];
  for (const w of words) {
    const gap = cur.length ? w[0] - cur[cur.length - 1][1] : 0;
    if (cur.length && (cur.length >= perPage || gap > 0.8)) {
      pages.push(cur);
      cur = [];
    }
    cur.push(w);
  }
  if (cur.length) pages.push(cur);
  return pages;
}

function strokeShadow(color: string, px: number): string {
  if (px <= 0) return "none";
  const s: string[] = [];
  const steps = 12;
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    s.push(`${(Math.cos(a) * px).toFixed(1)}px ${(Math.sin(a) * px).toFixed(1)}px 0 ${color}`);
  }
  return s.join(",");
}

export function CaptionOverlay({
  words,
  t,
  template,
  height,
  width,
  hook,
  showHook,
  watermark,
  emojis,
}: {
  words: Word[]; // relative to clip start
  t: number; // seconds relative to clip start
  template: Template | undefined;
  height: number;
  width: number;
  hook?: string;
  showHook?: boolean;
  watermark?: string;
  emojis?: { t: number; e: string }[];
}) {
  const pages = useMemo(() => pageWords(words, Math.max(1, template?.words ?? 3)), [words, template?.words]);
  if (!template || !height) return null;
  const base = Math.min(width, height);
  const fs = template.size * (height > width ? height : base * 1.25);
  const outline = Math.max(template.outline_w * base * 1.6, 0);
  let page: Word[] | undefined;
  let active = -1;
  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    const nextStart = i + 1 < pages.length ? pages[i + 1][0][0] : p[p.length - 1][1] + 0.3;
    const end = Math.min(Math.max(p[p.length - 1][1], p[p.length - 1][0] + 0.25), nextStart);
    if (t >= p[0][0] && t < end) {
      page = p;
      active = p.findIndex((w, j) => t >= w[0] && (j + 1 >= p.length || t < p[j + 1][0]));
      break;
    }
  }
  return (
    <div className="pointer-events-none absolute inset-0 select-none" style={{ fontFamily: "'Inter Variable', Inter, sans-serif" }}>
      {showHook && hook && t < 3 && (
        <div className="absolute inset-x-[10%] flex justify-center" style={{ top: `${height * 0.12 - 4}px` }}>
          <span
            className="rounded-[4px] bg-white px-2 py-0.5 text-center font-black leading-tight text-black"
            style={{ fontSize: fs * 0.78, boxDecorationBreak: "clone", WebkitBoxDecorationBreak: "clone" }}
          >
            {hook}
          </span>
        </div>
      )}
      {!template.hidden && page && (
        <div
          className="absolute inset-x-[8%] flex flex-wrap justify-center text-center"
          style={{ bottom: `${(1 - template.pos) * 100}%`, columnGap: fs * 0.28 }}
        >
          {page.map((w, j) => {
            const anim = template.anim;
            const isCur = j === active;
            const isActive = isCur && (template.highlight !== template.color || anim === "bounce");
            const text = template.upper ? w[2].toUpperCase() : w[2];
            const pageIdx = pages.indexOf(page!);
            const color = isCur && anim === "bounce" && template.highlight === template.color
              ? (template.alt && pageIdx % 3 === 2 ? template.alt : template.color)
              : isActive ? template.highlight : template.color;
            return (
              <span
                key={anim === "bounce" && isCur ? `b${pageIdx}-${j}` : j}
                className={isCur && anim === "bounce" ? "cap-bounce" : undefined}
                style={{
                  opacity: anim === "type" && j > active ? 0 : 1,
                  borderRadius: anim === "box" && isCur ? fs * 0.18 : undefined,
                  fontSize: fs,
                  fontWeight: template.weight,
                  lineHeight: 1.15,
                  color,
                  textShadow: template.box
                    ? "none"
                    : [strokeShadow(template.outline, outline / 2), template.blur ? `0 0 ${template.blur * 2}px ${template.outline}` : ""]
                        .filter(Boolean)
                        .join(","),
                  background: template.box ? `${template.box_color ?? "#000"}c0` : anim === "box" && isCur ? template.mark ?? "#7C3AED" : undefined,
                  padding: template.box || anim === "box" ? `0 ${fs * 0.15}px` : undefined,
                  transform: isActive && template.anim === "pop" ? "scale(1.12)" : undefined,
                  display: "inline-block",
                }}
              >
                {text}
              </span>
            );
          })}
        </div>
      )}
      {(() => {
        const em = emojis?.find((x) => t >= x.t && t < x.t + 1.3);
        if (!em || template.hidden) return null;
        const size = Math.min(width, height) * 0.2;
        return (
          <div className="absolute inset-x-0 flex justify-center" style={{ bottom: `calc(${(1 - template.pos) * 100}% + ${fs * 2.5}px)` }}>
            <span key={em.t} className="emoji-pop leading-none" style={{ fontSize: size * 0.82 }}>{em.e}</span>
          </div>
        );
      })()}
      {watermark && (
        <div className="absolute bottom-[3%] right-[4%] font-semibold text-white/40" style={{ fontSize: fs * 0.45 }}>
          {watermark}
        </div>
      )}
    </div>
  );
}

export function TemplateSample({ template, selected, onClick }: { template: Template; selected: boolean; onClick: () => void }) {
  const words: Word[] = [
    [0, 0.5, "This"],
    [0.5, 1, "is"],
    [1, 1.5, "viral"],
  ];
  return (
    <button
      type="button"
      onClick={onClick}
      className={`relative h-20 w-full overflow-hidden rounded-xl border bg-gradient-to-br from-zinc-700 to-zinc-900 transition ${
        selected ? "border-brand ring-2 ring-brand/50" : "border-line hover:border-ink-3"
      }`}
      aria-pressed={selected}
    >
      {template.hidden ? (
        <span className="text-xs font-semibold text-ink-2">No captions</span>
      ) : (
        <CaptionOverlay
          words={words}
          t={0.7}
          template={{ ...template, pos: 0.62, words: 3, size: 0.2 }}
          height={80}
          width={140}
        />
      )}
      <span className="absolute bottom-1 left-1.5 text-[10px] font-medium text-white/70">{template.name}</span>
    </button>
  );
}
