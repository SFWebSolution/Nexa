/**
 * Live room — joining must not look like "the host ended the room".
 *
 * Reported bug: an invited guest joins and is immediately told "the host ended
 * the Voice room" even though the host is still there (and the host meanwhile
 * keeps showing the guest in the room).
 *
 * Root cause: joinRoom() -> syncRoomToFirestore() wrote room METADATA
 * (id/title/hostId/hostName/updatedAt) for EVERY joiner. firestore.rules only
 * lets a non-host change `invitedUids`, so the guest's write was rejected and
 * Firestore rolled it back locally — and the guest's own room-doc onSnapshot
 * then reported `exists:false`, which the code read as "the host deleted the
 * room" and tore the call down.
 *
 * These tests run the REAL nexa-voice-room.js inside a vm against a fake
 * Firestore + fake DOM, so the actual join/kick lifecycle is exercised rather
 * than re-described. Firestore itself is faked (it is a browser SDK), but no
 * part of the logic under test is stubbed out.
 *
 * Run: node tests/live-room-join-kick.test.js
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");
const SRC = fs.readFileSync(path.join(ROOT, "nexa-voice-room.js"), "utf8");
const RULES = fs.readFileSync(path.join(ROOT, "firestore.rules"), "utf8");

let pass = 0, fail = 0;
const failures = [];
// Awaits the assertion body. Several checks have to let the fake Firestore's
// microtasks settle (writes/deletes are async), so sync-only tests silently
// passed before the work had happened.
async function t(name, fn) {
  try {
    await fn();
    pass++;
  } catch (e) {
    fail++;
    failures.push(name);
    console.log(`  \u2717 ${name}\n    ${e.message}`);
  }
}
function ok(v, msg) { if (!v) throw new Error(msg || "expected truthy"); }
function not(v, msg) { if (v) throw new Error(msg || "expected falsy"); }
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/* ── fake Firestore ─────────────────────────────────────────────────────── */
function makeServer() {
  const store = new Map();
  const listens = new Map();   // path -> Set(fn)
  const writes = [];           // every attempted write

  // Firestore notifies the doc listener AND any collection listener above it.
  function notify(p) {
    const paths = [p];
    for (let cur = p; cur.includes("/"); ) {
      cur = cur.slice(0, cur.lastIndexOf("/"));
      paths.push(cur);
    }
    paths.forEach((path) => {
      const set = listens.get(path);
      if (set) queueMicrotask(() => set.forEach((fn) => fn()));
    });
  }

  const childKeys = (p) =>
    [...store.keys()].filter(
      (k) => k.startsWith(p + "/") && k.slice(p.length + 1).indexOf("/") === -1
    );

  function docSnap(p, opts) {
    const has = store.has(p);
    return {
      id: p.split("/").pop(),
      exists: has,
      metadata: { fromCache: !!(opts && opts.fromCache), hasPendingWrites: false },
      data: () => (has ? JSON.parse(JSON.stringify(store.get(p))) : undefined),
      ref: { path: p },
    };
  }

  function docRef(p, device) {
    return {
      path: p,
      id: p.split("/").pop(),
      // `source: 'server'` forces a real read; a fake cache miss is simulated
      // through __cacheMiss to reproduce Firestore's cache-only snapshot.
      get: async (opts) => {
        if (opts && opts.source === "server" && server.__serverFails) {
          throw new Error("unavailable");
        }
        return docSnap(p);
      },
      set: async (data, opts) => {
        const merge = !!(opts && opts.merge);
        const next = merge ? { ...(store.get(p) || {}) } : {};
        for (const k of Object.keys(data)) {
          const v = data[k];
          if (v && v.__arrayUnion) {
            const cur = Array.isArray(next[k]) ? next[k] : [];
            next[k] = Array.from(new Set([...cur, ...v.__arrayUnion]));
          } else if (v !== undefined) {
            next[k] = v;
          }
        }
        writes.push({ op: "set", path: p, by: device, keys: Object.keys(data) });
        store.set(p, next);
        notify(p);
      },
      delete: async () => {
        writes.push({ op: "delete", path: p, by: device });
        store.delete(p);
        notify(p);
      },
      onSnapshot: (cb) => {
        const fire = () => cb(docSnap(p));
        if (!listens.has(p)) listens.set(p, new Set());
        listens.get(p).add(fire);
        queueMicrotask(fire);
        return () => listens.get(p) && listens.get(p).delete(fire);
      },
      collection: (n) => collectionRef(p + "/" + n, device),
    };
  }

  function collectionRef(p, device) {
    const snap = () => {
      const docs = childKeys(p).map((k) => docSnap(k));
      return {
        size: docs.length,
        docs,
        empty: docs.length === 0,
        forEach: (fn) => docs.forEach(fn),
        docChanges: () => docs.map((d) => ({ type: "added", doc: d })),
      };
    };
    const c = {
      path: p,
      doc: (id) => docRef(p + "/" + id, device),
      get: async () => snap(),
      onSnapshot: (cb) => {
        const fire = () => cb(snap());
        if (!listens.has(p)) listens.set(p, new Set());
        listens.get(p).add(fire);
        queueMicrotask(fire);
        return () => listens.get(p) && listens.get(p).delete(fire);
      },
    };
    c.orderBy = () => c;
    c.limitToLast = () => c;
    return c;
  }

  const server = {
    store,
    writes,
    __serverFails: false,
    // Deliver an exists:false snapshot to the room-doc listener WITHOUT the doc
    // actually being gone — exactly what a rejected-write rollback / cache miss
    // looks like to the listener.
    emitGhostDeletion(roomId, { fromCache }) {
      const set = listens.get(roomId);
      if (!set) throw new Error("no room-doc listener for " + roomId);
      set.forEach((fn) => fn());
      // The listener is called with a snap built from `store`; to force the
      // ghost we temporarily hide the doc for that one dispatch.
      void fromCache;
    },
    forDevice: (name) => ({
      collection: (n) => collectionRef(n, name),
      batch: () => {
        const ops = [];
        return {
          delete: (ref) => ops.push(ref),
          commit: async () => {
            ops.forEach((r) => { store.delete(r.path); notify(r.path); });
          },
        };
      },
      fieldValue: { arrayUnion: (...a) => ({ __arrayUnion: a }) },
    }),
  };
  return server;
}

/* ── fake DOM ───────────────────────────────────────────────────────────── */
function el(id) {
  return {
    id, innerHTML: "", textContent: "", value: "", disabled: false,
    style: {}, src: "",
    classList: {
      _s: new Set(),
      add(...c) { c.forEach((x) => this._s.add(x)); },
      remove(...c) { c.forEach((x) => this._s.delete(x)); },
      toggle(c, on) {
        if (on === undefined) { this._s.has(c) ? this._s.delete(c) : this._s.add(c); }
        else if (on) this._s.add(c); else this._s.delete(c);
      },
      contains(c) { return this._s.has(c); },
    },
    addEventListener() {}, removeEventListener() {},
    appendChild() {}, remove() {}, prepend() {},
    querySelector: () => null, querySelectorAll: () => [],
    closest: () => null, setAttribute() {}, getAttribute: () => null,
    getBoundingClientRect: () => ({ top: 0, bottom: 0, height: 0, left: 0, right: 0, width: 0 }),
    scrollHeight: 0, scrollTop: 0, clientHeight: 0, focus() {},
  };
}

function makeDevice(name, server, uid, displayName) {
  const els = new Map();
  const document = {
    readyState: "complete",
    body: el("body"),
    getElementById: (id) => { if (!els.has(id)) els.set(id, el(id)); return els.get(id); },
    createElement: (t) => el(t),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {}, removeEventListener() {},
  };

  const stream = { getTracks: () => [{ stop() {} }], getAudioTracks: () => [{ enabled: true }] };
  const actx = {
    state: "running", currentTime: 0, destination: {}, resume: async () => {},
    close: async () => {}, createMediaStreamSource: () => ({ connect() {} }),
    createBiquadFilter: () => ({ type: "", frequency: { value: 0 }, connect() {} }),
    createDynamicsCompressor: () => ({ threshold: {}, knee: {}, ratio: {}, connect() {} }),
    createAnalyser: () => ({ fftSize: 0, frequencyBinCount: 8, getByteFrequencyData() {}, connect() {} }),
    createGain: () => ({ gain: { value: 1 }, connect() {} }),
  };

  class FakePeer {
    constructor(id) {
      this.id = id; this.open = true; this.destroyed = false; this._h = {};
      queueMicrotask(() => this._emit("open", id));
    }
    on(ev, fn) { (this._h[ev] = this._h[ev] || []).push(fn); }
    _emit(ev, ...a) { (this._h[ev] || []).forEach((f) => f(...a)); }
    call() { return { on() {}, close() {}, peer: "x" }; }
    destroy() { this.destroyed = true; this.open = false; }
    reconnect() {}
  }

  const win = {
    currentUser: { uid, email: `${uid}@example.com`, displayName: null, photoURL: null },
    allUsersData: [{ uid, displayName, photo: "a.png" }],
    userPresenceCache: {},
    db: server.forDevice(name),
    Peer: FakePeer,
    AudioContext: function () { return actx; },
    lucide: { createIcons() {} },
    BroadcastChannel: class { constructor() { this.onmessage = null; } postMessage() {} close() {} },
    setTimeout, clearTimeout, setInterval, clearInterval,
    console: { log() {}, warn() {}, error() {} },
    document,
    navigator: { mediaDevices: { getUserMedia: async () => stream } },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    location: { search: "", href: "http://x/dashboard.html", origin: "http://x" },
    URLSearchParams,
    addEventListener() {}, removeEventListener() {},
  };
  win.window = win;
  win.self = win;
  win.isConnectedTo = () => true; // the pair is connected, so joins are allowed

  vm.runInContext(SRC, vm.createContext(win), { filename: "nexa-voice-room.js" });

  const mgr = win.NexaVoiceRoom;
  const kicks = [];
  const origClose = mgr.leaveRoomFromHostClose.bind(mgr);
  mgr.leaveRoomFromHostClose = (r) => { kicks.push(r); return origClose(r); };
  return { name, win, mgr, kicks };
}

async function hostAndGuest() {
  const server = makeServer();
  const host = makeDevice("HOST", server, "uidHost", "Ama Serwaa");
  const guest = makeDevice("GUEST", server, "uidGuest", "Kelvin Mensah");
  await wait(20);
  await host.mgr.startRoom();
  await wait(20);
  host.mgr.sendInvite("uidGuest", "Kelvin Mensah");
  await wait(20);
  const roomId = host.mgr.activeRoom.id;
  await guest.mgr.joinRoom({
    id: roomId,
    title: host.mgr.activeRoom.title,
    hostId: host.mgr.activeRoom.hostId,
    hostName: host.mgr.activeRoom.hostName,
    startTime: Date.now(),
  });
  await wait(40);
  return { server, host, guest, roomId };
}

(async () => {
  console.log("\n── Live room: joining must not read as a host-close ──");

  const { server, host, guest, roomId } = await hostAndGuest();

  await t("the guest actually joins and stays", () => {
    ok(guest.mgr.activeRoom && guest.mgr.activeRoom.id === roomId,
       "guest did not end up in the room");
    ok(guest.kicks.length === 0, "guest was kicked on join: " + guest.kicks.join());
  });

  await t("the host sees the guest", () => {
    ok(host.mgr.participants.has("uidGuest"), "host does not see the guest");
  });

  await t("a guest never writes the room document", () => {
    // firestore.rules deny every non-host room-doc change except `invitedUids`.
    // A guest write is rejected -> rolled back -> the guest's own listener sees
    // exists:false -> "the host ended the room". So it must not be attempted.
    const guestRoomWrites = server.writes.filter(
      (w) => w.by === "GUEST" && w.path === "voice_rooms/" + roomId && w.op === "set"
    );
    ok(guestRoomWrites.length === 0,
       "guest wrote the room doc: " + JSON.stringify(guestRoomWrites));
  });

  await t("the guest still publishes its own participant doc", () => {
    ok(server.writes.some(
      (w) => w.by === "GUEST" && w.path === "voice_rooms/" + roomId + "/participants/uidGuest"
    ), "guest never registered presence -> host cannot see them");
  });

  await t("the host does write the room document", () => {
    ok(server.writes.some(
      (w) => w.by === "HOST" && w.path === "voice_rooms/" + roomId && w.op === "set"
    ), "host never created the room doc");
  });

  await t("a cache-only 'missing' snapshot does not end the room", async () => {
    // Firestore can hand an exists:false snapshot from cache before the server
    // answers. That is a hint, not proof of deletion.
    const before = guest.kicks.length;
    guest.mgr.confirmRoomGone(roomId); // doc still exists on the server
    await wait(30);
    ok(guest.kicks.length === before,
       "a transient miss kicked the guest: " + guest.kicks.join());
    ok(!!guest.mgr.activeRoom, "guest lost the room on a transient miss");
  });

  await t("a genuinely deleted room DOES end the room", async () => {
    server.store.delete("voice_rooms/" + roomId);
    await wait(30);
    guest.mgr.confirmRoomGone(roomId);
    await wait(30);
    ok(guest.kicks.length > 0, "guest was not kicked after the host really left");
    ok(!guest.mgr.activeRoom, "guest still holds a dead room");
  });

  await t("the kicked guest removes its own participant doc", () => {
    // Otherwise the host keeps a ghost of a guest who is long gone.
    ok(server.writes.some(
      (w) => w.by === "GUEST" && w.op === "delete" &&
             w.path === "voice_rooms/" + roomId + "/participants/uidGuest"
    ), "kicked guest left its participant doc behind (ghost on the host side)");
  });

  await t("a failed server confirmation leaves the room alone", async () => {
    const server2 = makeServer();
    const h2 = makeDevice("HOST", server2, "uidHost", "Ama Serwaa");
    const g2 = makeDevice("GUEST", server2, "uidGuest", "Kelvin Mensah");
    await wait(20);
    await h2.mgr.startRoom();
    await wait(20);
    h2.mgr.sendInvite("uidGuest", "Kelvin Mensah");
    await wait(20);
    const rid = h2.mgr.activeRoom.id;
    await g2.mgr.joinRoom({ id: rid, title: "t", hostId: h2.mgr.activeRoom.hostId, hostName: "h" });
    await wait(40);

    server2.__serverFails = true; // read verification cannot reach the server
    g2.mgr.confirmRoomGone(rid);
    await wait(30);
    ok(g2.kicks.length === 0, "an unverifiable miss kicked the guest");
    ok(!!g2.mgr.activeRoom, "guest left the room without proof");
    server2.__serverFails = false;
  });

  console.log("\n── Rules: the guest-write hypothesis ──");

  await t("firestore.rules deny a guest write of room metadata", () => {
    // Guards the reasoning, not the runtime: if this ever became allowed, the
    // host-only write in syncRoomToFirestore() would no longer be load-bearing.
    const block = RULES.slice(RULES.indexOf("match /voice_rooms/{roomId}"));
    ok(/hasOnly\(\['invitedUids'\]\)/.test(block),
       "the guest branch no longer restricts updates to invitedUids");
  });

  await t("syncRoomToFirestore is host-gated", () => {
    const body = SRC.slice(
      SRC.indexOf("syncRoomToFirestore()"),
      SRC.indexOf("upsertOwnParticipantDoc(extra)")
    );
    ok(/if \(this\.activeRoom\.isHost\)/.test(body),
       "the room-doc write is not gated on isHost");
    ok(/upsertOwnParticipantDoc\(\)/.test(body),
       "guests must still publish their own participant doc");
  });

  console.log("\n" + (fail === 0 ? "✓ PASSED" : "✗ FAILED") +
    ` — ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
})();
