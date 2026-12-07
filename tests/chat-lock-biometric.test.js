/* Chat lock: PIN *or* fingerprint.
   The reported gap was that a chat locked on a PIN-only App Lock could only be
   opened with the PIN — the fingerprint button never appeared, because it was
   gated on a credential already being registered during the original App Lock
   setup. These tests drive the real requestChatUnlock() with a stubbed WebAuthn
   surface and a DOM stub that only resolves ids the markup actually emitted. */
const fs = require("fs");
const vm = require("vm");
const path = require("path");

const SRC = fs.readFileSync(path.join(__dirname, "..", "app-main.js"), "utf8");

function grab(name) {
  let start = SRC.indexOf("function " + name + "(");
  if (SRC.slice(Math.max(0, start - 6), start) === "async ") start -= 6;
  if (start < 0) throw new Error("missing " + name);
  let i = SRC.indexOf("{", start), depth = 0;
  for (let j = i; j < SRC.length; j++) {
    if (SRC[j] === "{") depth++;
    else if (SRC[j] === "}") { depth--; if (depth === 0) return SRC.slice(start, j + 1); }
  }
  throw new Error("unbalanced " + name);
}

let pass = 0, fail = 0;
const ok = (n, c, e) => {
  if (c) { pass++; console.log("  \u2713 " + n); }
  else { fail++; console.log("  \u2717 " + n + (e ? " \u2014 " + e : "")); }
};

/* A regression here can leave requestChatUnlock() pending forever (the unlock
   comparison never matches, so finish() is never called). An awaiting test then
   just stops — and a process that runs out of work exits 0, which a CI runner
   would read as PASS. These two guards make a stall an explicit failure. */
const SUITE_TIMEOUT_MS = 8000;
const watchdog = setTimeout(() => {
  console.log("\n\u2717 FAILED \u2014 suite stalled (a promise never resolved) \u2014 "
    + pass + " passed, " + (fail + 1) + " failed");
  process.exit(1);
}, SUITE_TIMEOUT_MS);

function within(promise, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error("timed out: " + label)), 1500)),
  ]);
}

/* DOM stub. `present` mirrors the real DOM: getElementById only resolves an id
   that some innerHTML assignment actually emitted. Without that, a "the button
   is absent" assertion would still hand back a live element. */
function makeDom() {
  const present = new Set(["appLockSetupModal", "appLockSetupBody", "appLockSetupTitle", "appLockBioRow", "appLockBioSub"]);
  const els = {};
  function makeEl(id) {
    const listeners = {};
    const node = {
      id, _html: "", textContent: "", value: "", disabled: false, style: {},
      classList: {
        _s: new Set(),
        add(c) { this._s.add(c); },
        remove(c) { this._s.delete(c); },
        contains(c) { return this._s.has(c); },
      },
      addEventListener(t, fn) { (listeners[t] = listeners[t] || []).push(fn); },
      fire(t, ev) {
        const e = Object.assign({ preventDefault() {}, stopPropagation() {} }, ev || {});
        (listeners[t] || []).forEach((fn) => fn(e));
      },
      focus() {},
      click() { node.fire("click"); },
    };
    Object.defineProperty(node, "innerHTML", {
      get() { return node._html; },
      set(v) {
        node._html = v;
        const re = /id="([^"]+)"/g;
        let m;
        while ((m = re.exec(v))) present.add(m[1]);
      },
    });
    return node;
  }
  return {
    present,
    get(id) { return els[id] || (els[id] = makeEl(id)); },
    resolve(id) { return present.has(id) ? this.get(id) : null; },
    reset(ids) { ids.forEach((i) => present.delete(i)); els["appLockSetupBody"]._html = ""; },
  };
}

function makeEnv({ pin = "1234", bio = false, supported = true, verifyOk = true } = {}) {
  const store = {};
  if (bio) {
    store["nexa_app_lock_bio"] = "1";
    store["nexa_app_lock_cred"] = "AQID";
  }

  const dom = makeDom();
  const ctx = {
    console,
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; },
    },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    document: { getElementById: (id) => dom.resolve(id) },
    window: {},
    setTimeout: (fn) => { ctx._timers.push(fn); return ctx._timers.length; },
    clearTimeout: () => {},
    _timers: [],
    crypto: { getRandomValues: (a) => a },
    atob: (s) => Buffer.from(s, "base64").toString("binary"),
    btoa: (s) => Buffer.from(s, "binary").toString("base64"),
    escapeHtml: (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])),
    showNotifToast: (m) => ctx._toasts.push(m),
    _toasts: [],
    _ui: 0,
    updateAppLockToggleUI: () => { ctx._ui++; },
    registerCount: 0,
    verifyOk,
    supported,
  };

  ctx.PublicKeyCredential = {
    isUserVerifyingPlatformAuthenticatorAvailable: async () => ctx.supported,
  };
  // biometricSupported() reads window.PublicKeyCredential, not the bare global.
  ctx.window.PublicKeyCredential = ctx.PublicKeyCredential;
  ctx.navigator = {
    credentials: {
      create: async () => { ctx.registerCount++; return { rawId: new Uint8Array([1, 2, 3]) }; },
      get: async () => (ctx.verifyOk ? { id: "cred" } : null),
    },
  };

  vm.createContext(ctx);
  vm.runInContext([
    "const APP_LOCK_KEY='nexa_app_lock_hash';",
    "const APP_LOCK_BIO_KEY='nexa_app_lock_bio';",
    "const APP_LOCK_CRED_KEY='nexa_app_lock_cred';",
    grab("hashAppLockPin"),
    grab("_b64urlEncode"),
    grab("_b64urlDecode"),
    grab("_nativeBioBridge"),
    grab("biometricSupported"),
    grab("biometricEnabled"),
    grab("registerBiometric"),
    grab("verifyBiometric"),
    grab("requestChatUnlock"),
  ].join("\n"), ctx);

  // The stored hash must come from the REAL hashAppLockPin, otherwise the
  // unlock comparison can never match and the promise hangs.
  if (pin) store["nexa_app_lock_hash"] = ctx.hashAppLockPin(pin);

  ctx.dom = dom;
  ctx.store = store;
  return ctx;
}

const tick = () => new Promise((r) => setImmediate(r));
const MODAL_IDS = ["alsChatBio", "alsChatPin", "alsChatUnlock", "alsChatCancel", "alsChatError"];

(async () => {
  console.log("1) a PIN-only lock still offers the fingerprint");
  {
    const env = makeEnv({ bio: false });
    ok("the lock starts as PIN-only", env.biometricEnabled() === false);

    const p = env.requestChatUnlock("k");
    await tick();
    const html = env.dom.get("appLockSetupBody").innerHTML;
    ok("the fingerprint button is rendered", /alsChatBio/.test(html), html.slice(0, 70));
    ok("it says it will enrol once", /register it once/.test(html));
    ok("the PIN field is still there as the fallback", /alsChatPin/.test(html));

    env.dom.get("alsChatBio").fire("click");
    await tick();
    ok("tapping it unlocks the chat", (await within(p, "bio unlock")) === true);
    ok("a credential was registered on the spot", env.registerCount === 1, String(env.registerCount));
    ok("fingerprint is now enabled for the app", env.biometricEnabled() === true);
    ok("the settings UI was refreshed", env._ui >= 1);
  }

  console.log("\n2) a rejected fingerprint falls back to the PIN");
  {
    const env = makeEnv({ bio: true, verifyOk: false });
    const p = env.requestChatUnlock("k");
    await tick();
    // An existing credential auto-prompts, so run the deferred click.
    env._timers.splice(0).forEach((f) => f());
    await tick();
    ok("it asks for the PIN instead", /PIN/i.test(env.dom.get("alsChatError").textContent),
      env.dom.get("alsChatError").textContent);
    env.dom.get("alsChatPin").value = "1234";
    env.dom.get("alsChatUnlock").fire("click");
    ok("the PIN still unlocks the chat", (await within(p, "pin unlock")) === true);
  }

  console.log("\n3) no biometric hardware means PIN only, with no dead button");
  {
    const env = makeEnv({ supported: false });
    const p = env.requestChatUnlock("k");
    await tick();
    const html = env.dom.get("appLockSetupBody").innerHTML;
    ok("no fingerprint button is rendered", !/alsChatBio/.test(html));
    ok("the copy tells the user to enter the PIN", /Enter your PIN/.test(html));
    ok("no stray element is reachable for the absent button", env.dom.resolve("alsChatBio") === null);
    env.dom.get("alsChatPin").value = "1234";
    env.dom.get("alsChatUnlock").fire("click");
    ok("the PIN unlocks", (await within(p, "pin unlock")) === true);
  }

  console.log("\n4) a wrong PIN is still rejected");
  {
    const env = makeEnv({ supported: false });
    const p = env.requestChatUnlock("k");
    await tick();
    env.dom.get("alsChatPin").value = "9999";
    env.dom.get("alsChatUnlock").fire("click");
    ok("a wrong PIN shows an error", /Wrong PIN/.test(env.dom.get("alsChatError").textContent));
    env.dom.get("alsChatPin").value = "1234";
    env.dom.get("alsChatUnlock").fire("click");
    ok("the right PIN then unlocks", (await within(p, "pin unlock")) === true);
  }

  console.log("\n5) an enrolled fingerprint auto-prompts; a new one does not");
  {
    const enrolled = makeEnv({ bio: true });
    const p1 = enrolled.requestChatUnlock("k");
    await tick();
    enrolled._timers.splice(0).forEach((f) => f());
    await tick();
    ok("an enrolled fingerprint opens automatically", (await within(p1, "auto bio")) === true);
    ok("it did not re-register", enrolled.registerCount === 0, String(enrolled.registerCount));

    const fresh = makeEnv({ bio: false });
    fresh.requestChatUnlock("k");
    await tick();
    // Only the PIN focus timer should be queued, never a biometric prompt.
    const before = fresh.registerCount;
    fresh._timers.splice(0).forEach((f) => f());
    await tick();
    ok("a first-time enrolment is never auto-triggered", fresh.registerCount === before,
      String(fresh.registerCount));
  }

  console.log("\n6) cancelling leaves the chat locked");
  {
    const env = makeEnv({ supported: false });
    const p = env.requestChatUnlock("k");
    await tick();
    env.dom.get("alsChatCancel").fire("click");
    ok("cancel resolves to locked", (await within(p, "cancel")) === false);
    ok("the modal was dismissed", !env.dom.get("appLockSetupModal").classList.contains("active"));
  }

  console.log("\n7) the fingerprint can be added after setup");
  {
    // The settings path that was missing: once App Lock exists, the setup
    // modal must route to the biometric screen instead of asking for a new PIN.
    ok("setup routes to the biometric screen when a lock exists",
      /if \(localStorage\.getItem\(APP_LOCK_KEY\)\) \{\s*openAppLockBioSetupModal\(\);/.test(SRC));
    // The row is gated on device CAPABILITY, not on an existing lock: a user
    // who has never set App Lock must still be able to discover and enable
    // fingerprint unlock (the original bug was that it only appeared after the
    // lock already existed).
    ok("the fingerprint row is gated on device capability",
      /appLockBioRow[\s\S]{0,900}biometricSupported\(\)\.then/.test(SRC));
    ok("it is NOT gated on an existing lock any more",
      !/appLockBioRow[\s\S]{0,200}style\.display = enabled/.test(SRC));
    ok("enabling it without a lock starts PIN setup",
      /async function openAppLockBioSetupModal\(\)[\s\S]{0,900}!localStorage\.getItem\(APP_LOCK_KEY\)[\s\S]{0,200}startPinSetup\(true\)/.test(SRC));
    ok("removing the fingerprint requires the PIN",
      /async function toggleLockBiometric\(\)[\s\S]{0,700}hashAppLockPin\(pin\) !== localStorage\.getItem\(APP_LOCK_KEY\)/.test(SRC));
    const html = fs.readFileSync(path.join(__dirname, "..", "dashboard.html"), "utf8");
    ok("the settings pane has the fingerprint row", /id="appLockBioRow"/.test(html));
    ok("the row opens the biometric screen", /id="appLockBioRow"[\s\S]{0,120}openAppLockBioSetupModal/.test(html));
  }

  clearTimeout(watchdog);
  console.log("\n" + (fail === 0 ? "\u2713 PASSED" : "\u2717 FAILED") + " \u2014 " + pass + " passed, " + fail + " failed");
  process.exit(fail === 0 ? 0 : 1);
})();
