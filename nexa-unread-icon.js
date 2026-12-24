/* Unread badge on the app icon itself.

   The dashboard has always shown unread counts INSIDE the app (chat list rows,
   the Chats nav button, the desktop rail). What it never did was badge the app
   ICON, so with the tab in the background - or the PWA/APK closed to the home
   screen - there was no signal at all that anything had arrived. That is the
   one place every other messenger puts the number.

   Three surfaces, because no single one covers every environment:

     1. document.title prefix  - works everywhere, including the Android WebView
                                 (which has no favicon to paint and no Badging
                                 API). This is the universal fallback.
     2. favicon canvas badge   - the browser tab icon on desktop. Skipped in the
                                 native shell, where the tab is not visible.
     3. navigator.setAppBadge  - the installed-PWA icon on the OS dock/home
                                 screen. Feature-detected; no-ops elsewhere.

   All three are driven from ONE function so they can never disagree.
   This file is loaded by dashboard.html and is a no-op on any other page. */
(function () {
  'use strict';

  /* The original title, captured before we ever prefix it. Without this the
     prefix would stack ("(2) (2) (2) Nexa...") because each update would read
     the title it just wrote. */
  let BASE_TITLE = null;

  /* Cached so we only repaint the favicon when the number actually changes -
     drawing a canvas on every presence tick would be pure waste. */
  let lastPainted = null;
  let baseIconHref = null;

  const MAX = 99;

  function label(total) {
    if (!total || total < 1) return '';
    return total > MAX ? MAX + '+' : String(total);
  }

  function isNative() {
    try { return /NexaMobileNative/i.test(navigator.userAgent || ''); } catch (e) { return false; }
  }

  function paintTitle(total) {
    if (BASE_TITLE === null) {
      BASE_TITLE = document.title || 'Nexa Messenger';
    }
    const text = label(total);
    const next = text ? '(' + text + ') ' + BASE_TITLE : BASE_TITLE;
    if (document.title !== next) document.title = next;
  }

  function paintAppBadge(total) {
    try {
      if (typeof navigator.setAppBadge !== 'function') return;
      if (total > 0) {
        navigator.setAppBadge(total).catch(function () {});
      } else if (typeof navigator.clearAppBadge === 'function') {
        navigator.clearAppBadge().catch(function () {});
      } else {
        navigator.setAppBadge(0).catch(function () {});
      }
    } catch (e) { /* unsupported - the title already carries the count */ }
  }

  /* Draw the count onto a copy of the real icon. Keeping the original artwork
     matters: a plain generated dot would look like a different app in the tab
     strip. Falls back silently if the icon cannot be loaded (CORS, missing
     file, no canvas support) - the title prefix still works. */
  function paintFavicon(total) {
    if (isNative()) return;
    try {
      if (typeof document === 'undefined' || !document.createElement) return;
      const link = document.querySelector('link[rel="icon"]');
      if (!link) return;
      if (baseIconHref === null) baseIconHref = link.getAttribute('href') || '';

      const img = new Image();
      /* Same-origin icons need no CORS mode, but Cloudinary/hosted icons do;
         setting it unconditionally keeps a tainted canvas from throwing. */
      img.crossOrigin = 'anonymous';
      img.onload = function () {
        try {
          const size = 64;
          const canvas = document.createElement('canvas');
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext('2d');
          if (!ctx) return;
          ctx.clearRect(0, 0, size, size);
          ctx.drawImage(img, 0, 0, size, size);

          if (total > 0) {
            const text = label(total);
            /* A round red pip in the bottom-right, WhatsApp/Telegram style.
               The radius grows for two digits and for "99+". */
            const r = text.length > 2 ? 26 : (text.length > 1 ? 22 : 18);
            const cx = size - r + 2;
            const cy = size - r + 2;
            ctx.beginPath();
            ctx.arc(cx, cy, r, 0, Math.PI * 2);
            ctx.fillStyle = '#ff3b30';
            ctx.fill();
            /* White hairline so the pip stays visible on a dark tab strip. */
            ctx.lineWidth = 3;
            ctx.strokeStyle = 'rgba(255,255,255,.95)';
            ctx.stroke();

            ctx.fillStyle = '#ffffff';
            ctx.font = 'bold ' + (text.length > 2 ? 22 : 26) + 'px -apple-system, system-ui, sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(text, cx, cy + 1);
          }

          link.setAttribute('href', canvas.toDataURL('image/png'));
        } catch (e) { /* tainted canvas or no 2d context - keep the plain icon */ }
      };
      img.onerror = function () { /* leave the original icon alone */ };
      img.src = baseIconHref;
    } catch (e) { /* not supported - title prefix still works */ }
  }

  /* Public entry point. `total` is the summed unread count across every chat,
     which is exactly what the in-app badges already use, so the three surfaces
     can never disagree with the Chats button. */
  function nexaUpdateAppIconBadge(total) {
    const n = Math.max(0, Number(total) || 0);
    paintTitle(n);
    paintAppBadge(n);
    if (n !== lastPainted) {
      lastPainted = n;
      paintFavicon(n);
    }
  }

  window.nexaUpdateAppIconBadge = nexaUpdateAppIconBadge;

  /* Clearing on hide is WRONG - the point of an icon badge is that it survives
     the tab being in the background. Only an explicit zero clears it. */
  window.addEventListener('focus', function () {
    /* Re-assert on focus: some browsers drop the app badge when the window is
       hidden, and the count may have changed while we were away. */
    if (lastPainted) paintAppBadge(lastPainted);
  });
})();
