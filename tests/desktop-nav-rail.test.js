/**
 * Desktop navigation — the tab switcher is a RAIL COLUMN, not a phone row.
 *
 * On a laptop the nav used to be the phone control: five 46px icon-only squares
 * in a horizontal row inside the sidebar header. On a 1920px screen that reads
 * as a phone app stretched wide — unlabelled squares you must hover to tell
 * apart, stacked on top of the chat list they belong to. That is the
 * "make it like Facebook on a big screen" complaint.
 *
 * The fix has three parts and each one breaks the others if reverted alone:
 *
 *  1. The switcher is a SIBLING of `.top`, not a child. It must be able to
 *     occupy its own grid area beside the list.
 *  2. On desktop the sidebar is a GRID: `rail | list`. The rail sits under the
 *     brand header and the list keeps its full height.
 *  3. The sidebar WIDENS by the rail's width. A 380px sidebar with a 72px rail
 *     nested inside would leave 308px for a list designed at 380px — trading a
 *     bad nav for a worse list.
 *
 * The Connect/Community/Settings wide panes and the Moments feed shrink the
 * sidebar to a 168px rail on purpose; nesting a rail inside those would leave
 * ~90px for content, so they are excluded by the `:not()` guards. That is the
 * easiest thing to lose when editing the selector list.
 *
 * Run: node tests/desktop-nav-rail.test.js
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8").replace(/\r\n/g, "\n");

const DASH_CSS = read("dashboard.css");
const DASH_HTML = read("dashboard.html");

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log(`  \u2713 ${name}`); }
  catch (e) { fail++; console.log(`  \u2717 ${name}\n      ${e.message}`); }
};
const ok = (cond, msg) => { if (!cond) throw new Error(msg); };

const RAIL = "@media (min-width: 1024px)";
const notGuard = "body:not(.nexa-wide-pane):not(.nexa-wide-videos)";

console.log("\n\u2500\u2500 Markup \u2500\u2500");

t("the switcher is a sibling of .top, not a child", () => {
  const topStart = DASH_HTML.indexOf('<div class="top">');
  ok(topStart !== -1, ".top not found");
  const sw = DASH_HTML.indexOf('class="sidebar-tab-switcher"');
  ok(sw !== -1, "switcher not found");
  ok(sw > topStart, "switcher must come after .top opens");
  // Find where .top closes by scanning div depth from its opening tag.
  const seg = DASH_HTML.slice(topStart);
  let depth = 0, end = -1;
  const re = /<div\b|<\/div>/g;
  let m;
  while ((m = re.exec(seg))) {
    depth += m[0] === "</div>" ? -1 : 1;
    if (depth === 0) { end = topStart + m.index; break; }
  }
  ok(end !== -1, "could not find the end of .top");
  ok(sw > end, "switcher must be OUTSIDE .top so it can own its own grid area");
});

t("every tab carries a text label", () => {
  const labels = DASH_HTML.match(/class="s-tab-label">[^<]+</g) || [];
  ok(labels.length === 5, `expected 5 labelled tabs, found ${labels.length}`);
});

t("the five tab ids are unchanged (JS and the mobile nav use them)", () => {
  ["sTabChats", "sTabStories", "sTabConnect", "sTabCommunity", "sTabSettings"].forEach((id) => {
    ok(DASH_HTML.includes(`id="${id}"`), `${id} missing`);
  });
});

console.log("\n\u2500\u2500 Desktop grid \u2500\u2500");

t("the desktop block declares the rail | list grid", () => {
  ok(DASH_CSS.includes(`${notGuard} .sidebar {`), "sidebar grid rule missing or unscoped");
  const i = DASH_CSS.indexOf(`${notGuard} .sidebar {`);
  const block = DASH_CSS.slice(i, i + 500);
  ok(/display:\s*grid/.test(block), "sidebar must be a grid");
  ok(/grid-template-areas/.test(block) || /grid-template-columns/.test(block), "grid tracks missing");
});

t("the sidebar widens by the rail width instead of shrinking the list", () => {
  const i = DASH_CSS.indexOf(`${notGuard} .sidebar {`);
  const block = DASH_CSS.slice(i, i + 500);
  ok(/--nx-rail/.test(block), "rail width custom property missing");
  ok(/width:\s*calc\(380px \+ var\(--nx-rail\)\)/.test(block),
     "sidebar must be 380px + the rail, not 380px total");
  ok(/min-width:\s*calc\(380px \+ var\(--nx-rail\)\)/.test(block),
     "min-width must match width or the flex parent can shrink it");
});

t("the rail and list each own a grid area", () => {
  ok(DASH_CSS.includes(`${notGuard} .sidebar > .sidebar-tab-switcher {`), "rail rule missing");
  ok(DASH_CSS.includes(`${notGuard} .sidebar > .tab-panes-container {`), "list rule missing");
  ok(/grid-area:\s*rail/.test(DASH_CSS), "rail grid-area missing");
  ok(/grid-area:\s*list/.test(DASH_CSS), "list grid-area missing");
});

t("the rail stacks vertically on desktop", () => {
  const i = DASH_CSS.indexOf(`${notGuard} .sidebar > .sidebar-tab-switcher {`);
  const block = DASH_CSS.slice(i, i + 500);
  ok(/flex-direction:\s*column/.test(block), "rail must stack rows vertically");
});

console.log("\n\u2500\u2500 Scope guards \u2500\u2500");

t("the grid is excluded from the 168px rail modes", () => {
  // A rail inside a 168px sidebar leaves ~90px for content.
  ok(DASH_CSS.includes(`body:not(.nexa-wide-pane):not(.nexa-wide-videos) .sidebar {`),
     "the grid must be guarded against nexa-wide-pane / nexa-wide-videos");
  const grid = DASH_CSS.slice(DASH_CSS.indexOf(`${notGuard} .sidebar {`)).slice(0, 500);
  ok(/display:\s*grid/.test(grid), "guard must apply to the grid rule itself");
});

t("labels are hidden only below the desktop breakpoint", () => {
  ok(/@media \(max-width: 1023px\) \{\s*\.s-tab-label \{ display: none; \}/.test(DASH_CSS),
     "labels must be hidden below the desktop breakpoint");
  // The wide rails are COLUMN navs of full-width rows. Hiding the label there
  // left five unlabelled icon strips and Connect/Settings looked like they had
  // not rendered at all. They must stay labelled.
  ok(!/body\.nexa-wide-pane \.s-tab-label \{ display: none; \}/.test(DASH_CSS),
     "wide-pane rail must keep its labels");
  ok(!/body\.nexa-wide-videos \.s-tab-label \{ display: none; \}/.test(DASH_CSS),
     "Moments rail must keep its labels");
  ok(/body\.nexa-wide-pane \.sidebar-tab-switcher \.s-tab-label[\s\S]{0,200}display: block/.test(DASH_CSS),
     "the wide rail must explicitly show its labels");
  ok(/body\.nexa-wide-videos \.sidebar-tab-switcher \.s-tab-label[\s\S]{0,200}display: block/.test(DASH_CSS),
     "the Moments rail must explicitly show its labels");
});

t("phones hide the sidebar switcher entirely", () => {
  ok(/@media \(max-width: 768px\) \{\s*\.sidebar > \.sidebar-tab-switcher \{ display: none !important; \}/.test(DASH_CSS),
     "the mobile bottom nav owns navigation; the sidebar switcher must be hidden");
});

t("tablets get an even horizontal segmented row", () => {
  ok(/@media \(min-width: 769px\) and \(max-width: 1023px\)/.test(DASH_CSS),
     "tablet range rule missing");
  // `space-between` + a 46px cap left ~180px of slack spread into four ragged
  // gaps, so the row read as icons scattered across the sidebar. Equal flex
  // segments fill it evenly instead.
  ok(/justify-content: stretch/.test(DASH_CSS), "tablet row must fill evenly, not space-between");
  ok(!/\.sidebar > \.sidebar-tab-switcher \.s-tab-btn \{ flex: 1 1 0; max-width: 46px; \}/.test(DASH_CSS),
     "the 46px cap that caused the ragged gaps must be gone");
});

console.log("\n\u2500\u2500 Wide panes: only the ACTIVE one may be shown \u2500\u2500");

/* The wide-screen treatment lifts Connect / Community / Settings out of the
   sidebar into a fixed full-width pane. The rule used to select all three ids
   with no `.active` qualifier, so it set display:flex on ALL of them at once —
   each position:fixed over the same area at the same z-index:5. The LAST one in
   the DOM (Community) therefore painted on top, and tapping Settings or Connect
   showed Community. Both those tabs looked broken on a laptop; Community looked
   fine only because it happened to be last. */
t("the wide-pane layout is scoped to .active", () => {
  const ids = ["#tabPaneConnect", "#tabPaneCommunity", "#tabPaneSettings"];
  ids.forEach((id) => {
    ok(new RegExp("body\\.nexa-wide-pane " + id + "\\.active").test(DASH_CSS),
       `${id} must be qualified with .active`);
    ok(!new RegExp("body\\.nexa-wide-pane " + id + "\\s*[,{]").test(DASH_CSS),
       `${id} must never be styled WITHOUT .active — that shows every pane at once`);
  });
});

t("the base rule still hides inactive panes", () => {
  // The fix depends on .tab-pane { display:none } winning for the inactive
  // panes; the wide rule only says how the active one is laid out.
  ok(/^\.tab-pane \{\s*\n\s*display: none;/m.test(DASH_CSS),
     ".tab-pane must default to display:none");
  ok(/^\.tab-pane\.active \{\s*\n\s*display: flex;/m.test(DASH_CSS),
     ".tab-pane.active must be display:flex");
});

t("wide mode is only on for the tabs that have no conversation", () => {
  const APP = read("app-main.js");
  const m = /const NEXA_WIDE_PANE_TABS = \[([^\]]+)\]/.exec(APP);
  ok(!!m, "NEXA_WIDE_PANE_TABS must exist");
  const tabs = m[1].split(",").map((s) => s.trim().replace(/['"]/g, ""));
  ok(tabs.join(",") === "connect,community,settings",
     `wide-pane tabs must be connect,community,settings (got ${tabs.join(",")})`);
  ok(/window\.innerWidth >= 1024/.test(APP), "wide mode must be gated on the desktop breakpoint");
});

t("wide-videos and wide-pane can never both be on", () => {
  // Both classes are driven from the same tabName, so a single switch clears
  // the other. If they could co-exist, Stories and a tab pane would both be
  // position:fixed at z-index 5 and the same overlap bug would return.
  const APP = read("app-main.js");
  ok(/classList\.toggle\('nexa-wide-videos', wide\)/.test(APP), "wide-videos toggle missing");
  ok(/classList\.toggle\('nexa-wide-pane', wide\)/.test(APP), "wide-pane toggle missing");
  ok(/syncWideVideosMode\(tabName\);\s*\n\s*syncWidePaneMode\(tabName\);/.test(APP),
     "both syncs must run together on every tab switch");
});

console.log("\n\u2500\u2500 Line endings \u2500\u2500");

t("edited files keep CRLF", () => {
  ["dashboard.css", "dashboard.html"].forEach((f) => {
    const raw = fs.readFileSync(path.join(ROOT, f), "utf8");
    const crlf = (raw.match(/\r\n/g) || []).length;
    const lf = (raw.match(/\n/g) || []).length;
    ok(crlf > 0 && crlf === lf, `${f}: mixed line endings (${crlf} CRLF / ${lf} LF)`);
  });
});

console.log(`\n${fail === 0 ? "\u2713 PASSED" : "\u2717 FAILED"} — ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
