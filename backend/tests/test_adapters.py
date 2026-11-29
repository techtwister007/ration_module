"""Real provider adapters against faked HTTP responses (verifies request shape + parsing)."""
import json
import subprocess

import httpx
import pytest

from app.config import get_settings
from app.providers import ai, youtube
from app.providers.base import Meta, ProviderFailed


class Resp:
    def __init__(self, status=200, data=None, headers=None):
        self.status_code, self._data, self.headers = status, data or {}, headers or {}
        self.text = json.dumps(self._data)

    def json(self):
        return self._data


@pytest.fixture
def keys(monkeypatch):
    s = get_settings()
    monkeypatch.setattr(s, "groq_api_key", "gsk_test")
    monkeypatch.setattr(s, "youtube_api_key", "yt_test")
    return s


def test_youtube_data_api(keys, monkeypatch):
    seen = {}

    def fake_get(url, params=None, timeout=None):
        seen.update(params)
        return Resp(200, {"items": [{"snippet": {"title": "T", "channelTitle": "C", "defaultAudioLanguage": "hi-IN",
                                                 "thumbnails": {"high": {"url": "http://t"}}},
                                     "contentDetails": {"duration": "PT12M5S", "caption": "true"}}]})

    monkeypatch.setattr(httpx, "get", fake_get)
    m = youtube.YouTubeDataAPI().metadata("u", "abcdefghijk")
    assert (m.title, m.duration_s, m.language, m.has_captions) == ("T", 725, "hi", True)
    assert seen["key"] == "yt_test" and seen["id"] == "abcdefghijk"
    monkeypatch.setattr(httpx, "get", lambda *a, **k: Resp(200, {"items": []}))
    with pytest.raises(ProviderFailed):
        youtube.YouTubeDataAPI().metadata("u", "abcdefghijk")


def test_groq_whisper(keys, monkeypatch, tmp_path):
    audio = tmp_path / "a.mp3"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=d=3", str(audio)], check=True)
    calls = []

    def fake_post(url, headers=None, timeout=None, **kw):
        calls.append((url, headers, kw))
        return Resp(200, {"language": "Hindi", "words": [{"word": " नमस्ते", "start": 0.1, "end": 0.5},
                                                         {"word": "दोस्तों", "start": 0.5, "end": 1.0}]})

    monkeypatch.setattr(httpx, "post", fake_post)
    res = ai.GroqWhisper().transcribe(audio, "auto")
    assert res.language == "hi" and [w[2] for w in res.words] == ["नमस्ते", "दोस्तों"]
    url, headers, kw = calls[0]
    assert url.endswith("/audio/transcriptions") and headers["Authorization"] == "Bearer gsk_test"
    assert kw["data"]["response_format"] == "verbose_json" and "language" not in kw["data"]


def test_groq_retries_on_429(keys, monkeypatch, tmp_path):
    audio = tmp_path / "a.mp3"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=d=2", str(audio)], check=True)
    seq = [Resp(429, {}, {"retry-after": "0"}), Resp(200, {"text": "hi there", "segments": [
        {"start": 0, "end": 1, "text": "hi there"}]})]
    monkeypatch.setattr(httpx, "post", lambda *a, **k: seq.pop(0))
    res = ai.GroqWhisper().transcribe(audio, "en")
    assert [w[2] for w in res.words] == ["hi", "there"]


def test_llm_picker(keys, monkeypatch):
    words = [(i * 0.5, i * 0.5 + 0.4, f"w{i}.") for i in range(400)]
    sent = {}

    def fake_post(url, headers=None, timeout=None, json=None, **kw):
        sent.update(json)
        content = '{"clips":[{"start":"0:10","end":"0:40","title":"Great","hook":"Wait for it","reason":"r",' \
                  '"score":88,"hashtags":["money","#tips"],"caption":"c"}]}'
        return Resp(200, {"choices": [{"message": {"content": content}}]})

    monkeypatch.setattr(httpx, "post", fake_post)
    clips = ai.LLMPicker().pick(words, Meta(video_id="x", title="Vid"), {"clip_length": "medium", "prompt": "money"})
    assert clips[0].start == 10 and clips[0].end == 40 and clips[0].score == 88
    assert clips[0].hashtags == ["#money", "#tips"]
    assert sent["model"] == get_settings().chain("llm_model")[0] and "money" in sent["messages"][1]["content"]
    assert sent["response_format"] == {"type": "json_object"}


def test_ytdlp_section_api_exists():
    from yt_dlp.utils import download_range_func

    assert callable(download_range_func(None, [(1, 2)]))


def test_llm_falls_back_when_model_retired(keys, monkeypatch):
    words = [(i * 0.5, i * 0.5 + 0.4, f"w{i}.") for i in range(200)]
    models = []

    def fake_post(url, headers=None, timeout=None, json=None, **kw):
        models.append(json["model"])
        if len(models) == 1:
            return Resp(404, {"error": {"message": "The model `x` has been decommissioned"}})
        return Resp(200, {"choices": [{"message": {"content": '{"clips":[{"start":"0:05","end":"0:35","title":"t"}]}'}}]})

    monkeypatch.setattr(httpx, "post", fake_post)
    clips = ai.LLMPicker().pick(words, Meta(video_id="x"), {})
    assert len(models) == 2 and models[0] != models[1] and clips[0].start == 5
