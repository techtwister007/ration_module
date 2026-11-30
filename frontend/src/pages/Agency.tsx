import {
  ArrowsClockwise, Buildings, ChartBar, Copy, Crown, Palette, Plus, Printer, Trash, UploadSimple, UserPlus, UsersThree,
} from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { BrandIcon } from "../components/BrandIcon";
import { TemplateSample } from "../components/CaptionOverlay";
import { Avatar, Badge, Button, Card, Empty, Field, Input, PageHeader, Segmented, Select, Sheet, Skeleton, Switch, useToast } from "../components/ui";
import { api, ApiError } from "../lib/api";
import { canAdmin, isTeam, useAuth } from "../lib/auth";
import { openUpgrade, useClients, useKits, useTemplates } from "../lib/hooks";
import type { Clip, ClientT, Kit } from "../lib/types";
import { copyText } from "../lib/clipboard";

const COLORS = ["#8b5cf6", "#ec4899", "#f97316", "#22c55e", "#0ea5e9", "#eab308", "#ef4444", "#14b8a6"];

function NeedTeam() {
  return <Empty icon={<UsersThree weight="duotone" className="h-8 w-8" />} title="This is for teams & agencies"
    text="Create a team workspace to add clients, invite teammates and get client approvals."
    action={<Link to="/team?create=1"><Button><Plus className="h-4 w-4" /> Create team workspace</Button></Link>} />;
}

function onErr(toast: ReturnType<typeof useToast>) {
  return (e: unknown) => (e instanceof ApiError && e.status === 402 ? openUpgrade(e.message) : toast((e as Error).message, "error"));
}

/* ------------------------------------------------------------------ clients */
export function ClientsPage() {
  const { workspace, role } = useAuth();
  const [sp] = useSearchParams();
  const toast = useToast();
  const qc = useQueryClient();
  const { data: clients, isLoading } = useClients();
  const [edit, setEdit] = useState<Partial<ClientT> | null>(sp.get("welcome") ? {} : null);
  const save = useMutation({
    mutationFn: (c: Partial<ClientT>) => api(c.id ? `/api/clients/${c.id}` : "/api/clients", { method: c.id ? "PATCH" : "POST",
      json: { name: c.name, color: c.color || COLORS[0], monthly_video_limit: c.monthly_video_limit || null, contact_email: c.contact_email || "" } }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["clients"] }); qc.invalidateQueries({ queryKey: ["kits"] }); setEdit(null); toast("Saved", "ok"); },
    onError: onErr(toast),
  });
  const rotate = useMutation({ mutationFn: (id: string) => api(`/api/clients/${id}/rotate-link`, { method: "POST" }), onSuccess: () => qc.invalidateQueries({ queryKey: ["clients"] }) });
  const archive = useMutation({ mutationFn: (id: string) => api(`/api/clients/${id}`, { method: "DELETE" }), onSuccess: () => qc.invalidateQueries({ queryKey: ["clients"] }) });
  if (!isTeam(workspace)) return <NeedTeam />;
  const link = (c: ClientT) => `${location.origin}/review/${c.review_token}`;
  return (
    <div>
      <PageHeader title="Clients" subtitle="Each client gets a brand kit, its own calendar, limits and a review portal (no login)."
        actions={canAdmin(role) && <Button onClick={() => setEdit({})}><Plus className="h-4 w-4" /> Add client</Button>} />
      {isLoading ? <Skeleton className="h-40" /> : clients?.length ? (
        <div className="stagger grid gap-4 md:grid-cols-2">
          {clients.map((c) => (
            <Card key={c.id} lift className="p-5">
              <div className="flex items-center gap-3">
                <Avatar name={c.name} color={c.color} size={44} />
                <div className="min-w-0 flex-1"><div className="font-bold">{c.name}</div><div className="text-xs text-ink-3">{c.contact_email || "No contact email"}</div></div>
                {canAdmin(role) && <Button size="sm" variant="ghost" onClick={() => setEdit(c)}>Edit</Button>}
              </div>
              <div className="mt-4">
                <div className="mb-1 flex justify-between text-xs"><span className="text-ink-2">Videos this month</span><span className="tabular font-semibold">{c.videos_this_month}{c.monthly_video_limit ? ` / ${c.monthly_video_limit}` : ""}</span></div>
                <div className="h-1.5 overflow-hidden rounded-full bg-surface-3"><div className="h-full rounded-full transition-all" style={{ width: `${c.monthly_video_limit ? Math.min(100, (c.videos_this_month / c.monthly_video_limit) * 100) : 8}%`, background: c.color }} /></div>
              </div>
              <div className="mt-4 flex flex-wrap gap-2">
                <Button size="sm" variant="secondary" onClick={() => copyText(link(c)).then(() => toast("Review link copied — send it to your client", "ok"))}><Copy className="h-4 w-4" /> Review link</Button>
                <Link to={`/report/${c.id}`}><Button size="sm" variant="secondary"><ChartBar className="h-4 w-4" /> Monthly report</Button></Link>
                {canAdmin(role) && <Button size="sm" variant="ghost" onClick={() => confirm("Create a new link? The old one stops working.") && rotate.mutate(c.id)}><ArrowsClockwise className="h-4 w-4" /></Button>}
                {canAdmin(role) && <Button size="sm" variant="ghost" onClick={() => confirm(`Archive ${c.name}?`) && archive.mutate(c.id)} aria-label="Archive"><Trash className="h-4 w-4" /></Button>}
              </div>
            </Card>
          ))}
        </div>
      ) : <Empty icon={<Buildings weight="duotone" className="h-8 w-8" />} title="Add your first client" text="Clients keep each brand's clips, calendar and approvals separate." action={canAdmin(role) && <Button onClick={() => setEdit({})}><Plus className="h-4 w-4" /> Add client</Button>} />}
      <Sheet open={!!edit} onClose={() => setEdit(null)} title={edit?.id ? "Edit client" : "New client"}
        footer={<Button className="w-full" loading={save.isPending} disabled={!edit?.name} onClick={() => edit && save.mutate(edit)}>Save client</Button>}>
        {edit && (
          <div className="space-y-4">
            <Input placeholder="Client / brand name" value={edit.name ?? ""} onChange={(e) => setEdit({ ...edit, name: e.target.value })} autoFocus />
            <Input placeholder="Client contact email (for review notifications)" type="email" value={edit.contact_email ?? ""} onChange={(e) => setEdit({ ...edit, contact_email: e.target.value })} />
            <Field label="Color"><div className="flex gap-2">{COLORS.map((c) => <button key={c} aria-label={c} onClick={() => setEdit({ ...edit, color: c })} className={clsx("h-8 w-8 rounded-full border-2", (edit.color ?? COLORS[0]) === c ? "scale-110 border-ink" : "border-transparent")} style={{ background: c }} />)}</div></Field>
            <Field label="Monthly video limit (optional)" hint="Stops one client from using your whole pool.">
              <Input type="number" min={1} placeholder="No limit" value={edit.monthly_video_limit ?? ""} onChange={(e) => setEdit({ ...edit, monthly_video_limit: e.target.value ? +e.target.value : null })} />
            </Field>
          </div>
        )}
      </Sheet>
    </div>
  );
}

/** Printable monthly client report (Save as PDF from the browser). */
export function ClientReportPage() {
  const { id = "" } = useParams();
  const { data: clients } = useClients();
  const c = clients?.find((x) => x.id === id);
  const q = useQuery({ queryKey: ["board", id, "report"], queryFn: () => api<{ clips: Clip[] }>(`/api/board?client_id=${id}`).then((r) => r.clips) });
  const ex = useQuery({ queryKey: ["exports", id, "report"], queryFn: () => api<{ clips: Clip[] }>(`/api/clips/recent?client_id=${id}`).then((r) => r.clips) });
  const { workspace } = useAuth();
  if (!c || !q.data) return <Skeleton className="h-96" />;
  const all = q.data;
  const count = (s: string) => all.filter((x) => x.status === s).length;
  const top = [...(ex.data ?? [])].sort((a, b) => b.score - a.score).slice(0, 6);
  return (
    <div className="mx-auto max-w-3xl space-y-6 print:max-w-none">
      <div className="flex items-start justify-between">
        <div>
          <div className="text-sm text-ink-3">{workspace?.white_label?.name || workspace?.name} · {new Date().toLocaleDateString(undefined, { month: "long", year: "numeric" })}</div>
          <h1 className="text-3xl font-extrabold">{c.name} — monthly report</h1>
        </div>
        <Button variant="secondary" onClick={() => print()} className="print:hidden"><Printer className="h-4 w-4" /> Save PDF</Button>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[["Videos processed", c.videos_this_month], ["Clips exported", ex.data?.length ?? 0], ["Approved", count("approved") + count("scheduled") + count("posted")], ["Posted", count("posted")]].map(([l, v]) => (
          <Card key={l as string} className="p-4"><div className="text-xs text-ink-3">{l}</div><div className="tabular text-3xl font-extrabold">{v}</div></Card>
        ))}
      </div>
      <Card className="p-5">
        <div className="mb-3 font-semibold">Top clips by viral score</div>
        <div className="grid grid-cols-3 gap-3 sm:grid-cols-6">
          {top.map((t) => <div key={t.id}><img src={t.thumb_url} alt="" className="aspect-[9/16] w-full rounded-xl object-cover" /><div className="mt-1 line-clamp-2 text-[11px]">{t.title}</div><div className="text-[11px] font-bold text-brand">{(t.score / 10).toFixed(1)}</div></div>)}
        </div>
      </Card>
    </div>
  );
}

/* ------------------------------------------------------------------ team */
interface WsDetail {
  id: string; name: string; kind: string; role: string; white_label: { name?: string; color?: string; logo_url?: string };
  members: { id: string; user_id: string; name: string; email: string; role: string }[];
  invites: { token: string; email: string; role: string }[];
  usage: { plan: { id: string; seats: number; white_label: boolean } };
}

export function TeamPage() {
  const { workspace, role, user, switchWorkspace, refresh } = useAuth();
  const [sp, setSp] = useSearchParams();
  const nav = useNavigate();
  const toast = useToast();
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [irole, setIrole] = useState("editor");
  const [wl, setWl] = useState<{ name?: string; color?: string }>({});
  const logoRef = useRef<HTMLInputElement>(null);
  const q = useQuery({ queryKey: ["workspace", workspace?.id], queryFn: () => api<WsDetail>("/api/workspace"), enabled: isTeam(workspace) });
  useEffect(() => {
    if (q.data) setWl({ name: q.data.white_label.name, color: q.data.white_label.color });
  }, [q.data]);
  const create = useMutation({
    mutationFn: () => api<{ workspace: { id: string } }>("/api/workspaces", { method: "POST", json: { name } }),
    onSuccess: async (r) => { await switchWorkspace(r.workspace.id); setSp({}); nav("/clients?welcome=1"); },
    onError: (e) => toast((e as Error).message, "error"),
  });
  const invite = useMutation({
    mutationFn: () => api<{ link: string }>("/api/workspace/invites", { method: "POST", json: { email, role: irole } }),
    onSuccess: (r) => { setEmail(""); qc.invalidateQueries({ queryKey: ["workspace"] }); copyText(r.link); toast("Invite sent — link copied too", "ok"); },
    onError: onErr(toast),
  });
  const act = useMutation({
    mutationFn: ({ path, method, json }: { path: string; method: string; json?: unknown }) => api(path, { method, json }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["workspace"] }); refresh(); },
    onError: onErr(toast),
  });
  const uploadLogo = async (f?: File) => {
    if (!f) return;
    const fd = new FormData();
    fd.append("file", f);
    try {
      await api(`/api/brand-kits/_/asset?kind=wl_logo`, { method: "POST", body: fd });
      qc.invalidateQueries({ queryKey: ["workspace"] });
    } catch (e) {
      onErr(toast)(e);
    }
  };

  if (!isTeam(workspace) || sp.get("create")) {
    return (
      <div className="mx-auto max-w-lg">
        <PageHeader title="Create a team workspace" subtitle="For agencies and teams: clients, brand kits, approvals, shared video pool." />
        <Card className="space-y-4 p-6">
          <Input placeholder="Agency or team name" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
          <Button className="w-full" loading={create.isPending} disabled={!name.trim()} onClick={() => create.mutate()}><Buildings className="h-4 w-4" /> Create workspace</Button>
          <ul className="space-y-1.5 text-sm text-ink-2">
            <li>• Unlimited clients with their own brand kits and calendars</li>
            <li>• Client review portal — approve or request changes, no login</li>
            <li>• Invite editors · one shared video pool · white-label</li>
          </ul>
        </Card>
      </div>
    );
  }
  const d = q.data;
  return (
    <div className="space-y-6">
      <PageHeader title="Team" subtitle={d ? `${d.members.length} of ${d.usage.plan.seats} seats used` : undefined} />
      {!d ? <Skeleton className="h-64" /> : (
        <>
          <Card className="p-5">
            <div className="mb-3 font-semibold">Members</div>
            <div className="stagger space-y-2">
              {d.members.map((m) => (
                <div key={m.id} className="flex items-center gap-3">
                  <Avatar name={m.name || m.email} size={36} />
                  <div className="min-w-0 flex-1"><div className="truncate text-sm font-semibold">{m.name}{m.user_id === user?.id && " (you)"}</div><div className="truncate text-xs text-ink-3">{m.email}</div></div>
                  {m.role === "owner" ? <Badge tone="brand"><Crown weight="fill" className="h-3 w-3" /> Owner</Badge> : canAdmin(role) ? (
                    <Select value={m.role} onChange={(e) => act.mutate({ path: `/api/workspace/members/${m.id}`, method: "PATCH", json: { role: e.target.value } })} className="h-9 w-28 text-xs">
                      <option value="admin">Admin</option><option value="editor">Editor</option>
                    </Select>
                  ) : <Badge>{m.role}</Badge>}
                  {m.role !== "owner" && (canAdmin(role) || m.user_id === user?.id) && (
                    <Button size="sm" variant="ghost" aria-label="Remove" onClick={() => confirm("Remove this member?") && act.mutate({ path: `/api/workspace/members/${m.id}`, method: "DELETE" })}><Trash className="h-4 w-4" /></Button>
                  )}
                </div>
              ))}
              {d.invites.map((i) => (
                <div key={i.token} className="flex items-center gap-3 opacity-70">
                  <Avatar name={i.email} size={36} color="#94a3b8" />
                  <div className="min-w-0 flex-1"><div className="truncate text-sm">{i.email}</div><div className="text-xs text-ink-3">Invited · {i.role}</div></div>
                  {canAdmin(role) && <Button size="sm" variant="ghost" onClick={() => act.mutate({ path: `/api/workspace/invites/${i.token}`, method: "DELETE" })}>Revoke</Button>}
                </div>
              ))}
            </div>
            {canAdmin(role) && (
              <div className="mt-4 flex flex-col gap-2 sm:flex-row">
                <Input placeholder="teammate@email.com" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
                <Select value={irole} onChange={(e) => setIrole(e.target.value)} className="sm:w-32"><option value="editor">Editor</option><option value="admin">Admin</option></Select>
                <Button loading={invite.isPending} disabled={!email} onClick={() => invite.mutate()}><UserPlus className="h-4 w-4" /> Invite</Button>
              </div>
            )}
          </Card>
          {canAdmin(role) && (
            <Card className="space-y-4 p-5">
              <div className="flex items-center justify-between"><div className="font-semibold">White-label</div>{!d.usage.plan.white_label && <Badge tone="warn">Agency plan</Badge>}</div>
              <p className="text-sm text-ink-2">Your name, logo and color on the client review portal and emails.</p>
              <div className="flex items-center gap-3">
                <button onClick={() => logoRef.current?.click()} className="btn-soft flex h-16 w-16 items-center justify-center overflow-hidden rounded-2xl">
                  {d.white_label.logo_url ? <img src={d.white_label.logo_url} className="h-full w-full object-contain" alt="" /> : <UploadSimple className="h-5 w-5 text-ink-3" />}
                </button>
                <input ref={logoRef} type="file" accept="image/*" className="hidden" onChange={(e) => uploadLogo(e.target.files?.[0])} />
                <Input placeholder="Brand name shown to clients" value={wl.name ?? ""} onChange={(e) => setWl({ ...wl, name: e.target.value })} />
              </div>
              <div className="flex gap-2">{COLORS.map((c) => <button key={c} aria-label={c} onClick={() => setWl({ ...wl, color: c })} className={clsx("h-8 w-8 rounded-full border-2", wl.color === c ? "scale-110 border-ink" : "border-transparent")} style={{ background: c }} />)}</div>
              <Button variant="secondary" onClick={() => act.mutate({ path: "/api/workspace", method: "PATCH", json: { white_label: wl } })}>Save white-label</Button>
            </Card>
          )}
        </>
      )}
    </div>
  );
}

export function InvitePage() {
  const { token = "" } = useParams();
  const { user, switchWorkspace } = useAuth();
  const nav = useNavigate();
  const toast = useToast();
  const q = useQuery({ queryKey: ["invite", token], queryFn: () => api<{ workspace: string; role: string; email: string }>(`/api/invites/${token}`), retry: false });
  const accept = useMutation({
    mutationFn: () => api<{ workspace_id: string }>(`/api/invites/${token}/accept`, { method: "POST" }),
    onSuccess: async (r) => { await switchWorkspace(r.workspace_id); toast("Welcome to the team!", "ok"); nav("/"); },
    onError: (e) => toast((e as Error).message, "error"),
  });
  return (
    <div className="mx-auto mt-10 max-w-md">
      <Card className="anim-pop p-8 text-center">
        <UsersThree weight="duotone" className="mx-auto h-12 w-12 text-brand" />
        {q.error ? <p className="mt-4 text-sm text-ink-2">This invite link is no longer valid.</p> : !q.data ? <Skeleton className="mt-4 h-20" /> : (
          <>
            <h1 className="mt-4 text-xl font-extrabold">Join {q.data.workspace}</h1>
            <p className="mt-1 text-sm text-ink-2">You've been invited as <b>{q.data.role}</b>.</p>
            {user ? <Button className="mt-6 w-full" loading={accept.isPending} onClick={() => accept.mutate()}>Accept invite</Button>
              : <Link to="/signup" state={{ from: `/invite/${token}` }}><Button className="mt-6 w-full">Sign in to accept</Button></Link>}
          </>
        )}
      </Card>
    </div>
  );
}

/* ------------------------------------------------------------------ brand kits */
export function BrandPage() {
  const { data: kits, isLoading } = useKits();
  const { data: clients } = useClients();
  const qc = useQueryClient();
  const toast = useToast();
  const [sel, setSel] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () => api<{ kit: Kit }>("/api/brand-kits", { method: "POST", json: { name: "My brand" } }),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ["kits"] }); setSel(r.kit.id); },
    onError: onErr(toast),
  });
  const kit = kits?.find((k) => k.id === sel) ?? kits?.[0];
  const cm = Object.fromEntries((clients ?? []).map((c) => [c.id, c]));
  return (
    <div>
      <PageHeader title="Brand kits" subtitle="Logo, colors, font, intro/outro and CTA — applied to every clip automatically."
        actions={<Button onClick={() => create.mutate()} loading={create.isPending}><Plus className="h-4 w-4" /> New kit</Button>} />
      {isLoading ? <Skeleton className="h-96" /> : !kits?.length ? (
        <Empty icon={<Palette weight="duotone" className="h-8 w-8" />} title="Create your brand kit" text="Make every clip look like yours in one tap." action={<Button onClick={() => create.mutate()}><Plus className="h-4 w-4" /> Create brand kit</Button>} />
      ) : (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-[240px_minmax(0,1fr)]">
          <div className="no-scrollbar flex gap-2 overflow-x-auto lg:flex-col">
            {kits.map((k) => (
              <button key={k.id} onClick={() => setSel(k.id)} className={clsx("depth flex shrink-0 items-center gap-2.5 rounded-2xl p-2.5 text-left transition", kit?.id === k.id && "ring-grad")}>
                <span className="flex h-9 w-9 items-center justify-center overflow-hidden rounded-xl" style={{ background: k.colors.accent || "#8b5cf6" }}>
                  {k.logo.url ? <img src={k.logo.url} className="h-full w-full object-contain" alt="" /> : <Palette className="h-5 w-5 text-white" />}
                </span>
                <span className="min-w-0"><span className="block truncate text-sm font-semibold">{k.name}</span><span className="text-[11px] text-ink-3">{k.client_id ? cm[k.client_id]?.name ?? "Client" : "Workspace"}</span></span>
              </button>
            ))}
          </div>
          {kit && <KitEditor key={kit.id} kit={kit} />}
        </div>
      )}
    </div>
  );
}

function KitEditor({ kit }: { kit: Kit }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { data: templates } = useTemplates();
  const [k, setK] = useState(kit);
  const files = { logo: useRef<HTMLInputElement>(null), font: useRef<HTMLInputElement>(null), intro: useRef<HTMLInputElement>(null), outro: useRef<HTMLInputElement>(null) };
  const [busy, setBusy] = useState<string | null>(null);
  const patch = useMutation({
    mutationFn: (body: Partial<Kit>) => api<{ kit: Kit }>(`/api/brand-kits/${kit.id}`, { method: "PATCH", json: body }),
    onSuccess: (r) => { setK(r.kit); qc.invalidateQueries({ queryKey: ["kits"] }); },
  });
  const set = (body: Partial<Kit>) => {
    setK({ ...k, ...body } as Kit);
    patch.mutate(body);
  };
  const upload = async (kind: string, f?: File) => {
    if (!f) return;
    setBusy(kind);
    const fd = new FormData();
    fd.append("file", f);
    try {
      const r = await api<{ kit: Kit }>(`/api/brand-kits/${kit.id}/asset?kind=${kind}`, { method: "POST", body: fd });
      setK(r.kit);
      qc.invalidateQueries({ queryKey: ["kits"] });
      toast("Uploaded", "ok");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(null);
    }
  };
  const del = useMutation({ mutationFn: () => api(`/api/brand-kits/${kit.id}`, { method: "DELETE" }), onSuccess: () => qc.invalidateQueries({ queryKey: ["kits"] }) });
  const pos = k.logo.pos ?? "tr";
  return (
    <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_260px]">
      <div className="space-y-5">
        <Card className="space-y-4 p-5">
          <Input value={k.name} onChange={(e) => setK({ ...k, name: e.target.value })} onBlur={() => set({ name: k.name })} className="text-lg font-bold" />
          <Field label="Logo">
            <div className="flex flex-wrap items-center gap-3">
              <button onClick={() => files.logo.current?.click()} className="btn-soft flex h-16 w-16 items-center justify-center overflow-hidden rounded-2xl">
                {busy === "logo" ? <ArrowsClockwise className="h-5 w-5 animate-spin" /> : k.logo.url ? <img src={k.logo.url} className="h-full w-full object-contain" alt="" /> : <UploadSimple className="h-5 w-5 text-ink-3" />}
              </button>
              <input ref={files.logo} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => upload("logo", e.target.files?.[0])} />
              <Segmented value={pos} onChange={(v) => set({ logo: { ...k.logo, pos: v } })} className="w-56" options={[{ value: "tl", label: "↖" }, { value: "tr", label: "↗" }, { value: "bl", label: "↙" }, { value: "br", label: "↘" }]} />
              <label className="text-xs text-ink-3">Size<input type="range" min={0.08} max={0.35} step={0.01} value={k.logo.size ?? 0.18} onChange={(e) => setK({ ...k, logo: { ...k.logo, size: +e.target.value } })} onMouseUp={() => set({ logo: k.logo })} onTouchEnd={() => set({ logo: k.logo })} className="block w-28" /></label>
              <label className="text-xs text-ink-3">Opacity<input type="range" min={0.3} max={1} step={0.05} value={k.logo.opacity ?? 0.9} onChange={(e) => setK({ ...k, logo: { ...k.logo, opacity: +e.target.value } })} onMouseUp={() => set({ logo: k.logo })} onTouchEnd={() => set({ logo: k.logo })} className="block w-28" /></label>
            </div>
          </Field>
          <Field label="Colors">
            <div className="flex flex-wrap gap-4">
              {(["text", "highlight", "accent"] as const).map((c) => (
                <label key={c} className="flex items-center gap-2 text-sm capitalize">
                  <input type="color" value={k.colors[c] || "#ffffff"} onChange={(e) => setK({ ...k, colors: { ...k.colors, [c]: e.target.value } })} onBlur={() => set({ colors: k.colors })} className="h-9 w-9 cursor-pointer rounded-lg border border-line bg-transparent" />
                  {c === "text" ? "Caption" : c}
                </label>
              ))}
            </div>
          </Field>
          <Field label="Brand font (TTF/OTF)" hint={k.font.family ? `Using “${k.font.family}” for captions` : "Default: Inter"}>
            <Button size="sm" variant="secondary" loading={busy === "font"} onClick={() => files.font.current?.click()}><UploadSimple className="h-4 w-4" /> Upload font</Button>
            <input ref={files.font} type="file" accept=".ttf,.otf" className="hidden" onChange={(e) => upload("font", e.target.files?.[0])} />
          </Field>
          <Field label="Default caption style">
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">{(templates ?? []).map((t) => <TemplateSample key={t.id} template={t} selected={k.template === t.id} onClick={() => set({ template: t.id })} />)}</div>
          </Field>
        </Card>
        <Card className="space-y-4 p-5">
          <Field label="Call-to-action end card" hint="Shown for the last 2.5 seconds of every clip">
            <Input placeholder='e.g. "Follow @yourhandle for more"' value={k.cta.text ?? ""} onChange={(e) => setK({ ...k, cta: { text: e.target.value } })} onBlur={() => set({ cta: k.cta })} />
          </Field>
          <Field label="Handles">
            <div className="grid gap-2 sm:grid-cols-2">
              {["instagram", "youtube", "tiktok", "linkedin"].map((p) => (
                <label key={p} className="flex items-center gap-2"><BrandIcon id={p} size={28} />
                  <Input placeholder="@handle" value={k.handles[p] ?? ""} onChange={(e) => setK({ ...k, handles: { ...k.handles, [p]: e.target.value } })} onBlur={() => set({ handles: k.handles })} className="h-9" />
                </label>
              ))}
            </div>
          </Field>
          <Switch checked={!!k.progress_bar.on} onChange={(v) => set({ progress_bar: { ...k.progress_bar, on: v, color: k.progress_bar.color || k.colors.accent || "#8b5cf6" } })} label="Progress bar on every clip" />
          <div className="grid gap-3 sm:grid-cols-2">
            {(["intro", "outro"] as const).map((kind) => (
              <div key={kind} className="depth rounded-2xl p-3">
                <div className="mb-2 text-sm font-semibold capitalize">{kind} (≤8s)</div>
                {k[`${kind}_url`] ? <video src={k[`${kind}_url`]} className="mb-2 aspect-video w-full rounded-lg bg-black object-contain" muted controls /> : null}
                <div className="flex gap-2">
                  <Button size="sm" variant="secondary" loading={busy === kind} onClick={() => files[kind].current?.click()}><UploadSimple className="h-4 w-4" /> Upload</Button>
                  {k[`${kind}_url`] && <Button size="sm" variant="ghost" onClick={() => api<{ kit: Kit }>(`/api/brand-kits/${kit.id}/asset?kind=${kind}`, { method: "DELETE" }).then((r) => setK(r.kit))}>Remove</Button>}
                </div>
                <input ref={files[kind]} type="file" accept="video/*" className="hidden" onChange={(e) => upload(kind, e.target.files?.[0])} />
              </div>
            ))}
          </div>
        </Card>
        <Button variant="danger" onClick={() => confirm("Delete this brand kit?") && del.mutate()}><Trash className="h-4 w-4" /> Delete kit</Button>
      </div>
      {/* live mock */}
      <div className="hidden xl:block">
        <div className="sticky top-24">
          <div className="relative mx-auto aspect-[9/16] w-full overflow-hidden rounded-3xl bg-gradient-to-br from-zinc-700 to-zinc-900 shadow-2xl">
            {k.logo.url && <img src={k.logo.url} alt="" className={clsx("absolute w-[18%] object-contain", pos[0] === "t" ? "top-[4%]" : "bottom-[10%]", pos[1] === "l" ? "left-[4%]" : "right-[4%]")} style={{ width: `${(k.logo.size ?? 0.18) * 100}%`, opacity: k.logo.opacity ?? 0.9 }} />}
            <div className="absolute inset-x-0 top-[62%] text-center text-2xl font-black uppercase" style={{ color: k.colors.text || "#fff", textShadow: "0 0 4px #000, 0 0 4px #000", fontFamily: k.font.family }}>
              This is <span style={{ color: k.colors.highlight || "#FFE500" }}>your</span> brand
            </div>
            {k.cta.text && <div className="absolute inset-x-6 bottom-[14%] rounded-lg px-2 py-1 text-center text-sm font-black text-white" style={{ background: k.colors.accent || "#8b5cf6" }}>{k.cta.text}</div>}
            {k.progress_bar.on && <div className="absolute bottom-0 left-0 h-1.5 w-2/3" style={{ background: k.progress_bar.color || k.colors.accent }} />}
          </div>
          <p className="mt-2 text-center text-xs text-ink-3">Live preview</p>
        </div>
      </div>
    </div>
  );
}
