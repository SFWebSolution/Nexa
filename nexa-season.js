/* ===========================================================================
   Nexa seasonal theme engine
   ---------------------------------------------------------------------------
   Decides which seasonal skin is active TODAY and stamps it on <html> before
   the first paint, so a page never flashes normal-then-decorated.

   Contract:
     <html data-season="christmas" data-season-intensity="4">

   Consumers are pure CSS keyed on those two attributes; this file ships no
   styles. Load it synchronously in <head> (NOT defer) — the whole point is
   that the attribute exists at first paint.

   Preview (production-safe, off by default):
     ?season=christmas&intensity=4
   Invalid values fall back to the real date, so a bad query string can never
   leave the app stuck in a seasonal skin.
   =========================================================================== */
(function () {
  'use strict';

  /* The calendar. Every phase is a half-open range [from, to) in local days, so
     consecutive phases can never both claim midnight. `intensity` drives
     particle counts and decoration density; `accent` is the CSS hook. */
  var PHASES = [
    { id: 'advent',    from: [12, 20], to: [12, 24], intensity: 1, accent: 'silver' },
    { id: 'eve',       from: [12, 24], to: [12, 25], intensity: 3, accent: 'gold'   },
    { id: 'christmas', from: [12, 25], to: [12, 26], intensity: 4, accent: 'red'    },
    { id: 'boxing',    from: [12, 26], to: [12, 27], intensity: 4, accent: 'gift'   },
    { id: 'nybuild',   from: [12, 27], to: [12, 30], intensity: 2, accent: 'champagne' },
    { id: 'countdown', from: [12, 30], to: [1, 1],   intensity: 3, accent: 'champagne' },
    { id: 'newyear',   from: [1, 1],   to: [1, 2],   intensity: 4, accent: 'champagne' },
    { id: 'nyweek',    from: [1, 2],   to: [1, 8],   intensity: 2, accent: 'champagne' }
  ];

  var VALID = {};
  PHASES.forEach(function (p) { VALID[p.id] = p; });

  /* Day-of-year-free comparison: month/day as a comparable number. This avoids
     Date arithmetic entirely, so no timezone or DST edge case can shift a
     phase by a day. `mmdd` for Dec 25 is 1225. */
  function mmdd(month, day) { return month * 100 + day; }

  function phaseFor(date) {
    var key = mmdd(date.getMonth() + 1, date.getDate());
    for (var i = 0; i < PHASES.length; i++) {
      var p = PHASES[i];
      var from = mmdd(p.from[0], p.from[1]);
      var to = mmdd(p.to[0], p.to[1]);
      // A phase that wraps the new year (Dec 30 -> Jan 1) is split by the
      // `to < from` check: then the key is in-range if it is past `from` OR
      // before `to`. Every other phase is a plain inclusive-exclusive range.
      if (to > from) {
        if (key >= from && key < to) return p;
      } else {
        if (key >= from || key < to) return p;
      }
    }
    return null;
  }

  /* nyweek thins out as the week goes: Jan 2 -> 2, Jan 7 -> 1. */
  function intensityFor(phase, date) {
    if (!phase) return 0;
    if (phase.id === 'nyweek') {
      var day = date.getDate();
      return day <= 3 ? 2 : 1;
    }
    return phase.intensity;
  }

  /* A bad ?season= must not stick: only known ids are honoured, and only when
     the phase is actually in the calendar. */
  function previewPhase(search) {
    var m = /[?&]season=([a-z]+)/i.exec(search || '');
    if (!m) return null;
    return VALID[m[1].toLowerCase()] || null;
  }

  function previewIntensity(search, fallback) {
    var m = /[?&]intensity=(\d)/.exec(search || '');
    if (!m) return fallback;
    var n = parseInt(m[1], 10);
    return n >= 0 && n <= 4 ? n : fallback;
  }

  function apply(doc, date, search) {
    var root = doc.documentElement;
    var phase = previewPhase(search) || phaseFor(date);
    if (!phase) {
      // Fully off: remove both attributes so no seasonal CSS can match at all.
      root.removeAttribute('data-season');
      root.removeAttribute('data-season-intensity');
      return null;
    }
    var intensity = previewIntensity(search, intensityFor(phase, date));
    root.setAttribute('data-season', phase.id);
    root.setAttribute('data-season-intensity', String(intensity));
    return { id: phase.id, intensity: intensity, accent: phase.accent };
  }

  /* Exposed so pages can react (greeting text, countdown) without recomputing
     the calendar, and so the test suite can drive dates directly. */
  var api = {
    PHASES: PHASES,
    phaseFor: phaseFor,
    intensityFor: intensityFor,
    apply: apply,
    /* Days until Dec 25 (0 on the day, negative after). */
    daysUntilChristmas: function (date) {
      var y = date.getFullYear();
      var xmas = new Date(y, 11, 25);
      var today = new Date(y, date.getMonth(), date.getDate());
      return Math.round((xmas - today) / 86400000);
    }
  };

  if (typeof module === 'object' && module.exports) module.exports = api;

  try {
    var state = apply(document, new Date(), window.location.search);
    window.NexaSeason = api;
    window.NexaSeasonState = state;
  } catch (e) {
    /* Never let a seasonal decoration break the app. */
  }
})();
