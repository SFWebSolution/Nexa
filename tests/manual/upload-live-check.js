/**
 * Live check: run the REAL uploadFile() from app-main.js against the real
 * Cloudinary account, then GET the returned URL the way the chat viewer does.
 *
 * Not part of the suite (needs network + the shared upload preset); run it
 * manually after touching the upload path:
 *     node tests/manual/upload-live-check.js
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { execFileSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..", "..");
const APP = fs.readFileSync(path.join(ROOT, "app-main.js"), "utf8");

function extract(name, kind) {
  const idx = APP.indexOf(`${kind} ${name}`);
  if (idx < 0) throw new Error("not found: " + name);
  const start = APP.indexOf("{", APP.indexOf(")", idx));
  let depth = 0;
  for (let i = start; i < APP.length; i++) {
    if (APP[i] === "{") depth++;
    else if (APP[i] === "}" && --depth === 0) return APP.slice(idx, i + 1);
  }
  throw new Error("unbalanced: " + name);
}

// A tiny XHR shim that performs a real multipart POST via curl, so the code
// under test builds the FormData and picks the endpoint exactly as it would in
// a browser.
class CurlXHR {
  constructor() { this.upload = {}; this.status = 0; this.responseText = ""; }
  open(method, url) { this._method = method; this._url = url; }
  send(form) {
    const args = ["-s", "-X", this._method, this._url];
    for (const [field, value] of form._entries) {
      if (value && value.__isFile) {
        args.push("-F", `file=@${value.path};filename=${value.filename}`);
      } else {
        args.push("-F", `${field}=${value}`);
      }
    }
    try {
      this.responseText = execFileSync("curl", args, { encoding: "utf8" });
      this.status = 200;
    } catch (e) {
      this.status = 500;
      this.responseText = String(e.message);
    }
    if (this.onload) this.onload();
  }
}

class FormDataShim {
  constructor() { this._entries = []; }
  // Mirrors the real API: a third argument means the value is a File/Blob.
  append(field, value, filename) {
    if (filename !== undefined) {
      this._entries.push([field, { __isFile: true, path: value.path, filename }]);
    } else {
      this._entries.push([field, String(value)]);
    }
  }
}

const ctx = vm.createContext({
  console,
  XMLHttpRequest: CurlXHR,
  FormData: FormDataShim,
  setTimeout, clearTimeout,
  CLOUD_NAME: "doasf3d1u",
  UPLOAD_PRESET: "NeuroStack"
});
vm.runInContext(
  extract("NEXA_SAFE_UPLOAD_EXT", "const").replace(/^const /, "var ") + "\n" +
  extract("nexaUploadName", "function") + "\n" +
  extract("uploadFile", "function"),
  ctx
);

const TMP = "/tmp/nexa-live";
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });

const pdf = Buffer.from(
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n" +
  "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n" +
  "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\n" +
  "trailer<</Root 1 0 R/Size 4>>\n%%EOF\n"
);

const cases = [
  ["report.pdf", pdf],
  ["bundle.zip", Buffer.from("PK\x03\x04" + "x".repeat(120))],
  ["notes.txt", Buffer.from("hello world\n")],
  ["plan.docx", Buffer.from("PK\x03\x04" + "y".repeat(120))],
  ["data.7z", Buffer.from("7z\xbc\xaf\x27\x1c" + "z".repeat(80))],
  ["app.apk", Buffer.from("PK\x03\x04" + "a".repeat(120))]
];

function httpStatus(url) {
  return execFileSync("curl", ["-s", "-o", "/dev/null", "-w", "%{http_code}",
    "-H", "Origin: https://nexa-qydr.onrender.com", url], { encoding: "utf8" });
}

(async () => {
  let bad = 0;
  console.log("Live upload -> delivery check (real Cloudinary account)\n");
  for (const [name, bytes] of cases) {
    const p = path.join(TMP, name);
    fs.writeFileSync(p, bytes);
    const file = { name, path: p, size: bytes.length, type: "application/octet-stream" };
    let url = null, err = null;
    try { url = await ctx.uploadFile(file); } catch (e) { err = e.message; }
    if (!url) {
      console.log(`${name.padEnd(12)} UPLOAD FAILED: ${err}`);
      bad++;
      continue;
    }
    const status = httpStatus(url);
    const kind = url.includes("/raw/") ? "raw " : "auto";
    const ok = status === "200";
    if (!ok) bad++;
    console.log(`${name.padEnd(12)} ${kind}  delivery=${status}  ${ok ? "OK" : "BROKEN " + url}`);
  }
  console.log(bad === 0 ? "\nall uploaded files are downloadable" : `\n${bad} file(s) not downloadable`);
  process.exit(bad === 0 ? 0 : 1);
})();
