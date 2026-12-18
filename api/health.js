const { CHAINS } = require('../lib/scanner');
const { send } = require('../lib/http');

module.exports = function handler(req, res) {
  send(res, 200, {
    status: 'ok',
    version: '2.0.0',
    chains: Object.keys(CHAINS),
    telegram: Boolean(process.env.TELEGRAM_BOT_TOKEN),
    telegramUrl: process.env.TELEGRAM_BOT_USERNAME ? `https://t.me/${process.env.TELEGRAM_BOT_USERNAME.replace(/^@/, '')}` : null,
    time: new Date().toISOString(),
  });
};
