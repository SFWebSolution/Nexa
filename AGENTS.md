# Nexa Messenger — Repository Notes

## Tech stack
- Static front-end PWA: `dashboard.html` (main app), `login.html`, `signup.html`, `admin.html`.
- Firebase (compat SDK v10.7.1): Auth, Firestore, Messaging. Project id `mel-odix`, storage bucket `mel-odix.firebasestorage.app`.
- Media uploads go to **Cloudinary** (`CLOUD_NAME = "doasf3d1u"`, `UPLOAD_PRESET = "NeuroStack"`), NOT Firebase Storage. See `uploadFile()`.
- PeerJS 1.5.4 loaded from unpkg with jsdelivr fallback.

## Run locally
- Serve the repo root with any static server, e.g. `python3 -m http.server 12000`.
- Work hosts map: port 12000 → work-1, port 12001 → work-2.
- `dashboard.html` redirects to `login.html` when there is no Firebase auth session.

## 1:1 voice/video calls (in dashboard.html)
- Signaling lives in the Firestore `calls` collection. Caller writes `{from,to,type,status:"ringing",callerPeerId}`.
- Callee answers by writing `status:"answered"` + `receiverPeerId`; caller then does `nexaPeer.call(receiverPeerId, localStream)`.
- Global `nexaPeer.on('call')` answers automatically once `callState==='active'` and `localStream` is ready.
- Remote audio for **voice** calls plays through a dedicated `<audio id="remoteAudio">` (NOT `#remoteVideo`). Video calls use `<video id="remoteVideo">`.
- Speaker toggle mutes BOTH `#remoteVideo` and `#remoteAudio`.

## Voice Room (nexa-voice-room.js + nexa-voice-room.css)
- Multi-user mesh via PeerJS. Stable peer id per user: `nexa_vr_<uid>`.
- **Participant sync uses a Firestore subcollection** `voice_rooms/{roomId}/participants/{uid}`. Each client writes ONLY its own participant doc (merge). Never overwrite the whole participants array — that clobbers other users and breaks cross-device visibility.
- `subscribeToRoomFirestore()` listens to the participants subcollection; on a new participant it calls `callPeer()` to build the mesh.
- Remote audio is played in hidden `<audio id="audio_<peerId">` elements with explicit `.play()` (autoplay can be blocked otherwise).
- Speaking/mute state is synced to Firestore (throttled ~1.2s) so cross-device clients reflect rings; `BroadcastChannel` only covers same-browser tabs.

### Live room appearance (2026-11 polish pass — do NOT regress)
- **All room chrome uses lucide icons now, not emoji.** `vrIcon(name, size)` returns
  `<i data-lucide="name" style="width:Npx;height:Npx;display:block;">`; every
  `innerHTML` swap that injects icons must be followed by `refreshIcons()` (a guarded
  `window.lucide.createIcons()`), or the `<i>` placeholder stays empty. Toasts still
  use emoji deliberately (matches the rest of the app).
- **lucide REWRITES `<i data-lucide>` into `<svg>` and drops a bare inline `style`.**
  Always pass an explicit size to `vrIcon` — an unsized icon falls back to lucide's
  24px default and blows out inside an 11px badge. CSS that sizes icons must target
  **both `i` and `svg`** (`.x i, .x svg`); an `i`-only rule is dead after the swap.
- **Icon names must exist in the pinned lucide 0.469.** `maximize-2` is NOT there
  (it's `maximize`); a bad name silently renders an empty button. Verify new names
  by rendering `lucide.createIcons()` and checking the node became an `<svg>` with a
  path.
- **Chat bubble contrast:** my own bubble uses `--primary-dk` (4.78:1 dark /
  6.08:1 light). It used `--vr-primary`, which is `#2b8fff` in the DARK theme
  (`dashboard.css:117`) → white on it is 3.24:1, an AA failure. Note the app's
  `--primary` is NOT one value: `#166fe5` in light, `#2b8fff` in dark. Use
  `--primary-dk` when white text sits on the accent; it clears AA in both themes.
- **The chat section is a normal chat:** `subscribeToRoomChat()` only auto-scrolls
  when the reader is already within 60px of the bottom (`scrollTop = scrollHeight`
  unconditionally yanked people out of older messages every time anyone spoke).
  The send button is disabled until there is non-whitespace text
  (`syncChatSendState()`, called on `input`, after send, and after
  `injectUIComponents()`), and the header is sentence case — it was UPPERCASE with
  0.6px tracking, which read as shouty next to every other label.
- Verifying this needs a real DOM, not static greps: a headless-Chromium probe
  (`--dump-dom` + `getComputedStyle`) measured contrast, tap-target size, overflow
  and icon size at 360/420/1280px in both themes. Note `background` is in the
  button's `transition` list, so a headless re-measure right after a class change
  reports the OLD colour unless transitions are disabled or you wait.

## Stories / status (`status` collection)
- Stories live in the Firestore `status` collection (doc id auto, fields: `uid`, `type`, `createdAt` (ms epoch), `expireAt` (Firestore Timestamp = createdAt + 24h), `url`/`text`/`musicData`, `views`, `likes`, `reshares`).
- **Stories auto-expire 24h after posting and are actually DELETED, not just hidden.** Every open client's `startStatusListener()` garbage-collects ALL expired stories on each snapshot (any signed-in user may delete a story past its `expireAt`, per the Firestore rule). New stories are stamped with `expireAt = firebase.firestore.Timestamp.fromMillis(createdAt + 24h)`. Legacy docs without `expireAt` are expired via `createdAt + 24h`. A story with no usable timestamp is treated as already expired (deleted). Don't re-introduce a "never delete, only hide" listener — that left `status` growing forever and inflated Firestore reads (same quota failure mode as the old per-user presence listeners).
- **Firestore rules (`firestore.rules`, `match /status/{statusId}`)** are what make cross-user deletion safe: `allow delete` = owner anytime OR `storyExpired(resource.data)` (past `expireAt`, or legacy `createdAt + 24h`); `allow update` = owner anytime OR non-owner touching ONLY `views`/`likes`/`reshares` (`request.resource.data.diff(resource.data).affectedKeys().hasOnly(...)` — `affectedKeys()` is a method on the MapDiff returned by `diff()`, NOT directly on `request.resource.data`; the bare form throws "Function not found: affectedKeys" and denies EVERY non-owner update, i.e. "Missing or insufficient permissions" on story likes/reshares/views); `allow create` = own uid + `createdAt is int` + `expireAt` absent (`!('expireAt' in request.resource.data)`) or a future Timestamp — never write `request.resource.data.expireAt == null`, accessing a MISSING key errors the whole rule and denies reshared-story creates (reshareStory omits `expireAt`). Both bugs emulator-verified. **The old rule was owner-only update, which silently broke view/like/reshare recording on others' stories — that's now fixed.** Rules must be DEPLOYED to take effect: `firebase deploy --only firestore:rules` (project `mel-odix`; create a local `.firebaserc` with `{projects:{default:"mel-odix"}}` — it's gitignored).
- **`startStatusListener()` is scoped to the last 24h** via `.where("createdAt", ">=", Date.now() - 24h)` (a single-field range query — `createdAt` is auto-indexed, no composite index needed). This is the single biggest stories read saver: instead of re-reading the ENTIRE `status` collection on every post/view anywhere, Firestore only returns the last 24h of stories. A client-side TTL guard also drops any story that aged past 24h during a very long session (the server query cutoff is fixed at listener creation). Do NOT revert to an unscoped `db.collection("status").onSnapshot`.
- The dashboard "Weekly Most Active Users" leaderboard in Settings has been REMOVED (it ran a real-time week-scoped `chats` listener + derived scores on every send/presence/status change). `admin.html` still has its own separate leaderboard. Do NOT re-add a leaderboard to `dashboard.html`.

## Locked chats — one gate, inside the open functions (do NOT regress)
- **The lock gate lives INSIDE `selectChat()` and `selectGroupChat()`, never in a
  row click handler.** Callers re-enter the open function on a successful
  unlock (`ensureChatUnlocked(key).then(ok => { if (ok) selectChat(...) })`), so
  the check has to be at the top of the function itself. Putting it only in
  `handleSelectGroupItem` left a real hole: notification taps, group invite
  links and the post-join flow call `selectGroupChat()` directly and opened a
  locked group with no prompt at all. Verified by test.
- **`ensureChatUnlocked()` MUST record the session unlock on EVERY allow path.**
  It has three: already unlocked, no PIN on the device (`!appLockAvailable()`),
  and a successful prompt. The no-PIN path used to `return true` without setting
  `unlockedThisSession[key]`; because callers re-enter on `true` and re-check the
  same flag, opening such a chat recursed forever and hung the UI. That happens
  for real when App Lock is removed while chats stay marked locked.
- **REMOVING a lock requires the PIN / biometrics too.** `toggleLockChat()`'s
  unlock branch used to just `setLockedChat(key,false)`. That made the whole
  feature pointless: anyone holding the unlocked phone could long-press the
  chat, tap the sheet row, and the lock was gone without ever knowing the PIN.
  It now runs `requestChatUnlock(key)` first and keeps the lock if the prompt is
  cancelled or fails. The sheet row is labelled **"Remove Lock (PIN)"** so the
  requirement is visible before tapping. The only exception is a device with no
  App Lock at all (`!appLockAvailable()`) — there is nothing to verify against
  and leaving it locked would strand a chat that can never be opened.
  Disabling App Lock entirely already required PIN/biometric
  (`disableAppLockWithPin` / `disableAppLockWithBiometric`); that was correct.
- A locked chat needs a PIN to exist: `toggleLockChat()` refuses to lock and
  routes through App Lock setup instead, so a chat can never be created in an
  unopenable state.
- `unlockedThisSession` is per-session (re-locks on reload), which is the point
  of a lock. Do not persist it.
- Tests: `tests/chat-lock-gate.test.js` (19) runs the real gate in a vm and
  asserts the re-entry contract plus the structural placement of both gates;
  both bugs were verified to fail it when reintroduced.

## Moments = ONE surface: stories rail + video feed (do NOT re-add sub-tabs)
- The old **Stories | Videos sub-tabs are GONE**. `#tabPaneStories` (still called
  "Moments") is now a single pane: a horizontal ring rail (`#momentsRail`) at the
  top, then a `Videos` section header, then the video feed (`#nexaVideosRoot`)
  filling the rest. Both create buttons (`#momentsNewStoryBtn`,
  `#momentsNewVideoBtn`) are always visible in `.moments-head`.
- `switchMomentsSubTab()` was DELETED. `openMoments()` replaces it: paints the
  rail, syncs the nav clearance and calls `NexaVideos.open()`. `switchTab('stories')`
  routes through it. Do NOT reintroduce a sub-tab switch — the whole point is one
  scroll surface (WhatsApp/Facebook model).
- `renderMomentsRail()` is the rail renderer: own tile first (`#momentsAddTile`,
  `+` ring when empty, gradient ring once you have a story), then connections with
  active stories, **unseen before seen, newest first**. It re-renders by removing
  `.moments-rail-person` nodes, so calling it repeatedly never duplicates people.
  `renderStoriesBar()` calls it too, so new stories repaint the rail live.
- The rail keeps the SAME privacy rules as the old list: `blockedUsers` hidden and
  `isConnectedTo()` required (stories are connection-gated). Avatars go through
  `safeMediaUrl()`, names through `escapeHtml()`.
- `renderStoriesTab()` (the old vertical list) is retained only because legacy
  entry points reference it; it no-ops when `#storiesFeedList` is absent.
- **The feed's layout lives in `nexa-videos.css` (`#momentsVideosView.active` is
  already flex column + overflow hidden). Do NOT re-declare that block in
  dashboard.css** — the two files then fight over `display` and the feed
  collapses. The rail stays pinned simply by being a `flex-shrink:0` sibling
  above a `flex:1` feed.

## Connect card action sheet — no overshoot (the "it shakes before it shows" bug)
- **The sheet must NOT use an overshoot easing curve.** It used
  `cubic-bezier(.34,1.4,.64,1)`; the `1.4` drives the card PAST its resting point
  and springs it back (measured: the card reaches **y = −1.26px** before settling
  at 0). That rebound is what reads as a shake. It is now
  `cubic-bezier(.22, 1, .36, 1)` (monotonic, measured min y = 0).
- **Only `transform` + `opacity` animate on the card** (both compositor
  properties) and the card enters from `translate3d(0, 24px, 0)` with
  `opacity: 0`.
- **The backdrop blur is on `.nx-cc-menu-overlay::before`, NOT on the overlay
  itself.** A `backdrop-filter` on an element that is also animating forces the
  compositor to re-sample and re-blur the page behind it every frame — the second
  half of the shake. The pseudo-element only fades its opacity, so the blur is not
  recomputed as the card moves. The native override therefore targets
  `html.nexa-native .nx-cc-menu-overlay::before { backdrop-filter: none; }`.
- The sheet keeps all five actions: View profile / Send message / Voice call /
  Video call / Disconnect (`openConnectCardMenu`). Tests:
  `tests/moments-merge.test.js`.

## Unread state: only a human reading clears it (do NOT regress)
- **"Watching" = visible AND focused AND not merely auto-opened.** `isChatActivelyWatched()`
  (app-main.js, above `markRead`) is the single gate for auto-marking messages read. It used
  to be a bare `document.visibilityState === "visible"` check, which marked messages read on a
  desktop whose window was open but in the background. `document.hasFocus()` is only ever used
  to WITHHOLD marking, never as the sole path to mark — it can report false in some Android
  WebViews, and a strict focus gate alone would leave counts permanently stuck.
- **The last-chat auto-reopen must NOT mark read.** `maybeReopenLastChat()` calls
  `selectChat(user, null, { autoOpened: true })`; `selectChat` then records
  `autoOpenedChatUid`/`autoOpenedChatAt` instead of calling `markRead()`. Before this, every app
  open silently marked the restored conversation read — the "it reads by itself" bug.
- **Only the BACKLOG is withheld, not live traffic.** `autoOpenBacklogCutoff()` returns
  `autoOpenedChatAt` and the messages listener marks read only messages with
  `msgTs(createdAt) > backlog`. Messages that predate the auto-open stay unread; anything
  arriving after the chat is on screen is read normally. Do NOT simplify this to "auto-opened
  chats never mark read" — a chat sitting in front of the user would then show unread forever.
- **`acknowledgeOpenChat()` is the guaranteed escape hatch**, wired in `setupHeartbeat()` to
  `pointerdown`/`keydown`/`touchstart` on `#messages` AND `#text` with `capture: true` (the
  messages pane stops propagation on bubble taps). It is idempotent and clears
  `autoOpenedChatUid`/`autoOpenedChatAt`, so the next snapshot marks normally.
- Deliberately NOT wired to `visibilitychange`: that fires as the app opens and would clear the
  backlog the instant the auto-open happens, defeating the whole fix. Only real interaction counts.
- `msgTs()` normalizes number | Firestore Timestamp | `{seconds}`; unknown returns 0, which is
  treated as backlog (safer: leaves it unread rather than silently marking it read).

## Chat list ordering (`renderUsers`)
- The user list is sorted primarily by **last-chat time** (`latestMsgTime[uid]`, descending) — "those you chatted last" on top. Favorites / online / name are only tiebreakers among contacts with the same (or no) last-chat time. Don't put favorites or a "has message" tier ABOVE recency — that buries recently-chatted contacts under old favorites.
- `latestMsgTime` is persisted to `localStorage` (`nexa_latest_msg_time`) and restored on app open for instant ordering, then refreshed from Firestore (`loadInitialChatTimestamps`).

## User discovery by username (`renderUsers` + `#userSearch`)
- **Any signed-in user can find any other user by their @username** via the
  `#userSearch` box in the chat sidebar; results open `selectChat` on click
  (the row's click handler un-deletes a deleted-chat entry on open). This is
  what the change-username hint means by "others find you by this handle" —
  don't weaken username search.
- Search matching rules in `renderUsers()` (`app-main.js`):
  - Empty query: hidden deleted chats only.
  - Query starting with `@`: matches `handle === bare || handle.includes(bare) || name.includes(bare)` (exact/prefix over username, display-name fallback).
  - Other queries: `name.includes(q) || handle.includes(q) || phone-digits includes` (phone digits stripped).
  - **During a search, deleted chats are NOT hidden** so a deleted conversation
    still surfaces the person when you look up their handle (clicking re-opens).
- The **instant-paint fallback** in `dashboard.html` (runs before Firebase/app
  JS loads) renders `.user-handle` under each `.user-name` and its fallback
  `window.searchUsers` matches BOTH `.user-name` and `.user-handle` text — keep
  both in sync with the main `renderUsers` if you touch username rendering.

## Presence / online status
- **Presence is POLLED, never listened to.** `pollPresenceOnce()` runs a bounded
  query — `presence.where("lastSeen", ">=", now - PRESENCE_WATCH_MS).get()` —
  every `PRESENCE_POLL_MS` (120s), and only while the tab is visible, feeding
  `userPresenceCache`. Do NOT bring back `db.collection("presence").onSnapshot`:
  a full-collection listener re-fires for EVERY open client on EVERY heartbeat
  from EVERY user, so its cost is N×N. At 25 daily actives that was ~450k reads
  a day against a 50k free-tier limit — the single biggest reason the quota kept
  dying. Polling costs `clients × polls/day × users-in-window`, which is flat and
  independent of how many other people are online.
- **Presence intervals are a RESOURCE decision, not taste.** See the budget table
  under "Firestore free-tier budget" before changing any of them. Shipped values:
  heartbeat **120s**, poll **120s**, `PRESENCE_TIMEOUT_MS` **300s** (2.5× the beat
  so one missed tick never flickers a user offline). Users absent from a poll
  result are left in the cache on purpose — `isUserOnline()` ages them out by
  freshness, and the 10s ticker flips dots locally between polls.
- Do NOT re-introduce per-user `presence/{uid}` doc listeners either.
- **"Online" = the user's app is actively heartbeating RIGHT NOW** (the
  "in the app alone" rule). `isUserOnline(pdata)` returns true ONLY if
  `lastSeen` (or `last_seen`) is fresher than `PRESENCE_TIMEOUT_MS` (300s),
  i.e. the heartbeat wrote within the last ~5 minutes. It does NOT trust a bare
  `online === true` / `status === "online"` flag — that flag lingers true
  forever when a mobile tab is swiped away without firing `beforeunload`.
  An explicit `online === false` / `status === "offline"` wins immediately
  (returns false) so a clean logout/`pagehide` shows offline at once; in every
  other case it's pure heartbeat freshness. This is what makes online status
  reflect ONLY people who currently have the app open.
- **Heartbeat (`heartbeat()`):** runs every 120s via `setInterval` and is NOT
  gated on `document.visibilityState === "visible"` — a backgrounded-but-open
  tab is still "in the app", so it keeps heartbeating and stays online. It
  refreshes `lastSeen`/`last_seen` + re-asserts `online:true` while PRESERVING
  the current `userStatus` (so the inactivity timer's "away" status isn't
  clobbered). A truly closed/killed app stops heartbeating → `lastSeen` goes
  stale → within ~300s the user shows "last seen Xm ago", even when
  `beforeunload`/`pagehide` failed to fire (mobile often doesn't). The 120s
  interval (was 60s, before that 30s) cuts presence writes: at 60s a single
  open device consumed 1,440 of the 20,000 daily writes ALL BY ITSELF, which
  made the write quota — not reads — the real ceiling. The 300s window keeps a
  2.5x margin so a single missed tick doesn't flicker a user offline.
- `updateOnline(on)` is now only for state transitions (init online, explicit
  offline on `beforeunload`/`pagehide`, back-to-online on interaction). Going
  online preserves "away" if idle; going offline sets `status:"offline"`.
- `visibilitychange` → hidden does NOT write offline (the tab is still alive);
  visible re-asserts online + `resumeAllAudio()`. Only `beforeunload`/`pagehide`
  write offline (true close) — and if they don't fire, staleness handles it.
- Inactivity (3 min, `resetInactivity`): sets `userStatus = "away"` and calls
  `heartbeat()` (so an idle-but-open user shows 🟡 away, still "online" by
  freshness). Any click/key/mouse resets to "online" + heartbeat.
- The 10s ticker also re-evaluates dots/chat-header from the cache,
  so a stale peer flips to offline locally without waiting for their write.
- `updateChatHeaderPresence` shows "🟢 online" (fresh + status online),
  "🟡 away" (fresh + status away), or "⚪ last seen {formatLastSeen}".
- `listenPresence()` (chat header) no longer opens its own listener — it just
  refreshes from the shared cache.

## Firestore free-tier budget (the ceiling, in numbers)

Spark allows **50,000 document reads and 20,000 writes per day**. Those numbers
are far smaller than they feel, and the arithmetically useful way to read them is
**per minute for the whole app**:

| limit | per day | per minute | per second |
|---|---|---|---|
| reads | 50,000 | ~35 | ~0.6 |
| writes | 20,000 | ~14 | ~0.23 |

So one device doing one write a minute already spends **1/14th of the entire
app's daily write budget.** Anything per-device-per-minute has to be justified.

Current presence cost (devices visible 1/3 of the day, ~10% of users online):

| daily actives | reads/day | writes/day | fits free tier? |
|---|---|---|---|
| 10 | 2,400 | 7,200 | yes |
| 25 | 15,000 | 18,000 | yes (tight on writes) |
| 50 | 60,000 | 36,000 | no |
| 100 | 240,000 | 72,000 | no |

**Ceiling on Spark: roughly 25–30 daily active users.** That is a plan limit, not
a code defect — no amount of query tuning lifts it, because the floor is
`devices × questions-per-day`. Moving to Blaze (pay-as-you-go) removes the cap at
a cost of roughly cents per month at this scale; that is the real answer to
"many users". Do NOT chase the ceiling by muting features the user wants.

What was already fixed (all of it verified by `tests/quota-cost.test.js`):
- presence listened → **polled** (kills the N×N fan-out)
- heartbeat 30s → 60s → **120s**
- stories scoped to the last 24h; expired stories actually deleted
- unread counts query unread-only; read-marking batched into one write
- typing writes once per session, not per keystroke
- leaderboard / "Active Now" strip removed
- message history paged (12 per direction, 25 per scroll)

Before adding ANY new listener, periodic write, or per-user poll, do the
arithmetic against the table above. The test file is the guard rail; extend it
rather than relaxing it.

## Firestore quota / read+write optimization (do NOT undo)
Several patterns burned the Spark-plan quota. These are fixed and MUST stay fixed:
- **Dashboard weekly leaderboard — REMOVED entirely.** It previously opened a
  real-time `chats` listener (scoped to the week) plus derived scores on every
  send/presence/status change, and (before that) THREE extra full-collection
  listeners (`users`, `chats`, `status`). The leaderboard UI, its JS
  (`startLeaderboardListeners`, `renderWeeklyLeaderboard`, `reloadWeeklyStats`,
  `computeStoryScores`, `getCurrentWeekStart`, `getWeekDateRange`, `getMonday`,
  `normalizeTimestamp`, `checkUserOnline`), and its `adminUsers`/`adminPresenceData`/
  `cachedMsgScores`/`cachedStoryScores`/`leaderboard*Unsub` globals are all gone
  from `dashboard.html`. `admin.html` keeps its own independent leaderboard.
  Do NOT re-add a leaderboard to the dashboard.
- **Status/stories listener scoped to 24h**: `startStatusListener()` uses
  `.where("createdAt", ">=", Date.now() - 24h)` so Firestore returns only the
  last 24h of stories instead of the whole `status` collection on every change.
  Single-field range, no composite index. Do NOT revert to unscoped.
- **Presence listener auto-detaches while the tab is hidden.** `presence` is the
  one remaining UNBOUNDED listener, and every user's heartbeat re-fires it for
  every other user (N writers × N listeners — the worst-scaling cost in the
  app). `attachSharedPresence()` / `detachSharedPresence()` are driven by
  `visibilitychange`: hidden → detach, visible → attach + `updateOnline(true)`.
  Nothing is lost: `isUserOnline()` is a pure freshness check over
  `userPresenceCache` and the 10s ticker keeps re-evaluating it locally, so a
  peer who went quiet still flips to offline with no listener attached. The
  re-attach performs one fresh read, which is what refreshes a cache that went
  stale while hidden. A backgrounded tab therefore costs ZERO presence reads
  instead of a full-collection re-read every heartbeat.
- **`users/{uid}` token writes are backend-only and idempotent.** `initFCM()`
  posts the token to `/api/save-token` and does NOT also write
  `fcmToken`/`fcmTokens` onto the user doc. The backend owns those fields
  (plus `fcmTokenInfo` diagnostics) and skips the write entirely when the token
  is already registered, returning `{success:true, alreadyRegistered:true}`.
  Both halves matter because `users` is unbounded: a write there is re-read by
  every open client, so an unconditional per-launch write cost one read per
  user per launch. Devices still re-POST on every launch (a token can be
  rotated server-side), so the no-op guard is on the WRITE, not the request.
- **Unread counts scoped to unread-only**: `loadUnreadCounts()` listens to
  `.where("to","==",me).where("read","==",false)` and rebuilds per-sender
  counts from the (small) unread snapshot each event. Previously it listened to
  the ENTIRE incoming inbox (every message ever received) and re-read all of it
  on every change — a major read burner for users with long histories. The
  all-equality query needs no composite index (Firestore zigzag-merges
  single-field indexes). `recountUnreadForSender` was removed (no longer needed).
- **Read-marking** (`markRead()` + the messages-B onSnapshot): previously did
  one `update()` call PER unread message (N writes for N unread). Now both use
  a single `db.batch()` so opening a chat with many unread messages is ONE
  write request.
- **Typing indicator**: the input handler previously wrote `typing:true` on
  EVERY keystroke (many writes/sec during fast typing). Now a
  `typingCurrentlyActive` guard writes `typing:true` only ONCE per typing
  session (idle→typing transition); the 1200ms timeout writes `typing:false`
  and clears the guard. The guard is reset on chat switch.
- **Heartbeat**: 30s (was 10s) → ~3x fewer presence writes, and the presence
  listener re-fires ~3x less. `PRESENCE_TIMEOUT_MS = 150000` (was 90000) gives
  a 3x safety margin so a single missed heartbeat doesn't flicker offline.
- **"Active Now" bar — REMOVED entirely (do NOT re-add).** The Facebook-style
  horizontal avatar strip is gone: `renderActiveNowBar()` +
  `selectUserFromActiveNow()` and all their call sites were deleted from
  `app-main.js`, the `#activeNowBar`/`#activeNowScroller` markup was deleted from
  `dashboard.html`, and all `.active-now-*` CSS (both the sidebar block and the
  "I. ACTIVE NOW HORIZONTAL SCROLLER" block) was deleted from `dashboard.css`.
  The `.active-now-dot` selector was dropped from the shared
  `.online-dot, .chat-status-dot.online` pulse rule (those two stay). Online
  status is still surfaced via the chat-list green dots + the chat-header
  "last seen" line only.
- `nexa-voice-room.js` `isUserOnline(uid)` delegates to `window.isUserOnline`
  (the shared timestamp rule); its fallbacks use the SAME freshness rule and do
  NOT trust a stale `u.online === true` user flag.

## Audio autoplay / "can't hear anything"
- Browsers block autoplay + suspend `AudioContext` until a user gesture and on
  backgrounding. `resumeAllAudio()` (in dashboard.html) re-triggers `.play()`
  on `#remoteAudio`, `#remoteVideo`, all `audio[id^="audio_"]` (voice room),
  and resumes the voice room's `audioCtx`. It is wired to window `focus`,
  `visibilitychange`, and one-shot `touchstart`/`click` so audio resumes as
  soon as the user opens/returns to the app.
- **Voice room root cause of "can't hear anyone":** `call.on('stream')` fires
  asynchronously OUTSIDE the user-gesture context, so a bare
  `audioEl.play().catch(()=>{})` silently swallows the autoplay rejection and
  the element sits paused forever. `nexa-voice-room.js` now uses
  `attemptAudioPlay()` (retries play() a few times, then parks the peer in
  `pendingAudioPlays`) + `unlockPendingAudio()` wired to PERSISTENT
  `click`/`touchstart`/`visibilitychange`/`focus` listeners that force-start
  parked audio on the next gesture. The dashboard's one-shot `{once:true}`
  listeners are NOT enough for the voice room because streams arrive after
  the join gesture.

## Echo in calls / voice room
- The plain `echoCancellation:true` flag alone does NOT reliably engage
  Chromium's hardware AEC pipeline — speaker output leaks back into the mic
  and callers hear themselves (echo). All `getUserMedia` audio captures now
  use a shared `NEXA_AUDIO_CONSTRAINTS` object (dashboard.html) / inline
  `goog*` flags (nexa-voice-room.js) that include the legacy
  `googEchoCancellation2` / `googNoiseSuppression` / `googAutoGainControl` /
  `googHighpassFilter` constraints. Keep these on every audio capture site
  (3 in dashboard.html: voice-msg recording, startCall, answerCall; 1 in
  nexa-voice-room.js initMicrophone). Do NOT regress to bare
  `{ echoCancellation: true }`.

## One-way / no audio across devices (TURN + ICE retry)
- STUN-only ICE CANNOT traverse symmetric NAT / CGNAT (mobile carriers,
  hotel WiFi, most home routers behind an ISP NAT). Two devices on different
  networks then "answer" but media flows one way or not at all — the classic
  "I hear them, they don't hear me". A TURN relay is the ONLY reliable fix:
  when direct P2P ICE fails, the relay tunnels the audio through a public
  server. Both `NEXA_ICE_SERVERS` (dashboard.html, 1:1 calls) and
  `NEXA_VR_ICE_SERVERS` (nexa-voice-room.js, voice room) now include TURN
  entries. They use the shared public OpenRelay (metered.ca) test
  credentials `openrelayproject` / `openrelayproject` — rate-limited and
  shared; for production sign up for your own free Metered/Twilio/Xirsys
  TURN and replace in BOTH places.
- The voice room mesh uses ONE bidirectional MediaConnection per pair,
  enforced by a tie-breaker: `shouldInitiateCallTo(theirUid)` returns
  `String(myUid) < String(theirUid)` — only the lower-uid peer INITIATES the
  call; the other ANSWERS. A single PeerJS call carries audio both ways, so one
  connection is enough. Do NOT let both peers call each other: that creates two
  redundant connections keyed under the SAME `peerCalls[peerId]` slot; when
  PeerJS prunes one, the shared `audio_<peerId>` element tears down while the
  survivor already fired `stream` → that pair goes permanently deaf (the
  "even 2 people can't hear each other" bug). `callPeer(peerId, uid)` and the
  `peer.on('open')` / participants-`added` paths all gate on the tie-breaker;
  ANSWERING (`peer.on('call')`) is always allowed (only initiation is gated).
- `attachCallHandlers(call, targetPeerId)` MUST be called BEFORE `call.answer()`
  on the answer side. PeerJS can fire `stream` synchronously during/immediately
  after `answer()`, and attaching `call.on('stream')` AFTER means the caller's
  audio fires into zero listeners → asymmetric "B can't hear A". (The answer
  path calls `attachCallHandlers(call, call.peer)` then `call.answer(...)`.)
  guard (`this.peerCalls.get(peerId) !== call` → skip) prevents tearing down
  a newer survivor; then it deletes the slot, removes the audio element, and
  retries ONCE via `retryCallPeer()` — but only if this peer is the initiator
  (tie-breaker), so the answerer doesn't recreate the redundant leg.
  `retriedPeers` Set guards against close→re-call loops (resets after 15s and
  on peer leave). Do NOT re-introduce bare `call.on('close') => delete`
  without the retry, or one-way audio holes won't self-heal.
- `peerIdToUid` Map (peerId→uid) is populated from participant docs and
  `peer.on('open')` so `attachCallHandlers`/`retryCallPeer` can resolve a
  `call.peer` (a peerId) back to a uid for the tie-breaker. It is cleared on
  leave/host-close.
- A 10-user room = 9 connections per peer worst case (mesh). With the
  tie-breaker there are exactly N*(N-1)/2 total connections (45 for 10), one
  per pair, all bidirectional — everyone hears everyone.
  `retryCallPeer` call, or one-way audio holes won't self-heal.


## Message pagination (`loadMessages` + scroll-up paging)
- A chat opens with only the newest **12 messages per direction** (`MSG_PAGE_SIZE`), via `.orderBy("createdAt","desc").limit(12)` on the two per-chat listeners. Older history loads in **25-message** chunks (`MSG_OLDER_PAGE_SIZE`) when the user scrolls within 80px of the top (`maybeLoadOlderMessages` → `loadOlderMessages`, with a `.older-msgs-loading` pill + scroll-position preservation).
- **Composite index REQUIRED**: `chats (from, to, createdAt DESC)` — defined in `firestore.indexes.json` (also covers the pre-existing `from/to + createdAt` indexes used by `loadInitialChatTimestamps`; deploying indexes DELETES any not listed). Deploy with `firebase deploy --only firestore` (rules + indexes).
- **Sliding-window continuity:** the live window slides as new messages arrive. `retainSlidOut()` moves ejected messages into `_olderMsgsA/B` so no gap forms, and `recordSeam()` detects BULK slides (window's previous newest < new window's oldest → messages between never appeared in any snapshot) and records a seam range that gets healed lazily on scroll-up via `startAfter/endBefore` fetch. Do NOT remove either — removing them makes mid-history messages silently vanish in active chats.
- Older pages live in `_olderMsgsA/B` (NOT `_msgsA/B`, which the live listener replaces wholesale). `renderMessageList` merges all four and DEDUPES by id (a seam-healed message can later slide back into the window).
- Features that now must account for unloaded history: `clearChat` (deletes the WHOLE conversation via full-conversation queries, batched ≤400/batch — BOTH sides' messages, since the `chats` delete rule is `isParty`, so Clear is a true WhatsApp two-sided wipe — plus the local `_olderMsgsA/B`), message search (full-history fetch cached 60s per chat + 250ms debounce), `scrollToMsg` (pages older chunks until the target renders), `saveEditMessage`/`deleteMsg` (patch older pages locally since they aren't live-listened).
- Remote deletes of messages that only live in `_olderMsgs` are NOT live-propagated (ghost until chat re-open) — accepted tradeoff to keep the listener windowed.
- **Older-page cursor MUST be `startAfter(oldestA)`, NOT `endBefore`** (the "show older messages stopped working" bug). The page query is `orderBy("createdAt","desc").startAfter(msgPaging.oldestA).limit(25)`. Firestore cursor semantics are relative to the QUERY ordering: on a DESC query `endBefore(X)` returns docs that sort BEFORE X = **NEWER** messages, i.e. exactly the ones already in the live window — every older-page fetch got deduped to nothing, `oldestA` never advanced, and history falsely appeared exhausted. `startAfter` returns docs AFTER the cursor in DESC order = genuinely older. The seam-heal query IS correctly an ASC query (`orderBy("createdAt","asc").startAfter(range.after).endBefore(range.before)` — after=older ts, before=newer ts) — do NOT "fix" the seam query to match.
- `autoSaveMedia` caches the parsed `nexa_autosaved_media` localStorage map in memory (`_autoSavedMediaCache`) instead of re-parsing per media message per render; the map is capped at 500 entries.
- **Scroll position on scroll-up is restored by ELEMENT ANCHOR, not pixel math.** `captureScrollAnchor(box)` (next to `msgPaging`) records the top-most visible `.msg[data-msg-id]` plus its offset from the container top; `restoreScrollAnchor(box, anchor)` re-aligns that same bubble on the next `requestAnimationFrame`. The old `box.scrollTop = box.scrollHeight - prevHeight + prevTop` drifted because a bubble's height after the load differs from before it (text wraps differently, photos/videos/voice cards decode and size late) — that drift is the "messages scatter / jump while scrolling" report. Don't reintroduce height arithmetic.
- `restoreScrollAnchor` temporarily sets `box.style.scrollBehavior = "auto"` and restores it. `.messages` is `scroll-behavior:smooth`, so without this the restore itself animates and history visibly slides under the reader.
- **`.msg` has NO `content-visibility`.** It was `content-visibility:auto` with `contain-intrinsic-size:64px`, which makes the browser paint an estimated height first and snap to the real one on scroll — a second, independent source of the same jumping (a flat 64px badly under-estimates media bubbles). The optimization only pays off for many uniformly-sized off-screen nodes; a chat holds a few hundred at most and heights vary wildly. `.user-item` KEEPS `content-visibility:auto` (uniform 76px rows) — that one is accurate and worth it. If you ever want it back on `.msg`, the estimate must be per-message-kind, not a constant.
- **No entrance animation while paging history.** `renderMessageList` only adds `.msg-new` (and the date-separator variant) when `!_loadingOlderRender`. Animating 25 prepended bubbles at once was the visible shake.
- Tests: `node tests/scroll-anchor.test.js` (13 checks — capture/restore geometry against a coherent fake DOM where scrolling moves content and not the container, smooth-scroll suppression, missing-anchor tolerance, immunity to wrong height estimates, plus the structural invariants above).

## Instant-open cache for groups + channels (`COMM_MSG_CACHE_MAX`)
- Groups and channels used to paint a "Loading…" placeholder on every open and only show content after the first Firestore snapshot. They now share the 1:1 chat's instant-open trick: `saveCommMsgCache(kind, id, msgs)` / `loadCommMsgCache(kind, id)` / `clearCommMsgCache(kind, id)` in `app-main.js` persist the newest **24** messages to `localStorage` under `nexa_comm_msgs_<uid>_<kind>_<id>` (kind = `"group"` | `"channel"`). System notices (`isSystem`) are never cached (they're re-derived from the live doc).
- **Group:** `selectGroupChat` paints the cache SYNCHRONOUSLY, before its `resolveGroupJoinedAt(...).then(...)` member-doc read. That read is async, so painting inside `loadGroupMessages` (which runs only after it resolves) left the PREVIOUS chat's messages on screen for the whole read — the group looked like it opened wrong first. `loadGroupMessages` now only subscribes; the first snapshot replaces whatever is painted. `renderGroupMessageList` writes the cache (and clears it on an empty list so a deleted-history group doesn't phantom-paint next time).
- **Channel:** `loadChannelPosts` resets `window._nexaChannelPostsCache = null` and sets `_nexaChannelPostsChannelId`, THEN paints the cached posts (or the placeholder), then subscribes. `renderChannelPostsList` writes the cache / clears on empty. Do NOT seed `_nexaChannelPostsCache` from the localStorage paint — the reactions-only fast path compares the first snapshot against it and would short-circuit the real render (the "2nd open shows nothing" bug).
- The live snapshots are authoritative: they replace the painted list wholesale and dedupe by id, so a slightly stale cache is harmless — it only removes the loading flash. Do NOT make the cache the source of truth or skip the listener when a cache exists.

## Admin first-run account creation + password recovery (do NOT regress)
- **The admin panel now offers to CREATE its own account.** Opening `admin.html`
  calls `checkAdminAccountSetup()`, which asks
  `GET /api/admin/account-status`; if the account is missing it shows
  `#setupPanel` (create form) instead of `#loginForm`. Once the account exists
  the setup form never appears again.
- **Creation is server-side and one-shot.** `POST /api/admin/create-account`
  (`nexa-backend/server.js`) uses the Admin SDK to `createUser` for
  `ADMIN_EMAIL` only. The browser CANNOT do this: client-side signup of a new
  email needs Email/Password open to public sign-up, which would let anyone mint
  accounts on this project, and the Admin SDK key must never ship to a browser.
  It requires `ADMIN_SECRET` (the one route that still does — every other admin
  route authorizes on the ID token) and returns 409 once the account exists — so
  it can never reset a password or take over an existing install. It is the ONLY
  admin route without a Bearer check, by necessity (the caller has no account
  yet); keep it limited to creation.
- **A backend outage must fall back to the LOGIN form, never the create form.**
  `checkAdminAccountSetup()` only shows setup on an explicit
  `{exists:false}` response. A thrown fetch, a 500, or an unparseable body all
  land on the login form. Flipping this to "assume missing" would invite a
  stranger to claim the admin identity whenever the backend hiccups.
- **Password recovery exists because the account may already exist.**
  `neuro_stack@outlook.com` is already a Firebase Auth user on `mel-odix`
  (confirmed via the Admin SDK: `getUserByEmail` resolves), so the one-shot
  bootstrap refuses and the operator may still not know the password. The login
  form has a "Forgot password?" link → `handleForgotPassword()` →
  `auth.sendPasswordResetEmail(ADMIN_EMAIL)` (client SDK, no backend, no
  secret). Verified live against the project with `accounts:sendOobCode`.
- Tests: `tests/admin-first-run.test.js` (30) runs the REAL functions in a vm
  with a stubbed DOM/fetch — setup-vs-login branching, the outage fallback, all
  validation, the 409 refusal (no sign-in, no secret stored), and recovery. The
  outage-fallback and one-shot assertions were both verified to fail when the
  guard is removed.

## Admin backend (`server/admin-api.js`)
- The hardened Firestore rules forbid browser-side edit/ban/delete of OTHER users' `users` docs (update is owner-only, delete is `if false`). `admin.html` therefore routes Edit/Ban/Delete through an Express backend using the Firebase Admin SDK: `POST /api/admin/edit-user`, `/api/admin/ban-user`, `/api/admin/delete-user`.
- **Champions/Top-20 message counts come from the backend, NOT the browser.** `admin.html` signs in ANONYMOUSLY, so the `chats` read rule (`from == auth.uid || to == auth.uid`) denies reading other people's messages — a client-side scan can never count them. The old client scan was also removed for cost. So `GET /api/admin/weekly-activity?weekStart=<ms>` (Admin SDK, admin-token-gated) scans `chats` + `status` and returns `{messages, stories, totals}` per uid; `loadWeeklyActivity()` (admin.html) fetches it into `cachedMsgScores`/`cachedStoryScores` before `renderChampions()`. Pure `aggregateWeeklyActivity(chatDocs, statusDocs, weekStart)` (unit-tested) does the counting; `tsMs` tolerates number/Timestamp/string `createdAt`. If the endpoint 404s (not deployed to nexa-backend), the fetch is caught and the list degrades to stories + referrals only. `renderChampions()` ranks ALL users (no `activity > 0` hard filter — that made the list look empty before) by `msgs + stories + referrals`, top 20. `reloadWeeklyStats()` awaits `reloadAnalytics()` so Refresh pulls fresh numbers. **Deploy the backend `server/admin-api.js` to nexa-backend for message counts to appear.**
- **The admin secret is BOOTSTRAP-ONLY; login is email + password.** The panel
  signs in with the admin email and password, and the backend authorizes every
  admin call on the caller's verified Firebase ID token (allowlisted by
  `ADMIN_UIDS`, else `ADMIN_EMAIL`). No shared secret is asked for at login, sent
  with a normal call, or written to `sessionStorage` — so there is nothing to
  leak and nothing to go stale when a restored tab arrives without it. The
  `ADMIN_SECRET` env var still exists but guards exactly ONE thing: the one-shot
  `POST /api/admin/create-account` bootstrap, which by definition cannot require
  a token because the caller has no account yet. That secret is typed on the
  setup form, used for that single request, and not retained.
  `auth.onAuthStateChanged` reveals the dashboard for a restored session purely
  on the identity check (the restored user's email must be `ADMIN_EMAIL`), so a
  normal Nexa account signed in on that browser can never open the panel.
  (`handleLogin` sets `adminManualLogin = true` so the listener doesn't
  double-init/mislabel the manual flow.) Do NOT reintroduce a secret field on the
  login form or a `sessionStorage` copy of it — that was the thing that made a
  restored session fail with "Admin secret not set".
- **Referrals metric = this week's SIGN-UPS with `referredBy`**, not a sum of inviters' `referralCount` (which is LIFETIME and double-counts when the inviter also joined this week). `weeklyReferralsCount = users.filter(u => u.createdAt >= weekStart && u.referredBy).length`. The Champions referral number is lifetime (`referralCount`) and is labelled "(all time)".
- **Backend-unreachable state is VISIBLE.** `loadWeeklyActivity()` writes a warning into `#backendStatus` ("Message counts unavailable — backend not reachable (HTTP 404). Champions are ranked on stories & referrals only.") when the fetch fails, and clears it on success. The `weekly-activity` endpoint is a **GET** (`app.get`) — calling it with POST 404s; that is why the deployed backend shows message counts as unavailable if only edit/ban/delete were deployed.
- Deploy it into the SAME backend the dashboard already uses for push notifications (`BACKEND_URL` = `https://nexa-backend-e6pq.onrender.com`, see dashboard.html). `admin.html` picks the same base via `ADMIN_API_BASE` (localhost:3000 in dev).
- Auth is the verified Firebase ID token: every request must send `Authorization: Bearer <idToken>` for an identity on the backend allowlist (`ADMIN_UIDS`, else `ADMIN_EMAIL`), else 401/403. `adminFetch`/`adminFetchGet` attach it. A `X-Admin-Secret` header is still ACCEPTED and, when present, must match the backend's `ADMIN_SECRET` env var — that keeps older clients working — but `admin.html` no longer sends one, so a missing secret is not an error. Nothing secret lives in the page or in `sessionStorage`.
- Backend env vars: `ADMIN_SECRET`, `ALLOWED_ORIGIN` (CORS), and either `GOOGLE_APPLICATION_CREDENTIALS` (local key file) or `FIREBASE_SERVICE_ACCOUNT` (whole JSON as env var, for Render). ban-user also disables the Firebase Auth account; delete-user removes users + presence docs and the Auth account.
- Run locally: `cd server && npm install && ADMIN_SECRET=... GOOGLE_APPLICATION_CREDENTIALS=./serviceAccountKey.json npm start`.

## Firestore rules + secrets
- `firestore.rules` now exists and is wired into `firebase.json` (`firestore.rules`).
  Deploy with `firebase deploy --only firestore:rules`. Rules allow auth-only
  cross-device reads/writes for users, presence, chats, calls,
  voice_rooms + participants subcollection, voice_invites, status, typing,
  and disappearingSettings.
- `.gitignore` excludes `serviceAccountKey.json` (and variants), `.env`, etc.
  A `serviceAccountKey.json` was previously committed; rotate that key.

## Gotchas
- `firebase.js` and the inline config in `dashboard.html`/`admin.html` duplicate the Firebase config — keep them in sync.
- Firestore security rules must allow the `voice_rooms` / `voice_rooms/{id}/participants` / `voice_invites` / `calls` collections for this to work cross-device.
- `dashboard.html` uses CRLF line endings; preserve them when editing or the whole file shows as changed in git diff. `dashboard.css` ALSO uses CRLF — the `file_editor` tool strips CRLF on save, so after editing either file run the normalize step (`python3 -c "d=open('dashboard.css','rb').read(); d=d.replace(b'\r\n',b'\n').replace(b'\n',b'\r\n'); open('dashboard.css','wb').write(d)"`) or the whole file shows as changed in git diff.
- **Reply quote persistence:** when replying to a message, `extras.replySnapshot`
  (`{id, from, fromName, text, hasImage, hasVideo, hasAudio}`) is stored on the
  outgoing message at SEND time, in addition to `extras.replyTo` (the id). The
  render side (`createBubble`) prefers `msg.replySnapshot` and only falls back to
  `allMessages.find(m => m.id === msg.replyTo)` for legacy replies with no
  snapshot. The snapshot is what makes the quote render on the recipient's side
  and after a reload — without it the quote vanished because the original message
  wasn't guaranteed to be in the locally-loaded `allMessages` (race between the
  two onSnapshot listeners, or recipient loading the reply before the original).
  Keep the snapshot self-contained; do NOT store only an id.
- **Reply preview is clickable (jump-to-original):** the `.reply-quote` in
  `buildMessage` (1:1) and `buildGroupMessage` (groups) carries
  `reply-quote-clickable` + `data-reply-to` and an inline
  `onclick="scrollToMsg('<id>')"` / `onclick="scrollToGroupMsg('<id>')"`. The id is
  sanitized with `String(id).replace(/[^A-Za-z0-9_-]/g,"")` before interpolation
  (it's inside an inline handler, so a crafted doc id must not break out).
  `flashMsgEl(el)` does the shared scroll-to-centre + cyan flash. 1:1 paging is
  handled inside `scrollToMsg` (pages older chunks until it renders); groups
  render all loaded history, so `scrollToGroupMsg` is a straight lookup. Keep the
  quote clickable — do NOT revert to a plain non-interactive div.
- **Disappearing messages run on WhatsApp's rule: the countdown is anchored on
  the SEND time (`createdAt`), NOT on read.** `msgDisappearAt(msg, msLimit)` =
  `createdAt + msLimit` (Firestore `Timestamp.createdAt` handled via
  `toMillis()`); `isMsgExpired` compares against `Date.now()`. A message the
  recipient never opens STILL disappears after the duration — do NOT re-anchor on
  `readAt` (that "after reading" behaviour was the old, wrong model: it let a
  message linger until the peer opened the chat). Option set is WhatsApp's Off /
  24h / 7d / 90d; `parseDisappearingMs` still parses legacy `5m`/`1h`/`12h` so a
  saved setting keeps working, but the picker no longer offers them.
- **Only NEW messages are affected — enabling a timer never nukes history.**
  `disappearingSettingsSince[key]` (mirrored from the settings doc's `updatedAt`,
  set to `Date.now()` on change) marks when the timer was turned on. In
  `renderMessageList`, any message whose `createdAt` is BEFORE `since` is kept
  unconditionally; only messages sent after are subject to `isMsgExpired`.
  WhatsApp has the same "existing messages are unaffected" rule. A legacy
  settings doc with no `updatedAt` is treated as "on from now" (first sighting)
  so it can't retroactively delete everything.
- **Both sides' expired docs are purged.** The filter pushes every expired
  non-`temp_` id (own AND the peer's) to `expiredDocIds`, because the `chats`
  delete rule now allows EITHER party (`isParty(resource.data)`). WhatsApp
  removes the message from both devices; with the old sender-only rule the peer's
  copy stayed and reappeared. Keep the `temp_` guard — an optimistic temp
  message has no Firestore doc to delete.
- **`startDisappearSweep()`** (30s `setInterval`, started at boot after
  `setupHeartbeat()`) re-renders only when a message in the open 1:1 chat has
  actually elapsed, so bubbles vanish while the chat sits idle instead of
  lingering until the next open. It no-ops when the timer is Off or the mode
  isn't `direct`, and is idempotent (single `disappearSweepInterval`).
- **`window.*` exposure (critical for presence + voice room):** `dashboard.html`
  declares `db`, `auth`, `currentUser`, `allUsersData`, `userPresenceCache`,
  `isUserOnline` with top-level `const`/`let`/`function`. In a browser these do
  NOT become `window` properties (only `var` does). `nexa-voice-room.js` is a
  separate `<script>` and can ONLY reach these via `window.*`, and
  `startSharedPresenceListener()`/`startLeaderboardListeners()` guard on
  `if (!window.db) return;`. Without explicit exposure both presence listeners
  silently no-op (no online dots / last seen) and the voice room invite can't
  see who's online. The fix lives right after `const db = firebase.firestore();`:
  `window.db = db; window.auth = auth;` plus an `Object.defineProperties(window,
  {...})` block with live getters for the reassigned caches (`allUsersData` is
  reassigned on every users snapshot, so a one-time assignment would freeze a
  stale reference — getters are required). Do NOT remove this block.
- **NEVER put `isUserOnline` in the `Object.defineProperties` block (app-breaking).**
  `isUserOnline` is a top-level `function` declaration, which already creates a
  NON-configurable property on `window` via hoisting. `Object.defineProperties`
  is atomic, so trying to redefine it throws
  `TypeError: Cannot redefine property: isUserOnline`. That uncaught throw
  halts the ENTIRE inline init script before `auth.onAuthStateChanged` is
  registered → the dashboard never redirects to login when signed out and never
  initializes when signed in → app stuck on "Loading…" / "Loading users…"
  forever. `isUserOnline` is already reachable as `window.isUserOnline` (the
  voice room reads it via `typeof window.isUserOnline === 'function'`); it does
  not need a getter. Only `let`-backed caches (`currentUser`, `allUsersData`,
  `userPresenceCache`) go in the defineProperties block, and each getter must be
  TDZ-safe (`try { return x; } catch (_) { return <default>; }`) so an early
  read before the `let` executes can't throw a Temporal Dead Zone error and halt
  init the same way.
- **`window.db.fieldValue`** is set to `firebase.firestore.FieldValue` so the
  voice room module (which only has `window.db`) can use `arrayUnion` for the
  invite-only `invitedUids` grant. Keep it exposed.
- **WhatsApp-style "chat yourself":** `renderUsers()` prepends a synthetic
  self-contact (uid === currentUser.uid) pinned at the top of the chat list
  (`.user-item.self-chat-item`). `isSelfChat()` = `selectedUser.uid ===
  currentUser.uid`. `loadMessages()` uses a SINGLE listener (from==me &&
  to==me) for self-chat — the normal A/B split would run two identical queries
  and double-render. `sendMessage()` skips the push notification and marks the
  message `read: true` immediately. `listenIncoming()` and `loadUnreadCounts()`
  both skip messages where `from === currentUser.uid` (don't toast/notify
  yourself, don't count as unread). `selectChat()` skips `listenPresence()` +
  `listenTyping()` for self-chat (no presence/typing for yourself). Call
  buttons (`openVoiceCall`/`openCallModal`) are blocked for self-chat. Long-
  press delete on the self-contact row is disabled (you can still delete
  individual messages inside). `getChatKey(uid, uid)` returns the single uid
  (sorted join), so disappearing-settings works for self-chat too.

## A text story's background fills the WHOLE screen (do NOT regress)
- **The colour you pick is the canvas, not a card.** The viewer used to paint the
  chosen preset ONLY onto the 9:16 `.story-viewer-frame` sitting inside the
  padded `.story-viewer-content`, so everything outside that frame — the 80px
  top / 120px bottom padding plus the side gutters of the 420px column — showed
  the blue backdrop. Measured at 390x844: the theme covered **70.8%** of the
  screen and the rest was `#166FE5`. That is the "just part or middle of it, the
  other part showing blue" report.
- **`renderStorySlide()` resolves the theme ONCE, up front**, as
  `textTheme = (story.type === "text" && story.bg) ? storyBgPreset(story.bg) : null`,
  then: adds `story-themed` to `#storyViewerOverlay`, `is-text-story` to
  `#storyViewerMain` and to `#storyViewerContent`, and paints
  `#storyViewerBg` with `textTheme.css` instead of the
  `linear-gradient(var(--primary), var(--primary-dk))` wash. Because the
  full-bleed backdrop is the only layer painted, there is no seam where the
  column would end.
- **The gating is `story-themed`, set ONLY for text stories that carry a `bg`.**
  Photo/video/music stories and LEGACY text stories with no `bg` keep the old
  letterboxed 9:16 frame and the old blue — do not "simplify" this by theming
  every text story, or pre-existing stories change appearance.
- **CSS block** (dashboard.css, next to `.story-text-slide.ink-dark`):
  `.story-viewer-overlay.story-themed .story-viewer-main { max-width: none }`
  (lifts the 420px cap), `.story-viewer-overlay.story-themed
  .story-viewer-content.is-text-story { padding: 0 }` (drops the letterbox),
  and `.story-viewer-content.is-text-story .story-viewer-frame { height:100%;
  width:100%; max-width:none; aspect-ratio:auto; border-radius:0 }` (the frame
  becomes the screen). `story-themed` on the overlay also pins
  `.story-viewer-bg { z-index: 0 }` so the colour sits under the chrome.
- **The COMPOSER already did this** — `sizeStoryFrame()` sizes the frame to the
  whole stage when `storyBgActive()`, and `.status-preview-wrap.is-text-story`
  goes edge to edge. So before the fix the editor preview was full-bleed and the
  POSTED story was letterboxed: you saw one thing and got another. Both are now
  full-bleed (verified 100% in each).
- **`reshareStory()` carries `bg` forward.** It copies `text`/`sticker`/
  `promptId`/`questionId`, and without `bg` a reshared text story lost its colour
  and fell back to blue. Keep it in the copied-fields list.
- Verified with real pixels: screenshots at 390x844 for rose / midnight / sand
  decoded and sampled — all four corners + centre carry the preset endpoints,
  and **0 of 20,678 sampled pixels per theme** matched the old blue wash.
  Locked by `tests/story-text-bg.test.js`, which runs the REAL
  `renderStorySlide` theme block and the REAL `storyBgPreset` in a VM against
  text-with-bg / text-no-bg / text-unknown-bg / photo / music shapes.

## Stories gotchas (dashboard.html, "STORIES / STATUS" + story viewer)
- **Add Yours composer z-index (the "Add Yours button does nothing" bug):**
  `#addYoursModalOverlay` uses class `status-modal-overlay` (z-index 8000) but
  is opened FROM the story viewer overlay (`.story-viewer-overlay`, z-index
  9000). Without an override the composer opens BEHIND the story viewer and is
  invisible, so tapping "Add Yours" appears to do nothing. The override
  `#addYoursModalOverlay { z-index: 9500; }` (above the story viewer) is the
  fix — do NOT remove it. The prompt-responses viewer uses
  `notif-settings-overlay` (z-index 9500) and is already above the viewer.
- **Pause the story when a sticker action opens a modal:** the story auto-
  advances on a timer (`startStoryAnimation`). `openAddYoursComposer()`,
  `openPromptResponsesModal()`, and `answerStoryQuestion()` must call
  `pauseStoryPlayback()` so the story doesn't advance behind the modal and
  dismiss it. Do NOT remove those pause calls.
- **`handleStoryContentClick` exclusion list:** a tap on `#storyViewerContent`
  toggles pause UNLESS the target is inside one of the excluded selectors
  (`#storyViewerActions`, `#storyViewerHeader`, `#storyStatsBar`,
  `.story-sticker-overlay`, `.addyours-sticker`, `.prompt-story-overlay`,
  `.addyours-cta-btn`, `.addyours-viewall-btn`). When adding a new tappable
  element inside a story slide, add its class here or the tap will toggle
  pause instead of firing the element's own handler.
- **Reshare carries the sticker chain:** `reshareStory()` copies `sticker`,
  `promptId`, `promptText`, `questionId`, `questionText` onto the reshared
  doc so a reshared "Add Yours" / "Ask a Question" story keeps the same
  prompt viewers can tap into (WhatsApp-style). Don't drop these fields on
  reshare or the chain breaks.
- **Chat Info contact header:** `#infoPanel` (Chat Info, opened from the chat
  header ℹ button) now starts with a contact profile header
  (`.info-contact`: avatar + name + presence + 24h note) rendered by
  `renderInfoContact()` (called from `openChatInfo()`). The avatar opens the
  full-pic viewer with `returnTo='chatinfo'` so `profilePicGoBack()` returns
  to the Chat Info panel. The 24h note reuses `fetchUserNote(uid)`.

## Call engine gotchas (dashboard.html, ~line 4034 "VOICE & VIDEO CALLING ENGINE")
- Voice calls play remote audio through `<audio id="remoteAudio" autoplay playsinline>` (NOT `#remoteVideo`, which is `display:none` during voice calls). Video calls use `<video id="remoteVideo">`.
- `setupCallStreamHandlers()` routes to the correct element based on `callType`.
- Speaker toggle (`toggleCallSpeaker`) must mute/unmute BOTH `#remoteVideo` and `#remoteAudio`.
- `callLogged` flag + `logCallOnce()` guard against double call-log entries (endCall, mediaCall.on('close'), and listenCallStatus all try to log).
- `callStatusUnsub` holds the Firestore onSnapshot unsub for the calls/{id} doc and is cleared in `cleanupCall()`.
- `answerCall()` uses a one-time `nexaPeer.on('call')` handler with an `answered` flag (PeerJS may not expose `.off`, so the flag is the real guard) to handle the race where the PeerJS call arrives after writing "answered" to Firestore.
- **TURN relays are REQUIRED for cross-network calls.** `NEXA_ICE_SERVERS` includes OpenRelay TURN entries (metered.ca, public test creds `openrelayproject`). STUN-only ICE cannot traverse symmetric NAT/CGNAT (mobile carriers, hotel WiFi, most ISP routers) — calls "connect" at the signaling level but no media flows → one-way/no audio. Replace the public OpenRelay creds with your own Metered/Twilio TURN for production (the public relay is rate-limited).
- **`setupCallStreamHandlers()` must run BEFORE `mediaCall.answer()`.** PeerJS can fire `stream` synchronously during `answer()`; wiring handlers after means remote video/audio fires into zero listeners → "can hear but can't see" (video) / one-way audio. The handler attaches `mediaCall.on('stream')`, a polled `peerConnection.ontrack` fallback (peerConnection may not exist immediately — polls every 200ms up to 10×), and `oniceconnectionstatechange` (auto `restartIce()` on `failed`). Voice calls route audio to `#remoteCallAudio`; video calls also pipe the stream to `#remoteVideo` (muted, audio comes from `#remoteCallAudio` to avoid echo).
- **User profile modal:** clicking the chat header avatar calls `openUserProfile()` which opens `#userProfileModal` (NOT just a toast). Shows avatar (click to zoom via `openProfilePic`), name, presence status from `userPresenceCache`, bio/username, and the user's **24h profile note** (fetched via `fetchUserNote`). Action buttons: Message / Voice / Video. `closeUserProfile()` closes both via no-arg and event-based overloads. Avatar is 72px (down from 92px) and the close button is a **← back button** top-left (`.user-profile-back`), not ✕.
- **Full profile pic viewer (`#profilePicModal`):** tapping the avatar in `#userProfileModal` calls `openProfilePic(src, 'profile')`, opening a WhatsApp-style full-pic viewer with a **normal-sized** image (`max-width: min(380px,86vw)`, `max-height: 70vh`, `object-fit: contain` — NOT the old oversized natural-size render) and its own **← back button** (`.profile-pic-back` → `profilePicGoBack()`) that returns to the contact profile modal when opened from there. `#profilePicModal` sits above `#userProfileModal` (z-index 10100 vs 10000).
- **Profile Notes (24h):** `profile_notes/{uid}` Firestore collection. The Profile/Settings tab has a note editor (`#profileNoteInput`, `saveProfileNote()`, `loadProfileNote()` with onSnapshot). Notes auto-expire after 24h (enforced on read in `fetchUserNote`/`loadProfileNote` by checking `createdAt`). `openUserProfile()` calls `fetchUserNote(uid)` to display the other user's active note in `#userProfileNote`. Firestore rules: auth-only read; owner-only write/delete.
- **"Add Yours" stories (WhatsApp-style prompt sticker):** a story type `type:"prompt"` with `promptId` + `promptText`. Created via the ➕ tab in the story composer (`switchStatusTab('addyours')` → `shareStatus` builds a prompt doc). When viewing a prompt story, `renderStorySlide` renders a prompt card with an "Add Yours" CTA button + "View all N responses" link. Tapping "Add Yours" opens `#addYoursModalOverlay` composer (`openAddYoursComposer`) where the viewer posts an image/video/text response — saved as a normal `status` doc carrying the same `promptId`/`promptText`. Response stories render a tappable `.addyours-sticker`; tapping it reopens the composer seeded with the SAME prompt (WhatsApp reshare chain — viewer posts their own), and a small `.addyours-sticker-viewall` link opens `openPromptResponsesModal(promptId)` to browse all responses (gathered client-side from `userStatuses` since the status onSnapshot already loads all docs). No extra Firestore collection needed — the `promptId` field on `status` docs is the link key.
- **WhatsApp-style sticker ON a photo (the correct model):** stickers are NOT posted on their own — you pick a photo/video/text in the story composer, then tap the **😀 sticker toolbar button** (top-right of the preview, `.sticker-tool-btn`) which opens a `.sticker-tray` popup with "Add Yours" / "Ask a Question". `attachStorySticker('addYours'|'question')` requires content first (it toasts "Pick a photo first" otherwise) and stores `pendingStorySticker = {type, text, id}`. The sticker renders **ON the preview image** as a `.ws-sticker-card` (`.sticker-on-image` overlay, removable). `shareStatus` saves it as `statusData.sticker = {type, text, id}` (and, for backward-compat, also writes `promptId`/`promptText` for addYours or `questionId`/`questionText` for question); the story stays a normal image/video/text story with a URL. In the viewer, `renderStorySlide` renders the SAME `.ws-sticker-card` as a `.story-sticker-overlay` riding on the image (bottom-center); tapping it: addYours → `openAddYoursComposer(sticker.id, sticker.text)` (viewer posts own photo w/ same prompt); question → `answerStoryQuestion(story)`. `refreshStickerToolButton()` enables/disables the sticker button based on whether content exists; it's called from `switchStatusTab`/`previewStatusImage`/`previewStatusVideo`/`updateStoryStickerPreview` (textarea oninput). `handleStoryContentClick` ignores `.story-sticker-overlay`/`.addyours-sticker` so taps don't toggle pause; `handleStatusOverlayClick` closes the tray when clicking outside. Legacy standalone `type:"prompt"`/`type:"question"` imageless stories still render. **Don't re-add standalone ➕/❓ tabs that post the sticker alone** — that's the bug the user reported ("only the sticker posts on its own nothing else").
- **"Ask a Question" stories:** a story type `type:"question"` with `questionId` + `questionText`. The WhatsApp-correct path is to attach a question STICKER to a photo (see above). Legacy standalone question stories (imageless) still render as a purple question overlay with a "💬 Type your answer" CTA; `answerStoryQuestion(story)` prompts the viewer and sends the answer to the asker as a `chats` doc carrying `storyReplyId`/`storyReplyUid` (renders via the existing story-reply preview card) + `storyQuestionId`/`storyQuestionText`/`storyQuestionAnswer`. `answerStoryQuestion` reads the question text from `story.sticker.text` first, falling back to `story.questionText`/`story.text`.



## Push notifications — ONE notification per message (firebase-messaging-sw.js + dashboard.html)
- **Every `chats` message is pushed by the SENDER** via `notifyPeerOfMessage(msg)`
  (see "Push architecture" below). The backend listener still exists as a
  fallback but SKIPS any doc carrying `messageId`, so there is no duplicate.
  Reactions and calls call `/api/send-notification` directly (they are not
  `chats` docs). **Group messages, channel posts and stories push via the bulk
  endpoint** — see the next bullet.

- **THE BACKEND MUST SEND DATA-ONLY (`nexa-backend/server.js`, `buildFCMPayload`).** A top-level `notification` (or `webpush.notification`) payload is a DISPLAY_NOTIFICATION: the FCM SDK's own `push` listener auto-calls `showNotification` **in addition to** the SW's custom push handler → **TWO notifications per message**. Emulator/sim-verified with the real `firebase-messaging-compat@10.7.1`: a notification payload = 2 `showNotification` calls, data-only = 1. Do NOT re-add `notification`/`webpush.notification` to the backend payload. It also runs on iOS (APNs `aps.alert`) and native Android — `notification` breaks the "SW owns the notification" design there too.
- **The backend's data `tag` must stay EMPTY for messages** — only calls get the fixed `nexa-incoming-call`. A hardcoded per-message tag (e.g. `nexa-push-<Date.now()>`) defeats the SW's stable tag, so the same message delivered to several of a user's tokens stacks instead of collapsing.
- The receiver's service worker (`firebase-messaging-sw.js`) registers ONLY the native `push` event listener and calls `showNotification` exactly once. It also early-returns on any `payload.notification` (defense-in-depth against a foreign sender). Do NOT re-add `messaging.onBackgroundMessage(...)` — it wraps the same push event and produces a 2nd notification for the same message (the "2-3 notifications per message" bug).
- Notifications use a **stable `tag`** derived from `data.messageId` (`nexa-msg-<messageId>`), so if the backend delivers the same message to several of the user's FCM tokens, the OS collapses them into a single notification instead of stacking.
- **Android APK caveat:** the APK (`SFWebSolution/nexa-andriod`) is a native WebView shell with NO Firebase/FCM code. Android WebView does not support the Web Push/Push API at all, so **web push cannot work in the APK** (closed, background, or even open) — it only works in the browser/PWA. Fixing it requires native `firebase-messaging` + a `FirebaseMessagingService` + `google-services.json` in that repo, not a web change.
- `sendPushNotification(title, body, target, extraData)` generates `notifId` and sends it as `data.messageId` to the backend; pass `extraData.messageId` to reuse an existing id. Calls use the fixed tag `nexa-incoming-call`.
- Foreground handler (`messaging.onMessage` in `initFCM`) shows an in-app toast always, but shows a SYSTEM notification only when the relevant chat is NOT already open & focused (`sameChatOpen` guard on `selectedUser.uid` + `visibilityState` + `document.hasFocus()`), avoiding toast+system duplicates while reading. It reuses the same stable `tag` as the SW.

## Push coverage (what actually notifies)
- **1:1 message** (text / photo / video / voice note / poll) — sender pushes.
- **Connection request / acceptance** — `sendConnectRequest` pushes
  `"<name> sent you a connection request"` to the recipient (single target,
  `{isConnect:true, connectType:'request'}`); `acceptConnectRequest` pushes
  `"<name> accepted your connection request"` back to the requester
  (`connectType:'accepted'`). Category `connections`. Without this a request only
  surfaced when the user happened to open the app and notice the Connect dot.
- **Added to a group** — `submitCreateGroup` (the non-owner members) and
  `submitAddMembersToGroup` (the just-added uids) bulk-push
  `"👥 <group>" / "<name> added you to the group"` (`{isGroup:true, groupAdded:true}`).
  Capture the added uids BEFORE `closeAddMemberModal()`.
- **Reaction** on your message — `/api/send-notification` (`reactions` category).
- **Incoming voice / video call** — `/api/send-notification` (`calls` category).
- **Group message** — `sendGroupMessageWithExtras` pushes to the other
  `selectedGroup.memberUids` via **`POST /api/send-notification-bulk`**
  (`{targetUids:[...]}`), category `groups`.
- **Group @mention** — a targeted `"🔔 <sender> mentioned you"` push to just the
  tagged uids, ON TOP of the group push (WhatsApp surfaces mentions distinctly).
- **Group @all** — `@all` (everyone) is expanded at SEND time (`sendGroupMessage`
  sets `extras.mentionAll=true` + `mentions` = every member) so it works for every
  member, no admin gate. It sends **ONE** combined push `"🔔 <sender> mentioned @all"`
  to all members and **SKIPS** the plain group push, so nobody is double-pinged.
  The `@all` token also highlights as "you were mentioned" for everyone
  (`renderMentionText(text, mentions, mentionAll)`).
- **Channel admin reply** — the ONLY channel notification. When an admin
  replies to a comment, the comment's author is notified directly
  (`prepareChannelCommentReply` carries `authorUid`). A normal channel post
  notifies NOBODY — do not re-add a subscriber fan-out to
  `sendChannelPostWithExtras`.
- **Story post** — `shareStatus` pushes to accepted connections only (only they
  can see stories), taken from `myConnections` — bulk, category `stories`.
- **Story reply / question answer, group invite, channel invite, forward to a
  1:1 contact** — all `chats` docs; each stamps a `messageId` and pushes from
  the sender, same as a normal message.
- **Not notified:** nothing else. There is no push for profile changes, etc.
- `sendPushNotification(title, body, targetUid, extraData)` takes EITHER a
  single `targetUid` OR `extraData.recipientUids` (bulk). Category gates:
  `messages` (default), `groups`, `stories`, `calls`, `reactions`, `connections`.
  The `recipientUids` key is stripped from the FCM `data` before sending.
- Notification-history icons come from `notifIconForData(title, data)` (flags
  FIRST — `groupAdded`/`isConnect`/`isMention`/`mentionAll`/`isStory`/`isGroup` —
  because connect/mention push titles are often just the sender's NAME, which the
  title heuristic can't classify), falling back to `notifHistoryIconFor(title)`.
- The bulk endpoint keeps a **5-minute per-uid token cache** (invalidated on
  `save-token`) so a fan-out is not one Firestore read per recipient; it caps at
  500 uids. Recipients always exclude the sender.

## Push architecture (web + APK) — CLIENT-TRIGGERED (listener OFF by default)
- **The backend's global `chats` auto-push listener is DISABLED by default**
  (`nexa-backend` `server.js`; re-enable with `ENABLE_CHATS_PUSH_LISTENER=true`).
  Every 1:1 path pushes from the sender, so it is redundant — and it was the
  single biggest Firestore READ source (an unbounded `chats.where(read==false)`
  live query re-evaluated on every message change). Do not turn it back on
  without a reason; it re-introduces both the duplicate-notification risk and
  the read load.
- **Every 1:1 send pushes from the SENDER.** `notifyPeerOfMessage(msg)`
  (`app-main.js`, right after `sendPushNotification`) POSTs the notification to
  the backend for text, media, voice note and poll sends. This is deliberate:
  it works even when the backend's Firestore listener is asleep (the HTTP call
  also WAKES a slept Render instance) and it costs **zero Firestore writes**, so
  notifications survive hitting the free-tier write limit. Do NOT remove these
  calls or you re-break push whenever the listener is down.
- **`baseMsg()` stamps a stable `messageId`** (`"m_"+Date.now()+"_"+random`) on
  every 1:1 message. It is what lets the two paths coexist without duplicates.
- **The backend listener is a FALLBACK.** `SFWebSolution/nexa-backend`
  (`server.js`, Render `https://nexa-backend-e6pq.onrender.com`) runs
  `startAutoPushListener()` — a Firestore `chats.where("read","==",false)`
  listener that pushes any newly-added unread doc. It now **skips docs that
  carry a `messageId`** (the sender already pushed those), so the listener only
  covers legacy/other writers; that skip also saves the `_pushed` write. The
  listener writes `_pushed:true` on docs IT sends — never write `_pushed`
  from the web client.
- **Keep-alive:** `server.js` self-pings `/api/health` every 10 min via
  `RENDER_EXTERNAL_URL`/`SELF_URL` so a free Render instance doesn't spin down
  and kill the listener.
- **`sendPushNotification()` is also used for reactions and calls** (unchanged).
  It honours `notificationSettings` and strips the body when
  `hideNotifPreviewOn()`.
- **Native APK (`SFWebSolution/nexa-andriod`) token registration:** the WebView
  shell exposes `window.NexaAndroid.setUser(uid,name)`; the web calls
  `notifyNativeUser(uid)` on sign-in, which makes `MainActivity.registerFcmToken()`
  POST `{uid,token}` to `/api/save-token`. `registerFcmToken()` MUST always POST
  — do NOT re-add a `token.equals(saved) return` guard. A token can be
  rotated/invalidated server-side (the backend prunes
  `registration-token-not-registered` tokens on every send) or the user doc can
  be replaced while the device keeps the SAME token value; the guard then skipped
  the POST forever and the device silently stopped receiving pushes.
  `/api/save-token` is idempotent (`fcmTokens` uses `arrayUnion`), so re-posting
  on every launch is safe. `google-services.json` is a CI secret
  (`GOOGLE_SERVICES_JSON_B64`); the build applies the Google Services plugin only
  when that file exists. Pushing to `main` triggers `build-apk.yml` → a fresh
  `latest` release APK. **Native push fixes require a rebuild + reinstall** — a
  web deploy alone does not change the APK.
- **Diagnostics (added because "no notifications" needed to be observable):**
  `save-token` also accepts `platform`/`ua` and the backend records them per
  token in `users/{uid}.fcmTokenInfo`. `GET /api/push-diagnostics?uid=<uid>`
  returns sanitized token previews + when/where each registered (never full
  tokens). `POST /api/test-push {uid}` pushes to a uid's own devices — backs the
  **Settings → Notifications → "Send a test notification"** row. Use them to tell
  "this device never registered" apart from "registered but not delivering";
  a uid with several tokens is normal (one per browser profile / install).
  The backend prunes `messaging/third-party-auth-error` tokens too (an invalid
  or rotated web-push VAPID key makes that token permanently undeliverable).
- **Debugging "push not working":** `GET /api/health` → `{"firebase":true}`
  confirms Admin SDK; `POST /api/send-notification {targetUid,title,body}`
  returns `successCount/failureCount` (`failureCount:1` with a dummy token is
  expected). Then check `users/{uid}.fcmTokens` — if empty, the device never
  registered (the bug above); if present, check the notification permission
  (`POST_NOTIFICATIONS`) and the native channel. For the APK, `adb logcat -s
  NexaFCM` shows `save-token HTTP 200` when registration lands.

## Notification importance tiers — high / normal / low (do NOT regress)
- **A push event has a TIER, and the tier decides whether the phone buzzes.**
  Everything is still recorded in Notification History; the tier only gates the
  OS notification. Ambient activity (views, follows, broadcast fan-out) should
  wait for the user instead of interrupting them.
- `nexa-notif-tier.js` is the ONE classifier, loaded by BOTH `dashboard.html`
  (classic script, `window.nexaNotifTier`) and the service worker via
  `importScripts` (`self.NexaNotifTier`). It exposes `nexaNotifTier(event)`,
  `nexaNotifShouldPush(tier, prefs)`, `nexaNotifTierPrefs(settings)` and the
  `TIERS`/`DEFAULTS` maps (also mirrored as flat globals for the classic
  script). There is no `nexaNotifDefaultPrefs` — use `DEFAULTS` or
  `nexaNotifTierPrefs({})`. Do NOT
  duplicate the mapping anywhere — page and worker disagreeing about what is
  important is the bug this module exists to prevent.
- Defaults: **high** = 1:1 message, group message, group @mention/@all,
  connection request/accept, call. **normal** = group-added, story post,
  reaction, video like, channel admin reply. **low** = follow, view, and any
  other ambient signal (no OS notification by default).
- **Calls always ring**, regardless of tier or preference — that exemption lives
  in the worker and in `buildFCMPayload`'s Android branch, not in the classifier.
- `app-main.js` stamps the tier onto the payload at SEND time (`buildFCMPayload`
  forwards `data.tier`), so the receiver never has to guess.
- **The worker must not read `localStorage` — it doesn't have any.** The page
  mirrors `nexa_notif_tiers` into **Cache Storage** (`caches.open('nexa-notif-prefs')`,
  key `/__nexa_tier_prefs`) from `persistNotifTierPrefs()`, and
  `nexaReadTierPrefs()` in the SW reads it back. Cache rather than a postMessage
  round-trip because a push often arrives long after the page was closed.
- **`waitUntil()` must be registered SYNCHRONOUSLY in the push listener.** The
  preference read is async, so the listener hands the whole job to
  `nexaHandlePush(event)` (`event.waitUntil(nexaHandlePush(event))`) instead of
  awaiting first — awaiting inside the listener lets the browser finish the
  event and tear the worker down mid-notification.
- **History is logged BEFORE and independently of the tier gate.** A muted event
  must still appear in Notification History; gating `nexaLogPush` behind
  `showOs` would turn a low-priority event into no event at all.
- `tests/notification-tiers.test.js` **executes the real `nexaHandlePush()`**
  against stubs (shown vs logged), so the tier logic is behaviour-tested, not
  just regex-matched. When stubbing a worker, make `self === globalThis` — that
  identity is what makes `self.NexaNotifTier` resolve.
- Backend (`nexa-backend/server.js`, `buildFCMPayload`): `recipientUid` is
  re-asserted AFTER the `...safeData` spread so a caller cannot re-point
  attribution, and a `tier:"low"` payload omits the `android.notification`
  block (the data message still ships, so the app records it silently).

## Moments are never delivered as videos (do NOT regress)

Moments photos and videos live in the **same `videos` collection**, discriminated
by `kind` (`'photo'` | `'video'`). They are served by **two different feeds with
two different host elements** (`nexaMomentsRoot` vs `nexaVideosRoot`). So a post
id alone is ambiguous — anything that routes a post MUST carry the kind.

- **Notification targets are `{type:'post', id, kind}`**, NOT `{type:'video', id}`.
  `nexa-videos.js` builds them with `kind: postKindOf(id)` at all five sites
  (`notifyVideoAuthor`, comment, comment-like, mention, reply). Push flags also
  carry `postKind` so `notifTargetForData` can recover it from a raw FCM payload.
- **`notifTargetForData`** returns `{type:'post', id, kind}` for any post event
  (`notifIsPhotoPost(data)` checks `postKind`/`kind`/`isMoment`). A bare
  `{type:'video'}` is still accepted by the router for legacy rows only.
- **`nexaOpenNotifTarget`** branches on `kind`: photo → `openHomeMoments()` +
  `NexaVideos.openFocus(id, {kind:'photo', hostId:'nexaMomentsRoot'})`; video →
  `openHomeVideos()` + `openFocus(id)`. The bug it fixes: a Moment's tap opened
  the VIDEO feed, where that id is not in the query, so the tap looked dead —
  "I tap a Moment and it carries me to video".
- **Deep links carry the kind**: `notifClickAction` emits
  `?video=<id>&kind=photo`, `checkVideoUrlParam()` honours `kind=photo`, and
  `watch.html` forwards it (`continueUrl()` → `&kind=photo`, `loginUrl()` →
  `&t=photo`) so the kind survives sign-in.
- **`watch.html` renders a photo card, not a `<video>`.** It used to paint the
  Moment's JPEG as a video poster behind a play button that loaded the image into
  a `<video>` element — a broken player for something that is not video. `isPhoto`
  (from `?t=photo`) short-circuits to `.wstage-photo` + `.wphoto`
  (`object-fit: contain`, shown whole, no play button, no view count).
- **Wording follows the kind**: "liked your Moment" / "shared your Moment" for
  photos, "...your video" for videos.
- **History filter chips** include `moment` (`nhKindFor` returns `'moment'` for
  photo posts, `'video'` for video posts) so the two are separable in the sheet.
- Note `fcmTokenInfo`/push routing is unaffected — the kind is a payload field
  only. Nothing about delivery changed, only which feed a tap lands in.
- Guard rail: `tests/moment-not-video.test.js` (38 assertions) executes the real
  `notifTargetForData`, `nexaOpenNotifTarget`, `notifClickAction` and `nhKindFor`
  and asserts a Moment never reaches the video feed. Reverting the router makes it
  fail with `openVideos focus:p1:video`.

## Notification History (app-main.js + dashboard.html/dashboard.css)
- **LOCAL, not Firestore.** Stored per-user per-device in `localStorage` under
  `nexa_notif_history_<uid>` (`_nhKey`/`_nhLoad`/`_nhSave`) as
  `{items:[], lastViewedAt, updatedAt}`, capped at `NEXA_NOTIF_HISTORY_MAX`=50.
  The old `notifHistory/{uid}` doc cost ONE READ + ONE WRITE per notification —
  do NOT move it back to Firestore. Consequence: history is per-device.
- Entry lives ONLY in **Settings** (row uses `.notif-item-count` badge `#notifHistoryCount` + `openNotificationHistory()`), NOT in Profile — do NOT re-add a Profile button.
- **Badge shows UNREAD count**, not total: `updateNotificationHistoryBadge()` filters `items` by `at > lastViewedAt`; docs written before `lastViewedAt` existed default the view time to 0, so pre-existing history reads as unread until first viewed.
- **Opening the history STAMPS `lastViewedAt: Date.now()`** and then refreshes the badge, so viewing clears the unread badge. `renderSettingsTab()` calls `updateNotificationHistoryBadge()`; `renderProfileTab()` must NOT.
- **Clear history** = `clearNotificationHistory(btn)` (two-step confirm: first tap arms "Sure?", second tap wipes). Writes `{items: [], lastViewedAt: now}` with merge, swaps the list to the `nhEmptyStateHtml()` empty state, refreshes badge. Clear button lives in the modal header (`.nh-clear-btn`).
- Retains the existing `.nh-item` list rendering (icon/title/body/`relTime(at)`) and `closeNotificationHistory()`.
- Remember: `dashboard.html`/`dashboard.css` are CRLF — preserve after editing.

## Voice Room gotchas (nexa-voice-room.js)
- Stable peer id per user: `peerIdFor(uid)` returns `nexa_vr_<sanitized uid>`. Keep this consistent across all clients.
- **PeerJS answer-before-handlers race (the #1 "can't hear each other" bug):**
  in `peer.on('call')`, `attachCallHandlers()` MUST be called BEFORE `call.answer()`.
  PeerJS can emit the `stream` event (carrying the caller's remote audio) synchronously
  during/immediately after `answer()`. If `call.on('stream', ...)` is wired AFTER
  `answer()` (the old order), the event fires into zero listeners and the answerer
  never plays the caller's audio → asymmetric "B can't hear A". Same fix applies to
  the 1:1 call engine in `dashboard.html`: `setupCallStreamHandlers(mediaCall)` must
  run before `mediaCall.answer()` in BOTH the global `nexaPeer.on('call')` handler AND
  `answerCall()` (incl. the one-time `oneTimeCallHandler`).
- **Mesh double-call guard:** in a 2-way mesh, both an outgoing and an incoming
  MediaConnection can exist for the same peer and share one `peerCalls` slot + one
  `audio_<peerId>` element. `attachCallHandlers`'s `close`/`error` handlers must check
  `this.peerCalls.get(targetPeerId) === call` before deleting the slot / removing the
  audio element — otherwise an orphaned redundant connection closing mid-call kills the
  audio element the still-live connection is using.
- `subscribeToRoomFirestore()` listens to the `voice_rooms/{roomId}/participants` SUBCOLLECTION (docChanges), not an array on the room doc. On a new participant it calls `callPeer(peerIdFor(id))` to build the mesh.
- **Audio mesh uses a tie-breaker, NOT a full bidirectional call graph.** Every peer only INITIATES calls to participants whose uid sorts strictly greater than its own (`shouldInitiateCallTo(theirUid)` = `myUid < theirUid`), and ANSWERS all incoming calls. This yields exactly ONE bidirectional MediaConnection per pair (a single PeerJS call carries audio both ways: caller's stream → answerer, answerer's stream → caller via `call.answer(stream)`). Do NOT revert to "every peer calls every other peer" — that creates two redundant connections per pair both keyed under the same `peerCalls[peerId]` slot; when PeerJS prunes one, the shared `audio_<peerId>` element is torn down while the survivor has already fired its `stream` event, so that pair goes permanently deaf → the "only two people can hear each other in a 3+ room" bug. `retryCallPeer` is also gated by the tie-breaker (only the initiator retries) so a reconnect never recreates the redundant second leg.
- `upsertOwnParticipantDoc()` writes ONLY this client's own doc (merge). `syncMuteState()` is the throttled (~1.2s) version used by toggleMic/raiseHand.
- **TURN relays are REQUIRED for the voice room mesh too** (same reason as 1:1 calls). `initPeerJS()` `iceServers` includes OpenRelay TURN entries. STUN-only ICE = "in the same room but can't hear anyone across networks".
- **`syncOwnPeerId()` writes the ACTUAL `this.peer.id` to the participant doc** (called in `peer.on('open')`). `upsertOwnParticipantDoc()` writes the stable `peerIdFor(uid)`, but if the stable id was taken (another tab/device) PeerJS falls back to `nexa_vr_<uid>_xxxx`. Other peers call the id from the participant doc — if it's the stale stable id, the call goes to a non-existent peer and fails silently. The participants `onSnapshot` `modified` handler detects a `peerIdChanged` and re-calls the new id (closing the stale call/audio first). `peer.on('disconnected')` reconnects and re-meshes after 1.5s.
- **Invite docs are DELETED on accept/decline** (not just status-flagged). `showIncomingInvite`'s join/decline handlers `delete()` the `voice_invites/{uid}` doc so stale invites don't re-toast on reload.
- **Access control (invite-only):** rooms are invite-only. `startRoom`/`createRoom`
  seeds the room doc with `invitedUids: [hostId]`; `sendInvite` grants access by
  adding the target uid to `invitedUids` via `arrayUnion` (idempotent); `joinRoom`
  is async and calls `canJoinRoom(roomId, uid)` which reads the room doc's
  `invitedUids` — the host is always allowed, anyone not on the list is refused
  with "🚫 You need an invite from the host to join this Voice Chat." The invite
  LINK alone does NOT grant access; the host must invite the person first (which
  also sends the push toast). Multiple rooms coexist independently.
- **Host close destroys the room for everyone:** when the HOST calls `leaveRoom()`,
  it does NOT migrate the host. It batch-deletes ALL participant docs then deletes
  the `voice_rooms/{id}` doc, and broadcasts `ROOM_CLOSED`. Non-host participants
  are kicked two ways: (1) the `voice_rooms/{id}` doc `onSnapshot` listener
  (set up in `subscribeToRoomFirestore`, stored in `this.roomDocUnsub`) sees the
  deletion and auto-`leaveRoom()`s with "📞 The host ended the Voice Chat." — this
  is the cross-device signal; (2) same-browser tabs get the `ROOM_CLOSED`
  BroadcastChannel (handled in `setupChannelListeners`). `this.roomDocUnsub` is
  torn down in `cleanupCall()`/`leaveRoom()` alongside `roomFirestoreUnsub`.
  A NON-host leaving only deletes their OWN participant doc (no room deletion).
- `initPeerJS()` retries if PeerJS isn't loaded yet, falls back to a unique id on `unavailable-id` error, and auto-reconnects on `disconnected`/transient errors. `callPeer` only fires when `this.peer.open`.
- `?voiceroom=<roomId>` URL param auto-joins a room (waits for Firebase + user) — but `joinRoom` still enforces the `canJoinRoom` access check, so an uninvited user following the link is refused. `copyInviteLink()` notes that only invited users can join.
- **In-room text chat:** `subscribeToRoomChat()` listens to the `voice_rooms/{roomId}/messages` subcollection (`orderBy('createdAt')`, `limitToLast(100)`). `sendRoomMessage()` adds a doc `{uid, name, avatar, text, createdAt: Date.now()}`. The chat panel markup lives inside the voice room overlay body (`#nexaVrChatMessages` / `#nexaVrChatInput`). `roomChatUnsub` is cleared in `leaveRoom()` alongside `roomFirestoreUnsub`. Firestore rules allow any signed-in user to read, only the sender to create/delete their own message.

## Invite gotchas (nexa-voice-room.js)
- An invite is delivered via TWO paths: BroadcastChannel `INVITE_USER`
  (same-browser tabs, instant) AND Firestore `voice_invites/{inviteeUid}`
  (cross-device). `showIncomingInvite()` dedupes by `roomId:timestamp` in
  `currentInviteRoomId` so the recipient never sees two stacked toasts. Do
  NOT remove the dedupe guard.
- On Join/Decline the invite doc is DELETED (not marked accepted/declined).
  Leaving a stale 'accepted' doc causes cache-replay to re-fire the listener;
  deleting keeps a future re-invite a clean 'pending' write. Firestore rules
  allow `delete` on `voice_invites/{uid}` for any signed-in user.
- `sendInvite()` keeps the modal open (no `closeInviteModal()`) so the host
  can invite multiple people, and marks each invited user with an
  `invitedUserIds` Set → button flips to a disabled "✓ Invited" state.
- The "Invited" mark is NOT permanent: when a participant LEAVES the room
  (Firestore 'removed' in subscribeToRoomFirestore) or the host leaves
  (`leaveRoom()` clears the set), the user is removed from
  `invitedUserIds` and the invite list re-renders so the "Invite" button
  reappears — the host can re-invite someone who left. Do NOT make
  `invitedUserIds` a persistent/lifetime set.
- **Invite listener uid race (was the #1 invite bug):**
  `setupFirestoreListeners()` is called once from the constructor at +1s.
  At that point Firebase auth has often NOT restored from LOCAL persistence
  yet, so `getCurrentUser()` returns a FAKE random id (`user_xxx`). The old
  code subscribed to `voice_invites/user_xxx` — a doc nobody writes to — so
  cross-device invites never arrived. Now the listener tracks the uid it
  bound to (`inviteListenerUid`) and (a) refuses to subscribe to the fake
  `user_*` id (scheduling a 1.5s re-check) and (b) re-subscribes when the
  real uid lands. The dashboard publishes the real user to
  `window.currentUser` in `onAuthStateChanged` and calls
  `NexaVoiceRoom.bindInviteListener()` so the re-bind is deterministic. Do
  NOT revert `window.currentUser` being set early, and do NOT go back to a
  one-shot `setTimeout(setupFirestoreListeners, 1000)` with no uid check.

## Composer "+" menu (WhatsApp-style) + Settings reorganization
- **Chat composer is mic-primary with everything else behind a `+` menu.** The
  mic (`#recordBtn`) stays permanently visible in `.input-wrap`; photos, files,
  polls and View Once live inside `#attachMenu`, opened by `#attachToggleBtn`
  (`toggleAttachMenu` / `closeAttachMenu` / `handleAttachMenuOutsideClick`).
  `toggleActionButtons()` no longer hides the whole row — it only refreshes the
  menu's stateful rows (poll visibility + the View Once check mark), because a
  hidden row would otherwise take the mic with it. Works in direct, group and
  channel chats; `updatePollButtonVisibility()` shows `#pollBtn` only for
  group/channel. Do NOT move the mic inside the menu.
- **Profile is no longer a tab.** `#tabPaneProfile` and its rail button are
  gone; the profile UI now lives in the Settings "Personal Info" sub-page
  (`openSettingsSubPage('personal')`). `switchTab('profile')` is kept as a
  defensive redirect to Settings→Personal (it has no callers). If you add
  profile fields, put them in `subpagePersonal`, not a resurrected tab.
- **Settings is a classified root list + sub-pages.** `#settingsRoot` lists 11
  categories (Personal Info, Privacy & Security, Account, Notifications,
  Appearance & Theme, Chat Wallpaper, Messages & Media, Invite Friends,
  AI Assistant, Storage & Cache, About Nexa); each row calls
  `openSettingsSubPage(<key>)` and `.settings-subpage[data-subpage=<key>]`
  renders it, with `closeSettingsSubPage()` / the `.settings-back-btn`
  returning to the root. The root list scrolls inside `.settings-scroll-area`
  (the content is taller than the pane — don't remove that scroller).
- **Personal Info body:** the sub-page body wraps the profile markup in ONE
  `.profile-tab-content`; `.settings-subpage-body > .profile-tab-content`
  resets its padding to 0 so it doesn't double-pad inside the sub-page shell.
  Don't nest a second `.profile-tab-content` (it doubles the padding and
  inflates the layout).

- **Settings cards match Personal Info's `nx-*` card, and the match is
  CSS-ONLY.** Personal Info is built on `.nx-rows` / `.nx-row`; the other twelve
  sub-pages and the root list use `.settings-group` / `.settings-row`. Rather
  than rewriting markup (which is how controls get silently lost), the settings
  classes are RESTYLED to the same tokens in a block appended to `dashboard.css`
  ("Settings sub-pages: the Personal Info (nx-*) card language"). `.settings-group`
  is a flush 18px card (`var(--bg-1)`, `var(--border-md)`, `padding:0`,
  `overflow:hidden`) and the ROW owns the inset + the hairline divider, exactly
  like `.nx-row`. Do NOT "convert" the markup to `nx-row` — the CSS hooks the
  existing class names, and `tests/settings-card-style.test.js` fails if nx-row
  markup is injected into the other sub-pages.
- **The row keeps its own label-over-description shape.** Personal Info rows are
  label-over-VALUE (`.nx-row-label` / `.nx-row-value`); settings rows are
  heading-over-DESCRIPTION (`.settings-row-title` / `.settings-row-sub`). Only
  the typography and geometry were unified (title takes `nx-row-value`'s
  13.5px/600, sub keeps its own line). Do NOT force settings rows into the
  label/value pair — an "App Lock / Require a PIN…" row is a different shape and
  reads wrong as a label + value.
- **Everything inside a card needs an inset.** `.settings-group` is flush, so
  `.settings-note`, `.theme-picker-grid`, `.lang-picker`, `.blocked-contacts-list`,
  `.storage-meter`, `.referral-card`, `.wallpaper-settings-card` all get explicit
  padding, and the two nested cards lose their background/border/shadow (no
  card-inside-a-card). Add any new in-card widget to those rules or it will sit
  on the border.
- **`.notif-item` overrides MUST stay scoped to `.settings-group`.** That class is
  also used by the notification-history modal, which must keep its own
  card-in-a-list styling. A bare `.notif-item` rule in the settings block breaks
  the modal; the test asserts every override carries the `.settings-group`
  ancestor.
- `tests/settings-card-style.test.js` (54 assertions) pins the markup being
  untouched (28 rows / 22 groups / all inner wrappers), the card matching
  `.nx-rows` token-for-token, the widget insets, the `.notif-item` scoping, the
  light-mode ink, the whole-pixel hairline invariants and CRLF. Mutation-tested:
  breaking the note inset, unscoping `.notif-item`, or removing the first-row
  divider rule each fails it by name.
- **Hairlines must land on WHOLE pixels, which means integer line-heights.**
  A 1px divider only reads crisp on a whole device pixel. `.settings-subpage-titles`
  used `line-height:1.25`, so 17px computed to **21.25px** and every card below
  inherited a `.5` offset — each divider then painted across two rows at ~50%
  alpha and looked soft/blurry (the "everything should look sharp" complaint).
  Fixed by pinning integer line-heights: `.settings-subpage-titles` /
  `.settings-subpage-title` 21px, `.settings-subpage-sub` 14px,
  `.settings-action-btn` 18px.
- **`line-height:normal` is NOT safe here** — it resolves from font metrics, so
  the same 13px `.notif-item-label` computed 15px on one row and **15.5px** on
  the next, which pushed that row's divider onto a half pixel. Every settings
  text node now has an explicit line-height (row title 18, row sub 16, notif
  label 16, notif desc 16).
- **Row line-heights are chosen for PARITY as well as legibility.** The 30px
  `.settings-row-icon` is vertically centred in `.settings-row-text`, so an ODD
  text-block height puts the tile on a half pixel and the glyph renders soft.
  title 18 + `gap:2px` + sub 16n = **36 (one line) / 52 (two)** — always even.
  If you change any of those three numbers, keep the sum even.
- **Row descriptions WRAP to two lines; do not re-clip them to one.** Forcing
  nowrap turned "Require a PIN or biometrics when Nexa opens" into
  "Require a PIN or biometrics when N…" at every phone width — real information
  loss. `.settings-row-sub` is now `white-space:normal` +
  `-webkit-line-clamp:2` (still inside the 34px icon tile at 16px line-height).
- Verify with geometry probes, not eyeballing: assert every card edge and
  divider top is within 0.02px of an integer, across all 14 screens × both
  themes × 320–768px.
- **A column flex container SQUASHES its children instead of scrolling.** This
  bit `.settings-subpage-body` exactly like it had already bitten
  `.settings-scroll-area`. Both are `display:flex; flex-direction:column;
  overflow-y:auto`, so every card is a flex item and `flex-shrink` defaults to
  `1`. When the page got taller than the pane the browser compressed all the
  cards to fit rather than overflowing — and because `.settings-group` is
  `overflow:hidden`, the squeezed content was cut with no scrollbar and no
  warning. On a 390×700 phone Privacy & Security lost **230px** (App Lock, Hide
  Preview and "Good to know" all truncated) and `body.scrollHeight ===
  body.clientHeight`, so the rest was unreachable. Fix: `.settings-subpage-body
  > * { flex-shrink: 0 }` plus `flex-shrink: 0` on `.settings-subpage-header`.
  Any NEW column-flex scroller needs the same guard. This is why the settings
  sub-pages looked "squashed / not showing well" on real phones while every
  desktop probe passed — desktop panes are tall enough to hide it.
- **The root list and a sub-page are MUTUALLY EXCLUSIVE at every width.**
  `openSettingsSubPage()` adds `.hidden` to `#settingsRoot` and `.active` to the
  sub-page. The wide-desktop block
  (`@media (min-width:1024px) body.nexa-wide-pane #tabPaneSettings >
  .settings-root`) set `display:flex` at specificity (0,3,1), which outranked the
  base `.settings-root.hidden{display:none}` at (0,2,0). So on a laptop the
  ENTIRE category list stayed rendered above the sub-page (~1278px of it, the
  sub-page starting at y=1278, below the fold) and those rows were still live —
  tapping one navigated to yet another sub-page. Fixed two ways: the base rule
  is now `display:none !important` (being hidden is a STATE no layout rule may
  resurrect) and the wide-pane block re-asserts
  `... > .settings-root.hidden { display:none }`. Do NOT remove either.

## Composer send button + input pill (do NOT regress)
- The send button (`#composerSendBtn .btn-send`) sets ONE token for both axes:
  `--composer-ctl` (44px), applied as width/height/min-width/min-height. It used
  to hardcode `width:44px; height:42px` with no `min-height`, so the 480px
  breakpoint and the theme blocks (which only override `height`) squashed it
  into a 44x42 OVAL. Never give it independent width/height values, and always
  set `min-height` alongside `height` on any future override.
- The pill is `min-height: var(--composer-ctl)` (44px) so the button bottom-aligns
  with it (`.input-area` is `align-items:flex-end`).
- `#text` has `rows="1"` and `height: var(--composer-line)` (22px). Without
  `rows`, a <textarea> defaults to TWO rows (~62px), which inflated the pill to
  ~76px at rest and made the 44px button read as small/unbalanced. The CSS
  height also matters because the send paths reset the box with
  `style.height = "auto"`, which then falls back to one line instead of two.
- `autoGrowComposer(ta)` (app-main.js) is the single grow path, used by the
  input listener and all three send paths (1:1 / group / channel). Do not
  revert to a bare `ta.style.height = "auto"` reset - that leaves the composer
  stuck at whatever height the inline style last had.

## APK (WebView) parity + smoothness (do NOT regress)
- **`html.nexa-native`** is added early in `dashboard.html`'s inline pre-paint
  script when the UA contains `NexaMobileNative` (set by the Android shell).
  `dashboard.css` has an ADDITIVE native-only block keyed on it: global
  `overscroll-behavior:none` (kills the WebView rubber-band "shake" on taps near
  edges), `backdrop-filter:none` on the modal overlays (per-surface blur is the
  biggest Android scroll/tap jank source), and snappier tap transitions. Keep it
  additive and native-only so the browser app is untouched. The APK must keep
  emitting the `NexaMobileNative/<version>` UA token or the class never applies.
- **`color-scheme` matters on Android.** `:root` (light) sets
  `color-scheme: light` and `:root[data-theme="nexa"]` sets `dark`. Without it the
  WebView renders native form-control text/caret dark even when our own color is
  light — that is why the Edit textarea looked black with invisible typed text.
- **Edit modal surface is tokenized** (`--bg-1` / `--bg-2` / `--text-0` /
  `caret-color: var(--primary)`), NOT the old hardcoded dark glass
  (`rgba(18,24,32,.97)`), so it is readable in both themes. Be wary of other
  hardcoded dark-modal surfaces when the user reports "black box" inputs.
- **`startEdit()` defers `focus()` ~320ms** (until the open animation settles)
  and then selects the end. Focusing mid-animation makes Android pop the keyboard
  during the transition, which fights the layout and reads as a jolt; it could
  also leave the field looking empty until the next repaint. Do NOT move focus
  back to synchronous.
- Viewport meta includes `interactive-widget=resizes-content` so the keyboard
  resizes the layout instead of scrolling the whole WebView.
## Platform gating: the APK is Android-only (do NOT regress)
- The Android app install page (`NEXA_APP_INSTALL_URL`) and the update prompt
  are for the **APK only**. A desktop PC must NEVER be nudged to "install the
  app" — the browser app IS the app on PC.
- Helpers in `app-main.js`: `isNexaNativeApp()` (UA has `NexaMobileNative`),
  `isAndroidDevice()` (`/Android/i` on the UA), `applyPlatformVisibility()`.
- `checkAppUpdate()` now returns immediately unless `isNexaNativeApp()`, so the
  update popup + green dot only ever appear inside the APK.
- `applyPlatformVisibility()` (called from `initPWA()`) hides the install rows
  (`#installAppRow`, `#installAppGroup`) unless `isAndroidDevice()` — i.e. they
  show on Android (browser + APK) and are hidden on desktop.
- The PWA "Get the Nexa app" popup is Android-browser only: gated on
  `isAndroidDevice() && !isNexaNativeApp() && !isStandaloneApp()`, so it never
  appears on desktop and never appears inside the APK itself.
- Do NOT let the install/update UI reappear on desktop; the user explicitly
  wants PC to stay "as is".

## Native Android push (FCM) — status + pitfalls (do NOT regress)
- The native FCM path is **fully in `nexa-andriod` `main`** (landed via PR #3):
  `NexaMessagingService` (`MESSAGING_EVENT`), manifest permissions incl.
  `POST_NOTIFICATIONS`, `MainActivity` token registration → backend
  `/api/save-token`, and the web bridge `NexaAndroid.setUser(uid, name)` +
  `getPendingOpenUid()` → `window.__nexaOpenChatFromNative(uid)`. PR #2 was a
  stale stacked duplicate and is **closed**; do not re-open/re-land it.
- **Messages must stay DATA-ONLY**: the backend sends no top-level `notification`
  key, so every message reaches `NexaMessagingService` (or the web SW) regardless of
  state. The native service renders ONLY when `!MainActivity.isForeground`; in the
  foreground the web `messaging.onMessage` handles it — this split is what prevents
  double notifications. Don't add a `notification` block to the payload.
- **Same Firebase project is required end-to-end.** The CI injects
  `google-services.json` from the `GOOGLE_SERVICES_JSON_B64` repo secret; the
  published APK must contain `project_id=mel-odix` and `messagingSenderId=217595352090`
  (the web's values) or the backend (same project) cannot deliver to native tokens.
  If native push silently dies, first re-check those two strings inside the APK.
- **Signing:** CI uses `assembleRelease` signed by the committed `debug.keystore`
  (stable key) — see the nexa-andriod signing fix. A signature change forces one
  uninstall; the web update card carries the `.app-update-hint` note for that.

## Sign-in handoff + tap snappiness (do NOT regress)
- **`NEXA_BOOT_STEPS` totals EXACTLY `NEXA_BOOT_TOTAL` (100) and `settle` (1) is the
  LAST/most-completing step.** `paint` is 4, so 100 is NOT reached at paint — only
  when the `settle` rAF chain fires does `nexaBootPct()` hit 100 and
  `revealNexaApp()` run. Do NOT set `settle: 0` (then paint completes 100 and the
  splash lifts before the chat list settles) and do NOT raise any other weight, or
  the reveal bypasses `settle` and the list re-sorts after the handoff (the "not
  perfect when signing in" bug). **Every weight added to the table needs a matching
  `nexaBootStep('<name>')` call** — a declared-but-unfired step caps the total below
  100 and makes every open wait out the 8s safety timeout (see the splash section).
- **`await loadInitialChatTimestamps()` before firing `chats`** — it fetches the
  newest messages per partner and ONLY THEN is the chat order final. It used to run
  un-awaited, so the list re-sorted a beat AFTER the splash faded. (`community` is
  separate: it waits for the groups/channels snapshots, see the splash section.)
- The **welcome toast is deferred** via `showWelcomeToastAfterReveal()` /
  `flushWelcomeToast()` and fires ~250ms after `nexa-splash.nexa-done` — never on
  top of the splash or a half-settled dashboard.
- **Tap snappiness:** the appended dashboard.css "TAP SNAPPINESS" block overrides
  `transition: all` on high-frequency tap surfaces (rows/buttons/nav) with
  transform/opacity/colour only, adds `touch-action: manipulation` (kills the
  double-tap-zoom delay) and `-webkit-tap-highlight-color: transparent`. `transition:
  all` animates layout+paint on every tap — the main "taps feel laggy" source.
  Keep it ADDITIVE.
- **The mic keeps `touch-action: none`** via the `#recordBtn, .record-btn` rule at the
  end of the same css zone (id specificity beats the broad `button` rule) — do NOT
  drop it or the browser steals the press-and-hold.
- `renderUsers`'s DOM diff builds a **uid→node Map once** (O(n)) instead of a
  `querySelector` per user (O(n²)); `selectChat` uses `scheduleRender()` (coalesced)
  instead of a synchronous `renderUsers()`. Native parity rules live in the same
  css zone under `html.nexa-native`.

## APK / Android WebView smoothness (do NOT regress)
- **Every `backdrop-filter` is disabled under `html.nexa-native`** (a wildcard
  `html.nexa-native *, *::before, *::after { backdrop-filter: none !important }`
  rule appended at the end of `dashboard.css`). Android WebView's GPU compositor
  must re-run the offscreen blur for each blurred layer every frame it animates
  or scrolls over — modals/sheets opening (incl. the long-press block/delete
  sheet = `.delete-chat-overlay` / `.delete-chat-modal`), the search overlay, the
  `ctx-menu`, the per-message `.nexa-vn-player`, header buttons, story viewer.
  On-device that reads as a SHAKE / SCATTER / broken-screen flicker that never
  happens in desktop Chrome. The earlier native pass only dropped blur on overlay
  BACKDROPS — never on the modal/sheet CARDS that actually animate — which is why
  the cards still shook. Do NOT re-enable a native backdrop blur.
- The **story-viewer background blur** (`filter: blur(20px) brightness(0.3)` on
  `.story-viewer-bg img/video`) is a whole-screen GPU blur re-run on every story
  transition — the "story tab shakes" report. Under native it is `filter: none`
  + `display: none` (it is decorative only; `#storyViewerBg` keeps its own black
  background and the real story renders in `#storyViewerContent`).
- Native `.app` and `.story-viewer-main` are sized with `100dvh` (dvh already
  used on `.app`) so focusing an input doesn't reflow past the visible viewport.
- This is the **APK-only fix for "shaking / scatter / broken screen on tap"**;
  the browser is untouched (all rules are behind `html.nexa-native`). Flips to
  native are additive.
- `--spring: cubic-bezier(0.34, 1.4, 0.64, 1)` (the `1.4` overshoot) is used for
  modal/sheet entrance (modalPop/scaleIn/slideUp) and is intentional on web; it
  is NOT the native shake (blur was). Leave it unless the bounce itself is called.

## Self-chat notifications (WhatsApp-style "message yourself")
- Self-chat **never pushes a notification**: `sendMessage()` skips the push for
  `isSelfChat()`, and `listenIncoming()` skips messages where `from === me`
  (marking them `delivered`). This is correct — a device cannot meaningfully push
  to itself via a server (the FCM token belongs to the same device, so it would
  be a no-op on the device that is already showing the message, and creating a
  second account/token just to self-notify is unnecessary). Verify self-chat by
  sending on one device with the app BACKGROUNDED while another device/account
  is the sender, or just confirm the message lands.

## Edit message + chat-list preview (do NOT regress)
- **`saveEditMessage()` is OPTIMISTIC.** It patches `findLocalMsg(id)` and calls
  `renderMessageList()` (plus updates `latestMsgText` + `renderUsers()` when the
  edited message is the conversation's latest) BEFORE the Firestore write, then
  closes the modal immediately. Previously the repaint lived only in the write's
  `.then()`, so a slow/rejected write made an edit look like it needed the chat
  re-opened. The `.catch()` rolls the optimistic text/`edited` back. Keep it
  optimistic — do NOT move the repaint back behind the `.then()`.
- The in-place text repaint itself lives in `renderMessageList()`'s node-reuse
  branch (`.bubble > .msg-text`, guarded by `dataset.renderedText !== msg.text`).
  `buildMessage` stamps `.msg-text` with `data-rendered-text`, so a rebuilt
  bubble also updates. Edit is 1:1 only (`startEdit` is gated `!isGroup`).
- **`msgPreviewText(msg, opts)` is the SINGLE source of truth for the chat-list
  preview line.** It covers text, caption, voice, image/video (incl. view-once),
  FILE/document attachments (`📎 <fileName|Document>`), and polls, with
  `opts.none` as the fallback. The old inline ternaries dropped files entirely
  (blank/stale preview) and never knew view-once. Every preview writer now calls
  it: `loadInitialChatTimestamps` (sent + received), `renderMessageList` (latest
  message + the per-contact footer), and `listenIncoming`. If you add a new
  message kind, teach it to `msgPreviewText`, not to a new ternary.

## Recent UX fixes (do NOT regress)
- **Channel voice notes use the modern voice-note player.** `renderChannelPostsList`
  (app-main.js) renders `post.audio` through `renderVoiceNotePlayer(post.id, post.audio,
  post.duration || 0, false)` inside a `.channel-post-audio` wrapper — NOT a stock
  `<audio controls>` element. CSS `.channel-post-audio .nexa-vn-player { max-width:100%;
  width:100%; }` lets the player fill the post card (the base `.nexa-vn-player` caps at
  ~300px for chat bubbles). `post.duration` is in ms, same field the chat modes use.
- **Channel player must be MOUNTED as a real DOM node, never stringified**
  (the "channel voice note no day work / play dead" bug). `renderChannelPostsList`
  builds each card into a template string (`wrap.innerHTML`), and interpolating
  `renderVoiceNotePlayer(...)` via its `outerHTML` into that string DROPS every
  DOM event listener the player attaches (play/seek/speed/audio). Fix (current
  code): the audio branch emits a placeholder
  `<div class="channel-post-audio" data-vn-for="${post.id}" ...></div>`, and
  after `box.appendChild(wrap)` the loop does
  `slot.appendChild(renderVoiceNotePlayer(post.id, post.audio, post.duration||0, false))`
  so the node is appended live with listeners intact. Keep this mount step; do
  NOT go back to `vnHost.outerHTML` / innerHTML for the player.
- **Polls work in groups AND channels.** `updatePollButtonVisibility()` shows `#pollBtn`
  when `currentChatMode === 'channel' && selectedChannel || currentChatMode === 'group' &&
  selectedGroup` (previously channel-only, so groups never saw the button).
  `openPollModal()`'s gate allows `selectedChannel` too — before the fix it early-returned
  with "Select a chat or group..." whenever only a channel was open (the "asking me to
  select something" bug). Poll post/vote paths already supported all three modes
  (`submitPoll` → `sendGroupMessageWithExtras`/`sendChannelPostWithExtras`; `votePollOption`
  picks `channels`/`groups`/`chats` by `currentChatMode`).

## Voice note recording gotchas (dashboard.html, VOICE RECORDING section)
- The mic record button is PRESS-AND-HOLD (WhatsApp-style). The old code
  bound stop to GLOBAL `mouseup`/`touchend` listeners — those fired on ANY
  release anywhere on the page and silently cut recordings short (the
  "stops at ~30s on mobile" symptom, caused by stray touchends / browser
  gestures / context-menu hijacks during a long press). Stop is now bound
  to `pointerup`/`pointercancel`/`pointerleave` ON THE BUTTON ONLY, with
  `touch-action:none` + `user-select:none` to stop the browser stealing the
  long press. Do NOT re-introduce global mouseup/touchend stop listeners.
- **`#voicePanel` is now an INLINE bar (`.voice-bar`), NOT a full-screen
  overlay.** The composer capsule keeps its layout; the textarea collapses
  (`display:none`) and the bar slides into its place beside the mic. States
  are driven by ONE function, `setVoiceUI('idle'|'recording'|'preview')`
  (app-main.js), which toggles `.voice-active` on `.input-area`,
  `.voice-recording` on `#inputWrap`, and the bar/mic/discard/play/speed
  visibility. Do NOT go back to a `position:fixed; inset:0` overlay.
- **Hold-to-record release MUST be bound to the MIC (`#recordBtn`) as well as
  the bar.** The bar used to be a full-screen overlay that covered the record
  button, so the release landed on the overlay and a bar-only listener
  sufficed. Inline, the bar sits BESIDE the mic (bar ~x74–294, mic ~x301–337
  at 420px wide) so the two do NOT overlap — a bar-only listener means the
  release never reaches any handler, `stopRec()` never runs, the recorder
  stays `isRecording:true` forever and the clip is never held (the exact
  "sending, it is not sending" failure). Wire `pointerup`/`pointercancel` on
  `#recordBtn` AND keep them on `#voicePanel`, plus
  `recordBtn.setPointerCapture(e.pointerId)` in `pointerdown` and a
  `lostpointercapture` → `stopRec()` fallback so a finger drifting off the mic
  (or a cancelled touch) still ends the recording. Never move these to
  `document` (a global release truncates long recordings).
- `sendVoice()` no longer silently returns on a missing blob. If recording
  is still active when Send is tapped, it calls `stopRec()` and waits (up
  to 1.5s) for the async `stop` event to produce the blob, then proceeds.
  If there's still no blob it shows a `showNotifToast` error instead of
  doing nothing. Upload/DB failures also surface via `showNotifToast`
  (previously used `alert`, which blocked the UI).
- `mediaRecorder.start(250)` is called WITH a 250ms timeslice so
  `dataavailable` fires periodically and partial audio is preserved if the
  recorder is interrupted (backgrounding, OS grabbing the mic). The old
  `start()` with no timeslice lost everything if it was cut mid-recording.
- The `MediaRecorder` picks the best supported codec from
  `audio/webm;codecs=opus` → `audio/webm` → `audio/ogg;codecs=opus` →
  `audio/mp4`. `sendVoice` uses `recordingBlob.type` for the File so the
  stored clip matches what was recorded. `recDuration` is captured at stop
  time (not at send time) so the displayed duration is accurate even if the
  user waits before sending.
- An `error` handler on MediaRecorder finalizes whatever was captured
  (calls `stop()`) so backgrounding doesn't silently discard the clip.
- `cancelVoice()` now tears down an in-flight recorder/mic if Discard is
  tapped mid-recording (previously it only reset state, leaving the mic
  capturing in the background).

## Voice note PLAYER — per-surface colours + smooth progress (do NOT regress)
- **The player's colours are per-surface CSS variables, never global white.**
  The old player hardcoded white bars, white text and white "played" bars. The
  DEFAULT theme is light, and `.msg.them .bubble` is `#ffffff !important` — so a
  RECEIVED voice note was a white waveform on a white bubble. Browser-verified
  before the fix: **0 of 165 waveform columns had any visible ink** (contrast
  0.0). Received voice notes looked like an empty grey pill; only your own (blue)
  bubbles worked.
- `--vn-ink` / `--vn-ink-soft` / `--vn-bar` / `--vn-accent` / `--vn-surface` /
  `--vn-play-bg` / `--vn-play-ink` are set per host, NOT on the base class:
  `.msg.me` → white-on-blue, `.msg.them` → `var(--text-0)` ink on the surface
  (works in both themes because `--text-0` flips with the theme),
  `.channel-post-audio` → light-on-dark. The base `.nexa-vn-player` block only
  carries a light-on-dark default. Do NOT reintroduce a literal `#fff` bar or
  text colour — it silently breaks the light theme, which is the default.
- The "played" bar is a `::after` fill driven by `--vn-fill` (a per-bar
  percentage), not a `.played` class toggle. `timeupdate` only fires ~4x/sec,
  which made the old whole-bar stepping look jerky; progress is now painted from
  a `requestAnimationFrame` loop (`startTick`/`stopTick`) so the fill and the
  playhead move continuously.
- Bars are `<span class="vn-bar">` inside `.vn-bars`; the seek target is
  `.vn-waveform-wrap` (`role="slider"`, `tabindex=0`). Seek supports pointer
  TAP and DRAG (`pointerdown/move/up` + `setPointerCapture`) plus keyboard
  (←/→ 5s, Home, End, Space). **`End` seeks to `dur - 0.05`, not `dur`** —
  assigning exactly `duration` fires `ended`, which resets the player, so the key
  would appear to do nothing.
- **Exclusive playback is driven by the module-level `activeAudioPlayer`**, and
  each player only pauses the previous one. The old code added a
  `window.addEventListener("nexa-audio-pause")` per player and never removed it,
  so every message render leaked a listener retaining a whole `Audio` element.
  Do NOT re-add a per-player window listener.
- **A removed player must be torn down.** `renderMessageList` re-renders
  wholesale, so a player dropped from the DOM could keep playing with no UI to
  stop it. Dispatch `new Event("nexa-vn-teardown")` on the player before
  discarding it; the handler stops the rAF loop and pauses the element.
- The speed chip marks non-1x with `.vn-speed-active`; a captured duration wins
  over the media element's own `duration` (a streamed clip reports
  Infinity/NaN until buffered, which used to blank the label to `0:00`).
- Verified by `tests/voice-note-player.browser.test.js` (49 checks, real
  Chromium): rendered-pixel contrast in both themes, layout at 900px and 390px,
  ARIA slider semantics, and real playback/seek/scrub/ended against an in-memory
  WAV served with **Range support** (without ranges a seek restarts the download
  and `currentTime` snaps to 0). Mutation-verified: reverting the bars to white,
  dropping the per-surface tokens, removing the exclusive pause, and breaking
  seek are all caught. Run: `node tests/voice-note-player.browser.test.js`
  (needs playwright).

## Auto-login gotchas (login.html)
- Auto-login relies on Firebase `onAuthStateChanged` restoring a
  LOCAL-persisted session, which on a cold start / slow network can take
  several seconds. A 10s watchdog (`autoLoginWatchdog`) shows
  "Restoring your session…" immediately, then after 10s with no resolution
  tells the user they can sign in manually. The manual form is always
  usable the whole time. Do NOT remove the watchdog or the immediate hint.
- The immediate hint is suppressed on `?banned=1`/`?deleted=1` redirects so
  it doesn't overwrite those more important messages.


## Media viewer — download-first (WhatsApp-style) + view-once is never saved
- **Every photo/video/file opens in ONE viewer that downloads the media FULLY
  before showing it.** `openMediaViewer(url, kind, opts)` (`app-main.js`) shows
  a spinner, `await fetch(url, {mode:"cors", credentials:"omit"})` → `blob()`
  → `URL.createObjectURL`, and only then swaps in the real `<img>/<video>/<audio>`
  /save-link. Rendering the remote URL directly is what made media "open then
  stall / half-load / play choppy"; never go back to `<img src=remote>` /
  `<video src=remote>` for an opened item. Cloudinary (`res.cloudinary.com`)
  sends `Access-Control-Allow-Origin: *`, so the fetch works — a different host
  would need CORS.
- **Entry points:** `viewImg(url)` (images) and `viewVideo(url)` (videos) both
  call the viewer; inline video bubbles/grids/channel posts are now a
  control-less muted `<video preload="metadata">` POSTER (`.media-video-poster`)
  with a `.media-play-overlay` (inline SVG play glyph — NOT a `<i data-lucide>`,
  because these bubbles don't re-run `lucide.createIcons()`), and clicking the
  container opens the viewer. File attachments (`.file-attach`) carry
  `data-media-url` / `data-media-name` / `data-media-audio` and are handled by a
  SINGLE document-level click listener — never an inline `onclick`, because a
  filename containing a quote would break out of the attribute. Audio files get
  an inline player INSIDE the viewer (`isAudioFile`).
- **Blob cache:** `NEXA_MEDIA_BLOB_CACHE` (Map, cap `NEXA_MEDIA_BLOB_MAX`=60)
  makes re-opening instant with no network; `revokeOldMediaBlobs()` revokes the
  oldest on overflow. `mediaViewerToken` guards the async download so a slow
  fetch can't paint over a newer open. Keep both.
- **View-once is NEVER saved and never listed.** `openViewOnceModal` uses the
  same download-first path but with `fetchMediaBlobUrl(url, {noCache:true})` —
  the blob is NOT put in `NEXA_MEDIA_BLOB_CACHE`, and `releaseViewOnceBlob()`
  (called from `closeViewOnceModal()` AND the `visibilitychange` blank) revokes
  it, so the ephemeral media is gone from memory once dismissed. The viewer has
  NO download button by design. `loadMediaGrid()` filters `!m.isViewOnce`, so
  view-once media never appears in Chat Info → shared media. Do NOT add a
  download button to the view-once viewer or cache its blob.
- CSS lives in dashboard.css next to `.media-container`: `.media-video-poster`,
  `.media-play-overlay`, and the `.media-viewer-*` block (overlay z-10200, spinner
  with a `prefers-reduced-motion` guard). Channel posts need the extra
  `.channel-post-media.media-video-poster { position: relative; }` so the play
  overlay anchors correctly.

## Scroll-to-bottom button (dashboard.html)
- WhatsApp-style floating button `#scrollDownBtn` (`.scroll-down-btn` in
  dashboard.css) sits absolute inside `.chat` (bottom: 92px, right: 18px,
  z-index 40). It shows only when `#messages` is scrolled >200px from the
  bottom (`isChatNearBottom`), toggled via `updateScrollDownBtn()` which is
  wired to the messages div's inline `onscroll` and called from
  `renderMessageList()` (both exit paths) and `selectChat()`.
- `scrollChatToBottom()` just sets `box.scrollTop = box.scrollHeight` —
  `.messages` already has `scroll-behavior: smooth`, so it animates.
- The green badge (`#scrollDownBadge`) counts incoming messages that arrive
  while the user is scrolled up (`scrollDownNewCount`, incremented in
  `renderMessageList` only when the new last message has a NEWER `createdAt`
  — an id check alone false-positives when the last message is deleted).
  Counter resets on reaching the bottom, on button click, and on chat switch.

## Security hardening (do NOT regress)
- **`isRealUser()` — NOT `isSignedIn()` — gates every rule.** Firebase anonymous
  sign-in is ENABLED on project `mel-odix` and the web API key is public, so
  anyone can mint a throwaway anonymous token in one request. The rules used
  `allow read: if isSignedIn()`, which made that token a full member: it could
  read `users` (every email address), `groups`, `channels`, `presence` and
  `status`. The predicate is now
  `request.auth != null && request.auth.token.firebase.sign_in_provider != 'anonymous'`
  (`sign_in_provider` is asserted by Google and cannot be client-set), applied
  at all 90 call sites; `isOwner`/`isParty`/`isGroupAdmin`/`isGroupMember`/
  `isChannelAdmin`/`isMember`/`isCallParty` all build on it. Emulator-verified:
  anon is refused everywhere, real users are unaffected. Do NOT reintroduce a
  bare `request.auth != null` read rule — that re-opens the whole database.
  The anon sign-in provider should ALSO be disabled in the Firebase console
  (Authentication → Sign-in method) as defence in depth; nothing in the app
  needs it any more (admin.html was the only user and now signs in for real).
- **`admin.html` signs in with `signInWithEmailAndPassword`, not
  `signInAnonymously`.** The panel needs an identity Google vouches for, so the
  login form takes the admin email + **password** only. The restored-session path
  (`auth.onAuthStateChanged`) asserts the restored user's email is `ADMIN_EMAIL`
  before revealing the dashboard — otherwise any normal Nexa account signed in on
  that browser would open the panel.
- **Admin API is identity-gated.** `server.js` `requireAdminSecret` requires a
  `Bearer` Firebase ID token whose identity is on the allowlist (`ADMIN_UIDS`,
  else `ADMIN_EMAIL`, which defaults to the admin account). A `X-Admin-Secret`
  header is still accepted and, when present, is compared with
  `crypto.timingSafeEqual` over SHA-256 digests (the old `!==` leaked the secret's
  prefix through response timing) — but the secret is no longer required, because
  the panel stopped sending it when login became email + password. The secret now
  guards only the one-shot create-account bootstrap. `rateLimitAdmin` (30/min/IP)
  throttles the brute-force oracle. `adminFetch`/`adminFetchGet` in admin.html
  attach the Bearer header. Do NOT drop the Bearer requirement — the secret alone
  was a permanent universal key with no identity behind it.
- **`rateLimitAdmin` MUST be registered BEFORE `requireAdminSecret`** on every
  admin route (`app.post(..., rateLimitAdmin, requireAdminSecret, ...)`).
  Express runs middleware in order, so with the old order a request carrying a
  wrong secret was rejected by the auth check and RETURNED before the limiter
  ever ran — the endpoint stayed a free brute-force oracle and the 30/min budget
  was never consumed. `admin-authz.test.js` drains the budget with bad secrets
  and asserts a 429, and fails if the order is flipped back.
- **`/api/save-token` is authenticated (was the last unauthenticated write).**
  The legacy native shim let anyone POST their own FCM token for a victim's uid
  and receive that person's notification previews. The web path already sent a
  Bearer token; the Android shell now receives one via
  `NexaAndroid.setIdToken(...)` (fed by `pushNativeIdToken()` in app-main.js,
  refreshed every 45 min) and forwards it. `ALLOW_LEGACY_NATIVE_TOKEN` is now
  **closed by default** (`=== "true"`, was `!== "false"`). Devices on an APK
  older than the setIdToken build stop registering until they update — already
  registered tokens keep working, since sends read `fcmTokens` from the user doc.
- **Backend sends baseline security headers** (`X-Content-Type-Options`,
  `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, HSTS) on every
  response.

- **`safeMediaUrl(url)`** (dashboard.html, next to `escapeHtml`): every URL from
  Firestore/APIs that gets interpolated into HTML markup (`src="…"`,
  `style url("…")`, inline `onclick`) MUST go through it. It allows only
  http(s)/blob:/data:image|video|audio and strips quotes/backslashes so a
  crafted URL can't break out of the attribute or run `javascript:`. Applied
  at: chat image/video bubbles, view-once media, story-reply thumbnails,
  shared-media grid, wallpapers, music art, prompt-response media, and user
  photos (sanitized centrally in `startUsersListener` + `loadCachedUsers`,
  which covers every avatar sink).
- Text content is safe via `escapeHtml`/`linkify`/`textContent` — keep it
  that way; never interpolate raw user text into innerHTML.
- **CSP + referrer meta tags** are set in the `<head>` of dashboard.html,
  login.html, signup.html, admin.html, index.html. dashboard.html's CSP
  allows gstatic/unpkg/jsdelivr scripts (with 'unsafe-inline' for the inline
  init script), https/wss connect-src, and frame-src limited to
  askifyai.onrender.com. If you add a new external script/frame/font, extend
  the CSP or it will be blocked.
- **firestore.rules tightened** (must be DEPLOYED:
  `firebase deploy --only firestore:rules`):
  - chats/calls create requires `from == request.auth.uid` (no impersonation)
    + `to` non-empty + `text` ≤ 10000 chars.
  - chats update split by role: recipient (`to`) may only touch
    read/readAt/status/react/reactions/viewOnceOpened; sender (`from`) may
    additionally edit text/edited/editedAt/updatedAt (text size re-checked).
    NOTE: client reaction writes use field `reactions`, edits use `editedAt`
    — keep both in the allowed lists or those features break.
  - voice_rooms delete = host only (`hostId`); voice_invites create/update
    only into someone else's doc, delete only by the invitee.
  - typing docs are keyed by the TYPER's uid (not the chat key!) — read:
    any signed-in user, write: owner only. disappearingSettings docs are
    keyed by getChatKey (sorted uid pair joined with "_") and restricted to
    pair members via `request.auth.uid in keyId.split('_')`.
- Chat textarea has `maxlength="5000"` (client-side cap; the 10000-char rules
  cap is the server-side backstop).
- Scroll button: `scrollChatToBottom()` uses `scrollIntoView` on the last
  `.msg` + deferred re-scrolls (250/600ms) so late-loading media can't leave
  the view stranded above the latest message.


## Notifications master toggle (do NOT regress)
- Settings → Notifications has a master **All notifications** switch (`#tabNotifAll`,
  `toggleNotif('all')`) that flips EVERY category at once. The master ON means
  `NEXA_NOTIF_TYPES = ["messages","groups","stories","reactions","connections"]`
  are all enabled; turning ANY one off drops the master to off (so it's a true
  reflection, not a separate flag). `setAllNotif(on)` / `isNotifAllOn()` own this.
- `connections` is a first-class category (`notificationSettings.connections`,
  default true) gating the connect-request/accept pushes (`extraData.isConnect`).
- Settings UI has TWO id sets for the same toggles: the Settings **subpage**
  (`tabNotifMessages`/`tabNotifGroups`/`tabNotifStories`/`tabNotifConnections`/
  `tabNotifReactions`) and the quick **modal** (`notifMessages`/`notifGroups`/
  `notifStories`/`notifConnections`/`notifReactions`).
  `updateNotifUI()` MUST sync BOTH sets (and the Reactions toggle — that was the
  unsynced one). Do NOT reintroduce a manual partial sync block; `loadNotificationSettings()`
  calls `updateNotifUI()` which is the single source of UI truth.
- `persistNotificationSettings()` writes `notificationSettings.all` alongside the
  per-type flags to localStorage (`notificationSettings`).

## Launch splash: the mark is DEAD CENTRE from the very first frame (do NOT regress)
- **The splash is styled TWICE and both copies must anchor the mark the same
  way.** `dashboard.html` has an inline `<style>` (which paints before the
  stylesheet arrives) and `dashboard.css` has the full copy. Only the
  `dashboard.css` copy was ever anchored on the window centre; the inline one
  was still a plain `display:flex; align-items:center` column, so the FIRST
  frame drew the orb ~77px above centre and the mark snapped down the instant
  `dashboard.css` landed. That snap is the "splash sits too low / jumps" report —
  it happens on every single open, before any native hand-off.
  Both copies now use `position:absolute; top:50%; left:50%;
  transform: translate(-50%, calc(var(--sp-orb-h,156px) / -2))`.
- **`--sp-orb-h` is a per-breakpoint variable and MUST be set in both copies**:
  `156px` on the root, `132px` inside the `max-width:480px` block (where the orb
  itself shrinks to 132px). If the phone block shrinks the orb but not the
  variable, the centring offset is wrong by 12px on every phone.
- **Two-stage entrance: the splash opens on the Nexa mark ALONE**, then the
  wordmark, tagline, equaliser and status line fade up beneath it (`.nexa-splash-stage2`,
  `SPLASH_MARK_DWELL_MS = 550`). This is deliberate and requested — do NOT put
  all the text back on the first frame.
  - Stage 2 uses **opacity + translateY, never `display:none`**. The column is
    anchored on its TOP edge and lifted by half the orb, so a height change
    cannot move the mark — but only if the elements stay laid out. `display:none`
    would also drop the equaliser's measured height and flicker the layout.
  - **The stage-2 rules must exist in BOTH the inline `<style>` and
    `dashboard.css`.** Without the inline copy the text flashes for a frame and
    then fades out again when the stylesheet lands.
  - **The dwell is a floor, never a delay on the reveal.** It only adds a class;
    it never calls `revealNexaApp()`, and it bails if `.nexa-done` is already
    set. A fast boot keeps its speed.
  - **Stage 2 is armed from the inline pre-paint script as well as from
    `app-main.js`.** `app-main.js` is deferred and its top level touches
    `firebase.*`, so if a third-party script fails to load the file aborts and
    no boot milestone ever fires — the splash would sit on a bare mark with no
    text and no sign of life. The inline `setTimeout` needs nothing external.
  - `SPLASH_MARK_DWELL_MS` and `_nexaSplashStage2` are **`var`, not
    `const`/`let`**: `nexaBootStep()` is declared above them and is called from
    listeners registered before they execute. A `const`/`let` read there throws
    "Cannot access before initialization", and that throw propagates out of
    `nexaBootStep` and halts the boot script — the same TDZ failure that once
    stopped the dashboard initialising at all.
- **Native mirrors both stages**: `activity_splash.xml`'s text block is
  `android:id="@+id/splashTextBlock"` + `android:alpha="0"`, and
  `MainActivity.scheduleSplashTextReveal()` fades it to 1 after the same 550ms
  (`rearmSplashText()` restores alpha 0 on retry). **Alpha, not visibility** —
  `centreSplashOrbOnWindow()` measures that block to place the orb, and a
  GONE/INVISIBLE block measures 0. The equaliser is started from
  `revealSplashText()` because it lives inside the block and would otherwise be
  animated while invisible.
- Verified: 8 viewports (360→2560), first paint vs after-stylesheet orb centre
  identical to 0.1px and dead centre; a 100ms-sampled boot shows ONE distinct orb
  position across both stages; reduced-motion still reveals the text without the
  slide. `tests/splash-alignment.test.js` locks all of it (24 checks).

## Animations must never move layout (do NOT regress)
- **No `@keyframes` may animate `left`/`top`/`width`/`height`/`margin`/`padding`.**
  Those are LAYOUT properties: every frame of the animation re-runs layout, so a
  decorative loop quietly re-flows the page 60 times a second. Animate `transform`
  (`translateX`, `scaleY`) or `opacity` instead — they are composited.
- **The splash sheens were the big one.** `nexaSplashSheen` (`.nexa-splash::after`,
  a 60%-wide 220%-tall bar) and `nexaSplashSweep` (`.nexa-splash-logo::after`)
  both animated `left`. Measured on a phone-width open: **CLS 0.4865** — "poor"
  on Core Web Vitals, and felt as the "small shake while opening". Both now
  `translateX(...) rotate(...)`; CLS is **0**. The rotation MUST stay inside the
  keyframe (the old base rule carried `transform: rotate(14deg)` / `rotate(12deg)`
  and a keyframe overrides the base `transform`, so dropping it un-slants the bar).
  The inline first-paint copy in `dashboard.html` has its own `nexaSplashSweep`
  keyframe — fix both or the first frames still re-flow.
- **`vnRecPulse`** (the voice-note recording bars) animated `height`. Now
  `scaleY` from a fixed `height: 14px` with `transform-origin: bottom center`;
  the rest pose is still 3x5px. The `prefers-reduced-motion` override was
  `height: 9px` and is now `scaleY(0.64)`.
- Locked by `tests/splash-alignment.test.js` ("Animations must not move layout"),
  which walks EVERY `@keyframes` block and fails on any used one that animates a
  layout property — so a future decorative loop can't reintroduce this.
- Measure with Playwright: `PerformanceObserver({type:'layout-shift'})` +
  `addInitScript` before `goto`, then sum the entries. Anything over ~0.01 on an
  open is a real shake.

## No APK rebuild is needed for web-side fixes (the APK has NO bundled assets)
- `nexa-andriod` has **no `app/src/main/assets`** — `MainActivity` only ever calls
  `webView.loadUrl(APP_URL)` (`https://nexa-qydr.onrender.com`). The APK is a
  pure shell, so **every web deploy reaches already-installed APKs** on next
  launch. Do not bump `NEXA_LATEST_APP_VERSION` / `versionName` just because a
  web file changed; a rebuild is only needed for changes to the Android source
  (layout drawables, MainActivity, manifest, native splash, deep links).
- Corollary: when the APK looks stale after a web deploy, the cause is the
  service worker (`CACHE_NAME` in `firebase-messaging-sw.js` must be bumped per
  release) or the browser cache — not a missing rebuild.
- Consequence for the splash work: the `html.nexa-native` CSS overrides ship via
  the web and take effect immediately; the native splash composition already
  matches, so no APK release is required for the hand-off fix.

## Splash on the APK: ONE splash, not two (do NOT regress)
- **The APK draws the splash twice, and the web copy must not restart it.** The
  native splash (`activity_splash.xml`) is on screen from process start and stays
  until the page paints; underneath it, `dashboard.html` has its own
  `.nexa-splash`. `MainActivity.hideNativeSplash()` then cross-dissolves the
  native layer out over the web one. That only reads as ONE splash if the web
  copy is a seamless CONTINUATION — same composition, already fully opaque, no
  motion starting. Everything below is that.
- **No entrance, no second text fade.** `html.nexa-native .nexa-splash-inner`
  is `animation: none; opacity: 1`, and the stage-2 text block
  (`.nexa-splash-name`/`-tag`/`-eq`/`-hold`) is pinned `opacity: 1;
  transform: none; transition: none`. Without this the wordmark the native
  splash faded up at 550ms goes back to `opacity 0` and fades in AGAIN —
  measured at 0.26 mid-hand-off — i.e. appear → vanish → reappear. That IS the
  "I think I have two splash screens" report.
- **No orbit, still mark.** `html.nexa-native .nexa-splash-ring` /
  `.nexa-splash-sat` are `display: none`, and the logo's `animation` is `none`.
  The native splash draws a flat vector logo with no rings, satellites, tilt or
  breathe, so showing them here pops a whole orbit into existence and starts the
  mark moving at the exact moment of the hand-off — the tell that there are two.
- **Flat mark on the APK only.** `html.nexa-native .nexa-splash-logo` is
  `background: #166fe5; box-shadow: none` — exactly what
  `nexa_splash_logo.xml` draws. The native vector cannot carry a gradient
  (`<gradient>` in a vector needs API 24 and `minSdk` is 23) or a shadow, so
  leaving the web copy's 140deg gradient + `0 18px 50px` shadow here makes both
  pop in at the hand-off. The BROWSER keeps the gradient and the shadow.
- **The equaliser KEEPS animating on native.** Native runs its own bar pulse
  (`startSplashEqualiser`), so freezing the web one would make the bars stop dead
  at the hand-off. The two can't share a phase, but they are 3px bars and the
  offset is imperceptible; a live indicator beats a dead one.
- **The inline first-paint copy in `dashboard.html` mirrors ALL of it.** That
  `<style>` paints before `dashboard.css` parses, so without its own copies the
  first frames still run stage 1 and blink. Keep the two blocks in sync.
- **Stage 2 is web-only.** The inline timer is wrapped in
  `if (!/NexaMobileNative/.test(navigator.userAgent))` — natively the text has
  been up since 550ms of activity, so the beat would only blank it.
- **`nexaSplashStage2()` measures the dwell from FIRST PAINT**, not from the
  call. `app-main.js` is deferred, so on a fast open the mark may already have
  been visible longer than `SPLASH_MARK_DWELL_MS`; waiting the full 550ms again
  leaves a bare logo on screen for a beat it has already served. The inline
  script stamps `window.__nexaSplashShownAt`; the wait is
  `Math.max(0, dwell - (now - shownAt))`.
- **The splash background is a radial wash in BOTH copies.** `dashboard.css`
  used `background: var(--bg-0)` (flat `#edf1f7`) while the inline copy drew
  `radial-gradient(120% 120% at 50% 30%, #f2f6ff, #e8eefb, #dfe7f6)`, so the
  background jumped the moment the stylesheet loaded. Keep them identical.
- Verified native-vs-web at 390x844: orb `129,356` both, mark `159,386` both,
  wordmark y `508` both, tagline y `558` both, mark 72x72 both. So the native →
  web hand-off moves nothing. Locked by `tests/splash-alignment.test.js`
  ("APK hand-off: one splash, not two").
- The BROWSER is deliberately untouched: full gradient mark, shadow, orbit,
  tilt/breathe, and the two-stage entrance all still run there.

## Wide-screen tab panes: only the ACTIVE one may be shown (do NOT regress)
- **The wide-pane rule MUST be qualified with `.active`.**
  `body.nexa-wide-pane #tabPaneConnect.active` — not `#tabPaneConnect`. The rule
  sets `position:fixed; top/left/right/bottom:0; z-index:5; display:flex`, so
  without `.active` it matched ALL THREE panes at once: every one of them was a
  full-screen fixed box at the SAME z-index, stacked on each other. The last one
  in the DOM (`#tabPaneCommunity`, which sits after Connect and Settings in
  `dashboard.html`) painted on top, so **tapping Connect or Settings on a laptop
  showed Community** — the "settings is not showing settings, na community e dey
  show" report. Community looked fine purely because it happened to be last.
  `display:none` on the inactive panes must keep coming from the base
  `.tab-pane { display:none }` rule; the wide rule only says HOW the active one
  is laid out.
- Symptom to recognise: on a >=1024px screen, several tab panes look identical
  (you always land on whichever pane is last in the DOM). On phones it never
  reproduces, because `nexa-wide-pane` is only added at >=1024px.
- `nexa-wide-pane` (Connect/Community/Settings) and `nexa-wide-videos` (Stories)
  are mutually exclusive by construction: both are driven from the same
  `tabName` in `syncWidePaneMode()`/`syncWideVideosMode()`, called together on
  every tab switch. If they could co-exist, Stories and a tab pane would both be
  `position:fixed` at `z-index:5` and the same overlap would return.
- Verified: 35 viewport×tab combinations (1024/1280/1440/1920/2560/390/768 ×
  chats/stories/connect/community/settings) — exactly ONE pane visible, correct
  pane painted at the viewport centre, and each pane renders its own heading
  (Connect / Settings / Community) at 1272px wide beside the 168px rail.
  Locked by `tests/desktop-nav-rail.test.js` (wide-pane section) and
  `tests/desktop-idle-home.test.js`.

## Nav rail: the labels are the nav (do NOT regress)
- The five tabs (Chats / Moments / Connect / Community / Settings) are reachable
  three ways, and each layout must show all five with a readable label:
  - **Desktop Chats/Moments tabs** — 72px rail column, icon ABOVE label
    (`.sidebar > .sidebar-tab-switcher`, `@media (min-width:1024px)`).
  - **Desktop Connect/Community/Settings + Moments wide views** — the sidebar
    collapses to a 168px rail (`body.nexa-wide-pane` / `body.nexa-wide-videos`)
    and the switcher becomes a COLUMN of full-width rows, icon BESIDE label.
  - **Tablet 769–1023px** — a horizontal segmented row, icon above label.
  - **Phone ≤768px** — the sidebar switcher is hidden entirely; the bottom nav
    (`.mobile-bottom-nav`) names the tabs.
- **`body.nexa-wide-pane .s-tab-label { display:none }` /
  `body.nexa-wide-videos .s-tab-label { display:none }` were REMOVED and must not
  come back.** Those rails are columns of full-width rows, so hiding the label
  left five unlabelled 145x34 icon strips. That is what made the user report
  "connect no day show, same for settings" — the tabs were there and the panes
  rendered fine, but nothing on screen named them. The wide rails now explicitly
  set `display: block` on the label with the icon and text on one line
  (`flex-direction: row; gap: 10px; min-height: 42px`), and the selected row is a
  tinted background rather than a full-width blue bar.
- Labels are hidden ONLY below the desktop breakpoint
  (`@media (max-width:1023px) .s-tab-label { display:none }`) — keep exactly one
  rule doing that, or the wide rails lose their labels again.
- **The tablet row must stay an EVEN segmented control.** It used
  `justify-content: space-between` with `max-width: 46px` buttons, so 379px of
  row held five 46px icons and spread the remaining ~180px into four ragged
  gaps — the "scattered" look. It is now `justify-content: stretch` with
  `flex: 1 1 0` segments (no cap), so all five are the same 72px and the row
  reads as one control. Do NOT reintroduce a max-width on those buttons.
- A tab pane being "missing" is almost never the pane: `#tabPaneConnect`,
  `#tabPaneCommunity` and `#tabPaneSettings` all exist in `dashboard.html` and
  render (verified 28 Settings rows, Connect's 4 header/seg/search/list
  children). Check the nav that reaches them first.
- Verified with a Playwright matrix: 10 viewports (360/390/412 phone, 769/800/
  1023 tablet, 1024/1280/1440/1920 desktop) × all 5 tabs = 50 combinations, each
  asserting all five tabs present, labels visible and unclipped, equal widths,
  no viewport overflow, and the pane actually laid out.

## Launch splash: the mark sits on the WINDOW CENTRE (do NOT regress)
- **The launch mark is drawn FOUR times in a row and they must all agree on where
  it is:** (1) Android 12+ system splash (`windowSplashScreenAnimatedIcon`),
  (2) `nexa_window_bg.xml` (the pre-paint window layer-list), (3) the native
  splash `activity_splash.xml`, (4) the web splash `.nexa-splash`. Stages 1–2
  draw it **dead centre**; stages 3–4 used to centre a *column* (orb + wordmark
  + tagline + equaliser + "loading"), which put the orb about **half the text
  block's height ABOVE the centre — ~79dp/79px on an 844dp phone**. The mark
  therefore JUMPED ~79dp the instant the native splash replaced the window
  background. **That jump is the "shaking when the app opens" complaint** — it
  was never a blur or a GPU problem.
- **Web fix (`dashboard.css`, `.nexa-splash-inner`):** the column is
  `position: absolute; top: 50%; left: 50%` and lifted by
  `translate(-50%, calc(var(--sp-orb-h, 156px) / -2))`, so the ORB centre lands
  on 50%. `--sp-orb-h` is 156px and is overridden to **132px inside the
  `@media (max-width: 480px)` block** — if you change `.nexa-splash-orb`'s size
  you MUST change the matching token or the mark drifts off centre.
  Only the orb size is needed; do NOT derive the offset from the column height
  (it changes when the tagline wraps).
- **Native fix (`MainActivity.centreSplashOrbOnWindow()` + the `splashSpacer`
  view):** the layout leads with a `splashSpacer` (0dp) above the orb, and the
  text below is wrapped in a `splashText`-tagged block. Java sets the spacer to
  the text block's **measured** height, so the column becomes
  spacer + orb + text and the orb centre is `H/2 + (S-T)/2` = **H/2 when S == T**.
  Measured, not computed: the text height depends on font metrics and the user's
  font-size setting. The spacer is capped by the room left in the window so a
  short/landscape splash cannot push "loading" off the bottom. A spacer is used
  rather than root padding because the root is `fitsSystemWindows`, whose insets
  live in that same padding.
- **The intro fade must NOT run inside the APK** (`html.nexa-native
  .nexa-splash-inner { animation: none; opacity: 1 }`). The native layer is
  already fading OUT while the web layer would fade IN — two overlapping fades
  dip to half opacity in between, which reads as a flash at hand-off. At full
  opacity the native layer's own 260ms fade is one clean cross-dissolve.
- The **aurora blobs stay non-animated under `html.nexa-native`** (a drifting
  48px blur is re-rasterised every frame and reads as a shake) and the native
  blur stays reduced to 24px. Keep both.
- Regression suite: `node tests/splash-alignment.test.js` (15 checks — web
  anchoring, token/breakpoint agreement, native tags/spacer/measurement/retry,
  and CRLF). It reads the Android repo from `/tmp/na` and skips those checks
  when that checkout is absent.

## APK / WebView theme flash (do NOT regress)
- The web app **defaults to a LIGHT theme** (`#EDF1F7` page background). The native
  APK (`SFWebSolution/nexa-andriod`, `MainActivity.java` + `res/values/{colors,themes}.xml`)
  used to hard-code a DARK window/WebView background (`#0B0F19`) → the first frame
  flashed dark then snapped to light (the "dark something skipping" bug). The native
  `window_background` is now the light default and `windowLightStatusBar`/
  `windowLightNavigationBar` are set; the WebView gets `forceDarkAllowed=false` and
  `FORCE_DARK_OFF` so Chromium never auto-darkens the light page.
- `dashboard.html` has a **pre-paint inline script** (right after the stylesheets,
  before `<body>`) that reads the saved theme from `localStorage.nexaPrefs` and sets
  `data-theme="nexa"` on `<html>` before the first frame — so a dark-theme user never
  flashes light either. `setTheme()` later re-applies the same value.
- `.nexa-splash` is **theme-aware** (uses `var(--bg-0)` + `--sp-*` tokens) with a
  dark override under `:root[data-theme="nexa"]`. Do NOT put a hard-coded dark
  gradient back on the base `.nexa-splash` — that reintroduces the light-user flash.
- `setTheme()` notifies the native shell via `window.NexaAndroid.setTheme(themeName)`
  (JS bridge `addJavascriptInterface(..., "NexaAndroid")`); MainActivity repaints
  window/status/nav bars live and persists the choice to SharedPreferences, re-applied
  in `onCreate` before the page loads (no flash on cold start for either theme).
  No-op in a normal browser.
- **`setupWebView()` must NOT hard-code the WebView colour.** It used to call
  `webView.setBackgroundColor(Color.parseColor("#EDF1F7"))` — and because it runs
  AFTER `updateNativeTheme(...)` in `onCreate`, that literal overwrote the
  theme-aware background `updateNativeTheme` had just set. A dark-theme device
  therefore painted light on every cold start. It now calls
  `applyStoredThemeToWebView()`, which re-reads the persisted theme and paints
  the matching colour. Keep the two in step; a fixed literal here silently
  reintroduces the dark-user flash. Shipped as `android-theme-flash.patch`
  (APK 1.5.3 / versionCode 9).

## APK native launch splash — no grey cold-start flash (do NOT regress)
- **The grey was the window background, not the web splash.** From process start
  until the WebView painted, the only thing on screen was the flat
  `android:windowBackground` (`#EDF1F7` light / `#060C1E` dark). The web
  `.nexa-splash` cannot cover that gap because it does not exist until
  `dashboard.html` has loaded — seconds on a cold/slow connection. A **native
  splash** now covers it, drawn from the first frame and handed off to the web
  splash when the page paints.
- **Metrics are copied 1:1 from the web splash's PHONE block** (`@media
  (max-width: 480px)` in dashboard.html), because the APK is always a phone:
  `.nexa-splash-logo` **72px** (not the 84px desktop value), radius 22px,
  39px glyph; `.nexa-splash-name` **27px**/800; `.nexa-splash-tag` **11px**/600
  letter-spacing 2.8px; `.nexa-splash-inner` flex column **gap 20px**;
  `.nexa-splash-eq` 18px. A CSS pixel maps to 1dp in a WebView at default zoom,
  so these map directly to `dp`/`sp`. Measured against the live web splash:
  max **1px** vertical delta on every element. **If you change the web splash's
  phone metrics, change `activity_splash.xml` too** or the hand-off becomes a
  visible jump. `tests/native-splash.test.js` in the android repo asserts the
  match and will fail if they drift.
- **The 132dp orb box matters even though the rings are not drawn natively.**
  It is 30dp of transparent padding above and below the mark and is what
  positions the whole column; matching the logo alone puts the native column
  30dp lower than the web one. It is a plain `FrameLayout` stand-in.
- **The hand-off is `onPageCommitVisible`** (first painted frame), with
  `onPageFinished` as the fallback for cache-served loads where Chromium skips
  the commit callback. **`onPageStarted` must NOT reveal the WebView** — it
  fires before any pixels exist, and revealing there is exactly what exposed
  the grey band. The WebView now starts `android:visibility="invisible"` and
  `hideNativeSplash()` reveals it at the same moment the splash fades (260ms,
  matching the web splash's own fade), so there is never a frame showing
  neither.
- **`hideNativeSplash()` is idempotent** (`splashDismissed` flag) because
  `onPageCommitVisible` re-fires on in-app navigation and must not re-hide a
  WebView the user is using.
- **Every other path clears or re-arms it:** `onReceivedError` clears it (else a
  failed load leaves the logo up forever with the Retry button unreachable
  underneath); the Retry listener re-arms it so a retry looks like a cold start;
  and a restored WebView (`restoreState`) dismisses it immediately because a
  restored page never re-fires the commit callback. The progress bar is also
  gated on `splashDismissed` — a loading line drawn across the logo reads as a
  glitch.
- **Theme-aware, at runtime.** Nexa's dark mode is a *web* preference
  (`data-theme="nexa"`), NOT system night, so a `values-night` drawable alone
  cannot cover it: `applyThemeToNativeSplash(dark)` swaps between
  `nexa_splash_bg_dark` / `nexa_splash_bg_light`, called from
  `updateNativeTheme` (the `NexaAndroid.setTheme` bridge) so a live theme switch
  repaints the splash too.
- **`drawable-night/nexa_window_bg.xml` exists for a reason.** The window
  background had to become a branded layer-list (wash + mark) instead of a flat
  colour, but a `values-v31` theme **outranks** `values-night`, so putting the
  dark variant in `values-night/themes.xml` would be ignored on Android 12+.
  The night variant therefore lives on the DRAWABLE. Do not "simplify" this back
  into the theme files.
- **Android 12+ draws its own system splash** before the app window exists.
  `values-v31/themes.xml` points `windowSplashScreenBackground` /
  `windowSplashScreenAnimatedIcon` at our own wash + mark so the system splash
  and the native splash are the same image and the launch is continuous from
  the very first millisecond. The icon is `nexa_system_splash_icon.xml` (the
  badge inset into a 108dp viewport) because **the system masks that icon to a
  circle** — the full-bleed logo would have its corners clipped. `postSplashScreenTheme`
  is an androidx `core-splashscreen` attribute, not a platform one; it is
  deliberately absent.
- **The equaliser is ANIMATED, not static.** All five bars are full height in the
  layout — that is the web default too, and `nexaSplashEq` is what gives them
  their shape. Without the animation the native row renders as one solid block
  and the hand-off swaps a block for an equaliser. `startSplashEqualiser()`
  reproduces the web motion: 1.15s period, 120ms stagger per bar,
  `0.26 -> 1 -> 0.26` scaleY, pivoted at the bottom (`transform-origin: bottom
  center`). It is started with `post()` because the bars have no height until
  the first layout pass (reading `getHeight()` in `onCreate` gives 0, the pivot
  lands at y=0 and the whole row collapses), and cancelled by
  `stopSplashEqualiser()` in `hideNativeSplash()` so an infinite animation can
  never outlive the splash.
- Shipped as `android-native-splash.patch` (APK **1.6.1** / versionCode **11**).
  `NEXA_LATEST_APP_VERSION` in `app-main.js` must be bumped in the SAME commit
  that publishes the APK — `tests/invite-links.test.js` asserts the two match.
  **Bump the version for every splash rebuild.** The download URL is a fixed
  `latest` release tag, so re-uploading a changed build under an unchanged
  version leaves devices unable to tell them apart (1.6.0 shipped the static
  block, 1.6.1 the animated equaliser).

## Web splash: white flash + boot jolt (do NOT regress)
- **`index.html` is the real entry point** (`manifest start_url` is `/`), and its
  returning-user redirect used to run AFTER three render-blocking Firebase CDN
  scripts. On mobile data the white landing page painted and sat there for
  seconds before the handoff. The redirect is now the FIRST thing in `<head>`,
  ahead of every external script, and paints the destination colour before
  `location.replace`. Measured with all CDNs stalled: before, still on
  `index.html` (transparent → white) at 400/900/1500 ms; after, already on the
  dashboard at 400 ms. Do NOT move it back below the Firebase `<script>` tags.
- **The splash exit must not scale.** `.nexa-splash.nexa-done .nexa-splash-inner`
  used to add `transform: scale(1.07)` with a 500 ms transition, but the node is
  removed at 380 ms — the zoom was cut off mid-flight and read as a jolt on
  every app open. It is now an opacity-only cross-fade, and the teardown
  timeout must stay >= the 0.3 s fade. `tests/splash-boot.test.js` asserts both.
- **The splash font is declared inline.** It previously inherited its font from
  `dashboard.css`, so the wordmark and tagline first rendered in the UA default
  font and re-shaped when the 450 KB stylesheet landed (tagline 11 px → 10.245 px,
  wordmark 27 px → 27.8 px mid-boot). The inline first-paint block now repeats
  the `Plus Jakarta Sans` stack + tracking, so frame 1 and frame N agree. The
  reflow diff went from 15 differing declarations to 1 (the logo's idle
  animation).
- `nexa-voice-room.css` / `nexa-videos.css` (65 KB, neither surface visible at
  boot) load behind `media="print" onload="this.media='all'"` with a
  `<noscript>` fallback. Both are verified to land and apply.

## Recent modernization (2026-09)
- **Modern CSS layer (dashboard.css, dashboard.html, app-main.js, styles.css):** ADDITIVE "FLUID & MODERN 2026 POLISH" block appended to dashboard.css + a matching "MODERN POLISH — AUTH PAGES" block appended to styles.css (login/signup only; index/admin use their own styling). Dashboard polish uses @starting-style, clamp(), color-mix(), light-dark(), prefers-reduced-motion guard, ::selection, text-wrap: balance/pretty. Keep it additive — do NOT restyle the whole file.
- **Welcome popup (task 1):** Non-blocking re-engagement nudge. presence/{uid} lastSeen absence > RETURN_WELCOME_MIN_GAP_MS (2–3d) pops #welcomeBackModal (1200ms after load, once per RETURN_WELCOME_COOLDOWN_MS = 30d, mirrored in localStorage key nexa_return_welcome_seen storing epoch ms, no server writes))). "Invite friends" (returningWelcomeInvite) → getMyUsername() then copyReferralLink(. Markup at dashboard.html (~line 1084), JS at app-main.js (checkReturningUserWelcome, showReturningWelcome, dismissReturningWelcome), CSS in dashboard.css (welcome zone between "RETURNING-USER WELCOME" and "FLUID & MODERN"")). Do NOT delete interstitial </p> </div> closure lines in that zone — they're syntactic glue.
- **Icons:** lucide pinned @0.469.0 with jsDelivr UMD fallback (was @latest — drift risk). Un-icode modal close/back glyphs swapped to <i data-lucide> (x 14–20px, arrow-left 18–20px): story-close, notif-close x3(analytics, prompt-responses, notif-settings), status-modal-close x2(add-yours, status-share), modal-close(search), delete-chat-close, wallpaper-modal-close, askify-coming-close, welcome-back-close, info-back+info-close, profile-pic-back, user-profile-back, ai-back-btn, chat-back-btn, mc-icon-btn-back, view-once close(inline styles, font-size→<i>x> 20px). Ensure any NEW modal close/back uses <i data-lucide> + pinned loader, never raw ✕/←. (Story-close differs: no title attr — exact-string matches must be per-line.)
- **Toolchain quirk (critical for this repo):** heredocs + paren-dense python inline in terminal often get paren-dropped — author scripts via file_editor then run python3 script.py, never heredoc. Keep ONE action per line, use locals for nested prints (trailing ) corruption). Plain-ASCII marker )→() conversion + brace/paren audit scripts are the reliable authoring loop for CSS blocks. dashboard.html & dashboard.css use CRLF — preserve via the normalize step (python3 replace b'\r\n'→b'\n'→b'\r\n') after any file_editor edit or the whole file shows as changed in git diff.)


## Editable display name + @username — 30-DAY COOLDOWN (replaces the one-time lock)
- **Both identity fields are editable, and both are locked for 30 days after a change.**
  Display name and `@username` share ONE rule and ONE sheet. A change stamps
  `displayNameChangedAt` / `usernameChangedAt` (ms epoch) on `users/{uid}`; the field is
  locked until `stamp + 30d`. A field that has never been changed is editable immediately —
  that is what lets a new user set their name.
- **`usernameChangeUsed` is RETIRED (legacy read only).** It was the old permanent one-shot
  lock and recorded no timestamp. `nexaIdentityStampFromDoc()` treats a legacy `true` with no
  stamp as ALREADY EXPIRED, so existing users get the new periodic behaviour instead of
  staying locked forever (they could not change at all before, so nothing is lost). Never
  write `usernameChangeUsed` again — `saveIdentityChange()` stamps the new keys only, and the
  test suite asserts the flag is absent from every write. Do NOT resurrect the permanent lock:
  the owner explicitly asked for "locked for 30 days, then changeable again".
- **The cooldown maths lives in `nexa-identity-cooldown.js`** (`nexaIdentityStamp`,
  `nexaIdentityLockUntil`, `nexaIdentityCanChange`, `nexaFormatCooldown`), loaded as a classic
  script BEFORE `app-main.js` and listed in the SW `ASSETS_TO_CACHE`. It is pure (no DOM, no
  Firestore, `now` injected) so the 30-day boundaries are unit-testable without waiting a
  month. `nexaIdentityStamp` normalises number | Firestore Timestamp | `{seconds}` | ISO
  string, and returns 0 for anything unreadable — a corrupt stamp must never lock anyone out.
- **The lock is PER FIELD.** Changing your display name must not lock your username. Each
  field reads its own stamp key; `NEXA_IDENTITY_FIELDS` in `app-main.js` is the single table
  mapping field -> `{label, stampKey, legacyKey, valueKey}`. Adding a third identity field
  means adding a row there, not a third copy of the logic.
- **The lock is re-checked at WRITE time, not just when the sheet opens.** The sheet can sit
  open while the same account changes that field from another device; `saveIdentityChange()`
  re-reads the doc and refuses with the remaining time. Keep that re-check — a mutation test
  covers it, and it is the only thing preventing a stale sheet from double-stamping.
- **`#changeUsernameModal` is now GENERIC** — it edits whichever field
  `openIdentityEditor(field)` selected (`#cuuTitle`, `#cuuSubtitle`, `#cuuAt`, `#cuuHint`,
  `#cuuIcon` are all driven from JS). Entry points are `openChangeNameModal()` /
  `openChangeUsernameModal()`; `saveIdentityChange()` does the write and
  `saveUsernameChange()` is kept as an alias so older inline handlers still resolve.
- **Display name writes touch three places:** the users doc (`displayName` +
  `displayNameChangedAt`), the Firebase Auth profile (`updateProfile`), and the local chrome
  (`#myName` + `updateSavedAccountProfile`). A handle change touches ONLY the users doc — it
  must not write `displayName` or re-stamp `displayNameChangedAt` (and vice versa).
- Uniqueness is enforced by `where("username","==",newUsername).limit(2)` (single-field
  equality -> auto index, no composite needed); usernames are stored lowercase. Format:
  `NEXA_USERNAME_RE = /^[a-z0-9_]{3,20}$/`, display name 2-32 chars
  (`NEXA_DISPLAY_NAME_MAX`). The users `update` rule is already owner-only, so NO
  firestore.rules change is needed.
- UI: both rows in Settings -> Personal Info (`#changeNameBtn` / `#changeUsernameBtn`) carry a
  `.nx-row-sub` line that shows either "You can change this every 30 days" or
  "Locked — change again in N days". The old `.nx-row-lock` padlock on the display-name row is
  gone. `.nx-row-sub` uses `var(--text-2)` (not `--text-3`) so it clears WCAG AA in the light
  theme (measured 7.8:1 light / 9.6:1 dark; `--text-3` was 4.2:1, just under).
- Reads are one-off (profile paint + sheet open + save re-check), never listeners — keep it
  lean for the Spark quota.
- Tests: `tests/identity-cooldown.test.js` (45 checks, pure arithmetic incl. the 30-day
  boundary, timestamp shapes, and the per-field split) and
  `tests/identity-edit.browser.test.js` (50 checks, real Chromium against the real handlers
  with Firestore faked, asserting exactly which keys are written). Mutation-verified: stamping
  the wrong field, skipping the write-time re-check, making the lock permanent, and treating
  the legacy flag as a lock are all caught.

## Starter tabs (bell + tray + drawer) — rule-safe design
- Starter tabs are PERSONAL (WhatsApp-style). The array lives ONLY on `users/{me}.starter` as `[{uid, t}]`;toggle/dismiss/cleanup write THE OWN DOC ONLY. Firestore rules make `users` updates owner-only — NEVER batch-write `users/{theirUid}` (the old "mirror on their side" design would be DENIED → "Couldn't update Starter”). No new collections or rule deploys needed.
- TTL: `NEXA_STARTER_TTL_MS` 24h;`getStarterTabsFromCache()` filters stale + garbage-collects on own doc (cheap,write-own-only。 `NEXA_STARTER_CAP` 4 most recent。
- Presence tri-state via `starterStatusFor(uid)` reusing the shared `userPresenceCache` + `isUserOnline()` freshness: online(green dot), today(yellow,and away(days label。 Tray/drawer/bell markup lives in `dashboard.html`;styles `.starter-*` / `.sd-action-*` in `dashboard.css`;boot call `loadStarterTray()` right after `checkReturningUserWelcome()`。
- Welcome popup logic verified headless in Node (stale-2.5d shows,30d cooldown,presence-fallback-to-last_login())` — 4/4 scenarios pass。



## Toolchain quirk: authoring `)` parens get dropped/corrupted when authoring long blocks
- Writing big JS/CSS blocks through the `file_editor` tool AND through heredoc-to-stdin repeatedly DROPS/converts `)` (plus `  ` / `,and `,1:` fragments(`. Node --check + brace/paren balance are the ground truth;comments containing parens also false-positive the paren count。
- RELIABLE LOOP: author with placeholder chars `«`/`»` for parens in temp file → convert via `python3 -c` single-line → per-line brace/paren audit via bash `grep -o '('`/`')'` counts (subprocess-heavy on >8k lines.）→ append binary CRLF-safe via `python3 -c` (check `b'\r\n' in base` first）. For small patches prefer surgical `sed` line-delete/replace or file_editor on short unique strings,then node --check。
- dashboard.css factual state: total parens are uneven ONLY inside comments(parser-fine);comment text with parens shifts the raw count — use brace balance(`{`==`}`) as the validity gate,not raw paren equalsofar。

## Connect cards are IDENTITY-ONLY (do NOT re-add an activity feed)
- A Connect card shows the name, the `@handle` and the action row. It must NOT
  show the last message, its timestamp, a presence dot, or "last seen". Connect
  is a directory, not an inbox: surfacing activity there leaks who is online and
  what was last said, and the owner asked for a clean card.
- `connectPresenceLine()` was DELETED and the presence tiebreaker was removed
  from `renderConnectDiscover` / `renderConnectConnected` sorts — presence is no
  longer rendered, so ordering by it would reshuffle the list for a reason the
  user cannot see. Both sort by recency of request/conversation, then name.
- The `request` variant keeps its own age ("Wants to connect · 2h ago"): that
  describes the REQUEST, not the person's activity. Keep it.
- The unread badge (`.nx-cc-unread`) stays — it is per-conversation state you
  own, not a leak about them.

## Biometric app lock (fingerprint / Face) — capability-gated, native in the APK
- **The fingerprint row (`#appLockBioRow`) is gated on DEVICE CAPABILITY, not on
  an existing App Lock.** It used to render only when App Lock was already on, so
  the feature was undiscoverable and unenableable for anyone who had not already
  set a PIN. `updateAppLockToggleUI()` now shows it whenever
  `biometricSupported()` resolves true, and hides it otherwise.
- **Tapping it with no App Lock yet runs the PIN setup with biometrics at the
  end** (`openAppLockBioSetupModal()` → `startPinSetup(true)`). The PIN stays
  MANDATORY: it is the only fallback when a sensor fails or is removed, so
  biometrics are never a standalone unlock. `toggleLockBiometric()` guards the
  same way (no lock ⇒ start PIN setup, never try to verify against a missing
  hash).
- **Android WebView does NOT implement WebAuthn.** `isUserVerifyingPlatformAuthenticatorAvailable()`
  is absent inside the APK, so the pure-web path always reported false and the
  row never appeared on the platform most people install. `biometricSupported`,
  `registerBiometric` and `verifyBiometric` now prefer `window.NexaAndroid`
  (`canUseBiometrics` / `verifyBiometric`) and only fall back to WebAuthn in a
  browser. `_nativeBioBridge()` is the single detection point.
- **The bridge answers ASYNCHRONOUSLY through JS callbacks**:
  `window.__nexaBioCapability(bool)` and `window.__nexaBioResult(bool)`. Both web
  call sites are bounded by a timeout (2500ms capability, 60s prompt) that
  resolves `false`, so a silent/dead bridge hides the row or fails the unlock
  instead of hanging the UI forever.
- **Native enrolment = verify-then-mark.** The OS owns fingerprint enrolment
  (Settings → Security), so there is no credential to create natively:
  `registerBiometric()` runs one successful prompt and stores
  `APP_LOCK_CRED_KEY = 'native'`. Browsers still create a real WebAuthn
  credential and store its id.
- Native side lives in `android-biometric-lock.patch` (repo root, applied to
  `SFWebSolution/nexa-andriod`): `androidx.biometric:biometric:1.1.0`,
  `BiometricPrompt` with `BIOMETRIC_WEAK`, `canUseBiometrics()` requiring a
  secure keyguard + fingerprint hardware. Registered in
  `tests/invite-links.test.js` `patchOrder`; the chain must end at the currently
  published `versionName`.
- Tests: `tests/biometric-unlock.test.js` (20) runs the REAL functions in a vm
  with both transports stubbed — including cancellation and both timeout guards.
  It was verified to fail when the bridge is ignored. `chat-lock-biometric` (28)
  covers the row gating and the PIN-required fallback.

## Connect tab — connection-gated 1:1 chat + stories
- New tab (after Stories) where ALL users appear; you send a Connect request and the recipient accepts before they show in the 1:1 Chats tab. Tab order: Chats · [voice] · Stories · Connect · Community · Settings.
- **Firestore `connections` collection**, one doc per pair, id = the two uids SORTED and joined with `_` (`connKey`). Fields `members:[uidA,uidB]`, `from`, `to`, `status:"pending"|"accepted"`, `createdAt`, `updatedAt`. Client listener is a SINGLE `where("members","array-contains",myUid).onSnapshot` (single-field auto-index, NO composite index) feeding global `myConnections` (otherUid -> record). Do NOT open a listener per contact.
- **`firestore.rules` `connections` block** (must be DEPLOYED): read = member only; create = `from==auth.uid`, `to` in `members`, `to!=from`, status pending|accepted; update = ONLY the recipient (`auth.uid == resource.data.to`) changing only `status`/`updatedAt` (members/from/to must be unchanged); delete = either member. `getConnectionWith(uid)`/`isConnectedTo(uid)` (accepted only) are the client helpers.
- **Auto-connect migration** (`maybeMigrateExistingChats`, one-time per uid via `nexa_conn_migrated_<uid>`): everyone you already exchanged a chat with is written as an `accepted` connection so existing conversations aren't lost. It SKIPS any uid already in `myConnections` (accepted OR pending) — overwriting an existing pending doc is DENIED by the rules. Runs from the connections listener so `myConnections` is populated first.
- **1:1 Chats tab is connection-gated:** `renderUsers()` filters to `isConnectedTo` + self-chat, and is a thin wrapper over `renderUserList(list)` (which owns the sort/self-pin/paint). Chats-tab search is scoped to connections via `renderSearchResults()`; global discovery lives in the Connect tab (`#connectSearch` -> `renderConnectDiscover`). The instant-paint fallback in dashboard.html also filters by cached `nexa_connections_<uid>` (accepted only) so there's no flash of non-connections.
- **Stories are connection-gated:** `renderStoriesBar`, `renderStoriesTab`, `updateStoryTabDot`, and `openStoryViewer` all skip non-connections (client-side; the `status` rules still allow any signed-in read — hardening the rules is a future option).
- **Connect tab UI** (`#tabPaneConnect`) has THREE views, in this order: **Connected** | **Requests** | **Discover** (`switchConnectSubTab`, driven by `CONNECT_VIEWS`). `activeConnectSubTab` defaults to `'connected'` and the markup's initial `.active` pane is `#connectConnectedView` — keep the two in step or the tab opens blank.
  - **Connected** (`renderConnectConnected`) — only `isConnectedTo` (accepted). This is "people you can message right now". Sorted by `latestMsgTime` desc, then online, then name. Actions: Message + `⋯`.
  - **Requests** (`renderConnectRequests`) — incoming ("Wants to connect") then "Sent", each with a count chip. Accept/Decline, or Cancel for outgoing.
  - **Discover** (`renderConnectDiscover`) — everyone you have **NOT** connected with (`!isConnectedTo`). Anyone mid-request stays here with a "Requested" chip so searching a handle you just requested doesn't look like they vanished. Sort: has-request-in-flight first, then online, then name.
  - Search is one predicate (`connectMatchesQuery`: `@handle` exact/prefix with display-name fallback; otherwise name/handle/phone digits) shared by Connected and Discover. `searchConnectUsers()` repaints **whichever view is open** — do NOT point it at Discover unconditionally, that repaints the wrong list while you type in Connected. The search box (`#connectSearchWrap`) is hidden on Requests.
- **Connect cards** (`connectCardHtml(user, variant, opts)` in app-main.js, `.nx-cc*` CSS appended at the end of dashboard.css): channel-style card with a **cover strip** whose gradient comes from `connectAccent(uid)` (deterministic per uid, so a person keeps one colour on every device), initials watermark, avatar overlapping the cover with an online dot, name, and a meta line that changes per variant (last-message preview + relative time + unread badge for connected; "Wants to connect · 2h ago" for requests; presence + handle for discover). Buttons are 40px tall — don't shrink them back below a comfortable tap target.
- **Card tap opens an action sheet** (`openConnectCardMenu` / `closeConnectCardMenu` / `handleConnectMenuBackdrop`, overlay `#connectMenuOverlay`), offering profile / message / voice / video / disconnect (or connect / accept / decline / cancel depending on the relationship). `connectMenuDisconnect` goes through `nexaConfirm` first.
- **Every uid interpolated into an inline `onclick` goes through `safeId()`** — `escapeHtml` alone does not stop a crafted id from closing the attribute. Same rule the reply-quote jump already followed. A test in `tests/connect-tabs.test.js` fails if this regresses.
- **No new Firestore listeners or reads.** All three views read `myConnections` + `allUsersData` + `latestMsgTime`/`latestMsgText` + `userPresenceCache`, which are already in memory. Keep it that way — the Spark quota history is the reason.
- Old flat-row CSS (`.connect-item`, `.connect-btn*`, `.connect-info/name/handle/action`, `.connect-section-title`) was deleted with the redesign; `.connect-subtab*` is KEPT because the Moments tab still uses it.
- **Green update dot** (`.connect-tab-dot` on `sTabConnect` + `navBtnConnect`): `updateConnectTabDot()` shows it for a new incoming pending request or an accepted outgoing request newer than `nexa_connect_seen_<uid>`; opening the Connect tab (`switchTab('connect')` -> `markConnectRequestsSeen`) clears it.
- **Connect requests push a notification** (category `connections`): `sendConnectRequest` -> recipient, `acceptConnectRequest` -> requester. See "Push coverage". The dot is the in-app signal; the push is the out-of-app one.
- Actions: `sendConnectRequest` / `acceptConnectRequest` (recipient flips status) / `declineConnectRequest` / `cancelConnectRequest` / `disconnectUser` (both delete the doc) / `openConnectedChat(uid)` (switches to Chats and selects). Accept just shows the person in the 1:1 list — no auto-open.
- **Channels are NOT message-forward targets.** The Forward modal lists contacts (accepted connections) + groups only. A channel is a broadcast feed where only the owner/admins may post, so a follower must never be able to push a message into one. `renderForwardTargets` no longer adds `myChannels`, and `executeForward` skips a `channel` target (`continue`) instead of writing a `channels/{id}/posts` doc. Do NOT re-add channels to the forward list.
- **Every contact picker is connection-gated (not just chat/stories/Live).** Only ACCEPTED connections (`isConnectedTo`) may be picked for: message Forward targets (`renderForwardTargets`), the "Invite to Group"/"Invite to Channel" picker (same forward modal via `openInvitePicker`), Create-Group members (`renderCreateGroupContacts`), and Add-Member-to-Group (`renderAddMemberContacts`). `sendGroupInviteToChat`/`sendChannelInviteToChat` ALSO re-check `isConnectedTo(contactUid)` server-side and refuse with "You can only invite your connections". Do NOT re-widen any of these to `allUsersData` — a stranger must never be forwardable-to or invitable into a group/channel. The Voice Room/Live invite list is gated too (`renderUserInviteList` -> `isConnection`).
- dashboard.html & dashboard.css & app-main.js are CRLF — after editing run the normalize step or the whole file shows as changed.

## Channel feed auto-open + "2nd open shows nothing" fix (app-main.js)
- **The last opened channel auto-reopens on app open**, exactly like the last 1:1
  chat (`maybeReopenLastChat`). `selectChannelFeed()` stamps `nexa_last_open_channel_<uid>`
  (+ a `nexa_last_channel_ts_<uid>` timestamp); `maybeReopenLastChannel()` reads it and
  calls `selectChannelFeed()` with the matching entry from `myChannels`/`discoverChannels`.
- **Channels aren't loaded at boot**, so the boot call is a no-op on the first try. It is
  retried from `listenMyChannels()`'s snapshot (where `myChannels` is finally populated),
  and gated by `nexaChannelReopenChecked` so it runs **at most once per app open** — a
  later channels snapshot must never yank the user back into a feed they left. `selectChat()`
  also sets `nexaChannelReopenChecked = true` so opening a chat settles it.
- **Precedence vs the last chat:** both are "reopen" targets, so the more recent one wins.
  `setLastOpenChat()`/`setLastOpenChannel()` each write a `..._ts_<uid>` stamp;
  `lastOpenChannelIsNewer()` compares them. `maybeReopenLastChat()` bails (and un-checks the
  channel flag) when a channel is newer; `maybeReopenLastChannel()` bails when the chat is newer.
  Do NOT drop the timestamp compare or both would open on top of each other.
- **"Channel messages not showing (2nd open)" root cause:** `loadChannelPosts()` paints the
  "Loading broadcast posts…" placeholder, then its `onSnapshot` compares the fresh snapshot
  against `window._nexaChannelPostsCache`. Re-opening the SAME channel produced an identical
  snapshot → the reactions-only fast path `return`ed early **without rendering**, leaving the
  loading text stuck forever (and an empty channel did the same via `0 === 0`). Fix (current
  code): `loadChannelPosts()` resets `window._nexaChannelPostsCache = null` and stamps
  `window._nexaChannelPostsChannelId = channelId` on every open, the snapshot handler bails if
  that marker no longer matches (a slow snapshot from a channel you left), and the delta
  shortcut now requires `posts.length > 0`. The optimization still applies to genuine
  live reaction updates on an already-open channel. Do NOT remove the cache reset or the
  `posts.length > 0` guard.

## "Live" rooms — rename + connections-only gating
- The multi-user audio feature formerly called "Voice Room / Voice Chat" is now **"Live"** in all user-facing copy (room header, mini bar, invite modal, toasts, and the `index.html` marketing page). Internal identifiers are UNCHANGED and must stay: file `nexa-voice-room.js`, class `NexaVoiceRoomManager`, CSS `nexa-vr-*`, Firestore `voice_rooms` + `voice_invites`, the `?voiceroom=` URL param, and BroadcastChannel names. Renaming the URL param would break every shared join link.
- **Inviting AND joining are connections-only** (same gate as 1:1 chat + stories). `renderUserInviteList()` filters `getActualUsers()` through `this.isConnection(uid)`, `sendInvite()` refuses non-connections, and `canJoinRoom()` returns a reason string (`'ok' | 'no-connection' | 'not-invited' | 'no-room' | 'error'`) — a valid invite LINK no longer lets a non-connection in (the host still passes via `hostId === uid`). `joinRoom()` toasts "Connect with the host first…" for `no-connection`. Do NOT revert `canJoinRoom` to a boolean.
- `isConnection(uid)` (nexa-voice-room.js) prefers `window.isConnectedTo` and falls back to the cached `nexa_connections_<uid>` localStorage map, so gating works even if `app-main.js` hasn't finished loading.
- **Starting your own room is NOT gated** (it's your room); only inviting/joining is. There is no "Start a room" entry in the Connect tab by design.

## Echo in Live rooms — do NOT regress
- **`initMicrophone()` must pass the Chromium `goog*` AEC flags**, not just the
  bare `echoCancellation:true`. The bare flag alone does not reliably engage
  Chromium's hardware echo canceller, so speaker output leaks back into the mic
  and callers hear themselves. The `audioConstraints` object includes
  `googEchoCancellation`, `googEchoCancellation2`, `googNoiseSuppression`,
  `googAutoGainControl`, `googHighpassFilter` (same set as
  `NEXA_AUDIO_CONSTRAINTS` in app-main.js). Keep them on every audio capture.
- Remote audio plays ONLY through the hidden `audio[id^="audio_"]` element.
  Live rooms are voice-only now, so there is no second playback path — but if a
  `<video>` is ever added back it MUST be `muted`, or that stream's audio plays
  twice and sounds like echo.

## PWA service worker caching (firebase-messaging-sw.js) — do NOT regress
- The service worker caches `dashboard.html`, `nexa-voice-room.js`/`.css`, `app-main.js` etc. If first-party JS/CSS is served Stale-While-Revalidate, **the first load after every deploy runs the PREVIOUS version** — so a pushed fix silently doesn't apply until a second reload (this is exactly why "the echo is still there" / "the layout is still broken" after a fix was deployed). First-party `.js`/`.css` are now NETWORK-FIRST (falling back to cache only when offline); HTML navigations were already network-first.
- `CACHE_NAME` must be BUMPED on each release (`nexa-v10-preview` → `nexa-v11-comments`): `activate` deletes every cache whose name differs, so bumping purges the stale copy on existing devices. Do NOT leave the cache name unchanged across releases.
- When adding a new first-party script/style to the page, add it to `ASSETS_TO_CACHE` too (currently `nexa-voice-room.css` + `nexa-voice-room.js` are listed).

## Live rooms are VOICE-ONLY (video was removed — do NOT re-add it)
- The video half of Live was **deleted outright**, not just hidden. Gone from
  `nexa-voice-room.js`: `roomMode` / `isCameraOn` / `remoteStreams` /
  `maxParticipantsVoice` / `maxParticipantsVideo`, `isVideoRoom()`,
  `capForMode()`, `modeLabel()`, `toggleCamera()`, `chooseMode()`,
  `closeModeChooser()`, `renderVideoUI()`, `videoTileHtml()`,
  `playRemoteVideoStream()`, `reapplyRemoteVideos()`, `attachLocalSelfVideo()`,
  and the `nexaVrCamBtn` / `nexaVrModeModal` markup + listeners. Gone from
  `nexa-voice-room.css`: every `.nexa-vr-mode-*`, `.nexa-vr-grid-video`,
  `.nexa-vr-video-card`, `.nexa-vr-card-video*` rule and the video-only phone
  media queries. Capacity is a flat `this.maxParticipants = 10`.
- `initMicrophone()` captures `video: false` — never request a camera. Do not
  reintroduce a `wantVideo` branch or the camera-failure audio fallback.
- `startRoom(roomTitle)` no longer takes a `mode` arg and the room doc no longer
  writes `mode`. `joinRoom()` deliberately **ignores a legacy `mode:'video'`**
  on an old room doc and joins as audio, so rooms created before the removal
  still work. Keep that tolerance.
- `openModeChooser()` is kept as the single entry point the delegated
  `.start-voice-chat-btn` handler calls; it now just calls `startRoom()` (and
  expands the overlay if a room is already active). The name is vestigial —
  renaming it means updating the click handler too.
- Tests: `node tests/live-room-voice-only.test.js` (17 checks — no leftover
  video symbols/ids/CSS, `video:false`, 10-peer cap, direct start, legacy-room
  tolerance, FAB markup/placement/CSS, and per-file CRLF integrity).

## Round Live-room launcher (`.live-fab`, dashboard.html + dashboard.css)
- ONE round floating button (`#liveFabBtn`, `.live-fab.start-voice-chat-btn`)
  pinned bottom-right of the chat list — the WhatsApp FAB pattern. It replaced
  BOTH the `.s-tab-btn` radio button in the sidebar tab strip and the
  `voice-chat-start-strip` text pill, which are gone; do not bring either back.
- It lives **inside `#tabPaneChats`**, after `#users`, so it disappears with the
  pane on every other tab. Don't hoist it to `.sidebar` level — that shows it on
  Stories/Connect/Community/Settings too.
- `position:absolute; right:18px; bottom:18px; 52px square; border-radius:50%`.
  Its containing block is `.tab-panes-container` (the nearest positioned
  ancestor) — `border-radius:50%` on the 52px square is what makes it round.
- **There is deliberately NO `@media (max-width:768px)` `bottom` override.** On
  mobile `.sidebar` already reserves the 62px `.mobile-bottom-nav` via its own
  `padding-bottom:62px`, so the pane already ends above the nav. Adding a second
  offset double-counts it and floats the button ~94px up (measured in a real
  browser at 390×844). If the mobile offset is ever needed, remove the sidebar
  padding first.
- `.tab-pane #users { padding-bottom: 84px }` keeps the last contact scrollable
  clear of the FAB. Verified pinned (constant `fabTop`) through both list
  scrolling and pane scrolling, and non-overlapping with contact rows.
- FAB hover/active motion is behind a `prefers-reduced-motion` guard.

## Read-quota cache (app-main.js) — the read-once-and-remember layer
- `nexaCacheRead/Write/Clear/Fetch/FetchSync/ClearAll` (right above `linkify`)
  is the single localStorage cache used by every new read-heavy surface
  (profile, follow lists, reports). Key prefix `nexa_cache_`, entry shape
  `{v, t}`. `nexaCacheFetch(key, ttlMs, fetcher)` returns the cached value
  INSTANTLY when fresh and only runs `fetcher()` when stale — a cache hit costs
  ZERO Firestore reads. `nexaCacheClearAll()` runs on logout so a different
  account on the same device never sees the previous user's cached data; it
  only ever touches `nexa_cache_*` keys. Use this helper for any new
  read-once surface instead of opening a listener or a fresh `get()`.
- Tests: `node tests/cache.test.js` (18 checks — TTL, staleness, corrupt-JSON
  safety, quota-throw safety, and that a fresh hit does NOT call the fetcher).

## Header bell + my-profile button (dashboard.html `.nx-head-actions`)
- The sidebar `.top` header has an actions row (`.nx-head-actions`) to the RIGHT
  of the `.nx-brand` wordmark: a **bell** (`#nxBellBtn`) and a **profile**
  button (`#nxProfileBtn`). The bell opens the EXISTING
  `openNotificationHistory()` (localStorage-backed → zero reads/writes); its
  unread badge `#nxBellBadge` is painted by `updateNotificationHistoryBadge()`
  (which now fills BOTH the Settings pill and the header badge) and
  `recordNotificationHistory()` calls `nxRingBell()` for a local ring pulse.
  The profile button calls `openMyProfile()` (reads the loaded users cache — no
  Firestore read) and hides the call/message/block action row for self-view;
  `openUserProfile()` restores that row for other users.
- `#myPic`/`#myName` stay hidden in the DOM (many code paths read them) — the
  header buttons are the visible affordances. Do NOT re-add a clickable avatar.

## Reports — Settings → Report a problem → admin dashboard (do NOT regress)
- **ADMIN INBOX IS "COMING SOON" AGAIN (2026-11).** `admin.html`'s Reports section
  is a static placeholder (`.report-soon-card` + a "Coming soon" pill, no
  `#reportList` / `#reportFilter` / `#reportOpenCount`). The JS was REMOVED —
  `loadReports` / `renderReports` / `setReportStatus` / `focusUserFromReport` /
  the local `esc()` / `reportFilterStatus` / `adminReports` are all gone, and
  `initDashboard()` no longer calls `loadReports('open')`. This is why the admin
  panel no longer shows the "Reports unavailable — backend not reachable" error:
  it simply doesn't call the backend. **Do NOT re-add the admin inbox or the
  `adminFetchGet` call until the report pipeline is actually deployed.** The
  backend endpoints (`GET /api/admin/reports`, `POST /api/admin/report-status` in
  `server/admin-api.js`) and the `reports` collection/rules are UNCHANGED and
  stay ready for the future wiring — the `adminFetchGet()` helper is kept too.
- The user-facing half still ships: `#reportProblemRow` → `openReportModal()` and
  `submitReport()` writing to the `reports` collection. That part is NOT affected
  by the admin-side "coming soon" state.
- The old "Coming Soon" report card is GONE. `#reportProblemRow` now calls
  `openReportModal()`, opening a real composer (`#reportModal`) with category
  chips (bug/safety/idea/other), a 2000-char textarea (+ live counter), and an
  optional screenshot (`uploadFile` → Cloudinary). `submitReport()` writes to
  the **`reports`** collection with `{uid, name, category, text, mediaUrl,
  context, createdAt, status:"open"}`; `context` carries app version / platform
  / active tab / UA (non-identifying) so bugs are reproducible.
- **`reports` is write-only from the browser**: the rule allows `create` by the
  owner (uid match + text 1..2000 + category string + `status=='open'`) and
  `allow read: if false` — nobody (not even the reporter) can read it from the
  browser, because admin.html signs in ANONYMOUSLY and any browser read rule
  would expose every report to every user. `update`/`delete` are also false.
- The admin reads them through the backend Admin SDK:
  `GET /api/admin/reports?status=open|resolved|all` and
  `POST /api/admin/report-status {id,status}` (both admin-token-gated, in
  `server/admin-api.js`). `admin.html` has a **🚩 Reports** section
  (`#reportList`, `loadReports`/`renderReports`/`setReportStatus`, an open-count
  pill, Open/Resolved/All filter, and a "View user" jump to the user search).
  It degrades visibly when the backend is unreachable. **Deploy
  `server/admin-api.js` to nexa-backend and `firebase deploy --only firestore`
  for reports to work end-to-end.**

## Full profile page + follow system (app-main.js, dashboard.html/css)
- **One profile surface for self AND others**: `#nxProfilePage`
  (`.nx-profile-overlay`, z-10200) — cover, avatar, `@handle`, Following /
  Followers / Videos / Likes stats, bio, link, a Videos | Saved grid, and action buttons.
  `nexaProfileOpen(token)` (async, resolves uid OR `@username`) and
  `nexaProfileShow(user)` are the entry points. The OLD `#userProfileModal` is
  still in the DOM for legacy callers, but `openUserProfile()` and
  `openMyProfile()` now DELEGATE to `nexaProfileShow(...)` — do NOT re-add a
  second profile surface; extend this one.
- **Read discipline (the whole point):** the shell renders from the already
  loaded `allUsersData` (ZERO reads); the Following/Followers stats come from
  the denormalised `users/{uid}.followCounts` (ZERO reads); the **Videos stat is
  the LOADED grid's length** — there is no `videoCount` field on `users/{uid}`,
  and the grid loader (`nexaLoadVideoGrid`) owns that number, so don't write it
  from the counts-refresh path; the Videos grid is cache-first via
  `nexaCacheRead('video_grid_<uid>')` and only opens ONE
  `videos.where('uid','==',uid)` listener while the profile is open
  (unsubscribed in `closeNexaProfile`); there is NO liked-videos grid — the
  Likes STAT is a single read-only sum over that user's videos
  (`nexaLoadProfileLikes`). `_nexaProfileRefreshCounts()` is a ONE-doc read used only when the
  directory has no counts yet. Keep it that way.
- **`@handle` == the existing `username`** (unique, lowercase, one-time change
  from Settings → Personal Info). Profiles resolve by `username` OR uid
  (`nexaResolveUser`). Deep link: `dashboard.html?profile=<username|uid>`
  handled by `checkProfileUrlParam()` at boot; `nexaShareProfile()` builds that
  URL. Don't add a second handle field.
- **Follows** live in the `follows` collection, doc id `<follower>__<following>`,
  `{follower, following, status:'pending'|'accepted', createdAt, updatedAt}`.
  A follow is asymmetric and low-friction: public accounts (no
  `followPolicy:'approve'`) auto-accept; others start `pending`. Counts are
  denormalised onto `users/{uid}.followCounts.{followers,following}` so the
  profile stats never cost a read — the users `update` rule therefore allows a
  non-owner to touch ONLY `followCounts` (alongside the existing
  `referralCount`/`referrals` referral credit). ONE listener pair
  (`startFollowsListener`: `follower == me` and `following == me`) fills
  `_nexaFollowsMap` / `_nexaFollowsBackMap`; `nexaRelationshipWith(uid)` reads
  those maps (no per-profile read). Pending incoming follows surface as a
  "Follow requests" section in the Connect → Requests list
  (`acceptFollowRequest` / `declineFollowRequest`) and light the Connect dot.
- **Video management lives on the profile**: your own tiles carry edit/delete
  buttons (`.nx-pv-manage`) wired to the existing `nexaVideosEdit` /
  `nexaVideosDelete`. The Settings → My Videos sub-page is retained as a
  fallback — do NOT delete it, but it is no longer the primary surface.
- **Liked mirror (data only, no UI):** `doLike()` in `nexa-videos.js` still
  mirrors every like into `users/{me}/liked_videos/{videoId}` (`{videoId, uid,
  caption, thumbUrl, videoUrl, music, at}`) and deletes it on unlike. NOTE: this
  mirror no longer backs any tab (the Liked tab was removed) — it is kept as a
  per-user record; the profile's Likes STAT sums the denormalised `likes` on the
  `videos` docs instead. Rules: `users/{uid}/liked_videos/{videoId}` read =
  signed-in, write = owner.
- The video feed's author row (`.nv-author-tap`) opens `nexaProfileOpen(uid)`.
- **Rules to DEPLOY** (`firebase deploy --only firestore`): the `follows` block
  (create self-sourced + validated, update limited to `status`/`updatedAt` by
  either party, delete by either party) and the `liked_videos` subcollection
  rule, plus the widened users `update` (`followCounts`). Also bump the SW
  `CACHE_NAME` (`nexa-v13-profile`).
- A grid tile with no stored thumb falls back to a Cloudinary frame-0 poster
  (`nexaCloudThumb(v.videoUrl)` — `so_0,w_540` + `.jpg`), and to a
  `.nx-pv-fallback` video glyph when even that isn't possible.
- `nexaWatchVideo(id)` CLOSES the profile, then switches to the Moments tab and
  the Videos sub-tab BEFORE `NexaVideos.openFocus(id)` — the feed renders inside
  the Moments > Videos pane, so without the tab switch `openFocus` painted into a
  hidden pane and a profile-tile tap looked dead. Keep the tab switch.
- Tests: `tests/profile-follow.test.js` (8 — the `nexaRelationshipWith` branch
  logic) and `tests/profile-render.test.js` (39 — extracts the REAL profile
  module into a `vm` with a DOM stub and asserts what gets painted: name,
  `@handle`, avatar, cover, bio, link, stats, the action buttons per
  relationship, self-profile actions, grid tiles, cold-cache tab switching).
  Both were mutation-checked (they fail when the relationship branch is
  broken). Plus profile assertions in `tests/invite-links.test.js`.

## App identity — Nexa is a social app, not "just chat" (2026-11)
- `index.html` title/description/keywords/OG/Twitter/hero/feature-grid/FAQ/footer
  were broadened from "messenger" to **chat + Moments + short videos + profiles
  you can follow + live rooms**. Two feature cards were added (Short videos,
  Your profile & followers). The dashboard splash tagline is now
  `Chat · Moments · Video · Live` (was `Messenger`). The app NAME stays **Nexa**
  and internal identifiers / the APK package / `nexa-qydr.onrender.com` are
  UNCHANGED — only the marketing copy broadened.

## Video comments — like · reply · notify (do NOT regress)
- The video comment sheet (`nexa-videos.js`, `#nvCommentsSheet`) is a full
  interaction surface: each comment has **Like** (heart + count), **Reply**,
  **Copy**, and **Delete** (own comments only). It used to be text + delete only.
- **Copy** (`copyComment(cid)` → `copyText()`) puts the comment's text on the
  clipboard, reusing the SAME `navigator.clipboard` + hidden-textarea
  `execCommand('copy')` fallback the share path uses (so desktop browsers
  without the async clipboard still copy). `nexaVideosCopyComment` is the global.
- **Comment likes** use a per-user marker subcollection
  `videos/{id}/comment_likes/{commentId}_{uid}` (`{uid, cid, at}`) and a
  transaction that flips the marker AND the comment's `likes` count together —
  the same pattern as the parent video like (no unbounded array on the comment).
  Which comments YOU liked is resolved with ONE batched read
  (`where('uid','==',me).where('cid','in',[chunks of 10])`), never a get per
  comment. Optimistic paint + rollback on failure; re-render uses
  `renderComments(false)` so the scroll position is kept.
- **Replies thread via `replyTo`** on the comment doc (+ `replyToName` for the
  `@name` tag, `replyToUid` for the notification). The tree is grouped
  CLIENT-SIDE in `buildCommentTree(items)` (no extra collection, no extra read);
  orphans fall back to top level.
- **Replies are COLLAPSED behind a "View N replies" toggle** so a busy thread
  doesn't bury the rest of the comments. `renderComments()` emits the parent,
  then a `.nv-comment-viewreplies` button (`data-thread=<parentId>`,
  `aria-expanded`) and a `.nv-comment-replies` group wrapping the indented
  `.nv-comment-child` replies; the group is `display:none` until expanded.
  `state.expandedThreads` (per-open, in-memory, reset in `loadComments` AND
  `closeComments`) drives it; `nexaVideosToggleReplies(id)` flips one thread.
  Tapping **Reply** auto-expands that thread (`replyComment` walks up to the
  top-level ancestor and marks it expanded) so you see where the reply lands.
  Replies still carry Like/Reply/Copy/Delete and render nested one level deep —
  do NOT flatten the toggle back into always-visible replies.
- **Reply notifications:** a reply pushes to the parent comment's author; a
  top-level comment pushes to the video's author (skip self). Sent
  sender-side via `sendPushNotification` with `{isVideo:true, isVideoComment:true}`
  — no Firestore writes. `notifIconForData` maps `isVideoComment` → 💬 (checked
  BEFORE `isVideo`).
- **Rules (`firestore.rules`, must be DEPLOYED):** the comments `update` rule now
  allows the author OR any signed-in user changing ONLY `likes`
  (`affectedKeys().hasOnly(['likes'])`) — mirroring the parent video's
  views/likes rule — so a non-author can like without being able to edit the
  text. New `match /comment_likes/{likeId}`: read = any signed-in; create =
  `request.resource.data.uid == auth.uid`; delete = `resource.data.uid == auth.uid`
  (**NOT `request.resource`** — it is null on delete and would deny every unlike);
  update = false. Deleting a comment also best-effort deletes the author's own
  like marker (other likers' markers are harmless orphans, looked up by cid).
- CSS (`.nv-comment-acts`, `.nv-comment-like.liked` filled heart, `.nv-comment-child`
  indent, `.nv-comment-viewreplies` toggle, `.nv-comment-replies` group,
  `.nv-comment-replyto`, `.nv-comment-reply-chip`) lives in
  `nexa-videos.css` next to the base comment rules. `openComments(id)` is exported
  as `NexaVideos.openComments` for tests.

## Notification history is TAPPABLE -> deep-links to the content (2026-11)
- Every history entry now carries a `target` (stored per-item in the local
  `nexa_notif_history_<uid>` blob) and the row opens the EXACT content it is
  about. `notifTargetForData(data)` maps a push payload to
  `{type:'video',id}` | `{type:'moments'}` | `{type:'chat',uid}` |
  `{type:'group',id}` | `{type:'profile',uid}` | `{type:'connect'}`.
  `recordNotificationHistory({..., target})` persists it; the FCM foreground
  handler passes `notifTargetForData(data)` and the in-app 1:1 message listener
  passes `{type:'chat', uid}`.
- `window.nexaOpenNotifItem(id, index)` is the tap router (rows get
  `.nh-item-tappable` + `onclick="nexaOpenNotifItem('<id>', <i>)"`; it resolves by
  the stable entry id FIRST, index only as a legacy fallback, so a notification
  arriving while the sheet is open can't shift the target). It delegates to
  `window.nexaOpenNotifTarget(target)`, which is ALSO called from the
  service-worker `nexa-open-notif` message (the SW focuses the running window and
  `postMessage`s the payload, so an OS-notification tap routes the already-open
  app too). Routes: video -> Moments ->
  Videos -> `NexaVideos.openFocus(id)`; chat -> Chats + `selectChat`; group ->
  Community + `selectGroupChat`; profile -> `nexaProfileOpen(uid)`; connect ->
  Connect tab. A missing chat/group toasts and does NOT close the sheet.
- **Video interaction pushes now carry `videoId`** (`notifyVideoAuthor` and the
  comment push add `videoId: id`) so the recipient's entry can deep-link back to
  the clip - without it the target degrades to just opening Moments -> Videos.
- **The OS notification tap lands on the same content**: `sendPushNotification`
  stamps `data.click_action = notifClickAction(data)` (`/dashboard.html?video=<id>`
  for a video event, else `/dashboard.html`), which `firebase-messaging-sw.js`'s
  `notificationclick` already opens, and `checkVideoUrlParam()` resolves.
- **Never drop the `target`** - without it the row is a dead end (plain, not
  tappable). `clearNotificationHistory` still wipes `items`.

## Video "Add music" field REMOVED (2026-11) - do NOT re-add
- The composer and the edit sheet no longer have an "Add music" input
  (`#nvComposerMusic` / `#nvEditMusic` are gone), `post()` no longer writes a
  `music` field, `saveEdit()` writes ONLY `{caption}`, and the feed card / My
  Videos row / liked-video mirror no longer render or store music. The dead
  `.nv-music*` / `.nv-composer-music` / `.nv-mine-music` CSS was deleted too.
  Existing `videos` docs that still carry a `music` string are simply ignored
  (harmless extra field) - no migration needed. Do NOT re-add the music input
  unless the owner asks.


## Video share accuracy + interaction notifications (2026-11) — do NOT regress
- **The share badge label is ROUNDED** (`fmtCount` → "1.2K"), so re-parsing the
  rendered text to do `+1` was LOSSY: once a video passed 1 000 shares the count
  pinned at 1 201 forever and every further tap "did nothing" (the user's
  "I share again and it still reads the same" report). Share counts are now kept
  EXACTLY per video in `state.sharesExact` (`exactShares(v)` seeds from the
  server `v.shares`, `bumpShare(id)` advances it, `paintShares(id)` repaints).
  Never go back to `parseCount(label.textContent) + 1`.
- **A feed snapshot must never wipe the optimistic count.** `patchCard` adopts
  the server `shares` only when it has moved FORWARD
  (`serverShares > state.sharesExact[v.id]`); a snapshot that lands before our
  increment commits carries the OLD value and would otherwise reset the badge.
- **A double tap must not double count.** `shareVideo` sets `state.sharing[id]`
  for the duration of the OS share sheet and returns early on a second tap.
- **Count ONLY on a completed share.** A dismissed sheet (`AbortError` /
  `NotAllowedError`) returns without counting; any other `navigator.share`
  failure falls back to `copyShareFallback` (clipboard, then `execCommand`)
  rather than dying silently. No Web Share API → straight to the copy fallback,
  which DOES count once the copy resolves.
- **Interaction notifications (never a publish push).** Posting a video pushes
  NOTHING (the `posted a new video` / `notifyConnections` fan-out was removed).
  `notifyVideoAuthor(id, what, flags)` (nexa-videos.js) pushes to the AUTHOR on
  a like (`{isVideoLike:true}`) or share (`{isVideoShare:true}`) and never to
  yourself; comments/replies keep their existing `{isVideoComment:true}` push.
  A new follow / follow-accept pushes `{isFollow:true}` from
  `nexaToggleFollow` / `acceptFollowRequest`. `notifIconForData` maps
  `isVideoLike` → ❤️, `isVideoShare` → 🔗, `isFollow` → ➕ (all checked BEFORE
  `isVideo`, because like/share push titles are just the sender's NAME).
  Follows are gated by the `connections` toggle (a social/connection event);
  likes/shares/comments by the `videos` toggle. Settings copy for both was
  updated ("Likes, comments and shares on your videos" / "...and new followers").

## Following is INSTANT — there is no follow-request / approval step (do NOT re-add)
- **Tapping Follow accepts immediately.** `nexaToggleFollow` always writes
  `status:'accepted'` and bumps BOTH counters in one step
  (`await _nexaBumpFollowCounts(otherUid, myUid, 1, 1)`); unfollow writes
  `-1, -1`. There is no pending/approve mode.
- **The old "request → accept" follow machinery was REMOVED** (the owner asked
  for it): there is no `acceptFollowRequest` / `declineFollowRequest`, no
  "Follow requests" section in the Connect tab, no follow-request clause in
  `updateConnectTabDot`, no `'Requested'` follow button, and no `followPolicy`
  check. It was dead code — nothing ever wrote `followPolicy:'approve'`, so no
  account could be in approval mode. Do NOT re-add any of it.
  (`acceptConnectRequest` / `declineConnectRequest` and the Connect tab's
  "Requested" button are the SEPARATE connection-request feature and stay.)
- A legacy `follows` doc that somehow carries `status:'pending'` still renders
  as a normal "Follow" button and is only cleaned up by the follower's own
  unfollow — a stale pending doc is harmless because `nexaRelationshipWith`
  only treats `accepted` as a real follow.

## Follow + view profile from the video feed (nexa-videos.js) — do NOT regress
- **The feed author row now carries a Follow/Following button and a WORKING
  profile tap.** `metaHtml(v)` wraps the author block in `.nv-author-row` and
  appends `followBtnHtml(v)`; the author block keeps its
  `onclick="nexaProfileOpen('<uid>')"` (so a tap opens the full profile page).
- **`.nv-meta` is `pointer-events:none`, so the author tap used to be DEAD.**
  Interactivity is re-enabled only on the interactive children
  (`.nv-author-row`, `.nv-author-tap`, `.nv-follow-btn` all set
  `pointer-events:auto`); the block itself stays transparent so tap-to-pause and
  double-tap-to-like still work over the caption. Do NOT set `pointer-events:auto`
  on `.nv-meta` itself — that would swallow those gestures.
- **The follow button is a `data-act="follow"` target** so it rides the existing
  delegated `onFeedClick` (`toggleFollow(uid, btn)`), exactly like like/comment/
  share/save/edit/delete. It is HIDDEN on your own videos (`followBtnHtml` returns
  '' when `uid === myUid()`).
- **The write is delegated to `window.nexaToggleFollow`** (app-main.js) so the
  follow counts + the `{isFollow:true}` notification stay in ONE place; the feed
  only paints. `toggleFollow` paints optimistically, guards re-entry with
  `state.followBusy[uid]` (a double tap fires ONE write), and records the result
  in `state.followOverride[uid]` so a lagging feed snapshot can't flicker the
  button back. `relationshipWith(uid)` prefers the override until the underlying
  `nexaRelationshipWith` map agrees, then self-clears. Do NOT read
  `nexaRelationshipWith` directly in the feed without the override.
- **`syncFollowButtons()`** re-syncs every card's button from the follow map on
  each `renderFeed()` and after a follow write — a light text/class patch that
  never touches the `<video>`. `app-main.js` must keep exposing
  `window.nexaToggleFollow` + `window.nexaRelationshipWith` (both are top-level
  function declarations, so they are already real `window` globals).

## Profile grid tiles show like counts (app-main.js) — do NOT regress
- **`nexaGridTileHtml(v)` renders BOTH a view badge (`.nx-pv-views`, bottom-left)
  and a like badge (`.nx-pv-likes`, bottom-right, heart icon + count)** so a
  profile grid reads at a glance. `formatCount(Number(v.likes) || 0)` keeps a
  missing count at "0" (never "undefined"). This is the ORIGINAL behaviour and
  the Videos tab must keep it — an experiment that turned the like badge into
  plain text (and, before that, removed it) was reverted at the user's request.
  Keep the `<i data-lucide="heart">` inside `.nx-pv-likes` and its `svg` fill CSS.
- **The Videos tab renders thumbnail TILES; there is NO Liked tab or liked list
  at all** — the profile only READS a likes total (the `#nxStatLikes` stat, see
  `nexaLoadProfileLikes`). Do NOT re-add a liked-videos grid/list.
- **The `liked_videos` mirror carries `views` + `likes`** (written by `doLike` in
  nexa-videos.js) so the Videos grid can show numbers without a read per tile. The
  mirror is a cosmetic cache — a stale/absent count just shows 0, it never blocks
  the grid.

## Video feed playback: draggable progress + buffering/error recovery (nexa-videos.js) — do NOT regress
- **The bottom progress bar (`.nv-progress`) is a real YouTube-style scrubber.**
  `startScrub(e)` (fired from `onFeedPointerDown` when the pointerdown is inside
  `.nv-progress`) shows a time tooltip (`.nv-scrub-tip`, positioned by the drag
  ratio), fattens the track (`nv-scrubbing`), and — the important part — **only
  COMMITS the seek on release**, not on every `pointermove`. It seeks once on
  grab and once on release and merely PREVIEWS (bar width + tooltip) in between;
  hammering `video.currentTime` mid-drag stalls a network stream. The invisible
  hit area (`.nv-progress::after`) stays so the 3px track is grabbable.
- **A scrub drag must not be read as a tap.** `startScrub` sets
  `card._nvScrubMoved = true` (cleared on the next tick), and `onFeedClick` bails
  on `if (card._nvScrubMoved) return;` — otherwise releasing a scrub also
  toggled play/pause (the drag ended in a `click`).
- **Buffering spinner:** `attachPlaybackState(card, video)` (called from
  `attachVideoTime`) toggles `card.classList('nv-buffering')` — a centered
  `.nv-loading > .nv-spinner` ring — on `loadstart`/`waiting`/`stalled`/`seeking`
  and off on `playing`/`canplay`/`canplaythrough`/`seeked`/`pause`. The spinner
  is `pointer-events:none` so taps still reach the video.
- **Error + stall recovery:** a media `error` raises the `.nv-error` overlay
  (`.nv-error-show`) with a **Retry** button (`data-act="retry"` → `retryVideo`)
  after a short delay. A stream that buffers forever never fires `error`, so
  `armStall()` is a 12s watchdog: it reloads ONCE via `recoverVideo(card, video)`
  (preserving `currentTime` and resuming on `loadedmetadata`), and a SECOND
  stall raises the overlay instead of spinning forever. `recoverVideo` is also
  what Retry calls. Do NOT remove the watchdog — without it a starved stream
  shows an endless spinner with no way out.
- **These run only on the Videos feed cards** (`nexa-videos.js`); the profile
  grid tiles are thumbnails and are unaffected.

## Settings profile card polish (dashboard.html/css) — do NOT regress
- The Settings root "profile" header card (`.settings-profile-card`) wraps the
  avatar in a gradient ring (`.settings-profile-avatar-wrap`) and ends in a
  "Edit profile" CTA (`.settings-profile-cta`) + chevron. `#settingsProfilePic` /
  `#settingsProfileName` / `#settingsProfileHandle` ids are UNCHANGED (still read
  by `renderSettingsProfileCard()`); the CTA text is hidden ≤480px so only the
  chevron shows on small screens. The card still opens Settings → Personal Info.
- The Personal Info sub-page got an additive polish block at the end of
  `dashboard.css` (`.profile-hero`, `.profile-hero-cover`, `.profile-card`,
  `.profile-info-box`) — those classes are used ONLY by that sub-page, so the
  overrides are safe. Keep it additive.

## Video composer preview — audio must STOP when the composer closes (do NOT regress)
- **A hidden `<video>` keeps playing.** The video composer preview
  (`#nvComposerPreview`, `nexa-videos.js`) is a LOOPING `<video>`; the overlay is
  dismissed by removing `.active` (CSS `display:none`), and `display:none` does
  NOT pause media. So closing the composer left the clip's audio playing (and
  looping) forever — the "I leave and still hear the background of the video"
  bug. `closeComposer()` now calls `teardownPreview()`: pause, mute, strip `src`,
  `load()`, and `URL.revokeObjectURL(state.previewObjectUrl)`. `openComposer()`
  also pauses the feed clip behind the overlay (no two clips at once) and
  `closeComposer()` calls `resumeActiveCard()` to restart the visible feed clip.
  A `visibilitychange`(hidden)/`pagehide` listener pauses the preview as a
  safety net for mobile WebViews that deliver no other event.
- **Same class of bug in the STORY composer** (`app-main.js`): `setStatusPreview()`
  replaces `#statusPreview.innerHTML`, which does not stop a running
  `<video controls>` preview. It now calls `stopPreviewMedia(#statusPreview)`
  first, and `closeStatusModal()` stops preview media in both `#statusPreview`
  and `#storyViewerContent`. `stopPreviewMedia(container)` pauses + strips
  `src` on every `video, audio` inside the container.
- Regression coverage: `tests/videos-player.test.js` section 6 asserts the
  preview pauses, the blob URL is revoked and the element is muted on close
  (mutation-verified: removing the teardown fails 3 checks).

## Splash — "the Nexa orb" (dashboard.html + dashboard.css) + boot milestones (app-main.js)
- **There is NO percentage and NO progress bar on the splash.** A counter on every
  open reads as slow, so it was removed on request (the old `#nexaSplashProgress` /
  `#nexaSplashBarFill` / `#nexaSplashPct` are gone). The wait is carried by motion.
- **The composition, back to front:** `.nexa-splash-aurora` (three soft colour
  fields, 62/54/46vmax, blurred, drifting on 19s/23s/27s so they never visibly
  loop together) → a very low-contrast band of light crossing the whole screen
  (`.nexa-splash::after`, 9s, opacity .16 — you only notice it out of the corner of
  your eye) → `.nexa-splash-orb`: **two conic-gradient arcs** masked to a 3px ring
  and `rotateX(66deg)` so they read as gyroscopic orbits, spinning opposite ways
  (3.6s / 2.5s), each with a **travelling satellite** (6.4s / 4.6s) and a faint
  static `::before` track → the **core badge** (84px, gradient, `rotate3d` tilt over
  7s + breathing glow over 3.6s + a specular sweep) → wordmark with a light rolling
  through the letters → tagline → a **5-bar equaliser** → the status line.
- **`@supports (background-clip: text)` guards the wordmark gradient** so a browser
  without it keeps solid readable text. Reduced motion drops the gradient entirely.
- **THE INVISIBLE-WORDMARK TRAP (found by decoding the rendered PNG — do not
  reintroduce).** The rolling gradient originally used `currentColor` at its stops
  on an element whose `color` is `transparent` (that is what makes
  `background-clip: text` work). `currentColor` resolves to *that* transparent
  value, so the whole wordmark painted fully transparent — **invisible in both
  themes**, and nothing in the DOM or computed style looked wrong. The stops now
  use an explicit `var(--sp-ink)` token (defined per theme: `var(--text-0)` light,
  `#e6ebf2` dark). `tests/splash-boot.test.js` asserts the gradient contains
  `var(--sp-ink)` and **never** `currentColor`.
- **The splash CSS lives in TWO places and both must stay in sync:** the inline
  `<style>` in `dashboard.html` (paints on the very first frame, before the
  external stylesheet arrives) and the `.nexa-splash*` block in `dashboard.css`.
  The inline copy deliberately duplicates the keyframes for the orb, the aurora and
  the equaliser. Edit both or the first paint and the settled paint disagree.
- **Exit is a lift, not a snap:** `.nexa-splash.nexa-done` fades the layer and
  scales `.nexa-splash-inner` to 1.07 while fading it, then `visibility:hidden` +
  `pointer-events:none` (verified: opacity 0, visibility hidden, nothing covering
  the app). Keep all three — opacity alone leaves an invisible click-blocker.
- **Android WebView:** the aurora blobs drop to `blur(24px)` and stop animating
  under `html.nexa-native`, because a large blur is re-rasterised on every
  composited frame and reads as a shake on-device. Keep this additive/native-only.
- **Small phones (≤480px):** the orb shrinks to 132px, the core to 72px, the inner
  ring/satellite inset to 23px and the wordmark to 27px. Verified at 390x844: no
  overflow, ring never touches the wordmark.
- **Milestones are WEIGHTED and the weights MUST sum to `NEXA_BOOT_TOTAL` (100):**
  auth 15, profile 10, users 10, connections 10, listeners 20, chats 20,
  community 10, paint 4, settle 1. `nexaBootStep(name)` is idempotent; `nexaBootPct()`
  sums completed weights; `nexaBootFinish()` (only at a genuine 100) clears the hold
  label and calls `revealNexaApp()`.
- **THE 8-SECOND-STALL BUG (do not reintroduce).** `paint` was declared in
  `NEXA_BOOT_STEPS` but **no `nexaBootStep('paint')` call existed anywhere**. The
  total therefore capped at 96, `nexaBootFinish()` never ran, and EVERY app open
  silently sat on the splash until the 8s safety timeout — the "opening takes a lot
  of time" complaint. Nothing errored; it just waited. The call now sits in the
  same double-rAF chain as `settle` (paint first, then settle) so both land after
  the freshly-ordered chat list has painted. **`tests/splash-boot.test.js` asserts
  (a) every declared step is actually fired, (b) the weights sum to
  `NEXA_BOOT_TOTAL`, and (c) completing every step reveals the app without the
  timeout** — it strips comments before scanning, because a comment that merely
  mentions `nexaBootStep('paint')` otherwise satisfies the check (that is how the
  bug got past review).
- **`community` completes on DATA, not on "listener started".** `_maybeBootCommunity('groups'|'channels')`
  is called from each listener's first snapshot (and from its error handler, so a
  failing listener can't strand the splash) and only fires `nexaBootStep('community')`
  when BOTH have arrived. Firing it right after `listenMyGroups()`/`listenMyChannels()`
  let the splash lift before the Community panes painted — the "not perfect when
  opened" symptom. Either snapshot may legitimately be empty; this counts arrivals.
- **`chats` must still be fired AFTER `await loadInitialChatTimestamps()`**, which is
  what makes the chat order final before the reveal (otherwise the list re-sorts a
  beat after the splash fades).
- **Presence is NOT awaited on the boot path.** `updateOnline(true)` is a network
  WRITE and nothing in the first paint depends on it (our own dot resolves from the
  shared presence listener a moment later); awaiting it put a full round-trip on the
  critical path of every open. `initFCM()` stays fire-and-forget for the same reason.
- **100% is a PROMISE and is never faked.** `nexaBootFinish()` runs only when every
  milestone genuinely completed. `nexaBootRevealIncomplete()` is the safety net
  (8s timeout / first-run profile setup) and reveals at whatever was really reached
  without claiming completion. Do NOT call `nexaBootFinish()` from a path that isn't
  fully loaded.
- Boot globals (`_nexaBootDone`, `_nexaBootShownPct`, `_nexaSplashShown`) are `let`
  and live together with the reveal block, so the boot functions must run before/with
  them. `nexaBootStep('users')` is fired from INSIDE the `users` onSnapshot (after
  `renderUsers()`), not at kick-off.
- **Verifying a visual change like this: decode the screenshot, don't trust the DOM.**
  Every animation reporting a live `animationName` and every element reporting sane
  computed styles was true while the wordmark was invisible. Sampling the rendered
  PNG (ink pixel counts per theme, badge glyph presence, arc pixels outside the core,
  sampled aurora hues) is what caught it. A `getComputedStyle` check cannot see a
  transparent paint.

## Story composer redesign (dashboard.html `.status-modal` + app-main.js + dashboard.css)
- The story composer (`#statusModalBox`) is now a **full-screen WhatsApp-style editor**: floating top bar (close / "New Story" / 😀 sticker button) over a tall editor canvas (`.status-preview-wrap`, flex-grow, `height:88vh` modal), with a bottom `.status-sheet` holding the tabs, music search, caption textarea and Cancel/Share. The empty state is `.status-empty-state` (`#statusEmptyState`), painted by `openStatusModal()` and replaced by `setStatusPreview(html)` on image/video preview. Preview media uses `object-fit: contain` (not `cover`) so nothing is cropped.
- **The caption and the interactive sticker are DRAGGABLE on the canvas** (`applyStoryDrag(el, posObj)` — pointer events + `setPointerCapture`, clamped 0.06–0.94). Positions are normalized 0..1 in `statusCaptionPos` / `statusStickerPos` and SAVED with the story: `statusData.captionPos = {x,y}` and `statusData.sticker.pos = {x,y}`. The VIEWER reads them (`story.captionPos`, `sk.pos`) with fallbacks to the old layout (`{0.5,0.78}` caption, `{0.5,0.5}` sticker), so legacy stories still render. `openStatusModal()` MUTATES the position objects in place (`statusCaptionPos.x = …`) rather than reassigning — the drag handlers hold a reference to them, so a reassignment would silently break dragging on the second open.
- `renderStatusCaption()` shows the caption overlay only when there's text AND `statusTab !== 'text'` (the plain text story renders its own full-bleed slide). It uses `linkify(val)` on RAW text — `linkify()` escapes internally, so wrapping it in `escapeHtml()` double-escapes.
- `#statusPreviewWrapHost` is the drag host (fallback: `#statusModalBox .status-preview-wrap`); `#statusModalBox .sticker-on-image` is `left/top`-positioned (the base rule's `bottom:14px` is overridden) and the composer's `.sticker-tool-btn` is `position:relative` inside the flex header (base rule is absolute top-right).

## Story posting progress (dashboard.html + app-main.js + dashboard.css)
- Posting a story now shows a real 0→100% ring (`#storyUploadOverlay` / `#storyUploadRingFill` / `#storyUploadPct` / `#storyUploadStage`) over the composer canvas, so the user never stares at a static "Sharing…" button. `setStoryUploadUI(active, pct, stage)` (app-main.js) drives it; the ring is an SVG circle with `stroke-dasharray: 326.7` (2π·52) and `stroke-dashoffset = CIRC * (1 - pct/100)`. `STORY_RING_CIRC` must stay in sync with the SVG `r="52"`.
- **`uploadFile(file, onProgress)` uses XHR, not fetch**, because only XHR exposes `upload.onprogress` for a real byte-level percentage. The signature is backward-compatible: the other 10 callers pass no callback and behave exactly as before. Do NOT revert it to `fetch` — that silently kills the progress bar.
- `shareStatus()` shows the overlay at 0, updates it from the upload callback ("Uploading photo/video…"), bumps to 92% ("Posting…") after the upload returns, 96% before the Firestore write, 100% ("Posted!") on success, then waits ~350ms so the ring visibly lands before `closeStatusModal()`. A `finally { setStoryUploadUI(false) }` hides it on every path, and the two early-validation returns (empty text, no song) also call `setStoryUploadUI(false)`. Story is only revealed at 100%.

## Splash first paint — the CDN SDKs must stay at the END of <body>
- **The splash is markup INSIDE `dashboard.html`**, so it cannot paint until the parser reaches it. Anything render-blocking placed above it delays the splash by exactly that much. The eight Firebase/PeerJS/lucide `<script>` tags (no `async`/`defer`) used to sit in `<head>`, ahead of `dashboard.css` and the splash markup — so the browser could not even DISCOVER the stylesheet until all eight had downloaded and executed. Measured with a 1.2s CDN delay: **splash at 7,540ms**. Moved to just before the deferred `app-main.js` at the end of `<body>`: **splash at 134ms**, independent of CDN speed.
- Nothing above the splash may touch the SDKs at parse time. The only `firebase.*` reference left in `<head>` is inside `NexaMaintenance.signOut`'s click handler, which is safe because it runs on demand.
- The SDKs must still load BEFORE `app-main.js` (deferred) or its top-level `const db = firebase.firestore()` throws. Keep them immediately above that tag; do NOT make them `async`.
- This is the WhatsApp-style launch: tap icon -> brand appears instantly -> app fills in behind it. Do NOT move the SDKs back into `<head>`, and do NOT add a new blocking `<script src>` above the splash. Regression test: `tests/splash-boot.test.js` section 5b.

## Text-story preview + splash shake (2026-11) — do NOT regress
- **The text story must be VISIBLE while you type, and its colour must fill the WHOLE canvas.** `renderStoryTextPreview()` paints a `.story-text-live` node inside `#statusStoryFrame`, puts `is-text-story` on BOTH the stage (`#statusPreviewWrapHost` / `.status-preview-wrap`) and the frame, and hides `#statusEmptyState`. `sizeStoryFrame()` stretches the frame to the full stage while a bg is active. Two bugs this fixes: the empty-state (`display:flex`) sat ON TOP of the live preview so you typed into nothing, and the colour only painted a 264x469 9:16 card inside black bars while the bottom sheet ate 407px of a 900px screen. Verified: frame 420x493 == stage 420x493, gradient present on the frame, text 31px centred (bbox centre 421 vs canvas centre 420), empty-state `display:none`.
- **The composer must NOT scale in.** `#statusModalBox` used to inherit `animation: scaleIn ... var(--spring)` from `.status-modal`. `--spring` is `cubic-bezier(0.34,1.4,0.64,1)` — it overshoots to 1.4x, so a viewport-sized surface grows past every edge and snaps back: that is the "jolt when it opens". It now uses `statusComposerIn` (translate3d 4% -> 0, 0.26s `cubic-bezier(0.22,0.61,0.36,1)`, no overshoot) with a reduced-motion opt-out. Measured: width stays exactly 420 the whole way, y 36 -> 24 -> 14 -> 6 -> 2 -> 0, settles 258ms, zero overshoot. Do NOT put `--spring` on a full-screen surface.
- **The SPLASH must never translate or re-centre.** "It shakes when the app opens" had THREE causes, all browser-measured:
  1. `@keyframes nexaSplashFadeIn` carried `translateY(8px)`, and the animation does not START until the stylesheet parses — i.e. AFTER the splash is already on screen — so the whole composition slid 8px while the user watched. It is fade-only now.
  2. `dashboard.css` RE-declared `animation: nexaSplashFadeIn` on `.nexa-splash-inner` (and added a `transform` transition). Since the inline first-paint block already started the animation, the re-declaration RESTARTED it mid-boot (measured: `currentTime` jumped back to ~166ms at t=515ms), replaying the slide. **The intro animation is declared in exactly ONE place — the inline `<style>` block in dashboard.html.** Never re-add it to dashboard.css.
  3. The composition was sized by its widest child, so the Plus Jakarta Sans swap re-centred it (278px -> 253px), and `line-height: normal` resolves differently in the fallback stack, so the wordmark grew 31px -> 34px tall. `.nexa-splash-inner` now has `width: min(320px, 88vw)` and the wordmark/tagline have `line-height: 1.1`, in BOTH the inline block and dashboard.css.
  After the fix the splash geometry is constant from the first frame (y 306.61, w 320 throughout). Regression tests live in `tests/splash-boot.test.js` section 5.
- The story viewer's `.story-text-slide` now shares the composer's type (same font stack, `clamp(22px,7.4vw,40px)`, weight 700, `white-space: pre-wrap`) so the editor is WYSIWYG.

## Story composer v2 — full-screen + one shared 9:16 frame (do NOT regress)
- The composer (`#statusModalBox`) is now TRUE full-screen on every device: `position:fixed` overlay with `padding:0`, box `width:100%; height:100dvh; max-height:100dvh; border-radius:0`, dark `#05070c` letterbox. It used to be a 430px phone-shaped card centred in a blurred backdrop, which looked broken on desktop.
- **The stage must NOT be capped.** `#statusModalBox .status-preview-wrap` is `flex:1 1 auto; min-height:0; max-height:none` (an older rule set `max-height:62vh` and left a dead strip under the canvas — the v2 block overrides it to `none`). The bottom sheet (`flex:0 0 auto`, `max-width:560px`, centred) takes only what it needs.
- **One 9:16 frame, shared by editor AND viewer.** Composer: `.status-story-frame` (`#statusStoryFrame`), sized by `sizeStoryFrame()` (JS picks the limiting dimension so the frame is as large as possible inside the stage, keeping 9/16). Viewer: `.story-viewer-frame`, created in `renderStorySlide()` and ALL viewer content (media, caption, sticker, text slide, music/prompt overlays) is appended to it, NOT to `#storyViewerContent` (which keeps its padding). Because both frames are the same 9:16 box, a caption/sticker dropped in the composer lands in the identical spot in the viewer — this was the "I move it and it appears somewhere else" bug (composer normalized to the canvas, viewer to the padded content area).
- **`applyStoryDrag` host = `#statusStoryFrame`** (fallback to the wrap). Positions are normalized to the frame; the clamp uses the element's OWN half-size (`offsetWidth/Height`) instead of the old flat 6%..94%, so wide sticker cards can be dropped near any edge without clipping. A gentle snap to the centre lines (within 5%) runs on release. `storyDragHintSeen` gates a one-time `.drag-hint` pulse on the caption/sticker.
- **Music is collapsed by default** behind `.status-music-toggle` (`toggleMusicPanel(force)`, `#musicToggleBtn` + `.media-controls.collapsed`), keeping the sheet short; `openStatusModal()` calls `toggleMusicPanel(false)` and sizes the frame in a `requestAnimationFrame` (clientHeight is 0 while the overlay is `display:none`). A `resize` listener re-sizes the frame while the composer is open.
- The plain **Text** tab keeps the textarea-as-story behaviour (no draggable caption overlay), so `updateStoryStickerPreview()` only re-renders the caption/sticker when `statusTab !== "text"`.
- Floating header + sticker tray are aligned to the same centred 560px column (`#statusModalBox .status-modal-header { max-width:560px; margin:0 auto }`; tray anchored via `right: calc(50% - 280px + 10px)` at ≥620px).

## Message translation (translate-on-receive) — app-main.js + dashboard.html
- **Model is translate-on-receive, NOT translate-on-send.** Each device translates whatever it DISPLAYS into its owner's chosen language (`getUserLang()`). So "every message I receive shows in my language and vice versa" falls out for free: my friend picking English is what makes MY messages appear in English on their screen. No message is ever mutated in Firestore, no recipient's language needs to be known, and groups/channels work identically. Do NOT switch to translating at send time (it would need a fan-out per recipient language in groups).
- **Languages are deliberately just two** — `NEXA_LANGS` = English (en) / Français (fr), default `en`. Settings → **Language** sub-page (`subpageLanguage`, opened via `openSettingsSubPage('language')`; the Preferences row uses the `languages` lucide icon). Add a language by appending to `NEXA_LANGS` + a `.lang-option` div — nothing else.
- **Prefs are device-local** (`nexa_translate_lang`, `nexa_translate_auto` (default ON), `nexa_translate_show_original`) like theme/wallpaper. No Firestore, no rules, no writes.
- **Engine:** `translateText(text, target, source)` → MyMemory free API, falling back to Google's public gtx endpoint (`translateViaGtx`). Both sit behind `translateText()`, so swapping in a paid Google/DeepL proxy later is a ONE-function change. `_enqueueTranslation`/`_pumpTranslateQueue` cap concurrency at 3 and `_translateInFlight` dedupes identical requests.
- **Caching:** every result is cached in memory + localStorage (`nexa_translate_cache`, capped at 400 entries, newest-wins) keyed `source|target|text`. A message is translated at most once per device; scrolling back is instant and free. `loadTranslateCache()` must run before any cache read.
- **Where the strip is injected (all three render paths):**
  - 1:1 → `buildMessage()`: `inner += maybeTranslationStrip(id, msg.text, fromMe)`.
  - group → `buildGroupMessage()`: same call (skip for polls).
  - channel → `renderChannelPostsList()`: `maybeTranslationStrip(post.id, post.text||'', false)` in the template string, then the mount step stamps `data-source-lang`/`data-target-lang` on the `[data-translation-for]` node and calls `requestTranslation()` (mirrors the voice-note placeholder/mount pattern — the strip is HTML-safe because the async patch only touches `.msg-translation-text`).
- **`maybeTranslationStrip(msgId, text, fromMe)` returns `''`** for your own messages, non-prose (URLs/numbers/emoji), same-language text, and unknown-language single tokens (a bare word is almost always a name). `detectLang()` is script-range based (ar/ru/ja/zh/ko/hi/he) + a stopword scorer for Latin (en vs fr) — deliberately conservative: it returns `''` when unsure rather than mislabeling.
- **Auto-translate OFF** (`nexa_translate_auto='0'`) suppresses *new* translations but still shows anything already cached, and the long-press **Translate** menu item (`translateMsg(id)`) always works as the manual escape hatch. That item is only added to the ENHANCED `showCtxMenu` (the one with Forward/Star), and only for `msg.text && !fromMe`.
- **Strip anatomy:** `.msg-translation[data-translation-for][data-translated]` → `.msg-translation-head` (names source→target + "Show original" toggle) + `.msg-translation-text` + `.msg-translation-original`. `patchTranslationStrip()` fills it in place when the async result lands (`requestTranslation`), and `removeTranslationStrip()` deletes the pending strip when the API returns nothing — the bubble is never re-rendered for a translation.
- **`setUserLang()` re-renders** the current 1:1 list, group list and channel cache so switching language repaints immediately. Anything calling it must be prepared for `renderMessageList()` to run.
- Verified: 40/40 Node logic tests (detection, gating, entity decoding, prefs, cache, strip decisions, escaping) + structural checks (no duplicate ids, wiring in all 3 paths, CSS classes, CRLF preserved). Note app-main.js is loaded as a CLASSIC script (`<script defer src>`), so every top-level function declaration (`translateMsg`, `selectLanguage`, `toggleAutoTranslate`, `toggleShowOriginalPref`, `updateLanguageUI`) is a real `window` global — which is what the inline `onclick` attributes in the ctx menu and the Language settings page rely on. Do NOT move the translation module inside the `(function(){...})()` IIFE (lines ~626-633) or those onclicks break.

## Report a problem — Settings → Support (Coming Soon, do NOT wire it live yet)
- **A "Report a problem" entry lives in a `Support` group at the END of the
  Settings root list** (`#reportProblemRow`, `openReportComing()`), flagged with
  a `.settings-row-pill` "Soon" badge. It is a **placeholder** — the owner wants
  users to be able to report bugs/safety/feedback by typing a message, but it
  must stay "coming soon" for now.
- Opening it shows **`#reportComingModal`**, which **reuses the shared
  `.askify-coming-overlay` / `.askify-coming-modal` shell** (so it matches every
  other coming-soon surface) plus a few report-specific extras: `.report-cap`
  rows (Bugs & crashes / Safety & abuse / Ideas & feedback) and a
  `.report-coming-pill`. JS: `openReportComing` / `closeReportComing` /
  `handleReportComingClick` (app-main.js, next to the Askify handlers).
- **When the report pipeline ships, swap `openReportComing()` to open the real
  composer** — keep the row + Support group, drop the modal. Do NOT make the row
  a dead `#` link or remove the "Soon" badge until then.

## Askify AI — REVERTED to "Coming Soon" (do NOT re-add the in-chat version)
- The in-chat `@askify` assistant was **deliberately reverted**. Askify is a
  placeholder again: `openAI()` shows the **"Coming Soon" modal**
  (`#askifyComingModal` -> `openAskifyComingSoon`/`closeAskifyComing`/
  `handleAskifyComingClick`) and the `#aiPanel` iframe shell is back in
  `dashboard.html`. The CSP `frame-src https://askifyai.onrender.com` is back too.
- Removed for good: the `#askifyPopup` quick-action popup, the Askify row in
  `#mentionsPopup`, `insertAskifyMention`, `askifyQuickAction`,
  `handleAskifySend`, `buildAskifyContext`, `askifyReply*` bubble rendering,
  the "thinking" bubble, all `.askify-*` CSS, and `server/ai-api.js`. Do NOT
  reintroduce any of these without an explicit request.
- Reason it was reverted: the answer was posted into the chat thread (wrong UX —
  it should have been a small cancellable modal), and the live backend never had
  the `/api/ai/*` routes deployed, so `@askify` silently did nothing.

## Branded sidebar header + live edit/delete reflection (2026-10)
- **The sidebar `.top` header is now a branded app header, not a personal profile
  block.** `.nx-brand` holds the gradient **logo mark** (`.nx-brand-mark` with
  `.nx-brand-ring` pulse + `.nx-brand-core` "N"), the wordmark `.nx-brand-word`
  ("Nexa" + a pulsing green `.nx-brand-live` dot) and the tagline `.nx-brand-tag`
  ("Connect · Share · Live"). The old `.top-user-area` (your avatar + name +
  "Online") was REMOVED, and the redundant `.nx-brand-mobile` wordmark that used
  to sit inside `.sidebar-tab-switcher` was removed too (the real header shows on
  all widths now). CSS is appended at the end of `dashboard.css` (`.nx-brand*`,
  `@keyframes nxBrandPulse`/`nxBrandLive`, reduced-motion + 480px guards).
- **`#myPic` and `#myName` are KEPT in the DOM but hidden** (`style="display:none;"`)
  inside `.top`. They are read in ~15 places (`renderSettingsProfileCard`, message
  sender-name fallbacks, avatar sync, etc.) - never delete them, just leave them
  hidden. Do NOT re-add a clickable avatar to the sidebar header.
- **Edit now repaints in place.** `renderMessageList()`'s existing-bubble branch
  used to only refresh the timestamp/ticks/reactions, so an edited message kept
  its OLD text until the bubble was rebuilt (i.e. until you left and re-entered the
  chat). It now also swaps `.bubble > .msg-text` when
  `textEl.dataset.renderedText !== msg.text`; `buildMessage` stamps
  `data-rendered-text` on the `.msg-text` div so the comparison is reliable. Use
  the SAME `linkify(msg.text)` render path as build (do NOT add `renderMentionText`
  here). Poll bubbles are unaffected (no direct `.msg-text` child).
- **Delete is optimistic.** `purgeLocalMsg(id)` (app-main.js) splices the id out of
  ALL FOUR arrays (`_msgsA`, `_msgsB`, `_olderMsgsA`, `_olderMsgsB`) and removes the
  on-screen bubble, then `deleteMsg()` re-renders BEFORE firing the Firestore
  delete. Previously it waited on `.delete().then(...)` and only pruned the two
  `_olderMsgs*` arrays, so the message lingered until the chat was re-opened.
  `deleteGroupMsg()` splices `currentGroupMessages` + re-renders optimistically the
  same way. Do NOT revert to post-network pruning.

## Story audience — persistent "Hide my Moments from" (do NOT make it per-post)
- **Model is WhatsApp's: ONE persistent exclusion list, not a per-post picker.**
  `users/{me}.storyExclusions` (array of uids) is read once at boot and applies
  to every story until changed. The composer only shows the current audience and
  links to the picker; it must NOT grow a per-post checkbox list.
- **Load with the doc you already have.** `loadProfile()` assigns
  `storyExclusions` from the users doc it already fetched (no extra read) and
  this MUST happen before `startStatusListener()` so the first snapshot is
  already filtered. `loadStoryExclusions()` exists for later refreshes and fails
  OPEN (shows everything) rather than silently hiding people.
- **Three enforcement layers:**
  1. `startStatusListener()` skips a story when the author is on MY list
     (`isStoryAuthorExcluded`) **or** when the story's own `hiddenFrom` contains
     me. Filtering there covers the rail, the viewer and the tab dot at once.
  2. `shareStatus()` filters excluded uids out of the story push fan-out.
  3. `shareStatus()` / `reshareStory()` stamp `hiddenFrom: storyExclusions.slice()`
     onto the story doc as an audience SNAPSHOT.
- **STORY-ONLY. Videos are PUBLIC and must stay public.** This is a hard product
  rule: the hide list never touches the `videos` collection. Videos are a public
  feed (`nexa-videos.js` uses a plain `collection('videos').orderBy('createdAt','desc')`
  with NO connection filter and NO exclusion filter) — anyone can watch them,
  connected or not. `tests/story-privacy.test.js` asserts that `nexa-videos.js`
  contains no `storyExclusions`/`isConnectedTo`/`myConnections`, that
  `isStoryAuthorExcluded()` has exactly ONE call site (the status listener), and
  that the copy never says "Moments".
- **Say "Story", never "Moments", in this feature's copy.** The "Moments" TAB
  holds BOTH the stories rail and the public video feed, so "Hide my Moments
  from" reads as if it hides videos — it confused the owner. The picker/rows/
  notes say "Hide my Story from", and the Settings note states explicitly
  "Your videos stay public — anyone can watch them."
- **Candidates are accepted connections only** (`storyExclusionCandidates`),
  because non-connections can't see your Story anyway. Toggling writes the WHOLE
  array each time (small list, one merge write) and ROLLS BACK on failure so the
  UI never lies about what was saved.
- **Picker surfaces:** composer audience row (`#storyAudienceRow`) and
  Settings > Privacy (`#storyPrivacyRow`). Modal `#storyPrivacyModal` uses
  `.notif-settings-overlay` (z 9500, above the 8000 composer) and shows via
  `.active` — NOT `.open`. Search + `sp-row`/`sp-check` styling live in
  dashboard.css under "STORY PRIVACY".
- **`.sp-card` MUST tokenise its background (`var(--bg-1)`) + title colour.**
  The shared `.notif-settings-modal` hardcodes a DARK surface
  (`rgba(18,24,32,.97)`) while inheriting light-theme text tokens; reused as-is
  the picker rendered `rgb(13,24,48)` text on a near-black card — **measured
  1.01:1 contrast, i.e. invisible**. With the token override it is 17.6:1
  (light) / 15.3:1 (dark). `tests/story-privacy.test.js` asserts this. Watch for
  the same trap in any other modal that reuses `.notif-settings-modal`.

### Firestore rules CANNOT enforce a per-doc exclusion — emulator-proven
- **Do NOT add `hiddenFrom` to the `status` READ rule.** Tried it:
  `allow read: if isRealUser() && !(request.auth.uid in resource.data.hiddenFrom)`.
  Verified against the real Firestore emulator (`@firebase/rules-unit-testing`):
  it **denied the direct `doc().get()` but the collection query still returned
  the hidden story** (`B sees via collection query: 2 docs`, including
  `SECRET-FROM-B`). Rules are NOT filters — the behaviour differs between
  point reads and queries, so the rule gives false confidence.
- The allow-list variant (`visibleTo` + `.where('visibleTo','array-contains',me)`)
  DOES hide correctly for that exact query — but an unfiltered
  `collection('status').get()` still leaks everything, so it is only safe if the
  client ALWAYS filters. It also adds a composite-index dependency
  (`createdAt` range + `array-contains`) to the single most critical listener,
  which would break stories app-wide on the Spark plan if the index can't build.
- **Decision: enforcement is CLIENT-SIDE** (filter in `startStatusListener`) and
  the story doc keeps `hiddenFrom` for future hardening / auditing. Documented
  honestly: a crafted client could still read an excluded story. Fixing that
  properly needs a subcollection-per-audience model, not a rule.
- To re-verify: `npx firebase emulators:start --only firestore` (needs Java;
  a portable JDK from adoptium works when apt is unavailable), then
  `@firebase/rules-unit-testing` `initializeTestEnvironment({firestore:{rules}})`.

## Video "focus" (theater) mode — NOT fullscreen (do NOT swap in the Fullscreen API)
- **A floating `#nvFocusBtn` (`.nv-focus`, top-right just left of `.nv-sound`)
  gives a posted video the whole Moments pane** by hiding the stories rail, the
  Moments header and the "Videos" header — `#tabPaneStories.nv-focused > …`
  collapses them with `display:none` so the feed actually GAINS the height
  (measured +182px at 430×900) instead of leaving a blank strip.
- **It is deliberately NOT `requestFullscreen()`.** The owner asked for "full
  video stuff, not that full screen" — the app's own top nav must stay visible
  and nothing may leave the page. `nexa-videos.js` contains no
  `requestFullscreen`/`exitFullscreen` and `tests/video-focus.test.js` asserts
  that, plus that the CSS never fakes it with `position:fixed` on the pane.
- **Exit paths:** the same button (icon flips maximize-2 ⇄ minimize-2, `.on`
  tints it), **Escape**, and leaving the tab — `stop()` calls `exitFocus()` so
  the pane can never be stranded focused after a tab switch. `setFocus()` is
  idempotent and `exitFocus()` is safe when already out.
- State lives in `state.focused` (nexa-videos.js); the inline `onclick` calls
  the global `window.nexaVideosToggleFocus`, which must stay exposed.
- The rail/headers hide only while focused; the sound button, action rail,
  progress bar, scrubbing and the `nv-clear-nav` bottom-nav clearance are all
  untouched (the feed keeps its full height in focus mode).
- `tests/video-focus.test.js` (33 assertions) extracts the REAL
  setFocus/toggleFocus/exitFocus and runs them in a `vm` with a DOM stub;
  mutation-checked (breaking the rail rule or removing `exitFocus()` from
  `stop()` each fail the suite).

## Landing page identity (index.html) — "Your people. Your story."
- **The identity is: Nexa is for the person the crowded apps bury.** The big
  platforms are built for REACH (everyone, ranked by an algorithm); Nexa is built
  for YOUR people, your story, and being seen. That stance is what explains the
  features that already exist — connection-gated chat/stories, invite-only Live
  rooms, Moments. Do NOT reduce the landing page back to a feature list
  ("Chat, share Moments, watch videos — all in one app") — that framing is
  exactly what the owner rejected as "no identity".
- Hero: badge "Your people. Your story." / H1 "Big apps bury you. Nexa puts you
  first." / CTA "Start your own story." The name **Nexa is NOT being changed** —
  the owner explicitly said so.
- **No "24 hours" / "24h" copy anywhere on the landing page** (owner asked for it
  removed). Moments are referred to simply as "Moments". The stats strip no longer
  says "24h Disappearing stories"; it is now Yours / Real / 1-tap / 100%.
  `tests/` has no 24h assertion — do not reintroduce the phrase.
- **The page must still name the SURFACE** (Moments, short videos, profile you
  can follow, live rooms) even though the promise leads. `invite-links.test.js`
  asserts Nexa reads as broader than a messenger. Those assertions now test
  INTENT (does the title/hero name ≥2 of Moments/video/profile/live?) rather than
  exact strings, so headline edits don't produce false failures. Keep them
  intent-based.
- OG/Twitter copy is GENERATED: edit `scripts/inject-og-tags.py` (the
  `PAGES["index.html"]` entry) and re-run `python3 scripts/inject-og-tags.py`.
  Editing the meta tags directly in index.html gets overwritten on the next run.
  The generator preserves each file's existing line endings (index/signup/login/
  dashboard are CRLF; join/watch are LF).

## Install the app + legal pages (2026-10)
- **The "Install" entry point is the Android APK, NOT a browser PWA install.** The app download lives at `https://nexa-install.onrender.com`. `index.html`'s download button is now an `<a href="https://nexa-install.onrender.com" id="installBtn">` (the old `installPWA()` / `beforeinstallprompt` / `deferredPrompt` flow is GONE — do NOT bring back a PWA-install prompt there). The dashboard adds an **"Install Nexa app"** row in Settings (root list, after Storage & Cache) and an "Install the Nexa app" action inside the About sub-page; both call `openInstallAppPage()` (app-main.js) which opens `NEXA_APP_INSTALL_URL`. Do NOT point these at the PWA/`beforeinstallprompt`.
- **Real legal pages exist**: `privacy.html`, `terms.html`, `cookies.html` (self-contained, dark-themed, matching the app; authored by `/tmp/gen_legal.py`). They are linked from `index.html` footer + FAQ, from `login.html` / `signup.html` footers (`.auth-legal` links), and from the dashboard's Settings → About sub-page via `openLegalPage('privacy'|'terms'|'cookies')` (app-main.js, opens `NEXA_LEGAL_PAGES`). Do NOT go back to `href="#"` placeholders for Privacy/Terms/Cookies. Contact email used on the pages: `neuro_stack@outlook.com`.
- **Firebase Hosting rewrite caveat:** `firebase.json` rewrites `**` → `/index.html`. Static files (`privacy.html`, etc.) are still served because Firebase checks for a matching file BEFORE applying the rewrite, but confirm after deploy that `https://<site>/privacy.html` returns the page and not the landing page.

## Video views + account switcher removal (2026-11)
- **A video view counts ONCE PER PERSON, not once per session.** `bumpView()`
  (`nexa-videos.js`) writes `videos/{id}/views/{uid}` — the same marker shape as
  `/likes` and `/shares` — and does the marker `set` + the parent
  `views: increment(1)` inside ONE `runTransaction`. The old code bumped
  `views` behind a session-only `Set`, so re-opening a video after a reload (or
  on a second device) added another view. Do NOT go back to a plain
  `update({views: increment(1)})`.
- The marker is mirrored to `localStorage['nexa_vv_<uid>_<id>']` so a re-open
  this device already counted costs zero reads; `state.viewed` stays as the
  in-session fast guard. Your own video is still never a view.
- `deleteVideo()` calls `purgeSub(ref, 'views')` alongside comments/likes/shares,
  and it must stay BEFORE `ref.delete()` — the marker delete rule does a
  `get()` on the parent video doc to confirm the author, so purging after the
  delete would be denied.
- **Firestore rules** (`match /videos/{videoId}/views/{uid}`): read any real
  user; `create` only your own uid; `update: if false` (create-or-nothing);
  `delete` = the marker owner OR the video's author. Deploy with
  `firebase deploy --only firestore:rules`.
- **The device account switcher is REMOVED (2026-11) — do NOT re-add it.**
  Settings → Account used to list accounts saved on the device (`nexa_saved_accounts`)
  and offer "Switch"/"Add account". It is gone at the owner's request: no saved list, no
  `rememberAccount`/`getSavedAccounts`/`updateSavedAccountProfile`, no
  `renderAccountSwitcher`, no `switchToAccount`/`openAddAccount`/`startAccountSwitch`,
  no `.acct-*` CSS, and no `#accountSwitcherList`/`#accountAddBtn` rows.
- **The `?addAccount=1` sign-in mode went with it.** `login.html` and `signup.html` no
  longer have `NEXA_ADD_ACCOUNT` or `#addAccountBanner` (nor `.add-account-banner` /
  `.add-account-cancel`). Nothing generated that URL any more, and leaving the guard in
  front of `onAuthStateChanged` was a live hazard: it sat between the listener and the
  auto-login bounce, so a mistake there silently stopped auto-login for everyone. The
  listeners are now the plain `if (user && !isAutoLoggingIn)` / `if (user && !isCreatingAccount)`
  forms — keep them that way.
- **The Account sub-page itself SURVIVES** (Settings → Account): it still shows the
  signed-in email (`#accountEmail`, painted from `openSettingsSubPage('account')`) and the
  Sign Out button. Only the switcher group was removed. Do not delete the whole sub-page.
- Sign-out (`handleLogout`) still calls `nexaCacheClearAll()` — with the switcher gone that
  is the ONLY thing scrubbing `nexa_cache_*` between accounts on a shared device, so it
  must stay.
- `tests/views-and-accounts.test.js` asserts the removal in both directions: that every
  switcher symbol/markup/CSS rule is gone, AND that the Account sub-page, its email row,
  Sign Out, and both auth pages' auto-login bounces still work.

- `tests/views-and-accounts.test.js` drives the real `bumpView` functions in a `vm`. `tests/settings-card-style.test.js`
  counts settings rows — it is now 29 rows / 23 groups, so adding a settings row
  means bumping those numbers.

## Smoothness pass (dashboard.css — "SMOOTH & EASY 2026")
- **The app had 100+ `backdrop-filter` blurs, including on the surfaces that are on screen and scrolling the whole time** (`.sidebar`, `.chat-header`, `.input-area`/`.input-wrap`, `.stories-bar`, `.search-wrap input`, `.mobile-bottom-nav`) and on **every received message bubble** (`.msg.them .bubble`) and reply quote. Each blur re-samples + blurs the page behind that element on every scroll frame — the single biggest cause of heavy/janky scrolling. The appended "SMOOTH & EASY 2026" block in dashboard.css turns the blur OFF on those persistent surfaces and gives them a clean solid surface (`var(--bg-1)`/`var(--bg-2)`) + soft elevation instead. Frosted glass is now reserved for TRANSIENT overlays (modals, sheets, toasts) where it actually reads as glass. Do NOT re-add `backdrop-filter` to the persistent chrome — if you want frost on a new overlay, that's fine, but not on the sidebar/header/composer/bubbles.
- **`.app { padding-bottom: 0 }`** — `.app` had a blanket `padding-bottom: 56px` left over from a legacy bottom nav, so on DESKTOP the composer floated ~56px above the viewport bottom. The real mobile nav is `.mobile-bottom-nav` (62px, inside the 768px media query, with its own reserved space). Verified at 390/1000/1920px: `.input-area` bottom == viewport bottom, no horizontal overflow. Do NOT reintroduce a blanket `.app` bottom padding.
- **Scroll hot paths**: dropped the permanent `will-change` on `.users`/`.messages`/`.user-item`/`.msg` (a no-op that can pin a layer all session), kept `transform: translateZ(0)`, and added `overscroll-behavior: contain` to `.users`/`.messages`/`.settings-scroll-area`/`.connect-view` + the `.tab-pane` scroller. `.user-item:hover` no longer nudges `translateX` (it's a calm tint), and the avatar no longer transitions (repaint on pointer move).
- **Tab switch**: `.tab-pane.active` gets a 220ms `nexaPaneIn` fade/slide (respects the global reduced-motion guard).
- **Reduced motion**: a global `@media (prefers-reduced-motion: reduce)` now neutralises animations/transitions app-wide.
- **Composer**: `#text { max-height: min(22vh, 140px) }` caps the auto-grow so the composer can't balloon on tiny screens.

## Splash boot gating + "new update available" prompt (do NOT regress)
- **The splash cannot finish (reach 100, so it lifts) until the CONNECTIONS snapshot has landed.**
  `NEXA_BOOT_STEPS` has a dedicated `connections: 10` milestone (users/community
  were lowered to 10 to keep the total at 100) fired from `startConnectionsListener`'s
  first snapshot alongside `_connectionsLoaded = true`. Without this the dashboard
  revealed "ready" while `myConnections` was still empty, so `renderUsers()` painted
  "No users found" until the user reopened the app — the exact cold-start bug.
- **"Loading" must never read as "no connections".** `renderUsers()` computes
  `loading = list.length === 0 && !(allUsersData.length > 0 && _connectionsReady())`
  and passes it to `renderUserList(list, loading)`, which renders
  "⏳ Loading your chats…" instead of "👋 No users found" while either the users or
  the connections snapshot is still pending. The self-contact pins the list so the
  empty state usually only shows during a search — that's why the gate lives there.
- `_connectionsReady()` is a TDZ-safe wrapper around `let _connectionsLoaded`
  (a cached `renderUsers()` can run before the listener section executes). Read the
  flag through it, never directly.
- `renderConnectDiscover()` likewise shows "⏳ Loading users…" until `allUsersData`
  is populated, so the Connect tab doesn't flash "No users found" on the directory.
- `saveCachedUsers()` no longer bails on an empty list (the guard now only checks
  `currentUser`) so the inline instant-paint cache survives a momentary empty render.
- **App update prompt (persists until the user CLICKS Update now):**
  `NEXA_LATEST_APP_VERSION` in `app-main.js` (next to `NEXA_APP_VERSION`) is bumped
  on every release. While `isAppUpdatePending()` is true (running build < latest AND
  the user hasn't actioned it) the client keeps a green dot on the **Settings** menu
  item (desktop rail `settingsTabDotDesktop` + mobile `settingsTabDotMobile`,
  `.app-update-dot` in dashboard.css) AND re-shows `#appUpdateModal` on **every app
  open**. The reminder is cleared ONLY by `updateAppNow()` ("Update now"), which
  writes `nexa_update_resolved_<uid>` and opens `NEXA_APP_INSTALL_URL` (the APK
  install page). `dismissAppUpdate()` ("Later"/close) merely hides the modal for the
  current session — it does NOT record anything, so the prompt returns next open.
  There is deliberately **one** persisted key (`nexa_update_resolved_<uid>`); do NOT
  add a "seen/popup" key that hides the prompt indefinitely — the user wants the
  popup to stay until they actually tap Update now.
- **The prompt is gated on the DEVICE's installed version, not a hardcoded build.**
  `getDeviceAppVersion()` asks the native shell (`window.NexaAndroid.getAppVersion()`,
  backed by `BuildConfig.VERSION_NAME`) and falls back to the `NexaMobileNative/<v>`
  User-Agent marker. On the APK, `isAppUpdatePending()` is
  `deviceVersion < NEXA_LATEST_APP_VERSION`, so a device that already installed the
  latest APK is NEVER prompted again (no repeated popup). On the plain web (no
  installed-app version) it falls back to `nexa_update_resolved_<uid>` vs the running
  build. `NEXA_APP_VERSION` is only the web fallback baseline now — keep it in sync
  with the APK `versionName`. When you bump `NEXA_LATEST_APP_VERSION`, also bump the
  APK `versionName`+`versionCode` so the two axes agree. The Android side must keep
  exposing `getAppVersion()` and the dynamic UA — without them the web reverts to
  prompting every device forever.
- Boot call site: `checkAppUpdate()` runs right after `checkReturningUserWelcome()`
  in the ready branch of `auth.onAuthStateChanged`. The modal is `.app-update-overlay`
  (z-index 11000, same band as the welcome modal).
- **Publish order matters (the "dot never shows" trap).** The download URL is a
  fixed release tag (`releases/download/latest/Nexa-Messenger.apk`), so the
  published APK's `versionName` and `NEXA_LATEST_APP_VERSION` must move together,
  and the APK must be uploaded BEFORE the web constant is raised. If the constant
  is above what `latest` serves, every native device is permanently "behind" and
  the prompt never clears after updating. If it is below, the dot/modal never fire.
  `tests/invite-links.test.js` section 9 asserts the two stay equal. As of
  2026-12-16 the 1.9.0 APK (versionCode 14) IS published and verified inside the
  shipped binary (`pyaxmlparser`: versionName 1.9.0 / versionCode 14; the dex
  contains `publicDirFor` + DIRECTORY_MOVIES/PICTURES/MUSIC) — so
  `NEXA_LATEST_APP_VERSION` is `1.9.0` on both sides.
  **A native-only fix ships NOWHERE unless the version moves.** 1.8.0 was
  published twice, so a device that installed the first one reported
  deviceVersion == latest and was never prompted again. When a fix is in
  `nexa-andriod`, bump `versionCode`+`versionName` AND the web constant in the
  same release, and record the native diff as `android-<topic>.patch` in this
  repo (add it to `patchOrder` in `tests/invite-links.test.js` section 9 — the
  newest patch's `+ versionName` IS the asserted source of truth).
  `tests/update-gate.test.js` pins the gate itself: a device on latest is not
  prompted, a device one minor behind is, and `_cmpVersion` is numeric so
  `1.10 > 1.9` (a lexical compare would strand everyone on 1.9 forever).

## Sign-in first-load, notification history, calls, in-app update (2026-10)
- **First load after sign-in must NOT block on FCM.** `auth.onAuthStateChanged`
  previously did `await initFCM(user.uid)` BEFORE `startUsersListener()`. On a
  brand-new sign-in `initFCM` raises the OS notification-permission prompt, so
  the await never resolved until the user answered — the users/connections
  listeners never started and the app showed an empty list ("doesn't load
  perfectly until you close and reopen"). `initFCM` is now fire-and-forget
  (`.catch(...)`), so listeners start immediately. Do NOT re-add the `await`.
- **`startUsersListener()` self-heals.** It has an error handler that falls back
  to the cache and retries up to 3 times (1.5s/3s/4.5s), and resets its retry
  counter on every successful snapshot. A first-load hiccup no longer leaves the
  list stuck on "Loading users…". Do NOT remove the retry.
- **`loadProfile()` retries until the user doc converges (partial-doc race).**
  On a fresh sign-in `initFCM()`'s merge-write of `{fcmToken, fcmTokens}` races
  `loadProfile()`'s read, and Firestore's LOCAL view can transiently resolve to
  just the written keys — even for an explicit `{source:'server'}` get — then
  converge a moment later. `loadProfile()` then saw no `displayName` and wrongly
  pushed an existing user through the "profile setup" gate. It now retries a
  server-source read up to 6× (250ms apart) until the doc has a `displayName`
  before deciding setup is required. The server doc is never actually partial
  (REST poller confirmed 16/16 fields throughout) — this is purely a client
  local-view race, so a single forced read is NOT enough. Do NOT revert to one
  get().
- **Splash safety net is 8s** (was 12s) — long enough for a slow cold start,
  short enough that a stuck init can't hide the UI.
- **Notification history is LOCAL, not Firestore.** `recordNotificationHistory`
  / `openNotificationHistory` / `clearNotificationHistory` /
  `updateNotificationHistoryBadge` all read/write `localStorage` key
  `nexa_notif_history_<uid>` (`{items:[], lastViewedAt, updatedAt}`). The old
  `notifHistory/{uid}` doc cost ONE READ + ONE WRITE per notification — do NOT
  move it back to Firestore. History is therefore per-device.
- **Calls do NOT send a push notification** (product decision). `sendPushNotification`
  returns early when `isCall`; the call-initiation push was removed; the Calls
  toggle was removed from both notification settings surfaces; and `calls` is no
  longer in `NEXA_NOTIF_TYPES`. Incoming calls still ring in-app via the Firestore
  `calls` listener. Do NOT re-add the call push or the Calls toggle.
- **In-app update (no uninstall/reinstall).** `NexaAndroid.installUpdate()` (MainActivity)
  downloads `LATEST_APK_URL` (the `latest` release asset) to cache and hands it to
  the system installer via a FileProvider. Requires `REQUEST_INSTALL_PACKAGES`
  in the manifest + `@xml/file_paths` + the `${applicationId}.fileprovider`
  provider (already added). On Android 8+ if the user hasn't granted "install
  unknown apps", the app opens the per-app setting and asks them to tap Update
  again. Web `updateAppNow()` and `openInstallAppPage()` call the bridge when
  inside the APK with a pending update; otherwise they open the download page.
- **`window.open()` is a SILENT NO-OP inside the APK (do NOT use it for links).**
  The WebView never calls `setSupportMultipleWindows`/`setJavaScriptCanOpenWindowsAutomatically`,
  so a click that calls `window.open(...)` appears to do nothing at all. That is
  what "I can't update" actually was: `openInstallAppPage()` fell through to
  `window.open(NEXA_APP_INSTALL_URL, '_blank')` and the download page never
  opened. Use `nexaOpenLink(url)` (app-main.js) instead — it navigates in place
  when `isNexaNativeApp()` and only opens a tab on the web. `openInstallAppPage()`
  and `openLegalPage()` both go through it now. Any NEW external link added to
  the dashboard must use `nexaOpenLink`, not `window.open`. Navigating in place
  also keeps the user inside the shell, where the `DownloadListener` +
  `.apk` entry in `looksLikeDownloadable()` can actually catch the file.
- **`onActivityResult` MUST handle `INSTALL_PERMISSION_REQUEST_CODE`.** Sending
  the user to "Install unknown apps" and then doing nothing on return
  dead-ended the whole flow: the toast said "tap Update again" but the cached
  `cache/updates/nexa-update.apk` was deleted by the next `downloadAndInstallUpdate()`
  run, so a slow or repeated grant never completed the install. The handler now
  re-checks `canRequestPackageInstalls()` and, if allowed, relaunches the
  installer for the APK already in cache. Do not remove it.
- **The `latest` release asset and `NEXA_LATEST_APP_VERSION` are separate axes.**
  Verify a shipped APK by reading `versionName` out of `AndroidManifest.xml` and
  checking the dex for the changed symbols — a green CI run only proves it
  compiled, not that the right build was published.
- **Settings install entry highlights.** `updateAppUpdateDot()` toggles
  `.settings-row-highlight` on `#installAppRow`, `.settings-action-btn-highlight`
  on `#installAppBtn`, the inline dots `#installAppDot`/`#installAppBtnDot`, and
  swaps `#installAppSub` text to "Update available — tap to update" when
  `isAppUpdatePending()`; on Android web it also lights up once
  `beforeinstallprompt` has fired (`_pwaInstallAvailable()`).
- **Release version bump checklist:** publishing an update means bumping BOTH
  `NEXA_LATEST_APP_VERSION` in `app-main.js` AND the native `versionName`/
  `versionCode` in `nexa-andriod/app/build.gradle`. If they don't match, the
  native app either never sees the update or prompts forever. The APK workflow
  (`.github/workflows/build-apk.yml`) republishes the `latest` release tag on
  every push to `main`; the app downloads from that tag.

## Group features (2026-10): join cutoff, mentions, edit
- **New members see an EMPTY group until new messages arrive (no back-history).**
  `selectGroupChat()` calls `resolveGroupJoinedAt(groupId)` before subscribing;
  it reads THIS user's own `groups/{id}/members/{uid}` doc (1 cheap read) and
  returns a ms cutoff ONLY when the member provably joined after the group
  existed (`joinedAt > group.createdAt + 5000`). `loadGroupMessages(groupId,
  joinedAt)` then adds `.where('createdAt','>=',joinedAt)` to the existing
  `.orderBy('createdAt','desc').limit(60)` — single-field range on the same
  field as the orderBy, so NO composite index. The creator / original members
  (and legacy member docs with no `joinedAt`, or an unreadable `createdAt`)
  get `null` → see everything. NEVER hide history when `createdAt` can't be
  read: `groupCreatedAtMs()` normalizes number | Timestamp | `{seconds}` and
  an unknown value returns 0 → show-all. The empty state reads "No messages
  yet. Send a message to say hello!" (deliberately no "history hidden" notice).
- **@mentions carry the tagged uids + notify.** The @-popup already resolves
  each person's uid; `insertMention(name, uid)` now records it in the module
  `pendingMentionUids` Set. On send, `resolveMentionedMembers(text)` turns the
  Set into `mentions: [{uid,name}]` (dropping anyone whose `@Name` was deleted
  before sending, and never self-mentioning) and `sendGroupMessageWithExtras`
  writes it on the message. `renderMentionText(text, mentions)` renders the
  normal blue `.mention-highlight`, but when `mentions` contains MY uid my
  `@name` gets `.mention-highlight-me` (amber pill) AND `buildGroupMessage`
  adds `.msg-mentioned-me` to the bubble (inset amber left border). A separate
  targeted push (`🔔 {sender} mentioned you`, `isMention:true`) goes to the
  tagged members in addition to the normal group push. `pendingMentionUids` is
  reset on send and on every chat/group switch.
- **Group-list "@" mention badge.** `recordGroupMention()` (called from the
  group messages listener) tracks the newest message that tags me per group in
  `groupMentionAlerts`; `isMentionedInGroup()` compares it against
  `getCommunitySeen()['g_'+id]` (set by `markCommunitySeen` on open). The badge
  (`.comm-mention-badge`) shows in `renderMyGroups()` until the group is opened.
  `groupMentionAlerts` is declared with `var` + guarded reads so an early
  render can't TDZ-throw.
- **Group message EDIT.** The ctx menu Edit item is no longer `!isGroup`-gated;
  `startEdit()` looks the message up in `currentGroupMessages` when in a group,
  and `saveEditMessage()` writes
  `groups/{id}/messages/{msgId}` (optimistic local repaint via
  `renderGroupMessageList` + rollback on failure) instead of `chats/{id}`.
  Group bubbles show the `(edited)` label. Channels still have NO edit (by
  design — "groups alone").
- Firestore rules needed no change: group messages are already readable by
  signed-in users and the edit is owner-only (client only offers Edit for
  `fromMe`). The messages `where` is a single-field range → no index deploy.

## Firestore plan-limit "taking a short breather" screen (maintenance.js + maintenance.css)
- **The problem it fixes:** when the Spark daily read/write quota is exhausted
  Firestore throws `firestore/resource-exhausted` (often alongside
  `unavailable`). Previously the app just hung — login bounced to a dashboard
  that couldn't load, and the dashboard sat on "Loading users…" forever with no
  explanation.
- **Two shared, dependency-free files** loaded by BOTH the auth pages
  (`login.html`, `index.html`) and `dashboard.html`:
  - `maintenance.js` exposes `window.NexaMaintenance` with
    `isQuotaError(err)`, `check(err)`, `guard(promise)`, `show()`, `hide()`,
    and an overridable `signOut()`. `isQuotaError` matches the CANONICAL
    `resource-exhausted` code AND message text (`resource_exhausted`,
    `quota`, `exceeded`) AND `unavailable`, handling Error objects, nested
    `{error:{code|message}}`, and plain strings. `show()` is idempotent and
    builds a full-screen branded overlay (`.nexa-maint`, z-index 2147483000 —
    above every modal/splash) with "Try again now", an auto-retry countdown
    (`RELOAD_SECONDS` = 60 → `location.reload()`), the truncated uid, and a
    Sign-out link. `unhandledrejection` + `error` listeners are a global net.
  - `maintenance.css` is self-contained (own variables + font stack) so it
    renders identically on auth pages and the dashboard.
- **Wiring:** `app-main.js` has one helper `nexaNoteQuotaError(err)` (no-op if
  the module isn't loaded). It's called from every major listener error
  callback — users, shared presence, account status, connections,
  loadUnreadCounts, messages A/B/self, status, groups, group messages,
  channels, discover-channels, channel posts — plus the `loadProfile` catch.
  `login.html` checks it in the auto-login `getDoc` catch and the `login()`
  catch; `index.html` in its auto-login fetch catch. Each page overrides
  `Sign out` to also drop the Firebase session.
- **Do NOT** add a separate maintenance screen per page, and do NOT gate
  `show()` behind a flag that a later `check()` can't raise — the whole point
  is that a dozen listeners failing at once produce ONE screen, not many.
- Verify with `node /tmp`-style headless tests (DOM stub): detection across
  codes/messages/nested/string/null, idempotent show, hide, and guard
  pass-through/rethrow — 19/19 in the authored suite.


## Video comments: nested reply chains (do NOT regress)
- **A reply to a reply MUST render.** The comment tree (`buildCommentTree` in
  `nexa-videos.js`) has always supported arbitrary depth, but `renderComments`
  painted exactly ONE level: `reps.map(r => commentHtml(r, c))`. Anything
  replying to a reply therefore existed in Firestore and was NEVER shown — not
  collapsed, not behind a toggle, simply invisible in the comment section. The
  fix is `renderCommentBranch(node, tree, depth)`, which renders a reply and
  recurses into everything replied to it. Do NOT flatten back to a single
  `commentHtml` map.
- **The thread toggle counts the WHOLE chain.** `countThreadReplies(tree, cid)`
  walks all descendants, so a thread with a reply-to-a-reply reads
  "View 3 replies" instead of "View 1 reply". Counting only `reps.length`
  under-reports and makes the hidden chain look like it does not exist.
- **`buildCommentTree` returns `{top, replies, byId}`.** `byId` is what lets a
  nested reply resolve its ACTUAL parent for the `@name` prefix. Without it a
  deep reply either shows no `@` or shows the thread root, which is wrong.
- **Nested replies stay open inside an expanded thread.** Visibility is decided
  once by the ROOT toggle; a reply-to-a-reply must not need a second tap.
  `toggleReplies` resolves any id up to its root before flipping
  `state.expandedThreads`, so a nested id never creates a dead expansion key.
- **Indent is capped at depth 4** (`.nv-comment-d2`/`-d3`/`-d4`, 26/20/14px).
  Uncapped chains squeeze the text into a 2-character column on a phone. Depth
  5+ shares the d4 indent. `.nv-comment-replies-nested` adds no indent of its
  own — the child comment carries the margin — so a chain does not double-shift.
- **Orphaned replies (parent deleted / not in the snapshot) fall back to top
  level** so they stay visible instead of vanishing. `countThreadReplies`
  guards against a malformed cycle.
- **Liking a COMMENT notifies its author** (`liked your comment`, flags
  `isVideo`/`isVideoComment`/`isVideoCommentLike`), fired in the transaction's
  `.then()` so it only runs on a successful LIKE — never on unlike, never on
  your own comment, never on the rollback path. Liking a video already
  notified its author; comment likes were the silent odd one out.

## Edit profile must open on the SAVED values (do NOT regress)
- **`allUsersData` NEVER contains your own doc** — `startUsersListener` skips
  `doc.id === currentUser.uid`. `openEditProfile()` used to read your record
  from it, so it always got `{}`: the cover preview, bio and link came up BLANK,
  and pressing Save then wrote those blanks back, **silently deleting the
  user's cover and bio**. That was the "edit profile loses my picture" bug.
- **`nexaMyRecord()` is the single resolution order, cheapest first:**
  `nxProfileData` (the open profile) → `window.profileObj` (mirrored own doc)
  → `allUsersData` (never matches, but harmless) → `null`. Only a `null` result
  triggers ONE `users/{uid}.get()` so a cold start still opens on the real
  values. A known record with values means NO read at all (Spark quota).
- **`nxEditRecordLoaded` gates Save.** `_nexaFillEditProfile(null)` sets it
  `false`; a real record (sync or from the async read) sets it `true`. While it
  is `false`, `saveEditProfile()` REFUSES and toasts "Could not load your
  profile" — otherwise the blank form would be written over the real
  bio/link/cover. Do NOT drop this guard or soften it back to "skip only
  coverUrl": bio and link were being wiped too.
- The async read only patches a field the user has NOT started typing in
  (`if (bioEl && !bioEl.value) ...`), so a late response can't overwrite an edit.
- `saveEditProfile()` then writes `{bio, link, coverUrl}` with merge and mirrors
  the result into `allUsersData`, `window.profileObj` and `nxProfileData`
  (repainting via `nexaProfileShow`) so the profile updates without a reload.

## Video edit changes the CAPTION only (do NOT regress)
- The sheet (`openEditVideo`) exposes exactly ONE editable control — the caption
  textarea (`#nvEditCaption`, `maxlength="300"`) — plus a note that the clip
  itself cannot be changed. There is deliberately NO file input and no other
  field. `saveEdit()` writes `update({ caption })` and nothing else: do NOT add
  videoUrl/thumbUrl/duration to that update.
- **`findVideo(id)` consults `state.seen`** as well as the loaded feed page
  (`state.videos`) and the Settings list (`state.myVideos`). The profile grid
  loads its own docs, so editing an older post from the grid used to answer
  "Video not found". The grid hands each own video over via
  `window.nexaVideosRemember(v)` (exported as `rememberVideo`, which MERGES so
  a later partial refresh can't drop fields), and `openEditVideo(id, doc)`
  accepts the doc directly. Keep both paths — the grid is where users manage
  their videos.
- `nexaGridTileHtml` (app-main.js) is the only place that remembers grid docs;
  it runs for own tiles only (`mine`).

## Notification History is a feed of what happened TO you (do NOT regress)
- **`nexaNotifyEvent(title, body, target, extraData, targetUid)` only files a
  history row when the event is actually yours.** Every caller of it is a
  SENDER firing a push at someone else (`targetUid` = the recipient), and it
  used to record unconditionally - so liking a video wrote "Me liked your
  video" into the LIKER's own Notification History, the app reporting your own
  action back to you as a notification. Same for comment, reply, @mention,
  follow and connect. The guard is `aimedElsewhere`:
  `!!(targetUid && me && targetUid !== me)` → push only, file nothing.
  A missing target or `targetUid === me` is a local event and IS filed.
  Do NOT "fix" this by removing the guard; do NOT re-add unconditional filing.
- **The RECIPIENT's row comes from a different path and was never affected.**
  `messaging.onMessage` (app open) and `flushPendingPushHistory()` (the SW parks
  each push in IndexedDB and the page drains it on boot) both call
  `recordNotificationHistory()` DIRECTLY. They do not go through
  `nexaNotifyEvent`, which is why tightening that function is safe and why the
  recipient still gets likes/comments/tags in history. Keep those two call
  sites direct.
- **Icon order matters: `isVideoCommentLike` must be matched BEFORE
  `isVideoComment`.** A comment like sets BOTH flags, so the comment branch won
  and "liked your comment" showed a 💬 bubble instead of ❤️. Same class of bug
  as the flag-first rule for `isMention`/`isGroup` in the same function.
- **The deep-link target is `videoId`, not `id`.** `notifTargetForData` reads
  `data.videoId || data.vid`, so every video-family push MUST carry `videoId`
  (they all do via the `{videoId: id}` flag object). A push with only
  `{type:'video', id}` still reaches the row, but the tap target falls back to
  `moments` — check `videoId` first when a history tap opens the wrong place.
- Tests for all of the above live in section 7 of
  `tests/notification-coverage.test.js` (sender files nothing / push still
  goes out / recipient files / icon / deep-link / chip).

## Notification coverage audit (`tests/notification-coverage.test.js`)
- Run `node tests/notification-coverage.test.js`. It evaluates the REAL
  `sendPushNotification` / `nexaNotifyEvent` / `recordNotificationHistory` from
  `app-main.js` in a vm with a `fetch` spy, then drives every category gate,
  every tagging path, hide-preview, call suppression, dedupe tags and history
  writes. It also structurally asserts that all 17 notifiable surfaces still
  have a push call site (video like/share/comment, comment reply/@mention/like,
  follow, connect request/accept, group add/@mention/@all, story post/reply/
  answer, 1:1 message, group invite, channel invite).
- **`videos` IS a notification category** (`NEXA_NOTIF_TYPES` includes it, and
  both Settings surfaces have `tabNotifVideos` + `notifVideos`). `videos: true`
  is in the `notificationSettings` defaults. If video notifications ever go
  silent, check that flag before anything else — `sendPushNotification` returns
  early when `isVideo && !notificationSettings.videos`.
- **`extractFn` must be PAREN-AWARE.** A default parameter such as
  `extraData = {}` contains braces; jumping straight to the first `{` lands
  inside the parameter list and truncates the extracted function into a syntax
  error. Match the parameter list first, then the body.
- `notif-history.browser.test.js` needs Playwright, which is NOT installed in
  this environment — it fails on a clean tree too. Ignore it; every other suite
  runs with plain `node`.

## Group & Channel invite links + join.html landing (do NOT regress)
- **Share links point at `join.html`, not the dashboard.** `nexaJoinUrl(param, code)`
  (app-main.js) builds `${origin}/join.html?joinGroup=<code>` or `?joinChannel=<code>`.
  `getOrCreateGroupInviteLink()` / `getOrCreateChannelInviteLink()` create a code on
  the group/channel doc (`inviteCode`) and return that URL; `resetGroupInviteLink()` /
  `resetChannelInviteLink()` regenerate it (admin-only). Buttons: "Invite via Link" +
  "Reset Invite Link" in Group Info; "Share Channel" (now an invite link) + "Reset Link"
  in Channel Info. `shareGroupInviteLink` / `shareChannelInviteLink` / `shareCurrentChannel`
  all share the real code via the shared `nexaShareInvite()` helper. Before this,
  `shareGroupInviteLink()` shared `window.location.href` with NO code and nothing called
  `getOrCreateGroupInviteLink()` — the link joined nothing.
- **`join.html` is a self-contained landing page** (its own Firebase config, module
  script, and CSS — it does NOT load app-main.js). It previews the group/channel
  (name, icon, member/subscriber count), and:
  - **Android** shows an "Open in app" button that navigates to an
    `intent://<host><path>#Intent;scheme=https;package=com.nexa.messenger;S.browser_fallback_url=<this page>;end`
    URL. With the app installed Android opens it; without, `browser_fallback_url`
    keeps the user on this page. (A plain custom scheme can't carry the code, so the
    intent reuses the https URL and the app must declare an App Link to receive it.)
  - **Desktop / no app** just shows "Open Nexa" / sign-in buttons.
  - **Signed out** → routes to `/login.html?next=<this invite url>` (or `/signup.html`).
  - **Signed in** → routes to `/dashboard.html?joinGroup|joinChannel=<token>`.
- **`?next=` is honoured by login.html AND signup.html** (`nexaNextTarget()` /
  `nexaSignupNextTarget()`) so an invite survives authentication. It is same-origin
  ONLY: absolute (`https://…`), protocol-relative (`//…`) and non-`.html` values fall
  back to `dashboard.html`. Do NOT loosen this — it would be an open redirect.
- **Invite tokens are resolved by BOTH `inviteCode` and doc id.** `checkGroupInviteUrlParam()`
  uses `_resolveGroupByInviteToken()` and `checkChannelInviteUrlParam()` uses
  `_resolveChannelByInviteToken()`: each tries the `inviteCode` query first, then a
  direct doc-id get. That keeps new share links (code) and legacy in-chat cards
  (doc id) both working.
- **Already-joined is reported, not re-joined.** Both param handlers and the in-chat
  `resolveGroupForInvite()` check membership (memberUids / members doc / ownerUid /
  createdBy) and show "✓ You're already in …/following …" instead of silently adding
  again — which also stops `membersCount`/`subscribersCount` inflation. The group
  join writes `memberUids: arrayUnion(...)` alongside the increment (the old param
  handler only incremented the count and never added the uid, so `memberUids` drifted).
- **APK side:** `SFWebSolution/nexa-andriod` (package `com.nexa.messenger`) now
  ships the deep-link intent filters — see the "Android App Links / Open in app
  deep link" section below. Without them (or on an APK older than 1.3.0) the web
  half degrades gracefully.
- **An invite link from a device on an OLD app version (≤1.2.0) still works.**
  join.html offers no hand-off to a package that can't receive one: the
  `intent://…;package=com.nexa.messenger;S.browser_fallback_url=…` fires, Android
  finds no matching filter and follows `browser_fallback_url`, so the user lands on
  `/login.html?next=<invite>` (or `/dashboard.html?joinGroup=…`) in the browser and
  joins there. The `nexa://` scheme leg also no-ops on an old build (nothing
  claims it). They just don't get the "opens straight into the app" shortcut, and
  the in-app update gate prompts them to update (the dot/modal from
  `NEXA_LATEST_APP_VERSION`). Note the fixed `releases/download/latest/...` URL means
  a device must update to the CURRENT latest before the prompt clears — see the
  version-invariant note in the update-gate section.
- **Where the join actually runs:** `checkGroupInviteUrlParam()` /
  `checkChannelInviteUrlParam()` run on `dashboard.html` boot (after auth), so
  `dashboard.html?joinGroup=…` performs the join there. `login.html`/`signup.html`
  redirect a `?next=` `/join.html?…` target to `/dashboard.html?joinGroup=…`
  (`nexaDashNext()`), which is fine because the dashboard handles it. join.html's
  native `autoContinue()` sends a signed-in WebView straight to
  `dashboard.html?joinGroup=…` too. A signed-out native user gets the card and the
  in-browser login fallback (the WebView normally restores its Firebase session, so
  this is the rare case).

## Group list preview accuracy (do NOT regress)
- `groupMsgSnippet(msg)` (app-main.js) is the single preview-string helper (text /
  📷 Photo / 🎥 Video / 🎤 Voice note / 📎 File / 📊 Poll).
- `updateGroupPreview(groupId, snippet, senderName, prefix, mentionUids, at)` is the
  single WRITER of a group's `lastMessage` / `lastMessageTime` / `lastSenderName` /
  `lastMentionUids`; it also mirrors the change into `myGroups` and re-renders so the
  list repaints instantly. `at` is the preview TIMESTAMP — pass the surviving newest
  message's `createdAt` on delete/edit so the row keeps its real time instead of
  jumping to "now" (which also mis-sorted the list).
- It is called from EVERY path: send (`sendGroupMessageWithExtras`), forward
  (`⤳` prefix), edit (`saveEditMessage`, only when the edited msg is the newest), and
  delete (`refreshGroupPreviewAfterDelete()` re-reads the newest remaining message).
  Previously ONLY send updated the preview, so deleting/editing/forwarding left a
  stale or wrong preview in the chat list.
- **Tag-then-delete must not leave an "@".** The chat-list "@" badge is derived
  ENTIRELY from the group doc's denormalized `lastMentionUids` + `lastMessageTime`
  (vs the per-group `getCommunitySeen()` stamp) — there is NO client-side
  mention-alert accumulator any more. The old `groupMentionAlerts` +
  `recordGroupMention` kept the MAX mention timestamp forever and only wrote
  `if (newest)`, so deleting the tagging message (or editing the `@name` out) left
  the badge stuck until the group was reopened. Now `updateGroupPreview` writes
  `lastMentionUids` from `mentionUidsOf(msg)` on send/forward/edit and from the
  re-read newest message on delete, so the badge disappears the instant nothing
  tagging you remains. `renderMyGroups()` shows a solid amber `@`
  (`.comm-mention-badge-me`) only when the newest message tags ME and is UNSEEN; a
  quieter outline `@` when it tags someone else. `renderGroupMessageList()` calls
  `renderMyGroups()` so an open chat keeps the sidebar badge in step.
- **Editing recomputes mentions from the new text.** `saveEditMessage` seeds
  `pendingMentionUids` from the message's existing `mentions`, runs
  `resolveMentionedMembers(newText)` (keeps only uids whose `@name` still appears),
  and writes `mentions` on the message — so backspacing the `@name` out drops both
  the recipient's highlight and the badge. Don't revert to editing `text` only.
- Group avatars in the list go through `safeMediaUrl()` (was raw interpolation).

## Admin Intelligence dashboard (admin.html + server/admin-api.js) — do NOT regress
- **A range-aware analytics layer** sits at the top of the admin dashboard
  (`#anKpiGrid`, `.an-range`, `.an-grid` cards). The **7d / 30d / 90d range
  selector** (`NexaAdminAnalytics.setRange(days)`) drives the KPI tiles (Total,
  New, Active, Videos, Stories, Banned) with **period-over-period deltas** and
  inline sparklines; the weekday + activity-recency bars, content-mix doughnut,
  retention panel, Top-videos / Largest-groups leaderboards, and auto insights
  are computed from `users` + `presence` + `status` + `videos` + `groups` +
  `channels`.
- **`window.NexaAdminAnalytics`** (a self-contained IIFE near the end of
  admin.html) exports `init/refresh/setRange/countFor` and, for headless tests,
  `_pure` (`computeKPIs`, `computeWeekday`, `computeRecency`, `computeContentMix`,
  `computeRetention`, `buildInsights`, `rangeStart`, `delta`). `init()` is called
  from `initDashboard()`; `refresh()` from `render()`. Content analytics refresh
  every **120s** (NOT a realtime listener — keeps the read cost bounded).
- **The client reads ONLY collections the hardened rules expose to ANY signed-in
  user** (`users`, `presence`, `status`, `videos`, `groups`, `channels`). The
  admin signs in **anonymously**, and `chats`/`calls`/`connections` are
  party/member-only, so a client-side scan of them ALWAYS returns empty. There is
  deliberately **NO message/call engagement section** — an earlier
  `GET /api/admin/analytics` backend feed for those totals was **removed at the
  owner's request**. Do NOT re-add a `db.collection("chats")` scan to admin.html
  (it can never see the data) or resurrect that endpoint without being asked.
- **Table:** per-user **Videos / Stories** columns (from the content fetch,
  `NexaAdminAnalytics.countFor(uid)`) + two new filters (**New (7d)**,
  **Never seen**) + sort cases `videos`/`stories`. The users-table empty-state
  and loading-row `colspan` are now **10** (8 cols + 2) — bump BOTH if you add a
  column.
- **Leaderboards + per-user rows escape all user text** (`escapeHtml` on video
  captions, group names). Keep it that way — captions/names are user input.
- `admin.html` is **CRLF** — after editing run the normalize step.

## Admin: Top 20 removed, Communities added then REMOVED
- The **"⭐ Nexa Champions" Top-20** section is GONE from admin.html (UI, CSS,
  `renderChampions`, `reloadWeeklyStats`, `backfillReferrals`, `cachedMsgScores`,
  `cachedStoryScores`, `loadWeeklyActivity`, `weeklyActivityLoading`, and the
  `champ-*` CSS). The **`GET /api/admin/weekly-activity`** endpoint was removed from
  `server/admin-api.js` (Champions was its only consumer). The "Weekly Active" /
  "Stories this week" / "Referrals this week" stat cards are KEPT — weekly-active is
  now purely `lastSeen >= weekStart || createdAt >= weekStart` (no message/story
  score inputs). Do NOT re-add a leaderboard or the weekly-activity scan.
- **The "👥 Groups & Channels" (Communities) admin section was ADDED and then
  REMOVED again at the owner's request.** admin.html no longer has
  `#communitiesList` / `loadCommunities` / `renderCommunities` / `deleteCommunity`
  (nor the `.comm-*` / `.champ-*` CSS), and `server/admin-api.js` no longer has
  `GET /api/admin/list-communities` or `POST /api/admin/delete-community` (nor the
  `deleteCollection` helper). Do NOT re-add them unless the owner asks. They used
  the Admin SDK because the hardened rules only let an OWNER delete a community
  (an admin is not the owner) — re-add the UI and both endpoints together if that
  capability is ever wanted back.


## Channel post share cards (`/s/post/<channelId>_<postId>`) — do NOT regress
- **A channel post shares the POST, not the channel invite.** `shareChannelPost(postId)`
  used to hand out `getOrCreateChannelInviteLink()`, so the recipient got a "follow
  this channel" card with no trace of which post was meant. It now builds
  `channelPostShareUrl(channelId, postId)` → `nexaSharePageUrl('post', '<channelId>_<postId>')`
  (i.e. `https://nexa-backend-e6pq.onrender.com/s/post/<channelId>_<postId>`). The
  invite link survives ONLY as a fallback when no post id is available.
- **Token format is `<channelId>_<postId>` split on the FIRST underscore.**
  Firestore auto-ids are `[A-Za-z0-9]{20}` and can never contain an underscore, so
  the join is unambiguous. `parseChannelPostToken()` (app-main.js) and the backend
  resolver both validate each half against `[A-Za-z0-9]+` before any Firestore
  read — a crafted token like `chan_../../x` is rejected, not traversed. Do NOT
  switch to a delimiter that auto-ids could contain.
- **The card is a different SHAPE from the entity cards, deliberately.** Profile /
  channel / group / video cards are "square avatar above a name" — right for an
  entity. A post is CONTENT, so `renderPostCard()` (backend) makes the content the
  hero: a 940×470 art strip, the post's own words set large underneath, and the
  channel reduced to a corner chip. Reusing the entity card for posts would render
  a shared post as a nameless avatar.
- **Art per post kind:** photo → the image; video → a Cloudinary poster frame
  (`cloudThumbFor()`, `so_0,w_940`, exactly the transform `nexa-videos.js`
  `cloudThumb()` uses) plus a play badge; poll → drawn option bars; voice note →
  a waveform panel; file → a page glyph. A dead/unfetchable image falls back to
  the drawn panel rather than leaving a hole.
- **Privacy: a post in a non-public channel resolves to `null`** (`isPublic ===
  false`), same rule videos already use. Two guessed ids must not leak private
  channel content into a public card.
- **`?post=` deep link** (`checkChannelPostUrlParam`, booted next to
  `checkVideoUrlParam`): strips the param, opens the Community tab + the channel
  feed, then scrolls to and flashes `#post_<id>`. The feed listener only loads the
  newest **40** posts, so a shared OLDER post is fetched directly and **pinned**
  (`pinChannelPost` → `window._nexaPinnedPost`) into the rendered list with a
  `.channel-pinned-note` banner ("Showing the shared post" / "Back to latest").
  Without the pin a valid deep link to an older post would read as "post no longer
  available". `selectChannelFeed()` clears the pin so it never carries across
  channels, and pinned posts skip `recordPostView` so re-rendering the feed does
  not inflate view counts.
- **The landing page's "Open in browser" link carries the post deep link.** It
  points at `entity.deepLink` for posts; for other kinds it still points at the
  bare dashboard. Pointing a desktop recipient at `dashboard.html` with no
  parameter drops them in an empty app with no idea what was shared.
- Regression suite: `node tests/channel-post-share.test.js` (56 checks) —
  URL/token rules, snippet per post kind, `shareChannelPost` no longer leading
  with the invite link, the deep-link handler's pin/private/malformed paths, the
  banner UI, and CRLF + CSS brace integrity. Backend side:
  `node share-pages.test.js` in `nexa-backend` (107 checks).


## Invite/preview regression suite
- `node tests/invite-links.test.js` — headless checks (403 at last count). It extracts
  the REAL functions from app-main.js/login.html/signup.html/join.html via brace
  matching and evaluates them in a `vm` context (invite URL builder, snippet helper,
  `?next=` open-redirect guard, the join.html intent://+nexa:// URL builders and the
  `isNativeApp` UA predicate), and asserts the structural invariants (resolvers,
  already-joined messages, every preview path, admin removal, backend endpoints,
  join.html/deep-link bits, and the Videos player/share/deep-link invariants:
  in-place card patching, ±10s seek, scrubber, transactional like, watch.html link).
  No Firebase needed.
- `node tests/videos-player.test.js` — loads the REAL `nexa-videos.js` in a `vm` with a
  compact DOM + Firestore stub and proves the behaviours end to end: a feed snapshot
  REUSES the card and never recreates the `<video>` (no restart), double-tap
  right/left seeks ±10s, scrubbing sets `currentTime`, likes run through
  `runTransaction`, and share uses the `watch.html` canonical link. 14 checks.
- `node tests/videos-sound.test.js` — same harness style, covers the audible-playback
  rules (sound default, `tryPlay` muted fallback, `toggleSound` persistence). 9 checks.
- `node tests/videos-share.test.js` — same harness style, covers the share flow
  end to end: a completed share counts exactly once and advances the badge
  (including a large count where the rounded label would swallow the `+1`), a
  cancelled sheet never counts, a double tap opens ONE sheet and counts once, a
  lagging snapshot cannot reset the count, the clipboard fallback counts, and
  liking/sharing notifies the author (never yourself). 22 checks.
- `node tests/invite-links.test.js` additionally asserts the follow-count
  invariants (pending credits nothing, accept bumps both once, unfollow only
  decrements an accepted follow and only clears a PENDING reverse request) and
  the video-notification policy (no publish push; like/share/comment/follow
  pushes; distinct icons).


## Android App Links / "Open in app" deep link (join.html + APK)
- **One tap on the invite card's primary button opens the app if it exists, else
  the browser.** `openAppOrFallback(fallback)` (join.html) does the whole dance:
  on Android it fires the `intent://…package=com.nexa.messenger…` URL, then
  (if nothing took over) the `nexa://` custom scheme, then navigates to
  `fallback` (the real in-browser destination — `login.html?next=…` when signed
  out, `dashboard.html?joinGroup=…` when signed in). On desktop it only tries
  the `nexa://` scheme, then falls back. There is NO separate "Open in app"
  secondary button any more — do not re-add one.
- **Success is detected by `visibilitychange`, not a timer.** `tryOpenApp()`
  fires the URL and, if the page is still visible after ~1.4s, treats it as
  "app not installed" and runs the fallback. The timeout only ever *runs the
  fallback* — it never pulls the user back — because a frozen background timer
  can fire while the app is foregrounded.
- **`browser_fallback_url` is the in-browser destination**, not `join.html`.
  That way an Android device without the app (or without verified App Links)
  goes straight to sign-in/join instead of being dumped back on the card.
- **Inside the native WebView there is no hand-off and no sign-in detour.**
  `isNativeApp()` detects the APK's UA suffix `NexaMobileNative/<version>`
  (appended in MainActivity.setupWebView). In that case the card hides the
  hand-off hint + "create account" CTA and `autoContinue()` bounces to the
  dashboard after ~0.9s so the app performs the join with its own session.
- **`/.well-known/assetlinks.json` is the App Link verification file.** It must
  list package `com.nexa.messenger` + the signing SHA-256
  (`64:45:F8:E6:B1:7C:2B:F7:7D:CE:D4:E7:E6:DB:06:92:47:08:52:95:EE:74:D3:A2:92:C9:CF:9B:27:C9:14:EB`,
  from the committed `debug.keystore`). Firebase Hosting IGNORES dotfiles by
  default, so `firebase.json` hosting `ignore` has `!.well-known/**` — keep it or
  the file 404s and Android refuses to auto-verify the link. After deploying,
  verify with Google's Statement List Tester.
- **Canonical web host is `https://nexa-qydr.onrender.com`** (also `APP_URL` in
  the APK). The manifest intent-filter + `APP_HOST` in MainActivity must match it.
- **APK changes live in `android-deeplink.patch`** (repo root) because the
  Android source is a separate repo (`SFWebSolution/nexa-andriod`, package
  `com.nexa.messenger`). Apply with `git apply android-deeplink.patch` from the
  android repo root. It adds: `android:launchMode="singleTask"`, an
  `autoVerify` App Link intent-filter (`https`, host `nexa-qydr.onrender.com`,
  `pathPrefix="/join.html"` AND `pathPrefix="/watch.html"` so a shared video
  link opens the app too), a `nexa://` custom-scheme intent-filter, and
  `deepLinkTarget()`/`handleDeepLink()` in MainActivity (called from
  `onCreate` — the initial load prefers the invite URL over `APP_URL` — and
  `onNewIntent`). Custom-scheme URLs put the file name in the authority, so
  `deepLinkTarget()` normalises `nexa://join.html?x` → `https://<host>/join.html?x`.
  `shouldOverrideUrlLoading` also keeps `nexa://` inside the app (rewritten to
  its https form) and swallows `intent://` (which only exists to launch us).
  Version is bumped to 1.4.0 (code 5) so the rebuild is a distinct update.
- **Rebuild/release the APK** for the app to receive App Links. Until then the
  web half still works: Android shows the intent and, without a matching app,
  falls back to the in-browser destination.
- **The installed PWA cannot be woken by a link** — the WebAPK/Chrome do not
  honour custom schemes from a page's top-level navigation. So "open the app"
  really means the native APK; the `nexa://` step is best-effort and the browser
  fallback is the guaranteed path.


## "Voice Room" naming + Moments tab (2026-11) — do NOT regress
- **The multi-user audio feature is now called "Voice Room" in ALL user-facing
  copy** (was "Live room"). The rename is TEXT ONLY: file `nexa-voice-room.js`,
  class `NexaVoiceRoomManager`, CSS `nexa-vr-*`, Firestore `voice_rooms` +
  `voice_invites`, the `?voiceroom=` URL param, and BroadcastChannel names are
  UNCHANGED. Do NOT rename those identifiers — it would break existing rooms,
  shared join links, and rules. The brand tagline "Connect · Share · Live" and
  the wallpaper "live preview" strings are intentionally left as-is.
- **The former "Stories" tab is now "Moments"** (user-facing label only): rail
  tooltip `title="Moments"`, mobile `nav-label` "Moments", pane `<h2>Moments</h2>`.
  Internal ids stay `sTabStories` / `navBtnStories` / `tabPaneStories` /
  `switchTab('stories')` / `renderStoriesTab` — do NOT rename them.
- **Moments holds a segmented switch**: `switchMomentsSubTab('stories'|'videos')`
  (`app-main.js`, mirrors `switchConnectSubTab`) drives `#momentsSubTabStories` /
  `#momentsSubTabVideos` and the two views `#momentsStoriesView` (the existing
  connection-gated story feed, unchanged) / `#momentsVideosView`. State lives in
  `activeMomentsSubTab` (default 'stories'); `switchTab('stories')` calls
  `switchMomentsSubTab(activeMomentsSubTab)` so the last sub-tab is restored and
  the story feed still renders. `#momentsNewStoryBtn` (+ New Story) is hidden on
  the Videos sub-tab.
- **Videos is ACTIVATED (Moments -> Videos).** `#momentsVideosView` hosts
  `#nexaVideosRoot`, driven by the standalone `nexa-videos.js` + `nexa-videos.css`
  (loaded after `nexa-voice-room.js`). It is a full-screen, scroll-snap,
  TikTok-style feed. `switchMomentsSubTab('videos')` calls `window.NexaVideos.open()`;
  `switchTab()` calls `window.NexaVideos.close()` whenever the Moments tab is left
  (tears the listener down -- Spark-quota friendly).
- **Firestore `videos/{id}`** `{uid, authorName, authorPhoto, videoUrl, thumbUrl,
  caption, music, duration, createdAt(ms int), views, likes, commentsCount, shares,
  saves, visibility}` + subcollections `likes/{uid}` and `comments/{cid}`. Rules in
  `firestore.rules` (must be DEPLOYED): read = any signed-in; create = own uid +
  int createdAt + non-empty videoUrl; update = author OR non-author touching ONLY
  `views/likes/commentsCount/shares/saves` (the `affectedKeys().hasOnly` pattern);
  delete = author. Likes are a per-user subcollection doc (NOT an unbounded array on
  the parent) so the parent doc never grows; the parent keeps a denormalised `likes`
  count for cheap rendering. Do NOT move likes into an array field.
- **Visibility is PUBLIC, notification is CONNECTION-ONLY (the product rule).**
  Any signed-in user can read/watch any video (the feed is NOT connection-gated --
  unlike Stories). But `notifyConnections()` only pushes to
  `window.nexaMyConnections` entries with `status === 'accepted'`, via
  `sendPushNotification(name, 'posted a new video', null, {isVideo:true,
  recipientUids: [...]})`. Non-connections see the post and get NO notification.
  Do NOT widen the push to all users, and do NOT gate the feed by connection.
- **`videos` is a first-class notification category** (`NEXA_NOTIF_TYPES` now
  includes it; default true; two UI toggles `#tabNotifVideos` (Settings sub-page)
  and `#notifVideos` (quick modal); `sendPushNotification` gates on
  `isVideo && !notificationSettings.videos`; `notifIconForData` returns the
  clapper icon). `isVideo` is deliberately EXEMPT from the `hideNotifPreviewOn()`
  body-strip so the notification still says "posted a new video".
- **`nexa-videos.js` bridge:** the module is a separate `<script>` (like
  nexa-voice-room.js) and reaches app-main.js via `window.*`. Function
  declarations (`uploadFile`, `escapeHtml`, `safeMediaUrl`, `isConnectedTo`,
  `sendPushNotification`, `nexaConfirm`, `showNotifToast`, `nexaNoteQuotaError`)
  are real globals via hoisting; the `let`/`const` bindings it needs are exposed in
  the bridge block at the END of app-main.js -- `window.BACKEND_URL`,
  `window.nexaMyConnections` + `window.nexaCurrentUser` as LIVE getters (they are
  reassigned). Do NOT put `isConnectedTo` in `Object.defineProperties` (a function
  declaration already owns that window property; redefining throws and halts init).
- **Player:** one IntersectionObserver drives autoplay (a card plays only when
  >=60% visible; the previous one pauses). `views` is bumped ONCE per session per
  video (`state.viewed`) and never for your own video -- scrolling back and forth
  must not write on every pass. Single tap = pause/play, double tap = like (with a
  heart burst), long-press = cycle playback speed 0.5/1/1.5/2x. Poster comes from
  the Cloudinary `so_0` transform (`cloudThumb`), best-effort. Likes are optimistic
  (local count + liked state flip immediately, rollback on failure).
- **Upload** reuses the existing Cloudinary `uploadFile(file, onProgress)` (XHR,
  real byte progress) -- CLOUD_NAME `doasf3d1u`, preset `NeuroStack`. The composer
  has its own SVG progress ring (`nvRingFill`, dasharray `2*pi*52`).
  Gallery AND camera capture come for free from `<input type="file" accept="video/*">`.
  **Size IS hard-capped at `MAX_VIDEO_MB = 100`** (matches Cloudinary Free's
  per-file ceiling; raise the constant to 2048 for Plus, 4096 for Advanced).
  `onFileChosen` rejects an over-size file with an error toast, clears
  `state.pendingFile`, sets `state.pendingTooBig`, and disables the Post button;
  `post()` re-checks. A hard client block gives a clear message instead of a
  confusing server-side failure mid-upload. Do NOT revert it to a soft warning.
  **Duration IS hard-capped at `MAX_VIDEO_MIN = 20` min** (one constant; raise it
  to 25/30 by editing it and the picker hint together). `onloadedmetadata` sets
  `state.pendingTooLong` and disables the Post button when
  `duration > MAX_VIDEO_MS`; `post()` re-checks and refuses. Do NOT drop the cap.
  **The composer ring shows a REAL 0->100%**: `post()` feeds true byte progress
  from `uploadFile(file, onProgress)` capped at **99** during the upload (100
  must only ever mean the bytes are actually on the server), then jumps to 100
  for the `Posting…` write and `Posted!`. The percentage number ALWAYS lives in
  the ring centre (`nvRingPct`) and the stage text (`Uploading…`/`Posting…`/
  `Posted!`) is a caption BELOW it (`nvRingStage`) -- do NOT let the stage
  overwrite the number again (the old `label.textContent = stage || pct` hid the
  percentage the whole time). Do NOT re-add the `pct * 0.9` / `min(90, …)` fudge
  or the `setRing(true, 92, …)` step.
- **Edit + delete (own videos) live in Settings -> My Videos, NOT on the feed
  card.** The card's `.nv-rail` carries ONLY like / comment / share / save. Edit
  and delete are the per-row `nexaVideosEdit(id)` / `nexaVideosDelete(id)` buttons
  in the My Videos list (that's the single place to manage your own posts).
  `openEditVideo(id)` opens the `nvEditSheet`
  (caption + music only -- the clip itself can't be changed; delete and re-post).
  `saveEdit()` writes `{caption, music}` and repaints the card meta in place
  (`refreshCardMeta`). `deleteVideo(id)` **awaits the PROMISE** `nexaConfirm(...)`
  (the old code passed a callback + `{danger, okText}` -- `nexaConfirm(message,
  opts)` has no callback param, so the confirm never wired and the arg shape was
  wrong; the correct opts are `{title, okLabel, danger}`) and cascades
  `purgeSub(ref, 'comments')` + `purgeSub(ref, 'likes')` (<=400-doc batches)
  before deleting the video doc. Do NOT revert to the callback form, and do NOT
  put edit/delete back on the feed rail.
- **Sound is ON by default with a `.nv-sound` toggle (top-right of the feed).**
  `state.soundOn` defaults true (`localStorage.nexa_videos_sound`; absent = on)
  and `tryPlay()` sets `video.muted = !state.soundOn`, so videos play WITH audio
  when the browser allows it. Browsers block audible autoplay before a user
  gesture, so `tryPlay`'s `play().catch()` falls back to `muted = true`, flips
  `state.soundOn = false` and repaints the button (`syncSoundButton()`) -- the
  user's next tap on it re-enables audio for the whole feed (and it sticks).
  `nexaVideosToggleSound()` flips + persists. Do NOT go back to hard-coded
  `video.muted = true` (that was the "we don't hear it at all" bug) and do NOT
  drop the catch fallback (without it a blocked autoplay would just fail).
- **The + upload entry is the "+ New Video" button in the Moments header, NOT a
  feed FAB.** `#momentsNewVideoBtn` sits next to `#momentsNewStoryBtn` in
  `.tab-pane-header` and `switchMomentsSubTab()` swaps the two
  (`nb` shown on Stories, `vb` shown on Videos). The old `.nv-fab` (a floating +
  over the feed) was removed -- it overlapped the rail and was redundant. Do NOT
  re-add `.nv-fab`.
- **The feed PATCHES cards in place; it never rebuilds them.** `renderFeed()` used
  to do `feed.innerHTML = state.videos.map(cardHtml).join('')` on every snapshot,
  which recreated every `<video>` element -- so any like/comment/share (yours or
  anyone's) RESTARTED the clip you were watching. It now diffs: existing cards are
  reused (their `<video>` is never touched), `patchCard(card, v)` updates only the
  like/comment/share counts, the duration badge and (when `data-sig` changes) the
  `.nv-meta` block, new cards are inserted and deleted ones removed with order
  fixed via `insertBefore`. Do NOT go back to a wholesale `innerHTML` rebuild, and
  do NOT let `patchCard` touch `.nv-video`.
- **Player gestures:** single tap = play/pause; **double-tap LEFT third = -10s,
  RIGHT third = +10s, CENTRE = like** (`SEEK_STEP`, `tapZone()`, `seekBy()`,
  `showSeekPill()`). The progress bar is driven from the real media clock
  (`attachVideoTime()` wires `timeupdate`/`loadedmetadata`) and is **draggable**
  (`startScrub()` intercepts `pointerdown` on `.nv-progress` BEFORE the
  long-press speed handler, with a 22px invisible hit area via `.nv-progress::after`
  because the visible track is only 3px). A duration badge (`.nv-dur`) sits
  top-left and reads **`watched / total`** (e.g. `0:12 / 0:30`): the card builder
  seeds it with `0:00 / <total>` and `attachVideoTime`'s `timeupdate` `paint()`
  updates it from the media clock. Do NOT revert it to the total length alone, and
  do NOT re-add a `.nv-dur` write to `patchCard` (the live clock owns the badge —
  a snapshot repaint would reset the watched time to the total). `stop()` also
  PAUSES every clip, not just unsubscribes.
- **Counts are accurate:** likes move the per-user marker AND the denormalised
  count TOGETHER in one `runTransaction` (idempotent -- a double-tap can't
  double-count and a failed write rolls the badge back); the share counter
  increments ONLY when `navigator.share` resolves or the clipboard copy succeeds
  (cancelling the OS sheet must not inflate it). Optimistic paint happens first
  for feel; the next feed snapshot reconciles the number to the server truth.
- **Share = a real external link.** `shareUrlFor(id)` returns
  `https://nexa-qydr.onrender.com/watch.html?v=<id>` (`SHARE_ORIGIN` is the
  CANONICAL host, not `window.location.origin`, so the link resolves from any
  device). `watch.html` is a self-contained landing page (own Firebase config +
  CSS, does NOT load app-main.js) that previews the clip (download-first blob so
  it doesn't stall), shows author/caption/duration/stats, and offers an
  Android `intent://` + `nexa://` hand-off (mirroring `join.html`). Signed-out
  viewers route through `/login.html?next=`, signed-in ones through
  `/dashboard.html?video=<id>`. `checkVideoUrlParam()` (app-main.js, boot) opens
  Moments -> Videos and calls `window.NexaVideos.openFocus(id)`, which scrolls to
  the clip and fetches it directly if it is not in the first feed page.
  `android-deeplink.patch` carries a matching `/watch.html` App Link filter.
- **Composer preview is audible + shows the duration.** `#nvComposerPreview` is no
  longer hard-`muted`; it plays with sound and has a `.nv-composer-mute` toggle
  (`togglePreviewSound()`), falling back to muted (and flipping the icon) if the
  browser blocks audible autoplay. `#nvComposerDur` shows `M:SS · N MB` once the
  file's metadata loads. Do NOT re-add the bare `muted` attribute.
- **Settings -> My Videos** (`data-subpage="myvideos"`, `#nvMyVideosList`,
  `#myVideosRow`): lists ONLY the user's own videos (never stories). It uses a
  SINGLE-FIELD equality query `videos.where('uid','==',me).limit(100)` and sorts
  client-side (`items.sort` by `createdAt` desc) -- do NOT add an `orderBy`, that
  needs a composite index to deploy. `renderMyVideos()` subscribes;
  `closeMyVideos()` tears the listener down (called from `closeSettingsSubPage()`
  AND from `switchTab` when leaving the Settings tab). Rows escape the caption
  (`esc`) and sanitize ids for the inline `onclick` (`sid()`). Opens/edits/deletes
  via `window.NexaVideos.{renderMyVideos,closeMyVideos}` +
  `nexaVideos{Edit,SaveEdit,Delete,Watch}` globals.
- **Do NOT re-add a "Coming Soon" card or the `moments-soon-pill`** to the
  Videos pane -- that was the pre-activation placeholder. Also do NOT re-add the
  `.moments-coming-soon` / `.moments-cs-*` CSS (removed from dashboard.css).

## Profile tabs: Videos | Saved + a Likes stat + desktop header (2026-11)
- **The full profile page has TWO tabs** (`#nxProfileTabs`): `data-tab="videos"`
  and `data-tab="saved"` (`#nxPtabSaved`). **There is NO Liked tab — do NOT
  re-add one.** The user explicitly wanted the liked-VIDEOS list gone: the profile
  should just READ a like count, never re-list the liked videos. (An intermediate
  "Liked tab as a text list" version was built and then removed for the same
  reason.)
- **Likes are shown as a STAT in the stats row**, next to Following / Followers /
  Videos: `.nx-stat` `#nxStatLikes` (label "Likes"), fed by `nexaLoadProfileLikes(
  uid, isSelf)` — ONE one-shot read-only `videos.where('uid','==',uid).limit(...)
  .get()` that SUMS the per-video denormalised `likes`. No listener, no per-video
  read, and strictly read-only so a visitor's profile never trips a permission
  deny (the count is the total likes RECEIVED on that user's videos). The value
  is cached (`profile_likes_<uid>`); `nexaLoadVideoGrid`'s snapshot keeps it in
  step while the profile is open. Tapping the tile calls `nexaProfileLikesInfo()`
  (an informational toast — there is nothing to open). Do NOT turn this back into
  a liked-videos grid/list.
- **Saved is PERSONAL:** `nexaProfileShow()` hides the Saved tab on someone
  else's profile (`savedTab.style.display = isSelf ? '' : 'none'`) AND
  `nxProfileTab('saved')` force-falls back to `'videos'` when `nxProfileUid !==
  currentUser.uid`. Do NOT expose Saved for other users.
- **Saved reads the per-user mirror.** `nexaLoadMirrorGrid(kind, uid)` reads
  `users/{uid}/saved_videos` (written by the user themselves), so the grid renders
  with NO collection-group query; `nexaLoadSavedGrid` is a thin wrapper. It owns
  `nxProfileSavedUnsub`, and `nxProfileTab` tears it down on every switch because
  the tabs share `#nxProfileGrid` — without that a videos→saved switch left the
  videos listener alive behind the Saved grid.
- **Tab count chips** (`#nxPtabCountVideos` / `#nxPtabCountSaved`,
  `nexaSetTabCount(tab, n)`): a numeric pill after each tab label, hidden at zero
  (`.nx-ptab-count:empty { display:none }`). The Videos chip comes from the video
  grid; the Saved chip is filled by `nexaPreloadMirrorCounts(uid, isSelf)` — ONE
  one-shot `limit(25).get()` on profile open, and only for SELF (NOT a listener;
  keep it one-shot for the Spark quota).
- **The bookmark (`data-act="save"`) now writes a per-user mirror too.**
  `toggleSave` still bumps the aggregate `videos/{id}.saves`, AND sets/deletes
  `users/{me}/saved_videos/{videoId}` (`{videoId,uid,caption,thumbUrl,videoUrl,at,
  views,likes}` — same shape as `liked_videos`). `ensureSavedState(id, card)` (run
  from the feed's IntersectionObserver next to `ensureLikedState`) resolves the
  filled/empty bookmark from the mirror via `state.savedMine`, and the rail button
  carries `.nv-rail-save` so that resolution can find it. `firestore.rules` has the
  matching `match /saved_videos/{videoId}` block (read: any signed-in user, write:
  owner) — it must be DEPLOYED. Do NOT trust the aggregate `saves` count for the
  button state (it is global, not per-user).
- **Desktop sidebar header is now TWO ROWS** (do NOT collapse it back). The `.top`
  row packed the brand + bell/profile + a 6-button tab switcher into the 340px
  sidebar; measured at 1440px it needed ~364px, so `.nx-brand` (the "Nexa"
  wordmark) collapsed to 0 width and the row overflowed. The appended
  "SIDEBAR HEADER — TWO ROWS" block in dashboard.css sets `.top{flex-wrap:wrap}`,
  `.nx-brand{flex:1 1 auto}`, `.nx-head-actions{margin-left:auto}` and
  `.sidebar-tab-switcher{flex:1 1 100%}` (a full-width second row). On `<=768px`
  the switcher is hidden (`.top .sidebar-tab-switcher{display:none!important}`) —
  the mobile bottom nav does that job, and the old empty 8px pill is gone. Do NOT
  remove the phone hide rule or the empty pill comes back next to the bell.
- **Settings sub-page heading = title + subtitle.** Every `.settings-subpage-header`
  wraps `.settings-subpage-title` + `.settings-subpage-sub` in
  `.settings-subpage-titles` (13 sub-pages). The sub-page body is width-capped on
  desktop via `padding-left/right: max(18px, calc((100% - 720px) / 2))` so the
  Personal Info hero/cards stop sprawling edge-to-edge. The `<=768px` override
  keeps `padding: 14px 14px 88px` for the floating mobile nav clearance.
- **`.settings-scroll-area > * { flex-shrink: 0 }` is REQUIRED.** That scroller is
  a COLUMN flex container, so its children were shrinkable; when the category list
  was taller than the pane the browser squashed `.settings-profile-card` to 34px
  with the 58px avatar overflowing (the "profile card looks broken in Settings"
  bug). Nothing in that list may shrink below its content.

## Video share counts ONCE per user (2026-11) — do NOT regress
- **A share is a per-user action, exactly like a like.** The FIRST time you
  share a video the aggregate `videos/{id}.shares` goes up by one and the author
  is notified; sharing the SAME video again does NOT re-count and does NOT
  re-notify. The user's rule: "one click on share and that's the final count."
- **The per-user marker is `videos/{videoId}/shares/{uid}`** (same shape/rules as
  `/likes`; rule block `match /shares/{uid}` — read any signed-in, create/delete
  only your own uid, update false — MUST be deployed). `claimShare(id)` claims it
  inside a `runTransaction` (`tx.get(markRef)` → if absent `tx.set({at})`), and
  only when the claim SUCCEEDS does it call `bumpShare(id)` (aggregate
  `increment(1)` + `notifyVideoAuthor`). Do NOT call `bumpShare` directly from the
  share paths — always go through `claimShare`.
- **Both count sites route through `claimShare`:** the Web Share API success path
  in `shareVideo()` and BOTH clipboard paths in `copyShareFallback()`. A cancelled
  OS sheet still counts nothing (the `.catch` never reaches `claimShare`).
- **The rail button carries `.nv-rail-share`** and `ensureSharedState(id, card)`
  (called from the same IntersectionObserver as `ensureLikedState`/
  `ensureSavedState`) resolves whether YOU already shared it from the marker, then
  paints `.shared` (green, `#4ade80`). `state.sharedMine` caches it. So a re-opened
  video shows the share as already-done even though the count is aggregate.
- `deleteVideo` now also `purgeSub(ref, 'shares')` alongside comments/likes.
- `tests/videos-share.test.js` asserts the once-per-user behaviour (second share
  of the same video is a no-op; a FRESH video's double tap counts once; the
  clipboard fallback counts a fresh video but not a repeat) and the structural
  invariants (marker rule, `claimShare`, `purgeSub('shares')`). Do NOT revert any
  of the count assertions to "shares N times".

## Video composer caps are HIDDEN but still ENFORCED (nexa-videos.js) — do NOT regress
- The pick subtitle reads just **"From your gallery or camera"** and the duration
  box shows only the length (`0:30`) — the "up to 20 min · max 100 MB" and the
  `· 87 MB` figure were REMOVED from the UI at the user's request.
- The caps themselves are UNCHANGED and still enforced in `onFileChosen` /
  `post()` (`MAX_VIDEO_MIN`, `MAX_VIDEO_MB` → `MAX_VIDEO_BYTES`): an over-long or
  over-size file is refused and cannot be posted. Do NOT delete the constants or
  the checks when trimming the visible text, and do NOT let the text removal
  become a silent no-op — the client still blocks the upload.

## Media download inside the APK (native bridge) — do NOT regress
- **The problem:** in the APK's WebView, `nexaDownloadMedia()` built a `blob:` URL and clicked an `<a download>`. Android WebView has **no Blob store for `DownloadManager` to read**, so the save silently did nothing (and the non-Nexa Cloudinary URL could bounce the user out to a browser via `shouldOverrideUrlLoading`). On the web the same code is correct and must stay.
- **Web half (`app-main.js`):** `nexaNativeDownload(url, filename)` is the gate — returns `true` only when `isNexaNativeApp()` **and** the URL is `http(s)` **and** `window.NexaAndroid.downloadFile` exists; it calls the bridge and returns `false` in every other case (web, older shell without the method, `blob:`/`data:` URLs). `nexaDownloadMedia()` calls it **before any `await`** (so the call stays inside the user gesture) and returns early on success; otherwise the original fetch-blob + `<a download>` path runs unchanged. Do NOT move the gate after an `await`, and do NOT delete the web fallback — an older APK must still save in-page.
- **Native half (`nexa-andriod`, shipped as `android-download.patch`):** `NexaAndroidBridge.downloadFile(url, filename)` (`@JavascriptInterface`) → `enqueueDownload()` → a real `DownloadManager` job (cookies + UA headers, `VISIBILITY_VISIBLE_NOTIFY_COMPLETED`, saved to `Downloads`). The user stays in the app.
- **`enqueueDownload(url, filename)` is the ONE download helper** — used by the bridge, by the existing `setDownloadListener`, and by `shouldOverrideUrlLoading`. It returns `false` (never throws) for non-`http(s)` URLs so callers can fall back.
- **`shouldOverrideUrlLoading` only downloads ASSET URLs, not pages.** `looksLikeDownloadable(url)` is an extension allowlist (image/video/audio/doc/zip/apk…, query + fragment stripped first). A plain web page — a shared YouTube link, any external site — must still open in the browser. Do NOT change that branch to `enqueueDownload(url, null)` unconditionally; that turned every shared link into a file download.
- **Version invariant:** the newest patch's target `versionName` must equal `NEXA_LATEST_APP_VERSION` in `app-main.js` (`tests/invite-links.test.js` §9 enforces it). Bumping one without the other makes every device prompt forever or never prompt. Current: APK `1.5.0` / code 6 ↔ web `1.5.0`. Publish the APK to `SFWebSolution/nexa-andriod` `main` FIRST, then raise the constant.
- **A native fix needs a rebuild + reinstall** — deploying the web files alone does not change the APK.

## Inline-handler XSS + Firestore write hardening (do NOT regress)
- **`escapeHtml()` is NOT sufficient inside an inline handler.** `onclick="fn('${v}')"` is a JS-string-inside-an-HTML-attribute context: the browser decodes `&#39;` back to `'` **before** the JS parser runs, so `escapeHtml("x');fetch('//evil')//")` still breaks out and executes. Every dynamic value interpolated into `onclick`/`onerror`/`oninput` MUST go through **`jsStr()`** (app-main.js, next to `safeMediaUrl`), which backslash-escapes quotes (backslash escapes survive HTML decoding) and hex-escapes `<`/`>`; the JS string therefore can never terminate. Values used as a **Firestore doc / message id** go through **`safeId()`** (strips to `[A-Za-z0-9_-]`) — that is the same rule the reply-quote `scrollToMsg` jump already used.
- **Current `jsStr()`/`safeId()` sinks:** 1:1 + group image/video bubbles (`viewImg`/`viewVideo`), channel post media + the channel media grid (`comm-media-thumb`), video posters, `buildReactionsHTML` (id AND the emoji map key), `buildStoryReplyPreview` (`openStoryViewer` uids/ids), `showCtxMenu` (sanitizes `id` once for its ~dozen handlers), the reply-quote `replyTarget`, and the channel comment reply button. `tests/xss-inline-handlers.test.js` (81 assertions) runs the real helpers and **fails** if any `viewImg(`/`viewVideo(` handler stops using `jsStr` — keep it green.
- **Firestore rules: field-NAME checks are not enough — bind counters to DELTAS.** `affectedKeys().hasOnly(['followCounts'])` let any signed-in user set `followers: 999999` on anyone's profile, and the same pattern on `videos` allowed `views: 1000000`. Now `users.followCounts.followers` may move by exactly ±1 (and `following` only on your own doc), and `videos`/video-`comments` counters by exactly ±1, each `is int`. The referral exception is also delta-bound (`referralCount + 1`, `referredUsers` grows by exactly one).
- **`groups` update is scoped:** admin (anything EXCEPT `createdBy`/`ownerUid` — ownership is immutable, or an admin could hijack the group), member-leave (self-removal + count −1), non-member-join (self-append + count +1), member preview-fields (`lastMessage`/`lastMessageTime`/`lastSenderName`/`lastMentionUids`/`updatedAt`). **Legacy docs may lack `membersCount`** — a missing key makes `resource.data.membersCount - 1` throw and denies the WHOLE rule, so the arithmetic goes through `countMovedBy(data, by)` which short-circuits when either side is absent. Same missing-key rule as `storyExpired`/`expireAt`: guard with `'key' in data`, never `data.key == null`.
- `follows` update = **target only**, status/updatedAt only. `voice_invites` requires `targetUserId == uid` (the invite must be for the doc's owner). `voice_rooms` update has no tautology. `channels` + `channels/posts` + `groups/messages` are scoped to the actual writers (an admin posts AS THEMSELVES — `authorUid` is pinned to the caller).
- **`tests/firestore-rules.test.js`** (76 assertions, no Java/emulator needed) extracts the REAL rule blocks by brace matching and evaluates the allow-conditions in JS. It auto-extracts each block's own `function` helpers (`countMovedBy`, `identityKept`, …) and prepends them so they close over `resource`/`request`. Each collection's before/after fixture is checked both ways (a legitimate write is allowed, the attack is denied). Verified to FAIL when a hole is reintroduced — do not weaken it into a smoke test.

## Community tab (Groups + Channels) — layout & theme color (do NOT regress)

- **The community CSS zone (~L9046 "NEXA COMMUNITY") was authored against a dark
  WhatsApp palette.** It hardcodes `#25d366` (WhatsApp green), `#111b21`
  (WhatsApp dark) and `rgba(255,255,255,.08)` "lift" overlays. Nexa's brand is
  blue and the app DEFAULTS to the light theme, so those overlays composite to
  almost exactly the surface colour and the text vanishes. Measured with
  composited contrast before the fix: light/groups 5 failures, light/channels 8,
  dark/groups 4, dark/channels 2 (worst: sub-tab label 1.98, `@handle` 2.73,
  `+ New` 1.75).
- **All corrections are APPENDED as one additive block** (`dashboard.css`, tail,
  "COMMUNITY TAB — COHERENT LAYOUT & THEME-AWARE COLOR"), never edited in place,
  so the diff stays `+471 / -0`. Every selector is scoped to `#tabPaneCommunity`
  (verified: 0 unscoped selectors), so nothing bleeds into other tabs that share
  `.search-wrap` / `.comm-group-item`.
- **One gutter owns the horizontal spacing.** `.comm-list-scroll` supplies
  `--comm-gutter` (16px, 12px ≤480px); its children are flush (0). The previous
  code applied 16px on the scroller AND another 16px on section headers and the
  carousel, so headers sat at x=32 while rows sat at x=21. Rows use
  `--comm-row-inset: 0` so the avatar's left edge lands on the same column.
  Measured alignment spread is now **1px** (was 17px) at 360/420/1280px.
- **Sub-tab underline is a `::after` pseudo-element, not `border-bottom`.** The
  old `border-bottom: 3px solid transparent` is part of the box model, so
  activating a tab changed its height and nudged the label upward. Keep the
  underline out of the layout box.
- **Two accent tokens, because one cannot serve both roles.** `--comm-accent`
  is for FILLS (white text on it) and resolves to `--primary` on light /
  `--primary-dk` on dark. `--comm-accent-text` is for accent-coloured TEXT and
  resolves to `--primary-dk` on light / `--primary-lt` on dark. Using
  `--primary` as body text measured 4.17 on light (below AA); using it as a
  filled chip background measured 3.24 on dark. Do NOT collapse them.
- **`--primary-lt` must never be used for text on the light theme** — it is the
  light-theme *highlight* colour and measures ~2.7 there. The channel handle
  used to be rendered with an inline `color:var(--primary-lt)` in
  `renderChannelsFollowing()`; it is now `var(--comm-accent-text)`.
- Verified **0 WCAG AA failures** across {light, dark} × {groups, channels} ×
  {360, 420, 1280}px, uniform row heights per component (group row 68,
  discover card 76, channel card 30), and no unintended horizontal overflow.
  The measurement must composite every ancestor background and wait for the
  `nexaPaneIn` fade to finish (measuring on `load` catches `opacity:0` and every
  element reads as hidden); use `--force-prefers-reduced-motion` rather than
  awaiting `getAnimations()`, which never resolves because the brand pulse is
  `infinite`.

### Community tab — carousel cards were being crushed (2026-11)
- **`.comm-ws-cards-carousel` needs `flex-shrink: 0`.** It is a flex ITEM inside
  `.comm-list-scroll`, which is a column flex container with `overflow-y: auto`.
  The default `flex-shrink: 1` let the column shrink it from its intrinsic 187px
  to **18px**, which squashed every `.ws-channel-card` to **30px — a 56px avatar
  inside a 30px box**. The "Find channels / Stay updated on topics that matter to
  you" section rendered as a sliver. `flex-shrink: 0` (plus `align-items: stretch`
  and `scroll-snap-type: x mandatory`) keeps the carousel at its real height; the
  horizontal overflow is its own scroll affordance. Verified down to a 460px
  viewport: cards stay 169px and the scroller scrolls instead of compressing.
- **A height-CONSISTENCY check cannot catch this.** Every card agreed on 30px, so
  a "are all rows the same height?" assertion passed while the layout was
  destroyed. The audit must compare each box against its own `scrollHeight` /
  in-flow children, and assert a card is at least as tall as its tallest child.
  Keep that squash check when auditing this pane.
- **No bottom padding on the carousel.** Its old `14px` bottom padding stacked on
  the next header's inline `margin-top: 18px`, making the gap before "Explore
  more" 34px while "Find channels" sat at 20px. It is `0` now; the card keeps its
  own 14px inner padding so nothing looks cramped.
- The verified badge (`.ws-channel-verified-badge`) is an ABSOLUTELY-POSITIONED
  overhang on the avatar's corner, so it legitimately extends past its parent's
  box. A naive clipping check flags it every time — exclude absolutely-positioned
  children from squash detection.

## Live room: full-height video feed + room-chat sender names (do NOT regress)
- **The Moments video card must stay FULL height on mobile; only its CONTROLS
  move.** An earlier fix reserved room for the fixed 62px `.mobile-bottom-nav`
  by padding `#momentsVideosView`, which shrank the card to 782px and
  letterboxed the feed — the user's "the video isn't full any more" complaint.
  `nexa-videos.css` now pads NOTHING; under `@media (max-width:768px)` it lifts
  only `.nv-meta` / `.nv-rail` / `.nv-progress` by `--nv-nav-clear`
  (`62px + env(safe-area-inset-bottom)`), so the frame still fills the pane and
  the strip behind the nav is simply part of it. Verified at 390x844: card height
  == pane height (844) in BOTH states; caption/rail/progress bottoms land at
  762/756/782 vs nav top 782. Do NOT reintroduce `padding-bottom` on the pane.
- **The lift is OPT-IN via `.nv-clear-nav`, added by JS only while the nav is
  actually on screen.** The nav hides with a chat and returns when one closes, so
  unconditional clearance moved the controls for no reason. `navReservesSpace()`
  (app-main.js) measures the nav (`getComputedStyle` + `getBoundingClientRect`,
  no hardcoded page assumption); `syncVideosNavClearance(onVideos)` toggles the
  class. Called from `switchMomentsSubTab` and re-run on `resize`/
  `orientationchange`. Entering the Moments tab always calls
  `switchMomentsSubTab(activeMomentsSubTab)`, so the state can't go stale.
- **Room-chat sender names were wrong because `getCurrentUser()` read the raw
  Firebase AUTH user**, whose `displayName` is normally null, so it fell through
  to the email prefix ("kelvin" from kelvin@…) or plain `You`. It now looks the
  real name up in `window.allUsersData` (the `users/{uid}` profile that feeds the
  app) FIRST, then Auth, then email, and prefers the profile avatar. `sendRoomMessage()`
  stamps `name: user.name`, so this fixes names on NEW messages.
- **`resolveSenderName(m)` heals ALREADY-SENT docs**, whose `name` is baked in.
  It keeps a good stored name and otherwise re-resolves by uid: own message →
  `getCurrentUser()`, then `window.allUsersData`, then `window.userPresenceCache`,
  then `this.participants` (**a Map keyed by uid — use `.get()`, not `.find()`**),
  finally the stored value or `"User"`. It rewrites `"You"`, `"User"` and
  `user_xxxx` placeholders. Called at the render site as
  `escapeHTML(this.resolveSenderName(m))` — resolve THEN escape, so a profile
  display name can never inject markup.
- Names render only for OTHER people (`${!mine ? …}`); own messages are
  attributed by alignment. The label is 12px/700 `rgba(255,255,255,0.82)` — the
  old 11.5px green whisper was easy to miss, which is what prompted the request.
- Tests: `tests/live-room-chat-names.test.js` (20, extracts the real methods via
  brace matching — anchor lookups to a method DEFINITION, since a bare
  `indexOf("resolveSenderName(")` hits a call site) and
  `tests/videos-layout.test.js` (13; base-rule lookups must strip `@media`
  blocks first, or `… .nv-clear-nav .nv-meta {` shadows the base `.nv-meta {`).

## Live room: a guest must never be kicked on join (do NOT regress)
- **Reported bug:** an invited guest joins and is instantly told "📞 The host ended
  the Voice room" while the host still sees them. `syncRoomToFirestore()` wrote
  room METADATA (`id`/`title`/`hostId`/`hostName`/`updatedAt`) for EVERY joiner,
  but `firestore.rules` let a non-host change nothing except `invitedUids`. The
  guest's write was therefore REJECTED, Firestore rolled the queued write back
  locally, and the guest's own `voice_rooms/{id}` onSnapshot then reported
  `exists:false` — which the listener read as "the host deleted the room" and
  tore the call down. Keep the room-doc write **host-only**; a guest's only
  Firestore writes are its own participant doc.
- **`exists:false` is a HINT, not proof.** `confirmRoomGone(roomId)` re-reads the
  room doc with `get({source:'server'})` and only then calls
  `leaveRoomFromHostClose()`. Both kick signals (the room-doc listener and the
  same-browser `ROOM_CLOSED` broadcast) go through it. Firestore can emit a
  cache-only miss before the server answers, and a rejected write rolls back to
  whatever was cached — both look exactly like a deletion. A failed verification
  means we STAY in the room: a false kick is far worse than a late one.
- **The host identity is read from the room DOC** (`authoritativeHostId()`), not
  from the invite payload. A stale/hostless invite made `hostId === user.id`
  wrong, and a guest flagged `isHost` is never kicked (the guard also skips the
  host to avoid re-entrant teardown).
- **A kicked guest deletes its OWN participant doc** (`leaveRoomFromHostClose`).
  The host batch-clears the subcollection, but that batch can be refused or not
  have run yet, and a surviving doc leaves the host staring at a ghost of a guest
  who left long ago. Deleting one's own doc is always allowed (`isOwner`).
- Regression suite: `node tests/live-room-join-kick.test.js` (11). It runs the
  real `nexa-voice-room.js` inside a `vm` against a fake Firestore + fake DOM
  (host and guest "devices" sharing one store) and asserts: the guest joins and
  stays, the host sees them, a guest never writes the room doc, the guest still
  publishes its participant doc, a transient miss does not end the room, a real
  deletion does, the kicked guest clears its own doc, and an unverifiable miss
  leaves the room alone. It fails loudly (5 red) against the pre-fix code.

## Chat file attachments: Cloudinary blocks delivery of some extensions
- **Symptom:** a sent file card opens to "Couldn't load this media. Check your
  connection and try again" while the network is fine. It is NOT the user's
  connection and NOT CORS — Cloudinary's free tier refuses to SERVE certain
  extensions with **HTTP 401** (`x-cld-error: Untrusted File Access` for raw,
  `deny or ACL failure` for PDFs) even though the UPLOAD succeeds and returns a
  URL. The message therefore carries a URL that can never be downloaded.
- **Measured against the live account** (`doasf3d1u` / `NeuroStack`):
  - upload OK + delivery **401**: `pdf` `zip` `rar` `7z`
  - upload rejected outright: `apk` `ipa`
  - upload OK + delivery **200**: `docx doc xlsx xls pptx ppt odt ods odp epub
    jar txt csv json xml html js css py sql md log srt vtt ics yaml` + all
    image/video/audio types.
- **Fix (two halves, both required):** `nexaUploadName(file)` renames anything
  not on `NEXA_SAFE_UPLOAD_EXT` to `<name>.dat`, and `uploadFile()` pins a
  renamed upload to **`/raw/upload`**. The rename ALONE is not enough: `auto`
  sniffs CONTENT and routes a PDF to `/image/upload` regardless of its
  extension, where PDF delivery is blocked — verified, `.dat`-named PDF via
  `auto` still 401s, via `raw` returns 200. The real filename stays on the
  message (`msg.fileName`), so the chat still shows `report.pdf`; the `.dat` is
  only how it is stored. Do NOT send a renamed file through `auto`.
- **Default is opaque.** Anything not explicitly allow-listed becomes `.dat`
  (delivered as `application/octet-stream` with `Content-Disposition:
  attachment`), because a blocked extension is indistinguishable from a working
  one at upload time. When adding a new safe type, verify its delivery status
  first (`node tests/manual/upload-live-check.js`).
- Audio must KEEP its extension — the inline voice-note/channel player needs a
  playable content type, and those all deliver fine.
- **Error copy is honest now.** `mediaErrorHtml(url, err)` (app-main.js) is
  shared by `openMediaViewer` and `openViewOnceModal`: a 401/403/404 reads "This
  file is no longer available to download. Ask the sender to send it again."
  plus the status code; only a genuine network failure says "Check your
  connection". `fetchMediaBlobUrl` has a 30s `fetchWithTimeout` + one retry, so
  a stalled download can no longer hang the spinner forever.
- Suites: `tests/file-attachments-deliver.test.js` (19, offline — extracts and
  executes the real `nexaUploadName`/`mediaErrorHtml`, guards the
  raw/auto pairing) and `tests/manual/upload-live-check.js` (network, runs the
  real `uploadFile` against Cloudinary and GETs every result).
- **Proper long-term fix if this bites again:** documents belong in Firebase
  Storage, not Cloudinary (Storage isn't wired up: no SDK, no `storage.rules`,
  no config — adding it is a project-level change).

## Multi-file attachments (send several photos/files at once)
- **`MC_MAX_FILES = 10`.** The media composer holds a BATCH (`mcPendingFiles`
  array), not a single file. All three pickers allow multi-select: the dynamic
  `#mediaPickerInput` (sets `i.multiple = true` in code) and the STATIC
  `#img` / `#fileInput` inputs in `dashboard.html` (they need the `multiple`
  attribute in the MARKUP — without it those two paths silently stayed
  single-file even though the JS read the whole FileList).
- **10 is deliberate, not arbitrary.** WhatsApp allows 30 but uploads them as
  one album with a shared progress bar. We upload sequentially (honest
  per-file progress) and render each file as its OWN bubble, so a higher cap
  floods the thread. Images are compressed client-side by Cloudinary, so size
  isn't the constraint — readability is.
- **A batch is N MESSAGES, one per file.** Each carries `batchId`,
  `batchIndex`, `batchCount` so a future album UI can group them. A single
  file gets NO `batchId` (unchanged behaviour).
- **ONE notification per batch, never N.** All items but the last are delivered
  with `suppressPush: true`; the last pushes a summary (`"4 attachments"`).
  `sendGroupMessageWithExtras(extras, opts)` takes the same option. Without
  this, 10 photos = 10 pushes = 10 messageIds = 10 notifications. The bulk
  endpoint also caps at 500 uids, so fan-out cost is unchanged.
- **ONE group-preview write per batch.** `updateGroupPreview` (a group-doc
  write) is skipped for every item except the last via `suppressPreview` —
  otherwise 10 files = 10 group-doc writes. Don't drop this; it is a Spark
  quota guard, same family as the other read/write fixes in this file.
- **The caption rides on the FIRST message only** (`caption` for image/video,
  `text` for documents). Repeating it on every bubble spams the same line N
  times. After a partial send the caption box is cleared so it can't be
  re-sent.
- **View-once is SINGLE-ITEM only.** `mcViewOnceAllowed()` returns true only
  for exactly one image or video, so a batch can never be view-once (that would
  hide several files behind one "opened" flag). `toggleMcViewOnce()` is a no-op
  otherwise and `#mcVOToggle` is hidden. Removing tiles down to one photo
  re-enables it.
- **Partial failure keeps ONLY the failures.** If file 3 of 5 fails, the
  composer stays open holding just the failures so a retry cannot re-send what
  already went out. An all-failed batch keeps everything. The send button is
  always re-enabled in `finally`.
- **Preview:** one file keeps the old full-size `<img>/<video>`/file card. Two
  or more render `.mc-grid` — a square thumbnail wall (`.mc-tile`,
  `.mc-tile-remove` ×, `.mc-tile-name` for docs) with a 480px breakpoint. Tiles
  are built as real DOM nodes with `onclick` handlers, NOT interpolated HTML.
- `mcObjectURLs` is a parallel array to `mcPendingFiles`; `mcRevokeObjectURLs()`
  is called on every close/re-open so previews don't leak blobs.
- Tests: `tests/multi-file-batch.test.js` (36, offline, extracts and EXECUTES
  the real composer functions against a DOM stub). It asserts the send loop,
  single-push-per-batch, single-preview-write-per-batch, caption-once,
  view-once gating, failure retention, grid rendering, and the `multiple`
  attribute on every picker. Verified red if any of those regress.

## Link preview cards (Open Graph) — do NOT regress
- **Every shareable page carries STATIC og:/twitter: tags**, generated by
  `scripts/inject-og-tags.py` (idempotent: it replaces the managed
  `<!-- og-tags: begin … end -->` block instead of stacking tags). Pages covered:
  `index.html`, `join.html`, `signup.html`, `login.html`, `watch.html`,
  `dashboard.html`. Before this, **`join.html` had ZERO og tags** — and that is
  THE link people paste into WhatsApp, so invites previewed as a bare URL.
- **The card is SQUARE (1200x1200), not the usual 1.91:1 banner.** These links
  are posted to **WhatsApp Status**, which is a square/tall canvas. A 1.91:1
  card renders there as a thin strip — the logo measured only ~70px on a phone.
  The square, logo-dominant layout renders the mark at ~140px. Do NOT switch
  back to a 1200x630 banner because "that is the OG standard" — it looks small
  exactly where this app is shared. The composition is centre-weighted so the
  1.91:1 crops used by Facebook/X still contain the whole logo mark.
- **The card is a JPEG (`social-preview.jpg`), not a PNG.** A dark gradient is
  pathological for PNG: the same square card was **296 KB as PNG** (right at
  WhatsApp's ~300 KB preview budget) versus **57 KB as JPEG q90**, and JPEG
  measured *closer* to the source than any 256-colour PNG quantisation
  (rmse 3.19 vs 4.17). Do not "improve" it back to PNG.
- **Crawlers do NOT run JavaScript.** WhatsApp/Facebook/Telegram/X/iMessage fetch
  the raw HTML only, so a runtime `document.title` or a JS-injected `<meta>` is
  invisible to them. Keep the tags in `<head>` in the markup.
- **`og:image:width`/`height` MUST match the real file** (1200x1200) or clients
  reserve the wrong box. `og:image:type` is `image/jpeg`.
- Regenerate with `python3 scripts/make-social-preview.py` (needs Pillow; it
  fetches the real Sora font so the card matches the brand). Then bump `?v=N` on
  the og:image URL in `scripts/inject-og-tags.py` and re-run the injector — a
  cached image will otherwise keep showing the old card.
- **WhatsApp caches link previews per URL for days.** After deploying a card
  change, re-testing the SAME url can show the OLD preview. Use the Facebook
  Sharing Debugger to force a re-scrape, or append a throwaway query param.
- When bumping the image, also bump `CACHE_NAME` in `firebase-messaging-sw.js`
  (repo convention). `tests/invite-links.test.js` asserts a version FLOOR
  (`>= 17`), not the exact string, so future bumps don't break the suite.
- Guarded by `tests/social-preview.test.js` (36 checks): every shareable page has
  the tags, tags are inside `<head>` and not JS-injected, og:image is absolute
  and points at a file that exists, image is under budget, declared dimensions
  match the real file, and the ratio is 1:1.

## Per-entity share previews (nexa-backend `share-pages.js`) — do NOT regress
- **Shared links point at the BACKEND, not the static site.** `nexaSharePageUrl(kind, id)`
  (app-main.js) builds `<BACKEND_URL>/s/<kind>/<id>`; `nexaShareProfile`, `nexaJoinUrl`
  (group/channel invite links) and `shareUrlFor` (nexa-videos.js) all go through it.
  A static host serves the SAME file to every visitor and crawlers do not run JS, so
  every link shared from `dashboard.html`/`join.html` previewed with one identical
  generic Nexa card. Do NOT point a share URL back at a static page.
- **`nexa-backend/share-pages.js`** serves `GET /s/:kind/:id` (landing page + og tags)
  and `GET /s/:kind/:id/image.png` (1200x1200 card). `kind` = profile | group |
  channel | video. Groups/channels resolve by `inviteCode` first then doc id, so new
  share links AND legacy in-chat invite cards both work. Mounted inside try/catch
  after `/api/health` so a failure there can never stop the push routes.
- **`og:url` / `og:image` are built from the request's own host**
  (`x-forwarded-proto` + `Host`), NOT `APP_ORIGIN`. Using the static origin pointed
  crawlers at a `/s/` URL that 404s there, so no card ever rendered — the module
  looked fine locally and silently produced nothing in production.
- **The card is SQUARE (1200x1200) on purpose.** WhatsApp Status renders a 1.91:1
  banner as a thin strip. `sharp` is an OPTIONAL dependency, required lazily, so a
  failed native build degrades to an SVG card instead of breaking the server —
  but SVG cards are NOT rendered by WhatsApp, so `GET /api/health` reports
  `shareCards: raster | svg-fallback | disabled`. Check that field first when
  "previews are broken".
- **Never emit an image URL we would not fetch.** `avatarUrl` comes from a
  user-writable doc; both the og:image fetch (`isFetchableUrl`) and the landing
  page `src` (`safeImg`) go through the same http(s)-and-not-private-host check.
- **Private videos get no card.** `videos` docs carry `visibility`; a non-public
  one resolves to null (404). A video with no thumbnail renders a play glyph, not
  caption initials.
- **A signed-out visitor keeps the destination.** `auth.onAuthStateChanged`'s
  no-user branch forwards `profile` / `joinGroup` / `joinChannel` / `video` into
  `login.html?next=…`, which `login.html`/`signup.html` honour (same-origin only).
- `shareChannelPost` shares the channel invite link — do NOT let it fall back to
  `window.location.href`, which has no channel in it.
- Tests: `node share-pages.test.js` in nexa-backend (30 assertions, stubbed admin,
  no network) and `tests/social-preview.test.js` in the web repo (40) assert the
  routing invariants. Both are mutation-checked.

## Voice-note recording indicator (rides on typing/{uid})
- `setRecordingPresence(true/false)` writes `{recording, recordingAt, recordingTo,
  recordingGroup}` onto the SAME `typing/{uid}` doc as the typing indicator — no new
  collection, no rules change, no extra listener, no extra reads (matters on Spark).
  One write on the idle→recording transition, one on stop; never per-frame.
- **A freshness gate is required.** A recorder killed mid-capture (mic revoked, tab
  killed, phone call) never writes `recording:false`, so `recordingIsFresh()` drops
  anything older than `RECORDING_STALE_MS` (20s, refreshed every 5s). Same staleness
  model as presence: never trust a bare boolean.
- The 1:1 indicator rides `listenTyping()` (peer's own typing doc); groups use
  `listenGroupTyping(groupId)` scoped to `memberUids`. The bar is the existing
  `#typingBar`; `.typing-bar.recording` + `.vn-rec*` CSS drive the pink waveform.

## Desktop/laptop layout (dashboard.css, >=1024px only)
- Bubbles cap at 520px inside a ~1580px chat area on a 1920px screen, so "me" hugged
  the far right and "them" the far left with ~1000px of dead space. The conversation
  is centred into a 1040px (1180px at >=1600px) column via symmetric `padding-inline:
  max(22px, calc((100% - var(--desk-col)) / 2))` on `.messages`/`.input-area`/
  `.typing-bar`/`.chat-header`. All rules are inside `@media (min-width: 1024px)`,
  so phones are untouched (verified: 390px keeps 22px padding, 298px bubble).

## Channel post captions + attachments (do NOT regress)
- **A media post stores its caption in `caption`, a text broadcast stores it in
  `text`.** `renderChannelPostsList` derives `const bodyText = post.text || post.caption || ''`
  ONCE per post and uses it for the `.channel-post-text` block, the translation
  strip, and the `detectLang`/`requestTranslation` calls. Reading only `post.text`
  meant every caption typed on a channel photo or video was saved and never shown
  (the caption box appeared to do nothing). Do NOT read `post.text` directly for
  the body — that is the bug. `text` wins when both exist (text posts historically
  also carried a `caption`).
- **A captionless media post emits NO `.channel-post-text` block.** Rendering an
  empty div left a stray gap under every bare photo. Same guard applies to the
  translation strip, which has nothing to translate.
- **Channels render documents.** `renderChannelPostsList` has a `post.fileUrl`
  branch BEFORE the `post.audio` branch, emitting the same `.file-attach`
  download-first card 1:1 and group chats use (`data-media-url` /
  `data-media-name` / `data-media-audio` are what the shared document click
  handler looks for). Channels had no file branch at all, so a document
  broadcast rendered as an empty post.
- **`#fileInput`'s change handler must accept groups and channels.** It bailed on
  `!selectedUser`, so the composer's Document button was a silent no-op outside a
  1:1 chat — no toast, nothing sent, no error. The guard is
  `!selectedUser && !selectedGroup && !selectedChannel`. `pickMedia()` (photos &
  videos) already allowed all three; only the document path was gated.
- **A voice broadcast keeps the caption typed before recording.**
  `sendVoice()` captures `voiceCaption` from `#text` BEFORE clearing the
  textarea and sends `text: voiceCaption || '🎤 Voice Broadcast'`. It used to
  clear the box and hardcode the label, discarding what the author wrote. The
  capture must stay ABOVE the `ta.value = ""` line or it is always empty.
- Media posts from the composer carry `caption`; polls/files carry `text`
  (a file's caption rides on the first item of a batch).

## Push API authentication (backend) — do NOT regress
- **Every push route verifies a Firebase ID token.** `requireUser` reads
  `Authorization: Bearer <idToken>`, calls `admin.auth().verifyIdToken()`, and
  stores `req.authUid`. Before this the routes trusted a `uid` in the request
  body, so anyone could POST `/api/save-token` with a victim's uid plus their own
  FCM token and RECEIVE that person's messages, send unlimited pushes, or list a
  user's devices. Verified exploitable against the live deploy.
- **`requireSelf(req,res,uid)`** enforces body uid == `req.authUid` on
  save-token / delete-token / test-push / push-diagnostics. Those last two return
  device user-agents, so they are own-account only.
- **`/api/send-notification-by-token` was DELETED** — unauthenticated "push to any
  token" with no legitimate caller.
- **CORS is an allow-list** (`ALLOWED_ORIGIN` env, default the two Nexa origins).
  Bare `cors()` let any website call the API from a visitor's browser.
- **`ALLOW_LEGACY_NATIVE_TOKEN` (default ON) is the one exception**, and only on
  `/api/save-token`: the published APK posts its native FCM token from Java with
  no Firebase token, and Android WebView cannot obtain a web push token. It is
  logged on every use, and a request that PRESENTS an invalid token is still
  rejected (never downgraded to the legacy path). Flip it to `false` once the APK
  forwards an ID token (`NexaAndroid.setIdToken`).
- Client side: `nexaAuthHeader()` (app-main.js) supplies the Bearer header to
  `sendPushNotification`, `save-token` and `test-push`. It resolves `{}` when
  signed out so a push degrades to "not sent" instead of throwing, and it must
  stay non-blocking — it is on the message-send path.
- Regression suite: `node auth.test.js` in the backend repo (24 assertions).

## Swipe between tabs (phone) — app-main.js `initTabSwipe()`
- WhatsApp-style horizontal swipe moves Chats → Moments → Connect → Community →
  Settings (`NEXA_SWIPE_ORDER`). Phone only (`innerWidth <= 768`).
- **It must never steal a gesture that already exists.** `nexaSwipeBlocked()`
  ignores: a full-screen open chat (`chat-open-mobile`, which owns swipe-to-reply,
  media panning and the voice bar), any `input/textarea/select/video/audio/
  [contenteditable]`, `.nexa-vn-player`, `.voice-bar`, horizontal strips, `.users`,
  `.messages`, and ANY open overlay (`nexaOverlayOpen()` checks every overlay
  class for `active|show|open`).
- Only a clearly horizontal drag fires: `|dx| > 18`, `|dx| > 1.6*|dy|`. Vertical
  always wins so list scrolling is untouched. One gesture = one tab change.
- Wired once from boot next to `setupHeartbeat()`. Regression suite:
  `node tests/tab-swipe.test.js` (12 assertions) — all the negative cases are the
  point, not the positive one.

## "Message yourself" profile (do NOT regress)
- The self-chat contact is SYNTHETIC (`getSelfContact()`), so it used to carry no
  `coverUrl` and the profile fell back to the default gradient — the cover looked
  different from the real profile. Two fixes, keep both:
  1. `getSelfContact()` spreads the real `allUsersData` record and sets
     `coverUrl: mine.coverUrl || ''`, so every consumer sees the real fields.
  2. `openUserProfile()` short-circuits with `if (isSelfChat()) { openMyProfile(); return; }`
     so the self-chat avatar opens the SAME profile as Settings → Personal Info.
- Regression suite: `node tests/self-profile.test.js` (10 assertions).

## Notification safety + abuse limits (2026-11)
- **`click_action` is same-origin-path ONLY, in two places.** The push payload's
  `click_action` reaches `clients.openWindow()` in `firebase-messaging-sw.js`, so
  an unchecked value is a notification-phishing primitive: any signed-in user
  could push a branded "Nexa Security / your account will be locked, tap to
  verify" notification to another user that opened `https://evil.example`
  (verified end-to-end with a stubbed FCM). `sanitizeClickAction()` (backend,
  before `buildFCMPayload`) and `nexaSafePath()` (service worker) both accept
  only a value starting with a single `/`, and reject `//host`, any `:`, and
  backslashes. The SW falls back to `/dashboard.html`. Keep BOTH — the backend
  stops it at the source, the SW is defence-in-depth for any other sender.
- **Rate limits (`rate-limit.js`, backend).** Per-uid sliding 60s window:
  `rateLimitPush` 60/min on the two send routes, `rateLimitToken` 20/min on
  save-token and test-push. Without it one signed-in account could loop the
  routes to spam every user or drain the FCM quota. In-process (Render is a
  single instance) with a sweeper so the map cannot grow unbounded. Do NOT put
  the limiter in front of `requireUser` — the key is `req.authUid`.
- Suite: `node hardening.test.js` (backend, 9 assertions) — the negative cases
  matter most, but it also asserts legitimate deep links
  (`/dashboard.html?video=…`, `/join.html?joinGroup=…`) still pass through.

## Group privacy + push authorization (2026-11)
- **Group messages and rosters are members-only.** `groups/{id}/messages` read and
  create require membership, proven by `memberUids` on the group doc OR the
  caller's own `groups/{id}/members/{uid}` doc (`hasMemberDoc()`). Previously
  `allow read: if isSignedIn()` meant ANY signed-in user could read every group's
  messages and member list by querying the subcollection directly, and could post
  into a group they were not in. Do NOT widen these back to `isSignedIn()`.
- `members/{uid}` read is members/admins only, PLUS `request.auth.uid == uid` —
  the client reads its OWN roster doc to answer "am I already in this group?"
  before joining and to resolve the joined-at cutoff. Removing the own-doc clause
  breaks the invite/join flow. `hasMemberDoc()` exists for legacy joins that
  bumped `membersCount` without updating `memberUids`; without it those real
  members would be locked out of their own group.
- **Push authorization (`nexa-backend` `push-authz.js`)** — authenticating the
  push API stopped outsiders, but any legitimate account could still push
  arbitrary text to any user. `canNotify(db, fromUid, toUid, data)` now requires a
  real relationship: a `connections` doc (message/reaction/connect/story/call),
  a shared group, or a channel the sender administers where the recipient
  actually took part. It runs server-side from Firestore, so a client's
  `targetUids` list is only a FILTER, never a grant. Unknown flags are treated as
  a plain message and grant nothing.
- **Follows are the one exception, and the text is server-authored.** Following is
  asymmetric and needs no connection, so `isFollow` is proven by the
  `follows/{follower__following}` doc instead — and `server.js` OVERWRITES
  title/body for that kind. Never let the client supply follow copy: the
  exception would otherwise hand back free-form push to anyone who follows you.
- `GET /api/health` reports `release`; bump `RELEASE` when shipping a behavioural
  change. Render keeps the previous instance when a deploy fails, so this is how
  you confirm the new code is actually serving instead of guessing.

## Tab swipe + invite-card membership (2026-11)
- **The chat list must be swipeable.** `NEXA_SWIPE_IGNORE` used to list `.users`,
  which is the chat list container — the one surface you land on. A swipe there
  was ignored, so the gesture only appeared to work after tapping into another
  tab first ("I have to go to Moments before I can swipe"). `.users` is gone from
  the ignore list; `.messages` (a chat that owns swipe-to-reply) stays. A
  vertical drag still scrolls the list, because `initTabSwipe` requires
  `|dx| > 1.6*|dy|` before it switches tabs. Do NOT re-add `.users`.
- **In-chat invite cards show your relationship to the entity.** `buildInviteCardHTML`
  (app-main.js) asks `amIGroupMember(inv.id)` / `amIChannelFollower(inv.id)` —
  answered from the live `myGroups` / `myChannels` snapshots, so it costs no
  extra reads per message render. A member sees "✓ You're already in this group"
  / "✓ You're already following this channel" and the CTA becomes **Open**
  (`.nexa-invite-cta.is-member`, muted style) instead of Join/Follow. A non-member
  keeps the Join/Follow CTA. Do NOT go back to a static "Join" button — that made
  members think the card was broken and re-joined them, inflating `membersCount`.
- **`join.html` checks the roster docs, not just the uid arrays.** The uid arrays
  on the group/channel doc drift (older joins bumped `membersCount` without
  appending the uid), so `isGroupMember()` / `isChannelFollower()` fall back to a
  direct `getDoc(groups/{id}/members/{uid})` / `getDoc(channels/{id}/subscribers/{uid})`
  before deciding you are a non-member. A roster read that fails degrades to
  "not a member" (the card still renders) rather than throwing.
- Tests: `tests/tab-swipe.test.js` (16 — includes the chat-list cases and the
  reverse Moments→Chats swipe) and `tests/invite-card-membership.test.js` (23 —
  member/non-member per entity, cross-entity isolation, escaping, join.html
  wiring). Both were confirmed to FAIL against the old behaviour.

## Archive + Lock chats (1:1 and groups) — do NOT regress
- **Both are device-local list organisation**, like mute/favourite/block: maps in
  `nexaPrefs` (`archivedChats`, `lockedChats`) keyed by CHAT KEY. A 1:1 key is
  `getChatKey(me, uid)` (sorted, so both sides derive the same key); a group key is
  `'g_' + groupId` via `groupChatKey()`, which cannot collide with a uid. Helpers:
  `isArchivedChat` / `isLockedChat` / `setArchivedChat` / `setLockedChat` /
  `contactChatKey` / `groupChatKey` in app-main.js (~line 3319).
- **The long-press sheet is SHARED** — `openChatActionSheet(user, group)` handles
  both. Archive/Lock rows are rebuilt on every open (`archiveLockSheetRows`) and
  inserted at the TOP of `#chatActionList` (replacing the previous `#chatActionArchiveLock`
  wrapper, so opening twice never stacks duplicates). The Block and Delete rows are
  HIDDEN for groups: Block is 1:1-only, and there is **no `leaveGroup`** in this
  app — do NOT invent one. Group deletion is owner-only via `deleteCurrentGroup`.
- **Archived rows leave the main list** (`renderUsers` filters `!isArchivedChat(...)`
  on the unfiltered list only; a SEARCH still shows them, so a lookup by @username
  surfaces an archived conversation). They render in a collapsible section mounted
  OUTSIDE the diff-rendered lists (`#archivedSectionChats` in the chats pane,
  `#archivedSectionGroups` in the groups pane) because those lists' `innerHTML`
  renders would wipe it. `renderArchivedChats()` / `renderArchivedGroups()` are
  called from every list render.
- **The section hides while a search is active** (both panes): the search results
  already include archived rows, so an archive drawer underneath would duplicate
  them. Do NOT remove that guard.
- **A new message does NOT unarchive** a chat. That is deliberate — the point of
  archiving a busy group is to stop it coming back. Unread counts still accumulate
  and show on the archived header (`archivedUnreadCount`) and on the row.
- **`.archived-section` is pinned below the chat scroller**, so it needs its own
  `max-height: 46vh; overflow-y: auto; overscroll-behavior: contain` — without it
  an expanded archive pushes the list out of the pane.
- **Lock reuses App Lock** (`APP_LOCK_KEY`, `hashAppLockPin`). `ensureChatUnlocked(key)`
  is the single gate, called from `selectChat`, `selectGroupChat`/`handleSelectGroupItem`,
  and `openArchivedContact`. `requestChatUnlock` renders the PIN UI in the existing
  `#appLockSetupModal` and offers **fingerprint first** when `biometricEnabled()`
  (auto-clicks the bio button ~220ms after open, falling back to the PIN field).
  - A device with **no PIN** (`appLockAvailable()` false) opens the chat anyway —
    never trap a user in a chat they cannot read. `toggleLockChat` routes through
    `openAppLockSetupModal()` instead of locking.
  - **A locked chat opens with the PIN *or* the fingerprint.** `requestChatUnlock`
    offers the biometric button whenever `biometricSupported()` is true — NOT only
    when a credential was already registered during App Lock setup. If none exists,
    tapping it runs `registerBiometric()` first and then verifies, so a user whose
    App Lock is PIN-only can still unlock a chat with their finger (it enrols on the
    spot and stays enabled for App Lock too). The old gate was `biometricEnabled()`,
    which required a pre-registered credential, so PIN-only users never saw the
    button — that was the reported "lock chat only asks for PIN, I want fingerprint
    too". The auto-prompt (the 220ms deferred click) still only fires when a
    credential already exists, so first-time enrolment is always a deliberate tap.
    When the device has no platform authenticator the button is simply not
    rendered and the copy falls back to "Enter your PIN".
  - **Biometrics can be added AFTER setup.** `openAppLockSetupModal()` now branches:
    if a lock already exists it calls `openAppLockBioSetupModal()` instead of asking
    for a new PIN. That screen has a single `toggleLockBiometric()` action to add or
    remove the fingerprint; REMOVING requires the PIN via `nexaPromptPin()` (proving
    ownership, same rule as turning App Lock off). The dedicated
    `#appLockBioRow` settings row is shown only while a lock exists (toggled in
    `updateAppLockToggleUI()`), so the Settings → Privacy & Security → Security
    group gains a "Fingerprint unlock" row once App Lock is on. Before this the
    only route to biometrics was the original setup choice, so switching a PIN-only
    lock to fingerprint meant turning App Lock off and starting over.
  - `unlockedThisSession` keeps a chat open after the first unlock for the session;
    it re-locks on reload. Do NOT prompt on every tap.
- **`escapeJsAttr(str)`** (app-main.js, next to `escapeHtml`) is REQUIRED for any
  value interpolated into an inline `onclick` inside a single-quoted JS string.
  `escapeHtml` alone is NOT enough: it emits `&#39;` for an apostrophe, the HTML
  parser decodes that back to `'` before the handler is parsed, and a contact named
  `O'Brien` then breaks the whole handler — Archive/Lock silently do nothing. It
  backslash-escapes first, then HTML-encodes. Unit-tested with `O'Brien`, quotes,
  backslashes and a `</div><script>` payload.
- **Archived rows carry their own gestures — the drawer is not a dead end.**
  `bindArchivedRowGestures(row, {onOpen, onMenu, onUnarchive})` (app-main.js,
  bound at the end of `renderArchivedChats()` / `renderArchivedGroups()`) gives
  every archived row: tap = open (through the lock gate), long-press / right-click
  = the SHARED action sheet (which is where Unarchive and Unlock live), and swipe
  LEFT = unarchive directly. Before this the drawer rows had only a bare
  `onclick`, so once something was archived there was no way to reach the sheet
  at all — no Unarchive, no Unlock. That is the bug the user reported as "we
  should have unarchive and unlock too".
  - A `swallowClick` flag eats the `click` the browser fires after a long press,
    a right-click or a swipe, so the gesture never also opens the chat behind
    the sheet. Do NOT remove it — without it every swipe also opens the chat.
  - The gesture claims a drag only when it is clearly sideways
    (`|dx| > 10 && |dx| > |dy| * 1.4`), so scrolling the drawer vertically still
    works; `touch-action: pan-y` on the wrapper backs that up. Swipe threshold is
    `dx <= -72px`. Leftwards only.
  - **The row is a WRAPPER plus an inner sliding row**: `.archived-item` (holds
    still, `overflow:hidden`, clips) > `.archived-swipe-hint` (pinned to the
    wrapper, so it stays put) + `.archived-row-inner` (the part that translates).
    Do NOT put the transform on `.archived-item` itself — the hint is its child,
    so it would slide away with the row and never show. The hint is
    `display:none` at rest and only shown via `.archived-swiping`, which is why
    the row needs no opaque background (an opaque `--bg-1` row broke the dark
    theme by painting a white band).
- Tests: `tests/chat-lock-biometric.test.js` (26 — drives the REAL
  `requestChatUnlock()` against a stubbed WebAuthn surface and a DOM stub that
  only resolves ids the markup actually emitted: fingerprint offered on a
  PIN-only lock, enrol-then-unlock, rejected fingerprint falling back to the PIN,
  no-hardware PIN-only, wrong/right PIN, auto-prompt only when already enrolled,
  cancel leaves it locked, and the add-fingerprint-after-setup wiring). It has a
  watchdog + per-await timeout because a regression here can leave the unlock
  promise pending forever, and a stalled Node process would otherwise exit 0 and
  read as PASS.
- Tests: `tests/archive-lock.test.js` (78 — archive/lock state, key symmetry,
  the unlock gate incl. refusal-blocks and session-does-not-nag, the REAL
  `renderArchivedChats` output against a DOM stub, `escapeJsAttr` round-trips,
  and the archived-row gestures driven through a row stub with a controllable
  500ms timer: tap/long-press/right-click/swipe-left/short-swipe/vertical-drag/
  cancel, plus a behavioural check that the painted drawer really wires them).

## Tab swipe must yield to real horizontal scrollers
- `nexaScrollsHorizontally(el)` walks up from the touched node and returns true
  when an ancestor is an actual horizontal strip. Do NOT go back to a hardcoded
  selector list (it missed the "Find channels" carousel, so swiping it scrolled
  the cards AND changed tab).
- It must compare **sideways overflow against vertical overflow** (`overX >= overY`).
  CSS computes `overflow-x: auto` whenever only `overflow-y` is set, so a purely
  vertical list (the chat list) reports as horizontally scrollable; without the
  comparison the chat list would stop swiping tabs entirely. `tests/tab-swipe.test.js`
  has a case for each side (carousel blocked, vertical list still swipes).
- When stubbing this in tests, `getComputedStyle` must be on the `window` object —
  the real code calls `window.getComputedStyle`.


## Desktop navigation: the tab switcher is a RAIL COLUMN (>=1024px)
- **The desktop nav was the PHONE control and that is the "make it like Facebook
  on a big screen" complaint.** It was five 46px ICON-ONLY squares in a
  horizontal row *inside* `.top`, i.e. unlabelled buttons stacked on top of the
  chat list they belong to. On a 1920px screen that reads as a phone app
  stretched wide — you cannot tell Chats from Community without hovering.
- **The switcher is now a SIBLING of `.top`, not a child** (markup order in
  `dashboard.html`: `.top` → `.sidebar-tab-switcher` → `.tab-panes-container`).
  It must be able to own its own grid area. Every `.s-tab-label` span sits in
  the button markup; the *labels* are what the CSS shows/hides per breakpoint.
- **Desktop sidebar is a GRID: `rail | list`.** `--nx-rail` (72px) is the rail
  track; `.top` spans both columns as the `brand` area; the switcher is the
  `rail` area and `.tab-panes-container` is `list`. The rail stacks its rows
  vertically (icon over a 9.5px label, 54px min-height) and the selected row is
  TINTED (`color-mix(primary 15%)`) rather than outlined — the Facebook
  convention.
- **The sidebar WIDENS by the rail width; it must never take that width out of
  the list.** `width: calc(380px + var(--nx-rail))`. A 380px sidebar with a
  72px rail nested inside leaves 308px for a list designed at 380px — trading a
  bad nav for a worse list. Narrow laptops (1024-1179px) drop to
  `calc(340px + 64px)` so the chat pane keeps ~620px at 1024px (within 24px of
  its pre-rail width).
- **The grid is guarded `body:not(.nexa-wide-pane):not(.nexa-wide-videos)`.**
  Those modes deliberately shrink the sidebar to a 168px rail; nesting a rail
  inside one would leave ~90px for content. They keep their own stacked
  switcher and their own `--nwp-side`/`--nv-side` offsets. Do NOT drop the
  guard — it is the easiest thing to lose when editing the selector list.
- **Breakpoint behaviour:** >=1024px the rail column; 769-1023px the old
  horizontal icon row under the header; <=768px the switcher is
  `display:none !important` because the mobile bottom nav owns navigation.
  `.s-tab-label` is hidden below 1024px AND in both rail modes.
- Tab ids (`sTabChats` … `sTabSettings`) are unchanged — `switchTab()` and the
  mobile bottom nav both address them by id, and nothing in `app-main.js`
  depended on the switcher's parent, so the move is JS-safe.
- `tests/desktop-nav-rail.test.js` (12 assertions) enforces all of it: the
  sibling relationship (scanned by div depth), the 5 labels, the grid areas,
  the `calc(380px + rail)` width, the `:not()` guards, and the CRLF endings.

## Desktop (laptop) layout: idle home + wide tab panes
- **The grey "Select a conversation" void is gone.** At >=1024px on the Chats tab
  with nothing open, `body.nexa-desk-idle` (toggled by `syncDesktopIdle()` in
  app-main.js) reveals `#nexaDeskIdle` — a WhatsApp/Messenger-style home screen
  (brand mark, greeting, connection + pending-request counts, four shortcut
  buttons, recent chats, privacy note). The conversation chrome
  (`.chat-header`, `.input-area`, `.typing-bar`, `.stories-bar`,
  `.scroll-down-btn`, banners, reply strip) is hidden while idle; there is
  nothing to send to.
- **The state class and the element class MUST stay different names.** The body
  carries `.nexa-desk-idle`; the overlay carries `.nexa-idle-layer`. An earlier
  version used `.nexa-desk-idle` for both, so the layer's base
  `display: none` also matched `<body>` and blanked the entire app to 0x0.
  Never write a bare `.nexa-desk-idle { ... }` selector.
- **`syncDesktopIdle()` must run the moment the selection changes** — it is
  called right after `selectedUser = user;` in `selectChat`, NOT only at the end
  of the function. `selectChat` is long and bails early on the locked-chat gate,
  so an end-of-function call left the home screen covering the conversation the
  user just opened. Group/channel already sync immediately after their
  assignments.
- It also runs from `switchTab()`, the desktop `resize` handler, the boot
  sequence (after `maybeReopenLastChannel()`), and chat delete/close.
- The layer is an OVERLAY over `#messages`, not a replacement for it, so the
  message renderer, pagination, scroll restoration and the self-chat/group/
  channel paths are untouched.
- `nexaDeskMe()` resolves the current user from the module-scope `currentUser`
  first, then `window.nexaCurrentUser`, then `window.currentUser` — the greeting
  and the pending-request count must not depend on one binding being populated.
- **Connect / Community / Settings are wide panes too** (`body.nexa-wide-pane`,
  `syncWidePaneMode()`). They kept the 380px sidebar beside the same 1060px empty
  chat pane; now the active pane fills the width to the right of a 168px rail and
  its content is constrained to a centred 760px column, with Connect rows and
  Community cards laid out two-up. The Moments layout (`body.nexa-wide-videos`)
  is separate and unchanged.
- The wide panes repeat ALL THREE fixed-position fixes documented on the Moments
  block, and each one silently breaks the layout alone: `.sidebar` must drop
  `will-change` (`will-change: auto`), the fixed pane must override
  `.tab-pane { width: 100% }` with `width: auto`, and `.tab-pane.active`'s
  entrance animation must be `animation: none` (a finished fill-mode transform
  still traps fixed children).
- Everything is desktop-only. `html.nexa-native` keeps the layer hidden, and the
  phone/tablet flow (which swaps panes, so an empty chat pane is never visible)
  is untouched. Verified 390/768/1023 -> idle hidden, 1024/1440/1920 -> shown,
  zero horizontal overflow from 1024 to 2560.
- `tests/desktop-idle-home.test.js` (35 assertions) extracts the real
  `nexaDeskIdleActive` / `syncWidePaneMode` functions and runs them in a `vm`
  context across widths, so the breakpoint and the "any conversation open"
  rules are enforced, not just the CSS.

## Message spacing, long-press menu, public profile page (2026-12)
- **Consecutive 1:1 bubbles must never overlap.** The visible gap is
  `.messages { gap }` + `.msg { margin-top }`. `.msg.same-sender` was
  `margin-top: -4px`, which against a 3px flex gap measured **-1px** — a run of
  your own messages physically overlapped into one slab. It is now `+1px`
  (4px within a run, 5px across senders). **Groups never get the
  `same-sender` class**, which is why only the 1:1 chat looked wrong — don't
  "fix" groups. `tests/chat-layout.test.js` asserts the real invariant now
  (a run is tighter than the default AND the resulting gap is > 0); the old
  version asserted `margin-top: -` and therefore *encoded the bug*.
- **`positionCtxMenu(menu, e)` is the only way to place the long-press menu.**
  It used to be two hardcoded guesses (`innerWidth - 220`, `innerHeight - 240`
  / `- 280`) while the real menu measures **240x287** with every item present,
  so at the right/bottom edge Edit and Delete ran off screen and were
  unreachable. The helper measures the box AFTER `.active` is applied, clamps
  both axes with an 8px margin, flips the menu ABOVE the finger when there is
  no room below, reads `visualViewport` (so a raised keyboard shrinks the usable
  area instead of hiding the menu), and `.ctx-menu` is now
  `max-height: calc(100dvh - 16px)` + `overflow-y: auto` so an over-tall menu
  scrolls instead of clipping. Both `showCtxMenu` definitions (base ~8.2k and
  the enhanced override ~19.7k) call it. `tests/ctx-menu-position.test.js`
  pins the geometry across 4 viewports and asserts the old clamps stay gone.
- **Two different profile screens — do not conflate them.**
  - `#nxProfilePage` (`.nx-profile-overlay`, opened by the header avatar via
    `openMyProfile()` → `nexaProfileOpen`) is the PUBLIC profile: Following /
    Followers / Videos / Likes, follow button, media grid. Its styles live in
    the appended "PROFILE PAGE — nxProfilePage" block at the end of
    `dashboard.css` (`.nx-pc-*`, `.nx-stat--*`, `.nx-profile-avatar-ring`).
  - `.nx-profile-v2` in Settings → Personal Info is the EDITABLE identity card
    (different block, different classes). Keep both scoped; rules from one must
    not leak onto the other.
  Every id the JS writes (`nxProfileCover`, `nxProfileAvatar`, `nxStatFollowing`
  /`Followers`/`Videos`/`Likes`, `nxProfileGrid`, …) must stay — a dropped id is
  a silently blank profile. `tests/profile-page.test.js` checks all 25.
- **The public profile's light-theme text is overridden per page, not globally.**
  The shared `--text-3` (#6D7C94) is 4.23:1 on the light page and 3.73:1 on
  `--bg-0`, below AA for the 10-12px labels. The fix is scoped with
  `:root:not([data-theme="nexa"])` (#4A5568 for grey, #0F57BD for the handle and
  active tab) so the global token — used by dozens of other surfaces — does not
  move. Measured worst case: 5.94:1 light, 5.36:1 dark.
- **The cover wash steps back for a real photo**: `nexaProfileShow` toggles
  `.has-photo` on `#nxProfileCover`, which drops `.nx-profile-cover-fx` to 30%
  opacity. Decorative blobs/ring are `animation: none` + `filter: none` under
  `html.nexa-native` and under `prefers-reduced-motion`.

## Video watermark + runtime badge (do NOT regress)
- **THERE IS NO WATERMARK ON DOWNLOADED VIDEOS. It was removed at the owner's
  request - a download is just the file.** `downloadVideo()` (`nexa-videos.js`)
  hands `v.videoUrl` straight to `window.nexaDownloadMedia()` (which already handles
  the APK bridge and the blob path), with a native call and a bare `<a download>` as
  fallbacks. Do NOT re-add a burned-in mark: no Cloudinary `l_text:`/`fl_layer_apply`
  overlay, no on-device canvas + `MediaRecorder` re-encode. Both were deleted along
  with `watermarkedVideoUrl`, `cldTextEncode`, `renderWatermarkedBlob`, `drawWmFrame`,
  `wmMime`, `saveBlob`, `saveBlobViaAnchor`, `isNativeShell` and the `WM_*` constants.
  `tests/video-download.test.js` asserts the engine cannot come back.
- **Why it went:** a download re-encode runs roughly realtime (a 30s clip took ~30s
  and held the whole file in memory), it silently fell back to a STATIC server-side
  mark for anything over 45s, and on iOS WebKit `MediaRecorder` does not exist at all
  so the mark was never animated there. The owner decided the plain file is what he
  wants.
- **The on-screen badge (`.nv-watermark`, `watermarkHtml()`) is UNCHANGED and still
  renders on every card.** It is display only - it was never part of the download.
  It stays `aria-hidden="true"` and `pointer-events:none`.
- **`.nv-dur` lives UNDER the watermark (`top:44px; left:12px`), not at top-left.** It was
  an opaque 46% pill at `top:16px/left:14px`, i.e. inside the brand badge
  (`top:12px/left:12px`, 26px tall) — measured at 390px it covered **88% of the mark**
  (pill x14-102 y16-36 vs badge x12-119 y12-38) and blanked that corner of the picture.
  The available space was measured, not guessed: top-right = `.nv-focus` + `.nv-sound`,
  right column = `.nv-rail` (runs to y667), bottom-left = `.nv-meta` (caption), bottom
  edge = `.nv-progress`. The only free zone is under the mark. Keep the badge's scrim at
  **≤ 30% opacity** (currently 26% + a hairline border); a heavier one is a plate by
  another name. `html.nexa-native` drops its `backdrop-filter`.
- **The badge keeps its "watched / total" readout.** Only its position changed; the
  `0:00 / total` start and the live `fmtDur(currentTime) / fmtDur(duration)` paint are
  pinned by `tests/videos-player.test.js` and `tests/invite-links.test.js`. Do not
  "simplify" it to the length alone — that breaks three assertions and loses information
  the user relies on.

## Moments: one create surface per content type + video search/tagging (do NOT regress)

### Header buttons — the blue `+` posts a VIDEO, never a story
- `#momentsNewVideoBtn` is the **blue primary** action and calls
  `nexaVideosOpenComposer()`. There is **no** `#momentsNewStoryBtn` any more;
  stories have exactly one entry point (the round ring tile below).
- `#momentsSearchBtn` (`.moments-action-btn.icon-only`) is the magnifier and
  calls `nexaVideosOpenSearch()`. `icon-only` is what makes it a 34x34 CIRCLE —
  a lone glyph inside the text-sized pill (8px/13px padding, 999px radius)
  rendered as a squashed oval. Keep `width`/`height`/`min-*` equal on any
  icon-only action button.
- The comment in `dashboard.html` states the rule: **one create surface per
  content type.** Do not re-add a second header button for stories.

### Own story tile — watches when a story exists, small `+` badge to add another
- `#momentsAddTile` → `openMyStoryOrAdd()`: no story = composer, story = viewer.
- `.moments-plus` (the big `+`) shows ONLY when `myStatuses.length === 0`.
- `#momentsAddMini` (`.moments-add-mini`, 22x22, `z-index:3`) shows ONLY when a
  story exists, and calls `openStatusModal()` with `event.stopPropagation()` so
  the tap does not also fire the tile's `openMyStoryOrAdd()`. Verified: ring tap
  → viewer, badge tap → composer, badge sits inside the ring bounds.
- `renderMomentsRail()` toggles both plus the `has-story` class and the title
  ("N active update — tap to view" vs "Tap to add to your story").

### Captions: `#hashtags` + `@mentions`, stamped at POST time
- Firestore cannot search text, so the caption is parsed once when the video is
  created (`nexa-videos.js` `post()`) and three arrays are stored on the doc:
  `tags` (lowercased hashtags), `searchTokens` (prefixes, for free-text), and
  `mentions` (`[{uid, name}]`, resolved against `window.allUsersData`).
- `parseTags` / `parseHandles` / `searchTokensFor` / `resolvedMentions` are
  module-private; `captionHtml()` is the renderer. It escapes FIRST and then
  wraps matches in `<span class="nv-tag">` / `<span class="nv-mention">` with
  `data-tag` / `data-handle` and an inline `onclick` — the `data-*` value is
  escaped, so a caption cannot break out of the attribute.
- **A video posted before these fields existed has no `searchTokens`, so it can
  never match a free-text query.** That is accepted (no backfill); the People
  tab and tag path still work because they read in-memory data.
- **`onFeedClick` must keep the `.nv-tag, .nv-mention` guard.** Without it a
  caption tap ALSO falls through to the card and toggles play/pause, so opening
  search silently pauses the video.
- Tagging someone pushes ONE notification per tagged person
  (`notifyMentionedInVideo`, `isMention:true`) — not a general "new video" push,
  which the product deliberately does not send.

### Video search (`nexa-videos.js` + `nexa-videos.css`)
- Full-screen overlay `#nvSearch` (`.nv-search-overlay`, `z-index: 10600` — the
  video-sheet band, so it always covers the feed), built lazily on first open.
- Two tabs. **Videos** = `tags` array-contains for `#tag`, `searchTokens`
  array-contains for a free word. Both are single-field equality queries, so
  **no composite index is needed**. **People** = client-side filter over
  `window.allUsersData` by `@username` or display name.
- `state.searchSeq` is bumped on every query and on close; a response whose seq
  no longer matches is dropped, so a slow query cannot paint over a newer one or
  into a closed overlay.
- An empty query issues **zero** Firestore reads.
- A search failure renders "Search is unavailable right now", never "no
  results" — a rules/index error must not look like an empty result set.
- Results reuse `focusPendingVideo()` (via `state.focusVideoId`) rather than
  adding a second player path.

### Composer — full-screen editor, caption sheet at the bottom
- The old centred card pushed the caption below the fold on a phone. The
  composer is now a full-height surface: header / stage (`flex:1`) / sheet.
- `box-sizing: border-box` on `.nv-composer` is REQUIRED — with `content-box`
  the full-height surface added its padding on top of `height:100%` and sat
  24px past the viewport bottom.
- `.nv-composer-pick` needs `box-sizing: border-box` **and** `flex: 0 0 auto`;
  with content-box its `calc(100% - 32px)` + padding overflowed and flex shrank
  it to a full-bleed rectangle instead of a centred dashed card.
- Entrance is `nvComposerIn` (fade + tiny scale), NOT `nvSheetUp` — a full-screen
  surface should not slide up like a sheet.
- `captionInput()` paints a live chip per tag/mention plus a `n/300` counter as
  you type; the chips are the feedback that a tag actually took.
- Measured at 390/360/768/1440: 0px bottom overflow, stage fills, sheet and
  counter fully visible.

### Tests
- `tests/moments-search.test.js` (25 assertions) covers the parsers, the query
  shapes, the empty-query no-read rule, chip rendering, the tag-tap guard and
  the structural wiring. `tests/invite-links.test.js` asserts the header button
  swap (`+` = video, no Story button, badge present).

### Tags work the SAME in captions and comments — one engine
- `taggedTextHtml(text)` is the ONLY renderer for `#tags` and `@mentions`. It
  replaced `captionHtml` and is used by BOTH the video caption and the comment
  bubble (`'<div class="nv-comment-text">' + reply + taggedTextHtml(c.text) + '</div>'`).
  Do not add a second tag renderer — the old state, where a caption had live
  tags but a comment showed grey text, is exactly the bug this fixes.
- **A tag is never plain text.** It renders as `<span class="nv-tag">` (purple
  `#9d7bff` in a comment, accent on a caption) or `<span class="nv-mention">`
  (blue `#6aa9ff`), `font-weight: 650`, `cursor: pointer`, `role="link"` and
  `tabindex="0"`. That is deliberate: a tag that looks like prose gets typed and
  ignored. The `.nv-comment-text .nv-tag/.nv-mention` overrides exist because
  the caption colours are tuned for video-over-dark and would dissolve into the
  comment bubble's grey text.
- Tapping `#tag` → `nexaVideosSearchTag()` (search); tapping `@handle` →
  `nexaVideosOpenHandle()` (profile).
- **Tagging someone in a COMMENT notifies them** (`mentioned you in a comment`,
  `isMention: true`, `isVideoComment: true`), on top of the existing
  author/reply notice. Deduped by uid so tagging the person you are replying to
  does not ping them twice.
- **A comment has no post button, so `@mentions` resolve AS YOU TYPE.**
  `#nvCommentInput` is wired to `commentInput()` which shows a "Will notify"
  row (`#nvCommentMentions`) with a chip per resolved person. Without it people
  type `@name`, see nothing change, and assume the tag took. The row is cleared
  when the sheet opens and after sending.
- Mentions resolve against `window.allUsersData` (in memory, zero reads at post
  time). An unknown handle stays as text and is simply not a live mention.

### @mention picker in comments (matches group chat — do NOT remove)
- Group chat already resolves an `@` through a popup, so the comment composer
  does too. Typing `@` and seeing nothing teaches people that tagging is
  broken; the two surfaces must feel like one feature.
- `#nvMentionPicker` / `.nv-mention-picker` lives in the sheet's FLEX FLOW,
  immediately above `.nv-comment-input`. It is not `position:absolute` on
  purpose: inside a bottom sheet the on-screen keyboard would cover a floating
  popup, whereas an in-flow row simply takes space above the input. Verified at
  390/360/1440 — picker inside the sheet, input still visible, no overflow.
- **Picking inserts `@username`, never the display name.** A display name can
  contain a space ("@Chidi Okeke"), which breaks the token at the space so the
  mention never resolves and the tag silently does nothing. Usernames are
  unique and space-free (`NEXA_USERNAME_RE`), so they always resolve back.
  `mentionCandidates()` skips anyone without a `username` for this reason.
- Filtering matches BOTH the handle and the display name, connections first.
- Keyboard: `ArrowUp`/`ArrowDown` move, `Enter`/`Tab` pick, `Escape` dismisses.
  **The `Enter` branch must run BEFORE the send handler** — otherwise Enter
  posts a half-typed `@name` instead of picking the highlighted person. Rows
  carry `onmousedown="event.preventDefault()"` so tapping one does not blur the
  input and lose the caret.
- An email (`a@b.com`) is not a mention: the `@` must start a word.
- The picker is the INPUT method; the "Will notify" row is the CONFIRMATION
  after it. Both stay — one lets you choose, the other proves the tag landed.
- Logic is covered functionally in `tests/moments-search.test.js` (opens, filters
  by handle and display name, never offers yourself, email guard, inserts the
  username with no stray fragment, hint confirms).

## Seasonal theming (nexa-season.js + nexa-season.css + nexa-season-ui.js)
- **The skin is DATE-DRIVEN with no toggle.** `nexa-season.js` maps today's
  month/day to a phase and stamps `data-season` + `data-season-intensity` on
  `<html>`; `nexa-season.css` is pure CSS keyed on those two attributes; there
  is no user-facing switch anywhere. Outside Dec 20 – Jan 7 both attributes are
  REMOVED, so no seasonal rule can match at all. Do not add a toggle or a
  settings row — the whole design is that it simply starts on the right day.
- **`nexa-season.js` MUST be a synchronous `<script>` in `<head>`** (not
  `defer`/`async`). The attribute has to exist at first paint or the page
  flashes normal-then-decorated. `nexa-season-ui.js` IS `defer` (it needs the
  DOM to append the canvas/countdown). Every page loads all three files:
  index, login, signup, join, watch, privacy, terms, cookies, admin, dashboard.
- **Phase calendar** (half-open `[from, to)` day ranges, so no day can belong to
  two phases): Dec 20–23 `advent` (int 1) · Dec 24 `eve` (3) · Dec 25
  `christmas` (4) · Dec 26 `boxing` (4) · Dec 27–29 `nybuild` (2) · Dec 30–31
  `countdown` (3) · Jan 1 `newyear` (4) · Jan 2–7 `nyweek` (2 then 1) · else
  off. Intensity drives particle count (`BUDGET` 10/18/30/44) and decoration
  density — this is what makes the 20th read as "small small" and the 25th as
  full.
- **`--primary` is deliberately NOT overridden.** It drives every button, link
  and active state; repointing it at gold would put a lot of text at 2.4:1 and
  make the app look like a different product for two weeks. The season tints
  the CHROME only — brand mark, garland, greeting pill, borders, glows. `--se-a`
  is the INK (text) and `--se-a-vivid` is the decorative colour; keep that split.
- **Every phase carries TWO inks** (`html[data-season="x"]` for the light theme,
  `:root[data-theme="nexa"][data-season="x"]` for dark) because one colour
  cannot pass AA on both surfaces: gold is 2.4:1 on white and fine on navy,
  Christmas red is the reverse. Verified with a browser-measured, alpha-
  composited ratio: light 5.15–5.80, dark 6.44–9.36. If you add a phase, add
  both inks and re-measure — the greeting sits on a translucent tinted pill, so
  measuring the ink against pure white overstates the result.
- **`.se-season-fx` needs explicit `width:100%; height:100%`.** `inset: 0` alone
  does NOT size a `<canvas>` — it is a replaced element, so an auto width
  resolves to its intrinsic 300×150 and the effect renders as a postage stamp in
  the corner. This is emulator-verified, not theoretical.
- **z-index 1500** (above page content, which tops out at 1000; below the
  dashboard's modals at 9600+ so a sheet is never snowed on). The dashboard
  splash is z-index 10000, so `html[data-season] .nexa-splash ~ .se-season-fx`
  lifts the canvas above it ONLY while the splash is in the DOM — the rule stops
  matching once `revealNexaApp()` removes the splash, with no JS needed.
- **The canvas is cheap on purpose**: one fixed canvas, 30fps throttle
  (`now - last < 33`), DPR capped at 2, max 44 particles, and it pauses on
  `visibilitychange`. Do not add per-particle DOM nodes or a higher rate.
- **Reduced motion is honoured in BOTH layers**: the CSS freezes every
  animation and `nexa-season-ui.js` skips `startFx()` entirely. The greeting and
  countdown still render (they are static text).
- **Countdown card** (`#seCountdown`) is gated to `nybuild`/`countdown` only and
  positions itself `right:18px; bottom:92px` — clear of the composer and the
  mobile bottom nav (verified at 320/360px). It is dismissible for the session
  and never persisted.
- **Preview without waiting a year:** `?season=christmas&intensity=4`. Only
  known phase ids are honoured and an out-of-range intensity falls back to the
  phase's own value, so a bad query string can never leave the app stuck in a
  skin. Invalid input falls through to the real date.
- `tests/seasonal-theme.test.js` (22 checks) pins the day→phase mapping, the
  no-gap tiling, the intensity ramp, the preview fallbacks, the per-page wiring,
  the sync/defer split, the canvas sizing, the no-`--primary` rule, both-theme
  inks, the SW cache list + `CACHE_NAME` bump, and CRLF. It is mutation-tested:
  shifting a boundary, deleting a `<link>`, dropping the canvas sizing,
  deferring the engine, or reintroducing the `--primary` hijack each fail it.
- **`firebase-messaging-sw.js`**: the three seasonal files are in
  `ASSETS_TO_CACHE` and `CACHE_NAME` is bumped per release
  (`nexa-v21-season`) — otherwise devices keep serving the previous CSS and a
  seasonal fix silently doesn't apply.

## iOS install — PWA only, no APK (do NOT send iPhones to the download page)
- **There is no iOS app and no APK path.** Apple does not allow installing an
  app from a web page outside the EU, so `Nexa-Messenger.apk` is meaningless on
  an iPhone. iOS installs as a **home-screen PWA**: Safari → Share → **Add to
  Home Screen**. That gives a real standalone app AND web push (iOS 16.4+),
  which a wrapped WKWebView app would NOT have. A native iOS app would need a
  Mac + Xcode + $99/yr and would deliver worse push — do not build one.
- **Hard Apple constraints to respect in any copy:** the install gesture cannot
  be triggered by code (no `beforeinstallprompt`); it must be done **in Safari**
  (Chrome/Firefox/Edge on iOS cannot add to the home screen at all); and
  notifications only work once installed.
- **`nexa-ios-install.js` + `nexa-ios-install.css`** (shared, dependency-free,
  LF like `maintenance.*`) expose `window.NexaIosInstall`:
  `isIOS()` (includes iPadOS 13+ desktop-UA detection via `MacIntel` +
  `maxTouchPoints > 1`), `isSafari()`, `isStandalone()`, `canInstall()`,
  `needsSafari()`, `show()`, `hide()`. `show()` builds the instruction sheet
  (`.nx-ios-*`, z-index above the maintenance screen), is idempotent, and adds
  a copy-link fallback for iOS browsers that cannot install. Loaded by
  `index.html` and `dashboard.html`.
- **Landing page (`index.html`)**: on iOS the install CTA becomes "How to
  install" and opens the sheet instead of navigating; the footer "Get the app"
  link does the same; the download copy is rewritten. Android and desktop still
  go to `NEXA_APP_INSTALL_URL`. Do NOT route iOS to the APK page.
- **Dashboard (`app-main.js`)**: `applyPlatformVisibility()` now shows the
  install rows for **Android OR iOS** (desktop stays hidden) and swaps the
  copy (`Get the Android app` vs `Add to your Home Screen`) plus the
  `external-link` glyphs, because on iOS the sheet is in-app. `openInstallAppPage()`
  checks iOS **before** the APK redirect. `updateAppUpdateDot()` must keep the
  platform-aware sub-copy — do not hardcode the Android string again.
- **iOS status bar:** `apple-mobile-web-app-status-bar-style` is now `default`
  and `syncIOSStatusBar(theme)` flips it to `black-translucent` only on the dark
  theme. `black-translucent` paints WHITE text, which was invisible on the light
  default app; `default` paints dark text, which would be invisible on the deep
  blue theme. Call it from `setTheme()` and `initPWA()`.
- **`apple-touch-icon-180.png`** is a real 180×180 opaque icon (generated from
  `icon-512.png`, flattened onto `#060c1e` because iOS composites alpha onto
  black). Both pages point at it; `index.html` previously declared `180x180`
  while serving the 512 file.
- **The install page is a SEPARATE public repo** (`SFWebSolution/Nexa-Install`,
  served at `nexa-install.onrender.com`). It now swaps the APK card for an
  Add-to-Home-Screen panel on iOS (`#iosPanel`, `.ios-*`), shows an
  "open in Safari" warning for non-Safari iOS browsers, and hides the Android
  card outright. Fixes there deploy from that repo, not this one.
- `tests/ios-install.test.js` (71 checks) loads the REAL module with spoofed
  UAs and pins the gating matrix (iPhone Safari / iPhone Chrome / iPad /
  iPad-desktop-UA / Android / desktop / already-installed), the sheet content,
  both pages' wiring, the status-bar rule, the icon dimensions, the SW cache
  list, and that the Android path is untouched. Mutation-tested.

## Home tab replaces Moments (do NOT regress)

- **The bottom nav / desktop rail reads: Home · Chats · Connect · Community ·
  Settings.** "Moments" no longer exists as a tab. The pane keeps its original
  ids (`#tabPaneStories`, `sTabStories`/`navBtnStories`, `switchTab('stories')`,
  `openMoments()`) because ~40 call sites, the deep links, the notification
  router and `nexa-videos.js` all key off them - only the LABEL changed. Do not
  "clean up" those identifiers to `home`; it would silently break every entry
  point at once.
- **Home is the landing tab** (`sTabStories`/`navBtnStories` carry `.active`),
  and `NEXA_SWIPE_ORDER` is `['stories','chats','connect','community','settings']`
  so swiping right from Home has nowhere to go and swiping left from Chats
  reaches Connect.
- **Home contains, in order:** `.home-head` (greeting + stats), `.home-hero`
  (`#homeIdleHost`, filled by `renderHomePane()`/`buildHomeHeroHtml()`),
  `#momentsRail` (the stories rail, moved here from the Moments pane), then the
  Explore `.home-section` with four `.home-tile`s (Videos / Your story / Find
  people / Communities).
- **`buildHomeHeroHtml()` is the SINGLE greeting/stats block**, shared by the
  Home tab and `renderDesktopIdle()` so the two cannot drift.
- **Videos is a SUB-PAGE of Home, not the tab's content.** `#homeVideosPage`
  (`.home-videos-page`) holds the header (back / title / refresh / search /
  post) and `#nexaVideosRoot`, so `nexa-videos.js` mounts exactly as before.
  `openHomeVideos()` / `closeHomeVideos()` / `isHomeVideosOpen()` toggle
  `.open` on the page plus `.videos-open` on the pane;
  `#tabPaneStories.videos-open .home-pane { display:none }` is what stops the
  Home list from pushing the feed below the fold.
- **`openMoments()` lands on Home and does NOT start the feed.** Starting the
  feed on tab entry is what made the tab feel like a video app, and it also
  opened a Firestore listener the user never asked for (Spark quota). The feed
  starts only from `openHomeVideos()`. Every video entry point must therefore
  call `openHomeVideos()` BEFORE `NexaVideos.open/openFocus` - otherwise the
  feed paints into a hidden page and the tap looks dead. Call sites:
  `nexaOpenNotifTarget` (type `video`), `nexaWatchVideo`, and the `?video=`
  deep link.
- **`syncWideVideosMode(tabName)` requires the sub-page to be open**
  (`tabName === 'stories' && isHomeVideosOpen() && innerWidth >= 1024`). Because
  `switchTab()` only runs when the TAB changes, `openHomeVideos()` and
  `closeHomeVideos()` must each call `syncWideVideosMode(currentTab)`
  themselves or the desktop watch layout never engages / stays stuck.
- **`syncVideosNavClearance()` belongs to `openHomeVideos`/`closeHomeVideos`**,
  NOT `openMoments` - the Home list shows no feed, so it must not reserve the
  mobile-nav gutter.
- Tests updated with the nav change: `tests/tab-swipe.test.js` (new order),
  `tests/moments-merge.test.js` (Home lands with the feed SHUT),
  `tests/videos-layout.test.js` (clearance owned by the sub-page opener).
  `tests/videos-desktop-seek.test.js` still asserts the wide-mode CSS contract
  (`body.nexa-wide-videos #tabPaneStories` is `position:fixed`, `width:auto`,
  `animation:none`).

## Video "focus / theater" mode is REMOVED (do NOT re-add it)

- The `maximize-2` button in the top-right of the video feed (`.nv-focus` /
  `#nvFocusBtn` / `setFocus` / `toggleFocus` / `exitFocus` / `state.focused` /
  `window.nexaVideosToggleFocus`, plus `#tabPaneStories.nv-focused` CSS in BOTH
  `nexa-videos.css` and `dashboard.css`) is GONE.
- **Why:** it existed to give a clip the whole Moments pane by hiding the
  stories rail, the Moments header and the Videos header. Once the feed became
  a SUB-PAGE of Home, that job was already done by `.videos-open` (the Home
  list is `display:none` while the feed is open) and the rail had moved inside
  `.home-pane`, so the `> .moments-rail` selector could not match. Measured
  before deleting: **0px width gained on a phone, 0px width / 10px height on a
  desktop**. It was a tap that returned nothing.
- `tests/video-focus.test.js` now guards the REMOVAL (no `.nv-focus`/`.nv-focused`
  /`nvFocusBtn`/`toggleFocus` anywhere, no orphaned empty media query, and the
  `.videos-open` rule that replaced it). If you genuinely need a bigger player
  later, that is a new feature with a new measurement - do not resurrect the
  dead one.
- The `.nv-sound` button is untouched and still top-right at 40px (38px under
  480px). With `.nv-focus` gone it is the only control in that corner.

## Home copy: no "24 hours" in the Your story tile

- The tile reads **"Share something for the day"**. It used to say "for 24
  hours", which is internal TTL language (the real expiry is `expireAt`, see
  the stories notes) and reads like spec text on a marketing surface. Keep the
  user-facing copy plain; the 24h mechanics are unchanged.

## Unread counts: a chat you never opened must stay unread (do NOT regress)

The rule is simple and absolute: **if the user has not opened the conversation,
it stays unread**, no matter what the app is doing in the background. Two
independent leaks broke that and are now closed.

- **`markRead(fromUid, since)` takes a backlog cutoff.** Messages created at or
  before `since` are left UNREAD. Any caller that is not the user's own
  deliberate open must pass a cutoff, or it clears a conversation nobody
  looked at. The `visibilitychange` sweep was calling the bare
  `markRead(selectedUser.uid)`, so merely returning to the tab marked the whole
  auto-opened conversation read. It now passes
  `autoOpenBacklogCutoff()`. The listener path already filtered by the cutoff;
  this closes the second door into the same room.
- **`isChatVisibleOnScreen()` is separate from `isChatActivelyWatched()`.**
  On a phone the conversation panel slides off-screen (`translateX(100%)`) when
  the user goes back to the list or opens Home/Stories, but `closeMobileChat()`
  only removes a class - `selectedUser` stays set and the messages listener
  stays subscribed. The tab is still visible and focused, so the conversation
  counted as "watched" while sitting behind another screen. The phone check is
  `html.nexa-native`-independent and lives in `isChatVisibleOnScreen()`
  (`innerWidth <= 768` requires `.chat-open-mobile`); desktop always returns
  true because the panel is always visible beside the tab panes.
- **The two predicates are deliberately different.** `isChatActivelyWatched()`
  = visible + focused + on-screen, used by the messages listener to decide
  whether a message may be marked read. `isChatVisibleOnScreen()` = on-screen
  only, used by the `visibilitychange` sweep, because `hasFocus()` can lag a
  frame behind becoming visible and would leave messages stuck unread forever.
  Do not collapse them into one function.
- **Interaction is still the guaranteed escape hatch.** `acknowledgeOpenChat()`
  (pointerdown / keydown / touchstart on `#messages` / `#text`) clears the
  auto-open backlog immediately, so a count can never get permanently stuck
  even if a WebView reports focus unreliably.
- **Stories are unaffected.** The 24h story TTL is a different mechanism
  (`expireAt`); this section is only about the `chats.read` flag and the
  unread badge.
- Guarded by `tests/unread-acknowledge.test.js` (35 assertions): the cutoff
  semantics of `markRead`, the phone-open vs phone-closed vs desktop matrix,
  and the wiring of the sweep.

## Tab accuracy: the highlight must always match what you are looking at (do NOT regress)

Reported: "the tab should be accurate, because if I open the app and it shows
Chats, the Home tab is the one highlighted". Three things encode "which tab am
I on" and they were set in three different places:

- the visible `.tab-pane`,
- the `.s-tab-btn.active` rail highlight,
- the `.nav-item.active` mobile-bar highlight.

The markup shipped `.s-tab-btn.active`/`.nav-item.active` on **Home** but
`.tab-pane active` on **Chats**, and `currentTab` started as `'chats'` while
boot never called `switchTab()` — so the app sat on the Chats pane with Home
highlighted, forever, until the user tapped something.

- **`applyTabChrome(tabName)` is the ONE painter** for all three signals (plus
  `updateNavIndicator`). `switchTab()` delegates to it and no longer sets any of
  them itself. If you add a fourth "current tab" indicator, paint it here.
- **The landing tab is Home (`'stories'`).** `currentTab` initialises to
  `'stories'` and the markup defaults agree (active pane + active rail button +
  active nav item are all Home). The internal name stays `stories` — the pane id
  `tabPaneStories`, the nav ids `sTabStories`/`navBtnStories` and
  `NEXA_SWIPE_ORDER` all depend on it.
- **Boot paints the chrome before the splash lifts.** The landing decision runs
  inside the `paint` rAF, before `nexaBootStep('paint')`/`'settle'`, so the user
  never sees a correction after the handoff. `landOnChats = !!(selectedUser ||
  selectedGroup || selectedChannel)` — an auto-reopened conversation is content
  inside the Chats tab, so it selects Chats; otherwise the app opens on Home.
- **Opening a conversation syncs the tab.** `syncTabToOpenConversation()` is
  called from `selectChat()`, `selectGroupChat()` and `selectChannelFeed()`, so
  opening a chat from Home/Connect/a notification moves the highlight to Chats.
  It guards on `currentTab !== 'chats'` so it is a no-op in the common case.
  Without it the rail pointed at the tab you came from while you read a chat.
- Guarded by `tests/tab-accuracy.test.js` (40 assertions): the single painter,
  `switchTab` delegation, the landing default, boot wiring and ordering, the
  markup defaults, id existence for all five tabs, conversation sync, and CRLF.

## Community tab: routing + info-panel stability (do NOT regress)

Reported: "if I leave a group or channel it takes me straight to Chats, which is
not supposed to be so - at least it should take me to the Community tab" and
"if I want to check the info of a group it will be as if it shakes somehow".

### A conversation's tab depends on its KIND

`#chatArea` is a **sibling of the tab panes**, not a child. So a group or
channel conversation renders in the chat column while **Community stays the
active tab**, and only a 1:1 chat lives under Chats.

- `conversationHomeTab(mode)` -> `'community'` for `'group'`/`'channel'`,
  `'chats'` otherwise. This is the single mapping.
- `syncTabToOpenConversation(mode)` calls it and switches only when
  `currentTab !== want`. Called from `selectChat('direct')`,
  `selectGroupChat('group')`, `selectChannelFeed('channel')`.
- **Do NOT hard-code `'chats'` in `syncTabToOpenConversation`.** Doing so threw
  the user out of Community when they opened a group/channel, and it also undid
  `nexaOpenNotifTarget`'s deliberate `switchTab('community')` before
  `selectGroupChat(g)` — a group notification tap landed on Chats.
- `returnToCommunity()` = `resetCommunityChatMode()` + `switchTab('community')`.
  It replaces the bare `resetCommunityChatMode()` in `leaveCurrentGroup`,
  `deleteCurrentGroup` and `deleteCurrentChannel`; the bare reset cleared the
  chat mode but left the tab alone, so leaving a group dumped the user in Chats.
  Do not go back to the bare reset on those three paths.

### Info panels must open before they await, and must not resize the card

The "shake" was two separate layout jumps, both measured:

- `openGroupInfo()` / `openChannelInfo()` called `modal.classList.add('active')`
  **after** the members round-trip, so the tap appeared dead for a beat and the
  card then appeared already mid-populate. Both now activate the modal and run
  `lucide.createIcons()` **before the first `await`**; the members/media sections
  fill in underneath.
- `.comm-modal-overlay` is **top-anchored** (`align-items: flex-start`,
  `padding-top: max(16px, 4vh)`) instead of dead-centre. A centred card whose
  late content grows re-centres itself, so the top edge moves while the user is
  reading — measured **-42px top jump and 85px of growth** on desktop. Anchored,
  the top edge is fixed (`topShift: 0` at 390/1280/1920) and growth extends
  downward only.
- `.comm-modal-card` is capped to the space below the anchor
  (`max-height: calc(100vh - max(16px, 4vh) - 16px)`) and scrolls internally via
  `.comm-info-scroll`. **The cap must be re-asserted AFTER the base
  `.comm-modal-card { max-height: 90vh }` rule** — an earlier copy of the
  override lost on equal specificity.
- `.comm-media-grid` reserves `min-height: 132px` + `align-content: start`, so
  the one-line "Loading media…" placeholder occupies the same box as the two
  rows of square thumbnails that replace it. Without it the card grew ~85px when
  the photos landed. It is shared by `groupMediaGrid` and `channelMediaGrid`.

### The "shake" was the entrance ANIMATION, not the layout

The layout fixes above made the card's top edge and height stable, but the
group/channel info panels still visibly wobbled on open. Frame-tracing a real
open showed why: `commModalPop` was `scale(0.92) translateY(10px)` on
`var(--spring)`, and `--spring` is `cubic-bezier(0.34, 1.4, 0.64, 1)` — an
overshoot of **1.4**. So the card scaled **0.92 -> 1.004 -> 1.0**: on an ~848px
panel each edge sweeps ~34px, lunges at the user, overshoots past 100% and
settles back. That is the "shakes somehow" report.

- A scale entrance is fine for a small dialog. It is **wrong for a tall panel**,
  where the same percentage moves the edges a long way.
- `commModalPop` is now `opacity` + an 8px `translateY` on
  `cubic-bezier(0.22, 0.61, 0.36, 1)` at `0.18s` — no `scale()`, no overshoot.
  The card's height is **constant for the entire entrance** (verified: 848px on
  every frame).
- **Do NOT put `scale()` back into `commModalPop`, and do NOT re-apply
  `var(--spring)` to it.** `--spring` stays for genuinely small things (badges,
  menus, the send button pulse) where a little overshoot is the point.
- `.wallpaper-modal` still uses `modalPopIn` (`scale(0.95)`, non-overshooting
  ease). That is a normal modal entrance on a different surface — left alone
  deliberately, not an oversight.

Guarded by `tests/community-nav-stability.test.js` (44 assertions): the
mode->tab mapping, each selector's kind, `returnToCommunity` on all three
leave/delete paths, modal-activation-before-first-await for both info panels,
the anchor/cap/media-height CSS, and CRLF on `app-main.js` + `dashboard.css`.
`tests/tab-accuracy.test.js` section 3b asserts the mode-aware contract.

## Moments (photo posts) — Home tile, feed, composer
- **Moments are `kind: 'photo'` docs in the SAME `videos` collection**, driven by the
  SAME `nexa-videos.js` module against a second host element (`#nexaMomentsRoot`).
  That reuse is the whole design: likes, comments, saves, shares, views, mentions,
  search (`searchTokens`) and the profile grid all work for photos with no second
  implementation. A doc with **no `kind`** is a video (everything posted before
  Moments existed), so nothing needed migrating.
- **A Moment is framed at the PHOTO's own aspect ratio, never a fixed 4:5.**
  The post frame used to be `aspect-ratio: 4/5` + `object-fit: cover`, which sliced
  55% off a landscape photo and 73% off a panorama - the "the pics should be sharp"
  report is really "half my picture is gone". Measured: nothing was ever upscaled
  (0.07-0.19 device px per source px), so resolution was never the problem.
  `sizePhotoFromImage(img, media)` (called from `bindCarousel`, so every photo card
  gets it) sets `--nv-photo-r` from `naturalWidth/naturalHeight`, clamped to
  `PHOTO_RATIO_MIN` 0.5 / `PHOTO_RATIO_MAX` 1.9 (covers 9:16 and 16:9 phones
  exactly; only a 3:1 panorama gets clamped). The stylesheet then sizes the frame
  with BOTH constraints: `width: min(100%, calc(72vh * var(--nv-photo-r, .8)))` +
  `aspect-ratio: var(--nv-photo-r)` + `max-height: 72vh`. Deriving the width is
  essential - a box clamped only by `max-height` shrinks its height while keeping
  full width, which silently distorted a square into 1.11:1. `object-fit` on the
  post image is `contain`, NOT `cover`: the ratio already matches, so `cover` would
  only reintroduce cropping. Verified 1.78/1.00/0.75/0.56/1.50 for
  16:9/square/3:4/9:16/3:2, with the actions and caption always painted BELOW the
  picture in flow (`.nv-post-foot` is `position: relative; flex: 0 0 auto`), so
  nothing overlaps however tall or wide the photo is.
- **A shared Moment must never preview as a video.** `shareUrlFor()` appends
  `?t=photo` when `state.kind === 'photo'` so the backend's `/s/video/:id` card
  renderer knows which preview to build (it cannot tell a photo from a video by id
  alone - that is why a photo's link previewed as a video), and `shareVideo()`'s
  no-caption fallback / share title / author notification are all kind-aware
  ("A Moment on Nexa" / "shared your Moment"). Keep the video path clean: a video's
  link must carry NO `?t=` marker.
- **The rail's three-dot button must always open the menu (`openMoreMenu`).** It
  shipped with `data-act="more"` and NO branch in the click delegate, so the tap was
  swallowed and the button was inert - the "three dots, what is it for, it does
  nothing" report. It now opens `.nv-more-menu` (Copy link / Save / Download, plus
  owner-only Edit caption / Delete, and a "Only the author can edit or delete this
  Moment" note for everyone else). If you add a `data-act` value, add its branch in
  the delegate at the same time - `e.stopPropagation()` runs before the switch, so an
  unhandled act silently eats the tap instead of falling through. The menu is
  positioned under the button and clamped into the viewport, closes on the next
  outside tap (listener bound a frame later so the opening tap doesn't dismiss it),
  and closes before its action runs. `nexa-videos.css` `.nv-more-*` block. Asserted by
  the browser suite, which restores the original bug (dropping the delegate branch)
  and confirms 53/64 -> 64/64.
- **A missing composite index must NOT blank Moments.** The photo query
  (`where('kind','==','photo')` + `orderBy('createdAt')`) is the ONLY one needing a
  composite index; Firestore rejects it with `failed-precondition` when the index is
  absent, so every Moment vanishes while videos keep working. On that specific error
  the feed sets `state.noIndex` and resubscribes through the UNFILTERED query (the one
  the video feed already uses) with `keepKind()` doing the filtering client-side, and
  widens the page (`feedLimit()` = 5× PAGE) so photos behind a run of videos are still
  reached. Cost is extra reads, not a dead feed - so the index stays an optimisation,
  not a deploy prerequisite. Asserted by the browser suite, which makes only the
  `where()` path throw and checks the photos still render (verified: 49/50 with the
  retry disabled, 50/50 with it). Do NOT replace this with an error message only.
- **Moments copy must never say "video".** Both feeds run through the same module and
  `state.kind` is the only discriminator, so hardcoded copy leaks across: delete asked
  "Delete this video?" over a photo, the empty state said "No videos yet", search said
  "Search videos" and its tab read "Videos". Use the `noun()` helper ('Moment' vs
  'video') or an explicit `state.kind === 'photo'` ternary for any user-facing string
  in `nexa-videos.js`. Locked in by `tests/moments.test.js`, which also asserts the
  literal "Delete this video?" no longer exists anywhere in the file.
- **The two feeds never mix (asserted, not assumed).** `keepKind()`/`kindFilter()` are
  the single point of separation: Moments queries `where('kind','==','photo')` and
  rejects anything else client-side, Videos reads unfiltered and keeps only
  `kind !== 'photo'`. Both hosts share ONE module, so a slip here would show videos in
  Moments (or photos in the reel) with no other symptom. The browser suite opens each
  feed through its real Home tile and asserts the card ids/kinds per host, no
  `<video>` under `#nexaMomentsRoot`, and no `.nv-card-photo` under
  `#nexaVideosRoot`. Verified it fails (44/48) when `keepKind()` is stubbed to `true`.
- **NEVER filter videos with an inequality (`kind != 'photo'`).** Firestore range
  filters DROP documents where the field is missing, so `!=` would silently hide the
  ENTIRE pre-Moments back catalogue. `kindFilter('video')` therefore returns the
  collection UNFILTERED and `keepKind()` rejects photos client-side; only the Moments
  feed uses a query filter (`where('kind','==','photo')`, needs the
  `videos (kind, createdAt)` index in `firestore.indexes.json`). Guarded by
  `tests/story-privacy.test.js` ("never filters with an inequality on kind").
- **One module, two hosts.** `state.kind` / `state.hostId` select the feed;
  `hostEl()` + `el()` resolve every lookup inside the ACTIVE host (a plain
  `getElementById` would let the two feeds share one `#nvFeed`). `open(id, opts)`
  tears down the previous listener when the kind/host changes, and `renderShell()`
  builds into `hostEl()` — not a hardcoded `nexaVideosRoot`.
- **Home layout:** the Moments tile (`.home-tile-moments`) sits directly BELOW the
  stories rail (`#momentsRail`) and ABOVE Explore; it calls `openHomeMoments()`.
  `#homeMomentsPage` mirrors `#homeVideosPage` (same `.home-videos-page` shell) with
  a "Moment" composer button.
- **Composer:** `accept="image/*" multiple`, a thumbnail strip (`#nvPhotoStrip`)
  with per-tile remove + an add tile, and the overlay is rebuilt when
  `data-kind` differs (it is cached on `<body>`, so a video composer would otherwise
  be reused). `onFileChosen` **copies the FileList before clearing the input** —
  `e.target.files` is LIVE, so `e.target.value = ''` empties the list you are holding
  and every photo is silently lost.
- **Cap is 6 photos and is SILENT.** `MAX_PHOTOS = 6` clamps in `addPhotos()`, the add
  tile disappears at the cap, and NO copy states the number (toasts say "Some photos
  were not added"). Do not add "up to 6" to any label.
- `shrinkPhoto()` downscales to `PHOTO_MAX_EDGE` (1600px, JPEG 0.85) before upload;
  `uploadPhotos()` uploads sequentially so the ring shows real progress
  ("Uploading n of N"). `postMoment()` writes `images[]`, `photoUrl`, and ALSO
  `videoUrl`/`thumbUrl` = the first image, because legacy consumers (search, share
  preview, profile grid) read `videoUrl` as "the media URL".
- **Card = a POST, not a reel (do NOT regress).** `photoCardHtml()` reuses the video
  card's `.nv-meta` (header) and delegated like/comment/share/save/download handlers,
  but the LAYOUT is a normal social post: `.nv-post-head` → `.nv-post-media` →
  `.nv-post-rail` → `.nv-post-foot` (caption), all in flow.
- **The caption goes UNDER the picture, and photos carry NO reel chrome.** A video
  caption is a title above the clip, so `metaHtml(v)` renders it inside the header;
  a post caption is the text under the picture. `metaHtml(v, { withCaption: false })`
  suppresses it for photos and `photoCardHtml` renders it itself in `.nv-post-foot`
  after the rail. Photos also skip `watermarkHtml()` — the `N @handle` mark is
  branding burned over a playing clip and just scrawls text onto a still (the video
  card at the OTHER `watermarkHtml()` call site keeps it). Locked in by
  `tests/moments.test.js` ("caption is rendered after the action rail", "no reel
  watermark") and by the browser suite's reading-order checks. A photo used to share the video stage exactly
  (full-bleed, one card per screen, caption + rail floating ON the picture); that
  read as "a video that isn't playing" and the snapping full-height card pushed the
  picture off-screen, so photos looked like they'd landed in the wrong place. The
  photo feed therefore also carries `.nv-feed-posts` (`scroll-snap-type: none`,
  `height: auto` cards, centred `max-width: 620px`) — the VIDEO reel keeps its
  `y mandatory` snap and full-bleed shade untouched. The meta block is
  `position: static` inside `.nv-post-head`, so `metaHtml()` still owns the author
  row, follow pill and caption (one implementation, no photo-only copy).
- **The post frame crops (`object-fit: cover`) and tapping opens the full photo.**
  A fixed `4/5` stage (capped `62vh`) keeps a feed of mixed phone photos tidy, so the
  uncropped view must stay one tap away: `onFeedClick` short-circuits
  `.nv-card-photo` to `openMediaViewer(img.src, 'image')` BEFORE the reel
  play/pause logic, and `bindCarousel`'s tap-pager stands down on a post
  (`if (car.closest('.nv-card-photo')) return`) so the carousel doesn't scroll under
  the open viewer. Multi-photo posts keep the snap carousel + dots + `1/N` counter.
  The intersection observer still skips `attachVideoTime`/`tryPlay` for
  `.nv-card-photo`, and the card carries NO playback chrome (no `.nv-progress`, no
  `<video>`); `#nexaMomentsRoot .nv-sound` is hidden (the button is a SIBLING of the
  feed, so the rule keys off the host, not the feed).
- **The two Home sub-pages are MUTUALLY EXCLUSIVE (do NOT regress).**
  `#homeMomentsPage` and `#homeVideosPage` are SIBLINGS inside `#tabPaneStories`, so
  any `open` class left on the other one splits the pane height between them. They
  used to open independently, so once a user had visited Videos the Moments page kept
  only HALF the pane (379px of 757px) — a post could never fill the screen and the
  feed looked clipped/broken. `closeSiblingHomeSubPage(keepId)` (app-main.js, next to
  the Home sub-page openers) removes `open` from the other page and is called by BOTH
  `openHomeVideos()` and `openHomeMoments()`. Keep the helper call as the FIRST
  statement after the mode assignments: `tests/videos-layout.test.js` asserts
  `syncVideosNavClearance(true)` appears within 400 chars of `function
  openHomeVideos()`, so the body must stay compact.
- **Browser regression test:** `node tests/moments-layout.browser.test.js` (needs a
  static server on :12000) drives the real module against a stubbed Firestore and
  measures the rendered geometry — header above the picture, actions below it, the
  picture on-screen, no snapping, posts stacked below each other and shorter than the
  feed, the picture actually decoding (`naturalWidth > 0`) and occupying the stage,
  captions/author handles/carousel counts/like counts present, only ONE Home sub-page
  open, and text contrast on the card surface. It also re-measures the Videos reel to
  prove it is still a full-screen snapping reel. 40 checks. `THEME=` (light) and
  `THEME=nexa` (dark) x `VW=360|420|1280`.
- **Fixtures must be inline decodable PNGs, never remote URLs.** The suite used
  `https://picsum.photos/...`, which the sandbox 302s to nothing — every image probe
  passed vacuously on an unloaded `<img>`. Use a `data:image/png;base64,...` constant
  so `naturalWidth`/paint assertions mean something.
- **Profile:** a `moments` tab (`#nxPtabMoments` → `nexaLoadMomentsGrid`), the Videos
  tab filters `kind !== 'photo'`, and a photo tile skips `nexaCloudThumb()` (a
  video-only transform). `nexaWatchVideo()` routes a photo tap to the Moments feed
  via `openFocus(id, {kind:'photo', hostId:'nexaMomentsRoot'})`.
- **Rules:** `videos` create accepts EITHER `videoUrl` OR a non-empty `images` list
  capped at 6, and validates `kind in ['video','photo']`.
- `tests/moments.test.js` (53 assertions) locks in all of the above.

## Group/Channel info panel entrance = cross-fade ONLY (do NOT regress)
- `#groupInfoModal` / `#channelInfoModal` (shared `.comm-modal-card`) animate with
  `@keyframes commModalFade` — **opacity only, no transform**. It used to pair the
  fade with a `translateY(8px)` slide (`commModalPop`). Frame-by-frame measurement
  showed that slide was the ONLY moving part (card top/left/width/height spans were
  already exactly 0 thanks to the locked height), and an 8px vertical hop on open
  reads on a phone as the panel "shaking once" before it settles. The 1:1 Chat Info
  drawer (`.info-panel`, `right: -400px → 0` transition) feels right because nothing
  but opacity/position changes smoothly, so the group/channel card now matches.
  Do NOT reintroduce a transform in that keyframes block.
- `.comm-modal-overlay.active` also runs `commModalFade`, so the backdrop fades in
  WITH the card. It previously snapped to full opacity in one frame while the card
  slid — a one-frame flash that compounded the shake.
- Guarded by `tests/community-nav-stability.test.js` section 5b, which now asserts
  "does not translate" / "does not scale" / "old pop keyframes are gone" plus the
  backdrop cross-fade.
- The same card class backs Create Group / Add Members / Invite modals, so they all
  inherit the fade.

## Notification importance tiers — CONFIRMED working end-to-end
- `nexa-notif-tier.js` is the single classifier shared by the page AND the service
  worker (`importScripts('/nexa-notif-tier.js')`), so the two can never disagree.
  Tiers: **high** (message, group message, @mention, @all, connection request) →
  always pushes; **normal** (reaction, comment, story reply, group added, story) →
  pushes per preference; **low** (view, follow, channel broadcast) → **history only,
  never an OS notification** (`DEFAULTS = {high:true, normal:true, low:false}`).
- **History is written FIRST and independently of the tier** (`nexaLogPush` runs
  before the `showOs` branch). Gating history on the tier would turn a low-priority
  event into no event at all — the whole point is that ambient activity waits in
  Notification History.
- Calls bypass tiers entirely (`isCall` always rings, always `requireInteraction`,
  never auto-dismissed, never logged to history).
- `tests/notification-sw-tiers.test.js` executes the REAL `push` handler out of
  `firebase-messaging-sw.js` in a stubbed SW global (fake `caches` serving the tier
  prefs + a fake IndexedDB recording history rows) and asserts 9 behaviours:
  follow → no buzz but history; DM → buzz + history; @mention → buzz; low forced on
  → buzz; call rings with everything off; channel post → no buzz but history.
  Note for future harnesses: the listener hands its work to `event.waitUntil()`, so
  a test MUST capture and await that promise or every assertion runs too early.

## Around You (`nexa-around-core.js` / `nexa-around.js` / `nexa-around.css`)
- **Location only. There is NO place/city picker** — `navigator.geolocation` is the
  single source, and the flow is grant-or-off. The old manual `AREA_LIST` city table
  was deleted at the owner's request; do NOT reintroduce one (tests/around-wiring
  asserts no `pickArea`/`AREA_LIST`/city names survive).
- **The Settings off switch is in the Settings ROOT list** (`#aroundToggleRow` ->
  `toggleAroundYou()` -> `NexaAround.setEnabled()`), directly under the profile
  card — NOT inside the Privacy & Security sub-page. It was originally in Privacy,
  where it sat at y≈548 on a 360x640 phone (below the fold inside the sub-page
  scroller), so the owner could not find it. Root list = y≈215, visible on open.
  `syncAroundSettingsRow()` mirrors the module's real state onto the switch. It
  runs at boot (after `checkAppUpdate()`), on toggle, and after `turnOff()`.
- **The Home tile (`#homeAroundSection`) is ALWAYS visible, never hidden.** An
  earlier version hid it while the feature was off "so the user isn't nudged" —
  but the feature is OFF BY DEFAULT, so the entry point was invisible from the
  very first load and the whole feature was undiscoverable. The tile is how you
  find it; the off-state explanation lives inside the panel.
- **Turning it off forgets the area** (`areaCell`/`areaAt`/`areaUntil` set to null,
  local cell cleared) so re-enabling starts from a fresh fix.
- **PRIVACY: a coordinate never leaves the device.** Only `areaCell` (a ~1.1km grid
  key, `CELL_DEG = 0.01`) is written, to `presence/{uid}.areaUntil` +
  `users/{uid}.areaCell|areaAt` — the owner's own docs, so NO rules change is
  needed. The `publish()` write deliberately omits `lastSeen`/`online`/`status`
  (heartbeat-owned). Distance is cell-centre to cell-centre.
- **Window is 8h** (`VISIBLE_MS`), not 24h; presence doc wins over the users doc
  when both exist so going off applies on the next poll.
- **QUOTA: zero extra reads.** `peopleNear()` takes `users`/`presence` as
  ARGUMENTS (it cannot fetch), and the UI repaints from
  `NexaAround.onPresenceTick()` which is called from the shared presence snapshot
  handler. No listener, no `setInterval`, no second query. Don't add any.
- **Layout contract (v1 failed here):** `.connect-view.active` is `display:block`,
  which kills a flex height chain — `#aroundView` (id) overrides it back to a flex
  column, `#nexaAroundRoot` grows, `.ar-wrap` is `height:100%`, `.ar-body` is the
  ONLY scroller. The radar is `aspect-ratio:1/1` + `max-width` (340px phone /
  `min(100%, calc(100vh - 260px))` desktop), never a fixed pixel box.
- **Responsive:** `<900px` one column (radar then list); `>=900px` two panes
  (`grid-template-columns: minmax(0,1fr) minmax(260px,340px)`). Radar has its own
  `max-height:480px landscape` cap.
- **Bubble placement is seeded on 3 rings then RELAXED** (pairwise separation to
  `MIN_GAP`). Rings alone are NOT enough: adjacent rings are ~7% apart while a
  bubble is ~19% wide, so a crowded radar visibly overlapped. Verified 17% minimum
  centre separation up to 20 people. Capacity must use `RADIUS_SCALE` — omitting it
  packed 5 people onto a ring that fits 2.
- **Tests:** `tests/around-entry.test.js` (real dashboard markup + real CSS in
  Chromium: are the Home tile and the Settings row actually VISIBLE and above the
  fold, 43), `tests/around.test.js` (geometry/privacy/quota, 44),
  `tests/around-wiring.test.js` (no picker, Settings switch, quota, 50),
  `tests/around-layout.test.js` (CSS cascade at 8 viewport sizes, 97),
  `tests/around-browser.test.js` (REAL Chromium box measurements at 8 sizes, 98 —
  this is the suite that would have caught the v1 collapse). The browser suite
  needs `playwright` + chromium and skips cleanly when absent.
- **Test-authoring gotchas:** build the Playwright page by CONCATENATION, never a
  template literal (the inlined CSS/JS contains backticks and `${}`), and load the
  modules via `data:text/javascript` `<script src>` because `nexa-around.js`
  contains the literal `</script>` inside a string.

## Around You: location permission (browser AND Android APK)
- **Three independent things must be true for the prompt to appear, and each one
  alone breaks it silently.** In a WebView: (1) the manifest declares
  `ACCESS_COARSE_LOCATION` + `ACCESS_FINE_LOCATION`; (2) `settings.setGeolocationEnabled(true)`
  (a WebView DEFAULTS TO DISABLED and then rejects the request instantly with no
  dialog); (3) `NexaWebChromeClient.onGeolocationPermissionsShowPrompt` is
  overridden. (3) is the subtle one — the DEFAULT implementation invokes the
  callback with `false` ("denied") straight away, so `navigator.geolocation`
  fails even when the app already holds the permission. A WebView also never
  raises the OS dialog by itself, so the override must call
  `ActivityCompat.requestPermissions` and HOLD the callback until the result
  arrives. Leaving the callback unanswered leaves the page's request pending
  forever. This is why Around You worked in a browser but never asked in the APK.
- **Approximate location counts as GRANTED.** Android 12+ offers "approximate",
  which denies FINE and grants COARSE. Checking `grantResults[0]` alone reads
  that grant as a denial. Around You only publishes a ~1km cell, so approximate
  is exactly what it needs — scan the whole `grantResults` array for any
  `PERMISSION_GRANTED`.
- **`isSecureContext` must be checked as a BOOLEAN, not truthiness.** The
  property is missing on older browsers that DO support geolocation, so
  `!window.isSecureContext` marked them "insecure" and blocked the feature.
  Only a definite `=== false` counts; when unknown, let the API call decide.
- **`turnOn()` does NOT set `enabled` — only a successful fix does.** It used to
  flip the flag immediately, so a denied/blocked request still left the Settings
  row reading "On — connections near you can see your rough area", which was a
  lie (nothing was published). `locate()`'s success path sets `enabled`, writes
  `KEY_ENABLED`, publishes, and calls `syncAroundSettingsRow()`; every failure
  path clears it again.
- **`bodyHtml()` checks STATUS before `!state.enabled`.** A failed request leaves
  `enabled === false`, so testing `enabled` first swallowed every error state and
  showed the generic "Turn on Around You" hero — no explanation, no way out.
  Order: asking → insecure → denied → unavailable → error → off → panel.
- **Two different "denied" cases, two different fixes.** Dismissed-once: retry
  works, so lead with "Try again". Permanently blocked (`permanentlyDenied` via
  the Permissions API, or a native shell): only settings can undo it. In the APK
  Android will NOT re-show a denied dialog from code, so the bridge exposes
  `openAppSettings()` (→ `ACTION_APPLICATION_DETAILS_SETTINGS`) and the panel
  shows an "Open settings" button. `hasLocationPermissionNow()` exposes the
  current grant state.
- **Timeout gets ONE silent retry** with a longer budget before an error is
  shown — indoor/GPS-poor devices routinely exceed the first 12s window.
- **`toggleAroundYou()` opens the panel when enabling.** The switch is on the
  Settings root, so a silent failure would just snap back with no explanation;
  the panel renders the reason and the recovery button.
- **Native changes ship as `android-geolocation.patch`** (repo root, applied to
  `SFWebSolution/nexa-andriod`). Version 1.10.0 / code 15. The APK must be
  rebuilt and installed for this to take effect — a web deploy alone changes
  nothing on the device.
- **Test gotchas (both cost real debugging time):** `navigator.geolocation` and
  `navigator.permissions` are PROTOTYPE GETTERS, so assigning a stub to them is
  silently ignored — use `Object.defineProperty`. And a Playwright page built
  with `setContent`/`about:blank` is NOT a secure context and has no
  `localStorage`, so geolocation is undefined there; serve a real
  `http://127.0.0.1` origin (loopback counts as secure). `around-browser` and
  `around-layout` were both passing for the wrong reason until this was fixed.
- `tests/around-permission.test.js` covers granted / dismissed / blocked /
  timeout-then-recover / hard-timeout / unavailable / no-API / insecure / native
  (59 assertions). `tests/native-geolocation.test.js` (in the android repo) pins
  the manifest, the WebSettings flag, the prompt override, the approximate-grant
  rule and the recovery bridge.

## Unread badge on the app ICON (`nexa-unread-icon.js`)
- **Unread counts existed everywhere INSIDE the app** (chat rows, the Chats nav
  button, the desktop rail, archived row) but nothing ever badged the app ICON,
  so a backgrounded tab or a closed PWA/APK gave no signal at all. That is the
  one place every other messenger puts the number.
- **Three surfaces, driven from ONE function** (`nexaUpdateAppIconBadge(total)`),
  because no single one covers every environment:
  1. `document.title` prefix `(3) ` — works EVERYWHERE, including the Android
     WebView (which has no favicon to paint and no Badging API). Universal
     fallback.
  2. favicon canvas pip — the browser tab icon. SKIPPED under
     `html.nexa-native`/`NexaMobileNative` UA, where there is no visible tab.
  3. `navigator.setAppBadge` / `clearAppBadge` — the installed-PWA icon. Feature
     detected; a silent no-op elsewhere.
- **Called from `updateTotalUnreadBadge()`**, guarded with
  `typeof window.nexaUpdateAppIconBadge === "function"`. That function is the
  single aggregation point every count-changing path already calls, so the icon
  can never disagree with the in-app Chats badge. Do NOT call the icon badge
  from a second place or the two can drift.
- **The base title is captured ONCE** (`BASE_TITLE`). Reading `document.title`
  each time would stack prefixes — `(2) (2) (2) Nexa…` — because each update
  would read the string it just wrote.
- **Zero restores the ORIGINAL icon and the bare title**; it does not just hide
  a dot. The pip is a corner overlay on a copy of the real artwork, so the tab
  never looks like a different app.
- **`img.crossOrigin = 'anonymous'` is set unconditionally** so a hosted icon
  cannot taint the canvas and throw on `toDataURL()`. Every failure path (no
  canvas, tainted, icon 404) is swallowed — the title prefix always works.
- **Never clear the badge on `visibilitychange`/`blur`.** An icon badge exists
  precisely to survive being backgrounded; only an explicit count of 0 clears
  it. There IS a `focus` handler, but it only RE-asserts the app badge (some
  browsers drop it when the window is hidden).
- **`CACHE_NAME` must be bumped when adding the file** (`nexa-v36-unread-icon`),
  and `/nexa-unread-icon.js` added to `ASSETS_TO_CACHE` — `activate()` only
  purges caches whose name differs, so an unbumped name keeps serving the old
  first-party files on existing devices.
- **The sidebar logo pip (`.nx-brand-unread` / `#nxBrandUnread`) is the ONLY
  unread surface that works in the APK.** The Android shell sets
  `windowNoTitle: true` (see `themes.xml`) and a WebView has no tab strip, so
  the favicon pip and the `(3)` title prefix - both correct in a browser - are
  literally invisible inside the app. When the owner says "the unread icon
  isn't working", check WHICH surface they are looking at before touching the
  module; the browser surfaces were verified working with the real CSP in
  place, and the gap was the in-app one.
  It is painted by `paintBrandMark(total)` from `updateTotalUnreadBadge()`, is
  `display:none` at zero, caps at `99+`, and is null-safe so an early call
  before the DOM exists cannot throw.
  Measure it AFTER the `nxBrandUnreadPop` entrance animation settles - sampling
  immediately reports 7x7 (17px x the 0.4 start scale), which looks like a
  broken width but is just mid-animation.
- `tests/unread-icon.browser.test.js` (38 assertions) decodes the painted
  canvas and asserts the pip pixels are actually present — asserting "the href
  changed" would pass even if the pip were drawn off-canvas. Two harness traps
  it had to fix, both worth remembering:
  - **Wait for the href to CHANGE, not merely to be a `data:` URL.** After any
    earlier paint a data URL is already present, so polling for "is a data URL"
    silently returns the STALE icon.
  - **`userAgent` is a `newContext()` option, not a page method.** Calling
    `page.setUserAgent()` throws, and a `try/catch` around it hides the error
    while leaving the default UA in place — so the native guard is never
    exercised. Assert `navigator.userAgent` really took effect.
  - Also: use NON-RED artwork in the fixture. A red pip over red artwork makes
    "pip present" and "artwork preserved" indistinguishable.
## Launcher (home-screen) icon badge — REMOVED (do NOT re-add)
- **The launcher badge was REMOVED at the owner's request.** It was attempted
  twice and could not be made reliable across vendor launchers, so it is gone:
  `nexa-unread-icon.js`, `android-unread-badge.patch`, the
  `nexaUpdateAppIconBadge` call site, the `#testBadgeRow` Settings row, and the
  native `bumpUnread` / `applyLauncherBadge` / `testBadge` bridge.
  `tests/invite-links.test.js` now asserts they stay gone.
- **Why it was abandoned (useful if this is ever revisited):** the badge is
  drawn by the LAUNCHER, not the app, and launchers disagree. AOSP-style
  launchers read `NotificationCompat.Builder#setNumber` + a channel created
  with `setShowBadge(true)`. **Vivo/iQOO ignore both** and read a private
  content provider (`content://com.vivo.notification.request.content.provider`,
  `setAppBadge`); Xiaomi/Oppo/Huawei each differ again. Verified on a real Vivo
  device: the notification arrived, the channel allowed badging, and the icon
  still showed nothing. Doing this properly means per-vendor code plus
  per-vendor testing on real hardware.
- **Do NOT re-add it without a device matrix to test on.** Shipping untestable
  vendor-specific code produced three failed releases in a row (1.11.0 compile
  error, 1.11.1 create-only channel guard, 1.11.2 Vivo provider that could not
  be verified on a phone). Unread counts INSIDE the app (chat rows, Chats nav,
  desktop rail) are unaffected and remain the supported surface.
- If it ever returns: `NotificationCompat.Builder` has NO `setShowBadge(boolean)`
  — it is channel-only, and calling it is a hard compile error that fails the
  whole Gradle build (so no APK is published at all). A `javalang` parse cannot
  catch a missing method; only a real compile or `javap` against the actual
  artifact can.


## Guest preview page (`preview.html` / `.css` / `.js`) — do NOT wire it into the auth gate
- `preview.html` is a self-contained, account-free "look around" shell: sidebar,
  Home/Chats/Connect/Community/Settings panes, a videos feed, and stories. It
  loads NO Firebase SDK — everything is static sample data in `preview.js`.
- **`dashboard.html` still redirects signed-out users to `login.html`.** Do NOT
  point that redirect at `preview.html`: AGENTS.md and
  `tests/moments-layout.browser.test.js` both rely on the login bounce, and a
  signed-out visitor hitting the dashboard is usually mid-deep-link (they want
  to sign in and land where they were going). The preview is an OPTIONAL entry
  point, reached from the landing hero and from a quiet link on the login page —
  not something a visitor is forced through.
- Entry points: `index.html` hero primary CTA ("Take a look around", with
  "Create free account" beside it) and `login.html`'s `.auth-preview-link`
  (dashed, full-width, below the sign-up line and above the legal footer).
  The hero carries exactly TWO buttons — a third ("Sign in") wrapped onto its
  own line at 1440px, and sign-in is already in the header nav and further down
  the page.
- Guest actions are gated by `nxGuest()` in `preview.js`, which opens a prompt
  ("Keep looking around" / Log in / Create free account) instead of performing
  the action. The composer is read-only.
- The guest banner is IN FLOW above the composer (chat column), never
  `position:fixed` — fixed put it over the composer and made the input
  untappable.
- The videos feed is a full-window sub-page (`body[data-videos]`), a SIBLING of
  `.sidebar`/`.chat` inside `.app`; `nxOpenVideos()`/`nxCloseVideos()` drive it.
  Keeping it inside `.sidebar` trapped it at the sidebar's width. The stage is
  capped on phones with `max-height: calc(100dvh - 150px)` so it is not clipped.
- The reel is `preview/preview-reel.mp4` (~1MB). It is the repo's only tracked
  video; the service worker caches the page/CSS/JS but NOT the mp4 (too big for
  the precache list).
- `preview.html`, `preview.css`, `preview.js` are in the SW `ASSETS_TO_CACHE`
  (CACHE_NAME `nexa-v38-no-around`).
- Covered by `tests/preview.test.js` (41 checks: panes, tabs, video playback,
  guest gating, no Firebase SDK loaded, banner links, phone overflow).
