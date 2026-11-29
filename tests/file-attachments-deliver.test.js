/**
 * Chat file attachments must actually be downloadable.
 *
 * Cloudinary's free tier BLOCKS DELIVERY of a specific set of extensions with
 * HTTP 401 ("Untrusted File Access" / "deny or ACL failure") even though the
 * upload succeeds and returns a URL. The chat then shows a file card whose
 * download can never work — which surfaced to users as "Couldn't load this
 * media. Check your connection and try again" while their network was fine.
 *
 * uploadFile() therefore stores any extension that is not on a known-safe
 * allow-list as `<name>.dat`, which delivers normally. The real filename still
 * travels on the message (msg.fileName), so nothing visible changes.
 *
 * The blocked list below is MEASURED against the live account
 * (doasf3d1u / NeuroStack), not guessed:
 *   upload OK + delivery 401 : pdf zip rar 7z
 *   upload rejected outright : apk ipa
 *   upload OK + delivery 200 : docx xlsx pptx odt epub jar txt csv json xml
 *                              html js css py sql md log srt vtt ics yaml
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");
const APP = fs.readFileSync(path.join(ROOT, "app-main.js"), "utf8");

let passed = 0;
const failures = [];
function t(name, fn) {
  try { fn(); passed++; }
  catch (e) { failures.push(name + " — " + e.message); }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }

// Pull the REAL implementation out of app-main.js instead of re-declaring it,
// so this test fails if the shipped code changes.
function extract(name, kind) {
  const idx = APP.indexOf(`${kind} ${name}`);
  assert(idx > -1, `${name} not found in app-main.js`);
  const start = APP.indexOf("{", APP.indexOf(")", idx));
  let depth = 0;
  for (let i = start; i < APP.length; i++) {
    if (APP[i] === "{") depth++;
    else if (APP[i] === "}") {
      depth--;
      if (depth === 0) return APP.slice(idx, i + 1);
    }
  }
  throw new Error("unbalanced braces for " + name);
}

const ctx = vm.createContext({ console, safeMediaUrl: (u) => String(u || "") });
vm.runInContext(extract("NEXA_SAFE_UPLOAD_EXT", "const").replace(/^const /, "var ") +
  "\n" + extract("nexaUploadName", "function") +
  "\n" + extract("mediaErrorHtml", "function"), ctx);
const uploadName = ctx.nexaUploadName;
const errorHtml = ctx.mediaErrorHtml;

const file = (name) => ({ name });

console.log("File attachments: blocked extensions are stored so they deliver\n");

// --- extensions Cloudinary refuses to serve ---------------------------------
t("blocked extensions are renamed to .dat", () => {
  ["report.pdf", "archive.zip", "bundle.rar", "stuff.7z", "app.apk", "x.ipa"].forEach((n) => {
    const out = uploadName(file(n));
    assert(/\.dat$/.test(out), `${n} was NOT renamed (got ${out})`);
  });
});

t("the real extension is dropped, not appended after a dot", () => {
  assert(uploadName(file("report.pdf")) === "report.dat", "pdf rename wrong");
  assert(uploadName(file("a.b.c.zip")) === "a.b.c.dat", "multi-dot rename wrong");
  assert(uploadName(file("archive.tar.gz")) === "archive.tar.dat", "tar.gz rename wrong");
});

t("case does not matter", () => {
  ["REPORT.PDF", "Archive.Zip", "x.RAR", "y.7Z", "z.Apk"].forEach((n) => {
    assert(/\.dat$/.test(uploadName(file(n))), `${n} was not renamed`);
  });
});

// --- extensions that deliver fine must NOT be renamed -----------------------
t("known-good extensions keep their real name", () => {
  const safe = [
    "photo.jpg", "photo.jpeg", "photo.png", "anim.gif", "pic.webp", "pic.heic",
    "pic.bmp", "pic.tiff", "icon.svg",
    "clip.mp4", "clip.mov", "clip.webm", "clip.mkv", "clip.avi",
    "song.mp3", "song.wav", "song.m4a", "song.aac", "song.ogg", "song.opus", "song.flac",
    "doc.docx", "doc.doc", "sheet.xlsx", "sheet.xls", "deck.pptx", "deck.ppt",
    "doc.odt", "sheet.ods", "deck.odp", "book.epub", "lib.jar",
    "notes.txt", "data.csv", "data.json", "data.xml", "page.html", "app.js",
    "style.css", "script.py", "query.sql", "README.md", "run.log",
    "subs.srt", "subs.vtt", "cal.ics", "conf.yaml", "conf.yml"
  ];
  safe.forEach((n) => {
    assert(uploadName(file(n)) === n, `${n} should NOT be renamed (got ${uploadName(file(n))})`);
  });
});

t("audio keeps its extension so it still plays inline in chat", () => {
  ["voice.mp3", "voice.ogg", "voice.opus", "voice.m4a", "voice.wav"].forEach((n) => {
    assert(uploadName(file(n)) === n, `${n} must keep its extension for the inline player`);
  });
});

// --- no extension / odd input ----------------------------------------------
t("a name with no extension gets .dat", () => {
  assert(uploadName(file("Makefile")) === "Makefile.dat", "extensionless not handled");
});

t("a dotfile is not treated as an extension", () => {
  assert(uploadName(file(".gitignore")) === ".gitignore.dat", "dotfile mishandled");
});

t("missing name falls back instead of throwing", () => {
  [undefined, null, {}, { name: "" }].forEach((f) => {
    const out = uploadName(f);
    assert(typeof out === "string" && out.length > 0, "no fallback for " + JSON.stringify(f));
  });
});

t("a unicode filename is still renamed correctly", () => {
  // Cloudinary assigns its own public_id, so a non-ASCII name uploads fine —
  // it just still needs the blocked extension stripped.
  assert(uploadName(file("fïlé.pdf")) === "fïlé.dat", "unicode name mishandled");
  assert(uploadName(file("文件.zip")) === "文件.dat", "CJK name mishandled");
});

// --- structural: the rename is actually wired into the upload --------------
t("uploadFile sends the renamed filename to the CDN", () => {
  const idx = APP.indexOf("function uploadFile");
  const body = APP.slice(idx, idx + 1200);
  assert(/form\.append\(\s*["']file["']\s*,\s*file\s*,\s*uploadName\s*\)/.test(body),
    "uploadFile does not pass the renamed filename as the FormData name");
});

t("an opaque upload is pinned to /raw/upload", () => {
  // `auto` sniffs CONTENT: a PDF is routed to /image/upload even when it is
  // named .dat, and PDF delivery is blocked there. Measured against the live
  // account — the rename alone still 401s, raw delivers 200. This pairing is
  // the whole fix, so guard it explicitly.
  const idx = APP.indexOf("function uploadFile");
  const body = APP.slice(idx, idx + 1200);
  assert(/\$\{CLOUD_NAME\}\/\$\{endpoint\}\/upload/.test(body),
    "upload URL no longer uses the endpoint variable");
  assert(/uploadName\s*!==\s*file\.name\s*\?\s*["']raw["']\s*:\s*["']auto["']/.test(body),
    "endpoint is not derived from whether the file was renamed");
});

t("a known-good file still goes through auto (so images stay optimised)", () => {
  const idx = APP.indexOf("function uploadFile");
  const body = APP.slice(idx, idx + 1200);
  assert(/["']auto["']/.test(body), "auto endpoint was dropped entirely");
});

t("the real filename is still what the message carries", () => {
  // The send path must keep storing the user-visible name, not the .dat upload
  // name, or the recipient sees a useless "report.dat" in their chat.
  const idx = APP.indexOf("async function sendMediaComposer");
  assert(idx > -1, "sendMediaComposer missing");
  const body = APP.slice(idx, idx + 4000);
  assert(/fileName:\s*file\.name/.test(body),
    "send path no longer stores the real filename on the message");
  assert(!/fileName:\s*nexaUploadName\(/.test(body),
    "the .dat upload name must never be used as the visible filename");
});

// --- error copy no longer blames the user's connection for a CDN refusal ---
t("a 401/403/404 does not tell the user to check their connection", () => {
  [401, 403, 404].forEach((status) => {
    const html = errorHtml("https://res.cloudinary.com/x/report.pdf", { status });
    assert(/no longer available/.test(html), status + " should read as unavailable");
    assert(!/Check your connection/.test(html), status + " still blames the connection");
    assert(html.includes("HTTP " + status), status + " code not shown");
  });
});

t("a network failure still says to check the connection", () => {
  const html = errorHtml("https://res.cloudinary.com/x/photo.jpg", new Error("timeout"));
  assert(/Check your connection/.test(html), "network copy was lost");
  assert(!/no longer available/.test(html), "a network error must not read as a dead file");
});

t("the error view always offers a way out", () => {
  const html = errorHtml("https://res.cloudinary.com/x/report.pdf", { status: 401 });
  assert(/Open in new tab/.test(html), "escape hatch missing");
});

t("the URL is sanitized before landing in the error markup", () => {
  let seen = null;
  const probe = vm.createContext({
    console,
    safeMediaUrl: (u) => { seen = u; return "SANITIZED"; }
  });
  vm.runInContext(extract("mediaErrorHtml", "function"), probe);
  const html = probe.mediaErrorHtml('javascript:alert(1)"onmouseover="x', { status: 401 });
  assert(seen !== null, "safeMediaUrl was not used");
  assert(!/javascript:alert/.test(html), "raw URL leaked into the error markup");
});

t("both viewer paths render the shared error", () => {
  const uses = (APP.match(/mediaErrorHtml\(/g) || []).length;
  assert(uses >= 2, `mediaErrorHtml should be called by both viewers, found ${uses}`);
  assert(!/Couldn\\'t load this media\. Check your connection/.test(APP),
    "a raw hard-coded error string is still inlined");
});

t("media fetches cannot hang forever", () => {
  assert(/fetchWithTimeout\(/.test(APP), "fetch has no timeout");
  const idx = APP.indexOf("function fetchWithTimeout");
  assert(/AbortController/.test(APP.slice(idx, idx + 500)), "no abort wiring");
});

console.log("");
if (failures.length) {
  failures.forEach((f) => console.log("✗ " + f));
  console.log(`\n✗ FAILED — ${passed} passed, ${failures.length} failed`);
  process.exit(1);
}
console.log(`✓ PASSED — ${passed} passed, 0 failed`);
