import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from "./api";
import { useAuth } from "./auth";
import type { ClientT, Kit, Plan, Template } from "./types";

export function useTemplates() {
  return useQuery({
    queryKey: ["templates"],
    queryFn: () => api<{ templates: Template[] }>("/api/templates").then((r) => r.templates),
    staleTime: Infinity,
  });
}

export function usePlans() {
  return useQuery({
    queryKey: ["plans"],
    queryFn: () => api<{ plans: Plan[]; gst_percent: number }>("/api/plans"),
    staleTime: 3600_000,
  });
}

export function useClients() {
  const { workspace } = useAuth();
  return useQuery({
    queryKey: ["clients", workspace?.id],
    queryFn: () => api<{ clients: ClientT[] }>("/api/clients").then((r) => r.clients),
    enabled: workspace?.kind === "team",
    staleTime: 30_000,
  });
}

export function useKits() {
  const { workspace } = useAuth();
  return useQuery({
    queryKey: ["kits", workspace?.id],
    queryFn: () => api<{ kits: Kit[] }>("/api/brand-kits").then((r) => r.kits),
    staleTime: 30_000,
  });
}

export function openUpgrade(reason?: string) {
  window.dispatchEvent(new CustomEvent("ck:upgrade", { detail: reason ?? "" }));
}

interface BIP extends Event {
  prompt: () => Promise<void>;
}
let deferred: BIP | null = null;
if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferred = e as BIP;
    window.dispatchEvent(new Event("ck:installable"));
  });
}

export function useInstall() {
  const [can, setCan] = useState(!!deferred);
  useEffect(() => {
    const on = () => setCan(true);
    window.addEventListener("ck:installable", on);
    return () => window.removeEventListener("ck:installable", on);
  }, []);
  const standalone = typeof window !== "undefined" && window.matchMedia?.("(display-mode: standalone)").matches;
  const ios = typeof navigator !== "undefined" && /iphone|ipad|ipod/i.test(navigator.userAgent) && !standalone;
  return {
    canInstall: (can || ios) && !standalone,
    ios,
    install: async () => {
      if (!deferred) return false;
      await deferred.prompt();
      deferred = null;
      setCan(false);
      return true;
    },
  };
}

export function useMediaQuery(q: string) {
  const [m, setM] = useState(() => typeof window !== "undefined" && window.matchMedia(q).matches);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const on = () => setM(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [q]);
  return m;
}

/** Animated number (count-up) for scores and stats. */
export function useCountUp(target: number, ms = 700) {
  const [v, setV] = useState(0);
  useEffect(() => {
    let raf = 0;
    const t0 = performance.now();
    const tick = (t: number) => {
      const p = Math.min((t - t0) / ms, 1);
      setV(target * (1 - Math.pow(1 - p, 3)));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return v;
}
