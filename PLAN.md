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

## 6. Cost estimate: 100 heavy users per month

**Assumptions:**
- 40 videos per user per month, so **4,000 videos**, averaging 60 minutes each.
- 10 clips exported per video (**40,000 clips**), each about 70 s including padding.
- 20% of videos have no captions.

| Item | Calculation | Per month |
|---|---|---|
| Sieve metadata + captions | 4,000 × $0.002 | ~$8 |
| No captions: Sieve audio only + Groq | 800 × ~$0.05 | ~$40 |
| LLM picks clips (Gemini Flash / Flash-Lite) | ~15k in + 2k out tokens × 4,000 | ~$20–60 |
| Sieve section downloads (1080p) | 40,000 × ~30 MB = 1.2 TB × $0.10/GB | ~$120 |
| Exact caption timing (clip audio only) | ~800 h of audio. Groq at $0.04/h; Sarvam ~$0.35/h for Indic | ~$35–150 |
| Render servers (reframe + FFmpeg) | ~500 CPU-hours → 2–3 VPS | ~$60–100 |
| Cloudflare R2 (7-day auto-delete) | ~300 GB stored at any time | ~$10 |
| Supabase Pro | — | $25 |
| Cloudflare Pages, Sentry, PostHog | free tiers | $0 |
| **Total** | | **≈ $320–510 / month** |

- That's **about $3–5 per heavy user** per month, or **about $0.08–0.13 per video**.
- Razorpay takes about 2% of revenue on top.
- Quotas (section 4) put a hard ceiling on this; real users rarely use their full quota.
- Gemini Flash prices are introductory and change on 1 Jan 2027, so recheck before pricing plans.

---

## 7. Provider-agnostic design (swap any API by config)

Every external service sits behind an interface. The engine only calls interfaces, never a vendor SDK directly.

```python
class VideoSource(Protocol):      # Sieve, Apify, MuAPI, yt-dlp, Upload
    def metadata(url) -> Meta
    def captions(url, lang) -> Transcript | None
    def audio(url) -> Path
    def section(url, start, end, height=1080) -> Path

class Transcriber(Protocol):      # Groq, Sarvam, Deepgram, local whisper
    def transcribe(audio: Path, lang) -> WordTimings

class ClipPicker(Protocol):       # Gemini, Claude, OpenAI, Groq-LLM
    def pick(transcript, meta, n) -> list[ClipSuggestion]

class Storage(Protocol):          # R2, S3, Supabase Storage
class Payments(Protocol):         # Razorpay, Stripe
```

- **Provider chains are set in config** (env var or a DB table), not in code. Example: `VIDEO_SOURCE=sieve,apify,upload`, `TRANSCRIBER=sarvam:indic,groq:default`. On failure, the next provider in the chain is tried automatically.
- **Every call is logged** to `provider_calls`: provider, operation, success, latency, bytes, and cost. That gives a live dashboard of reliability and cost per provider.
- **Percentage routing:** `VIDEO_SOURCE_SPLIT=sieve:80,apify:20`. This A/B-tests a new provider on real traffic without risk.
- **Contract tests:** one shared test suite runs against every adapter. A new provider is ready when it passes.
- **Benchmark harness:** `bench/run.py --links links.csv --providers sieve,apify,muapi` runs the same 50 links through each provider and prints success rate, time, cost and output resolution. This is how provider testing gets done at the end, once everything is built.
- **Mock adapters** with recorded fixtures, so the whole app can be built and tested before any API key exists.

---

## 8. Browser extension, fully automatic, at $0?

| Part | In an extension? | Notes |
|---|---|---|
| Get transcript and timestamps from the open YouTube tab | ✅ Easy, free | But it only saves ~$0.002 per video |
| Pick clips with AI | ⚠️ | Chrome's built-in Gemini Nano is free, but too weak and too small for good clip picking. A real LLM costs money |
| Download sections from the user's own browser | ❌ Fragile | YouTube's web player now streams in changing chunks (SABR), so getting HD sections is hard and breaks often |
| Render on the user's computer (WebCodecs + MediaPipe) | ✅ Desktop only | Saves server render cost |
| Distribution | ❌ | Chrome Web Store policy bans helping download copyrighted media, and has rejected YouTube-related extensions even for transcript copying. Chrome on Android has no extensions, so it doesn't fit a mobile-first plan |

**Verdict:** not viable as the product. A free, fully automatic extension isn't realistic: it would be rejected from the store, wouldn't work on mobile, would break often, and would still pay for the LLM. Revisit later as an optional desktop helper only.

---

## 9. Launch scenario: 1,000 free users (2 videos each, 30 min max, 3 clips at 720p)

**Cost per free video:**

| Item | Cost |
|---|---|
| Captions + metadata | $0.002 |
| No-caption share (20% × audio + Groq) | ~$0.005 |
| LLM clip picking | ~$0.005 |
| 3 sections at 720p (~36 MB) | ~$0.004 |
| Caption timing on clip audio | ~$0.002–0.02 |
| **Total** | **≈ $0.02–0.04** |

So **≈ $0.04–0.08 per free user** if they use both videos.

| Monthly | Worst case (all 2,000 videos used) | Realistic (~1,300 videos) |
|---|---|---|
| Variable | ~$80 | ~$45 |
| Fixed (1 VPS, Supabase Pro, domain, R2) | ~$40 | ~$40 |
| **Total** | **~$120 (₹10k)** | **~$85 (₹7k)** |

**Break-even** with a ₹499 (~$6) starter plan costing ~$1–1.5 to serve: **about 20–25 paid users, i.e. 2–2.5% conversion.**

## 10. "Lean trial": target ₹1–2 per trial user

| Lever | Change for trial users | Saves |
|---|---|---|
| Scope | 1 video (2nd unlocked by phone verification or a referral), ≤30 min, **only videos that have captions**, preview all clips, **export 2 clips at 720p** | ~60% |
| Caption timing | Use word timings from YouTube auto-captions (json3); **no Groq or Sarvam** | ₹0.2–1.7 |
| LLM | Gemini **free tier** for trial jobs, or Flash-Lite / a Groq-hosted small model with a compact transcript (~8k tokens) | ~₹0.4 |
| No-caption videos | Gemini free tier reads the YouTube URL directly (8 h/day free), or ask for an upload | ₹0.4 |
| Cache | Same URL from several users → reuse transcript, clip picks and sections | varies |
| Fixed costs | Supabase free tier, **Oracle Cloud Always Free ARM VM** (or Hetzner ~€4), R2 free 10 GB with 1-day expiry for trial renders | ~$40 → ~₹100–400/mo |

**Result per trial user:**
- Variable: ~$0.005–0.007 (≈ ₹0.4–0.6). Sieve captions and metadata (₹0.17) plus 2 sections at 720p (₹0.2) plus a near-zero LLM.
- Fixed share: ≈ ₹0.1–0.4.
- **≈ ₹0.5–1 per trial user**, or ≈ ₹1–1.5 if both videos are used.

**Risks:**
- Gemini free-tier data may be used by Google, and it has rate limits.
- Oracle Always Free capacity and accounts can be unreliable.
- Auto-captions are less accurate, especially for Hindi. Upgrading to paid gives exact captions.
- Global free-budget kill switch stays on.

## Sources
- Sieve youtube-downloader: https://sievedata.com/functions/sieve/youtube-downloader
- Gemini video understanding (YouTube URLs): https://ai.google.dev/gemini-api/docs/video-understanding
- Apify YouTube clipper: https://apify.com/lurkapi/youtube-video-clipper
- Gemini pricing: https://ai.google.dev/gemini-api/docs/pricing
- Chrome Web Store policies: https://developer.chrome.com/docs/webstore/program-policies/policies , rejection example: https://groups.google.com/a/chromium.org/g/chromium-extensions/c/K17UE-7Bjgs
- SABR / yt-dlp: https://github.com/yt-dlp/yt-dlp/releases , https://forum.videohelp.com/threads/419212-YouTube-SABR-Protection
