/* Seasonal theme — phase calendar + wiring invariants.
 *
 * Two things are worth guarding here:
 *   1. the DATE -> phase mapping (a wrong boundary silently ships the wrong
 *      skin on the wrong day, and nobody notices until the 25th);
 *   2. that every page actually loads the assets, because the theme is
 *      date-driven with no manual toggle — a page missing the <link> is
 *      simply never festive and there is no UI to reveal the mistake.
 *
 * Run: node tests/seasonal-theme.test.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const ROOT = path.join(__dirname, '..');
const season = require(path.join(ROOT, 'nexa-season.js'));

let passed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed++;
  } catch (err) {
    failures.push(name + ' -> ' + err.message);
  }
}

function read(file) {
  return fs.readFileSync(path.join(ROOT, file), 'utf8');
}

function phaseOn(y, m, d) {
  const p = season.phaseFor(new Date(y, m - 1, d));
  return p ? p.id : null;
}

/* ── 1. Every calendar day maps to the agreed phase ─────────────────────── */

const EXPECTED = [
  // [year, month, day, phase]
  [2026, 12, 19, null],        // one day before the season
  [2026, 12, 20, 'advent'],    // "starts showing from the 20th"
  [2026, 12, 21, 'advent'],
  [2026, 12, 22, 'advent'],
  [2026, 12, 23, 'advent'],
  [2026, 12, 24, 'eve'],
  [2026, 12, 25, 'christmas'],
  [2026, 12, 26, 'boxing'],
  [2026, 12, 27, 'nybuild'],
  [2026, 12, 28, 'nybuild'],
  [2026, 12, 29, 'nybuild'],
  [2026, 12, 30, 'countdown'],
  [2026, 12, 31, 'countdown'],
  [2027, 1, 1, 'newyear'],
  [2027, 1, 2, 'nyweek'],
  [2027, 1, 3, 'nyweek'],
  [2027, 1, 7, 'nyweek'],
  [2027, 1, 8, null],          // season over
];

test('every calendar day maps to its phase', () => {
  for (const [y, m, d, want] of EXPECTED) {
    assert.strictEqual(phaseOn(y, m, d), want, `${y}-${m}-${d} should be ${want}`);
  }
});

test('the season is completely off outside the window', () => {
  const offDays = [
    [2026, 1, 15], [2026, 3, 1], [2026, 6, 25], [2026, 7, 4],
    [2026, 11, 15], [2026, 11, 30], [2026, 12, 1], [2026, 12, 18],
    [2027, 1, 9], [2027, 2, 14], [2027, 12, 1],
  ];
  for (const [y, m, d] of offDays) {
    assert.strictEqual(phaseOn(y, m, d), null, `${y}-${m}-${d} must be off`);
  }
});

test('phases tile the window with no gap and no overlap', () => {
  // Walk Dec 20 -> Jan 7 and require exactly one phase per day.
  const seen = [];
  let cursor = new Date(2026, 11, 20);
  const end = new Date(2027, 0, 8);
  while (cursor < end) {
    const p = season.phaseFor(cursor);
    assert.ok(p, 'gap at ' + cursor.toDateString());
    seen.push(p.id);
    cursor.setDate(cursor.getDate() + 1);
  }
  assert.strictEqual(seen.length, 19, '19 days in the window');
  for (const id of seen) assert.ok(id, 'every day has a phase');
});

test('each phase is reachable (no dead calendar entry)', () => {
  const reachable = new Set();
  let cursor = new Date(2026, 11, 20);
  const end = new Date(2027, 0, 8);
  while (cursor < end) {
    reachable.add(season.phaseFor(cursor).id);
    cursor.setDate(cursor.getDate() + 1);
  }
  for (const p of season.PHASES) {
    assert.ok(reachable.has(p.id), `phase ${p.id} never occurs`);
  }
  assert.strictEqual(reachable.size, season.PHASES.length);
});

test('intensity ramps up to Christmas and decays after New Year', () => {
  const at = (m, d) => {
    const date = new Date(2026, m - 1, d);
    return season.intensityFor(season.phaseFor(date), date);
  };
  // "small small" from the 20th, building to the 25th
  assert.strictEqual(at(12, 20), 1, 'advent starts subtle');
  assert.strictEqual(at(12, 24), 3, 'eve is nearly full');
  assert.strictEqual(at(12, 25), 4, 'Christmas is full');
  assert.strictEqual(at(12, 26), 4, 'boxing day holds');
  assert.strictEqual(at(12, 27), 2, 'build-up eases back');
  assert.strictEqual(at(12, 30), 3, 'countdown lifts again');
  assert.strictEqual(at(1, 1), 4, 'new year is full');
  // nyweek fades: Jan 2-3 keep a little, the rest thins to 1
  const jan2 = new Date(2027, 0, 2);
  const jan7 = new Date(2027, 0, 7);
  assert.strictEqual(season.intensityFor(season.phaseFor(jan2), jan2), 2);
  assert.strictEqual(season.intensityFor(season.phaseFor(jan7), jan7), 1);
});

test('intensity is 0 when there is no phase', () => {
  const date = new Date(2026, 5, 15);
  assert.strictEqual(season.intensityFor(season.phaseFor(date), date), 0);
});

test('daysUntilChristmas counts down then goes negative', () => {
  const at = (m, d) => season.daysUntilChristmas(new Date(2026, m - 1, d));
  assert.strictEqual(at(12, 20), 5);
  assert.strictEqual(at(12, 24), 1);
  assert.strictEqual(at(12, 25), 0);
  assert.strictEqual(at(12, 26), -1);
  assert.strictEqual(at(12, 31), -6);
});

test('a preview query string cannot leave the app stuck in a season', () => {
  const fake = { documentElement: { setAttribute() {}, removeAttribute() {} } };
  // Unknown id -> falls back to the real date (June = off)
  const june = new Date(2026, 5, 15);
  assert.strictEqual(season.apply(fake, june, '?season=nonsense'), null);
  // Out-of-range intensity is ignored, not applied
  const out = season.apply(fake, june, '?season=christmas&intensity=99');
  assert.strictEqual(out.id, 'christmas');
  assert.strictEqual(out.intensity, 4, 'bad intensity falls back to the phase value');
  // A valid preview still works
  const ok = season.apply(fake, june, '?season=boxing&intensity=2');
  assert.strictEqual(ok.id, 'boxing');
  assert.strictEqual(ok.intensity, 2);
});

test('apply() writes and clears both attributes', () => {
  const attrs = {};
  const doc = {
    documentElement: {
      setAttribute: (k, v) => { attrs[k] = v; },
      removeAttribute: (k) => { delete attrs[k]; },
    },
  };
  season.apply(doc, new Date(2026, 11, 25), '');
  assert.strictEqual(attrs['data-season'], 'christmas');
  assert.strictEqual(attrs['data-season-intensity'], '4');

  season.apply(doc, new Date(2026, 5, 15), '');
  assert.ok(!('data-season' in attrs), 'off removes data-season');
  assert.ok(!('data-season-intensity' in attrs), 'off removes the intensity');
});

/* ── 2. Wiring: every page loads the skin ───────────────────────────────── */

const PAGES = [
  'index.html', 'login.html', 'signup.html', 'join.html', 'watch.html',
  'privacy.html', 'terms.html', 'cookies.html', 'admin.html', 'dashboard.html',
];

test('every page loads the seasonal CSS and engine', () => {
  for (const page of PAGES) {
    const html = read(page);
    // Match the actual tags, not the filename — the filename also appears in
    // the explanatory comment above them, so a substring check passes even
    // when the real <link> has been deleted.
    assert.ok(/<link[^>]+href="nexa-season\.css"/.test(html),
      page + ' is missing the nexa-season.css <link>');
    assert.ok(/<script[^>]+src="nexa-season\.js"/.test(html),
      page + ' is missing the nexa-season.js <script>');
    assert.ok(/<script[^>]+src="nexa-season-ui\.js"/.test(html),
      page + ' is missing the nexa-season-ui.js <script>');
  }
});

test('the engine is synchronous in <head>, the UI layer is deferred', () => {
  for (const page of PAGES) {
    const html = read(page);
    const engine = html.match(/<script[^>]*src="nexa-season\.js"[^>]*>/);
    assert.ok(engine, page + ': engine tag not found');
    assert.ok(!/\bdefer\b|\basync\b/.test(engine[0]),
      page + ': nexa-season.js must be synchronous so data-season exists at first paint');

    const ui = html.match(/<script[^>]*src="nexa-season-ui\.js"[^>]*>/);
    assert.ok(/\bdefer\b/.test(ui[0]), page + ': the UI layer should be deferred');

    // Both must sit before </head> or the attribute lands after first paint.
    assert.ok(html.indexOf('nexa-season.js') < html.indexOf('</head>'),
      page + ': seasonal assets must be inside <head>');
  }
});

test('greeting slots exist on the pages that show one', () => {
  for (const page of ['index.html', 'login.html', 'signup.html', 'dashboard.html']) {
    assert.ok(read(page).includes('data-season-slot="greeting"'),
      page + ' needs a greeting slot');
  }
});

test('the skin ships no remote assets (CSP + offline safe)', () => {
  for (const file of ['nexa-season.css', 'nexa-season-ui.js', 'nexa-season.js']) {
    const src = read(file);
    assert.ok(!/https?:\/\/(fonts\.googleapis|fonts\.gstatic)/.test(src),
      file + ' must not pull Google Fonts (tests/system-font.test.js forbids it)');
    assert.ok(!/<script[^>]+src="https?:/.test(src), file + ' must not load remote scripts');
  }
});

test('reduced motion is honoured by both layers', () => {
  assert.ok(/prefers-reduced-motion/.test(read('nexa-season.css')),
    'the CSS must freeze animations for reduced motion');
  assert.ok(/prefers-reduced-motion/.test(read('nexa-season-ui.js')),
    'the canvas must not run for reduced motion');
});

test('the canvas is explicitly sized (inset alone does not size a <canvas>)', () => {
  const css = read('nexa-season.css');
  const block = css.match(/\.se-season-fx\s*\{[^}]*\}/);
  assert.ok(block, '.se-season-fx rule not found');
  assert.ok(/width:\s*100%/.test(block[0]), 'canvas needs an explicit width');
  assert.ok(/height:\s*100%/.test(block[0]), 'canvas needs an explicit height');
  assert.ok(/pointer-events:\s*none/.test(block[0]), 'canvas must never eat taps');
});

test('the seasonal accent never hijacks the functional palette', () => {
  const css = read('nexa-season.css');
  // Overriding --primary repaints every button and link; gold on white is
  // 2.4:1, so doing it would fail contrast across the whole app.
  assert.ok(!/--primary\s*:/.test(css), 'must not override --primary');
  assert.ok(!/--nx-primary\s*:/.test(css), 'must not override --nx-primary');
});

test('both themes carry an ink that can pass contrast', () => {
  const css = read('nexa-season.css');
  for (const phase of ['advent', 'eve', 'christmas', 'boxing', 'nybuild']) {
    assert.ok(css.includes(`html[data-season="${phase}"]`), 'missing palette: ' + phase);
  }
  // The dark theme must re-declare --se-a for every phase, or gold-on-navy
  // phases inherit a dark ink and disappear.
  const darkInks = css.match(/:root\[data-theme="nexa"\]\[data-season="[a-z]+"\]/g) || [];
  assert.ok(darkInks.length >= 4, 'dark theme needs its own inks');
});

test('the service worker caches the seasonal assets', () => {
  const sw = read('firebase-messaging-sw.js');
  for (const asset of ['/nexa-season.css', '/nexa-season.js', '/nexa-season-ui.js']) {
    assert.ok(sw.includes(asset), 'ASSETS_TO_CACHE is missing ' + asset);
  }
  // A new release must bump CACHE_NAME or devices keep the old copy.
  const m = sw.match(/const CACHE_NAME = '([^']+)'/);
  assert.ok(m, 'CACHE_NAME not found');
  // Assert the cache name is VERSIONED, not that it mentions this particular
  // release. Pinning it to a word ("season") made the check fail on the very
  // next release even though the cache name had been correctly bumped.
  assert.ok(/^nexa-v\d+-/.test(m[1]), 'CACHE_NAME must be versioned (nexa-v<N>-<tag>)');
});

test('CSP allows the self-hosted seasonal assets', () => {
  // Both directives are 'self', so the files need no CSP change — but a future
  // edit that tightens them must not silently block the skin.
  for (const page of ['index.html', 'dashboard.html', 'login.html']) {
    const html = read(page);
    const csp = html.match(/Content-Security-Policy" content="([^"]+)"/);
    assert.ok(csp, page + ': no CSP meta');
    assert.ok(/style-src[^;]*'self'/.test(csp[1]), page + ": style-src must allow 'self'");
    assert.ok(/script-src[^;]*'self'/.test(csp[1]), page + ": script-src must allow 'self'");
  }
});

/* ── 3. Repo hygiene ────────────────────────────────────────────────────── */

test('season files use the repo CRLF convention', () => {
  for (const file of ['nexa-season.css', 'nexa-season-ui.js', 'nexa-season.js']) {
    const buf = fs.readFileSync(path.join(ROOT, file));
    const crlf = (buf.toString('binary').match(/\r\n/g) || []).length;
    const bare = (buf.toString('binary').match(/(^|[^\r])\n/g) || []).length;
    assert.ok(crlf > 0, file + ' should be CRLF');
    assert.strictEqual(bare, 0, file + ' has ' + bare + ' bare LF line endings');
  }
});

test('the CSS is brace-balanced', () => {
  const css = read('nexa-season.css');
  const open = (css.match(/\{/g) || []).length;
  const close = (css.match(/\}/g) || []).length;
  assert.strictEqual(open, close, `unbalanced braces: ${open} open, ${close} close`);
});

test('the engine never throws when the DOM is absent (node/test env)', () => {
  assert.doesNotThrow(() => {
    delete require.cache[require.resolve(path.join(ROOT, 'nexa-season.js'))];
    require(path.join(ROOT, 'nexa-season.js'));
  });
});

/* ── Report ─────────────────────────────────────────────────────────────── */

console.log(`\nseasonal-theme: ${passed} passed, ${failures.length} failed`);
for (const f of failures) console.log('  FAIL ' + f);
process.exit(failures.length ? 1 : 0);
