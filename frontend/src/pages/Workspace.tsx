import {
  CalendarBlank, CaretLeft, CaretRight, CheckCircle, Copy, DownloadSimple, FilmStrip, FolderSimple, Kanban, Link as LinkIcon,
  MagicWand, PaperPlaneTilt, Play, Plus, Trash,
} from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { BrandIcon, platformName } from "../components/BrandIcon";
import { downloadUrl, postText, ShareButton } from "../components/ClipActions";
import { ProjectCard, ProjectGridSkeleton, Thumb } from "../components/ProjectCard";
import { ScheduleSheet } from "../components/ScheduleSheet";
import { useMembers } from "../components/ClipTable";
import { Avatar, Badge, Button, Card, Empty, Input, PageHeader, Segmented, Sheet, Skeleton, useToast } from "../components/ui";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { fmtDuration } from "../lib/format";
import { useClients } from "../lib/hooks";
import type { Clip, ClipStatus, PostT } from "../lib/types";
import { useProjects } from "./Home";
import { ScoreBadge, STATUS_LABEL } from "./ProjectPage";
import { copyText } from "../lib/clipboard";

export function ProjectsPage() {
  const qc = useQueryClient();
  const q = useProjects();
  const { data: clients } = useClients();
  const [filter, setFilter] = useState("");
  const del = useMutation({
    mutationFn: (p: { id: string }) => api(`/api/projects/${p.id}`, { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["projects"] }),
  });
  const cm = Object.fromEntries((clients ?? []).map((c) => [c.id, c]));
  const list = (q.data ?? []).filter((p) => p.title.toLowerCase().includes(filter.toLowerCase()));
  return (
    <div>
      <PageHeader title="Projects" subtitle={q.data ? `${q.data.length} videos` : undefined}
        actions={<Input placeholder="Search projects" value={filter} onChange={(e) => setFilter(e.target.value)} className="h-10 w-56" />} />
      {q.isLoading ? <ProjectGridSkeleton n={6} /> : list.length ? (
        <div className="stagger grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {list.map((p) => <ProjectCard key={p.id} p={p} clientName={p.client_id ? cm[p.client_id]?.name : undefined} clientColor={p.client_id ? cm[p.client_id]?.color : undefined}
            onDelete={(x) => confirm(`Delete "${x.title}" and its clips?`) && del.mutate(x)} />)}
        </div>
      ) : (
        <Empty icon={<FolderSimple weight="duotone" className="h-8 w-8" />} title="No projects yet" text="Create your first one in seconds."
          action={<Link to="/"><Button><MagicWand weight="fill" className="h-4 w-4" /> Create clips</Button></Link>} />
      )}
    </div>
  );
}

export function ExportsPage() {
  const { clientId } = useAuth();
  const q = useQuery({ queryKey: ["exports", clientId], queryFn: () => api<{ clips: Clip[] }>(`/api/clips/recent${clientId ? `?client_id=${clientId}` : ""}`).then((r) => r.clips) });
  const [playing, setPlaying] = useState<string | null>(null);
  const [sched, setSched] = useState<Clip | null>(null);
  return (
    <div>
      <PageHeader title="My clips" subtitle="Everything you've exported — share, download or schedule." />
      {q.isLoading ? <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="aspect-[9/16]" />)}</div> : q.data?.length ? (
        <div className="stagger grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {q.data.map((c) => (
            <div key={c.id} className="tilt depth overflow-hidden rounded-3xl">
              <div className="relative aspect-[9/16] bg-black">
                {playing === c.id ? <video src={c.video_url} autoPlay controls playsInline className="h-full w-full object-contain" /> : (
                  <button onClick={() => setPlaying(c.id)} className="group absolute inset-0" aria-label="Play">
                    <Thumb src={c.thumb_url} className="h-full w-full object-cover" />
                    <span className="absolute inset-0 m-auto flex h-11 w-11 items-center justify-center rounded-full bg-white/90 shadow-xl transition group-hover:scale-110"><Play weight="fill" className="ml-0.5 h-5 w-5 text-black" /></span>
                    <span className="absolute right-2 top-2 rounded-lg bg-black/70 px-1.5 text-[11px] text-white">{fmtDuration(c.duration)}</span>
                  </button>
                )}
              </div>
              <div className="space-y-2 p-2.5">
                <Link to={`/clips/${c.id}`} className="line-clamp-2 text-xs font-semibold leading-snug">{c.title}</Link>
                <div className="flex gap-1.5">
                  <ShareButton clip={c} compact />
                  <a href={downloadUrl(c)} aria-label="Download"><Button size="sm" variant="secondary"><DownloadSimple className="h-4 w-4" /></Button></a>
                  <Button size="sm" variant="secondary" aria-label="Schedule" onClick={() => setSched(c)}><CalendarBlank className="h-4 w-4" /></Button>
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : <Empty icon={<FilmStrip weight="duotone" className="h-8 w-8" />} title="No exported clips yet" text="Open a project and export the clips you like." />}
      {sched && <ScheduleSheet clip={sched} open onClose={() => setSched(null)} />}
    </div>
  );
}

const COLUMNS: ClipStatus[] = ["draft", "review", "changes", "approved", "scheduled", "posted"];

export function BoardPage() {
  const { clientId } = useAuth();
  const qc = useQueryClient();
  const [sp, setSp] = useSearchParams();
  const who = sp.get("mine") ? "me" : sp.get("assignee") ?? "";
  const { data: members } = useMembers();
  const q = useQuery({
    queryKey: ["board", clientId, who],
    queryFn: () => api<{ clips: Clip[] }>(`/api/board?${new URLSearchParams({ ...(clientId ? { client_id: clientId } : {}), ...(who ? { assignee: who } : {}) })}`).then((r) => r.clips),
  });
  const move = useMutation({
    mutationFn: ({ id, status }: { id: string; status: string }) => api(`/api/clips/${id}`, { method: "PATCH", json: { status } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["board"] }),
  });
  const [drag, setDrag] = useState<string | null>(null);
  const by = useMemo(() => Object.fromEntries(COLUMNS.map((c) => [c, (q.data ?? []).filter((x) => x.status === c)])), [q.data]);
  return (
    <div>
      <PageHeader title="Board" subtitle="Track every clip from draft to posted. Drag cards between columns."
        actions={
          <div className="flex items-center gap-2">
            <Segmented value={who === "me" ? "me" : who ? "other" : "all"} className="w-48"
              onChange={(v) => setSp(v === "me" ? { mine: "1" } : {})}
              options={[{ value: "all", label: "Everyone" }, { value: "me", label: "My tasks" }, ...(who && who !== "me" ? [{ value: "other" as const, label: "Filtered" }] : [])]} />
            {(members?.length ?? 0) > 1 && (
              <div className="hidden -space-x-2 md:flex">
                {members!.map((m) => (
                  <button key={m.user_id} title={m.name || m.email} onClick={() => setSp({ assignee: m.user_id })}
                    className={clsx("rounded-full ring-2 ring-bg transition hover:z-10 hover:-translate-y-0.5", who === m.user_id && "ring-brand")}>
                    <Avatar name={m.name || m.email} size={30} />
                  </button>
                ))}
              </div>
            )}
          </div>
        } />
      {q.isLoading ? <Skeleton className="h-96" /> : (
        <div className="no-scrollbar -mx-4 flex snap-x gap-3 overflow-x-auto px-4 pb-4 lg:mx-0 lg:px-0">
          {COLUMNS.map((col) => (
            <div key={col} onDragOver={(e) => e.preventDefault()} onDrop={() => drag && move.mutate({ id: drag, status: col })}
              className="w-72 shrink-0 snap-start rounded-3xl border border-line bg-surface/60 p-2.5 2xl:w-auto 2xl:flex-1">
              <div className="mb-2 flex items-center justify-between px-1.5">
                <Badge tone={STATUS_LABEL[col].tone}>{STATUS_LABEL[col].label}</Badge>
                <span className="tabular text-xs text-ink-3">{by[col].length}</span>
              </div>
              <div className="stagger space-y-2">
                {by[col].map((c) => (
                  <div key={c.id} draggable onDragStart={() => setDrag(c.id)} onDragEnd={() => setDrag(null)}
                    className={clsx("depth depth-lift cursor-grab rounded-2xl p-2.5", drag === c.id && "opacity-50")}>
                    <Link to={`/clips/${c.id}`} className="flex gap-2.5">
                      <div className="relative aspect-[9/16] w-12 shrink-0 overflow-hidden rounded-lg bg-black">
                        <Thumb src={c.thumb_url || c.cover?.url || (c.video_id ? `https://i.ytimg.com/vi/${c.video_id}/mqdefault.jpg` : "")} className="h-full w-full object-cover" />
                      </div>
                      <div className="min-w-0">
                        <div className="line-clamp-2 text-xs font-semibold">{c.title}</div>
                        <div className="mt-1 line-clamp-1 text-[11px] text-ink-3">{c.project_title}</div>
                        <div className="mt-1 flex items-center gap-1.5 text-[11px] font-bold text-brand">{(c.score / 10).toFixed(1)} · {fmtDuration(c.duration)}
                          {c.assignee_id && members && (() => { const m = members.find((x) => x.user_id === c.assignee_id); return m ? <span className="ml-auto"><Avatar name={m.name || m.email} size={18} /></span> : null; })()}
                        </div>
                      </div>
                    </Link>
                    <select value={c.status} onChange={(e) => move.mutate({ id: c.id, status: e.target.value })} className="mt-2 h-7 w-full rounded-lg border border-line bg-surface-2 px-1.5 text-[11px] lg:hidden">
                      {COLUMNS.map((s) => <option key={s} value={s}>{STATUS_LABEL[s].label}</option>)}
                    </select>
                  </div>
                ))}
                {by[col].length === 0 && <div className="rounded-2xl border border-dashed border-line p-4 text-center text-xs text-ink-3">Drop clips here</div>}
              </div>
            </div>
          ))}
        </div>
      )}
      {!q.isLoading && !(q.data ?? []).length && (
        <Empty icon={<Kanban weight="duotone" className="h-8 w-8" />} title="Nothing on the board yet" text="Like, export or send a clip for review and it appears here." />
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ calendar */
function startOfWeek(d: Date) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return x;
}

export function CalendarPage() {
  const { clientId } = useAuth();
  const toast = useToast();
  const [view, setView] = useState<"week" | "month" | "list">(() => (window.innerWidth < 640 ? "list" : "week"));
  const [anchor, setAnchor] = useState(() => startOfWeek(new Date()));
  const [pick, setPick] = useState<Date | null>(null);
  const [trayClip, setTrayClip] = useState<Clip | null>(null);
  const range = useMemo(() => {
    if (view === "month") {
      const s = startOfWeek(new Date(anchor.getFullYear(), anchor.getMonth(), 1));
      return [s, new Date(s.getTime() + 42 * 86400000)] as const;
    }
    if (view === "list") return [new Date(Date.now() - 86400000), new Date(Date.now() + 60 * 86400000)] as const;
    return [anchor, new Date(anchor.getTime() + 7 * 86400000)] as const;
  }, [view, anchor]);
  const q = useQuery({
    queryKey: ["calendar", range[0].toISOString(), view, clientId],
    queryFn: () => api<{ posts: PostT[]; ical_url: string }>(`/api/calendar?start=${range[0].toISOString()}&end=${range[1].toISOString()}${clientId ? `&client_id=${clientId}` : ""}`),
  });
  const tray = useQuery({ queryKey: ["tray", clientId], queryFn: () => api<{ clips: Clip[] }>(`/api/calendar/tray${clientId ? `?client_id=${clientId}` : ""}`).then((r) => r.clips) });
  const qc = useQueryClient();
  const [dragging, setDragging] = useState<{ kind: "post" | "clip"; id: string } | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const reschedule = useMutation({
    mutationFn: ({ id, at }: { id: string; at: Date }) => api(`/api/calendar/${id}`, { method: "PATCH", json: { at: at.toISOString() } }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["calendar"] }); toast("Rescheduled", "ok"); },
  });
  const dropOn = (d: Date) => {
    if (!dragging) return;
    if (dragging.kind === "post") {
      const p = posts.find((x) => x.id === dragging.id);
      if (p) {
        const old = new Date(p.at);
        const at = new Date(d);
        at.setHours(old.getHours(), old.getMinutes(), 0, 0);
        reschedule.mutate({ id: p.id, at });
      }
    } else {
      const c = (tray.data ?? []).find((x) => x.id === dragging.id);
      if (c) {
        const at = new Date(d);
        at.setHours(19, 0, 0, 0);
        setPick(at);
        setTrayClip(c);
      }
    }
    setDragging(null);
    setOver(null);
  };
  const days = view === "month" ? 42 : 7;
  const posts = q.data?.posts ?? [];
  const dayPosts = (d: Date) => posts.filter((p) => new Date(p.at).toDateString() === d.toDateString());
  const shift = (n: number) => {
    const x = new Date(anchor);
    if (view === "month") x.setMonth(x.getMonth() + n, 1);
    else x.setDate(x.getDate() + 7 * n);
    setAnchor(view === "month" ? x : startOfWeek(x));
  };
  return (
    <div>
      <PageHeader title="Calendar" subtitle="Plan posts. We remind you at post time with a ready-to-post kit."
        actions={<>
          <Segmented value={view} onChange={setView} className="w-60" options={[{ value: "week", label: "Week" }, { value: "month", label: "Month" }, { value: "list", label: "List" }]} />
          {q.data?.ical_url && <Button size="sm" variant="secondary" onClick={() => copyText(q.data!.ical_url).then(() => toast("Calendar feed copied — add it to Google/Apple Calendar", "ok"))}><LinkIcon className="h-4 w-4" /> iCal</Button>}
        </>} />
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_260px]">
        <div>
          {view !== "list" && (
            <div className="mb-3 flex items-center gap-2">
              <Button size="sm" variant="secondary" aria-label="Previous" onClick={() => shift(-1)}><CaretLeft className="h-4 w-4" /></Button>
              <Button size="sm" variant="secondary" aria-label="Next" onClick={() => shift(1)}><CaretRight className="h-4 w-4" /></Button>
              <div className="font-semibold">{anchor.toLocaleDateString(undefined, { month: "long", year: "numeric" })}</div>
              <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setAnchor(startOfWeek(new Date()))}>Today</Button>
            </div>
          )}
          {q.isLoading ? <Skeleton className="h-96" /> : view === "list" ? (
            posts.length ? (
              <div className="stagger space-y-2">{posts.map((p) => <PostRow key={p.id} p={p} />)}</div>
            ) : <Empty icon={<CalendarBlank weight="duotone" className="h-8 w-8" />} title="Nothing scheduled" text="Schedule a clip from the tray or from any clip's Post tab." />
          ) : (
            <div className={clsx("grid gap-1.5", "grid-cols-7")}>
              {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => <div key={d} className="px-1 text-center text-[11px] font-semibold text-ink-3">{d}</div>)}
              {Array.from({ length: days }).map((_, i) => {
                const d = new Date(range[0].getTime() + i * 86400000);
                const today = d.toDateString() === new Date().toDateString();
                const dim = view === "month" && d.getMonth() !== anchor.getMonth();
                return (
                  <div key={i}
                    onDragOver={(e) => { e.preventDefault(); setOver(d.toDateString()); }} onDragLeave={() => setOver(null)} onDrop={() => dropOn(d)}
                    className={clsx("depth group relative flex flex-col gap-1 rounded-2xl p-1.5 transition", view === "week" ? "min-h-48" : "min-h-24", dim && "opacity-40", today && "ring-grad", over === d.toDateString() && "scale-[1.02] bg-brand/10 ring-2 ring-brand")}>
                    <div className="flex items-center justify-between px-0.5">
                      <span className={clsx("text-xs font-bold", today && "text-brand")}>{d.getDate()}</span>
                      <button onClick={() => { setPick(d); }} className="rounded-md p-0.5 text-ink-3 opacity-0 transition hover:bg-surface-2 group-hover:opacity-100" aria-label="Add post"><Plus className="h-3.5 w-3.5" /></button>
                    </div>
                    {dayPosts(d).map((p) => (
                      <Link key={p.id} to={`/post/${p.id}`} draggable={p.status !== "posted"} onDragStart={() => setDragging({ kind: "post", id: p.id })}
                        className={clsx("flex items-center gap-1 rounded-lg px-1 py-0.5 text-[10px] font-medium transition hover:bg-surface-2", p.status === "posted" ? "opacity-60" : "cursor-grab")}>
                        <BrandIcon id={p.platform} size={14} rounded="rounded" />
                        <span className="truncate">{new Date(p.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} {p.clip?.title}</span>
                      </Link>
                    ))}
                  </div>
                );
              })}
            </div>
          )}
        </div>
        <div>
          <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-3">Ready to post <span className="hidden font-normal normal-case lg:inline">· drag onto a day</span></div>
          <div className="no-scrollbar flex gap-2 overflow-x-auto lg:flex-col">
            {(tray.data ?? []).map((c) => (
              <button key={c.id} onClick={() => setTrayClip(c)} draggable onDragStart={() => setDragging({ kind: "clip", id: c.id })}
                className="depth depth-lift flex w-60 shrink-0 cursor-grab items-center gap-2.5 rounded-2xl p-2 text-left lg:w-full">
                <div className="aspect-[9/16] w-10 shrink-0 overflow-hidden rounded-lg bg-black"><Thumb src={c.thumb_url} className="h-full w-full object-cover" /></div>
                <div className="min-w-0"><div className="line-clamp-2 text-xs font-semibold">{c.title}</div><div className="text-[11px] text-brand">Tap to schedule</div></div>
              </button>
            ))}
            {tray.data?.length === 0 && <p className="text-xs text-ink-3">Export clips to schedule them here.</p>}
          </div>
        </div>
      </div>
      {trayClip && <ScheduleSheet clip={trayClip} open onClose={() => setTrayClip(null)} defaultAt={pick ?? undefined} />}
      <Sheet open={!!pick && !trayClip} onClose={() => setPick(null)} title={`Schedule for ${pick?.toLocaleDateString()}`}>
        <div className="space-y-2">
          {(tray.data ?? []).map((c) => (
            <button key={c.id} onClick={() => { const d = new Date(pick!); d.setHours(19, 0, 0, 0); setPick(d); setTrayClip(c); }} className="flex w-full items-center gap-3 rounded-2xl p-2 text-left hover:bg-surface-2">
              <div className="aspect-[9/16] w-10 overflow-hidden rounded-lg bg-black"><Thumb src={c.thumb_url} className="h-full w-full object-cover" /></div>
              <span className="text-sm font-medium">{c.title}</span>
            </button>
          ))}
          {!tray.data?.length && <p className="text-sm text-ink-3">No exported clips yet.</p>}
        </div>
      </Sheet>
    </div>
  );
}

function PostRow({ p }: { p: PostT }) {
  return (
    <Link to={`/post/${p.id}`} className="depth depth-lift flex items-center gap-3 rounded-2xl p-2.5">
      <div className="aspect-[9/16] w-10 shrink-0 overflow-hidden rounded-lg bg-black"><Thumb src={p.clip?.cover_url || p.clip?.thumb_url || ""} className="h-full w-full object-cover" /></div>
      <BrandIcon id={p.platform} size={30} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-semibold">{p.clip?.title}</div>
        <div className="text-xs text-ink-3">{new Date(p.at).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</div>
      </div>
      {p.auto && p.status !== "posted" && <Badge tone={p.publish_status === "failed" ? "bad" : "ok"}>{p.publish_status === "failed" ? "Auto-post failed" : p.publish_status === "publishing" || p.publish_status === "queued" ? "Publishing…" : "Auto"}</Badge>}
      <Badge tone={p.status === "posted" ? "ok" : p.status === "reminded" ? "warn" : "brand"}>{p.status === "reminded" ? "Due" : p.status}</Badge>
    </Link>
  );
}

/** Post kit: opened from the reminder notification — video + caption + one-tap share. */
export function PostKitPage() {
  const { id = "" } = useParams();
  const nav = useNavigate();
  const toast = useToast();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["post", id], queryFn: () => api<{ post: PostT; clip: Clip | null }>(`/api/post/${id}`) });
  const [url, setUrl] = useState("");
  const mark = useMutation({
    mutationFn: (body: Record<string, unknown>) => api(`/api/calendar/${id}`, { method: "PATCH", json: body }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["calendar"] }); toast("Marked as posted 🎉", "ok"); nav("/calendar"); },
  });
  const del = useMutation({ mutationFn: () => api(`/api/calendar/${id}`, { method: "DELETE" }), onSuccess: () => nav("/calendar") });
  const publish = useMutation({
    mutationFn: () => api(`/api/calendar/${id}/publish`, { method: "POST" }),
    onSuccess: () => { toast("Publishing… we'll notify you when it's live", "ok"); qc.invalidateQueries({ queryKey: ["post", id] }); },
    onError: (e) => toast((e as Error).message, "error"),
  });
  const busy = q.data?.post.publish_status === "queued" || q.data?.post.publish_status === "publishing";
  useEffect(() => {
    if (!busy) return;
    const tm = setInterval(() => qc.invalidateQueries({ queryKey: ["post", id] }), 2500);
    return () => clearInterval(tm);
  }, [busy, id, qc]);
  if (!q.data) return <Skeleton className="mx-auto h-[70vh] max-w-md" />;
  const { post, clip } = q.data;
  const text = post.caption || (clip ? postText(clip) : "");
  return (
    <div className="mx-auto max-w-md space-y-4">
      <div className="anim-rise flex items-center gap-3">
        <BrandIcon id={post.platform} size={44} />
        <div><div className="text-lg font-extrabold">Post on {platformName(post.platform)}</div><div className="text-sm text-ink-2">{new Date(post.at).toLocaleString()}</div></div>
      </div>
      {clip?.video_url ? (
        <div className="anim-pop overflow-hidden rounded-3xl bg-black shadow-2xl"><video src={clip.video_url} poster={clip.cover?.url || clip.thumb_url} controls playsInline className="aspect-[9/16] w-full object-contain" /></div>
      ) : <Card className="p-4 text-sm text-ink-2">This clip isn't exported yet. <Link to={`/clips/${post.clip_id}`} className="font-semibold text-brand">Open the editor</Link> to export it.</Card>}
      <Card className="p-4">
        <div className="mb-2 flex items-center justify-between"><span className="text-xs font-semibold uppercase tracking-wide text-ink-3">Caption</span>
          <Button size="xs" variant="ghost" onClick={() => copyText(text).then(() => toast("Copied", "ok"))}><Copy className="h-3.5 w-3.5" /> Copy</Button></div>
        <p className="whitespace-pre-wrap text-sm">{text}</p>
      </Card>
      {post.status !== "posted" && (
        <Card className="space-y-2 p-4" data-testid="auto-post">
          <div className="flex items-center justify-between gap-2">
            <div className="text-sm font-semibold">{post.auto ? "Auto-post" : "Post automatically"}</div>
            {post.publish_status && <Badge tone={post.publish_status === "failed" ? "bad" : post.publish_status === "published" ? "ok" : "brand"}>{post.publish_status}</Badge>}
          </div>
          {post.publish_error && <p className="text-xs text-red-500">{post.publish_error}</p>}
          <p className="text-xs text-ink-3">{post.auto ? `Goes out automatically at the scheduled time${clip?.video_url ? "" : " (we'll export it first)"}.` : "Connect this platform in Account → Connected accounts to post without opening the app."}</p>
          <Button className="w-full" variant={post.auto ? "primary" : "secondary"} loading={publish.isPending || busy} onClick={() => publish.mutate()}>
            <PaperPlaneTilt weight="fill" className="h-4 w-4" /> {busy ? "Publishing…" : "Publish now"}
          </Button>
        </Card>
      )}
      {clip?.video_url && <ShareButton clip={{ ...clip, caption_text: post.caption || clip.caption_text }} size="md" />}
      {post.status !== "posted" ? (
        <Card className="space-y-2 p-4">
          <div className="text-sm font-semibold">Done posting?</div>
          <Input placeholder="Paste the post link (optional)" value={url} onChange={(e) => setUrl(e.target.value)} />
          <div className="flex gap-2">
            <Button className="flex-1" loading={mark.isPending} onClick={() => mark.mutate({ status: "posted", post_url: url })}><CheckCircle weight="fill" className="h-4 w-4" /> Mark as posted</Button>
            <Button variant="danger" aria-label="Delete" onClick={() => del.mutate()}><Trash className="h-4 w-4" /></Button>
          </div>
        </Card>
      ) : <Badge tone="ok">Posted {post.post_url && <a href={post.post_url} className="underline" target="_blank" rel="noreferrer">view</a>}</Badge>}
      {clip && <div className="flex justify-center"><ScoreBadge score={clip.score} /></div>}
    </div>
  );
}
