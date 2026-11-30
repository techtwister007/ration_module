import { ArrowClockwise, Gauge, Megaphone, Plugs, Receipt, ShieldWarning, Tag, Users } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useEffect, useState } from "react";
import { Badge, Button, Card, Field, Input, PageHeader, Segmented, Select, Skeleton, Switch, Textarea, useToast } from "../components/ui";
import { api, setToken } from "../lib/api";
import { timeAgo } from "../lib/format";

type Tab = "overview" | "users" | "providers" | "growth" | "ops" | "money";
const TABS: { id: Tab; label: string; icon: typeof Gauge }[] = [
  { id: "overview", label: "Overview", icon: Gauge }, { id: "users", label: "Users", icon: Users }, { id: "providers", label: "Providers", icon: Plugs },
  { id: "growth", label: "Growth", icon: Tag }, { id: "ops", label: "Ops & safety", icon: ShieldWarning }, { id: "money", label: "Payments", icon: Receipt },
];

export default function AdminPage() {
  const [tab, setTab] = useState<Tab>("overview");
  return (
    <div>
      <PageHeader title="Owner console" subtitle="Business health, users, providers and safety — all live." />
      <div className="no-scrollbar -mx-4 mb-5 flex gap-1.5 overflow-x-auto px-4">
        {TABS.map((t) => (
          <button key={t.id} onClick={() => setTab(t.id)} className={clsx("flex h-10 shrink-0 items-center gap-2 rounded-xl px-3.5 text-sm font-semibold transition", tab === t.id ? "depth text-ink" : "text-ink-2 hover:bg-surface-2")}>
            <t.icon className={clsx("h-4 w-4", tab === t.id && "text-brand")} weight={tab === t.id ? "duotone" : "regular"} />{t.label}
          </button>
        ))}
      </div>
      <div key={tab} className="anim-rise">
        {tab === "overview" && <Overview />}
        {tab === "users" && <UsersTab />}
        {tab === "providers" && <ProvidersTab />}
        {tab === "growth" && <GrowthTab />}
        {tab === "ops" && <OpsTab />}
        {tab === "money" && <MoneyTab />}
      </div>
    </div>
  );
}

interface Overview {
  users: number; new_7d: number; active_7d: number; paying_workspaces: number; mrr_inr: number; revenue_30d_inr: number;
  api_cost_30d_usd: number; api_cost_30d_inr: number; conversion_pct: number; projects: number; trial_spend_24h_usd: number;
  trial_daily_budget_usd: number; queue: Record<string, number>; series: { date: string; signups: number; revenue: number }[];
}

function Stat({ label, value, sub, tone }: { label: string; value: React.ReactNode; sub?: string; tone?: string }) {
  return <Card className="p-4"><div className="text-xs text-ink-3">{label}</div><div className={clsx("tabular mt-1 text-2xl font-extrabold", tone)}>{value}</div>{sub && <div className="text-[11px] text-ink-3">{sub}</div>}</Card>;
}

function Bars({ data, k, color }: { data: { date: string; [k: string]: number | string }[]; k: string; color: string }) {
  const max = Math.max(1, ...data.map((d) => Number(d[k])));
  return (
    <div className="flex h-28 items-end gap-1">
      {data.map((d) => (
        <div key={d.date} className="group relative flex h-full flex-1 flex-col justify-end">
          <div className="rounded-t-md transition-all" style={{ height: `${(Number(d[k]) / max) * 100}%`, minHeight: 2, background: color }} />
          <div className="pointer-events-none absolute -top-7 left-1/2 hidden -translate-x-1/2 whitespace-nowrap rounded-md bg-ink px-1.5 py-0.5 text-[10px] text-bg group-hover:block">{d.date.slice(5)}: {d[k]}</div>
        </div>
      ))}
    </div>
  );
}

function Overview() {
  const q = useQuery({ queryKey: ["admin", "overview"], queryFn: () => api<Overview>("/api/admin/overview"), refetchInterval: 20000 });
  if (!q.data) return <Skeleton className="h-96" />;
  const o = q.data;
  const margin = o.revenue_30d_inr ? Math.round(((o.revenue_30d_inr - o.api_cost_30d_inr) / o.revenue_30d_inr) * 100) : null;
  return (
    <div className="space-y-4">
      <div className="stagger grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="MRR" value={`₹${o.mrr_inr.toLocaleString()}`} sub={`${o.paying_workspaces} paying`} tone="text-brand" />
        <Stat label="Revenue (30d)" value={`₹${o.revenue_30d_inr.toLocaleString()}`} sub={margin !== null ? `${margin}% gross margin` : "—"} />
        <Stat label="API cost (30d)" value={`₹${o.api_cost_30d_inr}`} sub={`$${o.api_cost_30d_usd}`} />
        <Stat label="Conversion" value={`${o.conversion_pct}%`} sub="trial → paid" />
        <Stat label="Users" value={o.users} sub={`+${o.new_7d} this week`} />
        <Stat label="Active (7d)" value={o.active_7d} />
        <Stat label="Free-tier spend (24h)" value={`$${o.trial_spend_24h_usd.toFixed(3)}`} sub={`budget $${o.trial_daily_budget_usd}`} tone={o.trial_spend_24h_usd > o.trial_daily_budget_usd * 0.8 ? "text-amber-500" : ""} />
        <Stat label="Queue" value={`${o.queue.queued ?? 0} / ${o.queue.running ?? 0}`} sub={`${o.queue.failed ?? 0} failed`} />
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <Card className="p-4"><div className="mb-3 text-sm font-semibold">Signups · 14 days</div><Bars data={o.series} k="signups" color="linear-gradient(#8b5cf6,#a78bfa)" /></Card>
        <Card className="p-4"><div className="mb-3 text-sm font-semibold">Revenue (₹) · 14 days</div><Bars data={o.series} k="revenue" color="linear-gradient(#ec4899,#f472b6)" /></Card>
      </div>
    </div>
  );
}

interface AUser { id: string; email: string; name: string; plan: string; videos_used: number; videos_left: number; cost_usd: number; suspended: boolean; last_seen: string | null; created_at: string; teams: { id: string; name: string; plan: string }[] }

function UsersTab() {
  const toast = useToast();
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const [sel, setSel] = useState<AUser | null>(null);
  const [plan, setPlan] = useState("starter");
  const [videos, setVideos] = useState(5);
  const [ws, setWs] = useState("");
  const users = useQuery({ queryKey: ["admin", "users", q], queryFn: () => api<{ users: AUser[] }>(`/api/admin/users?q=${encodeURIComponent(q)}`).then((r) => r.users) });
  const act = useMutation({
    mutationFn: (body: Record<string, unknown>) => api<{ token?: string }>(`/api/admin/users/${sel!.id}/action`, { method: "POST", json: { ...body, workspace_id: ws || null } }),
    onSuccess: (r, body) => {
      qc.invalidateQueries({ queryKey: ["admin", "users"] });
      if (body.action === "impersonate" && r.token) {
        if (confirm(`Log in as ${sel?.email}? You'll be logged out of your admin session.`)) {
          setToken(r.token);
          location.href = "/";
        }
      } else toast("Done", "ok");
    },
    onError: (e) => toast((e as Error).message, "error"),
  });
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
      <Card className="overflow-hidden">
        <div className="border-b border-line p-3"><Input placeholder="Search email or name" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <div className="max-h-[65vh] overflow-y-auto">
          {(users.data ?? []).map((u) => (
            <button key={u.id} onClick={() => { setSel(u); setWs(""); }} className={clsx("flex w-full items-center gap-3 border-b border-line px-4 py-3 text-left text-sm transition hover:bg-surface-2", sel?.id === u.id && "bg-brand/8")}>
              <div className="min-w-0 flex-1"><div className="truncate font-semibold">{u.email}</div><div className="text-xs text-ink-3">{u.name} · joined {timeAgo(u.created_at)} · seen {timeAgo(u.last_seen)}</div></div>
              <Badge tone={u.plan === "trial" ? "neutral" : "brand"}>{u.plan}</Badge>
              <span className="tabular w-16 text-right text-xs text-ink-3">${u.cost_usd.toFixed(3)}</span>
              {u.suspended && <Badge tone="bad">Suspended</Badge>}
            </button>
          ))}
        </div>
      </Card>
      {sel && (
        <Card className="space-y-4 p-4">
          <div><div className="font-bold">{sel.email}</div><div className="text-xs text-ink-3">{sel.videos_used} videos used · {sel.videos_left} left · API cost ${sel.cost_usd}</div></div>
          {sel.teams.length > 0 && (
            <Field label="Apply to workspace">
              <Select value={ws} onChange={(e) => setWs(e.target.value)}><option value="">Personal</option>{sel.teams.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.plan})</option>)}</Select>
            </Field>
          )}
          <Field label="Grant plan (30 days)">
            <div className="flex gap-2"><Select value={plan} onChange={(e) => setPlan(e.target.value)}><option value="starter">Starter</option><option value="pro">Pro</option><option value="agency">Agency</option></Select>
              <Button onClick={() => act.mutate({ action: "grant", plan })}>Grant</Button></div>
          </Field>
          <Field label="Gift bonus videos">
            <div className="flex gap-2"><Input type="number" min={1} value={videos} onChange={(e) => setVideos(+e.target.value)} /><Button variant="secondary" onClick={() => act.mutate({ action: "bonus", videos })}>Gift</Button></div>
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" onClick={() => act.mutate({ action: "reset_trial" })}>Reset to trial</Button>
            <Button size="sm" variant="secondary" onClick={() => act.mutate({ action: "impersonate" })}>Log in as user</Button>
            <Button size="sm" variant="danger" onClick={() => act.mutate({ action: sel.suspended ? "unsuspend" : "suspend" })}>{sel.suspended ? "Unsuspend" : "Suspend"}</Button>
          </div>
          <p className="text-[11px] text-ink-3">Every action is written to the audit log.</p>
        </Card>
      )}
    </div>
  );
}

interface Stats { providers: { kind: string; provider: string; op: string; calls: number; success_rate: number; avg_ms: number; cost_usd: number }[]; recent_errors: { provider: string; op: string; error: string; at: string }[] }
interface SettingsResp { settings: Record<string, Record<string, string | number>>; defaults: Record<string, string>; plans: Record<string, Record<string, number>> }

function ProvidersTab() {
  const toast = useToast();
  const qc = useQueryClient();
  const s = useQuery({ queryKey: ["admin", "providers"], queryFn: () => api<Stats>("/api/admin/providers"), refetchInterval: 15000 });
  const cfg = useQuery({ queryKey: ["admin", "settings"], queryFn: () => api<SettingsResp>("/api/admin/settings") });
  const [prov, setProv] = useState<Record<string, string>>({});
  const [budget, setBudget] = useState("");
  useEffect(() => {
    if (cfg.data) {
      setProv({ ...cfg.data.defaults, ...(cfg.data.settings.providers as Record<string, string>) });
      setBudget(String(cfg.data.settings.limits?.trial_daily_budget_usd ?? ""));
    }
  }, [cfg.data]);
  const put = useMutation({
    mutationFn: (b: { key: string; value: Record<string, unknown> }) => api("/api/admin/settings", { method: "PUT", json: b }),
    onSuccess: () => { toast("Saved — live within 15 seconds", "ok"); qc.invalidateQueries({ queryKey: ["admin", "settings"] }); },
    onError: (e) => toast((e as Error).message, "error"),
  });
  const LABELS: Record<string, string> = { metadata_providers: "Video info", caption_providers: "Captions", video_sources: "Video download", transcribers: "Speech-to-text", clip_pickers: "Clip picker", llm_model: "AI models", groq_stt_model: "Whisper models" };
  return (
    <div className="space-y-4">
      <Card className="overflow-x-auto p-0">
        <div className="flex items-center justify-between border-b border-line p-4"><div className="font-semibold">Provider health · 7 days</div><Button size="xs" variant="ghost" onClick={() => s.refetch()}><ArrowClockwise className="h-3.5 w-3.5" /></Button></div>
        <table className="w-full min-w-[620px] text-sm">
          <thead className="text-left text-xs text-ink-3"><tr>{["Kind", "Provider", "Operation", "Calls", "Success", "Avg time", "Cost"].map((h) => <th key={h} className="px-4 py-2 font-medium">{h}</th>)}</tr></thead>
          <tbody>
            {(s.data?.providers ?? []).map((p) => (
              <tr key={p.kind + p.provider + p.op} className="border-t border-line">
                <td className="px-4 py-2 text-ink-2">{LABELS[p.kind] ?? p.kind}</td><td className="px-4 py-2 font-semibold">{p.provider}</td><td className="px-4 py-2">{p.op}</td>
                <td className="tabular px-4 py-2">{p.calls}</td>
                <td className="px-4 py-2"><div className="flex items-center gap-2"><div className="h-1.5 w-16 overflow-hidden rounded-full bg-surface-3"><div className={clsx("h-full", p.success_rate < 90 ? "bg-amber-500" : "bg-emerald-500")} style={{ width: `${p.success_rate}%` }} /></div><span className="tabular text-xs">{p.success_rate}%</span></div></td>
                <td className="tabular px-4 py-2">{(p.avg_ms / 1000).toFixed(1)}s</td><td className="tabular px-4 py-2">${p.cost_usd.toFixed(4)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <Card className="space-y-3 p-4">
        <div className="font-semibold">Switch providers live <span className="text-xs font-normal text-ink-3">(comma list, tried left → right)</span></div>
        <div className="grid gap-3 sm:grid-cols-2">
          {Object.keys(LABELS).map((k) => (
            <Field key={k} label={LABELS[k]}><Input value={prov[k] ?? ""} onChange={(e) => setProv({ ...prov, [k]: e.target.value })} placeholder={cfg.data?.defaults[k]} /></Field>
          ))}
        </div>
        <div className="flex gap-2"><Button onClick={() => put.mutate({ key: "providers", value: prov })}>Save providers</Button><Button variant="ghost" onClick={() => put.mutate({ key: "providers", value: {} })}>Reset to .env defaults</Button></div>
      </Card>
      <Card className="space-y-2 p-4">
        <div className="font-semibold">Free-tier kill switch</div>
        <div className="flex gap-2"><Input type="number" step="0.5" min="0" placeholder="Daily budget in USD" value={budget} onChange={(e) => setBudget(e.target.value)} /><Button variant="secondary" onClick={() => put.mutate({ key: "limits", value: { trial_daily_budget_usd: +budget } })}>Save</Button></div>
        <p className="text-xs text-ink-3">When free users' API spend in 24h reaches this, new trial videos pause until it drops. Set 0 to pause the free tier.</p>
      </Card>
      {(s.data?.recent_errors.length ?? 0) > 0 && (
        <Card className="p-4"><div className="mb-2 font-semibold">Recent provider errors</div>
          <ul className="space-y-1.5 text-xs">{s.data!.recent_errors.map((e, i) => <li key={i} className="rounded-xl bg-surface-2 p-2"><b>{e.provider}/{e.op}</b> <span className="text-ink-3">{timeAgo(e.at)}</span><div className="break-words text-ink-2">{e.error}</div></li>)}</ul>
        </Card>
      )}
    </div>
  );
}

function GrowthTab() {
  const toast = useToast();
  const qc = useQueryClient();
  const coupons = useQuery({ queryKey: ["admin", "coupons"], queryFn: () => api<{ coupons: { code: string; kind: string; value: number; used: number; max_uses: number; active: boolean }[] }>("/api/admin/coupons") });
  const cfg = useQuery({ queryKey: ["admin", "settings"], queryFn: () => api<SettingsResp>("/api/admin/settings") });
  const fb = useQuery({ queryKey: ["admin", "feedback"], queryFn: () => api<{ nps: number | null; items: { score: number | null; text: string; user: string; at: string }[] }>("/api/admin/feedback") });
  const [c, setC] = useState({ code: "", kind: "percent", value: 20, max_uses: 100, expires_days: 30 });
  const [plans, setPlans] = useState<Record<string, Record<string, number>>>({});
  useEffect(() => { if (cfg.data) setPlans(cfg.data.plans); }, [cfg.data]);
  const create = useMutation({
    mutationFn: () => api("/api/admin/coupons", { method: "POST", json: c }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["admin", "coupons"] }); toast("Coupon created", "ok"); },
    onError: (e) => toast((e as Error).message, "error"),
  });
  const disable = useMutation({ mutationFn: (code: string) => api(`/api/admin/coupons/${code}`, { method: "DELETE" }), onSuccess: () => qc.invalidateQueries({ queryKey: ["admin", "coupons"] }) });
  const savePlans = useMutation({ mutationFn: () => api("/api/admin/settings", { method: "PUT", json: { key: "plans", value: plans } }), onSuccess: () => toast("Plans updated", "ok") });
  return (
    <div className="space-y-4">
      <Card className="space-y-3 p-4">
        <div className="font-semibold">Coupons & gift codes</div>
        <div className="grid gap-2 sm:grid-cols-5">
          <Input placeholder="CODE" value={c.code} onChange={(e) => setC({ ...c, code: e.target.value.toUpperCase() })} />
          <Select value={c.kind} onChange={(e) => setC({ ...c, kind: e.target.value })}><option value="percent">% off</option><option value="fixed">₹ off</option><option value="videos">Bonus videos</option></Select>
          <Input type="number" value={c.value} onChange={(e) => setC({ ...c, value: +e.target.value })} />
          <Input type="number" value={c.max_uses} onChange={(e) => setC({ ...c, max_uses: +e.target.value })} title="Max uses" />
          <Button disabled={!c.code} onClick={() => create.mutate()}>Create</Button>
        </div>
        <div className="space-y-1.5">
          {(coupons.data?.coupons ?? []).map((x) => (
            <div key={x.code} className="flex items-center gap-3 rounded-xl bg-surface-2 px-3 py-2 text-sm">
              <b className="font-mono">{x.code}</b><span className="text-ink-2">{x.kind === "percent" ? `${x.value}% off` : x.kind === "fixed" ? `₹${x.value} off` : `+${x.value} videos`}</span>
              <span className="tabular ml-auto text-xs text-ink-3">{x.used}/{x.max_uses}</span>
              {x.active ? <Button size="xs" variant="ghost" onClick={() => disable.mutate(x.code)}>Disable</Button> : <Badge>off</Badge>}
            </div>
          ))}
        </div>
      </Card>
      <Card className="space-y-3 p-4">
        <div className="font-semibold">Plans & pricing (live)</div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px] text-sm">
            <thead className="text-left text-xs text-ink-3"><tr><th className="py-1">Plan</th>{["price_inr", "videos", "max_minutes", "exports_per_video", "seats"].map((h) => <th key={h} className="px-1 py-1 font-medium">{h.replace(/_/g, " ")}</th>)}</tr></thead>
            <tbody>
              {Object.entries(plans).map(([pid, p]) => (
                <tr key={pid}><td className="py-1 font-semibold capitalize">{pid}</td>
                  {["price_inr", "videos", "max_minutes", "exports_per_video", "seats"].map((k) => (
                    <td key={k} className="px-1 py-1"><Input className="h-9" type="number" value={p[k] ?? 0} onChange={(e) => setPlans({ ...plans, [pid]: { ...p, [k]: +e.target.value } })} /></td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Button variant="secondary" onClick={() => savePlans.mutate()}>Save plans</Button>
      </Card>
      <Card className="p-4">
        <div className="mb-2 flex items-center justify-between"><div className="font-semibold">Feedback</div><Badge tone={fb.data?.nps && fb.data.nps > 30 ? "ok" : "neutral"}>NPS {fb.data?.nps ?? "—"}</Badge></div>
        <div className="max-h-72 space-y-1.5 overflow-y-auto">{(fb.data?.items ?? []).map((f, i) => <div key={i} className="rounded-xl bg-surface-2 p-2 text-sm"><b>{f.score ?? "–"}</b> · <span className="text-xs text-ink-3">{f.user} · {timeAgo(f.at)}</span><div className="text-ink-2">{f.text}</div></div>)}</div>
      </Card>
    </div>
  );
}

function OpsTab() {
  const toast = useToast();
  const qc = useQueryClient();
  const [status, setStatus] = useState("failed");
  const jobs = useQuery({ queryKey: ["admin", "jobs", status], queryFn: () => api<{ jobs: { id: string; kind: string; ref_id: string; status: string; attempts: number; error: string; created_at: string }[] }>(`/api/admin/jobs?status=${status}`) });
  const audit = useQuery({ queryKey: ["admin", "audit"], queryFn: () => api<{ items: { admin: string; action: string; target: string; at: string }[] }>("/api/admin/audit") });
  const [video, setVideo] = useState("");
  const [reason, setReason] = useState("");
  const [b, setB] = useState({ segment: "all", title: "", body: "", email: false });
  const [banner, setBanner] = useState("");
  const jobAct = useMutation({ mutationFn: ({ id, a }: { id: string; a: string }) => api(`/api/admin/jobs/${id}/${a}`, { method: "POST" }), onSuccess: () => qc.invalidateQueries({ queryKey: ["admin", "jobs"] }) });
  const takedown = useMutation({ mutationFn: () => api<{ removed: number }>("/api/admin/takedown", { method: "POST", json: { video, reason } }), onSuccess: (r) => toast(`Removed ${r.removed} projects`, "ok") });
  const broadcast = useMutation({ mutationFn: () => api<{ sent: number }>("/api/admin/broadcast", { method: "POST", json: b }), onSuccess: (r) => toast(`Sent to ${r.sent} users`, "ok") });
  const saveBanner = useMutation({ mutationFn: () => api("/api/admin/settings", { method: "PUT", json: { key: "banner", value: banner ? { text: banner } : {} } }), onSuccess: () => toast("Banner updated", "ok") });
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card className="space-y-2 p-4 lg:col-span-2">
        <div className="flex items-center justify-between"><div className="font-semibold">Jobs</div><Segmented value={status} onChange={setStatus} className="w-72" options={[{ value: "failed", label: "Failed" }, { value: "queued", label: "Queued" }, { value: "running", label: "Running" }]} /></div>
        {(jobs.data?.jobs ?? []).length === 0 ? <p className="text-sm text-ink-3">No {status} jobs.</p> : jobs.data!.jobs.map((j) => (
          <div key={j.id} className="flex items-center gap-3 rounded-xl bg-surface-2 px-3 py-2 text-sm">
            <Badge>{j.kind}</Badge><span className="truncate text-xs text-ink-3">{j.ref_id} · {timeAgo(j.created_at)} · {j.attempts} tries {j.error && `· ${j.error.slice(0, 60)}`}</span>
            <div className="ml-auto flex gap-1"><Button size="xs" variant="ghost" onClick={() => jobAct.mutate({ id: j.id, a: "retry" })}>Retry</Button>{j.status === "queued" && <Button size="xs" variant="ghost" onClick={() => jobAct.mutate({ id: j.id, a: "cancel" })}>Cancel</Button>}</div>
          </div>
        ))}
      </Card>
      <Card className="space-y-2 p-4">
        <div className="flex items-center gap-2 font-semibold"><ShieldWarning weight="duotone" className="h-5 w-5 text-red-500" /> Copyright takedown (DMCA)</div>
        <Input placeholder="YouTube URL/ID or project id" value={video} onChange={(e) => setVideo(e.target.value)} />
        <Input placeholder="Reason / notice reference" value={reason} onChange={(e) => setReason(e.target.value)} />
        <Button variant="danger" disabled={!video} onClick={() => confirm("Remove all projects for this video across all users?") && takedown.mutate()}>Remove everywhere</Button>
      </Card>
      <Card className="space-y-2 p-4">
        <div className="flex items-center gap-2 font-semibold"><Megaphone weight="duotone" className="h-5 w-5 text-brand" /> Announcements</div>
        <div className="flex gap-2"><Input placeholder="Banner text (empty = hide)" value={banner} onChange={(e) => setBanner(e.target.value)} /><Button variant="secondary" onClick={() => saveBanner.mutate()}>Set</Button></div>
        <Select value={b.segment} onChange={(e) => setB({ ...b, segment: e.target.value })}><option value="all">Everyone</option><option value="trial">Trial users</option><option value="paid">Paying users</option><option value="inactive">Inactive 14d+</option></Select>
        <Input placeholder="Notification title" value={b.title} onChange={(e) => setB({ ...b, title: e.target.value })} />
        <Textarea rows={2} placeholder="Message" value={b.body} onChange={(e) => setB({ ...b, body: e.target.value })} />
        <Switch checked={b.email} onChange={(v) => setB({ ...b, email: v })} label="Also send email" />
        <Button disabled={!b.title} onClick={() => broadcast.mutate()}>Send</Button>
      </Card>
      <Card className="p-4 lg:col-span-2"><div className="mb-2 font-semibold">Audit log</div>
        <div className="max-h-72 space-y-1 overflow-y-auto text-xs">{(audit.data?.items ?? []).map((a, i) => <div key={i} className="flex gap-2 rounded-lg bg-surface-2 px-2 py-1.5"><b>{a.action}</b><span className="text-ink-2">{a.target}</span><span className="ml-auto text-ink-3">{a.admin} · {timeAgo(a.at)}</span></div>)}</div>
      </Card>
    </div>
  );
}

function MoneyTab() {
  const toast = useToast();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["admin", "payments"], queryFn: () => api<{ payments: { id: string; plan: string; amount: number; status: string; provider: string; invoice_no: string; coupon: string; date: string }[] }>("/api/admin/payments") });
  const refund = useMutation({ mutationFn: (id: string) => api(`/api/admin/payments/${id}/refund`, { method: "POST" }), onSuccess: () => { qc.invalidateQueries({ queryKey: ["admin", "payments"] }); toast("Refunded", "ok"); }, onError: (e) => toast((e as Error).message, "error") });
  return (
    <Card className="overflow-x-auto p-0">
      <table className="w-full min-w-[640px] text-sm">
        <thead className="text-left text-xs text-ink-3"><tr>{["Date", "Invoice", "Plan", "Amount", "Coupon", "Via", "Status", ""].map((h) => <th key={h} className="px-4 py-2 font-medium">{h}</th>)}</tr></thead>
        <tbody>{(q.data?.payments ?? []).map((p) => (
          <tr key={p.id} className="border-t border-line"><td className="px-4 py-2">{new Date(p.date).toLocaleDateString()}</td><td className="px-4 py-2 font-mono text-xs">{p.invoice_no}</td><td className="px-4 py-2 capitalize">{p.plan}</td>
            <td className="tabular px-4 py-2">₹{p.amount}</td><td className="px-4 py-2">{p.coupon}</td><td className="px-4 py-2">{p.provider}</td>
            <td className="px-4 py-2"><Badge tone={p.status === "paid" ? "ok" : p.status === "refunded" ? "warn" : "neutral"}>{p.status}</Badge></td>
            <td className="px-4 py-2">{p.status === "paid" && <Button size="xs" variant="ghost" onClick={() => confirm("Refund this payment and end the plan?") && refund.mutate(p.id)}>Refund</Button>}</td></tr>
        ))}</tbody>
      </table>
    </Card>
  );
}
