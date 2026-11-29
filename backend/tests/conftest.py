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
    "CLIP_PICKERS": "heuristic",
    "MOCK_VIDEO_FILE": str(SAMPLE),
    "ADMIN_EMAILS": "admin@test.dev",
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


def signup(client, email):
    r = client.post("/api/auth/register", json={"email": email, "password": "secret123", "name": "T"})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['token']}"}
