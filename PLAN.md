# AI Clipping SaaS — Product & Technical Plan (v0.2)

> Working name: **TBD**. Long video in → ready-to-post short clips out.
> Goal: launch fast, run at ~zero cost, charge about half what competitors charge.

---

## 1. Competitor snapshot (Nov 2026; verify on each pricing page before setting prices)

| Tool | Entry paid price | Metering | Known pain points |
|---|---|---|---|
| OpusClip | Starter $15/mo (150 credits); Pro $29/mo or $14.50/mo yearly (300 credits) | 1 credit = 1 source minute | Free tier watermarked, exports expire after 3 days; credits used even on weak clips; YouTube link imports fail since YouTube's download policy changes |
| Submagic | ~$19/mo or $12/mo yearly | Per video | Per-seat pricing, strict quotas |
| Vizard | ~$10–30/mo (sources disagree) | Hours of upload | Slower processing |
| Klap | $29/mo or $14.50/mo yearly | Per clip | Expensive entry |
| Reap | ~$10/mo yearly | Hours | Smaller feature set |

**Features they all offer (the baseline we must match):**
AI clip finding with a virality score, animated captions, auto-reframe to 9:16, hook titles, brand templates, filler-word removal, multiple languages, scheduling or auto-posting, auto-import from a YouTube channel, and team workspaces.

**Where we win:**
1. **Half the price or less.** Our cost per hour of video is a few cents (section 4).
2. **Mobile-first PWA.** Competitors are desktop-first web apps.
3. **On-device processing.** The video never uploads, so there's no upload wait, no storage cost, and better privacy.
4. **Hindi, Hinglish and Indian languages** done properly, in Roman or Devanagari script.
5. **No expiry and no "credit for bad clips":** credits are charged when you **export**, not when you import.

---

## 2. How competitors handle YouTube links

- They run **yt-dlp (or similar) on servers**. YouTube's "Sign in to confirm you're not a bot" check blocks datacenter IPs.
- Workarounds used across the industry:
  - **residential proxy networks** (paid per GB),
  - **logged-in cookies** (which risk getting the Google account banned),
  - **client spoofing** and PO tokens.
- These are a constant cat-and-mouse game. OpusClip's help center has an article about rising YouTube-link failures, and it tells users to use other upload methods.
- Downloading at scale with proxies and spoofing likely breaks YouTube's ToS. Copyright (DMCA) risk sits with the platform.

**Our decision:**
- **Launch:** upload from the device only (gallery, files, Google Drive picker). This is free and has no legal grey area.
- **Later (paid tier only):** server-side link import through a residential proxy, with a "I own the rights" checkbox and a registered DMCA agent.
  - **Cost trick:** download **audio only** first (~30–60 MB/hr) to find the clips. Then download **only the chosen video segments** (`yt-dlp --download-sections`). This cuts proxy bandwidth by about 80%.

---

## 3. Launch without API approvals

| Need | Approval-free solution |
|---|---|
| Posting to Instagram, TikTok, Shorts, WhatsApp | **Web Share API**: one tap sends the MP4 to the native app's share sheet (Android and iOS) |
| Captions and hashtags | AI writes them per platform; one tap copies them |
| Scheduling | **"Post reminders" calendar.** A push notification at the chosen time opens the clip, and one tap shares it |
| Direct auto-posting | **Later.** YouTube uploads from unaudited API apps stay private; TikTok, Meta and X need reviews or paid access. Start those reviews after launch, or add a self-hosted Postiz instance (unmodified, because of AGPL) |
| Desktop | Download the MP4 plus a copy button |

---

## 4. Architecture: "Edge-heavy, server-light" (near-$0 cost)

```
DEVICE (browser / PWA)                          CLOUD (tiny)
──────────────────────                          ────────────
1. Pick video (stays local, OPFS)
2. Extract audio track (Mediabunny) ──audio──▶ 3. Transcribe: Groq Whisper v3 turbo (~$0.04/hr)
                                               4. Find + score clips: LLM over transcript text
5. Show clip feed ◀──────── JSON (words, clips, titles, hashtags) ─────┘
6. Preview = <video> + caption overlay (live)
7. Face-track reframe: MediaPipe (in browser)
8. Render MP4: WebCodecs via Mediabunny (hardware-accelerated)
9. Share / download
```

**Cost per hour of source video:**
- Transcription: about $0.04.
- LLM: about 15k input tokens, so a few cents at most.
- Storage and bandwidth: $0, because the video never leaves the device.

**Limits to design around:**
- **Rendering on old phones.** Clips are 30–90 seconds and hardware encoding is fast, but test low-end Android and iOS Safari early. Fallback: a paid "cloud render" option later.
- **The tab must stay open while rendering.** Rendering is per clip and takes seconds, and the PWA shows a progress bar. Transcription and AI run in the cloud, so the user can leave the app and get a push notification when clips are ready.
- **The video lives on one device.** Clip metadata syncs across devices; the source video doesn't. Optional cloud storage (Cloudflare R2) can come later as a paid add-on.

---

## 5. Stack: simple, proven, free tiers (nothing custom-built)

| Layer | Choice | Free tier / cost |
|---|---|---|
| App | **Vite + React + TypeScript** | — |
| UI | **Tailwind + shadcn/ui** | — |
| PWA | **vite-plugin-pwa** (Workbox): install, offline shell, Web Push, Share Target | — |
| Routing and data | TanStack Router + TanStack Query | — |
| Media in browser | **Mediabunny** (demux, decode, encode with WebCodecs); **MediaPipe Tasks Vision** (face detection) | — |
| Hosting | **Cloudflare Pages + Workers** (commercial use allowed on the free plan, unlike Vercel Hobby) | Free |
| Auth + database | **Supabase** (Google/email login, Postgres, Row Level Security) | Free tier |
| Transcription | **Groq** whisper-large-v3-turbo | ~$0.04/hr |
| Clip AI | One LLM call over the transcript. Options: Groq-hosted open model (cheapest), Gemini Flash, or Claude Haiku 5.5 / Sonnet 5.5 (best quality). Keep it behind one interface so the provider can be swapped | Cents |
| Payments | **Razorpay** (UPI, INR and international cards). Add a merchant of record (Lemon Squeezy, Paddle or Dodo) later for global tax | % per transaction only |
| Analytics and errors | PostHog + Sentry | Free tiers |
| Email | Resend | Free tier |

**Total fixed monthly cost at launch: about $0, plus a domain.**

---

## 6. Feature list

### MVP (launch)
1. Onboarding: Google login, choose language and platforms, a sample project to try.
2. Import: device upload, plus **Share Target** (on Android, share a video from the Gallery into the app).
3. AI processing: transcript, then 5–15 clips. Each clip gets:
   - a **virality score**,
   - a "why it works" note,
   - a hook title,
   - captions and hashtags for each platform.
4. **Clip feed**: swipe through clips Reels-style, keep or discard.
5. **Quick editor**:
   - trim,
   - edit caption words,
   - 8 animated caption styles,
   - emoji highlight,
   - auto-reframe (face tracking, center or split),
   - aspect ratio 9:16, 1:1 or 16:9,
   - hook text overlay,
   - remove filler words and silences.
6. Languages: English, Hindi, Hinglish (Roman or Devanagari), and other Whisper languages.
7. Export and share: 1080p MP4, Web Share and Download. Free tier has a watermark.
8. Post reminders calendar with push notifications.
9. Billing: free tier plus paid plans. Credits are charged on **export**.

### V1
- Brand kit (logo, watermark, fonts, colors, saved caption presets).
- Desktop transcript editor: delete words to cut video.
- Batch export, and export to Premiere/DaVinci (XML).
- Paid YouTube link import (section 2).
- Self-hosted Postiz or direct posting once platform reviews pass.

### V2
- Autopilot: watch a channel, auto-clip new uploads, and send clips to an approval inbox.
- Cloud storage and cloud render.
- Teams and agencies (workspaces, client approval links).
- Analytics feedback loop, B-roll, and AI dubbing.

---

## 7. UX structure

- **Mobile:** bottom nav with *Home · Projects · ➕ Create · Reminders · Profile*. Editing uses bottom sheets, works one-handed, and has large touch targets.
- **Tablet:** two panes (clip list, then preview and editor).
- **Desktop:** sidebar, three panes (clips, preview, transcript and properties).
- **Core flow:** Create → pick video → *"Finding your best moments…"* (with live stages) → clip feed → edit → share. The target is **3 taps** to the first clip.
- **Install prompt** appears after the first successful clip, not on first visit. On iOS, web push needs the PWA installed.

---

## 8. Pricing direction (to finalize later)

Competitors charge **$15–29/mo for 150–300 source minutes**. Our variable cost is a few cents per hour, so we can offer:
- **Free:** 30–60 minutes per month, watermark, no expiry.
- **Creator:** about **₹299 / $5–7 per month** for 300+ minutes, no watermark.
- **Pro:** about **₹699 / $12 per month** with more minutes, brand kit and link import.

---

## 9. Build order (about 4–5 weeks to launch)

1. **Week 1:** project setup, PWA shell, Supabase auth, upload, and audio extraction, then transcription (Groq).
2. **Week 2:** LLM clip finding and scoring, the clip feed UI.
3. **Week 3:** preview with caption overlay, reframe (MediaPipe), WebCodecs render, share.
4. **Week 4:** caption styles, editor polish, reminders calendar and push, Razorpay.
5. **Week 5:** test on low-end Android and iOS, landing page, launch.

**First task (de-risk):** a 1-day spike to render a captioned 9:16 clip with WebCodecs on a mid-range Android phone and an iPhone. If it is too slow, fall back to Modal serverless FFmpeg for the render step only (cost is per second, and $0 when idle).

---

## Sources
- OpusClip pricing: https://www.castmagic.io/blog/opus-clip-pricing , https://quso.ai/blog/opus-clip-pricing
- Competitor comparisons: https://aitoolsbakery.com/?p=18889 , https://reap.video/blog/best-opusclip-alternatives-2026
- YouTube bot-check and proxies: https://dev.to/aemon-cz/yt-dlp-sign-in-to-confirm-you're-not-a-bot-on-a-server-4-ways-around-it-140e , https://dev.to/osovsky/i-was-building-a-cloud-video-service-youtube-turned-me-into-an-ip-trafficker-1l9o
- OpusClip YouTube import issues: https://help.opus.pro/docs/article/resolving-youtube-upload-issues
- Groq Whisper pricing: https://groq.com/pricing
