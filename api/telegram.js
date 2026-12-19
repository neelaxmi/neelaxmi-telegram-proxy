/**
 * NEELAXMI Telegram webhook proxy.
 *
 * Telegram -> this Vercel function -> Google Apps Script.
 * Fetch follows Google's ContentService 302 redirect, then this function
 * returns a clean HTTP 200 to Telegram.
 *
 * NEW: live "thinking" timer.
 * Apps Script cannot update a message while it is waiting for Gemini (it is
 * blocked on one HTTP call), but this function can. When a group message
 * is going to be answered by the bot, we:
 *   1. post a small "Thinking... 1s, 2s, 3s" message right away,
 *   2. keep editing it with the real elapsed time while Apps Script works,
 *   3. delete it as soon as Apps Script has posted the answer.
 * The timer is best-effort: if anything in it fails, the update is still
 * forwarded and acknowledged exactly as before.
 */
const crypto = require("node:crypto");

/* ---------------------------------------------------------------- helpers */

function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const aa = Buffer.from(a);
  const bb = Buffer.from(b);
  return aa.length === bb.length && crypto.timingSafeEqual(aa, bb);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const intEnv = (name, def) => {
  const n = parseInt(process.env[name], 10);
  return Number.isFinite(n) && n > 0 ? n : def;
};

/* ------------------------------------------------- "is this for the bot?" */
/* Keep this in sync with isBotTriggered_ / BOT_NAME_RX in Code.gs.          */

// neelaxmi, neelakshmi, nilaxmi, neelaksmi ... and the Hindi spelling.
const NAME_RX = /(?:^|[^a-z0-9])n(?:ee|i)l(?:a)?(?:x|ks|ksh|kh)mi(?![a-z0-9])|नी?ल(?:क्ष्मी|क्षमी|क्ष्मि)/i;

let aliasRx;
function nameCalled(text) {
  if (!text) return false;
  if (NAME_RX.test(text)) return true;
  if (aliasRx === undefined) {
    const list = (process.env.BOT_NAME_ALIASES || "")
      .split(",").map((s) => s.trim()).filter(Boolean)
      .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    aliasRx = list.length ? new RegExp("(?:^|[^a-z0-9])(?:" + list.join("|") + ")(?![a-z0-9])", "i") : null;
  }
  return !!(aliasRx && aliasRx.test(text));
}

let cachedUsername = process.env.BOT_USERNAME ? process.env.BOT_USERNAME.replace(/^@/, "") : "";
async function botUsername(token) {
  if (cachedUsername) return cachedUsername;
  try {
    const r = await tgCall(token, "getMe", {});
    if (r && r.ok && r.result && r.result.username) cachedUsername = r.result.username;
  } catch (_) { /* ignore */ }
  return cachedUsername;
}

async function shouldShowTimer(update, token) {
  const m = update.message;
  if (!m || !m.chat || !m.from || m.from.is_bot || m.sender_chat) return false;
  if (m.chat.type !== "group" && m.chat.type !== "supergroup") return false;

  const groupId = process.env.GROUP_ID;
  if (groupId && String(m.chat.id) !== String(groupId).trim()) return false;

  const text = m.text || m.caption || "";
  // commands are not doubts, except /quiz and /quizjson (they take a few seconds to prepare)
  if (text.trim().startsWith("/")) return /^\/quiz(json)?(@\w+)?(\s|$)/i.test(text.trim());

  const botId = token.split(":")[0];
  if (m.reply_to_message && m.reply_to_message.from && String(m.reply_to_message.from.id) === botId) return true;
  if (nameCalled(text)) return true;

  const uname = (await botUsername(token)).toLowerCase();
  const sets = [[m.text, m.entities], [m.caption, m.caption_entities]];
  for (const [txt, ents] of sets) {
    if (!txt || !ents) continue;
    for (const en of ents) {
      if (en.type === "mention" && uname && txt.substr(en.offset, en.length).toLowerCase() === "@" + uname) return true;
      if (en.type === "text_mention" && en.user && String(en.user.id) === botId) return true;
    }
  }
  return false;
}

/* ------------------------------------------------------- Telegram calls */

async function tgCall(token, method, payload) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(8000)
  });
  return res.json().catch(() => ({ ok: false }));
}

/* ----------------------------------------------------------- the timer */

const FRAMES = ["⏳", "⌛"];
function timerText(sec, frame) {
  let line = FRAMES[frame % FRAMES.length] + " <b>NEELAXMI is working on it…</b> " + sec + "s";
  if (sec >= 25) line += "\n<i>Long question — still solving, please wait.</i>";
  else if (sec >= 10) line += "\n<i>Reading carefully and writing the steps…</i>";
  return line;
}

/**
 * Runs next to the Apps Script request. Resolves when `done` (a promise that
 * settles when Apps Script finished) settles. Never throws.
 */
async function runTimer(update, token, done) {
  const m = update.message;
  const base = { chat_id: m.chat.id };
  if (m.message_thread_id && m.is_topic_message) base.message_thread_id = m.message_thread_id;

  const fastMs = intEnv("TIMER_TICK_MS", 1000);        // 1s, 2s, 3s ...
  const slowMs = intEnv("TIMER_SLOW_TICK_MS", 3000);   // after the first few seconds, go easy on Telegram
  const fastUntil = intEnv("TIMER_FAST_SECONDS", 6);
  const maxSec = intEnv("TIMER_MAX_SECONDS", 150);

  let placeholderId = null;
  try {
    const r = await tgCall(token, "sendMessage", Object.assign({}, base, {
      text: timerText(0, 0),
      parse_mode: "HTML",
      disable_notification: true,
      reply_parameters: { message_id: m.message_id, allow_sending_without_reply: true }
    }));
    if (r && r.ok && r.result) placeholderId = r.result.message_id;
  } catch (_) { /* no timer, but keep going */ }

  const started = Date.now();
  let finished = false;
  done.then(() => { finished = true; }, () => { finished = true; });

  let frame = 0;
  let pauseUntil = 0;
  while (placeholderId && !finished) {
    const sec = Math.round((Date.now() - started) / 1000);
    const wait = sec < fastUntil ? fastMs : slowMs;
    await Promise.race([done.catch(() => {}), sleep(wait)]);
    if (finished) break;
    const elapsed = Math.round((Date.now() - started) / 1000);
    if (elapsed > maxSec || Date.now() < pauseUntil) continue;
    try {
      const r = await tgCall(token, "editMessageText", Object.assign({}, base, {
        message_id: placeholderId,
        text: timerText(elapsed, ++frame),
        parse_mode: "HTML"
      }));
      if (r && !r.ok && r.error_code === 429) {
        // Telegram flood control: back off for as long as it asks.
        const retry = (r.parameters && r.parameters.retry_after) || 3;
        pauseUntil = Date.now() + retry * 1000;
      } else if (r && !r.ok && /message to edit not found|MESSAGE_ID_INVALID/i.test(r.description || "")) {
        placeholderId = null;
      }
    } catch (_) { /* ignore a failed tick */ }
  }

  if (placeholderId) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const r = await tgCall(token, "deleteMessage", { chat_id: m.chat.id, message_id: placeholderId });
        if (r && (r.ok || !/retry after|Too Many Requests/i.test(r.description || ""))) break;
        await sleep(((r && r.parameters && r.parameters.retry_after) || 1) * 1000);
      } catch (_) { /* try again */ }
    }
  }
}

/* -------------------------------------------------------------- handler */

module.exports = async function handler(req, res) {
  console.log("[telegram] incoming request", {
    method: req.method,
    hasSecretHeader: !!req.headers["x-telegram-bot-api-secret-token"]
  });
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const expectedSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
  const gasWebhookUrl = process.env.GAS_WEBHOOK_URL;
  if (!expectedSecret || !gasWebhookUrl) {
    console.error("Missing TELEGRAM_WEBHOOK_SECRET or GAS_WEBHOOK_URL environment variable.");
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

  const incomingMessage = update.message || update.edited_message || null;
  const incomingText = incomingMessage ? String(incomingMessage.text || incomingMessage.caption || "").trim() : "";
  const incomingCommand = /^\\/([A-Za-z0-9_]+)/.exec(incomingText);
  console.log("[telegram] update received", {
    updateId: update.update_id ?? null,
    updateTypes: Object.keys(update),
    chatType: incomingMessage && incomingMessage.chat ? incomingMessage.chat.type : null,
    messageId: incomingMessage ? incomingMessage.message_id : null,
    isCommand: !!incomingCommand,
    command: incomingCommand ? incomingCommand[1].toLowerCase() : null,
    textLength: incomingText.length
  });

  // Telegram sends a "poll" update on every single vote of a quiz poll. Only the final
  // "poll closed" update matters to the bot, so skip the rest without waking Apps Script.
  if (update.poll && !update.poll.is_closed) {
    console.log("[telegram] open poll vote update acknowledged without GAS forwarding");
    return res.status(200).send("OK");
  }

  // Start forwarding immediately. The timer below runs in parallel with it.
  const forwardStartedAt = Date.now();
  console.log("[telegram] forwarding update to Apps Script", { updateId: update.update_id ?? null });
  const forward = fetch(gasWebhookUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(update),
    redirect: "follow",
    signal: AbortSignal.timeout(270000)
  }).then(async (upstream) => ({ upstream, responseText: await upstream.text() }));
  forward.catch(() => {});               // the real handling is below; this only prevents an early-rejection warning

  let timer = Promise.resolve();
  const token = process.env.BOT_TOKEN;
  if (token && process.env.TIMER_ENABLED !== "0") {
    try {
      if (await shouldShowTimer(update, token)) timer = runTimer(update, token, forward);
    } catch (e) { console.error("Timer setup failed:", e); }
  }

  try {
    // Node's fetch follows the Apps Script ContentService 302 redirect.
    // A 302 changes POST to GET, which is how Google serves the ContentService body.
    const { upstream, responseText } = await forward;
    console.log("[telegram] Apps Script response received", {
      updateId: update.update_id ?? null,
      status: upstream.status,
      ok: upstream.ok,
      durationMs: Date.now() - forwardStartedAt,
      responseLength: responseText.length,
      redirected: upstream.redirected
    });
    await timer.catch(() => {});          // make sure the "thinking" message is gone

    if (!upstream.ok) {
      console.error("Apps Script upstream returned", upstream.status, responseText.slice(0, 500));
      return res.status(502).json({ ok: false, error: "Apps Script upstream failed", status: upstream.status });
    }

    // Apps Script's doPost() returns the literal text "OK".
    // If Google redirects to a sign-in/permission page, do not falsely acknowledge it.
    if (!/^\s*OK\s*$/.test(responseText)) {
      console.error("Unexpected Apps Script response:", responseText.slice(0, 500), "final URL:", upstream.url);
      return res.status(502).json({ ok: false, error: "Unexpected Apps Script response" });
    }

    return res.status(200).send("OK");
  } catch (error) {
    await timer.catch(() => {});
    console.error("Webhook forwarding failed:", error);
    return res.status(502).json({ ok: false, error: "Could not reach Apps Script" });
  }
};
