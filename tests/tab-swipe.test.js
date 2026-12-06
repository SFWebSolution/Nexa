/* Tab swipe must never steal a gesture that belongs to something else: chat
   scroll, swipe-to-reply on a bubble, the voice-note bar, an open modal. Each
   block below is a gesture the old UI already relied on. */
const fs = require("fs");
const vm = require("vm");
const src = fs.readFileSync(require("path").join(__dirname, "..", "app-main.js"), "utf8");

// Extract the real functions from the file (no mocks of the logic itself).
function grab(name) {
  const start = src.indexOf("function " + name + "(");
  if (start < 0) throw new Error("missing " + name);
  let i = src.indexOf("{", start), depth = 0;
  for (let j = i; j < src.length; j++) {
    if (src[j] === "{") depth++;
    else if (src[j] === "}") { depth--; if (depth === 0) return src.slice(start, j + 1); }
  }
  throw new Error("unbalanced " + name);
}
const orderLine = src.match(/const NEXA_SWIPE_ORDER = \[[^\]]*\];/)[0];
const ignoreLine = src.match(/const NEXA_SWIPE_IGNORE = 'input,[\s\S]*?\.messages';/)[0];

let pass = 0, fail = 0;
const ok = (n, c, e) => { if (c) { pass++; console.log("  \u2713 " + n); } else { fail++; console.log("  \u2717 " + n + (e ? " \u2014 " + e : "")); } };

function makeEnv({ overlays = [], chatOpen = false, targetCls = "", hScroll = false, vList = false } = {}) {
  const listeners = {};
  const switched = [];
  const overlayEls = overlays.map((cls) => ({
    classList: { contains: (c) => c === cls },
    offsetParent: {},
  }));
  // `hScroll` models a horizontal strip (carousel) the touch started inside:
  // the ancestor reports overflow-x:auto and more content than it shows.
  // hScroll: a real carousel — wide content, no vertical overflow.
  // vList:  the chat list — tall content that also computes overflow-x:auto,
  //         which must NOT count as a horizontal strip.
  const scroller = hScroll
    ? { nodeType: 1, scrollWidth: 900, clientWidth: 300, scrollHeight: 300, clientHeight: 300, parentElement: null }
    : vList
      ? { nodeType: 1, scrollWidth: 302, clientWidth: 300, scrollHeight: 5000, clientHeight: 600, parentElement: null }
      : null;
  const target = {
    nodeType: 1,
    parentElement: scroller,
    closest: (sel) => (targetCls && sel.includes(targetCls.split(",")[0].trim()) ? {} : null),
  };
  const doc = {
    body: { classList: { contains: (c) => chatOpen && c === "chat-open-mobile" } },
    getElementById: () => ({ classList: { contains: () => false } }),
    querySelectorAll: () => overlayEls,
    addEventListener: (t, fn) => { (listeners[t] = listeners[t] || []).push(fn); },
  };
  const ctx = {
    document: doc,
    window: {
      innerWidth: 390,
      _nexaSwipeBound: false,
      getComputedStyle: (n) => ({
        overflowX: ((hScroll || vList) && n === scroller) ? "auto" : "visible",
      }),
    },
    navigator: { vibrate: () => {} },
    currentTab: "chats",
    switchTab: (t) => switched.push(t),
    console,
  };
  vm.createContext(ctx);
  vm.runInContext(orderLine + "\n" + ignoreLine + "\n" + grab("nexaOverlayOpen") + "\n" + grab("nexaScrollsHorizontally") + "\n" + grab("nexaSwipeBlocked") + "\n" + grab("initTabSwipe"), ctx);
  ctx.initTabSwipe();
  const fire = (type, x, y, tgt = target) => (listeners[type] || []).forEach((fn) => fn({ touches: type === "touchend" || type === "touchcancel" ? [] : [{ clientX: x, clientY: y }], target: tgt }));
  return { fire, switched, ctx };
}

console.log("\n1) horizontal swipe moves between tabs");
{
  const { fire, switched } = makeEnv();
  fire("touchstart", 300, 400);
  fire("touchmove", 180, 405);
  ok("swipe left goes to the next tab", switched[0] === "stories", JSON.stringify(switched));
}
{
  const { fire, switched } = makeEnv();
  fire("touchstart", 100, 400);
  fire("touchmove", 220, 405);
  ok("swipe right goes back (no tab before Chats -> no move)", switched.length === 0, JSON.stringify(switched));
}
{
  const { fire, switched, ctx } = makeEnv();
  ctx.currentTab = "stories";
  fire("touchstart", 300, 400);
  fire("touchmove", 180, 400);
  ok("from Moments, swipe left reaches Connect", switched[0] === "connect", JSON.stringify(switched));
}

console.log("\n2) vertical scrolling is never hijacked");
{
  const { fire, switched } = makeEnv();
  fire("touchstart", 200, 300);
  fire("touchmove", 205, 480);
  ok("a vertical drag does not switch tabs", switched.length === 0, JSON.stringify(switched));
}
{
  const { fire, switched } = makeEnv();
  fire("touchstart", 200, 300);
  fire("touchmove", 240, 400);   // dx=40 dy=100 -> mostly vertical
  ok("a mostly-vertical drag does not switch tabs", switched.length === 0, JSON.stringify(switched));
}

console.log("\n2b) the chat list itself is swipeable");
{
  // The list you land on could not be swiped at all, so the gesture only
  // worked after tapping into another tab first.
  const { fire, switched } = makeEnv({ targetCls: "user-item" });
  fire("touchstart", 300, 400);
  fire("touchmove", 180, 405);
  ok("a swipe starting on a chat row switches tabs", switched[0] === "stories", JSON.stringify(switched));
}
{
  const { fire, switched } = makeEnv({ targetCls: "users" });
  fire("touchstart", 300, 400);
  fire("touchmove", 180, 402);
  ok("a swipe starting on the list container switches tabs", switched[0] === "stories", JSON.stringify(switched));
}
{
  // ...but a vertical drag through the list must still scroll it.
  const { fire, switched } = makeEnv({ targetCls: "user-item" });
  fire("touchstart", 200, 300);
  fire("touchmove", 210, 470);
  ok("scrolling the chat list does not switch tabs", switched.length === 0, JSON.stringify(switched));
}
{
  // ...and the reverse direction: a right-swipe from Moments returns to Chats.
  const { fire, switched, ctx } = makeEnv({ targetCls: "user-item" });
  ctx.currentTab = "stories";
  fire("touchstart", 120, 400);
  fire("touchmove", 260, 402);
  ok("right-swipe from Moments goes back to Chats", switched[0] === "chats", JSON.stringify(switched));
}

console.log("\n2c) a horizontal strip keeps the gesture for itself");
{
  // The "Find channels" carousel is a horizontal scroller. Swiping it used to
  // scroll the cards AND change tab, because the ignore list was a hardcoded
  // selector list that never mentioned it.
  const { fire, switched } = makeEnv({ hScroll: true });
  fire("touchstart", 300, 400);
  fire("touchmove", 180, 405);
  fire("touchend", 180, 405);
  ok("swiping the channel carousel does not switch tabs", switched.length === 0, "switched to " + switched.join(","));
}

console.log("\n2d) the vertical chat list still swipes");
{
  // The chat list scrolls vertically and, because CSS computes overflow-x to
  // auto when only overflow-y is set, it looks horizontally scrollable too.
  // It must keep the tab swipe or the whole list stops swiping.
  const { fire, switched } = makeEnv({ vList: true });
  fire("touchstart", 300, 400);
  fire("touchmove", 180, 405);
  fire("touchend", 180, 405);
  ok("the vertical chat list still swipes tabs", switched.length === 1, "switched " + switched.length);
}

console.log("\n3) gestures that belong to other controls are left alone");
{
  const { fire, switched } = makeEnv({ targetCls: "messages" });
  fire("touchstart", 300, 400);
  fire("touchmove", 150, 400);
  ok("a swipe inside the message list does not switch tabs", switched.length === 0);
}
{
  const { fire, switched } = makeEnv({ targetCls: "nexa-vn-player" });
  fire("touchstart", 300, 400);
  fire("touchmove", 150, 400);
  ok("a swipe on a voice-note player does not switch tabs", switched.length === 0);
}

console.log("\n4) an open chat is not swipeable");
{
  const { fire, switched } = makeEnv({ chatOpen: true });
  fire("touchstart", 300, 400);
  fire("touchmove", 150, 400);
  ok("a full-screen chat does not switch tabs", switched.length === 0);
}

console.log("\n5) an open overlay blocks the gesture");
{
  const { fire, switched } = makeEnv({ overlays: ["active"] });
  fire("touchstart", 300, 400);
  fire("touchmove", 150, 400);
  ok("a swipe with a modal open does not switch tabs", switched.length === 0);
}
{
  const { fire, switched } = makeEnv({ overlays: [] });
  fire("touchstart", 300, 400);
  fire("touchmove", 150, 400);
  ok("with nothing open, the same swipe does switch", switched.length === 1);
}

console.log("\n6) desktop is untouched");
{
  const { fire, switched, ctx } = makeEnv();
  ctx.window.innerWidth = 1400;
  fire("touchstart", 300, 400);
  fire("touchmove", 150, 400);
  ok("a wide viewport never switches on swipe", switched.length === 0);
}

console.log("\n7) one gesture = one tab change");
{
  const { fire, switched } = makeEnv();
  fire("touchstart", 300, 400);
  fire("touchmove", 180, 400);
  fire("touchmove", 100, 400);
  fire("touchmove", 50, 400);
  ok("a long drag fires only once", switched.length === 1, JSON.stringify(switched));
}

console.log("\n" + (fail === 0 ? "\u2713 PASSED" : "\u2717 FAILED") + " \u2014 " + pass + " passed, " + fail + " failed");
process.exit(fail === 0 ? 0 : 1);
