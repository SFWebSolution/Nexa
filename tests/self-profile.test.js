/* "Message yourself" is your OWN profile. It used to render a stripped
   synthetic contact (no coverUrl), so the cover fell back to the default
   gradient and looked different from the profile you reach from Settings.
   These checks pin both halves of the fix. */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const src = fs.readFileSync(path.join(__dirname, "..", "app-main.js"), "utf8");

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
const ok = (n, c, e) => {
  if (c) { pass++; console.log("  \u2713 " + n); }
  else { fail++; console.log("  \u2717 " + n + (e ? " \u2014 " + e : "")); }
};

const COVER = "https://res.cloudinary.com/demo/cover-real.jpg";

function makeEnv() {
  const calls = [];
  const ctx = {
    currentUser: { uid: "me", displayName: "Ada", photoURL: "https://x/avatar.jpg" },
    allUsersData: [{ uid: "me", displayName: "Ada", photo: "https://x/avatar.jpg", coverUrl: COVER, username: "ada" }],
    document: {
      getElementById: (id) => (id === "myName" ? { textContent: "Ada" } : { src: "https://x/avatar.jpg" }),
    },
    nexaAlert: () => {},
    openMyProfile: () => calls.push("openMyProfile"),
    nexaProfileShow: (u) => calls.push({ show: u }),
    isSelfChat: () => true,
    selectedUser: null,
    console,
  };
  vm.createContext(ctx);
  vm.runInContext(grab("getSelfContact") + "\n" + grab("openUserProfile"), ctx);
  return { ctx, calls };
}

console.log("\n1) the self contact carries the real profile fields");
{
  const { ctx } = makeEnv();
  const self = ctx.getSelfContact();
  ok("coverUrl comes from the real user doc", self.coverUrl === COVER, self.coverUrl);
  ok("username comes from the real user doc", self.username === "ada");
  ok("it still reads as you", /\(You\)$/.test(self.displayName), self.displayName);
  ok("it is flagged as self", self.isSelf === true);
}

console.log("\n2) the self contact survives a missing user record");
{
  const { ctx } = makeEnv();
  ctx.allUsersData = [];
  const self = ctx.getSelfContact();
  ok("still returns a usable contact", !!self && self.uid === "me");
  ok("coverUrl is empty rather than undefined", self.coverUrl === "");
  ok("name falls back to the header name", /Ada/.test(self.displayName));
}

console.log("\n3) opening the self-chat profile shows YOUR profile");
{
  const { ctx, calls } = makeEnv();
  ctx.selectedUser = ctx.getSelfContact();
  ctx.openUserProfile();
  ok("delegates to your own profile, not a stripped copy",
    calls.length === 1 && calls[0] === "openMyProfile", JSON.stringify(calls));
  ok("does not pass the synthetic contact to the profile page",
    !calls.some((c) => c && c.show && c.show.isSelf));
}

console.log("\n4) a normal contact still opens their profile");
{
  const { ctx, calls } = makeEnv();
  ctx.isSelfChat = () => false;
  ctx.selectedUser = { uid: "bob", displayName: "Bob", coverUrl: "https://x/bob.jpg" };
  ctx.openUserProfile();
  ok("opens the contact's own profile page",
    calls.length === 1 && calls[0] && calls[0].show && calls[0].show.uid === "bob", JSON.stringify(calls));
}

console.log("\n" + (fail === 0 ? "\u2713 PASSED" : "\u2717 FAILED") + " \u2014 " + pass + " passed, " + fail + " failed");
process.exit(fail === 0 ? 0 : 1);
