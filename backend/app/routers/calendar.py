"""Content calendar, post kit, iCal feed and the public client review portal."""
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import get_settings
from ..db import get_db
from ..deps import Ctx, get_ctx
from ..models import Activity, Client, Clip, Comment, Member, Project, ScheduledPost, User, Workspace
from ..notify import notify
from ..pipeline import preview_source
from ..plans import plan_of
from ..providers import registry
from ..providers.ai import llm_available, llm_json
from ..serializers import clip_out, comment_out, media_url, post_out

router = APIRouter(prefix="/api", tags=["calendar"])

PLATFORMS = ("instagram", "youtube", "tiktok", "facebook", "linkedin", "x", "whatsapp", "threads", "snapchat")
# sensible starting points (local time); refined later from real results
BEST_TIMES = {"instagram": ["12:00", "19:00", "21:00"], "youtube": ["17:00", "20:00"], "tiktok": ["19:00", "22:00"],
              "facebook": ["13:00", "20:00"], "linkedin": ["09:00", "12:30"], "x": ["09:00", "18:00"],
              "whatsapp": ["10:00", "20:00"], "threads": ["12:00", "20:00"], "snapchat": ["18:00", "21:00"]}


def _aware(d: datetime) -> datetime:
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


class PostIn(BaseModel):
    clip_id: str
    platforms: list[str] = Field(min_length=1, max_length=9)
    at: datetime
    caption: str = Field(default="", max_length=2200)
    auto: bool = True  # publish automatically where an account is connected


class PostPatch(BaseModel):
    at: datetime | None = None
    caption: str | None = Field(default=None, max_length=2200)
    status: str | None = None
    post_url: str | None = Field(default=None, max_length=500)


def _post(ctx: Ctx, pid: str) -> ScheduledPost:
    sp = ctx.db.get(ScheduledPost, pid)
    if not sp or sp.workspace_id != ctx.ws.id:
        raise HTTPException(404, "Post not found")
    return sp


@router.get("/calendar")
def calendar(start: datetime | None = None, end: datetime | None = None, client_id: str | None = None,
             ctx: Ctx = Depends(get_ctx)):
    start = _aware(start or datetime.now(timezone.utc) - timedelta(days=7))
    end = _aware(end or start + timedelta(days=42))
    q = select(ScheduledPost).where(ScheduledPost.workspace_id == ctx.ws.id, ScheduledPost.at >= start,
                                    ScheduledPost.at < end)
    if client_id:
        q = q.where(ScheduledPost.client_id == client_id)
    rows = ctx.db.scalars(q.order_by(ScheduledPost.at)).all()
    return {"posts": [post_out(sp, ctx.db.get(Clip, sp.clip_id)) for sp in rows], "best_times": BEST_TIMES,
            "ical_url": f"{get_settings().public_base_url.rstrip('/')}/api/ical/{ctx.user.ical_token}.ics"}


@router.get("/calendar/tray")
def tray(client_id: str | None = None, ctx: Ctx = Depends(get_ctx)):
    """Clips ready to schedule: exported or approved, not yet scheduled."""
    q = select(Clip).join(Project).where(Project.workspace_id == ctx.ws.id,
                                         Clip.status.in_(("draft", "approved", "review", "changes")))
    if client_id:
        q = q.where(Project.client_id == client_id)
    rows = [c for c in ctx.db.scalars(q.order_by(Clip.updated_at.desc()).limit(200))
            if c.export_status == "done" or c.status == "approved"]
    return {"clips": [clip_out(c) | {"project_title": c.project.title} for c in rows[:60]]}


@router.post("/calendar")
def schedule(body: PostIn, ctx: Ctx = Depends(get_ctx)):
    c = ctx.db.get(Clip, body.clip_id)
    if not c or c.project.workspace_id != ctx.ws.id:
        raise HTTPException(404, "Clip not found")
    bad = [p for p in body.platforms if p not in PLATFORMS]
    if bad:
        raise HTTPException(422, f"Unknown platform: {bad[0]}")
    out = []
    for pl in body.platforms:
        sp = ScheduledPost(workspace_id=ctx.ws.id, client_id=c.project.client_id, clip_id=c.id, platform=pl,
                           at=_aware(body.at), caption=body.caption or c.caption_text, created_by=ctx.user.id,
                           title=c.title)
        if body.auto:
            from .social import pick_connection

            conn = pick_connection(ctx.db, ctx.ws.id, pl, c.project.client_id)
            sp.connection_id = conn.id if conn else None
        ctx.db.add(sp)
        out.append(sp)
    if c.status in ("draft", "approved", "review", "changes"):
        c.status = "scheduled"
    ctx.log(f"scheduled “{c.title[:50]}” on {', '.join(body.platforms)}", f"/clips/{c.id}", c.project.client_id)
    ctx.db.commit()
    return {"posts": [post_out(sp, c) for sp in out]}


@router.patch("/calendar/{pid}")
def update_post(pid: str, body: PostPatch, ctx: Ctx = Depends(get_ctx)):
    sp = _post(ctx, pid)
    if body.at:
        sp.at = _aware(body.at)
        if sp.status == "reminded" and sp.at > datetime.now(timezone.utc):
            sp.status = "planned"
    if body.caption is not None:
        sp.caption = body.caption
    if body.post_url is not None:
        sp.post_url = body.post_url
    if body.status:
        if body.status not in ("planned", "reminded", "posted", "skipped"):
            raise HTTPException(422, "Unknown status")
        sp.status = body.status
        clip = ctx.db.get(Clip, sp.clip_id)
        if body.status == "posted" and clip:
            clip.status = "posted"
            ctx.log(f"posted “{clip.title[:50]}” on {sp.platform}", f"/clips/{clip.id}", sp.client_id)
    ctx.db.commit()
    return {"post": post_out(sp, ctx.db.get(Clip, sp.clip_id))}


@router.delete("/calendar/{pid}")
def delete_post(pid: str, ctx: Ctx = Depends(get_ctx)):
    sp = _post(ctx, pid)
    ctx.db.delete(sp)
    ctx.db.commit()
    return {"ok": True}


@router.get("/post/{pid}")
def post_kit(pid: str, ctx: Ctx = Depends(get_ctx)):
    sp = _post(ctx, pid)
    clip = ctx.db.get(Clip, sp.clip_id)
    return {"post": post_out(sp, clip), "clip": clip_out(clip) if clip else None}


class CaptionIn(BaseModel):
    clip_id: str
    platform: str


@router.post("/calendar/ai-caption")
def ai_caption(body: CaptionIn, ctx: Ctx = Depends(get_ctx)):
    if not llm_available():
        raise HTTPException(503, "AI writing is not configured.")
    c = ctx.db.get(Clip, body.clip_id)
    if not c or c.project.workspace_id != ctx.ws.id:
        raise HTTPException(404, "Clip not found")
    rules = {"instagram": "Instagram Reels: hook line, 2-3 short lines, CTA, 5-8 hashtags",
             "youtube": "YouTube Shorts: title-like first line under 90 chars, 1 line description, 3 hashtags incl #shorts",
             "tiktok": "TikTok: casual, 1-2 lines, 4-6 trending-style hashtags",
             "linkedin": "LinkedIn: professional, 3-5 short paragraphs with a takeaway, 3 hashtags",
             "x": "X: under 260 characters, punchy, 1-2 hashtags",
             "facebook": "Facebook: friendly 2-3 lines, question to drive comments",
             "threads": "Threads: conversational, 1-3 lines", "whatsapp": "WhatsApp status: 1 short line",
             "snapchat": "Snapchat: 1 short fun line"}
    src = f"Title: {c.title}\nCaption: {c.caption_text}\nHashtags: {' '.join(c.hashtags or [])}"
    try:
        res = registry.llm_call("platform_caption", lambda: llm_json(
            'Rewrite a short-video caption for one platform. Return JSON {"caption": "..."} in the same language.',
            f"Platform rules: {rules.get(body.platform, body.platform)}\n{src}", 0.7),
            trial=plan_of(ctx.ws).id == "trial", ws=ctx.ws.id, chars=len(src))
    except Exception as e:
        raise HTTPException(502, "AI is busy, try again.") from e
    return {"caption": str(res.get("caption", ""))[:2200]}


@router.get("/ical/{token}.ics")
def ical(token: str, db: Session = Depends(get_db)):
    u = db.scalar(select(User).where(User.ical_token == token))
    if not u:
        raise HTTPException(404)
    ws_ids = [m.workspace_id for m in db.scalars(select(Member).where(Member.user_id == u.id))]
    rows = db.scalars(select(ScheduledPost).where(ScheduledPost.workspace_id.in_(ws_ids),
                                                  ScheduledPost.at >= datetime.now(timezone.utc) - timedelta(days=30))).all()
    base = get_settings().public_base_url.rstrip("/")
    lines = ["BEGIN:VCALENDAR", "VERSION:2.0", f"PRODID:-//{get_settings().app_name}//Calendar//EN",
             f"X-WR-CALNAME:{get_settings().app_name} posts"]
    for sp in rows:
        clip = db.get(Clip, sp.clip_id)
        at = _aware(sp.at).strftime("%Y%m%dT%H%M%SZ")
        end = (_aware(sp.at) + timedelta(minutes=15)).strftime("%Y%m%dT%H%M%SZ")
        title = (clip.title if clip else "Post").replace("\n", " ")[:80]
        lines += ["BEGIN:VEVENT", f"UID:{sp.id}@clipkaro", f"DTSTAMP:{at}", f"DTSTART:{at}", f"DTEND:{end}",
                  f"SUMMARY:Post on {sp.platform.title()}: {title}", f"URL:{base}/post/{sp.id}", "END:VEVENT"]
    lines.append("END:VCALENDAR")
    return PlainTextResponse("\r\n".join(lines), media_type="text/calendar")


# ------------------------------------------------------------------ client review portal (public)
def _client_by_token(db: Session, token: str) -> tuple[Client, Workspace]:
    c = db.scalar(select(Client).where(Client.review_token == token, Client.archived.is_(False)))
    if not c:
        raise HTTPException(404, "This review link is no longer valid.")
    return c, db.get(Workspace, c.workspace_id)


def _portal_clip(db: Session, token: str, cid: str) -> tuple[Clip, Client, Workspace]:
    c, ws = _client_by_token(db, token)
    clip = db.get(Clip, cid)
    if not clip or clip.project.client_id != c.id:
        raise HTTPException(404, "Clip not found")
    return clip, c, ws


@router.get("/review/{token}")
def review_portal(token: str, db: Session = Depends(get_db)):
    c, ws = _client_by_token(db, token)
    clips = db.scalars(select(Clip).join(Project).where(
        Project.client_id == c.id, Clip.status.in_(("review", "changes", "approved", "scheduled", "posted")))
        .order_by(Clip.updated_at.desc()).limit(100)).all()
    wl = ws.white_label or {}
    out = []
    for cl in clips:
        src = preview_source(cl.project, cl)
        comments = db.scalars(select(Comment).where(Comment.clip_id == cl.id).order_by(Comment.created_at)).all()
        out.append({
            "id": cl.id, "title": cl.title, "status": cl.status, "duration": round(cl.end - cl.start, 1),
            "caption_text": cl.caption_text, "hashtags": cl.hashtags or [],
            "video_url": media_url(cl.output_key) if cl.export_status == "done" else "",
            "thumb_url": media_url(cl.thumb_key) if cl.thumb_key else "",
            "cover_url": media_url((cl.cover or {}).get("key", "")),
            "source": {"url": media_url(src[0]), "start": cl.start - src[1], "end": cl.end - src[1]} if src else None,
            "youtube": {"id": cl.project.source_key, "start": cl.start, "end": cl.end}
            if cl.project.source_type == "youtube" else None,
            "comments": [comment_out(x) for x in comments]})
    return {"client": {"name": c.name, "color": c.color},
            "agency": {"name": wl.get("name") or ws.name, "color": wl.get("color") or "#8b5cf6",
                       "logo_url": media_url(wl["logo_key"]) if wl.get("logo_key") else ""},
            "clips": out}


class PortalAction(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    text: str = Field(default="", max_length=2000)
    t: float | None = None


def _members(db: Session, ws_id: str) -> list[str]:
    return [m.user_id for m in db.scalars(select(Member).where(Member.workspace_id == ws_id))]


@router.post("/review/{token}/clips/{cid}/{action}")
def portal_action(token: str, cid: str, action: str, body: PortalAction, db: Session = Depends(get_db)):
    clip, c, ws = _portal_clip(db, token, cid)
    if action not in ("approve", "changes", "comment"):
        raise HTTPException(404)
    if body.text.strip():
        db.add(Comment(clip_id=clip.id, user_id=None, author=f"{body.name} ({c.name})", t=body.t, text=body.text))
    if action == "approve":
        clip.status = "approved"
        verb, title = "approved", f"✅ {c.name} approved a clip"
    elif action == "changes":
        if not body.text.strip():
            raise HTTPException(422, "Tell the team what to change.")
        clip.status = "changes"
        verb, title = "requested changes on", f"✏️ {c.name} requested changes"
    else:
        if not body.text.strip():
            raise HTTPException(422, "Write a comment.")
        verb, title = "commented on", f"💬 {c.name} left a comment"
    db.add(Activity(workspace_id=ws.id, client_id=c.id, actor=f"{body.name} ({c.name})",
                    verb=f"{verb} “{clip.title[:50]}”", link=f"/clips/{clip.id}"))
    db.commit()
    notify(_members(db, ws.id), "review", title, (body.text or clip.title)[:160], f"/clips/{clip.id}",
           email=action != "comment")
    return {"ok": True, "status": clip.status}
