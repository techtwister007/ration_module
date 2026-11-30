"""Clip-picking evaluation against real viewer behaviour (YouTube "Most replayed").

For each link: fetch captions + the most-replayed heatmap, then pick clips with
  v1        stage-1 picker only (what ClipKaro did before v4)
  v2-blind  over-generate + LLM judge + refine + MMR, but WITHOUT the heatmap
            (fair comparison: the heatmap is the answer key)
  v2-full   everything, including the heatmap signal (what users get)
and measure how often picks land on what viewers actually rewatch:
  hit@N     share of picks that contain a top-10% heatmap moment
  replay    mean "audience" score (0-10) of the picks

Usage (repo root, keys in .env; videos need enough views to have a heatmap):
    python bench/eval_picks.py --links my_links.txt --n 5
"""
import argparse
import os
import statistics
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
os.chdir(ROOT / "backend")
os.environ.setdefault("DATA_DIR", str(Path(tempfile.gettempdir()) / "clipkaro-bench"))
os.environ.setdefault("DATABASE_URL", f"sqlite:///{Path(tempfile.gettempdir()) / 'clipkaro-bench' / 'bench.db'}")

from app import scoring  # noqa: E402
from app.db import init_db  # noqa: E402
from app.pipeline import dedupe, snap  # noqa: E402
from app.providers.ai import LENGTHS, HeuristicPicker, LLMPicker, llm_available  # noqa: E402
from app.providers.base import Meta  # noqa: E402
from app.providers.youtube import YtDlp, canonical_url, parse_video_id  # noqa: E402


def pick(words, meta, sig, n, mode, lo, hi, end):
    picker = LLMPicker() if llm_available() else HeuristicPicker()
    want = n if mode == "v1" else min(n * 2 + 4, 30)
    raw = picker.pick(words, meta, {"max_clips": want})
    if mode == "v2-full":
        raw += scoring.peak_candidates(sig, words, lo, hi)
    cands = dedupe([s for s in (snap(x, words, lo, hi, end) for x in raw) if s], 24 if mode != "v1" else n,
                   overlap=0.8 if mode != "v1" else 0.35)
    if mode == "v1":
        return cands[:n]
    blind = scoring.Signals() if mode == "v2-blind" else sig
    ratings = scoring.judge(cands, words, meta.title, meta.language) if llm_available() else {}
    for i, c in enumerate(cands, 1):
        r = ratings.get(i)
        scoring.refine(c, words, lo, hi, (r or {}).get("start_at", ""), (r or {}).get("end_after", ""))
        c.ai = scoring.combine(c, words, blind, r)
        c.score = c.ai["score"]
    return scoring.mmr(sorted(cands, key=lambda c: -c.score), words, n)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--links", required=True)
    ap.add_argument("--n", type=int, default=5)
    ap.add_argument("--length", default="auto", choices=list(LENGTHS))
    a = ap.parse_args()
    init_db()
    yt = YtDlp()
    lo, hi = LENGTHS[a.length]
    res: dict[str, list[tuple[float, float]]] = {"v1": [], "v2-blind": [], "v2-full": []}
    for line in Path(a.links).read_text().splitlines():
        vid = parse_video_id(line.strip())
        if not vid:
            continue
        url = canonical_url(vid)
        try:
            meta = yt.metadata(url, vid)
            hm = yt.heatmap(url, vid)
            cap = yt.captions(url, vid, "")
        except Exception as e:
            print(f"skip {vid}: {e}")
            continue
        if not hm or not cap:
            print(f"skip {vid}: {'no heatmap' if not hm else 'no captions'}")
            continue
        sig = scoring.Signals(heatmap=hm)
        vals = sorted(v for _, _, v in hm)
        top = vals[int(len(vals) * 0.9)]
        peaks = [(s, e) for s, e, v in hm if v >= top]
        print(f"\n{meta.title[:70]}  ({int(meta.duration_s // 60)} min)")
        for mode in res:
            picks = pick(cap.words, Meta(video_id=vid, title=meta.title, language=cap.language), sig, a.n, mode, lo, hi,
                         meta.duration_s)
            hits = sum(any(s < c.end and e > c.start for s, e in peaks) for c in picks) / max(len(picks), 1)
            replay = statistics.mean(sig.audience(c.start, c.end) or 0 for c in picks) if picks else 0
            res[mode].append((hits, replay))
            print(f"  {mode:9s} hit@{a.n}={hits:.0%}  replay={replay:.1f}/10")
    print("\n=== average over videos ===")
    for mode, rows in res.items():
        if rows:
            print(f"  {mode:9s} hit@{a.n}={statistics.mean(r[0] for r in rows):.0%}  "
                  f"replay={statistics.mean(r[1] for r in rows):.1f}/10  ({len(rows)} videos)")


if __name__ == "__main__":
    main()
