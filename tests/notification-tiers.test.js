/* Notification importance tiers + cross-account history attribution.

   Two unrelated-looking bugs that share one root cause: the notification
   pipeline had no idea WHO or HOW IMPORTANT.

   1. Attribution. Pushes that arrive while the app is closed are queued by the
      service worker. That queue was anonymous, so the first account to open the
      app drained everybody's pushes into its own history - "the notification
      came to my phone, the history appeared on my other account on the PC".

   2. Priority. Every event pushed, so a view buzzed the phone exactly like a
      direct message. History is the right home for ambient activity; the phone
      is for things that need a person.

   These tests cover the pure classifier and the wiring that depends on it.
   They do not need Firebase or a browser.
*/
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

let passed = 0, failed = 0;
const ok = (name, cond) => {
  if (cond) { passed++; console.log('  \u2713 ' + name); }
  else { failed++; console.log('  \u2717 ' + name); }
};
const section = (t) => console.log('\n' + t);

const tier = require(path.join(ROOT, 'nexa-notif-tier.js'));

/* ── 1. Classification ─────────────────────────────────────────────────── */
section('1. Classification');
ok('subject loads and exposes its API',
  typeof tier.nexaNotifTier === 'function' &&
  typeof tier.nexaNotifShouldPush === 'function');

ok('a direct message is high', tier.nexaNotifTier('message') === 'high');
ok('a group message is high', tier.nexaNotifTier('group') === 'high');
ok('an @mention is high', tier.nexaNotifTier({ kind: 'mention' }) === 'high');
ok('@all is high', tier.nexaNotifTier({ mentionAll: true }) === 'high');
ok('a connection request is high', tier.nexaNotifTier({ isConnect: true }) === 'high');

ok('a reaction is normal', tier.nexaNotifTier('reaction') === 'normal');
ok('a comment is normal', tier.nexaNotifTier('comment') === 'normal');
ok('a story reply is normal', tier.nexaNotifTier('story_reply') === 'normal');
ok('being added to a group is normal', tier.nexaNotifTier('group_added') === 'normal');
ok('a new story is normal', tier.nexaNotifTier('story') === 'normal');

ok('a view is low', tier.nexaNotifTier('view') === 'low');
ok('a follow is low', tier.nexaNotifTier({ isFollow: true }) === 'low');
ok('a channel broadcast is low', tier.nexaNotifTier('channel') === 'low');

/* This is the "don't silently swallow something important" rule. An event we
   do not recognise is more likely to matter than not; demoting it would make
   people miss things, which is the failure mode history-only is meant to
   avoid for OBVIOUSLY ambient events. */
ok('an unknown kind degrades to normal, never low',
  tier.nexaNotifTier('who_knows') === 'normal');
ok('garbage input does not throw',
  tier.nexaNotifTier(null) === 'normal' && tier.nexaNotifTier(undefined) === 'normal');

/* FCM delivers every data value as a STRING, so a flag can arrive as "true".
   Treating only boolean true as true would silently reclassify a mention. */
ok('string "true" flags classify like booleans',
  tier.nexaNotifTier({ isMention: 'true' }) === 'high' &&
  tier.nexaNotifTier({ isFollow: 'true' }) === 'low');

/* ── 2. Preference gating ──────────────────────────────────────────────── */
section('2. Preference gating');
ok('high pushes by default', tier.nexaNotifShouldPush('high', null) === true);
ok('normal pushes by default', tier.nexaNotifShouldPush('normal', null) === true);
/* The whole point of the feature: ambient activity must NOT buzz by default. */
ok('low is history-only by default', tier.nexaNotifShouldPush('low', null) === false);
ok('low can be turned on', tier.nexaNotifShouldPush('low', { low: true }) === true);
ok('normal can be turned off', tier.nexaNotifShouldPush('normal', { normal: false }) === false);

ok('an unknown tier falls back to normal',
  tier.nexaNotifShouldPush('bogus', { normal: false }) === false);
ok('a partial prefs map fills the missing keys from defaults',
  tier.nexaNotifShouldPush('low', { high: false }) === false);

ok('empty prefs normalise to the full map',
  JSON.stringify(tier.nexaNotifTierPrefs({})) === JSON.stringify({ high: true, normal: true, low: false }));
ok('saved prefs survive normalisation',
  JSON.stringify(tier.nexaNotifTierPrefs({ tiers: { low: true } })) ===
  JSON.stringify({ high: true, normal: true, low: true }));

/* ── 3. Service worker honours the tier ────────────────────────────────── */
section('3. Service worker honours the tier');
const sw = read('firebase-messaging-sw.js');

ok('the worker imports the shared classifier',
  /importScripts\(["']\/nexa-notif-tier\.js["']\)/.test(sw));
ok('the worker computes a tier from the payload',
  /nexaNotifTier\(\{/.test(sw));
ok('the worker gates showNotification on the tier',
  /if \(showOs\) \{\s*\r?\n\s*await self\.registration\.showNotification/.test(sw));
ok('the auto-dismiss timer is gated on the same flag',
  /if \(showOs && !isCall\)/.test(sw));
/* Showing nothing must NOT mean recording nothing - that is the entire
   contract of history-only notifications. So the log call must come FIRST and
   must not sit inside the showOs branch. */
ok('history is logged before the tier decision is acted on',
  sw.indexOf('await nexaLogPush(') < sw.indexOf('if (showOs) {'),
  'log@' + sw.indexOf('await nexaLogPush(') + ' gate@' + sw.indexOf('if (showOs) {'));
ok('history logging is not inside the showOs branch',
  !/if \(showOs\) \{[^}]*nexaLogPush/.test(sw));
/* waitUntil() inside an async listener is registered too late - the browser
   has already ended the event, so a notification can race teardown. */
ok('the listener registers waitUntil synchronously',
  /self\.addEventListener\("push", \(event\) => \{\s*\r?\n(?:\s*\/\*[\s\S]*?\*\/\r?\n)?\s*event\.waitUntil\(nexaHandlePush\(event\)\)/.test(sw));
ok('the push listener itself is not async',
  !/addEventListener\("push", async/.test(sw));
/* A worker has no localStorage; reading it would always return nothing and the
   preference switch would be decorative. */
ok('tier prefs are read from Cache Storage, not localStorage',
  /caches\.open\("nexa-notif-prefs"\)/.test(sw) &&
  !/self\.localStorage/.test(sw));


/* ── 4. Attribution: the service worker queue is per-account ───────────── */
section('4. Attribution in the service worker');
ok('each queued push records its recipient uid',
  /uid: String\(\(data && data\.recipientUid\) \|\| ""\)/.test(sw));
ok('the reader takes the asking uid', /async function nexaReadPushes\(uid\)/.test(sw));
ok('the reader filters by that uid', /r\.uid === uid/.test(sw));
/* An unattributed push could belong to anyone on this browser profile.
   Guessing is precisely the bug that leaked history between accounts. */
ok('rows with no uid are never returned to anyone', /if \(!uid\) return \[\];/.test(sw));
ok('clearing is scoped to the rows actually handed out',
  /async function nexaClearPushes\(ids\)/.test(sw) && /store\.delete\(id\)/.test(sw));
ok('the flush handler passes the uid through',
  /nexaReadPushes\(msg\.uid\)/.test(sw));
ok('and clears only those rows',
  /nexaClearPushes\(rows\.map\(\(r\) => r && r\.id\)\)/.test(sw));

/* ── 5. Attribution: the page refuses foreign rows ─────────────────────── */
section('5. Attribution in the page');
const app = read('app-main.js');

ok('the page mirrors the tier prefs where the worker can see them',
  /caches\.open\('nexa-notif-prefs'\)/.test(app));
ok('the page tells the worker who is asking',
  /type: 'nexa-notif-flush', uid: currentUser\.uid/.test(app));
ok('the page re-checks every row before filing it',
  /const forUid = row\.uid \|\| data\.recipientUid \|\| ""/.test(app) &&
  /if \(forUid !== myUid\) return;/.test(app));
/* Defence in depth: a cached older worker can still hand back the whole queue,
   so the page must not trust the worker to have filtered correctly. */
ok('a row for another account is dropped, not filed',
  /forUid !== myUid/.test(app));

ok('the sender stamps recipientUid on every push',
  /recipientUid: targetUid \|\| ""/.test(app));
ok('the sender stamps the tier on every push',
  /tier: tier,/.test(app));

/* ── 6. The page and worker agree ──────────────────────────────────────── */
section('6. Shared classifier is actually shared');
ok('the dashboard loads the classifier',
  /<script defer src="nexa-notif-tier\.js/.test(read('dashboard.html')));
ok('the classifier is in the worker asset cache',
  /'\/nexa-notif-tier\.js'/.test(sw));
ok('the profile is a classic-script global, not module-only',
  /root\.nexaNotifTier = nexaNotifTier/.test(read('nexa-notif-tier.js')));

/* The classifier must agree with the payload SHAPES the send sites actually
   produce - not with hypothetical `kind` values. These objects are copied from
   the real sendPushNotification call sites in app-main.js, so a new flag or a
   renamed kind shows up here as a failure rather than as a silently demoted
   notification on someone's phone. */
const classifier = require(path.join(ROOT, 'nexa-notif-tier.js'));
const payloadShapes = [
  ['1:1 message',       { kind: 'message' },                          'high'],
  ['group message',     { isGroup: true },                            'high'],
  ['group @mention',    { isGroup: true, isMention: true },            'high'],
  ['group @all',        { isGroup: true, isMention: true, mentionAll: true }, 'high'],
  ['connection request', { isConnect: true },                          'high'],
  ['connection accept', { isConnect: true },                           'high'],
  ['added to a group',  { isGroup: true, groupAdded: true, kind: 'group_added' }, 'normal'],
  ['reaction',          { kind: 'reaction' },                          'normal'],
  ['story post',        { isStory: true },                             'normal'],
  ['channel reply',     { kind: 'comment' },                           'normal'],
  ['follow',            { isFollow: true },                            'low']
];
for (const [label, shape, want] of payloadShapes) {
  const got = classifier.nexaNotifTier(shape);
  ok(`${label} is ${want}`, got === want, `got ${got}`);
}
/* Low tier is history-only by default - that is the behaviour people asked for. */
ok('a follow never buzzes on default preferences',
  classifier.nexaNotifShouldPush(classifier.nexaNotifTier({ isFollow: true }), {}) === false);
ok('a message always buzzes on default preferences',
  classifier.nexaNotifShouldPush(classifier.nexaNotifTier({ kind: 'message' }), {}) === true);
/* An unrecognised event must NOT be demoted to history-only: silently hiding
   something new is worse than buzzing once too often. */
ok('an unknown event falls back to normal, not low',
  classifier.nexaNotifTier({ kind: 'something-new' }) === 'normal');

/* ── 7. The tier preference is real and persisted ─────────────────────── */
section('7. Tier preferences');
ok('pages persist the map under the key the worker reads',
  /NEXA_NOTIF_TIERS_KEY = "nexa_notif_tiers"/.test(app));
ok('the dashboard offers a control per tier',
  /id="tierHigh"/.test(read('dashboard.html')) &&
  /id="tierNormal"/.test(read('dashboard.html')) &&
  /id="tierLow"/.test(read('dashboard.html')));
ok('each control is wired to the handler',
  /toggleNotifTier\('high'\)/.test(read('dashboard.html')) &&
  /toggleNotifTier\('low'\)/.test(read('dashboard.html')));
/* The settings UI is rebuilt from scratch on every open, so an unwired
   updater means the switches render blank/dead. */
ok('the UI refreshes from stored state',
  /function updateNotifTierUI/.test(app) &&
  /loadNotifTierPrefs\(\);\s*\r?\n\s*notificationSettings\.all/.test(app));
/* A tier switch that is not a global is invisible to the inline onclick. */
ok('the click handler is exposed for the inline onclick',
  /window\.toggleNotifTier = toggleNotifTier/.test(app));

/* ── 8. The real push handler obeys the tier ───────────────────────────── */
/* Regexes can pass while the logic is wrong, so this section EXECUTES the
   actual nexaHandlePush() against stubs. What gets shown and what gets recorded
   are observed, not inferred. */
section('8. Push handler behaviour (executed)');

function extractFn(src, name) {
  const start = src.search(new RegExp('(?:async )?function ' + name + '\\b'));
  if (start < 0) throw new Error('missing ' + name);
  let i = src.indexOf('{', start), depth = 1; i++;
  while (i < src.length && depth > 0) {
    if (src[i] === '{') depth++; else if (src[i] === '}') depth--; i++;
  }
  return src.slice(start, i);
}

async function runPushHandler(payload, prefs) {
  const shown = [], logged = [];
  /* In a worker `self` IS the global scope - that is precisely what makes the
     shared module reachable as self.NexaNotifTier, so the stub must model it. */
  const ctx = {
    console: { log() {} },
    setTimeout() {},
    registration: {
      showNotification: async (t, o) => { shown.push({ t, o }); },
      getNotifications: async () => []
    },
    caches: {
      open: async () => ({ match: async () => (prefs ? { json: async () => prefs } : null) })
    },
    indexedDB: undefined
  };
  ctx.self = ctx;
  ctx.globalThis = ctx;
  ctx.__log = logged;
  vm.createContext(ctx);
  vm.runInContext(read('nexa-notif-tier.js'), ctx);
  /* The prefs reader closes over a module-scope const; load it too or the
     function throws and silently degrades to defaults. */
  vm.runInContext(sw.match(/const NEXA_TIER_PREFS_URL = [^;]+;/)[0], ctx);
  vm.runInContext(extractFn(sw, 'nexaReadTierPrefs'), ctx);
  vm.runInContext(extractFn(sw, 'nexaHandlePush'), ctx);
  vm.runInContext(
    'nexaLogPush = async (d, t) => { __log.push({ title: t, uid: d.recipientUid }); };', ctx);
  await ctx.nexaHandlePush({ data: { json: () => payload } });
  return { shown, logged };
}

const push = (data, title) =>
  ({ data: Object.assign({ title: title || 'T', body: 'b' }, data) });

(async () => {
  let r = await runPushHandler(push({ kind: 'message', recipientUid: 'me' }));
  ok('a direct message shows a notification', r.shown.length === 1);
  ok('a direct message is recorded in history', r.logged.length === 1);
  ok('the recorded row stays attributed to the recipient', r.logged[0].uid === 'me');

  r = await runPushHandler(push({ kind: 'view', recipientUid: 'me' }));
  ok('a low-priority event does not buzz the phone', r.shown.length === 0,
    JSON.stringify(r.shown.map((s) => s.t)));
  ok('a low-priority event is STILL recorded', r.logged.length === 1);

  r = await runPushHandler(push({ kind: 'view', recipientUid: 'me' }),
    { high: true, normal: true, low: true });
  ok('opting in lets a low-priority event buzz', r.shown.length === 1);

  r = await runPushHandler(push({ kind: 'message', recipientUid: 'me' }),
    { high: false, normal: true, low: false });
  ok('a muted tier is honoured', r.shown.length === 0);
  ok('a muted tier is still recorded', r.logged.length === 1);

  r = await runPushHandler(push({ isCall: 'true', recipientUid: 'me' }, 'Incoming Call'));
  ok('a call rings regardless of tier or preference', r.shown.length === 1);

  r = await runPushHandler(push({ kind: 'view', recipientUid: 'me' }), null);
  ok('with no stored preference, ambient stays quiet by default', r.shown.length === 0);

  /* ── 9. The sender stamps the tier onto every payload ─────────────────── */
  section('9. Sender-side payload');
  /* The category gates early-return on an empty settings object, so give it
     realistic ones - otherwise every call is silently a no-op and the test
     would "pass" against nothing. */
  const payloadCtx = {
    console: { log() {} },
    currentUser: { uid: 'alice' },
    nexaNotifTier: classifier.nexaNotifTier,
    isCall: false,
    selectedUser: null,
    notifClickAction: () => '/dashboard.html',
    localStorage: { getItem: () => null },
    notificationSettings: {
      messages: true, groups: true, stories: true, reactions: true,
      videos: true, connections: true
    },
    hideNotifPreviewOn: () => false,
    BACKEND_URL: 'https://example.test'
  };
  {
    const src = read('app-main.js');
    const start = src.indexOf('function sendPushNotification(');
    /* The signature carries a `{}` default parameter, so brace-matching must
       start at the BODY brace, found after the param list closes. */
    let p = src.indexOf('(', start), pd = 1; p++;
    while (p < src.length && pd > 0) {
      if (src[p] === '(') pd++; else if (src[p] === ')') pd--; p++;
    }
    let i = src.indexOf('{', p), depth = 1; i++;
    while (i < src.length && depth > 0) {
      if (src[i] === '{') depth++; else if (src[i] === '}') depth--; i++;
    }
    let body = src.slice(start, i);
    const cut = body.indexOf('nexaAuthHeader().then');
    body = body.slice(0, cut) + 'return { data: data, payload: payload };\n}';
    vm.createContext(payloadCtx);
    vm.runInContext(body + '\n;sendPushNotification;', payloadCtx);
  }
  const send = payloadCtx.sendPushNotification;

  ok('a message payload carries tier=high', send('T', 'B', 'bob', { kind: 'message' }).data.tier === 'high');
  ok('a follow payload carries tier=low', send('T', 'B', 'bob', { isFollow: true }).data.tier === 'low');
  ok('a story payload carries tier=normal', send('T', 'B', 'bob', { isStory: true }).data.tier === 'normal');
  ok('the payload names its recipient',
    send('T', 'B', 'bob', { kind: 'message' }).data.recipientUid === 'bob');
  /* extraData is caller-supplied; it must not be able to re-point attribution. */
  ok('a caller cannot override recipientUid',
    send('T', 'B', 'bob', { kind: 'message', recipientUid: 'someone-else' }).data.recipientUid === 'bob');
  /* The fan-out list is routing info for the backend, not notification data. */
  {
    const r = send('T', 'B', null, { isGroup: true, recipientUids: ['a', 'b'] });
    ok('recipientUids is stripped from the data', r.data.recipientUids === undefined);
    ok('fan-out targets reach the request payload',
      JSON.stringify(r.payload.targetUids) === '["a","b"]');
  }

  /* ── 10. Unread badge survives being in-app ──────────────────────────── */
  section('10. Unread badge');
  ok('the badge is painted on the desktop rail as well as the mobile nav',
    /paint\(document\.getElementById\("sTabChats"\), "s-tab-unread-badge"\)/.test(app) &&
    /paint\(document\.getElementById\("navBtnChats"\), "nav-unread-badge"\)/.test(app));
  ok('desktop badge has styling',
    /\.s-tab-unread-badge\s*\{/.test(read('dashboard.css')));

  /* The listener stays subscribed while the tab is hidden. Marking read there
     read messages the user never saw, which is why no count was left to show.
     The guard has since been strengthened from "tab visible" to "tab visible
     AND focused AND not merely auto-opened" - see tests/unread-acknowledge. */
  ok('messages are only auto-marked read while the user is actually looking',
    /const watching = isChatActivelyWatched\(\);/.test(app) &&
    /const unread = watching/.test(app));
  ok('returning to the tab sweeps the unread it withheld, backlog excluded',
    /visibilitychange[\s\S]{0,900}markRead\(selectedUser\.uid,\s*autoOpenBacklogCutoff\(\)\)/.test(app));

  console.log('\n' + (failed ? '\u2717 ' + failed + ' FAILED' : '\u2713 all passed') +
    ' \u2014 ' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
