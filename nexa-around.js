/* ── nexa-around.js — Around You runtime ───────────────────────────────────
 *
 * Location only. There is no place picker: you either grant location or the
 * feature stays off, and you can turn the whole thing off in Settings.
 *
 * QUOTA: people cost ZERO reads (they come from the caches the app already
 * maintains). No listener, no timer, no second query.
 */
(function () {
  'use strict';

  const C = window.NexaAroundCore;
  if (!C) { console.warn('NexaAround: core missing'); return; }

  const KEY_ENABLED = 'nexa_around_enabled';
  const KEY_CELL = 'nexa_around_cell';
  const KEY_UNTIL = 'nexa_around_until';

  const state = {
    enabled: false,
    open: false,
    status: 'idle',      // idle | asking | ok | denied | unavailable | error
    myCell: '',
    until: 0,
    people: [],
    summary: { here: 0, close: 0, area: 0 },
    busy: false
  };

  // ── helpers ─────────────────────────────────────────────────────────────
  const $ = (id) => document.getElementById(id);
  const esc = (v) => (typeof window.escapeHtml === 'function')
    ? window.escapeHtml(String(v == null ? '' : v))
    : String(v == null ? '' : v).replace(/[&<>"']/g, (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const safePic = (u) => {
    const s = String(u || '');
    if (typeof window.safeMediaUrl === 'function') return window.safeMediaUrl(s);
    return /^(https?:|data:image\/|blob:)/i.test(s) ? s : '';
  };

  const initials = (name) => {
    const p = String(name || '?').trim().split(/\s+/).filter(Boolean);
    return p.length ? (p[0][0] + (p[1] ? p[1][0] : '')).toUpperCase() : '?';
  };

  const ls = {
    get(k) { try { return window.localStorage.getItem(k) || ''; } catch (e) { return ''; } },
    set(k, v) { try { window.localStorage.setItem(k, v); } catch (e) {} },
    del(k) { try { window.localStorage.removeItem(k); } catch (e) {} }
  };

  const toast = (m, k) => {
    if (typeof window.showNotifToast === 'function') window.showNotifToast(m, k || 'info');
  };

  const myUid = () => {
    const u = window.nexaCurrentUser || window.currentUser;
    return u && u.uid ? u.uid : '';
  };

  function icons() {
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      try { window.lucide.createIcons(); } catch (e) {}
    }
  }

  // ── Firestore: area only, never a coordinate ────────────────────────────
  let writing = false;
  async function publish(on) {
    const uid = myUid();
    if (!uid || !window.db || writing) return;
    const db = window.db;
    writing = true;
    try {
      const until = on ? state.until : null;
      /* Only area fields. lastSeen/online/status belong to the heartbeat and the
         inactivity timer; touching them here would race both. */
      await db.collection('presence').doc(uid).set({
        areaUntil: until,
        areaCellName: on ? (state.areaLabel || '') : null
      }, { merge: true });
      await db.collection('users').doc(uid).set({
        areaCell: on ? state.myCell : null,
        areaAt: on ? Date.now() : null
      }, { merge: true });
    } catch (e) {
      console.warn('NexaAround: publish failed', e);
      if (typeof window.nexaNoteQuotaError === 'function') window.nexaNoteQuotaError(e);
    } finally {
      writing = false;
    }
  }

  // ── location ────────────────────────────────────────────────────────────
  /* Native shells expose their own bridge; the web has nothing to fall back on.
     Used to decide whether "open your settings" is a real offer or nonsense. */
  function isNativeShell() {
    try {
      return !!(window.NexaAndroid && typeof window.NexaAndroid.openAppSettings === 'function');
    } catch (e) { return false; }
  }

  /* A secure context is required by the geolocation API. On http:// it is not
     even defined, which used to be reported as "device does not support
     location" - misleading, and impossible for the user to fix by retrying. */
  function isInsecure() {
    /* Only a DEFINITE "not secure" counts. isSecureContext is missing on older
       browsers (which still have geolocation) and on some embedded runtimes, and
       treating undefined as insecure blocked the feature everywhere those run.
       When we cannot tell, let the geolocation call itself decide. */
    try {
      return typeof window.isSecureContext === 'boolean' && window.isSecureContext === false;
    } catch (e) { return false; }
  }

  /* Ask the Permissions API whether location is permanently blocked. Without
     this the UI cannot tell "you dismissed the prompt" (retry works) from "you
     blocked this site" (retry can never work). Best-effort: the API is missing
     on some browsers, and Firefox does not report geolocation at all. */
  function notePermissionState() {
    state.permanentlyDenied = false;
    try {
      if (!navigator.permissions || !navigator.permissions.query) return;
      navigator.permissions.query({ name: 'geolocation' }).then((st) => {
        if (st && st.state === 'denied') {
          state.permanentlyDenied = true;
          if (state.status === 'denied') render();
        }
      }).catch(() => {});
    } catch (e) { /* not supported - leave the flag false */ }
  }

  function locate() {
    if (isInsecure()) {
      state.status = 'insecure';
      state.busy = false;
      render();
      return;
    }
    if (!navigator.geolocation) {
      state.status = 'unavailable';
      state.busy = false;
      render();
      return;
    }
    state.status = 'asking';
    state.busy = true;
    render();
    notePermissionState();
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const { latitude, longitude } = pos.coords;
        state.myCell = C.cellFor(latitude, longitude);
        state.until = C.visibleUntilFrom(Date.now());
        state.status = 'ok';
        state.busy = false;
        state.areaLabel = '';
        /* Only NOW is the feature genuinely on. Marking it on before the fix
           resolved meant a denied request still left Settings claiming "On -
           connections near you can see your rough area", which was false. */
        state.enabled = true;
        ls.set(KEY_ENABLED, '1');
        ls.set(KEY_CELL, state.myCell);
        ls.set(KEY_UNTIL, String(state.until));
        publish(true);
        if (typeof window.syncAroundSettingsRow === 'function') window.syncAroundSettingsRow();
        refresh();
      },
      (err) => {
        state.busy = false;
        const code = err && err.code;
        if (code === 1) {
          state.status = 'denied';
          notePermissionState();
        } else if (code === 3) {
          /* Timed out. Indoor/GPS-poor devices routinely exceed the first
             window, so one silent retry with a longer budget is worth it
             before showing an error. */
          if (!state.timedOutOnce) {
            state.timedOutOnce = true;
            state.status = 'asking';
            render();
            navigator.geolocation.getCurrentPosition(
              (pos) => {
                state.timedOutOnce = false;
                const { latitude, longitude } = pos.coords;
                state.myCell = C.cellFor(latitude, longitude);
                state.until = C.visibleUntilFrom(Date.now());
                state.status = 'ok';
                state.busy = false;
                state.enabled = true;
                ls.set(KEY_ENABLED, '1');
                ls.set(KEY_CELL, state.myCell);
                ls.set(KEY_UNTIL, String(state.until));
                publish(true);
                if (typeof window.syncAroundSettingsRow === 'function') window.syncAroundSettingsRow();
                refresh();
              },
              () => {
                state.timedOutOnce = false;
                state.status = 'error';
                render();
              },
              { enableHighAccuracy: false, timeout: 25000, maximumAge: 10 * 60 * 1000 }
            );
            return;
          }
          state.status = 'error';
        } else {
          state.status = 'error';
        }
        /* A failed fix must not leave the feature "on" - it would advertise
           visibility that does not exist and never publish a cell. */
        if (state.status !== 'asking') {
          state.enabled = false;
          state.until = 0;
          ls.del(KEY_ENABLED);
          ls.del(KEY_UNTIL);
          if (typeof window.syncAroundSettingsRow === 'function') window.syncAroundSettingsRow();
        }
        render();
      },
      { enableHighAccuracy: false, timeout: 12000, maximumAge: 5 * 60 * 1000 }
    );
  }

  // ── people (zero reads) ─────────────────────────────────────────────────
  function compute() {
    state.people = C.peopleNear({
      users: window.allUsersData || [],
      presence: window.userPresenceCache || {},
      me: myUid(),
      myCell: state.myCell,
      onlyConnections: true,
      isConnected: (uid) => {
        if (typeof window.isConnectedTo === 'function') return window.isConnectedTo(uid);
        const cache = window.nexaMyConnections;
        return !cache || !!cache[uid];
      },
      isOnline: (p) => {
        if (typeof window.isUserOnline === 'function') return window.isUserOnline(p);
        const seen = p && (p.lastSeen || p.last_seen);
        return seen ? (Date.now() - Number(seen)) < 300000 : false;
      }
    });
    state.summary = C.nearbySummary(state.people);
  }

  function refresh() {
    compute();
    render();
  }

  // ── rendering ───────────────────────────────────────────────────────────
  function bubble(p, pos) {
    const pic = safePic(p.photo);
    return '<button class="ar-bubble" type="button" style="left:' + pos.x + '%;top:' + pos.y + '%;"' +
      ' onclick="NexaAround.openPerson(\'' + esc(p.uid) + '\')"' +
      ' aria-label="' + esc(p.name + ', ' + p.distance) + '">' +
      '<span class="ar-face">' +
      (pic ? '<img src="' + esc(pic) + '" alt="" loading="lazy">' : '<span class="ar-init">' + esc(initials(p.name)) + '</span>') +
      (p.online ? '<span class="ar-live"></span>' : '') +
      '</span>' +
      '<span class="ar-meta"><b>' + esc(p.name.split(' ')[0]) + '</b><i>' + esc(p.distance) + '</i></span>' +
      '</button>';
  }

  function radarHtml() {
    if (!state.people.length) {
      return '<div class="ar-radar ar-radar-empty">' +
        '<div class="ar-orbit" aria-hidden="true"></div>' +
        '<div class="ar-ping" aria-hidden="true"></div>' +
        '<div class="ar-me"><span>' + esc(initials((window.nexaCurrentUser || {}).displayName || 'You')) + '</span></div>' +
        '<div class="ar-empty-copy"><strong>Nobody nearby yet</strong>' +
        '<span>When a connection turns this on near you, they appear here.</span></div>' +
        '</div>';
    }
    const placed = C.placePeople(state.people);
    const byUid = {};
    state.people.forEach((p) => { byUid[p.uid] = p; });
    return '<div class="ar-radar">' +
      '<div class="ar-orbit" aria-hidden="true"></div>' +
      '<div class="ar-ping" aria-hidden="true"></div>' +
      '<div class="ar-me"><span>' + esc(initials((window.nexaCurrentUser || {}).displayName || 'You')) + '</span></div>' +
      placed.map((pos) => byUid[pos.uid] ? bubble(byUid[pos.uid], pos) : '').join('') +
      '</div>';
  }

  function summaryHtml() {
    const s = state.summary;
    const bits = [];
    if (s.here) bits.push(s.here + ' right here');
    if (s.close) bits.push(s.close + ' close by');
    if (s.area) bits.push(s.area + ' in your area');
    return '<p class="ar-summary">' + (bits.length ? esc(bits.join(' · ')) : 'No one around yet') + '</p>';
  }

  function listHtml() {
    if (!state.people.length) return '';
    return '<div class="ar-list">' + state.people.map((p) => {
      const pic = safePic(p.photo);
      return '<button class="ar-row" type="button" onclick="NexaAround.openPerson(\'' + esc(p.uid) + '\')">' +
        '<span class="ar-row-face">' + (pic
          ? '<img src="' + esc(pic) + '" alt="" loading="lazy">'
          : '<span class="ar-init">' + esc(initials(p.name)) + '</span>') +
        (p.online ? '<span class="ar-live"></span>' : '') + '</span>' +
        '<span class="ar-row-body"><strong>' + esc(p.name) + '</strong>' +
        '<small>' + esc(p.distance) + (p.online ? ' · online now' : '') + '</small></span>' +
        '<i data-lucide="message-circle" class="ar-row-ico"></i>' +
        '</button>';
    }).join('') + '</div>';
  }

  function statusHtml() {
    const on = C.isVisible(state.until, Date.now());
    if (!on) {
      return '<div class="ar-card ar-card-off">' +
        '<div class="ar-card-top">' +
        '<span class="ar-card-ico"><i data-lucide="map-pin-off"></i></span>' +
        '<div class="ar-card-text"><strong>You are hidden</strong>' +
        '<small>Nobody can see you around here.</small></div>' +
        '</div>' +
        '<button class="ar-btn ar-btn-primary" type="button" onclick="NexaAround.turnOn()">' +
        '<i data-lucide="navigation"></i> Show me nearby</button>' +
        '</div>';
    }
    return '<div class="ar-card ar-card-on">' +
      '<div class="ar-card-top">' +
      '<span class="ar-card-ico"><i data-lucide="navigation"></i></span>' +
      '<div class="ar-card-text"><strong>You are visible nearby</strong>' +
      '<small>' + esc(C.visibilityLabel(state.until, Date.now())) + ' · only your rough area is shared</small></div>' +
      '</div>' +
      '<button class="ar-btn ar-btn-ghost" type="button" onclick="NexaAround.turnOff()">Go hidden</button>' +
      '</div>';
  }

  function bodyHtml() {
    /* Status FIRST. A denied or unsupported request leaves enabled === false,
       so checking that first swallowed every error state and showed the generic
       "turn it on" hero - the user got no explanation and no way out. */
    if (state.status === 'asking') {
      return '<div class="ar-hero"><div class="ar-hero-art ar-hero-busy">' +
        '<div class="ar-orbit"></div><div class="ar-ping"></div></div>' +
        '<h2>Finding your area…</h2><p>Your exact position never leaves this device.</p></div>';
    }
    if (state.status === 'insecure') {
      return '<div class="ar-hero"><div class="ar-hero-art ar-hero-warn">' +
        '<i data-lucide="shield-alert"></i></div>' +
        '<h2>Needs a secure connection</h2>' +
        '<p>Browsers only share location over https. Open Nexa on its https address and try again.</p>' +
        '</div>';
    }
    if (state.status === 'denied') {
      const stuck = state.permanentlyDenied || isNativeShell();
      const help = isNativeShell()
        ? 'Allow Location for Nexa in your phone settings, then come back.'
        : 'Allow location for this site in your browser, then come back.';
      return '<div class="ar-hero"><div class="ar-hero-art ar-hero-warn">' +
        '<i data-lucide="map-pin-off"></i></div>' +
        '<h2>Location is blocked</h2>' +
        '<p>' + (stuck ? help
          : 'Around You needs your location to know what is near. Tap Try again and choose Allow.') + '</p>' +
        '<div class="ar-hero-actions">' +
        (isNativeShell()
          ? '<button class="ar-btn ar-btn-primary" type="button" onclick="NexaAround.openSettings()">' +
            '<i data-lucide="settings"></i> Open settings</button>'
          : '') +
        '<button class="ar-btn ' + (stuck ? 'ar-btn-ghost' : 'ar-btn-primary') + '" type="button" onclick="NexaAround.retry()">' +
        '<i data-lucide="refresh-cw"></i> Try again</button></div></div>';
    }
    if (state.status === 'unavailable') {
      return '<div class="ar-hero"><div class="ar-hero-art ar-hero-warn">' +
        '<i data-lucide="wifi-off"></i></div>' +
        '<h2>Location is not available</h2>' +
        '<p>This device or browser does not support location, so Around You cannot work here.</p>' +
        '</div>';
    }
    if (state.status === 'error') {
      return '<div class="ar-hero"><div class="ar-hero-art ar-hero-warn">' +
        '<i data-lucide="wifi-off"></i></div>' +
        '<h2>Could not get your location</h2>' +
        '<p>Something interrupted the location request. Move somewhere with a clearer view of the sky and try again.</p>' +
        '<button class="ar-btn ar-btn-primary" type="button" onclick="NexaAround.retry()">' +
        '<i data-lucide="refresh-cw"></i> Try again</button></div>';
    }
    if (!state.enabled) {
      return '<div class="ar-hero">' +
        '<div class="ar-hero-art"><div class="ar-orbit"></div><div class="ar-ping"></div>' +
        '<div class="ar-me"><span>' + esc(initials((window.nexaCurrentUser || {}).displayName || 'You')) + '</span></div></div>' +
        '<h2>See who is around you</h2>' +
        '<p>Turn this on and Nexa shows which of your connections are nearby — as a rough area, never an address.</p>' +
        '<button class="ar-btn ar-btn-primary" type="button" onclick="NexaAround.turnOn()">' +
        '<i data-lucide="navigation"></i> Turn on Around You</button>' +
        '<span class="ar-hero-fine">You can switch this off any time in Settings.</span>' +
        '</div>';
    }
    /* Two panes so a wide screen uses its width instead of floating one small
       radar in the middle: the stage holds the radar, the side holds the list. */
    return '<div class="ar-grid">' +
      '<div class="ar-stage">' + statusHtml() + summaryHtml() + radarHtml() + '</div>' +
      '<div class="ar-side">' + listHtml() + '</div>' +
      '</div>';
  }

  function render() {
    const host = $('nexaAroundRoot');
    if (!host || !state.open) { icons(); return; }
    host.innerHTML = '<div class="ar-wrap"><div class="ar-body">' + bodyHtml() + '</div>' +
      '<div class="ar-foot">' +
      '<i data-lucide="shield-check"></i>' +
      '<span>Only a rough area is shared — about a neighbourhood. Never your exact position.</span>' +
      '</div></div>';
    icons();
  }

  // ── public ──────────────────────────────────────────────────────────────
  function load() {
    state.enabled = ls.get(KEY_ENABLED) === '1';
    state.myCell = ls.get(KEY_CELL) || '';
    state.until = Number(ls.get(KEY_UNTIL)) || 0;
  }

  function open() {
    load();
    state.open = true;
    if (state.enabled && !C.isVisible(state.until, Date.now())) {
      // An expired window is not an error, just needs a fresh fix.
      state.status = 'idle';
    } else if (state.enabled) {
      state.status = 'ok';
      if (!state.myCell) locate();
    }
    if (state.enabled) compute();
    render();
  }

  function close() {
    state.open = false;
    const host = $('nexaAroundRoot');
    if (host) host.innerHTML = '';
  }

  /* Deliberately does not flip state.enabled. locate() turns the feature on
     only once a position actually arrives, so a blocked or failed request
     cannot leave Settings advertising visibility that does not exist. */
  function turnOn() {
    state.status = 'asking';
    locate();
  }

  function turnOff() {
    state.until = 0;
    ls.del(KEY_UNTIL);
    publish(false);
    state.people = [];
    state.summary = { here: 0, close: 0, area: 0 };
    render();
    if (typeof window.syncAroundSettingsRow === 'function') window.syncAroundSettingsRow();
    toast('You are hidden from Around You', 'info');
  }

  /* Turning it off completely (from Settings) also forgets the area, so the
     next enable starts from a fresh fix instead of a stale cell. */
  function setEnabled(on) {
    if (on) {
      /* Enabling from Settings must obtain a fix first. The switch is driven by
         syncAroundSettingsRow() off the real state, so it snaps back if this
         fails instead of lying. */
      state.open = true;
      state.status = 'asking';
      locate();
      if (state.status === 'asking') toast('Getting your location…', 'info');
    } else {
      state.enabled = false;
      ls.del(KEY_ENABLED);
      state.until = 0;
      state.myCell = '';
      state.people = [];
      ls.del(KEY_UNTIL);
      ls.del(KEY_CELL);
      publish(false);
      if (state.open) render();
      toast('Around You is off', 'info');
    }
    if (typeof window.syncAroundSettingsRow === 'function') window.syncAroundSettingsRow();
  }

  function retry() { locate(); }

  /* Android will not re-show a denied permission dialog from code, so a user
     who tapped Block once can only recover through the app's own settings.
     No-op in a browser (the site settings live in chrome:// UI we cannot open). */
  function openSettings() {
    try {
      if (window.NexaAndroid && typeof window.NexaAndroid.openAppSettings === 'function') {
        window.NexaAndroid.openAppSettings();
        toast('Turn on Location for Nexa, then come back', 'info');
        return;
      }
    } catch (e) { /* fall through */ }
    toast('Allow location for this site in your browser settings', 'info');
  }

  function openPerson(uid) {
    if (!uid) return;
    const u = (window.allUsersData || []).find((x) => x.uid === uid);
    if (u && typeof window.openUserProfile === 'function') { window.openUserProfile(u); return; }
    if (typeof window.openConnectedChat === 'function') window.openConnectedChat(uid);
  }

  function onPresenceTick() {
    if (!state.open || !state.enabled) return;
    refresh();
  }

  window.NexaAround = {
    open, close, turnOn, turnOff, setEnabled, retry, openSettings, openPerson, onPresenceTick,
    isEnabled: () => state.enabled,
    getState: () => Object.assign({}, state)
  };

  load();
})();
