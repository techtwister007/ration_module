import { CalendarPlus, MagicWand } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useState } from "react";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { enablePush, pushState } from "../lib/push";
import { BrandIcon, PLATFORMS, platformName } from "./BrandIcon";
import { Button, Input, Sheet, Textarea, useToast } from "./ui";

const BEST: Record<string, string[]> = { instagram: ["12:00", "19:00", "21:00"], youtube: ["17:00", "20:00"], tiktok: ["19:00", "22:00"], linkedin: ["09:00", "12:30"], x: ["09:00", "18:00"], facebook: ["13:00", "20:00"] };

function localInput(d: Date) {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function ScheduleSheet({ clip, open, onClose, defaultAt }: { clip: { id: string; title: string; caption_text: string; hashtags: string[] }; open: boolean; onClose: () => void; defaultAt?: Date }) {
  const { user } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const prefPlats = ((user?.prefs as { platforms?: string[] })?.platforms ?? ["instagram", "youtube"]).filter((p) => PLATFORMS.includes(p as never));
  const [plats, setPlats] = useState<string[]>(prefPlats.length ? prefPlats : ["instagram"]);
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(19, 0, 0, 0);
  const [at, setAt] = useState(localInput(defaultAt ?? tomorrow));
  const [caption, setCaption] = useState([clip.caption_text, clip.hashtags.join(" ")].filter(Boolean).join("\n\n"));
  const [busy, setBusy] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api("/api/calendar", { method: "POST", json: { clip_id: clip.id, platforms: plats, at: new Date(at).toISOString(), caption } });
      qc.invalidateQueries({ queryKey: ["calendar"] });
      qc.invalidateQueries({ queryKey: ["clip", clip.id] });
      toast("Scheduled — we'll remind you at post time", "ok");
      if (pushState() === "default") enablePush().catch(() => undefined);
      onClose();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };
  const aiCaption = async () => {
    setAiBusy(true);
    try {
      const r = await api<{ caption: string }>("/api/calendar/ai-caption", { method: "POST", json: { clip_id: clip.id, platform: plats[0] } });
      setCaption(r.caption);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setAiBusy(false);
    }
  };
  const setTime = (hhmm: string) => {
    const d = new Date(at);
    const [h, m] = hhmm.split(":").map(Number);
    d.setHours(h, m, 0, 0);
    setAt(localInput(d));
  };
  return (
    <Sheet open={open} onClose={onClose} title="Schedule post" footer={<Button className="w-full" loading={busy} disabled={!plats.length} onClick={save}><CalendarPlus weight="bold" className="h-4 w-4" /> Schedule on {plats.length} platform{plats.length === 1 ? "" : "s"}</Button>}>
      <div className="space-y-4">
        <div className="grid grid-cols-5 gap-2">
          {PLATFORMS.slice(0, 9).map((p) => {
            const on = plats.includes(p);
            return (
              <button key={p} onClick={() => setPlats(on ? plats.filter((x) => x !== p) : [...plats, p])} className={clsx("flex flex-col items-center gap-1 rounded-2xl p-1.5 transition active:scale-95", on ? "bg-brand/10" : "opacity-50 grayscale")}>
                <BrandIcon id={p} size={36} />
                <span className="text-[10px] text-ink-2">{platformName(p)}</span>
              </button>
            );
          })}
        </div>
        <div>
          <Input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />
          <div className="mt-2 flex flex-wrap gap-1.5">
            <span className="text-xs text-ink-3">Best times for {platformName(plats[0] ?? "instagram")}:</span>
            {(BEST[plats[0]] ?? ["12:00", "19:00"]).map((tm) => (
              <button key={tm} onClick={() => setTime(tm)} className="rounded-full bg-brand/10 px-2 py-0.5 text-xs font-semibold text-brand">{tm}</button>
            ))}
          </div>
        </div>
        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wide text-ink-3">Caption</span>
            <Button size="xs" variant="ghost" loading={aiBusy} onClick={aiCaption}><MagicWand weight="fill" className="h-3.5 w-3.5 text-brand" /> Rewrite for {platformName(plats[0] ?? "instagram")}</Button>
          </div>
          <Textarea rows={5} value={caption} onChange={(e) => setCaption(e.target.value)} />
        </div>
        <p className="text-xs text-ink-3">At post time you'll get a notification with a ready-to-post kit: the video, caption copied, one tap to share.</p>
      </div>
    </Sheet>
  );
}
