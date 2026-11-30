import { DownloadSimple, MagicWand, Sparkle } from "@phosphor-icons/react";
import clsx from "clsx";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, authHeaders } from "../lib/api";
import type { Clip } from "../lib/types";
import { Button, Chip, Segmented, Sheet, Skeleton, Switch, useToast } from "./ui";

type Tpl = "outline" | "box" | "glow" | "badge" | "split";
const TEMPLATES: { id: Tpl; name: string }[] = [
  { id: "outline", name: "Big outline" }, { id: "box", name: "Color box" }, { id: "glow", name: "Neon glow" },
  { id: "badge", name: "Number badge" }, { id: "split", name: "Before / after" },
];
const COLORS = ["#FFE500", "#FFFFFF", "#22FF55", "#FF3D7F", "#00E5FF", "#FF6A00"];
const STICKERS = ["", "😱", "🔥", "💰", "🤯", "❌", "✅", "👉", "🚨", "😂"];

async function fetchImage(url: string): Promise<HTMLImageElement> {
  const res = await fetch(url, { headers: authHeaders() });
  if (!res.ok) throw new Error(res.status === 409 ? "Preparing preview…" : "Couldn't load frame");
  const blob = await res.blob();
  const img = new Image();
  img.src = URL.createObjectURL(blob);
  await img.decode();
  return img;
}

function wrap(ctx: CanvasRenderingContext2D, text: string, maxW: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    const t = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(t).width > maxW && cur) {
      lines.push(cur);
      cur = w;
    } else cur = t;
  }
  if (cur) lines.push(cur);
  return lines;
}

interface Design { tpl: Tpl; text: string; color: string; pos: "top" | "middle" | "bottom"; sticker: string; zoom: number; darken: boolean }

function draw(canvas: HTMLCanvasElement, img: HTMLImageElement | null, d: Design, W: number, H: number) {
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#111";
  ctx.fillRect(0, 0, W, H);
  if (img) {
    const s = Math.max(W / img.width, H / img.height) * d.zoom;
    const iw = img.width * s;
    const ih = img.height * s;
    if (d.tpl === "split" && W < H) {
      const half = H / 2;
      const s2 = Math.max(W / img.width, half / img.height);
      ctx.save();
      ctx.filter = "grayscale(1) brightness(.7)";
      ctx.drawImage(img, (W - img.width * s2) / 2, (half - img.height * s2) / 2, img.width * s2, img.height * s2);
      ctx.restore();
      ctx.drawImage(img, (W - img.width * s2) / 2, half + (half - img.height * s2) / 2, img.width * s2, img.height * s2);
    } else {
      ctx.drawImage(img, (W - iw) / 2, (H - ih) / 2, iw, ih);
    }
  }
  if (d.darken) {
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, "rgba(0,0,0,.55)");
    g.addColorStop(0.45, "rgba(0,0,0,.05)");
    g.addColorStop(1, "rgba(0,0,0,.55)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  }
  const portrait = H > W;
  const fs = portrait ? W * 0.13 : H * 0.15;
  ctx.font = `900 ${fs}px "Inter Variable", Inter, Arial, sans-serif`;
  ctx.textAlign = portrait ? "center" : "left";
  ctx.textBaseline = "middle";
  const text = d.text.toUpperCase();
  const maxW = portrait ? W * 0.86 : W * 0.55;
  const lines = wrap(ctx, text, maxW);
  const lh = fs * 1.05;
  const blockH = lines.length * lh;
  const x = portrait ? W / 2 : W * 0.06;
  let y0 = portrait ? (d.pos === "top" ? H * 0.16 : d.pos === "middle" ? H / 2 - blockH / 2 : H * 0.72 - blockH) : H / 2 - blockH / 2;
  if (d.tpl === "split" && portrait) y0 = H / 2 - blockH / 2;
  lines.forEach((ln, i) => {
    const y = y0 + i * lh + lh / 2;
    if (d.tpl === "box") {
      const w = ctx.measureText(ln).width + fs * 0.4;
      ctx.fillStyle = d.color;
      const bx = portrait ? x - w / 2 : x - fs * 0.2;
      ctx.beginPath();
      ctx.roundRect(bx, y - lh / 2 + 4, w, lh - 4, fs * 0.12);
      ctx.fill();
      ctx.fillStyle = "#000";
      ctx.fillText(ln, x, y + 2);
      return;
    }
    if (d.tpl === "glow") {
      ctx.shadowColor = d.color;
      ctx.shadowBlur = fs * 0.5;
      ctx.fillStyle = "#fff";
      ctx.fillText(ln, x, y);
      ctx.shadowBlur = 0;
      return;
    }
    ctx.lineJoin = "round";
    ctx.lineWidth = fs * 0.16;
    ctx.strokeStyle = "#000";
    ctx.strokeText(ln, x, y);
    ctx.fillStyle = i === 0 ? d.color : "#fff";
    ctx.fillText(ln, x, y);
  });
  if (d.tpl === "badge") {
    const num = (d.text.match(/\d+/) || ["1"])[0];
    const r = portrait ? W * 0.13 : H * 0.17;
    const cx = portrait ? W * 0.8 : W * 0.86;
    const cy = portrait ? H * 0.42 : H * 0.25;
    ctx.fillStyle = d.color;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = r * 0.12;
    ctx.strokeStyle = "#000";
    ctx.stroke();
    ctx.fillStyle = "#000";
    ctx.textAlign = "center";
    ctx.font = `900 ${r * 1.1}px "Inter Variable", Inter, Arial, sans-serif`;
    ctx.fillText(num, cx, cy + r * 0.05);
  }
  if (d.sticker) {
    const ss = portrait ? W * 0.22 : H * 0.3;
    ctx.font = `${ss}px "Noto Color Emoji", "Apple Color Emoji", "Segoe UI Emoji", sans-serif`;
    ctx.textAlign = "center";
    ctx.fillText(d.sticker, portrait ? W * 0.2 : W * 0.85, portrait ? H * 0.45 : H * 0.72);
  }
}

export function CoverMaker({ clip, open, onClose, onSaved, ai }: { clip: Clip; open: boolean; onClose: () => void; onSaved: (c: Clip) => void; ai: boolean }) {
  const toast = useToast();
  const [frames, setFrames] = useState<number[] | null>(null);
  const [thumbs, setThumbs] = useState<Record<number, string>>({});
  const [t, setT] = useState<number>(clip.cover?.t ?? 0.5);
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [d, setD] = useState<Design>({ tpl: "outline", text: clip.cover?.text || clip.hook || clip.title.split(" ").slice(0, 4).join(" "), color: "#FFE500", pos: "top", sticker: "", zoom: 1, darken: true });
  const [ideas, setIdeas] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [view, setView] = useState<"tall" | "wide">("tall");
  const [inVideo, setInVideo] = useState(!!clip.edits.cover_in_video);
  const canvas = useRef<HTMLCanvasElement>(null);

  const loadFrames = useCallback(async () => {
    try {
      const r = await api<{ frames: number[] }>(`/api/clips/${clip.id}/frames`);
      setFrames(r.frames.length ? r.frames : [0.5]);
      if (r.frames[0] !== undefined && !clip.cover?.t) setT(r.frames[0]);
      r.frames.forEach(async (ft) => {
        try {
          const im = await fetchImage(`/api/clips/${clip.id}/frame?t=${ft}&w=270`);
          setThumbs((x) => ({ ...x, [ft]: im.src }));
        } catch {
          /* ignore */
        }
      });
    } catch (e) {
      const msg = (e as Error).message;
      if (/Preparing/.test(msg)) {
        setTimeout(loadFrames, 3000);
      } else toast(msg, "error");
    }
  }, [clip.id, clip.cover?.t, toast]);

  useEffect(() => {
    if (open && !frames) {
      api(`/api/clips/${clip.id}/preview`, { method: "POST" }).catch(() => undefined);
      loadFrames();
    }
  }, [open, frames, clip.id, loadFrames]);

  useEffect(() => {
    if (!open) return;
    let dead = false;
    fetchImage(`/api/clips/${clip.id}/frame?t=${t}&w=1080`).then((im) => !dead && setImg(im)).catch(() => undefined);
    return () => {
      dead = true;
    };
  }, [open, t, clip.id]);

  useEffect(() => {
    if (!canvas.current) return;
    document.fonts.ready.then(() => canvas.current && draw(canvas.current, img, d, view === "tall" ? 1080 : 1280, view === "tall" ? 1920 : 720));
  }, [img, d, view]);

  const render = (W: number, H: number) =>
    new Promise<Blob>((res) => {
      const c = document.createElement("canvas");
      draw(c, img, d, W, H);
      c.toBlob((b) => res(b!), "image/jpeg", 0.92);
    });

  const save = async () => {
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append("tall", await render(1080, 1920), "cover.jpg");
      fd.append("wide", await render(1280, 720), "thumb.jpg");
      fd.append("text", d.text);
      fd.append("t", String(t));
      const r = await api<{ clip: Clip }>(`/api/clips/${clip.id}/cover`, { method: "POST", body: fd });
      if (inVideo !== !!clip.edits.cover_in_video) await api(`/api/clips/${clip.id}`, { method: "PATCH", json: { edits: { cover_in_video: inVideo } } });
      onSaved(r.clip);
      toast("Cover saved", "ok");
      onClose();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };
  const download = async (wide: boolean) => {
    const b = await render(wide ? 1280 : 1080, wide ? 720 : 1920);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(b);
    a.download = wide ? "youtube-thumbnail.jpg" : "cover.jpg";
    a.click();
  };
  const suggest = async () => {
    setAiBusy(true);
    try {
      setIdeas((await api<{ texts: string[] }>(`/api/clips/${clip.id}/cover-texts`, { method: "POST" })).texts);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setAiBusy(false);
    }
  };

  return (
    <Sheet open={open} onClose={onClose} title="Cover & thumbnail" wide
      footer={
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => download(view === "wide")}><DownloadSimple className="h-4 w-4" /> Download</Button>
          <Button className="flex-1" loading={busy} onClick={save}>Save cover</Button>
        </div>
      }>
      <div className="grid grid-cols-1 gap-5 md:grid-cols-[minmax(0,260px)_minmax(0,1fr)]">
        <div className="space-y-2">
          <Segmented value={view} onChange={setView} options={[{ value: "tall", label: "Reels 9:16" }, { value: "wide", label: "YouTube 16:9" }]} />
          <div className={clsx("mx-auto overflow-hidden rounded-2xl bg-black shadow-xl", view === "tall" ? "aspect-[9/16] w-full max-w-[260px]" : "aspect-video w-full")}>
            {img ? <canvas ref={canvas} className="h-full w-full" /> : <Skeleton className="h-full w-full rounded-none" />}
          </div>
        </div>
        <div className="space-y-4">
          <div>
            <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-3">Best frames {frames === null && "(finding…)"}</div>
            <div className="no-scrollbar flex gap-2 overflow-x-auto pb-1">
              {(frames ?? [0, 1, 2, 3]).map((f, i) =>
                frames ? (
                  <button key={f} onClick={() => setT(f)} className={clsx("relative aspect-[9/16] w-16 shrink-0 overflow-hidden rounded-xl border-2 transition", t === f ? "border-brand" : "border-transparent")}>
                    {thumbs[f] ? <img src={thumbs[f]} className="h-full w-full object-cover" alt="" /> : <Skeleton className="h-full w-full rounded-none" />}
                    {i === 0 && <Sparkle weight="fill" className="absolute right-1 top-1 h-3.5 w-3.5 text-amber-300" />}
                  </button>
                ) : <Skeleton key={i} className="aspect-[9/16] w-16 shrink-0" />,
              )}
            </div>
            <input type="range" min={0} max={clip.duration} step={0.1} value={t} onChange={(e) => setT(+e.target.value)} className="mt-2 w-full" aria-label="Pick frame" />
          </div>
          <div>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wide text-ink-3">Cover text</span>
              {ai && <Button size="xs" variant="ghost" loading={aiBusy} onClick={suggest}><MagicWand weight="fill" className="h-3.5 w-3.5 text-brand" /> AI ideas</Button>}
            </div>
            <input value={d.text} maxLength={40} onChange={(e) => setD({ ...d, text: e.target.value })} className="h-11 w-full rounded-xl border border-line bg-surface-2 px-3 text-sm font-bold uppercase outline-none focus:border-brand" />
            {ideas.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {ideas.map((x) => <Chip key={x} active={d.text === x} onClick={() => setD({ ...d, text: x })}>{x}</Chip>)}
              </div>
            )}
          </div>
          <div className="no-scrollbar flex gap-2 overflow-x-auto">
            {TEMPLATES.map((tp) => <Chip key={tp.id} active={d.tpl === tp.id} onClick={() => setD({ ...d, tpl: tp.id })}>{tp.name}</Chip>)}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {COLORS.map((c) => (
              <button key={c} aria-label={`Color ${c}`} onClick={() => setD({ ...d, color: c })} className={clsx("h-8 w-8 rounded-full border-2 transition", d.color === c ? "scale-110 border-brand" : "border-line")} style={{ background: c }} />
            ))}
            <span className="mx-1 h-6 w-px bg-line" />
            <Segmented value={d.pos} onChange={(v) => setD({ ...d, pos: v })} className="w-48" options={[{ value: "top", label: "Top" }, { value: "middle", label: "Mid" }, { value: "bottom", label: "Low" }]} />
          </div>
          <div className="no-scrollbar flex gap-1.5 overflow-x-auto">
            {STICKERS.map((s) => (
              <button key={s || "none"} onClick={() => setD({ ...d, sticker: s })} className={clsx("flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border text-xl", d.sticker === s ? "border-brand bg-brand/10" : "border-line bg-surface-2")}>
                {s || <span className="text-xs text-ink-3">None</span>}
              </button>
            ))}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-xs text-ink-3">Zoom<input type="range" min={1} max={1.8} step={0.05} value={d.zoom} onChange={(e) => setD({ ...d, zoom: +e.target.value })} className="w-full" /></label>
            <Switch checked={d.darken} onChange={(v) => setD({ ...d, darken: v })} label="Darken edges" />
          </div>
          <Switch checked={inVideo} onChange={setInVideo} label="Use as first frame of the video" hint="Instagram/TikTok show it as the cover" />
        </div>
      </div>
    </Sheet>
  );
}
