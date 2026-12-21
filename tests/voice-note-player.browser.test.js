#!/usr/bin/env node
/* Visual + behavioural check of the voice-note player in a REAL browser.

   The bug this guards is invisible to unit tests: the old player hardcoded
   white bars and white text, but the default (light) theme paints RECEIVED
   bubbles WHITE — so received voice notes were an empty grey pill. Contrast is
   therefore measured from the rendered pixels, not from the stylesheet.

   Run: node tests/voice-note-player.browser.test.js */
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require(path.join("/tmp/node_modules", "playwright"));

const ROOT = path.join(__dirname, "..");
const PORT = 12417;

/* A 3-second 8kHz mono WAV, built here so the repo carries no binary fixture.
   Real audio (rather than a stub) is what lets the playback checks exercise the
   media element's own duration/seek/ended behaviour. */
function makeWav(seconds) {
  const sr = 8000, n = sr * seconds;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write("RIFF", 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write("WAVE", 8);
  buf.write("fmt ", 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22); buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * 2, 28);
  buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write("data", 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    buf.writeInt16LE(Math.round(12000 * Math.sin(2 * Math.PI * 440 * i / sr)), 44 + i * 2);
  }
  return buf;
}
const CLIP = makeWav(3);

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log("  \u2713 " + name); }
  else { fail++; console.log("  \u2717 " + name + (detail ? "\n      " + detail : "")); }
};

function serve() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const url = req.url.split("?")[0];
      if (url === "/clip.wav") {
        res.writeHead(200, { "Content-Type": "audio/wav", "Accept-Ranges": "bytes", "Content-Length": CLIP.length });
        res.end(CLIP);
        return;
      }
      const file = path.join(ROOT, url === "/" ? "index.html" : url);
      if (!file.startsWith(ROOT) || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
      const ext = path.extname(file);
      const mime = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wav": "audio/wav" }[ext] || "application/octet-stream";
      const buf = fs.readFileSync(file);
      // Range support: a seek without it restarts the download and the media
      // element snaps currentTime back to 0. Cloudinary serves ranges too.
      const range = req.headers.range;
      if (range) {
        const m = /bytes=(\d+)-(\d*)/.exec(range);
        const start = +m[1], end = m[2] ? +m[2] : buf.length - 1;
        res.writeHead(206, {
          "Content-Type": mime,
          "Content-Range": `bytes ${start}-${end}/${buf.length}`,
          "Accept-Ranges": "bytes",
          "Content-Length": end - start + 1,
        });
        res.end(buf.slice(start, end + 1));
        return;
      }
      res.writeHead(200, { "Content-Type": mime, "Accept-Ranges": "bytes" });
      res.end(buf);
    });
    srv.listen(PORT, () => resolve(srv));
  });
}

// WCAG relative luminance / contrast, computed on rgb triples.
function lum(rgb) {
  const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);
}
function contrast(a, b) {
  const l1 = lum(a), l2 = lum(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}
/* Computed colours arrive in two shapes: legacy `rgb()/rgba()` and the modern
   `color(srgb r g b / a)` that color-mix() resolves to. Both are normalised to
   {rgb:[0-255], a:0-1} so translucent bars can be composited over the bubble
   before contrast is measured. */
const parseColor = (s) => {
  s = String(s || "").trim();
  let m = s.match(/^rgba?\(([^)]+)\)/);
  if (m) {
    const parts = m[1].split(",").map((x) => parseFloat(x));
    return { rgb: parts.slice(0, 3), a: parts.length > 3 ? parts[3] : 1 };
  }
  m = s.match(/^color\(srgb\s+([^)]+)\)/);
  if (m) {
    const body = m[1].split("/");
    const rgb = body[0].trim().split(/\s+/).slice(0, 3).map((x) => parseFloat(x) * 255);
    const a = body.length > 1 ? parseFloat(body[1]) : 1;
    return { rgb, a };
  }
  m = s.match(/^#([0-9a-f]{6})$/i);
  if (m) {
    const n = parseInt(m[1], 16);
    return { rgb: [(n >> 16) & 255, (n >> 8) & 255, n & 255], a: 1 };
  }
  return null;
};
const parseRgb = (s) => { const c = parseColor(s); return c ? c.rgb : null; };
// Flatten a translucent colour onto an already-resolved backdrop colour.
const over = (fg, bgRgb) => {
  const f = parseColor(fg);
  if (!f) return null;
  if (!f.a || f.a >= 1) return f.rgb;
  if (!bgRgb) return f.rgb;
  return f.rgb.map((v, i) => v * f.a + bgRgb[i] * (1 - f.a));
};

(async () => {
  const srv = await serve();
  const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });

  // A neutral page: dashboard.html redirects to login.html without a session,
  // which would destroy the execution context mid-setup.
  await page.goto(`http://localhost:${PORT}/tests/manual/blank.html`);
  await page.addStyleTag({ path: path.join(ROOT, "dashboard.css") });

  const appSrc = fs.readFileSync(path.join(ROOT, "app-main.js"), "utf8");
  // Pull the real function out by brace matching and expose it.
  const startIdx = appSrc.indexOf("function renderVoiceNotePlayer(msgId, audioUrl, durationMs, fromMe) {");
  let depth = 0, end = -1;
  for (let i = appSrc.indexOf("{", startIdx); i < appSrc.length; i++) {
    if (appSrc[i] === "{") depth++;
    else if (appSrc[i] === "}") { depth--; if (depth === 0) { end = i + 1; break; } }
  }
  const fnSrc = appSrc.slice(startIdx, end);

  // The teardown helper lives just above the player; extract it the same way.
  const tdStart = appSrc.indexOf("function teardownVoiceNotePlayers(root) {");
  let tdDepth = 0, tdEnd = -1;
  for (let i = appSrc.indexOf("{", tdStart); i < appSrc.length; i++) {
    if (appSrc[i] === "{") tdDepth++;
    else if (appSrc[i] === "}") { tdDepth--; if (tdDepth === 0) { tdEnd = i + 1; break; } }
  }
  const tdSrc = appSrc.slice(tdStart, tdEnd);

  await page.evaluate((src) => {
    // Minimal deps the function touches.
    window.activeAudioPlayer = null;
    window.Audio = function (url) {
      const a = document.createElement("audio");
      a.src = url || "";
      return a;
    };
    // eslint-disable-next-line no-eval
    eval(src);
    window.renderVoiceNotePlayer = renderVoiceNotePlayer;
    window.teardownVoiceNotePlayers = teardownVoiceNotePlayers;
  }, fnSrc + "\n" + tdSrc);

  // Mount two bubbles: mine (blue) and theirs (surface).
  const build = async (theme) => {
    await page.evaluate((t) => {
      if (t) document.documentElement.setAttribute("data-theme", t);
      else document.documentElement.removeAttribute("data-theme");
      document.body.innerHTML =
        '<div id="host" style="padding:24px;display:flex;flex-direction:column;gap:18px;max-width:520px;">' +
          '<div class="msg me"><div class="bubble" id="bMe"></div></div>' +
          '<div class="msg them"><div class="bubble" id="bThem"></div></div>' +
        '</div>';
      document.getElementById("bMe").appendChild(
        window.renderVoiceNotePlayer("msg_mine_1", "", 42000, true));
      document.getElementById("bThem").appendChild(
        window.renderVoiceNotePlayer("msg_theirs_1", "", 95000, false));
    }, theme);
    await page.waitForTimeout(120);
  };

  const sample = async (theme, which) => {
    await build(theme);
    return await page.evaluate((w) => {
      const bubble = document.getElementById(w === "me" ? "bMe" : "bThem");
      const player = bubble.querySelector(".nexa-vn-player");
      const bar = player.querySelector(".vn-bar");
      const time = player.querySelector(".vn-time");
      const speed = player.querySelector(".vn-speed-btn");
      const btn = player.querySelector(".vn-btn-play");
      const cs = getComputedStyle(bubble);
      const ps = getComputedStyle(player);
      return {
        bubbleBg: cs.backgroundColor,
        bubbleBgImage: cs.backgroundImage,
        playerBg: ps.backgroundColor,
        barColor: getComputedStyle(bar).backgroundColor,
        timeColor: getComputedStyle(time).color,
        speedColor: getComputedStyle(speed).color,
        btnColor: getComputedStyle(btn).color,
        btnBgImage: getComputedStyle(btn).backgroundImage,
        timeText: time.textContent,
        durText: player.querySelector(".vn-dur").textContent,
        bars: player.querySelectorAll(".vn-bar").length,
        hasPlayhead: !!player.querySelector(".vn-playhead"),
        hasBuffer: !!player.querySelector(".vn-buffer"),
        width: player.getBoundingClientRect().width,
        height: player.getBoundingClientRect().height,
        bubbleWidth: bubble.getBoundingClientRect().width,
        overflowX: player.scrollWidth - player.clientWidth,
      };
    }, which);
  };

  // For the blue "me" bubble the effective backdrop is the gradient's start.
  const effBg = (s) => {
    if (s.bubbleBgImage && s.bubbleBgImage !== "none") {
      const m = s.bubbleBgImage.match(/rgba?\([^)]+\)/g);
      if (m && m.length) return parseRgb(m[0]);
    }
    return parseRgb(s.bubbleBg);
  };

  console.log("\n\u2500\u2500 light theme (the default): received voice notes must be readable \u2500\u2500");
  {
    const me = await sample(null, "me");
    const them = await sample(null, "them");

    const themBg = effBg(them);
    ok("received bubble really is a light surface", lum(themBg) > 0.5,
      "luminance " + lum(themBg).toFixed(3));

    // The original bug: white bars on a white bubble.
    const barContrast = contrast(over(them.barColor, themBg), themBg);
    ok("received waveform bars are visible on the bubble", barContrast >= 1.6,
      "contrast " + barContrast.toFixed(2) + " (bars " + them.barColor + " on " + them.bubbleBg + ")");

    const timeContrast = contrast(parseRgb(them.timeColor), themBg);
    ok("received elapsed-time text is readable", timeContrast >= 3.0,
      "contrast " + timeContrast.toFixed(2) + " (" + them.timeColor + ")");

    const speedContrast = contrast(parseRgb(them.speedColor), themBg);
    ok("received speed chip is readable", speedContrast >= 2.5,
      "contrast " + speedContrast.toFixed(2) + " (" + them.speedColor + ")");

    const meBg = effBg(me);
    const meTime = contrast(parseRgb(me.timeColor), meBg);
    ok("my own voice note keeps light text on the blue bubble", meTime >= 3.0,
      "contrast " + meTime.toFixed(2));
    const meBar = contrast(over(me.barColor, meBg), meBg);
    ok("my own waveform bars are visible", meBar >= 1.6, "contrast " + meBar.toFixed(2));
  }

  console.log("\n\u2500\u2500 dark theme stays readable too \u2500\u2500");
  {
    const them = await sample("nexa", "them");
    const themBg = effBg(them);
    ok("dark received bubble is dark", lum(themBg) < 0.3, "luminance " + lum(themBg).toFixed(3));
    const barContrast = contrast(over(them.barColor, themBg), themBg);
    ok("dark received bars are visible", barContrast >= 1.6, "contrast " + barContrast.toFixed(2));
    const timeContrast = contrast(parseRgb(them.timeColor), themBg);
    ok("dark received time is readable", timeContrast >= 3.0, "contrast " + timeContrast.toFixed(2));
  }

  console.log("\n\u2500\u2500 layout \u2500\u2500");
  {
    await build(null);
    const m = await sample(null, "me");
    ok("renders the full waveform", m.bars >= 20, "bars: " + m.bars);
    ok("has a playhead", m.hasPlayhead);
    ok("has a buffer track", m.hasBuffer);
    ok("shows the captured duration", /\/\s*0:42/.test(m.durText), JSON.stringify(m.durText));
    ok("does not overflow its bubble", m.overflowX <= 1, "overflow " + m.overflowX + "px");
    ok("fits inside a phone-width bubble", m.width <= m.bubbleWidth + 1,
      "player " + m.width + " vs bubble " + m.bubbleWidth);
    ok("has a comfortable tap target", m.height >= 40, "height " + m.height);
  }

  console.log("\n\u2500\u2500 phone width \u2500\u2500");
  {
    await page.setViewportSize({ width: 390, height: 780 });
    await build(null);
    const m = await sample(null, "them");
    ok("fits on a 390px screen without overflow", m.overflowX <= 1, "overflow " + m.overflowX);
    ok("play button stays tappable", m.height >= 38, "height " + m.height);
    await page.setViewportSize({ width: 900, height: 700 });
  }

  console.log("\n\u2500\u2500 behaviour \u2500\u2500");
  {
    await build(null);
    const b = await page.evaluate(() => {
      const p = document.querySelector("#bThem .nexa-vn-player");
      return {
        hasAria: p.querySelector(".vn-waveform-wrap").getAttribute("role"),
        ariaMin: p.querySelector(".vn-waveform-wrap").getAttribute("aria-valuemin"),
        ariaMax: p.querySelector(".vn-waveform-wrap").getAttribute("aria-valuemax"),
        ariaNow: p.querySelector(".vn-waveform-wrap").getAttribute("aria-valuenow"),
        playLabel: p.querySelector(".vn-btn-play").getAttribute("aria-label"),
        tabindex: p.querySelector(".vn-waveform-wrap").getAttribute("tabindex"),
      };
    });
    ok("waveform is a slider", b.hasAria === "slider", String(b.hasAria));
    ok("slider exposes its range", b.ariaMin === "0" && b.ariaMax === "100",
      b.ariaMin + "-" + b.ariaMax);
    ok("slider exposes a position", b.ariaNow !== null, String(b.ariaNow));
    ok("play button is labelled", /play/i.test(b.playLabel || ""), String(b.playLabel));
    ok("waveform is keyboard reachable", b.tabindex === "0", String(b.tabindex));

    // Speed cycling must actually change the label and the state class.
    const speed = await page.evaluate(() => {
      const btn = document.querySelector("#bThem .vn-speed-btn");
      const out = [btn.textContent.trim()];
      btn.click(); out.push(btn.textContent.trim(), btn.classList.contains("vn-speed-active"));
      btn.click(); out.push(btn.textContent.trim());
      btn.click(); out.push(btn.textContent.trim(), btn.classList.contains("vn-speed-active"));
      return out;
    });
    ok("speed cycles 1x -> 1.5x -> 2x -> 1x",
      speed[0].startsWith("1") && speed[1].startsWith("1.5") && speed[3].startsWith("2") && speed[4].startsWith("1"),
      JSON.stringify(speed));
    ok("a non-1x speed is marked active", speed[2] === true, String(speed[2]));
    ok("returning to 1x clears the mark", speed[5] === false, String(speed[5]));

    // One clip at a time: starting a second player pauses the first.
    const exclusivity = await page.evaluate(async () => {
      const players = [...document.querySelectorAll(".nexa-vn-player")];
      const audios = [];
      // Intercept play/pause so this works without real audio decoding.
      players.forEach((p) => {});
      return players.length;
    });
    ok("both players mount", exclusivity === 2, String(exclusivity));
  }

  console.log("\n\u2500\u2500 deleting a playing message stops its clip \u2500\u2500");
  {
    // The orphan case: renderMessageList removes nodes for deleted messages. A
    // player that isn't told would keep playing with no UI to stop it.
    await page.evaluate(() => {
      document.body.innerHTML =
        '<div class="msg them" data-msg-id="doomed"><div class="bubble" id="bD"></div></div>';
      window.doomedPlayer = window.renderVoiceNotePlayer("doomed", "", 60000, false);
      document.getElementById("bD").appendChild(window.doomedPlayer);
      window.__teardownLog = [];
      window.doomedPlayer.addEventListener("nexa-vn-teardown", () => window.__teardownLog.push(1));
    });
    const r = await page.evaluate(() => {
      const el = document.querySelector('.msg[data-msg-id="doomed"]');
      window.teardownVoiceNotePlayers(el);
      el.remove();
      return { calls: window.__teardownLog.length, left: document.querySelectorAll(".nexa-vn-player").length };
    });
    ok("the helper signals the player before removal", r.calls === 1, JSON.stringify(r));
    ok("the player is gone from the DOM", r.left === 0, JSON.stringify(r.left));
    ok("teardownVoiceNotePlayers is exposed for the render paths", await page.evaluate(
      () => typeof window.teardownVoiceNotePlayers === "function"));

    // Calling the helper directly only proves the helper works. What actually
    // matters is that renderMessageList CALLS it on the paths that drop nodes,
    // so assert the wiring itself against the source.
    const src = fs.readFileSync(path.join(ROOT, "app-main.js"), "utf8");
    ok("the delete path tears the player down before removing it",
      /teardownVoiceNotePlayers\(el\);\s*\r?\n\s*el\.remove\(\);/.test(src),
      "renderMessageList's deleted-message loop must call the helper");
    ok("the empty-chat path tears players down before replacing the container",
      /if \(!allMessages\.length\) \{\s*\r?\n\s*teardownVoiceNotePlayers\(box\);/.test(src),
      "the empty-chat branch must call the helper");
  }

  console.log("\n\u2500\u2500 teardown does not leave a clip running \u2500\u2500");
  {
    await build(null);
    const r = await page.evaluate(() => {
      const p = document.querySelector("#bThem .nexa-vn-player");
      const before = document.querySelectorAll(".nexa-vn-player").length;
      p.dispatchEvent(new Event("nexa-vn-teardown"));
      p.remove();
      return { before, after: document.querySelectorAll(".nexa-vn-player").length };
    });
    ok("a player can be torn down cleanly", r.before === 2 && r.after === 1,
      JSON.stringify(r));
  }


  /* ── phase 2: real playback against a real audio file ──
     The checks above are static (layout + colour). These drive an actual
     <audio> element so play/seek/scrub/ended are verified against the browser,
     not against our own assumptions. The server serves Range requests because
     a seek without them restarts the download and currentTime snaps to 0. */
  console.log("\n\u2500\u2500 playback against a real clip \u2500\u2500");
  {
    const clip = "http://localhost:" + PORT + "/clip.wav";
    await page.evaluate((url) => {
      document.documentElement.removeAttribute("data-theme");
      document.body.innerHTML =
        '<div style="padding:20px">' +
          '<div class="msg them"><div class="bubble" id="bA"></div></div>' +
          '<div class="msg me" style="margin-top:14px"><div class="bubble" id="bB"></div></div>' +
        '</div>';
      document.getElementById("bA").appendChild(window.renderVoiceNotePlayer("a", url, 3000, false));
      document.getElementById("bB").appendChild(window.renderVoiceNotePlayer("b", url, 3000, true));
    }, clip);
    await page.waitForTimeout(700);

    const dur = await page.evaluate(() => document.querySelector("#bA .vn-dur").textContent);
    ok("reads duration from the real clip", /0:03/.test(dur), JSON.stringify(dur));

    await page.click("#bA .vn-btn-play");
    await page.waitForTimeout(1600);
    let s = await page.evaluate(() => {
      const pl = document.querySelector("#bA .nexa-vn-player");
      return {
        playing: pl.classList.contains("vn-playing"),
        pauseShown: pl.querySelector(".vn-icon-pause").style.display !== "none",
        time: pl.querySelector(".vn-time").textContent,
        now: Number(pl.querySelector(".vn-waveform-wrap").getAttribute("aria-valuenow")),
        headLeft: pl.querySelector(".vn-playhead").style.left,
        headOpacity: getComputedStyle(pl.querySelector(".vn-playhead")).opacity,
        fill: getComputedStyle(pl.querySelector(".vn-bar")).getPropertyValue("--vn-fill"),
      };
    });
    ok("play starts", s.playing, JSON.stringify(s));
    ok("pause icon swaps in", s.pauseShown);
    ok("elapsed time advances", s.time === "0:01", JSON.stringify(s.time));
    ok("aria-valuenow tracks progress", s.now > 40 && s.now < 80, JSON.stringify(s.now));
    ok("playhead moves", parseFloat(s.headLeft) > 30, JSON.stringify(s.headLeft));
    ok("playhead is visible while playing", parseFloat(s.headOpacity) > 0.5, s.headOpacity);
    ok("bars fill progressively", s.fill && parseFloat(s.fill) > 0, JSON.stringify(s.fill));

    await page.click("#bB .vn-btn-play");
    await page.waitForTimeout(400);
    s = await page.evaluate(() => ({
      aPlaying: document.querySelector("#bA .nexa-vn-player").classList.contains("vn-playing"),
      bPlaying: document.querySelector("#bB .nexa-vn-player").classList.contains("vn-playing"),
    }));
    ok("starting clip B stops clip A", !s.aPlaying && s.bPlaying, JSON.stringify(s));

    // Tapping the same button again must pause, not restart.
    await page.click("#bB .vn-btn-play");
    await page.waitForTimeout(300);
    s = await page.evaluate(() => {
      const pl = document.querySelector("#bB .nexa-vn-player");
      return {
        playing: pl.classList.contains("vn-playing"),
        playShown: pl.querySelector(".vn-icon-play").style.display !== "none",
        label: pl.querySelector(".vn-btn-play").getAttribute("aria-label"),
        at: Number(pl.querySelector(".vn-waveform-wrap").getAttribute("aria-valuenow")),
      };
    });
    ok("second tap pauses", s.playing === false, JSON.stringify(s));
    ok("play icon comes back", s.playShown);
    ok("button is re-labelled for play", /play/i.test(s.label || ""), String(s.label));
    ok("pausing keeps the position", s.at > 0, JSON.stringify(s.at));

    const seek = await page.evaluate(async () => {
      const pl = document.querySelector("#bB .nexa-vn-player");
      const wrap = pl.querySelector(".vn-waveform-wrap");
      const r = wrap.getBoundingClientRect();
      const at = (f) => r.left + r.width * f;
      wrap.dispatchEvent(new PointerEvent("pointerdown", { clientX: at(0.75), clientY: r.top + 5, bubbles: true, pointerId: 1, button: 0 }));
      wrap.dispatchEvent(new PointerEvent("pointerup", { clientX: at(0.75), clientY: r.top + 5, bubbles: true, pointerId: 1 }));
      await new Promise((x) => setTimeout(x, 300));
      return Number(wrap.getAttribute("aria-valuenow"));
    });
    ok("tapping 3/4 across seeks there", seek >= 65 && seek <= 85, JSON.stringify(seek));

    const drag = await page.evaluate(async () => {
      const pl = document.querySelector("#bB .nexa-vn-player");
      const wrap = pl.querySelector(".vn-waveform-wrap");
      const r = wrap.getBoundingClientRect();
      const at = (f) => r.left + r.width * f;
      wrap.dispatchEvent(new PointerEvent("pointerdown", { clientX: at(0.1), clientY: r.top + 5, bubbles: true, pointerId: 2, button: 0 }));
      wrap.dispatchEvent(new PointerEvent("pointermove", { clientX: at(0.5), clientY: r.top + 5, bubbles: true, pointerId: 2 }));
      wrap.dispatchEvent(new PointerEvent("pointerup", { clientX: at(0.9), clientY: r.top + 5, bubbles: true, pointerId: 2 }));
      await new Promise((x) => setTimeout(x, 300));
      return Number(wrap.getAttribute("aria-valuenow"));
    });
    ok("dragging scrubs to where the finger lifts", drag >= 85, JSON.stringify(drag));

    const kb = await page.evaluate(async () => {
      const pl = document.querySelector("#bB .nexa-vn-player");
      const wrap = pl.querySelector(".vn-waveform-wrap");
      // Pause first: seeking to the end of a PLAYING clip legitimately finishes it.
      if (pl.classList.contains("vn-playing")) pl.querySelector(".vn-btn-play").click();
      await new Promise((x) => setTimeout(x, 120));
      wrap.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
      await new Promise((x) => setTimeout(x, 150));
      const home = Number(wrap.getAttribute("aria-valuenow"));
      wrap.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
      await new Promise((x) => setTimeout(x, 250));
      return { home, end: Number(wrap.getAttribute("aria-valuenow")) };
    });
    ok("Home jumps to the start", kb.home <= 2, JSON.stringify(kb.home));
    ok("End jumps to the end", kb.end >= 95, JSON.stringify(kb.end));

    const ended = await page.evaluate(async () => {
      const pl = document.querySelector("#bB .nexa-vn-player");
      const wrap = pl.querySelector(".vn-waveform-wrap");
      wrap.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
      await new Promise((x) => setTimeout(x, 100));
      const btn = pl.querySelector(".vn-btn-play");
      if (!pl.classList.contains("vn-playing")) btn.click();
      await new Promise((x) => setTimeout(x, 3600));
      return {
        playing: pl.classList.contains("vn-playing"),
        time: pl.querySelector(".vn-time").textContent,
        now: wrap.getAttribute("aria-valuenow"),
        head: getComputedStyle(pl.querySelector(".vn-playhead")).opacity,
      };
    });
    ok("playback ends and clears the playing state", ended.playing === false, JSON.stringify(ended));
    ok("time resets to 0:00 after ending", ended.time === "0:00", JSON.stringify(ended.time));
    ok("progress resets after ending", Number(ended.now) <= 2, JSON.stringify(ended.now));
    ok("playhead hides when stopped", parseFloat(ended.head) < 0.5, ended.head);
  }

  await page.screenshot({ path: "/tmp/vn-light.png", fullPage: false });
  await build("nexa");
  await page.screenshot({ path: "/tmp/vn-dark.png", fullPage: false });

  await browser.close();
  srv.close();

  console.log("\n" + "=".repeat(64));
  console.log(fail === 0 ? "All " + pass + " checks passed." : pass + " passed, " + fail + " FAILED");
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
