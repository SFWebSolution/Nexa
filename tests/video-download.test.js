#!/usr/bin/env node
/* Video download.

   The requirement is now the simple one: tapping download saves the clip that
   is playing. No watermark, no re-encode, no Cloudinary transform - the file
   the user gets is what the CDN served.

   These checks lock in the plain path and guard against the watermark engine
   creeping back in. */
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

const sandbox = { encodeURIComponent, String, Date, console };
vm.createContext(sandbox);
["downloadNameFor", "nexaHandleOf"].forEach((n) => {
  vm.runInContext(extractFn(VIDS, n) + "\n;this['" + n + "'] = " + n + ";", sandbox);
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

console.log("\n\u2500\u2500 the download is the original file \u2500\u2500");

t("the URL handed to the save helper is the untouched source", () => {
  const fn = extractFn(VIDS, "downloadVideo");
  ok(/nexaDownloadMedia\(v\.videoUrl, name, btn\)/.test(fn),
    "must pass v.videoUrl straight through - no transform, no re-encode");
  ok(fn.indexOf("watermarkedVideoUrl") === -1, "must not build a watermark URL");
  ok(fn.indexOf("renderWatermarkedBlob") === -1, "must not re-encode the clip");
});

t("download routes through the shared save helper (native + blob)", () => {
  const fn = extractFn(VIDS, "downloadVideo");
  ok(/window\.nexaDownloadMedia/.test(fn), "must reuse nexaDownloadMedia (handles APK + blob)");
  ok(/nexaNativeDownload/.test(fn), "must have the native fallback");
  ok(/createElement\('a'\)/.test(fn), "must have a plain-anchor fallback");
});

t("a missing video is reported, not silently ignored", () => {
  const fn = extractFn(VIDS, "downloadVideo");
  ok(/no longer available/.test(fn), "must tell the user when the clip is gone");
});

t("the user gets feedback when the save starts", () => {
  const fn = extractFn(VIDS, "downloadVideo");
  ok(/toast\(/.test(fn), "must confirm the download started");
});

console.log("\n\u2500\u2500 the watermark engine is gone \u2500\u2500");

t("no watermark helpers remain in the module", () => {
  [
    "watermarkedVideoUrl", "renderWatermarkedBlob", "drawWmFrame",
    "wmMime", "cldTextEncode", "saveBlob", "saveBlobViaAnchor"
  ].forEach((n) => {
    ok(VIDS.indexOf("function " + n) === -1, n + " must be removed");
  });
});

t("no Cloudinary text overlay is ever requested", () => {
  const code = VIDS.replace(/\/\*[\s\S]*?\*\//g, "");
  ok(code.indexOf("l_text:") === -1, "must not request a burned-in text layer");
  ok(code.indexOf("fl_layer_apply") === -1, "must not apply an overlay layer");
});

t("nothing re-encodes the clip on download", () => {
  const code = VIDS.replace(/\/\*[\s\S]*?\*\//g, "");
  ok(code.indexOf("new MediaRecorder") === -1, "must not re-record the video");
  ok(code.indexOf("captureStream") === -1, "must not capture a canvas stream");
});

t("no ffmpeg and no watermark backend", () => {
  const code = VIDS.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
  ok(!/ffmpeg/i.test(code), "must not depend on ffmpeg");
  ok(!/watermark\.php|burn-watermark|api\/.*watermark/i.test(code),
    "must not call a watermarking backend");
});

console.log("\n\u2500\u2500 wiring \u2500\u2500");

t("the feed rail has a download action", () => {
  ok(/data-act="download"/.test(VIDS), "rail button must exist");
  ok(/act === 'download'/.test(VIDS), "click must be handled");
});

t("My Videos rows can download too", () => {
  ok(/nexaVideosDownload/.test(VIDS), "must be exposed");
  ok(/onclick="nexaVideosDownload\(/.test(VIDS), "My Videos must have a download button");
});

t("the on-screen badge is still rendered on the card", () => {
  ok(/watermarkHtml\(v\)/.test(VIDS), "card must render the overlay");
  const fn = extractFn(VIDS, "watermarkHtml");
  ok(/nv-watermark/.test(fn), "must use the styled class");
  ok(/aria-hidden="true"/.test(fn), "decorative mark must not be announced");
  ok(/\.nv-watermark\s*\{/.test(CSS), ".nv-watermark must be styled");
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
