/* ── nexa-around.js — "Around You" ─────────────────────────────────────────
 *
 * Local discovery without the two things that make Snap Map expensive and
 * creepy:
 *
 *   no map tiles  — the radar is CSS. A map SDK is a megabyte of JS plus a
 *                   stream of tile requests; this is zero network for the
 *                   visualization itself.
 *   no live pin   — a person's position is snapped to a ~10km grid cell before
 *                   it is ever uploaded, so nobody's real coordinates exist
 *                   server-side. What you see is "how near", not "where".
 *
 * QUOTA CONTRACT (this is the whole point of the design):
 *   - People around you costs ZERO extra reads. The presence poll that already
 *     runs every 2 minutes returns every online user; we reuse that snapshot and
 *     only look at the coarse area cell on the cached user docs. No new
 *     listener, no second query.
 *   - Venues cost ONE query per session per area, bounded to 20 docs, on a
 *     `get()` (not a listener) with a 10-minute cache.
 *   - Area channels are derived from data already in memory. Zero reads.
 *
 * Everything below the "runtime" divider touches the DOM; everything above it is
 * pure and unit-tested in tests/around.test.js.
 */
(function () {
  'use strict';

  // ── grid geometry ───────────────────────────────────────────────────────
  /* A square degree grid, not a geohash. It is the same idea (a string cell key
     Firestore can index and we can query nine of at once) but ±1 on each axis
     is trivially correct, where geohash neighbours need the fragile
     base32-reflect algorithm for every edge case. */
  const VENUE_CELL_DEG = 0.02;   // ~2.2km — venue search grains
  const AREA_CELL_DEG = 0.09;    // ~10km  — a person's published granularity

  function clampLat(v) { return Math.max(-90, Math.min(90, v)); }
  function clampLng(v) {
    let x = Number(v) || 0;
    while (x > 180) x -= 360;
    while (x < -180) x += 360;
    return x;
  }

  /* Snap a coordinate DOWN onto the grid. This is the privacy primitive: the
     value returned here is the only thing that ever leaves the device, and it
     cannot be inverted to better than one cell. */
  function snapCell(v, deg) {
    return Math.floor((Number(v) || 0) / deg);
  }

  function cellKey(latIdx, lngIdx) { return latIdx + '_' + lngIdx; }

  /** The coarse cell key published on a user's presence doc. */
  function areaCellFor(lat, lng) {
    return cellKey(snapCell(clampLat(lat), AREA_CELL_DEG), snapCell(clampLng(lng), AREA_CELL_DEG));
  }

  /** The venue cells covering this location plus all eight neighbours. */
  function venueCellsAround(lat, lng) {
    const la = snapCell(clampLat(lat), VENUE_CELL_DEG);
    const ln = snapCell(clampLng(lng), VENUE_CELL_DEG);
    const out = [];
    for (let dLa = -1; dLa <= 1; dLa++) {
      for (let dLn = -1; dLn <= 1; dLn++) out.push(cellKey(la + dLa, ln + dLn));
    }
    return out;
  }

  /** Centre of a cell in degrees — what we measure distance against. */
  function cellCentre(key, deg) {
    const parts = String(key || '').split('_');
    const la = Number(parts[0]);
    const ln = Number(parts[1]);
    if (!isFinite(la) || !isFinite(ln)) return null;
    return { lat: (la + 0.5) * deg, lng: (ln + 0.5) * deg };
  }

  // ── distance ────────────────────────────────────────────────────────────
  const EARTH_R = 6371000;
  function distanceM(a, b) {
    if (!a || !b) return Infinity;
    const toRad = (d) => (d * Math.PI) / 180;
    const dLat = toRad(b.lat - a.lat);
    const dLng = toRad(b.lng - a.lng);
    const s = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) *
      Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(s)));
  }

  /* Distances here are cell-centre distances, so they are approximate to about
     half a cell. Reporting "1.4 km" from that would be false precision, so we
     deliberately bucket into the three bands the radar rings draw anyway. */
  function distanceBand(m) {
    if (m <= 1500) return 'very-near';
    if (m <= 6000) return 'near';
    return 'far';
  }

  function distanceLabel(m) {
    const band = distanceBand(m);
    if (band === 'very-near') return 'Just around here';
    if (band === 'near') return 'Close by';
    return 'Same area';
  }

  // ── stable layout ───────────────────────────────────────────────────────
  /* Each person must keep the SAME spot on the radar between renders. A random
     or index-based angle makes bubbles jump every repaint, which reads as a
     broken screen. Hashing the uid gives a fixed angle per person, so the map
     becomes something you learn rather than something that shuffles. */
  function hashAngle(uid) {
    const s = String(uid || '');
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return ((h >>> 0) % 3600) / 10; // 0..359.9
  }

  /* Place every person on one of three rings by distance band, spreading the
     angles inside a ring so two people never sit on top of each other. */
  function layoutBubbles(people) {
    const rings = { 'very-near': [], near: [], far: [] };
    (people || []).forEach((p) => rings[distanceBand(p.distance)] ?
      rings[distanceBand(p.distance)].push(p) : rings.far.push(p));

    const out = [];
    Object.keys(rings).forEach((band, ringIdx) => {
      const group = rings[band];
      if (!group.length) return;
      // Deterministic order so the spread is stable regardless of input order.
      group.sort((a, b) => String(a.uid) < String(b.uid) ? -1 : 1);
      const radiusPct = [26, 40, 47][ringIdx] || 47;
      group.forEach((p, i) => {
        const base = hashAngle(p.uid);
        const spread = group.length > 1 ? (i / group.length) * 360 : 0;
        const angle = (base * 0.25 + spread) % 360;
        const rad = (angle * Math.PI) / 180;
        out.push({
          uid: p.uid,
          ring: band,
          angle: Math.round(angle * 10) / 10,
          x: Math.round((50 + radiusPct * Math.cos(rad)) * 100) / 100,
          y: Math.round((50 + radiusPct * Math.sin(rad)) * 100) / 100
        });
      });
    });
    return out;
  }

  // ── visibility window ───────────────────────────────────────────────────
  const VISIBLE_MS = 2 * 60 * 60 * 1000; // 2 hours, then off by itself

  function visibilityRemainingMs(until) {
    const left = Number(until) - Date.now();
    return left > 0 ? left : 0;
  }

  function visibilityLabel(until) {
    const left = visibilityRemainingMs(until);
    if (!left) return 'Not visible';
    const mins = Math.ceil(left / 60000);
    if (mins <= 1) return 'Visible for <1 min';
    if (mins < 60) return 'Visible for ' + mins + ' min';
    return 'Visible for ' + Math.floor(mins / 60) + 'h';
  }

  // ── people from the cache (ZERO reads) ─────────────────────────────────
  /* Deliberately takes the already-loaded user docs and presence cache as
     arguments instead of querying. That keeps the "no extra reads" promise
     visible in the signature: there is nothing here that can hit the network. */
  function peopleAround(opts) {
    opts = opts || {};
    const users = opts.users || [];
    const presence = opts.presence || {};
    const me = opts.me || null;
    const myCell = opts.myCell || null;
    const onlyConnections = opts.onlyConnections !== false;
    const isConnected = typeof opts.isConnected === 'function' ? opts.isConnected : () => true;
    const isOnline = typeof opts.isOnline === 'function' ? opts.isOnline : () => false;

    if (!myCell) return [];
    const mine = cellCentre(myCell, AREA_CELL_DEG);
    const out = [];

    users.forEach((u) => {
      if (!u || !u.uid || !me || u.uid === me) return;
      // Opt-in only: if they never shared an area cell, they are not here.
      if (!u.areaCell) return;
      if (onlyConnections && !isConnected(u.uid)) return;

      /* Visibility EXPIRES, and the presence doc is the authority because it is
         refreshed on the poll. Going hidden clears `areaUntil` there at once, so
         the person disappears even before the users doc catches up. A stale
         `areaCell` alone must never keep someone discoverable. */
      /* The presence doc is authoritative whenever it exists: it is the one
         refreshed on the poll, so going hidden clears it there immediately.
         Anything in it that is not a future timestamp means "hidden", even if
         the users doc still carries a stale areaCell. Only when there is no
         presence doc at all do we fall back to areaAt + the window. */
      const pdata = presence[u.uid];
      let expiring = 0;
      if (pdata) {
        expiring = typeof pdata.areaUntil === 'number' ? pdata.areaUntil : 0;
      } else if (Number(u.areaAt) > 0) {
        expiring = Number(u.areaAt) + VISIBLE_MS;
      }
      if (expiring <= Date.now()) return;

      const theirs = cellCentre(u.areaCell, AREA_CELL_DEG);
      if (!theirs) return;
      const dist = distanceM(mine, theirs);
      // One cell is the whole visibility radius; further cells are not "around".
      if (dist > AREA_CELL_DEG * 111000 * 1.8) return;

      out.push({
        uid: u.uid,
        name: u.displayName || u.name || 'Someone',
        photo: u.photoURL || u.photo || '',
        areaCell: u.areaCell,
        distance: dist,
        band: distanceBand(dist),
        online: !!(pdata && isOnline(pdata))
      });
    });

    out.sort((a, b) => (b.online - a.online) || (a.distance - b.distance));
    return out;
  }

  // ── area naming ─────────────────────────────────────────────────────────
  /* Venue docs can carry a human area name ("Yaba, Lagos"). If a nearby venue
     knows one, use it — that is free, since those docs were already fetched. */
  function areaNameFromVenues(venues) {
    const counts = {};
    (venues || []).forEach((v) => {
      const a = v && String(v.area || '').trim();
      if (!a) return;
      counts[a] = (counts[a] || 0) + 1;
    });
    let best = '';
    let bestN = 0;
    Object.keys(counts).forEach((k) => {
      if (counts[k] > bestN) { best = k; bestN = counts[k]; }
    });
    return best;
  }

  const PURE = {
    VENUE_CELL_DEG, AREA_CELL_DEG, VISIBLE_MS,
    areaCellFor, venueCellsAround, cellCentre, snapCell, cellKey,
    distanceM, distanceBand, distanceLabel,
    hashAngle, layoutBubbles,
    visibilityRemainingMs, visibilityLabel,
    peopleAround, areaNameFromVenues
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = PURE;
  if (typeof window !== 'undefined') window.NexaAroundCore = PURE;
})();
