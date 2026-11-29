# AI Clipping SaaS — Product & Technical Plan (v0.3)

> Working name: **TBD**. Paste a YouTube link or upload a video, and get ready-to-post short clips.
> Principles:
> 1. Quality on par with OpusClip, at half the price or less.
> 2. Smooth on a ₹8–10k Android phone.
> 3. Only small running costs.
> 4. Assemble existing tools; build nothing that already exists.

---

## 0. What changed from v0.2 (and why)

| Change | Reason |
|---|---|
| **Rendering moved to the server** (on-device rendering dropped) | Encoding on cheap Androids is slow, heats the phone and drains the battery. A small server renders a clip in seconds, and the phone only plays MP4s, which every phone hardware-decodes. |
| **YouTube transcript first**, Whisper only for the chosen clips | Avoids transcribing a full hour. Fetching the transcript is instant and almost free. |
| **"Targeted" download**: only the chosen segments, low-res first, 1080p only on export | Cuts proxy bandwidth by about 90%. |
| **Indic languages** go to Sarvam; Groq Whisper handles everything else | Whisper is weak on Tamil, Telugu and similar languages, and on code-mixed speech. Sarvam is built for 23 Indian languages and charges only ₹30/hr. |
| **No Postiz at launch** | It doesn't remove platform approvals, and its cloud plans count every customer's channel against your plan (section 5). |

---

## 1. Running the YouTube downloader on the user's device

| Option | Works? | Verdict |
|---|---|---|
| Inside the PWA / browser | ❌ | Browsers block cross-site requests to YouTube's video servers (CORS), and yt-dlp is Python, so it can't run in a web page. Not possible. |
| Browser extension | ⚠️ Desktop only | Chrome Web Store policy doesn't allow YouTube download extensions, and it doesn't work on mobile. Not worth it. |
| **Android APK** (Capacitor wrapper + `youtubedl-android`, the library the open-source Seal app uses) | ✅ on Android | Downloads come from the user's own home IP, so there's no bot block and **zero proxy cost**. But YouTube downloaders aren't allowed on the Play Store, so it would be **APK sideload only**. iOS is impossible. → A **later "power user" option**, not the main path. |
| **Server with targeted download** (yt-dlp + residential proxy) | ✅ everywhere | What every competitor does. Main path. Cost is controlled with the tricks below. |

### The targeted download pipeline (main path)

```
Link pasted
 1. yt-dlp --skip-download  → metadata + captions (json3, word timings) + "Most replayed" heatmap   [~100 KB]
      └─ no captions? → download audio only (~30 MB/hr) → transcribe
 2. LLM picks 8–12 clips  (transcript + heatmap peaks + title/chapters)
 3. yt-dlp --download-sections  → only those segments at 360p, for previews                        [~3 MB/clip]
 4. Accurate word timings: transcribe only the clip audio (Groq or Sarvam)                         [~10 min of audio]
 5. Server renders 9:16 previews with captions → user swipes, edits
 6. User taps Export → download the same segment at 1080p → final render                            [~25 MB/clip]
```

- **Proxy data per video:** about 30 MB for previews, plus about 25 MB for each exported clip. Exporting 5 clips is **about 160 MB, roughly $0.15–0.25** at $1–1.5/GB residential pricing.
- **"Most replayed" heatmap** comes free from yt-dlp. It shows real audience-retention peaks, which is a strong virality signal on top of the AI's choice.
- **Legal:** the user must tick "I own this content or have permission", and you register a DMCA agent. Don't run on logged-in cookies, because that gets Google accounts banned.
- **Proxy provider:** pick a reputable pay-as-you-go provider and measure its *success rate on YouTube*. Avoid networks Google has flagged, such as those tied to IPIDEA.

---

## 2. Transcripts: reuse first, transcribe only what's needed

| Source | When | Cost |
|---|---|---|
| YouTube manual captions | Uploader added captions | Free |
| YouTube auto captions (json3 has per-word timing) | Most videos | Free |
| **Groq Whisper large-v3-turbo** | English, European and other non-Indic languages; uploads | ~$0.04/hr |
| **Sarvam (saaras v3)** | Hindi, Hinglish, Tamil, Telugu, Bengali, Marathi, Gujarati, Kannada, Malayalam, Punjabi, Odia and others (23 Indian languages, handles code-mixing) | ₹30/hr, only on the selected clips |

YouTube captions are good enough to *find* clips. For *burned-in captions*, re-transcribe only the selected clips (about 10 minutes of audio, which costs paise), so timings and spelling match competitors' quality.

Uploaded files have no transcript. The phone extracts the audio (fast, no re-encode), uploads only that, and it goes through Groq or Sarvam.

---

## 3. Regional and multilingual support

- **Spoken languages:** auto-detected (YouTube metadata, then the STT language-ID).
- **Caption script options:** native script, Roman (Hinglish style), or both. Transliteration is done by the LLM or Sarvam's transliterate API.
- **Translated captions:** e.g. a Hindi video with English captions, or an English video with Hindi captions. The LLM translates the clip text, with timings mapped per phrase. Sarvam also offers translation.
- **AI titles, hooks and hashtags** in the clip's language or any chosen one.
- **App UI in English and Hindi** at launch (i18next), with more later.
- **Fonts:** the Google Noto Sans family for each script (Devanagari, Bengali, Tamil, Telugu, Gujarati, Gurmukhi, Kannada, Malayalam, Odia), plus a few bold display fonts. The renderer (libass) uses HarfBuzz, so conjuncts and matras shape correctly. **This must be tested early for every script.**

---

## 4. Rendering and quality on par with competitors

- **Captions:** generated as **ASS subtitles** and burned in with **FFmpeg + libass**. ASS supports word-by-word karaoke highlight, colors, outlines, scale/pop animation and emoji. Each caption style is one ASS template.
- **Live editing preview:** **JASSUB** (libass compiled to WebAssembly) draws the *same* ASS file over the preview video, so the preview matches the final export exactly. It runs in a Web Worker. On very weak phones, fall back to the server-rendered preview MP4.
- **Auto-reframe 9:16:** MediaPipe face detection (Python) samples the segment at about 5 fps, smooths the crop path, and switches crops when a different face is talking. That covers the ideas behind ClipsAI without its heavy dependencies. It also offers split-screen for 2-person podcasts.
- **Extras:** filler-word and silence removal (from word timings), hook title overlay, progress bar, logo/watermark, and background music with ducking (FFmpeg filters).
- **Output:** 1080×1920 H.264, high-profile, AAC, with loudness normalized (`loudnorm`) to -14 LUFS, the level the platforms use.
- *Optional later:* Remotion for fancier motion templates. Its license is free for teams of up to 3 people, but rendering is slower and costlier, so it's not needed for launch.

---

## 5. Postiz: will it cost a lot?

| Way to use it | Cost | Catch |
|---|---|---|
| **Postiz Cloud API** | $29/mo for 5 channels … $99/mo for 100 channels | Every **customer's** social account counts as one of *your* channels. At 100 customers with 2 accounts each, you're over the limit. **Not viable for a SaaS.** |
| **Self-hosted Postiz** (AGPL, free, runs on your server) | ~$0 extra | You still need **your own** approved developer apps for YouTube, Meta, TikTok, LinkedIn and X. Approvals don't disappear. Don't modify the code (AGPL), or you must publish your changes. |

**Plan:**
- **Launch:** one-tap **Share to app** (Web Share API sends the MP4 into Instagram, YouTube, WhatsApp or TikTok on the phone), AI caption copied, plus a **reminders calendar** with push notifications. No approvals.
- **Month 2:** apply for the YouTube Data API audit and Meta app review in parallel (YouTube is the easiest). Once approved, deploy self-hosted Postiz on the same VPS and call its API. Add TikTok and X last (X API is paid).

---

## 6. Smooth on cheap Android phones (performance budget)

- **Phone does almost nothing heavy:** playback of server-rendered MP4s (hardware decode), audio extraction from uploads (Mediabunny, demux only, in a Web Worker), and cutting the selected segments of uploads without re-encoding.
- **App weight:** under 150 KB JavaScript on first load, route code-splitting, and the editor and JASSUB lazy-loaded.
- **Feed:** previews at 360–480p with poster frames, preloading only the next clip, and a list virtualized with TanStack Virtual.
- **Rendering on the phone:** no `backdrop-filter` blur or big shadows (slow on low-end GPUs), animations using only `transform` and `opacity`, and `content-visibility` for long lists.
- **Fonts:** self-hosted, subset, with Indic fonts loaded **only** when that language is used.
- **Network:** `navigator.connection` picks lower preview quality on 3G or data saver. Uploads are resumable (Uppy + tus/multipart) and survive network drops. The service worker caches the app shell.
- **Feedback:** live progress over Supabase Realtime, a push notification when clips are ready, and optimistic UI on every tap.
- **Targets:** Lighthouse mobile score of 90 or more, INP under 200 ms, first clip preview within 60–90 s of pasting a 1-hour link. Test on a real ₹8–10k phone every week.

---

## 7. Stack: existing tools wired together

| Layer | Tool | Cost |
|---|---|---|
| Frontend | Vite + React + TypeScript, Tailwind + shadcn/ui, TanStack Router/Query/Virtual, i18next | Free |
| PWA | vite-plugin-pwa (Workbox): install, offline, Web Push, Share Target | Free |
| Hosting (frontend) | Cloudflare Pages | Free |
| Auth, DB, realtime, job queue | **Supabase** (Postgres + Auth + Realtime + **Queues/pgmq**, so no Redis needed) | Free tier, then $25/mo |
| Uploads | Uppy (resumable) → Cloudflare R2 | Free 10 GB, no egress fees; auto-delete renders after 7–14 days |
| Media worker | **One VPS** (e.g. Hetzner, Singapore region for India latency) running Docker with Python, **yt-dlp, FFmpeg, MediaPipe** | ~$8–15/mo |
| Proxy | Pay-as-you-go residential, about $1–1.5/GB | Usage-based |
| Speech-to-text | Groq Whisper (most languages) + Sarvam (Indic) | Paise per video |
| LLM (clip picking, titles, translation) | One model behind a small adapter. Gemini Flash or Claude Haiku 5.5 for cost; Claude Sonnet 5.5 for best picks | ~$0.01–0.03 per video |
| Payments | Razorpay (UPI, cards, subscriptions) | Fee per transaction |
| Monitoring | Sentry + PostHog | Free tiers |

**Fixed cost at launch:** about **$10–15/mo** (VPS plus domain).
**Variable cost:** about **$0.20–0.40 per YouTube-link video** (mostly proxy). About **$0.02–0.05 per uploaded video**.
**Compared with OpusClip:** it charges about $0.10 per source minute, so roughly **$6 for a 1-hour video**. We can charge half and keep a margin above 80%.
**Scaling:** add a second VPS. The worker only reads from the queue, so that's horizontal with no code change.

---

## 8. Feature list (unchanged scope, re-prioritized)

### MVP
1. Google login and onboarding: pick language(s) and platforms, try a sample project.
2. Import: **YouTube link** (targeted download), device upload, Android Share Target.
3. AI clips: virality score (AI plus "Most replayed"), the reason it was picked, hook title, platform captions and hashtags.
4. Swipeable clip feed: keep or discard.
5. Editor:
   - trim,
   - caption text,
   - 8 caption styles,
   - native, Roman or translated captions,
   - reframe (auto, center or split),
   - aspect ratio,
   - filler and silence removal,
   - hook overlay,
   - watermark.
6. 1080p export, Share to app, Download.
7. Reminders calendar with push notifications.
8. Credits charged **on export**, Razorpay plans, free tier with watermark.

### V1
Brand kit, batch export, transcript editor on desktop, Premiere XML export, YouTube + Instagram direct posting (self-hosted Postiz after approvals), and the Android APK with on-device download.

### V2
Autopilot (channel watch and approval inbox), teams and agencies, analytics feedback loop, B-roll, AI dubbing.

---

## 9. UX (recap)

- **Mobile:** bottom nav with *Home · Projects · ➕ Create · Reminders · Profile*. Create = paste a link or pick a file. Then a stage screen (Fetching → Finding moments → Rendering) with a "we'll notify you" option. Then the feed.
- **Tablet:** two panes. **Desktop:** three panes plus a transcript editor.
- **First clip in 3 taps.** The install prompt appears after the first successful export.

---

## 10. Build order (~5 weeks)

| Week | Work |
|---|---|
| 0 (2 days) | **De-risk spikes:** (a) yt-dlp + proxy targeted download success rate on 50 links; (b) FFmpeg/libass rendering of Hindi, Tamil and Bengali captions; (c) JASSUB preview smoothness on a cheap Android. |
| 1 | Repo setup, PWA shell, Supabase auth/DB/queue, worker skeleton on the VPS, link → metadata + transcript. |
| 2 | LLM clip finding + heatmap, segment download, STT routing (Groq / Sarvam), preview renders. |
| 3 | Clip feed, editor + JASSUB, caption styles, reframe. |
| 4 | Export, share, reminders + push, uploads path (audio extraction, segment cut), i18n. |
| 5 | Razorpay + credits, landing page, cheap-phone performance pass, launch. |

---

## Sources
- Postiz plans: https://docs.postiz.com/cloud/plans , https://postiz.com/pricing
- Sarvam STT pricing: https://docs.sarvam.ai/api/getting-started/pricing , changelog https://docs.sarvam.ai/changelog.md
- Seal (yt-dlp on Android): https://github.com/JunkFood02/Seal , https://f-droid.org/en/packages/com.junkfood.seal/index.html
- Residential proxy pricing: https://dataimpulse.com/blog/residential-proxy-pricing-comparison/ , https://aimultiple.com/proxy-pricing
- Groq pricing: https://groq.com/pricing
- OpusClip pricing: https://www.castmagic.io/blog/opus-clip-pricing
- YouTube bot-check on servers: https://dev.to/aemon-cz/yt-dlp-sign-in-to-confirm-youre-not-a-bot-on-a-server-4-ways-around-it-140e
