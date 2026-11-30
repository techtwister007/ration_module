"""Notifications: in-app (DB), Web Push (VAPID, free) and email (Resend, free tier)."""
import base64
import json
import logging
import threading
from html import escape

import httpx

from .config import get_settings
from .db import SessionLocal
from .models import Notification, PushSub, User

log = logging.getLogger("notify")
_vapid: dict | None = None


def vapid_keys() -> dict:
    """{public, private_pem}; generated once into DATA_DIR/vapid.json when not configured."""
    global _vapid
    if _vapid:
        return _vapid
    s = get_settings()
    if s.vapid_public_key and s.vapid_private_key:
        _vapid = {"public": s.vapid_public_key, "private": s.vapid_private_key}
        return _vapid
    f = s.data_dir / "vapid.json"
    if f.exists():
        _vapid = json.loads(f.read_text())
        return _vapid
    try:
        from cryptography.hazmat.primitives import serialization
        from py_vapid import Vapid

        v = Vapid()
        v.generate_keys()
        raw = v.public_key.public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
        pub = base64.urlsafe_b64encode(raw).decode().rstrip("=")
        priv = v.private_pem().decode()
        _vapid = {"public": pub, "private": priv}
        f.write_text(json.dumps(_vapid))
    except Exception as e:  # pragma: no cover - library missing
        log.warning("VAPID unavailable: %s", e)
        _vapid = {"public": "", "private": ""}
    return _vapid


def email_html(title: str, body_html: str, cta_text: str = "", cta_link: str = "", brand: str = "") -> str:
    s = get_settings()
    name = escape(brand or s.app_name)
    button = (f'<a href="{escape(cta_link)}" style="display:inline-block;margin-top:20px;padding:12px 20px;'
              f'background:linear-gradient(135deg,#8b5cf6,#ec4899);color:#fff;border-radius:12px;'
              f'text-decoration:none;font-weight:600">{escape(cta_text)}</a>') if cta_text else ""
    return (f'<div style="font-family:Inter,Arial,sans-serif;background:#f6f5fb;padding:32px">'
            f'<div style="max-width:520px;margin:auto;background:#fff;border-radius:20px;padding:28px;'
            f'box-shadow:0 10px 30px rgba(80,40,160,.08)"><div style="font-weight:800;font-size:18px;'
            f'color:#7c3aed">{name}</div><h1 style="font-size:22px;color:#111;margin:16px 0 8px">{escape(title)}</h1>'
            f'<div style="color:#444;font-size:15px;line-height:1.55">{body_html}</div>{button}</div>'
            f'<p style="text-align:center;color:#999;font-size:12px">{escape(s.company_name)} · '
            f'{escape(s.support_email)}</p></div>')


def send_email(to: str, subject: str, html: str) -> bool:
    s = get_settings()
    if not s.resend_api_key:
        log.info("EMAIL (not sent, no RESEND_API_KEY) to=%s subject=%s", to, subject)
        return False
    try:
        r = httpx.post("https://api.resend.com/emails", timeout=20,
                       headers={"Authorization": f"Bearer {s.resend_api_key}"},
                       json={"from": s.email_from, "to": [to], "subject": subject, "html": html})
        if r.status_code >= 300:
            log.warning("email failed %s %s", r.status_code, r.text[:200])
        return r.status_code < 300
    except httpx.HTTPError as e:
        log.warning("email error %s", e)
        return False


def _push(user_id: str, title: str, body: str, link: str) -> None:
    keys = vapid_keys()
    if not keys.get("private"):
        return
    try:
        from pywebpush import WebPushException, webpush
    except ImportError:  # pragma: no cover
        return
    db = SessionLocal()
    try:
        for sub in db.query(PushSub).filter(PushSub.user_id == user_id).all():
            try:
                webpush({"endpoint": sub.endpoint, "keys": sub.keys},
                        json.dumps({"title": title, "body": body, "url": link or "/"}),
                        vapid_private_key=keys["private"],
                        vapid_claims={"sub": f"mailto:{get_settings().support_email}"}, timeout=10)
            except WebPushException as e:
                if getattr(e, "response", None) is not None and e.response.status_code in (404, 410):
                    db.delete(sub)  # subscription expired
            except Exception as e:  # noqa: BLE001
                log.info("push failed: %s", e)
        db.commit()
    finally:
        db.close()


def notify(user_ids: list[str], kind: str, title: str, body: str = "", link: str = "", *, email: bool = False,
           push: bool = True, cta: str = "Open") -> None:
    """Create in-app notifications now; push + email in a background thread."""
    if not user_ids:
        return
    db = SessionLocal()
    try:
        users = db.query(User).filter(User.id.in_(list(set(user_ids)))).all()
        for u in users:
            db.add(Notification(user_id=u.id, kind=kind, title=title, body=body, link=link))
        db.commit()
        targets = [(u.id, u.email) for u in users]
    finally:
        db.close()

    def work():
        base = get_settings().public_base_url.rstrip("/")
        for uid, addr in targets:
            if push:
                _push(uid, title, body, link)
            if email and addr:
                send_email(addr, title, email_html(title, escape(body), cta, base + link if link else ""))

    threading.Thread(target=work, daemon=True).start()
