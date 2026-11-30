import clsx from "clsx";
import {
  siFacebook,
  siInstagram,
  siSnapchat,
  siThreads,
  siTiktok,
  siWhatsapp,
  siX,
  siYoutube,
  siYoutubeshorts,
} from "simple-icons";

/** Platform logos: the brands' own glyphs (Simple Icons, CC0) on their official brand colors.
 *  Follow each brand's guidelines: don't recolor, stretch or alter these marks. */
const BRANDS: Record<string, { name: string; path?: string; bg: string; fg?: string }> = {
  instagram: { name: "Instagram", path: siInstagram.path, bg: "radial-gradient(circle at 30% 107%, #fdf497 0%, #fdf497 5%, #fd5949 45%, #d6249f 60%, #285AEB 90%)" },
  youtube: { name: "YouTube", path: siYoutube.path, bg: "#FF0000" },
  shorts: { name: "YouTube Shorts", path: siYoutubeshorts.path, bg: "#FF0000" },
  tiktok: { name: "TikTok", path: siTiktok.path, bg: "#010101" },
  facebook: { name: "Facebook", path: siFacebook.path, bg: "#0866FF" },
  linkedin: { name: "LinkedIn", bg: "#0A66C2" },
  x: { name: "X", path: siX.path, bg: "#000000" },
  whatsapp: { name: "WhatsApp", path: siWhatsapp.path, bg: "#25D366" },
  threads: { name: "Threads", path: siThreads.path, bg: "#000000" },
  snapchat: { name: "Snapchat", path: siSnapchat.path, bg: "#FFFC00", fg: "#000" },
};

export const PLATFORMS = ["instagram", "youtube", "tiktok", "facebook", "linkedin", "x", "whatsapp", "threads", "snapchat"] as const;

export function platformName(id: string): string {
  return BRANDS[id]?.name ?? id;
}

export function BrandIcon({ id, size = 28, className, rounded = "rounded-[28%]" }: { id: string; size?: number; className?: string; rounded?: string }) {
  const b = BRANDS[id] ?? BRANDS.youtube;
  const glyph = size * 0.58;
  return (
    <span
      className={clsx("inline-flex shrink-0 items-center justify-center shadow-[inset_0_1px_0_rgba(255,255,255,.25),0_4px_10px_-4px_rgba(0,0,0,.4)]", rounded, className)}
      style={{ width: size, height: size, background: b.bg }}
      title={b.name}
      aria-label={b.name}
    >
      {b.path ? (
        <svg viewBox="0 0 24 24" width={glyph} height={glyph} fill={b.fg ?? "#fff"} aria-hidden>
          <path d={b.path} />
        </svg>
      ) : (
        <span style={{ color: "#fff", fontWeight: 800, fontSize: size * 0.5, fontFamily: "Arial, Helvetica, sans-serif", letterSpacing: "-0.04em", lineHeight: 1 }}>
          in
        </span>
      )}
    </span>
  );
}
