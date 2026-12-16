// Long-press context menu placement.
//
// The menu holds an emoji bar plus up to seven rows, so it is ~240x287 — but it
// used to be positioned with two hardcoded guesses (innerWidth - 220,
// innerHeight - 240/280) that were SMALLER than the menu. At the right or
// bottom edge the last rows (Edit, Delete) ran off the screen, which on a phone
// means the user simply cannot reach them.
//
// This suite pins the invariant rather than the implementation: for any tap
// point, the measured box must stay inside the visible area.

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..");
const JS = fs.readFileSync(path.join(ROOT, "app-main.js"), "utf8");
// Scan CODE only. The comment above positionCtxMenu explains the old guesses
// by name, so a naive scan of the whole file would match its own rationale.
const CODE = JS
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
const CSS = fs.readFileSync(path.join(ROOT, "dashboard.css"), "utf8");

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log("  \u2713 " + name); }
  else { fail++; console.log("  \u2717 " + name + (detail ? "\n      " + detail : "")); }
};
const t = (name, fn) => { try { fn(); } catch (e) { fail++; console.log("  \u2717 " + name + "\n      threw: " + e.message); } };

// Pull a top-level function out of app-main.js by brace matching.
function grab(name) {
  const start = JS.search(new RegExp("function\\s+" + name + "\\b"));
  if (start < 0) return null;
  let i = JS.indexOf("(", start), depth = 0;
  do { if (JS[i] === "(") depth++; else if (JS[i] === ")") depth--; i++; } while (depth > 0);
  let j = JS.indexOf("{", i), k = 1; j++;
  while (k > 0) { if (JS[j] === "{") k++; else if (JS[j] === "}") k--; j++; }
  return JS.slice(start, j);
}

console.log("\n\u2500\u2500 the positioning helper exists and is used \u2500\u2500");

const helperSrc = grab("positionCtxMenu");
t("positionCtxMenu is defined", () => {
  ok("the helper is present", !!helperSrc);
});

t("both context menus route through it", () => {
  // Count CALL sites only — the function's own definition also matches.
  const calls = (CODE.match(/positionCtxMenu\(menu, e\)/g) || []).length
    - (CODE.match(/function\s+positionCtxMenu\(menu, e\)/g) || []).length;
  // Two definitions of showCtxMenu exist (base + enhanced override); both must
  // route through the helper or one of them keeps the old broken geometry.
  ok("called from both showCtxMenu variants (" + calls + ")", calls === 2,
    "expected 2 call sites, found " + calls);
});

t("no hardcoded viewport clamps survive", () => {
  ok("the innerWidth - 220 guess is gone", !/innerWidth\s*-\s*220/.test(CODE));
  ok("the innerHeight - 240 guess is gone", !/innerHeight\s*-\s*240/.test(CODE));
  ok("the innerHeight - 280 guess is gone", !/innerHeight\s*-\s*280/.test(CODE));
});

console.log("\n\u2500\u2500 the menu can scroll when it is taller than the screen \u2500\u2500");

t("the menu is height-capped and scrollable", () => {
  const block = (CSS.match(/\.ctx-menu\s*\{[^}]*\}/) || [])[0] || "";
  ok("a max-height is declared", /max-height:\s*calc\(100dvh/.test(block),
    "without a cap a short screen clips the last rows");
  ok("overflow-y is auto", /overflow-y:\s*auto/.test(block));
  ok("the old overflow:hidden is gone", !/overflow:\s*hidden/.test(block),
    "overflow:hidden clipped Delete off the bottom edge");
});

console.log("\n\u2500\u2500 geometry: the box stays on screen for every tap point \u2500\u2500");

// Run the real helper against a stub menu so the maths is exercised, not
// re-implemented. This mirrors offsetWidth/offsetHeight of the real element.
function place(tapX, tapY, menuW, menuH, vpW, vpH, offset) {
  const style = {};
  const menu = { offsetWidth: menuW, offsetHeight: menuH, style };
  const win = { innerWidth: vpW, innerHeight: vpH };
  if (offset) win.visualViewport = offset;
  const ctx = { window: win, Math: Math, document: { getElementById: () => menu } };
  vm.createContext(ctx);
  vm.runInContext(helperSrc, ctx);
  ctx.positionCtxMenu(menu, { clientX: tapX, clientY: tapY });
  return {
    left: parseFloat(style.left),
    top: parseFloat(style.top),
    right: parseFloat(style.left) + menuW,
    bottom: parseFloat(style.top) + menuH,
  };
}

// 240x287 is the measured size of a group-chat menu with every item present.
const MW = 240, MH = 287;
const viewports = [[360, 640], [390, 844], [420, 900], [768, 1024]];
const MARGIN = 8;

t("no overflow at any edge on any common phone size", () => {
  let bad = [];
  for (const [W, H] of viewports) {
    const taps = [[0, 0], [W, 0], [0, H], [W, H], [W / 2, H / 2], [W - 2, H - 2]];
    for (const [x, y] of taps) {
      const r = place(x, y, MW, MH, W, H);
      if (r.left < 0 || r.top < 0 || r.right > W || r.bottom > H) {
        bad.push(W + "x" + H + " tap(" + x + "," + y + ") -> " +
          r.left + "," + r.top + " .. " + r.right + "," + r.bottom);
      }
    }
  }
  ok("zero overflow across " + viewports.length + " viewports", bad.length === 0, bad.join("\n      "));
});

t("it keeps a margin from the edge", () => {
  const r = place(0, 0, MW, MH, 390, 844);
  ok("respects the edge margin on the left/top",
    r.left >= MARGIN && r.top >= MARGIN, "got " + r.left + "," + r.top);
});

t("a tap low on the screen opens the menu ABOVE the finger", () => {
  const H = 800;
  const r = place(200, H - 10, MW, MH, 390, H);
  ok("flipped upwards (menu bottom at or above the tap)",
    r.bottom <= H - 10, "bottom " + r.bottom + " vs tap " + (H - 10));
  ok("and it is still fully visible", r.top >= 0 && r.bottom <= H);
});

t("a tap high on the screen opens the menu BELOW the finger", () => {
  const r = place(100, 40, MW, MH, 390, 844);
  ok("opens downward from the tap", r.top === 40, "top " + r.top);
});

t("the visible viewport is honoured when a keyboard shrinks it", () => {
  // visualViewport reports the area above the keyboard.
  const vv = { width: 390, height: 400, offsetLeft: 0, offsetTop: 0 };
  const r = place(195, 380, MW, MH, 390, 844, vv);
  ok("stays inside the shrunken viewport", r.bottom <= 400,
    "bottom " + r.bottom + " > 400");
});

t("an over-tall menu is pinned to the top rather than pushed off", () => {
  const r = place(100, 500, MW, 1200, 390, 800);
  ok("top is clamped into view", r.top >= MARGIN, "top " + r.top);
  ok("left is still sane", r.left >= MARGIN && r.left + MW <= 390);
});

console.log("");
if (fail) {
  console.log("\u2717 FAILED \u2014 " + pass + " passed, " + fail + " failed");
  process.exit(1);
}
console.log("\u2713 PASSED \u2014 " + pass + " passed, 0 failed");
