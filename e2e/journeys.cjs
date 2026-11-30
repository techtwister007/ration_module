// Full user-journey test (creator on a phone, agency on desktop, client portal, owner console).
// Usage: node e2e/journeys.cjs <out_dir> <sample.mp4> [base_url]
// Run against a backend in dev mode with the mock providers (scripts/demo.sh).
const { chromium, devices } = require("playwright");
const OUT = process.argv[2];
const SAMPLE = process.argv[3];
const BASE = process.argv[4] || "http://localhost:8000";
const stamp = Date.now();
const errors = [];
const watch = (page, tag) => {
  page.on("pageerror", (e) => errors.push(`${tag} pageerror: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && !/ERR_|youtube|ytimg|Failed to load resource/i.test(m.text()) && errors.push(`${tag}: ${m.text()}`));
};
const shot = (p, n) => p.screenshot({ path: `${OUT}/${n}.png` });

async function signup(page, email, name) {
  await page.goto(BASE + "/signup");
  await page.waitForSelector("text=Continue with email");
  if (name) await page.fill('input[placeholder="Your name"]', name);
  await page.fill('input[type=email]', email);
  await page.click("text=Continue with email");
  await page.waitForSelector("text=Dev mode");
  await page.click("text=Dev mode");
  await page.waitForURL((u) => !u.pathname.startsWith("/signup"), { timeout: 15000 });
}

async function step(name, fn) {
  try {
    await fn();
    console.log("✓", name);
  } catch (e) {
    console.log("✗", name, "—", e.message.split("\n")[0]);
    errors.push(`STEP FAILED: ${name}: ${e.message.split("\n")[0]}`);
  }
}

(async () => {
  const browser = await chromium.launch();

  // ---------------- splash
  {
    const c = await browser.newContext({ ...devices["Pixel 7"], colorScheme: "dark" });
    const p = await c.newPage();
    await p.goto(BASE + "/signup");
    await p.waitForTimeout(900);
    await shot(p, "00-splash");
    await c.close();
  }

  // ---------------- creator on a phone (light theme)
  const mc = await browser.newContext({ ...devices["Pixel 7"], colorScheme: "light" });
  const m = await mc.newPage();
  watch(m, "creator");
  await step("creator signs up with OTP", async () => {
    await m.goto(BASE + "/signup");
    await m.waitForSelector("text=Continue with email");
    await m.waitForTimeout(1300);
    await shot(m, "01-signup-light");
    await signup(m, `creator${stamp}@test.dev`, "Riya Creator");
  });
  await step("onboarding", async () => {
    await m.waitForSelector("text=How will you use ClipKaro?", { timeout: 8000 });
    await shot(m, "02-onboarding");
    await m.click("text=Continue");
    await m.click("text=Continue");
    await m.click("text=Let's make clips");
    await m.waitForSelector("text=Get clips in 1 click");
    await m.waitForTimeout(400);
    await shot(m, "03-home-light");
  });
  let projectUrl = "";
  await step("create from YouTube link with filler removal", async () => {
    await m.fill('input[placeholder="Drop a YouTube link"]', "https://youtu.be/dQw4w9WgXcQ");
    await m.waitForSelector("text=Demo video: money mistakes", { timeout: 15000 });
    await m.click("text=Customize");
    await m.click('[role=switch]');
    await shot(m, "04-home-options");
    await m.click("text=Get clips in 1 click");
    await m.waitForURL(/\/projects\//);
    projectUrl = m.url();
    await m.waitForTimeout(700);
    await shot(m, "05-processing");
    await m.waitForSelector("text=Export clip", { timeout: 120000 });
    await m.waitForTimeout(600);
    await shot(m, "06-clips-light");
  });
  await step("editor: preview, cut tool, captions, cover", async () => {
    await m.click('button:has-text("Edit") >> nth=0');
    await m.waitForSelector("text=Captions", { timeout: 10000 });
    // YouTube clip -> 360p preview job (mock) makes the 9:16 preview appear
    await m.waitForSelector('video', { timeout: 30000 });
    await m.waitForTimeout(1500);
    await shot(m, "07-editor-mobile");
    await m.click('button:has-text("Cut")');
    await m.waitForTimeout(400);
    await shot(m, "08-editor-cut");
    await m.click('button:has-text("Cover")');
    await m.click("text=Create cover");
    await m.waitForSelector("text=Save cover", { timeout: 10000 });
    await m.waitForTimeout(3500);
    await shot(m, "09-cover-maker");
    await m.click("text=Save cover");
    await m.waitForSelector("text=Cover saved", { timeout: 15000 });
  });
  await step("export + share sheet + schedule", async () => {
    await m.click('button:has-text("Export clip")');
    await m.waitForSelector('button:has-text("Share")', { timeout: 120000 });
    await m.waitForTimeout(800);
    await shot(m, "10-exported");
    await m.click('button:has-text("Share") >> nth=0');
    await m.waitForSelector("text=Share clip");
    await m.waitForTimeout(500);
    await shot(m, "11-share-sheet");
    await m.keyboard.press("Escape");
    await m.click('button:has-text("Post")');
    await m.click('button:has-text("Schedule")');
    await m.waitForSelector("text=Schedule post");
    await m.waitForTimeout(400);
    await shot(m, "12-schedule");
    await m.click('button:has-text("Schedule on")');
    await m.waitForSelector("text=Scheduled", { timeout: 10000 });
  });
  await step("calendar + post kit", async () => {
    await m.goto(BASE + "/calendar");
    await m.waitForSelector("text=Ready to post");
    await m.waitForTimeout(800);
    await shot(m, "13-calendar-mobile");
    await m.click('a[href^="/post/"] >> nth=0');
    await m.waitForSelector("text=Done posting?");
    await shot(m, "14-postkit");
    await m.click("text=Mark as posted");
    await m.waitForURL(/\/calendar/);
  });
  await step("notifications + account + dark theme", async () => {
    await m.goto(BASE + "/account");
    await m.waitForSelector("text=Invite friends");
    await shot(m, "15-account-light");
    await m.click('[aria-label="Notifications"]');
    await m.waitForTimeout(800);
    await shot(m, "16-notifications");
  });
  await mc.close();

  // ---------------- agency on desktop (dark theme)
  const dc = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });
  const d = await dc.newPage();
  watch(d, "agency");
  let reviewLink = "";
  await step("agency signup + onboarding creates team workspace", async () => {
    await signup(d, `owner${stamp}@agency.dev`, "Arjun Agency");
    await d.waitForSelector("text=How will you use ClipKaro?");
    await d.click("text=Agency / team");
    await d.fill('input[placeholder^="Agency name"]', "Spark Media");
    await d.click("text=Continue");
    await d.click("text=Continue");
    await d.click("text=Let's make clips");
    await d.waitForURL(/\/clients/);
  });
  await step("client needs Agency plan -> upgrade -> add client", async () => {
    await d.waitForSelector("text=New client", { timeout: 8000 });
    await d.fill('input[placeholder="Client / brand name"]', "Acme Foods");
    await d.fill('input[type=email]', "boss@acme.dev");
    await d.click("text=Save client");
    await d.waitForSelector("text=Upgrade to keep clipping", { timeout: 8000 });
    await d.waitForTimeout(500);
    await shot(d, "20-upgrade-sheet-dark");
    await d.click('button:has-text("Get Agency")');
    await d.waitForSelector("text=Plan activated", { timeout: 10000 });
    await d.waitForTimeout(600);
    await d.click("text=Save client");
    await d.waitForSelector("text=Review link", { timeout: 8000 });
    await d.waitForTimeout(400);
    await shot(d, "21-clients");
  });
  await step("brand kit", async () => {
    await d.goto(BASE + "/brand");
    await d.waitForSelector("text=Acme Foods brand");
    await d.fill('input[placeholder^="e.g. \\"Follow"]', "Follow @acmefoods");
    await d.click("text=Call-to-action end card");
    await d.waitForTimeout(800);
    await shot(d, "22-brand-kit");
  });
  await step("upload video for client", async () => {
    await d.goto(BASE + "/");
    await d.waitForSelector("text=Get clips in 1 click");
    await d.setInputFiles('input[type=file]', SAMPLE);
    await d.selectOption('select[aria-label="Client"]', { label: "Acme Foods" });
    await shot(d, "23-home-dark-client");
    await d.click("text=Get clips in 1 click");
    await d.waitForURL(/\/projects\//, { timeout: 60000 });
    await d.waitForSelector("text=Export clip", { timeout: 120000 });
    await d.waitForTimeout(800);
    await shot(d, "24-project-dark");
  });
  await step("desktop editor", async () => {
    await d.locator("tbody tr").first().click();
    await d.click('aside button:has-text("Editor")');
    await d.waitForSelector("video");
    await d.click('[aria-label="Play"]');
    await d.waitForTimeout(1600);
    await shot(d, "25-editor-desktop");
    await d.click('button:has-text("Brand")');
    await d.waitForTimeout(300);
    await d.click('button:has-text("Post")');
    await d.click('button:has-text("In review")');
    await d.waitForTimeout(600);
    await shot(d, "26-editor-post-review");
  });
  await step("board + team", async () => {
    await d.goto(BASE + "/board");
    await d.waitForSelector("text=In review");
    await d.waitForTimeout(600);
    await shot(d, "27-board");
    await d.goto(BASE + "/team");
    await d.waitForSelector("text=Members");
    await d.fill('input[placeholder="teammate@email.com"]', "ed@agency.dev");
    await d.click('button:has-text("Invite")');
    await d.waitForSelector("text=Invite sent", { timeout: 8000 });
    await shot(d, "28-team");
    reviewLink = await d.evaluate(async () => {
      const r = await fetch("/api/clients", { headers: { Authorization: `Bearer ${localStorage.getItem("ck_token")}`, "X-Workspace": localStorage.getItem("ck_ws") } });
      const j = await r.json();
      return `/review/${j.clients[0].review_token}`;
    });
  });

  // ---------------- client portal (no login, phone)
  await step("client approves in review portal", async () => {
    const cc = await browser.newContext({ ...devices["iPhone 13"], colorScheme: "light" });
    const c = await cc.newPage();
    watch(c, "client");
    await c.goto(BASE + reviewLink);
    await c.waitForSelector("text=Review your clips");
    await c.fill('input[placeholder="Your name"]', "Boss");
    await c.waitForTimeout(500);
    await shot(c, "30-review-portal");
    await c.click('button:has-text("Approve")');
    await c.waitForSelector("text=Approved", { timeout: 8000 });
    await cc.close();
  });

  // ---------------- owner console (dark desktop)
  await step("owner console", async () => {
    const oc = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });
    const o = await oc.newPage();
    watch(o, "owner");
    await signup(o, "owner@clipkaro.dev", "Owner");
    await o.goto(BASE + "/admin");
    await o.waitForSelector("text=MRR");
    await o.waitForTimeout(800);
    await shot(o, "40-admin-overview");
    await o.click('button:has-text("Providers")');
    await o.waitForSelector("text=Switch providers live");
    await shot(o, "41-admin-providers");
    await o.click('button:has-text("Users")');
    await o.waitForTimeout(600);
    await shot(o, "42-admin-users");
    await oc.close();
  });

  await browser.close();
  console.log(errors.length ? "ERRORS\n" + errors.join("\n") : "JOURNEYS OK");
  process.exit(errors.length ? 1 : 0);
})();
