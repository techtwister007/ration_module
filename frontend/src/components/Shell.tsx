import {
  Bell, Buildings, CalendarDots, ChartLineUp, CaretUpDown, Check, Crown, DotsThreeOutline, DownloadSimple, FilmStrip, FolderSimple,
  House, Kanban, Keyboard, MagnifyingGlass, Moon, Palette, Plus, ShieldStar, SidebarSimple, Sparkle, Sun, User, UsersThree, X,
} from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { lazy, Suspense, useCallback, useEffect, useState, type ReactNode } from "react";
import { Link, NavLink, useLocation, useNavigate } from "react-router-dom";
import { api } from "../lib/api";
import { canAdmin, isTeam, useAuth } from "../lib/auth";
import { timeAgo } from "../lib/format";
import { useClients, useInstall, useMediaQuery } from "../lib/hooks";
import { CommandPalette, ShortcutsHelp } from "./CommandPalette";
import { t } from "../lib/i18n";
import { useLiveUpdates } from "../lib/live";
import { applyTheme, getTheme, type ThemeMode } from "../lib/theme";
import type { NotificationT } from "../lib/types";
import { Logo } from "./Logo";
import { Avatar, Menu, MenuItem, Sheet } from "./ui";
const UpgradeSheet = lazy(() => import("./UpgradeSheet").then((m) => ({ default: m.UpgradeSheet })));

type NavItem = { to: string; label: string; icon: typeof House; end?: boolean; team?: boolean; admin?: boolean };
const NAV: NavItem[] = [
  { to: "/", label: "Home", icon: House, end: true },
  { to: "/projects", label: "Projects", icon: FolderSimple },
  { to: "/board", label: "Board", icon: Kanban, team: true },
  { to: "/calendar", label: "Calendar", icon: CalendarDots },
  { to: "/exports", label: "My clips", icon: FilmStrip },
  { to: "/results", label: "Results", icon: ChartLineUp },
  { to: "/brand", label: "Brand kits", icon: Palette },
  { to: "/clients", label: "Clients", icon: Buildings, team: true },
  { to: "/team", label: "Team", icon: UsersThree, team: true },
  { to: "/pricing", label: "Upgrade", icon: Crown },
  { to: "/account", label: "Account", icon: User },
  { to: "/admin", label: "Admin", icon: ShieldStar, admin: true },
];

export function UsagePill() {
  const { usage } = useAuth();
  if (!usage) return null;
  const trial = usage.plan.id === "trial";
  return (
    <Link
      to="/pricing"
      className={clsx(
        "inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition hover:scale-[1.03]",
        trial ? "border-amber-400/40 bg-amber-400/12 text-amber-600 dark:text-amber-200" : "border-brand/40 bg-brand/10 text-violet-600 dark:text-violet-200",
      )}
    >
      <Sparkle weight="fill" className="h-3.5 w-3.5" />
      <span className="tabular">{usage.videos_left}</span> {t("videos left")}
      {trial && <span className="ml-0.5 rounded-full bg-amber-400 px-1.5 text-[10px] font-bold text-black">FREE</span>}
    </Link>
  );
}

export function ThemeToggle({ compact }: { compact?: boolean }) {
  const [mode, setMode] = useState<ThemeMode>(getTheme());
  const next: Record<ThemeMode, ThemeMode> = { system: "light", light: "dark", dark: "system" };
  const Icon = mode === "light" ? Sun : mode === "dark" ? Moon : Sun;
  return (
    <button
      onClick={() => {
        const n = next[mode];
        setMode(n);
        applyTheme(n);
      }}
      className={clsx("flex items-center gap-2 rounded-xl text-ink-2 transition hover:bg-surface-2 hover:text-ink", compact ? "p-2" : "h-10 w-full px-3 text-sm")}
      aria-label={`Theme: ${mode}`}
      title={`Theme: ${mode}`}
    >
      <Icon className="h-5 w-5" weight={mode === "system" ? "duotone" : "regular"} />
      {!compact && <span className="capitalize">{mode} theme</span>}
    </button>
  );
}

function WorkspaceSwitcher() {
  const { workspaces, workspace, switchWorkspace } = useAuth();
  const nav = useNavigate();
  return (
    <Menu
      align="left"
      trigger={
        <button className="btn-soft flex h-12 w-full items-center gap-2.5 rounded-2xl px-2.5 text-left">
          <Avatar name={workspace?.name ?? "?"} size={30} color={workspace?.white_label?.color} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold">{workspace?.name}</span>
            <span className="block text-[11px] capitalize text-ink-3">{workspace?.kind === "team" ? `Team · ${workspace.plan}` : `Personal · ${workspace?.plan}`}</span>
          </span>
          <CaretUpDown className="h-4 w-4 text-ink-3" />
        </button>
      }
    >
      {(close) => (
        <>
          {workspaces.map((w) => (
            <MenuItem key={w.id} active={w.id === workspace?.id} onClick={() => { close(); switchWorkspace(w.id).then(() => nav("/")); }}>
              <Avatar name={w.name} size={24} color={w.white_label?.color} />
              <span className="flex-1 truncate">{w.name}</span>
              {w.id === workspace?.id && <Check className="h-4 w-4 text-brand" />}
            </MenuItem>
          ))}
          <div className="my-1 h-px bg-line" />
          <MenuItem onClick={() => { close(); nav("/team?create=1"); }}>
            <Plus className="h-4 w-4" /> Create agency / team workspace
          </MenuItem>
        </>
      )}
    </Menu>
  );
}

function WorkspaceSwitcherCompact() {
  const { workspaces, workspace, switchWorkspace } = useAuth();
  const nav = useNavigate();
  if (workspaces.length < 2) return null;
  return (
    <Menu align="left" trigger={<button className="flex h-9 items-center gap-2 rounded-xl border border-line bg-surface-2/70 px-2 text-sm font-medium"><Avatar name={workspace?.name ?? "?"} size={22} color={workspace?.white_label?.color} /><span className="max-w-[8rem] truncate">{workspace?.name}</span><CaretUpDown className="h-3.5 w-3.5 text-ink-3" /></button>}>
      {(close) => workspaces.map((w) => (
        <MenuItem key={w.id} active={w.id === workspace?.id} onClick={() => { close(); switchWorkspace(w.id).then(() => nav("/")); }}>
          <Avatar name={w.name} size={22} color={w.white_label?.color} /><span className="flex-1 truncate">{w.name}</span>
        </MenuItem>
      ))}
    </Menu>
  );
}

function ClientSwitcher() {
  const { workspace, clientId, setClientId } = useAuth();
  const { data: clients } = useClients();
  const qc = useQueryClient();
  if (!isTeam(workspace) || !clients?.length) return null;
  const cur = clients.find((c) => c.id === clientId);
  const pick = (id: string | null) => {
    setClientId(id);
    qc.invalidateQueries();
  };
  return (
    <Menu
      align="left"
      trigger={
        <button className="flex h-9 items-center gap-2 rounded-xl border border-line bg-surface-2/70 px-2.5 text-sm font-medium">
          <span className="h-2.5 w-2.5 rounded-full" style={{ background: cur?.color ?? "var(--ink-3)" }} />
          <span className="max-w-[9rem] truncate">{cur?.name ?? "All clients"}</span>
          <CaretUpDown className="h-3.5 w-3.5 text-ink-3" />
        </button>
      }
    >
      {(close) => (
        <>
          <MenuItem active={!clientId} onClick={() => { pick(null); close(); }}>All clients</MenuItem>
          {clients.map((c) => (
            <MenuItem key={c.id} active={c.id === clientId} onClick={() => { pick(c.id); close(); }}>
              <span className="h-2.5 w-2.5 rounded-full" style={{ background: c.color }} />
              {c.name}
            </MenuItem>
          ))}
        </>
      )}
    </Menu>
  );
}

function NotificationsButton() {
  const { unread, setUnread } = useAuth();
  const [open, setOpen] = useState(false);
  const nav = useNavigate();
  const q = useQuery({
    queryKey: ["notifications"],
    queryFn: () => api<{ notifications: NotificationT[] }>("/api/notifications").then((r) => r.notifications),
    enabled: open,
  });
  useEffect(() => {
    if (open && unread) {
      api("/api/notifications/read", { method: "POST" }).then(() => setUnread(0)).catch(() => undefined);
    }
  }, [open, unread, setUnread]);
  return (
    <>
      <button onClick={() => setOpen(true)} className="relative rounded-xl p-2 text-ink-2 transition hover:bg-surface-2 hover:text-ink" aria-label={t("Notifications")}>
        <Bell className="h-5 w-5" weight={unread ? "fill" : "regular"} />
        {unread > 0 && (
          <span className="anim-pop absolute -right-0.5 -top-0.5 flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-brand-2 px-1 text-[10px] font-bold text-white">
            {unread > 9 ? "9+" : unread}
          </span>
        )}
      </button>
      <Sheet open={open} onClose={() => setOpen(false)} title={t("Notifications")}>
        {!q.data ? (
          <div className="space-y-2">{[0, 1, 2].map((i) => <div key={i} className="skeleton h-14 rounded-xl" />)}</div>
        ) : q.data.length === 0 ? (
          <p className="py-10 text-center text-sm text-ink-3">You're all caught up ✨</p>
        ) : (
          <div className="stagger space-y-1.5">
            {q.data.map((n) => (
              <button
                key={n.id}
                onClick={() => { setOpen(false); if (n.link) nav(n.link); }}
                className={clsx("flex w-full gap-3 rounded-2xl p-3 text-left transition hover:bg-surface-2", !n.read && "bg-brand/6")}
              >
                <span className={clsx("mt-1.5 h-2 w-2 shrink-0 rounded-full", n.read ? "bg-transparent" : "bg-brand")} />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold">{n.title}</span>
                  {n.body && <span className="line-clamp-2 block text-xs text-ink-2">{n.body}</span>}
                  <span className="text-[11px] text-ink-3">{timeAgo(n.created_at)}</span>
                </span>
              </button>
            ))}
          </div>
        )}
      </Sheet>
    </>
  );
}

function StatusBanners() {
  const { usage } = useAuth();
  const [online, setOnline] = useState(typeof navigator === "undefined" ? true : navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);
  return (
    <>
      {!online && <div className="anim-rise bg-amber-500 px-4 py-1.5 text-center text-xs font-semibold text-black">You're offline — showing saved data. Changes will sync when you're back.</div>}
      {usage?.expired && (
        <Link to="/pricing" className="block bg-red-500 px-4 py-1.5 text-center text-xs font-semibold text-white">
          Your plan has ended — you're on the free trial limits. Renew to keep 1080p exports and your quota →
        </Link>
      )}
    </>
  );
}

function Banner() {
  const { config } = useAuth();
  const b = config?.banner;
  const [hidden, setHidden] = useState(() => {
    try {
      return localStorage.getItem("ck_banner") === b?.text;
    } catch {
      return false;
    }
  });
  if (!b?.text || hidden) return null;
  return (
    <div className="grad-brand relative flex items-center justify-center gap-3 px-10 py-2 text-center text-sm font-medium text-white">
      {b.link ? <Link to={b.link} className="underline-offset-2 hover:underline">{b.text}</Link> : b.text}
      <button
        className="absolute right-2 rounded-full p-1 hover:bg-white/15"
        aria-label="Dismiss"
        onClick={() => {
          setHidden(true);
          try {
            localStorage.setItem("ck_banner", b.text || "");
          } catch {
            /* ignore */
          }
        }}
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const { user, workspace, role, setUnread } = useAuth();
  const { canInstall, install, ios } = useInstall();
  const nav = useNavigate();
  const loc = useLocation();
  const [upgrade, setUpgrade] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [iosHelp, setIosHelp] = useState(false);
  const [palette, setPalette] = useState(false);
  const [help, setHelp] = useState(false);
  const lgUp = useMediaQuery("(min-width: 1024px)");
  const xlUp = useMediaQuery("(min-width: 1280px)");
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem("ck_sidebar") === "rail";
    } catch {
      return false;
    }
  });
  const toggleCollapsed = () => {
    setCollapsed((c) => {
      try {
        localStorage.setItem("ck_sidebar", c ? "full" : "rail");
      } catch {
        /* ignore */
      }
      return !c;
    });
  };
  useLiveUpdates(useCallback((n: number) => setUnread(n), [setUnread]));

  useEffect(() => {
    const on = (e: Event) => setUpgrade((e as CustomEvent<string>).detail || "");
    window.addEventListener("ck:upgrade", on);
    return () => window.removeEventListener("ck:upgrade", on);
  }, []);
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [loc.pathname]);

  const items = NAV.filter((n) => (!n.team || isTeam(workspace)) && (!n.admin || user?.is_admin) && !(n.to === "/team" && !canAdmin(role) && false));
  const immersive = /^\/clips\//.test(loc.pathname);
  const wide = /^\/(board|calendar|projects|admin|clips|$)/.test(loc.pathname) || loc.pathname === "/";
  const doInstall = async () => {
    if (ios) setIosHelp(true);
    else await install();
  };

  // tablets get an icon rail; desktop can collapse to it; the editor auto-collapses below 1280px for space
  const rail = !lgUp || collapsed || (immersive && !xlUp);
  return (
    <div className={clsx("min-h-dvh transition-[padding] duration-300", rail ? "md:pl-[76px]" : "md:pl-[76px] lg:pl-[17rem]")}>
      {/* tablet rail / desktop sidebar */}
      <aside className={clsx("glass fixed inset-y-0 left-0 z-30 hidden flex-col border-r transition-[width] duration-300 md:flex", rail ? "w-[76px] items-center px-2 py-4" : "w-[17rem] p-4")}>
        <Link to="/" className={clsx("mb-5", rail ? "" : "px-2")} viewTransition aria-label="Home">
          {rail ? <img src="/favicon.svg" width={34} height={34} alt="" className="drop-shadow-[0_6px_14px_rgba(168,85,247,0.45)]" /> : <Logo />}
        </Link>
        {!rail && <WorkspaceSwitcher />}
        <button
          onClick={() => nav("/", { state: { focus: Date.now() }, viewTransition: true })}
          title={t("Create new")}
          className={clsx("grad-brand btn-3d sheen mb-4 flex items-center justify-center gap-2 rounded-xl text-sm font-semibold text-white", rail ? "h-11 w-11" : "mt-4 h-11")}
        >
          <Plus weight="bold" className="h-4 w-4" /> {!rail && t("Create new")}
        </button>
        <button onClick={() => setPalette(true)} title="Search (⌘K)"
          className={clsx("mb-3 flex items-center gap-2 rounded-xl border border-line bg-surface-2/70 text-sm text-ink-3 transition hover:text-ink", rail ? "h-10 w-10 justify-center" : "h-10 px-3")}>
          <MagnifyingGlass className="h-4 w-4" />{!rail && <><span className="flex-1 text-left">Search & commands</span><kbd className="rounded-md border border-line px-1.5 text-[10px]">⌘K</kbd></>}
        </button>
        <nav className={clsx("flex flex-1 flex-col gap-0.5 overflow-y-auto", rail ? "items-center" : "-mx-1 px-1")}>
          {items.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.end} viewTransition title={t(n.label)}
              className={({ isActive }) => clsx("group flex h-10 items-center gap-3 rounded-xl text-sm font-medium transition",
                rail ? "w-11 justify-center" : "px-3", isActive ? "depth text-ink" : "text-ink-2 hover:bg-surface-2/70 hover:text-ink")}>
              {({ isActive }) => (
                <>
                  <n.icon className={clsx("h-5 w-5 shrink-0 transition", isActive && "text-brand")} weight={isActive ? "duotone" : "regular"} />
                  {!rail && t(n.label)}
                </>
              )}
            </NavLink>
          ))}
        </nav>
        <div className={clsx("mt-3 space-y-2 border-t border-line pt-3", rail && "flex flex-col items-center")}>
          {canInstall && !rail && (
            <button onClick={doInstall} className="flex h-10 w-full items-center gap-3 rounded-xl px-3 text-sm text-ink-2 hover:bg-surface-2">
              <DownloadSimple className="h-5 w-5" /> Install app
            </button>
          )}
          <ThemeToggle compact={rail} />
          {lgUp && (
            <button onClick={toggleCollapsed} title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              className={clsx("flex items-center gap-3 rounded-xl text-sm text-ink-2 transition hover:bg-surface-2 hover:text-ink", rail ? "p-2" : "h-10 w-full px-3")}>
              {collapsed ? <SidebarSimple className="h-5 w-5" /> : <><SidebarSimple weight="fill" className="h-5 w-5" /> Collapse</>}
            </button>
          )}
          {!rail && <div className="flex items-center justify-between px-1 pt-1"><UsagePill /></div>}
        </div>
      </aside>

      <StatusBanners />
      <Banner />
      {/* top bar */}
      {!immersive && (
        <header className="glass pt-safe sticky top-0 z-30 border-b">
          <div className="mx-auto flex h-14 max-w-[1600px] items-center justify-between gap-2 px-4 lg:px-8">
            <Link to="/" className="md:hidden" viewTransition>
              <Logo size={28} />
            </Link>
            <div className="hidden items-center gap-2 md:flex">
              {rail && <WorkspaceSwitcherCompact />}
              <ClientSwitcher />
            </div>
            <div className="flex items-center gap-1">
              <div className="md:hidden">
                <ClientSwitcher />
              </div>
              <button onClick={() => setPalette(true)} className="rounded-xl p-2 text-ink-2 hover:bg-surface-2 md:hidden" aria-label="Search"><MagnifyingGlass className="h-5 w-5" /></button>
              <span className={clsx("hidden sm:inline-flex", !rail && "lg:hidden")}>
                <UsagePill />
              </span>
              <button onClick={() => setHelp(true)} className="hidden rounded-xl p-2 text-ink-2 hover:bg-surface-2 lg:block" aria-label="Keyboard shortcuts" title="Keyboard shortcuts (?)"><Keyboard className="h-5 w-5" /></button>
              <ThemeToggle compact />
              <NotificationsButton />
              <Link to="/account" className="ml-1 hidden md:block" aria-label="Account">
                <Avatar name={user?.name || user?.email || "?"} size={32} />
              </Link>
            </div>
          </div>
        </header>
      )}

      <main className={clsx("mx-auto w-full px-4 lg:px-8", wide ? "max-w-[1600px]" : "max-w-6xl", immersive ? "" : "pb-32 pt-5 md:pb-14 lg:pt-8")}>{children}</main>
      <CommandPalette open={palette} onClose={() => setPalette(false)} onOpen={() => setPalette(true)} onHelp={() => setHelp(true)} />
      <ShortcutsHelp open={help} onClose={() => setHelp(false)} />

      {/* mobile bottom nav */}
      {!immersive && (
        <nav className="glass pb-safe fixed inset-x-0 bottom-0 z-30 border-t md:hidden">
          <div className="mx-auto grid h-16 max-w-md grid-cols-5 items-center">
            <MobileTab to="/" label="Home" icon={House} end />
            <MobileTab to="/projects" label="Projects" icon={FolderSimple} />
            <div className="flex justify-center">
              <button
                onClick={() => nav("/", { state: { focus: Date.now() }, viewTransition: true })}
                aria-label="Create"
                className="grad-brand btn-3d -mt-7 flex h-14 w-14 items-center justify-center rounded-2xl text-white transition active:scale-90"
              >
                <Plus weight="bold" className="h-7 w-7" />
              </button>
            </div>
            <MobileTab to="/calendar" label="Calendar" icon={CalendarDots} />
            <button onClick={() => setMore(true)} className="flex flex-col items-center gap-0.5 text-[11px] font-medium text-ink-3">
              <DotsThreeOutline className="h-5 w-5" />
              More
            </button>
          </div>
        </nav>
      )}
      <Sheet open={more} onClose={() => setMore(false)} title="More">
        <div className="mb-4">
          <WorkspaceSwitcher />
        </div>
        <div className="stagger grid grid-cols-3 gap-2">
          {items
            .filter((n) => !["/", "/projects", "/calendar"].includes(n.to))
            .map((n) => (
              <Link
                key={n.to}
                to={n.to}
                onClick={() => setMore(false)}
                className="depth flex flex-col items-center gap-2 rounded-2xl p-3 text-center text-xs font-medium"
              >
                <n.icon className="h-6 w-6 text-brand" weight="duotone" />
                {t(n.label)}
              </Link>
            ))}
        </div>
        <div className="mt-4 flex items-center justify-between gap-2">
          <UsagePill />
          {canInstall && (
            <button onClick={doInstall} className="btn-soft flex h-9 items-center gap-2 rounded-xl px-3 text-sm">
              <DownloadSimple className="h-4 w-4" /> Install app
            </button>
          )}
        </div>
      </Sheet>
      <Sheet open={iosHelp} onClose={() => setIosHelp(false)} title="Install on iPhone">
        <ol className="list-decimal space-y-2 pl-5 text-sm text-ink-2">
          <li>Tap the <b>Share</b> button in Safari's toolbar.</li>
          <li>Choose <b>Add to Home Screen</b>.</li>
          <li>Open ClipKaro from your home screen — notifications work there.</li>
        </ol>
      </Sheet>
      {upgrade !== null && (
        <Suspense fallback={null}>
          <UpgradeSheet open reason={upgrade} onClose={() => setUpgrade(null)} />
        </Suspense>
      )}
    </div>
  );
}

function MobileTab({ to, label, icon: Icon, end }: { to: string; label: string; icon: typeof House; end?: boolean }) {
  return (
    <NavLink to={to} end={end} viewTransition className={({ isActive }) => clsx("flex flex-col items-center gap-0.5 text-[11px] font-medium transition", isActive ? "text-ink" : "text-ink-3")}>
      {({ isActive }) => (
        <>
          <Icon className={clsx("h-5 w-5 transition", isActive && "scale-110 text-brand")} weight={isActive ? "fill" : "regular"} />
          {t(label)}
        </>
      )}
    </NavLink>
  );
}
