import { ArrowsClockwise, Copy, DownloadSimple, ShareNetwork, Sparkle } from "@phosphor-icons/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, ApiError } from "../lib/api";
import { slug } from "../lib/format";
import { openUpgrade } from "../lib/hooks";
import type { Clip } from "../lib/types";
import { BrandIcon, platformName } from "./BrandIcon";
import { Button, Confetti, Progress, Sheet, useToast } from "./ui";
import { copyText } from "../lib/clipboard";

export function downloadUrl(c: { video_url: string; title: string }): string {
  if (!c.video_url) return "";
  return `${c.video_url}&download=1&name=${encodeURIComponent(slug(c.title) + ".mp4")}`;
}

export function postText(c: { caption_text: string; title: string; hashtags: string[] }): string {
  return [c.caption_text || c.title, (c.hashtags ?? []).join(" ")].filter(Boolean).join("\n\n");
}

export function useExportClip(projectId?: string) {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: (id: string) => api<{ clip: Clip }>(`/api/clips/${id}/export`, { method: "POST" }),
    onSuccess: (r) => {
      if (projectId) qc.invalidateQueries({ queryKey: ["project", projectId] });
      qc.invalidateQueries({ queryKey: ["clip", r.clip.id] });
    },
    onError: (e) => (e instanceof ApiError && e.status === 402 ? openUpgrade(e.message) : toast((e as Error).message, "error")),
  });
}

const SHARE_TO = ["instagram", "youtube", "tiktok", "whatsapp", "facebook", "linkedin", "x", "threads"];

/** Share sheet with platform icons → native share (file) where supported, else download + copy caption. */
export function ShareButton({ clip, compact, size = "sm" }: { clip: Pick<Clip, "video_url" | "title" | "caption_text" | "hashtags">; compact?: boolean; size?: "sm" | "md" }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const share = async (platform: string) => {
    const text = postText(clip);
    try {
      await copyText(text);
    } catch {
      /* ignore */
    }
    setBusy(platform);
    try {
      const blob = await fetch(clip.video_url).then((r) => r.blob());
      const file = new File([blob], `${slug(clip.title)}.mp4`, { type: "video/mp4" });
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: clip.title, text });
        setOpen(false);
        return;
      }
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = file.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      toast(`Downloaded. Caption copied — open ${platformName(platform)} and paste!`, "ok");
      setOpen(false);
    } catch (e) {
      if ((e as Error).name !== "AbortError") toast("Couldn't share. Try Download instead.", "error");
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      <Button size={size} onClick={() => setOpen(true)} className={compact ? "flex-1" : ""}>
        <ShareNetwork weight="bold" className="h-4 w-4" /> Share
      </Button>
      <Sheet open={open} onClose={() => setOpen(false)} title="Share clip">
        <p className="mb-4 text-sm text-ink-2">Pick an app. We'll hand over the video and copy your caption + hashtags.</p>
        <div className="stagger grid grid-cols-4 gap-3">
          {SHARE_TO.map((p) => (
            <button key={p} onClick={() => share(p)} disabled={!!busy} className="flex flex-col items-center gap-1.5 rounded-2xl p-2 transition hover:bg-surface-2 active:scale-95">
              <span className={busy === p ? "animate-pulse" : ""}>
                <BrandIcon id={p} size={48} />
              </span>
              <span className="text-[11px] text-ink-2">{platformName(p)}</span>
            </button>
          ))}
        </div>
        <div className="mt-4 flex gap-2">
          <a href={downloadUrl(clip)} className="flex-1">
            <Button variant="secondary" className="w-full"><DownloadSimple className="h-4 w-4" /> Download MP4</Button>
          </a>
          <CopyCaption clip={clip} />
        </div>
      </Sheet>
    </>
  );
}

export function CopyCaption({ clip }: { clip: Pick<Clip, "caption_text" | "title" | "hashtags"> }) {
  const toast = useToast();
  return (
    <Button variant="secondary" onClick={() => copyText(postText(clip)).then(() => toast("Caption + hashtags copied", "ok"))}>
      <Copy className="h-4 w-4" /> Copy caption
    </Button>
  );
}

export function ExportBlock({ clip, projectId, full }: { clip: Clip; projectId?: string; full?: boolean }) {
  const exp = useExportClip(projectId);
  const [party, setParty] = useState(false);
  const st = clip.export_status;
  if (st === "queued" || st === "rendering") {
    return (
      <div className="w-full space-y-1.5">
        <div className="flex justify-between text-xs text-ink-2">
          <span>{clip.export_stage || (st === "queued" ? "Waiting in queue" : "Rendering")}</span>
          <span className="tabular">{Math.round(clip.export_progress)}%</span>
        </div>
        <Progress value={clip.export_progress} live />
      </div>
    );
  }
  if (st === "done") {
    return (
      <div className="flex w-full gap-2">
        <ShareButton clip={clip} compact />
        <a href={downloadUrl(clip)} className="flex-1">
          <Button size="sm" variant="secondary" className="w-full">
            <DownloadSimple className="h-4 w-4" /> {full ? "Download MP4" : "Save"}
          </Button>
        </a>
      </div>
    );
  }
  return (
    <div className="w-full space-y-1.5">
      <Confetti show={party} />
      {st === "failed" && <div className="text-xs text-red-500">{clip.export_error || "Export failed"}</div>}
      <Button
        size="sm"
        className="w-full"
        data-export-btn
        loading={exp.isPending}
        onClick={() =>
          exp.mutate(clip.id, {
            onSuccess: () => {
              try {
                if (!localStorage.getItem("ck_first_export")) {
                  localStorage.setItem("ck_first_export", "1");
                  setParty(true);
                  setTimeout(() => setParty(false), 1600);
                }
              } catch {
                /* ignore */
              }
            },
          })
        }
      >
        {st === "outdated" || st === "failed" ? <ArrowsClockwise className="h-4 w-4" /> : <Sparkle weight="fill" className="h-4 w-4" />}
        {st === "outdated" ? "Re-export with changes" : st === "failed" ? "Try again" : "Export clip"}
      </Button>
    </div>
  );
}
