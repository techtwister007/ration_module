import {
  CaretDown, ClipboardText, Clock, LinkSimple, ListPlus, MagicWand, SlidersHorizontal, UploadSimple, X, YoutubeLogo,
} from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { TemplateSample } from "../components/CaptionOverlay";
import { ProjectCard, ProjectGridSkeleton } from "../components/ProjectCard";
import { Button, Chip, Empty, Field, Progress, Segmented, Select, Switch, Textarea, useToast } from "../components/ui";
import { api, ApiError, getWorkspace } from "../lib/api";
import { isTeam, useAuth } from "../lib/auth";
import { extractYouTubeUrl, fmtDuration, fmtTime } from "../lib/format";
import { openUpgrade, useClients, useKits, useMediaQuery, useTemplates } from "../lib/hooks";
import { t } from "../lib/i18n";
import type { Project, Usage, YtPreview } from "../lib/types";
import { uploadFile } from "../lib/upload";

const Dashboard = lazy(() => import("../components/Dashboard").then((m) => ({ default: m.Dashboard })));

const LENGTHS = [
  { v: "auto", l: "Auto" }, { v: "short", l: "<30s" }, { v: "medium", l: "30–60s" }, { v: "long", l: "60–90s" }, { v: "xl", l: "90s–3m" },
];
const GENRES = ["auto", "podcast", "interview", "education", "motivation", "comedy", "vlog", "news", "gaming"];
export const LANGS: [string, string][] = [
  ["auto", "Auto-detect"], ["en", "English"], ["hi", "Hindi / Hinglish"], ["ta", "Tamil"], ["te", "Telugu"], ["bn", "Bengali"],
  ["mr", "Marathi"], ["gu", "Gujarati"], ["kn", "Kannada"], ["ml", "Malayalam"], ["pa", "Punjabi"], ["ur", "Urdu"],
  ["es", "Spanish"], ["pt", "Portuguese"], ["ar", "Arabic"], ["id", "Indonesian"],
];

interface Opts {
  clip_length: string; genre: string; prompt: string; language: string; template?: string; aspect?: string;
  remove_fillers: boolean; from?: number; to?: number;
}

export function useProjects() {
  const { clientId, workspace } = useAuth();
  return useQuery({
    queryKey: ["projects", workspace?.id, clientId],
    queryFn: () => api<{ projects: Project[] }>(`/api/projects?ws=${getWorkspace()}${clientId ? `&client_id=${clientId}` : ""}`).then((r) => r.projects),
  });
}

export default function Home() {
  const { user, usage, setUsage, workspace, clientId } = useAuth();
  const loc = useLocation();
  const nav = useNavigate();
  const toast = useToast();
  const qc = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<"link" | "bulk">("link");
  const [url, setUrl] = useState<string>((loc.state as { url?: string } | null)?.url ?? "");
  const [bulk, setBulk] = useState("");
  const [preview, setPreview] = useState<YtPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const [showOpts, setShowOpts] = useState(false);
  const pref = (user?.prefs ?? {}) as Partial<Opts>;
  const [opts, setOpts] = useState<Opts>({
    clip_length: "auto", genre: "auto", prompt: "", language: pref.language ?? "auto",
    template: pref.template, aspect: pref.aspect, remove_fillers: !!pref.remove_fillers,
  });
  const { data: templates } = useTemplates();
  const { data: clients } = useClients();
  const { data: kits } = useKits();
  const [client, setClient] = useState<string>(clientId ?? "");
  const [kit, setKit] = useState<string>("");
  const projects = useProjects();
  const team = isTeam(workspace);
  const mdUp = useMediaQuery("(min-width: 768px)");

  useEffect(() => setClient(clientId ?? ""), [clientId]);
  useEffect(() => {
    if ((loc.state as { focus?: number } | null)?.focus) inputRef.current?.focus();
  }, [loc.state]);

  useEffect(() => {
    setPreview(null);
    const u = url.trim();
    if (!/youtu\.?be/.test(u)) return;
    setPreviewLoading(true);
    const tm = setTimeout(() => {
      api<YtPreview>(`/api/youtube/preview?url=${encodeURIComponent(u)}`)
        .then((p) => {
          setPreview(p);
          if (p.duration_s) setOpts((o) => ({ ...o, from: 0, to: Math.min(p.duration_s, (p.max_minutes ?? 30) * 60) }));
        })
        .catch(() => setPreview(null))
        .finally(() => setPreviewLoading(false));
    }, 350);
    return () => clearTimeout(tm);
  }, [url]);

  const extra = { client_id: client || null, brand_kit_id: kit || null };
  const create = useMutation({
    mutationFn: async () => {
      const options = Object.fromEntries(Object.entries(opts).filter(([, v]) => v !== undefined));
      if (mode === "bulk") {
        const urls = bulk.split(/\s+/).filter((x) => /youtu/.test(x));
        return api<{ projects: Project[]; usage: Usage }>("/api/projects/bulk", { method: "POST", json: { urls, options, ...extra } });
      }
      if (file) {
        setUploadPct(0);
        const id = await uploadFile(file, setUploadPct);
        return api<{ project: Project; usage: Usage }>("/api/projects/upload", { method: "POST", json: { upload_id: id, filename: file.name, options, ...extra } });
      }
      return api<{ project: Project; usage: Usage }>("/api/projects/link", { method: "POST", json: { url, options, ...extra } });
    },
    onSuccess: (r) => {
      setUsage(r.usage);
      qc.invalidateQueries({ queryKey: ["projects"] });
      api("/api/auth/me", { method: "PATCH", json: { prefs: { template: opts.template, aspect: opts.aspect, language: opts.language, remove_fillers: opts.remove_fillers } } }).catch(() => undefined);
      if ("projects" in r) {
        toast(`${r.projects.length} videos queued — we'll notify you as each is ready`, "ok");
        setBulk("");
        nav("/projects", { viewTransition: true });
      } else nav(`/projects/${r.project.id}`, { viewTransition: true });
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
    if (!f.type.startsWith("video/") && !/\.(mp4|mov|webm|mkv|m4v)$/i.test(f.name)) return toast("Please choose a video file", "error");
    setFile(f);
    setUrl("");
  };
  const paste = async () => {
    try {
      const txt = await navigator.clipboard.readText();
      const found = extractYouTubeUrl(txt) ?? txt.trim();
      setUrl(found);
    } catch {
      inputRef.current?.focus();
      toast("Long-press the box and choose Paste", "info");
    }
  };

  const bulkCount = bulk.split(/\s+/).filter((x) => /youtu/.test(x)).length;
  const ready = mode === "bulk" ? bulkCount > 0 : !!file || (/youtu\.?be/.test(url) && !previewLoading);
  const maxMin = usage?.plan.max_minutes ?? 30;
  const tooLong = preview && preview.duration_s > maxMin * 60;
  const list = projects.data ?? [];
  const clientMap = Object.fromEntries((clients ?? []).map((c) => [c.id, c]));

  return (
    <div className="space-y-10">
      {team ? (
        <section className="anim-rise flex flex-wrap items-end justify-between gap-3 pt-1">
          <div>
            <div className="text-sm text-ink-3">{new Date().toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}</div>
            <h1 className="text-2xl font-extrabold tracking-tight sm:text-3xl">
              {(() => { const h = new Date().getHours(); return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening"; })()}, {user?.name?.split(" ")[0]} ✨
            </h1>
            <p className="text-sm text-ink-2">{workspace?.name}{clientId && clients ? ` · ${clients.find((c) => c.id === clientId)?.name ?? ""}` : " · all clients"}</p>
          </div>
        </section>
      ) : (
      <section className="anim-rise pt-1 text-center lg:pt-4">
        <h1 className="text-[30px] font-extrabold leading-[1.1] tracking-tight sm:text-4xl lg:text-[52px]">
          {t("Turn long videos into")} <span className="text-grad">{t("viral shorts")}</span>
        </h1>
        <p className="mx-auto mt-3 max-w-xl text-sm text-ink-2 sm:text-base">
          AI finds the best moments, removes fillers, reframes to vertical and adds captions — in one click.
        </p>
      </section>
      )}

      <section
        className={clsx("depth ring-grad anim-rise rounded-[28px] p-3 sm:p-4", team ? "max-w-none" : "mx-auto max-w-3xl")}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          pickFile(e.dataTransfer.files?.[0]);
        }}
      >
        {usage?.plan.bulk && !file && (
          <div className="mb-3 flex justify-center">
            <Segmented value={mode} onChange={setMode} className="w-56" options={[{ value: "link", label: "One video" }, { value: "bulk", label: "Bulk (20)" }]} />
          </div>
        )}
        {mode === "bulk" ? (
          <Textarea rows={5} value={bulk} onChange={(e) => setBulk(e.target.value)} placeholder="Paste up to 20 YouTube links — one per line" />
        ) : file ? (
          <div className="anim-pop flex items-center gap-3 rounded-2xl bg-surface-2 p-3">
            <div className="grad-brand flex h-12 w-12 items-center justify-center rounded-xl text-white"><UploadSimple weight="bold" className="h-5 w-5" /></div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-semibold">{file.name}</div>
              <div className="text-xs text-ink-3">{(file.size / 1e6).toFixed(1)} MB {uploadPct !== null && `· uploading ${Math.round(uploadPct * 100)}%`}</div>
              {uploadPct !== null && <Progress value={uploadPct * 100} live className="mt-2" />}
            </div>
            {uploadPct === null && <button onClick={() => setFile(null)} className="rounded-full p-2 text-ink-2 hover:bg-surface-3" aria-label="Remove file"><X className="h-4 w-4" /></button>}
          </div>
        ) : (
          <div className="flex flex-col gap-2 sm:flex-row">
            <label className="flex h-14 flex-1 items-center gap-2 rounded-2xl border border-line bg-surface-2 px-4 transition focus-within:border-brand focus-within:ring-4 focus-within:ring-brand/15">
              <LinkSimple className="h-5 w-5 shrink-0 text-ink-3" />
              <input
                ref={inputRef}
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder={t("Drop a YouTube link")}
                inputMode="url"
                className="h-full w-full bg-transparent text-[15px] outline-none placeholder:text-ink-3"
              />
              {url ? (
                <button onClick={() => setUrl("")} aria-label="Clear" className="text-ink-3"><X className="h-4 w-4" /></button>
              ) : (
                <button onClick={paste} className="btn-soft flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold text-ink-2">
                  <ClipboardText className="h-4 w-4" /> {t("Paste")}
                </button>
              )}
            </label>
            <Button variant="secondary" className="h-14 rounded-2xl" onClick={() => fileRef.current?.click()}>
              <UploadSimple className="h-5 w-5" /> {t("Upload")}
            </Button>
            <input ref={fileRef} type="file" accept="video/*" className="hidden" onChange={(e) => pickFile(e.target.files?.[0])} />
          </div>
        )}

        {mode === "link" && (previewLoading || preview) && !file && (
          <div className="anim-rise mt-3 flex gap-3 rounded-2xl bg-surface-2 p-2.5">
            {preview ? (
              <>
                <img src={preview.thumbnail_url} alt="" className="aspect-video w-32 shrink-0 rounded-xl object-cover sm:w-40" />
                <div className="min-w-0 py-0.5">
                  <div className="line-clamp-2 text-sm font-semibold">{preview.title || "YouTube video"}</div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-3">
                    {preview.channel && <span className="inline-flex items-center gap-1"><YoutubeLogo weight="fill" className="h-3.5 w-3.5 text-red-500" />{preview.channel}</span>}
                    {preview.duration_s > 0 && <span className="inline-flex items-center gap-1"><Clock className="h-3.5 w-3.5" />{fmtDuration(preview.duration_s)}</span>}
                  </div>
                  {tooLong && (
                    <div className="mt-1.5 text-xs text-amber-600 dark:text-amber-300">
                      Your plan processes {maxMin} min per video — adjust the timeframe below. <button className="underline" onClick={() => openUpgrade()}>Upgrade</button>
                    </div>
                  )}
                  {preview.error && <div className="mt-1.5 text-xs text-amber-600 dark:text-amber-300">{preview.error}</div>}
                </div>
              </>
            ) : (
              <>
                <div className="skeleton aspect-video w-32 rounded-xl sm:w-40" />
                <div className="flex-1 space-y-2 py-1"><div className="skeleton h-4 w-4/5 rounded" /><div className="skeleton h-3 w-1/3 rounded" /></div>
              </>
            )}
          </div>
        )}

        {team && (clients?.length || kits?.length) ? (
          <div className="mt-3 grid grid-cols-2 gap-2">
            <Select value={client} onChange={(e) => setClient(e.target.value)} aria-label="Client">
              <option value="">No client</option>
              {(clients ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
            <Select value={kit} onChange={(e) => setKit(e.target.value)} aria-label="Brand kit">
              <option value="">{client ? "Client's brand kit" : "No brand kit"}</option>
              {(kits ?? []).map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}
            </Select>
          </div>
        ) : !team && kits?.length ? (
          <div className="mt-3">
            <Select value={kit} onChange={(e) => setKit(e.target.value)} aria-label="Brand kit">
              <option value="">No brand kit</option>
              {kits.map((k) => <option key={k.id} value={k.id}>Brand: {k.name}</option>)}
            </Select>
          </div>
        ) : null}

        <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
          <button type="button" onClick={() => setShowOpts((s) => !s)} className="flex h-11 items-center justify-center gap-2 rounded-xl px-3 text-sm font-medium text-ink-2 hover:bg-surface-2 sm:justify-start">
            <SlidersHorizontal className="h-4 w-4" /> {t("Customize")}
            <CaretDown className={clsx("h-4 w-4 transition", showOpts && "rotate-180")} />
          </button>
          <Button size="lg" className="sheen h-14 flex-1 rounded-2xl sm:ml-auto sm:max-w-xs" disabled={!ready} loading={create.isPending} onClick={() => create.mutate()}>
            {mode === "bulk" ? <ListPlus weight="bold" className="h-5 w-5" /> : <MagicWand weight="fill" className="h-5 w-5" />}
            {mode === "bulk" ? `Clip ${bulkCount || ""} videos` : t("Get clips in 1 click")}
          </Button>
        </div>

        {showOpts && (
          <div className="anim-rise mt-3 space-y-5 border-t border-line px-1 pt-4">
            <Field label="Clip length">
              <div className="no-scrollbar -mx-1 flex gap-2 overflow-x-auto px-1">
                {LENGTHS.map((x) => <Chip key={x.v} active={opts.clip_length === x.v} onClick={() => setOpts({ ...opts, clip_length: x.v })}>{x.l}</Chip>)}
              </div>
            </Field>
            <Field label="Find specific moments (optional)">
              <input value={opts.prompt} onChange={(e) => setOpts({ ...opts, prompt: e.target.value })} maxLength={300}
                placeholder='e.g. "investing mistakes" or "funniest parts"'
                className="h-11 w-full rounded-xl border border-line bg-surface-2 px-3.5 text-sm outline-none placeholder:text-ink-3 focus:border-brand" />
            </Field>
            <div className="grid gap-5 sm:grid-cols-2">
              <Field label="Genre">
                <Select value={opts.genre} onChange={(e) => setOpts({ ...opts, genre: e.target.value })} className="capitalize">
                  {GENRES.map((g) => <option key={g} value={g}>{g === "auto" ? "Auto" : g}</option>)}
                </Select>
              </Field>
              <Field label="Spoken language">
                <Select value={opts.language} onChange={(e) => setOpts({ ...opts, language: e.target.value })}>
                  {LANGS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </Select>
              </Field>
            </div>
            <div className="depth rounded-2xl p-3.5">
              <Switch checked={opts.remove_fillers} onChange={(v) => setOpts({ ...opts, remove_fillers: v })} label="Remove filler words" hint='Cuts "um", "uh", "matlab"… automatically' />
            </div>
            {preview && preview.duration_s > 0 && mode === "link" && (
              <Field label={`Processing timeframe · ${fmtTime(opts.from ?? 0)} – ${fmtTime(opts.to ?? preview.duration_s)}`}>
                <div className="grid grid-cols-2 gap-3">
                  <input type="range" min={0} max={preview.duration_s} step={10} value={opts.from ?? 0} aria-label="Start"
                    onChange={(e) => setOpts({ ...opts, from: Math.min(+e.target.value, (opts.to ?? preview.duration_s) - 60) })} />
                  <input type="range" min={0} max={preview.duration_s} step={10} value={opts.to ?? preview.duration_s} aria-label="End"
                    onChange={(e) => setOpts({ ...opts, to: Math.max(+e.target.value, (opts.from ?? 0) + 60) })} />
                </div>
              </Field>
            )}
            <Field label="Caption style">
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                {(templates ?? []).map((tp) => <TemplateSample key={tp.id} template={tp} selected={(opts.template ?? "karaoke") === tp.id} onClick={() => setOpts({ ...opts, template: tp.id })} />)}
              </div>
            </Field>
            <Field label="Aspect ratio">
              <Segmented value={opts.aspect ?? "9:16"} onChange={(v) => setOpts({ ...opts, aspect: v })}
                options={[{ value: "9:16", label: "9:16 Reels" }, { value: "1:1", label: "1:1" }, { value: "4:5", label: "4:5 Feed" }, { value: "16:9", label: "16:9" }]} />
            </Field>
          </div>
        )}
      </section>

      {(team || (mdUp && list.length > 0)) && (
        <section>
          <h2 className="mb-4 text-lg font-bold">{team ? "Today" : "Overview"}</h2>
          <Suspense fallback={<div className="skeleton h-40 rounded-2xl" />}><Dashboard /></Suspense>
        </section>
      )}

      <section>
        <div className="mb-4 flex items-end justify-between">
          <h2 className="text-lg font-bold">{t("Recent projects")}</h2>
          {list.length > 6 && <Link to="/projects" className="text-sm font-semibold text-brand" viewTransition>View all</Link>}
        </div>
        {projects.isLoading ? (
          <ProjectGridSkeleton />
        ) : list.length ? (
          <div className="stagger grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
            {list.slice(0, mdUp ? 8 : 6).map((p) => (
              <ProjectCard key={p.id} p={p} clientName={p.client_id ? clientMap[p.client_id]?.name : undefined} clientColor={p.client_id ? clientMap[p.client_id]?.color : undefined}
                onDelete={(x) => confirm(`Delete "${x.title}" and its clips?`) && del.mutate(x)} />
            ))}
          </div>
        ) : (
          <Empty icon={<MagicWand weight="duotone" className="h-8 w-8" />} title="Your clips will show up here"
            text="Paste a YouTube link above (podcasts, interviews and talking-head videos work best) or upload a video from your phone." />
        )}
      </section>
    </div>
  );
}
