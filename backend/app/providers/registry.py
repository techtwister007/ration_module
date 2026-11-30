"""Provider registry + fallback chains with per-call logging (success, latency, cost)."""
import logging
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

from ..config import get_settings
from ..db import SessionLocal
from ..engine import media
from ..models import ProviderCall
from .ai import GroqWhisper, HeuristicPicker, LLMPicker, MockTranscriber, SarvamSTT
from .broll import MockBroll, Pexels
from .tts import EdgeTTS, ElevenLabsTTS, MockTTS, OpenAITTS, SarvamTTS
from .base import Meta, ProviderFailed, ProviderUnavailable, TranscriptResult
from .youtube import SieveSource, YouTubeDataAPI, YtDlp

log = logging.getLogger("providers")


class MockSource:
    """Dev/test source: serves MOCK_VIDEO_FILE for any YouTube URL."""
    name = "mock"

    def __init__(self):
        import os

        self.file = Path(os.environ.get("MOCK_VIDEO_FILE", ""))

    def available(self) -> bool:
        return self.file.is_file()

    def metadata(self, url: str, video_id: str) -> Meta:
        d = media.probe(self.file)["duration"]
        return Meta(video_id=video_id, title="Demo video: money mistakes", duration_s=d, channel="Demo Channel",
                    language="en", has_captions=False)

    def captions(self, url, video_id, lang_hint):
        return None

    def heatmap(self, url, video_id):
        """Synthetic "most replayed" curve with a peak around 40 s (exercises the audience signal)."""
        import math

        d = media.probe(self.file)["duration"]
        n = 100
        return [(d * i / n, d * (i + 1) / n, round(0.3 + 0.7 * math.exp(-((d * i / n - 40) / 8) ** 2), 3))
                for i in range(n)]

    def audio(self, url: str, out_dir: Path) -> Path:
        return media.extract_audio(self.file, out_dir / "audio.mp3")

    def section(self, url: str, start: float, end: float, max_height: int, out_dir: Path) -> tuple[Path, float]:
        return media.cut(self.file, out_dir / "section.mp4", start, end), start


_REGISTRY: dict[str, dict[str, Callable[[], Any]]] = {
    "metadata_providers": {"youtube_api": YouTubeDataAPI, "ytdlp": YtDlp, "mock": MockSource},
    "caption_providers": {"ytdlp": YtDlp, "mock": MockSource},
    "video_sources": {"ytdlp": YtDlp, "sieve": SieveSource, "mock": MockSource},
    "transcribers": {"groq": GroqWhisper, "sarvam": SarvamSTT, "mock": MockTranscriber},
    "clip_pickers": {"llm": LLMPicker, "heuristic": HeuristicPicker},
    "broll_providers": {"pexels": Pexels, "mock": MockBroll},
    "tts_providers": {"sarvam": SarvamTTS, "elevenlabs": ElevenLabsTTS, "openai": OpenAITTS, "edge": EdgeTTS,
                      "mock": MockTTS},
}

# rough $ cost estimates, used for dashboards and the free-tier kill switch
COST = {
    ("transcribers", "groq"): lambda r, ctx: ctx.get("audio_s", 0) / 3600 * 0.04,
    ("transcribers", "sarvam"): lambda r, ctx: ctx.get("audio_s", 0) / 3600 * 0.36,
    ("clip_pickers", "llm"): lambda r, ctx: ctx.get("chars", 0) / 4 / 1e6 * 0.8 + 0.001,
    ("video_sources", "sieve"): lambda r, ctx: _file_gb(r) * 0.10,
    ("tts_providers", "sarvam"): lambda r, ctx: ctx.get("chars", 0) / 10000 * 0.18,
    ("tts_providers", "elevenlabs"): lambda r, ctx: ctx.get("chars", 0) / 1000 * 0.18,
    ("tts_providers", "openai"): lambda r, ctx: ctx.get("chars", 0) / 1e6 * 15,
}


def _file_gb(r) -> float:
    p = r[0] if isinstance(r, tuple) else r
    try:
        return Path(p).stat().st_size / 1e9
    except Exception:
        return 0.0


def providers(kind: str) -> list[Any]:
    out = []
    for name in get_settings().chain(kind):
        cls = _REGISTRY[kind].get(name)
        if cls is None:
            log.warning("unknown provider %s in %s", name, kind)
            continue
        out.append(cls())
    return out


def _record(kind: str, provider: str, op: str, ok: bool, ms: int, cost: float, trial: bool, err: str = "",
            ws: str = "") -> None:
    db = SessionLocal()
    try:
        db.add(ProviderCall(kind=kind, provider=provider, op=op, ok=ok, ms=ms, cost_usd=round(cost, 6),
                            is_trial=trial, error=err[:500], workspace_id=ws))
        db.commit()
    finally:
        db.close()


def run_chain(kind: str, op: str, fn: Callable[[Any], Any], *, trial: bool = False, ctx: dict | None = None,
              only: list[str] | None = None, allow_none: bool = False, ws: str = ""):
    """Try each configured provider in order. Returns (result, provider_name)."""
    errors: list[str] = []
    for p in providers(kind):
        if only and p.name not in only:
            continue
        if not p.available():
            continue
        t0 = time.time()
        try:
            res = fn(p)
        except ProviderUnavailable:
            continue
        except Exception as e:  # ProviderFailed, MediaError, network errors...
            ms = int((time.time() - t0) * 1000)
            msg = str(e) or e.__class__.__name__
            log.warning("%s/%s %s failed: %s", kind, p.name, op, msg)
            _record(kind, p.name, op, False, ms, 0, trial, msg, ws)
            errors.append(f"{p.name}: {msg}")
            continue
        ms = int((time.time() - t0) * 1000)
        cost_fn = COST.get((kind, p.name))
        cost = cost_fn(res, ctx or {}) if cost_fn else 0.0
        _record(kind, p.name, op, True, ms, cost, trial, "", ws)
        if res is None and not allow_none:
            errors.append(f"{p.name}: no result")
            continue
        if res is None:
            continue
        return res, p.name
    if allow_none:
        return None, ""
    raise ProviderFailed("; ".join(errors) or f"No {kind.replace('_', ' ')} configured")


def transcribe(audio: Path, language: str, trial: bool, ws: str = "") -> TranscriptResult:
    dur = media.probe(audio)["duration"]
    lang = (language or "").split("-")[0]

    def fn(p):
        if p.name == "sarvam" and (trial or lang not in SarvamSTT.INDIC):
            raise ProviderUnavailable("not indic")
        return p.transcribe(audio, lang)

    res, _ = run_chain("transcribers", "transcribe", fn, trial=trial, ctx={"audio_s": dur}, ws=ws)
    return res


def llm_call(op: str, fn: Callable[[], Any], *, trial: bool = False, ws: str = "", chars: int = 0):
    """Run a direct LLM helper (translate, hooks, covers, repurpose) with logging + cost."""
    t0 = time.time()
    try:
        res = fn()
    except Exception as e:
        _record("llm", "llm", op, False, int((time.time() - t0) * 1000), 0, trial, str(e), ws)
        raise
    _record("llm", "llm", op, True, int((time.time() - t0) * 1000), chars / 4 / 1e6 * 0.8 + 0.0005, trial, "", ws)
    return res


def tts_for(lang: str):
    """First configured, available TTS provider that speaks `lang` (None if none)."""
    for p in providers("tts_providers"):
        if p.available() and p.supports(lang):
            return p
    return None
