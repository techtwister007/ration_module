import { ArrowLineLeft, ArrowLineRight, ArrowCounterClockwise, Scissors } from "@phosphor-icons/react";
import clsx from "clsx";
import { useEffect, useMemo, useRef, useState } from "react";
import { fmtPrecise, fmtTime } from "../lib/format";
import type { Word } from "../lib/types";
import { Button } from "./ui";

/** Live clock shared between the preview and pro panels without re-rendering the whole editor. */
export interface Clock {
  t: number; // seconds since clip start
  playing: boolean;
  toggle: () => void;
  seekRel: (rel: number) => void;
}

export function useClockValue(clock: React.RefObject<Clock>, pick: (c: Clock) => number | boolean) {
  const [v, setV] = useState(() => pick(clock.current));
  useEffect(() => {
    let raf = 0;
    let last = v;
    const tick = () => {
      const n = pick(clock.current);
      if (n !== last) {
        last = n;
        setV(n);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clock]);
  return v;
}

const inCut = (w: Word, cuts: [number, number][]) => cuts.some(([a, b]) => w[0] >= a - 0.01 && w[1] <= b + 0.01);

/** Descript-style transcript: click = seek, shift-click = select range, then cut / set start / set end. */
export function TranscriptPanel({ words, start, end, cuts, clock, sel, setSel, onCut, onRestore, onSetStart, onSetEnd }: {
  words: Word[]; start: number; end: number; cuts: [number, number][]; clock: React.RefObject<Clock>;
  sel: [number, number] | null; setSel: (s: [number, number] | null) => void;
  onCut: () => void; onRestore: () => void; onSetStart: (t: number) => void; onSetEnd: (t: number) => void;
}) {
  const abs = start + (useClockValue(clock, (c) => Math.round(c.t * 10) / 10) as number);
  const box = useRef<HTMLDivElement>(null);
  const anchor = useRef<number | null>(null);
  const active = words.findIndex((w) => abs >= w[0] && abs < w[1]);
  const playing = useClockValue(clock, (c) => c.playing) as boolean;
  useEffect(() => {
    if (!playing) return;
    box.current?.querySelector<HTMLElement>(`[data-w="${active}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [active, playing]);
  const lo = sel ? Math.min(...sel) : -1;
  const hi = sel ? Math.max(...sel) : -1;
  const selCut = sel ? words.slice(lo, hi + 1).every((w) => inCut(w, cuts)) : false;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="mb-2 flex items-center justify-between">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-3">Transcript</h3>
        <span className="text-[11px] text-ink-3">Click to jump · Shift-click to select</span>
      </div>
      <div ref={box} className="depth min-h-0 flex-1 overflow-y-auto rounded-2xl p-3 text-[15px] leading-8">
        {words.map((w, i) => {
          const inside = w[1] > start && w[0] < end;
          const isSel = i >= lo && i <= hi;
          return (
            <span key={i} data-w={i}
              onClick={(e) => {
                if (e.shiftKey) setSel([sel ? sel[0] : anchor.current ?? i, i]);
                else {
                  anchor.current = i;
                  setSel(null);
                  clock.current.seekRel(Math.max(0, w[0] - start));
                }
              }}
              className={clsx("cursor-pointer rounded px-0.5 transition",
                !inside && "text-ink-3/60",
                inside && inCut(w, cuts) && "text-red-400 line-through decoration-2",
                i === active && "grad-brand text-white",
                isSel && "bg-brand/25 ring-1 ring-brand/50")}>
              {w[2]}{" "}
            </span>
          );
        })}
      </div>
      {sel && (
        <div className="anim-rise mt-2 flex flex-wrap gap-1.5">
          {selCut ? <Button size="xs" variant="secondary" onClick={onRestore}><ArrowCounterClockwise className="h-3.5 w-3.5" /> Restore</Button>
            : <Button size="xs" variant="danger" onClick={onCut}><Scissors className="h-3.5 w-3.5" /> Cut ({hi - lo + 1} {hi === lo ? "word" : "words"})</Button>}
          <Button size="xs" variant="secondary" onClick={() => onSetStart(words[lo][0])}><ArrowLineLeft className="h-3.5 w-3.5" /> Start here</Button>
          <Button size="xs" variant="secondary" onClick={() => onSetEnd(words[hi][1])}><ArrowLineRight className="h-3.5 w-3.5" /> End here</Button>
          <Button size="xs" variant="ghost" onClick={() => setSel(null)}>Clear</Button>
        </div>
      )}
    </div>
  );
}

/** Draggable timeline: window of the source, clip handles, cut regions, word ticks, playhead. */
export function Timeline({ window: [w0, w1], start, end, words, cuts, clock, onChange }: {
  window: [number, number]; start: number; end: number; words: Word[]; cuts: [number, number][]; clock: React.RefObject<Clock>;
  onChange: (s: number, e: number) => void;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const t = useClockValue(clock, (c) => Math.round(c.t * 20) / 20) as number;
  const span = Math.max(w1 - w0, 1);
  const pct = (x: number) => ((x - w0) / span) * 100;
  const [drag, setDrag] = useState<"s" | "e" | null>(null);
  const snap = (x: number, edge: 0 | 1) => {
    let best = x;
    let dist = 0.5;
    for (const w of words) {
      const d = Math.abs(w[edge] - x);
      if (d < dist) { dist = d; best = w[edge]; }
    }
    return best;
  };
  useEffect(() => {
    if (!drag) return;
    const move = (e: PointerEvent) => {
      const r = bar.current!.getBoundingClientRect();
      const x = w0 + ((e.clientX - r.left) / r.width) * span;
      if (drag === "s") onChange(+Math.max(w0, Math.min(snap(x, 0), end - 1)).toFixed(2), end);
      else onChange(start, +Math.min(w1, Math.max(snap(x, 1), start + 1)).toFixed(2));
    };
    const up = () => setDrag(null);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    return () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drag, start, end]);
  const ticks = useMemo(() => {
    const n = Math.min(10, Math.floor(span / 5));
    return Array.from({ length: n + 1 }, (_, i) => w0 + (span * i) / n);
  }, [w0, span]);
  return (
    <div className="w-full select-none">
      <div className="mb-1 flex justify-between text-[10px] text-ink-3">{ticks.map((x, i) => <span key={i} className="tabular">{fmtTime(x)}</span>)}</div>
      <div ref={bar} className="relative h-16 cursor-pointer overflow-hidden rounded-2xl border border-line bg-surface-2"
        onClick={(e) => {
          if (drag) return;
          const r = bar.current!.getBoundingClientRect();
          const x = w0 + ((e.clientX - r.left) / r.width) * span;
          if (x >= start && x <= end) clock.current.seekRel(x - start);
        }}>
        {/* word density = pseudo waveform */}
        {words.map((w, i) => (
          <span key={i} className="absolute bottom-2 w-[2px] rounded-full bg-ink-3/40" style={{ left: `${pct(w[0])}%`, height: `${20 + ((w[2].length * 7) % 26)}px` }} />
        ))}
        {/* outside clip dimmed */}
        <div className="absolute inset-y-0 left-0 bg-black/25" style={{ width: `${pct(start)}%` }} />
        <div className="absolute inset-y-0 right-0 bg-black/25" style={{ width: `${100 - pct(end)}%` }} />
        {cuts.map(([a, b], i) => <div key={i} className="absolute inset-y-0 bg-red-500/30" style={{ left: `${pct(a)}%`, width: `${pct(b) - pct(a)}%` }} title="Removed" />)}
        <div className="absolute inset-y-0 rounded-xl border-2 border-brand" style={{ left: `${pct(start)}%`, width: `${pct(end) - pct(start)}%` }} />
        {(["s", "e"] as const).map((k) => (
          <button key={k} onPointerDown={(e) => { e.stopPropagation(); setDrag(k); }} aria-label={k === "s" ? "Drag clip start" : "Drag clip end"}
            className="grad-brand absolute inset-y-0 w-3 cursor-ew-resize rounded-md shadow-lg" style={{ left: `calc(${pct(k === "s" ? start : end)}% - 6px)` }}>
            <span className="mx-auto block h-6 w-0.5 rounded bg-white/80" />
          </button>
        ))}
        <div className="pointer-events-none absolute inset-y-0 w-0.5 bg-white shadow-[0_0_6px_rgba(0,0,0,.6)]" style={{ left: `${pct(start + t)}%` }} />
      </div>
      <div className="mt-1 flex justify-between text-[11px] text-ink-3">
        <span className="tabular">In {fmtPrecise(start)}</span><span className="tabular font-semibold text-ink-2">{(end - start).toFixed(1)}s</span><span className="tabular">Out {fmtPrecise(end)}</span>
      </div>
    </div>
  );
}
