/**
 * NEXA VIDEOS — short-video feed for the Moments tab.
 *
 * Model:
 *  - PUBLIC feed: any signed-in user can watch. NOT connection-gated.
 *  - PUSH is connection-only: when you post, only your ACCEPTED connections
 *    get a notification. Everyone else still sees the video in the feed.
 *  - Likes are a per-video subcollection (videos/{id}/likes/{uid}) so no doc
 *    ever grows an unbounded array; the parent keeps a denormalised `likes`
 *    count for cheap rendering.
 *
 * Firestore:
 *   videos/{id}                      { uid, authorName, authorPhoto, videoUrl,
 *                                      thumbUrl, caption, duration,
 *                                      createdAt (ms int), views, likes,
 *                                      commentsCount, shares, saves, visibility }
 *   videos/{id}/likes/{uid}          { at }
 *   users/{me}/liked_videos/{vid}    { videoId, uid, caption, thumbUrl,
 *                                      videoUrl, at }  ← mirror written
 *                                      by doLike so a profile's "Liked" grid
 *                                      is a cheap per-user read
 *   videos/{id}/comments/{cid}       { uid, name, photo, text, createdAt, likes }
 *
 * Depends on globals exposed by app-main.js: window.db, window.db.fieldValue,
 * window.nexaCurrentUser, window.nexaMyConnections, window.uploadFile,
 * window.sendPushNotification, window.escapeHtml, window.safeMediaUrl,
 * window.showNotifToast.
 */
(function () {
  'use strict';

  const PAGE = 6;          // feed page size (newest N, then older chunks)
  const COMMENTS_PAGE = 60; // comments fetched per video
  const DOUBLE_TAP_MS = 260;
  // Upload caps. BOTH are hard client caps (raise the constant + the picker
  // hint together). MAX_VIDEO_MB matches the Cloudinary plan ceiling: Free is
  // 100 MB/file, Plus is 2 GB, Advanced 4 GB. Anything over the ceiling is
  // rejected here with a clear message instead of failing mid-upload.
  const MAX_VIDEO_MIN = 20;
  const MAX_VIDEO_MS = MAX_VIDEO_MIN * 60 * 1000;
  const MAX_VIDEO_MB = 100;
  const MAX_VIDEO_BYTES = MAX_VIDEO_MB * 1024 * 1024;
  const SEEK_STEP = 10; // seconds moved by a double-tap on the left/right zone
  /* Moments (photo posts) live in the SAME `videos` collection with a `kind`
     field. Reusing the collection means likes, comments, saves, shares, views,
     mentions, search and the profile grid all work for photos with no second
     implementation to keep in sync. A doc with no `kind` predates Moments and
     is a video, so nothing needs migrating. */
  const MAX_PHOTOS = 6;   // hard cap per Moment; deliberately NOT shown in the UI
  const MAX_PHOTO_MB = 25; // per photo, before the client-side downscale
  const PHOTO_MAX_EDGE = 1600; // longest edge after downscale (plenty for a feed card)
  const PHOTO_QUALITY = 0.85;

  const state = {
    started: false,
    videos: [],
    unsub: null,
    oldestCreatedAt: null,
    exhausted: false,
    loadingOlder: false,
    activeId: null,
    viewed: new Set(),      // video ids whose `views` we already bumped this session
    likedMine: {},          // videoId -> true/false (did *I* like it)
    savedMine: {},          // videoId -> true/false (did *I* save it)
    sharedMine: {},         // videoId -> true/false (did *I* already share it)
    followOverride: {},     // uid -> bool, our own follow action the listener hasn't confirmed yet
    followBusy: {},         // uid -> a follow write is in flight (blocks a double tap)
    sharesExact: {},        // videoId -> exact share count (the badge label is rounded)
    sharing: {},            // videoId -> a share is in flight (blocks a double tap)
    kind: 'video',          // 'video' | 'photo' — which feed this instance is driving
    hostId: 'nexaVideosRoot', // DOM host the feed renders into
    pendingFile: null,      // File chosen in the composer
    pendingPhotos: [],      // [{ file, url }] for a Moment (url = local preview)
    photoUpload: null,      // { done, total } while a Moment uploads
    previewObjectUrl: null, // blob URL backing the composer preview
    pendingDuration: 0,     // seconds (from the preview metadata)
    posting: false,
    commentsUnsub: null,
    commentsVideoId: null,
    commentItems: [],       // last snapshot of the open video's comments
    likedComments: {},      // commentId -> did *I* like it
    checkedCommentLikes: {}, // commentId -> marker already resolved this open
    commentReplyTo: null,   // { id, name } while composing a reply
    expandedThreads: {},    // commentId -> true when its replies are shown
    lastTapAt: 0,
    lastTapId: null,
    pendingDurationMs: 0,
    pendingTooLong: false,
    pendingTooBig: false,
    editVideoId: null,
    myVideos: [],
    myUnsub: null,
    lastTapZone: 'c',      // 'l' | 'c' | 'r' — which third of the card was tapped
    focusVideoId: null,    // ?video=<id> deep-link target
    searchOpen: false,
    searchTab: 'videos',
    searchQuery: '',
    searchSeq: 0,          // guards against a slow query painting over a newer one
    focusFetching: false,
    soundOn: (function () { try { var s = localStorage.getItem('nexa_videos_sound'); return s === null ? true : s === '1'; } catch (e) { return true; } })()
  };

  // ── small helpers ────────────────────────────────────────────────────────
  function cu() { return window.nexaCurrentUser || window.currentUser || null; }
  function myUid() { const u = cu(); return u ? u.uid : null; }
  function myName() {
    const u = cu();
    return ((document.getElementById('myName') || {}).textContent || (u && u.displayName) || 'Someone').trim();
  }
  function myPhoto() {
    const img = document.getElementById('myPic');
    return (img && img.src) || (cu() && cu().photoURL) || 'https://i.imgur.com/HeIi0wU.png';
  }

  /* The uploader's @handle, for the watermark.

     app-main.js resolves this asynchronously (getMyUsername) and caches it;
     the cached value is exposed here so a video doc carries the real handle
     from the moment it is created. Without it every doc only had
     authorName, which is why the watermark had nothing to show. */
  function myUsername() {
    try {
      if (typeof window.nexaMyUsername === 'function') {
        const h = window.nexaMyUsername();
        if (h) return String(h).replace(/^@+/, '');
      }
    } catch (e) {}
    return '';
  }
  function esc(v) { return window.escapeHtml ? window.escapeHtml(v) : String(v == null ? '' : v); }
  function safeUrl(u) { return window.safeMediaUrl ? window.safeMediaUrl(u) : u; }
  /* One id namespace, two feeds. The video feed mounts into #nexaVideosRoot and
     Moments into #nexaMomentsRoot, so every lookup inside this module has to
     resolve within the host that is currently driving it - otherwise the two
     feeds would share one #nvFeed and overwrite each other. */
  function hostEl() { return document.getElementById(state.hostId || 'nexaVideosRoot'); }
  function el(id) {
    const host = hostEl();
    if (host) {
      const hit = host.querySelector('#' + id);
      if (hit) return hit;
    }
    return document.getElementById(id);
  }
  function whoAmI() { return myUid(); }
  // Follow state for a uid. Prefers our OWN recent action (state.followOverride)
  // until the follows listener catches up, so the button doesn't flicker back.
  // The override self-clears the moment the underlying map agrees.
  function relationshipWith(uid) {
    const base = (typeof window.nexaRelationshipWith === 'function')
      ? window.nexaRelationshipWith(uid)
      : { following: null, followsMe: false };
    if (Object.prototype.hasOwnProperty.call(state.followOverride, uid)) {
      const ov = !!state.followOverride[uid];
      if ((base.following === 'accepted') === ov) delete state.followOverride[uid];
      else return { following: ov ? 'accepted' : null, followsMe: base.followsMe };
    }
    return base;
  }
  function toast(m, t) { try { window.showNotifToast && window.showNotifToast(m, t || 'info'); } catch (e) {} }
  function fv() { return (window.db && window.db.fieldValue) || null; }

  function fmtCount(n) {
    n = Number(n) || 0;
    if (n >= 1e6) return (n / 1e6).toFixed(n % 1e6 >= 1e5 ? 1 : 0) + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(n % 1e3 >= 100 ? 1 : 0) + 'K';
    return String(n);
  }
  // Doc ids go inside inline onclick handlers, so strip anything that could
  // break out of the quoted attribute.
  function sid(id) { return String(id == null ? '' : id).replace(/[^A-Za-z0-9_-]/g, ''); }

  function fmtDur(ms) {
    const total = Math.round((Number(ms) || 0) / 1000);
    const m = Math.floor(total / 60);
    const sec = total % 60;
    return m + ':' + String(sec).padStart(2, '0');
  }

  function timeAgo(ms) {
    if (!ms) return '';
    const s = Math.max(1, Math.floor((Date.now() - ms) / 1000));
    if (s < 60) return s + 's';
    const m = Math.floor(s / 60);
    if (m < 60) return m + 'm';
    const h = Math.floor(m / 60);
    if (h < 24) return h + 'h';
    const d = Math.floor(h / 24);
    if (d < 7) return d + 'd';
    const w = Math.floor(d / 7);
    if (w < 5) return w + 'w';
    const mo = Math.floor(d / 30);
    if (mo < 12) return mo + 'mo';
    return Math.floor(d / 365) + 'y';
  }

  // Cloudinary can render a still frame from a video by injecting a transform.
  // Best-effort: a non-Cloudinary URL just gets no poster.
  /* ── Watermark ────────────────────────────────────────────────────────────
     Two different jobs, deliberately handled differently:

     1. What you SEE gets a watermark in CSS (`.nv-watermark`). It costs no
        network, no transcode, and cannot be stripped from a screenshot.
     2. What you DOWNLOAD gets the mark burned in by Cloudinary's URL
        transform. Cloudinary already serves the video, so the marking is a
        CDN-side render — no ffmpeg, no server of ours, no upload of the file
        back to us.

     The mark is the uploader's @handle, which is what makes a re-upload
     traceable without plastering a big logo over someone's video. */

  /* The identity stamped on a video.

     Order matters. `authorUsername` is the real @handle and is preferred, but
     it was only ever written on NEW uploads — every existing doc carries just
     `authorName`. Falling straight through to '' made the watermark vanish
     for the entire back catalogue (the "no watermark anywhere" report), so
     the display name is the fallback and we only give up if there is neither.
     The result is slugged: a display name like "Chidi O." must not put a
     space or a dot into a Cloudinary transform path. */
  function nexaHandleOf(v) {
    const raw = (v && (v.authorUsername || v.username || v.handle || v.authorName)) || '';
    return String(raw)
      .replace(/^@+/, '')
      .trim()
      .replace(/\s+/g, '')
      .replace(/[^A-Za-z0-9_.-]/g, '')
      .slice(0, 32);
  }

  /* A sensible filename so a saved clip is identifiable in a Downloads folder. */
  /* ── caption parsing: #hashtags, @mentions, search tokens ──

     One source of truth for what a caption CONTAINS. It runs twice:
       - at post time, to stamp `tags` + `searchTokens` + `mentions` on the
         doc (that is what makes search work);
       - at render time, to turn those tokens into tappable spans.
     Keeping it in one place is the only way the two can never disagree. */

  /* Unicode-aware: a Nigerian or French handle with accents must still tag. */
  const NV_TAG_RE = /(^|\s)#([\p{L}\p{N}_]{1,40})/gu;
  const NV_MENTION_RE = /(^|\s)@([\p{L}\p{N}_.]{1,30})/gu;

  function normalizeTag(t) {
    return String(t || '').toLowerCase().replace(/[^\p{L}\p{N}_]/gu, '').slice(0, 40);
  }

  /* Every hashtag in the caption, lowercased and deduped, in first-use order. */
  function parseTags(text) {
    const out = [];
    const seen = {};
    String(text || '').replace(NV_TAG_RE, (m, pre, tag) => {
      const t = normalizeTag(tag);
      if (t && !seen[t]) { seen[t] = 1; out.push(t); }
      return m;
    });
    return out.slice(0, 12);
  }

  /* Every @handle in the caption (lowercased, deduped). */
  function parseHandles(text) {
    const out = [];
    const seen = {};
    String(text || '').replace(NV_MENTION_RE, (m, pre, h) => {
      const v = String(h || '').toLowerCase();
      if (v && !seen[v]) { seen[v] = 1; out.push(v); }
      return m;
    });
    return out.slice(0, 10);
  }

  /* Prefix tokens for text search.

     Firestore has no full-text search and no substring match, so search is
     `array-contains` over pre-computed tokens. Storing EVERY prefix of every
     word would make "sun" match "sunset" but bloats the doc badly, so we
     store each word from 2 chars up to 12 ("sun", "suns", "sunse", ...) -
     that gives real prefix search at a bounded cost. Stopwords are dropped. */
  const NV_STOPWORDS = { the:1, and:1, for:1, you:1, are:1, was:1, with:1,
    this:1, that:1, have:1, from:1, they:1, what:1, when:1, your:1, just:1,
    shey:1, na:1, dey:1, wan:1, fit:1, but:1, not:1, all:1, can:1, get:1 };

  function searchTokensFor(text) {
    const out = [];
    const seen = {};
    const words = String(text || '').toLowerCase().split(/[^\p{L}\p{N}]+/u);
    words.forEach(w => {
      if (!w || w.length < 2 || NV_STOPWORDS[w]) return;
      const max = Math.min(w.length, 12);
      for (let i = 2; i <= max; i++) {
        const tok = w.slice(0, i);
        if (!seen[tok]) { seen[tok] = 1; out.push(tok); }
      }
    });
    return out.slice(0, 300);
  }

  /* Caption with #tags and @handles as tappable spans. Everything else is
     escaped, so this is XSS-safe for arbitrary caption text. */
  /* Renders text with its #tags and @mentions as live controls.

     Shared by video captions AND comments - a tag must look and behave
     identically wherever it appears, so there is one engine, not two. */
  function taggedTextHtml(text) {
    const raw = String(text || '');
    if (!raw) return '';
    /* Split on the tokens while KEEPING the separators, then escape each
       plain piece. Never build the output from the raw string. */
    const parts = raw.split(/((?:^|\s)[#@][\p{L}\p{N}_.]+)/gu);
    return parts.map(piece => {
      if (!piece) return '';
      const lead = /^\s/.test(piece) ? piece[0] : '';
      const body = lead ? piece.slice(1) : piece;
      if (/^#[\p{L}\p{N}_]+$/u.test(body)) {
        const tag = normalizeTag(body.slice(1));
        return esc(lead) + '<span class="nv-tag" role="link" tabindex="0"' +
          ' data-tag="' + esc(tag) + '" onclick="nexaVideosSearchTag(this.dataset.tag)">' +
          esc(body) + '</span>';
      }
      if (/^@[\p{L}\p{N}_.]+$/u.test(body)) {
        const handle = body.slice(1).toLowerCase();
        return esc(lead) + '<span class="nv-mention" role="link" tabindex="0"' +
          ' data-handle="' + esc(handle) + '" onclick="nexaVideosOpenHandle(this.dataset.handle)">' +
          esc(body) + '</span>';
      }
      return esc(piece);
    }).join('');
  }

  /* @handle -> {uid, name} for everyone the caption tags.

     Handles are resolved against the users already in memory
     (window.allUsersData, which the dashboard keeps loaded), so tagging
     costs zero Firestore reads at post time. An unresolvable handle is
     simply dropped - the text stays, it just isn't a live mention. */
  function resolvedMentions(text) {
    const handles = parseHandles(text);
    if (!handles.length) return [];
    const users = (window.allUsersData || []);
    const out = [];
    handles.forEach(h => {
      const u = users.find(x => x && x.uid && String(x.username || '').toLowerCase() === h);
      if (u && u.uid !== myUid()) out.push({ uid: u.uid, name: u.displayName || u.name || h });
    });
    return out;
  }

  /* ── @mention picker ───────────────────────────────────────────────────

     Group chat already resolves an @ through a popup, so a comment must too:
     typing @ and seeing nothing teaches people that tagging is broken. This
     is the same interaction, scoped to people you can actually reach.

     It inserts the @USERNAME (not the display name) because a display name
     can contain spaces - "@Chidi Okeke" would break the token at the space,
     the mention would never resolve, and the tag would silently do nothing.
     Usernames are unique and space-free, so they always resolve back. */

  let mentionPickList = [];
  let mentionPickIndex = 0;
  let mentionStart = -1;

  function mentionPickerOpen() {
    const box = el('nvMentionPicker');
    return !!(box && box.style.display !== 'none');
  }

  /* People a comment can tag. Connections first (you can only tag people you
     can reach), then anyone else already loaded, minus yourself. */
  function mentionCandidates() {
    const seen = {};
    const out = [];
    const push = (u, isConn) => {
      if (!u || !u.uid || u.uid === myUid() || seen[u.uid]) return;
      const handle = String(u.username || '').toLowerCase();
      if (!handle) return;                       // nothing to insert
      seen[u.uid] = 1;
      out.push({ uid: u.uid, handle: handle,
        name: u.displayName || u.name || handle, photo: u.photo || '',
        conn: !!isConn });
    };
    const conns = window.nexaMyConnections || {};
    Object.keys(conns).forEach(uid => {
      if (!conns[uid] || conns[uid].status !== 'accepted') return;
      push((window.allUsersData || []).find(u => u && u.uid === uid), true);
    });
    (window.allUsersData || []).forEach(u => push(u, false));
    return out;
  }

  /* Find the @word the caret is sitting in, if any. */
  function mentionQueryAt(value, caret) {
    const upto = String(value || '').slice(0, caret);
    const at = upto.lastIndexOf('@');
    if (at < 0) return null;
    /* The @ must start a word - an email like a@b.com is not a mention. */
    if (at > 0 && !/\s/.test(upto[at - 1])) return null;
    const frag = upto.slice(at + 1);
    if (/[^\p{L}\p{N}_.]/u.test(frag)) return null;
    return { start: at, query: frag.toLowerCase() };
  }

  function renderMentionPicker(query, start) {
    const box = el('nvMentionPicker');
    if (!box) return;
    mentionStart = start;
    const q = String(query || '');
    const matches = mentionCandidates().filter(p =>
      !q || p.handle.includes(q) || p.name.toLowerCase().includes(q));
    mentionPickList = matches.slice(0, 6);
    if (!mentionPickList.length) { hideMentionPicker(); return; }
    if (mentionPickIndex >= mentionPickList.length) mentionPickIndex = 0;
    box.innerHTML = mentionPickList.map((p, i) =>
      '<button type="button" class="nv-mention-row' +
        (i === mentionPickIndex ? ' active' : '') + '"' +
        ' onmousedown="event.preventDefault()"' +
        ' onclick="nexaVideosPickMentionAt(' + i + ')">' +
        '<img class="nv-mention-av" src="' +
          esc(safeUrl(p.photo || 'https://i.imgur.com/HeIi0wU.png')) + '" alt="">' +
        '<span class="nv-mention-name">' + esc(p.name) + '</span>' +
        '<span class="nv-mention-handle">@' + esc(p.handle) + '</span>' +
      '</button>').join('');
    box.style.display = 'block';
  }

  function hideMentionPicker() {
    const box = el('nvMentionPicker');
    if (box) { box.style.display = 'none'; box.innerHTML = ''; }
    mentionPickList = [];
    mentionPickIndex = 0;
    mentionStart = -1;
  }

  function moveMentionPick(delta) {
    if (!mentionPickList.length) return;
    mentionPickIndex = (mentionPickIndex + delta + mentionPickList.length) %
      mentionPickList.length;
    const box = el('nvMentionPicker');
    if (!box) return;
    [...box.children].forEach((row, i) =>
      row.classList.toggle('active', i === mentionPickIndex));
  }

  function pickMentionAt(i) {
    const p = mentionPickList[i];
    const inp = el('nvCommentInput');
    if (!p || !inp) return;
    const val = inp.value || '';
    const caret = inp.selectionStart == null ? val.length : inp.selectionStart;
    const start = mentionStart >= 0 ? mentionStart : val.lastIndexOf('@');
    const token = '@' + p.handle + ' ';
    inp.value = val.slice(0, start) + token + val.slice(caret);
    const pos = start + token.length;
    try { inp.setSelectionRange(pos, pos); } catch (_) {}
    inp.focus();
    hideMentionPicker();
    commentInput(inp.value);
  }

  /* A comment has no post button - you type and hit send - so a @mention has
     to be recognised AS YOU TYPE. Otherwise people type @chidi, nothing
     highlights, and they assume the tag took. This shows exactly who will be
     notified, which is the only honest feedback. */
  function commentInput(value) {
    const inp = el('nvCommentInput');
    const caret = inp && inp.selectionStart != null
      ? inp.selectionStart : String(value || '').length;
    const at = mentionQueryAt(value, caret);
    if (at) renderMentionPicker(at.query, at.start);
    else hideMentionPicker();
    const box = el('nvCommentMentions');
    if (!box) return;
    const people = resolvedMentions(value);
    if (!people.length) { box.style.display = 'none'; box.innerHTML = ''; return; }
    box.style.display = 'flex';
    box.innerHTML = '<span class="nv-comment-mentions-label">Will notify</span>' +
      people.map(p => '<span class="nv-chip nv-chip-person">@' + esc(p.name) + '</span>').join('');
  }

  /* Live feedback while typing a caption: the counter plus a chip for every
     #tag and every @handle that will actually be attached on post. Seeing the
     chips is what makes "did my tag take?" a non-question. */
  function captionInput(value) {
    const text = String(value || '');
    const count = el('nvCaptionCount');
    if (count) {
      count.textContent = text.length + '/300';
      count.classList.toggle('is-near', text.length > 260);
    }
    const chips = el('nvCaptionChips');
    if (!chips) return;
    const tags = parseTags(text);
    const people = resolvedMentions(text);
    if (!tags.length && !people.length) { chips.innerHTML = ''; return; }
    chips.innerHTML =
      tags.map(t => '<span class="nv-chip nv-chip-tag">#' + esc(t) + '</span>').join('') +
      people.map(p => '<span class="nv-chip nv-chip-person">@' + esc(p.name) + '</span>').join('');
  }

  function downloadNameFor(v) {
    const handle = nexaHandleOf(v) || 'video';
    const base = String((v && v.caption) || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40);
    const stamp = new Date(Number((v && v.createdAt) || Date.now()))
      .toISOString().slice(0, 10);
    return 'nexa-' + handle + '-' + (base ? base + '-' : '') + stamp + '.mp4';
  }

  /* The on-screen mark: a Nexa badge plus the creator's handle. It is
     pointer-events:none so it never eats a tap, and it is rendered for
     EVERY video - a clip with no resolvable name still gets the disc.
     This is display only; it is not burned into downloads. */
  function watermarkHtml(v) {
    const handle = nexaHandleOf(v);
    const label = handle ? '<span class="nv-wm-handle">@' + esc(handle) + '</span>' : '';
    return '<div class="nv-watermark" aria-hidden="true">' +
      '<span class="nv-wm-mark">N</span>' + label +
    '</div>';
  }

  /* Save the clip as-is. No watermark, no re-encode: the user gets the same
     file that plays on screen, straight from the CDN. */
  function downloadVideo(id, btn) {
    const v = findVideo(id);
    if (!v || !v.videoUrl) { toast('This video is no longer available', 'error'); return; }
    const name = downloadNameFor(v);

    if (typeof window.nexaDownloadMedia === 'function') {
      window.nexaDownloadMedia(v.videoUrl, name, btn);
    } else if (window.nexaNativeDownload && window.nexaNativeDownload(v.videoUrl, name)) {
      /* native shell took it */
    } else {
      const a = document.createElement('a');
      a.href = v.videoUrl; a.download = name; a.rel = 'noopener';
      a.style.display = 'none';
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
    }
    toast('\u2b07 Downloading', 'success');
  }

  function cloudThumb(url) {
    if (!url || String(url).indexOf('res.cloudinary.com') === -1) return '';
    return String(url)
      .replace('/video/upload/', '/video/upload/so_0,w_540/')
      .replace(/\.(mp4|webm|mov|m4v|avi|ogv)(\?.*)?$/i, '.jpg$2');
  }

  // ── feed: subscribe / page ───────────────────────────────────────────────
  /* The videos collection is filtered by `kind`. A Moment is kind 'photo'; a
     video is kind 'video' OR has no kind at all (every doc posted before
     Moments existed). Keeping the legacy branch in ONE place means a missing
     `kind` never silently hides the whole back catalogue. */
  function isPhoto(v) { return !!v && v.kind === 'photo'; }
  /* IMPORTANT: never filter videos with an inequality such as `kind != 'photo'`.
     Firestore range/inequality filters DROP documents where the field is
     missing, so `!=` would silently hide every video posted before Moments
     existed - i.e. the entire back catalogue. The video feed therefore reads
     the collection unfiltered and rejects photos client-side; only the Moments
     feed (an equality on 'photo') is filtered in the query. */
  function kindFilter(kind) {
    return (kind === 'photo' && !state.noIndex)
      ? window.db.collection('videos').where('kind', '==', 'photo')
      : window.db.collection('videos');
  }
  /* The `kind ==` query is ordered by createdAt, so Firestore needs a composite
     index for it. Until that index exists it rejects the query outright and
     EVERY Moment disappears while videos keep working. Falling back to the
     unfiltered read (exactly what the video feed does) plus keepKind() means a
     missing index costs a few extra reads instead of the whole feed - so widen
     the page to still reach the photos behind a run of videos. */
  function feedLimit() { return state.noIndex ? PAGE * 5 : PAGE; }
  function keepKind(v, kind) {
    return kind === 'photo' ? v.kind === 'photo' : v.kind !== 'photo';
  }
  /* User-facing noun for the CURRENT feed. Both feeds run through this one
     module, so copy that hardcodes "video" leaks onto Moments ("Delete this
     video?" over a photo). Always ask here instead. */
  function noun() { return state.kind === 'photo' ? 'Moment' : 'video'; }

  /* A photo post's first image, used anywhere a single thumbnail is needed. */
  function photoCover(v) {
    if (!v) return '';
    if (v.photoUrl) return v.photoUrl;
    if (Array.isArray(v.images) && v.images.length) return v.images[0];
    return '';
  }

  /* Downscale before upload. Phone cameras hand over 4-12 MB files, so a
     multi-photo post is a slow upload on mobile data and a lot of Cloudinary
     quota for an image that renders at ~400px wide. Resize is instant. */
  function shrinkPhoto(file) {
    return new Promise((resolve) => {
      const fail = () => resolve(file);
      if (!file || !/^image\//.test(file.type)) { resolve(file); return; }
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onerror = () => { URL.revokeObjectURL(url); fail(); };
      img.onload = () => {
        try {
          const longest = Math.max(img.width, img.height) || 0;
          if (longest <= PHOTO_MAX_EDGE) { URL.revokeObjectURL(url); resolve(file); return; }
          const scale = PHOTO_MAX_EDGE / longest;
          const canvas = document.createElement('canvas');
          canvas.width = Math.round(img.width * scale);
          canvas.height = Math.round(img.height * scale);
          const ctx = canvas.getContext('2d');
          if (!ctx) { URL.revokeObjectURL(url); resolve(file); return; }
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          canvas.toBlob((blob) => {
            URL.revokeObjectURL(url);
            if (!blob) { resolve(file); return; }
            // Keep the base name so the stored file still reads sensibly.
            resolve(new File([blob], (file.name || 'photo').replace(/\.[^.]+$/, '') + '.jpg',
              { type: 'image/jpeg' }));
          }, 'image/jpeg', PHOTO_QUALITY);
        } catch (e) { URL.revokeObjectURL(url); resolve(file); }
      };
      img.src = url;
    });
  }

  function open(focusVideoId, opts) {
    if (!window.db || !myUid()) return;
    const wantKind = (opts && opts.kind) || 'video';
    const wantHost = (opts && opts.hostId) || 'nexaVideosRoot';
    // Switching between Videos and Moments reuses this module, so the previous
    // feed's listener and cards have to go or the two would interleave.
    if (state.kind !== wantKind || state.hostId !== wantHost) {
      if (state.unsub) { try { state.unsub(); } catch (e) {} state.unsub = null; }
      state.kind = wantKind;
      state.hostId = wantHost;
      state.started = false;
      state.videos = [];
      state.feedTab = 'foryou';
      state.oldestCreatedAt = null;
      state.exhausted = false;
      state.activeId = null;
      const oldHost = document.getElementById(wantHost);
      if (oldHost) { oldHost.dataset.built = ''; oldHost.innerHTML = ''; }
    }
    if (focusVideoId) state.focusVideoId = focusVideoId;
    renderShell();
    const shellFeed = el('nvFeed');
    if (shellFeed) shellFeed.classList.toggle('nv-feed-posts', state.kind === 'photo');
    if (!state.started) start();
    else if (state.focusVideoId) focusPendingVideo();
  }

  function start() {
    state.started = true;
    state.exhausted = false;
    state.oldestCreatedAt = null;
    state.videos = [];
    try {
      state.unsub = kindFilter(state.kind)
        .orderBy('createdAt', 'desc')
        .limit(feedLimit())
        .onSnapshot(snap => {
          const fresh = [];
          snap.forEach(d => {
            const v = Object.assign({ id: d.id }, d.data());
            if (keepKind(v, state.kind)) fresh.push(v);
          });
          // Merge with any older pages already loaded (dedupe by id, keep order).
          const older = state.videos.filter(v => {
            const t = Number(v.createdAt) || 0;
            const minFresh = fresh.length ? (Number(fresh[fresh.length - 1].createdAt) || 0) : Infinity;
            return t < minFresh;
          });
          state.videos = fresh.concat(older);
          if (fresh.length) state.oldestCreatedAt = Number(fresh[fresh.length - 1].createdAt) || state.oldestCreatedAt;
          renderFeed();
        }, err => {
          console.warn('videos listener error', err && err.message);
          if (window.nexaNoteQuotaError) window.nexaNoteQuotaError(err);
          /* A Moments feed is the only one that needs a composite index
             (kind == + createdAt desc). When it is missing Firestore fails
             preconditions with a console URL, and every photo silently
             vanishes while the VIDEO feed still works - which reads as "my
             pics never show up". Say so instead of a generic failure. */
          const msg = String((err && (err.code || '') + ' ' + (err.message || '')) || '');
          if (state.kind === 'photo' && !state.noIndex && /index|failed-precondition/i.test(msg)) {
            const url = (msg.match(/https?:\/\/\S+/) || [])[0];
            console.warn('Moments: composite index missing, filtering client-side instead.'
              + (url ? ' Create it to save reads: ' + url : ''));
            state.noIndex = true;
            if (state.unsub) { try { state.unsub(); } catch (e) {} state.unsub = null; }
            start();
            return;
          }
          renderEmpty(state.kind === 'photo'
            ? 'Could not load Moments right now.'
            : 'Could not load videos right now.');
        });
    } catch (e) {
      console.warn('videos subscribe failed', e);
    }
  }

  function stop() {
    if (state.unsub) { try { state.unsub(); } catch (e) {} state.unsub = null; }
    // Leaving the tab must silence the clip, not just drop the listener.
    const feed = el('nvFeed');
    if (feed) feed.querySelectorAll('.nv-video').forEach(v => { try { v.pause(); } catch (e) {} });
    stopActiveFeedSound();
    state.started = false;
  }

  function loadOlder() {
    if (state.loadingOlder || state.exhausted || !state.oldestCreatedAt) return;
    state.loadingOlder = true;
    const pill = el('nvLoadOlder');
    if (pill) pill.style.display = 'block';
    kindFilter(state.kind)
      .orderBy('createdAt', 'desc')
      .startAfter(state.oldestCreatedAt)
      .limit(feedLimit())
      .get()
      .then(snap => {
        const add = [];
        snap.forEach(d => {
          const v = Object.assign({ id: d.id }, d.data());
          if (!keepKind(v, state.kind)) return;
          if (!state.videos.some(x => x.id === v.id)) add.push(v);
        });
        if (!add.length) { state.exhausted = true; }
        else {
          state.videos = state.videos.concat(add);
          state.oldestCreatedAt = Number(add[add.length - 1].createdAt) || state.oldestCreatedAt;
          appendCards(add);
        }
        if (add.length < PAGE) state.exhausted = true;
      })
      .catch(err => { console.warn('loadOlder failed', err && err.message); if (window.nexaNoteQuotaError) window.nexaNoteQuotaError(err); })
      .finally(() => { state.loadingOlder = false; if (pill) pill.style.display = 'none'; });
  }

  // ── render ───────────────────────────────────────────────────────────────
  function renderShell() {
    // The active host, not a hardcoded one: Moments mounts into #nexaMomentsRoot
    // and building the shell into the videos root would leave the photo feed
    // invisible (and two #nvFeed elements fighting over one id).
    const host = hostEl();
    if (!host) return;
    if (!host.dataset.built) {
      host.dataset.built = '1';
      host.innerHTML =
        '<div class="nv-feed-tabs" id="nvFeedTabs" role="tablist" aria-label="Feed filter">' +
          '<button type="button" class="nv-feed-tab active" data-tab="foryou" onclick="nexaVideosSetFeedTab(\'foryou\')" role="tab" aria-selected="true">For You</button>' +
          '<button type="button" class="nv-feed-tab" data-tab="following" onclick="nexaVideosSetFeedTab(\'following\')" role="tab" aria-selected="false">Following</button>' +
          '<button type="button" class="nv-feed-tab" data-tab="trending" onclick="nexaVideosSetFeedTab(\'trending\')" role="tab" aria-selected="false">Trending</button>' +
        '</div>' +
        '<div class="nv-feed" id="nvFeed" tabindex="0"></div>' +
        '<button class="nv-sound" id="nvSoundBtn" onclick="nexaVideosToggleSound()" aria-label="Toggle sound">' +
          '<i data-lucide="volume-x" style="width:20px;height:20px;"></i></button>' +
        '<div class="nv-load-older" id="nvLoadOlder" style="display:none;">Loading…</div>';
      const feed = el('nvFeed');
      /* Videos are full-bleed reels that snap one-per-screen; Moments are a
         scrolling POST feed, so the same element carries a different layout
         class. Without this the posts snap like reels - each one taller than
         the viewport, so scrolling felt like it was fighting back. */
      feed.classList.toggle('nv-feed-posts', state.kind === 'photo');
      feed.addEventListener('click', onFeedClick);
      feed.addEventListener('pointerdown', onFeedPointerDown);
      feed.addEventListener('pointerup', onFeedPointerUp);
      feed.addEventListener('pointercancel', clearLongPress);
      feed.addEventListener('scroll', onFeedScroll, { passive: true });
      setupObserver();
      if (window.lucide) window.lucide.createIcons();
      applySound();
    }
  }

  // The feed used to do `feed.innerHTML = …` on every snapshot, which recreated
  // every <video> element — so any like/comment/share from anyone restarted the
  // clip you were watching. It now diffs: existing cards are REUSED (their
  // <video> is never touched) and only the changed numbers/meta are patched;
  // new cards are inserted, deleted ones removed, order fixed.
  function filteredFeedVideos() {
    const list = state.videos.slice();
    const tab = state.feedTab || 'foryou';
    if (tab === 'following') {
      const me = whoAmI();
      return list
        .filter(v => {
          if (!v || !v.uid) return false;
          if (v.uid === me) return true;
          try { return relationshipWith(v.uid).following === 'accepted'; } catch (e) { return false; }
        })
        .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
    }
    if (tab === 'trending') {
      return list.sort((a, b) => {
        const score = (x) => ((Number(x.likes) || 0) * 2) + ((Number(x.commentsCount) || 0) * 3) + ((Number(x.shares) || 0) * 2) + ((Number(x.views) || 0) * 0.05);
        const diff = score(b) - score(a);
        return diff !== 0 ? diff : ((Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
      });
    }
    // For You: newest first, strictly deterministic from top to bottom.
    return list.sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
  }

  function _syncFeedTabPills() {
    const activeTab = state.feedTab || 'foryou';
    const tabs = el('nvFeedTabs');
    if (!tabs) return;
    tabs.querySelectorAll('.nv-feed-tab').forEach(b => {
      const active = b.getAttribute('data-tab') === activeTab;
      b.classList.toggle('active', active);
      b.setAttribute('aria-selected', active ? 'true' : 'false');
    });
  }

  function setFeedTab(tab) {
    const next = (tab === 'following' || tab === 'trending') ? tab : 'foryou';
    state.feedTab = next;
    _syncFeedTabPills();
    const feed = el('nvFeed');
    let prevSnap = '';
    if (feed) {
      // Pause current clips and reset active marker so the newly selected tab's
      // top video/Moment starts cleanly right away.
      feed.querySelectorAll('.nv-card').forEach(c => {
        c.classList.remove('nv-visible', 'nv-playing');
        const v = c.querySelector('.nv-video');
        if (v && !v.paused) { try { v.pause(); } catch (e) {} }
      });
      state.activeId = null;
      prevSnap = feed.style.scrollSnapType;
      feed.style.scrollSnapType = 'none';
      feed.scrollTop = 0;
    }
    renderFeed();
    if (feed) {
      // Reset scroll AFTER DOM reorder so scroll-anchoring or mandatory snap
      // never leaves the user halfway down the newly selected tab.
      feed.scrollTop = 0;
      const snapBack = () => {
        feed.scrollTop = 0;
        feed.style.scrollSnapType = prevSnap;
        if (state.kind !== 'photo') {
          const first = feed.querySelector('.nv-card');
          if (first) {
            first.classList.add('nv-visible');
            state.activeId = first.getAttribute('data-id');
            const vid = first.querySelector('.nv-video');
            if (vid) {
              try { vid.currentTime = 0; } catch (e) {}
              tryPlay(vid);
            }
          }
        }
      };
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(snapBack);
      else snapBack();
    }
  }

  function renderFeed() {
    const feed = el('nvFeed');
    if (!feed) return;
    _syncFeedTabPills();
    const visible = filteredFeedVideos();
    if (!visible.length) {
      const noun = state.kind === 'photo' ? 'Moments' : 'videos';
      const msg = (state.feedTab === 'following')
        ? ('No ' + noun + ' from people you follow yet.')
        : (state.kind === 'photo'
            ? 'No Moments yet. Share your first photo!'
            : 'No videos yet. Be the first to post one!');
      renderEmpty(msg);
      return;
    }
    const empty = feed.querySelector('.nv-empty');
    if (empty) empty.remove();

    const existing = {};
    feed.querySelectorAll('.nv-card').forEach(c => { existing[c.getAttribute('data-id')] = c; });

    const wanted = {};
    visible.forEach(v => { wanted[v.id] = true; });
    Object.keys(existing).forEach(id => { if (!wanted[id]) existing[id].remove(); });

    let prev = null;
    visible.forEach(v => {
      let card = existing[v.id];
      if (!card) {
        const t = document.createElement('div');
        t.innerHTML = isPhoto(v) ? photoCardHtml(v) : cardHtml(v);
        card = t.firstElementChild;
        if (isPhoto(v)) bindCarousel(card, v);
        existing[v.id] = card;
      } else {
        patchCard(card, v);
      }
      const shouldBe = prev ? prev.nextSibling : feed.firstChild;
      if (card !== shouldBe) feed.insertBefore(card, shouldBe);
      prev = card;
    });

    applySound();
    syncFollowButtons();
    if (window.lucide) window.lucide.createIcons();
    setupObserver();
    if (!state.focusVideoId && !feed.querySelector('.nv-card.nv-visible')) {
      const first = feed.querySelector('.nv-card');
      if (first) first.classList.add('nv-visible');
    }
    if (state.focusVideoId) focusPendingVideo();
  }

  // Patch the volatile bits of a card WITHOUT touching its <video>.
  function metaSig(v) { return (v.caption || ''); }

  // Light-touch follow-button sync (no meta rebuild, so the <video> is safe).
  function syncFollowButtons() {
    const me = whoAmI();
    const feed = el('nvFeed');
    if (!feed) return;
    feed.querySelectorAll('.nv-card').forEach(card => {
      const uid = card.getAttribute('data-uid') || '';
      const btn = card.querySelector('.nv-follow-btn');
      if (!btn) return;
      if (!uid || uid === me) { btn.style.display = 'none'; return; }
      const following = relationshipWith(uid).following === 'accepted';
      btn.style.display = '';
      btn.classList.toggle('following', following);
      if (btn.textContent !== (following ? 'Following' : 'Follow')) btn.textContent = following ? 'Following' : 'Follow';
    });
  }

  function patchCard(card, v) {
    const set = (sel, text) => {
      const n = card.querySelector(sel);
      if (n && n.textContent !== text) n.textContent = text;
    };
    set('.nv-rail-like .nv-rail-count', fmtCount(v.likes));
    set('[data-act="comment"] .nv-rail-count', fmtCount(v.commentsCount));
    // Shares: adopt the server number only when it has moved FORWARD. A
    // snapshot that lands before our increment write commits carries the OLD
    // value; taking it blindly would wipe the count we just painted and make
    // the share look like it didn't register.
    const serverShares = Number(v.shares) || 0;
    if (state.sharesExact[v.id] === undefined || serverShares > state.sharesExact[v.id]) {
      state.sharesExact[v.id] = serverShares;
    }
    set('[data-act="share"] .nv-rail-count', fmtCount(state.sharesExact[v.id]));
    const likeBtn = card.querySelector('.nv-rail-like');
    if (likeBtn) likeBtn.classList.toggle('liked', !!state.likedMine[v.id]);
    const meta = card.querySelector('.nv-meta');
    if (meta && meta.getAttribute('data-sig') !== metaSig(v)) meta.outerHTML = metaHtml(v);
  }

  // Scroll to + play the ?video=<id> deep-link target, fetching it directly if
  // it is not in the first page of the feed.
  function focusPendingVideo() {
    const id = state.focusVideoId;
    if (!id) return;
    const feed = el('nvFeed');
    if (!feed) return;
    const jump = () => {
      const safeId = id.replace(/["'\\]/g, '');
      const card = feed.querySelector('.nv-card[data-id="' + safeId + '"]');
      if (!card) return false;
      // Pause every other video and clear active state so the top video never
      // keeps playing over the deep-linked clip.
      feed.querySelectorAll('.nv-card').forEach(c => {
        if (c === card) return;
        c.classList.remove('nv-visible', 'nv-playing');
        const ov = c.querySelector('.nv-video');
        if (ov && !ov.paused) { try { ov.pause(); } catch (e) {} }
      });
      state.activeId = id;
      card.scrollIntoView({ block: 'start' });
      card.classList.add('nv-visible');
      const video = card.querySelector('.nv-video');
      if (video) {
        try { video.currentTime = 0; } catch (e) {}
        tryPlay(video);
        card.classList.add('nv-playing');
      }
      state.focusVideoId = null;
      return true;
    };
    if (jump()) return;
    if (state.focusFetching) return;
    state.focusFetching = true;
    window.db.collection('videos').doc(id).get().then(d => {
      state.focusFetching = false;
      if (!d.exists) { state.focusVideoId = null; return; }
      const data = Object.assign({ id: d.id }, d.data());
      const docIsPhoto = data.kind === 'photo';
      // If a shared link landed in the wrong feed (e.g. a Moment opened in
      // Videos), route to the matching feed so it always displays.
      if (docIsPhoto && state.kind !== 'photo') {
        state.focusVideoId = null;
        if (typeof window.openHomeMoments === 'function') window.openHomeMoments();
        open(id, { kind: 'photo', hostId: 'nexaMomentsRoot' });
        return;
      }
      if (!docIsPhoto && state.kind === 'photo') {
        state.focusVideoId = null;
        if (typeof window.openHomeVideos === 'function') window.openHomeVideos();
        open(id, { kind: 'video', hostId: 'nexaVideosRoot' });
        return;
      }
      if (!state.videos.some(v => v.id === id)) {
        state.videos = [data].concat(state.videos);
        renderFeed();
      }
      requestAnimationFrame(() => { if (state.focusVideoId) focusPendingVideo(); });
    }).catch(() => { state.focusFetching = false; state.focusVideoId = null; });
  }

  function appendCards(list) {
    const feed = el('nvFeed');
    if (!feed) return;
    const empty = feed.querySelector('.nv-empty');
    if (empty) empty.remove();
    feed.insertAdjacentHTML('beforeend', list.map(v => isPhoto(v) ? photoCardHtml(v) : cardHtml(v)).join(''));
    feed.querySelectorAll('.nv-card-photo').forEach(c => {
      const v = list.find(x => x.id === c.getAttribute('data-id'));
      if (v) bindCarousel(c, v);
    });
    applySound();
    if (window.lucide) window.lucide.createIcons();
    setupObserver();
  }

  function renderEmpty(msg) {
    const feed = el('nvFeed');
    if (!feed) return;
    feed.innerHTML = '<div class="nv-empty">' +
      '<div class="nv-empty-ic"><i data-lucide="clapperboard" style="width:38px;height:38px;"></i></div>' +
      '<div class="nv-empty-title">' + (state.kind === 'photo' ? 'Moments' : 'Videos') + '</div>' +
      '<div class="nv-empty-text">' + esc(msg) + '</div>' +
      '<button class="nv-empty-btn" onclick="nexaVideosOpenComposer()">' +
        (state.kind === 'photo' ? 'Post a Moment' : 'Upload a video') + '</button>' +
      '</div>';
    if (window.lucide) window.lucide.createIcons();
  }

  // Follow / Following button for the author row. Hidden on our own videos.
  function followBtnHtml(v) {
    const uid = v.uid || '';
    if (!uid || uid === whoAmI()) return '';
    const following = relationshipWith(uid).following === 'accepted';
    return '<button class="nv-follow-btn' + (following ? ' following' : '') +
      '" data-follow="' + esc(uid) + '" data-act="follow" data-id="' + esc(v.id) + '" aria-label="Follow">' +
      (following ? 'Following' : 'Follow') + '</button>';
  }

  function metaHtml(v, opts) {
    const withCaption = !(opts && opts.withCaption === false);
    const withSound = (opts && typeof opts.withSound === 'boolean') ? opts.withSound : withCaption;
    return '' +
      '<div class="nv-meta" data-sig="' + esc(metaSig(v)) + '">' +
        '<div class="nv-author-row">' +
          '<div class="nv-author nv-author-tap" onclick="event.stopPropagation();nexaProfileOpen(\'' + esc(v.uid || '') + '\')" title="View profile">' +
            '<img class="nv-author-pic" src="' + esc(safeUrl(v.authorPhoto || 'https://i.imgur.com/HeIi0wU.png')) + '" alt="">' +
            '<span class="nv-author-name">@' + esc(v.authorName || 'user') + '</span>' +
            '<span class="nv-dot">·</span>' +
            '<span class="nv-time">' + esc(timeAgo(Number(v.createdAt))) + '</span>' +
          '</div>' +
          followBtnHtml(v) +
        '</div>' +
        (withCaption && v.caption ? '<div class="nv-caption">' + taggedTextHtml(v.caption) + '</div>' : '') +
        (withSound ? soundBadgeHtml(v) : '') +
      '</div>';
  }

  /* A Moment card. Deliberately built from the SAME blocks as cardHtml (meta,
     rail, shade) so likes/comments/shares/save/download are the exact same
     delegated handlers - no parallel photo implementation to keep in sync.
     Only the media stage differs: a horizontal snap carousel instead of a
     <video>. */
  /* A Moment is a POST, not a reel.

     It used to be built as a full-bleed, full-height card with the caption and
     the action rail floating ON the picture - the exact same stage as a video.
     A photo therefore read as "a video that isn't playing", and people kept
     asking where the picture was supposed to show up. A Moment now reads like
     a social post: header, picture, actions, caption. Only the placement
     differs; metaHtml/rail are the SAME blocks a video card uses, so likes,
     comments, shares, save, download and follow are the identical delegated
     handlers - there is no parallel photo implementation to keep in sync. */
  function photoCardHtml(v) {
    const imgs = (Array.isArray(v.images) && v.images.length)
      ? v.images
      : (v.photoUrl ? [v.photoUrl] : []);
    const liked = !!state.likedMine[v.id];
    const multi = imgs.length > 1;
    const slides = imgs.map((u, i) =>
      '<div class="nv-slide" data-slide="' + i + '">' +
        '<img src="' + esc(safeUrl(u)) + '" alt="" loading="' + (i === 0 ? 'eager' : 'lazy') + '">' +
      '</div>').join('');
    const dots = multi
      ? '<div class="nv-slide-dots" id="nvDots-' + esc(v.id) + '">' +
          imgs.map((_, i) => '<i class="nv-slide-dot' + (i === 0 ? ' on' : '') + '"></i>').join('') +
        '</div>'
      : '';
    const badge = multi ? '<div class="nv-slide-count" id="nvCount-' + esc(v.id) + '">1/' + imgs.length + '</div>' : '';
    return '' +
      '<div class="nv-card nv-card-photo" data-id="' + esc(v.id) + '" data-uid="' + esc(v.uid || '') + '">' +
        // Header is author-only: the caption belongs UNDER the picture, the way
        // a post reads, not above it like a clip's title.
        '<div class="nv-post-head">' + metaHtml(v, { withCaption: false }) + '</div>' +
        '<div class="nv-post-media">' +
          '<div class="nv-carousel" id="nvCar-' + esc(v.id) + '">' + slides + '</div>' +
          badge +
          dots +
          // No watermark here: the `N @handle` mark is reel branding burned
          // over a playing clip. On a photo it just scrawls text on the picture.
          '<div class="nv-heart" id="nvHeart-' + esc(v.id) + '">' +
            '<i data-lucide="heart" style="width:84px;height:84px;"></i></div>' +
        '</div>' +
        '<div class="nv-post-rail">' +
          '<button class="nv-rail-btn nv-rail-like' + (liked ? ' liked' : '') + '" data-act="like" data-id="' + esc(v.id) + '" aria-label="Like">' +
            '<i data-lucide="heart" style="width:22px;height:22px;"></i>' +
            '<span class="nv-rail-count" id="nvLikeCount-' + esc(v.id) + '">' + fmtCount(v.likes) + '</span></button>' +
          '<button class="nv-rail-btn" data-act="comment" data-id="' + esc(v.id) + '" aria-label="Comments">' +
            '<i data-lucide="message-circle" style="width:22px;height:22px;"></i>' +
            '<span class="nv-rail-count" id="nvCommentCount-' + esc(v.id) + '">' + fmtCount(v.commentsCount) + '</span></button>' +
          '<button class="nv-rail-btn nv-rail-share" data-act="share" data-id="' + esc(v.id) + '" aria-label="Share">' +
            '<i data-lucide="share-2" style="width:21px;height:21px;"></i>' +
            '<span class="nv-rail-count" id="nvShareCount-' + esc(v.id) + '">' + fmtCount(v.shares) + '</span></button>' +
          '<button class="nv-rail-btn nv-rail-download" data-act="download" data-id="' + esc(v.id) + '" aria-label="Download">' +
            '<i data-lucide="download" style="width:21px;height:21px;"></i></button>' +
          '<button class="nv-rail-btn nv-rail-save" data-act="save" data-id="' + esc(v.id) + '" aria-label="Save">' +
            '<i data-lucide="bookmark" style="width:21px;height:21px;"></i></button>' +
          '<div class="nv-rail-more" data-act="more" data-id="' + esc(v.id) + '">' +
            '<i data-lucide="more-vertical" style="width:20px;height:20px;"></i></div>' +
        '</div>' +
        // Caption under the actions. Same tagged renderer as a video caption,
        // so #hashtags and @mentions stay tappable.
        (v.caption ? '<div class="nv-post-foot"><div class="nv-caption">' + taggedTextHtml(v.caption) + '</div></div>' : '') +
        soundBadgeHtml(v) +
      '</div>';
  }

  /* A photo post must show the WHOLE picture at its own shape. The frame used to
     be a fixed 4:5 with `cover`, which sliced 55% off a landscape phone photo and
     73% off a panorama, and a gallery photo saved from a desktop can only get
     worse. Nothing was ever upscaled (measured 0.07-0.19 device px per source px),
     so "not sharp" was really "half the picture is gone". The frame now takes the
     photo's aspect ratio, clamped so a very tall or very wide image still fits a
     feed, and `contain` replaces `cover` so nothing is cut. */
  /* Wide enough to cover the shapes phones actually produce: 9:16 (0.5625)
     portraits and 16:9 (1.78) landscapes both land on their true ratio, so
     neither needs letterbox bars. Only genuinely extreme crops get clamped. */
  const PHOTO_RATIO_MIN = 0.5;   /* 1:2 */
  const PHOTO_RATIO_MAX = 1.9;   /* ~15:8 */

  function clampRatio(r) {
    if (!r || !isFinite(r) || r <= 0) return 0.8;
    return Math.max(PHOTO_RATIO_MIN, Math.min(PHOTO_RATIO_MAX, r));
  }

  function applyPhotoRatio(media, ratio) {
    if (!media) return;
    const r = clampRatio(ratio);
    /* Both the ratio AND the height cap have to be known to the CSS: a box
       clamped only by max-height shrinks its height but keeps full width, which
       silently distorts the shape (a square became 1.11:1). The stylesheet uses
       these to derive a width that fits under the cap. */
    media.style.setProperty('--nv-photo-r', String(r));
    media.style.aspectRatio = String(r);
  }

  function sizePhotoFromImage(img, media) {
    if (!img || !media) return;
    const set = function () {
      if (img.naturalWidth && img.naturalHeight) {
        applyPhotoRatio(media, img.naturalWidth / img.naturalHeight);
      }
    };
    if (img.complete && img.naturalWidth) set();
    else if (!img._nvSized) {
      img._nvSized = true;
      img.addEventListener('load', set, { once: true });
    }
  }

  /* Keep the counter and the dots in step with the carousel's scroll position.
     Bound once per card; the scroll itself is native snap, so this only reads. */
  function bindCarousel(card, v) {
    const car = card.querySelector('.nv-carousel');
    if (!car || car._nvBound) return;
    /* Frame the post from its FIRST photo. Multi-photo posts keep one frame and
       letterbox the rest, which is steadier than resizing the card mid-swipe. */
    sizePhotoFromImage(car.querySelector('.nv-slide img'), card.querySelector('.nv-post-media'));
    car._nvBound = true;
    const dots = card.querySelectorAll('.nv-slide-dot');
    const count = card.querySelector('.nv-slide-count');
    const total = car.querySelectorAll('.nv-slide').length;
    car.addEventListener('scroll', () => {
      const w = car.clientWidth || 1;
      const i = Math.min(total - 1, Math.max(0, Math.round(car.scrollLeft / w)));
      if (count) count.textContent = (i + 1) + '/' + total;
      dots.forEach((d, di) => d.classList.toggle('on', di === i));
    }, { passive: true });
    // A tap on the left/right third pages the carousel instead of liking.
    // A Moment opens its picture full-size instead (see onFeedClick), so the
    // pager stands down there rather than scrolling under the open viewer.
    car.addEventListener('click', (e) => {
      if (e.target.closest('[data-act]')) return;
      if (car.closest('.nv-card-photo')) return;
      const rect = car.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const forward = x > rect.width / 2;
      car.scrollBy({ left: forward ? rect.width : -rect.width, behavior: 'smooth' });
    });
  }

  function cardHtml(v) {
    const thumb = v.thumbUrl || cloudThumb(v.videoUrl);
    const poster = thumb ? ' poster="' + esc(safeUrl(thumb)) + '"' : '';
    const liked = !!state.likedMine[v.id];
    return '' +
      '<div class="nv-card" data-id="' + esc(v.id) + '" data-uid="' + esc(v.uid || '') + '">' +
        '<video class="nv-video" src="' + esc(safeUrl(v.videoUrl)) + '"' + poster +

          ' playsinline webkit-playsinline loop preload="auto"></video>' +
        watermarkHtml(v) +
        '<div class="nv-shade"></div>' +
        '<div class="nv-heart" id="nvHeart-' + esc(v.id) + '">' +
          '<i data-lucide="heart" style="width:84px;height:84px;"></i></div>' +
        '<div class="nv-play-hint" aria-hidden="true">' +
          '<i data-lucide="play" style="width:30px;height:30px;"></i></div>' +
        '<div class="nv-loading" aria-hidden="true"><span class="nv-spinner"></span></div>' +
        '<div class="nv-error" role="alert">' +
          '<i data-lucide="wifi-off" style="width:30px;height:30px;"></i>' +
          '<span class="nv-error-msg">Couldn\'t play this video</span>' +
          '<button class="nv-error-retry" type="button" data-act="retry" data-id="' + esc(v.id) + '">Retry</button>' +
        '</div>' +
        '<div class="nv-dur">' + (v.duration ? '0:00 / ' + fmtDur(Number(v.duration) * 1000) : '') + '</div>' +
        metaHtml(v) +
        '<div class="nv-rail">' +
          '<button class="nv-rail-btn nv-rail-like' + (liked ? ' liked' : '') + '" data-act="like" data-id="' + esc(v.id) + '" aria-label="Like">' +
            '<i data-lucide="heart" style="width:26px;height:26px;"></i>' +
            '<span class="nv-rail-count" id="nvLikeCount-' + esc(v.id) + '">' + fmtCount(v.likes) + '</span></button>' +
          '<button class="nv-rail-btn" data-act="comment" data-id="' + esc(v.id) + '" aria-label="Comments">' +
            '<i data-lucide="message-circle" style="width:26px;height:26px;"></i>' +
            '<span class="nv-rail-count" id="nvCommentCount-' + esc(v.id) + '">' + fmtCount(v.commentsCount) + '</span></button>' +
          '<button class="nv-rail-btn nv-rail-share" data-act="share" data-id="' + esc(v.id) + '" aria-label="Share">' +
            '<i data-lucide="share-2" style="width:25px;height:25px;"></i>' +
            '<span class="nv-rail-count" id="nvShareCount-' + esc(v.id) + '">' + fmtCount(v.shares) + '</span></button>' +
          '<button class="nv-rail-btn nv-rail-download" data-act="download" data-id="' + esc(v.id) + '" aria-label="Download">' +
            '<i data-lucide="download" style="width:25px;height:25px;"></i></button>' +
          '<button class="nv-rail-btn nv-rail-save" data-act="save" data-id="' + esc(v.id) + '" aria-label="Save">' +
            '<i data-lucide="bookmark" style="width:25px;height:25px;"></i></button>' +
        '</div>' +
        '<div class="nv-scrub-tip" aria-hidden="true">0:00</div>' +
        '<div class="nv-progress"><i id="nvProg-' + esc(v.id) + '"></i></div>' +
      '</div>';
  }

  // ── visibility / autoplay ────────────────────────────────────────────────
  let _observer = null;
  function setupObserver() {
    const feed = el('nvFeed');
    if (!feed) return;
    if (_observer) { _observer.disconnect(); }
    _observer = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        const card = entry.target;
        const video = card.querySelector('.nv-video');
        const id = card.getAttribute('data-id');
        const isPhotoCard = card.classList.contains('nv-card-photo');
        if (entry.isIntersecting && entry.intersectionRatio >= 0.6) {
          if (_activeFeedSoundCard && _activeFeedSoundCard !== card) {
            stopActiveFeedSound();
          }
          card.classList.add('nv-visible');
          state.activeId = id;
          if (!isPhotoCard) {
            attachVideoTime(card, video);
            tryPlay(video);
          } else if (state.soundOn && card.querySelector('.nv-sound-pill[data-sound-url]')) {
            playCardSound(card, false);
          }
          bumpView(id, card.getAttribute('data-uid'));
          ensureLikedState(id, card);
          ensureSavedState(id, card);
          ensureSharedState(id, card);
        } else {
          card.classList.remove('nv-visible');
          if (video && !video.paused) { try { video.pause(); } catch (e) {} }
          if (_activeFeedSoundCard === card) {
            stopActiveFeedSound();
          }
        }
      });
    }, { root: feed, threshold: [0, 0.6, 0.95] });
    feed.querySelectorAll('.nv-card').forEach(c => _observer.observe(c));
  }

  // Drives the progress bar + duration badge from the real media clock.
  function attachVideoTime(card, video) {
    if (!video || video._nvTime) return;
    video._nvTime = true;
    const prog = card.querySelector('.nv-progress > i');
    const durEl = card.querySelector('.nv-dur');
    const paint = () => {
      const d = video.duration;
      // "watched / total" so you can see how far in you are, not just the length.
      if (durEl && isFinite(d) && d > 0) durEl.textContent = fmtDur((video.currentTime || 0) * 1000) + ' / ' + fmtDur(d * 1000);
      if (prog && isFinite(d) && d > 0) {
        prog.style.width = Math.min(100, (video.currentTime / d) * 100) + '%';
      }
    };
    video.addEventListener('timeupdate', paint);
    video.addEventListener('loadedmetadata', paint);
    video.addEventListener('durationchange', paint);
    attachPlaybackState(card, video);
    paint();
  }

  // Buffering spinner + error recovery. The spinner shows while the media is
  // fetching (waiting/stalled/seeking) and hides the moment it can play again.
  // An `error` swaps in the retry overlay; `recoverVideo` nudges a stalled
  // stream ONCE (reload preserving position) before surfacing that overlay.
  function setLoading(card, on) {
    if (!card) return;
    card.classList.toggle('nv-buffering', !!on);
  }
  function attachPlaybackState(card, video) {
    if (!video || video._nvPlayback) return;
    video._nvPlayback = true;
    let errTimer = null, stallTimer = null;
    const clearStall = () => { if (stallTimer) { clearTimeout(stallTimer); stallTimer = null; } };
    // A stream that buffers forever never fires `error`, so arm a watchdog: if
    // it is still starved after 12s, reload ONCE preserving the position; a
    // second stall surfaces the retry overlay instead of spinning forever.
    const armStall = () => {
      if (stallTimer) return;
      stallTimer = setTimeout(() => {
        stallTimer = null;
        if (video.paused || video.readyState >= 3) return;
        if (card._nvRecovered) { card.classList.add('nv-error-show'); return; }
        card._nvRecovered = true;
        recoverVideo(card, video);
      }, 12000);
    };
    const show = () => { setLoading(card, true); armStall(); };
    const hide = () => { setLoading(card, false); clearStall(); card._nvRecovered = false; };
    // Skip `loadstart` so off-screen/fresh cards don't flash a spinner before
    // playback even begins; only genuine buffering triggers it.
    ['waiting', 'stalled'].forEach(ev => video.addEventListener(ev, show));
    video.addEventListener('seeking', () => { if (video.readyState < 2) show(); });
    ['playing', 'canplay', 'canplaythrough', 'seeked', 'pause'].forEach(ev => video.addEventListener(ev, hide));
    video.addEventListener('timeupdate', () => {
      if (!video.paused) {
        if (card.classList.contains('nv-buffering')) setLoading(card, false);
        clearStall();
        card._nvRecovered = false;
      }
    });
    video.addEventListener('error', () => {
      clearStall();
      clearTimeout(errTimer);
      errTimer = setTimeout(() => {
        if (video.error) card.classList.add('nv-error-show');
      }, 600);
    });
    // Keep any attached music/SFX locked to the video's own playback state so
    // it behaves like baked-in audio (just like Stories).
    video.addEventListener('play', () => {
      if (!card.classList.contains('nv-visible')) return;
      if (!cardHasAddedSound(video)) return;
      video.muted = true;
      if (state.soundOn) playCardSound(card, true);
    });
    video.addEventListener('playing', () => {
      if (!card.classList.contains('nv-visible')) return;
      if (!cardHasAddedSound(video)) return;
      video.muted = true;
      if (state.soundOn) playCardSound(card, true);
    });
    video.addEventListener('pause', () => {
      if (_activeFeedSoundCard === card) pauseActiveFeedSound();
    });
    video.addEventListener('ended', () => {
      if (_activeFeedSoundCard === card) pauseActiveFeedSound();
    });
    video.addEventListener('seeked', () => {
      if (_activeFeedSoundCard === card && _activeFeedAudio && isFinite(_activeFeedAudio.duration) && _activeFeedAudio.duration > 0) {
        try { _activeFeedAudio.currentTime = (video.currentTime || 0) % _activeFeedAudio.duration; } catch (e) {}
      }
    });
  }

  // Auto-resume stalled/errored visible video the moment the network comes back.
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function' && !window._nvOnlineHooked) {
    window._nvOnlineHooked = true;
    window.addEventListener('online', () => {
      try {
        const feed = el('nvFeed');
        if (!feed) return;
        const active = feed.querySelector('.nv-card.nv-visible') || feed.querySelector('.nv-card');
        if (!active) return;
        const v = active.querySelector('.nv-video');
        if (!v) return;
        if (active.classList.contains('nv-error-show') || active.classList.contains('nv-buffering') || v.readyState < 2) {
          active.classList.remove('nv-error-show');
          active._nvRecovered = false;
          recoverVideo(active, v);
        } else if (v.paused) {
          tryPlay(v);
        }
      } catch (e) {}
    });
  }
  function recoverVideo(card, video) {
    if (!video) return;
    const t = video.currentTime || 0;
    card.classList.remove('nv-error-show');
    setLoading(card, true);
    try { video.load(); } catch (e) {}
    const onMeta = () => {
      video.removeEventListener('loadedmetadata', onMeta);
      if (t > 0) { try { video.currentTime = t; } catch (e) {} }
      tryPlay(video);
    };
    video.addEventListener('loadedmetadata', onMeta);
    // If the reload itself errors, the error handler raises the overlay again.
    try { if (video.readyState >= 1 && t > 0) video.currentTime = t; } catch (e) {}
  }
  function retryVideo(card) {
    const video = card && card.querySelector('.nv-video');
    if (!video) return;
    card.classList.remove('nv-error-show');
    try { video.src = video.src; } catch (e) {}
    recoverVideo(card, video);
  }

  // Double-tap on the left/right third: jump SEEK_STEP seconds back/forward.
  function seekBy(card, delta) {
    const video = card.querySelector('.nv-video');
    if (!video) return;
    const d = video.duration;
    if (!isFinite(d) || d <= 0) return;
    video.currentTime = Math.max(0, Math.min(d - 0.05, (video.currentTime || 0) + delta));
    const prog = card.querySelector('.nv-progress > i');
    if (prog) prog.style.width = Math.min(100, (video.currentTime / d) * 100) + '%';
    showSeekPill(card, delta);
  }

  // Clock for the seek badge: m:ss, or h:mm:ss past an hour.
  function seekClock(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    const mm = h ? String(m).padStart(2, '0') : String(m);
    return (h ? h + ':' : '') + mm + ':' + String(s).padStart(2, '0');
  }

  // Double-tap seek feedback, WhatsApp/YouTube style: chevrons burst on the
  // side you tapped plus a running "1:23 / 3:40" counter, so you can see
  // exactly where you landed instead of a small "10s" label.
  function showSeekPill(card, delta) {
    const video = card.querySelector('.nv-video');
    let pill = card.querySelector('.nv-seek-pill');
    if (!pill) {
      pill = document.createElement('div');
      pill.className = 'nv-seek-pill';
      pill.innerHTML =
        '<div class="nv-seek-chev">' +
          '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15.5 5.5 9 12l6.5 6.5"/></svg>' +
          '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15.5 5.5 9 12l6.5 6.5"/></svg>' +
        '</div>' +
        '<div class="nv-seek-amt"></div>' +
        '<div class="nv-seek-at"></div>';
      card.appendChild(pill);
    }
    const back = delta < 0;
    pill.classList.toggle('nv-seek-pill-l', back);
    pill.querySelector('.nv-seek-amt').textContent = (back ? '\u2212' : '+') + Math.abs(delta) + 's';
    const at = pill.querySelector('.nv-seek-at');
    if (video && isFinite(video.duration) && video.duration > 0) {
      at.textContent = seekClock(video.currentTime) + ' / ' + seekClock(video.duration);
      at.style.display = '';
    } else {
      at.style.display = 'none';
    }
    // Replay the burst on every tap, not just the first.
    pill.classList.remove('show');
    void pill.offsetWidth;
    pill.classList.add('show');
    clearTimeout(pill._t);
    pill._t = setTimeout(() => pill.classList.remove('show'), 760);
  }

  // Drag the bottom bar to scrub (pointer capture on the document so the drag
  // survives leaving the 3px track).
  function startScrub(e) {
    const bar = e.target.closest && e.target.closest('.nv-progress');
    const card = cardAt(e.target);
    if (!bar || !card) return false;
    const video = card.querySelector('.nv-video');
    if (!video || !isFinite(video.duration) || video.duration <= 0) return false;
    clearLongPress();
    card._nvScrubMoved = true;   // suppress the click that follows this drag
    try { e.preventDefault(); } catch (err) {}
    card.classList.add('nv-scrubbing');
    const rect = bar.getBoundingClientRect();
    const prog = bar.querySelector('i');
    const tip = card.querySelector('.nv-scrub-tip');
    const ratioAt = (clientX) => Math.max(0, Math.min(1, (clientX - rect.left) / (rect.width || 1)));
    let ratio = ratioAt(e.clientX);
    // Preview the scrub (bar + time tooltip) while dragging; commit the seek on
    // the way in and once more on release. Seeking only on release is what makes
    // it feel like YouTube — hammering currentTime mid-drag stalls the stream.
    const preview = (r) => {
      if (prog) prog.style.width = (r * 100) + '%';
      if (tip) { tip.textContent = fmtDur(r * video.duration * 1000); tip.style.left = (r * 100) + '%'; }
    };
    const commit = (r) => { try { video.currentTime = r * video.duration; } catch (err) {} };
    preview(ratio);
    commit(ratio);
    const move = ev => { ratio = ratioAt(ev.clientX); preview(ratio); };
    const up = () => {
      card.classList.remove('nv-scrubbing');
      commit(ratio);
      if (prog) prog.style.width = (ratio * 100) + '%';
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      document.removeEventListener('pointercancel', up);
      setTimeout(() => { card._nvScrubMoved = false; }, 0);
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
    document.addEventListener('pointercancel', up);
    return true;
  }

  function cardHasAddedSound(video) {
    if (!video || !video.closest) return false;
    const card = video.closest('.nv-card');
    return !!(card && card.querySelector('.nv-sound-pill[data-sound-url]'));
  }

  function tryPlay(video) {
    if (!video) return;
    const hasAddedSound = cardHasAddedSound(video);
    const card = video.closest ? video.closest('.nv-card') : null;
    video.muted = hasAddedSound ? true : !state.soundOn;
    const p = video.play();
    if (p && p.catch) {
      p.catch(() => {
        // Audible autoplay blocked (no gesture yet): start muted instead of
        // failing, and reflect it — the user's next tap turns sound back on.
        if (!video.muted) {
          video.muted = true;
          if (state.soundOn) { state.soundOn = false; syncSoundButton(); }
          try { video.play().catch(() => {}); } catch (e) {}
        }
      });
    }
    if (hasAddedSound && card && state.soundOn) {
      playCardSound(card, true);
    }
  }

  function syncSoundButton() {
    const on = !!state.soundOn;
    const btn = el('nvSoundBtn');
    if (!btn) return;
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-label', on ? 'Mute' : 'Unmute');
    btn.innerHTML = '<i data-lucide="' + (on ? 'volume-2' : 'volume-x') + '" style="width:20px;height:20px;"></i>';
    if (window.lucide) window.lucide.createIcons();
  }

  // Sound is ON by default. If the browser blocks audible autoplay before the
  // first gesture, tryPlay falls back to muted and flips the button; one tap on
  // it re-enables audio for the whole feed (and it sticks for next time).
  function applySound() {
    const on = !!state.soundOn;
    syncSoundButton();
    document.querySelectorAll('.nv-video').forEach(v => {
      v.muted = cardHasAddedSound(v) ? true : !on;
    });
    const feed = el('nvFeed');
    const visCard = feed && feed.querySelector('.nv-card.nv-visible');
    if (on && visCard) {
      const cur = visCard.querySelector('.nv-video');
      const isPhoto = visCard.classList.contains('nv-card-photo');
      if (cur && cur.paused) tryPlay(cur);
      else if (visCard.querySelector('.nv-sound-pill[data-sound-url]') && (isPhoto || (cur && !cur.paused))) {
        playCardSound(visCard, !isPhoto);
      }
    } else {
      pauseActiveFeedSound();
    }
  }

  function toggleSound() {
    state.soundOn = !state.soundOn;
    try { localStorage.setItem('nexa_videos_sound', state.soundOn ? '1' : '0'); } catch (e) {}
    applySound();
  }

  // Count a view ONCE PER PERSON, not once per session.
  //
  // `views` used to be bumped behind a session-only Set, so the same person
  // watching again after a reload added another view. The truth now lives in
  // videos/{id}/views/{uid} — the same shape as /likes and /shares — and the
  // marker plus the denormalised counter move together in one transaction, so a
  // repeat view finds the marker and writes nothing.
  //
  // The marker is also mirrored into localStorage, so re-opening a video this
  // device has already counted costs zero reads.
  function viewedKey(id) { return 'nexa_vv_' + myUid() + '_' + id; }
  function seenViewLocally(id) {
    try { return localStorage.getItem(viewedKey(id)) === '1'; } catch (e) { return false; }
  }
  function rememberViewLocally(id) {
    try { localStorage.setItem(viewedKey(id), '1'); } catch (e) {}
  }

  function bumpView(id, uid) {
    // state.viewed keeps a fast in-session guard so scrolling past the same card
    // repeatedly does not even reach the transaction.
    if (!id || state.viewed.has(id)) return;
    if (uid && uid === myUid()) return; // your own view is not a view
    if (seenViewLocally(id)) { state.viewed.add(id); return; }
    state.viewed.add(id);
    try {
      const vidRef = window.db.collection('videos').doc(id);
      const markRef = vidRef.collection('views').doc(myUid());
      window.db.runTransaction(tx => tx.get(markRef).then(d => {
        if (d.exists) return; // this person has already been counted
        tx.set(markRef, { at: Date.now() });
        tx.update(vidRef, { views: fv().increment(1) });
      })).then(() => rememberViewLocally(id)).catch(() => {});
    } catch (e) {}
  }

  function ensureLikedState(id, card) {
    if (state.likedMine[id] !== undefined) return;
    state.likedMine[id] = false;
    window.db.collection('videos').doc(id).collection('likes').doc(myUid()).get()
      .then(d => {
        state.likedMine[id] = d.exists;
        const btn = card.querySelector('.nv-rail-like');
        if (btn) btn.classList.toggle('liked', d.exists);
      })
      .catch(() => {});
  }

  function onFeedScroll() {
    const feed = el('nvFeed');
    if (!feed) return;
    if (feed.scrollTop + feed.clientHeight >= feed.scrollHeight - feed.clientHeight * 1.5) {
      loadOlder();
    }
  }

  // ── interactions ─────────────────────────────────────────────────────────
  function cardAt(node) {
    while (node && node !== document.body) {
      if (node.classList && node.classList.contains('nv-card')) return node;
      node = node.parentNode;
    }
    return null;
  }

  function onFeedClick(e) {
    const btn = e.target.closest && e.target.closest('[data-act]');
    if (btn) {
      e.stopPropagation();
      const act = btn.getAttribute('data-act');
      const id = btn.getAttribute('data-id');
      if (act === 'retry') { retryVideo(cardAt(btn)); return; }
      if (act === 'like') toggleLike(id, btn);
      else if (act === 'comment') openComments(id);
      else if (act === 'share') shareVideo(id);
      else if (act === 'download') downloadVideo(id, btn);
      else if (act === 'save') toggleSave(id, btn);
      else if (act === 'edit') openEditVideo(id);
      else if (act === 'delete') deleteVideo(id);
      else if (act === 'more') openMoreMenu(id, btn, btn.closest('.nv-card'));
      else if (act === 'follow') toggleFollow(btn.getAttribute('data-follow'), btn);
      return;
    }
    /* A #tag or @mention in the caption is its own control. Without this
       guard the tap also falls through to the card and toggles playback -
       opening search would silently pause the video. */
    if (e.target.closest && e.target.closest('.nv-tag, .nv-mention')) return;

    /* A Moment's post frame crops to a tidy shape, so tapping the picture is
       how you see the WHOLE photo. This has to run before the reel tap logic
       below, which would otherwise treat it as play/pause and do nothing. */
    const photoCard = e.target.closest && e.target.closest('.nv-card-photo');
    if (photoCard) {
      const slideImg = e.target.closest('.nv-slide') &&
                       e.target.closest('.nv-slide').querySelector('img');
      const src = slideImg ? slideImg.getAttribute('src') : null;
      if (src && typeof window.openMediaViewer === 'function') {
        window.openMediaViewer(src, 'image');
      }
      return;
    }
    // Tap the video surface. Single tap = pause/play. Double tap: LEFT third
    // seeks back 10s, RIGHT third seeks forward 10s, CENTRE likes (the habit).
    const card = cardAt(e.target);
    if (!card) return;
    if (card._nvScrubMoved) return;   // a scrub drag, not a play/pause tap
    const id = card.getAttribute('data-id');
    const now = Date.now();
    const zone = tapZone(card, e.clientX);
    if (state.lastTapId === id && now - state.lastTapAt < DOUBLE_TAP_MS) {
      const prevZone = state.lastTapZone;
      state.lastTapAt = 0; state.lastTapId = null;
      const z = prevZone === 'c' ? zone : prevZone;
      if (z === 'l') seekBy(card, -SEEK_STEP);
      else if (z === 'r') seekBy(card, SEEK_STEP);
      else likeBurst(id, card);
      return;
    }
    state.lastTapAt = now; state.lastTapId = id; state.lastTapZone = zone;
    setTimeout(() => {
      if (state.lastTapAt !== now) return; // a second tap happened → it was a double
      togglePlay(card);
    }, DOUBLE_TAP_MS);
  }

  function tapZone(card, clientX) {
    try {
      const r = card.getBoundingClientRect();
      if (!r.width) return 'c';
      const x = (clientX - r.left) / r.width;
      if (x < 0.35) return 'l';
      if (x > 0.65) return 'r';
    } catch (e) {}
    return 'c';
  }

  function togglePlay(card) {
    const video = card.querySelector('.nv-video');
    if (!video) return;
    attachVideoTime(card, video);
    if (video.paused) { tryPlay(video); card.classList.add('nv-playing'); }
    else { try { video.pause(); } catch (e) {} card.classList.add('nv-paused'); }
    card.classList.toggle('nv-paused', video.paused);
    clearTimeout(card._hintT);
    card._hintT = setTimeout(() => card.classList.remove('nv-paused'), 700);
  }

  function likeBurst(id, card) {
    if (!state.likedMine[id]) {
      // double-tap always likes (never unlikes)
      doLike(id, true);
    }
    const heart = card.querySelector('.nv-heart');
    if (heart) {
      heart.classList.remove('nv-heart-pop');
      void heart.offsetWidth;
      heart.classList.add('nv-heart-pop');
      setTimeout(() => heart.classList.remove('nv-heart-pop'), 900);
    }
    const btn = card.querySelector('.nv-rail-like');
    if (btn) btn.classList.add('liked');
  }

  function toggleLike(id, btn) {
    const liked = !state.likedMine[id];
    doLike(id, liked);
    if (btn) btn.classList.toggle('liked', liked);
  }

  // The per-user marker and the denormalised count move TOGETHER in one
  // transaction, so a double-tap can't double-count and a failed write can't
  // leave the badge ahead of the server. Optimistic paint first for feel; the
  // next feed snapshot then reconciles the number to the truth.
  function doLike(id, liked) {
    state.likedMine[id] = liked;
    const vidRef = window.db.collection('videos').doc(id);
    const likeRef = vidRef.collection('likes').doc(myUid());
    const countEl = el('nvLikeCount-' + id);
    const prev = countEl ? parseCount(countEl.textContent) : 0;
    if (countEl) countEl.textContent = fmtCount(Math.max(0, prev + (liked ? 1 : -1)));
    const paintBtn = (on) => {
      const b = document.querySelector('.nv-rail-like[data-id="' + id + '"]');
      if (b) b.classList.toggle('liked', on);
    };
    paintBtn(liked);
    window.db.runTransaction(tx => tx.get(likeRef).then(d => {
      const has = d.exists;
      if (liked && !has) { tx.set(likeRef, { at: Date.now() }); tx.update(vidRef, { likes: fv().increment(1) }); }
      else if (!liked && has) { tx.delete(likeRef); tx.update(vidRef, { likes: fv().increment(-1) }); }
    })).then(() => {
      // Tell the author (never yourself, never on an unlike).
      if (liked) {
        notifyVideoAuthor(id, state.kind === 'photo' ? 'liked your Moment' : 'liked your video',
          { isVideoLike: true });
      }
      // Mirror the like onto users/{me}/liked_videos so a profile's "Liked"
      // grid renders from a small per-user subcollection (no collection-group
      // query). Cosmetic cache — a miss just means the grid is stale.
      try {
        const mirror = window.db.collection('users').doc(myUid()).collection('liked_videos').doc(id);
        if (liked) {
          const v = findVideo(id) || {};
          mirror.set({
            videoId: id, uid: v.uid || '', caption: v.caption || '',
            thumbUrl: v.thumbUrl || '', videoUrl: v.videoUrl || '',
            at: Date.now(),
            // Denormalised so the profile "Liked" grid tiles can show the
            // view + like counts without a read per tile.
            views: Number(v.views) || 0, likes: Number(v.likes) || 0
          }).catch(() => {});
        } else {
          mirror.delete().catch(() => {});
        }
      } catch (e) {}
    }).catch(err => {
      console.warn('like failed', err && err.message);
      state.likedMine[id] = !liked;
      if (countEl) countEl.textContent = fmtCount(prev);
      paintBtn(!liked);
      toast('Could not update like', 'error');
    });
  }

  // "1.2K" → 1200 (so an optimistic +1/-1 stays sane)
  function parseCount(s) {
    s = String(s).trim();
    if (/K$/i.test(s)) return Math.round(parseFloat(s) * 1e3);
    if (/M$/i.test(s)) return Math.round(parseFloat(s) * 1e6);
    return parseInt(s, 10) || 0;
  }

  // Follow / unfollow straight from the feed. Delegates the write to
  // nexaToggleFollow (so the counts + notification stay in one place) and paints
  // the button optimistically so the tap feels instant.
  function toggleFollow(uid, btn) {
    if (!uid) return;
    if (uid === myUid()) return;
    if (state.followBusy[uid]) return;
    state.followBusy[uid] = true;
    const following = relationshipWith(uid).following === 'accepted';
    const paint = (f) => {
      if (!btn) return;
      btn.classList.toggle('following', f);
      btn.textContent = f ? 'Following' : 'Follow';
    };
    paint(!following);
    const done = () => {
      // The write succeeded, so the state is now the opposite of before. Record
      // it as an override (the listener will confirm shortly) and repaint.
      state.followBusy[uid] = false;
      state.followOverride[uid] = !following;
      paint(!following);
      syncFollowButtons();
    };
    const fail = () => { state.followBusy[uid] = false; paint(following); };
    if (typeof window.nexaToggleFollow === 'function') {
      Promise.resolve(window.nexaToggleFollow(uid)).then(done, fail);
    } else {
      fail();
    }
  }

  function toggleSave(id, btn) {
    btn.classList.toggle('saved');
    const saved = btn.classList.contains('saved');
    if (!myUid()) { toast('Sign in to save ' + (state.kind === 'photo' ? 'Moments' : 'videos'), 'error'); return; }
    // Seed the button from the mirror on first sight so a re-opened video shows
    // the right state (the count below is only the aggregate).
    state.savedMine[id] = saved;
    window.db.collection('videos').doc(id).update({ saves: fv().increment(saved ? 1 : -1) })
      .catch(() => {});
    // Mirror the save onto users/{me}/saved_videos so the profile "Saved" grid
    // renders from a small per-user subcollection (same pattern as liked_videos
    // — no collection-group query). Cosmetic cache; a miss only means the grid
    // is stale. Done best-effort so a rule/permission hiccup never blocks the
    // save itself.
    try {
      const mirror = window.db.collection('users').doc(myUid()).collection('saved_videos').doc(id);
      if (saved) {
        const v = findVideo(id) || {};
        mirror.set({
          videoId: id, uid: v.uid || '', caption: v.caption || '',
          thumbUrl: v.thumbUrl || '', videoUrl: v.videoUrl || '',
          at: Date.now(),
          // Denormalised so the profile grid tiles show counts read-free.
          views: Number(v.views) || 0, likes: Number(v.likes) || 0
        }).catch(() => {});
      } else {
        mirror.delete().catch(() => {});
      }
    } catch (e) {}
    toast(saved ? 'Saved' : 'Removed from saved', 'success');
  }

  // Resolve the saved state for a card from the per-user mirror, then paint the
  // bookmark filled/empty. Mirrors ensureLikedState so the state survives a
  // reload without trusting the aggregate count.
  function ensureSavedState(id, card) {
    if (state.savedMine[id] !== undefined) {
      const b = card && card.querySelector('.nv-rail-save');
      if (b) b.classList.toggle('saved', !!state.savedMine[id]);
      return;
    }
    state.savedMine[id] = false;
    if (!myUid()) return;
    try {
      window.db.collection('users').doc(myUid()).collection('saved_videos').doc(id).get()
        .then(d => {
          state.savedMine[id] = d.exists;
          const b = card && card.querySelector('.nv-rail-save');
          if (b) b.classList.toggle('saved', d.exists);
        })
        .catch(() => {});
    } catch (e) {}
  }

  // Route video/Moment share links straight to watch.html (HTTP 200, verified
  // Android App Link, auto-routes Moments via ?t=photo) while the backend's
  // /s/video/:id endpoint is returning HTTP 500.
  const SHARE_WATCH_ORIGIN = 'https://nexa-qydr.onrender.com';
  function shareUrlFor(id) {
    return SHARE_WATCH_ORIGIN + '/watch.html?v=' + encodeURIComponent(id) +
      (state.kind === 'photo' ? '&t=photo' : '');
  }

  // The badge label is ROUNDED ("1.2k"), so re-parsing it to do +1 is lossy —
  // that is why repeated shares used to appear to do nothing. Keep the exact
  // number per video: seeded from the server value, then advanced by one.
  function exactShares(v) {
    if (!v) return 0;
    if (state.sharesExact[v.id] === undefined) state.sharesExact[v.id] = Number(v.shares) || 0;
    return state.sharesExact[v.id];
  }
  function paintShares(id) {
    const c = el('nvShareCount-' + id);
    if (c) c.textContent = fmtCount(state.sharesExact[id] || 0);
  }

  // One place that advances the count, repaints and tells the author.
  function bumpShare(id) {
    state.sharesExact[id] = exactShares(findVideo(id)) + 1;
    paintShares(id);
    window.db.collection('videos').doc(id).update({ shares: fv().increment(1) }).catch(() => {});
    notifyVideoAuthor(id, state.kind === 'photo' ? 'shared your Moment' : 'shared your video', { isVideoShare: true });
  }

  // A share counts ONCE per user per video (exactly like a like), so tapping
  // Share again must never inflate the number. The per-user marker
  // videos/{id}/shares/{uid} is claimed inside a transaction; the aggregate
  // count + the author notification only happen on the FIRST claim.
  function claimShare(id) {
    if (!myUid()) return Promise.resolve(false);
    const vidRef = window.db.collection('videos').doc(id);
    const markRef = vidRef.collection('shares').doc(myUid());
    return window.db.runTransaction(tx => tx.get(markRef).then(d => {
      if (d.exists) return false;
      tx.set(markRef, { at: Date.now() });
      return true;
    })).then(did => {
      state.sharedMine[id] = true;
      paintShareState(id, true);
      if (did) bumpShare(id);
      return did;
    }).catch(() => false);
  }

  function paintShareState(id, on) {
    const b = document.querySelector('.nv-rail-share[data-id="' + id + '"]');
    if (b) b.classList.toggle('shared', !!on);
  }

  // Resolve whether THIS user has already shared the video (from the per-user
  // marker) and paint the rail's shared state. Mirrors ensureLikedState.
  function ensureSharedState(id, card) {
    if (state.sharedMine[id] !== undefined) {
      paintShareState(id, !!state.sharedMine[id]);
      return;
    }
    if (!myUid()) return;
    try {
      window.db.collection('videos').doc(id).collection('shares').doc(myUid()).get()
        .then(d => { state.sharedMine[id] = d.exists; paintShareState(id, d.exists); })
        .catch(() => {});
    } catch (e) {}
  }

  // Notify the video's author about an interaction — never yourself, and never
  // when the author is unknown. Best-effort (a push failure must not break the
  // interaction that triggered it).
  /* Moments and videos share the `videos` collection, discriminated by `kind`.
     Every notification about a post is stamped with the kind so the history row
     can route back to the feed that actually contains it. */
  function postKindOf(id) {
    const v = findVideo(id);
    return (v && v.kind === 'photo') ? 'photo' : 'video';
  }

  function notifyVideoAuthor(id, what, flags) {
    try {
      const v = findVideo(id);
      const target = v && v.uid;
      if (!target || target === myUid()) return;
      // nexaNotifyEvent pushes AND files the activity-feed row. Going through it
      // is what makes a like/comment/reply show up in Notification History and
      // deep-link back to this video when tapped.
      if (typeof window.nexaNotifyEvent === 'function') {
        window.nexaNotifyEvent(
          myName(), what, { type: 'post', id: String(id), kind: postKindOf(id) },
          Object.assign({ isVideo: true, chatUid: myUid(), videoId: id, postKind: postKindOf(id) }, flags || {}),
          target
        );
        return;
      }
      if (window.sendPushNotification) {
        window.sendPushNotification(myName(), what, target, Object.assign({ isVideo: true, chatUid: myUid(), videoId: id, postKind: postKindOf(id) }, flags || {}));
      }
    } catch (e) { /* non-fatal */ }
  }

  /* ── search: videos by caption/tag, and people by handle ──

     Firestore cannot search text, so the caption is tokenised at post time
     (see searchTokensFor) and matched with array-contains. That keeps the
     query a single-field equality - no composite index, and it works on the
     Spark plan.

     A video posted BEFORE tokens existed has no searchTokens field, so it can
     never match here. That is why the People tab and the tag path both work
     off data already in memory - old videos stay findable without a backfill,
     they just are not indexed for free-text. */

  const NV_SEARCH_MAX = 40;

  function openSearch(prefill) {
    let box = el('nvSearch');
    if (!box) {
      box = document.createElement('div');
      box.id = 'nvSearch';
      box.className = 'nv-search-overlay';
      box.setAttribute('onclick', 'nexaVideosSearchBackdrop(event)');
      box.innerHTML =
        '<div class="nv-search" onclick="event.stopPropagation()">' +
          '<div class="nv-search-head">' +
            '<button class="nv-search-back" onclick="nexaVideosCloseSearch()" aria-label="Close search">' +
              '<i data-lucide="arrow-left" style="width:19px;height:19px;"></i></button>' +
            '<div class="nv-search-field">' +
              '<i data-lucide="search" style="width:16px;height:16px;"></i>' +
              '<input id="nvSearchInput" type="search" autocomplete="off" ' +
                'placeholder="Search ' + (state.kind === 'photo' ? 'Moments' : 'videos') +
                ', #tags or @people" ' +
                'oninput="nexaVideosSearchInput(this.value)">' +
              '<button class="nv-search-clear" id="nvSearchClear" onclick="nexaVideosSearchClear()" ' +
                'aria-label="Clear" style="display:none;">' +
                '<i data-lucide="x" style="width:15px;height:15px;"></i></button>' +
            '</div>' +
          '</div>' +
          '<div class="nv-search-tabs">' +
            '<button class="nv-search-tab active" id="nvSearchTabVideos" ' +
              'onclick="nexaVideosSearchTab(this.dataset.k)" data-k="videos">' +
              (state.kind === 'photo' ? 'Moments' : 'Videos') + '</button>' +
            '<button class="nv-search-tab" id="nvSearchTabPeople" ' +
              'onclick="nexaVideosSearchTab(this.dataset.k)" data-k="people">People</button>' +
          '</div>' +
          '<div class="nv-search-body" id="nvSearchBody"></div>' +
        '</div>';
      document.body.appendChild(box);
      const inp0 = el('nvSearchInput');
      if (inp0) inp0.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') { e.preventDefault(); closeSearch(); }
      });
      if (window.lucide) window.lucide.createIcons();
    }
    state.searchOpen = true;
    state.searchTab = 'videos';
    state.searchQuery = '';
    state.searchSeq = (state.searchSeq || 0) + 1;
    const inp = el('nvSearchInput');
    if (inp) inp.value = '';
    const clearBtn = el('nvSearchClear');
    if (clearBtn) clearBtn.style.display = 'none';
    box.classList.add('active');
    if (prefill) {
      const isHandle = String(prefill).charAt(0) === '@';
      const bare = String(prefill).replace(/^[#@]/, '');
      if (inp) inp.value = isHandle ? bare : '#' + bare;
      state.searchQuery = inp ? inp.value : '';
      state.searchTab = isHandle ? 'people' : 'videos';
      if (clearBtn) clearBtn.style.display = 'flex';
    }
    syncSearchTabs();
    runSearch();
  }

  function closeSearch() {
    const box = el('nvSearch');
    if (box) box.classList.remove('active');
    state.searchOpen = false;
    /* Bump the sequence so a query still in flight cannot paint into a
       closed (or re-opened) overlay. */
    state.searchSeq = (state.searchSeq || 0) + 1;
  }

  function searchBackdrop(e) {
    if (e && e.target && e.target.id === 'nvSearch') closeSearch();
  }

  function syncSearchTabs() {
    const v = el('nvSearchTabVideos'), p = el('nvSearchTabPeople');
    if (v) v.classList.toggle('active', state.searchTab === 'videos');
    if (p) p.classList.toggle('active', state.searchTab === 'people');
  }

  function searchTab(k) {
    state.searchTab = k === 'people' ? 'people' : 'videos';
    syncSearchTabs();
    runSearch();
  }

  function searchClear() {
    const inp = el('nvSearchInput');
    if (inp) { inp.value = ''; try { inp.focus(); } catch (e) {} }
    const clearBtn = el('nvSearchClear');
    if (clearBtn) clearBtn.style.display = 'none';
    state.searchQuery = '';
    state.searchSeq = (state.searchSeq || 0) + 1;
    renderSearchEmpty();
  }

  function searchInput(v) {
    state.searchQuery = String(v || '');
    const clearBtn = el('nvSearchClear');
    if (clearBtn) clearBtn.style.display = state.searchQuery ? 'flex' : 'none';
    runSearch();
  }

  function renderSearchEmpty() {
    const body = el('nvSearchBody');
    if (!body) return;
    body.innerHTML =
      '<div class="nv-search-hint">' +
        '<div class="nv-search-hint-ic"><i data-lucide="search" style="width:26px;height:26px;"></i></div>' +
        '<div class="nv-search-hint-t">Find videos and people</div>' +
        '<div class="nv-search-hint-s">Try a word from a caption, a #tag, or an @username.</div>' +
      '</div>';
    if (window.lucide) window.lucide.createIcons();
  }

  /* Strip the sigil so '#Lagos' and 'Lagos' behave the same. */
  function searchTerm() {
    return String(state.searchQuery || '').trim().replace(/^[#@]+/, '').toLowerCase();
  }

  function runSearch() {
    const term = searchTerm();
    const body = el('nvSearchBody');
    if (!body) return;
    if (!term) { renderSearchEmpty(); return; }
    if (state.searchTab === 'people') { searchPeople(term); return; }
    searchVideos(term);
  }

  function searchPeople(term) {
    const body = el('nvSearchBody');
    if (!body) return;
    const users = (window.allUsersData || []).filter(u => {
      if (!u || !u.uid) return false;
      if (window.blockedUsers && window.blockedUsers[u.uid]) return false;
      const h = String(u.username || '').toLowerCase();
      const n = String(u.displayName || u.name || '').toLowerCase();
      return h.indexOf(term) !== -1 || n.indexOf(term) !== -1;
    }).slice(0, NV_SEARCH_MAX);

    if (!users.length) {
      body.innerHTML = searchNoResults('No one matches @' + term);
      return;
    }
    body.innerHTML = '<div class="nv-search-list">' + users.map(u => {
      const photo = safeUrl(u.photo || u.photoURL || 'https://i.imgur.com/HeIi0wU.png');
      const name = esc(u.displayName || u.name || 'User');
      const handle = u.username ? '@' + esc(u.username) : '';
      return '<button class="nv-search-person" data-uid="' + esc(u.uid) + '" ' +
        'onclick="nexaVideosOpenHandleUid(this.dataset.uid)">' +
        '<img src="' + photo + '" alt="" loading="lazy" ' +
          'onerror="this.src=\'https://i.imgur.com/HeIi0wU.png\'">' +
        '<span class="nv-search-person-txt"><span class="nv-search-person-name">' + name + '</span>' +
        (handle ? '<span class="nv-search-person-handle">' + handle + '</span>' : '') +
        '</span></button>';
    }).join('') + '</div>';
  }

  function searchNoResults(msg) {
    return '<div class="nv-search-hint"><div class="nv-search-hint-t">' + esc(msg) + '</div>' +
      '<div class="nv-search-hint-s">Check the spelling, or try another word.</div></div>';
  }

  function searchVideos(term) {
    const body = el('nvSearchBody');
    if (!body) return;
    body.innerHTML = '<div class="nv-search-loading">Searching...</div>';
    const seq = (state.searchSeq = (state.searchSeq || 0) + 1);
    const isTag = state.searchQuery.trim().charAt(0) === '#';

    /* A tag is an exact array-contains on `tags`; a free word is a prefix
       match on `searchTokens`. Both are single-field queries, so neither
       needs a composite index. */
    let q = window.db.collection('videos');
    if (isTag) q = q.where('tags', 'array-contains', normalizeTag(term));
    else q = q.where('searchTokens', 'array-contains', term.slice(0, 12));

    q.limit(NV_SEARCH_MAX).get().then(snap => {
      if (seq !== state.searchSeq) return;
      const found = [];
      snap.forEach(doc => found.push(Object.assign({ id: doc.id }, doc.data())));
      found.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      if (!found.length) {
        body.innerHTML = searchNoResults('No videos match ' + state.searchQuery.trim());
        return;
      }
      body.innerHTML = searchResultsHtml(found);
    }).catch(err => {
      if (seq !== state.searchSeq) return;
      console.warn('video search failed', err);
      /* A rules/index failure must never masquerade as "no results". */
      body.innerHTML = searchNoResults('Search is unavailable right now');
    });
  }

  function searchResultsHtml(videos) {
    return '<div class="nv-search-grid">' + videos.map(v => {
      const thumb = safeUrl(v.thumbUrl || v.videoUrl || '');
      const cap = v.caption ? esc(String(v.caption).slice(0, 70)) : '';
      return '<button class="nv-search-hit" data-id="' + esc(v.id) + '" ' +
        'onclick="nexaVideosOpenSearchHit(this.dataset.id)">' +
        '<span class="nv-search-hit-thumb"><img src="' + thumb + '" alt="" loading="lazy"></span>' +
        '<span class="nv-search-hit-meta">' +
          '<span class="nv-search-hit-name">' + esc(v.authorName || 'Nexa') + '</span>' +
          (cap ? '<span class="nv-search-hit-cap">' + cap + '</span>' : '') +
        '</span></button>';
    }).join('') + '</div>';
  }

  /* A hit may sit outside the loaded feed page. focusPendingVideo() already
     knows how to fetch and scroll to an id, so reuse it rather than adding a
     second player path. */
  function openSearchHit(id) {
    if (!id) return;
    closeSearch();
    state.focusVideoId = id;
    focusPendingVideo();
  }

  /* #tag tapped in a caption -> search pre-filtered to that tag. */
  function searchTag(tag) {
    openSearch('#' + String(tag || ''));
  }

  /* @handle tapped in a caption -> that person's profile. */
  function openHandle(handle) {
    const h = String(handle || '').toLowerCase();
    if (!h) return;
    const u = (window.allUsersData || []).find(x => x && String(x.username || '').toLowerCase() === h);
    if (!u) { toast('@' + h + ' not found', 'error'); return; }
    openHandleUid(u.uid);
  }

  function openHandleUid(uid) {
    const u = (window.allUsersData || []).find(x => x && x.uid === uid);
    if (!u) { toast('That person is no longer available', 'error'); return; }
    closeSearch();
    if (typeof window.nexaProfileShow === 'function') window.nexaProfileShow(u);
  }

  /* Tell the people a caption @tags that they were tagged.

     Deliberately NOT a general "new video" push (see post()): only a direct
     address earns an interruption. One push per person, deduped by uid. */
  function notifyMentionedInVideo(id, caption) {
    try {
      if (!id) return;
      const people = resolvedMentions(caption);
      people.forEach(p => {
        if (!p.uid || p.uid === myUid()) return;
        const what = 'tagged you in a video';
        if (typeof window.nexaNotifyEvent === 'function') {
          window.nexaNotifyEvent(myName(), what, { type: 'post', id: String(id), kind: postKindOf(id) },
            { isVideo: true, isMention: true, chatUid: myUid(), videoId: id }, p.uid);
        } else if (window.sendPushNotification) {
          window.sendPushNotification(myName(), what, p.uid,
            { isVideo: true, isMention: true, chatUid: myUid(), videoId: id });
        }
      });
    } catch (e) { /* non-fatal */ }
  }

  function shareVideo(id) {
    // A double tap on the share button must not open two OS sheets or count
    // twice: ignore any tap while a share for this video is still in flight.
    if (state.sharing[id]) return;
    const v = state.videos.find(x => x.id === id) || state.myVideos.find(x => x.id === id);
    const url = shareUrlFor(id);
    /* The fallback used to be "Watch this video on Nexa" for BOTH feeds, so a
       shared photo arrived captioned as a video. A post's caption is the share
       text (no misleading verb); a video keeps the "watch" framing. */
    const text = (v && v.caption)
      ? v.caption
      : (state.kind === 'photo' ? 'A Moment on Nexa' : 'Watch this video on Nexa');

    // Count ONLY when a share really completed — cancelling the OS sheet or a
    // failed clipboard write must not inflate the number. claimShare is
    // idempotent per user, so sharing the same video again never re-counts.
    const countShare = () => claimShare(id);
    const clearInFlight = () => { state.sharing[id] = false; };

    if (navigator.share) {
      state.sharing[id] = true;
      navigator.share({ title: state.kind === 'photo' ? 'A Moment on Nexa' : 'Nexa',
        text: text, url: url })
        .then(() => { countShare(); toast('Shared', 'success'); })
        .catch(err => {
          // A deliberate dismiss is not a failure; anything else means the
          // share did NOT happen, so fall back to copying instead of dying
          // silently (the "I tap share and nothing happens" report).
          if (err && (err.name === 'AbortError' || err.name === 'NotAllowedError')) return;
          copyShareFallback(id, text + ' ' + url);
        })
        .then(clearInFlight, clearInFlight);
    } else {
      copyShareFallback(id, text + ' ' + url);
    }
  }

  function copyShareFallback(id, payload) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(payload)
        .then(() => { toast('Link copied', 'success'); claimShare(id); })
        .catch(() => toast('Could not copy the link', 'error'));
      return;
    }
    // Last resort: a hidden textarea + execCommand so desktop browsers without
    // the async clipboard API still get a usable copy instead of nothing.
    try {
      const ta = document.createElement('textarea');
      ta.value = payload;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus(); ta.select();
      const ok = document.execCommand && document.execCommand('copy');
      ta.remove();
      if (ok) { toast('Link copied', 'success'); claimShare(id); return; }
    } catch (e) {}
    toast('Sharing is not supported on this device', 'error');
  }

  // Remove a subcollection in <=400-doc batches. Best-effort: the video doc
  // delete is what matters, and orphaned sub-docs are unreachable once the
  // parent is gone.
  async function purgeSub(ref, name) {
    try {
      const snap = await ref.collection(name).limit(400).get();
      if (snap.empty) return;
      const batch = window.db.batch();
      snap.forEach(d => batch.delete(d.ref));
      await batch.commit();
    } catch (e) { console.warn('purge ' + name + ' failed', e && e.message); }
  }

  /* The rail's three-dot button. `data-act="more"` previously had NO branch in
     the click delegate, so it swallowed the tap and did nothing at all. Its only
     actions are owner-only (edit/delete), so list them for the author and say
     why for everyone else instead of being an inert dot. */
  function ownerOf(v) {
    return !!(v && myUid() && String(v.uid) === String(myUid()));
  }

  function closeMoreMenu() {
    const m = el('nvMoreMenu');
    if (m) m.remove();
    if (document.__nvMoreOff) {
      document.removeEventListener('click', document.__nvMoreOff, true);
      document.__nvMoreOff = null;
    }
  }

  function openMoreMenu(id, anchor, card) {
    closeMoreMenu();
    const v = findVideo(id) || rememberVideoForCard(card);
    if (!v) { toast('This post is no longer available', 'error'); return; }
    const mine = ownerOf(v);
    const isPhoto = state.kind === 'photo';
    const row = function (act, icon, label, cls) {
      return '<button class="nv-more-item' + (cls ? ' ' + cls : '') +
        '" data-more="' + act + '">' +
        '<i data-lucide="' + icon + '" style="width:17px;height:17px;"></i>' +
        '<span>' + label + '</span></button>';
    };
    const menu = document.createElement('div');
    menu.id = 'nvMoreMenu';
    menu.className = 'nv-more-menu';
    menu.innerHTML =
      row('copy', 'link', 'Copy link') +
      row('save', 'bookmark', 'Save') +
      row('download', 'download', 'Download') +
      '<div class="nv-more-sep"></div>' +
      (mine
        ? row('edit', 'pencil', 'Edit caption') +
          row('delete', 'trash-2', 'Delete ' + (isPhoto ? 'Moment' : 'video'),
              'nv-more-danger')
        : '<div class="nv-more-note">Only the author can edit or delete this ' +
          (isPhoto ? 'Moment' : 'video') + '.</div>');
    document.body.appendChild(menu);

    const r = anchor && anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : null;
    const mw = menu.offsetWidth || 190;
    const mh = menu.offsetHeight || 200;
    let left = r ? r.right - mw : 16;
    let top = r ? r.bottom + 6 : 80;
    left = Math.max(8, Math.min(left, window.innerWidth - mw - 8));
    if (r && top + mh > window.innerHeight - 8) top = Math.max(8, r.top - mh - 6);
    menu.style.left = left + 'px';
    menu.style.top = top + 'px';

    menu.addEventListener('click', function (e) {
      const item = e.target.closest('[data-more]');
      if (!item) return;
      e.stopPropagation();
      const act = item.getAttribute('data-more');
      closeMoreMenu();
      if (act === 'copy') {
        const url = shareUrlFor(id);
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(url).then(
            function () { toast('Link copied', 'success'); },
            function () { toast(url, 'success'); });
        } else { toast(url, 'success'); }
      } else if (act === 'save') { toggleSave(id, anchor); }
      else if (act === 'download') { downloadVideo(id, anchor); }
      else if (act === 'edit') { openEditVideo(id); }
      else if (act === 'delete') { deleteVideo(id); }
    });
    if (window.lucide) window.lucide.createIcons();

    /* Dismiss on the next outside tap. Bound a frame later so the very tap that
       opened the menu does not immediately close it again. */
    requestAnimationFrame(function () {
      const off = function (ev) { if (!menu.contains(ev.target)) closeMoreMenu(); };
      document.addEventListener('click', off, true);
      document.__nvMoreOff = off;
    });
  }

  /* A card knows its own post, so the menu still resolves one that is outside
     the loaded feed page (profile grid, deep link, older Moment). */
  function rememberVideoForCard(card) {
    if (!card || !card.getAttribute) return null;
    const id = card.getAttribute('data-id');
    if (!id) return null;
    const known = findVideo(id);
    if (known) return known;
    try {
      const doc = card.getAttribute('data-doc');
      if (doc) return rememberVideo(Object.assign({ id: id }, JSON.parse(doc)));
    } catch (e) {}
    return null;
  }

  async function deleteVideo(id) {
    const what = noun();
    const ok = window.nexaConfirm
      ? await window.nexaConfirm('Delete this ' + what + '? This cannot be undone.',
          { title: 'Delete ' + what + '?', okLabel: 'Delete', danger: true })
      : window.confirm('Delete this ' + what + '?');
    if (!ok) return;
    try {
      const ref = window.db.collection('videos').doc(id);
      await purgeSub(ref, 'comments');
      await purgeSub(ref, 'likes');
      await purgeSub(ref, 'shares');
      await purgeSub(ref, 'views');
      await ref.delete();
      state.videos = state.videos.filter(v => v.id !== id);
      state.myVideos = state.myVideos.filter(v => v.id !== id);
      const card = document.querySelector('.nv-card[data-id="' + id + '"]');
      if (card) card.remove();
      if (!state.videos.length) {
        renderEmpty(state.kind === 'photo'
          ? 'No Moments yet. Be the first to post one!'
          : 'No videos yet. Be the first to post one!');
      }
      toast(state.kind === 'photo' ? 'Moment deleted' : 'Video deleted', 'success');
      if (el('nvMyVideosList')) renderMyVideos();
    } catch (err) {
      toast('Could not delete ' + noun(), 'error');
      console.warn(err);
    }
  }

  // ── long-press: playback speed ───────────────────────────────────────────
  let _lpTimer = null;
  const SPEEDS = [0.5, 1, 1.5, 2];
  function onFeedPointerDown(e) {
    if (e.target.closest && e.target.closest('.nv-progress')) { startScrub(e); return; }
    const card = cardAt(e.target);
    if (!card || (e.target.closest && e.target.closest('[data-act]'))) return;
    clearLongPress();
    _lpTimer = setTimeout(() => {
      _lpTimer = null;
      const video = card.querySelector('.nv-video');
      if (!video) return;
      const cur = video.playbackRate || 1;
      const idx = SPEEDS.indexOf(cur);
      const next = SPEEDS[(idx + 1) % SPEEDS.length];
      video.playbackRate = next;
      showSpeedPill(card, next);
    }, 550);
  }
  function onFeedPointerUp() { clearLongPress(); }
  function clearLongPress() { if (_lpTimer) { clearTimeout(_lpTimer); _lpTimer = null; } }
  function showSpeedPill(card, rate) {
    let pill = card.querySelector('.nv-speed-pill');
    if (!pill) {
      pill = document.createElement('div');
      pill.className = 'nv-speed-pill';
      card.appendChild(pill);
    }
    pill.textContent = rate + 'x';
    pill.classList.add('show');
    clearTimeout(pill._t);
    pill._t = setTimeout(() => pill.classList.remove('show'), 900);
  }

  // ── comments sheet ───────────────────────────────────────────────────────
  function openComments(id) {
    const v = state.videos.find(x => x.id === id);
    state.commentsVideoId = id;
    let sheet = el('nvCommentsSheet');
    if (!sheet) {
      sheet = document.createElement('div');
      sheet.id = 'nvCommentsSheet';
      sheet.className = 'nv-sheet-overlay';
      sheet.setAttribute('onclick', 'nexaVideosBackdropClick(event)');
      sheet.innerHTML =
        '<div class="nv-sheet" onclick="event.stopPropagation()">' +
          '<div class="nv-sheet-grab"></div>' +
          '<div class="nv-sheet-head"><span id="nvCommentsTitle">Comments</span>' +
            '<button class="nv-sheet-close" onclick="nexaVideosCloseComments()">' +
              '<i data-lucide="x" style="width:16px;height:16px;"></i></button></div>' +
          '<div class="nv-comments" id="nvCommentsList"></div>' +
          '<div class="nv-comment-reply-chip" id="nvCommentReplyChip" style="display:none;">' +
            '<span id="nvCommentReplyText"></span>' +
            '<button onclick="nexaVideosCancelCommentReply()" aria-label="Cancel reply">' +
              '<i data-lucide="x" style="width:14px;height:14px;"></i></button>' +
          '</div>' +
          /* Sits ABOVE the input, inside the sheet's flex flow, so the
             keyboard cannot cover it and nothing is clipped. */
          '<div class="nv-mention-picker" id="nvMentionPicker" style="display:none;"></div>' +
          '<div class="nv-comment-mentions" id="nvCommentMentions" style="display:none;"></div>' +
          '<div class="nv-comment-input">' +
            '<img class="nv-comment-me" src="' + esc(safeUrl(myPhoto())) + '" alt="">' +
            '<input id="nvCommentInput" type="text" maxlength="500" ' +
              'placeholder="Add a comment…  use @name to tag" autocomplete="off" ' +
              'oninput="nexaVideosCommentInput(this.value)">' +
            '<button id="nvCommentSend" onclick="nexaVideosSendComment()">' +
              '<i data-lucide="send" style="width:17px;height:17px;"></i></button>' +
          '</div>' +
        '</div>';
      document.body.appendChild(sheet);
      const inp = el('nvCommentInput');
      if (inp) inp.addEventListener('keydown', e => {
        /* While the picker is open the arrow keys and Enter belong to it -
           otherwise Enter would post a half-typed @name instead of picking
           the person the user is looking at. */
        if (mentionPickerOpen()) {
          if (e.key === 'ArrowDown') { e.preventDefault(); moveMentionPick(1); return; }
          if (e.key === 'ArrowUp') { e.preventDefault(); moveMentionPick(-1); return; }
          if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pickMentionAt(mentionPickIndex); return; }
          if (e.key === 'Escape') { e.preventDefault(); hideMentionPicker(); return; }
        }
        if (e.key === 'Enter') nexaVideosSendComment();
      });
      if (window.lucide) window.lucide.createIcons();
    }
    sheet.classList.add('active');
    commentInput('');
    loadComments(id);
  }

  function loadComments(id) {
    if (state.commentsUnsub) { try { state.commentsUnsub(); } catch (e) {} state.commentsUnsub = null; }
    state.commentItems = [];
    state.likedComments = {};
    state.checkedCommentLikes = {};
    state.expandedThreads = {};
    cancelCommentReply();
    const list = el('nvCommentsList');
    if (list) list.innerHTML = '<div class="nv-comments-empty">Loading…</div>';
    state.commentsUnsub = window.db.collection('videos').doc(id).collection('comments')
      .orderBy('createdAt', 'asc').limit(COMMENTS_PAGE)
      .onSnapshot(snap => {
        const items = [];
        snap.forEach(d => items.push(Object.assign({ id: d.id }, d.data())));
        state.commentItems = items;
        renderComments(false);
        // One batched read for my like markers on THIS video's comments (no
        // per-comment get) — then re-render once so the hearts settle.
        const ids = items.map(c => c.id);
        if (ids.length) refreshMyCommentLikes(id, ids);
      }, err => {
        console.warn('comments listener error', err && err.message);
        if (window.nexaNoteQuotaError) window.nexaNoteQuotaError(err);
      });
  }

  function refreshMyCommentLikes(videoId, ids) {
    // Only resolve markers we haven't already looked up this open — a busy video
    // re-snapshots on every new comment, and re-querying the same ids each time
    // would burn reads for nothing.
    ids = ids.filter(cid => !state.checkedCommentLikes[cid]);
    if (!ids.length) return;
    ids.forEach(cid => { state.checkedCommentLikes[cid] = true; });
    const chunks = [];
    for (let i = 0; i < ids.length; i += 10) chunks.push(ids.slice(i, i + 10));
    Promise.all(chunks.map(chunk => window.db.collection('videos').doc(videoId)
      .collection('comment_likes')
      .where('uid', '==', myUid())
      .where('cid', 'in', chunk)
      .get()
      .catch(() => ({ forEach() {} }))))
      .then(snaps => {
        snaps.forEach(sn => sn.forEach && sn.forEach(d => {
          const data = d.data ? d.data() : {};
          if (data && data.cid) state.likedComments[data.cid] = true;
        }));
        renderComments(false);
      });
  }

  // Reply threads are grouped client-side (replyTo) so a comment and its
  // replies read top-to-bottom in one pass — no extra Firestore collection.
  function buildCommentTree(items) {
    const byId = {};
    items.forEach(c => { byId[c.id] = c; });
    const top = [], replies = {};
    items.forEach(c => {
      const parent = c.replyTo;
      if (parent && byId[parent]) { (replies[parent] = replies[parent] || []).push(c); }
      else { top.push(c); }   // orphaned replies fall back to top level
    });
    return { top, replies, byId };
  }

  // Total replies anywhere below `cid`, so the thread toggle advertises every
  // reply it will reveal. Guarded against a malformed cycle.
  function countThreadReplies(tree, cid) {
    let total = 0;
    const stack = (tree.replies[cid] || []).slice();
    const seen = {};
    while (stack.length) {
      const node = stack.pop();
      if (!node || seen[node.id]) continue;
      seen[node.id] = true;
      total++;
      (tree.replies[node.id] || []).forEach(k => stack.push(k));
    }
    return total;
  }

  // Render one reply and, recursively, everything replied to it. `depth` only
  // drives the CSS indent cap - there is no nesting limit on the data.
  function renderCommentBranch(node, tree, depth) {
    const kids = tree.replies[node.id] || [];
    const body = commentHtml(node, tree.byId ? tree.byId[node.replyTo] : null, depth);
    if (!kids.length) return body;
    // A nested thread stays open: the outer toggle already decided visibility,
    // so a reply to a reply must not need a second tap to be seen.
    return body + '<div class="nv-comment-replies nv-comment-replies-nested">' +
      kids.map(k => renderCommentBranch(k, tree, depth + 1)).join('') + '</div>';
  }

  function renderComments(scroll) {
    const listEl = el('nvCommentsList');
    if (!listEl) return;
    const items = state.commentItems || [];
    if (!items.length) { listEl.innerHTML = '<div class="nv-comments-empty">No comments yet. Say something nice!</div>'; return; }
    const tree = buildCommentTree(items);
    const html = tree.top.map(c => {
      const reps = tree.replies[c.id] || [];
      if (!reps.length) return commentHtml(c);
      // Replies are collapsed behind a "View N replies" toggle so a busy thread
      // doesn't bury the rest of the comments. Expansion is per-thread and
      // resets on open (state.expandedThreads).
      const open = !!state.expandedThreads[c.id];
      // Count the WHOLE descendant chain, not just direct children. A reply to a
      // reply is still part of this thread; counting only one level reported
      // "View 1 reply" for a thread of five and made the rest unreachable.
      const count = countThreadReplies(tree, c.id);
      const toggle =
        '<button class="nv-comment-viewreplies" data-thread="' + esc(c.id) + '" onclick="nexaVideosToggleReplies(\'' + esc(c.id) + '\')" aria-expanded="' + (open ? 'true' : 'false') + '">' +
          '<span class="nv-comment-viewreplies-arrow">' + (open ? '\u25BE' : '\u25B8') + '</span>' +
          '<span class="nv-comment-viewreplies-label">' + (open ? 'Hide replies' : 'View ' + count + (count === 1 ? ' reply' : ' replies')) + '</span>' +
        '</button>';
      // Render the entire reply subtree. Nested replies go inside their own
      // reply container, so indentation and collapse state follow the real
      // chain instead of being flattened into a single level.
      const kids = '<div class="nv-comment-replies"' + (open ? '' : ' style="display:none;"') + '>' +
        reps.map(r => renderCommentBranch(r, tree, 1)).join('') + '</div>';
      return '<div class="nv-thread">' + commentHtml(c) + toggle + kids + '</div>';
    }).join('');
    listEl.innerHTML = html;
    if (scroll) listEl.scrollTop = listEl.scrollHeight;
    if (window.lucide) window.lucide.createIcons();
  }

  // Expand / collapse a thread's replies (per-thread, in-memory for this open).
  function toggleReplies(cid) {
    if (!cid) return;
    // Resolve to the thread root. Threads collapse per ROOT, so a nested reply
    // id would otherwise create a second, meaningless expansion key.
    const items = state.commentItems || [];
    const byId = {};
    items.forEach(x => { byId[x.id] = x; });
    let root = cid, guard = 0;
    while (byId[root] && byId[root].replyTo && byId[byId[root].replyTo] && guard++ < 50) {
      root = byId[root].replyTo;
    }
    if (state.expandedThreads[root]) delete state.expandedThreads[root];
    else state.expandedThreads[root] = true;
    renderComments(false);
  }

  function commentLikesText(n) {
    n = Number(n) || 0;
    if (!n) return '';
    return '<span class="nv-comment-likes-n">' + n + '</span>';
  }

  function commentHtml(c, parent, depth) {
    const mine = c.uid === myUid();
    const liked = !!state.likedComments[c.id];
    const likes = Number(c.likes) || 0;
    const reply = parent
      ? '<span class="nv-comment-replyto">@' + esc(parent.name || 'user') + '</span> '
      : '';
    const lvl = Math.min(Number(depth) || 1, 4);
    return '<div class="nv-comment' + (parent ? ' nv-comment-child nv-comment-d' + lvl : '') + '" data-id="' + esc(c.id) + '">' +
      '<img class="nv-comment-pic" src="' + esc(safeUrl(c.photo || 'https://i.imgur.com/HeIi0wU.png')) + '" alt="">' +
      '<div class="nv-comment-body">' +
        '<div class="nv-comment-top"><span class="nv-comment-name">' + esc(c.name || 'user') + '</span>' +
          '<span class="nv-comment-time">' + esc(timeAgo(Number(c.createdAt))) + '</span></div>' +
        '<div class="nv-comment-text">' + reply + taggedTextHtml(c.text || '') + '</div>' +
        '<div class="nv-comment-acts">' +
          '<button class="nv-comment-act nv-comment-like' + (liked ? ' liked' : '') + '"' +
            ' onclick="nexaVideosLikeComment(\'' + esc(c.id) + '\')" aria-label="Like comment">' +
            '<i data-lucide="heart" style="width:14px;height:14px;"></i>' + commentLikesText(likes) + '</button>' +
          '<button class="nv-comment-act" onclick="nexaVideosReplyComment(\'' + esc(c.id) + '\')" aria-label="Reply">Reply</button>' +
          '<button class="nv-comment-act" onclick="nexaVideosCopyComment(\'' + esc(c.id) + '\')" aria-label="Copy">Copy</button>' +
          (mine ? '<button class="nv-comment-act nv-comment-del" onclick="nexaVideosDeleteComment(\'' + esc(c.id) + '\')" aria-label="Delete">Delete</button>' : '') +
        '</div>' +
      '</div>' +
    '</div>';
  }

  // Copy arbitrary text — the same clipboard + execCommand fallback the share
  // path uses, so desktop browsers without the async clipboard still work.
  function copyText(payload, okMsg, errMsg) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(payload)
        .then(() => toast(okMsg || 'Copied', 'success'))
        .catch(() => toast(errMsg || 'Could not copy', 'error'));
      return;
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = payload;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus(); ta.select();
      const ok = document.execCommand && document.execCommand('copy');
      ta.remove();
      if (ok) { toast(okMsg || 'Copied', 'success'); return; }
    } catch (e) {}
    toast(errMsg || 'Copy is not supported on this device', 'error');
  }

  function copyComment(cid) {
    const c = (state.commentItems || []).find(x => x.id === cid);
    if (!c) return;
    copyText(c.text || '', 'Comment copied', 'Could not copy the comment');
  }

  function likeComment(cid) {
    const id = state.commentsVideoId;
    if (!id || !cid) return;
    const liked = !!state.likedComments[cid];
    const ref = window.db.collection('videos').doc(id).collection('comments').doc(cid);
    const likeRef = window.db.collection('videos').doc(id).collection('comment_likes').doc(cid + '_' + myUid());
    const items = state.commentItems || [];
    const c = items.find(x => x.id === cid);
    if (!c) return;
    const next = liked ? Math.max(0, (Number(c.likes) || 0) - 1) : (Number(c.likes) || 0) + 1;
    // Optimistic — re-render keeps scroll position (renderComments(false)).
    c.likes = next;
    if (liked) delete state.likedComments[cid]; else state.likedComments[cid] = true;
    renderComments(false);
    window.db.runTransaction(tx => tx.get(ref).then(doc => {
      if (!doc.exists) return;
      const cur = Number(doc.data().likes) || 0;
      tx.update(ref, { likes: liked ? Math.max(0, cur - 1) : cur + 1 });
      if (liked) tx.delete(likeRef); else tx.set(likeRef, { uid: myUid(), cid: cid, at: Date.now() });
    })).then(() => {
      // Tell the comment's author someone liked it. Only on LIKE (not unlike),
      // never yourself, and never on the rollback path. Liking a video already
      // notifies its author, so leaving comment likes silent was the odd one
      // out - people had no way to know a comment landed well.
      if (liked || !c.uid || c.uid === myUid()) return;
      const flags = { isVideo: true, isVideoComment: true, isVideoCommentLike: true,
        chatUid: myUid(), videoId: id };
      try {
        if (typeof window.nexaNotifyEvent === 'function') {
          window.nexaNotifyEvent(myName(), 'liked your comment',
            { type: 'post', id: String(id), kind: postKindOf(id) }, flags, c.uid);
        } else if (window.sendPushNotification) {
          window.sendPushNotification(myName(), 'liked your comment', c.uid, flags);
        }
      } catch (e) { /* non-fatal */ }
    }).catch(err => {
      console.warn('comment like failed', err);
      c.likes = liked ? (Number(c.likes) || 0) + 1 : Math.max(0, (Number(c.likes) || 0) - 1);
      if (liked) state.likedComments[cid] = true; else delete state.likedComments[cid];
      renderComments(false);
      toast('Could not update like', 'error');
    });
  }

  function replyComment(cid) {
    const items = state.commentItems || [];
    const c = items.find(x => x.id === cid);
    if (!c) return;
    // Reveal the thread so the user sees where the reply will land (walk up to
    // the top-level ancestor; the renderer shows one level of replies).
    const byId = {};
    items.forEach(x => { byId[x.id] = x; });
    let root = c, guard = 0;
    while (root.replyTo && byId[root.replyTo] && guard++ < 20) root = byId[root.replyTo];
    if (!state.expandedThreads[root.id]) {
      state.expandedThreads[root.id] = true;
      renderComments(false);
    }
    state.commentReplyTo = { id: cid, name: c.name || 'user', uid: c.uid };
    const chip = el('nvCommentReplyChip');
    const txt = el('nvCommentReplyText');
    if (txt) txt.textContent = 'Replying to @' + (c.name || 'user');
    if (chip) chip.style.display = 'flex';
    const inp = el('nvCommentInput');
    if (inp) inp.focus();
  }

  function cancelCommentReply() {
    state.commentReplyTo = null;
    const chip = el('nvCommentReplyChip');
    if (chip) chip.style.display = 'none';
  }

  function sendComment() {
    const id = state.commentsVideoId;
    const inp = el('nvCommentInput');
    if (!id || !inp) return;
    const text = (inp.value || '').trim();
    if (!text) return;
    const reply = state.commentReplyTo;
    const doc = {
      uid: myUid(), name: myName(), photo: myPhoto(), text: text,
      createdAt: Date.now(), likes: 0
    };
    if (reply && reply.id) { doc.replyTo = reply.id; doc.replyToName = reply.name || 'user'; doc.replyToUid = reply.uid || null; }
    inp.value = '';
    commentInput('');
    cancelCommentReply();
    window.db.collection('videos').doc(id).collection('comments').add(doc).then(() => {
      window.db.collection('videos').doc(id).update({ commentsCount: fv().increment(1) }).catch(() => {});
      const c = el('nvCommentCount-' + id);
      if (c) c.textContent = fmtCount(parseCount(c.textContent) + 1);
      // Notify the person you replied to (or the video's author for a top-level
      // comment). Best-effort; the sender-side push costs no Firestore writes.
      const v = findVideo(id);
      /* Everyone the comment @tags gets notified, on top of the usual
         reply/author notice below. Deduped by uid so tagging the person you
         are replying to does not ping them twice. */
      const tagged = resolvedMentions(text).filter(p =>
        p.uid && p.uid !== myUid() && !(reply && reply.uid === p.uid));
      tagged.forEach(p => {
        const what = 'mentioned you in a comment';
        const flags = { isVideo: true, isVideoComment: true, isMention: true,
          chatUid: myUid(), videoId: id };
        if (typeof window.nexaNotifyEvent === 'function') {
          window.nexaNotifyEvent(myName(), what, { type: 'post', id: String(id), kind: postKindOf(id) }, flags, p.uid);
        } else if (window.sendPushNotification) {
          window.sendPushNotification(myName(), what, p.uid, flags);
        }
      });
      const target = (reply && reply.uid) ? reply.uid : (v && v.uid);
      if (target && target !== myUid()) {
        const what = reply ? 'replied to your comment' : 'commented on your video';
        const flags = { isVideo: true, isVideoComment: true, chatUid: myUid(), videoId: id };
        if (typeof window.nexaNotifyEvent === 'function') {
          window.nexaNotifyEvent(myName(), what, { type: 'post', id: String(id), kind: postKindOf(id) }, flags, target);
        } else if (window.sendPushNotification) {
          window.sendPushNotification(myName(), what, target, flags);
        }
      }
    }).catch(err => { toast('Could not post comment', 'error'); console.warn(err); });
  }

  function deleteComment(cid) {
    const id = state.commentsVideoId;
    if (!id) return;
    // Like markers are keyed <cid>_<uid>; only each liker may delete their own
    // (least privilege), so the author deleting a comment drops only their own
    // marker here. Other likers' orphaned markers are harmless — they are looked
    // up by cid and the comment is gone.
    const myMarker = window.db.collection('videos').doc(id).collection('comment_likes').doc(cid + '_' + myUid());
    myMarker.delete().catch(() => {});
    window.db.collection('videos').doc(id).collection('comments').doc(cid).delete()
      .then(() => {
        window.db.collection('videos').doc(id).update({ commentsCount: fv().increment(-1) }).catch(() => {});
        const c = el('nvCommentCount-' + id);
        if (c) c.textContent = fmtCount(Math.max(0, parseCount(c.textContent) - 1));
      })
      .catch(() => toast('Could not delete comment', 'error'));
  }

  function closeComments() {
    const sheet = el('nvCommentsSheet');
    if (sheet) sheet.classList.remove('active');
    if (state.commentsUnsub) { try { state.commentsUnsub(); } catch (e) {} state.commentsUnsub = null; }
    state.commentsVideoId = null;
    state.commentItems = [];
    state.likedComments = {};
    state.checkedCommentLikes = {};
    state.expandedThreads = {};
    cancelCommentReply();
  }

  function backdropClick(e) {
    if (e.target && e.target.id === 'nvCommentsSheet') closeComments();
  }

  // ── composer ─────────────────────────────────────────────────────────────
  function openComposer() {
    let box = el('nvComposer');
    // The overlay is built once and cached on <body>, so a video composer would
    // otherwise be reused by Moments (wrong title, wrong accept, no strip).
    if (box && box.getAttribute('data-kind') !== state.kind) { box.remove(); box = null; }
    if (!box) {
      box = document.createElement('div');
      box.id = 'nvComposer';
      box.className = 'nv-composer-overlay';
      box.setAttribute('onclick', 'nexaVideosComposerBackdrop(event)');
      box.innerHTML =
        '<div class="nv-composer" onclick="event.stopPropagation()">' +
          '<div class="nv-composer-head">' +
            '<button class="nv-composer-cancel" onclick="nexaVideosCloseComposer()">Cancel</button>' +
            '<span class="nv-composer-title">' + (state.kind === 'photo' ? 'New Moment' : 'New Video') + '</span>' +
            '<button class="nv-composer-post" id="nvComposerPost" onclick="nexaVideosPost()">Post</button>' +
          '</div>' +
          '<div class="nv-composer-stage" id="nvComposerStage">' +
            '<div class="nv-composer-pick" id="nvComposerPick" onclick="nexaVideosPickFile()">' +
              '<div class="nv-pick-ic"><i data-lucide="' + (state.kind === 'photo' ? 'image' : 'video') + '" style="width:34px;height:34px;"></i></div>' +
              '<div class="nv-pick-title">' + (state.kind === 'photo' ? 'Select photos' : 'Select a video') + '</div>' +
              '<div class="nv-pick-sub">From your gallery or camera</div>' +
              '<div class="nv-pick-cta">Tap to browse</div>' +
              (state.kind !== 'photo'
                ? '<button type="button" class="nv-pick-record" onclick="event.stopPropagation();nexaVideosRecordVideo()"><i data-lucide="camera" style="width:15px;height:15px;"></i><span>Record video</span></button>'
                : '') +
            '</div>' +
            /* Moments preview: a local thumbnail strip you can add to or prune
               before posting. Empty for the video composer. */
            '<div class="nv-photo-strip" id="nvPhotoStrip" style="display:none;"></div>' +
            '<video class="nv-composer-preview" id="nvComposerPreview" playsinline loop style="display:none;"></video>' +
            '<button class="nv-composer-mute" id="nvComposerMute" onclick="nexaVideosTogglePreviewSound()" aria-label="Toggle preview sound" style="display:none;">' +
              '<i data-lucide="volume-2" style="width:18px;height:18px;"></i></button>' +
            '<div class="nv-composer-dur" id="nvComposerDur" style="display:none;"></div>' +
            '<button class="nv-composer-change" id="nvComposerChange" onclick="nexaVideosPickFile()" style="display:none;">' +
              '<i data-lucide="repeat" style="width:14px;height:14px;"></i><span>Change</span></button>' +
            '<div class="nv-upload-ring" id="nvUploadRing" style="display:none;">' +
              '<svg viewBox="0 0 120 120"><circle class="nv-ring-track" cx="60" cy="60" r="52"></circle>' +
              '<circle class="nv-ring-fill" id="nvRingFill" cx="60" cy="60" r="52"></circle></svg>' +
              '<div class="nv-ring-pct" id="nvRingPct">0%</div>' +
              '<div class="nv-ring-stage" id="nvRingStage"></div>' +
            '</div>' +
          '</div>' +
          '<div class="nv-composer-sheet">' +
            '<div class="nv-sound-picker-bar">' +
              '<button type="button" class="nv-sound-add-btn" id="nvSoundAddBtn" onclick="nexaVideosToggleSoundPicker()">' +
                '<i data-lucide="audio-lines" style="width:15px;height:15px;"></i>' +
                '<span id="nvSoundSelectedLabel">Add sound</span>' +
              '</button>' +
              '<button type="button" class="nv-sound-clear-btn" id="nvSoundClearBtn" onclick="nexaVideosClearSound()" style="display:none;" aria-label="Remove sound">×</button>' +
            '</div>' +
            '<div class="nv-sound-drawer" id="nvSoundDrawer" style="display:none;">' +
              '<div class="nv-sound-tabs">' +
                '<button type="button" class="nv-sound-tab active" data-src="itunes" onclick="nexaVideosSetSoundTab(\'itunes\')">Songs</button>' +
                '<button type="button" class="nv-sound-tab" data-src="audius" onclick="nexaVideosSetSoundTab(\'audius\')">Audius</button>' +
                '<button type="button" class="nv-sound-tab" data-src="freesound" onclick="nexaVideosSetSoundTab(\'freesound\')">SFX</button>' +
                '<button type="button" class="nv-sound-tab" data-src="upload" onclick="nexaVideosUploadSound()">Upload</button>' +
              '</div>' +
              '<div class="nv-sound-search">' +
                '<input type="search" id="nvSoundSearchInp" placeholder="Search songs, artists, or sounds…" onkeydown="if(event.key===\'Enter\')nexaVideosSearchSound()">' +
                '<button type="button" onclick="nexaVideosSearchSound()">Search</button>' +
              '</div>' +
              '<div class="nv-sound-results" id="nvSoundResults"><div class="nv-sound-empty">Search a song or upload your own sound clip.</div></div>' +
              '<input type="file" id="nvSoundFileInput" accept="audio/*" hidden>' +
            '</div>' +
            '<textarea id="nvComposerCaption" rows="2" maxlength="300" ' +
              'placeholder="Write a caption...  use #tags and @people" ' +
              'oninput="nexaVideosCaptionInput(this.value)"></textarea>' +
            '<div class="nv-composer-sheet-foot">' +
              '<div class="nv-caption-chips" id="nvCaptionChips"></div>' +
              '<span class="nv-caption-count" id="nvCaptionCount">0/300</span>' +
            '</div>' +
          '</div>' +
          '<input type="file" id="nvFileInput" accept="' + (state.kind === 'photo' ? 'image/*' : 'video/*') + '"' +
            (state.kind === 'photo' ? ' multiple' : '') + ' hidden>' +
        '</div>';
      box.setAttribute('data-kind', state.kind);
      document.body.appendChild(box);
      const fi = box.querySelector('#nvFileInput');
      fi.addEventListener('change', onFileChosen);
      const sfi = box.querySelector('#nvSoundFileInput');
      if (sfi) sfi.addEventListener('change', onSoundFileChosen);
      if (window.lucide) window.lucide.createIcons();
    }
    state.pendingSound = null;
    stopSoundPreview();
    syncSoundComposerUI();
    const sd = el('nvSoundDrawer');
    if (sd) sd.style.display = 'none';
    state.pendingFile = null;
    state.pendingPhotos.forEach(p => { if (p && p.url) { try { URL.revokeObjectURL(p.url); } catch (e) {} } });
    state.pendingPhotos = [];
    renderPhotoStrip();
    state.pendingDuration = 0;
    state.pendingDurationMs = 0;
    state.pendingTooLong = false;
    state.pendingTooBig = false;
    const prev = el('nvComposerPreview');
    if (prev) { prev.style.display = 'none'; prev.muted = false; prev.removeAttribute('src'); }
    const muteBtn = el('nvComposerMute'); if (muteBtn) muteBtn.style.display = 'none';
    const durBox = el('nvComposerDur'); if (durBox) { durBox.style.display = 'none'; durBox.textContent = ''; }
    const pick = el('nvComposerPick');
    if (pick) pick.style.display = '';
    const cap = el('nvComposerCaption'); if (cap) cap.value = '';
    const chg = el('nvComposerChange'); if (chg) chg.style.display = 'none';
    captionInput('');
    setRing(false, 0, '');
    // Silence any feed clip behind the overlay so you don't hear two at once.
    const feed = el('nvFeed');
    if (feed) feed.querySelectorAll('.nv-video').forEach(v => { try { v.pause(); } catch (e) {} });
    box.classList.add('active');
  }

  // The composer preview is a LOOPING <video>. Hiding the overlay with
  // display:none does NOT stop media, so without an explicit teardown the clip
  // keeps playing (and looping) after the composer is dismissed — the "I still
  // hear the video after leaving" bug.
  function pausePreview() {
    const prev = el('nvComposerPreview');
    if (prev && !prev.paused) { try { prev.pause(); } catch (e) {} }
  }
  function teardownPreview() {
    const prev = el('nvComposerPreview');
    if (prev) {
      try { prev.pause(); } catch (e) {}
      prev.muted = true;
      try { prev.removeAttribute('src'); prev.load(); } catch (e) {}
    }
    if (state.previewObjectUrl) {
      try { if (typeof URL !== 'undefined' && URL.revokeObjectURL) URL.revokeObjectURL(state.previewObjectUrl); } catch (e) {}
      state.previewObjectUrl = null;
    }
  }
  // Re-start whichever feed clip was on screen before the composer covered it.
  function resumeActiveCard() {
    const feed = el('nvFeed');
    if (!feed || !state.activeId) return;
    const card = feed.querySelector('.nv-card[data-id="' + sid(state.activeId) + '"]');
    const video = card && card.querySelector('.nv-video');
    if (video && video.paused) tryPlay(video);
  }

  function closeComposer() {
    const box = el('nvComposer');
    if (box) box.classList.remove('active');
    teardownPreview();
    resumeActiveCard();
  }

  function composerBackdrop(e) {
    if (e.target && e.target.id === 'nvComposer') closeComposer();
  }

  function pickFile() {
    const fi = el('nvFileInput');
    if (fi) fi.click();
  }

  /* Moments: append the picked photos to the draft. The cap is silent - the
     picker simply stops accepting more rather than announcing a limit. */
  function addPhotos(files) {
    const list = Array.prototype.slice.call(files || []).filter(f => f && /^image\//.test(f.type));
    if (!list.length) { toast('Please choose photos', 'error'); return; }
    const room = MAX_PHOTOS - state.pendingPhotos.length;
    // Silent cap: the extra photos are simply not added. The toast deliberately
    // does NOT name the number - the limit is an implementation detail.
    if (room <= 0) { toast('That is all the photos one post can hold', 'error'); return; }
    const accepted = list.slice(0, room);
    if (list.length > room) toast('Some photos were not added', 'error');
    accepted.forEach(f => {
      if (f.size > MAX_PHOTO_MB * 1024 * 1024) {
        toast('One photo is over ' + MAX_PHOTO_MB + ' MB and was skipped', 'error');
        return;
      }
      state.pendingPhotos.push({ file: f, url: URL.createObjectURL(f) });
    });
    renderPhotoStrip();
  }

  /* Thumbnail strip under the composer stage. Each tile can be removed before
     posting; the "+" tile reopens the picker. */
  function renderPhotoStrip() {
    const strip = el('nvPhotoStrip');
    const pick = el('nvComposerPick');
    const postBtn = el('nvComposerPost');
    const n = state.pendingPhotos.length;
    if (pick) pick.style.display = n ? 'none' : '';
    if (postBtn) postBtn.disabled = state.posting || (!n && !state.pendingFile);
    if (!strip) return;
    if (!n) { strip.style.display = 'none'; strip.innerHTML = ''; return; }
    strip.style.display = '';
    strip.innerHTML = state.pendingPhotos.map((p, i) =>
      '<div class="nv-strip-tile">' +
        '<img src="' + esc(p.url) + '" alt="">' +
        '<button class="nv-strip-x" type="button" data-rm="' + i + '" aria-label="Remove photo">' +
          '<i data-lucide="x" style="width:13px;height:13px;"></i></button>' +
      '</div>').join('') +
      (n < MAX_PHOTOS
        ? '<button class="nv-strip-add" type="button" onclick="nexaVideosPickFile()" aria-label="Add photos">' +
            '<i data-lucide="plus" style="width:20px;height:20px;"></i></button>'
        : '');
    strip.querySelectorAll('[data-rm]').forEach(btn => {
      btn.onclick = () => {
        const i = Number(btn.getAttribute('data-rm'));
        const gone = state.pendingPhotos.splice(i, 1)[0];
        if (gone && gone.url) { try { URL.revokeObjectURL(gone.url); } catch (e) {} }
        renderPhotoStrip();
      };
    });
    if (window.lucide) window.lucide.createIcons();
  }

  /* Upload the draft photos one at a time so the ring shows real progress and a
     single failure can be retried without losing the whole Moment. Resolves to
     the ordered list of hosted URLs. */
  function uploadPhotos(onProgress) {
    const total = state.pendingPhotos.length;
    const urls = [];
    let i = 0;
    const step = () => {
      if (i >= total) return Promise.resolve(urls);
      const n = i + 1;
      const entry = state.pendingPhotos[i];
      if (onProgress) onProgress(Math.round(((i) / total) * 100), 'Uploading ' + n + ' of ' + total + '\u2026');
      return shrinkPhoto(entry.file)
        .then(small => window.uploadFile(small, (pct) => {
          if (onProgress) {
            const overall = Math.round(((i + (Math.min(99, pct) / 100)) / total) * 100);
            onProgress(Math.min(99, overall), 'Uploading ' + n + ' of ' + total + '\u2026');
          }
        }))
        .then(url => {
          if (!url) throw new Error('upload failed');
          urls.push(url);
          i += 1;
          return step();
        });
    };
    return step();
  }

  function acceptVideoFile(file) {
    if (!file) return;
    if (!/^video\//.test(file.type)) { toast('Please choose a video file', 'error'); return; }
    if (file.size > MAX_VIDEO_BYTES) {
      const mb = Math.round(file.size / (1024 * 1024));
      toast('Video is ' + mb + ' MB … the max is ' + MAX_VIDEO_MB +
        ' MB. Please trim it and try again.', 'error');
      state.pendingFile = null;
      state.pendingTooBig = true;
      state.pendingTooLong = false;
      state.pendingDurationMs = 0;
      const postBtn = el('nvComposerPost');
      if (postBtn) postBtn.disabled = true;
      return;
    }
    state.pendingFile = file;
    state.pendingTooBig = false;
    state.pendingTooLong = false;
    state.pendingDurationMs = 0;
    const prev = el('nvComposerPreview');
    const pick = el('nvComposerPick');
    if (pick) pick.style.display = 'none';
    const chgBtn = el('nvComposerChange');
    if (chgBtn) chgBtn.style.display = 'inline-flex';
    if (prev) {
      if (state.previewObjectUrl) { try { URL.revokeObjectURL(state.previewObjectUrl); } catch (e) {} }
      state.previewObjectUrl = URL.createObjectURL(file);
      prev.src = state.previewObjectUrl;
      prev.style.display = '';
      prev.muted = false; // hear what you are about to post
      prev.load();
      prev.play().catch(() => {
        // Audible autoplay refused → start muted and reflect it on the toggle.
        prev.muted = true;
        const mb = el('nvComposerMute');
        if (mb) mb.innerHTML = '<i data-lucide="volume-x" style="width:18px;height:18px;"></i>';
        if (window.lucide) window.lucide.createIcons();
        try { prev.play().catch(() => {}); } catch (e) {}
      });
      const muteBtn = el('nvComposerMute'); if (muteBtn) muteBtn.style.display = 'flex';
      prev.onloadedmetadata = () => {
        const durMs = Math.round((prev.duration || 0) * 1000);
        state.pendingDurationMs = durMs;
        state.pendingDuration = Math.round(prev.duration || 0);
        state.pendingTooLong = durMs > MAX_VIDEO_MS;
        const durBox = el('nvComposerDur');
        if (durBox) {
          durBox.style.display = '';
          durBox.textContent = fmtDur(durMs);
        }
        const postBtn = el('nvComposerPost');
        if (state.pendingTooLong) {
          toast('Video is ' + fmtDur(durMs) + ' … the max is ' + MAX_VIDEO_MIN +
            ' min. Please trim it.', 'error');
          if (postBtn) postBtn.disabled = true;
        } else if (postBtn && !state.posting) {
          postBtn.disabled = false;
        }
      };
    }
  }

  function onFileChosen(e) {
    // Copy BEFORE clearing: `e.target.files` is a LIVE FileList, so resetting
    // the input empties the very list we are holding and every photo is lost.
    const picked = Array.prototype.slice.call(e.target.files || []);
    e.target.value = '';
    if (!picked.length) return;
    if (state.kind === 'photo') { addPhotos(picked); return; }
    acceptVideoFile(picked[0]);
  }

  function recordVideo() {
    if (typeof window.nexaOpenVideoRecorder !== 'function') {
      toast('Camera recording is not available right now.', 'error');
      return;
    }
    window.nexaOpenVideoRecorder({
      maxSeconds: Math.min(300, Math.round((MAX_VIDEO_MS || 180000) / 1000)),
      title: 'Record Video',
      onRecorded: (file) => acceptVideoFile(file)
    });
  }

  function togglePreviewSound() {
    const prev = el('nvComposerPreview');
    if (!prev) return;
    prev.muted = !prev.muted;
    const btn = el('nvComposerMute');
    if (btn) {
      btn.innerHTML = '<i data-lucide="' + (prev.muted ? 'volume-x' : 'volume-2') + '" style="width:18px;height:18px;"></i>';
      if (window.lucide) window.lucide.createIcons();
    }
    if (!prev.muted) { try { prev.play().catch(() => {}); } catch (e) {} }
  }

  function setRing(active, pct, stage) {
    const ring = el('nvUploadRing');
    const fill = el('nvRingFill');
    const label = el('nvRingPct');
    const stageEl = el('nvRingStage');
    if (!ring) return;
    ring.style.display = active ? 'flex' : 'none';
    const CIRC = 2 * Math.PI * 52;
    const p = Math.max(0, Math.min(100, Math.round(pct || 0)));
    if (fill) {
      fill.style.strokeDasharray = String(CIRC);
      fill.style.strokeDashoffset = String(CIRC * (1 - p / 100));
    }
    // The number is ALWAYS the ring centre (it must visibly read to 100%); the
    // stage is a caption underneath so "Uploading…" no longer hides the %.
    if (label) label.textContent = p + '%';
    if (stageEl) stageEl.textContent = stage || '';
  }

  /* Post a Moment. Same collection, same counters, same notification path as a
     video - only the media fields and `kind` differ. `videoUrl` is filled with
     the first image too, because every legacy consumer (search, share preview,
     profile grid) reads videoUrl as "the media URL". */
  function postMoment() {
    if (state.posting) return;
    if (!state.pendingPhotos.length) { toast('Pick a photo first', 'error'); pickFile(); return; }
    const capEl = el('nvComposerCaption');
    const caption = (capEl && capEl.value || '').trim();
    state.posting = true;
    const postBtn = el('nvComposerPost');
    if (postBtn) { postBtn.disabled = true; postBtn.textContent = 'Posting\u2026'; }
    const fileNames = state.pendingPhotos.map(p => (p && p.file && p.file.name) || '').filter(Boolean);
    setRing(true, 0, 'Uploading\u2026');
    uploadPhotos((pct, stage) => setRing(true, Math.min(99, pct), stage || 'Uploading\u2026'))
      .then(urls => {
        if (!urls.length) throw new Error('no photos uploaded');
        setRing(true, 100, 'Posting\u2026');
        const first = urls[0];
        return window.db.collection('videos').add({
          kind: 'photo',
          uid: myUid(),
          authorName: myName(),
          authorUsername: myUsername(),
          authorPhoto: myPhoto(),
          images: urls,
          /* The upload renames the file; keep what the user actually picked so
             the shared link can still offer it under a recognisable name. */
          filenames: fileNames,
          photoUrl: first,
          videoUrl: first,
          thumbUrl: first,
          caption: caption,
          ...(state.pendingSound ? { sound: state.pendingSound } : {}),
          tags: parseTags(caption),
          searchTokens: searchTokensFor(caption),
          mentions: resolvedMentions(caption),
          createdAt: Date.now(),
          views: 0, likes: 0, commentsCount: 0, shares: 0, saves: 0,
          visibility: 'public'
        });
      })
      .then(ref => {
        setRing(true, 100, 'Posted!');
        notifyMentionedInVideo(ref && ref.id, caption);
        return new Promise(r => setTimeout(r, 320));
      })
      .then(() => { closeComposer(); })
      .catch(err => {
        console.warn('moment post failed', err && err.message);
        toast('Could not post your Moment. Please try again.', 'error');
      })
      .finally(() => {
        state.posting = false;
        if (postBtn) { postBtn.disabled = false; postBtn.textContent = 'Post'; }
        setRing(false, 0, '');
      });
  }

  function post() {
    if (state.posting) return;
    if (state.kind === 'photo') { postMoment(); return; }
    if (!state.pendingFile) { toast('Pick a video first', 'error'); pickFile(); return; }
    if (state.pendingTooLong) {
      toast('Video is longer than ' + MAX_VIDEO_MIN + ' min … please trim it.', 'error');
      return;
    }
    if (state.pendingTooBig) {
      toast('Video is over ' + MAX_VIDEO_MB + ' MB … please trim it.', 'error');
      return;
    }
    const capEl = el('nvComposerCaption');
    const caption = (capEl && capEl.value || '').trim();
    state.posting = true;
    const postBtn = el('nvComposerPost');
    if (postBtn) { postBtn.disabled = true; postBtn.textContent = 'Posting…'; }
    setRing(true, 0, 'Uploading…');

    // Real byte progress 0->99 while uploading (never 100 until the bytes are
    // actually on the server), then 100 for the "Posting…" write and "Posted!".
    window.uploadFile(state.pendingFile, (pct) => { setRing(true, Math.min(99, pct), 'Uploading…'); })
      .then(url => {
        setRing(true, 100, 'Posting…');
        const thumb = cloudThumb(url);
        return window.db.collection('videos').add({
          uid: myUid(),
          authorName: myName(),
          authorUsername: myUsername(),
          authorPhoto: myPhoto(),
          videoUrl: url,
          thumbUrl: thumb,
          caption: caption,
          ...(state.pendingSound ? { sound: state.pendingSound } : {}),
          /* Stamped at post time so search is a plain array-contains
             query - Firestore cannot search text. Older videos carry
             none of these fields and simply won't match. */
          tags: parseTags(caption),
          searchTokens: searchTokensFor(caption),
          mentions: resolvedMentions(caption),
          duration: state.pendingDuration,
          createdAt: Date.now(),
          views: 0, likes: 0, commentsCount: 0, shares: 0, saves: 0,
          visibility: 'public'
        });
      })
      .then(ref => {
        setRing(true, 100, 'Posted!');
        /* Publishing is not an event connections need interrupting for,
           BUT being tagged in a caption is - that is a direct address,
           so only the @mentioned people are notified. */
        notifyMentionedInVideo(ref && ref.id, caption);
        return new Promise(r => setTimeout(r, 320));
      })
      .then(() => {
        setRing(false, 0, '');
        closeComposer();
        toast('✓ Video posted!', 'success');
        const feed = el('nvFeed');
        if (feed) feed.scrollTo({ top: 0, behavior: 'smooth' });
      })
      .catch(err => {
        console.warn('video post failed', err);
        setRing(false, 0, '');
        toast(err && err.message ? ('Upload failed: ' + err.message) : 'Upload failed', 'error');
      })
      .finally(() => {
        state.posting = false;
        const b = el('nvComposerPost');
        if (b) { b.disabled = false; b.textContent = 'Post'; }
      });
  }

  // ── edit (caption) ──
  function findVideo(id) {
    if (!id) return null;
    // `videos` is only the loaded FEED PAGE and `myVideos` the Settings list, so
    // a profile-grid tile for an older post was missing here and Edit/Delete
    // reported "Video not found". `seen` holds docs the grid or a card handed us.
    return state.videos.find(x => x.id === id)
      || state.myVideos.find(x => x.id === id)
      || (state.seen && state.seen[id])
      || null;
  }

  /* The profile grid loads its own docs (app-main.js). Handing them to this
     module keeps Edit/Delete working from the grid without another read. */
  function rememberVideo(v) {
    if (!v || !v.id) return null;
    if (!state.seen) state.seen = {};
    const merged = Object.assign({}, state.seen[v.id] || {}, v);
    state.seen[v.id] = merged;
    return merged;
  }

  function openEditVideo(id, doc) {
    // A caller that already holds the doc (the profile grid) passes it in, so
    // the sheet opens even when the video was never in the feed page.
    if (doc && typeof doc === 'object') {
      rememberVideo(Object.assign({ id: id }, doc));
    }
    const v = findVideo(id);
    if (!v) { toast('This post is no longer available', 'error'); return; }
    let sheet = el('nvEditSheet');
    /* The sheet is cached on <body>, so a sheet built for a video would keep
       its "Edit video" wording when a Moment is edited (and vice versa). */
    if (sheet && sheet.getAttribute('data-kind') !== state.kind) { sheet.remove(); sheet = null; }
    if (!sheet) {
      sheet = document.createElement('div');
      sheet.id = 'nvEditSheet';
      sheet.className = 'nv-sheet-overlay';
      sheet.setAttribute('onclick', 'nexaVideosEditBackdrop(event)');
      sheet.innerHTML =
        '<div class="nv-sheet" onclick="event.stopPropagation()">' +
          '<div class="nv-sheet-grab"></div>' +
          '<div class="nv-sheet-head"><span>' +
            (state.kind === 'photo' ? 'Edit Moment' : 'Edit video') + '</span>' +
            '<button class="nv-sheet-close" onclick="nexaVideosCloseEdit()">' +
              '<i data-lucide="x" style="width:16px;height:16px;"></i></button></div>' +
          '<div class="nv-edit-body">' +
            '<label class="nv-edit-label">Caption</label>' +
            '<textarea id="nvEditCaption" rows="3" maxlength="300" placeholder="Write a caption…"></textarea>' +
            '<div class="nv-edit-note">' +
            (state.kind === 'photo'
              ? 'The picture itself can’t be changed … delete and re-post to swap the photo.'
              : 'The clip itself can’t be changed … delete and re-post to swap the video.') +
            '</div>' +
            '<button class="nv-edit-save" id="nvEditSave" onclick="nexaVideosSaveEdit()">Save changes</button>' +
          '</div>' +
        '</div>';
      sheet.setAttribute('data-kind', state.kind);
      document.body.appendChild(sheet);
      if (window.lucide) window.lucide.createIcons();
    }
    state.editVideoId = id;
    const cap = el('nvEditCaption'); if (cap) cap.value = v.caption || '';
    sheet.classList.add('active');
  }

  function closeEdit() {
    const sheet = el('nvEditSheet');
    if (sheet) sheet.classList.remove('active');
    state.editVideoId = null;
  }

  function editBackdrop(e) { if (e.target && e.target.id === 'nvEditSheet') closeEdit(); }

  function refreshCardMeta(id) {
    const v = findVideo(id);
    const card = document.querySelector('.nv-card[data-id="' + id + '"]');
    if (!v || !card) return;
    const meta = card.querySelector('.nv-meta');
    if (meta) meta.outerHTML = metaHtml(v);
    if (window.lucide) window.lucide.createIcons();
  }

  async function saveEdit() {
    const id = state.editVideoId;
    if (!id) return;
    const caption = ((el('nvEditCaption') || {}).value || '').trim();
    const btn = el('nvEditSave');
    if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; }
    try {
      await window.db.collection('videos').doc(id).update({ caption: caption });
      const v = findVideo(id);
      if (v) { v.caption = caption; }
      toast(state.kind === 'photo' ? 'Moment updated' : 'Video updated', 'success');
      closeEdit();
      refreshCardMeta(id);
      if (el('nvMyVideosList')) renderMyVideos();
    } catch (err) {
      toast('Could not update ' + noun(), 'error');
      console.warn(err);
    } finally {
      const b = el('nvEditSave');
      if (b) { b.disabled = false; b.textContent = 'Save changes'; }
    }
  }

  // ── Settings → My Videos (own posts only, NOT stories) ──
  function renderMyVideos() {
    const host = el('nvMyVideosList');
    if (!host) return;
    if (state.myUnsub) { try { state.myUnsub(); } catch (e) {} state.myUnsub = null; }
    const uid = myUid();
    if (!uid) { host.innerHTML = '<div class="nv-mine-empty">Sign in to see your videos.</div>'; return; }
    host.innerHTML = '<div class="nv-mine-empty">Loading your videos…</div>';
    // Single-field equality query → auto-indexed, no composite index to deploy.
    // Ordering is done client-side.
    state.myUnsub = window.db.collection('videos').where('uid', '==', uid).limit(100)
      .onSnapshot(snap => {
        const items = [];
        snap.forEach(d => items.push(Object.assign({ id: d.id }, d.data())));
        items.sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
        state.myVideos = items;
        if (!items.length) {
          host.innerHTML = '<div class="nv-mine-empty">You haven’t posted any videos yet.<br>' +
            'Open Moments → Videos and tap <strong>+ New Video</strong> to post one.</div>';
          return;
        }
        host.innerHTML = items.map(myVideoRowHtml).join('');
        if (window.lucide) window.lucide.createIcons();
      }, err => {
        console.warn('my videos listener error', err && err.message);
        host.innerHTML = '<div class="nv-mine-empty">Couldn’t load your videos.</div>';
        if (window.nexaNoteQuotaError) window.nexaNoteQuotaError(err);
      });
  }

  function closeMyVideos() {
    if (state.myUnsub) { try { state.myUnsub(); } catch (e) {} state.myUnsub = null; }
  }

  function myVideoRowHtml(v) {
    const thumb = v.thumbUrl || cloudThumb(v.videoUrl);
    const id = sid(v.id);
    return '' +
      '<div class="nv-mine-row">' +
        '<div class="nv-mine-thumb" onclick="nexaVideosWatch(\'' + id + '\')">' +
          '<img src="' + esc(safeUrl(thumb)) + '" alt="" loading="lazy">' +
          '<span class="nv-mine-play"><i data-lucide="play" style="width:15px;height:15px;"></i></span>' +
        '</div>' +
        '<div class="nv-mine-info">' +
          '<div class="nv-mine-cap">' + (v.caption ? esc(v.caption) : '<span class="nv-mine-muted">No caption</span>') + '</div>' +
          '<div class="nv-mine-stats">' +
            '<span>' + esc(timeAgo(Number(v.createdAt))) + '</span>' +
            '<span>·</span><span>' + fmtCount(v.views) + ' views</span>' +
            '<span>·</span><span>' + fmtCount(v.likes) + ' likes</span>' +
            '<span>·</span><span>' + fmtCount(v.commentsCount) + ' comments</span>' +
          '</div>' +
        '</div>' +
        '<div class="nv-mine-actions">' +
          '<button class="nv-mine-btn" onclick="nexaVideosDownload(\'' + id + '\', this)" title="Download">' +
            '<i data-lucide="download" style="width:16px;height:16px;"></i></button>' +
          '<button class="nv-mine-btn" onclick="nexaVideosEdit(\'' + id + '\')" title="Edit">' +
            '<i data-lucide="pencil" style="width:16px;height:16px;"></i></button>' +
          '<button class="nv-mine-btn danger" onclick="nexaVideosDelete(\'' + id + '\')" title="Delete">' +
            '<i data-lucide="trash-2" style="width:16px;height:16px;"></i></button>' +
        '</div>' +
      '</div>';
  }

  function watchMyVideo(id) {
    const v = findVideo(id);
    if (!v) return;
    if (window.openMediaViewer) window.openMediaViewer(v.videoUrl, 'video');
    else window.open(safeUrl(v.videoUrl), '_blank');
  }

  // Safety net: if the tab/app is backgrounded while the composer is open,
  // silence the preview immediately (a mobile WebView may not deliver any other
  // event until the page is resumed).
  if (document.addEventListener) {
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') {
        pausePreview();
        stopActiveFeedSound();
      }
    });
  }
  if (window.addEventListener) window.addEventListener('pagehide', function () {
    pausePreview();
    stopActiveFeedSound();
  });

  // ── public API ───────────────────────────────────────────────────────────
  window.nexaVideosDownload = downloadVideo;

  window.NexaVideos = {
    open: open,
    close: stop,
    refresh: () => { state.started = false; const h = hostEl(); if (h) h.dataset.built = ''; open(); },
    renderMyVideos: renderMyVideos,
    closeMyVideos: closeMyVideos,
    openFocus: (id, opts) => { state.focusVideoId = id; open(id, opts); },
    openComments: openComments
  };
  window.nexaVideosToggleSound = toggleSound;
  window.nexaVideosSetFeedTab = setFeedTab;
  window.nexaVideosTogglePreviewSound = togglePreviewSound;
  window.nexaVideosOpenComposer = openComposer;
  /* Moments reuses this whole module against a second host element. */
  window.nexaMomentsOpen = function () { open(null, { kind: 'photo', hostId: 'nexaMomentsRoot' }); };
  window.nexaMomentsClose = function () {
    if (state.kind !== 'photo') return;
    stop();
    state.kind = 'video';
    state.hostId = 'nexaVideosRoot';
  };
  window.nexaMomentsComposer = function () {
    state.kind = 'photo';
    state.hostId = 'nexaMomentsRoot';
    openComposer();
  };
  window.nexaMomentsRefresh = function () {
    if (state.kind !== 'photo') return;
    stop();
    state.started = false;
    start();
  };
  window.nexaVideosCloseComposer = closeComposer;
  window.nexaVideosComposerBackdrop = composerBackdrop;
  window.nexaVideosPickFile = pickFile;
  window.nexaVideosRecordVideo = recordVideo;
  window.nexaVideosPost = post;
  window.nexaVideosCaptionInput = captionInput;
  window.nexaVideosCommentInput = commentInput;
  window.nexaVideosPickMentionAt = pickMentionAt;
  window.nexaVideosHideMentionPicker = hideMentionPicker;
  window.nexaVideosCloseComments = closeComments;
  window.nexaVideosBackdropClick = backdropClick;
  window.nexaVideosSendComment = sendComment;
  window.nexaVideosDeleteComment = deleteComment;
  window.nexaVideosLikeComment = likeComment;
  window.nexaVideosCopyComment = copyComment;
  window.nexaVideosToggleReplies = toggleReplies;
  window.nexaVideosReplyComment = replyComment;
  window.nexaVideosCancelCommentReply = cancelCommentReply;
  window.nexaVideosEdit = openEditVideo;
  window.nexaVideosRemember = rememberVideo;
  window.nexaVideosCloseEdit = closeEdit;
  window.nexaVideosEditBackdrop = editBackdrop;
  window.nexaVideosSaveEdit = saveEdit;
  window.nexaVideosWatch = watchMyVideo;
  window.nexaVideosDelete = deleteVideo;
  // ── Sound picker (Songs via iTunes, Audius, or Upload audio/SFX) ─────────
  let _soundTab = 'itunes';
  let _soundPreviewAudio = null;
  let _activeFeedAudio = null;
  let _activeFeedSoundBtn = null;
  let _activeFeedSoundCard = null;

  function soundBadgeHtml(v) {
    if (!v || !v.sound || !v.sound.url) return '';
    const title = esc(v.sound.title || 'Sound');
    const artist = v.sound.artist ? ' · ' + esc(v.sound.artist) : '';
    const url = esc(safeUrl(v.sound.url));
    if (!url) return '';
    return '<div class="nv-sound-pill" data-sound-url="' + url + '" aria-label="Sound">' +
      '<span class="nv-sound-pill-ico">♪</span>' +
      '<span class="nv-sound-pill-txt">' + title + artist + '</span>' +
    '</div>';
  }

  function pauseActiveFeedSound() {
    if (_activeFeedAudio) {
      try { _activeFeedAudio.pause(); } catch (e) {}
    }
    if (_activeFeedSoundBtn) {
      _activeFeedSoundBtn.classList.remove('playing');
    }
  }

  function stopActiveFeedSound() {
    if (_activeFeedAudio) {
      try { _activeFeedAudio.pause(); _activeFeedAudio.currentTime = 0; } catch (e) {}
      _activeFeedAudio = null;
    }
    if (_activeFeedSoundBtn) {
      _activeFeedSoundBtn.classList.remove('playing');
      _activeFeedSoundBtn = null;
    }
    _activeFeedSoundCard = null;
  }

  function playCardSound(card, syncToVideo) {
    if (!card || !state.soundOn) return;
    const pill = card.querySelector('.nv-sound-pill[data-sound-url]');
    if (!pill) return;
    const url = pill.getAttribute('data-sound-url');
    if (!url) return;
    const vid = card.querySelector('.nv-video');
    if (vid) vid.muted = true;

    // Reuse the active audio element for this same card so pause/resume stays
    // locked to the video position without restarting from 0.
    if (_activeFeedSoundCard === card && _activeFeedAudio) {
      if (syncToVideo && vid && isFinite(_activeFeedAudio.duration) && _activeFeedAudio.duration > 0) {
        const target = (vid.currentTime || 0) % _activeFeedAudio.duration;
        if (Math.abs((_activeFeedAudio.currentTime || 0) - target) > 0.6) {
          try { _activeFeedAudio.currentTime = target; } catch (e) {}
        }
      }
      if (_activeFeedAudio.paused) {
        _activeFeedAudio.play().catch(() => {});
      }
      pill.classList.add('playing');
      _activeFeedSoundBtn = pill;
      return;
    }

    stopActiveFeedSound();
    try {
      const a = new Audio(url);
      a.loop = true;
      if (syncToVideo && vid && (vid.currentTime || 0) > 0) {
        a.addEventListener('loadedmetadata', () => {
          if (isFinite(a.duration) && a.duration > 0) {
            try { a.currentTime = (vid.currentTime || 0) % a.duration; } catch (e) {}
          }
        }, { once: true });
      }
      a.play().catch(() => {});
      _activeFeedAudio = a;
      _activeFeedSoundBtn = pill;
      _activeFeedSoundCard = card;
      pill.classList.add('playing');
    } catch (e) {}
  }

  function stopSoundPreview() {
    if (_soundPreviewAudio) {
      try { _soundPreviewAudio.pause(); } catch (e) {}
      _soundPreviewAudio = null;
    }
  }

  function syncSoundComposerUI() {
    const lbl = el('nvSoundSelectedLabel');
    const clr = el('nvSoundClearBtn');
    const btn = el('nvSoundAddBtn');
    if (state.pendingSound) {
      if (lbl) lbl.textContent = (state.pendingSound.title || 'Sound') + (state.pendingSound.artist ? ' · ' + state.pendingSound.artist : '');
      if (clr) clr.style.display = 'inline-flex';
      if (btn) btn.classList.add('has-sound');
    } else {
      if (lbl) lbl.textContent = 'Add sound';
      if (clr) clr.style.display = 'none';
      if (btn) btn.classList.remove('has-sound');
    }
  }

  function toggleSoundPicker() {
    const drawer = el('nvSoundDrawer');
    if (!drawer) return;
    const open = drawer.style.display === 'none';
    drawer.style.display = open ? 'block' : 'none';
    if (open) {
      const inp = el('nvSoundSearchInp');
      if (inp) { try { inp.focus(); } catch (e) {} }
    } else {
      stopSoundPreview();
    }
  }

  function setSoundTab(tab) {
    _soundTab = (tab === 'audius' || tab === 'freesound') ? tab : 'itunes';
    const drawer = el('nvSoundDrawer');
    if (drawer) {
      drawer.querySelectorAll('.nv-sound-tab').forEach(b => {
        b.classList.toggle('active', b.getAttribute('data-src') === _soundTab);
      });
    }
    const inp = el('nvSoundSearchInp');
    if (inp) {
      inp.placeholder = _soundTab === 'freesound'
        ? 'Search funny SFX (laugh, airhorn, boom, clap)…'
        : 'Search songs, artists, or sounds…';
    }
    if (inp && inp.value.trim()) {
      searchSound();
    } else if (_soundTab === 'freesound') {
      searchSound('funny sound effect');
    }
  }

  function clearSound() {
    state.pendingSound = null;
    stopSoundPreview();
    syncSoundComposerUI();
  }

  function uploadSound() {
    const inp = el('nvSoundFileInput');
    if (inp) inp.click();
  }

  function onSoundFileChosen(e) {
    const file = e && e.target && e.target.files ? e.target.files[0] : null;
    if (e && e.target) e.target.value = '';
    if (!file) return;
    if (file.size > 15 * 1024 * 1024) { toast('Audio file must be under 15 MB', 'error'); return; }
    const box = el('nvSoundResults');
    if (box) box.innerHTML = '<div class="nv-sound-empty">Uploading audio…</div>';
    window.uploadFile(file, null, { noBar: true })
      .then(url => {
        const cleanName = String(file.name || 'Sound').replace(/\.[^.]+$/, '').slice(0, 36);
        state.pendingSound = { title: cleanName, artist: 'Original sound', url, source: 'upload' };
        syncSoundComposerUI();
        const drawer = el('nvSoundDrawer');
        if (drawer) drawer.style.display = 'none';
        toast('✓ Sound attached!', 'success');
      })
      .catch(() => {
        if (box) box.innerHTML = '<div class="nv-sound-empty">Could not upload audio.</div>';
        toast('Audio upload failed', 'error');
      });
  }

  function searchSound(overrideQuery) {
    const inp = el('nvSoundSearchInp');
    const box = el('nvSoundResults');
    const q = (typeof overrideQuery === 'string' && overrideQuery.trim())
      ? overrideQuery.trim()
      : (inp ? inp.value.trim() : '');
    if (!box) return;
    if (!q) {
      box.innerHTML = _soundTab === 'freesound'
        ? '<div class="nv-sound-empty">Type an effect (e.g. laugh, airhorn, boom, clap).</div>'
        : '<div class="nv-sound-empty">Type a song, artist, or sound name.</div>';
      return;
    }
    box.innerHTML = '<div class="nv-sound-empty">Searching…</div>';

    const req = _soundTab === 'freesound'
      ? fetch('https://api.openverse.org/v1/audio/?q=' + encodeURIComponent(q) + '&source=freesound&page_size=12')
          .then(r => { if (!r.ok) throw new Error('SFX HTTP ' + r.status); return r.json(); })
          .then(d => (Array.isArray(d && d.results) ? d.results : []).map(t => {
            const url = t.url || '';
            return url ? {
              title: String(t.title || 'Sound effect').slice(0, 42),
              artist: String(t.creator || 'Freesound SFX').slice(0, 28),
              url,
              art: '',
              source: 'freesound'
            } : null;
          }).filter(Boolean))
      : _soundTab === 'audius'
      ? fetch('https://discoveryprovider.audius.co/v1/tracks/search?query=' + encodeURIComponent(q) + '&app_name=NexaMessenger')
          .then(r => r.json())
          .then(d => (Array.isArray(d && d.data) ? d.data : []).slice(0, 10).map(t => ({
            title: String(t.title || 'Track').slice(0, 42),
            artist: String((t.user && t.user.name) || 'Artist').slice(0, 28),
            url: 'https://discoveryprovider.audius.co/v1/tracks/' + encodeURIComponent(t.id) + '/stream?app_name=NexaMessenger',
            art: (t.artwork && (t.artwork['150x150'] || t.artwork['480x480'])) || '',
            source: 'audius'
          })))
      : fetch('https://itunes.apple.com/search?term=' + encodeURIComponent(q) + '&entity=song&limit=10')
          .then(r => r.json())
          .then(d => (Array.isArray(d && d.results) ? d.results : []).filter(t => t && t.previewUrl).map(t => ({
            title: String(t.trackName || 'Track').slice(0, 42),
            artist: String(t.artistName || 'Artist').slice(0, 28),
            url: t.previewUrl,
            art: t.artworkUrl100 || t.artworkUrl60 || '',
            source: 'itunes'
          })));

    req.then(items => {
      if (!items.length) {
        box.innerHTML = '<div class="nv-sound-empty">No sounds found. Try another search.</div>';
        return;
      }
      box.innerHTML = '';
      items.forEach(item => {
        const row = document.createElement('div');
        row.className = 'nv-sound-row';
        row.innerHTML =
          (item.art ? '<img src="' + esc(safeUrl(item.art)) + '" alt="">' : '<span class="nv-sound-row-ico">♪</span>') +
          '<div class="nv-sound-row-meta"><div class="nv-sound-row-title">' + esc(item.title) + '</div><div class="nv-sound-row-sub">' + esc(item.artist) + '</div></div>' +
          '<button type="button" class="nv-sound-row-prev" title="Preview">▶</button>' +
          '<button type="button" class="nv-sound-row-use">Use</button>';
        row.querySelector('.nv-sound-row-prev').onclick = () => {
          stopSoundPreview();
          try { _soundPreviewAudio = new Audio(item.url); _soundPreviewAudio.play().catch(() => {}); } catch (e) {}
        };
        row.querySelector('.nv-sound-row-use').onclick = () => {
          stopSoundPreview();
          state.pendingSound = item;
          syncSoundComposerUI();
          const drawer = el('nvSoundDrawer');
          if (drawer) drawer.style.display = 'none';
        };
        box.appendChild(row);
      });
    }).catch(() => {
      box.innerHTML = '<div class="nv-sound-empty">Search failed. Check your connection.</div>';
    });
  }

  window.nexaVideosOpenSearch = openSearch;
  window.nexaVideosToggleSoundPicker = toggleSoundPicker;
  window.nexaVideosSetSoundTab = setSoundTab;
  window.nexaVideosSearchSound = searchSound;
  window.nexaVideosClearSound = clearSound;
  window.nexaVideosUploadSound = uploadSound;
  window.nexaVideosCloseSearch = closeSearch;
  window.nexaVideosSearchBackdrop = searchBackdrop;
  window.nexaVideosSearchInput = searchInput;
  window.nexaVideosSearchClear = searchClear;
  window.nexaVideosSearchTab = searchTab;
  window.nexaVideosOpenSearchHit = openSearchHit;
  window.nexaVideosSearchTag = searchTag;
  window.nexaVideosOpenHandle = openHandle;
  window.nexaVideosOpenHandleUid = openHandleUid;
})();
