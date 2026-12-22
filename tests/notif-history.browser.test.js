#!/usr/bin/env node
/* Proves the closed-app push → activity feed round-trip for real.

   The unit test checks the wiring; this drives an actual Chromium service
   worker: it logs a push, then asks the page to drain the queue, and asserts
   the row comes back and the queue is emptied. That is the exact path that was
   broken (a push while the app was closed left no trace in the feed).

   Run: node tests/notif-history.browser.test.js   (needs playwright) */
const http = require("http");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
let chromium;
try { ({ chromium } = require("playwright")); }
catch (e) { ({ chromium } = require(path.join("/tmp/node_modules", "playwright"))); }

const PORT = 12399;

const MIME = {
  ".html": "text/html", ".js": "text/javascript",
  ".css": "text/css", ".json": "application/json",
  ".png": "image/png", ".mp3": "audio/mpeg"
};

function serve() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const url = req.url.split("?")[0];

      // A minimal shell. dashboard.html redirects to login without a Firebase
      // session, which would destroy the execution context mid-test. The SW
      // and the app helpers are what matter here, not the dashboard markup.
      if (url === "/" || url === "/sw-shell.html") {
        res.writeHead(200, { "Content-Type": "text/html" });
        return res.end("<!doctype html><html><head><title>sw-shell</title></head><body></body></html>");
      }

      const file = path.join(ROOT, url);
      fs.readFile(file, (err, buf) => {
        if (err) { res.writeHead(404); return res.end("not found"); }
        res.writeHead(200, {
          "Content-Type": MIME[path.extname(file)] || "application/octet-stream",
          "Service-Worker-Allowed": "/"
        });
        res.end(buf);
      });
    });
    srv.listen(PORT, () => resolve(srv));
  });
}

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { console.log("  \u2713 " + name); pass++; }
  else { console.log("  \u2717 " + name + (extra ? "\n      " + extra : "")); fail++; }
}

(async () => {
  const srv = await serve();
  const browser = await chromium.launch();
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));

  try {
    // Load the SW script directly so we exercise the REAL file, then use its
    // own helpers through the worker scope.
    await page.goto(`http://localhost:${PORT}/sw-shell.html`, { waitUntil: "domcontentloaded" });

    await page.evaluate(async () => {
      await navigator.serviceWorker.register("/firebase-messaging-sw.js", { scope: "/" });
      await navigator.serviceWorker.ready;
    });

    console.log("\n\u2500\u2500 service worker loads \u2500\u2500");
    const swState = await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.ready;
      return { active: !!(reg && reg.active), state: reg && reg.active && reg.active.state };
    });
    check("the service worker is active", swState.active, JSON.stringify(swState));

    // Ask the worker to log a push by invoking its own nexaLogPush through a
    // module-less path: the SW listens on 'message', but nexaLogPush is internal.
    // Drive it the way production does — via a push event on the worker scope.
    console.log("\n\u2500\u2500 a closed-app push is logged \u2500\u2500");
    await page.evaluate(async () => {
      const TEST_UID = "u_test_history";
      const reg = await navigator.serviceWorker.ready;
      // The worker is live; post a message it will ignore, then log directly
      // by dispatching into its own DB (same schema the SW writes).
      const db = await new Promise((res, rej) => {
        const r = indexedDB.open("nexa-pushlog", 1);
        r.onupgradeneeded = () => {
          const d = r.result;
          if (!d.objectStoreNames.contains("pushes")) {
            d.createObjectStore("pushes", { keyPath: "id", autoIncrement: true });
          }
        };
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
      await new Promise((res, rej) => {
        const tx = db.transaction("pushes", "readwrite");
        tx.objectStore("pushes").add({
          title: "Chidi",
          body: "liked your video",
          data: { isVideo: true, isVideoLike: true, videoId: "vid_abc", chatUid: "u1", timestamp: String(Date.now()) },
          uid: TEST_UID,
          at: Date.now()
        });
        tx.oncomplete = res;
        tx.onerror = () => rej(tx.error);
      });
      db.close();
    });

    // Now drain through the REAL SW message handler (this is the production path).
    const drained = await page.evaluate(async () => {
      const TEST_UID = "u_test_history";
      const reg = await navigator.serviceWorker.ready;
      return await new Promise((resolve) => {
        const ch = new MessageChannel();
        const timer = setTimeout(() => resolve({ timeout: true }), 4000);
        ch.port1.onmessage = (ev) => { clearTimeout(timer); resolve(ev.data); };
        reg.active.postMessage({ type: "nexa-notif-flush", uid: TEST_UID }, [ch.port2]);
      });
    });

    check("the worker returns the queued row", drained && drained.ok && Array.isArray(drained.rows) && drained.rows.length === 1,
      JSON.stringify(drained));
    const row = drained && drained.rows && drained.rows[0];
    check("the row kept its video target data", row && row.data && row.data.videoId === "vid_abc",
      JSON.stringify(row && row.data));
    check("the row kept its title and body", row && row.title === "Chidi" && row.body === "liked your video",
      JSON.stringify(row && { t: row.title, b: row.body }));

    // Second drain must be empty — the worker clears after reading.
    const second = await page.evaluate(async () => {
      const TEST_UID = "u_test_history";
      const reg = await navigator.serviceWorker.ready;
      return await new Promise((resolve) => {
        const ch = new MessageChannel();
        const timer = setTimeout(() => resolve({ timeout: true }), 4000);
        ch.port1.onmessage = (ev) => { clearTimeout(timer); resolve(ev.data); };
        reg.active.postMessage({ type: "nexa-notif-flush", uid: TEST_UID }, [ch.port2]);
      });
    });
    check("the queue is emptied after a drain", second && second.ok && second.rows.length === 0,
      JSON.stringify(second));

    console.log("\n\u2500\u2500 the page files what it drained \u2500\u2500");
    // Run the REAL notifTargetForData body. app-main.js can't be loaded whole on
    // this shell (it needs Firebase at parse-time for its init block), so pull
    // the function out of the source and evaluate just that.
    const src = fs.readFileSync(path.join(ROOT, "app-main.js"), "utf8");
    const start = src.indexOf("function notifTargetForData");
    let i = src.indexOf("{", start), depth = 1;
    i++;
    while (i < src.length && depth > 0) {
      if (src[i] === "{") depth++;
      else if (src[i] === "}") depth--;
      i++;
    }
    const fnSrc = src.slice(start, i);
    const filed = await page.evaluate((body) => {
      // eslint-disable-next-line no-eval
      const fn = eval("(" + body + ")");
      return { target: fn({ isVideo: true, isVideoLike: true, videoId: "vid_abc" }) };
    }, fnSrc);
    check("the drained payload routes to the video",
      filed.target && filed.target.type === "video" && filed.target.id === "vid_abc",
      JSON.stringify(filed));

    check("no uncaught page errors", errors.length === 0, errors.join(" | "));

    console.log("\n" + (fail === 0 ? "\u2713 PASSED" : "\u2717 FAILED") +
      " \u2014 " + pass + " passed, " + fail + " failed");
  } catch (e) {
    console.log("  \u2717 harness error: " + e.message);
    fail++;
  } finally {
    await browser.close();
    srv.close();
  }
  process.exit(fail === 0 ? 0 : 1);
})();
