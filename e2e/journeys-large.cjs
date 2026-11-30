// Tablet + desktop journeys (agency power user and a creator on iPad).
// Usage: node e2e/journeys-large.cjs <out_dir> <sample.mp4> [base_url]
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
  await page.waitForSelector("text=Continue with email");
  await page.fill('input[placeholder="Your name"]', name);
  await page.fill("input[type=email]", email);
  await page.click("text=Continue with email");
  await page.click("text=Dev mode");
  await page.waitForURL((u) => !u.pathname.startsWith("/signup"), { timeout: 15000 });
}

(async () => {
  const browser = await chromium.launch();

  // ---------------- agency on a 1440 desktop
  const dc = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
  const d = await dc.newPage();
  current = d;
  watch(d, "desktop");
  let pid = "";
  await step("agency setup (onboarding, agency plan, client, teammate)", async () => {
    await signup(d, `pro${stamp}@agency.dev`, "Meera Agency");
    await d.click("text=Agency / team");
    await d.fill('input[placeholder^="Agency name"]', "Bright Studio");
    await d.click("text=Continue");
    await d.click("text=Continue");
    await d.click("text=Let's make clips");
    await d.waitForURL(/\/clients/);
    await d.waitForTimeout(500);
    await d.keyboard.press("Escape");
    await d.goto(BASE + "/pricing");
    await d.click('button:has-text("Get Agency")');
    await d.waitForSelector("text=Plan activated");
    await d.goto(BASE + "/clients");
    await d.click("text=Add client");
    await d.fill('input[placeholder="Client / brand name"]', "Nimbus Tea");
    await d.click("text=Save client");
    await d.waitForSelector("text=Review link");
  });
  await step("upload two videos", async () => {
    for (let i = 0; i < 2; i++) {
      await d.goto(BASE + "/");
      await d.waitForSelector("text=Get clips in 1 click");
      await d.setInputFiles("input[type=file]", SAMPLE);
      await d.selectOption('select[aria-label="Client"]', { label: "Nimbus Tea" });
      await d.click("text=Get clips in 1 click");
      await d.waitForURL(/\/projects\//, { timeout: 60000 });
    }
    pid = d.url().split("/projects/")[1];
    await d.waitForSelector("text=Export", { timeout: 120000 });
  });
  await step("table view: shift-select, bulk status/assign, drawer", async () => {
    await d.goto(BASE + `/projects/${pid}`);
    await d.waitForSelector("table");
    const boxes = d.locator("tbody tr td:first-child");
    await boxes.nth(0).click();
    await boxes.nth(1).click({ modifiers: ["Shift"] });
    await d.waitForSelector("text=2 selected");
    await d.click('button:has-text("Status")');
    await d.click('button:has-text("In review")');
    await d.waitForSelector("text=Updated 2 clips");
    await d.click('button:has-text("Assign")');
    await d.click('div[role="dialog"], .min-w-56 >> text=Meera Agency').catch(() => d.locator(".min-w-56 button").first().click());
    await d.waitForTimeout(500);
    await d.locator("tbody tr").nth(0).click();
    await d.waitForSelector("aside >> text=Why this clip");
    await d.waitForTimeout(600);
    await shot(d, "d01-project-table-drawer");
  });
  await step("bulk schedule", async () => {
    await d.click('aside [aria-label="Close"]');
    await d.keyboard.press("Control+a");
    await d.waitForSelector("text=selected");
    await d.click('button:has-text("Schedule")');
    await d.waitForSelector("text=Posts per day");
    await d.waitForTimeout(400);
    await shot(d, "d02-bulk-schedule");
    await d.click('button:has-text("Schedule ") >> nth=-1');
    await d.waitForSelector("text=/Scheduled \\d+ posts/", { timeout: 10000 });
  });
  await step("dashboard home", async () => {
    await d.goto(BASE + "/");
    await d.waitForSelector("text=Review queue");
    await d.waitForTimeout(900);
    await shot(d, "d03-dashboard");
  });
  await step("command palette + shortcuts help", async () => {
    await d.keyboard.press("Control+k");
    await d.waitForSelector('input[placeholder^="Search projects"]');
    await d.keyboard.type("cal");
    await d.waitForTimeout(300);
    await shot(d, "d04-command-palette");
    await d.keyboard.press("Enter");
    await d.waitForURL(/\/calendar/);
    await d.keyboard.press("?");
    await d.waitForSelector("text=Keyboard shortcuts");
    await shot(d, "d05-shortcuts");
    await d.keyboard.press("Escape");
  });
  await step("calendar month + drag to reschedule", async () => {
    await d.click('button:has-text("Month")');
    await d.waitForTimeout(600);
    const chip = d.locator('a[href^="/post/"][draggable="true"]').first();
    const cells = d.locator(".grid-cols-7 > div.depth");
    const n = await cells.count();
    await chip.dragTo(cells.nth(Math.min(n - 1, 20)));
    await d.waitForTimeout(800);
    await shot(d, "d06-calendar-month");
  });
  await step("pro editor: transcript, timeline, keyboard", async () => {
    await d.goto(BASE + `/projects/${pid}`);
    await d.waitForSelector("table");
    const href = await d.locator('tbody tr').first().evaluate(() => null);
    void href;
    await d.locator("tbody tr").first().click();
    await d.click('aside button:has-text("Editor")');
    await d.waitForSelector("text=Transcript");
    await d.keyboard.press(" ");
    await d.waitForTimeout(1500);
    await d.keyboard.press(" ");
    const words = d.locator("[data-w]");
    await words.nth(8).click();
    await words.nth(11).click({ modifiers: ["Shift"] });
    await d.waitForSelector("text=Cut (4 words)");
    await d.keyboard.press("Delete");
    await d.waitForTimeout(1200);
    await shot(d, "d07-pro-editor");
  });
  await step("board with assignees", async () => {
    await d.goto(BASE + "/board");
    await d.waitForSelector("text=My tasks");
    await d.waitForTimeout(600);
    await shot(d, "d08-board");
  });
  await step("collapsed sidebar", async () => {
    await d.goto(BASE + "/");
    await d.click('button[title="Collapse sidebar"]');
    await d.waitForTimeout(500);
    await shot(d, "d09-collapsed");
  });
  await dc.close();

  // ---------------- 1920 wide, dark
  await step("1920 dark dashboard", async () => {
    const wc = await browser.newContext({ viewport: { width: 1920, height: 1080 }, colorScheme: "dark" });
    const w = await wc.newPage();
    current = w;
    watch(w, "wide");
    await signup(w, `wide${stamp}@creator.dev`, "Kabir");
    await w.waitForSelector("text=How will you use");
    await w.keyboard.press("Escape");
    await w.waitForSelector("text=Get clips in 1 click");
    await w.setInputFiles("input[type=file]", SAMPLE);
    await w.click("text=Get clips in 1 click");
    await w.waitForURL(/\/projects\//, { timeout: 60000 });
    await w.waitForSelector("table", { timeout: 120000 });
    await w.waitForTimeout(700);
    await shot(w, "w01-project-1920-dark");
    await w.goto(BASE + "/");
    await w.waitForSelector("text=Overview");
    await w.waitForTimeout(900);
    await shot(w, "w02-home-1920-dark");
    await wc.close();
  });

  // ---------------- iPad portrait + landscape (creator)
  await step("iPad portrait: rail, home, project, editor", async () => {
    const tc = await browser.newContext({ ...devices["iPad Pro 11"], colorScheme: "light" });
    const t = await tc.newPage();
    current = t;
    watch(t, "ipad");
    await signup(t, `ipad${stamp}@creator.dev`, "Tara");
    await t.click("text=Continue");
    await t.click("text=Continue");
    await t.click("text=Let's make clips");
    await t.waitForSelector("text=Get clips in 1 click");
    await t.setInputFiles("input[type=file]", SAMPLE);
    await t.click("text=Get clips in 1 click");
    await t.waitForURL(/\/projects\//, { timeout: 60000 });
    await t.waitForSelector("text=Export", { timeout: 120000 });
    await t.waitForTimeout(700);
    await shot(t, "t01-ipad-project");
    await t.goto(BASE + "/");
    await t.waitForSelector("text=Overview");
    await t.waitForTimeout(800);
    await shot(t, "t02-ipad-home");
    await t.goBack();
    await t.goto(t.url());
    await t.click('a[href^="/clips/"] >> nth=0').catch(async () => { await t.click('button:has-text("Edit") >> nth=0'); });
    await t.waitForSelector("video", { timeout: 20000 });
    await t.waitForTimeout(1000);
    await shot(t, "t03-ipad-editor-portrait");
    await t.setViewportSize({ width: 1194, height: 834 });
    await t.waitForTimeout(800);
    await shot(t, "t04-ipad-editor-landscape");
    await tc.close();
  });

  await browser.close();
  console.log(errors.length ? "ERRORS\n" + errors.join("\n") : "LARGE JOURNEYS OK");
  process.exit(errors.length ? 1 : 0);
})();
