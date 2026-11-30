"""Speech-to-text and clip-picking adapters."""
import json
import re
import time
from pathlib import Path

import httpx

from ..config import get_settings
from ..engine import media
from .base import ClipSuggestion, Meta, ProviderFailed, ProviderUnavailable, TranscriptResult, Word

LENGTHS = {  # clip length presets (seconds) — mirrors competitor UX
    "auto": (15, 90), "short": (10, 30), "medium": (30, 60), "long": (60, 90), "xl": (90, 180),
}


def _retry_post(url: str, *, headers: dict, tries: int = 5, **kw) -> httpx.Response:
    timeout = kw.pop("timeout", 180)
    for i in range(tries):
        try:
            r = httpx.post(url, headers=headers, timeout=timeout, **kw)
        except httpx.HTTPError as e:
            if i == tries - 1:
                raise ProviderFailed(str(e)) from e
            time.sleep(2 * (i + 1))
            continue
        if r.status_code == 429 or r.status_code >= 500:
            wait = float(r.headers.get("retry-after") or 0) or 3 * (i + 1)
            if i < tries - 1:
                time.sleep(min(wait, 60))
                continue
        return r
    raise ProviderFailed("retries exhausted")


# ---------------------------------------------------------------- transcribers
class GroqWhisper:
    name = "groq"
    URL = "https://api.groq.com/openai/v1/audio/transcriptions"

    def available(self) -> bool:
        return bool(get_settings().groq_api_key)

    def transcribe(self, audio: Path, language: str) -> TranscriptResult:
        if not self.available():
            raise ProviderUnavailable("no GROQ_API_KEY")
        s = get_settings()
        words: list[Word] = []
        detected = ""
        models = s.chain("groq_stt_model")
        for chunk, offset in media.split_audio(audio, audio.parent):
            content = chunk.read_bytes()
            r = None
            for model in models:  # fall back if a model is retired / unavailable
                data = {"model": model, "response_format": "verbose_json",
                        "timestamp_granularities[]": ["word", "segment"]}
                if language and language != "auto":
                    data["language"] = language
                r = _retry_post(self.URL, headers={"Authorization": f"Bearer {s.groq_api_key}"},
                                data=data, files={"file": (chunk.name, content, "audio/mpeg")})
                if r.status_code in (400, 404) and "model" in r.text.lower() and model != models[-1]:
                    continue
                break
            if r is None or r.status_code != 200:
                raise ProviderFailed(f"Groq STT {r.status_code if r else '-'}: {r.text[:300] if r else ''}")
            j = r.json()
            detected = detected or (j.get("language") or "")
            ws = j.get("words") or []
            if ws:
                words += [(round(w["start"] + offset, 3), round(w["end"] + offset, 3), w["word"].strip())
                          for w in ws if w.get("word", "").strip()]
            else:  # fall back to segments, spread words evenly
                for seg in j.get("segments", []):
                    toks = seg["text"].split()
                    if not toks:
                        continue
                    step = (seg["end"] - seg["start"]) / len(toks)
                    words += [(round(seg["start"] + offset + i * step, 3),
                               round(seg["start"] + offset + (i + 1) * step, 3), t) for i, t in enumerate(toks)]
        return TranscriptResult(words=words, language=_lang_code(detected), source="groq")


class SarvamSTT:
    """Indic languages (Hindi, Tamil, Telugu, Bengali...). Short-audio REST endpoint;
    long files should use their batch API. Enabled when SARVAM_API_KEY is set."""
    name = "sarvam"
    URL = "https://api.sarvam.ai/speech-to-text"
    INDIC = {"hi", "bn", "ta", "te", "mr", "gu", "kn", "ml", "pa", "or", "ur", "as"}

    def available(self) -> bool:
        return bool(get_settings().sarvam_api_key)

    def transcribe(self, audio: Path, language: str) -> TranscriptResult:
        if not self.available():
            raise ProviderUnavailable("no SARVAM_API_KEY")
        if language not in self.INDIC:
            raise ProviderUnavailable("not an Indic language")
        words: list[Word] = []
        for chunk, offset in media.split_audio(audio, audio.parent, chunk_s=25):
            with open(chunk, "rb") as f:
                r = _retry_post(self.URL, headers={"api-subscription-key": get_settings().sarvam_api_key},
                                data={"model": "saarika:v2.5", "language_code": f"{language}-IN",
                                      "with_timestamps": "true"},
                                files={"file": (chunk.name, f.read(), "audio/mpeg")})
            if r.status_code != 200:
                raise ProviderFailed(f"Sarvam {r.status_code}: {r.text[:200]}")
            j = r.json()
            ts = j.get("timestamps") or {}
            toks, starts, ends = ts.get("words") or [], ts.get("start_time_seconds") or [], ts.get("end_time_seconds") or []
            if toks and len(toks) == len(starts):
                for t, a, b in zip(toks, starts, ends):
                    for k, sub in enumerate(t.split()):
                        n = len(t.split())
                        words.append((round(offset + a + (b - a) * k / n, 3), round(offset + a + (b - a) * (k + 1) / n, 3), sub))
            else:
                toks = (j.get("transcript") or "").split()
                d = media.probe(chunk)["duration"] / max(len(toks), 1)
                words += [(round(offset + i * d, 3), round(offset + (i + 1) * d, 3), t) for i, t in enumerate(toks)]
        return TranscriptResult(words=words, language=language, source="sarvam")


_LANG_NAMES = {"english": "en", "hindi": "hi", "tamil": "ta", "telugu": "te", "bengali": "bn", "marathi": "mr",
               "gujarati": "gu", "kannada": "kn", "malayalam": "ml", "punjabi": "pa", "urdu": "ur", "spanish": "es",
               "portuguese": "pt", "french": "fr", "german": "de", "arabic": "ar", "indonesian": "id", "japanese": "ja"}


def _lang_code(name: str) -> str:
    n = (name or "").lower()
    return _LANG_NAMES.get(n, n[:2] if len(n) == 2 else n[:8])


# ---------------------------------------------------------------- clip pickers
def fmt_ts(t: float) -> str:
    t = int(t)
    return f"{t // 3600:d}:{t % 3600 // 60:02d}:{t % 60:02d}" if t >= 3600 else f"{t // 60:d}:{t % 60:02d}"


def parse_ts(v) -> float:
    if isinstance(v, (int, float)):
        return float(v)
    parts = [float(p) for p in str(v).strip().split(":")]
    out = 0.0
    for p in parts:
        out = out * 60 + p
    return out


def transcript_lines(words: list[Word], every: float = 8.0) -> list[str]:
    lines, cur, t0 = [], [], None
    for s, e, w in words:
        if t0 is None:
            t0 = s
        cur.append(w)
        if e - t0 >= every and re.search(r"[.!?।]$", w) or e - t0 >= every * 2:
            lines.append(f"[{fmt_ts(t0)}] {' '.join(cur)}")
            cur, t0 = [], None
    if cur:
        lines.append(f"[{fmt_ts(t0)}] {' '.join(cur)}")
    return lines


SYSTEM = """You are a top short-form video editor (TikTok, Reels, Shorts) who finds viral moments in long videos.
Pick self-contained moments that start with a strong hook, deliver one clear idea/payoff, and end cleanly.
Prefer: surprising claims, strong opinions, emotional stories, practical tips, funny moments, quotable lines.
Avoid: intros, sponsor reads, greetings, moments that need earlier context.
Return ONLY JSON: {"clips":[{"start":"m:ss","end":"m:ss","title":"...","hook":"...","reason":"...","score":0-100,
"hashtags":["#tag"],"caption":"...","keywords":["word"]}]}
- start/end MUST be timestamps that appear in the transcript; duration within the requested range.
- title: punchy, <= 60 chars, in the video's language (Hinglish stays Hinglish).
- hook: on-screen text for the first 3 seconds, <= 8 words.
- reason: one sentence on why it will perform.
- score: honest virality estimate (most clips 55-85; reserve 90+ for exceptional).
- caption: a ready-to-post social caption (1-2 lines) + 3-5 hashtags in hashtags[].
- keywords: 2-5 single words from the clip that deserve a highlight color in captions."""


def llm_available() -> bool:
    return bool(get_settings().effective_llm_key)


def llm_json(system: str, user: str, temperature: float = 0.5) -> dict:
    """One JSON-mode chat call to the configured OpenAI-compatible LLM, with model fallback."""
    s = get_settings()
    if not s.effective_llm_key:
        raise ProviderUnavailable("no LLM key")
    url = f"{s.llm_base_url.rstrip('/')}/chat/completions"
    headers = {"Authorization": f"Bearer {s.effective_llm_key}"}
    models = s.chain("llm_model")
    r = None
    for model in models:
        body = {"model": model, "temperature": temperature, "response_format": {"type": "json_object"},
                "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}]}
        r = _retry_post(url, headers=headers, json=body)
        if r.status_code == 400 and "response_format" in r.text:
            body.pop("response_format")
            r = _retry_post(url, headers=headers, json=body)
        if r.status_code in (400, 404) and "model" in r.text.lower() and model != models[-1]:
            continue
        break
    if r is None or r.status_code != 200:
        raise ProviderFailed(f"LLM {r.status_code if r else '-'}: {r.text[:300] if r else ''}")
    content = r.json()["choices"][0]["message"]["content"] or ""
    m = re.search(r"\{.*\}", content, re.S)
    try:
        return json.loads(m.group(0) if m else content)
    except Exception as e:
        raise ProviderFailed(f"LLM returned invalid JSON: {content[:200]}") from e


class LLMPicker:
    """Any OpenAI-compatible chat endpoint (Groq by default)."""
    name = "llm"
    CHUNK_CHARS = 14000  # keeps each request under free-tier TPM limits

    def available(self) -> bool:
        return bool(get_settings().effective_llm_key)

    def _ask(self, transcript: str, meta: Meta, opts: dict, n: int) -> list[dict]:
        s = get_settings()
        lo, hi = LENGTHS.get(opts.get("clip_length", "auto"), LENGTHS["auto"])
        user = (f"Video title: {meta.title}\nChannel: {meta.channel}\nGenre: {opts.get('genre') or 'auto'}\n"
                f"Clip duration: {lo}-{hi} seconds\nFind up to {n} clips.\n")
        if opts.get("prompt"):
            user += f"Creator's instruction (highest priority): {opts['prompt']}\n"
        user += f"Transcript:\n{transcript}"
        return llm_json(SYSTEM, user, 0.4).get("clips", [])

    def pick(self, words: list[Word], meta: Meta, opts: dict) -> list[ClipSuggestion]:
        if not self.available():
            raise ProviderUnavailable("no LLM key")
        lines = transcript_lines(words)
        chunks, cur = [], ""
        for ln in lines:
            if len(cur) + len(ln) > self.CHUNK_CHARS and cur:
                chunks.append(cur)
                cur = ""
            cur += ln + "\n"
        if cur:
            chunks.append(cur)
        want = int(opts.get("max_clips") or 10)
        per = max(3, -(-want * 2 // max(len(chunks), 1)))
        raw: list[dict] = []
        for c in chunks:
            raw += self._ask(c, meta, opts, per)
        out = []
        for c in raw:
            try:
                out.append(ClipSuggestion(
                    start=parse_ts(c["start"]), end=parse_ts(c["end"]), title=str(c.get("title", ""))[:120],
                    hook=str(c.get("hook", ""))[:120], reason=str(c.get("reason", ""))[:400],
                    score=int(max(0, min(100, float(c.get("score", 60))))),
                    hashtags=[h if h.startswith("#") else f"#{h}" for h in c.get("hashtags", [])][:6],
                    caption=str(c.get("caption", ""))[:500],
                    keywords=[str(k)[:30] for k in (c.get("keywords") or [])][:6]))
            except (KeyError, ValueError, TypeError):
                continue
        if not out:
            raise ProviderFailed("LLM found no usable clips")
        return out


_HOOK_WORDS = re.compile(
    r"\b(secret|mistake|never|always|why|how|truth|actually|crazy|insane|best|worst|money|million|lakh|crore|"
    r"nobody|everyone|stop|must|important|problem|story|first|biggest|kabhi|sach|paisa|galti)\b", re.I)


class HeuristicPicker:
    """Free, offline fallback: ranks sentence windows by pace, hooks and punctuation."""
    name = "heuristic"

    def available(self) -> bool:
        return True

    def pick(self, words: list[Word], meta: Meta, opts: dict) -> list[ClipSuggestion]:
        if not words:
            raise ProviderFailed("no transcript")
        lo, hi = LENGTHS.get(opts.get("clip_length", "auto"), LENGTHS["auto"])
        target = min(max((lo + hi) / 2, lo), hi)
        # sentence starts
        starts = [0] + [i + 1 for i, w in enumerate(words[:-1]) if re.search(r"[.!?।]$", w[2])
                        or words[i + 1][0] - w[1] > 0.7]
        cands = []
        for si in starts:
            s0 = words[si][0]
            ei = si
            while ei + 1 < len(words) and words[ei + 1][1] - s0 <= hi:
                ei += 1
                if words[ei][1] - s0 >= target and re.search(r"[.!?।]$", words[ei][2]):
                    break
            dur = words[ei][1] - s0
            if dur < lo:
                continue
            text = " ".join(w[2] for w in words[si:ei + 1])
            pace = (ei - si + 1) / max(dur, 1)
            first = " ".join(w[2] for w in words[si:si + 15])
            sc = 40 + min(pace, 4) * 6 + 8 * len(_HOOK_WORDS.findall(first)) + 2 * len(_HOOK_WORDS.findall(text))
            sc += 6 * text.count("?") + 4 * text.count("!") + (6 if re.search(r"\d", first) else 0)
            cands.append((min(int(sc), 95), s0, words[ei][1], text))
        cands.sort(reverse=True)
        chosen: list[tuple] = []
        for c in cands:
            if all(c[2] <= o[1] or c[1] >= o[2] for o in chosen):
                chosen.append(c)
            if len(chosen) >= int(opts.get("max_clips") or 10):
                break
        out = []
        for sc, a, b, text in chosen:
            first_sentence = re.split(r"(?<=[.!?।])\s", text)[0]
            title = (first_sentence[:57] + "…") if len(first_sentence) > 60 else first_sentence
            out.append(ClipSuggestion(start=a, end=b, title=title, hook=" ".join(text.split()[:7]),
                                      reason="Fast-paced, self-contained segment with hook words.",
                                      score=sc, hashtags=["#shorts", "#viral"], caption=title))
        if not out:
            raise ProviderFailed("video too short for the chosen clip length")
        return out


# ---------------------------------------------------------------- mocks (tests/dev)
class MockTranscriber:
    name = "mock"

    def available(self) -> bool:
        return True

    def transcribe(self, audio: Path, language: str) -> TranscriptResult:
        dur = media.probe(audio)["duration"]
        text = ("Here is the biggest mistake people make with money. Nobody tells you this secret. "
                "You must start investing early because time is the real multiplier. "
                "Why does this work? Because compounding is insane over twenty years! ").split()
        words, t, i = [], 0.0, 0
        while t + 0.4 < dur:
            words.append((round(t, 2), round(t + 0.35, 2), text[i % len(text)]))
            t += 0.4
            i += 1
        return TranscriptResult(words=words, language="en", source="mock")


# ---------------------------------------------------------------- creative helpers (LLM)
LANG_NAMES = {"en": "English", "hi": "Hindi (Devanagari)", "hinglish": "Hinglish (Hindi in Roman script)",
              "ta": "Tamil", "te": "Telugu", "bn": "Bengali", "mr": "Marathi", "gu": "Gujarati", "kn": "Kannada",
              "ml": "Malayalam", "pa": "Punjabi", "ur": "Urdu", "es": "Spanish", "pt": "Portuguese", "fr": "French",
              "de": "German", "ar": "Arabic", "id": "Indonesian"}


def translate_lines(lines: list[str], lang: str) -> list[str]:
    target = LANG_NAMES.get(lang, lang)
    res = llm_json("You translate short-video captions. Keep meaning, tone and slang natural for social media. "
                   'Return JSON {"lines": [...]} with exactly one translated line per input line, same order.',
                   f"Target language: {target}\nLines:\n" + json.dumps(lines, ensure_ascii=False), 0.2)
    out = [str(x) for x in res.get("lines", [])]
    if len(out) != len(lines):
        raise ProviderFailed("translation returned a different number of lines")
    return out


def hook_ideas(text: str, title: str, lang: str) -> list[str]:
    res = llm_json("You write scroll-stopping on-screen hooks for short videos: max 8 words, curiosity, no "
                   'clickbait lies. Return JSON {"hooks": ["...", "...", "..."]}.',
                   f"Language: {LANG_NAMES.get(lang, 'same as transcript')}\nTitle: {title}\nTranscript:\n{text[:4000]}",
                   0.8)
    return [str(h)[:80] for h in res.get("hooks", [])][:5]


def cover_texts(text: str, title: str, lang: str) -> list[str]:
    res = llm_json("You write thumbnail/cover text like top YouTubers: 2-4 BIG words, emotional, curiosity-driven "
                   '(e.g. "I WAS WRONG", "3 MONEY MISTAKES"). Return JSON {"texts": [5 options]}.',
                   f"Language: {LANG_NAMES.get(lang, 'same as transcript')}\nTitle: {title}\nTranscript:\n{text[:3000]}",
                   0.9)
    return [str(t)[:40] for t in res.get("texts", [])][:5]


def repurpose_pack(lines: list[str], title: str, lang: str) -> dict:
    transcript = "\n".join(lines)[:24000]
    return llm_json(
        "You are a content strategist. From a long video transcript (lines start with [m:ss]) produce JSON with: "
        '"chapters": [{"t":"m:ss","title":"..."}] (5-12, first at 0:00), '
        '"seo_title": "...", "seo_description": "...(150-300 words, with chapters list)", "tags": ["..."], '
        '"linkedin_post": "...", "x_thread": ["tweet1", "..."] (4-8 tweets), '
        '"blog_outline": "markdown outline", "quotes": ["best quotable lines", ...] (5-8). '
        "Write in the video's language.",
        f"Title: {title}\nLanguage: {LANG_NAMES.get(lang, 'auto')}\nTranscript:\n{transcript}", 0.5)
