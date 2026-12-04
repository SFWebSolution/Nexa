/**
 * Social share cards (Open Graph / Twitter).
 *
 * When a Nexa link is pasted into WhatsApp (chat or status), Telegram, iMessage,
 * Slack or X, the preview card is built ONLY from the static HTML the crawler
 * fetches -- crawlers do NOT run JavaScript. So the tags must be in the markup,
 * and the image they point at must be light enough to fetch.
 *
 * This suite guards the three ways this silently breaks:
 *   1. A shareable page has no og: tags at all (join.html had ZERO -- and it is
 *      THE link people share).
 *   2. og:image points at a file that does not exist / is too heavy.
 *   3. The declared image dimensions don't match the real file, so clients
 *      reserve the wrong box and letterbox the card.
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
let passed = 0;
const failures = [];
function t(name, fn) {
  try { fn(); passed++; }
  catch (e) { failures.push(name + " — " + e.message); }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }
function eq(a, b, msg) { if (a !== b) throw new Error(`${msg} (expected ${JSON.stringify(b)}, got ${JSON.stringify(a)})`); }

const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");

function meta(html, attr, key) {
  const re = new RegExp(`<meta\\s+${attr}="${key.replace(/[:]/g, ":")}"\\s+content="([^"]*)"`);
  const m = html.match(re);
  return m ? m[1] : null;
}

// Pages a user can plausibly share into a chat.
const SHAREABLE = ["index.html", "join.html", "signup.html", "login.html", "watch.html"];

// --- image header parsing (no dependencies) --------------------------------
function imageInfo(file) {
  const buf = fs.readFileSync(path.join(ROOT, file));
  const isPng = buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (isPng) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), bytes: buf.length, kind: "png" };
  }
  // JPEG: walk the segment markers to the SOF frame header.
  const isJpeg = buf[0] === 0xff && buf[1] === 0xd8;
  assert(isJpeg, file + " is neither PNG nor JPEG");
  let off = 2;
  while (off < buf.length) {
    if (buf[off] !== 0xff) { off++; continue; }
    const marker = buf[off + 1];
    const len = buf.readUInt16BE(off + 2);
    // SOF0..SOF15, excluding DHT(c4) DAC(cc) and RSTn
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xcc) {
      return {
        width: buf.readUInt16BE(off + 7),
        height: buf.readUInt16BE(off + 5),
        bytes: buf.length,
        kind: "jpeg"
      };
    }
    off += 2 + len;
  }
  throw new Error("no SOF marker in " + file);
}

console.log("Social share cards\n");

// --- every shareable page carries the tags --------------------------------
SHAREABLE.forEach((page) => {
  t(`${page} declares og:image`, () => {
    const html = read(page);
    const img = meta(html, "property", "og:image");
    assert(img, `${page} has no og:image — WhatsApp will show a bare URL`);
  });

  t(`${page} declares og:title and og:description`, () => {
    const html = read(page);
    assert(meta(html, "property", "og:title"), `${page} missing og:title`);
    assert(meta(html, "property", "og:description"), `${page} missing og:description`);
  });

  t(`${page} declares og:url and og:type`, () => {
    const html = read(page);
    assert(meta(html, "property", "og:url"), `${page} missing og:url`);
    eq(meta(html, "property", "og:type"), "website", `${page} og:type`);
  });

  t(`${page} requests a large Twitter card`, () => {
    const html = read(page);
    eq(meta(html, "name", "twitter:card"), "summary_large_image",
      `${page} needs summary_large_image or X shows a tiny thumbnail`);
  });

  t(`${page} does not duplicate og:image`, () => {
    const html = read(page);
    const n = (html.match(/property="og:image"/g) || []).length;
    eq(n, 1, `${page} og:image count`);
  });
});

// --- the image itself ------------------------------------------------------
t("the preview image exists and decodes", () => {
  assert(fs.existsSync(path.join(ROOT, "social-preview.jpg")), "social-preview.jpg missing");
  imageInfo("social-preview.jpg");
});

t("the preview image is light enough for WhatsApp to fetch", () => {
  // WhatsApp's scraper is known to skip heavy images; ~300 KB is the budget.
  const info = imageInfo("social-preview.jpg");
  const kb = info.bytes / 1024;
  assert(kb < 300, `social-preview.jpg is ${kb.toFixed(0)} KB, over the ~300 KB budget`);
  assert(kb > 8, `social-preview.jpg is only ${kb.toFixed(0)} KB — suspiciously small`);
});

t("the declared og:image dimensions match the real file", () => {
  const info = imageInfo("social-preview.jpg");
  const html = read("index.html");
  eq(Number(meta(html, "property", "og:image:width")), info.width, "og:image:width");
  eq(Number(meta(html, "property", "og:image:height")), info.height, "og:image:height");
});

t("the preview image is SQUARE (WhatsApp Status is a square/tall canvas)", () => {
  // A 1.91:1 banner renders in Status as a thin strip with a ~70px logo.
  // A square card renders the mark large, which is the whole point.
  const info = imageInfo("social-preview.jpg");
  const ratio = info.width / info.height;
  assert(Math.abs(ratio - 1.0) < 0.02,
    `ratio ${ratio.toFixed(3)} is not 1:1 — Status will render it small`);
  assert(info.width >= 1200, `width ${info.width} is below the 1200px recommendation`);
  assert(info.height >= 1200, `height ${info.height} is below the 1200px recommendation`);
});

// --- tags must be STATIC, not injected at runtime --------------------------
t("join.html carries its og tags in static markup, not via JavaScript", () => {
  // Crawlers never execute the page's JS, so a runtime document.title or a
  // JS-injected <meta> is invisible to WhatsApp.
  const html = read("join.html");
  const headEnd = html.indexOf("</head>");
  const imgIdx = html.indexOf('property="og:image"');
  assert(imgIdx > -1, "join.html has no og:image at all");
  assert(imgIdx < headEnd, "join.html og:image is not inside <head>");
  assert(!/document\.title\s*=/.test(html.slice(0, headEnd)),
    "join.html sets the title at runtime — crawlers will not see it");
});

t("og tags sit early in <head>, not after large inline CSS", () => {
  // Some scrapers cap how many bytes they read. index.html carries a big
  // inline <style>; tags placed after it could be truncated away.
  SHAREABLE.forEach((page) => {
    const raw = fs.readFileSync(path.join(ROOT, page));
    const off = raw.indexOf('property="og:image"');
    assert(off > 0 && off < 4096,
      `${page} og:image is ${off} bytes in — move it right after </title>`);
    assert(off < raw.indexOf("</head>"), `${page} og:image must be inside <head>`);
  });
});

// --- the image URL must resolve ------------------------------------------
t("og:image points at the canonical host, not a relative path", () => {
  SHAREABLE.forEach((page) => {
    const img = meta(read(page), "property", "og:image");
    assert(/^https:\/\//.test(img),
      `${page} og:image must be absolute (crawlers do not resolve relative URLs): ${img}`);
  });
});

t("every og:image URL points at a file that exists in the repo", () => {
  const seen = new Set();
  SHAREABLE.forEach((page) => {
    const img = meta(read(page), "property", "og:image");
    const file = img.split("?")[0].split("/").pop();
    if (seen.has(file)) return;
    seen.add(file);
    assert(fs.existsSync(path.join(ROOT, file)),
      `${page} og:image references ${file}, which is not in the repo`);
  });
});

t("all pages use the same preview image and cache-busting version", () => {
  const urls = SHAREABLE.map((p) => meta(read(p), "property", "og:image"));
  const unique = new Set(urls);
  eq(unique.size, 1, "pages disagree on the preview image: " + [...unique].join(", "));
});

// --- the generator is reproducible ---------------------------------------
t("the generator script exists so the card can be regenerated", () => {
  assert(fs.existsSync(path.join(ROOT, "scripts", "make-social-preview.py")),
    "scripts/make-social-preview.py missing");
  assert(fs.existsSync(path.join(ROOT, "scripts", "inject-og-tags.py")),
    "scripts/inject-og-tags.py missing");
});

// --- shared LINKS resolve to per-entity cards ------------------------------
// A shared link must (a) look like the entity it describes and (b) still carry
// per-entity og: tags. Those pull in opposite directions on a static host, so
// the link points at the entity's OWN page (profile.html?id=...) and the
// backend answers crawlers on that same URL with the real tags + card.
t("share links point at the entity's own page, not the backend", () => {
  const src = read("app-main.js");
  assert(/function nexaSharePageUrl\(kind, id\)/.test(src), "nexaSharePageUrl missing");
  assert(/NEXA_SHARE_PAGE_FILES = \{/.test(src), "the kind -> page map is missing");
  for (const kind of ["profile", "channel", "group", "video"]) {
    assert(new RegExp(kind + ': "' + kind + '\\.html"').test(src),
      kind + " must map to its own page");
  }
  assert(/NEXA_STATIC_ORIGIN \+ '\/' \+ file \+ '\?id='/.test(src),
    "nexaSharePageUrl must build <page>?id=<id>");
  // The backend host must never appear in a link a user shares.
  assert(!/NEXA_SHARE_ORIGIN/.test(src), "the backend share origin must be gone");
  // Every share entry point must go through it.
  assert(/nexaSharePageUrl\(\x27profile\x27/.test(src), "profile share must use a share page");
  assert(/return nexaSharePageUrl\(kind, code\)/.test(src), "join links must use a share page");
});

t("video share links use video.html", () => {
  const src = read("nexa-videos.js");
  assert(/SHARE_PAGE_ORIGIN \+ '\/video\.html\?id=' \+ encodeURIComponent\(id\)/.test(src),
    "video share must point at video.html?id=<id>");
  assert(!/\/s\/video\//.test(src), "video share must not use the backend /s/ route");
  assert(!/watch\.html\?v=/.test(src), "video share must not fall back to watch.html");
});

t("the four share pages exist and hand off to the app", () => {
  for (const kind of ["profile", "channel", "group", "video"]) {
    const page = read(kind + ".html");
    assert(/new URLSearchParams\(location\.search\)\.get\("id"\)/.test(page),
      kind + ".html must read ?id=");
    // Built by concatenation, so assert the two halves that make it work.
    assert(/"intent:\/\/"/.test(page), kind + ".html must build an intent:// URL");
    assert(/package=com\.nexa\.messenger/.test(page),
      kind + ".html must target the Android package");
    assert(/browser_fallback_url=/.test(page),
      kind + ".html must fall back to the browser when the app is absent");
    assert(/"nexa:\/\/"/.test(page), kind + ".html must try the custom scheme");
    assert(/visibilitychange/.test(page),
      kind + ".html must detect a successful hand-off, not just time out");
    assert(/NexaMobileNative/.test(page),
      kind + ".html must not hand off when already inside the app");
  }
});

t("share pages carry NO og tags (the backend injects the real ones)", () => {
  for (const kind of ["profile", "channel", "group", "video"]) {
    const page = read(kind + ".html");
    // A generic og:image here would override the per-entity card and make every
    // link preview identically -- the bug this design avoids.
    assert(!/property="og:/.test(page), kind + ".html must not declare og tags");
  }
});

t("a signed-out share link survives sign-in", () => {
  const src = read("app-main.js");
  assert(/login\.html\?next=/.test(src), "signed-out visits must preserve the destination");
});

t("no share path falls back to a bare app URL", () => {
  const src = read("app-main.js");
  const fn = src.slice(src.indexOf("async function shareChannelPost"));
  const body = fn.slice(0, fn.indexOf("\n}"));
  assert(!/url:\s*window\.location\.href/.test(body),
    "shareChannelPost must share the channel share page, not window.location.href");
  assert(/nexaJoinUrl\('joinChannel', selectedChannel\.id\)/.test(body),
    "shareChannelPost must fall back to the channel share page");
});

t("the card uses the real brand logo, not a placeholder", () => {
  const src = read("scripts/make-social-preview.py");
  assert(/icon-512\.png/.test(src), "generator must use icon-512.png");
});

console.log("");
if (failures.length) {
  failures.forEach((f) => console.log("✗ " + f));
  console.log(`\n✗ FAILED — ${passed} passed, ${failures.length} failed`);
  process.exit(1);
}
console.log(`✓ PASSED — ${passed} passed, 0 failed`);
