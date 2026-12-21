/**
 * iOS install path — gating matrix + wiring invariants.
 *
 * iOS has no APK. "Install" there means Safari's Add to Home Screen, and it is
 * the one platform where getting this wrong is invisible in testing: an iPhone
 * just gets an .apk it cannot open and the user silently gives up. So these
 * tests load the REAL module from nexa-ios-install.js with spoofed user agents
 * and assert which path each visitor takes.
 *
 * Run: node tests/ios-install.test.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

let pass = 0;
const failures = [];

function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  \u2713 ' + name); }
  else { failures.push(name + (extra ? '  -> ' + extra : '')); console.log('  \u2717 ' + name + (extra ? '  -> ' + extra : '')); }
}
function eq(name, actual, expected) {
  ok(name, actual === expected, 'got ' + JSON.stringify(actual) + ', want ' + JSON.stringify(expected));
}

/* ── Load the real module with a spoofed platform ───────────────────────── */

const UAS = {
  iphoneSafari:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1',
  iphoneChrome:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/120.0.6099.119 Mobile/15E148 Safari/604.1',
  iphoneFirefox:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/121.0 Mobile/15E148 Safari/605.1.15',
  ipadSafari:
    'Mozilla/5.0 (iPad; CPU OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1',
  ipadDesktopUA:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Safari/605.1.15',
  androidChrome:
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
  androidNative:
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36 NexaMobileNative/1.3.0',
  macSafari:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Safari/605.1.15',
  windowsChrome:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
};

/**
 * Evaluate nexa-ios-install.js in a sandbox that mimics the given device.
 * The module is an IIFE that writes window.NexaIosInstall, so we give it a
 * window/document shell and read the result back.
 */
function load(ua, opts) {
  opts = opts || {};
  const matchMedia = () => ({ matches: !!opts.standalone });
  const sandbox = {
    window: null,
    navigator: {
      userAgent: ua,
      platform: opts.platform || '',
      maxTouchPoints: opts.maxTouchPoints || 0,
      standalone: opts.standalone || false,
    },
    document: {
      getElementById: () => null,
      createElement: () => ({ style: {}, setAttribute() {}, appendChild() {}, classList: { add() {}, remove() {} } }),
      body: null,
      documentElement: { classList: { add() {}, remove() {} } },
    },
    location: { href: 'https://nexa-qydr.onrender.com/' },
    setTimeout: () => 0,
    console,
  };
  sandbox.window = sandbox;
  sandbox.window.matchMedia = matchMedia;
  vm.runInNewContext(read('nexa-ios-install.js'), sandbox);
  return sandbox.window.NexaIosInstall;
}

/* ── 1. Platform detection ──────────────────────────────────────────────── */

console.log('\n1. Platform detection');
{
  ok('iPhone Safari is iOS', load(UAS.iphoneSafari).isIOS());
  ok('iPhone Chrome is iOS', load(UAS.iphoneChrome).isIOS());
  ok('iPad is iOS', load(UAS.ipadSafari).isIOS());
  ok('iPad desktop-mode UA is iOS (MacIntel + touch)',
    load(UAS.ipadDesktopUA, { platform: 'MacIntel', maxTouchPoints: 5 }).isIOS());
  ok('Android is NOT iOS', !load(UAS.androidChrome).isIOS());
  ok('Mac is NOT iOS', !load(UAS.macSafari, { platform: 'MacIntel', maxTouchPoints: 0 }).isIOS());
  ok('Windows is NOT iOS', !load(UAS.windowsChrome).isIOS());

  ok('iPhone Safari detected as Safari', load(UAS.iphoneSafari).isSafari());
  ok('iPhone Chrome is NOT Safari', !load(UAS.iphoneChrome).isSafari());
  ok('iPhone Firefox is NOT Safari', !load(UAS.iphoneFirefox).isSafari());
  ok('iPad Safari detected as Safari', load(UAS.ipadSafari).isSafari());
}

/* ── 2. canInstall / needsSafari ────────────────────────────────────────── */

console.log('\n2. Install decision per visitor');
{
  const safari = load(UAS.iphoneSafari);
  ok('iPhone Safari can install', safari.canInstall());
  ok('iPhone Safari does not need the Safari warning', !safari.needsSafari());

  const chrome = load(UAS.iphoneChrome);
  ok('iPhone Chrome can install (after switching to Safari)', chrome.canInstall());
  ok('iPhone Chrome gets the "open in Safari" warning', chrome.needsSafari());

  const installed = load(UAS.iphoneSafari, { standalone: true });
  ok('already-installed iPhone cannot install again', !installed.canInstall());
  ok('already-installed iPhone does not need the Safari warning', !installed.needsSafari());
  ok('already-installed iPhone is standalone', installed.isStandalone());

  const android = load(UAS.androidChrome);
  ok('Android never uses the iOS sheet', !android.canInstall());
  ok('Android never gets the Safari warning', !android.needsSafari());

  const desktop = load(UAS.windowsChrome);
  ok('desktop never uses the iOS sheet', !desktop.canInstall());
}

/* ── 3. Sheet contents ──────────────────────────────────────────────────── */

console.log('\n3. Sheet content');
{
  const src = read('nexa-ios-install.js');
  ok('Safari steps mention the Share button', /Tap the Share button/.test(src));
  ok('steps mention Add to Home Screen', /Add to Home Screen/.test(src));
  ok('non-Safari path tells the user to open Safari', /Open this page in Safari/.test(src));
  ok('notes that notifications need the home-screen app', /Notifications:/.test(src));
  ok('copy-link fallback exists for non-Safari', /Copy link to open in Safari/.test(src));
  ok('sheet is guarded against double-open', /getElementById\(SHEET_ID\)\) return/.test(src));
  ok('sheet closes on overlay click', /e\.target === overlay/.test(src));
}

/* ── 4. Landing page wiring ─────────────────────────────────────────────── */

console.log('\n4. index.html wiring');
{
  const html = read('index.html');
  ok('index loads the iOS module', /<script src="nexa-ios-install\.js"><\/script>/.test(html));
  ok('index loads the iOS styles', /<link rel="stylesheet" href="nexa-ios-install\.css">/.test(html));
  ok('index branches on iOS before the APK link', /isIOSVisitor/.test(html));
  ok('iOS CTA opens the sheet instead of navigating', /iosInstall\.show\(\)/.test(html));
  ok('iOS CTA is relabelled "How to install"', /How to install/.test(html));
  ok('download copy is rewritten for iOS', /Add Nexa to your Home Screen/.test(html));
  ok('non-iOS keeps the APK install page', /setAttribute\('href', NEXA_APP_INSTALL_URL\)/.test(html));
  ok('footer "Get the app" also routes to the sheet', /footerGetApp/.test(html));
  ok('FAQ no longer claims iOS is "coming soon"', !/iOS coming soon/.test(html));
  ok('FAQ explains the iPhone path', /Add to Home Screen/.test(html));
  ok('apple-touch-icon is a real 180x180 asset',
    /apple-touch-icon" sizes="180x180" href="\/apple-touch-icon-180\.png"/.test(html));
}

/* ── 5. Dashboard wiring ────────────────────────────────────────────────── */

console.log('\n5. dashboard.html + app-main.js wiring');
{
  const html = read('dashboard.html');
  const js = read('app-main.js');

  ok('dashboard loads the iOS module', /<script src="nexa-ios-install\.js"><\/script>/.test(html));
  ok('dashboard loads the iOS styles', /nexa-ios-install\.css/.test(html));
  ok('dashboard apple-touch-icon is 180x180', /apple-touch-icon" sizes="180x180"/.test(html));
  ok('install note has an id for platform copy', /id="installAppNote"/.test(html));

  ok('app-main exposes isIOSDevice', /function isIOSDevice\(/.test(js));
  ok('app-main exposes isIOSInstalled', /function isIOSInstalled\(/.test(js));
  ok('isIOSDevice defers to the shared module',
    /NexaIosInstall && typeof window\.NexaIosInstall\.isIOS === 'function'/.test(js));

  // applyPlatformVisibility must show the rows on iOS, not just Android.
  const fnStart = js.indexOf('function applyPlatformVisibility(');
  const fnBody = js.slice(fnStart, fnStart + 2200);
  ok('install rows are shown on iOS', /const ios = isIOSDevice\(\) && !isIOSInstalled\(\)/.test(fnBody));
  ok('install rows shown for android OR ios', /\(android \|\| ios\)/.test(fnBody));
  ok('sub-copy is platform aware', /Get the Android app' : 'Add to your Home Screen/.test(fnBody));
  ok('note copy is platform aware', /installAppNote/.test(fnBody));

  // openInstallAppPage must intercept iOS BEFORE opening the APK page.
  const openStart = js.indexOf('function openInstallAppPage(');
  const openBody = js.slice(openStart, openStart + 1200);
  const iosAt = openBody.indexOf('isIOSDevice() && !isIOSInstalled()');
  const apkAt = openBody.indexOf('window.open(NEXA_APP_INSTALL_URL');
  ok('openInstallAppPage has an iOS branch', iosAt !== -1);
  ok('iOS branch runs before the APK redirect', iosAt !== -1 && apkAt !== -1 && iosAt < apkAt);
  ok('iOS branch opens the sheet', /NexaIosInstall\.show/.test(openBody));

  ok('updateAppUpdateDot no longer hardcodes Android copy',
    !/sub\.textContent = show \? 'Update available — tap to update' : 'Get the Android app'/.test(js));
}

/* ── 6. Status bar + icon ───────────────────────────────────────────────── */

console.log('\n6. iOS status bar + icons');
{
  const js = read('app-main.js');
  const dash = read('dashboard.html');
  const index = read('index.html');

  ok('syncIOSStatusBar exists', /function syncIOSStatusBar\(/.test(js));
  ok('status bar follows the theme',
    /dark \? 'black-translucent' : 'default'/.test(js));
  ok('setTheme calls syncIOSStatusBar', /syncIOSStatusBar\(themeName\)/.test(js));
  ok('initPWA syncs the status bar at boot', /syncIOSStatusBar\(currentTheme\)/.test(js));

  // The app defaults to LIGHT, so black-translucent (white text) was invisible.
  ok('dashboard default status bar is readable on light',
    /apple-mobile-web-app-status-bar-style" content="default"/.test(dash));
  ok('landing default status bar is readable on white',
    /apple-mobile-web-app-status-bar-style" content="default"/.test(index));

  ok('apple-touch-icon-180.png ships', fs.existsSync(path.join(ROOT, 'apple-touch-icon-180.png')));
  const buf = fs.readFileSync(path.join(ROOT, 'apple-touch-icon-180.png'));
  const w = buf.readUInt32BE(16), h = buf.readUInt32BE(20);
  eq('apple-touch-icon-180.png is 180x180', w + 'x' + h, '180x180');
}

/* ── 7. Service worker cache ────────────────────────────────────────────── */

console.log('\n7. Service worker');
{
  const sw = read('firebase-messaging-sw.js');
  ok('SW caches the iOS module', /'\/nexa-ios-install\.js'/.test(sw));
  ok('SW caches the iOS styles', /'\/nexa-ios-install\.css'/.test(sw));
  ok('SW caches the apple touch icon', /'\/apple-touch-icon-180\.png'/.test(sw));
  // Assert the cache is VERSIONED, not pinned to one release's name. Pinning
  // meant every future release failed this test spuriously even when the bump
  // was correct (same trap the seasonal-theme test had).
  ok('CACHE_NAME is a versioned release tag', /CACHE_NAME\s*=\s*'nexa-v\d+-[a-z0-9-]+'/.test(sw),
    (sw.match(/CACHE_NAME\s*=\s*'([^']+)'/) || [])[1]);
  ok('CACHE_NAME is not the pre-iOS version', !/nexa-v21-season/.test(sw));
}

/* ── 8. No regression to the Android path ───────────────────────────────── */

console.log('\n8. Android / desktop unchanged');
{
  const js = read('app-main.js');
  ok('isAndroidDevice still exists', /function isAndroidDevice\(/.test(js));
  ok('isNexaNativeApp still exists', /function isNexaNativeApp\(/.test(js));
  ok('APK install URL unchanged', /const NEXA_APP_INSTALL_URL = 'https:\/\/nexa-install\.onrender\.com'/.test(js));
  ok('native in-place update still first in openInstallAppPage',
    /NexaAndroid\.installUpdate/.test(js.slice(js.indexOf('function openInstallAppPage('), js.indexOf('function openInstallAppPage(') + 600)));
  ok('desktop still hides install rows',
    /el\.style\.display = \(android \|\| ios\) \? '' : 'none'/.test(js));
}

/* ── Report ─────────────────────────────────────────────────────────────── */

console.log('\n' + '='.repeat(60));
if (failures.length === 0) {
  console.log('All ' + pass + ' checks passed.');
} else {
  console.log('passed=' + pass + ' failed=' + failures.length);
  failures.forEach((f) => console.log('  FAIL: ' + f));
  process.exitCode = 1;
}
