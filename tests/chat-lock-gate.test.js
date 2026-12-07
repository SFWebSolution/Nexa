/* Locked-chat gate: coverage of every path in, and the re-entry contract.
   Two real bugs this guards:
     1. selectGroupChat() had no internal gate, so notification taps, invite
        links and the post-join flow opened a LOCKED group with no prompt.
     2. ensureChatUnlocked() returned true with no PIN on the device WITHOUT
        recording the session unlock; callers re-enter on true and re-check the
        same flag, so opening such a chat recursed forever and the UI hung. */
const fs = require("fs");
const vm = require("vm");
const path = require("path");

const src = fs.readFileSync(path.join(__dirname, "..", "app-main.js"), "utf8");

let pass = 0, fail = 0;
const ok = (n, c, e) => { c ? (pass++, console.log("  \u2713 " + n)) : (fail++, console.log("  \u2717 " + n + (e ? " \u2014 " + e : ""))); };

function grab(name) {
  let i = src.indexOf("function " + name);
  if (i < 0) throw new Error("missing " + name);
  if (src.slice(Math.max(0, i - 6), i) === "async ") i -= 6;
  let d = 0;
  for (let k = src.indexOf("{", i); k < src.length; k++) {
    if (src[k] === "{") d++;
    else if (src[k] === "}") { d--; if (!d) return src.slice(i, k + 1); }
  }
  throw new Error("unbalanced " + name);
}

function body(name) {
  const fn = grab(name);
  return fn.slice(fn.indexOf("{") + 1, fn.lastIndexOf("}"));
}

(async () => {
  console.log("\n1) the gate records the unlock in every allow path");
  {
    const mk = (hasPin, unlockOk) => {
      const ctx = { console, appLockAvailable: () => hasPin, isLockedChat: () => true,
        requestChatUnlock: async () => unlockOk };
      ctx.window = ctx;
      vm.createContext(ctx);
      vm.runInContext("var unlockedThisSession = {};\n" + grab("ensureChatUnlocked"), ctx);
      return ctx;
    };

    // The regression: no PIN -> allow, and the flag MUST be set or callers loop.
    const noPin = mk(false, true);
    const r1 = await noPin.ensureChatUnlocked("k");
    ok("no PIN allows the chat", r1 === true);
    ok("no PIN records the unlock (prevents the re-entry loop)",
       noPin.unlockedThisSession["k"] === true, JSON.stringify(noPin.unlockedThisSession));

    const pinOk = mk(true, true);
    ok("correct unlock allows", (await pinOk.ensureChatUnlocked("k")) === true);
    ok("correct unlock records it", pinOk.unlockedThisSession["k"] === true);

    const pinNo = mk(true, false);
    ok("cancelled prompt blocks", (await pinNo.ensureChatUnlocked("k")) === false);
    ok("cancelled prompt records nothing", pinNo.unlockedThisSession["k"] === undefined);
  }

  console.log("\n2) opening such a chat terminates (the hang bug)");
  {
    const ctx = { console, appLockAvailable: () => false, isLockedChat: () => true,
      requestChatUnlock: async () => true };
    ctx.window = ctx;
    vm.createContext(ctx);
    vm.runInContext("var unlockedThisSession = {};\n" + grab("ensureChatUnlocked"), ctx);

    let depth = 0, opened = 0;
    const openChat = () => {
      if (++depth > 60) return;
      const locked = ctx.isLockedChat("k") && !ctx.unlockedThisSession["k"];
      if (locked) { ctx.ensureChatUnlocked("k").then(okv => { if (okv) openChat(); }); return; }
      opened++;
    };
    openChat();
    await new Promise(r => setTimeout(r, 100));
    ok("the chat opens instead of recursing", opened === 1 && depth <= 3, "depth=" + depth + " opened=" + opened);
  }

  console.log("\n3) selectGroupChat gates INSIDE itself (every path in)");
  {
    const b = body("selectGroupChat");
    ok("checks the group lock key", /groupChatKey\(group\.id\)/.test(b));
    ok("calls the shared gate", /ensureChatUnlocked\(lockKey\)/.test(b));
    ok("re-enters only after a successful unlock", /if \(ok\) selectGroupChat\(group\)/.test(b));
    // The gate must run BEFORE any chat state is mutated, and must bail out.
    const gateAt = b.indexOf("ensureChatUnlocked");
    const stateAt = b.indexOf("markCommunitySeen");
    const bailAt = b.indexOf("return;", gateAt);
    ok("gate runs before state is touched", gateAt > -1 && stateAt > -1 && gateAt < stateAt,
       "gate@" + gateAt + " state@" + stateAt);
    ok("bails out before mutating state", bailAt > -1 && bailAt < stateAt,
       "bail@" + bailAt + " state@" + stateAt);
  }

  console.log("\n4) selectChat gates INSIDE itself (every path in)");
  {
    const b = body("selectChat");
    ok("checks the contact lock key", /contactChatKey\(user\.uid\)/.test(b));
    ok("calls the shared gate", /ensureChatUnlocked\(lockKey\)/.test(b));
    const gateAt = b.indexOf("ensureChatUnlocked");
    const bailAt = b.indexOf("return;", gateAt);
    ok("bails out before continuing", gateAt > -1 && bailAt > -1 && bailAt < b.indexOf("closeAttachMenu"),
       "gate@" + gateAt + " bail@" + bailAt);
  }

  console.log("\n5) no caller relies on an outer-only gate for groups");
  {
    // The row handler must not duplicate the gate; one gate inside the open
    // function is what covers notification/invite/post-join paths too.
    const b = body("handleSelectGroupItem");
    ok("row handler no longer gates on its own", !/ensureChatUnlocked/.test(b));
    ok("row handler delegates to selectGroupChat", /selectGroupChat\(grp\)/.test(b));
  }

  console.log("\n6) REMOVING a lock requires the PIN or biometrics");
  {
    // The bug: removal just deleted the flag, so anyone holding the unlocked
    // phone could long-press -> "Unlock Chat" and the lock was gone for free.
    const mk = (locked, hasPin, unlockOk) => {
      const state = { locked: locked, calls: [] };
      const ctx = {
        console,
        appLockAvailable: () => hasPin,
        isLockedChat: () => state.locked,
        setLockedChat: (k, on) => { state.calls.push("set:" + on); state.locked = on; },
        requestChatUnlock: async () => { state.calls.push("prompt"); return unlockOk; },
        nexaConfirm: async () => { state.calls.push("confirm"); return false; },
        openAppLockSetupModal: () => state.calls.push("setup"),
        showNotifToast: (m) => state.calls.push("toast"),
        unlockedThisSession: {},
      };
      ctx.window = ctx;
      vm.createContext(ctx);
      vm.runInContext("var unlockedThisSession = {};\n" + grab("toggleLockChat"), ctx);
      return { ctx, state };
    };

    // Cancelled / failed verification keeps the lock.
    const a = mk(true, true, false);
    await a.ctx.toggleLockChat("k", "chat");
    ok("a failed unlock does NOT remove the lock", a.state.locked === true, JSON.stringify(a.state.calls));
    ok("it actually prompted first", a.state.calls.includes("prompt"), JSON.stringify(a.state.calls));
    ok("no removal was attempted", !a.state.calls.includes("set:false"), JSON.stringify(a.state.calls));

    // Successful verification removes it.
    const b = mk(true, true, true);
    await b.ctx.toggleLockChat("k", "chat");
    ok("a verified unlock removes the lock", b.state.locked === false, JSON.stringify(b.state.calls));
    ok("removal happens after the prompt",
       b.state.calls.indexOf("prompt") < b.state.calls.indexOf("set:false"), JSON.stringify(b.state.calls));

    // No PIN on the device: allow removal so the chat can never be trapped.
    const c = mk(true, false, false);
    await c.ctx.toggleLockChat("k", "chat");
    ok("no PIN -> removal allowed (avoids a trapped chat)", c.state.locked === false, JSON.stringify(c.state.calls));

    // Locking still requires a PIN to exist.
    const d2 = mk(false, false, false);
    await d2.ctx.toggleLockChat("k", "chat");
    ok("cannot lock without a PIN", d2.state.locked === false, JSON.stringify(d2.state.calls));
    ok("routes to App Lock setup instead", d2.state.calls.includes("confirm"), JSON.stringify(d2.state.calls));
  }

  console.log("\n7) locking still requires a PIN to exist");
  {
    const b = body("toggleLockChat");
    ok("refuses to lock with no App Lock", /if \(!appLockAvailable\(\)\)/.test(b));
    ok("offers to set one up", /openAppLockSetupModal\(\)/.test(b));
  }

  console.log("\n" + (fail === 0 ? `\u2713 PASSED \u2014 ${pass} passed, 0 failed` : `\u2717 FAILED \u2014 ${pass} passed, ${fail} failed`));
  process.exit(fail === 0 ? 0 : 1);
})();
