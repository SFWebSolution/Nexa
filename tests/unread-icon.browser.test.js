/* Unread badge on the app ICON (tab favicon + tab title + PWA app badge).

   The reported gap: unread counts existed everywhere INSIDE the app but nothing
   marked the icon, so a backgrounded tab or a closed PWA gave no signal at all.

   These tests drive the real nexa-unread-icon.js in Chromium. Two of them are
   deliberately NOT "did the code run" checks:

     - the favicon test decodes the painted canvas and asserts the badge pixels
       are actually there. Asserting `href` changed would pass even if the pip
       were drawn off-canvas or in the wrong colour.
     - the title test asserts the prefix does not STACK across repeated updates,
       which is the one bug this kind of code always has.

   Needs playwright + chromium; skips cleanly when absent. */
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');

const ROOT = path.join(__dirname, '..');
const MODULE = fs.readFileSync(path.join(ROOT, 'nexa-unread-icon.js'), 'utf8');

let passed = 0, failed = 0;
const ok = (name, cond, extra) => {
  if (cond) { passed++; console.log('  \u2713 ' + name); }
  else { failed++; console.log('  \u2717 ' + name + (extra ? '  -> ' + extra : '')); }
};
const eq = (name, got, want) => ok(name, got === want, 'got ' + JSON.stringify(got) + ', want ' + JSON.stringify(want));
const section = (t) => console.log('\n' + t);

let chromium;
try { ({ chromium } = require('playwright')); }
catch (e) { try { ({ chromium } = require('/tmp/node_modules/playwright')); } catch (e2) {} }
if (!chromium) {
  console.log('\nSKIPPED - playwright not installed (needs chromium).');
  process.exit(0);
}

/* A 1x1 BLUE PNG. Deliberately not red: the badge pip is red, so red artwork
   would make "pip is present" and "artwork preserved" indistinguishable - the
   first version of this fixture was red and the white-digit probe silently
   read the artwork instead of the pip. */
const ICON_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQyfsAAAIMAXNdc52DAAAAAElFTkSuQmCC';

function pageHtml() {
  /* Built by concatenation, never a template literal - the inlined module
     contains backticks and ${} which would be interpolated otherwise. */
  return '<!doctype html><html><head><meta charset="utf-8">' +
    '<title>Nexa Messenger - Premium Edition</title>' +
    '<link rel="icon" type="image/png" href="/icon.png">' +
    '</head><body><div id="root"></div>' +
    '<script>' + MODULE + '<\/script>' +
    '</body></html>';
}

/* ---------- structural wiring (runs without a browser) ---------- */
section('Wiring');
const DASH = fs.readFileSync(path.join(ROOT, 'dashboard.html'), 'utf8');
const APP = fs.readFileSync(path.join(ROOT, 'app-main.js'), 'utf8');
const SW = fs.readFileSync(path.join(ROOT, 'firebase-messaging-sw.js'), 'utf8');

ok('dashboard.html loads nexa-unread-icon.js',
   /<script src="nexa-unread-icon\.js"><\/script>/.test(DASH));
ok('service worker precaches it', SW.indexOf("'/nexa-unread-icon.js'") !== -1);

/* The cache name MUST be bumped on every release: activate() only deletes
   caches whose name differs, so leaving it unchanged means existing devices
   keep serving the old first-party files. */
const cacheM = /const CACHE_NAME = '([^']+)'/.exec(SW);
ok('CACHE_NAME bumped for this release',
   !!cacheM && cacheM[1] !== 'nexa-v35-around-v2', cacheM && cacheM[1]);

/* The badge must be driven from updateTotalUnreadBadge so the icon can never
   disagree with the in-app Chats badge. */
const totalFn = (() => {
  const i = APP.indexOf('function updateTotalUnreadBadge');
  if (i === -1) return '';
  return APP.slice(i, APP.indexOf('\n}', i) + 2);
})();
ok('updateTotalUnreadBadge calls the icon badge',
   totalFn.indexOf('nexaUpdateAppIconBadge') !== -1);
ok('call is guarded so a missing module cannot throw',
   /typeof window\.nexaUpdateAppIconBadge === ["']function["']/.test(totalFn));

/* Every path that changes a count must go through that one function, otherwise
   the icon silently drifts out of date. */
const sites = (APP.match(/updateTotalUnreadBadge\(\);/g) || []).length;
ok('count-changing paths call the shared updater', sites >= 4, 'found ' + sites);

/* ---------- the in-app brand-mark pip ----------
   The APK runs windowNoTitle and a WebView has no tab strip, so the favicon and
   the title prefix - both of which work fine in a browser - show NOTHING inside
   the app. The sidebar logo pip is the only surface visible in both, which is
   why it exists; these assertions keep it wired. */
ok('dashboard.html has the brand-mark pip element',
   /id="nxBrandUnread"/.test(DASH));
ok('dashboard.html loads dashboard.css (pip styling present)',
   /href="dashboard\.css/.test(DASH));
const CSS = fs.readFileSync(path.join(ROOT, 'dashboard.css'), 'utf8');
ok('dashboard.css styles .nx-brand-unread', CSS.indexOf('.nx-brand-unread') !== -1);
ok('pip is hidden at rest in the markup',
   /id="nxBrandUnread" style="display:none;"/.test(DASH));

ok('updateTotalUnreadBadge paints the brand mark',
   totalFn.indexOf('paintBrandMark(total)') !== -1);
ok('paintBrandMark is defined', /function paintBrandMark\(total\)/.test(APP));
const brandFn = (() => {
  const i = APP.indexOf('function paintBrandMark');
  return i === -1 ? '' : APP.slice(i, APP.indexOf('\n}', i) + 2);
})();
ok('paintBrandMark hides at zero', /total > 0/.test(brandFn));
ok('paintBrandMark caps at 99+', brandFn.indexOf('99+') !== -1);
ok('paintBrandMark is null-safe before the DOM exists',
   /if \(!el\) return;/.test(brandFn));

/* CSP: the module is same-origin (script-src 'self') and the favicon is a
   data: URL (img-src must allow data:). */
const csp = (/content="([^"]*default-src[^"]*)"/.exec(DASH) || [])[1] || '';
ok('CSP allows same-origin scripts', csp.indexOf("script-src 'self'") !== -1);
ok('CSP allows data: images for the favicon', /img-src[^;]*data:/.test(csp));

(async () => {
  const srv = http.createServer((req, res) => {
    if (req.url.indexOf('/icon.png') === 0) {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      return res.end(Buffer.from(ICON_B64, 'base64'));
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(pageHtml());
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  /* Loopback counts as a secure context, which localStorage/geolocation-free
     modules still benefit from being tested under. */
  const base = 'http://127.0.0.1:' + srv.address().port;

  const browser = await chromium.launch();

  async function fresh(ua) {
    /* userAgent is a CONTEXT option. Setting it on the page is not a method,
       and swallowing that error silently left the default UA in place - so the
       native guard was never actually exercised. */
    const opts = { viewport: { width: 420, height: 800 } };
    if (ua) opts.userAgent = ua;
    const ctx = await browser.newContext(opts);
    const p = await ctx.newPage();
    await p.goto(base + '/');
    return p;
  }

  /* ---------------- exposure ---------------- */
  section('Module surface');
  let p = await fresh();
  eq('exposes nexaUpdateAppIconBadge', await p.evaluate(() => typeof window.nexaUpdateAppIconBadge), 'function');
  eq('no badge drawn before any update', await p.evaluate(() => document.title), 'Nexa Messenger - Premium Edition');

  /* ---------------- title ---------------- */
  section('Tab title prefix');
  await p.evaluate(() => window.nexaUpdateAppIconBadge(3));
  eq('prefixes the count', await p.evaluate(() => document.title), '(3) Nexa Messenger - Premium Edition');

  await p.evaluate(() => window.nexaUpdateAppIconBadge(7));
  eq('replaces, never stacks', await p.evaluate(() => document.title), '(7) Nexa Messenger - Premium Edition');

  await p.evaluate(() => window.nexaUpdateAppIconBadge(150));
  eq('caps at 99+', await p.evaluate(() => document.title), '(99+) Nexa Messenger - Premium Edition');

  await p.evaluate(() => window.nexaUpdateAppIconBadge(0));
  eq('zero restores the bare title', await p.evaluate(() => document.title), 'Nexa Messenger - Premium Edition');

  /* Repeated zero updates must not drift either. */
  await p.evaluate(() => { window.nexaUpdateAppIconBadge(0); window.nexaUpdateAppIconBadge(0); });
  eq('repeated zero is stable', await p.evaluate(() => document.title), 'Nexa Messenger - Premium Edition');

  /* ---------------- favicon pixels ---------------- */
  section('Favicon is actually painted');
  const painted = await p.evaluate(async () => {
    /* A data URL is ALREADY present from the earlier zero-paint, so waiting for
       "is a data URL" returns the stale icon. Wait for the href to CHANGE. */
    const prev = document.querySelector('link[rel="icon"]').getAttribute('href');
    window.nexaUpdateAppIconBadge(5);
    for (let i = 0; i < 60; i++) {
      const href = document.querySelector('link[rel="icon"]').getAttribute('href');
      if (href && href !== prev && href.indexOf('data:image/png') === 0) return href;
      await new Promise(r => setTimeout(r, 50));
    }
    return null;
  });
  ok('favicon href becomes a data URL', !!painted && painted.indexOf('data:image/png') === 0);

  if (painted) {
    /* Decode the painted icon and inspect the badge area. This is the assertion
       that proves the pip was really composited, not merely attempted. */
    const probe = await p.evaluate(async (href) => {
      const img = new Image();
      await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = href; });
      const c = document.createElement('canvas');
      c.width = img.width; c.height = img.height;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const px = (x, y) => { const d = ctx.getImageData(x, y, 1, 1).data; return [d[0], d[1], d[2], d[3]]; };
      const size = img.width;
      /* Badge centre is bottom-right; the pip is #ff3b30. */
      const r = 18, cx = size - r + 2, cy = size - r + 2;
      /* Count white pixels across the whole pip disc. Sampling one coordinate
         is unreliable - it can fall between glyph strokes or inside the "5"
         counter, which is exactly what made the first version fail. */
      let white = 0, red = 0;
      const img2 = ctx.getImageData(0, 0, size, size).data;
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const dx = x - cx, dy = y - cy;
          if (dx * dx + dy * dy > r * r) continue;
          const i = (y * size + x) * 4;
          const rr = img2[i], gg = img2[i + 1], bb = img2[i + 2];
          if (rr > 200 && gg > 200 && bb > 200) white++;
          if (rr > 180 && gg < 110 && bb < 110) red++;
        }
      }
      return {
        size: size,
        badge: px(Math.round(cx), Math.round(cy)),
        whitePixels: white,
        redPixels: red,
        topleft: px(2, 2),
      };
    }, painted);

    eq('canvas is 64x64', probe.size, 64);
    const [r, g, b] = probe.badge;
    ok('badge pixel is red', r > 180 && g < 110 && b < 110, 'rgb(' + r + ',' + g + ',' + b + ')');
    /* The glyph is white on red, so the pip must contain both colours. */
    ok('digit glyph drawn inside the pip', probe.whitePixels > 12, 'white=' + probe.whitePixels);
    ok('pip is mostly red fill', probe.redPixels > 150, 'red=' + probe.redPixels);
    /* The BLUE artwork must survive - the pip is a corner overlay, not a wipe. */
    const [ar, ag, ab] = probe.topleft;
    ok('original artwork preserved at top-left', ab > 150 && ar < 120, 'rgb(' + ar + ',' + ag + ',' + ab + ')');
  }

  /* Clearing the count must restore the ORIGINAL icon, not leave the pip. */
  const cleared = await p.evaluate(async () => {
    const prev = document.querySelector('link[rel="icon"]').getAttribute('href');
    window.nexaUpdateAppIconBadge(0);
    for (let i = 0; i < 60; i++) {
      const href = document.querySelector('link[rel="icon"]').getAttribute('href');
      if (href && href !== prev && href.indexOf('data:image/png') === 0) {
        const img = new Image();
        await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = href; });
        const c = document.createElement('canvas');
        c.width = img.width; c.height = img.height;
        const ctx = c.getContext('2d');
        ctx.drawImage(img, 0, 0);
        const d = ctx.getImageData(60, 60, 1, 1).data;
        if (!(d[0] > 180 && d[1] < 110 && d[2] < 110)) return [d[0], d[1], d[2]];
      }
      await new Promise(r => setTimeout(r, 50));
    }
    return null;
  });
  ok('clearing removes the red pip', !!cleared && !(cleared[0] > 180 && cleared[1] < 110 && cleared[2] < 110),
     cleared ? 'rgb(' + cleared.join(',') + ')' : 'never cleared');

  /* ---------------- PWA app badge ---------------- */
  section('Installed-PWA app badge');
  const badgeCalls = await p.evaluate(async () => {
    const calls = [];
    Object.defineProperty(navigator, 'setAppBadge', {
      configurable: true,
      value: function (n) { calls.push(['set', n]); return Promise.resolve(); },
    });
    Object.defineProperty(navigator, 'clearAppBadge', {
      configurable: true,
      value: function () { calls.push(['clear']); return Promise.resolve(); },
    });
    window.nexaUpdateAppIconBadge(4);
    window.nexaUpdateAppIconBadge(0);
    return calls;
  });
  ok('setAppBadge called with the count',
     badgeCalls.some(c => c[0] === 'set' && c[1] === 4), JSON.stringify(badgeCalls));
  ok('clearAppBadge called at zero',
     badgeCalls.some(c => c[0] === 'clear'), JSON.stringify(badgeCalls));

  /* Missing API must be a silent no-op, not a throw - most browsers lack it. */
  const noApi = await p.evaluate(() => {
    try {
      delete navigator.setAppBadge;
      Object.defineProperty(navigator, 'setAppBadge', { configurable: true, value: undefined });
      window.nexaUpdateAppIconBadge(9);
      return 'no-throw';
    } catch (e) { return 'threw: ' + e.message; }
  });
  eq('missing Badging API is a no-op', noApi, 'no-throw');
  eq('title still works without the Badging API',
     await p.evaluate(() => document.title), '(9) Nexa Messenger - Premium Edition');

  await p.context().close();

  /* ---------------- native shell ---------------- */
  section('Android WebView (no favicon painting)');
  const NATIVE_UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 NexaMobileNative/1.10.0';
  const np = await fresh(NATIVE_UA);
  eq('native UA is really applied', await np.evaluate(() => navigator.userAgent), NATIVE_UA);
  const nativeRes = await np.evaluate(async () => {
    const before = document.querySelector('link[rel="icon"]').getAttribute('href');
    window.nexaUpdateAppIconBadge(2);
    /* Longer than the favicon draw could possibly take - if the native guard
       were missing, the href would be a data URL by now. */
    await new Promise(r => setTimeout(r, 800));
    const after = document.querySelector('link[rel="icon"]').getAttribute('href');
    return {
      title: document.title,
      hrefUnchanged: after === before,
      after: after,
    };
  });
  eq('title prefix still applied in the WebView', nativeRes.title, '(2) Nexa Messenger - Premium Edition');
  ok('favicon left untouched in the WebView', nativeRes.hrefUnchanged,
     'href became ' + String(nativeRes.after).slice(0, 40));

  await np.context().close();
  await browser.close();
  srv.close();

  console.log('\n' + (failed === 0 ? '\u2713 PASSED' : '\u2717 FAILED') +
    ' \u2014 ' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed === 0 ? 0 : 1);
})().catch(e => {
  console.log('\nFAILED - harness error: ' + e.message);
  process.exit(1);
});
