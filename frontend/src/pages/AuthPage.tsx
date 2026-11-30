import { ArrowLeft, Lightning, MagicWand, Scissors, Sparkle, Translate } from "@phosphor-icons/react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { BrandIcon } from "../components/BrandIcon";
import { Logo } from "../components/Logo";
import { ThemeToggle } from "../components/Shell";
import { Button, Input, useToast } from "../components/ui";
import { useAuth } from "../lib/auth";

declare global {
  interface Window {
    google?: { accounts: { id: { initialize(o: unknown): void; renderButton(el: HTMLElement, o: unknown): void } } };
  }
}

const FEATURES = [
  { icon: Sparkle, title: "AI finds viral moments", text: "Every clip gets a viral score, hook and title." },
  { icon: MagicWand, title: "Captions that pop", text: "Trending animated styles, filler words removed." },
  { icon: Scissors, title: "Auto-reframe to 9:16", text: "Keeps the speaker centered automatically." },
  { icon: Translate, title: "Hindi, Hinglish & 50+", text: "Built for Indian creators and agencies." },
];

function GoogleButton() {
  const { config, google } = useAuth();
  const ref = useRef<HTMLDivElement>(null);
  const toast = useToast();
  const nav = useNavigate();
  useEffect(() => {
    if (!config?.google_client_id || !ref.current) return;
    const s = document.createElement("script");
    s.src = "https://accounts.google.com/gsi/client";
    s.async = true;
    s.onload = () => {
      window.google?.accounts.id.initialize({
        client_id: config.google_client_id,
        callback: async (r: { credential: string }) => {
          try {
            await google(r.credential);
            nav("/");
          } catch (e) {
            toast((e as Error).message, "error");
          }
        },
      });
      if (ref.current) window.google?.accounts.id.renderButton(ref.current, { theme: "outline", size: "large", width: 320, shape: "pill" });
    };
    document.head.appendChild(s);
  }, [config?.google_client_id, google, nav, toast]);
  if (!config?.google_client_id) return null;
  return (
    <>
      <div ref={ref} className="flex min-h-11 justify-center" />
      <div className="my-4 flex items-center gap-3 text-xs text-ink-3">
        <div className="h-px flex-1 bg-line" /> or use email <div className="h-px flex-1 bg-line" />
      </div>
    </>
  );
}

function CodeInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const refs = useRef<(HTMLInputElement | null)[]>([]);
  const digits = value.padEnd(6, " ").slice(0, 6).split("");
  const set = (i: number, d: string) => {
    const next = digits.slice();
    next[i] = d || " ";
    onChange(next.join("").replace(/\s+$/, ""));
  };
  return (
    <div className="flex justify-between gap-2" onPaste={(e) => {
      const t = e.clipboardData.getData("text").replace(/\D/g, "").slice(0, 6);
      if (t) {
        e.preventDefault();
        onChange(t);
        refs.current[Math.min(t.length, 5)]?.focus();
      }
    }}>
      {digits.map((d, i) => (
        <input
          key={i}
          ref={(el) => {
            refs.current[i] = el;
          }}
          value={d.trim()}
          inputMode="numeric"
          autoComplete={i === 0 ? "one-time-code" : "off"}
          maxLength={1}
          aria-label={`Digit ${i + 1}`}
          onChange={(e) => {
            const v = e.target.value.replace(/\D/g, "").slice(-1);
            set(i, v);
            if (v) refs.current[i + 1]?.focus();
          }}
          onKeyDown={(e) => {
            if (e.key === "Backspace" && !d.trim()) refs.current[i - 1]?.focus();
          }}
          className="h-14 w-full min-w-0 rounded-2xl border border-line bg-surface-2 text-center text-2xl font-bold outline-none transition focus:border-brand focus:ring-4 focus:ring-brand/15"
        />
      ))}
    </div>
  );
}

export default function AuthPage() {
  const loc = useLocation();
  const nav = useNavigate();
  const toast = useToast();
  const { otpStart, otpVerify } = useAuth();
  const [step, setStep] = useState<"email" | "code">("email");
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [devCode, setDevCode] = useState("");
  const [cooldown, setCooldown] = useState(0);
  const signup = loc.pathname !== "/login";

  useEffect(() => {
    if (!cooldown) return;
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  const send = async (e?: FormEvent) => {
    e?.preventDefault();
    setBusy(true);
    try {
      const r = await otpStart(email.trim());
      setDevCode(r.dev_code ?? "");
      setStep("code");
      setCooldown(30);
      toast(r.sent ? `Code sent to ${email}` : "Code ready", "ok");
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };
  const verify = async (e?: FormEvent) => {
    e?.preventDefault();
    if (code.length < 6) return;
    setBusy(true);
    try {
      const isNew = await otpVerify(email.trim(), code, name);
      const from = (loc.state as { from?: string } | null)?.from;
      nav(isNew ? "/?welcome=1" : from || "/", { replace: true });
    } catch (err) {
      toast((err as Error).message, "error");
      setCode("");
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (code.length === 6 && step === "code" && !busy) verify();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code]);

  return (
    <div className="grid min-h-dvh lg:grid-cols-[1.1fr_1fr]">
      <section className="relative hidden overflow-hidden p-12 lg:flex lg:flex-col">
        <div className="absolute -left-40 -top-40 h-[30rem] w-[30rem] rounded-full bg-brand/30 blur-3xl" />
        <div className="absolute -bottom-48 right-0 h-[28rem] w-[28rem] rounded-full bg-brand-2/25 blur-3xl" />
        <Logo size={36} />
        <div className="relative mt-auto max-w-xl">
          <h1 className="anim-rise text-5xl font-extrabold leading-[1.04] tracking-tight">
            1 long video. <span className="text-grad">10 viral clips.</span> One click.
          </h1>
          <p className="anim-rise mt-4 text-lg text-ink-2">
            Paste a YouTube link or upload. AI picks the best moments, reframes, captions and gets them ready to post.
          </p>
          <div className="stagger mt-10 grid grid-cols-2 gap-4">
            {FEATURES.map((f) => (
              <div key={f.title} className="depth rounded-2xl p-4">
                <f.icon weight="duotone" className="mb-2 h-6 w-6 text-brand" />
                <div className="font-semibold">{f.title}</div>
                <div className="text-sm text-ink-2">{f.text}</div>
              </div>
            ))}
          </div>
          <div className="mt-8 flex items-center gap-2 text-sm text-ink-3">
            Post to
            {["instagram", "youtube", "tiktok", "linkedin", "facebook", "x"].map((b) => <BrandIcon key={b} id={b} size={24} />)}
          </div>
        </div>
      </section>

      <section className="relative flex flex-col justify-center px-5 py-10 sm:px-10">
        <div className="absolute right-4 top-4">
          <ThemeToggle compact />
        </div>
        <div className="mx-auto w-full max-w-sm">
          <div className="lg:hidden">
            <Logo size={34} />
            <h1 className="anim-rise mt-6 text-[32px] font-extrabold leading-tight tracking-tight">
              Long video in. <span className="text-grad">Viral clips out.</span>
            </h1>
            <p className="mt-2 text-ink-2">AI clipping, captions and reframing — free to try.</p>
          </div>

          <div className="depth anim-rise mt-8 rounded-[28px] p-6">
            {step === "email" ? (
              <>
                <h2 className="mb-1 text-xl font-bold">{signup ? "Start free" : "Welcome back"}</h2>
                <p className="mb-5 text-sm text-ink-2">{signup ? "2 free videos · no card needed" : "We'll email you a 6-digit code."}</p>
                <GoogleButton />
                <form onSubmit={send} className="space-y-3">
                  {signup && <Input placeholder="Your name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />}
                  <Input type="email" required placeholder="you@email.com" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" inputMode="email" />
                  <Button type="submit" loading={busy} className="w-full" size="lg">
                    <Lightning weight="fill" className="h-4 w-4" /> Continue with email
                  </Button>
                </form>
                <p className="mt-4 text-center text-sm text-ink-3">
                  {signup ? <>Have an account? <Link className="font-semibold text-brand" to="/login">Log in</Link></> : <>New here? <Link className="font-semibold text-brand" to="/signup">Create account</Link></>}
                </p>
              </>
            ) : (
              <form onSubmit={verify} className="anim-rise space-y-4">
                <button type="button" onClick={() => setStep("email")} className="flex items-center gap-1 text-sm text-ink-2">
                  <ArrowLeft className="h-4 w-4" /> {email}
                </button>
                <div>
                  <h2 className="text-xl font-bold">Check your email</h2>
                  <p className="text-sm text-ink-2">Enter the 6-digit code we sent you.</p>
                </div>
                <CodeInput value={code} onChange={setCode} />
                {devCode && (
                  <button type="button" onClick={() => setCode(devCode)} className="w-full rounded-xl bg-amber-400/15 px-3 py-2 text-xs text-amber-700 dark:text-amber-200">
                    Dev mode — tap to fill code <b>{devCode}</b>
                  </button>
                )}
                <Button type="submit" loading={busy} disabled={code.length < 6} className="w-full" size="lg">Verify & continue</Button>
                <button type="button" disabled={cooldown > 0} onClick={() => send()} className="w-full text-center text-sm text-ink-2 disabled:opacity-50">
                  {cooldown > 0 ? `Resend code in ${cooldown}s` : "Resend code"}
                </button>
              </form>
            )}
          </div>
          <p className="mt-5 text-center text-xs text-ink-3">
            By continuing you agree to our <Link to="/legal/terms" className="underline">Terms</Link> and{" "}
            <Link to="/legal/privacy" className="underline">Privacy Policy</Link>.
          </p>
        </div>
      </section>
    </div>
  );
}
