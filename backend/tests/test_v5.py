"""v5: animated emoji, audio diarization + voice-face linking, AI dubbing, auto-posting."""
import itertools
from datetime import datetime, timedelta, timezone

import numpy as np

from app import worker
from app.engine import emoji, media, reframe
from app.engine.diarize import SR, Turn, diarize_local

from .conftest import signup
from .test_flow import file_of, ready_project


# ------------------------------------------------------------------ emoji
def test_emoji_keywords_and_png(tmp_path):
    assert emoji.emoji_for("Money!") == "💰" and emoji.emoji_for("investing") == "📈" and emoji.emoji_for("the") is None
    words = [(i * 0.5, i * 0.5 + 0.4, w) for i, w in enumerate("so money is a secret and fire money money".split())]
    plan = emoji.plan_emojis(words, 10, min_gap=1.0)
    assert plan[0]["t"] >= 0.8 and all(b["t"] - a["t"] >= 1.0 for a, b in zip(plan, plan[1:]))
    if emoji.available():
        from PIL import Image

        im = Image.open(emoji.emoji_png("🔥", tmp_path / "f.png"))
        assert im.mode == "RGBA" and im.width > 50 and len(set(im.convert("RGB").getdata())) > 20  # colour, not mono


# ------------------------------------------------------------------ diarization
def _voice(rng, f0, formants, dur):
    t = np.arange(int(dur * SR)) / SR
    vib = f0 * (1 + 0.03 * np.sin(2 * np.pi * 5 * t) + 0.05 * np.sin(2 * np.pi * 0.7 * t))
    ph = 2 * np.pi * np.cumsum(vib) / SR
    x = sum((1 / k) * np.sin(k * ph) * sum(np.exp(-((k * f0 - F) / 120) ** 2) for F in formants) for k in range(1, 40))
    env = (0.5 + 0.5 * np.sin(2 * np.pi * 4 * t + rng.uniform(0, 6))) ** 2
    return (x * env + 0.003 * rng.standard_normal(len(t))).astype(np.float32)


VOICES = [(115, [700, 1200, 2600]), (225, [400, 2300, 3000]), (160, [550, 1700, 2500])]


def _conversation(n_speakers, seed=1):
    rng = np.random.default_rng(seed)
    segs, truth, pos = [], [], 0.0
    for i in range(12):
        spk = i % n_speakers
        d = rng.uniform(2.5, 5)
        segs.append(_voice(rng, *VOICES[spk], d))
        truth.append((pos, spk, d))
        pos += d
    x = np.concatenate(segs)
    return x / np.abs(x).max() / 2, truth


def _accuracy(turns, truth, n):
    found = sorted({t.speaker for t in turns})
    best = 0.0
    for perm in itertools.permutations(range(max(len(found), n))):
        ok = tot = 0
        for a, s, d in truth:
            for tt in np.arange(a + 0.5, a + d - 0.5, 0.25):
                sp = next((tr.speaker for tr in turns if tr.t0 <= tt < tr.t1), None)
                tot += 1
                ok += sp is not None and sp < len(perm) and perm[sp] == s
        best = max(best, ok / tot)
    return best


def test_diarization_counts_and_separates_voices():
    for n in (1, 2, 3):
        x, truth = _conversation(n)
        turns = diarize_local(x)
        assert len({t.speaker for t in turns}) == n, (n, turns[:5])
        assert _accuracy(turns, truth, n) >= 0.9


def test_voice_face_linking_and_off_camera():
    crop = 1080 * 9 / 16 / 1920

    def track(tid, cx, talk):
        t = reframe.Track(id=tid)
        for i in range(120):
            t.frames[i] = reframe.Face(cx - 0.06, 0.3, 0.12, 0.2)
            t.motion[i] = 0.6 if i in talk else 0.05
        return t

    a_talks = set(range(0, 36)) | set(range(72, 108))
    sc = reframe.Scan(fps=6, n=120, width=1920, height=1080, tracks=[track(0, 0.25, a_talks), track(1, 0.75, set(range(36, 72)))],
                      cuts=[0], energy=np.full(120, 0.5))
    sc.turns = [Turn(0, 6, 0), Turn(6, 12, 1), Turn(12, 18, 0), Turn(18, 20, 2)]  # voice 2 is off camera
    sc.voice_to_track = reframe.link_voices(sc)
    assert sc.voice_to_track == {0: 0, 1: 1}
    spk = reframe.active_speakers(sc)
    assert spk[10] == 0 and spk[50] == 1 and spk[80] == 0 and spk[115] == reframe.OFF_CAMERA
    segs = reframe.plan(sc, crop, "auto")
    assert sc.stats["voices"] == 3 and sc.stats["voices_linked"] == 2 and sc.stats["off_camera"] >= 1.5
    # while the off-camera voice talks the camera frames the group, not one face
    seg = [s for s in segs if s.kind == "crop"][-1]
    assert abs(seg.x_at(19.5 - seg.t0, 6) - 0.5) < 0.12


# ------------------------------------------------------------------ dubbing + emoji export
def test_dub_and_emoji_export(client):
    h = signup(client, "dub@test.dev")
    p = ready_project(client, h)
    cid = p["clips"][0]["id"]
    assert client.get("/api/dub/voices?lang=hi", headers=h).json()["provider"] == "mock"
    assert client.post(f"/api/clips/{cid}/dub", headers=h, json={"lang": "hi"}).status_code == 402  # trial
    assert client.post("/api/billing/checkout", json={"plan": "starter"}, headers=h).json()["activated"]

    r = client.post(f"/api/clips/{cid}/dub", headers=h, json={"lang": "hi", "voice": "demo-m", "mode": "duck"})
    assert r.status_code == 200 and r.json()["clip"]["dub"]["status"] == "running"
    worker.drain()
    c = client.get(f"/api/clips/{cid}", headers=h).json()["clip"]
    d = c["dub"]
    assert d["status"] == "done", d
    assert d["url"] and d["words"] and d["lines"] and c["edits"]["dub_on"] and c["edits"]["dub_lang"] == "hi"
    dub_len = media.probe(file_of(d["url"]))["duration"]
    assert abs(dub_len - c["duration"]) < 0.6

    r = client.post(f"/api/clips/{cid}/emojis/suggest", headers=h)
    assert r.status_code == 200 and r.json()["clip"]["edits"]["emoji_on"]
    client.patch(f"/api/clips/{cid}", headers=h, json={"edits": {"remove_fillers": True, "emojis": [
        {"t": 1.0, "e": "🔥", "word": "x"}, {"t": 4.0, "e": "💰", "word": "y"}]}})
    assert client.post(f"/api/clips/{cid}/export", headers=h).status_code == 200
    worker.drain()
    c = client.get(f"/api/clips/{cid}", headers=h).json()["clip"]
    assert c["export_status"] == "done", c
    info = media.probe(file_of(c["video_url"]))
    assert info["has_audio"] and info["duration"] > 3

    # trimming after dubbing marks the dub stale (export falls back to the original audio)
    client.patch(f"/api/clips/{cid}", headers=h, json={"start": c["start"] + 1})
    assert client.get(f"/api/clips/{cid}", headers=h).json()["clip"]["dub"]["stale"] is True


# ------------------------------------------------------------------ auto-posting
def test_auto_posting_demo_account_and_scheduler(client):
    h = signup(client, "post@test.dev")
    p = ready_project(client, h)
    clips = p["clips"]
    conns = client.get("/api/connections", headers=h).json()
    assert conns["demo"] and {x["id"] for x in conns["publishers"]} >= {"youtube", "meta", "tiktok", "linkedin", "x"}
    assert client.post("/api/connections/youtube/start", headers=h, json={}).status_code == 503  # no app configured
    r = client.post("/api/connections/demo", headers=h, json={"platform": "instagram"})
    assert r.status_code == 200 and r.json()["connections"][0]["via"] == "mock"

    # schedule: instagram is connected (auto), linkedin is not (reminder)
    at = (datetime.now(timezone.utc) + timedelta(hours=2)).isoformat()
    posts = client.post("/api/calendar", headers=h, json={"clip_id": clips[0]["id"], "platforms": ["instagram", "linkedin"],
                                                          "at": at}).json()["posts"]
    ig = next(x for x in posts if x["platform"] == "instagram")
    li = next(x for x in posts if x["platform"] == "linkedin")
    assert ig["auto"] and not li["auto"]
    assert client.post(f"/api/calendar/{li['id']}/publish", headers=h).status_code == 409

    # publish now: exports the clip first, then posts
    assert client.post(f"/api/calendar/{ig['id']}/publish", headers=h).status_code == 200
    worker.drain()
    post = client.get(f"/api/post/{ig['id']}", headers=h).json()["post"]
    assert post["status"] == "posted" and post["publish_status"] == "published" and post["post_url"].startswith("https://example.com/")
    c = client.get(f"/api/clips/{clips[0]['id']}", headers=h).json()["clip"]
    assert c["status"] == "posted" and c["export_status"] == "done" and c["stats"]["url"] == post["post_url"]

    # the minute scheduler publishes due auto posts
    past = (datetime.now(timezone.utc) - timedelta(minutes=1)).isoformat()
    sp = client.post("/api/calendar", headers=h, json={"clip_id": clips[1]["id"], "platforms": ["instagram"], "at": past}).json()["posts"][0]
    assert sp["auto"]
    assert worker.run_reminders() >= 1
    worker.drain()
    assert client.get(f"/api/post/{sp['id']}", headers=h).json()["post"]["publish_status"] == "published"

    # disconnect: planned posts fall back to reminders
    sp2 = client.post("/api/calendar", headers=h, json={"clip_id": clips[1]["id"], "platforms": ["instagram"], "at": at}).json()["posts"][0]
    cid = client.get("/api/connections", headers=h).json()["connections"][0]["id"]
    assert client.delete(f"/api/connections/{cid}", headers=h).status_code == 200
    assert client.get(f"/api/post/{sp2['id']}", headers=h).json()["post"]["auto"] is False


def test_oauth_callback_rejects_bad_state(client):
    r = client.get("/api/connections/callback/youtube?code=x&state=nope", follow_redirects=False)
    assert r.status_code == 302 and "error=expired" in r.headers["location"]


def test_token_encryption_roundtrip():
    from app.crypto import seal, unseal

    blob = seal({"access_token": "secret-123"})
    assert "secret-123" not in blob and unseal(blob)["access_token"] == "secret-123" and unseal("garbage") == {}


class _Resp:
    def __init__(self, status=200, json=None, headers=None, content=b"{}"):
        self.status_code, self._json, self.headers = status, json, headers or {}
        self.content = content if json is None else b"x"
        self.text = str(json)

    def json(self):
        return self._json if self._json is not None else {}


def test_youtube_and_postiz_publishers(monkeypatch, tmp_path):
    import httpx

    from app.providers import publish as pubmod

    video = tmp_path / "v.mp4"
    video.write_bytes(b"0" * 1000)
    calls = []

    def fake_post(url, **kw):
        calls.append(("POST", url, kw))
        if "youtube/v3/videos" in url:
            assert kw["headers"]["X-Upload-Content-Length"] == "1000" and "#Shorts" in kw["json"]["snippet"]["title"]
            return _Resp(200, {}, {"location": "https://upload.example/abc"})
        if url.endswith("/upload"):
            return _Resp(200, {"id": "f1", "path": "https://cdn/x.mp4"})
        if url.endswith("/posts"):
            assert kw["json"]["posts"][0]["integration"]["id"] == "ch1"
            return _Resp(200, [{"postId": "p9", "integration": "ch1"}])
        raise AssertionError(url)

    def fake_put(url, **kw):
        calls.append(("PUT", url, kw))
        return _Resp(200, {"id": "VID123"})

    def fake_get(url, **kw):
        assert url.endswith("/integrations")
        return _Resp(200, [{"id": "ch1", "identifier": "instagram-standalone", "name": "brand"},
                           {"id": "ch2", "identifier": "mastodon", "name": "skip me"}])

    monkeypatch.setattr(httpx, "post", fake_post)
    monkeypatch.setattr(httpx, "put", fake_put)
    monkeypatch.setattr(httpx, "get", fake_get)
    res = pubmod.YouTubePublisher().publish({"access_token": "t"}, {}, video, "", "caption", "My clip")
    assert res.url == "https://youtube.com/shorts/VID123"
    chans = pubmod.PostizPublisher().channels("key-123456", "https://postiz.example/api/public/v1")
    assert [c.platform for c in chans] == ["instagram"]
    res = pubmod.PostizPublisher().publish(chans[0].tokens, chans[0].meta, video, "", "hello", "t")
    assert res.external_id == "p9"
