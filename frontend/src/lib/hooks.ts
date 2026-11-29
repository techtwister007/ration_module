import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from "./api";
import type { Plan, Template } from "./types";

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
    queryFn: () => api<{ plans: Plan[] }>("/api/plans").then((r) => r.plans),
    staleTime: 3600_000,
  });
}

/** Opens the upgrade sheet from anywhere (quota errors, locked features). */
export function openUpgrade(reason?: string) {
  window.dispatchEvent(new CustomEvent("ck:upgrade", { detail: reason ?? "" }));
}

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: string }>;
}

let deferred: BeforeInstallPromptEvent | null = null;
if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferred = e as BeforeInstallPromptEvent;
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
  return {
    canInstall: can && !standalone,
    install: async () => {
      if (!deferred) return;
      await deferred.prompt();
      deferred = null;
      setCan(false);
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
