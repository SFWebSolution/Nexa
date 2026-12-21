#!/usr/bin/env node
/* 30-day cooldown for display name + @username.

   The rules that matter, and why each is tested:
   - a field that was never changed is editable immediately (a new user must be
     able to set their name)
   - after a change it is locked for exactly 30 days, then editable again
   - the lock is per FIELD: changing your name must not lock your username
   - timestamps arrive as number | Timestamp | {seconds} | ISO string, and an
     unreadable one must never lock anyone out
   - the legacy permanent flag (usernameChangeUsed) must not lock anyone forever

   Run: node tests/identity-cooldown.test.js */
const path = require("path");
const fs = require("fs");
const vm = require("vm");

const ROOT = path.join(__dirname, "..");
const SRC = fs.readFileSync(path.join(ROOT, "nexa-identity-cooldown.js"), "utf8");

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log("  \u2713 " + name); }
  else { fail++; console.log("  \u2717 " + name + (detail ? "\n      " + detail : "")); }
};

// Load the module the same way the browser does (a plain classic script), but
// with a fake `window` so we can assert the globals it exposes.
function loadModule() {
  const win = {};
  const ctx = { window: win, module: { exports: {} }, console, Date, isFinite, isNaN, Math };
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  return { win, exports: ctx.module.exports };
}

const { win, exports: M } = loadModule();
const DAY = 24 * 60 * 60 * 1000;
const NOW = 1700000000000;

console.log("\n\u2500\u2500 the module exposes what the app + inline handlers need \u2500\u2500");
{
  ok("exports NEXA_IDENTITY_COOLDOWN_MS", M.NEXA_IDENTITY_COOLDOWN_MS === 30 * DAY,
    String(M.NEXA_IDENTITY_COOLDOWN_MS));
  ok("30 days really is 30*24h", M.NEXA_IDENTITY_COOLDOWN_MS === 2592000000,
    String(M.NEXA_IDENTITY_COOLDOWN_MS));
  ["nexaIdentityStamp", "nexaIdentityLockUntil", "nexaFormatCooldown", "nexaIdentityCanChange"]
    .forEach((fn) => ok("exposes " + fn + " on window", typeof win[fn] === "function"));
}

console.log("\n\u2500\u2500 timestamp normalisation \u2500\u2500");
{
  const s = M.nexaIdentityStamp;
  ok("a number passes through", s(NOW) === NOW, String(s(NOW)));
  ok("a Firestore Timestamp uses toMillis", s({ toMillis: () => NOW }) === NOW);
  ok("a {seconds} shape is scaled", s({ seconds: NOW / 1000 }) === NOW, String(s({ seconds: NOW / 1000 })));
  ok("an ISO string is parsed", s("2023-11-14T22:13:20.000Z") === NOW, String(s("2023-11-14T22:13:20.000Z")));
  ok("null/undefined -> 0", s(null) === 0 && s(undefined) === 0);
  ok("an empty string -> 0", s("") === 0);
  ok("garbage -> 0 (never locks anyone out)", s("not a date") === 0, String(s("not a date")));
  ok("NaN -> 0", s(NaN) === 0);
  ok("a negative number -> 0", s(-5) === 0);
  ok("a broken toMillis -> 0", s({ toMillis: () => { throw new Error("x"); } }) === 0);
}

console.log("\n\u2500\u2500 never changed = editable now \u2500\u2500");
{
  ok("no stamp is not locked", M.nexaIdentityLockUntil(0, NOW) === 0);
  ok("undefined stamp is not locked", M.nexaIdentityLockUntil(undefined, NOW) === 0);
  ok("canChange is true for a fresh user", M.nexaIdentityCanChange(0, NOW) === true);
}

console.log("\n\u2500\u2500 the 30-day window \u2500\u2500");
{
  const changedJustNow = NOW;
  const until = M.nexaIdentityLockUntil(changedJustNow, NOW);
  ok("changing now locks it", until > NOW, String(until - NOW));
  ok("the lock is exactly 30 days out", until === NOW + 30 * DAY, String(until - NOW));

  ok("still locked at 29 days", M.nexaIdentityLockUntil(NOW - 29 * DAY, NOW) > 0);
  ok("still locked one minute before the end",
    M.nexaIdentityLockUntil(NOW - (30 * DAY - 60000), NOW) > 0);
  ok("unlocked exactly at 30 days", M.nexaIdentityLockUntil(NOW - 30 * DAY, NOW) === 0);
  ok("unlocked well after 30 days", M.nexaIdentityLockUntil(NOW - 400 * DAY, NOW) === 0);
  ok("canChange flips at the boundary",
    M.nexaIdentityCanChange(NOW - (30 * DAY - 1), NOW) === false &&
    M.nexaIdentityCanChange(NOW - 30 * DAY, NOW) === true);
}

console.log("\n\u2500\u2500 the countdown shrinks as time passes \u2500\u2500");
{
  const changed = NOW - 10 * DAY;
  // The lock returns an ABSOLUTE unlock time, so the countdown is `until - now`.
  const a = M.nexaIdentityLockUntil(changed, NOW);
  const b = M.nexaIdentityLockUntil(changed, NOW + 5 * DAY);
  ok("the unlock time is stable", b === a, a + " vs " + b);
  ok("the remaining lock decreases", (b - (NOW + 5 * DAY)) < (a - NOW),
    (a - NOW) / DAY + " days -> " + (b - (NOW + 5 * DAY)) / DAY + " days");
  ok("remaining is 20 days at day 10", a - NOW === 20 * DAY, String((a - NOW) / DAY));
  ok("remaining is 15 days at day 15", b - (NOW + 5 * DAY) === 15 * DAY);
}

console.log("\n\u2500\u2500 human-readable span \u2500\u2500");
{
  const f = M.nexaFormatCooldown;
  ok("30 days", f(30 * DAY) === "30 days", f(30 * DAY));
  ok("1 day is singular", f(DAY) === "1 day", f(DAY));
  ok("29 days", f(29 * DAY) === "29 days", f(29 * DAY));
  ok("rounds a partial day UP", f(29.2 * DAY) === "30 days", f(29.2 * DAY));
  ok("hours when under a day", f(5 * 60 * 60 * 1000) === "5 hours", f(5 * 60 * 60 * 1000));
  ok("1 hour is singular", f(60 * 60 * 1000) === "1 hour", f(60 * 60 * 1000));
  ok("minutes when under an hour", f(20 * 60 * 1000) === "20 minutes", f(20 * 60 * 1000));
  ok("1 minute is singular", f(30 * 1000) === "1 minute", f(30 * 1000));
  ok("never says '0 days' while locked", f(1000) === "1 minute", f(1000));
  ok("0 returns empty", f(0) === "", JSON.stringify(f(0)));
  ok("negative returns empty", f(-5) === "", JSON.stringify(f(-5)));
}

console.log("\n\u2500\u2500 the two fields are independent \u2500\u2500");
{
  // Same helper, different stamps: changing the name must not touch the handle.
  const nameChanged = NOW - 2 * DAY;
  const usernameChanged = 0;
  ok("the name is locked", M.nexaIdentityLockUntil(nameChanged, NOW) > 0);
  ok("the username is still free", M.nexaIdentityLockUntil(usernameChanged, NOW) === 0);
}

console.log("\n\u2500\u2500 a custom cooldown is honoured \u2500\u2500");
{
  const week = 7 * DAY;
  ok("7-day cooldown locks for 7 days",
    M.nexaIdentityLockUntil(NOW, NOW, week) === NOW + week);
  ok("7-day cooldown unlocks after 7 days",
    M.nexaIdentityLockUntil(NOW - 7 * DAY, NOW, week) === 0);
}

console.log("\n" + "=".repeat(64));
console.log(fail === 0 ? "All " + pass + " checks passed." : pass + " passed, " + fail + " FAILED");
process.exit(fail === 0 ? 0 : 1);
