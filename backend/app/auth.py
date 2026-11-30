import base64
import hashlib
import hmac
import os
from datetime import datetime, timedelta, timezone

import jwt
from fastapi import Depends, HTTPException, Request
from sqlalchemy.orm import Session

from .config import get_settings
from .db import get_db
from .models import User

_ITER = 200_000


def hash_password(pw: str) -> str:
    salt = os.urandom(16)
    dk = hashlib.pbkdf2_hmac("sha256", pw.encode(), salt, _ITER)
    return f"pbkdf2${_ITER}${base64.b64encode(salt).decode()}${base64.b64encode(dk).decode()}"


def verify_password(pw: str, stored: str) -> bool:
    try:
        _, it, salt, dk = stored.split("$")
        calc = hashlib.pbkdf2_hmac("sha256", pw.encode(), base64.b64decode(salt), int(it))
        return hmac.compare_digest(calc, base64.b64decode(dk))
    except Exception:
        return False


def make_token(user_id: str, days: int = 30, purpose: str = "auth") -> str:
    payload = {"sub": user_id, "p": purpose, "exp": datetime.now(timezone.utc) + timedelta(days=days)}
    return jwt.encode(payload, get_settings().secret_key, algorithm="HS256")


def read_token(token: str, purpose: str = "auth") -> str | None:
    try:
        data = jwt.decode(token, get_settings().secret_key, algorithms=["HS256"])
    except jwt.PyJWTError:
        return None
    return data.get("sub") if data.get("p") == purpose else None


def current_user(request: Request, db: Session = Depends(get_db)) -> User:
    h = request.headers.get("authorization", "")
    uid = read_token(h[7:]) if h.lower().startswith("bearer ") else None
    # EventSource can't send headers: the live-updates stream accepts the token in the query
    if not uid and request.url.path == "/api/events":
        q = request.query_params.get("token")
        uid = read_token(q) if q else None
    user = db.get(User, uid) if uid else None
    if not user:
        raise HTTPException(401, "Please sign in")
    return user


def media_token(workspace_id: str, days: int = 2) -> str:
    """Short-lived token scoped to ONE workspace's files (works for guests in the review portal)."""
    return make_token(workspace_id, days=days, purpose="media")


def admin_user(user: User = Depends(current_user)) -> User:
    if not user.is_admin:
        raise HTTPException(403, "Admins only")
    return user
