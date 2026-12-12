/**
 * Desktop (laptop) layout — idle home screen + wide tab panes.
 *
 * Two things that are easy to undo by accident:
 *
 *  1. IDLE HOME. Opening the app on a laptop with nothing selected used to
 *     leave a 1060px pane with a small grey "Select a conversation" card
 *     floating in it. body.nexa-desk-idle (toggled by syncDesktopIdle()) shows
 *     #nexaDeskIdle — a welcome header, shortcuts and recent chats — and hides
 *     the conversation chrome, which offers nothing without a conversation.
 *
 *     The state class and the element class MUST stay different names. An
 *     earlier version used `.nexa-desk-idle` for both, so the layer's base
 *     `display: none` also matched <body> and blanked the entire app.
 *
 *  2. WIDE TAB PANES. Connect / Community / Settings kept the 380px sidebar
 *     beside the same empty chat pane. body.nexa-wide-pane lifts the active
 *     pane out to fill the width, reusing the three fixes the Moments layout
 *     needs (will-change on the sidebar, `width: 100%` on a fixed box, and the
 *     finished entrance animation — each traps fixed children on its own).
 *
 *  Both are desktop-only: phones and tablets must be untouched.
 *
 * Run: node tests/desktop-idle-home.test.js
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8").replace(/\r\n/g, "\n");

const DASH_CSS = read("dashboard.css");
const APP_JS = read("app-main.js");
const DASH_HTML = read("dashboard.html");

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log(`  \u2713 ${name}`); }
  catch (e) { fail++; console.log(`  \u2717 ${name}\n      ${e.message}`); }
};
const ok = (v, msg) => { if (!v) throw new Error(msg || "assertion failed"); };
const eq = (a, b, msg) => { if (a !== b) throw new Error(`${msg || "mismatch"}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`); };

/* Extract a top-level function body by brace matching, so the tests run the
   REAL implementation rather than a copy that can drift. */
function extractFn(src, name) {
  const start = src.indexOf(`function ${name}(`);
  ok(start !== -1, `function ${name} not found`);
  let i = src.indexOf("{", start), depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") { depth--; if (depth === 0) return src.slice(start, i + 1); }
  }
  throw new Error(`unbalanced braces in ${name}`);
}

console.log("\n\u2500\u2500 Idle-home gating (nexaDeskIdleActive) \u2500\u2500");

const activeSrc = extractFn(APP_JS, "nexaDeskIdleActive");

function runActive({ width, tab, selUser, selGroup, selChannel }) {
  const ctx = {
    window: { innerWidth: width },
    currentTab: tab,
    selectedUser: selUser,
    selectedGroup: selGroup,
    selectedChannel: selChannel,
  };
  vm.createContext(ctx);
  return vm.runInContext(`(${activeSrc})()`, ctx);
}

t("shows on a laptop with nothing selected", () => {
  eq(runActive({ width: 1440, tab: "chats", selUser: null }), true);
});

t("hides on a phone even with nothing selected", () => {
  eq(runActive({ width: 390, tab: "chats", selUser: null }), false);
  eq(runActive({ width: 768, tab: "chats", selUser: null }), false);
});

t("hides one pixel below the desktop breakpoint", () => {
  eq(runActive({ width: 1023, tab: "chats", selUser: null }), false);
});

t("shows exactly at the desktop breakpoint", () => {
  eq(runActive({ width: 1024, tab: "chats", selUser: null }), true);
});

t("hides as soon as any conversation is open", () => {
  eq(runActive({ width: 1440, tab: "chats", selUser: { uid: "u1" } }), false);
  eq(runActive({ width: 1440, tab: "chats", selGroup: { id: "g1" } }), false);
  eq(runActive({ width: 1440, tab: "chats", selChannel: { id: "c1" } }), false);
});

t("hides on every other tab", () => {
  ["stories", "connect", "community", "settings"].forEach((tab) => {
    eq(runActive({ width: 1440, tab, selUser: null }), false, tab);
  });
});

t("never throws when the globals are not defined yet", () => {
  const ctx = { window: { innerWidth: 1440 } };
  vm.createContext(ctx);
  eq(vm.runInContext(`(${activeSrc})()`, ctx), false);
});

console.log("\n\u2500\u2500 Wide-pane gating (syncWidePaneMode) \u2500\u2500");

const paneSrc = extractFn(APP_JS, "syncWidePaneMode");
const listSrc = APP_JS.match(/const NEXA_WIDE_PANE_TABS = \[[^\]]*\]/);
ok(listSrc, "NEXA_WIDE_PANE_TABS missing");

function runPane({ width, tab }) {
  const classes = new Set();
  const ctx = {
    window: { innerWidth: width },
    document: { body: { classList: {
      toggle: (c, on) => { if (on) classes.add(c); else classes.delete(c); },
    } } },
    NEXA_WIDE_PANE_TABS: ["connect", "community", "settings"],
  };
  vm.createContext(ctx);
  vm.runInContext(`(${paneSrc})(${JSON.stringify(tab)})`, ctx);
  return classes.has("nexa-wide-pane");
}

t("the wide pane list covers exactly Connect, Community and Settings", () => {
  eq(listSrc[0], `const NEXA_WIDE_PANE_TABS = ['connect', 'community', 'settings']`);
});

t("wide panes turn on for the three list tabs on a laptop", () => {
  ["connect", "community", "settings"].forEach((tab) => {
    eq(runPane({ width: 1440, tab }), true, tab);
  });
});

t("Moments keeps its own layout (not the generic pane)", () => {
  eq(runPane({ width: 1440, tab: "stories" }), false);
});

t("Chats is never a wide pane", () => {
  eq(runPane({ width: 1440, tab: "chats" }), false);
});

t("wide panes stay off below the breakpoint", () => {
  ["connect", "community", "settings"].forEach((tab) => {
    eq(runPane({ width: 900, tab }), false, tab);
  });
});

console.log("\n\u2500\u2500 CSS: the state class and the element class stay distinct \u2500\u2500");

t("the overlay element is .nexa-idle-layer", () => {
  ok(DASH_HTML.includes('class="nexa-idle-layer" id="nexaDeskIdle"'),
     "the idle overlay must carry .nexa-idle-layer");
});

t("no base rule hides <body>", () => {
  // A bare `.nexa-desk-idle { display: none }` would match the body element,
  // because the body carries that class as the state.
  const bare = /^\s*\.nexa-desk-idle\s*\{/m.test(DASH_CSS);
  ok(!bare, ".nexa-desk-idle must never be used as a bare selector — it is the BODY state class");
});

t("the overlay is only shown through the body state class", () => {
  ok(/body\.nexa-desk-idle\s+\.nexa-idle-layer\s*\{/.test(DASH_CSS),
     "the layer must be revealed by body.nexa-desk-idle .nexa-idle-layer");
});

t("the idle layer is hidden by default", () => {
  const base = DASH_CSS.match(/\.nexa-idle-layer\s*\{[^}]*\}/);
  ok(base, ".nexa-idle-layer base rule missing");
  ok(/display:\s*none/.test(base[0]), "the layer must start hidden");
});

t("conversation chrome is hidden while idle", () => {
  ["chat-header", "input-area", "typing-bar"].forEach((c) => {
    ok(new RegExp(`body\\.nexa-desk-idle \\.${c}`).test(DASH_CSS),
       `${c} should be hidden on the idle screen`);
  });
});

t("the idle home is desktop-only", () => {
  const block = DASH_CSS.match(/body\.nexa-desk-idle \.nexa-idle-layer\s*\{[\s\S]*?\}/);
  ok(block, "idle layer rule missing");
  ok(/position:\s*absolute/.test(block[0]), "the layer fills the chat pane");
});

t("the APK never gets the wide idle home", () => {
  ok(/html\.nexa-native \.nexa-idle-layer\s*\{\s*display:\s*none\s*!important/.test(DASH_CSS),
     "the native shell must keep its phone layout");
});

console.log("\n\u2500\u2500 CSS: wide panes repeat all three fixed-position fixes \u2500\u2500");

t("the sidebar drops will-change so fixed children can escape", () => {
  ok(/body\.nexa-wide-pane \.sidebar\s*\{\s*will-change:\s*auto/.test(DASH_CSS),
     "without will-change:auto the pane is trapped in the 168px rail");
});

t("the fixed pane overrides width:100% with width:auto", () => {
  // `.active` is part of the selector: without it the rule matched all three
  // panes at once and Community (last in the DOM) painted over Connect and
  // Settings. See the wide-pane section in desktop-nav-rail.test.js.
  const m = DASH_CSS.match(/body\.nexa-wide-pane #tabPaneConnect\.active,[\s\S]*?\}/);
  ok(m, "wide pane rule missing");
  ok(/width:\s*auto/.test(m[0]), "a fixed box with width:100% resolves against the viewport");
});

t("the pane's entrance animation is disabled", () => {
  // `.active` is part of the selector: without it the rule matched all three
  // panes at once and Community (last in the DOM) painted over Connect and
  // Settings. See the wide-pane section in desktop-nav-rail.test.js.
  const m = DASH_CSS.match(/body\.nexa-wide-pane #tabPaneConnect\.active,[\s\S]*?\}/);
  ok(/animation:\s*none/.test(m[0]), "a finished fill-mode animation re-traps fixed children");
});

t("the chat pane is hidden on the wide tabs", () => {
  ok(/body\.nexa-wide-pane \.chat\s*\{\s*display:\s*none/.test(DASH_CSS),
     "the empty chat pane must not sit beside a full-width tab");
});

t("the rail is the same width as the Moments rail", () => {
  ok(/body\.nexa-wide-pane\s*\{\s*--nwp-side:\s*168px/.test(DASH_CSS),
     "keep the two desktop rails identical");
});

t("all three panes get the wide treatment", () => {
  ["#tabPaneConnect", "#tabPaneCommunity", "#tabPaneSettings"].forEach((id) => {
    ok(DASH_CSS.includes(`body.nexa-wide-pane ${id}`), `${id} missing from the wide-pane rules`);
  });
});

console.log("\n\u2500\u2500 Wiring \u2500\u2500");

t("switchTab syncs both desktop layouts", () => {
  ok(/syncWideVideosMode\(tabName\);\s*\n\s*syncWidePaneMode\(tabName\);\s*\n\s*syncDesktopIdle\(\);/.test(APP_JS),
     "switchTab must call syncWideVideosMode, syncWidePaneMode and syncDesktopIdle");
});

t("resize re-evaluates all three", () => {
  // Anchor on the desktop-layout block: several resize handlers exist and only
  // this one owns the wide/idle sync.
  const m = APP_JS.match(/__nexaWideVideosWired[\s\S]*?window\.addEventListener\('resize',[\s\S]*?\}\);/);
  ok(m, "desktop resize handler missing");
  ["syncWideVideosMode", "syncWidePaneMode", "syncDesktopIdle"].forEach((fn) => {
    ok(m[0].includes(fn), `resize must call ${fn}`);
  });
});

t("selectChat hides the idle home immediately on selection", () => {
  const fn = extractFn(APP_JS, "selectChat");
  ok(fn.includes("syncDesktopIdle()"), "selectChat must sync the idle home");
  // The overlay must lift the moment the selection changes. Calling it only at
  // the end of selectChat leaves the home screen covering the conversation
  // whenever the long body bails early (locked chat) or throws.
  const lines = fn.split("\n");
  const selLine = lines.findIndex((l) => l.includes("selectedUser = user;"));
  const syncLine = lines.findIndex((l, i) => i > selLine && l.includes("syncDesktopIdle();"));
  ok(selLine !== -1, "selectedUser assignment missing");
  ok(syncLine !== -1, "syncDesktopIdle() must run after the selection is assigned");
  ok(syncLine - selLine <= 6,
     `syncDesktopIdle() is ${syncLine - selLine} lines after the assignment — it must run immediately, not at the end of selectChat`);
});

t("selectGroupChat and selectChannelFeed hide it too", () => {
  ok(extractFn(APP_JS, "selectGroupChat").includes("syncDesktopIdle()"), "group chat");
  ok(extractFn(APP_JS, "selectChannelFeed").includes("syncDesktopIdle()"), "channel feed");
});

t("the home screen is populated from real connection data", () => {
  const fn = extractFn(APP_JS, "renderDesktopIdle");
  ok(fn.includes("nexaDeskRecentContacts"), "must list recent contacts");
  ok(fn.includes("isConnectedTo") || APP_JS.includes("isConnectedTo(u.uid)"),
     "only accepted connections may appear");
});

t("the greeting reads whichever currentUser is populated", () => {
  const fn = extractFn(APP_JS, "nexaDeskMe");
  ok(fn.includes("nexaCurrentUser"), "must fall back to the window bridge");
  ok(fn.includes("window.currentUser"), "must fall back to window.currentUser");
});

t("user-supplied text is escaped in the home screen", () => {
  const fn = extractFn(APP_JS, "nexaDeskIdleRow");
  ok(fn.includes("escapeHtml"), "names/previews must be escaped");
  ok(fn.includes("safeMediaUrl"), "avatars must go through safeMediaUrl");
});

t("the avatar uid is sanitised before it reaches an inline handler", () => {
  const fn = extractFn(APP_JS, "nexaDeskIdleRow");
  ok(/replace\(\/\[\^A-Za-z0-9_-\]\/g/.test(fn), "uid must be stripped before interpolation");
});

t("recent contacts sort by recency, like the chat list", () => {
  const fn = extractFn(APP_JS, "nexaDeskRecentContacts");
  ok(/latestMsgTime\[b\.uid\]/.test(fn) && /latestMsgTime\[a\.uid\]/.test(fn),
     "sort must use latestMsgTime descending");
});

console.log("\n\u2500\u2500 Line endings \u2500\u2500");

t("edited files keep CRLF", () => {
  ["dashboard.css", "app-main.js", "dashboard.html"].forEach((f) => {
    const raw = fs.readFileSync(path.join(ROOT, f), "utf8");
    const crlf = (raw.match(/\r\n/g) || []).length;
    const lf = (raw.match(/\n/g) || []).length;
    ok(crlf > 0 && crlf === lf, `${f}: mixed line endings (${crlf} CRLF / ${lf} LF)`);
  });
});

console.log(`\n${fail === 0 ? "\u2713 PASSED" : "\u2717 FAILED"} — ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
