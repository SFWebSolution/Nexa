/**
 * Notification coverage audit — every event type, every gate, every dedupe.
 *
 * The brief was "confirm ALL notifications work, especially tagging". That is
 * an audit, not a bug hunt: the failure mode here is a path that silently
 * returns early (wrong category gate, self-notification, missing target) and
 * nobody notices until a user says "he tagged me and I got nothing".
 *
 * So this evaluates the REAL sendPushNotification / nexaNotifyEvent /
 * notifyPeerOfMessage from app-main.js and drives every call site through it,
 * asserting the payload that would actually leave the browser.
 *
 * Run: node tests/notification-coverage.test.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const APP = fs.readFileSync(path.join(ROOT, 'app-main.js'), 'utf8');

let pass = 0;
const failures = [];
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  \u2713 ' + name); }
  else { failures.push(name + (extra ? ' -> ' + extra : '')); console.log('  \u2717 ' + name + (extra ? ' -> ' + extra : '')); }
}
function eq(name, actual, expected) {
  ok(name, actual === expected, 'got ' + JSON.stringify(actual) + ', want ' + JSON.stringify(expected));
}

/* Pull a top-level function out of app-main.js.
   The parameter list is matched FIRST: a default parameter like
   `extraData = {}` contains braces, and jumping straight to the first `{`
   lands inside it and truncates the function. */
function extractFn(src, name) {
  const re = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(');
  const m = re.exec(src);
  if (!m) throw new Error('function not found: ' + name);
  let k = m.index + m[0].length - 1;   // at '('
  let pd = 0;
  for (; k < src.length; k++) {
    if (src[k] === '(') pd++;
    else if (src[k] === ')') { pd--; if (pd === 0) break; }
  }
  let i = src.indexOf('{', k);
  let depth = 0;
  for (let j = i; j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}') { depth--; if (depth === 0) return src.slice(m.index, j + 1); }
  }
  throw new Error('unbalanced braces: ' + name);
}
function extractConst(src, name) {
  const re = new RegExp('const\\s+' + name + '\\s*=\\s*([^;]+);');
  const m = re.exec(src);
  if (!m) throw new Error('const not found: ' + name);
  // Return the whole declaration - a bare value is an expression, not a
  // statement, and vm would choke on it.
  return 'const ' + name + ' = ' + m[1] + ';';
}

/* ── Harness: run the real push pipeline, capture what it would send ────── */

function makeHarness(opts) {
  opts = opts || {};
  const sent = [];        // every fetch() body that reached the backend
  const history = [];     // every recordNotificationHistory() entry
  const sandbox = {
    console,
    JSON, Date, Math, String, Number, Array, Object, Promise, encodeURIComponent,
    document: {
      getElementById: () => null,
      querySelector: () => null,
    },
    localStorage: {
      _v: Object.assign({}, opts.localStorage || {}),
      getItem(k) { return k in this._v ? this._v[k] : null; },
      setItem(k, v) { this._v[k] = String(v); },
      removeItem(k) { delete this._v[k]; },
    },
    currentUser: { uid: 'me', displayName: 'Me', email: 'me@x.com' },
    selectedUser: null,
    notificationSettings: Object.assign({
      all: true, messages: true, groups: true, stories: true,
      videos: true, reactions: true, connections: true,
    }, opts.settings || {}),
    BACKEND_URL: 'https://backend.test',
    fetch: (url, init) => {
      sent.push({ url: String(url), body: JSON.parse(init.body) });
      return Promise.resolve({ ok: true });
    },
    nexaAuthHeader: () => Promise.resolve({}),
    console,
  };
  sandbox.window = sandbox;

  const code = [
    extractConst(APP, 'NEXA_NOTIF_TYPES'),
    extractConst(APP, 'HIDE_PREVIEW_KEY'),
    extractFn(APP, 'sendPushNotification'),
    extractFn(APP, 'nexaNotifyEvent'),
    extractFn(APP, 'recordNotificationHistory'),
    extractFn(APP, 'hideNotifPreviewOn'),
    extractFn(APP, 'notifTargetForData'),
    extractFn(APP, 'notifClickAction'),
    extractFn(APP, 'notifIconForData'),
    extractFn(APP, 'notifHistoryIconFor'),
    extractFn(APP, 'nhKindFor'),
    extractFn(APP, '_nhKey'),
    extractFn(APP, '_nhLoad'),
    extractFn(APP, '_nhSave'),
    extractConst(APP, 'NEXA_NOTIF_HISTORY_MAX'),
    ';this.sendPushNotification = sendPushNotification;' +
    'this.nexaNotifyEvent = nexaNotifyEvent;' +
    'this.NEXA_NOTIF_TYPES = NEXA_NOTIF_TYPES;',
  ].join('\n');

  vm.runInNewContext(code, sandbox);
  sandbox.__sent = sent;
  return sandbox;
}

const flush = () => new Promise(r => setTimeout(r, 10));

/* ── 1. Category gates ──────────────────────────────────────────────────── */

(async function run() {

console.log('\n1. Category gates (a disabled category must send NOTHING)');
{
  const cases = [
    ['messages', {}, 'hello', {}, 'msg-1'],
    ['groups', { isGroup: true }, 'group msg', {}, 'g-1'],
    ['stories', { isStory: true }, 'new story', {}, 's-1'],
    ['videos', { isVideo: true }, 'liked your video', {}, 'v-1'],
    ['reactions', { isReaction: true }, 'reacted to your message', {}, 'r-1'],
    ['connections', { isConnect: true }, 'sent you a connection request', {}, 'c-1'],
    ['connections', { isFollow: true }, 'started following you', {}, 'f-1'],
  ];
  for (const [cat, flags, title] of cases) {
    // enabled -> sends
    const on = makeHarness();
    on.sendPushNotification(title, 'body', 'peer', Object.assign({}, flags));
    await flush();
    ok('[' + cat + '] enabled -> push sent', on.__sent.length === 1,
      'sent=' + on.__sent.length);

    // disabled -> silent
    const off = makeHarness({ settings: { [cat]: false } });
    off.sendPushNotification(title, 'body', 'peer', Object.assign({}, flags));
    await flush();
    ok('[' + cat + '] disabled -> no push', off.__sent.length === 0,
      'sent=' + off.__sent.length);
  }
}

/* ── 2. Tagging (@mention) across every surface ─────────────────────────── */

console.log('\n2. Tagging notifications');
{
  // Group @mention: targeted push on top of the group push.
  const h = makeHarness();
  h.sendPushNotification('\uD83D\uDD14 Ada mentioned you', 'In Team: hey @you', null, {
    isGroup: true, isMention: true, recipientUids: ['me2', 'me3'],
  });
  await flush();
  const p = h.__sent[0];
  ok('group @mention sends a push', !!p);
  ok('group @mention targets only the tagged uids',
    JSON.stringify(p && p.body.targetUids) === JSON.stringify(['me2', 'me3']),
    JSON.stringify(p && p.body.targetUids));
  ok('group @mention carries isMention flag', p && p.body.data.isMention === true);
  ok('recipientUids is stripped from the FCM data',
    p && !('recipientUids' in p.body.data));

  // @all: one combined push, expanded at send time.
  const h2 = makeHarness();
  h2.sendPushNotification('\uD83D\uDD14 Ada mentioned @all', 'In Team: hi', null, {
    isGroup: true, isMention: true, mentionAll: true,
    recipientUids: ['a', 'b', 'c'],
  });
  await flush();
  ok('@all sends ONE push to everyone',
    h2.__sent.length === 1 && h2.__sent[0].body.targetUids.length === 3,
    'pushes=' + h2.__sent.length);

  // Video comment @mention.
  const h3 = makeHarness();
  h3.nexaNotifyEvent('Ada', 'mentioned you in a comment',
    { type: 'video', id: 'vid1' },
    { isVideo: true, isVideoComment: true, isMention: true, videoId: 'vid1' },
    'tagged-uid');
  await flush();
  ok('video comment @mention pushes', h3.__sent.length === 1);
  ok('video @mention is flagged isMention',
    h3.__sent[0] && h3.__sent[0].body.data.isMention === true);
  ok('video @mention deep-links to the video',
    /video=vid1/.test((h3.__sent[0] || {}).body?.data?.click_action || ''),
    (h3.__sent[0] || {}).body?.data?.click_action);
}

/* ── 3. Self-notification guards ────────────────────────────────────────── */

console.log('\n3. Never notify yourself');
{
  const h = makeHarness();
  // A comment that @tags you is filtered before the push in sendComment, but
  // the push layer must not be the only guard - assert the call-site filter
  // exists too (checked structurally in section 6).
  h.sendPushNotification('Ada', 'commented on your video', 'me', { isVideo: true });
  await flush();
  // sendPushNotification itself does NOT know about self; the callers filter.
  // Documenting the actual behaviour here so a future refactor is deliberate.
  ok('sendPushNotification sends whatever target it is given (callers filter self)',
    h.__sent.length === 1);
}

/* ── 4. Privacy: hide preview ───────────────────────────────────────────── */

console.log('\n4. Hide-preview privacy');
{
  const h = makeHarness({ localStorage: { [Object.keys({})[0] || 'x']: '0' } });
  // Find the real key name.
  const m = /const\s+HIDE_PREVIEW_KEY\s*=\s*['"]([^'"]+)['"]/.exec(APP);
  ok('HIDE_PREVIEW_KEY is defined', !!m, m && m[1]);

  const hidden = makeHarness({ localStorage: { [m[1]]: '1' } });
  hidden.sendPushNotification('Ada', 'secret message text', 'peer', {});
  await flush();
  eq('hide-preview strips the message body',
    hidden.__sent[0].body.body, 'New message');

  const shown = makeHarness({ localStorage: { [m[1]]: '0' } });
  shown.sendPushNotification('Ada', 'hello there', 'peer', {});
  await flush();
  eq('preview on keeps the body', shown.__sent[0].body.body, 'hello there');

  // Connection events carry no message content - body must survive.
  const conn = makeHarness({ localStorage: { [m[1]]: '1' } });
  conn.sendPushNotification('Ada', 'sent you a connection request', 'peer', { isConnect: true });
  await flush();
  eq('hide-preview keeps connection bodies',
    conn.__sent[0].body.body, 'sent you a connection request');

  // Video events are also exempt (they carry no message text).
  const vid = makeHarness({ localStorage: { [m[1]]: '1' } });
  vid.sendPushNotification('Ada', 'liked your video', 'peer', { isVideo: true });
  await flush();
  eq('hide-preview keeps video bodies', vid.__sent[0].body.body, 'liked your video');
}

/* ── 5. Calls never push ────────────────────────────────────────────────── */

console.log('\n5. Calls');
{
  const h = makeHarness();
  h.sendPushNotification('Incoming Call', 'Ada is calling', 'peer', { isCall: 'true' });
  await flush();
  ok('call pushes are suppressed (in-app ringing instead)', h.__sent.length === 0);

  const h2 = makeHarness();
  h2.sendPushNotification('Video Call from Ada', 'x', 'peer', {});
  await flush();
  ok('a call detected by title is also suppressed', h2.__sent.length === 0);
}

/* ── 6. Structural: every surface has a push call site ──────────────────── */

console.log('\n6. Every notifiable surface is wired');
{
  const videos = fs.readFileSync(path.join(ROOT, 'nexa-videos.js'), 'utf8');

  const checks = [
    ['video like', /notifyVideoAuthor\(id, 'liked your video'/],
    ['video share', /notifyVideoAuthor\(id, 'shared your video'/],
    ['video comment', /commented on your video/],
    ['comment reply', /replied to your comment/],
    ['comment @mention', /mentioned you in a comment/],
    ['follow', /started following you/],
    ['connect request', /sent you a connection request/],
    ['connect accept', /accepted your connection request/],
    ['group add', /added you to the group/],
    ['group @mention', /mentioned you/],
    ['group @all', /mentioned @all/],
    ['story post', /posted a new story/],
    ['story reply', /notifyPeerOfMessage\(storyReplyMsg\)/],
    ['story answer', /notifyPeerOfMessage\(storyAnswerMsg\)/],
    ['1:1 message', /notifyPeerOfMessage\(outMsg\)/],
    ['group invite', /notifyPeerOfMessage\(groupInviteMsg\)/],
    ['channel invite', /notifyPeerOfMessage\(channelInviteMsg\)/],
  ];
  checks.forEach(([name, re]) => {
    ok('push wired: ' + name, re.test(APP) || re.test(videos));
  });

  // Self-filtering at the call sites that can target yourself.
  ok('comment @mention skips self',
    /p\.uid !== myUid\(\)/.test(videos));
  ok('comment @mention skips double-pinging the reply target',
    /!\(reply && reply\.uid === p\.uid\)/.test(videos));
  ok('comment notify skips the video author when you are the author',
    /target !== myUid\(\)/.test(videos));
  ok('video author notify skips self', /target === myUid\(\)\) return/.test(videos));
}

/* ── 7. Notification history coverage ───────────────────────────────────── */

console.log('\n7. Notification history');
{
  const h = makeHarness();
  h.nexaNotifyEvent('Ada', 'mentioned you in a comment',
    { type: 'video', id: 'v9' }, { isVideo: true, isMention: true }, 'peer');
  await flush();
  ok('mention reaches push', h.__sent.length === 1);
  /* The mention above is aimed at 'peer', so THIS device (the sender) must
     file nothing - see the "files NOTHING in my own history" cases below. The
     recipient gets its row through messaging.onMessage / the SW flush, which
     call recordNotificationHistory directly. Exercise that same path here. */
  const senderStore = JSON.parse(h.localStorage.getItem('nexa_notif_history_me') || '{}');
  ok('sender does not file the mention into its own history',
    !(senderStore.items || []).length,
    'items=' + ((senderStore.items || []).length));

  const r = makeHarness();
  r.recordNotificationHistory({
    icon: '\ud83d\udcac', title: 'Ada', body: 'mentioned you in a comment',
    at: Date.now(), target: { type: 'video', id: 'v9' },
    key: 'n_mention_1'
  });
  await flush();
  const stored = JSON.parse(r.localStorage.getItem('nexa_notif_history_me') || '{}');
  ok('recipient files the mention in history',
    Array.isArray(stored.items) && stored.items.length === 1,
    'items=' + ((stored.items || []).length));
  ok('history row carries the video deep-link target',
    stored.items && stored.items[0] && stored.items[0].target &&
    stored.items[0].target.type === 'video' && stored.items[0].target.id === 'v9',
    JSON.stringify(stored.items && stored.items[0] && stored.items[0].target));

  // A missing target must not record a dead history row.
  const h2 = makeHarness();
  h2.nexaNotifyEvent('Ada', 'something', null, {}, 'peer');
  await flush();
  const stored2 = JSON.parse(h2.localStorage.getItem('nexa_notif_history_me') || '{}');
  ok('no target -> no history row', !(stored2.items || []).length,
    'items=' + ((stored2.items || []).length));
  ok('no target -> push still goes out', h2.__sent.length === 1);

  /* History is a feed of what happened TO me. These call sites run on the
     SENDER's device to push to someone else, so filing there put
     "Me liked your video" in MY OWN history. */
  const h3 = makeHarness();
  h3.nexaNotifyEvent('Me', 'liked your video',
    { type: 'video', id: 'v1' }, { isVideo: true, chatUid: 'me' }, 'other1');
  await flush();
  const s3 = JSON.parse(h3.localStorage.getItem('nexa_notif_history_me') || '{}');
  ok('liking someone else\'s video files NOTHING in my own history',
    !(s3.items || []).length, 'items=' + ((s3.items || []).length));
  ok('...but the push to them still goes out', h3.__sent.length === 1,
    'sent=' + h3.__sent.length);
  ok('...and it is addressed to them, not me',
    h3.__sent[0] && h3.__sent[0].body && h3.__sent[0].body.targetUid === 'other1',
    JSON.stringify(h3.__sent[0] && h3.__sent[0].body && h3.__sent[0].body.targetUid));

  const h4 = makeHarness();
  h4.nexaNotifyEvent('Me', 'commented on your video',
    { type: 'video', id: 'v1' }, { isVideo: true, chatUid: 'me' }, 'other1');
  await flush();
  const s4 = JSON.parse(h4.localStorage.getItem('nexa_notif_history_me') || '{}');
  ok('commenting on someone else\'s video files NOTHING in my own history',
    !(s4.items || []).length, 'items=' + ((s4.items || []).length));

  // A local event (no recipient, or the recipient IS me) must still be filed.
  const h5 = makeHarness();
  h5.nexaNotifyEvent('Me', 'liked your video',
    { type: 'video', id: 'v1' }, { isVideo: true }, 'me');
  await flush();
  const s5 = JSON.parse(h5.localStorage.getItem('nexa_notif_history_me') || '{}');
  ok('an event addressed to me is still filed', (s5.items || []).length === 1,
    'items=' + ((s5.items || []).length));

  /* Icons: a comment LIKE carries isVideoComment too, so it must be matched
     before the comment branch or "liked your comment" shows a 💬 bubble. */
  const ic = makeHarness();
  ok('comment like shows a heart', ic.notifIconForData('x', { isVideoCommentLike: true, isVideoComment: true }) === '\u2764\ufe0f',
    ic.notifIconForData('x', { isVideoCommentLike: true, isVideoComment: true }));
  ok('comment shows a bubble', ic.notifIconForData('x', { isVideoComment: true }) === '\ud83d\udcac');
  ok('video like shows a heart', ic.notifIconForData('x', { isVideoLike: true }) === '\u2764\ufe0f');

  /* The recipient's row for a comment like must still deep-link to the video. */
  const r2 = makeHarness();
  r2.recordNotificationHistory({
    icon: '\u2764\ufe0f', title: 'Ada', body: 'liked your comment',
    at: Date.now(), target: { type: 'video', id: 'v7' }, key: 'n_clike_1'
  });
  await flush();
  const s6 = JSON.parse(r2.localStorage.getItem('nexa_notif_history_me') || '{}');
  ok('comment-like row lands on the video',
    s6.items && s6.items[0] && s6.items[0].target && s6.items[0].target.type === 'video' &&
    s6.items[0].target.id === 'v7',
    JSON.stringify(s6.items && s6.items[0] && s6.items[0].target));
  ok('comment-like row is filed under the video chip',
    s6.items && s6.items[0] && s6.items[0].kind === 'video',
    s6.items && s6.items[0] && s6.items[0].kind);
}

/* ── 8. Message notification dedupe / collapse ──────────────────────────── */

console.log('\n8. Message notifications');
{
  const h = makeHarness();
  h.sendPushNotification('Ada', 'hi', 'peer', { messageId: 'm_123' });
  await flush();
  eq('messageId is forwarded as the collapse tag',
    h.__sent[0].body.data.messageId, 'm_123');

  // Same message to several tokens must reuse the SAME id (SW collapses them).
  const h2 = makeHarness();
  h2.sendPushNotification('Ada', 'hi', 'peer', { messageId: 'm_123' });
  h2.sendPushNotification('Ada', 'hi', 'peer', { messageId: 'm_123' });
  await flush();
  eq('same message keeps the same tag across sends',
    h2.__sent[0].body.data.messageId, h2.__sent[1].body.data.messageId);

  // No id -> a fresh one is generated per notification (no accidental collapse).
  const h3 = makeHarness();
  h3.sendPushNotification('Ada', 'a', 'peer', {});
  h3.sendPushNotification('Ada', 'b', 'peer', {});
  await flush();
  ok('without an id each push gets a unique tag',
    h3.__sent[0].body.data.messageId !== h3.__sent[1].body.data.messageId);
}

/* ── 9. No-target guard ─────────────────────────────────────────────────── */

console.log('\n9. Missing target');
{
  const h = makeHarness();
  h.sendPushNotification('Ada', 'hi', null, {});
  await flush();
  ok('no recipient -> nothing sent', h.__sent.length === 0);

  const h2 = makeHarness();
  h2.sendPushNotification('Ada', 'hi', null, { recipientUids: ['a'] });
  await flush();
  ok('bulk recipients -> bulk endpoint',
    /send-notification-bulk/.test(h2.__sent[0].url), h2.__sent[0].url);
  const h3 = makeHarness();
  h3.sendPushNotification('Ada', 'hi', 'peer', {});
  await flush();
  ok('single target -> single endpoint',
    /\/api\/send-notification$/.test(h3.__sent[0].url), h3.__sent[0].url);
}

/* ── Report ─────────────────────────────────────────────────────────────── */

console.log('\n' + '='.repeat(64));
if (!failures.length) {
  console.log('All ' + pass + ' notification checks passed.');
} else {
  console.log('passed=' + pass + ' failed=' + failures.length);
  failures.forEach(f => console.log('  FAIL: ' + f));
  process.exitCode = 1;
}
})();
