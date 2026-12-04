/**
 * Channel post captions.
 *
 * The media composer writes an author's caption to `caption` (the same field
 * 1:1 and group messages use), while a plain text broadcast writes `text`.
 * renderChannelPostsList read ONLY `post.text`, so every caption typed on a
 * channel photo/video was saved and then never shown -- it looked like the
 * caption box did nothing.
 *
 * This runs the REAL renderer against a stub DOM and asserts on the produced
 * markup, so it fails if the caption is dropped, double-escaped, or rendered
 * twice.
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");
let passed = 0;
const failures = [];
function t(name, fn) {
  try { fn(); passed++; }
  catch (e) { failures.push(name + " — " + e.message); }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }
function eq(a, b, msg) {
  if (a !== b) throw new Error(`${msg} (expected ${JSON.stringify(b)}, got ${JSON.stringify(a)})`);
}

const src = fs.readFileSync(path.join(ROOT, "app-main.js"), "utf8");

// Pull `function NAME(...) { ... }` (or `async function`) out by brace matching.
function extractFn(code, name) {
  const re = new RegExp("(?:async\\s+)?function\\s+" + name + "\\s*\\(");
  const m = re.exec(code);
  if (!m) throw new Error("function not found: " + name);
  let i = code.indexOf("{", m.index + m[0].length - 1);
  let depth = 0;
  for (let j = i; j < code.length; j++) {
    const c = code[j];
    if (c === "{") depth++;
    else if (c === "}") { depth--; if (depth === 0) return code.slice(m.index, j + 1); }
  }
  throw new Error("unbalanced braces for " + name);
}

// Minimal element stub: enough for innerHTML assignment + querySelector lookups.
function makeEl(tag) {
  const el = {
    tagName: tag, className: "", innerHTML: "", style: {}, children: [],
    dataset: {},
    setAttribute() {}, getAttribute() { return null; },
    appendChild(c) { this.children.push(c); c.parentNode = this; return c; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
  };
  return el;
}

function render(posts) {
  const box = makeEl("div");
  const sandbox = {
    console,
    Date, Math, JSON, Object, Array, String, Number, RegExp, Set, Map,
    document: {
      getElementById: (id) => (id === "messages" ? box : null),
      createElement: (tag) => makeEl(tag),
      querySelectorAll: () => [],
    },
    window: {},
    lucide: null,
    escapeHtml: (s) => String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;"),
    // Real escaping path: formatMessageText -> linkify escapes once at insertion.
    linkify: (s) => String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;"),
    formatMessageText: (s) => sandbox.linkify(s),
    safeMediaUrl: (u) => u,
    jsStr: (s) => String(s || "").replace(/\\/g, "\\\\").replace(/'/g, "\\'"),
    buildPollHTML: () => "",
    renderVoiceNotePlayer: () => makeEl("div"),
    maybeTranslationStrip: (id, text) =>
      text ? `<div class="msg-translation" data-translation-for="${id}"></div>` : "",
    detectLang: () => "en",
    getUserLang: () => "fr",
    getAutoTranslate: () => true,
    requestTranslation: () => {},
    recordPostView: () => {},
    currentUser: { uid: "me" },
    selectedChannel: { id: "c1", ownerUid: "me", admins: [] },
    buildChannelReactionPillsHTML: () => "",
    formatCount: (n) => String(n),
    formatFileSize: (b) => Math.round(b / 1000) + " KB",
    fileIconFor: () => "F",
    relTime: () => "now",
    getCommunitySeen: () => ({}),
    markCommunitySeen: () => {},
    scrollMessagesToBottom: () => {},
    window_nexaChannelPostsCache: null,
    safeImg: (u) => u,
    openPostCommentsToggle: () => {},
    toggleChannelPostReaction: () => {},
    openChannelComments: () => {},
    shareChannelPost: () => {},
    deleteChannelPost: () => {},
    editChannelPost: () => {},
    pinChannelPost: () => {},
    viewImg: () => {},
    viewVideo: () => {},
    showNotifToast: () => {},
    saveCommMsgCache: () => {},
    clearCommMsgCache: () => {},
    _nexaChannelPostsChannelId: "c1",
    requestAnimationFrame: (fn) => { try { fn(); } catch (e) {} return 0; },
    setTimeout: (fn) => { try { fn(); } catch (e) {} return 0; },
  };
  sandbox.globalThis = sandbox;

  const code = [
    extractFn(src, "renderChannelPostsList"),
  ].join("\n");

  const ctx = vm.createContext(sandbox);
  vm.runInContext(code + "\n;renderChannelPostsList(" + JSON.stringify(posts) + ");", ctx);
  return box.children.map((c) => c.innerHTML).join("\n");
}

console.log("Channel post captions\n");

const basePost = {
  id: "p1", authorUid: "other", authorName: "Nexa Design", createdAt: Date.now(),
  viewsCount: 3, commentsCount: 0, reactions: {},
};

// --- a caption on a photo is rendered -------------------------------------
t("a photo caption is rendered", () => {
  const html = render([{ ...basePost, image: "https://res.cloudinary.com/x/a.jpg", caption: "Sunset over Accra" }]);
  assert(/channel-post-text/.test(html), "no .channel-post-text block emitted");
  assert(/Sunset over Accra/.test(html), "caption text missing from the post");
});

// --- a caption on a video is rendered -------------------------------------
t("a video caption is rendered", () => {
  const html = render([{ ...basePost, video: "https://res.cloudinary.com/x/a.mp4", caption: "Behind the scenes" }]);
  assert(/Behind the scenes/.test(html), "video caption missing");
});

// --- text-only posts still work -------------------------------------------
t("a text-only broadcast still renders its text", () => {
  const html = render([{ ...basePost, text: "We shipped v2" }]);
  assert(/We shipped v2/.test(html), "plain text post lost its body");
});

// --- a caption is not rendered twice --------------------------------------
t("a caption is rendered exactly once", () => {
  const html = render([{ ...basePost, image: "https://res.cloudinary.com/x/a.jpg", caption: "Only once" }]);
  const hits = (html.match(/Only once/g) || []).length;
  eq(hits, 1, "caption appeared more than once");
});

// --- text wins when both exist (text posts also carry caption historically)
t("text takes precedence over a stale caption", () => {
  const html = render([{ ...basePost, text: "Real body", caption: "stale" }]);
  assert(/Real body/.test(html), "text body missing");
  assert(!/stale/.test(html), "stale caption leaked into a text post");
});

// --- an empty media post has no empty text block --------------------------
t("a captionless media post emits no empty text block", () => {
  const html = render([{ ...basePost, image: "https://res.cloudinary.com/x/a.jpg" }]);
  assert(!/channel-post-text/.test(html), "empty .channel-post-text block rendered for a captionless post");
});

// --- the caption is HTML-escaped ------------------------------------------
t("a caption is escaped, not injected as markup", () => {
  const html = render([{ ...basePost, image: "https://res.cloudinary.com/x/a.jpg", caption: "<img src=x onerror=alert(1)>" }]);
  assert(!/<img src=x onerror/.test(html), "caption was injected as raw HTML");
  assert(/&lt;img/.test(html), "caption was not escaped");
});

// --- the translation strip follows the caption ----------------------------
t("the translation strip is built from the caption, not an empty string", () => {
  const html = render([{ ...basePost, image: "https://res.cloudinary.com/x/a.jpg", caption: "Bonjour tout le monde" }]);
  assert(/data-translation-for="p1"/.test(html), "no translation strip for a captioned post");
});

t("a captionless media post has no translation strip", () => {
  const html = render([{ ...basePost, image: "https://res.cloudinary.com/x/a.jpg" }]);
  assert(!/data-translation-for/.test(html), "translation strip emitted with nothing to translate");
});

// --- structural: the renderer must consult `caption` ----------------------
// --- documents are broadcastable and render ------------------------------
t("a document broadcast renders a file card", () => {
  const html = render([{ ...basePost, fileUrl: "https://res.cloudinary.com/x/raw/upload/spec.pdf",
    fileName: "spec.pdf", fileSize: 240000, caption: "The new spec" }]);
  assert(/file-attach/.test(html), "no .file-attach card emitted for a document");
  assert(/spec\.pdf/.test(html), "file name missing from the card");
  assert(/The new spec/.test(html), "document caption missing");
});

t("a document card points at the real download url", () => {
  const html = render([{ ...basePost, fileUrl: "https://res.cloudinary.com/x/raw/upload/spec.pdf",
    fileName: "spec.pdf" }]);
  assert(/data-media-url="https:\/\/res\.cloudinary\.com/.test(html), "file card lost its media url");
});

t("the Document picker accepts groups and channels", () => {
  // A guard of `!selectedUser` made Document a silent no-op outside a 1:1 chat.
  const at = src.indexOf('document.getElementById("fileInput").addEventListener');
  assert(at > -1, "fileInput listener missing");
  const body = src.slice(at, at + 700);
  assert(/!selectedUser && !selectedGroup && !selectedChannel/.test(body),
    "fileInput still bails outside a 1:1 chat");
});

t("renderChannelPostsList reads post.caption", () => {  const fn = extractFn(src, "renderChannelPostsList");
  assert(/post\.caption/.test(fn), "renderer never reads post.caption");
});

t("the media composer still writes the caption field", () => {
  const fn = extractFn(src, "sendMediaComposer");
  assert(/extras\.caption = caption/.test(fn), "media composer stopped writing caption");
});

t("a voice broadcast keeps the caption the author typed", () => {
  const fn = extractFn(src, "sendVoice");
  assert(/const voiceCaption = ta \? ta\.value\.trim\(\)/.test(fn),
    "sendVoice must capture the composer text before clearing it");
  assert(/voiceCaption \|\| /.test(fn),
    "the broadcast body must prefer the typed caption over the fallback label");
  // The caption has to be read BEFORE the textarea is cleared, or it is always empty.
  const capAt = fn.indexOf("const voiceCaption");
  const clearAt = fn.indexOf('if (ta) ta.value = "";');
  assert(capAt > -1 && clearAt > -1 && capAt < clearAt,
    "the caption is read after the textarea is cleared");
});

t("channel voice broadcasts keep a body label", () => {
  const fn = extractFn(src, "sendVoice");
  assert(/sendChannelPostWithExtras\(\{[^}]*text:/.test(fn),
    "voice broadcast lost its label text");
});

console.log("");
if (failures.length) {
  failures.forEach((f) => console.log("✗ " + f));
  console.log(`\n✗ FAILED — ${passed} passed, ${failures.length} failed`);
  process.exit(1);
}
console.log(`✓ PASSED — ${passed} passed, 0 failed`);
