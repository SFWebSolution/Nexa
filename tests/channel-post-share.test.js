/**
 * Headless regression tests for channel-post sharing.
 *
 * A shared channel post must arrive as a POST preview (its own words, its
 * media), not as a "follow this channel" invite — and the link must deep-link
 * back to that exact post even when it has aged out of the 40-post window.
 *
 * The real shipped functions are extracted from app-main.js and evaluated, so a
 * regression in the actual code fails here.
 * Run: node tests/channel-post-share.test.js
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..");
const read = f => fs.readFileSync(path.join(ROOT, f), "utf8");

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log("  \u2713 " + name); }
  else { fail++; console.log("  \u2717 " + name + (extra ? "  -> " + extra : "")); }
}
function eq(name, actual, expected) {
  ok(name, actual === expected, "got " + JSON.stringify(actual) + ", want " + JSON.stringify(expected));
}

function extractFn(src, name) {
  const re = new RegExp("(?:async\\s+)?function\\s+" + name + "\\s*\\(");
  const m = re.exec(src);
  if (!m) throw new Error("function not found: " + name);
  let i = src.indexOf("{", m.index + m[0].length - 1);
  let depth = 0;
  for (let j = i; j < src.length; j++) {
    const c = src[j];
    if (c === "{") depth++;
    else if (c === "}") { depth--; if (depth === 0) return src.slice(m.index, j + 1); }
  }
  throw new Error("unbalanced braces for " + name);
}

function run(code, sandbox) {
  return vm.runInNewContext(code, Object.assign({
    console, URLSearchParams, decodeURIComponent, encodeURIComponent, Math, Date, JSON, URL,
  }, sandbox));
}

const appJs = read("app-main.js");
const css = read("dashboard.css");

console.log("\n1) share URL builds the post page, not the channel invite");
{
  const sandbox = {
    NEXA_SHARE_ORIGIN: "https://nexa-backend-e6pq.onrender.com",
    NEXA_STATIC_ORIGIN: "https://nexa-qydr.onrender.com",
    encodeURIComponent,
  };
  const src = extractFn(appJs, "nexaSharePageUrl") + "\n" +
              extractFn(appJs, "channelPostShareToken") + "\n" +
              extractFn(appJs, "channelPostShareUrl") + "\n;channelPostShareUrl;";
  const fn = run(src, sandbox);
  eq("post share url is /s/post/<channelId>_<postId>",
     fn("chan1", "post1"),
     "https://nexa-backend-e6pq.onrender.com/s/post/chan1_post1");
  ok("the token joins the two ids with an underscore", fn("a", "b").endsWith("/s/post/a_b"));
  eq("a missing channel yields no url", fn("", "post1"), "");
  eq("a missing post yields no url", fn("chan1", ""), "");
  eq("both missing yields no url", fn(null, null), "");
}

console.log("\n2) the token rule matches what the backend splits on");
{
  // Firestore auto-ids are [A-Za-z0-9]{20}; the FIRST underscore is therefore
  // always the separator. The backend resolver splits on indexOf("_").
  const src = extractFn(appJs, "channelPostShareToken") + "\n" +
              extractFn(appJs, "parseChannelPostToken") + "\n;parseChannelPostToken;";
  const fn = run(src, {});
  const tok = "abcdefghij0123456789_klmnopqrst0123456789";
  const p = fn(tok);
  ok("a real auto-id pair parses", !!p, JSON.stringify(p));
  eq("channel id round-trips", p.channelId, "abcdefghij0123456789");
  eq("post id round-trips", p.postId, "klmnopqrst0123456789");
  eq("no separator is rejected", fn("abcdef"), null);
  eq("a leading separator is rejected", fn("_post"), null);
  eq("a trailing separator is rejected", fn("chan_"), null);
  eq("path traversal is rejected", fn("chan_../x"), null);
  eq("an empty token is rejected", fn(""), null);
  eq("null is rejected", fn(null), null);
}

console.log("\n3) share snippet describes the post kind");
{
  const src = extractFn(appJs, "channelPostShareSnippet") + "\n;channelPostShareSnippet;";
  const fn = run(src, {});
  eq("text post uses its own words", fn({ text: "Hello world" }), "Hello world");
  eq("poll uses the question", fn({ type: "poll", pollQuestion: "Which?", text: "📊 Poll: Which?" }), "📊 Which?");
  eq("photo post", fn({ image: "u" }), "📷 Photo");
  eq("video post", fn({ video: "u" }), "🎥 Video");
  eq("voice post", fn({ audio: "u" }), "🎤 Voice note");
  eq("file post names the file", fn({ fileUrl: "u", fileName: "brief.pdf" }), "📎 brief.pdf");
  eq("file post without a name", fn({ fileUrl: "u" }), "📎 Document");
  eq("an empty post still describes itself", fn({}), "Channel post");
  eq("null is safe", fn(null), "");
}

console.log("\n4) shareChannelPost no longer shares the channel invite");
{
  const fn = extractFn(appJs, "shareChannelPost");
  ok("it builds a post url", /channelPostShareUrl\(/.test(fn), fn.slice(0, 200));
  ok("it does not call the invite-link helper first",
     fn.indexOf("getOrCreateChannelInviteLink") === -1 ||
     fn.indexOf("channelPostShareUrl") < fn.indexOf("getOrCreateChannelInviteLink"),
     "invite link must only be the fallback");
  ok("the invite link survives only as a fallback", /if \(!url\)[\s\S]*getOrCreateChannelInviteLink/.test(fn));
  ok("it shares the post snippet, not the channel name alone", /channelPostShareSnippet/.test(fn));
  ok("it falls back to the cached post when the card is not on screen",
     /_nexaChannelPostsCache/.test(fn));
}

console.log("\n5) ?post= deep link");
{
  const fn = extractFn(appJs, "checkChannelPostUrlParam");
  ok("it reads the post param", /params\.get\('post'\)/.test(fn));
  ok("it strips the param so a refresh does not re-open", /replaceState/.test(fn));
  ok("it opens the channel feed", /selectChannelFeed\(/.test(fn));
  ok("it switches to the Community tab first", /switchTab\('community'\)/.test(fn));
  ok("it respects a private channel", /isPublic === false/.test(fn));
  ok("it falls back to a direct post fetch", /collection\('posts'\)\.doc\(parsed\.postId\)\.get\(\)/.test(fn));
  ok("it pins an out-of-window post", /pinChannelPost\(/.test(fn));
  ok("it flashes the located post", /flashMsgEl\(/.test(fn));
  ok("it marks the post as the shared one", /channel-post-shared/.test(fn));
  ok("it is wired into boot", /checkChannelPostUrlParam\(\);/.test(appJs));
  ok("a malformed token is rejected before any read", /if \(!parsed\) return;/.test(fn));
}

console.log("\n6) pinned post stays out of the way");
{
  const pin = extractFn(appJs, "pinChannelPost");
  ok("pinChannelPost stores the post", /_nexaPinnedPost/.test(pin));
  const clear = extractFn(appJs, "clearPinnedChannelPost");
  ok("clearPinnedChannelPost drops the pin", /_nexaPinnedPost = null/.test(clear));
  ok("clearing filters the pinned copy out of the list", /_pinned/.test(clear));

  // The feed listener must inject the pin, otherwise a deep link to an older
  // post renders a channel with no such post in it.
  const loader = extractFn(appJs, "loadChannelPosts");
  ok("the posts listener injects the pinned post", /_nexaPinnedPost/.test(loader));
  ok("the cache paint injects the pinned post too", /paintPosts/.test(loader) && /_pinned: true/.test(loader));

  // A pinned post must not be re-counted as a view on every re-render.
  ok("pinned posts skip the view impression", /if \(!post\._pinned\) recordPostView\(post\)/.test(appJs));

  // Switching channel must not carry a pin across.
  const sel = extractFn(appJs, "selectChannelFeed");
  ok("selectChannelFeed clears the pin", /_nexaPinnedPost = null/.test(sel));

  // The instant-open cache must never hold a pinned copy: it is injected per
  // deep link, so caching it resurrects the banner on an unrelated later open.
  const render = extractFn(appJs, "renderChannelPostsList");
  ok("the pinned copy is stripped before caching",
     /const cacheable = \(posts \|\| \[\]\)\.filter\(p => p && !p\._pinned\)/.test(render),
     "cache write must filter _pinned");
  ok("the stripped list is what gets cached",
     /saveCommMsgCache\('channel', selectedChannel\.id, cacheable\)/.test(render));
  ok("a pinned-only list clears rather than caches",
     /if \(cacheable\.length\) saveCommMsgCache[\s\S]*?else clearCommMsgCache/.test(render));
}

console.log("\n7) pinned banner UI");
{
  ok("the banner explains itself", /Showing the shared post/.test(appJs));
  ok("the banner offers a way back", /clearPinnedChannelPost\(\)/.test(appJs));
  ok("banner styling exists", /\.channel-pinned-note\s*\{/.test(css));
  ok("the shared post is highlighted", /\.channel-post-card\.channel-post-shared\s*\{/.test(css));
  ok("the highlight uses the cyan accent", /\.channel-post-card\.channel-post-shared\s*\{[^}]*--cyan/.test(css));
  ok("the banner button is styled", /\.channel-pinned-note button\s*\{/.test(css));
}

console.log("\n8) markup + CRLF integrity");
{
  ok("app-main.js keeps CRLF line endings", /\r\n/.test(appJs));
  ok("dashboard.css keeps CRLF line endings", /\r\n/.test(css));
  // Guard the brace balance of the CSS zone we touched (comments may hold
  // unbalanced parens, so braces are the validity gate).
  const opens = (css.match(/\{/g) || []).length;
  const closes = (css.match(/\}/g) || []).length;
  eq("dashboard.css braces balance", opens, closes);
  ok("the post id the deep link looks for is the rendered id",
     /id="post_\$\{post\.id\}"/.test(appJs));
}

console.log("\n" + (fail === 0 ? "\u2713 PASSED" : "\u2717 FAILED") +
            " \u2014 " + pass + " passed, " + fail + " failed");
process.exit(fail === 0 ? 0 : 1);
