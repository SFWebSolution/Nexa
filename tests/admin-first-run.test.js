/* Admin first-run account creation.
   Runs the REAL functions from admin.html against a stubbed DOM + fetch, so the
   branching (setup form vs login form, one-shot refusal, validation) is
   actually exercised rather than pattern-matched. */
const fs = require("fs");
const vm = require("vm");
const path = require("path");

const html = fs.readFileSync(path.join(__dirname, "..", "admin.html"), "utf8");
const script = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/.exec(html)[1];

let pass = 0, fail = 0;
const ok = (n, c, x) => { c ? (pass++, console.log("  \u2713 " + n)) : (fail++, console.log("  \u2717 " + n + (x ? " -> " + x : ""))); };

function grab(name) {
  let i = script.indexOf("function " + name);
  if (i < 0) throw new Error("missing " + name);
  if (script.slice(Math.max(0, i - 6), i) === "async ") i -= 6;
  let d = 0;
  for (let k = script.indexOf("{", i); k < script.length; k++) {
    if (script[k] === "{") d++;
    else if (script[k] === "}") { d--; if (d === 0) return script.slice(i, k + 1); }
  }
  throw new Error("unbalanced " + name);
}

function makeEnv(opts) {
  opts = opts || {};
  const els = {};
  const el = (id) => {
    if (!els[id]) els[id] = { id, value: "", textContent: "", disabled: false, style: {}, classList: { _s: new Set(), add(c){this._s.add(c);}, remove(c){this._s.delete(c);}, contains(c){return this._s.has(c);} } };
    return els[id];
  };
  const calls = [];
  const ctx = {
    console,
    els, calls,
    document: { getElementById: el },
    sessionStorage: { _m: new Map(), getItem(k){return this._m.has(k)?this._m.get(k):null;}, setItem(k,v){this._m.set(k,String(v));}, removeItem(k){this._m.delete(k);} },
    localStorage: { _m: new Map(), getItem(k){return this._m.has(k)?this._m.get(k):null;}, setItem(k,v){this._m.set(k,String(v));}, removeItem(k){this._m.delete(k);} },
    ADMIN_EMAIL: "neuro_stack@outlook.com",
    ADMIN_API_BASE: "https://backend.test",
    ADMIN_SECRET: "",
    adminManualLogin: false,
    currentUser: null,
    isDashboardInitialized: false,
    initDashboard: () => calls.push("initDashboard"),
    log: (m, k) => calls.push("log:" + k),
    console_warn: () => {},
    alert: (m) => calls.push("alert:" + m),
    fetch: async (url, o) => {
      calls.push("fetch:" + url.replace("https://backend.test", ""));
      return opts.fetch ? opts.fetch(url, o, calls) : { ok: true, status: 200, json: async () => ({}) };
    },
    auth: {
      signInWithEmailAndPassword: async (e, p) => { calls.push("signIn:" + e); return { user: { email: e } }; },
      sendPasswordResetEmail: async (e) => { calls.push("reset:" + e); return true; },
      currentUser: { email: "neuro_stack@outlook.com" },
      signOut: async () => { calls.push("signOut"); },
    },
    console: { warn: () => {}, error: () => {}, log: () => {} },
  };
  // Materialise every element the flows touch, so tests can set values before
  // the code under test calls getElementById.
  ["setupPanel", "loginForm", "setupEmail", "setupPassword", "setupPassword2",
   "setupSecret", "setupBtn", "setupError", "dashboard", "loginContainer",
   "emailInput", "passwordInput", "loginBtn", "loginError"].forEach(el);
  // The real markup ships #dashboard already hidden; mirror that so a test can
  // tell "never revealed" from "revealed".
  el("dashboard").classList.add("hidden");
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(
    grab("showSetupPanel") + "\n" +
    grab("showLoginForm") + "\n" +
    grab("checkAdminAccountSetup") + "\n" +
    grab("handleCreateAdminAccount") + "\n" + grab("handleForgotPassword"),
    ctx
  );
  return ctx;
}

(async () => {
  console.log("\n1) a fresh install opens the CREATE form, not the login form");
  {
    const ctx = makeEnv({ fetch: async () => ({ ok: true, status: 200, json: async () => ({ success: true, exists: false }) }) });
    await ctx.checkAdminAccountSetup();
    ok("setup panel visible", ctx.els.setupPanel.style.display === "", String(ctx.els.setupPanel.style.display));
    ok("login form hidden", ctx.els.loginForm.style.display === "none", String(ctx.els.loginForm.style.display));
    ok("email is pinned to the admin address", ctx.els.setupEmail.value === "neuro_stack@outlook.com", ctx.els.setupEmail.value);
  }

  console.log("\n2) a configured install opens the LOGIN form and never the setup form");
  {
    const ctx = makeEnv({ fetch: async () => ({ ok: true, status: 200, json: async () => ({ success: true, exists: true }) }) });
    await ctx.checkAdminAccountSetup();
    ok("setup panel hidden", ctx.els.setupPanel.style.display === "none", String(ctx.els.setupPanel.style.display));
    ok("login form visible", ctx.els.loginForm.style.display === "", String(ctx.els.loginForm.style.display));
  }

  console.log("\n3) a backend outage falls back to LOGIN, not setup");
  {
    // Never offer to create an account just because the network hiccuped.
    const ctx = makeEnv({ fetch: async () => { throw new Error("offline"); } });
    await ctx.checkAdminAccountSetup();
    ok("setup panel hidden on error", ctx.els.setupPanel.style.display === "none", String(ctx.els.setupPanel.style.display));
    ok("login form shown on error", ctx.els.loginForm.style.display === "", String(ctx.els.loginForm.style.display));
  }

  console.log("\n4) a 500 from the status endpoint also falls back to LOGIN");
  {
    const ctx = makeEnv({ fetch: async () => ({ ok: false, status: 500, json: async () => ({ success: false }) }) });
    await ctx.checkAdminAccountSetup();
    ok("does not offer creation on a server error", ctx.els.setupPanel.style.display === "none", String(ctx.els.setupPanel.style.display));
  }

  console.log("\n5) client-side validation blocks bad input before any request");
  {
    const ctx = makeEnv({ fetch: async () => { throw new Error("must not be called"); } });
    ctx.els.setupPassword.value = "short";
    ctx.els.setupPassword2.value = "short";
    ctx.els.setupSecret.value = "s3cret";
    await ctx.handleCreateAdminAccount({ preventDefault() {} });
    ok("short password rejected", /at least 8/i.test(ctx.els.setupError.textContent), ctx.els.setupError.textContent);
    ok("no request was made", !ctx.calls.some(c => c.startsWith("fetch")), JSON.stringify(ctx.calls));

    ctx.els.setupPassword.value = "longenough123";
    ctx.els.setupPassword2.value = "different123";
    await ctx.handleCreateAdminAccount({ preventDefault() {} });
    ok("mismatched passwords rejected", /do not match/i.test(ctx.els.setupError.textContent), ctx.els.setupError.textContent);
    ok("still no request", !ctx.calls.some(c => c.startsWith("fetch")), JSON.stringify(ctx.calls));

    ctx.els.setupPassword2.value = "longenough123";
    ctx.els.setupSecret.value = "   ";
    await ctx.handleCreateAdminAccount({ preventDefault() {} });
    ok("blank secret rejected", /admin secret/i.test(ctx.els.setupError.textContent), ctx.els.setupError.textContent);
  }

  console.log("\n6) a successful create signs the admin straight in");
  {
    const ctx = makeEnv({
      fetch: async (url) => {
        if (url.endsWith("/api/admin/create-account")) return { ok: true, status: 200, json: async () => ({ success: true, uid: "u1" }) };
        return { ok: true, status: 200, json: async () => ({}) };
      },
    });
    ctx.els.setupPassword.value = "longenough123";
    ctx.els.setupPassword2.value = "longenough123";
    ctx.els.setupSecret.value = "the-secret";
    await ctx.handleCreateAdminAccount({ preventDefault() {} });
    ok("signed in as the admin", ctx.calls.some(c => c === "signIn:neuro_stack@outlook.com"), JSON.stringify(ctx.calls));
    ok("dashboard initialised", ctx.calls.includes("initDashboard"), JSON.stringify(ctx.calls));
    // The secret was needed for this one create call and must NOT be retained:
    // normal admin calls authorize on the ID token, and a secret sitting in
    // sessionStorage was the thing that went stale when a tab was restored.
    ok("secret NOT retained after the bootstrap", ctx.sessionStorage.getItem("nexa_admin_secret") === null, String(ctx.sessionStorage.getItem("nexa_admin_secret")));
    ok("dashboard revealed", ctx.els.dashboard.classList.contains("hidden") === false);
  }

  console.log("\n7) a refused create (already exists) does NOT sign anyone in");
  {
    const ctx = makeEnv({
      fetch: async () => ({ ok: false, status: 409, json: async () => ({ success: false, error: "Admin account already exists — sign in instead" }) }),
    });
    ctx.els.setupPassword.value = "longenough123";
    ctx.els.setupPassword2.value = "longenough123";
    ctx.els.setupSecret.value = "the-secret";
    await ctx.handleCreateAdminAccount({ preventDefault() {} });
    ok("error surfaced to the user", /already exists/i.test(ctx.els.setupError.textContent), ctx.els.setupError.textContent);
    ok("no sign-in attempted", !ctx.calls.some(c => c.startsWith("signIn")), JSON.stringify(ctx.calls));
    ok("button re-enabled", ctx.els.setupBtn.disabled === false);
    ok("no secret stored from a failed create", ctx.sessionStorage.getItem("nexa_admin_secret") === null);
  }

  console.log("\n8) password recovery for an account that already exists");
  {
    // The live project already HAS the admin user, so the one-shot bootstrap
    // refuses - recovery must be possible or the panel is unreachable forever.
    const ctx = makeEnv({});
    ctx.els.emailInput.value = "neuro_stack@outlook.com";
    await ctx.handleForgotPassword({ preventDefault() {} });
    ok("reset email sent to the admin address",
       ctx.calls.includes("reset:neuro_stack@outlook.com"), JSON.stringify(ctx.calls));

    const ctx2 = makeEnv({});
    ctx2.els.emailInput.value = "someone@else.com";
    await ctx2.handleForgotPassword({ preventDefault() {} });
    ok("a non-admin address is refused", !ctx2.calls.some(c => c.startsWith("reset")), JSON.stringify(ctx2.calls));
    ok("the user is told which address to use", /neuro_stack@outlook\.com/i.test(ctx2.els.loginError.textContent), ctx2.els.loginError.textContent);

    const ctx3 = makeEnv({});
    ctx3.auth.sendPasswordResetEmail = async () => { throw new Error("auth/too-many-requests"); };
    ctx3.els.emailInput.value = "neuro_stack@outlook.com";
    await ctx3.handleForgotPassword({ preventDefault() {} });
    ok("a failed send is surfaced, not swallowed", /too-many-requests/.test(ctx3.els.loginError.textContent), ctx3.els.loginError.textContent);
  }

  console.log("\n9) login is EMAIL + PASSWORD only (no shared secret)");
  {
    // handleLogin has to be in the sandbox for this section.
    const ctx = makeEnv({});
    vm.runInContext(grab("handleLogin"), ctx);

    ctx.els.emailInput.value = "neuro_stack@outlook.com";
    ctx.els.passwordInput.value = "the-password";
    await ctx.handleLogin({ preventDefault() {} });
    // signInWithEmailAndPassword is async in the real SDK; the stub resolves.
    await new Promise(r => setTimeout(r, 20));

    ok("signs in with the typed email", ctx.calls.some(c => c === "signIn:neuro_stack@outlook.com"), JSON.stringify(ctx.calls));
    ok("no secret field is required", !/secret/i.test(ctx.calls.filter(c => c.startsWith("alert")).join(" ")), JSON.stringify(ctx.calls));
    ok("no secret is written to sessionStorage", ctx.sessionStorage.getItem("nexa_admin_secret") === null);
    ok("dashboard revealed", ctx.els.dashboard.classList.contains("hidden") === false);
    ok("dashboard initialised", ctx.calls.includes("initDashboard"), JSON.stringify(ctx.calls));

    // A non-admin account with a perfectly good password must not get in.
    const other = makeEnv({});
    vm.runInContext(grab("handleLogin"), other);
    other.auth.signInWithEmailAndPassword = async (e) => { other.calls.push("signIn:" + e); other.auth.currentUser = { email: e }; return { user: { email: e } }; };
    other.els.emailInput.value = "someone@else.com";
    other.els.passwordInput.value = "the-password";
    await other.handleLogin({ preventDefault() {} });
    await new Promise(r => setTimeout(r, 20));
    ok("a non-admin account is rejected", other.calls.some(c => /not the admin/i.test(c)), JSON.stringify(other.calls));
    ok("a non-admin account is signed back out", other.calls.includes("signOut"), JSON.stringify(other.calls));
    ok("a non-admin account never sees the dashboard", other.els.dashboard.classList.contains("hidden") !== false);

    // Missing inputs are refused before any network call.
    const blank = makeEnv({});
    vm.runInContext(grab("handleLogin"), blank);
    await blank.handleLogin({ preventDefault() {} });
    ok("empty form is refused without a sign-in attempt", !blank.calls.some(c => c.startsWith("signIn")), JSON.stringify(blank.calls));
  }

  console.log("\n10) the markup is wired");
  {
    ok("setup panel exists", /id="setupPanel"/.test(html));
    ok("create handler bound", /onsubmit="handleCreateAdminAccount\(event\)"/.test(html));
    ok("status check runs on open", /^checkAdminAccountSetup\(\);/m.test(html));
    ok("login form has an id", /id="loginForm"/.test(html));
    ok("password fields are new-password", (html.match(/autocomplete="new-password"/g) || []).length === 2);
    // The login form is email + password ONLY. The secret still exists, but
    // solely on the one-shot create form.
    ok("login form has no admin-secret field", !/id="secretInput"/.test(html));
    ok("the create form still has its secret field", /id="setupSecret"/.test(html));
    ok("no secret is read back out of sessionStorage", !/sessionStorage\.getItem\(\s*["']nexa_admin_secret/.test(html));
  }

  console.log("\n" + (fail === 0 ? `\u2713 PASSED \u2014 ${pass} passed, 0 failed` : `\u2717 FAILED \u2014 ${pass} passed, ${fail} failed`));
  process.exit(fail === 0 ? 0 : 1);
})();
