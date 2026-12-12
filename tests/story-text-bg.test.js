/**
 * Story TEXT backgrounds (WhatsApp model) — exercises the REAL functions
 * extracted from app-main.js against a fake DOM, plus the CSS/viewer contract.
 *
 * Product rules protected here:
 *  1. A background is stored as a KEY, never raw CSS. A tampered/unknown value
 *     must not inject style text — it falls back to the original blue.
 *  2. Stories posted BEFORE this feature have no `bg`, so they must render
 *     exactly as they always did (the base .story-text-slide gradient).
 *  3. Light backgrounds must switch to dark text, or white-on-yellow is
 *     unreadable.
 *  4. The picker only applies to text stories — a photo already is its own
 *     background.
 *
 * Run: node tests/story-text-bg.test.js
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(ROOT, 'app-main.js'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'dashboard.css'), 'utf8');
const html = fs.readFileSync(path.join(ROOT, 'dashboard.html'), 'utf8');

let passed = 0, failed = 0;
const fails = [];
function ok(name, cond, detail) {
  if (cond) passed++;
  else { failed++; fails.push(name + (detail ? ' — ' + detail : '')); }
}

/** Extract a nested `function name(...) {...}` by brace matching. */
function extractFn(name) {
  const re = new RegExp('function\\s+' + name + '\\s*\\(', 'm');
  const m = re.exec(src);
  if (!m) return null;
  let i = src.indexOf('{', m.index);
  let depth = 0;
  for (let j = i; j < src.length; j++) {
    const ch = src[j];
    if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (depth === 0) return src.slice(m.index, j + 1); }
  }
  return null;
}

/* ── fake DOM ─────────────────────────────────────────────────────────────── */
function makeEl(tag) {
  const el = {
    tagName: (tag || 'div').toUpperCase(),
    style: {}, dataset: {}, children: [], _cls: new Set(),
    set className(v) { this._cls = new Set(String(v).split(/\s+/).filter(Boolean)); },
    get className() { return Array.from(this._cls).join(' '); },
    classList: {
      add: (c) => el._cls.add(c),
      remove: (c) => el._cls.delete(c),
      contains: (c) => el._cls.has(c),
      toggle: (c, on) => { const want = on === undefined ? !el._cls.has(c) : !!on;
        want ? el._cls.add(c) : el._cls.delete(c); return want; },
    },
    setAttribute(k, v) { if (k === 'data-bg') el.dataset.bg = v; el[k] = v; },
    getAttribute(k) { return k === 'data-bg' ? el.dataset.bg : el[k]; },
    addEventListener(t, fn) { (el._ev = el._ev || {})[t] = fn; },
    appendChild(c) { el.children.push(c); c.parentNode = el; return c; },
    remove() { if (el.parentNode) el.parentNode.children = el.parentNode.children.filter(x => x !== el); },
    querySelector(sel) {
      const want = sel.replace(/^\./, '');
      return el.children.find(c => c._cls && c._cls.has(want)) || null;
    },
    querySelectorAll() { return []; },
    set innerHTML(v) {
      if (v === '') el.children = [];
      el._html = v;
      // Mirror the real DOM: innerHTML also sets textContent (tags stripped).
      el.textContent = String(v == null ? '' : v).replace(/<[^>]*>/g, '');
    },
    get innerHTML() { return el._html || ''; },
    textContent: '',
  };
  return el;
}

function makeSandbox(opts) {
  opts = opts || {};
  const els = {};
  const byId = (id) => {
    if (!els[id]) els[id] = makeEl('div');
    return els[id];
  };
  const document = {
    getElementById: byId,
    createElement: (t) => makeEl(t),
    querySelector: () => null,
    // syncStoryBgActive() looks swatches up through this selector.
    querySelectorAll: (sel) => {
      if (sel === '#storyBgSwatches .story-bg-swatch') return byId('storyBgSwatches').children;
      return [];
    },
  };
  const sandbox = {
    document, console,
    linkify: (t) => String(t == null ? '' : t)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
    statusTab: opts.statusTab || 'text',
  };
  sandbox.window = sandbox;

  // the preset table + statusBgId (they sit between two known markers)
  const a = src.indexOf('const STORY_BG_PRESETS = [');
  const b = src.indexOf('function storyBgPreset(');
  const table = src.slice(a, b);

  const code = [
    table,
    extractFn('storyBgPreset'),
    extractFn('storyBgActive'),
    extractFn('selectStoryBg'),
    extractFn('syncStoryBgActive'),
    extractFn('renderStoryBgSwatches'),
    extractFn('renderStoryTextPreview'),
    extractFn('refreshStoryBgRow'),
  ].join('\n');

  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  sandbox.__els = els;
  sandbox.__byId = byId;
  return sandbox;
}

/* ── 1. the preset table itself ───────────────────────────────────────────── */
{
  const s = makeSandbox();
  const presets = vm.runInContext('STORY_BG_PRESETS', s);
  ok('15 background presets', presets.length === 15, 'got ' + presets.length);
  ok('every preset has an id', presets.every(p => typeof p.id === 'string' && p.id));
  ok('every preset has a css background', presets.every(p => /linear-gradient|#/.test(p.css)));
  ok('every preset declares ink', presets.every(p => p.ink === 'light' || p.ink === 'dark'));
  ok('ids are unique', new Set(presets.map(p => p.id)).size === presets.length);
  ok('ids are CSS-safe tokens', presets.every(p => /^[a-z]+$/.test(p.id)),
    presets.map(p => p.id).filter(id => !/^[a-z]+$/.test(id)).join(','));
  const dark = presets.filter(p => p.ink === 'dark').map(p => p.id);
  ok('light backgrounds exist and use dark ink',
    dark.length >= 4 && dark.includes('sand') && dark.includes('paper'), dark.join(','));
  ok('default classic is the original blue',
    presets[0].id === 'classic' && presets[0].css.includes('#166fe5'));
}

/* ── 2. unknown / tampered key falls back, never injects ──────────────────── */
{
  const s = makeSandbox();
  const p = vm.runInContext("storyBgPreset('nonexistent')", s);
  ok('unknown key falls back to classic', p.id === 'classic');

  const inj = vm.runInContext("storyBgPreset('red;background:url(javascript:alert(1))')", s);
  ok('injected key cannot escape the whitelist', inj.id === 'classic' && !inj.css.includes('javascript'));

  const proto = vm.runInContext("storyBgPreset('__proto__')", s);
  ok('prototype keys do not leak through', proto.id === 'classic' && typeof proto.css === 'string');
}

/* ── 3. picker is text-only ───────────────────────────────────────────────── */
{
  const s = makeSandbox({ statusTab: 'text' });
  ok('text tab -> backgrounds active', vm.runInContext('storyBgActive()', s) === true);
  s.statusTab = 'image';
  ok('photo tab -> backgrounds inactive', vm.runInContext('storyBgActive()', s) === false);
  s.statusTab = 'video';
  ok('video tab -> backgrounds inactive', vm.runInContext('storyBgActive()', s) === false);
}

/* ── 4. selectStoryBg updates state + preview ─────────────────────────────── */
{
  const s = makeSandbox({ statusTab: 'text' });
  const frame = s.__byId('statusStoryFrame');
  const preview = s.__byId('statusPreview');
  const ta = s.__byId('statusTextInput');
  ta.value = 'Hello world';

  vm.runInContext("selectStoryBg('sunset')", s);
  ok('selectStoryBg stores the key', vm.runInContext('statusBgId', s) === 'sunset');
  ok('frame gets the preset gradient', frame.style.background.includes('#ff7a3d'), frame.style.background);
  ok('frame marked as a text story', frame.classList.contains('is-text-story'));

  const live = preview.querySelector('.story-text-live');
  ok('live preview element created', !!live);
  ok('live preview shows the typed text', live && live.textContent === 'Hello world',
    live && live.textContent);
  ok('light-ink preset uses white text', live && live.classList.contains('ink-light'));

  vm.runInContext("selectStoryBg('sand')", s);
  ok('dark-ink preset flips to dark text',
    preview.querySelector('.story-text-live').classList.contains('ink-dark'));
  ok('sand gradient applied', frame.style.background.includes('#fde68a'), frame.style.background);
}

/* ── 5. empty text shows a hint, not an empty canvas ──────────────────────── */
{
  const s = makeSandbox({ statusTab: 'text' });
  const preview = s.__byId('statusPreview');
  s.__byId('statusTextInput').value = '';
  vm.runInContext('renderStoryTextPreview()', s);
  const live = preview.querySelector('.story-text-live');
  ok('empty text shows a hint', !!(live && live.innerHTML.includes('story-text-live-hint')),
    live && live.innerHTML);
}

/* ── 6. leaving the text tab clears the canvas colour ─────────────────────── */
{
  const s = makeSandbox({ statusTab: 'text' });
  const frame = s.__byId('statusStoryFrame');
  const preview = s.__byId('statusPreview');
  vm.runInContext("selectStoryBg('violet')", s);
  ok('canvas coloured before switching', frame.style.background !== '');

  s.statusTab = 'image';
  vm.runInContext('renderStoryTextPreview()', s);
  ok('canvas colour cleared on photo tab', frame.style.background === '', frame.style.background);
  ok('text-story class removed', !frame.classList.contains('is-text-story'));
  ok('live preview removed', !preview.querySelector('.story-text-live'));
}

/* ── 7. swatch row builds once and reflects the active choice ─────────────── */
{
  const s = makeSandbox({ statusTab: 'text' });
  const host = s.__byId('storyBgSwatches');
  vm.runInContext('renderStoryBgSwatches()', s);
  ok('one swatch per preset', host.children.length === 15, 'got ' + host.children.length);
  ok('active swatch marked', host.children.filter(c => c.classList.contains('active')).length === 1);

  // rebuilt call must not duplicate
  vm.runInContext('renderStoryBgSwatches()', s);
  ok('re-render does not duplicate swatches', host.children.length === 15, 'got ' + host.children.length);

  vm.runInContext("selectStoryBg('rose')", s);
  const act = host.children.filter(c => c.classList.contains('active'));
  ok('exactly one active after switching', act.length === 1, 'got ' + act.length);
  ok('active is the chosen one', act[0] && act[0].dataset.bg === 'rose', act[0] && act[0].dataset.bg);
}

/* ── 8. posting stamps the key on the doc ─────────────────────────────────── */
{
  const shareIdx = src.indexOf('statusData.bg = storyBgPreset(statusBgId).id;');
  ok('text story write stamps statusData.bg', shareIdx > -1);
  const around = src.slice(Math.max(0, shareIdx - 400), shareIdx + 200);
  ok('bg is stamped on the text path (near statusData.text)', around.includes('statusData.text'));
  ok('stored value is a preset id, not raw css',
    /statusData\.bg\s*=\s*storyBgPreset\(/.test(src));
  ok('no raw css is ever written to the doc', !/statusData\.bg\s*=\s*['"`]/.test(src));
}

/* ── 9. viewer honours bg and keeps legacy stories unchanged ──────────────── */
{
  const i = src.indexOf('story.type === "text" || story.text');
  ok('viewer text branch found', i > -1);
  const branch = src.slice(i, i + 700);
  ok('viewer applies the saved background', branch.includes('story.bg'));
  ok('viewer whitelists through storyBgPreset', branch.includes('storyBgPreset(story.bg)'));
  // The inline background must be gated on the DOC actually carrying a bg.
  // storyBgPreset() falls back to 'classic', so an unconditional paint would
  // stamp the blue gradient inline on every legacy story and defeat the CSS
  // fallback. Either guard spelling is fine, as long as `story.bg` is tested.
  const guarded = /if\s*\(\s*_bg\s*&&\s*story\.bg\s*\)/.test(branch) ||
                  /if\s*\(\s*story\.bg\s*\)/.test(branch);
  ok('viewer only paints when a bg exists', guarded);
  ok('viewer sets the ink class', branch.includes('"ink-" + _bg.ink'));
  ok('viewer still renders the text', branch.includes('linkify(story.text'));

  // legacy story (no bg) must not get an inline background => CSS gradient wins
  ok('legacy stories get no inline background', guarded,
    'an unguarded paint would put the blue fallback inline and beat the CSS');
}

/* ── 10. CSS contract ─────────────────────────────────────────────────────── */
{
  const flat = css.replace(/\r\n/g, '\n');
  ok('base text slide keeps its gradient (legacy fallback)',
    /\.story-text-slide\s*\{[^}]*linear-gradient/.test(flat));
  ok('dark ink rule for light backgrounds exists', /\.story-text-slide\.ink-dark\s*\{/.test(flat));
  ok('dark ink is actually dark', /\.story-text-slide\.ink-dark\s*\{[^}]*color:\s*#0d1830/i.test(flat));
  ok('live preview is centred on the canvas',
    /\.story-text-live\s*\{[^}]*align-items:\s*center/s.test(flat));
  ok('live preview fills the frame', /\.story-text-live\s*\{[^}]*inset:\s*0/s.test(flat));
  ok('swatch row scrolls horizontally', /\.story-bg-swatches\s*\{[^}]*overflow-x:\s*auto/s.test(flat));
  ok('swatch row hides its scrollbar', /\.story-bg-swatches::-webkit-scrollbar\s*\{[^}]*display:\s*none/s.test(flat));
  // The colour must fill the WHOLE canvas: the stage and the frame both take
  // the is-text-story class, the 9:16 letterbox is dropped and the frame is
  // stretched to the stage. Pinning just `.status-story-frame.is-text-story`
  // let the colour render as a small card floating in black bars.
  ok('text-story colours the stage AND the frame',
    /#statusModalBox\s+\.status-preview-wrap\.is-text-story/.test(flat) &&
    /\.status-preview-wrap\.is-text-story\s+\.status-story-frame/.test(flat));
  ok('text-story canvas drops the card chrome (radius/shadow/margin)',
    /#statusModalBox\s+\.status-preview-wrap\.is-text-story[^{]*\{[^}]*border-radius:\s*0/.test(flat));
  ok('text-story frame is stretched to the stage (no 9:16 letterbox)',
    /storyBgActive\(\)\)\s*\{\s*frame\.style\.width\s*=\s*w\s*\+\s*"px"/s.test(src));
  ok('swatch transitions respect reduced motion',
    /prefers-reduced-motion[^}]*\.story-bg-swatch\s*\{\s*transition:\s*none/s.test(flat));
  ok('no backdrop-filter added (Android jank rule)',
    !/\.story-bg-(row|swatches|swatch)[^{]*\{[^}]*backdrop-filter/.test(flat));
  ok('CSS keeps CRLF line endings', css.includes('\r\n'));
}

/* ── 11. markup contract ──────────────────────────────────────────────────── */
{
  ok('swatch row exists in the composer', html.includes('id="storyBgRow"'));
  ok('swatch host exists', html.includes('id="storyBgSwatches"'));
  ok('row starts hidden (photo is the default tab)',
    /id="storyBgRow"[^>]*style="display:\s*none/.test(html));
  ok('row sits inside the story sheet, before the sticker chip',
    html.indexOf('storyBgRow') < html.indexOf('id="storyStickerPreview"'));
  const rowAt = html.indexOf('id="storyBgRow"');
  ok('swatch row is inside the story composer, not the viewer',
    rowAt > html.indexOf('id="statusModalOverlay"') &&
    rowAt < html.indexOf('<!-- STORY PRIVACY PICKER'),
    'rowAt=' + rowAt);
  ok('dashboard.html keeps CRLF', html.includes('\r\n'));
}

/* ── 12. wiring: every path that should refresh the canvas does ───────────── */
{
  const i = src.indexOf('function switchStatusTab(');
  const body = src.slice(i, i + 1400);
  ok('switchStatusTab refreshes the swatch row', body.includes('refreshStoryBgRow()'));
  ok('switchStatusTab repaints the preview', body.includes('renderStoryTextPreview()'));

  const u = src.indexOf('function updateStoryStickerPreview(');
  const ub = src.slice(u, u + 600);
  ok('typing repaints the text preview', ub.includes('renderStoryTextPreview()'));

  ok('opening the composer resets the background',
    /statusBgId = 'classic';/.test(src));
  const open = src.indexOf('function openStatusModal(');
  ok('reset happens on open, not just at boot',
    src.slice(open, open + 2200).includes("statusBgId = 'classic'"));
}

/* ── 13. exported globals (inline onclick / app entry points) ─────────────── */
{
  ok('selectStoryBg is a top-level function (global)', /^function selectStoryBg\(/m.test(src));
  ok('renderStoryTextPreview is top-level', /^function renderStoryTextPreview\(/m.test(src));
  ok('refreshStoryBgRow is top-level', /^function refreshStoryBgRow\(/m.test(src));
  ok('no inline onclick for swatches (uses addEventListener)',
    !/story-bg-swatch[^`'"]*onclick=/.test(src));
}

/* ── report ───────────────────────────────────────────────────────────────── */
console.log('\n' + '='.repeat(64));
if (failed) {
  console.log('FAILURES:');
  fails.forEach(f => console.log('  ✗ ' + f));
}
console.log('story-text-bg: ' + passed + ' passed, ' + failed + ' failed');
console.log('='.repeat(64));
process.exit(failed ? 1 : 0);
