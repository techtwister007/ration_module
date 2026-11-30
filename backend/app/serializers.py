"""JSON shapes for the API. Every stored file key is `<area>/<workspace_id>/...`, and media
URLs carry a short-lived token scoped to that workspace."""
from datetime import timedelta, timezone
from functools import lru_cache

from .auth import media_token
from .config import get_settings
from .models import BrandKit, Client, Clip, Comment, Project, ScheduledPost, User
from .storage import get_storage


@lru_cache(maxsize=512)
def _tok(ws_id: str, bucket: int) -> str:  # one token per workspace per hour (cacheable URLs)
    return media_token(ws_id)


def media_url(key: str) -> str:
    if not key:
        return ""
    import time

    ws = key.split("/")[1] if key.count("/") >= 2 else ""
    return f"/api/files/{key}?token={_tok(ws, int(time.time() // 3600))}"


def user_out(u: User) -> dict:
    return {"id": u.id, "email": u.email, "name": u.name, "is_admin": u.is_admin, "prefs": u.prefs or {},
            "ref_code": u.ref_code, "email_verified": u.email_verified}


def clip_out(c: Clip) -> dict:
    if c.export_status == "done" and c.output_key and not get_storage().exists(c.output_key):
        c.export_status = "none"  # expired by retention; can be exported again
    ed = dict(c.edits or {})
    stage = ed.pop("_stage", "")
    dub = dict((c.ai or {}).get("dub") or {})
    if dub.get("key"):
        dub["url"] = media_url(dub.pop("key"))
        dub["stale"] = abs(dub.get("start", c.start) - c.start) > 0.05 or abs(dub.get("end", c.end) - c.end) > 0.05
    expires = None
    if c.export_status == "done" and c.exported_at:
        ex = c.exported_at if c.exported_at.tzinfo else c.exported_at.replace(tzinfo=timezone.utc)
        expires = (ex + timedelta(days=get_settings().export_retention_days)).isoformat()
    cover = dict(c.cover or {})
    for k in ("key", "key_wide"):
        if cover.get(k):
            cover[k.replace("key", "url")] = media_url(cover[k])
    return {
        "id": c.id, "project_id": c.project_id, "start": c.start, "end": c.end, "duration": round(c.end - c.start, 2),
        "title": c.title, "hook": c.hook, "reason": c.reason, "score": c.score, "hashtags": c.hashtags or [],
        "caption_text": c.caption_text, "edits": ed, "liked": c.liked, "status": c.status,
        "assignee_id": c.assignee_id, "cover": cover,
        "export_status": c.export_status, "export_progress": c.export_progress, "export_error": c.export_error,
        "export_stage": stage, "export_expires_at": expires,
        "video_url": media_url(c.output_key) if c.export_status == "done" else "",
        "thumb_url": media_url(c.thumb_key) if c.thumb_key else "",
        "preview_status": c.preview_status, "stats": c.stats or {}, "dub": dub,
        "ai": {k: v for k, v in (c.ai or {}).items() if k not in ("director", "dub")},  # large / exposed as "dub"
        "updated_at": c.updated_at.isoformat() if c.updated_at else None,
    }


def project_out(p: Project, with_clips: bool = False) -> dict:
    thumb = p.thumbnail_url
    if thumb and not thumb.startswith("http"):
        thumb = media_url(thumb)
    out = {
        "id": p.id, "source_type": p.source_type, "source_url": p.source_url,
        "video_id": p.source_key if p.source_type == "youtube" else "", "title": p.title, "channel": p.channel,
        "thumbnail_url": thumb, "duration_s": p.duration_s, "language": p.language, "options": p.options or {},
        "status": p.status, "stage": p.stage, "progress": p.progress, "error": p.error,
        "transcript_source": p.transcript_source, "client_id": p.client_id, "brand_kit_id": p.brand_kit_id,
        "created_at": p.created_at.isoformat() if p.created_at else None, "clip_count": len(p.clips),
        "has_repurpose": bool(p.repurpose),
    }
    if p.source_type == "upload":
        out["source_media_url"] = media_url(f"uploads/{p.workspace_id}/{p.source_key}")
    if with_clips:
        out["clips"] = [clip_out(c) for c in sorted(p.clips, key=lambda c: -c.score)]
    return out


def client_out(c: Client, used: int = 0) -> dict:
    return {"id": c.id, "name": c.name, "color": c.color, "monthly_video_limit": c.monthly_video_limit,
            "contact_email": c.contact_email, "review_token": c.review_token, "archived": c.archived,
            "videos_this_month": used}


def kit_out(k: BrandKit) -> dict:
    logo = dict(k.logo or {})
    if logo.get("key"):
        logo["url"] = media_url(logo["key"])
    font = dict(k.font or {})
    if font.get("key"):
        font["url"] = media_url(font["key"])
    return {"id": k.id, "client_id": k.client_id, "name": k.name, "logo": logo, "colors": k.colors or {},
            "font": font, "template": k.template, "aspect": k.aspect,
            "intro_url": media_url(k.intro_key) if k.intro_key else "",
            "outro_url": media_url(k.outro_key) if k.outro_key else "",
            "cta": k.cta or {}, "handles": k.handles or {}, "progress_bar": k.progress_bar or {}}


def comment_out(c: Comment) -> dict:
    return {"id": c.id, "clip_id": c.clip_id, "author": c.author, "is_client": c.user_id is None, "t": c.t,
            "text": c.text, "resolved": c.resolved, "created_at": c.created_at.isoformat()}


def post_out(sp: ScheduledPost, clip: Clip | None = None) -> dict:
    out = {"id": sp.id, "clip_id": sp.clip_id, "client_id": sp.client_id, "platform": sp.platform,
           "at": (sp.at if sp.at.tzinfo else sp.at.replace(tzinfo=timezone.utc)).isoformat(),
           "caption": sp.caption, "status": sp.status, "post_url": sp.post_url, "auto": bool(sp.connection_id),
           "publish_status": sp.publish_status or "", "publish_error": sp.publish_error or ""}
    if clip is not None:
        out["clip"] = {"id": clip.id, "title": clip.title, "thumb_url": media_url(clip.thumb_key) if clip.thumb_key
                       else "", "cover_url": media_url((clip.cover or {}).get("key", "")),
                       "video_url": media_url(clip.output_key) if clip.export_status == "done" else "",
                       "duration": round(clip.end - clip.start, 1), "project_id": clip.project_id,
                       "hashtags": clip.hashtags or []}
    return out
