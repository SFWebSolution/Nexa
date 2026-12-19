/* =========================================================================
   Nexa — iOS "Add to Home Screen" install helper
   -------------------------------------------------------------------------
   Android gets a direct APK download; iOS has no such thing. Apple does not
   allow installing an app from a web page, and there is no `beforeinstallprompt`
   on iOS — the user MUST do it by hand from Safari's Share menu. So the job of
   this module is to say that clearly, at the moment the user asks to install,
   instead of handing them an .apk they cannot open.

   What iOS actually gives us (iOS 16.4+):
     • a real home-screen app with no Safari chrome (manifest display:standalone)
     • web push notifications, but ONLY once it is installed to the home screen

   Hard constraints, by Apple's design:
     • Safari only — Chrome/Firefox/Edge on iOS cannot add to the home screen
     • the install gesture cannot be triggered by code, only described
     • "Add to Home Screen" does not exist in a private browsing tab

   Loaded as a plain script on index.html and dashboard.html. Exposes
   `window.NexaIosInstall`. Dependency-free; no styles ship from this file.
   ========================================================================= */
(function () {
  'use strict';

  var SHEET_ID = 'nexaIosInstall';

  /* ── Platform detection ──────────────────────────────────────────────── */

  function isIOS() {
    try {
      var ua = navigator.userAgent || '';
      if (/iPad|iPhone|iPod/.test(ua)) return true;
      /* iPadOS 13+ deliberately reports a desktop "Macintosh" UA. The only
         reliable tell is a touch-capable Mac, which does not exist. */
      return navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
    } catch (e) { return false; }
  }

  function isSafari() {
    try {
      var ua = navigator.userAgent || '';
      if (!/Safari/.test(ua)) return false;
      /* Every other iOS browser is a WebKit shell with its own token. */
      return !/(CriOS|FxiOS|EdgiOS|OPiOS|OPR\/|Mercury|DuckDuckGo|YaBrowser|GSA\/)/i.test(ua);
    } catch (e) { return false; }
  }

  function isStandalone() {
    try {
      if (navigator.standalone === true) return true;
      return !!(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
    } catch (e) { return false; }
  }

  /* True only when the sheet can actually help: an iOS browser that is not
     already installed. Android and desktop are handled by their own paths. */
  function canInstall() {
    return isIOS() && !isStandalone();
  }

  /* The one case worth explaining rather than just showing steps: an iOS user
     in a non-Safari browser cannot install at all until they switch. */
  function needsSafari() {
    return isIOS() && !isSafari() && !isStandalone();
  }

  /* ── Copy ────────────────────────────────────────────────────────────── */

  function stepsFor(safari) {
    if (!safari) {
      return [
        { icon: 'compass', title: 'Open this page in Safari', body: 'Tap the <b>•••</b> menu, then choose <b>Open in Safari</b>.' },
        { icon: 'share', title: 'Tap the Share button', body: 'It is the square with an arrow pointing up, in the toolbar.' },
        { icon: 'plus-square', title: 'Tap “Add to Home Screen”', body: 'Scroll the share sheet if you do not see it.' },
        { icon: 'check', title: 'Tap “Add”', body: 'Nexa appears on your home screen like any other app.' }
      ];
    }
    return [
      { icon: 'share', title: 'Tap the Share button', body: 'It is the square with an arrow pointing up — at the bottom on iPhone, at the top on iPad.' },
      { icon: 'plus-square', title: 'Tap “Add to Home Screen”', body: 'Scroll the share sheet down if you do not see it.' },
      { icon: 'check', title: 'Tap “Add”', body: 'Nexa appears on your home screen like any other app.' }
    ];
  }

  /* ── Sheet ───────────────────────────────────────────────────────────── */

  function el(tag, cls, html) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (html != null) n.innerHTML = html;
    return n;
  }

  function buildSheet() {
    var safari = isSafari();
    var steps = stepsFor(safari);

    var overlay = el('div', 'nx-ios-overlay');
    overlay.id = SHEET_ID;
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'nxIosTitle');

    var card = el('div', 'nx-ios-card');

    var head = el('div', 'nx-ios-head');
    var icon = el('div', 'nx-ios-appicon', 'N');
    var titles = el('div', 'nx-ios-titles');
    titles.appendChild(el('div', 'nx-ios-title', 'Install Nexa on iPhone'));
    titles.appendChild(el('div', 'nx-ios-sub', safari
      ? 'Two taps and it lives on your home screen.'
      : 'One step first — this needs Safari.'));
    var close = el('button', 'nx-ios-close', '&times;');
    close.type = 'button';
    close.setAttribute('aria-label', 'Close');
    head.appendChild(icon);
    head.appendChild(titles);
    head.appendChild(close);
    card.appendChild(head);

    if (!safari) {
      var warn = el('div', 'nx-ios-warn',
        '<b>You are not in Safari.</b> Apple only allows adding apps to the home screen from Safari — ' +
        'Chrome, Firefox and Edge on iPhone cannot do it.');
      card.appendChild(warn);
    }

    var list = el('ol', 'nx-ios-steps');
    steps.forEach(function (s, i) {
      var li = el('li', 'nx-ios-step');
      li.appendChild(el('span', 'nx-ios-stepnum', String(i + 1)));
      var body = el('div', 'nx-ios-stepbody');
      body.appendChild(el('div', 'nx-ios-steptitle', s.title));
      body.appendChild(el('div', 'nx-ios-stepbody-t', s.body));
      li.appendChild(body);
      list.appendChild(li);
    });
    card.appendChild(list);

    var note = el('div', 'nx-ios-note',
      '<b>Notifications:</b> they start working once Nexa is on your home screen ' +
      '(iOS 16.4 or newer). Open it from there, not from a browser tab.');
    card.appendChild(note);

    if (!safari) {
      var copy = el('button', 'nx-ios-copy', 'Copy link to open in Safari');
      copy.type = 'button';
      copy.addEventListener('click', function () { copyLink(copy); });
      card.appendChild(copy);
    }

    var done = el('button', 'nx-ios-done', 'Got it');
    done.type = 'button';
    card.appendChild(done);

    overlay.appendChild(card);

    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) hide();
    });
    close.addEventListener('click', hide);
    done.addEventListener('click', hide);

    return overlay;
  }

  function copyLink(btn) {
    var url = location.href;
    function ok() {
      btn.textContent = '✓ Copied — paste it into Safari';
      btn.classList.add('is-copied');
      setTimeout(function () {
        btn.textContent = 'Copy link to open in Safari';
        btn.classList.remove('is-copied');
      }, 2600);
    }
    function fallback() {
      /* navigator.clipboard needs a secure context and a user gesture; both
         hold here, but an older WebView can still refuse. */
      try {
        var ta = document.createElement('textarea');
        ta.value = url;
        ta.setAttribute('readonly', '');
        ta.style.cssText = 'position:fixed;top:-1000px;opacity:0;';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        ok();
      } catch (e) {
        btn.textContent = 'Copy this link: ' + url;
      }
    }
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(ok, fallback);
      } else { fallback(); }
    } catch (e) { fallback(); }
  }

  function show() {
    if (document.getElementById(SHEET_ID)) return;
    if (!document.body) return;
    document.body.appendChild(buildSheet());
    /* Force a reflow so the entrance animation runs on the first paint. */
    var node = document.getElementById(SHEET_ID);
    if (node) { void node.offsetWidth; node.classList.add('is-open'); }
    document.documentElement.classList.add('nx-ios-lock');
  }

  function hide() {
    var node = document.getElementById(SHEET_ID);
    if (!node) return;
    node.classList.remove('is-open');
    document.documentElement.classList.remove('nx-ios-lock');
    var done = function () { if (node.parentNode) node.parentNode.removeChild(node); };
    setTimeout(done, 220);
  }

  window.NexaIosInstall = {
    isIOS: isIOS,
    isSafari: isSafari,
    isStandalone: isStandalone,
    canInstall: canInstall,
    needsSafari: needsSafari,
    show: show,
    hide: hide
  };
})();
