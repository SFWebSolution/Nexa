/* Nexa notification importance tiers.

   Two things are being decided here, and they are deliberately separate:

   1. `nexaNotifTier(...)` — how IMPORTANT is this event? Drives whether it
      reaches the phone as an OS notification at all.

   2. `nexaNotifShouldPush(tier, prefs)` — given the user's preference, should
      this tier buzz the device?

   Every notification is ALWAYS written to Notification History regardless of
   tier. That is the whole point of the split: a like or a story view should be
   waiting for you when you open the app, but must not wake your phone.

   Tiers:
     high   — a person is waiting on you: new message, group message, @mention,
              connection request. Always pushes.
     normal — social activity worth a buzz but not urgent: reactions on your
              content, comments, story replies, being added to a group.
     low    — ambient/aggregate signal: views, follows, story views, channel
              broadcast fan-out. History only, never an OS notification.

   Pure module: no DOM, no Firestore, no globals beyond the export object, so
   the classification is unit-testable and can be shared by the page and (if it
   is ever needed) the service worker.
*/
(function (root) {
  'use strict';

  var TIERS = ['high', 'normal', 'low'];

  /* Order matters: the first matching rule wins, so the most specific
     conditions come first. `isMention`/`mentionAll` must be checked before the
     generic group rule, or an @mention would be classified as a plain group
     message (same tier, but the title/body differ and future rules would
     silently mis-route it). */
  var RULES = [
    // A mention or a direct message is a person expecting a reply.
    { tier: 'high', test: function (e) { return e.isMention === true || e.mentionAll === true; } },
    { tier: 'high', test: function (e) { return e.isConnect === true; } },
    { tier: 'high', test: function (e) { return e.kind === 'mention'; } },
    { tier: 'high', test: function (e) { return e.kind === 'message'; } },
    { tier: 'high', test: function (e) { return e.kind === 'group'; } },

    // Worth knowing, but nothing is blocked on you.
    { tier: 'normal', test: function (e) { return e.kind === 'reaction'; } },
    { tier: 'normal', test: function (e) { return e.kind === 'comment'; } },
    { tier: 'normal', test: function (e) { return e.kind === 'story_reply'; } },
    { tier: 'normal', test: function (e) { return e.kind === 'group_added'; } },
    { tier: 'normal', test: function (e) { return e.kind === 'story'; } },

    // Ambient. Never buzzes the phone.
    { tier: 'low', test: function (e) { return e.kind === 'view'; } },
    { tier: 'low', test: function (e) { return e.kind === 'follow'; } },
    { tier: 'low', test: function (e) { return e.kind === 'channel'; } }
  ];

  var DEFAULTS = { high: true, normal: true, low: false };

  /* Normalise whatever the caller has into a single event shape. Accepts either
     a kind string or a bag of FCM-style flags, because the two call sites
     (in-app events and raw push data) know different things. */
  function normalise(input) {
    if (typeof input === 'string') return { kind: input };
    if (!input || typeof input !== 'object') return { kind: 'other' };
    return {
      kind: input.kind || input.type || 'other',
      isMention: input.isMention === true || input.isMention === 'true',
      mentionAll: input.mentionAll === true || input.mentionAll === 'true',
      isConnect: input.isConnect === true || input.isConnect === 'true',
      isFollow: input.isFollow === true || input.isFollow === 'true',
      isVideo: input.isVideo === true || input.isVideo === 'true',
      isStory: input.isStory === true || input.isStory === 'true',
      isGroup: input.isGroup === true || input.isGroup === 'true'
    };
  }

  /* Classify one event. Unknown kinds fall to 'normal' rather than 'low':
     an event we do not recognise is more likely to matter than not, and
     silently demoting it to history-only is the failure mode that makes people
     miss things. */
  function nexaNotifTier(input) {
    var e = normalise(input);
    // Flags can classify an event even when the caller passed no kind.
    if (e.kind === 'other') {
      if (e.isMention || e.mentionAll || e.isConnect) return 'high';
      if (e.isFollow) return 'low';
      if (e.isVideo) return 'normal';
      if (e.isStory) return 'normal';
      if (e.isGroup) return 'high';
    }
    for (var i = 0; i < RULES.length; i++) {
      if (RULES[i].test(e)) return RULES[i].tier;
    }
    return 'normal';
  }

  /* Should this tier reach the device as an OS notification?
     `prefs` is the user's saved {high,normal,low} map; missing keys fall back
     to DEFAULTS (low is off by default — that is the requested behaviour). */
  function nexaNotifShouldPush(tier, prefs) {
    var t = TIERS.indexOf(tier) === -1 ? 'normal' : tier;
    var p = prefs && typeof prefs === 'object' ? prefs : {};
    var v = p[t];
    if (v === undefined || v === null) return DEFAULTS[t];
    return !!v;
  }

  /* Read the saved preference map out of a settings object, tolerating the
     shapes older builds wrote. Returns a full {high,normal,low} map. */
  function nexaNotifTierPrefs(settings) {
    var raw = (settings && settings.tiers) || {};
    return {
      high: raw.high === undefined ? DEFAULTS.high : !!raw.high,
      normal: raw.normal === undefined ? DEFAULTS.normal : !!raw.normal,
      low: raw.low === undefined ? DEFAULTS.low : !!raw.low
    };
  }

  var api = {
    TIERS: TIERS,
    DEFAULTS: DEFAULTS,
    nexaNotifTier: nexaNotifTier,
    nexaNotifShouldPush: nexaNotifShouldPush,
    nexaNotifTierPrefs: nexaNotifTierPrefs
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.NexaNotifTier = api;
  // Flat aliases: the page calls these as plain globals from a classic script.
  root.nexaNotifTier = nexaNotifTier;
  root.nexaNotifShouldPush = nexaNotifShouldPush;
  root.nexaNotifTierPrefs = nexaNotifTierPrefs;
})(typeof window !== 'undefined' ? window : this);
