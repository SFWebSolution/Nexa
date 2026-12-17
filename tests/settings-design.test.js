#!/usr/bin/env node
/**
 * Settings design consistency.
 *
 * Settings used to be two visual systems: Personal Info was on the nx-* card
 * language while the other twelve sub-pages (and the root list) were still the
 * older padded settings-group cards. Tapping a row visibly changed the app.
 *
 * These tests lock the single-vocabulary state in. They also re-assert that the
 * conversion did not drop any control — the whole risk of a markup rewrite is
 * silently losing a toggle or handler.
 */
'use strict';
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const dash = fs.readFileSync(path.join(root, 'dashboard.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'dashboard.css'), 'utf8');

let pass = 0, fail = 0;
const ok = (name, cond) => {
  if (cond) { pass++; console.log('  \u2713 ' + name); }
  else { fail++; console.log('  \u2717 ' + name); }
};

const paneStart = dash.indexOf('id="tabPaneSettings"');
const paneEnd = dash.indexOf('<!-- 4. PROFILE TAB -->');
const pane = dash.slice(paneStart, paneEnd);

const SUBPAGES = ['personal', 'privacy', 'account', 'notifications', 'appearance',
  'wallpaper', 'media', 'language', 'invite', 'ai', 'storage', 'about', 'myvideos'];

function bodyOf(key) {
  const i = pane.indexOf('data-subpage="' + key + '"');
  if (i === -1) return '';
  const s = pane.lastIndexOf('<div class="settings-subpage"', i);
  const next = pane.indexOf('<div class="settings-subpage"', i);
  return pane.slice(s, next === -1 ? pane.length : next);
}

console.log('\n1. One design vocabulary across Settings');
{
  ok('the root list is on nx-rows', /<div class="nx-rows">/.test(pane.slice(0, pane.indexOf('SUB-PAGE: Personal Info'))));
  ok('the root list has no legacy settings-group',
    pane.slice(0, pane.indexOf('SUB-PAGE: Personal Info')).indexOf('class="settings-group"') === -1);
  ok('the root list has no legacy settings-row',
    pane.slice(0, pane.indexOf('SUB-PAGE: Personal Info')).indexOf('class="settings-row"') === -1);

  let legacy = [];
  for (const k of SUBPAGES) {
    const b = bodyOf(k);
    if (!b) { legacy.push(k + ':missing'); continue; }
    if (/class="settings-group"/.test(b)) legacy.push(k + ':group');
    if (/class="settings-row[\s"]/.test(b)) legacy.push(k + ':row');
  }
  ok('no sub-page falls back to the legacy card markup' +
    (legacy.length ? ' [' + legacy.join(', ') + ']' : ''), legacy.length === 0);

  ok('every sub-page still exists', SUBPAGES.every(k => bodyOf(k).length > 0));
  ok('every sub-page still has a body', SUBPAGES.every(k => bodyOf(k).indexOf('settings-subpage-body') !== -1));
}

console.log('\n2. Controls survived the conversion');
{
  // The specific controls that a careless rewrite would drop.
  const must = [
    ['tabNotifAll', 'notifications'], ['tabNotifMessages', 'notifications'],
    ['tabNotifGroups', 'notifications'], ['tabNotifStories', 'notifications'],
    ['tabNotifVideos', 'notifications'], ['tabNotifConnections', 'notifications'],
    ['notifHistoryCount', 'notifications'], ['testPushRow', 'notifications'],
    ['appLockToggle', 'privacy'], ['appLockBioRow', 'privacy'],
    ['appLockSubText', 'privacy'], ['appLockBioSub', 'privacy'],
    ['hidePreviewToggle', 'privacy'], ['storyPrivacyRow', 'privacy'],
    ['storyPrivacySub', 'privacy'], ['blockedContactsList', 'privacy'],
    ['autoTranslateToggle', 'language'], ['showOriginalToggle', 'language'],
    ['langPicker', 'language'],
    ['enterToSendToggle', 'media'],
    ['accountEmail', 'account'],
    ['settingsThemeGrid', 'appearance'],
    ['settingsWallpaperPreview', 'wallpaper'], ['settingsWpThumb', 'wallpaper'],
    ['settingsWpTitle', 'wallpaper'], ['settingsWpSub', 'wallpaper'],
    ['referralLinkText', 'invite'], ['referralLinkInput', 'invite'],
    ['referralCount', 'invite'], ['referralList', 'invite'],
    ['storageUsageValue', 'storage'], ['storageUsageFill', 'storage'],
    ['storageUsageHint', 'storage'],
    ['installAppGroup', 'about'], ['installAppBtn', 'about'], ['installAppBtnDot', 'about'],
    ['aboutVersion', 'about'], ['nvMyVideosList', 'myvideos'],
  ];
  const missing = must.filter(([id, key]) => bodyOf(key).indexOf('id="' + id + '"') === -1);
  ok('every id-bearing control is still on its page' +
    (missing.length ? ' [' + missing.map(m => m[0]).join(', ') + ']' : ''), missing.length === 0);

  const handlers = [
    ['openAppLockBioSetupModal()', 'privacy'], ['toggleAppLock()', 'privacy'],
    ['toggleHideNotifPreview()', 'privacy'], ['openStoryPrivacyPicker()', 'privacy'],
    ['sendPasswordResetFromSettings()', 'privacy'],
    ['toggleAutoTranslate()', 'language'], ['toggleShowOriginalPref()', 'language'],
    ['selectLanguage(', 'language'],
    ['toggleEnterToSend()', 'media'], ['openStarredDrawer()', 'media'],
    ['openInstallAppPage()', 'about'], ['openLegalPage(', 'about'],
    ['clearAppCache()', 'storage'],
    ['copyReferralLink()', 'invite'], ['shareReferralLink()', 'invite'],
    ['handleLogout()', 'account'],
    ['openNotificationHistory()', 'notifications'], ['sendTestPush()', 'notifications'],
  ];
  const lostH = handlers.filter(([h, key]) => bodyOf(key).indexOf(h) === -1);
  ok('every handler is still wired on its page' +
    (lostH.length ? ' [' + lostH.map(h => h[0]).join(', ') + ']' : ''), lostH.length === 0);
}

console.log('\n3. Every root row routes somewhere');
{
  const rootStart = pane.indexOf('id="settingsRoot"');
  const root = pane.slice(rootStart, pane.indexOf('SUB-PAGE: Personal Info'));
  const rows = root.match(/<button class="nx-row nx-row--tap"[^>]*>/g) || [];
  ok('the root list has all 15 entries', rows.length === 15);
  const bad = rows.filter(r => !/onclick="/.test(r));
  ok('no root row is a dead button', bad.length === 0);
  const subRows = rows.filter(r => /openSettingsSubPage\('/.test(r));
  ok('13 of them open a sub-page', subRows.length === 13);
  for (const k of SUBPAGES) {
    if (k === 'personal') continue; // also reachable from the profile card
    ok('root has a row for ' + k, root.indexOf("openSettingsSubPage('" + k + "')") !== -1);
  }
  ok('install and report open their own flows',
    root.indexOf('openInstallAppPage()') !== -1 && root.indexOf('openReportModal()') !== -1);
}

console.log('\n4. The shared pattern is actually defined');
{
  for (const cls of ['.nx-rows', '.nx-rows-title', '.nx-row', '.nx-row-title',
    '.nx-row-sub', '.nx-row-icon', '.nx-row-chev', '.nx-note', '.nx-option',
    '.nx-option-mark', '.nx-cta']) {
    ok(cls + ' is styled', css.indexOf('\n' + cls + ' {') !== -1 || css.indexOf('\n' + cls + ',') !== -1);
  }
  ok('the first row draws no divider against the card edge',
    /\.nx-rows > \.nx-row:first-child[\s\S]{0,80}border-top: 0/.test(css));
  ok('toggle size is tokenised inside a row',
    /\.nx-row \.notif-toggle \{[\s\S]{0,120}width: 44px/.test(css));
}

console.log('\n5. Light theme stays readable');
{
  // The extended text classes must not inherit the raw --text-3 in light mode;
  // it measures 4.23:1 on the white card, under AA.
  ok('light-mode ink is defined for the extended classes',
    /:root:not\(\[data-theme="nexa"\]\) \.nx-rows-title,[\s\S]{0,200}\.nx-note \{ color: #4a5a73/.test(css));
  ok('danger rows get a readable light-mode red',
    /:root:not\(\[data-theme="nexa"\]\) \.nx-row--danger \.nx-row-title \{ color: #c0244a/.test(css));
}

console.log('\n6. Embedded widgets are inset, not flush');
{
  ok('theme grid is inset', /\.nx-rows > \.theme-picker-grid[\s\S]{0,120}padding:/.test(css));
  ok('storage meter is inset', /\.nx-rows > \.storage-meter[\s\S]{0,200}padding:/.test(css));
  ok('nested cards are flattened inside a card',
    /\.nx-rows > \.referral-card,[\s\S]{0,200}background: transparent/.test(css));
}

console.log('\n7. Line endings preserved');
{
  const raw = fs.readFileSync(path.join(root, 'dashboard.html'));
  const lf = raw.toString('binary').split('\n').length - 1;
  const crlf = raw.toString('binary').split('\r\n').length - 1;
  ok('dashboard.html is all CRLF', lf === crlf);
  const rc = fs.readFileSync(path.join(root, 'dashboard.css'));
  ok('dashboard.css is all CRLF',
    (rc.toString('binary').split('\n').length - 1) === (rc.toString('binary').split('\r\n').length - 1));
}

console.log('\n' + (fail === 0 ? '\u2713 PASSED' : '\u2717 FAILED') +
  ' \u2014 ' + pass + ' passed, ' + fail + ' failed\n');
process.exit(fail === 0 ? 0 : 1);
