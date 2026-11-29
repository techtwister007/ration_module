"""Final render: trim -> reframe (auto/center/fit) -> burned captions -> loudness -> H.264."""
from pathlib import Path

from ..config import get_settings
from ..providers.base import Word
from . import media
from .captions import build_ass
from .reframe import crop_x_expr, face_track, plan_shots

ASPECTS = {"9:16": (9, 16), "1:1": (1, 1), "4:5": (4, 5), "16:9": (16, 9)}


def out_size(aspect: str, short_side: int) -> tuple[int, int]:
    a, b = ASPECTS.get(aspect, (9, 16))
    if a <= b:  # portrait / square: width is the short side
        w = short_side
        h = int(round(short_side * b / a / 2) * 2)
    else:
        h = short_side
        w = int(round(short_side * a / b / 2) * 2)
    return w, h


def render_clip(section: Path, rel_start: float, rel_end: float, words_rel: list[Word], out: Path, *,
                aspect: str = "9:16", layout: str = "auto", template: str = "karaoke", short_side: int = 1080,
                hook: str = "", watermark: str = "", caption_overrides: dict | None = None,
                progress=None) -> Path:
    info = media.probe(section)
    sw, sh = info["width"], info["height"]
    if not sw or not sh:
        raise media.MediaError("source has no video stream")
    dur = max(rel_end - rel_start, 0.5)
    W, H = out_size(aspect, short_side)
    target_ar, src_ar = W / H, sw / sh

    ass_path = out.with_suffix(".ass")
    ass_path.write_text(build_ass(words_rel, W, H, template, hook=hook, watermark=watermark,
                                  overrides=caption_overrides, duration=dur), encoding="utf-8")
    s = get_settings()
    fonts = f":fontsdir='{s.fonts_dir}'" if s.fonts_dir.is_dir() else ""
    ass_f = f"ass=filename='{ass_path}'{fonts}"

    if progress:
        progress(0.15, "Framing the speaker")
    if layout == "fit" or abs(src_ar - target_ar) < 0.02:
        vf = (f"[0:v]split[a][b];[a]scale={W}:{H}:force_original_aspect_ratio=increase,crop={W}:{H},"
              f"boxblur=24:2,eq=brightness=-0.08[bg];[b]scale={W}:{H}:force_original_aspect_ratio=decrease[fg];"
              f"[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1,{ass_f}[v]")
    elif src_ar > target_ar:  # source wider: horizontal crop, track faces
        cw = int(sh * target_ar) // 2 * 2
        if layout == "center":
            x = str((sw - cw) // 2)
        else:
            shots = plan_shots(face_track(section, rel_start, rel_end), cw / sw)
            x = crop_x_expr(shots, sw, cw)
        vf = f"[0:v]crop={cw}:{sh // 2 * 2}:'{x}':0,scale={W}:{H}:flags=lanczos,setsar=1,{ass_f}[v]"
    else:  # source taller than target: vertical center crop
        ch = int(sw / target_ar) // 2 * 2
        vf = f"[0:v]crop={sw // 2 * 2}:{ch}:0:(ih-{ch})/2,scale={W}:{H}:flags=lanczos,setsar=1,{ass_f}[v]"

    if progress:
        progress(0.35, "Rendering")
    cmd = ["ffmpeg", "-y", "-v", "error", "-ss", f"{rel_start:.3f}", "-i", str(section), "-t", f"{dur:.3f}",
           "-filter_complex", vf, "-map", "[v]"]
    if info["has_audio"]:
        cmd += ["-map", "0:a:0", "-af", "loudnorm=I=-14:TP=-1.5:LRA=11", "-c:a", "aac", "-b:a", "160k", "-ar", "48000"]
    cmd += ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20" if short_side >= 1080 else "22",
            "-profile:v", "high", "-pix_fmt", "yuv420p", "-r", "30", "-movflags", "+faststart", str(out)]
    media.run(cmd, timeout=1800)
    return out
