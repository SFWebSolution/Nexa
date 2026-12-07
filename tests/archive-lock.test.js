/* Archive + Lock chats.
   These are the rules the user asked for: an archived chat leaves the main
   list and reappears in the Archived section (with its unread count intact),
   and a locked chat asks for the App Lock PIN or a fingerprint before it
   opens. Everything is device-local, so the tests drive the real functions
   with a stubbed localStorage. */
const fs = require("fs");
const vm = require("vm");
const path = require("path");
const src = fs.readFileSync(path.join(__dirname, "..", "app-main.js"), "utf8");

function grab(name) {
  let start = src.indexOf("function " + name + "(");
  // Keep the async keyword: slicing at "function" alone drops it and the
  // extracted body then fails to parse inside the vm context.
  if (src.slice(Math.max(0, start - 6), start) === "async ") start -= 6;
  if (start < 0) throw new Error("missing " + name);
  let i = src.indexOf("{", start), depth = 0;
  for (let j = i; j < src.length; j++) {
    if (src[j] === "{") depth++;
    else if (src[j] === "}") { depth--; if (depth === 0) return src.slice(start, j + 1); }
  }
  throw new Error("unbalanced " + name);
}

let pass = 0, fail = 0;
const ok = (n, c, e) => { if (c) { pass++; console.log("  \u2713 " + n); } else { fail++; console.log("  \u2717 " + n + (e ? " \u2014 " + e : "")); } };

/* Minimal row element: records listeners so a test can fire them, plus a
   timer queue so the 500ms long-press can be run on demand instead of waited
   for. */
function makeRow() {
  const listeners = {};
  const timers = [];
  const classes = new Set();
  const inner = { style: {} };
  return {
    style: {},
    dataset: {},
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
    },
    _classes: classes,
    _inner: inner,
    addEventListener: (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); },
    querySelector: (sel) => (sel === ".archived-row-inner" ? inner : null),
    fire: (type, ev) => {
      const e = Object.assign({ preventDefault() {}, stopPropagation() {} }, ev || {});
      (listeners[type] || []).forEach((fn) => fn(e));
    },
    runTimers: () => { const t = timers.splice(0); t.forEach((fn) => fn()); },
    _timers: timers,
  };
}

function makeEnv({ pin = null, bio = false, archived = {}, locked = {} } = {}) {
  const store = {};
  if (pin) store["nexa_app_lock_hash"] = pin;
  if (bio) { store["nexa_app_lock_bio"] = "1"; store["nexa_app_lock_cred"] = "abc"; }

  const ctx = {
    setTimeout: (fn) => { ctx._timers.push(fn); return ctx._timers.length; },
    clearTimeout: (id) => { if (id) ctx._timers[id - 1] = () => {}; },
    _timers: [],
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; },
    },
    archivedChats: archived,
    lockedChats: locked,
    currentUser: { uid: "me" },
    showNotifToast: () => {},
    savePrefs: () => {},
    renderUsers: () => {},
    renderMyGroups: () => {},
    console,
  };
  vm.createContext(ctx);
  const parts = [
    "function getChatKey(a,b){ return [a,b].sort().join('_'); }",
    "const unlockedThisSession = {};",
    "const APP_LOCK_KEY = 'nexa_app_lock_hash';",
    "const APP_LOCK_BIO_KEY = 'nexa_app_lock_bio';",
    "const APP_LOCK_CRED_KEY = 'nexa_app_lock_cred';",
    grab("hashAppLockPin"),
    grab("isGroupChatKey"),
    grab("contactChatKey"),
    grab("groupChatKey"),
    grab("isArchivedChat"),
    grab("isLockedChat"),
    grab("setArchivedChat"),
    grab("setLockedChat"),
    grab("appLockAvailable"),
    grab("biometricEnabled"),
    grab("ensureChatUnlocked"),
  ];
  vm.runInContext(parts.join("\n"), ctx);
  ctx._store = store;
  return ctx;
}

console.log("\n1) archive state");
{
  const env = makeEnv();
  const key = env.contactChatKey("friend");
  ok("a fresh chat is not archived", env.isArchivedChat(key) === false);
  env.setArchivedChat(key, true);
  ok("archiving marks the chat", env.isArchivedChat(key) === true);
  ok("archived chats are not locked by accident", env.isLockedChat(key) === false);
  env.setArchivedChat(key, false);
  ok("unarchiving clears it", env.isArchivedChat(key) === false);
}
{
  // A 1:1 key and a group key must never collide, or archiving a group would
  // archive a contact whose uid happens to match the group id.
  const env = makeEnv();
  ok("contact and group keys are distinct",
    env.contactChatKey("abc") !== env.groupChatKey("abc"),
    env.contactChatKey("abc") + " vs " + env.groupChatKey("abc"));
}
{
  // The chat key is symmetric, so both parties derive the same key for the
  // disappearing-messages / archive lookup.
  const env = makeEnv();
  ok("chat key is order-independent",
    env.contactChatKey("a") === env.contactChatKey("a"));
  env.currentUser = { uid: "zed" };
  const fromZed = env.contactChatKey("aaa");
  env.currentUser = { uid: "aaa" };
  const fromAaa = env.contactChatKey("zed");
  ok("both sides derive the same key", fromZed === fromAaa, fromZed + " / " + fromAaa);
}

console.log("\n2) lock state");
{
  const env = makeEnv();
  const key = env.contactChatKey("friend");
  env.setLockedChat(key, true);
  ok("locking marks the chat", env.isLockedChat(key) === true);
  ok("locking does not archive it", env.isArchivedChat(key) === false);
  env.setLockedChat(key, false);
  ok("unlocking clears it", env.isLockedChat(key) === false);
}

console.log("\n3) the unlock gate");
{
  // No PIN set up -> nothing to verify against, so the chat must open rather
  // than trapping the user in a chat they can never read.
  const env = makeEnv();
  const key = env.contactChatKey("friend");
  env.setLockedChat(key, true);
  ok("no App Lock PIN means the gate is open", env.appLockAvailable() === false);
  return_ = env.ensureChatUnlocked(key);
  return_.then((v) => {
    ok("locked chat opens when no PIN exists", v === true);
  });
}
{
  // Unlocked chats never prompt, regardless of PIN state.
  const env = makeEnv({ pin: "abc" });
  const key = env.contactChatKey("friend");
  env.ensureChatUnlocked(key).then((v) => {
    ok("an unlocked chat opens straight away", v === true);
  });
}

{
  // A locked chat on a device WITH a PIN must actually ask. requestChatUnlock
  // is replaced with a stub here (it is pure DOM), so this asserts the gate
  // consults it and honours a refusal.
  const env = makeEnv({ pin: "abc" });
  const key = env.contactChatKey("friend");
  env.setLockedChat(key, true);
  ok("App Lock reports available when a PIN exists", env.appLockAvailable() === true);

  let asked = 0;
  env.requestChatUnlock = () => { asked++; return Promise.resolve(false); };
  env.ensureChatUnlocked(key).then((v) => {
    ok("a refused unlock does not open the chat", v === false);
    ok("the gate prompted exactly once", asked === 1, "asked " + asked + "x");
  });
}
{
  // Accepting the prompt opens it, and the second open in the same session
  // does not prompt again (a lock that nags on every tap is unusable).
  const env = makeEnv({ pin: "abc" });
  const key = env.contactChatKey("friend");
  env.setLockedChat(key, true);
  let asked = 0;
  env.requestChatUnlock = () => { asked++; return Promise.resolve(true); };
  env.ensureChatUnlocked(key).then((v) => {
    ok("an accepted unlock opens the chat", v === true);
    return env.ensureChatUnlocked(key);
  }).then((v) => {
    ok("it stays open for the session", v === true);
    ok("it only asked once", asked === 1, "asked " + asked + "x");
  });
}

console.log("\n4) biometric is optional");
{
  const env = makeEnv();
  ok("biometric is off by default", env.biometricEnabled() === false);
  const withBio = makeEnv({ bio: true });
  ok("biometric reports on when a credential is stored", withBio.biometricEnabled() === true);
}
{
  // A bio flag without a stored credential must not claim biometrics work.
  const env = makeEnv();
  env._store["nexa_app_lock_bio"] = "1";
  ok("bio flag alone is not enough", env.biometricEnabled() === false);
}

console.log("\n5) the archived section renders");
{
  // Drive the REAL renderArchivedChats against a stub element so the HTML it
  // produces is checked, not just that the function exists.
  // The drawer binds gestures after painting, so the container needs a
  // querySelectorAll that hands back usable rows.
  const paintedRows = [];
  const box = {
    innerHTML: "",
    querySelectorAll: () => paintedRows,
  };
  const env = {
    allUsersData: [
      { uid: "a", displayName: "Ada" },
      { uid: "b", displayName: "Bola" },
      { uid: "c", displayName: "Chidi" },
    ],
    blockedUsers: {},
    unreadMessages: { a: 3 },
    latestMsgText: { a: "see you", b: "hi" },
    archivedChats: {},
    lockedChats: {},
    myGroups: [],
    archivedSectionOpen: true,
    isConnectedTo: () => true,
    escapeHtml: (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])),
    safeMediaUrl: (u) => u || "",
    getCommunitySeen: () => ({}),
    window: {},
    document: {
      getElementById: (id) => (id === "archivedSectionChats" ? box : (id === "userSearch" ? { value: "" } : null)),
    },
    console,
  };
  vm.createContext(env);
  vm.runInContext([
    "function getChatKey(a,b){ return [a,b].sort().join('_'); }",
    "function contactChatKey(uid){ return getChatKey('me', uid); }",
    "function groupChatKey(id){ return 'g_' + id; }",
    grab("isArchivedChat"),
    grab("isLockedChat"),
    grab("escapeJsAttr"),
    grab("groupHasUnread"),
    grab("archivedUnreadCount"),
    grab("bindArchivedRowGestures"),
    grab("renderArchivedChats"),
  ].join("\n"), env);

  env.archivedChats[env.contactChatKey("a")] = true;
  env.archivedChats[env.contactChatKey("b")] = true;
  env.renderArchivedChats();

  const html = box.innerHTML;
  ok("the header is rendered", /archived-header/.test(html));
  ok("the archived count is shown", />2</.test(html), html.slice(0, 120));
  ok("the unread total is shown", /archived-unread/.test(html) && /\b3\b/.test(html));
  ok("only archived contacts appear", /Ada/.test(html) && /Bola/.test(html) && !/Chidi/.test(html));
  ok("the archived row keeps its unread badge", /unread-badge/.test(html));
  ok("the row preview uses the last message", /see you/.test(html));
  ok("rows are marked for the section styling", /archived-item/.test(html));

  // Collapsed: header only, no rows.
  env.archivedSectionOpen = false;
  env.renderArchivedChats();
  ok("a collapsed archive hides its rows", !/Ada/.test(box.innerHTML) && /archived-header/.test(box.innerHTML));

  // Nothing archived: the section disappears entirely.
  env.archivedChats = {};
  env.renderArchivedChats();
  ok("an empty archive renders nothing", box.innerHTML === "", box.innerHTML);

  // Locked archived chats are marked with a lock.
  env.archivedChats[env.contactChatKey("a")] = true;
  env.lockedChats[env.contactChatKey("a")] = true;
  env.archivedSectionOpen = true;
  env.renderArchivedChats();
  ok("a locked archived chat shows a lock", /🔒/.test(box.innerHTML));
}

console.log("\n6) names survive the sheet handlers");
{
  // A contact name goes into an inline onclick inside a single-quoted JS
  // string. escapeHtml alone emits &#39; for an apostrophe, the HTML parser
  // turns it back into ', and "O'Brien" then breaks the handler so Archive and
  // Lock silently do nothing for that contact.
  const env = { escapeHtml: (s) => {
    if (!s) return "";
    return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  } };
  vm.createContext(env);
  vm.runInContext(grab("escapeJsAttr"), env);

  const decode = (s) => s.replace(/&#39;/g, "'").replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

  const names = ["O'Brien", "Ada", 'a"b', "back\\slash", "x</div><script>alert(1)</script>"];
  names.forEach((n) => {
    const attr = "toggleArchiveChat('k','" + env.escapeJsAttr(n) + "')";
    const decoded = decode(attr);
    let parses = true;
    let received = null;
    try { new Function("toggleArchiveChat", decoded)((k, v) => { received = v; }); }
    catch (e) { parses = false; }
    ok("a handler for " + JSON.stringify(n) + " parses", parses);
    ok("the name round-trips", received === n, JSON.stringify(received));
  });

  ok("an apostrophe is backslash-escaped before HTML encoding",
    env.escapeJsAttr("O'Brien") === "O\\&#39;Brien",
    env.escapeJsAttr("O'Brien"));
}

console.log("\n7) archived rows can be unarchived and unlocked");
{
  // The drawer paints its own markup, so it never inherited the main list's
  // long press. Without these gestures an archived chat was a dead end: you
  // could open it, but there was no route back to Unarchive or Unlock.
  const row = makeRow();
  const calls = [];
  // The long-press timer is queued rather than run, so the test can fire it.
  const env = {
    navigator: {},
    window: {},
    setTimeout: (fn) => { row._timers.push(fn); return row._timers.length; },
    clearTimeout: (id) => { if (id) row._timers[id - 1] = () => {}; },
  };
  vm.createContext(env);
  vm.runInContext(grab("bindArchivedRowGestures"), env);
  env.bindArchivedRowGestures(row, {
    onOpen: () => calls.push("open"),
    onMenu: () => calls.push("menu"),
    onUnarchive: () => calls.push("unarchive"),
  });

  const press = (x, y) => row.fire("pointerdown", { pointerType: "touch", button: 0, clientX: x, clientY: y });
  const dragTo = (x, y) => row.fire("pointermove", { clientX: x, clientY: y });

  // A plain tap opens the chat.
  press(200, 100); row.fire("pointerup", {}); row.fire("click", {});
  ok("a tap opens the chat", calls.join(",") === "open", calls.join(","));

  // A long press opens the sheet, which carries Unarchive / Unlock.
  calls.length = 0;
  press(200, 100); row.runTimers();
  ok("a long press opens the action sheet", calls.join(",") === "menu", calls.join(","));

  // The click that follows a long press must not also open the chat.
  calls.length = 0;
  row.fire("pointerup", {}); row.fire("click", {});
  ok("the click after a long press is swallowed", calls.join(",") === "", calls.join(","));

  // Right-click opens the sheet too (desktop / Android contextmenu).
  calls.length = 0;
  row.fire("contextmenu", {});
  ok("a right-click opens the action sheet", calls.join(",") === "menu", calls.join(","));
  row.fire("click", {});
  ok("the click after a right-click is swallowed", calls.join(",") === "menu", calls.join(","));

  // Swiping left far enough unarchives, and the trailing click is swallowed.
  calls.length = 0;
  press(200, 100); dragTo(150, 102); dragTo(100, 104); row.fire("pointerup", {});
  ok("swiping left unarchives", calls.join(",") === "unarchive", calls.join(","));
  ok("the row is reset after the swipe", row._inner.style.transform === "", row._inner.style.transform);
  row.fire("click", {});
  ok("the click after a swipe does not open the chat", calls.join(",") === "unarchive", calls.join(","));

  // A short swipe settles back without unarchiving.
  calls.length = 0;
  press(200, 100); dragTo(185, 101); row.fire("pointerup", {});
  ok("a short swipe does nothing", calls.join(",") === "", calls.join(","));

  // A vertical drag is scrolling, not a swipe.
  calls.length = 0;
  press(200, 100); dragTo(197, 190); row.fire("pointerup", {});
  ok("a vertical drag does not unarchive", calls.join(",") === "", calls.join(","));

  // Swiping right is not the gesture.
  calls.length = 0;
  press(100, 100); dragTo(190, 101); row.fire("pointerup", {});
  ok("swiping right does nothing", calls.join(",") === "", calls.join(","));

  // A cancelled drag leaves the row where it was.
  calls.length = 0;
  press(200, 100); dragTo(120, 101); row.fire("pointercancel", {});
  ok("a cancelled drag does not unarchive", calls.join(",") === "", calls.join(","));
  ok("a cancelled drag resets the row", row._inner.style.transform === "", row._inner.style.transform);

  // The markup has to actually bind, in both panes.
  ok("archived 1:1 rows bind the gestures",
    /renderArchivedChats[\s\S]{0,4000}bindArchivedRowGestures/.test(src));
  ok("archived group rows bind the gestures",
    /renderArchivedGroups[\s\S]{0,4000}bindArchivedRowGestures/.test(src));
  ok("archived rows carry the swipe hint", (src.match(/archived-swipe-hint/g) || []).length >= 2);
  ok("the long press routes to the shared action sheet",
    /onMenu:\s*\(\)\s*=>\s*\{[^}]*openChatActionSheet/.test(src));

  // Prove the drawer actually wires the rows: paint it for real, then drive a
  // long press on a painted row and check the sheet opened for that contact.
  // A regex over the source cannot catch a binding that is present but never
  // reached (or is dead code), so this runs the real render.
  const rowA = makeRow();
  rowA.dataset.uid = "a";
  const painted = [rowA];
  const menuFor = [];
  const env2 = {
    allUsersData: [
      { uid: "a", displayName: "Ada" },
      { uid: "b", displayName: "Bola" },
    ],
    blockedUsers: {},
    unreadMessages: {},
    latestMsgText: {},
    archivedChats: {},
    lockedChats: {},
    myGroups: [],
    archivedSectionOpen: true,
    isConnectedTo: () => true,
    escapeHtml: (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])),
    safeMediaUrl: (u) => u || "",
    navigator: {},
    showNotifToast: () => {},
    window: {},
    setTimeout: (fn) => { rowA._timers.push(fn); return rowA._timers.length; },
    clearTimeout: (id) => { if (id) rowA._timers[id - 1] = () => {}; },
    openChatActionSheet: (user) => menuFor.push(user && user.uid),
    openArchivedContact: () => {},
    toggleArchiveChat: () => {},
    document: {
      getElementById: (id) => (id === "archivedSectionChats"
        ? { innerHTML: "", querySelectorAll: () => painted }
        : (id === "userSearch" ? { value: "" } : null)),
    },
  };
  vm.createContext(env2);
  vm.runInContext([
    "function getChatKey(a,b){ return [a,b].sort().join('_'); }",
    "function contactChatKey(uid){ return getChatKey('me', uid); }",
    "function groupChatKey(id){ return 'g_' + id; }",
    grab("isArchivedChat"),
    grab("isLockedChat"),
    grab("escapeJsAttr"),
    grab("archivedUnreadCount"),
    grab("bindArchivedRowGestures"),
    grab("renderArchivedChats"),
  ].join("\n"), env2);

  env2.archivedChats[env2.contactChatKey("a")] = true;
  env2.renderArchivedChats();

  rowA.fire("pointerdown", { pointerType: "touch", button: 0, clientX: 200, clientY: 100 });
  rowA.runTimers();
  ok("the painted drawer row opens the sheet on a long press",
    menuFor.join(",") === "a", menuFor.join(","));
}

console.log("\n8) structural wiring");
{
  const needs = [
    ["renderArchivedChats is defined", /function renderArchivedChats\(/],
    ["the archived section is rendered by the chat list", /renderArchivedChats\(\);[\s\S]{0,400}Build a uid -> node map/],
    ["archived chats leave the main list", /list = list\.filter\(u => !isArchivedChat\(contactChatKey\(u\.uid\)\)\)/],
    ["archived rows open through the lock gate", /async function openArchivedContact\(uid\)[\s\S]{0,200}ensureChatUnlocked/],
    ["selectChat asks for the PIN", /if \(isLockedChat\(lockKey\) && !unlockedThisSession\[lockKey\]\)/],
    // The gate now lives INSIDE selectGroupChat so notification taps, invite
    // links and the post-join flow are covered too — not just the row tap.
    ["groups are gated too", /function selectGroupChat\(group\) \{[\s\S]{0,700}if \(isLockedChat\(lockKey\) && !unlockedThisSession\[lockKey\]\)[\s\S]{0,120}selectGroupChat\(group\)/],
    ["groups can be archived", /myGroups\.filter\(g => !isArchivedChat\(groupChatKey\(g\.id\)\)\)/],
    ["group long-press opens the sheet", /function openGroupActionSheet\(groupId\)/],
    ["the unlock modal offers fingerprint", /alsChatBio/],
    ["the unlock modal calls verifyBiometric", /verifyBiometric\(\)/],
    ["locking without a PIN routes to App Lock setup", /if \(!appLockAvailable\(\)\)[\s\S]{0,300}openAppLockSetupModal\(\)/],
  ];
  needs.forEach(([name, re]) => ok(name, re.test(src)));
}
{
  const html = fs.readFileSync(path.join(__dirname, "..", "dashboard.html"), "utf8");
  ok("chats pane has an archived mount", /id="archivedSectionChats"/.test(html));
  ok("groups pane has an archived mount", /id="archivedSectionGroups"/.test(html));
  ok("the sheet has a stable list id", /id="chatActionList"/.test(html));
}
{
  const css = fs.readFileSync(path.join(__dirname, "..", "dashboard.css"), "utf8");
  ok("archived header is styled", /\.archived-header\s*\{/.test(css));
  ok("archived section scrolls", /\.archived-section\s*\{[^}]*overflow-y:\s*auto/.test(css));
  ok("the chevron flips when open", /\.archived-chevron\.open\s*\{[^}]*rotate\(180deg\)/.test(css));
}

setTimeout(() => {
  console.log("\n" + (fail === 0 ? "\u2713 PASSED" : "\u2717 FAILED") + " \u2014 " + pass + " passed, " + fail + " failed");
  process.exit(fail === 0 ? 0 : 1);
}, 60);
