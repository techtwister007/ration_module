import { ArrowsClockwise, Brain, ChartLineUp, Eye, Target } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useState } from "react";
import { Link } from "react-router-dom";
import { AiTags } from "../components/AiScore";
import { BrandIcon, PLATFORMS, platformName } from "../components/BrandIcon";
import { Button, Empty, PageHeader, Select, Skeleton, useToast } from "../components/ui";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useCountUp } from "../lib/hooks";
import type { Clip, ClipStats } from "../lib/types";

interface Perf {
  rows: { clip: Clip; stats: ClipStats }[];
  summary: { posted: number; measured: number; total_views: number; avg_views: number; score_correlation: number | null; by_tag: Record<string, number> };
}

const compact = (n: number) => Intl.NumberFormat("en-IN", { notation: "compact", maximumFractionDigits: 1 }).format(n);

function Stat({ label, value, icon: Icon, hint }: { label: string; value: number | string; icon: typeof Eye; hint?: string }) {
  const n = useCountUp(typeof value === "number" ? value : 0);
  return (
    <div className="depth tilt rounded-3xl p-4">
      <div className="flex items-center gap-2 text-xs font-semibold text-ink-3"><Icon className="h-4 w-4 text-brand" weight="duotone" />{label}</div>
      <div className="tabular mt-1 text-2xl font-extrabold">{typeof value === "number" ? compact(n) : value}</div>
      {hint && <div className="mt-0.5 text-[11px] text-ink-3">{hint}</div>}
    </div>
  );
}

function accuracy(c: number | null): [string, string] {
  if (c === null) return ["Learning…", "Add views for 4+ posted clips"];
  if (c >= 0.5) return ["Strong", `Higher score → more views (r=${c})`];
  if (c >= 0.2) return ["Moderate", `Score roughly predicts views (r=${c})`];
  return ["Weak", `Your audience differs — your feedback retrains the picks (r=${c})`];
}

export default function Results() {
  const { clientId } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ["performance", clientId], queryFn: () => api<Perf>(`/api/performance${clientId ? `?client_id=${clientId}` : ""}`) });
  const refresh = useMutation({
    mutationFn: () => api<{ updated: number }>("/api/performance/refresh", { method: "POST" }),
    onSuccess: (r) => { toast(r.updated ? `Updated ${r.updated} YouTube clips` : "No YouTube links to refresh", "ok"); qc.invalidateQueries({ queryKey: ["performance"] }); },
    onError: (e) => toast((e as Error).message, "error"),
  });
  const s = q.data?.summary;
  const [accLabel, accHint] = accuracy(s?.score_correlation ?? null);
  const maxTag = Math.max(1, ...Object.values(s?.by_tag ?? {}));
  return (
    <div>
      <PageHeader title="Results" subtitle="How your posted clips performed — and how well the AI score predicts it."
        actions={<Button variant="secondary" loading={refresh.isPending} onClick={() => refresh.mutate()}><ArrowsClockwise className="h-4 w-4" /> Refresh YouTube stats</Button>} />
      {q.isLoading ? <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-24" />)}</div> : (
        <div className="space-y-6">
          <div className="stagger grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Posted clips" value={s?.posted ?? 0} icon={ChartLineUp} />
            <Stat label="Total views" value={s?.total_views ?? 0} icon={Eye} hint={`${s?.measured ?? 0} with results`} />
            <Stat label="Avg views / clip" value={s?.avg_views ?? 0} icon={Target} />
            <Stat label="Score accuracy" value={accLabel} icon={Brain} hint={accHint} />
          </div>
          <div className="depth flex items-start gap-3 rounded-3xl p-4 text-sm text-ink-2">
            <Brain className="mt-0.5 h-5 w-5 shrink-0 text-brand" weight="duotone" />
            <p><b className="text-ink">The AI learns from you.</b> Clips you 👍, approve, post or that get views become examples for the next video; clips you 👎 or send back teach it what to avoid. Add views below (YouTube links fill in automatically).</p>
          </div>
          {Object.keys(s?.by_tag ?? {}).length > 0 && (
            <div className="depth rounded-3xl p-4">
              <h3 className="mb-3 text-xs font-semibold uppercase tracking-wide text-ink-3">Average views by AI tag</h3>
              <div className="space-y-2">
                {Object.entries(s!.by_tag).map(([k, v]) => (
                  <div key={k} className="flex items-center gap-3 text-sm">
                    <span className="w-32 shrink-0 truncate">{k}</span>
                    <div className="h-2 flex-1 overflow-hidden rounded-full bg-surface-3"><div className="grad-brand h-full rounded-full" style={{ width: `${(v / maxTag) * 100}%` }} /></div>
                    <span className="tabular w-14 text-right font-semibold">{compact(v)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
          {q.data?.rows.length ? (
            <div className="stagger space-y-2">
              {q.data.rows.map((r) => <ResultRow key={r.clip.id} clip={r.clip} stats={r.stats} />)}
            </div>
          ) : (
            <Empty icon={<ChartLineUp className="h-10 w-10" weight="duotone" />} title="No posted clips yet"
              text="Mark clips as posted from the calendar's post kit or the editor, then add their views here." action={<Link to="/calendar"><Button>Open calendar</Button></Link>} />
          )}
        </div>
      )}
    </div>
  );
}

function ResultRow({ clip, stats }: { clip: Clip; stats: ClipStats }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [views, setViews] = useState(stats.views?.toString() ?? "");
  const [url, setUrl] = useState(stats.url ?? "");
  const [platform, setPlatform] = useState(stats.platform ?? "instagram");
  const save = useMutation({
    mutationFn: () => api(`/api/clips/${clip.id}/stats`, { method: "POST", json: {
      url: url || undefined, platform, ...(views !== "" && (stats.source === "manual" || !url.includes("youtu")) ? { views: +views } : {}) } }),
    onSuccess: () => { toast("Saved", "ok"); qc.invalidateQueries({ queryKey: ["performance"] }); },
    onError: (e) => toast((e as Error).message, "error"),
  });
  const changed = views !== (stats.views?.toString() ?? "") || url !== (stats.url ?? "") || platform !== (stats.platform ?? "instagram");
  return (
    <div className="depth flex flex-col gap-3 rounded-2xl p-3 md:flex-row md:items-center">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <div className="aspect-[9/16] w-11 shrink-0 overflow-hidden rounded-lg bg-black">{clip.thumb_url && <img src={clip.thumb_url} alt="" className="h-full w-full object-cover" />}</div>
        <div className="min-w-0">
          <Link to={`/clips/${clip.id}`} className="line-clamp-1 text-sm font-semibold">{clip.title}</Link>
          <div className="flex items-center gap-2 text-xs text-ink-3">
            <span className={clsx("tabular font-bold", clip.score >= 80 ? "text-emerald-500" : clip.score >= 65 ? "text-brand" : "text-ink-2")}>AI {(clip.score / 10).toFixed(1)}</span>
            <AiTags clip={clip} />
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <BrandIcon id={platform} size={28} />
        <Select value={platform} onChange={(e) => setPlatform(e.target.value)} className="w-32" aria-label="Platform">
          {PLATFORMS.map((p) => <option key={p} value={p}>{platformName(p)}</option>)}
        </Select>
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="Post link (optional)" aria-label="Post link"
          className="h-10 w-48 rounded-xl border border-line bg-surface-2 px-3 text-sm outline-none focus:border-brand" />
        <input value={views} onChange={(e) => setViews(e.target.value.replace(/\D/g, ""))} placeholder="Views" inputMode="numeric" aria-label="Views"
          className="tabular h-10 w-24 rounded-xl border border-line bg-surface-2 px-3 text-sm outline-none focus:border-brand" />
        <Button size="sm" className="h-10" disabled={!changed} loading={save.isPending} onClick={() => save.mutate()}>Save</Button>
      </div>
    </div>
  );
}
