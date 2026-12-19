/* Views count ONE PER PERSON, and the device account switcher.

   Both features are driven through their real source, not pattern-matched:
   - the view logic is lifted out of nexa-videos.js and run against a Firestore
     stub that models the per-user marker doc, so "does a repeat view write
     again?" is answered by actually running the transaction;
   - the account store is lifted out of app-main.js and run against a real
     localStorage stub.
*/
const fs = require("fs");
const vm = require("vm");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const videosSrc = fs.readFileSync(path.join(ROOT, "nexa-videos.js"), "utf8");
const appSrc = fs.readFileSync(path.join(ROOT, "app-main.js"), "utf8");

let pass = 0, fail = 0;
const ok = (n, c, x) => {
  if (c) { pass++; console.log("  \u2713 " + n); }
  else { fail++; console.log("  \u2717 " + n + (x ? " -> " + x : "")); }
};
const eq = (n, got, want) => ok(n + " (got " + JSON.stringify(got) + ")", JSON.stringify(got) === JSON.stringify(want));

// ── brace-matched extraction ────────────────────────────────────────────────
function grab(src, name) {
  let i = src.indexOf("function " + name);
  if (i < 0) throw new Error("missing " + name);
  if (src.slice(Math.max(0, i - 6), i) === "async ") i -= 6;
  let d = 0;
  for (let k = src.indexOf("{", i); k < src.length; k++) {
    if (src[k] === "{") d++;
    else if (src[k] === "}") { d--; if (d === 0) return src.slice(i, k + 1); }
  }
  throw new Error("unbalanced " + name);
}

console.log("\n1. Video views are per person, not per session");

// ── Firestore stub modelling videos/{id}/views/{uid} ───────────────────────
const viewMarks = new Set();   // "videoId/uid" already counted
const viewIncrements = [];     // every parent `views` increment actually applied
const transactions = [];       // every transaction started

const viewSandbox = {
  console, Date, Number, String, Object, Promise, JSON, Set, Map,
  localStorage: (() => {
    const m = new Map();
    return {
      getItem: k => (m.has(k) ? m.get(k) : null),
      setItem: (k, v) => m.set(k, String(v)),
      removeItem: k => m.delete(k),
      _dump: () => m
    };
  })(),
};
viewSandbox.fv = () => ({ increment: n => ({ __inc: n }) });
viewSandbox.myUid = () => "me";
viewSandbox.state = { viewed: new Set() };
viewSandbox.window = viewSandbox;
viewSandbox.window.db = {
  collection: () => ({
    doc: (id) => ({
      _id: id,
      collection: (sub) => ({
        doc: (uid) => ({
          _key: id + "/" + uid,
          get: () => Promise.resolve({ exists: viewMarks.has(id + "/" + uid) })
        })
      })
    })
  }),
  runTransaction: (fn) => {
    transactions.push(1);
    return fn({
      get: (ref) => Promise.resolve({ exists: viewMarks.has(ref._key) }),
      set: (ref) => { viewMarks.add(ref._key); },
      update: (ref, patch) => {
        if (ref && ref._id && patch && patch.views) viewIncrements.push({ id: ref._id, n: patch.views.__inc });
      }
    });
  }
};

const viewCode = [
  grab(videosSrc, "viewedKey"),
  grab(videosSrc, "seenViewLocally"),
  grab(videosSrc, "rememberViewLocally"),
  grab(videosSrc, "bumpView")
].join("\n");
vm.createContext(viewSandbox);
vm.runInContext(viewCode, viewSandbox, { filename: "views.js" });

const flush = () => new Promise(r => setTimeout(r, 0));

(async () => {
  // First view by "me" on someone else's video.
  viewSandbox.bumpView("v1", "author1");
  await flush();
  eq("first view starts a transaction", transactions.length, 1);
  eq("first view increments views by 1", viewIncrements, [{ id: "v1", n: 1 }]);
  ok("first view writes the per-user marker", viewMarks.has("v1/me"));

  // Same session, scroll back and forth — the in-session guard blocks it.
  viewSandbox.bumpView("v1", "author1");
  viewSandbox.bumpView("v1", "author1");
  await flush();
  eq("repeated views in one session do not write again", viewIncrements.length, 1);

  // Simulate a reload: fresh session Set, localStorage still has the marker.
  viewSandbox.state.viewed = new Set();
  viewSandbox.bumpView("v1", "author1");
  await flush();
  eq("a reload does not add a second view (local marker)", viewIncrements.length, 1);

  // Simulate a DIFFERENT device: no localStorage, no session Set, but the
  // server-side marker exists (they already viewed on the phone).
  viewSandbox.localStorage._dump().clear();
  viewSandbox.state.viewed = new Set();
  viewSandbox.bumpView("v1", "author1");
  await flush();
  eq("another device does not add a second view (server marker)", viewIncrements.length, 1);
  eq("the transaction still ran to check the server", transactions.length, 2);

  // A genuinely new person DOES count.
  viewSandbox.myUid = () => "someone-else";
  viewSandbox.state.viewed = new Set();
  viewSandbox.bumpView("v1", "author1");
  await flush();
  eq("a different person adds exactly one view", viewIncrements.length, 2);
  eq("their increment is 1", viewIncrements[1], { id: "v1", n: 1 });

  // Your own video is never a view.
  viewSandbox.myUid = () => "author1";
  viewSandbox.state.viewed = new Set();
  viewSandbox.bumpView("v1", "author1");
  await flush();
  eq("viewing your own video counts nothing", viewIncrements.length, 2);
  ok("and no marker is written for yourself", !viewMarks.has("v1/author1"));

  // A video you have never seen still counts.
  viewSandbox.myUid = () => "me";
  viewSandbox.state.viewed = new Set();
  viewSandbox.bumpView("v2", "author1");
  await flush();
  eq("a first-time video counts once", viewIncrements.length, 3);

  console.log("\n2. Saved accounts on the device");

  const store = new Map();
  const acctSandbox = {
    console, Date, Number, String, Object, Promise, JSON, Array,
    localStorage: {
      getItem: k => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: k => store.delete(k)
    },
    sessionStorage: (() => {
      const m = new Map();
      return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), _dump: () => m };
    })(),
    escapeHtml: (s) => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])),
    safeMediaUrl: (u) => u,
    lucide: { createIcons() {} },
    showNotifToast: () => {},
    window: {},
  };
  acctSandbox.window = acctSandbox;
  acctSandbox.currentUser = { uid: "u1", email: "one@example.com" };
  acctSandbox.document = { getElementById: () => null };
  acctSandbox.nexaCacheClearAll = () => {};

  const acctCode = [
    'const NEXA_ACCOUNTS_KEY = "nexa_saved_accounts";',
    'const NEXA_ACCOUNTS_MAX = 6;',
    grab(appSrc, "getSavedAccounts"),
    grab(appSrc, "saveAccounts"),
    grab(appSrc, "rememberAccount"),
    grab(appSrc, "forgetAccount"),
    grab(appSrc, "updateSavedAccountProfile"),
    grab(appSrc, "startAccountSwitch"),
    grab(appSrc, "switchToAccount"),
    grab(appSrc, "openAddAccount")
  ].join("\n");
  vm.createContext(acctSandbox);
  vm.runInContext(acctCode, acctSandbox, { filename: "accounts.js" });

  eq("no saved accounts to start with", acctSandbox.getSavedAccounts(), []);

  acctSandbox.rememberAccount({ uid: "u1", email: "one@example.com" }, "Ada");
  eq("signing in records the account automatically", acctSandbox.getSavedAccounts().length, 1);
  eq("with its email and name", [acctSandbox.getSavedAccounts()[0].email, acctSandbox.getSavedAccounts()[0].name], ["one@example.com", "Ada"]);

  // No password/token must ever be stored.
  const raw = store.get("nexa_saved_accounts");
  ok("nothing credential-shaped is persisted", !/password|token|secret/i.test(raw));

  acctSandbox.rememberAccount({ uid: "u2", email: "two@example.com" }, "Bo");
  const list = acctSandbox.getSavedAccounts();
  eq("a second account is kept", list.length, 2);
  eq("the newest is first", list[0].uid, "u2");

  // Re-signing in must not duplicate.
  acctSandbox.rememberAccount({ uid: "u1", email: "one@example.com" }, "Ada");
  eq("signing in again does not duplicate the account", acctSandbox.getSavedAccounts().length, 2);
  eq("and moves it to the top", acctSandbox.getSavedAccounts()[0].uid, "u1");

  acctSandbox.updateSavedAccountProfile("u1", "Ada Lovelace", "https://x/a.png");
  const u1 = acctSandbox.getSavedAccounts().find(a => a.uid === "u1");
  eq("the profile name refreshes the label", u1.name, "Ada Lovelace");
  eq("and the avatar", u1.photo, "https://x/a.png");

  acctSandbox.forgetAccount("u2");
  eq("removing one account leaves the other", acctSandbox.getSavedAccounts().map(a => a.uid), ["u1"]);

  // Switching must not carry one account's device-wide state into the next.
  store.set("nexa_latest_msg_time", "{}");
  store.set("nexa_latest_msg_text", "{}");
  store.set("seenStories", "{}");
  let navigatedTo = null;
  acctSandbox.window.location = { set href(v) { navigatedTo = v; }, get href() { return navigatedTo; } };
  acctSandbox.switchToAccount("u1");
  eq("switching sends the user to the add-account sign-in", navigatedTo, "login.html?addAccount=1&next=dashboard.html");
  ok("the previous account's chat order is dropped", !store.has("nexa_latest_msg_time"));
  ok("the previous account's seen-stories are dropped", !store.has("seenStories"));
  ok("the account list itself survives a switch", store.has("nexa_saved_accounts"));

  // "Add account" must clean up exactly like a switch — it also replaces the
  // session, so it must not carry the old account's device-wide state over.
  store.set("nexa_latest_msg_time", "{}");
  store.set("seenStories", "{}");
  navigatedTo = null;
  acctSandbox.openAddAccount();
  eq("Add account opens the same sign-in flow", navigatedTo, "login.html?addAccount=1&next=dashboard.html");
  ok("Add account also drops the previous chat order", !store.has("nexa_latest_msg_time"));
  ok("Add account also drops seen-stories", !store.has("seenStories"));

  console.log("\n3. Add-account mode wiring");

  const loginSrc = fs.readFileSync(path.join(ROOT, "login.html"), "utf8");
  const signupSrc = fs.readFileSync(path.join(ROOT, "signup.html"), "utf8");
  ok("login.html suppresses the auto-login bounce in add-account mode",
    /onAuthStateChanged\(auth, async \(user\) => \{\s*if \(NEXA_ADD_ACCOUNT\) return;/.test(loginSrc));
  ok("login.html shows a Cancel route back to the dashboard",
    /id="addAccountBanner"[\s\S]{0,300}?href="dashboard\.html"[\s\S]{0,80}?Cancel/.test(loginSrc));
  ok("signup.html suppresses the auto-login bounce in add-account mode",
    /onAuthStateChanged\(auth, \(user\) => \{\s*if \(NEXA_ADD_ACCOUNT\) return;/.test(signupSrc));

  console.log("\n4. Account sub-page + rules");

  const dashSrc = fs.readFileSync(path.join(ROOT, "dashboard.html"), "utf8");
  ok("Settings > Account has the switcher list", /id="accountSwitcherList"/.test(dashSrc));
  ok("and an Add account row", /id="accountAddBtn"[\s\S]{0,200}?onclick="openAddAccount\(\)"/.test(dashSrc));
  ok("the sub-page is reachable from the root settings list", /openSettingsSubPage\('account'\)/.test(dashSrc));
  ok("renderAccountSwitcher is called when the sub-page opens",
    /if \(name === 'account'\)[\s\S]{0,220}?renderAccountSwitcher\(\);/.test(appSrc));
  ok("sign-in records the account", /rememberAccount\(user\)/.test(appSrc));

  const rules = fs.readFileSync(path.join(ROOT, "firestore.rules"), "utf8");
  ok("rules define the per-user view marker", /match \/views\/\{uid\}/.test(rules));
  ok("only the viewer may create their own marker",
    /match \/views\/\{uid\}[\s\S]{0,220}?allow create: if isRealUser\(\) && request\.auth\.uid == uid/.test(rules));
  ok("a marker is never updated", /match \/views\/\{uid\}[\s\S]{0,260}?allow update: if false/.test(rules));
  ok("the video author may delete markers when deleting the video",
    /match \/views\/\{uid\}[\s\S]{0,400}?documents\/videos\/\$\(videoId\)\)\.data\.uid == request\.auth\.uid/.test(rules));
  ok("video deletion purges the view markers", /purgeSub\(ref, 'views'\)/.test(videosSrc));

  console.log("\n" + (fail ? "\u2717 " + fail + " FAILED" : "\u2713 all passed") + " — " + pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
})();
