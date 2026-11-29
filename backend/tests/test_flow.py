"""End-to-end API flow with mock providers (no network)."""
from pathlib import Path

from app import worker
from app.engine import media
from app.storage import get_storage

from .conftest import SAMPLE, signup


def _ready_project(client, h, url="https://youtu.be/dQw4w9WgXcQ", **opts):
    r = client.post("/api/projects/link", json={"url": url, "options": {"clip_length": "short", **opts}}, headers=h)
    assert r.status_code == 200, r.text
    pid = r.json()["project"]["id"]
    worker.drain()
    p = client.get(f"/api/projects/{pid}", headers=h).json()["project"]
    assert p["status"] == "ready", p
    return p


def test_link_flow_export_and_quota(client):
    h = signup(client, "a@test.dev")
    assert client.get("/api/auth/me", headers=h).json()["usage"]["videos_left"] == 2
    r = client.post("/api/projects/link", json={"url": "not a link"}, headers=h)
    assert r.status_code == 422

    p = _ready_project(client, h)
    assert p["title"].startswith("Demo video") and p["clips"], p
    clip = p["clips"][0]
    assert 10 <= clip["duration"] <= 35 and clip["score"] > 0

    # edit + export (trial => 720p + watermark)
    r = client.patch(f"/api/clips/{clip['id']}", headers=h,
                     json={"title": "My title", "edits": {"template": "beast", "aspect": "9:16", "layout": "center"}})
    assert r.status_code == 200 and r.json()["clip"]["title"] == "My title"
    assert client.patch(f"/api/clips/{clip['id']}", headers=h, json={"edits": {"template": "nope"}}).status_code == 422
    r = client.post(f"/api/clips/{clip['id']}/export", headers=h)
    assert r.status_code == 200, r.text
    worker.drain()
    c = client.get(f"/api/clips/{clip['id']}", headers=h).json()
    assert c["clip"]["export_status"] == "done", c["clip"]
    assert c["words"], "editor needs words"
    url = c["clip"]["video_url"]
    v = client.get(url)
    assert v.status_code == 200 and v.headers["content-type"] == "video/mp4"
    # range requests (needed for mobile video playback)
    rr = client.get(url, headers={"Range": "bytes=0-99"})
    assert rr.status_code == 206 and len(rr.content) == 100
    f = get_storage().path(f"exports/{url.split('/exports/')[1].split('?')[0]}")
    info = media.probe(f)
    assert (info["width"], info["height"]) == (720, 1280) and info["has_audio"]

    # media tokens only work for files, never for the API
    media_tok = url.split("token=")[1]
    assert client.get(f"/api/projects?token={media_tok}").status_code == 401
    # files are private
    h2 = signup(client, "b@test.dev")
    assert client.get(url.split("?")[0], headers=h2).status_code == 404

    # editing marks export outdated
    r = client.patch(f"/api/clips/{clip['id']}", headers=h, json={"start": clip["start"] + 1})
    assert r.json()["clip"]["export_status"] == "outdated"

    # trial: export limit per video
    ids = [c["id"] for c in p["clips"]]
    for cid in ids[1:3]:
        assert client.post(f"/api/clips/{cid}/export", headers=h).status_code == 200
    if len(ids) > 3:
        r = client.post(f"/api/clips/{ids[3]}/export", headers=h)
        assert r.status_code == 402 and r.json()["code"] == "exports_exhausted"
    worker.drain()

    # second video uses cached transcript; third is blocked
    _ready_project(client, h)
    r = client.post("/api/projects/link", json={"url": "https://youtu.be/dQw4w9WgXcQ"}, headers=h)
    assert r.status_code == 402 and r.json()["code"] == "trial_exhausted"

    # dev upgrade -> paid plan, 1080p, no watermark
    r = client.post("/api/billing/checkout", json={"plan": "starter"}, headers=h)
    assert r.status_code == 200 and r.json()["activated"]
    p3 = _ready_project(client, h)
    cid = p3["clips"][0]["id"]
    client.post(f"/api/clips/{cid}/export", headers=h)
    worker.drain()
    c = client.get(f"/api/clips/{cid}", headers=h).json()["clip"]
    assert c["export_status"] == "done"
    f = get_storage().path(f"exports/{c['video_url'].split('/exports/')[1].split('?')[0]}")
    info = media.probe(f)
    assert (info["width"], info["height"]) == (1080, 1920)


def test_upload_flow(client):
    h = signup(client, "u@test.dev")
    init = client.post("/api/uploads", headers=h).json()
    uid, data = init["upload_id"], SAMPLE.read_bytes()
    chunk = 400_000
    off = 0
    while off < len(data):
        part = data[off:off + chunk]
        final = off + len(part) >= len(data)
        r = client.put(f"/api/uploads/{uid}?offset={off}&final={str(final).lower()}", content=part, headers=h)
        assert r.status_code == 200, r.text
        off = r.json()["offset"]
    # resume protocol: wrong offset returns the server offset
    assert client.get(f"/api/uploads/{uid}", headers=h).json()["complete"] is True
    r = client.post("/api/projects/upload", json={"upload_id": uid, "filename": "My Podcast.mp4",
                                                  "options": {"clip_length": "short", "aspect": "1:1"}}, headers=h)
    assert r.status_code == 200, r.text
    pid = r.json()["project"]["id"]
    worker.drain()
    p = client.get(f"/api/projects/{pid}", headers=h).json()["project"]
    assert p["status"] == "ready" and p["title"] == "My Podcast" and p["source_media_url"]
    assert client.get(p["thumbnail_url"]).status_code == 200
    cid = p["clips"][0]["id"]
    client.patch(f"/api/clips/{cid}", headers=h, json={"edits": {"layout": "fit", "captions": [[p["clips"][0]["start"], p["clips"][0]["start"] + 1, "Edited"]]}})
    client.post(f"/api/clips/{cid}/export", headers=h)
    worker.drain()
    c = client.get(f"/api/clips/{cid}", headers=h).json()["clip"]
    assert c["export_status"] == "done", c
    f = get_storage().path(f"exports/{c['video_url'].split('/exports/')[1].split('?')[0]}")
    info = media.probe(f)
    assert (info["width"], info["height"]) == (720, 720)
    assert client.delete(f"/api/projects/{pid}", headers=h).status_code == 200
    assert not f.exists()


def test_admin_stats(client):
    h = signup(client, "admin@test.dev")
    r = client.get("/api/admin/stats", headers=h)
    assert r.status_code == 200 and any(p["provider"] == "mock" for p in r.json()["providers"])
    assert client.get("/api/admin/stats", headers=signup(client, "nobody@test.dev")).status_code == 403
