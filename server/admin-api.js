/**
 * Nexa Admin API — privileged operations for admin.html
 *
 * These endpoints perform actions the hardened Firestore rules forbid from
 * the browser (edit any user, ban, delete). They must run server-side with
 * the Firebase Admin SDK.
 *
 * Deploy: merge these routes into the existing nexa-backend service
 * (https://nexa-backend-e6pq.onrender.com) or run standalone.
 *
 * Required env vars:
 *   GOOGLE_APPLICATION_CREDENTIALS  path to serviceAccountKey.json (local dev)
 *   — on Render, paste the service-account JSON into env var FIREBASE_SERVICE_ACCOUNT
 *   ADMIN_SECRET                    long random string; admin.html sends it as
 *                                   the X-Admin-Secret header. Without it these
 *                                   routes refuse every request.
 *   ALLOWED_ORIGIN                  e.g. https://your-app.onrender.com (CORS)
 */

const express = require("express");
const admin = require("firebase-admin");

// ── Admin SDK init ──────────────────────────────────────────────────────────
// Supports either a local key file (GOOGLE_APPLICATION_CREDENTIALS) or the
// whole JSON pasted into an env var (FIREBASE_SERVICE_ACCOUNT) for Render.
if (!admin.apps.length) {
  if (process.env.FIREBASE_SERVICE_ACCOUNT) {
    admin.initializeApp({
      credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)),
    });
  } else {
    admin.initializeApp(); // uses GOOGLE_APPLICATION_CREDENTIALS
  }
}
const db = admin.firestore();

const app = express();
app.use(express.json());

// ── CORS (locked to the app origin) ─────────────────────────────────────────
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || "*";
app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", ALLOWED_ORIGIN);
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Admin-Secret");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

// ── Admin identity guard ────────────────────────────────────────────────────
// admin.html signs in with EMAIL + PASSWORD and sends no shared secret, so the
// gate is the caller's verified Firebase ID token, checked against an admin
// allowlist (ADMIN_UIDS, else ADMIN_EMAIL). A secret sent anyway must still
// match — that keeps older clients and a half-deployed backend working, and
// costs nothing when it is absent.
//
// The ADMIN_SECRET env var is now only used by the one-shot create-account
// bootstrap (in nexa-backend/server.js), which cannot require a token because
// the caller has no account yet.
const crypto = require("crypto");

function safeEqual(a, b) {
  const ab = Buffer.from(String(a || ""), "utf8");
  const bb = Buffer.from(String(b || ""), "utf8");
  const ah = crypto.createHash("sha256").update(ab).digest();
  const bh = crypto.createHash("sha256").update(bb).digest();
  return crypto.timingSafeEqual(ah, bh) && ab.length === bb.length;
}

const ADMIN_UIDS = String(process.env.ADMIN_UIDS || "")
  .split(",").map((s) => s.trim()).filter(Boolean);
const ADMIN_EMAIL = String(process.env.ADMIN_EMAIL || "neuro_stack@outlook.com")
  .trim().toLowerCase();

function isAdminIdentity(decoded) {
  if (!decoded || !decoded.uid) return false;
  if (ADMIN_UIDS.length) return ADMIN_UIDS.includes(String(decoded.uid));
  const email = String(decoded.email || "").trim().toLowerCase();
  return !!email && !!ADMIN_EMAIL && email === ADMIN_EMAIL;
}

async function requireAdminSecret(req, res, next) {
  const configured = process.env.ADMIN_SECRET;
  const presented = req.get("X-Admin-Secret");
  if (presented) {
    if (!configured) {
      return res.status(500).json({ success: false, error: "ADMIN_SECRET not configured on server" });
    }
    if (!safeEqual(presented, configured)) {
      return res.status(403).json({ success: false, error: "Forbidden" });
    }
  }

  try {
    const match = /^Bearer\s+(.+)$/i.exec(String(req.get("Authorization") || "").trim());
    if (!match) {
      return res.status(401).json({ success: false, error: "Admin sign-in required" });
    }
    const decoded = await admin.auth().verifyIdToken(match[1]);
    if (!isAdminIdentity(decoded)) {
      return res.status(403).json({ success: false, error: "Forbidden" });
    }
    req.adminUid = decoded.uid;
    next();
  } catch (err) {
    return res.status(401).json({ success: false, error: "Invalid or expired session" });
  }
}

// ── POST /api/admin/edit-user ───────────────────────────────────────────────
// Body: { uid, displayName, email?, phone? }
app.post("/api/admin/edit-user", requireAdminSecret, async (req, res) => {
  try {
    const { uid, displayName, email, phone } = req.body || {};
    if (!uid || typeof uid !== "string") {
      return res.status(400).json({ success: false, error: "uid required" });
    }
    if (!displayName || typeof displayName !== "string" || !displayName.trim()) {
      return res.status(400).json({ success: false, error: "displayName required" });
    }
    const name = displayName.trim().slice(0, 100);
    const update = {
      displayName: name,
      name,
      updatedAt: Date.now(),
      lastModifiedBy: "admin-backend",
    };
    if (email && typeof email === "string" && email.includes("@")) {
      update.email = email.trim().slice(0, 200);
    }
    if (phone && typeof phone === "string" && phone.trim()) {
      // Keep the same normalized form signup.html stores (digits + leading +).
      update.phone = phone.trim().replace(/[^\d+]/g, "").slice(0, 20);
    }
    await db.collection("users").doc(uid).update(update);
    res.json({ success: true });
  } catch (err) {
    console.error("edit-user error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── POST /api/admin/ban-user ────────────────────────────────────────────────
// Body: { uid, banned: boolean }
app.post("/api/admin/ban-user", requireAdminSecret, async (req, res) => {
  try {
    const { uid, banned } = req.body || {};
    if (!uid || typeof uid !== "string") {
      return res.status(400).json({ success: false, error: "uid required" });
    }
    await db.collection("users").doc(uid).update({
      banned: banned === true,
      updatedAt: Date.now(),
    });
    // Also disable/enable the Firebase Auth account so a banned user can't sign in.
    await admin.auth().updateUser(uid, { disabled: banned === true }).catch(err => {
      console.warn("auth disable toggle failed (user may not exist in Auth):", err.message);
    });
    res.json({ success: true });
  } catch (err) {
    console.error("ban-user error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── POST /api/admin/delete-user ─────────────────────────────────────────────
// Body: { uid }
// Deletes the user profile, their presence doc, and their Firebase Auth account.
app.post("/api/admin/delete-user", requireAdminSecret, async (req, res) => {
  try {
    const { uid } = req.body || {};
    if (!uid || typeof uid !== "string") {
      return res.status(400).json({ success: false, error: "uid required" });
    }
    await db.collection("users").doc(uid).delete().catch(() => {});
    await db.collection("presence").doc(uid).delete().catch(() => {});
    await admin.auth().deleteUser(uid).catch(err => {
      console.warn("auth delete failed (user may not exist in Auth):", err.message);
    });
    res.json({ success: true });
  } catch (err) {
    console.error("delete-user error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── GET /api/admin/reports ──────────────────────────────────────────────────
// Lists user reports (newest first). Reports are unreadable from the browser
// (the /reports rule denies all reads) so this Admin-SDK route is the ONLY way
// to see them. Query: ?status=open|resolved|all (default: open) &limit=100
app.get("/api/admin/reports", requireAdminSecret, async (req, res) => {
  try {
    const status = String(req.query.status || "open");
    const limit = Math.min(300, Math.max(1, parseInt(req.query.limit, 10) || 100));
    let q = db.collection("reports");
    if (status === "open" || status === "resolved") q = q.where("status", "==", status);
    const snap = await q.orderBy("createdAt", "desc").limit(limit).get();
    const reports = [];
    snap.forEach(doc => {
      const d = doc.data() || {};
      reports.push({
        id: doc.id,
        uid: d.uid || null,
        name: d.name || "",
        category: d.category || "other",
        text: d.text || "",
        mediaUrl: d.mediaUrl || "",
        context: d.context || null,
        status: d.status || "open",
        createdAt: d.createdAt || 0,
      });
    });
    res.json({ success: true, reports });
  } catch (err) {
    console.error("reports list error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── POST /api/admin/report-status ───────────────────────────────────────────
// Body: { id, status: "open"|"resolved" }  — mark a report handled / reopen it.
app.post("/api/admin/report-status", requireAdminSecret, async (req, res) => {
  try {
    const { id, status } = req.body || {};
    if (!id || typeof id !== "string") {
      return res.status(400).json({ success: false, error: "id required" });
    }
    if (status !== "open" && status !== "resolved") {
      return res.status(400).json({ success: false, error: "status must be open|resolved" });
    }
    await db.collection("reports").doc(id).update({ status, resolvedAt: status === "resolved" ? Date.now() : null });
    res.json({ success: true });
  } catch (err) {
    console.error("report-status error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── GET /api/admin/list-communities ───────────────────────────
// REMOVED: the admin "Groups & Channels" section was taken out of admin.html,
// so these two endpoints (list-communities / delete-community) are gone too.
// They used the Admin SDK because the hardened rules only let an OWNER delete
// a community (an admin is not the owner). Re-add both the section and these
// endpoints together if that capability is wanted again.

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Nexa admin API listening on :${PORT}`));
