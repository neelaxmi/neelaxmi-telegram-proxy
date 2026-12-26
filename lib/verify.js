"use strict";
/** SymPy verification client: extracts a VERIFY line and calls /api/verify. */
const crypto = require("node:crypto");
const env = (k, d) => { const v = process.env[k]; return v !== undefined && String(v).trim() !== "" ? String(v).trim() : d; };
const MATH_RX = new RegExp([
  "\\bsolve\\b", "\\bfind\\b.*\\b(value|roots?|x|sum|product|area|volume|derivative|integral|limit)\\b", "\\bevaluate\\b", "\\bsimplify\\b", "\\bintegrat", "\\bdifferentiat", "\\bderivative\\b",
  "\\bequation\\b", "\\broots?\\b", "\\bfactori[sz]e\\b", "\\blimit\\b", "\\bvalue of\\b", "\\bcalculate\\b", "\\bcompute\\b", "\\bprove\\b",
  "\\bhal\\b", "\\bnikalo\\b", "\\bnikal\\b", "\\bmaan\\b", "\\bsamikaran\\b", "हल", "मान", "समीकरण", "अवकल", "समाकल", "सरल", "∫", "√", "[0-9a-z)]\\s*[\\^²³]", "\\d\\s*[-+*/=]\\s*[\\dxyzabc(]", "\\b[xyz]\\s*=\\s*", "\\bsin|cos|tan|log|ln\\b"
].join("|"), "i");
const isMathy = (text) => MATH_RX.test(String(text || ""));
const VERIFY_INSTRUCTION = [
  "", "MACHINE CHECK (math answers only)",
  "- If your final answer is a checkable algebra / calculus / arithmetic / numeric result, add ONE last line, exactly in this form and nothing after it:",
  "  VERIFY: {\"op\":\"solve\",\"eq\":\"x**2-5*x+6=0\",\"var\":\"x\",\"ans\":[\"2\",\"3\"]}",
  "- ops: solve (eq, var, ans=list of solutions) | value (expr, ans) | diff (expr, var, ans) | integrate (expr, var, ans; add lo and hi for a definite integral) | equal (a, b)",
  "- Use SymPy syntax inside the JSON strings: ** for powers, * for every multiplication, sqrt(), sin(), log(), pi, E, I. Plain numbers and letters only, no units, no words.",
  "- Skip this line for theory, proofs, word explanations, unit-based answers, or anything you cannot express this way. Never mention this line in the visible answer."
].join("\n");
const VERIFY_LINE = /^[ \\t>*`]*VERIFY:\\s*(\\{.*\\})[ \\t`]*$/gim;
function extract(answer) {
  let claim = null;
  const clean = String(answer || "").replace(VERIFY_LINE, (_, json) => {
    if (!claim) { try { const c = JSON.parse(json); if (c && typeof c === "object" && typeof c.op === "string") claim = c; } catch (_) {} }
    return "";
  }).replace(/\\n{3,}/g, "\\n\\n").trim();
  return { clean, claim };
}
function secret() {
  const s = env("VERIFY_SECRET", "");
  return s || crypto.createHash("sha256").update("verify:" + env("BOT_TOKEN", "")).digest("hex").slice(0, 32);
}
function url() {
  const u = env("VERIFY_URL", "");
  if (/^off$/i.test(u)) return "";
  if (u) return u;
  const host = env("VERCEL_PROJECT_PRODUCTION_URL", "") || env("VERCEL_URL", "");
  return host ? "https://" + host + "/api/verify" : "";
}
const enabled = () => env("VERIFY_ENABLED", "1") !== "0" && !!url();
async function check(claim) {
  const u = url();
  if (!u) return { verdict: "skip", detail: "no url" };
  try {
    const bypass = env("VERCEL_PROTECTION_BYPASS", "");
    const res = await fetch(u + (bypass ? "?x-vercel-protection-bypass=" + encodeURIComponent(bypass) : ""), {
      method: "POST", headers: { "content-type": "application/json", "x-verify-secret": secret() },
      body: JSON.stringify(claim), signal: AbortSignal.timeout(Number(env("VERIFY_TIMEOUT_MS", "9000")))
    });
    if (!res.ok) { console.error("[verify] HTTP", res.status); return { verdict: "skip", detail: "http " + res.status }; }
    const j = await res.json();
    return { verdict: j.verdict === "match" || j.verdict === "mismatch" ? j.verdict : "skip", computed: j.computed, detail: j.detail };
  } catch (e) { console.error("[verify] failed:", String(e).slice(0, 160)); return { verdict: "skip", detail: "unreachable" }; }
}
module.exports = { isMathy, extract, check, enabled, VERIFY_INSTRUCTION };
