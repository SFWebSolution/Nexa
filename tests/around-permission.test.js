/* Around You — location permission behaviour, end to end.

   The feature depends entirely on navigator.geolocation, and every previous
   test stubbed nothing: they checked geometry and layout while the actual
   permission path was never exercised. This suite drives the REAL module
   against a controlled geolocation provider and asserts what the user sees in
   each outcome:

     granted · dismissed · blocked for good · timeout-then-recover · no API ·
     insecure context · native shell

   It also asserts the invariant that caused a real bug: the feature must never
   claim to be ON when no position was ever obtained.

   Skips cleanly when Playwright or Chromium is unavailable. */
let chromium;
try { chromium = require('/tmp/node_modules/playwright').chromium; }
catch (e) { try { chromium = require('playwright').chromium; } catch (e2) { chromium = null; } }

if (!chromium) {
  console.log('\u26a0 playwright not installed - skipping permission test');
  process.exit(0);
}

const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');

let pass = 0, fail = 0;
const ok = (n, c, d) => {
  if (c) { pass++; console.log('  \u2713 ' + n); }
  else { fail++; console.log('  \u2717 ' + n + (d !== undefined ? '   >> ' + d : '')); }
};
const section = (t) => console.log('\n' + t);

const CORE = read('nexa-around-core.js');
const RUNTIME = read('nexa-around.js');
const CSS = read('nexa-around.css');

/* A stub geolocation provider. `mode` decides what the browser does when the
   page asks. Real browsers report three distinct failures and the module must
   tell them apart, so each is simulated faithfully. */
const GEO_STUB = `
window.__geo = { calls: 0, mode: 'grant' };
/* navigator.permissions and navigator.geolocation live on the PROTOTYPE as
   getters, so a plain assignment is silently ignored (non-strict) and the stub
   would never take effect. defineProperty on the instance is required. */
function __defineNav(name, value) {
  Object.defineProperty(navigator, name, { configurable: true, value: value });
}
__defineNav('permissions', {
  query: function (d) {
    if (d && d.name === 'geolocation') {
      var st = window.__geo.mode;
      return Promise.resolve({
        state: st === 'blocked' ? 'denied' : (st === 'grant' ? 'granted' : 'prompt')
      });
    }
    return Promise.resolve({ state: 'prompt' });
  }
});
__defineNav('geolocation', {
  getCurrentPosition: function (success, error, opts) {
    window.__geo.calls++;
    window.__geo.lastOpts = opts;
    var mode = window.__geo.mode;
    if (mode === 'grant') {
      setTimeout(function () {
        success({ coords: { latitude: 6.5244, longitude: 3.3792, accuracy: 40 } });
      }, 30);
      return;
    }
    if (mode === 'blocked' || mode === 'dismissed') {
      setTimeout(function () { var e = new Error('denied'); e.code = 1; error(e); }, 30);
      return;
    }
    if (mode === 'timeout') {
      setTimeout(function () { var e = new Error('timeout'); e.code = 3; error(e); }, 30);
      return;
    }
    if (mode === 'unavailable') {
      setTimeout(function () { var e = new Error('unavailable'); e.code = 2; error(e); }, 30);
      return;
    }
    if (mode === 'slow-then-grant') {
      if (window.__geo.calls === 1) {
        setTimeout(function () { var e = new Error('timeout'); e.code = 3; error(e); }, 20);
      } else {
        setTimeout(function () {
          success({ coords: { latitude: 6.5244, longitude: 3.3792, accuracy: 40 } });
        }, 20);
      }
    }
  },
  watchPosition: function () { return 1; },
  clearWatch: function () {}
});
`;

/* Devices with no geolocation API at all. Must remove the prototype getter,
   not assign undefined to it. */
const NO_GEO_STUB = `
Object.defineProperty(navigator, 'geolocation', { configurable: true, value: undefined });
`;


/* The dashboard bits the module reaches for. Kept deliberately small so a
   missing dependency shows up as a crash instead of a silent pass. */
const HARNESS = `
window.__toasts = [];
window.showNotifToast = function (m, k) { window.__toasts.push({ m: m, k: k }); };
window.nexaCurrentUser = { uid: 'me', displayName: 'Me Myself' };
window.isConnectedTo = function () { return true; };
window.isUserOnline = function (p) {
  var seen = p && (p.lastSeen || p.last_seen);
  return seen ? (Date.now() - Number(seen)) < 300000 : false;
};
window.allUsersData = [];
window.userPresenceCache = {};
window.__settingsSyncs = 0;
window.syncAroundSettingsRow = function () { window.__settingsSyncs++; };
window.__writes = [];
window.db = {
  collection: function (name) {
    return {
      doc: function (id) {
        return {
          set: function (data, opts) {
            window.__writes.push({ name: name, id: id, data: data, opts: opts });
            return Promise.resolve();
          }
        };
      }
    };
  }
};
document.body.innerHTML =
  '<div id="nexaAroundRoot"></div>' +
  '<span id="aroundToggleSwitch"></span>' +
  '<span id="aroundToggleSub"></span>';
`;

function page(opts) {
  opts = opts || {};
  const pre = opts.noGeo ? NO_GEO_STUB : GEO_STUB;
  /* isSecureContext is read-only; assignment is ignored silently. */
  const secure = opts.insecure
    ? "Object.defineProperty(window, 'isSecureContext', { configurable: true, value: false });"
    : '';
  const native = opts.native
    ? 'window.NexaAndroid = { openAppSettings: function () { window.__openedSettings = true; } };'
    : '';
  return '<!doctype html><html><head><meta charset="utf-8"><style>' + CSS + '</style></head><body>' +
    '<script>' + pre + secure + native + '</script>' +
    '<script>' + HARNESS + '</script>' +
    '<script>' + CORE + '</script>' +
    '<script>' + RUNTIME + '</script>' +
    '</body></html>';
}

/* Runs the module and returns a snapshot of what the user would see. */
const PROBE = `
window.__probe = function () {
  var st = window.NexaAround.getState();
  var root = document.getElementById('nexaAroundRoot');
  var txt = root ? root.textContent.replace(/\\s+/g, ' ').trim() : '';
  return {
    status: st.status,
    enabled: st.enabled,
    cell: st.myCell,
    until: st.until,
    permDenied: !!st.permanentlyDenied,
    text: txt,
    html: root ? root.innerHTML : '',
    calls: window.__geo ? window.__geo.calls : 0,
    writes: window.__writes.slice(),
    toasts: window.__toasts.slice(),
    settingsSyncs: window.__settingsSyncs
  };
};
`;

/* A real origin is required. about:blank is not a secure context and has no
   localStorage, so the module's own guards fired and every case looked like
   "insecure" - the harness was testing the harness. 127.0.0.1 counts as secure. */
const http = require('http');
let server, BASE;

(async () => {
  server = http.createServer((req, res) => {
    const m = /^\/case\/([a-z0-9-]+)/.exec(req.url);
    if (!m) { res.writeHead(404); res.end('nope'); return; }
    const opts = {
      'plain': {},
      'no-geo': { noGeo: true },
      'insecure': { insecure: true },
      'native': { native: true }
    }[m[1]] || {};
    const body = page(opts);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  BASE = 'http://127.0.0.1:' + server.address().port;

  const browser = await chromium.launch();
  const open = async (opts) => {
    const which = opts && opts.noGeo ? 'no-geo'
      : opts && opts.insecure ? 'insecure'
      : opts && opts.native ? 'native' : 'plain';
    const p = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await p.goto(BASE + '/case/' + which, { waitUntil: 'load' });
    await p.addScriptTag({ content: PROBE });
    return p;
  };
  const probe = async (p) => p.evaluate(() => window.__probe());
  const settle = (p, ms) => p.waitForTimeout(ms || 250);

  // ── 1. granted ───────────────────────────────────────────────────────
  section('1. Permission granted - the happy path');
  {
    const p = await open();
    await p.evaluate(() => { NexaAround.open(); NexaAround.turnOn(); });
    await settle(p);
    const s = await probe(p);

    ok('it actually asked the browser for a position', s.calls >= 1, s.calls);
    ok('status becomes ok', s.status === 'ok', s.status);
    ok('the feature is ON', s.enabled === true);
    ok('a grid cell was computed', !!s.cell && s.cell.length > 0, s.cell);
    ok('a visibility window was set', s.until > Date.now(), s.until);
    ok('the area was published to Firestore', s.writes.length === 2, s.writes.length);
    ok('the presence doc carries areaUntil',
      s.writes.some((w) => w.name === 'presence' && 'areaUntil' in w.data));
    ok('the users doc carries the cell',
      s.writes.some((w) => w.name === 'users' && !!w.data.areaCell));
    ok('NO coordinate is ever written',
      s.writes.every((w) => {
        const j = JSON.stringify(w.data);
        return !/latitude|longitude|coords|6\.52|3\.37/i.test(j);
      }), JSON.stringify(s.writes));
    ok('the heartbeat-owned fields are left alone',
      s.writes.every((w) => !('lastSeen' in w.data) && !('online' in w.data) && !('status' in w.data)));
    ok('the Settings row was told about the change', s.settingsSyncs >= 1, s.settingsSyncs);
    ok('the radar rendered', /ar-radar/.test(s.html));
    ok('it says the user is visible', /visible nearby/i.test(s.text), s.text.slice(0, 80));
  }

  // ── 2. dismissed once ────────────────────────────────────────────────
  section('2. Prompt dismissed (denied, not remembered)');
  {
    const p = await open();
    await p.evaluate(() => { window.__geo.mode = 'dismissed'; NexaAround.open(); NexaAround.turnOn(); });
    await settle(p);
    const s = await probe(p);

    ok('status is denied', s.status === 'denied', s.status);
    ok('the feature is NOT on', s.enabled === false);
    ok('nothing was published', s.writes.length === 0, s.writes.length);
    ok('no cell was stored', !s.cell, s.cell);
    ok('it explains what to do', /blocked/i.test(s.text), s.text.slice(0, 90));
    ok('it offers Try again', /Try again/i.test(s.text));
    ok('it does NOT claim to be blocked for good', !s.permDenied);
    ok('it leads with retry, not settings', !/Open settings/i.test(s.text));
  }

  // ── 3. blocked for good ──────────────────────────────────────────────
  section('3. Blocked for good (browser remembers the deny)');
  {
    const p = await open();
    await p.evaluate(() => { window.__geo.mode = 'blocked'; NexaAround.open(); NexaAround.turnOn(); });
    await settle(p);
    const s = await probe(p);

    ok('status is denied', s.status === 'denied', s.status);
    ok('permanent denial is detected', s.permDenied === true);
    ok('the feature is NOT on', s.enabled === false);
    ok('nothing was published', s.writes.length === 0);
    ok('it names browser settings as the fix', /browser/i.test(s.text), s.text.slice(0, 90));
  }

  // ── 4. timeout, then recover ─────────────────────────────────────────
  section('4. Timeout then recover (the indoor case)');
  {
    const p = await open();
    await p.evaluate(() => { window.__geo.mode = 'slow-then-grant'; NexaAround.open(); NexaAround.turnOn(); });
    await settle(p, 400);
    const s = await probe(p);

    ok('it retried once instead of giving up', s.calls >= 2, s.calls);
    ok('the retry succeeded', s.status === 'ok', s.status);
    ok('the feature is ON after recovery', s.enabled === true);
    ok('a cell was stored', !!s.cell, s.cell);
  }

  // ── 5. hard timeout ──────────────────────────────────────────────────
  section('5. Location never resolves (error, not a false "on")');
  {
    const p = await open();
    await p.evaluate(() => { window.__geo.mode = 'timeout'; NexaAround.open(); NexaAround.turnOn(); });
    await settle(p, 500);
    const s = await probe(p);

    ok('status is error', s.status === 'error', s.status);
    ok('the feature is NOT on', s.enabled === false);
    ok('nothing was published', s.writes.length === 0);
    ok('it offers a retry', /Try again/i.test(s.text), s.text.slice(0, 90));
    ok('localStorage is not left claiming enabled',
      await p.evaluate(() => localStorage.getItem('nexa_around_enabled') !== '1'));
  }

  // ── 6. unavailable ───────────────────────────────────────────────────
  section('6. Position unavailable');
  {
    const p = await open();
    await p.evaluate(() => { window.__geo.mode = 'unavailable'; NexaAround.open(); NexaAround.turnOn(); });
    await settle(p, 300);
    const s = await probe(p);
    ok('status is error', s.status === 'error', s.status);
    ok('the feature is NOT on', s.enabled === false);
    ok('it says it could not get the location', /could not get your location/i.test(s.text),
      s.text.slice(0, 90));
  }

  // ── 7. no geolocation API at all ─────────────────────────────────────
  section('7. Device has no geolocation API');
  {
    const p = await open({ noGeo: true });
    await p.evaluate(() => { NexaAround.open(); NexaAround.turnOn(); });
    await settle(p, 200);
    const s = await probe(p);
    ok('status is unavailable', s.status === 'unavailable', s.status);
    ok('the feature is NOT on', s.enabled === false);
    ok('nothing was published', s.writes.length === 0);
    ok('it explains the device cannot do it', /does not support location/i.test(s.text),
      s.text.slice(0, 90));
  }

  // ── 8. insecure context ──────────────────────────────────────────────
  section('8. Insecure context (http://)');
  {
    const p = await open({ insecure: true });
    await p.evaluate(() => { NexaAround.open(); NexaAround.turnOn(); });
    await settle(p, 200);
    const s = await probe(p);
    ok('status is insecure', s.status === 'insecure', s.status);
    ok('it does not blame the device', !/does not support/i.test(s.text), s.text.slice(0, 90));
    ok('it points at https', /https/i.test(s.text), s.text.slice(0, 90));
    ok('it did not even try to ask', s.calls === 0, s.calls);
  }

  // ── 9. native shell offers a way out ─────────────────────────────────
  section('9. Native app: blocked location offers app settings');
  {
    const p = await open({ native: true });
    await p.evaluate(() => { window.__geo.mode = 'blocked'; NexaAround.open(); NexaAround.turnOn(); });
    await settle(p);
    const s = await probe(p);

    ok('status is denied', s.status === 'denied', s.status);
    ok('it offers Open settings (the only real fix in an APK)', /Open settings/i.test(s.text),
      s.text.slice(0, 120));
    ok('it mentions phone settings', /phone settings/i.test(s.text), s.text.slice(0, 120));

    const clicked = await p.evaluate(() => {
      window.__openedSettings = false;
      NexaAround.openSettings();
      return window.__openedSettings === true;
    });
    ok('the button calls the native bridge', clicked);
  }

  // ── 10. turning off really hides ─────────────────────────────────────
  section('10. Turning off hides the user');
  {
    const p = await open();
    await p.evaluate(() => { NexaAround.open(); NexaAround.turnOn(); });
    await settle(p);
    const before = await probe(p);
    ok('on: a cell is published', before.writes.some((w) => !!w.data.areaCell));

    await p.evaluate(() => NexaAround.turnOff());
    await settle(p, 200);
    const after = await probe(p);
    const lastPresence = after.writes.filter((w) => w.name === 'presence').pop();
    ok('off: areaUntil is cleared', lastPresence && lastPresence.data.areaUntil === null,
      JSON.stringify(lastPresence && lastPresence.data));
    ok('off: the Settings row was updated', after.settingsSyncs > before.settingsSyncs);
    ok('off: it says hidden', /hidden/i.test(after.text), after.text.slice(0, 80));
  }

  // ── 11. re-enabling after a block re-asks ────────────────────────────
  section('11. Retry after a block actually re-asks');
  {
    const p = await open();
    await p.evaluate(() => { window.__geo.mode = 'dismissed'; NexaAround.open(); NexaAround.turnOn(); });
    await settle(p);
    const first = await probe(p);
    ok('first attempt was denied', first.status === 'denied');

    await p.evaluate(() => { window.__geo.mode = 'grant'; NexaAround.retry(); });
    await settle(p);
    const second = await probe(p);
    ok('retry asked again', second.calls > first.calls, first.calls + ' -> ' + second.calls);
    ok('retry succeeded', second.status === 'ok', second.status);
    ok('retry turned the feature on', second.enabled === true);
    ok('retry published the cell', second.writes.some((w) => !!w.data.areaCell));
  }

  await browser.close();
  server.close();
  console.log('\n' + (fail ? '\u2717 FAILED \u2014 ' : '\u2713 PASSED \u2014 ') + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('permission test crashed:', e && e.message);
  process.exit(1);
});
