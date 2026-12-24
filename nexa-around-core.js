/* ── nexa-around-core.js — geometry, privacy and the zero-read query ───────
 *
 * Pure functions only. No DOM, no Firestore. Everything here is unit-tested in
 * tests/around.test.js, which is why the privacy rules can be asserted rather
 * than trusted.
 *
 * The privacy idea in one line: a position is never stored. It is snapped to a
 * grid cell, and everything downstream (distance, rings, labels) is computed
 * from the CELL, not from the coordinate.
 */
(function () {
  'use strict';

  /* ~1.1km cells. Coarse enough that a cell says "a neighbourhood", fine enough
     that "1.4 km away" is a truthful statement rather than a guess. The previous
     10km cell forced vague bands; 1.1km lets us show a real distance while still
     being far too coarse to locate a person. */
  const CELL_DEG = 0.01;
  const CELL_KM = 1.11;

  const VISIBLE_MS = 8 * 60 * 60 * 1000;   // 8h, then it lapses on its own
  const NEARBY_RADIUS_KM = 25;             // what "around you" means

  // ── cells ───────────────────────────────────────────────────────────────
  function clampLat(v) { return Math.max(-90, Math.min(90, Number(v) || 0)); }
  function clampLng(v) {
    let x = Number(v) || 0;
    while (x > 180) x -= 360;
    while (x < -180) x += 360;
    return x;
  }

  function snap(v, deg) { return Math.floor((Number(v) || 0) / deg); }

  function cellKey(latIdx, lngIdx) { return latIdx + '_' + lngIdx; }

  /** The ONLY representation of a position that ever leaves the device. */
  function cellFor(lat, lng) {
    return cellKey(snap(clampLat(lat), CELL_DEG), snap(clampLng(lng), CELL_DEG));
  }

  function cellCentre(key) {
    const p = String(key || '').split('_');
    const la = Number(p[0]), ln = Number(p[1]);
    if (!isFinite(la) || !isFinite(ln)) return null;
    return { lat: (la + 0.5) * CELL_DEG, lng: (ln + 0.5) * CELL_DEG };
  }

  function cellRing(key, radius) {
    const c = cellCentre(key);
    if (!c) return [];
    const la = snap(c.lat, CELL_DEG);
    const ln = snap(c.lng, CELL_DEG);
    const r = Math.max(0, Math.min(3, radius | 0));
    const out = [];
    for (let dLa = -r; dLa <= r; dLa++) {
      for (let dLn = -r; dLn <= r; dLn++) out.push(cellKey(la + dLa, ln + dLn));
    }
    return out;
  }

  // ── distance ────────────────────────────────────────────────────────────
  const EARTH_KM = 6371;
  function distanceKm(a, b) {
    if (!a || !b) return Infinity;
    const rad = (d) => (d * Math.PI) / 180;
    const dLat = rad(b.lat - a.lat);
    const dLng = rad(b.lng - a.lng);
    const s = Math.sin(dLat / 2) ** 2 +
      Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(s)));
  }

  /** Distance between two people, computed cell-centre to cell-centre. */
  function distanceBetweenCells(aKey, bKey) {
    return distanceKm(cellCentre(aKey), cellCentre(bKey));
  }

  /* Rounding to 1 decimal is honest at this cell size and reads naturally
     ("1.4 km"). Under 1km we switch to metres, which is how people speak. */
  function distanceLabel(km) {
    if (!isFinite(km)) return '';
    if (km < 0.2) return 'Right here';
    if (km < 1) return Math.round(km * 1000 / 50) * 50 + ' m';
    if (km < 10) return km.toFixed(1) + ' km';
    return Math.round(km) + ' km';
  }

  /** 0..1 position on the radar for a distance (log scale keeps 1km visible). */
  function radiusFraction(km) {
    if (!isFinite(km) || km <= 0) return 0;
    const f = Math.log10(1 + km) / Math.log10(1 + NEARBY_RADIUS_KM);
    return Math.max(0.12, Math.min(1, f));
  }

  // ── stable layout ───────────────────────────────────────────────────────
  /* Bubbles must not jump between renders. Two people in the SAME cell would
     otherwise sit exactly on top of each other, so the uid hash decides the
     angle and the shared cell decides the radius - stable AND collision-free. */
  function hashAngle(uid) {
    const s = String(uid || '');
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return ((h >>> 0) % 36000) / 100;
  }

  /* Bubbles are ~19% of the radar wide, so they collide unless the placement
     accounts for the arc a bubble needs. Rings are fixed radii with a capacity
     derived from their circumference, and people are spread evenly within a
     ring. A naive "radius + small nudge" step put centres ~3% apart and the
     browser test caught them visibly overlapping. */
  /* Placement, in two steps.
   *
   * 1. SEED on rings, nearest person on an inner ring, so the radar reads as a
   *    distance map rather than a scatter plot.
   * 2. RELAX. Rings alone are not enough: adjacent rings are only ~7% apart
   *    while a bubble is ~19% wide, so a crowded radar still collides. A short
   *    pairwise separation pass fixes that for any number of people and
   *    degrades gracefully (it just gets tighter) instead of silently
   *    overlapping.
   *
   * Everything is seeded from the uid hash, so the same set of people always
   * lands in the same place - no shuffling between renders. */
  const RINGS = [0.30, 0.62, 0.95];
  const RADIUS_SCALE = 45;   // ring radius in the 0-100 box
  const MIN_GAP = 17;        // minimum centre distance, in box units
  const EDGE = 0.94;         // keep bubble centres inside the circle

  function ringCapacity(r) {
    const circumference = 2 * Math.PI * (r * RADIUS_SCALE);
    return Math.max(1, Math.floor(circumference / (MIN_GAP * 1.15)));
  }

  function placePeople(people) {
    const list = (people || []).slice().sort((a, b) =>
      (a.km - b.km) || (String(a.uid) < String(b.uid) ? -1 : 1));
    if (!list.length) return [];

    const rings = RINGS.map(() => []);
    const caps = RINGS.map(ringCapacity);

    list.forEach((p) => {
      const target = radiusFraction(p.km);
      let idx = 0, best = Infinity;
      RINGS.forEach((r, i) => {
        const d = Math.abs(r - target);
        if (d < best) { best = d; idx = i; }
      });
      let chosen = -1;
      for (let step = 0; step < RINGS.length; step++) {
        const up = idx + step;
        if (up < RINGS.length && rings[up].length < caps[up]) { chosen = up; break; }
        const down = idx - step;
        if (down >= 0 && rings[down].length < caps[down]) { chosen = down; break; }
      }
      if (chosen < 0) chosen = RINGS.length - 1;
      rings[chosen].push(p);
    });

    const pts = [];
    rings.forEach((group, ringIdx) => {
      if (!group.length) return;
      const r = RINGS[ringIdx] * RADIUS_SCALE;
      group.sort((a, b) => (hashAngle(a.uid) - hashAngle(b.uid)) ||
        (String(a.uid) < String(b.uid) ? -1 : 1));
      const step = 360 / group.length;
      // Half-step stagger per ring so inner and outer bubbles do not line up.
      const base = (hashAngle(group[0].uid) + ringIdx * (step / 2)) % 360;
      group.forEach((p, i) => {
        const rad = (((base + i * step) % 360) * Math.PI) / 180;
        pts.push({
          uid: p.uid,
          km: p.km,
          ring: ringIdx,
          x: 50 + r * Math.cos(rad),
          y: 50 + r * Math.sin(rad)
        });
      });
    });

    // Relax: push overlapping pairs apart, then pull stragglers back inside.
    for (let iter = 0; iter < 120; iter++) {
      let moved = 0;
      for (let i = 0; i < pts.length; i++) {
        for (let j = i + 1; j < pts.length; j++) {
          let dx = pts[j].x - pts[i].x;
          let dy = pts[j].y - pts[i].y;
          let d = Math.hypot(dx, dy);
          if (d >= MIN_GAP) continue;
          if (d < 0.001) {
            // Identical points: split them along a deterministic direction.
            const a = (hashAngle(pts[i].uid) * Math.PI) / 180;
            dx = Math.cos(a); dy = Math.sin(a); d = 1;
          }
          const push = (MIN_GAP - d) / 2;
          const ux = dx / d, uy = dy / d;
          pts[i].x -= ux * push; pts[i].y -= uy * push;
          pts[j].x += ux * push; pts[j].y += uy * push;
          moved++;
        }
      }
      // Keep every centre inside the disc.
      pts.forEach((p) => {
        const dx = p.x - 50, dy = p.y - 50;
        const d = Math.hypot(dx, dy);
        const max = 50 * EDGE;
        if (d > max) { p.x = 50 + (dx / d) * max; p.y = 50 + (dy / d) * max; }
      });
      if (!moved) break;
    }

    return pts.map((p) => {
      const dx = p.x - 50, dy = p.y - 50;
      let angle = (Math.atan2(dy, dx) * 180) / Math.PI;
      if (angle < 0) angle += 360;
      return {
        uid: p.uid,
        km: p.km,
        ring: p.ring,
        angle: Math.round(angle * 10) / 10,
        radius: Math.round((Math.hypot(dx, dy) / RADIUS_SCALE) * 1000) / 1000,
        x: Math.round(p.x * 100) / 100,
        y: Math.round(p.y * 100) / 100
      };
    });
  }

  // ── visibility window ───────────────────────────────────────────────────
  function visibleUntilFrom(now) { return (Number(now) || Date.now()) + VISIBLE_MS; }
  function isVisible(until, now) { return Number(until) > (Number(now) || Date.now()); }
  function visibilityLabel(until, now) {
    const left = Number(until) - (Number(now) || Date.now());
    if (!(left > 0)) return '';
    const mins = Math.ceil(left / 60000);
    if (mins < 60) return mins + ' min left';
    return Math.floor(mins / 60) + 'h left';
  }

  // ── the zero-read query ─────────────────────────────────────────────────
  /* Takes already-loaded data as ARGUMENTS. It cannot fetch, which is the point:
     the "no extra reads" promise is enforced by the signature, not by care. */
  function peopleNear(opts) {
    opts = opts || {};
    const users = opts.users || [];
    const presence = opts.presence || {};
    const me = opts.me || null;
    const myCell = opts.myCell || null;
    const radiusKm = Number(opts.radiusKm) || NEARBY_RADIUS_KM;
    const onlyConnections = opts.onlyConnections !== false;
    const isConnected = typeof opts.isConnected === 'function' ? opts.isConnected : () => true;
    const isOnline = typeof opts.isOnline === 'function' ? opts.isOnline : () => false;
    const now = Number(opts.now) || Date.now();

    if (!myCell) return [];
    const out = [];

    users.forEach((u) => {
      if (!u || !u.uid || !me || u.uid === me) return;
      if (!u.areaCell) return;
      if (onlyConnections && !isConnected(u.uid)) return;

      /* The presence doc wins whenever it exists, because that is the document
         refreshed on the poll - so switching off takes effect on the next tick
         even if the users doc still carries an old cell. */
      const pdata = presence[u.uid];
      let until = 0;
      if (pdata) until = Number(pdata.areaUntil) || 0;
      else if (Number(u.areaAt) > 0) until = Number(u.areaAt) + VISIBLE_MS;
      if (!isVisible(until, now)) return;

      const km = distanceBetweenCells(myCell, u.areaCell);
      if (!isFinite(km) || km > radiusKm) return;

      out.push({
        uid: u.uid,
        name: u.displayName || u.name || 'Someone',
        photo: u.photoURL || u.photo || '',
        areaCell: u.areaCell,
        km,
        distance: distanceLabel(km),
        online: !!(pdata && isOnline(pdata)),
        until
      });
    });

    out.sort((a, b) => (b.online - a.online) || (a.km - b.km));
    return out;
  }

  /** How many people sit in each distance bucket — the "vibe" summary. */
  function nearbySummary(people) {
    const s = { here: 0, close: 0, area: 0 };
    (people || []).forEach((p) => {
      if (p.km <= 1) s.here++;
      else if (p.km <= 5) s.close++;
      else s.area++;
    });
    return s;
  }

  const API = {
    CELL_DEG, CELL_KM, VISIBLE_MS, NEARBY_RADIUS_KM,
    cellFor, cellCentre, cellRing, cellKey, snap, clampLat, clampLng,
    distanceKm, distanceBetweenCells, distanceLabel, radiusFraction,
    hashAngle, placePeople,
    visibleUntilFrom, isVisible, visibilityLabel,
    peopleNear, nearbySummary
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  if (typeof window !== 'undefined') window.NexaAroundCore = API;
})();
