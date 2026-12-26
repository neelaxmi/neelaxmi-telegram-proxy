"use strict";
/**
 * NCERT Biology retrieval (RAG without a vector database).
 * data/ncert_bio.json = { "chunks": [ { "id", "cls", "chapter", "page", "text" } ] }
 * Retrieval is BM25 over chunks. Hindi and Roman/Hinglish words are supported.
 */
const fs = require("node:fs");
const path = require("node:path");
const env = (k, d) => { const v = process.env[k]; return v !== undefined && String(v).trim() !== "" ? String(v).trim() : d; };
const STOP = new Set(("a an the is are was were be of in on at to for and or with by from as it this that these those what which who how why when where explain define describe write short note about difference between kya hai hain hota hoti hote ka ki ke me mein se ko par aur ya yeh ye wo woh kaise kyu kyun batao bataiye samjhao samjhaiye likho tell give meaning mean means please sir mam bhai bro question answer solve doubt").split(" "));
const tokenize = (s) => String(s || "").toLowerCase().split(/[^a-z0-9\u0900-\u097f]+/).filter((w) => w.length >= 3 && !STOP.has(w));
const stem = (w) => w.replace(/(ing|ies|es|s|ed|ation|ion)$/i, (m) => (w.length - m.length >= 4 ? "" : m));
let index = null;
function load() {
  if (index !== null) return index;
  index = false;
  const file = env("NCERT_FILE", path.join(__dirname, "..", "data", "ncert_bio.json"));
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    const chunks = (raw.chunks || raw || []).filter((c) => c && c.text);
    if (!chunks.length) return index;
    const tf = [], df = new Map(), len = [];
    chunks.forEach((c) => {
      const m = new Map();
      tokenize((c.chapter || "") + " " + c.text).map(stem).forEach((t) => m.set(t, (m.get(t) || 0) + 1));
      tf.push(m); len.push([...m.values()].reduce((a, b) => a + b, 0));
      m.forEach((_, t) => df.set(t, (df.get(t) || 0) + 1));
    });
    index = { chunks, tf, df, len, avg: len.reduce((a, b) => a + b, 0) / len.length };
    console.log("[rag] NCERT index loaded:", chunks.length, "chunks");
  } catch (e) { if (e.code !== "ENOENT") console.error("[rag] could not load NCERT file:", String(e)); }
  return index;
}
function retrieve(query, opts) {
  const ix = load();
  if (!ix) return null;
  const k = (opts && opts.k) || Number(env("RAG_TOPK", "4"));
  const minScore = Number(env("RAG_MIN_SCORE", "4"));
  const q = [...new Set(tokenize(query).map(stem))];
  if (!q.length) return null;
  const N = ix.chunks.length, k1 = 1.4, b = 0.75, scored = [];
  for (let i = 0; i < N; i++) {
    let s = 0, hit = 0;
    for (const t of q) {
      const f = ix.tf[i].get(t); if (!f) continue;
      const n = ix.df.get(t) || 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      s += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * ix.len[i] / ix.avg));
      hit++;
    }
    if (hit >= Math.min(2, q.length) && s >= minScore) scored.push({ i, s });
  }
  if (!scored.length) return null;
  scored.sort((a, b2) => b2.s - a.s);
  const top = scored.slice(0, k), budget = Number(env("RAG_MAX_CHARS", "3500"));
  let used = 0; const parts = [], refs = [];
  for (const { i } of top) {
    const c = ix.chunks[i];
    const ref = "NCERT Class " + (c.cls || "?") + (c.chapter ? " · " + c.chapter : "") + (c.page ? " · " + c.page : "");
    const body = String(c.text).trim();
    if (used + body.length > budget && parts.length) break;
    parts.push("[" + ref + "]\n" + body.slice(0, budget)); used += body.length;
    if (!refs.includes(ref)) refs.push(ref);
  }
  return { block: parts.join("\n\n"), refs };
}
module.exports = { retrieve, load };
