// Registers the Telegram webhook. Run after deploying:
//   npm run set-webhook            (reads TELEGRAM_BOT_TOKEN and SITE_URL from .env)
const { tg, webhookSecret } = require('../lib/telegram');

(async () => {
  const site = (process.env.SITE_URL || '').replace(/\/$/, '');
  if (!process.env.TELEGRAM_BOT_TOKEN || !site) {
    console.error('Set TELEGRAM_BOT_TOKEN and SITE_URL (your Vercel URL) in .env first.');
    process.exit(1);
  }
  const url = `${site}/api/telegram`;
  const res = await tg('setWebhook', {
    url,
    secret_token: webhookSecret(),
    allowed_updates: ['message', 'callback_query'],
    drop_pending_updates: true,
  });
  await tg('setMyCommands', {
    commands: [
      { command: 'scan', description: 'Scan a token: /scan <address>' },
      { command: 'help', description: 'How to use the scanner' },
    ],
  });
  console.log(res.ok ? `Webhook set to ${url}` : `Failed: ${res.description}`);
})();
