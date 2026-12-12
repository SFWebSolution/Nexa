#!/usr/bin/env node
/* A text story's chosen background must fill the WHOLE screen.
   The viewer used to colour only the 9:16 frame inside the padded content area,
   so ~29% of the screen (measured 70.8% covered) stayed blue. */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..");
const APP = fs.readFileSync(path.join(ROOT, "app-main.js"), "utf8");
const CSS = fs.readFileSync(path.join(ROOT, "dashboard.css"), "utf8");

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); console.log("  \u2713 " + name); pass++; }
  catch (e) { console.log("  \u2717 " + name + "\n      " + e.message); fail++; }
}
function ok(c, m) { if (!c) throw new Error(m || "assertion failed"); }

function grabFn(src, name) {
  const i = src.indexOf("function " + name + "(");
  if (i < 0) throw new Error("missing " + name);
  let depth = 1, k = src.indexOf("{", i) + 1;
  while (k < src.length && depth) {
    if (src[k] === "{") depth++;
    else if (src[k] === "}") depth--;
    k++;
  }
  return src.slice(i, k);
}

const presetsSrc = APP.match(/const STORY_BG_PRESETS = \[[\s\S]*?\];/)[0];
const ctx = { document: { getElementById: () => null }, console };
vm.createContext(ctx);
// `const` does not leak onto the context object, so hand the array back out
// explicitly and bind storyBgPreset to it.
vm.runInContext(
  presetsSrc + "\n" + grabFn(APP, "storyBgPreset") +
  "\nthis.__presets = STORY_BG_PRESETS; this.__preset = storyBgPreset;",
  ctx
);
const PRESETS = ctx.__presets;
const storyBgPreset = ctx.__preset;

console.log("\n\u2500\u2500 Presets \u2500\u2500");

t("every preset has an id, a gradient and an ink", () => {
  ok(PRESETS.length >= 10, "expected a full palette, got " + PRESETS.length);
  PRESETS.forEach((p) => {
    ok(/^[a-z]+$/.test(p.id), "bad id " + p.id);
    ok(/linear-gradient/.test(p.css), "bad css for " + p.id);
    ok(p.ink === "light" || p.ink === "dark", "bad ink for " + p.id);
  });
});

t("an unknown/missing key falls back to classic (legacy stories)", () => {
  ok(storyBgPreset("nope").id === "classic", "unknown key must fall back");
  ok(storyBgPreset(undefined).id === "classic", "undefined must fall back");
});

console.log("\n\u2500\u2500 The viewer themes the whole screen \u2500\u2500");

const start = APP.indexOf("const textTheme = ");
const end = APP.indexOf("const storyFrame = document.createElement");
ok(start > 0 && end > start, "theme block not found in renderStorySlide");
const block = APP.slice(start, end);

function makeEl() {
  const cls = new Set();
  return {
    innerHTML: "",
    classList: {
      toggle: (c, on) => { if (on) cls.add(c); else cls.delete(c); },
      add: (c) => cls.add(c),
      contains: (c) => cls.has(c),
    },
    style: {},
    appendChild() {},
    querySelector: () => null,
    remove() {},
  };
}

function run(story) {
  const n = {
    storyViewerOverlay: makeEl(), storyViewerMain: makeEl(),
    storyViewerBg: makeEl(), storyViewerContent: makeEl(),
  };
  const doc = { getElementById: (id) => n[id] || null, createElement: makeEl };
  const fn = new Function("story", "document", "storyBgPreset",
    block + "\nreturn { theme: textTheme, bg: bg.style.background };");
  return { out: fn(story, doc, storyBgPreset), n };
}

t("a text story with a bg marks the overlay themed", () => {
  const { n } = run({ type: "text", bg: "rose", text: "hi" });
  ok(n.storyViewerOverlay.classList.contains("story-themed"), "overlay not themed");
  ok(n.storyViewerContent.classList.contains("is-text-story"), "content not full-bleed");
});

t("the backdrop is painted with the CHOSEN colour, not the blue wash", () => {
  const { out } = run({ type: "text", bg: "rose", text: "hi" });
  ok(/f43f5e|a21caf/.test(out.bg), "backdrop should carry the rose preset, got: " + out.bg);
  ok(!/var\(--primary\)/.test(out.bg), "backdrop must not fall back to the blue var");
});

t("a legacy text story with no bg keeps the old blue", () => {
  const { out, n } = run({ type: "text", text: "old" });
  ok(/var\(--primary\)/.test(out.bg), "legacy story must keep the old look");
  ok(!n.storyViewerOverlay.classList.contains("story-themed"), "legacy must not be themed");
});

t("photo and music stories are NOT themed (frame stays 9:16)", () => {
  const shapes = [{ type: "image", url: "x.jpg", bg: "rose" }, { type: "music" }];
  shapes.forEach((s) => {
    const { n } = run(s);
    ok(!n.storyViewerOverlay.classList.contains("story-themed"), s.type + " must not be themed");
    ok(!n.storyViewerContent.classList.contains("is-text-story"), s.type + " must keep its frame");
  });
});

console.log("\n\u2500\u2500 CSS makes the slide fill the screen \u2500\u2500");

t("the themed content drops its letterbox padding", () => {
  ok(/\.story-viewer-overlay\.story-themed \.story-viewer-content\.is-text-story\s*\{[^}]*padding:\s*0/.test(CSS),
     "themed content must have padding:0");
});

t("the themed frame drops 9:16 and fills its parent", () => {
  const m = CSS.match(/\.story-viewer-content\.is-text-story \.story-viewer-frame\s*\{[^}]*\}/);
  ok(m, "frame override missing");
  ok(/aspect-ratio:\s*auto/.test(m[0]), "frame must not stay 9:16");
  ok(/height:\s*100%/.test(m[0]) && /width:\s*100%/.test(m[0]), "frame must fill its parent");
});

t("the themed column is no longer capped at 420px", () => {
  ok(/\.story-viewer-overlay\.story-themed \.story-viewer-main\s*\{[^}]*max-width:\s*none/.test(CSS),
     "the 420px column cap must be lifted for text stories");
});

console.log("\n\u2500\u2500 The colour survives a reshare \u2500\u2500");

t("reshareStory carries bg forward", () => {
  const fn = grabFn(APP, "reshareStory");
  ok(/bg:\s*story\.bg/.test(fn), "a reshared text story must keep its colour");
});

console.log("\n\u2500\u2500 Line endings \u2500\u2500");

t("edited files keep CRLF", () => {
  ["app-main.js", "dashboard.css", "dashboard.html"].forEach((f) => {
    const raw = fs.readFileSync(path.join(ROOT, f)).toString("binary");
    const crlf = raw.split("\r\n").length - 1;
    const lf = raw.split("\n").length - 1;
    ok(lf - crlf === 0, f + " has " + (lf - crlf) + " bare LF");
  });
});

console.log("\n" + (fail === 0 ? "\u2713 PASSED" : "\u2717 FAILED") +
  " \u2014 " + pass + " passed, " + fail + " failed");
process.exit(fail === 0 ? 0 : 1);
