import os
import subprocess
import tempfile
from pathlib import Path

import pytest

_TMP = Path(tempfile.mkdtemp(prefix="clip-test-"))
SAMPLE = _TMP / "sample.mp4"

# configure the app for offline tests BEFORE it is imported
os.environ.update({
    "DATA_DIR": str(_TMP / "data"),
    "DATABASE_URL": f"sqlite:///{_TMP / 'data' / 'test.db'}",
    "WORKER_INLINE": "false",
    "ENV": "dev",
    "METADATA_PROVIDERS": "mock",
    "CAPTION_PROVIDERS": "mock",
    "VIDEO_SOURCES": "mock",
    "TRANSCRIBERS": "mock",
    "CLIP_PICKERS": "heuristic", "BROLL_PROVIDERS": "mock", "TTS_PROVIDERS": "mock", "DIARIZERS": "local",
    "MOCK_VIDEO_FILE": str(SAMPLE),
    "ADMIN_EMAILS": "admin@test.dev",
    "RESEND_API_KEY": "", "PUBLIC_BASE_URL": "http://testserver",
    "YOUTUBE_API_KEY": "", "GROQ_API_KEY": "", "LLM_API_KEY": "",
})


def pytest_sessionstart(session):
    if not SAMPLE.exists():
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=25",
                        "-f", "lavfi", "-i", "sine=frequency=330:sample_rate=22050", "-t", "70",
                        "-c:v", "libx264", "-preset", "ultrafast", "-crf", "35", "-pix_fmt", "yuv420p",
                        "-c:a", "aac", "-b:a", "48k", "-shortest", str(SAMPLE)], check=True)


@pytest.fixture(scope="session")
def client():
    from fastapi.testclient import TestClient

    from app.main import app

    with TestClient(app) as c:
        yield c


def signup(client, email, name="T", ref=""):
    r = client.post("/api/auth/otp/start", json={"email": email})
    assert r.status_code == 200, r.text
    code = r.json()["dev_code"]
    r = client.post("/api/auth/otp/verify", json={"email": email, "code": code, "name": name, "ref": ref})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['token']}"}
