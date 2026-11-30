import io
import os
import re
import uuid
import zipfile

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import PlainTextResponse, StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..deps import Ctx, get_ctx
from ..engine import media
from ..models import BrandKit, Clip, Project
from ..pipeline import cleanup_project_files, project_words, transcript_srt, words_in
from ..plans import QuotaError, check_new_video, consume_video, plan_of, usage_summary
from ..providers.youtube import parse_video_id
from ..serializers import clip_out, project_out
from ..storage import get_storage
from ..worker import enqueue

router = APIRouter(prefix="/api", tags=["projects"])
CHUNK_MAX = 16 * 1024 * 1024


class Options(BaseModel):
    clip_length: str = "auto"
    genre: str = "auto"
    prompt: str = Field(default="", max_length=300)
    language: str = "auto"
    template: str | None = None
    aspect: str | None = None
    layout: str = "auto"
    max_clips: int = Field(default=10, ge=1, le=30)
    remove_fillers: bool = False
    from_: float | None = Field(default=None, alias="from")
    to: float | None = None
    model_config = {"populate_by_name": True}

    def dump(self) -> dict:
        return {k: v for k, v in self.model_dump(by_alias=True).items() if v is not None}


class LinkIn(BaseModel):
    url: str
    options: Options = Options()
    client_id: str | None = None
    brand_kit_id: str | None = None


class BulkIn(BaseModel):
    urls: list[str] = Field(min_length=1, max_length=20)
    options: Options = Options()
    client_id: str | None = None
    brand_kit_id: str | None = None


class UploadProjectIn(BaseModel):
    upload_id: str
    filename: str = "video.mp4"
    options: Options = Options()
    client_id: str | None = None
    brand_kit_id: str | None = None


def _quota_http(e: QuotaError) -> HTTPException:
    return HTTPException(402, {"code": e.code, "message": str(e)})


def _kit_id(ctx: Ctx, kit_id: str | None, client_id: str | None) -> str | None:
    if kit_id:
        k = ctx.db.get(BrandKit, kit_id)
        if not k or k.workspace_id != ctx.ws.id:
            raise HTTPException(404, "Brand kit not found")
        return k.id
    if client_id:  # default to the client's kit
        k = ctx.db.scalar(select(BrandKit).where(BrandKit.workspace_id == ctx.ws.id, BrandKit.client_id == client_id))
        return k.id if k else None
    return None


def _create(ctx: Ctx, client_id: str | None, kit_id: str | None, count: int = 1, **kw) -> Project:
    client = ctx.client(client_id)
    try:
        check_new_video(ctx.db, ctx.ws, client, count)
    except QuotaError as e:
        raise _quota_http(e) from e
    p = Project(user_id=ctx.user.id, workspace_id=ctx.ws.id, client_id=client_id,
                brand_kit_id=_kit_id(ctx, kit_id, client_id), **kw)
    ctx.db.add(p)
    ctx.db.flush()
    consume_video(ctx.db, ctx.ws, ctx.user.id, p.id, client_id)
    ctx.log(f"started a project: {p.title[:60]}", f"/projects/{p.id}", client_id)
    ctx.db.commit()
    enqueue(ctx.db, "analyze", p.id)
    return p


@router.get("/youtube/preview")
def youtube_preview(url: str, ctx: Ctx = Depends(get_ctx)):
    from ..providers import registry
    from ..providers.base import ProviderFailed
    from ..providers.youtube import canonical_url

    vid = parse_video_id(url)
    if not vid:
        raise HTTPException(422, "That doesn't look like a YouTube link.")
    plan = plan_of(ctx.ws)
    try:
        meta, _ = registry.run_chain("metadata_providers", "metadata", lambda pr: pr.metadata(canonical_url(vid), vid),
                                     trial=plan.id == "trial", ws=ctx.ws.id)
    except ProviderFailed as e:
        return {"video_id": vid, "title": "", "duration_s": 0, "channel": "", "error": str(e)[:300],
                "thumbnail_url": f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg", "max_minutes": plan.max_minutes}
    return {"video_id": vid, "title": meta.title, "duration_s": meta.duration_s, "channel": meta.channel,
            "thumbnail_url": meta.thumbnail_url or f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg",
            "language": meta.language, "has_captions": meta.has_captions, "max_minutes": plan.max_minutes}


@router.post("/projects/link")
def create_from_link(body: LinkIn, ctx: Ctx = Depends(get_ctx)):
    vid = parse_video_id(body.url)
    if not vid:
        raise HTTPException(422, "That doesn't look like a YouTube link. Paste a youtube.com or youtu.be URL.")
    p = _create(ctx, body.client_id, body.brand_kit_id, source_type="youtube", source_url=body.url.strip(),
                source_key=vid, title="Fetching video…", thumbnail_url=f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg",
                options=body.options.dump(), language=body.options.language)
    return {"project": project_out(p), "usage": usage_summary(ctx.db, ctx.ws)}


@router.post("/projects/bulk")
def create_bulk(body: BulkIn, ctx: Ctx = Depends(get_ctx)):
    if not plan_of(ctx.ws).bulk:
        raise HTTPException(402, {"code": "feature", "message": "Bulk create is part of Pro and Agency plans."})
    vids = []
    for u in body.urls:
        v = parse_video_id(u)
        if v and v not in vids:
            vids.append(v)
    if not vids:
        raise HTTPException(422, "No valid YouTube links found.")
    try:
        check_new_video(ctx.db, ctx.ws, ctx.client(body.client_id), len(vids))
    except QuotaError as e:
        raise _quota_http(e) from e
    created = []
    for v in vids:
        created.append(_create(ctx, body.client_id, body.brand_kit_id, source_type="youtube",
                               source_url=f"https://youtu.be/{v}", source_key=v, title="Fetching video…",
                               thumbnail_url=f"https://i.ytimg.com/vi/{v}/hqdefault.jpg", options=body.options.dump(),
                               language=body.options.language))
    return {"projects": [project_out(p) for p in created], "usage": usage_summary(ctx.db, ctx.ws)}


# ---- resumable chunked upload
@router.post("/uploads")
def upload_init(ctx: Ctx = Depends(get_ctx)):
    uid = uuid.uuid4().hex
    get_storage().path(f"uploads/{ctx.ws.id}/{uid}.part").touch()
    return {"upload_id": uid, "chunk_size": 8 * 1024 * 1024}


def _upload_paths(ctx: Ctx, upload_id: str):
    if not re.fullmatch(r"[0-9a-f]{32}", upload_id):
        raise HTTPException(404)
    st = get_storage()
    return st.path(f"uploads/{ctx.ws.id}/{upload_id}.part"), st.path(f"uploads/{ctx.ws.id}/{upload_id}")


@router.get("/uploads/{upload_id}")
def upload_status(upload_id: str, ctx: Ctx = Depends(get_ctx)):
    part, done = _upload_paths(ctx, upload_id)
    if done.exists():
        return {"offset": done.stat().st_size, "complete": True}
    if not part.exists():
        raise HTTPException(404, "Upload not found")
    return {"offset": part.stat().st_size, "complete": False}


@router.put("/uploads/{upload_id}")
async def upload_chunk(upload_id: str, request: Request, offset: int, final: bool = False, ctx: Ctx = Depends(get_ctx)):
    from ..config import get_settings

    part, done = _upload_paths(ctx, upload_id)
    if not part.exists():
        raise HTTPException(404, "Upload not found")
    size = part.stat().st_size
    if offset != size:
        return {"offset": size, "complete": False}
    data = await request.body()
    if len(data) > CHUNK_MAX:
        raise HTTPException(413, "Chunk too large")
    if size + len(data) > get_settings().max_upload_mb * 1024 * 1024:
        raise HTTPException(413, f"File too large (max {get_settings().max_upload_mb} MB)")
    with open(part, "ab") as f:
        f.write(data)
    size += len(data)
    if final:
        os.replace(part, done)
        return {"offset": size, "complete": True}
    return {"offset": size, "complete": False}


@router.post("/projects/upload")
def create_from_upload(body: UploadProjectIn, ctx: Ctx = Depends(get_ctx)):
    _, f = _upload_paths(ctx, body.upload_id)
    if not f.exists():
        raise HTTPException(400, "Upload is not complete yet")
    try:
        info = media.probe(f)
    except media.MediaError as e:
        raise HTTPException(422, "We couldn't read this file. Please upload an MP4, MOV or WebM video.") from e
    if not info["width"] or not info["has_audio"]:
        raise HTTPException(422, "This file needs both video and audio.")
    title = os.path.splitext(os.path.basename(body.filename))[0][:200] or "Uploaded video"
    p = _create(ctx, body.client_id, body.brand_kit_id, source_type="upload", source_key=body.upload_id, title=title,
                duration_s=info["duration"], options=body.options.dump(), language=body.options.language)
    return {"project": project_out(p), "usage": usage_summary(ctx.db, ctx.ws)}


@router.get("/projects")
def list_projects(client_id: str | None = None, q: str = "", ctx: Ctx = Depends(get_ctx)):
    qry = select(Project).where(Project.workspace_id == ctx.ws.id)
    if client_id:
        qry = qry.where(Project.client_id == client_id)
    if q.strip():
        qry = qry.where(Project.title.ilike(f"%{q.strip()}%"))
    ps = ctx.db.scalars(qry.order_by(Project.created_at.desc()).limit(200))
    return {"projects": [project_out(p) for p in ps]}


@router.get("/projects/{pid}")
def get_project(pid: str, ctx: Ctx = Depends(get_ctx)):
    p = ctx.project(pid)
    out = project_out(p, with_clips=True)
    out["repurpose"] = p.repurpose or {}
    return {"project": out}


@router.get("/projects/{pid}/transcript")
def transcript(pid: str, start: float = 0, end: float = 1e9, ctx: Ctx = Depends(get_ctx)):
    return {"words": [list(w) for w in words_in(project_words(ctx.db, ctx.project(pid)), start, end)]}


@router.get("/projects/{pid}/transcript.{fmt}")
def transcript_file(pid: str, fmt: str, ctx: Ctx = Depends(get_ctx)):
    if fmt not in ("srt", "vtt", "txt"):
        raise HTTPException(404)
    p = ctx.project(pid)
    words = project_words(ctx.db, p)
    body = " ".join(w[2] for w in words) if fmt == "txt" else transcript_srt(words, vtt=fmt == "vtt")
    return PlainTextResponse(body, headers={"Content-Disposition": f'attachment; filename="transcript.{fmt}"'})


@router.delete("/projects/{pid}")
def delete_project(pid: str, ctx: Ctx = Depends(get_ctx)):
    p = ctx.project(pid)
    cleanup_project_files(p)
    ctx.db.delete(p)
    ctx.db.commit()
    return {"ok": True}


@router.post("/projects/{pid}/retry")
def retry(pid: str, ctx: Ctx = Depends(get_ctx)):
    p = ctx.project(pid)
    if p.status != "failed":
        raise HTTPException(400, "Only failed projects can be retried")
    try:
        check_new_video(ctx.db, ctx.ws, ctx.client(p.client_id))
    except QuotaError as e:
        raise _quota_http(e) from e
    consume_video(ctx.db, ctx.ws, ctx.user.id, p.id, p.client_id)
    p.status, p.stage, p.progress, p.error = "queued", "Queued", 0, ""
    ctx.db.commit()
    enqueue(ctx.db, "analyze", p.id)
    return {"project": project_out(p)}


@router.post("/projects/{pid}/repurpose")
def start_repurpose(pid: str, ctx: Ctx = Depends(get_ctx)):
    from ..providers.ai import llm_available

    p = ctx.project(pid)
    if p.status != "ready":
        raise HTTPException(400, "Wait for the project to finish processing.")
    if not llm_available():
        raise HTTPException(503, "AI writing is not configured (set GROQ_API_KEY).")
    if (p.repurpose or {}).get("status") == "running":
        return {"repurpose": p.repurpose}
    p.repurpose = {"status": "running"}
    ctx.db.commit()
    enqueue(ctx.db, "repurpose", p.id)
    return {"repurpose": p.repurpose}


@router.get("/projects/{pid}/zip")
def zip_exports(pid: str, ctx: Ctx = Depends(get_ctx)):
    p = ctx.project(pid)
    st = get_storage()
    files = [(c, st.path(c.output_key)) for c in p.clips if c.export_status == "done" and st.exists(c.output_key)]
    if not files:
        raise HTTPException(404, "No exported clips yet")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_STORED) as z:
        for i, (c, f) in enumerate(files, 1):
            name = re.sub(r"[^\w\- ]+", "", c.title)[:50].strip() or "clip"
            z.write(f, f"{i:02d} {name}.mp4")
            z.writestr(f"{i:02d} {name}.txt", "\n\n".join(filter(None, [c.caption_text, " ".join(c.hashtags or [])])))
    buf.seek(0)
    safe = re.sub(r"[^\w\-]+", "-", p.title)[:40] or "clips"
    return StreamingResponse(buf, media_type="application/zip",
                             headers={"Content-Disposition": f'attachment; filename="{safe}.zip"'})


@router.get("/clips/recent")
def recent_exports(client_id: str | None = None, ctx: Ctx = Depends(get_ctx)):
    q = select(Clip).join(Project).where(Project.workspace_id == ctx.ws.id, Clip.export_status == "done")
    if client_id:
        q = q.where(Project.client_id == client_id)
    rows = ctx.db.scalars(q.order_by(Clip.exported_at.desc()).limit(100)).all()
    return {"clips": [clip_out(c) | {"project_title": c.project.title, "client_id": c.project.client_id} for c in rows]}


@router.get("/board")
def board(client_id: str | None = None, assignee: str | None = None, ctx: Ctx = Depends(get_ctx)):
    """Kanban: clips by status across the workspace (filter by client / assignee; assignee=me)."""
    q = select(Clip).join(Project).where(Project.workspace_id == ctx.ws.id, Project.status == "ready")
    if client_id:
        q = q.where(Project.client_id == client_id)
    if assignee:
        q = q.where(Clip.assignee_id == (ctx.user.id if assignee == "me" else assignee))
    rows = ctx.db.scalars(q.order_by(Clip.updated_at.desc()).limit(300)).all()
    return {"clips": [clip_out(c) | {"project_title": c.project.title, "client_id": c.project.client_id,
                                     "video_id": c.project.source_key if c.project.source_type == "youtube" else ""}
                      for c in rows if c.status != "draft" or c.liked or c.export_status != "none"]}


_ = Session
