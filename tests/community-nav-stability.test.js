/**
 * Community tab: navigation and info-panel stability.
 *
 * Reported: (1) opening a group or channel from Community threw the user into
 * the Chats tab, and (2) checking a group's info made the panel "shake".
 *
 * (1) Two causes. `syncTabToOpenConversation()` hard-coded 'chats' for every
 *     conversation kind, so a group/channel opened from Community forced the
 *     rail back to Chats and also undid the notification deep-link that
 *     deliberately switches to Community first. And leaving/deleting a
 *     group/channel called `resetCommunityChatMode()`, which resets the chat
 *     mode but says nothing about the tab, so the user was left wherever they
 *     were - usually Chats.
 *
 * (2) `openGroupInfo()` called `modal.classList.add('active')` only AFTER
 *     awaiting the members round-trip, and the shared-media grid was an
 *     unreserved-height element that went from a one-line placeholder to two
 *     rows of square thumbnails. The card is vertically centred, so every late
 *     arrival re-centred it - measured 85px of growth and a -42px top-edge
 *     jump on desktop.
 *
 * Run: node tests/community-nav-stability.test.js
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const APP = read('app-main.js');
const CSS = read('dashboard.css');

let passed = 0, failed = 0;
const fails = [];
function ok(name, cond) {
  if (cond) passed++;
  else { failed++; fails.push(name); }
}
const section = (t) => console.log('\n' + t);

/** Body of a top-level function, by brace matching from its signature. */
function fnBody(name) {
  const start = APP.indexOf('function ' + name + '(');
  if (start === -1) return '';
  const open = APP.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < APP.length; i++) {
    if (APP[i] === '{') depth++;
    else if (APP[i] === '}') {
      depth--;
      if (depth === 0) return APP.slice(start, i + 1);
    }
  }
  return '';
}

/* ── 1. A conversation's tab depends on its kind ───────────────────────── */
section('1. Mode-aware tab routing');

ok('conversationHomeTab exists', /function conversationHomeTab\(mode\)/.test(APP));
{
  const b = fnBody('conversationHomeTab');
  ok('group maps to Community', /'group'/.test(b) && /'community'/.test(b));
  ok('channel maps to Community', /'channel'/.test(b) && /'community'/.test(b));
  ok('everything else maps to Chats', /:\s*'chats'/.test(b));
}
{
  const b = fnBody('syncTabToOpenConversation');
  ok('syncTabToOpenConversation takes a mode', /function syncTabToOpenConversation\(mode\)/.test(APP));
  ok('it routes through conversationHomeTab', /conversationHomeTab\(mode\)/.test(b));
  ok('it is a no-op when already on the target tab', /if \(currentTab !== want\)/.test(b));
  ok('it no longer hard-codes chats', !/switchTab\('chats'\)/.test(b));
}

/* ── 2. Each selector passes its own kind ──────────────────────────────── */
section('2. Selectors pass their kind');

ok("selectChat syncs as 'direct'", /syncTabToOpenConversation\('direct'\)/.test(fnBody('selectChat')));
ok("selectGroupChat syncs as 'group'", /syncTabToOpenConversation\('group'\)/.test(fnBody('selectGroupChat')));
ok("selectChannelFeed syncs as 'channel'", /syncTabToOpenConversation\('channel'\)/.test(fnBody('selectChannelFeed')));

/* ── 3. Leaving/deleting returns to Community ──────────────────────────── */
section('3. Leave / delete return to Community');

ok('returnToCommunity exists', /function returnToCommunity\(\)/.test(APP));
{
  const b = fnBody('returnToCommunity');
  ok('it resets the community chat mode', /resetCommunityChatMode\(\)/.test(b));
  ok('it switches to Community', /switchTab\('community'\)/.test(b));
  ok('it guards against redundant switches', /currentTab !== 'community'/.test(b));
}
ok('leaveCurrentGroup returns to Community',
  /returnToCommunity\(\)/.test(fnBody('leaveCurrentGroup')));
ok('deleteCurrentGroup returns to Community',
  /returnToCommunity\(\)/.test(fnBody('deleteCurrentGroup')));
ok('deleteCurrentChannel returns to Community',
  /returnToCommunity\(\)/.test(fnBody('deleteCurrentChannel')));
ok('leaveCurrentGroup no longer strands the user via bare reset',
  !/resetCommunityChatMode\(\);/.test(fnBody('leaveCurrentGroup')));

/* ── 4. Info panels open before their awaits ───────────────────────────── */
section('4. Info panels open synchronously');

for (const [fn, modalId] of [['openGroupInfo', 'groupInfoModal'], ['openChannelInfo', 'channelInfoModal']]) {
  const b = fnBody(fn);
  ok(fn + ' exists', !!b);
  const activeAt = b.indexOf("classList.add('active')");
  ok(fn + ' shows the modal', activeAt !== -1);
  const firstAwait = b.indexOf('await ');
  ok(fn + ' shows the modal BEFORE the first await',
    activeAt !== -1 && (firstAwait === -1 || activeAt < firstAwait));
  ok(fn + ' has no duplicate modal activation',
    (b.match(/classList\.add\('active'\)/g) || []).length === 1);
  ok(fn + ' references ' + modalId, new RegExp(modalId).test(b));
}

/* ── 5. The card geometry cannot jump ──────────────────────────────────── */
section('5. Card geometry is stable');

ok('the comm modal overlay is top-anchored, not centred',
  /\.comm-modal-overlay \{[^}]*align-items: flex-start/.test(CSS));
ok('the overlay reserves a top offset',
  /\.comm-modal-overlay \{[^}]*padding-top: max\(16px, 4vh\)/.test(CSS));
ok('the card has a STABLE height, not a content-sized one',
  /\.comm-modal-card \{[^}]*height: calc\(100vh - max\(16px, 4vh\) - 16px\)/.test(CSS));
ok('the info scroller is a shrinking flex child (min-height:0)',
  /\.comm-info-scroll \{[^}]*min-height: 0/.test(CSS));
ok('the card is capped to the space below the anchor',
  /max-height: calc\(100vh - max\(16px, 4vh\) - 16px\)/.test(CSS));
ok('the cap is re-asserted AFTER the base 90vh rule', (() => {
  const base = CSS.indexOf('.comm-modal-card {');
  const cap = CSS.indexOf('max-height: calc(100vh - max(16px, 4vh) - 16px)');
  return base !== -1 && cap > base;
})());
ok('the shared-media grid reserves its height up front',
  /\.comm-media-grid \{[^}]*min-height: 132px/.test(CSS));
ok('the media grid aligns to the start so the placeholder sits at the top',
  /\.comm-media-grid \{[^}]*align-content: start/.test(CSS));

/* ── 5b. The entrance animation must not scale the card ───────────────
   Frame-tracing a real open showed the card scaling 0.92 -> 1.004 -> 1.0
   because `commModalPop` used `scale(0.92)` with `var(--spring)`, whose
   overshoot is 1.4. On an ~848px panel that sweeps each edge ~34px and pushes
   past 100% before settling - the panel lunges and wobbles, which is what the
   user saw as "it shakes when I open the group details". A scale entrance is
   fine for a small dialog; it is wrong for a tall panel. The animation is now
   a short fade + 8px slide on a non-overshooting curve, so the card's height is
   constant for the whole entrance.
   Do NOT put `scale()` back into commModalPop or re-apply `var(--spring)` to it. */
section('5b. The comm modal entrance does not scale');

{
  /* The entrance is an OPACITY CROSS-FADE ONLY.
     It used to pair the fade with an 8px translateY slide. Measured
     frame-by-frame, that slide was the ONLY thing moving in the panel (the
     card's box was already locked: top/left/width/height spans all 0), and on
     a phone an 8px vertical hop on open reads as the panel "shaking once"
     before it settles. The 1:1 Chat Info drawer feels right precisely because
     nothing but opacity changes, so the group/channel card now matches it.
     Do NOT reintroduce a transform here - if this ever needs to move, it has
     to move for the whole duration, not hop and stop. */
  // `[^}]*` would stop at the first inner rule's closing brace, so match to
  // the end of the whole block instead.
  const kf = (CSS.match(/@keyframes commModalFade \{[\s\S]*?\n\}/) || [''])[0];
  ok('commModalFade exists', kf.length > 0);
  ok('the entrance does not scale the card', !/scale\(/.test(kf));
  ok('the entrance does not translate the card', !/translate[XY]?\(/.test(kf));
  ok('the entrance fades in', /opacity:\s*0/.test(kf) && /opacity:\s*1/.test(kf));
  ok('the old translating pop keyframes are gone', !/commModalPop/.test(CSS));

  const rule = (CSS.match(/\.comm-modal-card \{[\s\S]*?\}/g) || []).join('\n');
  ok('the card animation does not use the overshooting --spring token',
    !/animation:\s*commModalFade[^;]*var\(--spring\)/.test(CSS));
  ok('the entrance is short enough not to read as movement',
    /animation:\s*commModalFade\s+0\.1[0-9]s/.test(CSS));
  ok('the backdrop fades with the card (no one-frame flash)',
    /\.comm-modal-overlay\.active\s*\{[^}]*animation:\s*commModalFade/.test(CSS));
}

/* ── 6. Line endings ───────────────────────────────────────────────────── */
section('6. Line endings');
for (const f of ['app-main.js', 'dashboard.css']) {
  const raw = fs.readFileSync(path.join(ROOT, f), 'utf8');
  const bareLf = (raw.match(/(?<!\r)\n/g) || []).length;
  ok(f + ' is CRLF throughout', bareLf === 0);
}

/* ── Summary ───────────────────────────────────────────────────────────── */
console.log('');
if (failed) {
  console.log('FAILED:');
  fails.forEach((f) => console.log('  - ' + f));
  console.log('\n✗ FAILED — ' + passed + ' passed, ' + failed + ' failed');
  process.exit(1);
}
console.log('✓ PASSED — ' + passed + ' passed, 0 failed');
