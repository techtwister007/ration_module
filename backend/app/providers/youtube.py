"""YouTube helpers + adapters: YouTube Data API (metadata) and yt-dlp
(metadata, captions, audio, sections)."""
import json
import re
from pathlib import Path

import httpx

from ..config import get_settings
from .base import Meta, ProviderFailed, ProviderUnavailable, TranscriptResult, Word

_YT_ID = re.compile(r"(?:v=|/shorts/|youtu\.be/|/embed/|/live/)([A-Za-z0-9_-]{11})")


def parse_video_id(url: str) -> str | None:
    url = url.strip()
    if re.fullmatch(r"[A-Za-z0-9_-]{11}", url):
        return url
    m = _YT_ID.search(url)
    return m.group(1) if m else None


def canonical_url(video_id: str) -> str:
    return f"https://www.youtube.com/watch?v={video_id}"


def _iso_duration(s: str) -> float:
    m = re.fullmatch(r"P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?", s or "")
    if not m:
        return 0
    d, h, mi, se = (int(x or 0) for x in m.groups())
    return d * 86400 + h * 3600 + mi * 60 + se


class YouTubeDataAPI:
    """Official API: title, duration, channel, thumbnail, language. ~1 quota unit/call."""
    name = "youtube_api"

    def available(self) -> bool:
        return bool(get_settings().youtube_api_key)

    def metadata(self, url: str, video_id: str) -> Meta:
        if not self.available():
            raise ProviderUnavailable("no YOUTUBE_API_KEY")
        r = httpx.get("https://www.googleapis.com/youtube/v3/videos", timeout=20, params={
            "id": video_id, "part": "snippet,contentDetails", "key": get_settings().youtube_api_key})
        if r.status_code != 200:
            raise ProviderFailed(f"YouTube API {r.status_code}: {r.text[:200]}")
        items = r.json().get("items", [])
        if not items:
            raise ProviderFailed("Video not found, private, or age-restricted")
        sn, cd = items[0]["snippet"], items[0]["contentDetails"]
        thumbs = sn.get("thumbnails", {})
        thumb = (thumbs.get("maxres") or thumbs.get("high") or thumbs.get("medium") or {}).get("url", "")
        return Meta(
            video_id=video_id, title=sn.get("title", ""), duration_s=_iso_duration(cd.get("duration", "")),
            channel=sn.get("channelTitle", ""), thumbnail_url=thumb,
            language=(sn.get("defaultAudioLanguage") or sn.get("defaultLanguage") or "").split("-")[0],
            has_captions=cd.get("caption") == "true",
        )


class _YdlLogger:
    """Route yt-dlp output to our logger instead of stderr (errors still raise)."""
    import logging as _l

    _log = _l.getLogger("yt-dlp")

    def debug(self, msg):
        self._log.debug(msg)

    def info(self, msg):
        self._log.debug(msg)

    def warning(self, msg):
        self._log.info(msg)

    def error(self, msg):
        self._log.info(msg)


def _ydl_opts(extra: dict | None = None) -> dict:
    s = get_settings()
    opts = {"quiet": True, "no_warnings": True, "noprogress": True, "socket_timeout": 30, "retries": 3,
            # YouTube needs a JS runtime for signature solving (deno preferred, node as fallback)
            "js_runtimes": {r: {} for r in s.chain("ytdlp_js_runtimes")}, "logger": _YdlLogger()}
    if s.ytdlp_proxy:
        opts["proxy"] = s.ytdlp_proxy
    if s.ytdlp_cookies_file:
        opts["cookiefile"] = s.ytdlp_cookies_file
    if extra:
        opts.update(extra)
    return opts


def _friendly(err: Exception) -> str:
    msg = str(err)
    if "not a bot" in msg or "Sign in to confirm" in msg:
        return "YouTube blocked this server (bot check). Try again later or upload the file instead."
    if "Private video" in msg or "members-only" in msg:
        return "This video is private or members-only."
    if "Video unavailable" in msg:
        return "This video is unavailable."
    return msg.replace("ERROR: ", "")[:300]


def json3_to_words(data: dict) -> list[Word]:
    """Parse YouTube json3 captions. Auto-captions carry per-word offsets."""
    words: list[Word] = []
    events = [e for e in data.get("events", []) if e.get("segs")]
    for i, ev in enumerate(events):
        t0 = ev.get("tStartMs", 0) / 1000
        dur = ev.get("dDurationMs", 0) / 1000
        segs = [s for s in ev["segs"] if s.get("utf8", "").strip()]
        if not segs:
            continue
        ev_end = t0 + dur if dur else t0 + 2
        nxt = events[i + 1].get("tStartMs", 0) / 1000 if i + 1 < len(events) else ev_end
        has_offsets = any("tOffsetMs" in s for s in segs[1:])
        if has_offsets:
            for j, s in enumerate(segs):
                ws = t0 + s.get("tOffsetMs", 0) / 1000
                we = t0 + segs[j + 1].get("tOffsetMs", 0) / 1000 if j + 1 < len(segs) else min(ev_end, nxt)
                for tok in s["utf8"].split():
                    words.append((round(ws, 3), round(max(we, ws + 0.05), 3), tok))
        else:  # manual captions: spread words across the cue proportionally to length
            text = " ".join(s["utf8"] for s in segs).replace("\n", " ")
            toks = text.split()
            total = sum(len(t) for t in toks) or 1
            end = min(ev_end, nxt) if nxt > t0 else ev_end
            t = t0
            for tok in toks:
                d = (end - t0) * len(tok) / total
                words.append((round(t, 3), round(t + d, 3), tok))
                t += d
    words.sort(key=lambda w: w[0])
    return words


class YtDlp:
    """yt-dlp: works best from a home/residential IP. Supports section downloads."""
    name = "ytdlp"

    def available(self) -> bool:
        return True

    _cache: dict[str, tuple[float, dict]] = {}

    def _info(self, url: str) -> dict:
        """One extraction per video for 10 minutes (metadata, captions and heatmap share it)."""
        import time

        import yt_dlp

        hit = self._cache.get(url)
        if hit and time.time() - hit[0] < 600:
            return hit[1]
        try:
            with yt_dlp.YoutubeDL(_ydl_opts({"skip_download": True})) as ydl:
                info = ydl.extract_info(url, download=False)
        except Exception as e:  # yt_dlp.DownloadError and friends
            raise ProviderFailed(_friendly(e)) from e
        if len(self._cache) > 64:
            self._cache.clear()
        self._cache[url] = (time.time(), info)
        return info

    def heatmap(self, url: str, video_id: str) -> list[tuple[float, float, float]] | None:
        """YouTube "Most replayed" graph: [(start, end, 0..1)]. Only on videos with enough views."""
        hm = self._info(url).get("heatmap") or []
        out = [(float(h["start_time"]), float(h["end_time"]), float(h["value"])) for h in hm
               if "start_time" in h and "value" in h]
        return out or None

    def metadata(self, url: str, video_id: str) -> Meta:
        info = self._info(url)
        return Meta(video_id=video_id, title=info.get("title", ""), duration_s=float(info.get("duration") or 0),
                    channel=info.get("channel") or info.get("uploader") or "",
                    thumbnail_url=info.get("thumbnail", ""), language=(info.get("language") or "").split("-")[0],
                    has_captions=bool(info.get("subtitles") or info.get("automatic_captions")))

    def captions(self, url: str, video_id: str, lang_hint: str) -> TranscriptResult | None:
        info = self._info(url)
        manual, auto = info.get("subtitles") or {}, info.get("automatic_captions") or {}
        orig = (info.get("language") or lang_hint or "").split("-")[0]

        def pick(tracks: dict, want: str) -> tuple[str, str] | None:
            for k in tracks:
                if k.split("-")[0] == want and "orig" not in k:
                    for f in tracks[k]:
                        if f.get("ext") == "json3":
                            return k, f["url"]
            return None

        choice = None
        # prefer the ORIGINAL auto track (word offsets) in the spoken language
        for k, fmts in auto.items():
            if k.endswith("-orig"):
                for f in fmts:
                    if f.get("ext") == "json3":
                        choice = (k.replace("-orig", ""), f["url"])
        if not choice and orig:
            choice = pick(manual, orig) or pick(auto, orig)
        if not choice and manual:
            choice = pick(manual, next(iter(manual)).split("-")[0])
        if not choice and len(auto) == 1:
            choice = pick(auto, next(iter(auto)).split("-")[0])
        if not choice:
            return None
        lang, cap_url = choice
        try:
            r = httpx.get(cap_url, timeout=30, proxy=get_settings().ytdlp_proxy or None)
            r.raise_for_status()
            words = json3_to_words(r.json())
        except Exception as e:
            raise ProviderFailed(f"caption fetch failed: {e}") from e
        return TranscriptResult(words=words, language=lang.split("-")[0], source="captions") if words else None

    def audio(self, url: str, out_dir: Path) -> Path:
        import yt_dlp

        out = out_dir / "audio.%(ext)s"
        try:
            with yt_dlp.YoutubeDL(_ydl_opts({"format": "bestaudio[abr<=96]/bestaudio/best", "outtmpl": str(out)})) as ydl:
                info = ydl.extract_info(url, download=True)
                return Path(ydl.prepare_filename(info))
        except Exception as e:
            raise ProviderFailed(_friendly(e)) from e

    def section(self, url: str, start: float, end: float, max_height: int, out_dir: Path) -> tuple[Path, float]:
        import yt_dlp
        from yt_dlp.utils import download_range_func

        out = out_dir / "section.%(ext)s"
        fmt = (f"bv*[height<={max_height}][vcodec^=avc1]+ba[ext=m4a]/"
               f"bv*[height<={max_height}]+ba/b[height<={max_height}]/b")
        opts = _ydl_opts({
            "format": fmt, "outtmpl": str(out), "merge_output_format": "mp4",
            "download_ranges": download_range_func(None, [(start, end)]),
            "force_keyframes_at_cuts": True,
        })
        try:
            with yt_dlp.YoutubeDL(opts) as ydl:
                info = ydl.extract_info(url, download=True)
                p = Path(ydl.prepare_filename(info))
                if not p.exists():
                    p = p.with_suffix(".mp4")
                return p, start
        except Exception as e:
            raise ProviderFailed(_friendly(e)) from e


class SieveSource:
    """Sieve youtube-downloader (paid, ~$0.10/GB, supports start/end). Enable by
    setting SIEVE_API_KEY and adding `sieve` to VIDEO_SOURCES."""
    name = "sieve"
    API = "https://mango.sievedata.com/v2"

    def available(self) -> bool:
        return bool(get_settings().sieve_api_key)

    def _run(self, inputs: dict, out_dir: Path, name: str) -> Path:
        import time

        if not self.available():
            raise ProviderUnavailable("no SIEVE_API_KEY")
        h = {"X-API-Key": get_settings().sieve_api_key}
        r = httpx.post(f"{self.API}/push", headers=h, timeout=30,
                       json={"function": "sieve/youtube-downloader", "inputs": inputs})
        if r.status_code >= 300:
            raise ProviderFailed(f"Sieve push {r.status_code}: {r.text[:200]}")
        job_id = r.json()["id"]
        for _ in range(360):
            j = httpx.get(f"{self.API}/jobs/{job_id}", headers=h, timeout=30).json()
            st = j.get("status")
            if st == "finished":
                outs = j.get("outputs") or []
                url = None
                for o in outs:
                    d = o.get("data", o)
                    url = d.get("url") if isinstance(d, dict) else None
                    if url:
                        break
                if not url:
                    raise ProviderFailed(f"Sieve: no file in output {str(outs)[:200]}")
                dst = out_dir / name
                with httpx.stream("GET", url, timeout=300) as resp, open(dst, "wb") as f:
                    for chunk in resp.iter_bytes():
                        f.write(chunk)
                return dst
            if st in ("error", "cancelled"):
                raise ProviderFailed(f"Sieve job {st}: {str(j.get('error'))[:200]}")
            time.sleep(2)
        raise ProviderFailed("Sieve timed out")

    def audio(self, url: str, out_dir: Path) -> Path:
        return self._run({"url": url, "download_type": "audio"}, out_dir, "audio.m4a")

    def section(self, url: str, start: float, end: float, max_height: int, out_dir: Path) -> tuple[Path, float]:
        p = self._run({"url": url, "download_type": "video", "resolution": f"{max_height}p",
                       "start_time": int(start), "end_time": int(end + 0.999)}, out_dir, "section.mp4")
        return p, float(int(start))


def json_dump(o) -> str:
    return json.dumps(o, ensure_ascii=False)
