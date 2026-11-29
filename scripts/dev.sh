#!/usr/bin/env bash
# Local development: API on :8000 (with job worker) + Vite on :5173.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .env ] || { cp .env.example .env; sed -i.bak 's/^ENV=prod/ENV=dev/' .env && rm -f .env.bak; echo "Created .env — add your keys."; }
[ -d .venv ] || python3 -m venv .venv
. .venv/bin/activate
pip install -q -r backend/requirements-dev.txt
(cd frontend && [ -d node_modules ] || npm install)
set -a; . ./.env; set +a
(cd backend && uvicorn app.main:app --reload --port 8000) &
API=$!
trap 'kill $API 2>/dev/null' EXIT
cd frontend && npm run dev
