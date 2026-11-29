from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..auth import current_user
from ..db import get_db
from ..engine.captions import TEMPLATES
from ..models import Clip, User
from ..pipeline import project_words, words_in
from ..plans import QuotaError, check_and_consume_export, plan_of
from ..serializers import clip_out
from ..worker import enqueue

router = APIRouter(prefix="/api", tags=["clips"])

RENDER_KEYS = {"template", "aspect", "layout", "show_hook", "hook_text", "captions", "style"}


def _own(db: Session, user: User, cid: str) -> Clip:
    c = db.get(Clip, cid)
    if not c or c.project.user_id != user.id:
        raise HTTPException(404, "Clip not found")
    return c


@router.get("/templates")
def templates():
    return {"templates": [{"id": k, **v} for k, v in TEMPLATES.items()]}


@router.get("/clips/{cid}")
def get_clip(cid: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    c = _own(db, user, cid)
    p = c.project
    pad = 30.0
    words = words_in(project_words(db, p), max(0, c.start - pad), c.end + pad)
    from ..serializers import project_out

    return {"clip": clip_out(c, user.id), "project": project_out(p), "words": [list(w) for w in words],
            "window": [max(0, c.start - pad), min(p.duration_s or c.end + pad, c.end + pad)]}


class ClipPatch(BaseModel):
    title: str | None = Field(default=None, max_length=300)
    caption_text: str | None = Field(default=None, max_length=2000)
    start: float | None = None
    end: float | None = None
    liked: bool | None = None
    edits: dict | None = None


@router.patch("/clips/{cid}")
def patch_clip(cid: str, body: ClipPatch, user: User = Depends(current_user), db: Session = Depends(get_db)):
    c = _own(db, user, cid)
    render_changed = False
    if body.title is not None:
        c.title = body.title
    if body.caption_text is not None:
        c.caption_text = body.caption_text
    if body.liked is not None:
        c.liked = body.liked
    if body.start is not None or body.end is not None:
        s = body.start if body.start is not None else c.start
        e = body.end if body.end is not None else c.end
        dur = c.project.duration_s or e
        if not (0 <= s < e <= dur + 0.5) or e - s < 1 or e - s > 600:
            raise HTTPException(422, "Clip must be between 1 second and 10 minutes long")
        if (s, e) != (c.start, c.end):
            c.start, c.end = round(s, 2), round(e, 2)
            render_changed = True
    if body.edits is not None:
        ed = dict(c.edits or {})
        for k, v in body.edits.items():
            if k not in RENDER_KEYS:
                continue
            if k == "template" and v not in TEMPLATES:
                raise HTTPException(422, "Unknown caption template")
            if k == "captions" and v is not None:
                if not isinstance(v, list) or len(v) > 3000:
                    raise HTTPException(422, "Bad captions")
                v = [[float(w[0]), float(w[1]), str(w[2])[:60]] for w in v]
            if ed.get(k) != v:
                ed[k] = v
                render_changed = True
        c.edits = ed
    if render_changed and c.export_status == "done":
        c.export_status = "outdated"
    db.commit()
    return {"clip": clip_out(c, user.id)}


@router.post("/clips/{cid}/export")
def export_clip(cid: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    c = _own(db, user, cid)
    if c.export_status in ("queued", "rendering"):
        return {"clip": clip_out(c, user.id)}
    try:
        check_and_consume_export(db, user, c.project_id, c.id)
    except QuotaError as e:
        raise HTTPException(402, {"code": e.code, "message": str(e)}) from e
    c.export_status, c.export_progress, c.export_error = "queued", 0, ""
    db.commit()
    enqueue(db, "export", c.id)
    return {"clip": clip_out(c, user.id), "plan": plan_of(user).id}
