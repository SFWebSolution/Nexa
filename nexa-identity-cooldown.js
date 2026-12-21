/* Shared 30-day cooldown for identity changes (display name + @username).

   Both fields use the same rule, so the logic lives in one place: a change
   stamps `<field>ChangedAt` (ms epoch) on the users doc and the field is locked
   until that stamp is 30 days old. Nothing is "used up forever" — the old
   usernameChangeUsed flag did that, and a permanent lock is a worse experience
   than WhatsApp-style periodic renaming.

   This is deliberately pure: no DOM, no Firestore. `now` is injected so the
   cooldown boundaries are testable without waiting a month. */

var NEXA_IDENTITY_COOLDOWN_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

/* number | Firestore Timestamp | {seconds} | ISO string -> ms epoch.
   The same field can arrive in any of these shapes depending on whether it was
   written by the client (number), by a server timestamp (Timestamp), or read
   back through a cache/serializer. Anything unrecognised is 0 ("never"). */
function nexaIdentityStamp(v) {
  if (!v) return 0;
  if (typeof v === "number") return isFinite(v) && v > 0 ? v : 0;
  if (typeof v.toMillis === "function") {
    try { return v.toMillis() || 0; } catch (_) { return 0; }
  }
  if (typeof v.seconds === "number") return (v.seconds * 1000) || 0;
  if (typeof v === "string") {
    const n = Date.parse(v);
    return isNaN(n) ? 0 : n;
  }
  return 0;
}

/* When is `field` next editable? Returns 0 when it can be changed right now.

   `stamp` is the field's own *ChangedAt value. A missing/zero stamp means the
   field has never been changed, so it is immediately editable — that is what
   lets a brand-new user set their name without waiting. */
function nexaIdentityLockUntil(stamp, now, cooldownMs) {
  const at = nexaIdentityStamp(stamp);
  const t = typeof now === "number" ? now : Date.now();
  const cd = typeof cooldownMs === "number" ? cooldownMs : NEXA_IDENTITY_COOLDOWN_MS;
  if (!at) return 0;
  const until = at + cd;
  return until > t ? until : 0;
}

/* "30 days", "1 day", "3 hours", "5 minutes" — a human span for the lock copy.
   Rounds UP so the message never says "0 days" while still locked. */
function nexaFormatCooldown(ms) {
  const n = typeof ms === "number" && ms > 0 ? ms : 0;
  if (!n) return "";
  const day = 24 * 60 * 60 * 1000;
  const hour = 60 * 60 * 1000;
  const minute = 60 * 1000;
  if (n >= day) {
    const d = Math.ceil(n / day);
    return d + (d === 1 ? " day" : " days");
  }
  if (n >= hour) {
    const h = Math.ceil(n / hour);
    return h + (h === 1 ? " hour" : " hours");
  }
  const m = Math.max(1, Math.ceil(n / minute));
  return m + (m === 1 ? " minute" : " minutes");
}

/* True when `stamp` is old enough to allow another change. */
function nexaIdentityCanChange(stamp, now, cooldownMs) {
  return nexaIdentityLockUntil(stamp, now, cooldownMs) === 0;
}

// Expose for the inline onclick handlers and for app-main's profile code.
if (typeof window !== "undefined") {
  window.NEXA_IDENTITY_COOLDOWN_MS = NEXA_IDENTITY_COOLDOWN_MS;
  window.nexaIdentityStamp = nexaIdentityStamp;
  window.nexaIdentityLockUntil = nexaIdentityLockUntil;
  window.nexaFormatCooldown = nexaFormatCooldown;
  window.nexaIdentityCanChange = nexaIdentityCanChange;
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    NEXA_IDENTITY_COOLDOWN_MS,
    nexaIdentityStamp,
    nexaIdentityLockUntil,
    nexaFormatCooldown,
    nexaIdentityCanChange,
  };
}
