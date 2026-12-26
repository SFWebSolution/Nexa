/* ===========================================================================
   Nexa seasonal UI
   ---------------------------------------------------------------------------
   Everything here is a no-op unless nexa-season.js stamped a data-season
   attribute, so this file can be loaded unconditionally on every page.

   Provides:
     • greeting text per phase (injected into [data-season-slot="greeting"])
     • one shared particle canvas (snow / sparkle / confetti)
     • the New Year countdown card on the dashboard

   Particle budget is driven by the SAME intensity the CSS uses, so the ramp
   is one number end to end.
   =========================================================================== */
(function () {
  'use strict';

  var root = document.documentElement;
  var season = root.getAttribute('data-season');
  if (!season) return; // fully off — do not even allocate

  var intensity = parseInt(root.getAttribute('data-season-intensity') || '0', 10) || 0;
  if (intensity <= 0) return;

  var reduced = false;
  try {
    reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch (e) {}

  /* ── Copy ─────────────────────────────────────────────────────────────── */
  var GREETING = {
    advent:    '❄️ Christmas is coming',
    eve:       '🕯️ Christmas Eve',
    christmas: '🎄 Merry Christmas!',
    boxing:    '🎁 Happy Boxing Day',
    nybuild:   '✨ A new year is coming',
    countdown: '🎆 Counting down',
    newyear:   '🎉 Happy New Year!',
    nyweek:    '✨ Happy New Year'
  };

  var COUNTDOWN_LABEL = {
    nybuild:   'New year begins in',
    countdown: 'New year begins in'
  };

  function fillGreetings() {
    var text = GREETING[season];
    if (!text) return;
    var slots = document.querySelectorAll('[data-season-slot="greeting"]');
    for (var i = 0; i < slots.length; i++) {
      var el = slots[i];
      el.textContent = text;
      el.classList.add('se-season-greeting');
    }
  }

  /* ── Particles ────────────────────────────────────────────────────────── */
  /* Counts scale with intensity so the ramp is visible, not just coloured.
     Kept low on purpose: this runs on every page, including low-end Android
     WebViews, and the effect has to stay cheap. */
  var BUDGET = { 1: 10, 2: 18, 3: 30, 4: 44 };

  /* Confetti/ sparkle phases use a different glyph and motion than snow. */
  function modeForPhase(id) {
    if (id === 'newyear' || id === 'countdown') return 'confetti';
    if (id === 'nybuild' || id === 'nyweek') return 'sparkle';
    return 'snow';
  }

  function startFx() {
    if (reduced) return;
    if (!BUDGET[intensity]) return;
    if (document.getElementById('seSeasonFx')) return;

    var canvas = document.createElement('canvas');
    canvas.id = 'seSeasonFx';
    canvas.className = 'se-season-fx';
    canvas.setAttribute('aria-hidden', 'true');
    document.body.appendChild(canvas);

    var ctx = canvas.getContext && canvas.getContext('2d');
    if (!ctx) { canvas.remove(); return; }

    var mode = modeForPhase(season);
    var count = BUDGET[intensity];
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var w = 0, h = 0;
    var parts = [];
    var raf = null;
    var last = 0;
    var running = true;

    function size() {
      w = canvas.clientWidth || window.innerWidth;
      h = canvas.clientHeight || window.innerHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    function spawn(seed) {
      var p = {
        x: Math.random() * w,
        y: seed ? Math.random() * h : -10 - Math.random() * h * 0.3,
        r: 1.2 + Math.random() * 2.2,
        vy: 0.25 + Math.random() * 0.65,
        vx: (Math.random() - 0.5) * 0.35,
        sway: Math.random() * Math.PI * 2,
        rot: Math.random() * Math.PI,
        vr: (Math.random() - 0.5) * 0.04,
        a: 0.35 + Math.random() * 0.5
      };
      if (mode === 'confetti') {
        p.w = 3 + Math.random() * 4;
        p.h = 6 + Math.random() * 6;
        p.vy = 0.7 + Math.random() * 1.3;
        p.vx = (Math.random() - 0.5) * 1.1;
        p.color = ['#c9a227', '#ffe9a8', '#ffffff', '#e8b93a'][Math.floor(Math.random() * 4)];
      } else if (mode === 'sparkle') {
        p.vy = 0.15 + Math.random() * 0.35;
        p.twinkle = Math.random() * Math.PI * 2;
      }
      return p;
    }

    function reset() {
      parts = [];
      for (var i = 0; i < count; i++) parts.push(spawn(true));
    }

    function draw(now) {
      if (!running) return;
      // Cap the frame rate to ~30fps: this is ambience, not an animation
      // showcase, and halving the paint rate measurably helps on mobile.
      if (now - last < 33) { raf = requestAnimationFrame(draw); return; }
      last = now;

      ctx.clearRect(0, 0, w, h);

      for (var i = 0; i < parts.length; i++) {
        var p = parts[i];
        p.y += p.vy;
        p.sway += 0.01;
        p.x += p.vx + Math.sin(p.sway) * 0.4;
        p.rot += p.vr;

        if (p.y > h + 12 || p.x < -20 || p.x > w + 20) {
          parts[i] = spawn(false);
          continue;
        }

        if (mode === 'confetti') {
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rot);
          ctx.globalAlpha = p.a;
          ctx.fillStyle = p.color;
          ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
          ctx.restore();
        } else if (mode === 'sparkle') {
          p.twinkle += 0.05;
          ctx.globalAlpha = p.a * (0.45 + 0.55 * Math.abs(Math.sin(p.twinkle)));
          ctx.fillStyle = '#ffe9a8';
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.r * 0.8, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.globalAlpha = p.a;
          ctx.fillStyle = '#ffffff';
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
      raf = requestAnimationFrame(draw);
    }

    function pause() {
      running = false;
      if (raf) cancelAnimationFrame(raf);
      raf = null;
    }

    function resume() {
      if (running) return;
      running = true;
      last = 0;
      raf = requestAnimationFrame(draw);
    }

    size();
    reset();
    raf = requestAnimationFrame(draw);

    var rt = null;
    window.addEventListener('resize', function () {
      clearTimeout(rt);
      rt = setTimeout(function () { size(); reset(); }, 180);
    });

    // Never burn CPU on a hidden tab. A backgrounded-but-open tab is still
    // "in the app" for presence, but ambience can wait.
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) pause(); else resume();
    });
  }

  /* ── Countdown ────────────────────────────────────────────────────────── */
  function startCountdown() {
    var label = COUNTDOWN_LABEL[season];
    if (!label) return;
    if (document.getElementById('seCountdown')) return;
    // Mount inline inside the Home pane slot only — never float fixed over chats.
    var host = document.getElementById('seCountdownSlot');
    if (!host) return;

    var card = document.createElement('div');
    card.id = 'seCountdown';
    card.className = 'se-countdown';
    card.innerHTML =
      '<div class="se-countdown-copy">' +
        '<div class="se-countdown-label"></div>' +
        '<div class="se-countdown-sub"></div>' +
      '</div>' +
      '<div class="se-countdown-value"></div>' +
      '<button class="se-countdown-close" type="button" aria-label="Dismiss">\u00d7</button>';
    host.appendChild(card);

    var labelEl = card.querySelector('.se-countdown-label');
    var valueEl = card.querySelector('.se-countdown-value');
    var subEl = card.querySelector('.se-countdown-sub');
    labelEl.textContent = label;

    function tick() {
      var now = new Date();
      var target = new Date(now.getFullYear() + (now.getMonth() === 11 ? 1 : 0), 0, 1, 0, 0, 0);
      var ms = target - now;
      if (ms <= 0) { card.remove(); return; }
      var d = Math.floor(ms / 86400000);
      var h = Math.floor((ms % 86400000) / 3600000);
      var m = Math.floor((ms % 3600000) / 60000);
      if (d > 0) {
        valueEl.textContent = d + ' day' + (d === 1 ? '' : 's');
        subEl.textContent = h + 'h ' + m + 'm to go';
      } else {
        valueEl.textContent = h + 'h ' + m + 'm';
        subEl.textContent = 'Almost there';
      }
    }

    tick();
    var timer = setInterval(tick, 30000);

    card.querySelector('.se-countdown-close').addEventListener('click', function () {
      clearInterval(timer);
      card.remove();
    });
  }

  function boot() {
    fillGreetings();
    startFx();
    startCountdown();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
