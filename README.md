# ClipKaro — AI clips from long videos (PWA)

Paste a YouTube link or upload a video, and you get vertical clips with a viral score, animated captions and a hook title. It's mobile-first, installable as a PWA, and also works on tablets and desktops.

> The product plan, competitor research and cost model are in [`PLAN.md`](PLAN.md).

| Create (mobile) | Clips (mobile) | Editor (desktop) |
|---|---|---|
| ![](docs/screenshots/mobile-create.jpg) | ![](docs/screenshots/mobile-clips.jpg) | ![](docs/screenshots/desktop-editor.jpg) |

Caption styles rendered by the export engine (the last one shows Hindi):
![](docs/screenshots/caption-styles.jpg)

## Features

**Create**
- Paste a YouTube link: a preview card shows the title, duration and channel.
- Or upload from your phone or computer. Uploads are resumable and survive bad networks.
- On Android, share a link from the YouTube app straight into ClipKaro (PWA share target).
- Options:
  - clip length (Auto, <30 s, 30–60 s, 60–90 s, 90 s–3 min)
  - "find moments about…" prompt
  - genre
  - spoken language: Hindi/Hinglish, 10 Indian languages and more
  - processing timeframe
  - caption style
  - aspect ratio

**Find clips without downloading the video**
1. YouTube captions are used first (free).
2. If a video has no captions, its audio is transcribed with Groq Whisper.
3. An AI model (an OpenAI-compatible LLM, Groq by default) picks the moments. Each clip gets a **viral score, a reason, a hook, a title, a post caption and hashtags**.
4. A free offline picker takes over if the AI model fails.

**Download only what you export**
- Only the exported clip's section is downloaded (`yt-dlp --download-sections`), with ±5 s padding.
- Sections are cached, so re-exporting after an edit costs nothing.

**Editor**
- Live caption preview (WYSIWYG for uploads).
- 8 caption templates.
- Edit caption text.
- Trim with snapping to word boundaries.
- Framing: auto face-tracking, center, or fit with a blurred background.
- Aspect ratios: 9:16, 1:1, 4:5, 16:9.
- Hook title for the first 3 seconds.
- Post caption.

**Export**
- 1080×1920 H.264 (720p on the free trial, with a watermark).
- Loudness normalized to -14 LUFS.
- Captions burned in with libass, including Indian scripts.
- Then **Share** (native share sheet → Instagram, YouTube, WhatsApp), **Download**, or copy caption + hashtags.

**SaaS**
- Plans and quotas: free trial = 2 videos lifetime, paid = a fixed monthly quota.
- The video credit is refunded if processing fails.
- Global spend cap for the free tier.
- Signup rate limit.
- Razorpay checkout (UPI and cards) or manual plan grants by an admin.
- Admin dashboard: success rate, latency and cost per provider, recent errors, plan grants.

**Ops**
- Background job worker with crash recovery.
- Retention janitor that deletes old files.
- Offline test suite.
- Provider benchmark tool.
- Docker image and CI workflow.

## Quick start

### 1. Offline demo (no keys, no internet)
```bash
./scripts/demo.sh             # needs python3, node 20+, ffmpeg
# open http://localhost:8000 and sign up with any email
```
Mock providers turn a generated test video into clips, so you can click through the whole app.

### 2. With your keys (real videos)
Requirements: Python 3.11+, Node 20+, **ffmpeg**, and **[Deno](https://deno.com)** (yt-dlp needs it for YouTube).

```bash
cp .env.example .env          # then fill in the values below
#   ENV=dev  SECRET_KEY=<random>  YOUTUBE_API_KEY=...  GROQ_API_KEY=...  ADMIN_EMAILS=you@x.com
./scripts/dev.sh              # API on :8000, app on http://localhost:5173
```

Production-style, single process:
```bash
cd frontend && npm install && npm run build && cd ..
cd backend && pip install -r requirements.txt && set -a && . ../.env && set +a
uvicorn app.main:app --host 0.0.0.0 --port 8000
```

### 3. Docker
```bash
cp .env.example .env && docker compose up -d --build   # http://localhost:8000
```
I couldn't build the image in the environment this was written in (no Docker daemon there). It follows a standard pattern, but run it once before you rely on it.

## ⚠️ YouTube downloads: where to run the server

YouTube blocks most **cloud/datacenter IPs** with its "Sign in to confirm you're not a bot" check. Every clipping tool hits this.

- **For testing, run the app on your own computer or a home server.** A home internet IP usually works with plain yt-dlp.
- **Analysis often works even when downloads don't.** Metadata comes from the YouTube Data API key, and captions are small requests.
- **When you deploy to a VPS, use one of these:**
  - set `YTDLP_PROXY` (a residential proxy, pay per GB),
  - add `sieve` to `VIDEO_SOURCES` with `SIEVE_API_KEY`,
  - or run only the worker at home (`python -m app.worker`) against a shared Postgres database.
- **Uploads always work**, and the app offers "Upload the file instead" when a link fails.

## Testing with real videos (before paying for any API)

1. Put 20–50 links in a text file. Mix Hindi and English, short and long, with and without captions.
2. Run the benchmark:
   ```bash
   python bench/benchmark.py --links my_links.txt --sources ytdlp --captions ytdlp --transcribe groq --section 30
   ```
   It prints success rate, median time, MB and estimated cost for each provider, and saves a CSV.
3. In the app, open **Admin** for live per-provider success, latency and cost on real usage.
4. To try a paid provider later, add its key to `.env` and add its name to the chain, e.g. `VIDEO_SOURCES=ytdlp,sieve`. Re-run the benchmark and compare.

## Swapping providers (config only)

| Env var | Options (tried left → right) |
|---|---|
| `METADATA_PROVIDERS` | `youtube_api`, `ytdlp` |
| `CAPTION_PROVIDERS` | `ytdlp` |
| `VIDEO_SOURCES` | `ytdlp`, `sieve` |
| `TRANSCRIBERS` | `groq`, `sarvam` (Indian languages; skipped for trial users) |
| `CLIP_PICKERS` | `llm` (any OpenAI-compatible: Groq, OpenAI, Gemini, OpenRouter via `LLM_BASE_URL`), `heuristic` |
| `LLM_MODEL` / `GROQ_STT_MODEL` | comma lists; if a model is retired, the next one is tried |

To add a vendor:
1. Write a class implementing the protocol in `backend/app/providers/base.py`.
2. Register it in `providers/registry.py`.
3. Add its name to the env var.

Every call is logged to `provider_calls` with success, latency and estimated cost.

## Architecture

```
PWA (Vite + React + Tailwind, frontend/)  ──/api──►  FastAPI (backend/app)
                                                    ├── routers: auth, projects, clips, billing, files
                                                    ├── worker.py   DB job queue (analyze, export) + janitor
                                                    ├── pipeline.py ANALYZE: metadata → transcript → AI picks
                                                    │               EXPORT:  section → reframe → captions → mp4
                                                    ├── providers/  youtube.py (API, yt-dlp, Sieve) · ai.py (Groq, Sarvam, LLM, heuristic)
                                                    └── engine/     media.py · captions.py (ASS templates) · reframe.py · render.py
Storage: local disk (data/), SQLite by default, Postgres via DATABASE_URL
```

## Tests

```bash
cd backend && python -m pytest -q          # 18 tests, no network: API flow, quotas, render, adapters (mocked HTTP)
./scripts/demo.sh & node e2e/smoke.cjs /tmp/shots data/demo/sample.mp4   # browser smoke test (needs Playwright)
```

## Known limitations and next steps

- **Untested against live services from here:**
  - Groq, YouTube Data API, Sarvam, Sieve, Razorpay and Google sign-in were only tested against mocked responses. The build sandbox had no internet access to them.
  - The Sieve and Sarvam adapters follow their public docs but are **disabled by default**.
  - Verify each with the benchmark before enabling it.
- **Face tracking:** uses OpenCV Haar cascades, which are fast and free but basic. A MediaPipe/YuNet adapter would improve it.
- **Not built yet:** filler-word removal, direct posting to social platforms (use Share), team workspaces, brand kits.
- **Scaling:** SQLite and local disk are fine to start. Move to Postgres + R2/S3 and run the worker separately when you scale.
