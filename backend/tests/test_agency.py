"""Agency workflow, brand kits, review portal, calendar, referrals, coupons, owner console."""
from datetime import datetime, timedelta, timezone

from app import worker
from app.db import SessionLocal
from app.models import ScheduledPost

from .conftest import signup
from .test_flow import file_of, ready_project


def test_agency_end_to_end(client):
    owner = signup(client, "agency@test.dev", "Asha")
    ws = client.post("/api/workspaces", json={"name": "Spark Agency"}, headers=owner).json()["workspace"]
    H = {**owner, "X-Workspace": ws["id"]}
    # clients need the Agency plan
    r = client.post("/api/clients", json={"name": "Acme"}, headers=H)
    assert r.status_code == 402
    assert client.post("/api/billing/checkout", json={"plan": "agency"}, headers=H).json()["activated"]
    cl = client.post("/api/clients", json={"name": "Acme", "color": "#ff5500", "monthly_video_limit": 2,
                                           "contact_email": "boss@acme.dev"}, headers=H).json()["client"]
    kits = client.get("/api/brand-kits", headers=H).json()["kits"]
    kit = next(k for k in kits if k["client_id"] == cl["id"])
    # brand kit: logo + colors + CTA + progress bar
    import subprocess
    import tempfile
    from pathlib import Path

    logo = Path(tempfile.mkdtemp()) / "logo.png"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=c=orange:s=200x80", "-frames:v", "1", str(logo)],
                   check=True)
    r = client.post(f"/api/brand-kits/{kit['id']}/asset?kind=logo", headers=H,
                    files={"file": ("logo.png", logo.read_bytes(), "image/png")})
    assert r.status_code == 200 and r.json()["kit"]["logo"]["url"]
    r = client.patch(f"/api/brand-kits/{kit['id']}", headers=H, json={
        "colors": {"highlight": "#00E5FF"}, "cta": {"text": "Follow @acme"}, "progress_bar": {"on": True, "color": "#ff5500"}})
    assert r.json()["kit"]["cta"]["text"] == "Follow @acme"

    # teammate
    inv = client.post("/api/workspace/invites", json={"email": "ed@test.dev", "role": "editor"}, headers=H).json()
    ed = signup(client, "ed@test.dev", "Ed")
    assert client.get(f"/api/invites/{inv['token']}").json()["workspace"] == "Spark Agency"
    assert client.post(f"/api/invites/{inv['token']}/accept", headers=ed).status_code == 200
    E = {**ed, "X-Workspace": ws["id"]}
    assert client.post("/api/clients", json={"name": "Nope"}, headers=E).status_code == 403  # editors can't

    # editor creates a branded project for the client
    p = ready_project(client, E, extra={"client_id": cl["id"]})
    assert p["client_id"] == cl["id"] and p["brand_kit_id"] == kit["id"]
    clip = p["clips"][0]
    client.post(f"/api/clips/{clip['id']}/export", headers=E)
    worker.drain()
    c = client.get(f"/api/clips/{clip['id']}", headers=E).json()["clip"]
    assert c["export_status"] == "done" and file_of(c["video_url"]).exists()
    # client monthly limit
    ready_project(client, E, extra={"client_id": cl["id"]})
    r = client.post("/api/projects/link", json={"url": "https://youtu.be/dQw4w9WgXcQ", "client_id": cl["id"]}, headers=E)
    assert r.status_code == 402 and r.json()["code"] == "client_limit"
    # bulk create (no client)
    r = client.post("/api/projects/bulk", headers=H, json={"urls": ["https://youtu.be/aaaaaaaaaaa", "https://youtu.be/bbbbbbbbbbb", "junk"]})
    assert r.status_code == 200 and len(r.json()["projects"]) == 2
    worker.drain()

    # send to client review -> portal -> request changes -> approve
    client.patch(f"/api/clips/{clip['id']}", headers=E, json={"status": "review"})
    portal = client.get(f"/api/review/{cl['review_token']}").json()
    assert portal["client"]["name"] == "Acme" and portal["clips"][0]["id"] == clip["id"]
    assert client.get(portal["clips"][0]["video_url"]).status_code == 200  # guests can watch
    r = client.post(f"/api/review/{cl['review_token']}/clips/{clip['id']}/changes", json={"name": "Boss", "text": "Shorter please", "t": 3})
    assert r.json()["status"] == "changes"
    r = client.post(f"/api/review/{cl['review_token']}/clips/{clip['id']}/approve", json={"name": "Boss"})
    assert r.json()["status"] == "approved"
    ed_payload = client.get(f"/api/clips/{clip['id']}", headers=E).json()
    assert ed_payload["comments"] and ed_payload["comments"][0]["is_client"]
    assert any(c["id"] == clip["id"] for c in client.get("/api/board", headers=H).json()["clips"])
    acts = client.get("/api/activity", headers=H).json()["activity"]
    assert any("approved" in a["verb"] for a in acts)

    # calendar: schedule, reminder fires, post kit, mark posted, iCal
    at = (datetime.now(timezone.utc) + timedelta(minutes=1)).isoformat()
    r = client.post("/api/calendar", headers=E, json={"clip_id": clip["id"], "platforms": ["instagram", "youtube"], "at": at})
    assert r.status_code == 200 and len(r.json()["posts"]) == 2
    post_id = r.json()["posts"][0]["id"]
    db = SessionLocal()
    sp = db.get(ScheduledPost, post_id)
    sp.at = datetime.now(timezone.utc) - timedelta(seconds=5)
    db.commit()
    db.close()
    assert worker.run_reminders() >= 1
    kit_r = client.get(f"/api/post/{post_id}", headers=E).json()
    assert kit_r["post"]["status"] == "reminded" and kit_r["clip"]["video_url"]
    r = client.patch(f"/api/calendar/{post_id}", headers=E, json={"status": "posted", "post_url": "https://instagram.com/p/x"})
    assert r.json()["post"]["status"] == "posted"
    cal = client.get("/api/calendar", headers=E).json()
    ical = client.get(cal["ical_url"].split("8000")[-1] if "8000" in cal["ical_url"] else "/api/ical/" + cal["ical_url"].split("/api/ical/")[1])
    assert ical.status_code == 200 and "BEGIN:VEVENT" in ical.text
    # white label
    assert client.patch("/api/workspace", headers=H, json={"white_label": {"name": "Spark Studio"}}).status_code == 200
    assert client.get(f"/api/review/{cl['review_token']}").json()["agency"]["name"] == "Spark Studio"


def test_referral_coupons_admin(client):
    ref_user = signup(client, "referrer@test.dev")
    code = client.get("/api/auth/me", headers=ref_user).json()["user"]["ref_code"]
    # same-IP referrals don't count (abuse guard) — testclient uses one IP, so expect no bonus
    new = signup(client, "friend@test.dev", ref=code)
    assert client.get("/api/auth/me", headers=new).json()["usage"]["bonus_videos"] == 0

    admin = signup(client, "admin@test.dev")
    assert client.get("/api/admin/overview", headers=ref_user).status_code == 403
    ov = client.get("/api/admin/overview", headers=admin).json()
    assert ov["users"] >= 3 and len(ov["series"]) == 14
    assert client.post("/api/admin/coupons", headers=admin, json={"code": "LAUNCH50", "kind": "percent", "value": 50}).status_code == 200
    assert client.post("/api/admin/coupons", headers=admin, json={"code": "GIFT5", "kind": "videos", "value": 5}).status_code == 200
    q = client.post("/api/billing/quote", headers=ref_user, json={"plan": "pro", "coupon": "launch50"}).json()
    assert q["total_paise"] == 49950 and q["discount_paise"] == 49950
    r = client.post("/api/billing/redeem", headers=ref_user, json={"code": "GIFT5"})
    assert r.json()["usage"]["videos_left"] == 7
    assert client.post("/api/billing/redeem", headers=ref_user, json={"code": "GIFT5"}).status_code == 422
    # live provider switch + validation
    assert client.put("/api/admin/settings", headers=admin, json={"key": "providers", "value": {"clip_pickers": "nope"}}).status_code == 422
    assert client.put("/api/admin/settings", headers=admin, json={"key": "banner", "value": {"text": "Diwali sale", "tone": "promo"}}).status_code == 200
    assert client.get("/api/config").json()["banner"]["text"] == "Diwali sale"
    users = client.get("/api/admin/users?q=referrer", headers=admin).json()["users"]
    uid = users[0]["id"]
    assert client.post(f"/api/admin/users/{uid}/action", headers=admin, json={"action": "grant", "plan": "pro"}).status_code == 200
    assert client.get("/api/auth/me", headers=ref_user).json()["usage"]["plan"]["id"] == "pro"
    imp = client.post(f"/api/admin/users/{uid}/action", headers=admin, json={"action": "impersonate"}).json()
    assert client.get("/api/auth/me", headers={"Authorization": f"Bearer {imp['token']}"}).json()["user"]["email"] == "referrer@test.dev"
    assert any(a["action"] == "user.impersonate" for a in client.get("/api/admin/audit", headers=admin).json()["items"])
    p = ready_project(client, ref_user)
    assert client.post("/api/admin/takedown", headers=admin, json={"video": p["video_id"], "reason": "DMCA"}).json()["removed"] >= 1
    assert client.post("/api/feedback", headers=ref_user, json={"score": 9, "text": "love it"}).status_code == 200
    assert client.get("/api/admin/feedback", headers=admin).json()["nps"] == 100
    r = client.post("/api/admin/broadcast", headers=admin, json={"segment": "all", "title": "New feature"})
    assert r.json()["sent"] >= 3
    # account deletion
    assert client.delete("/api/auth/me", headers=new).status_code == 200
    assert client.get("/api/auth/me", headers=new).status_code == 401


def test_dashboard_batch_bulk_zip(client):
    from datetime import datetime, timedelta, timezone

    h = signup(client, "dash@test.dev", "Dee")
    p = ready_project(client, h)
    ids = [c["id"] for c in p["clips"]]
    me = client.get("/api/auth/me", headers=h).json()["user"]["id"]
    r = client.post("/api/clips/bulk", headers=h, json={"clip_ids": ids, "status": "review", "assignee_id": me})
    assert r.json()["updated"] == len(ids)
    d = client.get("/api/dashboard", headers=h).json()
    assert d["counts"]["review"] == len(ids) and len(d["review_queue"]) == len(ids) and d["my_tasks"]
    assert client.get("/api/board?assignee=me", headers=h).json()["clips"]
    t0 = datetime.now(timezone.utc) + timedelta(days=1)
    items = [{"clip_id": cid, "at": (t0 + timedelta(days=i)).isoformat()} for i, cid in enumerate(ids)]
    r = client.post("/api/calendar/batch", headers=h, json={"items": items, "platforms": ["instagram", "youtube"]})
    assert r.json()["created"] == 2 * len(ids)
    assert len(client.get("/api/dashboard", headers=h).json()["upcoming"]) == min(12, 2 * len(ids))
    assert client.post("/api/clips/zip", headers=h, json={"clip_ids": ids}).status_code == 404  # nothing exported
    client.post(f"/api/clips/{ids[0]}/export", headers=h)
    worker.drain()
    z = client.post("/api/clips/zip", headers=h, json={"clip_ids": ids})
    assert z.status_code == 200 and z.content[:2] == b"PK"
