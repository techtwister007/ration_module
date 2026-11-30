"""AI dubbing: translate the clip line by line, speak each line with a TTS voice, fit every line
into the time the original speaker used (speeding up gently when a language runs long), and lay
the voice over the original audio (ducked "voice-over" or fully replaced).

Captions follow the dubbed voice, so the burned-in text is in the new language too."""
import re
from collections.abc import Callable
from pathlib import Path

from ..providers.base import Word
from . import media


def sentences(words_rel: list[Word], max_s: float = 9.0) -> list[tuple[float, float, str]]:
    """Group words into lines that end at punctuation, long pauses or max_s seconds."""
    out, cur = [], []
    for i, w in enumerate(words_rel):
        cur.append(w)
        nxt = words_rel[i + 1] if i + 1 < len(words_rel) else None
        gap = (nxt[0] - w[1]) if nxt else 99
        if re.search(r"[.!?।]$", w[2]) or gap > 0.7 or w[1] - cur[0][0] >= max_s:
            out.append((cur[0][0], cur[-1][1], " ".join(x[2] for x in cur)))
            cur = []
    if cur:
        out.append((cur[0][0], cur[-1][1], " ".join(x[2] for x in cur)))
    return out


def fit_lines(lines: list[tuple[float, float, str]], clip_dur: float, synth: Callable[[str, Path], Path], tmp: Path,
              max_speed: float = 1.6) -> tuple[Path, list[Word], list[dict]]:
    """Speak each translated line inside its slot. Returns (voice track wav, caption words, per-line report)."""
    parts, words, report = [], [], []
    for k, (a, b, text) in enumerate(lines):
        if not text.strip():
            continue
        raw = synth(text, tmp / f"line{k}.mp3")  # providers may return mp3 or wav; ffmpeg sniffs the content
        d = media.probe(raw)["duration"]
        nxt = lines[k + 1][0] if k + 1 < len(lines) else clip_dur
        room = max(nxt - a - 0.05, 0.3)  # may run into the pause before the next line
        speed = 1.0
        if d > room:
            speed = min(d / room, max_speed)
        elif d < (b - a) * 0.6:
            speed = max(d / ((b - a) * 0.8), 0.9)  # a much shorter line: slow down a touch (never below 0.9)
        out = tmp / f"line{k}.wav"
        media.run(["ffmpeg", "-y", "-v", "error", "-i", str(raw), "-af",
                   f"atempo={speed:.3f},aresample=48000,aformat=channel_layouts=mono", "-ac", "1", str(out)])
        spoken = d / speed
        parts.append((a, out))
        toks = text.split()
        total = sum(len(t) for t in toks) or 1
        t = a
        for tok in toks:
            dt = spoken * len(tok) / total
            words.append((round(t, 3), round(t + dt, 3), tok))
            t += dt
        report.append({"t": round(a, 2), "speed": round(speed, 2), "overflow": round(max(spoken - room, 0), 2)})
    track = tmp / "dub.wav"
    if not parts:
        media.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", f"anullsrc=r=48000:cl=mono", "-t",
                   f"{clip_dur:.3f}", str(track)])
        return track, words, report
    args, filt = [], []
    for j, (a, p) in enumerate(parts):
        args += ["-i", str(p)]
        filt.append(f"[{j}:a]adelay={int(a * 1000)}:all=1[d{j}]")
    filt.append("".join(f"[d{j}]" for j in range(len(parts))) +
                f"amix=inputs={len(parts)}:duration=longest:normalize=0,apad=whole_dur={clip_dur:.3f},"
                f"atrim=0:{clip_dur:.3f}[out]")
    media.run(["ffmpeg", "-y", "-v", "error", *args, "-filter_complex", ";".join(filt), "-map", "[out]", "-ac", "1",
               "-ar", "48000", str(track)])
    return track, words, report


def cut_track(track: Path, keep: list[tuple[float, float]], out: Path) -> Path:
    """Apply the clip's filler/silence cuts (clip-relative kept segments) to the voice track."""
    sel = "+".join(f"between(t,{a:.3f},{b:.3f})" for a, b in keep)
    media.run(["ffmpeg", "-y", "-v", "error", "-i", str(track), "-af", f"aselect='{sel}',asetpts=N/SR/TB", str(out)])
    return out
