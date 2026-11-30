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
from .reframe import crop_x_expr, face_track, plan_shots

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


def _split_filter(sw: int, sh: int, W: int, H: int) -> str:
    """Two speakers stacked: left half on top, right half at the bottom."""
    ph = H // 2
    ar = W / ph
    cw = min(sw // 2, int(sh * ar)) // 2 * 2
    ch = int(cw / ar) // 2 * 2
    y = (sh - ch) // 2
    return (f"[0:v]split[l][r];[l]crop={cw}:{ch}:{max(sw // 4 - cw // 2, 0)}:{y},scale={W}:{ph}[t];"
            f"[r]crop={cw}:{ch}:{min(3 * sw // 4 - cw // 2, sw - cw)}:{y},scale={W}:{ph}[b];[t][b]vstack")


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
        ass_path = tmp / "captions.ass"
        ass_path.write_text(build_ass(words_rel, W, H, o.template, hook=o.hook, watermark=o.watermark,
                                      overrides=overrides, duration=dur, keywords=o.keywords, accent=br.accent,
                                      cta=br.cta, cta_seconds=br.cta_seconds,
                                      font_family=br.font_family if br.font_file else ""), encoding="utf-8")
        ass_f = f"ass=filename='{ass_path}':fontsdir='{fonts_dir}'"

        if progress:
            progress(0.15, "Framing the speaker")
        if o.layout == "split" and src_ar > 1.2:
            base = _split_filter(sw, sh, W, H)
        elif o.layout == "fit" or abs(src_ar - target_ar) < 0.02:
            base = (f"[0:v]split[a][b];[a]scale={W}:{H}:force_original_aspect_ratio=increase,crop={W}:{H},"
                    f"boxblur=24:2,eq=brightness=-0.08[bg];[b]scale={W}:{H}:force_original_aspect_ratio=decrease[fg];"
                    f"[bg][fg]overlay=(W-w)/2:(H-h)/2")
        elif src_ar > target_ar:
            cw = int(sh * target_ar) // 2 * 2
            if o.layout == "center":
                x = str((sw - cw) // 2)
            else:
                x = crop_x_expr(plan_shots(face_track(src, a, a + dur), cw / sw), sw, cw)
            base = f"[0:v]crop={cw}:{sh // 2 * 2}:'{x}':0,scale={W}:{H}:flags=lanczos"
        else:
            ch = int(sw / target_ar) // 2 * 2
            base = f"[0:v]crop={sw // 2 * 2}:{ch}:0:(ih-{ch})/2,scale={W}:{H}:flags=lanczos"
        graph = f"{base},setsar=1,{ass_f}[v0]"
        inputs = ["-ss", f"{a:.3f}", "-t", f"{dur:.3f}", "-i", str(src)]
        last = "v0"
        idx = 1
        if br.logo and br.logo.exists():
            inputs += ["-i", str(br.logo)]
            lw = max(int(W * br.logo_size) // 2 * 2, 16)
            m = int(W * 0.04)
            xy = {"tl": (f"{m}", f"{m}"), "tr": (f"W-w-{m}", f"{m}"), "bl": (f"{m}", f"H-h-{m * 3}"),
                  "br": (f"W-w-{m}", f"H-h-{m * 3}")}.get(br.logo_pos, (f"W-w-{m}", f"{m}"))
            graph += (f";[{idx}:v]scale={lw}:-1,format=rgba,colorchannelmixer=aa={br.logo_opacity:.2f}[lg];"
                      f"[{last}][lg]overlay={xy[0]}:{xy[1]}[v1]")
            last, idx = "v1", idx + 1
        if br.progress_color:
            ph = max(H // 160, 6)
            graph += (f";color=c={br.progress_color.replace('#', '0x')}:s={W}x{ph}:r=30[pb];"
                      f"[{last}][pb]overlay=x='-w+w*t/{dur:.3f}':y=H-h:shortest=1[v2]")
            last = "v2"

        if progress:
            progress(0.35, "Rendering")
        main = tmp / "main.mp4"
        cmd = ["ffmpeg", "-y", "-v", "error", *inputs, "-filter_complex", graph, "-map", f"[{last}]"]
        if info["has_audio"]:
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
