"""Face-aware reframing: returns a list of (t, center_x) "camera shots" so the crop
holds still and only cuts when the speaker moves (looks edited, not jittery)."""
from pathlib import Path

import numpy as np

_cascade = None


def _detector():
    global _cascade
    if _cascade is None:
        import cv2

        _cascade = cv2.CascadeClassifier(cv2.data.haarcascades + "haarcascade_frontalface_default.xml")
    return _cascade


def face_track(video: Path, start: float, end: float, sample_fps: float = 3.0) -> list[tuple[float, float | None]]:
    """Returns [(t_rel, cx_normalised or None)] sampled across [start, end]."""
    import cv2

    cap = cv2.VideoCapture(str(video))
    if not cap.isOpened():
        return []
    out = []
    det = _detector()
    t = start
    step = 1.0 / sample_fps
    while t < end:
        cap.set(cv2.CAP_PROP_POS_MSEC, t * 1000)
        ok, frame = cap.read()
        if not ok:
            break
        h, w = frame.shape[:2]
        scale = 360 / h if h > 360 else 1.0
        small = cv2.resize(frame, (int(w * scale), int(h * scale))) if scale != 1.0 else frame
        gray = cv2.equalizeHist(cv2.cvtColor(small, cv2.COLOR_BGR2GRAY))
        faces = det.detectMultiScale(gray, scaleFactor=1.15, minNeighbors=6, minSize=(int(24), int(24)))
        if len(faces):
            x, y, fw, fh = max(faces, key=lambda f: f[2] * f[3])
            out.append((t - start, (x + fw / 2) / small.shape[1]))
        else:
            out.append((t - start, None))
        t += step
    cap.release()
    return out


def plan_shots(track: list[tuple[float, float | None]], crop_frac: float, min_shot: float = 1.2,
               tolerance: float = 0.33) -> list[tuple[float, float]]:
    """Turn a noisy face track into stable shots. crop_frac = crop width / source width."""
    if not track or all(c is None for _, c in track):
        return [(0.0, 0.5)]
    # fill gaps (hold last seen position; leading gap takes first seen)
    vals: list[float] = []
    first = next(c for _, c in track if c is not None)
    last = first
    for _, c in track:
        last = c if c is not None else last
        vals.append(last)
    # median smoothing
    arr = np.array(vals)
    k = 5
    sm = np.array([np.median(arr[max(0, i - k // 2): i + k // 2 + 1]) for i in range(len(arr))])
    half = crop_frac / 2
    clamp = lambda c: float(min(max(c, half), 1 - half))  # noqa: E731
    shots = [(0.0, clamp(sm[0]))]
    for i, (t, _) in enumerate(track):
        cur = shots[-1][1]
        if abs(sm[i] - cur) > crop_frac * tolerance and t - shots[-1][0] >= min_shot:
            shots.append((t, clamp(sm[i])))
    return shots


def crop_x_expr(shots: list[tuple[float, float]], src_w: int, crop_w: int) -> str:
    """ffmpeg crop x expression (piecewise constant over time)."""
    def x_of(c: float) -> int:
        return int(min(max(c * src_w - crop_w / 2, 0), src_w - crop_w))

    shots = shots[:60]
    expr = str(x_of(shots[-1][1]))
    for i in range(len(shots) - 2, -1, -1):
        expr = f"if(lt(t,{shots[i + 1][0]:.2f}),{x_of(shots[i][1])},{expr})"
    return expr  # caller wraps it in single quotes inside the filtergraph
