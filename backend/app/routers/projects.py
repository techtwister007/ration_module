import os
import re
import uuid

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..auth import current_user
from ..config import get_settings
from ..db import get_db
from ..models import Clip, Project, User
from ..pipeline import cleanup_project_files, project_words, words_in
from ..plans import QuotaError, check_new_video, consume_video, usage_summary
from ..providers.youtube import parse_video_id
from ..serializers import project_out
from ..storage import get_storage
from ..worker import enqueue

router = APIRouter(prefix="/api", tags=["projects"])

CHUNK_MAX = 16 * 1024 * 1024


class Options(BaseModel):
    clip_length: str = "auto"         # auto|short|medium|long|xl
    genre: str = "auto"
    prompt: str = Field(default="", max_length=300)   # "find moments about ..."
    language: str = "auto"
    template: str = "karaoke"
    aspect: str = "9:16"
    max_clips: int = Field(default=10, ge=1, le=30)
    from_: float | None = Field(default=None, alias="from")
    to: float | None = None

    model_config = {"populate_by_name": True}

    def dump(self) -> dict:
        d = self.model_dump(by_alias=True)
        return {k: v for k, v in d.items() if v is not None}


class LinkIn(BaseModel):
    url: str
    options: Options = Options()


class UploadProjectIn(BaseModel):
    upload_id: str
    filename: str = "video.mp4"
    options: Options = Options()


def _quota_http(e: QuotaError) -> HTTPException:
    return HTTPException(402, {"code": e.code, "message": str(e)})


def _create(db: Session, user: User, **kw) -> Project:
    try:
        check_new_video(db, user)
    except QuotaError as e:
        raise _quota_http(e) from e
    p = Project(user_id=user.id, **kw)
    db.add(p)
    db.flush()
    consume_video(db, user, p.id, 0)
    db.commit()
    enqueue(db, "analyze", p.id)
    return p


@router.get("/youtube/preview")
def youtube_preview(url: str, user: User = Depends(current_user)):
    """Cheap metadata lookup shown right after a link is pasted (no quota used)."""
    from ..plans import plan_of
    from ..providers import registry
    from ..providers.base import ProviderFailed
    from ..providers.youtube import canonical_url

    vid = parse_video_id(url)
    if not vid:
        raise HTTPException(422, "That doesn't look like a YouTube link.")
    try:
        meta, _ = registry.run_chain("metadata_providers", "metadata",
                                     lambda pr: pr.metadata(canonical_url(vid), vid),
                                     trial=plan_of(user).id == "trial")
    except ProviderFailed as e:
        return {"video_id": vid, "title": "", "duration_s": 0, "thumbnail_url":
                f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg", "channel": "", "error": str(e)[:300]}
    return {"video_id": vid, "title": meta.title, "duration_s": meta.duration_s, "channel": meta.channel,
            "thumbnail_url": meta.thumbnail_url or f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg",
            "language": meta.language, "has_captions": meta.has_captions,
            "max_minutes": plan_of(user).max_minutes}


@router.post("/projects/link")
def create_from_link(body: LinkIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    vid = parse_video_id(body.url)
    if not vid:
        raise HTTPException(422, "That doesn't look like a YouTube link. Paste a youtube.com or youtu.be URL.")
    p = _create(db, user, source_type="youtube", source_url=body.url.strip(), source_key=vid,
                title="Fetching video…", thumbnail_url=f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg",
                options=body.options.dump(), language=body.options.language)
    return {"project": project_out(p), "usage": usage_summary(db, user)}


# ---- resumable chunked upload: init -> PUT chunks (offset) -> create project
@router.post("/uploads")
def upload_init(user: User = Depends(current_user)):
    uid = uuid.uuid4().hex
    get_storage().path(f"uploads/{user.id}/{uid}.part").touch()
    return {"upload_id": uid, "chunk_size": 8 * 1024 * 1024}


@router.get("/uploads/{upload_id}")
def upload_status(upload_id: str, user: User = Depends(current_user)):
    if not re.fullmatch(r"[0-9a-f]{32}", upload_id):
        raise HTTPException(404)
    part = get_storage().path(f"uploads/{user.id}/{upload_id}.part")
    done = get_storage().path(f"uploads/{user.id}/{upload_id}")
    if done.exists():
        return {"offset": done.stat().st_size, "complete": True}
    if not part.exists():
        raise HTTPException(404, "Upload not found")
    return {"offset": part.stat().st_size, "complete": False}


@router.put("/uploads/{upload_id}")
async def upload_chunk(upload_id: str, request: Request, offset: int, final: bool = False,
                       user: User = Depends(current_user)):
    if not re.fullmatch(r"[0-9a-f]{32}", upload_id):
        raise HTTPException(404)
    part = get_storage().path(f"uploads/{user.id}/{upload_id}.part")
    if not part.exists():
        raise HTTPException(404, "Upload not found")
    size = part.stat().st_size
    if offset != size:
        return {"offset": size, "complete": False}  # client resumes from the server's offset
    data = await request.body()
    if len(data) > CHUNK_MAX:
        raise HTTPException(413, "Chunk too large")
    if size + len(data) > get_settings().max_upload_mb * 1024 * 1024:
        raise HTTPException(413, f"File too large (max {get_settings().max_upload_mb} MB)")
    with open(part, "ab") as f:
        f.write(data)
    size += len(data)
    if final:
        os.replace(part, get_storage().path(f"uploads/{user.id}/{upload_id}"))
        return {"offset": size, "complete": True}
    return {"offset": size, "complete": False}


@router.post("/projects/upload")
def create_from_upload(body: UploadProjectIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    if not re.fullmatch(r"[0-9a-f]{32}", body.upload_id):
        raise HTTPException(404)
    f = get_storage().path(f"uploads/{user.id}/{body.upload_id}")
    if not f.exists():
        raise HTTPException(400, "Upload is not complete yet")
    from ..engine import media

    try:
        info = media.probe(f)
    except media.MediaError as e:
        raise HTTPException(422, "We couldn't read this file. Please upload an MP4, MOV or WebM video.") from e
    if not info["width"] or not info["has_audio"]:
        raise HTTPException(422, "This file needs both video and audio.")
    title = os.path.splitext(os.path.basename(body.filename))[0][:200] or "Uploaded video"
    p = _create(db, user, source_type="upload", source_key=body.upload_id, title=title,
                duration_s=info["duration"], options=body.options.dump(), language=body.options.language)
    return {"project": project_out(p), "usage": usage_summary(db, user)}


@router.get("/projects")
def list_projects(user: User = Depends(current_user), db: Session = Depends(get_db)):
    ps = db.scalars(select(Project).where(Project.user_id == user.id).order_by(Project.created_at.desc()))
    return {"projects": [project_out(p) for p in ps]}


def _own(db: Session, user: User, pid: str) -> Project:
    p = db.get(Project, pid)
    if not p or p.user_id != user.id:
        raise HTTPException(404, "Project not found")
    return p


@router.get("/projects/{pid}")
def get_project(pid: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    return {"project": project_out(_own(db, user, pid), with_clips=True)}


@router.get("/projects/{pid}/transcript")
def transcript(pid: str, start: float = 0, end: float = 1e9, user: User = Depends(current_user),
               db: Session = Depends(get_db)):
    p = _own(db, user, pid)
    return {"words": [list(w) for w in words_in(project_words(db, p), start, end)]}


@router.delete("/projects/{pid}")
def delete_project(pid: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    p = _own(db, user, pid)
    cleanup_project_files(p)
    db.delete(p)
    db.commit()
    return {"ok": True}


@router.post("/projects/{pid}/retry")
def retry(pid: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    p = _own(db, user, pid)
    if p.status != "failed":
        raise HTTPException(400, "Only failed projects can be retried")
    try:
        check_new_video(db, user)
    except QuotaError as e:
        raise _quota_http(e) from e
    consume_video(db, user, p.id, 0)
    p.status, p.stage, p.progress, p.error = "queued", "Queued", 0, ""
    db.commit()
    enqueue(db, "analyze", p.id)
    return {"project": project_out(p)}


@router.get("/clips/recent")
def recent_exports(user: User = Depends(current_user), db: Session = Depends(get_db)):
    from ..serializers import clip_out

    q = select(Clip).join(Project).where(Project.user_id == user.id, Clip.export_status == "done") \
        .order_by(Clip.created_at.desc()).limit(50)
    return {"clips": [clip_out(c, user.id) | {"project_title": c.project.title} for c in db.scalars(q)]}
