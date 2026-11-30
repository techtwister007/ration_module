"""Provider interfaces. The pipeline only talks to these; vendors are adapters.

Add a provider: implement the protocol, register it in registry.py, list its
name in the matching *_PROVIDERS / *_SOURCES env var. Nothing else changes."""
from dataclasses import dataclass, field
from pathlib import Path
from typing import Protocol

Word = tuple[float, float, str]  # (start_s, end_s, text)


@dataclass
class Meta:
    video_id: str
    title: str = ""
    duration_s: float = 0
    channel: str = ""
    thumbnail_url: str = ""
    language: str = ""
    has_captions: bool | None = None


@dataclass
class TranscriptResult:
    words: list[Word]
    language: str = ""
    source: str = ""


@dataclass
class ClipSuggestion:
    start: float
    end: float
    title: str
    hook: str = ""
    reason: str = ""
    score: int = 50
    hashtags: list[str] = field(default_factory=list)
    caption: str = ""
    keywords: list[str] = field(default_factory=list)
    ai: dict = field(default_factory=dict)  # score breakdown (filled by scoring.py)


class ProviderUnavailable(Exception):
    """Provider not configured (e.g. missing key) — skip silently to the next one."""


class ProviderFailed(Exception):
    """Provider tried and failed — logged, then the next provider is tried."""


class Provider(Protocol):
    name: str

    def available(self) -> bool: ...


class MetadataProvider(Provider, Protocol):
    def metadata(self, url: str, video_id: str) -> Meta: ...


class CaptionProvider(Provider, Protocol):
    def captions(self, url: str, video_id: str, lang_hint: str) -> TranscriptResult | None: ...


class VideoSource(Provider, Protocol):
    def audio(self, url: str, out_dir: Path) -> Path: ...
    def section(self, url: str, start: float, end: float, max_height: int, out_dir: Path) -> tuple[Path, float]:
        """Download only [start, end]. Returns (file, actual_start_of_file_in_source_seconds)."""
        ...


class Transcriber(Provider, Protocol):
    def transcribe(self, audio: Path, language: str) -> TranscriptResult: ...


class ClipPicker(Provider, Protocol):
    def pick(self, words: list[Word], meta: Meta, opts: dict) -> list[ClipSuggestion]: ...
