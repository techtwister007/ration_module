import { Buildings, Check, User, VideoCamera } from "@phosphor-icons/react";
import clsx from "clsx";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { setLang } from "../lib/i18n";
import { BrandIcon, platformName } from "./BrandIcon";
import { Button, Input, Sheet } from "./ui";

const PLATS = ["instagram", "youtube", "tiktok", "linkedin", "facebook", "x"];
const LANGS: [string, string][] = [["en", "English"], ["hi", "Hindi / Hinglish"], ["ta", "Tamil"], ["te", "Telugu"], ["bn", "Bengali"], ["mr", "Marathi"], ["auto", "Other / mixed"]];

/** 3-step welcome: who you are → where you post → language. Agencies get a team workspace. */
export function Onboarding({ open, onDone }: { open: boolean; onDone: () => void }) {
  const { refresh, switchWorkspace, user } = useAuth();
  const nav = useNavigate();
  const [step, setStep] = useState(0);
  const [kind, setKind] = useState<"creator" | "agency">("creator");
  const [agency, setAgency] = useState("");
  const [plats, setPlats] = useState<string[]>(["instagram", "youtube"]);
  const [lang, setL] = useState("auto");
  const [uiHindi, setUiHindi] = useState(false);
  const [busy, setBusy] = useState(false);
  const finish = async () => {
    setBusy(true);
    try {
      await api("/api/auth/me", { method: "PATCH", json: { prefs: { onboarded: true, role: kind, platforms: plats, language: lang } } });
      if (uiHindi) setLang("hi");
      if (kind === "agency" && agency.trim()) {
        const r = await api<{ workspace: { id: string } }>("/api/workspaces", { method: "POST", json: { name: agency.trim() } });
        await switchWorkspace(r.workspace.id);
        onDone();
        nav("/clients?welcome=1");
        return;
      }
      await refresh();
      onDone();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet open={open} onClose={onDone} title={<span>Welcome{user?.name ? `, ${user.name.split(" ")[0]}` : ""} 👋</span>}>
      <div className="mb-5 flex gap-1.5">
        {[0, 1, 2].map((i) => <span key={i} className={clsx("h-1.5 flex-1 rounded-full transition", i <= step ? "grad-brand" : "bg-surface-3")} />)}
      </div>
      {step === 0 && (
        <div className="anim-rise space-y-3">
          <p className="text-sm text-ink-2">How will you use ClipKaro?</p>
          {([
            ["creator", User, "I'm a creator", "Clip my own podcasts, videos and streams"],
            ["agency", Buildings, "Agency / team", "Manage clients, brand kits, approvals"],
          ] as const).map(([k, Icon, t, d]) => (
            <button key={k} onClick={() => setKind(k)} className={clsx("depth flex w-full items-center gap-3 rounded-2xl p-4 text-left transition", kind === k && "ring-grad")}>
              <span className={clsx("flex h-11 w-11 items-center justify-center rounded-xl", kind === k ? "grad-brand text-white" : "bg-surface-2 text-brand")}><Icon weight="duotone" className="h-6 w-6" /></span>
              <span className="flex-1"><span className="block font-semibold">{t}</span><span className="text-xs text-ink-3">{d}</span></span>
              {kind === k && <Check weight="bold" className="h-5 w-5 text-brand" />}
            </button>
          ))}
          {kind === "agency" && <Input className="anim-rise" placeholder="Agency name (e.g. Spark Media)" value={agency} onChange={(e) => setAgency(e.target.value)} />}
          <Button className="w-full" onClick={() => setStep(1)}>Continue</Button>
        </div>
      )}
      {step === 1 && (
        <div className="anim-rise space-y-4">
          <p className="text-sm text-ink-2">Where do you post? We'll tune captions and the calendar for these.</p>
          <div className="grid grid-cols-3 gap-2">
            {PLATS.map((p) => {
              const on = plats.includes(p);
              return (
                <button key={p} onClick={() => setPlats(on ? plats.filter((x) => x !== p) : [...plats, p])}
                  className={clsx("depth flex flex-col items-center gap-2 rounded-2xl p-3 text-xs transition active:scale-95", on ? "ring-grad" : "opacity-70")}>
                  <BrandIcon id={p} size={36} />
                  {platformName(p)}
                </button>
              );
            })}
          </div>
          <div className="flex gap-2"><Button variant="secondary" onClick={() => setStep(0)}>Back</Button><Button className="flex-1" onClick={() => setStep(2)}>Continue</Button></div>
        </div>
      )}
      {step === 2 && (
        <div className="anim-rise space-y-4">
          <p className="text-sm text-ink-2">What language are most of your videos in?</p>
          <div className="flex flex-wrap gap-2">
            {LANGS.map(([v, l]) => (
              <button key={v} onClick={() => setL(v)} className={clsx("h-9 rounded-full border px-3.5 text-sm transition", lang === v ? "border-brand bg-brand/12 font-semibold" : "border-line bg-surface-2 text-ink-2")}>{l}</button>
            ))}
          </div>
          <label className="flex items-center gap-2 text-sm text-ink-2"><input type="checkbox" checked={uiHindi} onChange={(e) => setUiHindi(e.target.checked)} className="h-4 w-4 accent-violet-500" /> Show the app in Hindi where available</label>
          <div className="rounded-2xl bg-brand/8 p-3 text-sm text-ink-2"><VideoCamera weight="duotone" className="mr-1.5 inline h-4 w-4 text-brand" /> Tip: podcasts, interviews and talking-head videos give the best clips.</div>
          <div className="flex gap-2"><Button variant="secondary" onClick={() => setStep(1)}>Back</Button><Button className="flex-1" loading={busy} onClick={finish}>Let's make clips</Button></div>
        </div>
      )}
    </Sheet>
  );
}
