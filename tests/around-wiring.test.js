/* Around You — wiring + the rules that must not silently regress.
 *
 * Two things this file defends:
 *   1. LOCATION ONLY. There must be no place picker and no city table. The
 *      feature works from the device fix or not at all.
 *   2. ZERO EXTRA READS. No listener, no timer, no query in the people path.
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
const SW = read('firebase-messaging-sw.js');

let pass = 0, fail = 0;
const ok = (n, c, d) => {
  if (c) { pass++; console.log('  \u2713 ' + n); }
  else { fail++; console.log('  \u2717 ' + n + (d !== undefined ? '   >> ' + d : '')); }
};
const section = (t) => console.log('\n' + t);

// ── 1. location only ────────────────────────────────────────────────────
section('1. It is driven by location, with no place picker');
ok('there is no manual area picker', !/manualArea|pickArea|AREA_LIST/.test(UI));
ok('there is no hardcoded city table',
  !/Lagos|Abuja|Nairobi|Johannesburg/.test(UI + CORE));
ok('location comes from the device', /navigator\.geolocation\.getCurrentPosition/.test(UI));
ok('a denied permission is explained, not bypassed',
  /Location is blocked/.test(UI) && !/pick your area/i.test(UI));
ok('it offers a retry after a failure', /function retry/.test(UI) && /Try again/.test(UI));
ok('it handles devices with no geolocation', /navigator\.geolocation\)/.test(UI) &&
  /does not support location/.test(UI));

// ── 2. the Settings switch ──────────────────────────────────────────────
section('2. The user can switch it off from Settings');
ok('a Settings row exists', /id="aroundToggleRow"/.test(HTML));
ok('it lives in the Settings ROOT list (visible without scrolling into a sub-page)',
  (() => {
    const root = HTML.indexOf('id="settingsRoot"');
    const row = HTML.indexOf('id="aroundToggleRow"');
    const privacy = HTML.indexOf('id="subpagePrivacy"');
    return root > 0 && row > root && (privacy < 0 || row < privacy);
  })());
ok('the note explains the privacy promise right there',
  /Only a rough area is shared/.test(HTML));
ok('the row is a real toggle', /onclick="toggleAroundYou\(\)"/.test(HTML));
ok('the toggle drives the module', /window\.NexaAround\.setEnabled/.test(APP));
ok('the row reflects the real module state',
  /window\.NexaAround\.isEnabled\(\)/.test(APP));
ok('the row text changes with the state',
  /not visible to anyone/.test(APP) && /rough area/.test(APP));
ok('the state is synced at boot', /syncAroundSettingsRow\(\);/.test(APP));
ok('turning it off forgets the area', (() => {
  const i = UI.indexOf('function setEnabled');
  const body = UI.slice(i, UI.indexOf('function retry'));
  return /state\.myCell = ''/.test(body) && /KEY_CELL/.test(body);
})());
ok('turning it off hides you on the server too', (() => {
  const i = UI.indexOf('function setEnabled');
  const body = UI.slice(i, UI.indexOf('function retry'));
  return /publish\(false\)/.test(body);
})());
/* Regression: hiding the tile while the feature was off made it undiscoverable
   (the feature is off by default, so nobody ever saw the entry point). */
ok('the Home entry point is ALWAYS visible, even while off',
  /homeAroundSection/.test(APP) && /style\.display = ''/.test(APP) &&
  !/style\.display = on \?/.test(APP));

// ── 3. quota ────────────────────────────────────────────────────────────
section('3. It cannot quietly start costing reads');
ok('the module opens no Firestore listener',
  !/\.onSnapshot\s*\(/.test(UI) && !/\.onSnapshot\s*\(/.test(CORE));
ok('the module owns no timer', !/setInterval/.test(UI));
ok('people come from caches the app already keeps',
  /window\.allUsersData/.test(UI) && /window\.userPresenceCache/.test(UI));
ok('the people query cannot fetch (data is passed in)',
  (() => {
    const i = CORE.indexOf('function peopleNear');
    const body = CORE.slice(i, CORE.indexOf('function nearbySummary'));
    return !/db\.|collection\(|\.get\(/.test(body);
  })());
ok('the presence poll drives repaints', (() => {
  const i = APP.indexOf('window.NexaAround.onPresenceTick');
  return i > 0 && APP.slice(Math.max(0, i - 900), i).includes('userPresenceCache[doc.id] = pdata');
})());
ok('no second collection was invented for locations',
  !/collection\('locations'\)|collection\('venues'\)/.test(UI));

// ── 4. privacy ──────────────────────────────────────────────────────────
section('4. No coordinate ever leaves the device');
ok('only a snapped cell is written', /areaCell: on \? state\.myCell : null/.test(UI));
ok('no lat/lng is ever written to Firestore', (() => {
  const writes = UI.match(/\.set\(\{[\s\S]{0,260}?\}, \{ merge: true \}\)/g) || [];
  return writes.length >= 2 && writes.every((w) => !/\blat\b\s*:|\blng\b\s*:/.test(w));
})());
ok('the presence write does not touch heartbeat-owned fields', (() => {
  const i = UI.indexOf('async function publish');
  // Strip comments: the code comment names those fields to explain why it must
  // not write them, and that prose must not be read as a write.
  const body = UI.slice(i, UI.indexOf('// ── location'))
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');
  return !/lastSeen|online\s*:|status\s*:/.test(body);
})());
ok('visibility expires', /VISIBLE_MS = 8 \* 60 \* 60 \* 1000/.test(CORE));
ok('the UI states the promise', /Never your exact position|never an address/.test(UI));
ok('connections-only by default', /onlyConnections !== false/.test(CORE) &&
  /onlyConnections: true/.test(UI));
ok('geolocation is not requested on open',
  !/getCurrentPosition/.test(UI.slice(0, UI.indexOf('function locate'))));

// ── 5. wiring ───────────────────────────────────────────────────────────
section('5. Everything is connected');
ok('the Home tile exists', /class="home-tile home-tile-around"[^>]*onclick="openHomeAround\(\)"/.test(HTML));
ok('the sub-page exists', /id="homeAroundPage"/.test(HTML));
ok('the host exists', /id="nexaAroundRoot"/.test(HTML));
ok('the host has a flex parent (the v1 collapse fix)', /id="aroundView"/.test(HTML) &&
  /#aroundView \{[\s\S]{0,120}display: flex/.test(CSS));
ok('the back button is wired', /onclick="closeHomeAround\(\)"/.test(HTML));
ok('scripts load core first', (() => {
  const a = HTML.indexOf('<script src="nexa-around-core.js">');
  const b = HTML.indexOf('<script src="nexa-around.js">');
  return a > 0 && b > 0 && a < b;
})());
ok('the stylesheet is loaded', /nexa-around\.css/.test(HTML));
ok('the opener closes sibling feeds',
  (() => {
    const i = APP.indexOf('function openHomeAround()');
    const body = APP.slice(i, APP.indexOf('function closeHomeAround()'));
    return /closeSiblingHomeSubPage\('homeAroundPage'\)/.test(body) &&
      /closeHomeVideos\(\)/.test(body) && /closeHomeMoments\(\)/.test(body);
  })());
ok('leaving the Home tab tears it down',
  APP.includes("if (tabName !== 'stories' && typeof closeHomeAround === 'function') closeHomeAround();"));
ok('sibling teardown knows the page', /'homeAroundPage'/.test(APP));
ok('the service worker caches the assets',
  SW.includes('/nexa-around.js') && SW.includes('/nexa-around.css') &&
  SW.includes('/nexa-around-core.js'));
ok('the cache name is versioned', /CACHE_NAME = 'nexa-v\d+-[a-z0-9-]+'/.test(SW));
ok('every inline onclick target exists on the module', (() => {
  const calls = [...UI.matchAll(/NexaAround\.([a-zA-Z]+)\(/g)].map((m) => m[1]);
  const api = UI.slice(UI.indexOf('window.NexaAround = {'));
  return calls.every((fn) => new RegExp('\\b' + fn + '[,:]').test(api));
})());

// ── 6. the unique visual ────────────────────────────────────────────────
section('6. Round profile bubbles on a radar, not a map');
ok('people are circular', /\.ar-face \{[\s\S]{0,220}border-radius: 50%/.test(CSS));
ok('the radar is circular', /\.ar-radar \{[\s\S]{0,300}border-radius: 50%/.test(CSS));
ok('there are concentric rings', /\.ar-orbit/.test(CSS));
ok('there is a ping animation', /@keyframes arPing/.test(CSS));
ok('bubbles are absolutely positioned', /\.ar-bubble \{[\s\S]{0,160}position: absolute/.test(CSS));
ok('initials are the no-photo fallback', /ar-init/.test(UI) && /const initials/.test(UI));
ok('photos are sanitized', /safeMediaUrl/.test(UI) && /const safePic/.test(UI));
ok('no map SDK anywhere', !/leaflet|mapbox|google\.maps|openstreetmap/i.test(UI + CORE + HTML + CSS));

console.log('\n' + (fail ? '\u2717 FAILED \u2014 ' : '\u2713 PASSED \u2014 ') + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
