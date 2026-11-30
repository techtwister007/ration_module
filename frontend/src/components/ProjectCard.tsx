import { FilmSlate, Trash, UploadSimple, WarningCircle, YoutubeLogo } from "@phosphor-icons/react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { fmtDuration, timeAgo } from "../lib/format";
import type { Project } from "../lib/types";
import { Progress, Skeleton } from "./ui";

export function Thumb({ src, className }: { src: string; className?: string }) {
  const [bad, setBad] = useState(false);
  const [loaded, setLoaded] = useState(false);
  if (!src || bad)
    return (
      <div className={`flex items-center justify-center bg-gradient-to-br from-brand/20 to-brand-2/20 ${className ?? "h-full w-full"}`}>
        <FilmSlate className="h-8 w-8 text-brand/60" weight="duotone" />
      </div>
    );
  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      onLoad={() => setLoaded(true)}
      onError={() => setBad(true)}
      className={`${className ?? "h-full w-full object-cover"} transition-opacity duration-500 ${loaded ? "opacity-100" : "opacity-0"}`}
    />
  );
}

export function ProjectCard({ p, onDelete, clientName, clientColor }: { p: Project; onDelete?: (p: Project) => void; clientName?: string; clientColor?: string }) {
  const busy = p.status === "queued" || p.status === "processing";
  return (
    <div className="group tilt depth relative overflow-hidden rounded-3xl">
      <Link to={`/projects/${p.id}`} className="block" viewTransition>
        <div className="relative aspect-video overflow-hidden bg-surface-2">
          <Thumb src={p.thumbnail_url} className="h-full w-full object-cover transition duration-700 group-hover:scale-105" />
          <div className="absolute inset-0 bg-gradient-to-t from-black/50 via-transparent to-transparent" />
          <div className="absolute left-2.5 top-2.5 flex items-center gap-1 rounded-lg bg-black/60 px-2 py-0.5 text-[11px] font-semibold text-white">
            {p.source_type === "youtube" ? <YoutubeLogo weight="fill" className="h-3.5 w-3.5 text-red-500" /> : <UploadSimple className="h-3.5 w-3.5" />}
            {fmtDuration(p.duration_s)}
          </div>
          {clientName && (
            <div className="absolute bottom-2.5 left-2.5 flex items-center gap-1.5 rounded-lg bg-black/60 px-2 py-0.5 text-[11px] font-semibold text-white">
              <span className="h-2 w-2 rounded-full" style={{ background: clientColor }} /> {clientName}
            </div>
          )}
          {busy && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/60 px-6 text-center text-white">
              <div className="text-sm font-semibold">{p.stage}</div>
              <Progress value={p.progress} className="max-w-[180px] bg-white/20" live />
            </div>
          )}
          {p.status === "failed" && (
            <div className="absolute inset-0 flex items-center justify-center gap-2 bg-black/65 text-sm font-semibold text-red-300">
              <WarningCircle className="h-4 w-4" /> Failed
            </div>
          )}
        </div>
        <div className="p-3.5">
          <div className="line-clamp-2 text-sm font-semibold leading-snug">{p.title}</div>
          <div className="mt-1.5 flex items-center gap-2 text-xs text-ink-3">
            {p.status === "ready" && (
              <span className="inline-flex items-center gap-1 font-medium text-brand">
                <FilmSlate weight="fill" className="h-3.5 w-3.5" /> {p.clip_count} clips
              </span>
            )}
            <span>{timeAgo(p.created_at)}</span>
          </div>
        </div>
      </Link>
      {onDelete && (
        <button
          onClick={() => onDelete(p)}
          className="absolute right-2.5 top-2.5 rounded-lg bg-black/55 p-1.5 text-white/80 transition hover:text-red-300 lg:opacity-0 lg:group-hover:opacity-100"
          aria-label="Delete project"
        >
          <Trash className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}

export function ProjectGridSkeleton({ n = 3 }: { n?: number }) {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {Array.from({ length: n }).map((_, i) => (
        <div key={i} className="depth overflow-hidden rounded-3xl">
          <Skeleton className="aspect-video rounded-none" />
          <div className="space-y-2 p-3.5">
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-3 w-1/3" />
          </div>
        </div>
      ))}
    </div>
  );
}
