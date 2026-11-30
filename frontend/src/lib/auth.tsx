import { useQueryClient } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, getToken, getWorkspace, setToken, setWorkspace } from "./api";
import type { Usage, User, WorkspaceLite } from "./types";

export interface AppConfig {
  app_name: string; google_client_id: string; payment_provider: string; razorpay_key_id: string; dev: boolean;
  support_email: string; company_name: string; company_address: string; referral_bonus_videos: number;
  banner: { text?: string; tone?: string; link?: string }; push_key: string;
}

interface Session {
  user: User; workspaces: WorkspaceLite[]; workspace_id: string; usage: Usage; unread: number;
  banner: AppConfig["banner"]; role?: string;
}

interface AuthState {
  user: User | null;
  usage: Usage | null;
  workspaces: WorkspaceLite[];
  workspace: WorkspaceLite | null;
  role: string;
  unread: number;
  config: AppConfig | null;
  loading: boolean;
  clientId: string | null;
  setClientId: (id: string | null) => void;
  otpStart: (email: string) => Promise<{ dev_code?: string; sent: boolean }>;
  otpVerify: (email: string, code: string, name: string) => Promise<boolean>;
  google: (credential: string) => Promise<void>;
  logout: () => void;
  refresh: () => Promise<void>;
  switchWorkspace: (id: string) => Promise<void>;
  setUsage: (u: Usage) => void;
  setUnread: (n: number) => void;
}

const Ctx = createContext<AuthState | null>(null);

function refCode(): string {
  try {
    const p = new URLSearchParams(location.search).get("ref");
    if (p) localStorage.setItem("ck_ref", p);
    return localStorage.getItem("ck_ref") || "";
  } catch {
    return "";
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [s, setS] = useState<Session | null>(null);
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [clientId, setClientIdState] = useState<string | null>(null);

  const accept = useCallback((r: Session) => {
    setS(r);
    if (!getWorkspace() || !r.workspaces.some((w) => w.id === getWorkspace())) setWorkspace(r.workspace_id);
    try {
      setClientIdState(localStorage.getItem(`ck_client_${getWorkspace()}`));
    } catch {
      /* ignore */
    }
  }, []);

  const refresh = useCallback(async () => {
    if (!getToken()) {
      setS(null);
      setLoading(false);
      return;
    }
    try {
      accept(await api<Session>("/api/auth/me"));
    } catch {
      setS(null);
    } finally {
      setLoading(false);
    }
  }, [accept]);

  useEffect(() => {
    refCode();
    refresh();
    api<AppConfig>("/api/config").then(setConfig).catch(() => undefined);
    const onLogout = () => setS(null);
    window.addEventListener("ck:logout", onLogout);
    // keep the session fresh (silent token refresh once a day)
    const iv = setInterval(() => {
      if (getToken()) api<{ token: string }>("/api/auth/refresh", { method: "POST" }).then((r) => setToken(r.token)).catch(() => undefined);
    }, 6 * 3600 * 1000);
    return () => {
      window.removeEventListener("ck:logout", onLogout);
      clearInterval(iv);
    };
  }, [refresh]);

  const value = useMemo<AuthState>(() => {
    const wsId = getWorkspace() || s?.workspace_id;
    const workspace = s?.workspaces.find((w) => w.id === wsId) ?? null;
    return {
      user: s?.user ?? null,
      usage: s?.usage ?? null,
      workspaces: s?.workspaces ?? [],
      workspace,
      role: workspace?.role ?? "owner",
      unread: s?.unread ?? 0,
      config,
      loading,
      clientId,
      setClientId: (id) => {
        setClientIdState(id);
        try {
          if (id) localStorage.setItem(`ck_client_${wsId}`, id);
          else localStorage.removeItem(`ck_client_${wsId}`);
        } catch {
          /* ignore */
        }
      },
      otpStart: (email) => api("/api/auth/otp/start", { method: "POST", json: { email } }),
      otpVerify: async (email, code, name) => {
        const r = await api<Session & { token: string }>("/api/auth/otp/verify", {
          method: "POST",
          json: { email, code, name, ref: refCode() },
        });
        setToken(r.token);
        setWorkspace(r.workspace_id);
        accept(r);
        return !(r.user.prefs as { onboarded?: boolean })?.onboarded;
      },
      google: async (credential) => {
        const r = await api<Session & { token: string }>("/api/auth/google", { method: "POST", json: { credential, ref: refCode() } });
        setToken(r.token);
        setWorkspace(r.workspace_id);
        accept(r);
      },
      logout: () => {
        setToken(null);
        setWorkspace(null);
        qc.clear();
        setS(null);
      },
      refresh,
      switchWorkspace: async (id) => {
        setWorkspace(id);
        qc.clear();
        await refresh();
      },
      setUsage: (u) => setS((x) => (x ? { ...x, usage: u } : x)),
      setUnread: (n) => setS((x) => (x && x.unread !== n ? { ...x, unread: n } : x)),
    };
  }, [s, config, loading, clientId, refresh, accept, qc]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAuth outside provider");
  return v;
}

export const isTeam = (w: WorkspaceLite | null) => w?.kind === "team";
export const canAdmin = (role: string) => role === "owner" || role === "admin";
