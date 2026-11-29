import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Copy, Download, RefreshCw, Share2, Sparkles } from "lucide-react";
import { useState } from "react";
import { api, ApiError } from "../lib/api";
import { slug } from "../lib/format";
import { openUpgrade } from "../lib/hooks";
import type { Clip } from "../lib/types";
import { Button, Progress, useToast } from "./ui";

export function downloadUrl(c: Clip): string {
  if (!c.video_url) return "";
  return `${c.video_url}&download=1&name=${encodeURIComponent(slug(c.title) + ".mp4")}`;
}

export function postText(c: Clip): string {
  const tags = (c.hashtags ?? []).join(" ");
  return [c.caption_text || c.title, tags].filter(Boolean).join("\n\n");
}

export function useExportClip(projectId?: string) {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: (id: string) => api<{ clip: Clip }>(`/api/clips/${id}/export`, { method: "POST" }),
    onSuccess: (r) => {
      qc.setQueryData(["clip", r.clip.id], (old: { clip: Clip } | undefined) => (old ? { ...old, clip: r.clip } : old));
      if (projectId) qc.invalidateQueries({ queryKey: ["project", projectId] });
      qc.invalidateQueries({ queryKey: ["clip", r.clip.id] });
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 402) openUpgrade(e.message);
      else toast((e as Error).message, "error");
    },
  });
}

export function ShareButton({ clip, compact }: { clip: Clip; compact?: boolean }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const share = async () => {
    const text = postText(clip);
    try {
      await navigator.clipboard?.writeText(text);
    } catch {
      /* ignore */
    }
    setBusy(true);
    try {
      const blob = await fetch(clip.video_url).then((r) => r.blob());
      const file = new File([blob], `${slug(clip.title)}.mp4`, { type: "video/mp4" });
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: clip.title, text });
        return;
      }
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = file.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      toast("Downloaded. Caption copied — paste it when you post!", "ok");
    } catch (e) {
      if ((e as Error).name !== "AbortError") toast("Couldn't share. Try Download instead.", "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button size="sm" onClick={share} loading={busy} className={compact ? "flex-1" : ""}>
      {!busy && <Share2 className="h-4 w-4" />} Share
    </Button>
  );
}

export function CopyCaption({ clip }: { clip: Clip }) {
  const toast = useToast();
  return (
    <Button
      size="sm"
      variant="ghost"
      onClick={() => {
        navigator.clipboard?.writeText(postText(clip)).then(() => toast("Caption + hashtags copied", "ok"));
      }}
    >
      <Copy className="h-4 w-4" /> Copy caption
    </Button>
  );
}

/** Export / progress / download+share block used on clip cards and in the editor. */
export function ExportBlock({ clip, projectId, full }: { clip: Clip; projectId?: string; full?: boolean }) {
  const exp = useExportClip(projectId);
  const st = clip.export_status;
  if (st === "queued" || st === "rendering") {
    return (
      <div className="w-full space-y-1.5">
        <div className="flex justify-between text-xs text-ink-2">
          <span>{clip.export_stage || (st === "queued" ? "Waiting in queue" : "Rendering")}</span>
          <span>{Math.round(clip.export_progress)}%</span>
        </div>
        <Progress value={clip.export_progress} />
      </div>
    );
  }
  if (st === "done") {
    return (
      <div className="flex w-full gap-2">
        <ShareButton clip={clip} compact />
        <a href={downloadUrl(clip)} className="flex-1">
          <Button size="sm" variant="secondary" className="w-full">
            <Download className="h-4 w-4" /> {full ? "Download MP4" : "Download"}
          </Button>
        </a>
      </div>
    );
  }
  return (
    <div className="w-full space-y-1.5">
      {st === "failed" && <div className="text-xs text-red-300">{clip.export_error || "Export failed"}</div>}
      <Button size="sm" className="w-full" loading={exp.isPending} onClick={() => exp.mutate(clip.id)}>
        {st === "outdated" || st === "failed" ? <RefreshCw className="h-4 w-4" /> : <Sparkles className="h-4 w-4" />}
        {st === "outdated" ? "Re-export with changes" : st === "failed" ? "Try again" : "Export clip"}
      </Button>
    </div>
  );
}
