import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import {
  AlertTriangle, ArrowLeft, Check, ChevronDown, Clapperboard, FileText, Pencil, Play, RotateCcw, Search,
  ThumbsDown, ThumbsUp, Upload, Wand2,
} from "lucide-react";
import { useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ExportBlock } from "../components/ClipActions";
import { Button, Empty, Progress, Spinner, useToast } from "../components/ui";
import { api, ApiError } from "../lib/api";
import { useAuth } from "../lib/auth";
import { fmtDuration, fmtTime, scoreColor } from "../lib/format";
import { openUpgrade } from "../lib/hooks";
import type { Clip, Project } from "../lib/types";

const STAGES = ["Fetching video details", "Getting transcript", "Finding viral moments", "Preparing clips"];

export function useProject(id: string) {
  return useQuery({
    queryKey: ["project", id],
    queryFn: () => api<{ project: Project }>(`/api/projects/${id}`).then((r) => r.project),
    refetchInterval: (q) => {
      const p = q.state.data;
      if (!p) return false;
      if (p.status === "queued" || p.status === "processing") return 2000;
      if (p.clips?.some((c) => c.export_status === "queued" || c.export_status === "rendering")) return 1500;
      return false;
    },
  });
}

export default function ProjectPage() {
  const { id = "" } = useParams();
  const { data: p, isLoading, error } = useProject(id);
  const [sort, setSort] = useState<"score" | "time">("score");
  const [q, setQ] = useState("");

  const clips = useMemo(() => {
    let c = [...(p?.clips ?? [])];
    if (q.trim()) c = c.filter((x) => (x.title + " " + x.reason).toLowerCase().includes(q.toLowerCase()));
    c.sort((a, b) => (sort === "score" ? b.score - a.score : a.start - b.start));
    return c;
  }, [p?.clips, sort, q]);

  if (isLoading) return <div className="flex justify-center py-20"><Spinner className="h-7 w-7" /></div>;
  if (error || !p) return <Empty icon={<AlertTriangle className="h-8 w-8" />} title="Project not found" action={<Link to="/projects"><Button variant="secondary">Back to projects</Button></Link>} />;

  return (
    <div className="space-y-6">
      <div className="flex items-start gap-3">
        <Link to="/projects" className="mt-1 rounded-full p-2 text-ink-2 hover:bg-surface-2" aria-label="Back">
          <ArrowLeft className="h-5 w-5" />
        </Link>
        <div className="min-w-0 flex-1">
          <h1 className="line-clamp-2 text-xl font-bold leading-snug sm:text-2xl">{p.title}</h1>
          <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-ink-3">
            {p.channel && <span>{p.channel}</span>}
            {p.duration_s > 0 && <span>{fmtDuration(p.duration_s)}</span>}
            {p.language && p.language !== "auto" && <span className="uppercase">{p.language}</span>}
            {p.transcript_source && <span>Transcript: {p.transcript_source === "captions" ? "YouTube captions" : "AI speech-to-text"}</span>}
          </div>
        </div>
      </div>

      {(p.status === "queued" || p.status === "processing") && <Processing p={p} />}
      {p.status === "failed" && <Failed p={p} />}

      {p.status === "ready" && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <div className="mr-auto flex items-center gap-2 text-sm font-semibold">
              <Clapperboard className="h-4 w-4 text-violet-300" /> {p.clips?.length ?? 0} clips
            </div>
            <label className="flex h-9 items-center gap-2 rounded-xl border border-line bg-surface-2 px-3 text-sm">
              <Search className="h-4 w-4 text-ink-3" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" className="w-24 bg-transparent outline-none sm:w-40" />
            </label>
            <div className="relative">
              <select
                value={sort}
                onChange={(e) => setSort(e.target.value as "score" | "time")}
                className="h-9 appearance-none rounded-xl border border-line bg-surface-2 pl-3 pr-8 text-sm outline-none"
              >
                <option value="score">Sort: Viral score</option>
                <option value="time">Sort: Timeline</option>
              </select>
              <ChevronDown className="pointer-events-none absolute right-2.5 top-2.5 h-4 w-4 text-ink-3" />
            </div>
          </div>
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {clips.map((c, i) => (
              <ClipCard key={c.id} clip={c} project={p} rank={i + 1} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function Processing({ p }: { p: Project }) {
  const idx = Math.max(0, STAGES.indexOf(p.stage));
  return (
    <div className="mx-auto max-w-xl rounded-3xl border border-line bg-surface p-6">
      <div className="flex items-center gap-4">
        <SafeImg src={p.thumbnail_url} className="aspect-video w-28 rounded-xl bg-surface-2 object-cover" />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold">{p.status === "queued" ? "In queue…" : p.stage}</div>
          <Progress value={p.progress} className="mt-2" />
          <div className="mt-1 text-xs text-ink-3">Usually takes 1–3 minutes. You can leave this page — we'll keep working.</div>
        </div>
      </div>
      <ol className="mt-6 space-y-3">
        {STAGES.map((s, i) => (
          <li key={s} className="flex items-center gap-3 text-sm">
            <span
              className={clsx(
                "flex h-6 w-6 items-center justify-center rounded-full text-xs font-bold",
                i < idx || p.progress >= 100 ? "bg-emerald-500 text-black" : i === idx && p.status === "processing" ? "grad-brand text-white" : "bg-line text-ink-3",
              )}
            >
              {i < idx ? <Check className="h-3.5 w-3.5" /> : i + 1}
            </span>
            <span className={i <= idx ? "text-ink" : "text-ink-3"}>{s}</span>
            {i === idx && p.status === "processing" && <Spinner className="ml-auto h-4 w-4" />}
          </li>
        ))}
      </ol>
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
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["project", p.id] });
      refresh();
    },
    onError: (e) => (e instanceof ApiError && e.status === 402 ? openUpgrade(e.message) : toast((e as Error).message, "error")),
  });
  return (
    <div className="mx-auto max-w-xl rounded-3xl border border-red-500/30 bg-red-500/5 p-6 text-center">
      <AlertTriangle className="mx-auto h-8 w-8 text-red-300" />
      <div className="mt-3 font-semibold">We couldn't process this video</div>
      <p className="mt-1 text-sm text-ink-2">{p.error}</p>
      <p className="mt-1 text-xs text-ink-3">Your video credit was refunded.</p>
      <div className="mt-5 flex flex-col justify-center gap-2 sm:flex-row">
        <Button variant="secondary" onClick={() => retry.mutate()} loading={retry.isPending}>
          <RotateCcw className="h-4 w-4" /> Try again
        </Button>
        {p.source_type === "youtube" && (
          <Button onClick={() => nav("/", { state: { focus: Date.now() } })}>
            <Upload className="h-4 w-4" /> Upload the file instead
          </Button>
        )}
      </div>
    </div>
  );
}

export function ScoreBadge({ score, className }: { score: number; className?: string }) {
  return (
    <div className={clsx("flex items-baseline gap-0.5 rounded-lg bg-black/75 px-2 py-1 font-extrabold leading-none", className)}>
      <span className={clsx("text-lg", scoreColor(score))}>{(score / 10).toFixed(1)}</span>
      <span className="text-[10px] text-ink-3">/10</span>
    </div>
  );
}

function ClipCard({ clip, project, rank }: { clip: Clip; project: Project; rank: number }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const [open, setOpen] = useState(false);
  const [playing, setPlaying] = useState(false);
  const like = useMutation({
    mutationFn: (v: boolean | null) => api(`/api/clips/${clip.id}`, { method: "PATCH", json: { liked: v } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["project", project.id] }),
  });
  const done = clip.export_status === "done" && clip.video_url;
  const ytThumb = project.video_id ? `https://i.ytimg.com/vi/${project.video_id}/hqdefault.jpg` : project.thumbnail_url;

  return (
    <article className="anim-rise flex overflow-hidden rounded-2xl border border-line bg-surface sm:flex-col">
      <div className="relative aspect-[9/16] w-36 shrink-0 overflow-hidden bg-black sm:mx-auto sm:max-h-[520px] sm:w-full">
        {done && playing ? (
          <video src={clip.video_url} poster={clip.thumb_url} controls autoPlay playsInline className="h-full w-full object-contain" />
        ) : (
          <button className="group absolute inset-0" onClick={() => (done ? setPlaying(true) : nav(`/clips/${clip.id}`))} aria-label="Play clip">
            {done && clip.thumb_url ? (
              <SafeImg src={clip.thumb_url} className="h-full w-full object-cover" />
            ) : (
              <>
                <SafeImg src={ytThumb} className="absolute inset-0 h-full w-full scale-110 object-cover opacity-40 blur-md" />
                <SafeImg src={ytThumb} className="absolute inset-x-0 top-1/2 w-full -translate-y-1/2 object-cover" />
              </>
            )}
            <span className="absolute inset-0 m-auto flex h-11 w-11 items-center justify-center rounded-full bg-white/90 text-black transition group-active:scale-95 sm:h-14 sm:w-14">
              <Play className="ml-1 h-5 w-5 fill-black sm:h-6 sm:w-6" />
            </span>
          </button>
        )}
        {!playing && (
          <>
            <ScoreBadge score={clip.score} className="absolute left-1.5 top-1.5 sm:left-2.5 sm:top-2.5" />
            <div className="absolute bottom-1.5 right-1.5 rounded-md bg-black/75 px-1.5 py-0.5 text-[11px] font-semibold sm:bottom-auto sm:right-2.5 sm:top-2.5 sm:text-xs">
              #{rank} · {fmtDuration(clip.duration)}
            </div>
            {!done && (
              <Link
                to={`/clips/${clip.id}`}
                className="absolute inset-x-3 bottom-3 hidden h-10 items-center justify-center gap-2 rounded-xl bg-black/70 text-sm font-semibold hover:bg-black/85 sm:flex"
              >
                <Play className="h-4 w-4" /> Preview &amp; edit
              </Link>
            )}
          </>
        )}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-2.5 p-3 sm:gap-3 sm:p-4">
        <div>
          <h3 className="line-clamp-3 text-sm font-bold leading-snug sm:text-[15px]">{clip.title}</h3>
          <div className="mt-1 text-xs text-ink-3">
            {fmtTime(clip.start)} – {fmtTime(clip.end)}
          </div>
        </div>
        {clip.reason && (
          <button onClick={() => setOpen(!open)} className="text-left text-sm text-ink-2">
            <span className={open ? "" : "line-clamp-2"}>
              <Wand2 className="mr-1 inline h-3.5 w-3.5 text-violet-300" />
              {clip.reason}
            </span>
          </button>
        )}
        <div className="mt-auto space-y-2">
          <ExportBlock clip={clip} projectId={project.id} />
          <div className="flex items-center gap-1">
            <Link to={`/clips/${clip.id}`} className="mr-auto">
              <Button size="sm" variant="ghost">
                <Pencil className="h-4 w-4" /> Edit
              </Button>
            </Link>
            <Link to={`/clips/${clip.id}?tab=post`}>
              <Button size="sm" variant="ghost" aria-label="Post caption">
                <FileText className="h-4 w-4" />
              </Button>
            </Link>
            <Button size="sm" variant="ghost" aria-label="Good clip" onClick={() => like.mutate(clip.liked === true ? null : true)}>
              <ThumbsUp className={clsx("h-4 w-4", clip.liked === true && "fill-emerald-400 text-emerald-400")} />
            </Button>
            <Button size="sm" variant="ghost" aria-label="Bad clip" onClick={() => like.mutate(clip.liked === false ? null : false)}>
              <ThumbsDown className={clsx("h-4 w-4", clip.liked === false && "fill-red-400 text-red-400")} />
            </Button>
          </div>
        </div>
      </div>
    </article>
  );
}

/** Image that hides itself if it fails to load (e.g. thumbnail blocked/offline). */
export function SafeImg({ src, className }: { src: string; className?: string }) {
  const [bad, setBad] = useState(false);
  if (!src || bad) return <div className={clsx(className, "bg-surface-2")} />;
  return <img src={src} alt="" loading="lazy" className={className} onError={() => setBad(true)} />;
}
