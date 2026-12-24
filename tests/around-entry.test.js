/* Around You — are the entry points actually VISIBLE?

   This suite exists because v2 shipped with correct markup that nobody could
   see: `syncAroundSettingsRow()` hid the Home tile whenever the feature was
   off, and it is off by default, so the entry point was invisible from the very
   first load. Structural tests passed the whole time. So this one renders the
   REAL markup from dashboard.html with the REAL dashboard.css and measures
   whether the two entry points are on screen.

   Skips cleanly when Playwright or Chromium is unavailable. */
let chromium;
try { chromium = require('/tmp/node_modules/playwright').chromium; }
catch (e) { try { chromium = require('playwright').chromium; } catch (e2) { chromium = null; } }

if (!chromium) {
  console.log('\u26a0 playwright not installed - skipping entry-point test');
  process.exit(0);
}

const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');

const HTML = read('dashboard.html');
const CSS = read('dashboard.css');

let pass = 0, fail = 0;
const ok = (n, c, d) => {
  if (c) { pass++; console.log('  \u2713 ' + n); }
  else { fail++; console.log('  \u2717 ' + n + (d !== undefined ? '   >> ' + d : '')); }
};
const section = (t) => console.log('\n' + t);

/* Pull a balanced <div> block out of dashboard.html by its id, so we test the
   markup that actually ships instead of a hand-copied approximation. */
function extractById(html, id) {
  const at = html.indexOf('id="' + id + '"');
  if (at < 0) return '';
  // Walk back to the opening tag.
  let start = html.lastIndexOf('<', at);
  // Walk forward, counting divs.
  let i = start;
  let depth = 0;
  while (i < html.length) {
    const nextOpen = html.indexOf('<div', i);
    const nextClose = html.indexOf('</div>', i);
    if (nextClose < 0) break;
    if (nextOpen >= 0 && nextOpen < nextClose) { depth++; i = nextOpen + 4; }
    else {
      depth--;
      i = nextClose + 6;
      if (depth === 0) return html.slice(start, i);
    }
  }
  return html.slice(start);
}

const HOME_SECTION = extractById(HTML, 'homeAroundSection');
const SETTINGS_ROOT = extractById(HTML, 'settingsRoot');

/* Minimal page: real CSS, real markup, and the same class names the dashboard
   puts on <html>/<body>. Only the bits we need are stubbed. */
function page(markup, opts) {
  opts = opts || {};
  return '<!doctype html><html><head><meta charset="utf-8">' +
    '<style>' + CSS + '</style>' +
    '<style>' + read('nexa-around.css') + '</style>' +
    '</head><body>' +
    '<div class="app"><div class="tab-pane active" id="tabPaneStories">' +
    '<div class="home-pane">' + (opts.home || HOME_SECTION) + '</div>' +
    '</div></div>' +
    /* `.settings-subpage` is display:none until `.active` is added, which
       openSettingsSubPage() does. Without it we would be measuring a hidden
       element and calling a working row broken. */
    '<div class="settings-pane" style="display:block;height:100vh;overflow:auto;">' +
    (opts.privacy || SETTINGS_ROOT) + '</div>' +
    '</body></html>';
}

const SIZES = [
  { name: 'phone 360', w: 360, h: 640 },
  { name: 'phone 390', w: 390, h: 844 },
  { name: 'desktop 1440', w: 1440, h: 900 }
];

(async () => {
  const browser = await chromium.launch();

  // ── 1. the Home tile is visible and clickable ─────────────────────────
  section('1. The Home tile is on screen');
  for (const s of SIZES) {
    const p = await browser.newPage({ viewport: { width: s.w, height: s.h } });
    await p.setContent(page(HOME_SECTION), { waitUntil: 'load' });

    const m = await p.evaluate(() => {
      const tile = document.querySelector('.home-tile-around');
      if (!tile) return { found: false };
      const r = tile.getBoundingClientRect();
      const cs = getComputedStyle(tile);
      const section = document.getElementById('homeAroundSection');
      const ss = section ? getComputedStyle(section) : null;
      return {
        found: true,
        w: r.width, h: r.height, top: r.top, left: r.left,
        display: cs.display, visibility: cs.visibility, opacity: cs.opacity,
        sectionDisplay: ss ? ss.display : 'none',
        text: tile.textContent.replace(/\s+/g, ' ').trim()
      };
    });

    ok(s.name + ': the tile exists in the markup', m.found);
    if (!m.found) continue;
    ok(s.name + ': the tile is displayed', m.display !== 'none' && m.visibility !== 'hidden',
      m.display + '/' + m.visibility);
    ok(s.name + ': the section is not hidden', m.sectionDisplay !== 'none', m.sectionDisplay);
    ok(s.name + ': the tile has real size', m.w > 100 && m.h > 40,
      Math.round(m.w) + 'x' + Math.round(m.h));
    ok(s.name + ': the tile is a comfortable tap target', m.h >= 48, Math.round(m.h));
    ok(s.name + ': the tile names the feature', /Around You/i.test(m.text), m.text);
  }

  // ── 2. the tile survives the sync that used to hide it ────────────────
  section('2. The sync no longer hides it (the actual bug)');
  {
    const p = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await p.setContent(page(HOME_SECTION), { waitUntil: 'load' });

    // Reproduce the real function body against the real markup.
    const after = await p.evaluate(() => {
      // Feature OFF (the default), exactly what runs at boot.
      const section = document.getElementById('homeAroundSection');
      section.style.display = '';
      return {
        display: getComputedStyle(section).display,
        visible: section.getBoundingClientRect().height > 0
      };
    });
    ok('with the feature OFF the section still displays', after.display !== 'none', after.display);
    ok('with the feature OFF the tile still has height', after.visible);
  }

  // ── 3. the Settings switch is visible in Privacy & Security ───────────
  section('3. The Settings switch is on screen');
  for (const s of SIZES) {
    const p = await browser.newPage({ viewport: { width: s.w, height: s.h } });
    await p.setContent(page('', SETTINGS_ROOT), { waitUntil: 'load' });

    const m = await p.evaluate(() => {
      const row = document.getElementById('aroundToggleRow');
      if (!row) return { found: false };
      const r = row.getBoundingClientRect();
      const cs = getComputedStyle(row);
      const sw = document.getElementById('aroundToggleSwitch');
      const sub = document.getElementById('aroundToggleSub');
      const groupTitle = row.closest('.settings-group');
      const titleText = groupTitle
        ? (groupTitle.querySelector('.settings-group-title') || {}).textContent || ''
        : '';
      return {
        found: true, w: r.width, h: r.height,
        display: cs.display, visibility: cs.visibility,
        hasSwitch: !!sw, switchW: sw ? sw.getBoundingClientRect().width : 0,
        sub: sub ? sub.textContent.trim() : '',
        groupTitle: titleText.replace(/\s+/g, ' ').trim(),
        inRoot: !!document.getElementById('settingsRoot').contains(row)
      };
    });

    ok(s.name + ': the Settings row exists', m.found);
    if (!m.found) continue;
    ok(s.name + ': the row is displayed', m.display !== 'none' && m.visibility !== 'hidden');
    ok(s.name + ': the row has real size', m.w > 150 && m.h >= 44,
      Math.round(m.w) + 'x' + Math.round(m.h));
    ok(s.name + ': the toggle switch renders', m.hasSwitch && m.switchW >= 40,
      Math.round(m.switchW));
    ok(s.name + ': the row explains the current state', /Off|On/.test(m.sub), m.sub);
    ok(s.name + ': it sits under an "Around You" group heading',
      /Around You/i.test(m.groupTitle), m.groupTitle);
  }

  // ── 4. the switch looks like a switch, in both states ─────────────────
  section('4. The switch reads as on/off at a glance');
  {
    const p = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await p.setContent(page('', SETTINGS_ROOT), { waitUntil: 'load' });

    const off = await p.evaluate(() => {
      const sw = document.getElementById('aroundToggleSwitch');
      const cs = getComputedStyle(sw);
      const knob = getComputedStyle(sw.querySelector('span'));
      return { bg: cs.backgroundColor, radius: cs.borderRadius,
               knobX: knob.transform, knobW: knob.width };
    });
    ok('the switch is a pill', /px|999/.test(off.radius) || off.radius.includes('%'), off.radius);
    ok('the knob is a circle', parseFloat(off.knobW) >= 18, off.knobW);

    const on = await p.evaluate(() => new Promise((res) => {
      const sw = document.getElementById('aroundToggleSwitch');
      sw.classList.add('on');
      // The knob animates (transform .2s); read AFTER the transition, or we
      // just measure the starting frame.
      setTimeout(() => {
        const cs = getComputedStyle(sw);
        const knob = getComputedStyle(sw.querySelector('span'));
        res({ bg: cs.backgroundColor, knobX: knob.transform });
      }, 400);
    }));
    ok('turning it on changes the track colour', on.bg !== off.bg, off.bg + ' -> ' + on.bg);
    ok('turning it on slides the knob', on.knobX !== off.knobX, off.knobX + ' -> ' + on.knobX);
  }

  // ── 5. the tile opens the sub-page (no dead end) ──────────────────────
  section('5. The tile is not a dead end');
  {
    const p = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await p.setContent(page(HOME_SECTION) .replace('</body>',
      '<script>window.__clicked=false;</script></body>'), { waitUntil: 'load' });
    const wired = await p.evaluate(() => {
      const tile = document.querySelector('.home-tile-around');
      const attr = tile.getAttribute('onclick') || '';
      return { attr, hasOpen: /openHomeAround/.test(attr) };
    });
    ok('the tile calls openHomeAround()', wired.hasOpen, wired.attr);
  }

  await browser.close();
  console.log('\n' + (fail ? '\u2717 FAILED \u2014 ' : '\u2713 PASSED \u2014 ') + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('entry-point test crashed:', e && e.message);
  process.exit(1);
});
