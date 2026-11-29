from .auth import make_token
from .models import Clip, Project, User


def media_url(key: str, user_id: str) -> str:
    if not key:
        return ""
    return f"/api/files/{key}?token={make_token(user_id, days=2, purpose='media')}"


def user_out(u: User) -> dict:
    return {"id": u.id, "email": u.email, "name": u.name, "is_admin": u.is_admin, "prefs": u.prefs or {}}


def clip_out(c: Clip, user_id: str) -> dict:
    from .storage import get_storage

    if c.export_status == "done" and c.output_key and not get_storage().exists(c.output_key):
        c.export_status = "none"  # file expired by retention policy; user can export again
    ed = dict(c.edits or {})
    stage = ed.pop("_stage", "")
    return {
        "id": c.id, "project_id": c.project_id, "start": c.start, "end": c.end, "duration": round(c.end - c.start, 2),
        "title": c.title, "hook": c.hook, "reason": c.reason, "score": c.score, "hashtags": c.hashtags or [],
        "caption_text": c.caption_text, "edits": ed, "liked": c.liked,
        "export_status": c.export_status, "export_progress": c.export_progress, "export_error": c.export_error,
        "export_stage": stage,
        "video_url": media_url(c.output_key, user_id) if c.export_status == "done" else "",
        "thumb_url": media_url(c.thumb_key, user_id) if c.thumb_key else "",
    }


def project_out(p: Project, with_clips: bool = False) -> dict:
    thumb = p.thumbnail_url
    if thumb.startswith("/api/files/"):
        thumb = media_url(thumb.removeprefix("/api/files/"), p.user_id)
    out = {
        "id": p.id, "source_type": p.source_type, "source_url": p.source_url, "video_id": p.source_key
        if p.source_type == "youtube" else "", "title": p.title, "channel": p.channel, "thumbnail_url": thumb,
        "duration_s": p.duration_s, "language": p.language, "options": p.options or {}, "status": p.status,
        "stage": p.stage, "progress": p.progress, "error": p.error, "transcript_source": p.transcript_source,
        "created_at": p.created_at.isoformat() if p.created_at else None, "clip_count": len(p.clips),
    }
    if p.source_type == "upload":
        out["source_media_url"] = media_url(f"uploads/{p.user_id}/{p.source_key}", p.user_id)
    if with_clips:
        out["clips"] = [clip_out(c, p.user_id) for c in sorted(p.clips, key=lambda c: -c.score)]
    return out
