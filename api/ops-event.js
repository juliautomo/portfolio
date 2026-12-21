// Receives demo events from /demos/ecommerce-ops/ and forwards a small, sanitised row to Make.
// The Make webhook URL and key live in Vercel environment variables, never in the page.
//   MAKE_WEBHOOK_URL  – the Make custom webhook address
//   MAKE_WEBHOOK_KEY  – optional API key set on the Make webhook (sent as x-make-apikey)

const WINDOW_MS = 60 * 1000;
const MAX_PER_WINDOW = 20;           // per visitor IP, per minute
const hits = new Map();
const EVENTS = ['order.created', 'order.cancelled', 'order.shipped', 'purchase_order.created', 'purchase_order.received', 'batch'];

function str(v, max) { return String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').slice(0, max); }
function num(v) { const n = Number(v); return Number.isFinite(n) ? Math.max(0, Math.min(n, 1e7)) : 0; }

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ ok: false, reason: 'method' });

  const url = process.env.MAKE_WEBHOOK_URL;
  if (!url) return res.status(503).json({ ok: false, reason: 'not_configured' });

  const ip = str((req.headers['x-forwarded-for'] || '').split(',')[0] || 'anon', 64);
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= MAX_PER_WINDOW) return res.status(429).json({ ok: false, reason: 'rate_limited' });
  recent.push(now); hits.set(ip, recent);

  let b = req.body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = null; } }
  if (!b || typeof b !== 'object' || !EVENTS.includes(b.event)) return res.status(400).json({ ok: false, reason: 'bad_event' });

  // Only these fields reach the public sheet. No customer names.
  const row = {
    time_utc: new Date().toISOString(),
    session: str(b.session, 12),
    event: b.event,
    reference: str(b.reference, 40),
    product: str(b.product, 60),
    qty: num(b.qty),
    value_usd: num(b.value_usd),
    new_alerts: num(b.new_alerts),
    critical: num(b.critical),
    high: num(b.high),
    email_subject: str(b.email_subject, 140),
  };

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 6000);
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-make-apikey': process.env.MAKE_WEBHOOK_KEY || '' },
      body: JSON.stringify(row),
      signal: ctl.signal,
    });
    if (!r.ok) return res.status(502).json({ ok: false, reason: 'make_' + r.status });
    return res.status(200).json({ ok: true, via: 'make' });
  } catch (e) {
    return res.status(504).json({ ok: false, reason: 'make_unreachable' });
  } finally {
    clearTimeout(timer);
  }
};
