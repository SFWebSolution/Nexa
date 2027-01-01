// =====================================================
// NEXA MESSENGER - FIREBASE MESSAGING & UNIFIED SERVICE WORKER
// =====================================================
// Handles FCM Push Notifications (Foreground, Background, App Closed)
// and PWA asset caching.

importScripts("https://www.gstatic.com/firebasejs/10.7.1/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/10.7.1/firebase-messaging-compat.js");
// Shared importance classifier - the page and this worker MUST agree on what
// counts as important, so the rule table lives in one file rather than being
// reimplemented on each side.
importScripts("/nexa-notif-tier.js");

firebase.initializeApp({
  apiKey: "AIzaSyBczCrV1vpJB_0DTsbBDupTXQuEV7l5IDg",
  authDomain: "mel-odix.firebaseapp.com",
  projectId: "mel-odix",
  storageBucket: "mel-odix.firebasestorage.app",
  messagingSenderId: "217595352090",
  appId: "1:217595352090:web:56696fd53ae5bb59d2eda3"
});

const messaging = firebase.messaging();

/* Which tiers may buzz the phone, as the user configured them.

   A service worker has NO localStorage, so the page mirrors the setting into
   Cache Storage (same origin, visible to both) and this reads it back. Cache
   rather than a message round-trip because a push can arrive long after the
   page was closed - there is nobody to ask.

   A missing entry returns null so the caller applies the module defaults, not
   "push everything": an event the user muted must not come back because a read
   failed. */
const NEXA_TIER_PREFS_URL = "/__nexa_tier_prefs";

async function nexaReadTierPrefs() {
  try {
    if (!self.caches) return null;
    const cache = await caches.open("nexa-notif-prefs");
    const res = await cache.match(NEXA_TIER_PREFS_URL);
    if (!res) return null;
    return await res.json();
  } catch (e) {
    return null;
  }
}

// ─── Single notification path (background) ───
// For data-only FCM messages there are two ways the SW can learn about a
// push: the native "push" event and Firebase's onBackgroundMessage wrapper.
// Handling BOTH made each message produce 2+ notifications. We keep ONLY the
// native push handler (the reliable path for data-only messages) and DROP
// onBackgroundMessage entirely so one message = one notification.
/* Accepts only an in-app path. Rejects absolute URLs, protocol-relative
   `//host`, any scheme, and backslashes. */
function nexaSafePath(value) {
  const s = String(value == null ? "" : value);
  if (!s.startsWith("/") || s.startsWith("//")) return "";
  if (s.includes(":") || /[\s\\]/.test(s)) return "";
  return s.slice(0, 512);
}
self.addEventListener("push", (event) => {
  /* waitUntil() MUST be registered synchronously inside the listener.
     The tier preference lives in Cache Storage (see nexaReadTierPrefs),
     so the decision is async - but awaiting it here before calling
     waitUntil() would let the browser finish the event first and tear
     the worker down mid-notification. Hand the whole job over instead. */
  event.waitUntil(nexaHandlePush(event));
});

async function nexaHandlePush(event) {
  console.log("[firebase-messaging-sw.js] Native push event received:", event);

  let payload = {};
  if (event.data) {
    try {
      payload = event.data.json();
    } catch (e) {
      payload = { data: { body: event.data.text() } };
    }
  }

  // Display-notification payloads already get rendered automatically by the
  // Firebase Messaging SDK's own push listener (and by the page when it is
  // visible). Rendering them here as well produced TWO notifications per
  // message. The backend sends data-only messages, so this branch only guards
  // against an explicit `notification` payload from any other sender.
  if (payload.notification) return;

  const data = payload.data || {};

  const title = data.title || "Nexa Messenger";
  const body = data.body || "You have received a new message";
  const icon = data.icon || "/icon-192.png";
  const badge = data.badge || "/icon-192.png";
  const isCall = title.includes("Call") || data.isCall === "true";

  /* Importance tier decides whether this becomes an OS notification.
     Everything still goes into the history queue below - the split exists
     so ambient activity (views, follows, broadcast fan-out) waits for the
     user in Notification History instead of buzzing the phone.
     Classification is shared with the page via /nexa-notif-tier.js so the
     two can never disagree about what is important. */
  const tierApi = self.NexaNotifTier;
  const tier = tierApi ? tierApi.nexaNotifTier({
    kind: data.kind || "",
    isMention: data.isMention,
    mentionAll: data.mentionAll,
    isConnect: data.isConnect,
    isFollow: data.isFollow,
    isVideo: data.isVideo,
    isStory: data.isStory,
    isGroup: data.isGroup
  }) : "high";
  const showOs = isCall || !tierApi || tierApi.nexaNotifShouldPush(tier, await nexaReadTierPrefs());

  // Stable tag per message so duplicate pushes (e.g. the same message sent to
  // multiple of the user's FCM tokens) COLLAPSE into a single notification
  // instead of stacking. Calls use a fixed tag so an incoming call replaces
  // any prior call notification.
  const msgId = data.messageId || data.msgId || (data.senderUid ? (data.senderUid + "_" + (data.timestamp || Date.now())) : null);
  const tag = isCall ? "nexa-incoming-call" : (data.tag || (msgId ? ("nexa-msg-" + msgId) : ("nexa-msg-" + (data.senderUid || Date.now()))));

  const options = {
    body: body,
    icon: icon,
    badge: badge,
    sound: isCall ? "/iphone.mp3" : null,
    tag: tag,
    data: data,
    renotify: false,
    requireInteraction: isCall ? true : false,
    vibrate: isCall ? [500, 250, 500, 250, 500, 250, 500, 250, 500] : [200, 100, 200],
    actions: isCall ? [
      { action: "answer", title: "📞 Answer Call" },
      { action: "decline", title: "❌ Decline" }
    ] : [
      { action: "open", title: "Open Chat" },
      { action: "dismiss", title: "Dismiss" }
    ]
  };

  // A push that lands while the app is closed used to exist ONLY as an OS
  // notification — it never reached the in-app Notification History, so
  // activity that happened overnight was simply absent from the feed. Park a
  // compact copy here; the page drains it on next boot (nexa-notif-flush).
  // IndexedDB, not Cache: this is per-event data, not a response body.
  //
  // Recorded FIRST and independently of the tier. The history entry is the half
  // that must never depend on the decision to buzz - gating it would turn a
  // low-priority event into no event at all.
  await nexaLogPush(data, title, body);

  /* A low-priority event must NOT buzz the device - recording it above is all
     it gets. `showOs` comes from the tier plus the user's preference; a call
     always rings. */
  if (showOs) {
    await self.registration.showNotification(title, options);
  }

  // Auto-dismiss after 10 seconds so the user doesn't have to clear it
  // manually (WhatsApp-style). Calls keep requireInteraction and are NOT
  // auto-dismissed (they need a deliberate answer/decline).
  if (showOs && !isCall) {
    setTimeout(() => {
      self.registration.getNotifications({ tag: tag }).then(notifs => {
        notifs.forEach(n => n.close());
      }).catch(() => {});
    }, 10000);
  }
}

// NOTE: onBackgroundMessage is intentionally NOT registered. It wraps the same
// push event as the handler above and would create duplicate notifications.

// ─── Push log (drained by the page on next boot) ───
// Small IndexedDB queue of pushes that arrived while no page was open. The app
// reads it via nexa-notif-flush, files the rows into Notification History, then
// clears them. Capped so a long-offline device cannot grow it without bound.
const NEXA_PUSH_DB = "nexa-pushlog";
const NEXA_PUSH_STORE = "pushes";
const NEXA_PUSH_MAX = 200;

function nexaOpenPushDb() {
  return new Promise((resolve, reject) => {
    if (!self.indexedDB) return reject(new Error("no indexedDB"));
    const req = indexedDB.open(NEXA_PUSH_DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(NEXA_PUSH_STORE)) {
        db.createObjectStore(NEXA_PUSH_STORE, { keyPath: "id", autoIncrement: true });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function nexaLogPush(data, title, body) {
  try {
    // Calls are not history: they are transient by nature and the app rings
    // for them live. Nothing to remember.
    const isCall = title.includes("Call") || data.isCall === "true";
    if (isCall) return;

    const db = await nexaOpenPushDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(NEXA_PUSH_STORE, "readwrite");
      const store = tx.objectStore(NEXA_PUSH_STORE);
      store.add({
        title: String(title || "").slice(0, 120),
        body: String(body || "").slice(0, 240),
        data: data || {},
        /* WHO this push was for. Without it the queue is anonymous and
           the first account to open the app drains every other
           account's pushes into its own history - the "notification
           arrived on my phone but the history showed up on my other
           account on the PC" bug. Older pushes have no uid; they are
           kept under "" and never shown to anyone. */
        uid: String((data && data.recipientUid) || ""),
        at: Number(data.timestamp) || Date.now()
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    // Trim to the newest NEXA_PUSH_MAX rows.
    await new Promise((resolve) => {
      const tx = db.transaction(NEXA_PUSH_STORE, "readwrite");
      const store = tx.objectStore(NEXA_PUSH_STORE);
      const countReq = store.count();
      countReq.onsuccess = () => {
        const excess = countReq.result - NEXA_PUSH_MAX;
        if (excess <= 0) return resolve();
        let removed = 0;
        const cur = store.openCursor();
        cur.onsuccess = () => {
          const c = cur.result;
          if (!c || removed >= excess) return resolve();
          c.delete();
          removed++;
          c.continue();
        };
        cur.onerror = () => resolve();
      };
      countReq.onerror = () => resolve();
      tx.oncomplete = () => resolve();
    });
    db.close();
  } catch (e) {
    /* the OS notification already landed; losing a log row is acceptable */
  }
}

// The page asks for the pushes that are ITS OWN while it was closed.
//
// Scoped by uid: one browser profile can hold several Nexa accounts, and
// the queue is shared between them. Handing every row to whoever opens
// first is what leaked one account's activity into another's history.
// Rows written before uid stamping existed (uid === "") are deliberately
// never returned - we cannot prove they belong to the caller, and guessing
// is exactly the bug.
async function nexaReadPushes(uid) {
  const db = await nexaOpenPushDb();
  const rows = await new Promise((resolve, reject) => {
    const tx = db.transaction(NEXA_PUSH_STORE, "readonly");
    const req = tx.objectStore(NEXA_PUSH_STORE).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
  db.close();
  if (!uid) return [];
  return rows.filter((r) => r && r.uid === uid);
}

// Clears only the rows that were handed out. A blanket clear() would wipe
// pushes still queued for a DIFFERENT account in this browser profile.
async function nexaClearPushes(ids) {
  const db = await nexaOpenPushDb();
  await new Promise((resolve) => {
    const tx = db.transaction(NEXA_PUSH_STORE, "readwrite");
    const store = tx.objectStore(NEXA_PUSH_STORE);
    if (Array.isArray(ids)) {
      ids.forEach((id) => { try { store.delete(id); } catch (e) {} });
    } else {
      store.clear();
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
  db.close();
}

self.addEventListener("message", (event) => {
  const msg = event.data || {};
  if (msg.type !== "nexa-notif-flush") return;
  const port = event.ports && event.ports[0];
  const reply = (payload) => { try { if (port) port.postMessage(payload); } catch (e) {} };

  event.waitUntil(
    nexaReadPushes(msg.uid)
      .then((rows) => {
        reply({ ok: true, rows: rows });
        return nexaClearPushes(rows.map((r) => r && r.id));
      })
      .catch((e) => reply({ ok: false, error: String(e && e.message || e), rows: [] }))
  );
});

// ─── Handle Notification Clicks ───
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  if (event.action === "dismiss" || event.action === "decline") return;

  // Only ever open a same-origin path. `click_action` comes from the push
  // payload, and openWindow() would happily follow an absolute URL — that is a
  // notification-phishing primitive (tap a trusted alert, land on an attacker's
  // login page). The backend sanitises it too; this is the second line.
  const rawAction = event.notification.data?.click_action;
  const clickAction = nexaSafePath(rawAction) || "/dashboard.html";
  const notifData = event.notification.data || {};

  event.waitUntil(
    clients.matchAll({ type: "window", includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if (
          (client.url.includes("dashboard.html") || client.url.endsWith("/")) &&
          "focus" in client
        ) {
          // Tell the running app WHERE the tap should land (video / chat /
          // group / profile). The SW can only focus the window; the page
          // routes via nexaOpenNotifTarget. Best-effort — focusing still wins
          // if postMessage is unavailable.
          try { client.postMessage({ type: "nexa-open-notif", data: notifData }); } catch (e) {}
          return client.focus();
        }
      }
      if (clients.openWindow) {
        return clients.openWindow(clickAction);
      }
    })
  );
});

// ─── Service Worker Cache & Lifecycle ───
const CACHE_NAME = 'nexa-v77-viewonce-and-24h-history';
const ASSETS_TO_CACHE = [
  '/',
  '/index.html',
  '/login.html',
  '/signup.html',
  '/dashboard.html',
  '/preview.html',
  '/preview.css',
  '/preview.js',
  '/styles.css',
  '/dashboard.css',
  '/nexa-voice-room.css',
  '/nexa-voice-room.js',
  '/nexa-notif-tier.js',
  '/nexa-videos.css',
  '/nexa-videos.js',
  '/nexa-season.css',
  '/nexa-season.js',
  '/nexa-season-ui.js',
  '/nexa-ios-install.css',
  '/nexa-ios-install.js',
  '/nexa-identity-cooldown.js',
  '/apple-touch-icon-180.png',
  '/watch.html',
  '/firebase.js',
  '/manifest.json',
  '/icon-192.png',
  '/icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(ASSETS_TO_CACHE).catch(() => {}))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames.map((cacheName) => {
          if (cacheName !== CACHE_NAME) {
            return caches.delete(cacheName);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

// Fetch strategy:
//  - HTML navigations: NETWORK-FIRST, so the latest dashboard.html/login.html
//    always load (otherwise the cached page hid code updates until a 2nd reload).
//  - Other static assets: Stale-While-Revalidate for speed.
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  const isNavigation =
    req.mode === 'navigate' ||
    (req.headers.get('accept') || '').includes('text/html') ||
    /\.(html)$/i.test(url.pathname);

  // First-party JS/CSS: NETWORK-FIRST. Stale-While-Revalidate would hand back
  // the previous deploy's code on the first load after an update, so a fix
  // silently didn't apply until a second reload.
  const isFirstPartyCode =
    url.origin === self.location.origin && /\.(js|css)$/i.test(url.pathname);

  if ((isNavigation || isFirstPartyCode) && url.origin === self.location.origin) {
    const networkFetch = fetch(req).then((networkResponse) => {
      if (networkResponse && networkResponse.status === 200) {
        const clone = networkResponse.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)).catch(() => {});
      }
      return networkResponse;
    });

    event.respondWith(
      caches.match(req).then((cached) => {
        if (!cached) {
          return networkFetch.catch((err) => {
            if (isNavigation) {
              return caches.match('/dashboard.html').then((fallback) => fallback || Response.error());
            }
            throw err;
          });
        }
        return new Promise((resolve) => {
          let settled = false;
          const timer = setTimeout(() => {
            if (!settled) {
              settled = true;
              resolve(cached);
            }
          }, 4000);
          networkFetch.then((networkResponse) => {
            clearTimeout(timer);
            if (!settled) {
              settled = true;
              resolve(networkResponse);
            }
          }).catch(() => {
            clearTimeout(timer);
            if (!settled) {
              settled = true;
              resolve(cached);
            }
          });
        });
      })
    );
    return;
  }

  // Serve static UI assets + pinned CDN SDKs (Firebase, Lucide, PeerJS)
  // with Stale-While-Revalidate for instant cold-boot cache hits.
  if (
    url.origin === self.location.origin ||
    url.hostname.includes('gstatic.com') ||
    url.hostname.includes('unpkg.com') ||
    url.hostname.includes('jsdelivr.net')
  ) {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) => {
        return cache.match(req).then((cachedResponse) => {
          const fetchPromise = fetch(req).then((networkResponse) => {
            if (networkResponse && (networkResponse.status === 200 || networkResponse.type === 'opaque')) {
              cache.put(req, networkResponse.clone()).catch(() => {});
            }
            return networkResponse;
          }).catch(() => cachedResponse);

          return cachedResponse || fetchPromise;
        });
      })
    );
  }
});

console.log("✅ Nexa High-Performance Service Worker ready");
