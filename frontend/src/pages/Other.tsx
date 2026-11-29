import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Film, FolderOpen, LogOut, Play, Shield, Wand2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { downloadUrl, ShareButton } from "../components/ClipActions";
import { ProjectCard, ProjectGridSkeleton } from "../components/ProjectCard";
import { Button, Card, Empty, Input, Spinner, useToast } from "../components/ui";
import { PlanCards } from "../components/UpgradeSheet";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { extractYouTubeUrl, fmtDuration } from "../lib/format";
import { useInstall } from "../lib/hooks";
import type { Clip, Project } from "../lib/types";

export function ProjectsPage() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["projects"],
    queryFn: () => api<{ projects: Project[] }>("/api/projects").then((r) => r.projects),
    refetchInterval: (x) => (x.state.data?.some((p) => p.status === "queued" || p.status === "processing") ? 2500 : false),
  });
  const del = useMutation({
    mutationFn: (p: Project) => api(`/api/projects/${p.id}`, { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["projects"] }),
  });
  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-bold">All projects {q.data ? <span className="text-ink-3">({q.data.length})</span> : null}</h1>
      {q.isLoading ? (
        <ProjectGridSkeleton n={6} />
      ) : q.data?.length ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {q.data.map((p) => (
            <ProjectCard key={p.id} p={p} onDelete={(x) => confirm(`Delete "${x.title}" and its clips?`) && del.mutate(x)} />
          ))}
        </div>
      ) : (
        <Empty icon={<FolderOpen className="h-8 w-8" />} title="No projects yet" text="Create your first one in seconds."
          action={<Link to="/"><Button><Wand2 className="h-4 w-4" /> Create clips</Button></Link>} />
      )}
    </div>
  );
}

export function ExportsPage() {
  const q = useQuery({ queryKey: ["exports"], queryFn: () => api<{ clips: Clip[] }>("/api/clips/recent").then((r) => r.clips) });
  const [playing, setPlaying] = useState<string | null>(null);
  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-bold">My clips</h1>
      {q.isLoading ? (
        <Spinner />
      ) : q.data?.length ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {q.data.map((c) => (
            <div key={c.id} className="overflow-hidden rounded-2xl border border-line bg-surface">
              <div className="relative aspect-[9/16] bg-black">
                {playing === c.id ? (
                  <video src={c.video_url} autoPlay controls playsInline className="h-full w-full object-contain" />
                ) : (
                  <button onClick={() => setPlaying(c.id)} className="absolute inset-0" aria-label="Play">
                    <img src={c.thumb_url} alt="" loading="lazy" className="h-full w-full object-cover" />
                    <span className="absolute inset-0 m-auto flex h-11 w-11 items-center justify-center rounded-full bg-white/90">
                      <Play className="ml-0.5 h-5 w-5 fill-black text-black" />
                    </span>
                    <span className="absolute right-2 top-2 rounded bg-black/70 px-1.5 text-[11px]">{fmtDuration(c.duration)}</span>
                  </button>
                )}
              </div>
              <div className="space-y-2 p-2.5">
                <Link to={`/clips/${c.id}`} className="line-clamp-2 text-xs font-semibold leading-snug">{c.title}</Link>
                <div className="flex gap-1.5">
                  <ShareButton clip={c} compact />
                  <a href={downloadUrl(c)} aria-label="Download">
                    <Button size="sm" variant="secondary"><Download className="h-4 w-4" /></Button>
                  </a>
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <Empty icon={<Film className="h-8 w-8" />} title="No exported clips yet" text="Open a project and tap Export on the clips you like." />
      )}
    </div>
  );
}

export function PricingPage() {
  const { usage } = useAuth();
  return (
    <div className="space-y-8">
      <div className="text-center">
        <h1 className="text-3xl font-extrabold tracking-tight">Simple pricing. <span className="text-grad">Half what others charge.</span></h1>
        <p className="mt-2 text-ink-2">
          {usage ? <>You're on <b>{usage.plan.name}</b> · {usage.videos_left} videos left{usage.plan_expires_at ? ` · renews manually on ${new Date(usage.plan_expires_at).toLocaleDateString()}` : ""}</> : null}
        </p>
      </div>
      <PlanCards />
      <div className="mx-auto max-w-2xl space-y-3 text-sm">
        {[
          ["What counts as a video?", "Each link or upload you turn into clips uses 1 video. If processing fails, it's refunded automatically."],
          ["Do plans auto-renew?", "No. You pay for 30 days at a time with UPI or card — no surprise charges."],
          ["Which languages work?", "English, Hindi, Hinglish, Tamil, Telugu, Bengali, Marathi and 50+ more. Captions keep your language."],
          ["Can I edit clips?", "Yes — trim, change caption style and text, framing, aspect ratio and the hook title, then re-export for free."],
        ].map(([q, a]) => (
          <details key={q} className="rounded-xl border border-line bg-surface p-4">
            <summary className="cursor-pointer font-semibold">{q}</summary>
            <p className="mt-2 text-ink-2">{a}</p>
          </details>
        ))}
      </div>
    </div>
  );
}

export function AccountPage() {
  const { user, usage, logout } = useAuth();
  const { canInstall, install } = useInstall();
  const nav = useNavigate();
  return (
    <div className="mx-auto max-w-xl space-y-4">
      <h1 className="text-2xl font-bold">Account</h1>
      <Card className="p-5">
        <div className="text-lg font-semibold">{user?.name}</div>
        <div className="text-sm text-ink-2">{user?.email}</div>
      </Card>
      {usage && (
        <Card className="space-y-3 p-5">
          <div className="flex items-center justify-between">
            <div>
              <div className="text-xs uppercase tracking-wide text-ink-3">Plan</div>
              <div className="text-lg font-semibold">{usage.plan.name}</div>
            </div>
            <Link to="/pricing"><Button size="sm">{usage.plan.id === "trial" ? "Upgrade" : "Extend"}</Button></Link>
          </div>
          <div className="text-sm text-ink-2">
            {usage.videos_used} used · <b className="text-ink">{usage.videos_left} videos left</b>
            {usage.plan.lifetime ? " (free trial)" : " this period"}
          </div>
          {usage.plan_expires_at && <div className="text-xs text-ink-3">Valid until {new Date(usage.plan_expires_at).toLocaleString()}</div>}
        </Card>
      )}
      {canInstall && (
        <Button variant="secondary" className="w-full" onClick={install}>
          <Download className="h-4 w-4" /> Install ClipKaro on this device
        </Button>
      )}
      {user?.is_admin && (
        <Link to="/admin"><Button variant="secondary" className="w-full"><Shield className="h-4 w-4" /> Admin dashboard</Button></Link>
      )}
      <Button variant="danger" className="w-full" onClick={() => { logout(); nav("/login"); }}>
        <LogOut className="h-4 w-4" /> Log out
      </Button>
    </div>
  );
}

interface Stats {
  providers: { kind: string; provider: string; op: string; calls: number; success_rate: number; avg_ms: number; cost_usd: number }[];
  recent_errors: { provider: string; op: string; error: string; at: string }[];
  users: number;
  paid_users: number;
  projects: number;
  trial_spend_24h_usd: number;
  trial_daily_budget_usd: number;
}

export function AdminPage() {
  const toast = useToast();
  const q = useQuery({ queryKey: ["admin"], queryFn: () => api<Stats>("/api/admin/stats"), refetchInterval: 15000 });
  const [email, setEmail] = useState("");
  const [plan, setPlan] = useState("starter");
  const grant = useMutation({
    mutationFn: () => api("/api/admin/grant", { method: "POST", json: { email, plan, days: 30 } }),
    onSuccess: () => toast("Plan granted", "ok"),
    onError: (e) => toast((e as Error).message, "error"),
  });
  if (!q.data) return <Spinner />;
  const s = q.data;
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Admin</h1>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          ["Users", s.users],
          ["Paid users", s.paid_users],
          ["Projects", s.projects],
          ["Free-tier spend (24h)", `$${s.trial_spend_24h_usd.toFixed(3)} / $${s.trial_daily_budget_usd}`],
        ].map(([l, v]) => (
          <Card key={l as string} className="p-4">
            <div className="text-xs text-ink-3">{l}</div>
            <div className="mt-1 text-xl font-bold">{v}</div>
          </Card>
        ))}
      </div>
      <Card className="overflow-x-auto p-0">
        <div className="border-b border-line p-4 font-semibold">Providers (last 7 days)</div>
        <table className="w-full min-w-[560px] text-sm">
          <thead className="text-left text-xs text-ink-3">
            <tr>{["Kind", "Provider", "Operation", "Calls", "Success", "Avg time", "Cost"].map((h) => <th key={h} className="px-4 py-2 font-medium">{h}</th>)}</tr>
          </thead>
          <tbody>
            {s.providers.map((p) => (
              <tr key={p.kind + p.provider + p.op} className="border-t border-line">
                <td className="px-4 py-2 text-ink-2">{p.kind.replace("_", " ")}</td>
                <td className="px-4 py-2 font-semibold">{p.provider}</td>
                <td className="px-4 py-2">{p.op}</td>
                <td className="px-4 py-2 tabular-nums">{p.calls}</td>
                <td className={`px-4 py-2 tabular-nums ${p.success_rate < 90 ? "text-amber-300" : "text-emerald-300"}`}>{p.success_rate}%</td>
                <td className="px-4 py-2 tabular-nums">{(p.avg_ms / 1000).toFixed(1)}s</td>
                <td className="px-4 py-2 tabular-nums">${p.cost_usd.toFixed(4)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      {s.recent_errors.length > 0 && (
        <Card className="p-4">
          <div className="mb-2 font-semibold">Recent provider errors</div>
          <ul className="space-y-2 text-xs">
            {s.recent_errors.map((e, i) => (
              <li key={i} className="rounded-lg bg-surface-2 p-2"><b>{e.provider}/{e.op}</b> <span className="text-ink-3">{new Date(e.at).toLocaleString()}</span><div className="mt-1 break-words text-ink-2">{e.error}</div></li>
            ))}
          </ul>
        </Card>
      )}
      <Card className="space-y-3 p-4">
        <div className="font-semibold">Grant a plan (manual payments / support)</div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input placeholder="user@email.com" value={email} onChange={(e) => setEmail(e.target.value)} />
          <select value={plan} onChange={(e) => setPlan(e.target.value)} className="h-11 rounded-xl border border-line bg-surface-2 px-3 text-sm">
            <option value="starter">Starter · 30 days</option>
            <option value="pro">Pro · 30 days</option>
            <option value="trial">Reset to trial</option>
          </select>
          <Button onClick={() => grant.mutate()} loading={grant.isPending} disabled={!email}>Grant</Button>
        </div>
      </Card>
    </div>
  );
}

/** PWA share target: YouTube app → Share → ClipKaro lands here. */
export function SharePage() {
  const [sp] = useSearchParams();
  const nav = useNavigate();
  useEffect(() => {
    const found = extractYouTubeUrl([sp.get("url"), sp.get("text"), sp.get("title")].filter(Boolean).join(" "));
    nav("/", { replace: true, state: found ? { url: found } : {} });
  }, [sp, nav]);
  return <div className="flex justify-center py-24"><Spinner /></div>;
}
