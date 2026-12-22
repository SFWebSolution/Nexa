/* Firestore cost guards: presence amplification + per-launch user-doc writes.

   Spark-plan exhaustion is not an abstract worry here - it has already taken
   the app down more than once, and the failure mode is ugly (the dashboard
   hangs on "Loading users..." with no explanation, or the maintenance screen
   fires while a dozen listeners fail together).

   The two costs these tests pin down are both multiplications rather than
   one-off expenses:

   1. PRESENCE. It is the last UNBOUNDED listener in the app. Every user's
      heartbeat writes a doc, and every open client holds a listener over the
      whole collection, so N people active costs N writes per interval and
      each one re-fires N listeners. That is the N^2 term, and it dominates
      everything else at any real user count.

   2. THE USER DOC. Every device re-POSTs its FCM token on every launch (it
      has to - tokens can be rotated server-side). That used to be a write on
      every launch, and because `users` is also unbounded, one launch cost a
      read for every user in the app.

   These tests are structural on purpose: the expensive thing is the shape of
   the code (which listeners exist, when they attach, what gets written), not
   the values it computes. There is no Firebase here.
*/
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

let passed = 0, failed = 0;
const ok = (name, cond) => {
  if (cond) { passed++; console.log('  \u2713 ' + name); }
  else { failed++; console.log('  \u2717 ' + name); }
};
const section = (t) => console.log('\n' + t);

const APP = read('app-main.js');

/* The backend is a SEPARATE repo (SFWebSolution/nexa-backend), so it is not
   in this checkout. Its half of the cost fix is asserted only when someone
   has a copy alongside, otherwise those checks self-skip rather than fail on
   a missing file. Point NEXA_BACKEND_SERVER at server.js to enable them. */
const SERVER = (() => {
  const candidates = [
    process.env.NEXA_BACKEND_SERVER,
    path.join(ROOT, '..', 'nexa-backend', 'server.js'),
    '/tmp/nb/server.js',
  ].filter(Boolean);
  for (const c of candidates) {
    try { if (fs.existsSync(c)) return fs.readFileSync(c, 'utf8'); } catch (e) {}
  }
  return null;
})();

let skipped = 0;
const skip = (name) => { skipped++; console.log('  - ' + name + ' (backend not checked out)'); };

/* Extract a function body by brace matching so assertions run against the real
   source of that function instead of the whole file (a match anywhere in a
   20k-line file proves very little). */
function fnBody(src, name) {
  const sig = new RegExp('function\\s+' + name + '\\s*\\([^)]*\\)\\s*\\{');
  const m = src.match(sig);
  if (!m) return null;
  let i = src.indexOf('{', m.index);
  let depth = 0;
  for (let j = i; j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}') {
      depth--;
      if (depth === 0) return src.slice(i, j + 1);
    }
  }
  return null;
}

/* ── 1. Presence listener has a visibility lifecycle ───────────────────── */
section('1. Presence listener lifecycle');

const attach = fnBody(APP, 'attachSharedPresence');
const detach = fnBody(APP, 'detachSharedPresence');
const start = fnBody(APP, 'startSharedPresenceListener');

ok('attachSharedPresence exists', !!attach);
ok('detachSharedPresence exists', !!detach);

ok('attaching is idempotent (no duplicate listeners)',
  !!attach && /if\s*\(\s*sharedPresenceUnsub/.test(attach));

ok('attaching is refused while the tab is hidden',
  !!attach && /visibilityState\s*!==\s*"visible"/.test(attach));

ok('attaching requires an authenticated user',
  !!attach && /!currentUser/.test(attach));

ok('detaching releases the subscription and clears the handle',
  !!detach && /sharedPresenceUnsub\s*\(\s*\)/.test(detach) &&
  /sharedPresenceUnsub\s*=\s*null/.test(detach));

ok('the legacy entry point routes through attach (single implementation)',
  !!start && /attachSharedPresence\s*\(\s*\)/.test(start) &&
  !/onSnapshot/.test(start));

/* The whole point: one visibilitychange listener owns attach/detach, so a
   backgrounded tab stops paying. Assert the wiring, not just the helpers. */
ok('visibilitychange drives detach when hidden',
  /visibilityState\s*===\s*"visible"\s*\)\s*attachSharedPresence\s*\(\s*\)\s*;\s*\r?\n\s*else\s+detachSharedPresence\s*\(\s*\)/.test(APP));

ok('presence attach/detach does not run inside the unread-sweep handler',
  (() => {
    /* Kept separate deliberately: folding it into the online/unread handler
       made that handler long enough that its intent got lost. */
    const i = APP.indexOf('attachSharedPresence()');
    // The sweep passes the auto-open backlog cutoff; match either signature.
    const sweep = APP.search(/markRead\(selectedUser\.uid[,)]/);
    return i > 0 && sweep > 0 && Math.abs(i - sweep) > 400;
  })());

/* ── 2. Presence write rate ────────────────────────────────────────────── */
section('2. Presence write rate');

ok('heartbeat interval is 60s, not 30s',
  /setInterval\s*\(\s*\(\s*\)\s*=>\s*\{\s*heartbeat\s*\(\s*\)\s*;\s*\}\s*,\s*60000\s*\)/.test(APP) ||
  /setInterval\(\(\) => \{\s*heartbeat\(\);\s*\}, 60000\)/.test(APP));

ok('heartbeat is NOT gated on visibility (a hidden-but-open tab stays online)',
  (() => {
    const b = fnBody(APP, 'heartbeat');
    return !!b && !/visibilityState/.test(b);
  })());

ok('staleness window outlives a single missed heartbeat (>=2x interval)',
  (() => {
    const m = APP.match(/PRESENCE_TIMEOUT_MS\s*=\s*(\d+)/);
    const iv = APP.match(/heartbeat\(\);\s*\},\s*(\d+)\)/);
    if (!m || !iv) return false;
    return Number(m[1]) >= 2 * Number(iv[1]);
  })());

/* ── 3. The users doc is not written on every launch ───────────────────── */
section('3. Per-launch user-doc writes');

ok('the client does not write fcmToken onto users/{uid} directly',
  !/\.doc\(uid\)\.set\(\s*\{[^}]*fcmToken/.test(APP));

ok('the client still registers the token with the backend',
  /\/api\/save-token/.test(APP) &&
  /body:\s*JSON\.stringify\(\s*\{[\s\S]{0,160}token/.test(APP));

/* Re-POSTing on every launch is intentional (tokens rotate). The guard must
   therefore be on the WRITE, on the server, not on the request. */
if (!SERVER) skip('backend skips the write when the token is already registered');
else ok('backend skips the write when the token is already registered',
  /alreadyRegistered/.test(SERVER) &&
  /existingTokens\.includes\(\s*token\s*\)/.test(SERVER));

if (!SERVER) skip('the idempotency check runs BEFORE any user-doc mutation');
else ok('the idempotency check runs BEFORE any user-doc mutation',
  (() => {
    const iCheck = SERVER.indexOf('existingTokens.includes(token)');
    const iWrite = SERVER.indexOf('admin.firestore.FieldValue.arrayUnion(token)', iCheck);
    return iCheck > 0 && iWrite > iCheck;
  })());

if (!SERVER) skip('a still-unregistered token does get written (second device, rotation)');
else ok('a still-unregistered token does get written (second device, rotation)',
  /if\s*\(alreadyRegistered\)\s*\{[\s\S]{0,200}?return res\.json/.test(SERVER));

if (!SERVER) skip('the early return still invalidates the token cache');
else ok('the early return still invalidates the token cache',
  (() => {
    const seg = SERVER.slice(SERVER.indexOf('if (alreadyRegistered)'),
                             SERVER.indexOf('if (alreadyRegistered)') + 260);
    return /invalidateTokenCache\(uid\)/.test(seg);
  })());

/* ── 4. The remaining listeners stay bounded ───────────────────────────── */
section('4. No new unbounded listeners');

const unbounded = (() => {
  const out = [];
  const re = /db\.collection\(\s*["']([A-Za-z_]+)["']\s*\)\s*\.onSnapshot\(/g;
  let m;
  while ((m = re.exec(APP))) out.push(m[1]);
  return out;
})();

ok('only users + presence listen unbounded (documented, both mitigated)',
  unbounded.filter((c) => c !== 'users' && c !== 'presence').length === 0);

ok('presence is the one that is now visibility-gated',
  (() => {
    const b = fnBody(APP, 'attachSharedPresence') || '';
    return /visibilityState/.test(b);
  })());

console.log('\n' + (failed ? '\u2717 ' + failed + ' FAILED' : '\u2713 all passed') +
  ' \u2014 ' + passed + ' passed, ' + failed + ' failed' +
  (skipped ? ', ' + skipped + ' skipped' : ''));
process.exit(failed ? 1 : 0);
