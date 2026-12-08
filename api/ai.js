// Vercel serverless function. Keys stay on the server as environment variables.
const hits = new Map();
function limited(ip) {
  const now = Date.now(), win = 10 * 60 * 1000, max = 20;
  const a = (hits.get(ip) || []).filter((t) => now - t < win);
  if (a.length >= max) { hits.set(ip, a); return true; }
  a.push(now); hits.set(ip, a); return false;
}

function providers() {
  const list = [
    { name: "Groq", key: process.env.GROQ_API_KEY, url: "https://api.groq.com/openai/v1/chat/completions", model: process.env.GROQ_MODEL || "llama-3.3-70b-versatile" },
    { name: "NVIDIA", key: process.env.NVIDIA_API_KEY, url: "https://integrate.api.nvidia.com/v1/chat/completions", model: process.env.NVIDIA_MODEL || "meta/llama-3.3-70b-instruct" },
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

async function callProvider(p, user) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 20000);
  try {
    const r = await fetch(p.url, {
      method: "POST",
      signal: ctl.signal,
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + p.key },
      body: JSON.stringify({
        model: p.model,
        temperature: 0.3,
        max_tokens: 600,
        messages: [{ role: "system", content: SYSTEM }, { role: "user", content: user }],
      }),
    });
    if (!r.ok) throw new Error(p.name + " " + r.status);
    const j = await r.json();
    const text = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
    if (!text) throw new Error(p.name + " empty");
    return text.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
  } finally { clearTimeout(timer); }
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Use POST." });
  const ip = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || "unknown";
  if (limited(ip)) return res.status(429).json({ error: "Too many requests. Please wait a few minutes." });
  const body = req.body || {};
  if (!body.data || JSON.stringify(body.data).length > 8000) return res.status(400).json({ error: "Invalid request." });
  const user = prompt(body.task, body);
  if (!user) return res.status(400).json({ error: "Invalid request." });
  const list = providers();
  if (!list.length) return res.status(503).json({ error: "No AI key is configured on the server." });
  for (const p of list) {
    try { return res.status(200).json({ text: await callProvider(p, user), provider: p.name }); }
    catch (e) { console.error("provider failed:", e.message); }
  }
  return res.status(502).json({ error: "The AI providers are busy. Try again in a moment." });
};
