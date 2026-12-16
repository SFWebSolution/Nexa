/* Personal Info (Settings -> Personal Info) invariants.
 *
 * The page was rebuilt from a stack of labelled input boxes into an identity
 * card. Two behaviours are worth locking down:
 *   1. the stats never throw on partial data — a null connections map or a
 *      missing user doc would otherwise take the whole Settings pane down, and
 *   2. copy/share always give the user feedback — a silent no-op reads as a
 *      broken button.
 *
 * Runs the REAL functions extracted from app-main.js by brace matching, so a
 * refactor that changes behaviour fails here instead of in production.
 */
const fs = require("fs");
const path = require("path");

const SRC = fs.readFileSync(path.join(__dirname, "..", "app-main.js"), "utf8");
const HTML = fs.readFileSync(path.join(__dirname, "..", "dashboard.html"), "utf8");
const CSS = fs.readFileSync(path.join(__dirname, "..", "dashboard.css"), "utf8");

let pass = 0, fail = 0;
const ok = (n, c, e) => {
  if (c) { pass++; console.log("  \u2713 " + n); }
  else { fail++; console.log("  \u2717 " + n + (e ? " \u2014 " + e : "")); }
};

function fn(name) {
  const m = SRC.match(new RegExp("function\\s+" + name + "\\s*\\("));
  if (!m) return null;
  let i = SRC.indexOf("(", m.index), d = 0;
  do { if (SRC[i] === "(") d++; else if (SRC[i] === ")") d--; i++; } while (d > 0);
  let j = SRC.indexOf("{", i), k = 1; j++;
  while (k > 0) { if (SRC[j] === "{") k++; else if (SRC[j] === "}") k--; j++; }
  return SRC.slice(m.index, j);
}

console.log("1) nexaMs normalises every timestamp shape");
{
  const ex = {};
  new Function("exports", fn("nexaMs") + "\nexports.f = nexaMs;")(ex);
  const nexaMs = ex.f;
  ok("number passes through", nexaMs(1700000000000) === 1700000000000);
  ok("Firestore Timestamp", nexaMs({ toMillis: () => 1700000000000 }) === 1700000000000);
  ok("raw {seconds}", nexaMs({ seconds: 1700000000 }) === 1700000000000);
  ok("null -> 0", nexaMs(null) === 0);
  ok("undefined -> 0", nexaMs(undefined) === 0);
  ok("garbage object -> 0", nexaMs({}) === 0);
  ok("string -> 0 (never NaN into a Date)", nexaMs("2024-01-01") === 0);
}

function runStats({ conns, statuses, users, me }) {
  const els = {
    profileStatConnections: { textContent: "" },
    profileStatStories: { textContent: "" },
    profileStatJoined: { textContent: "" },
  };
  const win = { nexaMyConnections: conns };
  const ex = {};
  new Function("exports", "document", "currentUser", "allUsersData", "userStatuses",
    "myConnections", "window", "Date",
    fn("nexaMs") + "\n" + fn("renderProfileStats") + "\nexports.run = renderProfileStats;")
    (ex, { getElementById: id => els[id] || null }, { uid: me }, users,
     statuses, conns, win, Date);
  ex.run();
  return {
    conns: els.profileStatConnections.textContent,
    stories: els.profileStatStories.textContent,
    joined: els.profileStatJoined.textContent,
  };
}

console.log("\n2) renderProfileStats counts the right things");
{
  let r = runStats({
    conns: { a: { status: "accepted" }, b: { status: "accepted" }, c: { status: "pending" } },
    statuses: { me: [{ createdAt: Date.now() - 1000 }, { createdAt: Date.now() - 2000 }] },
    users: [{ uid: "me", createdAt: new Date("2024-03-15").getTime() }],
    me: "me",
  });
  ok("counts only ACCEPTED connections (pending excluded)", r.conns === "2", r.conns);
  ok("counts my live stories", r.stories === "2", r.stories);
  ok("formats the join month", /Mar 2024/.test(r.joined), r.joined);

  r = runStats({
    conns: {},
    statuses: { me: [{ createdAt: Date.now() - 48 * 3600 * 1000 }] },
    users: [{ uid: "me", createdAt: 1700000000000 }],
    me: "me",
  });
  ok("no connections -> 0", r.conns === "0", r.conns);
  ok("a story older than 24h is not counted", r.stories === "0", r.stories);

  r = runStats({ conns: null, statuses: null, users: [], me: "me" });
  ok("null maps do not throw", r.conns === "0" && r.stories === "0", JSON.stringify(r));
  ok("missing user doc -> em dash", r.joined === "\u2014", r.joined);

  r = runStats({ conns: {}, statuses: {}, users: [{ uid: "me" }], me: "me" });
  ok("user doc with no createdAt -> em dash", r.joined === "\u2014", r.joined);
}

async function runCopy({ handle, clipboard }) {
  const calls = [], notif = [];
  const ex = {};
  const doc = {
    getElementById: id => (id === "profileTabUsername" ? { textContent: handle } : null),
    createElement: () => ({ style: {}, setAttribute() {}, select() {}, value: "" }),
    body: { appendChild() {}, removeChild() {} },
    execCommand: () => true,
  };
  const nav = clipboard ? { clipboard: { writeText: t => { calls.push(t); return Promise.resolve(); } } } : {};
  new Function("exports", "document", "navigator", "showNotifToast",
    fn("fallbackCopy") + "\n" + fn("copyMyHandle") + "\nexports.run = copyMyHandle;")
    (ex, doc, nav, (m, t) => notif.push([m, t]));
  ex.run();
  // The success toast hangs off clipboard.writeText's promise, so let the
  // microtask queue drain before asserting on it.
  await Promise.resolve();
  return { calls, notif };
}

async function copyTests() {
  console.log("\n3) copyMyHandle always tells the user what happened");
  let out = await runCopy({ handle: "@chidi_ok", clipboard: true });
  ok("copies the handle with its @", out.calls[0] === "@chidi_ok", JSON.stringify(out.calls));
  ok("confirms to the user", out.notif.some(n => /copied/.test(n[0])), JSON.stringify(out.notif));

  out = await runCopy({ handle: "  @spaced  ", clipboard: true });
  ok("trims stray whitespace", out.calls[0] === "@spaced", JSON.stringify(out.calls));

  out = await runCopy({ handle: "@\u2014", clipboard: true });
  ok("refuses when there is no handle", out.notif.some(n => /No username/.test(n[0])), JSON.stringify(out.notif));
  ok("does not copy an empty handle", out.calls.length === 0, JSON.stringify(out.calls));
}

async function rest() {
  console.log("\n4) shareMyProfile prefers the native sheet");
  {
    const shared = [];
    const ex = {};
    new Function("exports", "document", "navigator", "showNotifToast",
      fn("fallbackCopy") + "\n" + fn("shareMyProfile") + "\nexports.run = shareMyProfile;")
      (ex,
       { getElementById: () => ({ textContent: "@chidi_ok" }) },
       { share: p => { shared.push(p); return Promise.resolve(); } },
       () => {});
    ex.run();
    ok("shares the handle", shared.length === 1 && /@chidi_ok/.test(shared[0].text), JSON.stringify(shared));
    ok("carries a readable title", shared[0] && shared[0].title === "Nexa", JSON.stringify(shared[0]));
  }

  console.log("\n5) the page structure");
  {
    const seg = HTML.slice(HTML.indexOf('id="subpagePersonal"'), HTML.indexOf('id="subpagePrivacy"'));
    ok("the note composer is gone", seg.indexOf("profileNoteInput") === -1);
    ok("no orphaned note save button", seg.indexOf("noteSaveBtn") === -1);
    ok("the identity card is present", seg.indexOf("nx-id-card") !== -1);
    ok("the stats strip is present", seg.indexOf("nx-id-stats") !== -1);
    ok("the account rows are present", seg.indexOf("nx-rows") !== -1);
    ok("div tags balance inside the sub-page",
      (seg.match(/<div/g) || []).length === (seg.match(/<\/div>/g) || []).length,
      (seg.match(/<div/g) || []).length + " open vs " + (seg.match(/<\/div>/g) || []).length + " close");
    ok("the subtitle no longer promises a note",
      seg.indexOf("username and note") === -1);

    ok("CSS defines the identity card", /\.nx-id-card\s*\{/.test(CSS));
    ok("CSS defines the banner", /\.nx-id-banner\s*\{/.test(CSS));
    ok("CSS defines the stats strip", /\.nx-id-stats\s*\{/.test(CSS));
    ok("CSS defines the rows", /\.nx-rows\s*\{/.test(CSS));
    ok("the card stretches instead of shrinking to content",
      /\.nx-profile-v2\s*\{[\s\S]{0,300}?align-items:\s*stretch/.test(CSS));
    ok("decorative motion is off under nexa-native",
      /html\.nexa-native \.nx-id-avatar-ring\s*\{[^}]*animation:\s*none/.test(CSS));
    ok("decorative motion respects reduced motion",
      /prefers-reduced-motion[\s\S]{0,400}?\.nx-id-avatar-ring,\s*\.nx-id-dot\s*\{\s*animation:\s*none/.test(CSS));
    ok("light mode overrides the dark-tuned accents",
      /:root:not\(\[data-theme="nexa"\]\) \.nx-id-badge\s*\{/.test(CSS));
  }

  console.log("\n6) the composer's dead code is gone");
  {
    ok("loadProfileNote removed", fn("loadProfileNote") === null);
    ok("saveProfileNote removed", fn("saveProfileNote") === null);
    ok("deleteProfileNote removed", fn("deleteProfileNote") === null);
    ok("renderProfileTab no longer calls loadProfileNote",
      !/function renderProfileTab[\s\S]{0,2000}?loadProfileNote\(/.test(SRC));
    ok("fetchUserNote is KEPT (other users' notes still render)",
      fn("fetchUserNote") !== null);
  }

  console.log("");
  if (fail) { console.log("\u2717 FAILED \u2014 " + pass + " passed, " + fail + " failed"); process.exit(1); }
  console.log("\u2713 PASSED \u2014 " + pass + " passed, 0 failed");

}

copyTests()
  .then(rest)
  .catch(e => { console.error(e); process.exit(1); });
