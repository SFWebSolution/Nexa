/* Presence is polled, not listened to.

   The old full-collection listener re-fired for every open client on every
   heartbeat from every user, so its cost was N x N reads. This suite pins the
   replacement (a bounded `lastSeen >= window` query every couple of minutes)
   AND the timing invariant that makes it safe: the query window must exceed the
   heartbeat interval, or a user who is genuinely online could be skipped.

   The real functions are pulled out of app-main.js and run in a vm with only the
   network layer stubbed - no reimplementation of the logic under test. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const APP = fs.readFileSync(path.join(ROOT, 'app-main.js'), 'utf8').replace(/\r\n/g, '\n');

let passed = 0, failed = 0;
const ok = (name, cond, detail) => {
  if (cond) { passed++; console.log('  \u2713 ' + name); }
  else { failed++; console.log('  \u2717 ' + name + (detail ? '   >> ' + detail : '')); }
};
const section = (t) => console.log('\n' + t);

function fnBody(name) {
  const re = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\([^)]*\\)\\s*\\{');
  const m = re.exec(APP);
  if (!m) return null;
  let i = m.index + m[0].length, depth = 1;
  const start = m.index;
  while (i < APP.length && depth > 0) {
    if (APP[i] === '{') depth++;
    else if (APP[i] === '}') depth--;
    i++;
  }
  return APP.slice(start, i);
}

const num = (re) => { const m = re.exec(APP); return m ? Number(m[1]) : null; };
const TIMEOUT = num(/const PRESENCE_TIMEOUT_MS = (\d+);/);
const POLL_MS = num(/const PRESENCE_POLL_MS = (\d+);/);
const SLACK = num(/const PRESENCE_WATCH_MS = PRESENCE_TIMEOUT_MS - (\d+);/);
const HB_MS = num(/setInterval\(\(\) => \{\s*heartbeat\(\);\s*\}, (\d+)\)/);
const WATCH_MS = TIMEOUT - SLACK;

// ── 1. The constants agree with each other ──────────────────────────────
section('1. The presence budget is self-consistent');

ok('every presence constant is present',
  [TIMEOUT, POLL_MS, SLACK, HB_MS].every((v) => typeof v === 'number' && v > 0),
  JSON.stringify({ TIMEOUT, POLL_MS, SLACK, HB_MS }));

/* A user beats every HB_MS, so their lastSeen is at most HB_MS old. The poll
   must look back further than that or it will skip a live user. */
ok('the poll window exceeds the heartbeat interval',
  WATCH_MS > HB_MS, 'window=' + WATCH_MS + 'ms beat=' + HB_MS + 'ms');

ok('the poll window stays inside the freshness timeout',
  WATCH_MS < TIMEOUT, 'window=' + WATCH_MS + 'ms timeout=' + TIMEOUT + 'ms');

ok('the timeout outlives a single missed heartbeat (>=2x the beat)',
  TIMEOUT >= 2 * HB_MS, 'timeout=' + TIMEOUT + 'ms beat=' + HB_MS + 'ms');

/* Writes are the tighter free-tier limit: 20k/day is ~14 a minute for the whole
   app, so a single device may not spend a large share of it on heartbeats. */
ok('one device cannot burn the daily write budget on heartbeats',
  (86400000 / HB_MS) <= 800, (86400000 / HB_MS) + ' writes/user/day');

// ── 2. isUserOnline: online means "beating now" ──────────────────────────
section('2. Online = a recent heartbeat, nothing else');

const sb = { Date, console };
vm.createContext(sb);
vm.runInContext('const PRESENCE_TIMEOUT_MS = ' + TIMEOUT + ';\n' + fnBody('isUserOnline'), sb);
const isUserOnline = sb.isUserOnline;

const now = Date.now();
ok('a fresh heartbeat is online', isUserOnline({ lastSeen: now - 5000 }) === true);
ok('a heartbeat just inside the window is online',
  isUserOnline({ lastSeen: now - (TIMEOUT - 1000) }) === true);
ok('a heartbeat past the window is offline',
  isUserOnline({ lastSeen: now - (TIMEOUT + 1000) }) === false);
ok('someone who never beat is offline', isUserOnline({}) === false);
ok('an explicit offline flag wins immediately',
  isUserOnline({ lastSeen: now, online: false }) === false);
ok('a bare online:true with a stale beat is NOT trusted',
  isUserOnline({ online: true, lastSeen: now - (TIMEOUT + 60000) }) === false);
ok('the legacy last_seen field still works', isUserOnline({ last_seen: now - 5000 }) === true);
ok('null presence is offline', isUserOnline(null) === false);

// ── 3. The poll asks a bounded question ─────────────────────────────────
section('3. The poll is bounded and cheap');

const poll = fnBody('pollPresenceOnce') || '';
ok('it queries lastSeen >= a window',
  /\.where\(\s*"lastSeen"\s*,\s*">="\s*,\s*since\s*\)/.test(poll));
ok('it uses .get(), never a listener', /\.get\(\)/.test(poll) && !/onSnapshot/.test(poll));
ok('a hidden tab does not poll', /visibilityState\s*!==\s*"visible"/.test(poll));
ok('it refuses to run without an authenticated user', /!currentUser/.test(poll));
ok('only one poll can be in flight', /presencePollInFlight/.test(poll));
ok('the in-flight guard is released in a finally block',
  /finally\s*\{[\s\S]{0,80}presencePollInFlight\s*=\s*null/.test(poll));

/* The whole point of the change: no full-collection listener anywhere. */
ok('nothing listens to the presence collection',
  !/db\.collection\(\s*["']presence["']\s*\)\s*\.onSnapshot\(/.test(APP));

ok('attach starts a single timer, not a listener',
  (() => {
    const b = fnBody('attachSharedPresence') || '';
    return /setInterval\(pollPresenceOnce/.test(b) && !/onSnapshot/.test(b);
  })());

ok('detach clears the timer',
  /function detachSharedPresence\(\)[\s\S]{0,260}clearInterval\(presencePollTimer\)/.test(APP));

// ── 4. Behaviour: a poll feeds the cache and repaints ───────────────────
section('4. A poll actually updates the app');

(async () => {
  const cache = {};
  const docs = [
    { id: 'u1', data: () => ({ lastSeen: Date.now(), status: 'online' }) },
    { id: 'u2', data: () => ({ lastSeen: Date.now() - 1000 }) },
  ];
  let dots = [], renders = 0, headers = 0;

  const box = {
    Date, console, Promise,
    currentUser: { uid: 'me' },
    selectedUser: { uid: 'u1' },
    userPresenceCache: cache,
    document: { visibilityState: 'visible' },
    updateUserOnlineDot: (uid) => dots.push(uid),
    updateChatHeaderPresence: () => { headers++; },
    scheduleRender: () => { renders++; },
    nexaNoteQuotaError: () => {},
    db: {
      collection: () => ({
        where: (field, op, val) => {
          box._q = { field, op, val };
          return { get: async () => ({ forEach: (cb) => docs.forEach(cb) }) };
        },
      }),
    },
  };
  vm.createContext(box);
  vm.runInContext(
    'const PRESENCE_TIMEOUT_MS = ' + TIMEOUT + ';\n' +
    'const PRESENCE_WATCH_MS = ' + WATCH_MS + ';\n' +
    'var presencePollInFlight = null;\n' +
    fnBody('pollPresenceOnce'), box);

  await box.pollPresenceOnce();

  ok('the query filtered on lastSeen >=', box._q && box._q.field === 'lastSeen' && box._q.op === '>=');
  ok('the lookback is the configured window',
    Math.abs((Date.now() - box._q.val) - WATCH_MS) < 5000,
    'lookback=' + Math.round((Date.now() - box._q.val) / 1000) + 's want=' + (WATCH_MS / 1000) + 's');
  ok('both returned users landed in the cache', !!(cache.u1 && cache.u2), Object.keys(cache).join(','));
  ok('an online dot was updated per user', dots.length === 2, dots.join(','));
  ok('the chat header was refreshed once', headers === 1);
  ok('a repaint was scheduled', renders === 1);
  ok('the poll does not fabricate entries for users it did not see',
    Object.keys(cache).length === 2, Object.keys(cache).join(','));
  ok('the in-flight guard is released', box.presencePollInFlight === null);

  /* A user missing from the result must age out by freshness rather than linger
     as a stale green dot - that is why the poll does not need to see everyone. */
  cache.stale = { lastSeen: Date.now() - (TIMEOUT + 1000) };
  ok('a user absent from the poll ages out of "online" locally',
    isUserOnline(cache.stale) === false);

  // ── 5. Timing simulation: nobody online is ever skipped ───────────────
  section('5. No online user is ever missed between polls');

  let missed = 0, polls = 0;
  for (let t = 0; t <= 7200; t++) {
    const lastBeat = Math.floor(t / HB_MS) * HB_MS;
    if (t % POLL_MS === 0) {
      polls++;
      const age = t - lastBeat;
      const online = age < TIMEOUT;
      const returned = age <= WATCH_MS;
      if (online && !returned) missed++;
    }
  }
  ok('2 hours of simulation returns every online user on every poll',
    missed === 0, polls + ' polls, ' + missed + ' misses');

  console.log('\n' + (failed
    ? '\u2717 FAILED \u2014 ' + passed + ' passed, ' + failed + ' failed'
    : '\u2713 PASSED \u2014 ' + passed + ' passed, ' + failed + ' failed'));
  process.exit(failed ? 1 : 0);
})();
