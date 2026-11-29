# AI Clipping SaaS — Final Start Plan (v0.4)

> Mobile-first **PWA**. Paste a YouTube link, or upload a video, and get ready-to-post vertical clips.
> The rule: **find the moments first, then download only those sections.** Earlier versions of this plan are in git history.

---

## 1. Flow

```
Paste YouTube link
 ├─ 1. Sieve: metadata ($0.001) + captions ($0.001/lang)        ← no video downloaded
 │     └─ no captions? → Gemini API reads the YouTube URL directly (free 8 h/day)
 ├─ 2. Gemini Flash picks 5–10 clips (timestamps, score, hook, title, hashtags)
 ├─ 3. Preview = YouTube embed with start/end                     ← still no download
 └─ 4. On EXPORT only → Sieve start_time/end_time (±5 s pad)     ← ~$0.0025 per 60 s 1080p clip
        → Groq / Sarvam re-transcribe the clip audio (exact word timings)
        → engine: reframe 9:16 + burned captions (FFmpeg) → R2 → Share / Download

Fallback ("Upload instead" button, shown automatically when a link fails):
 Upload file (resumable) → R2 → Groq/Sarvam transcript → same steps 2–4 on the local file
```

Download fallback order, all behind one `downloader` interface:
1. **Sieve**
2. **Apify "YouTube Video Clipper"** (also supports time ranges)
3. Ask the user to upload the file

---

## 2. Repos to use (fork, don't rebuild)

| Repo | Use for | License |
|---|---|---|
| **[mutonby/openshorts](https://github.com/mutonby/openshorts)** | **Processing engine**: Python/FastAPI, face-tracked 9:16 crop (MediaPipe/YOLO), FFmpeg render, captions, hooks. Already uses Gemini. Swap its yt-dlp ingest for our `downloader` | MIT core. **Do not use the `cloud/` folder** (commercial license) |
| [NaufalRizqullah/opensource-clipping](https://github.com/NaufalRizqullah/opensource-clipping) | Borrow its caption presets (karaoke, Hormozi style), split-screen podcast layout and music ducking | MIT |
| [SamurAIGPT/ai-clipping-generator](https://github.com/SamurAIGPT/ai-clipping-generator) | Reference only: its credits/billing logic | MIT |

---

## 3. Stack

| Layer | Choice |
|---|---|
| PWA frontend | Vite + React + TypeScript + Tailwind + shadcn/ui + **vite-plugin-pwa**, hosted on **Cloudflare Pages** (free) |
| Auth, DB, realtime, job queue | **Supabase** (Google login, Postgres, Realtime progress, Queues) |
| Video files | **Cloudflare R2** (no egress fees) + **Uppy** for resumable uploads; files auto-delete after 7 days |
| Engine | openshorts fork in Docker on **one VPS** (~$8–15/mo), pulling jobs from the Supabase queue |
| YouTube data and sections | **Sieve** youtube-downloader → fallback **Apify** clipper |
| Clip finding / LLM | **Gemini Flash** (also reads YouTube URLs when there are no captions) |
| Caption timing | **Groq Whisper** (non-Indic languages) + **Sarvam** (Indic languages, Hinglish) — on clip audio only |
| Payments | **Razorpay** subscriptions (UPI and cards) |
| Posting | Web Share API (share to Instagram, YouTube, WhatsApp), download, copy caption |
| Monitoring | Sentry + PostHog |

---

## 4. Quotas (so we never lose money)

| Plan | Videos | Max source length | Exports | Output |
|---|---|---|---|---|
| **Free trial** | **2 videos, lifetime** | 30 min | 3 clips per video | 720p, watermark |
| Paid tiers (prices TBD) | **Fixed number of videos per month** (e.g. 15 / 40) | 60 min / 2 h | Fixed exports per video | 1080p, no watermark |

**Enforcement:**
- **One `usage` row per job.** It's checked and charged in a DB transaction **before** any paid API is called.
- **Free-trial abuse:** Google login only, one trial per account, plus a light device/IP check.
- **Hard spend caps:**
  - per user per day,
  - a **global daily spend kill switch** (env var), so the free tier pauses if costs spike,
  - billing alerts set in Sieve, Gemini and Groq.
- **Estimated cost per video:** about $0.02–0.05 (captions + LLM + 5 sections + speech-to-text). Price tiers so that cost stays under 10% of revenue.

---

## 5. Build order

| Step | Work |
|---|---|
| **0** | Test spike: 30–50 links through Sieve captions → Gemini picks → Sieve sections. Measure success rate, time and quality. |
| 1 | Fork openshorts, add the `downloader` interface (Sieve → Apify → upload), Supabase queue worker. |
| 2 | PWA: login, paste link / upload, live progress, clip feed with YouTube-embed previews. |
| 3 | Export: sections → reframe + captions → R2 → share/download. Indic captions via Sarvam. |
| 4 | Quotas, Razorpay, spend caps, landing page, test on cheap phones → launch. |

## Sources
- Sieve youtube-downloader: https://sievedata.com/functions/sieve/youtube-downloader
- Gemini video understanding (YouTube URLs): https://ai.google.dev/gemini-api/docs/video-understanding
- Apify YouTube clipper: https://apify.com/lurkapi/youtube-video-clipper
