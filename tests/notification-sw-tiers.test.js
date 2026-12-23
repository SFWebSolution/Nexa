/*
 * Executes the REAL service-worker push handler from firebase-messaging-sw.js
 * against a stubbed SW global, to prove the tier split actually holds:
 * low-priority events must reach history but never call showNotification.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const swSrc = fs.readFileSync(path.join(ROOT, 'firebase-messaging-sw.js'), 'utf8');
const tierSrc = fs.readFileSync(path.join(ROOT, 'nexa-notif-tier.js'), 'utf8');

let pass = 0, fail = 0;
const ok = (n, c, d) => {
  if (c) { pass++; console.log('  \u2713 ' + n); }
  else { fail++; console.log('  \u2717 ' + n + (d ? '  >> ' + d : '')); }
};

async function runCase(data, prefs) {
  const shown = [];
  const logged = [];

  const listeners = {};
  const sandbox = {
    self: null,
    console,
    setTimeout: () => {},
    clearTimeout: () => {},
    importScripts: () => {},
    Promise, JSON, Date, Object, Array, String, Number, Math,
  };
  sandbox.self = sandbox;
  sandbox.window = sandbox;

  // SW registration surface
  sandbox.registration = {
    showNotification: async (t, o) => { shown.push({ title: t, options: o }); },
    getNotifications: async () => [],
  };
  sandbox.addEventListener = (evt, fn) => { listeners[evt] = fn; };
  sandbox.clients = { claim: async () => {}, matchAll: async () => [] };
  // The worker initialises Firebase at load time; stub the compat SDK.
  sandbox.firebase = {
    initializeApp: () => {},
    messaging: () => ({
      onBackgroundMessage: () => {},
      setBackgroundMessageHandler: () => {},
    }),
  };
  // Minimal fake IndexedDB: records every add() so history writes are
  // observable without a real browser.
  sandbox.indexedDB = {
    open: () => {
      const req = {};
      setTimeout(() => {
        req.result = {
          objectStoreNames: { contains: () => true },
          close: () => {},
          transaction: () => {
            const tx = {};
            tx.objectStore = () => ({
              add: (row) => { sandbox.__logged.push(row); },
              count: () => { const r = { result: 0 }; setTimeout(() => r.onsuccess && r.onsuccess(), 0); return r; },
              openCursor: () => { const r = {}; setTimeout(() => r.onsuccess && r.onsuccess(), 0); return r; },
            });
            setTimeout(() => tx.oncomplete && tx.oncomplete(), 0);
            return tx;
          },
        };
        req.onsuccess && req.onsuccess();
      }, 0);
      return req;
    },
  };
  sandbox.caches = {
    open: async (name) => ({
      match: async () => ({ json: async () => prefs }),
      put: async () => {},
    }),
    keys: async () => [],
    delete: async () => {},
  };

  const ctx = vm.createContext(sandbox);
  // Load the shared classifier first (the SW does importScripts of it).
  vm.runInContext(tierSrc, ctx);
  // Provide the SW's helpers that the handler calls.
  vm.runInContext(`
    self.__logged = [];
  `, ctx);
  sandbox.__logged = logged;

  vm.runInContext(swSrc, ctx);

  const handler = listeners.push;
  if (!handler) throw new Error('no push listener registered');

  // The listener hands its async work to event.waitUntil(); capture and await
  // it, otherwise the assertions run before the handler has finished.
  let pending = null;
  try {
    await handler({
      data: { json: () => ({ data: data }), text: () => '' },
      waitUntil: (p) => { pending = p; },
    });
    if (pending) await pending;
  } catch (e) {
    console.log('   !! handler threw: ' + (e && e.message));
  }
  return { shown, logged: sandbox.__logged,
           prefs: sandbox.__prefsSeen,
           tier: sandbox.__tierSeen,
           showOs: sandbox.__showOsSeen };
}

(async () => {
  console.log('\n1. Low priority (follow) — history only');
  {
    const r = await runCase(
      { title: 'Ada started following you', body: 'x', kind: 'follow', isFollow: 'true', senderUid: 'u2' },
      { high: true, normal: true, low: false });
    ok('a follow does NOT buzz the phone', r.shown.length === 0, 'shown=' + r.shown.length);
    ok('a follow IS recorded in history', r.logged.length === 1, 'logged=' + r.logged.length);
  }

  console.log('\n2. High priority (direct message) — buzzes');
  {
    const r = await runCase(
      { title: 'Ada', body: 'hey', kind: 'message', senderUid: 'u2', messageId: 'm1' },
      { high: true, normal: true, low: false });
    ok('a direct message DOES buzz the phone', r.shown.length === 1, 'shown=' + r.shown.length);
    ok('a direct message IS also in history', r.logged.length === 1, 'logged=' + r.logged.length);
  }

  console.log('\n3. High priority (@mention) — buzzes');
  {
    const r = await runCase(
      { title: '🔔 Ada mentioned you', body: 'hey', kind: 'mention', isMention: 'true', senderUid: 'u2' },
      { high: true, normal: true, low: false });
    ok('an @mention DOES buzz the phone', r.shown.length === 1, 'shown=' + r.shown.length);
  }

  console.log('\n4. Low tier forced ON by preference — buzzes');
  {
    const r = await runCase(
      { title: 'Ada started following you', body: 'x', kind: 'follow', isFollow: 'true', senderUid: 'u2' },
      { high: true, normal: true, low: true });
    ok('with low:true the follow DOES buzz', r.shown.length === 1, 'shown=' + r.shown.length);
  }

  console.log('\n5. A call always rings regardless of tier');
  {
    const r = await runCase(
      { title: 'Incoming Call', body: 'x', kind: 'channel', isCall: 'true', senderUid: 'u2' },
      { high: false, normal: false, low: false });
    ok('a call rings even with everything off', r.shown.length === 1, 'shown=' + r.shown.length);
  }

  console.log('\n6. Channel broadcast is low → history only');
  {
    const r = await runCase(
      { title: 'News', body: 'post', kind: 'channel', senderUid: 'u2' },
      { high: true, normal: true, low: false });
    ok('a channel post does NOT buzz', r.shown.length === 0, 'shown=' + r.shown.length);
    ok('a channel post IS in history', r.logged.length === 1, 'logged=' + r.logged.length);
  }

  console.log('\n' + (fail ? '\u2717 FAILED' : '\u2713 PASSED') + ' \u2014 ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();
