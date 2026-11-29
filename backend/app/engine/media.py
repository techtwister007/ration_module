"""Thin FFmpeg/ffprobe helpers."""
import json
import subprocess
from pathlib import Path


class MediaError(Exception):
    pass


def run(cmd: list[str], timeout: int = 1800) -> str:
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired as e:
        raise MediaError(f"{cmd[0]} timed out") from e
    if p.returncode != 0:
        tail = (p.stderr or p.stdout or "").strip().splitlines()[-6:]
        raise MediaError(f"{cmd[0]} failed: " + " | ".join(tail))
    return p.stdout


def probe(path: Path) -> dict:
    out = run(["ffprobe", "-v", "error", "-print_format", "json", "-show_format", "-show_streams", str(path)])
    data = json.loads(out)
    v = next((s for s in data.get("streams", []) if s.get("codec_type") == "video"), None)
    a = next((s for s in data.get("streams", []) if s.get("codec_type") == "audio"), None)
    dur = float(data.get("format", {}).get("duration") or 0)
    info = {"duration": dur, "has_audio": a is not None, "width": 0, "height": 0, "fps": 30.0, "rotation": 0}
    if v:
        info["width"], info["height"] = int(v.get("width", 0)), int(v.get("height", 0))
        try:
            n, d = v.get("avg_frame_rate", "30/1").split("/")
            info["fps"] = float(n) / float(d) if float(d) else 30.0
        except Exception:
            pass
        for sd in v.get("side_data_list", []) or []:
            if "rotation" in sd:
                info["rotation"] = int(sd["rotation"])
        if abs(info["rotation"]) in (90, 270):
            info["width"], info["height"] = info["height"], info["width"]
    return info


def extract_audio(src: Path, dst: Path, start: float | None = None, end: float | None = None) -> Path:
    """16 kHz mono 32 kbps MP3 — ~14 MB/hour, ideal for speech-to-text uploads."""
    cmd = ["ffmpeg", "-y", "-v", "error"]
    if start is not None:
        cmd += ["-ss", f"{start:.3f}"]
    cmd += ["-i", str(src)]
    if end is not None and start is not None:
        cmd += ["-t", f"{max(end - start, 0.1):.3f}"]
    cmd += ["-vn", "-ac", "1", "-ar", "16000", "-b:a", "32k", str(dst)]
    run(cmd)
    return dst


def split_audio(src: Path, out_dir: Path, chunk_s: int = 1200) -> list[tuple[Path, float]]:
    dur = probe(src)["duration"]
    if dur <= chunk_s + 30:
        return [(src, 0.0)]
    parts, t, i = [], 0.0, 0
    while t < dur:
        dst = out_dir / f"chunk_{i:03d}.mp3"
        run(["ffmpeg", "-y", "-v", "error", "-ss", f"{t}", "-i", str(src), "-t", f"{chunk_s}", "-c", "copy", str(dst)])
        parts.append((dst, t))
        t += chunk_s
        i += 1
    return parts


def cut(src: Path, dst: Path, start: float, end: float) -> Path:
    """Frame-accurate cut (re-encode, fast preset) — used for uploaded sources."""
    run(["ffmpeg", "-y", "-v", "error", "-ss", f"{start:.3f}", "-i", str(src), "-t", f"{end - start:.3f}",
         "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-c:a", "aac", "-b:a", "192k", str(dst)])
    return dst


def thumbnail(src: Path, dst: Path, at: float = 0.5) -> Path:
    run(["ffmpeg", "-y", "-v", "error", "-ss", f"{at:.2f}", "-i", str(src), "-frames:v", "1",
         "-vf", "scale=360:-2", "-q:v", "4", str(dst)])
    return dst
