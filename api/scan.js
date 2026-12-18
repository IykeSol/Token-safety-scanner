// GET /api/scan?address=<token>&chain=<auto|ethereum|bsc|base|arbitrum|polygon|avalanche|solana>
const { scanToken, ScanError } = require('../lib/scanner');
const { rateLimited, send, query } = require('../lib/http');

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') return send(res, 405, { error: 'Use GET.' });
  if (rateLimited(req)) return send(res, 429, { error: 'Too many scans. Wait a minute and try again.' }, { 'Retry-After': '60' });

  const { address, chain } = query(req);
  if (!address) return send(res, 400, { error: 'Add ?address=<token address>.' });

  try {
    const report = await scanToken({ address, chain });
    // Let Vercel's CDN serve repeat scans of the same token for a minute.
    send(res, 200, report, { 'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=240' });
  } catch (err) {
    const status = err instanceof ScanError ? err.status : 502;
    if (status >= 500) console.error('scan failed', address, err);
    send(res, status, { error: err instanceof ScanError ? err.message : 'Upstream data sources failed. Try again shortly.' });
  }
};
