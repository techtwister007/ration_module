import { Bell, Copy, DownloadSimple, Gift, Lightning, Receipt, ShieldCheck, SignOut, Trash, Translate } from "@phosphor-icons/react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ConnectionsCard } from "../components/Connections";
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ThemeToggle } from "../components/Shell";
import { PlanCards } from "../components/UpgradeSheet";
import { Badge, Button, Card, Input, PageHeader, Segmented, Spinner, Switch, useToast } from "../components/ui";
import { api, downloadAuthed, openAuthed } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useCountUp, useInstall } from "../lib/hooks";
import { lang as getLang, setLang } from "../lib/i18n";
import { enablePush, pushState } from "../lib/push";
import { getLite, setLite } from "../lib/theme";
import type { Usage } from "../lib/types";
import { extractYouTubeUrl } from "../lib/format";
import { copyText } from "../lib/clipboard";

export function PricingPage() {
  const { usage, workspace } = useAuth();
  return (
    <div className="space-y-8">
      <div className="anim-rise text-center">
        <h1 className="text-3xl font-extrabold tracking-tight sm:text-4xl">Simple pricing. <span className="text-grad">Half what others charge.</span></h1>
        <p className="mt-2 text-ink-2">
          {usage && <>{workspace?.kind === "team" ? workspace.name : "You"} · <b>{usage.plan.name}</b> · {usage.videos_left} videos left{usage.plan_expires_at ? ` · valid till ${new Date(usage.plan_expires_at).toLocaleDateString()}` : ""}</>}
        </p>
      </div>
      <PlanCards />
      <div className="mx-auto max-w-2xl space-y-3 text-sm">
        {[
          ["What counts as a video?", "Each link or upload you turn into clips uses 1 video. If processing fails it's refunded automatically. Re-exporting an edited clip is free."],
          ["Do plans auto-renew?", "No. You pay for 30 days at a time with UPI, cards or netbanking — no surprise charges. You'll get a reminder before it ends."],
          ["How does the Agency plan work?", "One shared pool of videos for unlimited clients, 5 seats, client review portal, white-label and bulk create. Set a monthly limit per client so one brand never eats the whole pool."],
          ["Which languages work?", "English, Hindi, Hinglish, Tamil, Telugu, Bengali, Marathi and 50+ more. You can also translate captions."],
          ["Do I get a GST invoice?", "Yes — every payment has a downloadable tax invoice. Add your GSTIN at checkout."],
        ].map(([q, a]) => (
          <details key={q} className="depth group rounded-2xl p-4">
            <summary className="cursor-pointer list-none font-semibold">{q}</summary>
            <p className="anim-rise mt-2 text-ink-2">{a}</p>
          </details>
        ))}
      </div>
    </div>
  );
}

function UsageRing({ usage }: { usage: Usage }) {
  const pct = usage.videos_total ? usage.videos_used / usage.videos_total : 0;
  const v = useCountUp(usage.videos_left);
  const r = 34;
  const c = 2 * Math.PI * r;
  return (
    <div className="relative h-24 w-24">
      <svg viewBox="0 0 80 80" className="h-24 w-24 -rotate-90">
        <circle cx="40" cy="40" r={r} fill="none" stroke="var(--surface-3)" strokeWidth="8" />
        <circle cx="40" cy="40" r={r} fill="none" stroke="url(#g1)" strokeWidth="8" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * pct} style={{ transition: "stroke-dashoffset 1s ease" }} />
        <defs><linearGradient id="g1"><stop offset="0" stopColor="#8b5cf6" /><stop offset="1" stopColor="#ec4899" /></linearGradient></defs>
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center"><span className="tabular text-2xl font-extrabold">{Math.round(v)}</span><span className="text-[10px] text-ink-3">left</span></div>
    </div>
  );
}

export function AccountPage() {
  const { user, usage, logout, config, setUsage, refresh } = useAuth();
  const { canInstall, install } = useInstall();
  const nav = useNavigate();
  const toast = useToast();
  const [name, setName] = useState(user?.name ?? "");
  const [code, setCode] = useState("");
  const [push, setPush] = useState(pushState());
  const [lite, setLiteState] = useState(getLite());
  const [lng, setLng] = useState(getLang());
  const pays = useQuery({ queryKey: ["payments"], queryFn: () => api<{ payments: { id: string; plan: string; amount: number; status: string; invoice_no: string; date: string }[] }>("/api/billing/payments") });
  const redeem = useMutation({
    mutationFn: () => api<{ added: number; usage: Usage }>("/api/billing/redeem", { method: "POST", json: { code } }),
    onSuccess: (r) => { setUsage(r.usage); setCode(""); toast(`🎁 ${r.added} videos added`, "ok"); },
    onError: (e) => toast((e as Error).message, "error"),
  });
  const del = useMutation({ mutationFn: () => api("/api/auth/me", { method: "DELETE" }), onSuccess: () => { logout(); nav("/signup"); } });
  const refLink = `${location.origin}/signup?ref=${user?.ref_code}`;
  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <PageHeader title="Account" />
      {usage && (
        <Card className="anim-rise flex items-center gap-5 p-5">
          <UsageRing usage={usage} />
          <div className="flex-1">
            <div className="text-xs uppercase tracking-wide text-ink-3">Plan</div>
            <div className="text-xl font-extrabold">{usage.plan.name}</div>
            <div className="text-sm text-ink-2">{usage.videos_used} of {usage.videos_total} videos used{usage.bonus_videos ? ` (incl. ${usage.bonus_videos} bonus)` : ""}</div>
            {usage.plan_expires_at && <div className="text-xs text-ink-3">Valid until {new Date(usage.plan_expires_at).toLocaleDateString()}</div>}
          </div>
          <Link to="/pricing"><Button size="sm">{usage.plan.id === "trial" ? "Upgrade" : "Extend"}</Button></Link>
        </Card>
      )}
      <ConnectionsCard />
      <Card className="space-y-3 p-5">
        <div className="text-sm font-semibold">Profile</div>
        <div className="flex gap-2"><Input value={name} onChange={(e) => setName(e.target.value)} /><Button variant="secondary" onClick={() => api("/api/auth/me", { method: "PATCH", json: { name } }).then(() => { refresh(); toast("Saved", "ok"); })}>Save</Button></div>
        <div className="text-xs text-ink-3">{user?.email}</div>
      </Card>
      <Card className="space-y-3 p-5">
        <div className="flex items-center gap-2 text-sm font-semibold"><Gift weight="duotone" className="h-5 w-5 text-brand" /> Invite friends, get free videos</div>
        <p className="text-sm text-ink-2">You both get {config?.referral_bonus_videos ?? 1} bonus video when a friend signs up with your link.</p>
        <div className="flex gap-2"><Input readOnly value={refLink} /><Button variant="secondary" onClick={() => copyText(refLink).then(() => toast("Link copied", "ok"))}><Copy className="h-4 w-4" /></Button></div>
        <div className="flex gap-2"><Input placeholder="Have a gift code?" value={code} onChange={(e) => setCode(e.target.value)} className="uppercase" /><Button variant="secondary" disabled={!code} loading={redeem.isPending} onClick={() => redeem.mutate()}>Redeem</Button></div>
      </Card>
      <Card className="space-y-4 p-5">
        <div className="text-sm font-semibold">App</div>
        <div className="flex items-center justify-between"><span className="text-sm">Theme</span><div className="w-40"><ThemeToggle /></div></div>
        <div className="flex items-center justify-between gap-3"><span className="flex items-center gap-2 text-sm"><Translate className="h-4 w-4" /> Language</span>
          <Segmented value={lng} onChange={(v) => { setLng(v); setLang(v); location.reload(); }} className="w-40" options={[{ value: "en", label: "English" }, { value: "hi", label: "हिंदी" }]} /></div>
        <Switch checked={lite} onChange={(v) => { setLiteState(v); setLite(v); }} label={<span className="flex items-center gap-2"><Lightning className="h-4 w-4" /> Reduce effects</span>} hint="Turns off blur effects — smoother on older phones" />
        {push !== "unsupported" && (
          <div className="flex items-center justify-between gap-3">
            <span><span className="flex items-center gap-2 text-sm font-semibold"><Bell className="h-4 w-4" /> Push notifications</span><span className="text-xs text-ink-3">Clips ready, post reminders, client approvals</span></span>
            {push === "granted" ? <Badge tone="ok">On</Badge> : push === "denied" ? <Badge tone="bad">Blocked in browser</Badge> :
              <Button size="sm" variant="secondary" onClick={async () => { await enablePush().catch(() => false); setPush(pushState()); }}>Turn on</Button>}
          </div>
        )}
        {canInstall && <Button variant="secondary" className="w-full" onClick={install}><DownloadSimple className="h-4 w-4" /> Install ClipKaro on this device</Button>}
      </Card>
      <Card className="space-y-2 p-5">
        <div className="flex items-center gap-2 text-sm font-semibold"><Receipt weight="duotone" className="h-5 w-5 text-brand" /> Payments & invoices</div>
        {!pays.data ? <Spinner /> : pays.data.payments.length === 0 ? <p className="text-sm text-ink-3">No payments yet.</p> : pays.data.payments.map((p) => (
          <div key={p.id} className="flex items-center justify-between rounded-xl bg-surface-2 px-3 py-2 text-sm">
            <span>{new Date(p.date).toLocaleDateString()} · {p.plan} · ₹{p.amount}</span>
            <Button size="xs" variant="ghost" onClick={() => openAuthed(`/api/billing/invoice/${p.id}`)}>{p.invoice_no || "Invoice"}</Button>
          </div>
        ))}
      </Card>
      <Card className="space-y-3 p-5">
        <div className="flex items-center gap-2 text-sm font-semibold"><ShieldCheck weight="duotone" className="h-5 w-5 text-brand" /> Privacy</div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" onClick={() => downloadAuthed("/api/auth/export", "my-data.zip")}><DownloadSimple className="h-4 w-4" /> Download my data</Button>
          <Button size="sm" variant="danger" loading={del.isPending} onClick={() => confirm("Permanently delete your account, projects and clips? This can't be undone.") && del.mutate()}><Trash className="h-4 w-4" /> Delete account</Button>
        </div>
        <div className="flex flex-wrap gap-3 text-xs text-ink-3">
          {["terms", "privacy", "refund", "contact"].map((p) => <Link key={p} to={`/legal/${p}`} className="capitalize underline-offset-2 hover:underline">{p === "refund" ? "Refund policy" : p}</Link>)}
        </div>
      </Card>
      <FeedbackCard />
      <Button variant="ghost" className="w-full" onClick={() => { logout(); nav("/login"); }}><SignOut className="h-4 w-4" /> Log out</Button>
    </div>
  );
}

const LEGAL: Record<string, { title: string; body: (c: { company: string; email: string; address: string }) => string[] }> = {
  terms: {
    title: "Terms of Service",
    body: ({ company }) => [
      `These terms govern your use of ${company} ("we"). By using the service you agree to them.`,
      "You may only process videos you own or have permission to use. You are responsible for the content you upload or link, and for respecting copyright and the terms of the platforms you post to.",
      "Plans are prepaid for 30 days and do not auto-renew. Quotas reset with each paid period; unused videos do not roll over. The free trial is limited to one per person.",
      "We may suspend accounts that abuse the service (e.g. multiple free accounts, illegal content, or copyright infringement).",
      "The service is provided as-is. Our liability is limited to the amount you paid in the last 30 days.",
      "We may update these terms; continued use means you accept the changes.",
    ],
  },
  privacy: {
    title: "Privacy Policy",
    body: ({ company, email }) => [
      `${company} collects your email, name, the videos/links you submit and usage data to provide the service.`,
      "Videos are processed to create clips. Uploaded files are deleted after 14 days, downloaded sections after 3 days and exported clips after 30 days.",
      "We use processors to run the service: speech-to-text and AI providers (transcripts and short text excerpts), email delivery, and payments (Razorpay). We never sell your data.",
      "You can download all your data or delete your account at any time from the Account page (rights under India's DPDP Act 2023).",
      `Questions or grievances: ${email}.`,
    ],
  },
  refund: {
    title: "Refund & Cancellation Policy",
    body: ({ email }) => [
      "Plans are prepaid for 30 days and never auto-renew, so there is nothing to cancel.",
      "If processing of a video fails, the video credit is returned to your quota automatically.",
      `If you were charged but couldn't use the service because of a fault on our side, email ${email} within 7 days for a full refund. Refunds are processed to the original payment method within 5–7 business days.`,
    ],
  },
  contact: {
    title: "Contact us",
    body: ({ company, email, address }) => [`${company}`, address, `Email: ${email}`, "We reply within 1 business day."],
  },
};

export function LegalPage() {
  const { page = "terms" } = useParams();
  const { config } = useAuth();
  const doc = LEGAL[page] ?? LEGAL.terms;
  const c = { company: config?.company_name ?? "ClipKaro", email: config?.support_email ?? "", address: config?.company_address ?? "" };
  return (
    <div className="mx-auto max-w-2xl px-4 py-10">
      <Link to="/" className="text-sm text-brand">← Back</Link>
      <h1 className="mt-4 text-3xl font-extrabold">{doc.title}</h1>
      <p className="mt-1 text-xs text-ink-3">Last updated {new Date().toLocaleDateString(undefined, { month: "long", year: "numeric" })}</p>
      <div className="mt-6 space-y-4 text-[15px] leading-relaxed text-ink-2">{doc.body(c).map((p, i) => <p key={i}>{p}</p>)}</div>
    </div>
  );
}

export function SharePage() {
  const [sp] = useSearchParams();
  const nav = useNavigate();
  useEffect(() => {
    const found = extractYouTubeUrl([sp.get("url"), sp.get("text"), sp.get("title")].filter(Boolean).join(" "));
    nav("/", { replace: true, state: found ? { url: found } : {} });
  }, [sp, nav]);
  return <div className="flex justify-center py-24"><Spinner /></div>;
}

function FeedbackCard() {
  const toast = useToast();
  const [score, setScore] = useState<number | null>(null);
  const [text, setText] = useState("");
  const [sent, setSent] = useState(false);
  const send = useMutation({
    mutationFn: () => api("/api/feedback", { method: "POST", json: { score, text } }),
    onSuccess: () => { setSent(true); toast("Thank you! 💜", "ok"); },
  });
  if (sent) return <Card className="p-5 text-center text-sm text-ink-2">Thanks for the feedback — it shapes what we build next.</Card>;
  return (
    <Card className="space-y-3 p-5">
      <div className="text-sm font-semibold">How likely are you to recommend ClipKaro to a friend?</div>
      <div className="grid grid-cols-11 gap-1">
        {Array.from({ length: 11 }).map((_, i) => (
          <button key={i} onClick={() => setScore(i)} className={`h-9 rounded-lg text-xs font-bold transition ${score === i ? "grad-brand text-white" : "bg-surface-2 text-ink-2 hover:bg-surface-3"}`}>{i}</button>
        ))}
      </div>
      {score !== null && (
        <div className="anim-rise space-y-2">
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} placeholder="What should we improve?" className="w-full rounded-xl border border-line bg-surface-2 p-3 text-sm outline-none focus:border-brand" />
          <Button size="sm" loading={send.isPending} onClick={() => send.mutate()}>Send feedback</Button>
        </div>
      )}
    </Card>
  );
}
