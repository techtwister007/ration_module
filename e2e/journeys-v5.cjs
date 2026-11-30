// v5 journeys: animated emoji captions, AI dubbing, connected accounts + auto-posting.
// Usage: node e2e/journeys-v5.cjs <out_dir> [base_url]   (demo server: TTS_PROVIDERS=mock, ENV=dev)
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
async function signup(page, email, name) {
  await page.goto(BASE + "/signup");
  await page.fill('input[placeholder="Your name"]', name);
  await page.fill("input[type=email]", email);
  await page.click("text=Continue with email");
  await page.click("text=Dev mode");
  await page.waitForSelector("text=How will you use");
  await page.click("text=Continue");
  await page.click("text=Continue");
  await page.click("text=Let's make clips");
  await page.waitForSelector("text=Get clips in 1 click");
}

(async () => {
  const browser = await chromium.launch();
  const d = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" })).newPage();
  current = d;
  watch(d, "desktop");
  let cid = "";
  await step("setup: paid plan + project", async () => {
    await signup(d, `v5${stamp}@creator.dev`, "Neha");
    await d.goto(BASE + "/pricing");
    await d.click('button:has-text("Get Pro")').catch(() => d.click('button:has-text("Get Starter")'));
    await d.waitForSelector("text=Plan activated");
    await d.goto(BASE + "/");
    await d.fill('input[placeholder="Drop a YouTube link"]', "https://youtu.be/dQw4w9WgXcQ");
    await d.waitForSelector("text=Demo video", { timeout: 15000 });
    await d.click("text=Get clips in 1 click");
    await d.waitForSelector("table", { timeout: 180000 });
    await d.locator("tbody tr").first().click();
    await d.click('aside button:has-text("Editor")');
    await d.waitForURL(/\/clips\//);
    cid = d.url().split("/clips/")[1].split("?")[0];
    await d.waitForSelector("video", { timeout: 60000 });
  });
  await step("animated emoji captions", async () => {
    await d.click('button:has-text("Captions")');
    await d.click('button[role=switch]:near(:text("Pop-in emoji"))').catch(() => d.locator("text=Pop-in emoji").click());
    await d.waitForSelector('[data-testid="emoji-list"]', { timeout: 20000 });
    const first = await d.locator('[data-testid="emoji-list"] .tabular').first().innerText();
    const [m, s] = first.split(":").map(Number);
    await d.fill('input[aria-label="Seek"]', String(m * 60 + s + 0.15));
    await d.waitForTimeout(400);
    await shot(d, "x01-emoji");
  });
  await step("AI dubbing", async () => {
    await d.click('button:has-text("Dub")');
    await d.selectOption('select[aria-label="Dub language"]', "hi");
    await d.click('button:has-text("Dub this clip")');
    await d.waitForSelector('[data-testid="dub-result"]', { timeout: 120000 });
    await d.waitForSelector("text=Dub · HI");
    await d.waitForTimeout(600);
    await shot(d, "x02-dub");
  });
  await step("connect a (demo) Instagram account", async () => {
    await d.goto(BASE + "/account");
    await d.waitForSelector("text=Connected accounts");
    await d.click('button:has-text("Instagram")');
    await d.waitForSelector('[data-testid="connection-list"]');
    await d.locator("#connections").scrollIntoViewIfNeeded();
    await d.waitForTimeout(400);
    await shot(d, "x03-connections");
  });
  await step("schedule shows AUTO, publish now", async () => {
    await d.goto(BASE + `/clips/${cid}?tab=post`);
    await d.click('button:has-text("Schedule")');
    await d.waitForSelector('[data-testid="schedule-mode"] >> text=Posts automatically');
    await d.waitForTimeout(400);
    await shot(d, "x04-schedule-auto");
    await d.click('button:has-text("Schedule on")');
    await d.waitForSelector("text=Scheduled", { timeout: 10000 });
    await d.goto(BASE + "/calendar");
    await d.click('button:has-text("List")').catch(() => {});
    await d.click('a[href^="/post/"] >> nth=0');
    await d.waitForSelector('[data-testid="auto-post"]');
    await d.click('button:has-text("Publish now")');
    await d.waitForSelector("text=/Posted/", { timeout: 240000 });
    await d.waitForTimeout(500);
    await shot(d, "x05-published");
  });

  // phone: dub + emoji in the mobile editor
  await step("phone: dub panel", async () => {
    const m = await (await browser.newContext({ ...devices["Pixel 7"], colorScheme: "dark" })).newPage();
    current = m;
    watch(m, "phone");
    await m.goto(BASE + "/signup");
    await m.fill('input[placeholder="Your name"]', "Neha");
    await m.fill("input[type=email]", `v5${stamp}@creator.dev`);
    await m.click("text=Continue with email");
    await m.click("text=Dev mode");
    await m.waitForURL((u) => !u.pathname.startsWith("/signup"));
    await m.goto(BASE + `/clips/${cid}?tab=dub`);
    await m.waitForSelector('[data-testid="dub-result"]', { timeout: 30000 });
    await m.waitForTimeout(800);
    await shot(m, "x06-phone-dub");
  });

  await browser.close();
  console.log(errors.length ? "ERRORS\n" + errors.join("\n") : "V5 JOURNEYS OK");
  process.exit(errors.length ? 1 : 0);
})();
