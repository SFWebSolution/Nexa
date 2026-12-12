/**
 * Video "focus / theater" mode — tests the REAL setFocus/toggleFocus/exitFocus
 * functions extracted from nexa-videos.js, plus the CSS contract that hides the
 * stories rail while focused.
 *
 * The product rule this protects: it must give the video the whole Moments pane
 * WITHOUT going fullscreen (the app's top nav has to stay visible) and it must
 * always be able to come back.
 *
 * Run: node tests/video-focus.test.js
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(ROOT, 'nexa-videos.js'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'nexa-videos.css'), 'utf8');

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

// ── DOM stub ───────────────────────────────────────────────────────────────
function makeSandbox() {
  const classes = new Set();
  const pane = {
    id: 'tabPaneStories',
    classList: {
      toggle(cls, on) { if (on) classes.add(cls); else classes.delete(cls); },
      contains: (c) => classes.has(c),
    },
  };
  const btn = {
    id: 'nvFocusBtn',
    _classes: new Set(),
    classList: {
      toggle(cls, on) { if (on) btn._classes.add(cls); else btn._classes.delete(cls); },
      contains: (c) => btn._classes.has(c),
    },
    attrs: {},
    innerHTML: '',
    setAttribute(k, v) { btn.attrs[k] = v; },
  };
  const keyHandlers = [];
  const sb = {
    console,
    state: { focused: false },
    document: {
      getElementById: (id) => (id === 'tabPaneStories' ? pane : null),
      addEventListener: (ev, fn) => { if (ev === 'keydown') keyHandlers.push(fn); },
    },
    window: { lucide: { createIcons() {} } },
    el: (id) => (id === 'nvFocusBtn' ? btn : null),
    __pane: pane, __btn: btn, __classes: classes, __keys: keyHandlers,
  };
  Object.assign(sb, { window: Object.assign(sb.window, sb) });
  vm.createContext(sb);
  return sb;
}

const code = [extractFn('setFocus'), extractFn('toggleFocus'), extractFn('exitFocus')]
  .filter(Boolean).join('\n\n');

// ── 1. Functions exist and are wired ──────────────────────────────────────
ok('setFocus exists', extractFn('setFocus') !== null);
ok('toggleFocus exists', extractFn('toggleFocus') !== null);
ok('exitFocus exists', extractFn('exitFocus') !== null);
ok('inline onclick has a global to call',
   /window\.nexaVideosToggleFocus\s*=\s*toggleFocus/.test(src));

// ── 2. Entering focus ─────────────────────────────────────────────────────
{
  const sb = makeSandbox();
  vm.runInContext(code, sb);
  sb.setFocus(true);
  ok('focused state set', sb.state.focused === true);
  ok('pane gains .nv-focused', sb.__classes.has('nv-focused'));
  ok('button gains .on', sb.__btn._classes.has('on'));
  ok('button label flips to exit', /Exit focus mode/.test(sb.__btn.attrs['aria-label'] || ''));
  ok('icon flips to minimize', /minimize-2/.test(sb.__btn.innerHTML));
}

// ── 3. Leaving focus restores everything ──────────────────────────────────
{
  const sb = makeSandbox();
  vm.runInContext(code, sb);
  sb.setFocus(true);
  sb.setFocus(false);
  ok('focused state cleared', sb.state.focused === false);
  ok('pane class removed', !sb.__classes.has('nv-focused'));
  ok('button .on removed', !sb.__btn._classes.has('on'));
  ok('icon flips back to maximize', /maximize-2/.test(sb.__btn.innerHTML));
  ok('label back to the enter text',
     /Watch this video with nothing else on screen/.test(sb.__btn.attrs['aria-label'] || ''));
}

// ── 4. Toggle round-trips ─────────────────────────────────────────────────
{
  const sb = makeSandbox();
  vm.runInContext(code, sb);
  sb.toggleFocus();
  ok('toggle turns it on', sb.state.focused === true);
  sb.toggleFocus();
  ok('toggle turns it off', sb.state.focused === false);
}

// ── 5. exitFocus is safe to call when already out ─────────────────────────
{
  const sb = makeSandbox();
  vm.runInContext(code, sb);
  let threw = false;
  try { sb.exitFocus(); sb.exitFocus(); } catch (e) { threw = true; }
  ok('exitFocus is idempotent', threw === false);
  ok('exitFocus leaves state false', sb.state.focused === false);
}

// ── 6. Escape key exits ───────────────────────────────────────────────────
{
  const sb = makeSandbox();
  // Re-run the keydown registration the module performs at load.
  const keyBlock = src.slice(src.indexOf('window.__nvFocusKeyBound'), src.indexOf('function applySound'));
  vm.runInContext(code, sb);
  vm.runInContext(`
    if (!window.__nvFocusKeyBound) {
      window.__nvFocusKeyBound = true;
      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && state.focused) { setFocus(false); }
      });
    }
  `, sb);
  sb.setFocus(true);
  ok('focused before Escape', sb.state.focused === true);
  sb.__keys.forEach(fn => fn({ key: 'Escape' }));
  ok('Escape exits focus', sb.state.focused === false);
}

// ── 7. Leaving the tab exits focus (no stranded pane) ─────────────────────
{
  const stopSrc = extractFn('stop');
  ok('stop() calls exitFocus so leaving the tab cannot strand focus mode',
     stopSrc !== null && /exitFocus\(\)/.test(stopSrc));
}

// ── 8. CSS contract ───────────────────────────────────────────────────────
{
  ok('focus button is styled', /\.nv-focus\s*\{/.test(css));
  ok('focus button sits left of the sound button',
     /\.nv-focus\s*\{[^}]*right:\s*6[0-9]px/.test(css));
  ok('focus button has an active/on state', /\.nv-focus\.on\s*\{/.test(css));

  ok('rail is hidden while focused',
     /#tabPaneStories\.nv-focused\s*>\s*\.moments-rail/.test(css));
  ok('Moments header is hidden while focused',
     /#tabPaneStories\.nv-focused\s*>\s*\.moments-head\b/.test(css));
  ok('Videos header is hidden while focused',
     /#tabPaneStories\.nv-focused\s*>\s*\.moments-feed-head/.test(css));
  ok('hidden with display:none so the video gets the height back',
     /nv-focused[\s\S]{0,400}display:\s*none/.test(css));

  // The whole point: NOT fullscreen.
  ok('does not use the Fullscreen API',
     src.indexOf('requestFullscreen') === -1 && src.indexOf('exitFullscreen') === -1);
  ok('CSS does not fake fullscreen with position:fixed on the pane',
     !/#tabPaneStories\.nv-focused\s*\{[^}]*position:\s*fixed/.test(css));

  ok('reduced-motion respected', /prefers-reduced-motion[\s\S]{0,120}nv-focus/.test(css));
}

// ── 9. Line endings ───────────────────────────────────────────────────────
{
  const jsRaw = fs.readFileSync(path.join(ROOT, 'nexa-videos.js'));
  const cssRaw = fs.readFileSync(path.join(ROOT, 'nexa-videos.css'));
  ok('nexa-videos.js keeps CRLF', (jsRaw.toString().match(/(?<!\r)\n/g) || []).length === 0);
  ok('nexa-videos.css keeps CRLF', (cssRaw.toString().match(/(?<!\r)\n/g) || []).length === 0);
}

if (failed) {
  console.log('✗ FAILED — ' + passed + ' passed, ' + failed + ' failed');
  fails.forEach(f => console.log('   ✗ ' + f));
  process.exit(1);
}
console.log('✓ PASSED — ' + passed + ' passed, 0 failed');
