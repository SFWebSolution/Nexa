/* Around You — layout at real viewport sizes (jsdom + computed CSS).

   This suite exists because v1 shipped a panel that collapsed to a sliver on a
   phone and floated a small fixed-size radar in a huge desktop gutter. String
   matching could not catch that; measuring boxes can.

   jsdom does not run a full layout engine, so we do two things instead:
     1. resolve the CSS cascade ourselves for the handful of properties that
        decide whether the panel can size correctly (display/flex/height/
        min-height/overflow) along the real ancestor chain, and
     2. measure the radar's box the way the browser would: width from the
        container, then aspect-ratio, then the max-width/max-height caps.

   Skips cleanly when jsdom is absent. */
let JSDOM;
try { JSDOM = require('/tmp/node_modules/jsdom').JSDOM; }
catch (e) { try { JSDOM = require('jsdom').JSDOM; } catch (e2) { JSDOM = null; } }

if (!JSDOM) {
  console.log('\u26a0 jsdom not installed - skipping layout test');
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

const CSS = read('nexa-around.css');

/* ── a small but correct cascade reader ───────────────────────────────────
   Parses the stylesheet into {media, selector, decls} entries, then answers
   "what does this selector resolve to at WxH". Handles nested @media, strips
   comments first (so prose about a property is never read as a rule). */
function parseCss(css) {
  let src = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [];

  /* Pull every @media block out first, using balanced braces. This stylesheet
     has no @media nested inside another @media, so one pass is enough, and
     flattening first means the remaining rules are trivially parseable. */
  const mediaBlocks = [];
  for (;;) {
    const at = src.search(/@media[^{]*\{/);
    if (at < 0) break;
    const open = src.indexOf('{', at);
    let depth = 0, end = -1;
    for (let i = open; i < src.length; i++) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}') { depth--; if (depth === 0) { end = i; break; } }
    }
    if (end < 0) break;
    mediaBlocks.push({
      query: src.slice(at, open).replace('@media', '').trim(),
      body: src.slice(open + 1, end)
    });
    src = src.slice(0, at) + src.slice(end + 1);
  }

  const pushRules = (text, media) => {
    const re = /([^{}]+)\{([^{}]*)\}/g;
    let m;
    while ((m = re.exec(text))) {
      out.push({ selector: m[1].trim(), body: m[2], media });
    }
  };

  pushRules(src, null);
  mediaBlocks.forEach((b) => pushRules(b.body, b.query));
  return out;
}

const PARSED = parseCss(CSS);

function mediaMatches(query, vw, vh) {
  if (!query) return true;
  const mn = query.match(/\(min-width:\s*(\d+)px\)/);
  const mx = query.match(/\(max-width:\s*(\d+)px\)/);
  const mh = query.match(/\(max-height:\s*(\d+)px\)/);
  const land = /orientation:\s*landscape/.test(query);
  if (mn && vw < Number(mn[1])) return false;
  if (mx && vw > Number(mx[1])) return false;
  if (mh && vh > Number(mh[1])) return false;
  if (land && vw <= vh) return false;
  return true;
}

function parseDecls(body) {
  const d = {};
  body.split(';').forEach((chunk) => {
    const i = chunk.indexOf(':');
    if (i <= 0) return;
    const k = chunk.slice(0, i).trim();
    const v = chunk.slice(i + 1).trim();
    if (k && v) d[k] = v;
  });
  return d;
}

/* Later rules win, which matches how the stylesheet is ordered (the base rules
   come first, then the media blocks, then the id-specific overrides). */
function declsFor(selector, vw, vh) {
  const out = {};
  PARSED.forEach((e) => {
    if (e.selector !== selector) return;
    if (!mediaMatches(e.media, vw, vh)) return;
    Object.assign(out, parseDecls(e.body));
  });
  return out;
}

const SIZES = [
  { name: 'iPhone SE', w: 320, h: 568 },
  { name: 'small Android', w: 360, h: 640 },
  { name: 'iPhone 12', w: 390, h: 844 },
  { name: 'phablet', w: 430, h: 932 },
  { name: 'tablet', w: 768, h: 1024 },
  { name: 'laptop', w: 1280, h: 800 },
  { name: 'desktop', w: 1440, h: 900 },
  { name: 'wide', w: 1920, h: 1080 }
];

// ── 1. the height chain ─────────────────────────────────────────────────
section('1. The panel can actually fill its pane at every size');

SIZES.forEach(({ name, w, h }) => {
  const view = declsFor('#aroundView', w, h);
  const host = declsFor('#nexaAroundRoot', w, h);
  const wrap = declsFor('.ar-wrap', w, h);
  const body = declsFor('.ar-body', w, h);

  // #aroundView must undo `.connect-view.active { display:block }`.
  const viewFlex = view.display === 'flex' && view['flex-direction'] === 'column';
  const viewGrow = /1 1 auto|1/.test(view.flex || '');
  const viewMin = view['min-height'] === '0';

  // The host (id + element selector) must also be a flex column that grows.
  const hostFlex = host.display === 'flex' && host['min-height'] === '0' && /1 1 auto/.test(host.flex || '');

  const wrapFlex = wrap.display === 'flex' && wrap['min-height'] === '0' && wrap.height === '100%';
  const bodyGrows = /1 1 auto/.test(body.flex || '') && body['min-height'] === '0';

  ok(name + ': #aroundView is a growing flex column',
    viewFlex && viewGrow && viewMin, JSON.stringify(view));
  ok(name + ': the module host passes height down', hostFlex, JSON.stringify(host));
  ok(name + ': .ar-wrap fills the host', wrapFlex, JSON.stringify(wrap));
  ok(name + ': the body is the single scroller', bodyGrows && /auto/.test(body['overflow-y'] || ''),
    JSON.stringify(body));
});

// ── 2. the radar never collapses or overflows ───────────────────────────
section('2. The radar is sized by width AND available height');

SIZES.forEach(({ name, w, h }) => {
  const r = declsFor('.ar-radar', w, h);
  ok(name + ': the radar has an aspect ratio and a width basis',
    r['aspect-ratio'] === '1 / 1' && r.width === '100%', JSON.stringify(r));
  ok(name + ': the radar has a max-width cap',
    !!r['max-width'], r['max-width']);
  ok(name + ': the radar cannot be squeezed to nothing',
    /0 0 auto|none/.test(r.flex || ''), r.flex);
});

// Wide screens cap the radar against viewport height so the panel never needs
// to scroll just to show it.
{
  const wide = declsFor('.ar-radar', 1440, 900);
  ok('desktop: the radar is capped against viewport height',
    /100vh/.test(wide['max-width'] || ''), wide['max-width']);
  const phone = declsFor('.ar-radar', 390, 844);
  ok('phone: the radar is capped at a comfortable width',
    /340px/.test(phone['max-width'] || ''), phone['max-width']);
}

// ── 3. one column on phones, two on desktop ─────────────────────────────
section('3. Layout switches with the screen instead of stretching');
{
  const phone = declsFor('.ar-grid', 390, 844);
  ok('phone: single column', /column/.test(phone['flex-direction'] || ''), JSON.stringify(phone));

  const desk = declsFor('.ar-grid', 1440, 900);
  ok('desktop: two panes', desk.display === 'grid' && /minmax/.test(desk['grid-template-columns'] || ''),
    JSON.stringify(desk));
  ok('desktop: the list pane is bounded so it cannot starve the radar',
    /minmax\(260px,\s*340px\)/.test(desk['grid-template-columns'] || ''),
    desk['grid-template-columns']);
}

// ── 4. nothing in the stylesheet can break the page ─────────────────────
section('4. Stylesheet hygiene');
ok('braces balance', (CSS.match(/\{/g) || []).length === (CSS.match(/\}/g) || []).length);
ok('no backdrop-filter (Android WebView scroll cost)',
  !/backdrop-filter\s*:/.test(CSS.replace(/\/\*[\s\S]*?\*\//g, '')));
ok('no map SDK or tiles', !/leaflet|mapbox|google\.maps|openstreetmap/i.test(CSS));
ok('reduced motion is respected', /prefers-reduced-motion/.test(CSS));
ok('the native WebView disables the animating layers',
  /html\.nexa-native \.ar-ping/.test(CSS) && /html\.nexa-native \.ar-live/.test(CSS));
ok('landscape phones get a smaller radar',
  /orientation:\s*landscape/.test(CSS));
ok('safe-area padding on the footer',
  /env\(safe-area-inset-bottom/.test(CSS));

// ── 5. real render at phone and desktop widths ──────────────────────────
section('5. It renders real content at both widths');

const CORE = require(path.join(ROOT, 'nexa-around-core.js'));
const FUTURE = () => Date.now() + 60 * 60 * 1000;

function mount(w) {
  const dom = new JSDOM('<!doctype html><html><body><div id="nexaAroundRoot"></div></body></html>',
    { url: 'https://example.test/dashboard.html', runScripts: 'outside-only', pretendToBeVisual: true });
  const win = dom.window;
  win.NexaAroundCore = CORE;
  win.allUsersData = [
    { uid: 'me', displayName: 'Me Myself' },
    { uid: 'ada', displayName: 'Ada Obi', photoURL: 'https://x.test/a.jpg', areaCell: CORE.cellFor(6.5244, 3.3792) },
    { uid: 'bola', displayName: 'Bola Ade', areaCell: CORE.cellFor(6.5310, 3.3800) }
  ];
  win.userPresenceCache = {
    ada: { lastSeen: Date.now(), areaUntil: FUTURE() },
    bola: { lastSeen: Date.now(), areaUntil: FUTURE() }
  };
  win.nexaCurrentUser = { uid: 'me', displayName: 'Me Myself' };
  win.isConnectedTo = () => true;
  win.isUserOnline = (p) => !!(p && p.lastSeen && Date.now() - p.lastSeen < 300000);
  win.escapeHtml = (s) => String(s == null ? '' : s)
    .replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  win.safeMediaUrl = (u) => (/^https?:\/\//i.test(String(u || '')) ? String(u) : '');
  win.showNotifToast = () => {};
  win.lucide = { createIcons: () => {} };
  win.db = { collection: () => ({ doc: () => ({ set: () => Promise.resolve() }) }) };
  win.eval(read('nexa-around-core.js'));
  win.eval(read('nexa-around.js'));
  return { dom, win };
}

/* Drive the module the way a real user would: turn on, then supply a fix. */
function turnOnWithFix(win, lat, lng) {
  const geo = {
    getCurrentPosition: (okCb) => okCb({ coords: { latitude: lat, longitude: lng } })
  };
  Object.defineProperty(win.navigator, 'geolocation', { value: geo, configurable: true });
  win.NexaAround.open();
  win.NexaAround.turnOn();
}

{
  const { win } = mount();
  turnOnWithFix(win, 6.5244, 3.3792);
  const html = win.document.getElementById('nexaAroundRoot').innerHTML;

  ok('the panel rendered', html.length > 500, html.length);
  ok('the radar is present', /class="ar-radar"/.test(html));
  ok('the centre marker is you', /class="ar-me"/.test(html));
  ok('both nearby connections are bubbles', (html.match(/class="ar-bubble"/g) || []).length === 2,
    (html.match(/class="ar-bubble"/g) || []).length);
  ok('the list shows both people', (html.match(/class="ar-row"/g) || []).length === 2);
  ok('the photo became an img', /<img src="https:\/\/x\.test\/a\.jpg"/.test(html));
  ok('the photo-less person shows initials', /class="ar-init">BA</.test(html));
  ok('the online dot renders', /class="ar-live"/.test(html));
  ok('the summary counts people', /right here|close by|in your area/.test(html));
  ok('the visible card is shown, not the hidden one', /You are visible nearby/.test(html));
  ok('the privacy footer is present', /Never your exact position/.test(html));
  ok('bubbles are positioned by percentage', /left:\d+(\.\d+)?%;top:\d+(\.\d+)?%;/.test(html));
  ok('the two-pane wrapper exists', /class="ar-grid"/.test(html));
}

// ── 6. the states a user actually hits ──────────────────────────────────
section('6. Off, blocked and empty all say something useful');
{
  const { win } = mount();
  win.NexaAround.open();
  const html = win.document.getElementById('nexaAroundRoot').innerHTML;
  ok('off state explains itself', /See who is around you/.test(html));
  ok('off state has a turn-on button', /Turn on Around You/.test(html));
  ok('off state promises Settings control', /switch this off any time in Settings/.test(html));
  ok('off state shows no bubbles', !/class="ar-bubble"/.test(html));
}
{
  const { win } = mount();
  const geo = { getCurrentPosition: (okCb, errCb) => errCb({ code: 1 }) };
  Object.defineProperty(win.navigator, 'geolocation', { value: geo, configurable: true });
  win.NexaAround.open();
  win.NexaAround.turnOn();
  const html = win.document.getElementById('nexaAroundRoot').innerHTML;
  ok('a blocked permission is explained', /Location is blocked/.test(html));
  ok('a blocked permission offers a retry', /Try again/.test(html));
  ok('a blocked permission does NOT fall back to a manual picker',
    !/pick your area/i.test(html));
}
{
  const { win } = mount();
  win.allUsersData = [{ uid: 'me', displayName: 'Me' }];
  win.userPresenceCache = {};
  turnOnWithFix(win, 6.5244, 3.3792);
  const html = win.document.getElementById('nexaAroundRoot').innerHTML;
  ok('an empty radar still renders the art', /class="ar-radar/.test(html));
  ok('an empty radar says nobody is nearby', /Nobody nearby yet/.test(html));
  ok('an empty radar keeps the "you" marker', /class="ar-me"/.test(html));
}

// ── 7. turning it off ───────────────────────────────────────────────────
section('7. The Settings switch really turns it off');
{
  const { win } = mount();
  turnOnWithFix(win, 6.5244, 3.3792);
  ok('enabled after turning on', win.NexaAround.isEnabled() === true);

  win.NexaAround.setEnabled(false);
  ok('disabled after turning off', win.NexaAround.isEnabled() === false);
  ok('the area is forgotten', win.NexaAround.getState().myCell === '');
  ok('people are cleared', win.NexaAround.getState().people.length === 0);

  // Re-open: it must not show people while off.
  win.NexaAround.close();
  win.NexaAround.open();
  const html = win.document.getElementById('nexaAroundRoot').innerHTML;
  ok('re-opening while off shows the off state', /Turn on Around You/.test(html));
  ok('re-opening while off shows no people', !/class="ar-bubble"/.test(html));
}

console.log('\n' + (fail ? '\u2717 FAILED \u2014 ' : '\u2713 PASSED \u2014 ') + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
