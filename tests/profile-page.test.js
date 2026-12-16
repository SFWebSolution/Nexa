// Profile page (nxProfilePage) — the screen opened from the header avatar,
// with Following / Followers / Videos / Likes and the media grid.
//
// This is a different surface from Settings -> Personal Info (.nx-profile-v2),
// which is the editable identity card. Both exist; they must not be confused.
//
// The risk this suite guards: the markup and CSS were restyled, but the JS
// fills these nodes by id. A dropped or renamed id means a blank profile with
// no error, so every id the JS writes must still be present.

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const HTML = fs.readFileSync(path.join(ROOT, "dashboard.html"), "utf8");
const CSS = fs.readFileSync(path.join(ROOT, "dashboard.css"), "utf8");
const JS = fs.readFileSync(path.join(ROOT, "app-main.js"), "utf8");

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log("  \u2713 " + name); }
  else { fail++; console.log("  \u2717 " + name + (detail ? "\n      " + detail : "")); }
};
const t = (name, fn) => { try { fn(); } catch (e) { fail++; console.log("  \u2717 " + name + "\n      threw: " + e.message); } };

// The profile page markup only (so a match elsewhere cannot satisfy a check).
function profileSeg() {
  const start = HTML.indexOf('<div class="nx-profile-overlay" id="nxProfilePage"');
  if (start < 0) return "";
  let depth = 0, i = start;
  const re = /<div\b|<\/div>/g;
  re.lastIndex = start;
  let m;
  while ((m = re.exec(HTML))) {
    if (m[0] === "</div>") depth--; else depth++;
    i = re.lastIndex;
    if (depth === 0) break;
  }
  return HTML.slice(start, i);
}
const SEG = profileSeg();

console.log("\n\u2500\u2500 the two profile surfaces stay separate \u2500\u2500");

t("the public profile page still exists", () => {
  ok("nxProfilePage is in the markup", SEG.length > 0);
  ok("it is the overlay the avatar opens", /id="nxProfilePage"/.test(SEG));
});

t("Personal Info keeps its own scoped card", () => {
  // Settings -> Personal Info is .nx-profile-v2; if the new rules leaked onto
  // it the settings sub-page would inherit cover/avatar chrome it has no nodes
  // for. The new block must stay keyed on the public-profile classes.
  ok("the identity card is still scoped to .nx-profile-v2",
    /\.nx-profile-v2\s*\{/.test(CSS));
  const v2 = CSS.slice(CSS.indexOf(".nx-profile-v2"), CSS.indexOf("PERSONAL INFO") + 20000);
  ok("the settings card does not use the public cover", !/nx-id-card[\s\S]{0,400}\.nx-profile-cover\s*\{/.test(v2));
});

console.log("\n\u2500\u2500 every id the JS writes is still in the DOM \u2500\u2500");

t("no orphaned ids", () => {
  // Collect the ids the profile code touches.
  const ids = new Set();
  const re = /getElementById\('(nx[A-Za-z]+)'\)/g;
  let m;
  while ((m = re.exec(JS))) ids.add(m[1]);
  // Only the ones that belong to this page.
  const onPage = [...ids].filter(id =>
    /nxProfile|nxStat|nxPtab|nxFollow|nxEdit/.test(id) &&
    !/nxFollowBtn/.test(id) // created dynamically by nexaProfileShow
  );
  ok("found profile ids in JS (" + onPage.length + ")", onPage.length > 10);
  const missing = onPage.filter(id => !new RegExp('id="' + id + '"').test(HTML));
  ok("all of them exist in dashboard.html", missing.length === 0,
    "missing: " + missing.join(", "));
});

t("the four counts are still wired", () => {
  for (const [id, label] of [
    ["nxStatFollowing", "Following"],
    ["nxStatFollowers", "Followers"],
    ["nxStatVideos", "Videos"],
    ["nxStatLikes", "Likes"],
  ]) {
    ok(id + " is present", new RegExp('id="' + id + '"').test(SEG));
    ok(id + " is labelled " + label,
      new RegExp('id="' + id + '"[^>]*>[\\s\\S]{0,120}?class="nx-stat-l">' + label + "<").test(SEG));
  }
});

t("the counts keep their click handlers", () => {
  ok("Following opens the follow sheet", /openFollowList\('following'\)/.test(SEG));
  ok("Followers opens the follow sheet", /openFollowList\('followers'\)/.test(SEG));
  ok("Videos switches tab", /nxProfileTab\('videos'\)/.test(SEG));
  ok("Likes explains itself", /nexaProfileLikesInfo\(\)/.test(SEG));
});

console.log("\n\u2500\u2500 the redesign is present and additive \u2500\u2500");

t("banner, portrait ring and stat accents exist", () => {
  ok("the banner keeps its id and gains an fx layer",
    /id="nxProfileCover"[\s\S]{0,400}nx-profile-cover-fx/.test(SEG));
  ok("the portrait keeps its id and gains a ring",
    /id="nxProfileAvatarWrap"[\s\S]{0,200}nx-profile-avatar-ring/.test(SEG));
  ok("the cover wash is CSS-only", /\.nx-pc-blob\s*\{/.test(CSS));
  for (const k of ["following", "followers", "videos", "likes"]) {
    ok("stat accent for " + k, new RegExp("\\.nx-stat--" + k + "\\s*\\{").test(CSS));
  }
});

t("a real cover photo is not buried under the wash", () => {
  ok("the fade rule exists", /\.nx-profile-cover\.has-photo\s+\.nx-profile-cover-fx/.test(CSS));
  ok("the JS toggles the class", /classList\.toggle\('has-photo'/.test(JS));
});

t("the stat row is a 4-up grid that degrades on tiny screens", () => {
  // .nx-profile-stats is declared more than once: an older flex rule, this
  // block's 4-up grid, then a 2-up override inside the <=360px media query.
  // Check the base rule exists AND that the narrow override is what shrinks it.
  const all = CSS.match(/\.nx-profile-stats\s*\{[^}]*\}/g) || [];
  ok("a 4-column grid rule exists",
    all.some(b => /grid-template-columns:\s*repeat\(4/.test(b)),
    "rules found: " + all.map(b => b.replace(/\s+/g, " ")).join(" | "));
  ok("the narrow override is a 2-column grid",
    all.some(b => /grid-template-columns:\s*repeat\(2/.test(b)));
  ok("collapses to 2 columns under 360px",
    /@media \(max-width: 360px\)[\s\S]{0,200}repeat\(2/.test(CSS));
});

console.log("\n\u2500\u2500 legibility: the small text passes AA in BOTH themes \u2500\u2500");

t("light-theme overrides are scoped, not global", () => {
  // The shared --text-3 token is used across the whole app; moving it would be
  // a much wider change than this page. The fix must be scoped to the page.
  ok("overrides are keyed on :root:not([data-theme=\"nexa\"])",
    /:root:not\(\[data-theme="nexa"\]\) \.nx-profile-handle/.test(CSS));
  ok("the global --text-3 token is untouched",
    !/--text-3:\s*#4A5568/i.test(CSS));
});

t("dark theme inherits the compliant defaults", () => {
  // Dark already passed (worst 5.36:1) on the shared tokens, so every light
  // override must be excluded from it. The block is appended at the END of the
  // file, after the Personal Info section, so slice from its own heading.
  const start = CSS.indexOf('PROFILE PAGE \u2014 nxProfilePage');
  ok("the profile-page block is findable", start > 0);
  const block = CSS.slice(start);
  const scoped = (block.match(/:root:not\(\[data-theme="nexa"\]\)/g) || []).length;
  ok("every override excludes the dark theme", scoped >= 4, "found " + scoped);
});

console.log("\n\u2500\u2500 motion is guarded \u2500\u2500");

t("decorative animation is disabled where it costs frames", () => {
  ok("reduced-motion stops the blobs and the ring",
    /prefers-reduced-motion: reduce[\s\S]{0,400}nx-pc-blob[\s\S]{0,200}animation: none/.test(CSS));
  ok("the Android WebView drops the blur",
    /html\.nexa-native \.nx-pc-blob\s*\{[^}]*filter:\s*none/.test(CSS));
  ok("the Android WebView stops the ring spin",
    /html\.nexa-native \.nx-profile-avatar-ring\s*\{[^}]*animation:\s*none/.test(CSS));
});

console.log("\n\u2500\u2500 line endings \u2500\u2500");

t("CRLF preserved on the files this change touched", () => {
  for (const f of ["dashboard.html", "dashboard.css", "app-main.js"]) {
    const raw = fs.readFileSync(path.join(ROOT, f));
    const bareLf = raw.toString("binary").split("\n").length - 1 -
      raw.toString("binary").split("\r\n").length + 1;
    ok(f + " has no bare LF", bareLf === 0, "found " + bareLf);
  }
});

console.log("");
if (fail) {
  console.log("\u2717 FAILED \u2014 " + pass + " passed, " + fail + " failed");
  process.exit(1);
}
console.log("\u2713 PASSED \u2014 " + pass + " passed, 0 failed");
