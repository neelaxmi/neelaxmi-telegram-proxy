"use strict";
/**
 * Quiz timer. Apps Script calls this right after it posts a quiz question:
 * POST /api/quiztick { secret, id, idx, closesAt, lead }
 * Responds immediately and wakes Apps Script shortly before the poll closes.
 */
const crypto = require("node:crypto");
let waitUntil = null;
try { ({ waitUntil } = require("@vercel/functions")); } catch (_) {}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const safeEqual = (a, b) => {
  const x = Buffer.from(String(a || "")), y = Buffer.from(String(b || ""));
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
};
function expectedSecret(gasUrl) {
  if (process.env.WEBHOOK_SECRET) return process.env.WEBHOOK_SECRET;
  try { return new URL(gasUrl).searchParams.get("secret") || ""; } catch (_) { return ""; }
}
async function wakeAppsScript(gasUrl, body) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(gasUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), redirect: "follow", signal: AbortSignal.timeout(40000) });
      if (res.ok) { console.log("[quiztick] Apps Script woken for", body.quiz_tick.id, "q", body.quiz_tick.idx + 1); return true; }
      console.error("[quiztick] Apps Script answered HTTP", res.status);
    } catch (e) { console.error("[quiztick] wake failed:", String(e).slice(0, 160)); }
    await sleep(1200);
  }
  return false;
}
module.exports = async function handler(req, res) {
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ ok: false }); }
  const gasUrl = process.env.GAS_WEBHOOK_URL;
  if (!gasUrl) return res.status(500).json({ ok: false, error: "GAS_WEBHOOK_URL missing" });
  let b = req.body;
  if (typeof b === "string") { try { b = JSON.parse(b); } catch (_) { b = null; } }
  if (!b || typeof b !== "object") return res.status(400).json({ ok: false });
  if (!safeEqual(b.secret, expectedSecret(gasUrl))) return res.status(401).json({ ok: false });
  const closesAt = Number(b.closesAt), idx = Number(b.idx), lead = Math.min(Math.max(Number(b.lead) || 6000, 1000), 15000);
  if (!b.id || !Number.isFinite(closesAt) || !Number.isInteger(idx)) return res.status(400).json({ ok: false });
  const untilClose = closesAt - Date.now();
  if (untilClose > 285000) return res.status(200).json({ ok: true, skipped: "too far ahead" });
  const work = (async () => {
    await sleep(Math.max(0, untilClose - lead));
    await wakeAppsScript(gasUrl, { update_id: Date.now() * 1000 + Math.floor(Math.random() * 1000), quiz_tick: { id: String(b.id), idx } });
  })();
  if (typeof waitUntil === "function") { waitUntil(work); return res.status(202).json({ ok: true, wakeInMs: Math.max(0, untilClose - lead) }); }
  await work;
  return res.status(200).json({ ok: true });
};
module.exports._test = { expectedSecret };
