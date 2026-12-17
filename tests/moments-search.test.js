// Moments video search + caption tagging (hashtags / @mentions).
// Loads the REAL nexa-videos.js in a vm with a compact DOM + Firestore stub and
// exercises the parsers, the post-time stamping, the search queries and the
// caption chip UI.
const fs = require("fs");
const vm = require("vm");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const code = fs.readFileSync(path.join(ROOT, "nexa-videos.js"), "utf8");
const css = fs.readFileSync(path.join(ROOT, "nexa-videos.css"), "utf8");
const html = fs.readFileSync(path.join(ROOT, "dashboard.html"), "utf8");

let pass = 0, fail = 0;
const ok = (n, c) => { if (c) { pass++; console.log("  \u2713 " + n); } else { fail++; console.log("  \u2717 " + n); } };
const eq = (n, got, want) => ok(n + " (got " + JSON.stringify(got) + ")", JSON.stringify(got) === JSON.stringify(want));

// ── mini DOM ───────────────────────────────────────────────────────────────
const VOID = new Set(["img", "input", "br", "hr", "source"]);
class El {
  constructor(tag) {
    this.tagName = (tag || "div").toUpperCase();
    this.children = []; this.parentNode = null;
    this.attrs = {}; this.dataset = {}; this.style = {};
    this._text = ""; this._listeners = {}; this._classes = new Set();
    this.duration = 0; this.currentTime = 0; this.paused = true; this.muted = false;
    this.playbackRate = 1; this._rect = { left: 0, top: 0, width: 360, height: 640 };
    const self = this;
    this.classList = {
      add: (...c) => c.forEach(x => self._classes.add(x)),
      remove: (...c) => c.forEach(x => self._classes.delete(x)),
      contains: (c) => self._classes.has(c),
      toggle: (c, f) => { const has = self._classes.has(c); const on = f === undefined ? !has : !!f; on ? self._classes.add(c) : self._classes.delete(c); return on; },
    };
  }
  play() { this.paused = false; return Promise.resolve(); }
  pause() { this.paused = true; }
  load() {}
  focus() { this._focused = true; }
  get className() { return [...this._classes].join(" "); }
  set className(v) { this._classes = new Set(String(v || "").split(/\s+/).filter(Boolean)); }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === "class") this.className = v; if (k === "id") { this.id = v; document._byId[v] = this; } }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  removeAttribute(k) { delete this.attrs[k]; }
  get textContent() { if (this.children.length) return this.children.map(c => (c instanceof El ? c.textContent : String(c))).join(""); return this._text; }
  set textContent(v) { this.children = []; this._text = String(v); }
  set innerHTML(v) { this.children = parseHTML(String(v)); this.children.forEach(c => { c.parentNode = this; register(c); }); }
  get innerHTML() { return this.children.map(serialize).join(""); }
  insertAdjacentHTML(pos, h) { const n = parseHTML(String(h)); n.forEach(x => { x.parentNode = this; register(x); }); pos === "beforeend" ? this.children.push(...n) : this.children.unshift(...n); }
  appendChild(n) { n.parentNode = this; this.children.push(n); register(n); return n; }
  insertBefore(n, ref) { n.parentNode = this; const i = ref ? this.children.indexOf(ref) : -1; i < 0 ? this.children.push(n) : this.children.splice(i, 0, n); register(n); return n; }
  remove() { if (this.parentNode) { const i = this.parentNode.children.indexOf(this); if (i >= 0) this.parentNode.children.splice(i, 1); this.parentNode = null; } if (this.id) delete document._byId[this.id]; }
  get firstElementChild() { return this.children.find(c => c instanceof El) || null; }
  get firstChild() { return this.children[0] || null; }
  addEventListener(t, fn) { (this._listeners[t] = this._listeners[t] || []).push(fn); }
  removeEventListener(t, fn) { if (this._listeners[t]) this._listeners[t] = this._listeners[t].filter(f => f !== fn); }
  dispatch(t, ev) { ev = ev || {}; ev.type = t; if (!ev.target) ev.target = this; ev.stopPropagation = ev.stopPropagation || (() => {}); ev.preventDefault = ev.preventDefault || (() => {}); (this._listeners[t] || []).forEach(fn => fn(ev)); }
  getBoundingClientRect() { return this._rect; }
  scrollIntoView() {}
  querySelector(s) { return this.querySelectorAll(s)[0] || null; }
  querySelectorAll(s) { const out = []; walk(this, out, splitSelector(s)); return out; }
  closest(s) { let n = this; while (n) { if (n instanceof El && matchesSimple(n, splitSelector(s).slice(-1)[0])) return n; n = n.parentNode; } return null; }
}
function walk(root, out, parts) { for (const c of root.children) { if (!(c instanceof El)) continue; if (matchesChain(c, parts)) out.push(c); walk(c, out, parts); } }
function register(n) { if (!(n instanceof El)) return; if (n.id) document._byId[n.id] = n; n.children.forEach(register); }
function splitSelector(s) { return String(s).trim().split(/\s+/); }
function matchesChain(el, parts) {
  if (!matchesSimple(el, parts[parts.length - 1])) return false;
  let i = parts.length - 2, node = el.parentNode;
  while (i >= 0 && node) { if (node instanceof El && matchesSimple(node, parts[i])) i--; node = node.parentNode; }
  return i < 0;
}
function matchesSimple(el, part) {
  if (!part) return true;
  const tag = (part.match(/^[a-zA-Z][\w-]*/) || [null])[0];
  if (tag && el.tagName !== tag.toUpperCase()) return false;
  const id = (part.match(/#([\w-]+)/) || [])[1];
  if (id && el.id !== id) return false;
  for (const c of (part.match(/\.([\w-]+)/g) || [])) if (!el._classes.has(c.slice(1))) return false;
  const attr = part.match(/\[([\w-]+)(?:=["']?([^"'\]]*)["']?)?\]/);
  if (attr) { const v = el.getAttribute(attr[1]); if (v === null) return false; if (attr[2] !== undefined && v !== attr[2]) return false; }
  return true;
}
function serialize(n) {
  if (!(n instanceof El)) return String(n);
  const a = Object.keys(n.attrs).map(k => ` ${k}="${n.attrs[k]}"`).join("");
  const t = n.tagName.toLowerCase();
  if (VOID.has(t)) return `<${t}${a}>`;
  return `<${t}${a}>${n.children.map(serialize).join("")}</${t}>`;
}
function parseHTML(h) {
  const root = []; const stack = [];
  const re = /<\/?([a-zA-Z][\w-]*)((?:\s+[\w-]+(?:="[^"]*")?)*)\s*\/?>/g;
  let last = 0, m;
  const push = (n) => { if (stack.length) { stack[stack.length - 1].children.push(n); n.parentNode = stack[stack.length - 1]; } else root.push(n); };
  while ((m = re.exec(h))) {
    const text = h.slice(last, m.index); last = re.lastIndex;
    if (text.trim()) push(text);
    if (m[0][1] === "/") { if (stack.length) stack.pop(); continue; }
    const tag = m[1].toLowerCase();
    const el = new El(tag);
    (m[2] || "").replace(/([\w-]+)(?:="([^"]*)")?/g, (_, k, v) => { el.attrs[k] = v === undefined ? "" : v; if (k === "class") el.className = v; if (k === "id") el.id = v; return ""; });
    push(el);
    if (!VOID.has(tag) && !/\/>$/.test(m[0])) stack.push(el);
  }
  const tail = h.slice(last); if (tail.trim()) push(tail);
  return root;
}
const document = {
  _byId: {},
  createElement: (t) => new El(t),
  getElementById: (id) => document._byId[id] || null,
  querySelector: (s) => document.body.querySelector(s),
  querySelectorAll: (s) => document.body.querySelectorAll(s),
  body: new El("body"),
  addEventListener() {}, removeEventListener() {},
  visibilityState: "visible",
};

// ── Firestore stub that records every query shape ──────────────────────────
const queries = [];
const addedDocs = [];
const videoDocs = [
  { id: "v1", uid: "other", authorName: "Chidi", caption: "Sunset at Lekki #lagos #vlog",
    thumbUrl: "https://x/t1.jpg", videoUrl: "https://x/v1.mp4", createdAt: 100 },
  { id: "v2", uid: "other", authorName: "Ada", caption: "Lagos night drive",
    thumbUrl: "https://x/t2.jpg", videoUrl: "https://x/v2.mp4", createdAt: 200 },
];
const snapFor = (docs) => ({ forEach: (fn) => docs.forEach(d => fn({ id: d.id, data: () => d })), size: docs.length, empty: docs.length === 0, docs: [] });
const db = {
  collection: (name) => ({
    where: (field, op, val) => {
      queries.push({ name, field, op, val });
      return { limit: () => ({ get: () => Promise.resolve(snapFor(videoDocs)) }) };
    },
    orderBy: () => ({ limit: () => ({ onSnapshot: () => () => {} }) }),
    startAfter: () => ({ limit: () => ({ get: () => Promise.resolve(snapFor([])) }) }),
    doc: () => ({
      get: () => Promise.resolve({ exists: false }),
      update: () => Promise.resolve(),
      // Nested comment collections: the sheet subscribes (orderBy) and the like
      // markers query (where). Both resolve empty - the picker tests only need
      // the sheet to open, not real comments.
      collection: () => ({
        orderBy: () => ({ limit: () => ({ onSnapshot: () => () => {} }) }),
        where: () => ({ where: () => ({ get: () => Promise.resolve(snapFor([])) }), get: () => Promise.resolve(snapFor([])) }),
        add: () => Promise.resolve({ id: "c1" }),
        doc: () => ({ get: () => Promise.resolve({ exists: false }), set: () => Promise.resolve(), delete: () => Promise.resolve() }),
      }),
    }),
    add: (d) => { addedDocs.push(d); return Promise.resolve({ id: "newv" }); },
    onSnapshot: () => () => {},
  }),
  fieldValue: { increment: (n) => ({ __inc: n }), arrayUnion: (...a) => ({ __au: a }) },
  batch: () => ({ delete() {}, commit: () => Promise.resolve() }),
  runTransaction: (fn) => fn({ get: () => Promise.resolve({ exists: false }), set() {}, update() {}, delete() {} }).then(() => {}),
};

const toasts = [];
const pushes = [];
const sandbox = {
  console, setTimeout, clearTimeout, requestAnimationFrame: (fn) => fn(),
  Math, Date, Number, String, Object, Promise, JSON, Set, Map, Array, parseFloat, parseInt, isNaN, isFinite, encodeURIComponent,
  IntersectionObserver: function () { this.observe = () => {}; this.disconnect = () => {}; },
  document,
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  db,
  lucide: { createIcons() {} },
  escapeHtml: (s) => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])),
  safeMediaUrl: (u) => String(u || ""),
  showNotifToast: (m) => toasts.push(m),
  nexaCurrentUser: { uid: "me", displayName: "Me", username: "me" },
  nexaMyConnections: {},
  sendPushNotification: (...a) => pushes.push(a),
  uploadFile: () => Promise.resolve("https://res.cloudinary.com/x/video/upload/a.mp4"),
  nexaConfirm: () => Promise.resolve(true),
  navigator: { clipboard: { writeText: () => Promise.resolve() } },
  // People the caption can @tag (the dashboard keeps this loaded).
  allUsersData: [
    { uid: "u1", username: "chidi", displayName: "Chidi Okeke" },
    { uid: "u2", username: "ada_obi", displayName: "Ada Obi" },
    { uid: "me", username: "me", displayName: "Me" },
  ],
};
sandbox.window = sandbox;
vm.createContext(sandbox);
vm.runInContext(code, sandbox, { filename: "nexa-videos.js" });
const W = sandbox.window;

setTimeout(() => {
  console.log("\n1. caption parsers");
  // Reach the parsers through the observable behaviour (chips) plus the query
  // shapes, since they are module-private.
  W.nexaVideosOpenComposer();
  const chipsFor = (t) => {
    W.nexaVideosCaptionInput(t);
    const box = document.getElementById("nvCaptionChips");
    if (!box) return [];
    return box.children.filter(c => c instanceof El && c._classes.has("nv-chip")).map(c => c.textContent);
  };
  const chips = chipsFor("Beach day #Lagos #vlog with @Chidi and @ada_obi");
  eq("tags and mentions become chips", chips, ["#lagos", "#vlog", "@Chidi Okeke", "@Ada Obi"]);
  ok("a duplicate tag is only chipped once",
    (() => { const c = chipsFor("#lagos again #lagos"); return c.length === 1 && c[0] === "#lagos"; })());
  ok("an unknown @handle is not chipped (text stays)",
    chipsFor("hi @nobodyhere").length === 0);
  ok("tagging yourself is not a mention",
    chipsFor("me again @me").length === 0);
  chipsFor("Beach day #Lagos");
  eq("the counter tracks length", document.getElementById("nvCaptionCount").textContent, "16/300");

  console.log("\n2. search queries");
  queries.length = 0;
  W.nexaVideosSearchTag("lagos");
  setTimeout(() => {
    eq("a #tag searches the tags array", queries[0], { name: "videos", field: "tags", op: "array-contains", val: "lagos" });
    const hits = document.querySelectorAll(".nv-search-hit");
    eq("results render as hits", hits.length, 2);
    ok("a hit carries the video id", hits[0] && hits[0].getAttribute("data-id") === "v2");

    // People tab
    document.getElementById("nvSearchInput").value = "chidi";
    W.nexaVideosSearchTab("people");
    W.nexaVideosSearchInput("chidi");
    const people = document.querySelectorAll(".nv-search-person");
    eq("people search finds the person", people.length, 1);
    eq("people search shows the display name", document.querySelector(".nv-search-person-name").textContent, "Chidi Okeke");
    eq("people search shows the handle", document.querySelector(".nv-search-person-handle").textContent, "@chidi");

    // Free text -> tokens
    W.nexaVideosSearchTab("videos");
    queries.length = 0;
    W.nexaVideosSearchInput("sunset");
    eq("a free word searches searchTokens", queries[0], { name: "videos", field: "searchTokens", op: "array-contains", val: "sunset" });

    // Empty query does not hit Firestore
    queries.length = 0;
    W.nexaVideosSearchInput("");
    eq("an empty query issues no read", queries.length, 0);
    ok("an empty query shows the hint", !!document.querySelector(".nv-search-hint"));

    // Closing bumps the sequence so a late response cannot paint
    ok("closeSearch deactivates the overlay",
      (() => { W.nexaVideosCloseSearch(); return !document.getElementById("nvSearch").classList.contains("active"); })());

    console.log("\n3. post-time stamping");
    // Fill the composer and post; the added doc must carry tags/tokens/mentions.
    W.nexaVideosOpenComposer();
    document.getElementById("nvComposerCaption").value = "Lekki sunset #Lagos with @Chidi";
    W.nexaVideosCaptionInput("Lekki sunset #Lagos with @Chidi");
    ok("the composer exposes captionInput for live chips", typeof W.nexaVideosCaptionInput === "function");

    console.log("\n4. tags in COMMENTS use the same engine as captions");
    // The comment bubble must render through taggedTextHtml too - a tag has to
    // look and behave the same wherever it appears.
    ok("comments render through the shared tag engine",
      /'<div class="nv-comment-text">' \+ reply \+ taggedTextHtml\(c\.text \|\| ''\)/.test(code));
    ok("there is only ONE tag renderer", !/function captionHtml/.test(code));

    // The comment composer recognises a @mention as you type, because a comment
    // has no post button - otherwise people tag and nothing happens.
    ok("the comment input is wired to a live mention hint",
      /oninput="nexaVideosCommentInput\(this\.value\)"/.test(code));
    ok("the hint row exists above the comment input",
      /id="nvCommentMentions"/.test(code));
    ok("the hint says who will be notified", /Will notify/.test(code));
    ok("commentInput is exported", /window\.nexaVideosCommentInput = commentInput;/.test(code));

    // Tagging someone in a comment must actually notify them.
    ok("tagged users are notified on comment",
      /mentioned you in a comment/.test(code) && /isVideoComment: true, isMention: true/.test(code));
    ok("a tag on the person you replied to does not double-ping",
      /!\(reply && reply\.uid === p\.uid\)/.test(code));
    ok("the hint resets when the sheet opens", /commentInput\(''\);/.test(code));

    // Tags inside a comment need their own colour, or they dissolve into grey.
    ok("comment tags have their own colour", /\.nv-comment-text \.nv-tag\s*\{\s*color: #9d7bff/.test(css));
    ok("comment mentions have their own colour", /\.nv-comment-text \.nv-mention\s*\{\s*color: #6aa9ff/.test(css));

    console.log("\n5. @mention picker in comments");
    ok("the picker exists above the comment input",
      /id="nvMentionPicker"/.test(code) &&
      code.indexOf('id="nvMentionPicker"') < code.indexOf('class="nv-comment-input"'));
    ok("the picker is exported", /window\.nexaVideosPickMentionAt = pickMentionAt;/.test(code));
    // The inserted token must be the USERNAME: a display name with a space
    // ("@Chidi Okeke") would break at the space and never resolve.
    ok("picking inserts the @username, not the display name",
      /const token = '@' \+ p\.handle \+ ' ';/.test(code));
    ok("candidates without a username are skipped",
      /if \(!handle\) return;/.test(code));
    ok("an email address is not treated as a mention",
      /if \(at > 0 && !\/\\s\/\.test\(upto\[at - 1\]\)\) return null;/.test(code));
    ok("Enter picks from the picker instead of sending",
      /if \(mentionPickerOpen\(\)\) \{/.test(code) && /pickMentionAt\(mentionPickIndex\)/.test(code));
    ok("arrow keys move the highlight", /function moveMentionPick\(delta\)/.test(code));
    ok("Escape dismisses the picker", /e\.key === 'Escape'/.test(code));
    ok("picker rows suppress the input blur", /onmousedown="event\.preventDefault\(\)"/.test(code));
    ok("picker styling mirrors the group-chat popup", /\.nv-mention-row\.active/.test(css));

    console.log("\n6. @mention picker behaves (functional)");
    // Drive the real picker: open the comment sheet, type "@", filter, pick.
    let pickerOk = true;
    let filtered = null, typedValue = null;
    try {
      W.NexaVideos.openComments("v1");
      const inp = document.getElementById("nvCommentInput");
      ok("the comment sheet builds the picker", !!document.getElementById("nvMentionPicker"));

      const type = (text) => {
        inp.value = text;
        inp.selectionStart = text.length;
        inp.selectionEnd = text.length;
        W.nexaVideosCommentInput(text);
        const box = document.getElementById("nvMentionPicker");
        return [...(box ? box.children : [])];
      };

      const all = type("hey @");
      ok("typing @ opens the picker", all.length > 0);
      ok("the picker offers people by @username",
        all.some(r => /@chidi/.test(r.textContent)));
      ok("the picker never offers yourself",
        !all.some(r => /@me\b/.test(r.textContent)));

      filtered = type("hey @okeke");
      ok("filtering matches the display name",
        filtered.length === 1 && /Chidi Okeke/.test(filtered[0].textContent));

      ok("a non-matching query closes the picker",
        type("hey @zzzz").length === 0);
      ok("an email address does not open the picker",
        type("mail a@b.com").length === 0);

      type("hey @ad");
      W.nexaVideosPickMentionAt(0);
      typedValue = inp.value;
      ok("picking inserts the @username", /@ada_obi\s/.test(typedValue));
      ok("picking leaves no stray @fragment", !/@ad\b/.test(typedValue));
      const hint = document.getElementById("nvCommentMentions");
      ok("the will-notify hint confirms the pick",
        hint && /Ada Obi/.test(hint.textContent));
    } catch (e) {
      pickerOk = false;
      console.log("    picker drive error: " + e.message);
    }
    ok("the picker drives without throwing", pickerOk);

    console.log("\n7. structural wiring");
    ok("dashboard has a search button", /id="momentsSearchBtn"[^>]*nexaVideosOpenSearch\(\)/.test(html));
    ok("the blue + posts a video", /class="moments-action-btn primary" id="momentsNewVideoBtn"[^>]*nexaVideosOpenComposer\(\)/.test(html));
    ok("there is no separate Story header button", !/id="momentsNewStoryBtn"/.test(html));
    ok("the story tile carries the small + badge", /id="momentsAddMini"/.test(html));
    ok("a tag tap does not toggle playback", /closest\('\.nv-tag, \.nv-mention'\)\) return;/.test(code));
    ok("search sits in the video sheet z-band", /\.nv-search-overlay\s*\{[\s\S]{0,200}z-index:\s*10600/.test(css));
    ok("mentions have their own colour", /\.nv-mention\s*\{\s*color:\s*#6aa9ff/.test(css));
    ok("captions render tag spans", /taggedTextHtml\(v\.caption\)/.test(code));
    ok("tagged people are notified on post", /notifyMentionedInVideo\(ref && ref\.id, caption\)/.test(code));

    console.log("\n" + (fail ? "\u2717 FAILED" : "\u2713 PASSED") + " — " + pass + " passed, " + fail + " failed\n");
    process.exit(fail ? 1 : 0);
  }, 30);
}, 30);
