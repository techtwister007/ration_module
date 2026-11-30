"""Clip picking v2: many candidates -> multi-signal scoring -> LLM judge -> diverse top N.

Signals (all optional, each one improves the result when present):
  audience  YouTube "Most replayed" heatmap (what real viewers rewatch). Free, from yt-dlp.
  energy    audio loudness over time (laughs, raised voices, applause, music drops).
  text      hook words, pace, questions, numbers (cheap heuristics).
  judge     an LLM rates every candidate on a rubric (hook, standalone, payoff, emotion,
            shareability) and tightens the start/end, with the workspace's liked/posted
            clips as examples of what this creator wants (learning loop).
Final score = weighted blend, then MMR picks a diverse set (no 5 clips about the same thing)."""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, field

import numpy as np

from .providers.ai import _HOOK_WORDS, LANG_NAMES, fmt_ts, llm_json
from .providers.base import ClipSuggestion, Word

RUBRIC = ("hook", "standalone", "payoff", "emotion", "share")
WEIGHTS = {"hook": 0.3, "standalone": 0.2, "payoff": 0.2, "emotion": 0.15, "share": 0.15}
_LEAD_FILLER = re.compile(r"^(so|and|um+|uh+|like|but|okay|ok|well|yeah|right|toh|aur|matlab|basically|actually),?$",
                          re.I)


@dataclass
class Signals:
    heatmap: list[tuple[float, float, float]] = field(default_factory=list)  # (start, end, 0..1)
    energy: list[float] = field(default_factory=list)                       # loudness per second, 0..1
    energy_offset: float = 0.0                                               # source time of energy[0]

    def to_json(self) -> dict:
        return {"heatmap": [list(h) for h in self.heatmap], "energy": [round(e, 3) for e in self.energy],
                "energy_offset": self.energy_offset}

    @classmethod
    def from_json(cls, d: dict | None) -> "Signals":
        d = d or {}
        return cls([tuple(h) for h in d.get("heatmap") or []], list(d.get("energy") or []),
                   float(d.get("energy_offset") or 0))

    # -------- per-window features (0..10, or None when the signal is missing)
    def audience(self, a: float, b: float) -> float | None:
        if not self.heatmap:
            return None
        vals = np.array([v for _, _, v in self.heatmap])
        base, top = np.median(vals), max(vals.max(), 1e-6)
        inside = [v for s, e, v in self.heatmap if e > a and s < b]
        if not inside:
            return None
        # rewards both the peak and the average replay level inside the clip, relative to the video
        rel = (0.75 * max(inside) + 0.25 * float(np.mean(inside)) - base) / max(top - base, 1e-6)
        return round(float(np.clip(rel, 0, 1)) * 10, 1)

    def loudness(self, a: float, b: float) -> float | None:
        if not self.energy or max(self.energy) < 0.05:  # no audio / silent track: no signal
            return None
        e = np.array(self.energy)
        i0, i1 = int(a - self.energy_offset), int(b - self.energy_offset) + 1
        win = e[max(i0, 0):max(i1, 0)]
        if len(win) < 2:
            return None
        ref = np.median(e) or 1e-3
        # dynamics: peaks above the video's typical level + variation (flat = boring)
        score = 0.6 * (np.percentile(win, 90) / ref - 1) + 0.4 * (win.std() / ref) * 2
        return round(float(np.clip(score, 0, 1)) * 10, 1)


def text_features(words: list[Word], a: float, b: float) -> float:
    ws = [w for w in words if w[1] > a and w[0] < b]
    if not ws:
        return 0.0
    text = " ".join(w[2] for w in ws)
    first = " ".join(w[2] for w in ws[:15])
    pace = len(ws) / max(b - a, 1)
    sc = min(pace, 3.5) / 3.5 * 4 + min(len(_HOOK_WORDS.findall(first)), 2) * 1.5 + \
        (1 if "?" in first else 0) + (1 if re.search(r"\d", first) else 0) + min(text.count("!"), 2) * 0.5
    return round(min(sc, 10), 1)


# ------------------------------------------------------------------ candidates
def peak_candidates(sig: Signals, words: list[Word], lo: float, hi: float, k: int = 6) -> list[ClipSuggestion]:
    """Windows around the most-replayed peaks, snapped to sentences later."""
    if not sig.heatmap or not words:
        return []
    hm = sorted(sig.heatmap, key=lambda h: -h[2])
    out: list[ClipSuggestion] = []
    target = (lo + hi) / 2
    for s, e, v in hm:
        mid = (s + e) / 2
        if any(abs(mid - (c.start + c.end) / 2) < target * 0.6 for c in out):
            continue
        a = max(0.0, mid - target * 0.35)  # peaks are usually the payoff: start a bit before
        text = " ".join(w[2] for w in words if a <= w[0] < a + target)
        if len(text.split()) < 8:
            continue
        first = re.split(r"(?<=[.!?।])\s", text)[0]
        out.append(ClipSuggestion(start=a, end=a + target, title=first[:60], hook=" ".join(first.split()[:7]),
                                  reason="Viewers rewatch this part the most.", score=60, caption=first[:120]))
        if len(out) >= k:
            break
    return out


# ------------------------------------------------------------------ boundaries
def _norm(t: str) -> str:
    return re.sub(r"[^\w]", "", t.lower())


def _find(words: list[Word], phrase: str, lo: float, hi: float, last: bool = False) -> Word | None:
    toks = [_norm(t) for t in phrase.split() if _norm(t)][:4]
    if not toks:
        return None
    ws = [w for w in words if lo <= w[0] <= hi]
    norm = [_norm(w[2]) for w in ws]
    hits = [i for i in range(len(ws)) if norm[i:i + len(toks)] == toks] or \
           [i for i in range(len(ws)) if norm[i:i + 2] == toks[:2]]
    if not hits:
        return None
    if last:
        toks_all = [_norm(t) for t in phrase.split() if _norm(t)]
        i = hits[-1] + len(toks_all) - 1
        return ws[min(i, len(ws) - 1)]
    return ws[hits[0]]


def refine(c: ClipSuggestion, words: list[Word], lo: float, hi: float, start_at: str = "", end_after: str = "") -> None:
    """Tighten the clip: start on the hook line, end right after the payoff, drop lead-in fillers."""
    dur = c.end - c.start
    if start_at:
        w = _find(words, start_at, c.start - 1, c.start + dur * 0.45)
        if w and c.end - w[0] >= lo * 0.8:
            c.start = round(w[0], 2)
    if end_after:
        w = _find(words, end_after, c.start + lo * 0.7, c.end + 3, last=True)
        if w and w[1] - c.start >= lo * 0.8:
            c.end = round(w[1] + 0.2, 2)
    ws = [w for w in words if c.start - 0.05 <= w[0] < c.end]
    k = 0
    while k < min(3, len(ws) - 1) and _LEAD_FILLER.match(ws[k][2].strip(".,!?")):
        k += 1
    if k and c.end - ws[k][0] >= lo * 0.8:
        c.start = round(ws[k][0], 2)
    if c.end - c.start > hi * 1.15:
        c.end = c.start + hi


# ------------------------------------------------------------------ judge
JUDGE = """You are the head of content at a short-form video agency. Rate each candidate clip as a standalone
TikTok/Reel/Short. Be strict and use the full 0-10 range; most candidates are average (4-6).
Rubric (0-10 each):
- hook: do the first 3 seconds stop the scroll (bold claim, question, conflict, number, surprise)?
- standalone: understandable with zero context (no "as I said", no unexplained "he/this")?
- payoff: does it deliver a clear insight, punchline, reveal or emotional peak before it ends?
- emotion: humour, shock, inspiration, controversy, vulnerability?
- share: would someone send it to a friend or save it?
Also return:
- start_at: if the clip opens weakly, the first 3-5 words (copied EXACTLY from the text) of the sentence it should
  start on; else "".
- end_after: if it runs past its payoff, the last 3-5 words (copied EXACTLY) it should end on; else "".
- title (<= 60 chars) and hook_text (on-screen, <= 8 words) in the clip's language (Hinglish stays Hinglish).
- verdict: one short sentence a creator would find useful ("Strong opener, ending trails off").
Return ONLY JSON: {"ratings":[{"id":1,"hook":0,"standalone":0,"payoff":0,"emotion":0,"share":0,
"start_at":"","end_after":"","title":"","hook_text":"","verdict":""}]}"""


def judge(cands: list[ClipSuggestion], words: list[Word], title: str, lang: str, examples: dict | None = None,
          prompt: str = "", batch: int = 12) -> dict[int, dict]:
    """Ratings keyed by 1-based candidate index. Batched to stay under free-tier token limits."""
    out: dict[int, dict] = {}
    for b0 in range(0, len(cands), batch):
        part = judge_batch(cands[b0:b0 + batch], words, title, lang, examples, prompt)
        out.update({b0 + k: v for k, v in part.items()})
    return out


def judge_batch(cands: list[ClipSuggestion], words: list[Word], title: str, lang: str, examples: dict | None,
                prompt: str) -> dict[int, dict]:
    blocks = []
    for i, c in enumerate(cands, 1):
        ws = [w[2] for w in words if c.start - 0.05 <= w[0] < c.end]
        text = " ".join(ws)
        if len(text) > 750:
            text = " ".join(ws[:90]) + " … " + " ".join(ws[-35:])
        blocks.append(f"#{i} [{fmt_ts(c.start)}-{fmt_ts(c.end)}, {round(c.end - c.start)}s]\n{text}")
    user = f"Video: {title}\nLanguage: {LANG_NAMES.get(lang, lang or 'auto')}\n"
    if prompt:
        user += f"The creator wants clips about: {prompt} (rate off-topic clips low on share)\n"
    if examples and (examples.get("liked") or examples.get("disliked")):
        user += "This creator's taste (learn from it):\n"
        for e in examples.get("liked", []):
            user += f"  LIKED/PERFORMED: {e}\n"
        for e in examples.get("disliked", []):
            user += f"  REJECTED: {e}\n"
    user += "\nCandidates:\n" + "\n\n".join(blocks)
    res = llm_json(JUDGE, user, 0.2)
    out: dict[int, dict] = {}
    for r in res.get("ratings", []):
        try:
            out[int(r["id"])] = r
        except (KeyError, ValueError, TypeError):
            continue
    return out


def _num(v) -> float | None:
    try:
        return float(np.clip(float(v), 0, 10))
    except (TypeError, ValueError):
        return None


def combine(c: ClipSuggestion, words: list[Word], sig: Signals, rating: dict | None) -> dict:
    """Blend the signals into the final 0-100 score; returns the breakdown shown in the app."""
    bd: dict = {}
    parts: list[tuple[float, float]] = []  # (value 0..10, weight)
    if rating:
        sub = {k: _num(rating.get(k)) for k in RUBRIC}
        if all(v is not None for v in sub.values()):
            bd.update({k: round(v, 1) for k, v in sub.items()})
            parts.append((sum(sub[k] * WEIGHTS[k] for k in RUBRIC), 0.62))
        if rating.get("verdict"):
            bd["verdict"] = str(rating["verdict"])[:160]
    if not parts:  # no judge: the picker's own score is the content signal
        parts.append((c.score / 10, 0.55))
    aud = sig.audience(c.start, c.end)
    if aud is not None:
        bd["audience"] = aud
        parts.append((aud, 0.22))
    en = sig.loudness(c.start, c.end)
    if en is not None:
        bd["energy"] = en
        parts.append((en, 0.08))
    tx = text_features(words, c.start, c.end)
    bd["text"] = tx
    parts.append((tx, 0.08))
    total_w = sum(w for _, w in parts)
    raw = sum(v * w for v, w in parts) / total_w * 10
    # map to the familiar 40-99 range: average clips land ~65, great ones 85+
    score = int(round(np.clip(35 + raw * 0.68, 30, 99)))
    tags = []
    if aud is not None and aud >= 6:
        tags.append("Most replayed")
    if (bd.get("hook") or 0) >= 8:
        tags.append("Strong hook")
    if (bd.get("payoff") or 0) >= 8:
        tags.append("Big payoff")
    if (bd.get("emotion") or 0) >= 8:
        tags.append("Emotional")
    if en is not None and en >= 7:
        tags.append("High energy")
    bd["tags"] = tags
    bd["score"] = score
    return bd


# ------------------------------------------------------------------ diversity
def mmr(cands: list[ClipSuggestion], words: list[Word], n: int, lam: float = 0.72) -> list[ClipSuggestion]:
    """Maximal marginal relevance: high score, but not about the same thing as an already chosen clip."""
    stop = {"the", "a", "an", "and", "to", "of", "is", "it", "that", "you", "i", "in", "this", "for", "on", "we",
            "be", "are", "was", "so", "but", "with", "they", "my", "have", "hai", "ki", "ke", "ka", "to", "se", "ko"}

    def bag(c):
        return {_norm(w[2]) for w in words if c.start <= w[0] < c.end and _norm(w[2]) not in stop and len(w[2]) > 2}

    bags = [bag(c) for c in cands]
    chosen: list[int] = []
    left = list(range(len(cands)))
    while left and len(chosen) < n:
        def val(i):
            c = cands[i]
            overlap = max((min(c.end, cands[j].end) - max(c.start, cands[j].start)) / max(c.end - c.start, 1)
                          for j in chosen) if chosen else 0
            if overlap > 0.35:
                return -1e9
            sim = max((len(bags[i] & bags[j]) / max(len(bags[i] | bags[j]), 1) for j in chosen), default=0)
            return lam * c.score - (1 - lam) * 100 * sim
        best = max(left, key=val)
        if val(best) <= -1e8:
            break
        chosen.append(best)
        left.remove(best)
    return [cands[i] for i in chosen]


def examples_from(clips) -> dict:
    """Learning loop: what this workspace liked/posted/performed vs rejected, as short text samples."""
    liked, disliked = [], []
    scored = []
    for c in clips:
        views = int((c.stats or {}).get("views") or 0) if hasattr(c, "stats") else 0
        good = c.liked is True or c.status in ("posted", "approved") or views > 0
        if c.liked is False or c.status == "changes":
            disliked.append(c)
        elif good:
            scored.append((views, 1 if c.liked else 0, c))
    for _, _, c in sorted(scored, key=lambda x: (-x[0], -x[1]))[:4]:
        liked.append(c)
    fmt = lambda c: json.dumps({"title": c.title, "hook": c.hook, "secs": round(c.end - c.start)},  # noqa: E731
                               ensure_ascii=False)
    return {"liked": [fmt(c) for c in liked], "disliked": [fmt(c) for c in disliked[:3]]}
