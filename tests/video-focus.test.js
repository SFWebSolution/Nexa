/**
 * Video "focus / theater" mode is REMOVED. This suite guards the removal.
 *
 * Why it went: the mode existed to give a video the whole Moments pane by
 * hiding the stories rail and both headers. The video feed is now a SUB-PAGE
 * of Home, and the sub-page already owns the whole pane - the rail and the
 * Home list are display:none while it is open. Measured before removing:
 * 0px width gained on a phone and 0px width / 10px height on a desktop, and
 * the rail it tried to hide was no longer a child of #tabPaneStories, so the
 * rule could not even match. A control that does nothing is worse than no
 * control: it takes a tap and returns nothing.
 *
 * Run: node tests/video-focus.test.js
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const VIDEOS_JS = read("nexa-videos.js");
const VIDEOS_CSS = read("nexa-videos.css");
const DASH_CSS = read("dashboard.css");
const DASH_HTML = read("dashboard.html");
const APP_JS = read("app-main.js");

let passed = 0, failed = 0;
const fails = [];
function ok(name, cond, detail) {
  if (cond) passed++;
  else { failed++; fails.push(name + (detail ? " — " + detail : "")); }
}

// ── 1. No trace of the mode anywhere ──────────────────────────────────────
{
  const files = {
    "nexa-videos.js": VIDEOS_JS,
    "nexa-videos.css": VIDEOS_CSS,
    "dashboard.css": DASH_CSS,
    "dashboard.html": DASH_HTML,
    "app-main.js": APP_JS,
  };
  Object.keys(files).forEach((f) => {
    ok(f + " has no .nv-focus styles/markup", !/nv-focus\b/.test(files[f]));
    ok(f + " has no .nv-focused state", !/nv-focused/.test(files[f]));
    ok(f + " has no nvFocusBtn", !/nvFocusBtn/.test(files[f]));
  });
  ok("no toggleFocus/exitFocus/setFocus left in nexa-videos.js",
     !/toggleFocus|exitFocus|setFocus/.test(VIDEOS_JS));
  ok("no focused state flag left", !/focused\s*:/.test(VIDEOS_JS));
  ok("no global export left", !/nexaVideosToggleFocus/.test(VIDEOS_JS));
  ok("no Escape handler left", !/__nvFocusKeyBound/.test(VIDEOS_JS));
  ok("no orphaned empty media query left",
     !/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{\s*\}/.test(VIDEOS_CSS));
}

// ── 2. The reason it was dead cannot silently come back ───────────────────
{
  // The mode hid `> .moments-rail`, `> .moments-head` and `> .moments-feed-head`
  // as DIRECT children of #tabPaneStories. None of those is true any more: the
  // rail moved inside .home-pane and the two headers were deleted. If someone
  // re-adds a pane-level "hide the chrome" mode, these assertions explain why
  // it will not match.
  ok("no .moments-head in the dashboard (the selector's target is gone)",
     !/class="moments-head"/.test(DASH_HTML));
  ok("no .moments-feed-head in the dashboard",
     !/class="moments-feed-head"/.test(DASH_HTML));
  ok("the stories rail is no longer a direct child of the pane",
     /home-pane[\s\S]*?id="momentsRail"/.test(DASH_HTML));
}

// ── 3. The sub-page already gives the feed the whole pane ─────────────────
{
  ok("the Home list hides while the feed is open",
     /videos-open[\s\S]{0,120}home-pane[\s\S]{0,80}display:\s*none/.test(DASH_CSS) ||
     /\.videos-open\s+\.home-pane[^{]*\{[^}]*display:\s*none/.test(DASH_CSS));
}

// ── 4. The sound control survives, and nothing competes with it ───────────
{
  ok("sound button is still styled", /\.nv-sound\s*\{/.test(VIDEOS_CSS));
  ok("sound button sits at the top-right",
     /\.nv-sound\s*\{[^}]*top:\s*14px[^}]*right:\s*14px/.test(VIDEOS_CSS));
  ok("sound button is still in the shell", /nvSoundBtn/.test(VIDEOS_JS));
  ok("phone rule keeps the sound control tappable",
     /@media\s*\(max-width:\s*480px\)[\s\S]{0,120}\.nv-sound\s*\{[^}]*width:\s*38px/.test(VIDEOS_CSS));
}

// ── 5. Not the Fullscreen API (still true after the removal) ──────────────
{
  ok("no requestFullscreen", VIDEOS_JS.indexOf("requestFullscreen") === -1);
  ok("no exitFullscreen", VIDEOS_JS.indexOf("exitFullscreen") === -1);
}

// ── 6. Line endings ───────────────────────────────────────────────────────
{
  ["nexa-videos.js", "nexa-videos.css", "dashboard.css", "dashboard.html", "app-main.js"].forEach((f) => {
    const raw = fs.readFileSync(path.join(ROOT, f));
    ok(f + " keeps CRLF", (raw.toString().match(/(?<!\r)\n/g) || []).length === 0);
  });
}

if (failed) {
  console.log("✗ FAILED — " + passed + " passed, " + failed + " failed");
  fails.forEach((f) => console.log("   ✗ " + f));
  process.exit(1);
}
console.log("✓ PASSED — " + passed + " passed, 0 failed");
