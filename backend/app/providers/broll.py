"""AI B-roll: the LLM decides where a cutaway helps and what to search for; a stock provider
supplies the footage. Pexels is free (with attribution); add others behind the same interface."""
import hashlib
import json
import re
from pathlib import Path

import httpx

from ..config import get_settings
from ..engine import media
from .ai import LANG_NAMES, llm_json
from .base import ProviderFailed, ProviderUnavailable, Word


class Pexels:
    name = "pexels"
    API = "https://api.pexels.com/videos/search"

    def available(self) -> bool:
        return bool(get_settings().pexels_api_key)

    def search(self, query: str, portrait: bool = True, n: int = 4) -> list[dict]:
        if not self.available():
            raise ProviderUnavailable("no PEXELS_API_KEY")
        r = httpx.get(self.API, timeout=20, headers={"Authorization": get_settings().pexels_api_key},
                      params={"query": query, "per_page": n, "orientation": "portrait" if portrait else "landscape",
                              "size": "medium"})
        if r.status_code != 200:
            raise ProviderFailed(f"Pexels {r.status_code}: {r.text[:200]}")
        out = []
        for v in r.json().get("videos", []):
            files = [f for f in v.get("video_files", []) if f.get("file_type") == "video/mp4" and f.get("link")]
            if not files:
                continue
            # smallest file that is still >= 720 on the short side (fast download, sharp enough)
            files.sort(key=lambda f: (min(f.get("width") or 0, f.get("height") or 0) < 720,
                                      (f.get("width") or 0) * (f.get("height") or 0)))
            out.append({"id": f"pexels:{v['id']}", "url": files[0]["link"], "thumb": v.get("image", ""),
                        "dur": float(v.get("duration") or 0), "provider": "pexels",
                        "credit": f"Video by {(v.get('user') or {}).get('name', 'Pexels')} on Pexels"})
        return out

    def download(self, item: dict, dest: Path) -> Path:
        with httpx.stream("GET", item["url"], timeout=120, follow_redirects=True) as r:
            if r.status_code != 200:
                raise ProviderFailed(f"download {r.status_code}")
            with open(dest, "wb") as f:
                for chunk in r.iter_bytes():
                    f.write(chunk)
        return dest


class MockBroll:
    """Offline provider for dev/tests: coloured motion clips generated with ffmpeg."""
    name = "mock"
    COLORS = ["0x2563eb", "0xdb2777", "0x059669", "0xf59e0b", "0x7c3aed"]

    def available(self) -> bool:
        return True

    def search(self, query: str, portrait: bool = True, n: int = 4) -> list[dict]:
        h = int(hashlib.md5(query.encode()).hexdigest(), 16)
        return [{"id": f"mock:{query}:{i}", "url": f"mock://{self.COLORS[(h + i) % len(self.COLORS)]}",
                 "thumb": "", "dur": 6.0, "provider": "mock", "credit": "Demo footage"} for i in range(min(n, 3))]

    def download(self, item: dict, dest: Path) -> Path:
        color = item["url"].removeprefix("mock://")
        media.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", f"color=c={color}:s=720x1280:r=30:d=6",
                   "-f", "lavfi", "-i", "testsrc2=s=360x360:r=30:d=6", "-filter_complex",
                   "[0:v][1:v]overlay=x='(W-w)/2+sin(t*2)*150':y=(H-h)/2", "-t", "6", "-pix_fmt", "yuv420p",
                   "-c:v", "libx264", "-preset", "ultrafast", str(dest)])
        return dest


PLAN = """You are a short-form video editor adding B-roll cutaways (stock footage) over a talking-head clip.
Choose 2-4 moments where a visual makes the words hit harder (a concrete object, place, action or metaphor).
Never during the first 3 seconds (the hook) or the last 2 seconds. Each cutaway lasts 2-3.5 seconds.
query: 2-4 ENGLISH words for a stock video search (concrete and visual, e.g. "counting cash", "city traffic night").
Return ONLY JSON: {"broll":[{"t": seconds_from_clip_start, "dur": 2.5, "query": "...", "why": "..."}]}"""


def plan_broll(words_rel: list[Word], duration: float, lang: str, keywords: list[str] | None = None) -> list[dict]:
    """Where to put cutaways and what to search. LLM when available, keyword fallback otherwise."""
    lines, cur, t0 = [], [], None
    for s, e, w in words_rel:
        t0 = s if t0 is None else t0
        cur.append(w)
        if re.search(r"[.!?।]$", w) or e - t0 > 6:
            lines.append(f"[{t0:.1f}s] {' '.join(cur)}")
            cur, t0 = [], None
    if cur:
        lines.append(f"[{t0:.1f}s] {' '.join(cur)}")
    items: list[dict] = []
    try:
        res = llm_json(PLAN, f"Language: {LANG_NAMES.get(lang, lang)}\nClip length: {duration:.0f}s\n"
                             f"Transcript:\n" + "\n".join(lines)[:6000], 0.4)
        items = res.get("broll", [])
    except (ProviderUnavailable, ProviderFailed):
        kws = [k for k in (keywords or []) if len(k) > 2][:3] or _content_words(words_rel, duration)
        for i, k in enumerate(kws):
            hit = next((w for w in words_rel if w[2].lower().strip(".,!?") == k.lower() and w[0] > 3), None)
            items.append({"t": hit[0] if hit else 3.5 + i * max((duration - 6) / max(len(kws), 1), 3),
                          "dur": 2.5, "query": k, "why": "Keyword"})
    out = []
    for it in items:
        try:
            t, d = float(it["t"]), min(max(float(it.get("dur", 2.5)), 1.5), 4.0)
        except (KeyError, TypeError, ValueError):
            continue
        q = str(it.get("query", "")).strip()[:60]
        if not q or t < 3 or t + d > duration - 1.5:
            continue
        if any(abs(t - o["t"]) < 4 for o in out):
            continue
        out.append({"t": round(t, 2), "dur": round(d, 2), "query": q, "why": str(it.get("why", ""))[:120]})
    return sorted(out, key=lambda x: x["t"])[:4]


_STOP = set("""about after again because before being between could doesn't don't every going having maybe might
never other people really should something their there these thing things think those through today twenty where which
while would years youre you're yourself actually basically literally matlab""".split())


def _content_words(words_rel: list[Word], duration: float, n: int = 3) -> list[str]:
    """No LLM: the longest, most repeated content words in the body of the clip make decent stock queries."""
    counts: dict[str, int] = {}
    for s, _, w in words_rel:
        k = re.sub(r"[^\w]", "", w.lower())
        if len(k) >= 5 and k not in _STOP and 3 < s < duration - 2:
            counts[k] = counts.get(k, 0) + 1
    return [k for k, _ in sorted(counts.items(), key=lambda kv: (-kv[1], -len(kv[0])))[:n]]


def cache_path(item: dict) -> Path:
    from ..storage import work_dir

    key = hashlib.sha1(json.dumps([item.get("id"), item.get("url")]).encode()).hexdigest()[:20]
    return work_dir("broll") / f"{key}.mp4"
