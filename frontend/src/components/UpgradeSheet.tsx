import { Buildings, Check, Crown, Lightning, Rocket, Tag } from "@phosphor-icons/react";
import clsx from "clsx";
import { useState } from "react";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { usePlans } from "../lib/hooks";
import type { Plan, Usage } from "../lib/types";
import { Button, Confetti, Input, Sheet, Skeleton, useToast } from "./ui";

declare global {
  interface Window {
    Razorpay?: new (opts: unknown) => { open(): void };
  }
}

function loadRazorpay(): Promise<void> {
  if (window.Razorpay) return Promise.resolve();
  return new Promise((res, rej) => {
    const s = document.createElement("script");
    s.src = "https://checkout.razorpay.com/v1/checkout.js";
    s.onload = () => res();
    s.onerror = () => rej(new Error("Could not load the payment window"));
    document.head.appendChild(s);
  });
}

export function planFeatures(p: Plan): string[] {
  const f = [
    p.lifetime ? `${p.videos} videos to try` : `${p.videos} videos / month`,
    `Up to ${p.max_minutes} min per video`,
    `${p.exports_per_video} exports per video`,
    `${p.max_height}p${p.watermark ? " with watermark" : ", no watermark"}`,
    p.accurate_captions ? "Word-perfect AI captions" : "Auto captions",
    "Viral score, hooks, filler removal",
  ];
  if (p.brand_kits !== 1) f.push(p.brand_kits < 0 ? "Unlimited brand kits" : `${p.brand_kits} brand kits`);
  if (p.seats > 1) f.push(`${p.seats} team seats`);
  if (p.max_clients !== 0) f.push("Unlimited clients + review portal");
  if (p.white_label) f.push("White-label client portal");
  if (p.bulk) f.push("Bulk create (20 links)");
  return f;
}

const ICONS: Record<string, typeof Crown> = { trial: Lightning, starter: Rocket, pro: Crown, agency: Buildings };

export function useCheckout() {
  const { setUsage, user, refresh } = useAuth();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [party, setParty] = useState(false);
  const celebrate = () => {
    setParty(true);
    setTimeout(() => setParty(false), 1600);
  };
  const buy = async (plan: string, opts: { coupon?: string; billing?: Record<string, string> } = {}, onDone?: () => void) => {
    setBusy(plan);
    try {
      const r = await api<Record<string, unknown>>("/api/billing/checkout", {
        method: "POST",
        json: { plan, coupon: opts.coupon ?? "", billing: opts.billing ?? {} },
      });
      if (r.provider === "dev") {
        setUsage(r.usage as Usage);
        await refresh();
        celebrate();
        toast("Plan activated 🎉", "ok");
        onDone?.();
      } else if (r.provider === "razorpay") {
        await loadRazorpay();
        new window.Razorpay!({
          key: r.key_id, order_id: r.order_id, amount: r.amount, currency: "INR", name: "ClipKaro",
          description: `${plan} plan · 30 days`, prefill: { email: user?.email, name: user?.name },
          theme: { color: "#8b5cf6" },
          handler: async (resp: Record<string, string>) => {
            try {
              const v = await api<{ usage: Usage }>("/api/billing/verify", { method: "POST", json: resp });
              setUsage(v.usage);
              await refresh();
              celebrate();
              toast("Payment successful — welcome aboard! 🎉", "ok");
              onDone?.();
            } catch (e) {
              toast((e as Error).message, "error");
            }
          },
        }).open();
      }
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(null);
    }
  };
  return { buy, busy, party };
}

export function PlanCards({ onDone, compact }: { onDone?: () => void; compact?: boolean }) {
  const { data } = usePlans();
  const { usage, workspace, role } = useAuth();
  const { buy, busy, party } = useCheckout();
  const [coupon, setCoupon] = useState("");
  const [applied, setApplied] = useState<{ code: string; plan: string; total: number } | null>(null);
  const [gst, setGst] = useState({ name: "", gstin: "" });
  const [showGst, setShowGst] = useState(false);
  const toast = useToast();
  if (!data) return <div className="grid gap-3 md:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-80" />)}</div>;
  const team = workspace?.kind === "team";
  const plans = data.plans.filter((p) => (team ? p.id !== "starter" : true));
  const tryCoupon = async (plan: string) => {
    try {
      const q = await api<{ total_paise: number }>("/api/billing/quote", { method: "POST", json: { plan, coupon } });
      setApplied({ code: coupon.toUpperCase(), plan, total: q.total_paise / 100 });
      toast("Coupon applied", "ok");
    } catch (e) {
      setApplied(null);
      toast((e as Error).message, "error");
    }
  };
  const owner = role === "owner";
  return (
    <div className="space-y-4">
      <Confetti show={party} />
      <div className={clsx("stagger grid gap-3", plans.length === 3 ? "md:grid-cols-3" : compact ? "md:grid-cols-2" : "md:grid-cols-2 xl:grid-cols-4")}>
        {plans.map((p) => {
          const current = usage?.plan.id === p.id;
          const featured = team ? p.id === "agency" : p.id === "pro";
          const Icon = ICONS[p.id] ?? Crown;
          const price = applied?.plan === p.id ? applied.total : p.price_inr;
          return (
            <div key={p.id} className={clsx("tilt depth relative flex flex-col rounded-3xl p-5", featured && "ring-grad")}>
              {featured && (
                <span className="grad-brand absolute -top-2.5 left-5 rounded-full px-2.5 py-0.5 text-[11px] font-bold text-white shadow-lg">
                  {team ? "FOR AGENCIES" : "MOST POPULAR"}
                </span>
              )}
              <div className="flex items-center gap-2">
                <span className={clsx("flex h-9 w-9 items-center justify-center rounded-xl", featured ? "grad-brand text-white" : "bg-brand/10 text-brand")}>
                  <Icon weight="duotone" className="h-5 w-5" />
                </span>
                <div>
                  <div className="font-bold">{p.name}</div>
                  <div className="text-xs text-ink-3">{p.tagline}</div>
                </div>
              </div>
              <div className="mt-4 text-3xl font-extrabold tracking-tight">
                {p.price_inr ? (
                  <>
                    {applied?.plan === p.id && <span className="mr-2 text-lg text-ink-3 line-through">₹{p.price_inr}</span>}₹{price}
                  </>
                ) : (
                  "Free"
                )}
                {p.price_inr > 0 && <span className="text-sm font-medium text-ink-2"> / month</span>}
              </div>
              {p.price_inr > 0 && <div className="text-xs text-ink-3">incl. GST · ~₹{Math.round(price / p.videos)} per video</div>}
              <ul className="mt-4 flex-1 space-y-2 text-sm text-ink-2">
                {planFeatures(p).map((f) => (
                  <li key={f} className="flex gap-2">
                    <Check weight="bold" className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" />
                    {f}
                  </li>
                ))}
              </ul>
              {p.id === "trial" ? (
                <Button variant="secondary" disabled className="mt-5">{current ? "Current plan" : "Included"}</Button>
              ) : (
                <Button
                  className="mt-5"
                  loading={busy === p.id}
                  disabled={!owner}
                  variant={featured ? "primary" : "secondary"}
                  onClick={() => buy(p.id, { coupon: applied?.plan === p.id ? applied.code : "", billing: gst }, onDone)}
                >
                  {!owner ? "Ask the owner" : current ? "Extend 30 days" : `Get ${p.name}`}
                </Button>
              )}
            </div>
          );
        })}
      </div>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="flex flex-1 gap-2">
          <div className="relative flex-1">
            <Tag className="absolute left-3 top-3.5 h-4 w-4 text-ink-3" />
            <Input value={coupon} onChange={(e) => setCoupon(e.target.value)} placeholder="Coupon code" className="pl-9 uppercase" />
          </div>
          <Button variant="secondary" disabled={!coupon} onClick={() => tryCoupon(team ? "agency" : "pro")}>Apply</Button>
        </div>
        <button onClick={() => setShowGst((s) => !s)} className="text-sm text-ink-2 underline-offset-2 hover:underline">
          {showGst ? "Hide" : "Add"} GST details
        </button>
      </div>
      {showGst && (
        <div className="anim-rise grid gap-2 sm:grid-cols-2">
          <Input placeholder="Business name" value={gst.name} onChange={(e) => setGst({ ...gst, name: e.target.value })} />
          <Input placeholder="GSTIN" value={gst.gstin} onChange={(e) => setGst({ ...gst, gstin: e.target.value.toUpperCase() })} />
        </div>
      )}
    </div>
  );
}

export function UpgradeSheet({ open, reason, onClose }: { open: boolean; reason: string; onClose: () => void }) {
  return (
    <Sheet open={open} onClose={onClose} title="Upgrade to keep clipping" wide>
      {reason && <p className="mb-4 rounded-2xl border border-amber-400/30 bg-amber-400/10 px-3 py-2.5 text-sm text-amber-700 dark:text-amber-100">{reason}</p>}
      <PlanCards onDone={onClose} compact />
      <p className="mt-4 text-center text-xs text-ink-3">UPI, cards and netbanking · plans don't auto-renew · GST invoice included</p>
    </Sheet>
  );
}
