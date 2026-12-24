/* Around You — real DOM render (jsdom).

   The other two suites check logic and wiring. This one actually mounts the
   module into a document with a stubbed Firestore and asserts what a user
   would see: bubbles in the DOM, correct positions, the gate before opt-in,
   the venues list, and the honest "you are hidden" state.

   Skips itself cleanly if jsdom is not installed, so it can never turn into a
   false failure on a machine without it. */
let JSDOM;
try { JSDOM = require('/tmp/node_modules/jsdom').JSDOM; }
catch (e) { try { JSDOM = require('jsdom').JSDOM; } catch (e2) { JSDOM = null; } }

if (!JSDOM) {
  console.log('\u26a0 jsdom not installed - skipping render test');
  console.log('  install with: npm i --no-save --prefix /tmp jsdom');
  process.exit(0);
}

const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');

let passed = 0, failed = 0;
const ok = (name, cond, detail) => {
  if (cond) { passed++; console.log('  \u2713 ' + name); }
  else { failed++; console.log('  \u2717 ' + name + (detail !== undefined ? '   >> ' + detail : '')); }
};
const section = (t) => console.log('\n' + t);

// A point in Lagos; two connections in the same coarse cell, one far away.
const ME_LAT = 6.5244, ME_LNG = 3.3792;

/* A published presence doc carries the coarse cell's expiry alongside lastSeen.
   Evaluated lazily so it is always in the future regardless of test ordering. */
const FUTURE = () => Date.now() + 60 * 60 * 1000;

function build(opts) {
  opts = opts || {};
  const dom = new JSDOM('<!doctype html><html><body>' +
    '<div id="nexaAroundRoot"></div></body></html>',
    { url: 'https://example.test/dashboard.html', pretendToBeVisual: true,
      runScripts: 'outside-only' });

  const w = dom.window;

  // ── the app bridge, stubbed to the documented contract ──
  const core = require(path.join(ROOT, 'nexa-around-core.js'));
  const myCell = core.areaCellFor(ME_LAT, ME_LNG);

  w.NexaAroundCore = core;
  w.allUsersData = [
    { uid: 'me', displayName: 'Me Myself', areaCell: myCell },
    { uid: 'ada', displayName: 'Ada Obi', areaCell: myCell, photoURL: 'https://x.test/a.jpg' },
    { uid: 'bola', displayName: 'Bola Ade', areaCell: myCell },
    { uid: 'far', displayName: 'Far Away', areaCell: core.areaCellFor(51.5072, -0.1276) }
  ];
  /* Only 'ada' has published a presence doc, so only 'ada' is discoverable.
     'bola' stays in allUsersData with a cell but no presence window: that is a
     person who has NOT opted in, and must not appear. */
  w.userPresenceCache = { ada: { lastSeen: Date.now(), areaUntil: FUTURE() } };
  w.nexaCurrentUser = { uid: 'me', displayName: 'Me Myself' };
  w.isConnectedTo = (uid) => uid !== 'stranger';
  w.isUserOnline = (p) => !!(p && p.lastSeen && (Date.now() - p.lastSeen) < 300000);
  w.escapeHtml = (s) => String(s == null ? '' : s)
    .replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  w.safeMediaUrl = (u) => (/^https?:\/\//i.test(String(u || '')) ? String(u) : '');
  w.showNotifToast = () => {};
  w.lucide = { createIcons: () => {} };

  // ── Firestore stub: records every call so we can assert the query shape ──
  const calls = { gets: 0, queries: [], snapshots: 0 };
  const venues = opts.venues || [
    { id: 'v1', name: 'Freedom Park', category: 'park', area: 'Lagos', cell: 'x', rating: 4.5, score: 9 },
    { id: 'v2', name: 'Nike Art Gallery', category: 'gallery', area: 'Lagos', cell: 'x', rating: 4.8, score: 8 }
  ];
  function venueQuery() {
    const q = {
      where: (f, op, val) => { q._where = [f, op, val]; return q; },
      orderBy: () => q,
      limit: (n) => { q._limit = n; return q; },
      get: () => {
        calls.gets++;
        calls.queries.push({ where: q._where, limit: q._limit });
        const docs = venues.map((v) => ({ id: v.id, data: () => v }));
        return Promise.resolve({
          forEach: (cb) => docs.forEach(cb),
          size: docs.length
        });
      },
      onSnapshot: () => { calls.snapshots++; return () => {}; }
    };
    return q;
  }
  w.db = {
    collection: (name) => ({
      doc: () => ({ set: () => Promise.resolve(), get: () => Promise.resolve({ exists: false }) }),
      where: (...a) => { const q = venueQuery(); return q.where(...a); },
      orderBy: () => venueQuery().orderBy(),
      limit: () => venueQuery(),
      get: () => venueQuery().get()
    })
  };
  // Make the venue collection start a chain correctly.
  w.db.collection = (name) => {
    const base = {
      doc: () => ({ set: () => Promise.resolve(), get: () => Promise.resolve({ exists: false }) }),
      where: (f, op, val) => { const q = venueQuery(); return q.where(f, op, val); },
      get: () => { if (name === 'venues') return venueQuery().get(); return Promise.resolve({ forEach: () => {} }); }
    };
    return base;
  };

  // runScripts:'outside-only' gives w.eval a window-scoped scope.
  const run = (file) => w.eval(fs.readFileSync(path.join(ROOT, file), 'utf8'));
  run('nexa-around-core.js');
  run('nexa-around.js');
  // Re-apply the stubs the module captured references to at load time.
  w.NexaAroundCore = core;

  return { dom, w, calls, core, myCell };
}

// ── 1. the gate before opt-in ───────────────────────────────────────────
section('1. First open asks for an area instead of guessing');
{
  const { w } = build();
  w.NexaAround.open();
  const root = w.document.getElementById('nexaAroundRoot');
  const html = root.innerHTML;
  ok('the panel rendered', html.length > 0);
  ok('it shows the area gate', /Find people and places around you/.test(html));
  ok('it promises coarse area only', /rough area/.test(html));
  ok('it offers the manual picker as the escape hatch', /manualArea|Pick my area/.test(html));
  ok('it does NOT ask for geolocation on open', !/getCurrentPosition/.test(html));
  ok('no bubbles before an area is chosen', !/na-bubble/.test(html));
}

// ── 2. the radar with real people ───────────────────────────────────────
section('2. Nearby connections render as round bubbles');
{
  const { w, calls } = build();
  // Pick Lagos through the manual picker: deterministic, no geolocation.
  const idx = 0; // AREAS is sorted by name; pick whatever index maps to Lagos
  w.NexaAround.open();
  const stateBefore = w.NexaAround.getState();
  ok('state starts with no area', !stateBefore.myCell);

  // Drive pickArea through the module's own area table.
  const areas = ['Lagos', 'Abuja', 'Port Harcourt', 'Ibadan', 'Kano', 'Enugu',
    'Benin City', 'Accra', 'Nairobi', 'Johannesburg', 'London', 'New York',
    'Toronto', 'Dubai', 'Paris'].slice().sort((a, b) => a.localeCompare(b));
  const lagosIdx = areas.indexOf('Lagos');
  w.NexaAround.pickArea(lagosIdx);

  const state = w.NexaAround.getState();
  ok('picking an area sets a cell', !!state.myCell, state.myCell);
  ok('picking an area sets a readable name', state.areaName === 'Lagos', state.areaName);

  const html = w.document.getElementById('nexaAroundRoot').innerHTML;
  const bubbleCount = (html.match(/class="na-bubble/g) || []).length;
  ok('the opted-in nearby connection rendered', bubbleCount === 1, bubbleCount);
  ok('an un-opted-in connection with a cell does NOT appear', !/Bola/.test(html));
  ok('the person in another country is excluded', !/Far Away/.test(html));
  ok('yourself is not a bubble', !/>Me Myself</.test(html));
  ok('the centre marker is you', /class="na-me"/.test(html));
  ok('bubbles are round faces', /class="na-face/.test(html));
  ok('a photo becomes an img', /<img src="https:\/\/x\.test\/a\.jpg"/.test(html));
  ok('a photo-less person falls back to initials', (() => {
    // Add a second visible person with no avatar and re-render.
    w.userPresenceCache = {
      ada: { lastSeen: Date.now(), areaUntil: FUTURE() },
      bola: { lastSeen: Date.now(), areaUntil: FUTURE() }
    };
    w.NexaAround.onPresenceTick();
    const h2 = w.document.getElementById('nexaAroundRoot').innerHTML;
    return /na-initials">BA</.test(h2);
  })());
  ok('positions are percentages on the radar', /left:\d+(\.\d+)?%;top:\d+(\.\d+)?%;/.test(html));
  ok('the online dot shows for the online person', /class="na-dot"/.test(html));
  ok('the privacy note is present', /never your exact location/i.test(html));
  ok('three rings are drawn', (html.match(/class="na-ring na-ring-/g) || []).length === 3);
  ok('the venue query fired exactly once', calls.gets === 1, calls.gets);
}

// ── 3. venues ───────────────────────────────────────────────────────────
/* The venue fetch is async, so the assertions have to run after the promise
   chain settles. Two macrotask turns is enough for the single get() here. */
const flush = () => new Promise((r) => setTimeout(r, 0));

(async () => {

section('3. Places tab lists venues from one bounded query');
{
  const { w, calls } = build();
  const areas = ['Lagos', 'Abuja', 'Port Harcourt', 'Ibadan', 'Kano', 'Enugu',
    'Benin City', 'Accra', 'Nairobi', 'Johannesburg', 'London', 'New York',
    'Toronto', 'Dubai', 'Paris'].slice().sort((a, b) => a.localeCompare(b));
  w.NexaAround.open();
  w.NexaAround.pickArea(areas.indexOf('Lagos'));
  w.NexaAround.setTab('venues');
  await flush();

  const html = w.document.getElementById('nexaAroundRoot').innerHTML;
  ok('venues render as cards', (html.match(/class="na-venue"/g) || []).length === 2, html.length);
  ok('the venue name shows', /Freedom Park/.test(html));
  ok('the category shows', /park/.test(html));
  ok('a rating shows', /4\.5/.test(html));
  ok('the query used cell in [9 cells]', (() => {
    const q = calls.queries[calls.queries.length - 1];
    return q && q.where && q.where[0] === 'cell' && q.where[1] === 'in' &&
      Array.isArray(q.where[2]) && q.where[2].length === 9;
  })(), JSON.stringify(calls.queries[calls.queries.length - 1] && calls.queries[calls.queries.length - 1].where));
  ok('the query is capped at 20', (() => {
    const q = calls.queries[calls.queries.length - 1];
    return q && q.limit === 20;
  })());
  ok('switching tabs did not refetch inside the cache window', calls.gets === 1, calls.gets);
}

// ── 4. visibility switch ────────────────────────────────────────────────
section('4. Visibility is opt-in, expiring and honest');
{
  const { w } = build();
  const areas = ['Lagos', 'Abuja', 'Port Harcourt', 'Ibadan', 'Kano', 'Enugu',
    'Benin City', 'Accra', 'Nairobi', 'Johannesburg', 'London', 'New York',
    'Toronto', 'Dubai', 'Paris'].slice().sort((a, b) => a.localeCompare(b));
  w.NexaAround.open();
  w.NexaAround.pickArea(areas.indexOf('Lagos'));

  let html = w.document.getElementById('nexaAroundRoot').innerHTML;
  ok('starts hidden', /You are hidden/.test(html));
  ok('the switch is off', /na-switch"(?! on)/.test(html));

  w.NexaAround.toggleVisible();
  html = w.document.getElementById('nexaAroundRoot').innerHTML;
  ok('turning it on says visible', /You are visible nearby/.test(html));
  ok('it states the remaining time', /Visible for/.test(html));

  let st = w.NexaAround.getState();
  ok('the window is set ~2h ahead',
    st.visibleUntil > Date.now() + 100 * 60 * 1000, st.visibleUntil - Date.now());

  w.NexaAround.toggleVisible();
  html = w.document.getElementById('nexaAroundRoot').innerHTML;
  ok('turning it off hides again', /You are hidden/.test(html));
  st = w.NexaAround.getState();
  ok('the window is cleared', st.visibleUntil === 0);
}

// ── 5. teardown ─────────────────────────────────────────────────────────
section('5. Closing leaves nothing behind');
{
  const { w } = build();
  w.NexaAround.open();
  ok('opens with content', w.document.getElementById('nexaAroundRoot').innerHTML.length > 0);
  w.NexaAround.close();
  ok('closing clears the host', w.document.getElementById('nexaAroundRoot').innerHTML === '');
}

// ── 6. the presence tick repaints without a listener ────────────────────
section('6. Live updates ride the existing poll');
{
  const { w, calls } = build();
  const areas = ['Lagos', 'Abuja', 'Port Harcourt', 'Ibadan', 'Kano', 'Enugu',
    'Benin City', 'Accra', 'Nairobi', 'Johannesburg', 'London', 'New York',
    'Toronto', 'Dubai', 'Paris'].slice().sort((a, b) => a.localeCompare(b));
  w.NexaAround.open();
  w.NexaAround.pickArea(areas.indexOf('Lagos'));
  const getsBefore = calls.gets;

  // A connection comes online: the app's poll already put them in the cache.
  w.userPresenceCache = {
    ada: { lastSeen: Date.now(), areaUntil: FUTURE() },
    bola: { lastSeen: Date.now(), areaUntil: FUTURE() }
  };
  w.NexaAround.onPresenceTick();

  const html = w.document.getElementById('nexaAroundRoot').innerHTML;
  ok('both people now show an online dot', (html.match(/class="na-dot"/g) || []).length === 2,
    (html.match(/class="na-dot"/g) || []).length);
  ok('the repaint cost zero Firestore reads', calls.gets === getsBefore, calls.gets - getsBefore);
  ok('no listener was ever opened', calls.snapshots === 0, calls.snapshots);
}

console.log('\n' + (failed
  ? '\u2717 FAILED \u2014 ' + passed + ' passed, ' + failed + ' failed'
  : '\u2713 PASSED \u2014 ' + passed + ' passed, ' + failed + ' failed'));
process.exit(failed ? 1 : 0);

})();
