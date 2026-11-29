"""The two jobs: ANALYZE (find clips, no video download) and EXPORT (download only
the clip's section, reframe, caption, render)."""
import json
import logging
import re
import shutil
from pathlib import Path

from sqlalchemy import delete, select

from .config import get_settings
from .db import SessionLocal
from .engine import media
from .engine.render import render_clip
from .models import Clip, Project, Transcript, UsageEvent, User
from .plans import plan_of
from .providers import registry
from .providers.ai import LENGTHS
from .providers.base import ClipSuggestion, Meta, ProviderFailed, Word
from .providers.youtube import canonical_url
from .storage import get_storage, work_dir

log = logging.getLogger("pipeline")


class UserFacingError(Exception):
    pass


def _set(db, obj, **kw):
    for k, v in kw.items():
        setattr(obj, k, v)
    db.commit()


def upload_path(project: Project) -> Path:
    return get_storage().path(f"uploads/{project.user_id}/{project.source_key}")


# ------------------------------------------------------------------ helpers
def words_in(words: list[Word], a: float, b: float) -> list[Word]:
    return [w for w in words if w[1] > a and w[0] < b]


def snap(sugg: ClipSuggestion, words: list[Word], lo: float, hi: float, limit: float) -> ClipSuggestion | None:
    """Snap to word boundaries, prefer sentence ends, enforce length range."""
    if not words:
        return None
    a, b = max(0.0, sugg.start), min(sugg.end, limit)
    if b - a < lo * 0.6:
        b = min(a + (lo + hi) / 2, limit)
    if b - a > hi * 1.15:
        b = a + hi
    starts = [w for w in words if w[0] >= a - 1.5]
    if not starts:
        return None
    a = min(starts, key=lambda w: abs(w[0] - a))[0]
    ends = [w for w in words if a + lo * 0.6 <= w[1] <= b + 2.5]
    if ends:
        sentence_ends = [w for w in ends if re.search(r"[.!?।]$", w[2])]
        pool = sentence_ends or ends
        b = min(pool, key=lambda w: abs(w[1] - b))[1]
    if b - a < 3:
        return None
    sugg.start, sugg.end = round(a, 2), round(b + 0.15, 2)
    return sugg


def dedupe(cands: list[ClipSuggestion], n: int) -> list[ClipSuggestion]:
    out: list[ClipSuggestion] = []
    for c in sorted(cands, key=lambda c: -c.score):
        overlap = any(min(c.end, o.end) - max(c.start, o.start) > 0.35 * (c.end - c.start) for o in out)
        if not overlap:
            out.append(c)
        if len(out) >= n:
            break
    return out


# ------------------------------------------------------------------ ANALYZE
def analyze(project_id: str) -> None:
    db = SessionLocal()
    try:
        p = db.get(Project, project_id)
        if not p:
            return
        user = db.get(User, p.user_id)
        plan = plan_of(user)
        trial = plan.id == "trial"
        opts = p.options or {}
        _set(db, p, status="processing", stage="Fetching video details", progress=5, error="")

        meta = Meta(video_id=p.source_key, title=p.title, duration_s=p.duration_s, language=p.language)
        if p.source_type == "youtube":
            url = canonical_url(p.source_key)
            meta, _ = registry.run_chain("metadata_providers", "metadata", lambda pr: pr.metadata(url, p.source_key),
                                         trial=trial)
            _set(db, p, title=meta.title[:300] or p.title, channel=meta.channel[:200],
                 thumbnail_url=meta.thumbnail_url, duration_s=meta.duration_s)
        else:
            info = media.probe(upload_path(p))
            meta.duration_s = info["duration"]
            _set(db, p, duration_s=info["duration"])
            thumb_key = f"thumbs/{p.id}.jpg"
            media.thumbnail(upload_path(p), get_storage().path(thumb_key), at=min(3, info["duration"] / 2))
            _set(db, p, thumbnail_url=f"/api/files/{thumb_key}")

        # processing timeframe (user-chosen, then clamped to the plan's max length)
        dur = float(meta.duration_s or 0)  # 0 = unknown (metadata provider gave none)
        t_from = float(opts.get("from") or 0)
        t_to = min(float(opts.get("to") or 0) or dur or 1e9, t_from + plan.max_minutes * 60, dur or 1e9)
        full = t_from <= 1 and (dur == 0 or t_to >= dur - 1)

        lang = opts.get("language") or meta.language or "auto"
        _set(db, p, stage="Getting transcript", progress=20)
        words, tsrc = _get_transcript(db, p, meta, lang, trial, t_from, t_to, full)
        words = words_in(words, t_from, t_to)
        if len(words) < 10:
            raise UserFacingError("We couldn't find enough speech in this video to make clips.")

        _set(db, p, stage="Finding viral moments", progress=55, transcript_source=tsrc)
        lo, hi = LENGTHS.get(opts.get("clip_length", "auto"), LENGTHS["auto"])
        n = int(opts.get("max_clips") or 10)
        chars = sum(len(w[2]) + 1 for w in words)
        sugg, _ = registry.run_chain("clip_pickers", "pick", lambda pr: pr.pick(words, meta, {**opts, "max_clips": n}),
                                     trial=trial, ctx={"chars": chars})
        snapped = [s for s in (snap(x, words, lo, hi, t_to) for x in sugg) if s]
        snapped = [s for s in snapped if s.start >= t_from - 1]
        final = dedupe(snapped, n)
        if not final:
            raise UserFacingError("No good moments found. Try a different clip length or timeframe.")

        _set(db, p, stage="Preparing clips", progress=90)
        db.execute(delete(Clip).where(Clip.project_id == p.id))
        for s in final:
            db.add(Clip(project_id=p.id, start=s.start, end=s.end, title=s.title or "Untitled clip", hook=s.hook,
                        reason=s.reason, score=s.score, hashtags=s.hashtags, caption_text=s.caption,
                        edits={"template": opts.get("template", "karaoke"), "aspect": opts.get("aspect", "9:16"),
                               "layout": "auto", "show_hook": bool(s.hook)}))
        _set(db, p, status="ready", stage="Done", progress=100)
    except Exception as e:
        log.exception("analyze failed")
        db.rollback()
        p = db.get(Project, project_id)
        msg = str(e) if isinstance(e, (UserFacingError, ProviderFailed, media.MediaError)) else \
            "Something went wrong while processing. Please try again."
        if p:
            p.status, p.stage, p.error = "failed", "Failed", msg[:1000]
            # refund the video quota on failure
            db.execute(delete(UsageEvent).where(UsageEvent.ref_id == p.id, UsageEvent.kind == "video"))
            db.commit()
    finally:
        db.close()


def _get_transcript(db, p: Project, meta: Meta, lang: str, trial: bool, t_from: float, t_to: float,
                    full: bool) -> tuple[list[Word], str]:
    cached = db.get(Transcript, p.source_key) or db.get(Transcript, f"p:{p.id}")
    if cached and cached.words:
        if cached.language and lang == "auto":
            p.language = cached.language
        return [tuple(w) for w in cached.words], cached.source

    words: list[Word] = []
    src, language = "", lang
    if p.source_type == "youtube":
        url = canonical_url(p.source_key)
        res, _ = registry.run_chain("caption_providers", "captions",
                                    lambda pr: pr.captions(url, p.source_key, lang), trial=trial, allow_none=True)
        if res and res.words:
            words, src, language = res.words, "captions", res.language or lang
        else:
            if trial and get_settings().trial_captions_only:
                raise UserFacingError("Free trial supports videos with captions. Upload the file or upgrade.")
            tmp = work_dir("audio", p.id)
            audio, _ = registry.run_chain("video_sources", "audio", lambda pr: pr.audio(url, tmp), trial=trial)
            words, src, language = _stt(audio, tmp, lang, trial, t_from, t_to, full)
            shutil.rmtree(tmp, ignore_errors=True)
    else:
        tmp = work_dir("audio", p.id)
        words, src, language = _stt(upload_path(p), tmp, lang, trial, t_from, t_to, full)
        shutil.rmtree(tmp, ignore_errors=True)

    if language and language != "auto":
        p.language = language
    if words:
        db.merge(Transcript(source_key=p.source_key if full else f"p:{p.id}", language=language or "",
                            source=src, words=[list(w) for w in words]))
    db.commit()
    return words, src


def _stt(src: Path, tmp: Path, lang: str, trial: bool, t_from: float, t_to: float, full: bool):
    audio = media.extract_audio(src, tmp / "speech.mp3", None if full else t_from, None if full else t_to)
    res = registry.transcribe(audio, lang, trial)
    off = 0.0 if full else t_from
    words = [(w[0] + off, w[1] + off, w[2]) for w in res.words]
    return words, res.source or "stt", res.language or lang


# ------------------------------------------------------------------ EXPORT
def _section_for(p: Project, clip: Clip, plan, trial: bool) -> tuple[Path, float]:
    """Return (file, file_start_in_source). Reuses a cached section when it covers the clip."""
    if p.source_type == "upload":
        if not upload_path(p).exists():
            raise UserFacingError("The original upload has expired. Please upload the video again.")
        return upload_path(p), 0.0
    s = get_settings()
    d = work_dir("sections", p.id)
    meta_f = d / f"{clip.id}.json"
    if meta_f.exists():
        m = json.loads(meta_f.read_text())
        f = Path(m["file"])
        if f.exists() and m["start"] <= clip.start and m["end"] >= clip.end and m["height"] >= plan.max_height:
            return f, m["start"]
    a = max(0.0, clip.start - s.section_padding_s)
    b = min(p.duration_s or clip.end + s.section_padding_s, clip.end + s.section_padding_s)
    tmp = work_dir("sections", p.id, clip.id + "_tmp")
    url = canonical_url(p.source_key)
    (f, actual_start), _ = registry.run_chain(
        "video_sources", "section", lambda pr: pr.section(url, a, b, plan.max_height, tmp), trial=trial)
    final = d / f"{clip.id}{f.suffix or '.mp4'}"
    shutil.move(str(f), final)
    shutil.rmtree(tmp, ignore_errors=True)
    meta_f.write_text(json.dumps({"file": str(final), "start": actual_start, "end": b, "height": plan.max_height}))
    return final, actual_start


def export(clip_id: str) -> None:
    db = SessionLocal()
    try:
        clip = db.get(Clip, clip_id)
        if not clip:
            return
        p = clip.project
        user = db.get(User, p.user_id)
        plan = plan_of(user)
        trial = plan.id == "trial"
        ed = clip.edits or {}

        def prog(x: float, stage: str = ""):
            clip.export_progress = round(x * 100)
            if stage:
                ed2 = dict(clip.edits or {})
                ed2["_stage"] = stage
                clip.edits = ed2
            db.commit()

        _set(db, clip, export_status="rendering", export_error="", export_progress=5)
        prog(0.05, "Downloading clip section" if p.source_type == "youtube" else "Preparing source")
        section, sec_start = _section_for(p, clip, plan, trial)
        rel_a, rel_b = clip.start - sec_start, clip.end - sec_start

        prog(0.3, "Syncing captions")
        if ed.get("captions"):
            words_rel = [(float(w[0]) - clip.start, float(w[1]) - clip.start, str(w[2])) for w in ed["captions"]]
        else:
            words_abs: list[Word] = []
            if plan.accurate_captions and p.transcript_source == "captions":
                try:
                    tmp = work_dir("clipaudio", clip.id)
                    audio = media.extract_audio(section, tmp / "a.mp3", rel_a, rel_b)
                    res = registry.transcribe(audio, p.language, trial)
                    words_abs = [(w[0] + clip.start, w[1] + clip.start, w[2]) for w in res.words]
                    shutil.rmtree(tmp, ignore_errors=True)
                except Exception as e:  # fall back to caption timings
                    log.warning("accurate captions failed: %s", e)
            if not words_abs:
                words_abs = project_words(db, p)
            words_rel = [(max(w[0] - clip.start, 0), w[1] - clip.start, w[2])
                         for w in words_in(words_abs, clip.start, clip.end)]

        out_rel = f"exports/{p.user_id}/{p.id}/{clip.id}.mp4"
        out = get_storage().path(out_rel)
        tmp_out = out.with_name(out.stem + ".tmp.mp4")
        render_clip(section, rel_a, rel_b, words_rel, tmp_out, aspect=ed.get("aspect", "9:16"),
                    layout=ed.get("layout", "auto"), template=ed.get("template", "karaoke"),
                    short_side=plan.max_height if plan.max_height <= 1080 else 1080,
                    hook=(ed.get("hook_text") or clip.hook) if ed.get("show_hook", True) else "",
                    watermark=f"Made with {get_settings().app_name}" if plan.watermark else "",
                    caption_overrides=ed.get("style"), progress=lambda x, s="": prog(0.3 + x * 0.6, s))
        tmp_out.replace(out)
        out.with_suffix(".ass").unlink(missing_ok=True)
        tmp_out.with_suffix(".ass").unlink(missing_ok=True)
        thumb_rel = f"exports/{p.user_id}/{p.id}/{clip.id}.jpg"
        media.thumbnail(out, get_storage().path(thumb_rel), at=min(1.0, (rel_b - rel_a) / 2))
        ed2 = dict(clip.edits or {})
        ed2.pop("_stage", None)
        _set(db, clip, export_status="done", export_progress=100, output_key=out_rel, thumb_key=thumb_rel, edits=ed2)
    except Exception as e:
        log.exception("export failed")
        db.rollback()
        clip = db.get(Clip, clip_id)
        if clip:
            msg = str(e) if isinstance(e, (UserFacingError, ProviderFailed, media.MediaError)) else \
                "Export failed. Please try again."
            clip.export_status, clip.export_error = "failed", msg[:1000]
            db.commit()
    finally:
        db.close()


def project_words(db, p: Project) -> list[Word]:
    tr = db.get(Transcript, p.source_key) or db.get(Transcript, f"p:{p.id}")
    return [tuple(w) for w in tr.words] if tr else []


def cleanup_project_files(p: Project) -> None:
    get_storage().delete_prefix(f"exports/{p.user_id}/{p.id}")
    shutil.rmtree(work_dir("sections", p.id), ignore_errors=True)
    if p.source_type == "upload":
        # only delete if no other project references it
        db = SessionLocal()
        try:
            others = db.scalar(select(Project.id).where(Project.source_key == p.source_key, Project.id != p.id))
        finally:
            db.close()
        if not others:
            get_storage().delete_prefix(f"uploads/{p.user_id}/{p.source_key}")
