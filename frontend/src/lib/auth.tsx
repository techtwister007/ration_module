import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, getToken, setToken } from "./api";
import type { Usage, User } from "./types";

interface AppConfig {
  app_name: string;
  google_client_id: string;
  payment_provider: string;
  razorpay_key_id: string;
  dev: boolean;
}

interface AuthState {
  user: User | null;
  usage: Usage | null;
  config: AppConfig | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (email: string, password: string, name: string) => Promise<void>;
  google: (credential: string) => Promise<void>;
  logout: () => void;
  refresh: () => Promise<void>;
  setUsage: (u: Usage) => void;
}

const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    if (!getToken()) {
      setUser(null);
      setLoading(false);
      return;
    }
    try {
      const r = await api<{ user: User; usage: Usage }>("/api/auth/me");
      setUser(r.user);
      setUsage(r.usage);
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
    api<AppConfig>("/api/auth/config").then(setConfig).catch(() => undefined);
    const onLogout = () => {
      setUser(null);
      setUsage(null);
    };
    window.addEventListener("ck:logout", onLogout);
    return () => window.removeEventListener("ck:logout", onLogout);
  }, [refresh]);

  const accept = (r: { token: string; user: User; usage: Usage }) => {
    setToken(r.token);
    setUser(r.user);
    setUsage(r.usage);
  };

  const value = useMemo<AuthState>(
    () => ({
      user,
      usage,
      config,
      loading,
      login: async (email, password) =>
        accept(await api("/api/auth/login", { method: "POST", json: { email, password } })),
      register: async (email, password, name) =>
        accept(await api("/api/auth/register", { method: "POST", json: { email, password, name } })),
      google: async (credential) => accept(await api("/api/auth/google", { method: "POST", json: { credential } })),
      logout: () => {
        setToken(null);
        setUser(null);
        setUsage(null);
      },
      refresh,
      setUsage,
    }),
    [user, usage, config, loading, refresh],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAuth outside provider");
  return v;
}
