# ClipKaro v2 — Plan (design, editor, agencies, owner console)

> **Status: built.** All phases (A–G) are implemented on this branch — see README.md for what shipped and the known limitations.

Status: planning only. Builds on v1 (the app on this branch).

---

## 0. Problems found by walking the v1 user journey

| # | Where | Problem | Fix in v2 |
|---|---|---|---|
| 1 | Signup | No forgot-password, no email verification (easy trial abuse) | Email OTP / magic link (Resend free tier) + reset flow |
| 2 | First run | No onboarding; an empty dashboard | 3-step welcome: language and platforms, brand basics, then a "try sample video" project |
| 3 | Processing | User must keep the tab open to know when clips are ready | Web Push + email "Your 8 clips are ready"; in-app notification bell |
| 4 | Progress | Polling every 2 s (wasteful, laggy) | Server-Sent Events stream for project and export progress |
| 5 | YouTube editor | No true 9:16 preview until export | Auto-fetch a cheap **360p section** (~₹0.05) when the editor opens. Gives a real WYSIWYG crop and caption preview, and is reused for export |
| 6 | Editor (mobile) | Tabs plus long panels feel cluttered; no undo | Full-screen editor, bottom tool dock, sheets, undo/redo (section 3) |
| 7 | Exports | One by one only | Select multiple, then "Export all" |
| 8 | Files | Exports expire after 30 days with no warning | "Expires in N days" badge + email reminder |
| 9 | Payments | Razorpay won't activate a merchant without **Terms, Privacy, Refund and Contact** pages | Add legal pages + GST-ready invoices (PDF) |
| 10 | Account | No delete-account or data export (India DPDP Act) | Self-serve delete + download my data |
| 11 | Plans | No expiry reminder; plan silently drops to trial | Reminders at 3 days / 1 day before, plus a grace view |
| 12 | Errors | A YouTube failure says "upload instead" but the user must start over | One-tap "Upload this video instead" keeps the project's options |
| 13 | Session | 30-day token, then a sudden logout mid-edit | Silent refresh + draft kept locally until saved |
| 14 | Offline | The app shell works, but the project list is blank offline | Cache the last project list and thumbnails; "You're offline" banner |
| 15 | UI language | English only | Hindi UI (i18n) — many target users prefer it |

---

## 1. Design system v2 — aesthetic, light + dark, subtle 3D + glass

**Themes:** Light, Dark and System, switchable in the header and account. Tokens are defined once (CSS variables); every component uses tokens only.
- **Dark:** deep ink (#0B0B12), violet→pink brand gradient, soft neon glows.
- **Light:** warm off-white (#F7F7FB), white cards, the same brand gradient, soft colored shadows (no pure grey).

**Subtle 3D (cheap to render):**
- Layered shadows (ambient + key light) and a 1 px inner top highlight on cards and buttons, so they look "lifted".
- Gradient hairline borders on primary cards. Buttons press in on tap (scale 0.98 + shadow shrink).
- Desktop only: gentle 3D tilt-on-hover for clip cards and template tiles (max 4°, uses `transform` only).

**Subtle glassmorphism, used sparingly:**
- Sticky header, bottom nav, sheets and the editor toolbar: translucent surface + `backdrop-blur(12px)` + light border.
- **Low-end guard:** detect weak devices (`deviceMemory <= 3`, `hardwareConcurrency <= 4`, or the user's "Reduce effects" setting). They get solid surfaces instead of blur, which keeps cheap Androids smooth.

**Icons:**
- **Phosphor Icons** (duotone weight) replace Lucide: more polished and consistent, and the duotone adds depth.
- **Platform logos** (Instagram, YouTube/Shorts, TikTok, Facebook, LinkedIn, X, WhatsApp, Snapchat, Threads): use the **official assets** from each company's brand resource center, stored in `/public/brands`. Follow their rules: no recoloring or distortion, keep minimum clear space. These are "original icons", not redrawn SVGs.

**Typography:**
- Inter Display for headings, Inter for UI.
- Noto Sans Devanagari and other Indic fonts loaded only when needed.
- Numbers use tabular figures.

**Motion (everything animates, nothing lags):**
- **Route changes:** View Transitions API (native, zero JS cost) with a fade + slide.
- **Lists:** staggered rise-in. **Cards:** spring-y hover/press. **Sheets:** slide-up with velocity drag-to-dismiss.
- **Score badges:** count up. **Progress:** animated gradient. **Success:** confetti burst on the first export.
- **Library:** Motion (motion.dev) `animate` mini (~3 KB) for springs; CSS for everything else.
- Every animation uses only `transform` and `opacity`, and respects "reduce motion".

**Brand loading screen (no spinner):**
- **Splash (inline in index.html, so it paints before any JS loads):**
  - The ClipKaro play-mark draws itself (SVG stroke).
  - A film strip slides through it and gets "cut" into three vertical clips that pop up with a spring.
  - Gradient sheen sweep, then the wordmark fades in. Total ~1.2 s, and it only waits on real loading.
- **In-app loading:** branded skeletons with a shimmer sweep in brand tint (no spinners).
- **Processing screen** (while AI works) is an animated pipeline:
  1. waveform (listening)
  2. sparkles scanning the transcript (finding moments)
  3. clips stacking up one by one as they're found

  Rotating tips ("Hooks under 8 words perform best") and an ETA.

---

## 2. Quick and smooth everywhere
- SSE live progress; optimistic updates on every tap; prefetch the project and editor code when a card enters view.
- One-tap paths:
  - Home has a "Paste" button that reads the clipboard.
  - "Get clips" remembers your last options and brand kit.
- Bundle budget: under 130 KB gzipped initial JS. Editor, thumbnail maker and calendar are lazy chunks. React Compiler for automatic memoization.
- Images: responsive sizes, AVIF/WebP posters for exports, lazy loading.
- Every core flow is tested weekly on a ₹8–10k Android (Chrome) and an iPhone (Safari), in both themes.

---

## 3. Editor v2 — seamless on phones, no clutter

**Phone layout (full screen):**
```
┌───────────────────────────────┐
│ ←   Clip title ✎     ↶ ↷  Export│  top bar (glass)
│                               │
│      9:16 live preview        │  ~58% height, tap = play/pause,
│   (captions, hook, logo…)     │  double-tap word on screen = edit it
│                               │
├───────────────────────────────┤
│ ▁▂▅▇▅▂ waveform + word chips  │  scrollable timeline, drag edges to trim,
│ [um] [so] [basically]...      │  tap word = select · long-press = delete
├───────────────────────────────┤
│ Aa  🎨  ✂  ▣  H  🖼  ★  ♪     │  tool dock: Captions · Style · Trim · Layout ·
└───────────────────────────────┘  Hook · Thumbnail · Brand · Audio
```
- Each tool opens a **half-height glass sheet** with 1–3 controls only. The preview stays visible above it, so changes show live.
- **Desktop:** three panes (transcript | preview | properties) with keyboard shortcuts (space, J/K/L, ⌘Z).
- Undo/redo (history stack), autosave with a "Saved" tick, and a draft kept locally if the network drops.

**Tools:**
1. **Captions:** template gallery (live thumbnails), highlight color, size, position (drag on preview), words per line, uppercase, auto-emoji, keyword highlight (AI marks key words in a second color), translate captions (choose language).
2. **Text-based editing:** delete words in the transcript and that part of the video is cut (Descript-style).
3. **Remove fillers and silences:** one toggle each.
   - Fillers are detected from word timings using language lists: English "um, uh, like, you know, basically, actually"; Hindi/Hinglish "matlab, toh, haan, na, woh, basically".
   - Silences longer than a chosen threshold (0.4 s / 0.7 s / 1 s).
   - The transcript shows a strike-through preview, and you can restore any word.
   - Render: FFmpeg trim + concat of the kept ranges, with captions re-timed automatically.
4. **Trim:** drag handles on the timeline, snap to words, ±0.1 s nudges.
5. **Layout:** Auto-track face / Center / Fit-blur / **Split screen (2 speakers)** / Picture-in-picture. Aspect 9:16 · 1:1 · 4:5 · 16:9.
6. **Hook:** on/off, text, style, duration, and AI suggests 3 alternative hooks.
7. **Thumbnail / cover maker** (section 4).
8. **Brand:** apply a brand kit in one tap (logo, colors, fonts, intro/outro, CTA end-card).
9. **Audio:** background music (royalty-free library, auto-ducked under speech), volume, auto loudness.
10. **Progress bar** overlay (on/off, color).

**Export sheet:**
- Quality (720/1080), "Remove watermark" (upsell), include cover frame.
- "Export all selected" for batches.
- After export: Share to app (brand icons), Download, Copy caption, Add to calendar.

---

## 4. Thumbnail / cover maker (the "clickbait" cover)
- **Frame picker:** scrub the clip, or pick from **AI-suggested frames**: best face (eyes open, big expression, sharp, well lit), scored with face detection + a sharpness measure.
- **Templates** that people actually use:
  - huge outlined title (2–4 words)
  - arrow / circle / highlight box
  - emoji stickers
  - "before → after" split
  - number badges ("3 MISTAKES")
  - colored glow/outline around the subject
- **AI title suggestions:** 5 punchy cover texts per clip (LLM, a fraction of a paisa each), in the clip's language.
- **Subject cutout** (background removal, then a glow + colored background) runs on the server's CPU. It's in a later phase because it's heavier.
- Output sizes:
  - **1080×1920 cover** for Reels/Shorts/TikTok, optionally baked in as the first 0.3 s of the video so Instagram picks it up.
  - **1280×720 YouTube thumbnail** for the long video or Shorts.
- Brand kit colors and fonts are applied automatically. Covers are saved per clip and appear in the calendar and post kit.

---

## 5. Brand kits
- Logo/watermark (PNG): position, size, opacity.
- Brand colors: caption text and highlight, cover accents. Brand fonts (TTF/OTF upload, used by both the preview and the renderer).
- Default caption template, aspect ratio, hook style and progress bar.
- Intro and outro clips (≤5 s uploads), plus a CTA end-card ("Follow @handle" with the platform icon).
- Handles per platform, used in end-cards and post captions.
- **Many kits per workspace** (an agency keeps one per client). The kit is picked when you create a project.

---

## 6. Calendar and posting
- **Views:** Month / Week / List. Drag clips from a "Ready to post" tray onto time slots.
- **Per-platform post variants:** caption, hashtags and cover per platform. AI rewrites the caption for each platform's tone and length.
- **Best-time suggestions:** start with sensible defaults per platform and region; later learn from each account's results.
- **Reminders:**
  - Web Push + email at post time. The notification opens a "post kit": the video is already downloaded, the caption is copied, and one tap opens the platform's share sheet.
  - This needs no platform approvals.
- **Statuses:** Draft → In review → Approved → Scheduled → Posted. "Mark as posted" can store the post URL.
- **Later (after platform approvals):** true auto-publish, starting with YouTube Shorts, then Instagram/Facebook (Meta review), then LinkedIn and TikTok. It goes through a publishing interface (direct APIs or self-hosted Postiz).
- **iCal feed** so the calendar shows in Google/Apple Calendar.

---

## 7. Teams and agencies (a major customer segment)

**Structure:**
`Agency workspace → Clients (brands) → Projects → Clips`

Roles:
| Role | Can |
|---|---|
| Owner | Billing, everything |
| Admin | Manage members and clients, brand kits |
| Editor | Create and edit projects/clips, schedule |
| Client (guest) | View and approve their own brand's clips, comment, download. **No billing, no other clients** |

**Agency features, by priority:**
1. **Multi-client workspaces:** a client switcher in the header. Each client has its own brand kit, calendar, projects and connected handles.
2. **Shared credit pool + per-client limits.** Usage reports per client, so the agency can bill them.
3. **Client review portal:** a magic-link page (no signup) where the client watches clips, then **Approves** or **Requests changes**. Comments are pinned to a timestamp. The editor is notified.
4. **Comments and mentions** on clips; activity log ("Riya exported 5 clips for Acme").
5. **Status board (Kanban):** To edit → In review → Approved → Scheduled → Posted, filtered by client or assignee.
6. **Bulk create:** paste up to 20 links, or a playlist/channel URL, and all of them are processed with the client's brand kit.
7. **White-label:** the agency logo on the client portal and in emails, ClipKaro branding removed. Custom domain later.
8. **Templates shared across the team:** caption styles, hooks, brand kits.
9. **Exports:** bulk ZIP download; send to Google Drive/Dropbox (later).
10. **Monthly client report (PDF):** clips created, approved and posted, top clips by score. Agencies send this to clients.
11. **Seats:** pricing by seats + clients + videos. Invite by email, with role.
12. **API + webhooks** for bigger agencies (create a project, get the clips) — later.

---

## 8. Single creator: what's actually useful
- Onboarding with a sample video; remembered presets; one-tap "Paste link".
- Viral score with a reason; 3 hook variants; per-platform captions.
- Fillers/silence removal; translate captions; cover maker; brand kit (one).
- Calendar reminders with post kit; notifications when clips are ready.
- **Referral program:** "Give 1 video, get 1 video" for each friend who signs up and verifies (cheap growth).
- **Repurpose extras (LLM-only, nearly free, high value):**
  - YouTube chapters + SEO title/description for the original long video
  - SRT/VTT caption files
  - a LinkedIn post / X thread / blog draft from the video
  - quote cards (image posts) from the best lines
- Hindi UI option; light/dark.

---

## 9. You, the owner: admin console
- **Business dashboard:** signups, trial→paid conversion, MRR, churn, ARPU, revenue vs **API cost per user** (unit economics), cost per video by provider.
- **Users:** search, view usage, grant/extend plans, add bonus videos, suspend, impersonate (audited), reset trial.
- **Plans and pricing editor:** change quotas and prices from the UI. **Coupons** (percent or fixed, expiry, max uses) and **referral settings**.
- **Provider control panel:**
  - success rate, latency and cost per provider (exists)
  - **switch provider chains and models live** (feature flags, no redeploy)
  - free-tier budget and kill switch
- **Jobs monitor:** queue length, running/failed jobs, retry/cancel, worker health.
- **Storage:** usage, retention settings, manual cleanup.
- **Abuse and compliance:**
  - flagged accounts (many signups per device/IP, disposable emails)
  - DMCA/takedown request handling (remove project + log)
  - audit log of admin actions
- **Comms:** announcement banner, email broadcast to segments (e.g. "trial ended, not converted"), feedback inbox + NPS prompt.
- **Finance:** payments list, refunds, GST invoices, CSV export.

---

## 10. Feature priority (value vs effort)

| Priority | Feature | User | Effort |
|---|---|---|---|
| P0 | Themes + design system + splash + motion + brand icons | All | M |
| P0 | User-cycle fixes (OTP/reset, onboarding, legal pages, notifications, SSE) | All | M |
| P0 | Editor v2 (mobile dock, undo, 360p YouTube preview, batch export) | Creator, Agency | L |
| P0 | Filler/silence removal + text-based editing | Creator, Agency | M |
| P1 | Thumbnail/cover maker (no cutout yet) | Creator, Agency | M |
| P1 | Brand kits | Creator, Agency | M |
| P1 | Workspaces, roles, clients, review portal, comments, status board | Agency | L |
| P1 | Calendar + reminders + post kit | All | M |
| P1 | Owner console v2 (business, users, coupons, live provider switches, jobs) | Owner | M |
| P2 | Bulk create, client reports, white-label, ZIP export | Agency | M |
| P2 | Repurpose extras (chapters, SRT, threads, quote cards), referrals, Hindi UI | Creator | S–M |
| P2 | Translate captions, split-screen layout, music library | Creator | M |
| P3 | Subject cutout for covers, auto-publish via APIs, Autopilot channel watch, API/webhooks | All | L |

**Costs added:** almost none.
- Resend email (free up to 3k/month), Web Push (free) and SSE (free).
- LLM extras cost paise per clip.
- Subject cutout uses server CPU only.
- Music from a royalty-free library with a licence that allows redistribution (to be checked before adding).

---

## 11. Build order (each phase: build, walk the full user journey on phone/tablet/desktop in light and dark, fix, commit)

1. **Phase A — Look and feel + journey fixes:** design tokens (light/dark), glass/depth components, Phosphor + official brand icons, splash/skeletons/processing animation, View Transitions, OTP login + reset, onboarding, legal pages, SSE, Web Push, notifications bell, offline cache.
2. **Phase B — Editor v2:** mobile dock editor, undo/redo, 360p YouTube preview, filler/silence removal, text-based cuts, batch export, export sheet.
3. **Phase C — Thumbnail maker + brand kits.**
4. **Phase D — Workspaces and agencies:** clients, roles, invites, credit pool, review portal, comments, status board, bulk create.
5. **Phase E — Calendar + post kit + reminders** (+ iCal).
6. **Phase F — Owner console v2:** business metrics, users, coupons, referrals, live provider flags, jobs, audit, DMCA.
7. **Phase G — Extras:** repurpose pack, translate captions, split-screen, Hindi UI, client reports, white-label.

**Pricing:** add an **Agency** tier (seats + clients + pooled videos) next to Free / Starter / Pro. Numbers to be decided together.
