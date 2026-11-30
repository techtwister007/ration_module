"""Background jobs:
  ANALYZE   find clips (no video download)
  EXPORT    download only the clip's section, edit, brand, render
  PREVIEW   cheap 360p section so the editor can show a true 9:16 preview of YouTube clips
  REPURPOSE chapters / SEO / posts / quotes from the transcript
"""
import json
import logging
import re
import shutil
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

from sqlalchemy import delete, select

from .config import get_settings
from .db import SessionLocal
from .engine import media
from .engine.edit import detect_fillers, detect_silences, merge, words_to_cuts
from .engine.render import Brand, RenderOpts, render_clip
from .models import BrandKit, Clip, Member, Project, Transcript, UsageEvent, Workspace
from .notify import notify
from .plans import plan_of
from .providers import registry
from . import scoring
from .engine.reframe import energy_curve
from .providers.ai import LENGTHS, fmt_ts, llm_available, repurpose_pack, transcript_lines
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


def upload_path(p: Project) -> Path:
    return get_storage().path(f"uploads/{p.workspace_id}/{p.source_key}")


def _friendly(e: Exception, default: str) -> str:
    return str(e)[:1000] if isinstance(e, (UserFacingError, ProviderFailed, media.MediaError)) else default


# ------------------------------------------------------------------ helpers
def words_in(words: list[Word], a: float, b: float) -> list[Word]:
    return [w for w in words if w[1] > a and w[0] < b]


def snap(sugg: ClipSuggestion, words: list[Word], lo: float, hi: float, limit: float) -> ClipSuggestion | None:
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
        b = min(sentence_ends or ends, key=lambda w: abs(w[1] - b))[1]
    if b - a < 3:
        return None
    sugg.start, sugg.end = round(a, 2), round(b + 0.15, 2)
    return sugg


def dedupe(cands: list[ClipSuggestion], n: int, overlap: float = 0.35) -> list[ClipSuggestion]:
    out: list[ClipSuggestion] = []
    for c in sorted(cands, key=lambda c: -c.score):
        if not any(min(c.end, o.end) - max(c.start, o.start) > overlap * (c.end - c.start) for o in out):
            out.append(c)
        if len(out) >= n:
            break
    return out


def project_words(db, p: Project) -> list[Word]:
    tr = db.get(Transcript, p.source_key) or db.get(Transcript, f"p:{p.id}")
    return [tuple(w) for w in tr.words] if tr else []


def _members(db, ws_id: str) -> list[str]:
    return [m.user_id for m in db.scalars(select(Member).where(Member.workspace_id == ws_id))]


# ------------------------------------------------------------------ ANALYZE
def analyze(project_id: str) -> None:
    db = SessionLocal()
    t_start = time.time()
    try:
        p = db.get(Project, project_id)
        if not p:
            return
        ws = db.get(Workspace, p.workspace_id)
        plan = plan_of(ws)
        trial = plan.id == "trial"
        opts = p.options or {}
        kit = db.get(BrandKit, p.brand_kit_id) if p.brand_kit_id else None
        _set(db, p, status="processing", stage="Fetching video details", progress=5, error="")

        meta = Meta(video_id=p.source_key, title=p.title, duration_s=p.duration_s, language=p.language)
        if p.source_type == "youtube":
            url = canonical_url(p.source_key)
            meta, _ = registry.run_chain("metadata_providers", "metadata", lambda pr: pr.metadata(url, p.source_key),
                                         trial=trial, ws=ws.id)
            _set(db, p, title=meta.title[:300] or p.title, channel=meta.channel[:200],
                 thumbnail_url=meta.thumbnail_url or p.thumbnail_url, duration_s=meta.duration_s)
        else:
            info = media.probe(upload_path(p))
            meta.duration_s = info["duration"]
            thumb_key = f"thumbs/{ws.id}/{p.id}.jpg"
            media.thumbnail(upload_path(p), get_storage().path(thumb_key), at=min(3, info["duration"] / 2))
            _set(db, p, duration_s=info["duration"], thumbnail_url=thumb_key)

        dur = float(meta.duration_s or 0)
        t_from = float(opts.get("from") or 0)
        t_to = min(float(opts.get("to") or 0) or dur or 1e9, t_from + plan.max_minutes * 60, dur or 1e9)
        full = t_from <= 1 and (dur == 0 or t_to >= dur - 1)

        lang = opts.get("language") or meta.language or "auto"
        _set(db, p, stage="Getting transcript", progress=20)
        words, tsrc, sig = _get_transcript(db, p, ws, lang, trial, t_from, t_to, full)
        words = words_in(words, t_from, t_to)
        if len(words) < 10:
            raise UserFacingError("We couldn't find enough speech in this video to make clips.")
        if p.source_type == "youtube" and not sig.heatmap:
            try:
                url = canonical_url(p.source_key)
                hm, _ = registry.run_chain("caption_providers", "heatmap",
                                           lambda pr: pr.heatmap(url, p.source_key) if hasattr(pr, "heatmap") else None,
                                           trial=trial, allow_none=True, ws=ws.id)
                if hm:
                    sig.heatmap = hm
                    _save_signals(db, p, sig, full)
            except Exception as e:  # the heatmap is a bonus, never a blocker
                log.info("heatmap unavailable: %s", e)

        _set(db, p, stage="Finding viral moments", progress=50, transcript_source=tsrc)
        lo, hi = LENGTHS.get(opts.get("clip_length", "auto"), LENGTHS["auto"])
        n = int(opts.get("max_clips") or 10)
        chars = sum(len(w[2]) + 1 for w in words)
        want = min(n * 2 + 4, 30)  # over-generate, then judge
        sugg, _ = registry.run_chain("clip_pickers", "pick", lambda pr: pr.pick(words, meta, {**opts, "max_clips": want}),
                                     trial=trial, ctx={"chars": chars}, ws=ws.id)
        pool = list(sugg) + [c for c in scoring.peak_candidates(sig, words, lo, hi) if t_from <= c.start <= t_to]
        snapped = [s for s in (snap(x, words, lo, hi, t_to) for x in pool) if s and s.start >= t_from - 1]
        cands = dedupe(snapped, 24, overlap=0.8)
        if not cands:
            raise UserFacingError("No good moments found. Try a different clip length or timeframe.")

        _set(db, p, stage="Scoring every moment", progress=70)
        ratings: dict[int, dict] = {}
        if llm_available() and len(cands) > 1:
            try:
                ex = scoring.examples_from(_recent_feedback(db, ws.id))
                ratings = registry.llm_call(
                    "judge", lambda: scoring.judge(cands, words, p.title, p.language or lang, ex, opts.get("prompt", "")),
                    trial=trial, ws=ws.id, chars=sum(int(c.end - c.start) * 15 for c in cands))
            except Exception as e:
                log.warning("judge failed, using picker scores: %s", e)
        for i, c in enumerate(cands, 1):
            r = ratings.get(i)
            scoring.refine(c, words, lo, hi, (r or {}).get("start_at", ""), (r or {}).get("end_after", ""))
            if r:
                c.title = str(r.get("title") or c.title)[:120]
                c.hook = str(r.get("hook_text") or c.hook)[:120]
                if r.get("verdict") and not c.reason:
                    c.reason = str(r["verdict"])[:400]
            c.ai = scoring.combine(c, words, sig, r)
            c.score = c.ai["score"]
        final = scoring.mmr(sorted(cands, key=lambda c: -c.score), words, n)
        if not final:
            raise UserFacingError("No good moments found. Try a different clip length or timeframe.")

        _set(db, p, stage="Preparing clips", progress=90)
        db.execute(delete(Clip).where(Clip.project_id == p.id))
        template = opts.get("template") or (kit.template if kit else "karaoke")
        aspect = opts.get("aspect") or (kit.aspect if kit else "9:16")
        for s in final:
            edits = {"template": template, "aspect": aspect, "layout": opts.get("layout", "auto"),
                     "show_hook": bool(s.hook), "keywords": s.keywords, "brand": bool(kit)}
            if opts.get("remove_fillers"):
                edits["remove_fillers"] = True
            db.add(Clip(project_id=p.id, start=s.start, end=s.end, title=s.title or "Untitled clip", hook=s.hook,
                        reason=s.reason, score=s.score, hashtags=s.hashtags, caption_text=s.caption, edits=edits,
                        ai=s.ai))
        _set(db, p, status="ready", stage="Done", progress=100)
        took = time.time() - t_start
        notify([p.user_id], "project_ready", f"✨ {len(final)} clips ready", p.title[:120], f"/projects/{p.id}",
               email=took > 90)
    except Exception as e:
        log.exception("analyze failed")
        db.rollback()
        p = db.get(Project, project_id)
        if p:
            p.status, p.stage, p.error = "failed", "Failed", _friendly(e, "Something went wrong. Please try again.")
            db.execute(delete(UsageEvent).where(UsageEvent.ref_id == p.id, UsageEvent.kind == "video"))  # refund
            db.commit()
            notify([p.user_id], "project_failed", "We couldn't process a video", p.error[:200], f"/projects/{p.id}")
    finally:
        db.close()


def _recent_feedback(db, ws_id: str) -> list[Clip]:
    """Clips this workspace reacted to (liked, rejected, posted, measured) — the learning loop."""
    from sqlalchemy import or_

    q = (select(Clip).join(Project).where(Project.workspace_id == ws_id)
         .where(or_(Clip.liked.is_not(None), Clip.status.in_(["posted", "approved", "changes"])))
         .order_by(Clip.updated_at.desc()).limit(60))
    return list(db.scalars(q))


def _save_signals(db, p: Project, sig: "scoring.Signals", full: bool) -> None:
    tr = db.get(Transcript, p.source_key if full else f"p:{p.id}")
    if tr:
        tr.signals = sig.to_json()
        db.commit()


def _get_transcript(db, p: Project, ws: Workspace, lang: str, trial: bool, t_from: float, t_to: float,
                    full: bool) -> tuple[list[Word], str, "scoring.Signals"]:
    cached = db.get(Transcript, p.source_key) or db.get(Transcript, f"p:{p.id}")
    if cached and cached.words:
        if cached.language and lang == "auto":
            p.language = cached.language
        return [tuple(w) for w in cached.words], cached.source, scoring.Signals.from_json(cached.signals)

    words: list[Word] = []
    src, language = "", lang
    sig = scoring.Signals()
    if p.source_type == "youtube":
        url = canonical_url(p.source_key)
        res, _ = registry.run_chain("caption_providers", "captions", lambda pr: pr.captions(url, p.source_key, lang),
                                    trial=trial, allow_none=True, ws=ws.id)
        if res and res.words:
            words, src, language = res.words, "captions", res.language or lang
        else:
            if trial and get_settings().trial_captions_only:
                raise UserFacingError("The free trial supports videos with captions. Upload the file or upgrade.")
            tmp = work_dir("audio", p.id)
            audio, _ = registry.run_chain("video_sources", "audio", lambda pr: pr.audio(url, tmp), trial=trial, ws=ws.id)
            words, src, language, sig = _stt(audio, tmp, lang, trial, t_from, t_to, full, ws.id)
            shutil.rmtree(tmp, ignore_errors=True)
    else:
        tmp = work_dir("audio", p.id)
        words, src, language, sig = _stt(upload_path(p), tmp, lang, trial, t_from, t_to, full, ws.id)
        shutil.rmtree(tmp, ignore_errors=True)
    if language and language != "auto":
        p.language = language
    if words:
        db.merge(Transcript(source_key=p.source_key if full else f"p:{p.id}", language=language or "",
                            source=src, words=[list(w) for w in words], signals=sig.to_json()))
    db.commit()
    return words, src, sig


def _stt(src: Path, tmp: Path, lang: str, trial: bool, t_from: float, t_to: float, full: bool, ws: str):
    audio = media.extract_audio(src, tmp / "speech.mp3", None if full else t_from, None if full else t_to)
    res = registry.transcribe(audio, lang, trial, ws)
    off = 0.0 if full else t_from
    sig = scoring.Signals()
    try:  # loudness per second: laughs, raised voices, applause
        e = energy_curve(audio, 0, media.probe(audio)["duration"] + 1, 1.0)
        sig = scoring.Signals(energy=[float(x) for x in e], energy_offset=off)
    except Exception as ex:
        log.info("energy curve failed: %s", ex)
    return [(w[0] + off, w[1] + off, w[2]) for w in res.words], res.source or "stt", res.language or lang, sig


# ------------------------------------------------------------------ sections
def _section_for(p: Project, clip: Clip, height: int, trial: bool, ws: str) -> tuple[Path, float]:
    """(file, file_start_in_source). Reuses any cached section that covers the clip at >= height."""
    if p.source_type == "upload":
        if not upload_path(p).exists():
            raise UserFacingError("The original upload has expired. Please upload the video again.")
        return upload_path(p), 0.0
    s = get_settings()
    d = work_dir("sections", p.id)
    for meta_f in sorted(d.glob(f"{clip.id}*.json")):
        m = json.loads(meta_f.read_text())
        f = Path(m["file"])
        if f.exists() and m["start"] <= clip.start + 0.01 and m["end"] >= clip.end - 0.01 and m["height"] >= height:
            return f, m["start"]
    a = max(0.0, clip.start - s.section_padding_s)
    b = min(p.duration_s or clip.end + s.section_padding_s, clip.end + s.section_padding_s)
    tmp = work_dir("sections", p.id, f"{clip.id}_{height}_tmp")
    url = canonical_url(p.source_key)
    (f, actual_start), _ = registry.run_chain(
        "video_sources", "section", lambda pr: pr.section(url, a, b, height, tmp), trial=trial, ws=ws)
    final = d / f"{clip.id}_{height}{f.suffix or '.mp4'}"
    shutil.move(str(f), final)
    shutil.rmtree(tmp, ignore_errors=True)
    (d / f"{clip.id}_{height}.json").write_text(json.dumps({"file": str(final), "start": actual_start, "end": b,
                                                            "height": height}))
    return final, actual_start


def clip_cuts(words_abs: list[Word], clip: Clip) -> list[list[float]]:
    """Absolute-time cuts from the clip's edit state (fillers, silences, deleted words)."""
    ed = clip.edits or {}
    ws_in = words_in(words_abs, clip.start, clip.end)
    cuts = [list(c) for c in (ed.get("cuts") or [])]
    if ed.get("remove_fillers"):
        cuts += words_to_cuts(ws_in, detect_fillers(ws_in, bool(ed.get("aggressive_fillers"))))
    if ed.get("remove_silences"):
        cuts += detect_silences(ws_in, clip.start, clip.end, float(ed.get("silence_gap") or 0.7))
    return merge(cuts, clip.start, clip.end)


# ------------------------------------------------------------------ EXPORT
def export(clip_id: str) -> None:
    db = SessionLocal()
    try:
        clip = db.get(Clip, clip_id)
        if not clip:
            return
        p = clip.project
        ws = db.get(Workspace, p.workspace_id)
        plan = plan_of(ws)
        trial = plan.id == "trial"
        ed = clip.edits or {}

        def prog(x: float, stage: str = ""):
            clip.export_progress = round(x * 100)
            if stage:
                clip.edits = {**(clip.edits or {}), "_stage": stage}
            db.commit()

        _set(db, clip, export_status="rendering", export_error="", export_progress=5)
        prog(0.05, "Downloading clip section" if p.source_type == "youtube" else "Preparing source")
        section, sec_start = _section_for(p, clip, plan.max_height, trial, ws.id)
        rel_a, rel_b = clip.start - sec_start, clip.end - sec_start

        prog(0.3, "Syncing captions")
        all_words = project_words(db, p)
        if ed.get("captions"):
            words_abs = [(float(w[0]), float(w[1]), str(w[2])) for w in ed["captions"]]
        else:
            words_abs = []
            if plan.accurate_captions and p.transcript_source == "captions":
                try:
                    tmp = work_dir("clipaudio", clip.id)
                    audio = media.extract_audio(section, tmp / "a.mp3", rel_a, rel_b)
                    res = registry.transcribe(audio, p.language, trial, ws.id)
                    words_abs = [(w[0] + clip.start, w[1] + clip.start, w[2]) for w in res.words]
                    shutil.rmtree(tmp, ignore_errors=True)
                except Exception as e:  # fall back to caption timings
                    log.warning("accurate captions failed: %s", e)
            if not words_abs:
                words_abs = all_words
        words_abs = words_in(words_abs, clip.start, clip.end)
        cuts_abs = clip_cuts(all_words or words_abs, clip)
        dub_tmp = work_dir("dubcut", clip.id)
        dub_audio, dub_words = dub_for_export(ed, clip, cuts_abs, dub_tmp)
        if dub_words:
            words_abs = dub_words
        words_rel = [(max(w[0] - clip.start, 0), w[1] - clip.start, w[2]) for w in words_abs]
        cuts_rel = [[a - sec_start, b - sec_start] for a, b in cuts_abs]

        brand = Brand()
        kit = db.get(BrandKit, p.brand_kit_id) if p.brand_kit_id and ed.get("brand", True) else None
        st = get_storage()
        if kit:
            logo, font, colors = kit.logo or {}, kit.font or {}, kit.colors or {}
            brand = Brand(
                logo=st.path(logo["key"]) if logo.get("key") else None, logo_pos=logo.get("pos", "tr"),
                logo_size=float(logo.get("size", 0.18)), logo_opacity=float(logo.get("opacity", 0.9)),
                font_file=st.path(font["key"]) if font.get("key") else None, font_family=font.get("family", ""),
                text_color=colors.get("text", ""), highlight=colors.get("highlight", ""),
                accent=colors.get("accent", ""), cta=(kit.cta or {}).get("text", ""),
                progress_color=(kit.progress_bar or {}).get("color", "") if (kit.progress_bar or {}).get("on") else "",
                intro=st.path(kit.intro_key) if kit.intro_key else None,
                outro=st.path(kit.outro_key) if kit.outro_key else None)
        if ed.get("progress_bar") is not None:
            pb = ed["progress_bar"] or {}
            brand.progress_color = pb.get("color", "#FFFFFF") if pb.get("on") else ""
        cover = None
        if ed.get("cover_in_video") and (clip.cover or {}).get("key"):
            cover = st.path(clip.cover["key"])

        broll = _broll_files(ed, cuts_abs, clip, trial, ws.id)
        emojis = []
        if ed.get("emoji_on") and ed.get("emojis"):
            for e in ed["emojis"]:
                t = _remap_rel(float(e["t"]), clip, cuts_abs)
                if t is not None:
                    emojis.append({"t": t, "e": str(e["e"]), "dur": 1.3})

        out_rel = f"exports/{ws.id}/{p.id}/{clip.id}.mp4"
        out = st.path(out_rel)
        tmp_out = out.with_name(out.stem + ".tmp.mp4")
        opts = RenderOpts(aspect=ed.get("aspect", "9:16"), layout=ed.get("layout", "auto"),
                          template=ed.get("template", "karaoke"), short_side=min(plan.max_height, 1080),
                          hook=(ed.get("hook_text") or clip.hook) if ed.get("show_hook", True) else "",
                          watermark=f"Made with {get_settings().app_name}" if plan.watermark else "",
                          caption_overrides=ed.get("style") or {}, keywords=ed.get("keywords") or [],
                          cuts=cuts_rel, cover=cover, brand=brand, broll=broll, emojis=emojis,
                          dub_audio=dub_audio, orig_gain=0.0 if ((clip.ai or {}).get("dub") or {}).get("mode") == "replace" else 0.12)
        render_clip(section, rel_a, rel_b, words_rel, tmp_out, opts, progress=lambda x, s="": prog(0.3 + x * 0.6, s))
        shutil.rmtree(dub_tmp, ignore_errors=True)
        if opts.plan_out:
            clip.ai = {**(clip.ai or {}), "reframe": opts.plan_out}
        tmp_out.replace(out)
        thumb_rel = f"exports/{ws.id}/{p.id}/{clip.id}.jpg"
        media.thumbnail(out, st.path(thumb_rel), at=min(1.0, (rel_b - rel_a) / 2))
        ed2 = dict(clip.edits or {})
        ed2.pop("_stage", None)
        _set(db, clip, export_status="done", export_progress=100, output_key=out_rel, thumb_key=thumb_rel, edits=ed2,
             exported_at=datetime.now(timezone.utc))
        notify([p.user_id], "export_ready", "🎬 Clip ready to post", clip.title[:120], f"/clips/{clip.id}")
    except Exception as e:
        log.exception("export failed")
        db.rollback()
        clip = db.get(Clip, clip_id)
        if clip:
            clip.export_status, clip.export_error = "failed", _friendly(e, "Export failed. Please try again.")
            db.commit()
    finally:
        db.close()


def _remap_rel(t_rel: float, clip: Clip, cuts_abs: list) -> float | None:
    """Clip-relative time -> time in the rendered (cut) clip; None if that moment was cut out."""
    from .engine.edit import kept_segments

    segs = kept_segments(clip.start, clip.end, cuts_abs) if cuts_abs else [(clip.start, clip.end)]
    t, acc = clip.start + t_rel, 0.0
    for a, b in segs:
        if a <= t <= b:
            return acc + t - a
        acc += b - a
    return None


def _broll_files(ed: dict, cuts_abs: list, clip: Clip, trial: bool, ws: str) -> list[dict]:
    """Download (cached) the chosen stock cutaways; shift their times past any cut-out parts."""
    from .engine.edit import kept_segments
    from .providers.broll import cache_path

    items = [b for b in (ed.get("broll") or []) if b.get("on", True) and (b.get("pick") or {}).get("url")]
    if not items:
        return []
    segs = kept_segments(clip.start, clip.end, cuts_abs) if cuts_abs else [(clip.start, clip.end)]

    def remap(t_rel: float) -> float | None:
        t = clip.start + t_rel
        acc = 0.0
        for a, b in segs:
            if a <= t <= b:
                return acc + t - a
            acc += b - a
        return None

    out = []
    for b in items:
        t = remap(float(b["t"]))
        if t is None:
            continue
        dst = cache_path(b["pick"])
        if not dst.exists() or dst.stat().st_size == 0:
            try:
                registry.run_chain("broll_providers", "download",
                                   lambda pr: pr.download(b["pick"], dst) if pr.name == b["pick"].get("provider") else None,
                                   trial=trial, ws=ws)
            except Exception as e:  # a missing cutaway never fails the export
                log.warning("b-roll download failed: %s", e)
                continue
        out.append({"t": t, "dur": float(b.get("dur", 2.5)), "file": dst})
    return out


# ------------------------------------------------------------------ DUB (AI voice translation)
def dub(clip_id: str) -> None:
    """Translate + voice the clip in another language. Result: clip.ai["dub"] {status, lang, key, words, ...}."""
    from .engine import dub as dubber
    from .providers.ai import LANG_NAMES, translate_lines

    db = SessionLocal()
    clip = None
    try:
        clip = db.get(Clip, clip_id)
        if not clip:
            return
        p = clip.project
        ws = db.get(Workspace, p.workspace_id)
        trial = plan_of(ws).id == "trial"
        cfg = dict((clip.ai or {}).get("dub") or {})
        lang, voice, mode = cfg.get("lang", "hi"), cfg.get("voice", ""), cfg.get("mode", "duck")
        ed = clip.edits or {}
        if ed.get("captions") and not ed.get("caption_lang"):
            src = [(float(w[0]), float(w[1]), str(w[2])) for w in ed["captions"]]
        else:
            src = project_words(db, p)
        words = [(w[0] - clip.start, w[1] - clip.start, w[2]) for w in words_in(src, clip.start, clip.end)]
        lines = dubber.sentences(words)
        if not lines:
            raise UserFacingError("No speech in this clip to dub.")
        texts = [t for _, _, t in lines]
        if llm_available():
            translated = registry.llm_call("dub_translate", lambda: translate_lines(texts, lang), trial=trial, ws=ws.id,
                                           chars=sum(map(len, texts)))
        elif "mock" in get_settings().chain("tts_providers"):
            translated = texts  # offline demo: re-voice in the original language
        else:
            raise UserFacingError("Dubbing needs the AI translator (set GROQ_API_KEY).")
        provider = registry.tts_for(lang)
        if provider is None:
            raise UserFacingError(f"No voice is configured for {LANG_NAMES.get(lang, lang)}.")
        tmp = work_dir("dub", clip.id)
        if cfg.get("clone") and hasattr(provider, "clone"):
            voice = _cloned_voice(db, p, clip, provider, tmp, trial, ws.id) or voice
        chars = sum(map(len, translated))

        def synth(text: str, out: Path) -> Path:
            res, _ = registry.run_chain("tts_providers", "synth", lambda pr: pr.synth(text, lang, voice, out)
                                        if pr.name == provider.name else None, trial=trial, ws=ws.id,
                                        ctx={"chars": len(text)})
            return res

        track, dub_words, report = dubber.fit_lines([(a, b, t) for (a, b, _), t in zip(lines, translated)],
                                                    clip.end - clip.start, synth, tmp)
        key = f"dubs/{ws.id}/{clip.id}_{lang}.m4a"
        dst = get_storage().path(key)
        dst.parent.mkdir(parents=True, exist_ok=True)
        media.run(["ffmpeg", "-y", "-v", "error", "-i", str(track), "-c:a", "aac", "-b:a", "128k", str(dst)])
        shutil.rmtree(tmp, ignore_errors=True)
        clip = db.get(Clip, clip_id)
        clip.edits = {**(clip.edits or {}), "dub_on": True, "dub_lang": lang}
        clip.ai = {**(clip.ai or {}), "dub": {
            **cfg, "status": "done", "lang": lang, "voice": voice, "provider": provider.name, "key": key,
            "start": clip.start, "end": clip.end, "words": [[w[0] + clip.start, w[1] + clip.start, w[2]] for w in dub_words],
            "lines": [{"t": a, "src": s_, "text": t} for (a, _, s_), t in zip(lines, translated)], "report": report,
            "chars": chars}}
        if clip.export_status == "done":
            clip.export_status = "outdated"
        db.commit()
        notify([p.user_id], "dub_ready", f"🗣️ Dub ready ({LANG_NAMES.get(lang, lang)})", clip.title[:120], f"/clips/{clip.id}?tab=dub")
    except Exception as e:
        log.exception("dub failed")
        db.rollback()
        clip = db.get(Clip, clip_id)
        if clip:
            d = dict((clip.ai or {}).get("dub") or {})
            d.update(status="failed", error=_friendly(e, "Dubbing failed. Please try again."))
            clip.ai = {**(clip.ai or {}), "dub": d}
            db.commit()
    finally:
        db.close()


def _cloned_voice(db, p: Project, clip: Clip, provider, tmp: Path, trial: bool, ws: str) -> str:
    """Clone the speaker's voice once per project (ElevenLabs instant clone from ~45 s of the clip area)."""
    from . import store

    key = f"voice_clone:{p.id}"
    hit = store.get(key, {})
    if hit.get("voice_id"):
        return hit["voice_id"]
    src, start = _section_for(p, clip, 360, trial, ws)
    a = max(clip.start - start, 0)
    sample = media.extract_audio(src, tmp / "sample.mp3", a, a + min(60, max(clip.end - clip.start, 20)))
    vid = provider.clone(sample, f"{p.title[:40]} speaker")
    store.put(key, {"voice_id": vid})
    return vid


def dub_for_export(ed: dict, clip: Clip, cuts_abs: list, tmp: Path) -> tuple[Path | None, list[Word] | None]:
    """(voice track cut like the clip, dubbed caption words abs) if the clip's dub is on and still matches."""
    from .engine import dub as dubber
    from .engine.edit import kept_segments

    d = (clip.ai or {}).get("dub") or {}
    if not ed.get("dub_on") or d.get("status") != "done" or not d.get("key"):
        return None, None
    if abs(d.get("start", -1) - clip.start) > 0.05 or abs(d.get("end", -1) - clip.end) > 0.05:
        return None, None  # clip was trimmed after dubbing: needs a re-dub
    path = get_storage().path(d["key"])
    if not path.exists():
        return None, None
    words = [(float(w[0]), float(w[1]), str(w[2])) for w in d.get("words", [])]
    if cuts_abs:
        keep = [(a - clip.start, b - clip.start) for a, b in kept_segments(clip.start, clip.end, cuts_abs)]
        path = dubber.cut_track(path, keep, tmp / "dub_cut.m4a")
    return path, words


# ------------------------------------------------------------------ PUBLISH (auto-posting)
def publish(post_id: str) -> None:
    """Post a scheduled clip through its connected account. Exports first if needed; on failure the
    team gets the usual post-kit reminder so nothing is missed."""
    from .config import get_settings as _gs
    from .crypto import seal, unseal
    from .models import Connection, Member, ScheduledPost
    from .providers.publish import FOR_PLATFORM, PUBLISHERS
    from .serializers import media_url

    db = SessionLocal()
    sp = None
    try:
        sp = db.get(ScheduledPost, post_id)
        if not sp or sp.status in ("posted", "skipped"):
            return
        conn = db.get(Connection, sp.connection_id) if sp.connection_id else None
        if not conn:
            raise UserFacingError("The connected account was removed.")
        clip = db.get(Clip, sp.clip_id)
        sp.publish_status, sp.publish_error = "publishing", ""
        db.commit()
        if clip.export_status != "done" or not clip.output_key or not get_storage().exists(clip.output_key):
            db.close()
            export(clip.id)  # render now (same worker), then continue
            db = SessionLocal()
            sp, clip, conn = db.get(ScheduledPost, post_id), db.get(Clip, sp.clip_id), db.get(Connection, sp.connection_id)
            if clip.export_status != "done":
                raise UserFacingError(f"Export failed: {clip.export_error or 'unknown error'}")
        meta = dict(conn.meta or {})
        pub = PUBLISHERS[meta.get("via") or FOR_PLATFORM.get(conn.platform, conn.platform)]
        tokens = unseal(conn.token_enc)
        if conn.expires_at:
            exp = conn.expires_at if conn.expires_at.tzinfo else conn.expires_at.replace(tzinfo=timezone.utc)
            if exp < datetime.now(timezone.utc) + timedelta(minutes=5):
                new = pub.refresh(tokens)
                if not new:
                    conn.status, conn.error = "expired", "Please reconnect this account."
                    db.commit()
                    raise UserFacingError(f"{conn.account_name}: login expired, reconnect it.")
                tokens = new
                conn.token_enc = seal(tokens)
                if new.get("expires_in"):
                    conn.expires_at = datetime.now(timezone.utc) + timedelta(seconds=int(new["expires_in"]))
                db.commit()
        video = get_storage().path(clip.output_key)
        public_url = _gs().public_base_url.rstrip("/") + media_url(clip.output_key)
        caption = (sp.caption or clip.caption_text or "").strip()
        tags = " ".join(h for h in (clip.hashtags or []) if h not in caption)
        caption = f"{caption}\n\n{tags}".strip() if tags else caption
        res = pub.publish(tokens, {**meta, "platform": conn.platform}, video, public_url, caption, sp.title or clip.title)
        sp.status, sp.publish_status, sp.post_url = "posted", "published", res.url or sp.post_url
        if clip.status != "posted":
            clip.status = "posted"
        if res.url:
            clip.stats = {**(clip.stats or {}), "url": (clip.stats or {}).get("url") or res.url, "platform": conn.platform}
        db.commit()
        users = [m.user_id for m in db.scalars(select(Member).where(Member.workspace_id == sp.workspace_id))]
        notify(users, "published", f"✅ Posted on {conn.platform.title()}", clip.title[:120], res.url or f"/post/{sp.id}")
    except Exception as e:
        log.exception("publish failed")
        db.rollback()
        sp = db.get(ScheduledPost, post_id)
        if sp:
            from .models import Member

            sp.publish_status, sp.publish_error = "failed", _friendly(e, "Publishing failed.")[:500]
            sp.status = "reminded"
            db.commit()
            users = [m.user_id for m in db.scalars(select(Member).where(Member.workspace_id == sp.workspace_id))]
            notify(users, "publish_failed", f"⚠️ Couldn't auto-post on {sp.platform.title()}", sp.publish_error[:200],
                   f"/post/{sp.id}", email=True, cta="Post it manually")
    finally:
        db.close()


# ------------------------------------------------------------------ PREVIEW (YouTube clips)
def preview(clip_id: str) -> None:
    db = SessionLocal()
    try:
        clip = db.get(Clip, clip_id)
        if not clip:
            return
        p = clip.project
        ws = db.get(Workspace, p.workspace_id)
        f, start = _section_for(p, clip, 360, plan_of(ws).id == "trial", ws.id)
        key = f"previews/{ws.id}/{clip.id}.mp4"
        dst = get_storage().path(key)
        if f.resolve() != dst.resolve():
            shutil.copyfile(f, dst)
        clip.edits = {**(clip.edits or {}), "_preview": {"key": key, "start": start}}
        clip.preview_status = "ready"
        db.commit()
    except Exception as e:
        log.warning("preview failed: %s", e)
        db.rollback()
        clip = db.get(Clip, clip_id)
        if clip:
            clip.preview_status = "failed"
            db.commit()
    finally:
        db.close()


def preview_source(p: Project, clip: Clip) -> tuple[str, float] | None:
    """(storage key, file_start_in_source) of a playable source for the editor."""
    if p.source_type == "upload":
        return f"uploads/{p.workspace_id}/{p.source_key}", 0.0
    pv = (clip.edits or {}).get("_preview")
    if pv and get_storage().exists(pv["key"]):
        return pv["key"], float(pv["start"])
    return None


# ------------------------------------------------------------------ REPURPOSE
def repurpose(project_id: str) -> None:
    db = SessionLocal()
    try:
        p = db.get(Project, project_id)
        if not p:
            return
        ws = db.get(Workspace, p.workspace_id)
        lines = transcript_lines(project_words(db, p), every=12)
        data = registry.llm_call("repurpose", lambda: repurpose_pack(lines, p.title, p.language),
                                 trial=plan_of(ws).id == "trial", ws=ws.id, chars=sum(map(len, lines)))
        p.repurpose = {"status": "done", **data}
        db.commit()
        notify([p.user_id], "repurpose_ready", "📝 Repurpose pack ready", p.title[:120], f"/projects/{p.id}?tab=repurpose")
    except Exception as e:
        log.warning("repurpose failed: %s", e)
        db.rollback()
        p = db.get(Project, project_id)
        if p:
            p.repurpose = {"status": "failed", "error": _friendly(e, "Couldn't generate. Try again.")}
            db.commit()
    finally:
        db.close()


# ------------------------------------------------------------------ cover frame suggestions
def suggest_frames(src: Path, a: float, b: float, n: int = 6) -> list[float]:
    """Best cover frames: big sharp face + good brightness."""
    import cv2

    from .engine.reframe import get_detector

    cap = cv2.VideoCapture(str(src))
    if not cap.isOpened():
        return []
    det = get_detector()
    scored = []
    steps = 24
    for i in range(steps):
        t = a + (b - a) * (i + 0.5) / steps
        cap.set(cv2.CAP_PROP_POS_MSEC, t * 1000)
        ok, fr = cap.read()
        if not ok:
            continue
        h, w = fr.shape[:2]
        sc = 360 / h if h > 360 else 1.0
        small = cv2.resize(fr, (int(w * sc), int(h * sc)))
        gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
        sharp = cv2.Laplacian(gray, cv2.CV_64F).var()
        bright = gray.mean()
        face = max((f.w * f.h for f in det(small)), default=0)
        score = face * 400 + min(sharp, 800) / 40 + (20 - abs(bright - 128) / 6.4)
        scored.append((score, round(t, 2)))
    cap.release()
    scored.sort(reverse=True)
    chosen: list[float] = []
    for _, t in scored:
        if all(abs(t - c) > (b - a) / 12 for c in chosen):
            chosen.append(t)
        if len(chosen) >= n:
            break
    return sorted(chosen)


def transcript_srt(words: list[Word], offset: float = 0.0, vtt: bool = False, per: int = 7) -> str:
    def ts(t: float) -> str:
        t = max(t - offset, 0)
        h, r = divmod(t, 3600)
        m, s = divmod(r, 60)
        sep = "." if vtt else ","
        return f"{int(h):02d}:{int(m):02d}:{int(s):02d}{sep}{int(round((s % 1) * 1000)):03d}"

    lines, cur = [], []
    for w in words:
        cur.append(w)
        if len(cur) >= per or re.search(r"[.!?।]$", w[2]):
            lines.append(cur)
            cur = []
    if cur:
        lines.append(cur)
    out = ["WEBVTT", ""] if vtt else []
    for i, ln in enumerate(lines, 1):
        if not vtt:
            out.append(str(i))
        out.append(f"{ts(ln[0][0])} --> {ts(ln[-1][1])}")
        out.append(" ".join(x[2] for x in ln))
        out.append("")
    return "\n".join(out)


# ------------------------------------------------------------------ cleanup
def cleanup_project_files(p: Project) -> None:
    st = get_storage()
    st.delete_prefix(f"exports/{p.workspace_id}/{p.id}")
    for c in p.clips:
        st.delete_prefix(f"previews/{p.workspace_id}/{c.id}.mp4")
        st.delete_prefix(f"covers/{p.workspace_id}/{c.id}")
    shutil.rmtree(work_dir("sections", p.id), ignore_errors=True)
    if p.source_type == "upload":
        db = SessionLocal()
        try:
            other = db.scalar(select(Project.id).where(Project.source_key == p.source_key, Project.id != p.id))
        finally:
            db.close()
        if not other:
            st.delete_prefix(f"uploads/{p.workspace_id}/{p.source_key}")


def cleanup_workspace_files(ws_id: str) -> None:
    st = get_storage()
    for area in ("uploads", "exports", "previews", "covers", "brand", "thumbs"):
        st.delete_prefix(f"{area}/{ws_id}")


_ = fmt_ts  # re-exported for routers
