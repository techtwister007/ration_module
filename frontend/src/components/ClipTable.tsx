import { AiTags, ScoreBreakdown } from "./AiScore";
import { ArrowSquareOut, CalendarPlus, CheckSquare, DownloadSimple, MagicWand, Square, UserCircle, X } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import { api, downloadAuthed } from "../lib/api";
import { isTeam, useAuth } from "../lib/auth";
import { fmtDuration, fmtTime, scoreColor } from "../lib/format";
import { openUpgrade } from "../lib/hooks";
import type { Clip, Project } from "../lib/types";
import { BrandIcon, PLATFORMS, platformName } from "./BrandIcon";
import { ExportBlock } from "./ClipActions";
import { Thumb } from "./ProjectCard";
import { Avatar, Badge, Button, Input, Menu, MenuItem, Segmented, Sheet, useToast } from "./ui";

export const STATUS: Record<string, { label: string; tone: "neutral" | "brand" | "ok" | "warn" | "bad" }> = {
  draft: { label: "Draft", tone: "neutral" }, review: { label: "In review", tone: "brand" }, changes: { label: "Changes asked", tone: "warn" },
  approved: { label: "Approved", tone: "ok" }, scheduled: { label: "Scheduled", tone: "brand" }, posted: { label: "Posted", tone: "ok" },
};

export interface Member { user_id: string; name: string; email: string; role: string }

export function useMembers() {
  const { workspace } = useAuth();
  return useQuery({
    queryKey: ["members", workspace?.id],
    queryFn: () => api<{ members: Member[] }>("/api/workspace").then((r) => r.members),
    enabled: isTeam(workspace),
    staleTime: 60_000,
  });
}

/** Selection with shift-click ranges and ⌘A. */
export function useSelection(ids: string[]) {
  const [sel, setSel] = useState<string[]>([]);
  const [anchor, setAnchor] = useState<string | null>(null);
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.tagName === "INPUT" || t.tagName === "TEXTAREA") return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a" && ids.length) {
        e.preventDefault();
        setSel(ids);
      }
      if (e.key === "Escape") setSel([]);
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [ids]);
  const toggle = (id: string, shift: boolean) => {
    if (shift && anchor) {
      const a = ids.indexOf(anchor);
      const b = ids.indexOf(id);
      const range = ids.slice(Math.min(a, b), Math.max(a, b) + 1);
      setSel((s) => Array.from(new Set([...s, ...range])));
    } else setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
    setAnchor(id);
  };
  return { sel, setSel, toggle };
}

export function ClipTable({ clips, project, sel, toggle, onOpen, active }: {
  clips: Clip[]; project: Project; sel: string[]; toggle: (id: string, shift: boolean) => void; onOpen: (c: Clip) => void; active?: string;
}) {
  const qc = useQueryClient();
  const { workspace } = useAuth();
  const team = isTeam(workspace);
  const { data: members } = useMembers();
  const patch = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) => api(`/api/clips/${id}`, { method: "PATCH", json: body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["project", project.id] }),
  });
  const thumb = (c: Clip) => c.thumb_url || c.cover?.url || (project.video_id ? `https://i.ytimg.com/vi/${project.video_id}/mqdefault.jpg` : project.thumbnail_url);
  return (
    <div className="depth overflow-hidden rounded-3xl">
      <table className="w-full text-sm">
        <thead className="border-b border-line text-left text-xs text-ink-3">
          <tr>
            <th className="w-10 px-3 py-2.5" />
            <th className="px-2 py-2.5 font-medium">Clip</th>
            <th className="w-20 px-2 py-2.5 font-medium">Score</th>
            <th className="hidden w-24 px-2 py-2.5 font-medium lg:table-cell">Length</th>
            {team && <th className="w-36 px-2 py-2.5 font-medium">Status</th>}
            {team && <th className="hidden w-40 px-2 py-2.5 font-medium xl:table-cell">Assignee</th>}
            <th className="w-48 px-3 py-2.5 font-medium">Export</th>
          </tr>
        </thead>
        <tbody>
          {clips.map((c) => {
            const on = sel.includes(c.id);
            const who = members?.find((m) => m.user_id === c.assignee_id);
            return (
              <tr key={c.id} onClick={() => onOpen(c)}
                className={clsx("cursor-pointer border-b border-line transition last:border-0", on ? "bg-brand/8" : active === c.id ? "bg-surface-2" : "hover:bg-surface-2/60")}>
                <td className="px-3 py-2" onClick={(e) => { e.stopPropagation(); toggle(c.id, e.shiftKey); }}>
                  {on ? <CheckSquare weight="fill" className="h-5 w-5 text-brand" /> : <Square className="h-5 w-5 text-ink-3" />}
                </td>
                <td className="px-2 py-2">
                  <div className="flex items-center gap-3">
                    <div className="aspect-[9/16] w-10 shrink-0 overflow-hidden rounded-lg bg-black"><Thumb src={thumb(c)} className="h-full w-full object-cover" /></div>
                    <div className="min-w-0">
                      <div className="line-clamp-1 font-semibold">{c.title}</div>
                      <div className="flex items-center gap-2 text-xs text-ink-3"><span className="shrink-0">{fmtTime(c.start)}–{fmtTime(c.end)}</span><AiTags clip={c} /></div>
                    </div>
                  </div>
                </td>
                <td className={clsx("tabular px-2 py-2 text-base font-extrabold", scoreColor(c.score))}>{(c.score / 10).toFixed(1)}</td>
                <td className="tabular hidden px-2 py-2 text-ink-2 lg:table-cell">{fmtDuration(c.duration)}</td>
                {team && (
                  <td className="px-2 py-2" onClick={(e) => e.stopPropagation()}>
                    <select value={c.status} onChange={(e) => patch.mutate({ id: c.id, body: { status: e.target.value } })}
                      className="h-8 w-full rounded-lg border border-line bg-surface-2 px-2 text-xs">
                      {Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                    </select>
                  </td>
                )}
                {team && (
                  <td className="hidden px-2 py-2 xl:table-cell" onClick={(e) => e.stopPropagation()}>
                    <Menu align="left" trigger={<button className="flex h-8 items-center gap-2 rounded-lg px-1.5 text-xs hover:bg-surface-3">{who ? <><Avatar name={who.name || who.email} size={22} /><span className="max-w-[6rem] truncate">{who.name}</span></> : <><UserCircle className="h-5 w-5 text-ink-3" /><span className="text-ink-3">Assign</span></>}</button>}>
                      {(close) => (
                        <>
                          <MenuItem onClick={() => { patch.mutate({ id: c.id, body: { assignee_id: "" } }); close(); }}>Unassigned</MenuItem>
                          {(members ?? []).map((m) => <MenuItem key={m.user_id} active={m.user_id === c.assignee_id} onClick={() => { patch.mutate({ id: c.id, body: { assignee_id: m.user_id } }); close(); }}><Avatar name={m.name || m.email} size={22} />{m.name || m.email}</MenuItem>)}
                        </>
                      )}
                    </Menu>
                  </td>
                )}
                <td className="px-3 py-2" onClick={(e) => e.stopPropagation()}><ExportBlock clip={c} projectId={project.id} /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Sticky action bar for selected clips. */
export function BulkBar({ sel, clips, projectId, onClear }: { sel: string[]; clips: Clip[]; projectId: string; onClear: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { workspace } = useAuth();
  const { data: members } = useMembers();
  const [sched, setSched] = useState(false);
  const exported = clips.filter((c) => sel.includes(c.id) && c.export_status === "done").map((c) => c.id);
  const refresh = () => { qc.invalidateQueries({ queryKey: ["project", projectId] }); qc.invalidateQueries({ queryKey: ["board"] }); };
  const exp = useMutation({
    mutationFn: () => api<{ clips: Clip[]; errors: { message: string }[] }>("/api/clips/export-batch", { method: "POST", json: { clip_ids: sel } }),
    onSuccess: (r) => { refresh(); if (r.errors.length) openUpgrade(r.errors[0].message); else toast(`Exporting ${r.clips.length} clips`, "ok"); onClear(); },
  });
  const bulk = useMutation({
    mutationFn: (body: Record<string, unknown>) => api<{ updated: number }>("/api/clips/bulk", { method: "POST", json: { clip_ids: sel, ...body } }),
    onSuccess: (r) => { refresh(); toast(`Updated ${r.updated} clips`, "ok"); },
  });
  if (!sel.length) return null;
  return (
    <>
      <div className="glass anim-rise sticky bottom-20 z-30 mt-4 flex flex-wrap items-center gap-2 rounded-2xl border p-2 shadow-2xl md:bottom-4">
        <span className="px-2 text-sm font-bold">{sel.length} selected</span>
        <Button size="sm" loading={exp.isPending} onClick={() => exp.mutate()}><MagicWand weight="fill" className="h-4 w-4" /> Export</Button>
        <Button size="sm" variant="secondary" onClick={() => setSched(true)}><CalendarPlus className="h-4 w-4" /> Schedule</Button>
        {isTeam(workspace) && (
          <>
            <Menu trigger={<Button size="sm" variant="secondary">Status</Button>}>
              {(close) => Object.entries(STATUS).map(([k, v]) => <MenuItem key={k} onClick={() => { bulk.mutate({ status: k }); close(); }}>{v.label}</MenuItem>)}
            </Menu>
            <Menu trigger={<Button size="sm" variant="secondary">Assign</Button>}>
              {(close) => (members ?? []).map((m) => <MenuItem key={m.user_id} onClick={() => { bulk.mutate({ assignee_id: m.user_id }); close(); }}><Avatar name={m.name || m.email} size={22} />{m.name || m.email}</MenuItem>)}
            </Menu>
          </>
        )}
        {exported.length > 0 && (
          <Button size="sm" variant="secondary" onClick={() => downloadAuthedPost(exported).catch((e) => toast(e.message, "error"))}><DownloadSimple className="h-4 w-4" /> ZIP ({exported.length})</Button>
        )}
        <button onClick={onClear} className="ml-auto rounded-lg p-2 text-ink-3 hover:bg-surface-2" aria-label="Clear selection"><X className="h-4 w-4" /></button>
      </div>
      <BulkScheduleSheet open={sched} onClose={() => setSched(false)} clips={clips.filter((c) => sel.includes(c.id))} onDone={() => { refresh(); onClear(); }} />
    </>
  );
}

async function downloadAuthedPost(ids: string[]) {
  const { authHeaders } = await import("../lib/api");
  const res = await fetch("/api/clips/zip", { method: "POST", headers: { ...authHeaders(), "Content-Type": "application/json" }, body: JSON.stringify({ clip_ids: ids }) });
  if (!res.ok) throw new Error("Couldn't build the ZIP");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(await res.blob());
  a.download = "clips.zip";
  a.click();
}
void downloadAuthed;

/** Spread many clips across days at chosen times (e.g. 1/day at 19:00). */
export function BulkScheduleSheet({ open, onClose, clips, onDone }: { open: boolean; onClose: () => void; clips: Clip[]; onDone: () => void }) {
  const toast = useToast();
  const [plats, setPlats] = useState<string[]>(["instagram", "youtube"]);
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const [start, setStart] = useState(tomorrow);
  const [perDay, setPerDay] = useState<"1" | "2" | "3">("1");
  const [times, setTimes] = useState(["19:00", "12:00", "21:00"]);
  const [busy, setBusy] = useState(false);
  const plan = useMemo(() => {
    const n = +perDay;
    const ts = times.slice(0, n).sort();
    return clips.map((c, i) => {
      const d = new Date(`${start}T${ts[i % n]}:00`);
      d.setDate(d.getDate() + Math.floor(i / n));
      return { clip: c, at: d };
    });
  }, [clips, start, perDay, times]);
  const save = async () => {
    setBusy(true);
    try {
      const r = await api<{ created: number }>("/api/calendar/batch", { method: "POST", json: { items: plan.map((p) => ({ clip_id: p.clip.id, at: p.at.toISOString() })), platforms: plats } });
      toast(`Scheduled ${r.created} posts`, "ok");
      onDone();
      onClose();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet open={open} onClose={onClose} title={`Schedule ${clips.length} clips`} wide
      footer={<Button className="w-full" loading={busy} disabled={!plats.length} onClick={save}><CalendarPlus className="h-4 w-4" /> Schedule {plan.length * plats.length} posts</Button>}>
      <div className="grid gap-5 md:grid-cols-2">
        <div className="space-y-4">
          <div className="grid grid-cols-5 gap-2">
            {PLATFORMS.map((p) => {
              const on = plats.includes(p);
              return <button key={p} onClick={() => setPlats(on ? plats.filter((x) => x !== p) : [...plats, p])} className={clsx("flex flex-col items-center gap-1 rounded-xl p-1.5 transition", on ? "bg-brand/10" : "opacity-45 grayscale")}><BrandIcon id={p} size={32} /><span className="text-[10px]">{platformName(p)}</span></button>;
            })}
          </div>
          <label className="block text-xs text-ink-3">Start date<Input type="date" value={start} onChange={(e) => setStart(e.target.value)} className="mt-1" /></label>
          <div><div className="mb-1 text-xs text-ink-3">Posts per day</div><Segmented value={perDay} onChange={setPerDay} options={[{ value: "1", label: "1 / day" }, { value: "2", label: "2 / day" }, { value: "3", label: "3 / day" }]} /></div>
          <div className="flex gap-2">{times.slice(0, +perDay).map((t, i) => <Input key={i} type="time" value={t} onChange={(e) => setTimes(times.map((x, j) => (j === i ? e.target.value : x)))} />)}</div>
        </div>
        <div className="max-h-80 space-y-1.5 overflow-y-auto">
          {plan.map((p) => (
            <div key={p.clip.id} className="flex items-center gap-2 rounded-xl bg-surface-2 px-3 py-2 text-sm">
              <span className="tabular w-32 shrink-0 text-xs font-semibold text-brand">{p.at.toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span>
              <span className="truncate">{p.clip.title}</span>
            </div>
          ))}
        </div>
      </div>
    </Sheet>
  );
}

/** Desktop side drawer: preview + quick actions without leaving the list. */
export function PreviewDrawer({ clip, project, onClose }: { clip: Clip | null; project: Project; onClose: () => void }) {
  if (!clip) return null;
  return createPortal(<DrawerBody clip={clip} project={project} onClose={onClose} />, document.body);
}

function DrawerBody({ clip, project, onClose }: { clip: Clip; project: Project; onClose: () => void }) {
  const thumb = clip.cover?.url || (project.video_id ? `https://i.ytimg.com/vi/${project.video_id}/hqdefault.jpg` : project.thumbnail_url);
  return (
    <aside className="glass anim-rise fixed inset-y-0 right-0 z-40 hidden w-[380px] flex-col border-l pt-safe shadow-2xl lg:flex">
      <div className="flex items-center gap-2 border-b border-line p-3">
        <div className="min-w-0 flex-1 truncate text-sm font-bold">{clip.title}</div>
        <Link to={`/clips/${clip.id}`}><Button size="sm" variant="secondary"><ArrowSquareOut className="h-4 w-4" /> Editor</Button></Link>
        <button onClick={onClose} className="rounded-lg p-1.5 text-ink-2 hover:bg-surface-2" aria-label="Close"><X className="h-5 w-5" /></button>
      </div>
      <div className="flex-1 space-y-4 overflow-y-auto p-4">
        <div className="mx-auto aspect-[9/16] w-56 overflow-hidden rounded-2xl bg-black shadow-xl">
          {clip.export_status === "done" ? <video key={clip.id} src={clip.video_url} poster={clip.thumb_url} controls playsInline className="h-full w-full object-contain" />
            : project.source_media_url ? <video key={clip.id} src={`${project.source_media_url}#t=${clip.start},${clip.end}`} controls playsInline className="h-full w-full object-cover" />
              : project.video_id ? <iframe title={clip.title} className="h-full w-full" src={`https://www.youtube.com/embed/${project.video_id}?start=${Math.floor(clip.start)}&end=${Math.ceil(clip.end)}`} />
                : <Thumb src={thumb} className="h-full w-full object-cover" />}
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Badge tone="brand">Score {(clip.score / 10).toFixed(1)}</Badge><Badge>{fmtDuration(clip.duration)}</Badge><Badge tone={STATUS[clip.status].tone}>{STATUS[clip.status].label}</Badge>
        </div>
        {clip.hook && <div><div className="text-xs font-semibold uppercase tracking-wide text-ink-3">Hook</div><p className="text-sm font-semibold">{clip.hook}</p></div>}
        {(clip.reason || clip.ai?.score) && <div><div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-ink-3">Why this clip</div><ScoreBreakdown clip={clip} /></div>}
        {clip.caption_text && <div><div className="text-xs font-semibold uppercase tracking-wide text-ink-3">Caption</div><p className="text-sm text-ink-2">{clip.caption_text} <span className="text-brand">{clip.hashtags.join(" ")}</span></p></div>}
        <ExportBlock clip={clip} projectId={project.id} full />
      </div>
    </aside>
  );
}
