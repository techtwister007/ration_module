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
               "progress_bar", "cover_in_video", "caption_lang", "broll", "emoji_on", "emojis", "dub_lang", "dub_on"}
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
    if "liked" in body.model_fields_set:  # explicit null = "no opinion" (undo a thumbs up/down)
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
            if k == "broll" and v is not None:
                if not isinstance(v, list):
                    raise HTTPException(422, "Bad b-roll")
                v = [{"t": round(float(x["t"]), 2), "dur": round(min(max(float(x.get("dur", 2.5)), 1), 6), 2),
                      "query": str(x.get("query", ""))[:60], "on": bool(x.get("on", True)),
                      "pick": {k2: str((x.get("pick") or {}).get(k2, ""))[:600]
                               for k2 in ("id", "url", "thumb", "provider", "credit")},
                      "options": [{k2: str(o.get(k2, ""))[:600] for k2 in ("id", "url", "thumb", "provider", "credit")}
                                  for o in (x.get("options") or [])[:6]]}
                     for x in v[:6] if x.get("pick")]
            if k == "emojis" and v is not None:
                v = [{"t": round(float(x["t"]), 2), "e": str(x["e"])[:8], "word": str(x.get("word", ""))[:30]}
                     for x in v[:20] if x.get("e")]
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


# ------------------------------------------------------------------ AI B-roll
def _broll_search(query: str, portrait: bool, ws: str, trial: bool) -> list[dict]:
    res, _ = registry.run_chain("broll_providers", "search", lambda pr: pr.search(query, portrait), trial=trial,
                                ws=ws, allow_none=True)
    return res or []


@router.post("/clips/{cid}/broll/suggest")
def broll_suggest(cid: str, ctx: Ctx = Depends(get_ctx)):
    """Plan cutaways for this clip and find stock footage for each (saved as edits.broll, all switched on)."""
    from ..providers.broll import plan_broll

    c = own_clip(ctx, cid)
    if not registry.providers("broll_providers") or not any(p.available() for p in registry.providers("broll_providers")):
        raise HTTPException(503, "B-roll is not configured (set PEXELS_API_KEY — it's free).")
    trial = plan_of(ctx.ws).id == "trial"
    words = [(w[0] - c.start, w[1] - c.start, w[2]) for w in words_in(project_words(ctx.db, c.project), c.start, c.end)]
    try:
        plan = registry.llm_call("broll_plan", lambda: plan_broll(words, c.end - c.start, c.project.language,
                                                                   (c.edits or {}).get("keywords")),
                                 trial=trial, ws=ctx.ws.id, chars=sum(len(w[2]) for w in words))
    except Exception as e:
        raise HTTPException(502, "AI is busy, please try again.") from e
    portrait = (c.edits or {}).get("aspect", "9:16") in ("9:16", "4:5")
    items = []
    for it in plan:
        opts = _broll_search(it["query"], portrait, ctx.ws.id, trial)
        if opts:
            items.append({**it, "on": True, "pick": opts[0], "options": opts[:4]})
    if not items:
        raise HTTPException(404, "No matching stock footage found for this clip.")
    c.edits = {**(c.edits or {}), "broll": items}
    ctx.db.commit()
    return {"broll": items, "clip": clip_out(c)}


class BrollSearch(BaseModel):
    query: str = Field(min_length=2, max_length=60)


@router.post("/clips/{cid}/broll/search")
def broll_search(cid: str, body: BrollSearch, ctx: Ctx = Depends(get_ctx)):
    c = own_clip(ctx, cid)
    portrait = (c.edits or {}).get("aspect", "9:16") in ("9:16", "4:5")
    return {"options": _broll_search(body.query, portrait, ctx.ws.id, plan_of(ctx.ws).id == "trial")[:6]}


# ------------------------------------------------------------------ performance (learning loop input)
class StatsIn(BaseModel):
    url: str | None = Field(default=None, max_length=500)
    platform: str | None = Field(default=None, max_length=24)
    views: int | None = Field(default=None, ge=0)
    likes: int | None = Field(default=None, ge=0)
    comments: int | None = Field(default=None, ge=0)


def youtube_stats(url: str) -> dict | None:
    """Public view/like/comment counts for a YouTube video or Short (YouTube Data API, 1 quota unit)."""
    import httpx

    from ..config import get_settings
    from ..providers.youtube import parse_video_id

    vid = parse_video_id(url or "")
    key = get_settings().youtube_api_key
    if not vid or not key:
        return None
    r = httpx.get("https://www.googleapis.com/youtube/v3/videos", timeout=15,
                  params={"id": vid, "part": "statistics", "key": key})
    if r.status_code != 200 or not r.json().get("items"):
        return None
    st = r.json()["items"][0]["statistics"]
    return {"views": int(st.get("viewCount", 0)), "likes": int(st.get("likeCount", 0)),
            "comments": int(st.get("commentCount", 0)), "source": "youtube_api"}


@router.post("/clips/{cid}/stats")
def set_stats(cid: str, body: StatsIn, ctx: Ctx = Depends(get_ctx)):
    """Record how a posted clip performed: a YouTube link is fetched automatically, other platforms are typed in."""
    from datetime import datetime, timezone

    c = own_clip(ctx, cid)
    st = dict(c.stats or {})
    for k in ("url", "platform", "views", "likes", "comments"):
        v = getattr(body, k)
        if v is not None:
            st[k] = v
    if st.get("url") and ("youtu" in st["url"]) and body.views is None:
        try:
            yt = youtube_stats(st["url"])
        except Exception:
            yt = None
        if yt:
            st.update(yt)
            st["platform"] = st.get("platform") or "youtube"
    if "source" not in st or body.views is not None:
        st["source"] = "manual" if body.views is not None else st.get("source", "")
    st["fetched_at"] = datetime.now(timezone.utc).isoformat()
    c.stats = st
    if c.status != "posted" and st.get("views") is not None:
        c.status = "posted"
    ctx.db.commit()
    return {"clip": clip_out(c)}


# ------------------------------------------------------------------ AI director preview
@router.get("/clips/{cid}/director")
def director_preview(cid: str, ctx: Ctx = Depends(get_ctx)):
    """Run the reframing director on the preview source so the editor shows the real framing before export.
    Returns per-segment layout and crop centres sampled every 0.25 s (cached per clip range/aspect/layout)."""
    from ..engine import reframe
    from ..engine.render import out_size

    c = own_clip(ctx, cid)
    ed = c.edits or {}
    layout, aspect = ed.get("layout", "auto"), ed.get("aspect", "9:16")
    key = f"{c.start}-{c.end}-{aspect}-{layout}"
    cached = (c.ai or {}).get("director")
    if cached and cached.get("key") == key:
        return cached
    src = preview_source(c.project, c)
    if not src:
        raise HTTPException(409, "Preview is not ready yet")
    path, off = get_storage().path(src[0]), src[1]
    info = media.probe(path)
    W, H = out_size(aspect, 360)
    crop_frac = info["height"] * (W / H) / max(info["width"], 1)
    if crop_frac >= 0.97:
        out = {"key": key, "segments": [{"t0": 0, "t1": c.end - c.start, "kind": "fit" if layout != "center" else "crop"}]}
    else:
        sc = reframe.scan(path, max(c.start - off, 0), c.end - off, fps=4)
        segs = reframe.plan(sc, crop_frac, "track" if layout == "track" else "auto")
        two = sorted(sc.tracks, key=lambda t: -len(t.frames))[:2]
        if layout == "split" and len(two) == 2:  # explicit split: the two most visible people, whole clip
            import numpy as np

            med = sorted((reframe.Face(*(float(np.median([getattr(f, k) for f in t.frames.values()]))
                                         for k in ("x", "y", "w", "h"))) for t in two), key=lambda f: f.cx)
            segs = [reframe.Segment(0, c.end - c.start, "split", split=tuple(med))]
        out_segs = []
        for s in segs:
            d: dict = {"t0": round(s.t0, 2), "t1": round(s.t1, 2), "kind": s.kind}
            if s.kind == "crop":
                d["xs"] = [round(s.x_at(t / 4, sc.fps), 3) for t in range(int((s.t1 - s.t0) * 4) + 1)]
            if s.kind == "split" and s.split:
                d["faces"] = [{"cx": round(f.cx, 3), "cy": round(f.cy, 3), "w": round(f.w, 3), "h": round(f.h, 3)}
                              for f in s.split]
            out_segs.append(d)
        out = {"key": key, "segments": out_segs, "crop_frac": round(crop_frac, 4), "people": len(sc.tracks),
               "detector": sc.detector}
    c.ai = {**(c.ai or {}), "director": out}
    ctx.db.commit()
    return out


# ------------------------------------------------------------------ animated emoji
@router.post("/clips/{cid}/emojis/suggest")
def emojis_suggest(cid: str, ctx: Ctx = Depends(get_ctx)):
    """Place emoji on emotional/concrete words (AI when available, keyword list otherwise) and switch them on."""
    from ..engine import emoji as emo

    c = own_clip(ctx, cid)
    words = [(w[0] - c.start, w[1] - c.start, w[2]) for w in words_in(project_words(ctx.db, c.project), c.start, c.end)]
    if (c.edits or {}).get("captions"):
        words = [(float(w[0]) - c.start, float(w[1]) - c.start, str(w[2])) for w in c.edits["captions"]
                 if c.start <= float(w[0]) < c.end]
    dur = c.end - c.start
    items = []
    if llm_available():
        try:
            items = registry.llm_call("emojis", lambda: emo.plan_emojis_llm(words, dur),
                                      trial=plan_of(ctx.ws).id == "trial", ws=ctx.ws.id, chars=sum(len(w[2]) + 6 for w in words))
        except Exception:
            items = []
    if not items:
        items = emo.plan_emojis(words, dur)
    c.edits = {**(c.edits or {}), "emojis": items, "emoji_on": True}
    if c.export_status == "done":
        c.export_status = "outdated"
    ctx.db.commit()
    return {"emojis": items, "clip": clip_out(c)}


# ------------------------------------------------------------------ AI dubbing
@router.get("/dub/voices")
def dub_voices(lang: str = "hi", ctx: Ctx = Depends(get_ctx)):
    """Voices for a target language from the first provider that speaks it (+ whether cloning is possible)."""
    p = registry.tts_for(lang)
    if p is None:
        return {"provider": "", "voices": [], "clone": False, "translate": llm_available()}
    try:
        voices = p.voices(lang)
    except Exception:
        voices = []
    return {"provider": p.name, "voices": voices, "clone": hasattr(p, "clone"),
            "translate": llm_available() or "mock" in [x.name for x in registry.providers("tts_providers")]}


class DubIn(BaseModel):
    lang: str = Field(min_length=2, max_length=16)
    voice: str = Field(default="", max_length=80)
    mode: str = Field(default="duck", pattern="^(duck|replace)$")
    clone: bool = False


@router.post("/clips/{cid}/dub")
def start_dub(cid: str, body: DubIn, ctx: Ctx = Depends(get_ctx)):
    c = own_clip(ctx, cid)
    if plan_of(ctx.ws).id == "trial":
        raise HTTPException(402, detail={"code": "upgrade", "message": "AI dubbing is available on paid plans."})
    if registry.tts_for(body.lang) is None:
        raise HTTPException(503, "No dubbing voice is configured for this language.")
    if c.end - c.start > 300:
        raise HTTPException(422, "Dubbing works on clips up to 5 minutes.")
    c.ai = {**(c.ai or {}), "dub": {"status": "running", "lang": body.lang, "voice": body.voice,
                                    "mode": body.mode, "clone": body.clone}}
    ctx.db.commit()
    enqueue(ctx.db, "dub", c.id)
    return {"clip": clip_out(c)}
