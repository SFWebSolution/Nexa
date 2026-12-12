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

console.log("\n\u2500\u2500 First paint: the inline copy must not jump \u2500\u2500");

/* The splash is styled TWICE: once in dashboard.html's inline <style> (which is
   what paints before the stylesheet arrives) and once in dashboard.css. Only the
   dashboard.css copy was ever anchored on the window centre, so the FIRST frame
   showed a plain centred column — the orb ~77px above centre — and the mark
   snapped down the moment dashboard.css landed. That snap is the jump the user
   reported, and it happens on every single open. The inline copy must anchor the
   mark the same way. */
t("the inline first-paint splash anchors the mark on the window centre", () => {
  ok(/^\s*\.nexa-splash-inner \{[\s\S]{0,700}?position: absolute; top: 50%; left: 50%;/m.test(DASH_HTML),
     "the inline .nexa-splash-inner must be absolutely positioned at 50%/50%, not a centred column");
  ok(/translate\(-50%, calc\(var\(--sp-orb-h, 156px\) \/ -2\)\)/.test(DASH_HTML),
     "the inline copy must lift the column by half the orb height");
});

t("the orb height is a per-breakpoint variable in both copies", () => {
  ok(/--sp-orb-h: 156px/.test(DASH_HTML), "inline: desktop orb size must be declared");
  ok(/--sp-orb-h: 132px/.test(DASH_HTML), "inline: the 480px block must shrink the orb size too");
  ok(/--sp-orb-h: 156px/.test(DASH_CSS), "dashboard.css: desktop orb size must be declared");
  ok(/--sp-orb-h: 132px/.test(DASH_CSS), "dashboard.css: the 480px block must shrink the orb size too");
});

console.log("\n\u2500\u2500 Two-stage entrance: the mark alone, then the text \u2500\u2500");

/* The splash opens on the Nexa mark by itself and the wordmark/tagline/
   equaliser/status line fade up beneath it. Both the inline copy and
   dashboard.css need the rule, or the text flashes and then fades out again
   when the stylesheet lands. */
t("stage 1 shows the mark alone", () => {
  [["dashboard.css", DASH_CSS], ["dashboard.html", DASH_HTML]].forEach(([name, src]) => {
    ok(/\.nexa-splash-name,[\s\n]*\.nexa-splash-tag,[\s\n]*\.nexa-splash-eq,[\s\n]*\.nexa-splash-hold \{[\s\S]{0,200}?opacity: 0;/.test(src),
       `${name}: the text block must start invisible`);
    ok(/\.nexa-splash-stage2[\s\S]{0,300}?opacity: 1;/.test(src),
       `${name}: stage 2 must reveal the text`);
  });
});

t("stage 2 is driven by the first boot milestone", () => {
  const APP = read("app-main.js");
  ok(/function nexaSplashStage2\(\)/.test(APP), "nexaSplashStage2() must exist");
  ok(/classList\.add\('nexa-splash-stage2'\)/.test(APP), "it must add the stage-2 class");
  // Fired from nexaBootStep, so the mark is only held while the app is really
  // initialising — never as a fixed delay before the reveal.
  ok(/function nexaBootStep\(name\) \{[\s\S]{0,400}?nexaSplashStage2\(\)/.test(APP),
     "nexaBootStep must trigger stage 2");
  ok(/SPLASH_MARK_DWELL_MS/.test(APP), "the dwell must be a named constant");
});

t("stage 2 never delays the reveal", () => {
  const APP = read("app-main.js");
  // It is a setTimeout that only adds a class — it must not touch the reveal,
  // and it must bail out if the splash has already gone.
  ok(/classList\.contains\('nexa-done'\)\) return/.test(APP),
     "stage 2 must no-op once the splash is already fading");
  ok(!/nexaSplashStage2[\s\S]{0,400}?revealNexaApp/.test(APP),
     "stage 2 must never call revealNexaApp — it is cosmetic only");
});

t("stage 2 uses opacity, so the column never reflows", () => {
  // The column is anchored on its TOP edge, so a height change cannot move the
  // mark — but only if the text is hidden with opacity. `display:none` would
  // also drop the equaliser's measured height and flicker the layout.
  const block = /\.nexa-splash-name,[\s\S]{0,600}?\.nexa-splash-hold \{[\s\S]{0,300}?\}/.exec(DASH_CSS);
  ok(!!block, "the stage-1 rule must exist in dashboard.css");
  ok(!/display:\s*none/.test(block[0]), "stage 1 must not use display:none");
});

if (haveAndroid) {
  console.log("\n\u2500\u2500 Native: the same two stages \u2500\u2500");
  const JAVA = fs.readFileSync(path.join(ANDROID, "app/src/main/java/com/nexa/messenger/MainActivity.java"), "utf8");
  const LAYOUT = fs.readFileSync(path.join(ANDROID, "app/src/main/res/layout/activity_splash.xml"), "utf8");

  t("the native text block starts invisible and fades up", () => {
    ok(/android:id="@\+id\/splashTextBlock"/.test(LAYOUT), "the text block needs an id to fade as one unit");
    ok(/android:alpha="0"/.test(LAYOUT), "it must start invisible");
    ok(/private void revealSplashText\(\)/.test(JAVA), "revealSplashText() must exist");
    ok(/splashTextBlock\)[\s\S]{0,120}?alpha\(1f\)/.test(JAVA), "it must animate the block to alpha 1");
    ok(/SPLASH_MARK_DWELL_MS = 550L/.test(JAVA), "the native dwell must match the web's 550ms");
  });

  t("the native splash re-arms both stages on retry", () => {
    ok(/rearmSplashText\(\)/.test(JAVA), "a retry must put the text back to invisible");
    ok(/block\.setAlpha\(0f\)/.test(JAVA), "re-arm must reset the alpha");
    ok(/scheduleSplashTextReveal\(\)/.test(JAVA), "a retry must re-schedule the reveal");
  });

  t("alpha, not visibility, keeps the block measurable", () => {
    // centreSplashOrbOnWindow() measures the text block to place the orb. A
    // GONE/INVISIBLE block measures 0 and the centring silently falls back.
    ok(!/android:visibility="(gone|invisible)"/.test(LAYOUT), "the text block must stay laid out");
  });
}

console.log("\n\u2500\u2500 APK hand-off: one splash, not two \u2500\u2500");

/* In the APK the native splash is on screen from process start. The web splash
   then paints the SAME composition underneath and the native layer fades out
   over it. If the web copy runs its own entrance, the user sees the wordmark
   fade in a SECOND time (appear -> vanish -> reappear) and an orbit pop into
   existence around a mark that was still — the "two splash screens" report. */
t("the native copy has no entrance and shows its text immediately", () => {
  ok(/html\.nexa-native \.nexa-splash-inner \{ animation: none; opacity: 1; \}/.test(DASH_CSS),
     "native copy must not re-run the inner entrance");
  const m = DASH_CSS.match(/html\.nexa-native \.nexa-splash-name,[\s\S]*?\{[\s\S]*?\}/);
  ok(m, "native text block override missing");
  ok(/opacity: 1/.test(m[0]), "wordmark must be visible at once, not faded in again");
  ok(/transition: none/.test(m[0]), "no second text fade on native");
});

t("the orbit is not drawn on native", () => {
  // The native splash has no rings/satellites; drawing them here pops a whole
  // orbit into being at the hand-off.
  ok(/html\.nexa-native \.nexa-splash-ring,[\s\S]*?\.nexa-splash-sat \{ display: none; \}/.test(DASH_CSS),
     "rings and satellites must be display:none under html.nexa-native");
});

t("the mark is still on native", () => {
  const m = DASH_CSS.match(/html\.nexa-native \.nexa-splash-logo,[\s\S]*?\{[\s\S]*?\}/);
  ok(m && /animation: none/.test(m[0]), "mark must not start moving at the hand-off");
});

t("the inline first-paint copy mirrors the native overrides", () => {
  // The inline <style> paints BEFORE dashboard.css parses; without its own
  // copies the first frames would still run stage 1 and blink.
  ok(/html\.nexa-native \.nexa-splash-inner \{ animation: none; opacity: 1; \}/.test(DASH_HTML),
     "inline copy must pin the inner block too");
  ok(/html\.nexa-native \.nexa-splash-ring,\s*\n\s*html\.nexa-native \.nexa-splash-sat \{ display: none; \}/.test(DASH_HTML),
     "inline copy must hide the orbit too");
  ok(/html\.nexa-native \.nexa-splash-name,[\s\S]{0,400}?opacity: 1; transform: none; transition: none;/.test(DASH_HTML),
     "inline copy must show the text immediately");
});

t("stage 2 is skipped in the APK", () => {
  ok(/NexaMobileNative\/\.test|\/NexaMobileNative\/\|NexaMobileNative/.test(DASH_HTML) ||
     /if \(!\/NexaMobileNative\/\.test\(navigator\.userAgent\)\)/.test(DASH_HTML),
     "the stage-2 timer must not run natively (the text is already up)");
});

t("the splash background matches the inline copy", () => {
  // dashboard.css used a flat var(--bg-0) while the inline copy drew a radial
  // wash, so the background visibly jumped when the stylesheet loaded.
  const inline = DASH_HTML.match(/background: radial-gradient\(120% 120% at 50% 30%, #f2f6ff 0%, #e8eefb 45%, #dfe7f6 100%\)/);
  ok(inline, "inline copy must keep its radial wash");
  const css = DASH_CSS.match(/\.nexa-splash \{[\s\S]*?background: radial-gradient\(120% 120% at 50% 30%, #f2f6ff 0%, #e8eefb 45%, #dfe7f6 100%\)/);
  ok(css, "dashboard.css must use the same wash, not a flat var(--bg-0)");
});

t("the stage-2 dwell is measured from first paint", () => {
  // app-main.js is deferred, so on a fast open the mark may already have been
  // visible longer than the dwell. Waiting the full 550ms again leaves a bare
  // logo on screen for a beat it has already served.
  const APP = read("app-main.js");
  ok(/__nexaSplashShownAt/.test(DASH_HTML), "first paint must stamp __nexaSplashShownAt");
  ok(/__nexaSplashShownAt/.test(APP), "nexaSplashStage2 must read that stamp");
  ok(/Math\.max\(0,/.test(APP), "the wait must be clamped at zero, never negative");
});

console.log("\n\u2500\u2500 Animations must not move layout \u2500\u2500");

/* A keyframe that animates `left`/`top`/`width`/`height` re-runs LAYOUT on every
   frame. The splash sheens did exactly that, and on a phone-width open the page
   measured a Cumulative Layout Shift of 0.4865 — "poor" on Core Web Vitals, and
   felt as a small shake while the splash was up. Moving the same elements with
   transform instead brought it to 0 with no visual change. */

t("no keyframe animates a layout property", () => {
  const src = DASH_CSS.replace(/\r/g, "");
  const offenders = [];
  const re = /@keyframes\s+([A-Za-z0-9_-]+)\s*\{/g;
  let m;
  while ((m = re.exec(src))) {
    const name = m[1];
    let i = m.index + m[0].length, depth = 1;
    while (i < src.length && depth) {
      if (src[i] === "{") depth++;
      else if (src[i] === "}") depth--;
      i++;
    }
    const body = src.slice(m.index + m[0].length, i - 1);
    const props = body.match(/\b(left|top|right|bottom|width|height|margin|padding)\s*:/g);
    if (!props) continue;
    // Only flag keyframes that something actually uses.
    if (!new RegExp("animation[^;]*\\b" + name + "\\b").test(src)) continue;
    offenders.push(name + " (" + [...new Set(props.map((p) => p.replace(/\s*:$/, "")))].join(",") + ")");
  }
  ok(offenders.length === 0,
     "these keyframes animate layout properties, which re-flows every frame: " + offenders.join("; "));
});

t("the splash sheen sweeps with transform", () => {
  const src = DASH_CSS.replace(/\r/g, "");
  const m = /@keyframes nexaSplashSheen \{([\s\S]*?)\}/.exec(src);
  ok(m, "nexaSplashSheen missing");
  ok(/translateX/.test(m[1]), "the sheen must translate, not move `left`");
  ok(!/left\s*:/.test(m[1]), "the sheen must not animate `left`");
  // The rotation the old base rule carried has to survive inside the keyframe,
  // or the bar stops being slanted.
  ok(/rotate\(14deg\)/.test(m[1]), "the 14deg slant must be preserved");
});

t("the logo sweep sweeps with transform", () => {
  const src = DASH_CSS.replace(/\r/g, "");
  const m = /@keyframes nexaSplashSweep \{([\s\S]*?)\}/.exec(src);
  ok(m, "nexaSplashSweep missing");
  ok(/translateX/.test(m[1]), "the sweep must translate, not move `left`");
  ok(!/left\s*:/.test(m[1]), "the sweep must not animate `left`");
  ok(/rotate\(12deg\)/.test(m[1]), "the 12deg slant must be preserved");
  // The inline first-paint copy has its own keyframe; keep them in step.
  const inline = DASH_HTML.replace(/\r/g, "");
  const im = /@keyframes nexaSplashSweep \{([\s\S]*?)\}/.exec(inline);
  ok(im && /translateX/.test(im[1]) && !/left\s*:/.test(im[1]),
     "the inline copy of nexaSplashSweep must use transform too");
});

t("the recording bars scale instead of resizing", () => {
  const src = DASH_CSS.replace(/\r/g, "");
  const m = /@keyframes vnRecPulse \{([\s\S]*?)\}/.exec(src);
  ok(m, "vnRecPulse missing");
  ok(/scaleY/.test(m[1]), "the bars must scaleY, not animate `height`");
  ok(!/height\s*:/.test(m[1]), "the bars must not animate `height`");
});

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
