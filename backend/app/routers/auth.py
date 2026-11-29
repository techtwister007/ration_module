import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..auth import current_user, hash_password, make_token, verify_password
from ..config import get_settings
from ..db import get_db
from ..models import User
from ..plans import usage_summary
from ..serializers import user_out

router = APIRouter(prefix="/api/auth", tags=["auth"])


class RegisterIn(BaseModel):
    email: EmailStr
    password: str = Field(min_length=6, max_length=200)
    name: str = Field(default="", max_length=120)


class LoginIn(BaseModel):
    email: EmailStr
    password: str


class GoogleIn(BaseModel):
    credential: str


def _is_admin(email: str) -> bool:
    admins = [e.strip().lower() for e in get_settings().admin_emails.split(",") if e.strip()]
    return email.lower() in admins


def _session(db: Session, u: User) -> dict:
    return {"token": make_token(u.id), "user": user_out(u), "usage": usage_summary(db, u)}


_signups: dict[str, list[float]] = {}


def _rate_limit_signup(ip: str) -> None:
    import time

    now = time.time()
    hits = [t for t in _signups.get(ip, []) if now - t < 86400]
    if len(hits) >= get_settings().signups_per_ip_per_day:
        raise HTTPException(429, "Too many accounts created from this network today. Try again tomorrow.")
    hits.append(now)
    _signups[ip] = hits


@router.post("/register")
def register(body: RegisterIn, request: Request, db: Session = Depends(get_db)):
    ip = request.headers.get("cf-connecting-ip") or request.headers.get("x-forwarded-for", "").split(",")[0].strip() \
        or (request.client.host if request.client else "")
    if get_settings().env != "dev":
        _rate_limit_signup(ip)
    email = body.email.lower()
    if db.scalar(select(User).where(User.email == email)):
        raise HTTPException(409, "An account with this email already exists. Please sign in.")
    u = User(email=email, name=body.name or email.split("@")[0], password_hash=hash_password(body.password),
             is_admin=_is_admin(email))
    db.add(u)
    db.commit()
    return _session(db, u)


@router.post("/login")
def login(body: LoginIn, db: Session = Depends(get_db)):
    u = db.scalar(select(User).where(User.email == body.email.lower()))
    if not u or not u.password_hash or not verify_password(body.password, u.password_hash):
        raise HTTPException(401, "Wrong email or password")
    if _is_admin(u.email) and not u.is_admin:
        u.is_admin = True
        db.commit()
    return _session(db, u)


@router.post("/google")
def google(body: GoogleIn, db: Session = Depends(get_db)):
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
        u = User(email=email, name=data.get("name", ""), google_sub=data["sub"], is_admin=_is_admin(email))
        db.add(u)
    elif not u.google_sub:
        u.google_sub = data["sub"]
    db.commit()
    return _session(db, u)


@router.get("/me")
def me(user: User = Depends(current_user), db: Session = Depends(get_db)):
    return {"user": user_out(user), "usage": usage_summary(db, user)}


class PrefsIn(BaseModel):
    name: str | None = None
    prefs: dict | None = None


@router.patch("/me")
def update_me(body: PrefsIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    if body.name is not None:
        user.name = body.name[:120]
    if body.prefs is not None:
        user.prefs = {**(user.prefs or {}), **body.prefs}
    db.commit()
    return {"user": user_out(user)}


@router.get("/config")
def public_config():
    s = get_settings()
    return {"app_name": s.app_name, "google_client_id": s.google_client_id, "payment_provider": s.payment_provider,
            "razorpay_key_id": s.razorpay_key_id, "dev": s.env == "dev"}
