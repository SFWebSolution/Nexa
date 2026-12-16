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
   shipped code, not a copy of it. The `async` prefix is included when present,
   otherwise an `async function` is silently reported as a plain one. */
function fn(name) {
  const m = SRC.match(new RegExp("(?:async\\s+)?function\\s+" + name + "\\s*\\("));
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
  /* The download is a three-step fallback chain, and each step exists for a
     reason. Animated render first (the mark actually moves), static Cloudinary
     burn-in second (works when the browser cannot re-encode), untouched
     original last (a download must never fail). Locking the ORDER matters: if
     the static path ever moves ahead of the animated one, the mark silently
     goes back to being a frozen label. */
  const dl = fn("downloadVideo") || "";
  ok("downloadVideo is async so it can render before saving", /^async\s+function/.test(dl));
  ok("the animated render is attempted first",
    dl.indexOf("renderWatermarkedBlob(") !== -1 &&
    dl.indexOf("renderWatermarkedBlob(") < dl.indexOf("watermarkedVideoUrl("));
  ok("a successful render is saved as a Blob, not a URL",
    /if \(blob\) \{\s*saveBlob\(blob, name\)/.test(dl));
  ok("the static transform is the fallback", /const marked = watermarkedVideoUrl\(v\.videoUrl, v\)/.test(dl));
  ok("the clean original is the last resort",
    /const url = marked \|\| v\.videoUrl/.test(dl));
  ok("the device-save helper is still used for the URL paths",
    dl.indexOf("window.nexaDownloadMedia") !== -1);
  ok("the native shell is a fallback", /nexaNativeDownload/.test(dl));

  /* Long clips must not make a phone grind: the animated path is capped and
     anything over it goes straight to the server-side still mark. */
  ok("the animated path is capped by clip length",
    /dur <= WM_MAX_ANIMATED_SEC/.test(dl));
  ok("a clip with no duration recorded skips the render",
    /dur > 0/.test(dl));
}

console.log("\n10) the animated mark matches the on-screen mark");
{
  /* drawWmFrame is the burned-in twin of .nv-watermark. If these drift, the
     downloaded clip stops looking like the app. */
  const draw = fn("drawWmFrame") || "";
  ok("the frame painter exists", draw.length > 0);
  ok("it uses the real violet end of the gradient", /#7c5cff/.test(draw));
  ok("it uses the real cyan end of the gradient", /#22d3ee/.test(draw));
  ok("the capsule keeps the violet->dark wash",
    /rgba\(124,92,255,0\.82\)/.test(draw) && /rgba\(12,16,28,0\.72\)/.test(draw));
  ok("it draws the brand N", /fillText\('N'/.test(draw));
  ok("the handle is prefixed with @", /'@' \+ handle/.test(draw));
  ok("it scales off frame width so 720p and 1080p match",
    /const s = W \/ 400/.test(draw));
  ok("it is positioned top-left like the CSS",
    /const x0 = Math\.round\(12 \* s\)/.test(draw) &&
    /const y0 = Math\.round\(12 \* s\)/.test(draw));

  /* The motion itself: the capsule must be displaced by a time-driven amount,
     otherwise this is just the static mark drawn in a new way. */
  ok("the capsule position is time-driven", /const t = elapsedMs % CYCLE/.test(draw));
  ok("it travels the width of the frame", /const travel = Math\.max\(0, W -/.test(draw));
  ok("it eases rather than sliding linearly", /Math\.pow\(-2 \* p \+ 2, 2\)/.test(draw));
  ok("it fades before looping back", /const alpha = t > CYCLE - FADE/.test(draw));

  /* Sample the real function across a cycle and prove the x position moves. */
  const sandbox2 = {};
  new Function("exports", draw + "\nexports.draw = drawWmFrame;")(sandbox2);
  const xs = [];
  const ctx = {
    save(){}, restore(){}, beginPath(){}, moveTo(x){ xs.push(x); }, lineTo(){},
    arc(){}, closePath(){}, fill(){}, fillText(){},
    measureText(){ return { width: 60 }; },
    createLinearGradient(){ return { addColorStop(){} }; },
    set font(v){}, get font(){ return ""; },
    set textBaseline(v){}, set textAlign(v){}, set fillStyle(v){},
    set shadowColor(v){}, set shadowBlur(v){}, set shadowOffsetY(v){},
    set globalAlpha(v){}
  };
  [0, 1500, 3000, 4500].forEach(ms => sandbox2.draw(ctx, 720, 1280, "chidi_ok", ms));
  const first = xs[0];
  const last = xs[xs.length - 1];
  ok("the capsule genuinely moves across the frame", last > first + 50,
    "first=" + first + " last=" + last);
}

console.log("\n11) the encoder targets a file phones can actually open");
{
  /* `video/mp4` alone makes Chrome encode VP9 inside an mp4 - it plays in the
     browser and then fails in the gallery. Only the avc1 codec parameter
     selects real H.264. This was caught by inspecting the produced file:
     bare mp4 gave "vp9 (Profile 0)", avc1 gave "h264 (Constrained Baseline)". */
  const mime = fn("wmMime") || "";
  ok("the encoder exists", mime.length > 0);
  ok("it asks for H.264 by codec name, not just the container",
    /'video\/mp4;codecs=avc1'/.test(mime));
  ok("bare video/mp4 is not offered (it silently yields VP9)",
    !/^\s*'video\/mp4',\s*$/m.test(mime));
  ok("the bare avc1 entry is tried before any webm",
    mime.indexOf("codecs=avc1") < mime.indexOf("video/webm"));
  ok("webm is only a last resort",
    mime.lastIndexOf("'video/webm'") > mime.indexOf("codecs=vp9"));

  /* Audio must survive the re-encode. The source element is muted so the user
     hears nothing while it renders, and captureStream() still yields the real
     samples - measured RMS 0.0881 muted vs unmuted, identical. */
  const render = fn("renderWatermarkedBlob") || "";
  ok("the render mutes the source so it is silent on screen", /video\.muted = true/.test(render));
  ok("the source audio track is carried onto the canvas stream",
    /getAudioTracks\(\)\.forEach\(t => stream\.addTrack\(t\)\)/.test(render));
  ok("a failed render returns null instead of throwing",
    /catch \(e\) \{\s*return null;/.test(render));
  ok("it cleans up the object URL", /URL\.revokeObjectURL\(objUrl\)/.test(render));
}

console.log("\n12) the paint loop survives a backgrounded tab");
{
  /* requestAnimationFrame STOPS firing when the tab is backgrounded (switching
     apps mid-download). captureStream keeps recording regardless, so the clip
     came out as one frozen frame with a moving badge. Measured: rAF throttled
     to 20 frames produced a 173KB file instead of 1.37MB. A timer keeps
     painting because timers only get rate-limited, not suspended. */
  const render = fn("renderWatermarkedBlob") || "";
  ok("the frame loop is a timer, not rAF", /ticker = setInterval\(paint/.test(render));
  ok("it no longer calls requestAnimationFrame", !/requestAnimationFrame\s*\(/.test(render));
  ok("the timer is cleared when the clip ends", /clearInterval\(ticker\)/.test(render));
  ok("the timer is also cleared on the error path", /if \(ticker\) clearInterval\(ticker\)/.test(render));

  /* If the timer is starved anyway (hidden tab on a throttled device), most of
     the clip is unpainted - worse than no animation. Decline and let the caller
     fall back to the static mark. */
  ok("it counts the frames it actually painted", /painted\+\+/.test(render));
  ok("a mostly-unpainted render is declined",
    /painted < dur \* WM_FPS \* 0\.5\) return null/.test(render));
  ok("the guard reads the real duration", /const dur = Number\(video\.duration\)/.test(render));
  ok("an unknown duration does not trip the guard",
    /isFinite\(dur\) && dur > 0 &&/.test(render));
}

console.log("\n13) the user can see it working");
{
  /* A 30s clip takes ~30s to re-encode. With a bare spinner and no percentage,
     the download looks identical to "nothing happened" - which is exactly how
     a shipped, working feature got reported as "I see no changes". */
  const render = fn("renderWatermarkedBlob") || "";
  const dl = fn("downloadVideo") || "";

  ok("the render reports progress as it paints",
    /if \(typeof onProgress === 'function'\) \{\s*const total = Number\(video\.duration\)/.test(render));
  ok("progress is driven by the real playhead", /video\.currentTime \/ total/.test(render));
  ok("it is throttled so it does not fire per frame", /frac - lastFrac >= 0\.02/.test(render));
  ok("downloadVideo passes a progress handler",
    /renderWatermarkedBlob\(v\.videoUrl, v, showPct\)/.test(dl));
  ok("the handler writes a percentage onto the button", /nv-dl-pct/.test(dl));
  ok("the percentage is clamped to 1..100",
    /Math\.max\(1, Math\.min\(100, Math\.round\(frac \* 100\)\)\)/.test(dl));
}

console.log("");
if (fail) { console.log("\u2717 FAILED \u2014 " + pass + " passed, " + fail + " failed"); process.exit(1); }
console.log("\u2713 PASSED \u2014 " + pass + " passed, 0 failed");
