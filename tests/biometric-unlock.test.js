/* Biometric unlock: capability probe, enrolment and verification.
   Runs the REAL functions from app-main.js in a vm context, with a fake
   localStorage and both transports (native bridge / WebAuthn) stubbed. */
const fs = require("fs");
const vm = require("vm");
const path = require("path");

const root = path.join(__dirname, "..");
const src = fs.readFileSync(path.join(root, "app-main.js"), "utf8");

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log("  \u2713 " + name); }
  else { fail++; console.log("  \u2717 " + name + (extra ? "  -> " + extra : "")); }
};

function grab(name) {
  let i = src.indexOf("function " + name);
  if (i < 0) throw new Error("missing function " + name);
  // Keep the `async` modifier: slicing from "function" alone turns an async
  // function into a plain one and `await` inside it becomes a SyntaxError.
  if (src.slice(Math.max(0, i - 6), i) === "async ") i -= 6;
  let d = 0;
  for (let k = src.indexOf("{", i); k < src.length; k++) {
    if (src[k] === "{") d++;
    else if (src[k] === "}") { d--; if (d === 0) return src.slice(i, k + 1); }
  }
  throw new Error("unbalanced " + name);
}

function makeStore() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    _map: m,
  };
}

function makeEnv(overrides) {
  const store = makeStore();
  const ctx = {
    console,
    localStorage: store,
    sessionStorage: makeStore(),
    // Timers are captured, not run: tests fire them explicitly so the
    // timeout branches can be exercised without waiting in real time.
    setTimeout: (fn, ms) => { ctx._timers.push({ fn: fn, ms: ms }); return ctx._timers.length; },
    clearTimeout: () => {},
    btoa: (s) => Buffer.from(s, "binary").toString("base64"),
    atob: (s) => Buffer.from(s, "base64").toString("binary"),
    crypto: {
      getRandomValues: (a) => { for (let i = 0; i < a.length; i++) a[i] = i % 256; return a; },
    },
    navigator: {},
    showNotifToast: () => {},
    lucide: null,
    document: { getElementById: () => null },
    ...overrides,
  };
  ctx._timers = [];
  ctx.fireTimers = () => { const t = ctx._timers.slice(); ctx._timers.length = 0; t.forEach(x => x.fn()); };
  // Bridge replies are queued with no delay; the safety guard uses 2500ms.
  // Firing only the replies mirrors a real bridge answering promptly, before
  // the guard would have fired.
  ctx.fireReplies = () => {
    const keep = [];
    ctx._timers.forEach(x => { if (x.ms === undefined) x.fn(); else keep.push(x); });
    ctx._timers = keep;
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(
    "const APP_LOCK_KEY = 'nexa_app_lock';\n" +
    "const APP_LOCK_BIO_KEY = 'nexa_app_lock_bio';\n" +
    "const APP_LOCK_CRED_KEY = 'nexa_app_lock_cred';\n" +
    "const APP_LOCK_SESSION_KEY = 'nexa_app_lock_session';\n" +
    grab("_b64urlEncode") + "\n" +
    grab("_b64urlDecode") + "\n" +
    grab("_nativeBioBridge") + "\n" +
    grab("biometricSupported") + "\n" +
    grab("biometricEnabled") + "\n" +
    grab("registerBiometric") + "\n" +
    grab("verifyBiometric"),
    ctx
  );
  return ctx;
}

(async () => {
  console.log("\n1) a browser with no WebAuthn has no biometrics");
  {
    const ctx = makeEnv({ navigator: {} });
    ok("supported is false", (await ctx.biometricSupported()) === false);
    ok("not enabled", ctx.biometricEnabled() === false);
    ok("verify refuses with no credential", (await ctx.verifyBiometric()) === false);
  }

  console.log("\n2) a browser WITH a platform authenticator works");
  {
    const ctx = makeEnv({
      navigator: { credentials: {} },
      PublicKeyCredential: { isUserVerifyingPlatformAuthenticatorAvailable: async () => true },
    });
    ok("supported is true", (await ctx.biometricSupported()) === true);
  }

  console.log("\n3) the native bridge answers capability (WebView has no WebAuthn)");
  {
    // Exactly the APK situation: no PublicKeyCredential at all, but the shell
    // exposes the bridge. Before the fix this reported false and hid the row.
    let asked = false;
    const env = {};
    const ctx = makeEnv({
      navigator: {},
      NexaAndroid: {
        // Use the vm's timer so the reply is ordered like a real bridge reply
        // (the test drives it with fireTimers rather than real time).
        canUseBiometrics() { asked = true; env.ctx.setTimeout(() => env.ctx.__nexaBioCapability(true)); },
        verifyBiometric() { env.ctx.setTimeout(() => env.ctx.__nexaBioResult(true)); },
      },
    });
    env.ctx = ctx;
    const p = ctx.biometricSupported();
    ctx.fireReplies();         // the bridge answers before the guard
    ok("supported is true via bridge", (await p) === true);
    ok("the bridge was actually asked", asked === true);
  }

  console.log("\n4) native enrolment verifies then marks the lock on");
  {
    const env = {};
    const ctx = makeEnv({
      navigator: {},
      NexaAndroid: {
        canUseBiometrics() { env.ctx.setTimeout(() => env.ctx.__nexaBioCapability(true)); },
        verifyBiometric() { env.ctx.setTimeout(() => env.ctx.__nexaBioResult(true)); },
      },
    });
    env.ctx = ctx;
    const pending = ctx.registerBiometric();
    ctx.fireReplies();
    const enrolled = await pending;
    ok("enrol succeeds", enrolled === true);
    ok("bio flag stored", ctx.localStorage.getItem("nexa_app_lock_bio") === "1");
    ok("credential marker stored", ctx.localStorage.getItem("nexa_app_lock_cred") === "native");
    ok("reports enabled", ctx.biometricEnabled() === true);
  }

  console.log("\n5) a cancelled native prompt fails safely");
  {
    const env = {};
    const ctx = makeEnv({
      navigator: {},
      NexaAndroid: {
        canUseBiometrics() { env.ctx.setTimeout(() => env.ctx.__nexaBioCapability(true)); },
        verifyBiometric() { env.ctx.setTimeout(() => env.ctx.__nexaBioResult(false)); },
      },
    });
    env.ctx = ctx;
    const pending = ctx.registerBiometric();
    ctx.fireReplies();
    ok("enrol fails when the sensor says no", (await pending) === false);
    ok("nothing is stored on failure", ctx.localStorage.getItem("nexa_app_lock_bio") === null);
    ok("still not enabled", ctx.biometricEnabled() === false);
  }

  console.log("\n6) a silent bridge falls back to false instead of hanging");
  {
    const ctx = makeEnv({
      navigator: {},
      NexaAndroid: { canUseBiometrics() { /* never answers */ } },
    });
    let settled = null;
    const p = ctx.biometricSupported().then((v) => { settled = v; return v; });
    ok("still pending before the timer", settled === null);
    ctx.fireTimers();               // the 2500ms guard fires
    ok("resolves false once the guard fires", (await p) === false);
    ok("the row is hidden, not stuck", settled === false);
  }

  console.log("\n6b) a silent native prompt falls back to false");
  {
    const ctx = makeEnv({
      navigator: {},
      NexaAndroid: {
        canUseBiometrics() {},
        verifyBiometric() { /* never answers */ },
      },
    });
    let settled = null;
    const p = ctx.verifyBiometric().then((v) => { settled = v; return v; });
    ok("still pending before the timer", settled === null);
    ctx.fireTimers();
    ok("resolves false once the guard fires", (await p) === false);
  }

  console.log("\n7) verify uses the stored browser credential");
  {
    let usedId = null;
    const ctx = makeEnv({
      navigator: {
        credentials: {
          get: async (o) => { usedId = o.publicKey.allowCredentials[0].id; return { id: "x" }; },
        },
      },
      PublicKeyCredential: { isUserVerifyingPlatformAuthenticatorAvailable: async () => true },
    });
    ctx.localStorage.setItem("nexa_app_lock_cred", ctx._b64urlEncode(new Uint8Array([1, 2, 3])));
    ok("verify succeeds", (await ctx.verifyBiometric()) === true);
    ok("sends the stored credential id", usedId && usedId.length === 3, String(usedId));
  }

  console.log("\n" + (fail === 0
    ? `\u2713 PASSED \u2014 ${pass} passed, 0 failed`
    : `\u2717 FAILED \u2014 ${pass} passed, ${fail} failed`));
  process.exit(fail === 0 ? 0 : 1);
})();
