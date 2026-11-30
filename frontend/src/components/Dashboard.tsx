import { ArrowRight, CalendarDots, ChatCircleDots, Checks, Lightning, ListChecks, PaperPlaneTilt, Sparkle, UsersThree } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { Link } from "react-router-dom";
import { api } from "../lib/api";
import { isTeam, useAuth } from "../lib/auth";
import { timeAgo } from "../lib/format";
import { useCountUp } from "../lib/hooks";
import type { Clip, PostT, Usage } from "../lib/types";
import { BrandIcon } from "./BrandIcon";
import { Thumb } from "./ProjectCard";
import { Avatar, Badge, Card, Progress, Skeleton } from "./ui";

interface Dash {
  counts: Record<string, number>; stats_30d: { videos: number; exports: number; posted: number; avg_score: number };
  review_queue: Clip[]; my_tasks: Clip[]; upcoming: PostT[]; processing: { id: string; title: string; stage: string; progress: number }[];
  workload: { user_id: string; name: string; role: string; open: number }[];
  clients: { id: string; name: string; color: string; videos_this_month: number; limit: number | null; pending_review: number }[];
  activity: { actor: string; verb: string; link: string; at: string }[]; usage: Usage;
}

function Stat({ label, value, icon: Icon, tone, suffix }: { label: string; value: number; icon: typeof Sparkle; tone: string; suffix?: string }) {
  const v = useCountUp(value);
  return (
    <Card lift className="flex items-center gap-3 p-4">
      <span className={clsx("flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl", tone)}><Icon weight="duotone" className="h-6 w-6" /></span>
      <div className="min-w-0"><div className="tabular text-2xl font-extrabold leading-none">{Number.isInteger(value) ? Math.round(v) : v.toFixed(1)}{suffix}</div><div className="mt-1 truncate text-xs text-ink-3">{label}</div></div>
    </Card>
  );
}

function Widget({ title, icon: Icon, to, children, className }: { title: string; icon: typeof Sparkle; to?: string; children: React.ReactNode; className?: string }) {
  return (
    <Card className={clsx("flex flex-col p-4", className)}>
      <div className="mb-3 flex items-center gap-2">
        <Icon weight="duotone" className="h-5 w-5 text-brand" />
        <div className="flex-1 text-sm font-bold">{title}</div>
        {to && <Link to={to} className="flex items-center gap-1 text-xs font-semibold text-brand">Open <ArrowRight className="h-3 w-3" /></Link>}
      </div>
      <div className="flex-1">{children}</div>
    </Card>
  );
}

function ClipRow({ c }: { c: Clip }) {
  return (
    <Link to={`/clips/${c.id}`} className="flex items-center gap-3 rounded-xl p-1.5 transition hover:bg-surface-2">
      <div className="aspect-[9/16] w-9 shrink-0 overflow-hidden rounded-lg bg-black">
        <Thumb src={c.thumb_url || c.cover?.url || (c.video_id ? `https://i.ytimg.com/vi/${c.video_id}/mqdefault.jpg` : "")} className="h-full w-full object-cover" />
      </div>
      <div className="min-w-0 flex-1"><div className="truncate text-sm font-semibold">{c.title}</div><div className="truncate text-xs text-ink-3">{c.project_title}</div></div>
      {c.status === "changes" ? <Badge tone="warn">Changes</Badge> : <Badge tone="brand">{c.status}</Badge>}
    </Link>
  );
}

function Empty({ text }: { text: string }) {
  return <p className="py-6 text-center text-xs text-ink-3">{text}</p>;
}

/** Workspace overview — the first screen agencies and desktop users see. */
export function Dashboard() {
  const { workspace, clientId } = useAuth();
  const team = isTeam(workspace);
  const q = useQuery({ queryKey: ["dashboard", workspace?.id, clientId], queryFn: () => api<Dash>(`/api/dashboard${clientId ? `?client_id=${clientId}` : ""}`), refetchInterval: 30000 });
  if (!q.data) return <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-20" />)}</div>;
  const d = q.data;
  const inReview = (d.counts.review ?? 0) + (d.counts.changes ?? 0);
  return (
    <div className="space-y-4">
      <div className="stagger grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Videos (30 days)" value={d.stats_30d.videos} icon={Lightning} tone="bg-violet-500/12 text-violet-500" />
        <Stat label="Clips exported" value={d.stats_30d.exports} icon={Sparkle} tone="bg-pink-500/12 text-pink-500" />
        <Stat label={team ? "Waiting for review" : "Scheduled"} value={team ? inReview : d.counts.scheduled ?? 0} icon={team ? ChatCircleDots : CalendarDots} tone="bg-amber-500/12 text-amber-500" />
        <Stat label="Posted" value={d.stats_30d.posted} icon={Checks} tone="bg-emerald-500/12 text-emerald-500" />
      </div>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {team && (
          <Widget title="Review queue" icon={ChatCircleDots} to="/board">
            {d.review_queue.length ? <div className="space-y-0.5">{d.review_queue.slice(0, 5).map((c) => <ClipRow key={c.id} c={c} />)}</div> : <Empty text="Nothing waiting on clients 🎉" />}
          </Widget>
        )}
        <Widget title="Next 7 days" icon={CalendarDots} to="/calendar">
          {d.upcoming.length ? (
            <div className="space-y-1">
              {d.upcoming.slice(0, 6).map((p) => (
                <Link key={p.id} to={`/post/${p.id}`} className="flex items-center gap-2.5 rounded-xl p-1.5 hover:bg-surface-2">
                  <BrandIcon id={p.platform} size={26} />
                  <div className="min-w-0 flex-1"><div className="truncate text-sm font-medium">{p.clip?.title}</div><div className="text-xs text-ink-3">{new Date(p.at).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })}</div></div>
                  {p.status === "reminded" && <Badge tone="warn">Due</Badge>}
                </Link>
              ))}
            </div>
          ) : <Empty text="No posts scheduled this week" />}
        </Widget>
        {team ? (
          <Widget title="My tasks" icon={ListChecks} to="/board?mine=1">
            {d.my_tasks.length ? <div className="space-y-0.5">{d.my_tasks.slice(0, 5).map((c) => <ClipRow key={c.id} c={c} />)}</div> : <Empty text="No clips assigned to you" />}
          </Widget>
        ) : (
          <Widget title="Processing now" icon={Lightning}>
            {d.processing.length ? d.processing.map((p) => (
              <Link key={p.id} to={`/projects/${p.id}`} className="block space-y-1 rounded-xl p-1.5 hover:bg-surface-2"><div className="truncate text-sm font-medium">{p.title}</div><Progress value={p.progress} live /><div className="text-[11px] text-ink-3">{p.stage}</div></Link>
            )) : <Empty text="Nothing processing" />}
          </Widget>
        )}
        {team && d.clients.length > 0 && !clientId && (
          <Widget title="Clients this month" icon={UsersThree} to="/clients">
            <div className="space-y-2.5">
              {d.clients.slice(0, 6).map((c) => (
                <div key={c.id}>
                  <div className="mb-1 flex items-center gap-2 text-sm"><span className="h-2.5 w-2.5 rounded-full" style={{ background: c.color }} /><span className="flex-1 truncate font-medium">{c.name}</span>
                    {c.pending_review > 0 && <Badge tone="warn">{c.pending_review} to review</Badge>}<span className="tabular text-xs text-ink-3">{c.videos_this_month}{c.limit ? `/${c.limit}` : ""}</span></div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-surface-3"><div className="h-full rounded-full" style={{ width: `${c.limit ? Math.min(100, (c.videos_this_month / c.limit) * 100) : Math.min(100, c.videos_this_month * 8)}%`, background: c.color }} /></div>
                </div>
              ))}
            </div>
          </Widget>
        )}
        {team && (
          <Widget title="Team workload" icon={UsersThree} to="/team">
            <div className="space-y-2">
              {d.workload.map((w) => (
                <Link key={w.user_id} to={`/board?assignee=${w.user_id}`} className="flex items-center gap-2.5 rounded-xl p-1 hover:bg-surface-2">
                  <Avatar name={w.name} size={28} /><span className="flex-1 truncate text-sm">{w.name}</span><span className="text-xs capitalize text-ink-3">{w.role}</span>
                  <Badge tone={w.open > 8 ? "warn" : "neutral"}>{w.open} open</Badge>
                </Link>
              ))}
            </div>
          </Widget>
        )}
        <Widget title="Recent activity" icon={PaperPlaneTilt}>
          {d.activity.length ? (
            <div className="space-y-2">
              {d.activity.slice(0, 6).map((a, i) => (
                <Link key={i} to={a.link || "#"} className="flex gap-2 text-sm"><Avatar name={a.actor} size={24} /><span className="min-w-0 flex-1"><b>{a.actor.split(" (")[0]}</b> <span className="text-ink-2">{a.verb}</span><span className="block text-[11px] text-ink-3">{timeAgo(a.at)}</span></span></Link>
              ))}
            </div>
          ) : <Empty text="Activity shows up here" />}
        </Widget>
      </div>
    </div>
  );
}
