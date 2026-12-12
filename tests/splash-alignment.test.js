/**
 * Launch splash — the mark must sit on the WINDOW CENTRE, and the launch must
 * be one continuous image.
 *
 * THE BUG THIS LOCKS DOWN. The app draws the launch mark three times in
 * succession:
 *
 *   1. Android 12+ system splash  (windowSplashScreenAnimatedIcon) — dead centre
 *   2. nexa_window_bg.xml         (window background layer-list)  — dead centre
 *   3. activity_splash.xml        (native splash)                 — column centre
 *   4. .nexa-splash               (web splash)                    — column centre
 *
 * Stages 1-2 draw the mark at the window centre; stages 3-4 centred a COLUMN
 * (orb + wordmark + tagline + equaliser + "loading"), which put the orb about
 * half the text block's height ABOVE the centre — ~79dp on an 844dp phone. So
 * the mark jumped ~79dp upward the instant the native splash replaced the
 * window background. That jump is the "shaking when the app opens" complaint.
 *
 * The fix anchors the orb to the window centre at every stage:
 *   - web:    .nexa-splash-inner is absolutely positioned at top:50% and lifted
 *             by half the orb height, so the orb centre lands on 50%.
 *   - native: MainActivity.centreSplashOrbOnWindow() sets a leading spacer to
 *             the measured text-block height, which puts the orb centre at
 *             H/2 + (S-T)/2 = H/2.
 *
 * Two secondary shake sources are also locked:
 *   - the intro fade must NOT run inside the APK (the native layer is already
 *     fading out, so two overlapping fades dip to half opacity between them);
 *   - the aurora blobs must not animate on Android (a re-rasterised 48px blur
 *     on every frame reads as a shake).
 *
 * Run: node tests/splash-alignment.test.js
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8").replace(/\r\n/g, "\n");

const DASH_CSS = read("dashboard.css");
const DASH_HTML = read("dashboard.html");
const ANDROID = "/tmp/na";
const haveAndroid = fs.existsSync(path.join(ANDROID, "app/src/main/res/layout/activity_splash.xml"));

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log(`  \u2713 ${name}`); }
  catch (e) { fail++; console.log(`  \u2717 ${name}\n      ${e.message}`); }
};
const ok = (cond, msg) => { if (!cond) throw new Error(msg); };

// Pull one CSS rule body by selector, anchored to the start of a line so that
// ".nexa-splash-inner" does not also match ".nexa-splash.nexa-done .nexa-splash-inner".
function rule(css, sel) {
  const re = new RegExp("^" + sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*\\{", "m");
  const m = re.exec(css);
  if (!m) return null;
  let depth = 0;
  for (let k = m.index + m[0].length - 1; k < css.length; k++) {
    if (css[k] === "{") depth++;
    else if (css[k] === "}") { depth--; if (depth === 0) return css.slice(m.index + m[0].length, k); }
  }
  return null;
}

// The splash's phone overrides live in one specific @media (max-width: 480px)
// block; the file has several, so find the one that carries the orb token.
function splashPhoneBlock(css) {
  const i = css.indexOf("--sp-orb-h: 132px");
  if (i === -1) return "";
  const start = css.lastIndexOf("@media (max-width: 480px)", i);
  return start === -1 ? "" : css.slice(start, i + 600);
}

console.log("\n\u2500\u2500 Web splash: mark on the window centre \u2500\u2500");

t("the splash column is anchored to the window centre, not centred as a block", () => {
  const body = rule(DASH_CSS, ".nexa-splash-inner");
  ok(body, ".nexa-splash-inner rule not found");
  ok(/position:\s*absolute/.test(body),
     "the column must be absolutely positioned; a centred flex child puts the orb above centre");
  ok(/top:\s*50%/.test(body), "top:50% anchors the column to the window centre");
  ok(/left:\s*50%/.test(body), "left:50% keeps it horizontally centred once absolute");
});

t("the column is lifted by half the ORB height (so the orb centre lands on 50%)", () => {
  const body = rule(DASH_CSS, ".nexa-splash-inner");
  ok(/translate\(-50%,\s*calc\(var\(--sp-orb-h/.test(body),
     "transform must lift by half --sp-orb-h; lifting by anything else re-creates the jump");
  ok(/-2\)/.test(body), "the lift must be half the orb height (divide by 2)");
});

t("--sp-orb-h matches the orb at both breakpoints", () => {
  ok(/--sp-orb-h:\s*156px/.test(DASH_CSS), "desktop orb is 156px, so --sp-orb-h must be 156px");
  ok(/--sp-orb-h:\s*132px/.test(splashPhoneBlock(DASH_CSS)),
     "the phone orb is 132px, so the phone block must override --sp-orb-h to 132px");
});

t("the orb sizes the token actually refers to are unchanged", () => {
  ok(/\.nexa-splash-orb\s*\{[^}]*width:\s*156px/.test(DASH_CSS),
     "desktop .nexa-splash-orb must stay 156px");
  ok(/\.nexa-splash-orb\s*\{\s*width:\s*132px/.test(splashPhoneBlock(DASH_CSS)),
     "phone .nexa-splash-orb must stay 132px");
});

console.log("\n\u2500\u2500 Web splash: no double-fade, no animated blur on Android \u2500\u2500");

t("the intro fade is suppressed inside the APK", () => {
  ok(/html\.nexa-native \.nexa-splash-inner\s*\{[^}]*animation:\s*none/.test(DASH_CSS),
     "the native layer already fades out; a second fade-in dips to half opacity (a flash)");
});

t("aurora blobs do not animate on Android", () => {
  const i = DASH_CSS.indexOf("html.nexa-native .nexa-splash-blob--1");
  ok(i !== -1, "native blob rule missing");
  const block = DASH_CSS.slice(i, i + 400);
  ok(/animation:\s*none/.test(block),
     "a drifting 48px blur is re-rasterised every frame on WebView and reads as a shake");
  ok(/filter:\s*blur\(24px\)/.test(DASH_CSS),
     "native blur must stay reduced (48px -> 24px)");
});

t("the splash still fades out on exit (a cut would read as a jump)", () => {
  ok(/\.nexa-splash\.nexa-done\s*\{[^}]*opacity:\s*0/.test(DASH_CSS),
     "the exit must be a cross-fade");
});

console.log("\n\u2500\u2500 Native splash (Android repo) \u2500\u2500");

if (!haveAndroid) {
  console.log("  (android repo not present at " + ANDROID + " — skipped)");
} else {
  const LAYOUT = fs.readFileSync(path.join(ANDROID, "app/src/main/res/layout/activity_splash.xml"), "utf8");
  const JAVA = fs.readFileSync(path.join(ANDROID, "app/src/main/java/com/nexa/messenger/MainActivity.java"), "utf8");
  const WINBG = fs.readFileSync(path.join(ANDROID, "app/src/main/res/drawable/nexa_window_bg.xml"), "utf8");

  t("the window background still draws the mark at the centre", () => {
    ok(/android:gravity="center"/.test(WINBG),
       "the pre-paint frame must put the mark centre; it is the first thing users see");
  });

  t("the splash layout exposes the orb and the text block", () => {
    ok(/android:tag="splashOrb"/.test(LAYOUT), "the orb needs the splashOrb tag so Java can find it");
    ok(/android:tag="splashText"/.test(LAYOUT), "the text block needs the splashText tag so Java can measure it");
  });

  t("a spacer leads the column (what shifts the orb onto the centre)", () => {
    ok(/android:id="@\+id\/splashSpacer"/.test(LAYOUT), "splashSpacer view missing");
    const spacerIdx = LAYOUT.indexOf("splashSpacer");
    const orbIdx = LAYOUT.indexOf('android:tag="splashOrb"');
    ok(spacerIdx < orbIdx, "the spacer must come BEFORE the orb to push it down");
  });

  t("the text block wraps everything below the orb", () => {
    const start = LAYOUT.indexOf('android:tag="splashText"');
    const tail = LAYOUT.slice(start);
    ["app_name", "splash_tagline", "splashBar1", "splash_loading"].forEach((k) => {
      ok(tail.includes(k), `${k} must be inside the splashText wrapper or its height is wrong`);
    });
  });

  t("Java measures the text block and pads the spacer with it", () => {
    ok(/centreSplashOrbOnWindow/.test(JAVA), "the centring method is missing");
    const i = JAVA.indexOf("private void centreSplashOrbOnWindow");
    ok(i !== -1, "method body not found");
    const end = JAVA.indexOf("\n    private void startSplashEqualiser", i);
    const body = JAVA.slice(i, end === -1 ? i + 2000 : end);
    ok(/findViewWithTag\("splashText"\)/.test(body), "must measure the tagged text block");
    ok(/findViewById\(R\.id\.splashSpacer\)/.test(body), "must set the spacer height");
    ok(/lp\.height\s*=\s*spacerH\s*;/.test(body), "must assign the measured height");
    ok(/Math\.min\(textH,\s*room\)/.test(body),
       "the spacer must be capped so a short window cannot push 'loading' off-screen");
  });

  t("the correction runs at boot and on the offline retry", () => {
    const calls = (JAVA.match(/centreSplashOrbOnWindow\(\);/g) || []).length;
    ok(calls >= 2, `expected the call at initViews + the retry path, found ${calls}`);
    ok(/splashOrbCentred = false/.test(JAVA), "the guard must be resettable for a re-armed splash");
  });

  t("a pre-layout splash retries instead of silently skipping", () => {
    ok(/splashCentreAttempts/.test(JAVA), "needs bounded retries while getHeight() is 0");
    ok(/postDelayed\(this::centreSplashOrbOnWindow/.test(JAVA), "must re-post itself");
  });
}

console.log("\n\u2500\u2500 Line endings \u2500\u2500");

t("edited frontend files keep CRLF", () => {
  ["dashboard.css", "dashboard.html"].forEach((f) => {
    const raw = fs.readFileSync(path.join(ROOT, f), "utf8");
    const crlf = (raw.match(/\r\n/g) || []).length;
    const lf = (raw.match(/\n/g) || []).length;
    ok(crlf > 0 && crlf === lf, `${f}: mixed line endings (${crlf} CRLF / ${lf} LF)`);
  });
});

console.log(`\n${fail === 0 ? "\u2713 PASSED" : "\u2717 FAILED"} — ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
