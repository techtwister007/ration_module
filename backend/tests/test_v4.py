"""v4: multi-signal clip scoring, LLM judge, AI director reframing, b-roll, performance loop."""
import numpy as np

from app import scoring, worker
from app.engine import media, reframe
from app.providers.base import ClipSuggestion

from .conftest import signup
from .test_flow import file_of, ready_project

WORDS = [(i * 0.5, i * 0.5 + 0.4, w) for i, w in enumerate(
    ("so um the biggest secret nobody tells you about money is simple. you must start early. "
     "compounding is insane! that is the whole trick. now let me tell you about my cat. "
     "my cat likes boxes and naps all day. that is all about my cat. "
     "here is why most people stay broke forever: they never track spending. track it daily.").split())]


def test_signals_audience_and_energy():
    sig = scoring.Signals(heatmap=[(i, i + 1, 0.2) for i in range(60)] + [(60, 61, 1.0)],
                          energy=[0.2] * 30 + [0.9, 0.1, 0.95, 0.2] + [0.2] * 30)
    assert sig.audience(55, 65) > 7 and sig.audience(0, 10) < 1
    assert sig.loudness(28, 36) > sig.loudness(0, 10)
    assert scoring.Signals().audience(0, 10) is None
    back = scoring.Signals.from_json(sig.to_json())
    assert back.heatmap[-1] == (60, 61, 1.0)


def test_refine_judge_combine_mmr(monkeypatch):
    c = ClipSuggestion(start=0.0, end=12.0, title="t", score=60)
    scoring.refine(c, WORDS, 5, 30)
    assert c.start == 1.0  # dropped "so um"
    c2 = ClipSuggestion(start=0.0, end=20.0, title="t", score=60)
    scoring.refine(c2, WORDS, 5, 30, start_at="the biggest secret nobody", end_after="compounding is insane!")
    assert c2.start == 1.0 and abs(c2.end - (18 * 0.5 + 0.4 + 0.2)) < 0.01

    seen = {}

    def fake_llm(system, user, temperature=0.5):
        seen["user"] = user
        return {"ratings": [{"id": 1, "hook": 9, "standalone": 8, "payoff": 9, "emotion": 7, "share": 8,
                             "title": "The money secret", "hook_text": "Nobody tells you this", "verdict": "Strong"},
                            {"id": 2, "hook": 2, "standalone": 3, "payoff": 2, "emotion": 2, "share": 1}]}

    monkeypatch.setattr(scoring, "llm_json", fake_llm)
    a = ClipSuggestion(start=1.0, end=9.0, title="a", score=60)
    b = ClipSuggestion(start=20.0, end=33.0, title="b", score=60)
    r = scoring.judge([a, b], WORDS, "Money", "en", {"liked": ['{"title":"x"}'], "disliked": []}, "money tips")
    assert "LIKED/PERFORMED" in seen["user"] and "money tips" in seen["user"]
    sig = scoring.Signals(heatmap=[(i, i + 1, 1.0 if 2 <= i <= 8 else 0.1) for i in range(60)])
    ba, bb = scoring.combine(a, WORDS, sig, r[1]), scoring.combine(b, WORDS, sig, r[2])
    assert ba["score"] > 80 > 55 > bb["score"]
    assert ba["hook"] == 9 and ba["audience"] > 6 and "Most replayed" in ba["tags"] and ba["verdict"] == "Strong"

    # MMR: two near-identical clips about money + one about cats -> money + cat
    m1 = ClipSuggestion(start=1.0, end=12.0, title="m1", score=90)
    m2 = ClipSuggestion(start=1.5, end=12.5, title="m2", score=88)
    cat = ClipSuggestion(start=26.0, end=40.0, title="cat", score=70)
    picked = scoring.mmr([m1, m2, cat], WORDS, 2)
    assert [p.title for p in picked] == ["m1", "cat"]


def test_peak_candidates():
    sig = scoring.Signals(heatmap=[(i, i + 1, 1.0 if i == 30 else 0.1) for i in range(60)])
    cands = scoring.peak_candidates(sig, WORDS, 10, 20)
    assert cands and cands[0].start < 30 < cands[0].end


def _scan(n=120, fps=6.0, faces=None, energy=None):
    return reframe.Scan(fps=fps, n=n, width=1920, height=1080, tracks=faces or [], cuts=[0],
                        energy=np.array(energy if energy is not None else [0.5] * n))


def _track(tid, cx, talk_frames, n=120, w=0.12):
    t = reframe.Track(id=tid)
    for i in range(n):
        t.frames[i] = reframe.Face(cx - w / 2, 0.3, w, 0.2)
        t.motion[i] = 0.9 if i in talk_frames else 0.02
    return t


def test_director_speaker_cuts_split_and_fit():
    crop = 1080 * 9 / 16 / 1920  # 0.316
    # two people far apart, taking turns every ~4 s -> cuts between them (no split: turns are slow)
    a = _track(0, 0.25, set(range(0, 24)) | set(range(48, 72)) | set(range(96, 120)))
    b = _track(1, 0.75, set(range(24, 48)) | set(range(72, 96)))
    sc = _scan(faces=[a, b])
    spk = reframe.active_speakers(sc)
    assert spk[10] == 0 and spk[35] == 1 and spk[60] == 0
    segs = reframe.plan(sc, crop, "track")
    assert all(s.kind == "crop" for s in segs)
    xs = [x for s in segs for x in s.xs]
    assert min(xs) >= crop / 2 - 1e-6 and max(xs) <= 1 - crop / 2 + 1e-6
    assert abs(segs[0].x_at(1.0, 6) - 0.25) < 0.05 and abs(segs[0].x_at(5.0, 6) - 0.75) < 0.05
    assert segs[0].jumps, "speaker change should be a cut, not a pan"

    # rapid back-and-forth (every ~2 s) -> split screen in auto mode
    fast_a = set(i for i in range(120) if (i // 12) % 2 == 0)
    sc2 = _scan(faces=[_track(0, 0.2, fast_a), _track(1, 0.8, set(range(120)) - fast_a)])
    segs2 = reframe.plan(sc2, crop, "auto")
    assert any(s.kind == "split" for s in segs2)
    # silence -> nobody is trading lines -> no split
    sc3 = _scan(faces=sc2.tracks, energy=[0.0] * 120)
    assert all(s.kind != "split" for s in reframe.plan(sc3, crop, "auto"))

    # no faces at all (slides / screen recording) -> fit in auto, centre crop in track mode
    assert reframe.plan(_scan(), crop, "auto")[0].kind == "fit"
    assert reframe.plan(_scan(), crop, "track")[0].kind == "crop"

    # one person drifting slowly -> smooth follow (no jumps, bounded speed)
    t = reframe.Track(id=0)
    for i in range(120):
        t.frames[i] = reframe.Face(0.3 + i * 0.003, 0.3, 0.1, 0.2)
        t.motion[i] = 0.5
    seg = reframe.plan(_scan(faces=[t]), crop, "auto")[0]
    steps = np.abs(np.diff(seg.xs))
    assert not seg.jumps[1:] and steps.max() <= crop * 0.8 / 6 + 1e-6 and seg.xs[-1] > seg.xs[0] + 0.15


def test_runs_absorbs_short_blips():
    runs = reframe._runs(["crop"] * 20 + ["split"] * 3 + ["crop"] * 20, 6)
    assert runs == [(0, 43, "crop")]


def test_ai_breakdown_broll_and_performance(client, monkeypatch):
    h = signup(client, "v4@test.dev")
    p = ready_project(client, h)
    clip = p["clips"][0]
    ai = clip["ai"]
    assert {"score", "text", "tags"} <= set(ai) and ai["score"] == clip["score"]
    assert any("audience" in c["ai"] for c in p["clips"])  # mock "most replayed" heatmap was used
    scores = [c["score"] for c in p["clips"]]
    assert scores == sorted(scores, reverse=True)

    # b-roll: suggest (keyword fallback, no LLM key) -> export with cutaways
    client.patch(f"/api/clips/{clip['id']}", headers=h, json={"edits": {"keywords": ["money", "secret"]}})
    r = client.post(f"/api/clips/{clip['id']}/broll/suggest", headers=h)
    assert r.status_code in (200, 404, 502), r.text
    if r.status_code == 200:
        items = r.json()["broll"]
        assert items and items[0]["pick"]["provider"] == "mock"
        assert client.post(f"/api/clips/{clip['id']}/broll/search", headers=h, json={"query": "city"}).json()["options"]
    client.patch(f"/api/clips/{clip['id']}", headers=h, json={"edits": {"layout": "auto", "broll": [
        {"t": 3.5, "dur": 2, "query": "cash", "on": True,
         "pick": {"id": "mock:cash:0", "url": "mock://0x059669", "provider": "mock"}}]}})
    assert client.post(f"/api/clips/{clip['id']}/export", headers=h).status_code == 200
    worker.drain()
    c = client.get(f"/api/clips/{clip['id']}", headers=h).json()["clip"]
    assert c["export_status"] == "done", c
    assert c["ai"]["reframe"]["segments"][0]["kind"] == "fit"  # test pattern has no faces
    assert media.probe(file_of(c["video_url"]))["height"] == 1280

    # performance: manual stats -> posted, learning loop + analytics
    r = client.post(f"/api/clips/{clip['id']}/stats", headers=h, json={"platform": "instagram", "views": 12000})
    assert r.json()["clip"]["status"] == "posted" and r.json()["clip"]["stats"]["views"] == 12000
    client.patch(f"/api/clips/{p['clips'][1]['id']}", headers=h, json={"liked": False})
    perf = client.get("/api/performance", headers=h).json()
    assert perf["summary"]["measured"] == 1 and perf["summary"]["total_views"] == 12000
    assert client.post("/api/performance/refresh", headers=h).json()["updated"] == 0

    from app.db import SessionLocal
    from app.pipeline import _recent_feedback

    db = SessionLocal()
    try:
        ex = scoring.examples_from(_recent_feedback(db, _ws_of(client, h)))
    finally:
        db.close()
    assert ex["liked"] and ex["disliked"]


def _ws_of(client, h):
    return client.get("/api/auth/me", headers=h).json()["workspace_id"]
