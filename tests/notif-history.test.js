#!/usr/bin/env node
/* Notification History = the activity feed.

   The complaint was "history should cover liked videos, comments, replies,
   and tapping it should open that thing". Three things had to be true:
     1. every social event actually records a row (video like/comment/reply/
        share, follow, story reply, messages);
     2. each row carries a target so a tap routes to the content;
     3. pushes that arrive while the app is CLOSED still reach the feed.

   (3) is the one that was silently broken: the service worker showed an OS
   notification and the event vanished. These checks cover the wiring, and
   `tests/notif-history.browser.test.js` proves the SW round-trip for real. */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");

const APP = read("app-main.js");
const VIDEOS = read("nexa-videos.js");
const SW = read("firebase-messaging-sw.js");
const HTML = read("dashboard.html");
const CSS = read("dashboard.css");

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); console.log("  \u2713 " + name); pass++; }
  catch (e) { console.log("  \u2717 " + name + "\n      " + e.message); fail++; }
}
function ok(c, m) { if (!c) throw new Error(m || "assertion failed"); }

/* Pull a top-level function out of app-main.js by brace matching. */
function extractFn(src, name) {
  const patterns = [
    new RegExp("function\\s+" + name + "\\s*\\("),
    new RegExp("window\\." + name + "\\s*=\\s*function\\s*\\(")
  ];
  let start = -1;
  for (const re of patterns) {
    const m = src.match(re);
    if (m) { start = m.index; break; }
  }
  if (start < 0) throw new Error("function not found: " + name);

  // Skip the parameter list before hunting for the body brace: a destructured
  // parameter ({ icon, title, ... }) would otherwise be mistaken for the body.
  let p = src.indexOf("(", start), pdepth = 0;
  do {
    if (src[p] === "(") pdepth++;
    else if (src[p] === ")") pdepth--;
    p++;
  } while (p < src.length && pdepth > 0);

  let i = src.indexOf("{", p), depth = 1;
  i++;
  while (i < src.length && depth > 0) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") depth--;
    i++;
  }
  return src.slice(start, i);
}

/* Strip // and /* *\/ comments so a comment that merely MENTIONS a token
   cannot satisfy or fail an assertion. */
function stripComments(s) {
  return s
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

console.log("\n\u2500\u2500 every social event files a row \u2500\u2500");

t("video likes/comments/replies/shares go through nexaNotifyEvent", () => {
  ok(/function nexaNotifyEvent/.test(APP), "helper must exist");
  // notifyVideoAuthor is the choke point for like + share.
  const fn = extractFn(VIDEOS, "notifyVideoAuthor");
  ok(/window\.nexaNotifyEvent/.test(fn),
    "notifyVideoAuthor must call nexaNotifyEvent so the row is filed");
  /* A post target carries the KIND as well as the id, because Moments and
     videos share the `videos` collection. A bare `type: 'video'` target sent a
     Moment's tap into the video feed, which never contains it. */
  ok(/type:\s*'post'/.test(fn),
    "the row must carry a post target so a tap opens it");
  ok(/kind:/.test(fn),
    "the post target must say which feed owns the id");
});

t("the comment/reply path files a row with a video target", () => {
  const i = VIDEOS.indexOf("replied to your comment");
  ok(i > 0, "reply copy must exist");
  const near = VIDEOS.slice(i - 700, i + 500);
  ok(/nexaNotifyEvent/.test(near), "comments/replies must file a history row");
  ok(/type:\s*'post'/.test(near), "comments/replies must target the post");
});

t("a new follower files a row with a profile target", () => {
  const i = APP.indexOf("'started following you'");
  ok(i > 0);
  const near = APP.slice(i - 400, i + 400);
  ok(/nexaNotifyEvent/.test(near), "follow must file a history row");
  ok(/type: 'profile'/.test(near), "follow must target the profile");
});

t("the foreground push handler files a row", () => {
  const i = APP.indexOf("messaging.onMessage");
  const near = APP.slice(i, i + 900);
  ok(/recordNotificationHistory/.test(near), "foreground pushes must reach the feed");
});

console.log("\n\u2500\u2500 pushes that arrive while the app is closed \u2500\u2500");

t("the service worker logs non-call pushes to IndexedDB", () => {
  ok(/nexaLogPush/.test(SW), "SW must log pushes");
  ok(/indexedDB\.open/.test(SW), "must use IndexedDB");
  ok(/isCall/.test(SW), "calls must be excluded (they are transient)");
});

t("the push log is capped", () => {
  const m = SW.match(/NEXA_PUSH_MAX\s*=\s*(\d+)/);
  ok(m && Number(m[1]) > 0 && Number(m[1]) <= 1000, "a sane cap must exist");
  ok(/count\(\)/.test(SW), "must trim by counting rows");
});

t("the SW answers nexa-notif-flush and clears after reading", () => {
  ok(/nexa-notif-flush/.test(SW), "flush message must be handled");
  const i = SW.indexOf('msg.type !== "nexa-notif-flush"');
  const near = SW.slice(i, i + 700);
  ok(/nexaReadPushes/.test(near), "must read the queue");
  ok(/nexaClearPushes/.test(near), "must clear the queue after reading");
});

t("the page drains the queue on boot", () => {
  ok(/function flushPendingPushHistory/.test(APP), "flush helper must exist");
  ok(/flushPendingPushHistory\(\)/.test(APP), "flush must be called");
  const i = APP.indexOf("flushPendingPushHistory()");
  // The boot call sits next to checkAppUpdate in the ready branch.
  const near = APP.slice(Math.max(0, i - 600), i + 100);
  ok(/checkAppUpdate/.test(near), "flush must run from the ready branch");
});

t("drained rows become tappable feed entries", () => {
  const fn = extractFn(APP, "flushPendingPushHistory");
  ok(/notifTargetForData/.test(fn), "must resolve a routing target");
  ok(/recordNotificationHistory/.test(fn), "must file the row");
  ok(/if \(!target\) return/.test(fn), "must skip rows with nowhere to go");
});

console.log("\n\u2500\u2500 rows deep-link to the content \u2500\u2500");

const sandbox = { window: {}, console, Date };
vm.createContext(sandbox);

t("notifTargetForData maps every post event to its post and kind", () => {
  const fn = extractFn(APP, "notifTargetForData");
  /* Posts route as type 'post' + a kind, because Moments photos and videos live
     in the same `videos` collection but are served by different feeds. */
  vm.runInContext(
    "function notifIsPhotoPost(d) { d = d || {};" +
    "  return String(d.postKind || d.kind || '').toLowerCase() === 'photo' || d.isMoment === true; }\n" +
    fn + "\n;this.fn = notifTargetForData;", sandbox);
  const f = sandbox.fn;
  const cases = [
    [{ isVideo: true, videoId: "v1" }, "post", "v1", "video"],
    [{ isVideoLike: true, videoId: "v2" }, "post", "v2", "video"],
    [{ isVideoComment: true, videoId: "v3" }, "post", "v3", "video"],
    [{ isVideoShare: true, videoId: "v4" }, "post", "v4", "video"],
    [{ isVideoShare: true, videoId: "p1", postKind: "photo" }, "post", "p1", "photo"],
    [{ isVideoLike: true, videoId: "p2", isMoment: true }, "post", "p2", "photo"],
    [{ isFollow: true, chatUid: "u9" }, "profile", "u9"],
    [{ chatUid: "u5" }, "chat", "u5"]
  ];
  cases.forEach(([data, type, id, kind]) => {
    const r = f(data);
    ok(r && r.type === type, "expected " + type + " for " + JSON.stringify(data));
    ok((r.id || r.uid) === id, "expected id " + id + " for " + JSON.stringify(data));
    if (kind) ok(r.kind === kind, "expected kind " + kind + " for " + JSON.stringify(data));
  });
});

t("the router handles video by opening the focused player", () => {
  const i = APP.indexOf("window.nexaOpenNotifTarget");
  const near = APP.slice(i, i + 900);
  ok(/t\.type === 'video'/.test(near), "video branch must exist");
  ok(/openFocus/.test(near), "must open the specific video, not the feed");
});

console.log("\n\u2500\u2500 the feed UI \u2500\u2500");

t("filter chips exist in the markup", () => {
  ["all", "video", "chat", "group", "story", "social"].forEach((k) => {
    ok(HTML.includes('data-nh-filter="' + k + '"'), "missing chip: " + k);
  });
});

t("chips are styled", () => {
  ok(/\.nh-filters\s*\{/.test(CSS), ".nh-filters must be styled");
  ok(/\.nh-filter\.active\s*\{/.test(CSS), "active chip must be styled");
});

t("switching chips does not mark the feed read", () => {
  const fn = stripComments(extractFn(APP, "setNotifHistoryFilter"));
  ok(/renderNotificationHistoryList/.test(fn), "must repaint the list");
  ok(!/lastViewedAt/.test(fn),
    "switching a filter must NOT stamp lastViewedAt (that marks unseen items read)");
});

t("opening the sheet DOES mark it read", () => {
  const i = APP.indexOf("window.openNotificationHistory");
  const near = APP.slice(i, i + 900);
  ok(/lastViewedAt/.test(near), "opening the sheet should clear the unread badge");
});

console.log("\n\u2500\u2500 dedupe \u2500\u2500");

t("the same event twice collapses to one row", () => {
  const fn = extractFn(APP, "recordNotificationHistory");
  ok(/entry\.key/.test(fn), "an entry must have a dedupe key");
  ok(/items\.find/.test(fn), "must look for an existing row by key");
  ok(/splice\(idx, 1\)[\s\S]{0,40}unshift\(existing\)/.test(fn),
    "a repeat must move the existing row to the top, not add a second");
});

t("the dedupe key includes the target, so different videos stay separate", () => {
  const fn = extractFn(APP, "recordNotificationHistory");
  ok(/target\.type/.test(fn) || /entry\.target/.test(fn),
    "the fallback key must include the target type");
  ok(/target\.id/.test(fn) || /target\.uid/.test(fn),
    "the fallback key must include the target id");
});

console.log("\n\u2500\u2500 line endings \u2500\u2500");

t("CRLF files stay CRLF", () => {
  ["app-main.js", "dashboard.html", "dashboard.css", "firebase-messaging-sw.js"].forEach((f) => {
    const raw = fs.readFileSync(path.join(ROOT, f)).toString("binary");
    const lf = raw.split("\n").length - 1;
    const crlf = raw.split("\r\n").length - 1;
    ok(lf - crlf === 0, f + " has " + (lf - crlf) + " bare LF");
  });
});

console.log("\n" + (fail === 0 ? "\u2713 PASSED" : "\u2717 FAILED") +
  " \u2014 " + pass + " passed, " + fail + " failed");
process.exit(fail === 0 ? 0 : 1);
