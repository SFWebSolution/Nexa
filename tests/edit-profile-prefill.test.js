// Edit profile must OPEN on what the profile already shows, and video editing
// must touch the caption ONLY.
//
// Two bugs this guards:
//
// 1. `allUsersData` deliberately excludes your own doc (the users listener
//    skips currentUser.uid), so `openEditProfile()` reading it always got {}.
//    The cover, bio and link came up blank — and pressing Save then WROTE
//    those blanks back, silently deleting the user's cover.
//
// 2. The video caption sheet resolves its doc through the videos module's
//    `findVideo`, which only knew the loaded FEED PAGE and the Settings list.
//    Edit on a profile-grid tile therefore answered "Video not found" for any
//    post that was not in that page.
//
// Both are driven through the real extracted functions, not reimplementations.

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..");
const APP = fs.readFileSync(path.join(ROOT, "app-main.js"), "utf8");
const VIDEOS = fs.readFileSync(path.join(ROOT, "nexa-videos.js"), "utf8");

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log("  \u2713 " + name); }
  else { fail++; console.log("  \u2717 " + name + (detail ? "\n      " + detail : "")); }
};
const eq = (name, a, b) => ok(name, a === b, "expected " + JSON.stringify(b) + ", got " + JSON.stringify(a));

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

// ── a DOM stub just big enough for the edit-profile sheet ──────────────────
function makeDom() {
  const nodes = {};
  const mk = (id) => {
    const n = {
      id, value: "", textContent: "", style: {}, _cls: new Set(),
      classList: {
        add: (c) => n._cls.add(c),
        remove: (c) => n._cls.delete(c),
        contains: (c) => n._cls.has(c),
        toggle: (c, on) => { if (on === undefined ? !n._cls.has(c) : on) n._cls.add(c); else n._cls.delete(c); }
      }
    };
    nodes[id] = n;
    return n;
  };
  ["nxEditBio", "nxEditLink", "nxEditCoverPreview", "nxEditProfileModal", "nxEditSaveBtn"].forEach(mk);
  return {
    nodes,
    document: { getElementById: (id) => nodes[id] || null },
  };
}

// ── harness: real openEditProfile / saveEditProfile + a fake Firestore ─────
function makeHarness(opts) {
  opts = opts || {};
  const dom = makeDom();
  const writes = [];
  const reads = [];
  const store = opts.storedRecord || null;

  const ctx = {
    console,
    setTimeout, clearTimeout, JSON, Object, Array, String, Number, Math, Date, Promise, Set, Map,
    document: dom.document,
    window: null,
    currentUser: { uid: "me", displayName: "Me" },
    allUsersData: opts.allUsersData || [],      // note: never contains "me"
    nxProfileData: opts.nxProfileData || null,
    safeMediaUrl: (u) => String(u || "").replace(/["\\]/g, ""),
    showNotifToast: (msg, kind) => { ctx.lastToast.push({ msg, kind }); },
    lastToast: [],
    linkify: (s) => s,
    lucide: { createIcons: () => {} },
    db: {
      collection: () => ({
        doc: () => ({
          get: () => { reads.push(1); return Promise.resolve(store
            ? { exists: true, data: () => store }
            : { exists: false, data: () => ({}) }); },
          set: (patch, o) => { writes.push(patch); return Promise.resolve(); }
        })
      })
    }
  };
  ctx.window = ctx;

  const src = [
    "let nxEditCoverUrl = '';",
    "let nxEditRecordLoaded = false;",
    extractFn(APP, "nexaMyRecord"),
    extractFn(APP, "_nexaFillEditProfile"),
    extractFn(APP, "openEditProfile"),
    extractFn(APP, "saveEditProfile"),
  ].join("\n") + "\n;this.open=openEditProfile;this.save=saveEditProfile;this.rec=nexaMyRecord;this.cover=()=>nxEditCoverUrl;this.known=()=>nxEditRecordLoaded;";

  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  return { ctx, dom, writes, reads };
}

console.log("\n\u2500\u2500 edit profile opens on the saved values \u2500\u2500");

(async () => {
  // The bug: allUsersData never holds my own doc.
  {
    const h = makeHarness({
      allUsersData: [{ uid: "other", bio: "not mine", coverUrl: "https://x/other.jpg" }],
      storedRecord: { bio: "my real bio", link: "https://me.example", coverUrl: "https://x/mine.jpg" }
    });
    ok("allUsersData really does exclude my own doc", !h.ctx.allUsersData.some(u => u.uid === "me"));
    eq("no cached record -> nexaMyRecord returns null", h.ctx.rec(), null);

    h.ctx.open();
    await new Promise(r => setTimeout(r, 20));

    eq("bio is prefilled from the stored record", h.dom.nodes.nxEditBio.value, "my real bio");
    eq("link is prefilled from the stored record", h.dom.nodes.nxEditLink.value, "https://me.example");
    ok("cover preview shows the saved cover",
      /mine\.jpg/.test(h.dom.nodes.nxEditCoverPreview.style.backgroundImage || ""),
      h.dom.nodes.nxEditCoverPreview.style.backgroundImage);
    ok("the sheet is open", h.dom.nodes.nxEditProfileModal._cls.has("active"));
  }

  // Saving straight after opening must NOT wipe the cover.
  {
    const h = makeHarness({
      allUsersData: [],
      storedRecord: { bio: "my real bio", link: "", coverUrl: "https://x/mine.jpg" }
    });
    h.ctx.open();
    await new Promise(r => setTimeout(r, 20));
    await h.ctx.save();
    const patch = h.writes[0] || {};
    eq("cover is preserved on save", patch.coverUrl, "https://x/mine.jpg");
    eq("bio is preserved on save", patch.bio, "my real bio");
  }

  // A user who never set a cover must not get a phantom one.
  {
    const h = makeHarness({ allUsersData: [], storedRecord: { bio: "hi", coverUrl: "" } });
    h.ctx.open();
    await new Promise(r => setTimeout(r, 20));
    eq("no cover set -> preview stays empty", h.dom.nodes.nxEditCoverPreview.style.backgroundImage || "", "");
    await h.ctx.save();
    eq("no cover set -> save writes an empty cover", (h.writes[0] || {}).coverUrl, "");
  }

  // A record that cannot be resolved at all must NOT wipe the cover. This is
  // the dangerous case: the doc read fails or returns nothing, so we never
  // learn the stored cover - Save must then leave coverUrl alone entirely.
  {
    const h = makeHarness({ allUsersData: [], storedRecord: null });
    h.ctx.open();
    await new Promise(r => setTimeout(r, 20));
    ok("an unresolved record is marked as not loaded", h.ctx.known() === false);
    await h.ctx.save();
    // Nothing was loaded, so every field on screen is blank through no fault of
    // the user. Saving must be refused outright rather than blanking the
    // profile - cover, bio AND link would all be destroyed.
    eq("an unresolved record writes nothing at all", h.writes.length, 0);
    ok("...and the user is told why", h.ctx.lastToast.length > 0, JSON.stringify(h.ctx.lastToast));
  }

  // Known record: no server read at all (the Spark-quota rule).
  {
    const rec = { uid: "me", bio: "cached", coverUrl: "https://x/c.jpg" };
    const h = makeHarness({ nxProfileData: rec });
    h.ctx.open();
    await new Promise(r => setTimeout(r, 20));
    eq("a known record needs no server read", h.reads.length, 0);
    eq("bio comes from the open profile", h.dom.nodes.nxEditBio.value, "cached");
    ok("cover comes from the open profile",
      /c\.jpg/.test(h.dom.nodes.nxEditCoverPreview.style.backgroundImage || ""));
  }

  // An unknown record must never overwrite a field the user already typed in.
  {
    const h = makeHarness({ allUsersData: [], storedRecord: { bio: "server bio", coverUrl: "" } });
    h.ctx.open();
    h.dom.nodes.nxEditBio.value = "typed while loading";
    await new Promise(r => setTimeout(r, 20));
    eq("typing wins over the late server read", h.dom.nodes.nxEditBio.value, "typed while loading");
  }

  console.log("\n\u2500\u2500 video edit changes the caption only \u2500\u2500");

  {
    // The save path: exactly one field, and it is `caption`.
    const body = extractFn(VIDEOS, "saveEdit");
    ok("the update writes only the caption",
      /\.update\(\{\s*caption:\s*caption\s*\}\)/.test(body),
      (body.match(/\.update\([^)]*\)/) || [""])[0]);
    ok("it does not write a video url / thumb / duration",
      !/videoUrl|thumbUrl|duration|poster/.test(body));
    ok("the caption is capped at the field's maxlength (300)",
      /maxlength="300"/.test(VIDEOS) && /slice\(0,\s*300\)|maxlength/.test(VIDEOS));
    // The sheet itself exposes no other editable control.
    const sheet = extractFn(VIDEOS, "openEditVideo");
    ok("the sheet has a caption field", /id="nvEditCaption"/.test(sheet));
    ok("the sheet has no file input (the clip cannot be swapped)",
      !/type="file"/.test(sheet));
    ok("the sheet states the clip cannot be changed",
      /can\u2019t be changed|can't be changed/.test(sheet));
  }

  {
    // findVideo must see docs handed over by the profile grid.
    const ctx = {
      console, JSON, Object, Array, String, Number, Math, Date, Set, Map,
      state: { videos: [], myVideos: [], seen: {} }
    };
    ctx.window = ctx;
    vm.createContext(ctx);
    vm.runInContext([
      "const state = this.state;",
      extractFn(VIDEOS, "findVideo"),
      extractFn(VIDEOS, "rememberVideo"),
    ].join("\n") + "\n;this.find=findVideo;this.remember=rememberVideo;", ctx);

    eq("an unknown id is not found", ctx.find("old1"), null);
    ctx.remember({ id: "old1", uid: "me", caption: "grid video", videoUrl: "https://x/v.mp4" });
    const got = ctx.find("old1");
    ok("a grid doc becomes findable after handing it over", !!got, String(got));
    eq("...with its caption intact", got && got.caption, "grid video");

    // Re-remembering must merge, not clobber (a grid refresh passes fewer fields).
    ctx.remember({ id: "old1", caption: "edited" });
    const merged = ctx.find("old1");
    eq("re-remembering updates the caption", merged.caption, "edited");
    eq("...and keeps the other fields", merged.videoUrl, "https://x/v.mp4");
  }

  {
    // openEditVideo accepts the doc so the sheet opens from the grid.
    const src = extractFn(VIDEOS, "openEditVideo");
    ok("openEditVideo takes an optional doc", /function\s+openEditVideo\s*\(\s*id\s*,\s*doc\s*\)/.test(src));
    ok("it remembers a passed-in doc", /rememberVideo\(Object\.assign\(\{\s*id:\s*id\s*\}/.test(src));
  }

  {
    // The grid hands its own docs to the videos module.
    ok("the profile grid remembers each own video",
      /nexaVideosRemember\(v\)/.test(APP));
    ok("the videos module exports the hook",
      /window\.nexaVideosRemember\s*=\s*rememberVideo/.test(VIDEOS));
  }

  console.log("\n" + "=".repeat(64));
  console.log((fail === 0 ? "All " + pass + " checks passed." : pass + " passed, " + fail + " FAILED"));
  process.exit(fail === 0 ? 0 : 1);
})();
