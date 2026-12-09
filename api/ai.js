// Vercel serverless function. Keys stay on the server as environment variables.
const hits = new Map();
function limited(ip) {
  const now = Date.now(), win = 10 * 60 * 1000, max = 20;
  const a = (hits.get(ip) || []).filter((t) => now - t < win);
  if (a.length >= max) { hits.set(ip, a); return true; }
  a.push(now); hits.set(ip, a); return false;
}

// Preferred models, tried in order. If the first is not available to your key, the function
// asks the provider which models you can use and picks the first match. You can also pin a
// model with GROQ_MODEL or NVIDIA_MODEL in Vercel.
const PREFER = {
  Groq: ["llama-3.3-70b-versatile", "openai/gpt-oss-120b", "llama-3.1-8b-instant"],
  NVIDIA: ["meta/llama-3.3-70b-instruct", "nvidia/llama-3.3-nemotron-super-49b-v1.5", "meta/llama-3.1-70b-instruct", "meta/llama-3.1-8b-instruct"],
};
const picked = new Map();

function providers() {
  const list = [
    { name: "Groq", key: process.env.GROQ_API_KEY, base: "https://api.groq.com/openai/v1", pin: process.env.GROQ_MODEL },
    { name: "NVIDIA", key: process.env.NVIDIA_API_KEY, base: "https://integrate.api.nvidia.com/v1", pin: process.env.NVIDIA_MODEL },
  ].filter((p) => p.key);
  const first = (process.env.AI_PROVIDER || "").toLowerCase();
  list.sort((a, b) => (b.name.toLowerCase() === first) - (a.name.toLowerCase() === first));
  return list;
}

const SYSTEM = "You are a supply chain assistant for a Nigerian FMCG distributor. Use only the figures in the data provided. Never invent numbers, prices, dates or suppliers. Write money as naira with the symbol \u20A6. Signals in the data are labelled Measured or Your input. Mention only signals that appear in the data, and never claim anything about port delays beyond the port buffer the user entered. Plain text only, no markdown symbols, no asterisks. Be concise and practical.";

function prompt(task, body) {
  const data = JSON.stringify(body.data);
  if (task === "report")
    return `Write the weekly report for the owner in under 220 words. Use these headings on their own lines: Summary, Risks, Decisions for you, Next week. Mention which orders are approved, rejected or still pending.\n\nDATA:\n${data}`;
  if (task === "supplier") {
    const o = (body.data.orders || []).find((x) => x.item === body.item);
    if (!o) return null;
    return `Write a short WhatsApp message from the buyer to the supplier for this approved order, under 90 words. State the item, quantity, unit and unit price, ask for delivery within the normal lead time, and ask them to confirm. Sign off as [Your name].\n\nORDER:\n${JSON.stringify(o)}`;
  }
  if (task === "ask") {
    const q = String(body.question || "").slice(0, 300);
    if (!q) return null;
    return `Answer the buyer's question in under 120 words using only the data. If the data cannot answer it, say what is missing.\n\nQUESTION: ${q}\n\nDATA:\n${data}`;
  }
  return null;
}

async function timed(url, opts, ms) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try { return await fetch(url, { ...opts, signal: ctl.signal }); }
  finally { clearTimeout(timer); }
}

function reason(text) {
  try {
    const j = JSON.parse(text);
    return String((j.error && (j.error.message || j.error)) || j.message || j.detail || text).slice(0, 160);
  } catch (e) { return String(text).slice(0, 160); }
}

async function discover(p) {
  const r = await timed(p.base + "/models", { headers: { Authorization: "Bearer " + p.key } }, 10000);
  if (!r.ok) throw new Error(`${p.name} model list ${r.status}: ${reason(await r.text())}`);
  const ids = ((await r.json()).data || []).map((m) => m.id);
  const hit = PREFER[p.name].find((id) => ids.includes(id));
  if (!hit) throw new Error(`${p.name}: none of the preferred models are available to this key`);
  picked.set(p.name, hit);
  return hit;
}

async function chat(p, model, user) {
  const r = await timed(p.base + "/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + p.key },
    body: JSON.stringify({
      model, temperature: 0.3, max_tokens: 600,
      messages: [{ role: "system", content: SYSTEM }, { role: "user", content: user }],
    }),
  }, 20000);
  if (!r.ok) {
    const msg = reason(await r.text());
    const e = new Error(`${p.name} ${r.status}: ${msg}`);
    e.modelProblem = r.status === 404 || (r.status === 400 && /model/i.test(msg));
    throw e;
  }
  const j = await r.json();
  const text = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
  if (!text) throw new Error(`${p.name}: empty answer`);
  return text.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
}

async function callProvider(p, user) {
  const model = p.pin || picked.get(p.name) || PREFER[p.name][0];
  try { return await chat(p, model, user); }
  catch (e) {
    if (!e.modelProblem || p.pin) throw e;
    return await chat(p, await discover(p), user); // first choice unavailable: find one that works
  }
}

// Pilot gate: set SCM_PILOT_ENDS (YYYY-MM-DD) in a customer's Vercel project to switch off live data and AI after that day.
function pilotEnded() {
  const e = process.env.SCM_PILOT_ENDS || "";
  return /^\d{4}-\d{2}-\d{2}$/.test(e) && Date.now() > Date.parse(e + "T23:59:59Z");
}

module.exports = async function handler(req, res) {
  if (pilotEnded()) return res.status(403).json({ error: "This pilot has ended. Message Banky on WhatsApp to continue." });
  if (req.method !== "POST") return res.status(405).json({ error: "Use POST." });
  const ip = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || "unknown";
  if (limited(ip)) return res.status(429).json({ error: "Too many requests. Please wait a few minutes." });
  const body = req.body || {};
  if (!body.data || JSON.stringify(body.data).length > 8000) return res.status(400).json({ error: "Invalid request." });
  const user = prompt(body.task, body);
  if (!user) return res.status(400).json({ error: "Invalid request." });
  const list = providers();
  if (!list.length) return res.status(503).json({ error: "No AI key is configured on the server." });
  const errors = [];
  for (const p of list) {
    try { return res.status(200).json({ text: await callProvider(p, user), provider: p.name }); }
    catch (e) { errors.push(e.message); console.error("provider failed:", e.message); }
  }
  return res.status(502).json({ error: "The AI providers did not answer.", detail: errors.join(" | ") });
};
