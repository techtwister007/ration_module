import { AiTags, ScoreBreakdown } from "../components/AiScore";
import {
  ArrowCounterClockwise, ArrowLeft, CheckSquare, Copy, DownloadSimple, FileArrowDown, FileText, FilmStrip, MagicWand,
  MagnifyingGlass, PaperPlaneTilt, PencilSimple, Play, Square, ThumbsDown, ThumbsUp, UploadSimple, WarningCircle,
} from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ExportBlock } from "../components/ClipActions";
import { ProcessingAnimation } from "../components/Processing";
import { Thumb } from "../components/ProjectCard";
import { Badge, Button, Card, Empty, Segmented, Select, Skeleton, useToast } from "../components/ui";
import { api, ApiError, downloadAuthed } from "../lib/api";
import { isTeam, useAuth } from "../lib/auth";
import { fmtDuration, fmtTime, scoreColor, slug } from "../lib/format";
import { openUpgrade, useCountUp, useMediaQuery } from "../lib/hooks";
import { BulkBar, ClipTable, PreviewDrawer, useSelection } from "../components/ClipTable";
import type { Clip, Project } from "../lib/types";
import { copyText } from "../lib/clipboard";

export const STATUS_LABEL: Record<string, { label: string; tone: "neutral" | "brand" | "ok" | "warn" | "bad" }> = {
  draft: { label: "Draft", tone: "neutral" }, review: { label: "In review", tone: "brand" }, changes: { label: "Changes asked", tone: "warn" },
  approved: { label: "Approved", tone: "ok" }, scheduled: { label: "Scheduled", tone: "brand" }, posted: { label: "Posted", tone: "ok" },
};

export function useProject(id: string) {
  return useQuery({
    queryKey: ["project", id],
    queryFn: () => api<{ project: Project }>(`/api/projects/${id}`).then((r) => r.project),
    refetchInterval: (q) => {
      const p = q.state.data;
      if (!p) return false;
      const busy = p.status === "queued" || p.status === "processing" || p.repurpose?.status === "running" ||
        p.clips?.some((c) => c.export_status === "queued" || c.export_status === "rendering");
      return busy ? 4000 : false; // SSE does the fast path; this is a fallback
    },
  });
}

export default function ProjectPage() {
  const { id = "" } = useParams();
  const [sp, setSp] = useSearchParams();
  const tab = (sp.get("tab") as "clips" | "repurpose" | "transcript") || "clips";
  const { data: p, isLoading, error } = useProject(id);
  const [sort, setSort] = useState<"score" | "time">("score");
  const [q, setQ] = useState("");
  const [selecting, setSelecting] = useState(false);
  const mdUp = useMediaQuery("(min-width: 768px)");
  const [view, setView] = useState<"grid" | "list">(() => {
    try {
      return (localStorage.getItem("ck_view") as "grid" | "list") || (window.innerWidth >= 1024 ? "list" : "grid");
    } catch {
      return "grid";
    }
  });
  const [drawer, setDrawer] = useState<string | null>(null);
  const toast = useToast();

  const clips = useMemo(() => {
    let c = [...(p?.clips ?? [])];
    if (q.trim()) c = c.filter((x) => (x.title + " " + x.reason).toLowerCase().includes(q.toLowerCase()));
    c.sort((a, b) => (sort === "score" ? b.score - a.score : a.start - b.start));
    return c;
  }, [p?.clips, sort, q]);

  const { sel, setSel, toggle } = useSelection(clips.map((c) => c.id));

  if (isLoading) return <div className="space-y-4"><Skeleton className="h-10 w-2/3" /><div className="grid gap-4 sm:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-96" />)}</div></div>;
  if (error || !p) return <Empty icon={<WarningCircle className="h-8 w-8" />} title="Project not found" action={<Link to="/projects"><Button variant="secondary">Back to projects</Button></Link>} />;
  const exported = (p.clips ?? []).filter((c) => c.export_status === "done").length;

  return (
    <div className="space-y-6">
      <div className="anim-rise flex items-start gap-3">
        <Link to="/projects" viewTransition className="mt-1 rounded-full p-2 text-ink-2 hover:bg-surface-2" aria-label="Back"><ArrowLeft className="h-5 w-5" /></Link>
        <div className="min-w-0 flex-1">
          <h1 className="line-clamp-2 text-xl font-extrabold leading-snug tracking-tight sm:text-2xl">{p.title}</h1>
          <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-ink-3">
            {p.channel && <span>{p.channel}</span>}
            {p.duration_s > 0 && <span>{fmtDuration(p.duration_s)}</span>}
            {p.language && p.language !== "auto" && <span className="uppercase">{p.language}</span>}
            {p.transcript_source && <span>Transcript: {p.transcript_source === "captions" ? "YouTube captions" : "AI speech-to-text"}</span>}
          </div>
        </div>
      </div>

      {(p.status === "queued" || p.status === "processing") && (
        <Card className="anim-rise mx-auto max-w-xl p-6">
          <ProcessingAnimation stage={p.stage} progress={p.progress} queued={p.status === "queued"} />
          <p className="mt-4 text-center text-xs text-ink-3">Usually 1–3 minutes. You can leave — we'll notify you.</p>
        </Card>
      )}
      {p.status === "failed" && <Failed p={p} />}

      {p.status === "ready" && (
        <>
          <Segmented value={tab} onChange={(v) => setSp(v === "clips" ? {} : { tab: v })} className="max-w-sm"
            options={[{ value: "clips", label: `Clips (${p.clips?.length ?? 0})` }, { value: "repurpose", label: "Repurpose" }, { value: "transcript", label: "Transcript" }]} />
          {tab === "clips" && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <label className="flex h-10 flex-1 items-center gap-2 rounded-xl border border-line bg-surface-2 px-3 text-sm sm:max-w-xs">
                  <MagnifyingGlass className="h-4 w-4 text-ink-3" />
                  <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search clips" className="w-full bg-transparent outline-none" />
                </label>
                <Select value={sort} onChange={(e) => setSort(e.target.value as "score" | "time")} className="h-10 w-auto!">
                  <option value="score">Viral score</option>
                  <option value="time">Timeline</option>
                </Select>
                {mdUp && (
                  <Segmented value={view} onChange={(v) => { setView(v); try { localStorage.setItem("ck_view", v); } catch { /* ignore */ } }} className="w-44"
                    options={[{ value: "grid", label: "Cards" }, { value: "list", label: "Table" }]} />
                )}
                {!mdUp && (
                  <Button size="sm" variant="secondary" className="h-10" onClick={() => { setSelecting(!selecting); setSel([]); }}>
                    <CheckSquare className="h-4 w-4" /> {selecting ? "Cancel" : "Select"}
                  </Button>
                )}
                {exported > 0 && (
                  <Button size="sm" variant="secondary" className="h-10" onClick={() => downloadAuthed(`/api/projects/${p.id}/zip`, `${slug(p.title)}.zip`).catch((e) => toast(e.message, "error"))}>
                    <DownloadSimple className="h-4 w-4" /> ZIP ({exported})
                  </Button>
                )}
                {mdUp && <span className="ml-auto hidden text-xs text-ink-3 xl:block">Tip: Shift-click to select a range · ⌘A selects all</span>}
              </div>
              {mdUp && view === "list" ? (
                <div className={clsx("transition-[padding] duration-300", drawer && "lg:pr-[380px]")}>
                  <ClipTable clips={clips} project={p} sel={sel} toggle={toggle} onOpen={(c) => setDrawer(c.id)} active={drawer ?? undefined} />
                </div>
              ) : (
                <div className="stagger grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
                  {clips.map((c, i) => (
                    <ClipCard key={c.id} clip={c} project={p} rank={i + 1} selecting={selecting || (mdUp && sel.length > 0)} selected={sel.includes(c.id)}
                      onSelect={(shift) => toggle(c.id, shift)} />
                  ))}
                </div>
              )}
              {(mdUp || selecting) && <BulkBar sel={sel} clips={clips} projectId={p.id} onClear={() => { setSel([]); setSelecting(false); }} />}
              {mdUp && view === "list" && <PreviewDrawer clip={clips.find((c) => c.id === drawer) ?? null} project={p} onClose={() => setDrawer(null)} />}
            </>
          )}
          {tab === "repurpose" && <RepurposeTab p={p} />}
          {tab === "transcript" && <TranscriptTab p={p} />}
        </>
      )}
    </div>
  );
}

function Failed({ p }: { p: Project }) {
  const qc = useQueryClient();
  const toast = useToast();
  const nav = useNavigate();
  const { refresh } = useAuth();
  const retry = useMutation({
    mutationFn: () => api(`/api/projects/${p.id}/retry`, { method: "POST" }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["project", p.id] }); refresh(); },
    onError: (e) => (e instanceof ApiError && e.status === 402 ? openUpgrade(e.message) : toast((e as Error).message, "error")),
  });
  return (
    <Card className="anim-rise mx-auto max-w-xl border-red-500/30 p-6 text-center">
      <WarningCircle weight="duotone" className="mx-auto h-10 w-10 text-red-500" />
      <div className="mt-3 font-semibold">We couldn't process this video</div>
      <p className="mt-1 text-sm text-ink-2">{p.error}</p>
      <p className="mt-1 text-xs text-ink-3">Your video credit was refunded.</p>
      <div className="mt-5 flex flex-col justify-center gap-2 sm:flex-row">
        <Button variant="secondary" onClick={() => retry.mutate()} loading={retry.isPending}><ArrowCounterClockwise className="h-4 w-4" /> Try again</Button>
        {p.source_type === "youtube" && (
          <Button onClick={() => nav("/", { state: { focus: Date.now() } })}><UploadSimple className="h-4 w-4" /> Upload the file instead</Button>
        )}
      </div>
    </Card>
  );
}

export function ScoreBadge({ score, className }: { score: number; className?: string }) {
  const v = useCountUp(score / 10);
  return (
    <div className={clsx("flex items-baseline gap-0.5 rounded-xl bg-black/70 px-2 py-1 font-extrabold leading-none text-white shadow-lg", className)}>
      <span className={clsx("tabular text-lg", scoreColor(score))}>{v.toFixed(1)}</span>
      <span className="text-[10px] text-white/50">/10</span>
    </div>
  );
}

function ClipCard({ clip, project, rank, selecting, selected, onSelect }: { clip: Clip; project: Project; rank: number; selecting: boolean; selected: boolean; onSelect: (shift: boolean) => void }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const { workspace } = useAuth();
  const [open, setOpen] = useState(false);
  const [playing, setPlaying] = useState(false);
  const patch = useMutation({
    mutationFn: (body: Record<string, unknown>) => api(`/api/clips/${clip.id}`, { method: "PATCH", json: body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["project", project.id] }),
  });
  const done = clip.export_status === "done" && clip.video_url;
  const thumb = clip.cover?.url || (project.video_id ? `https://i.ytimg.com/vi/${project.video_id}/hqdefault.jpg` : project.thumbnail_url);
  const st = STATUS_LABEL[clip.status];

  return (
    <article className={clsx("group/card tilt depth relative flex overflow-hidden rounded-3xl sm:flex-col", selected && "ring-2 ring-brand")}>
      {!selecting && (
        <button onClick={(e) => onSelect(e.shiftKey)} aria-label="Select clip"
          className="absolute right-2.5 top-11 z-10 hidden rounded-lg bg-black/55 p-1 text-white opacity-0 transition group-hover/card:opacity-100 md:block">
          <Square className="h-5 w-5" />
        </button>
      )}
      {selecting && (
        <button onClick={(e) => onSelect(e.shiftKey)} className="absolute inset-0 z-20" aria-label="Select clip">
          <span className="absolute right-3 top-3 text-brand">{selected ? <CheckSquare weight="fill" className="h-7 w-7" /> : <Square className="h-7 w-7 text-white" />}</span>
        </button>
      )}
      <div className="relative aspect-[9/16] w-36 shrink-0 overflow-hidden bg-black sm:mx-auto sm:max-h-[520px] sm:w-full">
        {done && playing ? (
          <video src={clip.video_url} poster={clip.thumb_url} controls autoPlay playsInline className="h-full w-full object-contain" />
        ) : (
          <button className="group absolute inset-0" onClick={() => (done ? setPlaying(true) : nav(`/clips/${clip.id}`, { viewTransition: true }))} aria-label="Play clip">
            {done && clip.thumb_url ? (
              <Thumb src={clip.thumb_url} className="h-full w-full object-cover" />
            ) : (
              <>
                <Thumb src={thumb} className="absolute inset-0 h-full w-full scale-110 object-cover opacity-40 blur-md" />
                <Thumb src={thumb} className="absolute inset-x-0 top-1/2 w-full -translate-y-1/2 object-cover" />
              </>
            )}
            <span className="absolute inset-0 m-auto flex h-12 w-12 items-center justify-center rounded-full bg-white/90 text-black shadow-xl transition group-hover:scale-110 group-active:scale-95 sm:h-14 sm:w-14">
              <Play weight="fill" className="ml-0.5 h-5 w-5 sm:h-6 sm:w-6" />
            </span>
          </button>
        )}
        {!playing && (
          <>
            <ScoreBadge score={clip.score} className="absolute left-2 top-2" />
            <div className="absolute bottom-2 right-2 rounded-lg bg-black/70 px-1.5 py-0.5 text-[11px] font-semibold text-white sm:bottom-auto sm:top-2.5">#{rank} · {fmtDuration(clip.duration)}</div>
          </>
        )}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-2.5 p-3 sm:gap-3 sm:p-4">
        <div>
          <div className="mb-1 flex flex-wrap gap-1">
            {clip.status !== "draft" && <Badge tone={st.tone}>{st.label}</Badge>}
            {clip.export_status === "outdated" && <Badge tone="warn">Edited</Badge>}
          </div>
          <h3 className="line-clamp-3 text-sm font-bold leading-snug sm:text-[15px]">{clip.title}</h3>
          <div className="mt-1 text-xs text-ink-3">{fmtTime(clip.start)} – {fmtTime(clip.end)}</div>
          <AiTags clip={clip} className="mt-1.5" />
        </div>
        {(clip.reason || clip.ai?.verdict) && !open && (
          <button onClick={() => setOpen(true)} className="text-left text-sm text-ink-2" aria-label="Why this clip">
            <span className="line-clamp-2"><MagicWand weight="fill" className="mr-1 inline h-3.5 w-3.5 text-brand" />{clip.ai?.verdict || clip.reason}</span>
            {clip.ai?.hook !== undefined && <span className="mt-0.5 block text-xs font-semibold text-brand">See score breakdown</span>}
          </button>
        )}
        {open && (
          <div className="anim-rise depth rounded-2xl p-3">
            <ScoreBreakdown clip={clip} />
            <button onClick={() => setOpen(false)} className="mt-2 text-xs font-semibold text-ink-3">Hide</button>
          </div>
        )}
        <div className="mt-auto space-y-2">
          <ExportBlock clip={clip} projectId={project.id} />
          <div className="flex items-center gap-0.5">
            <Link to={`/clips/${clip.id}`} className="mr-auto" viewTransition><Button size="sm" variant="ghost"><PencilSimple className="h-4 w-4" /> Edit</Button></Link>
            {isTeam(workspace) && project.client_id && clip.status === "draft" && (
              <Button size="sm" variant="ghost" aria-label="Send for client review" title="Send for client review" onClick={() => patch.mutate({ status: "review" })}><PaperPlaneTilt className="h-4 w-4" /></Button>
            )}
            <Button size="sm" variant="ghost" aria-label="Good clip" onClick={() => patch.mutate({ liked: clip.liked === true ? null : true })}>
              <ThumbsUp className={clsx("h-4 w-4", clip.liked === true && "text-emerald-500")} weight={clip.liked === true ? "fill" : "regular"} />
            </Button>
            <Button size="sm" variant="ghost" aria-label="Bad clip" onClick={() => patch.mutate({ liked: clip.liked === false ? null : false })}>
              <ThumbsDown className={clsx("h-4 w-4", clip.liked === false && "text-red-500")} weight={clip.liked === false ? "fill" : "regular"} />
            </Button>
          </div>
        </div>
      </div>
    </article>
  );
}

function CopyBox({ title, text }: { title: string; text: string }) {
  const toast = useToast();
  return (
    <Card className="p-4">
      <div className="mb-2 flex items-center justify-between">
        <div className="text-sm font-semibold">{title}</div>
        <Button size="xs" variant="ghost" onClick={() => copyText(text).then(() => toast("Copied", "ok"))}><Copy className="h-3.5 w-3.5" /> Copy</Button>
      </div>
      <p className="whitespace-pre-wrap text-sm text-ink-2">{text}</p>
    </Card>
  );
}

function RepurposeTab({ p }: { p: Project }) {
  const qc = useQueryClient();
  const toast = useToast();
  const start = useMutation({
    mutationFn: () => api(`/api/projects/${p.id}/repurpose`, { method: "POST" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["project", p.id] }),
    onError: (e) => toast((e as Error).message, "error"),
  });
  const r = p.repurpose ?? {};
  if (r.status !== "done")
    return (
      <Empty icon={<FileText weight="duotone" className="h-8 w-8" />} title="Turn this video into posts"
        text="Chapters + SEO title & description for YouTube, a LinkedIn post, an X thread, a blog outline and quote lines — written from your transcript."
        action={r.status === "running" ? <div className="flex items-center gap-2 text-sm text-ink-2"><span className="h-2 w-2 animate-ping rounded-full bg-brand" /> Writing…</div>
          : <Button loading={start.isPending} onClick={() => start.mutate()}><MagicWand weight="fill" className="h-4 w-4" /> {r.status === "failed" ? "Try again" : "Generate repurpose pack"}</Button>} />
    );
  const chapters = (r.chapters ?? []).map((c) => `${c.t} ${c.title}`).join("\n");
  return (
    <div className="stagger grid gap-4 md:grid-cols-2">
      {r.seo_title && <CopyBox title="YouTube title" text={r.seo_title} />}
      {chapters && <CopyBox title="Chapters (paste in description)" text={chapters} />}
      {r.seo_description && <CopyBox title="YouTube description" text={r.seo_description} />}
      {r.tags?.length ? <CopyBox title="Tags" text={r.tags.join(", ")} /> : null}
      {r.linkedin_post && <CopyBox title="LinkedIn post" text={r.linkedin_post} />}
      {r.x_thread?.length ? <CopyBox title="X thread" text={r.x_thread.map((tw, i) => `${i + 1}/ ${tw}`).join("\n\n")} /> : null}
      {r.blog_outline && <CopyBox title="Blog outline" text={r.blog_outline} />}
      {r.quotes?.length ? <CopyBox title="Quote cards" text={r.quotes.map((x) => `“${x}”`).join("\n\n")} /> : null}
    </div>
  );
}

function TranscriptTab({ p }: { p: Project }) {
  const toast = useToast();
  const q = useQuery({ queryKey: ["transcript", p.id], queryFn: () => api<{ words: [number, number, string][] }>(`/api/projects/${p.id}/transcript`) });
  const lines = useMemo(() => {
    const out: { t: number; text: string }[] = [];
    let cur: string[] = [];
    let t0 = 0;
    for (const w of q.data?.words ?? []) {
      if (!cur.length) t0 = w[0];
      cur.push(w[2]);
      if (/[.!?।]$/.test(w[2]) && cur.length > 6) {
        out.push({ t: t0, text: cur.join(" ") });
        cur = [];
      }
    }
    if (cur.length) out.push({ t: t0, text: cur.join(" ") });
    return out;
  }, [q.data]);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        {(["srt", "vtt", "txt"] as const).map((f) => (
          <Button key={f} size="sm" variant="secondary" onClick={() => downloadAuthed(`/api/projects/${p.id}/transcript.${f}`, `${slug(p.title)}.${f}`).catch((e) => toast(e.message, "error"))}>
            <FileArrowDown className="h-4 w-4" /> .{f.toUpperCase()}
          </Button>
        ))}
      </div>
      <Card className="max-h-[60vh] space-y-2 overflow-y-auto p-4">
        {!q.data ? <Skeleton className="h-40" /> : lines.map((l, i) => (
          <p key={i} className="text-sm"><span className="tabular mr-2 text-xs text-ink-3">{fmtTime(l.t)}</span>{l.text}</p>
        ))}
      </Card>
      <p className="text-xs text-ink-3"><FilmStrip className="mr-1 inline h-3.5 w-3.5" />Tip: add these as subtitles on your original YouTube video for better reach.</p>
    </div>
  );
}
