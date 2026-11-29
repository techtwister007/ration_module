import { AlertTriangle, Clapperboard, Trash2, Upload, Youtube } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { fmtDuration, timeAgo } from "../lib/format";
import type { Project } from "../lib/types";
import { Progress } from "./ui";

export function ProjectCard({ p, onDelete }: { p: Project; onDelete?: (p: Project) => void }) {
  const busy = p.status === "queued" || p.status === "processing";
  return (
    <div className="group anim-rise relative overflow-hidden rounded-2xl border border-line bg-surface transition hover:border-ink-3">
      <Link to={`/projects/${p.id}`} className="block">
        <div className="relative aspect-video bg-surface-2">
          {p.thumbnail_url ? <Thumb src={p.thumbnail_url} /> : <div className="skeleton h-full w-full" />}
          <div className="absolute left-2 top-2 flex items-center gap-1 rounded-md bg-black/70 px-1.5 py-0.5 text-[11px] font-semibold">
            {p.source_type === "youtube" ? <Youtube className="h-3.5 w-3.5 text-red-400" /> : <Upload className="h-3.5 w-3.5" />}
            {fmtDuration(p.duration_s)}
          </div>
          {busy && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/65 px-6 text-center">
              <div className="text-sm font-semibold">{p.stage}</div>
              <Progress value={p.progress} className="max-w-[180px]" />
            </div>
          )}
          {p.status === "failed" && (
            <div className="absolute inset-0 flex items-center justify-center gap-2 bg-black/70 text-sm font-semibold text-red-300">
              <AlertTriangle className="h-4 w-4" /> Failed
            </div>
          )}
        </div>
        <div className="p-3">
          <div className="line-clamp-2 text-sm font-semibold leading-snug">{p.title}</div>
          <div className="mt-1.5 flex items-center gap-2 text-xs text-ink-3">
            {p.status === "ready" && (
              <span className="inline-flex items-center gap-1 text-violet-300">
                <Clapperboard className="h-3.5 w-3.5" /> {p.clip_count} clips
              </span>
            )}
            <span>{timeAgo(p.created_at)}</span>
          </div>
        </div>
      </Link>
      {onDelete && (
        <button
          onClick={() => onDelete(p)}
          className="absolute right-2 top-2 rounded-lg bg-black/60 p-1.5 text-ink-2 opacity-100 transition hover:text-red-300 lg:opacity-0 lg:group-hover:opacity-100"
          aria-label="Delete project"
        >
          <Trash2 className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}

export function ProjectGridSkeleton({ n = 3 }: { n?: number }) {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {Array.from({ length: n }).map((_, i) => (
        <div key={i} className="overflow-hidden rounded-2xl border border-line">
          <div className="skeleton aspect-video" />
          <div className="space-y-2 p-3">
            <div className="skeleton h-4 w-3/4 rounded" />
            <div className="skeleton h-3 w-1/3 rounded" />
          </div>
        </div>
      ))}
    </div>
  );
}

function Thumb({ src }: { src: string }) {
  const [bad, setBad] = useState(false);
  if (bad) return <div className="flex h-full w-full items-center justify-center bg-surface-2"><Clapperboard className="h-8 w-8 text-ink-3" /></div>;
  return <img src={src} alt="" loading="lazy" className="h-full w-full object-cover" onError={() => setBad(true)} />;
}
