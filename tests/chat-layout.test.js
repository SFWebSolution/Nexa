#!/usr/bin/env node
/* Chat layout: Telegram-style grouping and the capsule composer.

   The timestamp used to live INSIDE the bubble. Moving it out is a structural
   change — it changes what the caption sits on, where reactions get inserted,
   and which element the in-place tick update targets. These checks pin that
   down, plus the grouping rule (one caption per run) and the composer geometry
   the repo notes warn about. */
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const JS = fs.readFileSync(path.join(ROOT, "app-main.js"), "utf8");
const CSS = fs.readFileSync(path.join(ROOT, "dashboard.css"), "utf8");

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); console.log("  \u2713 " + name); pass++; }
  catch (e) { console.log("  \u2717 " + name + "\n      " + e.message); fail++; }
}
function ok(c, m) { if (!c) throw new Error(m || "assertion failed"); }

function extractFn(src, name) {
  const start = src.search(new RegExp("function\\s+" + name + "\\s*\\("));
  if (start < 0) throw new Error("function not found: " + name);
  let p = src.indexOf("(", start), pd = 0;
  do { if (src[p] === "(") pd++; else if (src[p] === ")") pd--; p++; } while (p < src.length && pd > 0);
  let i = src.indexOf("{", p), depth = 1;
  i++;
  while (i < src.length && depth > 0) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") depth--;
    i++;
  }
  return src.slice(start, i);
}

console.log("\n\u2500\u2500 the caption lives under the bubble \u2500\u2500");

t("buildMsgMeta exists and produces a .msg-meta node", () => {
  const fn = extractFn(JS, "buildMsgMeta");
  ok(/className = "msg-meta"/.test(fn), "must create the caption node");
  ok(/formatClock\(msg\.createdAt\)/.test(fn), "must render the time");
});

t("no builder emits .msg-meta into the bubble's innerHTML", () => {
  // The old code did `inner += '<div class="msg-meta">…'`. If that comes back,
  // the caption is inside the bubble again and the layout silently reverts.
  ok(!/inner \+= `[^`]*class="msg-meta"/.test(JS),
    "the meta must not be part of the bubble markup");
});

t("both 1:1 and group messages append the caption after the row", () => {
  const sites = JS.match(/el\.appendChild\(buildMsgMeta\(/g) || [];
  ok(sites.length === 2, "expected 1:1 + group call sites, found " + sites.length);
});

t("the caption is appended AFTER the row, never before", () => {
  const re = /el\.appendChild\(row\);\s*\r?\n\s*el\.appendChild\(buildMsgMeta\(/g;
  const hits = JS.match(re) || [];
  ok(hits.length === 2, "expected both sites to append row first, found " + hits.length);
});

console.log("\n\u2500\u2500 in-place updates still find the caption \u2500\u2500");

t("the tick update targets .msg-meta on the message, not the bubble", () => {
  ok(/msgEl\.querySelector\("\.msg-meta"\)/.test(JS),
    "the in-place path must query from msgEl");
});

t("reactions are never inserted before .msg-meta inside the bubble", () => {
  // `.msg-meta` is a sibling of `.bubble` now; using it as an insertBefore
  // reference throws NotFoundError and kills the reaction update.
  const fn = extractFn(JS, "updateMsgReactionsInPlace");
  ok(!/insertBefore\(newEl, metaEl\)/.test(fn),
    "must not insertBefore a node that is not a child of the bubble");
  ok(/nexa-vn-player/.test(fn), "should anchor on the voice-note player instead");
});

t("the voice-note player is appended, not inserted before the caption", () => {
  const bad = JS.match(/bubble\.insertBefore\(vnNode/g) || [];
  ok(bad.length === 0, "found " + bad.length + " stale insertBefore(vnNode) sites");
});

console.log("\n\u2500\u2500 grouping: one caption per run \u2500\u2500");

t("same-sender messages are pulled together, but never overlap", () => {
  // The visible gap between two bubbles is (.messages gap) + (.msg margin-top).
  // A run must be TIGHTER than the default rhythm yet still positive: a
  // negative margin here used to combine with the flex gap into a measured
  // -1px, so consecutive bubbles physically overlapped and read as one slab.
  // Only the 1:1 chat showed it, because groups never get `same-sender`.
  const px = (re) => { const m = CSS.match(re); return m ? parseFloat(m[1]) : null; };
  const containerGap = px(/\.messages\s*\{[^}]*?\bgap:\s*(-?[\d.]+)px/);
  const baseMargin   = px(/\.msg\s*\{\s*margin-top:\s*(-?[\d.]+)px/);
  const runMargin    = px(/\.msg\.same-sender\s*\{\s*margin-top:\s*(-?[\d.]+)px/);
  ok(containerGap !== null, "the message list should declare a gap");
  ok(baseMargin !== null, "the base .msg should declare a margin-top");
  ok(runMargin !== null, "a run should declare its own margin-top");
  ok(runMargin < baseMargin,
    "a run should be tighter than the default rhythm (" + runMargin + " < " + baseMargin + ")");
  const runGap  = containerGap + runMargin;
  const baseGap = containerGap + baseMargin;
  ok(runGap > 0, "consecutive bubbles must not overlap (run gap " + runGap + "px)");
  ok(baseGap > runGap, "separate senders must stay further apart than a run");
});

t("the caption is hidden on messages FOLLOWED by the same sender", () => {
  // `same-sender` marks every message in a run except the first, so hiding on
  // `:has(+ .msg.same-sender)` captions the run once, at its end. Hiding on
  // `.same-sender` itself captions only the FIRST bubble, which is backwards.
  ok(/\.msg:has\(\+ \.msg\.same-sender\) \.msg-meta\s*\{\s*display:\s*none/.test(CSS),
    "must hide the caption except on the last message of a run");
  ok(!/\.msg\.same-sender \.msg-meta\s*\{\s*display:\s*none/.test(CSS),
    "must NOT hide the caption on same-sender itself (that inverts the run)");
});

t("hiding degrades safely without :has() support", () => {
  // No :has() -> every caption shows, which is the old behaviour.
  ok(!/\.msg\.same-sender[^{]*\{[^}]*visibility:\s*hidden/.test(CSS),
    "must not use visibility so unsupported browsers simply show all captions");
});

console.log("\n\u2500\u2500 caption legibility \u2500\u2500");

t("the caption carries no opacity multiplier", () => {
  // Check the .msg-meta rule itself. `opacity: 1` elsewhere in the block is
  // fine (it is an explicit reset), and .msg-edited's .8 is a secondary label.
  const start = CSS.indexOf("MESSAGE LAYOUT");
  const rule = CSS.slice(CSS.indexOf(".msg-meta {", start), CSS.indexOf("}", CSS.indexOf(".msg-meta {", start)));
  ok(!/opacity:\s*0?\.\d+/.test(rule),
    "a fractional alpha on .msg-meta drops the dark theme below WCAG AA");
});

t("the caption shows a clock, not a date", () => {
  // The day chip above already states the date, so an old chat rendered
  // "Jan 1" under every bubble. formatClock is clock-only by design.
  const fn = extractFn(JS, "buildMsgMeta");
  ok(/formatClock\(msg\.createdAt\)/.test(fn), "buildMsgMeta must use formatClock");
  const clock = extractFn(JS, "formatClock");
  ok(!/toDateString|Yesterday|months/.test(clock), "formatClock must not emit dates");
  ok(/getHours\(\)/.test(clock) && /getMinutes\(\)/.test(clock), "must render HH:MM");
});

t("chat-list previews keep the date-aware formatter", () => {
  // formatTime is still correct where a date IS the useful signal.
  const fn = extractFn(JS, "formatTime");
  ok(/toDateString/.test(fn), "formatTime should stay date-aware for previews");
});

t("the caption uses --text-2, not --text-3", () => {
  // --text-3 measured 3.7:1 on the light chat background for 10.5px text.
  const block = CSS.slice(CSS.indexOf("MESSAGE LAYOUT"));
  ok(/\.msg\.me > \.msg-meta,[\s\S]{0,120}color: var\(--text-2\)/.test(block),
    "the under-bubble caption needs the AA-passing token");
});

t("no stale rule colours the caption for its old home inside the bubble", () => {
  ok(!/\.msg\.me \.bubble \.msg-meta/.test(CSS),
    "bubble-scoped caption colouring is dead code and misleads future edits");
});

console.log("\n\u2500\u2500 day chip \u2500\u2500");

t("the chip is a centred pill with no side rules", () => {
  ok(/\.date-sep\s*\{[^}]*justify-content:\s*center/.test(CSS), "must be centred");
  ok(/\.date-sep::before,\s*\r?\n\.date-sep::after\s*\{\s*display:\s*none/.test(CSS),
    "the full-width rules must be off");
});

console.log("\n\u2500\u2500 composer geometry (do not regress) \u2500\u2500");

t("the send button keeps ONE token for both axes", () => {
  // Hardcoding width/height separately is what once squashed it into an oval.
  const block = CSS.slice(CSS.indexOf("--composer-ctl: 44px"));
  ok(/width: var\(--composer-ctl\) !important/.test(block), "width from the token");
  ok(/height: var\(--composer-ctl\) !important/.test(block), "height from the token");
  ok(/min-height: var\(--composer-ctl\) !important/.test(block), "min-height too");
});

t("the pill is at least as tall as the control token", () => {
  ok(/\.input-area \.input-wrap\s*\{\s*min-height: var\(--composer-ctl\) !important/.test(CSS),
    "the pill must be >= 44px so the button sits inside it");
});

t("the textarea rests at one line", () => {
  ok(/--composer-line: 22px/.test(CSS), "the single-line height token must exist");
  ok(/textarea#text\s*\{[\s\S]{0,200}height: var\(--composer-line\)/.test(CSS),
    "without a real height the box falls back to two rows");
});

t("the restyle rounds the pill without touching the tokens", () => {
  const block = CSS.slice(CSS.indexOf("MESSAGE LAYOUT"));
  ok(/\.input-wrap\s*\{[\s\S]{0,300}border-radius:\s*999px/.test(block), "capsule shape");
  ok(!/--composer-ctl:\s*(?!44px)/.test(block), "must not redefine the control token");
});

console.log("\n\u2500\u2500 line endings \u2500\u2500");
t("CRLF preserved", () => {
  ["app-main.js", "dashboard.css"].forEach((f) => {
    const raw = fs.readFileSync(path.join(ROOT, f)).toString("binary");
    const lf = raw.split("\n").length - 1;
    const crlf = raw.split("\r\n").length - 1;
    ok(lf - crlf === 0, f + " has " + (lf - crlf) + " bare LF");
  });
});

console.log("\n" + (fail === 0 ? "\u2713 PASSED" : "\u2717 FAILED") +
  " \u2014 " + pass + " passed, " + fail + " failed");
process.exit(fail === 0 ? 0 : 1);
