import uuid

from fastapi import APIRouter, Depends, HTTPException, UploadFile
from fastapi.responses import FileResponse, PlainTextResponse
from pydantic import BaseModel, Field
from sqlalchemy import select

from ..deps import Ctx, get_ctx
from ..engine import media
from ..engine.captions import TEMPLATES
from ..engine.edit import detect_fillers, detect_silences
from ..models import Clip, Comment, Member, Project
from ..notify import notify
from ..pipeline import clip_cuts, preview_source, project_words, suggest_frames, transcript_srt, words_in
from ..plans import QuotaError, check_and_consume_export, plan_of
from ..providers import registry
from ..providers.ai import cover_texts, hook_ideas, llm_available, translate_lines
from ..serializers import clip_out, comment_out, media_url, project_out
from ..storage import get_storage, work_dir
from ..worker import enqueue

router = APIRouter(prefix="/api", tags=["clips"])

RENDER_KEYS = {"template", "aspect", "layout", "show_hook", "hook_text", "captions", "style", "cuts",
               "remove_fillers", "aggressive_fillers", "remove_silences", "silence_gap", "keywords", "brand",
               "progress_bar", "cover_in_video", "caption_lang"}
STATUSES = ("draft", "review", "changes", "approved", "scheduled", "posted")


def own_clip(ctx: Ctx, cid: str) -> Clip:
    c = ctx.db.get(Clip, cid)
    if not c or c.project.workspace_id != ctx.ws.id:
        raise HTTPException(404, "Clip not found")
    return c


@router.get("/templates")
def templates():
    return {"templates": [{"id": k, **v} for k, v in TEMPLATES.items()]}


def _editor_payload(ctx: Ctx, c: Clip) -> dict:
    p = c.project
    pad = 30.0
    words = words_in(project_words(ctx.db, p), max(0, c.start - pad), c.end + pad)
    src = preview_source(p, c)
    clip_words = words_in(words, c.start, c.end)
    comments = ctx.db.scalars(select(Comment).where(Comment.clip_id == c.id).order_by(Comment.created_at)).all()
    return {"clip": clip_out(c), "project": project_out(p), "words": [list(w) for w in words],
            "window": [max(0, c.start - pad), min(p.duration_s or c.end + pad, c.end + pad)],
            "preview": {"url": media_url(src[0]), "start": src[1]} if src else None,
            "fillers": [list(clip_words[i]) for i in detect_fillers(clip_words, True)],
            "strong_fillers": [list(clip_words[i]) for i in detect_fillers(clip_words, False)],
            "silences": detect_silences(clip_words, c.start, c.end, float((c.edits or {}).get("silence_gap") or 0.7)),
            "cuts": clip_cuts(words, c), "comments": [comment_out(x) for x in comments],
            "ai": llm_available(), "plan": plan_of(ctx.ws).id}


@router.get("/clips/{cid}")
def get_clip(cid: str, ctx: Ctx = Depends(get_ctx)):
    return _editor_payload(ctx, own_clip(ctx, cid))


class ClipPatch(BaseModel):
    title: str | None = Field(default=None, max_length=300)
    caption_text: str | None = Field(default=None, max_length=2200)
    hashtags: list[str] | None = None
    start: float | None = None
    end: float | None = None
    liked: bool | None = None
    status: str | None = None
    assignee_id: str | None = None
    edits: dict | None = None


@router.patch("/clips/{cid}")
def patch_clip(cid: str, body: ClipPatch, ctx: Ctx = Depends(get_ctx)):
    c = own_clip(ctx, cid)
    render_changed = False
    if body.title is not None:
        c.title = body.title
    if body.caption_text is not None:
        c.caption_text = body.caption_text
    if body.hashtags is not None:
        c.hashtags = [h if h.startswith("#") else f"#{h}" for h in body.hashtags if h.strip()][:15]
    if body.liked is not None:
        c.liked = body.liked
    if body.assignee_id is not None:
        c.assignee_id = body.assignee_id or None
        if body.assignee_id and body.assignee_id != ctx.user.id:
            notify([body.assignee_id], "assigned", f"{ctx.user.name} assigned you a clip", c.title[:120],
                   f"/clips/{c.id}")
    if body.status is not None:
        if body.status not in STATUSES:
            raise HTTPException(422, "Unknown status")
        if body.status != c.status:
            ctx.log(f"moved “{c.title[:50]}” to {body.status}", f"/clips/{c.id}", c.project.client_id)
            if body.status == "review" and c.project.client_id:
                from ..models import Client
                from ..notify import email_html, send_email

                cl = ctx.db.get(Client, c.project.client_id)
                if cl and cl.contact_email:
                    from ..config import get_settings

                    link = f"{get_settings().public_base_url.rstrip('/')}/review/{cl.review_token}"
                    wl = ctx.ws.white_label or {}
                    send_email(cl.contact_email, f"New clip ready for review: {c.title[:60]}", email_html(
                        "A clip is ready for your review", f"“{c.title}” is waiting for your approval.",
                        "Review clips", link, brand=wl.get("name") or ctx.ws.name))
        c.status = body.status
    if body.start is not None or body.end is not None:
        s = body.start if body.start is not None else c.start
        e = body.end if body.end is not None else c.end
        dur = c.project.duration_s or e
        if not (0 <= s < e <= dur + 0.5) or e - s < 1 or e - s > 600:
            raise HTTPException(422, "Clip must be between 1 second and 10 minutes long")
        if (round(s, 2), round(e, 2)) != (c.start, c.end):
            c.start, c.end = round(s, 2), round(e, 2)
            render_changed = True
            if c.preview_status == "ready":
                pv = (c.edits or {}).get("_preview", {})
                c.preview_status = "stale" if pv else c.preview_status
    if body.edits is not None:
        ed = dict(c.edits or {})
        for k, v in body.edits.items():
            if k not in RENDER_KEYS:
                continue
            if k == "template" and v not in TEMPLATES:
                raise HTTPException(422, "Unknown caption template")
            if k == "captions" and v is not None:
                if not isinstance(v, list) or len(v) > 4000:
                    raise HTTPException(422, "Bad captions")
                v = [[float(w[0]), float(w[1]), str(w[2])[:60]] for w in v]
            if k == "cuts" and v is not None:
                v = [[round(float(a), 3), round(float(b), 3)] for a, b in v][:500]
            if ed.get(k) != v:
                ed[k] = v
                render_changed = True
        c.edits = ed
    if render_changed and c.export_status == "done":
        c.export_status = "outdated"
    ctx.db.commit()
    return _editor_payload(ctx, c)


@router.post("/clips/{cid}/export")
def export_clip(cid: str, ctx: Ctx = Depends(get_ctx)):
    c = own_clip(ctx, cid)
    if c.export_status in ("queued", "rendering"):
        return {"clip": clip_out(c)}
    try:
        check_and_consume_export(ctx.db, ctx.ws, ctx.user.id, c.project_id, c.id)
    except QuotaError as e:
        raise HTTPException(402, {"code": e.code, "message": str(e)}) from e
    c.export_status, c.export_progress, c.export_error = "queued", 0, ""
    ctx.db.commit()
    enqueue(ctx.db, "export", c.id)
    return {"clip": clip_out(c)}


class BatchIn(BaseModel):
    clip_ids: list[str] = Field(min_length=1, max_length=30)


@router.post("/clips/export-batch")
def export_batch(body: BatchIn, ctx: Ctx = Depends(get_ctx)):
    done, errors = [], []
    for cid in body.clip_ids:
        try:
            done.append(export_clip(cid, ctx)["clip"])
        except HTTPException as e:
            errors.append({"clip_id": cid, "message": e.detail["message"] if isinstance(e.detail, dict) else e.detail})
            if e.status_code == 402:
                break
    return {"clips": done, "errors": errors}


@router.post("/clips/{cid}/preview")
def request_preview(cid: str, ctx: Ctx = Depends(get_ctx)):
    """YouTube clips: fetch a cheap 360p section so the editor shows a true 9:16 preview."""
    c = own_clip(ctx, cid)
    if c.project.source_type != "youtube" or c.preview_status in ("queued",):
        return {"preview_status": c.preview_status}
    if c.preview_status == "ready" and preview_source(c.project, c):
        return {"preview_status": "ready"}
    c.preview_status = "queued"
    ctx.db.commit()
    enqueue(ctx.db, "preview", c.id)
    return {"preview_status": "queued"}


@router.get("/clips/{cid}/captions.{fmt}")
def clip_captions(cid: str, fmt: str, ctx: Ctx = Depends(get_ctx)):
    if fmt not in ("srt", "vtt"):
        raise HTTPException(404)
    c = own_clip(ctx, cid)
    words = [tuple(w) for w in (c.edits or {}).get("captions") or []] or project_words(ctx.db, c.project)
    body = transcript_srt(words_in(words, c.start, c.end), offset=c.start, vtt=fmt == "vtt")
    return PlainTextResponse(body, headers={"Content-Disposition": f'attachment; filename="captions.{fmt}"'})


# ------------------------------------------------------------------ AI helpers
def _clip_text(ctx: Ctx, c: Clip) -> str:
    return " ".join(w[2] for w in words_in(project_words(ctx.db, c.project), c.start, c.end))


def _need_ai():
    if not llm_available():
        raise HTTPException(503, "AI writing is not configured (set GROQ_API_KEY).")


@router.post("/clips/{cid}/hooks")
def hooks(cid: str, ctx: Ctx = Depends(get_ctx)):
    _need_ai()
    c = own_clip(ctx, cid)
    text = _clip_text(ctx, c)
    try:
        res = registry.llm_call("hooks", lambda: hook_ideas(text, c.title, c.project.language),
                                trial=plan_of(ctx.ws).id == "trial", ws=ctx.ws.id, chars=len(text))
    except Exception as e:
        raise HTTPException(502, "AI is busy, please try again.") from e
    return {"hooks": res}


@router.post("/clips/{cid}/cover-texts")
def cover_text(cid: str, ctx: Ctx = Depends(get_ctx)):
    _need_ai()
    c = own_clip(ctx, cid)
    text = _clip_text(ctx, c)
    try:
        res = registry.llm_call("cover_texts", lambda: cover_texts(text, c.title, c.project.language),
                                trial=plan_of(ctx.ws).id == "trial", ws=ctx.ws.id, chars=len(text))
    except Exception as e:
        raise HTTPException(502, "AI is busy, please try again.") from e
    return {"texts": res}


class TranslateIn(BaseModel):
    lang: str = Field(max_length=16)


@router.post("/clips/{cid}/translate")
def translate(cid: str, body: TranslateIn, ctx: Ctx = Depends(get_ctx)):
    """Translate captions page by page, keeping each page's timing."""
    _need_ai()
    c = own_clip(ctx, cid)
    words = words_in(project_words(ctx.db, c.project), c.start, c.end)
    if not words:
        raise HTTPException(400, "No speech in this clip")
    pages, cur = [], []
    for w in words:
        cur.append(w)
        if len(cur) >= 6:
            pages.append(cur)
            cur = []
    if cur:
        pages.append(cur)
    lines = [" ".join(w[2] for w in pg) for pg in pages]
    try:
        out = registry.llm_call("translate", lambda: translate_lines(lines, body.lang),
                                trial=plan_of(ctx.ws).id == "trial", ws=ctx.ws.id, chars=sum(map(len, lines)))
    except Exception as e:
        raise HTTPException(502, "Translation failed, please try again.") from e
    new_words = []
    for pg, text in zip(pages, out):
        toks = text.split() or ["…"]
        a, b = pg[0][0], pg[-1][1]
        step = (b - a) / len(toks)
        new_words += [[round(a + i * step, 3), round(a + (i + 1) * step, 3), t] for i, t in enumerate(toks)]
    c.edits = {**(c.edits or {}), "captions": new_words, "caption_lang": body.lang}
    if c.export_status == "done":
        c.export_status = "outdated"
    ctx.db.commit()
    return _editor_payload(ctx, c)


# ------------------------------------------------------------------ cover / thumbnail maker
def _video_for(ctx: Ctx, c: Clip):
    src = preview_source(c.project, c)
    if not src:
        if c.export_status == "done" and get_storage().exists(c.output_key):
            return get_storage().path(c.output_key), c.start
        raise HTTPException(409, {"code": "preview_needed", "message": "Preparing preview — try again in a moment."})
    return get_storage().path(src[0]), src[1]


@router.get("/clips/{cid}/frames")
def frames(cid: str, ctx: Ctx = Depends(get_ctx)):
    c = own_clip(ctx, cid)
    f, off = _video_for(ctx, c)
    ts = suggest_frames(f, c.start - off, c.end - off)
    return {"frames": [round(t + off - c.start, 2) for t in ts]}


@router.get("/clips/{cid}/frame")
def frame(cid: str, t: float, w: int = 1080, ctx: Ctx = Depends(get_ctx)):
    c = own_clip(ctx, cid)
    f, off = _video_for(ctx, c)
    out = work_dir("frames", c.id) / f"{int(t * 100)}_{min(w, 1920)}.jpg"
    if not out.exists():
        at = max(0.0, c.start + t - off)
        media.run(["ffmpeg", "-y", "-v", "error", "-ss", f"{at:.2f}", "-i", str(f), "-frames:v", "1",
                   "-vf", f"scale={min(w, 1920)}:-2", "-q:v", "3", str(out)])
    return FileResponse(out, media_type="image/jpeg", headers={"Cache-Control": "private, max-age=3600"})


@router.post("/clips/{cid}/cover")
async def save_cover(cid: str, tall: UploadFile, wide: UploadFile | None = None, text: str = "", t: float = 0,
                     ctx: Ctx = Depends(get_ctx)):
    c = own_clip(ctx, cid)
    cover = dict(c.cover or {})
    for field_name, up in (("key", tall), ("key_wide", wide)):
        if up is None:
            continue
        data = await up.read()
        if len(data) > 8 * 1024 * 1024 or not data[:8].startswith(b"\x89PNG") and not data[:3] == b"\xff\xd8\xff":
            raise HTTPException(422, "Cover must be a PNG or JPEG under 8 MB")
        ext = "png" if data[:4] == b"\x89PNG" else "jpg"
        key = f"covers/{ctx.ws.id}/{c.id}/{field_name}-{uuid.uuid4().hex[:6]}.{ext}"
        get_storage().path(key).write_bytes(data)
        if cover.get(field_name):
            get_storage().delete_prefix(cover[field_name])
        cover[field_name] = key
    cover.update({"text": text[:120], "t": t})
    c.cover = cover
    if (c.edits or {}).get("cover_in_video") and c.export_status == "done":
        c.export_status = "outdated"
    ctx.db.commit()
    return {"clip": clip_out(c)}


# ------------------------------------------------------------------ comments
class CommentIn(BaseModel):
    text: str = Field(min_length=1, max_length=2000)
    t: float | None = None


@router.post("/clips/{cid}/comments")
def add_comment(cid: str, body: CommentIn, ctx: Ctx = Depends(get_ctx)):
    c = own_clip(ctx, cid)
    cm = Comment(clip_id=c.id, user_id=ctx.user.id, author=ctx.user.name or ctx.user.email, t=body.t, text=body.text)
    ctx.db.add(cm)
    ctx.db.commit()
    others = [m.user_id for m in ctx.db.scalars(select(Member).where(Member.workspace_id == ctx.ws.id))
              if m.user_id != ctx.user.id]
    mentioned = [m for m in others if "@" in body.text]
    if mentioned:
        notify(mentioned, "comment", f"{ctx.user.name} commented on a clip", body.text[:140], f"/clips/{c.id}")
    return {"comment": comment_out(cm)}


@router.patch("/comments/{comment_id}")
def resolve_comment(comment_id: str, ctx: Ctx = Depends(get_ctx)):
    cm = ctx.db.get(Comment, comment_id)
    if not cm or own_clip(ctx, cm.clip_id) is None:
        raise HTTPException(404)
    cm.resolved = not cm.resolved
    ctx.db.commit()
    return {"comment": comment_out(cm)}


_ = Project
