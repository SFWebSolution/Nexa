#!/usr/bin/env node
/* Report -> email contract.

   The report form posts to the backend's /api/send-report. If the field names
   on either side drift, the email arrives with an empty body or no category and
   nobody notices until a user complains their report was ignored. This locks
   the contract: what app-main.js sends, and what reports.js reads. */
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const APP = fs.readFileSync(path.join(ROOT, "app-main.js"), "utf8");

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); console.log("  \u2713 " + name); pass++; }
  catch (e) { console.log("  \u2717 " + name + "\n      " + e.message); fail++; }
}
function ok(c, m) { if (!c) throw new Error(m || "assertion failed"); }

function grabFn(src, name) {
  const i = src.indexOf("function " + name + "(");
  if (i < 0) throw new Error("missing " + name);
  let depth = 1, k = src.indexOf("{", i) + 1;
  while (k < src.length && depth) {
    if (src[k] === "{") depth++;
    else if (src[k] === "}") depth--;
    k++;
  }
  return src.slice(i, k);
}

const submit = grabFn(APP, "submitReport");

console.log("\n\u2500\u2500 submitReport posts to the email endpoint \u2500\u2500");

t("posts to /api/send-report", () => {
  ok(/BACKEND_URL \+ "\/api\/send-report"/.test(submit), "must POST to /api/send-report");
});

t("is authenticated with the Firebase id token", () => {
  ok(/nexaAuthHeader\(\)/.test(submit), "must send the auth header");
  ok(/Authorization/.test(submit), "must check for a bearer token before sending");
});

t("still writes the Firestore backup log", () => {
  ok(/db\.collection\("reports"\)\.add\(doc\)/.test(submit), "backup log must remain");
});

t("does not claim success when the email fails", () => {
  ok(/res\.ok/.test(submit), "must inspect the response status");
  ok(/email didn't send|email didn't/i.test(submit), "must tell the user the email failed");
});

t("treats a non-2xx response as a failure", () => {
  ok(/!res\.ok/.test(submit), "must branch on a failed status");
});

console.log("\n\u2500\u2500 payload contract \u2500\u2500");

// Fields the backend's normalizeReport() reads off req.body.
const BACKEND_FIELDS = ["text", "category", "name", "mediaUrl", "context"];
// Fields the frontend puts on the doc it POSTs.
t("the doc carries every field the backend reads", () => {
  BACKEND_FIELDS.forEach((f) => {
    const re = new RegExp("\\b" + f + "\\s*:");
    ok(re.test(submit), "submitReport's doc is missing `" + f + "`, which the backend reads");
  });
});

t("context carries the fields the email displays", () => {
  const ctx = grabFn(APP, "reportContext");
  ["app", "platform", "tab", "ua"].forEach((f) => {
    ok(new RegExp("\\b" + f + "\\s*:").test(ctx), "reportContext is missing `" + f + "`");
  });
});

t("body is JSON with a JSON content type", () => {
  ok(/JSON\.stringify\(doc\)/.test(submit), "must JSON-encode the doc");
  ok(/application\/json/.test(submit), "must set the JSON content type");
});

console.log("\n\u2500\u2500 the endpoint is reachable in the app \u2500\u2500");

t("BACKEND_URL is defined", () => {
  ok(/const BACKEND_URL\s*=/.test(APP), "BACKEND_URL must exist");
});

t("the report row is wired to openReportModal", () => {
  const HTML = fs.readFileSync(path.join(ROOT, "dashboard.html"), "utf8");
  ok(/onclick="openReportModal\(\)"/.test(HTML), "Settings must open the report modal");
});

console.log("\n\u2500\u2500 line endings \u2500\u2500");

t("edited files keep CRLF", () => {
  ["app-main.js", "dashboard.html", "dashboard.css"].forEach((f) => {
    const raw = fs.readFileSync(path.join(ROOT, f)).toString("binary");
    const crlf = raw.split("\r\n").length - 1;
    const lf = raw.split("\n").length - 1;
    ok(lf - crlf === 0, f + " has " + (lf - crlf) + " bare LF");
  });
});

console.log("\n" + (fail === 0 ? "\u2713 PASSED" : "\u2717 FAILED") +
  " \u2014 " + pass + " passed, " + fail + " failed");
process.exit(fail === 0 ? 0 : 1);
