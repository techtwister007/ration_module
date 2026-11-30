"""Text-based editing: filler words, silences, cuts -> kept segments, time remapping."""
import re

from ..providers.base import Word

# strong fillers are removed by "Remove fillers"; soft ones only in aggressive mode
STRONG = {"um", "umm", "uh", "uhh", "uhm", "er", "erm", "ah", "ahh", "hmm", "hm", "mm", "mmm",
          "उम्म", "अं", "हम्म"}
SOFT = {"basically", "actually", "literally", "like", "so", "right", "okay", "ok",
        "matlab", "yaani", "toh", "acha", "accha", "haan", "na", "woh", "मतलब", "यानी", "तो", "अच्छा", "हाँ"}
BIGRAMS = {("you", "know"), ("i", "mean"), ("sort", "of"), ("kind", "of"), ("you", "see")}


def _norm(w: str) -> str:
    return re.sub(r"[^\wऀ-෿]+", "", w.lower())


def detect_fillers(words: list[Word], aggressive: bool = False) -> list[int]:
    """Indexes of filler words."""
    out: set[int] = set()
    for i, w in enumerate(words):
        n = _norm(w[2])
        if n in STRONG or (aggressive and n in SOFT):
            out.add(i)
        if aggressive and i + 1 < len(words) and (n, _norm(words[i + 1][2])) in BIGRAMS:
            out.update((i, i + 1))
    return sorted(out)


def detect_silences(words: list[Word], start: float, end: float, min_gap: float = 0.7,
                    keep: float = 0.12) -> list[list[float]]:
    """Gaps between words longer than min_gap; leaves `keep` seconds on each side."""
    cuts = []
    prev = start
    for w in words:
        if w[0] - prev > min_gap:
            cuts.append([round(prev + keep, 3), round(w[0] - keep, 3)])
        prev = max(prev, w[1])
    if end - prev > min_gap:
        cuts.append([round(prev + keep, 3), round(end - keep, 3)])
    return [c for c in cuts if c[1] - c[0] > 0.1]


def words_to_cuts(words: list[Word], idxs: list[int], pad: float = 0.02) -> list[list[float]]:
    return [[round(words[i][0] - pad, 3), round(words[i][1] + pad, 3)] for i in idxs]


def merge(cuts: list[list[float]], start: float, end: float) -> list[list[float]]:
    cs = sorted([max(start, a), min(end, b)] for a, b in cuts if b > start and a < end and b - a > 0.02)
    out: list[list[float]] = []
    for a, b in cs:
        if out and a <= out[-1][1] + 0.05:
            out[-1][1] = max(out[-1][1], b)
        else:
            out.append([a, b])
    return out


def kept_segments(start: float, end: float, cuts: list[list[float]]) -> list[tuple[float, float]]:
    segs, t = [], start
    for a, b in merge(cuts, start, end):
        if a - t > 0.05:
            segs.append((t, a))
        t = max(t, b)
    if end - t > 0.05:
        segs.append((t, end))
    return segs


def remap(t: float, segs: list[tuple[float, float]]) -> float | None:
    """Original absolute time -> time in the edited clip (None if t falls in a cut)."""
    acc = 0.0
    for a, b in segs:
        if a <= t <= b:
            return acc + (t - a)
        acc += b - a
    return None


def remap_words(words: list[Word], segs: list[tuple[float, float]]) -> list[Word]:
    out = []
    for s, e, w in words:
        ns, ne = remap(s, segs), remap(e, segs)
        if ns is None and ne is None:
            mid = remap((s + e) / 2, segs)
            if mid is None:
                continue
            ns = ne = mid
        ns = ns if ns is not None else ne
        ne = ne if ne is not None else ns + 0.2
        out.append((round(ns, 3), round(max(ne, ns + 0.05), 3), w))
    return out
