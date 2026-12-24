/* Around You — wiring + quota contract.

   The pure math is covered in around.test.js. This file guards the things that
   are easy to break later without noticing:

   1. QUOTA. The feature must stay at zero extra reads for people and one
      bounded, non-listening query for venues. Someone adding `.onSnapshot`
      here would silently reintroduce the read explosion that already burned
      this project's Spark plan once.
   2. PRIVACY. No raw coordinate may reach Firestore, and hidden must actually
      clear the area field.
   3. WIRING. The Home tile, sub-page, scripts, styles and service-worker cache
      all have to line up or the page 404s / silently does nothing.
*/
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
const APP = read('app-main.js');
const UI = read('nexa-around.js');
const CORE = read('nexa-around-core.js');
const HTML = read('dashboard.html');
const CSS = read('nexa-around.css');
const RULES = read('firestore.rules');
const SW = read('firebase-messaging-sw.js');

let passed = 0, failed = 0;
const ok = (name, cond, detail) => {
  if (cond) { passed++; console.log('  \u2713 ' + name); }
  else { failed++; console.log('  \u2717 ' + name + (detail !== undefined ? '   >> ' + detail : '')); }
};
const section = (t) => console.log('\n' + t);

// ── 1. quota ────────────────────────────────────────────────────────────
section('1. Quota: the feature cannot quietly start listening');

ok('the module opens no Firestore listener',
  !/\.onSnapshot\s*\(/.test(UI) && !/\.onSnapshot\s*\(/.test(CORE),
  'onSnapshot found');

ok('venues are fetched with a one-shot get()', /\.get\(\)/.test(UI) && !/\.onSnapshot/.test(UI));

ok('the venue query is capped', /VENUE_LIMIT\s*=\s*20/.test(UI) && /\.limit\(VENUE_LIMIT\)/.test(UI));

ok('venue results are cached', /VENUE_TTL_MS\s*=\s*10 \* 60 \* 1000/.test(UI));

ok('the venue query uses one `in` over nine cells',
  /\.where\('cell', 'in', cells\)/.test(UI));

ok('people are read from the caches the app already maintains',
  /window\.allUsersData/.test(UI) && /window\.userPresenceCache/.test(UI));

ok('peopleAround takes data as arguments (cannot fetch)',
  /function peopleAround\(opts\)/.test(CORE) &&
  !/db\.|collection\(/.test(CORE.slice(CORE.indexOf('function peopleAround'), CORE.indexOf('function areaNameFromVenues'))));

ok('the radar only repaints on the existing presence poll, never its own timer',
  !/setInterval/.test(UI));

ok('the app hands the presence tick to the module', (() => {
  const i = APP.indexOf('window.NexaAround.onPresenceTick');
  return i > 0 && APP.slice(i - 900, i).includes('userPresenceCache[doc.id] = pdata');
})());

// ── 2. privacy ──────────────────────────────────────────────────────────
section('2. Privacy: no exact position ever leaves the device');

ok('the only persisted coordinate is an explicit manual area choice',
  /lsSet\(LOCAL_KEY, JSON.stringify\(state\.myCoords\)\)/.test(UI));

ok('nothing writes lat/lng to Firestore', (() => {
  // The Firestore writes in this module must not contain a lat/lng literal.
  const writes = UI.match(/collection\('(?:presence|users)'\)[\s\S]{0,400}?merge: true/g) || [];
  return writes.length >= 2 && writes.every(w => !/\blat\b\s*:|\blng\b\s*:/.test(w));
})());

ok('hidden clears the area field rather than leaving it stale',
  /areaCell: until > Date\.now\(\) \? state\.myCell : null/.test(UI) &&
  /areaUntil: until > Date\.now\(\) \? until : null/.test(UI));

ok('visibility expires by itself', /VISIBLE_MS = 2 \* 60 \* 60 \* 1000/.test(CORE));

ok('visibility writes do NOT touch the heartbeat-owned fields',
  (() => {
    const i = UI.indexOf('async function publishVisibility');
    const body = UI.slice(i, UI.indexOf('function setVisible'));
    // The presence payload may merge area fields only.
    const payload = body.slice(body.indexOf('const payload = {'), body.indexOf('};', body.indexOf('const payload = {')));
    return !/lastSeen|online\s*:|status\s*:/.test(payload);
  })());

ok('strangers are excluded by default (connections-only)',
  /onlyConnections !== false/.test(CORE) && /onlyConnections: true/.test(UI));

ok('the UI states the coarse-area promise', /never your exact location/.test(UI));

ok('geolocation is only requested on an explicit tap',
  !/getCurrentPosition/.test(UI.slice(0, UI.indexOf('function requestLocation'))) &&
  /onclick="NexaAround\.useLocation\(\)"/.test(UI));

// ── 3. rules ────────────────────────────────────────────────────────────
section('3. Firestore rules cover venues');

ok('a venues block exists', /match \/venues\/\{venueId\}/.test(RULES));
ok('venues are readable by real users only', /allow read: if isRealUser\(\);/.test(RULES));
ok('venue creation is attributed and validated', (() => {
  const i = RULES.indexOf('match /venues/{venueId}');
  const body = RULES.slice(i, i + 1400);
  return /createdBy == request\.auth\.uid/.test(body) && /validCell/.test(body);
})());
ok('venue counters can be bumped without letting anyone rewrite the name', (() => {
  const i = RULES.indexOf('match /venues/{venueId}');
  const body = RULES.slice(i, i + 1400);
  return /affectedKeys\(\)/.test(body) && /hasOnly\(\['postCount'/.test(body);
})());
ok('rules braces balance', (() => {
  const o = (RULES.match(/\{/g) || []).length;
  const c = (RULES.match(/\}/g) || []).length;
  return o === c;
})());

// ── 4. wiring ───────────────────────────────────────────────────────────
section('4. Everything is actually connected');

ok('the Home tile exists and calls the opener',
  /class="home-tile home-tile-around"[^>]*onclick="openHomeAround\(\)"/.test(HTML));

ok('the sub-page exists', /id="homeAroundPage"/.test(HTML));
ok('the module host exists', /id="nexaAroundRoot"/.test(HTML));
ok('the back button is wired', /onclick="closeHomeAround\(\)"/.test(HTML));

ok('both scripts are loaded, core first', (() => {
  // Match the SCRIPT TAGS: the bare filename also appears in markup comments,
  // and indexOf on the raw name would compare against a comment instead.
  const core = HTML.indexOf('<script src="nexa-around-core.js">');
  const main = HTML.indexOf('<script src="nexa-around.js">');
  return core > 0 && main > 0 && core < main;
})());

ok('the stylesheet is loaded', /nexa-around\.css/.test(HTML));

ok('openHomeAround closes the sibling feeds',
  (() => {
    const i = APP.indexOf('function openHomeAround()');
    const body = APP.slice(i, APP.indexOf('function closeHomeAround()'));
    return /closeSiblingHomeSubPage\('homeAroundPage'\)/.test(body) &&
      /closeHomeVideos\(\)/.test(body) && /closeHomeMoments\(\)/.test(body);
  })());

ok('leaving the Home tab tears it down', (() => {
  const i = APP.indexOf("if (tabName !== 'stories') closeHomeVideos();");
  return APP.slice(i, i + 240).includes('closeHomeAround');
})());

ok('the sibling teardown knows about the new page',
  /'homeVideosPage', 'homeMomentsPage', 'homeAroundPage'/.test(APP));

ok('the module exposes what the markup calls', (() => {
  const api = UI.slice(UI.indexOf('window.NexaAround = {'));
  return ['open', 'close', 'setTab', 'refresh', 'toggleVisible', 'useLocation',
    'manualArea', 'pickArea', 'back', 'openPerson', 'openVenue', 'addVenue']
    .every(fn => new RegExp('\\b' + fn + '[,:]').test(api));
})());

ok('every inline onclick target exists on the module', (() => {
  const calls = [...UI.matchAll(/NexaAround\.([a-zA-Z]+)\(/g)].map(m => m[1]);
  const api = UI.slice(UI.indexOf('window.NexaAround = {'));
  return calls.every(fn => new RegExp('\\b' + fn + '[,:]').test(api));
})());

ok('the service worker caches the new assets', (() => {
  return SW.includes('/nexa-around.js') && SW.includes('/nexa-around.css') &&
    SW.includes('/nexa-around-core.js');
})());

ok('the cache name was bumped for this release', /nexa-v34-around-you/.test(SW));

// ── 5. the UI itself ────────────────────────────────────────────────────
section('5. Round profile bubbles, not map pins');

ok('people are circular faces', /\.na-face[^}]*border-radius:\s*50%/s.test(CSS));
ok('bubbles are absolutely placed by ring position',
  /\.na-bubble[^}]*position:\s*absolute/s.test(CSS));
ok('there are three distance rings', /\.na-ring-1/.test(CSS) && /\.na-ring-2/.test(CSS) && /\.na-ring-3/.test(CSS));
ok('nearer bands are visually stronger', /\.na-ring-very-near \.na-face/.test(CSS));
ok('initials are the fallback when there is no photo',
  /na-initials/.test(UI) && /const initials = \(name\)/.test(UI));
ok('photos are sanitized before hitting the DOM',
  /safeMediaUrl/.test(UI) && /const safePic = \(u\)/.test(UI));
ok('no map tiles or map SDK are pulled in',
  !/leaflet|mapbox|google\.maps|tile\.openstreetmap/i.test(UI + CORE + HTML));
ok('no backdrop-filter on the panel (Android scroll cost)',
  // Match DECLARATIONS only: the file header explains why blur is absent, and
  // that prose must not be mistaken for a rule.
  !/backdrop-filter\s*:/.test(CSS));
ok('reduced motion is respected', /prefers-reduced-motion/.test(CSS));
ok('the native WebView kills the animating sweep', /html\.nexa-native \.na-sweep/.test(CSS));

console.log('\n' + (failed
  ? '\u2717 FAILED \u2014 ' + passed + ' passed, ' + failed + ' failed'
  : '\u2713 PASSED \u2014 ' + passed + ' passed, ' + failed + ' failed'));
process.exit(failed ? 1 : 0);
