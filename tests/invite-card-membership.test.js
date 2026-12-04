/* An invite card must tell you whether you are already in the group or
   following the channel. Showing "Join" to a member is how people end up
   double-joining (inflating membersCount) or thinking the card is broken. */
const fs = require("fs");
const vm = require("vm");
const path = require("path");
const root = path.join(__dirname, "..");
const src = fs.readFileSync(path.join(root, "app-main.js"), "utf8");
const joinHtml = fs.readFileSync(path.join(root, "join.html"), "utf8");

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

let pass = 0, fail = 0;
const ok = (n, c, e) => { if (c) { pass++; console.log("  \u2713 " + n); } else { fail++; console.log("  \u2717 " + n + (e ? " \u2014 " + e : "")); } };

function env({ groups = [], channels = [] } = {}) {
  const ctx = {
    myGroups: groups.map((id) => ({ id })),
    myChannels: channels.map((id) => ({ id })),
    escapeHtml: (s) => String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;"),
    btoa: (s) => Buffer.from(s, "binary").toString("base64"),
    unescape, encodeURIComponent,
    console,
  };
  vm.createContext(ctx);
  vm.runInContext(
    grab("amIGroupMember") + "\n" + grab("amIChannelFollower") + "\n" + grab("buildInviteCardHTML"),
    ctx
  );
  return ctx;
}

const groupMsg = (id = "g1", name = "Private Team") => ({ invite: { kind: "group", id, name, description: "Join us" } });
const chanMsg = (id = "c1", name = "News") => ({ invite: { kind: "channel", id, name, description: "Updates" } });

console.log("\n1) a group card you have NOT joined offers Join");
{
  const c = env();
  const html = c.buildInviteCardHTML(groupMsg());
  ok("says Join", html.includes(">Join<"), html);
  ok("does not claim membership", !html.includes("already in this group"), html);
  ok("is not marked as a member card", !html.includes("is-member"), html);
}

console.log("\n2) a group card you HAVE joined says so");
{
  const c = env({ groups: ["g1"] });
  const html = c.buildInviteCardHTML(groupMsg());
  ok("says you are already in the group", html.includes("already in this group"), html);
  ok("the CTA opens instead of joining", html.includes(">Open<"), html);
  ok("carries the member state class", html.includes("is-member"), html);
  ok("no Join button remains", !html.includes(">Join<"), html);
}

console.log("\n3) the same for channels");
{
  const c = env();
  const html = c.buildInviteCardHTML(chanMsg());
  ok("not following -> Follow", html.includes(">Follow<"), html);
  ok("does not claim a subscription", !html.includes("already following"), html);
}
{
  const c = env({ channels: ["c1"] });
  const html = c.buildInviteCardHTML(chanMsg());
  ok("following -> says so", html.includes("already following this channel"), html);
  ok("the CTA opens the channel", html.includes(">Open<"), html);
  ok("no Follow button remains", !html.includes(">Follow<"), html);
}

console.log("\n4) membership is per entity, not global");
{
  const c = env({ groups: ["other"] });
  ok("being in a DIFFERENT group does not mark this one joined",
    !c.buildInviteCardHTML(groupMsg("g1")).includes("already in this group"));
  ok("the matching id does", c.buildInviteCardHTML(groupMsg("other")).includes("already in this group"));
}
{
  const c = env({ groups: ["g1"] });
  ok("a group membership does not imply a channel subscription",
    !c.buildInviteCardHTML(chanMsg("g1")).includes("already following"));
}

console.log("\n5) the card still renders safely");
{
  const c = env();
  const html = c.buildInviteCardHTML({ invite: { kind: "group", id: "g1", name: '<img src=x onerror=alert(1)>' } });
  ok("a hostile group name is escaped", !html.includes("<img src=x"), html);
  ok("an unknown kind renders nothing", c.buildInviteCardHTML({ invite: { kind: "nope" } }) === "");
  ok("a missing invite renders nothing", c.buildInviteCardHTML({}) === "");
}

console.log("\n6) join.html answers the same question from the real records");
{
  ok("checks the group roster doc, not only memberUids",
    /getDoc\(doc\(db, "groups", entity\.id, "members", uid\)\)/.test(joinHtml));
  ok("checks the channel subscriber doc, not only subscriberUids",
    /getDoc\(doc\(db, "channels", entity\.id, "subscribers", uid\)\)/.test(joinHtml));
  ok("start() awaits the authoritative check", /await isGroupMember\(entity, uid\)/.test(joinHtml));
  ok("start() awaits the channel check", /await isChannelFollower\(entity, uid\)/.test(joinHtml));
  ok("a roster read failure degrades to not-a-member rather than throwing",
    /catch \(e\) \{ return false; \}/.test(joinHtml));
}

console.log("\n" + (fail === 0 ? "\u2713 PASSED" : "\u2717 FAILED") + " \u2014 " + pass + " passed, " + fail + " failed");
process.exit(fail === 0 ? 0 : 1);
