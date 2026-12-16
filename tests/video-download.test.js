#!/usr/bin/env node
/* Video download + watermark.

   Two requirements:
     - every video can be saved to the device;
     - what leaves the app is watermarked, so a re-upload is traceable.

   The visible mark is CSS (free). The downloaded copy is marked by a
   Cloudinary URL transform — no ffmpeg, no server of ours. These checks lock in
   the URL builder, the fallbacks, and the wiring. The transform itself is
   verified against the live CDN in tests/video-watermark.live.test.js. */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");

const VIDS = read("nexa-videos.js");
const CSS = read("nexa-videos.css");

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); console.log("  \u2713 " + name); pass++; }
  catch (e) { console.log("  \u2717 " + name + "\n      " + e.message); fail++; }
}
function ok(c, m) { if (!c) throw new Error(m || "assertion failed"); }

/* Extract an inner function of the nexa-videos IIFE by brace matching. */
function extractFn(src, name) {
  const start = src.search(new RegExp("function\\s+" + name + "\\s*\\("));
  if (start < 0) throw new Error("function not found: " + name);
  let p = src.indexOf("(", start), pd = 0;
  do { if (src[p] === "(") pd++; else if (src[p] === ")") pd--; p++; } while (p < src.length && pd > 0);
  let i = src.indexOf("{", p), depth = 1;
  i++;
  while (i < src.length && depth > 0) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") depth--;
    i++;
  }
  return src.slice(start, i);
}

// A sandbox with just what these pure helpers touch.
const sandbox = { encodeURIComponent, String, Date, console };
vm.createContext(sandbox);
["cldTextEncode", "watermarkedVideoUrl", "downloadNameFor", "nexaHandleOf"].forEach((n) => {
  vm.runInContext(extractFn(VIDS, n) + "\n;this['" + n + "'] = " + n + ";", sandbox);
});

console.log("\n\u2500\u2500 the watermark URL \u2500\u2500");

t("a Cloudinary video URL gets the text layer", () => {
  const out = sandbox.watermarkedVideoUrl(
    "https://res.cloudinary.com/doasf3d1u/video/upload/v123/clip.mp4",
    { authorUsername: "chidi" }
  );
  ok(out && out.indexOf("l_text:") !== -1, "text layer must be present");
  ok(out.indexOf("/video/upload/q_auto:best/") !== -1, "quality must be pinned");
  ok(out.indexOf("fl_layer_apply") !== -1, "overlay must be applied");
  ok(out.indexOf("g_north_west") !== -1, "must sit top-left, like the on-screen badge");
  ok(out.indexOf("clip.mp4") !== -1, "must keep the asset path");
});

t("the handle is what gets burned in", () => {
  const out = sandbox.watermarkedVideoUrl(
    "https://res.cloudinary.com/x/video/upload/clip.mp4", { authorUsername: "ada_99" }
  );
  ok(out.indexOf("ada_99") !== -1, "the uploader's handle must appear");
  ok(out.indexOf("Nexa") !== -1, "the app name must appear");
});

t("a video with no handle still gets a Nexa mark", () => {
  const out = sandbox.watermarkedVideoUrl(
    "https://res.cloudinary.com/x/video/upload/clip.mp4", {}
  );
  ok(out && /l_text:[^/]*Nexa/.test(out), "must fall back to the app name");
});

t("a non-Cloudinary URL returns null (caller falls back to the original)", () => {
  ok(sandbox.watermarkedVideoUrl("https://example.com/a.mp4", {}) === null,
    "a foreign host must not produce a broken transform");
  ok(sandbox.watermarkedVideoUrl("", {}) === null, "empty must be null");
  ok(sandbox.watermarkedVideoUrl("https://res.cloudinary.com/x/image/upload/a.jpg", {}) === null,
    "an image path is not a video transform");
});

t("an already-marked URL is not marked twice", () => {
  const once = sandbox.watermarkedVideoUrl(
    "https://res.cloudinary.com/x/video/upload/clip.mp4", { authorUsername: "a" }
  );
  const twice = sandbox.watermarkedVideoUrl(once, { authorUsername: "a" });
  ok(twice === once, "must be idempotent");
});

t("a handle containing transform-breaking characters is encoded", () => {
  const out = sandbox.watermarkedVideoUrl(
    "https://res.cloudinary.com/x/video/upload/clip.mp4", { authorUsername: "a/b,c d" }
  );
  ok(out && out.indexOf("l_text:") !== -1, "must still build a layer");
  const layer = out.slice(out.indexOf("l_text:"), out.indexOf("/fl_layer_apply"));
  ok(layer.indexOf("a/b") === -1, "a raw slash would break the path");
});

console.log("\n\u2500\u2500 the saved filename \u2500\u2500");

t("the filename identifies the video", () => {
  const n = sandbox.downloadNameFor({
    authorUsername: "chidi", caption: "My first Vlog!", createdAt: 1735689600000
  });
  ok(/^nexa-chidi-my-first-vlog-2025-01-01\.mp4$/.test(n), "got: " + n);
});

t("a caption with odd characters still yields a clean name", () => {
  const n = sandbox.downloadNameFor({
    authorUsername: "a", caption: "../../etc/passwd \u00e9\u00e8", createdAt: Date.now()
  });
  ok(!/\.\.|\/|\\/.test(n), "no path traversal in the filename: " + n);
  ok(/\.mp4$/.test(n), "must end .mp4");
});

t("a video with no caption/handle still gets a usable name", () => {
  const n = sandbox.downloadNameFor({ createdAt: Date.now() });
  ok(/^nexa-video-\d{4}-\d{2}-\d{2}\.mp4$/.test(n), "got: " + n);
});

console.log("\n\u2500\u2500 wiring \u2500\u2500");

t("the feed rail has a download action", () => {
  ok(/data-act="download"/.test(VIDS), "rail button must exist");
  ok(/act === 'download'/.test(VIDS), "click must be handled");
});

t("download routes through the shared save helper (native + blob)", () => {
  const fn = extractFn(VIDS, "downloadVideo");
  ok(/window\.nexaDownloadMedia/.test(fn), "must reuse nexaDownloadMedia (handles APK + blob)");
  ok(/nexaNativeDownload/.test(fn), "must have the native fallback");
});

t("download falls back to the ORIGINAL when no watermark is possible", () => {
  const fn = extractFn(VIDS, "downloadVideo");
  ok(/watermarkedVideoUrl\(v\.videoUrl, v\)/.test(fn), "must attempt the mark");
  ok(/marked \|\| v\.videoUrl/.test(fn), "must fall back to the clean URL");
});

t("the visible watermark is rendered on the card", () => {
  ok(/watermarkHtml\(v\)/.test(VIDS), "card must render the overlay");
  const fn = extractFn(VIDS, "watermarkHtml");
  ok(/nv-watermark/.test(fn), "must use the styled class");
});

t("the visible watermark is hidden from assistive tech", () => {
  const fn = extractFn(VIDS, "watermarkHtml");
  ok(/aria-hidden="true"/.test(fn), "decorative mark must not be announced");
});

t("My Videos rows can download too", () => {
  ok(/nexaVideosDownload/.test(VIDS), "must be exposed");
  ok(/onclick="nexaVideosDownload\(/.test(VIDS), "My Videos must have a download button");
});

t("the download control is styled", () => {
  ok(/\.nv-watermark\s*\{/.test(CSS), ".nv-watermark must be styled");
  ok(/nv-rail-download/.test(CSS), "download busy state must be styled");
});

t("the watermark respects reduced motion", () => {
  ok(/prefers-reduced-motion[\s\S]{0,200}nv-rail-download/.test(CSS),
    "the spinner must be neutralised for reduced-motion users");
});

console.log("\n\u2500\u2500 no server-side dependency \u2500\u2500");

t("nothing shells out to ffmpeg or uploads the file back to us", () => {
  // Strip comments first: the code documents that it avoids ffmpeg, and that
  // sentence must not be mistaken for a dependency.
  const code = VIDS.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
  ok(!/ffmpeg/i.test(code), "must not depend on ffmpeg");
  ok(!/watermark\.php|burn-watermark|api\/.*watermark/i.test(code),
    "must not call a watermarking backend");
});

console.log("\n\u2500\u2500 line endings \u2500\u2500");
t("CRLF preserved", () => {
  ["nexa-videos.js", "nexa-videos.css"].forEach((f) => {
    const raw = fs.readFileSync(path.join(ROOT, f)).toString("binary");
    const lf = raw.split("\n").length - 1;
    const crlf = raw.split("\r\n").length - 1;
    ok(lf - crlf === 0, f + " has " + (lf - crlf) + " bare LF");
  });
});

console.log("\n" + (fail === 0 ? "\u2713 PASSED" : "\u2717 FAILED") +
  " \u2014 " + pass + " passed, " + fail + " failed");
process.exit(fail === 0 ? 0 : 1);
