/* A Moments photo must never be delivered to the user as a video.

   Moments and videos share ONE Firestore collection (`videos`, discriminated by
   `kind`), but they are two separate feeds with separate host elements. Every
   notification and share path therefore has to know which feed owns the id.
   When it didn't, tapping "X shared your Moment" in Notification History opened
   the video feed, where that id is not in the query, so the tap appeared to do
   nothing - or worse, dropped the user into a video feed looking for a photo.

   These assertions pin the kind all the way from the push flags through the
   history row, the router, the deep link and the watch.html landing page.
   The real routing functions are executed, not re-implemented. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
const APP = read('app-main.js');
const VIDS = read('nexa-videos.js');
const WATCH = read('watch.html');

let passed = 0, failed = 0;
const ok = (name, cond, detail) => {
  if (cond) { passed++; console.log('  \u2713 ' + name); }
  else { failed++; console.log('  \u2717 ' + name + (detail ? '   >> ' + detail : '')); }
};
const section = (t) => console.log('\n' + t);

function grab(src, header) {
  const i = src.indexOf(header);
  if (i < 0) return null;
  let d = 0, seen = false;
  for (let j = i; j < src.length; j++) {
    if (src[j] === '{') { d++; seen = true; }
    else if (src[j] === '}') { d--; if (seen && d === 0) return src.slice(i, j + 1); }
  }
  return null;
}

// ── 1. The push says which feed owns the post ───────────────────────────
section('1. Every push about a post carries its kind');

ok('notifyVideoAuthor stamps postKind on the notification',
  /videoId: id, postKind: postKindOf\(id\)/.test(VIDS));

ok('postKindOf resolves the kind from the post doc',
  (() => {
    const b = grab(VIDS, 'function postKindOf(id)') || '';
    return /findVideo\(id\)/.test(b) && /'photo'/.test(b);
  })());

ok('a photo like says "liked your Moment", not "liked your video"',
  /liked your Moment/.test(VIDS) &&
  /state\.kind === 'photo' \? 'liked your Moment' : 'liked your video'/.test(VIDS));

ok('a photo share says "shared your Moment"',
  /state\.kind === 'photo' \? 'shared your Moment' : 'shared your video'/.test(VIDS));

ok('the share landing param is ?t=photo',
  /state\.kind === 'photo' \? '\?t=photo'/.test(VIDS));

// ── 2. notifTargetForData keeps the kind ────────────────────────────────
section('2. History targets distinguish a Moment from a video');

const targetFn = grab(APP, 'function notifTargetForData(data)');
ok('notifTargetForData exists', !!targetFn);

const sb = { String, console };
vm.createContext(sb);
vm.runInContext(
  'function notifIsPhotoPost(d) { d = d || {};' +
  '  return String(d.postKind || d.kind || "").toLowerCase() === "photo" || d.isMoment === true; }\n' +
  targetFn + '\nthis.__t = notifTargetForData;', sb);
const target = sb.__t;

const cases = [
  ['a video like', { isVideoLike: true, videoId: 'v1', postKind: 'video' }, 'post', 'video'],
  ['a photo like', { isVideoLike: true, videoId: 'p1', postKind: 'photo' }, 'post', 'photo'],
  ['a photo share', { isVideoShare: true, videoId: 'p2', postKind: 'photo' }, 'post', 'photo'],
  ['a photo comment', { isVideoComment: true, videoId: 'p3', postKind: 'photo' }, 'post', 'photo'],
  ['a video with no kind (legacy)', { isVideo: true, videoId: 'v2' }, 'post', 'video'],
  ['a photo flagged as a moment', { isVideoLike: true, videoId: 'p4', isMoment: true }, 'post', 'photo'],
  ['a post with no id', { isVideoLike: true }, 'moments', undefined],
];
for (const [label, data, wantType, wantKind] of cases) {
  const t = target(data);
  const good = t && t.type === wantType && (wantKind === undefined || t.kind === wantKind);
  ok(label + ' -> ' + wantType + (wantKind ? '/' + wantKind : ''), good, JSON.stringify(t));
}

ok('a Moment never yields a bare video target',
  target({ isVideoLike: true, videoId: 'p', postKind: 'photo' }).type !== 'video');

// ── 3. The router opens the feed that contains it ───────────────────────
section('3. Tapping a history row opens the right feed');

const routeFn = grab(APP, 'window.nexaOpenNotifTarget = function (t)');
ok('the router exists', !!routeFn);

function route(t) {
  const calls = [];
  const box = {
    console,
    closeNotificationHistory: () => calls.push('close'),
    switchTab: (t2) => calls.push('tab:' + t2),
    openHomeVideos: () => calls.push('openVideos'),
    openHomeMoments: () => calls.push('openMoments'),
    nexaMomentsOpen: () => calls.push('momentsOpen'),
    window: {
      NexaVideos: {
        openFocus: (id, opts) => calls.push('focus:' + id + ':' + ((opts && opts.kind) || 'video')),
        open: (id) => calls.push('open:' + id),
      },
    },
  };
  box.window = box.window;
  vm.createContext(box);
  vm.runInContext(routeFn + '\nthis.__r = window.nexaOpenNotifTarget;', box);
  box.__r(t);
  return calls;
}

const photoRoute = route({ type: 'post', id: 'p1', kind: 'photo' });
ok('a Moment opens the Moments page', photoRoute.includes('openMoments'), photoRoute.join(' '));
ok('a Moment focuses with kind:photo', photoRoute.some(c => /^focus:p1:photo$/.test(c)), photoRoute.join(' '));
ok('a Moment never touches the video page', !photoRoute.includes('openVideos'), photoRoute.join(' '));

const videoRoute = route({ type: 'post', id: 'v1', kind: 'video' });
ok('a video opens the Videos page', videoRoute.includes('openVideos'), videoRoute.join(' '));
ok('a video focuses in the video feed', videoRoute.some(c => /^focus:v1:video$/.test(c)), videoRoute.join(' '));
ok('a video never opens the Moments page', !videoRoute.includes('openMoments'), videoRoute.join(' '));

const legacyRoute = route({ type: 'video', id: 'v9' });
ok('a legacy video target still opens the video feed', legacyRoute.includes('openVideos'));

// ── 4. Deep links keep the kind ─────────────────────────────────────────
section('4. Deep links carry the kind');

const clickFn = grab(APP, 'function notifClickAction(data)');
const cbox = { String, console };
vm.createContext(cbox);
vm.runInContext(
  'function notifIsPhotoPost(d) { d = d || {};' +
  '  return String(d.postKind || d.kind || "").toLowerCase() === "photo" || d.isMoment === true; }\n' +
  targetFn + '\n' + clickFn + '\nthis.__c = notifClickAction;', cbox);
ok('a Moment notification deep-links with &kind=photo',
  /kind=photo/.test(cbox.__c({ isVideoLike: true, videoId: 'p1', postKind: 'photo' })),
  cbox.__c({ isVideoLike: true, videoId: 'p1', postKind: 'photo' }));
ok('a video notification deep-links without it',
  !/kind=photo/.test(cbox.__c({ isVideoLike: true, videoId: 'v1', postKind: 'video' })));

ok('?video= handler honours kind=photo',
  /params\.get\('kind'\) === 'photo'/.test(APP) &&
  (() => {
    const b = grab(APP, 'async function checkVideoUrlParam()') || '';
    return /kind: 'photo', hostId: 'nexaMomentsRoot'/.test(b);
  })());

// ── 5. The filter chips know what a Moment is ───────────────────────────
section('5. History filters separate Moments from Videos');

const kindFn = grab(APP, 'function nhKindFor(icon, title, target)');
const kbox = { String, console };
vm.createContext(kbox);
vm.runInContext(kindFn + '\nthis.__k = nhKindFor;', kbox);
ok('a photo post filters as "moment"', kbox.__k('', '', { type: 'post', kind: 'photo' }) === 'moment');
ok('a video post filters as "video"', kbox.__k('', '', { type: 'post', kind: 'video' }) === 'video');

ok('there is a Moments filter chip', /data-nh-filter="moment"/.test(read('dashboard.html')));
ok('the filter list accepts "moment"', /'moment'/.test(
  (grab(APP, 'function setNotifHistoryFilter') || '') + APP));

// ── 6. watch.html shows a photo, not a broken player ────────────────────
section('6. A shared Moment lands on a photo page');

ok('watch.html reads the ?t=photo param', /get\("t"\) === "photo"/.test(WATCH));
ok('a photo gets its own card, not a <video> player',
  /isPhoto\) \{[\s\S]{0,400}wstage-photo/.test(WATCH));
ok('the photo card has no play button', (() => {
  const start = WATCH.indexOf('if (isPhoto) {');
  const seg = WATCH.slice(start, start + 1800);
  return start > 0 && !/wplay/.test(seg);
})());
ok('continueUrl() forwards the kind to the dashboard', /\(isPhoto \? "&kind=photo" : ""\)/.test(WATCH));
ok('loginUrl() preserves ?t=photo through sign-in', /\(isPhoto \? "&t=photo" : ""\)/.test(WATCH));
ok('the photo is shown whole (object-fit contain, not cover)',
  /\.wphoto[^}]*object-fit:\s*contain/.test(WATCH));

// ── 7. Nothing regressed in the video path ──────────────────────────────
section('7. Videos are untouched');

ok('a video card still renders the player', /const videoUrl = safeUrl\(v\.videoUrl\)/.test(WATCH));
ok('videos still announce as videos', /'Watch this video on Nexa'/.test(VIDS));
ok('the video deep link still works without a kind',
  /openFocus\(vid\)/.test(APP));

console.log('\n' + (failed
  ? '\u2717 FAILED \u2014 ' + passed + ' passed, ' + failed + ' failed'
  : '\u2713 PASSED \u2014 ' + passed + ' passed, ' + failed + ' failed'));
process.exit(failed ? 1 : 0);
