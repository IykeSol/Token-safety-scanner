// Small helpers shared by the Vercel functions and the local dev server.

const hits = new Map();
const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 20;

// Best-effort per-instance limiter. On Vercel each function instance keeps its
// own map, so this only stops bursts; the CDN cache below absorbs repeats.
function rateLimited(req) {
  const ip = (req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'local').split(',')[0].trim();
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < WINDOW_MS);
  list.push(now);
  hits.set(ip, list);
  if (hits.size > 5000) hits.clear();
  return list.length > MAX_PER_WINDOW;
}

function send(res, status, body, headers = {}) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.end(JSON.stringify(body));
}

function query(req) {
  return Object.fromEntries(new URL(req.url, 'http://x').searchParams);
}

async function readJson(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

module.exports = { rateLimited, send, query, readJson };
