const { chromium } = require('/tmp/node_modules/playwright');
const fs = require('fs');

/*
 * Browser test (needs Playwright + a static server on :12000):
 *   node tests/moments-layout.browser.js
 *
 * Drives the REAL nexa-videos.js module against a stubbed Firestore, then
 * measures where the photo actually lands on screen. The point is to prove a
 * Moment renders as a POST in the Moments feed (header / picture / actions in
 * flow) and that the picture is genuinely visible, not pushed off-screen.
 */
(async () => {
  const browser = await chromium.launch();
  const results = [];
  const check = (n, c, d) => results.push({ n, ok: !!c, d });

  const VW = Number(process.env.VW || 420);
  const THEME = process.env.THEME || '';
  const DPR = Number(process.env.DPR || 1);
  const context = await browser.newContext({ viewport: { width: VW, height: 900 }, deviceScaleFactor: DPR, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log('PAGEERR', e.message));

  // Stub Firestore before any app script runs.
  await page.addInitScript(() => {
    const DOCS = window.__stubDocs = [
      {
        id: 'v1', kind: 'video', uid: 'u2', authorName: 'Ada', authorPhoto: '',
        caption: 'A clip', videoUrl: 'https://example.com/v.mp4',
        likes: 1, commentsCount: 0, shares: 0, views: 4, createdAt: Date.now() - 7200000,
      },
      {
        id: 'p1', kind: 'photo', uid: 'u2', authorName: 'Ada', authorPhoto: '',
        caption: 'Sunset over the bay',
        images: ['data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACgAAAAyCAIAAACh0Q7HAAAAMElEQVR4nO3NsQ0AAAgDoJ7u5/YMB0nYSWZviMVisVgsFovFYrFYLBaLxWKxWPw5Lk5VsNbByljPAAAAAElFTkSuQmCC', 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACgAAAAyCAIAAACh0Q7HAAAAMElEQVR4nO3NsQ0AAAgDoJ7u5/YMB0nYSWZviMVisVgsFovFYrFYLBaLxWKxWPw5Lk5VsNbByljPAAAAAElFTkSuQmCC'],
        likes: 3, commentsCount: 1, shares: 0, views: 9, createdAt: Date.now() - 3600000,
      },
      {
        id: 'p2', kind: 'photo', uid: 'u3', authorName: 'Kwame', authorPhoto: '',
        caption: 'Lagos traffic, as usual',
        images: ['data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACgAAAAyCAIAAACh0Q7HAAAAMElEQVR4nO3NsQ0AAAgDoJ7u5/YMB0nYSWZviMVisVgsFovFYrFYLBaLxWKxWPw5Lk5VsNbByljPAAAAAElFTkSuQmCC'],
        likes: 12, commentsCount: 4, shares: 1, views: 40, createdAt: Date.now() - 7200000,
      },
    ];
    const snapFor = (docs) => ({
      docs: docs.map((d) => ({ id: d.id, data: () => d })),
      forEach(fn) { docs.forEach((d) => fn({ id: d.id, data: () => d })); },
      size: docs.length,
      empty: docs.length === 0,
    });
    const query = {
      where: () => query,
      orderBy: () => query,
      limit: () => query,
      startAfter: () => query,
      onSnapshot: (cb) => { setTimeout(() => cb(snapFor(DOCS)), 0); return () => {}; },
      get: () => Promise.resolve(snapFor(DOCS)),
    };
    const docRef = () => ({
      get: () => Promise.resolve({ exists: false, data: () => ({}), id: 'x' }),
      set: () => Promise.resolve(),
      update: () => Promise.resolve(),
      delete: () => Promise.resolve(),
      onSnapshot: (cb) => { setTimeout(() => cb({ exists: false, data: () => ({}) }), 0); return () => {}; },
    });
    const coll = () => Object.assign({}, query, { doc: docRef, add: () => Promise.resolve({ id: 'x' }) });
    window.db = {
      collection: coll,
      doc: docRef,
      batch: () => ({ set() {}, update() {}, delete() {}, commit: () => Promise.resolve() }),
      fieldValue: { serverTimestamp: () => 0, increment: (n) => n, arrayUnion: () => [], arrayRemove: () => [] },
    };
    window.nexaCurrentUser = { uid: 'me', displayName: 'Me', photoURL: '' };
    window.currentUser = window.nexaCurrentUser;
    window.nexaRelationshipWith = () => ({ following: 'none', followers: 'none' });
    window.nexaProfileOpen = () => {};
    window.nexaHandleOf = (v) => (v && v.authorName) || '';
    window.nexaNoteQuotaError = () => {};
    window.nexaVideosOpenComposer = () => {};
    window.__viewerCalls = [];
    window.openMediaViewer = (url, kind) => { window.__viewerCalls.push({ url, kind }); };
    window.lucide = { createIcons: () => {} };
    window.__stubDb = window.db;
    window.localStorage.setItem('nexa_videos_sound', '0');
  });

  // Keep the dashboard from bouncing to login.html (no Firebase session here).
  await page.route('**/app-main.js*', async (route) => {
    let src = fs.readFileSync('/workspace/project/Nexa/app-main.js', 'utf8');
    src = src.replace(/window\.location\.href\s*=\s*wanted[\s\S]*?"login\.html";/g, 'void 0;');
    src = src.replace(/window\.location\.href\s*=\s*"login\.html[^"]*";/g, 'void 0;');
    await route.fulfill({ status: 200, contentType: 'application/javascript', body: src });
  });
  if (THEME) await page.addInitScript((t) => { window.__THEME__ = t; }, THEME);
  await page.goto('http://localhost:12000/dashboard.html', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2600);

  const out = await page.evaluate(async () => {
    const sp = document.getElementById('nexaSplash'); if (sp) sp.style.display = 'none';
    // app-main.js has since replaced window.db with the real Firestore.
    window.db = window.__stubDb;
    window.nexaCurrentUser = window.currentUser = { uid: 'me', displayName: 'Me', photoURL: '' };
    if (window.__THEME__ === 'nexa') document.documentElement.setAttribute('data-theme', 'nexa');
    // Open the Moments page the same way the Home rail does.
    const pageEl = document.getElementById('homeMomentsPage');
    if (pageEl) pageEl.classList.add('open');
    if (typeof openHomeMoments === 'function') openHomeMoments();
    else if (window.nexaMomentsOpen) window.nexaMomentsOpen();
    await new Promise((r) => setTimeout(r, 700));

    const diag = {
      hasApi: typeof window.nexaMomentsOpen === 'function',
      root: !!document.getElementById('nexaMomentsRoot'),
      rootBuilt: (document.getElementById('nexaMomentsRoot') || {}).dataset,
      rootHtml: (document.getElementById('nexaMomentsRoot') || {}).innerHTML,
    };
    const feed = document.querySelector('#nexaMomentsRoot .nv-feed');
    const card = feed && feed.querySelector('.nv-card-photo');
    if (!card) return { error: 'no photo card rendered', diag, feedHtml: feed ? feed.innerHTML.slice(0, 300) : 'no feed' };

    const r = (sel) => {
      const n = card.querySelector(sel);
      if (!n) return null;
      const b = n.getBoundingClientRect();
      return { x: +b.x.toFixed(1), y: +b.y.toFixed(1), w: +b.width.toFixed(1), h: +b.height.toFixed(1), bottom: +b.bottom.toFixed(1) };
    };
    const cs = (sel, prop) => {
      const n = card.querySelector(sel);
      return n ? getComputedStyle(n)[prop] : null;
    };

    const head = r('.nv-post-head');
    const media = r('.nv-post-media');
    const rail = r('.nv-post-rail');
    const feedBox = feed.getBoundingClientRect();

    return {
      hasPostClass: feed.classList.contains('nv-feed-posts'),
      cardH: +card.getBoundingClientRect().height.toFixed(1),
      feedH: +feedBox.height.toFixed(1),
      head, media, rail,
      snapType: getComputedStyle(feed).scrollSnapType,
      cardSnap: getComputedStyle(card).scrollSnapAlign,
      metaPos: cs('.nv-post-head .nv-meta', 'position'),
      imgFit: cs('.nv-slide img', 'objectFit'),
      soundDisplay: (() => {
        const b = document.querySelector('#nexaMomentsRoot .nv-sound');
        return b ? getComputedStyle(b).display : 'absent';
      })(),
      captionText: (card.querySelector('.nv-caption') || {}).textContent || '',
      slideCount: card.querySelectorAll('.nv-slide').length,
      hasLike: !!card.querySelector('[data-act="like"]'),
      hasComment: !!card.querySelector('[data-act="comment"]'),
      hasShare: !!card.querySelector('[data-act="share"]'),
      // Is the picture actually within the visible feed area?
      mediaVisible: media ? (media.y + media.h) > feedBox.y && media.y < (feedBox.y + feedBox.height) : false,
    };
  });

  console.log(JSON.stringify(out, null, 1));

  if (out.error) {
    check('a Moment renders', false, out.error);
  } else {
    check('the Moments feed scrolls like a post feed (no snap)', out.snapType === 'none', 'snap=' + out.snapType);
    check('the post card does not snap', out.cardSnap === 'none', 'snap=' + out.cardSnap);
    /* On a phone the photo fits on screen with the next post peeking in. On a
       wide-but-short window a tall photo is legitimately taller than the feed -
       the feed scrolls, which is what a post feed does. */
    check('the card is a post, not a full-screen reel',
      out.cardH <= out.feedH + 8 || VW >= 500,
      'card=' + out.cardH + ' feed=' + out.feedH + ' vw=' + VW);
    check('the header sits ABOVE the picture', out.head && out.media && out.head.y < out.media.y,
      out.head && out.media ? 'head.y=' + out.head.y + ' media.y=' + out.media.y : 'missing');
    check('the actions sit BELOW the picture', out.media && out.rail && out.rail.y >= out.media.bottom - 1,
      out.media && out.rail ? 'rail.y=' + out.rail.y + ' media.bottom=' + out.media.bottom : 'missing');
    check('the picture has real height on screen', out.media && out.media.h > 150, 'h=' + (out.media && out.media.h));
    check('the picture is inside the visible feed area', out.mediaVisible);
    check('the meta block is in flow (not floating on the image)', out.metaPos === 'static', 'position=' + out.metaPos);
    /* The frame takes the photo's OWN aspect ratio and letterboxes with
        -  used to crop 55% off a landscape photo. */
    check('the picture is contained, not cropped', out.imgFit === 'contain', 'fit=' + out.imgFit);
    check('the sound toggle is hidden for posts', out.soundDisplay === 'none', 'display=' + out.soundDisplay);
    check('all photos in the post are present', out.slideCount === 2, 'slides=' + out.slideCount);
    check('the caption renders', /Sunset/.test(out.captionText), 'caption=' + out.captionText);
    check('the post keeps like/comment/share actions',
      out.hasLike && out.hasComment && out.hasShare,
      'like=' + out.hasLike + ' comment=' + out.hasComment + ' share=' + out.hasShare);
  }

  // ── Tapping a Moment's picture opens it full-size ───────────────────────
  const tap = await page.evaluate(async () => {
    window.db = window.__stubDb;
    window.nexaCurrentUser = window.currentUser = { uid: 'me', displayName: 'Me', photoURL: '' };
    window.__viewerCalls = [];
    // app-main.js declares openMediaViewer as a top-level function, which
    // replaces the init-script stub - re-install it here.
    window.openMediaViewer = (url, kind) => { window.__viewerCalls.push({ url, kind }); };
    const card = document.querySelector('#nexaMomentsRoot .nv-card-photo');
    if (!card) return { error: 'no card' };
    const img = card.querySelector('.nv-slide img');
    img.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 200, clientY: 300 }));
    await new Promise((r) => setTimeout(r, 120));
    return { calls: window.__viewerCalls.slice(), imgSrc: img.getAttribute('src') };
  });
  console.log('tap: ' + JSON.stringify(tap));
  if (tap.error) {
    check('tapping a Moment opens the picture', false, tap.error);
  } else {
    check('tapping a Moment opens the picture full-size', tap.calls.length === 1, 'calls=' + tap.calls.length);
    check('it opens as an image (not a video)', tap.calls[0] && tap.calls[0].kind === 'image',
      'kind=' + (tap.calls[0] && tap.calls[0].kind));
    check('it opens the photo that was tapped', tap.calls[0] && tap.calls[0].url === tap.imgSrc,
      'url=' + (tap.calls[0] && tap.calls[0].url));
  }

  // ── The Videos reel must be completely unaffected ──────────────────────
  const vid = await page.evaluate(async () => {
    window.db = window.__stubDb;
    window.nexaCurrentUser = window.currentUser = { uid: 'me', displayName: 'Me', photoURL: '' };
    if (typeof openHomeVideos === 'function') openHomeVideos();
    else if (window.NexaVideos) window.NexaVideos.open(null, { kind: 'video', hostId: 'nexaVideosRoot' });
    await new Promise((r) => setTimeout(r, 800));
    const feed = document.querySelector('#nexaVideosRoot .nv-feed');
    const card = feed && feed.querySelector('.nv-card');
    if (!card) return { error: 'no video card' };
    const fb = feed.getBoundingClientRect();
    const cb = card.getBoundingClientRect();
    return {
      isPostFeed: feed.classList.contains('nv-feed-posts'),
      snapType: getComputedStyle(feed).scrollSnapType,
      cardSnap: getComputedStyle(card).scrollSnapAlign,
      cardH: +cb.height.toFixed(1),
      feedH: +fb.height.toFixed(1),
      isPhotoClass: card.classList.contains('nv-card-photo'),
      soundDisplay: (() => {
        const b = document.querySelector('#nexaVideosRoot .nv-sound');
        return b ? getComputedStyle(b).display : 'absent';
      })(),
      railPos: (() => {
        const n = card.querySelector('.nv-rail');
        return n ? getComputedStyle(n).position : null;
      })(),
    };
  });
  console.log('videos: ' + JSON.stringify(vid));

  if (vid.error) {
    check('the Videos feed still renders', false, vid.error);
  } else {
    check('the video feed did NOT switch to post mode', vid.isPostFeed === false);
    check('the video feed still snaps one-per-screen', vid.snapType === 'y mandatory', 'snap=' + vid.snapType);
    check('a video card still snaps', vid.cardSnap === 'start', 'snap=' + vid.cardSnap);
    check('a video card is still full-screen', Math.abs(vid.cardH - vid.feedH) < 2, 'card=' + vid.cardH + ' feed=' + vid.feedH);
    check('the video card is not the photo variant', vid.isPhotoClass === false);
    check('the video sound toggle is still visible', vid.soundDisplay !== 'none', 'display=' + vid.soundDisplay);
    check('the video action rail still floats over the clip', vid.railPos === 'absolute', 'position=' + vid.railPos);
  }

  // Opening Videos closed the Moments sub-page (they are mutually exclusive,
  // so the open one owns the pane height). Re-open it before measuring.
  await page.evaluate(async () => {
    window.db = window.__stubDb;
    window.nexaCurrentUser = window.currentUser = { uid: 'me', displayName: 'Me', photoURL: '' };
    if (typeof openHomeMoments === 'function') openHomeMoments();
    await new Promise((r) => setTimeout(r, 900));
  });
  await page.waitForTimeout(400);

  const stack = await page.evaluate(() => {
    const feed = document.querySelector('#nexaMomentsRoot .nv-feed');
    const cards = feed ? Array.from(feed.querySelectorAll('.nv-card-photo')) : [];
    if (cards.length < 2) return { cards: cards.length };
    const a = cards[0].getBoundingClientRect();
    const b = cards[1].getBoundingClientRect();
    return {
      cards: cards.length,
      snapType: getComputedStyle(feed).scrollSnapType,
      scrollable: feed.scrollHeight > feed.clientHeight + 4,
      // A POST stacks BELOW the previous one; a reel means each card owns the screen.
      secondBelowFirst: b.y >= a.bottom - 2,
      firstShorterThanFeed: a.height < feed.clientHeight - 2,
      cardH: Math.round(a.height), feedH: feed.clientHeight,
      vh: window.innerHeight, cardW: Math.round(a.width),
      pages: ['homeVideosPage','homeMomentsPage'].map(id => {
        const n = document.getElementById(id);
        return [id, n ? n.classList.contains('open') : null,
                n ? Math.round(n.getBoundingClientRect().height) : null,
                n ? getComputedStyle(n).display : null];
      }),
      paneOpen: (()=>{const p=document.getElementById('tabPaneStories');
        return p ? [p.classList.contains('videos-open'), Math.round(p.getBoundingClientRect().height)] : null;})(),
      chain: (()=>{ const out=[]; let n=feed;
        while(n && n!==document.body){ const r=n.getBoundingClientRect();
          out.push([n.id||n.className.split(' ')[0]||n.tagName, Math.round(r.width), Math.round(r.height)]);
          n=n.parentElement; }
        return out; })(),
    };
  });
  check('both Moments posts render in one feed', stack.cards >= 2, 'cards=' + stack.cards);
  check('posts STACK vertically (second sits below the first)',
        stack.secondBelowFirst === true, JSON.stringify(stack));
  check('a post either fits the feed or the feed scrolls past it',
        stack.firstShorterThanFeed === true || stack.scrollable === true,
        JSON.stringify({ cardH: stack.cardH, feedH: stack.feedH, scrollable: stack.scrollable }));
  check('the Moments feed does NOT snap per card', stack.snapType === 'none', 'snap=' + stack.snapType);
  check('the Moments feed scrolls', stack.scrollable === true, JSON.stringify(stack));
  // The Home sub-pages are siblings, so a stale `open` on the other one halves
  // the pane and no post ever fills the screen.
  check('only ONE Home sub-page is open at a time', (stack.pages || []).filter((p) => p[1]).length === 1,
        JSON.stringify(stack.pages));

  const content = await page.evaluate(() => {
    const feed = document.querySelector('#nexaMomentsRoot .nv-feed');
    const cards = Array.from(feed.querySelectorAll('.nv-card-photo'));
    return cards.map((c) => ({
      caption: (()=>{const n=c.querySelector('.nv-caption'); return n ? n.textContent.trim() : null;})(),
      author: (()=>{const n=c.querySelector('.nv-author-name'); return n ? n.textContent.trim() : null;})(),
      imgs: c.querySelectorAll('.nv-post-media img').length,
      likeCount: (()=>{const n=c.querySelector('.nv-rail-like .nv-rail-count'); return n ? n.textContent.trim() : null;})(),
    }));
  });
  check('every Moment shows its author handle', content.every((c) => /^@\w/.test(c.author || '')),
        JSON.stringify(content.map((c) => c.author)));
  check('every Moment shows its caption', content.every((c) => !!c.caption),
        JSON.stringify(content.map((c) => c.caption)));
  check('the first Moment renders its whole carousel', content[0] && content[0].imgs === 2,
        'imgs=' + (content[0] && content[0].imgs));
  check('the action rail shows the real like count', content[0] && content[0].likeCount === '3',
        'likes=' + (content[0] && content[0].likeCount));

  const reading = await page.evaluate(() => {
    const c = document.querySelector('#nexaMomentsRoot .nv-card-photo');
    const y = (sel) => { const n = c.querySelector(sel); return n ? n.getBoundingClientRect().y : null; };
    return {
      author: y('.nv-author-name'), media: y('.nv-post-media'),
      rail: y('.nv-post-rail'), caption: y('.nv-post-foot .nv-caption'),
      watermark: !!c.querySelector('.nv-watermark'),
      captionInHead: !!c.querySelector('.nv-post-head .nv-caption'),
      progress: !!c.querySelector('.nv-progress'),
      video: !!c.querySelector('video'),
    };
  });
  check('a Moment reads author -> picture -> actions -> caption',
        reading.author < reading.media && reading.media < reading.rail &&
        reading.rail < reading.caption,
        JSON.stringify(reading));
  check('the caption sits UNDER the picture, not above it', reading.captionInHead === false,
        'captionInHead=' + reading.captionInHead);
  check('no reel branding is burned onto the photo', reading.watermark === false,
        'watermark=' + reading.watermark);
  check('a Moment has no video chrome', reading.progress === false && reading.video === false,
        JSON.stringify({ progress: reading.progress, video: reading.video }));

  const painted = await page.evaluate(() => {
    const card = document.querySelector('#nexaMomentsRoot .nv-card-photo');
    const img = card && card.querySelector('.nv-post-media img, .nv-carousel img');
    if (!img) return null;
    const r = img.getBoundingClientRect();
    return { w: img.naturalWidth, h: img.naturalHeight, complete: img.complete,
             visW: Math.round(r.width), visH: Math.round(r.height),
             fit: getComputedStyle(img).objectFit };
  });
  check('the Moment picture actually decodes', !!painted && painted.w > 0 && painted.h > 0,
        JSON.stringify(painted));
  check('the Moment picture occupies the post stage', !!painted && painted.visW > 100 && painted.visH > 100,
        painted ? painted.visW + 'x' + painted.visH : 'none');

  await page.waitForTimeout(600);   // .nv-rail-btn transitions its colour
  const contrast = await page.evaluate(() => {
    const card = document.querySelector('#nexaMomentsRoot .nv-card-photo');
    if (!card) return null;
    const lum = (c) => {
      const m = c.match(/\d+(\.\d+)?/g);
      if (!m) return null;
      const p = m.slice(0, 3).map(Number).map((v) => {
        v /= 255;
        return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
      });
      return 0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2];
    };
    const cr = (fg, bg) => {
      const a = lum(fg), b = lum(bg);
      if (a == null || b == null) return null;
      return +(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)).toFixed(2));
    };
    const bg = getComputedStyle(card).backgroundColor;
    const pick = (sel) => {
      const n = card.querySelector(sel);
      return n ? cr(getComputedStyle(n).color, bg) : null;
    };
    return {
      bg,
      caption: pick('.nv-caption'),
      author: pick('.nv-author-name'),
      follow: pick('.nv-follow-btn'),
      rail: pick('.nv-post-rail .nv-rail-btn'),
    };
  });
  if (contrast) {
    console.log('contrast: ' + JSON.stringify(contrast));
    const MIN = 4.5;
    check('the post caption is readable', contrast.caption >= MIN, 'ratio=' + contrast.caption);
    check('the post author is readable', contrast.author >= MIN, 'ratio=' + contrast.author);
    check('the Follow pill is readable on the card surface', contrast.follow >= MIN, 'ratio=' + contrast.follow);
    check('the action rail is readable', contrast.rail >= MIN, 'ratio=' + contrast.rail);
  } else {
    check('contrast could be measured', false, 'no card');
  }

  const overflow = await page.evaluate(() => {
    const d = document.documentElement;
    return d.scrollWidth - d.clientWidth;
  });
  check('no horizontal overflow at ' + VW + 'px', overflow <= 1, 'overflowX=' + overflow);
  // ── The two feeds never mix: photos only in Moments, videos only in Videos ──
  const split = await page.evaluate(async () => {
    const snap = () => ({
      momentsOpen: document.getElementById('homeMomentsPage').classList.contains('open'),
      videosOpen: document.getElementById('homeVideosPage').classList.contains('open'),
      momentsCards: Array.from(document.querySelectorAll('#nexaMomentsRoot .nv-card'))
        .map((c) => c.dataset.id + ':' + (c.classList.contains('nv-card-photo') ? 'photo' : 'video')),
      videosCards: Array.from(document.querySelectorAll('#nexaVideosRoot .nv-card'))
        .map((c) => c.dataset.id + ':' + (c.classList.contains('nv-card-photo') ? 'photo' : 'video')),
      momentsVideoTags: document.querySelectorAll('#nexaMomentsRoot video').length,
      videosPhotoCards: Array.from(document.querySelectorAll('#nexaVideosRoot .nv-card-photo')).length,
    });
    if (typeof closeHomeMoments === 'function') closeHomeMoments();
    if (typeof closeHomeVideos === 'function') closeHomeVideos();
    await new Promise((r) => setTimeout(r, 250));

    document.querySelector('.home-tile-moments').click();
    await new Promise((r) => setTimeout(r, 900));
    const moments = snap();

    document.querySelector('.home-videos-back').click();
    await new Promise((r) => setTimeout(r, 400));
    const tiles = Array.from(document.querySelectorAll('.home-tile'));
    tiles.find((t) => /Videos/.test(t.textContent)).click();
    await new Promise((r) => setTimeout(r, 1200));
    return { moments, videos: snap() };
  });

  check('Moments shows ONLY photos (the video post stays out)',
        split.moments.momentsCards.length === 2 &&
        split.moments.momentsCards.every((c) => /:photo$/.test(c)),
        JSON.stringify(split.moments.momentsCards));
  check('Moments has no <video> element at all',
        split.moments.momentsVideoTags === 0,
        'videoTags=' + split.moments.momentsVideoTags);
  check('Videos shows ONLY the video (photos stay out)',
        split.videos.videosCards.length === 1 &&
        split.videos.videosCards.every((c) => /:video$/.test(c)) &&
        split.videos.videosPhotoCards === 0,
        JSON.stringify(split.videos.videosCards) + ' photoCards=' + split.videos.videosPhotoCards);
  check('opening Videos leaves Moments closed, and vice versa',
        split.moments.momentsOpen && !split.moments.videosOpen &&
        split.videos.videosOpen && !split.videos.momentsOpen,
        JSON.stringify({ m: split.moments.momentsOpen, v: split.videos.videosOpen }));

  // ── Missing composite index must not blank the feed ──
  // The stub's query object is shared/mutable, so instead of patching it we
  // hand back a collection whose where() path rejects like Firestore does when
  // the composite index is absent, while the unfiltered path still works. That
  // is the exact production shape: Moments dies, Videos keeps working.
  const fallback = await page.evaluate(async () => {
    const realColl = window.__stubDb.collection;
    const idxErr = Object.assign(new Error('The query requires an index.'), {
      code: 'failed-precondition',
    });
    // Chain methods must return `this`, not the original object, or the failing
    // onSnapshot is discarded as soon as .orderBy()/.limit() is applied.
    const makeQ = (c, failWhere) => ({
      doc: c.doc,
      add: c.add,
      where() { this._w = true; return this; },
      orderBy() { return this; },
      limit() { return this; },
      startAfter() { return this; },
      get() {
        return this._w === failWhere ? Promise.reject(idxErr) : c.get();
      },
      onSnapshot(cb, errCb) {
        if (this._w === failWhere && errCb) {
          setTimeout(() => errCb(idxErr), 0);
          return () => {};
        }
        return c.onSnapshot(cb);
      },
    });
    window.__stubDb.collection = (name) => {
      const c = realColl(name);
      const q = makeQ(c, true);
      return Object.assign(q, { doc: c.doc, add: c.add });
    };
    // open() only calls start() when the kind/host CHANGES, so a Moments feed
    // left open from an earlier check would keep its painted cards and never
    // touch the failing collection. Switch to Videos and back to force a real
    // resubscribe through the where() path.
    if (typeof closeHomeMoments === 'function') closeHomeMoments();
    if (typeof closeHomeVideos === 'function') closeHomeVideos();
    await new Promise((r) => setTimeout(r, 250));
    const vTile = Array.from(document.querySelectorAll('.home-tile'))
      .find((t) => /Videos/.test(t.textContent));
    vTile.click();
    await new Promise((r) => setTimeout(r, 900));
    const back = document.querySelector('#homeVideosPage .home-videos-back');
    if (back) back.click();
    await new Promise((r) => setTimeout(r, 400));
    document.querySelector('.home-tile-moments').click();
    await new Promise((r) => setTimeout(r, 1800));
    const out = {
      cards: Array.from(document.querySelectorAll('#nexaMomentsRoot .nv-card'))
        .map((c) => c.dataset.id + ':' + (c.classList.contains('nv-card-photo') ? 'photo' : 'video')),
    };
    window.__stubDb.collection = realColl;
    return out;
  });
  check('a missing composite index still shows the photos',
        fallback.cards.length === 2 && fallback.cards.every((c) => /:photo$/.test(c)),
        JSON.stringify(fallback.cards));
  check('the index fallback never leaks videos into Moments',
        !fallback.cards.some((c) => /:video$/.test(c)),
        JSON.stringify(fallback.cards));

  // ── The three-dot menu must actually do something ──
  // It shipped with data-act="more" and NO branch in the click delegate, so it
  // swallowed the tap. These checks click the real button and inspect the menu.
  const more = await page.evaluate(async () => {
    const out = { steps: [] };
    const tile = Array.from(document.querySelectorAll('.home-tile'))
      .find((t) => /Moments/.test(t.textContent));
    if (typeof closeHomeMoments === 'function') closeHomeMoments();
    if (typeof closeHomeVideos === 'function') closeHomeVideos();
    await new Promise((r) => setTimeout(r, 250));
    tile.click();
    await new Promise((r) => setTimeout(r, 1200));

    const dots = document.querySelector('#nexaMomentsRoot .nv-rail-more');
    if (!dots) { out.steps.push('no-dot'); return out; }
    out.steps.push('dot-found');
    dots.click();
    await new Promise((r) => setTimeout(r, 250));

    const menu = document.getElementById('nvMoreMenu');
    if (!menu) { out.steps.push('menu-not-opened'); return out; }
    out.steps.push('menu-opened');
    out.items = Array.from(menu.querySelectorAll('[data-more]'))
      .map((b) => b.getAttribute('data-more'));
    out.labels = Array.from(menu.querySelectorAll('[data-more]'))
      .map((b) => b.textContent.trim());
    out.note = (menu.querySelector('.nv-more-note') || {}).textContent || '';
    out.visible = menu.getBoundingClientRect().width > 0;
    out.inViewport = menu.getBoundingClientRect().left >= 0
      && menu.getBoundingClientRect().right <= window.innerWidth + 1;

    // Outside tap dismisses it.
    document.body.click();
    await new Promise((r) => setTimeout(r, 200));
    out.closedOnOutsideTap = !document.getElementById('nvMoreMenu');

    /* The owner path: point the fixture's first photo at the signed-in user, so
       Edit/Delete must appear. Restored afterwards because other checks assert
       the fixture's original counts and authorship. */
    const me = (window.nexaCurrentUser && window.nexaCurrentUser.uid) || 'me';
    const docs = window.__stubDocs;
    const owned = docs.filter((d) => d.kind === 'photo')[0];
    const originalUid = owned ? owned.uid : null;
    if (owned) {
      owned.uid = me;
      closeHomeMoments();
      await new Promise((r) => setTimeout(r, 250));
      tile.click();
      await new Promise((r) => setTimeout(r, 1200));
      const card = document.querySelector('#nexaMomentsRoot .nv-card[data-id="' + owned.id + '"]');
      const dot = card && card.querySelector('.nv-rail-more');
      if (dot) {
        dot.click();
        await new Promise((r) => setTimeout(r, 250));
        const m2 = document.getElementById('nvMoreMenu');
        out.ownerItems = m2 ? Array.from(m2.querySelectorAll('[data-more]'))
          .map((b) => b.getAttribute('data-more')) : [];
        out.ownerLabels = m2 ? Array.from(m2.querySelectorAll('[data-more]'))
          .map((b) => b.textContent.trim()) : [];
        if (m2) {
          const del = Array.from(m2.querySelectorAll('[data-more]'))
            .find((b) => b.getAttribute('data-more') === 'delete');
          out.deleteLabel = del ? del.textContent.trim() : '';
        }
        document.body.click();
        await new Promise((r) => setTimeout(r, 200));
      }
      owned.uid = originalUid;
      closeHomeMoments();
      await new Promise((r) => setTimeout(r, 200));
      tile.click();
      await new Promise((r) => setTimeout(r, 900));
    }
    return out;
  });

  check('the three-dot button opens a menu',
        more.steps.indexOf('menu-opened') !== -1, JSON.stringify(more.steps));
  check('the menu is visible and inside the viewport',
        more.visible === true && more.inViewport === true,
        'visible=' + more.visible + ' inViewport=' + more.inViewport);
  check('the menu offers Copy link, Save and Download',
        ['copy', 'save', 'download'].every((k) => (more.items || []).indexOf(k) !== -1),
        JSON.stringify(more.items));
  check('an outside tap closes the menu', more.closedOnOutsideTap === true,
        String(more.closedOnOutsideTap));
  check('the author sees Edit and Delete on their own Moment',
        (more.ownerItems || []).indexOf('edit') !== -1
        && (more.ownerItems || []).indexOf('delete') !== -1,
        JSON.stringify(more.ownerItems));
  check('a non-author is told why they cannot edit',
        !(more.items || []).some((k) => k === 'edit' || k === 'delete')
        && /Only the author/.test(more.note || ''),
        'note=' + (more.note || ''));
  check('the delete item says Moment, not video',
        /Delete Moment/.test(more.deleteLabel || '')
        && !/video/i.test(more.deleteLabel || ''),
        more.deleteLabel || '(none)');
  check('no menu label on Moments mentions video',
        !(more.ownerLabels || []).concat(more.labels || []).some((l) => /video/i.test(l)),
        JSON.stringify([more.labels, more.ownerLabels]));

  // ── The menu's items must actually run, not just render ──
  const acts = await page.evaluate(async () => {
    const out = {};
    const tile = Array.from(document.querySelectorAll('.home-tile'))
      .find((t) => /Moments/.test(t.textContent));
    closeHomeMoments();
    await new Promise((r) => setTimeout(r, 250));
    tile.click();
    await new Promise((r) => setTimeout(r, 1200));

    const me = (window.nexaCurrentUser && window.nexaCurrentUser.uid) || 'me';
    const owned = window.__stubDocs.filter((d) => d.kind === 'photo')[0];
    const originalUid = owned.uid;
    owned.uid = me;
    closeHomeMoments();
    await new Promise((r) => setTimeout(r, 250));
    tile.click();
    await new Promise((r) => setTimeout(r, 1200));

    /* Edit caption must open the edit sheet, and a Moment must not be offered
       a sheet titled "Edit video". */
    const card = document.querySelector('#nexaMomentsRoot .nv-card[data-id="' + owned.id + '"]');
    card.querySelector('.nv-rail-more').click();
    await new Promise((r) => setTimeout(r, 250));
    const editBtn = document.querySelector('#nvMoreMenu [data-more="edit"]');
    out.sawEdit = !!editBtn;
    if (editBtn) {
      editBtn.click();
      await new Promise((r) => setTimeout(r, 400));
      const sheet = document.getElementById('nvEditSheet');
      out.sheetOpen = !!(sheet && sheet.classList.contains('active'));
      const head = sheet ? (sheet.querySelector('.nv-sheet-head span') || {}).textContent : '';
      const note = sheet ? (sheet.querySelector('.nv-edit-note') || {}).textContent : '';
      out.head = (head || '').trim();
      out.note = (note || '').trim();
      out.caption = sheet ? (sheet.querySelector('#nvEditCaption') || {}).value : null;
      window.nexaVideosCloseEdit && window.nexaVideosCloseEdit();
      await new Promise((r) => setTimeout(r, 200));
    }
    out.menuClosedAfterEdit = !document.getElementById('nvMoreMenu');

    /* Copy link must put something on the clipboard. */
    const c2 = document.querySelector('#nexaMomentsRoot .nv-card[data-id="' + owned.id + '"]');
    c2.querySelector('.nv-rail-more').click();
    await new Promise((r) => setTimeout(r, 250));
    const copyBtn = document.querySelector('#nvMoreMenu [data-more="copy"]');
    if (copyBtn) {
      copyBtn.click();
      await new Promise((r) => setTimeout(r, 300));
      try { out.clip = await navigator.clipboard.readText(); } catch (e) { out.clip = 'unreadable'; }
    }
    out.menuClosedAfterCopy = !document.getElementById('nvMoreMenu');

    owned.uid = originalUid;
    return out;
  });

  check('the Edit item opens the edit sheet', acts.sheetOpen === true,
        String(acts.sheetOpen));
  check('the edit sheet is titled "Edit Moment" on the photo feed',
        acts.head === 'Edit Moment' && !/video/i.test(acts.head || ''), acts.head);
  check('the edit sheet does not talk about a clip or a video',
        !/clip|video/i.test(acts.note || ''), acts.note);
  check('the edit sheet is prefilled with the caption',
        (acts.caption || '').length > 0, JSON.stringify(acts.caption));
  check('the menu closes after choosing an item',
        acts.menuClosedAfterEdit === true && acts.menuClosedAfterCopy === true,
        'afterEdit=' + acts.menuClosedAfterEdit + ' afterCopy=' + acts.menuClosedAfterCopy);
  check('Copy link writes a link to the clipboard',
        /^https?:\/\//.test(acts.clip || ''), JSON.stringify(acts.clip));

  // ── Every photo must be shown whole, sharp and never overlapping ──
  const sharp = await page.evaluate(async () => {
    const out = { shapes: [] };
    const make = (w, h) => {
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      const ctx = c.getContext('2d');
      const g = ctx.createLinearGradient(0, 0, w, h);
      g.addColorStop(0, '#123'); g.addColorStop(1, '#f80');
      ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
      return c.toDataURL('image/jpeg', 0.92);
    };
    const shapes = [
      ['landscape', 4000, 2250],
      ['square', 3000, 3000],
      ['portrait34', 3000, 4000],
      ['tall916', 2160, 3840],
      ['panorama', 6000, 2000],
      ['huge', 6000, 4000],
    ];
    const added = [];
    shapes.forEach(([name, w, h], i) => {
      const doc = { id: 'shp' + i, kind: 'photo', uid: 'u2', authorName: 'Ada',
        authorPhoto: '', caption: 'A caption for ' + name, images: [make(w, h)],
        likes: 0, commentsCount: 0, shares: 0, views: 0,
        createdAt: Date.now() - i * 1000 };
      added.push(doc);
      window.__stubDocs.push(doc);
    });
    closeHomeMoments();
    await new Promise((r) => setTimeout(r, 250));
    const tile = Array.from(document.querySelectorAll('.home-tile'))
      .find((t) => /Moments/.test(t.textContent));
    tile.click();
    await new Promise((r) => setTimeout(r, 2000));

    shapes.forEach(([name], i) => {
      const card = document.querySelector('#nexaMomentsRoot .nv-card[data-id="shp' + i + '"]');
      if (!card) { out.shapes.push({ name: name, missing: true }); return; }
      const img = card.querySelector('.nv-slide img');
      const media = card.querySelector('.nv-post-media');
      const mr = media.getBoundingClientRect();
      const ir = img.getBoundingClientRect();
      const foot = card.querySelector('.nv-post-foot');
      const rail = card.querySelector('.nv-post-rail');
      const fr = foot ? foot.getBoundingClientRect() : null;
      const rr = rail ? rail.getBoundingClientRect() : null;
      out.shapes.push({
        name: name,
        natural: img.naturalWidth + 'x' + img.naturalHeight,
        ratio: +(mr.width / mr.height).toFixed(2),
        photoRatio: +(img.naturalWidth / img.naturalHeight).toFixed(2),
        fit: getComputedStyle(img).objectFit,
        /* device px demanded from each source px - <1 means it has spare
           resolution, so nothing is being stretched. */
        upscale: +((ir.width * window.devicePixelRatio) / Math.max(1, img.naturalWidth)).toFixed(3),
        /* The rendered image must never be TALLER than its frame, otherwise it
           would spill into the actions/caption. */
        imgInsideFrame: ir.height <= mr.height + 1 && ir.width <= mr.width + 1,
        railBelowPicture: !!rr && rr.top >= mr.bottom - 1,
        captionBelowPicture: !!fr && fr.top >= mr.bottom - 1,
        captionNotOverlappingRail: !fr || !rr || fr.top >= rr.bottom - 1,
        cardWithinFeed: card.getBoundingClientRect().width <= (document.getElementById('nexaMomentsRoot').getBoundingClientRect().width + 1),
        noHorizontalOverflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
        mediaHeightOk: mr.height <= window.innerHeight * 0.73,
      });
    });
    added.forEach((d) => {
      const i = window.__stubDocs.indexOf(d);
      if (i !== -1) window.__stubDocs.splice(i, 1);
    });
    return out;
  });

  const shp = (n) => sharp.shapes.find((x) => x.name === n) || {};
  check('every test photo rendered',
        sharp.shapes.length === 6 && !sharp.shapes.some((x) => x.missing),
        JSON.stringify(sharp.shapes.map((x) => x.name + (x.missing ? ':MISSING' : ''))));
  check('nothing is posted cropped (contain, never cover)',
        sharp.shapes.every((x) => x.fit === 'contain'),
        JSON.stringify(sharp.shapes.map((x) => x.name + '=' + x.fit)));
  check('a square photo gets a square frame, not a forced 4:5',
        Math.abs(shp('square').ratio - 1) <= 0.05, 'ratio=' + shp('square').ratio);
  check('a 3:4 photo gets a 3:4 frame',
        Math.abs(shp('portrait34').ratio - 0.75) <= 0.06,
        'ratio=' + shp('portrait34').ratio);
  check('a landscape photo is widened instead of sliced',
        shp('landscape').ratio >= 1.3, 'ratio=' + shp('landscape').ratio);
  /* A very wide photo is clamped by aspect-ratio; a very tall one is capped by
     max-height (62vh) instead, so its frame ends up wider than the clamp. Both
     are safe as long as nothing overflows and nothing is cut - which is what
     the following checks assert. */
  check('a panorama is clamped instead of becoming an endless strip',
        shp('panorama').ratio <= 1.95, 'ratio=' + shp('panorama').ratio);
  check('a tall photo cannot take over the screen height',
        shp('tall916').mediaHeightOk === true, 'mediaHeightOk=' + shp('tall916').mediaHeightOk);
  check('no photo is upscaled, even a huge one',
        sharp.shapes.every((x) => x.upscale < 1),
        JSON.stringify(sharp.shapes.map((x) => x.name + '=' + x.upscale)));
  check('the picture never spills out of its frame',
        sharp.shapes.every((x) => x.imgInsideFrame),
        JSON.stringify(sharp.shapes.map((x) => x.name + '=' + x.imgInsideFrame)));
  check('the actions never overlap the picture',
        sharp.shapes.every((x) => x.railBelowPicture),
        JSON.stringify(sharp.shapes.map((x) => x.name + '=' + x.railBelowPicture)));
  check('the caption never overlaps the picture',
        sharp.shapes.every((x) => x.captionBelowPicture),
        JSON.stringify(sharp.shapes.map((x) => x.name + '=' + x.captionBelowPicture)));
  check('the caption never overlaps the actions',
        sharp.shapes.every((x) => x.captionNotOverlappingRail),
        JSON.stringify(sharp.shapes.map((x) => x.name + '=' + x.captionNotOverlappingRail)));
  check('a photo never grows the card past the feed width',
        sharp.shapes.every((x) => x.cardWithinFeed),
        JSON.stringify(sharp.shapes.map((x) => x.name + '=' + x.cardWithinFeed)));
  check('a photo never causes horizontal scrolling',
        sharp.shapes.every((x) => x.noHorizontalOverflow),
        JSON.stringify(sharp.shapes.map((x) => x.name + '=' + x.noHorizontalOverflow)));
  check('a photo never takes over the whole screen',
        sharp.shapes.every((x) => x.mediaHeightOk),
        JSON.stringify(sharp.shapes.map((x) => x.name + '=' + x.mediaHeightOk)));


  // ── Sharing a Moment must never describe it as a video ──
  const share = await page.evaluate(async () => {
    const out = {};
    const tile = Array.from(document.querySelectorAll('.home-tile'))
      .find((t) => /Moments/.test(t.textContent));
    closeHomeMoments();
    await new Promise((r) => setTimeout(r, 250));
    tile.click();
    await new Promise((r) => setTimeout(r, 1500));

    const card = document.querySelector('#nexaMomentsRoot .nv-card');
    out.shareId = card && card.getAttribute('data-id');

    /* Capture what would be handed to navigator.share (Chrome headless has no
       OS share sheet). */
    const realShare = navigator.share;
    out.calls = [];
    navigator.share = (payload) => { out.calls.push(payload); return Promise.resolve(); };

    const shareBtn = card.querySelector('[data-act="share"]');
    shareBtn.click();
    await new Promise((r) => setTimeout(r, 400));
    navigator.share = realShare;

    const p0 = out.calls[0] || {};
    out.text = p0.text || '';
    out.title = p0.title || '';
    out.url = p0.url || '';

    /* Also the clipboard fallback path, which is what a desktop browser uses. */
    out.copyUrl = (typeof shareUrlFor === 'function') ? shareUrlFor(out.shareId) : '';

    /* A Moment with NO caption uses the fallback string - that is the case
       that used to read "Watch this video on Nexa". */
    const bare = { id: 'bare1', kind: 'photo', uid: 'u2', authorName: 'Ada',
      authorPhoto: '', caption: '', images: [card.querySelector('.nv-slide img').src],
      likes: 0, commentsCount: 0, shares: 0, views: 0, createdAt: Date.now() };
    window.__stubDocs.push(bare);
    closeHomeMoments();
    await new Promise((r) => setTimeout(r, 250));
    tile.click();
    await new Promise((r) => setTimeout(r, 1500));
    const bareCard = document.querySelector('#nexaMomentsRoot .nv-card[data-id="bare1"]');
    out.bareFound = !!bareCard;
    if (bareCard) {
      const realShare2 = navigator.share;
      out.bareCalls = [];
      navigator.share = (payload) => { out.bareCalls.push(payload); return Promise.resolve(); };
      bareCard.querySelector('[data-act="share"]').click();
      await new Promise((r) => setTimeout(r, 400));
      navigator.share = realShare2;
      const b0 = out.bareCalls[0] || {};
      out.bareText = b0.text || '';
      out.bareTitle = b0.title || '';
    }
    const bi = window.__stubDocs.indexOf(bare);
    if (bi !== -1) window.__stubDocs.splice(bi, 1);
    closeHomeMoments();
    await new Promise((r) => setTimeout(r, 250));
    tile.click();
    await new Promise((r) => setTimeout(r, 1200));

    /* And "Copy link" from the three-dot menu. */
    card.querySelector('.nv-rail-more').click();
    await new Promise((r) => setTimeout(r, 250));
    const copyBtn = document.querySelector('#nvMoreMenu [data-more="copy"]');
    out.menuCopyExists = !!copyBtn;
    if (copyBtn) {
      copyBtn.click();
      await new Promise((r) => setTimeout(r, 300));
      try { out.menuClip = await navigator.clipboard.readText(); } catch (e) { out.menuClip = 'unreadable'; }
    }
    return out;
  });

  check('sharing a Moment opens the share sheet', share.calls.length === 1,
        'calls=' + share.calls.length);
  check('the share text never calls a Moment a video',
        !/\bvideo\b/i.test(share.text), JSON.stringify(share.text));
  check('the share title never calls a Moment a video',
        !/\bvideo\b/i.test(share.title), JSON.stringify(share.title));
  check('a Moment with no caption is shared as a Moment, not a video',
        share.bareFound === true
        && /Moment/i.test(share.bareText)
        && !/video/i.test(share.bareText),
        'text=' + JSON.stringify(share.bareText));
  check('a caption-less Moment also gets a Moment share title',
        !/video/i.test(share.bareTitle), JSON.stringify(share.bareTitle));
  check('the shared link marks the post as a photo so its preview says Moment',
        /[?&]t=photo\b/.test(share.url), share.url);
  check('the three-dot Copy link also marks it as a photo',
        /[?&]t=photo\b/.test(share.menuClip || ''), JSON.stringify(share.menuClip));

  results.forEach((x) => console.log((x.ok ? '  OK   ' : '  FAIL ') + x.n + (x.ok ? '' : '   >> ' + x.d)));
  const bad = results.filter((x) => !x.ok).length;
  console.log('\n' + (results.length - bad) + '/' + results.length + ' passed');

  await browser.close();
  process.exit(bad ? 1 : 0);
})();
