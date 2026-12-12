/**
 * Moments → Videos: desktop layout + double-tap seek feedback.
 *
 * Two behaviours that are easy to undo by accident:
 *
 *  1. WIDE LAYOUT. On a laptop the feed used to sit inside the 380px chat
 *     sidebar while a 1060px "Select a conversation" placeholder filled the
 *     rest of the screen. body.nexa-wide-videos (toggled by
 *     syncWideVideosMode()) lifts the Moments pane out to fill the area to the
 *     right of a narrow tab rail.
 *
 *     Three things make that work and all three are asserted here, because
 *     each one silently breaks the layout on its own:
 *       - .sidebar must drop `will-change: transform` (an ancestor with
 *         will-change is a containing block for fixed children, so the pane
 *         stays trapped in the rail),
 *       - .tab-pane's `width: 100%` must be overridden with `width: auto`
 *         (100% resolves against the VIEWPORT for a fixed box, so the pane ran
 *         off the right edge),
 *       - .tab-pane.active's entrance animation must be disabled (a finished
 *         transform animation with fill-mode `both` also traps fixed children).
 *
 *  2. SEEK FEEDBACK. A double-tap on the left/right third seeks 10s and shows
 *     a badge: chevron burst on the tapped side, "+10s"/"−10s", and the
 *     resulting "1:23 / 3:40" position. The old version was a bare "10s" pill.
 *
 * Run: node tests/videos-desktop-seek.test.js
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8").replace(/\r\n/g, "\n");

const VIDEOS_CSS = read("nexa-videos.css");
const VIDEOS_JS = read("nexa-videos.js");
const DASH_CSS = read("dashboard.css");
const APP_JS = read("app-main.js");

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); pass++; }
  catch (e) { fail++; console.log(`  \u2717 ${name}\n    ${e.message}`); }
}
function ok(v, msg) { if (!v) throw new Error(msg || "expected truthy"); }

// Pull the `body.nexa-wide-videos` block out of dashboard.css so assertions run
// against the real declarations rather than a copy.
function wideBlock(selector) {
  const re = new RegExp(selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*\\{([^}]*)\\}", "g");
  const out = [];
  let m;
  while ((m = re.exec(DASH_CSS))) out.push(m[1]);
  return out;
}

// Extract a top-level function body by brace matching (mirrors the other suites).
function fnBody(src, name) {
  const i = src.indexOf("function " + name + "(");
  ok(i !== -1, `${name}() not found`);
  let d = 0, started = false;
  for (let j = i; j < src.length; j++) {
    if (src[j] === "{") { d++; started = true; }
    else if (src[j] === "}") { d--; if (started && d === 0) return src.slice(i, j + 1); }
  }
  throw new Error(`${name}() body unbalanced`);
}

console.log("\n── Desktop: the wide-videos class is driven from switchTab ──");

t("syncWideVideosMode exists and is called from switchTab", () => {
  const body = fnBody(APP_JS, "switchTab");
  ok(/syncWideVideosMode\s*\(/.test(body), "switchTab must call syncWideVideosMode(tabName)");
  ok(/function syncWideVideosMode/.test(APP_JS), "syncWideVideosMode() is missing");
});

t("wide mode is gated on the Stories tab AND the desktop breakpoint", () => {
  const body = fnBody(APP_JS, "syncWideVideosMode");
  ok(/stories/.test(body), "must only apply on the stories tab");
  ok(/innerWidth\s*>=\s*1024/.test(body), "must only apply at >= 1024px");
  ok(/nexa-wide-videos/.test(body), "must toggle the nexa-wide-videos class");
});

t("crossing the breakpoint re-evaluates the class", () => {
  ok(/addEventListener\(\s*['"]resize['"]/.test(APP_JS),
     "a resize listener is required or the class sticks from the last tab switch");
});

console.log("\n── Desktop: the CSS that actually makes it work ──");

t("the sidebar drops will-change so fixed children can escape it", () => {
  const blocks = wideBlock("body.nexa-wide-videos .sidebar");
  ok(blocks.length, "body.nexa-wide-videos .sidebar rule missing");
  ok(blocks.some(b => /will-change:\s*auto/.test(b)),
     "without will-change:auto the fixed pane is trapped inside the rail");
});

t("the stories pane is lifted out with fixed positioning", () => {
  const blocks = wideBlock("body.nexa-wide-videos #tabPaneStories");
  ok(blocks.length, "body.nexa-wide-videos #tabPaneStories rule missing");
  const b = blocks.join("\n");
  ok(/position:\s*fixed/.test(b), "pane must be position:fixed");
  ok(/left:\s*var\(--nv-side\)/.test(b), "pane must start at the sidebar width");
  ok(/right:\s*0/.test(b), "pane must extend to the right edge");
});

t("the pane overrides .tab-pane's width:100% (which would size to the viewport)", () => {
  const b = wideBlock("body.nexa-wide-videos #tabPaneStories").join("\n");
  ok(/width:\s*auto/.test(b),
     "width:100% on a fixed box resolves against the viewport and overflows the screen");
});

t("the pane's entrance animation is disabled (a finished transform traps fixed children)", () => {
  const b = wideBlock("body.nexa-wide-videos #tabPaneStories").join("\n");
  ok(/animation:\s*none/.test(b),
     "nexaPaneIn uses fill-mode both; the finished transform would re-trap the fixed pane");
});

t("the chat pane is hidden and the feed is a centred column", () => {
  const chat = wideBlock("body.nexa-wide-videos .chat").join("\n");
  ok(/display:\s*none/.test(chat), "the chat placeholder must be hidden");
  const card = wideBlock("body.nexa-wide-videos #momentsVideosView").join("\n");
  ok(/max-width:\s*var\(--nv-col\)/.test(card), "the feed must be capped to a readable column");
  ok(/margin:[^;]*auto/.test(card), "the feed must be horizontally centred");
  ok(/border-radius/.test(card), "the wide card needs rounded corners to read as media on a page");
});

t("the tab rail stacks its buttons so all tabs stay reachable", () => {
  const b = wideBlock("body.nexa-wide-videos .sidebar-tab-switcher").join("\n");
  ok(/flex-direction:\s*column/.test(b), "a narrow rail needs the tabs stacked");
});

t("the native APK keeps the full-bleed phone feed", () => {
  ok(/html\.nexa-native body\.nexa-wide-videos #tabPaneStories/.test(DASH_CSS),
     "the wide layout must be neutralised inside the APK shell");
  const b = wideBlock("html.nexa-native body.nexa-wide-videos #tabPaneStories").join("\n");
  ok(/position:\s*static/.test(b), "the APK must keep the pane in normal flow");
});

console.log("\n── Seek: the badge shows direction, amount and position ──");

t("showSeekPill builds a chevron burst, an amount and a clock", () => {
  const body = fnBody(VIDEOS_JS, "showSeekPill");
  ok(/nv-seek-chev/.test(body), "chevron burst markup missing");
  ok(/nv-seek-amt/.test(body), "amount node missing");
  ok(/nv-seek-at/.test(body), "clock node missing");
  ok(/<svg/.test(body), "chevrons must be real SVG strokes, not emoji");
});

t("the badge reports the resulting position and total", () => {
  const body = fnBody(VIDEOS_JS, "showSeekPill");
  ok(/seekClock\(video\.currentTime\)/.test(body), "must show where you landed");
  ok(/seekClock\(video\.duration\)/.test(body), "must show the total duration");
  ok(/isFinite\(video\.duration\)/.test(body), "must not print NaN for an unloaded video");
});

t("the badge mirrors to the side that was tapped", () => {
  const body = fnBody(VIDEOS_JS, "showSeekPill");
  ok(/nv-seek-pill-l/.test(body), "rewind must get its own class for side-anchoring");
  ok(/delta\s*<\s*0/.test(body), "direction must come from the delta sign");
});

t("repeated taps replay the burst instead of stalling it", () => {
  const body = fnBody(VIDEOS_JS, "showSeekPill");
  ok(/classList\.remove\(\s*['"]show['"]\s*\)/.test(body), "must clear .show before re-adding");
  ok(/void\s+pill\.offsetWidth/.test(body), "needs a reflow so the animation restarts");
});

console.log("\n── Seek: the clock formatter ──");

const sandbox = {};
vm.createContext(sandbox);
vm.runInContext(fnBody(VIDEOS_JS, "seekClock"), sandbox);
const seekClock = sandbox.seekClock;

t("formats m:ss", () => {
  ok(seekClock(0) === "0:00", `0 -> ${seekClock(0)}`);
  ok(seekClock(9) === "0:09", `9 -> ${seekClock(9)}`);
  ok(seekClock(73) === "1:13", `73 -> ${seekClock(73)}`);
  ok(seekClock(220) === "3:40", `220 -> ${seekClock(220)}`);
});

t("formats h:mm:ss past an hour", () => {
  ok(seekClock(3661) === "1:01:01", `3661 -> ${seekClock(3661)}`);
  ok(seekClock(7200) === "2:00:00", `7200 -> ${seekClock(7200)}`);
});

t("never prints a negative or NaN clock", () => {
  ok(seekClock(-5) === "0:00", `-5 -> ${seekClock(-5)}`);
  ok(seekClock(NaN) === "0:00", `NaN -> ${seekClock(NaN)}`);
  ok(seekClock(undefined) === "0:00", `undefined -> ${seekClock(undefined)}`);
});

console.log("\n── Seek: CSS ──");

t("the badge is a glass card anchored to the tapped side", () => {
  const base = VIDEOS_CSS.match(/\.nv-seek-pill\s*\{[^}]*\}/);
  ok(base, ".nv-seek-pill rule missing");
  ok(/backdrop-filter:\s*blur/.test(base[0]), "the badge should sit on a blurred glass surface");
  ok(/pointer-events:\s*none/.test(base[0]), "the badge must never eat taps");
});
t("the rewind variant mirrors the anchor", () => {
  ok(/\.nv-seek-pill\.nv-seek-pill-l\s*\{[^}]*left:\s*72%/.test(VIDEOS_CSS),
     "the rewind badge must anchor to the other side");
});

t("the chevrons animate, and honour reduced motion", () => {
  ok(/@keyframes\s+nvChevFlash/.test(VIDEOS_CSS), "nvChevFlash keyframes missing");
  const rm = VIDEOS_CSS.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?nv-seek-chev[\s\S]*?\}/);
  ok(rm, "the chevron animation needs a reduced-motion guard");
});

console.log("\n── Line endings ──");

t("edited files keep CRLF", () => {
  ["nexa-videos.css", "nexa-videos.js", "dashboard.css", "app-main.js"].forEach((f) => {
    const raw = fs.readFileSync(path.join(ROOT, f), "utf8");
    const crlf = (raw.match(/\r\n/g) || []).length;
    const lf = (raw.match(/\n/g) || []).length;
    ok(crlf > 0 && crlf === lf, `${f}: mixed line endings (${crlf} CRLF / ${lf} LF)`);
  });
});

console.log(`\n${fail === 0 ? "\u2713 PASSED" : "\u2717 FAILED"} — ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
