import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { getToken } from "./api";

/** Server-Sent Events: refresh visible data whenever the server says something changed. */
export function useLiveUpdates(onUnread: (n: number) => void) {
  const qc = useQueryClient();
  useEffect(() => {
    let es: EventSource | null = null;
    let retry = 0;
    let timer: ReturnType<typeof setTimeout>;
    let first = true;
    const connect = () => {
      const t = getToken();
      if (!t) return;
      es = new EventSource(`/api/events?token=${encodeURIComponent(t)}`);
      es.addEventListener("sync", (e) => {
        retry = 0;
        try {
          onUnread(JSON.parse((e as MessageEvent).data).unread ?? 0);
        } catch {
          /* ignore */
        }
        if (first) {
          first = false;
          return;
        }
        for (const key of ["projects", "project", "clip", "board", "exports", "calendar", "notifications", "tray", "me"])
          qc.invalidateQueries({ queryKey: [key] });
      });
      es.onerror = () => {
        es?.close();
        retry = Math.min(retry + 1, 6);
        timer = setTimeout(connect, 1000 * 2 ** retry);
      };
    };
    connect();
    const onVis = () => {
      if (document.visibilityState === "visible" && (!es || es.readyState === EventSource.CLOSED)) connect();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      es?.close();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [qc, onUnread]);
}
