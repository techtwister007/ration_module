import { CheckCircle, Link as LinkIcon, PlugsConnected, Trash, Warning } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { BrandIcon, platformName } from "./BrandIcon";
import { Badge, Button, Card, Input, useToast } from "./ui";

export interface ConnectionT { id: string; platform: string; account_name: string; avatar: string; client_id: string | null; status: string; error: string; via: string }
interface Publisher { id: string; label: string; configured: boolean; needs: string; note: string; platforms: string[] }
interface ConnPayload { connections: ConnectionT[]; publishers: Publisher[]; postiz: { url: string }; demo: boolean; redirect_base: string }

export function useConnections() {
  return useQuery({ queryKey: ["connections"], queryFn: () => api<ConnPayload>("/api/connections"), staleTime: 30_000 });
}

/** Which connected account a post on `platform` would go out from (mirrors the server rule). */
export function connectionFor(list: ConnectionT[] | undefined, platform: string, clientId: string | null | undefined) {
  const rows = (list ?? []).filter((c) => c.platform === platform && c.status !== "error");
  return clientId ? rows.find((c) => c.client_id === clientId) : rows.find((c) => !c.client_id);
}

export function ConnectionsCard() {
  const q = useConnections();
  const qc = useQueryClient();
  const toast = useToast();
  const { clientId } = useAuth();
  const [params, setParams] = useSearchParams();
  const [key, setKey] = useState("");
  const [url, setUrl] = useState("");
  useEffect(() => {
    const ok = params.get("connected");
    const err = params.get("error");
    if (ok) toast(`Connected ${ok === "meta" ? "Instagram & Facebook" : platformName(ok)} ✅`, "ok");
    if (err) toast(`Couldn't connect: ${err}`, "error");
    if (ok || err) {
      params.delete("connected");
      params.delete("error");
      setParams(params, { replace: true });
      qc.invalidateQueries({ queryKey: ["connections"] });
    }
  }, [params, setParams, toast, qc]);
  const start = useMutation({
    mutationFn: (pub: string) => api<{ url: string }>(`/api/connections/${pub}/start`, { method: "POST", json: { client_id: clientId || null } }),
    onSuccess: (r) => { location.href = r.url; },
    onError: (e) => toast((e as Error).message, "error"),
  });
  const demo = useMutation({
    mutationFn: (platform: string) => api("/api/connections/demo", { method: "POST", json: { platform, client_id: clientId || null } }),
    onSuccess: () => { toast("Demo account connected", "ok"); qc.invalidateQueries({ queryKey: ["connections"] }); },
  });
  const postiz = useMutation({
    mutationFn: () => api<{ connections: ConnectionT[] }>("/api/connections/postiz", { method: "POST", json: { api_key: key, url: url || null, client_id: clientId || null } }),
    onSuccess: (r) => { toast(`Postiz: ${r.connections.length} channels connected`, "ok"); setKey(""); qc.invalidateQueries({ queryKey: ["connections"] }); },
    onError: (e) => toast((e as Error).message, "error"),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/api/connections/${id}`, { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["connections"] }),
  });
  const d = q.data;
  const mine = (d?.connections ?? []).filter((c) => (clientId ? c.client_id === clientId : !c.client_id));
  return (
    <Card className="space-y-4 p-5" id="connections">
      <div>
        <div className="flex items-center gap-2 text-sm font-semibold"><PlugsConnected weight="duotone" className="h-5 w-5 text-brand" /> Connected accounts {clientId && <Badge tone="brand">this client</Badge>}</div>
        <p className="mt-1 text-sm text-ink-2">Scheduled clips post automatically to connected accounts. Everything else gets a reminder with a one-tap post kit.</p>
      </div>
      {mine.length > 0 && (
        <div className="space-y-2" data-testid="connection-list">
          {mine.map((c) => (
            <div key={c.id} className="flex items-center gap-3 rounded-2xl bg-surface-2 p-2.5">
              <BrandIcon id={c.platform} size={32} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-semibold">{c.account_name}</div>
                <div className="flex items-center gap-1 text-xs text-ink-3">
                  {c.status === "ok" ? <CheckCircle weight="fill" className="h-3.5 w-3.5 text-emerald-500" /> : <Warning weight="fill" className="h-3.5 w-3.5 text-amber-500" />}
                  {platformName(c.platform)}{c.via === "postiz" ? " · via Postiz" : c.via === "mock" ? " · demo" : ""}{c.status !== "ok" ? ` · ${c.error || c.status}` : ""}
                </div>
              </div>
              <Button size="sm" variant="ghost" aria-label="Disconnect" onClick={() => remove.mutate(c.id)}><Trash className="h-4 w-4" /></Button>
            </div>
          ))}
        </div>
      )}
      <div className="grid gap-2 sm:grid-cols-2">
        {(d?.publishers ?? []).map((p) => (
          <div key={p.id} className="depth rounded-2xl p-3">
            <div className="flex items-center gap-2">
              <div className="flex -space-x-1.5">{p.platforms.map((pl) => <BrandIcon key={pl} id={pl} size={26} />)}</div>
              <span className="flex-1 text-sm font-semibold">{p.label}</span>
              <Button size="xs" variant={p.configured ? "primary" : "secondary"} disabled={!p.configured} loading={start.isPending && start.variables === p.id}
                onClick={() => start.mutate(p.id)}><LinkIcon className="h-3.5 w-3.5" /> Connect</Button>
            </div>
            <p className="mt-1.5 text-[11px] text-ink-3">{p.configured ? p.note : `Server setup needed: ${p.needs}.`}</p>
          </div>
        ))}
      </div>
      <details className="rounded-2xl border border-line p-3 text-sm">
        <summary className="cursor-pointer font-semibold">Use Postiz instead (one key, every platform)</summary>
        <p className="mt-2 text-xs text-ink-3">Connect your accounts once in Postiz (self-hosted or cloud), create an API key there and paste it here.</p>
        <div className="mt-2 flex flex-col gap-2 sm:flex-row">
          <Input value={key} onChange={(e) => setKey(e.target.value)} placeholder="Postiz API key" aria-label="Postiz API key" />
          <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder={d?.postiz.url ?? "API URL"} aria-label="Postiz URL" />
          <Button variant="secondary" disabled={key.length < 8} loading={postiz.isPending} onClick={() => postiz.mutate()}>Connect</Button>
        </div>
      </details>
      {d?.demo && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-ink-3">
          Demo mode — try auto-posting without platform apps:
          {["instagram", "youtube", "tiktok", "linkedin"].map((pl) => (
            <button key={pl} onClick={() => demo.mutate(pl)} className="inline-flex items-center gap-1 rounded-full bg-surface-2 px-2 py-0.5 font-semibold text-ink-2 hover:bg-surface-3">
              <BrandIcon id={pl} size={16} /> {platformName(pl)}
            </button>
          ))}
        </div>
      )}
    </Card>
  );
}
