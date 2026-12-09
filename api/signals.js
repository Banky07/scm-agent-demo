// Vercel serverless function: live currency and weather signals. No API keys needed.
// Rules are deliberately simple and tunable. Set them from your own procurement experience.
const RULES = { rainWatchMm: 10, rainHighMm: 30, delayWatch: 1, delayHigh: 2 };

// Known supplier locations for the demo sheet. Unknown suppliers use the optional City column.
const KNOWN = {
  "ibadan mill": { place: "Ibadan", lat: 7.3775, lon: 3.947 },
  "lagos moulder": { place: "Lagos", lat: 6.5244, lon: 3.3792 },
  "apapa refinery": { place: "Apapa, Lagos", lat: 6.4474, lon: 3.3593 },
  "agbara": { place: "Agbara", lat: 6.52, lon: 2.88 },
  "shenzhen": { place: "Shenzhen", lat: 22.5431, lon: 114.0579 },
  "turkey": { place: "Izmir, Turkey", lat: 38.4237, lon: 27.1428 },
};

async function jget(url, ms = 8000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    if (!r.ok) throw new Error("http " + r.status);
    return await r.json();
  } finally { clearTimeout(t); }
}

async function rate(date) {
  const urls = [
    `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@${date}/v1/currencies/usd.json`,
    `https://${date}.currency-api.pages.dev/v1/currencies/usd.json`,
  ];
  for (const u of urls) {
    try {
      const j = await jget(u);
      const v = j && j.usd && j.usd.ngn;
      if (v > 0) return { v, date: j.date || date };
    } catch (e) { /* try the fallback */ }
  }
  return null;
}

async function fx() {
  const iso = (d) => d.toISOString().slice(0, 10);
  const week = Date.now() - 7 * 864e5;
  const [now, a, b, c] = await Promise.all([
    rate("latest"), rate(iso(new Date(week))), rate(iso(new Date(week - 864e5))), rate(iso(new Date(week - 2 * 864e5))),
  ]);
  if (!now) return { status: "unavailable" };
  const then = a || b || c;
  return {
    status: "measured",
    ngnPerUsd: +now.v.toFixed(2),
    asOf: now.date,
    ngnPerUsd7dAgo: then ? +then.v.toFixed(2) : null,
    changePct: then ? +(((now.v - then.v) / then.v) * 100).toFixed(1) : null,
    source: "Free daily currency rates",
  };
}

async function geocode(city) {
  const j = await jget(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1`);
  const r = j && j.results && j.results[0];
  return r ? { place: [r.name, r.country].filter(Boolean).join(", "), lat: r.latitude, lon: r.longitude } : null;
}

function judge(days) {
  const mm = Math.max(...days.map((d) => d.rainMm || 0));
  if (mm >= RULES.rainHighMm) return { risk: "high", delayDays: RULES.delayHigh, maxRainMm: mm };
  if (mm >= RULES.rainWatchMm) return { risk: "watch", delayDays: RULES.delayWatch, maxRainMm: mm };
  return { risk: "low", delayDays: 0, maxRainMm: mm };
}

async function weatherFor(item) {
  const key = String(item.s).toLowerCase();
  let loc = KNOWN[key] || null;
  try {
    if (!loc && item.c) loc = await geocode(item.c);
    if (!loc) return { supplier: item.s, status: "no_location" };
    const j = await jget(`https://api.open-meteo.com/v1/forecast?latitude=${loc.lat}&longitude=${loc.lon}&daily=precipitation_sum,precipitation_probability_max&forecast_days=3&timezone=auto`);
    const d = j.daily;
    const days = d.time.map((t, i) => ({ date: t, rainMm: d.precipitation_sum[i], prob: d.precipitation_probability_max[i] }));
    return { supplier: item.s, place: loc.place, status: "measured", days, ...judge(days) };
  } catch (e) {
    return { supplier: item.s, status: "unavailable" };
  }
}

// Pilot gate: set SCM_PILOT_ENDS (YYYY-MM-DD) in a customer's Vercel project to switch off live data and AI after that day.
function pilotEnded() {
  const e = process.env.SCM_PILOT_ENDS || "";
  return /^\d{4}-\d{2}-\d{2}$/.test(e) && Date.now() > Date.parse(e + "T23:59:59Z");
}

module.exports = async function handler(req, res) {
  if (pilotEnded()) return res.status(403).json({ error: "This pilot has ended." });
  if (req.method !== "GET") return res.status(405).json({ error: "Use GET." });
  let loc = [];
  try { loc = JSON.parse(req.query.loc || "[]"); } catch (e) { return res.status(400).json({ error: "Invalid request." }); }
  if (!Array.isArray(loc) || loc.length > 8) return res.status(400).json({ error: "Invalid request." });
  loc = loc.map((x) => ({ s: String((x && x.s) || "").slice(0, 60), c: String((x && x.c) || "").slice(0, 60) })).filter((x) => x.s);
  const [f, weather] = await Promise.all([fx().catch(() => ({ status: "unavailable" })), Promise.all(loc.map(weatherFor))]);
  res.setHeader("Cache-Control", "public, s-maxage=1800, stale-while-revalidate=3600");
  return res.status(200).json({ generatedAt: new Date().toISOString(), fx: f, weather, rules: RULES });
};
