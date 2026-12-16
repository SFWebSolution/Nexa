#!/usr/bin/env node
/* Font: one system stack, no picker, no Google Fonts download.

   The app used to ship six Google-hosted families behind a "Font Style"
   picker. Every cold start fetched them, and the setting did nothing a user
   could see beyond swapping typefaces. These checks make sure the picker
   cannot creep back and no page silently re-adds a font download. */
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); console.log("  \u2713 " + name); pass++; }
  catch (e) { console.log("  \u2717 " + name + "\n      " + e.message); fail++; }
}
function ok(c, m) { if (!c) throw new Error(m || "assertion failed"); }

const APP = read("app-main.js");
const DASH_HTML = read("dashboard.html");
const DASH_CSS = read("dashboard.css");

console.log("\n\u2500\u2500 the picker is gone \u2500\u2500");

t("FONT_FAMILIES no longer exists", () => {
  ok(!/FONT_FAMILIES/.test(APP), "the font list must be removed");
});

t("the picker functions are gone", () => {
  ["openFontPickerModal", "closeFontPickerModal", "setFontFamily",
   "renderFontPickerGrid", "handleFontPickerOverlayClick", "applyFontFamily",
   "getFontStack"].forEach((fn) => {
    ok(!new RegExp("\\b" + fn + "\\b").test(APP), fn + " must be removed");
  });
});

t("no fontFamily pref is saved or restored", () => {
  ok(!/fontFamily/.test(APP), "fontFamily must not survive in prefs");
});

t("no markup references the picker", () => {
  ["fontPickerModal", "fontPickerGrid", "fontPickerBtn", "openFontPickerModal"].forEach((id) => {
    ok(!DASH_HTML.includes(id), "dashboard.html must not reference " + id);
  });
});

t("no picker CSS remains", () => {
  ok(!/\.font-picker-|\.fp-card-/.test(DASH_CSS), "picker CSS must be removed");
});

t("the Settings row no longer advertises a font style", () => {
  ok(!/Theme and font style/.test(DASH_HTML), "subtitle must not promise a font picker");
});

console.log("\n\u2500\u2500 nothing downloads a web font \u2500\u2500");

const PAGES = fs.readdirSync(ROOT).filter((f) => f.endsWith(".html"));

t("no page loads Google Fonts", () => {
  PAGES.forEach((f) => {
    const src = read(f);
    ok(!/fonts\.googleapis\.com|fonts\.gstatic\.com/.test(src),
      f + " still references Google Fonts");
  });
});

t("no CSS asks for a Google family", () => {
  ["dashboard.css", "styles.css", "maintenance.css"].forEach((f) => {
    const src = read(f);
    ["Plus Jakarta Sans", "Sora", "Poppins", "DM Sans", "Space Grotesk", "Outfit"]
      .forEach((fam) => {
        // Comments may mention the old families; a font-family declaration may not.
        const re = new RegExp("font-family:[^;]*" + fam.replace(/ /g, "\\s+"));
        ok(!re.test(src), f + " still sets font-family to " + fam);
      });
  });
});

t("the CSP no longer allows the font origins", () => {
  PAGES.forEach((f) => {
    const src = read(f);
    ok(!/style-src[^;]*fonts\.googleapis/.test(src), f + " CSP still allows Google styles");
    ok(!/font-src[^;]*fonts\.gstatic/.test(src), f + " CSP still allows gstatic fonts");
  });
});

t("the service worker does not intercept font hosts", () => {
  const sw = read("firebase-messaging-sw.js");
  ok(!/fonts\.googleapis|fonts\.gstatic/.test(sw), "SW must not cache font hosts");
});

console.log("\n\u2500\u2500 one stack, defined once \u2500\u2500");

t("dashboard.css defines --font-body as a system stack", () => {
  const m = DASH_CSS.match(/--font-body:\s*([^;]+);/);
  ok(m, "--font-body must be defined");
  ok(/-apple-system|BlinkMacSystemFont/.test(m[1]), "must lead with the system stack");
});

t("--font-display matches --font-body", () => {
  const body = DASH_CSS.match(/--font-body:\s*([^;]+);/)[1].trim();
  const disp = DASH_CSS.match(/--font-display:\s*([^;]+);/)[1].trim();
  ok(body === disp, "display and body fonts must be the same stack");
});

t("the service worker cache was bumped for the release", () => {
  const sw = read("firebase-messaging-sw.js");
  const m = sw.match(/CACHE_NAME\s*=\s*'([^']+)'/);
  ok(m, "CACHE_NAME must exist");
  ok(m[1] !== "nexa-v18-square-card", "cache name must change so old shells purge");
});

console.log("\n\u2500\u2500 nothing is left dangling \u2500\u2500");

t("every inline handler on the dashboard resolves to a real function", () => {
  // Guard specifically against the removed picker being called from markup.
  // Handlers can live in any of the page's scripts, not just app-main.js.
  const SOURCES = ["app-main.js", "nexa-videos.js", "nexa-voice-room.js", "maintenance.js"]
    .filter((f) => fs.existsSync(path.join(ROOT, f)))
    .map(read).join("\n");

  const STATEMENT_KEYWORDS = new Set(["if", "for", "while", "switch", "return", "event", "this"]);

  const handlers = new Set();
  const re = /onclick="([a-zA-Z_$][\w$]*)\(/g;
  let m;
  while ((m = re.exec(DASH_HTML))) handlers.add(m[1]);

  const missing = [];
  handlers.forEach((fn) => {
    if (STATEMENT_KEYWORDS.has(fn)) return;
    const declared =
      new RegExp("function\\s+" + fn + "\\s*\\(").test(SOURCES) ||
      new RegExp("window\\." + fn + "\\s*=").test(SOURCES) ||
      new RegExp("\\b" + fn + "\\s*=\\s*(async\\s*)?function").test(SOURCES) ||
      new RegExp("(const|let|var)\\s+" + fn + "\\s*=").test(SOURCES);
    if (!declared) missing.push(fn);
  });
  ok(missing.length === 0, "unresolved inline handlers: " + missing.join(", "));
});

console.log("\n\u2500\u2500 line endings \u2500\u2500");

t("CRLF files stay CRLF", () => {
  ["app-main.js", "dashboard.html", "dashboard.css", "styles.css",
   "login.html", "signup.html", "index.html", "admin.html"].forEach((f) => {
    const raw = fs.readFileSync(path.join(ROOT, f)).toString("binary");
    const lf = raw.split("\n").length - 1;
    const crlf = raw.split("\r\n").length - 1;
    ok(lf - crlf === 0, f + " has " + (lf - crlf) + " bare LF");
  });
});

console.log("\n" + (fail === 0 ? "\u2713 PASSED" : "\u2717 FAILED") +
  " \u2014 " + pass + " passed, " + fail + " failed");
process.exit(fail === 0 ? 0 : 1);
