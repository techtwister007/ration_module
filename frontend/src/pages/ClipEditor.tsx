import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import {
  ArrowLeft, Captions, Check, Crop, FileText, Heading, Loader2, Minus, Plus, RotateCcw, Scissors, Type,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { CaptionOverlay, pageWords, TemplateSample } from "../components/CaptionOverlay";
import { CopyCaption, ExportBlock } from "../components/ClipActions";
import { PlayButton, useClipClock, VideoPlayer, YouTubePlayer, type PlayerHandle } from "../components/Player";
import { Button, Segmented, Spinner, useToast } from "../components/ui";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { fmtPrecise, fmtTime } from "../lib/format";
import { useTemplates } from "../lib/hooks";
import type { Clip, ClipEdits, Project, Word } from "../lib/types";
import { ScoreBadge } from "./ProjectPage";

interface ClipData {
  clip: Clip;
  project: Project;
  words: Word[];
  window: [number, number];
}

type Tab = "captions" | "trim" | "layout" | "hook" | "post";
const TABS: { id: Tab; label: string; icon: typeof Captions }[] = [
  { id: "captions", label: "Captions", icon: Captions },
  { id: "trim", label: "Trim", icon: Scissors },
  { id: "layout", label: "Layout", icon: Crop },
  { id: "hook", label: "Hook", icon: Heading },
  { id: "post", label: "Post", icon: FileText },
];

const ASPECT_RATIO: Record<string, number> = { "9:16": 9 / 16, "1:1": 1, "4:5": 4 / 5, "16:9": 16 / 9 };

export default function ClipEditor() {
  const { id = "" } = useParams();
  const [params] = useSearchParams();
  const qc = useQueryClient();
  const toast = useToast();
  const { usage } = useAuth();
  const { data: templates } = useTemplates();
  const q = useQuery({
    queryKey: ["clip", id],
    queryFn: () => api<ClipData>(`/api/clips/${id}`),
    refetchInterval: (qq) => {
      const s = qq.state.data?.clip.export_status;
      return s === "queued" || s === "rendering" ? 1500 : false;
    },
  });
  const data = q.data;
  const [tab, setTab] = useState<Tab>((params.get("tab") as Tab) || "captions");
  const [draft, setDraft] = useState<{ start: number; end: number; title: string; caption_text: string; edits: ClipEdits } | null>(null);
  const [saving, setSaving] = useState<"idle" | "saving" | "saved">("idle");
  const [view, setView] = useState<"edit" | "final">("edit");
  const dirty = useRef(false);

  useEffect(() => {
    if (data && !draft) {
      setDraft({ start: data.clip.start, end: data.clip.end, title: data.clip.title, caption_text: data.clip.caption_text, edits: data.clip.edits });
      if (data.clip.export_status === "done") setView("final");
    }
  }, [data, draft]);

  // debounced autosave
  const save = useMutation({
    mutationFn: (d: NonNullable<typeof draft>) =>
      api<{ clip: Clip }>(`/api/clips/${id}`, { method: "PATCH", json: d }),
    onSuccess: (r) => {
      qc.setQueryData<ClipData>(["clip", id], (old) => (old ? { ...old, clip: r.clip } : old));
      qc.invalidateQueries({ queryKey: ["project", r.clip.project_id] });
      setSaving("saved");
    },
    onError: (e) => {
      setSaving("idle");
      toast((e as Error).message, "error");
    },
  });
  useEffect(() => {
    if (!draft || !dirty.current) return;
    setSaving("saving");
    const t = setTimeout(() => save.mutate(draft), 700);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft]);
  const update = useCallback((patch: Partial<NonNullable<typeof draft>>) => {
    dirty.current = true;
    setDraft((d) => (d ? { ...d, ...patch } : d));
  }, []);
  const updateEdits = useCallback(
    (patch: Partial<ClipEdits>) => {
      dirty.current = true;
      setDraft((d) => (d ? { ...d, edits: { ...d.edits, ...patch } } : d));
    },
    [],
  );

  if (q.isLoading || !data || !draft) return <div className="flex justify-center py-24"><Spinner className="h-7 w-7" /></div>;
  const { clip, project } = data;
  const template = templates?.find((t) => t.id === (draft.edits.template ?? "karaoke"));
  const finalReady = clip.export_status === "done" && !!clip.video_url;

  return (
    <div className="flex min-h-dvh flex-col">
      {/* top bar */}
      <header className="sticky top-0 z-30 -mx-4 flex h-14 items-center gap-2 border-b border-line bg-bg px-3 lg:-mx-8 lg:px-6">
        <Link to={`/projects/${project.id}`} className="rounded-full p-2 text-ink-2 hover:bg-surface-2" aria-label="Back">
          <ArrowLeft className="h-5 w-5" />
        </Link>
        <input
          value={draft.title}
          onChange={(e) => update({ title: e.target.value })}
          className="min-w-0 flex-1 truncate rounded-lg bg-transparent px-2 py-1 text-sm font-semibold outline-none hover:bg-surface-2 focus:bg-surface-2"
          aria-label="Clip title"
        />
        <span className="hidden items-center gap-1 text-xs text-ink-3 sm:flex">
          {saving === "saving" ? <><Loader2 className="h-3.5 w-3.5 animate-spin" /> Saving</> : saving === "saved" ? <><Check className="h-3.5 w-3.5" /> Saved</> : null}
        </span>
        <ScoreBadge score={clip.score} />
      </header>

      <div className="grid flex-1 gap-5 pt-4 lg:grid-cols-[minmax(0,1fr)_380px] lg:gap-8">
        {/* preview column */}
        <div className="flex flex-col items-center gap-3">
          {finalReady && (
            <Segmented
              value={view}
              onChange={setView}
              options={[
                { value: "final", label: clip.export_status === "done" ? "Final export" : "Final" },
                { value: "edit", label: "Edit preview" },
              ]}
            />
          )}
          {view === "final" && finalReady ? (
            <div className="w-full max-w-[min(100%,360px)] overflow-hidden rounded-2xl bg-black" style={{ aspectRatio: ASPECT_RATIO[draft.edits.aspect ?? "9:16"] }}>
              <video src={clip.video_url} poster={clip.thumb_url} controls playsInline className="h-full w-full object-contain" />
            </div>
          ) : (
            <Stage
              data={data}
              draft={draft}
              template={template}
              watermark={usage?.plan.watermark ? "Made with ClipKaro" : ""}
            />
          )}
          <div className="w-full max-w-md">
            <ExportBlock clip={clip} projectId={project.id} full />
            {clip.export_status === "outdated" && (
              <p className="mt-2 text-center text-xs text-amber-300">You changed this clip since the last export.</p>
            )}
          </div>
        </div>

        {/* controls column */}
        <div className="min-w-0">
          <div className="no-scrollbar sticky top-14 z-20 -mx-4 flex gap-1 overflow-x-auto border-b border-line bg-bg px-4 py-2 lg:mx-0 lg:rounded-xl lg:border lg:bg-surface lg:p-1">
            {TABS.map((t) => (
              <button
                key={t.id}
                onClick={() => setTab(t.id)}
                className={clsx(
                  "flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-3 text-sm font-semibold",
                  tab === t.id ? "bg-surface-2 text-white lg:bg-bg" : "text-ink-2",
                )}
              >
                <t.icon className="h-4 w-4" /> {t.label}
              </button>
            ))}
          </div>
          <div className="py-4">
            {tab === "captions" && (
              <CaptionsPanel data={data} draft={draft} templates={templates ?? []} onTemplate={(t) => updateEdits({ template: t })}
                onCaptions={(c) => updateEdits({ captions: c })} />
            )}
            {tab === "trim" && <TrimPanel data={data} draft={draft} onChange={(s, e) => update({ start: s, end: e })} />}
            {tab === "layout" && (
              <div className="space-y-6">
                <Section title="Aspect ratio">
                  <Segmented
                    value={draft.edits.aspect ?? "9:16"}
                    onChange={(v) => updateEdits({ aspect: v })}
                    options={[{ value: "9:16", label: "9:16" }, { value: "1:1", label: "1:1" }, { value: "4:5", label: "4:5" }, { value: "16:9", label: "16:9" }]}
                  />
                </Section>
                <Section title="Framing">
                  <div className="grid grid-cols-3 gap-2">
                    {([
                      ["auto", "Auto", "Follows the speaker's face"],
                      ["center", "Center", "Fixed center crop"],
                      ["fit", "Fit", "Whole frame + blurred fill"],
                    ] as const).map(([v, l, d]) => (
                      <button key={v} onClick={() => updateEdits({ layout: v })}
                        className={clsx("rounded-xl border p-3 text-left", (draft.edits.layout ?? "auto") === v ? "border-brand bg-brand/10" : "border-line bg-surface-2")}>
                        <div className="text-sm font-semibold">{l}</div>
                        <div className="mt-0.5 text-[11px] leading-tight text-ink-3">{d}</div>
                      </button>
                    ))}
                  </div>
                  <p className="mt-2 text-xs text-ink-3">Auto-framing is applied during export.</p>
                </Section>
              </div>
            )}
            {tab === "hook" && (
              <div className="space-y-4">
                <label className="flex items-center justify-between rounded-xl border border-line bg-surface-2 p-3">
                  <span>
                    <span className="block text-sm font-semibold">Show hook title</span>
                    <span className="text-xs text-ink-3">Big text in the first 3 seconds stops the scroll</span>
                  </span>
                  <input type="checkbox" className="h-5 w-5 accent-violet-500" checked={draft.edits.show_hook ?? true}
                    onChange={(e) => updateEdits({ show_hook: e.target.checked })} />
                </label>
                <textarea
                  value={draft.edits.hook_text ?? clip.hook}
                  onChange={(e) => updateEdits({ hook_text: e.target.value })}
                  maxLength={80}
                  rows={2}
                  className="w-full rounded-xl border border-line bg-surface-2 p-3 text-sm outline-none focus:border-brand"
                  placeholder="e.g. Nobody tells you this about money"
                />
              </div>
            )}
            {tab === "post" && (
              <div className="space-y-4">
                <Section title="Post caption">
                  <textarea value={draft.caption_text} onChange={(e) => update({ caption_text: e.target.value })} rows={5}
                    className="w-full rounded-xl border border-line bg-surface-2 p-3 text-sm outline-none focus:border-brand" />
                </Section>
                <div className="flex flex-wrap gap-2">
                  {clip.hashtags.map((h) => <span key={h} className="rounded-full bg-surface-2 px-2.5 py-1 text-xs text-violet-200">{h}</span>)}
                </div>
                <CopyCaption clip={{ ...clip, caption_text: draft.caption_text }} />
                {clip.reason && (
                  <Section title="Why this clip">
                    <p className="text-sm text-ink-2">{clip.reason}</p>
                  </Section>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function Section({ title, children, right }: { title: string; children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <section>
      <div className="mb-2 flex items-center justify-between">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-3">{title}</h3>
        {right}
      </div>
      {children}
    </section>
  );
}

function clipWords(data: ClipData, start: number, end: number, override?: Word[] | null): Word[] {
  const src = override && override.length ? override : data.words;
  return src.filter((w) => w[1] > start && w[0] < end);
}

/* ------------------------------------------------------------------ preview */
function Stage({
  data, draft, template, watermark,
}: {
  data: ClipData;
  draft: { start: number; end: number; edits: ClipEdits };
  template: ReturnType<typeof useTemplates>["data"] extends (infer T)[] | undefined ? T | undefined : never;
  watermark: string;
}) {
  const { project, clip } = data;
  const player = useRef<PlayerHandle>(null);
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const { t, playing, toggle, seekRel } = useClipClock(player, draft.start, draft.end);
  const aspect = ASPECT_RATIO[draft.edits.aspect ?? "9:16"];
  const rel = useMemo(
    () => clipWords(data, draft.start, draft.end, draft.edits.captions).map((w) => [w[0] - draft.start, w[1] - draft.start, w[2]] as Word),
    [data, draft.start, draft.end, draft.edits.captions],
  );
  useEffect(() => {
    if (!box.current) return;
    const ro = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(box.current);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    player.current?.seek(draft.start);
  }, [draft.start]);
  const hook = draft.edits.hook_text ?? clip.hook;
  const dur = draft.end - draft.start;

  const controls = (
    <div className="flex w-full max-w-md items-center gap-3">
      <PlayButton playing={playing} onClick={toggle} />
      <input type="range" min={0} max={dur} step={0.05} value={Math.min(t, dur)} onChange={(e) => seekRel(+e.target.value)} className="flex-1" aria-label="Seek" />
      <span className="w-20 text-right text-xs tabular-nums text-ink-2">{fmtTime(t)} / {fmtTime(dur)}</span>
    </div>
  );

  if (project.source_type === "youtube") {
    // YouTube's player is shown unmodified; the caption preview renders beside it, not on top of it.
    return (
      <div className="flex w-full max-w-2xl flex-col items-center gap-3">
        <div className="aspect-video w-full overflow-hidden rounded-2xl bg-black">
          <YouTubePlayer ref={player} videoId={project.video_id} start={draft.start} className="h-full w-full" />
        </div>
        <div ref={box} className="relative h-28 w-full overflow-hidden rounded-2xl border border-line bg-gradient-to-b from-zinc-800 to-zinc-950">
          <CaptionOverlay words={rel} t={t} template={template ? { ...template, pos: 0.78 } : undefined} height={size.h * 2.2} width={size.w}
            hook={hook} showHook={false} />
          <span className="absolute left-3 top-2 text-[10px] font-semibold uppercase tracking-wide text-ink-3">Caption preview</span>
        </div>
        {controls}
        <p className="text-center text-xs text-ink-3">The vertical {draft.edits.aspect ?? "9:16"} crop with burned-in captions is created when you export.</p>
      </div>
    );
  }

  const fit = draft.edits.layout === "fit";
  return (
    <div className="flex w-full flex-col items-center gap-3">
      <div
        ref={box}
        className="relative w-full overflow-hidden rounded-2xl bg-black"
        style={{ aspectRatio: aspect, maxWidth: aspect < 1 ? "min(100%, 380px, calc(62dvh * 0.5625))" : "min(100%, 640px)" }}
        onClick={toggle}
      >
        {fit && project.thumbnail_url && (
          <img src={project.thumbnail_url} alt="" className="absolute inset-0 h-full w-full scale-110 object-cover opacity-50 blur-xl" />
        )}
        <VideoPlayer
          ref={player}
          src={`${project.source_media_url}#t=${draft.start}`}
          className={clsx("absolute inset-0 h-full w-full", fit ? "object-contain" : "object-cover")}
        />
        <CaptionOverlay words={rel} t={t} template={template} height={size.h} width={size.w} hook={hook}
          showHook={draft.edits.show_hook ?? true} watermark={watermark} />
      </div>
      {controls}
    </div>
  );
}

/* ------------------------------------------------------------------ captions */
function CaptionsPanel({
  data, draft, templates, onTemplate, onCaptions,
}: {
  data: ClipData;
  draft: { start: number; end: number; edits: ClipEdits };
  templates: NonNullable<ReturnType<typeof useTemplates>["data"]>;
  onTemplate: (id: string) => void;
  onCaptions: (c: Word[] | null) => void;
}) {
  const words = clipWords(data, draft.start, draft.end, draft.edits.captions);
  const pages = pageWords(words, 6);
  const edit = (pi: number, text: string) => {
    const page = pages[pi];
    const toks = text.split(/\s+/).filter(Boolean);
    const a = page[0][0];
    const b = page[page.length - 1][1];
    const step = (b - a) / Math.max(toks.length, 1);
    const replaced: Word[] = toks.map((tok, i) => [+(a + i * step).toFixed(3), +(a + (i + 1) * step).toFixed(3), tok]);
    const all = (draft.edits.captions && draft.edits.captions.length ? draft.edits.captions : data.words).filter(
      (w) => !(w[0] >= a - 0.001 && w[1] <= b + 0.001),
    );
    onCaptions([...all, ...replaced].sort((x, y) => x[0] - y[0]));
  };
  return (
    <div className="space-y-6">
      <Section title="Caption style">
        <div className="grid grid-cols-3 gap-2">
          {templates.map((t) => (
            <TemplateSample key={t.id} template={t} selected={(draft.edits.template ?? "karaoke") === t.id} onClick={() => onTemplate(t.id)} />
          ))}
        </div>
      </Section>
      <Section
        title="Edit caption text"
        right={
          draft.edits.captions ? (
            <button onClick={() => onCaptions(null)} className="flex items-center gap-1 text-xs text-ink-2 hover:text-ink">
              <RotateCcw className="h-3.5 w-3.5" /> Reset
            </button>
          ) : null
        }
      >
        {pages.length === 0 ? (
          <p className="text-sm text-ink-3">No speech detected in this clip.</p>
        ) : (
          <div className="space-y-1.5">
            {pages.map((p, i) => (
              <CaptionRow key={`${p[0][0]}-${i}`} time={p[0][0] - draft.start} text={p.map((w) => w[2]).join(" ")} onCommit={(t) => edit(i, t)} />
            ))}
          </div>
        )}
      </Section>
    </div>
  );
}

function CaptionRow({ time, text, onCommit }: { time: number; text: string; onCommit: (t: string) => void }) {
  const [v, setV] = useState(text);
  useEffect(() => {
    setV(text);
  }, [text]);
  return (
    <div className="flex items-center gap-2">
      <span className="w-12 shrink-0 text-right text-[11px] tabular-nums text-ink-3">{fmtTime(time)}</span>
      <div className="relative flex-1">
        <Type className="absolute left-2.5 top-2.5 h-4 w-4 text-ink-3" />
        <input
          value={v}
          onChange={(e) => setV(e.target.value)}
          onBlur={() => v.trim() && v !== text && onCommit(v)}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
          className="h-9 w-full rounded-lg border border-line bg-surface-2 pl-8 pr-2 text-sm outline-none focus:border-brand"
        />
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ trim */
function TrimPanel({ data, draft, onChange }: { data: ClipData; draft: { start: number; end: number }; onChange: (s: number, e: number) => void }) {
  const [w0, w1] = data.window;
  const [initial] = useState(() => [data.clip.start, data.clip.end] as const);
  const span = Math.max(w1 - w0, 1);
  const pct = (x: number) => ((x - w0) / span) * 100;
  const set = (s: number, e: number) => {
    s = Math.max(w0, Math.min(s, e - 1));
    e = Math.min(w1, Math.max(e, s + 1));
    onChange(+s.toFixed(2), +e.toFixed(2));
  };
  const nudge = (which: "s" | "e", d: number) => (which === "s" ? set(draft.start + d, draft.end) : set(draft.start, draft.end + d));
  // snap helpers: nearest word boundary
  const snapTo = (x: number, edge: 0 | 1) => {
    let best = x;
    let dist = 0.6;
    for (const w of data.words) {
      const d = Math.abs(w[edge] - x);
      if (d < dist) {
        dist = d;
        best = w[edge];
      }
    }
    return best;
  };
  return (
    <div className="space-y-6">
      <div className="text-center text-2xl font-bold tabular-nums">{(draft.end - draft.start).toFixed(1)}s</div>
      <div className="relative h-14 rounded-xl border border-line bg-surface-2">
        <div className="absolute inset-y-0 rounded-lg border-2 border-brand bg-brand/20" style={{ left: `${pct(draft.start)}%`, width: `${pct(draft.end) - pct(draft.start)}%` }} />
        <input type="range" min={w0} max={w1} step={0.1} value={draft.start} aria-label="Clip start"
          onChange={(e) => set(snapTo(+e.target.value, 0), draft.end)} className="absolute inset-x-0 top-1 w-full" />
        <input type="range" min={w0} max={w1} step={0.1} value={draft.end} aria-label="Clip end"
          onChange={(e) => set(draft.start, snapTo(+e.target.value, 1))} className="absolute inset-x-0 bottom-1 w-full" />
      </div>
      <div className="grid grid-cols-2 gap-3">
        {(["s", "e"] as const).map((k) => (
          <div key={k} className="rounded-xl border border-line bg-surface-2 p-3">
            <div className="text-xs text-ink-3">{k === "s" ? "Start" : "End"}</div>
            <div className="mt-1 text-lg font-semibold tabular-nums">{fmtPrecise(k === "s" ? draft.start : draft.end)}</div>
            <div className="mt-2 flex gap-1.5">
              <Button size="sm" variant="secondary" className="flex-1" onClick={() => nudge(k, -0.5)} aria-label="Earlier"><Minus className="h-4 w-4" /> 0.5s</Button>
              <Button size="sm" variant="secondary" className="flex-1" onClick={() => nudge(k, 0.5)} aria-label="Later"><Plus className="h-4 w-4" /> 0.5s</Button>
            </div>
          </div>
        ))}
      </div>
      <Button variant="ghost" size="sm" onClick={() => onChange(initial[0], initial[1])}>
        <RotateCcw className="h-4 w-4" /> Undo trim changes
      </Button>
    </div>
  );
}
