"""Provider benchmark: run the same YouTube links through each provider and compare
success rate, speed, size and estimated cost — before paying for anything.

Usage (from repo root, with backend deps installed and keys in .env):
    python bench/benchmark.py --links bench/links.example.txt --sources ytdlp,sieve --section 30
    python bench/benchmark.py --links my_links.txt --captions ytdlp --transcribe groq

Writes bench/results-<timestamp>.csv and prints a summary table.
"""
import argparse
import csv
import os
import shutil
import statistics
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
os.chdir(ROOT / "backend")
os.environ.setdefault("DATA_DIR", str(Path(tempfile.gettempdir()) / "clipkaro-bench"))
os.environ.setdefault("DATABASE_URL", f"sqlite:///{Path(tempfile.gettempdir()) / 'clipkaro-bench' / 'bench.db'}")

from app.db import init_db  # noqa: E402
from app.engine import media  # noqa: E402
from app.providers.registry import _REGISTRY  # noqa: E402
from app.providers.youtube import canonical_url, parse_video_id  # noqa: E402


def timed(fn):
    t0 = time.time()
    try:
        res = fn()
        return True, res, time.time() - t0, ""
    except Exception as e:  # noqa: BLE001
        return False, None, time.time() - t0, str(e)[:200]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--links", required=True, help="text file, one YouTube URL per line")
    ap.add_argument("--sources", default="ytdlp", help="video sources to test (section download)")
    ap.add_argument("--captions", default="ytdlp", help="caption providers to test ('' to skip)")
    ap.add_argument("--transcribe", default="", help="transcribers to test on the downloaded section")
    ap.add_argument("--section", type=float, default=30, help="seconds to download per link")
    ap.add_argument("--height", type=int, default=1080)
    args = ap.parse_args()
    init_db()

    links = [ln.strip() for ln in open(args.links, encoding="utf-8") if ln.strip() and not ln.startswith("#")]
    rows = []
    for url in links:
        vid = parse_video_id(url)
        if not vid:
            print(f"skip (not a YouTube link): {url}")
            continue
        url = canonical_url(vid)
        meta_ok, meta, _, _ = timed(lambda: _REGISTRY["metadata_providers"]["ytdlp"]().metadata(url, vid))
        dur = meta.duration_s if meta_ok and meta else 0
        start = max(0.0, min(dur / 3, dur - args.section - 5)) if dur else 60.0
        for name in filter(None, args.captions.split(",")):
            p = _REGISTRY["caption_providers"][name]()
            ok, res, secs, err = timed(lambda: p.captions(url, vid, "auto"))
            rows.append({"link": vid, "kind": "captions", "provider": name, "ok": ok and bool(res),
                         "seconds": round(secs, 2), "mb": "", "words": len(res.words) if res else 0,
                         "est_cost_usd": 0, "error": err or ("" if res else "no captions")})
            print(f"{vid} captions/{name}: {'OK' if ok and res else 'FAIL'} {secs:.1f}s {err}")
        for name in filter(None, args.sources.split(",")):
            p = _REGISTRY["video_sources"][name]()
            if not p.available():
                print(f"{name}: not configured (missing key?)")
                continue
            tmp = Path(tempfile.mkdtemp(prefix="bench-"))
            ok, res, secs, err = timed(lambda: p.section(url, start, start + args.section, args.height, tmp))
            mb, h = 0.0, 0
            if ok and res:
                f = res[0]
                mb = f.stat().st_size / 1e6
                try:
                    info = media.probe(f)
                    h = info["height"]
                except Exception:  # noqa: BLE001
                    pass
                for tname in filter(None, args.transcribe.split(",")):
                    tr = _REGISTRY["transcribers"][tname]()
                    a = media.extract_audio(f, tmp / "a.mp3")
                    tok, tres, tsecs, terr = timed(lambda: tr.transcribe(a, "auto"))
                    rows.append({"link": vid, "kind": "transcribe", "provider": tname, "ok": tok, "seconds": round(tsecs, 2),
                                 "mb": "", "words": len(tres.words) if tres else 0,
                                 "est_cost_usd": round(args.section / 3600 * 0.04, 5), "error": terr})
            cost = mb / 1000 * 0.10 if name == "sieve" else 0
            rows.append({"link": vid, "kind": "section", "provider": name, "ok": ok, "seconds": round(secs, 2),
                         "mb": round(mb, 2), "words": h, "est_cost_usd": round(cost, 5), "error": err})
            print(f"{vid} section/{name}: {'OK' if ok else 'FAIL'} {secs:.1f}s {mb:.1f}MB {h}p {err}")
            shutil.rmtree(tmp, ignore_errors=True)

    if not rows:
        return
    out = ROOT / "bench" / f"results-{time.strftime('%Y%m%d-%H%M%S')}.csv"
    with open(out, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        w.writeheader()
        w.writerows(rows)
    print(f"\n{'kind':<11}{'provider':<10}{'success':>9}{'median s':>10}{'avg MB':>8}{'cost/link':>11}")
    for key in sorted({(r["kind"], r["provider"]) for r in rows}):
        rs = [r for r in rows if (r["kind"], r["provider"]) == key]
        okr = [r for r in rs if r["ok"]]
        med = statistics.median([r["seconds"] for r in okr]) if okr else 0
        mbs = [r["mb"] for r in okr if r["mb"] != ""]
        print(f"{key[0]:<11}{key[1]:<10}{len(okr) / len(rs) * 100:>8.0f}%{med:>10.1f}"
              f"{(statistics.mean(mbs) if mbs else 0):>8.1f}{statistics.mean([r['est_cost_usd'] for r in rs]):>11.4f}")
    print(f"\nDetails: {out}")


if __name__ == "__main__":
    main()
