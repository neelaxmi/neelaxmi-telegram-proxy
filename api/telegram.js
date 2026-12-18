/**
 * NEELAXMI Telegram webhook proxy.
 * Telegram -> Vercel -> Google Apps Script.
 * Follows Google's ContentService redirect and returns a clean HTTP 200.
 */
const crypto = require("node:crypto");

function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const aa = Buffer.from(a);
  const bb = Buffer.from(b);
  return aa.length === bb.length && crypto.timingSafeEqual(aa, bb);
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const expectedSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
  const gasWebhookUrl = process.env.GAS_WEBHOOK_URL;
  if (!expectedSecret || !gasWebhookUrl) {
    console.error("Missing TELEGRAM_WEBHOOK_SECRET or GAS_WEBHOOK_URL.");
    return res.status(500).json({ ok: false, error: "Webhook proxy is not configured" });
  }

  const suppliedSecret = req.headers["x-telegram-bot-api-secret-token"];
  if (!safeEqual(suppliedSecret, expectedSecret)) {
    return res.status(401).json({ ok: false, error: "Unauthorized" });
  }

  let update = req.body;
  if (typeof update === "string") {
    try { update = JSON.parse(update); }
    catch (_) { return res.status(400).json({ ok: false, error: "Invalid JSON" }); }
  }
  if (!update || typeof update !== "object" || Array.isArray(update)) {
    return res.status(400).json({ ok: false, error: "Expected a Telegram update object" });
  }

  try {
    const upstream = await fetch(gasWebhookUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(update),
      redirect: "follow",
      signal: AbortSignal.timeout(270000)
    });

    const responseText = await upstream.text();
    if (!upstream.ok) {
      console.error("Apps Script upstream returned", upstream.status, responseText.slice(0, 500));
      return res.status(502).json({ ok: false, error: "Apps Script upstream failed", status: upstream.status });
    }

    // Apps Script doPost() in this project returns plain text "OK".
    // Reject login/permission HTML instead of acknowledging a failed delivery.
    if (!/^\s*OK\s*$/.test(responseText)) {
      console.error("Unexpected Apps Script response:", responseText.slice(0, 500), "final URL:", upstream.url);
      return res.status(502).json({ ok: false, error: "Unexpected Apps Script response" });
    }

    return res.status(200).send("OK");
  } catch (error) {
    console.error("Webhook forwarding failed:", error);
    return res.status(502).json({ ok: false, error: "Could not reach Apps Script" });
  }
};
