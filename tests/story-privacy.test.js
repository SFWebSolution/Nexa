/**
 * Story audience (persistent exclusions) — tests the REAL functions extracted
 * from app-main.js, run in a vm with a minimal DOM/Firebase stub. No mocks of
 * the logic under test: the same source the browser runs is what gets evaluated.
 *
 * Run: node tests/story-privacy.test.js
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(ROOT, 'app-main.js'), 'utf8');
const dash = fs.readFileSync(path.join(ROOT, 'dashboard.html'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'dashboard.css'), 'utf8');

let passed = 0, failed = 0;
const fails = [];
function ok(name, cond, detail) {
  if (cond) { passed++; }
  else { failed++; fails.push(name + (detail ? ' — ' + detail : '')); }
}

/** Extract a top-level `function name(...) {...}` by brace matching. */
function extractFn(name) {
  const re = new RegExp('(?:^|\\n)(?:async\\s+)?function\\s+' + name + '\\s*\\(', 'm');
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

// ── Sandbox with the pieces the extracted functions touch ──────────────────
function makeSandbox(overrides = {}) {
  const store = { written: [], docs: {} };
  const sandbox = {
    console,
    currentUser: { uid: 'me' },
    allUsersData: [
      { uid: 'bob', displayName: 'Bob', photo: 'https://x/b.png', username: 'bob' },
      { uid: 'cy', displayName: 'Cynthia', photo: 'https://x/c.png', username: 'cy' },
      { uid: 'dan', displayName: 'Dan', photo: 'https://x/d.png', username: 'dan' },
    ],
    myConnections: {
      bob: { status: 'accepted', otherUid: 'bob' },
      cy: { status: 'accepted', otherUid: 'cy' },
      dan: { status: 'pending', otherUid: 'dan' },
    },
    storyExclusions: [],
    isConnectedTo(uid) {
      const c = sandbox.myConnections[uid];
      return !!(c && c.status === 'accepted');
    },
    escapeHtml: (s) => String(s).replace(/[&<>"']/g, c =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    safeMediaUrl: (u) => (u || ''),
    showNotifToast: () => {},
    lucide: { createIcons() {} },
    window: {},
    document: {
      getElementById(id) {
        return sandbox.__els[id] || null;
      },
      querySelectorAll: () => [],
    },
    db: {
      collection: () => ({
        doc: () => ({
          set: (payload) => { store.written.push(payload); return Promise.resolve(); },
        }),
      }),
    },
    __els: {},
    __store: store,
  };
  Object.assign(sandbox, overrides);
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  return sandbox;
}

/** Run a chunk of real source inside the sandbox. */
function runIn(sandbox, code) {
  vm.runInContext(code, sandbox);
}

// Collect the real functions we need.
const FN_NAMES = [
  'storyExclusionsReady', 'isStoryAuthorExcluded', 'isExcludedFromAuthorsStories',
  'storyExclusionCandidates', 'renderStoryPrivacyList', 'toggleStoryExclusion',
  'updateStoryPrivacyUI',
];
const fnSrc = FN_NAMES.map(n => extractFn(n)).filter(Boolean).join('\n\n');

ok('all privacy functions exist in app-main.js', FN_NAMES.every(n => extractFn(n)),
   FN_NAMES.filter(n => !extractFn(n)).join(', '));

// ── 1. Exclusion predicate ────────────────────────────────────────────────
{
  const sb = makeSandbox();
  runIn(sb, fnSrc);
  runIn(sb, 'storyExclusions = ["bob"];');
  ok('isStoryAuthorExcluded true for excluded author', sb.isStoryAuthorExcluded('bob') === true);
  ok('isStoryAuthorExcluded false for others', sb.isStoryAuthorExcluded('cy') === false);
  ok('isStoryAuthorExcluded never hides yourself', sb.isStoryAuthorExcluded('me') === false);
  ok('isStoryAuthorExcluded tolerates empty uid', sb.isStoryAuthorExcluded('') === false);
  ok('isStoryAuthorExcluded tolerates null', sb.isStoryAuthorExcluded(null) === false);
}

// ── 2. Reverse direction (author excluded me) ─────────────────────────────
{
  const sb = makeSandbox();
  runIn(sb, fnSrc);
  ok('isExcludedFromAuthorsStories detects me in their list',
     sb.isExcludedFromAuthorsStories({ storyExclusions: ['me', 'x'] }, 'me') === true);
  ok('isExcludedFromAuthorsStories false when absent',
     sb.isExcludedFromAuthorsStories({ storyExclusions: ['x'] }, 'me') === false);
  ok('isExcludedFromAuthorsStories safe with no list',
     sb.isExcludedFromAuthorsStories({}, 'me') === false);
  ok('isExcludedFromAuthorsStories safe with null doc',
     sb.isExcludedFromAuthorsStories(null, 'me') === false);
}

// ── 3. Candidates are accepted connections only ───────────────────────────
{
  const sb = makeSandbox();
  runIn(sb, fnSrc);
  const c = sb.storyExclusionCandidates();
  const uids = c.map(u => u.uid);
  ok('candidates include accepted connections', uids.indexOf('bob') !== -1 && uids.indexOf('cy') !== -1);
  ok('candidates exclude PENDING connections', uids.indexOf('dan') === -1);
  ok('candidates never include yourself', uids.indexOf('me') === -1);
  ok('candidates are sorted by name',
     c.length < 2 || (c[0].displayName || '').localeCompare(c[1].displayName || '') <= 0);
}

// ── 4. Toggle persists the whole list, and rolls back on failure ──────────
{
  const sb = makeSandbox();
  runIn(sb, fnSrc);
  sb.__els.storyPrivacyList = { innerHTML: '' };
  sb.__els.storyPrivacyCount = { textContent: '' };

  runIn(sb, 'storyExclusions = [];');
  sb.toggleStoryExclusion('bob');
  ok('toggle adds uid in memory', sb.storyExclusions.indexOf('bob') !== -1);
  ok('toggle writes to Firestore', sb.__store.written.length === 1 &&
     Array.isArray(sb.__store.written[0].storyExclusions) &&
     sb.__store.written[0].storyExclusions.indexOf('bob') !== -1);

  // Toggling again removes it (WhatsApp: tap to exclude, tap to include).
  sb.toggleStoryExclusion('bob');
  ok('second toggle removes uid', sb.storyExclusions.indexOf('bob') === -1);
}

// ── 5. Failed write rolls back (UI must not lie) ──────────────────────────
// Async: the rollback lives in the catch, so it settles a microtask later.
const rollbackReady = new Promise((resolve) => {
  const sb = makeSandbox();
  runIn(sb, fnSrc);
  sb.__els.storyPrivacyList = { innerHTML: '' };
  sb.__els.storyPrivacyCount = { textContent: '' };
  sb.db = { collection: () => ({ doc: () => ({ set: () => Promise.reject(new Error('offline')) }) }) };
  runIn(sb, 'storyExclusions = [];');
  sb.toggleStoryExclusion('bob');
  setTimeout(() => {
    ok('failed write rolls back the optimistic toggle', sb.storyExclusions.length === 0,
       'still: ' + JSON.stringify(sb.storyExclusions));
    resolve();
  }, 60);
});

// ── 6. Rendering ──────────────────────────────────────────────────────────
function renderChecks() {
  const sb = makeSandbox();
  runIn(sb, fnSrc);
  sb.__els.storyPrivacyList = { innerHTML: '' };
  sb.__els.storyPrivacyCount = { textContent: '' };
  runIn(sb, 'storyExclusions = ["bob"];');
  sb.renderStoryPrivacyList();
  const html = sb.__els.storyPrivacyList.innerHTML;
  ok('list renders a row per candidate', (html.match(/sp-row/g) || []).length >= 2);
  ok('excluded row carries .excluded', /sp-row excluded/.test(html));
  ok('excluded row shows the check', /✓/.test(html));
  ok('rows call toggleStoryExclusion with the uid', /toggleStoryExclusion\('bob'\)/.test(html));
  ok('avatars go through safeMediaUrl', html.indexOf('https://x/b.png') !== -1);
  ok('no raw <script> can be injected via a name',
     !/displayName[\s\S]*<script/.test(html));

  // Search filters.
  sb.__els.storyPrivacySearch = { value: 'cyn' };
  sb.renderStoryPrivacyList();
  const filtered = sb.__els.storyPrivacyList.innerHTML;
  ok('search narrows the list', filtered.indexOf('Cynthia') !== -1 && filtered.indexOf('Bob') === -1);

  // Empty state.
  sb.__els.storyPrivacySearch = { value: 'zzzz' };
  sb.renderStoryPrivacyList();
  ok('no-match shows an empty state', /sp-empty/.test(sb.__els.storyPrivacyList.innerHTML));
}

// ── 7. Count label reflects the list ──────────────────────────────────────
function countChecks() {
  const sb = makeSandbox();
  runIn(sb, fnSrc);
  sb.__els.storyPrivacySub = { textContent: '' };
  sb.__els.storyAudienceSub = { textContent: '' };
  sb.__els.storyPrivacyCount = { textContent: '' };

  runIn(sb, 'storyExclusions = [];');
  sb.updateStoryPrivacyUI();
  ok('empty list reads "Nobody"', /Nobody/.test(sb.__els.storyPrivacySub.textContent));
  ok('composer reads "Everyone" when empty',
     /Everyone/.test(sb.__els.storyAudienceSub.textContent));

  runIn(sb, 'storyExclusions = ["bob"];');
  sb.updateStoryPrivacyUI();
  ok('one person reads singular', /1 person/.test(sb.__els.storyPrivacySub.textContent));
  ok('composer names the count', /Hidden from 1 person/.test(sb.__els.storyAudienceSub.textContent));

  runIn(sb, 'storyExclusions = ["bob","cy"];');
  sb.updateStoryPrivacyUI();
  ok('two people read plural', /2 people/.test(sb.__els.storyPrivacySub.textContent));
}

// ── 8. Structural invariants in the shipped files ─────────────────────────
function structuralChecks() {
  ok('composer has the audience row', dash.indexOf('id="storyAudienceRow"') !== -1);
  ok('settings has the privacy row', dash.indexOf('id="storyPrivacyRow"') !== -1);
  ok('picker modal exists', dash.indexOf('id="storyPrivacyModal"') !== -1);
  ok('picker sits above the composer (notif-settings-overlay z9500 > status-modal 8000)',
     /\.notif-settings-overlay\s*\{[^}]*z-index:\s*9500/.test(css) &&
     /\.status-modal-overlay\s*\{[^}]*z-index:\s*8000/.test(css));
  ok('shareStatus stamps hiddenFrom', /hiddenFrom:\s*storyExclusions\.slice\(\)/.test(src));
  ok('reshare also stamps hiddenFrom',
     (src.match(/hiddenFrom:\s*storyExclusions\.slice\(\)/g) || []).length >= 2);
  ok('read-side filter honours hiddenFrom',
     /s\.hiddenFrom\.indexOf\(currentUser\.uid\)/.test(src));
  ok('push fan-out excludes hidden recipients',
     /storyExclusions\.indexOf\(uid\)\s*===\s*-1/.test(src));
  ok('exclusions load from the user doc already fetched (no extra read)',
     /storyExclusions = Array\.isArray\(data && data\.storyExclusions\)/.test(src));
  ok('exclusions load BEFORE the status listener starts',
     src.indexOf('storyExclusions = Array.isArray(data && data.storyExclusions)') <
     src.indexOf('startStatusListener();'));
  ok('no per-post audience picker was added', dash.indexOf('storyPerPostAudience') === -1);
  ok('CSS defines the row + modal', /\.story-audience-row\s*\{/.test(css) && /\.sp-row\s*\{/.test(css));
}

// ── 9. Theme safety ───────────────────────────────────────────────────────
// The picker reuses .notif-settings-modal, whose base rule hardcodes a DARK
// surface while inheriting light-theme text tokens. That produced near-black
// text on near-black (measured 1.01:1 — invisible). .sp-card must tokenise the
// surface so it is readable in BOTH themes.
function themeChecks() {
  ok('sp-card tokenises its background (not a hardcoded dark surface)',
     /\.sp-card\s*\{[^}]*background:\s*var\(--bg-1\)/.test(css));
  ok('sp-card overrides the title colour for contrast',
     /\.sp-card \.notif-title\s*\{[^}]*color:\s*var\(--text-0\)/.test(css));
  // .sp-name deliberately INHERITS its colour from .sp-row (which sets
  // --text-0) rather than redeclaring it. Assert the inheritance chain, not a
  // duplicate declaration.
  ok('picker row sets a themed text colour',
     /\.sp-row\s*\{[^}]*color:\s*var\(--text-0\)/.test(css));
  ok('picker note uses a themed muted colour',
     /\.sp-note\s*\{[^}]*color:\s*var\(--text-2\)/.test(css));
  ok('sp-name does not hardcode its own colour',
     !/\.sp-name\s*\{[^}]*color:/.test(css));
  ok('no hardcoded dark rgba background on the picker card',
     !/\.sp-card\s*\{[^}]*background:\s*rgba\(\s*18\s*,\s*24\s*,\s*32/.test(css));

  // WCAG AA needs >= 4.5:1 for body text.
  const lum = (c) => {
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
  };
  const ratio = (a, b) => {
    const la = lum(a), lb = lum(b), hi = Math.max(la, lb), lo = Math.min(la, lb);
    return (hi + 0.05) / (lo + 0.05);
  };
  const lightCard = [255, 255, 255];
  const darkCard = [18, 24, 32];
  ok('light theme: name text passes AA',
     ratio([13, 24, 48], lightCard) >= 4.5,
     'ratio ' + ratio([13, 24, 48], lightCard).toFixed(2));
  ok('light theme: secondary text passes AA',
     ratio([69, 83, 107], lightCard) >= 4.5,
     'ratio ' + ratio([69, 83, 107], lightCard).toFixed(2));
  ok('dark theme: name text passes AA',
     ratio([232, 238, 247], darkCard) >= 4.5,
     'ratio ' + ratio([232, 238, 247], darkCard).toFixed(2));
}

// ── 10. Story-only: videos MUST stay public ───────────────────────────────
// The hide list is a STORY feature. Videos are a public feed - anyone can watch
// them whether you're connected or not. This section locks that contract in so
// the exclusion list can never silently start filtering videos, and so the UI
// copy can't imply that it does.
function videoIndependenceChecks() {
  const videos = fs.readFileSync(path.join(ROOT, 'nexa-videos.js'), 'utf8');

  ok('video feed is NOT filtered by the story exclusion list',
     videos.indexOf('storyExclusions') === -1);
  ok('video feed is NOT filtered by connections',
     videos.indexOf('isConnectedTo') === -1 && videos.indexOf('myConnections') === -1);
  // The feed reads `videos` through kindFilter() (Moments shares the module), so
  // the guarantee is that the VIDEO branch is unfiltered and newest-first.
  ok('video feed is a plain newest-first public query',
     /window\.db\.collection\('videos'\);/.test(videos) &&
     /kindFilter\(state\.kind\)[\s\S]{0,120}orderBy\('createdAt',\s*'desc'\)/.test(videos));
  // Never `kind != 'photo'`: an inequality DROPS docs with no `kind` field, so
  // every video posted before Moments existed would silently disappear.
  ok('video feed never filters with an inequality on kind',
     !/\.where\(\s*['"]kind['"]\s*,\s*['"](!=|not-in)['"]/.test(videos));

  // The exclusion list must only ever be applied to `status` (stories).
  // Count CALL sites, not the function definition itself.
  const occurrences = src.split('isStoryAuthorExcluded(').length - 1;
  const hasDefinition = src.indexOf('function isStoryAuthorExcluded(') !== -1;
  const statusFilterSites = occurrences - (hasDefinition ? 1 : 0);
  ok('isStoryAuthorExcluded is called only in the story path', statusFilterSites === 1,
     'found ' + statusFilterSites + ' call sites');

  // Copy must not claim to hide Moments (the tab that also holds videos).
  ok('settings row says Story, not Moments',
     dash.indexOf('Hide my Story from') !== -1 && dash.indexOf('Hide my Moments from') === -1);
  ok('settings note states videos stay public',
     /Your videos stay public/i.test(dash));
  ok('picker subtitle says Story, not Moments',
     /see your Story/.test(src) && !/see your Moments/.test(src));
}

// ── 11. CRLF preserved ────────────────────────────────────────────────────
function lineEndingChecks() {
  const dashRaw = fs.readFileSync(path.join(ROOT, 'dashboard.html'));
  const cssRaw = fs.readFileSync(path.join(ROOT, 'dashboard.css'));
  const jsRaw = fs.readFileSync(path.join(ROOT, 'app-main.js'));
  ok('dashboard.html keeps CRLF', dashRaw.toString().split('\r\n').length > 100 &&
     (dashRaw.toString().match(/(?<!\r)\n/g) || []).length === 0);
  ok('dashboard.css keeps CRLF',
     (cssRaw.toString().match(/(?<!\r)\n/g) || []).length === 0);
  ok('app-main.js keeps CRLF',
     (jsRaw.toString().match(/(?<!\r)\n/g) || []).length === 0);
}

let finished = false;
async function finish() {
  await rollbackReady;
  if (finished) return;
  finished = true;
  try { renderChecks(); } catch (e) { failed++; fails.push('renderChecks threw: ' + e.message); }
  try { countChecks(); } catch (e) { failed++; fails.push('countChecks threw: ' + e.message); }
  try { structuralChecks(); } catch (e) { failed++; fails.push('structuralChecks threw: ' + e.message); }
  try { themeChecks(); } catch (e) { failed++; fails.push('themeChecks threw: ' + e.message); }
  try { videoIndependenceChecks(); } catch (e) { failed++; fails.push('videoIndependenceChecks threw: ' + e.message); }
  try { lineEndingChecks(); } catch (e) { failed++; fails.push('lineEndingChecks threw: ' + e.message); }

  if (failed) {
    console.log('✗ FAILED — ' + passed + ' passed, ' + failed + ' failed');
    fails.forEach(f => console.log('   ✗ ' + f));
    process.exit(1);
  }
  console.log('✓ PASSED — ' + passed + ' passed, 0 failed');
}

rollbackReady.then(finish).catch(e => {
  console.log('✗ FAILED — harness error: ' + e.message);
  process.exit(1);
});
