/* Video watermark invariants.
 *
 * The bug these lock down: the burned-in download mark used Cloudinary
 * transform syntax that LOOKS right but silently renders nothing.
 *   WRONG: l_text:Arial_26_bold:Label/co_rgb:FFFFFF/fl_layer_apply,...
 *   RIGHT: l_text:Arial_26_bold:Label,co_rgb:FFFFFF/fl_layer_apply,...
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

  /* Top-left, matching where the on-screen badge sits. A bottom-right mark made
     a download look like a different watermark from the clip being watched. */
  ok("the layer is positioned top-left, like the on-screen badge",
    /fl_layer_apply,g_north_west/.test(out), out);
  ok("it is not bottom-right any more", !/g_south_east/.test(out), out);
  ok("the transform sits before the version segment",
    out.indexOf("/video/upload/q_auto:best/") !== -1 &&
    out.indexOf("/video/upload/q_auto:best/") < out.indexOf("/v1234/"), out);
  ok("quality is pinned (an overlay forces a re-encode)",
    out.indexOf("q_auto:best") !== -1);
}

console.log("\n3) the mark is transparent and its layers align");
{
  const out = wm(CLD, { authorUsername: "chidi_ok" });
  const layers = out.match(/l_text:[^/]+/g) || [];

  /* TWO layers, both the SAME text at the SAME size, differing only in colour
     and by a 3px offset. That is a drop shadow: it keeps the words readable
     over bright footage without any plate over the picture. (An earlier
     design used one layer with b_rgb:7C5CFF, which painted a solid violet
     rectangle - measured at 18,455 flat-violet pixels on a real render.) */
  ok("exactly two layers (shadow + face)", layers.length === 2, String(layers.length));
  ok("neither layer paints a background plate",
    !layers.some(l => /b_rgb/.test(l)), out);

  /* Alignment: the old "two layers cannot be aligned" problem was two DIFFERENT
     strings at DIFFERENT sizes. Same-size copies of the same string can only
     differ by their offset, so they are aligned by construction. */
  const sizes = layers.map(l => (l.match(/Arial_(\d+)_/) || [])[1]);
  ok("both layers use the same font size", sizes.length === 2 && sizes[0] === sizes[1],
    sizes.join(" vs "));
  const texts = layers.map(l => decodeURIComponent(l.split(":")[1].replace(/^Arial_\d+_bold:/, "").split(",")[0]));
  ok("both layers carry the same string", texts.length === 2 && texts[0] === texts[1],
    texts.join(" vs "));

  ok("the shadow is translucent black", /co_rgb:00000060/.test(out), out);
  ok("the face is white", /co_rgb:FFFFFF/.test(out));
  ok("the shadow sits offset from the face",
    /x_47,y_47/.test(out) && /x_44,y_44/.test(out), out);
  ok("the brand and the handle share the same string",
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

console.log("\n7) the duration badge does not cover the watermark");
{
  /* The badge used to be an opaque 46%-black pill at top:16px/left:14px, which
     is inside the watermark badge (top:12px/left:12px, 26px tall). Measured at
     390px: pill x14-102 y16-36, watermark x12-119 y12-38, so the pill covered
     88% of the mark and blanked that corner of the video. */
  const i = CSS.indexOf(".nv-dur {");
  ok("the .nv-dur rule exists", i !== -1);
  const block = CSS.slice(i, CSS.indexOf("}", i) + 1);

  ok("it is no longer the opaque 46% plate",
    !/rgba\(0,\s*0,\s*0,\s*0\.46\)/.test(block), block);

  /* Where it can live is constrained by real furniture: the top-right holds
     .nv-focus + .nv-sound, the right column is .nv-rail down to the bottom,
     and the bottom-left is the caption. The free zone is under the mark. */
  const top = block.match(/top:\s*(\d+)px/);
  ok("it declares an explicit top", !!top);
  ok("top clears the 38px-tall mark", top && parseInt(top[1], 10) >= 40,
    "got " + (top ? top[1] : "none") + "px; the mark ends at 38px");

  ok("its scrim lets the picture through (<= 30%)",
    (() => {
      const m = block.match(/background:\s*rgba\(0,\s*0,\s*0,\s*([\d.]+)\)/);
      return !m || parseFloat(m[1]) <= 0.30;
    })(), block);

  ok("it is still non-interactive", /pointer-events:\s*none/.test(block));
  ok("the blur is dropped on the native WebView",
    /html\.nexa-native \.nv-dur\s*\{[^}]*backdrop-filter:\s*none/.test(CSS));
}

console.log("\n8) the readout is preserved, just relocated");
{
  /* The badge keeps its "watched / total" readout - that information is the
     reason the badge exists. Only its POSITION changed, so the assertions here
     protect the readout rather than its removal. */
  ok("the live paint still shows watched / total",
    /durEl\.textContent = fmtDur\(\(video\.currentTime \|\| 0\) \* 1000\) \+ . \/ . \+ fmtDur\(d \* 1000\)/.test(SRC));
  ok("the initial markup starts at 0:00 / total",
    /class="nv-dur">\x27 \+ \(v\.duration \? \x270:00 \/ \x27 \+ fmtDur/.test(SRC));
  ok("the badge is driven by the media clock",
    /video\.addEventListener\(.timeupdate., paint\)/.test(SRC) &&
    /video\.addEventListener\(.loadedmetadata., paint\)/.test(SRC));
}
console.log("\n9) the download goes to the device, not a preview");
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
