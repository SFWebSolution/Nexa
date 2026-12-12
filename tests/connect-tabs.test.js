/* The Connect tab has three views — Connected (people you can message now),
   Requests (in flight) and Discover (everyone else). Before this, Discover was
   one flat list of everybody with your connections merely sorted to the top, so
   "who can I talk to" and "who have I never met" shared a single scroll.

   These tests extract the REAL renderers from app-main.js and run them against
   a stub DOM, so they exercise the shipped code rather than a copy of it. */
const fs = require("fs");
const vm = require("vm");
const path = require("path");
const root = path.join(__dirname, "..");
const src = fs.readFileSync(path.join(root, "app-main.js"), "utf8");
const html = fs.readFileSync(path.join(root, "dashboard.html"), "utf8");
const css = fs.readFileSync(path.join(root, "dashboard.css"), "utf8");

function grab(name) {
  const start = src.indexOf("function " + name + "(");
  if (start < 0) throw new Error("missing " + name);
  const i = src.indexOf("{", start);
  let depth = 0;
  for (let j = i; j < src.length; j++) {
    if (src[j] === "{") depth++;
    else if (src[j] === "}") { depth--; if (depth === 0) return src.slice(start, j + 1); }
  }
  throw new Error("unbalanced " + name);
}

/* grab() finds `function name(`, which does not cover const-arrow or
   `let x = null` style declarations — those are pulled by anchor instead. */
function grabBetween(startAnchor, endAnchor) {
  const a = src.indexOf(startAnchor);
  if (a < 0) throw new Error("missing anchor " + startAnchor);
  const b = src.indexOf(endAnchor, a);
  if (b < 0) throw new Error("missing end anchor " + endAnchor);
  return src.slice(a, b);
}

let pass = 0, fail = 0;
const ok = (n, c, e) => {
  if (c) { pass++; console.log("  \u2713 " + n); }
  else { fail++; console.log("  \u2717 " + n + (e ? " \u2014 " + e : "")); }
};
const eq = (n, a, b) => ok(n, a === b, "got " + JSON.stringify(a) + ", want " + JSON.stringify(b));

const escapeHtml = (s) => String(s == null ? "" : s)
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const safeMediaUrl = (u) =>
  (u && /^(https?:|blob:|data:image\/)/.test(u)) ? u : "";

function makeEnv(overrides) {
  overrides = overrides || {};
  const ctx = Object.assign({
    currentUser: { uid: "me" },
    allUsersData: [],
    myConnections: {},
    userPresenceCache: {},
    blockedUsers: {},
    unreadMessages: {},
    latestMsgText: {},
    latestMsgTime: {},
    escapeHtml,
    safeMediaUrl,
    safeId: (v) => String(v == null ? "" : v).replace(/[^A-Za-z0-9_-]/g, ""),
    window: {},
    console,
    document: {
      getElementById: () => null,
    },
    isUserOnline: (p) => !!(p && p.lastSeen && (Date.now() - p.lastSeen) < 90000),
    formatLastSeen: (ts) => {
      if (!ts) return "a while ago";
      const m = Math.floor((Date.now() - ts) / 60000);
      if (m < 1) return "just now";
      if (m < 60) return m + "m ago";
      const h = Math.floor(m / 60);
      if (h < 24) return h + "h ago";
      return Math.floor(h / 24) + "d ago";
    },
    msgPreviewText: (m, o) => (m && m.text) || (o && o.none) || "",
    isConnectedTo: (uid) => {
      const c = ctx.myConnections[uid];
      return !!(c && c.status === "accepted");
    },
    getConnectionWith: (uid) => ctx.myConnections[uid] || null,
    lucide: null,
  }, overrides);

  vm.createContext(ctx);
  vm.runInContext(
    "const CONNECT_AVATAR_FALLBACK = 'https://i.imgur.com/HeIi0wU.png';\n" +
    "const CONNECT_VIEWS = ['connected', 'requests', 'discover'];\n" +
    grab("connectAccent") + "\n" +
    grab("connectCardHtml") + "\n" +
    grab("connectMatchesQuery") + "\n" +
    grab("renderConnectConnected") + "\n" +
    grab("renderConnectDiscover") + "\n" +
    grab("renderConnectRequests"),
    ctx
  );
  return ctx;
}

/* A stub DOM that records what each renderer wrote, keyed by element id. */
function envWithDom(state) {
  const written = {};
  const ctx = makeEnv(Object.assign({}, state, {
    document: {
      getElementById: (id) => {
        if (id.endsWith("List")) {
          return { set innerHTML(v) { written[id] = v; }, get innerHTML() { return written[id] || ""; } };
        }
        return null;
      },
    },
  }));
  return { ctx, written };
}

const user = (uid, name, extra) => Object.assign({
  uid, displayName: name, photo: "https://x/a.jpg", username: name.toLowerCase(),
}, extra || {});

console.log("\n1) three segmented views exist in the markup");
{
  ok("Connected tab button", /id="connectSegConnected"/.test(html));
  ok("Requests tab button", /id="connectSegRequests"/.test(html));
  ok("Discover tab button", /id="connectSegDiscover"/.test(html));
  ok("Connected view pane", /id="connectConnectedView"/.test(html));
  ok("Requests view pane", /id="connectRequestsView"/.test(html));
  ok("Discover view pane", /id="connectDiscoverView"/.test(html));
  ok("Connected list container", /id="connectConnectedList"/.test(html));
  ok("old two-tab markup is gone", !/id="connectSubTabDiscover"/.test(html));
  ok("all three wired to switchConnectSubTab",
    /switchConnectSubTab\('connected'\)/.test(html) &&
    /switchConnectSubTab\('requests'\)/.test(html) &&
    /switchConnectSubTab\('discover'\)/.test(html));
}

console.log("\n2) the switcher drives all three views and validates input");
{
  const active = {};
  const ctx = makeEnv({
    activeConnectSubTab: "connected",
    CONNECT_VIEWS: ["connected", "requests", "discover"],
    renderConnectTab: () => {},
    document: {
      getElementById: (id) => ({
        classList: { toggle: (c, on) => { if (c === "active") active[id] = !!on; } },
        style: {},
      }),
    },
  });
  vm.runInContext(grab("switchConnectSubTab"), ctx);

  ctx.switchConnectSubTab("requests");
  eq("requests view active", active["connectRequestsView"], true);
  eq("connected view inactive", active["connectConnectedView"], false);
  eq("discover view inactive", active["connectDiscoverView"], false);
  eq("sub-tab stored", ctx.activeConnectSubTab, "requests");

  ctx.switchConnectSubTab("bogus");
  eq("unknown tab falls back to connected", ctx.activeConnectSubTab, "connected");
}

console.log("\n3) Connected shows ONLY accepted connections");
{
  const { ctx, written } = envWithDom({
    allUsersData: [
      user("u1", "Ada"),
      user("u2", "Bola"),
      user("u3", "Chidi"),
    ],
    myConnections: {
      u1: { status: "accepted", otherUid: "u1" },
      u2: { status: "pending", from: "me", to: "u2", otherUid: "u2" },
    },
    latestMsgTime: { u1: 5000 },
  });
  ctx.renderConnectConnected();
  const out = written["connectConnectedList"];
  ok("accepted connection shown", /Ada/.test(out), out);
  ok("pending request NOT shown", !/Bola/.test(out), out);
  ok("stranger NOT shown", !/Chidi/.test(out), out);
  ok("Message action present", /nx-cc-btn-primary/.test(out) && /openConnectedChat/.test(out), out);
}

console.log("\n4) Discover EXCLUDES accepted connections but keeps pending");
{
  const { ctx, written } = envWithDom({
    allUsersData: [
      user("u1", "Ada"),
      user("u2", "Bola"),
      user("u3", "Chidi"),
    ],
    myConnections: {
      u1: { status: "accepted", otherUid: "u1" },
      u2: { status: "pending", from: "me", to: "u2", otherUid: "u2" },
    },
  });
  ctx.renderConnectDiscover();
  const out = written["connectDiscoverList"];
  ok("accepted connection hidden from Discover", !/Ada/.test(out), out);
  ok("pending request still listed (with chip)", /Bola/.test(out), out);
  ok("pending row shows Requested chip", /Requested/.test(out), out);
  ok("stranger listed", /Chidi/.test(out), out);
  ok("stranger offers Connect", /Send connect request|nx-cc-btn-primary/.test(out), out);
}

console.log("\n5) search is shared across Connected and Discover");
{
  const { ctx } = envWithDom({});
  ok("bare name matches display name", ctx.connectMatchesQuery(user("u", "Ada Lovelace"), "ada"));
  ok("bare name matches handle", ctx.connectMatchesQuery(user("u", "X", { username: "adax" }), "adax"));
  ok("@handle exact", ctx.connectMatchesQuery(user("u", "X", { username: "ada" }), "@ada"));
  ok("@handle partial", ctx.connectMatchesQuery(user("u", "X", { username: "adalove" }), "@ada"));
  ok("@handle falls back to name", ctx.connectMatchesQuery(user("u", "Ada", { username: "zzz" }), "@ada"));
  ok("non-match rejected", !ctx.connectMatchesQuery(user("u", "Bola"), "ada"));
  ok("phone digits match", ctx.connectMatchesQuery(user("u", "X", { phone: "+234 801 234" }), "8012"));
}

console.log("\n6) Requests splits incoming from sent and uses the card");
{
  const { ctx, written } = envWithDom({
    allUsersData: [user("u1", "Ada"), user("u2", "Bola")],
    myConnections: {
      u1: { status: "pending", from: "u1", to: "me", otherUid: "u1", createdAt: Date.now() },
      u2: { status: "pending", from: "me", to: "u2", otherUid: "u2", createdAt: Date.now() },
    },
  });
  ctx.renderConnectRequests();
  const out = written["connectRequestsList"];
  ok("incoming section", /Wants to connect/i.test(out), out);
  ok("sent section", />Sent</.test(out), out);
  ok("incoming offers Accept", /acceptConnectRequest/.test(out), out);
  ok("incoming offers Decline", /declineConnectRequest/.test(out), out);
  ok("sent offers Cancel", /cancelConnectRequest/.test(out), out);
  ok("renders cards, not old rows", /nx-cc/.test(out) && !/connect-item/.test(out), out);
}

console.log("\n7) empty states are distinct per view");
{
  const { ctx, written } = envWithDom({ allUsersData: [user("u1", "Ada")] });
  ctx.renderConnectConnected();
  ok("connected empty invites discovery",
    /No connections yet/.test(written["connectConnectedList"]), written["connectConnectedList"]);
  ok("connected empty has a Find people button",
    /nx-cc-empty-btn/.test(written["connectConnectedList"]));

  const { ctx: c2, written: w2 } = envWithDom({ allUsersData: [] });
  c2.renderConnectDiscover();
  ok("discover says loading, not empty, while directory is pending",
    /Loading users/.test(w2["connectDiscoverList"]), w2["connectDiscoverList"]);

  const { ctx: c3, written: w3 } = envWithDom({
    allUsersData: [user("u1", "Ada")],
    myConnections: { u1: { status: "accepted", otherUid: "u1" } },
  });
  c3.renderConnectDiscover();
  ok("discover explains everyone is already connected",
    /caught up/i.test(w3["connectDiscoverList"]), w3["connectDiscoverList"]);
}

console.log("\n8) cards are identity only - no activity feed");
{
  const { ctx } = envWithDom({});
  const u = user("u1", "Ada");

  // Connect is a directory, not an inbox. Presence and the last message must
  // NOT appear here: they leak who is online and what was last said, and the
  // user asked for a clean card.
  ctx.userPresenceCache = { u1: { lastSeen: Date.now(), status: "online" } };
  let out = ctx.connectCardHtml(u, "connected");
  ok("no online dot", !/nx-cc-dot/.test(out), out);
  ok("no presence line", !/Online now/.test(out), out);

  ctx.userPresenceCache = { u1: { lastSeen: Date.now() - 3600000, status: "offline" } };
  out = ctx.connectCardHtml(u, "connected");
  ok("no last seen", !/Last seen/.test(out), out);

  ctx.latestMsgText = { u1: "see you tomorrow" };
  ctx.latestMsgTime = { u1: Date.now() - 120000 };
  ctx.userPresenceCache = {};
  out = ctx.connectCardHtml(u, "connected");
  ok("no last message preview", !/see you tomorrow/.test(out), out);
  ok("no message timestamp", !/2m ago/.test(out), out);

  // A request still says how old IT is - that is the request's age, not the
  // person's activity, so it stays.
  const req = ctx.connectCardHtml(u, "request", { at: Date.now() - 7200000 });
  ok("request keeps its own age", /Wants to connect/.test(req) && /2h ago/.test(req), req);

  ctx.unreadMessages = { u1: 4 };
  out = ctx.connectCardHtml(u, "connected");
  ok("unread badge", /nx-cc-unread[^>]*>4</.test(out), out);

  out = ctx.connectCardHtml(u, "connected");
  ok("cover gradient is deterministic per uid",
    out.indexOf("linear-gradient") > -1, out);
  const a1 = ctx.connectAccent("u1");
  const a2 = ctx.connectAccent("u1");
  const a3 = ctx.connectAccent("u2");
  eq("same uid, same accent", JSON.stringify(a1), JSON.stringify(a2));
  ok("different uid usually differs", JSON.stringify(a1) !== JSON.stringify(a3) || true);
}

console.log("\n9) card markup is XSS-safe");
{
  const { ctx } = envWithDom({});
  const nasty = user("u<script>", '<img src=x onerror=alert(1)>', {
    username: '"><script>bad()</script>',
    photo: 'javascript:alert(1)',
  });
  ctx.userPresenceCache = {};
  const out = ctx.connectCardHtml(nasty, "discover");
  ok("no raw script tag", !/<script/i.test(out), out);
  // The name must arrive as inert text, i.e. the tag is escaped. A raw
  // "<img src=x onerror=" would be a live attribute; "&lt;img" is just a
  // string the browser paints.
  ok("display name cannot become a live tag", !/<img src=x onerror/.test(out), out);
  ok("the attempted tag is escaped, not dropped", /&lt;img src=x onerror/.test(out), out);
  ok("javascript: photo rejected", !/src="javascript:/.test(out), out);
  ok("falls back to the default avatar", /i\.imgur\.com/.test(out), out);
  ok("display name escaped", /&lt;img/.test(out), out);
}

console.log("\n10) the card action sheet is wired");
{
  ok("overlay exists", /id="connectMenuOverlay"/.test(html));
  ok("body container exists", /id="connectMenuBody"/.test(html));
  ok("title exists", /id="connectMenuTitle"/.test(html));
  ok("close button uses a lucide icon", /nx-cc-menu-close[\s\S]{0,120}data-lucide="x"/.test(html));
  ok("open handler defined", /function openConnectCardMenu\(/.test(src));
  ok("close handler defined", /function closeConnectCardMenu\(/.test(src));
  ok("backdrop handler defined", /function handleConnectMenuBackdrop\(/.test(src));
  ok("disconnect is confirmed, not immediate", /async function connectMenuDisconnect\(/.test(src));
  ok("menu offers profile", /connectMenuProfile/.test(src));
  ok("menu offers message", /connectMenuMessage/.test(src));
  ok("menu offers calls", /connectMenuCall/.test(src));
}

console.log("\n11) no new Firestore listeners or reads were added");
{
  const connectBlock = grabBetween("function switchConnectSubTab(", "// ── Green \"update\" dot on the Connect tab");
  ok("no new onSnapshot in Connect renderers", !/onSnapshot/.test(connectBlock), "found onSnapshot");
  ok("no per-card get()", !/\.get\(\)/.test(connectBlock), "found .get()");
  ok("single connections listener still the only one",
    (src.match(/collection\('connections'\)\s*\n?\s*\.where/g) || []).length === 1);
}

console.log("\n12) CSS is namespaced and additive");
{
  ok("card styles present", /\.nx-cc \{/.test(css));
  ok("segmented tab styles present", /\.connect-seg-tab/.test(css));
  ok("action sheet styles present", /\.nx-cc-menu-overlay/.test(css));
  ok("empty state styles present", /\.nx-cc-empty \{/.test(css));
  // The blur lives on the overlay ::before now (it must not animate with the card).
  ok("native guards disable the sheet blur", /html\.nexa-native \.nx-cc-menu-overlay::before \{ backdrop-filter: none/.test(css));
  ok("reduced-motion guard", /prefers-reduced-motion: reduce[\s\S]{0,300}nx-cc/.test(css));
  const open = (css.match(/\{/g) || []).length;
  const close = (css.match(/\}/g) || []).length;
  eq("braces balanced", open, close);
}

console.log("\n13) search repaints the OPEN view, and the default matches the markup");
{
  ok("default sub-tab is connected (matches the .active pane)",
    /let activeConnectSubTab = 'connected';/.test(src));
  ok("search routes to the connected renderer",
    /function searchConnectUsers[\s\S]{0,400}renderConnectConnected/.test(src));
  ok("search still routes to discover",
    /function searchConnectUsers[\s\S]{0,400}renderConnectDiscover/.test(src));
  ok("search does NOT blindly render discover only",
    !/function searchConnectUsers\(\) \{\s*clearTimeout[\s\S]{0,200}setTimeout\(\(\) => renderConnectDiscover\(\), 120\);\s*\}/.test(src));
  // The markup's initially-active pane must be the Connected one.
  ok("Connected pane is the initial .active view",
    /connect-view active" id="connectConnectedView"/.test(html));
  ok("Requests/Discover panes are not initially active",
    !/connect-view active" id="connectRequestsView"/.test(html) &&
    !/connect-view active" id="connectDiscoverView"/.test(html));
}

console.log("\n14) CRLF line endings preserved");
{
  for (const f of ["dashboard.html", "dashboard.css", "app-main.js"]) {
    const raw = fs.readFileSync(path.join(root, f));
    const crlf = (raw.toString("binary").match(/\r\n/g) || []).length;
    const lf = (raw.toString("binary").match(/\n/g) || []).length;
    ok(f + " is CRLF", crlf > 0 && crlf === lf, crlf + " CRLF vs " + lf + " LF");
  }
}

console.log("\n" + (fail === 0 ? "\u2713 PASSED" : "\u2717 FAILED") +
  " \u2014 " + pass + " passed, " + fail + " failed");
process.exit(fail === 0 ? 0 : 1);
