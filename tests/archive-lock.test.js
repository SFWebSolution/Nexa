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

function makeEnv({ pin = null, bio = false, archived = {}, locked = {} } = {}) {
  const store = {};
  if (pin) store["nexa_app_lock_hash"] = pin;
  if (bio) { store["nexa_app_lock_bio"] = "1"; store["nexa_app_lock_cred"] = "abc"; }

  const ctx = {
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
  const box = { innerHTML: "" };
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

console.log("\n7) structural wiring");
{
  const needs = [
    ["renderArchivedChats is defined", /function renderArchivedChats\(/],
    ["the archived section is rendered by the chat list", /renderArchivedChats\(\);[\s\S]{0,400}Build a uid -> node map/],
    ["archived chats leave the main list", /list = list\.filter\(u => !isArchivedChat\(contactChatKey\(u\.uid\)\)\)/],
    ["archived rows open through the lock gate", /async function openArchivedContact\(uid\)[\s\S]{0,200}ensureChatUnlocked/],
    ["selectChat asks for the PIN", /if \(isLockedChat\(lockKey\) && !unlockedThisSession\[lockKey\]\)/],
    ["groups are gated too", /if \(isLockedChat\(key\) && !unlockedThisSession\[key\]\)[\s\S]{0,120}selectGroupChat/],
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
