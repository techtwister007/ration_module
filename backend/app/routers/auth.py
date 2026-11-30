"""Auth (email OTP + Google), profile, notifications, push, feedback, account deletion/export."""
import hashlib
import hmac
import io
import json
import secrets
import time
import zipfile
from datetime import datetime, timedelta, timezone

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import delete, func, select, update
from sqlalchemy.orm import Session

from .. import store
from ..auth import current_user, make_token
from ..config import get_settings
from ..db import get_db
from ..deps import Ctx, get_ctx, personal_workspace, user_workspaces
from ..models import Feedback, Member, Notification, OtpCode, Project, PushSub, User, Workspace
from ..notify import email_html, send_email, vapid_keys
from ..plans import usage_summary
from ..serializers import user_out

router = APIRouter(prefix="/api", tags=["auth"])

DISPOSABLE = {"mailinator.com", "10minutemail.com", "guerrillamail.com", "tempmail.com", "yopmail.com",
              "trashmail.com", "getnada.com", "temp-mail.org", "sharklasers.com", "dispostable.com"}


def _ip(request: Request) -> str:
    return (request.headers.get("cf-connecting-ip") or request.headers.get("x-forwarded-for", "").split(",")[0].strip()
            or (request.client.host if request.client else ""))


def _hash(code: str, email: str) -> str:
    return hmac.new(get_settings().secret_key.encode(), f"{email}:{code}".encode(), hashlib.sha256).hexdigest()


def _is_admin(email: str) -> bool:
    return email.lower() in [e.strip().lower() for e in get_settings().admin_emails.split(",") if e.strip()]


def session_payload(db: Session, u: User, ws: Workspace | None = None) -> dict:
    ws = ws or personal_workspace(db, u)
    unread = db.scalar(select(func.count()).select_from(Notification).where(
        Notification.user_id == u.id, Notification.read.is_(False))) or 0
    return {"user": user_out(u), "workspaces": user_workspaces(db, u), "workspace_id": ws.id,
            "usage": usage_summary(db, ws), "unread": unread, "banner": store.get("banner", {})}


# ------------------------------------------------------------------ OTP login / signup
class OtpStart(BaseModel):
    email: EmailStr


class OtpVerify(BaseModel):
    email: EmailStr
    code: str = Field(min_length=4, max_length=8)
    name: str = Field(default="", max_length=120)
    ref: str = Field(default="", max_length=16)


_ip_signups: dict[str, list[float]] = {}


@router.post("/auth/otp/start")
def otp_start(body: OtpStart, request: Request, db: Session = Depends(get_db)):
    email = body.email.lower()
    if email.split("@")[1] in DISPOSABLE:
        raise HTTPException(422, "Please use a real email address.")
    now = datetime.now(timezone.utc)
    row = db.get(OtpCode, email)
    code = f"{secrets.randbelow(10 ** 6):06d}"
    if row:
        created = row.created_at if row.created_at.tzinfo else row.created_at.replace(tzinfo=timezone.utc)
        if now - created < timedelta(hours=1) and row.sent_count >= 5:
            raise HTTPException(429, "Too many codes requested. Try again in an hour.")
        if now - created >= timedelta(hours=1):
            row.sent_count, row.created_at = 0, now
        row.code_hash, row.expires_at, row.attempts = _hash(code, email), now + timedelta(minutes=10), 0
        row.sent_count += 1
    else:
        db.add(OtpCode(email=email, code_hash=_hash(code, email), expires_at=now + timedelta(minutes=10)))
    db.commit()
    s = get_settings()
    sent = send_email(email, f"{code} is your {s.app_name} code", email_html(
        "Your sign-in code", f'<div style="font-size:34px;letter-spacing:8px;font-weight:800;color:#111">{code}</div>'
        f"<p>It expires in 10 minutes. If you didn't ask for it, ignore this email.</p>"))
    out = {"ok": True, "sent": sent}
    if s.env == "dev":
        out["dev_code"] = code  # local testing without an email provider
    return out


@router.post("/auth/otp/verify")
def otp_verify(body: OtpVerify, request: Request, db: Session = Depends(get_db)):
    email = body.email.lower()
    row = db.get(OtpCode, email)
    now = datetime.now(timezone.utc)
    if not row:
        raise HTTPException(400, "Request a new code.")
    exp = row.expires_at if row.expires_at.tzinfo else row.expires_at.replace(tzinfo=timezone.utc)
    if row.attempts >= 5 or exp < now:
        raise HTTPException(400, "Code expired. Request a new one.")
    if not hmac.compare_digest(row.code_hash, _hash(body.code.strip(), email)):
        row.attempts += 1
        db.commit()
        raise HTTPException(400, "Wrong code. Check your email and try again.")
    db.delete(row)
    u = db.scalar(select(User).where(User.email == email))
    if not u:
        ip = _ip(request)
        s = get_settings()
        if s.env != "dev":
            hits = [t for t in _ip_signups.get(ip, []) if time.time() - t < 86400]
            if len(hits) >= s.signups_per_ip_per_day:
                raise HTTPException(429, "Too many accounts created from this network today.")
            _ip_signups[ip] = hits + [time.time()]
        u = User(email=email, name=body.name or email.split("@")[0].replace(".", " ").title(),
                 email_verified=True, is_admin=_is_admin(email), signup_ip=ip)
        db.add(u)
        db.flush()
        ws = personal_workspace(db, u)
        if body.ref:
            referrer = db.scalar(select(User).where(User.ref_code == body.ref))
            if referrer and referrer.id != u.id and referrer.signup_ip != ip:
                u.referred_by = referrer.id
                bonus = s.referral_bonus_videos
                ws.bonus_videos += bonus
                rws = personal_workspace(db, referrer)
                rws.bonus_videos += bonus
                from ..notify import notify

                db.commit()
                notify([referrer.id], "referral", f"🎁 You earned {bonus} free video",
                       f"{u.name} joined with your invite link.", "/account")
    else:
        u.email_verified = True
        if _is_admin(email):
            u.is_admin = True
    db.commit()
    return {"token": make_token(u.id), **session_payload(db, u)}


class GoogleIn(BaseModel):
    credential: str
    ref: str = ""


@router.post("/auth/google")
def google(body: GoogleIn, request: Request, db: Session = Depends(get_db)):
    cid = get_settings().google_client_id
    if not cid:
        raise HTTPException(400, "Google sign-in is not configured")
    r = httpx.get("https://oauth2.googleapis.com/tokeninfo", params={"id_token": body.credential}, timeout=15)
    data = r.json() if r.status_code == 200 else {}
    if data.get("aud") != cid or data.get("email_verified") not in ("true", True):
        raise HTTPException(401, "Google sign-in failed")
    email = data["email"].lower()
    u = db.scalar(select(User).where((User.google_sub == data["sub"]) | (User.email == email)))
    if not u:
        u = User(email=email, name=data.get("name", ""), google_sub=data["sub"], email_verified=True,
                 is_admin=_is_admin(email), signup_ip=_ip(request))
        db.add(u)
        db.flush()
    elif not u.google_sub:
        u.google_sub = data["sub"]
    db.commit()
    return {"token": make_token(u.id), **session_payload(db, u)}


@router.post("/auth/refresh")
def refresh(user: User = Depends(current_user)):
    return {"token": make_token(user.id)}


@router.get("/auth/me")
def me(ctx: Ctx = Depends(get_ctx)):
    ctx.user.last_seen_at = datetime.now(timezone.utc)
    ctx.db.commit()
    return session_payload(ctx.db, ctx.user, ctx.ws) | {"role": ctx.role}


class MeIn(BaseModel):
    name: str | None = Field(default=None, max_length=120)
    prefs: dict | None = None


@router.patch("/auth/me")
def update_me(body: MeIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    if body.name is not None:
        user.name = body.name.strip()[:120]
    if body.prefs is not None:
        user.prefs = {**(user.prefs or {}), **body.prefs}
    db.commit()
    return {"user": user_out(user)}


@router.get("/auth/export")
def export_data(user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Download all personal data (DPDP / GDPR style)."""
    buf = io.BytesIO()
    projects = db.scalars(select(Project).where(Project.user_id == user.id)).all()
    data = {"user": user_out(user), "projects": [
        {"id": p.id, "title": p.title, "source": p.source_url, "created_at": p.created_at.isoformat(),
         "clips": [{"title": c.title, "start": c.start, "end": c.end, "caption": c.caption_text} for c in p.clips]}
        for p in projects]}
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("my-data.json", json.dumps(data, indent=2, ensure_ascii=False))
    buf.seek(0)
    return StreamingResponse(buf, media_type="application/zip",
                             headers={"Content-Disposition": 'attachment; filename="my-data.zip"'})


@router.delete("/auth/me")
def delete_me(user: User = Depends(current_user), db: Session = Depends(get_db)):
    from ..pipeline import cleanup_workspace_files

    owned = db.scalars(select(Workspace).where(Workspace.owner_id == user.id)).all()
    for ws in owned:
        cleanup_workspace_files(ws.id)
        db.delete(ws)
    db.execute(delete(Member).where(Member.user_id == user.id))
    db.execute(delete(Notification).where(Notification.user_id == user.id))
    db.execute(delete(PushSub).where(PushSub.user_id == user.id))
    db.delete(user)
    db.commit()
    return {"ok": True}


# ------------------------------------------------------------------ notifications + push + feedback
@router.get("/notifications")
def notifications(user: User = Depends(current_user), db: Session = Depends(get_db)):
    rows = db.scalars(select(Notification).where(Notification.user_id == user.id)
                      .order_by(Notification.created_at.desc()).limit(50)).all()
    return {"notifications": [{"id": n.id, "kind": n.kind, "title": n.title, "body": n.body, "link": n.link,
                               "read": n.read, "created_at": n.created_at.isoformat()} for n in rows]}


@router.post("/notifications/read")
def mark_read(user: User = Depends(current_user), db: Session = Depends(get_db)):
    db.execute(update(Notification).where(Notification.user_id == user.id).values(read=True))
    db.commit()
    return {"ok": True}


@router.get("/push/key")
def push_key():
    return {"public_key": vapid_keys().get("public", "")}


class PushIn(BaseModel):
    endpoint: str
    keys: dict


@router.post("/push/subscribe")
def push_subscribe(body: PushIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    sub = db.get(PushSub, body.endpoint)
    if sub:
        sub.user_id, sub.keys = user.id, body.keys
    else:
        db.add(PushSub(endpoint=body.endpoint, user_id=user.id, keys=body.keys))
    db.commit()
    return {"ok": True}


class FeedbackIn(BaseModel):
    score: int | None = Field(default=None, ge=0, le=10)
    text: str = Field(default="", max_length=2000)


@router.post("/feedback")
def feedback(body: FeedbackIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    db.add(Feedback(user_id=user.id, score=body.score, text=body.text))
    user.prefs = {**(user.prefs or {}), "nps_done": True}
    db.commit()
    return {"ok": True}


@router.get("/config")
def public_config():
    s = get_settings()
    return {"app_name": s.app_name, "google_client_id": s.google_client_id, "payment_provider": s.payment_provider,
            "razorpay_key_id": s.razorpay_key_id, "dev": s.env == "dev", "support_email": s.support_email,
            "company_name": s.company_name, "company_address": s.company_address,
            "referral_bonus_videos": s.referral_bonus_videos, "banner": store.get("banner", {}),
            "push_key": vapid_keys().get("public", "")}
