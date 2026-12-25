#!/usr/bin/env node
/* Drives preview.html in a real Chromium and asserts the guest preview works:
   every section renders, the video actually plays, and every real action raises
   the sign-in prompt instead of doing anything.

   Run: node tests/preview.test.js   (needs playwright) */
const http = require("http");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
let chromium;
try { ({ chromium } = require("playwright")); }
catch (e) { ({ chromium } = require(path.join("/tmp/node_modules", "playwright"))); }

const PORT = 12401;

const MIME = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg",
  ".mp4": "video/mp4", ".svg": "image/svg+xml"
};

function serve() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const url = decodeURIComponent(req.url.split("?")[0]);
      const file = path.join(ROOT, url === "/" ? "/index.html" : url);
      if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404); return res.end("not found");
      }
      res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream" });
      fs.createReadStream(file).pipe(res);
    });
    srv.listen(PORT, () => resolve(srv));
  });
}

let pass = 0, fail = 0;
function ok(cond, label) {
  if (cond) { pass++; console.log("  \u2713 " + label); }
  else { fail++; console.log("  \u2717 FAIL: " + label); }
}

(async () => {
  const srv = await serve();
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

  const consoleErrors = [];
  page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
  page.on("pageerror", (e) => consoleErrors.push("pageerror: " + e.message));

  await page.goto("http://localhost:" + PORT + "/preview.html", { waitUntil: "load" });
  await page.waitForTimeout(1500);

  /* ── 1. Structure ───────────────────────────────────────────────────── */
  ok(await page.locator(".sidebar").count() === 1, "sidebar renders");
  ok(await page.locator("#chatArea").count() === 1, "chat pane renders");
  ok(await page.locator(".nx-brand-word").innerText() === "Nexa", "brand header shows Nexa");
  ok(await page.locator(".moments-rail-item").count() === 5, "stories rail has 5 entries");
  ok(await page.locator("#pvUsers .user-item").count() === 5, "chat list has 5 conversations");
  ok(await page.locator("#pvConnect .pv-person").count() === 4, "Connect tab lists people");
  ok(await page.locator("#pvCommunity .pv-person").count() === 4, "Community tab lists groups/channels");
  ok(await page.locator("#pvMessages .msg").count() >= 5, "chat shows message bubbles");
  ok(await page.locator("#pvMessages .pv-photo img").count() === 1, "chat shows a photo message");

  /* ── 2. Tabs ────────────────────────────────────────────────────────── */
  await page.click('.s-tab-btn[data-pane="chats"]');
  await page.waitForTimeout(250);
  ok(await page.locator('.tab-pane[data-pane="chats"]').isVisible(), "Chats tab opens");
  ok(!(await page.locator('.tab-pane[data-pane="stories"]').isVisible()), "Home tab hides");

  await page.click('.s-tab-btn[data-pane="connect"]');
  await page.waitForTimeout(250);
  ok(await page.locator('.tab-pane[data-pane="connect"]').isVisible(), "Connect tab opens");

  await page.click('.s-tab-btn[data-pane="settings"]');
  await page.waitForTimeout(250);
  ok(await page.locator('.tab-pane[data-pane="settings"] .settings-row').count() === 4,
     "Settings tab lists rows");

  /* ── 3. Videos: the feed opens full width and really plays ──────────── */
  await page.click('.s-tab-btn[data-pane="stories"]');
  await page.waitForTimeout(200);

  // The Home card is a poster that opens the feed — it must not be a video
  // element itself (that was the postage-stamp problem).
  ok(await page.locator("#pvVideosPage").isVisible() === false, "videos feed starts closed");
  await page.click(".pv-reel-card");
  await page.waitForTimeout(500);
  ok(await page.locator("#pvVideosPage").isVisible(), "tapping the video card opens the feed");
  ok(await page.evaluate(() => document.body.getAttribute("data-videos") === "1"),
     "feed marks the page as watching");

  const vid = await page.evaluate(() => {
    const v = document.getElementById("pvReel");
    const b = v.getBoundingClientRect();
    return {
      exists: !!v, readyState: v.readyState, duration: v.duration,
      w: Math.round(b.width), h: Math.round(b.height), src: v.getAttribute("src")
    };
  });
  ok(vid.exists, "video element present");
  ok(vid.readyState >= 2, "video loaded metadata+ (readyState=" + vid.readyState + ")");
  ok(vid.duration > 0, "video has a real duration (" + (vid.duration || 0).toFixed(1) + "s)");
  ok(vid.w >= 300 && vid.h >= 300,
     "video fills a real stage (" + vid.w + "x" + vid.h + ")");

  await page.waitForTimeout(1600);
  const advanced = await page.evaluate(() => document.getElementById("pvReel").currentTime);
  ok(advanced > 0.2, "video is actually playing (t=" + advanced.toFixed(2) + "s)");

  await page.evaluate(() => window.nxToggleReel());
  await page.waitForTimeout(200);
  ok(await page.evaluate(() => document.getElementById("pvReel").paused), "play/pause control pauses");

  // Back button returns to Home.
  await page.click(".pv-videos-back");
  await page.waitForTimeout(300);
  ok(!(await page.locator("#pvVideosPage").isVisible()), "back button closes the feed");
  ok(await page.locator('.tab-pane[data-pane="stories"]').isVisible(), "back returns to Home");

  /* ── 4. Every real action raises the sign-in prompt ─────────────────── */
  const promptOpen = () => page.evaluate(() =>
    document.getElementById("pvPrompt").classList.contains("open"));

  ok(!(await promptOpen()), "prompt starts closed");

  await page.click('.s-tab-btn[data-pane="chats"]');
  await page.waitForTimeout(200);
  await page.click("#pvUsers .user-item");
  await page.waitForTimeout(250);
  ok(await promptOpen(), "tapping a conversation asks you to log in");
  const promptTitle = await page.locator("#pvPromptTitle").innerText();
  ok(/log in/i.test(promptTitle), "prompt says to log in (" + promptTitle + ")");

  await page.click(".pv-prompt-dismiss");
  await page.waitForTimeout(250);
  ok(!(await promptOpen()), "dismiss returns to the preview");

  await page.click('.s-tab-btn[data-pane="connect"]');
  await page.waitForTimeout(200);
  await page.click("#pvConnect .pv-person-act");
  await page.waitForTimeout(250);
  ok(await promptOpen(), "Connect action asks you to log in");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
  ok(!(await promptOpen()), "Escape closes the prompt");

  await page.click('.s-tab-btn[data-pane="chats"]');
  await page.waitForTimeout(200);
  await page.click("#pvComposer");
  await page.waitForTimeout(250);
  ok(await promptOpen(), "tapping the composer asks you to log in");
  await page.click(".pv-prompt-dismiss");
  await page.waitForTimeout(200);

  /* ── 5. The gate never actually sends/creates anything ──────────────── */
  const typed = await page.evaluate(() => {
    const ta = document.getElementById("pvComposer");
    return { value: ta.value, readOnly: ta.readOnly };
  });
  ok(typed.value === "", "composer never accepts text");
  ok(typed.readOnly === true, "composer is read-only");

  /* ── 6. Banner links point at the real auth pages ───────────────────── */
  const hrefs = await page.evaluate(() =>
    Array.from(document.querySelectorAll(".pv-banner a")).map(a => a.getAttribute("href")));
  ok(hrefs.includes("login.html") && hrefs.includes("signup.html"),
     "banner links to login and signup");
  const promptHrefs = await page.evaluate(() =>
    Array.from(document.querySelectorAll("#pvPrompt a")).map(a => a.getAttribute("href")));
  ok(promptHrefs.includes("login.html") && promptHrefs.includes("signup.html"),
     "prompt links to login and signup");

  /* ── 7. No Firebase, no real data ───────────────────────────────────── */
  const scripts = await page.evaluate(() =>
    Array.from(document.querySelectorAll("script[src]")).map(s => s.getAttribute("src")));
  ok(!scripts.some(s => /firebase/i.test(s)), "preview loads no Firebase SDK");
  ok(await page.evaluate(() => typeof window.firebase === "undefined"), "no firebase global");
  ok(await page.evaluate(() => typeof window.db === "undefined"), "no Firestore handle");

  /* ── 8. No console errors ───────────────────────────────────────────── */
  const realErrors = consoleErrors.filter(e =>
    !/favicon|net::ERR|Failed to load resource|404/i.test(e));
  ok(realErrors.length === 0, "no console errors" + (realErrors.length ? ": " + realErrors.join(" | ") : ""));

  /* ── 9. Phone layout ────────────────────────────────────────────────── */
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(400);
  ok(await page.locator("#pvMobileNav").isVisible(), "mobile bottom nav visible on a phone");
  const overflow = await page.evaluate(() =>
    document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok(overflow <= 1, "no horizontal overflow on a phone (over=" + overflow + "px)");

  await browser.close();
  srv.close();

  console.log("\n" + (fail === 0 ? "\u2713 PASSED" : "\u2717 FAILED") +
              " \u2014 " + pass + " passed, " + fail + " failed");
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
