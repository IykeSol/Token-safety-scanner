// Telegram bot, webhook style. Stateless so it works on serverless:
// users paste an address and the chain is auto-detected (or prefixed, e.g. "base 0x…").
const crypto = require('crypto');
const { scanToken, addressKind, CHAINS, fmt } = require('./scanner');

const TOKEN = () => process.env.TELEGRAM_BOT_TOKEN;
const SITE_URL = () => (process.env.SITE_URL || '').replace(/\/$/, '');

function webhookSecret() {
  return process.env.TELEGRAM_WEBHOOK_SECRET || crypto.createHash('sha256').update(`tss:${TOKEN()}`).digest('hex').slice(0, 48);
}

function isAuthorized(req) {
  return req.headers['x-telegram-bot-api-secret-token'] === webhookSecret();
}

async function tg(method, body) {
  const res = await fetch(`https://api.telegram.org/bot${TOKEN()}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  const data = await res.json().catch(() => ({}));
  if (!data.ok) console.error(`telegram ${method} failed:`, data.description);
  return data;
}

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function price(p) {
  if (p == null) return '—';
  if (p >= 1) return `$${p.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
  if (p >= 0.01) return `$${p.toFixed(4)}`;
  const s = p.toFixed(20);
  const zeros = s.match(/^0\.(0*)/)[1].length;
  return `$${p.toFixed(Math.min(zeros + 4, 18)).replace(/0+$/, '')}`;
}

const INTRO =
  '🛡 <b>Token Safety Scanner</b>\n\n' +
  'Paste any token contract address and I will check it for honeypots, taxes, mint and freeze powers, ' +
  'holder concentration and liquidity locks.\n\n' +
  '• The chain is detected automatically.\n' +
  `• To force a chain, put it first: <code>base 0x…</code>\n` +
  `• Chains: ${Object.values(CHAINS).map((c) => c.name).join(', ')}\n\n` +
  'In groups use <code>/scan &lt;address&gt;</code>.\n\n' +
  '<i>Automated checks, not financial advice. Always do your own research.</i>';

function siteButton() {
  return SITE_URL() ? [[{ text: '🌐 Open web scanner', url: SITE_URL() }]] : [];
}

function formatReport(r) {
  const v = r.verdict;
  const icon = v.level === 'safe' ? '🟢' : v.level === 'caution' ? '🟡' : '🔴';
  const word = v.level === 'safe' ? 'Low risk' : v.level === 'caution' ? 'Caution' : 'High risk';
  const m = r.market;
  let out = `${icon} <b>${esc(r.token.name)}</b> (${esc(r.token.symbol)}) · ${esc(r.chain.name)}\n`;
  out += `<code>${esc(r.address)}</code>\n\n`;
  out += `<b>Safety score ${v.score}/100 · ${word}</b>\n${esc(v.summary)}\n\n`;
  if (m) {
    const ch = m.priceChange?.h24;
    out += `💰 ${price(m.priceUsd)}${ch != null ? ` · 24h ${ch > 0 ? '+' : ''}${ch.toFixed(1)}%` : ''}\n`;
    out += `💧 Liquidity $${fmt(m.liquidityUsd)}`;
    if (m.marketCap || m.fdv) out += ` · MC $${fmt(m.marketCap || m.fdv)}`;
    out += ` · Vol $${fmt(m.volume24h)}\n\n`;
  }
  const issues = r.checks.filter((c) => c.status === 'fail' || c.status === 'warn');
  issues.sort((a, b) => (a.status === 'fail' ? -1 : 1) - (b.status === 'fail' ? -1 : 1));
  if (issues.length) {
    out += '<b>Flags</b>\n';
    for (const c of issues.slice(0, 6)) out += `${c.status === 'fail' ? '❌' : '⚠️'} <b>${esc(c.label)}</b>: ${esc(c.detail)}\n`;
    if (issues.length > 6) out += `…and ${issues.length - 6} more in the full report\n`;
    out += '\n';
  }
  out += `✅ ${v.counts.pass} passed · ⚠️ ${v.counts.warn} warning${v.counts.warn === 1 ? "" : "s"} · ❌ ${v.counts.fail} failed`;
  return out;
}

function reportKeyboard(r) {
  const rows = [];
  if (SITE_URL()) rows.push([{ text: '📋 Full report', url: `${SITE_URL()}/?chain=${r.chain.id}&address=${r.address}` }]);
  rows.push([
    { text: '📈 Chart', url: r.links.dexscreener },
    { text: '🔎 Explorer', url: r.links.explorer },
  ]);
  rows.push([{ text: '🔄 Rescan', callback_data: `r:${r.chain.id}:${r.address}` }]);
  return { inline_keyboard: rows };
}

async function runScan(chatId, address, chain, replyTo) {
  tg('sendChatAction', { chat_id: chatId, action: 'typing' });
  try {
    const report = await scanToken({ address, chain });
    await tg('sendMessage', {
      chat_id: chatId,
      text: formatReport(report),
      parse_mode: 'HTML',
      reply_markup: reportKeyboard(report),
      link_preview_options: { is_disabled: true },
      ...(replyTo ? { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } } : {}),
    });
  } catch (err) {
    await tg('sendMessage', {
      chat_id: chatId,
      text: `❌ <b>Scan failed</b>\n${esc(err.status && err.status < 500 ? err.message : 'Data sources are not responding. Try again in a minute.')}`,
      parse_mode: 'HTML',
    });
  }
}

const SCAN_RE = /^(?:\/scan(?:@\w+)?\s+)?(?:([a-z]+)\s+)?(0x[a-fA-F0-9]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})\s*$/i;

async function handleUpdate(update) {
  if (update.callback_query) {
    const q = update.callback_query;
    await tg('answerCallbackQuery', { callback_query_id: q.id, text: 'Rescanning…' });
    const [, chain, address] = (q.data || '').split(':');
    if (address && q.message) await runScan(q.message.chat.id, address, chain);
    return;
  }

  const msg = update.message;
  if (!msg?.text) return;
  const text = msg.text.trim();
  const chatId = msg.chat.id;
  const isGroup = msg.chat.type !== 'private';

  if (/^\/(start|help)\b/.test(text)) {
    await tg('sendMessage', { chat_id: chatId, text: INTRO, parse_mode: 'HTML', reply_markup: { inline_keyboard: siteButton() } });
    return;
  }
  if (isGroup && !text.startsWith('/scan')) return;

  const match = text.match(SCAN_RE);
  if (!match || !addressKind(match[2])) {
    if (!isGroup || text.startsWith('/scan')) {
      await tg('sendMessage', { chat_id: chatId, text: 'Send me a token contract address, e.g.\n<code>0x6982508145454Ce325dDbE47a25d4ec3d2311933</code>', parse_mode: 'HTML' });
    }
    return;
  }
  const chainWord = match[1]?.toLowerCase();
  const aliases = { eth: 'ethereum', bnb: 'bsc', binance: 'bsc', arb: 'arbitrum', matic: 'polygon', avax: 'avalanche', sol: 'solana' };
  const chain = chainWord ? aliases[chainWord] || chainWord : 'auto';
  if (chain !== 'auto' && !CHAINS[chain]) {
    await tg('sendMessage', { chat_id: chatId, text: `Unknown chain "${esc(chainWord)}". Use one of: ${Object.keys(CHAINS).join(', ')}.` });
    return;
  }
  await runScan(chatId, match[2], chain, msg.message_id);
}

module.exports = { handleUpdate, isAuthorized, webhookSecret, tg };
