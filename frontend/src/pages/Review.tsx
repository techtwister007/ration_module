import { ChatCircleDots, CheckCircle, Copy, PencilSimpleLine, Play } from "@phosphor-icons/react";
import { useMutation, useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { ThemeToggle } from "../components/Shell";
import { Badge, Button, Card, Empty, Input, Segmented, Skeleton, Textarea, useToast } from "../components/ui";
import { api } from "../lib/api";
import { fmtPrecise, timeAgo } from "../lib/format";
import type { CommentT } from "../lib/types";
import { copyText } from "../lib/clipboard";

interface PortalClip {
  id: string; title: string; status: string; duration: number; caption_text: string; hashtags: string[]; video_url: string; thumb_url: string;
  cover_url: string; source: { url: string; start: number; end: number } | null; youtube: { id: string; start: number; end: number } | null; comments: CommentT[];
}
interface Portal { client: { name: string; color: string }; agency: { name: string; color: string; logo_url: string }; clips: PortalClip[] }

/** Public client review portal: no login. White-labeled with the agency's brand. */
export default function ReviewPortal() {
  const { token = "" } = useParams();
  const [name, setName] = useState(() => {
    try {
      return localStorage.getItem("ck_reviewer") || "";
    } catch {
      return "";
    }
  });
  const [filter, setFilter] = useState<"todo" | "all">("todo");
  const q = useQuery({ queryKey: ["portal", token], queryFn: () => api<Portal>(`/api/review/${token}`), retry: false, refetchInterval: 30000 });
  useEffect(() => {
    try {
      localStorage.setItem("ck_reviewer", name);
    } catch {
      /* ignore */
    }
  }, [name]);
  if (q.error) return <div className="mx-auto mt-20 max-w-md px-4"><Empty icon={<CheckCircle className="h-8 w-8" />} title="This review link is no longer valid" text="Ask your agency for a new link." /></div>;
  if (!q.data) return <div className="mx-auto max-w-5xl space-y-4 p-6"><Skeleton className="h-16" /><Skeleton className="h-96" /></div>;
  const { client, agency, clips } = q.data;
  const shown = clips.filter((c) => filter === "all" || ["review", "changes"].includes(c.status));
  return (
    <div className="min-h-dvh">
      <header className="glass sticky top-0 z-20 border-b">
        <div className="mx-auto flex h-16 max-w-5xl items-center gap-3 px-4">
          {agency.logo_url ? <img src={agency.logo_url} alt="" className="h-9 w-9 rounded-xl object-contain" /> : <span className="h-9 w-9 rounded-xl" style={{ background: agency.color }} />}
          <div className="min-w-0 flex-1"><div className="truncate font-bold">{agency.name}</div><div className="text-xs text-ink-3">Clips for {client.name}</div></div>
          <ThemeToggle compact />
        </div>
      </header>
      <main className="mx-auto max-w-5xl space-y-5 px-4 py-6">
        <Card className="anim-rise flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
          <div className="flex-1"><div className="font-semibold">Hi{name ? ` ${name}` : ""} 👋 Review your clips</div><div className="text-sm text-ink-2">Approve, or tell the team what to change. No login needed.</div></div>
          <Input placeholder="Your name" value={name} onChange={(e) => setName(e.target.value)} className="sm:w-48" />
        </Card>
        <Segmented value={filter} onChange={setFilter} className="w-64" options={[{ value: "todo", label: `To review (${clips.filter((c) => ["review", "changes"].includes(c.status)).length})` }, { value: "all", label: `All (${clips.length})` }]} />
        {shown.length === 0 ? <Empty icon={<CheckCircle weight="duotone" className="h-8 w-8" />} title="All caught up!" text="Nothing waiting for your review right now." /> : (
          <div className="stagger grid gap-5 md:grid-cols-2">{shown.map((c) => <PortalCard key={c.id} c={c} token={token} name={name} accent={agency.color} onDone={() => q.refetch()} />)}</div>
        )}
      </main>
    </div>
  );
}

function PortalCard({ c, token, name, accent, onDone }: { c: PortalClip; token: string; name: string; accent: string; onDone: () => void }) {
  const toast = useToast();
  const [mode, setMode] = useState<"none" | "changes" | "comment">("none");
  const [text, setText] = useState("");
  const [play, setPlay] = useState(false);
  const act = useMutation({
    mutationFn: (action: string) => api(`/api/review/${token}/clips/${c.id}/${action}`, { method: "POST", json: { name: name || "Client", text } }),
    onSuccess: (_, action) => { setText(""); setMode("none"); toast(action === "approve" ? "Approved — thank you!" : "Sent to the team", "ok"); onDone(); },
    onError: (e) => toast((e as Error).message, "error"),
  });
  const tone = c.status === "approved" || c.status === "posted" ? "ok" : c.status === "changes" ? "warn" : "brand";
  return (
    <Card className="overflow-hidden">
      <div className="relative aspect-[9/16] max-h-[560px] w-full bg-black">
        {c.video_url ? (
          play ? <video src={c.video_url} controls autoPlay playsInline className="h-full w-full object-contain" /> : (
            <button className="group absolute inset-0" onClick={() => setPlay(true)} aria-label="Play">
              <img src={c.cover_url || c.thumb_url} alt="" className="h-full w-full object-cover" />
              <span className="absolute inset-0 m-auto flex h-14 w-14 items-center justify-center rounded-full bg-white/90 shadow-xl transition group-hover:scale-110"><Play weight="fill" className="ml-1 h-6 w-6 text-black" /></span>
            </button>
          )
        ) : c.source ? (
          <video src={`${c.source.url}#t=${c.source.start},${c.source.end}`} controls playsInline className="h-full w-full object-cover" />
        ) : c.youtube ? (
          <iframe title={c.title} className="h-full w-full" src={`https://www.youtube.com/embed/${c.youtube.id}?start=${Math.floor(c.youtube.start)}&end=${Math.ceil(c.youtube.end)}&playsinline=1`} allow="autoplay; encrypted-media" />
        ) : null}
        <Badge tone={tone} className="absolute left-3 top-3">{c.status === "changes" ? "Changes requested" : c.status}</Badge>
      </div>
      <div className="space-y-3 p-4">
        <div className="font-bold">{c.title}</div>
        {c.caption_text && (
          <div className="rounded-2xl bg-surface-2 p-3 text-sm text-ink-2">
            <div className="mb-1 flex justify-between text-xs text-ink-3">Caption <button onClick={() => copyText(c.caption_text)}><Copy className="h-3.5 w-3.5" /></button></div>
            {c.caption_text} <span className="text-brand">{c.hashtags.join(" ")}</span>
          </div>
        )}
        {c.comments.length > 0 && (
          <div className="space-y-1.5">{c.comments.map((m) => <div key={m.id} className={clsx("rounded-xl px-3 py-2 text-sm", m.is_client ? "bg-amber-400/10" : "bg-surface-2")}><span className="text-xs text-ink-3"><b className="text-ink">{m.author}</b> {m.t !== null && `@ ${fmtPrecise(m.t)}`} · {timeAgo(m.created_at)}</span><div>{m.text}</div></div>)}</div>
        )}
        {mode !== "none" && (
          <div className="anim-rise space-y-2">
            <Textarea rows={3} autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder={mode === "changes" ? "What should we change? e.g. “cut the first 3 seconds”" : "Write a comment"} />
            <div className="flex gap-2"><Button variant="secondary" onClick={() => setMode("none")}>Cancel</Button><Button className="flex-1" loading={act.isPending} disabled={!text.trim()} onClick={() => act.mutate(mode)}>Send</Button></div>
          </div>
        )}
        {mode === "none" && (
          <div className="flex gap-2">
            {c.status !== "approved" && c.status !== "posted" && (
              <Button className="flex-1" loading={act.isPending} onClick={() => act.mutate("approve")} style={{ backgroundImage: `linear-gradient(135deg, ${accent}, #22c55e)` }}><CheckCircle weight="fill" className="h-4 w-4" /> Approve</Button>
            )}
            <Button variant="secondary" onClick={() => setMode("changes")}><PencilSimpleLine className="h-4 w-4" /> Changes</Button>
            <Button variant="ghost" aria-label="Comment" onClick={() => setMode("comment")}><ChatCircleDots className="h-4 w-4" /></Button>
          </div>
        )}
      </div>
    </Card>
  );
}
