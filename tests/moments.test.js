/**
 * Moments (photo posts) — structural regression suite.
 *
 * Moments reuse the `videos` collection and the whole nexa-videos.js module
 * with a `kind: 'photo'` discriminator. That reuse is what makes likes,
 * comments, saves, shares, views, mentions, search and the profile grid work
 * for photos without a second implementation — but it also means a careless
 * edit can quietly break the VIDEO feed or the legacy back catalogue. These
 * checks lock in the invariants that are easy to lose.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

let pass = 0, fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  \u2713 ' + name); }
  else { fail++; console.log('  \u2717 ' + name + (detail ? '  >> ' + detail : '')); }
}

const vids = read('nexa-videos.js');
const app = read('app-main.js');
const html = read('dashboard.html');
const css = read('nexa-videos.css');
const rules = read('firestore.rules');

// ── 1. Data model ──────────────────────────────────────────────────────────
console.log('\n1. Data model');
ok('Moments are kind:"photo" docs in the videos collection',
  /kind: 'photo',/.test(vids) && /collection\('videos'\)\.add\(/.test(vids));
ok('a post stores an ordered images[] array', /images: urls,/.test(vids));
ok('videoUrl is filled so legacy consumers keep working',
  /videoUrl: first,/.test(vids));
ok('thumbUrl is filled so the profile grid has a cover', /thumbUrl: first,/.test(vids));
ok('the 6-photo cap is a silent constant', /const MAX_PHOTOS = 6;/.test(vids));
ok('the cap is NOT spelled out in any user-facing copy',
  !/\b6 photos\b/.test(vids) && !/up to 6/i.test(html) && !/max 6/i.test(html));
ok('a doc with no kind still reads as a video', /v\.kind !== 'photo'/.test(vids));

// ── 2. The video feed must not lose the back catalogue ─────────────────────
console.log('\n2. Video feed integrity');
ok('the video query is UNFILTERED (no inequality on kind)',
  /window\.db\.collection\('videos'\);/.test(vids) &&
  !/\.where\(\s*['"]kind['"]\s*,\s*['"](!=|not-in)['"]/.test(vids));
ok('photos are rejected client-side for the video feed', /function keepKind\(/.test(vids));
ok('the live window applies the kind guard',
  /if \(keepKind\(v, state\.kind\)\) fresh\.push\(v\);/.test(vids));
ok('older-page fetches apply the kind guard',
  /if \(!keepKind\(v, state\.kind\)\) return;/.test(vids));
ok('the Moments query filters kind == photo',
  /where\('kind', '==', 'photo'\)/.test(vids));
ok('the feed stays newest-first', /orderBy\('createdAt', 'desc'\)/.test(vids));

// ── 3. Two feeds, one module ───────────────────────────────────────────────
console.log('\n3. Two feeds on one module');
ok('lookups resolve inside the active host', /function hostEl\(\)/.test(vids) &&
  /host\.querySelector\('#' \+ id\)/.test(vids));
ok('the shell renders into the active host, not a hardcoded one',
  /const host = hostEl\(\);/.test(vids));
ok('switching kind tears down the previous listener',
  /if \(state\.unsub\) \{ try \{ state\.unsub\(\); \}/.test(vids));
ok('the Moments API is exposed', /window\.nexaMomentsOpen = function/.test(vids) &&
  /window\.nexaMomentsComposer = function/.test(vids));
ok('openFocus forwards opts so a photo deep-link works',
  /openFocus: \(id, opts\) =>/.test(vids));

// ── 4. Card rendering ──────────────────────────────────────────────────────
console.log('\n4. Card rendering');
ok('a photo card uses a snap carousel', /function photoCardHtml\(/.test(vids) &&
  /class="nv-carousel/.test(vids));
ok('the card carries the shared action rail', /data-act="like"/.test(vids) &&
  /data-act="comment"/.test(vids) && /data-act="share"/.test(vids));
ok('a photo card renders no <video> element',
  !/<video[^>]*nv-video/.test(vids.slice(vids.indexOf('function photoCardHtml'), vids.indexOf('function cardHtml'))));
ok('cards are built per kind at render time',
  /isPhoto\(v\) \? photoCardHtml\(v\) : cardHtml\(v\)/.test(vids));
ok('the observer skips playback work for photos',
  /const isPhotoCard = card\.classList\.contains\('nv-card-photo'\)/.test(vids));
ok('carousel dots + counter track the scroll', /function bindCarousel\(/.test(vids));
ok('photos are never cropped (object-fit contain)', /object-fit: contain/.test(css));
ok('the carousel is a native snap track', /scroll-snap-type: x mandatory/.test(css));
ok('a photo card carries NO playback chrome at all',
  (() => {
    const fn = vids.slice(vids.indexOf('function photoCardHtml'),
                           vids.indexOf('function cardHtml'));
    return !/nv-progress/.test(fn) && !/<video/.test(fn);
  })());

// ── 4b. A Moment is a POST, not a reel ─────────────────────────────────────
// It used to share the video stage exactly: full-bleed, one card per screen,
// caption and rail floating ON the picture. That read as "a video that isn't
// playing" and pushed the picture off-screen. A Moment now lays out as a
// normal post - header, picture, actions - and the photo feed scrolls.
console.log('\n4b. Moment = post layout');
{
  const fn = vids.slice(vids.indexOf('function photoCardHtml'),
                         vids.indexOf('function cardHtml'));
  ok('a photo card has a header block above the picture',
    /class="nv-post-head"/.test(fn) && fn.indexOf('nv-post-head') < fn.indexOf('nv-post-media'));
  ok('a photo card has a picture stage', /class="nv-post-media"/.test(fn));
  ok('a photo card has an action row below the picture',
    /class="nv-post-rail"/.test(fn) && fn.indexOf('nv-post-media') < fn.indexOf('nv-post-rail'));
  ok('the post reuses the shared meta block (no parallel implementation)',
    /metaHtml\(v[,)]/.test(fn));
  ok('the post header does not carry the caption (it goes under the picture)',
    /metaHtml\(v, \{ withCaption: false \}\)/.test(fn));
  ok('the caption is rendered after the action rail',
    /class="nv-post-foot"/.test(fn) &&
    fn.indexOf('nv-post-rail') < fn.indexOf('nv-post-foot'));
  ok('a photo card paints no reel watermark',
    !/watermarkHtml/.test(fn));
  ok('the feed has a kind-aware noun helper',
    /function noun\(\) \{ return state\.kind === 'photo' \? 'Moment' : 'video'; \}/.test(vids));
  ok('deleting a Moment does not ask "Delete this video?"',
    !/Delete this video\?/.test(vids) && /'Delete this ' \+ what \+ '\?/.test(vids));
  ok('the Moments empty state says Moments, not videos',
    /No Moments yet\. Be the first to post one!/.test(vids));
  ok('the search box is kind-aware on Moments',
    /state\.kind === 'photo' \? 'Moments' : 'videos'/.test(vids));
  ok('the search tab reads Moments on the photo feed',
    /state\.kind === 'photo' \? 'Moments' : 'Videos'/.test(vids));
  ok('a photo card no longer paints the full-bleed video shade',
    !/nv-shade/.test(fn));
  ok('the photo feed drops reel snapping',
    /\.nv-feed-posts \{[^}]*scroll-snap-type: none/.test(css));
  ok('post cards are not full-height',
    /\.nv-feed-posts \.nv-card\.nv-card-photo \{[^}]*height: auto/.test(css));
  ok('the meta block is in flow on a post, not floating on the image',
    /\.nv-feed-posts \.nv-post-head \.nv-meta \{[^}]*position: static/.test(css));
  ok('the action rail is in flow on a post',
    /\.nv-feed-posts \.nv-post-rail \{\s*\n?\s*display: flex/.test(css));
  ok('the feed carries the post-mode class only for photos',
    /classList\.toggle\('nv-feed-posts', state\.kind === 'photo'\)/.test(vids));
  ok('the sound toggle is hidden on the Moments host',
    /#nexaMomentsRoot \.nv-sound \{ display: none/.test(css));
  ok('tapping a Moment picture opens it full-size',
    /photoCard[\s\S]{0,400}openMediaViewer/.test(vids) &&
    /window\.openMediaViewer\(src, 'image'\)/.test(vids));
  ok('the carousel pager stands down on a post (viewer wins)',
    /if \(car\.closest\('\.nv-card-photo'\)\) return;/.test(vids));
  // The reel must stay a reel.
  ok('the video card keeps its full-bleed shade', /class="nv-shade"/.test(
    vids.slice(vids.indexOf('function cardHtml'), vids.indexOf('function cardHtml') + 3000)));
}

// ── 5. Composer ────────────────────────────────────────────────────────────
console.log('\n5. Composer');
ok('the composer is rebuilt when the kind changes',
  /box\.getAttribute\('data-kind'\) !== state\.kind/.test(vids));
ok('the picker accepts images for Moments', /accept="' \+ \(state\.kind === 'photo' \? 'image\/\*' : 'video\/\*'\)/.test(vids));
ok('multi-select is enabled for Moments', /multiple' : ''\) \+ ' hidden>'/.test(vids));
ok('the picked FileList is COPIED before the input is cleared',
  /Array\.prototype\.slice\.call\(e\.target\.files \|\| \[\]\)/.test(vids) &&
  vids.indexOf('Array.prototype.slice.call(e.target.files') < vids.indexOf("e.target.value = ''"));
ok('photos upload one at a time with progress', /function uploadPhotos\(/.test(vids));
ok('images are downscaled before upload', /function shrinkPhoto\(/.test(vids));
ok('a draft thumbnail can be removed', /data-rm=/.test(vids));
ok('the add tile is hidden at the cap', /n < MAX_PHOTOS/.test(vids));

// ── 6. Home layout ─────────────────────────────────────────────────────────
console.log('\n6. Home layout');
const tileIdx = html.indexOf('home-tile-moments');
const exploreIdx = html.indexOf('home-section-head"><span>Explore');
// The stories rail is `#momentsRail` (it carries no "Stories" heading).
const storiesIdx = html.indexOf('id="momentsRail"');
ok('a Moments tile exists on Home', tileIdx !== -1);
ok('the stories rail is above the Moments tile', storiesIdx !== -1 && tileIdx > storiesIdx);
ok('Moments sits above Explore', exploreIdx !== -1 && tileIdx < exploreIdx);
ok('the limit is never stated in UI copy',
  !/up to \d+ photos|max(imum)? \d+ photos|\d+ photos (max|limit)/i.test(vids) &&
  !/up to \d+ photos/i.test(html));
ok('a dedicated Moments sub-page exists', /id="homeMomentsPage"/.test(html));
ok('the Moments feed has its own host', /id="nexaMomentsRoot"/.test(html));
ok('open/close helpers are global', /^function openHomeMoments\(\)/m.test(app) &&
  /^function closeHomeMoments\(\)/m.test(app));

// ── 7. Profile + search ────────────────────────────────────────────────────
console.log('\n7. Profile + search');
ok('the profile has a Moments tab', /id="nxPtabMoments"/.test(html));
ok('the Videos tab excludes photos', /items\.filter\(x => x\.kind !== 'photo'\)/.test(app));
ok('the Moments grid filters photos client-side (no extra index)',
  /if \(x\.kind === 'photo'\) items\.push\(x\);/.test(app));
ok('a Moments tile tap opens the photo feed', /openHomeMoments/.test(app) &&
  /kind: 'photo', hostId: 'nexaMomentsRoot'/.test(app));
ok('a photo grid tile does not build a video cloud thumb',
  /isPhoto \? '' : nexaCloudThumb\(v\.videoUrl\)/.test(app));
ok('search needs no change (photos carry searchTokens)', /searchTokens: searchTokensFor\(caption\)/.test(vids));

// ── 8. Rules + indexes ─────────────────────────────────────────────────────
console.log('\n8. Rules + indexes');
ok('rules accept a photo post (images[], capped at 6)', /images is list/.test(rules) &&
  /images\.size\(\) <= 6/.test(rules));
ok('rules still accept a video post', /videoUrl is string/.test(rules));
ok('rules validate the kind value', /kind in \['video', 'photo'\]/.test(rules));
const idx = JSON.parse(read('firestore.indexes.json'));
ok('a kind+createdAt index exists for the Moments feed',
  idx.indexes.some(i => i.collectionGroup === 'videos' &&
    i.fields.map(f => f.fieldPath).join(',') === 'kind,createdAt'));

// ── 9. Cache bust ──────────────────────────────────────────────────────────
console.log('\n9. Cache');
/* Assert the SHAPE, not one literal: every release bumps this string, and
   pinning the exact value just moves the failure to whoever ships next. */
ok('the service worker cache is versioned',
  /CACHE_NAME = 'nexa-v\d+-[a-z0-9-]+'/.test(read('firebase-messaging-sw.js')));
ok('the service worker caches the Moments assets',
  /'\/nexa-videos\.js'/.test(read('firebase-messaging-sw.js')));

console.log('\n' + (fail ? '\u2717 FAILED' : '\u2713 PASSED') + ' \u2014 ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
