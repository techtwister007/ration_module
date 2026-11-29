import { Check, Crown } from "lucide-react";
import { useState } from "react";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { usePlans } from "../lib/hooks";
import type { Plan, Usage } from "../lib/types";
import { Button, Sheet, Spinner, useToast } from "./ui";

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
    s.onerror = () => rej(new Error("Could not load payment window"));
    document.head.appendChild(s);
  });
}

export function planFeatures(p: Plan): string[] {
  return [
    p.lifetime ? `${p.videos} videos to try` : `${p.videos} videos / month`,
    `Up to ${p.max_minutes} min per video`,
    `${p.exports_per_video} exports per video`,
    `${p.max_height}p export${p.watermark ? " · watermark" : " · no watermark"}`,
    p.accurate_captions ? "Word-perfect AI captions" : "Auto captions",
    "Viral score + AI titles & hashtags",
  ];
}

export function useCheckout() {
  const { setUsage, user } = useAuth();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const buy = async (plan: string, onDone?: () => void) => {
    setBusy(plan);
    try {
      const r = await api<Record<string, unknown>>("/api/billing/checkout", { method: "POST", json: { plan } });
      if (r.provider === "dev") {
        setUsage(r.usage as Usage);
        toast("Plan activated (dev mode)", "ok");
        onDone?.();
      } else if (r.provider === "razorpay") {
        await loadRazorpay();
        const rz = new window.Razorpay!({
          key: r.key_id,
          order_id: r.order_id,
          amount: r.amount,
          currency: "INR",
          name: "ClipKaro",
          description: `${plan} plan · 30 days`,
          prefill: { email: user?.email, name: user?.name },
          theme: { color: "#8b5cf6" },
          handler: async (resp: Record<string, string>) => {
            try {
              const v = await api<{ usage: Usage }>("/api/billing/verify", { method: "POST", json: resp });
              setUsage(v.usage);
              toast("Payment successful — welcome aboard! 🎉", "ok");
              onDone?.();
            } catch (e) {
              toast((e as Error).message, "error");
            }
          },
        });
        rz.open();
      }
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(null);
    }
  };
  return { buy, busy };
}

export function PlanCards({ onDone }: { onDone?: () => void }) {
  const { data: plans } = usePlans();
  const { usage } = useAuth();
  const { buy, busy } = useCheckout();
  if (!plans) return <Spinner />;
  return (
    <div className="grid gap-3 md:grid-cols-3">
      {plans.map((p) => {
        const current = usage?.plan.id === p.id;
        const featured = p.id === "starter";
        return (
          <div
            key={p.id}
            className={`relative flex flex-col rounded-2xl border p-5 ${featured ? "border-brand bg-brand/5" : "border-line bg-surface"}`}
          >
            {featured && (
              <span className="grad-brand absolute -top-2.5 left-5 rounded-full px-2.5 py-0.5 text-[11px] font-bold text-white">
                MOST POPULAR
              </span>
            )}
            <div className="flex items-center gap-2 font-bold">
              {p.id !== "trial" && <Crown className="h-4 w-4 text-amber-300" />}
              {p.name}
            </div>
            <div className="mt-2 text-3xl font-extrabold">
              {p.price_inr ? `₹${p.price_inr}` : "Free"}
              {p.price_inr > 0 && <span className="text-sm font-medium text-ink-2"> / month</span>}
            </div>
            <ul className="mt-4 flex-1 space-y-2 text-sm text-ink-2">
              {planFeatures(p).map((f) => (
                <li key={f} className="flex gap-2">
                  <Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                  {f}
                </li>
              ))}
            </ul>
            {p.id === "trial" ? (
              <Button variant="secondary" disabled className="mt-5">
                {current ? "Current plan" : "Included"}
              </Button>
            ) : (
              <Button className="mt-5" loading={busy === p.id} variant={featured ? "primary" : "secondary"} onClick={() => buy(p.id, onDone)}>
                {current ? "Extend 30 days" : `Get ${p.name}`}
              </Button>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function UpgradeSheet({ open, reason, onClose }: { open: boolean; reason: string; onClose: () => void }) {
  return (
    <Sheet open={open} onClose={onClose} title="Upgrade to keep clipping" wide>
      {reason && <p className="mb-4 rounded-xl border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-sm text-amber-100">{reason}</p>}
      <PlanCards onDone={onClose} />
      <p className="mt-4 text-center text-xs text-ink-3">Pay with UPI, cards or netbanking. Cancel anytime — plans don't auto-renew.</p>
    </Sheet>
  );
}
