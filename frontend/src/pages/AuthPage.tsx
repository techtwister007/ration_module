import { Captions, Languages, Scissors, Sparkles, Wand2, Zap } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Logo } from "../components/Logo";
import { Button, Input, useToast } from "../components/ui";
import { useAuth } from "../lib/auth";

declare global {
  interface Window {
    google?: {
      accounts: {
        id: {
          initialize(o: unknown): void;
          renderButton(el: HTMLElement, o: unknown): void;
        };
      };
    };
  }
}

const FEATURES = [
  { icon: Sparkles, title: "AI finds the viral moments", text: "Every clip gets a virality score, hook and title." },
  { icon: Captions, title: "Animated captions", text: "Trending caption styles, word-by-word highlight." },
  { icon: Scissors, title: "Auto-reframe to 9:16", text: "Keeps the speaker centered automatically." },
  { icon: Languages, title: "Hindi, Hinglish & 50+ languages", text: "Built for Indian creators, works worldwide." },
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
      if (ref.current)
        window.google?.accounts.id.renderButton(ref.current, { theme: "filled_black", size: "large", width: 320, shape: "pill" });
    };
    document.head.appendChild(s);
  }, [config?.google_client_id, google, nav, toast]);
  if (!config?.google_client_id) return null;
  return (
    <>
      <div ref={ref} className="flex justify-center" />
      <div className="my-4 flex items-center gap-3 text-xs text-ink-3">
        <div className="h-px flex-1 bg-line" /> or <div className="h-px flex-1 bg-line" />
      </div>
    </>
  );
}

export default function AuthPage() {
  const loc = useLocation();
  const [mode, setMode] = useState<"signup" | "login">(loc.pathname === "/login" ? "login" : "signup");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const { login, register } = useAuth();
  const toast = useToast();
  const nav = useNavigate();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      if (mode === "signup") await register(email, password, name);
      else await login(email, password);
      nav((loc.state as { from?: string } | null)?.from || "/", { replace: true });
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid min-h-dvh lg:grid-cols-2">
      <section className="relative hidden overflow-hidden border-r border-line p-12 lg:flex lg:flex-col">
        <div className="absolute -left-32 -top-32 h-96 w-96 rounded-full bg-brand/25 blur-3xl" />
        <div className="absolute -bottom-40 right-0 h-96 w-96 rounded-full bg-brand-2/20 blur-3xl" />
        <Logo size={34} />
        <div className="relative mt-auto max-w-lg">
          <h1 className="text-5xl font-extrabold leading-[1.05] tracking-tight">
            1 long video. <span className="text-grad">10 viral clips.</span> In one click.
          </h1>
          <p className="mt-4 text-lg text-ink-2">
            Paste a YouTube link or upload a video. AI picks the best moments, reframes them vertically and adds captions.
          </p>
          <div className="mt-10 grid grid-cols-2 gap-5">
            {FEATURES.map((f) => (
              <div key={f.title}>
                <f.icon className="mb-2 h-5 w-5 text-violet-300" />
                <div className="font-semibold">{f.title}</div>
                <div className="text-sm text-ink-2">{f.text}</div>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="flex flex-col justify-center px-5 py-10 sm:px-10">
        <div className="mx-auto w-full max-w-sm">
          <div className="lg:hidden">
            <Logo size={32} />
            <h1 className="mt-6 text-3xl font-extrabold leading-tight tracking-tight">
              Long video in. <span className="text-grad">Viral clips out.</span>
            </h1>
            <p className="mt-2 text-ink-2">AI clipping, captions and reframing — free to try.</p>
            <div className="mt-5 flex flex-wrap gap-2 text-xs text-ink-2">
              {[
                [Zap, "1-click clips"],
                [Wand2, "Viral score"],
                [Languages, "Hindi + 50 languages"],
              ].map(([Icon, t]) => {
                const I = Icon as typeof Zap;
                return (
                  <span key={t as string} className="inline-flex items-center gap-1.5 rounded-full border border-line px-2.5 py-1">
                    <I className="h-3.5 w-3.5 text-violet-300" /> {t as string}
                  </span>
                );
              })}
            </div>
          </div>

          <div className="mt-8 rounded-3xl border border-line bg-surface p-6">
            <div className="mb-5 grid grid-cols-2 rounded-xl bg-surface-2 p-1 text-sm font-semibold">
              {(["signup", "login"] as const).map((m) => (
                <button
                  key={m}
                  onClick={() => setMode(m)}
                  className={`h-9 rounded-lg ${mode === m ? "bg-bg text-white" : "text-ink-2"}`}
                >
                  {m === "signup" ? "Start free" : "Log in"}
                </button>
              ))}
            </div>
            <GoogleButton />
            <form onSubmit={submit} className="space-y-3">
              {mode === "signup" && (
                <Input placeholder="Your name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
              )}
              <Input
                type="email"
                required
                placeholder="Email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="email"
                inputMode="email"
              />
              <Input
                type="password"
                required
                minLength={6}
                placeholder="Password (min 6 characters)"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete={mode === "signup" ? "new-password" : "current-password"}
              />
              <Button type="submit" loading={busy} className="w-full" size="lg">
                {mode === "signup" ? "Create free account" : "Log in"}
              </Button>
            </form>
            {mode === "signup" && (
              <p className="mt-3 text-center text-xs text-ink-3">Free trial · no card needed</p>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
