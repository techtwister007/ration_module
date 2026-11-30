#!/usr/bin/env bash
# Offline demo with mock providers (no API keys, no internet): builds the PWA,
# generates a sample video and serves everything on http://localhost:8000
set -euo pipefail
cd "$(dirname "$0")/.."
[ -d .venv ] || python3 -m venv .venv
. .venv/bin/activate
pip install -q -r backend/requirements-dev.txt
(cd frontend && ([ -d node_modules ] || npm install) && npm run build)
mkdir -p data/demo
[ -f data/demo/sample.mp4 ] || ffmpeg -y -v error -f lavfi -i "testsrc2=size=1280x720:rate=25" \
  -f lavfi -i "sine=frequency=330" -t 90 -c:v libx264 -preset ultrafast -pix_fmt yuv420p -c:a aac -shortest data/demo/sample.mp4
export ENV=dev DATA_DIR="$PWD/data/demo" DATABASE_URL="sqlite:///$PWD/data/demo/app.db" \
  METADATA_PROVIDERS=mock CAPTION_PROVIDERS=mock VIDEO_SOURCES=mock TRANSCRIBERS=mock CLIP_PICKERS=heuristic BROLL_PROVIDERS=mock TTS_PROVIDERS=mock DIARIZERS=local \
  MOCK_VIDEO_FILE="$PWD/data/demo/sample.mp4" ADMIN_EMAILS="${ADMIN_EMAILS:-owner@clipkaro.dev}"
cd backend && exec uvicorn app.main:app --port 8000
