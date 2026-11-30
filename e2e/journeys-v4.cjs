// v4 journeys: AI score breakdown, AI director (face tracking / split screen), AI B-roll, new caption styles, Results.
// Usage: node e2e/journeys-v4.cjs <out_dir> [base_url]
// Best run against a demo server whose MOCK_VIDEO_FILE has real people in it (two speakers ideally).
const { chromium, devices } = require("playwright");
const OUT = process.argv[2];
const BASE = process.argv[3] || "http://localhost:8000";
const stamp = Date.now();
const errors = [];
const watch = (page, tag) => {
  page.on("pageerror", (e) => errors.push(`${tag} pageerror: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && !/ERR_|youtube|ytimg|Failed to load resource/i.test(m.text()) && errors.push(`${tag}: ${m.text()}`));
};
const shot = (p, n) => p.screenshot({ path: `${OUT}/${n}.png` });
let current = null;
async function step(name, fn) {
  try { await fn(); console.log("✓", name); } catch (e) {
    console.log("✗", name, "—", e.message.split("\n").slice(0, 3).join(" | "));
    errors.push(`STEP FAILED: ${name}`);
    if (current) await current.screenshot({ path: `${OUT}/FAIL-${name.slice(0, 20).replace(/\W+/g, "_")}.png` }).catch(() => {});
  }
}
const apiCall = (page, path, method = "GET", body) => page.evaluate(async ([path, method, body]) => {
  const r = await fetch(path, { method, headers: { "Content-Type": "application/json", Authorization: `Bearer ${localStorage.getItem("ck_token")}`, "X-Workspace": localStorage.getItem("ck_ws") }, body: body ? JSON.stringify(body) : undefined });
  return r.json();
}, [path, method, body]);

(async () => {
  const browser = await chromium.launch();
  const dc = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
  const d = await dc.newPage();
  current = d;
  watch(d, "desktop");
  let pid = "";
  let cid = "";
  await step("create project from link", async () => {
    await d.goto(BASE + "/signup");
    await d.fill('input[placeholder="Your name"]', "Vikram");
    await d.fill("input[type=email]", `v4${stamp}@creator.dev`);
    await d.click("text=Continue with email");
    await d.click("text=Dev mode");
    await d.waitForSelector("text=How will you use");
    await d.click("text=Continue");
    await d.click("text=Continue");
    await d.click("text=Let's make clips");
    await d.waitForSelector("text=Get clips in 1 click");
    await d.goto(BASE + "/pricing");
    await d.click('button:has-text("Get Pro")').catch(() => d.click('button:has-text("Get Starter")'));
    await d.waitForSelector("text=Plan activated");
    await d.goto(BASE + "/");
    await d.fill('input[placeholder="Drop a YouTube link"]', "https://youtu.be/dQw4w9WgXcQ");
    await d.waitForSelector("text=Demo video", { timeout: 15000 });
    await d.click("text=Get clips in 1 click");
    await d.waitForURL(/\/projects\//);
    pid = d.url().split("/projects/")[1];
    await d.waitForSelector("table", { timeout: 180000 });
    await d.waitForTimeout(800);
  });
  await step("AI tags + score breakdown in drawer", async () => {
    await d.locator("tbody tr").first().click();
    await d.waitForSelector('aside [data-testid="score-breakdown"]');
    await d.waitForTimeout(700);
    await shot(d, "v01-breakdown-drawer");
    const p = await apiCall(d, `/api/projects/${pid}`);
    cid = (p.project || p).clips[0].id;
  });
  await step("editor: AI director preview (faces) + split", async () => {
    await d.goto(BASE + `/clips/${cid}?tab=layout`);
    await d.waitForSelector("video", { timeout: 60000 });
    await d.waitForSelector('[data-testid="director-badge"] >> text=/AI director · \\d/', { timeout: 90000 });
    await d.click('[aria-label="Play"]');
    await d.waitForTimeout(2500);
    await shot(d, "v02-director-auto");
    const dir = d.waitForResponse((r) => r.url().includes("/director"), { timeout: 90000 });
    await d.click('button:has(div:text-is("Split screen"))');
    await dir;
    await d.waitForTimeout(1200);
    await shot(d, "v03-director-split");
    if (await d.locator('[data-testid="director-badge"]').count()) throw new Error("split layout not applied");
    await d.click('button:has-text("Cuts to whoever talks")');
  });
  await step("captions: new Highlight style", async () => {
    await d.click('button:has-text("Captions")');
    await d.click('button:has-text("Highlight")');
    await d.waitForTimeout(1200);
    await shot(d, "v04-highlight-captions");
  });
  await step("AI B-roll", async () => {
    await d.click('button:has-text("B-roll")');
    await d.click('button:has-text("Add AI B-roll")');
    await d.waitForSelector('[aria-label="Search footage"]', { timeout: 30000 });
    await d.waitForTimeout(800);
    await shot(d, "v05-broll-panel");
  });
  await step("export with director + b-roll", async () => {
    await d.waitForTimeout(1200); // autosave
    await d.click('[data-export-btn]').catch(() => d.click('button:has-text("Export clip")'));
    await d.waitForSelector('button:has-text("Share")', { timeout: 240000 });
    await d.waitForTimeout(1000);
    await d.click('button:has-text("Layout")');
    await d.waitForSelector("text=Last export");
    await shot(d, "v06-exported");
    const c = await apiCall(d, `/api/clips/${cid}`);
    if (!c.clip.ai.reframe || !c.clip.ai.reframe.segments.length) throw new Error("no reframe plan stored");
    console.log("   reframe:", JSON.stringify(c.clip.ai.reframe.seconds), "people", c.clip.ai.reframe.people);
  });
  await step("results page (learning loop)", async () => {
    const p = await apiCall(d, `/api/projects/${pid}`);
    const clips = (p.project || p).clips;
    const views = [48000, 21000, 9000, 3200, 1500];
    for (let i = 0; i < Math.min(5, clips.length); i++)
      await apiCall(d, `/api/clips/${clips[i].id}/stats`, "POST", { platform: ["instagram", "youtube", "instagram", "tiktok", "linkedin"][i], views: views[i] });
    await d.goto(BASE + "/results");
    await d.waitForSelector("text=Score accuracy");
    await d.waitForTimeout(1200);
    await shot(d, "v07-results");
  });
  await dc.close();

  await step("phone: editor with AI director + b-roll", async () => {
    const mc = await browser.newContext({ ...devices["Pixel 7"], colorScheme: "dark" });
    const m = await mc.newPage();
    current = m;
    watch(m, "phone");
    await m.goto(BASE + "/signup");
    await m.fill('input[placeholder="Your name"]', "Asha");
    await m.fill("input[type=email]", `v4m${stamp}@creator.dev`);
    await m.click("text=Continue with email");
    await m.click("text=Dev mode");
    await m.waitForSelector("text=How will you use");
    await m.click("text=Continue");
    await m.click("text=Continue");
    await m.click("text=Let's make clips");
    await m.waitForSelector("text=Get clips in 1 click");
    await m.fill('input[placeholder="Drop a YouTube link"]', "https://youtu.be/dQw4w9WgXcQ");
    await m.waitForSelector("text=Demo video", { timeout: 15000 });
    await m.click("text=Get clips in 1 click");
    await m.waitForSelector("text=Export clip", { timeout: 180000 });
    await m.waitForTimeout(600);
    await m.click('[aria-label="Why this clip"] >> nth=0');
    await m.waitForTimeout(500);
    await shot(m, "v08-phone-breakdown");
    await m.click('button:has-text("Edit") >> nth=0');
    await m.waitForSelector('[data-testid="director-badge"] >> text=/AI director · \\d/', { timeout: 90000 });
    await m.click('button:has-text("B-roll")');
    await m.click('button:has-text("Add AI B-roll")');
    await m.waitForSelector('[aria-label="Search footage"]', { timeout: 30000 });
    await m.waitForTimeout(800);
    await shot(m, "v09-phone-broll");
    await mc.close();
  });

  await browser.close();
  console.log(errors.length ? "ERRORS\n" + errors.join("\n") : "V4 JOURNEYS OK");
  process.exit(errors.length ? 1 : 0);
})();
