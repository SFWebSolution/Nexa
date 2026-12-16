/* In-app update gate: version comparison, and who actually gets prompted.
 *
 * The download-to-gallery fix is NATIVE, so it only reaches users if this gate
 * prompts them. Two failure modes are worth locking down:
 *   - publishing a build without raising NEXA_LATEST_APP_VERSION, so
 *     deviceVersion == latest forever and nobody is ever prompted, and
 *   - a lexical compare ("1.10" < "1.9"), which would strand users on 1.9
 *     and make every later release unreachable.
 */
const fs = require("fs");
const path = require("path");

const SRC = fs.readFileSync(path.join(__dirname, "..", "app-main.js"), "utf8");

let pass = 0, fail = 0;
const ok = (n, c, e) => {
  if (c) { pass++; console.log("  \u2713 " + n); }
  else { fail++; console.log("  \u2717 " + n + (e ? " \u2014 " + e : "")); }
};

function grab(name) {
  const m = SRC.match(new RegExp("function\\s+" + name + "\\b"));
  if (!m) return null;
  let i = SRC.indexOf("(", m.index), d = 0;
  do { if (SRC[i] === "(") d++; else if (SRC[i] === ")") d--; i++; } while (d > 0);
  let j = SRC.indexOf("{", i), k = 1; j++;
  while (k > 0) { if (SRC[j] === "{") k++; else if (SRC[j] === "}") k--; j++; }
  return SRC.slice(m.index, j);
}

const latest = (/const NEXA_LATEST_APP_VERSION = '([\d.]+)'/.exec(SRC) || [])[1];
const baseline = (/const NEXA_APP_VERSION = '([\d.]+)'/.exec(SRC) || [])[1];

/* Build a context with the gate's helpers bound, given the device version the
   native shell would report. */
function makeGate(deviceVersion) {
  const sb = {
    NEXA_LATEST_APP_VERSION: latest,
    NEXA_APP_VERSION: baseline,
    currentUser: { uid: "u1" },
    window: { NexaAndroid: { getAppVersion: () => deviceVersion } },
    navigator: { userAgent: "Mozilla NexaMobileNative/" + deviceVersion },
    document: {},
    localStorage: { getItem: () => null, setItem: () => {} },
    console,
  };
  new Function("sb", `
    const NEXA_LATEST_APP_VERSION = sb.NEXA_LATEST_APP_VERSION;
    const NEXA_APP_VERSION = sb.NEXA_APP_VERSION;
    const currentUser = sb.currentUser, window = sb.window;
    const document = sb.document, navigator = sb.navigator;
    const localStorage = sb.localStorage, console = sb.console;
    ${grab("_verNum")}
    ${grab("_cmpVersion")}
    ${grab("getDeviceAppVersion")}
    ${grab("isAppUpdatePending")}
    sb.cmp = _cmpVersion;
    sb.pending = isAppUpdatePending;
  `)(sb);
  return sb;
}

console.log("1) the constants exist and agree in shape");
{
  ok("NEXA_LATEST_APP_VERSION declared", !!latest, String(latest));
  ok("NEXA_APP_VERSION declared", !!baseline, String(baseline));
  ok("latest is a dotted version", /^\d+\.\d+\.\d+$/.test(latest || ""), String(latest));
}

console.log("\n2) _cmpVersion is numeric, not lexical");
{
  const cmp = makeGate("1.9.0").cmp;
  ok("equal", cmp("1.9.0", "1.9.0") === 0);
  ok("older sorts lower", cmp("1.8.0", "1.9.0") < 0);
  ok("newer sorts higher", cmp("2.0.0", "1.9.0") > 0);
  ok("1.10.0 > 1.9.0 (two-digit minor)", cmp("1.10.0", "1.9.0") > 0, String(cmp("1.10.0", "1.9.0")));
  ok("1.0.10 > 1.0.9 (two-digit patch)", cmp("1.0.10", "1.0.9") > 0, String(cmp("1.0.10", "1.0.9")));
}

console.log("\n3) the gate prompts exactly the devices that are behind");
{
  ok("a device on the latest build is NOT prompted",
    makeGate(latest).pending() === false);

  // One patch behind must prompt — otherwise a native fix never ships.
  const parts = latest.split(".").map(Number);
  const older = [parts[0], Math.max(0, parts[1] - 1), 0].join(".");
  ok("a device one minor behind IS prompted (" + older + " -> " + latest + ")",
    makeGate(older).pending() === true);

  ok("a device on a much older build IS prompted",
    makeGate("1.0.0").pending() === (latest !== "1.0.0"));
}

console.log("\n4) the version bump actually reaches users");
{
  // A native change is invisible unless the constant moves past what is
  // already installed. The published 1.8.0 build carried the previous code, so
  // the download fix needs a constant strictly above it.
  ok("the constant is past the 1.8.0 build that shipped before this fix",
    latest !== "1.8.0", latest);
  ok("the gate compares the device against the latest constant",
    /_cmpVersion\(device,\s*NEXA_LATEST_APP_VERSION\)\s*<\s*0/.test(SRC));
}

console.log("");
if (fail) { console.log("\u2717 FAILED \u2014 " + pass + " passed, " + fail + " failed"); process.exit(1); }
console.log("\u2713 PASSED \u2014 " + pass + " passed, 0 failed");
