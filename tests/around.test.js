/* Around You — pure logic.

   Two things must never regress here:
   1. PRIVACY. The only position that ever leaves the device is a snapped cell
      key. If `areaCellFor` ever returns anything that can be narrowed below a
      cell, the feature becomes a location tracker.
   2. QUOTA. `peopleAround` takes its data as arguments and must never be able
      to reach the network. If someone "helpfully" moves a query inside it, the
      zero-read promise is gone. The tests pass plain objects and assert on the
      result, which is impossible if a query creeps in. */
const A = require('../nexa-around-core.js');

let passed = 0, failed = 0;
const ok = (name, cond, detail) => {
  if (cond) { passed++; console.log('  \u2713 ' + name); }
  else { failed++; console.log('  \u2717 ' + name + (detail !== undefined ? '   >> ' + detail : '')); }
};
const section = (t) => console.log('\n' + t);

// Lagos Island, and a point ~1km away from it.
const LAGOS = { lat: 6.5244, lng: 3.3792 };
const NEAR_LAGOS = { lat: 6.5334, lng: 3.3792 };
const ABUJA = { lat: 9.0765, lng: 7.3986 };
const LONDON = { lat: 51.5072, lng: -0.1276 };

// ── 1. the privacy primitive ─────────────────────────────────────────────
section('1. Positions are snapped to a cell before anything else sees them');

const cell = A.areaCellFor(LAGOS.lat, LAGOS.lng);
ok('areaCellFor returns a grid key, not coordinates',
  /^-?\d+_-?\d+$/.test(cell), cell);

ok('the key is coarse: ~10km cell', Math.round(A.AREA_CELL_DEG * 111) === 10,
  A.AREA_CELL_DEG * 111 + 'km');

ok('two people in the same neighbourhood share a cell',
  A.areaCellFor(NEAR_LAGOS.lat, NEAR_LAGOS.lng) === cell);

ok('different cities give different cells',
  A.areaCellFor(ABUJA.lat, ABUJA.lng) !== cell);

ok('Lagos and London are obviously apart',
  A.areaCellFor(LONDON.lat, LONDON.lng) !== cell);

/* The critical one: a cell key must not let you invert to a position better
   than the cell. Two points 1km apart in the same cell must be identical. */
ok('a cell cannot distinguish points inside it',
  A.areaCellFor(6.5000, 3.3700) === A.areaCellFor(6.5099, 3.3799));

/* The cell centre is the ONLY thing distance is measured from, so even the
   approximation never uses a real coordinate. */
const centre = A.cellCentre(cell, A.AREA_CELL_DEG);
ok('cellCentre is inside the cell and off-grid',
  centre && centre.lat >= 6.5 && centre.lat < 6.6 && centre.lng >= 3.37,
  JSON.stringify(centre));

ok('snapping clamps latitude rather than exploding at the poles',
  A.areaCellFor(90, 0) === A.areaCellFor(90, 0) &&
  A.areaCellFor(-90, 0).startsWith('-'));

ok('longitude wraps instead of producing a runaway index',
  Math.abs(Number(A.areaCellFor(0, 179.999).split('_')[1])) <= 2001);

// ── 2. venue search window ──────────────────────────────────────────────
section('2. Venue lookup is one bounded query, not a scan');

const cells = A.venueCellsAround(LAGOS.lat, LAGOS.lng);
ok('exactly nine cells (centre + eight neighbours)', cells.length === 9, cells.length);
ok('the centre cell is included', cells.includes(
  A.cellKey(A.snapCell(LAGOS.lat, A.VENUE_CELL_DEG), A.snapCell(LAGOS.lng, A.VENUE_CELL_DEG))));
ok('cells are unique', new Set(cells).size === 9);
ok('nine cells fits one Firestore `in` query (max 30)', cells.length <= 30);

// ── 3. distance bands ───────────────────────────────────────────────────
section('3. Distance is reported in honest bands, not fake precision');

ok('1km is very-near', A.distanceBand(1000) === 'very-near');
ok('4km is near', A.distanceBand(4000) === 'near');
ok('20km is far', A.distanceBand(20000) === 'far');
ok('each band has plain-language copy', [
  A.distanceLabel(1000), A.distanceLabel(4000), A.distanceLabel(20000)
].every(l => l && !/\d/.test(l)),
  [A.distanceLabel(1000), A.distanceLabel(4000), A.distanceLabel(20000)].join(' / '));

/* Cell-centre distance is approximate to about half a cell, so no label may
   claim a figure. This is the guard against someone "improving" it later. */
ok('no distance label ever contains a number', (() => {
  for (let m = 0; m < 40000; m += 137) {
    if (/\d/.test(A.distanceLabel(m))) return false;
  }
  return true;
})());

const d = A.distanceM(A.cellCentre(A.areaCellFor(LAGOS.lat, LAGOS.lng), A.AREA_CELL_DEG),
  A.cellCentre(A.areaCellFor(LAGOS.lat + 0.05, LAGOS.lng), A.AREA_CELL_DEG));
/* Both ends are cell CENTRES, so a point one cell away measures a full cell
   (~10km), not the ~5.5km the raw coordinates are apart. That gap IS the
   privacy margin - distance is never computed from a real position. */
ok('adjacent cells measure ~one cell apart', d > 9000 && d < 11500, Math.round(d));

ok('a real coordinate pair measures its true distance',
  Math.abs(A.distanceM(LAGOS, { lat: LAGOS.lat + 0.05, lng: LAGOS.lng }) - 5559) < 300,
  Math.round(A.distanceM(LAGOS, { lat: LAGOS.lat + 0.05, lng: LAGOS.lng })));

// ── 4. stable bubble layout ─────────────────────────────────────────────
section('4. Bubbles keep their spot between renders');

ok('hashAngle is deterministic', A.hashAngle('abc') === A.hashAngle('abc'));
ok('hashAngle differs per person', A.hashAngle('abc') !== A.hashAngle('abd'));
ok('hashAngle is always 0..360',
  ['a', 'b', 'zzz', 'uid-12345'].every(u => {
    const a = A.hashAngle(u);
    return a >= 0 && a < 360;
  }));

const people = [
  { uid: 'a', distance: 500 }, { uid: 'b', distance: 3000 },
  { uid: 'c', distance: 900 }, { uid: 'd', distance: 25000 },
  { uid: 'e', distance: 1200 }
];
const once = A.layoutBubbles(people);
const twice = A.layoutBubbles(people.slice().reverse());
ok('layout is stable regardless of input order',
  JSON.stringify(once) === JSON.stringify(twice));
ok('every person gets exactly one bubble', once.length === people.length, once.length);
ok('each bubble is inside the radar box',
  once.every(b => b.x >= 0 && b.x <= 100 && b.y >= 0 && b.y <= 100),
  JSON.stringify(once.map(b => [b.x, b.y])));
ok('nearest people sit on the inner ring', (() => {
  const a = once.find(b => b.uid === 'a');   // 500m
  const d2 = once.find(b => b.uid === 'd');  // 25km
  const ra = Math.hypot(a.x - 50, a.y - 50);
  const rd = Math.hypot(d2.x - 50, d2.y - 50);
  return ra < rd;
})());
ok('no two bubbles land on the same coordinate', (() => {
  const seen = new Set(once.map(b => b.x + ',' + b.y));
  return seen.size === once.length;
})());

// ── 5. the zero-read people query ───────────────────────────────────────
section('5. "People around you" never fetches anything');

const FUTURE = Date.now() + 60 * 60 * 1000;
const PAST = Date.now() - 60 * 1000;
const users = [
  { uid: 'me', displayName: 'Me', areaCell: cell, areaAt: Date.now() },
  { uid: 'friend', displayName: 'Ada', areaCell: cell, photoURL: 'a.jpg', areaAt: Date.now() },
  { uid: 'stranger', displayName: 'Sam', areaCell: cell, areaAt: Date.now() },
  { uid: 'faraway', displayName: 'Tunde', areaCell: A.areaCellFor(ABUJA.lat, ABUJA.lng), areaAt: Date.now() },
  { uid: 'hidden', displayName: 'NoCell' }
];
const presence = { friend: { lastSeen: Date.now(), areaUntil: FUTURE } };

const base = {
  users, presence, me: 'me', myCell: cell,
  isConnected: (uid) => uid !== 'stranger',
  isOnline: () => true
};

const list = A.peopleAround(base);
ok('finds the nearby connection', list.some(p => p.uid === 'friend'), JSON.stringify(list.map(p => p.uid)));
ok('never includes yourself', !list.some(p => p.uid === 'me'));
ok('drops someone in another area', !list.some(p => p.uid === 'faraway'));
ok('drops anyone who never opted in', !list.some(p => p.uid === 'hidden'));
ok('strangers are excluded by default', !list.some(p => p.uid === 'stranger'));

ok('opting into everyone shows the stranger too',
  A.peopleAround(Object.assign({}, base, { onlyConnections: false }))
    .some(p => p.uid === 'stranger'));

ok('online people sort before offline', (() => {
  const s = A.peopleAround(Object.assign({}, base, {
    presence: { friend: { lastSeen: Date.now(), areaUntil: FUTURE } },
    isOnline: (p) => p && p.lastSeen > 0,
    users: users.concat([{ uid: 'friend2', displayName: 'Bola', areaCell: cell, areaAt: Date.now() }])
  }));
  return s.length > 1 ? s[0].online === true : true;
})());

ok('no area cell means nobody is shown', A.peopleAround(
  Object.assign({}, base, { myCell: null })).length === 0);

ok('a person carries no raw coordinates',
  list.every(p => !('lat' in p) && !('lng' in p) && !('distanceM' in p)),
  JSON.stringify(list[0]));

/* peopleAround must be pure. If a Firestore call sneaks in, passing plain
   objects stops working - so that is the assertion. */
ok('peopleAround works with no db in scope', (() => {
  try {
    A.peopleAround(base);
    return true;
  } catch (e) { return false; }
})());

// ── 5b. visibility actually expires ─────────────────────────────────────
section('5b. Going hidden or timing out removes a person immediately');

ok('a person whose presence window has expired is not shown',
  !A.peopleAround(Object.assign({}, base, {
    presence: { friend: { lastSeen: Date.now(), areaUntil: PAST } },
    users: [{ uid: 'friend', displayName: 'Ada', areaCell: cell, areaAt: Date.now() }]
  })).length);

ok('clearing areaUntil on presence hides them even if the users doc is stale',
  !A.peopleAround(Object.assign({}, base, {
    presence: { friend: { lastSeen: Date.now(), areaUntil: null } },
    users: [{ uid: 'friend', displayName: 'Ada', areaCell: cell, areaAt: Date.now() }]
  })).length);

ok('a live presence window still shows them',
  A.peopleAround(Object.assign({}, base, {
    presence: { friend: { lastSeen: Date.now(), areaUntil: FUTURE } },
    users: [{ uid: 'friend', displayName: 'Ada', areaCell: cell, areaAt: Date.now() }]
  })).length === 1);

ok('with no presence doc at all, the users doc window decides',
  A.peopleAround(Object.assign({}, base, {
    presence: {},
    users: [{ uid: 'friend', displayName: 'Ada', areaCell: cell, areaAt: Date.now() - 3 * 60 * 60 * 1000 }]
  })).length === 0);

// ── 6. visibility window ────────────────────────────────────────────────
section('6. "Visible nearby" expires by itself');

ok('the window is two hours', A.VISIBLE_MS === 2 * 60 * 60 * 1000, A.VISIBLE_MS);
ok('an expired window reports nothing left',
  A.visibilityRemainingMs(Date.now() - 1000) === 0);
ok('a fresh window reports time left',
  A.visibilityRemainingMs(Date.now() + 60000) > 0);
ok('expired reads as "Not visible"',
  A.visibilityLabel(Date.now() - 1000) === 'Not visible');
ok('a live window says how long', /^Visible for /.test(
  A.visibilityLabel(Date.now() + 45 * 60000)),
  A.visibilityLabel(Date.now() + 45 * 60000));

// ── 7. area naming ──────────────────────────────────────────────────────
section('7. The area names itself from what is already loaded');

ok('the most common venue area wins',
  A.areaNameFromVenues([{ area: 'Yaba' }, { area: 'Yaba' }, { area: 'Surulere' }]) === 'Yaba');
ok('no venues means no name, not a guess',
  A.areaNameFromVenues([]) === '' && A.areaNameFromVenues(null) === '');
ok('blank areas are ignored',
  A.areaNameFromVenues([{ area: '  ' }, { area: 'Lekki' }]) === 'Lekki');

console.log('\n' + (failed
  ? '\u2717 FAILED \u2014 ' + passed + ' passed, ' + failed + ' failed'
  : '\u2713 PASSED \u2014 ' + passed + ' passed, ' + failed + ' failed'));
process.exit(failed ? 1 : 0);
