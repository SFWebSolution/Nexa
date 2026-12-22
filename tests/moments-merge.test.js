/* Moments is ONE surface: a stories rail on top, the video feed below.
   Guards the merge (the Stories | Videos sub-tabs must stay gone) and the
   rules the rail inherits: connection-gating, blocking, unseen-first order. */
const fs = require("fs");
const vm = require("vm");
const path = require("path");

const root = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(root, "dashboard.html"), "utf8");
const js = fs.readFileSync(path.join(root, "app-main.js"), "utf8");
const css = fs.readFileSync(path.join(root, "dashboard.css"), "utf8");

let pass = 0, fail = 0;
const ok = (n, c, e) => { c ? (pass++, console.log("  \u2713 " + n)) : (fail++, console.log("  \u2717 " + n + (e ? " \u2014 " + e : ""))); };

function grab(name) {
  let i = js.indexOf("function " + name);
  if (i < 0) throw new Error("missing " + name);
  if (js.slice(Math.max(0, i - 6), i) === "async ") i -= 6;
  let d = 0;
  for (let k = js.indexOf("{", i); k < js.length; k++) {
    if (js[k] === "{") d++;
    else if (js[k] === "}") { d--; if (!d) return js.slice(i, k + 1); }
  }
  throw new Error("unbalanced " + name);
}

(async () => {
  console.log("\n1) the Stories | Videos sub-tabs are gone");
  {
    ok("no sub-tab buttons left in the markup",
       !/momentsSubTabStories|momentsSubTabVideos/.test(html));
    ok("no switchMomentsSubTab left in the JS", !/switchMomentsSubTab/.test(js));
    ok("the Moments pane still exists", /id="tabPaneStories"/.test(html));
  }

  console.log("\n2) one surface: rail above the video feed");
  {
    const pane = html.slice(html.indexOf('id="tabPaneStories"'));
    const paneEnd = pane.indexOf('id="tabPaneConnect"');
    const body = pane.slice(0, paneEnd);
    const railAt = body.indexOf('id="momentsRail"');
    const feedAt = body.indexOf('id="nexaVideosRoot"');
    ok("the stories rail is present", railAt > -1);
    ok("the video feed is present", feedAt > -1);
    ok("the rail sits ABOVE the feed", railAt > -1 && feedAt > -1 && railAt < feedAt,
       "rail@" + railAt + " feed@" + feedAt);
    ok("both live in the same pane (no second view to switch to)",
       !/momentsStoriesView/.test(body));
  }

  console.log("\n3) the rail renders the WhatsApp/Facebook ring model");
  {
    const b = grab("renderMomentsRail");
    ok("your own tile comes first", /momentsAddTile/.test(b));
    ok("rings are marked seen/unseen", /allSeen \? 'seen' : 'unseen'/.test(b));
    ok("unseen sort before seen", /a\.allSeen !== b\.allSeen/.test(b));
    ok("newest first within a group", /b\.at - a\.at/.test(b));
    ok("re-renders without duplicating people",
       /moments-rail-person'\)\)/.test(b) && /\.remove\(\)/.test(b));
  }

  console.log("\n4) rail keeps the existing privacy rules");
  {
    const b = grab("renderMomentsRail");
    ok("blocked users are hidden", /blockedUsers\[user\.uid\]/.test(b));
    ok("only connections are shown", /isConnectedTo\(user\.uid\)/.test(b));
    ok("avatars go through safeMediaUrl", /safeMediaUrl\(/.test(b));
    ok("names are escaped", /escapeHtml\(user\.displayName/.test(b));
  }

  console.log("\n5) opening the tab lands on Home, feed stays shut");
  {
    const b = grab("openMoments");
    ok("paints the rail", /renderMomentsRail\(\)/.test(b));
    ok("paints the Home hero", /renderHomePane\(\)/.test(b));
    /* The feed is a SUB-PAGE of Home now, so opening the tab must NOT start it:
       that was what made the tab feel like a video app, and it also opened a
       Firestore listener the user never asked for. */
    ok("does NOT open the video feed", !/NexaVideos\.open\(\)/.test(b));
    ok("closes any previously open feed", /closeHomeVideos\(\)/.test(b));
    const v = grab("openHomeVideos");
    ok("the sub-page opener starts the feed", /NexaVideos\.open\(\)/.test(v));
    ok("switchTab routes to openMoments", /openMoments\(\);[\s\S]{0,80}updateStoryTabDot/.test(grab("switchTab")));
    ok("new stories repaint the rail", /renderMomentsRail\(\)/.test(grab("renderStoriesBar")));
  }

  console.log("\n6) the styles exist and do not fight nexa-videos.css");
  {
    ok("rail styles present", /\.moments-rail \{/.test(css));
    ok("ring styles present", /\.moments-ring\.unseen/.test(css));
    ok("dashboard.css does NOT re-declare the feed layout",
       !/\.moments-videos-view \{[\s\S]{0,200}display: flex/.test(css));
    ok("reduced-motion is respected", /prefers-reduced-motion[\s\S]{0,200}moments-ring/.test(css));
  }

  console.log("\n7) the connect card sheet no longer overshoots");
  {
    ok("no 1.4 overshoot curve on the sheet",
       !/\.nx-cc-menu-card \{[\s\S]{0,600}cubic-bezier\(\.34,1\.4,\.64,1\)/.test(css));
    ok("sheet animates transform + opacity only",
       /\.nx-cc-menu-card \{[\s\S]{0,700}transition: transform[^;]*opacity/.test(css));
    ok("backdrop blur moved off the animating element",
       /\.nx-cc-menu-overlay::before \{[\s\S]{0,200}backdrop-filter/.test(css));
    ok("native keeps the blur off entirely",
       /html\.nexa-native \.nx-cc-menu-overlay::before \{ backdrop-filter: none/.test(css));
  }

  console.log("\n8) the connect sheet still offers all five actions");
  {
    const b = grab("openConnectCardMenu");
    ok("View profile", /View profile/.test(b));
    ok("Send message", /Send message/.test(b));
    ok("Voice call", /Voice call/.test(b));
    ok("Video call", /Video call/.test(b));
    ok("Disconnect", /Disconnect/.test(b));
  }

  console.log("\n" + (fail === 0 ? `\u2713 PASSED \u2014 ${pass} passed, 0 failed` : `\u2717 FAILED \u2014 ${pass} passed, ${fail} failed`));
  process.exit(fail === 0 ? 0 : 1);
})();
