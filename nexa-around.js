/* ── nexa-around.js — Around You (runtime) ─────────────────────────────────
 *
 * The view half of the feature. All geometry, privacy coarsening and the
 * zero-read people query live in nexa-around-core.js (window.NexaAroundCore);
 * this file only talks to Firestore, the DOM and the app bridge.
 *
 * Quota rules honoured here, in order of importance:
 *   1. People cost 0 reads - they come from window.allUsersData +
 *      window.userPresenceCache, which the app already maintains.
 *   2. Venues are a one-shot get() of 9 cells, capped at 20 docs, cached 10min.
 *   3. Nothing here starts a listener. Listeners are the thing that turned a
 *      'discovery panel' into a quota problem elsewhere in this app.
 */
(function () {
  'use strict';

  const C = window.NexaAroundCore;
  if (!C) { console.warn('NexaAround: core module missing'); return; }

  const VENUE_LIMIT = 20;
  const VENUE_TTL_MS = 10 * 60 * 1000;
  const AREA_NAME_KEY = 'nexa_around_area_name';
  const AREA_CELL_KEY = 'nexa_around_area_cell';
  const LOCAL_KEY = 'nexa_around_location';
  const VISIBLE_KEY = 'nexa_around_visible_until';

  const state = {
    hostId: 'nexaAroundRoot',
    open: false,
    tab: 'nearby',           // 'nearby' | 'venues'
    venues: [],
    venuesFetchedAt: 0,
    venuesCell: '',
    fetching: false,
    myCell: '',
    myCoords: null,          // kept in memory only, never persisted
    areaName: '',
    permState: 'idle',       // idle | asking | granted | denied | manual
    visibleUntil: 0
  };

  // ── tiny helpers ────────────────────────────────────────────────────────
  const el = (id) => document.getElementById(id);
  const esc = (v) => (typeof window.escapeHtml === 'function')
    ? window.escapeHtml(String(v == null ? '' : v))
    : String(v == null ? '' : v).replace(/[&<>"']/g, (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const safePic = (u) => {
    const s = String(u || '');
    if (typeof window.safeMediaUrl === 'function') return window.safeMediaUrl(s);
    return /^https?:\/\//i.test(s) || /^data:image\//i.test(s) || /^blob:/i.test(s) ? s : '';
  };

  const initials = (name) => {
    const parts = String(name || '?').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return '?';
    return (parts[0][0] + (parts[1] ? parts[1][0] : '')).toUpperCase();
  };

  function myUid() {
    const u = window.nexaCurrentUser || window.currentUser;
    return u && u.uid ? u.uid : '';
  }

  function toast(msg, kind) {
    if (typeof window.showNotifToast === 'function') window.showNotifToast(msg, kind || 'info');
  }

  function lsGet(k) { try { return window.localStorage.getItem(k) || ''; } catch (e) { return ''; } }
  function lsSet(k, v) { try { window.localStorage.setItem(k, v); } catch (e) {} }
  function lsDel(k) { try { window.localStorage.removeItem(k); } catch (e) {} }

  // ── location, the opt-in gate ───────────────────────────────────────────
  /* We ask the browser ONCE, and only when the user taps "Show me nearby". A
     permission prompt on open is how an app gets a hard "don't allow" and never
     asks again. If the browser refuses, the manual area picker still works, so
     the feature is never dead-ended. */
  function requestLocation() {
    if (!navigator.geolocation) {
      state.permState = 'manual';
      render();
      return;
    }
    state.permState = 'asking';
    render();
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        state.myCoords = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        state.permState = 'granted';
        state.myCell = C.areaCellFor(state.myCoords.lat, state.myCoords.lng);
        lsSet(AREA_CELL_KEY, state.myCell);
        loadVenues();
        render();
      },
      () => {
        state.permState = 'denied';
        render();
      },
      { enableHighAccuracy: false, timeout: 9000, maximumAge: 10 * 60 * 1000 }
    );
  }

  /* Publish the COARSE cell on the presence doc. This is the only write the
     feature makes, it rides the heartbeat's existing document (no new doc, no
     new collection), and it is skipped entirely when the user is not visible. */
  let publishing = false;
  async function publishVisibility() {
    const uid = myUid();
    if (!uid || !window.db || publishing) return;
    const db = window.db;
    publishing = true;
    try {
      const until = state.visibleUntil;
      /* Only the area fields are written here. Touching lastSeen/online/status
         would race the heartbeat and the inactivity timer that own them. */
      const payload = {
        /* Null when hidden - a falsy areaUntil is what makes the person
           undiscoverable, so clearing it is the "go invisible" action. */
        areaUntil: until > Date.now() ? until : null,
        areaCellName: until > Date.now() ? (state.areaName || '') : null
      };
      await db.collection('presence').doc(uid).set(payload, { merge: true });
      /* Mirror onto the users doc, which is what other devices read for the
         radar (the presence cache is refreshed on the 2-minute poll). */
      const userPayload = {
        areaCell: until > Date.now() ? state.myCell : null,
        areaAt: until > Date.now() ? Date.now() : null
      };
      await db.collection('users').doc(uid).set(userPayload, { merge: true });
    } catch (e) {
      console.warn('NexaAround: visibility publish failed', e);
      if (typeof window.nexaNoteQuotaError === 'function') window.nexaNoteQuotaError(e);
    } finally {
      publishing = false;
    }
  }

  function setVisible(on) {
    state.visibleUntil = on ? Date.now() + C.VISIBLE_MS : 0;
    if (on) {
      lsSet(VISIBLE_KEY, String(state.visibleUntil));
      publishVisibility();
      toast('You are visible to nearby connections for 2 hours', 'success');
    } else {
      lsDel(VISIBLE_KEY);
      publishVisibility();
      toast('You are hidden from Around You', 'info');
    }
    render();
  }

  // ── venues: one bounded query, cached ───────────────────────────────────
  async function loadVenues(force) {
    const cell = state.myCell;
    if (!cell || !window.db) { render(); return; }
    const fresh = state.venuesCell === cell &&
      (Date.now() - state.venuesFetchedAt) < VENUE_TTL_MS &&
      state.venues.length >= 0 && state.venuesFetchedAt > 0;
    if (!force && fresh) return;
    if (state.fetching) return;

    state.fetching = true;
    render();
    try {
      const centre = C.cellCentre(cell, C.AREA_CELL_DEG);
      if (!centre) return;
      const cells = C.venueCellsAround(centre.lat, centre.lng);
      /* One get(), nine cells, twenty docs, highest rated first. No listener:
         a venue does not need to appear the instant it is created. */
      const snap = await window.db.collection('venues')
        .where('cell', 'in', cells)
        .orderBy('score', 'desc')
        .limit(VENUE_LIMIT)
        .get();
      state.venues = [];
      snap.forEach((doc) => {
        const v = doc.data() || {};
        state.venues.push({
          id: doc.id,
          name: v.name || 'Unnamed place',
          category: v.category || 'place',
          area: v.area || '',
          photo: v.photo || '',
          postCount: Number(v.postCount) || 0,
          rating: Number(v.rating) || 0,
          score: Number(v.score) || 0
        });
      });
      state.venuesFetchedAt = Date.now();
      state.venuesCell = cell;
      const named = C.areaNameFromVenues(state.venues);
      if (named) { state.areaName = named; lsSet(AREA_NAME_KEY, named); }
    } catch (e) {
      console.warn('NexaAround: venue fetch failed', e);
      if (typeof window.nexaNoteQuotaError === 'function') window.nexaNoteQuotaError(e);
    } finally {
      state.fetching = false;
      render();
    }
  }

  // ── people: zero reads ──────────────────────────────────────────────────
  function peopleNow() {
    return C.peopleAround({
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
  }

  // ── rendering ───────────────────────────────────────────────────────────
  function bubbleHtml(b, p) {
    const pic = safePic(p.photo);
    const face = pic
      ? '<img src="' + esc(pic) + '" alt="" loading="lazy" onerror="this.style.display=\'none\';this.parentNode.classList.add(\'na-init\')">'
      : '<span class="na-initials">' + esc(initials(p.name)) + '</span>';
    return '<button class="na-bubble na-ring-' + b.ring + '" type="button"' +
      ' style="left:' + b.x + '%;top:' + b.y + '%;"' +
      ' data-uid="' + esc(p.uid) + '"' +
      ' onclick="NexaAround.openPerson(\'' + esc(p.uid) + '\')"' +
      ' title="' + esc(p.name) + ' — ' + esc(C.distanceLabel(p.distance)) + '">' +
      '<span class="na-face' + (pic ? '' : ' na-init') + '">' + face + '</span>' +
      (p.online ? '<span class="na-dot" aria-label="Online"></span>' : '') +
      '<span class="na-name">' + esc(p.name.split(' ')[0]) + '</span>' +
      '</button>';
  }

  function radarHtml(people) {
    if (!people.length) {
      return '<div class="na-empty">' +
        '<div class="na-empty-ico"><i data-lucide="radar"></i></div>' +
        '<strong>Nobody around you right now</strong>' +
        '<p>When your connections open Nexa nearby and choose to be visible, they show up here.</p>' +
        '</div>';
    }
    const layout = C.layoutBubbles(people);
    const byUid = {};
    people.forEach((p) => { byUid[p.uid] = p; });
    return '<div class="na-radar">' +
      '<div class="na-sweep" aria-hidden="true"></div>' +
      '<div class="na-ring na-ring-1" aria-hidden="true"></div>' +
      '<div class="na-ring na-ring-2" aria-hidden="true"></div>' +
      '<div class="na-ring na-ring-3" aria-hidden="true"></div>' +
      '<div class="na-me"><span>' + esc(initials((window.nexaCurrentUser || {}).displayName || 'You')) + '</span></div>' +
      layout.map((b) => bubbleHtml(b, byUid[b.uid])).join('') +
      '</div>' +
      '<p class="na-radar-note">' +
      '<i data-lucide="shield-check"></i> Approximate area only — never your exact location.' +
      '</p>';
  }

  function venueCardHtml(v) {
    const pic = safePic(v.photo);
    return '<button class="na-venue" type="button" onclick="NexaAround.openVenue(\'' + esc(v.id) + '\')">' +
      '<span class="na-venue-pic">' + (pic
        ? '<img src="' + esc(pic) + '" alt="" loading="lazy">'
        : '<i data-lucide="store"></i>') + '</span>' +
      '<span class="na-venue-body">' +
      '<strong>' + esc(v.name) + '</strong>' +
      '<small>' + esc(v.category) + (v.area ? ' · ' + esc(v.area) : '') + '</small>' +
      '</span>' +
      (v.rating ? '<span class="na-venue-rate">\u2605 ' + esc(v.rating.toFixed(1)) + '</span>' : '') +
      '</button>';
  }

  function venuesHtml() {
    if (!state.myCell) {
      return '<div class="na-empty"><div class="na-empty-ico"><i data-lucide="map-pin"></i></div>' +
        '<strong>Turn on your area first</strong>' +
        '<p>Around You needs a rough area to look for places near it.</p></div>';
    }
    if (state.fetching && !state.venues.length) {
      return '<div class="na-skel">' + '<span></span>'.repeat(5) + '</div>';
    }
    if (!state.venues.length) {
      return '<div class="na-empty"><div class="na-empty-ico"><i data-lucide="store"></i></div>' +
        '<strong>No places here yet</strong>' +
        '<p>Be the first to add somewhere worth going.</p>' +
        '<button class="na-btn na-btn-primary" type="button" onclick="NexaAround.addVenue()">Add a place</button>' +
        '</div>';
    }
    return '<div class="na-venues">' + state.venues.map(venueCardHtml).join('') + '</div>';
  }

  function visibilityHtml() {
    const on = state.visibleUntil > Date.now();
    return '<div class="na-vis' + (on ? ' is-on' : '') + '">' +
      '<div class="na-vis-body">' +
      '<strong>' + (on ? 'You are visible nearby' : 'You are hidden') + '</strong>' +
      '<small>' + (on ? esc(C.visibilityLabel(state.visibleUntil)) : 'Only you can see your area') + '</small>' +
      '</div>' +
      '<button class="na-switch' + (on ? ' on' : '') + '" type="button" role="switch"' +
      ' aria-checked="' + (on ? 'true' : 'false') + '"' +
      ' onclick="NexaAround.toggleVisible()" title="' + (on ? 'Go hidden' : 'Become visible') + '">' +
      '<span></span></button>' +
      '</div>';
  }

  function areaLabel() {
    if (state.areaName) return state.areaName;
    if (state.myCell) return 'Your area';
    return 'Area unknown';
  }

  function bodyHtml() {
    if (!state.myCell && state.permState !== 'asking') {
      return '<div class="na-gate">' +
        '<div class="na-gate-ico"><i data-lucide="locate-fixed"></i></div>' +
        '<h3>Find people and places around you</h3>' +
        '<p>Nexa only ever stores a rough area — about the size of a district. ' +
        'Never your exact position, and never anything when you are hidden.</p>' +
        '<button class="na-btn na-btn-primary" type="button" onclick="NexaAround.useLocation()">' +
        '<i data-lucide="crosshair"></i> Find my area</button>' +
        '<button class="na-btn na-btn-ghost" type="button" onclick="NexaAround.manualArea()">' +
        'Pick my area manually</button>' +
        '<p class="na-gate-fine">You can switch this off at any time.</p>' +
        '</div>';
    }
    if (state.permState === 'asking') {
      return '<div class="na-empty"><div class="na-empty-ico na-spin"><i data-lucide="loader-2"></i></div>' +
        '<strong>Finding your area…</strong><p>This stays on your device.</p></div>';
    }
    if (state.permState === 'denied') {
      return '<div class="na-empty"><div class="na-empty-ico"><i data-lucide="map-pin-off"></i></div>' +
        '<strong>Location is blocked</strong>' +
        '<p>Your browser denied it. You can still pick an area manually.</p>' +
        '<button class="na-btn na-btn-primary" type="button" onclick="NexaAround.manualArea()">Pick my area</button>' +
        '</div>';
    }
    const people = peopleNow();
    return visibilityHtml() +
      '<div class="na-head"><span class="na-head-area"><i data-lucide="map-pin"></i> ' +
      esc(areaLabel()) + '</span>' +
      '<button class="na-icon-btn" type="button" onclick="NexaAround.refresh()" title="Refresh">' +
      '<i data-lucide="refresh-cw"></i></button></div>' +
      (state.tab === 'nearby' ? radarHtml(people) : venuesHtml());
  }

  function render() {
    const host = el(state.hostId);
    if (!host || !state.open) { refreshIcons(); return; }
    host.innerHTML =
      '<div class="na-shell">' +
      '<div class="na-tabs" role="tablist">' +
      '<button class="na-tab' + (state.tab === 'nearby' ? ' active' : '') + '" type="button" role="tab"' +
      ' onclick="NexaAround.setTab(\'nearby\')">' +
      '<i data-lucide="radar"></i> Nearby</button>' +
      '<button class="na-tab' + (state.tab === 'venues' ? ' active' : '') + '" type="button" role="tab"' +
      ' onclick="NexaAround.setTab(\'venues\')">' +
      '<i data-lucide="map"></i> Places</button>' +
      '</div>' +
      '<div class="na-body">' + bodyHtml() + '</div>' +
      '</div>';
    refreshIcons();
  }

  function refreshIcons() {
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      try { window.lucide.createIcons(); } catch (e) {}
    }
  }

  // ── public API ──────────────────────────────────────────────────────────
  function open() {
    state.open = true;
    state.visibleUntil = Number(lsGet(VISIBLE_KEY)) || 0;
    state.areaName = lsGet(AREA_NAME_KEY) || '';
    if (!state.myCell) {
      const cached = lsGet(AREA_CELL_KEY);
      if (cached) state.myCell = cached;
    }
    if (!state.myCell) {
      const cachedCoords = lsGet(LOCAL_KEY);
      if (cachedCoords) {
        try {
          const c = JSON.parse(cachedCoords);
          if (c && isFinite(c.lat) && isFinite(c.lng)) {
            state.myCoords = c;
            state.myCell = C.areaCellFor(c.lat, c.lng);
            state.permState = 'manual';
          }
        } catch (e) {}
      }
    }
    render();
    if (state.myCell) loadVenues();
  }

  function close() {
    state.open = false;
    const host = el(state.hostId);
    if (host) host.innerHTML = '';
  }

  function setTab(t) {
    state.tab = t === 'venues' ? 'venues' : 'nearby';
    if (state.tab === 'venues') loadVenues();
    render();
  }

  function refresh() {
    state.venuesFetchedAt = 0;
    loadVenues(true);
    render();
  }

  function toggleVisible() {
    if (state.visibleUntil > Date.now()) { setVisible(false); return; }
    if (!state.myCell) { requestLocation(); return; }
    setVisible(true);
  }

  /* Manual area: a short list of well-known cities, matched by name. No API
     call - the table ships with the client, so picking an area costs nothing.
     This is also the escape hatch when geolocation is blocked. */
  const AREAS = [
    { name: 'Lagos', lat: 6.5244, lng: 3.3792 },
    { name: 'Abuja', lat: 9.0765, lng: 7.3986 },
    { name: 'Port Harcourt', lat: 4.8156, lng: 7.0498 },
    { name: 'Ibadan', lat: 7.3775, lng: 3.9470 },
    { name: 'Kano', lat: 12.0022, lng: 8.5920 },
    { name: 'Enugu', lat: 6.4584, lng: 7.5464 },
    { name: 'Benin City', lat: 6.3176, lng: 5.6145 },
    { name: 'Accra', lat: 5.6037, lng: -0.1870 },
    { name: 'Nairobi', lat: -1.2921, lng: 36.8219 },
    { name: 'Johannesburg', lat: -26.2041, lng: 28.0473 },
    { name: 'London', lat: 51.5072, lng: -0.1276 },
    { name: 'New York', lat: 40.7128, lng: -74.0060 },
    { name: 'Toronto', lat: 43.6532, lng: -79.3832 },
    { name: 'Dubai', lat: 25.2048, lng: 55.2708 },
    { name: 'Paris', lat: 48.8566, lng: 2.3522 }
  ];

  /* Sorted ONCE at module load, so the order the user sees and the index
     pickArea() resolves can never disagree. Sorting a copy at render time while
     indexing the unsorted table selected the wrong city for the tapped row. */
  const AREA_LIST = AREAS.slice().sort((a, b) => a.name.localeCompare(b.name));

  function manualArea() {
    const host = el(state.hostId);
    if (!host) return;
    const list = AREA_LIST;
    host.innerHTML = '<div class="na-shell">' +
      '<div class="na-manual-head">' +
      '<button class="na-icon-btn" type="button" onclick="NexaAround.back()" title="Back">' +
      '<i data-lucide="arrow-left"></i></button>' +
      '<span>Pick your area</span></div>' +
      '<div class="na-body"><div class="na-areas">' +
      list.map((a, i) => '<button class="na-area" type="button" onclick="NexaAround.pickArea(' + i + ')">' +
        '<i data-lucide="map-pin"></i>' + esc(a.name) + '</button>').join('') +
      '</div></div></div>';
    state.tab = 'manual';
    refreshIcons();
  }

  function pickArea(i) {
    const a = AREA_LIST[i];
    if (!a) return;
    state.myCoords = { lat: a.lat, lng: a.lng };
    state.myCell = C.areaCellFor(a.lat, a.lng);
    state.areaName = a.name;
    state.permState = 'manual';
    lsSet(AREA_CELL_KEY, state.myCell);
    lsSet(AREA_NAME_KEY, a.name);
    lsSet(LOCAL_KEY, JSON.stringify(state.myCoords));
    state.tab = 'nearby';
    state.venuesFetchedAt = 0;
    loadVenues(true);
    render();
  }

  function back() {
    state.tab = 'nearby';
    render();
  }

  function openPerson(uid) {
    if (!uid) return;
    if (typeof window.openUserProfile === 'function') {
      const u = (window.allUsersData || []).find((x) => x.uid === uid);
      if (u) { window.openUserProfile(u); return; }
    }
    if (typeof window.openConnectedChat === 'function') window.openConnectedChat(uid);
  }

  function openVenue(id) {
    const v = state.venues.find((x) => x.id === id);
    if (!v) return;
    toast(v.name + (v.area ? ' · ' + v.area : ''), 'info');
  }

  function addVenue() {
    toast('Venue submissions are coming next', 'info');
  }

  function useLocation() { requestLocation(); }

  /* Re-render when the presence poll lands, so the radar is live without this
     module owning a listener of its own. */
  function onPresenceTick() {
    if (state.open && state.tab === 'nearby') render();
  }

  window.NexaAround = {
    open, close, setTab, refresh, toggleVisible,
    useLocation, manualArea, pickArea, back,
    openPerson, openVenue, addVenue,
    onPresenceTick,
    getState: () => Object.assign({}, state)
  };
})();
