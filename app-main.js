/* =========================================================================
   NEXA MESSENGER — client script
   ========================================================================= */

let currentUser = null;
let selectedUser = null;
let messageRepliedTo = null;
let editingMessageId = null;
let deferredPrompt = window.deferredPrompt || null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredPrompt = e;
  window.deferredPrompt = e;
  console.log("📱 Nexa PWA automatic install prompt captured");
});

let profileSetupRequired = false;

const CLOUD_NAME = "doasf3d1u";
const UPLOAD_PRESET = "NeuroStack";
const BACKEND_URL = window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1"
  ? "http://localhost:3000"
  : "https://nexa-backend-e6pq.onrender.com";

/* Share links point at the BACKEND's /s/:kind/:id landing page, not at
   dashboard.html or join.html. Those two are static files, so every one of
   them previewed with the same generic Nexa card — a crawler can't run JS and
   a static host can't serve a different image per link. The backend resolves
   the entity and serves per-profile/channel/group/video og: tags plus a
   generated card. NEXA_SHARE_ORIGIN is the fallback for anything that must
   never 404 (e.g. if the backend is asleep, the static page still works). */
const NEXA_SHARE_ORIGIN = BACKEND_URL;
const NEXA_STATIC_ORIGIN = "https://nexa-qydr.onrender.com";

function nexaSharePageUrl(kind, id) {
  if (!id) return NEXA_STATIC_ORIGIN + '/';
  return NEXA_SHARE_ORIGIN + '/s/' + kind + '/' + encodeURIComponent(id);
}

let selectedMusicData = null;
let musicDuration = 30;
let statusTab = 'image';
let statusFile = null;
let storyAudioElement = null;

// Story editor element positions, normalized 0..1 (x,y = centre of the element
// within the canvas). Dragging on the canvas updates these; they're saved with
// the story so the viewer can place the caption + sticker exactly where the
// author put them. Defaults match the historical layout (caption low-centre,
// sticker bottom-centre) for older stories that carry no position.
let statusCaptionPos = { x: 0.5, y: 0.62 };
/* TEXT story background. WhatsApp model: one gradient/vivid colour fills the
   whole 9:16 canvas and the words sit centred on top. Stored as a KEY so the
   value is whitelisted at render time (a tampered doc can't inject CSS), and an
   unknown/missing key falls back to the original blue so old stories render
   exactly as they always did. */
const STORY_BG_PRESETS = [
  { id: 'classic',  css: 'linear-gradient(135deg, #166fe5, #4f8fff)', ink: 'light' },
  { id: 'sunset',   css: 'linear-gradient(135deg, #ff7a3d, #e8397b)', ink: 'light' },
  { id: 'violet',   css: 'linear-gradient(135deg, #7a5cf0, #b15cff)', ink: 'light' },
  { id: 'mint',     css: 'linear-gradient(135deg, #17b978, #0f9b8e)', ink: 'light' },
  { id: 'ocean',    css: 'linear-gradient(135deg, #0f766e, #0ea5e9)', ink: 'light' },
  { id: 'rose',     css: 'linear-gradient(135deg, #f43f5e, #a21caf)', ink: 'light' },
  { id: 'midnight', css: 'linear-gradient(135deg, #1e293b, #0f172a)', ink: 'light' },
  { id: 'sand',     css: 'linear-gradient(135deg, #fde68a, #fbbf24)', ink: 'dark'  },
  { id: 'lime',     css: 'linear-gradient(135deg, #d9f99d, #86efac)', ink: 'dark'  },
  { id: 'sky',      css: 'linear-gradient(135deg, #bae6fd, #7dd3fc)', ink: 'dark'  },
  { id: 'blush',    css: 'linear-gradient(135deg, #fecdd3, #fda4af)', ink: 'dark'  },
  { id: 'paper',    css: 'linear-gradient(135deg, #f8fafc, #e2e8f0)', ink: 'dark'  },
  { id: 'ink',      css: 'linear-gradient(135deg, #111827, #374151)', ink: 'light' },
  { id: 'cocoa',    css: 'linear-gradient(135deg, #78350f, #451a03)', ink: 'light' },
  { id: 'lagos',    css: 'linear-gradient(135deg, #0ea5e9, #22c55e)', ink: 'light' },
];
let statusBgId = 'classic';

function storyBgPreset(id) {
  for (let i = 0; i < STORY_BG_PRESETS.length; i++) {
    if (STORY_BG_PRESETS[i].id === id) return STORY_BG_PRESETS[i];
  }
  return STORY_BG_PRESETS[0];
}

// True when the canvas is a text-only story (a background makes no sense on a
// photo/video — the picture is the background).
function storyBgActive() {
  return statusTab === 'text';
}

function selectStoryBg(id) {
  statusBgId = storyBgPreset(id).id;
  syncStoryBgActive();
  renderStoryTextPreview();
}

// Reflect statusBgId onto the swatches. Separate from renderStoryBgSwatches()
// (which builds the row once) so reopening the composer after picking a colour
// doesn't leave the OLD swatch highlighted.
function syncStoryBgActive() {
  document.querySelectorAll('#storyBgSwatches .story-bg-swatch').forEach(function (b) {
    b.classList.toggle('active', b.getAttribute('data-bg') === statusBgId);
  });
}

function renderStoryBgSwatches() {
  const host = document.getElementById('storyBgSwatches');
  if (!host || host.dataset.built === '1') return;
  host.dataset.built = '1';
  host.innerHTML = '';
  STORY_BG_PRESETS.forEach(function (p) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'story-bg-swatch' + (p.id === statusBgId ? ' active' : '');
    b.setAttribute('data-bg', p.id);
    b.setAttribute('aria-label', 'Background ' + p.id);
    b.style.background = p.css;
    // Listener, not an inline onclick: the swatch markup is built from data and
    // an inline handler would need quote-escaping inside the string.
    b.addEventListener('click', function () { selectStoryBg(p.id); });
    host.appendChild(b);
  });
}

/* Paint the live 9:16 preview for a text story. This is the SAME frame the
   viewer renders into, so the colour and text placement you see here is what
   gets posted. Runs on every keystroke and on every background change. */
function renderStoryTextPreview() {
  const frame = document.getElementById('statusStoryFrame');
  const stage = document.getElementById('statusPreviewWrapHost');
  const host = document.getElementById('statusPreview');
  const ta = document.getElementById('statusTextInput');
  if (!frame || !host) return;
  const show = storyBgActive();

  // The colour fills the WHOLE canvas, not a letterboxed card, so the class
  // goes on the stage as well as the frame and the frame is stretched to the
  // stage below.
  frame.classList.toggle('is-text-story', show);
  if (stage) stage.classList.toggle('is-text-story', show);

  // The "tap a tab to add a photo" placeholder must not sit on top of the
  // colour, or the preview looks like an empty box with the words buried.
  const empty = document.getElementById('statusEmptyState');
  if (empty) empty.style.display = show ? 'none' : '';

  if (!show) {
    frame.style.background = '';
    const existing = host.querySelector('.story-text-live');
    if (existing) existing.remove();
    if (typeof sizeStoryFrame === 'function') sizeStoryFrame();
    return;
  }
  const p = storyBgPreset(statusBgId);
  frame.style.background = p.css;
  let live = host.querySelector('.story-text-live');
  if (!live) {
    live = document.createElement('div');
    live.className = 'story-text-live';
    host.appendChild(live);
  }
  live.className = 'story-text-live ink-' + p.ink;
  live.innerHTML = linkify((ta && ta.value) || '') ||
    '<span class="story-text-live-hint">Type your text…</span>';
  if (typeof sizeStoryFrame === 'function') sizeStoryFrame();
}

// Show/hide the swatch row for the current tab.
function refreshStoryBgRow() {
  const row = document.getElementById('storyBgRow');
  if (row) row.style.display = storyBgActive() ? 'flex' : 'none';
  if (storyBgActive()) { renderStoryBgSwatches(); syncStoryBgActive(); }
}

let statusStickerPos = { x: 0.5, y: 0.8 };

/// Story pause/resume handling
let typingResumeTimer = null;
function pauseStory() {
  if (window.storySlideTimer) clearInterval(window.storySlideTimer);
  if (storyAudioElement && !storyAudioElement.paused) storyAudioElement.pause();
}
function resumeStory() {
  if (window.storySlideTimer) {
    clearInterval(window.storySlideTimer);
    window.storySlideTimer = setInterval(nextStorySlide, 5000);
  }
  if (storyAudioElement && storyAudioElement.paused) storyAudioElement.play().catch(() => {});
}
function handleStoryPauseOnTyping() {
  pauseStory();
}
function handleStoryResumeOnTyping() {
  clearTimeout(typingResumeTimer);
  typingResumeTimer = setTimeout(resumeStory, 800);
}
// Profile picture modal
function openProfilePic(src) {
  const modal = document.getElementById('profilePicModal');
  const img = document.getElementById('modalProfileImg');
  img.src = src;
  modal.classList.add('active');
}
function closeProfilePicModal() {
  document.getElementById('profilePicModal').classList.remove('active');
  resetMediaZoom();
}

console.log('🚀 Nexa Messenger Starting...');

firebase.initializeApp({
  apiKey: "AIzaSyBczCrV1vpJB_0DTsbBDupTXQuEV7l5IDg",
  authDomain: "mel-odix.firebaseapp.com",
  projectId: "mel-odix",
  storageBucket: "mel-odix.firebasestorage.app",
  messagingSenderId: "217595352090",
  appId: "1:217595352090:web:56696fd53ae5bb59d2eda3"
});

const auth = firebase.auth();
const db = firebase.firestore();

// Expose globals for external modules (nexa-voice-room.js) and leaderboard.
window.db = db;
window.auth = auth;
window.isUserOnline = isUserOnline;
window.allUsersData = [];
window.userPresenceCache = {};
// Expose FieldValue so nexa-voice-room.js can use arrayUnion/arrayRemove without
// importing firebase directly (it only has access to window.db).
window.db.fieldValue = firebase.firestore.FieldValue;

// Shared mic capture constraints. The legacy goog* flags are what actually
// engage Chromium's hardware AEC pipeline — a bare echoCancellation:true leaks
// speaker output back into the mic, so callers hear themselves. Use this on
// every audio capture site.
const NEXA_AUDIO_CONSTRAINTS = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
  googEchoCancellation: true,
  googEchoCancellation2: true,
  googNoiseSuppression: true,
  googAutoGainControl: true,
  googHighpassFilter: true
};

function escapeHtml(str) {
  if (!str) return "";
  return String(str).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

// Sanitize a media URL before interpolating it into HTML markup (src="…",
// style url("…"), inline handlers). Only http(s) and local blob:/data: media
// URLs are allowed — javascript:/vbscript: are dropped, and quote/backslash
// characters are stripped so the URL can't break out of its attribute.
function safeMediaUrl(url) {
  if (!url || typeof url !== "string") return "";
  const u = url.trim();
  if (/^(https?:|blob:|data:(image|video|audio)\/)/i.test(u)) {
    return u.replace(/["'`\\]/g, "");
  }
  return "";
}

// Escape a value for use INSIDE a JS string that itself lives inside an HTML
// attribute (onclick="fn('${...}')"). escapeHtml() is NOT enough there: the
// browser decodes &#39; back to a quote BEFORE the JS parser runs, so a value
// like  x');fetch('//evil')//  executes. Backslash-escaped quotes survive HTML
// decoding intact, so this is the only correct escaper for that position.
function jsStr(v) {
  const s = String(v == null ? "" : v)
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "\\'")
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/</g, "\\x3c")
    .replace(/>/g, "\\x3e");
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

// Firestore doc ids and message ids are [A-Za-z0-9_-]; strip anything else
// before interpolating one into an inline handler. Same rule the reply-quote
// jump-to-original already used.
function safeId(v) {
  return String(v == null ? "" : v).replace(/[^A-Za-z0-9_-]/g, "");
}

// ── READ-QUOTA CACHE ────────────────────────────────────────────────────────
// Firestore reads are the scarce resource on the Spark plan. This is the single
// "read once, remember locally, re-read only when stale" helper used by the
// profile / follow / reports surfaces. A cache hit costs ZERO reads.
//
//   nexaCacheRead(key, ttlMs)        -> { value, age, fresh } | null
//   nexaCacheWrite(key, value)       -> stores { v, t: Date.now() }
//   nexaCacheFetch(key, ttlMs, fn)   -> Promise<value>; runs fn() only when stale
//   nexaCacheFetchSync(key, ttlMs, fn)-> value; fn() may be sync or return a value
//
// Stale reads are ALSO returned immediately (paint fast) — the caller decides
// whether to refresh. Callers that want strictly-fresh data pass freshOnly.
const NEXA_CACHE_PREFIX = "nexa_cache_";
function nexaCacheRead(key, ttlMs) {
  try {
    const raw = localStorage.getItem(NEXA_CACHE_PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const age = Date.now() - (Number(parsed.t) || 0);
    const fresh = ttlMs == null ? true : age <= ttlMs;
    return { value: parsed.v, age: age, fresh: fresh };
  } catch (e) { return null; }
}
function nexaCacheWrite(key, value) {
  try { localStorage.setItem(NEXA_CACHE_PREFIX + key, JSON.stringify({ v: value, t: Date.now() })); } catch (e) {}
}
function nexaCacheClear(key) {
  try { localStorage.removeItem(NEXA_CACHE_PREFIX + key); } catch (e) {}
}
// Fetch-or-cache. Returns the cached value instantly when it is still fresh;
// otherwise runs fetcher() once, stores the result and returns it.
function nexaCacheFetch(key, ttlMs, fetcher) {
  const hit = nexaCacheRead(key, ttlMs);
  if (hit && hit.fresh) return Promise.resolve(hit.value);
  return Promise.resolve().then(fetcher).then(function (value) {
    if (value !== undefined) nexaCacheWrite(key, value);
    return value;
  });
}
// Synchronous flavour for cheap, non-network derivations.
function nexaCacheFetchSync(key, ttlMs, producer) {
  const hit = nexaCacheRead(key, ttlMs);
  if (hit && hit.fresh) return hit.value;
  const value = producer();
  if (value !== undefined) nexaCacheWrite(key, value);
  return value;
}
// Drop every nexa_cache_* entry (used on sign-out so a different account on the
// same device never sees the previous user's cached profiles/lists).
function nexaCacheClearAll() {
  try {
    const drop = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.indexOf(NEXA_CACHE_PREFIX) === 0) drop.push(k);
    }
    drop.forEach(k => { try { localStorage.removeItem(k); } catch (e) {} });
  } catch (e) {}
}

function linkify(text) {
  if (!text) return "";
  // Matches, in order: full URLs (http/https), bare www. links, and bare
  // domain-with-known-TLD links (with optional subdomains + path). Operates on
  // RAW text so & < > are escaped once, at insertion time — no double-escape.
  // Quotes are excluded from matches so they can never break out of href.
  const urlRe = /((?:https?:\/\/|www\.)[^\s<>"']+|[\w-]+(?:\.[\w-]+){0,3}\.(?:com|net|org|io|co|me|dev|app|link|xyz|info|biz|tv)(?:\.[a-z]{2,3})?(?:\/[^\s<>"']*)?)/gi;

  let out = "";
  let last = 0;
  let m;
  let guard = 0;
  while ((m = urlRe.exec(text)) !== null && guard++ < 500) {
    const pre = text.slice(last, m.index);
    const raw = m[0];

    // Skip emails (foo@example.com) and mid-word matches (e.g. "abc.example"):
    // keep the original text verbatim (don't drop the prefix or double-link).
    const prevChar = m.index > 0 ? text[m.index - 1] : "";
    if (prevChar === "@" || prevChar === "." || /[\w-]/.test(prevChar)) {
      out += escapeHtml(pre + raw);
      last = m.index + raw.length;
      continue;
    }

    let href = raw;
    if (!/^https?:\/\//i.test(raw)) href = "https://" + raw;

    // Strip trailing punctuation / stray closing chars from href + label.
    const cleaned = href.replace(/[),.;:!?]+$/g, "");

    out += escapeHtml(pre);
    out += `<a class="nexa-link" href="${escapeHtml(cleaned)}" target="_blank" rel="noopener noreferrer">${escapeHtml(cleaned.replace(/^https?:\/\//i, "").replace(/^www\./i, ""))}</a>`;
    last = m.index + raw.length;
  }
  out += escapeHtml(text.slice(last));
  return out;
}

// Human-readable file size for attachments.
function formatFileSize(bytes) {
  if (!bytes && bytes !== 0) return "";
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + " MB";
  return (bytes / (1024 * 1024 * 1024)).toFixed(1) + " GB";
}

// Pick an emoji icon for an attachment based on its extension.
function fileIconFor(name) {
  const ext = (name.split(".").pop() || "").toLowerCase();
  if (["jpg", "jpeg", "png", "gif", "webp", "bmp", "svg"].includes(ext)) return "🖼";
  if (["mp4", "mov", "webm", "mkv", "avi"].includes(ext)) return "🎥";
  if (["mp3", "wav", "ogg", "m4a", "aac"].includes(ext)) return "🎵";
  if (ext === "pdf") return "📕";
  if (["doc", "docx", "txt", "rtf"].includes(ext)) return "📄";
  if (["xls", "xlsx", "csv"].includes(ext)) return "📊";
  if (["ppt", "pptx"].includes(ext)) return "📽";
  if (["zip", "rar", "7z", "tar", "gz"].includes(ext)) return "🗜";
  return "📎";
}



async function showProfileSetupModal() {
  document.getElementById("profileSetupOverlay").classList.add("active");
  document.getElementById("setupNameInput").focus();
}

async function completeProfileSetup() {
  const nameInput = document.getElementById("setupNameInput");
  const displayName = nameInput.value.trim();

  if (!displayName || displayName.length < 2) {
    showNotifToast("Please enter a valid display name", "error");
    return;
  }

  if (!currentUser) {
    showNotifToast("User not authenticated", "error");
    return;
  }

  try {
    await currentUser.updateProfile({ displayName: displayName });
    await db.collection("users").doc(currentUser.uid).set({
      uid: currentUser.uid,
      email: currentUser.email,
      displayName: displayName,
      photoUrl: currentUser.photoURL || "https://i.imgur.com/HeIi0wU.png",
      createdAt: firebase.firestore.FieldValue.serverTimestamp(),
      profileSetupComplete: true
    }, { merge: true });

    document.getElementById("myName").textContent = displayName;
    document.getElementById("profileSetupOverlay").classList.remove("active");
    profileSetupRequired = false;
    showNotifToast("✓ Profile setup complete!", "success");
  } catch (error) {
    console.error("Error completing profile setup:", error);
    showNotifToast("Error saving profile: " + error.message, "error");
  }
}

async function loadProfile() {
  if (!currentUser) return;

  try {
    let doc = await db.collection("users").doc(currentUser.uid).get();
    let data = doc.data();

    // On a fresh sign-in the FCM-token merge write races this read: Firestore's
    // local view can resolve to just the written keys ({fcmToken,fcmTokens}),
    // even for a server-source get, then converges a moment later. Without this
    // retry an existing user is wrongly pushed through the "profile setup" gate.
    const named = (d) => !!(d && d.displayName && d.displayName.trim() && d.displayName !== "User");
    for (let i = 0; i < 6 && !named(data); i++) {
      await new Promise(r => setTimeout(r, 250));
      try {
        const sdoc = await db.collection("users").doc(currentUser.uid).get({ source: "server" });
        if (named(sdoc.data())) { doc = sdoc; data = sdoc.data(); }
      } catch (e) {}
    }

    let displayName = null;
    if (named(data)) {
      displayName = data.displayName;
    } else if (currentUser.displayName && currentUser.displayName.trim()) {
      displayName = currentUser.displayName;
    } else {
      profileSetupRequired = true;
      showProfileSetupModal();
      return;
    }

    const photoUrl = data?.photoUrl || currentUser.photoURL || "https://i.imgur.com/HeIi0wU.png";

    if (!data || !data.displayName || data.displayName === "User") {
      await db.collection("users").doc(currentUser.uid).set({
        uid: currentUser.uid,
        email: currentUser.email,
        displayName: displayName,
        photoUrl: photoUrl,
        createdAt: firebase.firestore.FieldValue.serverTimestamp(),
        profileSetupComplete: true
      }, { merge: true });
    }

    document.getElementById("myName").textContent = displayName;
    document.getElementById("myPic").src = photoUrl;

    // Persistent story exclusions ride on the user doc we already fetched - no
    // extra read. Must be set BEFORE startStatusListener() so the first status
    // snapshot is already filtered.
    storyExclusions = Array.isArray(data && data.storyExclusions)
      ? data.storyExclusions.slice() : [];

    renderProfileTab();
    updateStoryPrivacyUI();

    // Cache own profile so the next open paints the header before auth resolves.
    try {
      localStorage.setItem("nexa_my_profile_" + currentUser.uid,
        JSON.stringify({ name: displayName, photo: photoUrl }));
    } catch (e) {}

    console.log("✓ Profile loaded:", displayName);
  } catch (err) {
    console.error("Error loading profile:", err);
    nexaNoteQuotaError(err);
    showNotifToast("Error loading profile", "error");
  }

  loadPrefs();
  startStatusListener();
}

let notificationSettings = {
  all: true,
  messages: true,
  groups: true,
  stories: true,
  videos: true,
  calls: true,
  reactions: true,
  connections: true
};

// The individual categories the master switch drives (everything except `all`).
const NEXA_NOTIF_TYPES = ["messages", "groups", "stories", "videos", "reactions", "connections"];

// The master reads "on" only when EVERY category is on. This stays honest no
// matter how the user got there — flipped the master, or flipped each type.
function isNotifAllOn() {
  return NEXA_NOTIF_TYPES.every(k => notificationSettings[k] !== false);
}

function setAllNotif(on) {
  NEXA_NOTIF_TYPES.forEach(k => { notificationSettings[k] = on; });
  notificationSettings.all = on;
  persistNotificationSettings();
}

/* Which importance tiers may buzz the device.

   Kept under its own key because the SERVICE WORKER reads it too. A worker
   cannot see localStorage, so persistNotifTierPrefs() also mirrors the map
   into Cache Storage - see the note there. Values default from the shared
   classifier so page and worker agree when nothing is stored. */
const NEXA_NOTIF_TIERS_KEY = "nexa_notif_tiers";

function loadNotifTierPrefs() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(NEXA_NOTIF_TIERS_KEY) || "null"); } catch (e) {}
  const base = (typeof nexaNotifTierPrefs === "function")
    ? nexaNotifTierPrefs({ tiers: saved })
    : { high: true, normal: true, low: false };
  notificationSettings.tiers = base;
  return base;
}

function persistNotifTierPrefs() {
  const map = notificationSettings.tiers || {};
  try { localStorage.setItem(NEXA_NOTIF_TIERS_KEY, JSON.stringify(map)); } catch (e) {}
  /* Mirror into Cache Storage so the service worker can read it.
     A worker has no localStorage, and a push often arrives long after
     this page was closed - there is nobody to message, so the value has
     to be somewhere both contexts can see. */
  try {
    if (self.caches) {
      caches.open('nexa-notif-prefs').then(cache => {
        cache.put('/__nexa_tier_prefs', new Response(JSON.stringify(map), {
          headers: { 'Content-Type': 'application/json' }
        }));
      }).catch(() => {});
    }
  } catch (e) {}
}

function setNotifTier(tier, on) {
  if (!notificationSettings.tiers) loadNotifTierPrefs();
  notificationSettings.tiers[tier] = !!on;
  persistNotifTierPrefs();
  updateNotifTierUI();
}

function updateNotifTierUI() {
  const apply = (id, on) => {
    const el = document.getElementById(id);
    if (el) el.classList.toggle("active", on);
  };
  const t = notificationSettings.tiers || { high: true, normal: true, low: false };
  apply("tierHigh", t.high !== false);
  apply("tierNormal", t.normal !== false);
  apply("tierLow", t.low === true);
}

function toggleNotifTier(tier) {
  if (!notificationSettings.tiers) loadNotifTierPrefs();
  setNotifTier(tier, !notificationSettings.tiers[tier]);
}
window.toggleNotifTier = toggleNotifTier;
window.updateNotifTierUI = updateNotifTierUI;

function persistNotificationSettings() {
  notificationSettings.all = isNotifAllOn();
  localStorage.setItem("notificationSettings", JSON.stringify(notificationSettings));
  persistNotifTierPrefs();
  updateNotifUI();
}

function loadNotificationSettings() {
  try {
    const saved = localStorage.getItem("notificationSettings");
    if (saved) {
      notificationSettings = Object.assign({}, notificationSettings, JSON.parse(saved));
    }
  } catch (e) {}
  loadNotifTierPrefs();
  notificationSettings.all = isNotifAllOn();
  updateNotifUI();
  updateNotifTierUI();
}

function updateNotifUI() {
  const apply = (id, on) => {
    const el = document.getElementById(id);
    if (el) el.classList.toggle("active", on);
  };
  // A category can appear in TWO places (the Settings sub-page and the quick
  // Notification Settings modal) — keep both in sync, including Reactions.
  NEXA_NOTIF_TYPES.forEach(k => {
    const cap = k.charAt(0).toUpperCase() + k.slice(1);
    apply(`notif${cap}`, notificationSettings[k]);
    apply(`tabNotif${cap}`, notificationSettings[k]);
  });
  apply('tabNotifAll', isNotifAllOn());
}

function toggleNotif(key) {
  if (key === 'all') {
    const next = !isNotifAllOn();
    setAllNotif(next);
    showNotifToast(next ? 'All notifications on' : 'All notifications off', 'success');
    return;
  }
  notificationSettings[key] = !notificationSettings[key];
  persistNotificationSettings();
  showNotifToast(`${key} ${notificationSettings[key] ? 'enabled' : 'disabled'}`, 'success');
}

function openNotifSettings() {
  loadNotificationSettings();
  document.getElementById("notifSettingsModal").classList.add("active");
}

function closeNotifSettings() {
  document.getElementById("notifSettingsModal").classList.remove("active");
}

function handleNotifSettingsOverlayClick(e) {
  if (e.target === document.getElementById("notifSettingsModal")) {
    closeNotifSettings();
  }
}

document.getElementById("myPic").addEventListener("click", () => {
  document.getElementById("profileUpload").click();
});

document.getElementById("profileUpload").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file || !currentUser) return;

  try {
    const url = await uploadFile(file);
    if (url) {
      await currentUser.updateProfile({ photoURL: url });
      await db.collection("users").doc(currentUser.uid).set({
        photoUrl: url
      }, { merge: true });

      document.getElementById("myPic").src = url;
      document.getElementById("chatPic").src = url;
      showNotifToast("✓ Profile picture updated!", "success");
    }
  } catch (err) {
    showNotifToast("Failed to upload: " + err.message, "error");
  }
  e.target.value = "";
});

function saveLatestMsgState() {
  try {
    localStorage.setItem("nexa_latest_msg_time", JSON.stringify(latestMsgTime));
    localStorage.setItem("nexa_latest_msg_text", JSON.stringify(latestMsgText));
  } catch (e) {}
}

function loadLatestMsgState() {
  try {
    const savedTime = localStorage.getItem("nexa_latest_msg_time");
    const savedText = localStorage.getItem("nexa_latest_msg_text");
    if (savedTime) latestMsgTime = { ...JSON.parse(savedTime), ...latestMsgTime };
    if (savedText) latestMsgText = { ...JSON.parse(savedText), ...latestMsgText };
  } catch (e) {}
}

// Single source of truth for the one-line chat-list preview. Covers text,
// captions, every media kind, and file/document attachments — the old inline
// ternaries dropped files entirely (blank/stale preview line) and never knew
// about view-once media. Used by the chat list, the timestamp restore, the
// incoming-message listener and the open-chat footer so they never disagree.
function msgPreviewText(msg, opts) {
  if (!msg) return "Message";
  const o = opts || {};
  return msg.text || msg.caption
    || (msg.audio ? "🎤 Voice message"
      : msg.image ? (msg.isViewOnce ? "📷 View once photo" : "📷 Photo")
      : msg.video ? (msg.isViewOnce ? "🎥 View once video" : "🎥 Video")
      : msg.fileUrl ? "📎 " + (msg.fileName || "Document")
      : msg.type === "poll" ? "📊 Poll"
      : (o.none || "Message"));
}

function saveCachedUsers() {
  if (!currentUser) return;
  try {
    localStorage.setItem("nexa_cached_users_" + currentUser.uid, JSON.stringify(allUsersData));
  } catch (e) {}
}

function loadCachedUsers() {
  if (!currentUser) return;
  try {
    const saved = localStorage.getItem("nexa_cached_users_" + currentUser.uid);
    if (saved) {
      allUsersData = JSON.parse(saved);
      // Re-sanitize cached photo URLs — the cache may predate sanitization.
      allUsersData.forEach(u => {
        u.photo = safeMediaUrl(u.photo) || "https://i.imgur.com/HeIi0wU.png";
      });
      renderUsers();
    }
  } catch (e) {}
}

async function loadInitialChatTimestamps() {
  if (!currentUser) return;
  loadLatestMsgState(); // Instantly restore cached chat order from localStorage

  try {
    const [sentSnap, recvSnap] = await Promise.all([
      db.collection("chats")
        .where("from", "==", currentUser.uid)
        .orderBy("createdAt", "desc")
        .limit(50)
        .get(),
      db.collection("chats")
        .where("to", "==", currentUser.uid)
        .orderBy("createdAt", "desc")
        .limit(50)
        .get()
    ]);

    sentSnap.forEach(doc => {
      const d = doc.data();
      if (d.to && d.createdAt) {
        if (!latestMsgTime[d.to] || d.createdAt > latestMsgTime[d.to]) {
          latestMsgTime[d.to] = d.createdAt;
          latestMsgText[d.to] = msgPreviewText(d);
        }
      }
    });

    recvSnap.forEach(doc => {
      const d = doc.data();
      if (d.from && d.createdAt) {
        if (!latestMsgTime[d.from] || d.createdAt > latestMsgTime[d.from]) {
          latestMsgTime[d.from] = d.createdAt;
          latestMsgText[d.from] = msgPreviewText(d);
        }
      }
    });

    saveLatestMsgState();
    renderUsers();
  } catch (err) {
    console.warn("Initial chat timestamp fetch:", err.message);
  }
}

let accountStatusUnsub = null;
function listenCurrentAccountStatus(uid) {
  if (accountStatusUnsub) accountStatusUnsub();
  let hasLoadedOnce = false;

  accountStatusUnsub = db.collection("users").doc(uid).onSnapshot(doc => {
    if (!doc.exists) {
      if (hasLoadedOnce) {
        nexaAlert("❌ Your account has been deleted by an administrator.");
        auth.signOut().then(() => {
          window.location.href = "login.html?deleted=1";
        });
      }
      return;
    }

    hasLoadedOnce = true;
    const data = doc.data();
    if (data && data.banned === true) {
      nexaAlert("🚫 Your account has been banned by an administrator.");
      auth.signOut().then(() => {
        window.location.href = "login.html?banned=1";
      });
      return;
    }
  }, err => { console.warn("Account status listener error:", err); nexaNoteQuotaError(err); });
}


auth.setPersistence(firebase.auth.Auth.Persistence.LOCAL).catch(err => {
  console.warn("Dashboard persistence error:", err);
});

function hasWarmBootCache(uid) {
  try {
    if (!uid) return false;
    return localStorage.getItem("nexa_cached_users_" + uid) !== null
      && localStorage.getItem("nexa_connections_" + uid) !== null
      && localStorage.getItem("nexa_my_profile_" + uid) !== null;
  } catch (e) { return false; }
}

let _bootedUid = null;
auth.onAuthStateChanged(async (user) => {
  if (!user) {
    _bootedUid = null;
    if (accountStatusUnsub) accountStatusUnsub();
    try {
      localStorage.removeItem("nexa_signed_in");
      // Leftovers from the removed account switcher (see AGENTS.md).
      localStorage.removeItem("nexa_saved_accounts");
      sessionStorage.removeItem("nexa_pending_switch");
    } catch (e) {}
    /* Preserve the destination across sign-in. Without this a shared profile /
       group / channel link bounced a signed-out visitor to a bare login page and
       the deep link was lost, so the recipient never reached what was shared. */
    const here = new URLSearchParams(window.location.search);
    const wanted = ["profile", "joinGroup", "joinChannel", "video"].find(k => here.get(k));
    window.location.href = wanted
      ? "login.html?next=" + encodeURIComponent("/dashboard.html?" + wanted + "=" + here.get(wanted))
      : "login.html";
    return;
  }

  currentUser = user;
  window.currentUser = user;
  if (_bootedUid === user.uid) return;
  _bootedUid = user.uid;
  // Device-local PIN gate: shown once per browser session when App Lock is on.
  // Runs before the app paints so no chat content flashes behind the lock.
  maybeShowAppLock();
  // The voice-room module only has window.*, and its invite listener binds to
  // the real uid — tell it to (re)bind now that the real user is known so
  // cross-device voice invites actually arrive.
  if (window.NexaVoiceRoom && typeof window.NexaVoiceRoom.bindInviteListener === 'function') {
    try { window.NexaVoiceRoom.bindInviteListener(); } catch (e) {}
  }
  // Mark this device as signed-in so index.html skips the landing page and
  // bounces straight here on the next app open (WhatsApp-style).
  try {
    localStorage.setItem("nexa_signed_in", "1");
    localStorage.setItem("nexa_last_uid", user.uid);
  } catch (e) {}
  console.log("👤 User:", user.email);
  nexaBootStep('auth');
  listenCurrentAccountStatus(user.uid);
  showWelcomeToastAfterReveal(); // fired once the splash is gone, not over it
  // If this account was created via a referral link, greet them by their
  // inviter's username so the referral feels personal.
  db.collection("users").doc(user.uid).get().then(d => {
    const rb = d.exists && d.data().referredBy;
    if (rb) showNotifToast(`🎉 Welcome! You joined via @${rb}'s invite`, "success");
  }).catch(() => {});
  loadLatestMsgState();
  loadDeletedChats();
  loadCachedConnections();
  notifyNativeUser(user.uid).catch(() => {});
  // FCM init must NOT block the dashboard. On the very first sign-in the OS
  // notification-permission prompt is raised from inside initFCM and the user
  // can leave it open for a long time. Because this used to be awaited,
  // startUsersListener() below never ran until that prompt was answered — the
  // app sat on an empty chat list until the user closed and reopened it.
  initFCM(user.uid).catch(e => console.warn('FCM init failed (non-fatal):', e));
  setTimeout(maybeHandleNativeDeepLink, 1500);

  initPeerJS();

  const warm = hasWarmBootCache(user.uid);
  const profilePromise = loadProfile();
  if (warm) {
    // Capture deep-link intent BEFORE check*UrlParam strips window.location.search,
    // so warm-boot reveal never switches away from a shared video/moment/profile/post/invite.
    const _hadDeepLink = /[?&](video|profile|joinGroup|joinChannel|post)=/.test(window.location.search || '');
    // Instant smooth native-app reveal for returning users: start every live
    // listener in parallel and lift the minimal logo splash immediately on the
    // next paint frame — zero waiting on Firestore round-trips.
    startUsersListener();
    startSharedPresenceListener();
    if (typeof startChatListTypingListener === 'function') startChatListTypingListener();
    startConnectionsListener();
    startFollowsListener();
    checkProfileUrlParam();
    loadInitialChatTimestamps();
    setupHeartbeat();
    startDisappearSweep();
    initTabSwipe();
    loadUnreadCounts();
    listenIncoming();
    initPWA();
    updateOnline(true);
    if (!_hadDeepLink) maybeReopenLastChat();
    listenMyGroups();
    listenMyChannels();
    listenDiscoverChannels();
    if (!_hadDeepLink) maybeReopenLastChannel();
    syncDesktopIdle();
    checkGroupInviteUrlParam();
    checkChannelInviteUrlParam();
    checkVideoUrlParam();
    checkChannelPostUrlParam();
    requestAnimationFrame(() => {
      try {
        if (!_hadDeepLink) {
          const landOnChats = !!(selectedUser || selectedGroup || selectedChannel);
          switchTab(landOnChats ? 'chats' : 'stories');
        }
      } catch (e) {}
      nexaBootFinish();
    });
    checkReturningUserWelcome();
    checkAppUpdate();
    flushPendingPushHistory();
    return;
  }

  await profilePromise;
  nexaBootStep('profile');

  if (!profileSetupRequired) {
    startUsersListener();
    startSharedPresenceListener();
    if (typeof startChatListTypingListener === 'function') startChatListTypingListener();
    startConnectionsListener();
    startFollowsListener();
    checkProfileUrlParam();
    nexaBootStep('listeners');
    await loadInitialChatTimestamps();
    setupHeartbeat();
    startDisappearSweep();
    initTabSwipe();
    loadUnreadCounts();
    listenIncoming();
    initPWA();
    // Presence is a network WRITE and nothing in the first paint depends on it
    // (our own dot resolves from the shared presence listener a moment later).
    // Awaiting it put a full round-trip on the critical path of every open.
    updateOnline(true);
    nexaBootStep('chats');
    maybeReopenLastChat();
    listenMyGroups();
    listenMyChannels();
    listenDiscoverChannels();
    maybeReopenLastChannel(); // no-op if channels haven't arrived yet — retried in listenMyChannels
    // Desktop home screen: with no chat auto-reopened there is nothing in the
    // chat pane, so show the welcome/recents layer instead of a blank page.
    syncDesktopIdle();
    checkGroupInviteUrlParam();
    checkChannelInviteUrlParam();
    checkVideoUrlParam();
    checkChannelPostUrlParam();
    // 'community' is fired by the groups/channels snapshots themselves (see
    // _maybeBootCommunity). Firing it here would only mean "listeners started",
    // so the splash could lift before the community panes had painted and the
    // user would watch them fill in — the "not perfect when opened" symptom.
    console.log("✅ App fully ready");
    // Final milestone: let the browser paint the ready dashboard behind the
    // splash, then fade it. Reaching 100% here is what actually reveals the app.
    // The 'settle' step is the LAST barrier: it lets the freshly-ordered chat
    // list paint (and the reopened chat finish selecting) before the splash
    // lifts, so the user never sees the list re-sort or the pane pop after the
    // handoff — "everything perfect before the splash switches".
    // 'paint' must be fired before 'settle': it is a declared weight, and a
    // declared-but-unfired step caps the total below 100 so the splash never
    // lifts on its own. Both are rAF-chained so they land AFTER the browser has
    // painted the freshly-ordered chat list.
    /* Land on a known tab and paint the chrome from it. An auto-reopened
       chat or channel is content INSIDE the Chats tab (that is where the chat
       pane lives), so its presence selects Chats; otherwise the app opens on
       Home. Doing it here - before the splash lifts - means the rail, the
       mobile bar and the visible pane are already in agreement when the user
       first sees the dashboard, instead of correcting itself after the
       handoff. */
    requestAnimationFrame(() => requestAnimationFrame(() => {
      try {
        const landOnChats = !!(selectedUser || selectedGroup || selectedChannel);
        switchTab(landOnChats ? 'chats' : 'stories');
      } catch (e) {}
      nexaBootStep('paint');
      requestAnimationFrame(() => requestAnimationFrame(() => nexaBootStep('settle')));
    }));
    // Re-engagement nudge: pops a fun welcome-back popup when the user
    // returns after being offline for ~2.5+ days (once per 30 days).
    checkReturningUserWelcome();
    // One-time (per version) "new update available" prompt + menu dot.
    checkAppUpdate();
    // Pull in notifications that arrived while the app was closed so the
    // activity feed is complete, not just "since you last opened it".
    flushPendingPushHistory();
  } else {
    // First-run profile setup: there's no dashboard to wait for, so reveal the
    // setup overlay at the current progress. We deliberately do NOT push the
    // bar to 100% — 100% is reserved for a fully loaded dashboard.
    nexaBootRevealIncomplete();
  }
});

/* ── Splash → app reveal ───────────────────────────────────────────────
   The branded splash (first rendered element) fades out once the app
   signals it's ready so the underlying UI is fully initialized behind it.
   A hard timeout guarantees the interface is never hidden indefinitely,
   even if an upstream init call hangs. */
let _nexaSplashShown = false;

/* ── Real boot progress (0 → 100%) ─────────────────────────────────────
   The splash bar tracks ACTUAL init milestones instead of a fixed timer, so
   a fast connection races to 100% while a slow one crawls — and 100% really
   does mean "the dashboard is ready". Each milestone has a weight; the bar
   animates smoothly toward the achieved total and never goes backwards.
   revealNexaApp() is only called once every milestone is done (or the hard
   timeout fires), so the user never lands on a half-loaded dashboard. */
const NEXA_BOOT_STEPS = {
  auth: 15,        // Firebase session resolved
  profile: 10,     // profile doc loaded
  users: 10,       // users list ready
  connections: 10, // connections (accepted/pending) snapshot ready
  listeners: 20,   // presence + connections listeners up
  chats: 20,       // chats / unread / FCM ready
  community: 10,   // groups + channels + stories ready
  paint: 4,        // dashboard painted
  settle: 1        // final barrier: 100 is reached only AFTER the
                   // freshly-ordered chat list has painted (see below)
};
/* Must equal the sum of NEXA_BOOT_STEPS. A step declared here but never fired
   leaves the total short of 100, nexaBootFinish() never runs, and EVERY open
   silently waits out the safety timeout — which is exactly what happened when
   'paint' was added to the table without a matching nexaBootStep('paint') call
   (the total topped out at 96 and every cold start sat on the splash for the
   full 8s safety timeout). tests/splash-boot.test.js asserts this sum and that
   every declared step is actually fired. */
const NEXA_BOOT_TOTAL = 100;

let _nexaBootDone = new Set();
let _nexaBootShownPct = 0;

function nexaBootPct() {
  let sum = 0;
  _nexaBootDone.forEach(k => { sum += (NEXA_BOOT_STEPS[k] || 0); });
  return Math.min(NEXA_BOOT_TOTAL, sum);
}

// The splash no longer shows a number, so painting is just the status line.
// A slow load reads as activity ("still working") instead of a stuck counter.
function nexaBootPaint(pct) {
  const hold = document.getElementById('nexaSplashHold');
  if (hold && pct < NEXA_BOOT_TOTAL) hold.textContent = 'Loading your chats and contacts…';
}

/* Stage 2 of the splash: the wordmark, tagline, equaliser and status line fade
   up under the mark. Until this runs the splash shows the Nexa mark ALONE.

   The dwell is a floor, not a delay on the reveal: the mark is held on its own
   for SPLASH_MARK_DWELL_MS and then the text arrives. If the app boots faster
   than that the splash is already fading and the class lands on a gone node —
   harmless, and the fast path keeps its speed. It never holds the app open. */
/* `var`, not `const`/`let`, for BOTH bindings: nexaBootStep() is declared
   above this block and is called from listeners registered before it executes.
   A `const`/`let` read from there throws "Cannot access before initialization",
   and that throw would propagate out of nexaBootStep and halt the boot script —
   the same TDZ failure that once stopped the dashboard initialising at all.
   `var` hoists as undefined, so the `|| 550` keeps the intended dwell even if
   this line never ran. */
var SPLASH_MARK_DWELL_MS = 550;
var _nexaSplashStage2 = false;

function nexaSplashStage2() {
  if (_nexaSplashStage2) return;
  _nexaSplashStage2 = true;
  // Count the dwell from the FIRST PAINT, not from this call. app-main.js is
  // deferred, so on a fast open the mark may already have been on screen for
  // longer than the dwell — waiting the full 550ms again would leave a bare
  // logo sitting there for a beat it has already served.
  // Read performance off `window` consistently: the guard tested
  // window.performance but then called the bare global, which is undefined
  // in any context that supplies window without also supplying performance
  // (non-browser hosts and the boot test's vm sandbox).
  const now = (window.performance && typeof window.performance.now === "function")
    ? window.performance.now()
    : Date.now();
  const shownAt = typeof window.__nexaSplashShownAt === "number" ? window.__nexaSplashShownAt : now;
  const wait = Math.max(0, (SPLASH_MARK_DWELL_MS || 550) - (now - shownAt));
  setTimeout(() => {
    const splash = document.getElementById('nexaSplash');
    if (!splash) return;
    if (splash.classList.contains('nexa-done')) return;
    splash.classList.add('nexa-splash-stage2');
  }, wait);
}

/* Backstop: start the dwell as soon as this script runs, not only from the
   first boot milestone. The milestone path covers the normal case, but if auth
   is slow or Firebase fails to load, no milestone ever fires — and the splash
   would then show the mark alone, with no text and no sign of life, until the
   safety timeout. The guard makes this idempotent, so whichever fires first
   wins. */
if (typeof document !== 'undefined') nexaSplashStage2();

// Mark a milestone complete. Idempotent, and paints a smooth intermediate
// value so the reveal never jumps ahead of the real work.
function nexaBootStep(name) {
  if (!NEXA_BOOT_STEPS[name] || _nexaBootDone.has(name)) return;
  _nexaBootDone.add(name);
  // The first milestone means the app is really starting, so let the rest of
  // the splash fade in under the mark (see nexaSplashStage2).
  nexaSplashStage2();
  const pct = nexaBootPct();
  if (pct > _nexaBootShownPct) {
    _nexaBootShownPct = pct;
    nexaBootPaint(pct);
  }
  if (pct >= NEXA_BOOT_TOTAL) nexaBootFinish();
}

// Genuine completion: every milestone is done, so reaching here really does
// mean "the dashboard is fully loaded and the user list is showing".
function nexaBootFinish() {
  _nexaBootShownPct = NEXA_BOOT_TOTAL;
  const hold = document.getElementById('nexaSplashHold');
  if (hold) hold.textContent = '';
  nexaBootPaint(NEXA_BOOT_TOTAL);
  revealNexaApp();
}

// Safety net: if something upstream hangs we still can't trap the user behind
// the splash. We reveal at whatever progress was genuinely reached — we never
// claim completion for an app that isn't loaded.
function nexaBootRevealIncomplete() {
  revealNexaApp();
}

// The welcome toast is deferred to here so it never paints on top of the
// splash NOR on top of a half-settled dashboard during sign-in.
let _welcomeToastPending = false;
function showWelcomeToastAfterReveal() {
  _welcomeToastPending = true;
  if (_nexaSplashShown) flushWelcomeToast();
}
function flushWelcomeToast() {
  if (!_welcomeToastPending) return;
  _welcomeToastPending = false;
  try { showNotifToast("Welcome to Nexa Messenger", "info"); } catch (e) {}
}

function revealNexaApp() {
  if (_nexaSplashShown) return;
  _nexaSplashShown = true;
  const splash = document.getElementById('nexaSplash');
  if (!splash) return;
  // Give the browser one frame to paint the ready app before fading.
  requestAnimationFrame(() => {
    splash.classList.add('nexa-done');
    try { updateNavIndicator(currentTab); } catch (e) {}
    // Must outlast the .nexa-done transition (.22s) or the node disappears
    // while it is still fading and the reveal looks like a cut.
    setTimeout(() => {
      splash.style.display = 'none';
    }, 260);
    // Reveal is committing — the dashboard is settled; show the welcome then.
    setTimeout(flushWelcomeToast, 180);
  });
}
/* Safety timeout: never trap the user behind the splash if init hangs. This is
   a genuine last resort and should essentially never fire — a healthy boot
   reveals itself when the milestones complete. It is deliberately NOT the
   mechanism that ends a normal open (that was the bug: a never-fired step made
   it so). */
(function () {
  setTimeout(() => {
    try {
      const splash = document.getElementById('nexaSplash');
      if (splash && !_nexaSplashShown) nexaBootRevealIncomplete();
    } catch (e) {}
  }, 8000);
})();

/* Play the send button's "sent" pulse once — a tiny tactile confirmation
   that the message left the composer. No-op when the button isn't visible. */
function pulseSendButton() {
  const btn = document.querySelector('.btn-send');
  if (!btn) return;
  btn.classList.remove('sent');
  // Force reflow so a rapid double-send replays the animation.
  void btn.offsetWidth;
  btn.classList.add('sent');
  setTimeout(() => btn.classList.remove('sent'), 600);
}

window.showNotifToast = function(message, type = 'info') {
  const toast = document.createElement('div');
  toast.className = `notif-toast ${type}`;
  toast.textContent = message;
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 3000);
};

// ── Notification history (in-app) ──────────────────────────────────────────
// Notification history lives in localStorage (per uid), NOT Firestore. It is a
// per-device log, so keeping it local removes a write AND a read from every
// single notification — the old notifHistory/{uid} doc cost one read + one
// write per push, which is exactly the kind of Firestore traffic we are
// removing. Nothing here talks to Firestore.
const NEXA_NOTIF_HISTORY_MAX = 50;

function _nhKey() { return 'nexa_notif_history_' + (currentUser ? currentUser.uid : 'anon'); }
function _nhLoad() {
  try {
    const raw = localStorage.getItem(_nhKey());
    const obj = raw ? JSON.parse(raw) : null;
    if (obj && Array.isArray(obj.items)) return obj;
  } catch (e) {}
  return { items: [], lastViewedAt: 0 };
}
function _nhSave(obj) {
  try { localStorage.setItem(_nhKey(), JSON.stringify(obj)); } catch (e) {}
}

function notifHistoryIconFor(title) {
  const t = String(title || '').toLowerCase();
  if (!t) return '🔔';
  if (t.includes('connection')) return '🤝';
  if (t.includes('call')) return '📞';
  if (t.includes('react')) return '❤️';
  if (t.includes('story')) return '📸';
  if (t.includes('poll')) return '📊';
  if (t.includes('added to')) return '👥';
  if (t.includes('group')) return '👥';
  if (t.includes('channel') || t.includes('broadcast')) return '📣';
  if (t.includes('follow')) return '➕';
  return '💬';
}

// Push payloads carry the event kind in `data` (the human title is often just
// the sender's name, e.g. "Ada"), so derive the history icon from the flags
// first and fall back to the title heuristic.
function notifIconForData(title, data) {
  data = data || {};
  if (data.groupAdded) return '👥';
  if (data.isConnect) return '🤝';
  if (data.isMention || data.mentionAll) return '🔔';
  if (data.isStory) return '📸';
  /* Before the isVideoComment branch: a comment LIKE carries both flags, and
     matching the comment flag first labelled "liked your comment" with a 💬
     bubble instead of a heart. */
  if (data.isVideoCommentLike) return '❤️';
  if (data.isVideoComment) return '💬';
  if (data.isVideoLike) return '❤️';
  if (data.isVideoShare) return '🔗';
  if (data.isFollow) return '➕';
  if (data.isVideo) return '🎬';
  if (data.isGroup) return '👥';
  return notifHistoryIconFor(title);
}

// Map a push payload to WHERE tapping its history entry should go. Kept in one
// place so the FCM handler and the in-app message listener agree.
function notifTargetForData(data) {
  data = data || {};
  if (data.isVideo || data.isVideoComment || data.isVideoLike || data.isVideoShare) {
    const id = data.videoId || data.vid || null;
    if (!id) return { type: 'moments' };
    /* `kind` decides which feed owns the id. A Moment tapped through the old
       `type:'video'` target opened the video feed, which never contains it. */
    return {
      type: 'post',
      id: String(id),
      kind: notifIsPhotoPost(data) ? 'photo' : 'video',
    };
  }
  if (data.isStory) return { type: 'moments' };
  if (data.isGroup || data.groupAdded) {
    const id = data.chatUid || data.groupId || null;
    return id ? { type: 'group', id: String(id) } : { type: 'community' };
  }
  if (data.isConnect) return { type: 'connect' };
  if (data.isFollow) {
    return data.chatUid ? { type: 'profile', uid: String(data.chatUid) } : { type: 'connect' };
  }
  if (data.chatUid) return { type: 'chat', uid: String(data.chatUid) };
  return null;
}

// The URL the SERVICE WORKER opens when the OS notification is tapped. Mirrors
// notifTargetForData so the system notification and the in-app history land on
// the same content. Only targets the dashboard can deep-link by URL are
// expressed here; anything else opens the app root.
function notifClickAction(data) {
  const t = notifTargetForData(data);
  if (t && t.type === 'post') {
    const kind = t.kind === 'photo' ? '&kind=photo' : '';
    return '/dashboard.html?video=' + encodeURIComponent(t.id) + kind;
  }
  return '/dashboard.html';
}

/* A Moments photo and a video are the SAME Firestore collection (`videos`,
   discriminated by `kind`), but they are two different feeds with two different
   hosts. A target that only said "video" therefore dropped a Moment's tap into
   the video feed, where the id simply isn't in the query - the tap looked
   dead. Targets carry the kind so the router can pick the right feed. */
function notifIsPhotoPost(d) {
  d = d || {};
  return String(d.postKind || d.kind || '').toLowerCase() === 'photo' || d.isMoment === true;
}

/* Which "kind" a history entry belongs to, for the filter chips. Derived from
   the push flags first (a video-like title is just a name, which no title
   heuristic can classify), then the target type. */
function nhKindFor(icon, title, target) {
  const t = target && target.type;
  if (t === 'post') return target.kind === 'photo' ? 'moment' : 'video';
  if (t === 'video') return 'video';
  if (t === 'chat') return 'chat';
  if (t === 'group') return 'group';
  if (t === 'profile' || t === 'connect') return 'social';
  const i = String(icon || '');
  if (i === '\u2764\ufe0f' || i === '\ud83c\udfac' || i === '\ud83d\udd17') return 'video';
  if (i === '\ud83d\udcac') return 'video';
  if (i === '\ud83d\udcf8') return 'story';
  if (i === '\ud83d\udc65') return 'group';
  if (i === '\u2795' || i === '\ud83e\udd1d') return 'social';
  return 'other';
}

/* Drain the pushes the service worker logged while this app was closed.

   Without this, anything that happened overnight (a video like, a comment, a
   reply) existed only as a dismissed OS notification and never appeared in the
   feed. The SW parks each push in IndexedDB; we file the rows here on boot and
   let the SW clear them. Best-effort — a browser without a SW just no-ops. */
async function flushPendingPushHistory() {
  try {
    if (!('serviceWorker' in navigator) || !currentUser) return 0;
    const reg = await navigator.serviceWorker.ready;
    if (!reg || !reg.active) return 0;

    const rows = await new Promise((resolve) => {
      const ch = new MessageChannel();
      const timer = setTimeout(() => resolve([]), 4000);
      ch.port1.onmessage = (ev) => {
        clearTimeout(timer);
        const payload = ev.data || {};
        resolve(Array.isArray(payload.rows) ? payload.rows : []);
      };
      try {
        reg.active.postMessage({ type: 'nexa-notif-flush', uid: currentUser.uid }, [ch.port2]);
      } catch (e) {
        clearTimeout(timer);
        resolve([]);
      }
    });

    let filed = 0;
    const myUid = currentUser.uid;
    rows.forEach((row) => {
      const data = row.data || {};
      /* Only file pushes that are provably MINE. A cached/older service
         worker can still hand back the whole unscoped queue, and a push
         with no recipientUid cannot be attributed to anyone - filing it
         is how one account ended up showing another account's activity. */
      const forUid = row.uid || data.recipientUid || "";
      if (forUid !== myUid) return;
      const target = notifTargetForData(data);
      if (!target) return; // nothing to deep-link to; skip rather than dead-end
      recordNotificationHistory({
        icon: notifIconForData(row.title, data),
        title: row.title,
        body: row.body,
        at: Number(row.at) || Date.now(),
        target: target,
        key: data.messageId || data.msgId ||
             (String(row.title) + '|' + (target.type + ':' + (target.id || target.uid || '')))
      });
      filed++;
    });
    if (filed && window.updateNotificationHistoryBadge) window.updateNotificationHistoryBadge();
    return filed;
  } catch (e) {
    return 0;
  }
}

/* Record one notification into the activity feed.

   `key` is the dedupe identity: the SAME event delivered twice (e.g. the FCM
   foreground push and the in-app listener both firing for one message) must
   collapse to one row. It deliberately includes the target id, so two people
   commenting "nice" on different videos stay two rows — the old title+body
   comparison merged them. */
/* One call for "this happened to me": pushes the OS notification AND files the
   activity-feed row. Keeping them together is what stops the two drifting —
   video likes used to push without ever reaching the feed because only the
   push half was wired. */
function nexaNotifyEvent(title, body, target, extraData, targetUid) {
  const data = Object.assign({}, extraData || {});
  const me = currentUser ? currentUser.uid : null;
  /* Notification History is a feed of what happened TO me, so only file the row
     when the event is actually mine. These call sites all fire on the SENDER's
     device to push to someone else (targetUid = the recipient), and filing
     unconditionally meant liking a video wrote "Me liked your video" into MY
     own history - the app reporting my own action back to me as a notification.
     An explicit targetUid naming someone else is a push aimed elsewhere: send
     it and file nothing. A missing/self target is a local event, so record it. */
  const aimedElsewhere = !!(targetUid && me && targetUid !== me);
  try {
    if (target && target.type && !aimedElsewhere) {
      recordNotificationHistory({
        icon: notifIconForData(title, data),
        title: title,
        body: body,
        at: Date.now(),
        target: target,
        key: data.messageId || data.msgId ||
             (String(title) + '|' + (target.type + ':' + (target.id || target.uid || '')))
      });
    }
  } catch (e) { /* history is best-effort */ }
  try {
    if (typeof sendPushNotification === 'function') {
      sendPushNotification(title, body, targetUid || null, data);
    }
  } catch (e) { /* push is best-effort */ }
}

function recordNotificationHistory({ icon, title, body, at, target, key }) {
  try {
    if (!currentUser) return;
    const store = _nhLoad();
    const entry = {
      id: 'nh_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
      icon: icon || notifHistoryIconFor(title),
      title: String(title || 'Notification').slice(0, 120),
      body: String(body || '').slice(0, 240),
      at: at || Date.now(),
      target: (target && target.type) ? target : null
    };
    entry.kind = nhKindFor(entry.icon, entry.title, entry.target);
    // Fallback key for legacy callers that pass no explicit one.
    entry.key = String(key || (
      entry.title + '|' + entry.body + '|' +
      (entry.target ? (entry.target.type + ':' + (entry.target.id || entry.target.uid || '')) : '')
    ));

    const items = store.items || (store.items = []);
    const existing = items.find((x) => x && x.key === entry.key);
    if (existing) {
      // Same event again: keep ONE row, but refresh it and float it to the top.
      existing.at = entry.at;
      existing.icon = entry.icon;
      existing.title = entry.title;
      existing.body = entry.body;
      if (entry.target) existing.target = entry.target;
      existing.kind = entry.kind;
      const idx = items.indexOf(existing);
      if (idx > 0) { items.splice(idx, 1); items.unshift(existing); }
    } else {
      items.unshift(entry);
      store.items = items.slice(0, NEXA_NOTIF_HISTORY_MAX);
    }
    store.updatedAt = Date.now();
    _nhSave(store);
    if (window.updateNotificationHistoryBadge) window.updateNotificationHistoryBadge();
    if (window.nxRingBell) window.nxRingBell();
  } catch (e) {
    console.warn('recordNotificationHistory error:', e);
  }
}

function nhEmptyStateHtml() {
  return `
    <div style="text-align:center; padding:44px 20px;">
      <div style="font-size:38px; margin-bottom:10px;">🔕</div>
      <div style="font-size:15px; font-weight:600; color:var(--text-1);">No notifications yet</div>
      <div style="font-size:12.5px; color:var(--text-3); margin-top:4px;">Notifications you receive will show up here.</div>
    </div>`;
}

/* Which chip is selected in the activity feed. */
let notifHistoryFilter = 'all';

window.setNotifHistoryFilter = function (kind) {
  notifHistoryFilter = kind || 'all';
  document.querySelectorAll('#nhFilters .nh-filter').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.nhFilter === notifHistoryFilter);
  });
  // Repaint ONLY the list. Re-running openNotificationHistory here would
  // re-stamp lastViewedAt and mark unseen items as read just for switching tab.
  renderNotificationHistoryList();
};

/* Paint the feed for the current filter. */
function renderNotificationHistoryList() {
  const list = document.getElementById('notifHistoryList');
  if (!list) return;
  const items = (_nhLoad().items || []);
  const filtered = notifHistoryFilter === 'all'
    ? items
    : items.filter((it) => (it.kind || nhKindFor(it.icon, it.title, it.target)) === notifHistoryFilter);

  if (!filtered.length) {
    list.innerHTML = items.length
      ? `<div style="text-align:center; padding:40px 20px; color:var(--text-3); font-size:13px;">Nothing here yet.</div>`
      : nhEmptyStateHtml();
    return;
  }
  list.innerHTML = filtered.map((it) => {
    // A history entry is tappable when it knows where to go — tapping opens
    // the exact content (video / chat / group / profile / connect).
    const canGo = !!(it.target && it.target.type);
    const eid = escapeHtml(String(it.id || ''));
    return `
      <div class="nh-item${canGo ? ' nh-item-tappable' : ''}"${canGo ? ` onclick="nexaOpenNotifItem('${eid}')"` : ''}>
        <div class="nh-item-icon">${escapeHtml(it.icon || '🔔')}</div>
        <div class="nh-item-main">
          <div class="nh-item-title">${escapeHtml(it.title || '')}</div>
          ${it.body ? `<div class="nh-item-body">${escapeHtml(it.body)}</div>` : ''}
        </div>
        <div class="nh-item-time">${relTime(it.at)}</div>
      </div>`;
  }).join('');
}

window.openNotificationHistory = function () {
  const modal = document.getElementById('notifHistoryModal');
  if (!modal) return;
  modal.classList.add('active');
  if (window.lucide) lucide.createIcons();
  if (!currentUser) return;

  notifHistoryFilter = 'all';
  document.querySelectorAll('#nhFilters .nh-filter').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.nhFilter === 'all');
  });
  renderNotificationHistoryList();

  // Opening the sheet means the user has seen everything up to now.
  const store = _nhLoad();
  store.lastViewedAt = Date.now();
  _nhSave(store);
  updateNotificationHistoryBadge();
};

// Clear the whole history (empty-state + the settings badge both reset).
// Two-step confirm on the button so a stray tap can't wipe history.
window.clearNotificationHistory = function (btn) {
  if (!currentUser) return;
  if (!btn || btn.dataset.arming !== '1') {
    if (btn) {
      btn.dataset.arming = '1';
      btn.textContent = 'Sure?';
      setTimeout(() => {
        btn.dataset.arming = '';
        if (!btn.dataset.done) btn.textContent = 'Clear';
      }, 2500);
    }
    return;
  }
  btn.dataset.arming = '';
  btn.dataset.done = '1';
  btn.textContent = 'Cleared';
  setTimeout(() => { if (btn) btn.textContent = 'Clear'; }, 2000);
  _nhSave({ items: [], updatedAt: Date.now(), lastViewedAt: Date.now() });
  notifHistoryFilter = 'all';
  document.querySelectorAll('#nhFilters .nh-filter').forEach((b) => {
    b.classList.toggle('active', b.dataset.nhFilter === 'all');
  });
  renderNotificationHistoryList();
  updateNotificationHistoryBadge();
};

window.closeNotificationHistory = function () {
  const modal = document.getElementById('notifHistoryModal');
  if (modal) modal.classList.remove('active');
};

// Route a notification target to its content. Shared by the in-app history tap
// and the service-worker "notification clicked while app is open" message.
window.nexaOpenNotifTarget = function (t) {
  if (!t || !t.type) return;
  try {
    if (t.type === 'post' || t.type === 'video') {
      closeNotificationHistory();
      if (typeof switchTab === 'function') switchTab('stories');
      // Both feeds are sub-pages of Home, so the page has to be opened before
      // focusing or the feed renders into a hidden page and the tap looks dead.
      const isPhoto = t.type === 'post' && t.kind === 'photo';
      if (isPhoto) {
        if (typeof openHomeMoments === 'function') openHomeMoments();
        if (window.NexaVideos && window.NexaVideos.openFocus) {
          window.NexaVideos.openFocus(t.id, { kind: 'photo', hostId: 'nexaMomentsRoot' });
        } else if (window.nexaMomentsOpen) {
          window.nexaMomentsOpen();
        }
      } else {
        if (typeof openHomeVideos === 'function') openHomeVideos();
        if (window.NexaVideos) {
          if (window.NexaVideos.openFocus) window.NexaVideos.openFocus(t.id);
          else window.NexaVideos.open(t.id);
        }
      }
    } else if (t.type === 'moments') {
      closeNotificationHistory();
      if (typeof switchTab === 'function') switchTab('stories');
      if (typeof openHomeMoments === 'function') openHomeMoments();
    } else if (t.type === 'community') {
      closeNotificationHistory();
      if (typeof switchTab === 'function') switchTab('community');
    } else if (t.type === 'chat') {
      const u = (typeof allUsersData !== 'undefined' ? allUsersData : []).find(x => x && x.uid === t.uid);
      if (!u) { if (typeof showNotifToast === 'function') showNotifToast('That chat isn’t available yet', 'info'); return; }
      closeNotificationHistory();
      if (typeof switchTab === 'function') switchTab('chats');
      if (typeof selectChat === 'function') selectChat(u, null);
    } else if (t.type === 'group') {
      const g = (typeof myGroups !== 'undefined' ? myGroups : []).find(x => x && x.id === t.id);
      if (!g) { if (typeof showNotifToast === 'function') showNotifToast('That group isn’t available yet', 'info'); return; }
      closeNotificationHistory();
      if (typeof switchTab === 'function') switchTab('community');
      if (typeof selectGroupChat === 'function') selectGroupChat(g);
    } else if (t.type === 'profile') {
      closeNotificationHistory();
      if (typeof nexaProfileOpen === 'function') nexaProfileOpen(t.uid);
    } else if (t.type === 'connect') {
      closeNotificationHistory();
      if (typeof switchTab === 'function') switchTab('connect');
    } else if (t.type === 'settings') {
      closeNotificationHistory();
      if (typeof switchTab === 'function') switchTab('settings');
    }
  } catch (e) {
    console.warn('nexaOpenNotifTarget failed', e);
  }
};

// Tap a history entry → go to the content it is about. Resolves by the stable
// entry id first (so a notification arriving while the sheet is open can't shift
// the target), falling back to the render-time index for legacy entries.
window.nexaOpenNotifItem = function (id, index) {
  const items = (_nhLoad().items || []);
  // Prefer the stable id so a notification arriving while the sheet is open
  // cannot shift the row underneath the user's finger. The index is only a
  // fallback for entries written before ids were stable.
  let it = id ? items.find(x => x && x.id === id) : null;
  if (!it && typeof index === 'number') it = items[index];
  if (it && it.target) window.nexaOpenNotifTarget(it.target);
};

// The service worker focuses an already-open dashboard and posts this message
// when a system notification is tapped, so the tap still lands on the content
// (the SW alone can only focus the window, not route it).
if (typeof navigator !== 'undefined' && navigator.serviceWorker && navigator.serviceWorker.addEventListener) {
  navigator.serviceWorker.addEventListener('message', (ev) => {
    const d = ev && ev.data;
    if (!d || d.type !== 'nexa-open-notif') return;
    window.nexaOpenNotifTarget(notifTargetForData(d.data || {}));
  });
}

function relTime(ts) {
  if (!ts) return '';
  const diff = Date.now() - ts;
  const m = Math.floor(diff / 60000);
  if (m < 1) return 'now';
  if (m < 60) return m + 'm';
  const h = Math.floor(m / 60);
  if (h < 24) return h + 'h';
  const d = Math.floor(h / 24);
  if (d < 7) return d + 'd';
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

// Fill the small "N" count pill next to "Notification History" in the SETTINGS
// tab AND the header bell badge. Shows the number of notifications that arrived
// since lastViewedAt, i.e. the UNREAD count — opening the history (which stamps
// lastViewedAt) clears both.
window.updateNotificationHistoryBadge = function () {
  if (!currentUser) return;
  const store = _nhLoad();
  const items = store.items || [];
  const lastViewed = Number(store.lastViewedAt) || 0;
  const unread = items.filter(it => Number(it.at || 0) > lastViewed).length;

  const el = document.getElementById('notifHistoryCount');
  if (el) {
    el.textContent = unread ? String(unread) : '';
    el.style.display = unread ? '' : 'none';
  }
  const bell = document.getElementById('nxBellBadge');
  if (bell) {
    bell.textContent = unread > 99 ? '99+' : String(unread);
    bell.style.display = unread ? '' : 'none';
  }
};

// A tiny "ring" pulse on the header bell when a notification lands. Purely
// cosmetic and local — no Firestore cost.
window.nxRingBell = function () {
  const btn = document.getElementById('nxBellBtn');
  if (!btn) return;
  btn.classList.remove('nx-bell-ring');
  void btn.offsetWidth; // restart the animation
  btn.classList.add('nx-bell-ring');
  setTimeout(() => btn.classList.remove('nx-bell-ring'), 1000);
};

// The backend verifies who is calling. This runs on every message send, so it
// must stay cheap: getIdToken() resolves from the cached token and only hits the
// network near expiry. Resolves {} when signed out so a push degrades to
// "not sent" instead of throwing.
let _nexaIdTokenInFlight = null;
function nexaAuthHeader() {
  return new Promise((resolve) => {
    try {
      if (!auth || !auth.currentUser) return resolve({});
      if (_nexaIdTokenInFlight) return _nexaIdTokenInFlight.then(resolve, () => resolve({}));
      _nexaIdTokenInFlight = auth.currentUser.getIdToken()
        .then((t) => ({ Authorization: 'Bearer ' + t }))
        .catch(() => ({}));
      _nexaIdTokenInFlight
        .then((h) => resolve(h))
        .finally(() => { _nexaIdTokenInFlight = null; });
    } catch (e) {
      resolve({});
    }
  });
}

function sendPushNotification(title, body, targetUidOverride = null, extraData = {}) {
  const recipientUids = Array.isArray(extraData.recipientUids) ? extraData.recipientUids : null;
  const targetUid = targetUidOverride || (selectedUser ? selectedUser.uid : null);
  if (!recipientUids && !targetUid) return;

  const isCall = title.includes("Call") || extraData.isCall === "true";
  // Calls deliberately do NOT push a notification (product decision): the
  // in-app ringing screen + the Firestore `calls` listener handle them.
  if (isCall) return;
  const isReaction = title.toLowerCase().includes("react");
  const isGroup = extraData.isGroup === true;
  const isStory = extraData.isStory === true;
  const isVideo = extraData.isVideo === true;
  const isConnect = extraData.isConnect === true;
  // A new follower / follow request is a social event — same category as
  // connection requests, so it honours the `connections` toggle.
  const isFollow = extraData.isFollow === true;

  if (isReaction && !notificationSettings.reactions) return;
  if (isGroup && !notificationSettings.groups) return;
  if (isStory && !notificationSettings.stories) return;
  if (isVideo && !notificationSettings.videos) return;
  if (isConnect && !notificationSettings.connections) return;
  if (isFollow && !notificationSettings.connections) return;
  if (!isReaction && !isGroup && !isStory && !isVideo && !isConnect && !isFollow && !notificationSettings.messages) return;

  // Lock-screen privacy: strip the message text from the push body. Connection
  // events carry no message content, so keep their body (it's the whole point).
  if (hideNotifPreviewOn() && !isConnect && !isFollow && !isVideo) body = 'New message';

  // A single stable id for THIS notification. The receiver's service worker
  // uses it as the notification tag so that if the backend delivers the same
  // message to several of the user's FCM tokens, the resulting notifications
  // COLLAPSE into one instead of stacking (2-3 per message).
  const notifId = extraData.messageId || extraData.msgId || ('n_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8));

  /* Importance tier. Stamped onto the payload so the RECEIVER's worker can
     honour it - the receiver's own preferences are what decide, but the
     classification travels with the event. Without this the worker would
     have to re-derive the kind from the title text. */
  const tier = (typeof nexaNotifTier === "function")
    ? nexaNotifTier({
        kind: extraData.kind || "",
        isMention: extraData.isMention,
        mentionAll: extraData.mentionAll,
        isConnect: extraData.isConnect,
        isFollow: extraData.isFollow,
        isVideo: extraData.isVideo,
        isStory: extraData.isStory,
        isGroup: extraData.isGroup
      })
    : "high";

  const data = {
    senderUid: currentUser ? currentUser.uid : null,
    /* WHO this is for, stamped by the sender. The receiver's service
       worker buffers pushes that arrive while the app is closed, and one
       browser profile can hold several accounts - without a recipient id
       it cannot tell whose queue an entry belongs to, so the first
       account to open drained everybody's. */
    timestamp: String(Date.now()),
    isCall: isCall ? "true" : "false",
    messageId: notifId,
    tier: tier,
    ...extraData,
    // Re-asserted after the spread: extraData is caller-supplied, and
    // letting it choose the recipient would file this push under
    // someone else's history. The send target is the authority.
    recipientUid: targetUid || ""
  };
  // Where a tap on the OS notification should land (the SW reads this).
  if (!data.click_action) data.click_action = notifClickAction(data);
  // The fan-out list is routing info, not notification data.
  delete data.recipientUids;

  const payload = { title, body, icon: '/icon-192.png', data };
  // Group / channel / story fan out to many recipients in ONE request.
  const url = recipientUids
    ? `${BACKEND_URL}/api/send-notification-bulk`
    : `${BACKEND_URL}/api/send-notification`;
  if (recipientUids) payload.targetUids = recipientUids;
  else payload.targetUid = targetUid;

  nexaAuthHeader().then((authHeaders) => fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders },
    body: JSON.stringify(payload)
  })).then(res => {
    if (res.ok) console.log('✅ Instant push notification dispatched');
  }).catch(err => console.warn('Push notification error:', err.message));
}


// Sender-side push for a 1:1 message. Sending it here (an HTTP call to the
// backend) instead of relying ONLY on the backend's Firestore listener means a
// notification still goes out when that listener is asleep (Render free tier
// idles) and does not itself consume Firestore writes. The listener skips docs
// that carry a messageId, so the two paths can never double-notify.
function notifyPeerOfMessage(msg, opts) {
  if (!msg || !currentUser || !msg.to || msg.to === currentUser.uid) return;
  const name = (document.getElementById('myName')?.textContent
    || currentUser.displayName
    || (currentUser.email ? currentUser.email.split('@')[0] : 'Someone')).trim();
  // A multi-file batch is several messages but must read as ONE notification,
  // so the sender passes a summary ("4 attachments") instead of the per-file
  // preview. chatUid = the SENDER's uid so the recipient's native notification
  // deep-links straight into this conversation on tap.
  const preview = (opts && opts.previewText) ? opts.previewText : msgPreviewText(msg);
  sendPushNotification(name, preview, msg.to, {
    kind: 'message',
    messageId: msg.messageId,
    chatUid: currentUser.uid
  });
}

const vapidKey = "BGD7zwejdkH_EnGAfFgi872tkBWDM8-k0It7Px7QzitJ_abkqyK8d1ZEfQFslGS4TY6JXY1mylpSIH5QNDfhCRI";

// ── Native APK (WebView) bridge ───────────────────────────────────────────
// In the Android WebView shell the app is wrapped by MainActivity, which exposes
// window.NexaAndroid. We tell it the signed-in uid so it can register the native
// FCM token against users/{uid} (same backend /api/save-token the web uses).
async function notifyNativeUser(uid) {
  // Send the ID token BEFORE the uid: setUser() makes the shell register the
  // FCM token straight away, and /api/save-token rejects an unauthenticated
  // registration, so the other order would waste the first attempt.
  await pushNativeIdToken();
  try {
    if (window.NexaAndroid && typeof window.NexaAndroid.setUser === 'function') {
      window.NexaAndroid.setUser(uid, (document.getElementById('myName')?.textContent || '').trim());
    }
  } catch (e) {}
}

let _nexaNativeTokenTimer = null;
async function pushNativeIdToken() {
  if (!isNexaNativeApp() || !window.NexaAndroid
      || typeof window.NexaAndroid.setIdToken !== 'function') return;
  try {
    if (!auth || !auth.currentUser) return;
    const token = await auth.currentUser.getIdToken();
    if (token) window.NexaAndroid.setIdToken(token);
    // ID tokens expire after an hour; refresh a little before so the shell is
    // never left holding a stale one. Single timer, never stacked.
    if (_nexaNativeTokenTimer) clearTimeout(_nexaNativeTokenTimer);
    _nexaNativeTokenTimer = setTimeout(pushNativeIdToken, 45 * 60 * 1000);
  } catch (e) {}
}

// Fire a test push to THIS account's registered devices. Lets the user verify
// delivery on one device, and tells us whether the account even has a token
// registered (the usual root cause of "no notifications").
async function sendTestPush() {
  if (!currentUser) return;
  const row = document.getElementById('testPushRow');
  try {
    if (row) row.style.opacity = '0.5';
    const res = await fetch(`${BACKEND_URL}/api/test-push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(await nexaAuthHeader()) },
      body: JSON.stringify({ uid: currentUser.uid })
    });
    const data = await res.json().catch(() => ({}));
    if (!data.success) {
      showNotifToast(data.message || 'No registered devices for this account — reopen the app and allow notifications.', 'error');
    } else if (data.successCount > 0) {
      showNotifToast(`\u2705 Test sent to ${data.successCount} device(s). Background or close the app to see it.`, 'success');
    } else {
      showNotifToast('Test push reached 0 devices. Reinstall the app and allow notifications.', 'error');
    }
  } catch (e) {
    showNotifToast('Test push error: ' + e.message, 'error');
  } finally {
    if (row) row.style.opacity = '';
  }
}
window.sendTestPush = sendTestPush;

// Notification tap deep-link: the native service stores the sender uid; we hand
// it back to the web app when its data is ready. Defined globally so the native
// side can also call it via evaluateJavascript for an already-running app.
window.__nexaOpenChatFromNative = function (uid) {
  if (!uid) return;
  const u = (typeof allUsersData !== 'undefined' ? allUsersData : []).find(x => x.uid === uid);
  if (u) {
    if (typeof switchTab === 'function') switchTab('chats');
    selectChat(u, null);
  } else if (typeof showNotifToast === 'function') {
    showNotifToast('That chat isn’t available yet', 'info');
  }
};

let _nativeDeepLinkTries = 0;
function maybeHandleNativeDeepLink() {
  try {
    if (!window.NexaAndroid || typeof window.NexaAndroid.getPendingOpenUid !== 'function') return;
    const uid = window.NexaAndroid.getPendingOpenUid();
    if (uid) {
      window.__nexaOpenChatFromNative(uid);
      return; // consumed
    }
  } catch (e) {}
  // Users may not have loaded yet — retry a few times so the tap still lands.
  if (_nativeDeepLinkTries++ < 15) setTimeout(maybeHandleNativeDeepLink, 1000);
}

async function initFCM(uid) {
  if (!('serviceWorker' in navigator) || !('Notification' in window)) return null;
  try {
    const registration = await navigator.serviceWorker.register('/firebase-messaging-sw.js');
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      console.warn('🔔 Notification permission not granted');
      return null;
    }
    if (firebase.messaging.isSupported && await firebase.messaging.isSupported()) {
      const messaging = firebase.messaging();
      const token = await messaging.getToken({ vapidKey, serviceWorkerRegistration: registration });
      if (token) {
        /* Token registration goes through the backend ONLY.
         *
         * This used to also write fcmToken/fcmTokens straight onto
         * users/{uid}. The backend's /api/save-token writes the same two
         * fields plus the per-token diagnostics metadata, so the direct write
         * was redundant - and expensive: `users` is an unbounded listener, so
         * every such write is re-read by every open client. One launch per
         * user per day was costing one read per user per launch. */
        const tokenAuth = await nexaAuthHeader();
        await fetch(`${BACKEND_URL}/api/save-token`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...tokenAuth },
          body: JSON.stringify({
            uid, token,
            platform: isNexaNativeApp() ? 'android-apk' : 'web',
            ua: navigator.userAgent
          })
        }).catch(e => console.warn('Failed to save FCM token via backend:', e));
        console.log('🔔 FCM token saved:', token);
      }

      // ── Foreground message handler ──
      // Since we use data-only messages (no `notification` key),
      // FCM SDK won't auto-display anything when the app is in
      // the foreground. We handle it manually here.
      messaging.onMessage((payload) => {
        console.log('[FCM] Foreground message received:', payload);
        const data = payload.data || {};
        const title = data.title || 'Nexa Messenger';
        const body = data.body || 'You have a new message';

        // Record into the in-app notification history (self doc, capped).
        recordNotificationHistory({
          icon: notifIconForData(title, data), title, body,
          at: Number(data.timestamp) || Date.now(),
          target: notifTargetForData(data)
        });

        // Show an in-app toast
        if (typeof showNotifToast === 'function') {
          showNotifToast(`${title}: ${body}`, 'info');
        }

        // Only show a SYSTEM notification when the app is NOT focused on the
        // relevant chat. Showing one while the user is already reading that
        // chat created a duplicate (toast + system) for the same message.
        const isCall = title.includes('Call') || data.isCall === 'true';
        const sameChatOpen =
          !!selectedUser &&
          data.senderUid === selectedUser.uid &&
          document.visibilityState === 'visible' &&
          document.hasFocus();

        if (Notification.permission === 'granted' && registration && !sameChatOpen) {
          // Stable tag per message so duplicate pushes collapse into one
          // notification (e.g. backend sent to several of the user's tokens).
          const msgId = data.messageId || data.msgId || (data.senderUid ? (data.senderUid + '_' + (data.timestamp || Date.now())) : null);
          const tag = isCall ? 'nexa-incoming-call' : (data.tag || (msgId ? ('nexa-msg-' + msgId) : ('nexa-foreground-' + Date.now())));
          registration.showNotification(title, {
            body: body,
            icon: data.icon || '/icon-192.png',
            badge: data.badge || '/icon-192.png',
            tag: tag,
            data: data,
            requireInteraction: false
          });
          // Auto-dismiss after 10s (WhatsApp-style). Calls are not dismissed.
          if (!isCall) {
            setTimeout(() => {
              registration.getNotifications({ tag: tag }).then(notifs => {
                notifs.forEach(n => n.close());
              }).catch(() => {});
            }, 10000);
          }
        }
      });

      return token;
    }
  } catch (e) {
    console.warn('FCM init warning:', e.message);
  }
  return null;
}


function isStandaloneApp() {
  return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
}

// True only inside the Nexa Android shell (the APK), which tags its UA with
// "NexaMobileNative/<version>". Desktop and mobile browsers are false.
function isNexaNativeApp() {
  try { return /NexaMobileNative/.test(navigator.userAgent || ''); } catch (e) { return false; }
}

// The APK and its install page are Android-only. A desktop PC must never be
// pushed to "install the app" — the browser app IS the app there.
function isAndroidDevice() {
  try { return /Android/i.test(navigator.userAgent || ''); } catch (e) { return false; }
}

// iOS installs through Safari's Add to Home Screen — there is no .apk path and
// no beforeinstallprompt. Detection lives in nexa-ios-install.js so the
// landing page and the dashboard agree; this is a thin, safe wrapper.
function isIOSDevice() {
  try {
    if (window.NexaIosInstall && typeof window.NexaIosInstall.isIOS === 'function') {
      return window.NexaIosInstall.isIOS();
    }
    var ua = navigator.userAgent || '';
    if (/iPad|iPhone|iPod/.test(ua)) return true;
    return navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
  } catch (e) { return false; }
}

// Already running from the home screen? Then there is nothing to install.
function isIOSInstalled() {
  try {
    if (window.NexaIosInstall && typeof window.NexaIosInstall.isStandalone === 'function') {
      return window.NexaIosInstall.isStandalone();
    }
    return isStandaloneApp();
  } catch (e) { return false; }
}

// The iOS home-screen app paints the status bar over the page. `black-translucent`
// renders WHITE text, which vanishes on the light default theme, while `default`
// renders DARK text, which vanishes on the deep-blue theme. So the value has to
// follow the theme. Only the installed app is affected — Safari ignores this.
function syncIOSStatusBar(themeName) {
  try {
    const m = document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]');
    if (!m) return;
    const dark = (themeName || currentTheme) === 'nexa';
    m.setAttribute('content', dark ? 'black-translucent' : 'default');
  } catch (e) {}
}

// Hide the app-install entry points on platforms that have no install path.
// Android -> APK page; iOS -> Add to Home Screen sheet; desktop -> hidden
// ("Get app" does not apply on PC). Already-installed iOS is hidden too.
function applyPlatformVisibility() {
  const android = isAndroidDevice();
  const ios = isIOSDevice() && !isIOSInstalled();
  ['installAppRow', 'installAppGroup'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = (android || ios) ? '' : 'none';
  });
  // The copy is platform-specific: "Get the Android app" is wrong on iPhone.
  const sub = document.getElementById('installAppSub');
  if (sub) {
    sub.textContent = android ? 'Get the Android app' : 'Add to your Home Screen';
  }
  const note = document.getElementById('installAppNote');
  if (note) {
    note.textContent = android
      ? 'Download the Nexa app for Android for the best experience. You can keep using Nexa in your browser too.'
      : 'Add Nexa to your iPhone or iPad Home Screen for a full-screen app with notifications. No App Store needed.';
  }
  // On iOS the install sheet opens in-app, so the "opens an external page"
  // glyphs would be a lie. Swap them for a download / plus glyph.
  if (!android && ios) {
    ['installAppChev', 'installAppBtnIcon'].forEach(id => {
      const icon = document.getElementById(id);
      if (!icon) return;
      icon.setAttribute('data-lucide', 'plus-square');
      icon.removeAttribute('id'); // let lucide re-render replace it cleanly
    });
    try { if (window.lucide) lucide.createIcons(); } catch (e) {}
  }
}

function initPWA() {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    window.deferredPrompt = e;
    if (isAndroidDevice() && !isNexaNativeApp() && !isStandaloneApp()) {
      showPWAPopup();
    }
    try { updateAppUpdateDot(); } catch (e) {}
  });

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    window.deferredPrompt = null;
    dismissPWAPopup();
    try { updateAppUpdateDot(); } catch (e) {}
    showNotifToast('🎉 Nexa Messenger was successfully installed!', 'success');
  });

  setTimeout(() => {
    if (isAndroidDevice() && !isNexaNativeApp() && !isStandaloneApp() && !localStorage.getItem('pwaPopupDismissed')) {
      showPWAPopup();
    }
  }, 2500);

  // Hide the Android-app install rows on desktop (the browser app is the app).
  applyPlatformVisibility();

  // iOS status bar must match the CURRENT theme (see syncIOSStatusBar).
  try { syncIOSStatusBar(currentTheme); } catch (e) {}

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/firebase-messaging-sw.js')
      .then(reg => {
        console.log('✅ Unified Service Worker registered');
      })
      .catch(e => {
        console.warn('⚠ SW registration failed:', e.message);
      });
  }

  loadNotificationSettings();
}

function showPWABanner() {
  showPWAPopup();
}

function dismissPWABanner() {
  dismissPWAPopup();
}

function showPWAPopup() {
  const modal = document.getElementById('pwaModalPopup');
  if (modal) {
    modal.classList.add('active');
    if (window.lucide) lucide.createIcons();
  }
}

function dismissPWAPopup() {
  const modal = document.getElementById('pwaModalPopup');
  if (modal) modal.classList.remove('active');
  localStorage.setItem('pwaPopupDismissed', 'true');
}

async function triggerPWAInstall() {
  // The in-app install entry point opens the Android app download page
  // (nexa-install.onrender.com) — NOT a browser PWA install prompt.
  openInstallAppPage();
  dismissPWAPopup();
}

async function installPWA() {
  triggerPWAInstall();
}

async function handleLogout() {
  if (await nexaConfirm('Are you sure you want to sign out of Nexa on this device?', { title: 'Log Out', okLabel: 'Log Out', danger: true })) {
    try { localStorage.removeItem("nexa_signed_in"); } catch (e) {}
    nexaCacheClearAll(); // never leak cached profiles/lists to the next account
    auth.signOut();
  }
}

let allUsersData = window.allUsersData;
// Mirror my own users.doc into window.profileObj. It is refreshed whenever
// the users snapshot lands.
function _refreshMyProfile() {
  if (!currentUser) return;
  try {
    const me = allUsersData.find(u => u.uid === currentUser.uid);
    if (me) window.profileObj = me;
    if (me && typeof renderProfileTab === 'function') renderProfileTab();
  } catch (e) {}
}
let unreadMessages = {};
let mutedChats = {};
let favoritedChats = {};
let blockedUsers = {};
// Archived / locked rows. Keyed by the same chat key the rest of the app uses:
// a contact uid for 1:1 (getChatKey sorts and joins, so self-chat is just the
// uid) and `g_<groupId>` for groups, which keeps the two namespaces apart.
// Device-local, like mute/favourite/block — this is list organisation, not
// account state, so it lives in nexaPrefs and costs no Firestore reads.
let archivedChats = {};
let lockedChats = {};
let enterToSendPref = true;
let deletedChats = {};
let latestMsgTime = {};
let latestMsgText = {};
let userPresenceCache = window.userPresenceCache;
let userStatus = "online";
let presenceUnsubs = {};
let userToDelete = null;

function loadDeletedChats() {
  if (!currentUser) return;
  try {
    const saved = localStorage.getItem("nexa_deleted_chats_" + currentUser.uid);
    if (saved) deletedChats = JSON.parse(saved);
    else deletedChats = {};
  } catch (e) {
    deletedChats = {};
  }
}

function saveDeletedChats() {
  if (!currentUser) return;
  try {
    localStorage.setItem("nexa_deleted_chats_" + currentUser.uid, JSON.stringify(deletedChats));
  } catch (e) {}
}

function openDeleteChatModal(user) {
  if (!user) return;
  userToDelete = user;
  const name = user.displayName || user.name || "User";
  const nameEl = document.getElementById("deleteChatTargetName");
  if (nameEl) nameEl.textContent = name;
  const modal = document.getElementById("deleteChatModal");
  if (modal) modal.classList.add("active");
}

function closeDeleteChatModal() {
  userToDelete = null;
  const modal = document.getElementById("deleteChatModal");
  if (modal) modal.classList.remove("active");
}

function confirmDeleteChat() {
  if (!userToDelete || !currentUser) return;
  const uid = userToDelete.uid;
  deletedChats[uid] = true;
  saveDeletedChats();

  // Clear this user's unread state so it stops counting toward the Chats-tab
  // total badge (and isn't left lingering as read:false in Firestore).
  delete unreadMessages[uid];
  updateTotalUnreadBadge();
  markRead(uid);

  if (selectedUser && selectedUser.uid === uid) {
    selectedUser = null;
    setLastOpenChat(null);
    clearChatMsgCache(uid);
    const chatNameEl = document.getElementById("chatName");
    if (chatNameEl) chatNameEl.textContent = "Select a conversation";
    setChatHandle("");
    const msgBox = document.getElementById("messages");
    if (msgBox) msgBox.innerHTML = '<div class="empty-chat"><div class="empty-chat-icon">💬</div><div style="font-size: 16px; font-weight: 600;">Nexa Messenger</div><div style="font-size: 13px; color: var(--text-3);">Select a user to start chatting</div></div>';
    if (window.innerWidth <= 768) {
      closeMobileChat();
    }
    syncDesktopIdle();
  }

  renderUsers();
  closeDeleteChatModal();
  showNotifToast("Chat removed from user list", "info");
}

/* Presence budget — the numbers here decide how many users the free tier holds.
 * Spark allows 50k reads + 20k writes PER DAY, which is far less than it sounds:
 * 20k writes/day is ~14 writes a minute for the ENTIRE app, and a single open
 * device beating once a minute spends 1,440 of those writes a day on its own.
 * So the intervals below are a resource decision, not a taste decision — see
 * AGENTS.md for the ceiling table before shortening any of them.
 *   heartbeat 120s -> 720 writes per user per day
 *   poll      120s -> only while the tab is visible, bounded to online users
 *   timeout   300s -> 2.5x the beat, so one missed tick never flickers offline
 */
const PRESENCE_TIMEOUT_MS = 300000;

// Online = the user's app is actively heartbeating RIGHT NOW. The heartbeat
// writes lastSeen every ~60s while the app/tab is alive, so a user is online
// iff lastSeen is fresher than PRESENCE_TIMEOUT_MS. The 150s window gives a
// comfortable margin around the 60s heartbeat (2.5x) so a single missed tick
// doesn't flicker a user offline, while a truly closed app goes offline
// within ~150s even if beforeunload didn't fire (mobile beforeunload/pagehide
// is unreliable, so a stale lastSeen is the real signal). An explicit offline
// flag wins immediately.
// Do NOT short-circuit on `online === true` alone — that flag stays true
// forever when a mobile tab is swiped away without firing beforeunload.
function isUserOnline(pdata) {
  if (!pdata) return false;
  if (pdata.online === false || pdata.status === "offline") return false;
  const lastSeen = pdata.lastSeen || pdata.last_seen || 0;
  if (!lastSeen) return false;
  return (Date.now() - lastSeen) < PRESENCE_TIMEOUT_MS;
}

function updateUserOnlineDot(uid, pdata) {
  const dot = document.getElementById(`dot-${uid}`);
  const online = isUserOnline(pdata);
  if (dot) dot.classList.toggle("online", online);
}

// Surface a Firestore quota/limit error as the friendly maintenance screen
// (see maintenance.js). No-op when that module isn't loaded.
function nexaNoteQuotaError(err) {
  try { if (window.NexaMaintenance) window.NexaMaintenance.check(err); } catch (e) {}
}

let _usersFetchInFlight = false;
let _usersLastFetchAt = 0;
const USERS_REFRESH_TTL_MS = 10 * 60 * 1000; // 10 min cache window

function startUsersListener(force) {
  loadCachedUsers();
  if (_usersFetchInFlight) return;
  if (!force && _usersLastFetchAt && (Date.now() - _usersLastFetchAt) < USERS_REFRESH_TTL_MS && allUsersData.length) {
    renderUsers();
    nexaBootStep('users');
    return;
  }
  _usersFetchInFlight = true;
  if (usersListenerUnsub) { try { usersListenerUnsub(); } catch (e) {} usersListenerUnsub = null; }

  // One-shot .get() instead of a permanent full-collection onSnapshot listener:
  // previously every user update (bio/photo/token/followCount) re-fired reads on
  // ALL open clients, and retries never cleared usersListenerUnsub (spawning
  // duplicate listeners). Caching + 10-min TTL cuts Spark-plan reads massively.
  db.collection("users").get().then(snap => {
    _usersFetchInFlight = false;
    _usersLastFetchAt = Date.now();
    _usersListenerRetry = 0;
    allUsersData = [];
    const seenUids = new Set();

    snap.forEach(doc => {
      if (doc.id !== currentUser.uid) {
        const uid = doc.id;
        seenUids.add(uid);
        const d = doc.data();
        let displayName = null;

        if (d.displayName && d.displayName.trim() && d.displayName !== "User") {
          displayName = d.displayName;
        } else if (d.name && d.name.trim()) {
          displayName = d.name;
        } else {
          displayName = d.email ? d.email.split('@')[0] : "User";
        }

        allUsersData.push({
          uid: uid,
          ...d,
          displayName: displayName,
          photo: safeMediaUrl(d.photoUrl || d.photo) || "https://i.imgur.com/HeIi0wU.png"
        });
      }
    });

    // Keep window.allUsersData in sync (same reference) for external modules.
    window.allUsersData = allUsersData;
    _refreshMyProfile();

    saveCachedUsers();
    renderUsers();
    _usersListenerRetry = 0;
    // The chat list is the real "ready" signal — the dashboard is only worth
    // revealing once the user list has actually arrived from Firestore.
    nexaBootStep('users');
  }).catch(err => {
    _usersFetchInFlight = false;
    console.error('Users fetch error:', err);
    nexaNoteQuotaError(err);
    const isQuota = err && (err.code === 'resource-exhausted' || /quota|resource-exhausted/i.test(String(err.message || '')));
    // Never retry-storm when already over the Spark-plan quota.
    if (!isQuota) {
      _usersListenerRetry += 1;
      if (_usersListenerRetry <= 2) {
        setTimeout(() => { startUsersListener(true); }, 3000 * _usersListenerRetry);
        return;
      }
    }
    renderUsers();
    nexaBootStep('users');
  });
}
let usersListenerUnsub = null;
let _usersListenerRetry = 0;

// Presence — feeds userPresenceCache for the whole app (online dots,
// chat-header last seen, the Live invite list).
// Do NOT re-introduce per-user presence/{uid} doc listeners OR a second
// full-collection presence listener — each duplicates reads.
let presencePollTimer = null;
let presencePollInFlight = null;

/* Presence is POLLED as a bounded query, never listened to as a full collection.
 *
 * The old design subscribed to the whole presence collection. Every
 * heartbeat from every user re-fires that listener for every other open client,
 * so reads grew as N x N: ~25 daily actives meant roughly a million reads a
 * day against a 50k free-tier limit. That fan-out is what exhausted the quota.
 *
 * Nothing about a heartbeat is urgent. A dot reads "online" when lastSeen is
 * fresher than PRESENCE_TIMEOUT_MS, so being pushed every individual change
 * bought nothing that a once-a-minute question does not buy. We instead ask for
 * just the users seen inside a 120s window: a handful of documents, refreshed
 * every 60s. Cost is (users genuinely online) reads per minute — flat, and no
 * longer multiplied by how many people are also watching.
 *
 * Users missing from a result are deliberately left in the cache; isUserOnline()
 * ages them out locally on freshness, so nobody lingers as a stale green dot.
 * The 10s ticker re-evaluates dots between polls. */
const PRESENCE_POLL_MS = 120000;
// Slightly UNDER the freshness timeout: querying the full 150s window on a 60s
// beat could shave a few seconds past the boundary and drop someone who is in
// fact online. The 30s of slack guarantees every online user is returned.
const PRESENCE_WATCH_MS = PRESENCE_TIMEOUT_MS - 60000;

async function pollPresenceOnce() {
  if (!db || !currentUser) return;
  if (document.visibilityState !== "visible") return;
  if (presencePollInFlight) return presencePollInFlight;
  const since = Date.now() - PRESENCE_WATCH_MS;
  presencePollInFlight = (async () => {
    try {
      const snap = await db.collection("presence")
        .where("lastSeen", ">=", since)
        .get();
      snap.forEach(doc => {
        const pdata = doc.data() || {};
        userPresenceCache[doc.id] = pdata;
        updateUserOnlineDot(doc.id, pdata);
      });
      if (selectedUser) updateChatHeaderPresence(userPresenceCache[selectedUser.uid]);
      scheduleRender();
    } catch (err) {
      console.error("Presence poll error:", err);
      nexaNoteQuotaError(err);
    } finally {
      presencePollInFlight = null;
    }
  })();
  return presencePollInFlight;
}

/* Presence stops entirely while the tab is hidden: none of it is visible there,
 * and the ticker keeps flipping stale peers to offline with no polling at all.
 * Re-attaching polls immediately instead of waiting for the next tick, because
 * a cache built before backgrounding may be minutes out of date. */
function attachSharedPresence() {
  if (!db || !currentUser) return;
  if (document.visibilityState !== "visible") return;
  if (!presencePollTimer) {
    presencePollTimer = setInterval(pollPresenceOnce, PRESENCE_POLL_MS);
  }
  pollPresenceOnce();
}

function detachSharedPresence() {
  if (presencePollTimer) {
    clearInterval(presencePollTimer);
    presencePollTimer = null;
  }
}

/* Preserve the historical entry point: callers expect presence to be live
   after this returns, and it is - as long as the tab is visible. */
function startSharedPresenceListener() {
  attachSharedPresence();
}

// ── Live chat-list typing preview (1:1 + groups) ──
// Uses ONE single sparse listener: where("typing", "==", true).
// - Zero extra Firestore writes (reuses existing typing/{me} docs).
// - No composite index needed (single-field equality).
// - Returns 0 docs when nobody is typing.
// - Auto-detaches when the tab is hidden to protect Spark quota.
const LIST_TYPING_STALE_MS = 12000;
window._listTypingDirect = window._listTypingDirect || {};
window._listTypingGroup = window._listTypingGroup || {};
let _chatListTypingUnsub = null;
let _chatListTypingPruneTimer = null;

function _pruneListTypingMaps() {
  const now = Date.now();
  let changedDirect = false;
  let changedGroup = false;
  for (const uid in window._listTypingDirect) {
    if (now - window._listTypingDirect[uid] > LIST_TYPING_STALE_MS) {
      delete window._listTypingDirect[uid];
      changedDirect = true;
    }
  }
  for (const gid in window._listTypingGroup) {
    if (now - window._listTypingGroup[gid].ts > LIST_TYPING_STALE_MS) {
      delete window._listTypingGroup[gid];
      changedGroup = true;
    }
  }
  if (changedDirect && typeof scheduleRenderUsers === 'function') scheduleRenderUsers();
  if (changedGroup && typeof renderCommunityGroups === 'function') renderCommunityGroups();
}

function stopChatListTypingListener() {
  if (_chatListTypingUnsub) {
    try { _chatListTypingUnsub(); } catch (e) {}
    _chatListTypingUnsub = null;
  }
  if (_chatListTypingPruneTimer) {
    clearInterval(_chatListTypingPruneTimer);
    _chatListTypingPruneTimer = null;
  }
}

function startChatListTypingListener() {
  if (!currentUser || !window.db || _chatListTypingUnsub) return;
  if (document.visibilityState === 'hidden') return;
  _chatListTypingUnsub = db.collection("typing")
    .where("typing", "==", true)
    .onSnapshot(snap => {
      const now = Date.now();
      const nextDirect = {};
      const nextGroup = {};
      snap.forEach(doc => {
        const uid = doc.id;
        if (!uid || uid === currentUser.uid) return;
        const d = doc.data() || {};
        const ts = Number(d.timestamp) || now;
        if (now - ts > LIST_TYPING_STALE_MS) return;
        if (d.typingGroup) {
          const u = (typeof usersCache !== 'undefined' && usersCache && usersCache[uid]) ||
            (Array.isArray(window.allUsers) ? window.allUsers.find(x => x && x.uid === uid) : null);
          const rawName = (u && u.displayName) ? String(u.displayName).trim() : '';
          nextGroup[d.typingGroup] = {
            uid,
            name: rawName ? rawName.split(/\s+/)[0] : '',
            ts
          };
        } else if (d.to === currentUser.uid) {
          nextDirect[uid] = ts;
        }
      });

      const directChanged = Object.keys(nextDirect).sort().join(',') !== Object.keys(window._listTypingDirect).sort().join(',');
      const groupChanged = Object.keys(nextGroup).sort().join(',') !== Object.keys(window._listTypingGroup).sort().join(',');
      window._listTypingDirect = nextDirect;
      window._listTypingGroup = nextGroup;

      if (directChanged && typeof scheduleRenderUsers === 'function') scheduleRenderUsers();
      if (groupChanged && typeof renderCommunityGroups === 'function') renderCommunityGroups();
    }, () => {});

  if (!_chatListTypingPruneTimer) {
    _chatListTypingPruneTimer = setInterval(_pruneListTypingMaps, 4000);
  }
}

if (!window._chatListTypingVisHooked) {
  window._chatListTypingVisHooked = true;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      stopChatListTypingListener();
    } else if (currentUser) {
      startChatListTypingListener();
    }
  });
}

// Render coalescer: collapses a burst of renderUsers() calls (e.g. when many
// presence docs change at once during a heartbeat wave) into ONE render per
// animation frame. This is the single biggest "feels instant, no jank" win —
// without it, 50 presence changes fire 50 synchronous renderUsers() calls,
// each re-sorting + re-querying the whole user list, causing visible lag.
// Only data-change paths use this; imperative callers that need an immediate
// update (selectChat, toggling favorites) call renderUsers() directly.
let _renderScheduled = false;
function scheduleRender() {
  if (_renderScheduled) return;
  _renderScheduled = true;
  requestAnimationFrame(() => {
    _renderScheduled = false;
    renderUsers();
  });
}

function setChatHandle(text) {
  const el = document.getElementById("chatHandle");
  if (el) {
    if (text) {
      el.textContent = text;
      el.style.display = "block";
    } else {
      el.textContent = "";
      el.style.display = "none";
    }
  }
}

// The 1:1 Chats tab shows ONLY accepted connections (+ the pinned self-chat).
// Everyone else is discoverable in the Connect tab. Search here is scoped to
// connections too (renderSearchResults), so the tab never surfaces a stranger.
function renderUsers() {
  const q = document.getElementById("userSearch")?.value.trim().toLowerCase() || "";
  let list = allUsersData.filter(u => !blockedUsers[u.uid] && isConnectedTo(u.uid));
  if (!q) list = list.filter(u => !deletedChats[u.uid]);
  // Archived rows live in the Archived section, not the main list. A search
  // still finds them (same rule as deleted chats) so archiving never makes a
  // conversation unfindable.
  if (!q) list = list.filter(u => !isArchivedChat(contactChatKey(u.uid)));
  // "Still loading" (users or connections not in yet) must never read as
  // "no connections" — otherwise a cold start flashes "No users found"
  // before the connections snapshot lands.
  const loading = list.length === 0 && !(allUsersData.length > 0 && _connectionsReady());
  renderUserList(list, loading);
}

// Tracks the uid order of the last painted user list so a re-render can tell
// whether the visible order actually changed (currently informational only).
let lastRenderedUserOrder = "";

function renderUserList(list, loading) {
  const box = document.getElementById("users");
  if (!box) return;

  const q = document.getElementById("userSearch")?.value.trim().toLowerCase() || "";
  list = (list || []).filter(u => !blockedUsers[u.uid]);
  if (q) {
    const digits = q.replace(/\D/g, "");
    list = list.filter(u => {
      const name = (u.displayName || "").toLowerCase();
      const handle = (u.username || "").toLowerCase();
      if (q.startsWith("@")) {
        const bare = q.slice(1);
        return handle === bare || handle.includes(bare) || name.includes(bare);
      }
      return name.includes(q) || handle.includes(q) || (digits && (u.phone || "").replace(/\D/g, "").includes(digits));
    });
  }

  const userMetrics = new Map();
  list.forEach(u => {
    const time = latestMsgTime[u.uid] || 0;
    userMetrics.set(u.uid, {
      fav: favoritedChats[u.uid] ? 1 : 0,
      time: time,
      hasMsg: time > 0 ? 1 : 0,
      online: isUserOnline(userPresenceCache[u.uid]) ? 1 : 0,
      name: (u.displayName || "").toLowerCase()
    });
  });

  list.sort((a, b) => {
    const mA = userMetrics.get(a.uid);
    const mB = userMetrics.get(b.uid);
    if (mA.fav !== mB.fav) return mB.fav - mA.fav;
    if (mA.hasMsg !== mB.hasMsg) return mB.hasMsg - mA.hasMsg;
    if (mA.time !== mB.time) return mB.time - mA.time;
    if (mA.online !== mB.online) return mB.online - mA.online;
    return mA.name.localeCompare(mB.name);
  });

  // WhatsApp-style "Message yourself" pinned self-contact, always at the very
  // top, only when there is no active search query (so searching still works).
  const selfContact = (!q && currentUser) ? getSelfContact() : null;

  if (!list.length && !selfContact) { 
    box.innerHTML = loading
      ? '<div class="no-users">⏳ Loading your chats…</div>'
      : '<div class="no-users">👋 No users found</div>'; 
    lastRenderedUserOrder = "";
    renderArchivedChats();
    return; 
  }

  const fullList = selfContact ? [selfContact, ...list] : list;
  const currentOrder = fullList.map(u => u.uid).join(",");
  const orderChanged = currentOrder !== lastRenderedUserOrder;
  lastRenderedUserOrder = currentOrder;

  // Clear loading/empty state placeholder if users are found
  const noUsersEl = box.querySelector(".no-users");
  if (noUsersEl) {
    noUsersEl.remove();
  }

  renderArchivedChats();

  // Build a uid -> node map ONCE so the render below is O(n) instead of doing
  // a querySelector() per user (the old O(n^2) which made every re-render drag
  // once the list grew).
  const existingNodes = new Map();
  box.querySelectorAll(".user-item").forEach(item => {
    existingNodes.set(item.dataset.uid, item);
  });
  const validUids = new Set(fullList.map(u => u.uid));
  existingNodes.forEach((item, uid) => {
    if (!validUids.has(uid)) item.remove();
  });

  fullList.forEach((user, idx) => {
    const name = escapeHtml(user.displayName || "User");
    const photo = user.photo || "https://i.imgur.com/HeIi0wU.png";
    const unread = unreadMessages[user.uid] || 0;
    const t = latestMsgTime[user.uid];
    const timeStr = t ? formatTime(t) : "";
    const pdata = userPresenceCache[user.uid];
    const online = isUserOnline(pdata);
    const isSelf = !!user.isSelf;
    const isTypingDirect = !isSelf && !!(window._listTypingDirect && window._listTypingDirect[user.uid]);
    const prevText = isTypingDirect
      ? "typing…"
      : (isSelf
          ? (latestMsgText[user.uid] || "Message yourself")
          : (latestMsgText[user.uid] || "Tap to chat"));
    const isSelected = selectedUser && selectedUser.uid === user.uid;

    let el = existingNodes.get(user.uid);

    if (!el) {
      el = document.createElement("div");
      el.className = "user-item" + (isSelected ? " active" : "") + (isSelf ? " self-chat-item" : "") + (unread > 0 ? " has-unread" : "");
      el.dataset.uid = user.uid;
      el.innerHTML = `
        <div class="user-avatar-wrap">
          <img src="${photo}" class="user-avatar" loading="lazy" decoding="async" onerror="this.src='https://i.imgur.com/HeIi0wU.png'">
          <div class="status-dot ${online ? 'online' : ''}" id="dot-${user.uid}"></div>
        </div>
        <div class="user-info">
          <div class="user-name">${isSelf ? '📝 ' : (favoritedChats[user.uid] ? '⭐ ' : '')}${isLockedChat(contactChatKey(user.uid)) ? '🔒 ' : ''}${name}</div>
          <div class="user-handle" id="handle-${user.uid}" ${user.username && user.username !== (user.displayName || '').toLowerCase() ? '' : 'style="display:none"'}>${user.username && user.username !== (user.displayName || '').toLowerCase() ? '@' + escapeHtml(user.username) : ''}</div>
          <div class="user-preview${isTypingDirect ? ' is-typing' : ''}" id="prev-${user.uid}">${escapeHtml(prevText)}</div>
        </div>
        <div class="user-meta">
          <div class="user-time">${timeStr}</div>
          ${unread > 0 ? `<div class="unread-badge">${unread > 99 ? '99+' : unread}</div>` : ''}
        </div>
      `;
    } else {
      el.className = "user-item" + (isSelected ? " active" : "") + (isSelf ? " self-chat-item" : "");
      
      const dot = el.querySelector(`.status-dot`);
      if (dot) dot.className = `status-dot ${online ? 'online' : ''}`;
      
      const nameEl = el.querySelector(`.user-name`);
      if (nameEl) nameEl.innerHTML = `${isSelf ? '📝 ' : (favoritedChats[user.uid] ? '⭐ ' : '')}${isLockedChat(contactChatKey(user.uid)) ? '🔒 ' : ''}${name}`;

      const handleEl = el.querySelector(`.user-handle`);
      if (handleEl) {
        const h = (user.username && user.username !== (user.displayName || '').toLowerCase()) ? '@' + user.username : '';
        if (handleEl.textContent !== h) handleEl.textContent = h;
        handleEl.style.display = h ? '' : 'none';
      }
      
      const prevEl = el.querySelector(`.user-preview`);
      if (prevEl) {
        if (prevEl.textContent !== prevText) prevEl.textContent = prevText;
        prevEl.classList.toggle("is-typing", isTypingDirect);
      }
      
      const timeEl = el.querySelector(`.user-time`);
      if (timeEl && timeEl.textContent !== timeStr) timeEl.textContent = timeStr;
      
      let badge = el.querySelector(`.unread-badge`);
      if (unread > 0) {
        if (!badge) {
          badge = document.createElement("div");
          badge.className = "unread-badge";
          const metaBox = el.querySelector(".user-meta");
          if (metaBox) metaBox.appendChild(badge);
        }
        if (badge) badge.textContent = unread > 99 ? '99+' : unread;
      } else if (badge) {
        badge.remove();
      }
      el.classList.toggle("has-unread", unread > 0);
    }

    el._userData = user;

    if (!el.dataset.boundLongPress) {
      el.dataset.boundLongPress = "true";
      let pressTimer = null;
      let isLongPress = false;

      el.addEventListener("touchstart", (e) => {
        if (el._userData && el._userData.isSelf) return; // no actions on self-chat
        isLongPress = false;
        clearTimeout(pressTimer);
        pressTimer = setTimeout(() => {
          isLongPress = true;
          if (navigator.vibrate) navigator.vibrate(40);
          if (el._userData) openChatActionSheet(el._userData);
        }, 500);
      }, { passive: true });

      el.addEventListener("touchend", () => clearTimeout(pressTimer), { passive: true });
      el.addEventListener("touchmove", () => clearTimeout(pressTimer), { passive: true });
      el.addEventListener("touchcancel", () => clearTimeout(pressTimer), { passive: true });

      el.addEventListener("contextmenu", (e) => {
        if (el._userData && el._userData.isSelf) return; // no actions on self-chat
        e.preventDefault();
        e.stopPropagation();
        if (el._userData) openChatActionSheet(el._userData);
      });

      el.addEventListener("click", (e) => {
        if (isLongPress) {
          e.preventDefault();
          e.stopPropagation();
          isLongPress = false;
          return;
        }
        if (el._userData) selectChat(el._userData, el);
      });
    }

    const currentChild = box.children[idx];
    if (currentChild !== el) {
      box.insertBefore(el, currentChild || null);
    }
  });
}

let searchUsersTimer = null;
function searchUsers() {
  clearTimeout(searchUsersTimer);
  searchUsersTimer = setTimeout(() => {
    renderSearchResults();
  }, 100);
}

// Chats-tab search is scoped to your connections (global user discovery now
// lives in the Connect tab), so the list never surfaces a non-connection.
function renderSearchResults() {
  const q = document.getElementById("userSearch")?.value.trim().toLowerCase() || "";
  if (!q) { renderUsers(); return; }
  const list = (allUsersData || []).filter(u => isConnectedTo(u.uid));
  const matches = list.filter(u => {
    const name = (u.displayName || "").toLowerCase();
    const handle = (u.username || "").toLowerCase();
    const digits = q.replace(/\D/g, "");
    if (q.startsWith("@")) {
      const bare = q.slice(1);
      return handle === bare || handle.includes(bare) || name.includes(bare);
    }
    return name.includes(q) || handle.includes(q) || (digits && (u.phone || "").replace(/\D/g, "").includes(digits));
  });
  renderUserList(matches);
}

/* =========================================================================
   CONNECT — connection-gated 1:1 chat
   One Firestore doc per user pair in the `connections` collection, id =
   the two uids sorted and joined with "_". status "pending" until the
   recipient accepts, then "accepted". The 1:1 Chats tab shows ONLY accepted
   connections (+ the self-chat); everyone else lives in the Connect tab.
   Stories are visible only to connections.
   ========================================================================= */
let myConnections = {};        // otherUid -> {id, status, from, to, otherUid, createdAt, updatedAt}
let connectListenerUnsub = null;
let connectMigrationDone = false;
let activeConnectSubTab = 'connected';
let activeMomentsSubTab = 'stories';
// True once the connections snapshot has delivered at least one result. Gates
// both the boot progress and the "No users found" empty state, so a cold start
// shows "Loading…" (not "no users") until the real connection list arrives.
let _connectionsLoaded = false;
function _connectionsReady() { try { return _connectionsLoaded; } catch (e) { return false; } }

function connKey(a, b) {
  return [String(a), String(b)].sort().join('_');
}

function loadCachedConnections() {
  if (!currentUser) return;
  try {
    const saved = localStorage.getItem('nexa_connections_' + currentUser.uid);
    myConnections = saved ? JSON.parse(saved) : {};
  } catch (e) {
    myConnections = {};
  }
}

function saveCachedConnections() {
  if (!currentUser) return;
  try {
    localStorage.setItem('nexa_connections_' + currentUser.uid, JSON.stringify(myConnections));
  } catch (e) {}
}

// Single listener scoped to MY pair-docs (array-contains = single-field
// auto-index, no composite index needed). Mirrors the shared-presence pattern
// so we never open a listener per contact.
function startConnectionsListener() {
  if (connectListenerUnsub || !db || !currentUser) return;
  loadCachedConnections();
  connectListenerUnsub = db.collection('connections')
    .where('members', 'array-contains', currentUser.uid)
    .onSnapshot(snap => {
      myConnections = {};
      snap.forEach(doc => {
        const d = doc.data() || {};
        const otherUid = (d.members || []).find(u => u !== currentUser.uid);
        if (!otherUid) return;
        myConnections[otherUid] = {
          id: doc.id,
          status: d.status || 'pending',
          from: d.from,
          to: d.to,
          otherUid: otherUid,
          createdAt: d.createdAt || 0,
          updatedAt: d.updatedAt || d.createdAt || 0
        };
      });
      _connectionsLoaded = true;
      saveCachedConnections();
      renderUsers();
      renderConnectTab();
      renderStoriesBar();
      updateConnectTabDot();
      // Keep the Personal Info stats honest while the pane is open — a
      // request accepted on another device should tick the count up
      // without the user backing out and reopening Settings.
      renderProfileStats();
      nexaBootStep('connections');
      // Already looking at the tab? Keep it marked seen so the dot doesn't
      // pop while the user is on the Connect screen.
      if (currentTab === 'connect') markConnectRequestsSeen();
      maybeMigrateExistingChats();
    }, err => {
      // On a listener error, stop calling the list "loading" so the UI falls
      // back to the cached connections instead of a permanent "Loading…".
      console.error('Connections listener error:', err);
      nexaNoteQuotaError(err);
      _connectionsLoaded = true;
      renderUsers();
      nexaBootStep('connections');
    });
}

function getConnectionWith(uid) {
  return myConnections[uid] || null;
}

function isConnectedTo(uid) {
  const c = myConnections[uid];
  return !!(c && c.status === 'accepted');
}

// One-time migration: everyone you already exchanged a chat with becomes an
// accepted connection, so existing conversations are not lost when the Chats
// tab starts filtering by connection.
function maybeMigrateExistingChats() {
  if (connectMigrationDone || !currentUser || !db) return;
  if (localStorage.getItem('nexa_conn_migrated_' + currentUser.uid) === '1') {
    connectMigrationDone = true;
    return;
  }
  connectMigrationDone = true;
  Promise.all([
    db.collection('chats').where('from', '==', currentUser.uid).orderBy('createdAt', 'desc').limit(200).get(),
    db.collection('chats').where('to', '==', currentUser.uid).orderBy('createdAt', 'desc').limit(200).get()
  ]).then(([sentSnap, recvSnap]) => {
    const partners = new Set();
    sentSnap.forEach(d => { const t = d.data().to; if (t && t !== currentUser.uid) partners.add(t); });
    recvSnap.forEach(d => { const f = d.data().from; if (f && f !== currentUser.uid) partners.add(f); });
    const writes = [];
    partners.forEach(uid => {
      // Skip anyone who already has a connection doc (accepted OR pending) —
      // overwriting an existing pending request would be denied by the rules.
      if (myConnections[uid]) return;
      const key = connKey(currentUser.uid, uid);
      writes.push({ key: key, other: uid });
    });
    if (!writes.length) return;
    let batch = db.batch();
    let n = 0;
    writes.forEach(w => {
      const ref = db.collection('connections').doc(w.key);
      batch.set(ref, {
        members: [String(currentUser.uid), String(w.other)].sort(),
        from: currentUser.uid,
        to: w.other,
        status: 'accepted',
        createdAt: Date.now(),
        updatedAt: Date.now()
      });
      n++;
      if (n % 400 === 0) { batch.commit(); batch = db.batch(); }
    });
    if (n % 400 !== 0) batch.commit();
    localStorage.setItem('nexa_conn_migrated_' + currentUser.uid, '1');
    console.log('Auto-connected', writes.length, 'existing chats.');
  }).catch(err => console.warn('Connection migration error:', err.message));
}

// ── Actions ────────────────────────────────────────────────────────────────
// The sender's display name for a notification title (mirrors notifyPeerOfMessage).
function nexaMyPushName() {
  return (document.getElementById('myName')?.textContent
    || (currentUser && currentUser.displayName)
    || (currentUser && currentUser.email ? currentUser.email.split('@')[0] : 'Someone')).trim();
}

function sendConnectRequest(uid) {
  if (!currentUser || !uid || uid === currentUser.uid) return;
  if (myConnections[uid]) return;
  const key = connKey(currentUser.uid, uid);
  db.collection('connections').doc(key).set({
    members: [String(currentUser.uid), String(uid)].sort(),
    from: currentUser.uid,
    to: uid,
    status: 'pending',
    createdAt: Date.now(),
    updatedAt: Date.now()
  }).then(() => {
    showNotifToast('Connection request sent', 'success');
    renderConnectTab();
    // Tell the recipient right away — otherwise a request only surfaces when
    // they happen to open the app and notice the Connect dot.
    sendPushNotification(nexaMyPushName(), 'sent you a connection request', uid, {
      isConnect: true,
      connectType: 'request',
      chatUid: currentUser.uid
    });
  }).catch(err => {
    console.error('sendConnectRequest', err);
    showNotifToast('Could not send request', 'error');
  });
}

function acceptConnectRequest(uid) {
  const c = getConnectionWith(uid);
  if (!c || !db) return;
  db.collection('connections').doc(c.id).update({
    status: 'accepted',
    updatedAt: Date.now()
  }).then(() => {
    showNotifToast('Connected! You can now chat.', 'success');
    renderConnectTab();
    // Let the requester know they were accepted (they can now message).
    sendPushNotification(nexaMyPushName(), 'accepted your connection request', uid, {
      isConnect: true,
      connectType: 'accepted',
      chatUid: currentUser.uid
    });
  }).catch(err => {
    console.error('acceptConnectRequest', err);
    showNotifToast('Could not accept request', 'error');
  });
}

function declineConnectRequest(uid) {
  const c = getConnectionWith(uid);
  if (!c || !db) return;
  db.collection('connections').doc(c.id).delete().then(() => {
    showNotifToast('Request declined', 'info');
    renderConnectTab();
  }).catch(err => {
    console.error('declineConnectRequest', err);
    showNotifToast('Could not decline request', 'error');
  });
}

function cancelConnectRequest(uid) {
  const c = getConnectionWith(uid);
  if (!c || !db) return;
  db.collection('connections').doc(c.id).delete().then(() => {
    renderConnectTab();
  }).catch(err => console.error('cancelConnectRequest', err));
}

function disconnectUser(uid) {
  const c = getConnectionWith(uid);
  if (!c || !db) return;
  db.collection('connections').doc(c.id).delete().then(() => {
    showNotifToast('Disconnected', 'info');
    renderConnectTab();
  }).catch(err => {
    console.error('disconnectUser', err);
    showNotifToast('Could not disconnect', 'error');
  });
}

function openConnectedChat(uid) {
  const user = (allUsersData || []).find(u => u.uid === uid);
  if (!user) return;
  switchTab('chats');
  selectChat(user, document.querySelector('.user-item[data-uid="' + uid + '"]'));
}

// ── Connect tab rendering ───────────────────────────────────────────────────
// The mobile bottom nav (<=768px) is a fixed 62px bar that comes and goes with
// chat state, so the Videos feed can't reserve room for it permanently. Measure
// whether it is actually on screen and only then let the feed reserve space —
// the feed's own geometry is otherwise left exactly as it was designed.
function navReservesSpace() {
  const nav = document.querySelector('.mobile-bottom-nav');
  if (!nav) return false;
  const cs = getComputedStyle(nav);
  if (cs.display === 'none' || cs.visibility === 'hidden' || cs.position !== 'fixed') return false;
  return nav.getBoundingClientRect().height > 0;
}

function syncVideosNavClearance(onVideos) {
  const view = document.getElementById('momentsVideosView');
  if (!view) return;
  view.classList.toggle('nv-clear-nav', !!(onVideos && navReservesSpace()));
}

// The nav appears/disappears when a chat opens or closes, and the feed's
// available height changes with the viewport, so re-evaluate rather than
// relying on the sub-tab switch alone.
if (typeof window !== 'undefined' && !window.__nexaVideosNavClearanceWired) {
  window.__nexaVideosNavClearanceWired = true;
  const resync = () => {
    const view = document.getElementById('momentsVideosView');
    syncVideosNavClearance(!!(view && view.classList.contains('active')));
  };
  window.addEventListener('resize', resync);
  window.addEventListener('orientationchange', resync);
}

/* Moments is ONE surface: the stories rail on top, the video feed below. There
   is no sub-tab any more, so opening the pane always starts the video feed and
   paints the rail. Kept as a named function (rather than inlined into
   switchTab) because the rail also has to repaint when stories arrive. */
/* The Home tab (internally still `stories`) lands on the Home list, NOT the
   video feed. The feed used to open immediately, which made the tab feel like
   a video app; Home is now the entry point and Videos is a sub-page of it.
   Keeping the feed CLOSED on entry also stops its Firestore listener from
   running until the user actually asks for it (Spark-quota friendly). */
function openMoments() {
  closeHomeVideos();
  renderMomentsRail();
  renderHomePane();
  if (window.lucide) lucide.createIcons();
}

/* Videos sub-page inside Home. nexa-videos.js still mounts into the same
   #nexaVideosRoot, so nothing in the feed changes - only how it is reached. */
/* The two Home sub-pages are SIBLINGS, so a stale `open` on the other one
   splits the pane height between them (each got half, so a Moment never filled
   the screen). Whichever is opening closes the other. */
function closeSiblingHomeSubPage(keepId) {
  ['homeVideosPage', 'homeMomentsPage'].forEach(function (id) {
    if (id === keepId) return;
    const n = document.getElementById(id);
    if (n) n.classList.remove('open');
  });
}

function openHomeVideos() {
  activeMomentsSubTab = 'videos';
  closeSiblingHomeSubPage('homeVideosPage');
  const page = document.getElementById('homeVideosPage');
  if (page) page.classList.add('open');
  // Both are children of the pane, so leaving the list up pushes the feed down.
  const pane = document.getElementById('tabPaneStories');
  if (pane) pane.classList.add('videos-open');
  syncVideosNavClearance(true);
  // Wide mode depends on the sub-page being open, so it must be re-evaluated
  // here - switchTab() only runs when the tab itself changes.
  syncWideVideosMode(currentTab);
  if (window.NexaVideos && typeof window.NexaVideos.open === 'function') {
    window.NexaVideos.open();
  }
  if (window.lucide) lucide.createIcons();
}

function openHomeMoments() {
  closeSiblingHomeSubPage('homeMomentsPage');
  const page = document.getElementById('homeMomentsPage');
  if (page) page.classList.add('open');
  const pane = document.getElementById('tabPaneStories');
  if (pane) pane.classList.add('videos-open');
  syncVideosNavClearance(true);
  syncWideVideosMode(currentTab);
  if (window.nexaMomentsOpen) window.nexaMomentsOpen();
  if (window.lucide) lucide.createIcons();
}

function closeHomeMoments() {
  const page = document.getElementById('homeMomentsPage');
  if (page) page.classList.remove('open');
  const pane = document.getElementById('tabPaneStories');
  if (pane) pane.classList.remove('videos-open');
  syncVideosNavClearance(false);
  syncWideVideosMode(currentTab);
  if (window.nexaMomentsClose) window.nexaMomentsClose();
}

function closeHomeVideos() {
  const page = document.getElementById('homeVideosPage');
  if (page) page.classList.remove('open');
  const pane = document.getElementById('tabPaneStories');
  if (pane) pane.classList.remove('videos-open');
  syncVideosNavClearance(false);
  syncWideVideosMode(currentTab);
  if (window.NexaVideos && typeof window.NexaVideos.close === 'function') {
    window.NexaVideos.close();
  }
}

function isHomeVideosOpen() {
  const page = document.getElementById('homeVideosPage');
  return !!(page && page.classList.contains('open'));
}

/* Home overview: greeting, connection stats and the next actions. Reuses the
   desktop idle renderer's data helpers so the two surfaces can never disagree
   about who you have spoken to recently. */
function renderHomePane() {
  const host = document.getElementById('homeIdleHost');
  if (!host) return;
  let html = '';
  try { html = buildHomeHeroHtml(); } catch (e) { html = ''; }
  host.innerHTML = html;
}

function nexaMomentsRefreshVideos() {
  if (window.NexaVideos && typeof window.NexaVideos.refresh === 'function') {
    window.NexaVideos.refresh();
  } else if (window.NexaVideos && typeof window.NexaVideos.open === 'function') {
    window.NexaVideos.open();
  }
}

/* Connect has three views: people you can message now (Connected), requests in
   flight (Requests), and everyone you have not connected with yet (Discover).
   Each is fed from data already in memory — myConnections, allUsersData and the
   cached chat previews — so switching views costs no Firestore reads. */
const CONNECT_VIEWS = ['connected', 'requests', 'discover'];

function switchConnectSubTab(tab) {
  if (CONNECT_VIEWS.indexOf(tab) === -1) tab = 'connected';
  activeConnectSubTab = tab;
  CONNECT_VIEWS.forEach(v => {
    const btn = document.getElementById('connectSeg' + v.charAt(0).toUpperCase() + v.slice(1));
    const view = document.getElementById('connect' + v.charAt(0).toUpperCase() + v.slice(1) + 'View');
    if (btn) btn.classList.toggle('active', v === tab);
    if (view) view.classList.toggle('active', v === tab);
  });
  const sw = document.getElementById('connectSearchWrap');
  if (sw) sw.style.display = tab === 'requests' ? 'none' : '';
  renderConnectTab();
}

function renderConnectTab() {
  if (!currentUser) return;
  const incoming = Object.values(myConnections).filter(c => c.status === 'pending' && c.to === currentUser.uid);
  const badge = document.getElementById('connectReqCount');
  if (badge) {
    badge.textContent = incoming.length > 99 ? '99+' : String(incoming.length);
    badge.style.display = incoming.length ? '' : 'none';
  }
  const connectedCount = Object.values(myConnections).filter(c => c.status === 'accepted').length;
  const cChip = document.getElementById('connectConnectedCount');
  if (cChip) {
    cChip.textContent = connectedCount > 99 ? '99+' : String(connectedCount);
    cChip.style.display = connectedCount ? '' : 'none';
  }

  if (activeConnectSubTab === 'connected') renderConnectConnected();
  else if (activeConnectSubTab === 'requests') renderConnectRequests();
  else renderConnectDiscover();
}

function searchConnectUsers() {
  clearTimeout(window._connectSearchTimer);
  window._connectSearchTimer = setTimeout(() => {
    if (activeConnectSubTab === 'connected') renderConnectConnected();
    else if (activeConnectSubTab === 'discover') renderConnectDiscover();
  }, 120);
}

const CONNECT_AVATAR_FALLBACK = 'https://i.imgur.com/HeIi0wU.png';

/* Deterministic accent per person, so a contact keeps the same colour on every
   device and every visit (the uid is the seed, never the name — names change). */
function connectAccent(uid) {
  let h = 0;
  const s = String(uid || '');
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  const palette = [
    ['#166fe5', '#0b3f8f'], ['#8b5cf6', '#4c1d95'], ['#06b6d4', '#0e7490'],
    ['#f59e0b', '#b45309'], ['#ec4899', '#9d174d'], ['#10b981', '#065f46'],
    ['#ef4444', '#991b1b'], ['#6366f1', '#3730a3']
  ];
  return palette[h % palette.length];
}

/* Presence line shared by every Connect card. Reads the already-loaded
   userPresenceCache, so it costs nothing. */
/* One card, three shapes. `variant` decides the meta line and the action row:
     connected -> last message preview + unread count, Message + ⋯ menu
     request   -> "wants to connect · 2h ago", Accept / Decline (or Cancel)
     discover  -> presence + Connect (or Requested chip) */
function connectCardHtml(user, variant, opts) {
  opts = opts || {};
  const uid = user.uid;
  // uids reach inline onclick handlers below, so they must be stripped to the
  // doc-id charset first — escapeHtml alone does not stop a crafted id from
  // closing the attribute and injecting a handler.
  const sid = safeId(uid);
  const name = escapeHtml(user.displayName || 'User');
  const photo = safeMediaUrl(user.photo) || CONNECT_AVATAR_FALLBACK;
  const uname = (user.username || '').toLowerCase();
  const handle = (uname && uname !== (user.displayName || '').toLowerCase()) ? '@' + escapeHtml(uname) : '';
  const accent = connectAccent(uid);

  const initials = escapeHtml((user.displayName || 'U').trim().charAt(0).toUpperCase() || 'U');

  /* Meta line is identity only. The card deliberately shows NO last message,
     NO "last seen" and NO presence dot: Connect is a directory, not an inbox,
     so it must not leak who is online or what you last said to them. The
     request variant keeps its own age ("Wants to connect · 2h ago") because
     that describes the request, not the person's activity. */
  let meta = '';
  if (variant === 'request') {
    const at = opts.at || 0;
    const when = at ? formatLastSeen(at) : '';
    const lead = opts.outgoing ? 'Request sent' : 'Wants to connect';
    meta = '<div class="nx-cc-prev nx-cc-prev-empty">' + escapeHtml(lead) +
      (when ? ' · ' + escapeHtml(when) : '') + '</div>';
  } else if (handle) {
    meta = '<div class="nx-cc-prev nx-cc-prev-empty">' + handle + '</div>';
  }

  /* Action row. */
  let actions = '';
  if (variant === 'connected') {
    actions = '<button class="nx-cc-btn nx-cc-btn-primary" onclick="openConnectedChat(\'' + sid + '\')">' +
        '<i data-lucide="message-square"></i><span>Message</span></button>' +
      '<button class="nx-cc-btn nx-cc-btn-icon" title="More" aria-label="More options" ' +
        'onclick="openConnectCardMenu(event, \'' + sid + '\')"><i data-lucide="more-horizontal"></i></button>';
  } else if (variant === 'request') {
    actions = opts.outgoing
      ? '<button class="nx-cc-btn nx-cc-btn-ghost" onclick="cancelConnectRequest(\'' + sid + '\')">Cancel</button>'
      : '<button class="nx-cc-btn nx-cc-btn-accept" onclick="acceptConnectRequest(\'' + sid + '\')">Accept</button>' +
        '<button class="nx-cc-btn nx-cc-btn-ghost" onclick="declineConnectRequest(\'' + sid + '\')">Decline</button>';
  } else {
    const c = getConnectionWith(uid);
    if (c && c.status === 'pending') {
      actions = '<button class="nx-cc-btn nx-cc-btn-pending" onclick="cancelConnectRequest(\'' + sid + '\')" title="Tap to cancel">Requested</button>';
    } else {
      actions = '<button class="nx-cc-btn nx-cc-btn-primary" onclick="sendConnectRequest(\'' + sid + '\')">' +
        '<i data-lucide="user-plus"></i><span>Connect</span></button>';
    }
  }

  const unread = (variant === 'connected') ? (unreadMessages[uid] || 0) : 0;
  const unreadHtml = unread > 0
    ? '<span class="nx-cc-unread">' + (unread > 99 ? '99+' : unread) + '</span>' : '';

  return '<div class="nx-cc" data-uid="' + escapeHtml(sid) + '" onclick="openConnectCardMenu(event, \'' + sid + '\')">' +
    '<div class="nx-cc-cover" style="background-image:linear-gradient(135deg,' + accent[0] + ',' + accent[1] + ')">' +
      '<span class="nx-cc-cover-initials">' + initials + '</span>' +
      unreadHtml +
    '</div>' +
    '<div class="nx-cc-body">' +
      '<div class="nx-cc-avatar-wrap">' +
        '<img src="' + escapeHtml(photo) + '" class="nx-cc-avatar" loading="lazy" decoding="async" ' +
          'onerror="this.src=\'' + CONNECT_AVATAR_FALLBACK + '\'">' +
      '</div>' +
      '<div class="nx-cc-info">' +
        '<div class="nx-cc-name">' + name + '</div>' +
        meta +
      '</div>' +
    '</div>' +
    '<div class="nx-cc-actions" onclick="event.stopPropagation()">' + actions + '</div>' +
  '</div>';
}

/* Connected: everyone accepted, most recent conversation first. */
function renderConnectConnected() {
  const box = document.getElementById('connectConnectedList');
  if (!box) return;
  const q = (document.getElementById('connectSearch')?.value || '').trim().toLowerCase();

  let list = (allUsersData || []).filter(u =>
    u.uid !== currentUser.uid && !blockedUsers[u.uid] && isConnectedTo(u.uid));

  if (q) list = list.filter(u => connectMatchesQuery(u, q));

  list.sort((a, b) => {
    const ta = latestMsgTime[a.uid] || 0, tb = latestMsgTime[b.uid] || 0;
    if (ta !== tb) return tb - ta;
    return (a.displayName || '').localeCompare(b.displayName || '');
  });

  if (!list.length) {
    box.innerHTML = q
      ? '<div class="nx-cc-empty"><div class="nx-cc-empty-ico">🔍</div>' +
        '<div class="nx-cc-empty-title">Nobody matched</div>' +
        '<div class="nx-cc-empty-desc">No connection matches “' + escapeHtml(q) + '”.</div></div>'
      : '<div class="nx-cc-empty"><div class="nx-cc-empty-ico">🤝</div>' +
        '<div class="nx-cc-empty-title">No connections yet</div>' +
        '<div class="nx-cc-empty-desc">Find people in Discover and send a request. Once they accept, they show up here.</div>' +
        '<button class="nx-cc-empty-btn" onclick="switchConnectSubTab(\'discover\')">Find people</button></div>';
    return;
  }

  box.innerHTML = list.map(u => connectCardHtml(u, 'connected')).join('');
  if (window.lucide) lucide.createIcons();
}

/* Tapping a card opens the same action sheet whatever view you are in — one
   place to reach profile / call / message / disconnect instead of hiding those
   behind separate buttons per variant. */
let connectMenuUid = null;

function openConnectCardMenu(ev, uid) {
  if (ev && ev.stopPropagation) ev.stopPropagation();
  const user = (allUsersData || []).find(u => u.uid === uid);
  if (!user) return;
  connectMenuUid = uid;
  const c = getConnectionWith(uid);
  const connected = !!(c && c.status === 'accepted');

  const items = [];
  items.push({ icon: 'user', label: 'View profile', fn: 'connectMenuProfile()' });
  if (connected) {
    items.push({ icon: 'message-square', label: 'Send message', fn: 'connectMenuMessage()' });
    items.push({ icon: 'phone', label: 'Voice call', fn: 'connectMenuCall(\'voice\')' });
    items.push({ icon: 'video', label: 'Video call', fn: 'connectMenuCall(\'video\')' });
    items.push({ icon: 'user-minus', label: 'Disconnect', fn: 'connectMenuDisconnect()', danger: true });
  } else if (!c) {
    items.push({ icon: 'user-plus', label: 'Send connect request', fn: 'connectMenuConnect()' });
  } else if (c.status === 'pending' && c.to === currentUser.uid) {
    items.push({ icon: 'check', label: 'Accept request', fn: 'connectMenuAccept()' });
    items.push({ icon: 'x', label: 'Decline request', fn: 'connectMenuDecline()', danger: true });
  } else {
    items.push({ icon: 'clock', label: 'Cancel request', fn: 'connectMenuCancel()' });
  }

  const name = escapeHtml(user.displayName || 'User');
  const overlay = document.getElementById('connectMenuOverlay');
  if (!overlay) return;
  document.getElementById('connectMenuTitle').textContent = user.displayName || 'User';
  document.getElementById('connectMenuBody').innerHTML = items.map(it =>
    '<button class="nx-cc-menu-item' + (it.danger ? ' danger' : '') + '" onclick="' + it.fn + '">' +
      '<i data-lucide="' + it.icon + '"></i><span>' + escapeHtml(it.label) + '</span></button>'
  ).join('');
  overlay.classList.add('open');
  if (window.lucide) lucide.createIcons();
}

function closeConnectCardMenu() {
  const overlay = document.getElementById('connectMenuOverlay');
  if (overlay) overlay.classList.remove('open');
  connectMenuUid = null;
}

function handleConnectMenuBackdrop(e) {
  if (e.target && e.target.id === 'connectMenuOverlay') closeConnectCardMenu();
}

function _connectMenuUser() {
  return (allUsersData || []).find(u => u.uid === connectMenuUid) || null;
}

function connectMenuProfile() {
  const u = _connectMenuUser();
  closeConnectCardMenu();
  if (u && typeof nexaProfileShow === 'function') nexaProfileShow(u);
}

function connectMenuMessage() {
  const uid = connectMenuUid;
  closeConnectCardMenu();
  if (uid) openConnectedChat(uid);
}

function connectMenuCall(kind) {
  const uid = connectMenuUid;
  closeConnectCardMenu();
  const u = _connectMenuUser();
  if (!u) return;
  switchTab('chats');
  selectChat(u, document.querySelector('.user-item[data-uid="' + uid + '"]'));
  setTimeout(() => {
    if (typeof openCallModal === 'function') openCallModal(kind === 'video' ? 'video' : 'voice');
  }, 350);
}

async function connectMenuDisconnect() {
  const uid = connectMenuUid;
  const u = _connectMenuUser();
  closeConnectCardMenu();
  if (!uid) return;
  const ok = await nexaConfirm(
    'Disconnect from ' + (u ? (u.displayName || 'this person') : 'this person') + '?',
    { title: 'Disconnect', confirmText: 'Disconnect', danger: true });
  if (!ok) return;
  disconnectUser(uid);
}

function connectMenuConnect() {
  const uid = connectMenuUid;
  closeConnectCardMenu();
  if (uid) sendConnectRequest(uid);
}

function connectMenuAccept() {
  const uid = connectMenuUid;
  closeConnectCardMenu();
  if (uid) acceptConnectRequest(uid);
}

function connectMenuDecline() {
  const uid = connectMenuUid;
  closeConnectCardMenu();
  if (uid) declineConnectRequest(uid);
}

function connectMenuCancel() {
  const uid = connectMenuUid;
  closeConnectCardMenu();
  if (uid) cancelConnectRequest(uid);
}

/* Shared search predicate. Mirrors the username rules used by the chat list:
   a leading "@" searches handles (with display-name fallback), anything else
   matches name, handle or phone digits. */
function connectMatchesQuery(u, q) {
  const name = (u.displayName || '').toLowerCase();
  const handle = (u.username || '').toLowerCase();
  if (q.startsWith('@')) {
    const bare = q.slice(1);
    return handle === bare || handle.includes(bare) || name.includes(bare);
  }
  const digits = q.replace(/\D/g, '');
  return name.includes(q) || handle.includes(q) ||
    (digits && (u.phone || '').replace(/\D/g, '').includes(digits));
}

/* Discover: people you have NOT connected with. Anyone already accepted lives
   in Connected, and anyone mid-request stays here with a "Requested" chip so a
   search for them still finds them instead of looking like they vanished. */
function renderConnectDiscover() {
  const box = document.getElementById('connectDiscoverList');
  if (!box) return;
  const q = (document.getElementById('connectSearch')?.value || '').trim().toLowerCase();

  let list = (allUsersData || []).filter(u =>
    u.uid !== currentUser.uid && !blockedUsers[u.uid] && !isConnectedTo(u.uid));
  if (q) list = list.filter(u => connectMatchesQuery(u, q));

  list.sort((a, b) => {
    // People who already have a request in flight sort first — they are the
    // most likely thing the user is looking for when they open Discover.
    const ra = getConnectionWith(a.uid) ? 1 : 0;
    const rb = getConnectionWith(b.uid) ? 1 : 0;
    if (ra !== rb) return rb - ra;
    return (a.displayName || '').localeCompare(b.displayName || '');
  });

  if (!list.length) {
    // Distinguish "still loading the directory" from a genuinely empty result.
    if (!(allUsersData && allUsersData.length)) {
      box.innerHTML = '<div class="no-users">⏳ Loading users…</div>';
    } else if (q) {
      box.innerHTML = '<div class="nx-cc-empty"><div class="nx-cc-empty-ico">🔍</div>' +
        '<div class="nx-cc-empty-title">Nobody matched</div>' +
        '<div class="nx-cc-empty-desc">No one matches “' + escapeHtml(q) + '”. Check the @username and try again.</div></div>';
    } else {
      box.innerHTML = '<div class="nx-cc-empty"><div class="nx-cc-empty-ico">✨</div>' +
        '<div class="nx-cc-empty-title">You are all caught up</div>' +
        '<div class="nx-cc-empty-desc">Everyone here is already in your connections.</div></div>';
    }
    return;
  }

  box.innerHTML = list.map(u => connectCardHtml(u, 'discover')).join('');
  if (window.lucide) lucide.createIcons();
}

function renderConnectRequests() {
  const box = document.getElementById('connectRequestsList');
  if (!box) return;
  const incoming = Object.values(myConnections)
    .filter(c => c.status === 'pending' && c.to === currentUser.uid)
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  const outgoing = Object.values(myConnections)
    .filter(c => c.status === 'pending' && c.from === currentUser.uid)
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

  const findUser = uid => (allUsersData || []).find(u => u.uid === uid) || { uid: uid, displayName: 'User', photo: 'https://i.imgur.com/HeIi0wU.png' };

  let html = '';
  if (incoming.length) {
    html += '<div class="nx-cc-section"><span class="nx-cc-section-title">Wants to connect</span>' +
      '<span class="nx-cc-section-count">' + incoming.length + '</span></div>';
    html += incoming.map(c =>
      connectCardHtml(findUser(c.otherUid), 'request', { at: c.createdAt })).join('');
  }
  if (outgoing.length) {
    html += '<div class="nx-cc-section"><span class="nx-cc-section-title">Sent</span>' +
      '<span class="nx-cc-section-count">' + outgoing.length + '</span></div>';
    html += outgoing.map(c =>
      connectCardHtml(findUser(c.otherUid), 'request', { outgoing: true, at: c.createdAt })).join('');
  }
  if (!html) {
    html = '<div class="nx-cc-empty"><div class="nx-cc-empty-ico">📬</div>' +
      '<div class="nx-cc-empty-title">No requests yet</div>' +
      '<div class="nx-cc-empty-desc">Requests you receive and send will appear here until they are accepted.</div>' +
      '<button class="nx-cc-empty-btn" onclick="switchConnectSubTab(\'discover\')">Find people</button></div>';
  }

  box.innerHTML = html;
  if (window.lucide) lucide.createIcons();
}

// ── Green "update" dot on the Connect tab ───────────────────────────────────
function getConnectSeenAt() {
  if (!currentUser) return 0;
  return Number(localStorage.getItem('nexa_connect_seen_' + currentUser.uid) || 0);
}

function updateConnectTabDot() {
  if (!currentUser) return;
  const seenAt = getConnectSeenAt();
  let hasUpdate = false;
  for (const uid in myConnections) {
    const c = myConnections[uid];
    const t = c.updatedAt || c.createdAt || 0;
    if (t <= seenAt) continue;
    // New incoming request, or a request I sent that was accepted.
    if (c.status === 'pending' && c.to === currentUser.uid) { hasUpdate = true; break; }
    if (c.status === 'accepted' && c.from === currentUser.uid) { hasUpdate = true; break; }
  }
  ['connectTabDotDesktop', 'connectTabDotMobile'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = hasUpdate ? 'block' : 'none';
  });
}

function markConnectRequestsSeen() {
  if (!currentUser) return;
  localStorage.setItem('nexa_connect_seen_' + currentUser.uid, String(Date.now()));
  updateConnectTabDot();
}

/* =========================================================================
   TAB & NAVIGATION CONTROL (Chats, Stories, Settings, Profile)
   ========================================================================= */
/* The app lands on HOME (internal name 'stories' - the pane id and the nav ids
 * predate the rename and are kept so deep links, swipe order and the story
 * dots keep working). Booting on Chats while the rail highlighted Home was the
 * "tab is not accurate" bug: the landing tab and the painted chrome must be
 * the same thing. */
let currentTab = 'stories';

// Mobile bottom-nav tap: a light haptic (where supported) + the normal tab
// switch. Kept separate from switchTab so the rail (desktop) stays silent.
function navTap(tabName) {
  try { if (navigator.vibrate) navigator.vibrate(8); } catch (e) {}
  switchTab(tabName);
}

// Slide the active-pill indicator under the tapped mobile nav item. Called
// from switchTab so programmatic switches stay in sync too. No-op on desktop
// (the indicator is display:none there).
function updateNavIndicator(tabName) {
  const nav = document.getElementById('mobileBottomNav');
  const ind = document.getElementById('navIndicator');
  if (!nav || !ind) return;
  if (nav.offsetParent === null) return; // hidden (desktop / chat open)
  const btn = document.getElementById('navBtn' + tabName.charAt(0).toUpperCase() + tabName.slice(1));
  if (!btn) { ind.style.opacity = '0'; return; }
  const navRect = nav.getBoundingClientRect();
  const btnRect = btn.getBoundingClientRect();
  const w = btnRect.width;
  ind.style.width = w + 'px';
  ind.style.transform = 'translateX(' + (btnRect.left - navRect.left) + 'px)';
  ind.style.opacity = '1';
}
window.addEventListener('resize', () => { try { updateNavIndicator(currentTab); } catch (e) {} });
window.addEventListener('orientationchange', () => { setTimeout(() => { try { updateNavIndicator(currentTab); } catch (e) {} }, 250); });

/* Paint the tab chrome - the rail highlight, the mobile bar highlight and the
 * visible pane - from ONE tab name. Everything that shows "which tab am I on"
 * must go through here.
 *
 * It exists because those three used to be set in different places: the markup
 * shipped `.s-tab-btn.active` on Home and `.tab-pane.active` on Chats, and
 * boot never called switchTab(), so the app opened on the Chats pane with Home
 * highlighted. Whatever the landing tab is, the pane and both highlights now
 * always agree. */
function applyTabChrome(tabName) {
  const suffix = tabName.charAt(0).toUpperCase() + tabName.slice(1);
  document.body.classList.toggle('community-tab-active', tabName === 'community');

  document.querySelectorAll('.s-tab-btn').forEach(btn => btn.classList.remove('active'));
  const sBtn = document.getElementById('sTab' + suffix);
  if (sBtn) sBtn.classList.add('active');

  document.querySelectorAll('.nav-item').forEach(item => item.classList.remove('active'));
  const nBtn = document.getElementById('navBtn' + suffix);
  if (nBtn) nBtn.classList.add('active');

  document.querySelectorAll('.tab-pane').forEach(pane => pane.classList.remove('active'));
  const pane = document.getElementById('tabPane' + suffix);
  if (pane) pane.classList.add('active');

  try { updateNavIndicator(tabName); } catch (e) {}
}

/* The tab a conversation BELONGS to. #chatArea is a sibling of the tab panes,
 * so a group or channel conversation renders while Community stays the active
 * tab - the rail must keep pointing at Community, not jump to Chats. Only a 1:1
 * chat lives under Chats. */
function conversationHomeTab(mode) {
  return (mode === 'group' || mode === 'channel') ? 'community' : 'chats';
}

/* Called from the select* entry points (chat / group / channel feed) so the
 * highlight follows the content, whichever tab the open came from. Mode-aware:
 * forcing Chats here is what sent the user to the wrong tab after opening a
 * group or channel from Community, and it also undid the notification
 * deep-link that deliberately switches to Community first. Guards on
 * currentTab so it is a no-op in the common case. */
function syncTabToOpenConversation(mode) {
  try {
    const want = conversationHomeTab(mode);
    if (currentTab !== want) switchTab(want);
  } catch (e) {}
}

function switchTab(tabName) {
  closeStoryViewer();
  currentTab = tabName;

  // Rail highlight, mobile-bar highlight and the visible pane, from one place.
  applyTabChrome(tabName);

  // 4. On mobile, if a chat is currently open full screen, close it when user clicks bottom tabs
  if (window.innerWidth <= 768) {
    closeMobileChat();
  }

  // Leaving the Moments tab tears down the video feed listener so it doesn't
  // keep reading in the background (Spark-quota friendly); it re-subscribes
  // when the Videos sub-tab is opened again.
  if (tabName !== 'stories' && window.NexaVideos) window.NexaVideos.close();
  // Also leave the Videos AND Moments sub-pages, so returning to Home lands
  // cleanly on the Home list instead of showing Home + Moments stacked together.
  if (tabName !== 'stories') {
    closeHomeVideos();
    closeHomeMoments();
  }

  // Same idea for the Settings -> My Videos sub-page: leaving the Settings tab
  // must drop its Firestore listener (the sub-page teardown only runs on Back).
  if (tabName !== 'settings' && window.NexaVideos) window.NexaVideos.closeMyVideos();

  // 5. Trigger tab-specific renders
  if (tabName === 'stories') {
    openMoments();
    updateStoryTabDot();
  } else if (tabName === 'settings') {
    renderSettingsTab();
  } else if (tabName === 'profile') {
    // Profile is no longer a tab of its own — it lives inside Settings.
    switchTab('settings');
    openSettingsSubPage('personal');
    return;
  } else if (tabName === 'community') {
    renderCommunityTab();
  } else if (tabName === 'connect') {
    renderConnectTab();
    // Opening the tab counts as "seen" — clears the green update dot.
    markConnectRequestsSeen();
  }

  // Strictly enforce that call buttons NEVER show in Community tab
  const voiceBtn = document.getElementById('headerVoiceCallBtn');
  const videoBtn = document.getElementById('headerVideoCallBtn');
  if (tabName === 'community' || currentChatMode !== 'direct' || !selectedUser) {
    if (voiceBtn) voiceBtn.style.display = 'none';
    if (videoBtn) videoBtn.style.display = 'none';
  } else if (tabName === 'chats' && currentChatMode === 'direct' && selectedUser) {
    if (voiceBtn) voiceBtn.style.display = 'flex';
    if (videoBtn) videoBtn.style.display = 'flex';
  }
  updatePollButtonVisibility();
  updateNavIndicator(tabName);
  syncWideVideosMode(tabName);
  syncWidePaneMode(tabName);
  syncDesktopIdle();

  if (window.lucide) lucide.createIcons();
}

/* Moments/Videos on a big screen: the phone layout squeezed the feed into the
   380px chat sidebar and left a 1060px "Select a conversation" placeholder
   beside it. On desktop the feed becomes the page instead — a centred watch
   column with the chat placeholder dropped, the way Facebook Watch lays out.
   Only the CLASS is toggled here; all the geometry lives in dashboard.css so
   the phone layout is untouched. */
function syncWideVideosMode(tabName) {
  try {
    const wide = tabName === 'stories' && isHomeVideosOpen() && window.innerWidth >= 1024;
    document.body.classList.toggle('nexa-wide-videos', wide);
  } catch (e) {}
}

/* Connect / Community / Settings have no conversation to show, so on a laptop
   the 1060px chat pane beside them is dead space. These tabs get the same
   full-width treatment as Moments (see the WIDE TAB PANES block in
   dashboard.css). Kept separate from syncWideVideosMode because the Moments
   layout has its own feed-specific rules. */
const NEXA_WIDE_PANE_TABS = ['connect', 'community', 'settings'];
function syncWidePaneMode(tabName) {
  try {
    const wide = NEXA_WIDE_PANE_TABS.indexOf(tabName) !== -1 && window.innerWidth >= 1024;
    document.body.classList.toggle('nexa-wide-pane', wide);
  } catch (e) {}
}

if (typeof window !== 'undefined' && !window.__nexaWideVideosWired) {
  window.__nexaWideVideosWired = true;
  // Crossing the breakpoint (or rotating a tablet) must re-evaluate, otherwise
  // the class sticks from the last tab switch and the layout lies.
  window.addEventListener('resize', () => {
    syncWideVideosMode(currentTab);
    syncWidePaneMode(currentTab);
    syncDesktopIdle();
  });
}


/* ── DESKTOP IDLE HOME ──────────────────────────────────────────────────────
   On a laptop, opening the app with nothing selected showed a blank chat pane
   with a grey "Select a conversation" card floating in it — a big dead page.
   WhatsApp Web and Messenger both greet you instead: a calm home screen with
   your recent chats, so the empty pane becomes useful rather than empty.

   This only ever applies at >=1024px on the Chats tab with no conversation
   open. The phone flow is untouched (it swaps panes, so an "empty" chat pane
   is never on screen there).

   The screen is a separate overlay (#nexaDeskIdle) rather than replacing the
   contents of #messages: that way the message renderer, pagination, scroll
   restoration and the self-chat/group/channel paths all keep working exactly
   as before and the idle layer simply covers them. */

/* currentUser is a module-scope binding, but nexa-voice-room.js and the native
   shell publish a copy on window. Read whichever is populated so the greeting
   never falls back to a generic label. */
function nexaDeskMe() {
  try { if (currentUser) return currentUser; } catch (e) {}
  try { if (window.nexaCurrentUser) return window.nexaCurrentUser; } catch (e) {}
  try { if (window.currentUser) return window.currentUser; } catch (e) {}
  return null;
}

function nexaDeskIdleActive() {
  try {
    if (window.innerWidth < 1024) return false;
    if (currentTab !== 'chats') return false;
    return !selectedUser && !selectedGroup && !selectedChannel;
  } catch (e) { return false; }
}

function syncDesktopIdle() {
  try {
    const on = nexaDeskIdleActive();
    const body = document.body;
    if (!body) return;
    const was = body.classList.contains('nexa-desk-idle');
    body.classList.toggle('nexa-desk-idle', on);
    if (on) renderDesktopIdle();
    else if (was) {
      const host = document.getElementById('nexaDeskIdle');
      if (host) host.innerHTML = '';
    }
  } catch (e) {}
}

/* Most recent connections first — the same recency rule the chat list uses
   (latestMsgTime descending), so the home screen agrees with the sidebar. */
function nexaDeskRecentContacts(limit) {
  const out = [];
  try {
    const list = (typeof allUsersData !== 'undefined' && Array.isArray(allUsersData)) ? allUsersData : [];
    for (let i = 0; i < list.length; i++) {
      const u = list[i];
      if (!u || !u.uid) continue;
      const meUid = nexaDeskMe() && nexaDeskMe().uid;
      if (meUid && u.uid === meUid) continue;
      if (typeof isConnectedTo === 'function' && !isConnectedTo(u.uid)) continue;
      out.push(u);
    }
    out.sort((a, b) => (latestMsgTime[b.uid] || 0) - (latestMsgTime[a.uid] || 0));
  } catch (e) {}
  return out.slice(0, limit || 6);
}

function nexaDeskIdleRow(u) {
  const name = escapeHtml(u.name || u.displayName || u.username || 'Nexa user');
  const handle = u.username ? '@' + escapeHtml(u.username) : '';
  const photo = safeMediaUrl(u.photo) || 'https://i.imgur.com/HeIi0wU.png';
  const unread = (typeof unreadMessages !== 'undefined' && unreadMessages[u.uid]) || 0;
  const when = latestMsgTime[u.uid] ? nexaDeskRelTime(latestMsgTime[u.uid]) : '';
  let preview = '';
  try { preview = latestMsgText[u.uid] || ''; } catch (e) {}
  if (!preview) preview = handle || 'Say hello';
  const uidArg = String(u.uid).replace(/[^A-Za-z0-9_-]/g, '');
  return '<button class="ndi-row" onclick="nexaDeskOpen(\'' + uidArg + '\')" type="button">' +
    '<span class="ndi-row-av"><img src="' + escapeHtml(photo) + '" alt="" loading="lazy" referrerpolicy="no-referrer">' +
      (unread ? '<span class="ndi-row-badge">' + (unread > 99 ? '99+' : unread) + '</span>' : '') +
    '</span>' +
    '<span class="ndi-row-txt">' +
      '<span class="ndi-row-name">' + name + '</span>' +
      '<span class="ndi-row-prev">' + escapeHtml(preview) + '</span>' +
    '</span>' +
    (when ? '<span class="ndi-row-when">' + escapeHtml(when) + '</span>' : '') +
  '</button>';
}

function nexaDeskRelTime(ms) {
  const d = Date.now() - (Number(ms) || 0);
  if (!isFinite(d) || d < 0) return '';
  const m = Math.floor(d / 60000);
  if (m < 1) return 'now';
  if (m < 60) return m + 'm';
  const h = Math.floor(m / 60);
  if (h < 24) return h + 'h';
  const days = Math.floor(h / 24);
  if (days < 7) return days + 'd';
  return Math.floor(days / 7) + 'w';
}

/* Greeting + connection stats, shared by the Home tab and the desktop idle
   screen. Takes precomputed values when a caller already has them (the idle
   screen does), otherwise derives them - so both surfaces always agree. */
function buildHomeHeroHtml(firstName, connectedCount, pendingCount) {
  if (firstName === undefined) {
    const me = (() => {
      try {
        const u = nexaDeskMe();
        return (u && (u.displayName || u.name || u.email)) || '';
      } catch (e) { return ''; }
    })();
    firstName = escapeHtml(String(me).split(' ')[0].split('@')[0]) || 'there';
  }
  if (connectedCount === undefined) {
    try {
      connectedCount = Object.keys(myConnections || {})
        .filter(k => myConnections[k] && myConnections[k].status === 'accepted').length;
    } catch (e) { connectedCount = 0; }
  }
  if (pendingCount === undefined) {
    try {
      const uid = nexaDeskMe() && nexaDeskMe().uid;
      pendingCount = Object.keys(myConnections || {}).filter(k => {
        const c = myConnections[k];
        return c && c.status === 'pending' && c.to === uid;
      }).length;
    } catch (e) { pendingCount = 0; }
  }
  return '<div class="ndi-hero">' +
      '<div class="ndi-mark" aria-hidden="true"><span class="ndi-mark-ring"></span><span class="ndi-mark-core">N</span></div>' +
      '<h1 class="ndi-title">Welcome back, ' + firstName + '</h1>' +
      '<p class="ndi-sub">Pick up where you left off, or start something new.</p>' +
      '<div class="ndi-stats">' +
        '<span class="ndi-stat"><strong>' + connectedCount + '</strong> connection' + (connectedCount === 1 ? '' : 's') + '</span>' +
        (pendingCount ? '<span class="ndi-stat ndi-stat-alert"><strong>' + pendingCount + '</strong> request' + (pendingCount === 1 ? '' : 's') + ' waiting</span>' : '') +
      '</div>' +
    '</div>';
}

function renderDesktopIdle() {
  const host = document.getElementById('nexaDeskIdle');
  if (!host) return;
  if (!document.body.classList.contains('nexa-desk-idle')) return;

  const me = (() => {
    const u = nexaDeskMe();
    return (u && (u.displayName || u.name || u.email)) || '';
  })();
  const firstName = escapeHtml(String(me).split(' ')[0].split('@')[0]) || 'there';
  const recents = nexaDeskRecentContacts(6);
  const connectedCount = (() => {
    try { return Object.keys(myConnections || {}).filter(k => myConnections[k] && myConnections[k].status === 'accepted').length; }
    catch (e) { return 0; }
  })();
  const pendingCount = (() => {
    try {
      return Object.keys(myConnections || {}).filter(k => {
        const c = myConnections[k];
        const uid = nexaDeskMe() && nexaDeskMe().uid;
        return c && c.status === 'pending' && c.to === uid;
      }).length;
    } catch (e) { return 0; }
  })();

  const listHtml = recents.length
    ? recents.map(nexaDeskIdleRow).join('')
    : '<div class="ndi-empty">No conversations yet. Find someone in <strong>Connect</strong> and send a request — once they accept, your chats show up here.</div>';

  host.innerHTML =
    '<div class="ndi-wrap">' +
      buildHomeHeroHtml(firstName, connectedCount, pendingCount) +

      '<div class="ndi-actions">' +
        '<button class="ndi-action" type="button" onclick="switchTab(\'connect\')">' +
          '<i data-lucide="user-plus"></i><span>Find people</span></button>' +
        '<button class="ndi-action" type="button" onclick="switchTab(\'stories\')">' +
          '<i data-lucide="circle-dot"></i><span>Moments</span></button>' +
        '<button class="ndi-action" type="button" onclick="switchTab(\'community\')">' +
          '<i data-lucide="users"></i><span>Communities</span></button>' +
        '<button class="ndi-action" type="button" onclick="switchTab(\'settings\')">' +
          '<i data-lucide="settings"></i><span>Settings</span></button>' +
      '</div>' +

      '<div class="ndi-recent">' +
        '<div class="ndi-recent-head"><span>Recent chats</span>' +
          (recents.length ? '<button class="ndi-recent-all" type="button" onclick="nexaDeskFocusSearch()">Search</button>' : '') +
        '</div>' +
        '<div class="ndi-list">' + listHtml + '</div>' +
      '</div>' +

      '<div class="ndi-foot">' +
        '<i data-lucide="lock"></i><span>Your messages stay between you and the people you talk to.</span>' +
      '</div>' +
    '</div>';

  if (window.lucide) { try { window.lucide.createIcons(); } catch (e) {} }
}

/* The sidebar list is always visible next to the home screen, so a "View all"
   link there would do nothing. Sending focus to the sidebar search is the
   action a user actually wants at this point. */
function nexaDeskFocusSearch() {
  try {
    const input = document.getElementById('userSearch');
    if (input) { input.focus(); input.select(); }
  } catch (e) {}
}

/* Open a conversation from the home screen. selectChat owns the selection, so
   look the user up in the same list the sidebar renders from. */
function nexaDeskOpen(uid) {
  try {
    const list = (typeof allUsersData !== 'undefined' && Array.isArray(allUsersData)) ? allUsersData : [];
    const u = list.find(x => x && x.uid === uid);
    if (u) selectChat(u);
  } catch (e) {}
}

/* ── Swipe between tabs (phone) ──────────────────────────────────────────────
   WhatsApp-style: swipe left/right anywhere in the list area to move between
   Chats, Moments, Connect, Community and Settings.

   Deliberately conservative, because this shares a screen with gestures that
   already exist:
   - A conversation that is open full-screen on a phone is NOT swipeable; that
     area owns its own gestures (swipe-to-reply on a bubble, horizontal scroll
     on media, the voice-note bar). Leaving it alone means nothing here can
     fight them.
   - Only a clearly HORIZONTAL drag counts (|dx| > 1.6*|dy| and > 18px), so
     vertical scrolling through a chat list is never hijacked.
   - A touch that starts inside an input, a horizontally-scrollable strip, or a
     video is ignored.
   - Any open overlay (story viewer, modal, sheet, call screen) blocks the
     gesture entirely — a swipe on a modal must never switch the tab behind it.
   - The chat list IS swipeable. It used to be excluded wholesale, which meant
     the one surface you land on could not be swiped at all — you had to tap
     into another tab before the gesture worked. A vertical drag still scrolls
     the list; only a clearly horizontal one switches tabs. */
const NEXA_SWIPE_ORDER = ['stories', 'chats', 'connect', 'community', 'settings'];
const NEXA_SWIPE_IGNORE = 'input, textarea, select, video, audio, [contenteditable="true"], '
  + '.nexa-vn-player, .voice-bar, .stories-scroller, .status-tray, .sticker-tray, '
  + '[data-no-swipe], .messages';

function nexaOverlayOpen() {
  const els = document.querySelectorAll('.overlay, .modal-overlay, .story-viewer-overlay, '
    + '.nx-profile-overlay, .call-overlay, .media-viewer-overlay, .notif-settings-overlay, '
    + '.status-modal-overlay, .delete-chat-overlay, .app-update-overlay, .comm-modal-overlay, '
    + '.edit-modal-overlay, .nexa-dialog-overlay, .avatar-edit-overlay, .mc-overlay, '
    + '.profile-setup-overlay, .nx-edit-overlay, .nx-follow-overlay, .pwa-modal-overlay, '
    + '.askify-coming-overlay, .community-coming-overlay');
  for (const el of els) {
    // offsetParent is null for display:none; the active ones are laid out.
    if (el.classList.contains('active') || el.classList.contains('show') || el.classList.contains('open')) return true;
  }
  return false;
}

/* Does this element (or any ancestor) scroll horizontally right now?

   A horizontal strip — the "Find channels" carousel, the stories bar, the
   status tabs — owns a left/right drag: the user is moving through the cards,
   not asking for another tab. The old code tried to list these by selector,
   which missed the channel carousel entirely, so swiping over it scrolled the
   cards AND changed tab. Asking the DOM directly covers every strip, including
   ones added later, and only blocks when there is actually something to scroll
   (a strip that fits on screen has nothing to move, so the tab swipe wins). */
function nexaScrollsHorizontally(el) {
  for (let n = el; n && n !== document.body; n = n.parentElement) {
    if (n.nodeType !== 1) continue;
    let style;
    try { style = window.getComputedStyle(n); } catch (e) { continue; }
    if (!style) continue;
    const ox = style.overflowX;
    if (ox !== 'auto' && ox !== 'scroll' && ox !== 'overlay') continue;
    const overX = n.scrollWidth - n.clientWidth;
    if (overX <= 2) continue;                 // sub-pixel overflow is noise
    // `overflow-y: auto` makes overflow-x COMPUTE to auto too, so a vertical
    // list (the chat list) reports as horizontally scrollable. Only treat the
    // element as a horizontal strip when the sideways overflow is at least as
    // large as the vertical one — a carousel has nothing to scroll vertically,
    // a chat list has thousands of pixels.
    const overY = n.scrollHeight - n.clientHeight;
    if (overX >= overY) return true;
  }
  return false;
}

function nexaSwipeBlocked(target) {
  if (!target || !target.closest) return true;
  if (target.closest(NEXA_SWIPE_IGNORE)) return true;
  if (nexaScrollsHorizontally(target.nodeType === 1 ? target : target.parentElement)) return true;
  // A chat open full-screen on a phone has its own gestures.
  if (document.body.classList.contains('chat-open-mobile')) return true;
  if (document.getElementById('app')?.classList.contains('chat-open-mobile')) return true;
  return nexaOverlayOpen();
}

function initTabSwipe() {
  if (window._nexaSwipeBound) return;
  window._nexaSwipeBound = true;

  let startX = 0, startY = 0, tracking = false, decided = false, fired = false;

  document.addEventListener('touchstart', (e) => {
    tracking = false; decided = false; fired = false;
    if (e.touches.length !== 1) return;
    if (window.innerWidth > 768) return;         // phone/tablet only
    if (nexaSwipeBlocked(e.target)) return;
    startX = e.touches[0].clientX;
    startY = e.touches[0].clientY;
    tracking = true;
  }, { passive: true });

  document.addEventListener('touchmove', (e) => {
    if (!tracking || decided || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - startX;
    const dy = e.touches[0].clientY - startY;
    if (Math.abs(dx) < 18 && Math.abs(dy) < 18) return;   // still ambiguous
    decided = true;
    // Vertical wins: let the list scroll normally.
    if (Math.abs(dy) > Math.abs(dx) || Math.abs(dx) < Math.abs(dy) * 1.6) { tracking = false; return; }
    if (fired) return;
    fired = true;
    tracking = false;
    const dir = dx < 0 ? 1 : -1;                          // left = forward
    const idx = NEXA_SWIPE_ORDER.indexOf(currentTab);
    if (idx < 0) return;
    const next = NEXA_SWIPE_ORDER[idx + dir];
    if (!next) return;
    if (navigator.vibrate) navigator.vibrate(12);
    switchTab(next);
  }, { passive: true });

  document.addEventListener('touchend', () => { tracking = false; }, { passive: true });
  document.addEventListener('touchcancel', () => { tracking = false; }, { passive: true });
}

function closeMobileChat() {
  const app = document.getElementById("app");
  if (app) app.classList.remove("chat-open-mobile");
  document.body.classList.remove("chat-open-mobile");
  const bNav = document.getElementById("mobileBottomNav");
  if (bNav) bNav.classList.remove("hidden");
}

function openMyStoryOrAdd() {
  const myStatuses = userStatuses[currentUser?.uid] || [];
  if (myStatuses.length > 0) {
    openStoryViewer(currentUser.uid);
  } else {
    openStatusModal();
  }
}

/* Stories rail for the Moments tab — the WhatsApp / Facebook model: a single
   horizontal row of rings at the top, your own tile first (tap to add or view),
   then every connection with an active story, newest-unseen first.

   Gating is unchanged from the old list: blocked users are hidden and only
   accepted connections can be seen (stories are connection-gated). */
function renderMomentsRail() {
  const rail = document.getElementById('momentsRail');
  if (!rail) return;

  const myPic = document.getElementById('myPic')?.src || 'https://i.imgur.com/HeIi0wU.png';
  const myStatuses = userStatuses[currentUser?.uid] || [];
  const seenMap = getSeenStories();

  // Own tile: "+" ring when empty, a normal ring when there is something to view.
  const addTile = document.getElementById('momentsAddTile');
  if (addTile) {
    addTile.classList.toggle('has-story', myStatuses.length > 0);
    const myImg = document.getElementById('storyTabMyPic');
    if (myImg) myImg.src = myPic;
    const plus = addTile.querySelector('.moments-plus');
    if (plus) plus.style.display = myStatuses.length ? 'none' : '';
    /* With a story live the ring WATCHES, so a small + badge appears to
       add another. Without one the whole tile is already the add action,
       so the badge would just duplicate it. */
    const mini = document.getElementById('momentsAddMini');
    if (mini) mini.style.display = myStatuses.length ? 'flex' : 'none';
    addTile.title = myStatuses.length
      ? `${myStatuses.length} active update${myStatuses.length > 1 ? 's' : ''} — tap to view`
      : 'Tap to add to your story';
  }

  // Collect connections with active stories, unseen before seen, then newest.
  const entries = [];
  (allUsersData || []).forEach(user => {
    if (!user || !user.uid) return;
    if (blockedUsers[user.uid]) return;
    if (!isConnectedTo(user.uid)) return;
    const statuses = userStatuses[user.uid];
    if (!statuses || !statuses.length) return;
    const allSeen = statuses.every(s => seenMap[s.id]);
    const latest = statuses[statuses.length - 1];
    entries.push({
      user,
      statuses,
      allSeen,
      at: (latest && (latest.createdAt || 0)) || 0,
    });
  });
  entries.sort((a, b) => {
    if (a.allSeen !== b.allSeen) return a.allSeen ? 1 : -1;
    return b.at - a.at;
  });

  // Drop previously rendered people, keep the two static tiles.
  Array.prototype.slice.call(rail.querySelectorAll('.moments-rail-person'))
    .forEach(n => n.remove());

  const placeholder = document.getElementById('momentsRailPlaceholder');
  entries.forEach(entry => {
    const { user, allSeen, statuses } = entry;
    const photo = safeMediaUrl(user.photo || 'https://i.imgur.com/HeIi0wU.png');
    const name = escapeHtml(user.displayName || 'User');
    const el = document.createElement('div');
    el.className = 'moments-rail-item moments-rail-person';
    el.onclick = () => openStoryViewer(user.uid);
    el.innerHTML =
      '<div class="moments-ring ' + (allSeen ? 'seen' : 'unseen') + '">' +
        '<div class="moments-ring-inner">' +
          '<img src="' + photo + '" alt="" loading="lazy" decoding="async" ' +
               'onerror="this.src=\'https://i.imgur.com/HeIi0wU.png\'">' +
        '</div>' +
      '</div>' +
      '<div class="moments-rail-name">' + name + '</div>';
    if (placeholder) rail.insertBefore(el, placeholder);
    else rail.appendChild(el);
  });

  if (placeholder) placeholder.style.display = entries.length ? 'none' : '';

  // Keep the legacy feed list (if still present) in step.
  if (document.getElementById('storiesFeedList')) renderStoriesTab();
}

/* Legacy vertical list renderer, retained because renderStoriesBar() calls it
   and a few older entry points still expect it. The Moments rail is the visible
   surface now. */
function renderStoriesTab() {
  const feedList = document.getElementById("storiesFeedList");
  const myPic = document.getElementById("myPic")?.src || "https://i.imgur.com/HeIi0wU.png";
  const myStatuses = userStatuses[currentUser?.uid] || [];

  const tabMyPic = document.getElementById("storyTabMyPic");
  if (tabMyPic) tabMyPic.src = myPic;

  if (!feedList) return;
  feedList.innerHTML = "";

  const seenMap = getSeenStories();
  let count = 0;

  allUsersData.forEach(user => {
    if (blockedUsers[user.uid]) return;
    if (!isConnectedTo(user.uid)) return;
    const statuses = userStatuses[user.uid];
    if (!statuses || !statuses.length) return;
    count++;

    const allSeen = statuses.every(s => seenMap[s.id]);
    const photo = user.photo || "https://i.imgur.com/HeIi0wU.png";
    const name = escapeHtml(user.displayName || "User");
    const latest = statuses[statuses.length - 1];
    const timeStr = latest ? formatTime(latest.createdAt) : "";

    const card = document.createElement("div");
    card.className = "story-feed-card";
    card.onclick = () => openStoryViewer(user.uid);
    card.innerHTML = `
      <div class="story-feed-ring ${allSeen ? 'seen' : 'unseen'}">
        <img src="${photo}" class="story-feed-avatar" loading="lazy" decoding="async" onerror="this.src='https://i.imgur.com/HeIi0wU.png'">
      </div>
      <div class="story-feed-info">
        <div class="story-feed-name">${name}</div>
        <div class="story-feed-time">${timeStr} • ${statuses.length} update${statuses.length > 1 ? 's' : ''}</div>
      </div>
      <div class="story-feed-arrow">›</div>
    `;
    feedList.appendChild(card);
  });

  if (count === 0) {
    feedList.innerHTML = `
      <div class="no-stories-card">
        <div style="font-size: 28px; margin-bottom: 8px;">⭕</div>
        <div style="font-size: 14px; font-weight: 600; margin-bottom: 4px;">No Recent Stories</div>
        <div style="font-size: 12px; color: var(--text-3);">Be the first to share a story with your contacts!</div>
      </div>
    `;
  }
}

/* =========================================================================
   REFERRAL / INVITE FRIENDS
   Each user's personal invite link uses their username as the ref code:
   <app-origin>/?ref=<username>. signup.html records referredBy on the new
   account and increments the inviter's referralCount. We show the count live.
   ========================================================================= */
let _myUsername = null; // cached after first load (from the users doc)

// Resolve the current user's username (from their Firestore users doc) for the
// referral code. Firebase auth's currentUser has no username field.
async function getMyUsername() {
  if (_myUsername) return _myUsername;
  if (!currentUser) return "user";
  try {
    const snap = await db.collection("users").doc(currentUser.uid).get();
    const d = snap.exists ? snap.data() : {};
    _myUsername = (d.username || d.displayName || currentUser.email?.split("@")[0] || "user")
      .toLowerCase().replace(/[^a-z0-9_]/g, "");
  } catch (e) {
    _myUsername = (currentUser.email?.split("@")[0] || "user").toLowerCase().replace(/[^a-z0-9_]/g, "");
  }
  return _myUsername;
}

function getReferralLink(username) {
  const u = username || _myUsername || "user";
  return `${window.location.origin}/?ref=${encodeURIComponent(u)}`;
}

async function initReferralCard() {
  const username = await getMyUsername();
  const link = getReferralLink(username);
  const input = document.getElementById("referralLinkInput");
  if (input) input.value = link;
  const text = document.getElementById("referralLinkText");
  if (text) text.textContent = link;
  loadReferralCount();
}

async function loadReferralCount() {
  const el = document.getElementById("referralCount");
  const listEl = document.getElementById("referralList");
  if (!currentUser) return;
  try {
    const snap = await db.collection("users").doc(currentUser.uid).get();
    const d = snap.exists ? snap.data() : {};
    // Count from the referrals array when present (most reliable), else the counter.
    const refs = Array.isArray(d.referrals) ? d.referrals : [];
    const count = refs.length || (d.referralCount || 0);
    if (el) el.textContent = count;

    // Show the list of people you invited (their usernames).
    if (listEl) {
      if (refs.length) {
        const items = refs.map(r => {
          const un = (typeof r === "string") ? "" : (r.username || r.displayName || "");
          return un ? `<span class="referral-chip">@${escapeHtml(un)}</span>` : "";
        }).filter(Boolean).join("");
        if (items) {
          listEl.innerHTML = `<div class="referral-list-title">People you invited</div><div class="referral-chips">${items}</div>`;
          listEl.style.display = "block";
        } else {
          listEl.style.display = "none";
        }
      } else {
        listEl.style.display = "none";
      }
    }
  } catch (e) {
    console.warn("Referral count load failed:", e);
  }
}

function copyReferralLink() {
  const link = getReferralLink();
  const done = () => showNotifToast("🔗 Invite link copied!", "success");
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(link).then(done).catch(() => fallbackCopy(link, done));
  } else {
    fallbackCopy(link, done);
  }
}
function fallbackCopy(text, done) {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand("copy"); done(); } catch (e) { showNotifToast("Copy failed", "error"); }
  document.body.removeChild(ta);
}

function shareReferralLink() {
  const link = getReferralLink();
  const text = "Join me on Nexa Messenger — fast, private chat with voice notes, stories & more. Sign up with my link:";
  if (navigator.share) {
    navigator.share({ title: "Nexa Messenger", text, url: link }).catch(() => {});
  } else {
    copyReferralLink();
  }
}

/* =========================================================================
   RETURNING-USER WELCOME POPUP (re-engagement nudge)
   When a signed-in user opens the app after being offline for ~2-3+ days,
   we show a fun "you disappear o" popup once (then once per 30 days per
   device, tracked in localStorage) that nudges them to Invite their friends
   via the existing referral link. It is non-blocking: it appears AFTER the
   app is fully revealed so the main UI stays usable behind it. Absence is
   computed from the user's OWN presence doc's lastSeen freshness (falling
   back to last_login when no presence doc exists yet).
   ========================================================================= */
const RETURN_WELCOME_MIN_GAP_MS = 2.5 * 24 * 60 * 60 * 1000; // offline for 2.5+ days
const RETURN_WELCOME_COOLDOWN_MS = 30 * 24 * 60 * 60 * 1000; // once per 30 days

function showReturningWelcome() {
  const modal = document.getElementById("welcomeBackModal");
  if (modal) {
    modal.classList.add("active");
    modal.setAttribute("aria-hidden", "false");
    try { localStorage.setItem("nexa_return_welcome_seen", String(Date.now())); } catch (e) {}
  }
}

function dismissReturningWelcome() {
  const modal = document.getElementById("welcomeBackModal");
  if (modal) {
    modal.classList.remove("active");
    modal.setAttribute("aria-hidden", "true");
  }
}

function returningWelcomeInvite() {
  dismissReturningWelcome();
  // Native share sheet on mobile (WhatsApp-style, friendlier than a bare copy).
  // Falls back to copying the referral link when Web Share isn't available.

  const link = getReferralLink();
  const doShare = async () => {
    await getMyUsername();
    if (navigator.share) {
      try {
        await navigator.share({ title: "Join me on Nexa Messenger", text: "Yo! Come and gist with me on Nexa Messenger — " + link });
        return;
      } catch (e) {
        if (e.name === "AbortError") return;
        // Fall through to clipboard copy on failure/unsupported.
 
      }
    }
    copyReferralLink();
  };
  doShare().catch(() => { try { copyReferralLink(); } catch (e) {} });
}

async function checkReturningUserWelcome() {
  if (!currentUser) return;
  try {
    let seen = 0;
    try { seen = parseInt(localStorage.getItem("nexa_return_welcome_seen") || "0", 10) || 0; } catch (e) {}
    if (seen && Date.now() - seen < RETURN_WELCOME_COOLDOWN_MS) return;
    // Absence signal: the user's OWN presence doc. lastSeen (heartbeat by
    // this device while open) is the freshest last-online timestamp; if there's
    // no presence doc yet, fall back to the users doc's last_login.
    const presenceSnap = await db.collection("presence").doc(currentUser.uid).get();
    let lastActive = presenceSnap.exists ? (presenceSnap.data().lastSeen || presenceSnap.data().last_seen || 0) : 0;
    if (!lastActive) {
      const userSnap = await db.collection("users").doc(currentUser.uid).get();
      const ud = userSnap.exists ? userSnap.data() : {};
      lastActive = ud.last_login || ud.lastLogin || ud.createdAt || 0;
      if (typeof lastActive === "object" && lastActive && lastActive.toMillis) lastActive = lastActive.toMillis();
    }
    if (!lastActive) return;
    if (Date.now() - lastActive < RETURN_WELCOME_MIN_GAP_MS) return;
    // Wait a beat so it pops as the user lands, after the app is revealed.

    setTimeout(showReturningWelcome, 1200);
  } catch (e) {
    console.warn("Returning-welcome check skipped:", e);
  }
}

window.showReturningWelcome = showReturningWelcome;
window.dismissReturningWelcome = dismissReturningWelcome;

function renderSettingsTab() {
  // Never leave a stale sub-page open when the tab is (re)entered.
  closeSettingsSubPage();
  renderSettingsProfileCard();
  loadNotificationSettings();
  initReferralCard();
  updateNotificationHistoryBadge();
  updateAutoSaveToggleUI();
  updateEnterToSendToggleUI();
  updateHideNotifPreviewToggleUI();

  const grid = document.getElementById("settingsThemeGrid");
  if (!grid) return;
  grid.innerHTML = "";

  const themes = [
    { id: 'light', name: 'Nexa White', color: '#eef2f7', icon: 'sun' },
    { id: 'nexa', name: 'Nexa Deep Blue', color: '#2b8fff', icon: 'moon' }
  ];

  themes.forEach(t => {
    const card = document.createElement("div");
    card.className = "theme-card-option" + (currentTheme === t.id ? " active" : "");
    card.onclick = () => {
      setTheme(t.id);
      renderSettingsTab();
      showNotifToast(`Theme set to ${t.name}`, 'success');
    };

    card.innerHTML = `
      <div class="theme-swatch" style="background: ${t.color}"></div>
      <div class="theme-option-name"><i data-lucide="${t.icon}" style="width: 13px; height: 13px;"></i> ${t.name}</div>
      ${currentTheme === t.id ? '<div class="theme-check"><i data-lucide="check" style="width: 12px; height: 12px;"></i></div>' : ''}
    `;
    grid.appendChild(card);
  });
  if (window.lucide) lucide.createIcons();
}

/* ── Settings sub-page router ─────────────────────────────────────────────
   Settings is a classified list; each row opens a sub-page inside the same
   pane (WhatsApp-style drill-down). Rendering is pure visibility toggling so
   every element id stays stable. */

let settingsActiveSubPage = null;

const SETTINGS_SUBPAGE_TITLES = {
  personal: 'Personal Info',
  privacy: 'Privacy & Security',
  account: 'Account',
  notifications: 'Notifications',
  appearance: 'Appearance & Theme',
  wallpaper: 'Chat Wallpaper',
  media: 'Messages & Media',
  invite: 'Invite Friends',
  ai: 'AI Assistant',
  storage: 'Storage & Cache',
  about: 'About Nexa'
};

function openSettingsSubPage(name) {
  const root = document.getElementById('settingsRoot');
  const page = document.querySelector('.settings-subpage[data-subpage="' + name + '"]');
  if (!page) return;
  document.querySelectorAll('.settings-subpage').forEach(p => p.classList.remove('active'));
  if (root) root.classList.add('hidden');
  page.classList.add('active');
  settingsActiveSubPage = name;

  // Paint per-page dynamic content lazily.
  if (name === 'personal') renderProfileTab();
  if (name === 'privacy') { renderBlockedContactsList(); updateAppLockToggleUI(); updateHideNotifPreviewToggleUI(); }
  if (name === 'account') {
    const em = document.getElementById('accountEmail');
    if (em) em.textContent = (currentUser && currentUser.email) || 'No email';
  }
  if (name === 'storage') renderStorageUsage();
  if (name === 'about') renderAboutInfo();
  if (name === 'language') updateLanguageUI();
  if (name === 'myvideos' && window.NexaVideos) window.NexaVideos.renderMyVideos();

  const scroller = page.querySelector('.settings-subpage-body');
  if (scroller) scroller.scrollTop = 0;
  if (window.lucide) lucide.createIcons();
}

function closeSettingsSubPage() {
  document.querySelectorAll('.settings-subpage').forEach(p => p.classList.remove('active'));
  const root = document.getElementById('settingsRoot');
  if (root) root.classList.remove('hidden');
  settingsActiveSubPage = null;
  // Drop the My Videos listener so a closed sub-page stops reading Firestore.
  if (window.NexaVideos) window.NexaVideos.closeMyVideos();
}

window.openSettingsSubPage = openSettingsSubPage;
window.closeSettingsSubPage = closeSettingsSubPage;

// Header card at the top of Settings (avatar + name + handle).
function renderSettingsProfileCard() {
  if (!currentUser) return;
  const pic = document.getElementById('myPic');
  const nameEl = document.getElementById('myName');
  const card = document.getElementById('settingsProfilePic');
  if (card && pic && pic.src) card.src = pic.src;
  const name = (nameEl && nameEl.textContent && nameEl.textContent !== 'Loading…') ? nameEl.textContent
             : (currentUser.displayName || (currentUser.email ? currentUser.email.split('@')[0] : 'User'));
  const nEl = document.getElementById('settingsProfileName');
  if (nEl) nEl.textContent = name;
  const hEl = document.getElementById('settingsProfileHandle');
  if (hEl) {
    const meDoc = allUsersData.find(u => u.uid === currentUser.uid);
    const uname = (meDoc && (meDoc.username || meDoc.usernameField)) || _myUsername || '';
    hEl.textContent = uname ? '@' + uname : 'Set your @username';
  }
}

/* ── Blocked contacts ───────────────────────────────────────────────────── */

function renderBlockedContactsList() {
  const box = document.getElementById('blockedContactsList');
  if (!box) return;
  const uids = Object.keys(blockedUsers).filter(uid => blockedUsers[uid]);
  if (!uids.length) {
    box.innerHTML = '<div class="settings-empty">No blocked contacts.</div>';
    return;
  }
  box.innerHTML = '';
  uids.forEach(uid => {
    const u = allUsersData.find(x => x.uid === uid) || {};
    const row = document.createElement('div');
    row.className = 'blocked-contact-row';
    const img = document.createElement('img');
    img.className = 'blocked-contact-avatar';
    img.src = safeMediaUrl(u.photo) || 'https://i.imgur.com/HeIi0wU.png';
    img.alt = '';
    const txt = document.createElement('div');
    txt.className = 'blocked-contact-text';
    const nm = document.createElement('div');
    nm.className = 'blocked-contact-name';
    nm.textContent = u.displayName || u.name || 'Nexa user';
    const sub = document.createElement('div');
    sub.className = 'blocked-contact-sub';
    sub.textContent = u.username ? '@' + u.username : 'Blocked';
    txt.appendChild(nm);
    txt.appendChild(sub);
    const btn = document.createElement('button');
    btn.className = 'blocked-contact-unblock';
    btn.textContent = 'Unblock';
    btn.onclick = () => setBlocked(uid, false);
    row.appendChild(img);
    row.appendChild(txt);
    row.appendChild(btn);
    box.appendChild(row);
  });
}

function setBlocked(uid, blocked) {
  if (!uid) return;
  if (blocked) blockedUsers[uid] = true; else delete blockedUsers[uid];
  savePrefs();
  scheduleRender();
  renderBlockedContactsList();
  if (document.getElementById('userProfileModal')) updateBlockButtonUI();
  showNotifToast(blocked ? 'User blocked' : 'User unblocked', blocked ? 'info' : 'success');
}

window.setBlocked = setBlocked;

function toggleBlockSelectedUser() {
  if (!selectedUser) return;
  setBlocked(selectedUser.uid, !blockedUsers[selectedUser.uid]);
}

function updateBlockButtonUI() {
  const label = document.getElementById('upBlockLabel');
  const btn = document.getElementById('upBlockBtn');
  if (!label || !selectedUser) return;
  const isBlocked = !!blockedUsers[selectedUser.uid];
  label.textContent = isBlocked ? 'Unblock' : 'Block';
  if (btn) btn.classList.toggle('blocked', isBlocked);
}

/* ── Blocking from inside a chat ────────────────────────────────────────── */

// Chat Info panel action: reflect the current block state and let the user
// toggle it without leaving the conversation.
function updateInfoBlockAction() {
  const text = document.getElementById('infoBlockText');
  if (!text) return;
  if (!selectedUser || isSelfChat()) {
    const wrap = document.getElementById('infoBlockAction');
    if (wrap) wrap.style.display = 'none';
    return;
  }
  const isBlocked = !!blockedUsers[selectedUser.uid];
  text.textContent = isBlocked ? 'Unblock Contact' : 'Block Contact';
}

async function toggleBlockSelectedUserFromInfo() {
  if (!selectedUser || isSelfChat()) return;
  const uid = selectedUser.uid;
  const willBlock = !blockedUsers[uid];
  const name = selectedUser.displayName || selectedUser.name || 'this contact';
  if (willBlock && !await nexaConfirm(
    "They won't be able to message you or see your stories, and their chat will be hidden from your list.",
    { title: 'Block ' + name + '?', okLabel: 'Block', danger: true }
  )) return;
  setBlocked(uid, willBlock);
  updateInfoBlockAction();
  updateBlockedChatBanner();
  renderMessageList();
}

// Composer banner: makes a blocked conversation self-explanatory and gives a
// one-tap way back. Also locks the composer so nothing can be sent.
function updateBlockedChatBanner() {
  const banner = document.getElementById('blockedChatBanner');
  if (!banner) return;
  const blocked = !!(selectedUser && !isSelfChat() && blockedUsers[selectedUser.uid]);
  banner.style.display = blocked ? 'flex' : 'none';
  // The banner sits just above .input-area (a sibling, not a parent), so target
  // the composer itself to lock the text box and hide the attach/record buttons.
  const inputArea = banner.nextElementSibling && banner.nextElementSibling.classList.contains('input-area')
    ? banner.nextElementSibling
    : document.querySelector('.input-area');
  if (inputArea) inputArea.classList.toggle('blocked-chat', blocked);
  if (blocked && window.lucide) lucide.createIcons();
}

function unblockCurrentChat() {
  if (!selectedUser) return;
  setBlocked(selectedUser.uid, false);
  updateBlockedChatBanner();
  updateInfoBlockAction();
  renderMessageList();
}

/* ── Chat list long-press action sheet (Block / Delete) ─────────────────── */

let actionSheetUser = null;
let actionSheetGroup = null;

/* Long-press sheet, shared by 1:1 contacts and groups. `group` is null for a
   contact. Block/Delete only make sense for a 1:1, so those rows are hidden
   for groups rather than shown and no-oped. */
function openChatActionSheet(user, group) {
  if (!group && (!user || user.isSelf)) return;
  actionSheetUser = user || null;
  actionSheetGroup = group || null;

  const isGroup = !!group;
  const key = isGroup ? groupChatKey(group.id) : contactChatKey(user.uid);
  const name = isGroup
    ? (group.name || 'Group')
    : (user.displayName || user.name || 'Chat Options');

  const title = document.getElementById('chatActionSheetTitle');
  if (title) title.textContent = name;

  const blockRow = document.getElementById('chatActionBlock');
  if (blockRow) blockRow.style.display = isGroup ? 'none' : '';
  const label = document.getElementById('chatActionBlockLabel');
  if (label) label.textContent = blockedUsers[user && user.uid] ? 'Unblock Contact' : 'Block Contact';

  // Delete removes a 1:1 conversation. A group has no per-member delete (you
  // leave or delete the group itself from Group Info), so the row is hidden
  // rather than shown and rejected.
  const delRow = document.getElementById('chatActionDelete');
  if (delRow) delRow.style.display = isGroup ? 'none' : '';

  // Archive / Lock sit above Block: they are everyday list actions, blocking
  // is not. Rebuilt each open so the labels reflect the current state.
  const list = document.getElementById('chatActionList');
  const extra = document.getElementById('chatActionArchiveLock');
  if (extra) extra.remove();
  if (list) {
    const wrap = document.createElement('div');
    wrap.id = 'chatActionArchiveLock';
    wrap.innerHTML = archiveLockSheetRows(key, name);
    list.insertBefore(wrap, list.firstChild);
  }

  const groupSlot = document.getElementById('chatActionGroup');
  if (groupSlot) groupSlot.innerHTML = '';

  const sheet = document.getElementById('chatActionSheet');
  if (sheet) sheet.classList.add('active');
  if (window.lucide) lucide.createIcons();
}

/* ── Archive & Lock (1:1 chats and groups) ─────────────────────────────────
   Both are list organisation, so they follow mute/favourite/block: a device-
   local map in nexaPrefs, keyed by chat key. Keys are a contact uid for a 1:1
   (self-chat is just your own uid) and `g_<groupId>` for a group, so a group id
   can never collide with a uid.

   Archive: the row leaves the main list and shows under an "Archived" row with
   its unread count. A new message does NOT pop it back out — that is the point
   of archiving a busy group, and it matches what the owner asked for.

   Lock: opening the chat asks for the App Lock PIN (or biometrics). It is a
   shoulder-surfing guard on this device, not encryption — the messages are
   still plain in Firestore and readable by anyone with the account. Reusing
   the App Lock PIN means one code to remember instead of two. */

function isGroupChatKey(key) { return typeof key === 'string' && key.startsWith('g_'); }

// Chat key for a 1:1 contact row.
function contactChatKey(uid) {
  if (!uid) return '';
  const me = currentUser && currentUser.uid;
  if (!me) return uid;
  return getChatKey(me, uid);
}

function groupChatKey(groupId) { return groupId ? 'g_' + groupId : ''; }

function isArchivedChat(key) { return !!(key && archivedChats[key]); }
function isLockedChat(key) { return !!(key && lockedChats[key]); }

function setArchivedChat(key, on) {
  if (!key) return;
  if (on) archivedChats[key] = true; else delete archivedChats[key];
  savePrefs();
  if (typeof renderUsers === 'function') renderUsers();
  if (typeof renderMyGroups === 'function') renderMyGroups();
}

function setLockedChat(key, on) {
  if (!key) return;
  if (on) lockedChats[key] = true; else delete lockedChats[key];
  savePrefs();
  if (typeof renderUsers === 'function') renderUsers();
  if (typeof renderMyGroups === 'function') renderMyGroups();
}

// Group rows carry their own state so the long-press sheet knows what it is
// acting on without a second lookup.
function groupHasUnread(g) {
  const seen = (typeof getCommunitySeen === 'function') ? getCommunitySeen() : {};
  const seenAt = seen['g_' + g.id] || 0;
  return (g.lastMessageTime || 0) > seenAt;
}

/* Is App Lock usable right now? Locking a chat needs a PIN to unlock it, so we
   never let a chat be locked on a device with no PIN — that would be a chat
   you cannot open. */
function appLockAvailable() {
  try { return !!localStorage.getItem(APP_LOCK_KEY); } catch (e) { return false; }
}

/* Ask for the PIN before opening a locked chat. Resolves true when unlocked.

   Reuses the App Lock modal markup so there is one PIN UI in the app. The
   biometric path is offered first when the device supports it and the user
   enabled it, because that is the nicer unlock. */
async function requestChatUnlock(key) {
  // Fingerprint is offered whenever the DEVICE can do it, not only when the
  // user already registered one during App Lock setup. That is the difference
  // between "PIN alone" and "PIN or fingerprint" on a locked chat: a user who
  // set App Lock up as PIN-only can still tap the fingerprint button here and
  // enrol on the spot.
  const canBio = await biometricSupported();
  const hasBio = biometricEnabled();

  return new Promise((resolve) => {
    const modal = document.getElementById('appLockSetupModal');
    const body = document.getElementById('appLockSetupBody');
    const title = document.getElementById('appLockSetupTitle');
    if (!modal || !body) { resolve(true); return; }   // no UI -> never trap the user
    if (title) title.textContent = 'Locked chat';

    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      modal.classList.remove('active');
      resolve(ok);
    };

    body.innerHTML = `
      <div class="als-intro">This chat is locked. ${canBio ? 'Unlock with your fingerprint or PIN.' : 'Enter your PIN to open it.'}</div>
      ${canBio ? `
      <button class="als-method" id="alsChatBio">
        <span class="als-method-icon bio"><i data-lucide="fingerprint" style="width:20px;height:20px;"></i></span>
        <span class="als-method-text">
          <span class="als-method-title">Use fingerprint / Face</span>
          <span class="als-method-sub">${hasBio ? 'Or enter your PIN below' : 'You will be asked to register it once'}</span>
        </span>
      </button>` : ''}
      <div class="als-field">
        <label class="als-label">PIN</label>
        <input class="als-input" id="alsChatPin" type="password" inputmode="numeric"
               maxlength="4" placeholder="••••" autocomplete="off">
      </div>
      <div class="als-error" id="alsChatError"></div>
      <div class="als-actions">
        <button class="als-btn ghost" id="alsChatCancel">Cancel</button>
        <button class="als-btn primary" id="alsChatUnlock">Unlock</button>
      </div>
    `;
    modal.classList.add('active');
    if (window.lucide) lucide.createIcons();

    const pinEl = document.getElementById('alsChatPin');
    const errEl = document.getElementById('alsChatError');
    const tryUnlock = () => {
      const pin = (pinEl && pinEl.value) || '';
      if (hashAppLockPin(pin) !== localStorage.getItem(APP_LOCK_KEY)) {
        if (errEl) errEl.textContent = 'Wrong PIN — try again';
        if (pinEl) { pinEl.value = ''; pinEl.focus(); }
        return;
      }
      finish(true);
    };
    const bioBtn = document.getElementById('alsChatBio');
    if (bioBtn) {
      bioBtn.addEventListener('click', async () => {
        bioBtn.disabled = true;
        try {
          // No credential yet: register now, so fingerprint is usable from
          // here on for this chat and for App Lock.
          if (!biometricEnabled()) {
            const enrolled = await registerBiometric();
            if (!enrolled) {
              if (errEl) errEl.textContent = 'Fingerprint setup cancelled — use your PIN';
              if (pinEl) pinEl.focus();
              return;
            }
            updateAppLockToggleUI();
          }
          const okBio = await verifyBiometric();
          if (okBio) { finish(true); return; }
          if (errEl) errEl.textContent = 'Fingerprint not recognised — use your PIN';
          if (pinEl) pinEl.focus();
        } catch (_) {
          if (errEl) errEl.textContent = 'Fingerprint unavailable — use your PIN';
          if (pinEl) pinEl.focus();
        } finally {
          bioBtn.disabled = false;
        }
      });
      // Offer the fingerprint straight away: the user opened a locked chat
      // intending to get in, so make the fast path the default one. Only
      // auto-prompt when a credential already exists — the first-time
      // registration should be a deliberate tap.
      if (hasBio) setTimeout(() => { if (!settled && bioBtn) bioBtn.click(); }, 220);
    }
    document.getElementById('alsChatUnlock').addEventListener('click', tryUnlock);
    document.getElementById('alsChatCancel').addEventListener('click', () => finish(false));
    if (pinEl) {
      pinEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') tryUnlock(); });
      if (!hasBio) setTimeout(() => pinEl.focus(), 140);
    }
  });
}

/* Toggle lock from a long-press sheet. Locking on a device with no PIN sends
   the user through App Lock setup first — locking without a way in would make
   the chat unopenable.

   REMOVING a lock must be verified too. It used to just delete it, which made
   the lock pointless: anyone holding the unlocked phone could long-press the
   chat, tap "Unlock Chat", and the protection was gone without ever knowing the
   PIN. The lock now has to be proved before it can be taken off. */
async function toggleLockChat(key, label) {
  if (!key) return;
  const name = label || 'this chat';
  if (isLockedChat(key)) {
    // No PIN on the device means there is nothing to verify against; leaving it
    // locked would be a chat that can never be opened, so allow the removal.
    if (appLockAvailable()) {
      const ok = await requestChatUnlock(key);
      if (!ok) {
        showNotifToast('Lock kept — ' + name + ' is still locked', 'info');
        return;
      }
    }
    setLockedChat(key, false);
    delete unlockedThisSession[key];
    showNotifToast('Unlocked — ' + name + ' can be opened normally', 'info');
    return;
  }
  if (!appLockAvailable()) {
    const wantsSetup = await nexaConfirm(
      'Locked chats need a PIN to open. Set up App Lock now, then lock this chat.',
      { title: 'Set up a PIN first', okLabel: 'Set up PIN' }
    );
    if (wantsSetup) openAppLockSetupModal();
    return;
  }
  setLockedChat(key, true);
  showNotifToast('🔒 Locked — PIN required to open ' + name, 'success');
}

function toggleArchiveChat(key, label) {
  if (!key) return;
  const name = label || 'this chat';
  const on = !isArchivedChat(key);
  setArchivedChat(key, on);
  showNotifToast(on ? '📦 Archived — ' + name : 'Unarchived — ' + name, on ? 'info' : 'success');
}

// Escape a value for use INSIDE a single-quoted JS string that itself lives in
// an HTML attribute. escapeHtml alone is not enough: it emits &#39; for an
// apostrophe, the HTML parser decodes it back to ' before the handler is
// parsed, and a contact named O'Brien then breaks the whole onclick. The
// backslash is escaped first so the added backslashes are not doubled.
function escapeJsAttr(str) {
  return escapeHtml(String(str == null ? '' : str).replace(/\\/g, '\\\\').replace(/'/g, "\\'"));
}

// Rows for the long-press sheet (1:1 and group).
function archiveLockSheetRows(key, label) {
  const archived = isArchivedChat(key);
  const locked = isLockedChat(key);
  const k = escapeJsAttr(key);
  const l = escapeJsAttr(label || '');
  return `
    <div class="chat-action-item" onclick="event.stopPropagation();toggleArchiveChat('${k}','${l}');closeChatActionSheet();">
      <span class="chat-action-icon"><i data-lucide="${archived ? 'archive-restore' : 'archive'}" style="width:18px;height:18px;"></i></span>
      <span class="chat-action-text">${archived ? 'Unarchive Chat' : 'Archive Chat'}</span>
    </div>
    <div class="chat-action-item" onclick="event.stopPropagation();toggleLockChat('${k}','${l}');closeChatActionSheet();">
      <span class="chat-action-icon"><i data-lucide="${locked ? 'lock-open' : 'lock'}" style="width:18px;height:18px;"></i></span>
      <span class="chat-action-text">${locked ? 'Remove Lock (PIN)' : 'Lock Chat'}</span>
    </div>`;
}

/* Gate for opening a locked chat. Returns true when the caller may proceed.

   Unlocked chats and chats with no PIN set (nothing to verify against) pass
   straight through — a device that lost its App Lock must not be left with
   chats it can never open. Within one session the chat stays open after the
   first unlock; it re-locks on app reload, which is what a lock is for. */
const unlockedThisSession = {};

async function ensureChatUnlocked(key) {
  if (!key || !isLockedChat(key)) return true;
  if (unlockedThisSession[key]) return true;
  // No PIN on this device: nothing to verify against, so let the chat open.
  // The session flag MUST be set here too. Callers re-enter the open function
  // on `true`, which re-checks the same unset flag — returning true without
  // recording it made every open recurse forever and hang the UI.
  if (!appLockAvailable()) {
    unlockedThisSession[key] = true;
    return true;
  }
  const ok = await requestChatUnlock(key);
  if (ok) unlockedThisSession[key] = true;
  return ok;
}

/* ── Archived section ──────────────────────────────────────────────────────
   One collapsible row ("📦 Archived  N") that expands into the archived chats.
   It is its own container, not part of #users, because the chat list re-renders
   by diffing its own children — appending archived rows there would fight it.
   The unread count is the sum across archived conversations, so archiving a
   busy group still tells you something arrived. */

let archivedSectionOpen = false;

function archivedUnreadCount() {
  let n = 0;
  allUsersData.forEach(u => {
    if (isArchivedChat(contactChatKey(u.uid))) n += unreadMessages[u.uid] || 0;
  });
  myGroups.forEach(g => {
    if (isArchivedChat(groupChatKey(g.id)) && groupHasUnread(g)) n += 1;
  });
  return n;
}

/* Gestures for a row inside the Archived drawer.
   An archived row is otherwise a dead end: the drawer is painted from its own
   markup, so it never got the main list's long-press and there was no way to
   reach Unarchive or Unlock once something went in. Three gestures, matching
   the main list plus the swipe people expect here:
     tap       -> open (through the lock gate)
     long-press-> the action sheet, which carries Unarchive / Unlock
     swipe left-> unarchive straight away, the WhatsApp gesture
   `touch-action: pan-y` on the row leaves vertical scrolling to the browser
   and keeps horizontal drags for us, so the drawer still scrolls normally. */
function bindArchivedRowGestures(row, opts) {
  if (!row) return;
  const onOpen = opts.onOpen || function () {};
  const onMenu = opts.onMenu || function () {};
  const onUnarchive = opts.onUnarchive || function () {};

  let timer = null;
  let swallowClick = false;   // a long press or a swipe already handled this tap
  let swiping = false;
  let startX = 0, startY = 0, dx = 0;

  const cancelHold = () => { if (timer) { clearTimeout(timer); timer = null; } };

  // The wrapper holds still and clips; the inner row is what slides.
  const inner = row.querySelector('.archived-row-inner') || row;
  const resetSwipe = () => {
    row.classList.remove('archived-swiping');
    inner.style.transform = '';
    swiping = false;
    dx = 0;
  };

  row.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    swallowClick = false;
    resetSwipe();
    startX = e.clientX;
    startY = e.clientY;
    cancelHold();
    timer = setTimeout(() => {
      timer = null;
      swallowClick = true;
      if (navigator.vibrate) { try { navigator.vibrate(40); } catch (err) {} }
      onMenu();
    }, 500);
  });

  row.addEventListener('pointermove', (e) => {
    if (!timer && !swiping) return;
    const mx = e.clientX - startX;
    const my = e.clientY - startY;
    if (!swiping) {
      // Only claim the gesture once it is clearly sideways, so scrolling the
      // drawer vertically is never mistaken for a swipe.
      if (Math.abs(mx) > 10 && Math.abs(mx) > Math.abs(my) * 1.4) {
        swiping = true;
        cancelHold();
        row.classList.add('archived-swiping');
      } else {
        return;
      }
    }
    dx = Math.min(0, mx);                      // leftwards only
    inner.style.transform = 'translateX(' + dx + 'px)';
  });

  row.addEventListener('pointerup', () => {
    cancelHold();
    if (!swiping) return;
    const passed = dx <= -72;
    // The browser still delivers a click after the drag; it must not open the
    // chat the row was just swiped away from.
    swallowClick = true;
    resetSwipe();
    if (passed) onUnarchive();
  });

  row.addEventListener('pointercancel', () => { cancelHold(); resetSwipe(); });
  row.addEventListener('pointerleave', () => { if (swiping) { cancelHold(); resetSwipe(); } });

  // Desktop right-click, and the Android fallback when a long press arrives as
  // a contextmenu instead of our timer.
  row.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    e.stopPropagation();
    cancelHold();
    resetSwipe();
    swallowClick = true;
    onMenu();
  });

  row.addEventListener('click', (e) => {
    if (swallowClick) {
      swallowClick = false;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    onOpen();
  });
}

function toggleArchivedSection() {
  archivedSectionOpen = !archivedSectionOpen;
  renderArchivedChats();
}

function renderArchivedChats() {
  const box = document.getElementById('archivedSectionChats');
  if (!box) return;

  const q = (document.getElementById('userSearch')?.value || '').trim();
  if (q) { box.innerHTML = ''; return; }

  const chats = allUsersData.filter(u =>
    !blockedUsers[u.uid] && isConnectedTo(u.uid) && isArchivedChat(contactChatKey(u.uid))
  );
  const total = chats.length;
  if (!total) { box.innerHTML = ''; return; }

  const unread = archivedUnreadCount();
  const rows = archivedSectionOpen ? chats.map(u => {
    const name = escapeHtml(u.displayName || 'User');
    const n = unreadMessages[u.uid] || 0;
    const locked = isLockedChat(contactChatKey(u.uid));
    const badge = n > 0 ? `<span class="unread-badge">${n > 99 ? '99+' : n}</span>` : '';
    return `
      <div class="archived-item" data-uid="${escapeHtml(u.uid)}">
        <span class="archived-swipe-hint"><i data-lucide="archive-restore" style="width:14px;height:14px;"></i> Unarchive</span>
        <div class="archived-row-inner">
          <div class="user-avatar-wrap">
            <img class="user-avatar" src="${safeMediaUrl(u.photo) || 'https://i.imgur.com/HeIi0wU.png'}"
                 onerror="this.src='https://i.imgur.com/HeIi0wU.png'">
          </div>
          <div class="user-info">
            <div class="user-name">${locked ? '🔒 ' : ''}${name}</div>
            <div class="user-preview">${escapeHtml(latestMsgText[u.uid] || 'Archived chat')}</div>
          </div>
          ${badge}
        </div>
      </div>`;
  }).join('') : '';

  box.innerHTML = `
    <div class="archived-header" onclick="toggleArchivedSection()">
      <span class="archived-icon"><i data-lucide="archive" style="width:16px;height:16px;"></i></span>
      <span class="archived-title">Archived</span>
      <span class="archived-count">${total}</span>
      ${unread > 0 ? `<span class="unread-badge archived-unread">${unread > 99 ? '99+' : unread}</span>` : ''}
      <span class="archived-chevron${archivedSectionOpen ? ' open' : ''}"><i data-lucide="chevron-down" style="width:16px;height:16px;"></i></span>
    </div>
    ${rows}`;

  box.querySelectorAll('.archived-item[data-uid]').forEach(row => {
    const uid = row.dataset.uid;
    const contact = chats.find(c => c.uid === uid);
    bindArchivedRowGestures(row, {
      onOpen: () => openArchivedContact(uid),
      onMenu: () => { if (contact) openChatActionSheet(contact); },
      onUnarchive: () => toggleArchiveChat(contactChatKey(uid), contact && (contact.displayName || 'User'))
    });
  });

  if (window.lucide) lucide.createIcons();
}

/* Opening an archived chat goes through the same lock gate as any other. */
async function openArchivedContact(uid) {
  const contact = allUsersData.find(u => u.uid === uid);
  if (!contact) return;
  if (!await ensureChatUnlocked(contactChatKey(uid))) return;
  selectChat(contact);
}

function closeChatActionSheet() {
  actionSheetUser = null;
  actionSheetGroup = null;
  const sheet = document.getElementById('chatActionSheet');
  if (sheet) sheet.classList.remove('active');
}

async function blockFromActionSheet() {
  if (!actionSheetUser) return;
  const user = actionSheetUser;
  const willBlock = !blockedUsers[user.uid];
  const name = user.displayName || user.name || 'this contact';
  closeChatActionSheet();
  if (willBlock && !await nexaConfirm(
    "They won't be able to message you or see your stories, and their chat will be hidden from your list.",
    { title: 'Block ' + name + '?', okLabel: 'Block', danger: true }
  )) return;
  setBlocked(user.uid, willBlock);
  if (selectedUser && selectedUser.uid === user.uid) {
    updateBlockedChatBanner();
    updateInfoBlockAction();
    renderMessageList();
  }
}

function deleteFromActionSheet() {
  if (!actionSheetUser) return;
  const user = actionSheetUser;
  closeChatActionSheet();
  openDeleteChatModal(user);
}

/* ── Change password ───────────────────────────────────────────────────── */

async function sendPasswordResetFromSettings() {
  if (!currentUser || !currentUser.email) {
    showNotifToast('No email on this account', 'error');
    return;
  }
  if (!await nexaConfirm("We will email a reset link to " + currentUser.email + '.', { title: 'Reset password?', okLabel: 'Send Link' })) return;
  try {
    await auth.sendPasswordResetEmail(currentUser.email);
    showNotifToast('Reset link sent — check your inbox', 'success');
  } catch (e) {
    showNotifToast('Could not send reset link: ' + e.message, 'error');
  }
}

/* ── Modern dialog engine (replaces native alert/confirm/prompt) ─────────
   Native dialogs render the browser's own chrome ("This page says…"), look
   dated, block the JS thread, and can't be themed. These promise-based
   replacements use the app's own card UI so every confirmation matches the
   product. Browser-level guards (beforeunload, FCM permission, file pickers)
   still use native APIs where the platform requires them. */

let _nexaDialogResolve = null;

function _nexaDialogOpen(opts) {
  return new Promise(resolve => {
    const overlay = document.getElementById('nexaDialog');
    if (!overlay) { // markup missing — fall back so callers never hang
      resolve(opts.type === 'prompt' ? null : (opts.type === 'confirm' ? false : undefined));
      return;
    }
    _nexaDialogResolve = resolve;

    const iconEl = document.getElementById('nexaDialogIcon');
    const titleEl = document.getElementById('nexaDialogTitle');
    const msgEl = document.getElementById('nexaDialogMessage');
    const inputEl = document.getElementById('nexaDialogInput');
    const errEl = document.getElementById('nexaDialogError');
    const actionsEl = document.getElementById('nexaDialogActions');

    const kind = opts.type || 'alert';
    const tone = opts.tone || (kind === 'confirm' && opts.danger ? 'danger' : kind === 'prompt' ? 'primary' : 'info');
    const icons = { info: 'info', success: 'check-circle-2', error: 'alert-circle', danger: 'alert-triangle', warning: 'alert-triangle', primary: 'info' };
    const iconName = icons[tone] || 'info';

    overlay.className = 'nexa-dialog-overlay tone-' + tone + ' kind-' + kind;
    iconEl.innerHTML = iconName ? `<i data-lucide="${iconName}" style="width: 22px; height: 22px;"></i>` : '';
    iconEl.style.display = iconName ? 'flex' : 'none';
    titleEl.textContent = opts.title || (kind === 'confirm' ? 'Are you sure?' : 'Nexa');
    titleEl.style.display = (opts.title || kind !== 'alert') ? 'block' : 'none';
    msgEl.textContent = opts.message || '';
    msgEl.style.display = opts.message ? 'block' : 'none';

    if (errEl) { errEl.textContent = ''; errEl.style.display = 'none'; }

    if (kind === 'prompt') {
      inputEl.style.display = 'block';
      inputEl.type = opts.inputType || 'text';
      inputEl.value = opts.value != null ? opts.value : '';
      inputEl.placeholder = opts.placeholder || '';
      inputEl.maxLength = opts.maxLength || 200;
      inputEl.inputMode = opts.inputMode || 'text';
    } else {
      inputEl.style.display = 'none';
    }

    const listEl = document.getElementById('nexaDialogList');
    if (listEl) {
      listEl.innerHTML = '';
      if (kind === 'select' && Array.isArray(opts.options)) {
        listEl.style.display = 'flex';
        const search = document.createElement('input');
        search.className = 'nexa-dialog-input';
        search.placeholder = opts.searchPlaceholder || 'Search…';
        const renderItems = (filter) => {
          listEl.querySelectorAll('.nexa-dialog-item').forEach(n => n.remove());
          const f = (filter || '').toLowerCase();
          opts.options
            .filter(o => !f || String(o.label).toLowerCase().includes(f))
            .forEach(o => {
              const b = document.createElement('button');
              b.className = 'nexa-dialog-item';
              b.textContent = o.label;
              b.onclick = () => _nexaDialogClose(o.value);
              listEl.appendChild(b);
            });
          if (!listEl.querySelector('.nexa-dialog-item')) {
            const empty = document.createElement('div');
            empty.className = 'nexa-dialog-empty';
            empty.textContent = 'No matches';
            listEl.appendChild(empty);
          }
        };
        if (opts.options.length > 6) {
          search.oninput = () => renderItems(search.value);
          listEl.appendChild(search);
        }
        renderItems('');
      } else {
        listEl.style.display = 'none';
      }
    }

    const okLabel = opts.okLabel || (kind === 'confirm' ? 'Confirm' : kind === 'prompt' ? 'OK' : 'OK');
    const cancelLabel = opts.cancelLabel || 'Cancel';
    actionsEl.innerHTML = '';
    if (kind !== 'alert') {
      const cancelBtn = document.createElement('button');
      cancelBtn.className = 'nexa-dialog-btn ghost';
      cancelBtn.textContent = cancelLabel;
      cancelBtn.onclick = () => _nexaDialogClose(kind === 'confirm' ? false : null);
      actionsEl.appendChild(cancelBtn);
    }
    if (kind !== 'select') {
      const okBtn = document.createElement('button');
      okBtn.className = 'nexa-dialog-btn ' + (tone === 'danger' ? 'danger' : 'primary');
      okBtn.textContent = okLabel;
      okBtn.onclick = () => {
        if (kind === 'prompt') {
          const val = inputEl.value.trim();
          if (opts.validate) {
            const err = opts.validate(val);
            if (err) {
              if (errEl) { errEl.textContent = err; errEl.style.display = 'block'; }
              inputEl.focus();
              return;
            }
          }
          _nexaDialogClose(val);
        } else {
          _nexaDialogClose(kind === 'confirm' ? true : undefined);
        }
      };
      actionsEl.appendChild(okBtn);
      if (kind === 'prompt') setTimeout(() => inputEl.focus(), 120);
      else setTimeout(() => okBtn.focus(), 120);
    }

    overlay.classList.add('active');
    if (window.lucide) lucide.createIcons();
    if (kind === 'prompt') setTimeout(() => { inputEl.select && inputEl.select(); }, 140);
  });
}

function _nexaDialogClose(result) {
  const overlay = document.getElementById('nexaDialog');
  if (overlay) overlay.classList.remove('active');
  const resolve = _nexaDialogResolve;
  _nexaDialogResolve = null;
  if (resolve) resolve(result);
}

function nexaAlert(message, opts) {
  opts = opts || {};
  return _nexaDialogOpen(Object.assign({ type: 'alert', message }, opts));
}

function nexaConfirm(message, opts) {
  opts = opts || {};
  return _nexaDialogOpen(Object.assign({ type: 'confirm', message }, opts));
}

function nexaPrompt(message, opts) {
  opts = opts || {};
  return _nexaDialogOpen(Object.assign({ type: 'prompt', message }, opts));
}

// Picker dialog: opts.options is [{ label, value }]; resolves the chosen value
// or null when dismissed.
function nexaSelect(message, opts) {
  opts = opts || {};
  return _nexaDialogOpen(Object.assign({ type: 'select', message }, opts));
}

function handleNexaDialogBackdrop(e) {
  const overlay = document.getElementById('nexaDialog');
  if (e.target !== overlay) return;
  // Backdrop tap = dismiss. Prompts resolve null, confirms resolve false.
  const kind = overlay.classList.contains('kind-prompt') ? null : false;
  _nexaDialogClose(kind);
}

window.nexaAlert = nexaAlert;
window.nexaConfirm = nexaConfirm;
window.nexaPrompt = nexaPrompt;
window.nexaSelect = nexaSelect;
window.handleNexaDialogBackdrop = handleNexaDialogBackdrop;

/* ── App Lock (device-local PIN, optional biometric unlock) ─────────────── */

const APP_LOCK_KEY = 'nexa_app_lock_hash';
const APP_LOCK_SESSION_KEY = 'nexa_app_lock_unlocked';
const APP_LOCK_BIO_KEY = 'nexa_app_lock_bio';
const APP_LOCK_CRED_KEY = 'nexa_app_lock_cred';

function hashAppLockPin(pin) {
  // Lightweight device-local digest — this is a convenience lock on the local
  // device, not a server credential, so a full KDF isn't warranted here.
  let h = 5381;
  const salted = 'nexa:' + pin + ':lock';
  for (let i = 0; i < salted.length; i++) h = ((h * 33) ^ salted.charCodeAt(i)) >>> 0;
  return h.toString(16);
}

/* ─ Biometric (WebAuthn platform authenticator) helpers ──────────────────
   The credential never leaves the device and no server is involved: this is
   a local convenience unlock, so the assertion is only used to prove the
   device authenticated its owner. The PIN stays as a permanent fallback so a
   device with no enrolled biometrics can never lock the user out. */

function _b64urlEncode(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function _b64urlDecode(str) {
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  const bin = atob(pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// True when the APK's native shell is hosting us (it exposes the bridge).
function _nativeBioBridge() {
  return (window.NexaAndroid && typeof window.NexaAndroid.canUseBiometrics === 'function')
    ? window.NexaAndroid : null;
}

// Capability probe. The Android WebView does NOT implement WebAuthn, so inside
// the APK the platform-authenticator path below would always report false and
// hide the feature. The native shell answers instead (see canUseBiometrics in
// MainActivity). Browser path is unchanged.
async function biometricSupported() {
  const bridge = _nativeBioBridge();
  if (bridge) {
    return await new Promise((resolve) => {
      let settled = false;
      const done = (v) => { if (!settled) { settled = true; resolve(!!v); } };
      window.__nexaBioCapability = done;
      // Never leave the row hanging if the bridge never answers.
      setTimeout(() => done(false), 2500);
      try { bridge.canUseBiometrics(); } catch (_) { done(false); }
    });
  }
  try {
    if (!window.PublicKeyCredential || !navigator.credentials) return false;
    if (typeof PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable !== 'function') return false;
    return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch (_) {
    return false;
  }
}

function biometricEnabled() {
  return localStorage.getItem(APP_LOCK_BIO_KEY) === '1' && !!localStorage.getItem(APP_LOCK_CRED_KEY);
}

// Registers a platform credential (fingerprint / Face ID / Windows Hello) and
// returns true when the authenticator accepted it.
async function registerBiometric() {
  // Native shell: enrolment belongs to the OS (Settings > Security), so there
  // is no credential for us to create. Prove the sensor works, then mark it on.
  const bridge = _nativeBioBridge();
  if (bridge && typeof bridge.verifyBiometric === 'function') {
    const ok = await verifyBiometric();
    if (!ok) return false;
    localStorage.setItem(APP_LOCK_BIO_KEY, '1');
    localStorage.setItem(APP_LOCK_CRED_KEY, 'native');
    return true;
  }
  const challenge = crypto.getRandomValues(new Uint8Array(32));
  const userId = crypto.getRandomValues(new Uint8Array(16));
  const cred = await navigator.credentials.create({
    publicKey: {
      challenge,
      rp: { name: 'Nexa Messenger' },
      user: { id: userId, name: 'nexa-lock', displayName: 'Nexa App Lock' },
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },
        { type: 'public-key', alg: -257 }
      ],
      authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'preferred' },
      timeout: 60000,
      attestation: 'none'
    }
  });
  if (!cred || !cred.rawId) return false;
  localStorage.setItem(APP_LOCK_CRED_KEY, _b64urlEncode(cred.rawId));
  localStorage.setItem(APP_LOCK_BIO_KEY, '1');
  return true;
}

// Prompts for the device biometric and returns true on a successful assertion.
async function verifyBiometric() {
  const bridge = _nativeBioBridge();
  if (bridge && typeof bridge.verifyBiometric === 'function') {
    return await new Promise((resolve) => {
      let settled = false;
      const done = (v) => { if (!settled) { settled = true; resolve(!!v); } };
      window.__nexaBioResult = done;
      setTimeout(() => done(false), 60000);
      try { bridge.verifyBiometric(); } catch (_) { done(false); }
    });
  }
  const credId = localStorage.getItem(APP_LOCK_CRED_KEY);
  if (!credId) return false;
  try {
    const challenge = crypto.getRandomValues(new Uint8Array(32));
    const assertion = await navigator.credentials.get({
      publicKey: {
        challenge,
        timeout: 60000,
        userVerification: 'required',
        allowCredentials: [{ id: _b64urlDecode(credId), type: 'public-key', transports: ['internal'] }]
      }
    });
    return !!assertion;
  } catch (_) {
    return false;
  }
}

/* ── App Lock setup modal ────────────────────────────────────────────────── */

async function toggleAppLock() {
  if (localStorage.getItem(APP_LOCK_KEY)) {
    openAppLockDisableModal();
    return;
  }
  openAppLockSetupModal();
}

function handleAppLockSetupOverlayClick(e) {
  if (e.target === e.currentTarget) closeAppLockSetup();
}

function closeAppLockSetup() {
  const modal = document.getElementById('appLockSetupModal');
  if (modal) modal.classList.remove('active');
}

async function openAppLockSetupModal() {
  const modal = document.getElementById('appLockSetupModal');
  const body = document.getElementById('appLockSetupBody');
  const title = document.getElementById('appLockSetupTitle');
  if (!modal || !body) { showNotifToast('Unable to open App Lock setup', 'error'); return; }
  // App Lock already on: this is the "add a fingerprint" entry point, so show
  // the biometric choice instead of asking for a new PIN.
  if (localStorage.getItem(APP_LOCK_KEY)) {
    openAppLockBioSetupModal();
    return;
  }
  if (title) title.textContent = 'Set up App Lock';

  const hasBio = await biometricSupported();
  body.innerHTML = `
    <div class="als-intro">Choose how Nexa should be unlocked on this device.</div>
    <button class="als-method" id="alsMethodPin" onclick="startPinSetup(false)">
      <span class="als-method-icon"><i data-lucide="lock-keyhole" style="width: 20px; height: 20px;"></i></span>
      <span class="als-method-text">
        <span class="als-method-title">PIN only</span>
        <span class="als-method-sub">Use a 4-digit PIN every time Nexa opens</span>
      </span>
      <span class="als-method-go"><i data-lucide="chevron-right" style="width: 18px; height: 18px;"></i></span>
    </button>
    ${hasBio ? `
    <button class="als-method" id="alsMethodBio" onclick="startPinSetup(true)">
      <span class="als-method-icon bio"><i data-lucide="fingerprint" style="width: 20px; height: 20px;"></i></span>
      <span class="als-method-text">
        <span class="als-method-title">PIN + Fingerprint / Face</span>
        <span class="als-method-sub">Unlock with your device biometrics, PIN as backup</span>
      </span>
      <span class="als-method-go"><i data-lucide="chevron-right" style="width: 18px; height: 18px;"></i></span>
    </button>` : `
    <div class="als-note">Biometric unlock isn't available on this device or browser — you can still use a PIN.</div>`}
  `;
  modal.classList.add('active');
  if (window.lucide) lucide.createIcons();
}

// PIN entry step. `withBio` requests a biometric credential after the PIN is set.
function startPinSetup(withBio) {
  const body = document.getElementById('appLockSetupBody');
  const title = document.getElementById('appLockSetupTitle');
  if (!body) return;
  if (title) title.textContent = 'Create your PIN';
  body.innerHTML = `
    <div class="als-field">
      <label class="als-label">4-digit PIN</label>
      <input class="als-input" id="alsPin1" type="password" inputmode="numeric" maxlength="4" placeholder="••••" autocomplete="off">
    </div>
    <div class="als-field">
      <label class="als-label">Confirm PIN</label>
      <input class="als-input" id="alsPin2" type="password" inputmode="numeric" maxlength="4" placeholder="••••" autocomplete="off">
    </div>
    <div class="als-error" id="alsError"></div>
    <div class="als-actions">
      <button class="als-btn ghost" onclick="openAppLockSetupModal()">Back</button>
      <button class="als-btn primary" onclick="confirmPinSetup(${withBio ? 'true' : 'false'})">Enable App Lock</button>
    </div>
  `;
  const p1 = document.getElementById('alsPin1');
  if (p1) setTimeout(() => p1.focus(), 120);
  if (window.lucide) lucide.createIcons();
}

async function confirmPinSetup(withBio) {
  const errEl = document.getElementById('alsError');
  const pin = (document.getElementById('alsPin1') || {}).value || '';
  const again = (document.getElementById('alsPin2') || {}).value || '';
  const fail = msg => { if (errEl) errEl.textContent = msg; };
  if (!/^\d{4}$/.test(pin)) { fail('PIN must be exactly 4 digits'); return; }
  if (again !== pin) { fail("PINs didn't match"); return; }

  localStorage.setItem(APP_LOCK_KEY, hashAppLockPin(pin));
  sessionStorage.setItem(APP_LOCK_SESSION_KEY, '1');

  if (withBio) {
    try {
      await registerBiometric();
    } catch (_) {
      localStorage.removeItem(APP_LOCK_BIO_KEY);
      localStorage.removeItem(APP_LOCK_CRED_KEY);
      showNotifToast('Biometric setup was cancelled — PIN unlock is active', 'info');
      updateAppLockToggleUI();
      closeAppLockSetup();
      return;
    }
  } else {
    localStorage.removeItem(APP_LOCK_BIO_KEY);
    localStorage.removeItem(APP_LOCK_CRED_KEY);
  }
  updateAppLockToggleUI();
  closeAppLockSetup();
  showNotifToast(biometricEnabled() ? 'App Lock enabled with biometrics' : 'App Lock enabled', 'success');
}

/* Add or remove the fingerprint on an App Lock that already exists.

   Before this, biometrics could only be chosen during the ORIGINAL setup — once
   App Lock was on with a PIN, the settings row only offered "turn it off". So a
   user who picked PIN-only could never switch fingerprint on without disabling
   App Lock entirely and starting over. This is that missing path. */
async function openAppLockBioSetupModal() {
  const modal = document.getElementById('appLockSetupModal');
  const body = document.getElementById('appLockSetupBody');
  const title = document.getElementById('appLockSetupTitle');
  if (!modal || !body) return;
  // Biometrics are a convenience layer over the PIN, never a replacement: the
  // PIN is the only thing that can still get the user in when the sensor
  // fails. So with no App Lock yet, set the PIN up first and enrol the
  // fingerprint at the end of that flow.
  if (!localStorage.getItem(APP_LOCK_KEY)) {
    startPinSetup(true);
    if (title) title.textContent = 'Create your PIN';
    modal.classList.add('active');
    if (window.lucide) lucide.createIcons();
    return;
  }
  const hasBio = await biometricSupported();
  const on = biometricEnabled();
  if (title) title.textContent = 'Fingerprint unlock';

  body.innerHTML = `
    <div class="als-intro">${
      on ? 'Fingerprint unlock is on for App Lock and for locked chats.'
         : 'Add your fingerprint or Face so you can open App Lock and locked chats without typing your PIN.'
    }</div>
    ${hasBio ? `
    <button class="als-method" id="alsBioToggle" onclick="toggleLockBiometric()">
      <span class="als-method-icon bio"><i data-lucide="fingerprint" style="width: 20px; height: 20px;"></i></span>
      <span class="als-method-text">
        <span class="als-method-title">${on ? 'Remove fingerprint' : 'Add fingerprint / Face'}</span>
        <span class="als-method-sub">${on ? 'You will use your PIN only' : 'Your PIN still works as a backup'}</span>
      </span>
      <span class="als-method-go"><i data-lucide="chevron-right" style="width: 18px; height: 18px;"></i></span>
    </button>` : `
    <div class="als-note">Fingerprint unlock isn't available on this device or browser. Your PIN still works.</div>`}
    <div class="als-error" id="alsError"></div>
    <div class="als-actions">
      <button class="als-btn ghost" onclick="closeAppLockSetup()">Done</button>
    </div>
  `;
  modal.classList.add('active');
  if (window.lucide) lucide.createIcons();
}

/* Turn the fingerprint on or off for an EXISTING App Lock. Removing requires
   the PIN (proving it is the owner, same rule as turning App Lock off). */
async function toggleLockBiometric() {
  const errEl = document.getElementById('alsError');
  // With no App Lock there is no PIN to verify against - the row is the entry
  // point, so fall into the PIN + fingerprint setup instead.
  if (!localStorage.getItem(APP_LOCK_KEY)) {
    startPinSetup(true);
    return;
  }
  if (biometricEnabled()) {
    const pin = await nexaPromptPin('Remove fingerprint', 'Enter your PIN to remove fingerprint unlock.');
    if (pin == null) return;
    if (hashAppLockPin(pin) !== localStorage.getItem(APP_LOCK_KEY)) {
      if (errEl) errEl.textContent = 'Wrong PIN — fingerprint is still on';
      return;
    }
    localStorage.removeItem(APP_LOCK_BIO_KEY);
    localStorage.removeItem(APP_LOCK_CRED_KEY);
    showNotifToast('Fingerprint unlock removed — PIN only', 'info');
    updateAppLockToggleUI();
    openAppLockBioSetupModal();
    return;
  }
  try {
    const ok = await registerBiometric();
    if (!ok) {
      if (errEl) errEl.textContent = 'Could not register a fingerprint — try again';
      return;
    }
  } catch (_) {
    localStorage.removeItem(APP_LOCK_BIO_KEY);
    localStorage.removeItem(APP_LOCK_CRED_KEY);
    if (errEl) errEl.textContent = 'Fingerprint setup was cancelled';
    return;
  }
  showNotifToast('Fingerprint unlock added', 'success');
  updateAppLockToggleUI();
  openAppLockBioSetupModal();
}

/* Small PIN prompt for flows that need to prove ownership (e.g. removing the
   fingerprint). Resolves the typed PIN, or null when cancelled. */
function nexaPromptPin(title, intro) {
  return new Promise((resolve) => {
    const modal = document.getElementById('appLockSetupModal');
    const body = document.getElementById('appLockSetupBody');
    const titleEl = document.getElementById('appLockSetupTitle');
    if (!modal || !body) { resolve(null); return; }
    if (titleEl) titleEl.textContent = title;
    let settled = false;
    const finish = (val) => { if (settled) return; settled = true; resolve(val); };
    body.innerHTML = `
      <div class="als-intro">${escapeHtml(intro)}</div>
      <div class="als-field">
        <label class="als-label">PIN</label>
        <input class="als-input" id="alsPromptPin" type="password" inputmode="numeric"
               maxlength="4" placeholder="••••" autocomplete="off">
      </div>
      <div class="als-actions">
        <button class="als-btn ghost" id="alsPromptCancel">Cancel</button>
        <button class="als-btn primary" id="alsPromptOk">Confirm</button>
      </div>
    `;
    modal.classList.add('active');
    if (window.lucide) lucide.createIcons();
    const input = document.getElementById('alsPromptPin');
    const submit = () => finish((input && input.value) || '');
    document.getElementById('alsPromptOk').addEventListener('click', submit);
    document.getElementById('alsPromptCancel').addEventListener('click', () => finish(null));
    if (input) {
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
      setTimeout(() => input.focus(), 120);
    }
  });
}

function openAppLockDisableModal() {
  const setTitle = (t) => {
    const el = document.getElementById('appLockSetupTitle');
    if (el) el.textContent = t;
  };
  const modal = document.getElementById('appLockSetupModal');
  const body = document.getElementById('appLockSetupBody');
  if (!modal || !body) return;
  setTitle('Turn off App Lock');
  const bioOn = biometricEnabled();
  body.innerHTML = `
    <div class="als-intro">Confirm it's you before App Lock is removed from this device.</div>
    ${bioOn ? `
    <button class="als-method" onclick="disableAppLockWithBiometric()">
      <span class="als-method-icon bio"><i data-lucide="fingerprint" style="width: 20px; height: 20px;"></i></span>
      <span class="als-method-text">
        <span class="als-method-title">Use fingerprint / Face</span>
        <span class="als-method-sub">Verify with your device biometrics</span>
      </span>
      <span class="als-method-go"><i data-lucide="chevron-right" style="width: 18px; height: 18px;"></i></span>
    </button>` : ''}
    <div class="als-field">
      <label class="als-label">${bioOn ? 'Or enter your PIN' : 'Enter your PIN'}</label>
      <input class="als-input" id="alsPinOff" type="password" inputmode="numeric" maxlength="4" placeholder="••••" autocomplete="off">
    </div>
    <div class="als-error" id="alsError"></div>
    <div class="als-actions">
      <button class="als-btn ghost" onclick="closeAppLockSetup()">Cancel</button>
      <button class="als-btn danger" onclick="disableAppLockWithPin()">Turn Off</button>
    </div>
  `;
  modal.classList.add('active');
  if (window.lucide) lucide.createIcons();
}

function disableAppLockWithPin() {
  const pin = (document.getElementById('alsPinOff') || {}).value || '';
  const errEl = document.getElementById('alsError');
  if (hashAppLockPin(pin) !== localStorage.getItem(APP_LOCK_KEY)) {
    if (errEl) errEl.textContent = 'Wrong PIN — try again';
    return;
  }
  removeAppLock();
}

async function disableAppLockWithBiometric() {
  const errEl = document.getElementById('alsError');
  const ok = await verifyBiometric();
  if (!ok) {
    if (errEl) errEl.textContent = "Biometric check failed — enter your PIN instead";
    return;
  }
  removeAppLock();
}

function removeAppLock() {
  localStorage.removeItem(APP_LOCK_KEY);
  localStorage.removeItem(APP_LOCK_BIO_KEY);
  localStorage.removeItem(APP_LOCK_CRED_KEY);
  sessionStorage.removeItem(APP_LOCK_SESSION_KEY);
  updateAppLockToggleUI();
  closeAppLockSetup();
  showNotifToast('App Lock turned off', 'info');
}

function updateAppLockToggleUI() {
  const t = document.getElementById('appLockToggle');
  if (t) t.classList.toggle('active', !!localStorage.getItem(APP_LOCK_KEY));
  const enabled = !!localStorage.getItem(APP_LOCK_KEY);
  const sub = document.getElementById('appLockSubText');
  if (sub) {
    sub.textContent = !enabled
      ? 'Require a PIN or biometrics when Nexa opens'
      : biometricEnabled() ? 'On · PIN + biometrics' : 'On · PIN only';
  }
  // The fingerprint row is shown to ANY device that has a usable platform
  // authenticator, not just to users who already turned App Lock on — the
  // entry point must be discoverable. On such a device the row reads as the
  // natural first step: turning biometrics on sets up App Lock around them.
  // (It stays hidden where the capability is missing, since there would be
  // nothing to enrol.) Capability is async, so it lands in a second pass.
  const bioRow = document.getElementById('appLockBioRow');
  const bioSub = document.getElementById('appLockBioSub');
  if (bioSub) {
    bioSub.textContent = biometricEnabled()
      ? 'On — fingerprint or Face unlocks Nexa and locked chats'
      : (enabled ? 'Use your fingerprint or Face instead of the PIN'
                 : 'Set up fingerprint or Face unlock for this device');
  }
  if (bioRow) {
    biometricSupported().then(can => {
      // Re-read the toggle: the user may have turned App Lock on while the
      // capability check was in flight.
      bioRow.style.display = can ? '' : 'none';
    }).catch(() => { bioRow.style.display = 'none'; });
  }
}

// Gate shown once per browser session when App Lock is on.
async function maybeShowAppLock() {
  if (!localStorage.getItem(APP_LOCK_KEY)) return;
  if (sessionStorage.getItem(APP_LOCK_SESSION_KEY) === '1') return;
  const gate = document.getElementById('appLockGate');
  if (!gate) return;
  gate.classList.add('active');
  const input = document.getElementById('appLockPinInput');
  const err = document.getElementById('appLockError');
  const sub = document.getElementById('appLockSub');
  if (err) err.textContent = '';
  if (input) { input.value = ''; setTimeout(() => input.focus(), 120); }

  const bioBtn = document.getElementById('appLockBioBtn');
  const canBio = biometricEnabled() && await biometricSupported();
  if (bioBtn) bioBtn.style.display = canBio ? 'flex' : 'none';
  if (sub) sub.textContent = canBio ? 'Unlock with your biometrics or PIN' : 'Enter your 4-digit PIN to continue';
  if (window.lucide) lucide.createIcons();
}

async function submitAppLockBiometric() {
  const err = document.getElementById('appLockError');
  const ok = await verifyBiometric();
  if (ok) {
    sessionStorage.setItem(APP_LOCK_SESSION_KEY, '1');
    document.getElementById('appLockGate').classList.remove('active');
  } else if (err) {
    err.textContent = 'Biometric check failed — use your PIN';
  }
}

function submitAppLockPin() {
  const input = document.getElementById('appLockPinInput');
  const err = document.getElementById('appLockError');
  const pin = (input && input.value) || '';
  if (hashAppLockPin(pin) === localStorage.getItem(APP_LOCK_KEY)) {
    sessionStorage.setItem(APP_LOCK_SESSION_KEY, '1');
    document.getElementById('appLockGate').classList.remove('active');
    if (input) input.value = '';
  } else {
    if (err) err.textContent = 'Wrong PIN — try again';
    if (input) { input.value = ''; input.focus(); }
  }
}

window.maybeShowAppLock = maybeShowAppLock;

/* ── Enter-to-send preference ──────────────────────────────────────────── */

function toggleAutoSaveMedia() { /* reserved for future media caching */ }

function updateAutoSaveToggleUI() {}

/* ── Hide notification previews ─────────────────────────────────────────
   When on, message pushes arrive as a generic "New message" so the text
   never shows on a lock screen. Calls and reactions are never redacted. */

const HIDE_PREVIEW_KEY = 'nexa_hide_notif_preview';

function hideNotifPreviewOn() {
  return localStorage.getItem(HIDE_PREVIEW_KEY) === '1';
}

function toggleHideNotifPreview() {
  const on = !hideNotifPreviewOn();
  localStorage.setItem(HIDE_PREVIEW_KEY, on ? '1' : '0');
  updateHideNotifPreviewToggleUI();
  showNotifToast(on ? 'Notification previews hidden' : 'Notification previews shown', 'info');
}

function updateHideNotifPreviewToggleUI() {
  const t = document.getElementById('hidePreviewToggle');
  if (t) t.classList.toggle('active', hideNotifPreviewOn());
}

window.toggleHideNotifPreview = toggleHideNotifPreview;

function toggleEnterToSend() {
  enterToSendPref = !enterToSendPref;
  savePrefs();
  updateEnterToSendToggleUI();
  showNotifToast(enterToSendPref ? 'Enter now sends messages' : 'Enter now adds a new line', 'info');
}

function updateEnterToSendToggleUI() {
  const t = document.getElementById('enterToSendToggle');
  if (t) t.classList.toggle('active', !!enterToSendPref);
}

/* ── Storage usage meter ───────────────────────────────────────────────── */

function renderStorageUsage() {
  const valEl = document.getElementById('storageUsageValue');
  const fillEl = document.getElementById('storageUsageFill');
  const hintEl = document.getElementById('storageUsageHint');
  let bytes = 0;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      const v = localStorage.getItem(k) || '';
      bytes += (k.length + v.length) * 2; // UTF-16 code units
    }
  } catch (e) {}
  const kb = bytes / 1024;
  const text = kb < 1024 ? kb.toFixed(1) + ' KB' : (kb / 1024).toFixed(2) + ' MB';
  if (valEl) valEl.textContent = text;
  // The browser quota is ~5MB per origin; show it as a proportion of that.
  const pct = Math.min(100, (bytes / (5 * 1024 * 1024)) * 100);
  if (fillEl) fillEl.style.width = pct.toFixed(1) + '%';
  if (hintEl) hintEl.textContent = pct < 20 ? 'Plenty of space left' : (pct < 60 ? 'Storage is filling up' : 'Consider clearing the cache');
}

/* ── About ────────────────────────────────────────────────────────────── */

const NEXA_APP_VERSION = '1.0.0';

// Bump NEXA_LATEST_APP_VERSION whenever a new APK / web release is published.
// While an update is pending the app keeps a green dot on the Settings menu and
// shows the update prompt on every app open. The reminder ONLY disappears once
// the user taps "Update now" (recorded in localStorage); tapping "Later" just
// closes it for that session and it comes back next time.
// INVARIANT: this MUST equal the versionName of the APK published at
// releases/download/latest/Nexa-Messenger.apk. The in-app updater ignores the
// localStorage marker for native devices, so a device whose installed version is
// BEHIND this value is re-prompted every open. Bump this in the SAME release that
// publishes the new APK — the download URL is a fixed "latest" tag, so raising
// this before the new build is uploaded would prompt forever without ever
// clearing. (1.8.0 = the two-stage splash — the mark alone, then the text.)
const NEXA_LATEST_APP_VERSION = '1.12.5';

function _verNum(v) { return String(v || '0').split('.').map(n => parseInt(n, 10) || 0); }
function _cmpVersion(a, b) {
  const x = _verNum(a), y = _verNum(b);
  for (let i = 0; i < 3; i++) {
    if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0) ? -1 : 1;
  }
  return 0;
}
function _updateUserKey(kind) { return 'nexa_' + kind + '_' + (currentUser ? currentUser.uid : 'anon'); }

// The version of the ACTUALLY INSTALLED native app, or null on the plain web.
// On the APK the shell answers via window.NexaAndroid.getAppVersion(); we also
// fall back to the "NexaMobileNative/<version>" User-Agent marker the shell
// sets. This is what lets us prompt only devices that are genuinely behind —
// a device already on the latest build must NOT be prompted again.
function getDeviceAppVersion() {
  try {
    if (window.NexaAndroid && typeof window.NexaAndroid.getAppVersion === 'function') {
      const v = window.NexaAndroid.getAppVersion();
      if (v && typeof v === 'string' && /^\d+(?:\.\d+)*$/.test(v.trim())) return v.trim();
    }
  } catch (e) {}
  try {
    const m = /NexaMobileNative\/(\d+(?:\.\d+)*)/.exec(navigator.userAgent || '');
    if (m) return m[1];
  } catch (e) {}
  return null;
}

// Pending until the user's DEVICE is on the latest version. On the native app the
// installed version is authoritative: if it already runs >= the latest build
// there is nothing to prompt for, regardless of any localStorage marker. On the
// web (no installed app version) we fall back to the marker vs the running build.
function isAppUpdatePending() {
  try {
    const device = getDeviceAppVersion();
    if (device) return _cmpVersion(device, NEXA_LATEST_APP_VERSION) < 0;
    const resolved = localStorage.getItem(_updateUserKey('update_resolved')) || NEXA_APP_VERSION;
    return _cmpVersion(resolved, NEXA_LATEST_APP_VERSION) < 0;
  } catch (e) { return false; }
}
function _pwaInstallAvailable() {
  return isAndroidDevice() && !isNexaNativeApp() && !isStandaloneApp() && !!window.deferredPrompt;
}
function updateAppUpdateDot() {
  const show = isAppUpdatePending();
  ['settingsTabDotDesktop', 'settingsTabDotMobile'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = show ? 'block' : 'none';
  });
  // Make the Settings install/update entry points impossible to miss whenever
  // there is something to do: a newer APK (native) or an installable app (web).
  const highlight = show || _pwaInstallAvailable();
  ['installAppDot', 'installAppBtnDot'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = highlight ? 'block' : 'none';
  });
  const row = document.getElementById('installAppRow');
  if (row) row.classList.toggle('settings-row-highlight', highlight);
  const sub = document.getElementById('installAppSub');
  if (sub) {
    // Platform-aware: "Get the Android app" is wrong on iPhone. A pending APK
    // update only ever applies to Android/native, so it wins where relevant.
    sub.textContent = show ? 'Update available — tap to update'
      : (isAndroidDevice() ? 'Get the Android app' : 'Add to your Home Screen');
  }
  const btn = document.getElementById('installAppBtn');
  if (btn) btn.classList.toggle('settings-action-btn-highlight', highlight);
}
function updateAppNow() {
  // The ONLY action that clears the reminder — records the version as actioned.
  try { localStorage.setItem(_updateUserKey('update_resolved'), NEXA_LATEST_APP_VERSION); } catch (e) {}
  // Inside the APK, update IN PLACE: the native shell downloads the new build
  // and hands it to the system installer, so it installs straight over the old
  // one. No uninstall, no "app not installed" dance. On the web we can only
  // send the user to the download page.
  if (isNexaNativeApp() && window.NexaAndroid && typeof window.NexaAndroid.installUpdate === 'function') {
    try { window.NexaAndroid.installUpdate(); } catch (e) {}
  } else {
    nexaOpenLink(NEXA_APP_INSTALL_URL);
  }
  closeAppUpdateModal();
  updateAppUpdateDot();
}
function dismissAppUpdate() {
  // "Later"/close only hides it now; the reminder returns on the next open
  // until the user actually updates.
  closeAppUpdateModal();
}
function closeAppUpdateModal() {
  const modal = document.getElementById('appUpdateModal');
  if (modal) { modal.classList.remove('active'); modal.setAttribute('aria-hidden', 'true'); }
}
function checkAppUpdate() {
  // Keep the Settings install/update highlight in sync everywhere.
  updateAppUpdateDot();
  // The update PROMPT is for the Android APK only. On the plain web / desktop
  // there is nothing to install — never nudge those users with a modal.
  if (!isNexaNativeApp()) return;
  if (!isAppUpdatePending()) return;
  setTimeout(() => {
    const ver = document.getElementById('appUpdateVersion');
    if (ver) ver.textContent = 'v' + NEXA_LATEST_APP_VERSION;
    const modal = document.getElementById('appUpdateModal');
    if (modal) { modal.classList.add('active'); modal.setAttribute('aria-hidden', 'false'); }
  }, 900);
}
window.updateAppNow = updateAppNow;
window.dismissAppUpdate = dismissAppUpdate;

// The native Android app (APK) lives on its own install page. "Install" in
// Settings opens THAT — it is not a browser PWA install.
const NEXA_APP_INSTALL_URL = 'https://nexa-install.onrender.com';
const NEXA_LEGAL_PAGES = {
  privacy: 'privacy.html',
  terms: 'terms.html',
  cookies: 'cookies.html'
};

/* Links that must ACTUALLY open.
   Inside the APK the WebView is not configured for multiple windows
   (setSupportMultipleWindows is off), so window.open() is a silent no-op:
   the click appears to do nothing at all. Navigating in place is the only
   thing that works there, and it keeps the user inside the shell where the
   DownloadListener can pick up an .apk. On the web a real new tab is still
   the right behaviour, so this stays a two-path helper. */
function nexaOpenLink(url) {
  if (!url) return;
  if (isNexaNativeApp()) { window.location.href = url; return; }
  window.open(url, '_blank', 'noopener');
}

function openInstallAppPage() {
  // On the native app with a pending update, update IN PLACE (download + system
  // installer) instead of sending the user to the download page — no uninstall.
  if (isNexaNativeApp() && isAppUpdatePending() &&
      window.NexaAndroid && typeof window.NexaAndroid.installUpdate === 'function') {
    try { window.NexaAndroid.installUpdate(); return; } catch (e) {}
  }
  // iOS has no APK: the install path there is Safari's Add to Home Screen, so
  // show the steps instead of dead-ending the user on an Android download.
  if (isIOSDevice() && !isIOSInstalled()) {
    if (window.NexaIosInstall && typeof window.NexaIosInstall.show === 'function') {
      window.NexaIosInstall.show();
      return;
    }
  }
  nexaOpenLink(NEXA_APP_INSTALL_URL);
}

function openLegalPage(which) {
  const path = NEXA_LEGAL_PAGES[which];
  if (path) nexaOpenLink(path);
}

function renderAboutInfo() {
  const el = document.getElementById('aboutVersion');
  if (el) el.textContent = 'Version ' + (getDeviceAppVersion() || NEXA_APP_VERSION);
}

function renderProfileTab() {
  if (!currentUser) return;
  const myPic = document.getElementById("myPic")?.src || "https://i.imgur.com/HeIi0wU.png";
  const myName = document.getElementById("myName")?.textContent || currentUser.displayName || (currentUser.email ? currentUser.email.split('@')[0] : "User");

  const pPic = document.getElementById("profileTabPic");
  if (pPic) pPic.src = myPic;

  const resolvedName = myName === "Loading…"
    ? (currentUser.displayName || currentUser.email?.split('@')[0] || "User")
    : myName;
  const pNameDisplay = document.getElementById("profileTabNameDisplay");
  if (pNameDisplay) pNameDisplay.textContent = resolvedName;
  const pRowName = document.getElementById("profileRowName");
  if (pRowName) pRowName.textContent = resolvedName;

  const pUsername = document.getElementById("profileTabUsername");
  if (pUsername) {
    const meDoc = allUsersData.find(u => u.uid === currentUser.uid);
    const myUsername = (meDoc && (meDoc.username || meDoc.usernameField)) || _myUsername || (currentUser.email ? currentUser.email.split('@')[0] : '');
    pUsername.textContent = myUsername ? '@' + myUsername : '@—';
    const pRowUsername = document.getElementById("profileRowUsername");
    if (pRowUsername) pRowUsername.textContent = pUsername.textContent;
  }

  const pEmail = document.getElementById("profileTabEmail");
  if (pEmail) pEmail.textContent = currentUser.email || "No email";

  renderProfileStats();
  refreshMyUsernameInfo();
}


/* ── Personal Info: stats, copy, share ────────────────────────────────────

   All three are read from data the app already holds. Deliberately no new
   Firestore reads: the profile page used to be free to open, and a page that
   fans out queries every time Settings is tapped is how the Spark quota gets
   burned. `myConnections` and `userStatuses` are live listeners; `createdAt`
   comes from the users snapshot. */
/* number | Firestore Timestamp | {seconds} -> ms. Mirrors groupCreatedAtMs;
   kept local because that one is named for groups and lives 10k lines away. */
function nexaMs(v) {
  if (!v) return 0;
  if (typeof v === 'number') return v;
  if (typeof v.toMillis === 'function') return v.toMillis();
  if (typeof v.seconds === 'number') return v.seconds * 1000;
  return 0;
}

function renderProfileStats() {
  if (!currentUser) return;

  const conns = document.getElementById("profileStatConnections");
  if (conns) {
    let n = 0;
    try {
      const map = window.nexaMyConnections || myConnections || {};
      n = Object.keys(map).filter(k => map[k] && map[k].status === "accepted").length;
    } catch (_) { n = 0; }
    conns.textContent = String(n);
  }

  const stories = document.getElementById("profileStatStories");
  if (stories) {
    let n = 0;
    try {
      const mine = (userStatuses && userStatuses[currentUser.uid]) || [];
      const cutoff = Date.now() - 24 * 60 * 60 * 1000;
      n = mine.filter(s => (s.createdAt || 0) >= cutoff).length;
    } catch (_) { n = 0; }
    stories.textContent = String(n);
  }

  const joined = document.getElementById("profileStatJoined");
  if (joined) {
    let label = "—";
    try {
      const meDoc = allUsersData.find(u => u.uid === currentUser.uid);
      const ms = meDoc ? nexaMs(meDoc.createdAt) : 0;
      if (ms) {
        label = new Date(ms).toLocaleDateString(undefined, { month: "short", year: "numeric" });
      }
    } catch (_) { label = "—"; }
    joined.textContent = label;
  }
}

/* Copy the handle. execCommand is the fallback because clipboard.writeText is
   unavailable on http origins and inside some WebView configs. */
function copyMyHandle() {
  const el = document.getElementById("profileTabUsername");
  const raw = (el ? el.textContent : "").trim();
  const handle = raw.replace(/^@+/, "");
  if (!handle || handle === "\u2014") {
    showNotifToast("No username to copy yet", "error");
    return;
  }
  const done = () => showNotifToast("\u2713 @" + handle + " copied", "success");
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText("@" + handle).then(done).catch(() => fallbackCopy("@" + handle, done));
      return;
    }
  } catch (_) {}
  fallbackCopy("@" + handle, done);
}

function fallbackCopy(text, done) {
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
    done();
  } catch (_) {
    showNotifToast("Could not copy — long-press your username instead", "error");
  }
}

/* Share the handle. Native share sheet where available, copy otherwise — a
   silent no-op would be worse than a copy the user can see succeeded. */
function shareMyProfile() {
  const el = document.getElementById("profileTabUsername");
  const handle = (el ? el.textContent : "").trim().replace(/^@+/, "");
  if (!handle || handle === "\u2014") {
    showNotifToast("No username to share yet", "error");
    return;
  }
  const text = "Find me on Nexa: @" + handle;
  try {
    if (navigator.share) {
      navigator.share({ title: "Nexa", text: text }).catch(() => {});
      return;
    }
  } catch (_) {}
  fallbackCopy(text, () => showNotifToast("\u2713 Invite copied", "success"));
}

const NEXA_USERNAME_RE = /^[a-z0-9_]{3,20}$/;
const NEXA_DISPLAY_NAME_MAX = 32;

/* ── Identity fields: display name + @username, both on a 30-day cooldown ──

   Both rows in Personal Info share one flow. The cooldown maths lives in
   nexa-identity-cooldown.js (pure + unit-tested); this file only owns the UI and
   the write.

   The stamp fields are `displayNameChangedAt` and `usernameChangedAt`, both ms
   epoch on the users doc. `usernameChangeUsed` is legacy: it was a permanent
   one-shot lock. It is still READ (a user who already used their one change has
   no stamp, so treating it as "changed now" would either lock them forever or
   unlock them instantly — see nexaIdentityStampFromDoc) but never written. */

const NEXA_IDENTITY_FIELDS = {
  name: {
    label: "Display name",
    stampKey: "displayNameChangedAt",
    legacyKey: null,
    valueKey: "displayName",
  },
  username: {
    label: "Username",
    stampKey: "usernameChangedAt",
    legacyKey: "usernameChangeUsed",
    valueKey: "username",
  },
};

/* Resolve the effective "last changed" stamp for a field.

   `usernameChangeUsed: true` came from the old permanent lock, which recorded
   no timestamp. Such a user HAS changed once but we don't know when, so we
   anchor them to the epoch of that flag's own creation is impossible — instead
   treat it as "changed just now" only if we have nothing better, which would
   lock them for another 30 days. That is the wrong call for someone who used
   their one change two years ago.

   So: a legacy flag with no timestamp is treated as ALREADY EXPIRED. That
   grants existing users the new periodic behaviour immediately (they could not
   change at all under the old rule, so nothing is lost) and keeps the flag from
   locking anyone out. New changes always write a real stamp. */
function nexaIdentityStampFromDoc(docData, field) {
  const cfg = NEXA_IDENTITY_FIELDS[field];
  if (!cfg || !docData) return 0;
  const stamped = nexaIdentityStamp(docData[cfg.stampKey]);
  if (stamped) return stamped;
  if (cfg.legacyKey && docData[cfg.legacyKey]) return 0; // legacy = expired
  return 0;
}

/* Paint the lock state for one identity row. */
function paintIdentityRow(field, docData) {
  const cfg = NEXA_IDENTITY_FIELDS[field];
  if (!cfg) return;
  const btnId = field === "username" ? "changeUsernameBtn" : "changeNameBtn";
  const subId = field === "username" ? "profileCopySub" : "profileNameSub";
  const until = nexaIdentityLockUntil(nexaIdentityStampFromDoc(docData, field));

  const btn = document.getElementById(btnId);
  if (btn) btn.style.display = until ? "none" : "inline-flex";

  const sub = document.getElementById(subId);
  if (sub) {
    sub.textContent = until
      ? "Locked \u2014 change again in " + nexaFormatCooldown(until - Date.now())
      : "You can change this every 30 days";
  }
}

/* One read, both rows. Called from renderProfileTab. */
async function refreshMyIdentityInfo() {
  if (!currentUser || !window.db) return;
  try {
    const snap = await db.collection("users").doc(currentUser.uid).get();
    if (!snap.exists) return;
    const d = snap.data();

    const myUsername = String(d.username || "").trim();
    _myUsername = myUsername
      ? myUsername.toLowerCase().replace(/[^a-z0-9_]/g, "")
      : _myUsername;

    const pUsername = document.getElementById("profileTabUsername");
    if (pUsername) {
      pUsername.textContent = myUsername
        ? "@" + myUsername
        : (currentUser.email ? "@" + currentUser.email.split("@")[0] : "@\u2014");
      const pRowUsername = document.getElementById("profileRowUsername");
      if (pRowUsername) pRowUsername.textContent = pUsername.textContent;
    }

    const myName = String(d.displayName || "").trim();
    if (myName) {
      const pRowName = document.getElementById("profileRowName");
      if (pRowName) pRowName.textContent = myName;
    }

    paintIdentityRow("username", d);
    paintIdentityRow("name", d);

    const refInput = document.getElementById("referralLinkInput");
    if (refInput && typeof initReferralCard === "function") initReferralCard();
  } catch (e) {
    console.warn("refreshMyIdentityInfo failed:", e);
  }
}

/* Kept as the old name so existing call sites keep working. */
function refreshMyUsernameInfo() {
  return refreshMyIdentityInfo();
}

/* ── The edit sheet, shared by both fields ────────────────────────────────

   `identityEditField` tells the one modal which field it is editing. */
let identityEditField = "username";

function openIdentityEditor(field) {
  if (!currentUser) return;
  const cfg = NEXA_IDENTITY_FIELDS[field];
  if (!cfg) return;
  identityEditField = field;

  const modal = document.getElementById("changeUsernameModal");
  if (!modal) return;

  const input = document.getElementById("changeUsernameInput");
  const err = document.getElementById("changeUsernameError");
  const saveBtn = document.getElementById("changeUsernameSaveBtn");
  const title = document.getElementById("cuuTitle");
  const sub = document.getElementById("cuuSubtitle");
  const at = document.getElementById("cuuAt");
  const hint = document.getElementById("cuuHint");
  const icon = document.getElementById("cuuIcon");

  if (err) err.textContent = "";
  if (saveBtn) {
    saveBtn.disabled = false;
    saveBtn.textContent = field === "name" ? "Save Name" : "Save Username";
  }
  if (title) title.textContent = field === "name" ? "Change Display Name" : "Change Username";
  if (sub) {
    sub.innerHTML = field === "name"
      ? "Your display name is what people see in chats and search. You can change it again in 30 days."
      : "Your @username is how people find you. You can change it again in 30 days.";
  }
  if (at) at.style.display = field === "name" ? "none" : "";
  if (icon) icon.setAttribute("data-lucide", field === "name" ? "user" : "at-sign");
  if (hint) {
    hint.textContent = field === "name"
      ? "2\u201332 characters"
      : "3\u201320 letters, numbers or underscores";
  }
  if (input) {
    input.maxLength = field === "name" ? NEXA_DISPLAY_NAME_MAX : 20;
    input.placeholder = field === "name" ? "Your name" : "new_username";
    input.autocapitalize = field === "name" ? "words" : "none";
  }

  db.collection("users").doc(currentUser.uid).get().then((snap) => {
    const d = snap.exists ? snap.data() : {};
    const until = nexaIdentityLockUntil(nexaIdentityStampFromDoc(d, field));
    if (until) {
      // Re-checked here because the row's button may be stale (another device
      // changed it, or the profile page was painted before the last change).
      showNotifToast(
        cfg.label + " is locked for another " + nexaFormatCooldown(until - Date.now()),
        "info"
      );
      refreshMyIdentityInfo();
      return;
    }
    if (input) {
      input.value = field === "name"
        ? String(d.displayName || "").trim()
        : String(d.username || "").trim();
      input.disabled = false;
    }
    modal.classList.add("active");
    if (typeof lucide !== "undefined" && lucide.createIcons) lucide.createIcons();
    setTimeout(() => { if (input) input.focus(); }, 60);
  }).catch((e) => {
    console.warn("identity editor read failed:", e);
    if (input) input.value = "";
    modal.classList.add("active");
    if (typeof lucide !== "undefined" && lucide.createIcons) lucide.createIcons();
    setTimeout(() => { if (input) input.focus(); }, 60);
  });
}

function openChangeUsernameModal() { openIdentityEditor("username"); }
function openChangeNameModal() { openIdentityEditor("name"); }

function closeChangeUsernameModal() {
  const modal = document.getElementById("changeUsernameModal");
  if (modal) modal.classList.remove("active");
}

function handleChangeUsernameOverlayClick(e) {
  if (e.target === document.getElementById("changeUsernameModal")) closeChangeUsernameModal();
}

async function saveIdentityChange() {
  if (!currentUser) return;
  const field = identityEditField === "name" ? "name" : "username";
  const cfg = NEXA_IDENTITY_FIELDS[field];

  const input = document.getElementById("changeUsernameInput");
  const err = document.getElementById("changeUsernameError");
  const saveBtn = document.getElementById("changeUsernameSaveBtn");
  const raw = (input ? input.value : "").trim();

  if (err) err.textContent = "";

  if (field === "username") {
    const newUsername = raw.toLowerCase();
    if (!newUsername) { if (err) err.textContent = "Username cannot be empty."; return; }
    if (!NEXA_USERNAME_RE.test(newUsername)) {
      if (err) err.textContent = "Use 3\u201320 letters, numbers or underscores (no spaces).";
      return;
    }
  } else {
    if (raw.length < 2) { if (err) err.textContent = "Enter at least 2 characters."; return; }
    if (raw.length > NEXA_DISPLAY_NAME_MAX) {
      if (err) err.textContent = "Keep it under " + NEXA_DISPLAY_NAME_MAX + " characters.";
      return;
    }
  }

  if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = "Saving\u2026"; }

  const fail = (msg) => {
    if (err) err.textContent = msg;
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.textContent = field === "name" ? "Save Name" : "Save Username";
    }
  };

  try {
    const me = await db.collection("users").doc(currentUser.uid).get();
    const d = me.exists ? me.data() : {};

    // Re-check the lock at write time: the sheet could have been open for a
    // while, or this account changed the same field from another device.
    const until = nexaIdentityLockUntil(nexaIdentityStampFromDoc(d, field));
    if (until) {
      fail(cfg.label + " is locked for another " + nexaFormatCooldown(until - Date.now()) + ".");
      refreshMyIdentityInfo();
      return;
    }

    const now = Date.now();
    const update = {};

    if (field === "username") {
      const newUsername = raw.toLowerCase();
      if (newUsername === String(d.username || "").toLowerCase()) {
        closeChangeUsernameModal();
        return;
      }
      const q = await db.collection("users").where("username", "==", newUsername).limit(2).get();
      if (q.docs.some((doc_) => doc_.id !== currentUser.uid)) {
        fail("That username is already taken. Try another.");
        return;
      }
      update.username = newUsername;
      update.usernameChangedAt = now;
      _myUsername = newUsername;
    } else {
      if (raw === String(d.displayName || "").trim()) {
        closeChangeUsernameModal();
        return;
      }
      update.displayName = raw;
      update.displayNameChangedAt = now;
    }

    await db.collection("users").doc(currentUser.uid).update(update);

    if (field === "name") {
      // Keep the Auth profile and the local chrome in step with the doc.
      try { await currentUser.updateProfile({ displayName: raw }); } catch (_) {}
      const myNameEl = document.getElementById("myName");
      if (myNameEl) myNameEl.textContent = raw;
    }

    closeChangeUsernameModal();
    renderProfileTab();
    const refInput = document.getElementById("referralLinkInput");
    if (refInput && typeof initReferralCard === "function") initReferralCard();
    showNotifToast(
      field === "name"
        ? "\u2713 Display name changed to " + raw
        : "\u2713 Username changed to @" + update.username,
      "success"
    );
  } catch (e) {
    console.error("Identity change failed:", e);
    fail("Couldn't save: " + (e.message || "please try again"));
  }
}

/* Kept so any older inline handler still resolves. */
function saveUsernameChange() { return saveIdentityChange(); }

/* The self-note composer was removed from Personal Info: a 24h note pinned to
   your own profile added a text box and a Firestore listener for something
   almost nobody used, and it competed with the identity card. Reading OTHER
   users' notes is untouched (fetchUserNote below) so a note posted before this
   change still renders on their profile. */
// Fetch another user's active note for the profile modal (one-time read).
// Logs permission errors distinctly so an undeployed firestore.rules (the
// usual cause of "the note doesn't show on their profile") is visible in the
// console instead of silently looking like "no note set".
async function fetchUserNote(uid) {
  if (!uid) return null;
  try {
    const doc = await window.db.collection("profile_notes").doc(uid).get();
    const data = doc.data();
    if (!data || !data.text) return null;
    if (data.createdAt && (Date.now() - data.createdAt > 24 * 60 * 60 * 1000)) return null;
    return data.text;
  } catch (e) {
    console.warn("[profile_notes] read failed for", uid, "— if this is a permission-denied error, deploy firestore.rules (`firebase deploy --only firestore:rules`) so cross-user reads are allowed.", e && e.code ? "(" + e.code + ")" : "", e);
    return null;
  }
}

function triggerProfilePhotoUpload() {
  const input = document.getElementById("profileUpload");
  if (input) input.click();
}

async function clearAppCache() {
  if (await nexaConfirm("This removes locally cached data and saved preferences on this device. You will stay signed in.", { title: "Clear local cache?", okLabel: "Clear", danger: true })) {
    localStorage.clear();
    showNotifToast("✓ Cache cleared", "success");
    setTimeout(() => window.location.reload(), 1000);
  }
}

/* =========================================================================
   CHAT SELECTION
   ========================================================================= */
let unsubMessagesA = null;
let unsubMessagesB = null;
let unsubChatPresence = null;
let unsubTyping = null;
let unsubGroupTyping = null;
let unsubDisappearing = null;
let disappearingSettings = {};
// getChatKey -> epoch ms when the timer was turned ON for that chat, so already-
// sent messages don't disappear (WhatsApp only applies the timer to NEW msgs).
let disappearingSettingsSince = {};

function getChatKey(u1, u2) {
  if (!u1 || !u2) return "";
  return [u1, u2].sort().join("_");
}

// WhatsApp's disappearing-message durations (24h / 7d / 90d). Legacy values
// ('5m', '1h', '12h' from the old "after reading" experiment) are still parsed
// so any saved setting keeps working, but the UI only offers the WhatsApp set.
function parseDisappearingMs(val) {
  if (val === '5m') return 5 * 60 * 1000;
  if (val === '1h') return 60 * 60 * 1000;
  if (val === '12h') return 12 * 60 * 60 * 1000;
  if (val === '24h') return 24 * 60 * 60 * 1000;
  if (val === '7d') return 7 * 24 * 60 * 60 * 1000;
  if (val === '90d') return 90 * 24 * 60 * 60 * 1000;
  return 0;
}

function formatDisappearingLabel(val) {
  if (val === '5m') return '5 Minutes';
  if (val === '1h') return '1 Hour';
  if (val === '12h') return '12 Hours';
  if (val === '24h') return '24 Hours';
  if (val === '7d') return '7 Days';
  if (val === '90d') return '90 Days';
  return 'Off';
}

// WhatsApp starts the countdown when the message is SENT (createdAt) — NOT when
// it is read. If the recipient is offline or never opens the chat, the message
// still vanishes after the chosen duration. Once now passes send+limit the
// message is gone on both devices. (Do not re-anchor this on readAt: that made
// a message linger until the peer read it, which is not how WhatsApp works.)
function msgDisappearAt(msg, msLimit) {
  if (!msLimit || !msg) return 0;
  let start = msg.createdAt || 0;
  if (start && typeof start.toMillis === 'function') start = start.toMillis();
  return start ? start + msLimit : 0;
}
function isMsgExpired(msg, msLimit, now) {
  const at = msgDisappearAt(msg, msLimit);
  return at > 0 && now >= at;
}

// A message is subject to the timer only if it was SENT at/after the timer was
// switched on (WhatsApp leaves existing history alone). `since` is the epoch ms
// the setting was last changed; 0 means "unknown" and applies to every message.
function msgSentAt(msg) {
  let c = (msg && msg.createdAt) || 0;
  if (c && typeof c.toMillis === 'function') c = c.toMillis();
  return c;
}
function isMsgUnderTimer(msg, msLimit, since, now) {
  if (!msLimit || !msg) return false;
  const sentAt = msgSentAt(msg);
  if (since && sentAt && sentAt < since) return false;
  return isMsgExpired(msg, msLimit, now);
}

// Live sweep: a message can hit its timer while the chat just sits open with
// no new snapshot to trigger a render. This re-checks every 30s and re-renders
// only when something actually elapsed, so the bubble vanishes on its own
// (WhatsApp-style) instead of lingering until the next open.
let disappearSweepInterval = null;
function startDisappearSweep() {
  if (disappearSweepInterval) return;
  disappearSweepInterval = setInterval(() => {
    try {
      if (!selectedUser || currentChatMode !== 'direct') return;
      const key = getChatKey(currentUser.uid, selectedUser.uid);
      const msLimit = parseDisappearingMs(disappearingSettings[key] || 'off');
      if (msLimit <= 0) return;
      const now = Date.now();
      const since = disappearingSettingsSince[key] || 0;
      if (allMessages.some(m => isMsgUnderTimer(m, msLimit, since, now))) renderMessageList();
    } catch (e) {}
  }, 30000);
}

function listenDisappearingSettings() {
  if (unsubDisappearing) { unsubDisappearing(); unsubDisappearing = null; }
  if (!selectedUser || !currentUser) return;
  const key = getChatKey(currentUser.uid, selectedUser.uid);
  unsubDisappearing = db.collection("disappearingSettings").doc(key).onSnapshot(doc => {
    const data = doc.data();
    const duration = data?.duration || 'off';
    disappearingSettings[key] = duration;
    // Legacy docs predate updatedAt; treat the first sighting as "on from now"
    // so an already-on timer never retroactively deletes existing history.
    disappearingSettingsSince[key] = data?.updatedAt || disappearingSettingsSince[key] || Date.now();

    const select = document.getElementById("disappearingSelect");
    if (select) select.value = duration;

    updateDisappearingBadge(duration);
    renderMessageList();
  });
}

function updateDisappearingBadge(duration) {
  const banner = document.getElementById("disappearingNotice");
  const bannerText = document.getElementById("disappearingBannerText");

  const isActive = duration && duration !== 'off';

  if (banner) {
    banner.style.display = isActive ? 'flex' : 'none';
  }
  if (bannerText && isActive) {
    bannerText.textContent = `Disappearing messages · ${formatDisappearingLabel(duration)}`;
  }
}

async function changeDisappearingSetting(value) {
  if (!selectedUser || !currentUser) return;
  const key = getChatKey(currentUser.uid, selectedUser.uid);
  disappearingSettings[key] = value;
  updateDisappearingBadge(value);

  try {
    const now = Date.now();
    disappearingSettingsSince[key] = now;
    await db.collection("disappearingSettings").doc(key).set({
      duration: value,
      updatedAt: now,
      updatedBy: currentUser.uid
    }, { merge: true });

    showNotifToast("Disappearing messages set to " + formatDisappearingLabel(value), "success");
    renderMessageList();
  } catch (err) {
    showNotifToast("Error setting disappearing messages: " + err.message, "error");
  }
}

function selectChat(user, el, opts) {
  if (!user) return;
  // Locked chats ask for the PIN first. selectChat is synchronous everywhere
  // else, so we re-enter it after the unlock resolves rather than making every
  // caller await.
  const lockKey = contactChatKey(user.uid);
  if (isLockedChat(lockKey) && !unlockedThisSession[lockKey]) {
    ensureChatUnlocked(lockKey).then(ok => { if (ok) selectChat(user, el); });
    return;
  }
  closeAttachMenu();
  pendingMentionUids = new Set();
  if (currentChatMode !== 'direct') resetCommunityChatMode();
  currentChatMode = 'direct';
  selectedGroup = null;
  selectedChannel = null;

  // Header buttons for 1v1 direct chat
  const voiceBtn = document.getElementById('headerVoiceCallBtn');
  const videoBtn = document.getElementById('headerVideoCallBtn');
  const infoBtn = document.getElementById('headerInfoBtn');
  const showCallButtons = currentTab !== 'community'; // never show voice/video while on the Community tab
  if (voiceBtn) voiceBtn.style.display = showCallButtons ? 'flex' : 'none';
  if (videoBtn) videoBtn.style.display = showCallButtons ? 'flex' : 'none';
  if (infoBtn) infoBtn.style.display = 'flex';
  updatePollButtonVisibility();
  /* The conversation pane lives inside the Chats tab, so opening a chat from
     anywhere (Home, Connect, a notification) means the user IS on Chats. Sync
     the highlight here or the rail keeps pointing at the tab they came from
     while they read a conversation - the same "tab is not accurate" problem
     the boot fix addressed, just reached from a different entry point. */
  syncTabToOpenConversation('direct');
  // Persist the chat we're LEAVING so it reopens instantly next app-open,
  // then remember the newly selected chat as the last-open one.
  if (selectedUser && selectedUser.uid !== user.uid) saveChatMsgCache(selectedUser.uid);
  selectedUser = user;
  // Hide the desktop home screen NOW: the rest of this function is long and can
  // bail (locked chat, missing elements), and the overlay would otherwise sit
  // on top of the conversation the user just opened.
  syncDesktopIdle();
  setLastOpenChat(user.uid);
  nexaChannelReopenChecked = true; // opening a chat settles the auto-reopen for this session
  applyCurrentWallpaper();
  if (deletedChats[user.uid]) {
    delete deletedChats[user.uid];
    saveDeletedChats();
  }
  messageRepliedTo = null;
  clearReply();
  document.getElementById("chatName").textContent = user.displayName || "User";
  const handleText = (user.username && user.username !== (user.displayName || "").toLowerCase()) ? "@" + user.username : "";
  setChatHandle(handleText);
  document.getElementById("chatPic").src = user.photo || "https://i.imgur.com/HeIi0wU.png";
  document.querySelectorAll(".user-item").forEach(e => e.classList.remove("active"));
  if (el) el.classList.add("active");
  /* An auto-opened chat (app start restored the last conversation) is NOT an
     acknowledgement. Marking it read here is what made unread counts vanish
     without the user ever opening the conversation: the app chose it, not
     them. It stays unread until they interact - see acknowledgeOpenChat(). */
  const autoOpened = !!(opts && opts.autoOpened);
  if (autoOpened && !isSelfChat()) {
    autoOpenedChatUid = user.uid;
    autoOpenedChatAt = Date.now();
  } else {
    autoOpenedChatUid = null;
    if (!isSelfChat()) markRead(user.uid);
    delete unreadMessages[user.uid];
  }
  updateTotalUnreadBadge();
  scheduleRender(); // Move selected user to the top on the next frame (coalesced)
  loadMessages();
  updateBlockedChatBanner();
  updateInfoBlockAction();
  // Typing + presence don't apply to the self-chat — skip those listeners.
  if (isSelfChat()) {
    if (unsubTyping) { unsubTyping(); unsubTyping = null; }
    if (unsubGroupTyping) { unsubGroupTyping(); unsubGroupTyping = null; }
    if (unsubChatPresence) { unsubChatPresence(); unsubChatPresence = null; }
  } else {
    listenPresence();
    listenTyping();
  }
  // Reset the typing-write guard on chat switch so the new conversation's
  // first keystroke writes typing:true (not skipped as "already active").
  typingCurrentlyActive = false;
  if (typingTimeout) { clearTimeout(typingTimeout); typingTimeout = null; }
  listenDisappearingSettings();
  document.getElementById("typingBar").innerHTML = "";
  closeAttachMenu();
  cancelVoice();
  closeChatInfo();
  scrollDownNewCount = 0;
  updateScrollDownBtn();

  if (window.innerWidth <= 768) {
    const app = document.getElementById("app");
    if (app) app.classList.add("chat-open-mobile");
    document.body.classList.add("chat-open-mobile");
    const bNav = document.getElementById("mobileBottomNav");
    if (bNav) bNav.classList.add("hidden");
  }
  syncDesktopIdle();
}

/* Is the open conversation genuinely in front of the user?
 *
 * visibilityState alone is not enough: on desktop Nexa can be the visible tab
 * in a window the user is not using, and messages then marked themselves read
 * while nobody was watching. hasFocus() closes that gap, but it is unreliable
 * in some Android WebViews (it can report false while the user IS looking), so
 * it is only ever used to WITHHOLD marking - never as the sole path to mark.
 * Interaction inside the chat (acknowledgeOpenChat) is the guaranteed escape
 * hatch, so an unread count can always be cleared.
 *
 * An auto-opened chat (the last-chat reopen on app start) is also not "read":
 * the app chose that conversation, the user did not. */
let autoOpenedChatUid = null;
let autoOpenedChatAt = 0;

/* Is the conversation panel actually on screen right now?
 *
 * On a phone the panel slides off-screen (translateX(100%)) when the user goes
 * back to the list or opens Home/Stories, but closeMobileChat() only drops a
 * class - selectedUser stays set and the messages listener keeps running. The
 * tab is still visible, so without this check the conversation counted as
 * being watched while it sat behind another screen and incoming messages
 * marked themselves read. On desktop the panel is always visible beside the
 * tab panes, so this is a phone-only concern.
 *
 * Deliberately does NOT consult hasFocus(): it is used by the visibilitychange
 * sweep, where focus can legitimately lag a frame behind becoming visible. */
function isChatVisibleOnScreen() {
  try {
    if (window.innerWidth <= 768) {
      const app = document.getElementById("app");
      return !!((app && app.classList.contains("chat-open-mobile")) ||
        (document.body && document.body.classList.contains("chat-open-mobile")));
    }
  } catch (e) {}
  return true;
}

function isChatActivelyWatched() {
  if (document.visibilityState !== "visible") return false;
  try {
    if (typeof document.hasFocus === "function" && !document.hasFocus()) return false;
  } catch (e) {}
  return isChatVisibleOnScreen();
}

/* Messages that predate the auto-open are a BACKLOG the user never asked to
   see - those stay unread until they interact. Anything that arrives AFTER
   the conversation was put on screen is genuinely being watched, so it is
   read normally. Without this split either the backlog vanished (the reported
   bug) or a chat open in front of you kept showing unread. */
function autoOpenBacklogCutoff() {
  if (!autoOpenedChatUid || !selectedUser || selectedUser.uid !== autoOpenedChatUid) return 0;
  return autoOpenedChatAt || 0;
}

function msgTs(v) {
  if (typeof v === "number") return v;
  if (v && typeof v.toMillis === "function") return v.toMillis();
  if (v && typeof v.seconds === "number") return v.seconds * 1000;
  return 0;
}

/* The user interacted with the open conversation, so an auto-opened chat can
   finally be marked read. Idempotent: safe to call on every interaction. */
function acknowledgeOpenChat() {
  if (!autoOpenedChatUid) return;
  const uid = autoOpenedChatUid;
  autoOpenedChatUid = null;
  autoOpenedChatAt = 0;
  if (!selectedUser || selectedUser.uid !== uid || isSelfChat()) return;
  markRead(uid);
  delete unreadMessages[uid];
  updateTotalUnreadBadge();
  scheduleRender();
}

/* Mark a conversation read.
 *
 * `since` is the auto-open backlog cutoff: messages created at or before it
 * are left UNREAD. Callers that are not the user's own deliberate open must
 * pass it, otherwise they clear a conversation the user never looked at. That
 * is not hypothetical - the visibilitychange sweep did exactly that, so
 * returning to the app read the chat the app had auto-opened for you.
 *
 * Batched into a single write so opening a chat with many unread messages is
 * one request, not one update per message. */
function markRead(fromUid, since) {
  const cutoff = since || 0;
  db.collection("chats")
    .where("to", "==", currentUser.uid).where("from", "==", fromUid).where("read", "==", false)
    .get().then(snap => {
      if (snap.empty) return;
      const now = Date.now();
      const due = [];
      snap.forEach(d => {
        if (cutoff && msgTs(d.data().createdAt) <= cutoff) return; // never seen
        due.push(d);
      });
      if (!due.length) return;
      const batch = db.batch();
      due.forEach(d => batch.update(d.ref, { read: true, readAt: now }));
      batch.commit().catch(e => console.error("markRead batch error:", e));
    });
}

function toggleSidebar() {
  const sidebar = document.getElementById("sidebar");
  sidebar.classList.toggle("show");
  if (sidebar.classList.contains("show")) {
    setTimeout(() => document.addEventListener("click", _sidebarOutsideClick), 50);
  } else {
    document.removeEventListener("click", _sidebarOutsideClick);
  }
}

function closeSidebarFn() {
  const sidebar = document.getElementById("sidebar");
  sidebar.classList.remove("show");
  document.removeEventListener("click", _sidebarOutsideClick);
}

function _sidebarOutsideClick(e) {
  const sidebar = document.getElementById("sidebar");
  const btn = document.getElementById("mobileMenuBtn");
  if (sidebar && !sidebar.contains(e.target) && (!btn || !btn.contains(e.target))) closeSidebarFn();
}

function updateChatHeaderPresence(data) {
  if (!selectedUser) return;
  data = data || userPresenceCache[selectedUser.uid] || {};
  const online = isUserOnline(data);
  const status = data.status || (online ? "online" : "offline");
  const lastSeen = data.lastSeen || 0;
  const el = document.getElementById("status");
  const dot = document.getElementById("chatStatusDot");
  if (online && status === "online") {
    if (el) { el.textContent = "🟢 online"; el.className = "online-status"; }
    if (dot) dot.classList.add("online");
  } else if (online && status === "away") {
    if (el) { el.textContent = "🟡 away"; el.className = ""; }
    if (dot) dot.classList.remove("online");
  } else {
    if (el) { el.textContent = `⚪ last seen ${formatLastSeen(lastSeen)}`; el.className = ""; }
    if (dot) dot.classList.remove("online");
  }
}

function listenPresence() {
  // Do NOT open a per-user presence listener — the shared listener
  // (startSharedPresenceListener) already feeds userPresenceCache and
  // updates the chat header. Just refresh from the cache.
  if (!selectedUser) return;
  if (unsubChatPresence) { unsubChatPresence(); unsubChatPresence = null; }
  updateChatHeaderPresence(userPresenceCache[selectedUser.uid]);
}

function formatLastSeen(ts) {
  if (!ts) return "a while ago";
  const diff = Date.now() - ts, m = Math.floor(diff / 60000), h = Math.floor(m / 60), d = Math.floor(h / 24);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  if (h < 24) return `${h}h ago`;
  if (d === 1) return "yesterday";
  return `${d}d ago`;
}

let typingTimeout;
let typingCurrentlyActive = false; // guard: only write typing:true once per typing session

/* ── Voice-note recording presence ──
   The peer's "recording audio…" line rides on the SAME typing/{uid} doc as the
   typing indicator, so this costs no new collection, no rules change, no extra
   listener and no extra reads — which matters on the Spark quota. The flag is a
   plain boolean on a doc we already subscribe to.

   recordingActive mirrors typingCurrentlyActive: one write on the idle→recording
   transition, one on stop, never per-frame. */
let recordingActive = false;
let recordingHeartbeat = null;

/* A recorder can be torn down without a clean stop (mic revoked, tab killed,
   phone call interrupting the capture). The peer would then sit on
   "recording audio…" forever, so the writer refreshes `recordingAt` every 5s
   and the reader drops anything older than RECORDING_STALE_MS. Same staleness
   model as presence: trust freshness, never a bare boolean. */
const RECORDING_STALE_MS = 20000;

function setRecordingPresence(on) {
  if (!currentUser) return;
  const peerUid = (selectedUser && currentChatMode === 'direct') ? selectedUser.uid : null;
  const groupId = (selectedGroup && currentChatMode === 'group') ? selectedGroup.id : null;
  if (!peerUid && !groupId) return;

  if (on && !recordingActive) {
    recordingActive = true;
    clearInterval(recordingHeartbeat);
    recordingHeartbeat = setInterval(() => {
      if (!recordingActive) return;
      db.collection("typing").doc(currentUser.uid)
        .set({ recordingAt: Date.now() }, { merge: true })
        .catch(() => {});
    }, 5000);
  }
  if (!on) {
    recordingActive = false;
    clearInterval(recordingHeartbeat);
    recordingHeartbeat = null;
  }
  const payload = on
    ? { recording: true, recordingAt: Date.now(), recordingTo: peerUid || null, recordingGroup: groupId || null, typing: false }
    : { recording: false, recordingTo: null, recordingGroup: null };
  db.collection("typing").doc(currentUser.uid).set(payload, { merge: true }).catch(() => {});
}

/* Clear the flag without touching the UI state machine — used by the send and
   cancel paths, which already reset the composer themselves. */
function clearRecordingPresence() {
  if (!recordingActive) return;
  recordingActive = false;
  clearInterval(recordingHeartbeat);
  recordingHeartbeat = null;
  if (!currentUser) return;
  db.collection("typing").doc(currentUser.uid)
    .set({ recording: false, recordingTo: null, recordingGroup: null }, { merge: true })
    .catch(() => {});
}

/* Auto-grow the composer textarea from one line up to ~4, then scroll. Setting
   `style.height = "auto"` first is required to re-measure, but on its own it
   snaps the box back to its CSS height (one line) — so the grow must follow in
   the same frame, or the composer visibly jumps before settling. */
function autoGrowComposer(ta) {
  if (!ta) return;
  ta.style.height = "auto";
  ta.style.height = Math.min(ta.scrollHeight, 100) + "px";
}

document.addEventListener("input", function(e) {
  if (e.target.id !== "text") return;
  // Typing has to work in a group as well as a 1:1 chat. Gating on selectedUser
  // meant a group wrote NOTHING, so nobody ever saw "X is typing" in a group.
  const peerUid = (selectedUser && currentChatMode === "direct") ? selectedUser.uid : null;
  const groupId = (selectedGroup && currentChatMode === "group") ? selectedGroup.id : null;
  if (!peerUid && !groupId) return;
  const ta = document.getElementById("text");
  autoGrowComposer(ta);
  // Only write typing:true ONCE per typing session (transition from idle→typing),
  // not on every keystroke. Previously this wrote on every input event, which
  // was many writes/second during fast typing.
  if (!typingCurrentlyActive) {
    typingCurrentlyActive = true;
    db.collection("typing").doc(currentUser.uid).set({
      typing: true,
      to: peerUid || null,
      typingGroup: groupId || null,
      timestamp: Date.now()
    }, { merge: true });
  }
  clearTimeout(typingTimeout);
  typingTimeout = setTimeout(() => {
    typingCurrentlyActive = false;
    db.collection("typing").doc(currentUser.uid).set({ typing: false }, { merge: true });
  }, 1200);
});

function listenTyping() {
  if (unsubTyping) { unsubTyping(); unsubTyping = null; }
  if (unsubGroupTyping) { unsubGroupTyping(); unsubGroupTyping = null; }
  if (typeof groupTypingUnsub !== 'undefined' && groupTypingUnsub) {
    try { groupTypingUnsub(); } catch (e) {}
    groupTypingUnsub = null;
  }
  if (typeof groupTypingState !== 'undefined') groupTypingState = {};
  if (!selectedUser || currentChatMode !== 'direct') return;
  unsubTyping = db.collection("typing").doc(selectedUser.uid).onSnapshot(doc => {
    const bar = document.getElementById("typingBar");
    if (!bar) return;
    // Never let a 1:1 typing/recording status leak into a group or channel chat.
    if (currentChatMode !== 'direct') {
      bar.innerHTML = "";
      bar.classList.remove("recording");
      return;
    }
    const d = doc.data();
    if (d?.typing && !d.typingGroup && d.to === currentUser.uid) {
      bar.innerHTML = '<div class="t-dots"><div class="t-dot"></div><div class="t-dot"></div><div class="t-dot"></div></div> typing…';
      bar.classList.remove("recording");
    } else if (d?.recording && !d.recordingGroup && d.recordingTo === currentUser.uid && recordingIsFresh(d)) {
      renderRecordingIndicator(bar, false);
    } else {
      bar.innerHTML = "";
      bar.classList.remove("recording");
    }
  });
}

/* Group typing state: uid -> last typing timestamp. Populated by the listener
   in listenGroupTyping() and read by renderGroupTypingFromCache(). Declared
   BEFORE those functions run - a `let` declared further down would throw a TDZ
   ReferenceError the first time a group is opened. */
let groupTypingState = {};
let groupTypingUnsub = null;
/* A typist that closes the tab mid-word never writes typing:false, so the same
   freshness model as recording applies: trust the timestamp, not the boolean. */
const GROUP_TYPING_STALE_MS = 6000;

/* Group recording presence. Groups have no per-user typing listener (there is
   no group typing indicator), so this is scoped to the group's own memberUids —
   the same set the message listener is already gated on, so no new exposure. */
function listenGroupTyping(groupId) {
  if (unsubGroupTyping) { unsubGroupTyping(); unsubGroupTyping = null; }
  if (!groupId || !currentUser) return;
  const memberUids = (selectedGroup && Array.isArray(selectedGroup.memberUids) && selectedGroup.memberUids.length)
    ? selectedGroup.memberUids.slice(0, 30)
    : [currentUser.uid];
  /* One listener covers BOTH group indicators. A recording wins (it is the
     more specific state); otherwise anyone typing in this group gets the
     standard "X is typing" line. Two separate listeners would mean two reads
     per change for the same doc set. */
  unsubGroupTyping = db.collection("typing")
    .where("recordingGroup", "==", groupId)
    .where("recording", "==", true)
    .onSnapshot(recSnap => {
      const bar = document.getElementById("typingBar");
      if (!bar) return;
      const speakers = [];
      recSnap.forEach(doc => {
        const d = doc.data() || {};
        if (doc.id === currentUser.uid) return;
        if (memberUids.indexOf(doc.id) === -1) return;
        if (!recordingIsFresh(d)) return;
        const u = (allUsersData || []).find(x => x && x.uid === doc.id);
        speakers.push((u && (u.displayName || u.username)) || "Someone");
      });
      if (speakers.length) { renderRecordingIndicator(bar, true, speakers); return; }
      renderGroupTypingFromCache(bar, memberUids);
    }, err => { console.warn("group recording listener", err); });

  /* Typing needs its own query because the recording query above pins
     `recording == true` (a typist has recording false). This returns ONLY docs
     that are actually typing in THIS group - not one doc per member - so the
     snapshot stays empty (and costs nothing to re-render) when nobody types.
     Needs the (typingGroup, typing) composite index in firestore.indexes.json.
     Do NOT switch this to a documentId `in` list of every member: that re-reads
     up to 30 docs on every unrelated change, which is the exact read pattern
     that blew the Spark quota before. */
  if (groupTypingUnsub) { try { groupTypingUnsub(); } catch (e) {} groupTypingUnsub = null; }
  groupTypingState = {};
  groupTypingUnsub = db.collection("typing")
    .where("typingGroup", "==", groupId)
    .where("typing", "==", true)
    .onSnapshot(snap => {
      const now = Date.now();
      const fresh = {};
      snap.forEach(doc => {
        if (doc.id === currentUser.uid) return;
        if (memberUids.indexOf(doc.id) === -1) return;
        const d = doc.data() || {};
        if ((now - (d.timestamp || 0)) >= GROUP_TYPING_STALE_MS) return;
        fresh[doc.id] = d.timestamp || now;
      });
      groupTypingState = fresh;
      const bar = document.getElementById("typingBar");
      if (bar && !bar.classList.contains("recording")) renderGroupTypingFromCache(bar, memberUids);
    }, err => { console.warn("group typing listener", err); });
}

function renderGroupTypingFromCache(bar, memberUids) {
  if (!bar) return;
  const now = Date.now();
  const names = [];
  Object.keys(groupTypingState || {}).forEach(uid => {
    const at = groupTypingState[uid];
    if (!at || (now - at) >= GROUP_TYPING_STALE_MS) { delete groupTypingState[uid]; return; }
    if (memberUids && memberUids.indexOf(uid) === -1) return;
    const u = (allUsersData || []).find(x => x && x.uid === uid);
    names.push((u && (u.displayName || u.username)) || "Someone");
  });
  if (!names.length) { bar.innerHTML = ""; bar.classList.remove("recording"); return; }
  bar.classList.remove("recording");
  bar.innerHTML = names.length === 1
    ? '<div class="t-dots"><div class="t-dot"></div><div class="t-dot"></div><div class="t-dot"></div></div> ' + escapeHtml(names[0]) + ' is typing…'
    : '<div class="t-dots"><div class="t-dot"></div><div class="t-dot"></div><div class="t-dot"></div></div> ' + names.length + ' people are typing…';
}

/* Freshness gate: a recorder killed mid-capture never writes recording:false,
   so a bare boolean would strand the peer on "recording audio…" forever. */
function recordingIsFresh(d) {
  const at = d && (d.recordingAt || 0);
  return !!at && (Date.now() - at) < RECORDING_STALE_MS;
}

function renderRecordingIndicator(bar, isGroup, speakers) {
  if (!bar) return;
  bar.classList.add("recording");
  const who = isGroup
    ? (speakers && speakers.length === 1
        ? escapeHtml(speakers[0]) + " is recording"
        : (speakers && speakers.length) + " people are recording")
    : "recording audio";
  bar.innerHTML =
    '<span class="vn-rec" aria-hidden="true">' +
      '<span class="vn-rec-bar"></span><span class="vn-rec-bar"></span>' +
      '<span class="vn-rec-bar"></span><span class="vn-rec-bar"></span>' +
    '</span>' +
    '<span class="vn-rec-label">' + who + '\u2026</span>';
}


function loadUnreadCounts() {
  // Scope the listener to UNREAD messages only (.where("read","==",false)).
  // Previously this listened to the ENTIRE incoming inbox (every message ever
  // received) and re-read all of it on every change — a major quota burner for
  // users with long histories. The all-equality query (to==me, read==false)
  // needs no composite index (Firestore zigzag-merges single-field indexes),
  // and the unread set is small, so we simply rebuild per-sender counts from
  // the (small) snapshot each event instead of maintaining an incremental
  // counter that could drift on read-flag flips.
  if (!currentUser) return;
  db.collection("chats")
    .where("to", "==", currentUser.uid)
    .where("read", "==", false)
    .onSnapshot(snap => {
      const counts = {};
      snap.forEach(d => {
        const m = d.data();
        if (m.from && m.from !== currentUser.uid) {
          counts[m.from] = (counts[m.from] || 0) + 1;
        }
      });
      unreadMessages = counts;
      try { localStorage.setItem("nexa_unread_" + currentUser.uid, JSON.stringify(counts)); } catch (e) {}
      scheduleRender();
      updateTotalUnreadBadge();
    }, err => { console.error("loadUnreadCounts listener error:", err); nexaNoteQuotaError(err); });
}

// WhatsApp-style total unread badge on the Chats nav button (mobile bottom nav
// + any desktop chat tab). Sums unreadMessages across all chats.
function updateTotalUnreadBadge() {
  let total = 0;
  for (const uid in unreadMessages) total += unreadMessages[uid] || 0;
  const label = total > 99 ? '99+' : String(total);

  /* TWO badges, one per navigation surface. The mobile bottom nav is
     display:none on desktop, so painting only #navBtnChats meant the
     count simply did not exist on a PC - the user saw unread messages
     with no number anywhere. Each surface is painted independently. */
  const paint = (btn, cls) => {
    if (!btn) return;
    let badge = btn.querySelector("." + cls);
    if (total > 0) {
      if (!badge) {
        badge = document.createElement("span");
        badge.className = cls;
        btn.appendChild(badge);
      }
      badge.textContent = label;
    } else if (badge) {
      badge.remove();
    }
  };
  paint(document.getElementById("navBtnChats"), "nav-unread-badge");
  paint(document.getElementById("sTabChats"), "s-tab-unread-badge");
}

async function updateOnline(on) {
  if (!currentUser) return;
  const isOnlineState = !!on;
  // Going online preserves "away" if the user is currently idle (the inactivity
  // timer sets userStatus="away"); going online from a fresh interaction resets
  // to "online". Going offline always sets status "offline".
  if (!isOnlineState) {
    userStatus = "offline";
  } else if (userStatus === "offline") {
    userStatus = "online";
  }
  try {
    await db.collection("presence").doc(currentUser.uid).set(
      { online: isOnlineState, status: userStatus, last_seen: Date.now(), lastSeen: Date.now(), uid: currentUser.uid },
      { merge: true }
    );
  } catch (err) {
    console.error("Error updating presence:", err);
  }
}

// Lightweight heartbeat: refreshes lastSeen (and re-asserts online) WITHOUT
// clobbering an "away" status the inactivity timer may have set. This is what
// the 10s interval calls so a backgrounded-but-open app keeps showing online
// while idle-away is preserved. lastSeen freshness is what isUserOnline() keys
// on, so this is the single source of truth for "in the app right now".
async function heartbeat() {
  if (!currentUser) return;
  if (userStatus === "offline") return;
  try {
    await db.collection("presence").doc(currentUser.uid).set(
      { online: true, status: userStatus, last_seen: Date.now(), lastSeen: Date.now(), uid: currentUser.uid },
      { merge: true }
    );
  } catch (err) {
    console.error("Error heartbeat presence:", err);
  }
}

// Browsers block autoplay + suspend AudioContext until a user gesture and on
// backgrounding. This re-triggers .play() on the 1:1 call audio/video elements,
// all voice-room remote audio elements, and resumes the voice room's AudioContext.
// Wired to window focus, visibilitychange, and one-shot touchstart/click above.
function resumeAllAudio() {
  try {
    const els = [
      document.getElementById("remoteCallAudio"),
      document.getElementById("remoteVideo"),
      ...document.querySelectorAll('audio[id^="audio_"]')
    ];
    els.forEach(el => {
      if (el && el.srcObject && el.paused) {
        el.play().catch(() => {});
      }
    });
    if (window.NexaVoiceRoom && NexaVoiceRoom.audioCtx && NexaVoiceRoom.audioCtx.state === "suspended") {
      NexaVoiceRoom.audioCtx.resume().catch(() => {});
    }
  } catch (e) {
    console.warn("resumeAllAudio error:", e);
  }
}

function setupHeartbeat() {
  // Heartbeat every 60 seconds while the app/tab is ALIVE (not gated on
  // visibilityState). A backgrounded-but-open tab is still "in the app", so it
  // keeps heartbeating and stays online. Online status is decided purely by
  // lastSeen freshness in isUserOnline(), so a truly closed/killed app stops
  // heartbeating and goes offline within the stale window even if beforeunload
  // didn't fire (mobile reliably fails to fire beforeunload on swipe-away).
  // 120s. Every heartbeat is a billed WRITE, and writes are the tighter of the
  // two free-tier limits (20k/day is ~14/min for the whole app). Shortening
  // this is the fastest way to exhaust the quota - see the budget table above.
  setInterval(() => {
    heartbeat();
  }, 120000);

  // Periodic ticker every 10 seconds to re-evaluate active presence timeouts
  // (a user whose heartbeat went stale should flip to offline here, not wait
  // for a Firestore write from them).
  setInterval(() => {
    if (allUsersData && allUsersData.length) {
      allUsersData.forEach(user => {
        updateUserOnlineDot(user.uid, userPresenceCache[user.uid]);
      });
    }
    if (selectedUser) {
      updateChatHeaderPresence(userPresenceCache[selectedUser.uid]);
    }
  }, 10000);

  // Backgrounding/foregrounding: do NOT write offline when hidden — the tab is
  // still alive and the heartbeat keeps it online (matches "in the app alone").
  // On becoming visible again, re-assert online immediately + resume audio.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      updateOnline(true);
      resumeAllAudio();
      /* Coming back to the tab is a READ moment for the chat that is already
         open - but only for what arrived while it was on screen. The
         auto-open backlog is passed through as the cutoff so a chat the app
         restored for you keeps its unread count until you interact with it;
         without this the sweep silently read the whole conversation and the
         badge cleared for a chat nobody had opened. */
      if (typeof selectedUser !== "undefined" && selectedUser &&
          typeof currentChatMode !== "undefined" && currentChatMode === "direct" &&
          !isSelfChat() && isChatVisibleOnScreen()) {
        markRead(selectedUser.uid, autoOpenBacklogCutoff());
      }
    }
  });

  /* Presence has its own visibility lifecycle, kept separate from the
     online/unread handling above. Polling while hidden would be pure waste -
     dots and "last seen" text are not on screen - so detaching stops the timer
     entirely. Losing nothing: isUserOnline() is a freshness check over
     userPresenceCache and the 10s ticker above keeps re-evaluating it locally,
     so a peer who went quiet still flips to offline with no polling at all.
     Re-attaching polls once immediately, which is what refreshes a cache that
     may be minutes stale after a long spell in the background. */
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") attachSharedPresence();
    else detachSharedPresence();
  });

  /* Any real interaction with the open conversation acknowledges it. This is
     what makes the hasFocus() guard safe to be strict: even if a WebView
     reports focus unreliably, tapping or typing in the chat always clears the
     unread state, so a count can never get permanently stuck. Capture phase,
     because the messages pane stops propagation for taps on bubbles. */
  const ackTargets = [document.getElementById("messages"), document.getElementById("text")];
  ackTargets.forEach((el) => {
    if (!el) return;
    ["pointerdown", "keydown", "touchstart"].forEach((ev) =>
      el.addEventListener(ev, acknowledgeOpenChat, { passive: true, capture: true })
    );
  });

  // Only a TRUE close goes offline. These fire on tab close / app kill when the
  // browser cooperates; if they don't (mobile), the stale-heartbeat timeout in
  // isUserOnline() handles it.
  window.addEventListener("beforeunload", () => updateOnline(false));
  window.addEventListener("pagehide", () => updateOnline(false));
  window.addEventListener("focus", resumeAllAudio);

  // One-shot gesture listeners so autoplay-blocked audio resumes on first
  // user interaction (mobile especially blocks until a gesture happens).
  const resumeOnGesture = () => {
    resumeAllAudio();
    document.removeEventListener("touchstart", resumeOnGesture);
    document.removeEventListener("click", resumeOnGesture);
  };
  document.addEventListener("touchstart", resumeOnGesture, { once: true, passive: true });
  document.addEventListener("click", resumeOnGesture, { once: true });

  let inactivityTimer = null;

  function resetInactivity() {
    clearTimeout(inactivityTimer);
    // User interacted again — if they were "away", move them back to "online".
    if (userStatus === "away") {
      userStatus = "online";
      heartbeat();
    }
    inactivityTimer = setTimeout(async () => {
      if (!currentUser) return;
      userStatus = "away";
      heartbeat();
    }, 180000);
  }

  document.addEventListener("click", resetInactivity);
  document.addEventListener("keypress", resetInactivity);
  document.addEventListener("mousemove", resetInactivity);
  resetInactivity();
}

/* =========================================================================
   MESSAGES (fix #1: scoped to the open conversation only, via two
   from/to listeners merged client-side, instead of the entire global
   chats collection. fix #4: scroll position preserved unless near bottom.)
   ========================================================================= */
let allMessages = [];
let _msgsA = [];
let _msgsB = [];
let _olderMsgsA = []; // fetched-on-demand history, kept separate so the live
let _olderMsgsB = []; // windowed listeners never overwrite it
let chatJustOpened = false;

// WhatsApp-style message pagination: only the newest MSG_PAGE_SIZE messages
// are live-listened; older history loads in MSG_OLDER_PAGE_SIZE chunks as the
// user scrolls to the top (maybeLoadOlderMessages → loadOlderMessages).
const MSG_PAGE_SIZE = 12;
const MSG_OLDER_PAGE_SIZE = 25;
let msgPaging = {
  oldestA: null, oldestB: null,
  windowFullA: false, windowFullB: false,
  exhaustedA: false, exhaustedB: false,
  seamA: [], seamB: [], // timestamp gaps left by bulk window slides
  loading: false
};
// ── Scroll anchoring ──────────────────────────────────────────────────────
// Prepending a page of history changes the container's scrollHeight, and the
// real height of every bubble is not known up front (text wraps differently,
// photos/videos/voice cards decode and size late). Restoring by
// "newHeight - oldHeight + oldTop" therefore drifts whenever a measured height
// differs from the one taken before the load — that drift is the "messages
// scatter / jump while scrolling" bug. Instead we pin the top-most visible
// bubble and re-align that SAME bubble after the render.
function captureScrollAnchor(box) {
  if (!box) return null;
  const boxTop = box.getBoundingClientRect().top;
  const nodes = box.querySelectorAll(".msg[data-msg-id]");
  for (const el of nodes) {
    const r = el.getBoundingClientRect();
    if (r.bottom > boxTop + 1) {
      return { id: el.dataset.msgId, offset: r.top - boxTop };
    }
  }
  return null;
}

function restoreScrollAnchor(box, anchor) {
  if (!box) return;
  // The container is scroll-behavior:smooth, which would animate this restore
  // and make history visibly slide under the reader. Jump instead.
  const prevBehavior = box.style.scrollBehavior;
  box.style.scrollBehavior = "auto";
  if (!anchor) {
    box.scrollTop = 0;
  } else {
    const el = box.querySelector(`.msg[data-msg-id="${CSS.escape(anchor.id)}"]`);
    if (el) {
      const delta = el.getBoundingClientRect().top - box.getBoundingClientRect().top - anchor.offset;
      if (delta) box.scrollTop += delta;
    }
  }
  box.style.scrollBehavior = prevBehavior;
}

let _loadingOlderRender = false; // renderMessageList must not auto-scroll on older loads

function resetMsgPaging() {
  msgPaging = {
    oldestA: null, oldestB: null,
    windowFullA: false, windowFullB: false,
    exhaustedA: false, exhaustedB: false,
    seamA: [], seamB: [],
    loading: false
  };
  _olderMsgsA = [];
  _olderMsgsB = [];
  _loadingOlderRender = false;
}

function msgPagingHasMore() {
  return (msgPaging.windowFullA && !msgPaging.exhaustedA)
      || (msgPaging.windowFullB && !msgPaging.exhaustedB)
      || msgPaging.seamA.length > 0
      || msgPaging.seamB.length > 0;
}

/* =========================================================================
   OPEN-CHAT INSTANT CACHE (WhatsApp-style): remember the newest messages of
   the chat the user last had open. On the next app open we auto-reopen that
   chat and paint these cached bubbles instantly — before the live from/to
   listeners return. The live snapshots then overwrite/replace them (they
   dedupe by id and carry authoritative read/edited/media state), so this is
   purely a perceived-speed optimization, never a source of truth.
   ========================================================================= */
const CHAT_MSG_CACHE_MAX = 24;
function chatMsgCacheKey(uid) {
  const me = (currentUser && currentUser.uid) || localStorage.getItem("nexa_last_uid");
  return me ? ("nexa_chat_msgs_" + me + "_" + uid) : null;
}
function saveChatMsgCache(uid) {
  try {
    if (!currentUser) return;
    const k = chatMsgCacheKey(uid);
    if (!k) return;
    const merged = _msgsA.concat(_msgsB)
      .filter(m => !m.isViewOnce) // never cache view-once (self-destructing)
      .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    const slice = merged.slice(-CHAT_MSG_CACHE_MAX);
    if (!slice.length) return;
    localStorage.setItem(k, JSON.stringify(slice));
  } catch (e) {}
}
function loadChatMsgCache(uid) {
  try {
    const k = chatMsgCacheKey(uid);
    if (!k) return [];
    const arr = JSON.parse(localStorage.getItem(k) || "[]");
    return Array.isArray(arr) ? arr : [];
  } catch (e) { return []; }
}
function clearChatMsgCache(uid) {
  try { const k = chatMsgCacheKey(uid); if (k) localStorage.removeItem(k); } catch (e) {}
}

// ── Community (group + channel) message cache ─────────────────────────────
// Groups and channels previously had no local cache, so every open painted a
// "Loading…" placeholder until the first Firestore snapshot arrived. These
// mirror the 1:1 chat cache so an already-visited group/channel paints its
// newest messages immediately, then the live listener reconciles by id.
const COMM_MSG_CACHE_MAX = 24;
function commMsgCacheKey(kind, id) {
  const me = (currentUser && currentUser.uid) || localStorage.getItem("nexa_last_uid");
  return me ? ("nexa_comm_msgs_" + me + "_" + kind + "_" + id) : null;
}
function saveCommMsgCache(kind, id, msgs) {
  try {
    if (!currentUser || !id) return;
    const k = commMsgCacheKey(kind, id);
    if (!k) return;
    const clean = (msgs || [])
      .filter(m => !m.isViewOnce) // never cache self-destructing view-once media
      .filter(m => !m.isSystem) // system notices are re-derived from the live doc
      .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    const slice = clean.slice(-COMM_MSG_CACHE_MAX);
    if (!slice.length) return;
    localStorage.setItem(k, JSON.stringify(slice));
  } catch (e) {}
}
function loadCommMsgCache(kind, id) {
  try {
    const k = commMsgCacheKey(kind, id);
    if (!k) return [];
    const arr = JSON.parse(localStorage.getItem(k) || "[]");
    return Array.isArray(arr) ? arr : [];
  } catch (e) { return []; }
}
function clearCommMsgCache(kind, id) {
  try { const k = commMsgCacheKey(kind, id); if (k) localStorage.removeItem(k); } catch (e) {}
}
function setLastOpenChat(uid) {
  try {
    if (!currentUser) return;
    if (uid) {
      localStorage.setItem("nexa_last_open_chat_" + currentUser.uid, uid);
      localStorage.setItem("nexa_last_chat_ts_" + currentUser.uid, String(Date.now()));
    } else {
      localStorage.removeItem("nexa_last_open_chat_" + currentUser.uid);
    }
  } catch (e) {}
}
function getLastOpenChat() {
  try {
    return (currentUser && localStorage.getItem("nexa_last_open_chat_" + currentUser.uid)) || null;
  } catch (e) { return null; }
}
function setLastOpenChannel(id) {
  try {
    if (!currentUser) return;
    if (id) {
      localStorage.setItem("nexa_last_open_channel_" + currentUser.uid, id);
      localStorage.setItem("nexa_last_channel_ts_" + currentUser.uid, String(Date.now()));
    } else {
      localStorage.removeItem("nexa_last_open_channel_" + currentUser.uid);
    }
  } catch (e) {}
}
function getLastOpenChannel() {
  try {
    return (currentUser && localStorage.getItem("nexa_last_open_channel_" + currentUser.uid)) || null;
  } catch (e) { return null; }
}
// Which did the user open more recently — a channel or a 1:1 chat? Both are
// "reopen on app open" targets, so the newer one wins and the older is skipped.
function lastOpenChannelIsNewer() {
  try {
    if (!currentUser) return false;
    const c = Number(localStorage.getItem("nexa_last_channel_ts_" + currentUser.uid) || 0);
    const t = Number(localStorage.getItem("nexa_last_chat_ts_" + currentUser.uid) || 0);
    return c > 0 && c > t;
  } catch (e) { return false; }
}

// WhatsApp-style: on app open, jump straight back into the conversation you
// last had open — a 1:1 chat OR a channel feed. Channels only become available
// once the channels listeners have data, so this is called again from
// listenMyChannels()'s first snapshot (the initial boot call may find nothing
// and simply leave the chat list showing). Runs at most once per app open, so
// a later channels snapshot can't yank the user back into a feed they left.
function maybeReopenLastChannel() {
  try {
    if (nexaChannelReopenChecked) return;
    if (currentChatMode === 'channel' && selectedChannel) { nexaChannelReopenChecked = true; return; }
    if (selectedUser || selectedGroup) { nexaChannelReopenChecked = true; return; }
    const id = getLastOpenChannel();
    if (!id) { nexaChannelReopenChecked = true; return; }
    // Only channels the user actually follows — never resurrect an unfollowed
    // public channel just because it shows up in Discover.
    const chan = (myChannels || []).find(c => c.id === id);
    if (!chan) return; // channels not loaded yet — stay unchecked so we retry
    // Only auto-open the channel if it's at least as recent as the last chat
    // (a newer chat already won in maybeReopenLastChat()).
    if (!lastOpenChannelIsNewer()) { nexaChannelReopenChecked = true; return; }
    nexaChannelReopenChecked = true;
    selectChannelFeed(chan);
  } catch (e) {}
}

// WhatsApp-style: on app open, jump straight back into the conversation you
// last had open. Cached bubbles paint instantly (loadChatMsgCache), then the
// live listeners fill in anything new. On mobile the chat slides in full-
// screen via the existing chat-open-mobile class inside selectChat().
function maybeReopenLastChat() {
  try {
    const uid = getLastOpenChat();
    if (!uid || selectedUser) return;
    // If the user was last in a channel (newer than their last chat), that feed
    // wins the auto-reopen — don't also open a 1:1 chat behind it.
    if (lastOpenChannelIsNewer()) { nexaChannelReopenChecked = false; return; }
    let user = null;
    if (currentUser && uid === currentUser.uid) {
      user = getSelfContact(); // the pinned "Message yourself" contact
    } else {
      user = (allUsersData || []).find(u => u.uid === uid);
    }
    if (!user) return; // contact no longer in the list — stay on the chat list
    selectChat(user, null, { autoOpened: true });
  } catch (e) {}
}

// Find a message across both the live window and the fetched older pages.
function findLocalMsg(id) {
  return _msgsA.find(m => m.id === id)
      || _msgsB.find(m => m.id === id)
      || _olderMsgsA.find(m => m.id === id)
      || _olderMsgsB.find(m => m.id === id)
      || null;
}

// Detect a bulk slide seam: if the previously FULL window's newest message is
// older than the new window's oldest, messages between them never appeared in
// any snapshot (a many-messages-at-once slide). Record the range; it gets
// healed lazily on scroll-up via a startAfter/endBefore fetch.
function recordSeam(prevArr, newMsgs, seamArr) {
  if (prevArr.length < MSG_PAGE_SIZE || !newMsgs.length) return;
  let prevMaxTs = null;
  prevArr.forEach(m => {
    if (typeof m.createdAt === "number" && (prevMaxTs == null || m.createdAt > prevMaxTs)) prevMaxTs = m.createdAt;
  });
  let newMinTs = null;
  newMsgs.forEach(m => {
    if (typeof m.createdAt === "number" && (newMinTs == null || m.createdAt < newMinTs)) newMinTs = m.createdAt;
  });
  if (prevMaxTs == null || newMinTs == null) return;
  if (prevMaxTs < newMinTs) seamArr.push({ after: prevMaxTs, before: newMinTs });
}

// Messages that slide out of the newest-N live window as new messages arrive
// are retained as "history" so scrolling up never hits a gap. A slide-out
// only ever ejects from the OLDEST end of the window, so a message removed
// from a newer position (a real remote delete) is not retained. (Known edge:
// if the remote party deletes exactly the window's oldest message while you
// have history loaded, it lingers until you re-open the chat.)
function retainSlidOut(prevArr, newMsgs, olderArr) {
  if (!prevArr.length) return;
  const newIds = new Set(newMsgs.map(m => m.id));
  let newOldestTs = null;
  newMsgs.forEach(m => {
    if (typeof m.createdAt === "number" && (newOldestTs == null || m.createdAt < newOldestTs)) {
      newOldestTs = m.createdAt;
    }
  });
  prevArr.forEach(m => {
    if (newIds.has(m.id)) return;
    if (typeof m.id === "string" && m.id.startsWith("temp_")) return;
    if (newOldestTs == null || typeof m.createdAt !== "number" || m.createdAt >= newOldestTs) return;
    if (!olderArr.some(o => o.id === m.id)) olderArr.push(m);
  });
}

function loadMessages() {
  if (unsubMessagesA) { unsubMessagesA(); unsubMessagesA = null; }
  if (unsubMessagesB) { unsubMessagesB(); unsubMessagesB = null; }
  _msgsA = [];
  _msgsB = [];
  allMessages = [];
  chatJustOpened = true;
  resetMsgPaging();

  const box = document.getElementById("messages");

  if (!selectedUser) {
    if (box) box.innerHTML = '<div class="empty-chat"><div class="empty-chat-icon">💬</div><div style="font-size: 14px; font-weight: 500; color: var(--text-3);">Select a conversation</div></div>';
    return;
  }

  // WhatsApp-style instant open: paint this chat's cached newest messages
  // immediately so the conversation appears before the live listeners return.
  // Cached bubbles go into the "older" buckets (which the windowed listeners
  // never overwrite); the live snapshots then replace them by id.
  const cached = loadChatMsgCache(selectedUser.uid);
  if (cached.length) {
    _olderMsgsA = cached.filter(m => m.from === currentUser.uid);
    _olderMsgsB = cached.filter(m => m.from !== currentUser.uid);
    scheduleMessageRender();
  } else if (box) {
    box.innerHTML = '<div class="empty-chat"><div class="empty-chat-icon">💬</div><div style="font-size: 14px; font-weight: 500; color: var(--text-3);">Loading conversation...</div></div>';
  }

  const otherUid = selectedUser.uid;

  // Track the oldest timestamp ever loaded per direction — older pages are
  // fetched with startAfter(that timestamp) on the DESC query. Live snapshots
  // only ever LOWER it (a fresh window's oldest is newer than any loaded
  // history).
  const trackWindow = (side, docs) => {
    docs.forEach(d => {
      const ts = d.data().createdAt;
      if (typeof ts === "number") {
        const k = side === "A" ? "oldestA" : "oldestB";
        if (msgPaging[k] == null || ts < msgPaging[k]) msgPaging[k] = ts;
      }
    });
    msgPaging[side === "A" ? "windowFullA" : "windowFullB"] = docs.length >= MSG_PAGE_SIZE;
  };

  // WhatsApp-style "chat yourself": both directions are the same query
  // (from==me && to==me), so use a SINGLE listener to avoid duplicate
  // message rendering.
  if (isSelfChat()) {
    unsubMessagesA = db.collection("chats")
      .where("from", "==", currentUser.uid)
      .where("to", "==", currentUser.uid)
      .orderBy("createdAt", "desc")
      .limit(MSG_PAGE_SIZE)
      .onSnapshot(snap => {
        const newMsgs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        recordSeam(_msgsA, newMsgs, msgPaging.seamA);
        retainSlidOut(_msgsA, newMsgs, _olderMsgsA);
        _msgsA = newMsgs;
        _msgsB = [];
        trackWindow("A", snap.docs);
        scheduleMessageRender();
      }, err => { console.error("messages(self) listener error:", err); nexaNoteQuotaError(err); });
    return;
  }

  unsubMessagesA = db.collection("chats")
    .where("from", "==", currentUser.uid)
    .where("to", "==", otherUid)
    .orderBy("createdAt", "desc")
    .limit(MSG_PAGE_SIZE)
    .onSnapshot(snap => {
      const newMsgs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      recordSeam(_msgsA, newMsgs, msgPaging.seamA);
      retainSlidOut(_msgsA, newMsgs, _olderMsgsA);
      _msgsA = newMsgs;
      trackWindow("A", snap.docs);
      scheduleMessageRender();
    }, err => { console.error("messages(A) listener error:", err); nexaNoteQuotaError(err); });

  unsubMessagesB = db.collection("chats")
    .where("from", "==", otherUid)
    .where("to", "==", currentUser.uid)
    .orderBy("createdAt", "desc")
    .limit(MSG_PAGE_SIZE)
    .onSnapshot(snap => {
      const newMsgs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      recordSeam(_msgsB, newMsgs, msgPaging.seamB);
      retainSlidOut(_msgsB, newMsgs, _olderMsgsB);
      _msgsB = newMsgs;
      trackWindow("B", snap.docs);

      // Mark newly-arrived, unread messages as read — batched into a single
      // write so opening a chat with many unread messages is one request, not
      // one update per message.
      /* ONLY mark as read when the user is actually looking at the chat.
         This listener stays subscribed while the tab is in the background,
         so marking unconditionally cleared unread for messages nobody had
         seen yet - the conversation silently read itself and the badge
         never had anything to show. Deferring leaves the count standing
         until they come back; the next snapshot (or the visibility
         handler) sweeps it once the chat is really in front of them. */
      const watching = isChatActivelyWatched();
      const backlog = autoOpenBacklogCutoff();
      const unread = watching
        ? snap.docs.filter(d => !(d.data().read) && msgTs(d.data().createdAt) > backlog)
        : [];
      if (unread.length) {
        const batch = db.batch();
        const now = Date.now();
        unread.forEach(d => batch.update(d.ref, { read: true, readAt: now }));
        batch.commit().catch(() => {});
      }

      scheduleMessageRender();
    }, err => { console.error("messages(B) listener error:", err); nexaNoteQuotaError(err); });
}

// Fires on every messages-area scroll; kicks off an older-page fetch when the
// user reaches the top of the loaded history.
function maybeLoadOlderMessages() {
  const box = document.getElementById("messages");
  if (!box || !selectedUser || chatJustOpened || msgPaging.loading) return;
  if (!msgPagingHasMore()) return;
  if (box.scrollHeight <= box.clientHeight) return; // nothing scrollable yet
  if (box.scrollTop < 80) loadOlderMessages();
}

async function loadOlderMessages() {
  if (!selectedUser || !currentUser || msgPaging.loading) return;
  if (!msgPagingHasMore()) return;
  msgPaging.loading = true;

  const spinner = document.getElementById("olderMsgsSpinner");
  if (spinner) spinner.style.display = "flex";

  const box = document.getElementById("messages");
  const anchor = captureScrollAnchor(box);

  try {
    const me = currentUser.uid;
    const other = selectedUser.uid;
    const olderQuery = (fromUid, toUid, after) =>
      db.collection("chats")
        .where("from", "==", fromUid)
        .where("to", "==", toUid)
        .orderBy("createdAt", "desc")
        // DESC cursor semantics: the window runs newest→oldest, so "older"
        // messages sit AFTER the oldest timestamp we already have, and
        // endBefore() would return NEWER (already-loaded) ones. startAfter()
        // is what yields genuinely older history.
        .startAfter(after)
        .limit(MSG_OLDER_PAGE_SIZE)
        .get();

    const fetches = [];
    if (msgPaging.windowFullA && !msgPaging.exhaustedA && msgPaging.oldestA != null)
      fetches.push(olderQuery(me, other, msgPaging.oldestA).then(snap => ({ side: "A", kind: "page", snap })));
    if (!isSelfChat() && msgPaging.windowFullB && !msgPaging.exhaustedB && msgPaging.oldestB != null)
      fetches.push(olderQuery(other, me, msgPaging.oldestB).then(snap => ({ side: "B", kind: "page", snap })));

    // Heal bulk-slide seams (messages that never appeared in any snapshot).
    const seamQuery = (fromUid, toUid, range) =>
      db.collection("chats")
        .where("from", "==", fromUid)
        .where("to", "==", toUid)
        .orderBy("createdAt", "asc")
        .startAfter(range.after)
        .endBefore(range.before)
        .limit(200)
        .get();
    ["A", "B"].forEach(side => {
      if (side === "B" && isSelfChat()) return;
      const seamArr = side === "A" ? msgPaging.seamA : msgPaging.seamB;
      const fromUid = side === "A" ? me : other;
      const toUid = side === "A" ? other : me;
      seamArr.forEach(range => {
        fetches.push(seamQuery(fromUid, toUid, range).then(snap => ({ side, kind: "seam", range, snap })));
      });
    });

    const results = await Promise.all(fetches);

    results.forEach(({ side, kind, range, snap }) => {
      const msgs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      const arr = side === "A" ? _olderMsgsA : _olderMsgsB;
      // Dedupe against both the older pages and the live window (they can
      // overlap when messages arrive while paging up).
      const live = side === "A" ? _msgsA : _msgsB;
      const existing = new Set([...arr, ...live].map(m => m.id));
      let minTs = null;
      msgs.forEach(m => {
        if (existing.has(m.id)) return;
        arr.push(m);
        if (typeof m.createdAt === "number" && (minTs == null || m.createdAt < minTs)) minTs = m.createdAt;
      });
      if (kind === "seam") {
        // Consume the healed range.
        const seamArr = side === "A" ? msgPaging.seamA : msgPaging.seamB;
        const ri = seamArr.indexOf(range);
        if (ri > -1) seamArr.splice(ri, 1);
        return;
      }
      const oldestK = side === "A" ? "oldestA" : "oldestB";
      if (minTs != null && (msgPaging[oldestK] == null || minTs < msgPaging[oldestK])) {
        msgPaging[oldestK] = minTs;
      }
      // A short page means history is exhausted in this direction.
      if (snap.size < MSG_OLDER_PAGE_SIZE) {
        msgPaging[side === "A" ? "exhaustedA" : "exhaustedB"] = true;
      }
    });

    // Keep the reader's place: re-align the bubble that was at the top of the
    // viewport before the older page was inserted. Doing this on the next frame
    // (after layout) means late-loading media and real bubble heights can't
    // shift the view.
    _loadingOlderRender = true;
    renderMessageList();
    requestAnimationFrame(() => {
      restoreScrollAnchor(box, anchor);
      _loadingOlderRender = false;
    });
  } catch (err) {
    console.warn("loadOlderMessages error:", err);
    _loadingOlderRender = false;
  } finally {
    msgPaging.loading = false;
    if (spinner) spinner.style.display = "none";
  }
}

// WhatsApp-style "Message yourself" — selectedUser is a synthetic self
// contact whose uid equals currentUser.uid.
function isSelfChat() {
  return !!selectedUser && !!currentUser && selectedUser.uid === currentUser.uid;
}

// Build the synthetic self-contact shown as a pinned "You (Message yourself)"
// entry at the top of the chat list.
function getSelfContact() {
  if (!currentUser) return null;
  // Pull the real user record so the self contact carries the SAME fields as
  // your profile (cover, username, bio). Built from the live users cache, so
  // this stays read-free.
  const mine = (allUsersData || []).find(u => u && u.uid === currentUser.uid) || {};
  const myName = mine.displayName
    || document.getElementById('myName')?.textContent
    || currentUser.displayName || 'You';
  const myPhoto = mine.photo
    || document.getElementById('myPic')?.src
    || currentUser.photoURL || 'https://i.imgur.com/HeIi0wU.png';
  return {
    ...mine,
    uid: currentUser.uid,
    displayName: myName + ' (You)',
    photo: myPhoto,
    coverUrl: mine.coverUrl || '',
    isSelf: true
  };
}

let activeAudioPlayer = null;

function renderVoiceNotePlayer(msgId, audioUrl, durationMs, fromMe) {
  const container = document.createElement("div");
  container.className = "nexa-vn-player";
  container.dataset.vnId = msgId;

  const BAR_COUNT = 24;
  let seed = 0;
  for (let i = 0; i < (msgId || "").length; i++) seed += msgId.charCodeAt(i);

  // Deterministic pseudo-waveform: the same clip always draws the same shape,
  // so a re-render or a scroll never reshuffles the bars.
  let barsHtml = "";
  for (let i = 0; i < BAR_COUNT; i++) {
    const h = 22 + Math.abs(Math.sin(seed + i * 0.7) * 74);
    barsHtml += `<span class="vn-bar" data-bar-idx="${i}" style="height:${h.toFixed(1)}%"></span>`;
  }

  container.innerHTML = `
    <button type="button" class="vn-btn-play" aria-label="Play voice note" title="Play voice note">
      <svg class="vn-icon-play" viewBox="0 0 24 24" aria-hidden="true"><polygon points="8 5 19 12 8 19 8 5"/></svg>
      <svg class="vn-icon-pause" viewBox="0 0 24 24" aria-hidden="true" style="display:none"><rect x="6" y="5" width="4.4" height="14" rx="1.6"/><rect x="13.6" y="5" width="4.4" height="14" rx="1.6"/></svg>
    </button>
    <div class="vn-body">
      <div class="vn-waveform-wrap" role="slider" tabindex="0"
           aria-label="Seek in voice note" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
        <div class="vn-bars">${barsHtml}</div>
        <div class="vn-buffer" aria-hidden="true"></div>
        <div class="vn-playhead" aria-hidden="true"></div>
      </div>
      <div class="vn-meta">
        <span class="vn-time">0:00</span>
        <span class="vn-dur"></span>
        <span class="vn-meta-spacer"></span>
        <button type="button" class="vn-speed-btn" title="Playback speed" aria-label="Playback speed">1&times;</button>
      </div>
    </div>
  `;

  const audio = new Audio(audioUrl);
  // Preload the whole clip so the FIRST tap plays instantly - no wait for the
  // stream to buffer. Voice notes are small, so eager loading is cheap.
  audio.preload = "auto";
  try { audio.load(); } catch (e) {}

  let playbackRate = 1.0;
  let rafId = 0;
  let lastFullBar = -1;
  let scrubbing = false;

  const playBtn = container.querySelector(".vn-btn-play");
  const playIcon = container.querySelector(".vn-icon-play");
  const pauseIcon = container.querySelector(".vn-icon-pause");
  const timeEl = container.querySelector(".vn-time");
  const durEl = container.querySelector(".vn-dur");
  const speedBtn = container.querySelector(".vn-speed-btn");
  const bars = container.querySelectorAll(".vn-bar");
  const waveWrap = container.querySelector(".vn-waveform-wrap");
  const bufferEl = container.querySelector(".vn-buffer");
  const playheadEl = container.querySelector(".vn-playhead");

  function fmtVnTime(sec) {
    if (isNaN(sec) || !isFinite(sec) || sec < 0) return "0:00";
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${s.toString().padStart(2, "0")}`;
  }

  // A captured duration is authoritative: a streamed clip reports Infinity/NaN
  // until fully buffered, which used to blank the label back to "0:00".
  const knownSec = (durationMs && durationMs > 0 && durationMs < 3600000) ? durationMs / 1000 : 0;
  let totalSec = knownSec;

  function paintTotal() {
    if (!(totalSec > 0)) return;
    durEl.textContent = "/ " + fmtVnTime(totalSec);
    durEl.title = "Duration " + fmtVnTime(totalSec);
    waveWrap.setAttribute("aria-valuetext", "0:00 of " + fmtVnTime(totalSec));
  }

  if (knownSec > 0) {
    timeEl.textContent = fmtVnTime(0);
    paintTotal();
  }

  /* Paint progress at the precision of the BARS, plus a fractional fill on the
     bar currently under the playhead. `timeupdate` only fires ~4x/sec, which
     made the old bar-stepping look jerky, so playback drives this from rAF. */
  function paintProgress() {
    const dur = (isFinite(audio.duration) && audio.duration > 0) ? audio.duration : totalSec;
    if (!dur) return;
    const progress = Math.max(0, Math.min(1, audio.currentTime / dur));
    const exact = progress * BAR_COUNT;
    const full = Math.floor(exact);
    const frac = exact - full;

    if (full !== lastFullBar) {
      bars.forEach((b, idx) => b.classList.toggle("played", idx < full));
      lastFullBar = full;
    }
    bars.forEach((b, idx) => {
      const fill = idx < full ? 100 : (idx === full ? frac * 100 : 0);
      b.style.setProperty("--vn-fill", fill.toFixed(1) + "%");
    });

    if (playheadEl) playheadEl.style.left = (progress * 100).toFixed(2) + "%";
    if (!scrubbing) timeEl.textContent = fmtVnTime(audio.currentTime);
    waveWrap.setAttribute("aria-valuenow", String(Math.round(progress * 100)));
  }

  function tick() {
    if (audio.paused) { rafId = 0; return; }
    paintProgress();
    rafId = requestAnimationFrame(tick);
  }
  function startTick() { if (!rafId) rafId = requestAnimationFrame(tick); }
  function stopTick() { if (rafId) { cancelAnimationFrame(rafId); rafId = 0; } }

  audio.addEventListener("loadedmetadata", () => {
    const meta = (isFinite(audio.duration) && audio.duration > 0) ? audio.duration : 0;
    if (!totalSec && meta > 0) { totalSec = meta; paintTotal(); }
    paintProgress();
  });

  // Streamed media reports Infinity until seeked past the end; the browser then
  // corrects audio.duration. Only needed when we have no captured duration.
  if (!knownSec) {
    const fixStreamDuration = () => {
      if (audio.duration !== Infinity) return;
      audio.currentTime = 1e101;
      const onSeeked = () => {
        audio.removeEventListener("seeked", onSeeked);
        audio.currentTime = 0;
        if (isFinite(audio.duration) && audio.duration > 0) {
          totalSec = audio.duration;
          paintTotal();
        }
      };
      audio.addEventListener("seeked", onSeeked);
    };
    audio.addEventListener("loadedmetadata", fixStreamDuration);
  }

  audio.addEventListener("progress", () => {
    if (!bufferEl) return;
    const dur = (isFinite(audio.duration) && audio.duration > 0) ? audio.duration : totalSec;
    if (!dur || !audio.buffered || !audio.buffered.length) return;
    const end = audio.buffered.end(audio.buffered.length - 1);
    bufferEl.style.width = Math.max(0, Math.min(100, (end / dur) * 100)).toFixed(2) + "%";
  });

  audio.addEventListener("timeupdate", paintProgress);

  function showPaused() {
    container.classList.remove("vn-playing");
    playIcon.style.display = "";
    pauseIcon.style.display = "none";
    playBtn.setAttribute("aria-label", "Play voice note");
  }

  audio.addEventListener("pause", () => { stopTick(); showPaused(); });

  audio.addEventListener("play", () => {
    container.classList.add("vn-playing");
    playIcon.style.display = "none";
    pauseIcon.style.display = "";
    playBtn.setAttribute("aria-label", "Pause voice note");
    startTick();
  });

  audio.addEventListener("ended", () => {
    stopTick();
    showPaused();
    lastFullBar = -1;
    bars.forEach(b => { b.classList.remove("played"); b.style.setProperty("--vn-fill", "0%"); });
    if (playheadEl) playheadEl.style.left = "0%";
    timeEl.textContent = fmtVnTime(0);
    waveWrap.setAttribute("aria-valuenow", "0");
    if (activeAudioPlayer === audio) activeAudioPlayer = null;
  });

  function toggle() {
    if (audio.paused) {
      // One clip at a time: the module-level active player is paused here, so
      // no per-player window listener is needed (that listener leaked on every
      // re-render, retaining an Audio element each time).
      if (activeAudioPlayer && activeAudioPlayer !== audio) {
        try { activeAudioPlayer.pause(); } catch (err) {}
      }
      activeAudioPlayer = audio;
      audio.playbackRate = playbackRate;
      playBtn.classList.add("vn-loading");
      audio.play().then(() => {
        playBtn.classList.remove("vn-loading");
      }).catch(err => {
        playBtn.classList.remove("vn-loading");
        console.log("Audio play error:", err);
      });
    } else {
      audio.pause();
      if (activeAudioPlayer === audio) activeAudioPlayer = null;
    }
  }

  playBtn.addEventListener("click", (e) => { e.stopPropagation(); toggle(); });

  audio.addEventListener("playing", () => { playBtn.classList.remove("vn-loading"); startTick(); });
  audio.addEventListener("waiting", () => { if (!audio.paused) playBtn.classList.add("vn-loading"); });

  function seekToClientX(clientX) {
    const rect = waveWrap.getBoundingClientRect();
    if (!rect.width) return;
    const dur = (isFinite(audio.duration) && audio.duration > 0) ? audio.duration : totalSec;
    if (!dur) return;
    const pct = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    audio.currentTime = pct * dur;
    if (!scrubbing) timeEl.textContent = fmtVnTime(pct * dur);
    paintProgress();
  }

  // Drag to scrub, tap to jump - both land on the same math.
  waveWrap.addEventListener("pointerdown", (e) => {
    e.stopPropagation();
    if (e.button !== undefined && e.button !== 0) return;
    scrubbing = true;
    waveWrap.classList.add("vn-scrubbing");
    try { waveWrap.setPointerCapture(e.pointerId); } catch (err) {}
    seekToClientX(e.clientX);
  });
  waveWrap.addEventListener("pointermove", (e) => {
    if (!scrubbing) return;
    e.stopPropagation();
    seekToClientX(e.clientX);
  });
  const endScrub = (e) => {
    if (!scrubbing) return;
    scrubbing = false;
    waveWrap.classList.remove("vn-scrubbing");
    if (e && e.clientX) seekToClientX(e.clientX);
    if (audio.paused) { paintProgress(); }
  };
  waveWrap.addEventListener("pointerup", endScrub);
  waveWrap.addEventListener("pointercancel", endScrub);

  // Keyboard: arrows nudge, Home/End jump, Space toggles. The wrapper is a
  // slider, so it has to answer the keys a slider answers.
  waveWrap.addEventListener("keydown", (e) => {
    const dur = (isFinite(audio.duration) && audio.duration > 0) ? audio.duration : totalSec;
    if (e.key === " " || e.key === "Enter") { e.preventDefault(); e.stopPropagation(); toggle(); return; }
    if (!dur) return;
    let t = null;
    if (e.key === "ArrowRight") t = Math.min(dur, audio.currentTime + 5);
    else if (e.key === "ArrowLeft") t = Math.max(0, audio.currentTime - 5);
    else if (e.key === "Home") t = 0;
    // Seek to just shy of the end: assigning exactly `duration` fires `ended`,
    // which resets the player, so the key would look like it did nothing.
    else if (e.key === "End") t = Math.max(0, dur - 0.05);
    if (t === null) return;
    e.preventDefault();
    e.stopPropagation();
    audio.currentTime = t;
    paintProgress();
  });

  speedBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (playbackRate === 1.0) playbackRate = 1.5;
    else if (playbackRate === 1.5) playbackRate = 2.0;
    else playbackRate = 1.0;
    speedBtn.textContent = playbackRate + "\u00d7";
    speedBtn.classList.toggle("vn-speed-active", playbackRate !== 1.0);
    audio.playbackRate = playbackRate;
  });

  // A player removed from the DOM must stop playing and stop its frame loop,
  // or a re-render would leave an orphaned clip running with no UI to stop it.
  container.addEventListener("nexa-vn-teardown", () => {
    stopTick();
    try { audio.pause(); } catch (e) {}
    if (activeAudioPlayer === audio) activeAudioPlayer = null;
  });

  showPaused();
  paintProgress();
  return container;
}

/* A voice-note player owns a live <audio> element and a rAF loop, so it has to
   be told before its subtree is discarded — otherwise a clip keeps playing with
   no UI left to stop it. Called from every path that drops message nodes. */
function teardownVoiceNotePlayers(root) {
  if (!root || !root.querySelectorAll) return;
  root.querySelectorAll(".nexa-vn-player").forEach((p) => {
    p.dispatchEvent(new Event("nexa-vn-teardown"));
  });
}

// Coalesce message-list renders: the two-direction listeners (A & B) can both
// fire in the same tick for one logical update, and a burst of edits/reads can
// fire several snapshots back-to-back. Collapsing to one render per animation
// frame keeps typing/receiving smooth with no double-work.
let _msgRenderScheduled = false;
function scheduleMessageRender() {
  if (_msgRenderScheduled) return;
  _msgRenderScheduled = true;
  requestAnimationFrame(() => {
    _msgRenderScheduled = false;
    renderMessageList();
  });
}

// WhatsApp-style floating "scroll to latest" button. Shown when the user has
// scrolled away from the bottom; its badge counts messages that arrive while
// scrolled up. (.messages has scroll-behavior:smooth, so a scrollTop jump
// animates on its own.)
let scrollDownNewCount = 0;

function isChatNearBottom() {
  const box = document.getElementById("messages");
  if (!box) return true;
  return box.scrollHeight - box.scrollTop - box.clientHeight < 200;
}

/* Force the messages view to the very bottom, instantly (bypassing the
   container's scroll-behavior:smooth so we never animate-lag behind), and
   re-assert after layout / async media / composer growth settle. This is what
   guarantees the latest message is fully in view — never "a little bit below"
   — on open, on send, and on receive. */
function scrollMessagesToBottom(immediate = true) {
  const box = document.getElementById("messages");
  if (!box) return;
  const doScroll = () => {
    const prevBehavior = box.style.scrollBehavior;
    box.style.scrollBehavior = "auto"; // override smooth for a hard jump
    box.scrollTop = box.scrollHeight;
    box.style.scrollBehavior = prevBehavior;
  };
  doScroll();
  if (!immediate) return;
  requestAnimationFrame(doScroll);
  setTimeout(doScroll, 60);
  setTimeout(doScroll, 200);
  setTimeout(doScroll, 450);
}

function scrollChatToBottom() {
  scrollMessagesToBottom();
  scrollDownNewCount = 0;
  updateScrollDownBtn();
}

function updateScrollDownBtn() {
  const btn = document.getElementById("scrollDownBtn");
  if (!btn) return;
  const nearBottom = isChatNearBottom();
  if (nearBottom) scrollDownNewCount = 0;
  btn.classList.toggle("show", !nearBottom);
  const badge = document.getElementById("scrollDownBadge");
  if (badge) {
    const showBadge = !nearBottom && scrollDownNewCount > 0;
    badge.style.display = showBadge ? "flex" : "none";
    if (showBadge) badge.textContent = scrollDownNewCount > 99 ? "99+" : String(scrollDownNewCount);
  }
}

function renderMessageList() {
  // A direct (imperative) render supersedes any pending coalesced render —
  // cancel it so a stale rAF doesn't overwrite a newer immediate render.
  _msgRenderScheduled = false;
  if (!selectedUser) return;
  const box = document.getElementById("messages");
  if (!box) return;

  const prevLast = allMessages.length ? allMessages[allMessages.length - 1] : null;
  const prevLastTime = prevLast ? (prevLast.createdAt || 0) : 0;
  // Dedupe by id — a seam-healed message can later slide back into the live
  // window, appearing in both arrays.
  const seenIds = new Set();
  allMessages = [..._olderMsgsA, ..._msgsA, ..._olderMsgsB, ..._msgsB]
    .filter(m => { if (seenIds.has(m.id)) return false; seenIds.add(m.id); return true; })
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));

  // Check and apply disappearing messages filter
  const key = getChatKey(currentUser.uid, selectedUser.uid);
  const setting = disappearingSettings[key] || 'off';
  const msLimit = parseDisappearingMs(setting);

  if (msLimit > 0) {
    const now = Date.now();
    const validMsgs = [];
    const expiredDocIds = [];

    const since = disappearingSettingsSince[key] || 0;
    allMessages.forEach(msg => {
      // Only messages SENT after the timer was turned on are affected (WhatsApp
      // leaves existing history alone). Without this, enabling a timer would
      // nuke the whole chat at its next render.
      if (isMsgUnderTimer(msg, msLimit, since, now)) {
        // WhatsApp removes the message from BOTH devices once the timer (which
        // runs from the send time) elapses. Either party may delete, so purge
        // our and the peer's expired docs alike.
        if (msg.id && !String(msg.id).startsWith("temp_")) expiredDocIds.push(msg.id);
      } else {
        validMsgs.push(msg);
      }
    });

    allMessages = validMsgs;

    if (expiredDocIds.length > 0) {
      expiredDocIds.forEach(docId => {
        db.collection("chats").doc(docId).delete().catch(err => console.warn("Purging expired msg error:", err));
      });
    }
  }

  // Preserve scroll position unless the user was already near the bottom.
  const wasNearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
  const currentMsgIds = new Set(allMessages.map(m => m.id));

  // Remove deleted messages
  box.querySelectorAll(".msg").forEach(el => {
    if (el.dataset.msgId && !currentMsgIds.has(el.dataset.msgId)) {
      teardownVoiceNotePlayers(el);
      el.remove();
    }
  });

  // Handle empty chat container
  const emptyChatEl = box.querySelector(".empty-chat");
  if (!allMessages.length) {
    teardownVoiceNotePlayers(box);
    if (isSelfChat()) {
      box.innerHTML = '<div class="empty-chat"><div class="empty-chat-icon">📝</div><div style="font-size: 16px; font-weight: 600; margin-bottom: 6px;">Message yourself</div><div style="font-size: 13px; color: var(--text-3);">Jot down notes, links, or reminders — only you can see this.</div></div>';
    } else {
      box.innerHTML = '<div class="empty-chat"><div class="empty-chat-icon">💬</div><div style="font-size: 16px; font-weight: 600; margin-bottom: 6px;">Nexa Messenger</div><div style="font-size: 13px; color: var(--text-3);">No messages yet. Send a message to start conversation!</div></div>';
    }
    updateScrollDownBtn();
    return;
  } else if (emptyChatEl) {
    emptyChatEl.remove();
  }

  let maxTime = latestMsgTime[selectedUser.uid] || 0;
  let lastDateKey = null;
  let prevSender = null;
  // Stable reorder: ref walks front-to-back; each desired node is moved to the
  // ref position only when out of place (no-op moves are skipped → no shake).
  let ref = box.firstElementChild;
  const place = (node) => {
    if (node !== ref) box.insertBefore(node, ref);
    ref = node.nextElementSibling;
  };
  const seenDateKeys = new Set();

  allMessages.forEach((msg, idx) => {
    if (msg.createdAt > maxTime) maxTime = msg.createdAt;
    const fromMe = msg.from === currentUser.uid;

    const dateKey = new Date(msg.createdAt).toDateString();
    const senderKey = fromMe ? 'me' : 'them';
    const isGrouped = dateKey === lastDateKey && prevSender === senderKey;

    // Insert a date separator when the day changes.
    if (dateKey !== lastDateKey) {
      seenDateKeys.add(dateKey);
      let sep = box.querySelector(`.date-sep[data-date-key="${CSS.escape(dateKey)}"]`);
      if (!sep) {
        sep = document.createElement("div");
        sep.className = "date-sep";
        sep.dataset.dateKey = dateKey;
        const span = document.createElement("span");
        span.textContent = fmtDateSep(msg.createdAt);
        sep.appendChild(span);
        if (!_loadingOlderRender) {
          sep.classList.add("msg-new");
          setTimeout(() => { if (sep) sep.classList.remove("msg-new"); }, 200);
        }
      }
      place(sep);
    }

    lastDateKey = dateKey;
    prevSender = senderKey;

    let msgEl = box.querySelector(`.msg[data-msg-id="${msg.id}"]`);

    if (!msgEl) {
      msgEl = buildMessage(msg.id, msg, fromMe);
      // No entrance animation while paging in history — animating every
      // prepended bubble at once is the visible shake.
      if (!_loadingOlderRender) {
        msgEl.classList.add("msg-new");
        setTimeout(() => { if (msgEl) msgEl.classList.remove("msg-new"); }, 200);
      }
    } else {
      // In-place tick update without DOM re-attachment or shaking
      const tick = fromMe && msg.read ? "✓✓" : fromMe ? "✓" : "";
      const editLabel = msg.edited ? ' <span class="msg-edited">(edited)</span>' : '';
      const metaEl = msgEl.querySelector(".msg-meta");
      if (metaEl) {
        metaEl.innerHTML = `<span>${formatClock(msg.createdAt)}</span>` +
          (tick ? `<span>${tick}</span>` : "") + editLabel;
      }

      // In-place TEXT update — an edit (or a poll/vote change) must repaint the
      // bubble immediately. Without this the bubble kept the old text until it
      // was rebuilt on the next chat open, so edits appeared to do nothing.
      const textEl = msgEl.querySelector(".bubble > .msg-text");
      if (textEl && msg.text && textEl.dataset.renderedText !== msg.text) {
        textEl.innerHTML = linkify(msg.text);
        textEl.dataset.renderedText = msg.text;
      }

      // In-place reactions update for instant visual feedback
      updateMsgReactionsInPlace(msgEl, msg.id, msg.reactions);

      // In-place view once update
      if (msg.isViewOnce) {
        const badge = msgEl.querySelector(".view-once-badge");
        if (badge) {
          const isOpened = msg.viewOnceOpened;
          badge.className = `view-once-badge ${isOpened ? "opened" : ""}`;
          if (isOpened) {
            const mediaType = msg.image ? "Photo" : msg.video ? "Video" : msg.audio ? "Voice note" : "Media";
            badge.innerHTML = `<div class="view-once-circle">✓</div><span>Opened (${mediaType})</span>`;
            badge.onclick = null;
          }
        }
      }
    }

    place(msgEl);
    msgEl.classList.toggle("same-sender", !!isGrouped);
  });

  // Remove date separators whose day no longer has any messages.
  box.querySelectorAll(".date-sep").forEach(sep => {
    if (!seenDateKeys.has(sep.dataset.dateKey)) sep.remove();
  });

  if (allMessages.length > 0) {
    const lastM = allMessages[allMessages.length - 1];
    if (lastM.createdAt) {
      latestMsgTime[selectedUser.uid] = lastM.createdAt;
      latestMsgText[selectedUser.uid] = msgPreviewText(lastM);
    }
    // Keep the instant-open cache for this chat fresh (newest windowed msgs).
    saveChatMsgCache(selectedUser.uid);
  }

  if (chatJustOpened) {
    // Force scroll to the very bottom on chat open — the helper overrides the
    // container's smooth-scroll and re-asserts across async layout / media /
    // both Firestore snapshots, so the latest message is truly in view.
    scrollMessagesToBottom();
    setTimeout(() => { chatJustOpened = false; }, 600);
  } else if (_loadingOlderRender) {
    // Older history was prepended — loadOlderMessages restores the scroll
    // position itself; never auto-scroll here.
  } else if (wasNearBottom) {
    scrollMessagesToBottom(false);
    box.style.scrollBehavior = "auto";
    box.scrollTop = box.scrollHeight;
    box.style.scrollBehavior = "";
  }

  // Badge the scroll-down button when a new incoming message lands while the
  // user is scrolled up reading older messages.
  const newLast = allMessages.length ? allMessages[allMessages.length - 1] : null;
  if (newLast && (newLast.createdAt || 0) > prevLastTime && !wasNearBottom && !chatJustOpened && newLast.from !== currentUser.uid) {
    scrollDownNewCount++;
  }
  updateScrollDownBtn();

  if (allMessages.length) {
    const last = allMessages[allMessages.length - 1];
    const prevEl = document.getElementById(`prev-${selectedUser.uid}`);
    if (prevEl) {
      const preview = msgPreviewText(last);
      prevEl.textContent = (last.from === currentUser.uid ? "You: " : "") + preview;
    }
  }

  renderUsers();
}

let isViewOnceActive = false;

function toggleViewOnceMode() {
  isViewOnceActive = !isViewOnceActive;
  const check = document.getElementById("viewOnceCheck");
  if (check) check.style.display = isViewOnceActive ? "flex" : "none";
  showNotifToast(isViewOnceActive ? "View Once enabled for next media" : "View Once disabled", "info");
}

// Blob URL currently shown in the view-once viewer; revoked on close so the
// ephemeral media is never retained in memory or in the media cache.
let viewOnceBlobUrl = null;

async function openViewOnceModal(mediaUrl, mediaType, docId, caption) {
  const modal = document.getElementById("viewOnceModal");
  const container = document.getElementById("viewOnceContent");
  if (!modal || !container) return;

  // Download the media FULLY before showing it, same as the normal viewer —
  // a partially-buffered remote video is what makes view-once playback stall.
  // There is no download button here by design (the media is ephemeral).
  container.innerHTML = '<div class="media-viewer-loading"><div class="media-viewer-spinner"></div><div class="media-viewer-loading-text">Loading…</div></div>';
  modal.classList.add("active");
  if (window.lucide) lucide.createIcons();

  let blobUrl;
  try {
    blobUrl = await fetchMediaBlobUrl(mediaUrl, { noCache: true });
  } catch (err) {
    container.innerHTML = mediaErrorHtml(mediaUrl, err);
    return;
  }

  // The user may have closed / the tab backgrounded while downloading.
  if (!modal.classList.contains("active")) { try { URL.revokeObjectURL(blobUrl); } catch (e) {} return; }
  viewOnceBlobUrl = blobUrl; // revoked by closeViewOnceModal()

  container.innerHTML = "";
  if (mediaType === "image") {
    const img = document.createElement("img");
    img.src = blobUrl;
    img.draggable = false;
    container.appendChild(img);
  } else if (mediaType === "video") {
    const vid = document.createElement("video");
    vid.src = blobUrl;
    vid.controls = true;
    vid.controlsList = "nodownload nofullscreen noremoteplayback";
    vid.disablePictureInPicture = true;
    vid.autoplay = true;
    container.appendChild(vid);
  } else if (mediaType === "audio") {
    const aud = document.createElement("audio");
    aud.src = blobUrl;
    aud.controls = true;
    aud.autoplay = true;
    container.appendChild(aud);
  }

  if (caption) {
    const cap = document.createElement("div");
    cap.className = "view-once-caption";
    cap.textContent = caption;
    container.appendChild(cap);
  }

  if (docId) {
    db.collection("chats").doc(docId).update({
      viewOnceOpened: true,
      read: true
    }).catch(err => console.error("Error updating viewOnce state:", err));
  }
}

// Release the ephemeral view-once blob so the media is gone from memory too.
function releaseViewOnceBlob() {
  if (viewOnceBlobUrl) {
    try { URL.revokeObjectURL(viewOnceBlobUrl); } catch (e) {}
    viewOnceBlobUrl = null;
  }
}

function closeViewOnceModal() {
  const modal = document.getElementById("viewOnceModal");
  const container = document.getElementById("viewOnceContent");
  if (modal) modal.classList.remove("active");
  if (container) container.innerHTML = "";
  releaseViewOnceBlob();
  renderMessageList();
}

/* View-once screenshot/save protection.
   Browsers can't block OS-level screenshots, but we can stop the obvious
   routes: right-click save, long-press save, image drag, the native download
   button, and we close the viewer if the user backgrounds the tab/app. */
document.addEventListener("contextmenu", e => {
  const modal = document.getElementById("viewOnceModal");
  if (modal && modal.classList.contains("active") && e.target.closest("#viewOnceContent")) {
    e.preventDefault();
    showNotifToast("🔒 View once media can't be saved", "info");
  }
});
document.addEventListener("dragstart", e => {
  const modal = document.getElementById("viewOnceModal");
  if (modal && modal.classList.contains("active")) { e.preventDefault(); }
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    const modal = document.getElementById("viewOnceModal");
    if (modal && modal.classList.contains("active")) {
      // Blank the media before closing so it isn't left on screen, and drop
      // the blob so the ephemeral media isn't retained anywhere.
      const container = document.getElementById("viewOnceContent");
      if (container) container.innerHTML = "";
      modal.classList.remove("active");
      releaseViewOnceBlob();
      renderMessageList();
    }
  }
});
// Block Ctrl+S / Cmd+S while the viewer is open.
document.addEventListener("keydown", e => {
  if ((e.ctrlKey || e.metaKey) && (e.key === "s" || e.key === "S" || e.key === "u" || e.key === "U")) {
    const modal = document.getElementById("viewOnceModal");
    if (modal && modal.classList.contains("active")) { e.preventDefault(); }
  }
});

function buildStoryReplyPreview(msg) {
  const isOwnStory = msg.storyReplyUid === currentUser?.uid;
  const authorName = isOwnStory ? "Your Story" : (escapeHtml(selectedUser?.displayName || "User") + "'s Story");

  // Fallback to active userStatuses cache if properties missing from msg document
  let storyObj = null;
  if (userStatuses && userStatuses[msg.storyReplyUid]) {
    storyObj = userStatuses[msg.storyReplyUid].find(s => s.id === msg.storyReplyId);
  }

  const url = safeMediaUrl(msg.storyUrl || storyObj?.url || "") || null;
  const text = msg.storyText || storyObj?.text || null;
  const type = msg.storyType || storyObj?.type || (url ? "image" : "text");
  const musicTitle = msg.storyMusicTitle || storyObj?.musicData?.title || null;

  let thumbnailHtml = "";
  if (url && type !== "music") {
    if (type === "video") {
      thumbnailHtml = `<div class="story-reply-thumb"><video src="${url}" style="width:40px; height:40px; object-fit:cover; border-radius:6px; pointer-events:none;"></video></div>`;
    } else {
      thumbnailHtml = `<div class="story-reply-thumb"><img src="${url}" style="width:40px; height:40px; object-fit:cover; border-radius:6px;" onerror="this.style.display='none'"></div>`;
    }
  } else if (type === "music" || musicTitle) {
    thumbnailHtml = `<div class="story-reply-thumb story-thumb-music">🎵</div>`;
  } else if (text) {
    thumbnailHtml = `<div class="story-reply-thumb story-thumb-text">📝</div>`;
  } else {
    thumbnailHtml = `<div class="story-reply-thumb story-thumb-default">📷</div>`;
  }

  let previewSubtext = "Story update";
  if (musicTitle) {
    previewSubtext = `🎵 ${escapeHtml(musicTitle)}`;
  } else if (text) {
    previewSubtext = escapeHtml(text);
  } else if (type === "video") {
    previewSubtext = "🎥 Video Story";
  } else if (type === "image" || url) {
    previewSubtext = "📷 Photo Story";
  }

  return `
    <div class="whatsapp-story-reply-card" onclick="openStoryViewer('${safeId(msg.storyReplyUid)}', '${safeId(msg.storyReplyId)}')">
      <div class="story-reply-info-col">
        <div class="story-reply-author"><i data-lucide="corner-up-left" style="width: 12px; height: 12px; vertical-align: -1px; display: inline-flex;"></i> ${authorName}</div>
        <div class="story-reply-subtext">${previewSubtext}</div>
      </div>
      ${thumbnailHtml}
    </div>
  `;
}

function buildReactionsHTML(id, reactions) {
  if (!reactions || !Object.keys(reactions).length) return "";
  id = safeId(id);
  let html = '<div class="msg-reactions">';
  for (const [emoji, users] of Object.entries(reactions)) {
    if (!Array.isArray(users) || !users.length) continue;
    const mine = currentUser && users.includes(currentUser.uid);
    
    const reactorNames = users.map(uId => {
      if (currentUser && uId === currentUser.uid) return "You";
      const found = (allUsersData || []).find(u => u.uid === uId);
      return found ? (found.displayName || found.name || "User") : "User";
    }).join(", ");

    html += `<div class="reaction${mine ? ' me-reacted' : ''}" 
                   title="${escapeHtml(reactorNames)}" 
                   onclick="event.stopPropagation(); toggleReact('${id}', '${jsStr(emoji)}')">
                <span class="reaction-emoji">${emoji}</span>
                <span class="reaction-count">${users.length}</span>
              </div>`;
  }
  html += '</div>';
  return html;
}

// Shared helper: patch a message's reaction strip IN PLACE so reacting feels
// instant (no full list re-render, no scroll jump). Used by group messages
// (toggleGroupMsgReact) and by the live 1:1 render reconciler. Mirrors the
// DOM shape produced by buildMessage/buildGroupMessage (.msg-reactions sits
// directly before .msg-meta inside .bubble).
function updateMsgReactionsInPlace(msgEl, id, reactions) {
  if (!msgEl) return;
  const newHTML = buildReactionsHTML(id, reactions);
  const reactEl = msgEl.querySelector(".msg-reactions");
  const getFirstEl = (html) => {
    const temp = document.createElement("div");
    temp.innerHTML = html;
    return temp.firstElementChild;
  };
  const swapWith = (oldEl, newEl) => {
    const parent = oldEl.parentNode;
    if (parent && parent.replaceChild) parent.replaceChild(newEl, oldEl);
    else oldEl.replaceWith(newEl);
  };
  if (reactEl) {
    if (newHTML) {
      swapWith(reactEl, getFirstEl(newHTML));
    } else if (reactEl.remove) {
      reactEl.remove();
    } else if (reactEl.parentNode) {
      reactEl.parentNode.removeChild(reactEl);
    }
  } else if (newHTML) {
    const bubble = msgEl.querySelector(".bubble");
    if (bubble) {
      const newEl = getFirstEl(newHTML);
      // Reactions sit after the message content but before a voice-note player.
      // `.msg-meta` is a sibling of `.bubble` now, so it is NOT a valid
      // insertBefore reference here.
      const vn = bubble.querySelector(".nexa-vn-player");
      if (vn) bubble.insertBefore(newEl, vn);
      else bubble.appendChild(newEl);
    }
  }
}

/* The timestamp/ticks line that sits UNDER a bubble rather than inside it.

   Telegram and WhatsApp keep the bubble for content only; the time is a quiet
   line under the last message of a run. Inside the bubble it forced every
   one-word message to grow wide enough to fit "14:32 ✓✓". */
function buildMsgMeta(msg, fromMe, tick, editLabel) {
  const meta = document.createElement("div");
  meta.className = "msg-meta";
  meta.innerHTML = `<span>${formatClock(msg.createdAt)}</span>` +
    (tick ? `<span>${tick}</span>` : "") + (editLabel || "");
  return meta;
}

function buildMessage(id, msg, fromMe) {
  const el = document.createElement("div");
  el.className = `msg ${fromMe ? "me" : "them"}`;
  el.dataset.msgId = id;

  const row = document.createElement("div");
  row.className = "msg-row";

  const bubble = document.createElement("div");
  bubble.className = "bubble";

  let inner = "";

  // Handle story reply with WhatsApp-style preview card
  if (msg.storyReplyId && msg.storyReplyUid) {
    inner += buildStoryReplyPreview(msg);
  }

  // Handle regular reply
  if (msg.replyTo) {
    const replied = allMessages.find(m => m.id === msg.replyTo);
    // Prefer the loaded original; fall back to the denormalized fields stored
    // on the reply message itself so the preview shows on both sides.
    const rText = replied ? (replied.text || (replied.image ? "(Photo)" : replied.video ? "(Video)" : replied.audio ? "(Voice note)" : "(message)")) : (msg.replyToText || "(message)");
    const rFrom = replied ? replied.from : (msg.replyToFrom || null);
    const rAuthor = rFrom === currentUser.uid ? "You" : escapeHtml(selectedUser?.displayName || "User");
    const replyTarget = msg.replyTo ? safeId(msg.replyTo) : "";
    inner += `<div class="reply-quote reply-quote-clickable" data-reply-to="${replyTarget}" onclick="scrollToMsg('${replyTarget}')"><div class="reply-quote-author"><i data-lucide="corner-up-left" style="width: 11px; height: 11px; vertical-align: -1px; margin-right: 4px;"></i>${rAuthor}</div><div class="reply-quote-text">${linkify(typeof rText === "string" ? rText : "(message)")}</div></div>`;
  }

  // Forwarded label (WhatsApp-style: clean "Forwarded" without exposing sender IDs)
  if (msg.forwarded) {
    inner += `<div class="forwarded-label"><i data-lucide="forward" style="width: 12px; height: 12px;"></i> Forwarded</div>`;
  }

  // In-chat group/channel invite card (WhatsApp-style Follow/Join
  if (msg.invite && msg.invite.kind) {
    const invHtml = buildInviteCardHTML(msg);
    if (invHtml) inner += invHtml;
  }

  // Handle View Once Media — build into `inner` HTML (NOT bubble.appendChild)
  // because `bubble.innerHTML = inner` runs below and used to wipe the badge,
  // leaving an empty dot-like bubble!
  let _voBind = null;
  if (msg.isViewOnce && (msg.image || msg.video || msg.audio)) {
    const isOpened = !!msg.viewOnceOpened;
    const mediaType = msg.image ? "Photo" : msg.video ? "Video" : msg.audio ? "Voice note" : "Media";
    const typeKey = msg.image ? "image" : msg.video ? "video" : "audio";
    const mediaUrl = safeMediaUrl(msg.image || msg.video || msg.audio);

    if (isOpened) {
      inner += `<div class="view-once-badge opened"><div class="view-once-circle">✓</div><span>Opened (${mediaType})</span></div>`;
    } else {
      inner += `<div class="view-once-badge" data-vo-tap="1"><div class="view-once-circle">1</div><span>${mediaType} (Tap to view)</span></div>`;
      _voBind = () => {
        if (!fromMe || currentUser.uid === msg.to) {
          openViewOnceModal(mediaUrl, typeKey, id, msg.caption);
        } else {
          showNotifToast("Sent as View Once media", "info");
        }
      };
    }
  } else {
    if (msg.type === 'poll' && msg.pollOptions) {
      inner += buildPollHTML(id, msg);
    } else if (msg.text) {
      inner += `<div class="msg-text" data-rendered-text="${escapeHtml(msg.text)}">${linkify(msg.text)}</div>`;
      inner += maybeTranslationStrip(id, msg.text, fromMe);
    }

    if (msg.image) {
      const imgUrl = safeMediaUrl(msg.image);
      const cap = msg.caption ? `<div class="media-caption below">${escapeHtml(msg.caption)}</div>` : "";
      inner += imgUrl ? `<div class="media-container">
        <img src="${imgUrl}"
             onclick="viewImg('${jsStr(imgUrl)}')"
             loading="lazy"
             alt="shared image"
             draggable="false">
      </div>` + (cap || "") : "";
    }

    if (msg.video) {
      const vidUrl = safeMediaUrl(msg.video);
      const cap = msg.caption ? `<div class="media-caption below">${escapeHtml(msg.caption)}</div>` : "";
      inner += vidUrl ? `<div class="media-container media-video-poster" onclick="viewVideo('${jsStr(vidUrl)}')">
        <video preload="metadata" disablepictureinpicture muted playsinline>
          <source src="${vidUrl}" type="video/mp4">
        </video>
        <div class="media-play-overlay"><svg viewBox="0 0 24 24" width="22" height="22" fill="#fff" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg></div>
      </div>` + (cap || "") : "";
    }

    // Universal file/document attachment — any file type (PDF, doc, zip, audio,
    // etc.). Audio files render an inline player so they can be listened to in
    // the chat; everything else renders a tappable card to open/download.
    if (msg.type === 'sticker' || msg.stickerUrl || msg.stickerEmoji) {
      bubble.classList.add("sticker-bubble");
      if (msg.stickerUrl) {
        const sUrl = safeMediaUrl(msg.stickerUrl);
        if (sUrl) {
          inner += `<div class="chat-sticker-wrap"><img class="chat-sticker-img" src="${sUrl}" alt="${escapeHtml(msg.stickerLabel || 'Sticker')}" loading="lazy" draggable="false"></div>`;
        }
      } else if (msg.stickerEmoji) {
        const animCls = msg.stickerAnim ? ` sticker-anim-${String(msg.stickerAnim).replace(/[^a-z-]/g, '')}` : '';
        inner += `<div class="chat-sticker-wrap"><div class="chat-sticker-emoji${animCls}" aria-label="${escapeHtml(msg.stickerLabel || 'Sticker')}">${escapeHtml(msg.stickerEmoji)}</div>${msg.stickerLabel ? `<div class="chat-sticker-badge">${escapeHtml(msg.stickerLabel)}</div>` : ''}</div>`;
      }
    } else if (msg.fileUrl) {
      const fUrl = safeMediaUrl(msg.fileUrl);
      const fname = escapeHtml(msg.fileName || "Attachment");
      const fsize = msg.fileSize ? formatFileSize(msg.fileSize) : "";
      const ficon = fileIconFor(msg.fileName || "");
      const isAudioFile = /\.(mp3|wav|ogg|m4a|aac|flac|opus|webm)$/i.test(msg.fileName || "");
      if (fUrl) {
        // Same download-first model as photos/videos: the card opens the
        // media viewer, which fully fetches the file before presenting it
        // (audio files get an inline player there, everything else a save link).
        inner += `<a class="file-attach${isAudioFile ? " file-attach-audio" : ""}" href="${fUrl}" target="_blank" rel="noopener noreferrer" download="${fname}" data-media-url="${fUrl}" data-media-name="${fname}"${isAudioFile ? ' data-media-audio="1"' : ""}>
          <div class="file-attach-icon">${ficon}</div>
          <div class="file-attach-info">
            <div class="file-attach-name">${fname}</div>
            ${fsize ? `<div class="file-attach-size">${fsize}</div>` : ""}
          </div>
          <div class="file-attach-open">⤓</div>
        </a>`;
      }
    }
  }

  inner += buildReactionsHTML(id, msg.reactions);


  const tick = fromMe && msg.read ? "✓✓" : fromMe ? "✓" : "";
  const editLabel = msg.edited ? ' <span class="msg-edited">(edited)</span>' : '';

  bubble.innerHTML = inner;
  if (_voBind) {
    const voEl = bubble.querySelector('[data-vo-tap="1"]');
    if (voEl) voEl.onclick = _voBind;
  }
  if (msg.audio && !msg.isViewOnce) {
    bubble.appendChild(renderVoiceNotePlayer(id, msg.audio, msg.duration, fromMe));
  }

  row.appendChild(bubble);

  // Touch swipe right to reply (WhatsApp style)
  let startX = 0, startY = 0, currentX = 0, isSwiping = false;

  row.addEventListener("touchstart", (e) => {
    if (e.touches.length !== 1) return;
    startX = e.touches[0].clientX;
    startY = e.touches[0].clientY;
    currentX = 0;
    isSwiping = false;
    row.style.transition = 'none';
  }, { passive: true });

  row.addEventListener("touchmove", (e) => {
    if (!startX) return;
    const touchX = e.touches[0].clientX;
    const touchY = e.touches[0].clientY;
    const diffX = touchX - startX;
    const diffY = Math.abs(touchY - startY);

    if (diffX > 8 && diffY < diffX) {
      isSwiping = true;
      currentX = Math.min(diffX * 0.55, 75);
      row.style.transform = `translateX(${currentX}px)`;
    }
  }, { passive: true });

  row.addEventListener("touchend", () => {
    if (isSwiping && currentX > 40) {
      if (navigator.vibrate) navigator.vibrate(25);
      replyMsg(id);
    }
    row.style.transition = 'transform 0.22s cubic-bezier(0.175, 0.885, 0.32, 1.275)';
    row.style.transform = 'translateX(0)';
    startX = 0;
    currentX = 0;
    isSwiping = false;
  });

  el.appendChild(row);
  el.appendChild(buildMsgMeta(msg, fromMe, tick, editLabel));
  el.addEventListener("contextmenu", e => { e.preventDefault(); showCtxMenu(e, id, msg); });

  return el;
}

function replyPreviewLabel(msg) {
  if (!msg) return "(message)";
  if (msg.text) return msg.text;
  if (msg.audio) return "🎤 Voice note";
  if (msg.type === 'sticker' || msg.stickerUrl || msg.stickerEmoji) return msg.stickerLabel ? `Sticker: ${msg.stickerLabel}` : "Sticker";
  if (msg.image) return msg.isViewOnce ? "📷 View once photo" : "📷 Photo";
  if (msg.video) return msg.isViewOnce ? "🎥 View once video" : "🎥 Video";
  if (msg.fileName) return "📎 " + msg.fileName;
  if (msg.fileUrl) return "📎 File";
  return "(attachment)";
}

function replyMsg(msgId) {
  let msg = null;
  if (currentChatMode === 'group') {
    msg = currentGroupMessages.find(m => m.id === msgId);
  } else {
    msg = allMessages.find(m => m.id === msgId);
  }
  if (!msg) return;
  messageRepliedTo = msg;
  const isMine = (msg.from || msg.senderUid) === currentUser.uid;
  const author = isMine ? "You" : escapeHtml(msg.senderName || selectedUser?.displayName || "User");
  const preview = replyPreviewLabel(msg);
  document.getElementById("replyStripWrap").innerHTML = `
    <div class="reply-strip">
      <i data-lucide="corner-up-left" class="reply-strip-ico" style="width: 15px; height: 15px; flex-shrink: 0; stroke-width: 2.4;"></i>
      <div class="reply-strip-info">
        <div class="reply-strip-author">Replying to ${author}</div>
        <div class="reply-strip-text">${escapeHtml(preview)}</div>
      </div>
      <button class="reply-strip-close" onclick="clearReply()" title="Cancel reply"><i data-lucide="x" style="width: 15px; height: 15px;"></i></button>
    </div>`;
  document.getElementById("text").focus();
  if (window.lucide) lucide.createIcons();
  closeCtxMenu();
}

function clearReply() {
  messageRepliedTo = null;
  document.getElementById("replyStripWrap").innerHTML = "";
}

function startEdit(msgId) {
  const msg = (currentChatMode === 'group')
    ? currentGroupMessages.find(m => m.id === msgId)
    : allMessages.find(m => m.id === msgId);
  if (!msg || !msg.text) { nexaAlert("Cannot edit this message"); return; }
  editingMessageId = msgId;
  const ta = document.getElementById("editText");
  ta.value = msg.text;
  document.getElementById("editModal").classList.add("active");
  // Focus AFTER the open animation settles. Focusing while the modal is still
  // animating makes Android pop the keyboard mid-transition, which fights the
  // layout and reads as a jolt/shake; on a cold WebView the field could also
  // end up visually empty until the next repaint. Defer, then select so the
  // existing text is immediately visible and editable.
  setTimeout(() => {
    try { ta.focus({ preventScroll: true }); ta.setSelectionRange(ta.value.length, ta.value.length); }
    catch (e) { try { ta.focus(); } catch (e2) {} }
  }, 320);
  closeCtxMenu();
}

function closeEditModal() {
  editingMessageId = null;
  document.getElementById("editText").value = "";
  document.getElementById("editModal").classList.remove("active");
}

function saveEditMessage() {
  if (!editingMessageId) return;
  const newText = document.getElementById("editText").value.trim();
  if (!newText) { nexaAlert("Cannot be empty"); return; }
  const id = editingMessageId;
  const isGroup = currentChatMode === 'group' && selectedGroup;
  const local = isGroup
    ? (currentGroupMessages || []).find(m => m.id === id)
    : findLocalMsg(id);
  const prevText = local ? local.text : null;
  const prevEdited = local ? local.edited : false;
  const prevMentions = local && Array.isArray(local.mentions) ? local.mentions : null;
  const prevMentionAll = !!(local && local.mentionAll);

  // Recompute mentions from the edited text BEFORE the optimistic repaint:
  // backspacing the @name out must drop it from the group's denormalized
  // mention set, otherwise the chat-list "@" badge (and the recipient's mention
  // highlight) lingers for a tag that no longer exists. Seed the uid set from
  // the message's current mentions so an untouched @name is preserved
  // (resolveMentionedMembers only keeps uids whose @name still appears).
  let newMentions = null;
  let newMentionAll = false;
  if (isGroup) {
    if (/\B@all\b/i.test(newText)) {
      newMentionAll = true;
      newMentions = (selectedGroup.memberUids || [])
        .filter(u => u && u !== currentUser.uid)
        .map(u => ({ uid: u, name: 'all' }));
    } else {
      pendingMentionUids = new Set((local && Array.isArray(local.mentions) ? local.mentions.map(x => x && x.uid) : []).filter(Boolean));
      newMentions = resolveMentionedMembers(newText);
      pendingMentionUids = new Set();
    }
  }

  // Optimistic: patch locally and repaint IMMEDIATELY, so the bubble (and the
  // chat-list preview) update the instant Save is tapped instead of waiting for
  // the Firestore round-trip. Previously the repaint only ran in the write's
  // .then(), so a slow (or already-satisfied) write made an edit look like it
  // needed the chat re-opened before it showed.
  if (local) {
    local.text = newText;
    local.edited = true;
    if (isGroup) { local.mentions = newMentions; local.mentionAll = newMentionAll; }
    if (isGroup) {
      renderGroupMessageList(currentGroupMessages);
    } else {
      renderMessageList();
      if (selectedUser && (local.createdAt || 0) >= (latestMsgTime[selectedUser.uid] || 0)) {
        latestMsgText[selectedUser.uid] = msgPreviewText(local);
        saveLatestMsgState();
        renderUsers();
      }
    }
  }
  closeEditModal();

  const ref = isGroup
    ? db.collection("groups").doc(selectedGroup.id).collection("messages").doc(id)
    : db.collection("chats").doc(id);
  const updatePayload = isGroup
    ? { text: newText, edited: true, editedAt: Date.now(), mentions: newMentions, mentionAll: newMentionAll }
    : { text: newText, edited: true, editedAt: Date.now() };
  ref.update(updatePayload)
    .then(() => {
      // If the edited message is the newest, the group preview must reflect
      // the new text too (it was showing the old text).
      if (isGroup && selectedGroup && local
          && (local.createdAt || 0) >= (selectedGroup.lastMessageTime || 0)) {
        updateGroupPreview(selectedGroup.id, groupMsgSnippet(local), local.senderName || '', '', mentionUidsOf(local), local.createdAt || 0);
      }
    })
    .catch(e => {
      // Roll the optimistic patch back so the UI matches the rejected write.
      if (local) {
        local.text = prevText;
        local.edited = prevEdited;
        if (isGroup) { local.mentions = prevMentions; local.mentionAll = prevMentionAll; }
        if (isGroup) {
          renderGroupMessageList(currentGroupMessages);
        } else {
          renderMessageList();
          if (selectedUser && typeof prevText === "string") {
            latestMsgText[selectedUser.uid] = msgPreviewText(local);
            saveLatestMsgState();
            renderUsers();
          }
        }
      }
      nexaAlert("Error: " + e.message);
    });
}

function showCtxMenu(e, id, msg) {
  // The id is interpolated into a dozen inline handlers below; a crafted doc id
  // must not be able to break out of them.
  id = safeId(id);
  const menu = document.getElementById("ctxMenu");
  const fromMe = (msg.from || msg.senderUid) === currentUser.uid;
  const isGroup = currentChatMode === 'group';
  const moreItems = [];
  if (isGroup && fromMe) {
    moreItems.push(`<div class="ctx-item" onclick="showGroupMsgSeenBy('${id}')"><i data-lucide="eye" style="width: 15px; height: 15px;"></i> Seen by</div>`);
  }
  if (isGroup) {
    moreItems.push(`<div class="ctx-item" onclick="pinGroupMsg('${id}')"><i data-lucide="pin" style="width: 15px; height: 15px;"></i> Pin</div>`);
  }
  if (fromMe && msg.text) {
    moreItems.push(`<div class="ctx-item" onclick="startEdit('${id}')"><i data-lucide="pencil" style="width: 15px; height: 15px;"></i> Edit</div>`);
  }
  if (fromMe) {
    moreItems.push(`<div class="ctx-item danger" onclick="${isGroup ? `deleteGroupMsg('${id}')` : `deleteMsg('${id}')`}"><i data-lucide="trash-2" style="width: 15px; height: 15px;"></i> Delete</div>`);
  }

  menu.innerHTML = `
    <div class="ctx-reaction-bar">
      <button class="ctx-emoji-btn" onclick="${isGroup ? `toggleGroupMsgReact('${id}', '❤')` : `addQuickReact('${id}', '❤')`}">❤</button>
      <button class="ctx-emoji-btn" onclick="${isGroup ? `toggleGroupMsgReact('${id}', '😂')` : `addQuickReact('${id}', '😂')`}">😂</button>
      <button class="ctx-emoji-btn" onclick="${isGroup ? `toggleGroupMsgReact('${id}', '😮')` : `addQuickReact('${id}', '😮')`}">😮</button>
      <button class="ctx-emoji-btn" onclick="${isGroup ? `toggleGroupMsgReact('${id}', '😢')` : `addQuickReact('${id}', '😢')`}">😢</button>
      <button class="ctx-emoji-btn" onclick="${isGroup ? `toggleGroupMsgReact('${id}', '🙏')` : `addQuickReact('${id}', '🙏')`}">🙏</button>
      <button class="ctx-emoji-btn" onclick="${isGroup ? `toggleGroupMsgReact('${id}', '👍')` : `addQuickReact('${id}', '👍')`}">👍</button>
      <button class="ctx-emoji-btn" onclick="${isGroup ? `toggleGroupMsgReact('${id}', '🔥')` : `addQuickReact('${id}', '🔥')`}">🔥</button>
    </div>
    <div class="ctx-divider"></div>
    <div class="ctx-item" onclick="replyMsg('${id}')"><i data-lucide="corner-up-left" style="width: 15px; height: 15px;"></i> Reply</div>
    ${msg.text ? `<div class="ctx-item" onclick="copyMsg('${id}')"><i data-lucide="copy" style="width: 15px; height: 15px;"></i> Copy</div>` : ''}
    ${moreItems.length ? `
      <div class="ctx-item ctx-more-toggle" onclick="toggleCtxMore(event)">
        <i data-lucide="ellipsis" style="width: 15px; height: 15px;"></i>
        <span>More</span>
        <i data-lucide="chevron-right" class="ctx-more-chev" style="width: 14px; height: 14px; margin-left: auto;"></i>
      </div>
      <div class="ctx-more-panel" id="ctxMorePanel" style="display:none;">
        ${moreItems.join('')}
      </div>
    ` : ''}
  `;
  menu._lastEvent = e;
  menu.classList.add("active");
  if (window.lucide) {
    try { lucide.createIcons({ root: menu }); } catch (err) { lucide.createIcons(); }
  }
  positionCtxMenu(menu, e);
  setTimeout(() => document.addEventListener("click", closeCtxMenu, { once: true }), 0);
}

function toggleCtxMore(ev) {
  if (ev) ev.stopPropagation();
  const menu = document.getElementById("ctxMenu");
  const panel = document.getElementById("ctxMorePanel");
  const btn = ev && ev.currentTarget;
  if (!menu || !panel) return;
  const open = panel.style.display === "none";
  panel.style.display = open ? "block" : "none";
  if (btn) btn.classList.toggle("open", open);
  if (menu._lastEvent) positionCtxMenu(menu, menu._lastEvent);
}

// Show who in the group has viewed/seen a message (based on member.lastSeenAt,
// stamped once when a member opens the group — zero extra per-message reads).
async function showGroupMsgSeenBy(msgId) {
  closeCtxMenu();
  if (!selectedGroup) return;
  const msg = (currentGroupMessages || []).find(m => m.id === msgId);
  if (!msg) return;
  const msgTime = Number(msg.createdAt) || 0;
  let overlay = document.getElementById('nexaSimpleListModal');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'nexaSimpleListModal';
    overlay.className = 'nx-sl-overlay';
    overlay.onclick = (e) => { if (e.target === overlay) overlay.classList.remove('active'); };
    overlay.innerHTML = `<div class="nx-sl-card" role="dialog">
      <div class="nx-sl-head"><div class="nx-sl-title" id="nxSlTitle">Info</div><button type="button" class="nx-sl-close" onclick="document.getElementById('nexaSimpleListModal').classList.remove('active')">×</button></div>
      <div class="nx-sl-body" id="nxSlBody"></div>
    </div>`;
    document.body.appendChild(overlay);
  }
  const titleEl = document.getElementById('nxSlTitle');
  const bodyEl = document.getElementById('nxSlBody');
  if (titleEl) titleEl.textContent = 'Seen by';
  if (bodyEl) bodyEl.innerHTML = '<div class="nx-sl-empty">Loading…</div>';
  overlay.classList.add('active');
  try {
    const snap = await db.collection('groups').doc(selectedGroup.id).collection('members').get();
    const seen = [];
    snap.forEach(d => {
      const data = d.data() || {};
      if (d.id === currentUser.uid) return;
      if ((Number(data.lastSeenAt) || 0) >= msgTime && msgTime > 0) {
        const u = (allUsersData || []).find(x => x && x.uid === d.id) || {};
        seen.push({
          uid: d.id,
          name: u.displayName || u.name || data.displayName || 'Member',
          photo: u.photo || data.photo || 'https://i.imgur.com/HeIi0wU.png',
          at: Number(data.lastSeenAt) || 0
        });
      }
    });
    seen.sort((a, b) => b.at - a.at);
    if (!seen.length) {
      bodyEl.innerHTML = '<div class="nx-sl-empty">No one has seen this message yet.</div>';
      return;
    }
    bodyEl.innerHTML = seen.map(p => `
      <div class="nx-sl-row">
        <img src="${safeMediaUrl(p.photo)}" onerror="this.src='https://i.imgur.com/HeIi0wU.png'" alt="">
        <div class="nx-sl-info">
          <div class="nx-sl-name">${escapeHtml(p.name)}</div>
          <div class="nx-sl-sub">Seen ${escapeHtml(new Date(p.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))}</div>
        </div>
      </div>
    `).join('');
  } catch (err) {
    bodyEl.innerHTML = '<div class="nx-sl-empty">Could not load seen status right now.</div>';
  }
}

/* Place the long-press menu so it is fully on screen.
   The old code clamped with two hardcoded guesses (innerWidth - 220,
   innerHeight - 240/280) while the real menu is ~240x287 in a group chat with
   every item present. Those numbers were smaller than the menu, so at the
   right/bottom edge the menu ran off the screen and the last rows (Delete,
   Edit) were unreachable. Measure the real box AFTER it is displayed, then
   clamp both axes; when there is no room below the finger, open upwards.
   visualViewport is used when present so a raised mobile keyboard shrinks the
   usable area instead of the menu hiding behind it. */
function positionCtxMenu(menu, e) {
  if (!menu) return;
  const vv = window.visualViewport;
  const vw = vv ? vv.width : window.innerWidth;
  const vh = vv ? vv.height : window.innerHeight;
  const ox = vv ? vv.offsetLeft : 0;
  const oy = vv ? vv.offsetTop : 0;
  const M = 8;
  const w = menu.offsetWidth;
  const h = menu.offsetHeight;
  const px = e.clientX, py = e.clientY;

  // Horizontal: keep the whole box inside the visible area.
  let left = px;
  if (left + w > ox + vw - M) left = ox + vw - M - w;
  if (left < ox + M) left = ox + M;

  // Vertical: below the finger if it fits, otherwise above it, otherwise the
  // tallest position that still fits (the menu scrolls if it cannot).
  let top = py;
  if (top + h > oy + vh - M) {
    const above = py - h;
    top = above >= oy + M ? above : Math.max(oy + M, oy + vh - M - h);
  }
  if (top < oy + M) top = oy + M;

  menu.style.left = Math.round(left) + "px";
  menu.style.top = Math.round(top) + "px";
}

function closeCtxMenu() {
  document.getElementById("ctxMenu").classList.remove("active");
}

function copyMsg(id) {
  const msg = (currentChatMode === 'group')
    ? (currentGroupMessages.find(m => m.id === id))
    : (allMessages.find(m => m.id === id));
  if (msg && msg.text) {
    navigator.clipboard.writeText(msg.text);
    showNotifToast("✓ Copied", "success");
  }
  closeCtxMenu();
}

async function deleteGroupMsg(id) {
  if (!selectedGroup) return;
  if (await nexaConfirm("This message will be removed for everyone in the group.", { title: "Delete message?", okLabel: "Delete", danger: true })) {
    // Optimistic: drop it locally and repaint now; the group listener
    // reconciles from Firestore on the next snapshot.
    const i = currentGroupMessages.findIndex(m => m.id === id);
    if (i > -1) {
      currentGroupMessages.splice(i, 1);
      renderGroupMessageList(currentGroupMessages);
    }
    const _gid = selectedGroup.id;
    db.collection("groups").doc(_gid).collection("messages").doc(id).delete()
      .then(() => refreshGroupPreviewAfterDelete(_gid))
      .catch(e => console.error("deleteGroupMsg error:", e));
  }
  closeCtxMenu();
}

async function toggleGroupMsgReact(msgId, emoji) {
  closeCtxMenu();
  if (!selectedGroup || !currentUser) return;
  const msg = currentGroupMessages.find(m => m.id === msgId);
  if (!msg) return;

  const r = { ...(msg.reactions || {}) };
  r[emoji] = r[emoji] ? [...r[emoji]] : [];
  const i = r[emoji].indexOf(currentUser.uid);

  if (i > -1) {
    r[emoji].splice(i, 1);
    if (!r[emoji].length) delete r[emoji];
  } else {
    r[emoji].push(currentUser.uid);
  }

  msg.reactions = r;
  // Instant in-place feedback — no full re-render, so the list doesn't jump
  // and the tap feels immediate. The Firestore snapshot reconciles later.
  const msgEl = document.querySelector(`.msg[data-msg-id="${msgId}"]`);
  updateMsgReactionsInPlace(msgEl, msgId, r);

  try {
    await db.collection("groups").doc(selectedGroup.id).collection("messages").doc(msgId).update({ reactions: r });
  } catch (err) {
    console.error("Error updating group reaction:", err);
  }
}

// Drop a message id from every internal array and repaint. Used for optimistic
// delete so the bubble vanishes the instant the user confirms, instead of
// waiting for the Firestore snapshot to arrive (which left the message on
// screen until the chat was re-opened).
function purgeLocalMsg(id) {
  [_msgsA, _msgsB, _olderMsgsA, _olderMsgsB].forEach(arr => {
    const i = arr.findIndex(m => m.id === id);
    if (i > -1) arr.splice(i, 1);
  });
  const el = document.querySelector(`.msg[data-msg-id="${CSS.escape(id)}"]`);
  if (el) el.remove();
}

async function deleteMsg(id) {
  if (await nexaConfirm("This message will be removed for everyone in this chat.", { title: "Delete message?", okLabel: "Delete", danger: true })) {
    purgeLocalMsg(id);
    renderMessageList();
    db.collection("chats").doc(id).delete()
      .catch(e => console.error("deleteMsg error:", e));
  }
  closeCtxMenu();
}

function addQuickReact(msgId, emoji) {
  toggleReact(msgId, emoji);
  closeCtxMenu();
}

async function toggleReact(msgId, emoji) {
  if (!currentUser) return;
  if (currentChatMode === 'group') {
    await toggleGroupMsgReact(msgId, emoji);
    return;
  }
  const msg = allMessages.find(m => m.id === msgId);
  if (!msg) return;

  const r = { ...(msg.reactions || {}) };
  r[emoji] = r[emoji] ? [...r[emoji]] : [];
  const i = r[emoji].indexOf(currentUser.uid);
  const wasAdded = (i === -1);

  if (i > -1) {
    r[emoji].splice(i, 1);
    if (!r[emoji].length) delete r[emoji];
  } else {
    r[emoji].push(currentUser.uid);
  }

  // Optimistic UI update across all internal message arrays
  msg.reactions = r;
  const msgInA = _msgsA.find(m => m.id === msgId);
  if (msgInA) msgInA.reactions = r;
  const msgInB = _msgsB.find(m => m.id === msgId);
  if (msgInB) msgInB.reactions = r;

  renderMessageList();

  try {
    await db.collection("chats").doc(msgId).update({ reactions: r });
  } catch (err) {
    console.error("Error updating reaction:", err);
    showNotifToast("Error updating reaction: " + err.message, "error");
  }

  // Send push notification if reaction was added and message is from another user
  if (wasAdded && notificationSettings.reactions && msg.from !== currentUser.uid) {
    const myName = (document.getElementById('myName')?.textContent || 'Someone').trim();
    sendPushNotification(
      '🎉 New reaction!',
      `${myName} reacted ${emoji} to your message`,
      msg.from,
      { kind: 'reaction' }
    );
  }
}

window.toggleReact = toggleReact;
window.addQuickReact = addQuickReact;
window.renderMessages = renderMessageList;

// (Auto-save removed: media/files are only saved when the user explicitly
// chooses to — via the image viewer, video player, or the attachment card's
// download action.)


async function scrollToMsg(msgId) {
  let el = document.querySelector(`[data-msg-id="${msgId}"]`);
  // The target may live in unloaded history — page older chunks in until it
  // renders (or history is exhausted).
  let guard = 0;
  while (!el && selectedUser && msgPagingHasMore() && !msgPaging.loading && guard < 60) {
    guard++;
    await loadOlderMessages();
    el = document.querySelector(`[data-msg-id="${msgId}"]`);
  }
  if (!el) return;
  flashMsgEl(el);
}

// Group threads render the whole loaded history at once (no paged window), so
// jumping to a quoted message is a straight DOM lookup + highlight.
function scrollToGroupMsg(msgId) {
  const el = document.querySelector(`[data-msg-id="${msgId}"]`);
  if (!el) return;
  flashMsgEl(el);
}

// WhatsApp-style jump highlight: scroll the target to the middle and flash it
// so the eye lands on the right bubble.
function flashMsgEl(el) {
  el.scrollIntoView({ behavior: "smooth", block: "center" });
  el.style.outline = "2px solid var(--cyan)";
  el.style.borderRadius = "14px";
  setTimeout(() => {
    el.style.outline = "";
    el.style.borderRadius = "";
  }, 1500);
}

/* =========================================================================
   FILE UPLOAD
   ========================================================================= */
// Uploads to Cloudinary. Optional onProgress(percent 0..100, loaded, total)
// lets callers drive a real progress bar (XHR exposes upload progress events;
// fetch does not). All other callers pass no callback and behave as before.
// Cloudinary's free tier BLOCKS DELIVERY of certain extensions with HTTP 401
// ("Untrusted File Access") even though the UPLOAD itself succeeds and hands
// back a URL. A chat then shows a file card whose download can never work —
// it reads as "check your connection" while the network is fine. Uploading
// those as `<name>.dat` stores them as an opaque blob that delivers normally;
// the real name still travels on the message, so nothing visible changes.
// Anything not on the allow-list is stored opaquely rather than guessed at,
// because a blocked extension is indistinguishable from a working one at
// upload time.
const NEXA_SAFE_UPLOAD_EXT = /\.(jpe?g|png|gif|webp|bmp|heic|heif|avif|tiff?|svg|mp4|m4v|mov|webm|mkv|avi|mp3|wav|m4a|aac|ogg|oga|opus|flac|amr|docx?|xlsx?|pptx?|odt|ods|odp|epub|jar|txt|csv|json|xml|html?|js|css|py|sql|md|log|srt|vtt|ics|ya?ml)$/i;

function nexaUploadName(file) {
  const name = String((file && file.name) || "file");
  if (NEXA_SAFE_UPLOAD_EXT.test(name)) return name;
  const dot = name.lastIndexOf(".");
  const base = dot > 0 ? name.slice(0, dot) : name;
  return base + ".dat";
}

// Sleek global floating upload progress bar — automatically shown whenever
// any uploadFile() call runs without its own custom progress ring (files,
// images, videos, profile pic, cover photo, avatars, stickers, GIFs).
let _nexaUploadBarTimer = null;
function _ensureUploadBar() {
  let el = document.getElementById("nexaGlobalUploadBar");
  if (el) return el;
  el = document.createElement("div");
  el.id = "nexaGlobalUploadBar";
  el.className = "nx-upbar";
  el.setAttribute("role", "status");
  el.setAttribute("aria-live", "polite");
  el.innerHTML =
    '<div class="nx-upbar-top">' +
      '<span class="nx-upbar-label" id="nxUpBarLabel">Uploading…</span>' +
      '<span class="nx-upbar-pct" id="nxUpBarPct">0%</span>' +
    '</div>' +
    '<div class="nx-upbar-track"><div class="nx-upbar-fill" id="nxUpBarFill"></div></div>';
  document.body.appendChild(el);
  return el;
}
function _setGlobalUploadProgress(pct, label, state) {
  const el = _ensureUploadBar();
  const lbl = document.getElementById("nxUpBarLabel");
  const pctEl = document.getElementById("nxUpBarPct");
  const fill = document.getElementById("nxUpBarFill");
  clearTimeout(_nexaUploadBarTimer);
  el.classList.remove("done", "error");
  if (state === "done") el.classList.add("done");
  if (state === "error") el.classList.add("error");
  const p = Math.max(0, Math.min(100, Math.round(pct || 0)));
  if (lbl && label) lbl.textContent = label;
  if (pctEl) pctEl.textContent = state === "error" ? "!" : (p + "%");
  if (fill) fill.style.width = (state === "error" ? 100 : p) + "%";
  el.classList.add("show");
  if (state === "done" || state === "error") {
    _nexaUploadBarTimer = setTimeout(() => {
      el.classList.remove("show", "done", "error");
      if (fill) fill.style.width = "0%";
    }, state === "error" ? 2600 : 1200);
  }
}

function uploadFile(file, onProgress, opts) {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    const uploadName = nexaUploadName(file);
    const shortName = String((file && file.name) || "file").slice(0, 26);
    const useGlobalBar = typeof onProgress !== "function" && !(opts && opts.noBar);
    if (useGlobalBar) _setGlobalUploadProgress(2, "Uploading " + shortName + "…");

    form.append("file", file, uploadName);
    form.append("upload_preset", UPLOAD_PRESET);
    // `auto` sniffs the CONTENT and routes a PDF to /image/upload regardless of
    // its extension, where PDF delivery is blocked — so the rename alone is not
    // enough. An opaque upload has to be pinned to /raw/upload. Renamed files
    // are always opaque, so the endpoint follows from the same decision.
    const endpoint = uploadName !== file.name ? "raw" : "auto";
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `https://api.cloudinary.com/v1_1/${CLOUD_NAME}/${endpoint}/upload`);
    xhr.upload.onprogress = (e) => {
      if (!e.lengthComputable) return;
      const pct = Math.min(99, (e.loaded / e.total) * 100);
      if (useGlobalBar) _setGlobalUploadProgress(pct, "Uploading " + shortName + "…");
      else onProgress(pct, e.loaded, e.total);
    };
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch (_) {}
      if (xhr.status < 200 || xhr.status >= 300) {
        const msg = (data.error && data.error.message) || ("Upload failed (HTTP " + xhr.status + ")");
        if (useGlobalBar) _setGlobalUploadProgress(100, msg, "error");
        reject(new Error(msg));
        return;
      }
      if (!data.secure_url) {
        if (useGlobalBar) _setGlobalUploadProgress(100, "No URL returned from server", "error");
        reject(new Error("No URL returned from server"));
        return;
      }
      if (useGlobalBar) _setGlobalUploadProgress(100, "Uploaded!", "done");
      resolve(data.secure_url);
    };
    xhr.onerror = () => {
      if (useGlobalBar) _setGlobalUploadProgress(100, "Network error during upload", "error");
      reject(new Error("Network error during upload"));
    };
    xhr.onabort = () => {
      if (useGlobalBar) _setGlobalUploadProgress(100, "Upload cancelled", "error");
      reject(new Error("Upload cancelled"));
    };
    xhr.send(form);
  });
}

function pickImage() {
  if (!selectedUser) { nexaAlert("Select a user first"); return; }
  document.getElementById("img").click();
}

// WhatsApp-style: the media button lets the user CHOOSE Photo or Video.
function pickMedia() {
  closeAttachMenu();
  if (!selectedUser && !selectedGroup && !selectedChannel) { nexaAlert("Select a conversation first"); return; }
  // If the device supports a combined image+video picker, use one input that
  // accepts both and route by the picked type — simplest, most native feel.
  const inp = document.getElementById("mediaPickerInput") || (() => {
    const i = document.createElement("input");
    i.type = "file";
    i.id = "mediaPickerInput";
    i.hidden = true;
    i.accept = "image/*,video/*";
    i.multiple = true;
    document.body.appendChild(i);
    i.addEventListener("change", e => {
      const picked = Array.from(e.target.files || []);
      e.target.value = "";
      if (!picked.length || (!selectedUser && !selectedGroup && !selectedChannel)) return;
      const media = picked.filter(f => f.type.startsWith("image/") || f.type.startsWith("video/"));
      if (!media.length) { showNotifToast("Please pick a photo or video", "error"); return; }
      if (media.length < picked.length) {
        showNotifToast((picked.length - media.length) + " file(s) skipped \u2014 only photos and videos here.", "info");
      }
      openMediaComposer(media);
    });
    return i;
  })();
  inp.click();
}

function pickFile() {
  closeAttachMenu();
  if (!selectedUser && !selectedGroup && !selectedChannel) { nexaAlert("Select a conversation first"); return; }
  document.getElementById("fileInput").click();
}

document.getElementById("img").addEventListener("change", async e => {
  const picked = Array.from(e.target.files || []);
  e.target.value = "";
  if (!picked.length || !selectedUser) return;
  const images = picked.filter(f => f.type.startsWith("image/"));
  if (!images.length) { showNotifToast("Please pick an image", "error"); return; }
  openMediaComposer(images);
});

document.getElementById("fileInput").addEventListener("change", async e => {
  const picked = Array.from(e.target.files || []);
  e.target.value = "";
  // Documents broadcast to groups/channels too. Gating on selectedUser made the
  // Document button a silent no-op outside a 1:1 chat (no toast, nothing sent).
  if (!picked.length || (!selectedUser && !selectedGroup && !selectedChannel)) return;

  // Always preview before sending — route every file through the composer so
  // the user sees what they're about to send (image, video, or any document).
  // Multiple picks open ONE composer holding the whole batch.
  if (picked.length > 1) {
    openMediaComposer(picked);
  } else if (picked[0].type.startsWith("image/")) {
    openMediaComposer(picked, "image");
  } else if (picked[0].type.startsWith("video/")) {
    openMediaComposer(picked, "video");
  } else {
    openMediaComposer(picked, "file");
  }
});

/* =========================================================================
   MEDIA COMPOSER (caption + view-once + multi-file batch, WhatsApp-style)
   ========================================================================= */
// WhatsApp allows up to 30 photos at once, but it uploads them as a single
// batch with a shared progress bar and a dedicated album viewer. We upload
// sequentially (honest per-file progress) and render each file as its own
// bubble, so 10 keeps the burst readable instead of flooding the thread.
const MC_MAX_FILES = 10;

let mcPendingFiles = [];           // File[] awaiting send
let mcPendingType = "image";       // batch type: image | video | file | mixed
let mcViewOnce = false;            // composer-level view-once toggle
let mcObjectURLs = [];             // preview object URLs, revoked on close

function mcItemType(file) {
  if (!file) return "file";
  const t = file.type || "";
  if (t.startsWith("image/")) return "image";
  if (t.startsWith("video/")) return "video";
  return "file";
}

function mcIsAudio(file) {
  if (!file) return false;
  if ((file.type || "").startsWith("audio/")) return true;
  return /\.(mp3|wav|ogg|m4a|aac|flac|opus|amr|oga)$/i.test(file.name || "");
}

function mcBatchType(files) {
  if (!files || !files.length) return "file";
  const kinds = new Set(files.map(mcItemType));
  return kinds.size > 1 ? "mixed" : mcItemType(files[0]);
}

// View-once is inherently ONE ephemeral item — batching it would hide several
// files behind a single "opened" flag. So it stays single image/video only.
function mcViewOnceAllowed() {
  if (mcPendingFiles.length !== 1) return false;
  const k = mcItemType(mcPendingFiles[0]);
  return k === "image" || k === "video";
}

function mcBatchLabel() {
  const n = mcPendingFiles.length;
  if (n === 1) {
    const k = mcItemType(mcPendingFiles[0]);
    if (k === "image") return "Send photo";
    if (k === "video") return "Send video";
    return mcIsAudio(mcPendingFiles[0]) ? "Send audio" : "Send file";
  }
  const kinds = new Set(mcPendingFiles.map(mcItemType));
  let noun = "items";
  if (kinds.size === 1) {
    const only = mcItemType(mcPendingFiles[0]);
    noun = only === "image" ? "photos" : only === "video" ? "videos" : "files";
  }
  return "Send " + n + " " + noun;
}

function mcRevokeObjectURLs() {
  mcObjectURLs.forEach(u => { try { if (u) URL.revokeObjectURL(u); } catch (e) {} });
  mcObjectURLs = [];
}

function openMediaComposer(files, typeHint) {
  const list = (Array.isArray(files) ? files : [files]).filter(Boolean);
  if (!list.length) return;

  const accepted = list.slice(0, MC_MAX_FILES);
  const dropped = list.length - accepted.length;
  if (dropped > 0) {
    showNotifToast("You can send up to " + MC_MAX_FILES + " files at a time — " + dropped + " not added.", "info");
  }

  mcRevokeObjectURLs();
  mcPendingFiles = accepted;
  // A hint only applies to a lone file; a batch derives its own type per item.
  mcPendingType = (accepted.length === 1 && typeHint) ? typeHint : mcBatchType(accepted);
  mcViewOnce = false;
  mcObjectURLs = accepted.map(f => {
    try { return URL.createObjectURL(f); } catch (e) { return ""; }
  });

  document.getElementById("mcCaption").value = "";
  renderMediaComposerPreview();
  updateMediaComposerChrome();
  document.getElementById("mediaComposer").classList.add("active");
  if (window.lucide) lucide.createIcons();
}

function renderMediaComposerPreview() {
  const preview = document.getElementById("mcPreview");
  if (!preview) return;
  preview.innerHTML = "";

  if (mcPendingFiles.length === 1) {
    const file = mcPendingFiles[0];
    const url = mcObjectURLs[0];
    const type = mcItemType(file);
    if (type === "image") {
      preview.innerHTML = `<img src="${url}" alt="preview">`;
    } else if (type === "video") {
      preview.innerHTML = `<video src="${url}" controls playsinline></video>`;
    } else {
      const isVideo = (file.type || "").startsWith("video/");
      const playerHtml = mcIsAudio(file)
        ? `<audio src="${url}" controls style="width:100%;max-width:320px;"></audio>`
        : isVideo
          ? `<video src="${url}" controls playsinline style="max-width:100%;max-height:46vh;border-radius:12px;"></video>`
          : "";
      preview.innerHTML = `
      <div class="mc-file-preview">
        <div class="mc-file-icon">${fileIconFor(file.name)}</div>
        <div class="mc-file-name">${escapeHtml(file.name)}</div>
        <div class="mc-file-size">${formatFileSize(file.size)}</div>
        ${playerHtml}
      </div>`;
    }
    return;
  }

  const grid = document.createElement("div");
  grid.className = "mc-grid";
  mcPendingFiles.forEach((file, i) => {
    const tile = document.createElement("div");
    tile.className = "mc-tile";
    const type = mcItemType(file);
    const url = mcObjectURLs[i];
    if (type === "image" && url) {
      const img = document.createElement("img");
      img.src = url;
      img.alt = "";
      img.draggable = false;
      tile.appendChild(img);
    } else if (type === "video" && url) {
      const vid = document.createElement("video");
      vid.src = url;
      vid.muted = true;
      vid.playsInline = true;
      vid.preload = "metadata";
      tile.appendChild(vid);
      const badge = document.createElement("div");
      badge.className = "mc-tile-play";
      badge.textContent = "▶";
      tile.appendChild(badge);
    } else {
      tile.classList.add("mc-tile-file");
      const icon = document.createElement("div");
      icon.className = "mc-tile-icon";
      icon.textContent = mcIsAudio(file) ? "🎵" : fileIconFor(file.name);
      const name = document.createElement("div");
      name.className = "mc-tile-name";
      name.textContent = file.name || "file";
      tile.appendChild(icon);
      tile.appendChild(name);
    }

    const rm = document.createElement("button");
    rm.className = "mc-tile-remove";
    rm.type = "button";
    rm.title = "Remove";
    rm.textContent = "×";
    rm.onclick = (e) => { e.stopPropagation(); removeMcFile(i); };
    tile.appendChild(rm);

    grid.appendChild(tile);
  });
  preview.appendChild(grid);
}

function removeMcFile(idx) {
  if (idx < 0 || idx >= mcPendingFiles.length) return;
  if (mcObjectURLs[idx]) { try { URL.revokeObjectURL(mcObjectURLs[idx]); } catch (e) {} }
  mcPendingFiles.splice(idx, 1);
  mcObjectURLs.splice(idx, 1);
  if (!mcPendingFiles.length) { closeMediaComposer(); return; }
  mcPendingType = mcBatchType(mcPendingFiles);
  if (!mcViewOnceAllowed()) mcViewOnce = false;
  renderMediaComposerPreview();
  updateMediaComposerChrome();
}

function updateMediaComposerChrome() {
  const title = document.getElementById("mcTitle");
  if (title) title.textContent = mcBatchLabel();

  const voBtn = document.getElementById("mcVOToggle");
  if (!voBtn) return;
  const allowed = mcViewOnceAllowed();
  voBtn.style.display = allowed ? "" : "none";
  if (!allowed) {
    mcViewOnce = false;
    voBtn.classList.remove("active");
  }
}

function toggleMcViewOnce() {
  if (!mcViewOnceAllowed()) return;
  mcViewOnce = !mcViewOnce;
  document.getElementById("mcVOToggle").classList.toggle("active", mcViewOnce);
}

function cancelMediaComposer() {
  closeMediaComposer();
}

function closeMediaComposer() {
  document.getElementById("mediaComposer").classList.remove("active");
  mcRevokeObjectURLs();
  mcPendingFiles = [];
  mcViewOnce = false;
}

// Deliver ONE composer item. `opts` lets the batch control notification
// fan-out: every item is a separate message (separate bubble), but a batch
// must produce a SINGLE notification or the recipient gets pinged N times.
async function mcDeliver(extras, opts) {
  opts = opts || {};
  if (currentChatMode === 'group') {
    await sendGroupMessageWithExtras(extras, {
      suppressPush: !!opts.suppressPush,
      suppressPreview: !!opts.suppressPreview,
      pushSnippet: opts.pushSnippet
    });
  } else if (currentChatMode === 'channel') {
    await sendChannelPostWithExtras(extras);
  } else {
    const outMsg = baseMsg(extras);
    await db.collection("chats").add(outMsg);
    if (!opts.suppressPush) {
      notifyPeerOfMessage(outMsg, opts.pushSnippet ? { previewText: opts.pushSnippet } : null);
    }
    clearReply();
  }
}

async function sendMediaComposer() {
  if (!mcPendingFiles.length || (!selectedUser && !selectedGroup && !selectedChannel)) return;
  if (currentChatMode === 'direct' && selectedUser && !isSelfChat() && blockedUsers[selectedUser.uid]) {
    showNotifToast("You blocked this contact. Unblock them to send media.", "error");
    return;
  }
  const caption = document.getElementById("mcCaption").value.trim();
  const btn = document.querySelector("#mediaComposer .mc-send-btn");
  if (btn) btn.disabled = true;

  const files = mcPendingFiles.slice();
  const total = files.length;
  const batchId = "mb_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8);
  const batchPreview = total + (total === 1 ? " attachment" : " attachments");
  let sent = 0;
  const failedIdx = new Set();
  let lastErrorMsg = "";
  let hadDeliverError = false;

  try {
    for (let i = 0; i < total; i++) {
      const file = files[i];
      const type = mcItemType(file);
      const isFile = type === "file";
      const progress = total > 1 ? " (" + (i + 1) + "/" + total + ")" : "";
      showNotifToast(
        (type === "image" ? "📷 Uploading image"
          : type === "video" ? "🎥 Uploading video"
          : "📎 Uploading file") + progress + "...",
        "info"
      );

      let url;
      try {
        url = await uploadFile(file);
      } catch (err) {
        console.error(err);
        lastErrorMsg = (err && err.message) ? String(err.message) : "";
        failedIdx.add(i);
        continue;
      }
      if (!url) { failedIdx.add(i); continue; }

      let extras;
      if (isFile) {
        extras = { fileUrl: url, fileName: file.name, fileSize: file.size };
        // The caption describes the batch, so it rides on the FIRST item only —
        // repeating it on every bubble would spam the same line N times.
        if (i === 0 && caption) extras.text = caption;
      } else {
        extras = { isViewOnce: mcViewOnce, viewOnceOpened: false };
        if (type === "image") extras.image = url;
        else extras.video = url;
        if (i === 0 && caption) extras.caption = caption;
      }
      if (total > 1) {
        extras.batchId = batchId;
        extras.batchIndex = i;
        extras.batchCount = total;
      }

      const isLast = i === total - 1;
      try {
        await mcDeliver(extras, {
          suppressPush: !isLast,
          suppressPreview: !isLast,
          pushSnippet: total > 1 ? batchPreview : undefined
        });
        sent++;
      } catch (err) {
        console.error(err);
        hadDeliverError = true;
        nexaNoteQuotaError(err);
        const isQuota = err && (err.code === 'resource-exhausted' || /quota|resource-exhausted/i.test(String(err.message || '')));
        lastErrorMsg = isQuota
          ? "Daily database quota reached. Please try again after reset."
          : ((err && err.message) ? String(err.message) : "");
        failedIdx.add(i);
      }
    }

    if (!failedIdx.size) {
      if (total > 1) showNotifToast("✓ Sent " + total + " files!", "success");
      else if (currentChatMode === 'group') showNotifToast("✓ Sent to group!", "success");
      else if (currentChatMode === 'channel') showNotifToast("✓ Broadcasted!", "success");
      else showNotifToast("✓ Sent!", "success");
    } else if (sent > 0) {
      showNotifToast("Sent " + sent + " of " + total + ". The rest failed to upload.", "error");
    } else if (hadDeliverError && lastErrorMsg) {
      showNotifToast(lastErrorMsg, "error");
    } else if (lastErrorMsg) {
      showNotifToast("Upload failed: " + lastErrorMsg, "error");
    } else {
      showNotifToast("Upload failed. Check your connection and try again.", "error");
    }
  } finally {
    if (btn) btn.disabled = false;
    if (failedIdx.size) {
      // Keep ONLY the failures in the composer so a retry is one tap. Anything
      // already sent must not be re-sent.
      const survivors = [...failedIdx].sort((a, b) => a - b).map(i => files[i]);
      mcRevokeObjectURLs();
      mcPendingFiles = survivors;
      mcObjectURLs = survivors.map(f => {
        try { return URL.createObjectURL(f); } catch (e) { return ""; }
      });
      mcPendingType = mcBatchType(survivors);
      if (!mcViewOnceAllowed()) mcViewOnce = false;
      // The caption already went out with the first message if any succeeded.
      if (sent > 0) {
        const capEl = document.getElementById("mcCaption");
        if (capEl) capEl.value = "";
      }
      renderMediaComposerPreview();
      updateMediaComposerChrome();
    } else {
      closeMediaComposer();
    }
  }
}
/* =========================================================================
   SENDING MESSAGES
   ========================================================================= */
function handleKeyPress(e) {
  if (e.key !== "Enter") return;
  // On laptop/desktop (no coarse pointer / no touch), plain Enter sends and
  // Shift+Enter inserts a newline — like WhatsApp Web. On touch devices we
  // leave Enter as a newline (mobile keyboards rely on it) and the user sends
  // via the send button.
  const isTouch = (navigator.maxTouchPoints || 0) > 0 && window.matchMedia("(pointer: coarse)").matches;
  const wantsEnterToSend = (typeof enterToSendPref === 'boolean') ? enterToSendPref : !isTouch;
  if (!e.shiftKey && wantsEnterToSend) {
    e.preventDefault();
    handleComposerSend();
  }
}

function updatePollButtonVisibility() {
  const pollBtn = document.getElementById("pollBtn");
  if (!pollBtn) return;
  // Polls are supported in groups (submitPoll -> sendGroupMessageWithExtras)
  // AND channels (submitPoll -> sendChannelPostWithExtras); the row is hidden
  // in direct chat / anywhere else.
  const pollableChat = (currentChatMode === 'channel' && !!selectedChannel)
                    || (currentChatMode === 'group' && !!selectedGroup);
  pollBtn.style.display = pollableChat ? 'flex' : 'none';
}

// The composer keeps the mic permanently visible (voice is the one action that
// never hides). Everything else lives behind the "+" attach menu, so this only
// refreshes that menu's stateful rows.
function toggleActionButtons() {
  updatePollButtonVisibility();
  const check = document.getElementById("viewOnceCheck");
  if (check) check.style.display = isViewOnceActive ? 'flex' : 'none';
}

/* ── Composer attach (+) menu ─────────────────────────────────────────────── */

function toggleAttachMenu(e) {
  if (e) e.stopPropagation();
  const menu = document.getElementById("attachMenu");
  const btn = document.getElementById("attachToggleBtn");
  if (!menu) return;
  const open = menu.style.display !== "none";
  if (open) {
    closeAttachMenu();
  } else {
    menu.style.display = "block";
    if (btn) btn.classList.add("active");
    updatePollButtonVisibility();
    toggleActionButtons();
    if (window.lucide) lucide.createIcons();
  }
}

function closeAttachMenu() {
  const menu = document.getElementById("attachMenu");
  const btn = document.getElementById("attachToggleBtn");
  if (menu) menu.style.display = "none";
  if (btn) btn.classList.remove("active");
}

function handleAttachMenuOutsideClick(e) {
  const menu = document.getElementById("attachMenu");
  if (!menu || menu.style.display === "none") return;
  if (menu.contains(e.target)) return;
  if (e.target.closest && e.target.closest("#attachToggleBtn")) return;
  closeAttachMenu();
}

document.addEventListener("click", handleAttachMenuOutsideClick);
document.addEventListener("keydown", e => {
  if (e.key === "Escape") closeAttachMenu();
});

// Voice-note send is the composer's send button while a clip is held; the
// "+" menu closes before any picker opens so it never floats over a dialog.
async function handleComposerSend() {
  if (isRecording) { await commitAndSendVoice(); return; }
  if (pendingVoiceBlob) { await sendVoice(); return; }
  sendMessage();
}

async function sendMessage() {
  if (currentChatMode === 'group') {
    await sendGroupMessage();
    return;
  }
  if (currentChatMode === 'channel') {
    await sendChannelPost();
    return;
  }
  if (!selectedUser) { nexaAlert("Select a user first"); return; }
  if (!isSelfChat() && blockedUsers[selectedUser.uid]) {
    showNotifToast("You blocked this contact. Unblock them to send messages.", "error");
    return;
  }
  if (deletedChats[selectedUser.uid]) {
    delete deletedChats[selectedUser.uid];
    saveDeletedChats();
  }
  const text = document.getElementById("text").value.trim();
  if (!text) return;
  document.getElementById("text").value = "";
  const ta = document.getElementById("text");
  autoGrowComposer(ta);
  toggleActionButtons();

  const extras = { text };
  if (messageRepliedTo) {
    extras.replyTo = messageRepliedTo.id;
    // Denormalize the quoted message so the reply preview renders on BOTH
    // sides (sender + receiver) even when the original isn't loaded in the
    // viewer's allMessages (e.g. older/lazily-loaded messages).
    extras.replyToText = messageRepliedTo.text || (messageRepliedTo.image ? "(Photo)" : messageRepliedTo.video ? "(Video)" : messageRepliedTo.audio ? "(Voice note)" : "(message)");
    extras.replyToFrom = messageRepliedTo.from || null;
  }
  const tempMsgObj = baseMsg(extras);
  tempMsgObj.id = "temp_" + Date.now() + "_" + Math.random().toString(36).substr(2, 5);

  const _hadChatBefore = latestMsgTime[selectedUser.uid] > 0;
  latestMsgTime[selectedUser.uid] = Date.now();
  latestMsgText[selectedUser.uid] = text;
  saveLatestMsgState();
  renderUsers();

  // Optimistic UI push for 0ms delay feedback
  _msgsA.push(tempMsgObj);
  renderMessageList();
  clearReply();

  // Premium touch: the send button does a quick "sent" pulse.
  pulseSendButton();

  // Scroll fully to the latest message so the just-sent bubble is in view.
  scrollMessagesToBottom();

  try {
    const outMsg = baseMsg(extras);
    await db.collection("chats").add(outMsg);
    notifyPeerOfMessage(outMsg);
    const idx = _msgsA.findIndex(m => m.id === tempMsgObj.id);
    if (idx > -1) _msgsA.splice(idx, 1);

    // The push for this message was sent above by notifyPeerOfMessage(). The
    // backend's `chats` listener SKIPS docs that carry a messageId, so it will
    // not send a second one.
    if (isSelfChat()) {
      // Self-chat: mark our own message read immediately (single ticks → double).
      try {
        const lastDoc = await db.collection("chats")
          .where("from", "==", currentUser.uid)
          .where("to", "==", currentUser.uid)
          .orderBy("createdAt", "desc").limit(1).get();
        if (!lastDoc.empty) {
          await db.collection("chats").doc(lastDoc.docs[0].id).update({ read: true, readAt: Date.now() });
        }
      } catch (e) {}
    }
  } catch (err) {
    showNotifToast("Failed to send message: " + err.message, "error");
  }
}

function baseMsg(extras = {}) {
  const hasMedia = extras.image || extras.video || extras.audio;
  const msg = {
    from: currentUser.uid,
    to: selectedUser.uid,
    text: "",
    image: "",
    video: "",
    audio: "",
    caption: "",
    status: "sent",
    edited: false,
    read: false,
    createdAt: Date.now(),
    // Stable per-message id. The recipient's push is sent directly by the
    // sender (see notifyPeerOfMessage) so notifications no longer depend on the
    // backend's Firestore listener staying awake; this id lets that listener
    // SKIP messages the sender already pushed, so we never double-notify.
    messageId: "m_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8),
    isViewOnce: (hasMedia && isViewOnceActive) ? true : false,
    viewOnceOpened: false,
    ...extras
  };

  // Preserve active reply metadata for voice notes, images, videos, files, and stickers.
  if (typeof messageRepliedTo !== 'undefined' && messageRepliedTo && !msg.replyTo) {
    msg.replyTo = messageRepliedTo.id;
    msg.replyToFrom = messageRepliedTo.from || messageRepliedTo.senderUid || '';
    msg.replyToName = messageRepliedTo.senderName || (msg.replyToFrom === currentUser.uid ? 'You' : (selectedUser && selectedUser.displayName) || 'User');
    msg.replyToText = replyPreviewLabel(messageRepliedTo);
  }

  if (hasMedia && isViewOnceActive && extras.isViewOnce === undefined) {
    isViewOnceActive = false;
    const btn = document.getElementById("viewOnceToggleBtn");
    if (btn) btn.classList.remove("active");
  }

  return msg;
}

/* =========================================================================
   VOICE RECORDING
   ========================================================================= */
let mediaRecorder = null;
let audioChunks = [];
let recordingBlob = null;
let recordingMime = "audio/webm";
let recDuration = 0;
let isRecording = false;
let recStart = 0;
let recStoppedAt = 0;
let recStarting = false;
let recTimer = null;
let pendingVoiceBlob = null;      // held clip awaiting Send / Discard
let voicePreviewUrl = null;
let voicePlaybackSpeed = 1;

const recordBtn = document.getElementById("recordBtn");
const voicePanel = document.getElementById("voicePanel");
const voiceTimerEl = document.getElementById("voiceTimer");
const voiceDiscardBtn = document.getElementById("voiceDiscardBtn");
const voicePreviewPlay = document.getElementById("voicePreviewPlay");
const voiceSpeedBtn = document.getElementById("voiceSpeedBtn");
const voicePreviewAudio = document.getElementById("voicePreviewAudio");
const composerSendBtn = document.getElementById("composerSendBtn");
const inputAreaEl = document.querySelector(".input-area");
const inputWrapEl = document.getElementById("inputWrap");

const VOICE_WAVE_BARS = 22;

// Decorative waveform: bars pulse while recording, then flatten into a static
// profile once a clip is held. Pure CSS/JS — no audio analysis, so it stays
// cheap on low-end devices.
function buildVoiceWave() {
  const wave = document.getElementById("voiceWave");
  if (!wave || wave.childElementCount) return;
  for (let i = 0; i < VOICE_WAVE_BARS; i++) {
    const bar = document.createElement("span");
    bar.className = "vnb-bar";
    bar.style.animationDelay = ((i % 7) * 0.09).toFixed(2) + "s";
    bar.style.setProperty("--vnb-seed", (0.35 + ((i * 37) % 60) / 100).toFixed(2));
    wave.appendChild(bar);
  }
}

function setVoiceUI(state) {
  // state: 'idle' | 'recording' | 'preview'
  if (inputAreaEl) inputAreaEl.classList.toggle("voice-active", state !== "idle");
  if (inputWrapEl) inputWrapEl.classList.toggle("voice-recording", state === "recording");
  if (voicePanel) voicePanel.style.display = state === "idle" ? "none" : "flex";
  if (recordBtn) recordBtn.style.display = state === "preview" ? "none" : "flex";
  if (voiceDiscardBtn) voiceDiscardBtn.style.display = state === "idle" ? "none" : "flex";
  if (voicePreviewPlay) voicePreviewPlay.style.display = state === "preview" ? "flex" : "none";
  if (voiceSpeedBtn) voiceSpeedBtn.style.display = state === "preview" ? "flex" : "none";
  const dot = document.getElementById("voiceDot");
  if (dot) dot.style.display = state === "recording" ? "inline-block" : "none";
  const sendBtn = document.getElementById("composerSendBtn");
  if (sendBtn) {
    const label = state === "idle" ? "Send (Shift+Enter)" : "Send voice note";
    sendBtn.title = label;
    sendBtn.setAttribute("aria-label", label);
    sendBtn.classList.toggle("voice-armed", state === "preview");
  }
  if (state !== "idle") buildVoiceWave();
  if (window.lucide) lucide.createIcons();
}

/* Press-and-hold recording. Release STOPS and holds the clip; the composer's
   send button then commits it and the trash discards it (WhatsApp-style).

   The stop listeners are bound to the BUTTON and the BAR — never to document.
   A global mouseup/touchend fires on any release anywhere on the page and
   silently truncates long recordings. The bar listener is required because the
   bar covers the button once recording starts, so the release lands on it. */

recordBtn.addEventListener("pointerdown", e => {
  if (e.pointerType === "mouse" && e.button !== 0) return;
  e.preventDefault();
  // Capture the pointer so the release is delivered to this button even if the
  // finger drifts off it during the hold (touch already captures implicitly).
  if (e.pointerId !== undefined && recordBtn.setPointerCapture) {
    try { recordBtn.setPointerCapture(e.pointerId); } catch (_) {}
  }
  startRec(e);
});

function onVoiceBarPointerUp(e) {
  if (e.target.closest && e.target.closest(".vnb-icon, .vnb-speed")) return;
  if (isRecording) stopRec();
}

async function startRec(e) {
  if (isRecording || pendingVoiceBlob) return;
  // Ignore a second pointerdown while getUserMedia is still resolving, or a
  // quick tap-tap would start two recorders and clobber the first one's chunks.
  if (recStarting) return;
  recStarting = true;
  if (!selectedUser && !selectedGroup && !selectedChannel) {
    recStarting = false;
    showNotifToast("Select a conversation first", "error");
    return;
  }
  if (currentChatMode === 'direct' && selectedUser && !isSelfChat() && blockedUsers[selectedUser.uid]) {
    recStarting = false;
    showNotifToast("You blocked this contact. Unblock them to record.", "error");
    return;
  }
  if (currentChatMode === 'channel' && selectedChannel) {
    const isAdmin = (selectedChannel.admins || []).includes(currentUser.uid) || selectedChannel.ownerUid === currentUser.uid;
    if (!isAdmin) {
      recStarting = false;
      showNotifToast("Only channel admins can record voice broadcasts", "error");
      return;
    }
  }
  closeAttachMenu();
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: NEXA_AUDIO_CONSTRAINTS, video: false });
    // Pick the best supported audio container so the blob is natively playable
    // (opus/webm on Chrome/Android, mp4 on iOS/Safari).
    const VN_MIME = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"]
      .find(m => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || "";
    mediaRecorder = VN_MIME ? new MediaRecorder(stream, { mimeType: VN_MIME }) : new MediaRecorder(stream);
    audioChunks = [];
    mediaRecorder.addEventListener("dataavailable", e => { if (e.data && e.data.size) audioChunks.push(e.data); });
    mediaRecorder.addEventListener("stop", () => {
      const type = (mediaRecorder && mediaRecorder.mimeType) || VN_MIME || "audio/webm";
      recordingBlob = new Blob(audioChunks, { type });
      recordingMime = type;
      // Capture duration NOW (not at send): if the user pauses before sending,
      // the elapsed wall-clock would otherwise keep growing.
      recDuration = Math.max(recDuration, recStoppedAt ? recStoppedAt - recStart : Date.now() - recStart);
      recStoppedAt = recStoppedAt || Date.now();
      if (recordingBlob.size > 0) {
        // Commit the clip locally the instant recording stops. This is the hard
        // guarantee that "release to stop" ALWAYS yields a sendable voice note:
        // even before stopRec() flips isRecording, the clip is already held.
        pendingVoiceBlob = recordingBlob;
        syncPendingVoiceDuration();
        enterVoicePreview();
      } else {
        cancelVoice();
      }
    });
    // An interrupted recorder would otherwise silently drop the clip.
    mediaRecorder.addEventListener("error", () => {
      if (mediaRecorder && mediaRecorder.state === "recording") {
        try { mediaRecorder.stop(); } catch (_) {}
      }
    });
    // 250ms timeslice keeps partial audio if the recorder is cut off.
    mediaRecorder.start(250);
    isRecording = true;
    setRecordingPresence(true);
    recStart = Date.now();
    recStoppedAt = 0;
    recDuration = 0;
    recStarting = false;
    setVoiceUI("recording");
    recTimer = setInterval(() => {
      const s = Math.floor((Date.now() - recStart) / 1000);
      if (voiceTimerEl) voiceTimerEl.textContent = Math.floor(s / 60) + ":" + (s % 60).toString().padStart(2, "0");
    }, 200);
  } catch (err) {
    recStarting = false;
    showNotifToast("Microphone access denied", "error");
  }
}

function stopRec() {
  if (!isRecording) return;
  // Freeze the duration at the moment the user released the button. Without
  // this the preview/save duration keeps counting up while they decide.
  recStoppedAt = Date.now();
  recDuration = Math.max(recDuration, recStoppedAt - recStart);
  syncPendingVoiceDuration();
  clearInterval(recTimer);
  isRecording = false;
  recStarting = false;
  clearRecordingPresence();
  if (mediaRecorder && mediaRecorder.state === "recording") {
    mediaRecorder.stop();
    if (mediaRecorder.stream) mediaRecorder.stream.getTracks().forEach(t => t.stop());
  }
}

/* Mirror the frozen duration onto the already-held clip. The recorder's `stop`
   event can land a tick after the release handler runs, so whichever of the
   two fires last must push the final duration onto the preview + payload. */
function syncPendingVoiceDuration() {
  if (!pendingVoiceBlob) return;
  if (voiceTimerEl && recDuration > 0) {
    const s = Math.floor(recDuration / 1000);
    voiceTimerEl.textContent = Math.floor(s / 60) + ":" + (s % 60).toString().padStart(2, "0");
  }
}

/* Send an already-recorded clip. WhatsApp behaviour: tapping Send while still
   holding the mic commits the note immediately instead of waiting for release.
   We stop the recorder synchronously and wait briefly for the async `stop`
   event to hand us the blob (mirrors the old overlay-overlay race fix). */
async function commitAndSendVoice() {
  const MAX_WAIT_STEPS = 15; // up to ~1.5s
  stopRec();
  for (let i = 0; i < MAX_WAIT_STEPS && !pendingVoiceBlob; i++) {
    await new Promise(r => setTimeout(r, 100));
  }
  if (!pendingVoiceBlob) {
    showNotifToast("Could not finish the recording. Try again.", "error");
    cancelVoice();
    return;
  }
  await sendVoice();
}

// Hold the finished clip in the composer and offer playback before sending.
function enterVoicePreview() {
  releaseVoicePreviewUrl();
  voicePreviewUrl = URL.createObjectURL(pendingVoiceBlob);
  if (voicePreviewAudio) {
    voicePreviewAudio.src = voicePreviewUrl;
    voicePreviewAudio.playbackRate = voicePlaybackSpeed;
  }
  if (voiceTimerEl) {
    const s = Math.floor(recDuration / 1000);
    voiceTimerEl.textContent = Math.floor(s / 60) + ":" + (s % 60).toString().padStart(2, "0");
  }
  setVoiceUI("preview");
}

function toggleVoicePreview() {
  if (!voicePreviewAudio || !voicePreviewUrl) return;
  if (voicePreviewAudio.paused) {
    voicePreviewAudio.playbackRate = voicePlaybackSpeed;
    voicePreviewAudio.play().then(() => {
      if (voicePreviewPlay) voicePreviewPlay.innerHTML = '<i data-lucide="pause" style="width: 16px; height: 16px;"></i>';
      if (window.lucide) lucide.createIcons();
    }).catch(() => {});
  } else {
    voicePreviewAudio.pause();
    if (voicePreviewPlay) voicePreviewPlay.innerHTML = '<i data-lucide="play" style="width: 16px; height: 16px;"></i>';
    if (window.lucide) lucide.createIcons();
  }
}

function cycleVoiceSpeed() {
  voicePlaybackSpeed = voicePlaybackSpeed === 1 ? 1.5 : (voicePlaybackSpeed === 1.5 ? 2 : 1);
  if (voicePreviewAudio) voicePreviewAudio.playbackRate = voicePlaybackSpeed;
  if (voiceSpeedBtn) voiceSpeedBtn.textContent = voicePlaybackSpeed + "\u00d7";
}

function releaseVoicePreviewUrl() {
  if (voicePreviewAudio) { try { voicePreviewAudio.pause(); } catch (_) {} voicePreviewAudio.removeAttribute("src"); }
  if (voicePreviewUrl) { try { URL.revokeObjectURL(voicePreviewUrl); } catch (_) {} voicePreviewUrl = null; }
  if (voicePreviewPlay) voicePreviewPlay.innerHTML = '<i data-lucide="play" style="width: 16px; height: 16px;"></i>';
}

async function sendVoice() {
  // Tapping Send mid-recording commits the note first (WhatsApp-style).
  if (isRecording) { await commitAndSendVoice(); return; }
  if (!pendingVoiceBlob) return;
  if (!selectedUser && !selectedGroup && !selectedChannel) return;
  if (currentChatMode === 'direct' && selectedUser && !isSelfChat() && blockedUsers[selectedUser.uid]) {
    showNotifToast("You blocked this contact. Unblock them to send messages.", "error");
    return;
  }

  const blob = pendingVoiceBlob;
  const mime = recordingMime;
  // Prefer the frozen wall-clock duration, but never ship a bogus 0. When it is
  // 0 the player falls back to the file's own metadata, which is accurate for
  // every container we record.
  let dur = recDuration || 0;
  if (dur <= 0 && recStart) dur = Math.max(0, Date.now() - recStart);
  if (dur > 0 && dur < 400) dur = 0;
  if (dur >= 3600000) dur = 0;
  const ta = document.getElementById("text");
  // A caption typed before recording is the broadcast body; it used to be
  // cleared and replaced with a hardcoded label, losing what the author wrote.
  const voiceCaption = ta ? ta.value.trim() : "";
  if (ta) ta.value = "";

  let tempMsg = null;
  if (currentChatMode === 'direct' && selectedUser) {
    const localUrl = URL.createObjectURL(blob);
    tempMsg = baseMsg({ audio: localUrl, duration: dur });
    tempMsg.id = "temp_vn_" + Date.now();
    tempMsg._localAudio = true;
    _msgsA.push(tempMsg);
    renderMessageList();
    scrollMessagesToBottom();
  } else {
    showNotifToast("Uploading voice note\u2026", "info");
  }
  cancelVoice(); // reset the composer immediately

  try {
    const ext = mime.includes("mp4") ? "m4a" : mime.includes("ogg") ? "ogg" : "webm";
    const f = new File([blob], "voice." + ext, { type: mime });
    const url = await uploadFile(f, null, { noBar: true });
    if (url) {
      if (currentChatMode === 'group') {
        await sendGroupMessageWithExtras({ audio: url, duration: dur });
        showNotifToast("\u2713 Voice note sent to group!", "success");
      } else if (currentChatMode === 'channel') {
        await sendChannelPostWithExtras({ audio: url, duration: dur, text: voiceCaption || '\uD83C\uDFA4 Voice Broadcast' });
        showNotifToast("\u2713 Voice broadcast posted!", "success");
      } else if (selectedUser) {
        const outMsg = baseMsg({ audio: url, duration: dur });
        await db.collection("chats").add(outMsg);
        notifyPeerOfMessage(outMsg);
        // Replace the optimistic local-blob bubble with the stored one.
        if (tempMsg) {
          const idx = _msgsA.findIndex(m => m.id === tempMsg.id);
          if (idx > -1) { _msgsA.splice(idx, 1); renderMessageList(); }
        }
        clearReply();
        // Pushed above by notifyPeerOfMessage (sender-side).
      }
    }
  } catch (e) {
    if (tempMsg) {
      const idx = _msgsA.findIndex(m => m.id === tempMsg.id);
      if (idx > -1) { _msgsA.splice(idx, 1); renderMessageList(); }
    }
    showNotifToast("Failed to send voice note: " + e.message, "error");
  }
}

function cancelVoice() {
  // Tear down an in-flight recorder/mic, then clear the held clip.
  if (mediaRecorder && mediaRecorder.state === "recording") {
    try { mediaRecorder.stop(); } catch (_) {}
    if (mediaRecorder.stream) mediaRecorder.stream.getTracks().forEach(t => t.stop());
  }
  isRecording = false;
  recStarting = false;
  clearRecordingPresence();
  recordingBlob = null;
  pendingVoiceBlob = null;
  audioChunks = [];
  recDuration = 0;
  recStoppedAt = 0;
  clearInterval(recTimer);
  releaseVoicePreviewUrl();
  voicePlaybackSpeed = 1;
  if (voiceSpeedBtn) voiceSpeedBtn.textContent = "1\u00d7";
  if (voiceTimerEl) voiceTimerEl.textContent = "0:00";
  setVoiceUI("idle");
}

/* Bind the release listeners to the mic AND the bar. The bar used to be a
   full-screen overlay that covered the button (so its release landed on the
   overlay); now it is inline beside the button, so the button must handle its
   own release or a press-and-hold would never stop. Both are kept off
   `document` so an unrelated release elsewhere on the page can't end a
   recording. */
if (recordBtn) {
  recordBtn.addEventListener("pointerup", onVoiceBarPointerUp);
  recordBtn.addEventListener("pointercancel", onVoiceBarPointerUp);
  recordBtn.addEventListener("lostpointercapture", () => { if (isRecording) stopRec(); });
}
if (voicePanel) {
  voicePanel.addEventListener("pointerup", onVoiceBarPointerUp);
  voicePanel.addEventListener("pointercancel", onVoiceBarPointerUp);
}

// WhatsApp-style media viewer: the file is FULLY downloaded first (fetch →
// blob URL), then displayed. Showing a partially-buffered remote file is what
// causes the "opens then stalls / half-loads / plays choppy" problem, so we
// never render the remote URL directly. Once fetched, the blob URL is cached
// for the session so re-opening is instant and needs no network.
const NEXA_MEDIA_BLOB_CACHE = new Map();
const NEXA_MEDIA_BLOB_MAX = 60;

function revokeOldMediaBlobs() {
  while (NEXA_MEDIA_BLOB_CACHE.size > NEXA_MEDIA_BLOB_MAX) {
    const oldestKey = NEXA_MEDIA_BLOB_CACHE.keys().next().value;
    const url = NEXA_MEDIA_BLOB_CACHE.get(oldestKey);
    try { URL.revokeObjectURL(url); } catch (e) {}
    NEXA_MEDIA_BLOB_CACHE.delete(oldestKey);
  }
}

// Resolve a media URL to a fully-downloaded blob URL, caching the result.
// Pass { noCache: true } for ephemeral media (view-once) so the blob is NOT
// retained in the session cache — the caller revokes it when the viewer closes.
async function fetchMediaBlobUrl(url, opts) {
  opts = opts || {};
  if (!url) throw new Error("no url");
  if (!opts.noCache && NEXA_MEDIA_BLOB_CACHE.has(url)) return NEXA_MEDIA_BLOB_CACHE.get(url);
  // A stalled connection used to hang the spinner forever. One retry covers a
  // dropped mobile connection without making a real failure feel slow.
  let res;
  for (let attempt = 0; ; attempt++) {
    try {
      res = await fetchWithTimeout(url, { mode: "cors", credentials: "omit" }, 30000);
      break;
    } catch (e) {
      if (attempt >= 1) throw e;
    }
  }
  if (!res.ok) {
    const err = new Error("HTTP " + res.status);
    err.status = res.status;
    throw err;
  }
  const blob = await res.blob();
  const blobUrl = URL.createObjectURL(blob);
  if (opts.noCache) return blobUrl;
  NEXA_MEDIA_BLOB_CACHE.set(url, blobUrl);
  revokeOldMediaBlobs();
  return blobUrl;
}

function fetchWithTimeout(url, init, ms) {
  return new Promise((resolve, reject) => {
    const ctrl = typeof AbortController === "function" ? new AbortController() : null;
    const timer = setTimeout(() => {
      if (ctrl) ctrl.abort();
      reject(new Error("timeout"));
    }, ms);
    const done = (fn, v) => { clearTimeout(timer); fn(v); };
    fetch(url, ctrl ? Object.assign({}, init, { signal: ctrl.signal }) : init)
      .then(r => done(resolve, r), e => done(reject, e));
  });
}

// The CDN answers 401/403 for a file it will no longer serve. Telling the user
// to "check your connection" there sends them chasing a problem that is not
// theirs, so the copy names the real cause.
function mediaErrorHtml(url, err) {
  const status = err && err.status;
  const denied = status === 401 || status === 403 || status === 404;
  const msg = denied
    ? "This file is no longer available to download. Ask the sender to send it again."
    : "Couldn't load this media. Check your connection and try again.";
  return '<div class="media-viewer-error"><div style="font-size:32px;">⚠️</div><div>' + msg + "</div>" +
    (status ? '<div class="media-viewer-error-code">HTTP ' + status + "</div>" : "") +
    '<a class="media-viewer-error-link" href="' + safeMediaUrl(url) + '" target="_blank" rel="noopener noreferrer">Open in new tab</a></div>';
}

// Incremented on every open so a slow download can't paint over a newer one.
let mediaViewerToken = 0;

function closeMediaViewer(ev) {
  // A zoomed-in photo swallows the first tap: reset the zoom rather than
  // closing, so a stray tap while panning doesn't lose your place.
  if (mediaZoom.scale > 1.01) { setMediaZoom(NEXA_ZOOM_MIN); return; }
  if (ev && ev.target !== ev.currentTarget) return;
  const modal = document.getElementById("mediaViewerModal");
  const body = document.getElementById("mediaViewerBody");
  mediaViewerToken++;
  resetMediaZoom();
  if (modal) modal.classList.remove("active");
  if (body) body.innerHTML = "";
}

// kind: 'image' | 'video' | 'file'. Shows a spinner while the download runs,
// then swaps in the real element so playback is always from local data.
async function openMediaViewer(url, kind, opts) {
  opts = opts || {};
  const modal = document.getElementById("mediaViewerModal");
  const body = document.getElementById("mediaViewerBody");
  const titleEl = document.getElementById("mediaViewerTitle");
  const dl = document.getElementById("mediaViewerDownload");
  if (!modal || !body) return;

  const isAudioFile = opts.isAudioFile || false;
  if (titleEl) titleEl.textContent = opts.title || (kind === "image" ? "Photo" : kind === "video" ? "Video" : "File");
  // The download control SAVES the file in place. It is a <button>, not an
  // <a href>, because a plain link (or a target=_blank one) hands the URL to
  // the OS/browser, which either opens a new tab or navigates away from the
  // chat. nexaDownloadMedia() fetches the bytes and triggers a local save.
  if (dl) {
    dl.style.display = opts.downloadable === false ? "none" : "flex";
    dl.dataset.mediaUrl = url || "";
    dl.dataset.mediaName = opts.filename || nexaMediaFilename(url, kind, opts);
  }

  const myToken = ++mediaViewerToken;
  body.innerHTML = '<div class="media-viewer-loading"><div class="media-viewer-spinner"></div><div class="media-viewer-loading-text">Downloading…</div></div>';
  modal.classList.add("active");

  let blobUrl;
  try {
    blobUrl = await fetchMediaBlobUrl(url);
  } catch (err) {
    if (myToken !== mediaViewerToken) return;
    body.innerHTML = mediaErrorHtml(url, err);
    return;
  }

  // The user may have closed the viewer (or opened another item) meanwhile.
  if (myToken !== mediaViewerToken || !modal.classList.contains("active")) return;

  body.innerHTML = "";
  if (kind === "image") {
    const img = document.createElement("img");
    img.src = blobUrl;
    img.alt = "media";
    img.draggable = false;
    body.appendChild(img);
    const hint = document.createElement("div");
    hint.className = "media-viewer-zoom-hint";
    hint.textContent = "Pinch or double-tap to zoom";
    body.appendChild(hint);
    attachMediaZoom(img, body);
  } else if (kind === "video") {
    const vid = document.createElement("video");
    vid.src = blobUrl;
    vid.controls = true;
    vid.autoplay = true;
    vid.playsInline = true;
    body.appendChild(vid);
  } else if (isAudioFile) {
    const aud = document.createElement("audio");
    aud.src = blobUrl;
    aud.controls = true;
    aud.autoplay = true;
    body.appendChild(aud);
  } else {
    const fname = opts.filename || nexaMediaFilename(url, "file", opts);
    body.innerHTML = '<div class="media-viewer-file"><div style="font-size:48px;">📄</div><div style="margin-top:8px;">' + escapeHtml(opts.title || "File") + '</div>' +
      '<button type="button" class="media-viewer-save-btn" id="mediaViewerSaveBtn">Save file</button></div>';
    const saveBtn = document.getElementById("mediaViewerSaveBtn");
    if (saveBtn) saveBtn.addEventListener("click", () => nexaDownloadMedia(url, fname, saveBtn));
  }
}

/* =========================================================================
   MEDIA VIEWER — ZOOM + IN-APP DOWNLOAD
   =========================================================================
   Two long-standing complaints:
     1. A photo in the viewer could not be zoomed at all.
     2. Tapping download navigated AWAY from the chat (a link with target
        _blank hands the URL to the browser/OS instead of saving it).

   Both are solved here without changing any call site: the viewer body gets
   pinch / double-tap / wheel / drag-to-pan zoom, and the download control
   becomes a <button> that fetches the bytes and saves them locally.
   ========================================================================= */

const NEXA_ZOOM_MIN = 1;
const NEXA_ZOOM_MAX = 5;

// Live transform state for the currently open photo.
let mediaZoom = { scale: 1, x: 0, y: 0, el: null, host: null };

function applyMediaZoom() {
  const { el, scale, x, y } = mediaZoom;
  if (!el) return;
  el.style.transform = "translate3d(" + x + "px," + y + "px,0) scale(" + scale + ")";
  el.style.cursor = scale > 1.01 ? "grab" : "zoom-in";
  const host = mediaZoom.host;
  if (host) host.classList.toggle("is-zoomed", scale > 1.01);
}

function resetMediaZoom() {
  mediaZoom = { scale: 1, x: 0, y: 0, el: null, host: null };
}

// Keep the image from being panned so far that it leaves the screen.
function clampMediaPan() {
  const { el, host, scale } = mediaZoom;
  if (!el || !host) return;
  const maxX = Math.max(0, (el.offsetWidth * scale - host.clientWidth) / 2);
  const maxY = Math.max(0, (el.offsetHeight * scale - host.clientHeight) / 2);
  mediaZoom.x = Math.max(-maxX, Math.min(maxX, mediaZoom.x));
  mediaZoom.y = Math.max(-maxY, Math.min(maxY, mediaZoom.y));
}

function setMediaZoom(scale, cx, cy) {
  const { host } = mediaZoom;
  const next = Math.max(NEXA_ZOOM_MIN, Math.min(NEXA_ZOOM_MAX, scale));
  // Zoom toward the pinch/click point so the content under the fingers stays put.
  if (host && cx != null && cy != null && next !== mediaZoom.scale) {
    const rect = host.getBoundingClientRect();
    const px = cx - rect.left - rect.width / 2;
    const py = cy - rect.top - rect.height / 2;
    const ratio = next / mediaZoom.scale;
    mediaZoom.x = px - (px - mediaZoom.x) * ratio;
    mediaZoom.y = py - (py - mediaZoom.y) * ratio;
  }
  mediaZoom.scale = next;
  if (next <= NEXA_ZOOM_MIN + 0.001) { mediaZoom.x = 0; mediaZoom.y = 0; }
  clampMediaPan();
  applyMediaZoom();
}

function attachMediaZoom(img, host) {
  if (!img || !host) return;
  mediaZoom = { scale: 1, x: 0, y: 0, el: img, host };
  img.style.touchAction = "none";
  img.style.transformOrigin = "center center";
  img.style.willChange = "transform";
  applyMediaZoom();

  let lastTap = 0;
  let pinchStart = 0;
  let pinchScale = 1;
  let panning = false;
  let startX = 0, startY = 0, originX = 0, originY = 0;

  const dist = (a, b) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);

  img.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    panning = mediaZoom.scale > 1.01;
    startX = e.clientX; startY = e.clientY;
    originX = mediaZoom.x; originY = mediaZoom.y;
    if (panning) {
      img.style.cursor = "grabbing";
      try { img.setPointerCapture(e.pointerId); } catch (err) {}
    }
  });

  img.addEventListener("pointermove", (e) => {
    if (!panning) return;
    mediaZoom.x = originX + (e.clientX - startX);
    mediaZoom.y = originY + (e.clientY - startY);
    clampMediaPan();
    applyMediaZoom();
  });

  const endPan = (e) => {
    if (panning) {
      panning = false;
      img.style.cursor = mediaZoom.scale > 1.01 ? "grab" : "zoom-in";
      try { img.releasePointerCapture(e.pointerId); } catch (err) {}
    }
  };
  img.addEventListener("pointerup", endPan);
  img.addEventListener("pointercancel", endPan);

  // Double-tap / double-click: toggle between fit and 2.5x at the tap point.
  img.addEventListener("click", (e) => {
    const now = Date.now();
    if (now - lastTap < 320) {
      lastTap = 0;
      if (mediaZoom.scale > 1.01) setMediaZoom(NEXA_ZOOM_MIN);
      else setMediaZoom(2.5, e.clientX, e.clientY);
      return;
    }
    lastTap = now;
  });

  // Two-finger pinch (pointer events, so it works in the WebView too).
  const pointers = new Map();
  img.addEventListener("pointerdown", (e) => { pointers.set(e.pointerId, e); });
  img.addEventListener("pointermove", (e) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, e);
    if (pointers.size !== 2) return;
    const [a, b] = [...pointers.values()];
    const d = dist(a, b);
    if (!pinchStart) { pinchStart = d; pinchScale = mediaZoom.scale; return; }
    panning = false;
    setMediaZoom(pinchScale * (d / pinchStart), (a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
  });
  const dropPointer = (e) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinchStart = 0;
  };
  img.addEventListener("pointerup", dropPointer);
  img.addEventListener("pointercancel", dropPointer);
  img.addEventListener("pointerleave", dropPointer);

  // Desktop wheel zoom (ctrl+wheel and plain wheel both work while open).
  host.addEventListener("wheel", (e) => {
    if (!mediaZoom.el) return;
    e.preventDefault();
    setMediaZoom(mediaZoom.scale * (e.deltaY < 0 ? 1.15 : 1 / 1.15), e.clientX, e.clientY);
  }, { passive: false });
}

// Derive a sensible filename so a saved file is not called "blob".
function nexaMediaFilename(url, kind, opts) {
  const raw = (opts && opts.filename) || "";
  if (raw && /\.[a-z0-9]{2,5}$/i.test(raw)) return raw;
  let ext = kind === "video" ? "mp4" : kind === "image" ? "jpg" : "bin";
  try {
    const path = new URL(url, location.href).pathname;
    const m = path.match(/\.([a-z0-9]{2,5})$/i);
    if (m) ext = m[1].toLowerCase();
  } catch (e) {}
  const base = (raw || kind || "nexa-media").replace(/\.[a-z0-9]{2,5}$/i, "").replace(/[^\w.-]+/g, "_").slice(0, 60) || "nexa-media";
  return base + "." + ext;
}

// Inside the APK a blob: URL is unusable — the WebView has no Blob store for
// DownloadManager to read, so `<a download>` silently does nothing. Hand the
// https URL to the native shell, which enqueues a real DownloadManager job
// (progress notification + a file in the Downloads folder) and never leaves
// the app. Returns false on the web, or when an older shell lacks the bridge,
// so the caller can fall back to the in-page save.
function nexaNativeDownload(url, filename) {
  if (!isNexaNativeApp()) return false;
  if (!/^https?:/i.test(url || "")) return false;
  try {
    if (!window.NexaAndroid || typeof window.NexaAndroid.downloadFile !== "function") return false;
    window.NexaAndroid.downloadFile(url, filename || "nexa-media");
    return true;
  } catch (e) {
    return false;
  }
}

// Save media IN PLACE: fetch the bytes, hand them to a temporary <a download>,
// and clean up. Nothing navigates, no tab opens, the chat stays where it was.
async function nexaDownloadMedia(url, filename, btn) {
  if (!url) return;
  // Native shell first: it downloads to the device for real and keeps the user
  // in the app. Must run BEFORE any await so the call stays inside the tap.
  if (nexaNativeDownload(url, filename)) {
    if (typeof showNotifToast === "function") showNotifToast("⬇ Downloading — check your notifications", "success");
    return;
  }
  const original = btn ? btn.innerHTML : null;
  if (btn) {
    btn.classList.add("is-busy");
    btn.setAttribute("aria-busy", "true");
    btn.innerHTML = '<span class="media-viewer-dl-spinner"></span>';
  }
  try {
    let blobUrl = null;
    let cached = false;
    try {
      blobUrl = await fetchMediaBlobUrl(url);
      cached = true;
    } catch (e) {
      // CORS or offline: fall back to the direct URL, still without navigating.
      blobUrl = url;
    }
    const a = document.createElement("a");
    a.href = blobUrl;
    a.download = filename || "nexa-media";
    a.rel = "noopener";
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    if (cached && typeof showNotifToast === "function") showNotifToast("✓ Saved to your device", "success");
  } catch (err) {
    if (typeof showNotifToast === "function") showNotifToast("Couldn't save that file — try again", "error");
  } finally {
    if (btn) {
      btn.classList.remove("is-busy");
      btn.removeAttribute("aria-busy");
      if (original != null) btn.innerHTML = original;
      if (typeof lucide !== "undefined" && lucide.createIcons) lucide.createIcons();
    }
  }
}

// Photo bubble / shared-media grid entry point (kept for existing call sites).
function viewImg(url) {
  openMediaViewer(url, "image", { title: "Photo" });
}
function viewVideo(url) {
  openMediaViewer(url, "video", { title: "Video" });
}

// File attachments are opened via one document-level listener so a filename
// containing a quote (which would break an inline onclick) is safe, and so the
// handler works in 1:1, group and any other mode that reuses the messages box.
document.addEventListener("click", (e) => {
  const card = e.target.closest && e.target.closest(".file-attach[data-media-url]");
  if (!card) return;
  e.preventDefault();
  openMediaViewer(card.dataset.mediaUrl, "file", {
    title: card.dataset.mediaName || "File",
    filename: card.dataset.mediaName || "",
    isAudioFile: card.dataset.mediaAudio === "1"
  });
});

/* =========================================================================
   CHAT INFO PANEL
   ========================================================================= */
function openChatInfo() {
  if (!selectedUser) { nexaAlert("Select a user first"); return; }
  renderInfoContact();
  updateInfoBlockAction();
  document.getElementById("infoPanel").classList.add("active");
  loadMediaGrid();
  renderThemeGrid();
}

// Render the contact profile header at the top of the Chat Info panel: avatar
// (opens full-pic viewer), display name, presence status, and the user's 24h
// profile note. Mirrors the contact-info header WhatsApp shows in a chat.
function renderInfoContact() {
  if (!selectedUser) return;
  const u = selectedUser;
  document.getElementById("infoContactAvatar").src = u.photo || "https://i.imgur.com/HeIi0wU.png";
  document.getElementById("infoContactName").textContent = u.displayName || u.name || "User";

  const pData = userPresenceCache[u.uid] || {};
  const online = isUserOnline(pData);
  const status = pData.status || (online ? "online" : "offline");
  const stEl = document.getElementById("infoContactStatus");
  if (online && status === "online") {
    stEl.innerHTML = '<span style="color:var(--online)">● online</span>';
  } else if (online && status === "away") {
    stEl.innerHTML = '<span style="color:#facc15">● away</span>';
  } else {
    stEl.innerHTML = '<span style="color:var(--text-3)">last seen ' + formatLastSeen(pData.lastSeen || 0) + "</span>";
  }

  const noteEl = document.getElementById("infoContactNote");
  if (!noteEl) return;
  noteEl.innerHTML = '<span style="color:var(--text-3);font-size:12px;">…</span>';
  fetchUserNote(u.uid).then(noteText => {
    if (!noteEl) return;
    noteEl.innerHTML = noteText ? ('<i data-lucide="file-text" style="width: 12px; height: 12px; vertical-align: -1px; color: var(--text-3);"></i> ' + linkify(noteText)) : "";
    if (window.lucide) lucide.createIcons();
  });
}

function closeChatInfo() {
  document.getElementById("infoPanel").classList.remove("active");
}

function loadMediaGrid() {
  const grid = document.getElementById("mediaGrid");
  grid.innerHTML = "";
  // View-once media is ephemeral by design — it must NEVER be listed in shared
  // media, or the whole point of "view once" is defeated by a permanent grid
  // thumbnail. Filtered once here for images, videos AND files so no future
  // branch can leak it.
  const media = allMessages.filter(m => !m.isViewOnce);
  const photos = media.filter(m => m.image);
  const videos = media.filter(m => m.video);
  const files = media.filter(m => m.fileUrl && !m.image && !m.video);

  if (!photos.length && !videos.length && !files.length) {
    grid.innerHTML = '<div style="grid-column: 1 / -1; text-align: center; color: var(--text-3); padding: 18px; font-size: 13px;">No media shared</div>';
    return;
  }

  photos.forEach(m => {
    const el = document.createElement("div");
    el.className = "media-thumb";
    el.innerHTML = `<img src="${safeMediaUrl(m.image)}" alt="media">`;
    el.addEventListener("click", () => viewImg(m.image));
    grid.appendChild(el);
  });

  videos.forEach(m => {
    const el = document.createElement("div");
    el.className = "media-thumb";
    el.innerHTML = `<video src="${safeMediaUrl(m.video)}" style="width: 100%; height: 100%; object-fit: cover;" preload="metadata" muted></video><div class="media-play-overlay"><svg viewBox="0 0 24 24" width="18" height="18" fill="#fff" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg></div>`;
    el.addEventListener("click", () => viewVideo(m.video));
    grid.appendChild(el);
  });

  // Documents get a file card instead of a thumbnail (there is nothing to
  // preview). Opens through the same download-first viewer as an in-chat
  // attachment.
  files.forEach(m => {
    const el = document.createElement("div");
    el.className = "media-thumb media-file-thumb";
    const name = m.fileName || "Document";
    const isAudioFile = /\.(mp3|wav|ogg|m4a|aac|flac|opus|webm)$/i.test(name);
    el.innerHTML = `<div class="media-file-card">
        <span class="media-file-icon">${fileIconFor(name)}</span>
        <span class="media-file-name">${escapeHtml(name)}</span>
      </div>`;
    el.title = name;
    el.addEventListener("click", () => openMediaViewer(m.fileUrl, "file", {
      title: name,
      filename: name,
      isAudioFile
    }));
    grid.appendChild(el);
  });
}

/* =========================================================================
   THEMES
   ========================================================================= */
const THEMES = {
  light: { label: 'Nexa White', attr: 'light', tier: 'classic' },
  nexa: { label: 'Nexa Deep Blue', attr: 'nexa', tier: 'classic' }
};

let currentTheme = 'light';

/* =========================================================================
   FONT FAMILIES (font-design picker)
   ========================================================================= */
/* One font, the device's own. The old picker offered six Google-hosted
   families ("Font 1".."Font 6"); it cost a font download on every cold start
   and made the app look less like a native messenger than the system stack
   does. --font-body / --font-display are defined in dashboard.css, so there is
   nothing to apply at runtime. */
function setTheme(themeName) {
  const theme = THEMES[themeName];
  if (!theme) return;
  currentTheme = themeName;
  // 'light' is the default/base theme — it needs no data-theme attribute
  // override. Every other theme sets its attribute so its CSS applies.
  if (themeName === 'light') {
    document.documentElement.removeAttribute('data-theme');
  } else {
    document.documentElement.setAttribute('data-theme', theme.attr);
  }
  const tc = document.querySelector('meta[name="theme-color"]');
  if (tc) tc.setAttribute('content', themeName === 'nexa' ? '#060c1e' : '#ffffff');
  // Keep the iOS standalone status bar readable. `black-translucent` paints
  // WHITE text over the page, so on the light default theme it was invisible —
  // the bar looked empty. Match it to the theme instead of hardcoding it.
  syncIOSStatusBar(themeName);
  savePrefs();
  // Tell the native APK shell (if we're running inside it) so its window
  // background / status bar match the theme — otherwise the first frame is a
  // dark flash against the light app. No-op in a normal browser.
  try {
    if (window.NexaAndroid && typeof window.NexaAndroid.setTheme === 'function') {
      window.NexaAndroid.setTheme(themeName);
    }
  } catch (e) {}
}

function renderThemeGrid() {
  const grid = document.getElementById('themeGrid');
  if (!grid) return;
  grid.innerHTML = '';
  Object.entries(THEMES).forEach(([key, theme]) => {
    const btn = document.createElement('button');
    btn.className = `theme-btn ${currentTheme === key ? 'active' : ''}`;
    const icon = key === 'nexa' ? 'moon' : 'sun';
    btn.innerHTML = `<i data-lucide="${icon}" style="width: 14px; height: 14px;"></i> ${theme.label}`;
    btn.onclick = () => { setTheme(key); renderThemeGrid(); };
    grid.appendChild(btn);
  });
  if (window.lucide) lucide.createIcons();
}

/* =========================================================================
   CUSTOM CHAT WALLPAPER SYSTEM
   ========================================================================= */
const WALLPAPER_PRESETS = [
  { id: 'cosmic', title: 'Cosmic Aurora', url: 'https://images.unsplash.com/photo-1518709268805-4e9042af9f23?q=80&w=1200&auto=format&fit=crop', blur: 2, dimming: 45, tint: 'dark' },
  { id: 'cyberpunk', title: 'Neon Cyberpunk', url: 'https://images.unsplash.com/photo-1519501025264-65ba15a82390?q=80&w=1200&auto=format&fit=crop', blur: 3, dimming: 50, tint: 'dark' },
  { id: 'forest', title: 'Misty Forest', url: 'https://images.unsplash.com/photo-1511497584788-876761c1298b?q=80&w=1200&auto=format&fit=crop', blur: 2, dimming: 45, tint: 'dark' },
  { id: 'ocean', title: 'Midnight Ocean', url: 'https://images.unsplash.com/photo-1507525428034-b723cf961d3e?q=80&w=1200&auto=format&fit=crop', blur: 2, dimming: 40, tint: 'dark' },
  { id: 'sunset', title: 'Sunset Glow', url: 'https://images.unsplash.com/photo-1495616811223-4d98c6e9c869?q=80&w=1200&auto=format&fit=crop', blur: 3, dimming: 50, tint: 'dark' },
  { id: 'minimal', title: 'Minimal Abstract', url: 'https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?q=80&w=1200&auto=format&fit=crop', blur: 1, dimming: 40, tint: 'dark' },
  { id: 'pastel', title: 'Dreamy Cloud', url: 'https://images.unsplash.com/photo-1534447677768-be436bb09401?q=80&w=1200&auto=format&fit=crop', blur: 4, dimming: 45, tint: 'glass' },
  { id: 'obsidian', title: 'Obsidian Mesh', url: 'https://images.unsplash.com/photo-1550684848-fac1c5b4e853?q=80&w=1200&auto=format&fit=crop', blur: 1, dimming: 35, tint: 'dark' }
];

let globalWallpaper = null; // { url, blur, dimming, tintMode }
let perChatWallpapers = {}; // { [peerUid]: { url, blur, dimming, tintMode } }

let wallpaperModalState = {
  scope: 'current', // 'current' or 'global'
  selectedUrl: '',
  blur: 2,
  dimming: 50,
  tintMode: 'dark'
};

function applyCurrentWallpaper() {
  const wallpaperLayer = document.getElementById("chatWallpaperLayer");
  const wallpaperImg = document.getElementById("chatWallpaperImg");
  const wallpaperOverlay = document.getElementById("chatWallpaperOverlay");
  const chatArea = document.getElementById("chatArea");
  
  if (!chatArea || !wallpaperLayer) return;

  let config = null;
  let isPerChat = false;

  if (selectedUser && perChatWallpapers[selectedUser.uid]) {
    config = perChatWallpapers[selectedUser.uid];
    isPerChat = true;
  } else if (globalWallpaper) {
    config = globalWallpaper;
  }

  if (config && config.url) {
    chatArea.classList.add("has-custom-wallpaper");
    wallpaperLayer.classList.add("active");
    wallpaperImg.style.backgroundImage = `url("${safeMediaUrl(config.url)}")`;
    
    const blurPx = config.blur !== undefined ? config.blur : 2;
    wallpaperImg.style.filter = `blur(${blurPx}px)`;

    const dimmingPct = config.dimming !== undefined ? config.dimming : 50;
    const alpha = (dimmingPct / 100).toFixed(2);
    const tintMode = config.tintMode || 'dark';

    if (tintMode === 'light') {
      wallpaperOverlay.style.backgroundColor = `rgba(255, 255, 255, ${alpha})`;
      wallpaperOverlay.style.backdropFilter = `none`;
    } else if (tintMode === 'glass') {
      wallpaperOverlay.style.backgroundColor = `rgba(15, 23, 42, ${Math.min(alpha, 0.45)})`;
      wallpaperOverlay.style.backdropFilter = `blur(12px)`;
    } else {
      wallpaperOverlay.style.backgroundColor = `rgba(8, 12, 20, ${alpha})`;
      wallpaperOverlay.style.backdropFilter = `none`;
    }
  } else {
    chatArea.classList.remove("has-custom-wallpaper");
    wallpaperLayer.classList.remove("active");
    wallpaperImg.style.backgroundImage = "none";
  }

  updateWallpaperUIIndicators(isPerChat, config);
}

function updateWallpaperUIIndicators(isPerChat, config) {
  // Update Settings Tab Card
  const settingsThumb = document.getElementById("settingsWpThumb");
  const settingsTitle = document.getElementById("settingsWpTitle");
  const settingsSub = document.getElementById("settingsWpSub");
  if (settingsThumb) {
    if (globalWallpaper && globalWallpaper.url) {
      settingsThumb.style.backgroundImage = `url("${safeMediaUrl(globalWallpaper.url)}")`;
      settingsTitle.textContent = "Global Wallpaper Active";
      settingsSub.textContent = `Blur: ${globalWallpaper.blur || 0}px • Darken: ${globalWallpaper.dimming || 50}%`;
    } else {
      settingsThumb.style.backgroundImage = "none";
      settingsTitle.textContent = "Default Theme Background";
      settingsSub.textContent = "Applies to all chats unless overridden";
    }
  }

  // Update Chat Info Panel Card
  const infoThumb = document.getElementById("infoWpThumb");
  const infoTitle = document.getElementById("infoWpTitle");
  const infoSub = document.getElementById("infoWpSub");
  const infoResetBtn = document.getElementById("infoWpResetBtn");
  
  if (infoThumb) {
    if (isPerChat && config && config.url) {
      infoThumb.style.backgroundImage = `url("${safeMediaUrl(config.url)}")`;
      infoTitle.textContent = "Custom Wallpaper (This Chat)";
      infoSub.textContent = `Specific to ${selectedUser ? (selectedUser.displayName || 'this chat') : 'this chat'}`;
      if (infoResetBtn) infoResetBtn.style.display = "inline-flex";
    } else if (globalWallpaper && globalWallpaper.url) {
      infoThumb.style.backgroundImage = `url("${safeMediaUrl(globalWallpaper.url)}")`;
      infoTitle.textContent = "Using Global Wallpaper";
      infoSub.textContent = "Inherited from global settings";
      if (infoResetBtn) infoResetBtn.style.display = "none";
    } else {
      infoThumb.style.backgroundImage = "none";
      infoTitle.textContent = "Default Theme Background";
      infoSub.textContent = "No custom wallpaper applied";
      if (infoResetBtn) infoResetBtn.style.display = "none";
    }
  }
}

function openWallpaperModal(scope = 'current') {
  if (scope === 'current' && !selectedUser) {
    if (typeof showNotifToast === 'function') showNotifToast("Please select a chat first to customize its wallpaper", "info");
    else nexaAlert("Please select a chat first to customize its wallpaper");
    return;
  }
  wallpaperModalState.scope = scope;
  
  let existing = null;
  if (scope === 'current' && selectedUser) {
    existing = perChatWallpapers[selectedUser.uid] || globalWallpaper;
  } else {
    existing = globalWallpaper;
  }

  if (existing) {
    wallpaperModalState.selectedUrl = existing.url || '';
    wallpaperModalState.blur = existing.blur !== undefined ? existing.blur : 2;
    wallpaperModalState.dimming = existing.dimming !== undefined ? existing.dimming : 50;
    wallpaperModalState.tintMode = existing.tintMode || 'dark';
  } else {
    wallpaperModalState.selectedUrl = '';
    wallpaperModalState.blur = 2;
    wallpaperModalState.dimming = 50;
    wallpaperModalState.tintMode = 'dark';
  }

  renderWallpaperModalUI();
  const modal = document.getElementById("wallpaperModal");
  if (modal) modal.classList.add("active");
}

function closeWallpaperModal() {
  const modal = document.getElementById("wallpaperModal");
  if (modal) modal.classList.remove("active");
}

function switchWallpaperModalScope(scope) {
  if (scope === 'current' && !selectedUser) {
    if (typeof showNotifToast === 'function') showNotifToast("Select a chat first to apply wallpaper specifically to it", "info");
    else nexaAlert("Select a chat first to apply wallpaper specifically to it");
    return;
  }
  wallpaperModalState.scope = scope;
  
  let existing = (scope === 'current' && selectedUser) ? (perChatWallpapers[selectedUser.uid] || globalWallpaper) : globalWallpaper;
  if (existing) {
    wallpaperModalState.selectedUrl = existing.url || '';
    wallpaperModalState.blur = existing.blur !== undefined ? existing.blur : 2;
    wallpaperModalState.dimming = existing.dimming !== undefined ? existing.dimming : 50;
    wallpaperModalState.tintMode = existing.tintMode || 'dark';
  }

  renderWallpaperModalUI();
}

function renderWallpaperModalUI() {
  const tabCurrent = document.getElementById("wpScopeTabCurrent");
  const tabGlobal = document.getElementById("wpScopeTabGlobal");
  if (tabCurrent && tabGlobal) {
    tabCurrent.classList.toggle("active", wallpaperModalState.scope === 'current');
    tabGlobal.classList.toggle("active", wallpaperModalState.scope === 'global');
    tabCurrent.textContent = selectedUser ? `🎯 Chat with ${selectedUser.displayName || 'User'}` : "🎯 This Chat Only";
  }

  const modalTitle = document.getElementById("wpModalTitle");
  if (modalTitle) {
    modalTitle.textContent = wallpaperModalState.scope === 'current' 
      ? `🖼 Custom Background for ${selectedUser ? selectedUser.displayName : 'Chat'}` 
      : "🖼 Global Background for All Chats";
  }

  const grid = document.getElementById("wpPresetsGrid");
  if (grid) {
    grid.innerHTML = "";
    WALLPAPER_PRESETS.forEach(p => {
      const card = document.createElement("div");
      card.className = `wp-preset-card ${wallpaperModalState.selectedUrl === p.url ? 'active' : ''}`;
      card.innerHTML = `
        <div class="wp-preset-thumb" style="background-image: url('${p.url}')"></div>
        <div class="wp-preset-title">${p.title}</div>
      `;
      card.onclick = () => selectPresetWallpaper(p);
      grid.appendChild(card);
    });
  }

  const dimSlider = document.getElementById("wpDimmingSlider");
  const blurSlider = document.getElementById("wpBlurSlider");
  const urlInput = document.getElementById("wallpaperUrlInput");
  
  if (dimSlider) dimSlider.value = wallpaperModalState.dimming;
  if (blurSlider) blurSlider.value = wallpaperModalState.blur;
  if (urlInput) urlInput.value = wallpaperModalState.selectedUrl.startsWith("data:") ? "" : wallpaperModalState.selectedUrl;

  const dimDisplay = document.getElementById("wpDimmingValDisplay");
  const blurDisplay = document.getElementById("wpBlurValDisplay");
  if (dimDisplay) dimDisplay.textContent = `${wallpaperModalState.dimming}%`;
  if (blurDisplay) blurDisplay.textContent = `${wallpaperModalState.blur}px`;

  document.querySelectorAll(".wp-tint-pill").forEach(p => p.classList.remove("active"));
  const activeTintPill = document.getElementById(`wpTint${wallpaperModalState.tintMode.charAt(0).toUpperCase() + wallpaperModalState.tintMode.slice(1)}`);
  if (activeTintPill) activeTintPill.classList.add("active");

  updateLivePreview();
}

function selectPresetWallpaper(preset) {
  wallpaperModalState.selectedUrl = preset.url;
  wallpaperModalState.blur = preset.blur;
  wallpaperModalState.dimming = preset.dimming;
  wallpaperModalState.tintMode = preset.tint;
  renderWallpaperModalUI();
}

function updateWallpaperPreviewFromSliders() {
  const dimSlider = document.getElementById("wpDimmingSlider");
  const blurSlider = document.getElementById("wpBlurSlider");
  if (dimSlider) {
    wallpaperModalState.dimming = parseInt(dimSlider.value, 10);
    const dimDisplay = document.getElementById("wpDimmingValDisplay");
    if (dimDisplay) dimDisplay.textContent = `${wallpaperModalState.dimming}%`;
  }
  if (blurSlider) {
    wallpaperModalState.blur = parseInt(blurSlider.value, 10);
    const blurDisplay = document.getElementById("wpBlurValDisplay");
    if (blurDisplay) blurDisplay.textContent = `${wallpaperModalState.blur}px`;
  }
  updateLivePreview();
}

function setWallpaperTintMode(mode) {
  wallpaperModalState.tintMode = mode;
  document.querySelectorAll(".wp-tint-pill").forEach(p => p.classList.remove("active"));
  const pill = document.getElementById(`wpTint${mode.charAt(0).toUpperCase() + mode.slice(1)}`);
  if (pill) pill.classList.add("active");
  updateLivePreview();
}

function handleWallpaperUrlInput(val) {
  wallpaperModalState.selectedUrl = val.trim();
  updateLivePreview();
}

function triggerWallpaperFileUpload() {
  const fileInput = document.getElementById("wallpaperFileInput");
  if (fileInput) fileInput.click();
}

function handleWallpaperFileUpload(e) {
  const file = e.target.files[0];
  if (!file) return;
  if (file.size > 5 * 1024 * 1024) {
    if (typeof showNotifToast === 'function') showNotifToast("Image size must be less than 5MB", "error");
    else nexaAlert("Image size must be less than 5MB");
    return;
  }
  const reader = new FileReader();
  reader.onload = function(evt) {
    wallpaperModalState.selectedUrl = evt.target.result;
    renderWallpaperModalUI();
    if (typeof showNotifToast === 'function') showNotifToast("Custom image loaded", "success");
  };
  reader.readAsDataURL(file);
}

function updateLivePreview() {
  const previewImg = document.getElementById("wpLivePreviewImg");
  const previewOverlay = document.getElementById("wpLivePreviewOverlay");
  if (!previewImg || !previewOverlay) return;

  if (wallpaperModalState.selectedUrl) {
    previewImg.style.backgroundImage = `url("${wallpaperModalState.selectedUrl}")`;
    previewImg.style.filter = `blur(${wallpaperModalState.blur}px)`;

    const alpha = (wallpaperModalState.dimming / 100).toFixed(2);
    if (wallpaperModalState.tintMode === 'light') {
      previewOverlay.style.backgroundColor = `rgba(255, 255, 255, ${alpha})`;
      previewOverlay.style.backdropFilter = `none`;
    } else if (wallpaperModalState.tintMode === 'glass') {
      previewOverlay.style.backgroundColor = `rgba(15, 23, 42, ${Math.min(alpha, 0.45)})`;
      previewOverlay.style.backdropFilter = `blur(12px)`;
    } else {
      previewOverlay.style.backgroundColor = `rgba(8, 12, 20, ${alpha})`;
      previewOverlay.style.backdropFilter = `none`;
    }
  } else {
    previewImg.style.backgroundImage = "none";
    previewOverlay.style.backgroundColor = "rgba(8, 12, 20, 0.85)";
  }
}

function saveWallpaperFromModal() {
  if (!wallpaperModalState.selectedUrl) {
    if (typeof showNotifToast === 'function') showNotifToast("Please select or upload an image first", "info");
    else nexaAlert("Please select or upload an image first");
    return;
  }

  const config = {
    url: wallpaperModalState.selectedUrl,
    blur: wallpaperModalState.blur,
    dimming: wallpaperModalState.dimming,
    tintMode: wallpaperModalState.tintMode
  };

  if (wallpaperModalState.scope === 'current' && selectedUser) {
    perChatWallpapers[selectedUser.uid] = config;
    if (typeof showNotifToast === 'function') showNotifToast(`Wallpaper updated for chat with ${selectedUser.displayName}`, "success");
  } else {
    globalWallpaper = config;
    if (typeof showNotifToast === 'function') showNotifToast("Global chat wallpaper saved for all chats", "success");
  }

  savePrefs();
  applyCurrentWallpaper();
  closeWallpaperModal();
}

function removeActiveWallpaper() {
  if (wallpaperModalState.scope === 'current' && selectedUser) {
    delete perChatWallpapers[selectedUser.uid];
    if (typeof showNotifToast === 'function') showNotifToast(`Custom wallpaper removed for ${selectedUser.displayName}`, "info");
  } else {
    globalWallpaper = null;
    if (typeof showNotifToast === 'function') showNotifToast("Global chat wallpaper removed", "info");
  }
  savePrefs();
  applyCurrentWallpaper();
  closeWallpaperModal();
}

function resetCurrentChatWallpaper() {
  if (!selectedUser) return;
  delete perChatWallpapers[selectedUser.uid];
  savePrefs();
  applyCurrentWallpaper();
  if (typeof showNotifToast === 'function') showNotifToast("Reset chat background to default", "info");
}

/* =========================================================================
   CHAT ACTIONS: mute / favorite / clear / search
   ========================================================================= */
function muteChat() {
  if (!selectedUser) return;
  mutedChats[selectedUser.uid] = !mutedChats[selectedUser.uid];
  document.getElementById("muteText").textContent = mutedChats[selectedUser.uid] ? "Unmute Notifications" : "Mute Notifications";
  const mi = document.getElementById("muteIcon");
  if (mi) mi.innerHTML = `<i data-lucide="${mutedChats[selectedUser.uid] ? 'bell' : 'bell-off'}" style="width: 16px; height: 16px;"></i>`;
  if (window.lucide) lucide.createIcons();
  savePrefs();
}

function favoriteChat() {
  if (!selectedUser) return;
  favoritedChats[selectedUser.uid] = !favoritedChats[selectedUser.uid];
  const fi = document.getElementById("favIcon");
  if (fi) fi.innerHTML = '<i data-lucide="star" style="width: 16px; height: 16px;"></i>';
  if (window.lucide) lucide.createIcons();
  savePrefs();
  renderUsers();
}

async function clearChat() {
  if (!selectedUser || !await nexaConfirm("All messages in this chat will be deleted for both of you. This cannot be undone.", { title: "Clear all messages?", okLabel: "Clear All", danger: true })) return;
  const me = currentUser.uid;
  const other = selectedUser.uid;
  try {
    // Delete the WHOLE conversation, not just the loaded window — BOTH sides'
    // messages, so "Clear" clears the chat on the peer's device too (WhatsApp
    // "Clear chat" deletes the thread for both). Rules allow either party of a
    // conversation to delete its docs.
    const queries = [
      db.collection("chats").where("from", "==", me).where("to", "==", other).get()
    ];
    if (!isSelfChat()) {
      queries.push(db.collection("chats").where("from", "==", other).where("to", "==", me).get());
    }
    const snaps = await Promise.all(queries);
    const refs = [];
    const seen = new Set();
    snaps.forEach(snap => snap.forEach(d => {
      if (!seen.has(d.id)) {
        seen.add(d.id);
        refs.push(d.ref);
      }
    }));
    // Firestore batches cap at 500 writes — chunk to be safe.
    for (let i = 0; i < refs.length; i += 400) {
      const batch = db.batch();
      refs.slice(i, i + 400).forEach(ref => batch.delete(ref));
      await batch.commit();
    }
    // Drop locally held history too — the live listener only prunes the
    // newest window, not the paged-in older messages.
    _olderMsgsA = [];
    _olderMsgsB = [];
    renderMessageList();
  } catch (e) {
    console.error("clearChat error:", e);
  }
}

function openSearchModal() {
  document.getElementById("searchModal").classList.add("active");
  document.getElementById("searchInput").focus();
}

function closeSearchModal() {
  document.getElementById("searchModal").classList.remove("active");
  document.getElementById("searchResults").innerHTML = "";
  document.getElementById("searchInput").value = "";
}

// Full-history search pool, cached per chat for 60s so every keystroke
// doesn't re-download the whole conversation.
let _searchPoolCache = { chatUid: null, fetchedAt: 0, pool: [] };
let _searchDebounce = null;

function searchMessages() {
  clearTimeout(_searchDebounce);
  _searchDebounce = setTimeout(runMessageSearch, 250);
}

async function runMessageSearch() {
  const q = document.getElementById("searchInput").value.trim().toLowerCase();
  const box = document.getElementById("searchResults");
  box.innerHTML = "";
  if (!q || !selectedUser) return;

  let pool = allMessages;
  try {
    const chatUid = selectedUser.uid;
    if (_searchPoolCache.chatUid !== chatUid || Date.now() - _searchPoolCache.fetchedAt > 60000) {
      const me = currentUser.uid;
      const queries = [
        db.collection("chats").where("from", "==", me).where("to", "==", chatUid).get()
      ];
      if (!isSelfChat()) {
        queries.push(db.collection("chats").where("from", "==", chatUid).where("to", "==", me).get());
      }
      const snaps = await Promise.all(queries);
      const map = new Map();
      snaps.forEach(snap => snap.forEach(d => map.set(d.id, { id: d.id, ...d.data() })));
      _searchPoolCache = { chatUid, fetchedAt: Date.now(), pool: [...map.values()] };
    }
    pool = _searchPoolCache.pool;
  } catch (e) {
    console.warn("Search full-history fetch failed, using loaded messages:", e);
  }

  const found = pool
    .filter(m => m.text && m.text.toLowerCase().includes(q))
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
    .slice(0, 50);
  if (!found.length) {
    box.innerHTML = '<div style="text-align: center; color: var(--text-3); padding: 24px; font-size: 13px;">No results</div>';
    return;
  }
  found.forEach(m => {
    const el = document.createElement("div");
    el.className = "search-result";
    const author = m.from === currentUser.uid ? "You" : escapeHtml(selectedUser?.displayName || "User");
    el.innerHTML = `<div class="res-author">${author}</div><div class="res-text">${escapeHtml(m.text)}</div>`;
    el.addEventListener("click", () => { scrollToMsg(m.id); closeSearchModal(); });
    box.appendChild(el);
  });
}

/* =========================================================================
   INCOMING MESSAGE NOTIFICATIONS (global — this is fine as a single
   listener set up once at login; it does not touch the open-chat DOM)
   ========================================================================= */
function listenIncoming() {
  db.collection("chats").where("to", "==", currentUser.uid).where("status", "==", "sent").onSnapshot(snap => {
    snap.docChanges().forEach(change => {
      if (change.type !== "added") return;
      const msg = change.doc.data();
      const uid = msg.from;
      if (blockedUsers[uid]) return;
      // Skip self-chat messages — they're handled by the self-chat listener,
      // not as incoming notifications (don't toast yourself).
      if (uid === currentUser.uid) {
        db.collection("chats").doc(change.doc.id).update({ status: "delivered" });
        return;
      }
      if (deletedChats[uid]) {
        delete deletedChats[uid];
        saveDeletedChats();
      }
      const preview = msgPreviewText(msg, { none: "New message" });
      if (!latestMsgTime[uid] || msg.createdAt > latestMsgTime[uid]) {
        latestMsgTime[uid] = msg.createdAt;
        latestMsgText[uid] = preview;
        saveLatestMsgState();
      }
      if (!selectedUser || selectedUser.uid !== uid) {
        if (!mutedChats[uid] && notificationSettings.messages) {
          const senderUser = allUsersData.find(u => u.uid === uid);
          const name = senderUser ? (senderUser.displayName || "User") : "Nexa User";
          showNotifToast(`${name}: You have received a new message`, 'info');
          // In-app notification history (deduped with FCM via the stable
          // message id below — recordNotificationHistory keeps the last 50).
          recordNotificationHistory({
            icon: notifHistoryIconFor('message'),
            title: name,
            body: preview.slice(0, 120),
            at: msg.createdAt || Date.now(),
            target: { type: 'chat', uid: uid }
          });
        }
      }

      db.collection("chats").doc(change.doc.id).update({ status: "delivered" });
      renderUsers();
    });
  });
}

/* =========================================================================
   VOICE & VIDEO CALLING ENGINE (WebRTC + PeerJS + Firestore Signaling)
   ========================================================================= */
let nexaPeer = null;
let activeCall = null;
let localStream = null;
let remoteStream = null;
let callType = null;            // 'voice' | 'video'
let callDirection = null;       // 'outgoing' | 'incoming'
let callState = 'idle';         // 'idle' | 'ringing' | 'active' | 'ended'
let callStartTime = null;
let callTimerInterval = null;
let callSignalUnsub = null;
let incomingCallData = null;
let isMicMuted = false;
let isCameraOff = false;
let isSpeakerOn = true;
let currentFacingMode = 'user';
const CALL_TIMEOUT_MS = 45000;  // 45 seconds ring timeout
const MAX_RETRY_ATTEMPTS = 3;  // max PeerJS reconnect attempts
let callTimeoutTimer = null;
let vibrationInterval = null;

const NEXA_ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
  { urls: 'stun:stun3.l.google.com:19302' },
  { urls: 'stun:stun4.l.google.com:19302' },
  { urls: 'stun:global.stun.twilio.com:3478' },
  // TURN relays — STUN-only ICE CANNOT traverse symmetric NAT / CGNAT (mobile
  // carriers, hotel WiFi, most home routers behind an ISP NAT). Without TURN,
  // calls "connect" at the signaling level but no media flows → one-way/no
  // audio. OpenRelay public test creds — rate-limited; replace with your own
  // Metered/Twilio TURN for production.
  { urls: 'turn:openrelay.metered.ca:80', username: 'openrelayproject', credential: 'openrelayproject' },
  { urls: 'turn:openrelay.metered.ca:443', username: 'openrelayproject', credential: 'openrelayproject' },
  { urls: 'turn:openrelay.metered.ca:443?transport=tcp', username: 'openrelayproject', credential: 'openrelayproject' }
];

// ── Initialize PeerJS (called once on login) ──
function initPeerJS() {
  if (!currentUser) return;

  if (typeof Peer === 'undefined') {
    console.warn("⏳ Waiting for PeerJS script to load...");
    if (!document.getElementById("peerjs-dynamic-script")) {
      const script = document.createElement("script");
      script.id = "peerjs-dynamic-script";
      script.src = "https://unpkg.com/peerjs@1.5.4/dist/peerjs.min.js";
      script.onload = () => initPeerJS();
      script.onerror = () => {
        const fallbackScript = document.createElement("script");
        fallbackScript.src = "https://cdn.jsdelivr.net/npm/peerjs@1.5.4/dist/peerjs.min.js";
        fallbackScript.onload = () => initPeerJS();
        document.head.appendChild(fallbackScript);
      };
      document.head.appendChild(script);
    } else {
      setTimeout(initPeerJS, 500);
    }
    return;
  }

  if (nexaPeer && !nexaPeer.destroyed && nexaPeer.open && !nexaPeer.disconnected) {
    return;
  }

  if (nexaPeer && !nexaPeer.destroyed && nexaPeer.disconnected) {
    console.log('📞 PeerJS disconnected, attempting reconnect...');
    try { nexaPeer.reconnect(); return; } catch (e) {}
  }

  const sessionPeerId = 'nexa_user_' + currentUser.uid;

  if (nexaPeer && !nexaPeer.destroyed) {
    try { nexaPeer.destroy(); } catch (e) {}
  }

  nexaPeer = new Peer(sessionPeerId, {
    debug: 0,
    config: {
      iceServers: NEXA_ICE_SERVERS
    }
  });

  nexaPeer.on('open', (id) => {
    console.log('📞 PeerJS connected with ID:', id);
    db.collection("users").doc(currentUser.uid).set({ peerId: id }, { merge: true });
  });

  nexaPeer.on('call', (incomingMediaCall) => {
    console.log('📞 Incoming PeerJS media call received from:', incomingMediaCall.peer);
    activeCall = incomingMediaCall;
    if (callState === 'active' && localStream) {
      // Attach stream handlers BEFORE answer() — PeerJS can fire `stream`
      // synchronously during answer(), and attaching after means the remote
      // audio/video fires into zero listeners → "I hear them but can't see them".
      setupCallStreamHandlers(incomingMediaCall);
      incomingMediaCall.answer(localStream);
    }
  });

  nexaPeer.on('error', (err) => {
    console.warn('⚠ PeerJS error:', err.type, err.message);
    if (err.type === 'unavailable-id') {
      const fallbackId = 'nexa_user_' + currentUser.uid + '_' + Date.now();
      nexaPeer = new Peer(fallbackId, { debug: 0, config: { iceServers: NEXA_ICE_SERVERS } });
      nexaPeer.on('open', (id) => {
        db.collection("users").doc(currentUser.uid).set({ peerId: id }, { merge: true });
      });
      nexaPeer.on('call', (incomingMediaCall) => {
        activeCall = incomingMediaCall;
        if (callState === 'active' && localStream) {
          setupCallStreamHandlers(incomingMediaCall);
          incomingMediaCall.answer(localStream);
        }
      });
    }
  });

  nexaPeer.on('disconnected', () => {
    console.log('📞 PeerJS disconnected, reconnecting...');
    if (nexaPeer && !nexaPeer.destroyed) {
      try { nexaPeer.reconnect(); } catch (e) {}
    }
  });

  listenForIncomingCalls();
}

async function ensurePeerConnected() {
  if (!currentUser) return false;
  if (nexaPeer && !nexaPeer.destroyed && nexaPeer.open && !nexaPeer.disconnected) return true;

  initPeerJS();

  let attempts = 0;
  while ((!nexaPeer || nexaPeer.destroyed || !nexaPeer.open || nexaPeer.disconnected) && attempts < MAX_RETRY_ATTEMPTS) {
    if (nexaPeer && nexaPeer.disconnected && !nexaPeer.destroyed) {
      try { nexaPeer.reconnect(); } catch (e) {}
    }
    await new Promise(r => setTimeout(r, 100));
    attempts++;
  }

  return Boolean(nexaPeer && !nexaPeer.destroyed && nexaPeer.open && !nexaPeer.disconnected);
}

// ── Firestore Signaling: Listen for incoming calls ──
function listenForIncomingCalls() {
  if (!currentUser) return;
  if (callSignalUnsub) callSignalUnsub();

  callSignalUnsub = db.collection("calls")
    .where("to", "==", currentUser.uid)
    .where("status", "==", "ringing")
    .onSnapshot(snap => {
      snap.docChanges().forEach(change => {
        if (change.type === "added" || change.type === "modified") {
          const data = change.doc.data();
          if (data.status === "ringing" && callState === "idle") {
            incomingCallData = { id: change.doc.id, ...data };
            showIncomingCallUI(incomingCallData);
          }
        }
        if (change.type === "modified") {
          const data = change.doc.data();
          if (data.status === "ended" || data.status === "declined" || data.status === "missed") {
            if (callState === "ringing" && callDirection === "incoming") {
              cleanupCall();
            }
          }
        }
      });
    });
}

// ── Start a Call (Outgoing) ──
async function startCall(type) {
   if (!selectedUser) { showNotifToast("Select a user first", "error"); return; }
   // Prevent self calls
   if (selectedUser.uid === currentUser.uid) {
     showNotifToast("You cannot call yourself", "warning");
     return;
   }
   if (callState !== 'idle') { showNotifToast("Already in a call", "warning"); return; }
   if (callTimeoutTimer) clearTimeout(callTimeoutTimer);

  const peerReady = await ensurePeerConnected();
  if (!peerReady) {
    showNotifToast("Connecting call network... Please try again", "warning");
    return;
  }

  callType = type;  // 'voice' or 'video'
  callDirection = 'outgoing';
  callState = 'ringing';

  const peerName = selectedUser.displayName || "User";
  const peerPhoto = selectedUser.photo || "https://i.imgur.com/HeIi0wU.png";

  // Set up call UI
  document.getElementById("callPeerAvatar").src = peerPhoto;
  document.getElementById("callPeerName").textContent = peerName;
  document.getElementById("callStatusLabel").textContent = type === 'video' ? "Nexa Video Call" : "Nexa Voice Call";
  document.getElementById("callTimerDisplay").style.display = "none";
  document.getElementById("callProfileCard").style.display = "flex";
  document.getElementById("activeCallControls").style.display = "flex";
  document.getElementById("incomingCallControls").style.display = "none";
  document.getElementById("remoteVideo").classList.remove("active");
  document.getElementById("localVideoContainer").classList.remove("active");

  // Show call overlay
  document.getElementById("callOverlay").classList.add("active");
  document.getElementById("callConnectingSpinner").classList.remove("hidden");
  if (window.lucide) lucide.createIcons();

  // Play outgoing ringtone (samsung)
  playRingtone('outgoing');

  // Get local media stream
  try {
    const constraints = {
      audio: NEXA_AUDIO_CONSTRAINTS,
      video: type === 'video' ? { facingMode: currentFacingMode, width: { ideal: 1280 }, height: { ideal: 720 } } : false
    };
    localStream = await navigator.mediaDevices.getUserMedia(constraints);

    // Show local video PiP if video call
    if (type === 'video') {
      const localVid = document.getElementById("localVideo");
      localVid.srcObject = localStream;
      document.getElementById("localVideoContainer").classList.add("active");
    }
  } catch (err) {
    console.error("❌ Media access error:", err);
    showNotifToast("Cannot access " + (type === 'video' ? "camera" : "microphone") + ": " + err.message, "error");
    cleanupCall();
    return;
  }

  // Write call signal to Firestore
  const callDocId = `call_${currentUser.uid}_${selectedUser.uid}_${Date.now()}`;
  try {
    await db.collection("calls").doc(callDocId).set({
      from: currentUser.uid,
      to: selectedUser.uid,
      type: type,
      status: "ringing",
      callerName: document.getElementById("myName")?.textContent || "Nexa User",
      callerPhoto: document.getElementById("myPic")?.src || "https://i.imgur.com/HeIi0wU.png",
      callerPeerId: nexaPeer.id,
      createdAt: Date.now()
    });

    incomingCallData = { id: callDocId };

    // Listen for call status changes (answer / decline)
    listenCallStatus(callDocId);

    // Set timeout for unanswered call
    callTimeoutTimer = setTimeout(() => {
      if (callState === 'ringing') {
        db.collection("calls").doc(callDocId).update({ status: "missed" }).catch(() => {});
        logCallToChat('missed', callType, 0);
        showNotifToast("Call not answered", "info");
        cleanupCall();
      }
    }, CALL_TIMEOUT_MS);

  } catch (err) {
    console.error("❌ Error creating call signal:", err);
    showNotifToast("Failed to start call", "error");
    cleanupCall();
  }
}

// ── Listen for call status changes ──
function listenCallStatus(callDocId) {
  const unsub = db.collection("calls").doc(callDocId).onSnapshot(doc => {
    if (!doc.exists) return;
    const data = doc.data();

    // If still ringing, keep listening
    if (data.status === "ringing") {
      return;
    }

    // Call answered – handle caller side only (callee already handled in answerCall)
    if (data.status === "answered") {
      // Caller side – initiate PeerJS call to the callee
      if (callDirection === "outgoing" && callState === "ringing") {
        stopRingtone();
        clearTimeout(callTimeoutTimer);
        callState = "active";
        document.getElementById("callStatusLabel").textContent = "Connected";
        document.getElementById("callConnectingSpinner").classList.add("hidden");
        const recipientPeerId = data.receiverPeerId;
        if (recipientPeerId && localStream) {
          activeCall = nexaPeer.call(recipientPeerId, localStream);
          setupCallStreamHandlers(activeCall);
        }
        startCallTimer();
      }
      // If callState is already 'active' (callee side), just ignore - call is working
      return;
    }

    // Outgoing call declined
    if (data.status === "declined") {
      if (callState === "ringing" && callDirection === "outgoing") {
        stopRingtone();
        clearTimeout(callTimeoutTimer);
        showNotifToast("Call declined", "info");
        logCallToChat('declined', callType, 0);
        cleanupCall();
      }
      unsub();
      return;
    }

    // Call missed (no answer within timeout)
    if (data.status === "missed") {
      if (callState !== "active") {
        cleanupCall();
      }
      unsub();
      return;
    }

    // Call ended after active conversation
    if (data.status === "ended") {
      const duration = callStartTime ? Math.floor((Date.now() - callStartTime) / 1000) : 0;
      if (callState === "active") {
        logCallToChat('completed', callType, duration);
      }
      cleanupCall();
      unsub();
      return;
    }

    // Call failed (e.g., PeerJS error)
    if (data.status === "failed") {
      if (callState === "ringing") {
        showNotifToast("Call failed. Please try again.", "error");
      }
      cleanupCall();
      unsub();
      return;
    }

    // Unknown status – just keep listening, do NOT cleanupCall
  });
}

// ── Show Incoming Call UI ──
function showIncomingCallUI(data) {
  callDirection = 'incoming';
  callState = 'ringing';
  callType = data.type || 'voice';
  incomingCallData = data;

  const peerName = data.callerName || "Unknown";
  const peerPhoto = data.callerPhoto || "https://i.imgur.com/HeIi0wU.png";

  document.getElementById("callPeerAvatar").src = peerPhoto;
  document.getElementById("callPeerName").textContent = peerName;
  document.getElementById("callStatusLabel").textContent = data.type === 'video' ? "Nexa Video Call" : "Nexa Voice Call";
  document.getElementById("callTimerDisplay").style.display = "none";
  document.getElementById("callProfileCard").style.display = "flex";
  document.getElementById("activeCallControls").style.display = "none";
  document.getElementById("incomingCallControls").style.display = "flex";
  document.getElementById("remoteVideo").classList.remove("active");
  document.getElementById("localVideoContainer").classList.remove("active");

  document.getElementById("callOverlay").classList.add("active");
  if (window.lucide) lucide.createIcons();

  // Play incoming ringtone (iphone)
  playRingtone('incoming');

  // Vibrate device
  if (navigator.vibrate) {
    vibrationInterval = setInterval(() => {
      navigator.vibrate([400, 200, 400, 200, 400]);
    }, 2000);
    navigator.vibrate([400, 200, 400, 200, 400]);
  }

  // Auto-decline after timeout
  callTimeoutTimer = setTimeout(() => {
    if (callState === 'ringing' && callDirection === 'incoming') {
      rejectCall();
    }
  }, CALL_TIMEOUT_MS);
}

// ── Answer Incoming Call ──
async function answerCall() {
  if (!incomingCallData || callState !== 'ringing') return;

  stopRingtone();
  clearTimeout(callTimeoutTimer);
  if (vibrationInterval) { clearInterval(vibrationInterval); vibrationInterval = null; }
  if (navigator.vibrate) navigator.vibrate(0);

  // Keep callState as 'ringing' until Firestore update and PeerJS media exchange complete
  // Switch to active controls
  document.getElementById("activeCallControls").style.display = "flex";
  document.getElementById("incomingCallControls").style.display = "none";
  document.getElementById("callStatusLabel").textContent = "Connecting…";

  // Get local media
  try {
    const constraints = {
      audio: NEXA_AUDIO_CONSTRAINTS,
      video: callType === 'video' ? { facingMode: currentFacingMode, width: { ideal: 1280 }, height: { ideal: 720 } } : false
    };
    localStream = await navigator.mediaDevices.getUserMedia(constraints);

    if (callType === 'video') {
      const localVid = document.getElementById("localVideo");
      localVid.srcObject = localStream;
      document.getElementById("localVideoContainer").classList.add("active");
    }
  } catch (err) {
    console.error("❌ Media access error on answer:", err);
    showNotifToast("Cannot access " + (callType === 'video' ? "camera" : "microphone"), "error");
    rejectCall();
    return;
  }

  // Now set state to active AFTER media is acquired
  callState = 'active';

  // Answer the PeerJS call if it already came in
  if (activeCall) {
    // Attach handlers BEFORE answer() — PeerJS can fire `stream`
    // synchronously during answer(). Attaching after = no video/audio.
    setupCallStreamHandlers(activeCall);
    activeCall.answer(localStream);
  } else {
    // Wait for PeerJS call to arrive
    nexaPeer.on('call', (mediaCall) => {
      activeCall = mediaCall;
      setupCallStreamHandlers(mediaCall);
      mediaCall.answer(localStream);
    });
  }

  // Update Firestore signal to "answered" AFTER answering PeerJS call
  // This way the caller gets receiverPeerId and initiates nexaPeer.call()
  try {
    await db.collection("calls").doc(incomingCallData.id).update({
      status: "answered",
      receiverPeerId: nexaPeer.id,
      answeredAt: Date.now()
    });
  } catch (err) {
    console.error("Error updating call status:", err);
  }

  // Listen for further status changes (ended, etc.)
  listenCallStatus(incomingCallData.id);
  startCallTimer();
  document.getElementById("callStatusLabel").textContent = "Connected";
  document.getElementById("callConnectingSpinner").classList.add("hidden");
}

// ── Reject Incoming Call ──
async function rejectCall() {
  stopRingtone();
  clearTimeout(callTimeoutTimer);
  if (vibrationInterval) { clearInterval(vibrationInterval); vibrationInterval = null; }
  if (navigator.vibrate) navigator.vibrate(0);

  if (incomingCallData && incomingCallData.id) {
    try {
      await db.collection("calls").doc(incomingCallData.id).update({
        status: "declined",
        declinedAt: Date.now()
      });
    } catch (err) {
      console.error("Error declining call:", err);
    }
  }

  cleanupCall();
}

// ── End Active Call ──
async function endCall() {
  stopRingtone();
  clearTimeout(callTimeoutTimer);
  if (vibrationInterval) { clearInterval(vibrationInterval); vibrationInterval = null; }
  if (navigator.vibrate) navigator.vibrate(0);

  const duration = callStartTime ? Math.floor((Date.now() - callStartTime) / 1000) : 0;

  if (incomingCallData && incomingCallData.id) {
    try {
      await db.collection("calls").doc(incomingCallData.id).update({
        status: "ended",
        endedAt: Date.now(),
        duration: duration
      });
    } catch (err) {
      console.error("Error ending call:", err);
    }
  }

  if (callState === 'active' && duration > 0) {
    logCallToChat('completed', callType, duration);
  } else if (callState === 'ringing' && callDirection === 'outgoing') {
    logCallToChat('cancelled', callType, 0);
  }

  cleanupCall(true); // keep UI briefly to show duration
}

// ── Set up PeerJS media stream handlers ──
function setupCallStreamHandlers(mediaCall) {
  // Attach the PeerJS 'stream' handler immediately. PeerJS can fire this
  // synchronously during answer(), so this MUST be registered before answer().
  mediaCall.on('stream', (stream) => {
    console.log('📞 Remote stream received:', stream.getTracks().map(t => t.kind).join(','));
    remoteStream = stream;

    // Always pipe remote audio through the dedicated <audio> element
    // The <video id="remoteVideo"> is display:none during voice calls
    // and browsers won't play audio from a hidden video element
    const remoteAudio = document.getElementById("remoteCallAudio");
    if (remoteAudio) {
      remoteAudio.srcObject = stream;
      remoteAudio.muted = !isSpeakerOn;
      remoteAudio.volume = 1.0;
      remoteAudio.play().catch(err => console.warn('📞 Remote audio play warning:', err));
    }

    const remoteVid = document.getElementById("remoteVideo");
    if (callType === 'video') {
      // For video calls: show remote video and pipe stream to video element too
      if (remoteVid) {
        remoteVid.srcObject = stream;
        remoteVid.muted = true; // audio comes from remoteCallAudio, avoid echo
        remoteVid.classList.add("active");
        remoteVid.play().catch(err => console.warn('📞 Remote video play warning:', err));
      }
      document.getElementById("callProfileCard").style.display = "none";
    } else {
      // For voice calls: hide video, show profile card
      if (remoteVid) remoteVid.classList.remove("active");
      document.getElementById("callProfileCard").style.display = "flex";
    }

    document.getElementById("callConnectingSpinner").classList.add("hidden");
    document.getElementById("callStatusLabel").textContent = "In call";
  });

  // Fallback: PeerJS's 'stream' may not fire for renegotiated/late tracks.
  // ontrack catches those and re-applies the stream to both elements.
  const wireOnTrack = () => {
    if (!mediaCall.peerConnection) return false;
    mediaCall.peerConnection.ontrack = (event) => {
      console.log('📞 Dynamic remote track added:', event.track.kind);
      // Use the event stream if available, else the remoteStream we already have.
      const stream = (event.streams && event.streams[0]) ? event.streams[0] : remoteStream;
      if (stream) {
        remoteStream = stream;
        const remoteAudio = document.getElementById("remoteCallAudio");
        if (remoteAudio && event.track.kind === 'audio') {
          remoteAudio.srcObject = stream;
          remoteAudio.play().catch(() => {});
        }
        const remoteVid = document.getElementById("remoteVideo");
        if (remoteVid && callType === 'video' && event.track.kind === 'video') {
          remoteVid.srcObject = stream;
          remoteVid.classList.add("active");
          remoteVid.play().catch(() => {});
          document.getElementById("callProfileCard").style.display = "none";
        }
      }
    };
    mediaCall.peerConnection.oniceconnectionstatechange = () => {
      const st = mediaCall.peerConnection.iceConnectionState;
      console.log('📞 ICE Connection State:', st);
      if (st === 'failed') {
        console.warn('⚠ ICE connection failed, attempting restart...');
        try { mediaCall.peerConnection.restartIce(); } catch (e) {}
      }
    };
    return true;
  };
  // peerConnection may not exist yet — retry until it's available.
  if (!wireOnTrack()) {
    let attempts = 0;
    const poll = setInterval(() => {
      if (wireOnTrack() || ++attempts > 10) clearInterval(poll);
    }, 200);
  }

  mediaCall.on('close', () => {
    console.log('📞 Call stream closed');
    if (callState === 'active') {
      const duration = callStartTime ? Math.floor((Date.now() - callStartTime) / 1000) : 0;
      logCallToChat('completed', callType, duration);
      cleanupCall();
    }
  });

  mediaCall.on('error', (err) => {
    console.error('📞 Call error:', err);
    showNotifToast("Call connection error", "error");
    document.getElementById("callConnectingSpinner").classList.add("hidden");
    cleanupCall();
  });
}

// ── Call Timer ──
function startCallTimer() {
  callStartTime = Date.now();
  document.getElementById("callTimerDisplay").style.display = "block";

  callTimerInterval = setInterval(() => {
    const elapsed = Math.floor((Date.now() - callStartTime) / 1000);
    const mins = Math.floor(elapsed / 60).toString().padStart(2, '0');
    const secs = (elapsed % 60).toString().padStart(2, '0');
    const timeStr = `${mins}:${secs}`;

    document.getElementById("callTimerDisplay").textContent = timeStr;
    document.getElementById("floatingCallTimer").textContent = timeStr;
  }, 1000);
}

// ── Ringtone Control ──
function playRingtone(type) {
  stopRingtone();
  try {
    if (type === 'incoming') {
      const ring = document.getElementById("ringtoneIncoming");
      ring.currentTime = 0;
      ring.volume = 1;
      ring.play().catch(e => console.warn("Incoming ringtone play error:", e));
    } else {
      const ring = document.getElementById("ringtoneOutgoing");
      ring.currentTime = 0;
      ring.volume = 0.7;
      ring.play().catch(e => console.warn("Outgoing ringtone play error:", e));
    }
  } catch (e) {
    console.warn("Ringtone error:", e);
  }
}

function stopRingtone() {
  try {
    const incoming = document.getElementById("ringtoneIncoming");
    if (incoming) { incoming.pause(); incoming.currentTime = 0; }
    const outgoing = document.getElementById("ringtoneOutgoing");
    if (outgoing) { outgoing.pause(); outgoing.currentTime = 0; }
  } catch (e) {}
}

// ── Media Controls ──
function toggleMuteMic() {
  if (!localStream) return;
  isMicMuted = !isMicMuted;
  localStream.getAudioTracks().forEach(t => { t.enabled = !isMicMuted; });
  const btn = document.getElementById("btnMuteMic");
  btn.classList.toggle("muted", isMicMuted);
  showNotifToast(isMicMuted ? "🔇 Mic muted" : "🔊 Mic unmuted", "info");
}

function toggleVideoCamera() {
  if (!localStream) return;
  const videoTracks = localStream.getVideoTracks();
  if (videoTracks.length === 0) {
    // No video track — try adding one
    addVideoTrack();
    return;
  }
  isCameraOff = !isCameraOff;
  videoTracks.forEach(t => { t.enabled = !isCameraOff; });
  const btn = document.getElementById("btnToggleVideo");
  btn.classList.toggle("off", isCameraOff);

  if (isCameraOff) {
    document.getElementById("localVideoContainer").classList.remove("active");
  } else {
    document.getElementById("localVideoContainer").classList.add("active");
  }
  showNotifToast(isCameraOff ? "📷 Camera off" : "📷 Camera on", "info");
}

async function addVideoTrack() {
  try {
    const videoStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: currentFacingMode, width: { ideal: 1280 }, height: { ideal: 720 } }
    });
    const videoTrack = videoStream.getVideoTracks()[0];
    localStream.addTrack(videoTrack);

    document.getElementById("localVideo").srcObject = localStream;
    document.getElementById("localVideoContainer").classList.add("active");

    // Replace track on active call
    if (activeCall && activeCall.peerConnection) {
      const sender = activeCall.peerConnection.getSenders().find(s => s.track && s.track.kind === 'video');
      if (sender) {
        sender.replaceTrack(videoTrack);
      } else {
        activeCall.peerConnection.addTrack(videoTrack, localStream);
      }
    }

    isCameraOff = false;
    document.getElementById("btnToggleVideo").classList.remove("off");
    callType = 'video';
    showNotifToast("📷 Camera on", "info");
  } catch (err) {
    showNotifToast("Cannot access camera: " + err.message, "error");
  }
}

async function flipCamera() {
  if (!localStream) return;
  currentFacingMode = currentFacingMode === 'user' ? 'environment' : 'user';

  try {
    const newStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: currentFacingMode, width: { ideal: 1280 }, height: { ideal: 720 } }
    });
    const newTrack = newStream.getVideoTracks()[0];

    // Replace in local stream
    const oldTrack = localStream.getVideoTracks()[0];
    if (oldTrack) {
      localStream.removeTrack(oldTrack);
      oldTrack.stop();
    }
    localStream.addTrack(newTrack);
    document.getElementById("localVideo").srcObject = localStream;

    // Replace in PeerConnection
    if (activeCall && activeCall.peerConnection) {
      const sender = activeCall.peerConnection.getSenders().find(s => s.track && s.track.kind === 'video');
      if (sender) sender.replaceTrack(newTrack);
    }

    showNotifToast("📷 Camera flipped", "info");
  } catch (err) {
    showNotifToast("Cannot flip camera: " + err.message, "error");
  }
}

function toggleCallSpeaker() {
  isSpeakerOn = !isSpeakerOn;
  const remoteVid = document.getElementById("remoteVideo");
  if (remoteVid) {
    remoteVid.muted = !isSpeakerOn;
    remoteVid.volume = isSpeakerOn ? 1.0 : 0.0;
  }
  // Voice calls play audio through the dedicated <audio> element, so mute
  // that too — otherwise speaker toggle has no effect on voice-only calls.
  const remoteAudio = document.getElementById("remoteCallAudio");
  if (remoteAudio) {
    remoteAudio.muted = !isSpeakerOn;
    remoteAudio.volume = isSpeakerOn ? 1.0 : 0.0;
  }

  const btn = document.getElementById("callSpeakerBtn");
  if (btn) btn.classList.toggle("active", isSpeakerOn);
  showNotifToast(isSpeakerOn ? "🔊 Speaker on" : "🔇 Speaker off", "info");
}

// ── Minimize / Maximize Call Overlay ──
function minimizeCallOverlay() {
  if (callState !== 'active') return;
  document.getElementById("callOverlay").classList.remove("active");

  const bar = document.getElementById("floatingCallBar");
  const peerName = document.getElementById("callPeerName").textContent;
  const peerPhoto = document.getElementById("callPeerAvatar").src;
  document.getElementById("floatingCallName").textContent = peerName;
  document.getElementById("floatingCallAvatar").src = peerPhoto;
  bar.classList.add("active");

  if (window.lucide) lucide.createIcons();
}

function maximizeCallOverlay() {
  document.getElementById("floatingCallBar").classList.remove("active");
  document.getElementById("callOverlay").classList.add("active");
  if (window.lucide) lucide.createIcons();
}

// ── Cleanup Call ──
function cleanupCall() {
  stopRingtone();
  clearTimeout(callTimeoutTimer);
  clearInterval(callTimerInterval);
  if (vibrationInterval) { clearInterval(vibrationInterval); vibrationInterval = null; }
  if (navigator.vibrate) navigator.vibrate(0);

  // Close PeerJS call
  if (activeCall) {
    try { activeCall.close(); } catch (e) {}
    activeCall = null;
  }

  // Stop all local media tracks
  if (localStream) {
    localStream.getTracks().forEach(t => t.stop());
    localStream = null;
  }

  remoteStream = null;

  // Reset UI
  document.getElementById("callOverlay").classList.remove("active");
  document.getElementById("floatingCallBar").classList.remove("active");
  document.getElementById("remoteVideo").classList.remove("active");
  document.getElementById("localVideoContainer").classList.remove("active");
  document.getElementById("remoteVideo").srcObject = null;
  document.getElementById("localVideo").srcObject = null;

  callState = 'idle';
  callDirection = null;
  callStartTime = null;
  incomingCallData = null;
  isMicMuted = false;
  isCameraOff = false;
}

// ── Log Call to Chat ──
function logCallToChat(result, type, durationSec) {
  if (!currentUser) return;

  const otherUid = callDirection === 'outgoing'
    ? (selectedUser ? selectedUser.uid : null)
    : (incomingCallData ? incomingCallData.from : null);

  if (!otherUid) return;

  let emoji = type === 'video' ? '📹' : '📞';
  let text = '';
  if (result === 'completed') {
    const mins = Math.floor(durationSec / 60);
    const secs = durationSec % 60;
    text = `${emoji} ${type === 'video' ? 'Video' : 'Voice'} call • ${mins}m ${secs.toString().padStart(2, '0')}s`;
  } else if (result === 'missed') {
    emoji = '🚫';
    text = `${emoji} Missed ${type === 'video' ? 'video' : 'voice'} call`;
  } else if (result === 'declined') {
    text = `${emoji} ${type === 'video' ? 'Video' : 'Voice'} call declined`;
  } else if (result === 'cancelled') {
    text = `${emoji} ${type === 'video' ? 'Video' : 'Voice'} call cancelled`;
  }

  if (text) {
    db.collection("chats").add({
      from: currentUser.uid,
      to: otherUid,
      text: text,
      callLog: true,
      callType: type,
      callResult: result,
      callDuration: durationSec,
      createdAt: Date.now(),
      read: false,
      status: "sent"
    }).catch(err => console.warn("Error logging call:", err));
  }
}

// ── Public Entry Points (called from chat header buttons) ──
async function openVoiceCall() {
  if (!selectedUser) { showNotifToast("Select a user first", "error"); return; }
  if (isSelfChat()) { showNotifToast("You can't call yourself", "info"); return; }
  if (blockedUsers[selectedUser.uid]) { showNotifToast("You blocked this contact. Unblock them to call.", "error"); return; }
  startCall('voice');
}

function openCallModal(type) {
  if (!selectedUser) { showNotifToast("Select a user first", "error"); return; }
  if (isSelfChat()) { showNotifToast("You can't call yourself", "info"); return; }
  if (blockedUsers[selectedUser.uid]) { showNotifToast("You blocked this contact. Unblock them to call.", "error"); return; }
  startCall(type || 'video');
}

function openUserProfile() {
  if (!selectedUser) { nexaAlert("Select a user first"); return; }
  // "Message yourself" is your OWN profile. It must render exactly like the
  // profile you reach from Settings, cover included — the synthetic self
  // contact carries no coverUrl, so showing it directly dropped the cover back
  // to the default gradient.
  if (isSelfChat()) { openMyProfile(); return; }
  // The full profile page is now the single profile surface. It reads the
  // already-loaded users cache, so this is still read-free.
  if (typeof nexaProfileShow === 'function') { nexaProfileShow(selectedUser); return; }
  const u = selectedUser;
  const photo = u.photo || "https://i.imgur.com/HeIi0wU.png";

  document.getElementById('userProfileAvatar').src = photo;
  document.getElementById('userProfileName').textContent = u.displayName || u.name || 'User';
  const profHandle = document.getElementById('userProfileHandle');
  if (profHandle) {
    const uh = u.username || u.usernameField || '';
    profHandle.textContent = uh ? '@' + uh : '';
  }

  // Presence / status from the shared cache (timestamp-based).
  const pData = userPresenceCache[u.uid] || {};
  const online = isUserOnline(pData);
  const status = pData.status || (online ? 'online' : 'offline');
  const statusEl = document.getElementById('userProfileStatus');
  if (online && status === 'online') {
    statusEl.innerHTML = '<span style="color:var(--online)">● online</span>';
  } else if (online && status === 'away') {
    statusEl.innerHTML = '<span style="color:#facc15">● away</span>';
  } else {
    statusEl.innerHTML = '<span style="color:var(--text-3)">last seen ' + formatLastSeen(pData.lastSeen || 0) + '</span>';
  }

  // Bio / username / phone if present in the user doc.
  const bio = u.bio || u.about || '';
  const username = u.username || u.usernameField || '';
  const bioEl = document.getElementById('userProfileBio');
  if (bio) {
    bioEl.innerHTML = linkify(bio);
  } else if (username) {
    bioEl.innerHTML = '<span style="color:var(--text-3)">@</span>' + escapeHtml(username);
  } else {
    bioEl.textContent = 'Hey! I am using Nexa.';
  }

  // Fetch the user's 24h profile note (if any).
  const noteEl = document.getElementById('userProfileNote');
  if (noteEl) noteEl.innerHTML = '<div style="color:var(--text-3);font-size:12px;">Loading note…</div>';
  fetchUserNote(u.uid).then(noteText => {
    if (!noteEl) return;
    if (noteText) {
      noteEl.innerHTML = '<i data-lucide="file-text" style="width: 13px; height: 13px; vertical-align: -2px; color: var(--text-3);"></i> ' + linkify(noteText);
      if (window.lucide) lucide.createIcons();
    } else {
      noteEl.innerHTML = '';
    }
  });

  updateBlockButtonUI();
  const actions = document.getElementById('userProfileActions');
  if (actions) actions.style.display = '';
  document.getElementById('userProfileModal').classList.add('active');
}

function closeUserProfile() {
  document.getElementById('userProfileModal').classList.remove('active');
}

function closeUserProfile(event) {
  if (event && event.target !== document.getElementById('userProfileModal')) return;
  document.getElementById('userProfileModal').classList.remove('active');
}

// Open YOUR OWN profile from the header button. Reads straight from the
// already-loaded users cache — no Firestore read. Self-view hides the
// call/message/block actions (you cannot call or message yourself).
function openMyProfile() {
  if (!currentUser) return;
  if (typeof nexaProfileOpen === 'function') { nexaProfileOpen(currentUser.uid); return; }
  const mine = (allUsersData || []).find(u => u && u.uid === currentUser.uid) || {};
  const photo = mine.photo || currentUser.photoURL || "https://i.imgur.com/HeIi0wU.png";
  document.getElementById('userProfileAvatar').src = safeMediaUrl(photo) || "https://i.imgur.com/HeIi0wU.png";
  document.getElementById('userProfileName').textContent = mine.displayName || currentUser.displayName || 'You';
  const profHandle = document.getElementById('userProfileHandle');
  if (profHandle) {
    const uh = mine.username || '';
    profHandle.textContent = uh ? '@' + uh : '';
  }
  const statusEl = document.getElementById('userProfileStatus');
  if (statusEl) statusEl.innerHTML = '<span style="color:var(--online)">● this is you</span>';
  const bio = mine.bio || mine.about || '';
  const bioEl = document.getElementById('userProfileBio');
  if (bio) bioEl.innerHTML = linkify(bio);
  else bioEl.textContent = 'Hey! I am using Nexa.';
  const noteEl = document.getElementById('userProfileNote');
  if (noteEl) noteEl.innerHTML = '';
  // Self-view: hide the interaction actions.
  const actions = document.getElementById('userProfileActions');
  if (actions) actions.style.display = 'none';
  document.getElementById('userProfileModal').classList.add('active');
  if (window.lucide) lucide.createIcons();
}

/* ═══════════════════════════════════════════════════════════════════════════
   FULL PROFILE PAGE  (2026-11)
   One profile surface for self AND others: cover, avatar, @handle, stats,
   bio, link, and a Videos | Liked grid. Read-quota conscious:
     • profile shell → reads the already-loaded users cache (ZERO reads)
     • stats         → cached counts on users/{uid}.followCounts (ZERO reads)
     • video grid    → cached in localStorage, live listener only while open
     • liked grid    → users/{uid}/liked_videos mirror (no collection-group)
   ═══════════════════════════════════════════════════════════════════════════ */

const NEXA_PROFILE_TTL_MS = 5 * 60 * 1000;   // grid cache freshness
const NEXA_VIDEO_GRID_MAX = 60;              // newest N videos shown per grid

let nxProfileUid = null;      // the uid currently displayed
let nxProfileData = null;     // cached user doc for the open profile
let nxProfileTabName = 'videos';
let nxProfileVideos = [];     // videos shown in the grid
let nxProfileUnsub = null;    // live listener for the OPEN profile's videos
let nxProfileSavedUnsub = null; // live listener for the (self) Saved grid
let nxProfileMomentsUnsub = null; // live listener for the Moments grid
let nxProfileLikesReceived = 0; // likes RECEIVED, shown in the stats row
let nxFollowSheetKind = 'followers';
let nxFollowSheetUid = null;
let nxEditCoverUrl = '';
let nxEditRecordLoaded = false;

// Resolve a token that may be a uid OR an @username → a user object from the
// in-memory directory, falling back to a single Firestore query for strangers
// who aren't in the chat list. Never opens a listener.
async function nexaResolveUser(token) {
  token = String(token || '').trim();
  if (!token) return null;
  const bare = token.replace(/^@/, '').toLowerCase();
  const list = allUsersData || [];
  let u = list.find(x => x && (x.uid === token || (x.username && x.username.toLowerCase() === bare)));
  if (u) return u;
  try {
    // Exact uid doc id first (cheapest, no index needed).
    const byId = await db.collection('users').doc(token).get();
    if (byId.exists) return Object.assign({ uid: token }, byId.data());
    const byName = await db.collection('users').where('username', '==', bare).limit(1).get();
    if (!byName.empty) {
      const d = byName.docs[0];
      return Object.assign({ uid: d.id }, d.data());
    }
  } catch (e) {
    if (window.nexaNoteQuotaError) window.nexaNoteQuotaError(e);
  }
  return null;
}

// Public entry: open a profile by uid or @username.
async function nexaProfileOpen(token) {
  if (!currentUser) return;
  const user = await nexaResolveUser(token);
  if (!user || !user.uid) {
    if (typeof showNotifToast === 'function') showNotifToast('Could not open that profile', 'error');
    return;
  }
  nexaProfileShow(user);
}

function nexaProfileShow(user) {
  nxProfileUid = user.uid;
  nxProfileData = user;
  nxProfileTabName = 'videos';
  nxProfileVideos = [];
  nxProfileLikesReceived = 0;
  if (nxProfileUnsub) { try { nxProfileUnsub(); } catch (e) {} nxProfileUnsub = null; }
  if (nxProfileSavedUnsub) { try { nxProfileSavedUnsub(); } catch (e) {} nxProfileSavedUnsub = null; }
  if (nxProfileMomentsUnsub) { try { nxProfileMomentsUnsub(); } catch (e) {} nxProfileMomentsUnsub = null; }

  const isSelf = (user.uid === currentUser.uid);
  // Saved is personal — the tab only exists on your own profile.
  const savedTab = document.getElementById('nxPtabSaved');
  if (savedTab) savedTab.style.display = isSelf ? '' : 'none';
  // Reset the tab count chips; the video grid repaints the Videos one, and the
  // Saved chip is filled by the cheap preload below.
  nexaSetTabCount('videos', 0);
  nexaSetTabCount('saved', 0);
  nexaSetTabCount('moments', 0);
  const photo = safeMediaUrl(user.photo || user.photoUrl || user.photoURL) || 'https://i.imgur.com/HeIi0wU.png';

  const coverEl = document.getElementById('nxProfileCover');
  if (coverEl) {
    const cover = safeMediaUrl(user.coverUrl || '');
    coverEl.style.backgroundImage = cover ? 'url("' + cover + '")' : '';
    // With a real photo the decorative wash steps back (see .has-photo).
    coverEl.classList.toggle('has-photo', !!cover);
  }
  const avEl = document.getElementById('nxProfileAvatar');
  if (avEl) avEl.src = photo;
  const avWrap = document.getElementById('nxProfileAvatarWrap');
  if (avWrap) avWrap.onclick = () => openProfilePic(photo, 'nxprofile');
  document.getElementById('nxProfileName').textContent = user.displayName || user.name || 'Nexa user';
  document.getElementById('nxProfileHandle').textContent = user.username ? '@' + user.username : '';

  // Presence line (from the shared cache — no read).
  const statusEl = document.getElementById('nxProfileStatus');
  if (statusEl) {
    if (isSelf) {
      statusEl.innerHTML = '<span style="color:var(--online)">● this is you</span>';
    } else {
      const p = (userPresenceCache || {})[user.uid];
      if (p && isUserOnline(p)) {
        statusEl.innerHTML = '<span style="color:var(--online)">● online</span>';
      } else {
        statusEl.textContent = p && p.lastSeen ? 'last seen ' + formatLastSeen(p.lastSeen) : '';
      }
    }
  }

  const bio = user.bio || user.about || '';
  const bioEl = document.getElementById('nxProfileBio');
  if (bioEl) { if (bio) bioEl.innerHTML = linkify(bio); else bioEl.textContent = isSelf ? 'Hey! I am using Nexa.' : ''; }

  const linkEl = document.getElementById('nxProfileLink');
  if (linkEl) {
    const link = String(user.link || '').trim();
    if (/^https?:\/\//i.test(link)) {
      linkEl.href = link;
      linkEl.textContent = link.replace(/^https?:\/\//i, '').replace(/\/$/, '');
      linkEl.style.display = '';
    } else {
      linkEl.style.display = 'none';
    }
  }

  // Stats from the cached denormalised counts (no read).
  const fc = user.followCounts || {};
  document.getElementById('nxStatFollowing').textContent = formatCount(fc.following || 0);
  document.getElementById('nxStatFollowers').textContent = formatCount(fc.followers || 0);
  document.getElementById('nxStatVideos').textContent = formatCount(user.videoCount || 0);
  const likesStatEl = document.getElementById('nxStatLikes');
  if (likesStatEl) likesStatEl.textContent = formatCount(user.likesReceived || 0);

  nexaRenderProfileActions(user, isSelf);
  nxProfileTab('videos');
  // The Likes stat = likes RECEIVED on this user's videos. One-shot, read-only.
  nexaLoadProfileLikes(user.uid, isSelf);
  // The Saved tab (self only) gets a cheap count chip from one tiny get.
  nexaPreloadMirrorCounts(user.uid, isSelf);

  const overlay = document.getElementById('nxProfilePage');
  if (overlay) overlay.classList.add('active');
  const scroll = document.getElementById('nxProfileScroll');
  if (scroll) scroll.scrollTop = 0;
  if (window.lucide) lucide.createIcons();
  // Only hit Firestore when we don't already have the counts from the users
  // listener — the common case (a connection) is a read-free profile open.
  if (!user.followCounts) _nexaProfileRefreshCounts(user.uid);
}

// Best-effort: refresh follow/video counts from the user doc so the stats are
// right even before the first profile ever loaded. One read per profile open
// (cached for the session by the users listener thereafter).
async function _nexaProfileRefreshCounts(uid) {
  try {
    const d = await db.collection('users').doc(uid).get();
    if (!d.exists) return;
    const data = d.data() || {};
    // Merge back into the directory so subsequent opens are read-free.
    const inList = (allUsersData || []).find(x => x && x.uid === uid);
    if (inList) Object.assign(inList, data);
    if (uid === nxProfileUid && nxProfileData) {
      Object.assign(nxProfileData, data);
      const fc = data.followCounts || {};
      document.getElementById('nxStatFollowing').textContent = formatCount(fc.following || 0);
      document.getElementById('nxStatFollowers').textContent = formatCount(fc.followers || 0);
      // (The Videos stat is owned by the grid loader, which knows the real count.)
      nexaRenderProfileActions(nxProfileData, uid === currentUser.uid);
    }
  } catch (e) {
    if (window.nexaNoteQuotaError) window.nexaNoteQuotaError(e);
  }
}

function nexaRenderProfileActions(user, isSelf) {
  const host = document.getElementById('nxProfileActions');
  if (!host) return;
  const esc = (s) => escapeHtml(String(s == null ? '' : s));
  const u = esc(user.uid);
  if (isSelf) {
    host.innerHTML =
      '<button class="nx-pa-btn primary" onclick="openEditProfile()"><i data-lucide="pencil" style="width:15px;height:15px;"></i> Edit profile</button>' +
      '<button class="nx-pa-btn" onclick="nexaShareProfile(\'' + u + '\')"><i data-lucide="share-2" style="width:15px;height:15px;"></i> Share</button>' +
      '<button class="nx-pa-btn" onclick="closeNexaProfile();switchTab(\'settings\')"><i data-lucide="settings" style="width:15px;height:15px;"></i> Settings</button>';
    return;
  }
  const rel = nexaRelationshipWith(user.uid);
  const isBlocked = !!(blockedUsers && blockedUsers[user.uid]);
  let followBtn;
  if (rel.following === 'accepted') {
    followBtn = '<button class="nx-pa-btn following" id="nxFollowBtn" onclick="nexaToggleFollow(\'' + u + '\')"><i data-lucide="user-check" style="width:15px;height:15px;"></i> Following</button>';
  } else if (rel.followsMe) {
    followBtn = '<button class="nx-pa-btn primary" id="nxFollowBtn" onclick="nexaToggleFollow(\'' + u + '\')"><i data-lucide="user-plus" style="width:15px;height:15px;"></i> Follow back</button>';
  } else {
    followBtn = '<button class="nx-pa-btn primary" id="nxFollowBtn" onclick="nexaToggleFollow(\'' + u + '\')"><i data-lucide="user-plus" style="width:15px;height:15px;"></i> Follow</button>';
  }
  const msgBtn = isConnectedTo(user.uid)
    ? '<button class="nx-pa-btn" onclick="closeNexaProfile();openConnectedChat(\'' + u + '\')"><i data-lucide="message-circle" style="width:15px;height:15px;"></i> Message</button>'
    : '<button class="nx-pa-btn" onclick="closeNexaProfile();sendConnectRequest(\'' + u + '\')"><i data-lucide="user-plus" style="width:15px;height:15px;"></i> Connect</button>';
  host.innerHTML = followBtn + msgBtn +
    '<button class="nx-pa-btn' + (isBlocked ? ' block' : '') + '" onclick="nexaProfileBlock(\'' + u + '\')"><i data-lucide="ban" style="width:15px;height:15px;"></i> ' + (isBlocked ? 'Unblock' : 'Block') + '</button>';
  if (window.lucide) lucide.createIcons();
}

function closeNexaProfile(event) {
  if (event && event.target !== document.getElementById('nxProfilePage')) return;
  const overlay = document.getElementById('nxProfilePage');
  if (overlay) overlay.classList.remove('active');
  if (nxProfileUnsub) { try { nxProfileUnsub(); } catch (e) {} nxProfileUnsub = null; }
  if (nxProfileSavedUnsub) { try { nxProfileSavedUnsub(); } catch (e) {} nxProfileSavedUnsub = null; }
  nxProfileUid = null;
}

function nxProfileTab(tab) {
  nxProfileTabName = tab || 'videos';
  // Saved is PERSONAL — never show it (or fall back to it) on someone else.
  const isSelf = !!(currentUser && nxProfileUid === currentUser.uid);
  if (nxProfileTabName === 'saved' && !isSelf) nxProfileTabName = 'videos';
  document.querySelectorAll('#nxProfileTabs .nx-ptab').forEach(b => {
    b.classList.toggle('active', b.getAttribute('data-tab') === nxProfileTabName);
  });
  const grid = document.getElementById('nxProfileGrid');
  if (!grid) return;
  // Every tab shares #nxProfileGrid, so drop whichever listener the previous
  // tab left running before starting the new one (the loaders also guard this,
  // but doing it here keeps a switch videos->saved from leaving the videos
  // listener alive behind the Saved grid).
  if (nxProfileUnsub) { try { nxProfileUnsub(); } catch (e) {} nxProfileUnsub = null; }
  if (nxProfileSavedUnsub) { try { nxProfileSavedUnsub(); } catch (e) {} nxProfileSavedUnsub = null; }
  if (nxProfileMomentsUnsub) { try { nxProfileMomentsUnsub(); } catch (e) {} nxProfileMomentsUnsub = null; }
  if (nxProfileTabName === 'saved') {
    nexaLoadSavedGrid(nxProfileUid);
  } else if (nxProfileTabName === 'moments') {
    nexaLoadMomentsGrid(nxProfileUid);
  } else {
    nexaLoadVideoGrid(nxProfileUid);
  }
  if (window.lucide) lucide.createIcons();
}

// Paint a tab's count chip (hidden at zero so a fresh profile stays clean).
function nexaSetTabCount(tab, n) {
  const elc = document.getElementById('nxPtabCount' + tab.charAt(0).toUpperCase() + tab.slice(1));
  if (!elc) return;
  const v = Number(n) || 0;
  elc.textContent = v > 0 ? formatCount(v) : '';
}

// Cheap one-shot count chip for the (self-only) Saved tab. One limit-25 get on
// profile open (no listener); a miss just leaves the chip empty and the grid
// itself, when opened, still loads the real list.
function nexaPreloadMirrorCounts(uid, isSelf) {
  if (!uid || !isSelf) return;
  db.collection('users').doc(uid).collection('saved_videos').limit(25).get()
    .then(snap => { if (nxProfileUid === uid) nexaSetTabCount('saved', snap.size || (snap.docs ? snap.docs.length : 0)); })
    .catch(() => {});
}

// The Likes stat is informational (there is no liked-videos tab to open), so a
// tap just explains what the number counts.
function nexaProfileLikesInfo() {
  if (typeof showNotifToast === 'function') showNotifToast("Total likes received on this profile's videos", 'info');
}

// The Likes stat = the total likes RECEIVED on this user's videos. Each video
// carries a denormalised `likes` count, so this is ONE one-shot query over that
// user's videos — no listener, no per-video read. A visitor's profile is
// read-only, so an outsider never gets a deny-toast; self can be told.
function nexaLoadProfileLikes(uid, isSelf) {
  const likesEl = document.getElementById('nxStatLikes');
  if (!uid || !likesEl) return;
  const apply = (total) => {
    if (nxProfileUid !== uid) return;      // profile switched while loading
    nxProfileLikesReceived = total;
    likesEl.textContent = formatCount(total);
  };
  const cached = nexaCacheRead('profile_likes_' + uid, NEXA_PROFILE_TTL_MS);
  if (cached && cached.fresh) apply(Number(cached.value) || 0);
  db.collection('videos').where('uid', '==', uid).limit(NEXA_VIDEO_GRID_MAX).get()
    .then(snap => {
      let total = 0;
      snap.forEach(d => { total += Number((d.data() || {}).likes) || 0; });
      nexaCacheWrite('profile_likes_' + uid, total);
      apply(total);
    })
    .catch(err => { if (isSelf && window.nexaNoteQuotaError) window.nexaNoteQuotaError(err); });
}

// A Cloudinary video URL can yield a frame-0 poster without a stored thumb.
function nexaCloudThumb(url) {
  if (!url || String(url).indexOf('res.cloudinary.com') === -1) return '';
  return String(url)
    .replace('/video/upload/', '/video/upload/so_0,w_540/')
    .replace(/\.(mp4|webm|mov|m4v|avi|ogv)(\?.*)?$/i, '.jpg$2');
}

function nexaGridTileHtml(v) {
  // A Moment already stores its first image as thumbUrl, so this covers both;
  // the cloud-thumb fallback is video-only and would produce a broken URL.
  const isPhoto = v.kind === 'photo';
  const thumb = safeMediaUrl(v.thumbUrl || v.thumbnail || (isPhoto ? '' : nexaCloudThumb(v.videoUrl)) || '') || '';
  const views = formatCount(Number(v.views) || 0);
  const id = String(v.id == null ? '' : v.id).replace(/[^A-Za-z0-9_-]/g, '');
  const mine = currentUser && v.uid === currentUser.uid;
  const createdMs = Number(v.createdAt) || 0;
  // View/like user lists stay viewable for 7 days after posting; older posts
  // still show the numeric count cleanly without opening the list.
  const canInspectStats = mine && createdMs > 0 && (Date.now() - createdMs) <= 7 * 24 * 60 * 60 * 1000;
  if (mine && typeof window.nexaVideosRemember === 'function') window.nexaVideosRemember(v);
  const manage = mine
    ? '<div class="nx-pv-manage">' +
        '<button class="nx-pv-mbtn" onclick="event.stopPropagation();nexaVideosEdit(\'' + id + '\')" title="Edit"><i data-lucide="pencil" style="width:13px;height:13px;"></i></button>' +
        '<button class="nx-pv-mbtn danger" onclick="event.stopPropagation();nexaVideosDelete(\'' + id + '\')" title="Delete"><i data-lucide="trash-2" style="width:13px;height:13px;"></i></button>' +
      '</div>'
    : '';
  const likes = formatCount(Number(v.likes) || 0);
  const viewsAttr = canInspectStats ? ' onclick="event.stopPropagation();nexaOpenVideoStats(\'' + id + '\',\'views\')" style="cursor:pointer;" title="See viewers"' : '';
  const likesAttr = canInspectStats ? ' onclick="event.stopPropagation();nexaOpenVideoStats(\'' + id + '\',\'likes\')" style="cursor:pointer;" title="See likes"' : '';
  return '<div class="nx-pv-tile" onclick="nexaWatchVideo(\'' + id + '\')">' +
    (thumb
      ? '<img src="' + escapeHtml(thumb) + '" alt="" loading="lazy">'
      : '<div class="nx-pv-fallback"><i data-lucide="' + (isPhoto ? 'image' : 'video') + '" style="width:22px;height:22px;"></i></div>') +
    '<span class="nx-pv-views"' + viewsAttr + '><i data-lucide="play" style="width:12px;height:12px;"></i> ' + views + '</span>' +
    '<span class="nx-pv-likes"' + likesAttr + '><i data-lucide="heart" style="width:11px;height:11px;"></i> ' + likes + '</span>' +
    manage +
  '</div>';
}

async function nexaOpenVideoStats(videoId, kind) {
  if (!videoId || !currentUser) return;
  const sub = kind === 'likes' ? 'likes' : 'views';
  const label = kind === 'likes' ? 'Liked by' : 'Viewed by';
  let overlay = document.getElementById('nexaSimpleListModal');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'nexaSimpleListModal';
    overlay.className = 'nx-sl-overlay';
    overlay.onclick = (e) => { if (e.target === overlay) overlay.classList.remove('active'); };
    overlay.innerHTML = `<div class="nx-sl-card" role="dialog">
      <div class="nx-sl-head"><div class="nx-sl-title" id="nxSlTitle">${label}</div><button type="button" class="nx-sl-close" onclick="document.getElementById('nexaSimpleListModal').classList.remove('active')">×</button></div>
      <div class="nx-sl-body" id="nxSlBody"></div>
    </div>`;
    document.body.appendChild(overlay);
  }
  const titleEl = document.getElementById('nxSlTitle');
  const bodyEl = document.getElementById('nxSlBody');
  if (titleEl) titleEl.textContent = label;
  if (bodyEl) bodyEl.innerHTML = '<div class="nx-sl-empty">Loading…</div>';
  overlay.classList.add('active');
  try {
    const snap = await db.collection('videos').doc(videoId).collection(sub)
      .orderBy('at', 'desc').limit(50).get();
    const rows = [];
    snap.forEach(d => {
      const data = d.data() || {};
      const u = (allUsersData || []).find(x => x && x.uid === d.id) || {};
      rows.push({
        uid: d.id,
        name: u.displayName || u.name || 'Nexa User',
        photo: u.photo || 'https://i.imgur.com/HeIi0wU.png',
        at: Number(data.at) || 0
      });
    });
    if (!rows.length) {
      bodyEl.innerHTML = `<div class="nx-sl-empty">No ${sub} yet.</div>`;
      return;
    }
    bodyEl.innerHTML = rows.map(p => `
      <div class="nx-sl-row" onclick="document.getElementById('nexaSimpleListModal').classList.remove('active');if(typeof nexaProfileOpen==='function')nexaProfileOpen('${escapeJsAttr(p.uid)}')" style="cursor:pointer;">
        <img src="${safeMediaUrl(p.photo)}" onerror="this.src='https://i.imgur.com/HeIi0wU.png'" alt="">
        <div class="nx-sl-info">
          <div class="nx-sl-name">${escapeHtml(p.name)}</div>
          ${p.at ? `<div class="nx-sl-sub">${escapeHtml(new Date(p.at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }))}</div>` : ''}
        </div>
      </div>
    `).join('');
  } catch (err) {
    bodyEl.innerHTML = '<div class="nx-sl-empty">Could not load list right now.</div>';
  }
}

/* A photo post stores its first image as photoUrl or images[0]. */
function nexaPhotoCover(v) {
  if (!v) return '';
  if (v.photoUrl) return v.photoUrl;
  if (Array.isArray(v.images) && v.images.length) return v.images[0];
  return v.thumbUrl || '';
}

function nexaWatchVideo(id) {
  // Leave the profile first so the video feed isn't buried under the overlay.
  closeNexaProfile();
  // nexaPaintGrid records the list it actually painted, so this resolves against
  // the grid on screen (Videos, Moments or a mirror) rather than a stale videos
  // array. Resolve synchronously: the tap must focus the feed immediately.
  const v = (nxProfileVideos || []).find(x => x.id === id);
  // A Moment opens in the Moments feed; a video opens in the Videos feed. Both
  // feeds render inside a Home sub-page, so switch and open it first or the
  // focus paints into a hidden pane and the tap looks dead.
  const isPhoto = !!v && v.kind === 'photo';
  if (window.NexaVideos && window.NexaVideos.openFocus) {
    switchTab('stories');
    if (isPhoto) {
      if (typeof openHomeMoments === 'function') openHomeMoments();
    } else if (typeof openHomeVideos === 'function') {
      openHomeVideos();
    }
    window.NexaVideos.openFocus(id, isPhoto ? { kind: 'photo', hostId: 'nexaMomentsRoot' } : null);
    return;
  }
  if (v && window.openMediaViewer) {
    window.openMediaViewer(isPhoto ? nexaPhotoCover(v) : v.videoUrl,
      isPhoto ? 'image' : 'video');
  }
}

// Videos grid — cache-first paint, then ONE live listener while the profile is
// open (unsubscribed on close). Falls back to a single 60-doc query when the
// cache is cold so the first open still works.
function nexaLoadVideoGrid(uid) {
  const grid = document.getElementById('nxProfileGrid');
  if (!grid || !uid) return;
  const cacheKey = 'video_grid_' + uid;
  const hit = nexaCacheRead(cacheKey, NEXA_PROFILE_TTL_MS);
  if (hit && hit.fresh && Array.isArray(hit.value)) {
    nxProfileVideos = hit.value;
    nexaPaintGrid(hit.value, 'No videos yet.');
    // The cached grid already knows the real count — show it now instead of
    // leaving the stat at 0 until the live snapshot lands.
    const vsCached = document.getElementById('nxStatVideos');
    if (vsCached) vsCached.textContent = formatCount(hit.value.length);
    nexaSetTabCount('videos', hit.value.length);
  } else {
    grid.innerHTML = '<div class="nx-profile-empty">Loading videos…</div>';
  }
  if (nxProfileUnsub) { try { nxProfileUnsub(); } catch (e) {} nxProfileUnsub = null; }
  nxProfileUnsub = db.collection('videos').where('uid', '==', uid).limit(NEXA_VIDEO_GRID_MAX)
    .onSnapshot(snap => {
      const items = [];
      snap.forEach(d => items.push(Object.assign({ id: d.id }, d.data())));
      // The profile's Videos tab is videos only; Moments has its own tab.
      const vids = items.filter(x => x.kind !== 'photo');
      items.length = 0;
      items.push.apply(items, vids);
      items.sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
      nxProfileVideos = items;
      nexaCacheWrite(cacheKey, items);
      // The Videos stat is the loaded grid's length — exact and read-free
      // (there is no denormalised videoCount on users/{uid}).
      const vs = document.getElementById('nxStatVideos');
      if (vs) vs.textContent = formatCount(items.length);
      nexaSetTabCount('videos', items.length);
      // Keep the Likes stat honest when a like lands while the profile is open
      // (the count is denormalised on the video doc, so the snapshot carries it).
      let likesTotal = 0;
      items.forEach(it => { likesTotal += Number(it.likes) || 0; });
      const lk = document.getElementById('nxStatLikes');
      if (lk) lk.textContent = formatCount(likesTotal);
      nxProfileLikesReceived = likesTotal;
      if (nxProfileTabName === 'videos') nexaPaintGrid(items, 'No videos yet.');
    }, err => {
      if (window.nexaNoteQuotaError) window.nexaNoteQuotaError(err);
      if (!hit || !hit.fresh) grid.innerHTML = '<div class="nx-profile-empty">Could not load videos.</div>';
    });
}

// Saved grid — the SELF-only mirror of the videos this user bookmarked.
/* The profile's Moments tab: the same collection, filtered to photo posts. */
function nexaLoadMomentsGrid(uid) {
  const grid = document.getElementById('nxProfileGrid');
  if (!grid || !uid) return;
  const cacheKey = 'moments_grid_' + uid;
  const hit = nexaCacheRead(cacheKey, NEXA_PROFILE_TTL_MS);
  const isActive = () => nxProfileTabName === 'moments';
  if (hit && hit.fresh && Array.isArray(hit.value)) {
    if (isActive()) nexaPaintGrid(hit.value, 'No Moments yet.');
    nexaSetTabCount('moments', hit.value.length);
  } else if (isActive()) {
    grid.innerHTML = '<div class="nx-profile-empty">Loading…</div>';
  }
  if (nxProfileMomentsUnsub) { try { nxProfileMomentsUnsub(); } catch (e) {} nxProfileMomentsUnsub = null; }
  // Filtered client-side from the same uid-only query the Videos tab uses.
  // A `where('kind','==')` + orderBy would need its own composite index, and
  // the result set here is already capped by NEXA_VIDEO_GRID_MAX.
  nxProfileMomentsUnsub = db.collection('videos').where('uid', '==', uid).limit(NEXA_VIDEO_GRID_MAX)
    .onSnapshot(snap => {
      const items = [];
      snap.forEach(d => {
        const x = Object.assign({ id: d.id }, d.data());
        if (x.kind === 'photo') items.push(x);
      });
      items.sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
      nexaCacheWrite(cacheKey, items);
      nexaSetTabCount('moments', items.length);
      if (isActive()) nexaPaintGrid(items, 'No Moments yet.');
    }, err => {
      if (window.nexaNoteQuotaError) window.nexaNoteQuotaError(err);
      if (!hit || !hit.fresh) grid.innerHTML = '<div class="nx-profile-empty">Could not load Moments.</div>';
    });
}

function nexaLoadSavedGrid(uid) {
  if (!currentUser || uid !== currentUser.uid) return;
  nexaLoadMirrorGrid('saved', uid);
}

// Shared loader for the per-user "mirror" subcollections (liked_videos /
// saved_videos). Both are { videoId, uid, caption, thumbUrl, videoUrl, at,
// views, likes } docs written by the user themselves, so the grid renders
// from a small subcollection with no collection-group query.
function nexaLoadMirrorGrid(kind, uid) {
  const grid = document.getElementById('nxProfileGrid');
  if (!grid || !uid) return;
  const mirrorRef = kind === 'saved'
    ? db.collection('users').doc(uid).collection('saved_videos')
    : db.collection('users').doc(uid).collection('liked_videos');
  const emptyText = kind === 'saved' ? 'No saved videos yet.' : 'No liked videos yet.';
  const tab = kind === 'saved' ? 'saved' : 'liked';
  // Each kind owns its own listener slot so switching tabs tears down the
  // previous one and the two can never stomp on each other. (These are module
  // `let`s, NOT window props - reach them through explicit accessors.)
  const getUnsub = () => (kind === 'saved' ? nxProfileSavedUnsub : nxProfileUnsub);
  const setUnsub = (fn) => { if (kind === 'saved') nxProfileSavedUnsub = fn; else nxProfileUnsub = fn; };
  const prev = getUnsub();
  if (prev) { try { prev(); } catch (e) {} setUnsub(null); }
  // Tabs share #nxProfileGrid, so only the active one should paint.
  const isActive = () => nxProfileTabName === tab;
  const cacheKey = kind + '_grid_' + uid;
  const hit = nexaCacheRead(cacheKey, NEXA_PROFILE_TTL_MS);
  if (hit && hit.fresh && Array.isArray(hit.value)) {
    if (isActive()) nexaPaintGrid(hit.value, emptyText);
    nexaSetTabCount(tab, hit.value.length);
  } else if (isActive()) {
    grid.innerHTML = '<div class="nx-profile-empty">Loading…</div>';
  }
  setUnsub(mirrorRef.limit(NEXA_VIDEO_GRID_MAX)
    .onSnapshot(snap => {
      const items = [];
      snap.forEach(d => { const x = d.data() || {}; items.push(Object.assign({ id: x.videoId || d.id }, x)); });
      items.sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0));
      nexaCacheWrite(cacheKey, items);
      nexaSetTabCount(tab, items.length);
      if (isActive()) nexaPaintGrid(items, emptyText);
    }, err => {
      if (window.nexaNoteQuotaError) window.nexaNoteQuotaError(err);
      if (!hit || !hit.fresh) grid.innerHTML = '<div class="nx-profile-empty">Could not load videos.</div>';
    }));
}

function nexaPaintGrid(items, emptyText) {
  const grid = document.getElementById('nxProfileGrid');
  if (!grid) return;
  // Remember what is on screen RIGHT NOW. Videos, Moments and the mirrors all
  // share this grid, so the tap handler has to resolve an id against the list
  // that was actually painted - not against whatever the last videos load left
  // in nxProfileVideos. That mismatch is what sent a Moments tap to the video
  // feed (the photo id was never in the stale videos array, so it looked like a
  // video and opened Videos).
  nxProfileVideos = Array.isArray(items) ? items : [];
  if (!items || !items.length) {
    grid.innerHTML = '<div class="nx-profile-empty">' + escapeHtml(emptyText || 'Nothing here yet.') + '</div>';
    return;
  }
  grid.innerHTML = items.map(nexaGridTileHtml).join('');
  if (window.lucide) lucide.createIcons();
}

/* ── Follow system (asymmetric; low-friction) ──────────────────────────────── */
// A follow is a `follows/{follower__following}` doc. Following is INSTANT —
// there is no approval step, so a new follow is always `status:'accepted'`.
// Counts are denormalised onto users/{uid}.followCounts in a transaction with
// the doc.

function nexaRelationshipWith(otherUid) {
  // Reads ONLY the two in-memory maps the follows listener maintains — no
  // per-profile read, so the Follow button is instant on open.
  const rel = { following: null, followsMe: false };
  const f = (_nexaFollowsMap || {});
  const out = f[otherUid];   // me → them
  if (out) rel.following = out.status;
  const back = (_nexaFollowsBackMap || {})[otherUid]; // them → me
  if (back && back.status === 'accepted') rel.followsMe = true;
  return rel;
}

async function nexaToggleFollow(otherUid) {
  if (!currentUser || otherUid === currentUser.uid) return;
  const rel = nexaRelationshipWith(otherUid);
  const btn = document.getElementById('nxFollowBtn');
  if (btn) btn.disabled = true;
  try {
    const myUid = currentUser.uid;
    const docId = myUid + '__' + otherUid;
    const ref = db.collection('follows').doc(docId);
    if (rel.following === 'accepted') {
      // Unfollow. Both counters move back — the follow was accepted, so it was
      // counted on both sides.
      await ref.delete();
      await _nexaBumpFollowCounts(otherUid, myUid, -1, -1);
      if (typeof showNotifToast === 'function') showNotifToast('Unfollowed', 'success');
    } else {
      // Following is instant — a new follow is accepted straight away, so the
      // counts move for both sides in one step. There is no request/approve
      // step (nothing can set `followPolicy:'approve'`).
      await ref.set({ follower: myUid, following: otherUid, status: 'accepted', createdAt: Date.now(), updatedAt: Date.now() });
      await _nexaBumpFollowCounts(otherUid, myUid, 1, 1);
      // Tell the person they gained a follower. Gated by the `connections`
      // notification category (social/connection events).
      try {
        const flags = { isFollow: true, chatUid: myUid };
        if (typeof nexaNotifyEvent === 'function') {
          nexaNotifyEvent(nexaMyPushName(), 'started following you',
            { type: 'profile', uid: String(myUid) }, flags, otherUid);
        } else if (typeof sendPushNotification === 'function') {
          sendPushNotification(nexaMyPushName(), 'started following you', otherUid, flags);
        }
      } catch (e) { /* non-fatal */ }
      if (typeof showNotifToast === 'function') showNotifToast('Following', 'success');
    }
  } catch (e) {
    console.warn('follow failed', e && e.message);
    if (window.nexaNoteQuotaError) window.nexaNoteQuotaError(e);
    if (typeof showNotifToast === 'function') showNotifToast('Could not update follow', 'error');
  }
  if (btn) btn.disabled = false;
  if (nxProfileData && nxProfileData.uid === otherUid) nexaRenderProfileActions(nxProfileData, false);
}

// Update the target's follower count and my following count. followerDelta and
// followingDelta are applied to DIFFERENT user docs (the target's followers,
// and MY following). Called with (-1,-1) on unfollow to mirror.
async function _nexaBumpFollowCounts(otherUid, myUid, followerDelta, followingDelta) {
  const inc = firebase.firestore.FieldValue.increment;
  const jobs = [];
  if (followerDelta) jobs.push(db.collection('users').doc(otherUid).set({ followCounts: { followers: inc(followerDelta) } }, { merge: true }));
  if (followingDelta) jobs.push(db.collection('users').doc(myUid).set({ followCounts: { following: inc(followingDelta) } }, { merge: true }));
  await Promise.all(jobs).catch(() => {});
  // Reflect locally so stats update without a re-read.
  if (nxProfileData && nxProfileData.uid === otherUid && followerDelta) {
    nxProfileData.followCounts = nxProfileData.followCounts || {};
    nxProfileData.followCounts.followers = Math.max(0, (nxProfileData.followCounts.followers || 0) + followerDelta);
    document.getElementById('nxStatFollowers').textContent = formatCount(nxProfileData.followCounts.followers);
  }
}

function nexaShareProfile(uid) {
  const u = (allUsersData || []).find(x => x && x.uid === uid) || {};
  const handle = u.username ? '@' + u.username : (u.displayName || 'me');
  const url = nexaSharePageUrl('profile', u.username || uid);
  const text = handle + ' on Nexa — ' + url;
  if (navigator.share) {
    navigator.share({ title: 'Nexa', text: text, url: url }).catch(() => {});
    return;
  }
  if (navigator.clipboard) {
    navigator.clipboard.writeText(url)
      .then(() => showNotifToast('Profile link copied', 'success'))
      .catch(() => showNotifToast('Could not copy link', 'error'));
    return;
  }
  showNotifToast(url, 'info');
}

function nexaProfileBlock(uid) {
  const isBlocked = !!(blockedUsers && blockedUsers[uid]);
  setBlocked(uid, !isBlocked);
  if (nxProfileData && nxProfileData.uid === uid) nexaRenderProfileActions(nxProfileData, false);
}

/* ── Followers / Following lists ──────────────────────────────────────────── */
function openFollowList(kind) {
  nxFollowSheetKind = kind === 'following' ? 'following' : 'followers';
  nxFollowSheetUid = nxProfileUid;
  const title = document.getElementById('nxFollowTitle');
  if (title) title.textContent = nxFollowSheetKind === 'following' ? 'Following' : 'Followers';
  const sheet = document.getElementById('nxFollowSheet');
  if (sheet) sheet.classList.add('active');
  _nexaRenderFollowList();
}

function closeFollowList(event) {
  if (event && event.target !== document.getElementById('nxFollowSheet')) return;
  const sheet = document.getElementById('nxFollowSheet');
  if (sheet) sheet.classList.remove('active');
}

async function _nexaRenderFollowList() {
  const list = document.getElementById('nxFollowList');
  if (!list) return;
  list.innerHTML = '<div class="nx-follow-empty">Loading…</div>';
  const uid = nxFollowSheetUid;
  if (!uid) { list.innerHTML = '<div class="nx-follow-empty">Nothing here yet.</div>'; return; }
  try {
    const field = nxFollowSheetKind === 'following' ? 'follower' : 'following';
    const snap = await db.collection('follows').where(field, '==', uid).limit(100).get();
    const uids = [];
    snap.forEach(d => {
      const x = d.data() || {};
      if (x.status !== 'accepted') return;
      uids.push(nxFollowSheetKind === 'following' ? x.following : x.follower);
    });
    if (!uids.length) { list.innerHTML = '<div class="nx-follow-empty">Nobody here yet.</div>'; return; }
    list.innerHTML = uids.map(u => {
      const dir = (allUsersData || []).find(x => x && x.uid === u) || {};
      const nm = dir.displayName || dir.name || 'Nexa user';
      const h = dir.username ? '@' + dir.username : '';
      const photo = safeMediaUrl(dir.photo || dir.photoUrl) || 'https://i.imgur.com/HeIi0wU.png';
      const isSelf = u === currentUser.uid;
      const following = nexaRelationshipWith(u).following;
      const btn = isSelf ? '' : '<button class="nx-follow-btn' + (following ? '' : ' primary') + '" onclick="event.stopPropagation();nexaToggleFollowFromList(\'' + escapeHtml(u) + '\',this)">' + (following ? 'Following' : 'Follow') + '</button>';
      return '<div class="nx-follow-row" onclick="closeFollowList();nexaProfileOpen(\'' + escapeHtml(u) + '\')">' +
        '<img class="nx-follow-av" src="' + escapeHtml(photo) + '" alt="" loading="lazy">' +
        '<div class="nx-follow-meta"><div class="nx-follow-name">' + escapeHtml(nm) + '</div>' +
        (h ? '<div class="nx-follow-sub">' + escapeHtml(h) + '</div>' : '') + '</div>' + btn + '</div>';
    }).join('');
  } catch (e) {
    if (window.nexaNoteQuotaError) window.nexaNoteQuotaError(e);
    list.innerHTML = '<div class="nx-follow-empty">Could not load the list.</div>';
  }
}

async function nexaToggleFollowFromList(uid, btn) {
  await nexaToggleFollow(uid);
  _nexaRenderFollowList();
}

/* ── Edit profile ─────────────────────────────────────────────────────────── */
/* The edit sheet must OPEN on what the profile is already showing, not on a
   blank form. `allUsersData` deliberately excludes your own doc (the users
   listener skips currentUser.uid), so reading it here always produced {} and
   the cover/bio/link came up empty - opening Edit and pressing Save then WIPED
   the real values. Resolution order, cheapest first: the open profile, the
   cached own record, then one server read (once, memoised) so a cold start
   still opens on the saved values. */
function nexaMyRecord() {
  const me = currentUser && currentUser.uid;
  if (!me) return null;
  if (nxProfileData && nxProfileData.uid === me) return nxProfileData;
  if (window.profileObj && window.profileObj.uid === me) return window.profileObj;
  const cached = (allUsersData || []).find(u => u && u.uid === me);
  if (cached) return cached;
  return null;
}

function _nexaFillEditProfile(rec) {
  // `rec` must be a REAL record. A null here means "not loaded yet", and
  // treating that as "no cover set" made Save write coverUrl:'' and delete the
  // user's cover - the exact loss this sheet is supposed to prevent.
  if (!rec || typeof rec !== 'object') {
    nxEditRecordLoaded = false;
    nxEditCoverUrl = '';
    const emptyCov = document.getElementById('nxEditCoverPreview');
    if (emptyCov) { emptyCov.textContent = ''; emptyCov.style.backgroundImage = ''; }
    const emptyBio = document.getElementById('nxEditBio');
    if (emptyBio) emptyBio.value = '';
    const emptyLink = document.getElementById('nxEditLink');
    if (emptyLink) emptyLink.value = '';
    return;
  }
  nxEditRecordLoaded = true;
  nxEditCoverUrl = rec.coverUrl || '';
  const bioEl = document.getElementById('nxEditBio');
  if (bioEl) bioEl.value = rec.bio || rec.about || '';
  const linkEl = document.getElementById('nxEditLink');
  if (linkEl) linkEl.value = rec.link || '';
  const cov = document.getElementById('nxEditCoverPreview');
  if (cov) {
    cov.textContent = '';
    cov.style.backgroundImage = nxEditCoverUrl ? 'url("' + safeMediaUrl(nxEditCoverUrl) + '")' : '';
  }
}

function openEditProfile() {
  if (!currentUser) return;
  const modal = document.getElementById('nxEditProfileModal');
  const known = nexaMyRecord();
  // Paint the modal immediately so the tap is instant; if the record is only
  // available from the server, fill it in as soon as that read lands.
  _nexaFillEditProfile(known);
  if (modal) modal.classList.add('active');
  if (window.lucide) lucide.createIcons();
  if (known && (known.coverUrl || known.bio || known.link)) return;
  db.collection('users').doc(currentUser.uid).get().then(snap => {
    if (!snap.exists) return;
    const rec = Object.assign({ uid: currentUser.uid }, snap.data());
    window.profileObj = rec;
    // Only patch a field the user has not started editing in the meantime.
    const bioEl = document.getElementById('nxEditBio');
    const linkEl = document.getElementById('nxEditLink');
    if (bioEl && !bioEl.value && rec.bio) bioEl.value = rec.bio;
    if (linkEl && !linkEl.value && rec.link) linkEl.value = rec.link;
    // The record is authoritative now, so Save may write coverUrl - including
    // an empty one for a user who genuinely has no cover.
    nxEditRecordLoaded = true;
    if (!nxEditCoverUrl && rec.coverUrl) {
      nxEditCoverUrl = rec.coverUrl;
      const cov = document.getElementById('nxEditCoverPreview');
      if (cov) cov.style.backgroundImage = 'url("' + safeMediaUrl(rec.coverUrl) + '")';
    }
  }).catch(err => { if (window.nexaNoteQuotaError) window.nexaNoteQuotaError(err); });
}

function closeEditProfile(event) {
  if (event && event.target !== document.getElementById('nxEditProfileModal')) return;
  const modal = document.getElementById('nxEditProfileModal');
  if (modal) modal.classList.remove('active');
}

async function pickEditCover(ev) {
  const file = ev && ev.target && ev.target.files && ev.target.files[0];
  if (!file) return;
  if (typeof uploadFile !== 'function') return;
  const cov = document.getElementById('nxEditCoverPreview');
  if (cov) cov.textContent = 'Uploading…';
  try {
    const url = await uploadFile(file);
    nxEditCoverUrl = url || '';
    if (cov) { cov.textContent = ''; cov.style.backgroundImage = nxEditCoverUrl ? 'url("' + safeMediaUrl(nxEditCoverUrl) + '")' : ''; }
  } catch (e) {
    if (cov) cov.textContent = '';
    if (typeof showNotifToast === 'function') showNotifToast('Cover upload failed', 'error');
  }
}

async function saveEditProfile() {
  if (!currentUser) return;
  const btn = document.getElementById('nxEditSaveBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; }
  // Nothing was loaded, so every field on screen is blank through no fault of
  // the user. Saving would write those blanks over the real bio/link/cover -
  // refuse instead of silently destroying the profile.
  if (!nxEditRecordLoaded) {
    if (typeof showNotifToast === 'function') {
      showNotifToast('Could not load your profile - reopen Edit and try again', 'error');
    }
    return;
  }
  const bio = (document.getElementById('nxEditBio').value || '').trim().slice(0, 160);
  let link = (document.getElementById('nxEditLink').value || '').trim().slice(0, 200);
  if (link && !/^https?:\/\//i.test(link)) link = 'https://' + link;
  if (link && !/^https?:\/\/[^\s]+$/i.test(link)) link = '';
  try {
    const patch = { bio: bio, link: link, coverUrl: nxEditCoverUrl || '' };
    await db.collection('users').doc(currentUser.uid).set(patch, { merge: true });
    const mine = (allUsersData || []).find(u => u && u.uid === currentUser.uid);
    if (mine) { mine.bio = bio; mine.link = link; mine.coverUrl = nxEditCoverUrl || ''; }
    if (window.profileObj && window.profileObj.uid === currentUser.uid) {
      window.profileObj.bio = bio; window.profileObj.link = link;
      window.profileObj.coverUrl = nxEditCoverUrl || '';
    }
    if (nxProfileData && nxProfileData.uid === currentUser.uid) {
      nxProfileData.bio = bio; nxProfileData.link = link; nxProfileData.coverUrl = nxEditCoverUrl || '';
      nexaProfileShow(nxProfileData);
    }
    closeEditProfile();
    if (typeof showNotifToast === 'function') showNotifToast('Profile updated', 'success');
  } catch (e) {
    if (window.nexaNoteQuotaError) window.nexaNoteQuotaError(e);
    if (typeof showNotifToast === 'function') showNotifToast('Could not save profile', 'error');
  }
  if (btn) { btn.disabled = false; btn.textContent = 'Save'; }
}

/* ── Follows listener (populates the two in-memory maps) ──────────────────── */
// `var` + guarded reads: these are consulted from render/connect paths that
// can run during boot, so they must never TDZ-throw.
var _nexaFollowsMap = {};       // me → other
var _nexaFollowsBackMap = {};   // other → me
var _nexaFollowsUnsub = null;

function startFollowsListener() {
  if (!currentUser || _nexaFollowsUnsub) return;
  const myUid = currentUser.uid;
  _nexaFollowsUnsub = db.collection('follows')
    .where('follower', '==', myUid).limit(300)
    .onSnapshot(snap => {
      _nexaFollowsMap = {};
      snap.forEach(d => { const x = d.data() || {}; _nexaFollowsMap[x.following] = x; });
    }, err => { if (window.nexaNoteQuotaError) window.nexaNoteQuotaError(err); });
  db.collection('follows').where('following', '==', myUid).limit(300)
    .onSnapshot(snap => {
      _nexaFollowsBackMap = {};
      snap.forEach(d => { const x = d.data() || {}; _nexaFollowsBackMap[x.follower] = x; });
      if (typeof updateConnectTabDot === 'function') updateConnectTabDot();
    }, err => { if (window.nexaNoteQuotaError) window.nexaNoteQuotaError(err); });
}


/* =========================================================================
   STORIES / STATUS
   ========================================================================= */
let userStatuses = {};
let storyViewerData = null;
let storyViewerIndex = 0;
let storyTimer = null;
let storyProgressStart = null;
let storyAnimFrame = null;
let viewingStoryUid = null;
let storyCurrentDuration = 0;

// Stories expire after 24h. We scope the listener to createdAt >= (now-24h)
// so Firestore only returns recent stories instead of the ENTIRE status
// collection on every change — a single-field range query (createdAt is
// single-field auto-indexed), so no composite index is needed. This is the
// single biggest read saver for the stories feature: a growing `status`
// collection used to be re-read in full on every post/view anywhere.
const STATUS_TTL_MS = 24 * 60 * 60 * 1000;
let statusListenerUnsub = null;
let statusGcRunning = false;
/* ── Story audience: persistent exclusion list ─────────────────────────────
   `storyExclusions` is a plain array of uids on the viewer's OWN users doc. It
   is read once at boot (loadStoryExclusions) and written only when the user
   edits the picker. Because it lives on the account — not on the story — it
   automatically applies to every future post: set it once, forget it. */
let storyExclusions = [];

function storyExclusionsReady() {
  return Array.isArray(storyExclusions);
}

/* Is this AUTHOR hidden from me? Used when rendering, so an excluded person's
   stories never appear anywhere in the UI. */
function isStoryAuthorExcluded(authorUid) {
  if (!authorUid || !currentUser) return false;
  if (authorUid === currentUser.uid) return false;
  return storyExclusions.indexOf(authorUid) !== -1;
}

/* Am I excluded by this AUTHOR? Used by the notification fan-out so we don't
   ping someone who can't open the story. */
function isExcludedFromAuthorsStories(authorDoc, viewerUid) {
  if (!authorDoc || !viewerUid) return false;
  const list = authorDoc.storyExclusions;
  return Array.isArray(list) && list.indexOf(viewerUid) !== -1;
}

async function loadStoryExclusions() {
  if (!currentUser || !db) return;
  try {
    const snap = await db.collection('users').doc(currentUser.uid).get();
    const data = snap.exists ? (snap.data() || {}) : {};
    storyExclusions = Array.isArray(data.storyExclusions) ? data.storyExclusions.slice() : [];
  } catch (e) {
    // Fail OPEN: if we can't read the list, show everything rather than
    // silently hiding people the user never excluded.
    storyExclusions = [];
    console.warn('loadStoryExclusions failed:', e);
  }
  updateStoryPrivacyUI();
}

function updateStoryPrivacyUI() {
  const n = storyExclusions.length;
  const sub = n === 0
    ? 'Nobody — all your connections can see them'
    : n + (n === 1 ? ' person' : ' people') + ' can\u2019t see your Story';
  const settingsSub = document.getElementById('storyPrivacySub');
  if (settingsSub) settingsSub.textContent = sub;
  const audienceSub = document.getElementById('storyAudienceSub');
  if (audienceSub) {
    audienceSub.textContent = n === 0
      ? "Everyone you're connected with"
      : "Hidden from " + n + (n === 1 ? ' person' : ' people');
  }
  const countEl = document.getElementById('storyPrivacyCount');
  if (countEl) countEl.textContent = n === 0 ? 'Nobody excluded' : n + ' excluded';
}

/* People eligible to be excluded: accepted connections only. Anyone else can't
   see your Story anyway, so listing them would be noise. */
function storyExclusionCandidates() {
  return Object.keys(myConnections || {})
    .filter(uid => uid && uid !== currentUser?.uid && isConnectedTo(uid))
    .map(uid => (allUsersData || []).find(u => u.uid === uid))
    .filter(Boolean)
    .sort((a, b) => (a.displayName || '').localeCompare(b.displayName || ''));
}

function openStoryPrivacyPicker() {
  const modal = document.getElementById('storyPrivacyModal');
  if (!modal) return;
  const search = document.getElementById('storyPrivacySearch');
  if (search) search.value = '';
  renderStoryPrivacyList();
  updateStoryPrivacyUI();
  modal.classList.add('active');
  if (window.lucide) lucide.createIcons();
}

function closeStoryPrivacyPicker() {
  const modal = document.getElementById('storyPrivacyModal');
  if (modal) modal.classList.remove('active');
}

function handleStoryPrivacyOverlayClick(e) {
  if (e.target && e.target.id === 'storyPrivacyModal') closeStoryPrivacyPicker();
}

function renderStoryPrivacyList() {
  const box = document.getElementById('storyPrivacyList');
  if (!box) return;
  const q = (document.getElementById('storyPrivacySearch')?.value || '').trim().toLowerCase();
  const people = storyExclusionCandidates().filter(u => {
    if (!q) return true;
    const name = (u.displayName || '').toLowerCase();
    const handle = (u.username || '').toLowerCase();
    return name.indexOf(q) !== -1 || handle.indexOf(q) !== -1;
  });

  if (!people.length) {
    box.innerHTML = '<div class="sp-empty">' +
      (q ? 'Nobody matched \u201c' + escapeHtml(q) + '\u201d'
         : 'Connect with people first \u2014 only your connections can see your Story.') +
      '</div>';
    return;
  }

  box.innerHTML = people.map(u => {
    const excluded = storyExclusions.indexOf(u.uid) !== -1;
    const photo = safeMediaUrl(u.photo || 'https://i.imgur.com/HeIi0wU.png');
    const name = escapeHtml(u.displayName || 'User');
    return '<button class="sp-row' + (excluded ? ' excluded' : '') + '" ' +
        'onclick="toggleStoryExclusion(\'' + u.uid + '\')">' +
        '<img class="sp-avatar" src="' + photo + '" alt="" loading="lazy" ' +
             'onerror="this.src=\'https://i.imgur.com/HeIi0wU.png\'">' +
        '<span class="sp-name">' + name + '</span>' +
        '<span class="sp-check">' + (excluded ? '\u2713' : '') + '</span>' +
      '</button>';
  }).join('');
}

/* Writes the whole list each time (arrayUnion/arrayRemove would need a round
   trip per tap). The list is small, so one merge write per tap is fine and it
   keeps the in-memory copy authoritative. */
async function toggleStoryExclusion(uid) {
  if (!uid || !currentUser || !db) return;
  const idx = storyExclusions.indexOf(uid);
  if (idx === -1) storyExclusions.push(uid);
  else storyExclusions.splice(idx, 1);

  renderStoryPrivacyList();
  updateStoryPrivacyUI();

  try {
    await db.collection('users').doc(currentUser.uid).set(
      { storyExclusions: storyExclusions }, { merge: true });
  } catch (e) {
    // Roll the optimistic toggle back so the UI never lies about the saved state.
    if (idx === -1) storyExclusions = storyExclusions.filter(x => x !== uid);
    else storyExclusions.splice(idx, 0, uid);
    renderStoryPrivacyList();
    updateStoryPrivacyUI();
    showNotifToast('Could not save that change: ' + e.message, 'error');
  }
}

function startStatusListener() {
  if (statusListenerUnsub) return;
  const cutoff = Date.now() - STATUS_TTL_MS;
  statusListenerUnsub = db.collection("status")
    .where("createdAt", ">=", cutoff)
    .onSnapshot(snap => {
      // docChanges() keeps processing O(changes) on updates; the initial
      // snapshot is already bounded to the last 24h by the where clause.
      userStatuses = {};
      const now = Date.now();
      snap.forEach(doc => {
        const s = doc.data();
        // Client-side TTL guard: the server query cutoff is fixed at listener
        // creation, so on very long sessions a story could age past 24h while
        // still matching the original query. Drop it here if expired.
        if (s.createdAt && (now - s.createdAt) > STATUS_TTL_MS) return;
        const uid = s.uid;
        if (!uid) return;
        // Persistent exclusion, BOTH directions:
        //  - an author on MY "Hide my Story from" list never paints for me;
        //  - a story whose author excluded ME (hiddenFrom) is skipped too.
        // Filtering here covers the rail, the viewer and the tab dot at once.
        if (isStoryAuthorExcluded(uid)) return;
        if (Array.isArray(s.hiddenFrom) && currentUser
            && s.hiddenFrom.indexOf(currentUser.uid) !== -1) return;
        if (!userStatuses[uid]) userStatuses[uid] = [];
        userStatuses[uid].push({ id: doc.id, ...s });
      });
      renderStoriesBar();
      renderUsers();
      saveCachedStories();
    }, err => { console.error("Status listener error:", err); nexaNoteQuotaError(err); });
  // One-time garbage collection of stories older than 24h. The scoped listener
  // never returns them, so they'd otherwise linger in storage forever. We read
  // ONLY the expired slice (createdAt < cutoff), bounded, and batch-delete —
  // any signed-in client may delete an expired story per firestore.rules.
  purgeExpiredStories();
}

// Delete stories past their 24h TTL. Bounded to the expired slice so it never
// reads the whole collection; runs once per session on listener start.
function purgeExpiredStories() {
  if (statusGcRunning || !db) return;
  statusGcRunning = true;
  const cutoff = Date.now() - STATUS_TTL_MS;
  db.collection("status").where("createdAt", "<", cutoff).get().then(snap => {
    if (snap.empty) return;
    let batch = db.batch();
    let count = 0;
    snap.forEach(d => { batch.delete(d.ref); count++; if (count % 400 === 0) { batch.commit(); batch = db.batch(); } });
    if (count % 400 !== 0) batch.commit();
    console.log("Purged", count, "expired stories (>" + Math.round(STATUS_TTL_MS/3600000) + "h old).");
  }).catch(err => console.warn("Story GC error:", err)).finally(() => { statusGcRunning = false; });
}

// Cache the stories bar so a returning user sees story rings instantly on
// open (before the status listener connects). Only a light projection is kept
// (id/uid/type/createdAt/text/url) — heavy blobs like musicData are dropped.
// Stories older than 24h are discarded on restore, matching the live TTL.
function saveCachedStories() {
  if (!currentUser) return;
  try {
    const light = {};
    for (const uid in userStatuses) {
      light[uid] = (userStatuses[uid] || []).map(s => ({
        id: s.id, uid: s.uid, type: s.type, createdAt: s.createdAt,
        text: s.text || null, url: s.url || null
      }));
    }
    localStorage.setItem("nexa_cached_stories_" + currentUser.uid, JSON.stringify(light));
  } catch (e) {}
}

function loadCachedStories() {
  const uid = (currentUser && currentUser.uid) || localStorage.getItem("nexa_last_uid");
  if (!uid) return;
  try {
    const saved = localStorage.getItem("nexa_cached_stories_" + uid);
    if (!saved) return;
    const parsed = JSON.parse(saved);
    const now = Date.now();
    userStatuses = {};
    for (const k in parsed) {
      const arr = (parsed[k] || []).filter(s => s.createdAt && (now - s.createdAt) < STATUS_TTL_MS);
      if (arr.length) userStatuses[k] = arr;
    }
  } catch (e) {}
}

function renderStoriesBar() {
  renderStoriesTab();
  renderMomentsRail();
  updateStoryTabDot();
  const bar = document.getElementById("storiesBar");
  if (!bar) return;
  bar.innerHTML = "";
  const addEl = document.createElement("div");
  addEl.className = "story-item add-story";
  const myStatuses = userStatuses[currentUser?.uid] || [];
  const myRingClass = myStatuses.length ? "story-ring unseen" : "story-ring add-own";
  const myPicSrc = document.getElementById("myPic")?.src || "https://i.imgur.com/HeIi0wU.png";

  addEl.onclick = () => {
    if (myStatuses.length > 0) {
      openStoryViewer(currentUser.uid);
    } else {
      openStatusModal();
    }
  };

  addEl.innerHTML = `
    <div class="${myRingClass}">
      <div class="story-ring-inner">${myStatuses.length ? `<img src="${myPicSrc}" onerror="this.src='https://i.imgur.com/HeIi0wU.png'">` : "+"}</div>
    </div>
    <div class="story-name">My Story</div>
  `;
  bar.appendChild(addEl);

  const seenMap = getSeenStories();
  allUsersData.forEach(user => {
    if (blockedUsers[user.uid]) return; // blocked contacts' stories stay hidden
    if (!isConnectedTo(user.uid)) return; // stories are for connections only
    const statuses = userStatuses[user.uid];
    if (!statuses || !statuses.length) return;
    const allSeen = statuses.every(s => seenMap[s.id]);
    const el = document.createElement("div");
    el.className = "story-item";
    el.onclick = () => openStoryViewer(user.uid);
    const photo = user.photo || "https://i.imgur.com/HeIi0wU.png";
    const name = escapeHtml(user.displayName || "User");
    el.innerHTML = `
      <div class="story-ring ${allSeen ? 'seen' : 'unseen'}">
        <div class="story-ring-inner"><img src="${photo}" onerror="this.src='https://i.imgur.com/HeIi0wU.png'"></div>
      </div>
      <div class="story-name">${name}</div>
    `;
    bar.appendChild(el);
  });
}

function getSeenStories() {
  try {
    return JSON.parse(localStorage.getItem("seenStories") || "{}");
  } catch (e) {
    return {};
  }
}

function markStorySeen(id) {
  const seen = getSeenStories();
  seen[id] = true;
  localStorage.setItem("seenStories", JSON.stringify(seen));
  updateStoryTabDot();
}

// WhatsApp-style "new story" indicator: light up the Stories tab (mobile
// bottom nav + desktop sidebar) with a green dot whenever at least one
// contact has a story the user hasn't viewed yet. Your OWN stories don't
// trigger it. Cleared automatically once every story is seen.
function updateStoryTabDot() {
  const seenMap = getSeenStories();
  const myUid = currentUser ? currentUser.uid : localStorage.getItem("nexa_last_uid");
  let hasUnseen = false;
  for (const uid in userStatuses) {
    if (uid === myUid) continue; // your own story isn't a "new story" alert
    if (!isConnectedTo(uid)) continue; // only connections' stories count
    const statuses = userStatuses[uid] || [];
    if (statuses.some(s => !seenMap[s.id])) { hasUnseen = true; break; }
  }
  ["storyTabDotMobile", "storyTabDotDesktop"].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = hasUnseen ? "block" : "none";
  });
}

function openStoryViewer(uid, storyId = null) {
  if (uid !== currentUser.uid && !isConnectedTo(uid)) {
    showNotifToast("Connect with this person to see their story", "info");
    return;
  }
  const statuses = userStatuses[uid];
  if (!statuses || !statuses.length) {
    showNotifToast("This story is no longer available", "error");
    return;
  }

  viewingStoryUid = uid;
  storyViewerData = statuses.sort((a, b) => a.createdAt - b.createdAt);

  storyViewerIndex = 0;
  if (storyId) {
    const idx = storyViewerData.findIndex(s => s.id === storyId);
    if (idx !== -1) {
      storyViewerIndex = idx;
    } else {
      showNotifToast("That specific story is no longer available, showing latest instead", "info");
    }
  }

  const isOwnStory = (uid === currentUser.uid);

  let user = allUsersData.find(u => u.uid === uid);
  if (uid === currentUser.uid) {
    user = {
      displayName: document.getElementById("myName").textContent || "My Story",
      photo: document.getElementById("myPic").src || "https://i.imgur.com/HeIi0wU.png"
    };
  }

  document.getElementById("storyUserAv").src = user?.photo || "https://i.imgur.com/HeIi0wU.png";
  document.getElementById("storyUserName").textContent = user?.displayName || "User";

  const deleteBtn = document.getElementById("storyDeleteBtn");
  if (isOwnStory) {
    deleteBtn.style.display = "block";
  } else {
    deleteBtn.style.display = "none";
  }

  document.getElementById("storyViewerOverlay").classList.add("active");
  renderStorySlide(storyViewerIndex);
}

function renderStorySlide(idx) {
  if (!storyViewerData || idx >= storyViewerData.length) {
    closeStoryViewer();
    return;
  }

  const story = storyViewerData[idx];
  markStorySeen(story.id);

  // Record view in Firestore if viewing someone else's story
  if (currentUser && story.uid !== currentUser.uid) {
    const views = story.views || [];
    if (!views.includes(currentUser.uid)) {
      db.collection("status").doc(story.id).update({
        views: firebase.firestore.FieldValue.arrayUnion(currentUser.uid)
      }).catch(e => console.log("View update error:", e));
      if (!story.views) story.views = [];
      story.views.push(currentUser.uid);
    }
  }

  // Check reshared status
  const resharedBadge = document.getElementById("resharedBadge");
  if (story.resharedFrom && story.resharedFrom.name) {
    document.getElementById("resharedName").textContent = story.resharedFrom.name;
    resharedBadge.style.display = "inline-flex";
  } else {
    resharedBadge.style.display = "none";
  }

  // Own story vs Other story UI
  const isOwnStory = (story.uid === currentUser.uid);
  const statsBar = document.getElementById("storyStatsBar");
  const actionsBar = document.getElementById("storyViewerActions");

  const viewsList = story.views || [];
  const likesList = story.likes || [];
  const resharesList = story.reshares || [];

  if (isOwnStory) {
    if (statsBar) {
      statsBar.style.display = "flex";
      document.getElementById("storyViewsText").innerHTML = `<i data-lucide="eye" style="width: 13px; height: 13px;"></i> ${viewsList.length} view${viewsList.length === 1 ? '' : 's'}`;
      document.getElementById("storyLikesText").innerHTML = `<i data-lucide="heart" style="width: 13px; height: 13px;"></i> ${likesList.length} like${likesList.length === 1 ? '' : 's'}`;
      document.getElementById("storyResharesText").innerHTML = `<i data-lucide="repeat" style="width: 13px; height: 13px;"></i> ${resharesList.length} reshare${resharesList.length === 1 ? '' : 's'}`;
    }
    if (actionsBar) actionsBar.style.display = "none";
  } else {
    if (statsBar) statsBar.style.display = "none";
    if (actionsBar) actionsBar.style.display = "flex";

    const likeBtn = document.getElementById("storyLikeBtn");
    const hasLiked = likesList.includes(currentUser.uid);
    if (likeBtn) {
      likeBtn.classList.toggle("active-like", hasLiked);
      likeBtn.innerHTML = `<i data-lucide="heart" style="width: 18px; height: 18px;"></i>`;
    }
  }
  if (window.lucide) lucide.createIcons();

  const progressRow = document.getElementById("storyProgressRow");
  progressRow.innerHTML = "";
  storyViewerData.forEach((s, i) => {
    const bar = document.createElement("div");
    bar.className = "story-prog-bar";
    const fill = document.createElement("div");
    fill.className = "story-prog-fill";
    fill.id = `spf-${i}`;
    if (i < idx) fill.style.width = "100%";
    bar.appendChild(fill);
    progressRow.appendChild(bar);
  });

  document.getElementById("storyUserTime").textContent = formatTime(story.createdAt);

  // A TEXT story's colour is the story. Resolve the saved preset up front so
  // the full-screen backdrop can carry it — otherwise only the 9:16 frame is
  // coloured and the rest of the screen falls back to the blue wash, which is
  // exactly the "only part/middle of it" report.
  const textTheme = (story.type === "text" && story.bg) ? storyBgPreset(story.bg) : null;
  const overlayEl = document.getElementById("storyViewerOverlay");
  const mainEl = document.getElementById("storyViewerMain");
  if (overlayEl) overlayEl.classList.toggle("story-themed", !!textTheme);
  if (mainEl) mainEl.classList.toggle("is-text-story", !!textTheme);

  const bg = document.getElementById("storyViewerBg");
  bg.innerHTML = "";
  if (story.url && story.type !== "music") {
    const bgEl = story.type === "video" ? document.createElement("video") : document.createElement("img");
    bgEl.src = story.url;
    if (story.type === "video") {
      bgEl.autoplay = true;
      bgEl.muted = true;
      bgEl.loop = true;
    }
    bg.appendChild(bgEl);
  } else if (textTheme) {
    // Whole screen, one gradient — no seam where the 420px column would end,
    // because only this full-bleed layer is painted (the column stays clear).
    bg.style.background = textTheme.css;
  } else {
    bg.style.background = "linear-gradient(135deg, var(--primary), var(--primary-dk))";
  }

  const content = document.getElementById("storyViewerContent");
  content.innerHTML = "";
  // Drop the 9:16 frame + letterbox padding so the themed slide IS the screen.
  content.classList.toggle("is-text-story", !!textTheme);
  // A 9:16 story frame INSIDE the padded content area, mirroring the composer's
  // frame exactly. Caption/sticker positions are normalized to this box in both
  // places, so a drop in the editor lands in the same spot in the viewer.
  const storyFrame = document.createElement("div");
  storyFrame.className = "story-viewer-frame";
  content.appendChild(storyFrame);

  // Story media loading indicator — delay showing by 900ms so fast connections
  // display and play instantly with zero rolling-circle flash. It only appears
  // when the network is genuinely slow.
  const loadingEl = document.getElementById("storyLoading");
  let _storyLoadTimer = null;
  const showLoading = () => {
    clearTimeout(_storyLoadTimer);
    _storyLoadTimer = setTimeout(() => {
      if (loadingEl) loadingEl.classList.add("show");
    }, 900);
  };
  const hideLoading = () => {
    clearTimeout(_storyLoadTimer);
    _storyLoadTimer = null;
    if (loadingEl) loadingEl.classList.remove("show");
  };

  if (storyAudioElement) {
    storyAudioElement.pause();
    storyAudioElement = null;
  }

  const musicBadge = document.getElementById("musicBadge");

  function startStoryAnimation(duration) {
    storyCurrentDuration = duration;
    storyPauseElapsed = 0;
    isStoryPaused = false;
    const indicator = document.getElementById("storyPauseIndicator");
    if (indicator) indicator.classList.remove("show");

    clearTimeout(storyTimer);
    cancelAnimationFrame(storyAnimFrame);
    const fillEl = document.getElementById(`spf-${idx}`);
    if (!fillEl) return;
    storyProgressStart = Date.now();

    function animFill() {
      if (isStoryPaused) return;
      const elapsed = Date.now() - storyProgressStart;
      const pct = Math.min((elapsed / storyCurrentDuration) * 100, 100);
      fillEl.style.width = pct + "%";
      if (pct < 100) {
        storyAnimFrame = requestAnimationFrame(animFill);
      } else {
        storyPauseElapsed = 0;
        storyViewerIndex++;
        renderStorySlide(storyViewerIndex);
      }
    }

    storyAnimFrame = requestAnimationFrame(animFill);
  }

  if (story.type === "image" && story.url) {
    const img = document.createElement("img");
    showLoading();
    img.onload = hideLoading;
    img.onerror = hideLoading;
    img.src = story.url;
    img.alt = "story";
    img.style.cssText = "width: 100%; height: 100%; object-fit: contain;";
    storyFrame.appendChild(img);

    if (story.text) {
      const txt = document.createElement("div");
      const cp = (story.captionPos && typeof story.captionPos.x === "number") ? story.captionPos : { x: 0.5, y: 0.78 };
      txt.style.cssText = "position: absolute; left: " + (cp.x * 100) + "%; top: " + (cp.y * 100) + "%; transform: translate(-50%, -50%); max-width: 86%; text-align: center; font-size: 18px; font-weight: 700; color: white; text-shadow: 0 2px 8px rgba(0,0,0,0.8); padding: 0 8px; word-break: break-word; line-height: 1.4; z-index: 5;";
      txt.innerHTML = linkify(story.text);
      storyFrame.appendChild(txt);
    }

    let duration = 5000;
    if (story.musicData && story.musicData.previewUrl) {
      duration = story.musicData.duration * 1000 || 5000;
      playStoryMusic(story.musicData);
      musicBadge.textContent = `🎵 ${story.musicData.title}`;
      musicBadge.style.display = "block";
    } else {
      musicBadge.style.display = "none";
    }
    startStoryAnimation(duration);
  } else if (story.type === "video" && story.url) {
    const vid = document.createElement("video");
    vid.preload = "auto";
    showLoading();
    vid.addEventListener("canplay", hideLoading);
    vid.addEventListener("canplaythrough", hideLoading);
    vid.addEventListener("playing", hideLoading);
    vid.addEventListener("timeupdate", () => { if (!vid.paused) hideLoading(); });
    vid.addEventListener("waiting", showLoading);
    vid.addEventListener("stalled", showLoading);
    vid.addEventListener("error", hideLoading);
    const _onStoryOnline = () => {
      if (!document.body.contains(vid)) {
        window.removeEventListener("online", _onStoryOnline);
        return;
      }
      if (vid.readyState < 2 || vid.error) {
        try { vid.load(); } catch (e) {}
      }
      if (!isStoryPaused) {
        try { vid.play().catch(() => {}); } catch (e) {}
      }
    };
    window.addEventListener("online", _onStoryOnline);
    vid.src = story.url;
    vid.autoplay = true;
    vid.playsInline = true;
    vid.style.cssText = "width: 100%; height: 100%; object-fit: contain;";
    storyFrame.appendChild(vid);

    let metadataLoaded = false;
    let videoDuration = 0;

    vid.addEventListener("loadedmetadata", () => {
      metadataLoaded = true;
      videoDuration = Math.ceil(vid.duration * 1000);

      if (story.musicData && story.musicData.previewUrl) {
        vid.muted = true;
        const musicDuration = story.musicData.duration * 1000 || 5000;
        playStoryMusic(story.musicData);
        musicBadge.textContent = `🎵 ${story.musicData.title}`;
        musicBadge.style.display = "block";
        startStoryAnimation(musicDuration);
      } else {
        musicBadge.style.display = "none";
        startStoryAnimation(videoDuration > 0 ? videoDuration : 5000);
      }
    });

    setTimeout(() => {
      if (!metadataLoaded) {
        if (story.musicData && story.musicData.previewUrl) {
          vid.muted = true;
          playStoryMusic(story.musicData);
          musicBadge.textContent = `🎵 ${story.musicData.title}`;
          musicBadge.style.display = "block";
          startStoryAnimation(story.musicData.duration * 1000 || 5000);
        } else {
          musicBadge.style.display = "none";
          startStoryAnimation(5000);
        }
      }
    }, 3000);

    if (story.text) {
      const txt = document.createElement("div");
      const cp = (story.captionPos && typeof story.captionPos.x === "number") ? story.captionPos : { x: 0.5, y: 0.78 };
      txt.style.cssText = "position: absolute; left: " + (cp.x * 100) + "%; top: " + (cp.y * 100) + "%; transform: translate(-50%, -50%); max-width: 86%; text-align: center; font-size: 18px; font-weight: 700; color: white; text-shadow: 0 2px 8px rgba(0,0,0,0.8); padding: 0 8px; word-break: break-word; line-height: 1.4; z-index: 5;";
      txt.innerHTML = linkify(story.text);
      storyFrame.appendChild(txt);
    }
  } else if (story.type === "text" || story.text) {
    hideLoading();
    const div = document.createElement("div");
    div.className = "story-text-slide";
    // Saved canvas colour. Stories posted before this existed carry no `bg`,
    // so they keep the original blue gradient from CSS.
    if (story.bg) {
      const _bg = storyBgPreset(story.bg);
      div.style.background = _bg.css;
      div.classList.add("ink-" + _bg.ink);
    }
    div.innerHTML = linkify(story.text || "");
    storyFrame.appendChild(div);

    let duration = 6000;
    if (story.musicData && story.musicData.previewUrl) {
      duration = story.musicData.duration * 1000 || 6000;
      playStoryMusic(story.musicData);
      musicBadge.textContent = `🎵 ${story.musicData.title}`;
      musicBadge.style.display = "block";
    } else {
      musicBadge.style.display = "none";
    }
    startStoryAnimation(duration);
  } else if (story.type === "music" && story.musicData) {
    hideLoading();
    const overlay = document.createElement("div");
    overlay.style.cssText = "position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 20px; padding: 40px; text-align: center; z-index: 5;";

    const label = document.createElement("div");
    label.style.cssText = "font-size: 14px; color: rgba(255,255,255,0.8); font-weight: 500; letter-spacing: 0.5px; text-transform: uppercase;";
    label.textContent = "🎵 Now Playing";
    overlay.appendChild(label);

    const title = document.createElement("div");
    title.style.cssText = "font-size: 24px; font-weight: 700; color: white; line-height: 1.4; word-break: break-word;";
    title.textContent = story.musicData.title;
    overlay.appendChild(title);

    const artist = document.createElement("div");
    artist.style.cssText = "font-size: 16px; color: rgba(255,255,255,0.7);";
    artist.textContent = story.musicData.artist;
    overlay.appendChild(artist);

    storyFrame.appendChild(overlay);

    const duration = story.musicData.duration * 1000 || 30000;
    playStoryMusic(story.musicData);
    musicBadge.textContent = `🎵 ${story.musicData.title}`;
    musicBadge.style.display = "block";
    startStoryAnimation(duration);
  } else if (story.type === "prompt") {
    // "Add Yours" prompt story — a standalone text prompt that invites responses.
    const overlay = document.createElement("div");
    overlay.className = "prompt-story-overlay";
    overlay.style.cssText = "position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:36px;text-align:center;z-index:5;background:linear-gradient(135deg, var(--primary), var(--primary-dk));";

    const tag = document.createElement("div");
    tag.style.cssText = "font-size:13px;color:rgba(255,255,255,0.75);font-weight:600;letter-spacing:0.5px;text-transform:uppercase;";
    tag.textContent = "➕ Add Yours";
    overlay.appendChild(tag);

    const promptEl = document.createElement("div");
    promptEl.style.cssText = "font-size:26px;font-weight:800;color:#fff;line-height:1.35;word-break:break-word;text-shadow:0 2px 12px rgba(0,0,0,0.5);";
    promptEl.innerHTML = linkify(story.promptText || story.text || "");
    overlay.appendChild(promptEl);

    const pid = story.promptId;
    let responseCount = 0;
    if (pid) {
      Object.values(userStatuses).forEach(arr => {
        (arr || []).forEach(s => { if (s.promptId === pid && s.type !== "prompt") responseCount++; });
      });
    }

    const ctaWrap = document.createElement("div");
    ctaWrap.style.cssText = "display:flex;flex-direction:column;gap:10px;align-items:center;margin-top:8px;";

    const addBtn = document.createElement("button");
    addBtn.textContent = "➕ Add Yours";
    addBtn.className = "addyours-cta-btn";
    addBtn.onclick = (ev) => { ev.stopPropagation(); openAddYoursComposer(story.promptId || null, story.promptText || story.text || ""); };
    ctaWrap.appendChild(addBtn);

    if (responseCount > 0) {
      const viewAll = document.createElement("button");
      viewAll.textContent = `👁 View all ${responseCount} response${responseCount > 1 ? 's' : ''}`;
      viewAll.className = "addyours-viewall-btn";
      viewAll.onclick = (ev) => { ev.stopPropagation(); openPromptResponsesModal(story.promptId || pid); };
      ctaWrap.appendChild(viewAll);
    }
    overlay.appendChild(ctaWrap);
    storyFrame.appendChild(overlay);

    musicBadge.style.display = "none";
    startStoryAnimation(8000);
  } else if (story.type === "question") {
    // "Ask a Question" sticker story — viewers tap to type an answer that is
    // sent to the asker as a chat reply (WhatsApp-style).
    const overlay = document.createElement("div");
    overlay.className = "prompt-story-overlay";
    overlay.style.cssText = "position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:36px;text-align:center;z-index:5;background:linear-gradient(135deg,#7c3aed,#5b21b6);";

    const tag = document.createElement("div");
    tag.style.cssText = "font-size:13px;color:rgba(255,255,255,0.8);font-weight:600;letter-spacing:0.5px;text-transform:uppercase;";
    tag.textContent = "❓ Ask a Question";
    overlay.appendChild(tag);

    const qEl = document.createElement("div");
    qEl.style.cssText = "font-size:26px;font-weight:800;color:#fff;line-height:1.35;word-break:break-word;text-shadow:0 2px 12px rgba(0,0,0,0.5);";
    qEl.innerHTML = linkify(story.questionText || story.text || "");
    overlay.appendChild(qEl);

    const ctaWrap = document.createElement("div");
    ctaWrap.style.cssText = "display:flex;flex-direction:column;gap:10px;align-items:center;margin-top:8px;";

    const answerBtn = document.createElement("button");
    answerBtn.textContent = "💬 Type your answer";
    answerBtn.className = "addyours-cta-btn";
    answerBtn.onclick = (ev) => { ev.stopPropagation(); answerStoryQuestion(story); };
    ctaWrap.appendChild(answerBtn);
    overlay.appendChild(ctaWrap);
    storyFrame.appendChild(overlay);

    musicBadge.style.display = "none";
    startStoryAnimation(8000);
  } else {
    musicBadge.style.display = "none";
    startStoryAnimation(5000);
  }

  // Interactive sticker overlay (WhatsApp-style): a small card riding on the
  // image/video/text. Tapping it brings up the SAME prompt for the viewer —
  // Add Yours → composer seeded with the same prompt (post your own photo);
  // Question → type an answer → chat reply to the asker.
  if (story.sticker && story.sticker.text) {
    const sk = story.sticker;
    const isQ = sk.type === "question";
    const skEl = document.createElement("div");
    skEl.className = "story-sticker-overlay";
    const skPos = (sk.pos && typeof sk.pos.x === "number") ? sk.pos : { x: 0.5, y: 0.5 };
    skEl.style.left = (skPos.x * 100) + "%";
    skEl.style.top = (skPos.y * 100) + "%";
    skEl.innerHTML = `
      <div class="ws-sticker-card ${isQ ? "ws-sticker-card--question" : "ws-sticker-card--addyours"}">
        <div class="ws-sticker-accent"></div>
        <div class="ws-sticker-content">
          <div class="ws-sticker-label">${isQ ? "❓ Ask a Question" : "➕ Add Yours"}</div>
          <div class="ws-sticker-text">${escapeHtml(sk.text)}</div>
        </div>
      </div>`;
    skEl.onclick = (ev) => {
      ev.stopPropagation();
      if (sk.type === "question") {
        answerStoryQuestion(story);
      } else {
        openAddYoursComposer(sk.id, sk.text);
      }
    };
    storyFrame.appendChild(skEl);
  } else if (story.promptId && story.type !== "prompt") {
    // Legacy: an "Add Yours" response story (has promptId, isn't a prompt).
    // Tapping reopens the composer seeded with the same prompt so the viewer
    // can post their own; "View all responses" browses the chain.
    const sticker = document.createElement("div");
    sticker.className = "addyours-sticker";
    sticker.innerHTML = `<div class="addyours-sticker-icon">➕</div>
      <div class="addyours-sticker-body">
        <div class="addyours-sticker-label">Add Yours</div>
        <div class="addyours-sticker-prompt">${escapeHtml(story.promptText || "")}</div>
        <div class="addyours-sticker-viewall" onclick="event.stopPropagation(); openPromptResponsesModal('${jsStr(story.promptId)}');">View all responses</div>
      </div>`;
    sticker.onclick = (ev) => { ev.stopPropagation(); openAddYoursComposer(story.promptId, story.promptText || story.text || ""); };
    storyFrame.appendChild(sticker);
  }
}

// Send a typed answer to an "Ask a Question" story as a chat reply to the asker.
async function answerStoryQuestion(story) {
  if (!currentUser || !story) return;
  if (story.uid === currentUser.uid) {
    showNotifToast("This is your own question", "info");
    return;
  }
  // Pause the running story while the viewer types an answer.
  if (typeof pauseStoryPlayback === "function") pauseStoryPlayback();
  // The question text lives on story.sticker.text (WhatsApp-style image sticker)
  // or, for legacy standalone question stories, on story.questionText/story.text.
  const sticker = story.sticker || null;
  const question = (sticker && sticker.type === "question" && sticker.text)
    || story.questionText || story.text || "";
  const qId = (sticker && sticker.id) || story.questionId || null;
  const answer = await nexaPrompt("Answer: " + question, { value: "", title: "Your Answer", okLabel: "Send" });
  if (answer === null || !answer.trim()) return;
  const reply = answer.trim();
  try {
    const storyAnswerMsg = {
      from: currentUser.uid,
      to: story.uid,
      text: "❓ " + question + "\n💬 " + reply,
      messageId: "m_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8),
      storyReplyId: story.id || null,
      storyReplyUid: story.uid,
      storyQuestionId: qId,
      storyQuestionText: question,
      storyQuestionAnswer: reply,
      storyUrl: story.url || null,
      storyText: story.text || null,
      storyType: story.type || "question",
      createdAt: Date.now(),
      read: false,
      status: "sent"
    };
    await db.collection("chats").add(storyAnswerMsg);
    notifyPeerOfMessage(storyAnswerMsg);
    showNotifToast("✓ Answer sent", "success");
    // Pushed above by notifyPeerOfMessage (sender-side; no backend listener).

  } catch (err) {
    showNotifToast("Failed to send answer: " + err.message, "error");
  }
}

let isStoryPaused = false;
let storyPauseElapsed = 0;

function handleStoryContentClick(e) {
  if (e.target.closest('#storyViewerActions') || e.target.closest('#storyViewerHeader') || e.target.closest('#storyStatsBar') || e.target.closest('.story-sticker-overlay') || e.target.closest('.addyours-sticker') || e.target.closest('.prompt-story-overlay') || e.target.closest('.addyours-cta-btn') || e.target.closest('.addyours-viewall-btn')) return;
  toggleStoryPause();
}

function toggleStoryPause() {
  if (isStoryPaused) {
    resumeStoryPlayback();
  } else {
    pauseStoryPlayback();
  }
}

function pauseStoryPlayback() {
  isStoryPaused = true;
  cancelAnimationFrame(storyAnimFrame);
  clearTimeout(storyTimer);
  if (storyProgressStart) {
    storyPauseElapsed += Date.now() - storyProgressStart;
  }
  if (storyAudioElement && !storyAudioElement.paused) storyAudioElement.pause();
  const vid = document.querySelector('#storyViewerContent video');
  if (vid && !vid.paused) vid.pause();
  // No on-screen PAUSED indicator — it would block the sticker. The story
  // simply pauses on tap and resumes on the next tap.
}

function resumeStoryPlayback() {
  isStoryPaused = false;
  const indicator = document.getElementById('storyPauseIndicator');
  if (indicator) indicator.classList.remove('show');

  if (storyAudioElement && storyAudioElement.paused) storyAudioElement.play().catch(() => {});
  const vid = document.querySelector('#storyViewerContent video');
  if (vid && vid.paused) vid.play().catch(() => {});

  if (storyCurrentDuration > 0) {
    storyProgressStart = Date.now();
    const idx = storyViewerIndex;
    const fillEl = document.getElementById(`spf-${idx}`);

    function animFill() {
      if (isStoryPaused) return;
      const currentElapsed = storyPauseElapsed + (Date.now() - storyProgressStart);
      const pct = Math.min((currentElapsed / storyCurrentDuration) * 100, 100);
      if (fillEl) fillEl.style.width = pct + "%";

      if (pct < 100) {
        storyAnimFrame = requestAnimationFrame(animFill);
      } else {
        storyPauseElapsed = 0;
        storyViewerIndex++;
        renderStorySlide(storyViewerIndex);
      }
    }
    storyAnimFrame = requestAnimationFrame(animFill);
  }
}

function playStoryMusic(musicData) {
  if (!musicData || !musicData.previewUrl) return;

  if (storyAudioElement) {
    storyAudioElement.pause();
  }

  storyAudioElement = new Audio();
  storyAudioElement.src = musicData.previewUrl;
  storyAudioElement.volume = 1;
  storyAudioElement.play().catch(err => console.log("Music play error:", err));
}

function prevStorySlide() {
  if (storyViewerIndex > 0) {
    storyViewerIndex--;
    renderStorySlide(storyViewerIndex);
  }
}

function nextStorySlide() {
  storyViewerIndex++;
  renderStorySlide(storyViewerIndex);
}

function stopAllStoryMedia() {
  clearTimeout(storyTimer);
  if (window.storySlideTimer) {
    clearInterval(window.storySlideTimer);
    window.storySlideTimer = null;
  }
  cancelAnimationFrame(storyAnimFrame);

  if (storyAudioElement) {
    try {
      storyAudioElement.pause();
      storyAudioElement.removeAttribute("src");
      storyAudioElement.load();
    } catch(e) {}
    storyAudioElement = null;
  }

  const overlay = document.getElementById("storyViewerOverlay");
  if (overlay) {
    overlay.querySelectorAll("video, audio").forEach(media => {
      try {
        media.pause();
        media.removeAttribute("src");
        media.load();
      } catch(e) {}
    });
  }

  const content = document.getElementById("storyViewerContent");
  if (content) content.innerHTML = "";
}

function closeStoryViewer() {
  stopAllStoryMedia();
  const overlay = document.getElementById("storyViewerOverlay");
  if (overlay) overlay.classList.remove("active");
  const replyInput = document.getElementById("storyReplyInput");
  if (replyInput) replyInput.value = "";
  const musicBadge = document.getElementById("musicBadge");
  if (musicBadge) musicBadge.style.display = "none";
  const loadingEl = document.getElementById("storyLoading");
  if (loadingEl) loadingEl.classList.remove("show");
  storyViewerData = null;
  viewingStoryUid = null;
  isStoryPaused = false;
  storyPauseElapsed = 0;
}

// Auto-stop story when switching tab or leaving page
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") {
    closeStoryViewer();
    if (activeAudioPlayer) {
      try { activeAudioPlayer.pause(); } catch(e) {}
    }
  }
});

window.addEventListener("pagehide", closeStoryViewer);

window.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    closeStoryViewer();
    closeViewOnceModal();
    closeProfilePicModal();
  }
});

async function deleteStory() {
  if (!storyViewerData || storyViewerIndex >= storyViewerData.length) return;
  const story = storyViewerData[storyViewerIndex];
  if (await nexaConfirm("Your story will be removed immediately.", { title: "Delete story?", okLabel: "Delete", danger: true })) {
    db.collection("status").doc(story.id).delete().then(() => {
      storyViewerData.splice(storyViewerIndex, 1);
      if (storyViewerIndex >= storyViewerData.length) storyViewerIndex--;
      if (storyViewerData.length > 0) {
        renderStorySlide(storyViewerIndex);
      } else {
        closeStoryViewer();
      }
      showNotifToast("✓ Story deleted", "success");
    });
  }
}

async function sendStoryReply() {
  if (!storyViewerData || !viewingStoryUid || viewingStoryUid === currentUser.uid) return;
  const text = document.getElementById("storyReplyInput").value.trim();
  if (!text) return;

  const currentStory = storyViewerData[storyViewerIndex] || {};

  try {
    const storyReplyMsg = {
      from: currentUser.uid,
      to: viewingStoryUid,
      text: text,
      messageId: "m_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8),
      storyReplyId: currentStory.id || null,
      storyReplyUid: viewingStoryUid,
      storyUrl: currentStory.url || null,
      storyText: currentStory.text || null,
      storyType: currentStory.type || "image",
      storyMusicTitle: currentStory.musicData ? currentStory.musicData.title : null,
      createdAt: Date.now(),
      read: false,
      status: "sent"
    };
    await db.collection("chats").add(storyReplyMsg);
    notifyPeerOfMessage(storyReplyMsg);

    showNotifToast("✓ Reply sent", "success");
    // Pushed above by notifyPeerOfMessage (sender-side).
    document.getElementById("storyReplyInput").value = "";
  } catch (err) {
    showNotifToast("Failed to send reply", "error");
  }
}

async function reshareStory() {
  if (!storyViewerData || storyViewerIndex >= storyViewerData.length) return;
  const story = storyViewerData[storyViewerIndex];
  if (!currentUser) return;

  if (story.uid === currentUser.uid) {
    showNotifToast("You cannot reshare your own story", "info");
    return;
  }

  const storyOwner = allUsersData.find(u => u.uid === story.uid);
  const ownerName = storyOwner ? (storyOwner.displayName || "User") : (document.getElementById("storyUserName")?.textContent || "User");

  try {
    const resharedData = {
      uid: currentUser.uid,
      type: story.type || "image",
      url: story.url || null,
      text: story.text || null,
      // Carry the text-story colour forward too, or a reshared text story
      // loses its background and falls back to the default blue.
      bg: story.bg || null,
      musicData: story.musicData || null,
      // Carry the interactive sticker + prompt/question chain forward so a
      // reshared "Add Yours" / "Ask a Question" story keeps the same prompt
      // viewers can tap into (WhatsApp-style reshare of an Add Yours story).
      sticker: story.sticker || null,
      promptId: story.promptId || null,
      promptText: story.promptText || null,
      questionId: story.questionId || null,
      questionText: story.questionText || null,
      resharedFrom: {
        uid: story.uid,
        name: ownerName
      },
      createdAt: Date.now(),
      expireAt: firebase.firestore.Timestamp.fromMillis(Date.now() + 24 * 60 * 60 * 1000),
      views: [],
      likes: [],
      reshares: [],
      hiddenFrom: storyExclusions.slice()
    };

    await db.collection("status").add(resharedData);
    await db.collection("status").doc(story.id).update({
      reshares: firebase.firestore.FieldValue.arrayUnion(currentUser.uid)
    });

    if (!story.reshares) story.reshares = [];
    story.reshares.push(currentUser.uid);

    showNotifToast("🔁 Reshared story to your updates!", "success");
    renderStorySlide(storyViewerIndex);
  } catch (err) {
    showNotifToast("Failed to reshare story: " + err.message, "error");
  }
}

async function reactToStory() {
  if (!storyViewerData || storyViewerIndex >= storyViewerData.length) return;
  const story = storyViewerData[storyViewerIndex];
  if (!currentUser) return;

  const likes = story.likes || [];
  const hasLiked = likes.includes(currentUser.uid);

  try {
    if (hasLiked) {
      await db.collection("status").doc(story.id).update({
        likes: firebase.firestore.FieldValue.arrayRemove(currentUser.uid)
      });
      story.likes = likes.filter(id => id !== currentUser.uid);
      showNotifToast("Unliked story", "info");
    } else {
      await db.collection("status").doc(story.id).update({
        likes: firebase.firestore.FieldValue.arrayUnion(currentUser.uid)
      });
      if (!story.likes) story.likes = [];
      story.likes.push(currentUser.uid);
      showNotifToast("❤ Liked story!", "success");
    }
    renderStorySlide(storyViewerIndex);
  } catch (err) {
    showNotifToast("Error reacting to story: " + err.message, "error");
  }
}

/* =========================================================================
   "ADD YOURS" — WhatsApp-style prompt sticker on stories.
   A prompt story (type:"prompt") carries a promptId + promptText. Viewers tap
   "Add Yours" to post their own response (image/video/text) linked to the same
   promptId, forming a reshare chain. "View all responses" browses the chain.
   ========================================================================= */
let addYoursFile = null;
let addYoursTab = "image";
let activeAddYoursPrompt = { promptId: null, promptText: "" };

// ── Story stickers (WhatsApp-style) ───────────────────────────────────
// A sticker is ATTACHED to a normal photo/video/text story (never posted on
// its own). pendingStorySticker = { type:"addYours"|"question", text, id }.
// On share, it is saved as statusData.sticker. Viewers who tap the sticker
// overlay get the same prompt (Add Yours → post own photo w/ same promptId;
// Question → type answer → chat reply to asker).
let pendingStorySticker = null;
// When the user taps a sticker (➕/❓) before picking a photo, we remember
// their choice here, open the image picker, and re-run attachStorySticker()
// once a photo is chosen so the sticker attaches smoothly (WhatsApp flow).
let pendingStickerChoice = null;

function updateStoryStickerPreview() {
  refreshStickerToolButton();
  renderStoryStickerPreview();
  // In the plain Text tab the textarea IS the story, so the draggable caption
  // overlay is hidden there (renderStatusCaption does that) — no re-render needed.
  if (statusTab !== "text") {
    renderStickerOnImage();
    renderStatusCaption();
  } else {
    renderStoryTextPreview();
  }
}

// Size the 9:16 story frame to fit the stage (the space between the floating
// header and the bottom sheet). CSS keeps the 9:16 ratio; JS just picks the
// limiting dimension so the frame is as large as it can be without cropping.
function sizeStoryFrame() {
  const stage = document.getElementById("statusPreviewWrapHost");
  const frame = document.getElementById("statusStoryFrame");
  if (!stage || !frame) return;
  const w = stage.clientWidth, h = stage.clientHeight;
  if (!w || !h) return;
  // A text story is a coloured canvas, not a photo: it fills the whole stage
  // edge to edge (WhatsApp model) instead of being letterboxed into 9:16.
  if (storyBgActive()) {
    frame.style.width = w + "px";
    frame.style.height = h + "px";
    return;
  }
  const availH = Math.max(120, h - 24);
  const availW = Math.max(90, w - 24);
  const byH = { w: availH * 9 / 16, h: availH };
  const byW = { w: availW, h: availW * 16 / 9 };
  const fit = byH.w <= availW ? byH : byW;
  frame.style.width = Math.round(fit.w) + "px";
  frame.style.height = Math.round(fit.h) + "px";
}

// Collapsible music panel — keeps the bottom sheet compact by default.
function toggleMusicPanel(force) {
  const panel = document.getElementById("musicControls");
  const btn = document.getElementById("musicToggleBtn");
  if (!panel) return;
  const open = (typeof force === "boolean") ? force : panel.classList.contains("collapsed");
  panel.classList.toggle("collapsed", !open);
  if (btn) btn.classList.toggle("open", open);
}

// Render the caption ON the editor canvas at its saved (normalized) position.
// The caption is only shown for media/text tabs when there's text — the plain
// "text" story renders its own full-bleed slide instead.
function renderStatusCaption() {
  const el = document.getElementById("statusCaptionOverlay");
  if (!el) return;
  const ta = document.getElementById("statusTextInput");
  const val = (ta && ta.value || "").trim();
  const show = !!val && statusTab !== "text";
  if (!show) { el.style.display = "none"; el.innerHTML = ""; return; }
  el.style.display = "block";
  el.style.left = (statusCaptionPos.x * 100) + "%";
  el.style.top = (statusCaptionPos.y * 100) + "%";
  // linkify() escapes internally — pass RAW text so it isn't double-escaped.
  el.innerHTML = linkify(val);
  applyStoryDrag(el, statusCaptionPos);
  if (!storyDragHintSeen) el.classList.add("drag-hint");
}

// Make a canvas element draggable; writes its normalized centre back into the
// given position object (clamped so it can't be dragged off the canvas).
let storyDragHintSeen = false;
function applyStoryDrag(el, posObj) {
  if (!el) return;
  if (el._nexaDragBound) { positionFromObj(el, posObj); return; }
  el._nexaDragBound = true;
  let dragging = false;
  // Positions are normalized to the 9:16 STORY FRAME — the same box the viewer
  // renders — so a drop here appears in the identical spot when viewed.
  const host = () => document.getElementById("statusStoryFrame")
    || document.getElementById("statusPreviewWrapHost")
    || document.querySelector("#statusModalBox .status-preview-wrap");
  const applyPos = (nx, ny) => {
    posObj.x = nx; posObj.y = ny;
    el.style.left = (nx * 100) + "%";
    el.style.top = (ny * 100) + "%";
  };
  const move = (clientX, clientY) => {
    const h = host();
    if (!h) return;
    const r = h.getBoundingClientRect();
    if (!r.width || !r.height) return;
    // Clamp by the element's OWN half-size so it can be dropped near any edge
    // (the old fixed 6%..94% clamp let wide sticker cards clip off-frame).
    const ew = el.offsetWidth || 0, eh = el.offsetHeight || 0;
    const mx = Math.min(0.45, (ew / 2 + 6) / r.width);
    const my = Math.min(0.45, (eh / 2 + 6) / r.height);
    let nx = (clientX - r.left) / r.width;
    let ny = (clientY - r.top) / r.height;
    nx = Math.max(mx, Math.min(1 - mx, nx));
    ny = Math.max(my, Math.min(1 - my, ny));
    applyPos(nx, ny);
  };
  const start = (e) => {
    dragging = true;
    storyDragHintSeen = true;
    el.classList.add("dragging");
    el.classList.remove("drag-hint");
    try { el.setPointerCapture(e.pointerId); } catch (_) {}
    e.preventDefault();
  };
  const onMove = (e) => { if (dragging) { move(e.clientX, e.clientY); e.preventDefault(); } };
  const end = () => {
    if (!dragging) return;
    dragging = false;
    el.classList.remove("dragging");
    // Gentle snap to the centre lines so it's easy to line things up.
    const nx = Math.abs(posObj.x - 0.5) < 0.05 ? 0.5 : posObj.x;
    const ny = Math.abs(posObj.y - 0.5) < 0.05 ? 0.5 : posObj.y;
    if (nx !== posObj.x || ny !== posObj.y) applyPos(nx, ny);
  };
  el.addEventListener("pointerdown", start);
  el.addEventListener("pointermove", onMove);
  el.addEventListener("pointerup", end);
  el.addEventListener("pointercancel", end);
  el.addEventListener("lostpointercapture", end);
}
function positionFromObj(el, posObj) {
  el.style.left = (posObj.x * 100) + "%";
  el.style.top = (posObj.y * 100) + "%";
}

// Enable/disable the sticker toolbar button based on whether there's content
// (a photo/video file, or typed text) to attach the sticker to.
// NOTE: we never set the `disabled` HTML attribute — a disabled button
// swallows clicks silently (so tapping ➕ "Add Yours" did nothing at all,
// which is the bug the user hit). Instead we only toggle a visual class and
// let toggleStickerTray/attachStorySticker handle the no-media case by
// opening the image picker first (WhatsApp-style: pick a photo, then sticker).
function refreshStickerToolButton() {
  const btn = document.getElementById("stickerToolBtn");
  if (!btn) return;
  const hasMedia = (statusTab === "image" || statusTab === "video") && statusFile;
  const hasText = statusTab === "text" && (document.getElementById("statusTextInput")?.value.trim() || "");
  const hasMusic = statusTab === "music" && selectedMusicData;
  btn.classList.toggle("disabled", !(hasMedia || hasText || hasMusic));
}

function toggleStickerTray(ev) {
  ev.stopPropagation();
  const btn = document.getElementById("stickerToolBtn");
  const hasContent = btn && !btn.classList.contains("disabled");
  if (!hasContent) {
    // No media yet → start the WhatsApp flow: open the image picker so the
    // user can choose a photo first, THEN add the sticker. We don't toast a
    // generic "pick a photo first" because that reads as "the button's broken".
    showNotifToast("Pick a photo first — stickers attach to your photo", "info");
    pendingStickerChoice = null; // cleared; user must tap a sticker again after media
    switchStatusTab("image");
    return;
  }
  const tray = document.getElementById("stickerTray");
  if (!tray) return;
  tray.classList.toggle("open");
}

function closeStickerTray() {
  const tray = document.getElementById("stickerTray");
  if (tray) tray.classList.remove("open");
}

// Render the sticker ON the preview image (WhatsApp-style sticker card).
function renderStickerOnImage() {
  const host = document.getElementById("stickerOnImage");
  if (!host) return;
  if (!pendingStorySticker) { host.innerHTML = ""; host.classList.remove("has-sticker"); return; }
  const s = pendingStorySticker;
  const isQ = s.type === "question";
  host.classList.add("has-sticker");
  host.style.left = (statusStickerPos.x * 100) + "%";
  host.style.top = (statusStickerPos.y * 100) + "%";
  host.innerHTML = `
    <div class="ws-sticker-card ${isQ ? "ws-sticker-card--question" : "ws-sticker-card--addyours"}">
      <div class="ws-sticker-accent"></div>
      <div class="ws-sticker-content">
        <div class="ws-sticker-label">${isQ ? "❓ Ask a Question" : "➕ Add Yours"}</div>
        <div class="ws-sticker-text">${escapeHtml(s.text)}</div>
      </div>
      <button class="ws-sticker-remove" onclick="event.stopPropagation(); removeStorySticker()" title="Remove sticker"><i data-lucide="x" style="width: 13px; height: 13px;"></i></button>
    </div>`;
  applyStoryDrag(host, statusStickerPos);
  if (!storyDragHintSeen) host.classList.add("drag-hint");
}

function renderStoryStickerPreview() {
  const el = document.getElementById("storyStickerPreview");
  if (!el) return;
  if (!pendingStorySticker) { el.innerHTML = ""; return; }
  const s = pendingStorySticker;
  const icon = s.type === "question" ? "❓" : "➕";
  const label = s.type === "question" ? "Ask a Question" : "Add Yours";
  el.innerHTML = `
    <div class="story-sticker-chip">
      <span class="story-sticker-chip-icon">${icon}</span>
      <span class="story-sticker-chip-label">${label}</span>
      <span class="story-sticker-chip-text">${escapeHtml(s.text)}</span>
      <button class="story-sticker-chip-remove" onclick="removeStorySticker()" title="Remove"><i data-lucide="x" style="width: 11px; height: 11px;"></i></button>
    </div>`;
}

async function attachStorySticker(type) {
  if (!currentUser) { showNotifToast("Please login first", "error"); return; }
  // Stickers ride on photo/video/text/music stories — require content first.
  const hasMedia = (statusTab === "image" || statusTab === "video") && statusFile;
  const hasText = statusTab === "text" && (document.getElementById("statusTextInput").value.trim() || "");
  const hasMusic = statusTab === "music" && selectedMusicData;
  if (!hasMedia && !hasText && !hasMusic) {
    // WhatsApp flow: no media yet → remember which sticker the user wants,
    // open the image picker, and once a photo is chosen we re-invoke this to
    // prompt for the sticker text and attach it. This is the fix for "the
    // Add Yours plus button does nothing" — it now opens the picker.
    pendingStickerChoice = type;
    showNotifToast("Pick a photo first, then add your sticker", "info");
    switchStatusTab("image");
    closeStickerTray();
    return;
  }
  const text = await nexaPrompt(type === "question" ? "Ask a question" : "Add Yours prompt", { value: "", title: type === "question" ? "Ask a Question" : "Add Yours", okLabel: "Continue", maxLength: 120 });
  if (text === null) { pendingStickerChoice = null; return; }
  const t = text.trim();
  if (!t) { showNotifToast("Please type something for the sticker", "error"); return; }
  const id = (type === "question" ? "q_" : "prompt_") + Date.now() + "_" + Math.random().toString(36).substr(2, 8);
  pendingStorySticker = { type, text: t, id };
  pendingStickerChoice = null;
  closeStickerTray();
  renderStickerOnImage();
  renderStoryStickerPreview();
}

function removeStorySticker() {
  pendingStorySticker = null;
  renderStickerOnImage();
  renderStoryStickerPreview();
}

function openAddYoursComposer(promptId, promptText) {
  activeAddYoursPrompt = { promptId: promptId || ("prompt_" + Date.now()), promptText: promptText || "" };
  addYoursFile = null;
  addYoursTab = "image";
  const modal = document.getElementById("addYoursModalOverlay");
  if (!modal) return;
  // Pause the running story so it doesn't auto-advance behind the composer.
  if (typeof pauseStoryPlayback === "function") pauseStoryPlayback();
  document.getElementById("addYoursPromptDisplay").textContent = promptText || "Add Yours";
  document.getElementById("addYoursCaption").value = "";
  document.getElementById("addYoursPreview").innerHTML = "<span>Tap to add a photo</span>";
  document.getElementById("addYoursImgInput").value = "";
  document.getElementById("addYoursVidInput").value = "";
  document.getElementById("addYoursTypeTextBtn").classList.remove("active");
  document.getElementById("addYoursTypeImgBtn").classList.add("active");
  document.getElementById("addYoursTypeVidBtn").classList.remove("active");
  document.getElementById("addYoursCaption").style.display = "block";
  document.getElementById("addYoursCaption").placeholder = "Add a caption (optional)…";
  modal.classList.add("active");
}

function closeAddYoursModal() {
  document.getElementById("addYoursModalOverlay").classList.remove("active");
  addYoursFile = null;
}

function handleAddYoursOverlayClick(e) {
  if (e.target === document.getElementById("addYoursModalOverlay")) closeAddYoursModal();
}

function setAddYoursType(tab) {
  addYoursTab = tab;
  ["Img", "Vid", "Text"].forEach(t => {
    document.getElementById("addYoursType" + t + "Btn").classList.remove("active");
  });
  document.getElementById("addYoursType" + (tab === "image" ? "Img" : tab === "video" ? "Vid" : "Text") + "Btn").classList.add("active");
  const caption = document.getElementById("addYoursCaption");
  const preview = document.getElementById("addYoursPreview");
  addYoursFile = null;
  if (tab === "image") {
    caption.style.display = "block";
    caption.placeholder = "Add a caption (optional)…";
    preview.innerHTML = "<span>Tap to add a photo</span>";
    document.getElementById("addYoursImgInput").click();
  } else if (tab === "video") {
    caption.style.display = "block";
    caption.placeholder = "Add a caption (optional)…";
    preview.innerHTML = "<span>Tap to add a video</span>";
    document.getElementById("addYoursVidInput").click();
  } else {
    caption.style.display = "block";
    caption.placeholder = "Type your response…";
    preview.innerHTML = "<span>Text response</span>";
    caption.focus();
  }
}

function previewAddYoursImage(e) {
  const file = e.target.files[0];
  if (!file) return;
  addYoursFile = file;
  addYoursTab = "image";
  const reader = new FileReader();
  reader.onload = (ev) => {
    document.getElementById("addYoursPreview").innerHTML = `<img src="${ev.target.result}" style="width:100%;height:100%;object-fit:cover;">`;
  };
  reader.readAsDataURL(file);
}

function previewAddYoursVideo(e) {
  const file = e.target.files[0];
  if (!file) return;
  addYoursFile = file;
  addYoursTab = "video";
  const reader = new FileReader();
  reader.onload = (ev) => {
    document.getElementById("addYoursPreview").innerHTML = `<video src="${ev.target.result}" style="width:100%;height:100%;object-fit:cover;" controls></video>`;
  };
  reader.readAsDataURL(file);
}

async function shareAddYoursResponse() {
  if (!currentUser) { showNotifToast("Please login first", "error"); return; }
  const caption = document.getElementById("addYoursCaption").value.trim();
  if (addYoursTab === "text" && !caption) {
    showNotifToast("Please type your response", "error");
    return;
  }
  if ((addYoursTab === "image" || addYoursTab === "video") && !addYoursFile) {
    showNotifToast("Please select a file", "error");
    return;
  }
  const btn = document.getElementById("addYoursShareBtn");
  btn.disabled = true;
  btn.textContent = "Sharing...";
  try {
    let statusData = {
      uid: currentUser.uid,
      type: addYoursTab,
      createdAt: Date.now(),
      expireAt: firebase.firestore.Timestamp.fromMillis(Date.now() + 24 * 60 * 60 * 1000),
      views: [],
      likes: [],
      reshares: [],
      promptId: activeAddYoursPrompt.promptId,
      promptText: activeAddYoursPrompt.promptText
    };
    if (caption) statusData.text = caption;

    if (addYoursTab === "image" && addYoursFile) {
      statusData.url = await uploadFile(addYoursFile);
    } else if (addYoursTab === "video" && addYoursFile) {
      statusData.url = await uploadFile(addYoursFile);
    }
    await db.collection("status").add(statusData);
    closeAddYoursModal();
    showNotifToast("✓ Added your response!", "success");
    // Refresh the current story slide to update the response count.
    if (typeof renderStorySlide === "function" && storyViewerData) renderStorySlide(storyViewerIndex);
  } catch (err) {
    showNotifToast("Failed to share: " + err.message, "error");
  } finally {
    btn.disabled = false;
    btn.textContent = "Share";
  }
}

function openPromptResponsesModal(promptId) {
  const modal = document.getElementById("promptResponsesOverlay");
  if (!modal) return;
  // Pause the running story while browsing responses.
  if (typeof pauseStoryPlayback === "function") pauseStoryPlayback();
  const list = document.getElementById("promptResponsesList");
  const titleEl = document.getElementById("promptResponsesTitle");
  list.innerHTML = '<div style="color:var(--text-3);font-size:13px;padding:20px;text-align:center;">Loading responses…</div>';

  // Gather all stories (prompt + responses) matching this promptId.
  const all = [];
  Object.entries(userStatuses).forEach(([uid, arr]) => {
    (arr || []).forEach(s => {
      if (s.promptId === promptId) all.push(s);
    });
  });
  all.sort((a, b) => a.createdAt - b.createdAt);

  const promptStory = all.find(s => s.type === "prompt");
  const responses = all.filter(s => s.type !== "prompt");
  if (promptStory) {
    titleEl.textContent = promptStory.promptText || promptStory.text || "Add Yours";
  } else if (responses.length) {
    titleEl.textContent = responses[0].promptText || "Add Yours";
  } else {
    titleEl.textContent = "Add Yours";
  }

  if (responses.length === 0) {
    list.innerHTML = '<div style="color:var(--text-3);font-size:13px;padding:30px 20px;text-align:center;">No responses yet. Be the first to add yours!</div>';
  } else {
    list.innerHTML = "";
    responses.forEach(s => {
      const user = allUsersData.find(u => u.uid === s.uid);
      const photo = user?.photo || "https://i.imgur.com/HeIi0wU.png";
      const name = user?.displayName || "User";
      const card = document.createElement("div");
      card.className = "prompt-response-card";
      let mediaHtml = "";
      if (s.type === "image" && s.url) {
        mediaHtml = `<img src="${safeMediaUrl(s.url)}" class="prompt-response-media" onerror="this.src='https://i.imgur.com/HeIi0wU.png'">`;
      } else if (s.type === "video" && s.url) {
        mediaHtml = `<video src="${safeMediaUrl(s.url)}" class="prompt-response-media" controls></video>`;
      } else {
        mediaHtml = `<div class="prompt-response-text">${linkify(s.text || "")}</div>`;
      }
      card.innerHTML = `
        <div class="prompt-response-head">
          <img src="${photo}" class="prompt-response-av" onerror="this.src='https://i.imgur.com/HeIi0wU.png'">
          <div>
            <div class="prompt-response-name">${escapeHtml(name)}</div>
            <div class="prompt-response-time">${formatTime(s.createdAt)}</div>
          </div>
        </div>
        ${mediaHtml}
        ${s.text && s.type !== "text" ? `<div class="prompt-response-caption">${linkify(s.text)}</div>` : ""}
        <button class="prompt-response-viewbtn" onclick="closePromptResponsesModal(); openStoryViewer('${safeId(s.uid)}', '${safeId(s.id)}')">View story</button>
      `;
      list.appendChild(card);
    });
  }
  modal.classList.add("active");
}

function closePromptResponsesModal() {
  document.getElementById("promptResponsesOverlay").classList.remove("active");
}

function handlePromptResponsesOverlayClick(e) {
  if (e.target === document.getElementById("promptResponsesOverlay")) closePromptResponsesModal();
}

/* =========================================================================
   STORY ANALYTICS MODAL (Viewers, Likes, Reshares)
   ========================================================================= */
let currentAnalyticsTab = 'views';

function openStoryAnalyticsModal() {
  if (!storyViewerData || storyViewerIndex >= storyViewerData.length) return;
  const story = storyViewerData[storyViewerIndex];
  if (!currentUser || story.uid !== currentUser.uid) return;

  cancelAnimationFrame(storyAnimFrame);
  clearTimeout(storyTimer);

  const views = story.views || [];
  const likes = story.likes || [];
  const reshares = story.reshares || [];

  document.getElementById("cntViews").textContent = views.length;
  document.getElementById("cntLikes").textContent = likes.length;
  document.getElementById("cntReshares").textContent = reshares.length;

  document.getElementById("storyAnalyticsModal").classList.add("active");
  switchAnalyticsTab('views');
}

function closeStoryAnalyticsModal() {
  document.getElementById("storyAnalyticsModal").classList.remove("active");
  if (storyViewerData) {
    renderStorySlide(storyViewerIndex);
  }
}

function handleAnalyticsOverlayClick(e) {
  if (e.target === document.getElementById("storyAnalyticsModal")) {
    closeStoryAnalyticsModal();
  }
}

function switchAnalyticsTab(tab) {
  currentAnalyticsTab = tab;
  document.querySelectorAll(".analytics-tab").forEach(b => b.classList.remove("active"));
  const btn = document.getElementById(`aTab${tab.charAt(0).toUpperCase() + tab.slice(1)}`);
  if (btn) btn.classList.add("active");

  const list = document.getElementById("analyticsList");
  if (!list || !storyViewerData) return;
  list.innerHTML = "";

  const story = storyViewerData[storyViewerIndex];
  const uids = story[tab] || [];

  if (!uids.length) {
    list.innerHTML = `<div class="no-analytics">No ${tab} yet</div>`;
    return;
  }

  uids.forEach(uid => {
    let u = allUsersData.find(usr => usr.uid === uid);
    if (uid === currentUser.uid) {
      u = {
        displayName: (document.getElementById("myName")?.textContent || "You") + " (You)",
        photo: document.getElementById("myPic")?.src || "https://i.imgur.com/HeIi0wU.png"
      };
    }

    const name = escapeHtml(u ? (u.displayName || "User") : "User");
    const photo = u?.photo || "https://i.imgur.com/HeIi0wU.png";

    const item = document.createElement("div");
    item.className = "analytics-user-item";
    item.innerHTML = `
      <img src="${photo}" class="analytics-user-av" onerror="this.src='https://i.imgur.com/HeIi0wU.png'">
      <div class="analytics-user-name">${name}</div>
    `;
    list.appendChild(item);
  });
}

function openStatusModal() {
  statusTab = 'image';
  statusFile = null;
  document.getElementById("statusImageInput").value = "";
  document.getElementById("statusVideoInput").value = "";
  document.getElementById("statusTextInput").value = "";
  document.getElementById("statusPreview").innerHTML = `<div class="status-empty-state" id="statusEmptyState"><i data-lucide="image-plus" style="width:36px;height:36px;"></i><span>Tap a tab below to add a photo, video or text</span></div>`;
  document.getElementById("musicResults").innerHTML = "";
  document.getElementById("musicSelectedBox").innerHTML = "";
  selectedMusicData = null;
  musicDuration = 30;
  document.getElementById("musicSearchInput").value = "";

  // Fresh positions each time the editor opens (caption low-centre, sticker
  // bottom-centre) so the previous story's layout doesn't carry over. Mutate in
  // place — the drag handlers hold a reference to these objects.
  statusCaptionPos.x = 0.5; statusCaptionPos.y = 0.62;
  statusStickerPos.x = 0.5; statusStickerPos.y = 0.8;

  pendingStorySticker = null;
  statusBgId = 'classic';
  renderStoryStickerPreview();
  renderStickerOnImage();
  renderStatusCaption();
  closeStickerTray();

  switchStatusTab('image');
  document.getElementById("statusModalOverlay").classList.add("active");
  // Music starts collapsed; frame must be sized AFTER the overlay is visible
  // (clientHeight is 0 while display:none).
  toggleMusicPanel(false);
  requestAnimationFrame(() => { sizeStoryFrame(); });
  if (window.lucide) lucide.createIcons();
}
if (typeof window !== "undefined" && !window._nexaStoryResizeBound) {
  window._nexaStoryResizeBound = true;
  window.addEventListener("resize", () => {
    const ov = document.getElementById("statusModalOverlay");
    if (ov && ov.classList.contains("active")) sizeStoryFrame();
  });
}

function closeStatusModal() {
  document.getElementById("statusModalOverlay").classList.remove("active");
  // Silence the story preview clip (image/video stories both use #statusPreview).
  stopPreviewMedia(document.getElementById("statusPreview"));
  stopPreviewMedia(document.getElementById("storyViewerContent"));
  if (typeof stopStoryMusicPreview === "function") stopStoryMusicPreview();
  statusFile = null;
  selectedMusicData = null;
  pendingStorySticker = null;
  const lbl = document.getElementById("musicToggleLabel");
  if (lbl) lbl.textContent = "Add music";
  renderStoryStickerPreview();
  renderStickerOnImage();
  closeStickerTray();
}

function handleStatusOverlayClick(e) {
  if (e.target === document.getElementById("statusModalOverlay")) {
    closeStatusModal();
  } else if (!e.target.closest("#stickerTray") && !e.target.closest("#stickerToolBtn")) {
    closeStickerTray();
  }
}

function switchStatusTab(tab) {
  statusTab = tab;
  closeStickerTray();
  document.querySelectorAll(".status-tab").forEach(el => el.classList.remove("active"));
  const tabBtn = document.getElementById("tab" + tab.charAt(0).toUpperCase() + tab.slice(1));
  if (tabBtn) tabBtn.classList.add("active");

  const textInput = document.getElementById("statusTextInput");

  if (tab === "image") {
    textInput.style.display = "block";
    textInput.placeholder = "Add caption (optional)…";
    document.getElementById("statusImageInput").click();
  } else if (tab === "video") {
    textInput.style.display = "block";
    textInput.placeholder = "Add caption (optional)…";
    document.getElementById("statusVideoInput").click();
  } else if (tab === "text") {
    textInput.style.display = "block";
    textInput.placeholder = "Add text (required)…";
    textInput.focus();
  } else if (tab === "music") {
    textInput.style.display = "block";
    textInput.placeholder = "Add caption (optional)…";
    document.getElementById("musicSearchInput").focus();
  }
  refreshStickerToolButton();
  renderStickerOnImage();
  renderStatusCaption();
  refreshStoryBgRow();
  renderStoryTextPreview();
}

// Paint media into the editor canvas, replacing the empty state.
function stopPreviewMedia(container) {
  if (!container || !container.querySelectorAll) return;
  container.querySelectorAll("video, audio").forEach(m => {
    try { m.pause(); } catch (e) {}
    try { m.removeAttribute("src"); m.load(); } catch (e) {}
  });
}

function setStatusPreview(html) {
  const preview = document.getElementById("statusPreview");
  if (!preview) return;
  stopPreviewMedia(preview);
  preview.innerHTML = html;
  refreshStickerToolButton();
  renderStickerOnImage();
  renderStatusCaption();
}

function previewStatusImage(e) {
  const file = e.target.files[0];
  if (!file) { pendingStickerChoice = null; return; }
  statusFile = file;
  statusTab = "image";
  const reader = new FileReader();
  reader.onload = (ev) => {
    setStatusPreview(`<img src="${safeMediaUrl(ev.target.result)}" alt="preview" style="width: 100%; height: 100%; object-fit: contain;">`);
    // If the user tapped a sticker before picking a photo (WhatsApp flow),
    // now that we have media, prompt for the sticker text and attach it.
    if (pendingStickerChoice) { const c = pendingStickerChoice; pendingStickerChoice = null; attachStorySticker(c); }
  };
  reader.readAsDataURL(file);
}

function previewStatusVideo(e) {
  const file = e.target.files[0];
  if (!file) { pendingStickerChoice = null; return; }
  statusFile = file;
  statusTab = "video";
  const reader = new FileReader();
  reader.onload = (ev) => {
    setStatusPreview(`<video src="${safeMediaUrl(ev.target.result)}" style="width: 100%; height: 100%; object-fit: contain;" controls playsinline></video>`);
    if (pendingStickerChoice) { const c = pendingStickerChoice; pendingStickerChoice = null; attachStorySticker(c); }
  };
  reader.readAsDataURL(file);
}

// ── In-app Camera Video Recorder (shared by Stories & Videos) ─────────────
window.nexaOpenVideoRecorder = function (opts) {
  opts = opts || {};
  const maxSeconds = Math.max(5, Math.min(300, Number(opts.maxSeconds) || 60));
  const title = opts.title || 'Record Video';
  const onRecorded = typeof opts.onRecorded === 'function' ? opts.onRecorded : null;

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') {
    if (typeof showNotifToast === 'function') {
      showNotifToast('Camera recording is not supported on this device/browser.', 'error');
    } else {
      alert('Camera recording is not supported on this device/browser.');
    }
    return;
  }

  let overlay = document.getElementById('nexaCamRecorder');
  if (overlay) overlay.remove();

  overlay = document.createElement('div');
  overlay.id = 'nexaCamRecorder';
  overlay.className = 'ncr-overlay';
  overlay.innerHTML = `
    <div class="ncr-progress"><div class="ncr-progress-fill" id="ncrProgressFill"></div></div>
    <div class="ncr-top">
      <button type="button" class="ncr-icon-btn" id="ncrCloseBtn" aria-label="Close camera">
        <i data-lucide="x" style="width:22px;height:22px;"></i>
      </button>
      <div class="ncr-timer" id="ncrTimer">
        <span class="ncr-dot"></span>
        <span id="ncrTimerText">0:00 / ${Math.floor(maxSeconds / 60)}:${String(maxSeconds % 60).padStart(2, '0')}</span>
      </div>
      <button type="button" class="ncr-icon-btn" id="ncrFlipBtn" aria-label="Switch camera">
        <i data-lucide="refresh-cw" style="width:20px;height:20px;"></i>
      </button>
    </div>
    <div class="ncr-stage">
      <div class="ncr-title-hint" id="ncrTitleHint">${escapeHtml(title)}</div>
      <video id="ncrLiveVideo" class="ncr-video mirrored" autoplay playsinline muted></video>
      <video id="ncrPlaybackVideo" class="ncr-video" playsinline loop controls style="display:none;"></video>
      <div class="ncr-err" id="ncrErr" style="display:none;"></div>
    </div>
    <div class="ncr-bottom">
      <div class="ncr-live-controls" id="ncrLiveControls">
        <button type="button" class="ncr-shutter" id="ncrShutterBtn" aria-label="Start recording">
          <span class="ncr-shutter-inner"></span>
        </button>
      </div>
      <div class="ncr-review-controls" id="ncrReviewControls" style="display:none;">
        <button type="button" class="ncr-btn ncr-btn-ghost" id="ncrRetakeBtn">Retake</button>
        <button type="button" class="ncr-btn ncr-btn-primary" id="ncrUseBtn">Use Video</button>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);
  if (window.lucide) {
    try { lucide.createIcons({ root: overlay }); } catch (e) { lucide.createIcons(); }
  }

  const liveVideo = overlay.querySelector('#ncrLiveVideo');
  const playbackVideo = overlay.querySelector('#ncrPlaybackVideo');
  const closeBtn = overlay.querySelector('#ncrCloseBtn');
  const flipBtn = overlay.querySelector('#ncrFlipBtn');
  const shutterBtn = overlay.querySelector('#ncrShutterBtn');
  const liveControls = overlay.querySelector('#ncrLiveControls');
  const reviewControls = overlay.querySelector('#ncrReviewControls');
  const retakeBtn = overlay.querySelector('#ncrRetakeBtn');
  const useBtn = overlay.querySelector('#ncrUseBtn');
  const timerEl = overlay.querySelector('#ncrTimer');
  const timerText = overlay.querySelector('#ncrTimerText');
  const progressFill = overlay.querySelector('#ncrProgressFill');
  const errEl = overlay.querySelector('#ncrErr');

  let facingMode = 'user';
  let stream = null;
  let recorder = null;
  let chunks = [];
  let recordedBlob = null;
  let recordedMime = 'video/webm';
  let playbackUrl = null;
  let tickTimer = null;
  let startedAt = 0;
  let isRecording = false;
  let closed = false;

  const fmt = (sec) => {
    const s = Math.max(0, Math.floor(sec));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  };

  function pickMime() {
    const candidates = [
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=vp8,opus',
      'video/webm',
      'video/mp4'
    ];
    for (const m of candidates) {
      try { if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(m)) return m; } catch (e) {}
    }
    return '';
  }

  function stopStream() {
    if (stream) {
      stream.getTracks().forEach(t => { try { t.stop(); } catch (e) {} });
      stream = null;
    }
    if (liveVideo) liveVideo.srcObject = null;
  }

  function clearPlayback() {
    if (playbackVideo) {
      try { playbackVideo.pause(); } catch (e) {}
      playbackVideo.removeAttribute('src');
      playbackVideo.load();
      playbackVideo.style.display = 'none';
    }
    if (playbackUrl) {
      try { URL.revokeObjectURL(playbackUrl); } catch (e) {}
      playbackUrl = null;
    }
  }

  function cleanup() {
    closed = true;
    clearInterval(tickTimer);
    tickTimer = null;
    if (recorder && recorder.state !== 'inactive') {
      try { recorder.onstop = null; recorder.stop(); } catch (e) {}
    }
    recorder = null;
    stopStream();
    clearPlayback();
    overlay.remove();
  }

  async function startCamera() {
    stopStream();
    errEl.style.display = 'none';
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: facingMode }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: { echoCancellation: true, noiseSuppression: true }
      });
      if (closed) { stopStream(); return; }
      liveVideo.classList.toggle('mirrored', facingMode === 'user');
      liveVideo.style.display = '';
      liveVideo.srcObject = stream;
      await liveVideo.play().catch(() => {});
    } catch (e) {
      errEl.textContent = 'Camera/microphone access denied or unavailable.';
      errEl.style.display = 'block';
    }
  }

  function updateTimer() {
    const elapsed = (Date.now() - startedAt) / 1000;
    timerText.textContent = `${fmt(elapsed)} / ${fmt(maxSeconds)}`;
    progressFill.style.width = `${Math.min(100, (elapsed / maxSeconds) * 100)}%`;
    if (elapsed >= maxSeconds) stopRecording();
  }

  function startRecording() {
    if (!stream || isRecording) return;
    chunks = [];
    recordedBlob = null;
    const mime = pickMime();
    try {
      recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      recordedMime = recorder.mimeType || mime || 'video/webm';
    } catch (e) {
      recorder = new MediaRecorder(stream);
      recordedMime = recorder.mimeType || 'video/webm';
    }
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };
    recorder.onstop = () => {
      clearInterval(tickTimer);
      tickTimer = null;
      isRecording = false;
      shutterBtn.classList.remove('recording');
      timerEl.classList.remove('recording');
      flipBtn.disabled = false;
      if (closed || !chunks.length) return;
      recordedBlob = new Blob(chunks, { type: recordedMime });
      clearPlayback();
      playbackUrl = URL.createObjectURL(recordedBlob);
      stopStream();
      liveVideo.style.display = 'none';
      playbackVideo.src = playbackUrl;
      playbackVideo.style.display = '';
      playbackVideo.play().catch(() => {});
      liveControls.style.display = 'none';
      reviewControls.style.display = 'flex';
      flipBtn.style.visibility = 'hidden';
    };
    recorder.start(250);
    isRecording = true;
    startedAt = Date.now();
    shutterBtn.classList.add('recording');
    timerEl.classList.add('recording');
    flipBtn.disabled = true;
    progressFill.style.width = '0%';
    tickTimer = setInterval(updateTimer, 200);
    updateTimer();
  }

  function stopRecording() {
    if (recorder && recorder.state !== 'inactive') {
      try { recorder.stop(); } catch (e) {}
    }
  }

  closeBtn.onclick = cleanup;
  flipBtn.onclick = () => {
    if (isRecording) return;
    facingMode = facingMode === 'user' ? 'environment' : 'user';
    startCamera();
  };
  shutterBtn.onclick = () => {
    if (isRecording) stopRecording();
    else startRecording();
  };
  retakeBtn.onclick = () => {
    clearPlayback();
    recordedBlob = null;
    chunks = [];
    progressFill.style.width = '0%';
    timerText.textContent = `0:00 / ${fmt(maxSeconds)}`;
    reviewControls.style.display = 'none';
    liveControls.style.display = 'flex';
    flipBtn.style.visibility = 'visible';
    startCamera();
  };
  useBtn.onclick = () => {
    if (!recordedBlob) return;
    const ext = /mp4/i.test(recordedMime) ? 'mp4' : 'webm';
    const file = new File([recordedBlob], `nexa-video-${Date.now()}.${ext}`, { type: recordedMime || 'video/webm' });
    cleanup();
    if (onRecorded) onRecorded(file);
  };

  requestAnimationFrame(() => overlay.classList.add('active'));
  startCamera();
};

function openStoryVideoRecorder() {
  if (typeof window.nexaOpenVideoRecorder !== 'function') return;
  window.nexaOpenVideoRecorder({
    maxSeconds: 60,
    title: 'Record Story',
    onRecorded: (file) => {
      statusFile = file;
      statusTab = 'video';
      document.querySelectorAll('.status-tab').forEach(el => el.classList.remove('active'));
      const tabBtn = document.getElementById('tabRecordVideo');
      if (tabBtn) tabBtn.classList.add('active');
      const textInput = document.getElementById('statusTextInput');
      if (textInput) {
        textInput.style.display = 'block';
        textInput.placeholder = 'Add caption (optional)…';
      }
      refreshStoryBgRow();
      const url = URL.createObjectURL(file);
      setStatusPreview(`<video src="${url}" style="width: 100%; height: 100%; object-fit: contain;" controls playsinline></video>`);
      if (pendingStickerChoice) { const c = pendingStickerChoice; pendingStickerChoice = null; attachStorySticker(c); }
    }
  });
}

let _storyMusicTab = "itunes";
let _storyMusicPreviewAudio = null;

function stopStoryMusicPreview() {
  if (_storyMusicPreviewAudio) {
    try { _storyMusicPreviewAudio.pause(); } catch (e) {}
    _storyMusicPreviewAudio = null;
  }
}

function setStoryMusicTab(tab) {
  _storyMusicTab = (tab === "audius" || tab === "freesound") ? tab : "itunes";
  stopStoryMusicPreview();
  const tabs = document.getElementById("storyMusicTabs");
  if (tabs) {
    tabs.querySelectorAll(".music-src-tab").forEach(b => {
      b.classList.toggle("active", b.getAttribute("data-src") === _storyMusicTab);
    });
  }
  const inp = document.getElementById("musicSearchInput");
  if (inp) {
    inp.placeholder = _storyMusicTab === "freesound"
      ? "Search funny SFX (laugh, airhorn, boom, clap)…"
      : _storyMusicTab === "audius"
        ? "Search Audius tracks & artists…"
        : "Search songs (Rema, Asake, Wizkid, Burna Boy)…";
  }
  if (inp && inp.value.trim()) {
    searchTrendingMusic();
  } else if (_storyMusicTab === "freesound") {
    searchTrendingMusic("funny sound effect");
  }
}

function uploadStorySound() {
  const inp = document.getElementById("storySoundFileInput");
  if (inp) inp.click();
}

function onStorySoundFileChosen(e) {
  const file = e && e.target && e.target.files ? e.target.files[0] : null;
  if (e && e.target) e.target.value = "";
  if (!file) return;
  if (file.size > 15 * 1024 * 1024) {
    showNotifToast("Audio file must be under 15 MB", "error");
    return;
  }
  const resultsDiv = document.getElementById("musicResults");
  if (resultsDiv) {
    resultsDiv.style.display = "flex";
    resultsDiv.innerHTML = '<div style="text-align:center;color:var(--text-3);padding:16px;width:100%;font-size:12px;">Uploading audio…</div>';
  }
  uploadFile(file, null, { noBar: true })
    .then(url => {
      const cleanName = String(file.name || "Sound").replace(/\.[^.]+$/, "").slice(0, 36);
      selectMusic({
        title: cleanName,
        artist: "Original sound",
        albumArt: "",
        previewUrl: url,
        duration: 30
      });
      showNotifToast("✓ Sound attached!", "success");
    })
    .catch(() => {
      if (resultsDiv) resultsDiv.innerHTML = '<div style="text-align:center;color:var(--danger);padding:16px;width:100%;font-size:12px;">Audio upload failed.</div>';
      showNotifToast("Audio upload failed", "error");
    });
}

async function searchTrendingMusic(overrideQuery) {
  const inp = document.getElementById("musicSearchInput");
  const query = (typeof overrideQuery === "string" && overrideQuery.trim())
    ? overrideQuery.trim()
    : (inp ? inp.value.trim() : "");
  if (!query) return;

  const btn = document.getElementById("musicSearchBtn");
  const resultsDiv = document.getElementById("musicResults");
  if (!resultsDiv) return;

  if (btn) { btn.disabled = true; btn.textContent = "Searching..."; }
  resultsDiv.innerHTML = "";
  resultsDiv.style.display = "flex";

  try {
    let items = [];
    if (_storyMusicTab === "freesound") {
      const response = await fetch(`https://api.openverse.org/v1/audio/?q=${encodeURIComponent(query)}&source=freesound&page_size=12`);
      if (!response.ok) throw new Error("SFX HTTP " + response.status);
      const data = await response.json();
      items = (Array.isArray(data && data.results) ? data.results : []).map(t => (t && t.url ? {
        title: String(t.title || "Sound effect").slice(0, 42),
        artist: String(t.creator || "Freesound SFX").slice(0, 28),
        albumArt: "",
        previewUrl: t.url,
        duration: Math.max(5, Math.min(60, Math.round((t.duration || 15000) / 1000)))
      } : null)).filter(Boolean);
    } else if (_storyMusicTab === "audius") {
      const response = await fetch(`https://discoveryprovider.audius.co/v1/tracks/search?query=${encodeURIComponent(query)}&app_name=NexaMessenger`);
      const data = await response.json();
      items = (Array.isArray(data && data.data) ? data.data : []).slice(0, 10).map(t => ({
        title: String(t.title || "Track").slice(0, 42),
        artist: String((t.user && t.user.name) || "Artist").slice(0, 28),
        albumArt: (t.artwork && (t.artwork["150x150"] || t.artwork["480x480"])) || "",
        previewUrl: `https://discoveryprovider.audius.co/v1/tracks/${encodeURIComponent(t.id)}/stream?app_name=NexaMessenger`,
        duration: 30
      }));
    } else {
      const response = await fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(query)}&media=music&limit=10`);
      const data = await response.json();
      items = (Array.isArray(data && data.results) ? data.results : []).filter(t => t && t.previewUrl).map(track => ({
        title: (track.trackName || "Unknown").substring(0, 42),
        artist: (track.artistName || "Unknown").substring(0, 28),
        albumArt: track.artworkUrl100 || track.artworkUrl60 || "",
        previewUrl: track.previewUrl || "",
        duration: 30
      }));
    }

    if (!items.length) {
      resultsDiv.innerHTML = '<div style="text-align: center; color: var(--text-3); padding: 20px; width: 100%; font-size: 12px;">No sounds found. Try another search.</div>';
      if (btn) { btn.disabled = false; btn.textContent = "Search"; }
      return;
    }

    resultsDiv.innerHTML = "";
    items.forEach(item => {
      const el = document.createElement("div");
      el.className = "music-result";
      el.innerHTML = `
        ${item.albumArt
          ? `<img src="${safeMediaUrl(item.albumArt)}" class="music-result-img" onerror="this.src='https://i.imgur.com/HeIi0wU.png'">`
          : `<span class="music-result-ico">♪</span>`}
        <div class="music-result-info">
          <div class="music-result-title">${escapeHtml(item.title)}</div>
          <div class="music-result-artist">${escapeHtml(item.artist)}</div>
        </div>
        <div class="music-result-actions">
          <button type="button" class="music-result-prev" title="Preview">▶</button>
          <button type="button" class="music-result-use">Use</button>
        </div>
      `;
      el.querySelector(".music-result-prev").addEventListener("click", (ev) => {
        ev.stopPropagation();
        stopStoryMusicPreview();
        try {
          _storyMusicPreviewAudio = new Audio(item.previewUrl);
          _storyMusicPreviewAudio.play().catch(() => {});
        } catch (e) {}
      });
      const pick = () => {
        stopStoryMusicPreview();
        selectMusic(item);
      };
      el.querySelector(".music-result-use").addEventListener("click", (ev) => {
        ev.stopPropagation();
        pick();
      });
      el.addEventListener("click", pick);
      resultsDiv.appendChild(el);
    });

  } catch (err) {
    resultsDiv.innerHTML = '<div style="text-align: center; color: var(--danger); padding: 20px; width: 100%; font-size: 12px;">Search failed. Try again.</div>';
  }

  if (btn) { btn.disabled = false; btn.textContent = "Search"; }
}

function selectMusic(musicData) {
  stopStoryMusicPreview();
  selectedMusicData = musicData;
  musicDuration = musicData.duration || 30;
  const lbl = document.getElementById("musicToggleLabel");
  if (lbl) lbl.textContent = musicData.title ? `♪ ${musicData.title}` : "Add music";

  const resultsDiv = document.getElementById("musicResults");
  resultsDiv.innerHTML = "";
  resultsDiv.style.display = "none";

  const selectedBox = document.getElementById("musicSelectedBox");
  selectedBox.innerHTML = `
    <div class="music-selected">
      <div class="music-selected-info">
        ${musicData.albumArt
          ? `<img src="${safeMediaUrl(musicData.albumArt)}" class="music-selected-img" onerror="this.src='https://i.imgur.com/HeIi0wU.png'">`
          : `<span class="music-result-ico">♪</span>`}
        <div class="music-selected-meta">
          <div class="music-selected-title">${escapeHtml(musicData.title)}</div>
          <div class="music-selected-artist">${escapeHtml(musicData.artist)}</div>
        </div>
      </div>
      <div class="music-duration-slider">
        <div class="duration-label">Duration: <strong id="musicDurationLabel">${musicDuration}s</strong></div>
        <div class="slider-control">
          <input type="range" min="5" max="60" value="${musicDuration}" oninput="updateMusicDuration(this.value)">
          <div class="duration-display">${musicDuration}s</div>
        </div>
        <div class="duration-hint">🎵 Music will play in background</div>
      </div>
      <button class="music-remove-btn" onclick="removeMusicSelection()" title="Remove music"><i data-lucide="x" style="width: 14px; height: 14px;"></i></button>
    </div>
  `;
  selectedBox.style.display = "block";
}

function updateMusicDuration(value) {
  musicDuration = parseInt(value);
  document.getElementById("musicDurationLabel").textContent = musicDuration + "s";
  document.querySelector(".duration-display").textContent = musicDuration + "s";
  if (selectedMusicData) {
    selectedMusicData.duration = musicDuration;
  }
}

function removeMusicSelection() {
  stopStoryMusicPreview();
  selectedMusicData = null;
  musicDuration = 30;
  const lbl = document.getElementById("musicToggleLabel");
  if (lbl) lbl.textContent = "Add music";
  document.getElementById("musicSelectedBox").innerHTML = "";
  document.getElementById("musicSelectedBox").style.display = "none";
  document.getElementById("musicSearchInput").value = "";
  document.getElementById("musicResults").innerHTML = "";
  document.getElementById("musicResults").style.display = "none";
  document.getElementById("musicSearchInput").focus();
}

// Posting-progress UI. The ring's circumference is 2πr (r=52 in the SVG), so
// the fill is drawn by shrinking stroke-dashoffset as the percentage rises.
const STORY_RING_CIRC = 2 * Math.PI * 52;
function setStoryUploadUI(active, pct, stage) {
  const ov = document.getElementById("storyUploadOverlay");
  if (!ov) return;
  if (!active) {
    ov.classList.remove("active");
    const ring = document.getElementById("storyUploadRingFill");
    if (ring) ring.style.strokeDashoffset = String(STORY_RING_CIRC);
    const pctEl = document.getElementById("storyUploadPct");
    if (pctEl) pctEl.textContent = "0%";
    return;
  }
  ov.classList.add("active");
  const p = Math.max(0, Math.min(100, Math.round(pct || 0)));
  const ring = document.getElementById("storyUploadRingFill");
  if (ring) ring.style.strokeDashoffset = String(STORY_RING_CIRC * (1 - p / 100));
  const pctEl = document.getElementById("storyUploadPct");
  if (pctEl) pctEl.textContent = p + "%";
  const stageEl = document.getElementById("storyUploadStage");
  if (stageEl && stage) stageEl.textContent = stage;
}

async function shareStatus() {
  if (!currentUser) {
    showNotifToast("Please login first", "error");
    return;
  }

  const shareBtn = document.getElementById("shareStoryBtn");
  shareBtn.disabled = true;
  shareBtn.textContent = "Sharing...";

  // Show the 0→100% ring immediately so the user has live feedback while the
  // media uploads and the story is written.
  setStoryUploadUI(true, 0, statusFile ? "Uploading…" : "Posting…");

  // Close the composer right away so it feels instant — the story posts in the
  // background. (Uploading media still takes a moment on slow networks, but the
  // user isn't stuck watching the button.)
  const fileToUpload = statusFile;
  const textVal = document.getElementById("statusTextInput").value.trim();

  try {
    let statusData = {
      uid: currentUser.uid,
      type: statusTab,
      createdAt: Date.now(),
      expireAt: firebase.firestore.Timestamp.fromMillis(Date.now() + 24 * 60 * 60 * 1000),
      views: [],
      likes: [],
      reshares: [],
      // Audience SNAPSHOT of the persistent exclusion list. Stored on the story
      // so firestore.rules can enforce it directly (no cross-doc get() in the
      // rule). Changing the list later affects FUTURE stories only, which is
      // exactly the "stays excluded until changed" behaviour.
      hiddenFrom: storyExclusions.slice()
    };

    if (statusTab === "image" && statusFile) {
      showNotifToast("📤 Uploading photo...", "info");
      const url = await uploadFile(fileToUpload, (p) => setStoryUploadUI(true, p, "Uploading photo…"));
      setStoryUploadUI(true, 92, "Posting…");
      statusData.url = url;
      if (textVal) statusData.text = textVal;
      if (selectedMusicData) {
        statusData.musicData = {
          title: selectedMusicData.title,
          artist: selectedMusicData.artist,
          albumArt: selectedMusicData.albumArt,
          previewUrl: selectedMusicData.previewUrl,
          duration: selectedMusicData.duration || 30
        };
      }
    } else if (statusTab === "video" && statusFile) {
      showNotifToast("📤 Uploading video...", "info");
      const url = await uploadFile(fileToUpload, (p) => setStoryUploadUI(true, p, "Uploading video…"));
      setStoryUploadUI(true, 92, "Posting…");
      statusData.url = url;
      if (textVal) statusData.text = textVal;
      if (selectedMusicData) {
        statusData.musicData = {
          title: selectedMusicData.title,
          artist: selectedMusicData.artist,
          albumArt: selectedMusicData.albumArt,
          previewUrl: selectedMusicData.previewUrl,
          duration: selectedMusicData.duration || 30
        };
      }
    } else if (statusTab === "text") {
      if (!textVal) {
        showNotifToast("Please enter some text", "error");
        setStoryUploadUI(false);
        shareBtn.disabled = false;
        shareBtn.textContent = "Share";
        return;
      }
      statusData.text = textVal;
      // Text-only story: remember the canvas colour (a key, not raw CSS).
      statusData.bg = storyBgPreset(statusBgId).id;
      if (selectedMusicData) {
        statusData.musicData = {
          title: selectedMusicData.title,
          artist: selectedMusicData.artist,
          albumArt: selectedMusicData.albumArt,
          previewUrl: selectedMusicData.previewUrl,
          duration: selectedMusicData.duration || 30
        };
      }
    } else if (statusTab === "music") {
      if (!selectedMusicData) {
        showNotifToast("Please select a song", "error");
        setStoryUploadUI(false);
        shareBtn.disabled = false;
        shareBtn.textContent = "Share";
        return;
      }
      statusData.type = "music";
      statusData.musicData = {
        title: selectedMusicData.title,
        artist: selectedMusicData.artist,
        albumArt: selectedMusicData.albumArt,
        previewUrl: selectedMusicData.previewUrl,
        duration: selectedMusicData.duration || 30
      };
      if (textVal) statusData.text = textVal;
    }

    // Attach an interactive sticker (WhatsApp-style) onto the photo/video/text
    // story. The sticker rides on the image; viewers who tap it get the same
    // prompt. addYours sticker doubles as a promptId so response chains work.
    // Persist where the author placed the caption + sticker (normalized 0..1)
    // so the viewer reproduces the exact layout. Only for media/text stories.
    if (statusData.type !== "text") {
      statusData.captionPos = { x: statusCaptionPos.x, y: statusCaptionPos.y };
    }

    if (pendingStorySticker && pendingStorySticker.text) {
      const s = pendingStorySticker;
      statusData.sticker = { type: s.type, text: s.text, id: s.id, pos: { x: statusStickerPos.x, y: statusStickerPos.y } };
      if (s.type === "addYours") {
        statusData.promptId = s.id;
        statusData.promptText = s.text;
      } else if (s.type === "question") {
        statusData.questionId = s.id;
        statusData.questionText = s.text;
      }
    }

    setStoryUploadUI(true, 96, "Posting…");
    await db.collection("status").add(statusData);
    // Only accepted connections can see stories, so notify exactly those -
    // minus anyone the user has persistently excluded from their Story.
    const storyViewers = Object.values(myConnections || {})
      .filter(c => c && c.status === 'accepted' && c.otherUid)
      .map(c => c.otherUid)
      .filter(uid => storyExclusions.indexOf(uid) === -1);
    if (storyViewers.length) {
      const storyAuthor = (document.getElementById('myName')?.textContent || currentUser.displayName || 'Someone').trim();
      sendPushNotification(storyAuthor, 'posted a new story', null, {
        isStory: true, recipientUids: storyViewers, chatUid: currentUser.uid
      });
    }
    setStoryUploadUI(true, 100, "Posted!");
    // Let the ring visibly land on 100% before the composer closes.
    await new Promise(r => setTimeout(r, 350));
    closeStatusModal();
    showNotifToast("✓ Story shared!", "success");

  } catch (err) {
    showNotifToast("Failed to share: " + err.message, "error");
  } finally {
    setStoryUploadUI(false);
  }

  shareBtn.disabled = false;
  shareBtn.textContent = "Share";
}

function openAI() {
  openAskifyComingSoon();
}

function closeAI() {
  const panel = document.getElementById("aiPanel");
  if (panel) {
    panel.classList.remove("active");
  }
}

function openCommunityComingSoon() {
  const modal = document.getElementById("communityComingModal");
  if (modal) {
    modal.classList.add("active");
    return;
  }
  showNotifToast("Community is coming soon!", "info");
}

function closeCommunityComing() {
  const modal = document.getElementById("communityComingModal");
  if (modal) {
    modal.classList.remove("active");
  }
}

function handleCommunityComingClick(e) {
  if (e.target === document.getElementById("communityComingModal")) {
    closeCommunityComing();
  }
}

function openAskifyComingSoon() {
  const modal = document.getElementById("askifyComingModal");
  if (modal) {
    modal.classList.add("active");
    return;
  }
  showNotifToast("Askify AI is coming soon!", "info");
}

function closeAskifyComing() {
  const modal = document.getElementById("askifyComingModal");
  if (modal) {
    modal.classList.remove("active");
  }
}

/* ── REPORT A PROBLEM ────────────────────────────────────────────────────
   Settings → Support. A real composer that writes to the `reports`
   collection (rule: create-own-only, and NOBODY can read it from the
   browser). The admin dashboard reads reports through the backend Admin SDK
   (GET /api/admin/reports), so reports stay private end-to-end. */
let reportCategory = "bug";
let reportShotUrl = "";      // Cloudinary URL of an attached screenshot
let reportShotObjectUrl = ""; // local blob preview

function openReportModal() {
  const modal = document.getElementById("reportModal");
  if (!modal) return;
  reportCategory = "bug";
  reportShotUrl = "";
  reportShotObjectUrl = "";
  document.querySelectorAll("#reportCats .report-cat").forEach(b => {
    b.classList.toggle("active", b.getAttribute("data-cat") === "bug");
  });
  const ta = document.getElementById("reportText");
  if (ta) ta.value = "";
  const prev = document.getElementById("reportShotPreview");
  if (prev) prev.style.display = "none";
  const lbl = document.getElementById("reportAttachLabel");
  if (lbl) lbl.textContent = "Add screenshot";
  const file = document.getElementById("reportFile");
  if (file) file.value = "";
  updateReportCounter();
  modal.classList.add("active");
  if (typeof lucide !== "undefined" && lucide.createIcons) lucide.createIcons();
}

function closeReportModal() {
  const modal = document.getElementById("reportModal");
  if (modal) modal.classList.remove("active");
  if (reportShotObjectUrl) { try { URL.revokeObjectURL(reportShotObjectUrl); } catch (e) {} reportShotObjectUrl = ""; }
}

function handleReportModalClick(e) {
  if (e.target === document.getElementById("reportModal")) closeReportModal();
}

function selectReportCat(cat) {
  reportCategory = cat || "other";
  document.querySelectorAll("#reportCats .report-cat").forEach(b => {
    b.classList.toggle("active", b.getAttribute("data-cat") === reportCategory);
  });
}

function updateReportCounter() {
  const ta = document.getElementById("reportText");
  const c = document.getElementById("reportCounter");
  if (ta && c) c.textContent = ta.value.length + "/2000";
}

function previewReportShot(ev) {
  const file = ev && ev.target && ev.target.files && ev.target.files[0];
  if (!file) return;
  if (reportShotObjectUrl) { try { URL.revokeObjectURL(reportShotObjectUrl); } catch (e) {} }
  reportShotObjectUrl = URL.createObjectURL(file);
  const img = document.getElementById("reportShotImg");
  if (img) img.src = reportShotObjectUrl;
  const prev = document.getElementById("reportShotPreview");
  if (prev) prev.style.display = "";
  const lbl = document.getElementById("reportAttachLabel");
  if (lbl) lbl.textContent = "Change screenshot";
}

function clearReportShot() {
  if (reportShotObjectUrl) { try { URL.revokeObjectURL(reportShotObjectUrl); } catch (e) {} reportShotObjectUrl = ""; }
  reportShotUrl = "";
  const file = document.getElementById("reportFile");
  if (file) file.value = "";
  const prev = document.getElementById("reportShotPreview");
  if (prev) prev.style.display = "none";
  const lbl = document.getElementById("reportAttachLabel");
  if (lbl) lbl.textContent = "Add screenshot";
}

// Light, non-identifying context so the team can actually reproduce a bug.
function reportContext() {
  let tab = "chats";
  try {
    const active = document.querySelector(".tab-pane.active");
    if (active && active.id) tab = active.id.replace("tabPane", "").toLowerCase();
  } catch (e) {}
  let ua = "";
  try { ua = navigator.userAgent || ""; } catch (e) {}
  return {
    app: (typeof NEXA_APP_VERSION !== "undefined" ? NEXA_APP_VERSION : ""),
    platform: (typeof isNexaNativeApp === "function" && isNexaNativeApp()) ? "android-app" : "web",
    tab: tab,
    ua: String(ua).slice(0, 200)
  };
}

function submitReport() {
  const ta = document.getElementById("reportText");
  const btn = document.getElementById("reportSubmitBtn");
  if (!ta || !currentUser) return;
  const text = (ta.value || "").trim();
  if (!text) { if (typeof showNotifToast === "function") showNotifToast("Please describe the problem", "error"); return; }
  if (text.length > 2000) { if (typeof showNotifToast === "function") showNotifToast("Report is too long (2000 max)", "error"); return; }

  const finish = (mediaUrl) => {
    const doc = {
      uid: currentUser.uid,
      name: (typeof myName === "function" ? myName() : (currentUser.displayName || "")) || "",
      category: reportCategory,
      text: text,
      mediaUrl: mediaUrl || "",
      context: reportContext(),
      createdAt: Date.now(),
      status: "open"
    };
    // The Firestore write is a BACKUP LOG only — nothing reads this collection.
    // The report actually reaches the team by email, below. We keep the doc so
    // a mail outage doesn't lose the report entirely.
    db.collection("reports").add(doc).catch(err => {
      console.warn("report backup log failed", err);
      if (window.nexaNoteQuotaError) window.nexaNoteQuotaError(err);
    });

    // Email it. This is the path that actually notifies a human.
    const done = (ok) => {
      if (typeof showNotifToast === "function") {
        if (ok) showNotifToast("Thanks! Your report was sent 🙏", "success");
        else showNotifToast("Report saved, but the email didn't send — we'll still see it", "info");
      }
      closeReportModal();
    };
    if (typeof nexaAuthHeader !== "function") { done(false); return; }
    nexaAuthHeader().then(headers => {
      if (!headers || !headers.Authorization) { done(false); return; }
      return fetch(BACKEND_URL + "/api/send-report", {
        method: "POST",
        headers: Object.assign({ "Content-Type": "application/json" }, headers),
        body: JSON.stringify(doc)
      }).then(res => {
        if (!res.ok) {
          console.warn("report email failed: HTTP " + res.status);
          return done(false);
        }
        done(true);
      });
    }).catch(err => {
      console.warn("report email failed", err);
      done(false);
    });
  };

  // Upload the optional screenshot first (progress-aware uploadFile).
  const file = document.getElementById("reportFile");
  const hasShot = file && file.files && file.files[0];
  if (hasShot) {
    if (btn) { btn.disabled = true; btn.textContent = "Sending…"; }
    uploadFile(file.files[0]).then(url => {
      reportShotUrl = url || "";
      finish(reportShotUrl);
    }).catch(() => {
      if (typeof showNotifToast === "function") showNotifToast("Screenshot upload failed — sending report without it", "error");
      finish("");
    }).then(() => {
      if (btn) { btn.disabled = false; btn.textContent = "Send report"; }
    });
  } else {
    finish("");
  }
}

function handleAskifyComingClick(e) {
  if (e.target === document.getElementById("askifyComingModal")) {
    closeAskifyComing();
  }
}


/* =========================================================================
   FORMATTING HELPERS
   ========================================================================= */
function fmtDateSep(ts) {
  const d = new Date(ts);
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);

  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";

  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${months[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}

/* Clock-only time for message captions.

   formatTime() is right for chat-list previews and story headers, where a
   date is the useful signal. Under a message bubble it is wrong: the day
   chip above already states the date, so an older conversation rendered
   "Jan 1" under every single bubble. Telegram and WhatsApp both show the
   wall-clock time there regardless of age. */
function formatClock(ts) {
  const d = new Date(ts);
  if (isNaN(d.getTime())) return "";
  return d.getHours().toString().padStart(2, "0") + ":" +
    d.getMinutes().toString().padStart(2, "0");
}

function formatTime(ts) {
  const d = new Date(ts);
  const now = new Date();
  const today = d.toDateString() === now.toDateString();

  const h = d.getHours().toString().padStart(2, "0");
  const m = d.getMinutes().toString().padStart(2, "0");

  if (today) return `${h}:${m}`;

  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";

  const days = Math.floor((now - d) / (24 * 60 * 60 * 1000));

  if (days < 7) return `${days}d ago`;

  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${months[d.getMonth()]} ${d.getDate()}`;
}

function savePrefs() {
  const prefs = {
    theme: currentTheme,
    muted: mutedChats,
    favorited: favoritedChats,
    blocked: blockedUsers,
    archived: archivedChats,
    locked: lockedChats,
    enterToSend: enterToSendPref,
    globalWallpaper: globalWallpaper,
    perChatWallpapers: perChatWallpapers
  };
  localStorage.setItem("nexaPrefs", JSON.stringify(prefs));
}

function loadPrefs() {
  try {
    const prefs = JSON.parse(localStorage.getItem("nexaPrefs") || "{}");
    currentTheme = prefs.theme || 'light';
    // Fallback: if a saved theme was removed from the picker, reset to the
    // default so the user isn't left with no theme applied.
    if (!THEMES[currentTheme]) currentTheme = 'light';
    mutedChats = prefs.muted || {};
    favoritedChats = prefs.favorited || {};
    blockedUsers = prefs.blocked || {};
    archivedChats = prefs.archived || {};
    lockedChats = prefs.locked || {};
    enterToSendPref = typeof prefs.enterToSend === 'boolean' ? prefs.enterToSend : true;
    globalWallpaper = prefs.globalWallpaper || null;
    perChatWallpapers = prefs.perChatWallpapers || {};
    setTheme(currentTheme);
    applyCurrentWallpaper();
  } catch (e) {}
}

document.addEventListener("DOMContentLoaded", () => {
  if (window.lucide) lucide.createIcons();
});

/* =========================================================================
   INSTANT OPEN (WhatsApp-style): restore the last-known UI from localStorage
   BEFORE Firebase auth resolves, so a returning user sees their chat list,
   last-message previews, unread badges and stories instantly — exactly as
   they left them. This runs on DOMContentLoaded (after every function above
   is defined, but still before the async onAuthStateChanged callback fires),
   so the users list paints immediately instead of showing "Loading users…".
   Live Firestore listeners then blend in any updates a moment later. It is a
   pure cache rehydrate — every piece is re-validated and overwritten by the
   live listeners once they connect.
   ========================================================================= */
function restoreInstantState() {
  try {
    // Only paint the cached UI for a device that still believes it's signed in.
    // If the user signed out, the flag is cleared and we skip the restore so no
    // stale chats flash before the auth-gate bounces to login.html.
    if (localStorage.getItem("nexa_signed_in") !== "1") return;
    const uid = localStorage.getItem("nexa_last_uid");
    if (!uid) return; // never signed in here — nothing cached to restore

    // Own profile header (avatar + name) so the shell looks complete.
    try {
      const prof = JSON.parse(localStorage.getItem("nexa_my_profile_" + uid) || "null");
      if (prof) {
        if (prof.name) { const n = document.getElementById("myName"); if (n) n.textContent = prof.name; }
        const pic = safeMediaUrl(prof.photo) || "";
        if (pic) {
          const mp = document.getElementById("myPic"); if (mp) mp.src = pic;
          const st = document.getElementById("storyTabMyPic"); if (st) st.src = pic;
        }
      }
    } catch (e) {}

    // Chat ordering + last-message previews (drives list sort + subtitles).
    loadLatestMsgState();

    // Muted / favorited / blocked maps + theme (pure localStorage read).
    loadPrefs();

    // Locally-deleted (cleared) chats so the list matches what they left.
    try {
      const dc = localStorage.getItem("nexa_deleted_chats_" + uid);
      if (dc) deletedChats = JSON.parse(dc);
    } catch (e) {}

    // Accepted connections MUST be restored BEFORE renderUsers() — otherwise
    // isConnectedTo() returns false and wipes the instant-painted chat list!
    try {
      const connRaw = localStorage.getItem("nexa_connections_" + uid);
      if (connRaw) myConnections = JSON.parse(connRaw) || {};
    } catch (e) {}

    // The user list itself (names, avatars) — renders instantly.
    try {
      const saved = localStorage.getItem("nexa_cached_users_" + uid);
      if (saved) {
        allUsersData = JSON.parse(saved);
        allUsersData.forEach(u => {
          u.photo = safeMediaUrl(u.photo) || "https://i.imgur.com/HeIi0wU.png";
        });
        window.allUsersData = allUsersData;
        _refreshMyProfile();
      }
    } catch (e) {}

    // Unread badges from the last session.
    try {
      const un = JSON.parse(localStorage.getItem("nexa_unread_" + uid) || "null");
      if (un && typeof un === "object") unreadMessages = un;
    } catch (e) {}

    // Stories bar from the last session (dropped if aged past 24h).
    loadCachedStories();

    // Paint the whole thing now — no waiting for the network.
    renderUsers();
    renderStoriesBar();
    updateTotalUnreadBadge();
    console.log("⚡ Instant state restored from cache");
  } catch (e) {
    console.warn("Instant restore failed (non-fatal):", e);
  }
}
document.addEventListener("DOMContentLoaded", restoreInstantState);

console.log("✨ All initialization complete! Nexa Messenger is ready.");
function openProfilePic(src, returnTo) {
  const modal = document.getElementById('profilePicModal');
  const img = document.getElementById('modalProfileImg');
  if (!modal || !img) return;
  // Same pinch / double-tap zoom as the chat media viewer.
  const host = modal.querySelector('.profile-pic-viewer');
  if (host) { mediaZoom = { scale: 1, x: 0, y: 0, el: img, host }; attachMediaZoom(img, host); }
  img.src = src || "https://i.imgur.com/HeIi0wU.png";
  // Track where to return to ('profile' = the contact profile modal).
  modal.dataset.returnTo = returnTo || "";
  modal.classList.add('active');
}

function closeProfilePicModal(event) {
  // Close via backdrop click OR explicit call (event may be undefined).
  if (event && event.target && event.target.id !== 'profilePicModal') return;
  const modal = document.getElementById('profilePicModal');
  if (modal) modal.classList.remove('active');
}

// Back button on the full-profile-pic viewer: returns to the contact profile
// modal (or the Chat Info panel) when opened from there, otherwise just closes.
function profilePicGoBack() {
  const modal = document.getElementById('profilePicModal');
  if (!modal) return;
  const returnTo = modal.dataset.returnTo || "";
  modal.classList.remove('active');
  if (returnTo === 'nxprofile') {
    const pp = document.getElementById('nxProfilePage');
    if (pp) pp.classList.add('active');
  } else if (returnTo === 'profile') {
    const profileModal = document.getElementById('userProfileModal');
    if (profileModal) profileModal.classList.add('active');
  } else if (returnTo === 'chatinfo') {
    const infoPanel = document.getElementById('infoPanel');
    if (infoPanel) infoPanel.classList.add('active');
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// NEXA COMMUNITY MODULE: GROUPS & CHANNELS
// ═══════════════════════════════════════════════════════════════════════════

let currentChatMode = 'direct'; // 'direct' | 'group' | 'channel'
let nexaChannelReopenChecked = false; // auto-reopen runs once per app open
let selectedGroup = null;
let selectedChannel = null;
let myGroups = [];
let currentGroupMessages = [];
let myChannels = [];
let discoverChannels = [];
let unsubMyGroups = null;
let unsubGroupMessages = null;
let unsubGroupDoc = null;
let unsubChannelPosts = null;
let unsubChannelComments = null;
let unsubChannelDoc = null;
let activeCommunitySubTab = 'groups';
let activeChannelSubPill = 'following';
let pendingGroupAvatar = null;
let pendingChannelAvatar = null;
let selectedGroupMemberUids = new Set();
let activeCommentPostId = null;
let currentDiscoverCategory = 'All';

function formatMessageText(text) {
  return linkify(text);
}

// ── Community tab activity glow ──────────────────────────────────────────────
// Shows a green pulsing dot on the Community tab (desktop + mobile) when any
// group/channel the user follows has unseen activity (new message/post. The dot
// clears when the user opens the Community tab or opens the group/channel itself).
function communitySeenKey() {
  return `nexa_comm_last_viewed_${currentUser?.uid || 'anon'}`;
}

function getCommunitySeen() {
  try { return JSON.parse(localStorage.getItem(communitySeenKey()) || '{}'); } catch (e) { return {}; }
}

function markCommunitySeen(id) {
  const seen = getCommunitySeen();
  seen[id] = Date.now();
  try { localStorage.setItem(communitySeenKey(), JSON.stringify(seen)); } catch (e) {}
  updateCommunityTabDot();
}

function getCommunityUnreadCount() {
  if (!currentUser) return 0;
  const seenMap = getCommunitySeen();
  const now = Date.now();
  const recentCutoff = now - 10 * 24 * 3600 * 1000;
  let count = 0;

  for (const g of myGroups) {
    const last = g.lastMessageTime || 0;
    if (last && last > (seenMap['g_' + g.id] || 0) && last > recentCutoff) count++;
  }
  for (const c of myChannels) {
    const last = c.lastPostTime || 0;
    if (last && last > (seenMap['c_' + c.id] || 0) && last > recentCutoff) count++;
  }
  return count;
}

function hasCommunityActivity() {
  return getCommunityUnreadCount() > 0;
}

function updateCommunityTabDot() {
  const count = getCommunityUnreadCount();
  const show = count > 0;
  const label = count > 99 ? '99+' : String(count);

  // Hide legacy plain dots when we render numbered badges (matches Chats tab).
  ['commTabDotDesktop', 'commTabDotMobile'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = 'none';
  });

  const paint = (btn, cls) => {
    if (!btn) return;
    let badge = btn.querySelector('.' + cls);
    if (show) {
      if (!badge) {
        badge = document.createElement('span');
        badge.className = cls;
        btn.appendChild(badge);
      }
      badge.textContent = label;
    } else if (badge) {
      badge.remove();
    }
  };
  paint(document.getElementById('navBtnCommunity'), 'nav-unread-badge');
  paint(document.getElementById('sTabCommunity'), 's-tab-unread-badge');
}

function clearCommunitySeen() {
  const now = Date.now();
  for (const g of myGroups) markCommunitySeen('g_' + g.id);
  for (const c of myChannels) markCommunitySeen('c_' + c.id);
  updateCommunityTabDot();
}

// ── Entry point when Community tab is clicked ──────────────────────────────
function renderCommunityTab() {
  if (!currentUser) return;
  // Do NOT clear unread on tab click: each group/channel stays unread until
  // the user actually opens it (exact same behavior as 1:1 chats).
  updateCommunityTabDot();
  listenMyGroups();
  listenMyChannels();
  loadDiscoverChannels();
  if (window.lucide) lucide.createIcons();
}

// ── Sub-tab switcher: Groups vs Channels ───────────────────────────────────
function switchCommunitySubTab(tab) {
  activeCommunitySubTab = tab;
  const btnGroups = document.getElementById('commSubTabGroups');
  const btnChannels = document.getElementById('commSubTabChannels');
  const paneGroups = document.getElementById('commGroupsContainer');
  const paneChannels = document.getElementById('commChannelsContainer');

  if (btnGroups) btnGroups.classList.toggle('active', tab === 'groups');
  if (btnChannels) btnChannels.classList.toggle('active', tab === 'channels');

  if (paneGroups) paneGroups.style.display = tab === 'groups' ? 'flex' : 'none';
  if (paneChannels) paneChannels.style.display = tab === 'channels' ? 'flex' : 'none';

  if (tab === 'groups') {
    renderMyGroups();
  } else {
    renderChannelsFollowing();
    renderChannelsDiscover();
  }
  if (window.lucide) lucide.createIcons();
}

// ── Channels sub-pill: Following vs Discover ───────────────────────────────
function switchChannelSubPill(pill) {
  activeChannelSubPill = pill;
  const pillFollowing = document.getElementById('commPillFollowing');
  const pillDiscover = document.getElementById('commPillDiscover');
  const viewFollowing = document.getElementById('commChannelsFollowingList');
  const viewDiscover = document.getElementById('commChannelsDiscoverView');

  if (pillFollowing) pillFollowing.classList.toggle('active', pill === 'following');
  if (pillDiscover) pillDiscover.classList.toggle('active', pill === 'discover');

  if (viewFollowing) viewFollowing.style.display = pill === 'following' ? 'flex' : 'none';
  if (viewDiscover) viewDiscover.style.display = pill === 'discover' ? 'flex' : 'none';

  if (pill === 'discover') {
    renderChannelsDiscover();
  }
  if (window.lucide) lucide.createIcons();
}

// ── Community Create Menu Dropdown ─────────────────────────────────────────
function toggleCommunityCreateMenu(e) {
  if (e) e.stopPropagation();
  const menu = document.getElementById('commCreateMenu');
  if (!menu) return;
  const isOpen = menu.style.display === 'flex';
  menu.style.display = isOpen ? 'none' : 'flex';
  if (!isOpen) {
    setTimeout(() => document.addEventListener('click', closeCommunityCreateMenu, { once: true }), 50);
  }
}

function closeCommunityCreateMenu() {
  const menu = document.getElementById('commCreateMenu');
  if (menu) menu.style.display = 'none';
}

function handleCommModalOverlayClick(event, modalId) {
  if (event.target === document.getElementById(modalId)) {
    document.getElementById(modalId).classList.remove('active');
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// GROUPS IMPLEMENTATION (WHATSAPP + TELEGRAM STYLE)
// ═══════════════════════════════════════════════════════════════════════════

function openCreateGroupModal() {
  closeCommunityCreateMenu();
  const modal = document.getElementById('createGroupModal');
  if (!modal) return;
  document.getElementById('groupSubjectInput').value = '';
  document.getElementById('groupDescInput').value = '';
  document.getElementById('groupOnlyAdminsCanPost').checked = false;
  document.getElementById('groupAvatarPreview').innerHTML = '<i data-lucide="camera" style="width:24px;height:24px;"></i>';
  pendingGroupAvatar = null;
  selectedGroupMemberUids = new Set();
  updateSelectedGroupCount();

  // Reset and populate contacts picker
  const searchInput = document.getElementById('createGroupMemberSearch');
  if (searchInput) searchInput.value = '';
  renderCreateGroupContacts('');

  modal.classList.add('active');
  if (window.lucide) lucide.createIcons();
}

function renderCreateGroupContacts(filterText = '') {
  const picker = document.getElementById('groupContactsPicker');
  if (!picker) return;
  const q = (filterText || '').toLowerCase().trim();
  // Only ACCEPTED connections can be added to a group you create.
  let contacts = (allUsersData || []).filter(u => u.uid !== currentUser?.uid && isConnectedTo(u.uid));
  if (q) {
    contacts = contacts.filter(u => (u.displayName || u.name || '').toLowerCase().includes(q));
  }
  if (!contacts.length) {
    picker.innerHTML = `<div style="padding:16px;text-align:center;color:var(--text-3);font-size:12px;">${q ? `No connections match "${escapeHtml(q)}"` : 'Connect with people first — only your connections can join a group.'}</div>`;
    return;
  }
  picker.innerHTML = contacts.map(u => {
    const photo = u.photo || 'https://i.imgur.com/HeIi0wU.png';
    const name = escapeHtml(u.displayName || u.name || 'Nexa User');
    const checked = selectedGroupMemberUids.has(u.uid);
    return `
      <div class="comm-contact-row" onclick="toggleGroupContactSelect('${u.uid}', this)">
        <input type="checkbox" id="chk_grp_${u.uid}" ${checked ? 'checked' : ''} style="pointer-events:none;">
        <img src="${escapeHtml(photo)}" class="comm-contact-av" onerror="this.src='https://i.imgur.com/HeIi0wU.png'">
        <span class="comm-contact-name">${name}</span>
      </div>
    `;
  }).join('');
}

function filterCreateGroupContacts(query) {
  renderCreateGroupContacts(query);
}

function closeCreateGroupModal() {
  const modal = document.getElementById('createGroupModal');
  if (modal) modal.classList.remove('active');
}

function handleGroupAvatarSelected(input) {
  const file = input.files[0];
  if (!file) return;
  if (!file.type.startsWith('image/')) {
    showNotifToast('Please choose an image file', 'error');
    return;
  }
  pendingGroupAvatar = file;
  const preview = document.getElementById('groupAvatarPreview');
  const reader = new FileReader();
  reader.onload = e => {
    preview.innerHTML = `<img src="${e.target.result}" style="width:100%;height:100%;object-fit:cover;border-radius:50%;">`;
  };
  reader.readAsDataURL(file);
}

function toggleGroupContactSelect(uid, rowEl) {
  const chk = rowEl.querySelector('input[type="checkbox"]');
  if (selectedGroupMemberUids.has(uid)) {
    selectedGroupMemberUids.delete(uid);
    if (chk) chk.checked = false;
  } else {
    selectedGroupMemberUids.add(uid);
    if (chk) chk.checked = true;
  }
  updateSelectedGroupCount();
}

function updateSelectedGroupCount() {
  const cnt = document.getElementById('selectedGroupMembersCount');
  if (cnt) cnt.textContent = selectedGroupMemberUids.size;
}

async function submitCreateGroup() {
  const name = document.getElementById('groupSubjectInput').value.trim();
  if (!name) {
    showNotifToast('Please enter a group subject', 'error');
    return;
  }
  const desc = document.getElementById('groupDescInput').value.trim();
  const onlyAdminsCanPost = document.getElementById('groupOnlyAdminsCanPost').checked;
  const btn = document.getElementById('btnSubmitCreateGroup');
  btn.disabled = true;
  btn.innerHTML = '<span>Creating…</span>';

  try {
    let avatarUrl = '';
    if (pendingGroupAvatar) {
      showNotifToast('Uploading group icon…', 'info');
      avatarUrl = await uploadFile(pendingGroupAvatar);
    }

    const memberUids = [currentUser.uid, ...Array.from(selectedGroupMemberUids)];
    const groupDoc = {
      name,
      description: desc,
      avatarUrl: avatarUrl || 'https://i.imgur.com/HeIi0wU.png',
      createdBy: currentUser.uid,
      ownerUid: currentUser.uid,
      admins: [currentUser.uid],
      memberUids,
      membersCount: memberUids.length,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      lastMessage: 'Group created',
      lastMessageTime: Date.now(),
      lastSenderName: document.getElementById('myName').textContent || currentUser.displayName || 'Creator',
      settings: {
        onlyAdminsCanPost,
        onlyAdminsCanEditInfo: true
      }
    };

    const docRef = await db.collection('groups').add(groupDoc);

    // Write initial membership documents
    const batch = db.batch();
    const membersColl = docRef.collection('members');

    // Owner doc
    batch.set(membersColl.doc(currentUser.uid), {
      uid: currentUser.uid,
      role: 'owner',
      joinedAt: Date.now(),
      addedBy: currentUser.uid
    });

    // Member docs
    selectedGroupMemberUids.forEach(uid => {
      batch.set(membersColl.doc(uid), {
        uid,
        role: 'member',
        joinedAt: Date.now(),
        addedBy: currentUser.uid
      });
    });

    // Initial system message
    const msgRef = docRef.collection('messages').doc();
    batch.set(msgRef, {
      senderUid: 'system',
      senderName: 'Nexa',
      text: `${currentUser.displayName || 'You'} created group "${name}"`,
      createdAt: Date.now(),
      isSystem: true
    });

    await batch.commit();

    // Tell the freshly-added members they're in a new group (single bulk call).
    const addedUids = memberUids.filter(u => u && u !== currentUser.uid);
    if (addedUids.length) {
      sendPushNotification(`👥 ${name}`, `${nexaMyPushName()} added you to the group`, null, {
        isGroup: true, groupAdded: true, kind: 'group_added', recipientUids: addedUids, chatUid: docRef.id
      });
    }

    closeCreateGroupModal();
    showNotifToast('✓ Group created!', 'success');

    const createdGroup = { id: docRef.id, ...groupDoc };
    selectGroupChat(createdGroup);
  } catch (err) {
    showNotifToast('Failed to create group: ' + err.message, 'error');
    console.error(err);
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<span>Create Group</span>';
  }
}

// ── Listen to user's joined groups ─────────────────────────────────────────
/* 'community' completes only once BOTH the groups and the channels listeners
   have delivered their first snapshot, so the Community tab is populated before
   the splash lifts. Either snapshot may legitimately be empty (a user with no
   groups), so this counts arrivals, not row counts. */
let _bootGroupsSeen = false;
let _bootChannelsSeen = false;
function _maybeBootCommunity(which) {
  if (which === 'groups') _bootGroupsSeen = true;
  else if (which === 'channels') _bootChannelsSeen = true;
  if (_bootGroupsSeen && _bootChannelsSeen) nexaBootStep('community');
}

function listenMyGroups() {
  if (unsubMyGroups) unsubMyGroups();
  unsubMyGroups = db.collection('groups')
    .where('memberUids', 'array-contains', currentUser.uid)
    .onSnapshot(snap => {
      myGroups = [];
      snap.forEach(doc => {
        myGroups.push({ id: doc.id, ...doc.data() });
      });
      myGroups.sort((a, b) => (b.lastMessageTime || 0) - (a.lastMessageTime || 0));
      renderMyGroups();
      updateCommunityTabDot();
      _maybeBootCommunity('groups');
    }, err => {
      console.error('Groups listener error:', err);
      nexaNoteQuotaError(err);
      // No snapshot is coming — don't strand the splash waiting for one.
      _maybeBootCommunity('groups');
    });
}

function renderMyGroups() {
  const container = document.getElementById('commGroupsList');
  if (!container) return;

  const query = (document.getElementById('commGroupSearchInput')?.value || '').toLowerCase().trim();
  // Archived groups live in the Archived section below, unless the user is
  // searching — a search should still find an archived group.
  const visible = query
    ? myGroups
    : myGroups.filter(g => !isArchivedChat(groupChatKey(g.id)));
  const filtered = visible.filter(g => (g.name || '').toLowerCase().includes(query));

  if (!filtered.length) {
    container.innerHTML = `
      <div class="comm-empty-state">
        <div class="comm-empty-icon">👥</div>
        <div class="comm-empty-title">${myGroups.length ? 'No Matching Groups' : 'No Groups Yet'}</div>
        <div class="comm-empty-desc">Groups are private and invite-only. Create your own group or ask an admin to add you.</div>
        <button class="comm-action-btn-sm" onclick="openCreateGroupModal()">
          <i data-lucide="plus" style="width: 14px; height: 14px;"></i> Create Group
        </button>
      </div>
    `;
    if (window.lucide) lucide.createIcons();
    return;
  }

  container.innerHTML = filtered.map(g => {
    const activeClass = (selectedGroup && selectedGroup.id === g.id) ? ' active' : '';
    const avatar = safeMediaUrl(g.avatarUrl) || 'https://i.imgur.com/HeIi0wU.png';
    const timeStr = g.lastMessageTime ? new Date(g.lastMessageTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
    const sender = g.lastSenderName ? `${escapeHtml(g.lastSenderName)}: ` : '';
    const preview = escapeHtml(g.lastMessage || 'No messages yet');
    // @ badge reflects who the NEWEST message still tags (empty after that
    // message is deleted or edited to drop the @). Mine is highlighted.
    const mentionUids = Array.isArray(g.lastMentionUids) ? g.lastMentionUids : [];
    const seenAt = getCommunitySeen()['g_' + g.id] || 0;
    const recentCutoff = Date.now() - 10 * 24 * 3600 * 1000;
    const lastTime = g.lastMessageTime || 0;
    const hasUnseen = lastTime > seenAt && lastTime > recentCutoff;
    const unreadClass = hasUnseen ? ' has-unread' : '';
    const unreadDot = hasUnseen ? `<span class="comm-unread-dot" aria-label="Unread"></span>` : '';
    const iAmMentioned = hasUnseen && mentionUids.includes(currentUser.uid);
    const mentionBadge = iAmMentioned
      ? `<span class="comm-mention-badge comm-mention-badge-me" title="You were mentioned">@</span>`
      : (mentionUids.length
          ? `<span class="comm-mention-badge" title="Mentioned">@</span>`
          : '');

    const gTyping = window._listTypingGroup && window._listTypingGroup[g.id];
    const previewHtml = gTyping
      ? `<span class="comm-group-preview is-typing">${gTyping.name ? `${escapeHtml(gTyping.name)} is typing…` : 'typing…'}</span>`
      : `<div class="comm-group-preview">${mentionBadge}${sender}${preview}</div>`;

    return `
      <div class="comm-group-item${activeClass}${unreadClass}" data-group-id="${g.id}" onclick="handleSelectGroupItem('${escapeJsAttr(g.id)}')">
        <img src="${escapeHtml(avatar)}" class="comm-group-avatar" onerror="this.src='https://i.imgur.com/HeIi0wU.png'">
        <div class="comm-group-info">
          <div class="comm-group-name-row">
            <div class="comm-group-name">${isLockedChat(groupChatKey(g.id)) ? '🔒 ' : ''}${escapeHtml(g.name || 'Group')}</div>
            <div class="comm-group-time">${timeStr}</div>
          </div>
          <div class="comm-group-preview-row">
            ${previewHtml}
            ${unreadDot}
            <div class="comm-group-members-badge">${g.membersCount || 1} members</div>
          </div>
        </div>
      </div>
    `;
  }).join('');

  // Long-press a group row for Archive / Lock, same as the 1:1 list. Rows are
  // rebuilt on every paint, so bind here (guarded) rather than at creation.
  container.querySelectorAll('.comm-group-item[data-group-id]').forEach(row => {
    if (row.dataset.longPressBound) return;
    row.dataset.longPressBound = 'true';
    let timer = null;
    let fired = false;
    const start = () => {
      fired = false;
      clearTimeout(timer);
      timer = setTimeout(() => {
        fired = true;
        openGroupActionSheet(row.dataset.groupId);
      }, 500);
    };
    const cancel = () => clearTimeout(timer);
    row.addEventListener('touchstart', start, { passive: true });
    row.addEventListener('touchend', cancel);
    row.addEventListener('touchmove', cancel, { passive: true });
    row.addEventListener('touchcancel', cancel);
    // The row's inline onclick would otherwise fire when the finger lifts
    // after a long-press, opening the chat behind the sheet.
    row.addEventListener('click', (e) => {
      if (!fired) return;
      fired = false;
      e.preventDefault();
      e.stopPropagation();
    }, true);
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      openGroupActionSheet(row.dataset.groupId);
    });
  });

  if (window.lucide) lucide.createIcons();
  renderArchivedGroups();
}

/* Archived groups get the same collapsible row as archived 1:1 chats. */
function renderArchivedGroups() {
  const box = document.getElementById('archivedSectionGroups');
  if (!box) return;

  // Same rule as the 1:1 pane: a search already surfaces archived groups in
  // the results, so an archive drawer underneath would duplicate them.
  const q = (document.getElementById('commGroupSearchInput')?.value || '').trim();
  if (q) { box.innerHTML = ''; return; }

  const groups = myGroups.filter(g => isArchivedChat(groupChatKey(g.id)));
  if (!groups.length) { box.innerHTML = ''; return; }

  const unread = groups.filter(groupHasUnread).length;
  const rows = archivedSectionOpen ? groups.map(g => {
    const name = escapeHtml(g.name || 'Group');
    const locked = isLockedChat(groupChatKey(g.id));
    const badge = groupHasUnread(g) ? '<span class="unread-badge">1</span>' : '';
    return `
      <div class="archived-item" data-group-id="${escapeHtml(g.id)}">
        <span class="archived-swipe-hint"><i data-lucide="archive-restore" style="width:14px;height:14px;"></i> Unarchive</span>
        <div class="archived-row-inner comm-group-item">
          <img src="${escapeHtml(safeMediaUrl(g.avatarUrl) || 'https://i.imgur.com/HeIi0wU.png')}"
               class="comm-group-avatar" onerror="this.src='https://i.imgur.com/HeIi0wU.png'">
          <div class="comm-group-info">
            <div class="comm-group-name-row">
              <div class="comm-group-name">${locked ? '🔒 ' : ''}${name}</div>
            </div>
            <div class="comm-group-preview-row">
              <div class="comm-group-preview">${escapeHtml(g.lastMessage || 'Archived group')}</div>
            </div>
          </div>
          ${badge}
        </div>
      </div>`;
  }).join('') : '';

  box.innerHTML = `
    <div class="archived-header" onclick="toggleArchivedSection()">
      <span class="archived-icon"><i data-lucide="archive" style="width:16px;height:16px;"></i></span>
      <span class="archived-title">Archived</span>
      <span class="archived-count">${groups.length}</span>
      ${unread > 0 ? `<span class="unread-badge archived-unread">${unread}</span>` : ''}
      <span class="archived-chevron${archivedSectionOpen ? ' open' : ''}"><i data-lucide="chevron-down" style="width:16px;height:16px;"></i></span>
    </div>
    ${rows}`;

  box.querySelectorAll('.archived-item[data-group-id]').forEach(row => {
    const groupId = row.dataset.groupId;
    const grp = groups.find(g => g.id === groupId);
    bindArchivedRowGestures(row, {
      onOpen: () => handleSelectGroupItem(groupId),
      onMenu: () => { if (grp) openChatActionSheet(null, grp); },
      onUnarchive: () => toggleArchiveChat(groupChatKey(groupId), grp && grp.name)
    });
  });

  if (window.lucide) lucide.createIcons();
}

function filterMyGroups() {
  renderMyGroups();
}

function handleSelectGroupItem(groupId) {
  const grp = myGroups.find(g => g.id === groupId);
  if (!grp) return;
  // selectGroupChat() enforces the lock itself, so every path into a group
  // (row tap, notification, invite link, post-join) is covered by one gate.
  selectGroupChat(grp);
}

// Long-press on a group row opens the same sheet the 1:1 list uses.
function openGroupActionSheet(groupId) {
  const grp = myGroups.find(g => g.id === groupId);
  if (grp) openChatActionSheet(null, grp);
}

// ── Select and Open Group Chat Room ────────────────────────────────────────
function selectGroupChat(group) {
  if (!group) return;
  // Locked groups must ask for the PIN here, not only at the row's click
  // handler. selectChat() gates INSIDE itself so every 1:1 path is covered, but
  // this function is called directly from notification taps, invite links and
  // the post-join flow — those bypassed handleSelectGroupItem entirely and
  // opened a locked group with no prompt at all.
  const lockKey = groupChatKey(group.id);
  if (isLockedChat(lockKey) && !unlockedThisSession[lockKey]) {
    ensureChatUnlocked(lockKey).then(ok => { if (ok) selectGroupChat(group); });
    return;
  }
  markCommunitySeen('g_' + group.id);
  updateCommunityTabDot();
  if (unsubMessagesA) { unsubMessagesA(); unsubMessagesA = null; }
  if (unsubMessagesB) { unsubMessagesB(); unsubMessagesB = null; }
  if (unsubTyping) { unsubTyping(); unsubTyping = null; }
  if (unsubGroupTyping) { unsubGroupTyping(); unsubGroupTyping = null; }
  if (unsubChatPresence) { unsubChatPresence(); unsubChatPresence = null; }
  if (unsubGroupMessages) { unsubGroupMessages(); unsubGroupMessages = null; }
  if (unsubChannelPosts) { unsubChannelPosts(); unsubChannelPosts = null; }

  currentChatMode = 'group';
  selectedGroup = group;
  syncTabToOpenConversation('group');
  listenGroupTyping(group && group.id);
  selectedUser = null;
  selectedChannel = null;
  syncDesktopIdle();
  pendingMentionUids = new Set();

  // Header configuration: strictly hide call buttons
  const voiceBtn = document.getElementById('headerVoiceCallBtn');
  const videoBtn = document.getElementById('headerVideoCallBtn');
  const infoBtn = document.getElementById('headerInfoBtn');

  if (voiceBtn) voiceBtn.style.display = 'none';
  if (videoBtn) videoBtn.style.display = 'none';
  if (infoBtn) infoBtn.style.display = 'flex';
  updatePollButtonVisibility();

  document.getElementById('chatName').textContent = group.name || 'Group';
  setChatHandle("");
  document.getElementById('chatPic').src = group.avatarUrl || 'https://i.imgur.com/HeIi0wU.png';
  document.getElementById('chatStatusDot').style.display = 'none';
  document.getElementById('status').textContent = `${group.membersCount || 1} members`;

  // Permission check for announcement mode
  const isAdmin = (group.admins || []).includes(currentUser.uid) || group.ownerUid === currentUser.uid;
  const isBroadcastOnly = group.settings?.onlyAdminsCanPost && !isAdmin;

  const inputArea = document.querySelector('.input-area');
  let noticeEl = document.getElementById('commBroadcastNotice');
  if (isBroadcastOnly) {
    if (inputArea) inputArea.style.display = 'none';
    if (!noticeEl) {
      noticeEl = document.createElement('div');
      noticeEl.id = 'commBroadcastNotice';
      noticeEl.className = 'comm-broadcast-notice';
      inputArea.parentNode.insertBefore(noticeEl, inputArea);
    }
    noticeEl.textContent = 'Only admins can send messages to this group';
    noticeEl.style.display = 'block';
  } else {
    if (inputArea) inputArea.style.display = 'flex';
    if (noticeEl) noticeEl.style.display = 'none';
  }

  // Active state in sidebar
  document.querySelectorAll('.comm-group-item').forEach(e => e.classList.remove('active'));

  // Mobile drawer
  if (window.innerWidth <= 768) {
    const app = document.getElementById('app');
    if (app) app.classList.add('chat-open-mobile');
    document.body.classList.add('chat-open-mobile');
    const bNav = document.getElementById('mobileBottomNav');
    if (bNav) bNav.classList.add('hidden');
  }

  // Live listener for group document updates (pinned message, name, avatar, membersCount, settings)
  if (unsubGroupDoc) { unsubGroupDoc(); unsubGroupDoc = null; }
  unsubGroupDoc = db.collection('groups').doc(group.id).onSnapshot(docSnap => {
    if (!docSnap.exists) return;
    selectedGroup = { id: docSnap.id, ...docSnap.data() };
    document.getElementById('chatName').textContent = selectedGroup.name || 'Group';
    setChatHandle("");
    document.getElementById('chatPic').src = selectedGroup.avatarUrl || 'https://i.imgur.com/HeIi0wU.png';
    document.getElementById('status').textContent = `${selectedGroup.membersCount || 1} members`;

    // Sync pinned announcement banner
    syncCommPinnedBanner();

    // Re-check announcement mode
    const nowAdmin = (selectedGroup.admins || []).includes(currentUser.uid) || selectedGroup.ownerUid === currentUser.uid;
    const nowBroadcastOnly = selectedGroup.settings?.onlyAdminsCanPost && !nowAdmin;
    if (nowBroadcastOnly) {
      if (inputArea) inputArea.style.display = 'none';
      if (noticeEl) noticeEl.style.display = 'block';
    } else {
      if (inputArea) inputArea.style.display = 'flex';
      if (noticeEl) noticeEl.style.display = 'none';
    }
  }, err => console.warn('Group doc sync error:', err));

  // Preload group members so @mentions work immediately (the old flow only
  // populated currentGroupMembersList when Group Info was opened, so typing @
  // right after opening a group showed an empty mention list).
  loadGroupMembersForMentions(group.id);

  // Resolve when THIS user joined before opening the message listener, so a
  // member added later never sees history that predates them (WhatsApp
  // behaviour). The creator / original members joined at (or before) group
  // creation and keep seeing everything. One cheap doc read, then subscribe.
  //
  // Paint the cached messages (or the loading placeholder) NOW, synchronously,
  // before that await — otherwise the previous chat's messages stay on screen
  // for the whole read and the group looks like it opened "wrong" first.
  let _cj; try { const r = localStorage.getItem(`nexa_gj_${currentUser.uid}_${group.id}`); if (r !== null) _cj = r === 'null' ? null : Number(r); } catch (e) {}
  // Merge cached chat messages with cached real join/added notices so system
  // notices render on frame 0 alongside the chat instead of popping in ~1s later.
  let _cachedSys = [];
  try { const rs = localStorage.getItem(`nexa_gsys_${currentUser.uid}_${group.id}`); if (rs) _cachedSys = JSON.parse(rs) || []; } catch (e) {}
  const _cachedGroupMsgs = loadCommMsgCache('group', group.id);
  const _im = _cachedGroupMsgs.concat(_cachedSys).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  if (_im.length) renderGroupMessageList(_im);
  else { const g = document.getElementById('messages'); if (g) g.innerHTML = '<div style="text-align:center;padding:30px;color:var(--text-3);">Loading…</div>'; }
  if (_cj !== undefined) loadGroupMessages(group.id, _cj);
  resolveGroupJoinedAt(group.id).then(joinedAt => {
    try { localStorage.setItem(`nexa_gj_${currentUser.uid}_${group.id}`, joinedAt === null ? 'null' : String(joinedAt)); } catch (e) {}
    if (selectedGroup && selectedGroup.id === group.id && joinedAt !== _cj) loadGroupMessages(group.id, joinedAt);
  });
  // Stamp member.lastSeenAt once on open so senders can check "Seen by" in groups.
  try {
    db.collection('groups').doc(group.id).collection('members').doc(currentUser.uid)
      .set({ lastSeenAt: Date.now() }, { merge: true }).catch(() => {});
  } catch (e) {}
  // Opening the group marks it seen, which clears its mention badge.
  renderMyGroups();
  if (window.lucide) lucide.createIcons();
}

// Returns the ms timestamp from which this user may see group history:
//   - null  -> show everything (creator, original member, or unknown/legacy)
//   - number-> only show messages with createdAt >= that timestamp
// A member counts as "original" when their join time is at or before the
// group's createdAt (they were in the founding batch); everyone added later
// gets a cutoff. Legacy member docs without joinedAt fall back to "show all"
// so we never hide history on missing data.
async function resolveGroupJoinedAt(groupId) {
  try {
    const snap = await db.collection('groups').doc(groupId).collection('members').doc(currentUser.uid).get();
    if (!snap.exists) return null;
    const joinedAt = snap.data().joinedAt;
    if (!joinedAt) return null;
    const createdAt = groupCreatedAtMs(selectedGroup && selectedGroup.id === groupId ? selectedGroup.createdAt : 0);
    // Only hide when we can PROVE this member was added after the group
    // existed. If createdAt is unknown we show everything — never hide history
    // on data we can't read (legacy docs may store a Timestamp, not a number).
    if (!createdAt || joinedAt <= createdAt + 5000) return null;
    return joinedAt;
  } catch (err) {
    console.warn('Could not resolve group join time (showing all history):', err);
    return null;
  }
}

// Normalise a group createdAt (number | Firestore Timestamp | {seconds}) to ms.
function groupCreatedAtMs(v) {
  if (!v) return 0;
  if (typeof v === 'number') return v;
  if (typeof v.toMillis === 'function') return v.toMillis();
  if (typeof v.seconds === 'number') return v.seconds * 1000;
  return 0;
}

async function loadGroupMembersForMentions(groupId) {
  try {
    const snap = await db.collection('groups').doc(groupId).collection('members').get();
    const members = [];
    snap.forEach(d => members.push({ id: d.id, ...d.data() }));
    if (selectedGroup && selectedGroup.id === groupId) {
      currentGroupMembersList = members;
    }
  } catch (err) {
    console.warn('Failed to preload group members for mentions:', err);
  }
}

function loadGroupMessages(groupId, joinedAt) {
  if (unsubGroupMessages) unsubGroupMessages();

  // NOTE: the cached paint / "Loading…" placeholder is handled synchronously by
  // selectGroupChat (before its member-read await) so the box never shows the
  // PREVIOUS chat's messages in the gap. This function only subscribes; the
  // first snapshot replaces whatever is on screen.

  // joinedAt (ms) hides history that predates this member; null/undefined
  // shows everything. Single-field range on the same field as the orderBy,
  // so Firestore needs no composite index.
  let q = db.collection('groups').doc(groupId).collection('messages');
  if (joinedAt) q = q.where('createdAt', '>=', joinedAt);

  unsubGroupMessages = q
    .orderBy('createdAt', 'desc')
    .limit(60)
    .onSnapshot(snap => {
      const msgs = [];
      snap.forEach(doc => {
        msgs.push({ id: doc.id, ...doc.data() });
      });
      msgs.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
      renderGroupMessageList(msgs);
    }, err => {
      console.error('Group messages error:', err);
      nexaNoteQuotaError(err);
    });
}

function renderGroupMessageList(messages) {
  currentGroupMessages = messages || [];
  const box = document.getElementById('messages');
  if (!box) return;

  // Persist for the next instant-open. An empty live list means nothing is
  // visible (or all history was deleted), so drop the cache to avoid a stale
  // phantom paint on the next open.
  if (selectedGroup && selectedGroup.id) {
    if (messages && messages.length) {
      saveCommMsgCache('group', selectedGroup.id, messages);
      // Persist real join/added system notices separately so they paint on
      // frame 0 when reopening the group (without touching saveCommMsgCache).
      try {
        const sysList = messages
          .filter(m => m && m.isSystem && m.id && m.text)
          .slice(-10)
          .map(m => ({ id: m.id, text: m.text, createdAt: m.createdAt || 0, isSystem: true }));
        localStorage.setItem(`nexa_gsys_${currentUser.uid}_${selectedGroup.id}`, JSON.stringify(sysList));
      } catch (e) {}
    } else {
      clearCommMsgCache('group', selectedGroup.id);
      try { localStorage.removeItem(`nexa_gsys_${currentUser.uid}_${selectedGroup.id}`); } catch (e) {}
    }
  }

  if (!messages.length) {
    box.innerHTML = `
      <div class="empty-chat">
        <div class="empty-chat-icon">👥</div>
        <div style="font-size: 16px; font-weight: 600; margin-bottom: 6px;">${escapeHtml(selectedGroup?.name || 'Group')}</div>
        <div style="font-size: 13px; color: var(--text-3);">No messages yet. Send a message to say hello!</div>
      </div>
    `;
    return;
  }

  // In-place reconciliation: reuse existing message and system-notice nodes so
  // adding a "joined / added" notice or receiving a message never wipes the
  // entire DOM or makes the group chat flash/shake.
  const emptyEl = box.querySelector('.empty-chat');
  if (emptyEl) emptyEl.remove();
  const prevScrollTop = box.scrollTop;
  const nearBottom = (box.scrollHeight - box.scrollTop - box.clientHeight) < 140;
  const hadNodes = !!box.querySelector('.msg, .date-sep');

  const existingMsgs = {};
  box.querySelectorAll('.msg[data-msg-id]').forEach(n => { existingMsgs[n.dataset.msgId] = n; });
  const existingSys = {};
  box.querySelectorAll('.date-sep[data-sys-id]').forEach(n => { existingSys[n.dataset.sysId] = n; });
  const existingDates = {};
  box.querySelectorAll('.date-sep[data-date-key]').forEach(n => { existingDates[n.dataset.dateKey] = n; });

  const wantedMsgs = new Set();
  const wantedSys = new Set();
  const wantedDates = new Set();
  let ref = box.firstElementChild;
  const place = (node) => {
    if (node !== ref) box.insertBefore(node, ref);
    ref = node.nextElementSibling;
  };
  let lastDateKey = null;

  messages.forEach(msg => {
    if (msg.isSystem) {
      const sid = String(msg.id || ('sys_' + (msg.createdAt || '') + '_' + (msg.text || '')));
      wantedSys.add(sid);
      let sysEl = existingSys[sid];
      if (!sysEl) {
        sysEl = document.createElement('div');
        sysEl.className = 'date-sep group-system-pill';
        sysEl.dataset.sysId = sid;
        sysEl.innerHTML = `<span>${escapeHtml(msg.text)}</span>`;
      } else {
        const sp = sysEl.querySelector('span');
        if (sp && sp.textContent !== msg.text) sp.textContent = msg.text;
      }
      place(sysEl);
      return;
    }

    const dateKey = msg.createdAt ? new Date(msg.createdAt).toDateString() : null;
    if (dateKey && dateKey !== lastDateKey) {
      lastDateKey = dateKey;
      wantedDates.add(dateKey);
      let sep = existingDates[dateKey];
      if (!sep) {
        sep = document.createElement('div');
        sep.className = 'date-sep';
        sep.dataset.dateKey = dateKey;
        sep.innerHTML = `<span>${fmtDateSep(msg.createdAt)}</span>`;
      }
      place(sep);
    }

    const fromMe = msg.senderUid === currentUser.uid;
    wantedMsgs.add(msg.id);
    let msgEl = existingMsgs[msg.id];
    if (!msgEl) {
      msgEl = buildGroupMessage(msg.id, msg, fromMe);
    }
    place(msgEl);
  });

  // Remove stale nodes that are no longer in the list.
  Object.keys(existingMsgs).forEach(id => { if (!wantedMsgs.has(id)) existingMsgs[id].remove(); });
  Object.keys(existingSys).forEach(id => { if (!wantedSys.has(id)) existingSys[id].remove(); });
  Object.keys(existingDates).forEach(k => { if (!wantedDates.has(k)) existingDates[k].remove(); });

  // Scroll to bottom only on first load or when already near the bottom.
  if (!hadNodes || nearBottom) {
    scrollMessagesToBottom();
  } else {
    box.scrollTop = prevScrollTop;
  }
  if (selectedGroup && selectedGroup.id) renderMyGroups();
}

function buildGroupMessage(id, msg, fromMe) {
  const el = document.createElement("div");
  el.className = `msg ${fromMe ? "me" : "them"}`;
  el.dataset.msgId = id;

  // If this message tags me, flag the whole bubble so the "you were mentioned"
  // accent (border) shows in addition to the amber @name highlight.
  const mentionedMe = !fromMe && Array.isArray(msg.mentions)
    && msg.mentions.some(m => m && m.uid === currentUser.uid);
  if (mentionedMe) el.classList.add("msg-mentioned-me");

  const row = document.createElement("div");
  row.className = "msg-row";

  const bubble = document.createElement("div");
  bubble.className = "bubble";

  let inner = "";

  // 1. WhatsApp Group Sender Name for incoming messages
  if (!fromMe) {
    const senderName = escapeHtml(msg.senderName || "Member");
    inner += `<div class="group-msg-sender" style="font-size: 12px; font-weight: 700; color: #53bdeb; margin-bottom: 4px; line-height: 1.2;">${senderName}</div>`;
  }

  // 2. Reply Quote Card
  if (msg.replyTo) {
    const rAuthor = escapeHtml(msg.replyToName || (msg.replyToFrom === currentUser.uid ? "You" : "Member"));
    const rTextRaw = typeof msg.replyToText === "string" ? msg.replyToText : "(message)";
    const rText = typeof renderMentionText === 'function' ? renderMentionText(linkify(rTextRaw), msg.replyToMentions) : linkify(rTextRaw);
    const replyTarget = msg.replyTo ? String(msg.replyTo).replace(/[^A-Za-z0-9_-]/g, "") : "";
    inner += `<div class="reply-quote reply-quote-clickable" data-reply-to="${replyTarget}" onclick="scrollToGroupMsg('${replyTarget}')"><div class="reply-quote-author"><i data-lucide="corner-up-left" style="width: 11px; height: 11px; vertical-align: -1px; margin-right: 4px;"></i>${rAuthor}</div><div class="reply-quote-text">${linkify(typeof rText === "string" ? rText : "(message)")}</div></div>`;
  }

  // 2b. Forwarded label (clean "Forwarded" without exposing sender IDs)
  if (msg.forwarded) {
    inner += `<div class="forwarded-label"><i data-lucide="forward" style="width: 12px; height: 12px;"></i> Forwarded</div>`;
  }

  // 2b2. In-chat group/channel invite card (renders even inside group streams)
  if (msg.invite && msg.invite.kind) {
    const invHtml = buildInviteCardHTML(msg);
    if (invHtml) inner += invHtml;
  }

  // 2c. Poll card
  if (msg.type === 'poll' && msg.pollOptions) {
    inner += buildPollHTML(id, msg);
  }

  // 3. Text (skip raw text for polls since poll card shows the question)
  if (msg.text && msg.type !== 'poll') {
    const textHtml = typeof renderMentionText === 'function' ? renderMentionText(linkify(msg.text), msg.mentions, msg.mentionAll) : linkify(msg.text);
    inner += `<div class="msg-text">${textHtml}</div>`;
    inner += maybeTranslationStrip(id, msg.text, fromMe);
  }

  // 4 & 5. View Once / Image / Video
  if (msg.isViewOnce && (msg.image || msg.video)) {
    const mediaType = msg.image ? 'photo' : 'video';
    const mediaLabel = msg.image ? 'Photo' : 'Video';
    const url = safeMediaUrl(msg.image || msg.video);
    const isOpened = !!msg.viewOnceOpened;
    if (fromMe) {
      inner += `<div class="view-once-badge ${isOpened ? 'opened' : ''}"><div class="view-once-circle">${isOpened ? '✓' : '1'}</div><span>${isOpened ? `Opened (${mediaLabel})` : `View once ${mediaLabel}`}</span></div>`;
    } else if (isOpened) {
      inner += `<div class="view-once-badge opened"><div class="view-once-circle">✓</div><span>Opened (${mediaLabel})</span></div>`;
    } else if (url) {
      const cap = msg.caption ? jsStr(msg.caption) : '';
      inner += `<div class="view-once-badge" onclick="openViewOnceModal('${jsStr(url)}', '${mediaType}', '${jsStr(id)}', '${cap}')"><div class="view-once-circle">1</div><span>${mediaLabel}</span></div>`;
    }
  } else {
    if (msg.image) {
      const imgUrl = safeMediaUrl(msg.image);
      const cap = msg.caption ? `<div class="media-caption below">${escapeHtml(msg.caption)}</div>` : "";
      if (imgUrl) {
        inner += `<div class="media-container"><img src="${imgUrl}" onclick="viewImg('${jsStr(imgUrl)}')" loading="lazy" alt="shared image" draggable="false"></div>${cap}`;
      }
    }

    if (msg.video) {
      const vidUrl = safeMediaUrl(msg.video);
      const cap = msg.caption ? `<div class="media-caption below">${escapeHtml(msg.caption)}</div>` : "";
      if (vidUrl) {
        inner += `<div class="media-container media-video-poster" onclick="viewVideo('${jsStr(vidUrl)}')"><video preload="metadata" disablepictureinpicture muted playsinline><source src="${vidUrl}" type="video/mp4"></video><div class="media-play-overlay"><svg viewBox="0 0 24 24" width="22" height="22" fill="#fff" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg></div></div>${cap}`;
      }
    }
  }

  // 5b. Sticker (borderless WhatsApp-style)
  if (msg.type === 'sticker' || msg.stickerUrl || msg.stickerEmoji) {
    bubble.classList.add("sticker-bubble");
    if (msg.stickerUrl) {
      const sUrl = safeMediaUrl(msg.stickerUrl);
      if (sUrl) {
        inner += `<div class="chat-sticker-wrap"><img class="chat-sticker-img" src="${sUrl}" alt="${escapeHtml(msg.stickerLabel || 'Sticker')}" loading="lazy" draggable="false"></div>`;
      }
    } else if (msg.stickerEmoji) {
      const animCls = msg.stickerAnim ? ` sticker-anim-${String(msg.stickerAnim).replace(/[^a-z-]/g, '')}` : '';
      inner += `<div class="chat-sticker-wrap"><div class="chat-sticker-emoji${animCls}" aria-label="${escapeHtml(msg.stickerLabel || 'Sticker')}">${escapeHtml(msg.stickerEmoji)}</div>${msg.stickerLabel ? `<div class="chat-sticker-badge">${escapeHtml(msg.stickerLabel)}</div>` : ''}</div>`;
    }
  }

  // 6. Generic File / Document Attachment
  if (msg.fileUrl) {
    const fUrl = safeMediaUrl(msg.fileUrl);
    const fname = escapeHtml(msg.fileName || "Attachment");
    const fsize = msg.fileSize ? formatFileSize(msg.fileSize) : "";
    const ficon = fileIconFor(msg.fileName || "");
    const isAudioFile = /\.(mp3|wav|ogg|m4a|aac|flac|opus|webm)$/i.test(msg.fileName || "");
    if (fUrl) {
      // Download-first, same as the 1:1 card (see buildMessage).
      inner += `<a class="file-attach${isAudioFile ? " file-attach-audio" : ""}" href="${fUrl}" target="_blank" rel="noopener noreferrer" download="${fname}" data-media-url="${fUrl}" data-media-name="${fname}"${isAudioFile ? ' data-media-audio="1"' : ""}>
        <div class="file-attach-icon">${ficon}</div>
        <div class="file-attach-info">
          <div class="file-attach-name">${fname}</div>
          ${fsize ? `<div class="file-attach-size">${fsize}</div>` : ""}
        </div>
        <div class="file-attach-open">⤓</div>
      </a>`;
    }
  }

  // 7. Reactions
  inner += buildReactionsHTML(id, msg.reactions);

  // 8. Timestamp & Sent Tick (rendered UNDER the bubble, see buildMsgMeta)
  const tick = fromMe ? "✓" : "";
  const editLabel = msg.edited ? ' <span class="msg-edited">(edited)</span>' : '';

  bubble.innerHTML = inner;

  // 9. Voice Note Player
  if (msg.audio) {
    bubble.appendChild(renderVoiceNotePlayer(id, msg.audio, msg.duration || 0, fromMe));
  }

  row.appendChild(bubble);

  // 10. Swipe right to reply (WhatsApp style)
  let startX = 0, startY = 0, currentX = 0, isSwiping = false;

  row.addEventListener("touchstart", (e) => {
    if (e.touches.length !== 1) return;
    startX = e.touches[0].clientX;
    startY = e.touches[0].clientY;
    currentX = 0;
    isSwiping = false;
    row.style.transition = 'none';
  }, { passive: true });

  row.addEventListener("touchmove", (e) => {
    if (!startX) return;
    const touchX = e.touches[0].clientX;
    const touchY = e.touches[0].clientY;
    const diffX = touchX - startX;
    const diffY = Math.abs(touchY - startY);

    if (diffX > 8 && diffY < diffX) {
      isSwiping = true;
      currentX = Math.min(diffX * 0.55, 75);
      row.style.transform = `translateX(${currentX}px)`;
    }
  }, { passive: true });

  row.addEventListener("touchend", () => {
    if (isSwiping && currentX > 40) {
      if (navigator.vibrate) navigator.vibrate(25);
      replyMsg(id);
    }
    row.style.transition = 'transform 0.22s cubic-bezier(0.175, 0.885, 0.32, 1.275)';
    row.style.transform = 'translateX(0)';
    startX = 0;
    currentX = 0;
    isSwiping = false;
  });

  // 11. Context menu
  el.appendChild(row);
  el.appendChild(buildMsgMeta(msg, fromMe, tick, editLabel));
  el.addEventListener("contextmenu", e => { e.preventDefault(); showCtxMenu(e, id, msg); });

  return el;
}

async function sendGroupMessage() {
  if (!selectedGroup) return;
  const ta = document.getElementById('text');
  const text = ta.value.trim();
  if (!text) return;
  ta.value = '';
  autoGrowComposer(ta);
  toggleActionButtons();

  const extras = { text };
  // Attach who was tagged via the @-popup (uid + the name as typed) so the
  // recipient side can highlight "you" and send a targeted notification.
  const mentions = resolveMentionedMembers(text);
  if (mentions.length) extras.mentions = mentions;
  // "@all" tags every member at once (WhatsApp-style). Stored as a flag so the
  // recipient side can highlight "you were mentioned" for everyone, and the
  // push is sent ONCE to all members instead of per-mention + group (no double
  // ping). The sender's own uid is excluded.
  if (/\B@all\b/i.test(text)) {
    extras.mentionAll = true;
    extras.mentions = (selectedGroup.memberUids || [])
      .filter(u => u && u !== currentUser.uid)
      .map(u => ({ uid: u, name: 'all' }));
  }
  if (messageRepliedTo) {
    extras.replyTo = messageRepliedTo.id;
    extras.replyToText = messageRepliedTo.text || (messageRepliedTo.image ? "(Photo)" : messageRepliedTo.video ? "(Video)" : messageRepliedTo.audio ? "(Voice note)" : "(message)");
    extras.replyToFrom = messageRepliedTo.from || messageRepliedTo.senderUid || null;
    extras.replyToName = messageRepliedTo.senderName || (extras.replyToFrom === currentUser.uid ? 'You' : 'Member');
    if (Array.isArray(messageRepliedTo.mentions) && messageRepliedTo.mentions.length) {
      extras.replyToMentions = messageRepliedTo.mentions;
    }
    clearReply();
  }
  pendingMentionUids = new Set();

  await sendGroupMessageWithExtras(extras);
}

// Turn the uids picked from the @-popup into [{uid,name}] for the message,
// dropping anyone whose @Name no longer appears in the final text (they may
// have been deleted before sending).
function resolveMentionedMembers(text) {
  if (!text || !pendingMentionUids || !pendingMentionUids.size) return [];
  const out = [];
  pendingMentionUids.forEach(uid => {
    if (!uid || uid === currentUser.uid) return;
    const u = (allUsersData || []).find(x => x.uid === uid) || {};
    const name = u.displayName || u.name || '';
    if (name && text.includes('@' + name)) out.push({ uid, name });
  });
  return out;
}

// Human-readable one-line preview for a group message (text / media / poll).
// Kept in one place so the list preview and the group doc can never drift.
function groupMsgSnippet(msg) {
  if (!msg) return '';
  if (msg.type === 'poll') return '📊 ' + (msg.pollQuestion || 'Poll');
  if (msg.text) return String(msg.text);
  if (msg.image) return '📷 Photo';
  if (msg.video) return '🎥 Video';
  if (msg.audio) return '🎤 Voice note';
  if (msg.fileUrl) return '📎 ' + (msg.fileName || 'File');
  return 'Attachment';
}

// Single writer for a group's last-message preview. Every send/edit/delete/
// forward path calls this so the list preview stays accurate before the chat
// is opened (the old code only updated it on send). `mentionUids` is the set of
// uids the NEWEST message tags; it is denormalized onto the group doc so the
// chat-list "@" badge is correct for every group (the list only holds the open
// chat's messages) and disappears the instant the tagging message is deleted
// or edited to drop the @. `at` is the preview timestamp — pass the surviving
// newest message's createdAt on delete/edit so the row keeps its real time
// instead of jumping to "now" (which also mis-sorts the list).
async function updateGroupPreview(groupId, snippet, senderName, prefix, mentionUids, at) {
  if (!groupId) return;
  const ts = (typeof at === 'number') ? at : Date.now();
  const patch = {
    lastMessage: (prefix || '') + (snippet || 'No messages yet'),
    lastMessageTime: ts,
    lastSenderName: senderName || '',
    lastMentionUids: Array.isArray(mentionUids) ? mentionUids.filter(Boolean) : [],
    updatedAt: Date.now()
  };
  try {
    await db.collection('groups').doc(groupId).update(patch);
  } catch (e) {}
  // Mirror locally so the list repaints instantly without waiting for the
  // groups snapshot to round-trip.
  const g = (myGroups || []).find(x => x.id === groupId);
  if (g) {
    g.lastMessage = patch.lastMessage;
    g.lastMessageTime = patch.lastMessageTime;
    g.lastSenderName = patch.lastSenderName;
    g.lastMentionUids = patch.lastMentionUids;
    if (typeof renderMyGroups === 'function') renderMyGroups();
  }
}

// After a message is deleted, recompute the preview from whatever the newest
// remaining message is (a deleted newest message must not linger as the
// preview). Paging is by createdAt desc, so the first doc is the newest.
async function refreshGroupPreviewAfterDelete(groupId) {
  if (!groupId) return;
  try {
    const snap = await db.collection('groups').doc(groupId).collection('messages')
      .orderBy('createdAt', 'desc').limit(1).get();
    if (snap.empty) {
      await updateGroupPreview(groupId, 'No messages yet', '', '', []);
      return;
    }
    const m = snap.docs[0].data() || {};
    const uids = Array.isArray(m.mentions) ? m.mentions.map(x => x && x.uid).filter(Boolean) : [];
    await updateGroupPreview(groupId, groupMsgSnippet(m), m.senderName || '', '', uids, m.createdAt || 0);
  } catch (e) {}
}

// uids a message tags (for the denormalized lastMentionUids).
function mentionUidsOf(msg) {
  return msg && Array.isArray(msg.mentions)
    ? msg.mentions.map(x => x && x.uid).filter(Boolean)
    : [];
}

async function sendGroupMessageWithExtras(extras, opts) {
  opts = opts || {};
  if (!selectedGroup) return;
  try {
    const senderName = document.getElementById('myName').textContent || currentUser.displayName || 'Member';
    const payload = {
      senderUid: currentUser.uid,
      senderName,
      senderAvatar: currentUser.photoURL || 'https://i.imgur.com/HeIi0wU.png',
      createdAt: Date.now(),
      ...extras
    };

    await db.collection('groups').doc(selectedGroup.id).collection('messages').add(payload);

    // Update group recency snippet (shared writer). A multi-file batch writes
    // one message per file; only the FINAL item needs to stamp the preview
    // (the chat list shows the newest message anyway), so the intermediate
    // writes are skipped — 10 files must not mean 10 group-doc writes.
    const snippet = groupMsgSnippet(payload);
    if (!opts.suppressPreview) {
      await updateGroupPreview(selectedGroup.id, snippet, senderName, '', mentionUidsOf(payload));
    }
    // A multi-file batch sends one message per file but must notify ONCE, so
    // only the final item pushes and it carries a batch summary.
    if (opts.suppressPush) return;
    const pushBody = opts.pushSnippet || snippet;
    // Notify the other members (one bulk call, quota-free like 1:1 pushes).
    const groupRecipients = (selectedGroup.memberUids || []).filter(u => u && u !== currentUser.uid);
    const isMentionAll = extras.mentionAll === true;
    if (groupRecipients.length && !isMentionAll) {
      sendPushNotification(`${senderName} · ${selectedGroup.name || 'Group'}`, pushBody, null, {
        isGroup: true, recipientUids: groupRecipients, chatUid: selectedGroup.id
      });
    }
    // A targeted "you were mentioned" push to the tagged members, in addition
    // to the group notification. Recipients who were tagged get both, which is
    // intentional — WhatsApp surfaces mentions distinctly. For @all we send ONE
    // combined push to everyone instead (the group push above is skipped), so
    // nobody gets two notifications.
    const mentionedUids = Array.isArray(extras.mentions)
      ? extras.mentions.map(m => m && m.uid).filter(u => u && u !== currentUser.uid)
      : [];
    if (isMentionAll && mentionedUids.length) {
      sendPushNotification(`🔔 ${senderName} mentioned @all`, `In ${selectedGroup.name || 'Group'}: ${snippet}`, null, {
        isGroup: true, isMention: true, mentionAll: true, recipientUids: mentionedUids, chatUid: selectedGroup.id
      });
    } else if (mentionedUids.length) {
      sendPushNotification(`🔔 ${senderName} mentioned you`, `In ${selectedGroup.name || 'Group'}: ${snippet}`, null, {
        isGroup: true, isMention: true, recipientUids: mentionedUids, chatUid: selectedGroup.id
      });
    }
  } catch (err) {
    showNotifToast('Failed to send: ' + err.message, 'error');
    console.error(err);
  }
}

let currentGroupMembersList = [];

// NOTE: the chat-list "@" badge is derived from the group doc's denormalized
// `lastMentionUids` (written by updateGroupPreview) plus `lastMessageTime`,
// compared against the per-group "seen" stamp. There is deliberately NO
// client-side mention-alert accumulator any more: the old `groupMentionAlerts`
// + `recordGroupMention` kept the MAX mention timestamp forever and only wrote
// it `if (newest)`, so deleting (or editing the @ out of) the tagging message
// left the badge stuck until the group was reopened.

// ── Group Info Modal & Member Management ───────────────────────────────────
async function openGroupInfo() {
  if (!selectedGroup) return;
  const modal = document.getElementById('groupInfoModal');
  if (!modal) return;

  document.getElementById('groupInfoAvatar').src = selectedGroup.avatarUrl || 'https://i.imgur.com/HeIi0wU.png';
  document.getElementById('groupInfoName').textContent = selectedGroup.name || 'Group';
  document.getElementById('groupInfoMeta').textContent = `${selectedGroup.membersCount || 1} members`;
  document.getElementById('groupInfoDesc').textContent = selectedGroup.description || 'No description provided';

  const isOwner = selectedGroup.ownerUid === currentUser.uid;
  const isAdmin = isOwner || (selectedGroup.admins || []).includes(currentUser.uid);

  // Edit avatar & details visibility for admins — set BEFORE showing modal so
  // nothing pops or reflows while the modal fades in.
  const avatarBadge = document.getElementById('groupAvatarEditBadge');
  if (avatarBadge) avatarBadge.style.display = isAdmin ? 'flex' : 'none';

  const editNameBtn = document.getElementById('groupEditNameBtn');
  if (editNameBtn) editNameBtn.style.display = isAdmin ? 'inline-flex' : 'none';

  const editDescBtn = document.getElementById('groupEditDescBtn');
  if (editDescBtn) editDescBtn.style.display = isAdmin ? 'inline-flex' : 'none';

  const searchInput = document.getElementById('groupMemberSearchInput');
  if (searchInput) searchInput.value = '';

  // Admin controls visibility
  const adminSection = document.getElementById('groupAdminControlsSection');
  const addMemberBtn = document.getElementById('groupAddMemberBtn');
  if (adminSection) adminSection.style.display = isAdmin ? 'block' : 'none';
  if (addMemberBtn) addMemberBtn.style.display = isAdmin ? 'block' : 'none';

  const onlyAdminsCheck = document.getElementById('groupInfoOnlyAdminsCanPost');
  if (onlyAdminsCheck) onlyAdminsCheck.checked = !!selectedGroup.settings?.onlyAdminsCanPost;

  // Owner delete button
  const deleteBtn = document.getElementById('groupDeleteBtn');
  if (deleteBtn) deleteBtn.style.display = isOwner ? 'inline-flex' : 'none';

  const membersList = document.getElementById('groupInfoMembersList');
  if (membersList) {
    membersList.innerHTML = '<div style="color:var(--text-3);padding:10px;text-align:center;">Loading members…</div>';
  }

  /* Refresh icons inside the modal and show it BEFORE any await, with every
     sync visibility toggle already settled so zero layout jump happens. */
  if (window.lucide) {
    try { lucide.createIcons({ root: modal }); } catch (e) { lucide.createIcons(); }
  }
  modal.classList.add('active');

  // Load members
  if (membersList) {
    try {
      const snap = await db.collection('groups').doc(selectedGroup.id).collection('members').get();
      currentGroupMembersList = [];
      snap.forEach(d => currentGroupMembersList.push({ id: d.id, ...d.data() }));

      document.getElementById('groupInfoMemberCount').textContent = currentGroupMembersList.length;
      renderGroupInfoMembers('');
    } catch (err) {
      console.error(err);
    }
  }

  // Load WhatsApp-style Shared Media
  loadGroupSharedMedia();
}

function renderGroupInfoMembers(filterText = '') {
  const membersList = document.getElementById('groupInfoMembersList');
  if (!membersList || !selectedGroup) return;

  const isAdmin = selectedGroup.ownerUid === currentUser.uid || (selectedGroup.admins || []).includes(currentUser.uid);
  const q = (filterText || '').toLowerCase().trim();

  let filtered = currentGroupMembersList;
  if (q) {
    filtered = filtered.filter(m => {
      const uData = (allUsersData || []).find(u => u.uid === m.uid) || {};
      const name = (uData.displayName || uData.name || '').toLowerCase();
      return name.includes(q) || (m.role || '').toLowerCase().includes(q);
    });
  }

  if (!filtered.length) {
    membersList.innerHTML = `<div style="color:var(--text-3);padding:14px;text-align:center;font-size:12px;">${q ? `No members match "${escapeHtml(q)}"` : 'No members found'}</div>`;
    return;
  }

  membersList.innerHTML = filtered.map(m => {
    const uData = (allUsersData || []).find(u => u.uid === m.uid) || {};
    const name = m.uid === currentUser.uid ? 'You' : escapeHtml(uData.displayName || 'Member');
    const photo = uData.photo || 'https://i.imgur.com/HeIi0wU.png';
    const role = m.role || 'member';
    const canManage = isAdmin && m.uid !== currentUser.uid && role !== 'owner';

    let actionMenu = '';
    if (canManage) {
      actionMenu = `
        <button class="comm-member-menu-btn" onclick="openMemberActionsMenu('${m.uid}', '${role}')" title="Manage member">
          <i data-lucide="more-vertical" style="width: 14px; height: 14px;"></i>
        </button>
      `;
    }

    return `
      <div class="comm-member-row">
        <img src="${escapeHtml(photo)}" class="comm-member-av" onerror="this.src='https://i.imgur.com/HeIi0wU.png'">
        <div class="comm-member-name">${name}</div>
        <div class="comm-role-chip ${role}">${role}</div>
        ${actionMenu}
      </div>
    `;
  }).join('');

  if (window.lucide) lucide.createIcons();
}

function filterGroupInfoMembers(query) {
  renderGroupInfoMembers(query);
}

function triggerChangeGroupAvatar() {
  if (!selectedGroup) return;
  const isAdmin = selectedGroup.ownerUid === currentUser.uid || (selectedGroup.admins || []).includes(currentUser.uid);
  if (!isAdmin) {
    showNotifToast('Only group admins can change the group icon', 'info');
    return;
  }
  const input = document.getElementById('groupChangeAvatarInput');
  if (input) input.click();
}

async function handleUpdateGroupAvatar(input) {
  const file = input.files[0];
  if (!file || !selectedGroup) return;
  if (!file.type.startsWith('image/')) {
    showNotifToast('Please choose an image file', 'error');
    return;
  }
  try {
    showNotifToast('Uploading group icon…', 'info');
    const url = await uploadFile(file);
    if (!url) throw new Error('Upload failed');
    await db.collection('groups').doc(selectedGroup.id).update({ avatarUrl: url, updatedAt: Date.now() });
    selectedGroup.avatarUrl = url;
    document.getElementById('groupInfoAvatar').src = url;
    document.getElementById('chatPic').src = url;
    renderMyGroups();
    showNotifToast('✓ Group icon updated!', 'success');
  } catch (e) {
    showNotifToast('Failed to update icon: ' + e.message, 'error');
  }
}

async function editGroupName() {
  if (!selectedGroup) return;
  const isAdmin = selectedGroup.ownerUid === currentUser.uid || (selectedGroup.admins || []).includes(currentUser.uid);
  if (!isAdmin) {
    showNotifToast('Only group admins can edit the name', 'info');
    return;
  }
  const newName = await nexaPrompt('Enter new group subject', { value: selectedGroup.name || '', title: 'Group Name', okLabel: 'Save', maxLength: 60 });
  if (!newName || !newName.trim() || newName.trim() === selectedGroup.name) return;
  try {
    const val = newName.trim().slice(0, 50);
    await db.collection('groups').doc(selectedGroup.id).update({ name: val, updatedAt: Date.now() });
    selectedGroup.name = val;
    document.getElementById('groupInfoName').textContent = val;
    document.getElementById('chatName').textContent = val;
    setChatHandle("");
    renderMyGroups();
    showNotifToast('✓ Group name updated', 'success');
  } catch (e) {
    showNotifToast('Error updating name: ' + e.message, 'error');
  }
}

async function editGroupDesc() {
  if (!selectedGroup) return;
  const isAdmin = selectedGroup.ownerUid === currentUser.uid || (selectedGroup.admins || []).includes(currentUser.uid);
  if (!isAdmin) {
    showNotifToast('Only group admins can edit the description', 'info');
    return;
  }
  const newDesc = await nexaPrompt('Enter group description', { value: selectedGroup.description || '', title: 'Group Description', okLabel: 'Save', maxLength: 200 });
  if (newDesc === null) return;
  try {
    const val = newDesc.trim().slice(0, 300);
    await db.collection('groups').doc(selectedGroup.id).update({ description: val, updatedAt: Date.now() });
    selectedGroup.description = val;
    document.getElementById('groupInfoDesc').textContent = val || 'No description provided';
    showNotifToast('✓ Description updated', 'success');
  } catch (e) {
    showNotifToast('Error updating description: ' + e.message, 'error');
  }
}

async function shareGroupInviteLink() {
  if (!selectedGroup) return;
  let url = '';
  try { url = await getOrCreateGroupInviteLink(); } catch (e) {}
  if (!url) url = nexaJoinUrl('joinGroup', selectedGroup.id);
  await nexaShareInvite(`Join my Nexa group "${selectedGroup.name}":`, selectedGroup.name, url, 'group');
}

async function shareChannelInviteLink() {
  if (!selectedChannel) return;
  let url = '';
  try { url = await getOrCreateChannelInviteLink(); } catch (e) {}
  if (!url) url = nexaJoinUrl('joinChannel', selectedChannel.id);
  await nexaShareInvite(`Follow my Nexa channel "${selectedChannel.name}":`, selectedChannel.name, url, 'channel');
}

// Shared share/copy flow for group + channel invite links.
async function nexaShareInvite(text, title, url, kind) {
  const label = kind === 'channel' ? 'channel' : 'group';
  if (navigator.share) {
    try {
      await navigator.share({ title, text, url });
      showNotifToast(`✓ Shared ${label} invite`, 'success');
      return;
    } catch (e) {
      if (e.name === 'AbortError') return;
    }
  }
  const copyStr = `${text}\n${url}`;
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(copyStr);
      showNotifToast(`✓ ${label === 'channel' ? 'Channel' : 'Group'} invite link copied to clipboard!`, 'success');
      return;
    }
  } catch (e) {}
  showNotifToast('Link: ' + copyStr, 'info');
}

function closeGroupInfo() {
  const modal = document.getElementById('groupInfoModal');
  if (modal) modal.classList.remove('active');
}

async function deleteCurrentGroup() {
  if (!selectedGroup) return;
  const isOwner = selectedGroup.ownerUid === currentUser.uid;
  if (!isOwner) {
    showNotifToast('Only the group creator can delete this group', 'error');
    return;
  }

  const groupName = selectedGroup.name || 'Group';
  if (!await nexaConfirm(`This permanently deletes "${groupName}" and all of its messages. This cannot be undone.`, { title: 'Delete group?', okLabel: 'Delete Group', danger: true })) return;

  try {
    const groupId = selectedGroup.id;
    await db.collection('groups').doc(groupId).delete();
    closeGroupInfo();
    returnToCommunity();
    showNotifToast(`✓ Group "${groupName}" deleted`, 'success');
  } catch (err) {
    showNotifToast('Error deleting group: ' + err.message, 'error');
  }
}

async function toggleGroupOnlyAdminsCanPost(checked) {
  if (!selectedGroup) return;
  try {
    await db.collection('groups').doc(selectedGroup.id).update({
      'settings.onlyAdminsCanPost': checked
    });
    selectedGroup.settings = selectedGroup.settings || {};
    selectedGroup.settings.onlyAdminsCanPost = checked;
    showNotifToast(`✓ Permissions updated`, 'success');
  } catch (err) {
    showNotifToast('Failed to update permission: ' + err.message, 'error');
  }
}

async function leaveCurrentGroup() {
  if (!selectedGroup) return;
  if (!await nexaConfirm(`You'll stop receiving messages from "${selectedGroup.name}".`, { title: 'Leave group?', okLabel: 'Leave', danger: true })) return;

  try {
    const groupId = selectedGroup.id;
    const batch = db.batch();
    const groupRef = db.collection('groups').doc(groupId);
    const memberRef = groupRef.collection('members').doc(currentUser.uid);

    batch.delete(memberRef);
    batch.update(groupRef, {
      memberUids: firebase.firestore.FieldValue.arrayRemove(currentUser.uid),
      membersCount: firebase.firestore.FieldValue.increment(-1)
    });

    await batch.commit();
    closeGroupInfo();
    returnToCommunity();
    showNotifToast('You left the group', 'info');
  } catch (err) {
    showNotifToast('Error leaving group: ' + err.message, 'error');
  }
}

function openAddMemberModal() {
  if (!selectedGroup) return;
  const modal = document.getElementById('addMemberModal');
  if (!modal) return;

  const searchInput = document.getElementById('addMemberSearchInput');
  if (searchInput) searchInput.value = '';

  selectedGroupMemberUids = new Set();
  renderAddMemberContacts('');

  modal.classList.add('active');
}

function renderAddMemberContacts(filterText = '') {
  if (!selectedGroup) return;
  const picker = document.getElementById('addMemberContactsPicker');
  if (!picker) return;

  const currentUids = new Set(selectedGroup.memberUids || []);
  // Only ACCEPTED connections can be added to an existing group.
  let availableContacts = (allUsersData || []).filter(u => !currentUids.has(u.uid) && u.uid !== currentUser?.uid && isConnectedTo(u.uid));
  const q = (filterText || '').toLowerCase().trim();
  if (q) {
    availableContacts = availableContacts.filter(u => (u.displayName || u.name || '').toLowerCase().includes(q));
  }

  if (!availableContacts.length) {
    picker.innerHTML = `<div style="padding:20px;text-align:center;color:var(--text-3);font-size:12px;">${q ? `No connections match "${escapeHtml(q)}"` : 'All your connections are already in this group!'}</div>`;
    return;
  }

  picker.innerHTML = availableContacts.map(u => {
    const checked = selectedGroupMemberUids.has(u.uid);
    return `
      <div class="comm-contact-row" onclick="toggleAddMemberSelect('${u.uid}', this)">
        <input type="checkbox" id="add_chk_${u.uid}" ${checked ? 'checked' : ''} style="pointer-events:none;">
        <img src="${escapeHtml(u.photo || 'https://i.imgur.com/HeIi0wU.png')}" class="comm-contact-av" onerror="this.src='https://i.imgur.com/HeIi0wU.png'">
        <span class="comm-contact-name">${escapeHtml(u.displayName || 'User')}</span>
      </div>
    `;
  }).join('');
}

function filterAddMemberContacts(query) {
  renderAddMemberContacts(query);
}

function closeAddMemberModal() {
  const modal = document.getElementById('addMemberModal');
  if (modal) modal.classList.remove('active');
}

function toggleAddMemberSelect(uid, rowEl) {
  const chk = rowEl.querySelector('input[type="checkbox"]');
  if (selectedGroupMemberUids.has(uid)) {
    selectedGroupMemberUids.delete(uid);
    if (chk) chk.checked = false;
  } else {
    selectedGroupMemberUids.add(uid);
    if (chk) chk.checked = true;
  }
}

async function postGroupSystemMessage(groupId, text) {
  if (!groupId || !text || !currentUser) return;
  try {
    await db.collection('groups').doc(groupId).collection('messages').add({
      senderUid: currentUser.uid,
      senderName: 'System',
      text: String(text),
      isSystem: true,
      createdAt: Date.now()
    });
  } catch (e) {
    console.warn('Could not write group system notice:', e);
  }
}

async function resolveSharedHistoryJoinedAt(groupId, shareLimit) {
  const now = Date.now();
  const oneDayAgo = now - 24 * 60 * 60 * 1000; // Hard 1-day (24h) max
  const limit = Number(shareLimit) || 0;
  if (limit <= 0) return now;
  if (limit >= 9999) return oneDayAgo; // Last 24h max
  try {
    const snap = await db.collection('groups').doc(groupId).collection('messages')
      .orderBy('createdAt', 'desc')
      .limit(limit)
      .get();
    if (snap.empty) return now;
    let oldest = now;
    snap.forEach(d => {
      const t = Number((d.data() || {}).createdAt) || 0;
      if (t && t < oldest) oldest = t;
    });
    return Math.max(oneDayAgo, oldest - 1);
  } catch (e) {
    console.warn('Could not resolve shared group history cutoff:', e);
    return now;
  }
}

async function submitAddMembersToGroup() {
  if (!selectedGroup || !selectedGroupMemberUids.size) {
    closeAddMemberModal();
    return;
  }
  try {
    const groupId = selectedGroup.id;
    const shareChk = document.getElementById('addMemberShareHistoryChk');
    const shareSel = document.getElementById('addMemberHistoryCount');
    const shareLimit = (shareChk && shareChk.checked && shareSel) ? Number(shareSel.value) || 0 : 0;
    const joinedAt = shareLimit ? await resolveSharedHistoryJoinedAt(groupId, shareLimit) : Date.now();

    const batch = db.batch();
    const groupRef = db.collection('groups').doc(groupId);
    const membersColl = groupRef.collection('members');

    selectedGroupMemberUids.forEach(uid => {
      batch.set(membersColl.doc(uid), {
        uid,
        role: 'member',
        joinedAt: joinedAt,
        addedBy: currentUser.uid
      });
      batch.update(groupRef, {
        memberUids: firebase.firestore.FieldValue.arrayUnion(uid),
        membersCount: firebase.firestore.FieldValue.increment(1)
      });
    });

    await batch.commit();
    // Capture before close (closeAddMemberModal does not clear the set, but
    // don't depend on that).
    const addedUids = Array.from(selectedGroupMemberUids).filter(u => u && u !== currentUser.uid);
    closeAddMemberModal();
    if (addedUids.length) {
      sendPushNotification(`👥 ${selectedGroup.name || 'Group'}`, `${nexaMyPushName()} added you to the group`, null, {
        isGroup: true, groupAdded: true, kind: 'group_added', recipientUids: addedUids, chatUid: groupId
      });
    }
    const histNote = shareLimit ? (shareLimit >= 9999 ? ' (with last 24h history)' : ` (with last ${shareLimit} messages, max 24h)`) : '';
    showNotifToast(`✓ Added ${selectedGroupMemberUids.size} member(s)${histNote}`, 'success');
    // Post WhatsApp-style system notice inside the group chat.
    const addedNames = addedUids.map(uid => {
      const u = (allUsersData || []).find(x => x && x.uid === uid);
      return (u && (u.displayName || u.name)) || 'Someone';
    });
    if (addedNames.length) {
      const adminName = (typeof nexaMyPushName === 'function' ? nexaMyPushName() : '') || currentUser.displayName || 'Admin';
      await postGroupSystemMessage(groupId, `${adminName} added ${addedNames.join(', ')}`);
    }
    openGroupInfo();
  } catch (err) {
    showNotifToast('Failed to add members: ' + err.message, 'error');
  }
}

async function openMemberActionsMenu(targetUid, currentRole) {
  if (!selectedGroup) return;
  const targetUser = (allUsersData || []).find(u => u.uid === targetUid) || {};
  const name = targetUser.displayName || 'Member';
  const isTargetAdmin = currentRole === 'admin';

  const action = await nexaPrompt(
    `1. ${isTargetAdmin ? 'Dismiss as Admin' : 'Make Group Admin'}\n2. Remove from Group\n\nEnter 1 or 2`,
    { title: `Manage ${name}`, inputMode: 'numeric', okLabel: 'Continue', maxLength: 2 }
  );

  if (action === '1') {
    try {
      const newRole = isTargetAdmin ? 'member' : 'admin';
      const batch = db.batch();
      const groupRef = db.collection('groups').doc(selectedGroup.id);
      const memberRef = groupRef.collection('members').doc(targetUid);

      batch.update(memberRef, { role: newRole });
      if (newRole === 'admin') {
        batch.update(groupRef, { admins: firebase.firestore.FieldValue.arrayUnion(targetUid) });
      } else {
        batch.update(groupRef, { admins: firebase.firestore.FieldValue.arrayRemove(targetUid) });
      }
      await batch.commit();
      showNotifToast(`✓ Updated role for ${name}`, 'success');
      openGroupInfo();
    } catch (e) {
      showNotifToast('Failed to update role: ' + e.message, 'error');
    }
  } else if (action === '2') {
    if (!await nexaConfirm(`They'll be removed from the group and won't be able to see new messages.`, { title: `Remove ${name}?`, okLabel: 'Remove', danger: true })) return;
    try {
      const batch = db.batch();
      const groupRef = db.collection('groups').doc(selectedGroup.id);
      const memberRef = groupRef.collection('members').doc(targetUid);

      batch.delete(memberRef);
      batch.update(groupRef, {
        memberUids: firebase.firestore.FieldValue.arrayRemove(targetUid),
        admins: firebase.firestore.FieldValue.arrayRemove(targetUid),
        membersCount: firebase.firestore.FieldValue.increment(-1)
      });
      await batch.commit();
      showNotifToast(`✓ Removed ${name}`, 'success');
      openGroupInfo();
    } catch (e) {
      showNotifToast('Failed to remove member: ' + e.message, 'error');
    }
  }
}

async function openAddChannelAdminModal() {
  if (!selectedChannel) return;
  const subs = (selectedChannel.subscriberUids || []).filter(u => u !== currentUser.uid && !(selectedChannel.admins || []).includes(u));
  if (!subs.length) {
    showNotifToast('No eligible subscribers found to promote to admin', 'info');
    return;
  }
  const promptList = subs.map((u, i) => {
    const user = (allUsersData || []).find(usr => usr.uid === u) || {};
    return `${i + 1}. ${user.displayName || 'Subscriber'} (${user.email || u})`;
  }).join('\n');

  const picked = await nexaSelect('Who should become a channel admin?', {
    title: 'Add Channel Admin',
    options: subs.map(u => {
      const user = (allUsersData || []).find(usr => usr.uid === u) || {};
      return { label: `${user.displayName || 'Subscriber'}${user.email ? ' · ' + user.email : ''}`, value: u };
    }),
    searchPlaceholder: 'Search subscribers…'
  });
  if (!picked) return;
  {
    const targetUid = picked;
    try {
      await db.collection('channels').doc(selectedChannel.id).update({
        admins: firebase.firestore.FieldValue.arrayUnion(targetUid)
      });
      selectedChannel.admins = [...(selectedChannel.admins || []), targetUid];
      showNotifToast('✓ Admin added!', 'success');
      openChannelInfo();
    } catch (e) {
      showNotifToast('Failed to add admin: ' + e.message, 'error');
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// CHANNELS IMPLEMENTATION (TELEGRAM + WHATSAPP CHANNELS STYLE)
// ═══════════════════════════════════════════════════════════════════════════

function openCreateChannelModal() {
  closeCommunityCreateMenu();
  const modal = document.getElementById('createChannelModal');
  if (!modal) return;
  document.getElementById('channelNameInput').value = '';
  document.getElementById('channelHandleInput').value = '';
  document.getElementById('channelDescInput').value = '';
  document.getElementById('channelCategorySelect').value = 'General';
  document.getElementById('channelAvatarPreview').innerHTML = '<i data-lucide="camera" style="width:24px;height:24px;"></i>';
  pendingChannelAvatar = null;
  modal.classList.add('active');
  if (window.lucide) lucide.createIcons();
}

function closeCreateChannelModal() {
  const modal = document.getElementById('createChannelModal');
  if (modal) modal.classList.remove('active');
}

function handleChannelAvatarSelected(input) {
  const file = input.files[0];
  if (!file) return;
  if (!file.type.startsWith('image/')) {
    showNotifToast('Please choose an image file', 'error');
    return;
  }
  pendingChannelAvatar = file;
  const preview = document.getElementById('channelAvatarPreview');
  const reader = new FileReader();
  reader.onload = e => {
    preview.innerHTML = `<img src="${e.target.result}" style="width:100%;height:100%;object-fit:cover;border-radius:50%;">`;
  };
  reader.readAsDataURL(file);
}

function sanitizeChannelHandle(input) {
  input.value = input.value.toLowerCase().replace(/[^a-z0-9_]/g, '');
}

async function submitCreateChannel() {
  const name = document.getElementById('channelNameInput').value.trim();
  const rawHandle = document.getElementById('channelHandleInput').value.trim();
  const desc = document.getElementById('channelDescInput').value.trim();
  const category = document.getElementById('channelCategorySelect').value;

  if (!name) { showNotifToast('Please enter channel name', 'error'); return; }
  if (!rawHandle) { showNotifToast('Please enter a unique channel handle', 'error'); return; }

  const handle = '@' + rawHandle.replace(/^@/, '');
  const btn = document.getElementById('btnSubmitCreateChannel');
  btn.disabled = true;
  btn.innerHTML = '<span>Creating…</span>';

  try {
    // Check if handle taken
    const existing = await db.collection('channels').where('handle', '==', handle).get();
    if (!existing.empty) {
      showNotifToast('Handle is already taken. Please pick another.', 'error');
      btn.disabled = false;
      btn.innerHTML = '<span>Create Channel</span>';
      return;
    }

    let avatarUrl = '';
    if (pendingChannelAvatar) {
      showNotifToast('Uploading channel icon…', 'info');
      avatarUrl = await uploadFile(pendingChannelAvatar);
    }

    const chanDoc = {
      name,
      handle,
      description: desc,
      category,
      avatarUrl: avatarUrl || 'https://i.imgur.com/HeIi0wU.png',
      ownerUid: currentUser.uid,
      admins: [currentUser.uid],
      subscribersCount: 1,
      subscriberUids: [currentUser.uid],
      isPublic: true,
      createdAt: Date.now(),
      lastPostTime: Date.now()
    };

    const docRef = await db.collection('channels').add(chanDoc);
    await docRef.collection('subscribers').doc(currentUser.uid).set({
      uid: currentUser.uid,
      joinedAt: Date.now(),
      role: 'owner'
    });

    closeCreateChannelModal();
    showNotifToast('✓ Channel created!', 'success');

    const createdChan = { id: docRef.id, ...chanDoc };
    selectChannelFeed(createdChan);
    // Switch to Channels tab so the new channel appears in the following list
    switchCommunitySubTab('channels');
  } catch (err) {
    showNotifToast('Failed to create channel: ' + err.message, 'error');
    console.error(err);
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<span>Create Channel</span>';
  }
}

// ── Listen to user's subscribed channels ───────────────────────────────────
function listenMyChannels() {
  db.collection('channels')
    .where('subscriberUids', 'array-contains', currentUser.uid)
    .onSnapshot(snap => {
      myChannels = [];
      snap.forEach(doc => {
        myChannels.push({ id: doc.id, ...doc.data() });
      });
      myChannels.sort((a, b) => (b.lastPostTime || 0) - (a.lastPostTime || 0));

      const countBadge = document.getElementById('commFollowingCount');
      if (countBadge) countBadge.textContent = myChannels.length;

      if (activeCommunitySubTab === 'channels') {
        renderChannelsFollowing();
      }
      updateCommunityTabDot();
      _maybeBootCommunity('channels');
      // Auto-reopen the last channel the user was in (first snapshot only).
      maybeReopenLastChannel();
    }, err => {
      console.error('Channels listener error:', err);
      nexaNoteQuotaError(err);
      _maybeBootCommunity('channels');
    });
}

function renderChannelsFollowing() {
  const container = document.getElementById('commChannelsFollowingList');
  if (!container) return;

  if (!myChannels.length) {
    container.innerHTML = `<div class="comm-ws-empty-hint">Channels you create or follow will appear here.</div>`;
    return;
  }

  const seenMap = getCommunitySeen();
  const recentCutoff = Date.now() - 10 * 24 * 3600 * 1000;
  container.innerHTML = myChannels.map(c => {
    const avatar = c.avatarUrl || 'https://i.imgur.com/HeIi0wU.png';
    const activeClass = (selectedChannel && selectedChannel.id === c.id) ? ' active' : '';
    const subs = formatCount(c.subscribersCount || 1);
    const lastTime = c.lastPostTime || 0;
    const hasUnseen = lastTime > (seenMap['c_' + c.id] || 0) && lastTime > recentCutoff;
    const unreadClass = hasUnseen ? ' has-unread' : '';
    const unreadDot = hasUnseen ? `<span class="comm-unread-dot" aria-label="Unread"></span>` : '';

    return `
      <div class="comm-group-item${activeClass}${unreadClass}" onclick="handleSelectChannelItem('${c.id}')">
        <img src="${escapeHtml(avatar)}" class="comm-group-avatar" onerror="this.src='https://i.imgur.com/HeIi0wU.png'">
        <div class="comm-group-info">
          <div class="comm-group-name-row">
            <div class="comm-group-name">${escapeHtml(c.name || 'Channel')}</div>
            <div class="comm-group-time">${escapeHtml(c.category || 'General')}</div>
          </div>
          <div class="comm-group-preview-row">
            <div class="comm-group-preview" style="color:var(--comm-accent-text);font-weight:600;">${escapeHtml(c.handle || '')}</div>
            ${unreadDot}
            <div class="comm-group-members-badge">${subs} subscribers</div>
          </div>
        </div>
      </div>
    `;
  }).join('');

  if (window.lucide) lucide.createIcons();
}

function handleSelectChannelItem(channelId) {
  const chan = myChannels.find(c => c.id === channelId) || discoverChannels.find(c => c.id === channelId);
  if (chan) {
    selectChannelFeed(chan);
    renderChannelsFollowing();
  }
}

// ── Public Discover Channels Directory (one-shot cached fetch) ─────────────
let unsubDiscoverChannels = null;
let _discoverChannelsFetchedAt = 0;
let _discoverChannelsInFlight = false;
function listenDiscoverChannels(force) {
  if (!db || _discoverChannelsInFlight) return;
  if (!force && _discoverChannelsFetchedAt && (Date.now() - _discoverChannelsFetchedAt) < 10 * 60 * 1000 && discoverChannels.length) {
    if (activeCommunitySubTab === 'channels') renderChannelsDiscover();
    return;
  }
  _discoverChannelsInFlight = true;
  db.collection('channels')
    .where('isPublic', '==', true)
    .limit(30)
    .get()
    .then(snap => {
      _discoverChannelsInFlight = false;
      _discoverChannelsFetchedAt = Date.now();
      discoverChannels = [];
      snap.forEach(d => discoverChannels.push({ id: d.id, ...d.data() }));
      discoverChannels.sort((a, b) => (b.subscribersCount || 0) - (a.subscribersCount || 0));
      if (activeCommunitySubTab === 'channels') {
        renderChannelsDiscover();
      }
    })
    .catch(err => {
      _discoverChannelsInFlight = false;
      console.warn('Discover channels fetch error:', err);
      nexaNoteQuotaError(err);
    });
}

function loadDiscoverChannels() {
  listenDiscoverChannels();
}

function filterDiscoverChannels() {
  renderChannelsDiscover();
}

function renderChannelsDiscover() {
  const carousel = document.getElementById('commDiscoverCarousel');
  const listContainer = document.getElementById('commDiscoverList');
  if (!listContainer) return;

  const query = (document.getElementById('commDiscoverSearchInput')?.value || '').toLowerCase().trim();
  let filtered = discoverChannels;

  if (query) {
    filtered = filtered.filter(c => 
      (c.name || '').toLowerCase().includes(query) || 
      (c.handle || '').toLowerCase().includes(query) ||
      (c.description || '').toLowerCase().includes(query)
    );
  }

  // 1. WhatsApp-Style Horizontal Recommended Channels Carousel
  if (carousel) {
    const recommended = discoverChannels.slice(0, 10);
    if (!recommended.length) {
      carousel.innerHTML = '<div style="padding:10px 16px;color:var(--text-3);font-size:12px;">No channels found</div>';
    } else {
      carousel.innerHTML = recommended.map(c => {
        const isSubscribed = (c.subscriberUids || []).includes(currentUser.uid);
        const subs = formatCount(c.subscribersCount || 1);
        const avatar = c.avatarUrl || 'https://i.imgur.com/HeIi0wU.png';

        return `
          <div class="ws-channel-card" onclick="handleSelectChannelItem('${c.id}')">
            <div class="ws-channel-card-avatar-wrap">
              <img src="${escapeHtml(avatar)}" class="ws-channel-card-avatar" onerror="this.src='https://i.imgur.com/HeIi0wU.png'">
              <div class="ws-channel-verified-badge">✓</div>
            </div>
            <div class="ws-channel-card-title">${escapeHtml(c.name)}</div>
            <div class="ws-channel-card-followers">${subs} followers</div>
            <button class="ws-channel-card-btn ${isSubscribed ? 'following' : 'follow'}" onclick="event.stopPropagation(); toggleSubscribeChannel('${c.id}')">
              ${isSubscribed ? 'Following' : 'Follow'}
            </button>
          </div>
        `;
      }).join('');
    }
  }

  // 2. Full Explore More List (WhatsApp Style)
  if (!filtered.length) {
    listContainer.innerHTML = '<div style="text-align:center;padding:40px;color:var(--text-3);font-size:13px;">No channels found matching your search.</div>';
    return;
  }

  listContainer.innerHTML = filtered.map(c => {
    const isSubscribed = (c.subscriberUids || []).includes(currentUser.uid);
    const subs = formatCount(c.subscribersCount || 1);
    const avatar = c.avatarUrl || 'https://i.imgur.com/HeIi0wU.png';

    return `
      <div class="comm-discover-card" onclick="handleSelectChannelItem('${c.id}')">
        <img src="${escapeHtml(avatar)}" class="comm-discover-avatar" onerror="this.src='https://i.imgur.com/HeIi0wU.png'">
        <div class="comm-discover-info">
          <div class="comm-discover-title-row">
            <span class="comm-discover-name">${escapeHtml(c.name)}</span>
            <span class="comm-discover-handle">${escapeHtml(c.handle || '')}</span>
          </div>
          <div class="comm-discover-subline">
            <span>👥 ${subs} followers</span>
          </div>
        </div>
        <button class="comm-sub-btn ${isSubscribed ? 'following' : 'follow'}" onclick="event.stopPropagation(); toggleSubscribeChannel('${c.id}')">
          ${isSubscribed ? 'Following' : '+ Follow'}
        </button>
      </div>
    `;
  }).join('');

  if (window.lucide) lucide.createIcons();
}

async function _resolveChannelData(channelId) {
  // Prefer live subscription docs; fall back to discover cache
  const cached = myChannels.find(c => c.id === channelId) || discoverChannels.find(c => c.id === channelId);
  if (cached && cached.subscriberUids && cached.name) return cached;
  try {
    const snap = await db.collection('channels').doc(channelId).get();
    if (snap.exists) return { id: snap.id, ...snap.data() };
  } catch (e) {}
  return cached || null;
}

async function resolveChannelForInvite(channelId) {
  const chan = await _resolveChannelData(channelId);
  if (!chan) { showNotifToast('Channel not found', 'error'); return; }
  selectChannelFeed(chan);
  switchTab('community');
  switchCommunitySubTab('channels');
}

async function resolveGroupForInvite(groupId, groupName) {
  const _joinerUid = currentUser?.uid;
  let group = myGroups.find(g => g.id === groupId);
  if (!group) { try {
    const snap = await db.collection('groups').doc(groupId).get();
    if (snap.exists) group = { id: snap.id, ...snap.data() };
  } catch (e) {} }
  if (!group && groupName) group = { id: groupId, name: groupName };
  if (!group) { showNotifToast('Group not found', 'error'); return; }
  const isMember = (group.memberUids || []).includes(_joinerUid)
    || group.ownerUid === _joinerUid
    || (group.createdBy === _joinerUid);
  // Already a member? Jump straight in (and never bump membersCount).
  if (isMember) {
    showNotifToast(`✓ You're already in "${group.name}" — opening…`, 'info');
    switchTab('community');
    switchCommunitySubTab('groups');
    selectGroupChat(group);
    return;
  }
// Not a member — the invite link / in-chat Follow/Join card must add them first.
  const myName = document.getElementById('myName')?.textContent || currentUser.displayName || 'Member';
  try {
    await db.collection('groups').doc(group.id).collection('members').doc(_joinerUid).set({
      uid: currentUser.uid,
      displayName: myName,
      photo: currentUser.photoURL || 'https://i.imgur.com/HeIi0wU.png',
      role: 'member',
      joinedAt: Date.now()
    });
    await db.collection('groups').doc(group.id).update({
      memberUids: firebase.firestore.FieldValue.arrayUnion(currentUser.uid),
      membersCount: firebase.firestore.FieldValue.increment(1)
    });
    group.memberUids = [...(group.memberUids || []), currentUser.uid];
    group.membersCount = (group.membersCount || 0) + 1;
    showNotifToast(`✓ Joined "${group.name}"!`, 'success');
    switchTab('community');
    switchCommunitySubTab('groups');
    selectGroupChat(group);
  } catch (err) {
    showNotifToast('Failed to join group: ' + err.message, 'error');
  }
}

// Is the signed-in user already in this group? Answered from the live
// `myGroups` snapshot (the same source that fills the Community tab), so the
// card reflects membership without an extra read per message render.
function amIGroupMember(groupId) {
  if (!groupId) return false;
  return (myGroups || []).some(g => g.id === groupId);
}

// Same question for a channel, answered from `myChannels`.
function amIChannelFollower(channelId) {
  if (!channelId) return false;
  return (myChannels || []).some(c => c.id === channelId);
}

// Build a clickable in-chat invite card for group/channel invites
function buildInviteCardHTML(msg) {
  const inv = msg.invite || {};
  if (!inv || !inv.kind) return '';
  // Base64-encode the name so apostrophes/quotes in a group name can't break
  // out of the inline onclick JS string.
  const nameB64 = typeof btoa === 'function' ? btoa(unescape(encodeURIComponent(inv.name || ''))).replace(/=+$/, '') : encodeURIComponent(inv.name || '');
  if (inv.kind === 'group') {
    const joined = amIGroupMember(inv.id);
    const sub = joined
      ? '✓ You’re already in this group'
      : escapeHtml(inv.description || 'Join the group conversation');
    const cta = joined
      ? `<button class="nexa-invite-cta is-member" onclick="resolveGroupInviteWithName('${inv.id}', '${nameB64}')">Open</button>`
      : `<button class="nexa-invite-cta" onclick="resolveGroupInviteWithName('${inv.id}', '${nameB64}')">Join</button>`;
    return `<div class="nexa-invite-card${joined ? ' is-member' : ''}" data-kind="group">
      <div class="nexa-invite-icon">👥</div>
      <div class="nexa-invite-body">
        <div class="nexa-invite-title">${escapeHtml(inv.name || 'Group Invite')}</div>
        <div class="nexa-invite-sub${joined ? ' is-member' : ''}">${sub}</div>
      </div>
      ${cta}
    </div>`;
  }
  if (inv.kind === 'channel') {
    const following = amIChannelFollower(inv.id);
    const sub = following
      ? '✓ You’re already following this channel'
      : escapeHtml(inv.description || 'Follow the channel to get updates');
    const cta = following
      ? `<button class="nexa-invite-cta is-member" onclick="resolveChannelFromInvite('${inv.id}')">Open</button>`
      : `<button class="nexa-invite-cta" onclick="resolveChannelFromInvite('${inv.id}')">Follow</button>`;
    return `<div class="nexa-invite-card${following ? ' is-member' : ''}" data-kind="channel">
      <div class="nexa-invite-icon">📢</div>
      <div class="nexa-invite-body">
        <div class="nexa-invite-title">${escapeHtml(inv.name || 'Channel Invite')}</div>
        <div class="nexa-invite-sub${following ? ' is-member' : ''}">${sub}</div>
      </div>
      ${cta}
    </div>`;
  }
  return '';
}

// Safely decode the base64 group name (see buildInviteCardHTML) and resolve.
function resolveGroupInviteWithName(groupId, nameB64) {
  let name = '';
  try {
    name = nameB64 && typeof atob === 'function'
      ? decodeURIComponent(escape(atob(nameB64)))
      : decodeURIComponent(nameB64 || '');
  } catch (e) { name = ''; }
  resolveGroupFromInvite(groupId, name);
}

// Entry points for invite card buttons (exposed to inline onclick)
async function resolveChannelFromInvite(channelId) {
  const chan = await _resolveChannelData(channelId);
  if (!chan) { showNotifToast('Channel not found or no longer exists', 'error'); return; }
  const isSubscribed = (chan.subscriberUids || []).includes(currentUser.uid);
  if (!isSubscribed) {
    try {
      await db.collection('channels').doc(channelId).collection('subscribers').doc(currentUser.uid).set({
        uid: currentUser.uid,
        joinedAt: Date.now()
      });
      await db.collection('channels').doc(channelId).update({
        subscriberUids: firebase.firestore.FieldValue.arrayUnion(currentUser.uid),
        subscribersCount: firebase.firestore.FieldValue.increment(1)
      });
      chan.subscriberUids = [...(chan.subscriberUids || []), currentUser.uid];
      chan.subscribersCount = (chan.subscribersCount || 0) + 1;
      showNotifToast(`✓ Following "${chan.name}"!`, 'success');
    } catch (err) {
      showNotifToast('Failed to follow: ' + err.message, 'error');
      return;
    }
  }
  // Kick any stale myChannels/discover entries so the Following list is current
  // without waiting for the slow onSnapshot round-trip.
  if (!myChannels.some(c => c.id === channelId)) myChannels.push({ ...chan });
  discoverChannels = discoverChannels.map(c => c.id === channelId ? { ...c, subscriberUids: chan.subscriberUids, subscribersCount: chan.subscribersCount } : c);
  renderChannelsDiscover();
  renderChannelsFollowing();
  selectChannelFeed(chan);
  switchTab('community');
  switchCommunitySubTab('channels');
}

async function resolveGroupFromInvite(groupId, groupName) {
  await resolveGroupForInvite(groupId, groupName);
}

// Send a group invite as a chat message to a 1:1 contact
async function sendGroupInviteToChat(contactUid) {
  if (!selectedGroup || !contactUid) return;
  if (!isConnectedTo(contactUid)) { showNotifToast('You can only invite your connections', 'error'); return; }
  const me = document.getElementById('myName')?.textContent || currentUser.displayName || 'Nexa User';
  const inv = {
    kind: 'group',
    id: selectedGroup.id,
    name: selectedGroup.name,
    description: selectedGroup.description || `Join "${selectedGroup.name}" on Nexa`
  };
  try {
    const groupInviteMsg = {
      from: currentUser.uid,
      to: contactUid,
      text: `🔗 ${me} invited you to join the group "${inv.name}"`,
      messageId: "m_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8),
      invite: inv,
      createdAt: Date.now(),
      read: false
    };
    await db.collection('chats').add(groupInviteMsg);
    notifyPeerOfMessage(groupInviteMsg);
    showNotifToast(`✓ Group invite sent`, 'success');
  } catch (err) {
    showNotifToast('Invite failed: ' + err.message, 'error');
  }
}

// Send a channel invite as a chat message to a 1:1 contact
async function sendChannelInviteToChat(contactUid) {
  if (!selectedChannel || !contactUid) return;
  if (!isConnectedTo(contactUid)) { showNotifToast('You can only invite your connections', 'error'); return; }
  const me = document.getElementById('myName')?.textContent || currentUser.displayName || 'Nexa User';
  const inv = {
    kind: 'channel',
    id: selectedChannel.id,
    name: selectedChannel.name,
    description: selectedChannel.description || `Follow "${selectedChannel.name}" on Nexa`
  };
  try {
    const channelInviteMsg = {
      from: currentUser.uid,
      to: contactUid,
      text: `📢 ${me} invited you to follow the channel "${inv.name}"`,
      messageId: "m_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8),
      invite: inv,
      createdAt: Date.now(),
      read: false
    };
    await db.collection('chats').add(channelInviteMsg);
    notifyPeerOfMessage(channelInviteMsg);
    showNotifToast(`✓ Channel invite sent`, 'success');
  } catch (err) {
    showNotifToast('Invite failed: ' + err.message, 'error');
  }
}

async function toggleSubscribeChannel(channelId) {
  let chan = discoverChannels.find(c => c.id === channelId) || myChannels.find(c => c.id === channelId);
  // Read the freshest server state so a stale cached subscriberUids array
  // (e.g. the Discover snapshot loaded before another device followed) can't
  // cause a "Follow" press to actually unsubscribe (or vice versa).
  try {
    const fresh = await db.collection('channels').doc(channelId).get();
    if (fresh.exists) chan = { id: fresh.id, ...fresh.data() };
  } catch (e) {}
  if (!chan) {
    showNotifToast('Channel not found or no longer exists', 'error');
    return;
  }

  const isSubscribed = (chan.subscriberUids || []).includes(currentUser.uid);
  try {
    const chanRef = db.collection('channels').doc(channelId);
    const subRef = chanRef.collection('subscribers').doc(currentUser.uid);

    if (isSubscribed) {
      await subRef.delete();
      await chanRef.update({
        subscriberUids: firebase.firestore.FieldValue.arrayRemove(currentUser.uid),
        subscribersCount: firebase.firestore.FieldValue.increment(-1)
      });
      chan.subscriberUids = (chan.subscriberUids || []).filter(u => u !== currentUser.uid);
      chan.subscribersCount = Math.max(0, (chan.subscribersCount || 1) - 1);
      showNotifToast('Unsubscribed from ' + chan.name, 'info');
    } else {
      await subRef.set({
        uid: currentUser.uid,
        joinedAt: Date.now()
      });
      await chanRef.update({
        subscriberUids: firebase.firestore.FieldValue.arrayUnion(currentUser.uid),
        subscribersCount: firebase.firestore.FieldValue.increment(1)
      });
      chan.subscriberUids = [...(chan.subscriberUids || []), currentUser.uid];
      chan.subscribersCount = (chan.subscribersCount || 0) + 1;
      showNotifToast('✓ Subscribed to ' + chan.name, 'success');
    }

    // Reflect the new state immediately in the local caches (the Discover
    // onSnapshot holds a stale array, so without this a Follow tap "does
    // nothing" — the button and Following list only update on the next reload).
    discoverChannels = discoverChannels.map(c => c.id === channelId ? { ...c, subscriberUids: chan.subscriberUids, subscribersCount: chan.subscribersCount } : c);
    const existingIdx = myChannels.findIndex(c => c.id === channelId);
    if (isSubscribed) {
      if (existingIdx > -1) myChannels.splice(existingIdx, 1);
    } else {
      if (existingIdx > -1) {
        myChannels[existingIdx] = { ...myChannels[existingIdx], ...chan };
      } else {
        myChannels.push({ ...chan });
      }
    }
    renderChannelsDiscover();
    renderChannelsFollowing();
    if (selectedChannel && selectedChannel.id === channelId) {
      selectedChannel = { ...selectedChannel, subscriberUids: chan.subscriberUids, subscribersCount: chan.subscribersCount };
      const statusEl = document.getElementById('status');
      if (statusEl) statusEl.textContent = `${formatCount(chan.subscribersCount || 0)} subscribers • ${chan.handle || ''}`;
    }
  } catch (err) {
    showNotifToast('Subscription error: ' + err.message, 'error');
  }
}

// ── Select and Open Channel Broadcast Feed ─────────────────────────────────
function flushAllPendingPostReactions() {
  const pending = [..._postReactionTimers.keys()];
  for (const postId of pending) {
    const timer = _postReactionTimers.get(postId);
    if (timer) clearTimeout(timer);
    _postReactionTimers.delete(postId);
    flushPostReaction(postId);
  }
}

function selectChannelFeed(channel) {
  // Persist any debounced reaction writes before leaving this channel feed.
  flushAllPendingPostReactions();
  markCommunitySeen('c_' + channel.id);
  updateCommunityTabDot();
  if (unsubMessagesA) { unsubMessagesA(); unsubMessagesA = null; }
  if (unsubMessagesB) { unsubMessagesB(); unsubMessagesB = null; }
  if (unsubTyping) { unsubTyping(); unsubTyping = null; }
  if (unsubGroupTyping) { unsubGroupTyping(); unsubGroupTyping = null; }
  if (unsubChatPresence) { unsubChatPresence(); unsubChatPresence = null; }
  if (unsubGroupMessages) { unsubGroupMessages(); unsubGroupMessages = null; }
  if (unsubChannelPosts) { unsubChannelPosts(); unsubChannelPosts = null; }

  currentChatMode = 'channel';
  selectedChannel = channel;
  selectedGroup = null;
  syncTabToOpenConversation('channel');
  selectedUser = null;
  syncDesktopIdle();
  // A pin belongs to the channel it came from; leaving must not carry it over.
  window._nexaPinnedPost = null;
  // Remember this channel so it auto-reopens on the next app open.
  setLastOpenChannel(channel.id);

  // Header configuration: strictly hide call buttons
  const voiceBtn = document.getElementById('headerVoiceCallBtn');
  const videoBtn = document.getElementById('headerVideoCallBtn');
  const infoBtn = document.getElementById('headerInfoBtn');

  if (voiceBtn) voiceBtn.style.display = 'none';
  if (videoBtn) videoBtn.style.display = 'none';
  if (infoBtn) infoBtn.style.display = 'flex';
  updatePollButtonVisibility();

  document.getElementById('chatName').textContent = channel.name || 'Channel';
  setChatHandle("");
  document.getElementById('chatPic').src = channel.avatarUrl || 'https://i.imgur.com/HeIi0wU.png';
  document.getElementById('chatStatusDot').style.display = 'none';
  document.getElementById('status').textContent = `${formatCount(channel.subscribersCount || 1)} subscribers • ${channel.handle || ''}`;

  // Broadcast-only input bar logic
  const isAdmin = (channel.admins || []).includes(currentUser.uid) || channel.ownerUid === currentUser.uid;
  const inputArea = document.querySelector('.input-area');
  let noticeEl = document.getElementById('commBroadcastNotice');

  if (isAdmin) {
    if (inputArea) inputArea.style.display = 'flex';
    if (noticeEl) noticeEl.style.display = 'none';
    const ta = document.getElementById('text');
    if (ta) ta.placeholder = 'Broadcast an announcement to subscribers…';
  } else {
    if (inputArea) inputArea.style.display = 'none';
    if (!noticeEl) {
      noticeEl = document.createElement('div');
      noticeEl.id = 'commBroadcastNotice';
      noticeEl.className = 'comm-broadcast-notice';
      inputArea.parentNode.insertBefore(noticeEl, inputArea);
    }
    noticeEl.innerHTML = '📢 <span>This channel is broadcast-only. You can comment on individual posts.</span>';
    noticeEl.style.display = 'block';
  }

  // Mobile drawer
  if (window.innerWidth <= 768) {
    const app = document.getElementById('app');
    if (app) app.classList.add('chat-open-mobile');
    document.body.classList.add('chat-open-mobile');
    const bNav = document.getElementById('mobileBottomNav');
    if (bNav) bNav.classList.add('hidden');
  }

  // Live listener for channel document updates (settings, subscriber count, avatar, admins)
  if (unsubChannelDoc) { unsubChannelDoc(); unsubChannelDoc = null; }
  unsubChannelDoc = db.collection('channels').doc(channel.id).onSnapshot(docSnap => {
    if (!docSnap.exists) return;
    selectedChannel = { id: docSnap.id, ...docSnap.data() };
    document.getElementById('chatName').textContent = selectedChannel.name || 'Channel';
    document.getElementById('chatPic').src = selectedChannel.avatarUrl || 'https://i.imgur.com/HeIi0wU.png';
    document.getElementById('status').textContent = `${formatCount(selectedChannel.subscribersCount || 1)} subscribers • ${selectedChannel.handle || ''}`;

    // Sync pinned announcement banner for channel
    syncCommPinnedBanner();

    // If the comments setting flips, re-render posts so the user comment button/appears-disappears live
    const prevCommentsAllowed = window._nexaPrevChannelCommentsAllowed;
    const nowCommentsAllowed = (selectedChannel.settings && selectedChannel.settings.allowComments) !== false;
    if (prevCommentsAllowed !== undefined && prevCommentsAllowed !== nowCommentsAllowed) {
      const cachedPosts = window._nexaChannelPostsCache;
      if (Array.isArray(cachedPosts) && cachedPosts.length) renderChannelPostsList(cachedPosts);
    }
    window._nexaPrevChannelCommentsAllowed = nowCommentsAllowed;

    // Update input area if admin status changed
    const nowAdmin = (selectedChannel.admins || []).includes(currentUser.uid) || selectedChannel.ownerUid === currentUser.uid;
    if (nowAdmin) {
      if (inputArea) inputArea.style.display = 'flex';
      if (noticeEl) noticeEl.style.display = 'none';
    } else {
      if (inputArea) inputArea.style.display = 'none';
      if (noticeEl) noticeEl.style.display = 'block';
    }
  }, err => console.warn('Channel doc sync error:', err));

  loadChannelPosts(channel.id);
  if (window.lucide) lucide.createIcons();
}

/* A shared post can be older than the newest 40 the live listener loads, so a
   ?post= deep link to it would otherwise land on a channel that looks like it
   never contained the post. The deep link fetches that single post and parks it
   here; the posts snapshot unshifts it into the rendered list (flagged, with a
   banner) until the user switches channel. */
function pinChannelPost(post) {
  window._nexaPinnedPost = (post && post.id) ? post : null;
}

function loadChannelPosts(channelId) {
  if (unsubChannelPosts) unsubChannelPosts();
  const box = document.getElementById('messages');

  // Instant open: paint the channel's cached newest posts immediately (same
  // approach as 1:1 chat and groups). A fresh open must still ALWAYS
  // full-render its first snapshot — the reactions-only fast path below
  // compares against _nexaChannelPostsCache, and the initial cache paint must
  // not seed that with the (possibly stale) localStorage copy or a first
  // snapshot could short-circuit to a no-op. Reset it here, then paint.
  window._nexaChannelPostsCache = null;
  window._nexaChannelPostsChannelId = channelId;

  const cachedPosts = loadCommMsgCache('channel', channelId);
  const pinnedPost = window._nexaPinnedPost;
  const paintPosts = (pinnedPost && pinnedPost.id && !cachedPosts.some(p => p.id === pinnedPost.id))
    ? [Object.assign({}, pinnedPost, { _pinned: true })].concat(cachedPosts)
    : cachedPosts;
  if (paintPosts.length) {
    renderChannelPostsList(paintPosts);
  } else if (box) {
    box.innerHTML = '<div style="text-align:center;padding:30px;color:var(--text-3);">Loading broadcast posts…</div>';
  }

  unsubChannelPosts = db.collection('channels').doc(channelId).collection('posts')
    .orderBy('createdAt', 'desc')
    .limit(40)
    .onSnapshot(snap => {
      // Ignore a slow snapshot from a channel we've since navigated away from.
      if (window._nexaChannelPostsChannelId !== channelId) return;
      const posts = [];
      snap.forEach(doc => {
        posts.push({ id: doc.id, ...doc.data() });
      });
      posts.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
      const pin = window._nexaPinnedPost;
      if (pin && pin.id && !posts.some(p => p.id === pin.id)) {
        posts.unshift(Object.assign({}, pin, { _pinned: true }));
      }
      const prev = window._nexaChannelPostsCache || [];
      // Reactions-only delta? Patch just the pill strips in place instead of
      // re-rendering the whole list (no scroll jump, and recordPostView isn't
      // re-fired for every post). Full render only when content/comments/views
      // actually change.
      let reactionsOnly = posts.length > 0 && prev.length === posts.length;
      if (reactionsOnly) {
        for (let i = 0; i < posts.length; i++) {
          const a = prev.find(p => p.id === posts[i].id);
          if (!a) { reactionsOnly = false; break; }
          const keys = new Set([...Object.keys(a), ...Object.keys(posts[i])]);
          for (const k of keys) {
            if (k === 'reactions') continue;
            const va = a[k];
            const vb = posts[i][k];
            const same = va === vb || (typeof va === 'object' && va !== null && JSON.stringify(va) === JSON.stringify(vb));
            if (!same) { reactionsOnly = false; break; }
          }
          if (!reactionsOnly) break;
        }
      }
      window._nexaChannelPostsCache = posts;
      if (reactionsOnly) {
        for (const p of posts) {
          const prevP = prev.find(x => x.id === p.id);
          if (prevP && JSON.stringify(prevP.reactions || {}) !== JSON.stringify(p.reactions || {})) {
            patchChannelPostReactions(p.id, p.reactions || {});
          }
        }
        return;
      }
      renderChannelPostsList(posts);
    }, err => {
      console.error('Channel posts error:', err);
      nexaNoteQuotaError(err);
    });
}

function renderChannelPostsList(posts) {
  const box = document.getElementById('messages');
  if (!box) return;

  // Persist for the next instant-open (mirrors the 1:1/group cache). The
  // pinned shared post is stripped first: it is injected per deep link, so
  // caching it would resurrect the "Showing the shared post" banner on a later
  // open that never asked for it.
  if (selectedChannel && selectedChannel.id) {
    const cacheable = (posts || []).filter(p => p && !p._pinned);
    if (cacheable.length) saveCommMsgCache('channel', selectedChannel.id, cacheable);
    else clearCommMsgCache('channel', selectedChannel.id);
  }

  if (!posts.length) {
    box.innerHTML = `
      <div class="empty-chat">
        <div class="empty-chat-icon">📢</div>
        <div style="font-size: 16px; font-weight: 600; margin-bottom: 6px;">${escapeHtml(selectedChannel?.name || 'Channel')}</div>
        <div style="font-size: 13px; color: var(--text-3);">No posts have been broadcast yet. Stay tuned for announcements!</div>
      </div>
    `;
    return;
  }

  box.innerHTML = '';
  if (posts.some(p => p && p._pinned)) {
    box.insertAdjacentHTML('beforeend', `
      <div class="channel-pinned-note">
        <span>Showing the shared post</span>
        <button type="button" onclick="clearPinnedChannelPost()">Back to latest</button>
      </div>`);
  }
  posts.forEach(post => {
    // A pinned post was already counted when it was first posted; re-rendering
    // the feed must not add another view impression for it.
    if (!post._pinned) recordPostView(post);

    // A media post stores the author's caption in `caption` (the media composer
    // writes it there, same field 1:1 and group messages use); text posts store it
    // in `text`. Reading only `text` silently dropped every channel caption.
    const bodyText = post.text || post.caption || '';

    const wrap = document.createElement('div');
    wrap.className = 'channel-post-wrap';

    let mediaHtml = '';
    if (post.type === 'poll' && post.pollOptions) {
      mediaHtml = buildPollHTML(post.id, post);
    } else if (post.image) {
      mediaHtml = `<div class="channel-post-media" onclick="viewImg('${jsStr(safeMediaUrl(post.image))}')"><img src="${safeMediaUrl(post.image)}" loading="lazy"></div>`;
    } else if (post.video) {
      mediaHtml = `<div class="channel-post-media media-video-poster" onclick="viewVideo('${jsStr(safeMediaUrl(post.video))}')"><video src="${safeMediaUrl(post.video)}" preload="metadata" muted playsinline></video><div class="media-play-overlay"><svg viewBox="0 0 24 24" width="22" height="22" fill="#fff" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg></div></div>`;
    } else if (post.fileUrl) {
      // Same download-first card 1:1 and group chats use. Channels had no file
      // branch at all, so a document broadcast rendered as an empty post.
      const fUrl = safeMediaUrl(post.fileUrl);
      const fname = escapeHtml(post.fileName || "Attachment");
      const fsize = post.fileSize ? formatFileSize(post.fileSize) : "";
      const ficon = fileIconFor(post.fileName || "");
      const isAudioFile = /\.(mp3|wav|ogg|m4a|aac|flac|opus|webm)$/i.test(post.fileName || "");
      if (fUrl) {
        mediaHtml = `<a class="file-attach${isAudioFile ? " file-attach-audio" : ""}" href="${fUrl}" target="_blank" rel="noopener noreferrer" download="${fname}" data-media-url="${fUrl}" data-media-name="${fname}"${isAudioFile ? ' data-media-audio="1"' : ""}>
          <div class="file-attach-icon">${ficon}</div>
          <div class="file-attach-info">
            <div class="file-attach-name">${fname}</div>
            ${fsize ? `<div class="file-attach-size">${fsize}</div>` : ""}
          </div>
          <div class="file-attach-open">⤓</div>
        </a>`;
      }
    } else if (post.audio) {
      // Use the SAME modern voice-note player as 1:1 and group chats (glassy
      // waveform pill with gradient play button + speed control) instead of a
      // stock <audio controls> element. duration is in ms (same field the
      // other chat modes use); pass fromMe=false so the player uses the
      // neutral/incoming styling, which fits a broadcast post.
      //
      // NOTE: mediaHtml becomes part of a template STRING (wrap.innerHTML),
      // so we cannot embed a live DOM node here — outerHTML would strip all
      // the player's DOM event listeners (play/seek/speed) and it would be
      // dead on arrival. Instead we emit a placeholder and mount the real
      // node AFTER box.appendChild(wrap) below.
      mediaHtml = `<div class="channel-post-audio" data-vn-for="${post.id}" style="min-height: 46px;"></div>`;
    }

    const isChannelAdmin = selectedChannel && (selectedChannel.ownerUid === currentUser.uid || (selectedChannel.admins || []).includes(currentUser.uid));
    const commentsAllowedForAll = (selectedChannel.settings && selectedChannel.settings.allowComments) !== false;
    const commentsOnThisPost = (post.commentsEnabled !== false) && commentsAllowedForAll;

    // Viewer count (👁️) is admin-only — regular subscribers shouldn't see
    // how many people viewed a broadcast post.
    const uniqueViews = (post.viewsUids && Array.isArray(post.viewsUids) && post.viewsUids.length) ? post.viewsUids.length : (post.viewsCount || 1);
    const views = formatCount(uniqueViews);
    const commentsCount = post.commentsCount || 0;
    const timeStr = post.createdAt ? new Date(post.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';

    const replyQuote = post.postReplyToComment;
    let replyQuoteHtml = '';
    if (replyQuote) {
      replyQuoteHtml = `
        <div class="channel-post-reply-quote">
          <div style="flex: 1; min-width: 0;">
            <div class="reply-quote-name"><i data-lucide="corner-down-right" style="width: 11px; height: 11px; vertical-align: middle; margin-right: 4px;"></i>${escapeHtml(replyQuote.authorName || 'User')}</div>
            <div class="reply-quote-text">${linkify(replyQuote.commentText || '')}</div>
          </div>
        </div>
      `;
    }

    wrap.innerHTML = `
      <div class="channel-post-card" id="post_${post.id}">
        <div class="channel-post-header">
          <div class="channel-post-author-box">
            <span class="channel-post-author-name">${escapeHtml(post.authorName || selectedChannel.name)}</span>
          </div>
          <div style="display: flex; align-items: center; gap: 8px;">
            <span class="channel-post-time">${timeStr}</span>
            ${isChannelAdmin ? `
              <button class="comm-icon-btn-xs" onclick="pinChannelPost('${post.id}')" title="Pin / Unpin post" style="opacity: 0.65;">
                <i data-lucide="pin" style="width: 12px; height: 12px;"></i>
              </button>
              <button class="comm-icon-btn-xs" onclick="openPostCommentsToggle('${post.id}')" title="Comments on/off for this post" style="opacity: 0.65;"><i data-lucide="message-circle" style="width: 12px; height: 12px;"></i></button>
              <button class="comm-icon-btn-xs" onclick="deleteChannelPost('${post.id}')" title="Delete this post" style="opacity: 0.65;"><i data-lucide="trash-2" style="width: 12px; height: 12px;"></i></button>
            ` : ''}
          </div>
        </div>
        ${replyQuoteHtml}
        ${post.forwarded ? `<div class="forwarded-label" style="margin-bottom: 6px;"><i data-lucide="forward" style="width: 12px; height: 12px;"></i> Forwarded</div>` : ''}
        ${mediaHtml}
        ${bodyText ? `<div class="channel-post-text">${formatMessageText(bodyText)}</div>` : ''}
        ${bodyText ? maybeTranslationStrip(post.id, bodyText, post.authorUid === currentUser.uid) : ''}
        <div class="channel-post-footer">
          ${isChannelAdmin ? `
          <div class="channel-post-views">
            <i data-lucide="eye" style="width:13px;height:13px;"></i>
            <span>${views}</span>
          </div>
          ` : '<div></div>'}
          <div class="channel-post-actions">
            <div class="channel-reaction-pills" id="reactPills_${post.id}">${buildChannelReactionPillsHTML(post)}</div>
            <div style="position: relative; display: inline-flex;">
              <button class="channel-reaction-pill" onclick="toggleChannelQuickReactMenu('${post.id}')" title="React with emoji">
                <i data-lucide="smile-plus" style="width:13px;height:13px;"></i>
              </button>
              <div class="channel-quick-react-popup" id="quickReact_${post.id}">
                <button class="qr-emoji-btn" onclick="toggleChannelPostReaction('${post.id}', '❤️')">❤️</button>
                <button class="qr-emoji-btn" onclick="toggleChannelPostReaction('${post.id}', '👍')">👍</button>
                <button class="qr-emoji-btn" onclick="toggleChannelPostReaction('${post.id}', '🔥')">🔥</button>
                <button class="qr-emoji-btn" onclick="toggleChannelPostReaction('${post.id}', '👏')">👏</button>
                <button class="qr-emoji-btn" onclick="toggleChannelPostReaction('${post.id}', '😂')">😂</button>
                <button class="qr-emoji-btn" onclick="toggleChannelPostReaction('${post.id}', '😮')">😮</button>
              </div>
            </div>
            ${isChannelAdmin ? `
              <button class="channel-comments-btn" onclick="openChannelComments('${post.id}')" title="Discussion Comments">
                <i data-lucide="message-circle" style="width:13px;height:13px;"></i>
                <span>${commentsCount} Comments</span>
              </button>
            ` : commentsOnThisPost ? `
              <button class="channel-reaction-pill user-comment-btn" onclick="toggleUserChannelComment('${post.id}')" title="Comment on this post">
                <i data-lucide="message-circle" style="width:13px;height:13px;"></i>
                <span>Comment</span>
              </button>
            ` : ''
            }
            <button class="channel-reaction-pill" onclick="shareChannelPost('${post.id}')" title="Forward / Share Post">
              <i data-lucide="share-2" style="width:12px;height:12px;"></i>
              <span>Share</span>
            </button>
          </div>
        </div>
        ${!isChannelAdmin && commentsOnThisPost ? `
        <div class="channel-user-comment-box" id="userCommentBox_${post.id}" style="display:none;">
          <textarea id="userCommentInput_${post.id}" class="user-comment-input" rows="1" maxlength="1000" placeholder="Write a comment…" onkeydown="handleUserCommentKey(event, '${post.id}')"></textarea>
          <button class="comments-send-btn" onclick="submitUserChannelComment('${post.id}')" title="Send"><i data-lucide="send" style="width: 16px; height: 16px;"></i></button>
        </div>
        ` : ''
        }
      </div>
    `;
    box.appendChild(wrap);

    // Mount live voice-note players into their placeholders (outerHTML above
    // could not carry DOM listeners, so the node must be attached here).
    if (post.audio) {
      const slot = wrap.querySelector('[data-vn-for="' + post.id + '"]');
      if (slot) {
        slot.appendChild(renderVoiceNotePlayer(post.id, post.audio, post.duration || 0, false));
      }
    }

    // Stamp the detected source/target so the async patch can name them.
    const tStrip = wrap.querySelector('[data-translation-for="' + post.id + '"]');
    if (tStrip) {
      const tText = post.text || post.caption || '';
      const tSrc = detectLang(tText);
      tStrip.setAttribute('data-source-lang', tSrc || '');
      tStrip.setAttribute('data-target-lang', getUserLang());
      if (tStrip.getAttribute('data-translated') === '0' && getAutoTranslate()) {
        requestTranslation(post.id, tText, getUserLang(), tSrc);
      }
    }
  });

  scrollMessagesToBottom();
  if (window.lucide) lucide.createIcons();
}

// Drop the pinned older post and show the channel's normal newest-first feed.
function clearPinnedChannelPost() {
  window._nexaPinnedPost = null;
  const posts = (window._nexaChannelPostsCache || []).filter(p => !p._pinned);
  window._nexaChannelPostsCache = posts;
  renderChannelPostsList(posts);
  scrollChatToBottom();
}

async function deleteChannelPost(postId) {
  if (!selectedChannel || !postId) return;
  const isAdmin = (selectedChannel.admins || []).includes(currentUser.uid) || selectedChannel.ownerUid === currentUser.uid;
  if (!isAdmin) {
    showNotifToast('Only channel admins can delete posts', 'error');
    return;
  }
  if (!await nexaConfirm('This broadcast post will be permanently removed. This cannot be undone.', { title: 'Delete post?', okLabel: 'Delete', danger: true })) return;
  try {
    await db.collection('channels').doc(selectedChannel.id).collection('posts').doc(postId).delete();
    const cachedPosts = window._nexaChannelPostsCache || [];
    window._nexaChannelPostsCache = cachedPosts.filter(p => p.id !== postId);
    showNotifToast('✓ Post deleted', 'success');
    const remaining = cachedPosts.filter(p => p.id !== postId);
    if (remaining.length) renderChannelPostsList(remaining);
  } catch (err) {
    showNotifToast('Failed to delete post: ' + err.message, 'error');
  }
}

async function recordPostView(post) {
  if (!selectedChannel || !currentUser || !post || !post.id) return;
  const postId = post.id;
  const uids = post.viewsUids || [];
  if (uids.includes(currentUser.uid)) return;

  const key = `nexa_view_${selectedChannel.id}_${postId}_${currentUser.uid}`;
  if (sessionStorage.getItem(key)) return;
  sessionStorage.setItem(key, '1');

  try {
    await db.collection('channels').doc(selectedChannel.id).collection('posts').doc(postId).update({
      viewsUids: firebase.firestore.FieldValue.arrayUnion(currentUser.uid),
      viewsCount: firebase.firestore.FieldValue.increment(1)
    });
  } catch (e) {
    console.warn('recordPostView error:', e);
  }
}

/* Channel posts share the POST itself, not the channel invite.
   The invite link previewed as the CHANNEL card, so a shared post arrived as
   "follow this channel" with no trace of which post was meant. The backend's
   /s/post/<channelId>_<postId> page resolves the post, renders a post-shaped
   card (the post's own words, its media, the channel as a chip) and deep-links
   back to it with ?post=.
   Firestore auto-ids are [A-Za-z0-9]{20} with no underscore, so joining the two
   with "_" is unambiguous — the resolver splits on the first one. */
function channelPostShareToken(channelId, postId) {
  return String(channelId) + '_' + String(postId);
}

function channelPostShareUrl(channelId, postId) {
  if (!channelId || !postId) return '';
  return nexaSharePageUrl('post', channelPostShareToken(channelId, postId));
}

/** One-line description of a post for share sheets / clipboard text. */
function channelPostShareSnippet(post) {
  if (!post) return '';
  const t = String(post.text || '').trim();
  if (post.type === 'poll' && post.pollQuestion) return '📊 ' + String(post.pollQuestion);
  if (t) return t;
  if (post.image) return '📷 Photo';
  if (post.video) return '🎥 Video';
  if (post.audio) return '🎤 Voice note';
  if (post.fileUrl) return '📎 ' + (post.fileName || 'Document');
  return 'Channel post';
}

async function shareChannelPost(postId) {
  if (!selectedChannel) return;
  const card = document.getElementById(`post_${postId}`);
  const cached = (window._nexaChannelPostsCache || []).find(p => p && p.id === postId);
  const cardText = card ? (card.querySelector('.channel-post-text')?.textContent || '').trim() : '';
  const snippet = channelPostShareSnippet(cached) || cardText;

  let url = channelPostShareUrl(selectedChannel.id, postId);
  if (!url) {
    try { url = await getOrCreateChannelInviteLink(); } catch (e) {}
  }
  if (!url) url = nexaJoinUrl('joinChannel', selectedChannel.id);
  const shareData = {
    title: `${selectedChannel.name} on Nexa`,
    text: `"${snippet}" — via ${selectedChannel.name}`,
    url
  };

  if (navigator.share) {
    try {
      await navigator.share(shareData);
      showNotifToast('✓ Shared broadcast post', 'success');
      return;
    } catch (e) {
      if (e.name === 'AbortError') return;
    }
  }

  // Fallback to clipboard
  const copyStr = `${shareData.text}\n${shareData.url}`;
  if (navigator.clipboard) {
    await navigator.clipboard.writeText(copyStr);
    showNotifToast('✓ Post text copied to clipboard to share!', 'success');
  } else {
    showNotifToast('Sharing not supported on this browser', 'info');
  }
}

async function sendChannelPost() {
  if (!selectedChannel) return;
  const ta = document.getElementById('text');
  const text = ta.value.trim();
  if (!text) return;
  ta.value = '';
  autoGrowComposer(ta);
  toggleActionButtons();

  await sendChannelPostWithExtras({ text });
}

async function sendChannelPostWithExtras(extras) {
  if (!selectedChannel) return;
  try {
    const authorName = document.getElementById('myName').textContent || currentUser.displayName || selectedChannel.name;
    const postPayload = {
      authorUid: currentUser.uid,
      authorName,
      createdAt: Date.now(),
      viewsUids: [currentUser.uid],
      viewsCount: 1,
      commentsCount: 0,
      reactions: {},
      ...extras
    };

    const docRef = await db.collection('channels').doc(selectedChannel.id).collection('posts').add(postPayload);
    sessionStorage.setItem(`nexa_view_${selectedChannel.id}_${docRef.id}_${currentUser.uid}`, '1');

    await db.collection('channels').doc(selectedChannel.id).update({
      lastPostTime: Date.now()
    });
  } catch (err) {
    showNotifToast('Failed to broadcast: ' + err.message, 'error');
  }
}

function toggleChannelQuickReactMenu(postId) {
  const popup = document.getElementById(`quickReact_${postId}`);
  if (!popup) return;
  const isShown = popup.classList.contains('active');
  document.querySelectorAll('.channel-quick-react-popup.active').forEach(p => p.classList.remove('active'));
  if (!isShown) {
    popup.classList.add('active');
    const dismissHandler = (e) => {
      if (!popup.contains(e.target)) {
        popup.classList.remove('active');
        document.removeEventListener('click', dismissHandler);
      }
    };
    setTimeout(() => document.addEventListener('click', dismissHandler), 10);
  }
}

// Build just the channel post reaction pill strip (counts + "me" highlight).
// Kept standalone so a reaction can patch ONLY the pills in place instead of
// re-rendering the whole post list (which also re-fires recordPostView tour).
function buildChannelReactionPillsHTML(post) {
  if (!post) return "";
  const rMap = post.reactions || {};
  const myUid = currentUser ? currentUser.uid : '';
  return Object.keys(rMap).map(em => {
    const val = rMap[em];
    const count = Array.isArray(val) ? val.length : (typeof val === 'number' ? val : 0);
    const hasReacted = Array.isArray(val) && myUid && val.includes(myUid);
    if (count <= 0) return '';
    return `<button class="channel-reaction-pill ${hasReacted ? 'me-reacted' : ''}" onclick="toggleChannelPostReaction('${post.id}', '${em}')"><span>${em}</span> <span>${count}</span></button>`;
  }).join('');
}

// Swap the pill strip for one post in place (instant feedback, no scroll jump).
function patchChannelPostReactions(postId, reactions) {
  const host = document.getElementById(`reactPills_${postId}`);
  if (!host) return;
  host.innerHTML = buildChannelReactionPillsHTML({ id: postId, reactions: reactions || {} });
}

// Per-post debounced reaction persistence. The DOM gets patched instantly on
// tap; the Firestore write is coalesced (one transaction per post after a short
// idle window) so rapidly tapping several emoji on one post doesn't trigger a
// read-modify-write transaction per tap.
const _pendingPostReactRevs = new Map(); // postId -> "1"/"2"... per-call revision
const _postReactionTimers = new Map();   // postId -> timeout id
function postReactionRevision(postId) {
  const cur = (_pendingPostReactRevs.get(postId) || 0) + 1;
  _pendingPostReactRevs.set(postId, cur);
  return cur;
}
function schedulePostReactionFlush(postId) {
  if (_postReactionTimers.has(postId)) clearTimeout(_postReactionTimers.get(postId));
  const timer = setTimeout(() => {
    _postReactionTimers.delete(postId);
    flushPostReaction(postId);
  }, 300);
  _postReactionTimers.set(postId, timer);
}
async function flushPostReaction(postId) {
  if (!selectedChannel || !currentUser) return;
  try {
    const myUid = currentUser.uid;
    const postRef = db.collection('channels').doc(selectedChannel.id).collection('posts').doc(postId);
    await db.runTransaction(async (transaction) => {
      const postDoc = await transaction.get(postRef);
      if (!postDoc.exists) return;
      const serverReactions = (postDoc.data() || {}).reactions || {};
      // Our local intent for each emoji (aggregated during the debounce window).
      const cached = (window._nexaChannelPostsCache || []).find(p => p.id === postId);
      const localReactions = (cached && cached.reactions) || {};

      // Merge on the transaction's fresh server read so a concurrent reaction
      // by another user survives: base each emoji list on the server's, then
      // add/remove ONLY our uid to match what we tapped locally.
      const allEmojis = new Set([...Object.keys(serverReactions), ...Object.keys(localReactions)]);
      const final = {};
      for (const em of allEmojis) {
        // Legacy numeric-count format ("❤️": 3) — treat as empty list; the
        // current-app writes always use uid arrays, and the array migration
        // has been in place across releases.
        const rawBase = serverReactions[em];
        let baseList = Array.isArray(rawBase) ? [...rawBase] : [];
        const wantMine = Array.isArray(localReactions[em]) && localReactions[em].includes(myUid);
        const hasMine = baseList.includes(myUid);
        if (wantMine && !hasMine) baseList.push(myUid);
        else if (!wantMine && hasMine) baseList.splice(baseList.indexOf(myUid), 1);
        if (baseList.length) final[em] = baseList;
      }
      transaction.update(postRef, { reactions: final });
    });
  } catch (e) {
    console.error('Flush reaction error:', e);
  }
}

function toggleChannelPostReaction(postId, emoji) {
  if (!selectedChannel || !currentUser) return;
  const popup = document.getElementById(`quickReact_${postId}`);
  if (popup) popup.classList.remove('active');

  // Optimistic local patch so the tap reflects instantly on this device;
  // the debounced flush (and subsequent snapshot) reconcile on the server.
  const cachedIdx = (window._nexaChannelPostsCache || []).findIndex(p => p.id === postId);
  if (cachedIdx > -1) {
    const post = window._nexaChannelPostsCache[cachedIdx];
    const cur = { ...(post.reactions || {}) };
    const emojiList = cur[emoji] && Array.isArray(cur[emoji]) ? [...cur[emoji]] : [];
    const idx = emojiList.indexOf(currentUser.uid);
    if (idx > -1) {
      emojiList.splice(idx, 1);
    } else {
      emojiList.push(currentUser.uid);
    }
    if (emojiList.length) {
      cur[emoji] = emojiList;
    } else {
      delete cur[emoji];
    }
    post.reactions = cur;
    patchChannelPostReactions(postId, cur);
  }

  postReactionRevision(postId);
  schedulePostReactionFlush(postId);
}

// ── Channel Post Discussion Comments Drawer ────────────────────────────────

// Lightweight comment composer for regular (non-admin) subscribers. Users
// can drop a comment on a post but the full discussion drawer is admin-only.
let activeUserCommentPostId = null;

function toggleUserChannelComment(postId) {
  if (!selectedChannel || !currentUser) return;
  const postMeta = (window._nexaChannelPostsCache || []).find(p => p.id === postId);
  const commentsOnThisPost = ((selectedChannel.settings && selectedChannel.settings.allowComments) !== false) && (postMeta ? postMeta.commentsEnabled !== false : true);
  if (!commentsOnThisPost) {
    showNotifToast('Comments are disabled on this post', 'error');
    return;
  }
  const box = document.getElementById(`userCommentBox_${postId}`);
  if (!box) return;

  // Keep only one inline composer open at a time
  if (activeUserCommentPostId && activeUserCommentPostId !== postId) {

    const prev = document.getElementById(`userCommentBox_${activeUserCommentPostId}`);
    if (prev) prev.style.display = 'none';
  }

  if (box.style.display === 'none') {
    box.style.display = 'flex';
    activeUserCommentPostId = postId;
    const ta = document.getElementById(`userCommentInput_${postId}`);
    if (ta) { ta.focus(); ta.placeholder = 'Write a comment…'; }
  } else {
    box.style.display = 'none';
    if (activeUserCommentPostId === postId) activeUserCommentPostId = null;
  }
}

function handleUserCommentKey(e, postId) {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    submitUserChannelComment(postId);
  }
}

async function submitUserChannelComment(postId) {
  if (!selectedChannel || !currentUser) return;
  if (activeUserCommentPostId) {
    const prev = document.getElementById(`userCommentBox_${activeUserCommentPostId}`);
    if (prev) prev.style.display = 'none';
  }

  const ta = document.getElementById(`userCommentInput_${postId}`);
  const text = ta ? ta.value.trim() : '';
  if (!text) return;
  ta.value = '';

  try {
    const postRef = db.collection('channels').doc(selectedChannel.id).collection('posts').doc(postId);
    const postSnap = await postRef.get();
    const postOwner = postSnap.exists ? postSnap.data().authorUid : null;

    await postRef.collection('comments').add({
      authorUid: currentUser.uid,
      authorName: document.getElementById('myName').textContent || currentUser.displayName || 'Subscriber',
      authorAvatar: currentUser.photoURL || 'https://i.imgur.com/HeIi0wU.png',
      text,
      createdAt: Date.now()
    });

    await postRef.update({
      commentsCount: firebase.firestore.FieldValue.increment(1)
    });

    showNotifToast('✓ Comment posted', 'success');
  } catch (err) {
    showNotifToast('Failed to post comment: ' + err.message, 'error');
  }
}

let pendingChannelCommentReply = null; // { commentId, authorName, commentText, postId }

function openChannelComments(postId) {
  if (!selectedChannel) return;
  const isOwner = selectedChannel.ownerUid === currentUser.uid;
  const isAdmin = isOwner || (selectedChannel.admins || []).includes(currentUser.uid);
  if (!isAdmin) {
    showNotifToast('Discussion comments are accessible to channel admins only', 'info');
    return;
  }

  activeCommentPostId = postId;
  cancelChannelCommentReply();
  const drawer = document.getElementById('channelCommentsDrawer');
  if (!drawer) return;

  const postEl = document.getElementById(`post_${postId}`);
  const postText = postEl ? postEl.querySelector('.channel-post-text')?.textContent || 'Discussion' : 'Discussion';
  document.getElementById('commentsOriginalPostSnippet').textContent = postText;

  const commentsAllowed = selectedChannel.settings?.allowComments !== false;
  const postMeta = (window._nexaChannelPostsCache || []).find(p => p.id === activeCommentPostId);
  const commentsOnThisPost = commentsAllowed && (postMeta ? postMeta.commentsEnabled !== false : true);

  // Toggle input bar or notice depending on channel setting
  const inputBar = drawer.querySelector('.comments-input-bar');
  let disabledNotice = document.getElementById('channelCommentsDisabledNotice');
  if (!commentsOnThisPost && !isAdmin) {
    if (inputBar) inputBar.style.display = 'none';
    if (!disabledNotice) {
      disabledNotice = document.createElement('div');
      disabledNotice.id = 'channelCommentsDisabledNotice';
      disabledNotice.className = 'comm-broadcast-notice';
      disabledNotice.style.cssText = 'padding: 14px; text-align: center; color: var(--text-3); font-size: 12.5px; border-top: 1px solid var(--border-dk);';
      drawer.appendChild(disabledNotice);
    }
    disabledNotice.innerHTML = '🔒 <span>Comments are disabled by the channel admin.</span>';
    disabledNotice.style.display = 'block';
  } else {
    if (inputBar) inputBar.style.display = 'flex';
    if (disabledNotice) disabledNotice.style.display = 'none';
  }

  loadChannelComments(postId);
  drawer.classList.add('open');
  if (window.lucide) lucide.createIcons();
}

function closeChannelComments() {
  if (unsubChannelComments) { unsubChannelComments(); unsubChannelComments = null; }
  activeCommentPostId = null;
  cancelChannelCommentReply();
  const drawer = document.getElementById('channelCommentsDrawer');
  if (drawer) drawer.classList.remove('open');
}

function prepareChannelCommentReply(commentId, authorName, commentText, authorUid) {
  pendingChannelCommentReply = {
    commentId,
    authorName,
    commentText,
    authorUid,
    postId: activeCommentPostId
  };
  const bar = document.getElementById('channelCommentReplyBar');
  if (bar) {
    const titleEl = document.getElementById('channelCommentReplyTitle');
    const snippetEl = document.getElementById('channelCommentReplySnippet');
    if (titleEl) titleEl.textContent = `Reply to ${authorName} in channel`;
    if (snippetEl) snippetEl.textContent = commentText;
    bar.style.display = 'flex';
  }
  const input = document.getElementById('channelCommentInput');
  if (input) {
    input.focus();
    input.placeholder = `Reply to ${authorName} and broadcast to channel…`;
  }
  if (window.lucide) lucide.createIcons();
}

function cancelChannelCommentReply() {
  pendingChannelCommentReply = null;
  const bar = document.getElementById('channelCommentReplyBar');
  if (bar) bar.style.display = 'none';
  const input = document.getElementById('channelCommentInput');
  if (input) input.placeholder = 'Write a comment…';
}

function loadChannelComments(postId) {
  if (unsubChannelComments) unsubChannelComments();
  const list = document.getElementById('channelCommentsList');
  if (list) list.innerHTML = '<div style="color:var(--text-3);text-align:center;padding:20px;">Loading comments…</div>';

  unsubChannelComments = db.collection('channels').doc(selectedChannel.id).collection('posts').doc(postId).collection('comments')
    .orderBy('createdAt', 'asc')
    .onSnapshot(snap => {
      const comments = [];
      snap.forEach(d => comments.push({ id: d.id, ...d.data() }));
      renderChannelComments(comments);
    }, err => console.error(err));
}

function renderChannelComments(comments) {
  const list = document.getElementById('channelCommentsList');
  if (!list) return;

  if (!comments.length) {
    list.innerHTML = '<div class="comments-empty">No comments yet. Start the conversation!</div>';
    return;
  }

  const isOwner = selectedChannel.ownerUid === currentUser.uid;
  const isAdmin = isOwner || (selectedChannel.admins || []).includes(currentUser.uid);

  list.innerHTML = comments.map(c => {
    const avatar = c.authorAvatar || 'https://i.imgur.com/HeIi0wU.png';
    const timeStr = c.createdAt ? new Date(c.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
    const canDelete = c.authorUid === currentUser.uid || isAdmin;

    let deleteBtn = '';
    if (canDelete) {
      deleteBtn = `
        <button class="comm-icon-btn-xs" style="opacity: 0.6;" onclick="deleteChannelComment('${safeId(c.id)}')" title="Delete comment">
          <i data-lucide="trash" style="width: 12px; height: 12px; color: var(--danger);"></i>
        </button>
      `;
    }

    let replyBtn = '';
    if (isAdmin) {
      const safeAuthor = jsStr(c.authorName || 'User');
      const rawText = jsStr((c.text || '').replace(/\r?\n/g, ' '));
      replyBtn = `
        <button class="comm-icon-btn-xs" style="color: var(--primary);" onclick="prepareChannelCommentReply('${safeId(c.id)}', '${safeAuthor}', '${rawText}', '${safeId(c.authorUid)}')" title="Reply to Channel (WhatsApp style)">
          <i data-lucide="corner-up-left" style="width: 13px; height: 13px;"></i>
          <span style="font-size: 11px; margin-left: 3px; font-weight: 600;">Reply to Channel</span>
        </button>
      `;
    }

    return `
      <div class="comment-card" id="comment_${c.id}">
        <img src="${escapeHtml(avatar)}" class="comment-avatar" onerror="this.src='https://i.imgur.com/HeIi0wU.png'">
        <div class="comment-body">
          <div class="comment-author-row">
            <span class="comment-author-name">${escapeHtml(c.authorName || 'User')}</span>
            <span class="comment-time">${timeStr}</span>
            <div style="margin-left: auto; display: flex; align-items: center; gap: 6px;">
              ${replyBtn}
              ${deleteBtn}
            </div>
          </div>
          <div class="comment-text">${formatMessageText(c.text || '')}</div>
        </div>
      </div>
    `;
  }).join('');

  list.scrollTop = list.scrollHeight;
  if (window.lucide) lucide.createIcons();
}

async function deleteChannelComment(commentId) {
  if (!selectedChannel || !activeCommentPostId) return;
  if (!await nexaConfirm('This comment will be permanently removed.', { title: 'Delete comment?', okLabel: 'Delete', danger: true })) return;
  try {
    const postRef = db.collection('channels').doc(selectedChannel.id).collection('posts').doc(activeCommentPostId);
    await postRef.collection('comments').doc(commentId).delete();
    await postRef.update({
      commentsCount: firebase.firestore.FieldValue.increment(-1)
    });
    showNotifToast('✓ Comment deleted', 'info');
  } catch (e) {
    showNotifToast('Failed to delete comment: ' + e.message, 'error');
  }
}

function handleCommentInputKey(e) {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    submitChannelComment();
  }
}

async function submitChannelComment() {
  if (!selectedChannel || !activeCommentPostId) return;
  const isOwner = selectedChannel.ownerUid === currentUser.uid;
  const isAdmin = isOwner || (selectedChannel.admins || []).includes(currentUser.uid);
  const commentsAllowed = selectedChannel.settings?.allowComments !== false;
  const postMeta = (window._nexaChannelPostsCache || []).find(p => p.id === activeCommentPostId);
  const commentsOnThisPost = commentsAllowed && (postMeta ? postMeta.commentsEnabled !== false : true);

  if (!commentsOnThisPost && !isAdmin) {
    showNotifToast('Comments are disabled on this post', 'error');
    return;
  }

  const input = document.getElementById('channelCommentInput');
  const text = input.value.trim();
  if (!text) return;
  input.value = '';

  const replyContext = pendingChannelCommentReply;
  cancelChannelCommentReply();

  try {
    const postRef = db.collection('channels').doc(selectedChannel.id).collection('posts').doc(activeCommentPostId);
    await postRef.collection('comments').add({
      authorUid: currentUser.uid,
      authorName: document.getElementById('myName').textContent || currentUser.displayName || 'Subscriber',
      authorAvatar: currentUser.photoURL || 'https://i.imgur.com/HeIi0wU.png',
      text,
      createdAt: Date.now()
    });

    await postRef.update({
      commentsCount: firebase.firestore.FieldValue.increment(1)
    });

    // If admin replied to a follower's comment, broadcast to the main channel feed (WhatsApp style)
    if (replyContext && isAdmin) {
      // Channel posts do NOT notify subscribers; only the person being replied
      // to is told (that is the one channel notification we send).
      if (replyContext.authorUid && replyContext.authorUid !== currentUser.uid) {
        sendPushNotification(
          `${selectedChannel.name || 'Channel'} · Reply`,
          text,
          replyContext.authorUid,
          { chatUid: selectedChannel.id, kind: 'comment' }
        );
      }
      await sendChannelPostWithExtras({
        text,
        postReplyToComment: {
          commentId: replyContext.commentId,
          authorName: replyContext.authorName,
          commentText: replyContext.commentText,
          parentPostId: replyContext.postId
        }
      });
      showNotifToast('✓ Replied to channel broadcast!', 'success');
    }
  } catch (err) {
    showNotifToast('Failed to comment: ' + err.message, 'error');
  }
}

// ── Channel Info & Management Modal ────────────────────────────────────────
function openChannelInfo() {
  if (!selectedChannel) return;
  const modal = document.getElementById('channelInfoModal');
  if (!modal) return;

  document.getElementById('channelInfoAvatar').src = selectedChannel.avatarUrl || 'https://i.imgur.com/HeIi0wU.png';
  document.getElementById('channelInfoName').textContent = selectedChannel.name || 'Channel';
  document.getElementById('channelInfoHandle').textContent = selectedChannel.handle || '';
  document.getElementById('channelInfoMeta').textContent = `${formatCount(selectedChannel.subscribersCount || 1)} subscribers • ${selectedChannel.category || 'General'}`;
  document.getElementById('channelInfoDesc').textContent = selectedChannel.description || 'No description';

  const isOwner = selectedChannel.ownerUid === currentUser.uid;
  const isAdmin = isOwner || (selectedChannel.admins || []).includes(currentUser.uid);

  // Edit avatar and metadata visibility for admins/owners — settle BEFORE
  // showing the modal so zero reflow/jump happens during open.
  const avatarBadge = document.getElementById('channelAvatarEditBadge');
  if (avatarBadge) avatarBadge.style.display = isAdmin ? 'flex' : 'none';

  const editNameBtn = document.getElementById('channelEditNameBtn');
  if (editNameBtn) editNameBtn.style.display = isAdmin ? 'inline-flex' : 'none';

  const editDescBtn = document.getElementById('channelEditDescBtn');
  if (editDescBtn) editDescBtn.style.display = isAdmin ? 'inline-flex' : 'none';

  const adminSec = document.getElementById('channelAdminSection');
  if (adminSec) adminSec.style.display = isOwner ? 'block' : 'none';

  // Channel settings (e.g. comments toggle)
  const settingsSec = document.getElementById('channelSettingsSection');
  if (settingsSec) settingsSec.style.display = isAdmin ? 'block' : 'none';

  const commentsToggle = document.getElementById('channelCommentsToggle');
  if (commentsToggle) {
    const commentsAllowed = selectedChannel.settings?.allowComments !== false;
    commentsToggle.checked = commentsAllowed;
  }

  const perPostCommentsSection = document.getElementById('channelPerPostCommentsSection');
  const perPostCommentsToggle = document.getElementById('channelPerPostCommentsToggle');
  const perPostCommentsStatus = document.getElementById('channelPerPostCommentsStatus');
  if (perPostCommentsSection && perPostCommentsToggle && activeCommentPostId) {
    const cachedPost = (window._nexaChannelPostsCache || []).find(p => p.id === activeCommentPostId);
    const postCommentsEnabled = cachedPost ? (cachedPost.commentsEnabled !== false) : true;
    perPostCommentsSection.style.display = 'block';
    perPostCommentsToggle.checked = postCommentsEnabled;
    if (perPostCommentsStatus) perPostCommentsStatus.textContent = postCommentsEnabled ? 'Subscribers can comment on this post' : 'Comments are off for this post';
  } else if (perPostCommentsSection) {
    perPostCommentsSection.style.display = 'none';
  }
  const isSubscribed = (selectedChannel.subscriberUids || []).includes(currentUser.uid);
  const subBtn = document.getElementById('channelSubToggleBtn');
  if (subBtn) {
    subBtn.innerHTML = isSubscribed ? '<i data-lucide="bell-off" style="width:16px;height:16px;"></i> Unsubscribe' : '<i data-lucide="bell" style="width:16px;height:16px;"></i> Subscribe';
    subBtn.className = isSubscribed ? 'comm-btn-danger' : 'comm-action-btn-sm';
  }

  // Owner delete button
  const deleteBtn = document.getElementById('channelDeleteBtn');
  if (deleteBtn) deleteBtn.style.display = isOwner ? 'inline-flex' : 'none';

  // Render channel admins list
  const adminsList = document.getElementById('channelAdminsList');
  if (adminsList) {
    const adminUids = selectedChannel.admins || [selectedChannel.ownerUid];
    adminsList.innerHTML = adminUids.map(uid => {
      const uData = (allUsersData || []).find(u => u.uid === uid) || {};
      const name = uid === currentUser.uid ? 'You' : escapeHtml(uData.displayName || 'Admin');
      const photo = uData.photo || 'https://i.imgur.com/HeIi0wU.png';
      const isCreator = uid === selectedChannel.ownerUid;
      const roleText = isCreator ? 'Owner' : 'Admin';

      let dismissBtn = '';
      if (isOwner && !isCreator && uid !== currentUser.uid) {
        dismissBtn = `
          <button class="comm-icon-btn-xs" onclick="dismissChannelAdmin('${uid}')" title="Dismiss as admin" style="margin-left:auto;">
            <i data-lucide="user-x" style="width:13px;height:13px;color:var(--danger);"></i>
          </button>
        `;
      }

      return `
        <div class="comm-member-row">
          <img src="${escapeHtml(photo)}" class="comm-member-av" onerror="this.src='https://i.imgur.com/HeIi0wU.png'">
          <div class="comm-member-name">${name}</div>
          <div class="comm-role-chip ${isCreator ? 'owner' : 'admin'}">${roleText}</div>
          ${dismissBtn}
        </div>
      `;
    }).join('');
  }

  if (window.lucide) {
    try { lucide.createIcons({ root: modal }); } catch (e) { lucide.createIcons(); }
  }
  modal.classList.add('active');

  // Load WhatsApp-style Shared Media
  loadChannelSharedMedia();
}

async function dismissChannelAdmin(targetUid) {
  if (!selectedChannel) return;
  const isOwner = selectedChannel.ownerUid === currentUser.uid;
  if (!isOwner) return;
  if (!await nexaConfirm("They'll lose admin privileges in this channel.", { title: 'Dismiss as admin?', okLabel: 'Dismiss', danger: true })) return;

  try {
    await db.collection('channels').doc(selectedChannel.id).update({
      admins: firebase.firestore.FieldValue.arrayRemove(targetUid)
    });
    selectedChannel.admins = (selectedChannel.admins || []).filter(u => u !== targetUid);
    showNotifToast('✓ Admin dismissed', 'info');
    openChannelInfo();
  } catch (e) {
    showNotifToast('Failed to dismiss admin: ' + e.message, 'error');
  }
}

async function toggleChannelCommentsSetting(allow) {
  if (!selectedChannel) return;
  const isOwner = selectedChannel.ownerUid === currentUser.uid;
  const isAdmin = isOwner || (selectedChannel.admins || []).includes(currentUser.uid);
  if (!isAdmin) {
    showNotifToast('Only channel admins can change this setting', 'error');
    return;
  }
  try {
    await db.collection('channels').doc(selectedChannel.id).update({
      'settings.allowComments': allow,
      updatedAt: Date.now()
    });
    selectedChannel.settings = selectedChannel.settings || {};
    selectedChannel.settings.allowComments = allow;
    showNotifToast(`✓ Comments ${allow ? 'enabled' : 'disabled'} for this channel`, 'success');
  } catch (err) {
    showNotifToast('Failed to update setting: ' + err.message, 'error');
  }
}

async function toggleChannelPostCommentsSetting(allow) {
  if (!selectedChannel || !activeCommentPostId) return;
  const isOwner = selectedChannel.ownerUid === currentUser.uid;
  const isAdmin = isOwner || (selectedChannel.admins || []).includes(currentUser.uid);
  if (!isAdmin) {
    showNotifToast('Only channel admins can change this setting', 'error');
    return;
  }
  try {
    await db.collection('channels').doc(selectedChannel.id).collection('posts').doc(activeCommentPostId).update({
      commentsEnabled: allow,
      updatedAt: Date.now()
    });
    const cache = window._nexaChannelPostsCache || [];
    window._nexaChannelPostsCache = cache.map(p => p.id === activeCommentPostId ? { ...p, commentsEnabled: allow, updatedAt: Date.now() } : p);
    if (document.getElementById('messages')) renderChannelPostsList(window._nexaChannelPostsCache || []);
    showNotifToast(`✓ Comments ${allow ? 'enabled' : 'disabled'} for this post`, 'success');
  } catch (err) {
    showNotifToast('Failed to update setting: ' + err.message, 'error');
  }
}
let postCommentsTogglePostId = null;
function openPostCommentsToggle(postId) {
  postCommentsTogglePostId = postId;
  activeCommentPostId = postId;
  const cached = (window._nexaChannelPostsCache || []).find(p => p.id === postId);
  const cb = document.getElementById('postCommentsToggleCheck');
  const modal = document.getElementById('postCommentsToggleModal');
  if (cb) cb.checked = cached ? cached.commentsEnabled !== false : true;
  if (modal) modal.classList.add('active');
  if (window.lucide) lucide.createIcons();
}
function closePostCommentsToggle() {
  const modal = document.getElementById('postCommentsToggleModal');
  if (modal) modal.classList.remove('active');
}
async function savePostCommentsToggle() {
  const cb = document.getElementById('postCommentsToggleCheck');
  // Use the post this modal was opened for, not the shared activeCommentPostId
  // (which the admin comments drawer can clobber while the modal is open).
  const postId = postCommentsTogglePostId || activeCommentPostId;
  if (!cb || !postId) return;
  // Preserve the captured post id for the settings write.
  activeCommentPostId = postId;
  closePostCommentsToggle();
  await toggleChannelPostCommentsSetting(cb.checked);
}
function triggerChangeChannelAvatar() {
  if (!selectedChannel) return;
  const isOwner = selectedChannel.ownerUid === currentUser.uid;
  const isAdmin = isOwner || (selectedChannel.admins || []).includes(currentUser.uid);
  if (!isAdmin) {
    showNotifToast('Only channel admins can change the channel icon', 'info');
    return;
  }
  const input = document.getElementById('channelChangeAvatarInput');
  if (input) input.click();
}

async function handleUpdateChannelAvatar(input) {
  const file = input.files[0];
  if (!file || !selectedChannel) return;
  if (!file.type.startsWith('image/')) {
    showNotifToast('Please choose an image file', 'error');
    return;
  }
  try {
    showNotifToast('Uploading channel icon…', 'info');
    const url = await uploadFile(file);
    if (!url) throw new Error('Upload failed');
    await db.collection('channels').doc(selectedChannel.id).update({ avatarUrl: url, updatedAt: Date.now() });
    selectedChannel.avatarUrl = url;
    document.getElementById('channelInfoAvatar').src = url;
    document.getElementById('chatPic').src = url;
    showNotifToast('✓ Channel icon updated!', 'success');
  } catch (e) {
    showNotifToast('Failed to update icon: ' + e.message, 'error');
  }
}

async function editChannelName() {
  if (!selectedChannel) return;
  const isOwner = selectedChannel.ownerUid === currentUser.uid;
  const isAdmin = isOwner || (selectedChannel.admins || []).includes(currentUser.uid);
  if (!isAdmin) {
    showNotifToast('Only channel admins can edit the name', 'info');
    return;
  }
  const newName = await nexaPrompt('Enter new channel name', { value: selectedChannel.name || '', title: 'Channel Name', okLabel: 'Save', maxLength: 60 });
  if (!newName || !newName.trim() || newName.trim() === selectedChannel.name) return;
  try {
    const val = newName.trim().slice(0, 50);
    await db.collection('channels').doc(selectedChannel.id).update({ name: val, updatedAt: Date.now() });
    selectedChannel.name = val;
    document.getElementById('channelInfoName').textContent = val;
    document.getElementById('chatName').textContent = val;
    setChatHandle("");
    showNotifToast('✓ Channel name updated', 'success');
  } catch (e) {
    showNotifToast('Error updating name: ' + e.message, 'error');
  }
}

async function editChannelDesc() {
  if (!selectedChannel) return;
  const isOwner = selectedChannel.ownerUid === currentUser.uid;
  const isAdmin = isOwner || (selectedChannel.admins || []).includes(currentUser.uid);
  if (!isAdmin) {
    showNotifToast('Only channel admins can edit description', 'info');
    return;
  }
  const newDesc = await nexaPrompt('Enter channel description', { value: selectedChannel.description || '', title: 'Channel Description', okLabel: 'Save', maxLength: 200 });
  if (newDesc === null) return;
  try {
    const val = newDesc.trim().slice(0, 300);
    await db.collection('channels').doc(selectedChannel.id).update({ description: val, updatedAt: Date.now() });
    selectedChannel.description = val;
    document.getElementById('channelInfoDesc').textContent = val || 'No description';
    showNotifToast('✓ Description updated', 'success');
  } catch (e) {
    showNotifToast('Error updating description: ' + e.message, 'error');
  }
}

function closeChannelInfo() {
  const modal = document.getElementById('channelInfoModal');
  if (modal) modal.classList.remove('active');
}

async function deleteCurrentChannel() {
  if (!selectedChannel) return;
  const isOwner = selectedChannel.ownerUid === currentUser.uid;
  if (!isOwner) {
    showNotifToast('Only the channel creator can delete this channel', 'error');
    return;
  }

  const channelName = selectedChannel.name || 'Channel';
  if (!await nexaConfirm(`This permanently deletes "${channelName}", all posts and subscriber records. This cannot be undone.`, { title: 'Delete channel?', okLabel: 'Delete Channel', danger: true })) return;

  try {
    const channelId = selectedChannel.id;
    await db.collection('channels').doc(channelId).delete();
    closeChannelInfo();
    returnToCommunity();
    showNotifToast(`✓ Channel "${channelName}" deleted`, 'success');
  } catch (err) {
    showNotifToast('Error deleting channel: ' + err.message, 'error');
  }
}

async function toggleChannelSubscriptionFromInfo() {
  if (!selectedChannel) return;
  await toggleSubscribeChannel(selectedChannel.id);
  openChannelInfo();
}

async function shareCurrentChannel() {
  if (!selectedChannel) return;
  let url = '';
  try { url = await getOrCreateChannelInviteLink(); } catch (e) {}
  if (!url) url = nexaJoinUrl('joinChannel', selectedChannel.id);
  await nexaShareInvite(`Follow ${selectedChannel.name} on Nexa:`, selectedChannel.name, url, 'channel');
}

// ── Universal Community Info Router ────────────────────────────────────────
function openActiveCommunityInfo() {
  if (currentChatMode === 'group') {
    openGroupInfo();
  } else if (currentChatMode === 'channel') {
    openChannelInfo();
  }
}

function handleChatPeerClick() {
  if (currentChatMode === 'group') {
    openGroupInfo();
  } else if (currentChatMode === 'channel') {
    openChannelInfo();
  } else {
    openUserProfile();
  }
}

// ── Reset from Community mode to 1:1 Direct Chat ───────────────────────────
/* After leaving or deleting a group/channel the user belongs in the Community
 * tab - that is where they came from and where the remaining groups/channels
 * are. resetCommunityChatMode() alone left them on whatever tab they were on
 * (usually Chats), so leaving a group dropped them into the 1:1 chat list. */
function returnToCommunity() {
  try {
    resetCommunityChatMode();
    if (currentTab !== 'community') switchTab('community');
  } catch (e) {}
}

function resetCommunityChatMode() {
  currentChatMode = 'direct';
  selectedGroup = null;
  selectedChannel = null;
  currentGroupMessages = [];

  if (unsubGroupMessages) { unsubGroupMessages(); unsubGroupMessages = null; }
  if (unsubGroupDoc) { unsubGroupDoc(); unsubGroupDoc = null; }
  if (unsubChannelPosts) { unsubChannelPosts(); unsubChannelPosts = null; }
  if (unsubChannelComments) { unsubChannelComments(); unsubChannelComments = null; }
  if (unsubChannelDoc) { unsubChannelDoc(); unsubChannelDoc = null; }

  // Hide pinned banner
  const pinnedBanner = document.getElementById('commPinnedBanner');
  if (pinnedBanner) pinnedBanner.style.display = 'none';

  // Clear messages area
  const box = document.getElementById("messages");
  if (box) {
    box.innerHTML = `
      <div class="empty-chat">
        <div class="empty-chat-icon">💬</div>
        <div style="font-size: 16px; font-weight: 600; margin-bottom: 6px;">Select a conversation</div>
        <div style="font-size: 13px; color: var(--text-3);">Choose a chat or group from the left to start messaging.</div>
      </div>
    `;
  }
  document.getElementById("chatName").textContent = "Nexa Messenger";
  setChatHandle("");
  document.getElementById("chatPic").src = "https://i.imgur.com/HeIi0wU.png";
  document.getElementById("status").textContent = "";

  // Close mobile drawer if open
  if (window.innerWidth <= 768) {
    const app = document.getElementById('app');
    if (app) app.classList.remove('chat-open-mobile');
    document.body.classList.remove('chat-open-mobile');
    const bNav = document.getElementById('mobileBottomNav');
    if (bNav) bNav.classList.remove('hidden');
  }

  // Restore buttons depending on active direct chat
  const voiceBtn = document.getElementById('headerVoiceCallBtn');
  const videoBtn = document.getElementById('headerVideoCallBtn');
  const infoBtn = document.getElementById('headerInfoBtn');

  const showCalls = currentChatMode === 'direct' && !!selectedUser;
  if (voiceBtn) voiceBtn.style.display = showCalls ? 'flex' : 'none';
  if (videoBtn) videoBtn.style.display = showCalls ? 'flex' : 'none';
  if (infoBtn) infoBtn.style.display = (selectedUser || selectedGroup || selectedChannel) ? 'flex' : 'none';
  updatePollButtonVisibility();

  // Restore input area
  const inputArea = document.querySelector('.input-area');
  const noticeEl = document.getElementById('commBroadcastNotice');
  if (inputArea) inputArea.style.display = 'flex';
  if (noticeEl) noticeEl.style.display = 'none';
  const ta = document.getElementById('text');
  if (ta) ta.placeholder = 'Type a message…';
}

// ── WhatsApp-Style Pinned Messages & Shared Media ───────────────────────────
function syncCommPinnedBanner() {
  const banner = document.getElementById('commPinnedBanner');
  if (!banner) return;

  const currentObj = currentChatMode === 'group' ? selectedGroup : selectedChannel;
  if (!currentObj || !currentObj.pinnedMessage) {
    banner.style.display = 'none';
    return;
  }

  const pin = currentObj.pinnedMessage;
  const isOwnerOrAdmin = currentChatMode === 'group'
    ? (selectedGroup.ownerUid === currentUser.uid || (selectedGroup.admins || []).includes(currentUser.uid))
    : (selectedChannel.ownerUid === currentUser.uid || (selectedChannel.admins || []).includes(currentUser.uid));

  document.getElementById('commPinnedTitle').textContent = `Pinned by ${pin.authorName || 'Admin'}`;
  document.getElementById('commPinnedSnippet').textContent = pin.text || (pin.hasImage ? '📷 Photo' : pin.hasVideo ? '📹 Video' : 'Attachment');

  const unpinBtn = document.getElementById('commPinnedUnpinBtn');
  if (unpinBtn) unpinBtn.style.display = isOwnerOrAdmin ? 'flex' : 'none';

  banner.style.display = 'flex';
  if (window.lucide) lucide.createIcons();
}

function jumpToPinnedMessage() {
  const currentObj = currentChatMode === 'group' ? selectedGroup : selectedChannel;
  if (!currentObj || !currentObj.pinnedMessage) return;
  const targetId = currentObj.pinnedMessage.id;
  
  const el = currentChatMode === 'group'
    ? document.querySelector(`[data-msg-id="${targetId}"]`)
    : document.getElementById(`post_${targetId}`);

  if (el) {
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.add('msg-highlight');
    setTimeout(() => el.classList.remove('msg-highlight'), 1800);
  } else {
    showNotifToast('Pinned message is earlier in history', 'info');
  }
}

async function unpinCurrentCommMessage() {
  if (!selectedGroup && !selectedChannel) return;
  const isGroup = currentChatMode === 'group';
  const coll = isGroup ? 'groups' : 'channels';
  const id = isGroup ? selectedGroup.id : selectedChannel.id;

  try {
    await db.collection(coll).doc(id).update({
      pinnedMessage: firebase.firestore.FieldValue.delete()
    });
    if (isGroup && selectedGroup) delete selectedGroup.pinnedMessage;
    if (!isGroup && selectedChannel) delete selectedChannel.pinnedMessage;
    syncCommPinnedBanner();
    showNotifToast('✓ Message unpinned', 'info');
  } catch (e) {
    showNotifToast('Failed to unpin message: ' + e.message, 'error');
  }
}

async function pinGroupMsg(msgId) {
  closeCtxMenu();
  if (!selectedGroup) return;
  const isAdmin = selectedGroup.ownerUid === currentUser.uid || (selectedGroup.admins || []).includes(currentUser.uid);
  if (!isAdmin) {
    showNotifToast('Only group admins can pin messages', 'error');
    return;
  }

  const msg = currentGroupMessages.find(m => m.id === msgId);
  if (!msg) return;

  const payload = {
    id: msgId,
    authorName: msg.senderName || 'Member',
    text: msg.text || '',
    hasImage: !!msg.image,
    hasVideo: !!msg.video,
    pinnedAt: Date.now(),
    pinnedBy: currentUser.uid
  };

  try {
    await db.collection('groups').doc(selectedGroup.id).update({
      pinnedMessage: payload
    });
    selectedGroup.pinnedMessage = payload;
    syncCommPinnedBanner();
    showNotifToast('📌 Message pinned to group!', 'success');
  } catch (e) {
    showNotifToast('Failed to pin message: ' + e.message, 'error');
  }
}

async function pinChannelPost(postId) {
  if (!selectedChannel) return;
  const isAdmin = selectedChannel.ownerUid === currentUser.uid || (selectedChannel.admins || []).includes(currentUser.uid);
  if (!isAdmin) {
    showNotifToast('Only channel admins can pin posts', 'error');
    return;
  }

  const isCurrentlyPinned = selectedChannel.pinnedMessage?.id === postId;
  if (isCurrentlyPinned) {
    await unpinCurrentCommMessage();
    return;
  }

  const card = document.getElementById(`post_${postId}`);
  const postText = card ? (card.querySelector('.channel-post-text')?.textContent || '').trim() : '';

  const payload = {
    id: postId,
    authorName: selectedChannel.name || 'Channel',
    text: postText,
    pinnedAt: Date.now(),
    pinnedBy: currentUser.uid
  };

  try {
    await db.collection('channels').doc(selectedChannel.id).update({
      pinnedMessage: payload
    });
    selectedChannel.pinnedMessage = payload;
    syncCommPinnedBanner();
    showNotifToast('📌 Post pinned to channel!', 'success');
  } catch (e) {
    showNotifToast('Failed to pin post: ' + e.message, 'error');
  }
}

async function loadGroupSharedMedia() {
  if (!selectedGroup) return;
  const grid = document.getElementById('groupMediaGrid');
  const countEl = document.getElementById('groupMediaCount');
  if (!grid) return;

  grid.innerHTML = '<div class="comm-media-empty">Loading media…</div>';
  try {
    const snap = await db.collection('groups').doc(selectedGroup.id).collection('messages')
      .orderBy('createdAt', 'desc')
      .limit(60)
      .get();

    const mediaList = [];
    snap.forEach(doc => {
      const d = doc.data();
      if (d.isViewOnce) return; // View Once media never stays in Shared Media
      if (d.image || d.video) {
        mediaList.push({ id: doc.id, ...d });
      }
    });

    if (countEl) countEl.textContent = mediaList.length;
    if (!mediaList.length) {
      grid.innerHTML = '<div class="comm-media-empty">No photos or videos shared yet</div>';
      return;
    }

    grid.innerHTML = mediaList.slice(0, 8).map(m => {
      if (m.image) {
        return `
          <div class="comm-media-thumb" onclick="viewImg('${jsStr(safeMediaUrl(m.image))}')">
            <img src="${safeMediaUrl(m.image)}" loading="lazy">
          </div>
        `;
      } else if (m.video) {
        return `
          <div class="comm-media-thumb" onclick="viewVideo('${jsStr(safeMediaUrl(m.video))}')">
            <video src="${safeMediaUrl(m.video)}" preload="metadata" muted></video>
            <div class="media-play-overlay"><svg viewBox="0 0 24 24" width="18" height="18" fill="#fff" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg></div>
          </div>
        `;
      }
      return '';
    }).join('');
  } catch (e) {
    grid.innerHTML = '<div class="comm-media-empty">Failed to load media</div>';
  }
}

async function loadChannelSharedMedia() {
  if (!selectedChannel) return;
  const grid = document.getElementById('channelMediaGrid');
  const countEl = document.getElementById('channelMediaCount');
  if (!grid) return;

  grid.innerHTML = '<div class="comm-media-empty">Loading media…</div>';
  try {
    const snap = await db.collection('channels').doc(selectedChannel.id).collection('posts')
      .orderBy('createdAt', 'desc')
      .limit(40)
      .get();

    const mediaList = [];
    snap.forEach(doc => {
      const d = doc.data();
      if (d.isViewOnce) return; // View Once media never stays in Shared Media
      if (d.image || d.video) {
        mediaList.push({ id: doc.id, ...d });
      }
    });

    if (countEl) countEl.textContent = mediaList.length;
    if (!mediaList.length) {
      grid.innerHTML = '<div class="comm-media-empty">No media broadcast yet</div>';
      return;
    }

    grid.innerHTML = mediaList.slice(0, 8).map(m => {
      if (m.image) {
        return `
          <div class="comm-media-thumb" onclick="viewImg('${jsStr(safeMediaUrl(m.image))}')">
            <img src="${safeMediaUrl(m.image)}" loading="lazy">
          </div>
        `;
      } else if (m.video) {
        return `
          <div class="comm-media-thumb" onclick="viewVideo('${jsStr(safeMediaUrl(m.video))}')">
            <video src="${safeMediaUrl(m.video)}" preload="metadata" muted></video>
            <div class="media-play-overlay"><svg viewBox="0 0 24 24" width="18" height="18" fill="#fff" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg></div>
          </div>
        `;
      }
      return '';
    }).join('');
  } catch (e) {
    grid.innerHTML = '<div class="comm-media-empty">Failed to load media</div>';
  }
}

function formatCount(num) {
  if (!num) return '0';
  if (num >= 1000000) return (num / 1000000).toFixed(1) + 'M';
  if (num >= 1000) return (num / 1000).toFixed(1) + 'k';
  return String(num);
}

// ═══════════════════════════════════════════════════════════════════════
// FEATURE 1: INTERACTIVE POLLS (Groups, Channels, and 1:1)
// ═══════════════════════════════════════════════════════════════════════

function openPollModal() {
  if (!selectedChannel && !selectedGroup && !selectedUser) {
    showNotifToast('Select a chat, group, or channel to create a poll', 'info');
    return;
  }
  const modal = document.getElementById('pollCreateModal');
  if (!modal) return;
  document.getElementById('pollQuestionInput').value = '';
  const container = document.getElementById('pollOptionsContainer');
  container.innerHTML = `
    <input type="text" class="nexa-poll-option-input" placeholder="Option 1" maxlength="100">
    <input type="text" class="nexa-poll-option-input" placeholder="Option 2" maxlength="100">
  `;
  document.getElementById('pollMultiVoteCheck').checked = false;
  modal.classList.add('active');
  if (window.lucide) lucide.createIcons();
}

function closePollModal() {
  const modal = document.getElementById('pollCreateModal');
  if (modal) modal.classList.remove('active');
}

function addPollOption() {
  const container = document.getElementById('pollOptionsContainer');
  const count = container.querySelectorAll('.nexa-poll-option-input').length;
  if (count >= 10) {
    showNotifToast('Maximum 10 options allowed', 'info');
    return;
  }
  const inp = document.createElement('input');
  inp.type = 'text';
  inp.className = 'nexa-poll-option-input';
  inp.placeholder = `Option ${count + 1}`;
  inp.maxLength = 100;
  container.appendChild(inp);
  inp.focus();
}

async function submitPoll() {
  if (!selectedChannel && !selectedGroup && !selectedUser) return;
  const question = (document.getElementById('pollQuestionInput').value || '').trim();
  if (!question) {
    showNotifToast('Please enter a question', 'error');
    return;
  }
  const optInputs = document.querySelectorAll('#pollOptionsContainer .nexa-poll-option-input');
  const options = [];
  optInputs.forEach(inp => {
    const v = (inp.value || '').trim();
    if (v) options.push(v);
  });
  if (options.length < 2) {
    showNotifToast('At least 2 options are required', 'error');
    return;
  }
  const multiVote = document.getElementById('pollMultiVoteCheck').checked;

  closePollModal();

  // Build poll options with empty vote arrays
  const pollOptions = {};
  options.forEach((opt, i) => {
    pollOptions[`opt_${i}`] = { text: opt, voters: [] };
  });

  const pollPayload = {
    type: 'poll',
    pollQuestion: question,
    pollOptions: pollOptions,
    pollMultiVote: multiVote,
    text: `📊 Poll: ${question}`
  };

  if (currentChatMode === 'channel' && selectedChannel) {
    await sendChannelPostWithExtras(pollPayload);
    showNotifToast('✓ Poll broadcast!', 'success');
  } else if (currentChatMode === 'group' && selectedGroup) {
    await sendGroupMessageWithExtras(pollPayload);
    showNotifToast('✓ Poll created in group!', 'success');
  } else if (selectedUser) {
    const outMsg = baseMsg(pollPayload);
    await db.collection("chats").add(outMsg);
    notifyPeerOfMessage(outMsg);
    showNotifToast('✓ Poll sent!', 'success');
  }
}

async function votePollOption(msgId, optKey) {
  if (!currentUser) return;
  let msgRef;
  if (currentChatMode === 'channel' && selectedChannel) {
    msgRef = db.collection('channels').doc(selectedChannel.id).collection('posts').doc(msgId);
  } else if (currentChatMode === 'group' && selectedGroup) {
    msgRef = db.collection('groups').doc(selectedGroup.id).collection('messages').doc(msgId);
  } else {
    msgRef = db.collection('chats').doc(msgId);
  }
  try {
    await db.runTransaction(async tx => {
      const doc = await tx.get(msgRef);
      if (!doc.exists) return;
      const data = doc.data();
      if (data.type !== 'poll') return;
      const opts = data.pollOptions || {};
      const multiVote = !!data.pollMultiVote;
      const uid = currentUser.uid;

      // Check if already voted on this option -> toggle off
      if (opts[optKey] && Array.isArray(opts[optKey].voters) && opts[optKey].voters.includes(uid)) {
        opts[optKey].voters = opts[optKey].voters.filter(u => u !== uid);
      } else {
        // If single vote, remove from all other options first
        if (!multiVote) {
          for (const k of Object.keys(opts)) {
            if (opts[k] && Array.isArray(opts[k].voters)) {
              opts[k].voters = opts[k].voters.filter(u => u !== uid);
            }
          }
        }
        if (!opts[optKey]) opts[optKey] = { text: '', voters: [] };
        if (!Array.isArray(opts[optKey].voters)) opts[optKey].voters = [];
        opts[optKey].voters.push(uid);
      }

      tx.update(msgRef, { pollOptions: opts });
    });
  } catch (err) {
    console.error('votePollOption error:', err);
    showNotifToast('Vote failed: ' + err.message, 'error');
  }
}

function buildPollHTML(id, msg) {
  const opts = msg.pollOptions || {};
  const question = linkify(msg.pollQuestion || '');
  const multiVote = !!msg.pollMultiVote;
  const uid = currentUser ? currentUser.uid : '';

  let totalVotes = 0;
  for (const k of Object.keys(opts)) {
    totalVotes += (Array.isArray(opts[k]?.voters) ? opts[k].voters.length : 0);
  }

  let optionsHtml = '';
  const sortedKeys = Object.keys(opts).sort();
  for (const k of sortedKeys) {
    const opt = opts[k];
    if (!opt || !opt.text) continue;
    const voters = Array.isArray(opt.voters) ? opt.voters : [];
    const voted = uid && voters.includes(uid);
    const count = voters.length;
    const pct = totalVotes > 0 ? Math.round((count / totalVotes) * 100) : 0;

    optionsHtml += `
      <div class="poll-option-row ${voted ? 'voted' : ''}" onclick="votePollOption('${id}', '${k}')">
        <div class="poll-option-bar" style="width: ${pct}%;"></div>
        <div class="poll-option-check"></div>
        <div class="poll-option-text">${linkify(opt.text)}</div>
        <div class="poll-option-pct">${pct}%</div>
      </div>
    `;
  }

  return `
    <div class="poll-card">
      <div class="poll-type-badge">📊 ${multiVote ? 'Select multiple' : 'Select one'}</div>
      <div class="poll-question">${question}</div>
      ${optionsHtml}
      <div class="poll-total-votes">${totalVotes} vote${totalVotes !== 1 ? 's' : ''}</div>
    </div>
  `;
}


// ═══════════════════════════════════════════════════════════════════════
// FEATURE 2: FORWARD MESSAGES
// ═══════════════════════════════════════════════════════════════════════

let forwardingMessage = null;
let forwardSelectedTargets = [];
let inviteModalMode = null; // 'invite' when the forward modal is used asthe "Invite to Chat" picker
let inviteModalSourceKind = null; // 'group' | 'channel'

function openForwardModal(msgId) {
  closeCtxMenu();
  // Find message (including older pages loaded via scroll-up paging)
  let msg = null;
  if (currentChatMode === 'group') {
    msg = currentGroupMessages.find(m => m.id === msgId);
  } else {
    msg = allMessages.find(m => m.id === msgId)
      || _olderMsgsA.find(m => m.id === msgId)
      || _olderMsgsB.find(m => m.id === msgId)
      || (window._nexaChannelPostsCache || []).find(m => m.id === msgId);
  }
  if (!msg) { showNotifToast('Message not found', 'error'); return; }

  forwardingMessage = { ...msg, id: msgId };
  forwardSelectedTargets = [];

  const modal = document.getElementById('forwardModal');
  if (!modal) return;

  const searchInput = document.getElementById('forwardSearchInput');
  if (searchInput) searchInput.value = '';

  inviteModalMode = null;
  const title = document.querySelector('#forwardModal .comm-modal-title');
  const search = document.getElementById('forwardSearchInput');
  const sendBtn = document.getElementById('forwardSendBtn');
  if (title) title.innerHTML = '<i data-lucide="forward" style="width: 15px; height: 15px; vertical-align: -2px;"></i> Forward To';
  if (search) search.placeholder = 'Search contacts or groups…';
  if (sendBtn) sendBtn.textContent = 'Forward';
  renderForwardTargets('');
  modal.classList.add('active');
  if (window.lucide) lucide.createIcons();
}

// Open the forward modal as an "Invite to Chat" contact picker for groups/channels
function openGroupInvitePicker() {
  openInvitePicker('group');
}

function openChannelInvitePicker() {
  openInvitePicker('channel');
}

function openInvitePicker(kind) {
  if (kind === 'group' && !selectedGroup) { showNotifToast('No group selected', 'error'); return; }
  if (kind === 'channel' && !selectedChannel) { showNotifToast('No channel selected', 'error'); return; }
  closeCtxMenu();

  forwardingMessage = null;
  forwardSelectedTargets = [];
  inviteModalMode = 'invite';
  inviteModalSourceKind = kind;

  const modal = document.getElementById('forwardModal');
  if (!modal) return;

  const title = document.querySelector('#forwardModal .comm-modal-title');
  const search = document.getElementById('forwardSearchInput');
  const sendBtn = document.getElementById('forwardSendBtn');
  if (title) title.textContent = kind === 'group' ? '👥 Invite to Group' : '📢 Invite to Channel';
  if (search) search.placeholder = '🔍 Search contacts to invite…';
  if (sendBtn) sendBtn.textContent = 'Send Invite';

  renderForwardTargets('');
  modal.classList.add('active');
  if (window.lucide) lucide.createIcons();
}

function closeForwardModal() {
  const modal = document.getElementById('forwardModal');
  if (modal) modal.classList.remove('active');
  forwardingMessage = null;
  forwardSelectedTargets = [];
  inviteModalMode = null;
  inviteModalSourceKind = null;
}

function renderForwardTargets(filterText) {
  const list = document.getElementById('forwardTargetsList');
  if (!list) return;
  const q = (filterText || '').toLowerCase().trim();

  let targets = [];

  // Add contacts — ACCEPTED connections only. Strangers you have not
  // connected with must never appear as a forward/invite target.
  (allUsersData || []).forEach(u => {
    if (u.uid === currentUser.uid) return;
    if (!isConnectedTo(u.uid)) return;
    const name = u.displayName || u.name || 'User';
    if (q && !name.toLowerCase().includes(q)) return;
    targets.push({
      id: u.uid,
      name: name,
      photo: u.photo || 'https://i.imgur.com/HeIi0wU.png',
      type: 'contact'
    });
  });

if (inviteModalMode === 'invite') {
  if (!targets.length) { list.innerHTML = '<div style="text-align:center;padding:20px;color:var(--text-3);font-size:12px;">No contacts found</div>'; return; }
  list.innerHTML = targets.map(t => {
    const sel = forwardSelectedTargets.includes(t.type + ':' + t.id);
    return `
      <div class="forward-target-row ${sel ? 'selected' : ''}" onclick="toggleForwardTarget('${t.id}', '${t.type}')">
        <img src="${escapeHtml(t.photo)}" class="forward-target-av" onerror="this.src='https://i.imgur.com/HeIi0wU.png'">
        <div class="forward-target-name">${escapeHtml(t.name)}</div>
        <div class="forward-target-type">Contact</div>
        <div class="forward-check"></div>
      </div>
    `;
  }).join('');
  return;
}
  // Add groups the user is in (live myGroups feeds window._userGroups)
  const fwdGroups = (window._userGroups && window._userGroups.length ? window._userGroups : myGroups);
  (fwdGroups || []).forEach(g => {
    const name = g.name || 'Group';
    if (q && !name.toLowerCase().includes(q)) return;
    targets.push({
      id: g.id,
      name: name,
      photo: g.avatarUrl || 'https://i.imgur.com/HeIi0wU.png',
      type: 'group'
    });
  });

  // Channels are intentionally NOT forward targets: a channel is a
  // broadcast feed (only owner/admins may post), so a subscriber must
  // never be able to push a message into it. Forwarding = contacts + groups.

  if (!targets.length) {
    list.innerHTML = '<div style="text-align:center;padding:20px;color:var(--text-3);font-size:12px;">No contacts or groups found</div>';
    return;
  }

  list.innerHTML = targets.map(t => {
    const selected = forwardSelectedTargets.includes(t.type + ':' + t.id);
    return `
      <div class="forward-target-row ${selected ? 'selected' : ''}" onclick="toggleForwardTarget('${t.id}', '${t.type}')">
        <img src="${escapeHtml(t.photo)}" class="forward-target-av" onerror="this.src='https://i.imgur.com/HeIi0wU.png'">
        <div class="forward-target-name">${escapeHtml(t.name)}</div>
        <div class="forward-target-type">${t.type === 'group' ? '👥 Group' : t.type === 'channel' ? '📢 Channel' : '👤 Contact'}</div>
        <div class="forward-check"></div>
      </div>
    `;
  }).join('');
}

function filterForwardTargets(val) {
  renderForwardTargets(val);
}

function toggleForwardTarget(id, type) {
  const key = type + ':' + id;
  const idx = forwardSelectedTargets.indexOf(key);
  if (idx >= 0) {
    forwardSelectedTargets.splice(idx, 1);
  } else {
    forwardSelectedTargets.push(key);
  }

  const btn = document.getElementById('forwardSendBtn');
  if (btn) btn.disabled = forwardSelectedTargets.length === 0;

  // Re-render to reflect selection state
  const searchVal = document.getElementById('forwardSearchInput')?.value || '';
  renderForwardTargets(searchVal);
}

function cleanPayload(obj) {
  const out = {};
  for (const k of Object.keys(obj)) {
    if (obj[k] !== undefined) out[k] = obj[k];
  }
  return out;
}

async function executeForward() {
  if (inviteModalMode === 'invite') {
    const kind = inviteModalSourceKind;
    let count = 0;
    for (const key of forwardSelectedTargets) {
      const sepIdx = key.indexOf(':');
      const targetId = key.slice(sepIdx + 1);
      try {
        if (kind === 'group') await sendGroupInviteToChat(targetId);
        else if (kind === 'channel') await sendChannelInviteToChat(targetId);
        count +=  1;
      } catch (e) {}
    }
    closeForwardModal();
    showNotifToast(`✓ Invite sent to ${count} chat${count === 1 ? '' : 's'}`, count ? 'success' : 'error');
    return;
  }

  if (!forwardingMessage || !forwardSelectedTargets.length) return;
  const msg = forwardingMessage;
  const targets = forwardSelectedTargets.slice();

  closeForwardModal();

  let successCount = 0;
  let firstError = ''
  for (const key of targets) {
    const sepIdx = key.indexOf(':');
    const targetId = key.slice(sepIdx + 1);
    const targetType = key.slice(0, sepIdx);
    try {
      if (targetType === 'group') {
        // Forward to group
        const senderName = document.getElementById('myName')?.textContent || currentUser.displayName || 'Member';
        const payload = {
          senderUid: currentUser.uid,
          senderName: senderName,
          senderAvatar: currentUser.photoURL || 'https://i.imgur.com/HeIi0wU.png',
          createdAt: Date.now(),
          forwarded: true
        };
        if (msg.text) payload.text = msg.text;
        if (msg.image) payload.image = msg.image;
        if (msg.video) payload.video = msg.video;
        if (msg.audio) payload.audio = msg.audio;
        if (msg.fileUrl) { payload.fileUrl = msg.fileUrl; payload.fileName = msg.fileName; payload.fileSize = msg.fileSize; }
        if (msg.caption) payload.caption = msg.caption;
        if (msg.type === 'poll') {
          payload.type = 'poll';
          payload.pollQuestion = msg.pollQuestion;
          // Reset voters on forward
          const newOpts = {};
          for (const k of Object.keys(msg.pollOptions || {})) {
            newOpts[k] = { text: msg.pollOptions[k].text, voters: [] };
          }
          payload.pollOptions = newOpts;
          payload.pollMultiVote = msg.pollMultiVote;
        }

        await db.collection('groups').doc(targetId).collection('messages').add(cleanPayload(payload));
        await updateGroupPreview(targetId, groupMsgSnippet(payload), senderName, '⤳ ');
      } else if (targetType === 'channel') {
        // Channels are not valid forward targets (broadcast feed, admins only).
        continue;
      } else {
        // Forward to 1:1 contact
        const nowTs = Date.now();
        const payload = {
          from: currentUser.uid,
          to: targetId,
          messageId: "m_" + nowTs + "_" + Math.random().toString(36).slice(2, 8),
          createdAt: nowTs,
          read: false,
          forwarded: true
        };
        if (msg.text) payload.text = msg.text;
        if (msg.image) payload.image = msg.image;
        if (msg.video) payload.video = msg.video;
        if (msg.audio) payload.audio = msg.audio;
        if (msg.fileUrl) { payload.fileUrl = msg.fileUrl; payload.fileName = msg.fileName; payload.fileSize = msg.fileSize; }
        if (msg.caption) payload.caption = msg.caption;

        await db.collection('chats').add(cleanPayload(payload));
        if (deletedChats[targetId]) {
          delete deletedChats[targetId];
          saveDeletedChats();
        }
        if (!latestMsgTime[targetId] || nowTs > latestMsgTime[targetId]) {
          latestMsgTime[targetId] = nowTs;
          latestMsgText[targetId] = msgPreviewText(payload);
          saveLatestMsgState();
          scheduleRender();
        }
        notifyPeerOfMessage(payload);
      }
      successCount++;
    } catch (err) {
      console.error('Forward error:', err);
      if (!firstError) firstError = (err && err.message) || String(err);
    }
  }

  if (successCount > 0) {
    showNotifToast(`✓ Forwarded to ${successCount} chat${successCount > 1 ? 's' : ''}`, 'success');
  } else {
    showNotifToast('Forward failed' + (firstError ? ': ' + firstError : ''), 'error');
  }
}


// ═══════════════════════════════════════════════════════════════════════
// FEATURE 3: STARRED MESSAGES
// ═══════════════════════════════════════════════════════════════════════

function getStarredMsgsKey() {
  return `nexa_starred_${currentUser?.uid || 'anon'}`;
}

function getStarredMessages() {
  try {
    return JSON.parse(localStorage.getItem(getStarredMsgsKey()) || '[]');
  } catch { return []; }
}

function saveStarredMessages(arr) {
  localStorage.setItem(getStarredMsgsKey(), JSON.stringify(arr));
}

function isMessageStarred(msgId) {
  return getStarredMessages().some(s => s.id === msgId);
}

function toggleStarMessage(msgId) {
  closeCtxMenu();
  let msg = null;
  if (currentChatMode === 'group') {
    msg = currentGroupMessages.find(m => m.id === msgId);
  } else {
    msg = allMessages.find(m => m.id === msgId);
  }
  if (!msg) return;

  const starred = getStarredMessages();
  const idx = starred.findIndex(s => s.id === msgId);

  if (idx >= 0) {
    starred.splice(idx, 1);
    saveStarredMessages(starred);
    showNotifToast('Unstarred', 'info');
  } else {
    starred.push({
      id: msgId,
      text: msg.text || (msg.image ? '📷 Photo' : msg.video ? '🎥 Video' : msg.audio ? '🎤 Voice' : 'Attachment'),
      from: msg.from || msg.senderUid || '',
      fromName: msg.senderName || (msg.from === currentUser.uid ? 'You' : 'User'),
      createdAt: msg.createdAt || Date.now(),
      chatMode: currentChatMode,
      groupId: selectedGroup?.id || null,
      channelId: selectedChannel?.id || null,
      targetUid: selectedUser?.uid || null
    });
    // Cap at 200
    if (starred.length > 200) starred.splice(0, starred.length - 200);
    saveStarredMessages(starred);
    showNotifToast('⭐ Starred', 'success');
  }
}

function openStarredDrawer() {
  const drawer = document.getElementById('starredDrawer');
  if (!drawer) return;
  renderStarredMessages();
  drawer.classList.add('active');
  if (window.lucide) lucide.createIcons();
}

function closeStarredDrawer() {
  const drawer = document.getElementById('starredDrawer');
  if (drawer) drawer.classList.remove('active');
}

function renderStarredMessages() {
  const list = document.getElementById('starredMessagesList');
  if (!list) return;

  const starred = getStarredMessages();
  if (!starred.length) {
    list.innerHTML = '<div class="comments-empty">No starred messages yet. Long-press or right-click a message and tap ⭐ Star to save it here.</div>';
    return;
  }

  list.innerHTML = starred.slice().reverse().map(s => {
    const authorName = s.fromName || (s.from === currentUser?.uid ? 'You' : 'User');
    const time = s.createdAt ? new Date(s.createdAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
    const snippet = escapeHtml(typeof s.text === 'string' ? s.text.substring(0, 120) : 'Attachment');

    return `
      <div class="starred-msg-card" onclick="jumpToStarredMsg('${s.id}', '${s.chatMode || ''}', '${s.groupId || ''}', '${s.targetUid || ''}')">
        <div class="starred-msg-header">
          <span class="starred-msg-author">${escapeHtml(authorName)}</span>
          <span>
            <span class="starred-msg-time">${time}</span>
            <button class="starred-msg-unstar" onclick="event.stopPropagation(); unstarFromDrawer('${s.id}')" title="Unstar"><i data-lucide="x" style="width: 13px; height: 13px;"></i></button>
          </span>
        </div>
        <div class="starred-msg-text">${snippet}</div>
      </div>
    `;
  }).join('');
}

function unstarFromDrawer(msgId) {
  const starred = getStarredMessages();
  const idx = starred.findIndex(s => s.id === msgId);
  if (idx >= 0) {
    starred.splice(idx, 1);
    saveStarredMessages(starred);
    renderStarredMessages();
    showNotifToast('Unstarred', 'info');
  }
}

function jumpToStarredMsg(msgId, chatMode, groupId, targetUid) {
  closeStarredDrawer();
  // Try to scroll to it if in current chat
  const el = document.querySelector(`[data-msg-id="${msgId}"]`);
  if (el) {
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.add('pinned-target-flash');
    setTimeout(() => el.classList.remove('pinned-target-flash'), 2000);
  } else {
    showNotifToast('Message is in another chat', 'info');
  }
}


// ═══════════════════════════════════════════════════════════════════════
// FEATURE 4: @MENTIONS IN GROUPS
// ═══════════════════════════════════════════════════════════════════════

let mentionActive = false;
let mentionStartPos = -1;
// uids the user explicitly picked from the @-popup for the message being
// composed. Cleared after send / on chat switch. Drives the "you were
// mentioned" highlight + notification on the recipient side.
let pendingMentionUids = new Set();

function handleMentionInput(e) {
  if (currentChatMode !== 'group' || !selectedGroup) {
    hideMentionsPopup();
    return;
  }
  const ta = document.getElementById('text');
  if (!ta) return;

  const val = ta.value;
  const cursorPos = ta.selectionStart;

  // Find the @ nearest before cursor
  let atIdx = -1;
  for (let i = cursorPos - 1; i >= 0; i--) {
    if (val[i] === '@') { atIdx = i; break; }
    if (val[i] === ' ' || val[i] === '\n') break;
  }

  if (atIdx >= 0) {
    const query = val.substring(atIdx + 1, cursorPos).toLowerCase();
    mentionActive = true;
    mentionStartPos = atIdx;
    showMentionsPopup(query);
  } else {
    hideMentionsPopup();
  }
}

function showMentionsPopup(query) {
  const popup = document.getElementById('mentionsPopup');
  const list = document.getElementById('mentionsList');
  if (!popup || !list) return;

  const members = currentGroupMembersList || [];
  const filtered = members.filter(m => {
    if (m.uid === currentUser.uid) return false;
    const uData = (allUsersData || []).find(u => u.uid === m.uid) || {};
    const name = (uData.displayName || uData.name || '').toLowerCase();
    return !query || name.includes(query);
  });

  // Does the "@all" row apply to this query? (empty, or a prefix of all/everyone)
  const showAllRow = !query || 'all'.startsWith(query) || 'everyone'.startsWith(query);
  if (!filtered.length && !showAllRow) {
    hideMentionsPopup();
    return;
  }

  list.innerHTML = filtered.slice(0, 8).map(m => {
    const uData = (allUsersData || []).find(u => u.uid === m.uid) || {};
    const name = uData.displayName || uData.name || 'Member';
    const photo = uData.photo || 'https://i.imgur.com/HeIi0wU.png';
    return `
      <div class="mention-row" onclick="insertMention('${jsStr(name)}', '${safeId(m.uid)}')">
        <img src="${escapeHtml(photo)}" class="mention-row-av" onerror="this.src='https://i.imgur.com/HeIi0wU.png'">
        <div class="mention-row-name">${escapeHtml(name)}</div>
      </div>
    `;
  }).join('');

  // "@all" — tags every member at once (WhatsApp-style). Shown for every group
  // member (no admin gate) and matched when the query is empty or a prefix of
  // "all"/"everyone".
  if (showAllRow) {
    list.innerHTML = `
      <div class="mention-row mention-row-all" onclick="insertMentionAll()">
        <div class="mention-row-av mention-row-av-all">@</div>
        <div class="mention-row-name">all <span class="mention-row-hint">Everyone in this group</span></div>
      </div>` + list.innerHTML;
  }

  popup.style.display = 'block';
}

function hideMentionsPopup() {
  mentionActive = false;
  mentionStartPos = -1;
  const popup = document.getElementById('mentionsPopup');
  if (popup) popup.style.display = 'none';
}

function insertMention(name, uid) {
  const ta = document.getElementById('text');
  if (!ta) return;

  const val = ta.value;
  const cursorPos = ta.selectionStart;
  const before = val.substring(0, mentionStartPos);
  const after = val.substring(cursorPos);
  const mentionText = `@${name} `;

  ta.value = before + mentionText + after;
  const newPos = before.length + mentionText.length;
  ta.setSelectionRange(newPos, newPos);
  ta.focus();

  // Remember WHO was tagged (the popup already resolves the uid) so the
  // outgoing message can carry it for highlight + notification.
  if (uid) pendingMentionUids.add(uid);

  hideMentionsPopup();
}

// Insert the "@all" token. No uid is tracked here — the send path expands
// "@all" to every member (see sendGroupMessage) so a member added after the
// popup was opened is still tagged.
function insertMentionAll() {
  const ta = document.getElementById('text');
  if (!ta) return;
  const val = ta.value;
  const cursorPos = ta.selectionStart;
  const before = val.substring(0, mentionStartPos);
  const after = val.substring(cursorPos);
  const mentionText = '@all ';
  ta.value = before + mentionText + after;
  const newPos = before.length + mentionText.length;
  ta.setSelectionRange(newPos, newPos);
  ta.focus();
  hideMentionsPopup();
}

// Render @mention highlights in message text. When `mentions` (the array of
// {uid,name} the sender picked) contains me, my @name is wrapped in a stronger
// "you were mentioned" highlight instead of the plain blue one.
function renderMentionText(text, mentions, mentionAll) {
  if (!text) return '';
  const myUid = currentUser ? currentUser.uid : null;
  const mentionedMe = !!(mentionAll
    || (mentions && myUid && mentions.some(m => m && m.uid === myUid)));
  return text.replace(/@(\w[\w\s]{0,30}?)(?=\s|$|[,.])/g, (full, captured) => {
    const name = captured.trim();
    // "@all" is everyone's tag — always highlight it as "you were mentioned".
    const isAll = /^all$/i.test(name);
    const isMe = isAll || (mentionedMe && name && myUid && (mentions || []).some(m => m && m.uid === myUid && m.name === name));
    const cls = isMe ? 'mention-highlight mention-highlight-me' : 'mention-highlight';
    return `<span class="${cls}">@${captured}</span>`;
  });
}


// ═══════════════════════════════════════════════════════════════════════
// FEATURE 5: MUTE NOTIFICATIONS (Per Group & Channel)
// ═══════════════════════════════════════════════════════════════════════

function getMutedChatsKey() {
  return `nexa_muted_${currentUser?.uid || 'anon'}`;
}

function getMutedChats() {
  try {
    return JSON.parse(localStorage.getItem(getMutedChatsKey()) || '{}');
  } catch { return {}; }
}

function saveMutedChats(obj) {
  localStorage.setItem(getMutedChatsKey(), JSON.stringify(obj));
}

function isChatMuted(chatId) {
  return !!getMutedChats()[chatId];
}

function toggleMuteGroup() {
  if (!selectedGroup) return;
  const muted = getMutedChats();
  const id = selectedGroup.id;
  if (muted[id]) {
    delete muted[id];
    showNotifToast('🔔 Group unmuted', 'success');
  } else {
    muted[id] = true;
    showNotifToast('🔕 Group muted', 'success');
  }
  saveMutedChats(muted);
  updateGroupMuteUI();
}

function toggleMuteChannel() {
  if (!selectedChannel) return;
  const muted = getMutedChats();
  const id = selectedChannel.id;
  if (muted[id]) {
    delete muted[id];
    showNotifToast('🔔 Channel unmuted', 'success');
  } else {
    muted[id] = true;
    showNotifToast('🔕 Channel muted', 'success');
  }
  saveMutedChats(muted);
  updateChannelMuteUI();
}

function updateGroupMuteUI() {
  if (!selectedGroup) return;
  const isMuted = isChatMuted(selectedGroup.id);
  const label = document.getElementById('groupMuteLabel');
  if (label) label.textContent = isMuted ? 'Unmute' : 'Mute';
}

function updateChannelMuteUI() {
  if (!selectedChannel) return;
  const isMuted = isChatMuted(selectedChannel.id);
  const label = document.getElementById('channelMuteLabel');
  if (label) label.textContent = isMuted ? 'Unmute' : 'Mute';
}


// ═══════════════════════════════════════════════════════════════════════
// FEATURE 6: GROUP INVITE LINK (Enhanced — generate unique code)
// ═══════════════════════════════════════════════════════════════════════

function generateInviteCode() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let code = '';
  for (let i = 0; i < 12; i++) code += chars.charAt(Math.floor(Math.random() * chars.length));
  return code;
}

// Invite links land on the backend's /s/group|channel/:code page, which
// previews the group/channel with a real card and then continues into the app
// carrying the code, so the join resumes there.
function nexaJoinUrl(param, code) {
  const kind = param === 'joinChannel' ? 'channel' : 'group';
  return nexaSharePageUrl(kind, code);
}

async function getOrCreateGroupInviteLink() {
  if (!selectedGroup) return '';
  const groupRef = db.collection('groups').doc(selectedGroup.id);
  const doc = await groupRef.get();
  const data = doc.data() || {};

  if (data.inviteCode) return nexaJoinUrl('joinGroup', data.inviteCode);

  // Generate and save
  const code = generateInviteCode();
  await groupRef.update({ inviteCode: code });
  return nexaJoinUrl('joinGroup', code);
}

async function getOrCreateChannelInviteLink() {
  if (!selectedChannel) return '';
  const chanRef = db.collection('channels').doc(selectedChannel.id);
  const doc = await chanRef.get();
  const data = doc.data() || {};

  if (data.inviteCode) return nexaJoinUrl('joinChannel', data.inviteCode);

  const code = generateInviteCode();
  await chanRef.update({ inviteCode: code });
  return nexaJoinUrl('joinChannel', code);
}

async function resetGroupInviteLink() {
  if (!selectedGroup) return;
  const isAdmin = selectedGroup.ownerUid === currentUser.uid || (selectedGroup.admins || []).includes(currentUser.uid);
  if (!isAdmin) { showNotifToast('Only admins can reset the invite link', 'error'); return; }

  if (!await nexaConfirm('The current link will stop working immediately and a new one will be generated.', { title: 'Reset invite link?', okLabel: 'Reset', danger: true })) return;

  const code = generateInviteCode();
  await db.collection('groups').doc(selectedGroup.id).update({ inviteCode: code });
  showNotifToast('✓ Invite link reset', 'success');
}

async function resetChannelInviteLink() {
  if (!selectedChannel) return;
  const isAdmin = selectedChannel.ownerUid === currentUser.uid || (selectedChannel.admins || []).includes(currentUser.uid);
  if (!isAdmin) { showNotifToast('Only admins can reset the invite link', 'error'); return; }

  if (!await nexaConfirm('The current link will stop working immediately and a new one will be generated.', { title: 'Reset invite link?', okLabel: 'Reset', danger: true })) return;

  const code = generateInviteCode();
  await db.collection('channels').doc(selectedChannel.id).update({ inviteCode: code });
  showNotifToast('✓ Invite link reset', 'success');
}


// ═══════════════════════════════════════════════════════════════════════
// INTEGRATION: Wire features into existing UI
// ═══════════════════════════════════════════════════════════════════════

// --- Enhanced showCtxMenu with Forward, Star, Poll items ---
const _origShowCtxMenu = showCtxMenu;
showCtxMenu = function(e, id, msg) {
  const menu = document.getElementById("ctxMenu");
  const fromMe = (msg.from || msg.senderUid) === currentUser.uid;
  const isGroup = currentChatMode === 'group';
  // Group admins/creator may delete ANY group message; senders may delete
  // their own. Outside groups only the sender can delete.
  const canDeleteGroupMsg = isGroup && selectedGroup
    ? (fromMe || selectedGroup.ownerUid === currentUser.uid || (selectedGroup.admins || []).includes(currentUser.uid))
    : fromMe;
  const starred = isMessageStarred(id);
  menu.innerHTML = `
    <div class="ctx-reaction-bar">
      <button class="ctx-emoji-btn" onclick="${isGroup ? `toggleGroupMsgReact('${id}', '❤')` : `addQuickReact('${id}', '❤')`}">❤</button>
      <button class="ctx-emoji-btn" onclick="${isGroup ? `toggleGroupMsgReact('${id}', '😂')` : `addQuickReact('${id}', '😂')`}">😂</button>
      <button class="ctx-emoji-btn" onclick="${isGroup ? `toggleGroupMsgReact('${id}', '😮')` : `addQuickReact('${id}', '😮')`}">😮</button>
      <button class="ctx-emoji-btn" onclick="${isGroup ? `toggleGroupMsgReact('${id}', '😢')` : `addQuickReact('${id}', '😢')`}">😢</button>
      <button class="ctx-emoji-btn" onclick="${isGroup ? `toggleGroupMsgReact('${id}', '🙏')` : `addQuickReact('${id}', '🙏')`}">🙏</button>
      <button class="ctx-emoji-btn" onclick="${isGroup ? `toggleGroupMsgReact('${id}', '👍')` : `addQuickReact('${id}', '👍')`}">👍</button>
      <button class="ctx-emoji-btn" onclick="${isGroup ? `toggleGroupMsgReact('${id}', '🔥')` : `addQuickReact('${id}', '🔥')`}">🔥</button>
    </div>
    <div class="ctx-divider"></div>
    <div class="ctx-item" onclick="replyMsg('${id}')"><i data-lucide="corner-up-left" style="width: 15px; height: 15px;"></i> Reply</div>
    <div class="ctx-item" onclick="openForwardModal('${id}')"><i data-lucide="forward" style="width: 15px; height: 15px;"></i> Forward</div>
    <div class="ctx-item" onclick="toggleStarMessage('${id}')"><i data-lucide="${starred ? 'star-off' : 'star'}" style="width: 15px; height: 15px;"></i> ${starred ? 'Unstar' : 'Star'}</div>
    ${msg.text ? `<div class="ctx-item" onclick="copyMsg('${id}')"><i data-lucide="copy" style="width: 15px; height: 15px;"></i> Copy</div>` : ''}
    ${msg.text && !fromMe ? `<div class="ctx-item" onclick="translateMsg('${id}')"><i data-lucide="languages" style="width: 15px; height: 15px;"></i> Translate</div>` : ''}
    ${isGroup ? `<div class="ctx-item" onclick="pinGroupMsg('${id}')"><i data-lucide="pin" style="width: 15px; height: 15px;"></i> Pin</div>` : ''}
    ${fromMe && msg.text ? `<div class="ctx-item" onclick="startEdit('${id}')"><i data-lucide="pencil" style="width: 15px; height: 15px;"></i> Edit</div>` : ''}
    ${canDeleteGroupMsg ? `<div class="ctx-item danger" onclick="${isGroup ? `deleteGroupMsg('${id}')` : `deleteMsg('${id}')`}"><i data-lucide="trash-2" style="width: 15px; height: 15px;"></i> Delete</div>` : ''}
  `;
  menu.classList.add("active");
  if (window.lucide) lucide.createIcons();
  positionCtxMenu(menu, e);
  setTimeout(() => document.addEventListener("click", closeCtxMenu, { once: true }), 0);
};

// --- Wire @mentions into textarea ---
(function wireMentions() {
  const ta = document.getElementById('text');
  if (!ta) return;
  ta.addEventListener('input', handleMentionInput);
  ta.addEventListener('keydown', function(e) {
    if (e.key === 'Escape' && mentionActive) {
      e.preventDefault();
      hideMentionsPopup();
    }
  });
})();

// --- Update mute UI when opening group/channel info ---
const _origOpenGroupInfo = openGroupInfo;
openGroupInfo = async function() {
  await _origOpenGroupInfo();
  updateGroupMuteUI();
};

const _origOpenChannelInfo = openChannelInfo;
openChannelInfo = function() {
  _origOpenChannelInfo();
  updateChannelMuteUI();
};

// --- Check and handle group invite URL param (?joinGroup=CODE) ---
// Resolve a channel from an invite token that may be either its doc id or its
// inviteCode (share links use the code; legacy in-chat cards use the id).
async function _resolveChannelByInviteToken(token) {
  if (!token) return null;
  const byId = await _resolveChannelData(token);
  if (byId) return byId;
  try {
    const snap = await db.collection('channels').where('inviteCode', '==', token).limit(1).get();
    if (!snap.empty) { const d = snap.docs[0]; return { id: d.id, ...d.data() }; }
  } catch (e) {}
  return null;
}

async function checkChannelInviteUrlParam() {
  if (!currentUser) return;
  const params = new URLSearchParams(window.location.search);
  const token = params.get('joinChannel');
  if (!token) return;

  try {
    window.history.replaceState({}, document.title, window.location.pathname);
  } catch (e) {}

  const chan = await _resolveChannelByInviteToken(token);
  if (!chan) {
    showNotifToast('Invalid or expired channel invite link', 'error');
    return;
  }

  const isSubscribed = (chan.subscriberUids || []).includes(currentUser.uid)
    || chan.ownerUid === currentUser.uid;
  if (isSubscribed) {
    showNotifToast(`✓ You're already following "${chan.name}" — opening…`, 'info');
    selectChannelFeed(chan);
    switchTab('community');
    switchCommunitySubTab('channels');
    return;
  }

  const confirmFollow = await nexaConfirm(`You've been invited to follow the channel "${chan.name}".`, { title: 'Follow channel?', okLabel: 'Follow' });
  if (!confirmFollow) return;

  try {
    await db.collection('channels').doc(chan.id).collection('subscribers').doc(currentUser.uid).set({
      uid: currentUser.uid,
      joinedAt: Date.now()
    });
    await db.collection('channels').doc(chan.id).update({
      subscriberUids: firebase.firestore.FieldValue.arrayUnion(currentUser.uid),
      subscribersCount: firebase.firestore.FieldValue.increment(1)
    });
  } catch (err) {
    showNotifToast('Failed to follow: ' + err.message, 'error');
    return;
  }

  showNotifToast(`✓ Following "${chan.name}"!`, 'success');
  selectChannelFeed({ ...chan, subscriberUids: [...(chan.subscriberUids || []), currentUser.uid] });
  switchTab('community');
  switchCommunitySubTab('channels');
}

// Resolve a group from an invite token that may be its inviteCode (share
// links) or its doc id (legacy in-chat cards / direct links).
async function _resolveGroupByInviteToken(token) {
  if (!token) return null;
  try {
    const snap = await db.collection('groups').where('inviteCode', '==', token).limit(1).get();
    if (!snap.empty) { const d = snap.docs[0]; return { id: d.id, ...d.data() }; }
  } catch (e) {}
  try {
    const doc = await db.collection('groups').doc(token).get();
    if (doc.exists) return { id: doc.id, ...doc.data() };
  } catch (e) {}
  return null;
}

// ?video=<id> deep link (from a shared watch.html link) — opens the Moments →
// Videos feed and jumps straight to that clip.
async function checkVideoUrlParam() {
  if (!currentUser) return;
  const params = new URLSearchParams(window.location.search);
  const vid = params.get('video');
  if (!vid) return;
  try {
    window.history.replaceState({}, document.title, window.location.pathname);
  } catch (e) {}
  switchTab('stories');
  // A shared Moment must land in the Moments feed; the id lives in `videos`
  // either way, so without the kind it opens the video feed and shows nothing.
  if (params.get('kind') === 'photo') {
    if (typeof openHomeMoments === 'function') openHomeMoments();
    if (window.NexaVideos && window.NexaVideos.openFocus) {
      window.NexaVideos.openFocus(vid, { kind: 'photo', hostId: 'nexaMomentsRoot' });
    }
    return;
  }
  if (typeof openHomeVideos === 'function') openHomeVideos();
  if (window.NexaVideos) {
    if (window.NexaVideos.openFocus) window.NexaVideos.openFocus(vid);
    else window.NexaVideos.open(vid);
  }
}

/* ?post=<channelId>_<postId> deep link (from a shared channel post).
   Mirrors checkVideoUrlParam: strip the param, open the channel feed, then
   scroll to the post and flash it. The feed listener only loads the newest 40
   posts, so a shared OLDER post is fetched directly and PINNED into the feed
   instead of being reported as missing — it exists, it just fell out of the
   window. */
function parseChannelPostToken(token) {
  const t = String(token || '');
  const cut = t.indexOf('_');
  if (cut <= 0 || cut === t.length - 1) return null;
  const channelId = t.slice(0, cut);
  const postId = t.slice(cut + 1);
  // Firestore auto-ids are alphanumeric; anything else is a malformed link.
  if (!/^[A-Za-z0-9]+$/.test(channelId) || !/^[A-Za-z0-9]+$/.test(postId)) return null;
  return { channelId, postId };
}

/** Wait (briefly) for the channel feed to paint the given post. */
function waitForChannelPostEl(postId, timeoutMs) {
  const deadline = Date.now() + (timeoutMs || 4000);
  return new Promise(resolve => {
    const tick = () => {
      const el = document.getElementById('post_' + postId);
      if (el) return resolve(el);
      if (Date.now() > deadline) return resolve(null);
      setTimeout(tick, 120);
    };
    tick();
  });
}

async function checkChannelPostUrlParam() {
  if (!currentUser) return;
  const params = new URLSearchParams(window.location.search);
  const parsed = parseChannelPostToken(params.get('post'));
  if (!parsed) return;

  try {
    window.history.replaceState({}, document.title, window.location.pathname);
  } catch (e) {}

  const chan = await _resolveChannelData(parsed.channelId);
  if (!chan) {
    showNotifToast('That post is no longer available', 'error');
    return;
  }

  // Opening a channel feed requires access, same as any other route into it.
  const isSubscribed = (chan.subscriberUids || []).includes(currentUser.uid)
    || chan.ownerUid === currentUser.uid;
  if (!isSubscribed && chan.isPublic === false) {
    showNotifToast('🚫 This post is in a private channel', 'error');
    return;
  }

  switchTab('community');
  switchCommunitySubTab('channels');
  selectChannelFeed(chan);

  // If the post is inside the loaded window the listener paints it quickly.
  let el = await waitForChannelPostEl(parsed.postId, 2500);
  if (!el) {
    // Older than the 40-post window: fetch just that post and pin it in.
    try {
      const snap = await db.collection('channels').doc(chan.id)
        .collection('posts').doc(parsed.postId).get();
      if (!snap.exists) {
        showNotifToast('That post is no longer available', 'error');
        return;
      }
      pinChannelPost({ id: snap.id, ...snap.data() });
      const posts = window._nexaChannelPostsCache || [];
      renderChannelPostsList([Object.assign({ id: snap.id, ...snap.data() }, { _pinned: true })].concat(posts));
      el = await waitForChannelPostEl(parsed.postId, 2000);
    } catch (e) {
      console.warn('checkChannelPostUrlParam error:', e);
      showNotifToast('Could not open that post', 'error');
      return;
    }
  }
  if (el) {
    el.classList.add('channel-post-shared');
    flashMsgEl(el);
  }
}

async function checkProfileUrlParam() {
  if (!currentUser) return;
  const params = new URLSearchParams(window.location.search);
  const token = params.get('profile');
  if (!token) return;
  try { window.history.replaceState({}, document.title, window.location.pathname); } catch (e) {}
  // Wait briefly for the users directory so the common case is a read-free
  // resolve; nexaProfileOpen falls back to a single query for strangers.
  let tries = 0;
  while ((!allUsersData || !allUsersData.length) && tries < 10) {
    await new Promise(r => setTimeout(r, 300));
    tries++;
  }
  nexaProfileOpen(token);
}

async function checkGroupInviteUrlParam() {
  if (!currentUser) return;
  const params = new URLSearchParams(window.location.search);
  const token = params.get('joinGroup');
  if (!token) return;

  // Clean URL parameter without page reload
  try {
    window.history.replaceState({}, document.title, window.location.pathname);
  } catch (e) {}

  try {
    const group = await _resolveGroupByInviteToken(token);
    if (!group) {
      showNotifToast('Invalid or expired group invite link', 'error');
      return;
    }

    // Already a member? Say so instead of silently re-joining (which would
    // also inflate membersCount).
    const memSnap = await db.collection('groups').doc(group.id).collection('members').doc(currentUser.uid).get();
    const isMember = memSnap.exists
      || (group.memberUids || []).includes(currentUser.uid)
      || group.ownerUid === currentUser.uid
      || group.createdBy === currentUser.uid;
    if (isMember) {
      showNotifToast(`✓ You're already in "${group.name}" — opening…`, 'info');
      switchTab('community');
      switchCommunitySubTab('groups');
      selectGroupChat(group);
      return;
    }

    const confirmJoin = await nexaConfirm(`You've been invited to join the group "${group.name}".`, { title: 'Join group?', okLabel: 'Join' });
    if (!confirmJoin) return;

    const myName = document.getElementById('myName')?.textContent || currentUser.displayName || 'Member';
    await db.collection('groups').doc(group.id).collection('members').doc(currentUser.uid).set({
      uid: currentUser.uid,
      displayName: myName,
      photo: currentUser.photoURL || 'https://i.imgur.com/HeIi0wU.png',
      role: 'member',
      joinedAt: Date.now()
    });

    await db.collection('groups').doc(group.id).update({
      memberUids: firebase.firestore.FieldValue.arrayUnion(currentUser.uid),
      membersCount: firebase.firestore.FieldValue.increment(1)
    });

    await postGroupSystemMessage(group.id, `${myName} joined the group`);

    showNotifToast(`✓ Joined "${group.name}"!`, 'success');
    switchTab('community');
    switchCommunitySubTab('groups');
    group.membersCount = (group.membersCount || 0) + 1;
    selectGroupChat(group);
  } catch (err) {
    console.error('Error joining group via invite link:', err);
    showNotifToast('Failed to join group: ' + err.message, 'error');
  }
}

// Expose groups list for forward feature
window._userGroups = window._userGroups || [];

// Consolidated Header Info Button Click Handler
function handleHeaderInfoClick() {
  if (currentChatMode === 'group' && selectedGroup) {
    if (typeof openGroupInfo === 'function') openGroupInfo();
  } else if (currentChatMode === 'channel' && selectedChannel) {
    if (typeof openChannelInfo === 'function') openChannelInfo();
  } else if (selectedUser) {
    if (typeof openChatInfo === 'function') openChatInfo();
  }
}

/* =========================================================================
   MESSAGE TRANSLATION (translate-on-receive)
   -------------------------------------------------------------------------
   Each device translates whatever it DISPLAYS into its owner's chosen
   language, so "every message I receive shows in my language and vice versa"
   needs no knowledge of anyone else's language — my friend picking English
   is what makes MY messages appear in English on their screen. Works
   identically for 1:1, groups and channels.

   Engine: free MyMemory API, with Google's public gtx endpoint as fallback.
   Both live behind translateText(), so swapping in a paid Google/DeepL
   proxy later is a one-function change. No API key, no backend deploy.

   Every result is cached (memory + localStorage) keyed by text+target, so a
   message is translated at most once per device. Nothing is ever written to
   Firestore.
   ========================================================================= */
const NEXA_LANGS = [
  { code: 'en', label: 'English', name: 'English' },
  { code: 'fr', label: 'Français', name: 'French' }
];
const NEXA_LANG_DEFAULT = 'en';
const NEXA_TRANSLATE_CACHE_MAX = 400;
const _translateCache = new Map();   // `${from}|${to}|${text}` -> translated string
const _translateInFlight = new Map();   // cache key -> in-flight Promise (dedupe)
const _translateQueue = [];             // pending jobs while the limit is full
const TRANSLATE_MAX_CONCURRENCY = 3;
let _translateActive = 0;
let _translateCacheDirty = false;
let _translateCacheSaveTimer = null;

function langLabel(code) {
  const l = NEXA_LANGS.find(x => x.code === code);
  return l ? l.label : String(code || '').toUpperCase();
}
function langEnglishName(code) {
  const l = NEXA_LANGS.find(x => x.code === code);
  return l ? l.name : String(code || '').toUpperCase();
}

// ── Settings (device-local, like theme/wallpaper) ──────────────────────────
function getUserLang() {
  try {
    const v = localStorage.getItem('nexa_translate_lang');
    return NEXA_LANGS.some(l => l.code === v) ? v : NEXA_LANG_DEFAULT;
  } catch (e) { return NEXA_LANG_DEFAULT; }
}
function getAutoTranslate() {
  try { return localStorage.getItem('nexa_translate_auto') !== '0'; } catch (e) { return true; }
}
function getShowOriginal() {
  try { return localStorage.getItem('nexa_translate_show_original') === '1'; } catch (e) { return false; }
}
function setUserLang(code) {
  if (!NEXA_LANGS.some(l => l.code === code)) return;
  try { localStorage.setItem('nexa_translate_lang', code); } catch (e) {}
  renderMessageList();
  if (typeof renderGroupMessageList === 'function' && currentGroupMessages) renderGroupMessageList(currentGroupMessages);
  if (typeof renderChannelPostsList === 'function' && window._nexaChannelPostsCache) renderChannelPostsList(window._nexaChannelPostsCache);
  if (typeof updateLanguageUI === 'function') updateLanguageUI();
}
function setAutoTranslate(on) {
  try { localStorage.setItem('nexa_translate_auto', on ? '1' : '0'); } catch (e) {}
  if (typeof updateLanguageUI === 'function') updateLanguageUI();
  renderMessageList();
}
function setShowOriginal(on) {
  try { localStorage.setItem('nexa_translate_show_original', on ? '1' : '0'); } catch (e) {}
  if (typeof updateLanguageUI === 'function') updateLanguageUI();
  renderMessageList();
}

// ── Cache ──────────────────────────────────────────────────────────────────
function loadTranslateCache() {
  if (_translateCache.size) return;
  try {
    const raw = JSON.parse(localStorage.getItem('nexa_translate_cache') || '{}');
    Object.keys(raw).forEach(k => _translateCache.set(k, raw[k]));
  } catch (e) {}
}
function saveTranslateCache() {
  if (!_translateCacheDirty) return;
  _translateCacheDirty = false;
  try {
    const obj = {};
    let n = 0;
    // Newest wins — Map preserves insertion order, so walk backwards.
    const entries = Array.from(_translateCache.entries());
    for (let i = entries.length - 1; i >= 0 && n < NEXA_TRANSLATE_CACHE_MAX; i--, n++) {
      obj[entries[i][0]] = entries[i][1];
    }
    localStorage.setItem('nexa_translate_cache', JSON.stringify(obj));
  } catch (e) {}
}
function putTranslateCache(key, val) {
  _translateCache.set(key, val);
  _translateCacheDirty = true;
  clearTimeout(_translateCacheSaveTimer);
  _translateCacheSaveTimer = setTimeout(saveTranslateCache, 1500);
}

// ── Detection + lookup ─────────────────────────────────────────────────────
function detectLang(text) {
  if (!text || typeof text !== 'string') return '';
  const t = text.trim();
  if (t.length < 2) return '';
  if (/[\u0600-\u06FF]/.test(t)) return 'ar';
  if (/[\u0400-\u04FF]/.test(t)) return 'ru';
  if (/[\u3040-\u30ff]/.test(t)) return 'ja';
  if (/[\u4e00-\u9fff]/.test(t)) return 'zh';
  if (/[\uac00-\ud7af]/.test(t)) return 'ko';
  if (/[\u0900-\u097F]/.test(t)) return 'hi';
  if (/[\u0590-\u05FF]/.test(t)) return 'he';
  // Latin: score common stopwords so English/French (and close cousins) are
  // told apart without an API round-trip.
  const w = t.toLowerCase().split(/[^a-zà-ÿ]+/).filter(Boolean);
  if (!w.length) return '';
  const en = new Set(['the', 'and', 'you', 'are', 'is', 'to', 'of', 'in', 'it', 'that', 'this', 'for', 'on', 'with', 'have', 'what', 'how', 'not', 'but', 'my', 'your', 'me', 'we', 'they', 'she', 'he', 'at', 'be', 'was', 'were', 'will', 'would', 'can', 'do', 'does', 'from', 'about', 'so', 'if', 'just', 'get', 'got', 'there', 'here', 'when', 'where', 'why', 'who', 'all', 'like', 'want', 'need', 'know', 'good', 'well', 'very', 'too', 'also', 'than', 'then', 'them', 'his', 'her', 'out', 'up', 'down', 'over', 'some', 'any', 'no', 'yes', 'okay', 'ok']);
  const fr = new Set(['le', 'la', 'les', 'un', 'une', 'des', 'et', 'est', 'sont', 'tu', 'vous', 'je', 'nous', 'il', 'elle', 'ils', 'elles', 'que', 'qui', 'quoi', 'pour', 'avec', 'dans', 'sur', 'pas', 'ne', 'plus', 'mais', 'ou', 'où', 'ce', 'cette', 'ces', 'mon', 'ma', 'mes', 'ton', 'ta', 'tes', 'son', 'sa', 'ses', 'au', 'aux', 'du', 'de', 'à', 'comment', 'merci', 'bonjour', 'salut', 'bien', 'très', 'tout', 'tous', 'être', 'avoir', 'fait', 'faire', 'dit', 'comme', 'aussi', 'encore', 'déjà', 'oui', 'non', 'aujourd', 'hui', 'demain', 'hier', 'nous', 'vous', 'leur', 'votre', 'notre']);
  let se = 0, sf = 0;
  for (const x of w) { if (en.has(x)) se++; if (fr.has(x)) sf++; }
  if (/[àâäéèêëîïôöùûüÿçœ]/i.test(t) && sf >= se) return 'fr';
  if (se === 0 && sf === 0) return '';  // too ambiguous to guess — treat as unknown
  return sf > se ? 'fr' : 'en';
}

// Skip translating things that aren't prose (URLs, numbers, emoji, code).
function isTranslatableText(text) {
  if (!text || typeof text !== 'string') return false;
  const t = text.trim();
  if (t.length < 2) return false;
  if (/^(https?:\/\/|www\.)\S+$/i.test(t)) return false;
  if (!/[\p{L}]/u.test(t)) return false;           // no letters at all
  if (!/\s/.test(t) && t.length < 4) return false; // single short token
  return true;
}

// ── Engine ─────────────────────────────────────────────────────────────────
// Rate-limit + dedupe so a screenful of messages never hammers the API.
function _enqueueTranslation(job) {
  return new Promise((resolve, reject) => {
    _translateQueue.push({ job, resolve, reject });
    _pumpTranslateQueue();
  });
}
function _pumpTranslateQueue() {
  while (_translateActive < TRANSLATE_MAX_CONCURRENCY && _translateQueue.length) {
    const item = _translateQueue.shift();
    _translateActive++;
    Promise.resolve()
      .then(item.job)
      .then(item.resolve, item.reject)
      .finally(() => { _translateActive--; _pumpTranslateQueue(); });
  }
}

function translateText(text, targetLang, sourceLang) {
  const src = (text || '').trim();
  const from = sourceLang || 'auto';
  const to = targetLang || getUserLang();
  if (!src) return Promise.resolve('');
  loadTranslateCache();
  const key = from + '|' + to + '|' + src;
  if (_translateCache.has(key)) return Promise.resolve(_translateCache.get(key));
  if (_translateInFlight.has(key)) return _translateInFlight.get(key);

  const job = () => _fetchTranslation(src, to, from, key);
  const p = _enqueueTranslation(job).finally(() => _translateInFlight.delete(key));
  _translateInFlight.set(key, p);
  return p;
}

function _fetchTranslation(src, to, from, key) {
  const url = 'https://api.mymemory.translated.net/get?q=' + encodeURIComponent(src.slice(0, 480))
    + '&langpair=' + encodeURIComponent(from) + '|' + encodeURIComponent(to);
  return fetch(url)
    .then(r => r.json())
    .then(j => {
      let out = j && j.responseData && j.responseData.translatedText;
      if (!out || /MYMEMORY WARNING|QUERY LENGTH LIMIT|INVALID/i.test(out)) {
        return translateViaGtx(src, to, from);
      }
      out = decodeHtmlEntities(out);
      if (!out || out.trim().toLowerCase() === src.toLowerCase()) {
        return translateViaGtx(src, to, from);
      }
      putTranslateCache(key, out);
      return out;
    })
    .catch(() => translateViaGtx(src, to, from));
}

function translateViaGtx(text, to, from) {
  const sl = (from && from !== 'auto') ? from : 'auto';
  const url = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=' + sl
    + '&tl=' + to + '&dt=t&q=' + encodeURIComponent(text.slice(0, 1000));
  return fetch(url)
    .then(r => r.json())
    .then(j => {
      if (Array.isArray(j) && Array.isArray(j[0])) {
        const out = j[0].map(seg => (seg && seg[0]) || '').join('');
        if (out && out.trim().toLowerCase() !== text.trim().toLowerCase()) {
          const key = (from || 'auto') + '|' + to + '|' + text.trim();
          putTranslateCache(key, out);
          return out;
        }
      }
      return '';
    })
    .catch(() => '');
}

function decodeHtmlEntities(s) {
  if (!s || s.indexOf('&') === -1) return s;
  return s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, ent) => {
    if (ent.charAt(0) === '#') {
      const code = ent.charAt(1).toLowerCase() === 'x'
        ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10);
      return isNaN(code) ? m : String.fromCharCode(code);
    }
    const map = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
    return map[ent.toLowerCase()] || m;
  });
}

// ── Rendering ──────────────────────────────────────────────────────────────
function translationCacheKey(text, targetLang, sourceLang) {
  return (sourceLang || 'auto') + '|' + (targetLang || getUserLang()) + '|' + String(text || '').trim();
}

// Returns the cached translation for a message, or null when it isn't ready.
function getCachedTranslation(text, targetLang, sourceLang) {
  loadTranslateCache();
  return _translateCache.get(translationCacheKey(text, targetLang, sourceLang)) || null;
}

function buildTranslationStripHtml(msgId, text, targetLang, sourceLang, translated, origText) {
  const fromName = sourceLang ? langEnglishName(sourceLang) : 'another language';
  const toName = langEnglishName(targetLang);
  const arrow = '🌐';
  const head = translated
    ? arrow + ' Translated from ' + escapeHtml(fromName) + ' to ' + escapeHtml(toName)
    : arrow + ' Translating from ' + escapeHtml(fromName) + '…';
  const body = translated
    ? '<div class="msg-translation-text">' + linkify(translated) + '</div>'
    : '<div class="msg-translation-text msg-translation-pending">Translating…</div>';
  const showOrig = translated
    ? '<button class="msg-translation-btn" onclick="event.stopPropagation();toggleShowOriginal(\'' + msgId + '\')">' + (getShowOriginal() ? 'Hide original' : 'Show original') + '</button>'
    : '';
  const originalBlock = (translated && getShowOriginal())
    ? '<div class="msg-translation-original">' + linkify(origText) + '</div>'
    : '';
  return '<div class="msg-translation" data-translation-for="' + msgId + '" data-translated="' + (translated ? '1' : '0') + '">'
    + '<div class="msg-translation-head">' + head + showOrig + '</div>'
    + body + originalBlock
    + '</div>';
}

// Fire a translation for a message and patch the strip in place when it
// lands, so the bubble never has to be re-rendered.
function requestTranslation(msgId, text, targetLang, sourceLang) {
  const cached = getCachedTranslation(text, targetLang, sourceLang);
  if (cached) return;
  translateText(text, targetLang, sourceLang === 'auto' ? '' : sourceLang).then(out => {
    if (!out) { removeTranslationStrip(msgId); return; }
    patchTranslationStrip(msgId, out);
  });
}

function removeTranslationStrip(msgId) {
  document.querySelectorAll('[data-translation-for="' + msgId + '"]').forEach(el => el.remove());
}

function patchTranslationStrip(msgId, translated) {
  document.querySelectorAll('[data-translation-for="' + msgId + '"]').forEach(strip => {
    strip.setAttribute('data-translated', '1');
    const head = strip.querySelector('.msg-translation-head');
    const src = strip.getAttribute('data-source-lang') || '';
    const to = strip.getAttribute('data-target-lang') || getUserLang();
    if (head) {
      head.innerHTML = '🌐 Translated from ' + escapeHtml(src ? langEnglishName(src) : 'another language')
        + ' to ' + escapeHtml(langEnglishName(to))
        + '<button class="msg-translation-btn" onclick="event.stopPropagation();toggleShowOriginal(\'' + msgId + '\')">'
        + (getShowOriginal() ? 'Hide original' : 'Show original') + '</button>';
    }
    const body = strip.querySelector('.msg-translation-text');
    if (body) {
      body.classList.remove('msg-translation-pending');
      body.innerHTML = linkify(translated);
    }
  });
}

function toggleShowOriginal(msgId) {
  setShowOriginal(!getShowOriginal());
}

// Decides whether a given message should get an inline translation strip,
// and returns its markup (or ''). `text` is the raw message text.
function maybeTranslationStrip(msgId, text, fromMe) {
  if (fromMe) return '';                       // never translate your own words
  if (!isTranslatableText(text)) return '';
  const target = getUserLang();
  const src = detectLang(text);
  if (src && src === target) return '';        // already my language
  if (!src && !/\s/.test(text.trim())) return ''; // unknown single token = a name
  if (!src && !getAutoTranslate()) return '';  // can't tell, and auto is off
  const cached = getCachedTranslation(text, target, src);
  const auto = getAutoTranslate();
  if (!cached && !auto) return '';             // unknown language, auto off → skip
  const html = buildTranslationStripHtml(msgId, text, target, src, cached, text);
  if (!cached && auto) requestTranslation(msgId, text, target, src);
  return html;
}

// ── Manual "Translate" action from the long-press menu ─────────────────────
function translateMsg(id) {
  closeCtxMenu();
  const text = getMsgTextById(id);
  if (!text) { showNotifToast('Nothing to translate', 'info'); return; }
  const target = getUserLang();
  const src = detectLang(text);
  if (src && src === target) { showNotifToast('Already in ' + langEnglishName(target), 'info'); return; }
  translateText(text, target, src === 'auto' ? '' : src).then(out => {
    if (!out) { showNotifToast('Translation unavailable right now', 'error'); return; }
    showNotifToast('Translated to ' + langEnglishName(target), 'success');
    const container = document.querySelector('[data-msg-id="' + id + '"]');
    if (container) {
      let strip = container.querySelector('[data-translation-for="' + id + '"]');
      if (!strip) {
        strip = document.createElement('div');
        strip.innerHTML = buildTranslationStripHtml(id, text, target, src, out, text);
        strip = strip.firstChild;
        strip.setAttribute('data-source-lang', src || '');
        strip.setAttribute('data-target-lang', target);
        const bubble = container.querySelector('.bubble');
        if (bubble) bubble.appendChild(strip);
      } else {
        patchTranslationStrip(id, out);
      }
    }
  });
}

function getMsgTextById(id) {
  if (typeof currentChatMode !== 'undefined' && currentChatMode === 'group' && typeof currentGroupMessages !== 'undefined') {
    const m = (currentGroupMessages || []).find(x => x.id === id);
    if (m) return m.text || '';
  }
  if (typeof allMessages !== 'undefined') {
    const m = (allMessages || []).find(x => x.id === id);
    if (m) return m.text || '';
  }
  const posts = window._nexaChannelPostsCache || [];
  const p = posts.find(x => x.id === id);
  return p ? (p.text || '') : '';
}


/* ── Settings → Language UI ─────────────────────────────────────────────── */
function updateLanguageUI() {
  const cur = getUserLang();
  document.querySelectorAll('#langPicker .lang-option').forEach(el => {
    el.classList.toggle('selected', el.getAttribute('data-lang') === cur);
  });
  const at = document.getElementById('autoTranslateToggle');
  if (at) at.classList.toggle('active', getAutoTranslate());
  const so = document.getElementById('showOriginalToggle');
  if (so) so.classList.toggle('active', getShowOriginal());
}
function selectLanguage(code) {
  setUserLang(code);
  updateLanguageUI();
  showNotifToast('Messages will be shown in ' + langEnglishName(code), 'success');
}
function toggleAutoTranslate() {
  setAutoTranslate(!getAutoTranslate());
  updateLanguageUI();
  showNotifToast(getAutoTranslate() ? 'Auto-translate turned on' : 'Auto-translate turned off', 'info');
}
function toggleShowOriginalPref() {
  setShowOriginal(!getShowOriginal());
  updateLanguageUI();
  renderMessageList();
}


/* ── Bridge for the Videos module (nexa-videos.js) ─────────────────────────
   Function declarations (uploadFile, isConnectedTo, escapeHtml, safeMediaUrl,
   linkify, openForwardModal, sendPushNotification…) are already real window
   globals via hoisting. Only the `let`/`const` bindings below need an explicit
   bridge — and the two reassigned caches need LIVE getters (a one-time copy
   would freeze a stale reference). isConnectedTo must NOT go through
   Object.defineProperties (a function declaration already owns that window
   property; redefining it throws and halts init). */
try {
  window.BACKEND_URL = BACKEND_URL;
  /* Synchronous accessor for the cached @handle. getMyUsername() is async and
     awaits a Firestore read; nexa-videos.js needs the value while building a
     video doc, so it reads the cache directly and gets '' until the first
     resolve lands (the watermark falls back to the display name meanwhile). */
  window.nexaMyUsername = function () { try { return _myUsername || ''; } catch (_) { return ''; } };
  Object.defineProperties(window, {
    nexaMyConnections: {
      configurable: true,
      get() { try { return myConnections; } catch (_) { return {}; } }
    },
    nexaCurrentUser: {
      configurable: true,
      get() { try { return currentUser; } catch (_) { return null; } }
    }
  });
} catch (e) { console.warn('Nexa bridge exposure failed', e); }

// ── WhatsApp-style Chat Stickers (Built-in + Custom Image/GIF Upload) ──────
const NEXA_STICKER_PACKS = {
  reactions: [
    { id: 'r_laugh', emoji: '😂', label: 'LMAO', anim: 'bounce' },
    { id: 'r_fire', emoji: '🔥', label: 'FIRE', anim: 'pulse' },
    { id: 'r_love', emoji: '❤️', label: 'LOVE', anim: 'pulse' },
    { id: 'r_clap', emoji: '👏', label: 'RESPECT', anim: 'bounce' },
    { id: 'r_cry', emoji: '😭', label: 'DEAD', anim: 'bounce' },
    { id: 'r_100', emoji: '💯', label: 'REAL', anim: 'pulse' },
    { id: 'r_shock', emoji: '😱', label: 'WHOA', anim: 'wave' },
    { id: 'r_wink', emoji: '😉', label: 'SMOOTH', anim: 'wave' },
    { id: 'r_ok', emoji: '👌', label: 'SHARP', anim: 'pulse' },
    { id: 'r_pray', emoji: '🙏', label: 'PLEASE', anim: 'bounce' },
    { id: 'r_salute', emoji: '🫡', label: 'SALUTE', anim: 'wave' },
    { id: 'r_mind', emoji: '🤯', label: 'WILD', anim: 'pulse' }
  ],
  vibes: [
    { id: 'v_wave', emoji: '👋', label: 'HOW FAR', anim: 'wave' },
    { id: 'v_party', emoji: '🎉', label: 'TURN UP', anim: 'bounce' },
    { id: 'v_crown', emoji: '👑', label: 'BOSS', anim: 'pulse' },
    { id: 'v_cool', emoji: '😎', label: 'CHILL', anim: 'wave' },
    { id: 'v_money', emoji: '💸', label: 'BIG BAG', anim: 'bounce' },
    { id: 'v_star', emoji: '🤩', label: 'STAR', anim: 'pulse' },
    { id: 'v_music', emoji: '🎶', label: 'VIBE', anim: 'wave' },
    { id: 'v_sleep', emoji: '😴', label: 'GOODNIGHT', anim: 'pulse' },
    { id: 'v_coffee', emoji: '☕', label: 'MORNING', anim: 'wave' },
    { id: 'v_rocket', emoji: '🚀', label: 'TO THE TOP', anim: 'bounce' },
    { id: 'v_hug', emoji: '🤗', label: 'BIG HUG', anim: 'pulse' },
    { id: 'v_peace', emoji: '✌️', label: 'PEACE', anim: 'wave' }
  ]
};
let _activeStickerPack = 'reactions';
let _sendingSticker = false;

function _stickerStorageKey(kind) {
  const uid = (currentUser && currentUser.uid) ? currentUser.uid : 'anon';
  return `nexa_${kind}_stickers_${uid}`;
}
function _loadStoredStickers(kind) {
  try {
    const raw = localStorage.getItem(_stickerStorageKey(kind));
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch (e) { return []; }
}
function _saveStoredStickers(kind, arr) {
  try { localStorage.setItem(_stickerStorageKey(kind), JSON.stringify(arr)); } catch (e) {}
}

function toggleStickerDrawer(e) {
  if (e) e.stopPropagation();
  const drawer = document.getElementById('chatStickerDrawer');
  if (!drawer) return;
  const open = drawer.classList.toggle('open');
  if (open) {
    const attachMenu = document.getElementById('attachMenu');
    if (attachMenu) attachMenu.classList.remove('open');
    renderStickerDrawer();
    if (window.lucide) {
      try { lucide.createIcons({ root: drawer }); } catch (err) {}
    }
  }
}

function closeStickerDrawer() {
  const drawer = document.getElementById('chatStickerDrawer');
  if (drawer) drawer.classList.remove('open');
}

function selectStickerPack(pack) {
  _activeStickerPack = pack || 'reactions';
  document.querySelectorAll('#csdTabs .csd-tab').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.pack === _activeStickerPack);
  });
  renderStickerDrawer();
}

// Set window.NEXA_GIPHY_API_KEY (or save a free key from developers.giphy.com)
// to enable live GIPHY trending & search inside the chat GIFs tab.
let _giphyResults = [];
let _giphyQuery = '';
let _giphyDebounce = null;
let _giphyLoading = false;

const NEXA_DEFAULT_GIPHY_KEY = 'KBK6Qp7Cztqy1yxoewof6VCzkCrhiaBv';

function _getGiphyKey() {
  try {
    return String(window.NEXA_GIPHY_API_KEY || localStorage.getItem('nexa_giphy_api_key') || NEXA_DEFAULT_GIPHY_KEY || '').trim();
  } catch (e) { return NEXA_DEFAULT_GIPHY_KEY; }
}

function saveGiphyApiKey() {
  const inp = document.getElementById('csdGiphyKeyInp');
  const key = inp ? inp.value.trim() : '';
  if (!key) {
    if (typeof showNotifToast === 'function') showNotifToast('Paste your GIPHY API key first.', 'info');
    return;
  }
  try { localStorage.setItem('nexa_giphy_api_key', key); } catch (e) {}
  if (typeof showNotifToast === 'function') showNotifToast('GIPHY key saved!', 'success');
  fetchGiphyGifs(_giphyQuery);
}

function handleGiphySearchInput(val) {
  _giphyQuery = String(val || '');
  clearTimeout(_giphyDebounce);
  _giphyDebounce = setTimeout(() => fetchGiphyGifs(_giphyQuery), 350);
}

async function fetchGiphyGifs(query) {
  const key = _getGiphyKey();
  if (!key) { renderStickerDrawer(); return; }
  _giphyLoading = true;
  renderStickerDrawer();
  try {
    const q = String(query || '').trim();
    const endpoint = q
      ? `https://api.giphy.com/v1/gifs/search?api_key=${encodeURIComponent(key)}&q=${encodeURIComponent(q)}&limit=20&rating=pg-13`
      : `https://api.giphy.com/v1/gifs/trending?api_key=${encodeURIComponent(key)}&limit=20&rating=pg-13`;
    const res = await fetch(endpoint);
    if (!res.ok) throw new Error('GIPHY HTTP ' + res.status);
    const data = await res.json();
    _giphyResults = (data && Array.isArray(data.data) ? data.data : []).map(g => {
      const imgs = g.images || {};
      const url = (imgs.fixed_width && imgs.fixed_width.url) || (imgs.downsized && imgs.downsized.url) || (imgs.original && imgs.original.url) || '';
      const thumb = (imgs.fixed_width_small && imgs.fixed_width_small.url) || url;
      return url ? { id: 'gp_' + g.id, url, thumb, label: (g.title || 'GIF').slice(0, 20) } : null;
    }).filter(Boolean);
  } catch (err) {
    console.warn('GIPHY search failed:', err);
    _giphyResults = [];
    if (typeof showNotifToast === 'function') showNotifToast('Could not load GIPHY results. Check key or connection.', 'error');
  } finally {
    _giphyLoading = false;
    if (_activeStickerPack === 'gifs') renderStickerDrawer();
  }
}

function renderStickerDrawer() {
  const grid = document.getElementById('csdGrid');
  if (!grid) return;

  if (_activeStickerPack === 'gifs') {
    const key = _getGiphyKey();
    const savedGifs = _loadStoredStickers('gifs');

    // Keep the search input mounted in place so typing / debounced fetches NEVER
    // recreate the input or kick focus away mid-search.
    let bar = grid.querySelector('#csdGiphyBar');
    let body = grid.querySelector('#csdGiphyBody');
    if (!bar || !body) {
      grid.innerHTML =
        `<div class="csd-gif-bar" id="csdGiphyBar">` +
          `<input type="search" id="csdGiphySearchInp" class="csd-gif-inp" value="${escapeHtml(_giphyQuery)}" placeholder="Search GIPHY GIFs…" oninput="handleGiphySearchInput(this.value)" onkeydown="if(event.key==='Enter'){clearTimeout(_giphyDebounce);fetchGiphyGifs(this.value);}">` +
          `<button type="button" class="csd-gif-btn" onclick="clearTimeout(_giphyDebounce);fetchGiphyGifs(document.getElementById('csdGiphySearchInp').value)">Search</button>` +
          `<button type="button" class="csd-gif-btn" style="background:var(--bg-3);color:var(--text-0);" onclick="triggerCustomStickerUpload()">Upload</button>` +
        `</div>` +
        `<div id="csdGiphyBody" style="display:contents;"></div>`;
      bar = grid.querySelector('#csdGiphyBar');
      body = grid.querySelector('#csdGiphyBody');
    } else {
      const inp = bar.querySelector('#csdGiphySearchInp');
      if (inp && document.activeElement !== inp && inp.value !== _giphyQuery) {
        inp.value = _giphyQuery;
      }
    }

    if (!key) {
      const keySetup = `<div class="csd-giphy-setup">
        <div style="font-size:12px;color:var(--text-2);line-height:1.4;">To enable live <strong>GIPHY</strong> search, paste a free API key from <a href="https://developers.giphy.com/" target="_blank" rel="noopener noreferrer" style="color:var(--primary);">developers.giphy.com</a>:</div>
        <div class="csd-gif-bar" style="margin:6px 0 0;">
          <input type="text" id="csdGiphyKeyInp" class="csd-gif-inp" placeholder="GIPHY API key…" onkeydown="if(event.key==='Enter')saveGiphyApiKey()">
          <button type="button" class="csd-gif-btn" onclick="saveGiphyApiKey()">Save</button>
        </div>
        <div class="csd-gif-bar" style="margin:8px 0 0;">
          <input type="url" id="csdGifUrlInp" class="csd-gif-inp" placeholder="Or paste a direct .gif link…" onkeydown="if(event.key==='Enter')saveGifFromUrl()">
          <button type="button" class="csd-gif-btn" style="background:var(--bg-3);color:var(--text-0);" onclick="saveGifFromUrl()">Add</button>
        </div>
      </div>`;
      const savedHtml = savedGifs.map((s, idx) => `
        <button type="button" class="csd-item" onclick="sendStickerFromDrawer(${idx})" title="${escapeHtml(s.label || 'GIF')}">
          <button type="button" class="csd-del" onclick="event.stopPropagation();deleteSavedGif(${idx})" title="Remove">×</button>
          <img class="csd-thumb" src="${safeMediaUrl(s.url)}" alt="${escapeHtml(s.label || 'GIF')}" loading="lazy">
        </button>
      `).join('');
      body.innerHTML = keySetup + savedHtml;
      return;
    }

    if (!_giphyResults.length && !_giphyLoading && !_giphyQuery) {
      setTimeout(() => { if (_activeStickerPack === 'gifs' && !_giphyLoading && !_giphyResults.length) fetchGiphyGifs(''); }, 0);
    }

    if (_giphyLoading) {
      body.innerHTML = `<div class="csd-empty">Searching GIPHY…</div>`;
      return;
    }

    const displayList = _giphyResults.length ? _giphyResults : savedGifs;
    if (!displayList.length) {
      body.innerHTML = `<div class="csd-empty">No GIFs found. Try another search or upload one.</div>`;
      return;
    }

    body.innerHTML = displayList.map((s, idx) => `
      <button type="button" class="csd-item" onclick="sendGiphyOrSavedGif(${idx})" title="${escapeHtml(s.label || 'GIF')}">
        ${_giphyResults.length ? '' : `<button type="button" class="csd-del" onclick="event.stopPropagation();deleteSavedGif(${idx})" title="Remove">×</button>`}
        <img class="csd-thumb" src="${safeMediaUrl(s.thumb || s.url)}" alt="${escapeHtml(s.label || 'GIF')}" loading="lazy">
      </button>
    `).join('') + `<div class="csd-giphy-attr">Powered by GIPHY</div>`;
    return;
  }

  let items = [];
  if (_activeStickerPack === 'recent') items = _loadStoredStickers('recent');
  else if (_activeStickerPack === 'custom') items = _loadStoredStickers('custom');
  else items = NEXA_STICKER_PACKS[_activeStickerPack] || NEXA_STICKER_PACKS.reactions;

  if (!items.length) {
    const msg = _activeStickerPack === 'custom'
      ? 'Tap + to create a custom sticker with text, emoji, or image — or upload a GIF!'
      : 'No recent stickers yet. Tap a sticker to send it!';
    grid.innerHTML = `<div class="csd-empty">${escapeHtml(msg)}</div>`;
    return;
  }

  grid.innerHTML = items.map((s, idx) => {
    const isCustom = _activeStickerPack === 'custom';
    const delBtn = isCustom
      ? `<button type="button" class="csd-del" onclick="event.stopPropagation();deleteCustomSticker(${idx})" title="Remove">×</button>`
      : '';
    if (s.url) {
      return `<button type="button" class="csd-item" onclick="sendStickerFromDrawer(${idx})" title="${escapeHtml(s.label || 'Sticker')}">
        ${delBtn}
        <img class="csd-thumb" src="${safeMediaUrl(s.url)}" alt="${escapeHtml(s.label || 'Sticker')}" loading="lazy">
      </button>`;
    }
    return `<button type="button" class="csd-item" onclick="sendStickerFromDrawer(${idx})" title="${escapeHtml(s.label || 'Sticker')}">
      <span class="csd-emoji">${escapeHtml(s.emoji || '😊')}</span>
      ${s.label ? `<span class="csd-label">${escapeHtml(s.label)}</span>` : ''}
    </button>`;
  }).join('');
}

function sendGiphyOrSavedGif(idx) {
  const list = _giphyResults.length ? _giphyResults : _loadStoredStickers('gifs');
  const item = list[idx];
  if (item) sendChatSticker({ id: item.id, url: item.url, label: item.label || 'GIF' });
}

function sendStickerFromDrawer(idx) {
  let items = [];
  if (_activeStickerPack === 'recent') items = _loadStoredStickers('recent');
  else if (_activeStickerPack === 'custom') items = _loadStoredStickers('custom');
  else if (_activeStickerPack === 'gifs') items = _loadStoredStickers('gifs');
  else items = NEXA_STICKER_PACKS[_activeStickerPack] || NEXA_STICKER_PACKS.reactions;
  const item = items[idx];
  if (item) sendChatSticker(item);
}

function saveGifFromUrl() {
  const inp = document.getElementById('csdGifUrlInp');
  const raw = inp ? inp.value.trim() : '';
  if (!raw || !/^https?:\/\//i.test(raw)) {
    if (typeof showNotifToast === 'function') showNotifToast('Paste a valid https:// GIF link.', 'error');
    return;
  }
  const gifs = _loadStoredStickers('gifs');
  gifs.unshift({ id: 'g_' + Date.now(), url: raw, label: 'GIF' });
  _saveStoredStickers('gifs', gifs.slice(0, 40));
  if (inp) inp.value = '';
  renderStickerDrawer();
  if (typeof showNotifToast === 'function') showNotifToast('GIF added!', 'success');
}

function deleteSavedGif(idx) {
  const gifs = _loadStoredStickers('gifs');
  gifs.splice(idx, 1);
  _saveStoredStickers('gifs', gifs);
  renderStickerDrawer();
}

// ── WhatsApp-style Sticker Maker (Canvas: Image + Text + Emoji → PNG) ──────
let _smImg = null;
let _smColor = '#ffffff';
let _smEmoji = '';

function openStickerMaker() {
  closeStickerDrawer();
  const modal = document.getElementById('stickerMakerModal');
  if (!modal) return;
  _smImg = null;
  _smEmoji = '';
  _smColor = '#ffffff';
  const txt = document.getElementById('smTextInput');
  if (txt) txt.value = '';
  const pos = document.getElementById('smTextPos');
  if (pos) pos.value = 'bottom';
  document.querySelectorAll('#smColorSwatches .sm-swatch').forEach(b => {
    b.classList.toggle('active', b.dataset.color === '#ffffff');
  });
  modal.classList.add('open');
  renderStickerMakerCanvas();
}

function closeStickerMaker() {
  const modal = document.getElementById('stickerMakerModal');
  if (modal) modal.classList.remove('open');
}

function smHandleImage(e) {
  const file = e && e.target && e.target.files ? e.target.files[0] : null;
  if (e && e.target) e.target.value = '';
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (ev) => {
    const img = new Image();
    img.onload = () => { _smImg = img; renderStickerMakerCanvas(); };
    img.src = ev.target.result;
  };
  reader.readAsDataURL(file);
}

function smClearImage() {
  _smImg = null;
  renderStickerMakerCanvas();
}

function smSetColor(color, btn) {
  _smColor = color || '#ffffff';
  document.querySelectorAll('#smColorSwatches .sm-swatch').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');
  renderStickerMakerCanvas();
}

function smPickEmoji(emoji) {
  _smEmoji = emoji || '';
  renderStickerMakerCanvas();
}

function renderStickerMakerCanvas() {
  const canvas = document.getElementById('stickerMakerCanvas');
  if (!canvas || !canvas.getContext) return;
  const ctx = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;
  ctx.clearRect(0, 0, W, H);

  if (_smImg) {
    // Rounded cover crop inside 512×512 with subtle white sticker border
    const pad = 18;
    const size = W - pad * 2;
    const r = 48;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(pad + r, pad);
    ctx.arcTo(pad + size, pad, pad + size, pad + size, r);
    ctx.arcTo(pad + size, pad + size, pad, pad + size, r);
    ctx.arcTo(pad, pad + size, pad, pad, r);
    ctx.arcTo(pad, pad, pad + size, pad, r);
    ctx.closePath();
    ctx.clip();
    const scale = Math.max(size / _smImg.width, size / _smImg.height);
    const dw = _smImg.width * scale;
    const dh = _smImg.height * scale;
    ctx.drawImage(_smImg, (W - dw) / 2, (H - dh) / 2, dw, dh);
    ctx.restore();
    ctx.lineWidth = 10;
    ctx.strokeStyle = 'rgba(255,255,255,0.92)';
    ctx.beginPath();
    ctx.moveTo(pad + r, pad);
    ctx.arcTo(pad + size, pad, pad + size, pad + size, r);
    ctx.arcTo(pad + size, pad + size, pad, pad + size, r);
    ctx.arcTo(pad, pad + size, pad, pad, r);
    ctx.arcTo(pad, pad, pad + size, pad, r);
    ctx.closePath();
    ctx.stroke();
  }

  if (_smEmoji) {
    ctx.save();
    ctx.font = _smImg ? '120px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif' : '220px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(_smEmoji, W / 2, _smImg ? H * 0.34 : H * 0.44);
    ctx.restore();
  }

  const txtEl = document.getElementById('smTextInput');
  const text = txtEl ? txtEl.value.trim() : '';
  if (text) {
    const posEl = document.getElementById('smTextPos');
    const pos = posEl ? posEl.value : 'bottom';
    const y = pos === 'top' ? 88 : pos === 'center' ? H / 2 : H - 84;
    ctx.save();
    ctx.font = '900 58px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 12;
    ctx.strokeStyle = _smColor === '#0f172a' ? '#ffffff' : '#0f172a';
    ctx.strokeText(text, W / 2, y, W - 56);
    ctx.fillStyle = _smColor;
    ctx.fillText(text, W / 2, y, W - 56);
    ctx.restore();
  }
}

async function smSaveSticker() {
  const canvas = document.getElementById('stickerMakerCanvas');
  const btn = document.getElementById('smSaveBtn');
  const txtEl = document.getElementById('smTextInput');
  const label = (txtEl && txtEl.value.trim()) ? txtEl.value.trim().slice(0, 14) : 'Sticker';
  if (!_smImg && !_smEmoji && !(txtEl && txtEl.value.trim())) {
    if (typeof showNotifToast === 'function') showNotifToast('Add an image, emoji, or text first.', 'info');
    return;
  }
  if (!canvas) return;
  if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; }
  try {
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('Could not export sticker');
    const file = new File([blob], `nexa-sticker-${Date.now()}.png`, { type: 'image/png' });
    const url = await uploadFile(file, null, { noBar: true });
    if (!url) throw new Error('Upload returned no URL');
    const custom = _loadStoredStickers('custom');
    custom.unshift({ id: 'c_' + Date.now(), url, label });
    _saveStoredStickers('custom', custom.slice(0, 40));
    closeStickerMaker();
    const drawer = document.getElementById('chatStickerDrawer');
    if (drawer) drawer.classList.add('open');
    selectStickerPack('custom');
    if (typeof showNotifToast === 'function') showNotifToast('Sticker created!', 'success');
  } catch (err) {
    console.error('smSaveSticker failed:', err);
    if (typeof showNotifToast === 'function') showNotifToast('Could not save sticker.', 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Save Sticker'; }
  }
}

async function sendChatSticker(item) {
  if (!item || !currentUser || _sendingSticker) return;
  const inGroup = (typeof currentChatMode !== 'undefined' && currentChatMode === 'group' && typeof selectedGroup !== 'undefined' && selectedGroup);
  if (!inGroup && !selectedUser) {
    if (typeof showNotifToast === 'function') showNotifToast('Open a chat first to send a sticker.', 'info');
    return;
  }

  _sendingSticker = true;
  closeStickerDrawer();

  // Record in Recent (deduped, capped at 18)
  const key = item.id || item.url || item.emoji;
  const recent = _loadStoredStickers('recent').filter(x => (x.id || x.url || x.emoji) !== key);
  recent.unshift(item);
  _saveStoredStickers('recent', recent.slice(0, 18));

  const now = Date.now();
  const payload = {
    type: 'sticker',
    createdAt: now,
    stickerLabel: item.label || 'Sticker'
  };
  if (item.url) payload.stickerUrl = item.url;
  else {
    payload.stickerEmoji = item.emoji || '😊';
    if (item.anim) payload.stickerAnim = item.anim;
  }

  // Carry active reply metadata when replying with a sticker.
  if (typeof messageRepliedTo !== 'undefined' && messageRepliedTo) {
    payload.replyTo = messageRepliedTo.id;
    payload.replyToFrom = messageRepliedTo.from || messageRepliedTo.senderUid || '';
    payload.replyToName = messageRepliedTo.senderName || (payload.replyToFrom === currentUser.uid ? 'You' : (selectedUser && selectedUser.displayName) || 'User');
    payload.replyToText = replyPreviewLabel(messageRepliedTo);
  }

  try {
    if (inGroup) {
      payload.senderUid = currentUser.uid;
      payload.senderName = currentUser.displayName || 'Member';
      await db.collection('groups').doc(selectedGroup.id).collection('messages').add(payload);
      clearReply();
      if (typeof updateGroupPreview === 'function') {
        updateGroupPreview(selectedGroup.id, 'Sticker', currentUser.uid, now);
      }
    } else {
      const toUid = selectedUser.uid;
      payload.from = currentUser.uid;
      payload.to = toUid;
      payload.read = isSelfChat();
      await db.collection('chats').add(payload);
      clearReply();
      latestMsgTime[toUid] = now;
      latestMsgText[toUid] = 'Sticker';
      if (deletedChats && deletedChats[toUid]) {
        delete deletedChats[toUid];
        try { localStorage.setItem(`nexa_deleted_${currentUser.uid}`, JSON.stringify(deletedChats)); } catch (e) {}
      }
      if (typeof saveLatestTimestamps === 'function') saveLatestTimestamps();
      if (typeof scheduleRender === 'function') scheduleRender();
    }
  } catch (err) {
    console.error('sendChatSticker failed:', err);
    if (typeof showNotifToast === 'function') showNotifToast('Could not send sticker.', 'error');
  } finally {
    _sendingSticker = false;
  }
}

function triggerCustomStickerUpload() {
  const input = document.getElementById('customStickerInput');
  if (input) input.click();
}

async function handleCustomStickerUpload(e) {
  const file = e && e.target && e.target.files ? e.target.files[0] : null;
  if (e && e.target) e.target.value = '';
  if (!file) return;
  if (!/^image\//.test(file.type)) {
    if (typeof showNotifToast === 'function') showNotifToast('Please pick an image or GIF file.', 'error');
    return;
  }
  if (file.size > 5 * 1024 * 1024) {
    if (typeof showNotifToast === 'function') showNotifToast('Sticker must be under 5 MB.', 'error');
    return;
  }
  try {
    if (typeof showNotifToast === 'function') showNotifToast('Uploading sticker…', 'info');
    const url = await uploadFile(file, null, { noBar: true });
    if (!url) throw new Error('Upload returned no URL');
    const custom = _loadStoredStickers('custom');
    const entry = { id: 'c_' + Date.now(), url, label: (file.name || 'Sticker').replace(/\.[^.]+$/, '').slice(0, 14) };
    custom.unshift(entry);
    _saveStoredStickers('custom', custom.slice(0, 40));
    selectStickerPack('custom');
    if (typeof showNotifToast === 'function') showNotifToast('Sticker saved!', 'success');
  } catch (err) {
    console.error('handleCustomStickerUpload failed:', err);
    if (typeof showNotifToast === 'function') showNotifToast('Sticker upload failed.', 'error');
  }
}

function deleteCustomSticker(idx) {
  const custom = _loadStoredStickers('custom');
  custom.splice(idx, 1);
  _saveStoredStickers('custom', custom);
  renderStickerDrawer();
}

document.addEventListener('click', (ev) => {
  const drawer = document.getElementById('chatStickerDrawer');
  if (!drawer || !drawer.classList.contains('open')) return;
  if (drawer.contains(ev.target)) return;
  const btn = document.getElementById('stickerToggleBtn');
  if (btn && btn.contains(ev.target)) return;
  drawer.classList.remove('open');
});
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape') closeStickerDrawer();
});
