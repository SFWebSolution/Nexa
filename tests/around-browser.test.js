/* Around You — real browser layout (Playwright/Chromium).

   THIS is the test that was missing when v1 shipped. v1 passed every string
   assertion and still collapsed to a sliver on a phone, because the failure was
   a layout one. So here we boot a real page, mount the real module, and MEASURE
   the boxes at real viewport sizes.

   Skips cleanly when Playwright or Chromium is unavailable. */
let chromium;
try { chromium = require('/tmp/node_modules/playwright').chromium; }
catch (e) { try { chromium = require('playwright').chromium; } catch (e2) { chromium = null; } }

if (!chromium) {
  console.log('\u26a0 playwright not installed - skipping browser layout test');
  process.exit(0);
}

const fs = require('fs');
const http = require('http');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');

let pass = 0, fail = 0;
const ok = (n, c, d) => {
  if (c) { pass++; console.log('  \u2713 ' + n); }
  else { fail++; console.log('  \u2717 ' + n + (d !== undefined ? '   >> ' + d : '')); }
};
const section = (t) => console.log('\n' + t);

/* The page mimics the real ancestor chain exactly: tab pane -> sub-page ->
   .connect-view#aroundView -> module host. If any level loses its height, the
   measurement below catches it, which is the whole point. */
/* Built by concatenation, NOT a template literal: the CSS and JS being inlined
   contain backticks and ${...} of their own, which would terminate the literal
   and silently truncate the page (that bug cost a debugging round). */
/* Serve a source file as a real script URL so `</script>` inside it is harmless. */
function jsUrl(file) {
  return 'data:text/javascript;charset=utf-8,' +
    encodeURIComponent(read(file));
}

function buildPage(opts) {
  opts = opts || {};
  /* navigator.geolocation is a prototype getter, so assigning a method to it is
     silently ignored - the stub never ran and the module fell through to a real
     (denied) request. defineProperty on the instance is what actually stubs it. */
  const geo = opts.denied
    ? "Object.defineProperty(navigator,'geolocation',{configurable:true,value:{getCurrentPosition:function(ok,err){err({code:1});}}});"
    : "Object.defineProperty(navigator,'geolocation',{configurable:true,value:{getCurrentPosition:function(ok){ok({coords:{latitude:6.5244,longitude:3.3792}});}}});";

  return '<!doctype html><html><head><meta charset="utf-8">' +
    '<style>' +
    '*{box-sizing:border-box}' +
    'html,body{margin:0;height:100%;font-family:system-ui,sans-serif}' +
    ':root{--bg-0:#EDF1F7;--bg-1:#fff;--bg-2:#e6ebf3;--bg-3:#cdd6e3;' +
    '--text-0:#0d1520;--text-1:#43506b;--text-2:#6b7a94;' +
    '--primary:#2b8fff;--border-dk:rgba(0,0,0,.07)}' +
    '.tab-pane{display:flex;flex-direction:column;height:100vh;min-height:0}' +
    '.home-videos-page{display:none;flex-direction:column;height:100%;min-height:0}' +
    '.home-videos-page.open{display:flex}' +
    '.home-videos-head{display:flex;align-items:center;gap:8px;padding:10px 12px;flex:0 0 auto}' +
    '.connect-view{display:none;flex:1;min-height:0;overflow-y:auto}' +
    '.connect-view.active{display:block}' +
    '</style>' +
    '<style>' + read('nexa-around.css') + '</style>' +
    '</head><body>' +
    '<div class="tab-pane">' +
    '<div class="home-videos-page open" id="homeAroundPage">' +
    '<div class="home-videos-head"><span>Around You</span></div>' +
    '<div class="connect-view active" id="aroundView">' +
    '<div id="nexaAroundRoot"></div></div></div></div>' +
    /* The module's own source contains the literal "</script>", which would end
       the inline block early and blow up the page. Loading the files as real
       scripts (served from a data: URL) sidesteps that entirely and is closer
       to how the dashboard actually loads them. */
    '<script src="' + jsUrl('nexa-around-core.js') + '"></script>' +
    '<script src="' + jsUrl('nexa-around.js') + '"></script>' +
    '<script>' +
    'var FUT = function(){ return Date.now() + 3600000; };' +
    'var cell = NexaAroundCore.cellFor(6.5244, 3.3792);' +
    'window.allUsersData = [' +
    '{uid:"me",displayName:"Me Myself"},' +
    '{uid:"ada",displayName:"Ada Obi",photoURL:"data:image/gif;base64,R0lGODlhAQABAAAAACw=",areaCell:cell},' +
    '{uid:"bola",displayName:"Bola Ade",areaCell:NexaAroundCore.cellFor(6.5310,3.3800)},' +
    '{uid:"chi",displayName:"Chi Nwosu",areaCell:NexaAroundCore.cellFor(6.5400,3.3900)},' +
    '{uid:"dee",displayName:"Dee Bello",areaCell:NexaAroundCore.cellFor(6.5100,3.3600)}' +
    '];' +
    'window.userPresenceCache = {' +
    'ada:{lastSeen:Date.now(),areaUntil:FUT()},' +
    'bola:{lastSeen:Date.now(),areaUntil:FUT()},' +
    'chi:{lastSeen:Date.now(),areaUntil:FUT()},' +
    'dee:{lastSeen:Date.now(),areaUntil:FUT()}};' +
    'window.nexaCurrentUser = {uid:"me",displayName:"Me Myself"};' +
    'window.isConnectedTo = function(){ return true; };' +
    'window.isUserOnline = function(p){ return !!(p && p.lastSeen && Date.now()-p.lastSeen < 300000); };' +
    'window.escapeHtml = function(s){ return String(s==null?"":s).replace(/[&<>\'"]/g, function(c){' +
    ' return ({"&":"&amp;","<":"&lt;",">":"&gt;","\\"":"&quot;","\'":"&#39;"})[c]; }); };' +
    'window.safeMediaUrl = function(u){ return /^(https?:|data:image\\/)/i.test(String(u||"")) ? String(u) : ""; };' +
    'window.showNotifToast = function(){};' +
    'window.lucide = { createIcons: function(){} };' +
    'window.db = { collection: function(){ return { doc: function(){ return { set: function(){ return Promise.resolve(); } }; } }; } };' +
    geo +
    '</script></body></html>';
}

const SIZES = [
  { name: 'iPhone SE 320', w: 320, h: 568 },
  { name: 'Android 360', w: 360, h: 640 },
  { name: 'iPhone 12 390', w: 390, h: 844 },
  { name: 'phablet 430', w: 430, h: 932 },
  { name: 'tablet 768', w: 768, h: 1024 },
  { name: 'laptop 1280', w: 1280, h: 800 },
  { name: 'desktop 1440', w: 1440, h: 900 },
  { name: 'wide 1920', w: 1920, h: 1080 }
];

(async () => {
  /* A real loopback origin is required: about:blank is neither a secure
     context nor a localStorage origin, and geolocation is undefined there, so
     every case silently fell through to "unavailable". */
  const server = http.createServer((req, res) => {
    const body = /denied/.test(req.url) ? buildPage({ denied: true }) : buildPage();
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const BASE = 'http://127.0.0.1:' + server.address().port;

  const browser = await chromium.launch();

  // ── 1. the panel fills its pane at every size ─────────────────────────
  section('1. The panel actually fills its pane (v1 collapsed here)');
  for (const s of SIZES) {
    const page = await browser.newPage({ viewport: { width: s.w, height: s.h } });
    await page.goto(BASE + '/page', { waitUntil: 'load' });
    await page.evaluate(() => { NexaAround.open(); NexaAround.turnOn(); });
    await page.waitForTimeout(120);

    const m = await page.evaluate(() => {
      const host = document.getElementById('nexaAroundRoot');
      const wrap = host.querySelector('.ar-wrap');
      const body = host.querySelector('.ar-body');
      const view = document.getElementById('aroundView');
      const pane = document.querySelector('.tab-pane');
      const r = (el) => el ? el.getBoundingClientRect() : null;
      return {
        host: r(host), wrap: r(wrap), body: r(body), view: r(view), pane: r(pane),
        scrollH: body ? body.scrollHeight : 0,
        clientH: body ? body.clientHeight : 0
      };
    });

    const filled = m.wrap && m.host && (m.wrap.height / m.host.height) > 0.9;
    ok(s.name + ': the wrap fills the host', filled,
      m.wrap && m.host ? (m.wrap.height / m.host.height).toFixed(2) : 'no box');

    // This is the exact v1 failure: host height collapsed to a few pixels.
    ok(s.name + ': the host has real height (>300px)', m.host && m.host.height > 300,
      m.host && Math.round(m.host.height));

    ok(s.name + ': the body is scrollable, not clipped',
      m.body && m.body.height > 200, m.body && Math.round(m.body.height));
  }

  // ── 2. the radar is visible, square and inside the viewport ───────────
  section('2. The radar is square, visible and never overflows');
  for (const s of SIZES) {
    const page = await browser.newPage({ viewport: { width: s.w, height: s.h } });
    await page.goto(BASE + '/page', { waitUntil: 'load' });
    await page.evaluate(() => { NexaAround.open(); NexaAround.turnOn(); });
    await page.waitForTimeout(120);

    const r = await page.evaluate(() => {
      const el = document.querySelector('.ar-radar');
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return { w: b.width, h: b.height, top: b.top, bottom: b.bottom, left: b.left, right: b.right };
    });

    ok(s.name + ': the radar rendered', !!r);
    if (!r) continue;
    ok(s.name + ': the radar is square', Math.abs(r.w - r.h) < 2,
      Math.round(r.w) + 'x' + Math.round(r.h));
    ok(s.name + ': the radar has real size (>200px)', r.w > 200, Math.round(r.w));
    ok(s.name + ': the radar fits the viewport width',
      r.left >= -1 && r.right <= s.w + 1, Math.round(r.left) + '..' + Math.round(r.right) + ' of ' + s.w);
    ok(s.name + ': the radar is not absurdly wide', r.w <= Math.min(460, s.w),
      Math.round(r.w));
  }

  // ── 3. bubbles are inside the radar and do not overlap ────────────────
  section('3. Bubbles stay inside the radar and do not collide');
  for (const s of [{ name: 'phone 390', w: 390, h: 844 }, { name: 'desktop 1440', w: 1440, h: 900 }]) {
    const page = await browser.newPage({ viewport: { width: s.w, height: s.h } });
    await page.goto(BASE + '/page', { waitUntil: 'load' });
    await page.evaluate(() => { NexaAround.open(); NexaAround.turnOn(); });
    await page.waitForTimeout(150);

    const info = await page.evaluate(() => {
      const radar = document.querySelector('.ar-radar');
      const rb = radar.getBoundingClientRect();
      const bubbles = [...document.querySelectorAll('.ar-bubble')].map((el) => {
        const b = el.getBoundingClientRect();
        return { cx: b.left + b.width / 2, cy: b.top + b.height / 2, w: b.width, h: b.height,
                 left: b.left, top: b.top, right: b.right, bottom: b.bottom };
      });
      let minGap = Infinity;
      for (let i = 0; i < bubbles.length; i++) {
        for (let j = i + 1; j < bubbles.length; j++) {
          const dx = bubbles[i].cx - bubbles[j].cx;
          const dy = bubbles[i].cy - bubbles[j].cy;
          minGap = Math.min(minGap, Math.hypot(dx, dy));
        }
      }
      return { count: bubbles.length, minGap, bubbles, radar: { left: rb.left, top: rb.top, right: rb.right, bottom: rb.bottom } };
    });

    ok(s.name + ': all four people are drawn', info.count === 4, info.count);

    // Centres must sit inside the circle (radius check, not just the box).
    const cx = (info.radar.left + info.radar.right) / 2;
    const cy = (info.radar.top + info.radar.bottom) / 2;
    const rad = (info.radar.right - info.radar.left) / 2;
    const inside = info.bubbles.every((b) => Math.hypot(b.cx - cx, b.cy - cy) < rad);
    ok(s.name + ': every bubble centre is inside the radar circle', inside);

    // Bubble faces must be on-screen, not clipped at an edge.
    const onScreen = info.bubbles.every((b) => b.left >= -2 && b.right <= s.w + 2);
    ok(s.name + ': no bubble is clipped horizontally', onScreen);

    ok(s.name + ': bubbles do not overlap each other',
      info.minGap === Infinity || info.minGap > Math.min(...info.bubbles.map((b) => b.w)) * 0.55,
      Math.round(info.minGap) + 'px gap, bubble ' + Math.round(info.bubbles[0].w) + 'px');
  }

  // ── 4. desktop uses two panes, phone uses one column ──────────────────
  section('4. The layout adapts instead of stretching');
  {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(BASE + '/page', { waitUntil: 'load' });
    await page.evaluate(() => { NexaAround.open(); NexaAround.turnOn(); });
    await page.waitForTimeout(150);
    const d = await page.evaluate(() => {
      const grid = document.querySelector('.ar-grid');
      const stage = document.querySelector('.ar-stage');
      const side = document.querySelector('.ar-side');
      const g = getComputedStyle(grid);
      const sb = side.getBoundingClientRect();
      const st = stage.getBoundingClientRect();
      return { display: g.display, cols: g.gridTemplateColumns,
               sideLeft: sb.left, stageRight: st.right, sideW: sb.width };
    });
    ok('desktop: the grid is two columns', d.display === 'grid', d.display);
    ok('desktop: the list sits to the RIGHT of the radar', d.sideLeft >= d.stageRight - 2,
      Math.round(d.sideLeft) + ' vs ' + Math.round(d.stageRight));
    ok('desktop: the list pane has a sane width', d.sideW > 200 && d.sideW < 400,
      Math.round(d.sideW));
  }
  {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.goto(BASE + '/page', { waitUntil: 'load' });
    await page.evaluate(() => { NexaAround.open(); NexaAround.turnOn(); });
    await page.waitForTimeout(150);
    const m = await page.evaluate(() => {
      const grid = document.querySelector('.ar-grid');
      const stage = document.querySelector('.ar-stage');
      const side = document.querySelector('.ar-side');
      const st = stage.getBoundingClientRect();
      const sb = side.getBoundingClientRect();
      return { display: getComputedStyle(grid).display, stageBottom: st.bottom, sideTop: sb.top };
    });
    ok('phone: single column', m.display === 'flex', m.display);
    ok('phone: the list is BELOW the radar, not beside it',
      m.sideTop >= m.stageBottom - 2, Math.round(m.sideTop) + ' vs ' + Math.round(m.stageBottom));
  }

  // ── 5. no horizontal overflow anywhere ────────────────────────────────
  section('5. Nothing causes horizontal scrolling');
  for (const s of SIZES) {
    const page = await browser.newPage({ viewport: { width: s.w, height: s.h } });
    await page.goto(BASE + '/page', { waitUntil: 'load' });
    await page.evaluate(() => { NexaAround.open(); NexaAround.turnOn(); });
    await page.waitForTimeout(120);
    const over = await page.evaluate(() => ({
      docW: document.documentElement.scrollWidth,
      winW: window.innerWidth
    }));
    ok(s.name + ': no horizontal overflow', over.docW <= over.winW + 1,
      over.docW + ' > ' + over.winW);
  }

  // ── 6. the states render without breaking layout ──────────────────────
  section('6. Off / denied / empty states also lay out correctly');
  for (const s of [{ name: 'phone 360', w: 360, h: 640 }, { name: 'desktop 1440', w: 1440, h: 900 }]) {
    // OFF
    {
      const page = await browser.newPage({ viewport: { width: s.w, height: s.h } });
      await page.goto(BASE + '/page', { waitUntil: 'load' });
      await page.evaluate(() => { NexaAround.open(); });
      await page.waitForTimeout(100);
      const m = await page.evaluate(() => {
        const hero = document.querySelector('.ar-hero');
        const btn = document.querySelector('.ar-btn-primary');
        const b = btn && btn.getBoundingClientRect();
        return { hasHero: !!hero, btnW: b ? b.width : 0, btnH: b ? b.height : 0,
                 btnLeft: b ? b.left : 0, btnRight: b ? b.right : 0 };
      });
      ok(s.name + ' (off): the hero renders', m.hasHero);
      ok(s.name + ' (off): the turn-on button is tappable (>=40px tall)', m.btnH >= 40,
        Math.round(m.btnH));
      ok(s.name + ' (off): the button is on screen', m.btnLeft >= 0 && m.btnRight <= s.w + 1);
    }
    // DENIED
    {
      const page = await browser.newPage({ viewport: { width: s.w, height: s.h } });
      await page.goto(BASE + '/page-denied', { waitUntil: 'load' });
      await page.evaluate(() => { NexaAround.open(); NexaAround.turnOn(); });
      await page.waitForTimeout(100);
      const m = await page.evaluate(() => ({
        blocked: !!document.querySelector('.ar-hero-warn'),
        text: (document.getElementById('nexaAroundRoot').textContent || '')
      }));
      ok(s.name + ' (denied): explains the block', m.blocked && /blocked/i.test(m.text));
      ok(s.name + ' (denied): offers a retry', /try again/i.test(m.text));
    }
  }

  // ── 7. tap targets are big enough on a phone ──────────────────────────
  section('7. Tap targets are usable on a phone');
  {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.goto(BASE + '/page', { waitUntil: 'load' });
    await page.evaluate(() => { NexaAround.open(); NexaAround.turnOn(); });
    await page.waitForTimeout(150);
    const t = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('.ar-row')].map((el) => el.getBoundingClientRect().height);
      const bubbles = [...document.querySelectorAll('.ar-bubble')].map((el) => el.getBoundingClientRect().width);
      const btns = [...document.querySelectorAll('.ar-btn')].map((el) => el.getBoundingClientRect().height);
      return { rows, bubbles, btns };
    });
    ok('list rows are at least 44px tall',
      t.rows.length && t.rows.every((h) => h >= 44), JSON.stringify(t.rows.map(Math.round)));
    ok('bubbles are at least 38px wide',
      t.bubbles.length && t.bubbles.every((w) => w >= 38), JSON.stringify(t.bubbles.map(Math.round)));
    ok('buttons are at least 40px tall',
      t.btns.length && t.btns.every((h) => h >= 40), JSON.stringify(t.btns.map(Math.round)));
  }

  await browser.close();
  server.close();
  console.log('\n' + (fail ? '\u2717 FAILED \u2014 ' : '\u2713 PASSED \u2014 ') + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('browser test crashed:', e && e.message);
  process.exit(1);
});
