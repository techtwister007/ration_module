import { ScoreBreakdown } from "../components/AiScore";
import {
  ArrowArcLeft, ArrowArcRight, ArrowLeft, CalendarPlus, ChatCircleDots, Check, CircleNotch, Crop, FileArrowDown, Image as ImageIcon,
  FilmSlate, MagnifyingGlass, MagicWand, Minus, Palette, Sparkle, UserFocus, Plus, Scissors, Subtitles, TextAa, TextT, Translate,
} from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { CaptionOverlay, pageWords, TemplateSample } from "../components/CaptionOverlay";
import { CopyCaption, ExportBlock } from "../components/ClipActions";
import { CoverMaker } from "../components/CoverMaker";
import { Timeline, TranscriptPanel, type Clock } from "../components/EditorPro";
import { PlayButton, useClipClock, VideoPlayer, YouTubePlayer, type PlayerHandle } from "../components/Player";
import { ScheduleSheet } from "../components/ScheduleSheet";
import { Badge, Button, Chip, Segmented, Select, Skeleton, Switch, Textarea, useToast } from "../components/ui";
import { api, downloadAuthed } from "../lib/api";
import { isTeam, useAuth } from "../lib/auth";
import { fmtPrecise, fmtTime, slug, timeAgo } from "../lib/format";
import { useKits, useMediaQuery, useTemplates } from "../lib/hooks";
import type { BrollItem, BrollOption, Clip, ClipEdits, CommentT, Director, DirectorSeg, Project, Template, Word } from "../lib/types";
import { LANGS } from "./Home";
import { ScoreBadge, STATUS_LABEL } from "./ProjectPage";

interface Payload {
  clip: Clip; project: Project; words: Word[]; window: [number, number]; preview: { url: string; start: number } | null;
  fillers: Word[]; strong_fillers: Word[]; silences: [number, number][]; cuts: [number, number][]; comments: CommentT[]; ai: boolean; plan: string;
}
interface Draft { start: number; end: number; title: string; caption_text: string; edits: ClipEdits }
type Tool = "captions" | "cut" | "trim" | "layout" | "broll" | "dub" | "hook" | "cover" | "brand" | "post";
const TOOLS: { id: Tool; label: string; icon: typeof Subtitles }[] = [
  { id: "captions", label: "Captions", icon: Subtitles }, { id: "cut", label: "Cut", icon: Scissors }, { id: "trim", label: "Trim", icon: TextT },
  { id: "layout", label: "Layout", icon: Crop }, { id: "broll", label: "B-roll", icon: FilmSlate },
  { id: "dub", label: "Dub", icon: Translate }, { id: "hook", label: "Hook", icon: TextAa }, { id: "cover", label: "Cover", icon: ImageIcon },
  { id: "brand", label: "Brand", icon: Palette }, { id: "post", label: "Post", icon: ChatCircleDots },
];
const ASPECT: Record<string, number> = { "9:16": 9 / 16, "1:1": 1, "4:5": 4 / 5, "16:9": 16 / 9 };
const SWATCHES = ["#FFFFFF", "#FFE500", "#22FF55", "#00E5FF", "#FF3DCB", "#FF6A00", "#8B5CF6"];

function merge(cuts: [number, number][]): [number, number][] {
  const s = [...cuts].sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const [a, b] of s) {
    if (out.length && a <= out[out.length - 1][1] + 0.05) out[out.length - 1][1] = Math.max(out[out.length - 1][1], b);
    else out.push([a, b]);
  }
  return out;
}

export default function ClipEditor() {
  const { id = "" } = useParams();
  const [params] = useSearchParams();
  const qc = useQueryClient();
  const toast = useToast();
  const desktop = useMediaQuery("(min-width: 768px)");
  const xl = useMediaQuery("(min-width: 1280px)");
  const clock = useRef<Clock>({ t: 0, playing: false, toggle: () => undefined, seekRel: () => undefined });
  const [wsel, setWsel] = useState<[number, number] | null>(null);
  const { data: templates } = useTemplates();
  const q = useQuery({
    queryKey: ["clip", id],
    queryFn: () => api<Payload>(`/api/clips/${id}`),
    refetchInterval: (qq) => {
      const c = qq.state.data?.clip;
      return c && (["queued", "rendering"].includes(c.export_status) || c.preview_status === "queued" || c.dub?.status === "running") ? 2500 : false;
    },
  });
  const data = q.data;
  const [tool, setTool] = useState<Tool>((params.get("tab") as Tool) || "captions");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [hist, setHist] = useState<{ past: Draft[]; future: Draft[] }>({ past: [], future: [] });
  const [saving, setSaving] = useState<"idle" | "saving" | "saved">("idle");
  const [view, setView] = useState<"edit" | "final">("edit");
  const [cutMode, setCutMode] = useState(false);
  const [panelOpen, setPanelOpen] = useState(!!params.get("tab"));
  const dirty = useRef(false);
  const t0 = useRef(0);
  const player = useRef<PlayerHandle>(null);

  useEffect(() => {
    if (data && !draft) {
      setDraft({ start: data.clip.start, end: data.clip.end, title: data.clip.title, caption_text: data.clip.caption_text, edits: data.clip.edits });
      if (data.clip.export_status === "done") setView("final");
      if (data.project.source_type === "youtube" && !data.preview && data.clip.preview_status !== "queued")
        api(`/api/clips/${id}/preview`, { method: "POST" }).then(() => qc.invalidateQueries({ queryKey: ["clip", id] })).catch(() => undefined);
    }
  }, [data, draft, id, qc]);

  // server-side jobs (dubbing) flip edit flags: pull them into the local draft when they finish
  const dubDone = data?.clip.dub?.status === "done" ? `${data.clip.dub.lang}-${data.clip.dub.url}` : "";
  useEffect(() => {
    if (!dubDone || !data) return;
    setDraft((d) => (d ? { ...d, edits: { ...d.edits, dub_on: data.clip.edits.dub_on, dub_lang: data.clip.edits.dub_lang } } : d));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dubDone]);

  const save = useMutation({
    mutationFn: (d: Draft) => api<Payload>(`/api/clips/${id}`, { method: "PATCH", json: d }),
    onSuccess: (r) => {
      qc.setQueryData<Payload>(["clip", id], r);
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
    const tm = setTimeout(() => save.mutate(draft), 650);
    return () => clearTimeout(tm);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft]);

  const commit = useCallback((next: (d: Draft) => Draft) => {
    dirty.current = true;
    setDraft((d) => {
      if (!d) return d;
      const now = Date.now();
      if (now - t0.current > 600) setHist((h) => ({ past: [...h.past.slice(-49), d], future: [] }));
      t0.current = now;
      return next(d);
    });
  }, []);
  const update = useCallback((p: Partial<Draft>) => commit((d) => ({ ...d, ...p })), [commit]);
  const edit = useCallback((p: Partial<ClipEdits>) => commit((d) => ({ ...d, edits: { ...d.edits, ...p } })), [commit]);
  const undo = () => setHist((h) => {
    if (!h.past.length || !draft) return h;
    dirty.current = true;
    setDraft(h.past[h.past.length - 1]);
    return { past: h.past.slice(0, -1), future: [draft, ...h.future] };
  });
  const redo = () => setHist((h) => {
    if (!h.future.length || !draft) return h;
    dirty.current = true;
    setDraft(h.future[0]);
    return { past: [...h.past, draft], future: h.future.slice(1) };
  });
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      const tg = e.target as HTMLElement;
      if (tg.tagName === "INPUT" || tg.tagName === "TEXTAREA" || tg.tagName === "SELECT" || tg.isContentEditable) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "e") {
        e.preventDefault();
        document.querySelector<HTMLButtonElement>("[data-export-btn]")?.click();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || !draft) return;
      const c = clock.current;
      if (e.key === " ") { e.preventDefault(); c.toggle(); }
      else if (e.key === "ArrowRight") { e.preventDefault(); c.seekRel(Math.min(c.t + (e.shiftKey ? 0.1 : 1), draft.end - draft.start)); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); c.seekRel(Math.max(c.t - (e.shiftKey ? 0.1 : 1), 0)); }
      else if (e.key === "[") update({ start: +(draft.start + c.t).toFixed(2) });
      else if (e.key === "]") update({ end: +(draft.start + c.t).toFixed(2) });
      else if ((e.key === "Delete" || e.key === "Backspace") && wsel) { e.preventDefault(); cutSelection(); }
      else if (/^[1-9]$/.test(e.key)) setTool(TOOLS[+e.key - 1].id);
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  });

  // effective cuts (instant client-side version of what the server will render)
  const cuts = useMemo<[number, number][]>(() => {
    if (!data || !draft) return [];
    const c: [number, number][] = [...((draft.edits.cuts ?? []) as [number, number][])];
    if (draft.edits.remove_fillers) for (const w of draft.edits.aggressive_fillers ? data.fillers : data.strong_fillers) c.push([w[0] - 0.02, w[1] + 0.02]);
    if (draft.edits.remove_silences) c.push(...data.silences);
    return merge(c.filter(([a, b]) => b > draft.start && a < draft.end));
  }, [data, draft]);

  const winWords = data?.words ?? [];
  const cutSelection = () => {
    if (!wsel || !draft) return;
    const lo = Math.min(...wsel);
    const hi = Math.max(...wsel);
    const manual = (draft.edits.cuts ?? []) as [number, number][];
    edit({ cuts: [...manual, [+(winWords[lo][0] - 0.02).toFixed(3), +(winWords[hi][1] + 0.02).toFixed(3)]] });
    setWsel(null);
  };
  const restoreSelection = () => {
    if (!wsel || !draft) return;
    const a = winWords[Math.min(...wsel)][0];
    const b = winWords[Math.max(...wsel)][1];
    edit({ cuts: ((draft.edits.cuts ?? []) as [number, number][]).filter(([x, y]) => y < a - 0.01 || x > b + 0.01) });
    setWsel(null);
  };

  if (q.isLoading || !data || !draft) return <EditorSkeleton />;
  const { clip, project } = data;
  const template = templates?.find((tp) => tp.id === (draft.edits.template ?? "karaoke"));
  const finalReady = clip.export_status === "done" && !!clip.video_url;
  const saved = cuts.reduce((s, [a, b]) => s + (b - a), 0);

  const panel = (
    <ToolPanel tool={tool} data={data} draft={draft} cuts={cuts} update={update} edit={edit} templates={templates ?? []}
      cutMode={cutMode} setCutMode={setCutMode} onPayload={(p) => { qc.setQueryData(["clip", id], p); setDraft((d) => (d ? { ...d, edits: p.clip.edits } : d)); }} />
  );

  return (
    <div className="-mx-4 flex min-h-dvh flex-col lg:mx-0">
      <header className="glass pt-safe sticky top-0 z-30 border-b">
        <div className="flex h-14 items-center gap-1.5 px-3">
          <Link to={`/projects/${project.id}`} viewTransition className="rounded-full p-2 text-ink-2 hover:bg-surface-2" aria-label="Back"><ArrowLeft className="h-5 w-5" /></Link>
          <input value={draft.title} onChange={(e) => update({ title: e.target.value })} aria-label="Clip title"
            className="min-w-0 flex-1 truncate rounded-lg bg-transparent px-2 py-1 text-sm font-semibold outline-none hover:bg-surface-2 focus:bg-surface-2" />
          <span className="hidden w-16 items-center gap-1 text-xs text-ink-3 sm:flex">
            {saving === "saving" ? <><CircleNotch className="h-3.5 w-3.5 animate-spin" /> Saving</> : saving === "saved" ? <><Check className="h-3.5 w-3.5 text-emerald-500" /> Saved</> : null}
          </span>
          <button onClick={undo} disabled={!hist.past.length} className="rounded-lg p-2 text-ink-2 disabled:opacity-30" aria-label="Undo"><ArrowArcLeft className="h-5 w-5" /></button>
          <button onClick={redo} disabled={!hist.future.length} className="rounded-lg p-2 text-ink-2 disabled:opacity-30" aria-label="Redo"><ArrowArcRight className="h-5 w-5" /></button>
          <ScoreBadge score={clip.score} className="ml-1 hidden sm:flex" />
        </div>
      </header>

      <div className="grid flex-1 grid-cols-1 gap-4 px-4 pt-3 md:grid-cols-[minmax(0,1fr)_320px] md:gap-6 lg:grid-cols-[minmax(0,1fr)_380px] lg:px-0 xl:grid-cols-[300px_minmax(0,1fr)_380px]">
        {xl && (
          <div className="sticky top-16 h-[calc(100dvh-5.5rem)] min-w-0">
            <TranscriptPanel words={data.words} start={draft.start} end={draft.end} cuts={cuts} clock={clock} sel={wsel} setSel={setWsel}
              onCut={cutSelection} onRestore={restoreSelection} onSetStart={(t) => update({ start: t })} onSetEnd={(t) => update({ end: t })} />
          </div>
        )}
        <div className="flex min-w-0 flex-col items-center gap-3">
          {finalReady && (
            <Segmented value={view} onChange={setView} className="w-64" options={[{ value: "final", label: "Final export" }, { value: "edit", label: "Edit preview" }]} />
          )}
          {view === "final" && finalReady ? (
            <div className="anim-pop w-full max-w-[min(100%,340px)] overflow-hidden rounded-3xl bg-black shadow-2xl" style={{ aspectRatio: ASPECT[draft.edits.aspect ?? "9:16"] }}>
              <video src={clip.video_url} poster={clip.thumb_url} controls playsInline className="h-full w-full object-contain" />
            </div>
          ) : (
            <Stage data={data} draft={draft} template={template} cuts={cuts} player={player} cutMode={cutMode} clock={clock} pro={desktop}
              onTrim={(a, b) => update({ start: a, end: b })}
              onToggleWord={(w) => {
                const manual = (draft.edits.cuts ?? []) as [number, number][];
                const hit = manual.findIndex(([a, b]) => a <= w[0] + 0.01 && b >= w[1] - 0.01);
                edit({ cuts: hit >= 0 ? manual.filter((_, i) => i !== hit) : [...manual, [+(w[0] - 0.02).toFixed(3), +(w[1] + 0.02).toFixed(3)]] });
              }} />
          )}
          {saved > 0.2 && <div className="text-xs text-ink-3"><Scissors className="mr-1 inline h-3.5 w-3.5 text-brand" />{saved.toFixed(1)}s removed · final length {(draft.end - draft.start - saved).toFixed(1)}s</div>}
          <div className="w-full max-w-md">
            <ExportBlock clip={clip} projectId={project.id} full />
            {clip.export_status === "outdated" && <p className="mt-2 text-center text-xs text-amber-600 dark:text-amber-300">You changed this clip since the last export.</p>}
            {clip.export_expires_at && clip.export_status === "done" && <p className="mt-2 text-center text-[11px] text-ink-3">Download link kept until {new Date(clip.export_expires_at).toLocaleDateString()}</p>}
          </div>
          {!desktop && <div className={clsx("w-full transition-[height] duration-300", panelOpen ? "h-[44vh]" : "h-24")} />}
        </div>

        {desktop ? (
          <div className="no-scrollbar sticky top-16 max-h-[calc(100dvh-5rem)] min-w-0 overflow-y-auto pb-6">
            <div className="depth sticky top-0 z-20 grid grid-cols-5 gap-1 rounded-2xl p-1.5">
              {TOOLS.map((tl) => (
                <button key={tl.id} onClick={() => setTool(tl.id)} className={clsx("flex flex-col items-center gap-1 rounded-xl py-2 text-[11px] font-semibold transition", tool === tl.id ? "bg-brand/12 text-ink" : "text-ink-2 hover:bg-surface-2")}>
                  <tl.icon className={clsx("h-5 w-5", tool === tl.id && "text-brand")} weight={tool === tl.id ? "duotone" : "regular"} />{tl.label}
                </button>
              ))}
            </div>
            <div key={tool} className="anim-rise py-5">{panel}</div>
          </div>
        ) : (
          <div className="glass pb-safe fixed inset-x-0 bottom-0 z-30 rounded-t-3xl border-t shadow-[0_-10px_30px_-12px_rgba(0,0,0,0.25)]">
            {panelOpen && (
              <>
                <div className="flex items-center justify-between px-4 pt-2">
                  <span className="text-sm font-bold">{TOOLS.find((x) => x.id === tool)?.label}</span>
                  <button onClick={() => setPanelOpen(false)} className="grad-brand flex h-8 items-center gap-1 rounded-full px-3 text-xs font-semibold text-white" aria-label="Done">
                    <Check weight="bold" className="h-3.5 w-3.5" /> Done
                  </button>
                </div>
                <div key={tool} className="anim-rise max-h-[32vh] overflow-y-auto overscroll-contain px-4 pb-2 pt-2">{panel}</div>
              </>
            )}
            <div className="no-scrollbar flex gap-1 overflow-x-auto border-t border-line px-2 py-1.5">
              {TOOLS.map((tl) => (
                <button key={tl.id} onClick={() => { if (tool === tl.id && panelOpen) setPanelOpen(false); else { setTool(tl.id); setPanelOpen(true); } }}
                  className={clsx("flex min-w-16 flex-col items-center gap-0.5 rounded-xl px-2 py-1.5 text-[10px] font-semibold transition active:scale-95", tool === tl.id && panelOpen ? "text-ink" : "text-ink-3")}>
                  <tl.icon className={clsx("h-6 w-6 transition", tool === tl.id && panelOpen && "scale-110 text-brand")} weight={tool === tl.id && panelOpen ? "fill" : "regular"} />{tl.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function EditorSkeleton() {
  return (
    <div className="grid gap-6 pt-4 lg:grid-cols-[1fr_400px]">
      <div className="flex flex-col items-center gap-3"><Skeleton className="aspect-[9/16] w-full max-w-[340px] rounded-3xl" /><Skeleton className="h-11 w-full max-w-md" /></div>
      <div className="hidden space-y-3 lg:block"><Skeleton className="h-16" /><Skeleton className="h-64" /></div>
    </div>
  );
}

/* ------------------------------------------------------------------ preview + word timeline */
function Stage({ data, draft, template, cuts, player, cutMode, onToggleWord, clock, pro, onTrim }: {
  data: Payload; draft: Draft; template?: Template; cuts: [number, number][]; player: React.RefObject<PlayerHandle | null>;
  cutMode: boolean; onToggleWord: (w: Word) => void; clock: React.RefObject<Clock>; pro: boolean; onTrim: (s: number, e: number) => void;
}) {
  const { project, clip, preview } = data;
  const { usage } = useAuth();
  const box = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const off = preview?.start ?? 0;
  const ytMode = !preview;
  const pStart = ytMode ? draft.start : draft.start - off;
  const pEnd = ytMode ? draft.end : draft.end - off;
  const skip = useMemo(() => cuts.map(([a, b]) => [a - (ytMode ? 0 : off), b - (ytMode ? 0 : off)] as [number, number]), [cuts, off, ytMode]);
  const { t, playing, toggle, seekRel } = useClipClock(player, pStart, pEnd, skip);
  clock.current = { t, playing, toggle, seekRel };
  const abs = draft.start + t;
  const aspect = ASPECT[draft.edits.aspect ?? "9:16"];
  const dubOn = !!(draft.edits.dub_on && clip.dub?.status === "done" && clip.dub.url && !clip.dub.stale);
  const words = useMemo(() => {
    const src = dubOn && clip.dub?.words ? clip.dub.words : draft.edits.captions?.length ? draft.edits.captions : data.words;
    return src.filter((w) => w[1] > draft.start && w[0] < draft.end);
  }, [data.words, draft, dubOn, clip.dub?.words]);
  const shown = useMemo(() => words.filter((w) => !cuts.some(([a, b]) => w[0] >= a - 0.01 && w[1] <= b + 0.01)).map((w) => [w[0] - draft.start, w[1] - draft.start, w[2]] as Word), [words, cuts, draft.start]);
  const style = (draft.edits.style ?? {}) as Partial<Template>;
  const tpl = template ? { ...template, ...style } : undefined;
  useEffect(() => {
    if (!box.current) return;
    const ro = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(box.current);
    return () => ro.disconnect();
  }, [ytMode]);
  useEffect(() => {
    player.current?.seek(pStart);
  }, [pStart, player]);
  const active = words.findIndex((w) => abs >= w[0] && abs < w[1]);
  useEffect(() => {
    const el = strip.current?.querySelector<HTMLElement>(`[data-i="${active}"]`);
    if (el && playing) el.scrollIntoView({ inline: "center", block: "nearest", behavior: "smooth" });
  }, [active, playing]);
  const layout = draft.edits.layout ?? "auto";
  const smart = layout === "auto" || layout === "track";
  const dirKey = `${clip.start}-${clip.end}-${clip.edits.aspect ?? "9:16"}-${clip.edits.layout ?? "auto"}`;
  const director = useQuery({
    queryKey: ["director", clip.id, dirKey],
    queryFn: () => api<Director>(`/api/clips/${clip.id}/director`),
    enabled: !ytMode && (smart || layout === "split") && (clip.edits.layout ?? "auto") === layout,
    staleTime: Infinity,
    retry: false,
  });
  const seg: DirectorSeg | undefined = smart || layout === "split" ? director.data?.segments.find((g) => t >= g.t0 && t < g.t1) ?? director.data?.segments.at(-1) : undefined;
  const mode = layout === "fit" ? "fit" : layout === "split" ? "split" : layout === "center" ? "center" : seg?.kind ?? "center";
  const fit = mode === "fit";
  const split = mode === "split";
  const srcAr = director.data?.crop_frac ? aspect / director.data.crop_frac : 16 / 9;
  const posFor = (cx: number, panelAr: number) => {
    const f = Math.min(1, panelAr / srcAr);
    return f >= 0.999 ? 50 : Math.min(100, Math.max(0, ((cx - f / 2) / (1 - f)) * 100));
  };
  const mainPos = (() => {
    if (split) return seg?.faces?.[0] ? `${posFor(seg.faces[0].cx, aspect * 2)}% 35%` : "25% 50%";
    if (mode === "crop" && seg?.xs?.length) return `${posFor(seg.xs[Math.min(seg.xs.length - 1, Math.max(0, Math.round((t - seg.t0) * 4)))], aspect)}% 50%`;
    return "50% 50%";
  })();
  const bottomPos = split ? (seg?.faces?.[1] ? `${posFor(seg.faces[1].cx, aspect * 2)}% 35%` : "75% 50%") : "75% 50%";
  // split panels zoom in on each face like the export does (crop ≈ 3 face-heights tall)
  const zoomFor = (f?: { h: number }) => (f ? Math.min(Math.max(1 / Math.max(f.h * 3, 0.35), 1), 2.6) : 1);
  const panelStyle = (f: { h: number } | undefined, pos: string): React.CSSProperties => ({ transform: `scale(${zoomFor(f)})`, transformOrigin: pos });
  const broll = (draft.edits.broll ?? []).find((b) => b.on && t >= b.t && t < b.t + b.dur);
  const hook = draft.edits.hook_text ?? clip.hook;

  return (
    <div className="flex w-full flex-col items-center gap-3">
      {ytMode ? (
        <div className="w-full max-w-2xl">
          <div className="aspect-video w-full overflow-hidden rounded-3xl bg-black shadow-xl">
            <YouTubePlayer ref={player} videoId={project.video_id} start={draft.start} className="h-full w-full" />
          </div>
          <div ref={box} className="relative mt-2 h-24 overflow-hidden rounded-2xl bg-gradient-to-b from-zinc-800 to-zinc-950">
            <CaptionOverlay words={shown} t={t} template={tpl ? { ...tpl, pos: 0.8 } : undefined} height={size.h * 2.2} width={size.w} />
            <span className="absolute left-3 top-2 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-white/50">
              {clip.preview_status === "failed" ? "Caption preview" : <><CircleNotch className="h-3 w-3 animate-spin" /> Preparing 9:16 preview…</>}
            </span>
          </div>
        </div>
      ) : (
        <div ref={box} onClick={toggle} className="relative w-full overflow-hidden rounded-3xl bg-black shadow-2xl"
          style={{ aspectRatio: aspect, maxWidth: aspect < 1 ? `min(100%, 340px, calc((100dvh - 330px) * ${aspect}))` : "min(100%, 640px)" }}>
          {fit && <VideoBg src={preview!.url} />}
          {/* one player element for every layout (switching layouts mid-clip never remounts it) */}
          <div className={clsx("absolute inset-x-0 top-0 overflow-hidden", split ? "h-1/2" : "h-full")}>
            <VideoPlayer ref={player} src={`${preview!.url}#t=${pStart}`} className="h-full w-full" muted={dubOn}
              style={{ objectFit: fit ? "contain" : "cover", objectPosition: mainPos, transition: "object-position .25s linear",
                ...(split && seg?.faces ? panelStyle(seg.faces[0], mainPos) : {}) }} />
          </div>
          {split && <div className="absolute inset-x-0 bottom-0 h-1/2 overflow-hidden border-t-2 border-black/60"><MirrorVideo player={player} src={preview!.url} pos={bottomPos} style={seg?.faces ? panelStyle(seg.faces[1], bottomPos) : undefined} /></div>}
          {broll && <BrollPreview item={broll} />}
          {dubOn && <DubAudio url={clip.dub!.url!} t={t} playing={playing} />}
          {dubOn && <span className="glass absolute right-2 top-2 rounded-full px-2 py-0.5 text-[10px] font-semibold">🗣️ Dub · {clip.dub!.lang?.toUpperCase()}</span>}
          {smart && (
            <span className="glass absolute left-2 top-2 flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold" data-testid="director-badge">
              {director.isFetching ? <><CircleNotch className="h-3 w-3 animate-spin" /> Finding faces…</>
                : director.data ? <><UserFocus className="h-3 w-3 text-brand" weight="bold" /> AI director{director.data.people ? ` · ${director.data.people} ${director.data.people === 1 ? "person" : "people"}` : ""}</>
                  : <><UserFocus className="h-3 w-3" /> AI director at export</>}
            </span>
          )}
          <CaptionOverlay words={shown} t={t} template={tpl && split ? { ...tpl, pos: 0.535 } : tpl} height={size.h} width={size.w} hook={hook} showHook={draft.edits.show_hook ?? true}
            watermark={usage?.plan.watermark ? "Made with ClipKaro" : ""}
            emojis={draft.edits.emoji_on ? draft.edits.emojis : undefined} />
          {draft.edits.progress_bar?.on && <div className="absolute bottom-0 left-0 h-1.5" style={{ width: `${(t / Math.max(pEnd - pStart, 0.1)) * 100}%`, background: draft.edits.progress_bar.color }} />}
        </div>
      )}
      <div className="flex w-full max-w-md items-center gap-3">
        <PlayButton playing={playing} onClick={toggle} />
        <input type="range" min={0} max={draft.end - draft.start} step={0.05} value={Math.min(t, draft.end - draft.start)} onChange={(e) => seekRel(+e.target.value)} className="flex-1" aria-label="Seek" />
        <span className="tabular w-20 text-right text-xs text-ink-2">{fmtTime(t)} / {fmtTime(draft.end - draft.start)}</span>
      </div>
      {pro && <div className="w-full max-w-2xl"><Timeline window={data.window} start={draft.start} end={draft.end} words={data.words} cuts={cuts} clock={clock} onChange={onTrim} /></div>}
      <div ref={strip} className={clsx("no-scrollbar flex w-full max-w-2xl gap-1 overflow-x-auto rounded-2xl p-1.5", cutMode ? "bg-red-500/8 ring-1 ring-red-500/30" : "bg-surface-2", pro && "xl:hidden")}>
        {words.map((w, i) => {
          const cut = cuts.some(([a, b]) => w[0] >= a - 0.01 && w[1] <= b + 0.01);
          const filler = data.fillers.some((f) => Math.abs(f[0] - w[0]) < 0.01);
          return (
            <button key={i} data-i={i}
              onClick={() => (cutMode ? onToggleWord(w) : seekRel(w[0] - draft.start))}
              className={clsx("shrink-0 rounded-lg px-1.5 py-1 text-xs transition",
                i === active ? "grad-brand text-white" : cut ? "text-red-400 line-through opacity-60" : filler ? "bg-amber-400/15 text-amber-600 dark:text-amber-300" : "text-ink-2 hover:bg-surface-3")}>
              {w[2]}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Dubbed voice track, kept in sync with the (muted) video. */
function DubAudio({ url, t, playing }: { url: string; t: number; playing: boolean }) {
  const a = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    const el = a.current;
    if (!el) return;
    if (Math.abs(el.currentTime - t) > 0.3) el.currentTime = t;
    if (playing && el.paused) el.play().catch(() => undefined);
    if (!playing && !el.paused) el.pause();
  }, [t, playing]);
  return <audio ref={a} src={url} preload="auto" />;
}

function BrollPreview({ item }: { item: BrollItem }) {
  const http = item.pick.url.startsWith("http");
  return (
    <div className="anim-fade absolute inset-0 overflow-hidden">
      {http ? <video key={item.pick.url} src={item.pick.url} poster={item.pick.thumb} autoPlay muted loop playsInline className="h-full w-full object-cover" />
        : <div className="grad-brand flex h-full w-full items-center justify-center p-6 text-center text-lg font-bold text-white/90">{item.query}</div>}
      <span className="absolute right-2 top-2 rounded-full bg-black/50 px-2 py-0.5 text-[10px] font-semibold text-white">B-roll</span>
    </div>
  );
}

function VideoBg({ src }: { src: string }) {
  return <video src={src} muted playsInline className="absolute inset-0 h-full w-full scale-110 object-cover opacity-50 blur-xl" />;
}

/** Second panel for split layout, kept in sync with the main player. */
function MirrorVideo({ player, src, pos, style }: { player: React.RefObject<PlayerHandle | null>; src: string; pos: string; style?: React.CSSProperties }) {
  const v = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const h = player.current;
      if (h && v.current) {
        if (Math.abs(v.current.currentTime - h.time()) > 0.25) v.current.currentTime = h.time();
        if (h.playing() && v.current.paused) v.current.play().catch(() => undefined);
        if (!h.playing() && !v.current.paused) v.current.pause();
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [player]);
  return <video ref={v} src={src} muted playsInline className="h-full w-full object-cover" style={{ objectPosition: pos, ...style }} />;
}

/* ------------------------------------------------------------------ tool panels */
function Section({ title, children, right }: { title: string; children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between"><h3 className="text-xs font-semibold uppercase tracking-wide text-ink-3">{title}</h3>{right}</div>
      {children}
    </section>
  );
}

function ToolPanel({ tool, data, draft, cuts, update, edit, templates, cutMode, setCutMode, onPayload }: {
  tool: Tool; data: Payload; draft: Draft; cuts: [number, number][]; update: (p: Partial<Draft>) => void; edit: (p: Partial<ClipEdits>) => void;
  templates: Template[]; cutMode: boolean; setCutMode: (v: boolean) => void; onPayload: (p: Payload) => void;
}) {
  const toast = useToast();
  const { clip } = data;
  const [busy, setBusy] = useState<string | null>(null);
  const [coverOpen, setCoverOpen] = useState(false);
  const [schedOpen, setSchedOpen] = useState(false);
  const [hooks, setHooks] = useState<string[]>([]);
  const [lang, setLang] = useState("hi");
  const qc = useQueryClient();
  const style = (draft.edits.style ?? {}) as Partial<Template>;
  const setStyle = (p: Partial<Template>) => edit({ style: { ...style, ...p } });
  const run = async <T,>(key: string, fn: () => Promise<T>) => {
    setBusy(key);
    try {
      return await fn();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(null);
    }
  };

  if (tool === "captions") {
    const words = (draft.edits.captions?.length ? draft.edits.captions : data.words).filter((w) => w[1] > draft.start && w[0] < draft.end);
    const pages = pageWords(words, 6);
    const editPage = (pi: number, text: string) => {
      const page = pages[pi];
      const toks = text.split(/\s+/).filter(Boolean);
      const a = page[0][0];
      const b = page[page.length - 1][1];
      const step = (b - a) / Math.max(toks.length, 1);
      const repl: Word[] = toks.map((tk, i) => [+(a + i * step).toFixed(3), +(a + (i + 1) * step).toFixed(3), tk]);
      const all = (draft.edits.captions?.length ? draft.edits.captions : data.words).filter((w) => !(w[0] >= a - 0.001 && w[1] <= b + 0.001));
      edit({ captions: [...all, ...repl].sort((x, y) => x[0] - y[0]) });
    };
    return (
      <div className="space-y-5">
        <Section title="Style">
          <div className="no-scrollbar -mx-1 flex gap-2 overflow-x-auto px-1 pb-1 lg:grid lg:grid-cols-3 lg:overflow-visible">
            {templates.map((tp) => <div key={tp.id} className="w-28 shrink-0 lg:w-auto"><TemplateSample template={tp} selected={(draft.edits.template ?? "karaoke") === tp.id} onClick={() => edit({ template: tp.id, style: null })} /></div>)}
          </div>
        </Section>
        <EmojiSection data={data} draft={draft} edit={edit} onPayload={onPayload} />
        <Section title="Highlight color">
          <div className="flex gap-2">{SWATCHES.map((c) => <button key={c} aria-label={c} onClick={() => setStyle({ highlight: c })} className={clsx("h-8 w-8 rounded-full border-2", style.highlight === c ? "scale-110 border-brand" : "border-line")} style={{ background: c }} />)}</div>
        </Section>
        <div className="grid grid-cols-2 gap-4">
          <label className="text-xs text-ink-3">Size<input type="range" min={0.035} max={0.09} step={0.002} value={style.size ?? templates.find((x) => x.id === draft.edits.template)?.size ?? 0.058} onChange={(e) => setStyle({ size: +e.target.value })} className="w-full" /></label>
          <label className="text-xs text-ink-3">Position<input type="range" min={0.35} max={0.88} step={0.01} value={style.pos ?? templates.find((x) => x.id === draft.edits.template)?.pos ?? 0.7} onChange={(e) => setStyle({ pos: +e.target.value })} className="w-full" /></label>
        </div>
        <Section title="Words per line">
          <Segmented value={String(style.words ?? "")} onChange={(v) => setStyle({ words: v ? +v : undefined })} options={[{ value: "", label: "Auto" }, { value: "1", label: "1" }, { value: "2", label: "2" }, { value: "3", label: "3" }, { value: "5", label: "5" }]} />
        </Section>
        {data.ai && (
          <Section title="Translate captions">
            <div className="flex gap-2">
              <Select value={lang} onChange={(e) => setLang(e.target.value)}>
                {[...LANGS.filter(([v]) => v !== "auto"), ["hinglish", "Hinglish (Roman)"] as [string, string]].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </Select>
              <Button variant="secondary" loading={busy === "tr"} onClick={() => run("tr", async () => onPayload(await api<Payload>(`/api/clips/${clip.id}/translate`, { method: "POST", json: { lang } })))}>
                <Translate className="h-4 w-4" /> Go
              </Button>
            </div>
          </Section>
        )}
        <Section title="Edit text" right={draft.edits.captions ? <button onClick={() => edit({ captions: null, caption_lang: undefined })} className="text-xs text-ink-2">Reset</button> : null}>
          <div className="space-y-1.5">
            {pages.map((p, i) => <CaptionRow key={`${p[0][0]}-${i}`} time={p[0][0] - draft.start} text={p.map((w) => w[2]).join(" ")} onCommit={(tx) => editPage(i, tx)} />)}
          </div>
        </Section>
      </div>
    );
  }
  if (tool === "cut") {
    const removed = cuts.reduce((s, [a, b]) => s + (b - a), 0);
    return (
      <div className="space-y-4">
        <div className="depth grid grid-cols-2 gap-3 rounded-2xl p-3 text-center">
          <div><div className="tabular text-2xl font-extrabold">{data.strong_fillers.length}</div><div className="text-xs text-ink-3">filler words</div></div>
          <div><div className="tabular text-2xl font-extrabold text-brand">{removed.toFixed(1)}s</div><div className="text-xs text-ink-3">removed</div></div>
        </div>
        <Switch checked={!!draft.edits.remove_fillers} onChange={(v) => edit({ remove_fillers: v })} label="Remove filler words" hint='"um", "uh", "hmm"…' />
        {draft.edits.remove_fillers && <Switch checked={!!draft.edits.aggressive_fillers} onChange={(v) => edit({ aggressive_fillers: v })} label="Also verbal habits" hint='"basically", "actually", "matlab", "you know"…' />}
        <Switch checked={!!draft.edits.remove_silences} onChange={(v) => edit({ remove_silences: v })} label="Tighten pauses" hint="Cuts silences for a faster pace" />
        {draft.edits.remove_silences && (
          <Segmented value={String(draft.edits.silence_gap ?? 0.7)} onChange={(v) => edit({ silence_gap: +v })} options={[{ value: "0.4", label: "Aggressive" }, { value: "0.7", label: "Normal" }, { value: "1", label: "Gentle" }]} />
        )}
        <div className={clsx("rounded-2xl border p-3 text-sm", cutMode ? "border-red-500/40 bg-red-500/8" : "border-line")}>
          <Switch checked={cutMode} onChange={setCutMode} label="Cut words by tapping" hint="Tap words in the timeline under the video to remove them" />
          {(draft.edits.cuts?.length ?? 0) > 0 && <button onClick={() => edit({ cuts: [] })} className="mt-2 text-xs text-ink-2 underline">Restore {draft.edits.cuts!.length} manual cuts</button>}
        </div>
      </div>
    );
  }
  if (tool === "trim") return <TrimPanel data={data} draft={draft} onChange={(s, e) => update({ start: s, end: e })} />;
  if (tool === "layout") {
    return (
      <div className="space-y-5">
        <Section title="Aspect ratio">
          <Segmented value={draft.edits.aspect ?? "9:16"} onChange={(v) => edit({ aspect: v })} options={[{ value: "9:16", label: "9:16" }, { value: "1:1", label: "1:1" }, { value: "4:5", label: "4:5" }, { value: "16:9", label: "16:9" }]} />
        </Section>
        <Section title="Framing">
          <div className="grid grid-cols-2 gap-2">
            {([["auto", "AI director", "Cuts to whoever talks, split screen for back-and-forth, full frame for slides", true],
              ["track", "Follow speaker", "Smooth camera on the person talking", false],
              ["split", "Split screen", "Two people stacked, always", false],
              ["fit", "Fit + blur", "Whole frame, blurred background", false],
              ["center", "Center", "Fixed centre crop", false]] as const).map(([v, l, dsc, wide]) => (
              <button key={v} onClick={() => edit({ layout: v })} className={clsx("depth rounded-2xl p-3 text-left transition", wide && "col-span-2", (draft.edits.layout ?? "auto") === v && "ring-grad")}>
                <div className="flex items-center gap-1.5 text-sm font-semibold">{v === "auto" && <Sparkle weight="fill" className="h-4 w-4 text-brand" />}{l}{v === "auto" && <Badge tone="brand">Recommended</Badge>}</div>
                <div className="text-[11px] text-ink-3">{dsc}</div>
              </button>
            ))}
          </div>
          <p className="text-xs text-ink-3">Faces are tracked and the person talking stays in frame. The preview shows the planned framing{data.project.source_type === "youtube" ? " once the 9:16 preview is ready" : ""}.</p>
          {clip.ai?.reframe && (
            <div className="depth rounded-2xl p-3 text-xs text-ink-2">
              <div className="mb-1 font-semibold text-ink">Last export</div>
              {Object.entries(clip.ai.reframe.seconds).map(([k, v]) => <span key={k} className="mr-3">{k === "crop" ? "Speaker shots" : k === "split" ? "Split screen" : "Full frame"}: <b className="tabular">{v}s</b></span>)}
              {!!clip.ai.reframe.people && <span>· {clip.ai.reframe.people} {clip.ai.reframe.people === 1 ? "person" : "people"} tracked</span>}
              {!!clip.ai.reframe.voices && <div className="mt-1">{clip.ai.reframe.voices} voices heard, {clip.ai.reframe.voices_linked ?? 0} matched to faces{clip.ai.reframe.off_camera ? ` · ${clip.ai.reframe.off_camera}s off-camera (wide shot)` : ""}</div>}
            </div>
          )}
        </Section>
      </div>
    );
  }
  if (tool === "broll") return <BrollPanel data={data} draft={draft} edit={edit} onPayload={onPayload} />;
  if (tool === "dub") return <DubPanel data={data} draft={draft} edit={edit} />;
  if (tool === "hook") {
    return (
      <div className="space-y-4">
        <Switch checked={draft.edits.show_hook ?? true} onChange={(v) => edit({ show_hook: v })} label="Show hook title" hint="Big text in the first 3 seconds stops the scroll" />
        <Textarea rows={2} maxLength={80} value={draft.edits.hook_text ?? clip.hook} onChange={(e) => edit({ hook_text: e.target.value })} placeholder="e.g. Nobody tells you this about money" />
        {data.ai && (
          <Button variant="secondary" size="sm" loading={busy === "hooks"} onClick={() => run("hooks", async () => setHooks((await api<{ hooks: string[] }>(`/api/clips/${clip.id}/hooks`, { method: "POST" })).hooks))}>
            <MagicWand weight="fill" className="h-4 w-4 text-brand" /> Suggest hooks
          </Button>
        )}
        <div className="flex flex-wrap gap-1.5">{hooks.map((h) => <Chip key={h} active={draft.edits.hook_text === h} onClick={() => edit({ hook_text: h, show_hook: true })}>{h}</Chip>)}</div>
      </div>
    );
  }
  if (tool === "cover") {
    return (
      <div className="space-y-3">
        {clip.cover?.url ? (
          <div className="flex gap-3">
            <img src={clip.cover.url} alt="" className="aspect-[9/16] w-24 rounded-xl object-cover shadow-lg" />
            {clip.cover.url_wide && <img src={clip.cover.url_wide} alt="" className="aspect-video w-40 self-start rounded-xl object-cover shadow-lg" />}
          </div>
        ) : <p className="text-sm text-ink-2">Make a scroll-stopping cover for Reels and a YouTube thumbnail — AI picks your best frames.</p>}
        <Button onClick={() => setCoverOpen(true)}><ImageIcon className="h-4 w-4" /> {clip.cover?.url ? "Edit cover" : "Create cover"}</Button>
        <CoverMaker clip={clip} open={coverOpen} onClose={() => setCoverOpen(false)} ai={data.ai} onSaved={() => qc.invalidateQueries({ queryKey: ["clip", clip.id] })} />
      </div>
    );
  }
  if (tool === "brand") return <BrandPanel data={data} draft={draft} edit={edit} />;
  return (
    <div className="space-y-5">
      <PostPanel data={data} draft={draft} update={update} onSchedule={() => setSchedOpen(true)} />
      <ScheduleSheet clip={{ ...clip, caption_text: draft.caption_text }} open={schedOpen} onClose={() => setSchedOpen(false)} />
    </div>
  );
}

const DUB_LANGS: [string, string][] = [["hi", "Hindi"], ["hinglish", "Hinglish"], ["en", "English"], ["ta", "Tamil"], ["te", "Telugu"],
  ["bn", "Bengali"], ["mr", "Marathi"], ["gu", "Gujarati"], ["kn", "Kannada"], ["ml", "Malayalam"], ["pa", "Punjabi"], ["ur", "Urdu"],
  ["es", "Spanish"], ["pt", "Portuguese"], ["fr", "French"], ["de", "German"], ["ar", "Arabic"], ["id", "Indonesian"]];

function DubPanel({ data, draft, edit }: { data: Payload; draft: Draft; edit: (p: Partial<ClipEdits>) => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const dub = data.clip.dub ?? {};
  const [lang, setLang] = useState(dub.lang ?? (data.project.language === "hi" ? "en" : "hi"));
  const [voice, setVoice] = useState(dub.voice ?? "");
  const [mode, setMode] = useState<"duck" | "replace">(dub.mode ?? "duck");
  const [clone, setClone] = useState(!!dub.clone);
  const voices = useQuery({ queryKey: ["dub-voices", lang], queryFn: () => api<{ provider: string; voices: { id: string; name: string; gender: string }[]; clone: boolean; translate: boolean }>(`/api/dub/voices?lang=${lang}`) });
  const start = useMutation({
    mutationFn: () => api(`/api/clips/${data.clip.id}/dub`, { method: "POST", json: { lang, voice, mode, clone } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["clip", data.clip.id] }),
    onError: (e) => toast((e as Error).message, "error"),
  });
  const running = dub.status === "running" || start.isPending;
  const v = voices.data;
  return (
    <div className="space-y-4">
      <p className="text-sm text-ink-2">Translate and re-voice this clip with AI — reach Hindi, Tamil, Telugu or global audiences. Captions switch to the new language.</p>
      <div className="grid grid-cols-2 gap-2">
        <label className="text-xs text-ink-3">Language
          <Select value={lang} onChange={(e) => { setLang(e.target.value); setVoice(""); }} className="mt-1" aria-label="Dub language">
            {DUB_LANGS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </Select>
        </label>
        <label className="text-xs text-ink-3">Voice
          <Select value={voice} onChange={(e) => setVoice(e.target.value)} className="mt-1" aria-label="Dub voice" disabled={!v?.voices.length}>
            <option value="">Auto</option>
            {v?.voices.map((x) => <option key={x.id} value={x.id}>{x.name}{x.gender ? ` · ${x.gender}` : ""}</option>)}
          </Select>
        </label>
      </div>
      <Segmented value={mode} onChange={setMode} options={[{ value: "duck", label: "Voice-over (keep music)" }, { value: "replace", label: "Replace audio" }]} />
      {v?.clone && <Switch checked={clone} onChange={setClone} label="Use my own voice" hint="Clones the speaker's voice from this video (ElevenLabs)" />}
      {v && !v.provider && <p className="text-xs text-amber-600 dark:text-amber-300">No voice is configured for this language yet.</p>}
      {v && v.provider && !v.translate && <p className="text-xs text-amber-600 dark:text-amber-300">Dubbing needs the AI translator (GROQ_API_KEY).</p>}
      <Button className="w-full" loading={running} disabled={!v?.provider} onClick={() => start.mutate()}>
        <Translate className="h-4 w-4" /> {running ? "Dubbing…" : dub.status === "done" ? "Dub again" : "Dub this clip"}
      </Button>
      {dub.status === "failed" && <p className="text-sm text-red-500">{dub.error}</p>}
      {dub.status === "done" && (
        <div className="space-y-3" data-testid="dub-result">
          {dub.stale && <p className="text-xs text-amber-600 dark:text-amber-300">You trimmed the clip after dubbing — dub again to match.</p>}
          <Switch checked={!!draft.edits.dub_on} onChange={(on) => edit({ dub_on: on })} label={`Use ${DUB_LANGS.find(([k]) => k === dub.lang)?.[1] ?? dub.lang} dub`} hint={`Voice by ${dub.provider}${dub.mode === "replace" ? " · original audio removed" : " · original audio quietly underneath"}`} />
          <div className="max-h-56 space-y-1.5 overflow-y-auto">
            {dub.lines?.map((l, i) => (
              <div key={i} className="rounded-xl bg-surface-2 p-2 text-sm">
                <div className="text-[11px] text-ink-3"><span className="tabular">{fmtTime(l.t)}</span> · {l.src}</div>
                <div className="font-medium">{l.text}</div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function EmojiSection({ data, draft, edit, onPayload }: { data: Payload; draft: Draft; edit: (p: Partial<ClipEdits>) => void; onPayload: (p: Payload) => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const list = draft.edits.emojis ?? [];
  const suggest = async () => {
    setBusy(true);
    try {
      await api(`/api/clips/${data.clip.id}/emojis/suggest`, { method: "POST" });
      onPayload(await api<Payload>(`/api/clips/${data.clip.id}`));
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Section title="Animated emoji" right={draft.edits.emoji_on ? <button onClick={suggest} className="text-xs font-semibold text-brand">{busy ? "…" : "Re-suggest"}</button> : null}>
      <Switch checked={!!draft.edits.emoji_on} onChange={(v) => (v && !list.length ? suggest() : edit({ emoji_on: v }))}
        label="Pop-in emoji" hint="AI adds an emoji on words with emotion — 🔥 💰 🤯" />
      {draft.edits.emoji_on && list.length > 0 && (
        <div className="flex flex-wrap gap-1.5" data-testid="emoji-list">
          {list.map((x, i) => (
            <span key={`${x.t}-${i}`} className="inline-flex items-center gap-1 rounded-full bg-surface-2 py-0.5 pl-2 pr-1 text-sm">
              <span>{x.e}</span><span className="tabular text-[11px] text-ink-3">{fmtTime(x.t)}</span>{x.word && <span className="text-xs text-ink-2">{x.word}</span>}
              <button aria-label="Remove emoji" onClick={() => edit({ emojis: list.filter((_, j) => j !== i) })} className="rounded-full px-1 text-ink-3 hover:bg-surface-3">×</button>
            </span>
          ))}
        </div>
      )}
    </Section>
  );
}

function BrollPanel({ data, draft, edit, onPayload }: { data: Payload; draft: Draft; edit: (p: Partial<ClipEdits>) => void; onPayload: (p: Payload) => void }) {
  const toast = useToast();
  const items = draft.edits.broll ?? [];
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState<Record<number, string>>({});
  const [searching, setSearching] = useState<number | null>(null);
  const setItem = (i: number, p: Partial<BrollItem>) => edit({ broll: items.map((b, j) => (j === i ? { ...b, ...p } : b)) });
  const suggest = async () => {
    setBusy(true);
    try {
      await api(`/api/clips/${data.clip.id}/broll/suggest`, { method: "POST" });
      onPayload(await api<Payload>(`/api/clips/${data.clip.id}`));
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };
  const search = async (i: number) => {
    const query = (q[i] ?? items[i].query).trim();
    if (query.length < 2) return;
    setSearching(i);
    try {
      const r = await api<{ options: BrollOption[] }>(`/api/clips/${data.clip.id}/broll/search`, { method: "POST", json: { query } });
      if (!r.options.length) toast("Nothing found — try other words", "error");
      else setItem(i, { query, options: r.options, pick: r.options[0] });
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setSearching(null);
    }
  };
  return (
    <div className="space-y-4">
      <p className="text-sm text-ink-2">AI finds moments where a visual makes your words hit harder and adds matching stock footage. Captions stay on top.</p>
      <Button onClick={suggest} loading={busy} variant={items.length ? "secondary" : "primary"}>
        <MagicWand weight="fill" className="h-4 w-4" /> {items.length ? "Suggest again" : "Add AI B-roll"}
      </Button>
      {items.map((b, i) => (
        <div key={i} className={clsx("depth space-y-2 rounded-2xl p-3 transition", !b.on && "opacity-55")}>
          <div className="flex items-center gap-2">
            <span className="tabular rounded-md bg-surface-3 px-1.5 py-0.5 text-[11px] font-semibold">{fmtTime(b.t)}</span>
            <span className="min-w-0 flex-1 truncate text-sm font-semibold">{b.query}</span>
            <Switch checked={b.on} onChange={(v) => setItem(i, { on: v })} />
          </div>
          {b.why && <p className="text-xs text-ink-3">{b.why}</p>}
          <div className="no-scrollbar flex gap-1.5 overflow-x-auto">
            {b.options.map((o) => (
              <button key={o.id} onClick={() => setItem(i, { pick: o, on: true })} aria-label="Use this footage"
                className={clsx("relative aspect-[9/16] w-14 shrink-0 overflow-hidden rounded-lg", o.id === b.pick.id ? "ring-2 ring-brand" : "opacity-70")}>
                {o.thumb ? <img src={o.thumb} alt="" className="h-full w-full object-cover" loading="lazy" /> : <span className="grad-brand block h-full w-full" />}
              </button>
            ))}
          </div>
          <div className="flex gap-1.5">
            <input value={q[i] ?? b.query} onChange={(e) => setQ({ ...q, [i]: e.target.value })} onKeyDown={(e) => e.key === "Enter" && search(i)}
              className="h-9 min-w-0 flex-1 rounded-lg border border-line bg-surface-2 px-2.5 text-sm outline-none focus:border-brand" aria-label="Search footage" />
            <Button size="sm" variant="secondary" loading={searching === i} onClick={() => search(i)} aria-label="Search"><MagnifyingGlass className="h-4 w-4" /></Button>
          </div>
          <div className="flex items-center gap-3 text-[11px] text-ink-3">
            <label className="flex items-center gap-1">Length<input type="range" min={1.5} max={4} step={0.5} value={b.dur} onChange={(e) => setItem(i, { dur: +e.target.value })} /></label>
            <span className="tabular">{b.dur}s</span>
            <span className="ml-auto truncate">{b.pick.credit}</span>
          </div>
        </div>
      ))}
    </div>
  );
}

function BrandPanel({ data, draft, edit }: { data: Payload; draft: Draft; edit: (p: Partial<ClipEdits>) => void }) {
  const { data: kits } = useKits();
  const kit = kits?.find((k) => k.id === data.project.brand_kit_id);
  const pb = draft.edits.progress_bar ?? { on: !!kit?.progress_bar?.on, color: kit?.progress_bar?.color ?? "#FFFFFF" };
  return (
    <div className="space-y-4">
      {kit ? (
        <div className="depth flex items-center gap-3 rounded-2xl p-3">
          {kit.logo.url ? <img src={kit.logo.url} alt="" className="h-10 w-10 rounded-lg bg-surface-2 object-contain" /> : <Palette className="h-8 w-8 text-brand" weight="duotone" />}
          <div className="flex-1"><div className="text-sm font-semibold">{kit.name}</div><div className="text-xs text-ink-3">Logo, colors, font{kit.cta.text ? ", CTA" : ""}{kit.intro_url ? ", intro" : ""}{kit.outro_url ? ", outro" : ""}</div></div>
          <Switch checked={draft.edits.brand !== false} onChange={(v) => edit({ brand: v })} />
        </div>
      ) : (
        <p className="text-sm text-ink-2">No brand kit on this project. <Link to="/brand" className="font-semibold text-brand">Create a brand kit</Link> to add your logo, colors, intro/outro and CTA to every clip.</p>
      )}
      <Switch checked={pb.on} onChange={(v) => edit({ progress_bar: { ...pb, on: v } })} label="Progress bar" hint="Keeps viewers watching till the end" />
      {pb.on && <div className="flex gap-2">{SWATCHES.map((c) => <button key={c} aria-label={c} onClick={() => edit({ progress_bar: { on: true, color: c } })} className={clsx("h-8 w-8 rounded-full border-2", pb.color === c ? "scale-110 border-brand" : "border-line")} style={{ background: c }} />)}</div>}
    </div>
  );
}

function PostPanel({ data, draft, update, onSchedule }: { data: Payload; draft: Draft; update: (p: Partial<Draft>) => void; onSchedule: () => void }) {
  const { clip, project } = data;
  const { workspace } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const [comment, setComment] = useState("");
  const setStatus = useMutation({
    mutationFn: (status: string) => api(`/api/clips/${clip.id}`, { method: "PATCH", json: { status } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["clip", clip.id] }),
  });
  const addComment = useMutation({
    mutationFn: () => api(`/api/clips/${clip.id}/comments`, { method: "POST", json: { text: comment } }),
    onSuccess: () => { setComment(""); qc.invalidateQueries({ queryKey: ["clip", clip.id] }); },
  });
  return (
    <>
      <Section title="Caption">
        <Textarea rows={4} value={draft.caption_text} onChange={(e) => update({ caption_text: e.target.value })} />
        <div className="flex flex-wrap gap-1.5">{clip.hashtags.map((h) => <span key={h} className="rounded-full bg-brand/10 px-2.5 py-1 text-xs font-medium text-brand">{h}</span>)}</div>
        <div className="flex flex-wrap gap-2">
          <CopyCaption clip={{ ...clip, caption_text: draft.caption_text }} />
          <Button variant="secondary" onClick={onSchedule}><CalendarPlus className="h-4 w-4" /> Schedule</Button>
          <Button variant="ghost" onClick={() => downloadAuthed(`/api/clips/${clip.id}/captions.srt`, `${slug(clip.title)}.srt`).catch((e) => toast(e.message, "error"))}><FileArrowDown className="h-4 w-4" /> SRT</Button>
        </div>
      </Section>
      {(clip.reason || clip.ai?.score) && <Section title="Why this clip"><ScoreBreakdown clip={clip} /></Section>}
      {isTeam(workspace) && (
        <>
          <Section title="Status">
            <div className="flex flex-wrap gap-1.5">
              {Object.entries(STATUS_LABEL).map(([k, v]) => <Chip key={k} active={clip.status === k} onClick={() => setStatus.mutate(k)}>{v.label}</Chip>)}
            </div>
            {project.client_id && clip.status === "draft" && <p className="text-xs text-ink-3">Set “In review” to share it in the client's review portal.</p>}
          </Section>
          <Section title={`Comments (${data.comments.length})`}>
            <div className="space-y-2">
              {data.comments.map((c) => (
                <div key={c.id} className={clsx("rounded-2xl p-3 text-sm", c.is_client ? "bg-amber-400/10" : "bg-surface-2")}>
                  <div className="mb-0.5 flex items-center gap-2 text-xs text-ink-3"><b className="text-ink">{c.author}</b>{c.is_client && <Badge tone="warn">Client</Badge>}{c.t !== null && <span>@ {fmtPrecise(c.t)}</span>}<span className="ml-auto">{timeAgo(c.created_at)}</span></div>
                  {c.text}
                </div>
              ))}
              <div className="flex gap-2">
                <input value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Add a comment… (use @ to notify the team)" className="h-10 flex-1 rounded-xl border border-line bg-surface-2 px-3 text-sm outline-none focus:border-brand" />
                <Button size="sm" className="h-10" disabled={!comment.trim()} loading={addComment.isPending} onClick={() => addComment.mutate()}>Send</Button>
              </div>
            </div>
          </Section>
        </>
      )}
    </>
  );
}

function CaptionRow({ time, text, onCommit }: { time: number; text: string; onCommit: (t: string) => void }) {
  const [v, setV] = useState(text);
  useEffect(() => {
    setV(text);
  }, [text]);
  return (
    <div className="flex items-center gap-2">
      <span className="tabular w-10 shrink-0 text-right text-[11px] text-ink-3">{fmtTime(time)}</span>
      <input value={v} onChange={(e) => setV(e.target.value)} onBlur={() => v.trim() && v !== text && onCommit(v)} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
        className="h-9 w-full rounded-lg border border-line bg-surface-2 px-2.5 text-sm outline-none focus:border-brand" />
    </div>
  );
}

function TrimPanel({ data, draft, onChange }: { data: Payload; draft: { start: number; end: number }; onChange: (s: number, e: number) => void }) {
  const [w0, w1] = data.window;
  const [initial] = useState(() => [data.clip.start, data.clip.end] as const);
  const span = Math.max(w1 - w0, 1);
  const pct = (x: number) => ((x - w0) / span) * 100;
  const set = (s: number, e: number) => {
    s = Math.max(w0, Math.min(s, e - 1));
    e = Math.min(w1, Math.max(e, s + 1));
    onChange(+s.toFixed(2), +e.toFixed(2));
  };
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
    <div className="space-y-4">
      <div className="tabular text-center text-3xl font-extrabold">{(draft.end - draft.start).toFixed(1)}s</div>
      <div className="relative h-14 rounded-2xl border border-line bg-surface-2">
        <div className="absolute inset-y-1 rounded-xl border-2 border-brand bg-brand/15 transition-all" style={{ left: `${pct(draft.start)}%`, width: `${pct(draft.end) - pct(draft.start)}%` }} />
        <input type="range" min={w0} max={w1} step={0.1} value={draft.start} aria-label="Clip start" onChange={(e) => set(snapTo(+e.target.value, 0), draft.end)} className="absolute inset-x-0 top-1 w-full" />
        <input type="range" min={w0} max={w1} step={0.1} value={draft.end} aria-label="Clip end" onChange={(e) => set(draft.start, snapTo(+e.target.value, 1))} className="absolute inset-x-0 bottom-1 w-full" />
      </div>
      <div className="grid grid-cols-2 gap-3">
        {(["s", "e"] as const).map((k) => (
          <div key={k} className="depth rounded-2xl p-3">
            <div className="text-xs text-ink-3">{k === "s" ? "Start" : "End"}</div>
            <div className="tabular mt-1 text-lg font-semibold">{fmtPrecise(k === "s" ? draft.start : draft.end)}</div>
            <div className="mt-2 flex gap-1.5">
              <Button size="xs" variant="secondary" className="flex-1" aria-label="Earlier" onClick={() => (k === "s" ? set(draft.start - 0.5, draft.end) : set(draft.start, draft.end - 0.5))}><Minus className="h-3.5 w-3.5" /></Button>
              <Button size="xs" variant="secondary" className="flex-1" aria-label="Later" onClick={() => (k === "s" ? set(draft.start + 0.5, draft.end) : set(draft.start, draft.end + 0.5))}><Plus className="h-3.5 w-3.5" /></Button>
            </div>
          </div>
        ))}
      </div>
      <Button variant="ghost" size="sm" onClick={() => onChange(initial[0], initial[1])}>Undo trim changes</Button>
    </div>
  );
}
