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

  console.log("\n2. Account switching is REMOVED (device-saved accounts)");

  /* The device account switcher was removed on request. These assertions are
     the inverse of the old ones: they fail if any of it comes back. The
     interesting cases are the subtle leftovers — a settings row that still
     renders, an ?addAccount=1 sign-in mode nothing generates any more, or a
     localStorage key still being written on sign-in. */
  const appSrc2 = fs.readFileSync(path.join(ROOT, "app-main.js"), "utf8");
  const dashSrc2 = fs.readFileSync(path.join(ROOT, "dashboard.html"), "utf8");
  const cssSrc2 = fs.readFileSync(path.join(ROOT, "dashboard.css"), "utf8");
  const loginSrc2 = fs.readFileSync(path.join(ROOT, "login.html"), "utf8");
  const signupSrc2 = fs.readFileSync(path.join(ROOT, "signup.html"), "utf8");

  const gone = (label, re, src) => ok(label, !re.test(src));

  /* The key name legitimately survives in the one-time cleanup write, so this
     checks for a STORE (a const, a read, a write) rather than the bare string. */
  gone("no saved-account store in app-main.js",
    /NEXA_ACCOUNTS_KEY|localStorage\.setItem\("nexa_saved_accounts"|localStorage\.getItem\("nexa_saved_accounts"/, appSrc2);
  gone("no account-list helpers", /function (getSavedAccounts|rememberAccount|forgetAccount|updateSavedAccountProfile)\b/, appSrc2);
  gone("no switcher renderer", /function renderAccountSwitcher\b/, appSrc2);
  gone("no switch / add-account entry points",
    /function (switchToAccount|removeSavedAccount|openAddAccount|startAccountSwitch|cancelAccountSwitch)\b/, appSrc2);
  gone("nothing writes the account list on sign-in", /rememberAccount\s*\(/, appSrc2);
  gone("no pending-switch session key", /nexa_pending_switch\s*[,)]/, appSrc2);
  /* Devices that used the switcher still hold a list of other people's
     uids/emails in localStorage. Nothing reads it now, but it must be swept:
     a stale directory of accounts on the device is the thing being removed. */
  ok("the stale account list is purged when signed out",
    /localStorage\.removeItem\("nexa_saved_accounts"\)/.test(appSrc2));
  ok("and the stale pending-switch key too",
    /sessionStorage\.removeItem\("nexa_pending_switch"\)/.test(appSrc2));

  gone("Settings > Account has no switcher list", /id="accountSwitcherList"/, dashSrc2);
  gone("Settings > Account has no Add-account row", /id="accountAddBtn"/, dashSrc2);
  gone("Settings > Account has no device-accounts group", /Accounts on this device/, dashSrc2);
  gone("no switcher CSS left behind", /\.acct-(row|avatar|active-badge|remove-btn)/, cssSrc2);

  gone("login.html has no add-account banner", /addAccountBanner/, loginSrc2);
  gone("login.html has no add-account mode flag", /NEXA_ADD_ACCOUNT/, loginSrc2);
  gone("signup.html has no add-account banner", /addAccountBanner/, signupSrc2);
  gone("signup.html has no add-account mode flag", /NEXA_ADD_ACCOUNT/, signupSrc2);

  console.log("\n3. What must SURVIVE the removal");

  /* The Account sub-page itself stays — only the switcher went. Deleting the
     whole page would take the email row and Sign Out with it. */
  ok("the Account sub-page still exists", /id="subpageAccount"/.test(dashSrc2));
  ok("it still shows the signed-in email", /id="accountEmail"/.test(dashSrc2));
  ok("it still offers Sign Out", /handleLogout\(\)/.test(dashSrc2));
  ok("it is still reachable from the root settings list", /openSettingsSubPage\('account'\)/.test(dashSrc2));
  ok("the email row is still painted when the sub-page opens",
    /if \(name === 'account'\)[\s\S]{0,200}?accountEmail/.test(appSrc2));

  // Auto-login must still bounce a signed-in visitor off the auth pages; the
  // add-account guard used to sit in front of it and could mask a regression.
  ok("login.html still auto-logs a signed-in visitor in",
    /onAuthStateChanged\(auth, async \(user\) => \{\s*if \(user && !isAutoLoggingIn\)/.test(loginSrc2));
  ok("signup.html still bounces a signed-in visitor",
    /onAuthStateChanged\(auth, \(user\) => \{\s*if \(user && !isCreatingAccount\)/.test(signupSrc2));

  // Sign-out must still scrub device caches, now that nothing else does.
  ok("sign-out still clears cached device data",
    /async function handleLogout[\s\S]{0,400}?nexaCacheClearAll\(\)/.test(appSrc2));

  console.log("\n4. Views + rules");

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
