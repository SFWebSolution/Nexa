#!/usr/bin/env node
/* Display name + @username editing, end to end in a real browser.

   The cooldown arithmetic is covered by identity-cooldown.test.js. What this
   file covers is the part that actually broke things before: the UI has to read
   the lock state, hide the button when locked, write the RIGHT field, and refuse
   to write when the lock says no. A pure unit test cannot catch "changing your
   display name also stamped the username" — only driving the real handlers can.

   Firebase is replaced with an in-memory fake that records every write, so the
   assertions are about what the app would send to Firestore.

   Run: node tests/identity-edit.browser.test.js   (needs playwright) */
const http = require("http");
const fs = require("fs");
const path = require("path");
let chromium;
try { ({ chromium } = require("playwright")); }
catch (e) { ({ chromium } = require(path.join("/tmp/node_modules", "playwright"))); }

const ROOT = path.join(__dirname, "..");
const PORT = 12419;

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log("  \u2713 " + name); }
  else { fail++; console.log("  \u2717 " + name + (detail ? "\n      " + detail : "")); }
};

/* Take the whole identity block out of app-main.js verbatim.

   Slicing between two stable markers rather than brace-matching each function:
   the code contains braces inside strings and template literals, which defeats a
   naive brace counter (it truncates mid-function and the page dies with
   "await is only valid in async functions"). One contiguous slice cannot
   mis-count. */
function extractIdentityBlock(src) {
  const start = src.indexOf("const NEXA_USERNAME_RE = /^[a-z0-9_]{3,20}$/;");
  if (start === -1) throw new Error("identity block start not found");
  const end = src.indexOf("/* The self-note composer was removed from Personal Info", start);
  if (end === -1) throw new Error("identity block end not found");
  return src.slice(start, end);
}

const srv = http.createServer((req, res) => {
  const url = req.url.split("?")[0];
  const file = path.join(ROOT, url === "/" ? "index.html" : url);
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404); res.end(); return;
  }
  const mime = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" }[path.extname(file)]
    || "application/octet-stream";
  res.writeHead(200, { "Content-Type": mime });
  res.end(fs.readFileSync(file));
});

(async () => {
  await new Promise((r) => srv.listen(PORT, r));
  const appSrc = fs.readFileSync(path.join(ROOT, "app-main.js"), "utf8");
  const cooldownSrc = fs.readFileSync(path.join(ROOT, "nexa-identity-cooldown.js"), "utf8");

  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 900, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));

  await page.goto("http://localhost:" + PORT + "/tests/manual/blank.html");
  await page.waitForTimeout(200);

  // A neutral harness page: real app CSS so the rows render, plus the real
  // identity source with Firestore stubbed underneath it.
  await page.addStyleTag({ path: path.join(ROOT, "dashboard.css") });
  await page.addScriptTag({ content: cooldownSrc });

  const harness = `
    // ── fake Firestore ──────────────────────────────────────────────────
    window.__writes = [];
    window.__doc = {
      displayName: "Ada Lovelace",
      username: "ada",
      usernameChangeUsed: false
    };
    const clone = (o) => JSON.parse(JSON.stringify(o));
    const usersRef = () => ({
      doc: () => ({
        get: () => Promise.resolve({
          exists: true,
          data: () => clone(window.__doc)
        }),
        update: (u) => { window.__writes.push(u); Object.assign(window.__doc, u); return Promise.resolve(); }
      }),
      where: () => ({
        limit: () => ({
          get: () => Promise.resolve({ docs: [] })
        })
      })
    });
    window.db = { collection: () => usersRef() };
    window.currentUser = {
      uid: "u1",
      email: "ada@example.com",
      displayName: "Ada Lovelace",
      updateProfile: (p) => { window.__profileUpdate = p; return Promise.resolve(); }
    };
    window.showNotifToast = (m, t) => { window.__toasts = (window.__toasts || []).concat([{ m, t }]); };
    window.updateSavedAccountProfile = () => {};
    window.renderProfileTab = () => {};
    window.initReferralCard = () => {};
    window.lucide = { createIcons: () => {} };
    let _myUsername = null;

    // ── the DOM the handlers expect ─────────────────────────────────────
    document.body.innerHTML = \`
      <div class="nx-rows">
        <div class="nx-row"><span class="nx-row-text">
          <span class="nx-row-label">Display name</span>
          <span class="nx-row-value" id="profileRowName">Loading…</span>
          <span class="nx-row-sub" id="profileNameSub"></span>
        </span><button class="nx-row-action" id="changeNameBtn" style="display:none;">Change</button></div>
        <div class="nx-row"><span class="nx-row-text">
          <span class="nx-row-label">Username</span>
          <span class="nx-row-value" id="profileRowUsername">@—</span>
          <span class="nx-row-sub" id="profileCopySub"></span>
        </span><button class="nx-row-action" id="changeUsernameBtn" style="display:none;">Change</button></div>
      </div>
      <button id="profileTabUsername">@—</button>
      <div class="notif-settings-overlay" id="changeUsernameModal">
        <div class="notif-hdr"><div class="notif-title">
          <i data-lucide="at-sign" id="cuuIcon"></i> <span id="cuuTitle"></span>
        </div></div>
        <div class="cuu-subtitle" id="cuuSubtitle"></div>
        <div class="cuu-field-wrap"><span class="cuu-at" id="cuuAt">@</span>
          <input type="text" id="changeUsernameInput" class="cuu-input"></div>
        <div class="cuu-hint" id="cuuHint"></div>
        <div class="cuu-error" id="changeUsernameError"></div>
        <button class="note-save-btn cuu-save" id="changeUsernameSaveBtn"></button>
      </div>
      <div id="myName"></div>
    \`;
  `;

  const identitySrc = extractIdentityBlock(appSrc);

  await page.addScriptTag({ content: harness + "\n" + identitySrc });

  if (errors.length) { console.log("PAGE ERRORS:\n  " + errors.join("\n  ")); }
  const DAY = 24 * 60 * 60 * 1000;

  console.log("\n\u2500\u2500 a fresh user can edit both fields \u2500\u2500");
  {
    await page.evaluate(() => { window.__doc = { displayName: "Ada Lovelace", username: "ada" }; });
    await page.evaluate(() => window.refreshMyIdentityInfo());
    await page.waitForTimeout(150);
    const s = await page.evaluate(() => ({
      nameBtn: getComputedStyle(document.getElementById("changeNameBtn")).display,
      userBtn: getComputedStyle(document.getElementById("changeUsernameBtn")).display,
      nameSub: document.getElementById("profileNameSub").textContent,
      userSub: document.getElementById("profileCopySub").textContent,
    }));
    ok("the display-name Change button shows", s.nameBtn !== "none", s.nameBtn);
    ok("the username Change button shows", s.userBtn !== "none", s.userBtn);
    ok("the name hint promises a 30-day cadence", /30 days/.test(s.nameSub), s.nameSub);
    ok("the username hint promises a 30-day cadence", /30 days/.test(s.userSub), s.userSub);
  }

  console.log("\n\u2500\u2500 a locked field hides its button and counts down \u2500\u2500");
  {
    await page.evaluate((DAY) => {
      window.__doc = {
        displayName: "Ada Lovelace",
        displayNameChangedAt: Date.now() - 2 * DAY,
        username: "ada",
      };
    }, DAY);
    await page.evaluate(() => window.refreshMyIdentityInfo());
    await page.waitForTimeout(150);
    const s = await page.evaluate(() => ({
      nameBtn: getComputedStyle(document.getElementById("changeNameBtn")).display,
      userBtn: getComputedStyle(document.getElementById("changeUsernameBtn")).display,
      nameSub: document.getElementById("profileNameSub").textContent,
      userSub: document.getElementById("profileCopySub").textContent,
    }));
    ok("the changed field's button is hidden", s.nameBtn === "none", s.nameBtn);
    ok("the untouched field stays editable", s.userBtn !== "none", s.userBtn);
    ok("the lock text says how long is left", /Locked/.test(s.nameSub), s.nameSub);
    ok("the countdown is ~28 days", /28 days/.test(s.nameSub), s.nameSub);
    ok("changing the name did not lock the username", !/Locked/.test(s.userSub), s.userSub);
  }

  console.log("\n\u2500\u2500 the lock expires after 30 days \u2500\u2500");
  {
    await page.evaluate((DAY) => {
      window.__doc = { displayName: "Ada", displayNameChangedAt: Date.now() - 31 * DAY, username: "ada" };
    }, DAY);
    await page.evaluate(() => window.refreshMyIdentityInfo());
    await page.waitForTimeout(150);
    const disp = await page.evaluate(
      () => getComputedStyle(document.getElementById("changeNameBtn")).display);
    ok("the button comes back after 30 days", disp !== "none", disp);
  }

  console.log("\n\u2500\u2500 the editor targets the right field \u2500\u2500");
  {
    await page.evaluate(() => { window.__doc = { displayName: "Ada Lovelace", username: "ada" }; });
    await page.evaluate(() => window.openIdentityEditor("name"));
    await page.waitForTimeout(250);
    let s = await page.evaluate(() => ({
      title: document.getElementById("cuuTitle").textContent,
      sub: document.getElementById("cuuSubtitle").textContent,
      value: document.getElementById("changeUsernameInput").value,
      max: document.getElementById("changeUsernameInput").maxLength,
      at: getComputedStyle(document.getElementById("cuuAt")).display,
      save: document.getElementById("changeUsernameSaveBtn").textContent,
      hint: document.getElementById("cuuHint").textContent,
      open: document.getElementById("changeUsernameModal").classList.contains("active"),
    }));
    ok("the sheet opens", s.open);
    ok("the title is the display-name one", /Display Name/i.test(s.title), s.title);
    ok("it prefills the current name", s.value === "Ada Lovelace", JSON.stringify(s.value));
    ok("the @ prefix is hidden for a name", s.at === "none", s.at);
    ok("the save button says Save Name", /Save Name/.test(s.save), s.save);
    ok("the hint describes a name", /2.32 characters/.test(s.hint), s.hint);
    ok("the length cap is 32", s.max === 32, String(s.max));

    await page.evaluate(() => window.closeChangeUsernameModal());
    await page.evaluate(() => window.openIdentityEditor("username"));
    await page.waitForTimeout(250);
    s = await page.evaluate(() => ({
      title: document.getElementById("cuuTitle").textContent,
      value: document.getElementById("changeUsernameInput").value,
      max: document.getElementById("changeUsernameInput").maxLength,
      at: getComputedStyle(document.getElementById("cuuAt")).display,
      save: document.getElementById("changeUsernameSaveBtn").textContent,
    }));
    ok("the title is the username one", /Username/.test(s.title), s.title);
    ok("it prefills the current handle", s.value === "ada", JSON.stringify(s.value));
    ok("the @ prefix is back", s.at !== "none", s.at);
    ok("the save button says Save Username", /Save Username/.test(s.save), s.save);
    ok("the length cap is 20", s.max === 20, String(s.max));
    await page.evaluate(() => window.closeChangeUsernameModal());
  }

  // Open through the real entry point so the handler picks the field itself.
  const openEditor = async (field, value) => {
    await page.evaluate((f) => window.openIdentityEditor(f), field);
    await page.waitForTimeout(250);
    await page.evaluate((v) => {
      document.getElementById("changeUsernameInput").value = v;
      document.getElementById("changeUsernameError").textContent = "";
    }, value);
  };

  console.log("\n\u2500\u2500 saving a display name writes only the name fields \u2500\u2500");
  {
    await page.evaluate(() => {
      window.__writes = []; window.__profileUpdate = null;
      window.__doc = { displayName: "Ada Lovelace", username: "ada" };
    });
    await openEditor("name", "Ada Byron");
    await page.evaluate(() => window.saveIdentityChange());
    await page.waitForTimeout(300);
    const s = await page.evaluate(() => ({
      writes: window.__writes,
      auth: window.__profileUpdate,
      myName: document.getElementById("myName").textContent,
    }));
    ok("exactly one Firestore write", s.writes.length === 1, JSON.stringify(s.writes));
    const w = s.writes[0] || {};
    ok("it writes displayName", w.displayName === "Ada Byron", JSON.stringify(w));
    ok("it stamps displayNameChangedAt", typeof w.displayNameChangedAt === "number", JSON.stringify(w));
    ok("it does NOT touch username", !("username" in w), JSON.stringify(w));
    ok("it does NOT stamp usernameChangedAt", !("usernameChangedAt" in w), JSON.stringify(w));
    ok("the Auth profile is updated too", s.auth && s.auth.displayName === "Ada Byron",
      JSON.stringify(s.auth));
    ok("the sidebar name is refreshed", s.myName === "Ada Byron", JSON.stringify(s.myName));
  }

  console.log("\n\u2500\u2500 saving a username writes only the handle fields \u2500\u2500");
  {
    await page.evaluate(() => {
      window.__writes = []; window.__profileUpdate = null;
      window.__doc = { displayName: "Ada Byron", username: "ada", displayNameChangedAt: 1 };
    });
    await openEditor("username", "ADA_B");
    await page.evaluate(() => window.saveIdentityChange());
    await page.waitForTimeout(300);
    const s = await page.evaluate(() => ({ writes: window.__writes, auth: window.__profileUpdate }));
    const w = s.writes[0] || {};
    ok("it lowercases the handle", w.username === "ada_b", JSON.stringify(w));
    ok("it stamps usernameChangedAt", typeof w.usernameChangedAt === "number", JSON.stringify(w));
    ok("it does NOT touch displayName", !("displayName" in w), JSON.stringify(w));
    ok("it does NOT re-stamp displayNameChangedAt", !("displayNameChangedAt" in w), JSON.stringify(w));
    ok("it never writes the legacy flag", !("usernameChangeUsed" in w), JSON.stringify(w));
    ok("no Auth profile write for a handle change", s.auth === null, JSON.stringify(s.auth));
  }

  console.log("\n\u2500\u2500 a locked field refuses the write \u2500\u2500");
  {
    await page.evaluate(() => {
      window.__writes = [];
      window.__doc = { displayName: "Ada", username: "ada" };
    });
    await openEditor("name", "Sneaky");
    // The sheet is open and was editable; another device changes the name now.
    await page.evaluate((DAY) => {
      window.__doc.displayNameChangedAt = Date.now() - 1 * DAY;
    }, DAY);
    await page.evaluate(() => window.saveIdentityChange());
    await page.waitForTimeout(300);
    const s = await page.evaluate(() => ({
      writes: window.__writes,
      err: document.getElementById("changeUsernameError").textContent,
    }));
    ok("nothing is written while locked", s.writes.length === 0, JSON.stringify(s.writes));
    ok("the error explains the lock", /locked/i.test(s.err), s.err);
    ok("the error names the remaining time", /2[0-9] days/.test(s.err), s.err);
  }

  console.log("\n\u2500\u2500 validation \u2500\u2500");
  {
    const cases = [
      ["username", "", /empty/i, "an empty handle is rejected"],
      ["username", "ab", /3.20/, "a 2-char handle is rejected"],
      ["username", "has space", /3.20/, "a handle with a space is rejected"],
      ["username", "UPPER!", /3.20/, "a handle with punctuation is rejected"],
      ["name", "a", /at least 2/i, "a 1-char name is rejected"],
      ["name", "x".repeat(33), /32/, "a 33-char name is rejected"],
    ];
    for (const [field, value, re, label] of cases) {
      await page.evaluate(() => {
        window.__writes = [];
        window.__doc = { displayName: "Ada", username: "ada" };
      });
      await openEditor(field, value);
      await page.evaluate(() => window.saveIdentityChange());
      await page.waitForTimeout(120);
      const s = await page.evaluate(() => ({
        writes: window.__writes.length,
        err: document.getElementById("changeUsernameError").textContent,
      }));
      ok(label, s.writes === 0 && re.test(s.err), JSON.stringify(s));
    }

    // A valid one still goes through, so the guards above aren't just "always fail".
    await page.evaluate(() => {
      window.__writes = [];
      window.__doc = { displayName: "Ada", username: "ada" };
    });
    await openEditor("name", "Ad");
    await page.evaluate(() => window.saveIdentityChange());
    await page.waitForTimeout(250);
    const s = await page.evaluate(() => window.__writes);
    ok("a valid 2-char name is accepted", s.length === 1 && s[0].displayName === "Ad",
      JSON.stringify(s));
  }

  console.log("\n\u2500\u2500 a taken username is refused \u2500\u2500");
  {
    await page.evaluate(() => {
      window.__writes = [];
      window.__doc = { displayName: "Ada", username: "ada" };
    });
    await openEditor("username", "taken");
    await page.evaluate(() => {
      // Make the uniqueness query return somebody else.
      const orig = window.db.collection;
      window.db.collection = () => ({
        doc: () => ({
          get: () => Promise.resolve({ exists: true, data: () => JSON.parse(JSON.stringify(window.__doc)) }),
          update: (u) => { window.__writes.push(u); return Promise.resolve(); },
        }),
        where: () => ({ limit: () => ({ get: () => Promise.resolve({ docs: [{ id: "someone-else" }] }) }) }),
      });
    });
    await page.evaluate(() => window.saveIdentityChange());
    await page.waitForTimeout(250);
    const s = await page.evaluate(() => ({
      writes: window.__writes.length,
      err: document.getElementById("changeUsernameError").textContent,
    }));
    ok("a taken handle is not written", s.writes === 0, JSON.stringify(s.writes));
    ok("the error says it is taken", /taken/i.test(s.err), s.err);
  }

  console.log("\n\u2500\u2500 the legacy permanent flag does not lock anyone out \u2500\u2500");
  {
    // Old users carry usernameChangeUsed:true with no timestamp. Under the old
    // rule they could never change again; the new rule must let them.
    await page.evaluate(() => {
      window.__doc = { displayName: "Ada", username: "ada", usernameChangeUsed: true };
    });
    await page.evaluate(() => window.refreshMyIdentityInfo());
    await page.waitForTimeout(150);
    const s = await page.evaluate(() => ({
      btn: getComputedStyle(document.getElementById("changeUsernameBtn")).display,
      sub: document.getElementById("profileCopySub").textContent,
    }));
    ok("a legacy-flagged user can still change", s.btn !== "none", s.btn);
    ok("their hint promises the 30-day cadence", /30 days/.test(s.sub), s.sub);
  }

  console.log("\n\u2500\u2500 no runtime errors \u2500\u2500");
  ok("the page threw nothing", errors.length === 0, errors.join("\n      "));

  await browser.close();
  srv.close();

  console.log("\n" + "=".repeat(64));
  console.log(fail === 0 ? "All " + pass + " checks passed." : pass + " passed, " + fail + " FAILED");
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
