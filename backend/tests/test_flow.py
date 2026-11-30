"""End-to-end API flow with mock providers (no network)."""
from app import worker
from app.engine import media
from app.storage import get_storage

from .conftest import SAMPLE, signup


def ready_project(client, h, url="https://youtu.be/dQw4w9WgXcQ", extra=None, **opts):
    body = {"url": url, "options": {"clip_length": "short", **opts}, **(extra or {})}
    r = client.post("/api/projects/link", json=body, headers=h)
    assert r.status_code == 200, r.text
    pid = r.json()["project"]["id"]
    worker.drain()
    p = client.get(f"/api/projects/{pid}", headers=h).json()["project"]
    assert p["status"] == "ready", p
    return p


def file_of(url):
    return get_storage().path(url.split("/api/files/")[1].split("?")[0])


def test_otp_auth(client):
    r = client.post("/api/auth/otp/start", json={"email": "x@mailinator.com"})
    assert r.status_code == 422
    r = client.post("/api/auth/otp/start", json={"email": "otp@test.dev"})
    code = r.json()["dev_code"]
    assert client.post("/api/auth/otp/verify", json={"email": "otp@test.dev", "code": "000000" if code != "000000" else "111111"}).status_code == 400
    r = client.post("/api/auth/otp/verify", json={"email": "otp@test.dev", "code": code})
    assert r.status_code == 200 and r.json()["usage"]["videos_left"] == 2 and r.json()["workspaces"]
    # code is single-use
    assert client.post("/api/auth/otp/verify", json={"email": "otp@test.dev", "code": code}).status_code == 400


def test_link_flow_export_and_quota(client):
    h = signup(client, "a@test.dev")
    assert client.post("/api/projects/link", json={"url": "not a link"}, headers=h).status_code == 422
    p = ready_project(client, h)
    clip = p["clips"][0]
    assert p["title"].startswith("Demo video") and 10 <= clip["duration"] <= 35

    r = client.patch(f"/api/clips/{clip['id']}", headers=h,
                     json={"title": "My title", "edits": {"template": "beast", "layout": "center", "remove_fillers": True}})
    assert r.status_code == 200 and r.json()["clip"]["title"] == "My title"
    assert client.patch(f"/api/clips/{clip['id']}", headers=h, json={"edits": {"template": "nope"}}).status_code == 422
    assert client.post(f"/api/clips/{clip['id']}/export", headers=h).status_code == 200
    worker.drain()
    c = client.get(f"/api/clips/{clip['id']}", headers=h).json()
    assert c["clip"]["export_status"] == "done", c["clip"]
    assert c["words"] and "strong_fillers" in c and c["clip"]["export_expires_at"]
    url = c["clip"]["video_url"]
    assert client.get(url).status_code == 200
    assert client.get(url, headers={"Range": "bytes=0-99"}).status_code == 206
    info = media.probe(file_of(url))
    assert (info["width"], info["height"]) == (720, 1280) and info["has_audio"]
    # media token = files of that workspace only; never API access
    tok = url.split("token=")[1]
    assert client.get(f"/api/projects?token={tok}").status_code == 401
    h2 = signup(client, "b@test.dev")
    assert client.get(url.split("?")[0], headers=h2).status_code == 404

    r = client.patch(f"/api/clips/{clip['id']}", headers=h, json={"start": clip["start"] + 1})
    assert r.json()["clip"]["export_status"] == "outdated"
    ids = [c["id"] for c in p["clips"]]
    r = client.post("/api/clips/export-batch", headers=h, json={"clip_ids": ids[1:]})
    assert r.status_code == 200
    if len(ids) > 3:
        assert r.json()["errors"] and "exports" in r.json()["errors"][0]["message"]
    worker.drain()

    ready_project(client, h)
    r = client.post("/api/projects/link", json={"url": "https://youtu.be/dQw4w9WgXcQ"}, headers=h)
    assert r.status_code == 402 and r.json()["code"] == "trial_exhausted"

    r = client.post("/api/billing/checkout", json={"plan": "starter"}, headers=h)
    assert r.status_code == 200 and r.json()["activated"], r.text
    pays = client.get("/api/billing/payments", headers=h).json()["payments"]
    assert pays and pays[0]["invoice_no"].startswith("INV-")
    assert "Tax invoice" in client.get(f"/api/billing/invoice/{pays[0]['id']}", headers=h).text
    p3 = ready_project(client, h)
    cid = p3["clips"][0]["id"]
    client.post(f"/api/clips/{cid}/export", headers=h)
    worker.drain()
    c = client.get(f"/api/clips/{cid}", headers=h).json()["clip"]
    info = media.probe(file_of(c["video_url"]))
    assert (info["width"], info["height"]) == (1080, 1920)
    assert client.get(f"/api/clips/{cid}/captions.srt", headers=h).text.startswith("1\n")
    assert client.get(f"/api/projects/{p3['id']}/zip", headers=h).status_code == 200
    notes = client.get("/api/notifications", headers=h).json()["notifications"]
    assert any(n["kind"] == "project_ready" for n in notes) and any(n["kind"] == "export_ready" for n in notes)


def test_upload_flow_and_editor_tools(client):
    h = signup(client, "u@test.dev")
    uid = client.post("/api/uploads", headers=h).json()["upload_id"]
    data, off = SAMPLE.read_bytes(), 0
    while off < len(data):
        part = data[off:off + 400_000]
        final = off + len(part) >= len(data)
        r = client.put(f"/api/uploads/{uid}?offset={off}&final={str(final).lower()}", content=part, headers=h)
        off = r.json()["offset"]
    r = client.post("/api/projects/upload", headers=h, json={"upload_id": uid, "filename": "My Podcast.mp4",
                                                             "options": {"clip_length": "short", "aspect": "1:1"}})
    assert r.status_code == 200, r.text
    pid = r.json()["project"]["id"]
    worker.drain()
    p = client.get(f"/api/projects/{pid}", headers=h).json()["project"]
    assert p["status"] == "ready" and p["title"] == "My Podcast"
    assert client.get(p["thumbnail_url"]).status_code == 200
    clip = p["clips"][0]
    ed = client.get(f"/api/clips/{clip['id']}", headers=h).json()
    assert ed["preview"]["url"]  # uploads are previewable immediately
    fr = client.get(f"/api/clips/{clip['id']}/frames", headers=h)
    assert fr.status_code == 200 and fr.json()["frames"]
    img = client.get(f"/api/clips/{clip['id']}/frame?t=1&w=360", headers=h)
    assert img.status_code == 200 and img.headers["content-type"] == "image/jpeg"
    r = client.post(f"/api/clips/{clip['id']}/cover", headers=h, files={"tall": ("c.jpg", img.content, "image/jpeg")},
                    data={"text": "3 MISTAKES"})
    assert r.status_code == 200 and r.json()["clip"]["cover"]["url"]
    s = clip["start"]
    r = client.patch(f"/api/clips/{clip['id']}", headers=h, json={"edits": {
        "layout": "fit", "cuts": [[s + 1, s + 2]], "cover_in_video": True,
        "captions": [[s, s + 1, "Edited"]], "progress_bar": {"on": True, "color": "#FF0000"}}})
    assert r.status_code == 200 and r.json()["cuts"]
    client.post(f"/api/clips/{clip['id']}/export", headers=h)
    worker.drain()
    c = client.get(f"/api/clips/{clip['id']}", headers=h).json()["clip"]
    assert c["export_status"] == "done", c
    info = media.probe(file_of(c["video_url"]))
    assert (info["width"], info["height"]) == (720, 720)
    assert abs(info["duration"] - (clip["duration"] - 1 + 0.3)) < 0.6  # 1 s cut + 0.3 s cover
    assert client.delete(f"/api/projects/{pid}", headers=h).status_code == 200
    assert not file_of(c["video_url"]).exists()
