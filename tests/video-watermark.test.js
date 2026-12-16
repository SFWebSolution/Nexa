/* Video watermark invariants.
 *
 * The bug these lock down: the burned-in download mark used Cloudinary
 * transform syntax that LOOKS right but silently renders nothing.
 *   WRONG: l_text:Arial_26_bold:Label/co_rgb:FFFFFF/fl_layer_apply,...
 *   RIGHT: l_text:Arial_26_bold:Label,co_rgb:FFFFFF,b_rgb:7C5CFF/fl_layer_apply,...
 * Both forms return HTTP 200, so nothing failed — the downloaded file just had
 * no mark on it. Confirmed by decoding real frames and counting white pixels in
 * the corner: broken form = 0, correct form = ~6.7k.
 *
 * Also locked: the on-screen mark must never vanish. nexaHandleOf() used to read
 * only `authorUsername`, which upload never wrote, so every video fell through
 * to '' and watermarkHtml() returned an empty string.
 */
const fs = require("fs");
const path = require("path");

const SRC = fs.readFileSync(path.join(__dirname, "..", "nexa-videos.js"), "utf8");
const CSS = fs.readFileSync(path.join(__dirname, "..", "nexa-videos.css"), "utf8");

let pass = 0, fail = 0;
const ok = (n, c, e) => {
  if (c) { pass++; console.log("  \u2713 " + n); }
  else { fail++; console.log("  \u2717 " + n + (e ? " \u2014 " + e : "")); }
};

/* Extract a function body by brace matching so the checks run against the real
   shipped code, not a copy of it. */
function fn(name) {
  const m = SRC.match(new RegExp("function\\s+" + name + "\\s*\\("));
  if (!m) return null;
  let i = SRC.indexOf("(", m.index), d = 0;
  do { if (SRC[i] === "(") d++; else if (SRC[i] === ")") d--; i++; } while (d > 0);
  let j = SRC.indexOf("{", i), k = 1; j++;
  while (k > 0) { if (SRC[j] === "{") k++; else if (SRC[j] === "}") k--; j++; }
  return SRC.slice(m.index, j);
}

const code = ["nexaHandleOf", "cldTextEncode", "watermarkedVideoUrl"].map(fn).join("\n");
ok("the watermark helpers are present", code.indexOf("function watermarkedVideoUrl") !== -1);

const sandbox = {};
new Function("exports", code + "\nexports.wm = watermarkedVideoUrl; exports.handleOf = nexaHandleOf;")(sandbox);
const wm = sandbox.wm, handleOf = sandbox.handleOf;

const CLD = "https://res.cloudinary.com/doasf3d1u/video/upload/v1234/nexa/videos/abc.mp4";

console.log("1) identity resolution never silently gives up");
{
  ok("prefers authorUsername", handleOf({ authorUsername: "chidi_ok" }) === "chidi_ok");
  ok("falls back to the display name (the back-catalogue fix)",
    handleOf({ authorName: "Chidi Okeke" }) === "ChidiOkeke",
    handleOf({ authorName: "Chidi Okeke" }));
  ok("strips a leading @", handleOf({ authorUsername: "@chidi" }) === "chidi");
  ok("slugifies characters that would break a transform path",
    handleOf({ authorName: "Chi di/O." }) === "ChidiO.",
    handleOf({ authorName: "Chi di/O." }));
  ok("empty only when there is genuinely no identity", handleOf({}) === "");
}

console.log("\n2) the burned-in transform uses valid Cloudinary syntax");
{
  const out = wm(CLD, { authorUsername: "chidi_ok" });
  ok("a Cloudinary video URL is transformed", typeof out === "string" && out.indexOf("l_text:") !== -1);

  // The styling MUST live inside the l_text component, comma-separated.
  // A path-segment form (/co_rgb:...) is the bug: HTTP 200, no pixels.
  ok("co_rgb is a comma argument of l_text, not its own path segment",
    /l_text:[^/]*,co_rgb:[0-9A-Fa-f]{6}/.test(out), out);
  ok("no styling is emitted as a separate path segment",
    !/\/co_rgb:/.test(out), out);
  ok("no b_rgb as a separate path segment either",
    !/\/b_rgb:/.test(out), out);

  // o_ on a text layer was measured to make the glyph vanish entirely.
  ok("the text layer does not carry an opacity arg",
    !/l_text:[^/]*,o_\d/.test(out), out);

  ok("the layer is positioned south-east", /fl_layer_apply,g_south_east/.test(out));
  ok("the transform sits before the version segment",
    out.indexOf("/video/upload/q_auto:best/") !== -1 &&
    out.indexOf("/video/upload/q_auto:best/") < out.indexOf("/v1234/"), out);
  ok("quality is pinned (an overlay forces a re-encode)",
    out.indexOf("q_auto:best") !== -1);
}

console.log("\n3) exactly one text layer (two cannot be aligned)");
{
  const out = wm(CLD, { authorUsername: "chidi_ok" });
  const layers = out.match(/l_text:/g) || [];
  ok("only one l_text layer is emitted", layers.length === 1, String(layers.length));
  ok("the brand and the handle share that one layer",
    /Nexa/.test(decodeURIComponent(out)) && /chidi_ok/.test(decodeURIComponent(out)));
}

console.log("\n4) the mark is always present");
{
  ok("a handled video gets the handle", /chidi_ok/.test(decodeURIComponent(wm(CLD, { authorUsername: "chidi_ok" }))));
  ok("a video with no identity still gets a brand mark",
    /Nexa/.test(decodeURIComponent(wm(CLD, {}))));
  ok("a non-Cloudinary URL returns null so callers use the original",
    wm("https://example.com/a.mp4", {}) === null);
  ok("an already-marked URL is returned untouched", (() => {
    const once = wm(CLD, { authorUsername: "a" });
    return wm(once, { authorUsername: "a" }) === once;
  })());
}

console.log("\n5) upload stamps the handle so new videos are traceable");
{
  ok("authorUsername is written on the video doc", /authorUsername:\s*myUsername\(\)/.test(SRC));
  ok("myUsername() reads the cached handle from app-main",
    /function myUsername\(\)/.test(SRC) && /window\.nexaMyUsername/.test(SRC));
}

console.log("\n6) the on-screen mark is a branded badge");
{
  ok("markup carries the brand disc", /class="nv-wm-mark"/.test(SRC));
  ok("markup carries the handle capsule", /class="nv-wm-handle"/.test(SRC));
  ok("the badge is never omitted (no early empty return)", (() => {
    const f = fn("watermarkHtml");
    return f.indexOf("return ''") === -1;
  })());
  ok("CSS styles the disc", /\.nv-wm-mark\s*\{/.test(CSS));
  ok("CSS styles the capsule", /\.nv-wm-handle\s*\{/.test(CSS));
  ok("the disc uses the brand gradient", /linear-gradient\(135deg, #7c5cff/.test(CSS));
  ok("the mark never eats a tap", /\.nv-watermark\s*\{[\s\S]{0,400}?pointer-events:\s*none/.test(CSS));
  ok("the drift is disabled on the native WebView",
    /html\.nexa-native \.nv-watermark\s*\{[\s\S]{0,200}?animation:\s*none/.test(CSS));
  ok("the drift respects reduced motion",
    /prefers-reduced-motion[\s\S]{0,300}?\.nv-watermark\s*\{\s*animation:\s*none/.test(CSS));
}

console.log("\n7) the download goes to the device, not a preview");
{
  ok("downloadVideo prefers the shared device-save helper",
    /function downloadVideo[\s\S]{0,900}?window\.nexaDownloadMedia/.test(SRC));
  ok("the native shell is a fallback", /nexaNativeDownload/.test(SRC));
  ok("the watermarked URL is what gets saved",
    /const marked = watermarkedVideoUrl\(v\.videoUrl, v\);[\s\S]{0,200}?const url = marked \|\| v\.videoUrl/.test(SRC));
}

console.log("");
if (fail) { console.log("\u2717 FAILED \u2014 " + pass + " passed, " + fail + " failed"); process.exit(1); }
console.log("\u2713 PASSED \u2014 " + pass + " passed, 0 failed");
