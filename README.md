# ClipKaro — AI clips from long videos (PWA for creators & agencies)

Paste a YouTube link or upload a video and get vertical clips back. Each clip comes with a viral score, animated captions and a hook. The editor also covers filler removal, covers/thumbnails, brand kits, a content calendar and client approvals.

It's mobile-first, installable as a PWA, works on tablets and desktops, and has light and dark themes.

> Product plans: [`PLAN.md`](PLAN.md) (market, costs) · [`docs/PLAN-v2.md`](docs/PLAN-v2.md) (design, editor, agency, owner console)

![Mobile](docs/screenshots/mobile.jpg)

| Editor (desktop) | Agency board |
|---|---|
| ![](docs/screenshots/editor-desktop.jpg) | ![](docs/screenshots/board.jpg) |
| **Brand kit** | **Owner console** |
| ![](docs/screenshots/brand-kit.jpg) | ![](docs/screenshots/owner-console.jpg) |

Client review portal · calendar · post kit:
![](docs/screenshots/review-calendar.jpg)

Render engine output (cover frame, brand logo, filler cut, keyword colors, CTA end card, progress bar, split-screen):
![](docs/screenshots/render-brand.jpg)

## What's inside

### Creators
- **Create:** paste a link (instant preview card), use the paste button, upload (resumable), or share from the YouTube app on Android (share target).
  - Options: clip length, "find moments about…", genre, language (Hindi/Hinglish + 15), timeframe, caption style, aspect ratio, remove fillers.
- **Finding clips without downloading the video:** YouTube captions are tried first. If there are none, the audio is transcribed with Groq Whisper.
  - An AI model then picks the clips. Each gets a **viral score, reason, hook, title, caption, hashtags and highlight keywords**.
- **Mobile editor:** full-screen preview, a word timeline and a tool dock: **Captions · Cut · Trim · Layout · B-roll · Dub · Hook · Cover · Brand · Post**. Undo/redo and autosave.
  - **Captions:** 12 templates, color, size, position, words per line, edit text, **translate** to 15+ languages or Hinglish.
  - **Cut:** remove **filler words** (um/uh, plus verbal habits like "matlab"/"basically"), **tighten pauses**, or **tap words to cut them**. The preview skips the removed parts live.
  - **Layout:** AI director (speaker cuts, smooth follow, auto split/fit), follow speaker, center, fit with blur, **split screen** for 2 speakers. Aspect 9:16, 1:1, 4:5 or 16:9.
  - **B-roll:** AI stock cutaways (see v4 below).
  - **Hook:** title overlay plus AI hook ideas.
  - **Cover / thumbnail maker:** AI picks the best frames (face + sharpness). Five clickbait-style templates, AI cover text, stickers. Exports a 9:16 cover and a 16:9 YouTube thumbnail, and can be used as the video's first frame.
  - YouTube clips get a cheap 360p preview so the 9:16 preview matches the export.
- **Export:** H.264 at 1080p (720p with a watermark on the trial), loudness normalized, captions burned in (Indian scripts supported).
  - The brand kit adds logo, font, colors, CTA end card, progress bar and intro/outro.
  - Then: **share sheet with platform icons**, download, ZIP of all clips, SRT/VTT.
- **Calendar:** week, month or list view. Schedule on 9 platforms with best-time hints and an AI caption rewrite per platform.
  - At post time a **push notification and email** open a **post kit** (video + caption copied + one-tap share). Also an iCal feed.
- **Repurpose pack:** YouTube chapters, SEO title and description, tags, LinkedIn post, X thread, blog outline and quote lines.
- **Account:**
  - email-OTP or Google login and onboarding
  - referrals and gift codes
  - GST invoices
  - light/dark/system theme, Hindi UI, "reduce effects" for old phones
  - push notifications
  - data export and account deletion
  - NPS feedback

### AI quality (v4): picking, reframing, extras
- **Clip picking v2**, multi-signal:
  - The first AI pass over-generates candidates. Windows around YouTube's **"Most replayed" peaks** (what real viewers rewatch, free via yt-dlp) are added to them.
  - An **AI judge** rates every candidate on a rubric: *hook, makes sense alone, payoff, emotion, shareable*. It also **tightens the start and end** to the hook line and the payoff, and drops lead-in "so/um/and".
  - The final score blends the judge with audience replays, **audio energy** (laughs, raised voices, applause) and pace/hook-word heuristics. **MMR** then keeps the set diverse, so you don't get 5 clips about the same point.
  - **Learning loop:** clips the workspace 👍/approved/posted (or that got views) are passed to the judge as examples of this creator's taste, and 👎/sent-back clips as things to avoid.
  - Every clip shows a **score breakdown** (bars + tags like *Most replayed*, *Strong hook*) on cards, the table drawer and the editor.
- **AI director (reframing v2):**
  - Faces: **YuNet** (OpenCV, ships in `backend/models`), then MediaPipe, then Haar. Faces are **tracked across frames**.
  - **Active speaker** = whose mouth moves while there's sound (head turns are discounted), with hysteresis so the camera doesn't flicker.
  - Per segment it **cuts** to the new speaker, **follows** smoothly with a dead zone and damped motion, switches to **split screen** when two people trade lines quickly (captions move to the seam), and to **fit + blur** when nobody is on screen (slides, screen recordings).
  - Rendering uses ffmpeg `sendcmd`, so there's no keyframe limit.
  - The editor **previews the real plan before export**: framing, split panels zoomed on each face, and an "AI director · 2 people" badge.
  - Layouts: AI director (default), Follow speaker, Split, Fit, Center.
- **AI B-roll:** the AI picks 2–4 moments and English stock queries, and Pexels supplies footage (free key). You can swap clips, search your own words, set length or toggle each one off. Cutaways fade in and out under the captions and are re-timed around cut fillers.
- **Caption styles:** 12 now. New: *Highlight* (coloured marker behind the active word), *Bounce*, *Punch* (one big word), *Typewriter*. The live preview mirrors each animation.
- **Results page:** views per posted clip, typed in or **auto-fetched for YouTube links**. It shows total/average views, **score accuracy** (rank correlation of AI score vs views) and average views by AI tag. This data feeds the learning loop.
- `bench/eval_picks.py` measures picks against real "most replayed" data on your own links (v1 vs v2 with the heatmap hidden vs v2 full).

### v5: speaker detection, dubbing, auto-posting, emoji
- **Speaker detection v2 (audio + video):**
  - **Who speaks when** comes from the audio. A local, free voice-fingerprint clusterer separates 1–4 voices. Optionally the much stronger pyannote is used (`pip install pyannote.audio` + `HF_TOKEN`).
  - Each voice is **linked to the face** whose mouth moves during that voice's turns.
  - A voice with no face is an **off-camera speaker** (an interviewer behind the camera, a caller). The director shows a wide/group shot instead of the wrong person.
  - **Small faces:** scanning now runs at 540p with a smaller minimum face size, so people far from the camera (panels, wide podcast shots) are found.
  - The layout panel reports voices heard, voices matched to faces, and off-camera seconds.
- **AI dubbing:**
  - The clip is split into lines, translated by the LLM, and **each line is voiced and fitted into the original speaker's timing**: up to 1.6× faster when a language runs long, never slower than 0.9×.
  - **Voice-over** keeps the original audio quietly underneath; **Replace** removes it.
  - **Captions switch to the dubbed language** and filler cuts are applied to the dub too.
  - Voices: Sarvam (Indian languages), ElevenLabs (plus **"use my own voice"** cloning), any OpenAI-compatible TTS, or Edge (free, unofficial).
  - The editor previews the dub in sync with the video. Paid plans only.
- **Auto-posting:**
  - Connect accounts under Account → **Connected accounts**: **YouTube Shorts, Instagram Reels, Facebook Pages, TikTok, LinkedIn, X**, all via OAuth. Tokens are encrypted at rest and refreshed automatically.
  - Alternatively paste a **Postiz** key to post through every network Postiz supports.
  - Scheduling shows **AUTO** on connected platforms. At post time the worker exports the clip if needed and publishes it. It then marks the post and clip as posted and saves the link for Results.
  - If publishing fails, the team gets the usual post-kit reminder plus an email. The post kit also has **Publish now**.
  - Agencies: a client's clips only ever go out from that client's own accounts.
- **Animated emoji captions:** the AI (or a keyword list in English/Hindi/Hinglish) places an emoji on emotional or concrete words. Each one pops in and floats above the caption, rendered in full colour (Noto Color Emoji → PNG → ffmpeg). You can toggle them or remove them one by one, and the preview mirrors the export.

### Tablet & desktop (power users and agencies)
- **Responsive shell:** bottom nav on phones, an **icon rail on tablets**, and a full sidebar on desktop. The sidebar collapses, and the editor collapses it automatically to gain space. Pages widen up to 1600px on large screens.
- **⌘K / Ctrl+K command palette:** jump to any project, page, client or workspace, or run actions.
- **Keyboard shortcuts:** `G` then a letter navigates, `N` starts a new project, `?` opens the shortcut help.
- **Dashboard:** stats, review queue, my tasks, next 7 days of posts, client usage bars, team workload, activity and processing status.
- **Project table view:** score, status, assignee and export per row. Shift-click ranges and ⌘A select clips. A **bulk bar** handles export, status, assign, **bulk schedule** (spreads clips N per day at chosen times) and ZIP of the selection. A **preview drawer** shows a clip without leaving the list.
- **Pro editor:**
  - 3 panes on large screens: **transcript** (click to seek, shift-select words, cut, set start/end), preview + **draggable timeline** (handles snap to words, cut regions, playhead), and tools.
  - Shortcuts: Space, ←/→, `[` `]`, Delete, ⌘E, ⌘Z, 1–9.
- **Board:** filter by assignee or *My tasks*, avatars on cards, wide columns. **Calendar:** drag posts between days to reschedule; drag clips from the tray onto a day.

![Desktop](docs/screenshots/desktop-tour.jpg)
![Tablet](docs/screenshots/tablet-tour.jpg)

### Agencies & teams
- **Team workspaces** with roles (owner/admin/editor), email invites and a workspace switcher.
- **Clients:** each has its own brand kit, monthly video limit and calendar, plus a client switcher in the header.
- **Client review portal:** a magic link with no login. White-labeled with your name, logo and color. Clients approve, request changes or comment, and the team is notified.
- **Board (kanban):** Draft → In review → Changes → Approved → Scheduled → Posted. Comments with @mentions, assignees and an activity log.
- **Bulk create** (20 links), a printable **monthly client report**, and the **Agency plan**: shared pool, unlimited clients, 5 seats.

### You (the owner) — `/admin`
- **Overview:** MRR, revenue, API cost and margin, conversion, active users, signups/revenue chart, queue health.
- **Users:** search, grant plans, gift videos, reset trial, suspend, **log in as user**. Everything is audited.
- **Providers:** success rate, latency and cost per provider. **Switch providers and AI models live.** Free-tier kill switch.
- **Growth:** coupons (% off, ₹ off, bonus videos), **live plan and price editor**, NPS feedback.
- **Ops & safety:** jobs (retry/cancel), **DMCA takedown** across all users, announcement banner, broadcast to segments, audit log.
- **Payments:** list and refunds.

## Quick start

### 1. Offline demo (no keys, no internet)
```bash
./scripts/demo.sh        # needs python3, node 20+, ffmpeg  → http://localhost:8000
```
Sign up with any email. In demo/dev mode the 6-digit code shows on screen.

The demo admin is `owner@clipkaro.dev`. Set `ADMIN_EMAILS=you@x.com ./scripts/demo.sh` to use your own.

### 2. With your keys (real videos)
Requirements: Python 3.11+, Node 20+, **ffmpeg** and **[Deno](https://deno.com)** (yt-dlp needs it for YouTube).
```bash
cp .env.example .env     # set ENV=dev, SECRET_KEY, YOUTUBE_API_KEY, GROQ_API_KEY, ADMIN_EMAILS
./scripts/dev.sh         # API :8000 + app http://localhost:5173
```
For production, also set `RESEND_API_KEY` (sign-in codes by email), Razorpay keys and company details for invoices.

### 3. Docker
```bash
cp .env.example .env && docker compose up -d --build     # http://localhost:8000
```
The image has not been built in the environment where this was written (no Docker daemon there), so build it once before relying on it.

> **Upgrading from v1:** the database schema changed (workspaces). Delete `data/app.db` once. From v3 onward, new columns are added automatically at startup.

## ⚠️ Where to run YouTube downloads
YouTube blocks most cloud/datacenter IPs ("confirm you're not a bot").
- **For testing, run on your own computer or home server.**
- **On a VPS, pick one:**
  - set `YTDLP_PROXY` (a residential proxy),
  - add `sieve` to `VIDEO_SOURCES`,
  - or run only the worker at home (`python -m app.worker`) against a shared Postgres.
- **Uploads always work.**

## Testing
```bash
cd backend && python -m pytest -q                       # 36 tests, offline (API, quotas, render, agency, AI tools, scoring, director, diarization, dubbing, auto-posting, emoji)
./scripts/demo.sh &                                     # then, with Playwright available:
node e2e/journeys.cjs /tmp/shots data/demo/sample.mp4        # 15 journeys: creator (phone), agency (desktop), client portal, owner
node e2e/journeys-large.cjs /tmp/shots data/demo/sample.mp4  # 12 journeys: agency power user at 1440/1920, creator on iPad portrait + landscape
node e2e/journeys-v4.cjs /tmp/shots http://localhost:8000   # score breakdown, AI director, b-roll, captions, results (use a demo video with people in it)
node e2e/journeys-v5.cjs /tmp/shots http://localhost:8000   # animated emoji, AI dubbing, connected accounts, auto-posting
python bench/benchmark.py --links my_links.txt --sources ytdlp --captions ytdlp --transcribe groq   # compare providers on real links
python bench/eval_picks.py --links my_links.txt --n 5                                            # clip-picking quality vs YouTube "most replayed"
```

## Swapping providers
These are env vars, or can be changed **live** in Admin → Providers:

| Setting | Options (tried left → right) |
|---|---|
| `METADATA_PROVIDERS` | `youtube_api`, `ytdlp` |
| `CAPTION_PROVIDERS` | `ytdlp` |
| `VIDEO_SOURCES` | `ytdlp`, `sieve` |
| `TRANSCRIBERS` | `groq`, `sarvam` (Indian languages, paid users) |
| `CLIP_PICKERS` | `llm` (any OpenAI-compatible endpoint), `heuristic` |
| `FACE_DETECTORS` | `yunet`, `mediapipe` (optional package), `haar` |
| `BROLL_PROVIDERS` | `pexels` (`PEXELS_API_KEY`, free), `mock` |
| `TTS_PROVIDERS` | `sarvam`, `elevenlabs`, `openai`, `edge`, `mock` |
| `DIARIZERS` | `pyannote` (optional), `local` |
| `LLM_MODEL`, `GROQ_STT_MODEL` | comma lists with automatic fallback when a model is retired |

## Architecture
```
PWA  (frontend/: Vite + React + Tailwind v4, Phosphor icons, custom service worker: offline + web push)
 │  SSE live updates · REST
FastAPI (backend/app)
 ├─ routers: auth (OTP/Google) · team (workspaces, clients, brand kits) · projects · clips (editor tools)
 │           calendar (+ public review portal, iCal) · billing (Razorpay, coupons, GST invoices) · admin
 ├─ worker.py   DB job queue: analyze · export · preview · repurpose  + reminders + retention janitor
 ├─ pipeline.py analyze (no download) → export (section download → cuts → reframe → captions → brand → mp4)
 ├─ engine/     media · captions (ASS) · edit (fillers/silences/cuts) · reframe (AI director) · render (segments, b-roll, logo, CTA, intro/outro)
 ├─ scoring.py  clip picking v2: signals (replays, energy, text) · AI judge · refine · MMR · learning loop
 └─ providers/  youtube (Data API, yt-dlp, Sieve, heatmap) · ai (Groq, Sarvam, LLM, heuristic, creative helpers) · broll (Pexels)
Storage: local disk (data/) · SQLite (or Postgres via DATABASE_URL)
```

## Known limitations
- **Not tested against live services:** Groq, YouTube API, Resend, Razorpay, Google sign-in, Sarvam, Sieve and web push delivery were only tested against mocked responses. Validate each with real keys (the benchmark and the Admin → Providers page help).
- **AI director:** voices are separated from the audio and matched to faces. The local voice clusterer was only checked on synthetic voices (95–100% on 1–3 speakers); real podcasts with similar voices, crosstalk or music will be harder. Install pyannote for production-grade separation. *Follow speaker*, *Split* and *Center* remain manual overrides.
- **Clip picking:** the gains are by design (judge, real viewer replays, learning loop) and haven't been measured on real videos yet. Run `bench/eval_picks.py` on 20–30 of your links to get numbers before making claims. The "most replayed" heatmap only exists on videos with enough views.
- **Auto-posting:** the adapters follow each platform's documented API but were tested only against mocks (no platform reachable from the build sandbox). Each platform needs your developer app. YouTube and TikTok keep posts private until your app passes their review/audit, and Instagram needs a Business/Creator account linked to a Page plus Meta app review for other users. LinkedIn (own profile) and X work without review.
- **Dubbing:** no lip-sync (mouths don't match the new language), and background music isn't separated from the voice, so Voice-over keeps it at low volume and Replace drops it.
- **Not built yet:** lip-sync, vocal/music separation, AI-generated (non-stock) B-roll.
- **Infrastructure:** no DB migrations yet (Alembic recommended before production). Local disk storage; an S3/R2 adapter fits behind `storage.py`.
- **Background music library:** not included, pending a properly licensed catalogue.
