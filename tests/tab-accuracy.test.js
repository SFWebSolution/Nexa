/**
 * The tab chrome must always agree with the tab you are on.
 *
 * Reported: "the tab should be accurate, because if I open the app and it
 * shows Chats, the Home tab is the one highlighted". Three things encode
 * "which tab am I on" - the visible `.tab-pane`, the `.s-tab-btn.active` rail
 * highlight and the `.nav-item.active` mobile highlight - and they were being
 * set in different places:
 *
 *   - the markup shipped `.s-tab-btn.active` on Home and `.tab-pane.active`
 *     on Chats, so before any JS ran the two disagreed;
 *   - `currentTab` started as 'chats' but boot never called switchTab(), so
 *     the pane stayed on Chats while the rail stayed on Home forever.
 *
 * Fix: one `applyTabChrome(tabName)` paints all three from a single tab name,
 * `switchTab()` delegates to it, boot calls `switchTab()` once with the
 * landing decision, and the markup default matches the landing tab.
 *
 * Run: node tests/tab-accuracy.test.js
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const APP = read('app-main.js');
const HTML = read('dashboard.html');

let passed = 0, failed = 0;
const fails = [];
function ok(name, cond) {
  if (cond) passed++;
  else { failed++; fails.push(name); }
}
const section = (t) => console.log('\n' + t);

/* ── 1. One painter owns all three signals ─────────────────────────────── */
section('1. A single chrome painter');

ok('applyTabChrome exists', /function applyTabChrome\(tabName\)\s*\{/.test(APP));
ok('it clears and sets the rail highlight',
  /querySelectorAll\('\.s-tab-btn'\)\.forEach\(btn => btn\.classList\.remove\('active'\)\)/.test(APP));
ok('it clears and sets the mobile bar highlight',
  /querySelectorAll\('\.nav-item'\)\.forEach\(item => item\.classList\.remove\('active'\)\)/.test(APP));
ok('it clears and sets the visible pane',
  /querySelectorAll\('\.tab-pane'\)\.forEach\(pane => pane\.classList\.remove\('active'\)\)/.test(APP));
ok('it repaints the mobile nav indicator',
  /try \{ updateNavIndicator\(tabName\); \} catch \(e\) \{\}/.test(APP));

/* switchTab must delegate, not re-implement. */
{
  const body = APP.slice(APP.indexOf('function switchTab(tabName)'));
  const head = body.slice(0, body.indexOf('}', body.indexOf('applyTabChrome(tabName)')));
  ok('switchTab calls applyTabChrome', /applyTabChrome\(tabName\);/.test(body.slice(0, 800)));
  ok('switchTab no longer sets the rail highlight itself',
    !/s-tab-btn.*remove\('active'\)/.test(body.slice(0, 1200)));
  ok('switchTab no longer sets the pane itself',
    !/tab-pane.*remove\('active'\)/.test(body.slice(0, 1200)));
}

/* ── 2. The landing tab is Home, and boot says so ──────────────────────── */
section('2. Landing tab');

ok("currentTab defaults to Home ('stories')", /let currentTab = 'stories';/.test(APP));
ok('boot picks the landing tab from what was auto-reopened',
  /const landOnChats = !!\(selectedUser \|\| selectedGroup \|\| selectedChannel\);/.test(APP));
ok('boot switches to Chats when content was reopened',
  /switchTab\(landOnChats \? 'chats' : 'stories'\)/.test(APP));
ok('the landing switch happens before the paint milestone (no visible correction)',
  /switchTab\(landOnChats \? 'chats' : 'stories'\)[\s\S]{0,120}nexaBootStep\('paint'\)/.test(APP));

/* ── 3. The markup default must agree with the landing tab ─────────────── */
section('3. Markup default');

ok('exactly one pane is active in the markup',
  (HTML.match(/class="tab-pane active"/g) || []).length === 1);
ok('the active pane is Home',
  /class="tab-pane active" id="tabPaneStories"/.test(HTML));
ok('exactly one rail button is active in the markup',
  (HTML.match(/class="s-tab-btn active"/g) || []).length === 1);
ok('the active rail button is Home',
  /class="s-tab-btn active" id="sTabStories"/.test(HTML));
ok('exactly one mobile nav item is active in the markup',
  (HTML.match(/class="nav-item active"/g) || []).length === 1);
ok('the active mobile item is Home',
  /class="nav-item active" id="navBtnStories"/.test(HTML));

/* ── 3b. Opening a conversation moves the highlight to its tab ───────
   A conversation has to move the highlight with it - otherwise the rail points
   at the tab you came from while you read it. Which tab depends on the KIND:
   a 1:1 chat lives under Chats, but a group or channel renders in #chatArea
   (a sibling of the panes) with Community staying the active tab. Forcing
   'chats' for every kind is what threw users out of Community. */
section('3b. Opening a conversation syncs the tab');

ok('syncTabToOpenConversation exists', /function syncTabToOpenConversation\(mode\)/.test(APP));
ok('it is a no-op when already on the target tab',
  /if \(currentTab !== want\) switchTab\(want\)/.test(APP));
ok('conversationHomeTab maps groups and channels to Community',
  /function conversationHomeTab\(mode\)[\s\S]{0,200}'community'[\s\S]{0,80}'chats'/.test(APP));

{
  const expectations = [
    ['selectChat', "'direct'"],
    ['selectGroupChat', "'group'"],
    ['selectChannelFeed', "'channel'"],
  ];
  expectations.forEach(([fn, mode]) => {
    const body = APP.slice(APP.indexOf('function ' + fn + '('));
    ok(fn + ' syncs the tab as ' + mode,
      body.slice(0, 3000).indexOf('syncTabToOpenConversation(' + mode + ')') !== -1);
  });
}

/* ── 4. Every tab has the three ids the painter derives ────────────────── */
section('4. Ids exist for every tab');

['stories', 'chats', 'connect', 'community', 'settings'].forEach((tab) => {
  const suf = tab.charAt(0).toUpperCase() + tab.slice(1);
  ok('rail button exists for ' + tab, HTML.indexOf('id="sTab' + suf + '"') !== -1);
  ok('mobile button exists for ' + tab, HTML.indexOf('id="navBtn' + suf + '"') !== -1);
  ok('pane exists for ' + tab, HTML.indexOf('id="tabPane' + suf + '"') !== -1);
});

/* ── 5. Line endings ───────────────────────────────────────────────────── */
section('5. Line endings');
['app-main.js', 'dashboard.html'].forEach((f) => {
  const raw = fs.readFileSync(path.join(ROOT, f));
  ok(f + ' keeps CRLF', (raw.toString().match(/(?<!\r)\n/g) || []).length === 0);
});

if (failed) {
  console.log('\n✗ FAILED — ' + passed + ' passed, ' + failed + ' failed');
  fails.forEach((f) => console.log('   ✗ ' + f));
  process.exit(1);
}
console.log('\n✓ PASSED — ' + passed + ' passed, 0 failed');
