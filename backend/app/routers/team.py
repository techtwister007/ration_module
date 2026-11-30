"""Workspaces, members/invites, clients (agency brands), brand kits, activity."""
import re
import subprocess
import uuid
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, UploadFile
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..auth import current_user
from ..config import get_settings
from ..db import get_db
from ..deps import Ctx, get_ctx, user_workspaces
from ..models import Activity, BrandKit, Client, Invite, Member, UsageEvent, User, Workspace
from ..notify import email_html, notify, send_email
from ..plans import plan_of, usage_summary
from ..serializers import client_out, kit_out, media_url
from ..storage import get_storage

router = APIRouter(prefix="/api", tags=["team"])


# ------------------------------------------------------------------ workspaces
class WsIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)


@router.get("/workspaces")
def list_ws(user: User = Depends(current_user), db: Session = Depends(get_db)):
    return {"workspaces": user_workspaces(db, user)}


@router.post("/workspaces")
def create_ws(body: WsIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    owned = db.scalar(select(func.count()).select_from(Workspace).where(
        Workspace.owner_id == user.id, Workspace.kind == "team")) or 0
    if owned >= 3:
        raise HTTPException(400, "You can own up to 3 team workspaces.")
    ws = Workspace(name=body.name.strip(), kind="team", owner_id=user.id)
    db.add(ws)
    db.flush()
    db.add(Member(workspace_id=ws.id, user_id=user.id, role="owner"))
    db.commit()
    return {"workspace": {"id": ws.id, "name": ws.name, "kind": ws.kind, "role": "owner", "plan": "trial"},
            "workspaces": user_workspaces(db, user)}


class WsPatch(BaseModel):
    name: str | None = Field(default=None, max_length=120)
    white_label: dict | None = None


@router.patch("/workspace")
def patch_ws(body: WsPatch, ctx: Ctx = Depends(get_ctx)):
    ctx.require("admin")
    if body.name:
        ctx.ws.name = body.name.strip()
    if body.white_label is not None:
        if not plan_of(ctx.ws).white_label:
            raise HTTPException(402, {"code": "feature", "message": "White-label is part of the Agency plan."})
        wl = {k: str(v)[:200] for k, v in body.white_label.items() if k in ("name", "color", "logo_key")}
        ctx.ws.white_label = {**(ctx.ws.white_label or {}), **wl}
    ctx.db.commit()
    return {"ok": True, "workspaces": user_workspaces(ctx.db, ctx.user)}


@router.get("/workspace")
def ws_detail(ctx: Ctx = Depends(get_ctx)):
    members = ctx.db.execute(select(Member, User).join(User, User.id == Member.user_id)
                             .where(Member.workspace_id == ctx.ws.id)).all()
    invites = ctx.db.scalars(select(Invite).where(Invite.workspace_id == ctx.ws.id, Invite.accepted.is_(False))).all()
    wl = dict(ctx.ws.white_label or {})
    if wl.get("logo_key"):
        wl["logo_url"] = media_url(wl["logo_key"])
    return {"id": ctx.ws.id, "name": ctx.ws.name, "kind": ctx.ws.kind, "role": ctx.role, "white_label": wl,
            "usage": usage_summary(ctx.db, ctx.ws),
            "members": [{"id": m.id, "user_id": u.id, "name": u.name, "email": u.email, "role": m.role}
                        for m, u in members],
            "invites": [{"token": i.token, "email": i.email, "role": i.role} for i in invites]}


class InviteIn(BaseModel):
    email: EmailStr
    role: str = "editor"


@router.post("/workspace/invites")
def invite(body: InviteIn, ctx: Ctx = Depends(get_ctx)):
    ctx.require("admin")
    if body.role not in ("admin", "editor"):
        raise HTTPException(422, "Role must be admin or editor")
    if ctx.ws.kind == "personal":
        raise HTTPException(400, "Create a team workspace to invite people.")
    plan = plan_of(ctx.ws)
    seats = ctx.db.scalar(select(func.count()).select_from(Member).where(Member.workspace_id == ctx.ws.id)) or 0
    pending = ctx.db.scalar(select(func.count()).select_from(Invite).where(
        Invite.workspace_id == ctx.ws.id, Invite.accepted.is_(False))) or 0
    if seats + pending >= plan.seats:
        raise HTTPException(402, {"code": "seats", "message": f"Your plan includes {plan.seats} seats. "
                                  "Upgrade to add more teammates."})
    inv = Invite(workspace_id=ctx.ws.id, email=body.email.lower(), role=body.role, invited_by=ctx.user.id)
    ctx.db.add(inv)
    ctx.log(f"invited {body.email} as {body.role}")
    ctx.db.commit()
    link = f"{get_settings().public_base_url.rstrip('/')}/invite/{inv.token}"
    send_email(body.email, f"Join {ctx.ws.name} on {get_settings().app_name}", email_html(
        f"{ctx.user.name} invited you to {ctx.ws.name}", "Create clips together with your team.", "Accept invite",
        link))
    return {"token": inv.token, "link": link}


@router.delete("/workspace/invites/{token}")
def revoke_invite(token: str, ctx: Ctx = Depends(get_ctx)):
    ctx.require("admin")
    inv = ctx.db.get(Invite, token)
    if inv and inv.workspace_id == ctx.ws.id:
        ctx.db.delete(inv)
        ctx.db.commit()
    return {"ok": True}


@router.get("/invites/{token}")
def invite_info(token: str, db: Session = Depends(get_db)):
    inv = db.get(Invite, token)
    if not inv or inv.accepted:
        raise HTTPException(404, "This invite link is no longer valid.")
    ws = db.get(Workspace, inv.workspace_id)
    return {"workspace": ws.name, "role": inv.role, "email": inv.email}


@router.post("/invites/{token}/accept")
def accept_invite(token: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    inv = db.get(Invite, token)
    if not inv or inv.accepted:
        raise HTTPException(404, "This invite link is no longer valid.")
    if not db.scalar(select(Member).where(Member.workspace_id == inv.workspace_id, Member.user_id == user.id)):
        db.add(Member(workspace_id=inv.workspace_id, user_id=user.id, role=inv.role))
    inv.accepted = True
    db.add(Activity(workspace_id=inv.workspace_id, actor=user.name or user.email, verb="joined the workspace"))
    db.commit()
    owner = db.get(Workspace, inv.workspace_id).owner_id
    notify([owner], "team", f"{user.name or user.email} joined your workspace", "", "/team")
    return {"workspace_id": inv.workspace_id, "workspaces": user_workspaces(db, user)}


class RoleIn(BaseModel):
    role: str


@router.patch("/workspace/members/{member_id}")
def change_role(member_id: str, body: RoleIn, ctx: Ctx = Depends(get_ctx)):
    ctx.require("admin")
    m = ctx.db.get(Member, member_id)
    if not m or m.workspace_id != ctx.ws.id or m.role == "owner" or body.role not in ("admin", "editor"):
        raise HTTPException(400, "Can't change this member")
    m.role = body.role
    ctx.db.commit()
    return {"ok": True}


@router.delete("/workspace/members/{member_id}")
def remove_member(member_id: str, ctx: Ctx = Depends(get_ctx)):
    m = ctx.db.get(Member, member_id)
    if not m or m.workspace_id != ctx.ws.id or m.role == "owner":
        raise HTTPException(400, "Can't remove this member")
    if m.user_id != ctx.user.id:
        ctx.require("admin")
    ctx.db.delete(m)
    ctx.db.commit()
    return {"ok": True}


# ------------------------------------------------------------------ clients
class ClientIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    color: str = Field(default="#8b5cf6", max_length=16)
    monthly_video_limit: int | None = Field(default=None, ge=1, le=10000)
    contact_email: str = Field(default="", max_length=255)


def _client_usage(db: Session, client_id: str) -> int:
    since = datetime.now(timezone.utc) - timedelta(days=30)
    return db.scalar(select(func.count()).select_from(UsageEvent).where(
        UsageEvent.client_id == client_id, UsageEvent.kind == "video", UsageEvent.created_at >= since)) or 0


@router.get("/clients")
def list_clients(ctx: Ctx = Depends(get_ctx)):
    cs = ctx.db.scalars(select(Client).where(Client.workspace_id == ctx.ws.id, Client.archived.is_(False))
                        .order_by(Client.name)).all()
    return {"clients": [client_out(c, _client_usage(ctx.db, c.id)) for c in cs]}


@router.post("/clients")
def create_client(body: ClientIn, ctx: Ctx = Depends(get_ctx)):
    ctx.require("admin")
    plan = plan_of(ctx.ws)
    n = ctx.db.scalar(select(func.count()).select_from(Client).where(
        Client.workspace_id == ctx.ws.id, Client.archived.is_(False))) or 0
    if plan.max_clients == 0 or (plan.max_clients > 0 and n >= plan.max_clients):
        raise HTTPException(402, {"code": "feature", "message": "Client workspaces are part of the Agency plan."})
    c = Client(workspace_id=ctx.ws.id, **body.model_dump())
    ctx.db.add(c)
    ctx.db.flush()
    ctx.db.add(BrandKit(workspace_id=ctx.ws.id, client_id=c.id, name=f"{c.name} brand",
                        colors={"text": "#FFFFFF", "highlight": "#FFE500", "accent": c.color}))
    ctx.log(f"added client {c.name}", client_id=c.id)
    ctx.db.commit()
    return {"client": client_out(c)}


@router.patch("/clients/{cid}")
def patch_client(cid: str, body: ClientIn, ctx: Ctx = Depends(get_ctx)):
    ctx.require("admin")
    c = ctx.client(cid)
    for k, v in body.model_dump().items():
        setattr(c, k, v)
    ctx.db.commit()
    return {"client": client_out(c, _client_usage(ctx.db, c.id))}


@router.delete("/clients/{cid}")
def archive_client(cid: str, ctx: Ctx = Depends(get_ctx)):
    ctx.require("admin")
    c = ctx.client(cid)
    c.archived = True
    ctx.db.commit()
    return {"ok": True}


@router.post("/clients/{cid}/rotate-link")
def rotate_link(cid: str, ctx: Ctx = Depends(get_ctx)):
    ctx.require("admin")
    import secrets

    c = ctx.client(cid)
    c.review_token = secrets.token_urlsafe(24)
    ctx.db.commit()
    return {"client": client_out(c)}


# ------------------------------------------------------------------ brand kits
class KitIn(BaseModel):
    name: str | None = Field(default=None, max_length=120)
    client_id: str | None = None
    logo: dict | None = None
    colors: dict | None = None
    template: str | None = None
    aspect: str | None = None
    cta: dict | None = None
    handles: dict | None = None
    progress_bar: dict | None = None


def _kit(ctx: Ctx, kid: str) -> BrandKit:
    k = ctx.db.get(BrandKit, kid)
    if not k or k.workspace_id != ctx.ws.id:
        raise HTTPException(404, "Brand kit not found")
    return k


@router.get("/brand-kits")
def list_kits(ctx: Ctx = Depends(get_ctx)):
    ks = ctx.db.scalars(select(BrandKit).where(BrandKit.workspace_id == ctx.ws.id).order_by(BrandKit.created_at)).all()
    return {"kits": [kit_out(k) for k in ks]}


@router.post("/brand-kits")
def create_kit(body: KitIn, ctx: Ctx = Depends(get_ctx)):
    ctx.require("admin") if ctx.ws.kind == "team" else None
    plan = plan_of(ctx.ws)
    n = ctx.db.scalar(select(func.count()).select_from(BrandKit).where(BrandKit.workspace_id == ctx.ws.id)) or 0
    if plan.brand_kits >= 0 and n >= plan.brand_kits:
        raise HTTPException(402, {"code": "feature", "message": f"Your plan includes {plan.brand_kits} brand kit(s)."})
    if body.client_id:
        ctx.client(body.client_id)
    k = BrandKit(workspace_id=ctx.ws.id, client_id=body.client_id, name=body.name or "My brand",
                 colors=body.colors or {"text": "#FFFFFF", "highlight": "#FFE500", "accent": "#8b5cf6"},
                 template=body.template or "karaoke", aspect=body.aspect or "9:16", logo=body.logo or {},
                 cta=body.cta or {}, handles=body.handles or {}, progress_bar=body.progress_bar or {})
    ctx.db.add(k)
    ctx.db.commit()
    return {"kit": kit_out(k)}


@router.patch("/brand-kits/{kid}")
def patch_kit(kid: str, body: KitIn, ctx: Ctx = Depends(get_ctx)):
    k = _kit(ctx, kid)
    for f in ("name", "template", "aspect"):
        v = getattr(body, f)
        if v is not None:
            setattr(k, f, v)
    for f in ("logo", "colors", "cta", "handles", "progress_bar"):
        v = getattr(body, f)
        if v is not None:
            setattr(k, f, {**(getattr(k, f) or {}), **v})
    ctx.db.commit()
    return {"kit": kit_out(k)}


@router.delete("/brand-kits/{kid}")
def delete_kit(kid: str, ctx: Ctx = Depends(get_ctx)):
    k = _kit(ctx, kid)
    get_storage().delete_prefix(f"brand/{ctx.ws.id}/{k.id}")
    ctx.db.delete(k)
    ctx.db.commit()
    return {"ok": True}


ASSET_LIMITS = {"logo": (5, ("png", "jpg", "jpeg", "webp")), "font": (10, ("ttf", "otf")),
                "intro": (60, ("mp4", "mov", "webm")), "outro": (60, ("mp4", "mov", "webm")),
                "wl_logo": (5, ("png", "jpg", "jpeg", "webp"))}


@router.post("/brand-kits/{kid}/asset")
async def upload_asset(kid: str, kind: str, file: UploadFile, ctx: Ctx = Depends(get_ctx)):
    if kind not in ASSET_LIMITS:
        raise HTTPException(422, "Unknown asset type")
    max_mb, exts = ASSET_LIMITS[kind]
    ext = (file.filename or "").rsplit(".", 1)[-1].lower()
    if ext not in exts:
        raise HTTPException(422, f"Please upload a {', '.join(exts).upper()} file")
    data = await file.read()
    if len(data) > max_mb * 1024 * 1024:
        raise HTTPException(413, f"File too large (max {max_mb} MB)")
    if kind == "wl_logo":  # workspace white-label logo (kit id ignored)
        ctx.require("admin")
        key = f"brand/{ctx.ws.id}/wl-{uuid.uuid4().hex[:8]}.{ext}"
        get_storage().path(key).write_bytes(data)
        ctx.ws.white_label = {**(ctx.ws.white_label or {}), "logo_key": key}
        ctx.db.commit()
        return {"url": media_url(key)}
    k = _kit(ctx, kid)
    key = f"brand/{ctx.ws.id}/{k.id}/{kind}-{uuid.uuid4().hex[:8]}.{ext}"
    path = get_storage().path(key)
    path.write_bytes(data)
    if kind in ("intro", "outro"):
        from ..engine import media

        try:
            info = media.probe(path)
        except media.MediaError as e:
            path.unlink(missing_ok=True)
            raise HTTPException(422, "We couldn't read this video.") from e
        if info["duration"] > 8:
            path.unlink(missing_ok=True)
            raise HTTPException(422, "Intro/outro must be 8 seconds or shorter.")
        setattr(k, f"{kind}_key", key)
    elif kind == "logo":
        k.logo = {"pos": "tr", "size": 0.18, "opacity": 0.9, **(k.logo or {}), "key": key}
    elif kind == "font":
        family = ""
        try:
            family = subprocess.run(["fc-scan", "--format", "%{family[0]}", str(path)], capture_output=True,
                                    text=True, timeout=10).stdout.strip()
        except Exception:  # noqa: BLE001
            pass
        if not family:
            path.unlink(missing_ok=True)
            raise HTTPException(422, "We couldn't read this font file.")
        k.font = {"key": key, "family": re.sub(r"[,\\]", " ", family)[:80]}
    ctx.db.commit()
    return {"kit": kit_out(k)}


@router.delete("/brand-kits/{kid}/asset")
def remove_asset(kid: str, kind: str, ctx: Ctx = Depends(get_ctx)):
    k = _kit(ctx, kid)
    if kind in ("intro", "outro"):
        setattr(k, f"{kind}_key", "")
    elif kind == "logo":
        k.logo = {**(k.logo or {}), "key": ""}
    elif kind == "font":
        k.font = {}
    ctx.db.commit()
    return {"kit": kit_out(k)}


# ------------------------------------------------------------------ activity
@router.get("/activity")
def activity(client_id: str | None = None, ctx: Ctx = Depends(get_ctx)):
    q = select(Activity).where(Activity.workspace_id == ctx.ws.id)
    if client_id:
        q = q.where(Activity.client_id == client_id)
    rows = ctx.db.scalars(q.order_by(Activity.created_at.desc()).limit(60)).all()
    return {"activity": [{"actor": a.actor, "verb": a.verb, "link": a.link, "at": a.created_at.isoformat()}
                         for a in rows]}
