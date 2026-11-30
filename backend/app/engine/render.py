"""Final render.

  1. (optional) cut fillers/silences -> intermediate file
  2. reframe (auto | center | fit | split) + burned captions (ASS) + logo + progress bar
  3. (optional) concat cover frame / intro / outro
"""
import shutil
from dataclasses import dataclass, field
from pathlib import Path

from ..config import get_settings
from ..providers.base import Word
from . import media
from .captions import build_ass
from .edit import kept_segments, remap_words
from . import reframe

ASPECTS = {"9:16": (9, 16), "1:1": (1, 1), "4:5": (4, 5), "16:9": (16, 9)}


def out_size(aspect: str, short_side: int) -> tuple[int, int]:
    a, b = ASPECTS.get(aspect, (9, 16))
    if a <= b:
        w = short_side
        h = int(round(short_side * b / a / 2) * 2)
    else:
        h = short_side
        w = int(round(short_side * a / b / 2) * 2)
    return w, h


@dataclass
class Brand:
    logo: Path | None = None
    logo_pos: str = "tr"
    logo_size: float = 0.18
    logo_opacity: float = 0.9
    font_file: Path | None = None
    font_family: str = ""
    text_color: str = ""
    highlight: str = ""
    accent: str = ""
    cta: str = ""
    cta_seconds: float = 2.5
    progress_color: str = ""
    intro: Path | None = None
    outro: Path | None = None


@dataclass
class RenderOpts:
    aspect: str = "9:16"
    layout: str = "auto"
    template: str = "karaoke"
    short_side: int = 1080
    hook: str = ""
    watermark: str = ""
    caption_overrides: dict = field(default_factory=dict)
    keywords: list[str] = field(default_factory=list)
    cuts: list[list[float]] = field(default_factory=list)  # relative to the section file
    cover: Path | None = None                                # prepend 0.3 s cover frame
    broll: list[dict] = field(default_factory=list)          # [{t, dur, file}] cutaways, t relative to clip
    plan_out: dict = field(default_factory=dict)             # filled with the AI director's plan summary
    emojis: list[dict] = field(default_factory=list)         # [{t, e}] animated emoji, t relative to the clip
    dub_audio: Path | None = None                            # dubbed voice track (clip-relative, already cut)
    orig_gain: float = 0.0                                   # original audio under the dub (0 = replace)
    brand: Brand = field(default_factory=Brand)


def _apply_cuts(section: Path, a: float, b: float, cuts: list[list[float]], tmp: Path) -> tuple[Path, float, list]:
    segs = kept_segments(a, b, cuts)
    if len(segs) <= 1 and segs and abs(segs[0][0] - a) < 0.01 and abs(segs[0][1] - b) < 0.01:
        return section, a, segs
    sel = "+".join(f"between(t,{s:.3f},{e:.3f})" for s, e in segs)
    out = tmp / "cut.mp4"
    media.run(["ffmpeg", "-y", "-v", "error", "-i", str(section),
               "-vf", f"select='{sel}',setpts=N/FRAME_RATE/TB", "-af", f"aselect='{sel}',asetpts=N/SR/TB",
               "-c:v", "libx264", "-preset", "ultrafast", "-crf", "14", "-c:a", "aac", "-b:a", "192k", str(out)])
    return out, 0.0, segs


def _fit_chain(W: int, H: int, k: str = "") -> str:
    """Whole frame, centred, over a blurred zoomed copy of itself."""
    return (f"split[fa{k}][fb{k}];[fa{k}]scale={W}:{H}:force_original_aspect_ratio=increase,crop={W}:{H},"
            f"boxblur=24:2,eq=brightness=-0.08[fbg{k}];[fb{k}]scale={W}:{H}:force_original_aspect_ratio=decrease"
            f"[ffg{k}];[fbg{k}][ffg{k}]overlay=(W-w)/2:(H-h)/2")


def _person_crop(f: "reframe.Face", sw: int, sh: int, ar: float) -> tuple[int, int, int, int]:
    """Crop (w, h, x, y) around a person for a panel of aspect ar, head in the upper third."""
    ch = min(max(f.h * sh * 3.0, sh * 0.35), sh)
    cw = ch * ar
    room = 2 * min(f.cx * sw, sw - f.cx * sw)  # widest crop that still centres the face
    if cw > room:
        cw = max(room, f.w * sw * 2.2)
        ch = cw / ar
    if cw > sw:
        cw, ch = sw, sw / ar
    if ch > sh:
        ch, cw = sh, sh * ar
    cw, ch = int(cw) // 2 * 2, int(ch) // 2 * 2
    x = int(min(max(f.cx * sw - cw / 2, 0), sw - cw))
    y = int(min(max(f.cy * sh - ch * 0.38, 0), sh - ch))
    return cw, ch, x, y


def _director(src: Path, a: float, dur: float, sw: int, sh: int, W: int, H: int, layout: str, tmp: Path,
              plan_out: dict) -> str:
    """Face/speaker-aware reframing -> filter graph (segments joined with concat)."""
    target_ar = W / H
    crop_frac = sh * target_ar / sw
    try:
        sc = reframe.scan(src, a, a + dur)
        segs = reframe.plan(sc, crop_frac, "track" if layout == "track" else "auto")
    except Exception as e:  # never fail an export because of the director
        import logging

        logging.getLogger("render").warning("reframe failed, centre crop: %s", e)
        sc, segs = None, [reframe.Segment(0, dur, "crop", xs=[0.5])]
    if layout == "split":
        two = sorted(sc.tracks, key=lambda t: -len(t.frames))[:2] if sc else []
        if len(two) == 2:
            import numpy as np

            med = [reframe.Face(*(float(np.median([getattr(f, k) for f in t.frames.values()]))
                                  for k in ("x", "y", "w", "h"))) for t in two]
            segs = [reframe.Segment(0, dur, "split", split=tuple(sorted(med, key=lambda f: f.cx)))]
        else:
            fake = (reframe.Face(0.15, 0.3, 0.2, 0.25), reframe.Face(0.65, 0.3, 0.2, 0.25))
            segs = [reframe.Segment(0, dur, "split", split=fake)]
    plan_out.update(reframe.summary(segs))
    plan_out["detector"] = sc.detector if sc else ""
    plan_out["people"] = len(sc.tracks) if sc else 0
    if sc:
        plan_out.update(sc.stats)
    fps = sc.fps if sc else 6.0
    segs[0].t0, segs[-1].t1 = 0.0, dur
    cw = int(sh * target_ar) // 2 * 2
    chains = []
    for k, sg in enumerate(segs):
        trim = f"trim=start={sg.t0:.3f}:end={sg.t1:.3f},setpts=PTS-STARTPTS"
        if sg.kind == "fit":
            body = _fit_chain(W, H, str(k))
        elif sg.kind == "split":
            ph = H // 2
            top, bot = sg.split
            c1, c2 = _person_crop(top, sw, sh, W / ph), _person_crop(bot, sw, sh, W / ph)
            body = (f"split[p{k}a][p{k}b];[p{k}a]crop={c1[0]}:{c1[1]}:{c1[2]}:{c1[3]},scale={W}:{ph}[p{k}t];"
                    f"[p{k}b]crop={c2[0]}:{c2[1]}:{c2[2]}:{c2[3]},scale={W}:{H - ph}[p{k}u];"
                    f"[p{k}t][p{k}u]vstack,drawbox=x=0:y={ph - 2}:w={W}:h=4:color=black@0.6:t=fill")
        else:
            cmds = tmp / f"crop{k}.cmd"
            lines, last, n_out = [], None, max(int((sg.t1 - sg.t0) * 30), 1)
            x0 = None
            for j in range(n_out + 1):
                t = j / 30
                x = int(min(max(sg.x_at(t, fps) * sw - cw / 2, 0), sw - cw))
                if x0 is None:
                    x0 = x
                if x != last:
                    lines.append(f"{t:.3f} crop@c{k} x {x};")
                    last = x
            cmds.write_text("\n".join(lines) + "\n")
            body = f"sendcmd=f='{cmds}',crop@c{k}=w={cw}:h={sh // 2 * 2}:x={x0}:y=0,scale={W}:{H}:flags=lanczos"
        chains.append(f"[s{k}]{trim},{body},setsar=1,fps=30[r{k}]")
    if len(segs) == 1:
        return "[0:v]" + chains[0].removeprefix("[s0]").rsplit("[r0]", 1)[0]
    head = f"[0:v]split={len(segs)}" + "".join(f"[s{k}]" for k in range(len(segs)))
    return ";".join([head, *chains]) + ";" + "".join(f"[r{k}]" for k in range(len(segs))) + \
        f"concat=n={len(segs)}:v=1:a=0"


def _broll_overlay(base: str, items: list[dict], W: int, H: int) -> tuple[str, list[str]]:
    """Full-frame stock cutaways over the base video (captions are burned on top afterwards)."""
    inputs: list[str] = []
    graph = base + "[bb0]"
    last = "bb0"
    for k, it in enumerate(items):
        t, d = float(it["t"]), float(it.get("dur", 2.5))
        inputs += ["-i", str(it["file"])]
        graph += (f";[{k + 1}:v]trim=0:{d:.2f},setpts=PTS-STARTPTS+{t:.3f}/TB,"
                  f"scale={W}:{H}:force_original_aspect_ratio=increase,crop={W}:{H},setsar=1,fps=30,format=yuva420p,"
                  f"fade=t=in:st={t:.3f}:d=0.2:alpha=1,fade=t=out:st={t + d - 0.2:.3f}:d=0.2:alpha=1[bv{k}];"
                  f"[{last}][bv{k}]overlay=0:0:eof_action=pass:enable='between(t,{t:.3f},{t + d:.3f})'[bb{k + 1}]")
        last = f"bb{k + 1}"
    return graph + f";[{last}]null", inputs


def render_clip(section: Path, rel_start: float, rel_end: float, words_rel: list[Word], out: Path,
                opts: RenderOpts | None = None, progress=None, **legacy) -> Path:
    o = opts or RenderOpts(**{k: v for k, v in legacy.items() if k in RenderOpts.__dataclass_fields__})
    br = o.brand
    tmp = out.parent / (out.stem + "_tmp")
    tmp.mkdir(parents=True, exist_ok=True)
    try:
        # 1) cuts (fillers / silences / deleted words)
        src, a, b = section, rel_start, rel_end
        if o.cuts:
            words_abs = [(w[0] + rel_start, w[1] + rel_start, w[2]) for w in words_rel]
            src, a, segs = _apply_cuts(section, rel_start, rel_end, o.cuts, tmp)
            if src is not section:
                words_rel = remap_words(words_abs, segs)
                b = sum(e - s for s, e in segs)
        info = media.probe(src)
        sw, sh = info["width"], info["height"]
        if not sw or not sh:
            raise media.MediaError("source has no video stream")
        dur = max(b - a, 0.5)
        W, H = out_size(o.aspect, o.short_side)
        target_ar, src_ar = W / H, sw / sh

        # 2) captions + fonts
        overrides = dict(o.caption_overrides or {})
        if br.text_color:
            overrides.setdefault("color", br.text_color)
        if br.highlight:
            overrides.setdefault("highlight", br.highlight)
        fonts_dir = tmp / "fonts"
        fonts_dir.mkdir(exist_ok=True)
        s = get_settings()
        if s.fonts_dir.is_dir():
            for f in s.fonts_dir.iterdir():
                if f.is_file():
                    shutil.copy(f, fonts_dir / f.name)
        if br.font_file and br.font_file.exists():
            shutil.copy(br.font_file, fonts_dir / br.font_file.name)
        if progress:
            progress(0.15, "Framing the speaker")
        if o.layout in ("auto", "track", "split") and src_ar > target_ar * 1.15:
            base = _director(src, a, dur, sw, sh, W, H, o.layout, tmp, o.plan_out)
        elif o.layout == "fit" or abs(src_ar - target_ar) < 0.02 or (o.layout == "split" and src_ar <= 1.2):
            base = "[0:v]" + _fit_chain(W, H)
        elif src_ar > target_ar:
            cw = int(sh * target_ar) // 2 * 2
            base = f"[0:v]crop={cw}:{sh // 2 * 2}:{(sw - cw) // 2}:0,scale={W}:{H}:flags=lanczos"
        else:
            ch = int(sw / target_ar) // 2 * 2
            base = f"[0:v]crop={sw // 2 * 2}:{ch}:0:(ih-{ch})/2,scale={W}:{H}:flags=lanczos"
        mid = [(g["t0"], g["t1"]) for g in o.plan_out.get("segments", []) if g["kind"] == "split"]
        if o.broll:
            base, extra_inputs = _broll_overlay(base, o.broll, W, H)
        else:
            extra_inputs = []
        ass_path = tmp / "captions.ass"
        ass_path.write_text(build_ass(words_rel, W, H, o.template, hook=o.hook, watermark=o.watermark,
                                      overrides=overrides, duration=dur, keywords=o.keywords, mid_ranges=mid, accent=br.accent,
                                      cta=br.cta, cta_seconds=br.cta_seconds,
                                      font_family=br.font_family if br.font_file else ""), encoding="utf-8")
        ass_f = f"ass=filename='{ass_path}':fontsdir='{fonts_dir}'"

        graph = f"{base},setsar=1,{ass_f}[v0]"
        inputs = ["-ss", f"{a:.3f}", "-t", f"{dur:.3f}", "-i", str(src), *extra_inputs]
        last = "v0"
        idx = 1 + len(extra_inputs) // 2
        if br.logo and br.logo.exists():
            inputs += ["-i", str(br.logo)]
            lw = max(int(W * br.logo_size) // 2 * 2, 16)
            m = int(W * 0.04)
            xy = {"tl": (f"{m}", f"{m}"), "tr": (f"W-w-{m}", f"{m}"), "bl": (f"{m}", f"H-h-{m * 3}"),
                  "br": (f"W-w-{m}", f"H-h-{m * 3}")}.get(br.logo_pos, (f"W-w-{m}", f"{m}"))
            graph += (f";[{idx}:v]scale={lw}:-1,format=rgba,colorchannelmixer=aa={br.logo_opacity:.2f}[lg];"
                      f"[{last}][lg]overlay={xy[0]}:{xy[1]}[v1]")
            last, idx = "v1", idx + 1
        if o.emojis:
            from . import emoji as emo
            from .captions import TEMPLATES

            if emo.available():
                tp = {**TEMPLATES.get(o.template, TEMPLATES["karaoke"]), **{k: v for k, v in overrides.items() if v not in (None, "")}}
                fs = int(float(tp["size"]) * (H if H > W else min(W, H) * 1.25))
                g, ins, last = emo.overlay_graph(last, o.emojis, idx, W, H, float(tp["pos"]), fs, tmp)
                graph += g
                inputs += ins
                idx += len(o.emojis)
        if br.progress_color:
            ph = max(H // 160, 6)
            graph += (f";color=c={br.progress_color.replace('#', '0x')}:s={W}x{ph}:r=30[pb];"
                      f"[{last}][pb]overlay=x='-w+w*t/{dur:.3f}':y=H-h:shortest=1[v2]")
            last = "v2"

        if progress:
            progress(0.35, "Rendering")
        main = tmp / "main.mp4"
        cmd = ["ffmpeg", "-y", "-v", "error", *inputs, "-filter_complex", graph, "-map", f"[{last}]"]
        if o.dub_audio and Path(o.dub_audio).exists():
            di = idx
            cmd = cmd[:cmd.index("-filter_complex")] + ["-i", str(o.dub_audio)] + cmd[cmd.index("-filter_complex"):]
            fc = cmd.index("-filter_complex") + 1
            if info["has_audio"] and o.orig_gain > 0:  # voice-over: original audio quietly underneath
                cmd[fc] += (f";[0:a]aresample=48000,volume={o.orig_gain:.2f}[oa];[{di}:a]aresample=48000[da];"
                            f"[oa][da]amix=inputs=2:duration=first:normalize=0,loudnorm=I=-14:TP=-1.5:LRA=11[aout]")
            else:
                cmd[fc] += f";[{di}:a]aresample=48000,apad,loudnorm=I=-14:TP=-1.5:LRA=11[aout]"
            cmd += ["-map", "[aout]", "-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-ac", "2"]
        elif info["has_audio"]:
            cmd += ["-map", "0:a:0", "-af", "loudnorm=I=-14:TP=-1.5:LRA=11", "-c:a", "aac", "-b:a", "160k",
                    "-ar", "48000", "-ac", "2"]
        else:
            cmd += ["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-map", f"{idx}:a", "-shortest",
                    "-c:a", "aac"]
        cmd += ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20" if o.short_side >= 1080 else "22",
                "-profile:v", "high", "-pix_fmt", "yuv420p", "-r", "30", "-t", f"{dur:.3f}", "-movflags", "+faststart",
                str(main)]
        media.run(cmd, timeout=1800)

        # 3) cover frame / intro / outro
        parts: list[tuple[str, Path]] = []
        if o.cover and o.cover.exists():
            parts.append(("image", o.cover))
        if br.intro and br.intro.exists():
            parts.append(("video", br.intro))
        parts.append(("video", main))
        if br.outro and br.outro.exists():
            parts.append(("video", br.outro))
        if len(parts) == 1:
            shutil.move(str(main), out)
        else:
            if progress:
                progress(0.85, "Adding intro & outro")
            _concat(parts, out, W, H)
        return out
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def _concat(parts: list[tuple[str, Path]], out: Path, W: int, H: int) -> None:
    args: list[str] = []
    filt: list[str] = []
    labels = ""
    n = 0
    for i, (kind, p) in enumerate(parts):
        if kind == "image":
            args += ["-loop", "1", "-t", "0.3", "-i", str(p)]
            has_audio, d = False, 0.3
        else:
            args += ["-i", str(p)]
            inf = media.probe(p)
            has_audio, d = inf["has_audio"], inf["duration"]
        filt.append(f"[{n}:v]scale={W}:{H}:force_original_aspect_ratio=decrease,pad={W}:{H}:(ow-iw)/2:(oh-ih)/2,"
                    f"setsar=1,fps=30,format=yuv420p[v{i}]")
        vin = n
        n += 1
        if has_audio:
            filt.append(f"[{vin}:a]aresample=48000,aformat=channel_layouts=stereo[a{i}]")
        else:
            args += ["-f", "lavfi", "-t", f"{d:.3f}", "-i", "anullsrc=r=48000:cl=stereo"]
            filt.append(f"[{n}:a]anull[a{i}]")
            n += 1
        labels += f"[v{i}][a{i}]"
    filt.append(f"{labels}concat=n={len(parts)}:v=1:a=1[v][a]")
    media.run(["ffmpeg", "-y", "-v", "error", *args, "-filter_complex", ";".join(filt), "-map", "[v]", "-map", "[a]",
               "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-c:a", "aac",
               "-b:a", "160k", "-movflags", "+faststart", str(out)], timeout=1800)
