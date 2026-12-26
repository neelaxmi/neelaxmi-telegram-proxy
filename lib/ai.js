"use strict";
/**
 * NEELAXMI multi-provider AI router (runs on Vercel).
 * Text: Groq GPT-OSS -> Groq Qwen -> Gemini -> OpenRouter.
 * Images: Gemini/OpenRouter vision transcription, then text chain; Gemini direct fallback.
 */
const env = (k, d) => { const v = process.env[k]; return v !== undefined && String(v).trim() !== "" ? String(v).trim() : d; };
const envInt = (k, d) => { const n = parseInt(env(k, ""), 10); return Number.isFinite(n) ? n : d; };
const list = (s) => [...new Set(String(s || "").split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean))];
class AIError extends Error {
  constructor(code, msg, http, cool) { super(msg || code); this.code = code; this.http = http || 0; this.cool = cool || 0; }
}
const cooldown = new Map();
const coolId = (step, key) => step + "|" + String(key).slice(-8);
const cooling = (id) => { const c = cooldown.get(id); return c && c.until > Date.now() ? c : null; };
function classify(status, bodyText, headers) {
  let msg = String(bodyText || "").slice(0, 300);
  try { const j = JSON.parse(bodyText); const e = j.error || j; msg = (e && (e.message || (e.error && e.error.message))) || msg; } catch (_) {}
  const low = msg.toLowerCase();
  if (status === 429) {
    const ra = Number(headers && headers.get && headers.get("retry-after"));
    const daily = /per day|daily|tokens per day|tpd/.test(low);
    return new AIError("RATE", msg, status, daily ? 1800 : Math.min(Math.max(Number.isFinite(ra) && ra > 0 ? ra : 30, 5), 600));
  }
  if (status === 401 || status === 403) return new AIError("AUTH", msg, status, 21600);
  if (status === 402) return new AIError("AUTH", msg, status, 3600);
  if (status === 404) return new AIError("MODEL", msg, status, 21600);
  if (status === 408 || status >= 500) return new AIError("SERVER", msg, status, 15);
  return new AIError("BAD", msg, status, 0);
}
const stripThink = (t) => String(t || "").replace(/<think>[\s\S]*?<\/think>/gi, "").replace(/^[\s\S]*?<\/think>/i, "").trim();
function toMessages(system, history, text, image) {
  const msgs = [{ role: "system", content: system }];
  (history || []).forEach((h) => { msgs.push({ role: "user", content: h.q }); msgs.push({ role: "assistant", content: h.a }); });
  if (image) msgs.push({ role: "user", content: [{ type: "text", text }, { type: "image_url", image_url: { url: "data:" + image.mimeType + ";base64," + image.data } }] });
  else msgs.push({ role: "user", content: text });
  return msgs;
}
async function openaiCompat(spec, key, body) {
  const attempt = async (b) => {
    let res, txt;
    try {
      const { _optional, ...wire } = b;
      res = await fetch(spec.url, { method: "POST", headers: Object.assign({ "content-type": "application/json", authorization: "Bearer " + key }, spec.headers || {}), body: JSON.stringify(wire), signal: AbortSignal.timeout(spec.timeoutMs) });
      txt = await res.text();
    } catch (e) { throw new AIError("NETWORK", String(e), 0, 20); }
    if (res.status !== 200) throw classify(res.status, txt, res.headers);
    let j; try { j = JSON.parse(txt); } catch (_) { throw new AIError("EMPTY", "bad JSON from " + spec.name); }
    if (j.error) throw classify(Number(j.error.code) || 500, JSON.stringify(j), res.headers);
    const ch = j.choices && j.choices[0];
    let out = stripThink(ch && ch.message && ch.message.content);
    if (!out) throw new AIError("EMPTY", "empty answer (finish: " + (ch && ch.finish_reason) + ")");
    if (ch.finish_reason === "length") out += "\n\n…(answer was cut short — ask me to continue)";
    return { text: out, model: j.model || b.model };
  };
  try { return await attempt(body); }
  catch (e) {
    if (e.code === "BAD" && body._optional) {
      const core = Object.assign({}, body); body._optional.forEach((k) => delete core[k]); delete core._optional;
      return attempt(core);
    }
    throw e;
  }
}
async function overKeys(stepId, keys, call) {
  if (!keys.length) throw new AIError("NO_KEYS", "no API key for " + stepId);
  let lastErr = null;
  for (const key of keys) {
    const id = coolId(stepId, key), cd = cooling(id);
    if (cd) { lastErr = lastErr || new AIError(cd.code, "cooling down", 0); continue; }
    try { return await call(key); }
    catch (e) {
      if (!(e instanceof AIError)) throw e;
      lastErr = e;
      if (e.cool) cooldown.set(id, { until: Date.now() + e.cool * 1000, code: e.code });
      console.error("[ai]", stepId, "key …" + String(key).slice(-4), e.code, e.http || "", String(e.message).slice(0, 160));
      if (e.code === "MODEL") break;
    }
  }
  throw lastErr || new AIError("BUSY");
}
const groqKeys = () => list(env("GROQ_API_KEYS", env("GROQ_API_KEY", "")));
const orKeys = () => list(env("OPENROUTER_API_KEYS", env("OPENROUTER_API_KEY", "")));
function groqStep(id, modelEnv, modelDefault) {
  return {
    id, available: () => groqKeys().length > 0,
    run: (req) => {
      const model = env(modelEnv, modelDefault);
      if (/^off$/i.test(model)) throw new AIError("MODEL", "disabled");
      const spec = { name: "groq", url: "https://api.groq.com/openai/v1/chat/completions", timeoutMs: envInt("GROQ_TIMEOUT_MS", 25000) };
      return overKeys(id, groqKeys(), async (key) => {
        const body = { model, messages: toMessages(req.system, req.history, req.text, null), temperature: 0.4, max_completion_tokens: envInt("AI_MAX_TOKENS", 2500) };
        if (/gpt-oss/i.test(model)) { body.reasoning_effort = req.mathy ? env("GROQ_EFFORT_MATH", "medium") : env("GROQ_EFFORT", "low"); body.include_reasoning = false; body._optional = ["reasoning_effort", "include_reasoning"]; }
        const r = await openaiCompat(spec, key, body);
        return { text: r.text, engine: "groq:" + model };
      });
    }
  };
}
const orSpec = () => ({ name: "openrouter", url: "https://openrouter.ai/api/v1/chat/completions", timeoutMs: envInt("OPENROUTER_TIMEOUT_MS", 35000), headers: { "HTTP-Referer": env("OPENROUTER_REFERER", "https://neelaxmi.app"), "X-Title": "NEELAXMI Doubt Solver" } });
const openrouterStep = {
  id: "openrouter", available: () => orKeys().length > 0,
  run: (req) => {
    const models = list(env("OPENROUTER_MODELS", "openai/gpt-oss-120b:free,openai/gpt-oss-20b:free,openrouter/free"));
    return overKeys("openrouter", orKeys(), async (key) => {
      const body = { model: models[0], messages: toMessages(req.system, req.history, req.text, null), temperature: 0.4, max_tokens: envInt("AI_MAX_TOKENS", 2500) };
      if (models.length > 1) body.models = models;
      const r = await openaiCompat(orSpec(), key, body);
      return { text: r.text, engine: "openrouter:" + r.model };
    });
  }
};
const geminiStep = (deps) => ({
  id: "gemini", available: () => list(env("GEMINI_API_KEYS", "")).length > 0,
  run: async (req) => ({ text: await deps.callGemini(req.system, req.history, [{ text: req.text }]), engine: "gemini" })
});
function stepsFor(names, deps) {
  const all = {
    groq_gpt: groqStep("groq_gpt", "GROQ_MODEL_PRIMARY", "openai/gpt-oss-120b"),
    groq_qwen: groqStep("groq_qwen", "GROQ_MODEL_ALT", "qwen/qwen3.6-27b"),
    gemini: geminiStep(deps), openrouter: openrouterStep
  };
  return names.map((n) => all[n]).filter(Boolean);
}
async function runChain(req, deps) {
  const names = list(env("AI_CHAIN", "groq_gpt,groq_qwen,gemini,openrouter"));
  const steps = stepsFor(names, deps).filter((s) => s.available());
  const deadline = Date.now() + envInt("AI_TOTAL_BUDGET_MS", 90000), tried = [];
  for (const s of steps) {
    if (Date.now() > deadline) { tried.push("budget"); break; }
    try { const r = await s.run(req); r.tried = tried; return r; }
    catch (e) {
      tried.push(s.id + ":" + (e.code || "ERR"));
      if (s.id === "gemini" && e.code === "BLOCKED") throw e;
      console.error("[ai] step", s.id, "failed ->", e.code, String(e.message).slice(0, 160));
    }
  }
  console.error("[ai] all providers failed:", tried.join(" > ") || "none configured");
  const err = new AIError(steps.length ? "BUSY" : "NO_KEYS", "all providers failed: " + tried.join(" > "));
  err.tried = tried; throw err;
}
const TRANSCRIBE_SYSTEM = [
  "You are the eyes of a study assistant. Look at the image and transcribe the question or problem EXACTLY as written:",
  "all text, numbers, options (A/B/C/D), units, chemical formulas and maths (use plain text / LaTeX).",
  "If there is a diagram, graph, circuit, table or structure, describe it precisely in 1-4 lines (labels, values, relations).",
  "Do NOT solve or explain anything. Output only the transcription. If the image has no readable question, output exactly: UNREADABLE"
].join("\n");
async function transcribe(image, userText, deps) {
  const ask = "Transcribe the question in this image." + (userText ? " The student also wrote: " + userText : ""), errs = [];
  if (list(env("GEMINI_API_KEYS", "")).length) {
    try { return await deps.callGemini(TRANSCRIBE_SYSTEM, [], [{ text: ask }, { inlineData: image }]); }
    catch (e) { errs.push("gemini:" + (e.code || "ERR")); console.error("[ai] gemini vision failed:", e.code, String(e.message).slice(0, 160)); }
  }
  if (orKeys().length) {
    const models = list(env("OPENROUTER_VISION_MODELS", "google/gemma-4-31b-it:free"));
    try {
      const r = await overKeys("or_vision", orKeys(), async (key) => {
        const body = { model: models[0], messages: toMessages(TRANSCRIBE_SYSTEM, [], ask, image), temperature: 0.1, max_tokens: 1200 };
        if (models.length > 1) body.models = models;
        return openaiCompat(orSpec(), key, body);
      });
      return r.text;
    } catch (e) { errs.push("openrouter:" + (e.code || "ERR")); console.error("[ai] openrouter vision failed:", e.code, String(e.message).slice(0, 160)); }
  }
  const err = new AIError("BUSY", "vision failed: " + errs.join(", ")); err.tried = errs; throw err;
}
async function solve(req, deps) {
  let text = req.text;
  const direct = req.image && env("AI_IMAGE_MODE", "pipeline") === "gemini_direct";
  if (direct) {
    const b = deps.buildSystem(text);
    return { text: await deps.callGemini(b.system, req.history, [{ text }, { inlineData: req.image }]), engine: "gemini(image)", system: b.system, mathy: b.mathy, questionText: text, tried: [] };
  }
  if (req.image) {
    const tr = (await transcribe(req.image, req.text, deps)).trim();
    if (!tr || /^UNREADABLE\b/i.test(tr)) throw new AIError("EMPTY", "image unreadable");
    text = (req.text ? req.text + "\n\n" : "") + "[IMAGE CONTENT — read by a vision model]\n" + tr;
  }
  const b = deps.buildSystem(text);
  try {
    const r = await runChain({ system: b.system, history: req.history, text, mathy: b.mathy }, deps);
    return Object.assign(r, { system: b.system, mathy: b.mathy, questionText: text });
  } catch (e) {
    if (req.image && e.code !== "BLOCKED" && list(env("GEMINI_API_KEYS", "")).length) {
      const text2 = await deps.callGemini(b.system, req.history, [{ text: req.text || "Please solve / explain the question shown in this image." }, { inlineData: req.image }]);
      return { text: text2, engine: "gemini(image-direct)", system: b.system, mathy: b.mathy, questionText: text, tried: e.tried || [] };
    }
    throw e;
  }
}
function available() {
  return groqKeys().length > 0 || orKeys().length > 0 || list(env("GEMINI_API_KEYS", "")).length > 0;
}
module.exports = { solve, runChain, available, AIError, _resetCooldowns: () => cooldown.clear() };
