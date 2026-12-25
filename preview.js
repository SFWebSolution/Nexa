/* ── preview.js — the guest preview of Nexa ────────────────────────────────
   No Firebase, no auth, no reads. Every list here is sample data baked into
   this file, so an anonymous visitor can see what the app looks like and watch
   a video without an account, while every real action routes to sign-in.

   Deliberately dependency-free: it must never touch app-main.js (that module
   assumes a signed-in user and a live Firestore connection). */

(function () {
  'use strict';

  var PHOTOS = [
    'https://i.pravatar.cc/120?img=12',
    'https://i.pravatar.cc/120?img=33',
    'https://i.pravatar.cc/120?img=45',
    'https://i.pravatar.cc/120?img=8',
    'https://i.pravatar.cc/120?img=25',
    'https://i.pravatar.cc/120?img=60'
  ];

  var CHATS = [
    { name: 'Amaka Obi', handle: '@amaka', msg: 'See you at 7 then 😄', time: '2m', unread: 2, online: true, photo: PHOTOS[0] },
    { name: 'Tunde Adeyemi', handle: '@tunde', msg: 'That video you sent was mad 🔥', time: '18m', unread: 0, online: true, photo: PHOTOS[1] },
    { name: 'Zainab Bello', handle: '@zainab', msg: '🎤 Voice note', time: '1h', unread: 1, online: false, photo: PHOTOS[2] },
    { name: 'David Okonkwo', handle: '@david', msg: '📎 Invoice_Sept.pdf', time: '3h', unread: 0, online: false, photo: PHOTOS[3] },
    { name: 'Chidera Nwosu', handle: '@chidera', msg: 'Thanks for the add 🙏', time: 'Yesterday', unread: 0, online: false, photo: PHOTOS[4] }
  ];

  var CONNECT = [
    { name: 'Chidera Nwosu', handle: '@chidera', sub: 'Lagos · 3 mutual connections', photo: PHOTOS[4] },
    { name: 'Ibrahim Sule', handle: '@ibrahim', sub: 'Abuja · 1 mutual connection', photo: PHOTOS[5] },
    { name: 'Grace Eze', handle: '@grace', sub: 'Port Harcourt · Suggested for you', photo: PHOTOS[2] },
    { name: 'Samuel Adeniyi', handle: '@samuel', sub: 'Ibadan · Suggested for you', photo: PHOTOS[1] }
  ];

  var COMMUNITY = [
    { name: 'Lagos Tech Circle', handle: '@lagostech', sub: 'Group · 128 members', photo: PHOTOS[3] },
    { name: 'Nexa Creators', handle: '@creators', sub: 'Channel · 2.4k followers', photo: PHOTOS[0] },
    { name: 'Family', handle: '@family', sub: 'Group · 9 members', photo: PHOTOS[4] },
    { name: 'Design Weekly', handle: '@design', sub: 'Channel · 840 followers', photo: PHOTOS[5] }
  ];

  var MESSAGES = [
    { day: 'Today' },
    { me: false, text: 'Hey! Did you see the new Moments update? 👀', time: '09:41' },
    { me: true, text: 'Just updated. The photo posts look clean', time: '09:42' },
    { me: false, text: 'Right? And you can watch videos right inside the app now', time: '09:44' },
    { me: true, photo: 'https://picsum.photos/seed/nexa1/420/300', time: '09:45' },
    { me: false, text: 'Nice shot 📸', time: '09:46' },
    { me: false, text: 'See you at 7 then 😄', time: '09:47' }
  ];

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }

  /* ── Renderers ─────────────────────────────────────────────────────────── */

  function renderChats() {
    var host = document.getElementById('pvUsers');
    if (!host) return;
    host.innerHTML = CHATS.map(function (c) {
      return '<div class="user-item" role="button" tabindex="0" data-guest="chat">' +
        '<div class="user-avatar-wrap">' +
          '<img class="user-avatar" src="' + esc(c.photo) + '" alt="">' +
          '<span class="online-dot"' + (c.online ? '' : ' style="display:none;"') + '></span>' +
        '</div>' +
        '<div class="user-info">' +
          '<div class="user-top"><span class="user-name">' + esc(c.name) + '</span>' +
          '<span class="user-time">' + esc(c.time) + '</span></div>' +
          '<div class="user-bottom"><span class="user-preview">' + esc(c.msg) + '</span>' +
          (c.unread ? '<span class="pv-unread">' + c.unread + '</span>' : '') +
          '</div>' +
        '</div>' +
      '</div>';
    }).join('');
  }

  function renderPeople(hostId, list, actionLabel) {
    var host = document.getElementById(hostId);
    if (!host) return;
    host.innerHTML = list.map(function (p) {
      return '<div class="pv-person" data-guest="person">' +
        '<img src="' + esc(p.photo) + '" alt="">' +
        '<div class="pv-person-body">' +
          '<div class="pv-person-name">' + esc(p.name) + '</div>' +
          '<div class="pv-person-sub">' + esc(p.sub) + '</div>' +
        '</div>' +
        '<button class="pv-person-act" type="button">' + esc(actionLabel) + '</button>' +
      '</div>';
    }).join('');
  }

  function renderMessages() {
    var host = document.getElementById('pvMessages');
    if (!host) return;
    host.innerHTML = MESSAGES.map(function (m) {
      if (m.day) return '<div class="pv-day">' + esc(m.day) + '</div>';
      var body = m.photo
        ? '<div class="pv-photo"><img src="' + esc(m.photo) + '" alt="Shared photo"></div>'
        : '<div class="msg-text">' + esc(m.text) + '</div>';
      return '<div class="pv-bubble-row ' + (m.me ? 'me' : 'them') + '">' +
        '<div class="msg ' + (m.me ? 'me' : 'them') + '">' +
          '<div class="msg-row"><div class="bubble">' + body + '</div></div>' +
        '</div>' +
        '<div class="pv-time">' + esc(m.time) + (m.me ? ' ✓✓' : '') + '</div>' +
      '</div>';
    }).join('');
  }

  /* ── Tabs ──────────────────────────────────────────────────────────────── */

  function setPane(name) {
    // The Videos sub-page lives inside Home, so any other tab closes it.
    if (name !== 'stories') document.body.removeAttribute('data-videos');
    document.body.setAttribute('data-pane', name);
    document.querySelectorAll('.sidebar-tab-switcher .s-tab-btn').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-pane') === name);
    });
    document.querySelectorAll('#pvMobileNav .nav-item').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-pane') === name);
    });
    document.querySelectorAll('.tab-pane').forEach(function (p) {
      p.classList.toggle('active', p.getAttribute('data-pane') === name);
    });
  }

  /* ── The sign-in gate ──────────────────────────────────────────────────── */

  var promptEl = null;
  var lastFocus = null;

  function openPrompt(label) {
    promptEl = promptEl || document.getElementById('pvPrompt');
    if (!promptEl) return;
    var sub = document.getElementById('pvPromptSub');
    if (sub) {
      sub.textContent = label
        ? label + ' needs an account. Sign in and it is all yours.'
        : 'Create a free account or sign in to use Nexa.';
    }
    lastFocus = document.activeElement;
    promptEl.classList.add('open');
    promptEl.setAttribute('aria-hidden', 'false');
    var first = promptEl.querySelector('.pv-btn-primary');
    if (first) first.focus();
  }

  window.nxClosePrompt = function () {
    if (!promptEl) return;
    promptEl.classList.remove('open');
    promptEl.setAttribute('aria-hidden', 'true');
    if (lastFocus && lastFocus.focus) { try { lastFocus.focus(); } catch (e) {} }
  };

  window.nxGuest = function (label) { openPrompt(label); };

  /* ── Video preview ─────────────────────────────────────────────────────── */

  window.nxOpenVideos = function () {
    setPane('stories');
    document.body.setAttribute('data-videos', '1');
    var v = document.getElementById('pvReel');
    if (v) { var p = v.play(); if (p && p.catch) p.catch(function () {}); }
  };

  window.nxCloseVideos = function () {
    document.body.removeAttribute('data-videos');
    var v = document.getElementById('pvReel');
    if (v) v.pause();
  };

  window.nxToggleReel = function (ev) {
    if (ev) ev.stopPropagation();
    var v = document.getElementById('pvReel');
    var btn = document.getElementById('pvReelBtn');
    if (!v) return;
    if (v.paused) {
      var p = v.play();
      if (p && p.catch) p.catch(function () {});
      if (btn) btn.classList.add('is-playing');
    } else {
      v.pause();
      if (btn) btn.classList.remove('is-playing');
    }
  };

  function initReel() {
    var v = document.getElementById('pvReel');
    var btn = document.getElementById('pvReelBtn');
    if (!v) return;
    v.addEventListener('play', function () { if (btn) btn.classList.add('is-playing'); });
    v.addEventListener('pause', function () { if (btn) btn.classList.remove('is-playing'); });
    // Tapping the video itself toggles it too (no sign-in needed to watch).
    v.addEventListener('click', function () { window.nxToggleReel(); });
  }

  /* ── Wiring ────────────────────────────────────────────────────────────── */

  function wire() {
    document.querySelectorAll('.sidebar-tab-switcher .s-tab-btn, #pvMobileNav .nav-item')
      .forEach(function (b) {
        b.addEventListener('click', function () { setPane(b.getAttribute('data-pane')); });
      });

    // Home tiles that jump to a real tab.
    document.querySelectorAll('[data-pane-jump]').forEach(function (b) {
      b.addEventListener('click', function () { setPane(b.getAttribute('data-pane-jump')); });
    });

    // Anything that would need an account.
    document.addEventListener('click', function (e) {
      var t = e.target;
      if (!t || !t.closest) return;
      if (t.closest('.pv-prompt')) return;          // the dialog's own buttons
      if (t.closest('a')) return;                   // real links go where they point
      var g = t.closest('[data-guest]');
      if (g) {
        e.preventDefault();
        openPrompt(g.getAttribute('data-guest') === 'person' ? 'Connecting with people' : 'Your chats');
      }
    });

    // Backdrop click / Escape closes the prompt.
    var pr = document.getElementById('pvPrompt');
    if (pr) {
      pr.addEventListener('click', function (e) { if (e.target === pr) window.nxClosePrompt(); });
    }
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      var pr = document.getElementById('pvPrompt');
      if (pr && pr.classList.contains('open')) { window.nxClosePrompt(); return; }
      if (document.body.getAttribute('data-videos')) window.nxCloseVideos();
    });

    // The chat composer is a picture of the real one — tapping it explains why.
    var ta = document.getElementById('pvComposer');
    if (ta) {
      ta.addEventListener('keydown', function (e) { e.preventDefault(); openPrompt('Sending messages'); });
    }
  }

  function icons() {
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      try { window.lucide.createIcons(); } catch (e) {}
    }
  }

  function boot() {
    renderChats();
    renderPeople('pvConnect', CONNECT, 'Connect');
    renderPeople('pvCommunity', COMMUNITY, 'Open');
    renderMessages();
    setPane('stories');
    wire();
    initReel();
    icons();
    // Lucide may still be loading (it is not deferred-blocking); redraw once.
    if (!window.lucide) {
      var tries = 0;
      var t = setInterval(function () {
        if (window.lucide || ++tries > 40) { clearInterval(t); icons(); }
      }, 100);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
