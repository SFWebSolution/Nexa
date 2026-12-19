#!/usr/bin/env node
/**
 * Settings sub-page cards match the Personal Info (nx-*) card language.
 *
 * The restyle is CSS-ONLY on purpose: .settings-group / .settings-row markup is
 * untouched, so no control, id or handler can be lost. These tests pin the
 * things that actually go wrong in a restyle like this:
 *
 *   - the markup staying untouched (the whole safety property)
 *   - the card matching .nx-rows instead of merely resembling it
 *   - prose/widgets not ending up flush against the card border
 *   - the restyle leaking onto .notif-item in the notification-history modal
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

// The last CSS block that restyles settings groups.
const blockStart = css.indexOf('Settings sub-pages: the Personal Info (nx-*) card language');
const block = blockStart === -1 ? '' : css.slice(blockStart);
const has = (re) => re.test(block);

console.log('\n1. Markup was NOT restructured');
{
  ok('the restyle block exists', blockStart !== -1);
  // Every settings row is still a real element with its own handler/markup.
  const rows = (pane.match(/class="settings-row[" ]/g) || []).length;
  ok('all 29 settings rows are still present', rows === 29);
  const groups = (pane.match(/class="settings-group"/g) || []).length;
  ok('all 23 settings groups are still present', groups === 23);
  // If someone "converts" markup again, these classes would appear on the
  // pages that were converted. Personal Info legitimately owns nx-row markup
  // (it is the source of the design), so exclude it from the check.
  const perStart = pane.indexOf('data-subpage="personal"');
  const perEnd = pane.indexOf('data-subpage="privacy"');
  const others = pane.slice(0, perStart) + pane.slice(perEnd);
  ok('no nx-row markup was injected into the other sub-pages',
    others.indexOf('class="nx-row') === -1);
  // The old inner wrappers are what the CSS hooks target; if a rewrite drops
  // them the styling silently stops applying.
  ok('rows still carry .settings-row-icon', (pane.match(/settings-row-icon/g) || []).length === 29);
  ok('rows still carry .settings-row-text', (pane.match(/settings-row-text/g) || []).length === 29);
  ok('rows still carry .settings-row-title', (pane.match(/settings-row-title/g) || []).length === 29);
  ok('rows still carry .settings-row-sub', (pane.match(/settings-row-sub/g) || []).length === 29);
}

console.log('\n2. The card matches .nx-rows, not just resembles it');
{
  ok('card uses the same bg token as .nx-rows', has(/\.settings-group \{[^}]*background: var\(--bg-1\)/));
  ok('card uses the same border token', has(/\.settings-group \{[^}]*border: 1px solid var\(--border-md\)/));
  ok('card uses the same 18px radius', has(/\.settings-group \{[^}]*border-radius: 18px/));
  ok('card is flush so rows own the inset', has(/\.settings-group \{[^}]*padding: 0/));
  ok('card clips its children', has(/\.settings-group \{[^}]*overflow: hidden/));
  ok('section headings match .nx-rows-title',
    has(/\.settings-group > \.settings-group-title \{[\s\S]{0,320}text-transform: uppercase/));
  ok('row padding matches .nx-row', has(/\.settings-group > \.settings-row \{[\s\S]{0,120}padding: 11px 14px/));
  ok('dividers sit on the row, not the container',
    has(/\.settings-group > \.settings-row \{[\s\S]{0,160}border-top: 1px solid var\(--border-md\)/));
  ok('the first row draws no divider against the card edge',
    has(/\.settings-group > \.settings-row:first-child \{ border-top: 0; \}/));
  ok('the icon tile matches .nx-row-icon',
    has(/\.settings-group > \.settings-row > \.settings-row-icon \{[\s\S]{0,200}width: 34px/));
  ok('the small-phone breakpoint matches .nx-row',
    has(/@media \(max-width: 420px\) \{[\s\S]{0,300}\.settings-group > \.settings-row,[\s\S]{0,200}padding: 10px 12px/));
}

console.log('\n3. Nothing ends up flush against the card border');
{
  ok('prose (.settings-note) is inset', has(/\.settings-group > \.settings-note \{[\s\S]{0,160}padding: 2px 16px 12px/));
  ok('the theme grid is inset', has(/\.settings-group > \.theme-picker-grid[\s\S]{0,200}padding:/));
  ok('the storage meter is inset', has(/\.settings-group > \.storage-meter \{ padding: 12px 14px; \}/));
  ok('the language picker is inset', has(/\.settings-group > \.lang-picker/));
  ok('the blocked list is inset', has(/\.settings-group > \.blocked-contacts-list/));
  ok('nested cards are flattened, not card-in-card',
    has(/\.settings-group > \.referral-card,[\s\S]{0,200}background: transparent/));
  ok('action buttons lose the nested chrome',
    has(/\.settings-group > \.settings-action-btn \{[\s\S]{0,200}border: 0/));
}

console.log('\n4. The restyle does not leak outside Settings');
{
  // .notif-item is also used by the notification-history modal, which must keep
  // its own card styling. Every override must be scoped to .settings-group.
  const notifRules = block.match(/^[^@\n][^{]*\.notif-item[^{]*\{/gm) || [];
  ok('.notif-item overrides exist', notifRules.length > 0);
  ok('every .notif-item override is scoped to .settings-group',
    notifRules.every(r => r.indexOf('.settings-group') !== -1));
  ok('there is no bare .notif-item rule in the block',
    !/(^|\n)\.notif-item[ .,{]/.test(block));
  ok('there is no bare .settings-row rule in the block',
    !/(^|\n)\.settings-row[ .,{]/.test(block));
  ok('there is no bare .settings-group rule after the scoped ones',
    (block.match(/(^|\n)\.settings-group \{/g) || []).length === 1);
}

console.log('\n5. Light theme stays readable');
{
  ok('row subtitles get a darker light-mode ink',
    has(/:root:not\(\[data-theme="nexa"\]\) \.settings-group > \.settings-row > \.settings-row-text > \.settings-row-sub \{\s*color: #4a5a73/));
  ok('icon tiles get a light-mode tint',
    has(/:root:not\(\[data-theme="nexa"\]\) \.settings-group > \.settings-row > \.settings-row-icon/));
}

console.log('\n6. Hairlines land on whole pixels (sharpness)');
{
  // A 1px divider only reads crisp on a whole device pixel. The header used
  // line-height:1.25 (17px -> 21.25px) which pushed a .5 offset onto every card
  // below, so each divider painted across two rows at ~50% alpha and looked
  // soft. Integer line-heights keep the sub-page on the pixel grid.
  ok('sub-page header line-heights are integers',
    has(/\.settings-subpage-titles,\s*\.settings-subpage-title \{ line-height: 21px; \}/));
  ok('sub-page subtitle line-height is an integer',
    has(/\.settings-subpage-sub \{ line-height: 14px; \}/));
  ok('action button line-height is an integer',
    has(/\.settings-action-btn \{ line-height: 18px; \}/));

  // line-height:normal resolves from font metrics, so the same 13px label can
  // compute 15px on one row and 15.5px on the next.
  ok('row title/sub use explicit line-heights, not "normal"',
    has(/\.settings-row-title \{ line-height: 18px; \}/) &&
    has(/\.settings-row-sub \{ line-height: 16px; \}/));
  ok('notification rows use explicit line-heights',
    has(/\.settings-group \.notif-item-label \{ line-height: 16px; \}/) &&
    has(/\.settings-group \.notif-item-desc \{ line-height: 16px; \}/));

  // The icon tile is centred in the text block, so the text height must be EVEN
  // or the tile lands on a half pixel. title 18 + gap 2 + sub 16n = 36 or 52.
  const titleLh = 18, gap = 2, subLh = 16;
  ok('one-line text block is even', (titleLh + gap + subLh) % 2 === 0);
  ok('two-line text block is even', (titleLh + gap + subLh * 2) % 2 === 0);
  ok('the text gap stays 2px', has(/\.settings-group > \.settings-row > \.settings-row-text \{ gap: 2px; \}/));
}

console.log('\n7. Descriptions are readable, not chopped');
{
  // nowrap turned "Require a PIN or biometrics when Nexa opens" into
  // "Require a PIN or biometrics when N..." at every phone width.
  ok('row descriptions wrap to two lines instead of one-line clipping',
    has(/\.settings-group > \.settings-row > \.settings-row-text > \.settings-row-sub \{[\s\S]{0,260}white-space: normal/));
  ok('the wrap is clamped to two lines',
    has(/\.settings-group > \.settings-row > \.settings-row-text > \.settings-row-sub \{[\s\S]{0,320}-webkit-line-clamp: 2/));
  ok('the clamped sub keeps the parity line-height',
    has(/-webkit-line-clamp: 2;[\s\S]{0,120}line-height: 16px/));
}

console.log('\n8. Sub-pages scroll instead of squashing their cards');
{
  // .settings-subpage-body is a COLUMN flex container, so each card is a flex
  // item and shrinks by default. When the page was taller than the pane the
  // browser compressed every card to fit rather than scrolling — and because
  // .settings-group is overflow:hidden the squeezed content was silently cut
  // (on a 390x700 phone Privacy & Security lost 230px, and the body reported
  // scrollHeight === clientHeight so it could not even be scrolled).
  const bodyRule = css.match(/\.settings-subpage-body \{[^}]*\}/);
  ok('.settings-subpage-body is a scrolling column',
    !!bodyRule && /overflow-y:\s*auto/.test(bodyRule[0]) && /flex-direction:\s*column/.test(bodyRule[0]));
  ok('sub-page cards are pinned against flex-shrink',
    /\.settings-subpage-body > \* \{[^}]*flex-shrink:\s*0/.test(css));
  ok('the sub-page header cannot be compressed either',
    /\.settings-subpage-header \{[^}]*flex-shrink:\s*0/.test(css));
  // The same trap was already fixed for the root list; keep both guards.
  ok('the root list keeps its own flex-shrink guard',
    /\.settings-scroll-area > \* \{[^}]*flex-shrink:\s*0/.test(css));
}

console.log('\n9. Root list and sub-page are mutually exclusive at every width');
{
  // Opening a sub-page adds .hidden to the root. The wide-desktop pane block
  // set display:flex on .settings-root at higher specificity than the base
  // .settings-root.hidden{display:none}, so on a laptop the entire category
  // list stayed rendered above the sub-page (~1300px of it) and its rows were
  // still tappable, navigating to yet another sub-page.
  const base = css.match(/\.settings-root\.hidden,\s*\n?\.settings-subpage:not\(\.active\) \{[^}]*\}/);
  ok('the hidden state uses display:none !important',
    !!base && /display:\s*none\s*!important/.test(base[0]));

  // Every layout rule that sets display on the settings root must respect
  // .hidden — either by targeting the non-hidden case or by being overridden.
  const wideRoot = css.match(/body\.nexa-wide-pane #tabPaneSettings > \.settings-root\.hidden \{[^}]*\}/);
  ok('the wide-pane block re-asserts display:none for the hidden root',
    !!wideRoot && /display:\s*none/.test(wideRoot[0]));

  // Guard against a future `display` landing on the root without a .hidden
  // counterpart: count rules that could resurrect it.
  const risky = (css.match(/body\.nexa-wide-pane #tabPaneSettings > \.settings-root(?!\.hidden)[^{]*\{[^}]*display:\s*(flex|block|grid)/g) || []);
  ok('no wide-pane root rule sets display without a .hidden counterpart',
    risky.length === 0 || !!wideRoot);
}

console.log('\n10. Line endings preserved');
{
  const rh = fs.readFileSync(path.join(root, 'dashboard.html'));
  const rc = fs.readFileSync(path.join(root, 'dashboard.css'));
  // A bare LF is any "\n" that is not part of a "\r\n".
  const bare = (b) => (b.toString('binary').match(/(^|[^\r])\n/g) || []).length;
  ok('dashboard.html is all CRLF', bare(rh) === 0);
  ok('dashboard.css is all CRLF', bare(rc) === 0);
  ok('dashboard.css braces balance',
    (rc.toString('binary').match(/\{/g) || []).length ===
    (rc.toString('binary').match(/\}/g) || []).length);
}

console.log('\n' + (fail === 0 ? '\u2713 PASSED' : '\u2717 FAILED') +
  ' \u2014 ' + pass + ' passed, ' + fail + ' failed\n');
process.exit(fail === 0 ? 0 : 1);
