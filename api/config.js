// Per-customer settings, read from this Vercel project's Environment Variables.
// Same code, different variables = a differently branded deployment for each customer.
const clean = (v, n) => String(v || "").slice(0, n);
module.exports = function handler(req, res) {
  const color = clean(process.env.SCM_COLOR, 7);
  res.setHeader("Cache-Control", "no-store");
  res.status(200).json({
    company: clean(process.env.SCM_COMPANY, 80),
    address: clean(process.env.SCM_ADDRESS, 120),
    signatory: clean(process.env.SCM_SIGNATORY, 60),
    color: /^#[0-9a-fA-F]{6}$/.test(color) ? color : "",
    ends: /^\d{4}-\d{2}-\d{2}$/.test(process.env.SCM_PILOT_ENDS || "") ? process.env.SCM_PILOT_ENDS : "",
    whatsapp: clean(process.env.SCM_WHATSAPP, 20) || "2348188466652",
    sheet: /^https:\/\/docs\.google\.com\/spreadsheets\//.test(process.env.SCM_SHEET_URL || "") ? clean(process.env.SCM_SHEET_URL, 400) : "",
  });
};
