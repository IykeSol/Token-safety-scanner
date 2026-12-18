# Token Safety Scanner v2

Rug-check any token: trade simulation, contract permissions, holder concentration and liquidity locks.
Chains: Ethereum, BNB Chain, Base, Arbitrum, Polygon, Avalanche, Solana. The chain is auto-detected from the address.

## Data sources (all free, no keys needed)

| Source | Used for |
| --- | --- |
| GoPlus | Contract permissions, taxes, holders, LP holders (EVM + Solana) |
| Honeypot.is | Live buy/sell simulation on ETH, BSC, Base, Arbitrum |
| RugCheck | Solana mint/freeze authority, LP locks, insiders, risk flags |
| DexScreener | Price, liquidity, volume, pair age, chain detection, chart embed |

## Project layout

```
public/          static site (index.html, assets/, image/)
api/scan.js      GET /api/scan?address=…&chain=auto
api/health.js    GET /api/health
api/telegram.js  POST /api/telegram (Telegram webhook)
lib/scanner.js   scan engine shared by the site, API and bot
lib/telegram.js  stateless Telegram bot
server.js        local dev server (not used on Vercel)
legacy/          the v1 files, kept for reference, not deployed
```

## Run locally

Node 20 or newer, no dependencies.

```
npm run dev
```

Open http://localhost:3000.

## Deploy to Vercel

1. Push this folder to a GitHub repo and import it at vercel.com/new, or run `npx vercel` in this folder.
   Framework preset: **Other**. No build command. `vercel.json` already points the output at `public/`.
2. Optional: to run the Telegram bot, add these in Project → Settings → Environment Variables:
   - `TELEGRAM_BOT_TOKEN`: from @BotFather
   - `TELEGRAM_BOT_USERNAME`: shows a "Telegram bot" link in the header
   - `SITE_URL`: your Vercel URL, e.g. `https://token-safety-scanner.vercel.app`
3. Redeploy. Then register the webhook once from your machine, with the same values in `.env`:

```
npm run set-webhook
```

Scan responses are cached at Vercel's edge for 60 seconds per token, which keeps the upstream APIs well under their free rate limits.

## Telegram bot

Users paste an address and get a report. The chain is auto-detected. To force a chain, put it first: `base 0x…`.
In groups the bot only answers `/scan <address>`. The bot keeps no state, so it runs on serverless. The old in-memory `/stats` command was dropped because serverless instances don't share memory.
