"""AI editor tools with the LLM mocked + YouTube 360p preview job."""
from app import worker
from app.providers import ai
from app.routers import calendar as cal_router
from app.routers import clips as clips_router

from .conftest import signup
from .test_flow import ready_project


def fake_llm(system, user, temperature=0.5):
    if "translate" in system.lower():
        import json
        lines = json.loads(user.split("Lines:\n", 1)[1])
        return {"lines": [f"अनुवाद {i}" for i, _ in enumerate(lines)]}
    if "hooks" in system.lower():
        return {"hooks": ["Nobody tells you this", "Stop doing this", "The real secret"]}
    if "thumbnail" in system.lower():
        return {"texts": ["I WAS WRONG", "3 MISTAKES", "DON'T DO THIS", "SECRET", "WOW"]}
    if "content strategist" in system.lower():
        return {"chapters": [{"t": "0:00", "title": "Intro"}], "seo_title": "T", "seo_description": "D", "tags": ["a"],
                "linkedin_post": "L", "x_thread": ["1", "2"], "blog_outline": "# B", "quotes": ["Q"]}
    return {"caption": "Platform caption #reels"}


def test_ai_tools_and_preview(client, monkeypatch):
    monkeypatch.setattr(ai, "llm_json", fake_llm)
    monkeypatch.setattr(cal_router, "llm_json", fake_llm)
    for m in (ai, clips_router, cal_router):
        monkeypatch.setattr(m, "llm_available", lambda: True)
    h = signup(client, "ai@test.dev")
    p = ready_project(client, h)
    cid = p["clips"][0]["id"]
    assert len(client.post(f"/api/clips/{cid}/hooks", headers=h).json()["hooks"]) == 3
    assert client.post(f"/api/clips/{cid}/cover-texts", headers=h).json()["texts"][0] == "I WAS WRONG"
    r = client.post(f"/api/clips/{cid}/translate", headers=h, json={"lang": "hi"})
    assert r.status_code == 200 and r.json()["clip"]["edits"]["caption_lang"] == "hi"
    assert r.json()["clip"]["edits"]["captions"][0][2] == "अनुवाद"
    r = client.post("/api/calendar/ai-caption", headers=h, json={"clip_id": cid, "platform": "instagram"})
    assert r.json()["caption"].endswith("#reels")
    assert client.post(f"/api/projects/{p['id']}/repurpose", headers=h).json()["repurpose"]["status"] == "running"
    worker.drain()
    rp = client.get(f"/api/projects/{p['id']}", headers=h).json()["project"]["repurpose"]
    assert rp["status"] == "done" and rp["chapters"][0]["title"] == "Intro"
    # YouTube editor preview (360p section) -> true 9:16 preview + cover frames
    assert client.get(f"/api/clips/{cid}/frames", headers=h).status_code == 409
    assert client.post(f"/api/clips/{cid}/preview", headers=h).json()["preview_status"] == "queued"
    worker.drain()
    ed = client.get(f"/api/clips/{cid}", headers=h).json()
    assert ed["clip"]["preview_status"] == "ready" and ed["preview"]["url"]
    assert client.get(ed["preview"]["url"]).status_code == 200
    assert client.get(f"/api/clips/{cid}/frames", headers=h).json()["frames"]
    assert client.post("/api/push/subscribe", headers=h, json={"endpoint": "https://push.example/1", "keys": {"p256dh": "x", "auth": "y"}}).status_code == 200
    assert client.get("/api/push/key").json()["public_key"]
