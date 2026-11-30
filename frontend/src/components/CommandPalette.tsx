import {
  ArrowRight, Buildings, CalendarDots, ChartLineUp, Crown, FilmStrip, FolderSimple, House, Kanban, MagnifyingGlass, Moon, Palette, Plus,
  ShieldStar, User, UsersThree,
} from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { api, getWorkspace } from "../lib/api";
import { isTeam, useAuth } from "../lib/auth";
import { useClients } from "../lib/hooks";
import { applyTheme, getTheme } from "../lib/theme";
import type { Project } from "../lib/types";
import { Sheet } from "./ui";

interface Cmd { id: string; label: string; hint?: string; icon: typeof House; group: string; run: () => void; keys?: string }

function isTyping(e: KeyboardEvent) {
  const t = e.target as HTMLElement;
  return t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
}

/** ⌘K / Ctrl+K command palette + global "g x" navigation shortcuts. */
export function CommandPalette({ open, onClose, onOpen, onHelp }: { open: boolean; onClose: () => void; onOpen: () => void; onHelp: () => void }) {
  const nav = useNavigate();
  const qc = useQueryClient();
  const { workspace, workspaces, switchWorkspace, user, setClientId } = useAuth();
  const { data: clients } = useClients();
  const [q, setQ] = useState("");
  const [idx, setIdx] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const projects = useQuery({
    queryKey: ["palette-projects", workspace?.id],
    queryFn: () => api<{ projects: Project[] }>(`/api/projects?ws=${getWorkspace()}`).then((r) => r.projects),
    enabled: open,
    staleTime: 30_000,
  });

  // global shortcuts
  useEffect(() => {
    let g = false;
    let gTimer: ReturnType<typeof setTimeout>;
    const on = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (open) onClose();
        else onOpen();
        return;
      }
      if (isTyping(e) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "/" && !open) {
        e.preventDefault();
        onOpen();
        return;
      }
      if (e.key === "?") {
        onHelp();
        return;
      }
      if (g) {
        const map: Record<string, string> = { h: "/", p: "/projects", c: "/calendar", b: "/board", m: "/exports", r: "/results", k: "/brand", t: "/team", a: "/account" };
        if (map[e.key]) nav(map[e.key], { viewTransition: true });
        g = false;
        return;
      }
      if (e.key === "g") {
        g = true;
        clearTimeout(gTimer);
        gTimer = setTimeout(() => (g = false), 900);
      }
      if (e.key === "n" && !document.querySelector("[role=dialog]")) nav("/", { state: { focus: Date.now() } });
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [open, onOpen, onClose, onHelp, nav]);

  useEffect(() => {
    if (open) {
      setQ("");
      setIdx(0);
      setTimeout(() => input.current?.focus(), 30);
    }
  }, [open]);

  const cmds = useMemo<Cmd[]>(() => {
    const go = (to: string) => () => { onClose(); nav(to, { viewTransition: true }); };
    const list: Cmd[] = [
      { id: "new", label: "New project", icon: Plus, group: "Actions", run: () => { onClose(); nav("/", { state: { focus: Date.now() } }); }, keys: "N" },
      { id: "theme", label: `Switch theme (now ${getTheme()})`, icon: Moon, group: "Actions", run: () => { const n = { system: "light", light: "dark", dark: "system" } as const; applyTheme(n[getTheme()]); onClose(); } },
      { id: "home", label: "Home", icon: House, group: "Go to", run: go("/"), keys: "G H" },
      { id: "projects", label: "Projects", icon: FolderSimple, group: "Go to", run: go("/projects"), keys: "G P" },
      { id: "calendar", label: "Calendar", icon: CalendarDots, group: "Go to", run: go("/calendar"), keys: "G C" },
      { id: "exports", label: "My clips", icon: FilmStrip, group: "Go to", run: go("/exports"), keys: "G M" },
      { id: "results", label: "Results (views & AI accuracy)", icon: ChartLineUp, group: "Go to", run: go("/results"), keys: "G R" },
      { id: "brand", label: "Brand kits", icon: Palette, group: "Go to", run: go("/brand"), keys: "G K" },
      { id: "pricing", label: "Plans & upgrade", icon: Crown, group: "Go to", run: go("/pricing") },
      { id: "account", label: "Account", icon: User, group: "Go to", run: go("/account"), keys: "G A" },
    ];
    if (isTeam(workspace)) {
      list.push({ id: "board", label: "Board", icon: Kanban, group: "Go to", run: go("/board"), keys: "G B" },
        { id: "mine", label: "My tasks", icon: Kanban, group: "Go to", run: go("/board?mine=1") },
        { id: "clients", label: "Clients", icon: Buildings, group: "Go to", run: go("/clients") },
        { id: "team", label: "Team", icon: UsersThree, group: "Go to", run: go("/team"), keys: "G T" });
      for (const c of clients ?? []) list.push({ id: `client-${c.id}`, label: `Client: ${c.name}`, hint: "filter everything", icon: Buildings, group: "Clients", run: () => { setClientId(c.id); qc.invalidateQueries(); onClose(); } });
    }
    if (user?.is_admin) list.push({ id: "admin", label: "Owner console", icon: ShieldStar, group: "Go to", run: go("/admin") });
    for (const w of workspaces) if (w.id !== workspace?.id) list.push({ id: `ws-${w.id}`, label: `Switch to ${w.name}`, icon: UsersThree, group: "Workspaces", run: () => { onClose(); switchWorkspace(w.id).then(() => nav("/")); } });
    for (const p of projects.data ?? []) list.push({ id: `p-${p.id}`, label: p.title, hint: `${p.clip_count} clips`, icon: FolderSimple, group: "Projects", run: go(`/projects/${p.id}`) });
    return list;
  }, [workspace, workspaces, clients, projects.data, user, nav, onClose, qc, setClientId, switchWorkspace]);

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    const r = s ? cmds.filter((c) => c.label.toLowerCase().includes(s) || c.group.toLowerCase().includes(s)) : cmds.filter((c) => c.group !== "Projects").concat(cmds.filter((c) => c.group === "Projects").slice(0, 5));
    return r.slice(0, 40);
  }, [cmds, q]);

  if (!open) return null;
  let lastGroup = "";
  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-start justify-center p-4 pt-[12vh]" role="dialog" aria-modal="true">
      <div className="anim-fade absolute inset-0 bg-black/50" onClick={onClose} />
      <div className="anim-pop glass relative w-full max-w-xl overflow-hidden rounded-3xl border shadow-2xl">
        <div className="flex items-center gap-3 border-b border-line px-4">
          <MagnifyingGlass className="h-5 w-5 text-ink-3" />
          <input ref={input} autoFocus value={q} placeholder="Search projects, pages, clients, actions…"
            onChange={(e) => { setQ(e.target.value); setIdx(0); }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") { e.preventDefault(); setIdx((i) => Math.min(i + 1, filtered.length - 1)); }
              if (e.key === "ArrowUp") { e.preventDefault(); setIdx((i) => Math.max(i - 1, 0)); }
              if (e.key === "Enter") filtered[idx]?.run();
              if (e.key === "Escape") onClose();
            }}
            className="h-14 flex-1 bg-transparent text-[15px] outline-none placeholder:text-ink-3" />
          <kbd className="rounded-md border border-line px-1.5 text-[10px] text-ink-3">ESC</kbd>
        </div>
        <div className="max-h-[55vh] overflow-y-auto p-2">
          {filtered.length === 0 && <p className="py-8 text-center text-sm text-ink-3">No results</p>}
          {filtered.map((c, i) => {
            const head = c.group !== lastGroup ? c.group : "";
            lastGroup = c.group;
            return (
              <div key={c.id}>
                {head && <div className="px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-ink-3">{head}</div>}
                <button onMouseEnter={() => setIdx(i)} onClick={c.run}
                  className={clsx("flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm transition", i === idx ? "bg-brand/12 text-ink" : "text-ink-2")}>
                  <c.icon className={clsx("h-4.5 w-4.5 shrink-0", i === idx && "text-brand")} weight={i === idx ? "duotone" : "regular"} />
                  <span className="flex-1 truncate">{c.label}</span>
                  {c.hint && <span className="text-xs text-ink-3">{c.hint}</span>}
                  {c.keys && <kbd className="rounded-md border border-line px-1.5 text-[10px] text-ink-3">{c.keys}</kbd>}
                  {i === idx && <ArrowRight className="h-4 w-4 text-brand" />}
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>,
    document.body,
  );
}

const SHORTCUTS: [string, [string, string][]][] = [
  ["Anywhere", [["⌘K / Ctrl K", "Search & commands"], ["/", "Search"], ["N", "New project"], ["G then H/P/C/B/M/R/K/T/A", "Go to Home / Projects / Calendar / Board / My clips / Results / Brand / Team / Account"], ["?", "This help"]]],
  ["Clip editor", [["Space", "Play / pause"], ["← / →", "Back / forward 1s (Shift: 0.1s)"], ["[ / ]", "Set clip start / end at playhead"], ["Delete", "Cut selected words"], ["⌘Z / ⌘⇧Z", "Undo / redo"], ["⌘E", "Export"], ["1–9", "Switch tool"]]],
  ["Projects", [["Shift-click", "Select a range of clips"], ["⌘A", "Select all clips"]]],
];

export function ShortcutsHelp({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Sheet open={open} onClose={onClose} title="Keyboard shortcuts" wide>
      <div className="grid gap-6 md:grid-cols-3">
        {SHORTCUTS.map(([g, list]) => (
          <div key={g}>
            <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-3">{g}</div>
            <div className="space-y-2">
              {list.map(([k, d]) => (
                <div key={k} className="flex items-start justify-between gap-3 text-sm">
                  <span className="text-ink-2">{d}</span>
                  <kbd className="shrink-0 rounded-lg border border-line bg-surface-2 px-2 py-0.5 text-xs font-semibold">{k}</kbd>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </Sheet>
  );
}
