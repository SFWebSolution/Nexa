/* Splash / boot invariants.
   The bug these lock down: 'paint' was declared in NEXA_BOOT_STEPS but no
   nexaBootStep('paint') call existed anywhere, so the milestone total capped at
   96, nexaBootFinish() never ran, and EVERY app open sat on the splash for the
   full 8s safety timeout. Nothing failed — it just felt slow. These checks make
   that class of bug impossible to reintroduce silently. */
const fs = require("fs");
const vm = require("vm");
const path = require("path");

const APP_RAW = fs.readFileSync(path.join(__dirname, "..", "app-main.js"), "utf8");

/* Strip comments before scanning for calls. A comment that merely MENTIONS
   nexaBootStep('paint') would otherwise satisfy the check — which is exactly
   how a missing call slipped past review the first time. */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}
const APP = stripComments(APP_RAW);
const HTML = fs.readFileSync(path.join(__dirname, "..", "dashboard.html"), "utf8");
const CSS = fs.readFileSync(path.join(__dirname, "..", "dashboard.css"), "utf8");

let pass = 0, fail = 0;
const ok = (n, c, e) => {
  if (c) { pass++; console.log("  \u2713 " + n); }
  else { fail++; console.log("  \u2717 " + n + (e ? " \u2014 " + e : "")); }
};

function stepsTable() {
  const m = APP.match(/const NEXA_BOOT_STEPS = \{([\s\S]*?)\n\};/);
  if (!m) return null;
  const body = m[1].replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  const out = {};
  body.replace(/(\w+)\s*:\s*(\d+)/g, (_, k, v) => { out[k] = Number(v); });
  return out;
}

console.log("1) every declared boot step is actually fired");
{
  const steps = stepsTable();
  ok("the steps table is present", !!steps);
  const never = Object.keys(steps).filter(
    (k) => !new RegExp("nexaBootStep\\(['\"]" + k + "['\"]\\)").test(APP)
  );
  ok("no declared step is orphaned", never.length === 0, never.join(", "));
  // 'paint' specifically was the orphan that caused the 8s stall.
  ok("'paint' is fired", /nexaBootStep\(['"]paint['"]\)/.test(APP));
}

console.log("\n2) the weights add up to the completion total");
{
  const steps = stepsTable();
  const sum = Object.values(steps).reduce((a, b) => a + b, 0);
  const total = Number((APP.match(/const NEXA_BOOT_TOTAL = (\d+)/) || [])[1]);
  ok("a completion total is declared", Number.isFinite(total), String(total));
  ok("the weights sum to that total", sum === total, sum + " vs " + total);
  ok("the total is 100", total === 100, String(total));
}

console.log("\n3) completing every step reveals the app (no safety timeout needed)");
{
  // Pull in the real boot machinery, starting before the steps table so the
  // splash flag declaration is included too.
  // Use the RAW source here: stripComments() is a line-based heuristic and
  // would corrupt regex literals that contain //.
  const start = APP_RAW.indexOf("let _nexaSplashShown = false;");
  const end = APP_RAW.indexOf("/* Play the send button's \"sent\" pulse once");
  let code = APP_RAW.slice(start, end);
  // Drop the IIFE safety timer: it would fire a real setTimeout in the test.
  code = code.replace(/\(function \(\) \{[\s\S]*?\}\)\(\);/, "");

  // revealNexaApp() lives inside the extracted slice, so it can't be stubbed.
  // The reveal signal we assert on is the splash flag it sets.
  const ctx = {
    console, Set, Math, String, Number, Object,
    document: { getElementById: () => null },
    requestAnimationFrame: () => {},
    setTimeout: () => {},
    // The boot code reads window.performance.now() to stamp the reveal. Without
    // a window stub this threw ReferenceError and took the whole suite down,
    // which is why this file looked permanently red.
    window: { performance: { now: () => Date.now() } },
  };
  vm.createContext(ctx);
  vm.runInContext(
    code + "\n;globalThis.__t = { nexaBootStep, nexaBootPct, shown: () => _nexaSplashShown };",
    ctx
  );

  const steps = stepsTable();
  const keys = Object.keys(steps);

  // One step short of the full set must NOT reveal.
  keys.slice(0, -1).forEach((k) => ctx.__t.nexaBootStep(k));
  ok("a partial boot does not reveal the app", ctx.__t.shown() === false);
  ok("a partial boot is below 100", ctx.__t.nexaBootPct() < 100, String(ctx.__t.nexaBootPct()));

  // The final step completes the total and reveals.
  ctx.__t.nexaBootStep(keys[keys.length - 1]);
  ok("the app is revealed once every step completes", ctx.__t.shown() === true);
  ok("progress reaches 100", ctx.__t.nexaBootPct() === 100, String(ctx.__t.nexaBootPct()));
}

console.log("\n4) the splash no longer shows a percentage");
{
  ok("no percentage element in the markup", !/id="nexaSplashPct"/.test(HTML));
  ok("no progress bar element in the markup", !/id="nexaSplashBarFill"/.test(HTML));
  ok("no percentage element is written by JS", !/nexaSplashPct/.test(APP));
  ok("no bar fill is written by JS", !/nexaSplashBarFill/.test(APP));
  ok("the dead CSS rules are gone", !/\.nexa-splash-bar-fill/.test(CSS));
}

console.log("\n5) the orb loader is present and animated");
{
  // The composition: aurora wash, two gyroscopic arcs, two satellites, a core.
  ok("the aurora backdrop is in the markup", /class="nexa-splash-aurora"/.test(HTML));
  ok("three aurora blobs drift", (HTML.match(/nexa-splash-blob--\d/g) || []).length >= 3);
  ok("the orb is in the markup", /class="nexa-splash-orb"/.test(HTML));
  const splashMarkup = HTML.slice(HTML.indexOf('<div class="nexa-splash" id="nexaSplash"'),
                                 HTML.indexOf('<div id="pwaInstallBanner">'));
  ok("two orbital rings",
    (splashMarkup.match(/class="[^"]*nexa-splash-ring nexa-splash-ring--(outer|inner)/g) || []).length === 2);
  ok("two travelling satellites",
    (splashMarkup.match(/class="[^"]*nexa-splash-sat nexa-splash-sat--\d/g) || []).length === 2);
  ok("the core badge is present", /class="nexa-splash-logo"/.test(HTML));
  ok("the equaliser replaced the dots", /class="nexa-splash-eq"/.test(HTML));
  ok("the equaliser has bars", (HTML.match(/<span><\/span>/g) || []).length >= 4);

  // Every motion is declared in BOTH the inline first-paint CSS and dashboard.css.
  for (const kf of ["nexaSplashDriftA", "nexaSplashRingSpin", "nexaSplashSatSpin",
                    "nexaSplashTilt", "nexaSplashBreathe", "nexaSplashSweep",
                    "nexaSplashRoll", "nexaSplashEq"]) {
    ok(`@keyframes ${kf} exists in dashboard.css`, CSS.includes("@keyframes " + kf));
    ok(`@keyframes ${kf} exists in the inline first-paint CSS`,
      HTML.includes("@keyframes " + kf));
  }

  // The rings are genuinely 3D-tilted, which is what makes them read as orbits.
  ok("the rings are tilted in 3D",
    /nexa-splash-ring--outer\s*\{\s*transform:\s*rotateX\(/.test(CSS));

  // The wordmark must never paint with a transparent ink: currentColor inside a
  // gradient on an element whose color is transparent resolves to transparent,
  // which made the wordmark vanish entirely (found by decoding the render).
  const rollBlock = CSS.slice(CSS.indexOf("background-image: linear-gradient(100deg,"),
                              CSS.indexOf("background-size: 250% 100%"));
  ok("the wordmark gradient uses an explicit ink token",
    /var\(--sp-ink\)/.test(rollBlock), rollBlock.slice(0, 80));
  ok("the wordmark gradient never uses currentColor",
    !/currentColor/.test(rollBlock), rollBlock.slice(0, 80));
  ok("--sp-ink is defined for both themes",
    /--sp-ink: var\(--text-0\)/.test(CSS) && /--sp-ink: #e6ebf2/.test(CSS));

  ok("the status line still exists (no dead splash if init is slow)",
    /id="nexaSplashHold"/.test(HTML));

  // Reduced motion must compose a still frame rather than a frozen mess.
  const rm = CSS.slice(CSS.indexOf("@media (prefers-reduced-motion: reduce) {",
                                  CSS.indexOf("@keyframes nexaSplashEq")));
  ok("reduced motion disables the aurora", /nexa-splash-blob[\s\S]{0,200}animation: none/.test(rm));
  ok("reduced motion disables the rings and satellites",
    /nexa-splash-ring > i[\s\S]{0,200}nexa-splash-sat/.test(rm));
  ok("reduced motion disables the equaliser", /nexa-splash-eq span \{ transform: scaleY/.test(rm));
  ok("reduced motion keeps the wordmark readable",
    /nexa-splash-name \{[\s\S]{0,200}-webkit-text-fill-color: currentColor/.test(rm));

  // Android WebView re-rasterises big blurs every frame (reads as a shake).
  ok("the aurora is calmed on the native WebView",
    /html\.nexa-native \.nexa-splash-blob \{ filter: blur\(24px\)/.test(CSS));
  ok("the aurora stops animating on the native WebView",
    /html\.nexa-native[\s\S]{0,240}nexa-splash::after \{\s*animation: none/.test(CSS));

  // Small phones shrink the orb so the composition never crowds the viewport.
  ok("the orb shrinks on small phones",
    /@media \(max-width: 480px\)[\s\S]{0,200}nexa-splash-orb \{ width: 132px/.test(CSS));

  // The exit must be a plain cross-fade. It used to scale the composition to
  // 1.07 while the layer faded, but the node is removed at 380ms — before the
  // 500ms transform could land — so the zoom was cut off mid-flight and read
  // as a jolt on every app open. Assert BOTH halves: no scale, and the
  // teardown still outlasts the fade.
  ok("the exit does not scale the composition",
    !/nexa-splash\.nexa-done \.nexa-splash-inner\s*\{[^}]*transform:/.test(CSS) &&
    !/nexa-splash\.nexa-done \.nexa-splash-inner\s*\{[^}]*transform:/.test(HTML));
  ok("the exit still fades the composition",
    /nexa-splash\.nexa-done \.nexa-splash-inner\s*\{[^}]*opacity:\s*0/.test(CSS));
  ok("the splash is torn down after the fade, not during it",
    (() => {
      const m = APP.match(/splash\.style\.display\s*=\s*['"]none['"][\s\S]{0,40}?\},\s*(\d+)\)/);
      const t = m ? +m[1] : null;
      // .nexa-done transition is 0.3s => teardown must be >= 300ms.
      return t !== null && t >= 300;
    })());
  // The inline first-paint block must declare the SAME stack dashboard.css uses
  // for html/body, or the splash's wordmark re-shapes when the stylesheet lands.
  // Assert equality rather than a hardcoded family name: the app moved to the
  // system stack, and pinning the old webfont name made this check rot.
  ok("the splash font is declared inline (no reflow when dashboard.css lands)", (() => {
    const inline = HTML.match(/html, body \{[\s\S]{0,400}?font-family:\s*([^;]+);/);
    const sheet = CSS.match(/html, body \{[\s\S]{0,600}?font-family:\s*([^;]+);/);
    if (!inline || !sheet) return false;
    const norm = (s) => s.replace(/\s+/g, " ").replace(/["']/g, "").trim().toLowerCase();
    return norm(inline[1]) === norm(sheet[1]);
  })());

  // ── "the splash shakes when the app opens" ───────────────────────────────
  // Three separate causes, all measured in a real browser, all locked here.

  // (a) The intro fade-in carried translateY(8px). It does not START until the
  // stylesheet is parsed, which is AFTER the splash is already on screen, so
  // the whole composition slid 8px while the user was looking at it. A splash
  // must never translate — fade only.
  ok("the intro fade-in does not translate the composition",
    !/@keyframes nexaSplashFadeIn \{[^}]*translateY/.test(HTML) &&
    !/@keyframes nexaSplashFadeIn \{[^}]*translateY/.test(CSS));

  // (b) dashboard.css used to RE-declare `animation: nexaSplashFadeIn` on
  // .nexa-splash-inner. Because the inline block already started it, the
  // re-declaration RESTARTED the animation mid-boot (measured: currentTime
  // jumped back to ~166ms at t=515ms), replaying the slide. The animation
  // must be declared in exactly one place — the inline first-paint block.
  ok("the intro animation is declared only in the inline block",
    /animation:\s*nexaSplashFadeIn/.test(HTML) &&
    !/animation:\s*nexaSplashFadeIn/.test(CSS));
  ok("dashboard.css adds no transform transition to the splash inner",
    !/\.nexa-splash-inner\s*\{[^}]*transition:[^}]*transform/.test(CSS));

  // (c) The composition was sized by its widest child, so the Plus Jakarta
  // Sans webfont swap re-centred it ~12px sideways (278px -> 253px). A fixed
  // width makes the layout identical before and after the font lands.
  ok("the splash column has a pinned width (font swap cannot re-centre it)",
    /\.nexa-splash-inner\s*\{[^}]*width:\s*min\(320px,\s*88vw\)/s.test(HTML));

  // (d) `line-height: normal` resolves differently in the fallback stack than
  // in Plus Jakarta Sans, so the wordmark box grew 31px -> 34px tall on font
  // load and nudged everything below it. Both axes are pinned.
  ok("the wordmark has a pinned line-height",
    /\.nexa-splash-name\s*\{[^}]*line-height:\s*1\.1/s.test(HTML) &&
    /\.nexa-splash-name\s*\{[^}]*line-height:\s*1\.1/s.test(CSS));
  ok("the tagline has a pinned line-height",
    /\.nexa-splash-tag\s*\{[^}]*line-height:\s*1\.1/s.test(HTML) &&
    /\.nexa-splash-tag\s*\{[^}]*line-height:\s*1\.1/s.test(CSS));
}

console.log("\n5b) the splash is not blocked behind the CDN SDKs");
{
  // A bare <script> (no async/defer) stops the parser. The Firebase/PeerJS/
  // lucide tags used to sit in <head>, BEFORE dashboard.css and the splash
  // markup, so the browser could not even discover the stylesheet until all of
  // them had downloaded and executed. Measured with a 1.2s CDN delay: the
  // splash painted at 7,540ms. Moved to the end of <body> it paints at 134ms
  // and no longer depends on the network at all.
  const bodyAt = HTML.indexOf("<body>");
  const splashAt = HTML.indexOf('id="nexaSplash"');
  const appMainAt = HTML.indexOf("app-main.js?v=1");
  const cdn = [
    "firebase-app-compat.js", "firebase-auth-compat.js",
    "firebase-firestore-compat.js", "firebase-messaging-compat.js",
    "peerjs@1.5.4", "lucide@0.469.0",
  ];

  ok("the splash markup exists", splashAt > 0);
  ok("the splash is inside <body>", splashAt > bodyAt);

  for (const s of cdn) {
    const at = HTML.indexOf(s);
    ok(`${s} is not loaded before the splash`, at > splashAt);
  }

  // Everything above the splash must be parse-safe without the SDKs.
  const head = HTML.slice(0, splashAt);
  // firebase.* inside a FUNCTION BODY is fine — it only runs on click, long
  // after the SDKs land. What must not exist above the splash is a TOP-LEVEL
  // call, which would throw before the SDKs are even requested.
  ok("no top-level firebase.* call above the splash",
    !/^\s*(?:const|let|var)?\s*(?:db|auth)\s*=\s*firebase\s*\./m.test(head) &&
    !/^\s*firebase\s*\.\s*(?:initializeApp|auth|firestore)\s*\(/m.test(head));
  ok("no render-blocking CDN <script> is left in <head>",
    !/<script\s+src="https:\/\/(www\.gstatic|unpkg|cdn\.jsdelivr)/.test(head));

  // app-main.js is deferred, so the SDKs must still be in front of it or its
  // top-level `const db = firebase.firestore()` would throw.
  ok("the SDKs still load before the deferred app-main.js", appMainAt > splashAt);
  ok("app-main.js is still deferred", /<script defer src="app-main\.js/.test(HTML));
}

console.log("\n6) the boot does not block on non-critical work");
{
  ok("presence is not awaited on the critical path", !/await updateOnline\(true\)/.test(APP));
  ok("FCM is still fire-and-forget", /initFCM\(user\.uid\)\.catch/.test(APP));
  // 'community' must wait for real data, not just for listeners to start.
  ok("community is gated on both snapshots", /_maybeBootCommunity\('groups'\)/.test(APP) &&
    /_maybeBootCommunity\('channels'\)/.test(APP));
  const communityFiredInline = /checkVideoUrlParam\(\);\s*nexaBootStep\('community'\)/.test(APP);
  ok("community is NOT fired right after starting the listeners", !communityFiredInline);
  ok("a listener error still completes the milestone (no stranded splash)",
    (APP.match(/_maybeBootCommunity\('groups'\)/g) || []).length >= 2 &&
    (APP.match(/_maybeBootCommunity\('channels'\)/g) || []).length >= 2);
}

console.log("\n7) the final milestone order is preserved");
{
  // 'settle' must remain last and must come after 'paint', so the freshly
  // ordered list paints before the splash lifts.
  const paintIdx = APP.indexOf("nexaBootStep('paint')");
  const settleIdx = APP.indexOf("nexaBootStep('settle')");
  ok("paint is fired", paintIdx > -1);
  ok("settle is fired", settleIdx > -1);
  ok("paint comes before settle", paintIdx < settleIdx, paintIdx + " vs " + settleIdx);
  ok("settle is still the final barrier", /requestAnimationFrame\(\(\) => requestAnimationFrame\(\(\) => nexaBootStep\('settle'\)\)\)/.test(APP));
}

console.log("\n8) chat ordering is settled before the reveal");
{
  ok("initial chat timestamps are awaited before chats completes",
    /await loadInitialChatTimestamps\(\);\s*[\s\S]{0,600}?nexaBootStep\('chats'\)/.test(APP));
}

console.log("\n" + (fail === 0 ? "\u2713 PASSED" : "\u2717 FAILED") + " \u2014 " + pass + " passed, " + fail + " failed");
process.exit(fail === 0 ? 0 : 1);
