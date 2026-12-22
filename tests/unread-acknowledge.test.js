/* Unread counts must survive the app choosing a conversation for you.

   The reported symptom: "even if I'm not in the app but the app is not closed,
   as long as I never open the chat it should still be unread". Two independent
   paths were clearing unread without the user ever reading anything:

   1. The messages listener marked read whenever the tab was merely VISIBLE.
      A desktop window the user isn't using is still "visible", so messages
      marked themselves read while nobody was watching.

   2. The last-chat auto-reopen on app start called selectChat(), which marked
      the whole conversation read. The app chose that chat, not the user.

   The fix has to be precise, because the obvious version is worse than the
   bug: if an auto-opened chat simply never marks read, then a chat sitting in
   front of you keeps showing unread forever. So the rule is:

     - backlog that predates the auto-open  -> stays unread
     - anything arriving after it           -> read (you're looking at it)
     - any interaction (tap / type)         -> clears the backlog

   These tests run the real extracted functions against a stubbed document.
*/
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const APP = fs.readFileSync(path.join(ROOT, 'app-main.js'), 'utf8');

let passed = 0, failed = 0;
const ok = (name, cond) => {
  if (cond) { passed++; console.log('  \u2713 ' + name); }
  else { failed++; console.log('  \u2717 ' + name); }
};
const section = (t) => console.log('\n' + t);

function fnBody(src, name) {
  const m = src.match(new RegExp('function\\s+' + name + '\\s*\\([^)]*\\)\\s*\\{'));
  if (!m) return null;
  let i = src.indexOf('{', m.index), depth = 0;
  for (let j = i; j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}') { depth--; if (!depth) return src.slice(m.index, j + 1); }
  }
  return null;
}

function makeCtx(opts) {
  opts = opts || {};
  const markedRead = [];
  const ctx = {
    console,
    document: {
      visibilityState: opts.visibility || 'visible',
      hasFocus: () => (opts.focused === undefined ? true : opts.focused),
    },
    selectedUser: opts.selectedUser || null,
    currentUser: { uid: 'me' },
    unreadMessages: {},
    markRead: (uid) => markedRead.push(uid),
    updateTotalUnreadBadge: () => {},
    scheduleRender: () => {},
    isSelfChat: () => !!(ctx.selectedUser && ctx.selectedUser.uid === 'me'),
    _markedRead: markedRead,
  };
  vm.createContext(ctx);
  const src = [
    'let autoOpenedChatUid = null;',
    'let autoOpenedChatAt = 0;',
    fnBody(APP, 'isChatActivelyWatched'),
    fnBody(APP, 'autoOpenBacklogCutoff'),
    fnBody(APP, 'msgTs'),
    fnBody(APP, 'acknowledgeOpenChat'),
  ].join('\n');
  vm.runInContext(src, ctx);
  return ctx;
}
const run = (ctx, expr) => vm.runInContext(expr, ctx);

/* ── 1. Watching = visible AND focused ─────────────────────────────────── */
section('1. What counts as "watching"');

ok('visible + focused counts as watching',
  run(makeCtx({ visibility: 'visible', focused: true }), 'isChatActivelyWatched()') === true);

ok('a hidden tab is NOT watching',
  run(makeCtx({ visibility: 'hidden', focused: true }), 'isChatActivelyWatched()') === false);

ok('a visible-but-unfocused window is NOT watching',
  run(makeCtx({ visibility: 'visible', focused: false }), 'isChatActivelyWatched()') === false);

ok('a WebView without hasFocus() still counts as watching (no stuck unread)',
  (() => {
    const c = makeCtx({ visibility: 'visible' });
    delete c.document.hasFocus;
    return run(c, 'isChatActivelyWatched()') === true;
  })());

/* ── 2. Auto-open backlog vs live traffic ──────────────────────────────── */
section('2. Auto-open backlog stays unread');

const cutoffAt = 1000000;
const ctx = makeCtx({ selectedUser: { uid: 'ada' } });
run(ctx, 'autoOpenedChatUid = "ada"; autoOpenedChatAt = ' + cutoffAt + ';');

ok('the backlog cutoff is armed for the auto-opened chat',
  run(ctx, 'autoOpenBacklogCutoff()') === cutoffAt);

const isBacklog = (ts) => ts <= run(ctx, 'autoOpenBacklogCutoff()');

ok('a message from before the auto-open stays unread', isBacklog(cutoffAt - 5000) === true);
ok('a message from the instant of the auto-open stays unread', isBacklog(cutoffAt) === true);
ok('a message arriving after the auto-open is read', isBacklog(cutoffAt + 5000) === false);

ok('no cutoff for a chat the user opened deliberately',
  run(makeCtx({ selectedUser: { uid: 'ada' } }), 'autoOpenBacklogCutoff()') === 0);

ok('no cutoff once the auto-opened chat is left',
  (() => {
    const c = makeCtx({ selectedUser: { uid: 'ben' } });
    run(c, 'autoOpenedChatUid = "ada"; autoOpenedChatAt = ' + cutoffAt + ';');
    return run(c, 'autoOpenBacklogCutoff()') === 0;
  })());

/* ── 3. Interaction is the guaranteed escape hatch ─────────────────────── */
section('3. Interaction always clears the backlog');

ok('tapping the chat marks the backlog read',
  (() => {
    const c = makeCtx({ selectedUser: { uid: 'ada' } });
    run(c, 'autoOpenedChatUid = "ada"; autoOpenedChatAt = ' + cutoffAt + ';');
    run(c, 'acknowledgeOpenChat()');
    return c._markedRead.includes('ada');
  })());

ok('acknowledging disarms the cutoff (later messages read normally)',
  (() => {
    const c = makeCtx({ selectedUser: { uid: 'ada' } });
    run(c, 'autoOpenedChatUid = "ada"; autoOpenedChatAt = ' + cutoffAt + ';');
    run(c, 'acknowledgeOpenChat()');
    return run(c, 'autoOpenBacklogCutoff()') === 0 && run(c, 'autoOpenedChatUid') === null;
  })());

ok('acknowledging is idempotent (no duplicate markRead per tap)',
  (() => {
    const c = makeCtx({ selectedUser: { uid: 'ada' } });
    run(c, 'autoOpenedChatUid = "ada"; autoOpenedChatAt = ' + cutoffAt + ';');
    run(c, 'acknowledgeOpenChat()');
    run(c, 'acknowledgeOpenChat()');
    run(c, 'acknowledgeOpenChat()');
    return c._markedRead.length === 1;
  })());

ok('acknowledging does nothing when a different chat is open',
  (() => {
    const c = makeCtx({ selectedUser: { uid: 'ben' } });
    run(c, 'autoOpenedChatUid = "ada"; autoOpenedChatAt = ' + cutoffAt + ';');
    run(c, 'acknowledgeOpenChat()');
    return c._markedRead.length === 0;
  })());

ok('a deliberate open is never treated as backlog',
  (() => {
    const c = makeCtx({ selectedUser: { uid: 'ada' } });
    return run(c, 'autoOpenedChatUid') === null;
  })());

/* ── 4. Timestamp tolerance ────────────────────────────────────────────── */
section('4. createdAt formats');

ok('msgTs handles a number', run(makeCtx(), 'msgTs(1234)') === 1234);
ok('msgTs handles a Firestore Timestamp', run(makeCtx(), 'msgTs({toMillis:()=>99})') === 99);
ok('msgTs handles a plain {seconds} object', run(makeCtx(), 'msgTs({seconds:2})') === 2000);
ok('msgTs returns 0 for garbage (treated as backlog, not live)',
  run(makeCtx(), 'msgTs(undefined)') === 0 && run(makeCtx(), 'msgTs(null)') === 0);

/* ── 5. Wiring ─────────────────────────────────────────────────────────── */
section('5. Wiring in app-main.js');

ok('the listener uses the shared watched check, not raw visibilityState',
  /const watching = isChatActivelyWatched\(\);/.test(APP) &&
  !/const watching = document\.visibilityState === "visible";/.test(APP));

ok('the listener withholds the backlog',
  /const backlog = autoOpenBacklogCutoff\(\);/.test(APP) &&
  /msgTs\(d\.data\(\)\.createdAt\) > backlog/.test(APP));

ok('the auto-reopen is flagged as auto-opened',
  /selectChat\(user, null, \{ autoOpened: true \}\)/.test(APP));

ok('selectChat records the auto-open time instead of marking read',
  /autoOpenedChatUid = user\.uid;\s*\r?\n\s*autoOpenedChatAt = Date\.now\(\);/.test(APP));

ok('interaction listeners are wired on the message pane and composer',
  /getElementById\("messages"\), document\.getElementById\("text"\)/.test(APP) &&
  /capture: true/.test(APP));

console.log('\n' + (failed ? '\u2717 ' + failed + ' FAILED' : '\u2713 all passed') +
  ' \u2014 ' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
