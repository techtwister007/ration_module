import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { ChevronDown, Clock, Link2, SlidersHorizontal, Upload, Wand2, X, Youtube } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { TemplateSample } from "../components/CaptionOverlay";
import { ProjectCard, ProjectGridSkeleton } from "../components/ProjectCard";
import { Button, Chip, Empty, Progress, Segmented, useToast } from "../components/ui";
import { api, ApiError } from "../lib/api";
import { useAuth } from "../lib/auth";
import { fmtDuration, fmtTime } from "../lib/format";
import { openUpgrade, useTemplates } from "../lib/hooks";
import type { Project, Usage, YtPreview } from "../lib/types";
import { uploadFile } from "../lib/upload";

const LENGTHS = [
  { v: "auto", l: "Auto (15s–90s)" },
  { v: "short", l: "<30s" },
  { v: "medium", l: "30s–60s" },
  { v: "long", l: "60s–90s" },
  { v: "xl", l: "90s–3m" },
];
const GENRES = ["auto", "podcast", "interview", "education", "motivation", "comedy", "vlog", "news", "gaming"];
const LANGS: [string, string][] = [
  ["auto", "Auto-detect"], ["en", "English"], ["hi", "Hindi / Hinglish"], ["ta", "Tamil"], ["te", "Telugu"],
  ["bn", "Bengali"], ["mr", "Marathi"], ["gu", "Gujarati"], ["kn", "Kannada"], ["ml", "Malayalam"],
  ["pa", "Punjabi"], ["ur", "Urdu"], ["es", "Spanish"], ["pt", "Portuguese"], ["ar", "Arabic"], ["id", "Indonesian"],
];

interface Opts {
  clip_length: string;
  genre: string;
  prompt: string;
  language: string;
  template: string;
  aspect: string;
  from?: number;
  to?: number;
}

export default function Home() {
  const { user, usage, setUsage } = useAuth();
  const loc = useLocation();
  const nav = useNavigate();
  const toast = useToast();
  const qc = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [url, setUrl] = useState<string>((loc.state as { url?: string } | null)?.url ?? "");
  const [preview, setPreview] = useState<YtPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const [showOpts, setShowOpts] = useState(false);
  const pref = (user?.prefs ?? {}) as Partial<Opts>;
  const [opts, setOpts] = useState<Opts>({
    clip_length: "auto",
    genre: "auto",
    prompt: "",
    language: pref.language ?? "auto",
    template: pref.template ?? "karaoke",
    aspect: pref.aspect ?? "9:16",
  });
  const { data: templates } = useTemplates();
  const projects = useQuery({
    queryKey: ["projects"],
    queryFn: () => api<{ projects: Project[] }>("/api/projects").then((r) => r.projects),
    refetchInterval: (q) => (q.state.data?.some((p) => p.status === "queued" || p.status === "processing") ? 2500 : false),
  });

  useEffect(() => {
    const f = (loc.state as { focus?: number } | null)?.focus;
    if (f) inputRef.current?.focus();
  }, [loc.state]);

  // fetch a preview (title, duration, thumbnail) as soon as a link is pasted
  useEffect(() => {
    setPreview(null);
    const u = url.trim();
    if (!/youtu\.?be/.test(u)) return;
    setPreviewLoading(true);
    const t = setTimeout(() => {
      api<YtPreview>(`/api/youtube/preview?url=${encodeURIComponent(u)}`)
        .then((p) => {
          setPreview(p);
          if (p.duration_s) setOpts((o) => ({ ...o, from: 0, to: Math.min(p.duration_s, (p.max_minutes ?? 30) * 60) }));
        })
        .catch(() => setPreview(null))
        .finally(() => setPreviewLoading(false));
    }, 350);
    return () => clearTimeout(t);
  }, [url]);

  const create = useMutation({
    mutationFn: async () => {
      const options = { ...opts };
      if (file) {
        setUploadPct(0);
        const id = await uploadFile(file, setUploadPct);
        return api<{ project: Project; usage: Usage }>("/api/projects/upload", {
          method: "POST",
          json: { upload_id: id, filename: file.name, options },
        });
      }
      return api<{ project: Project; usage: Usage }>("/api/projects/link", { method: "POST", json: { url, options } });
    },
    onSuccess: (r) => {
      setUsage(r.usage);
      qc.invalidateQueries({ queryKey: ["projects"] });
      api("/api/auth/me", { method: "PATCH", json: { prefs: { template: opts.template, aspect: opts.aspect, language: opts.language } } }).catch(() => undefined);
      nav(`/projects/${r.project.id}`);
    },
    onError: (e) => {
      setUploadPct(null);
      if (e instanceof ApiError && e.status === 402) openUpgrade(e.message);
      else toast((e as Error).message, "error");
    },
  });

  const del = useMutation({
    mutationFn: (p: Project) => api(`/api/projects/${p.id}`, { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["projects"] }),
  });

  const pickFile = (f: File | undefined) => {
    if (!f) return;
    if (!f.type.startsWith("video/") && !/\.(mp4|mov|webm|mkv|m4v)$/i.test(f.name)) {
      toast("Please choose a video file", "error");
      return;
    }
    setFile(f);
    setUrl("");
  };

  const ready = !!file || (/youtu\.?be/.test(url) && !previewLoading);
  const maxMin = usage?.plan.max_minutes ?? 30;
  const tooLong = preview && preview.duration_s > maxMin * 60;
  const list = projects.data ?? [];

  return (
    <div className="space-y-10">
      <section className="pt-2 text-center lg:pt-6">
        <h1 className="text-[28px] font-extrabold leading-tight tracking-tight sm:text-4xl lg:text-5xl">
          Turn long videos into <span className="text-grad">viral shorts</span>
        </h1>
        <p className="mx-auto mt-2 max-w-xl text-sm text-ink-2 sm:text-base">
          AI picks the best moments, reframes to vertical and adds animated captions — in one click.
        </p>
      </section>

      <section
        className="mx-auto max-w-3xl rounded-3xl border border-line bg-surface p-3 shadow-2xl shadow-black/40 sm:p-4"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          pickFile(e.dataTransfer.files?.[0]);
        }}
      >
        {file ? (
          <div className="flex items-center gap-3 rounded-2xl bg-surface-2 p-3">
            <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-brand/20">
              <Upload className="h-5 w-5 text-violet-300" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-semibold">{file.name}</div>
              <div className="text-xs text-ink-3">{(file.size / 1e6).toFixed(1)} MB</div>
              {uploadPct !== null && <Progress value={uploadPct * 100} className="mt-2" />}
            </div>
            {uploadPct === null && (
              <button onClick={() => setFile(null)} className="rounded-full p-2 text-ink-2 hover:bg-line" aria-label="Remove file">
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-2 sm:flex-row">
            <label className="flex h-13 flex-1 items-center gap-2 rounded-2xl border border-line bg-surface-2 px-4 focus-within:border-brand">
              <Link2 className="h-5 w-5 shrink-0 text-ink-3" />
              <input
                ref={inputRef}
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="Drop a YouTube link"
                inputMode="url"
                className="h-full w-full bg-transparent text-[15px] outline-none placeholder:text-ink-3"
                onPaste={(e) => {
                  const t = e.clipboardData.getData("text");
                  if (t) {
                    e.preventDefault();
                    setUrl(t.trim());
                  }
                }}
              />
              {url && (
                <button onClick={() => setUrl("")} aria-label="Clear" className="text-ink-3">
                  <X className="h-4 w-4" />
                </button>
              )}
            </label>
            <Button variant="secondary" className="h-13 rounded-2xl" onClick={() => fileRef.current?.click()}>
              <Upload className="h-4 w-4" /> Upload
            </Button>
            <input ref={fileRef} type="file" accept="video/*" className="hidden" onChange={(e) => pickFile(e.target.files?.[0])} />
          </div>
        )}

        {(previewLoading || preview) && !file && (
          <div className="anim-rise mt-3 flex gap-3 rounded-2xl bg-surface-2 p-2.5">
            {preview ? (
              <>
                <img src={preview.thumbnail_url} alt="" className="aspect-video w-32 shrink-0 rounded-lg object-cover sm:w-40" />
                <div className="min-w-0 py-0.5">
                  <div className="line-clamp-2 text-sm font-semibold">{preview.title || "YouTube video"}</div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-3">
                    {preview.channel && <span className="inline-flex items-center gap-1"><Youtube className="h-3.5 w-3.5 text-red-400" />{preview.channel}</span>}
                    {preview.duration_s > 0 && <span className="inline-flex items-center gap-1"><Clock className="h-3.5 w-3.5" />{fmtDuration(preview.duration_s)}</span>}
                  </div>
                  {tooLong && (
                    <div className="mt-1.5 text-xs text-amber-300">
                      Your plan processes {maxMin} min per video — we'll use the timeframe below.{" "}
                      <button className="underline" onClick={() => openUpgrade()}>Upgrade</button>
                    </div>
                  )}
                  {preview.error && <div className="mt-1.5 text-xs text-amber-300">{preview.error}</div>}
                </div>
              </>
            ) : (
              <>
                <div className="skeleton aspect-video w-32 rounded-lg sm:w-40" />
                <div className="flex-1 space-y-2 py-1">
                  <div className="skeleton h-4 w-4/5 rounded" />
                  <div className="skeleton h-3 w-1/3 rounded" />
                </div>
              </>
            )}
          </div>
        )}

        <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
          <button
            type="button"
            onClick={() => setShowOpts((s) => !s)}
            className="flex h-11 items-center justify-center gap-2 rounded-xl px-3 text-sm font-medium text-ink-2 hover:bg-surface-2 sm:justify-start"
          >
            <SlidersHorizontal className="h-4 w-4" /> Customize
            <ChevronDown className={clsx("h-4 w-4 transition", showOpts && "rotate-180")} />
          </button>
          <Button size="lg" className="h-13 flex-1 rounded-2xl sm:ml-auto sm:max-w-xs" disabled={!ready} loading={create.isPending} onClick={() => create.mutate()}>
            <Wand2 className="h-5 w-5" /> Get clips in 1 click
          </Button>
        </div>

        {showOpts && (
          <div className="anim-rise mt-3 space-y-5 border-t border-line px-1 pt-4">
            <Field label="Clip length">
              <div className="no-scrollbar -mx-1 flex gap-2 overflow-x-auto px-1">
                {LENGTHS.map((x) => (
                  <Chip key={x.v} active={opts.clip_length === x.v} onClick={() => setOpts({ ...opts, clip_length: x.v })}>
                    {x.l}
                  </Chip>
                ))}
              </div>
            </Field>
            <Field label="Find specific moments (optional)">
              <input
                value={opts.prompt}
                onChange={(e) => setOpts({ ...opts, prompt: e.target.value })}
                maxLength={300}
                placeholder='e.g. "moments about investing mistakes" or "funniest parts"'
                className="h-11 w-full rounded-xl border border-line bg-surface-2 px-3.5 text-sm outline-none placeholder:text-ink-3 focus:border-brand"
              />
            </Field>
            <div className="grid gap-5 sm:grid-cols-2">
              <Field label="Genre">
                <select
                  value={opts.genre}
                  onChange={(e) => setOpts({ ...opts, genre: e.target.value })}
                  className="h-11 w-full rounded-xl border border-line bg-surface-2 px-3 text-sm capitalize outline-none"
                >
                  {GENRES.map((g) => (
                    <option key={g} value={g}>{g === "auto" ? "Auto" : g}</option>
                  ))}
                </select>
              </Field>
              <Field label="Spoken language">
                <select
                  value={opts.language}
                  onChange={(e) => setOpts({ ...opts, language: e.target.value })}
                  className="h-11 w-full rounded-xl border border-line bg-surface-2 px-3 text-sm outline-none"
                >
                  {LANGS.map(([v, l]) => (
                    <option key={v} value={v}>{l}</option>
                  ))}
                </select>
              </Field>
            </div>
            {preview && preview.duration_s > 0 && (
              <Field label={`Processing timeframe · ${fmtTime(opts.from ?? 0)} – ${fmtTime(opts.to ?? preview.duration_s)}`}>
                <div className="grid grid-cols-2 gap-3">
                  <input type="range" min={0} max={preview.duration_s} step={10} value={opts.from ?? 0}
                    onChange={(e) => setOpts({ ...opts, from: Math.min(+e.target.value, (opts.to ?? preview.duration_s) - 60) })} aria-label="Start" />
                  <input type="range" min={0} max={preview.duration_s} step={10} value={opts.to ?? preview.duration_s}
                    onChange={(e) => setOpts({ ...opts, to: Math.max(+e.target.value, (opts.from ?? 0) + 60) })} aria-label="End" />
                </div>
              </Field>
            )}
            <Field label="Caption style">
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                {(templates ?? []).map((t) => (
                  <TemplateSample key={t.id} template={t} selected={opts.template === t.id} onClick={() => setOpts({ ...opts, template: t.id })} />
                ))}
              </div>
            </Field>
            <Field label="Aspect ratio">
              <Segmented
                value={opts.aspect}
                onChange={(v) => setOpts({ ...opts, aspect: v })}
                options={[
                  { value: "9:16", label: "9:16 Shorts" },
                  { value: "1:1", label: "1:1 Square" },
                  { value: "4:5", label: "4:5 Feed" },
                  { value: "16:9", label: "16:9 Wide" },
                ]}
              />
            </Field>
          </div>
        )}
      </section>

      <section>
        <div className="mb-4 flex items-end justify-between">
          <h2 className="text-lg font-bold">Recent projects</h2>
          {list.length > 6 && <Link to="/projects" className="text-sm font-medium text-violet-300">View all</Link>}
        </div>
        {projects.isLoading ? (
          <ProjectGridSkeleton />
        ) : list.length ? (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {list.slice(0, 6).map((p) => (
              <ProjectCard key={p.id} p={p} onDelete={(x) => confirm(`Delete "${x.title}" and its clips?`) && del.mutate(x)} />
            ))}
          </div>
        ) : (
          <Empty
            icon={<Wand2 className="h-8 w-8" />}
            title="Your clips will show up here"
            text="Paste a YouTube link above (podcasts, interviews and talking-head videos work best) or upload a video from your phone."
          />
        )}
      </section>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-3">{label}</div>
      {children}
    </div>
  );
}
