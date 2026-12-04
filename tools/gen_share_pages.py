#!/usr/bin/env python3
"""Generate profile.html / channel.html / group.html / video.html.

Each is the same shell with a different kind baked in. They are deliberately
STATIC and carry NO og: tags: a static host cannot serve per-entity tags, so
the backend answers crawlers on these same URLs (see share-pages.js).
"""
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

KINDS = [
    ("profile", "Profile", "Open profile"),
    ("channel", "Channel", "Open channel"),
    ("group", "Group", "Open group"),
    ("video", "Video", "Watch video"),
]

TEMPLATE = """<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="referrer" content="strict-origin-when-cross-origin">
<title>{label} \u00b7 Nexa</title>
<!-- No og: tags here on purpose. A static file cannot describe every {kind},
     so the backend injects the per-entity tags for crawlers on this same URL
     (share-pages.js). Do NOT add generic og: tags: they would override the
     real card and every {kind} link would preview identically. -->
<link rel="icon" type="image/png" sizes="32x32" href="/icon-192.png">
<style>
  *{{margin:0;padding:0;box-sizing:border-box}}
  body{{min-height:100vh;display:flex;align-items:center;justify-content:center;
       background:radial-gradient(1000px 500px at 50% -10%,#13203a,#05080f 60%);
       font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;
       color:#fff;padding:24px 18px}}
  .c{{width:100%;max-width:420px;text-align:center;
     background:rgba(16,24,38,.86);border:1px solid rgba(120,150,200,.22);
     border-radius:24px;padding:30px 26px;box-shadow:0 24px 70px -20px #000}}
  .k{{font-size:11.5px;letter-spacing:2px;text-transform:uppercase;color:#6f8ab5;font-weight:700}}
  .n{{font-size:23px;font-weight:800;margin:8px 0 6px;line-height:1.25}}
  .s{{font-size:14px;color:#9fb0c8;line-height:1.5;margin-bottom:20px}}
  .b{{display:block;width:100%;padding:14px;border-radius:14px;border:none;cursor:pointer;
     background:linear-gradient(135deg,#1d6bf3,#0b4fd0);color:#fff;font-size:15.5px;
     font-weight:700;text-decoration:none;margin-bottom:10px}}
  .g{{display:block;width:100%;padding:13px;border-radius:14px;
     background:transparent;border:1px solid rgba(120,150,200,.28);color:#c9d8ee;
     font-size:14.5px;font-weight:600;text-decoration:none}}
  .h{{font-size:12px;color:#6f8ab5;margin-top:14px;line-height:1.5}}
  .spin{{width:34px;height:34px;margin:0 auto 14px;border-radius:50%;
     border:3px solid rgba(120,150,200,.25);border-top-color:#1d6bf3;
     animation:sp .8s linear infinite}}
  @keyframes sp{{to{{transform:rotate(360deg)}}}}
  @media (prefers-reduced-motion: reduce){{.spin{{animation:none}}}}
</style>
</head>
<body>
<div class="c">
  <div class="spin" id="spin"></div>
  <div class="k">{label} on Nexa</div>
  <div class="n" id="title">Opening\u2026</div>
  <div class="s" id="sub">Loading this {kind}\u2026</div>
  <a class="b" id="openBtn" href="#" style="display:none;">{cta}</a>
  <a class="g" id="siteBtn" href="dashboard.html" style="display:none;">Go to Nexa</a>
  <div class="h" id="hint" style="display:none;">Opens the Nexa app if you have it \u2014 otherwise continues in your browser.</div>
</div>
<script>
(function () {{
  var KIND = "{kind}";
  var id = new URLSearchParams(location.search).get("id") || "";

  function isNativeApp() {{ try {{ return /NexaMobileNative/i.test(navigator.userAgent || ""); }} catch (e) {{ return false; }} }}
  function isAndroid() {{ try {{ return /Android/i.test(navigator.userAgent || ""); }} catch (e) {{ return false; }} }}

  // The app's own route for this entity. The dashboard performs the real join
  // or open once it loads, so this is the destination for the app and browser.
  function appTarget() {{
    if (!id) return "dashboard.html";
    if (KIND === "profile") return "dashboard.html?profile=" + encodeURIComponent(id);
    if (KIND === "channel") return "dashboard.html?joinChannel=" + encodeURIComponent(id);
    if (KIND === "group") return "dashboard.html?joinGroup=" + encodeURIComponent(id);
    if (KIND === "video") return "watch.html?v=" + encodeURIComponent(id);
    return "dashboard.html";
  }}

  function absolute(href) {{
    try {{ return new URL(href, location.href).href; }} catch (e) {{ return href; }}
  }}

  // Android intent:// \u2014 hands the URL to the installed package. When the app is
  // absent Android follows browser_fallback_url instead of stranding the user.
  function androidIntentUrl(fallbackHref) {{
    var u = new URL(appTarget(), location.href);
    var fb = encodeURIComponent(absolute(fallbackHref));
    return "intent://" + location.host + u.pathname + u.search +
           "#Intent;scheme=https;package=com.nexa.messenger;S.browser_fallback_url=" + fb + ";end";
  }}

  function nexaSchemeUrl() {{
    var u = new URL(appTarget(), location.href);
    return "nexa://" + location.host + u.pathname + u.search;
  }}

  // Success is detected by the page being hidden (another app took over), not
  // by a bare timer: a frozen background timer can fire while the app is
  // foregrounded and pull the user back out.
  var busy = false;
  function attempt(url, onFail, delay) {{
    if (busy) return;
    busy = true;
    var done = false;
    var timer = null;
    function cleanup() {{
      document.removeEventListener("visibilitychange", onHide);
      if (timer) clearTimeout(timer);
    }}
    function finish() {{
      if (done) return;
      done = true;
      busy = false;
      cleanup();
      if (onFail) onFail();
    }}
    function onHide() {{
      if (document.visibilityState !== "hidden") return;
      done = true;
      busy = false;
      cleanup();
    }}
    document.addEventListener("visibilitychange", onHide);
    timer = setTimeout(finish, delay || 1400);
    try {{ window.location.href = url; }} catch (e) {{ finish(); }}
  }}

  function openAppOrFallback() {{
    var target = absolute(appTarget());
    var fallback = function () {{ window.location.href = target; }};
    if (isAndroid()) {{
      attempt(androidIntentUrl(target), function () {{ attempt(nexaSchemeUrl(), fallback, 900); }}, 1400);
    }} else {{
      attempt(nexaSchemeUrl(), fallback, 900);
    }}
  }}

  if (!id) {{
    document.getElementById("spin").style.display = "none";
    document.getElementById("title").textContent = "Nothing to open";
    document.getElementById("sub").textContent = "This link is missing its id.";
    document.getElementById("siteBtn").style.display = "block";
    return;
  }}

  // Inside the app's WebView we are already in the app: continue, no hand-off.
  if (isNativeApp()) {{
    location.replace(appTarget());
    return;
  }}

  var btn = document.getElementById("openBtn");
  btn.textContent = "{cta}";
  btn.href = absolute(appTarget());
  btn.style.display = "block";
  document.getElementById("siteBtn").style.display = "block";
  document.getElementById("hint").style.display = "block";
  document.getElementById("spin").style.display = "none";
  document.getElementById("title").textContent = "{label} on Nexa";
  document.getElementById("sub").textContent = "Tap below to open it in Nexa.";

  btn.addEventListener("click", function (ev) {{
    ev.preventDefault();
    openAppOrFallback();
  }});
}})();
</script>
</body>
</html>
"""

for kind, label, cta in KINDS:
    html = TEMPLATE.format(kind=kind, label=label, cta=cta)
    path = os.path.join(ROOT, kind + ".html")
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(html)
    print("wrote", kind + ".html", len(html), "bytes")
