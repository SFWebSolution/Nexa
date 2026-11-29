/**
 * Multi-file attachment batches (media composer).
 *
 * Sending several photos/files at once is several MESSAGES (one bubble each),
 * which creates two easy-to-miss failure modes this suite guards:
 *
 *  1. Notification spam — N messages with N messageIds would ping the
 *     recipient N times. Exactly ONE push must be sent per batch.
 *  2. Partial failure — if file 3 of 5 fails to upload, the composer must keep
 *     ONLY the failures so a retry cannot re-send what already went out.
 *
 * The real functions are extracted from app-main.js and executed against a DOM
 * stub, so this fails if the shipped logic changes.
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
function eq(actual, expected, msg) {
  if (actual !== expected) throw new Error(`${msg} (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`);
}

function extract(name, kind) {
  let idx = APP.indexOf(`${kind} ${name}`);
  assert(idx > -1, `${name} not found in app-main.js`);
  // Keep the `async` prefix, or `await` inside the extracted body is a syntax
  // error that fails the whole script.
  const asyncPrefix = "async ";
  if (kind === "function" && APP.slice(idx - asyncPrefix.length, idx) === asyncPrefix) {
    idx -= asyncPrefix.length;
  }
  const start = APP.indexOf("{", APP.indexOf(")", idx));
  let depth = 0;
  for (let i = start; i < APP.length; i++) {
    if (APP[i] === "{") depth++;
    else if (APP[i] === "}" && --depth === 0) return APP.slice(idx, i + 1);
  }
  throw new Error("unbalanced braces for " + name);
}

// ---- DOM stub -------------------------------------------------------------
function makeEl(id) {
  const el = {
    id,
    value: "",
    textContent: "",
    innerHTML: "",
    style: {},
    children: [],
    _classes: new Set(),
    classList: {
      add(c) { el._classes.add(c); },
      remove(c) { el._classes.delete(c); },
      toggle(c, on) { on ? el._classes.add(c) : el._classes.delete(c); },
      contains(c) { return el._classes.has(c); }
    },
    appendChild(child) { el.children.push(child); return child; },
    setAttribute() {},
    addEventListener() {}
  };
  return el;
}

function makeCtx() {
  const els = {};
  const get = (id) => (els[id] || (els[id] = makeEl(id)));
  const ctx = {
    console: { log() {}, error() {}, warn() {} },
    els,
    document: {
      getElementById: get,
      querySelector: () => makeEl("q"),
      createElement: (tag) => makeEl(tag),
      body: makeEl("body")
    },
    URL: {
      createObjectURL: () => "blob:stub",
      revokeObjectURL: () => {}
    },
    escapeHtml: (s) => String(s == null ? "" : s),
    fileIconFor: () => "📎",
    formatFileSize: (n) => n + "B",
    showNotifToast: () => {},
    uploadFile: async () => "https://cdn/x",
    baseMsg: (extras) => Object.assign({ messageId: "m_" + Math.random() }, extras),
    db: {
      collection: () => ({
        add: async () => ({ id: "doc" })
      })
    },
    notifyPeerOfMessage: () => {},
    clearReply: () => {},
    isSelfChat: () => false,
    selectedUser: { uid: "peer" },
    selectedGroup: null,
    selectedChannel: null,
    currentChatMode: "direct",
    blockedUsers: {},
    sendGroupMessageWithExtras: async () => {},
    sendChannelPostWithExtras: async () => {},
    MC_MAX_FILES: 10
  };
  ctx.window = { lucide: null };
  return vm.createContext(ctx);
}

const SRC = [
  "const MC_MAX_FILES = 10;",
  "var mcPendingFiles = [];",
  "var mcPendingType = 'image';",
  "var mcViewOnce = false;",
  "var mcObjectURLs = [];",
  extract("mcItemType", "function"),
  extract("mcIsAudio", "function"),
  extract("mcBatchType", "function"),
  extract("mcViewOnceAllowed", "function"),
  extract("mcBatchLabel", "function"),
  extract("mcRevokeObjectURLs", "function"),
  extract("openMediaComposer", "function"),
  extract("renderMediaComposerPreview", "function"),
  extract("removeMcFile", "function"),
  extract("updateMediaComposerChrome", "function"),
  extract("toggleMcViewOnce", "function"),
  extract("closeMediaComposer", "function"),
  extract("mcDeliver", "function"),
  extract("sendMediaComposer", "function")
].join("\n");

function load() {
  const ctx = makeCtx();
  vm.runInContext(SRC, ctx);
  return ctx;
}

const file = (name, type) => ({ name, type, size: 10 });
const IMG = (n) => file(n, "image/jpeg");
const VID = (n) => file(n, "video/mp4");
const DOC = (n) => file(n, "application/pdf");

console.log("Multi-file attachment batches\n");

// --- batching basics -------------------------------------------------------
t("one image still behaves like the old single-file composer", () => {
  const c = load();
  c.openMediaComposer([IMG("a.jpg")]);
  eq(c.mcPendingFiles.length, 1, "should hold one file");
  eq(c.mcBatchType(c.mcPendingFiles), "image", "batch type");
  eq(c.mcBatchLabel(), "Send photo", "label");
});

t("a multi-select holds the whole batch", () => {
  const c = load();
  c.openMediaComposer([IMG("a.jpg"), IMG("b.jpg"), IMG("c.jpg")]);
  eq(c.mcPendingFiles.length, 3, "file count");
  eq(c.mcBatchLabel(), "Send 3 photos", "label");
});

t("videos and documents get their own nouns", () => {
  const c = load();
  c.openMediaComposer([VID("a.mp4"), VID("b.mp4")]);
  eq(c.mcBatchLabel(), "Send 2 videos", "video label");
  const c2 = load();
  c2.openMediaComposer([DOC("a.pdf"), DOC("b.pdf")]);
  eq(c2.mcBatchLabel(), "Send 2 files", "file label");
});

t("a mixed batch is called items, not photos", () => {
  const c = load();
  c.openMediaComposer([IMG("a.jpg"), DOC("b.pdf")]);
  eq(c.mcBatchType(c.mcPendingFiles), "mixed", "mixed type");
  eq(c.mcBatchLabel(), "Send 2 items", "mixed label");
});

// --- the cap ---------------------------------------------------------------
t("the batch is capped and the user is told", () => {
  const c = load();
  const many = Array.from({ length: 14 }, (_, i) => IMG("p" + i + ".jpg"));
  c.openMediaComposer(many);
  eq(c.mcPendingFiles.length, c.MC_MAX_FILES, "should cap at MC_MAX_FILES");
});

t("the cap is a sane number for one thread", () => {
  const c = load();
  assert(c.MC_MAX_FILES >= 5 && c.MC_MAX_FILES <= 12,
    `cap ${c.MC_MAX_FILES} is outside the readable 5..12 range`);
});

// --- view-once is single-image/video only ----------------------------------
t("view-once is offered for a single photo", () => {
  const c = load();
  c.openMediaComposer([IMG("a.jpg")]);
  assert(c.mcViewOnceAllowed() === true, "single image should allow view-once");
});

t("view-once is NEVER offered for a batch", () => {
  const c = load();
  c.openMediaComposer([IMG("a.jpg"), IMG("b.jpg")]);
  assert(c.mcViewOnceAllowed() === false, "a batch must not be view-once");
  // and the toggle must refuse even if called directly
  c.mcViewOnce = false;
  c.toggleMcViewOnce();
  assert(c.mcViewOnce === false, "toggle must be a no-op for a batch");
});

t("view-once is never offered for documents", () => {
  const c = load();
  c.openMediaComposer([DOC("a.pdf")]);
  assert(c.mcViewOnceAllowed() === false, "documents are not view-once");
});

t("removing down to one photo re-enables view-once", () => {
  const c = load();
  c.openMediaComposer([IMG("a.jpg"), IMG("b.jpg")]);
  c.removeMcFile(0);
  eq(c.mcPendingFiles.length, 1, "one left");
  assert(c.mcViewOnceAllowed() === true, "single image should allow it again");
});

// --- removal ---------------------------------------------------------------
t("removing a file keeps the rest in order", () => {
  const c = load();
  c.openMediaComposer([IMG("a.jpg"), IMG("b.jpg"), IMG("c.jpg")]);
  c.removeMcFile(1);
  eq(c.mcPendingFiles.map(f => f.name).join(","), "a.jpg,c.jpg", "order after removal");
  eq(c.mcBatchLabel(), "Send 2 photos", "label after removal");
});

t("removing the last file closes the composer", () => {
  const c = load();
  c.openMediaComposer([IMG("a.jpg")]);
  c.removeMcFile(0);
  eq(c.mcPendingFiles.length, 0, "empty");
  assert(!c.document.getElementById("mediaComposer").classList.contains("active"),
    "composer should close");
});

t("an out-of-range removal is ignored", () => {
  const c = load();
  c.openMediaComposer([IMG("a.jpg"), IMG("b.jpg")]);
  c.removeMcFile(99);
  c.removeMcFile(-1);
  eq(c.mcPendingFiles.length, 2, "no-op for bad index");
});

// --- the send loop ---------------------------------------------------------
async function runSend(setup) {
  const c = load();
  const log = { messages: [], pushes: [], uploads: [], groupCalls: [] };
  c.uploadFile = async (f) => { log.uploads.push(f.name); return "https://cdn/" + f.name; };
  c.notifyPeerOfMessage = (msg, opts) => log.pushes.push(opts && opts.previewText);
  c.db = { collection: () => ({ add: async (m) => { log.messages.push(m); return { id: "d" }; } }) };
  c.sendGroupMessageWithExtras = async (extras, opts) => {
    log.groupCalls.push({ extras, opts });
    log.messages.push(extras);
  };
  c.sendChannelPostWithExtras = async (extras) => { log.messages.push(extras); };
  if (setup) setup(c, log);
  await c.sendMediaComposer();
  return { c, log };
}

const tests = [];

tests.push(["one file sends one message and one push", async () => {
  const { log } = await runSend((c) => c.openMediaComposer([IMG("a.jpg")]));
  eq(log.messages.length, 1, "message count");
  eq(log.pushes.length, 1, "push count");
}]);

tests.push(["three files send three messages but ONE push", async () => {
  const { log } = await runSend((c) => c.openMediaComposer([IMG("a.jpg"), IMG("b.jpg"), IMG("c.jpg")]));
  eq(log.messages.length, 3, "one bubble per file");
  eq(log.pushes.length, 1, "MUST be exactly one notification for the batch");
  eq(log.pushes[0], "3 attachments", "push should summarise the batch");
}]);

tests.push(["the caption rides on the first message only", async () => {
  const { c, log } = await runSend((c) => {
    c.openMediaComposer([IMG("a.jpg"), IMG("b.jpg")]);
    c.document.getElementById("mcCaption").value = "  holiday  ";
  });
  eq(log.messages[0].caption, "holiday", "first message carries the trimmed caption");
  eq(log.messages[1].caption, undefined, "second message must NOT repeat the caption");
}]);

tests.push(["a document batch puts the caption in text, once", async () => {
  const { log } = await runSend((c) => {
    c.openMediaComposer([DOC("a.pdf"), DOC("b.pdf")]);
    c.document.getElementById("mcCaption").value = "invoices";
  });
  eq(log.messages[0].text, "invoices", "first carries it");
  eq(log.messages[1].text, undefined, "second does not");
}]);

tests.push(["a batch is tagged so the UI can group it", async () => {
  const { log } = await runSend((c) => c.openMediaComposer([IMG("a.jpg"), IMG("b.jpg")]));
  const ids = new Set(log.messages.map(m => m.batchId));
  eq(ids.size, 1, "one shared batchId");
  eq(log.messages[0].batchCount, 2, "batchCount");
  eq(log.messages[1].batchIndex, 1, "batchIndex");
}]);

tests.push(["a single send is NOT tagged as a batch", async () => {
  const { log } = await runSend((c) => c.openMediaComposer([IMG("a.jpg")]));
  eq(log.messages[0].batchId, undefined, "no batchId for a lone file");
}]);

tests.push(["uploads run one at a time, in order", async () => {
  const { log } = await runSend((c) => c.openMediaComposer([IMG("a.jpg"), IMG("b.jpg"), IMG("c.jpg")]));
  eq(log.uploads.join(","), "a.jpg,b.jpg,c.jpg", "sequential order");
}]);

tests.push(["groups get ONE push for a batch too", async () => {
  const { log } = await runSend((c) => {
    c.currentChatMode = "group";
    c.selectedGroup = { id: "g1", name: "Team", memberUids: ["me", "x", "y"] };
    c.openMediaComposer([IMG("a.jpg"), IMG("b.jpg")]);
  });
  eq(log.groupCalls.length, 2, "two messages written");
  const pushing = log.groupCalls.filter(g => !(g.opts && g.opts.suppressPush));
  eq(pushing.length, 1, "only the last message may push");
  eq(pushing[0].opts.pushSnippet, "2 attachments", "batch summary");
}]);

tests.push(["a partial upload failure keeps only the failures", async () => {
  const { c, log } = await runSend((setup) => {
    setup.openMediaComposer([IMG("a.jpg"), IMG("b.jpg"), IMG("c.jpg")]);
  });
  // Re-run with a failure injected on the 2nd file.
  const c2 = load();
  const uploads = [];
  c2.uploadFile = async (f) => {
    uploads.push(f.name);
    if (f.name === "b.jpg") throw new Error("boom");
    return "https://cdn/" + f.name;
  };
  c2.db = { collection: () => ({ add: async () => ({ id: "d" }) }) };
  c2.openMediaComposer([IMG("a.jpg"), IMG("b.jpg"), IMG("c.jpg")]);
  await c2.sendMediaComposer();
  eq(c2.mcPendingFiles.map(f => f.name).join(","), "b.jpg", "only the failed file remains");
  assert(c2.document.getElementById("mediaComposer").classList.contains("active"),
    "composer stays open so the failure can be retried");
}]);

tests.push(["an all-failed batch keeps everything", async () => {
  const c = load();
  c.uploadFile = async () => { throw new Error("offline"); };
  c.openMediaComposer([IMG("a.jpg"), IMG("b.jpg")]);
  await c.sendMediaComposer();
  eq(c.mcPendingFiles.length, 2, "nothing was sent, so nothing is dropped");
}]);

tests.push(["a successful batch closes the composer", async () => {
  const { c } = await runSend((c) => c.openMediaComposer([IMG("a.jpg"), IMG("b.jpg")]));
  eq(c.mcPendingFiles.length, 0, "composer cleared");
  assert(!c.document.getElementById("mediaComposer").classList.contains("active"),
    "composer closed");
}]);

tests.push(["the send button is re-enabled after a batch", async () => {
  const c = load();
  const btn = makeEl("send");
  c.document.querySelector = () => btn;
  c.uploadFile = async () => { throw new Error("nope"); };
  c.openMediaComposer([IMG("a.jpg")]);
  await c.sendMediaComposer();
  eq(btn.disabled, false, "button must not stay stuck disabled");
}]);

// --- the grid actually renders (not just the state) ------------------------
t("a single file renders the old full-size preview, no grid", () => {
  const c = load();
  c.openMediaComposer([IMG("a.jpg")]);
  const preview = c.document.getElementById("mcPreview");
  assert(/<img /.test(preview.innerHTML), "single image should render an <img>");
  eq(preview.children.length, 0, "no grid for one file");
});

t("a batch renders one tile per file with a remove button", () => {
  const c = load();
  c.openMediaComposer([IMG("a.jpg"), IMG("b.jpg"), DOC("c.pdf")]);
  const preview = c.document.getElementById("mcPreview");
  eq(preview.children.length, 1, "one grid container");
  const grid = preview.children[0];
  eq(grid.className, "mc-grid", "grid class");
  eq(grid.children.length, 3, "one tile per file");
  grid.children.forEach((tile, i) => {
    eq(tile.className.indexOf("mc-tile") === 0, true, `tile ${i} has the tile class`);
    const remove = tile.children[tile.children.length - 1];
    eq(remove.className, "mc-tile-remove", `tile ${i} ends with a remove button`);
  });
});

t("a document tile shows the filename, an image tile shows the image", () => {
  const c = load();
  c.openMediaComposer([IMG("photo.jpg"), DOC("invoice.pdf")]);
  const grid = c.document.getElementById("mcPreview").children[0];
  eq(grid.children[0].children[0].id, "img", "image tile starts with an <img>");
  const docTile = grid.children[1];
  const nameEl = docTile.children.find(ch => ch.className === "mc-tile-name");
  assert(nameEl && nameEl.textContent === "invoice.pdf", "document tile shows its filename");
});

t("tile remove buttons are wired to the right index", () => {
  const c = load();
  c.openMediaComposer([IMG("a.jpg"), IMG("b.jpg"), IMG("c.jpg")]);
  const grid = c.document.getElementById("mcPreview").children[0];
  grid.children[1].children[grid.children[1].children.length - 1].onclick({ stopPropagation() {} });
  eq(c.mcPendingFiles.map(f => f.name).join(","), "a.jpg,c.jpg", "the 2nd tile removed the 2nd file");
});

t("the composer title reflects the batch", () => {
  const c = load();
  c.openMediaComposer([IMG("a.jpg"), IMG("b.jpg")]);
  eq(c.document.getElementById("mcTitle").textContent, "Send 2 photos", "title");
});

t("the view-once button is hidden for a batch and shown for one photo", () => {
  const c = load();
  const vo = c.document.getElementById("mcVOToggle");
  c.openMediaComposer([IMG("a.jpg"), IMG("b.jpg")]);
  eq(vo.style.display, "none", "hidden for a batch");
  c.removeMcFile(0);
  eq(vo.style.display, "", "shown once down to one photo");
});

tests.push(["groups get ONE preview write for a batch, not one per file", async () => {
  // 10 files must not mean 10 group-doc writes (Spark quota).
  const { log } = await runSend((c) => {
    c.currentChatMode = "group";
    c.selectedGroup = { id: "g1", name: "Team", memberUids: ["me", "x"] };
    c.openMediaComposer([IMG("a.jpg"), IMG("b.jpg"), IMG("c.jpg")]);
  });
  eq(log.groupCalls.length, 3, "three messages written");
  const previewing = log.groupCalls.filter(g => !(g.opts && g.opts.suppressPreview));
  eq(previewing.length, 1, "only ONE group preview write for the batch");
}]);

tests.push(["a single group send still writes the preview", async () => {
  const { log } = await runSend((c) => {
    c.currentChatMode = "group";
    c.selectedGroup = { id: "g1", name: "Team", memberUids: ["me", "x"] };
    c.openMediaComposer([IMG("a.jpg")]);
  });
  eq(log.groupCalls.length, 1, "one message");
  eq(log.groupCalls[0].opts.suppressPreview, false, "preview must be written");
  eq(log.groupCalls[0].opts.suppressPush, false, "and the push must go out");
}]);

// --- every picker must actually allow multiple selection -------------------
t("the static #img and #fileInput inputs carry the multiple attribute", () => {
  const html = fs.readFileSync(path.join(ROOT, "dashboard.html"), "utf8");
  const imgTag = (html.match(/<input[^>]*id="img"[^>]*>/) || [])[0];
  const fileTag = (html.match(/<input[^>]*id="fileInput"[^>]*>/) || [])[0];
  assert(imgTag, "#img input missing");
  assert(fileTag, "#fileInput input missing");
  assert(/\bmultiple\b/.test(imgTag), "#img must allow multiple selection");
  assert(/\bmultiple\b/.test(fileTag), "#fileInput must allow multiple selection");
});

t("the dynamic media picker sets multiple in code", () => {
  const idx = APP.indexOf('i.id = "mediaPickerInput"');
  assert(idx > -1, "mediaPickerInput not found");
  const body = APP.slice(idx, idx + 300);
  assert(/i\.multiple\s*=\s*true/.test(body), "mediaPickerInput must set multiple = true");
});

t("every picker handler reads the whole FileList, not just files[0]", () => {
  ["img", "fileInput"].forEach((id) => {
    const idx = APP.indexOf(`getElementById("${id}").addEventListener("change"`);
    assert(idx > -1, `${id} handler missing`);
    const body = APP.slice(idx, idx + 700);
    assert(/Array\.from\(e\.target\.files \|\| \[\]\)/.test(body),
      `${id} handler must read all picked files`);
    assert(!/e\.target\.files\[0\]/.test(body),
      `${id} handler still only takes the first file`);
  });
});

(async () => {
  for (const [name, fn] of tests) {
    try { await fn(); passed++; }
    catch (e) { failures.push(name + " — " + e.message); }
  }

  console.log("");
  if (failures.length) {
    failures.forEach((f) => console.log("✗ " + f));
    console.log(`\n✗ FAILED — ${passed} passed, ${failures.length} failed`);
    process.exit(1);
  }
  console.log(`✓ PASSED — ${passed} passed, 0 failed`);
})();
