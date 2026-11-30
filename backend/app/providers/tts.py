"""Text-to-speech adapters for AI dubbing. Tried in order of TTS_PROVIDERS; each one says which
languages it speaks. Sarvam = Indian languages (cheap, natural), ElevenLabs = most natural +
voice cloning ("dub in my own voice"), OpenAI-compatible = good multilingual, Edge = free."""
import base64
import hashlib
from pathlib import Path

import httpx

from ..config import get_settings
from ..engine import media
from .base import ProviderFailed, ProviderUnavailable

INDIC = {"hi", "bn", "ta", "te", "mr", "gu", "kn", "ml", "pa", "od", "en"}


class SarvamTTS:
    name = "sarvam"
    URL = "https://api.sarvam.ai/text-to-speech"
    VOICES = {"female": ["anushka", "manisha", "vidya", "arya"], "male": ["abhilash", "karun", "hitesh"]}

    def available(self) -> bool:
        return bool(get_settings().sarvam_api_key)

    def supports(self, lang: str) -> bool:
        return lang in INDIC or lang == "hinglish"

    def voices(self, lang: str) -> list[dict]:
        return [{"id": v, "name": v.title(), "gender": g} for g, vs in self.VOICES.items() for v in vs]

    def synth(self, text: str, lang: str, voice: str, out: Path) -> Path:
        if not self.available():
            raise ProviderUnavailable("no SARVAM_API_KEY")
        code = "hi" if lang == "hinglish" else lang
        r = httpx.post(self.URL, timeout=60, headers={"api-subscription-key": get_settings().sarvam_api_key},
                       json={"inputs": [text[:1500]], "target_language_code": f"{code}-IN", "model": "bulbul:v2",
                             "speaker": voice or "anushka", "enable_preprocessing": True})
        if r.status_code != 200:
            raise ProviderFailed(f"Sarvam TTS {r.status_code}: {r.text[:200]}")
        out.write_bytes(base64.b64decode(r.json()["audios"][0]))
        return out


class ElevenLabsTTS:
    name = "elevenlabs"
    API = "https://api.elevenlabs.io/v1"
    DEFAULT = "21m00Tcm4TlvDq8ikWAM"  # "Rachel" premade voice

    def available(self) -> bool:
        return bool(get_settings().elevenlabs_api_key)

    def supports(self, lang: str) -> bool:
        return True  # eleven_multilingual_v2: 29 languages incl. Hindi, Tamil

    def _h(self) -> dict:
        return {"xi-api-key": get_settings().elevenlabs_api_key}

    def voices(self, lang: str) -> list[dict]:
        r = httpx.get(f"{self.API}/voices", headers=self._h(), timeout=20)
        if r.status_code != 200:
            raise ProviderFailed(f"ElevenLabs {r.status_code}")
        return [{"id": v["voice_id"], "name": v["name"], "gender": (v.get("labels") or {}).get("gender", "")}
                for v in r.json().get("voices", [])][:30]

    def clone(self, sample: Path, name: str) -> str:
        """Instant voice clone from ~30-60 s of the speaker (the creator's own voice)."""
        with open(sample, "rb") as f:
            r = httpx.post(f"{self.API}/voices/add", headers=self._h(), timeout=120,
                           data={"name": name[:60], "description": "ClipKaro dubbing voice"},
                           files={"files": (sample.name, f.read(), "audio/mpeg")})
        if r.status_code != 200:
            raise ProviderFailed(f"ElevenLabs clone {r.status_code}: {r.text[:200]}")
        return r.json()["voice_id"]

    def synth(self, text: str, lang: str, voice: str, out: Path) -> Path:
        if not self.available():
            raise ProviderUnavailable("no ELEVENLABS_API_KEY")
        r = httpx.post(f"{self.API}/text-to-speech/{voice or self.DEFAULT}", headers=self._h(), timeout=120,
                       params={"output_format": "mp3_44100_128"},
                       json={"text": text[:2500], "model_id": "eleven_multilingual_v2",
                             "voice_settings": {"stability": 0.45, "similarity_boost": 0.8, "style": 0.3}})
        if r.status_code != 200:
            raise ProviderFailed(f"ElevenLabs TTS {r.status_code}: {r.text[:200]}")
        out.write_bytes(r.content)
        return out


class OpenAITTS:
    """Any OpenAI-compatible /audio/speech endpoint (OpenAI gpt-4o-mini-tts by default)."""
    name = "openai"

    def available(self) -> bool:
        return bool(get_settings().openai_tts_key)

    def supports(self, lang: str) -> bool:
        return True

    def voices(self, lang: str) -> list[dict]:
        return [{"id": v, "name": v.title(), "gender": g} for v, g in
                [("alloy", ""), ("nova", "female"), ("shimmer", "female"), ("echo", "male"), ("onyx", "male"), ("sage", "")]]

    def synth(self, text: str, lang: str, voice: str, out: Path) -> Path:
        s = get_settings()
        if not self.available():
            raise ProviderUnavailable("no OPENAI_TTS_KEY")
        r = httpx.post(f"{s.openai_tts_url.rstrip('/')}/audio/speech", timeout=120,
                       headers={"Authorization": f"Bearer {s.openai_tts_key}"},
                       json={"model": s.openai_tts_model, "voice": voice or "alloy", "input": text[:4000],
                             "response_format": "mp3"})
        if r.status_code != 200:
            raise ProviderFailed(f"TTS {r.status_code}: {r.text[:200]}")
        out.write_bytes(r.content)
        return out


class EdgeTTS:
    """Free Microsoft Edge read-aloud voices (`pip install edge-tts`). Unofficial: fine for testing."""
    name = "edge"
    VOICES = {"hi": ("hi-IN-SwaraNeural", "hi-IN-MadhurNeural"), "en": ("en-IN-NeerjaNeural", "en-IN-PrabhatNeural"),
              "ta": ("ta-IN-PallaviNeural", "ta-IN-ValluvarNeural"), "te": ("te-IN-ShrutiNeural", "te-IN-MohanNeural"),
              "bn": ("bn-IN-TanishaaNeural", "bn-IN-BashkarNeural"), "mr": ("mr-IN-AarohiNeural", "mr-IN-ManoharNeural"),
              "gu": ("gu-IN-DhwaniNeural", "gu-IN-NiranjanNeural"), "kn": ("kn-IN-SapnaNeural", "kn-IN-GaganNeural"),
              "ml": ("ml-IN-SobhanaNeural", "ml-IN-MidhunNeural"), "ur": ("ur-IN-GulNeural", "ur-IN-SalmanNeural"),
              "es": ("es-ES-ElviraNeural", "es-ES-AlvaroNeural"), "fr": ("fr-FR-DeniseNeural", "fr-FR-HenriNeural"),
              "de": ("de-DE-KatjaNeural", "de-DE-ConradNeural"), "pt": ("pt-BR-FranciscaNeural", "pt-BR-AntonioNeural"),
              "ar": ("ar-SA-ZariyahNeural", "ar-SA-HamedNeural"), "id": ("id-ID-GadisNeural", "id-ID-ArdiNeural")}

    def available(self) -> bool:
        try:
            import edge_tts  # noqa: F401
        except ImportError:
            return False
        return True

    def supports(self, lang: str) -> bool:
        return (("hi" if lang == "hinglish" else lang) in self.VOICES)

    def voices(self, lang: str) -> list[dict]:
        f, m = self.VOICES.get("hi" if lang == "hinglish" else lang, self.VOICES["en"])
        return [{"id": f, "name": f.split("-")[2].replace("Neural", ""), "gender": "female"},
                {"id": m, "name": m.split("-")[2].replace("Neural", ""), "gender": "male"}]

    def synth(self, text: str, lang: str, voice: str, out: Path) -> Path:
        import asyncio

        import edge_tts

        v = voice if voice and "Neural" in voice else self.voices(lang)[0]["id"]
        asyncio.run(edge_tts.Communicate(text, v).save(str(out)))
        return out


class MockTTS:
    """Offline dev/test voice: a pitched hum whose length follows the text (~14 characters/second)."""
    name = "mock"

    def available(self) -> bool:
        return True

    def supports(self, lang: str) -> bool:
        return True

    def voices(self, lang: str) -> list[dict]:
        return [{"id": "demo-f", "name": "Demo (female)", "gender": "female"},
                {"id": "demo-m", "name": "Demo (male)", "gender": "male"}]

    def synth(self, text: str, lang: str, voice: str, out: Path) -> Path:
        dur = max(len(text) / 14, 0.6)
        f = 220 if voice != "demo-m" else 130
        media.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i",
                   f"sine=frequency={f}:sample_rate=24000:duration={dur:.2f}", "-af",
                   "volume=0.35,tremolo=f=4:d=0.7", str(out)])
        return out


def cache_key(*parts: str) -> str:
    return hashlib.sha1("|".join(parts).encode()).hexdigest()[:24]
