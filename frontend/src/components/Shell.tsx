import clsx from "clsx";
import { Crown, Download, Film, FolderOpen, Home, Plus, Shield, Sparkles, User } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Link, NavLink, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { useInstall } from "../lib/hooks";
import { Logo } from "./Logo";
import { UpgradeSheet } from "./UpgradeSheet";

const NAV = [
  { to: "/", label: "Home", icon: Home, end: true },
  { to: "/projects", label: "Projects", icon: FolderOpen },
  { to: "/exports", label: "My clips", icon: Film },
  { to: "/pricing", label: "Upgrade", icon: Crown },
  { to: "/account", label: "Account", icon: User },
];

export function UsagePill() {
  const { usage } = useAuth();
  if (!usage) return null;
  const trial = usage.plan.id === "trial";
  return (
    <Link
      to="/pricing"
      className={clsx(
        "inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-semibold",
        trial ? "border-amber-400/40 bg-amber-400/10 text-amber-200" : "border-brand/40 bg-brand/10 text-violet-200",
      )}
      title="Videos left"
    >
      <Sparkles className="h-3.5 w-3.5" />
      {usage.videos_left} {usage.videos_left === 1 ? "video" : "videos"} left
      {trial && <span className="ml-1 rounded-full bg-amber-400 px-1.5 text-[10px] font-bold text-black">FREE</span>}
    </Link>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const { canInstall, install } = useInstall();
  const nav = useNavigate();
  const loc = useLocation();
  const [upgrade, setUpgrade] = useState<string | null>(null);

  useEffect(() => {
    const on = (e: Event) => setUpgrade((e as CustomEvent<string>).detail || "");
    window.addEventListener("ck:upgrade", on);
    return () => window.removeEventListener("ck:upgrade", on);
  }, []);
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [loc.pathname]);

  const items = user?.is_admin ? [...NAV, { to: "/admin", label: "Admin", icon: Shield }] : NAV;
  const editor = /^\/clips\//.test(loc.pathname);

  return (
    <div className="min-h-dvh lg:pl-64">
      {/* desktop sidebar */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 flex-col border-r border-line bg-surface/60 p-4 lg:flex">
        <Link to="/" className="mb-6 px-2">
          <Logo />
        </Link>
        <button
          onClick={() => nav("/", { state: { focus: Date.now() } })}
          className="grad-brand mb-5 flex h-11 items-center justify-center gap-2 rounded-xl text-sm font-semibold text-white"
        >
          <Plus className="h-4 w-4" /> Create new
        </button>
        <nav className="flex flex-col gap-1">
          {items.map((n) => (
            <NavLink
              key={n.to}
              to={n.to}
              end={n.end}
              className={({ isActive }) =>
                clsx(
                  "flex h-10 items-center gap-3 rounded-xl px-3 text-sm font-medium transition",
                  isActive ? "bg-surface-2 text-white" : "text-ink-2 hover:bg-surface-2/60 hover:text-ink",
                )
              }
            >
              <n.icon className="h-4.5 w-4.5" />
              {n.label}
            </NavLink>
          ))}
        </nav>
        <div className="mt-auto space-y-3">
          {canInstall && (
            <button onClick={install} className="flex h-10 w-full items-center gap-3 rounded-xl px-3 text-sm text-ink-2 hover:bg-surface-2">
              <Download className="h-4 w-4" /> Install app
            </button>
          )}
          <UsagePill />
          <div className="truncate px-1 text-xs text-ink-3">{user?.email}</div>
        </div>
      </aside>

      {/* mobile top bar */}
      {!editor && (
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-line/60 bg-bg/90 px-4 backdrop-blur-none lg:hidden">
          <Link to="/">
            <Logo />
          </Link>
          <div className="flex items-center gap-2">
            {canInstall && (
              <button onClick={install} className="rounded-full p-2 text-ink-2" aria-label="Install app">
                <Download className="h-5 w-5" />
              </button>
            )}
            <UsagePill />
          </div>
        </header>
      )}

      <main className={clsx("mx-auto w-full max-w-6xl px-4 lg:px-8", editor ? "pb-6" : "pb-28 pt-4 lg:pb-12 lg:pt-8")}>
        {children}
      </main>

      {/* mobile bottom nav */}
      {!editor && (
        <nav className="pb-safe fixed inset-x-0 bottom-0 z-30 border-t border-line bg-surface lg:hidden">
          <div className="mx-auto grid h-16 max-w-md grid-cols-5 items-center">
            {[NAV[0], NAV[1]].map((n) => (
              <MobileTab key={n.to} {...n} />
            ))}
            <div className="flex justify-center">
              <button
                onClick={() => nav("/", { state: { focus: Date.now() } })}
                aria-label="Create"
                className="grad-brand -mt-6 flex h-14 w-14 items-center justify-center rounded-2xl text-white shadow-xl shadow-fuchsia-900/40"
              >
                <Plus className="h-7 w-7" />
              </button>
            </div>
            {[NAV[2], NAV[4]].map((n) => (
              <MobileTab key={n.to} {...n} />
            ))}
          </div>
        </nav>
      )}
      <UpgradeSheet open={upgrade !== null} reason={upgrade ?? ""} onClose={() => setUpgrade(null)} />
    </div>
  );
}

function MobileTab({ to, label, icon: Icon, end }: { to: string; label: string; icon: typeof Home; end?: boolean }) {
  return (
    <NavLink
      to={to}
      end={end}
      className={({ isActive }) =>
        clsx("flex flex-col items-center gap-0.5 text-[11px] font-medium", isActive ? "text-white" : "text-ink-3")
      }
    >
      <Icon className="h-5 w-5" />
      {label}
    </NavLink>
  );
}
