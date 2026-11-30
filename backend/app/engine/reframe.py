"""AI director: turns a landscape clip into a vertical one the way a human editor would.

  1. scan     decode the clip at a few fps (one ffmpeg pipe, no seeking), detect faces
              (YuNet -> MediaPipe -> Haar), track them across frames, measure mouth movement,
              detect scene cuts and read the audio energy.
  2. speaker  active speaker = the face whose mouth moves while there is sound (with
              hysteresis so the camera doesn't flicker between people).
  3. layout   per segment: crop on the speaker, split screen when two people trade lines
              quickly, fit (blurred background) when nobody is on screen (slides, b-roll).
  4. camera   cut to the new speaker on a speaker change or a scene cut; otherwise follow the
              face with a dead zone and damped motion, so the shot is calm but never loses it.

The output is a list of Segments that render.py turns into an ffmpeg filter graph
(per-frame crop positions are sent with `sendcmd`, so there is no limit on keyframes)."""
from __future__ import annotations

import logging
import subprocess
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

log = logging.getLogger("reframe")
MODELS = Path(__file__).resolve().parents[2] / "models"


# ------------------------------------------------------------------ detectors
@dataclass
class Face:
    x: float  # box, normalised to the frame (0..1)
    y: float
    w: float
    h: float
    score: float = 1.0
    mouth: tuple[float, float] | None = None  # normalised mouth centre, when the model gives landmarks

    @property
    def cx(self) -> float:
        return self.x + self.w / 2

    @property
    def cy(self) -> float:
        return self.y + self.h / 2


class YuNet:
    """OpenCV's YuNet (MIT, 230 KB): fast, handles small/turned faces, gives mouth landmarks."""
    name = "yunet"

    def __init__(self):
        import cv2

        path = MODELS / "face_detection_yunet_2023mar.onnx"
        if not path.exists() or not hasattr(cv2, "FaceDetectorYN"):
            raise RuntimeError("yunet model missing")
        self.det = cv2.FaceDetectorYN.create(str(path), "", (320, 320), 0.7, 0.3, 50)
        self.size = (0, 0)

    def __call__(self, frame) -> list[Face]:
        h, w = frame.shape[:2]
        if self.size != (w, h):
            self.det.setInputSize((w, h))
            self.size = (w, h)
        _, faces = self.det.detect(frame)
        out = []
        for f in faces if faces is not None else []:
            x, y, fw, fh = (float(v) for v in f[:4])
            mx, my = (f[10] + f[12]) / 2, (f[11] + f[13]) / 2  # mouth corners
            out.append(Face(x / w, y / h, fw / w, fh / h, float(f[14]), (mx / w, my / h)))
        return out


class MediaPipeFaces:
    """Google MediaPipe BlazeFace (short range). Optional: `pip install mediapipe`."""
    name = "mediapipe"

    def __init__(self):
        import mediapipe as mp
        from mediapipe.tasks.python import BaseOptions, vision

        path = MODELS / "blaze_face_short_range.tflite"
        if not path.exists():
            raise RuntimeError("mediapipe model missing")
        self.mp = mp
        self.det = vision.FaceDetector.create_from_options(
            vision.FaceDetectorOptions(base_options=BaseOptions(model_asset_path=str(path)), min_detection_confidence=0.5))

    def __call__(self, frame) -> list[Face]:
        h, w = frame.shape[:2]
        img = self.mp.Image(image_format=self.mp.ImageFormat.SRGB, data=np.ascontiguousarray(frame[:, :, ::-1]))
        out = []
        for d in self.det.detect(img).detections:
            b = d.bounding_box
            kp = d.keypoints[3] if len(d.keypoints) > 3 else None  # mouth centre
            out.append(Face(b.origin_x / w, b.origin_y / h, b.width / w, b.height / h,
                            d.categories[0].score if d.categories else 1.0, (kp.x, kp.y) if kp else None))
        return out


class Haar:
    """Last resort: frontal + profile cascades shipped with OpenCV."""
    name = "haar"

    def __init__(self):
        import cv2

        self.cv2 = cv2
        self.front = cv2.CascadeClassifier(cv2.data.haarcascades + "haarcascade_frontalface_default.xml")
        self.side = cv2.CascadeClassifier(cv2.data.haarcascades + "haarcascade_profileface.xml")

    def __call__(self, frame) -> list[Face]:
        cv2 = self.cv2
        h, w = frame.shape[:2]
        gray = cv2.equalizeHist(cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY))
        boxes = list(self.front.detectMultiScale(gray, 1.15, 6, minSize=(24, 24)))
        if not boxes:
            boxes = list(self.side.detectMultiScale(gray, 1.15, 6, minSize=(24, 24)))
        return [Face(x / w, y / h, fw / w, fh / h) for x, y, fw, fh in boxes]


_DETECTORS = {"yunet": YuNet, "mediapipe": MediaPipeFaces, "haar": Haar}
_cache: dict[str, object] = {}


def get_detector(chain: list[str] | None = None):
    from ..config import get_settings

    for name in chain or get_settings().chain("face_detectors"):
        if name in _cache:
            return _cache[name]
        try:
            _cache[name] = _DETECTORS[name]()
            return _cache[name]
        except Exception as e:  # model missing / package not installed
            log.info("face detector %s unavailable: %s", name, e)
    _cache["haar"] = Haar()
    return _cache["haar"]


def _detector():  # backwards compatible helper (cover frame scoring)
    return get_detector()


# ------------------------------------------------------------------ scan
@dataclass
class Track:
    id: int
    frames: dict[int, Face] = field(default_factory=dict)
    motion: dict[int, float] = field(default_factory=dict)  # mouth movement per frame
    last_patch: tuple | None = None
    last_i: int = -10

    def at(self, i: int) -> Face | None:
        return self.frames.get(i)


OFF_CAMERA = -1  # active speaker value: a voice with no face on screen


@dataclass
class Scan:
    fps: float
    n: int
    width: int   # source pixels
    height: int
    tracks: list[Track]
    cuts: list[int]          # frame indexes where a new shot starts
    energy: np.ndarray       # audio RMS per frame (0..1), zeros if no audio
    detector: str = ""
    turns: list = field(default_factory=list)          # diarization: [Turn(t0, t1, speaker)] (clip-relative)
    voice_to_track: dict = field(default_factory=dict)  # speaker -> track id (missing = off camera)
    stats: dict = field(default_factory=dict)           # filled by plan(): voices, linked, off_camera seconds

    def t(self, i: int) -> float:
        return i / self.fps


def _frames(video: Path, start: float, dur: float, fps: float, h: int):
    """Yield BGR frames at `fps`, scaled to height h, via a single ffmpeg decode."""
    from . import media

    info = media.probe(video)
    sw, sh = info["width"], info["height"]
    w = int(round(sw * h / sh / 2) * 2) if sh else h * 16 // 9
    cmd = ["ffmpeg", "-v", "error", "-ss", f"{start:.3f}", "-i", str(video), "-t", f"{dur:.3f}",
           "-vf", f"fps={fps},scale={w}:{h}", "-f", "rawvideo", "-pix_fmt", "bgr24", "-"]
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    size = w * h * 3
    try:
        while True:
            buf = p.stdout.read(size)
            if len(buf) < size:
                break
            yield np.frombuffer(buf, np.uint8).reshape(h, w, 3)
    finally:
        p.stdout.close()
        p.kill()
        p.wait()


def energy_curve(src: Path, start: float, dur: float, hop: float, sr: int = 8000) -> np.ndarray:
    """Audio RMS per `hop` seconds, normalised to 0..1 (robust max)."""
    cmd = ["ffmpeg", "-v", "error", "-ss", f"{start:.3f}", "-i", str(src), "-t", f"{dur:.3f}", "-vn", "-ac", "1",
           "-ar", str(sr), "-f", "s16le", "-"]
    try:
        raw = subprocess.run(cmd, capture_output=True, timeout=600).stdout
    except Exception:
        return np.zeros(0)
    x = np.frombuffer(raw, np.int16).astype(np.float32) / 32768
    step = max(int(sr * hop), 1)
    n = len(x) // step
    if n == 0:
        return np.zeros(0)
    rms = np.sqrt((x[: n * step].reshape(n, step) ** 2).mean(axis=1))
    top = np.percentile(rms, 95)
    if top < 0.002:  # digital silence: don't amplify noise into a fake signal
        return np.zeros(n)
    return np.clip(rms / top, 0, 1)


def _patch(gray: np.ndarray, x0: float, y0: float, x1: float, y1: float) -> np.ndarray | None:
    import cv2

    h, w = gray.shape
    x0, y0, x1, y1 = max(int(x0 * w), 0), max(int(y0 * h), 0), min(int(x1 * w), w), min(int(y1 * h), h)
    if x1 - x0 < 4 or y1 - y0 < 3:
        return None
    p = cv2.resize(gray[y0:y1, x0:x1], (32, 16)).astype(np.float32)
    return (p - p.mean()) / (p.std() + 1e-3)


def _face_patches(gray: np.ndarray, f: Face) -> tuple[np.ndarray | None, np.ndarray | None]:
    """(mouth, eyes) patches. Talking moves the mouth much more than the eyes; turning the head moves both."""
    if f.mouth:
        mx, my = f.mouth
        mouth = _patch(gray, mx - f.w * 0.3, my - f.h * 0.15, mx + f.w * 0.3, my + f.h * 0.18)
    else:
        mouth = _patch(gray, f.x + f.w * 0.2, f.y + f.h * 0.62, f.x + f.w * 0.8, f.y + f.h * 0.95)
    eyes = _patch(gray, f.x + f.w * 0.15, f.y + f.h * 0.2, f.x + f.w * 0.85, f.y + f.h * 0.5)
    return mouth, eyes


def scan(video: Path, start: float, end: float, fps: float = 6.0, height: int | None = None, detector=None,
         diarize: bool = True) -> Scan:
    import cv2

    from . import media

    info = media.probe(video)
    dur = max(end - start, 0.1)
    det = detector or get_detector()
    # 540p keeps faces of people far from the camera (wide podcast shots, panels) detectable
    height = height or (540 if info["height"] >= 720 else max(info["height"], 240))
    tracks: list[Track] = []
    cuts = [0]
    prev_hist = None
    i = -1
    for i, frame in enumerate(_frames(video, start, dur, fps, height)):
        gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        hist = cv2.calcHist([cv2.cvtColor(frame, cv2.COLOR_BGR2HSV)], [0, 1], None, [16, 8], [0, 180, 0, 256])
        cv2.normalize(hist, hist)
        if prev_hist is not None and cv2.compareHist(prev_hist, hist, cv2.HISTCMP_BHATTACHARYYA) > 0.45:
            cuts.append(i)
            for tr in tracks:
                tr.last_patch = None  # new shot: don't compare mouths across it
        prev_hist = hist
        faces = [f for f in det(frame) if f.w > 0.014]
        # greedy association to existing tracks by centre distance (relative to face size)
        free = list(tracks)
        for f in sorted(faces, key=lambda f: -f.w * f.h):
            best, bd = None, 1e9
            for tr in free:
                if i - tr.last_i > fps * 3:
                    continue
                g = tr.frames[tr.last_i]
                d = np.hypot(f.cx - g.cx, f.cy - g.cy) / max(f.w, g.w)
                if d < bd:
                    best, bd = tr, d
            if best is None or bd > 1.2:
                best = Track(id=len(tracks))
                tracks.append(best)
            else:
                free.remove(best)
            patch = _face_patches(gray, f)
            lp = best.last_patch
            if patch[0] is not None and lp is not None and lp[0] is not None and i - best.last_i == 1:
                mouth = float(np.abs(patch[0] - lp[0]).mean())
                eyes = float(np.abs(patch[1] - lp[1]).mean()) if patch[1] is not None and lp[1] is not None else 0
                best.motion[i] = max(mouth - 0.8 * eyes, 0.0)
            best.last_patch = patch
            best.frames[i] = f
            best.last_i = i
    n = i + 1
    # drop flickers (false positives): a real person is on screen for > 0.7 s
    tracks = [t for t in tracks if len(t.frames) >= max(3, fps * 0.7)]
    energy = np.zeros(n)
    if info["has_audio"] and n:
        e = energy_curve(video, start, dur, 1 / fps)
        energy[: min(n, len(e))] = e[:n]
    sc = Scan(fps=fps, n=n, width=info["width"], height=info["height"], tracks=tracks, cuts=cuts,
              energy=energy, detector=getattr(det, "name", ""))
    if diarize and info["has_audio"] and n and energy.any():
        from .diarize import diarize as run_diarize

        sc.turns = run_diarize(video, start, dur)
        sc.voice_to_track = link_voices(sc)
    return sc


def link_voices(sc: Scan) -> dict[int, int]:
    """Match each voice to the face whose mouth moves during that voice's turns (and not others')."""
    from .diarize import speaker_at

    speakers = sorted({t.speaker for t in sc.turns})
    if len(speakers) < 2 or not sc.tracks:
        return {}
    per_frame = [speaker_at(sc.turns, i / sc.fps) for i in range(sc.n)]
    scores: list[tuple[float, int, int]] = []
    for s in speakers:
        mine = [i for i, v in enumerate(per_frame) if v == s]
        other = [i for i, v in enumerate(per_frame) if v is not None and v != s]
        for tr in sc.tracks:
            on = [tr.motion[i] for i in mine if i in tr.motion]
            off = [tr.motion[i] for i in other if i in tr.motion]
            visible = sum(1 for i in mine if i in tr.frames) / max(len(mine), 1)
            if visible < 0.3 or len(on) < 3:
                continue
            gain = float(np.mean(on)) - (float(np.mean(off)) if off else 0.0)
            scores.append((gain / (float(np.mean(on)) + 1e-6), s, tr.id))  # relative: works for big and small faces
    out: dict[int, int] = {}
    used: set[int] = set()
    for sc_, s, tid in sorted(scores, reverse=True):
        if sc_ < 0.15 or s in out or tid in used:  # mouth must clearly move more during this voice
            continue
        out[s] = tid
        used.add(tid)
    return out


# ------------------------------------------------------------------ plan
@dataclass
class Segment:
    t0: float
    t1: float
    kind: str                                  # crop | split | fit
    xs: list[float] = field(default_factory=list)  # crop: normalised crop centre per scan frame
    split: tuple[Face, Face] | None = None     # split: (top person, bottom person) median boxes
    speaker: int | None = None
    jumps: list[int] = field(default_factory=list)  # crop: scan frames (relative) where the camera cuts

    def x_at(self, t: float, fps: float) -> float:
        """Crop centre at time t (seconds since segment start): linear between scan frames, hard at cuts."""
        if not self.xs:
            return 0.5
        f = t * fps
        i = min(int(f), len(self.xs) - 1)
        j = min(i + 1, len(self.xs) - 1)
        if j in self.jumps or j == i:
            return self.xs[i]
        return self.xs[i] + (self.xs[j] - self.xs[i]) * (f - i)

    def to_dict(self) -> dict:
        d = {"t0": round(self.t0, 2), "t1": round(self.t1, 2), "kind": self.kind}
        if self.kind == "crop" and self.xs:
            d["x"] = round(float(np.median(self.xs)), 3)
        return d


def _smooth(a: np.ndarray, k: int) -> np.ndarray:
    if k <= 1 or len(a) == 0:
        return a
    ker = np.ones(k) / k
    return np.convolve(np.pad(a, (k // 2, k - 1 - k // 2), mode="edge"), ker, mode="valid")


def active_speakers(sc: Scan, min_hold: float = 1.6, margin: float = 1.35) -> list[int | None]:
    """Track id of the person talking, per frame (None = nobody visible, OFF_CAMERA = voice without a face).
    Uses the diarized voices when they could be linked to faces, else the visual mouth-motion heuristic."""
    n, fps = sc.n, sc.fps
    if not sc.tracks or n == 0:
        return [None] * n
    if sc.voice_to_track:
        return _audio_speakers(sc)
    k = max(int(fps * 0.8), 1)
    score = {}
    for tr in sc.tracks:
        m = np.array([tr.motion.get(i, np.nan) for i in range(n)])
        present = np.array([i in tr.frames for i in range(n)], float)
        m = np.where(np.isnan(m), 0.0, m)
        talk = _smooth(m, k)
        # louder audio makes mouth movement count more; size breaks ties (main subject)
        size = np.array([tr.frames[i].w if i in tr.frames else 0 for i in range(n)])
        score[tr.id] = present * (talk * (0.4 + sc.energy[:n]) + size * 0.15 + 1e-3)
    out: list[int | None] = []
    cur, since = None, 0
    for i in range(n):
        visible = [tid for tid, s in score.items() if s[i] > 0]
        if not visible:
            out.append(cur if cur is not None and i - since < fps * 0.5 else None)
            continue
        best = max(visible, key=lambda tid: score[tid][i])
        if cur not in visible:
            cur, since = best, i
        elif best != cur and (i - since) >= fps * min_hold and score[best][i] > score[cur][i] * margin:
            cur, since = best, i
        out.append(cur)
    return out


def _audio_speakers(sc: Scan, min_hold: float = 1.0) -> list[int | None]:
    from .diarize import speaker_at

    n, fps = sc.n, sc.fps
    raw: list[int | None] = []
    for i in range(n):
        v = speaker_at(sc.turns, i / fps)
        if v is None:
            raw.append(None)  # pause: keep whoever spoke last
            continue
        tid = sc.voice_to_track.get(v)
        if tid is None:
            raw.append(OFF_CAMERA)
        else:
            tr = next(t for t in sc.tracks if t.id == tid)
            raw.append(tid if any(j in tr.frames for j in range(max(0, i - int(fps)), min(n, i + int(fps)))) else OFF_CAMERA)
    out: list[int | None] = []
    cur, since = None, 0
    for i, v in enumerate(raw):
        if v is None:
            out.append(cur)
            continue
        if cur is None or (v != cur and i - since >= fps * min_hold):
            cur, since = v, i
        elif v != cur:  # too soon after the last cut: look ahead, switch only if the new voice keeps talking
            ahead = raw[i:i + int(fps * min_hold)]
            if ahead.count(v) >= len(ahead) * 0.8:
                cur, since = v, i
        out.append(cur)
    return out


def _runs(labels: list, min_len: int) -> list[tuple[int, int, object]]:
    """Run-length encode labels, absorbing runs shorter than min_len into the neighbour."""
    runs: list[list] = []
    for i, lab in enumerate(labels):
        if runs and runs[-1][2] == lab:
            runs[-1][1] = i + 1
        else:
            runs.append([i, i + 1, lab])
    changed = True
    while changed and len(runs) > 1:
        changed = False
        for j, r in enumerate(runs):
            if r[1] - r[0] < min_len:
                nb = j - 1 if j > 0 else j + 1
                if j > 0 and j + 1 < len(runs):  # merge into the longer neighbour
                    nb = j - 1 if runs[j - 1][1] - runs[j - 1][0] >= runs[j + 1][1] - runs[j + 1][0] else j + 1
                a, b = runs[nb], r
                runs[nb] = [min(a[0], b[0]), max(a[1], b[1]), a[2]]
                del runs[j]
                changed = True
                break
        # merge equal neighbours
        k = 0
        while k + 1 < len(runs):
            if runs[k][2] == runs[k + 1][2]:
                runs[k][1] = runs[k + 1][1]
                del runs[k + 1]
            else:
                k += 1
    return [tuple(r) for r in runs]


def plan(sc: Scan, crop_frac: float, mode: str = "auto") -> list[Segment]:
    """mode: auto (director: cuts, follow, split, fit) | track (follow the speaker, crop only)."""
    n, fps = sc.n, sc.fps
    end = n / fps if n else 0.0
    if n == 0 or not sc.tracks:
        return [Segment(0, max(end, 0.1), "fit" if mode == "auto" and n else "crop", xs=[0.5] * max(n, 1))]
    spk = active_speakers(sc)
    sc.stats = {"voices": len({t.speaker for t in sc.turns}), "voices_linked": len(sc.voice_to_track),
                "off_camera": round(sum(1 for v in spk if v == OFF_CAMERA) / fps, 1),
                "speaker_source": "voice+face" if sc.voice_to_track else "face"}
    by_id = {t.id: t for t in sc.tracks}
    half = crop_frac / 2

    # ---- layout label per frame
    labels: list[str] = []
    win = int(fps * 8)
    switches = np.zeros(n)
    for i in range(1, n):
        talking = sc.energy[i] > 0.15 if sc.energy.any() else False  # no sound -> nobody is "trading lines"
        on_screen = spk[i] not in (None, OFF_CAMERA) and spk[i - 1] not in (None, OFF_CAMERA)
        switches[i] = 1.0 if talking and on_screen and spk[i] != spk[i - 1] else 0.0
    for i in range(n):
        vis = [t for t in sc.tracks if i in t.frames]
        if not vis:
            labels.append("fit" if mode == "auto" else "crop")
            continue
        if spk[i] == OFF_CAMERA and mode == "auto":
            # someone off screen is talking: a wide shot of the room instead of a random face
            fs_ = [t.frames[i] for t in vis]
            span = max(f.x + f.w for f in fs_) - min(f.x for f in fs_)
            labels.append("crop" if span < crop_frac * 0.9 else "fit")
            continue
        if mode == "auto" and len(vis) >= 2:
            a, b = sorted(vis, key=lambda t: -t.frames[i].w)[:2]
            fa, fb = a.frames[i], b.frames[i]
            apart = abs(fa.cx - fb.cx) + (fa.w + fb.w) / 2 > crop_frac * 0.95
            lo, hi = max(0, i - win // 2), min(n, i + win // 2)
            busy = switches[lo:hi].sum() >= 2  # rapid back-and-forth
            labels.append("split" if apart and busy else "crop")
        else:
            labels.append("crop")
    runs = _runs(labels, int(fps * 2.5))

    segs: list[Segment] = []
    cuts = set(sc.cuts)
    for a, b, kind in runs:
        if kind == "fit":
            segs.append(Segment(a / fps, b / fps, "fit"))
            continue
        if kind == "split":
            counts: dict[int, int] = {}
            for i in range(a, b):
                for t in sc.tracks:
                    if i in t.frames:
                        counts[t.id] = counts.get(t.id, 0) + 1
            ids = sorted(counts, key=lambda k: -counts[k])[:2]
            if len(ids) == 2:
                med = []
                for tid in ids:
                    fs = [by_id[tid].frames[i] for i in range(a, b) if i in by_id[tid].frames]
                    med.append(Face(*(float(np.median([getattr(f, k) for f in fs])) for k in ("x", "y", "w", "h"))))
                top, bot = sorted(med, key=lambda f: f.cx)
                segs.append(Segment(a / fps, b / fps, "split", split=(top, bot)))
                continue
        # ---- crop: camera on the active speaker
        xs: list[float] = []
        jumps: list[int] = []
        cam = None
        vel = 0.0
        last_spk = None
        for i in range(a, b):
            sid = spk[i]
            vis = [t for t in sc.tracks if i in t.frames]
            target = None
            if sid == OFF_CAMERA and vis:  # listener reaction / group framing while an off-screen voice talks
                fs_ = [t.frames[i] for t in vis]
                target = (min(f.x for f in fs_) + max(f.x + f.w for f in fs_)) / 2
            elif sid is not None and sid in by_id:
                f = by_id[sid].frames.get(i) or by_id[sid].frames.get(by_id[sid].last_i)
                # nearest known position of this person
                if i not in by_id[sid].frames:
                    near = min(by_id[sid].frames, key=lambda j: abs(j - i))
                    f = by_id[sid].frames[near]
                target = f.cx
                # two people close together: frame both
                if len(vis) >= 2:
                    xs2 = sorted([t.frames[i] for t in vis], key=lambda f: -f.w)[:2]
                    span = abs(xs2[0].cx - xs2[1].cx) + (xs2[0].w + xs2[1].w) / 2
                    if span < crop_frac * 0.9:
                        target = (xs2[0].cx + xs2[1].cx) / 2
            if target is None:
                target = cam if cam is not None else 0.5
            target = min(max(target, half), 1 - half)
            jump = cam is None or i in cuts or (sid != last_spk and last_spk is not None)
            if jump:
                cam, vel = target, 0.0
                jumps.append(i - a)
            else:
                err = target - cam
                dead = crop_frac * 0.12  # small movements: stay still
                desired = (err - np.sign(err) * dead) * 0.35 if abs(err) > dead else 0.0
                vel = 0.5 * vel + 0.5 * desired
                vmax = crop_frac * 0.8 / fps  # never pan faster than ~0.8 crop widths per second
                vel = float(np.clip(vel, -vmax, vmax))
                cam = cam + vel
                cam = min(max(cam, half), 1 - half)
            last_spk = sid
            xs.append(float(cam))
        segs.append(Segment(a / fps, b / fps, "crop", xs=xs, jumps=jumps, speaker=spk[a] if a < n else None))
    segs[-1].t1 = max(segs[-1].t1, end)
    return segs


def summary(segs: list[Segment]) -> dict:
    kinds: dict[str, float] = {}
    for s in segs:
        kinds[s.kind] = kinds.get(s.kind, 0) + s.t1 - s.t0
    crops = [s for s in segs if s.kind == "crop"]
    speakers = {s.speaker for s in crops if s.speaker is not None}
    return {"segments": [s.to_dict() for s in segs], "seconds": {k: round(v, 1) for k, v in kinds.items()},
            "speaker_changes": sum(1 for a, b in zip(crops, crops[1:]) if a.speaker != b.speaker),
            "people": len(speakers)}


# ------------------------------------------------------------------ legacy API (kept for the cover tool + tests)
def face_track(video: Path, start: float, end: float, sample_fps: float = 3.0) -> list[tuple[float, float | None]]:
    sc = scan(video, start, end, fps=sample_fps)
    out = []
    for i in range(sc.n):
        fs = [t.frames[i] for t in sc.tracks if i in t.frames]
        out.append((i / sc.fps, max(fs, key=lambda f: f.w).cx if fs else None))
    return out


def plan_shots(track: list[tuple[float, float | None]], crop_frac: float, min_shot: float = 1.2,
               tolerance: float = 0.33) -> list[tuple[float, float]]:
    """Stable shots from a noisy track (single person). crop_frac = crop width / source width."""
    if not track or all(c is None for _, c in track):
        return [(0.0, 0.5)]
    vals: list[float] = []
    last = next(c for _, c in track if c is not None)
    for _, c in track:
        last = c if c is not None else last
        vals.append(last)
    arr = np.array(vals)
    sm = np.array([np.median(arr[max(0, i - 2): i + 3]) for i in range(len(arr))])
    half = crop_frac / 2
    clamp = lambda c: float(min(max(c, half), 1 - half))  # noqa: E731
    shots = [(0.0, clamp(sm[0]))]
    for i, (t, _) in enumerate(track):
        if abs(sm[i] - shots[-1][1]) > crop_frac * tolerance and t - shots[-1][0] >= min_shot:
            shots.append((t, clamp(sm[i])))
    return shots


def crop_x_expr(shots: list[tuple[float, float]], src_w: int, crop_w: int) -> str:
    def x_of(c: float) -> int:
        return int(min(max(c * src_w - crop_w / 2, 0), src_w - crop_w))

    shots = shots[:60]
    expr = str(x_of(shots[-1][1]))
    for i in range(len(shots) - 2, -1, -1):
        expr = f"if(lt(t,{shots[i + 1][0]:.2f}),{x_of(shots[i][1])},{expr})"
    return expr
