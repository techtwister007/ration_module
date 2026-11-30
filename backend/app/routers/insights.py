"""Desktop/agency power features: dashboard, batch scheduling, ZIP of selected clips."""
import io
import re
import zipfile
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, select

from ..deps import Ctx, get_ctx
from ..models import Activity, Client, Clip, Member, Project, ScheduledPost, UsageEvent, User
from ..plans import usage_summary
from ..serializers import clip_out, post_out
from ..storage import get_storage
from .calendar import PLATFORMS, _aware
from .social import pick_connection

router = APIRouter(prefix="/api", tags=["insights"])


def _clips_q(ctx: Ctx, client_id: str | None):
    q = select(Clip).join(Project).where(Project.workspace_id == ctx.ws.id, Project.status == "ready")
    if client_id:
        q = q.where(Project.client_id == client_id)
    return q


@router.get("/dashboard")
def dashboard(client_id: str | None = None, ctx: Ctx = Depends(get_ctx)):
    db = ctx.db
    now = datetime.now(timezone.utc)
    since = now - timedelta(days=30)
    clips = db.scalars(_clips_q(ctx, client_id)).all()
    counts: dict[str, int] = {}
    for c in clips:
        counts[c.status] = counts.get(c.status, 0) + 1
    review = sorted([c for c in clips if c.status in ("review", "changes")], key=lambda c: c.updated_at or now, reverse=True)
    mine = [c for c in clips if c.assignee_id == ctx.user.id and c.status not in ("posted", "approved", "scheduled")]
    pq = select(ScheduledPost).where(ScheduledPost.workspace_id == ctx.ws.id, ScheduledPost.at >= now - timedelta(days=1),
                                     ScheduledPost.at < now + timedelta(days=7), ScheduledPost.status != "posted")
    if client_id:
        pq = pq.where(ScheduledPost.client_id == client_id)
    posts = db.scalars(pq.order_by(ScheduledPost.at).limit(12)).all()
    proc = db.scalars(select(Project).where(Project.workspace_id == ctx.ws.id,
                                            Project.status.in_(("queued", "processing")))).all()
    members = db.execute(select(Member, User).join(User, User.id == Member.user_id).where(Member.workspace_id == ctx.ws.id)).all()
    workload = [{"user_id": u.id, "name": u.name or u.email, "role": m.role,
                 "open": sum(1 for c in clips if c.assignee_id == u.id and c.status not in ("posted", "scheduled"))}
                for m, u in members]
    clients = []
    for cl in db.scalars(select(Client).where(Client.workspace_id == ctx.ws.id, Client.archived.is_(False))).all():
        used = db.scalar(select(func.count()).select_from(UsageEvent).where(
            UsageEvent.client_id == cl.id, UsageEvent.kind == "video", UsageEvent.created_at >= since)) or 0
        pending = db.scalar(select(func.count()).select_from(Clip).join(Project).where(
            Project.client_id == cl.id, Clip.status.in_(("review", "changes")))) or 0
        clients.append({"id": cl.id, "name": cl.name, "color": cl.color, "videos_this_month": used,
                        "limit": cl.monthly_video_limit, "pending_review": pending})
    aq = select(Activity).where(Activity.workspace_id == ctx.ws.id)
    if client_id:
        aq = aq.where(Activity.client_id == client_id)
    acts = db.scalars(aq.order_by(Activity.created_at.desc()).limit(12)).all()
    vq = select(func.count()).select_from(UsageEvent).where(UsageEvent.workspace_id == ctx.ws.id, UsageEvent.created_at >= since)
    if client_id:
        vq = vq.where(UsageEvent.client_id == client_id)

    def lite(c: Clip) -> dict:
        return clip_out(c) | {"project_title": c.project.title, "client_id": c.project.client_id,
                              "video_id": c.project.source_key if c.project.source_type == "youtube" else ""}

    return {
        "counts": counts,
        "stats_30d": {"videos": db.scalar(vq.where(UsageEvent.kind == "video")) or 0,
                      "exports": db.scalar(vq.where(UsageEvent.kind == "export")) or 0,
                      "posted": sum(1 for c in clips if c.status == "posted"),
                      "avg_score": round(sum(c.score for c in clips) / len(clips) / 10, 1) if clips else 0},
        "review_queue": [lite(c) for c in review[:8]],
        "my_tasks": [lite(c) for c in mine[:8]],
        "upcoming": [post_out(sp, db.get(Clip, sp.clip_id)) for sp in posts],
        "processing": [{"id": p.id, "title": p.title, "stage": p.stage, "progress": p.progress} for p in proc],
        "workload": workload, "clients": clients,
        "activity": [{"actor": a.actor, "verb": a.verb, "link": a.link, "at": a.created_at.isoformat()} for a in acts],
        "usage": usage_summary(db, ctx.ws),
    }


class BatchItem(BaseModel):
    clip_id: str
    at: datetime


class BatchIn(BaseModel):
    items: list[BatchItem] = Field(min_length=1, max_length=60)
    platforms: list[str] = Field(min_length=1, max_length=9)


@router.post("/calendar/batch")
def batch_schedule(body: BatchIn, ctx: Ctx = Depends(get_ctx)):
    """Schedule many clips at once (desktop bulk action: e.g. 1 per day at 7 pm)."""
    bad = [p for p in body.platforms if p not in PLATFORMS]
    if bad:
        raise HTTPException(422, f"Unknown platform: {bad[0]}")
    created = 0
    for it in body.items:
        c = ctx.db.get(Clip, it.clip_id)
        if not c or c.project.workspace_id != ctx.ws.id:
            continue
        for pl in body.platforms:
            conn = pick_connection(ctx.db, ctx.ws.id, pl, c.project.client_id)
            ctx.db.add(ScheduledPost(workspace_id=ctx.ws.id, client_id=c.project.client_id, clip_id=c.id, platform=pl,
                                     at=_aware(it.at), caption=c.caption_text, created_by=ctx.user.id, title=c.title,
                                     connection_id=conn.id if conn else None))
            created += 1
        if c.status in ("draft", "approved", "review", "changes"):
            c.status = "scheduled"
    ctx.log(f"scheduled {len(body.items)} clips on {', '.join(body.platforms)}")
    ctx.db.commit()
    return {"created": created}


class ZipIn(BaseModel):
    clip_ids: list[str] = Field(min_length=1, max_length=100)


@router.post("/clips/zip")
def zip_selected(body: ZipIn, ctx: Ctx = Depends(get_ctx)):
    st = get_storage()
    buf = io.BytesIO()
    n = 0
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_STORED) as z:
        for cid in body.clip_ids:
            c = ctx.db.get(Clip, cid)
            if not c or c.project.workspace_id != ctx.ws.id or c.export_status != "done" or not st.exists(c.output_key):
                continue
            n += 1
            name = re.sub(r"[^\w\- ]+", "", c.title)[:50].strip() or "clip"
            z.write(st.path(c.output_key), f"{n:02d} {name}.mp4")
            z.writestr(f"{n:02d} {name}.txt", "\n\n".join(filter(None, [c.caption_text, " ".join(c.hashtags or [])])))
    if not n:
        raise HTTPException(404, "None of the selected clips are exported yet")
    buf.seek(0)
    return StreamingResponse(buf, media_type="application/zip", headers={"Content-Disposition": 'attachment; filename="clips.zip"'})


class BulkPatch(BaseModel):
    clip_ids: list[str] = Field(min_length=1, max_length=100)
    status: str | None = None
    assignee_id: str | None = None


@router.post("/clips/bulk")
def bulk_patch(body: BulkPatch, ctx: Ctx = Depends(get_ctx)):
    from .clips import STATUSES

    if body.status and body.status not in STATUSES:
        raise HTTPException(422, "Unknown status")
    n = 0
    for cid in body.clip_ids:
        c = ctx.db.get(Clip, cid)
        if not c or c.project.workspace_id != ctx.ws.id:
            continue
        if body.status:
            c.status = body.status
        if body.assignee_id is not None:
            c.assignee_id = body.assignee_id or None
        n += 1
    if body.status:
        ctx.log(f"moved {n} clips to {body.status}")
    ctx.db.commit()
    if body.assignee_id and body.assignee_id != ctx.user.id:
        from ..notify import notify

        notify([body.assignee_id], "assigned", f"{ctx.user.name} assigned you {n} clips", "", "/board?mine=1")
    return {"updated": n}


_ = _aware


# ------------------------------------------------------------------ performance: predicted score vs real views
@router.get("/performance")
def performance(client_id: str | None = None, ctx: Ctx = Depends(get_ctx)):
    """Posted clips with their AI score and real results; shows whether the score predicts views."""
    import numpy as np

    clips = [c for c in ctx.db.scalars(_clips_q(ctx, client_id)).all()
             if c.status == "posted" or (c.stats or {}).get("views") is not None]
    posts = {p.clip_id: p for p in ctx.db.scalars(select(ScheduledPost).where(
        ScheduledPost.workspace_id == ctx.ws.id, ScheduledPost.post_url != ""))}
    rows = []
    for c in clips:
        st = dict(c.stats or {})
        if not st.get("url") and c.id in posts:
            st["url"], st["platform"] = posts[c.id].post_url, st.get("platform") or posts[c.id].platform
        rows.append({"clip": clip_out(c), "stats": st})
    measured = [(r["clip"]["score"], r["stats"]["views"]) for r in rows if r["stats"].get("views") is not None]
    corr = None
    if len(measured) >= 4:
        s, v = np.array(measured, float).T
        if s.std() > 0 and v.std() > 0:
            # rank correlation: does a higher score mean more views?
            corr = round(float(np.corrcoef(np.argsort(np.argsort(s)), np.argsort(np.argsort(v)))[0, 1]), 2)
    views = [v for _, v in measured]
    tags: dict[str, list[int]] = {}
    for r in rows:
        if r["stats"].get("views") is None:
            continue
        for t in (r["clip"]["ai"] or {}).get("tags", []):
            tags.setdefault(t, []).append(r["stats"]["views"])
    return {"rows": sorted(rows, key=lambda r: -(r["stats"].get("views") or -1)),
            "summary": {"posted": len(rows), "measured": len(measured), "total_views": int(sum(views)),
                        "avg_views": int(sum(views) / len(views)) if views else 0, "score_correlation": corr,
                        "by_tag": {k: int(sum(v) / len(v)) for k, v in sorted(tags.items(), key=lambda x: -len(x[1]))}}}


@router.post("/performance/refresh")
def performance_refresh(ctx: Ctx = Depends(get_ctx)):
    """Re-fetch public YouTube stats for every posted clip that has a YouTube link."""
    from .clips import youtube_stats

    n = 0
    posts = {p.clip_id: p for p in ctx.db.scalars(select(ScheduledPost).where(
        ScheduledPost.workspace_id == ctx.ws.id, ScheduledPost.post_url != ""))}
    for c in ctx.db.scalars(_clips_q(ctx, None)).all():
        st = dict(c.stats or {})
        url = st.get("url") or (posts[c.id].post_url if c.id in posts else "")
        if "youtu" not in (url or "") or st.get("source") == "manual":
            continue
        try:
            yt = youtube_stats(url)
        except Exception:
            yt = None
        if yt:
            st.update(yt, url=url, platform="youtube", fetched_at=datetime.now(timezone.utc).isoformat())
            c.stats = st
            n += 1
        if n >= 50:
            break
    ctx.db.commit()
    return {"updated": n}
