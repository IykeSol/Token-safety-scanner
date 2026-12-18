// POST /api/telegram — Telegram webhook. Register it once with `npm run set-webhook`.
const { handleUpdate, isAuthorized } = require('../lib/telegram');
const { send, readJson } = require('../lib/http');

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return send(res, 200, { ok: true, hint: 'Telegram webhook endpoint' });
  if (!process.env.TELEGRAM_BOT_TOKEN) return send(res, 503, { error: 'Bot not configured' });
  if (!isAuthorized(req)) return send(res, 401, { error: 'Bad secret' });

  try {
    const update = await readJson(req);
    // Finish the reply before responding: serverless functions freeze after the response.
    await handleUpdate(update);
  } catch (err) {
    console.error('telegram update failed', err);
  }
  send(res, 200, { ok: true });
};
