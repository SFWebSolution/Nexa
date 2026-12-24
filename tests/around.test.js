/* Around You — geometry, privacy, quota.
 *
 * The invariants that matter:
 *   PRIVACY - a position is never represented, only a ~1.1km cell.
 *   QUOTA   - peopleNear() takes its data as arguments, so it cannot fetch.
 *   HONESTY - the distance shown is computed from cell centres, and is only
 *             claimed to the precision that makes true.
 */
const A = require('../nexa-around-core.js');

let pass = 0, fail = 0;
const ok = (n, c, d) => {
  if (c) { pass++; console.log('  \u2713 ' + n); }
  else { fail++; console.log('  \u2717 ' + n + (d !== undefined ? '   >> ' + d : '')); }
};
const section = (t) => console.log('\n' + t);

const LAGOS = { lat: 6.5244, lng: 3.3792 };
const ABUJA = { lat: 9.0765, lng: 7.3986 };
const LONDON = { lat: 51.5072, lng: -0.1276 };

// ── 1. cells are the privacy primitive ──────────────────────────────────
section('1. A position becomes a cell and nothing else');
const cell = A.cellFor(LAGOS.lat, LAGOS.lng);
ok('cellFor returns a grid key, not coordinates', /^-?\d+_-?\d+$/.test(cell), cell);
ok('the cell is about a kilometre', Math.round(A.CELL_DEG * 111) === 1, A.CELL_DEG * 111 + 'km');
ok('two points 300m apart share a cell',
  A.cellFor(6.5244, 3.3792) === A.cellFor(6.5271, 3.3792));
ok('different cities are different cells',
  A.cellFor(LAGOS.lat, LAGOS.lng) !== A.cellFor(ABUJA.lat, ABUJA.lng) &&
  A.cellFor(LAGOS.lat, LAGOS.lng) !== A.cellFor(LONDON.lat, LONDON.lng));
ok('the key cannot be inverted to a position',
  A.cellFor(6.5000, 3.3700) === A.cellFor(6.5099, 3.3799));
ok('latitude clamps at the poles', A.cellFor(90, 0) === A.cellFor(90, 0) &&
  A.cellFor(-90, 0).startsWith('-'));
ok('longitude wraps instead of running away',
  Math.abs(Number(A.cellFor(0, 179.999).split('_')[1])) <= 18000);
ok('cellCentre lands inside its own cell', (() => {
  const c = A.cellCentre(cell);
  return A.cellFor(c.lat, c.lng) === cell;
})());
ok('a bad key yields null, not a crash', A.cellCentre('garbage') === null);

// ── 2. distance is honest ───────────────────────────────────────────────
section('2. Distance is real, and only as precise as the data');
ok('same cell is 0km', A.distanceBetweenCells(cell, cell) === 0);
ok('Lagos to Abuja is ~530km',
  Math.abs(A.distanceBetweenCells(cell, A.cellFor(ABUJA.lat, ABUJA.lng)) - 530) < 40,
  Math.round(A.distanceBetweenCells(cell, A.cellFor(ABUJA.lat, ABUJA.lng))));
ok('metres under 1km', A.distanceLabel(0.4) === '400 m', A.distanceLabel(0.4));
ok('one decimal under 10km', A.distanceLabel(1.4) === '1.4 km', A.distanceLabel(1.4));
ok('whole km beyond that', A.distanceLabel(12.4) === '12 km', A.distanceLabel(12.4));
ok('very close reads as words', A.distanceLabel(0.05) === 'Right here');
ok('an impossible distance does not print "Infinity"', A.distanceLabel(Infinity) === '');

ok('the radar radius grows with distance and stays in range', (() => {
  let prev = -1;
  for (const km of [0, 0.5, 1, 3, 8, 15, 25, 60]) {
    const f = A.radiusFraction(km);
    if (f < 0 || f > 1) return false;
    if (km <= 25 && f < prev) return false;
    prev = f;
  }
  return true;
})());

// ── 3. stable, non-overlapping layout ───────────────────────────────────
section('3. Bubbles never shuffle and never stack');
ok('angle is deterministic', A.hashAngle('abc') === A.hashAngle('abc'));
ok('angle differs per person', A.hashAngle('abc') !== A.hashAngle('abd'));
ok('angle is always 0..360',
  ['a', 'zz', 'uid-9', '', 'x'.repeat(40)].every((u) => {
    const a = A.hashAngle(u); return a >= 0 && a < 360;
  }));

const crowd = Array.from({ length: 8 }, (_, i) => ({ uid: 'u' + i, km: 0.4, areaCell: cell }));
const placed = A.placePeople(crowd);
ok('everyone is placed', placed.length === 8);
ok('all inside the radar box',
  placed.every((p) => p.x > 0 && p.x < 100 && p.y > 0 && p.y < 100),
  JSON.stringify(placed.map((p) => [p.x, p.y])));

ok('eight people in ONE cell still do not overlap', (() => {
  let min = Infinity;
  for (let i = 0; i < placed.length; i++) {
    for (let j = i + 1; j < placed.length; j++) {
      min = Math.min(min, Math.hypot(placed[i].x - placed[j].x, placed[i].y - placed[j].y));
    }
  }
  // A bubble is ~19% wide, so anything under ~8% would visibly collide.
  return min > 8;
})());

ok('layout is identical regardless of input order', (() => {
  const a = JSON.stringify(A.placePeople(crowd));
  const b = JSON.stringify(A.placePeople(crowd.slice().reverse()));
  return a === b;
})());

ok('nearer people sit nearer the centre', (() => {
  const p = A.placePeople([
    { uid: 'near', km: 0.2, areaCell: 'a' },
    { uid: 'far', km: 20, areaCell: 'b' }
  ]);
  const n = p.find((x) => x.uid === 'near');
  const f = p.find((x) => x.uid === 'far');
  return Math.hypot(n.x - 50, n.y - 50) < Math.hypot(f.x - 50, f.y - 50);
})());

// ── 4. the zero-read query ──────────────────────────────────────────────
section('4. "Who is nearby" costs zero reads');
const FUTURE = Date.now() + 60 * 60 * 1000;
const PAST = Date.now() - 60 * 1000;

const users = [
  { uid: 'me', displayName: 'Me', areaCell: cell, areaAt: Date.now() },
  { uid: 'near', displayName: 'Ada Obi', areaCell: cell, photoURL: 'a.jpg', areaAt: Date.now() },
  { uid: 'stranger', displayName: 'Sam', areaCell: cell, areaAt: Date.now() },
  { uid: 'far', displayName: 'Tunde', areaCell: A.cellFor(ABUJA.lat, ABUJA.lng), areaAt: Date.now() },
  { uid: 'nocell', displayName: 'Ghost' }
];
const base = {
  users,
  presence: {
    near: { lastSeen: Date.now(), areaUntil: FUTURE },
    far: { lastSeen: Date.now(), areaUntil: FUTURE }
  },
  me: 'me',
  myCell: cell,
  isConnected: (uid) => uid !== 'stranger',
  isOnline: () => true
};

const found = A.peopleNear(base);
ok('finds the nearby connection', found.some((p) => p.uid === 'near'), JSON.stringify(found.map((p) => p.uid)));
ok('excludes yourself', !found.some((p) => p.uid === 'me'));
ok('excludes someone 500km away', !found.some((p) => p.uid === 'far'));
ok('excludes anyone with no cell', !found.some((p) => p.uid === 'nocell'));
ok('excludes strangers by default', !found.some((p) => p.uid === 'stranger'));
ok('opting into everyone includes the stranger',
  A.peopleNear(Object.assign({}, base, { onlyConnections: false })).some((p) => p.uid === 'stranger'));
ok('no cell of my own means nobody is nearby', A.peopleNear(Object.assign({}, base, { myCell: '' })).length === 0);
ok('a person carries no raw coordinate',
  found.every((p) => !('lat' in p) && !('lng' in p)), JSON.stringify(found[0]));
ok('each person carries a display distance', found.every((p) => typeof p.distance === 'string' && p.distance));

// ── 5. visibility expires, and off means off ────────────────────────────
section('5. Going off takes effect immediately');
ok('an expired window hides them',
  A.peopleNear(Object.assign({}, base, {
    presence: { near: { lastSeen: Date.now(), areaUntil: PAST } }
  })).length === 0);

ok('clearing areaUntil hides them even with a stale users doc',
  A.peopleNear(Object.assign({}, base, {
    presence: { near: { lastSeen: Date.now(), areaUntil: null } },
    users: [{ uid: 'near', displayName: 'Ada', areaCell: cell, areaAt: Date.now() }]
  })).length === 0);

ok('a live window still shows them',
  A.peopleNear(Object.assign({}, base, {
    presence: { near: { lastSeen: Date.now(), areaUntil: FUTURE } },
    users: [{ uid: 'near', displayName: 'Ada', areaCell: cell, areaAt: Date.now() }]
  })).length === 1);

ok('with no presence doc, the users-doc window decides', (() => {
  const live = A.peopleNear(Object.assign({}, base, {
    presence: {},
    users: [{ uid: 'near', displayName: 'Ada', areaCell: cell, areaAt: Date.now() }]
  }));
  const dead = A.peopleNear(Object.assign({}, base, {
    presence: {},
    users: [{ uid: 'near', displayName: 'Ada', areaCell: cell, areaAt: Date.now() - A.VISIBLE_MS - 60000 }]
  }));
  return live.length === 1 && dead.length === 0;
})());

ok('the window is 8 hours', A.VISIBLE_MS === 8 * 60 * 60 * 1000);
ok('a fresh window says how long is left', /left$/.test(A.visibilityLabel(FUTURE)), A.visibilityLabel(FUTURE));
ok('an expired window has no label', A.visibilityLabel(PAST) === '');
ok('isVisible is a clock comparison, not a flag',
  A.isVisible(FUTURE) === true && A.isVisible(PAST) === false && A.isVisible(null) === false);

// ── 6. summary ──────────────────────────────────────────────────────────
section('6. The summary counts buckets');
const sum = A.nearbySummary([{ km: 0.3 }, { km: 0.9 }, { km: 3 }, { km: 18 }]);
ok('here/close/area buckets', sum.here === 2 && sum.close === 1 && sum.area === 1, JSON.stringify(sum));
ok('empty list is all zeroes',
  JSON.stringify(A.nearbySummary([])) === JSON.stringify({ here: 0, close: 0, area: 0 }));

console.log('\n' + (fail ? '\u2717 FAILED \u2014 ' : '\u2713 PASSED \u2014 ') + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
