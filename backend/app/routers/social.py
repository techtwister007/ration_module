"""Connected social accounts (OAuth / Postiz / demo) and auto-posting controls."""
import secrets
import time
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, Field
from sqlalchemy import select

from .. import store
from ..config import get_settings
from ..crypto import seal
from ..db import SessionLocal
from ..deps import Ctx, get_ctx
from ..models import Connection, ScheduledPost
from ..providers.publish import FOR_PLATFORM, PUBLISHERS, Account, PostizPublisher, pkce_pair
from ..serializers import post_out
from ..worker import enqueue

router = APIRouter(prefix="/api", tags=["social"])


def connection_out(c: Connection) -> dict:
    return {"id": c.id, "platform": c.platform, "account_name": c.account_name, "avatar": c.avatar,
            "client_id": c.client_id, "status": c.status, "error": c.error, "via": (c.meta or {}).get("via", "direct"),
            "created_at": c.created_at.isoformat() if c.created_at else None}


def pick_connection(db, ws_id: str, platform: str, client_id: str | None) -> Connection | None:
    """The account a post on `platform` goes out from: the client's own account first, else the workspace's."""
    rows = db.scalars(select(Connection).where(Connection.workspace_id == ws_id, Connection.platform == platform,
                                               Connection.status != "error")).all()
    if client_id:  # a client's clip only ever goes out from that client's own account
        return next((c for c in rows if c.client_id == client_id), None)
    return next((c for c in rows if c.client_id is None), None)


def _save(db, ws_id: str, user_id: str, client_id: str | None, accounts: list[Account], via: str = "") -> list[Connection]:
    out = []
    for a in accounts:
        c = db.scalar(select(Connection).where(Connection.workspace_id == ws_id, Connection.platform == a.platform,
                                               Connection.account_id == a.account_id,
                                               Connection.client_id.is_(None) if client_id is None
                                               else Connection.client_id == client_id))
        if not c:
            c = Connection(workspace_id=ws_id, client_id=client_id, platform=a.platform, account_id=a.account_id,
                           created_by=user_id)
            db.add(c)
        c.account_name, c.avatar, c.status, c.error = a.name[:200], a.avatar or "", "ok", ""
        c.token_enc = seal(a.tokens)
        c.meta = {**(a.meta or {}), "platform": a.platform, **({"via": via} if via else {})}
        c.expires_at = datetime.now(timezone.utc) + timedelta(seconds=int(a.expires_in)) if a.expires_in else None
        out.append(c)
    db.commit()
    return out


@router.get("/connections")
def list_connections(ctx: Ctx = Depends(get_ctx)):
    rows = ctx.db.scalars(select(Connection).where(Connection.workspace_id == ctx.ws.id)
                          .order_by(Connection.created_at)).all()
    s = get_settings()
    platforms = [{"id": p.name, "label": p.label, "configured": p.configured(), "needs": p.needs, "note": p.review_note,
                  "platforms": [k for k, v in FOR_PLATFORM.items() if v == p.name]}
                 for p in PUBLISHERS.values() if p.name not in ("mock", "postiz")]
    return {"connections": [connection_out(c) for c in rows], "publishers": platforms,
            "postiz": {"url": s.postiz_url or "https://api.postiz.com/public/v1"}, "demo": s.env == "dev",
            "redirect_base": s.public_base_url.rstrip("/") + "/api/connections/callback/"}


class StartIn(BaseModel):
    client_id: str | None = None


@router.post("/connections/{publisher}/start")
def start_oauth(publisher: str, body: StartIn, ctx: Ctx = Depends(get_ctx)):
    ctx.require("admin") if ctx.ws.kind == "team" else None
    p = PUBLISHERS.get(publisher)
    if not p or publisher in ("mock", "postiz"):
        raise HTTPException(404, "Unknown platform")
    if not p.configured():
        raise HTTPException(503, f"Not set up yet: add {p.needs} to the server settings.")
    verifier, challenge = pkce_pair()
    nonce = secrets.token_urlsafe(24)
    store.put(f"oauth:{nonce}", {"ws": ctx.ws.id, "user": ctx.user.id, "publisher": publisher,
                                 "client_id": body.client_id, "verifier": verifier, "exp": time.time() + 900})
    redirect = get_settings().public_base_url.rstrip("/") + f"/api/connections/callback/{publisher}"
    return {"url": p.auth_url(nonce, redirect, challenge)}


@router.get("/connections/callback/{publisher}")
def oauth_callback(publisher: str, code: str = "", state: str = "", error: str = "", error_description: str = ""):
    """Browser redirect from the platform. Authenticated by the one-time `state` we issued."""
    st = store.get(f"oauth:{state}", {}) if state else {}
    if st:
        store.put(f"oauth:{state}", {})  # one-time
    back = "/account?tab=connections"
    if not st or st.get("publisher") != publisher or st.get("exp", 0) < time.time():
        return RedirectResponse(f"{back}&error=expired", 302)
    if error or not code:
        return RedirectResponse(f"{back}&error={(error_description or error or 'cancelled')[:80]}", 302)
    p = PUBLISHERS[publisher]
    redirect = get_settings().public_base_url.rstrip("/") + f"/api/connections/callback/{publisher}"
    try:
        accounts = p.exchange(code, redirect, st["verifier"])
    except Exception as e:
        return RedirectResponse(f"{back}&error={str(e)[:120]}", 302)
    db = SessionLocal()
    try:
        _save(db, st["ws"], st["user"], st.get("client_id"), accounts)
    finally:
        db.close()
    return RedirectResponse(f"{back}&connected={publisher}", 302)


class PostizIn(BaseModel):
    api_key: str = Field(min_length=8, max_length=200)
    url: str | None = Field(default=None, max_length=300)
    client_id: str | None = None


@router.post("/connections/postiz")
def connect_postiz(body: PostizIn, ctx: Ctx = Depends(get_ctx)):
    try:
        accounts = PostizPublisher().channels(body.api_key, body.url)
    except Exception as e:
        raise HTTPException(400, f"Postiz: {str(e)[:200]}") from e
    if not accounts:
        raise HTTPException(400, "No supported channels in this Postiz workspace. Connect accounts in Postiz first.")
    rows = _save(ctx.db, ctx.ws.id, ctx.user.id, body.client_id, accounts, via="postiz")
    return {"connections": [connection_out(c) for c in rows]}


class DemoIn(BaseModel):
    platform: str
    client_id: str | None = None


@router.post("/connections/demo")
def connect_demo(body: DemoIn, ctx: Ctx = Depends(get_ctx)):
    """Dev/demo only: a fake account that "publishes" instantly, to try the whole flow without platform apps."""
    if get_settings().env != "dev":
        raise HTTPException(404, "Not available")
    if body.platform not in FOR_PLATFORM:
        raise HTTPException(422, "Unknown platform")
    rows = _save(ctx.db, ctx.ws.id, ctx.user.id, body.client_id, [Account(
        body.platform, f"demo-{body.platform}-{ctx.ws.id[:6]}", f"Demo {body.platform.title()}", {"demo": True})], via="mock")
    return {"connections": [connection_out(c) for c in rows]}


@router.delete("/connections/{cid}")
def disconnect(cid: str, ctx: Ctx = Depends(get_ctx)):
    c = ctx.db.get(Connection, cid)
    if not c or c.workspace_id != ctx.ws.id:
        raise HTTPException(404, "Not found")
    for sp in ctx.db.scalars(select(ScheduledPost).where(ScheduledPost.connection_id == c.id,
                                                         ScheduledPost.status == "planned")):
        sp.connection_id, sp.publish_status = None, ""  # falls back to a reminder
    ctx.db.delete(c)
    ctx.db.commit()
    return {"ok": True}


@router.post("/calendar/{pid}/publish")
def publish_now(pid: str, ctx: Ctx = Depends(get_ctx)):
    sp = ctx.db.get(ScheduledPost, pid)
    if not sp or sp.workspace_id != ctx.ws.id:
        raise HTTPException(404, "Post not found")
    if not sp.connection_id:
        conn = pick_connection(ctx.db, ctx.ws.id, sp.platform, sp.client_id)
        if not conn:
            raise HTTPException(409, f"Connect a {sp.platform.title()} account first (Account → Connected accounts).")
        sp.connection_id = conn.id
    sp.publish_status, sp.publish_error = "queued", ""
    ctx.db.commit()
    enqueue(ctx.db, "publish", sp.id)
    return {"post": post_out(sp)}
