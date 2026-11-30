"""Who is speaking when — from the audio alone (speaker diarization).

Default backend is free and local (numpy only): MFCC voice fingerprints per 1.5 s window,
clustered into 1-4 voices, then smoothed. It reliably separates distinct voices (e.g. a man
and a woman, host and guest on different mics); similar voices are harder. If `pyannote.audio`
is installed and HF_TOKEN is set, the much stronger pyannote pipeline is used instead.

The AI director then links each voice to a face (whose mouth moves during that voice's turns).
A voice with no matching face is an off-camera speaker -> the director shows a wide shot."""
from __future__ import annotations

import logging
import subprocess
from dataclasses import dataclass
from pathlib import Path

import numpy as np

log = logging.getLogger("diarize")
SR = 16000


@dataclass
class Turn:
    t0: float
    t1: float
    speaker: int


def load_audio(src: Path, start: float, dur: float) -> np.ndarray:
    cmd = ["ffmpeg", "-v", "error", "-ss", f"{start:.3f}", "-i", str(src), "-t", f"{dur:.3f}", "-vn", "-ac", "1",
           "-ar", str(SR), "-f", "s16le", "-"]
    raw = subprocess.run(cmd, capture_output=True, timeout=600).stdout
    return np.frombuffer(raw, np.int16).astype(np.float32) / 32768


def _mel_filters(n_fft: int, n_mels: int = 40) -> np.ndarray:
    hz2mel = lambda f: 2595 * np.log10(1 + f / 700)  # noqa: E731
    mel2hz = lambda m: 700 * (10 ** (m / 2595) - 1)  # noqa: E731
    pts = mel2hz(np.linspace(hz2mel(60), hz2mel(SR / 2 - 200), n_mels + 2))
    bins = np.floor((n_fft + 1) * pts / SR).astype(int)
    fb = np.zeros((n_mels, n_fft // 2 + 1))
    for m in range(1, n_mels + 1):
        a, c, b = bins[m - 1], bins[m], bins[m + 1]
        for k in range(a, c):
            fb[m - 1, k] = (k - a) / max(c - a, 1)
        for k in range(c, b):
            fb[m - 1, k] = (b - k) / max(b - c, 1)
    return fb


def mfcc(x: np.ndarray, n_mfcc: int = 20) -> tuple[np.ndarray, np.ndarray]:
    """(frames x n_mfcc MFCCs, per-frame log energy) with 25 ms windows, 10 ms hop."""
    win, hop, n_fft = 400, 160, 512
    if len(x) < win:
        return np.zeros((0, n_mfcc)), np.zeros(0)
    x = np.append(x[0], x[1:] - 0.97 * x[:-1])  # pre-emphasis
    n = 1 + (len(x) - win) // hop
    idx = np.arange(win)[None, :] + hop * np.arange(n)[:, None]
    frames = x[idx] * np.hamming(win)
    pw = np.abs(np.fft.rfft(frames, n_fft)) ** 2 / n_fft
    mel = np.log(pw @ _mel_filters(n_fft).T + 1e-10)
    k = np.arange(n_mfcc)[:, None]
    dct = np.cos(np.pi * k * (2 * np.arange(mel.shape[1])[None, :] + 1) / (2 * mel.shape[1]))
    c = mel @ dct.T
    energy = np.log(frames.var(axis=1) + 1e-10)
    return c, energy


def _kmeans(X: np.ndarray, k: int, iters: int = 30, seed: int = 0) -> tuple[np.ndarray, float]:
    rng = np.random.default_rng(seed)
    cent = X[rng.choice(len(X), 1)]
    for _ in range(1, k):  # k-means++ init
        d = np.min(((X[:, None, :] - cent[None]) ** 2).sum(-1), axis=1)
        cent = np.vstack([cent, X[rng.choice(len(X), 1, p=d / d.sum())]])
    for _ in range(iters):
        lab = np.argmin(((X[:, None, :] - cent[None]) ** 2).sum(-1), axis=1)
        new = np.array([X[lab == j].mean(0) if (lab == j).any() else cent[j] for j in range(k)])
        if np.allclose(new, cent):
            break
        cent = new
    inertia = float(((X - cent[lab]) ** 2).sum())
    return lab, inertia


def _merge_small(X: np.ndarray, lab: np.ndarray, min_size: int) -> np.ndarray:
    lab = lab.copy()
    while True:
        ids, counts = np.unique(lab, return_counts=True)
        if len(ids) < 2 or counts.min() >= min_size:
            return lab
        small = ids[counts.argmin()]
        cents = {j: X[lab == j].mean(0) for j in ids if j != small}
        for i in np.where(lab == small)[0]:
            lab[i] = min(cents, key=lambda j: ((X[i] - cents[j]) ** 2).sum())


def _merge_mixtures(X: np.ndarray, lab: np.ndarray) -> np.ndarray:
    """A cluster whose centre lies between two other centres is made of turn changes: split it between them."""
    lab = lab.copy()
    changed = True
    while changed:
        changed = False
        ids = list(np.unique(lab))
        if len(ids) < 3:
            return lab
        half = X.shape[1] // 2  # mean-MFCC part only: a mix of two voices averages between them, but
        cents = {j: X[lab == j, :half].mean(0) for j in ids}  # its spread (std part) is larger than either
        for j in ids:
            for a in ids:
                for b in ids:
                    if len({a, b, j}) < 3 or a > b:
                        continue
                    ab = cents[b] - cents[a]
                    al = float(np.dot(cents[j] - cents[a], ab) / max(np.dot(ab, ab), 1e-9))
                    resid = np.linalg.norm(cents[a] + al * ab - cents[j])
                    if 0.15 < al < 0.85 and resid < 0.45 * np.linalg.norm(ab):
                        for i in np.where(lab == j)[0]:
                            lab[i] = a if ((X[i, :half] - cents[a]) ** 2).sum() < ((X[i, :half] - cents[b]) ** 2).sum() else b
                        changed = True
                        break
                if changed:
                    break
            if changed:
                break
    return lab


def _fisher(X: np.ndarray, lab: np.ndarray) -> float:
    ids = np.unique(lab)
    if len(ids) < 2:
        return 0.0
    cents = [X[lab == j].mean(0) for j in ids]
    within = np.mean([((X[lab == j] - c) ** 2).sum(1).mean() for j, c in zip(ids, cents)])
    between = min(((cents[a] - cents[b]) ** 2).sum() for a in range(len(ids)) for b in range(a + 1, len(ids)))
    return float(between / max(within, 1e-9))


def _silhouette(X: np.ndarray, lab: np.ndarray) -> float:
    if len(set(lab)) < 2:
        return -1.0
    D = np.sqrt(((X[:, None, :] - X[None]) ** 2).sum(-1))
    s = []
    for i in range(len(X)):
        same = lab == lab[i]
        a = D[i, same].sum() / max(same.sum() - 1, 1)
        b = min(D[i, lab == j].mean() for j in set(lab) if j != lab[i])
        s.append((b - a) / max(a, b, 1e-9))
    return float(np.mean(s))


def diarize_local(x: np.ndarray, max_speakers: int = 4, win_s: float = 1.5, hop_s: float = 0.5) -> list[Turn]:
    c, e = mfcc(x)
    if len(c) < 50:
        return []
    voiced = e > np.percentile(e, 35)  # drop pauses/breaths
    W, H = int(win_s * 100), int(hop_s * 100)
    feats, times = [], []
    for s in range(0, len(c) - W + 1, H):
        v = voiced[s:s + W]
        if v.mean() < 0.4:
            continue
        seg = c[s:s + W][v]
        feats.append(np.concatenate([seg[:, 1:].mean(0), seg[:, 1:].std(0)]))  # c0 (loudness) excluded
        times.append(s / 100)
    if len(feats) < 4:
        return [Turn(0, len(x) / SR, 0)]
    X = np.array(feats)
    X = (X - X.mean(0)) / (X.std(0) + 1e-6)
    best_lab, best_s = np.zeros(len(X), int), -1.0
    for k in range(2, min(max_speakers + 1, len(X) // 3) + 1):
        lab, _ = _kmeans(X, k)
        lab = _merge_small(X, lab, max(3, int(len(X) * 0.1)))  # tiny fake "speakers"
        lab = _merge_mixtures(X, lab)                           # windows spanning two voices
        if len(set(lab)) < 2 or len(set(lab)) > max_speakers:
            continue
        sc, fisher = _silhouette(X, lab), _fisher(X, lab)
        if sc >= 0.3 and fisher >= 2.0 and sc > best_s:       # clearly separate voices only
            best_lab, best_s = lab, sc
    # smooth: majority over 5 neighbouring windows
    lab = best_lab.copy()
    for i in range(len(lab)):
        w = best_lab[max(0, i - 2): i + 3]
        lab[i] = np.bincount(w).argmax()
    # relabel in order of first appearance, build turns (window centre ± hop/2)
    order = {}
    for v in lab:
        order.setdefault(int(v), len(order))
    turns: list[Turn] = []
    for t, v in zip(times, lab):
        a, b, spk = t + win_s / 2 - hop_s / 2, t + win_s / 2 + hop_s / 2, order[int(v)]
        if turns and turns[-1].speaker == spk and a - turns[-1].t1 < 0.8:
            turns[-1].t1 = b
        else:
            turns.append(Turn(round(a, 2), round(b, 2), spk))
    if turns:
        turns[0].t0 = min(turns[0].t0, times[0])
    return turns


def diarize_pyannote(src: Path, start: float, dur: float) -> list[Turn] | None:
    """Optional: pyannote.audio (needs `pip install pyannote.audio` + HF_TOKEN with model access)."""
    import os

    token = os.environ.get("HF_TOKEN")
    if not token:
        return None
    try:
        from pyannote.audio import Pipeline  # type: ignore
    except ImportError:
        return None
    import tempfile

    pipe = Pipeline.from_pretrained("pyannote/speaker-diarization-3.1", use_auth_token=token)
    with tempfile.NamedTemporaryFile(suffix=".wav") as f:
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{start:.3f}", "-i", str(src), "-t", f"{dur:.3f}",
                        "-ac", "1", "-ar", str(SR), f.name], check=True)
        res = pipe(f.name)
    names: dict[str, int] = {}
    return [Turn(round(seg.start, 2), round(seg.end, 2), names.setdefault(spk, len(names)))
            for seg, _, spk in res.itertracks(yield_label=True)]


def diarize(src: Path, start: float, dur: float) -> list[Turn]:
    from ..config import get_settings

    for name in get_settings().chain("diarizers"):
        try:
            if name == "pyannote":
                t = diarize_pyannote(src, start, dur)
                if t is not None:
                    return t
            elif name == "local":
                return diarize_local(load_audio(src, start, dur))
        except Exception as e:  # never break a render because of diarization
            log.warning("diarizer %s failed: %s", name, e)
    return []


def speaker_at(turns: list[Turn], t: float) -> int | None:
    for tr in turns:
        if tr.t0 <= t < tr.t1:
            return tr.speaker
    return None
