// Token Safety Scanner — core scan engine.
// Runs on Node 20+ (global fetch). Shared by the Vercel functions, the local
// dev server and the Telegram bot, so every surface returns the same report.

const UA = 'TokenSafetyScanner/2.0 (+https://vercel.com)';

const CHAINS = {
  ethereum: { name: 'Ethereum', goplus: '1', honeypot: '1', dex: 'ethereum', explorer: 'https://etherscan.io/token/', addrExplorer: 'https://etherscan.io/address/' },
  bsc: { name: 'BNB Chain', goplus: '56', honeypot: '56', dex: 'bsc', explorer: 'https://bscscan.com/token/', addrExplorer: 'https://bscscan.com/address/' },
  base: { name: 'Base', goplus: '8453', honeypot: '8453', dex: 'base', explorer: 'https://basescan.org/token/', addrExplorer: 'https://basescan.org/address/' },
  arbitrum: { name: 'Arbitrum', goplus: '42161', honeypot: '42161', dex: 'arbitrum', explorer: 'https://arbiscan.io/token/', addrExplorer: 'https://arbiscan.io/address/' },
  polygon: { name: 'Polygon', goplus: '137', honeypot: null, dex: 'polygon', explorer: 'https://polygonscan.com/token/', addrExplorer: 'https://polygonscan.com/address/' },
  avalanche: { name: 'Avalanche', goplus: '43114', honeypot: null, dex: 'avalanche', explorer: 'https://snowtrace.io/token/', addrExplorer: 'https://snowtrace.io/address/' },
  solana: { name: 'Solana', goplus: 'solana', honeypot: null, dex: 'solana', explorer: 'https://solscan.io/token/', addrExplorer: 'https://solscan.io/account/' },
};

const EVM_RE = /^0x[a-fA-F0-9]{40}$/;
const SOL_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const BURN_ADDRESSES = new Set([
  '0x0000000000000000000000000000000000000000',
  '0x000000000000000000000000000000000000dead',
  '0xdead000000000000000042069420694206942069',
]);

const SEVERITY_WEIGHT = { critical: 60, high: 22, medium: 10, low: 4 };

class ScanError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function addressKind(address) {
  if (EVM_RE.test(address)) return 'evm';
  if (SOL_RE.test(address)) return 'solana';
  return null;
}

async function getJson(url, { timeout = 12000 } = {}) {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(timeout),
  });
  if (!res.ok) throw new Error(`${new URL(url).host} responded ${res.status}`);
  return res.json();
}

const num = (v) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : null;
};
const flag = (v) => v === '1' || v === 1 || v === true;
const short = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '');

// ---------------------------------------------------------------- sources

const dexCache = new Map();
function fetchDexAll(address) {
  const key = address.toLowerCase();
  if (!dexCache.has(key)) {
    const p = getJson(`https://api.dexscreener.com/latest/dex/tokens/${address}`, { timeout: 9000 }).then((d) => d.pairs || []);
    dexCache.set(key, p);
    p.catch(() => {}).finally(() => setTimeout(() => dexCache.delete(key), 30000));
  }
  return dexCache.get(key);
}

async function fetchDexPairs(chain, address) {
  const pairs = await fetchDexAll(address);
  const a = address.toLowerCase();
  return pairs.filter((p) => p.chainId === CHAINS[chain].dex && p.baseToken?.address?.toLowerCase() === a);
}

async function detectChain(address) {
  const kind = addressKind(address);
  if (kind === 'solana') return 'solana';
  if (kind !== 'evm') throw new ScanError('That does not look like a token address. Paste an EVM (0x…) or Solana mint address.');
  try {
    const pairs = await fetchDexAll(address);
    const byChain = {};
    for (const p of pairs) {
      const chain = Object.keys(CHAINS).find((k) => CHAINS[k].dex === p.chainId);
      if (!chain || p.baseToken?.address?.toLowerCase() !== address.toLowerCase()) continue;
      byChain[chain] = (byChain[chain] || 0) + (p.liquidity?.usd || 0);
    }
    const best = Object.entries(byChain).sort((a, b) => b[1] - a[1])[0];
    if (best) return best[0];
  } catch {
    /* fall through to default */
  }
  return 'ethereum';
}

async function fetchGoPlusEvm(chain, address) {
  const id = CHAINS[chain].goplus;
  const data = await getJson(`https://api.gopluslabs.io/api/v1/token_security/${id}?contract_addresses=${address.toLowerCase()}`, { timeout: 15000 });
  const r = data?.result?.[address.toLowerCase()];
  if (!r || Object.keys(r).length === 0) throw new Error('GoPlus has no data for this token');
  return r;
}

async function fetchGoPlusSolana(address) {
  const data = await getJson(`https://api.gopluslabs.io/api/v1/solana/token_security?contract_addresses=${address}`, { timeout: 15000 });
  const r = data?.result?.[address];
  if (!r || Object.keys(r).length === 0) throw new Error('GoPlus has no data for this token');
  return r;
}

async function fetchHoneypot(chain, address) {
  const id = CHAINS[chain].honeypot;
  if (!id) return null;
  return getJson(`https://api.honeypot.is/v2/IsHoneypot?address=${address}&chainID=${id}`, { timeout: 15000 });
}

async function fetchRugCheck(address) {
  return getJson(`https://api.rugcheck.xyz/v1/tokens/${address}/report`, { timeout: 15000 });
}

// ---------------------------------------------------------------- market

function buildMarket(pairs) {
  if (!pairs.length) return null;
  const sorted = [...pairs].sort((a, b) => (b.liquidity?.usd || 0) - (a.liquidity?.usd || 0));
  const p = sorted[0];
  const totalLiquidity = sorted.reduce((s, x) => s + (x.liquidity?.usd || 0), 0);
  const totalVolume = sorted.reduce((s, x) => s + (x.volume?.h24 || 0), 0);
  return {
    priceUsd: num(p.priceUsd),
    priceChange: p.priceChange || {},
    volume24h: totalVolume,
    liquidityUsd: totalLiquidity,
    mainPairLiquidityUsd: p.liquidity?.usd ?? null,
    fdv: p.fdv ?? null,
    marketCap: p.marketCap ?? null,
    txns24h: p.txns?.h24 || null,
    pairCreatedAt: Math.min(...sorted.map((x) => x.pairCreatedAt || Infinity).filter(Number.isFinite)) || null,
    dex: p.dexId,
    pairAddress: p.pairAddress,
    pairUrl: p.url,
    quoteSymbol: p.quoteToken?.symbol,
    pairCount: sorted.length,
    image: p.info?.imageUrl || null,
    websites: (p.info?.websites || []).map((w) => ({ label: w.label || 'Website', url: w.url })),
    socials: (p.info?.socials || []).map((s) => ({ type: s.type, url: s.url })),
    name: p.baseToken?.name,
    symbol: p.baseToken?.symbol,
  };
}

// ---------------------------------------------------------------- checks

function makeChecks() {
  const list = [];
  const add = (group, id, label, status, detail, severity = 'medium') => {
    list.push({ group, id, label, status, detail, severity: status === 'pass' || status === 'unknown' ? null : severity });
  };
  return { list, add };
}

function marketChecks(add, market, poolUsd = null) {
  if (!market) {
    const extra = poolUsd ? ` Only $${fmt(poolUsd)} sits in its launch pool.` : '';
    add('Liquidity', 'dex_liquidity', 'DEX liquidity', 'fail', `No trading pair found on any tracked DEX.${extra}`, 'high');
    return;
  }
  const liq = market.liquidityUsd || 0;
  if (liq < 10000) add('Liquidity', 'dex_liquidity', 'DEX liquidity', 'fail', `Only $${fmt(liq)} of liquidity. Easy to drain or manipulate.`, 'high');
  else if (liq < 50000) add('Liquidity', 'dex_liquidity', 'DEX liquidity', 'warn', `$${fmt(liq)} of liquidity. Thin; large sells will move price.`, 'medium');
  else add('Liquidity', 'dex_liquidity', 'DEX liquidity', 'pass', `$${fmt(liq)} across ${market.pairCount} pair${market.pairCount > 1 ? 's' : ''}.`);

  if (market.pairCreatedAt) {
    const hours = (Date.now() - market.pairCreatedAt) / 36e5;
    const age = hours < 48 ? `${Math.max(1, Math.round(hours))} hours` : `${Math.round(hours / 24)} days`;
    if (hours < 24) add('Liquidity', 'pair_age', 'Trading age', 'warn', `First pair created ${age} ago. Most rugs happen in the first day.`, 'medium');
    else if (hours < 24 * 7) add('Liquidity', 'pair_age', 'Trading age', 'warn', `First pair created ${age} ago.`, 'low');
    else add('Liquidity', 'pair_age', 'Trading age', 'pass', `Trading for ${age}.`);
  }
}

function holderCheck(add, holders, creatorPct) {
  if (!holders.available) {
    add('Holders', 'top10', 'Top 10 holder share', 'unknown', 'Holder data not available.');
  } else if (holders.excludedPct > 90) {
    add('Holders', 'top10', 'Top 10 holder share', 'unknown', `${holders.excludedPct.toFixed(0)}% of supply still sits in the pool, so there is no real distribution to judge yet.`);
  } else {
    const pct = holders.top10Pct;
    const note = holders.excludedNote ? ` ${holders.excludedNote}` : '';
    if (pct > 50) add('Holders', 'top10', 'Top 10 holder share', 'fail', `Top 10 wallets hold ${pct.toFixed(1)}% of supply.${note}`, 'high');
    else if (pct > 25) add('Holders', 'top10', 'Top 10 holder share', 'warn', `Top 10 wallets hold ${pct.toFixed(1)}% of supply.${note}`, 'medium');
    else add('Holders', 'top10', 'Top 10 holder share', 'pass', `Top 10 wallets hold ${pct.toFixed(1)}% of supply.${note}`);
  }
  if (creatorPct != null) {
    if (creatorPct > 10) add('Holders', 'creator_share', 'Creator wallet', 'fail', `Creator still holds ${creatorPct.toFixed(1)}% of supply.`, 'high');
    else if (creatorPct > 3) add('Holders', 'creator_share', 'Creator wallet', 'warn', `Creator holds ${creatorPct.toFixed(1)}% of supply.`, 'low');
    else add('Holders', 'creator_share', 'Creator wallet', 'pass', `Creator holds ${creatorPct.toFixed(2)}% of supply.`);
  }
}

function lpLockCheck(add, pct, market, noun) {
  if (pct == null) return;
  const ageDays = market?.pairCreatedAt ? (Date.now() - market.pairCreatedAt) / 864e5 : 0;
  const mature = ageDays > 90 && (market?.liquidityUsd || 0) > 500000;
  if (pct >= 80) return add('Liquidity', 'lp_lock', 'LP locked or burned', 'pass', `${pct.toFixed(0)}% of ${noun} is locked or burned.`);
  if (mature) return add('Liquidity', 'lp_lock', 'LP locked or burned', 'warn', `${pct.toFixed(0)}% of ${noun} is locked or burned. Lower risk here: the pool is deep and has traded for ${Math.round(ageDays)} days.`, 'low');
  if (pct >= 40) return add('Liquidity', 'lp_lock', 'LP locked or burned', 'warn', `Only ${pct.toFixed(0)}% of ${noun} is locked or burned.`, 'medium');
  add('Liquidity', 'lp_lock', 'LP locked or burned', 'fail', `Only ${pct.toFixed(0)}% of ${noun} is locked or burned. The rest can be pulled.`, 'high');
}

function holderCountCheck(add, n) {
  if (!n) return;
  if (n < 50) add('Holders', 'holder_count', 'Holder count', 'fail', `Only ${n.toLocaleString()} holder${n === 1 ? '' : 's'}. Almost nobody owns this token yet.`, 'medium');
  else if (n < 300) add('Holders', 'holder_count', 'Holder count', 'warn', `Only ${n.toLocaleString()} holders.`, 'low');
  else add('Holders', 'holder_count', 'Holder count', 'pass', `${n.toLocaleString()} holders.`);
}

function evmChecks(g, hp, market, address) {
  const { list, add } = makeChecks();

  // Trading
  const hpIsHoneypot = hp?.honeypotResult?.isHoneypot === true;
  if (flag(g.is_honeypot) || hpIsHoneypot) {
    add('Trading', 'honeypot', 'Honeypot', 'fail', hp?.honeypotResult?.honeypotReason || 'Sells are blocked. You can buy but not sell.', 'critical');
  } else if (hp?.simulationSuccess) {
    add('Trading', 'honeypot', 'Honeypot', 'pass', 'Buy and sell simulation succeeded.');
  } else if (g.is_honeypot === '0') {
    add('Trading', 'honeypot', 'Honeypot', 'pass', 'No honeypot pattern found in contract.');
  } else {
    add('Trading', 'honeypot', 'Honeypot', 'unknown', 'Could not simulate a trade.');
  }

  if (flag(g.cannot_sell_all)) add('Trading', 'sell_all', 'Sell full balance', 'fail', 'Holders cannot sell their entire balance.', 'high');
  if (flag(g.cannot_buy)) add('Trading', 'cannot_buy', 'Buying', 'warn', 'Token cannot be bought right now.', 'medium');

  const sim = hp?.simulationSuccess ? hp.simulationResult : null;
  const buyTax = sim ? sim.buyTax : num(g.buy_tax) != null ? num(g.buy_tax) * 100 : null;
  const sellTax = sim ? sim.sellTax : num(g.sell_tax) != null ? num(g.sell_tax) * 100 : null;
  if (buyTax != null || sellTax != null) {
    const worst = Math.max(buyTax || 0, sellTax || 0);
    const detail = `Buy ${fmtPct(buyTax)} · Sell ${fmtPct(sellTax)}${sim ? ' (simulated)' : ''}`;
    if (worst >= 30) add('Trading', 'tax', 'Buy / sell tax', 'fail', detail, 'critical');
    else if (worst > 10) add('Trading', 'tax', 'Buy / sell tax', 'fail', detail, 'high');
    else if (worst > 5) add('Trading', 'tax', 'Buy / sell tax', 'warn', detail, 'low');
    else add('Trading', 'tax', 'Buy / sell tax', 'pass', detail);
  }

  add('Trading', 'tax_modifiable', 'Tax can be changed', flag(g.slippage_modifiable) ? 'fail' : 'pass',
    flag(g.slippage_modifiable) ? 'Owner can raise taxes at any time, up to 100%.' : 'Tax rate is fixed.', 'high');
  if (flag(g.personal_slippage_modifiable)) add('Trading', 'personal_tax', 'Per-wallet tax', 'fail', 'Owner can set a different tax for specific wallets.', 'high');
  add('Trading', 'pausable', 'Trading can be paused', flag(g.transfer_pausable) ? 'warn' : 'pass',
    flag(g.transfer_pausable) ? 'Owner can pause all transfers.' : 'Transfers cannot be paused.', 'medium');
  add('Trading', 'blacklist', 'Blacklist', flag(g.is_blacklisted) ? 'warn' : 'pass',
    flag(g.is_blacklisted) ? 'Contract can block specific wallets from trading.' : 'No blacklist function.', 'medium');
  if (flag(g.is_whitelisted)) add('Trading', 'whitelist', 'Whitelist', 'warn', 'Only whitelisted wallets may trade in some conditions.', 'low');
  if (flag(g.trading_cooldown)) add('Trading', 'cooldown', 'Trading cooldown', 'warn', 'Wallets must wait between trades.', 'low');
  if (flag(g.anti_whale_modifiable)) add('Trading', 'anti_whale', 'Max transaction limit', 'warn', 'Owner can change the max buy/sell size.', 'low');

  // Contract
  add('Contract', 'open_source', 'Source code verified', flag(g.is_open_source) ? 'pass' : 'fail',
    flag(g.is_open_source) ? 'Contract source is published on the explorer.' : 'Source is not verified, so nobody can audit what it does.', 'high');
  add('Contract', 'proxy', 'Upgradeable proxy', flag(g.is_proxy) ? 'warn' : 'pass',
    flag(g.is_proxy) ? 'Logic can be replaced by the admin after you buy.' : 'Not a proxy contract.', 'medium');
  add('Contract', 'mintable', 'Mint function', flag(g.is_mintable) ? 'fail' : 'pass',
    flag(g.is_mintable) ? 'New tokens can be minted, diluting holders.' : 'Supply is fixed.', 'high');
  if (flag(g.hidden_owner)) add('Contract', 'hidden_owner', 'Hidden owner', 'fail', 'Contract keeps owner powers after appearing renounced.', 'high');
  if (flag(g.selfdestruct)) add('Contract', 'selfdestruct', 'Self-destruct', 'fail', 'Contract can be destroyed, wiping balances.', 'high');
  if (flag(g.external_call)) add('Contract', 'external_call', 'External calls', 'warn', 'Contract calls out to other contracts during transfers.', 'low');

  // Ownership
  const owner = (g.owner_address || '').toLowerCase();
  const renounced = !owner || BURN_ADDRESSES.has(owner);
  add('Ownership', 'renounced', 'Ownership renounced', renounced ? 'pass' : 'warn',
    renounced ? 'No owner can call admin functions.' : `Owner ${short(g.owner_address)} still controls admin functions.`, 'medium');
  if (flag(g.can_take_back_ownership)) add('Ownership', 'reclaim', 'Reclaim ownership', 'fail', 'Ownership can be taken back after renouncing.', 'high');
  if (flag(g.owner_change_balance)) add('Ownership', 'change_balance', 'Owner can edit balances', 'fail', 'Owner can change any wallet balance.', 'critical');
  if (flag(g.honeypot_with_same_creator)) add('Ownership', 'creator_history', 'Creator history', 'fail', 'This deployer has created honeypots before.', 'high');

  // Holders
  const holders = evmHolders(g);
  holderCheck(add, holders, num(g.creator_percent) != null ? num(g.creator_percent) * 100 : null);
  holderCountCheck(add, parseInt(g.holder_count, 10) || hp?.token?.totalHolders || 0);

  // Liquidity
  marketChecks(add, market);
  lpLockCheck(add, evmLpLock(g, address), market, 'the LP supply');
  if (g.is_in_cex?.listed === '1') add('Liquidity', 'cex', 'Listed on exchanges', 'pass', g.is_in_cex.cex_list.slice(0, 4).join(', '));

  return { checks: list, holders };
}

function evmHolders(g) {
  const raw = Array.isArray(g.holders) ? g.holders : [];
  if (!raw.length) return { available: false, list: [], top10Pct: 0 };
  const list = raw.slice(0, 10).map((h) => {
    const addr = (h.address || '').toLowerCase();
    return {
      address: h.address,
      pct: (num(h.percent) || 0) * 100,
      tag: h.tag || (BURN_ADDRESSES.has(addr) ? 'Burn' : ''),
      isContract: flag(h.is_contract),
      isLocked: flag(h.is_locked),
      excluded: BURN_ADDRESSES.has(addr) || flag(h.is_locked),
    };
  });
  const counted = list.filter((h) => !h.excluded);
  const excluded = list.length - counted.length;
  return {
    available: true,
    list,
    excludedPct: list.filter((h) => h.excluded).reduce((s, h) => s + h.pct, 0),
    top10Pct: counted.reduce((s, h) => s + h.pct, 0),
    excludedNote: excluded ? `Burn and locked wallets excluded.` : '',
  };
}

function evmLpLock(g, address) {
  const lps = Array.isArray(g.lp_holders) ? g.lp_holders : [];
  if (!lps.length) return null;
  let locked = 0;
  for (const h of lps) {
    const pct = (num(h.percent) || 0) * 100;
    const a = (h.address || '').toLowerCase();
    if (flag(h.is_locked) || BURN_ADDRESSES.has(a) || a === address.toLowerCase()) locked += pct;
  }
  return Math.min(100, locked);
}

function solanaChecks(gs, rc, market) {
  const { list, add } = makeChecks();
  const status = (o) => (o && typeof o === 'object' ? o.status : o);

  // Authorities
  const mintAuth = rc ? rc.token?.mintAuthority : flag(status(gs?.mintable)) ? 'set' : null;
  const freezeAuth = rc ? rc.token?.freezeAuthority : flag(status(gs?.freezable)) ? 'set' : null;
  if (rc || gs) {
    add('Authorities', 'mint_authority', 'Mint authority', mintAuth ? 'fail' : 'pass',
      mintAuth ? 'Mint authority is active. More tokens can be created.' : 'Mint authority revoked. Supply is fixed.', 'high');
    add('Authorities', 'freeze_authority', 'Freeze authority', freezeAuth ? 'fail' : 'pass',
      freezeAuth ? 'Freeze authority is active. Your tokens can be frozen.' : 'Freeze authority revoked.', 'high');
  }
  const metaMutable = rc ? rc.tokenMeta?.mutable : flag(status(gs?.metadata_mutable));
  if (rc || gs) add('Authorities', 'metadata', 'Metadata locked', metaMutable ? 'warn' : 'pass',
    metaMutable ? 'Name, symbol and image can still be changed.' : 'Metadata is immutable.', 'low');

  // Token-2022 extensions
  if (gs) {
    if (flag(status(gs.balance_mutable_authority))) add('Token program', 'permanent_delegate', 'Permanent delegate', 'fail', 'An authority can move or burn tokens from any wallet.', 'critical');
    if (flag(gs.non_transferable)) add('Token program', 'non_transferable', 'Transferable', 'fail', 'Token cannot be transferred or sold.', 'critical');
    if (Array.isArray(gs.transfer_hook) && gs.transfer_hook.length) add('Token program', 'transfer_hook', 'Transfer hook', 'warn', 'A custom program runs on every transfer and could block sells.', 'medium');
    if (flag(status(gs.closable))) add('Token program', 'closable', 'Mint can be closed', 'warn', 'The mint account can be closed by an authority.', 'medium');
    if (flag(status(gs.transfer_fee_upgradable))) add('Token program', 'fee_upgradable', 'Transfer fee changeable', 'warn', 'Transfer fee can be raised later.', 'medium');
  }
  const feePct = rc?.transferFee?.pct ?? (gs?.transfer_fee?.fee_rate ? num(gs.transfer_fee.fee_rate) * 100 : 0);
  if (feePct > 10) add('Token program', 'transfer_fee', 'Transfer fee', 'fail', `${feePct}% fee on every transfer.`, 'high');
  else if (feePct > 0) add('Token program', 'transfer_fee', 'Transfer fee', 'warn', `${feePct}% fee on every transfer.`, 'low');
  else if (rc || gs) add('Token program', 'transfer_fee', 'Transfer fee', 'pass', 'No transfer fee.');

  // RugCheck findings not already covered above
  if (rc) {
    if (rc.rugged) add('RugCheck', 'rugged', 'Rug pull detected', 'fail', 'RugCheck has flagged this token as rugged.', 'critical');
    const covered = /mint authority|freeze authority|mutable metadata|transfer fee|top 10 holders|single holder|low liquidity|large amount of lp unlocked|lp unlocked/i;
    for (const r of rc.risks || []) {
      if (covered.test(r.name)) continue;
      const level = r.level === 'danger' ? 'fail' : 'warn';
      add('RugCheck', `rc_${r.name}`, r.name, level, r.description || r.value || '', r.level === 'danger' ? 'high' : 'low');
    }
    if (rc.graphInsidersDetected > 0) add('Holders', 'insiders', 'Insider wallets', 'warn', `${rc.graphInsidersDetected} linked insider wallets detected.`, 'medium');
  }

  // Holders
  const holders = solanaHolders(gs, rc);
  const supply = rc?.token?.supply;
  const creatorPct = rc && supply ? (rc.creatorBalance / supply) * 100 : null;
  holderCheck(add, holders, creatorPct);
  holderCountCheck(add, rc?.totalHolders || num(gs?.holder_count) || 0);

  // Launch stage: tokens still on a launchpad bonding curve (pump.fun, Bags, Meteora DBC, LaunchLab…)
  const CURVE = /dbc|pump|curve|launchlab|moonshot|bonk/i;
  const curveMarkets = (rc?.markets || []).filter((m) => CURVE.test(m.marketType || ''));
  const onCurve = curveMarkets.length > 0 && curveMarkets.length === (rc?.markets || []).length;
  if (onCurve) {
    const pad = rc.launchpad?.name ? ` on ${rc.launchpad.name}` : '';
    add('Liquidity', 'launch_stage', 'Launch stage', 'warn', `Still on its launchpad bonding curve${pad}. It has not graduated to a DEX pool, so price swings are extreme and most such tokens never graduate.`, 'high');
  } else if (rc?.launchpad?.name) {
    add('Liquidity', 'launch_stage', 'Launch stage', 'pass', `Launched on ${rc.launchpad.name} and graduated to a DEX pool.`);
  }

  // Liquidity
  marketChecks(add, market, rc?.totalMarketLiquidity || null);
  const lpMarkets = (rc?.markets || []).filter((m) => !CURVE.test(m.marketType || ''));
  if (lpMarkets.length) {
    let lockedUsd = 0, totalUsd = 0;
    for (const m of lpMarkets) {
      const l = m.lp || {};
      const t = (l.quoteUSD || 0) + (l.baseUSD || 0);
      totalUsd += t;
      lockedUsd += t * ((l.lpLockedPct || 0) / 100);
    }
    if (totalUsd > 0) lpLockCheck(add, (lockedUsd / totalUsd) * 100, market, 'pool liquidity');
  }

  return { checks: list, holders };
}

function solanaHolders(gs, rc) {
  if (rc?.topHolders?.length) {
    const known = rc.knownAccounts || {};
    const list = rc.topHolders.slice(0, 10).map((h) => {
      const k = known[h.owner] || known[h.address];
      const isPool = k && /amm|pool|locker|burn|curve/i.test(`${k.type} ${k.name}`);
      return {
        address: h.owner || h.address,
        pct: h.pct || 0,
        tag: k?.name || (h.insider ? 'Insider' : ''),
        isContract: !!isPool,
        isLocked: false,
        insider: !!h.insider,
        excluded: !!isPool,
      };
    });
    const counted = list.filter((h) => !h.excluded);
    return {
      available: true,
      list,
      excludedPct: list.filter((h) => h.excluded).reduce((s, h) => s + h.pct, 0),
      top10Pct: counted.reduce((s, h) => s + h.pct, 0),
      excludedNote: list.length !== counted.length ? 'Liquidity pools excluded.' : '',
    };
  }
  if (gs?.holders?.length) {
    const list = gs.holders.slice(0, 10).map((h) => ({
      address: h.account || h.address,
      pct: (num(h.percent) || 0) * 100,
      tag: h.tag || '',
      isContract: false,
      isLocked: flag(h.is_locked),
      excluded: flag(h.is_locked),
    }));
    return { available: true, list, top10Pct: list.filter((h) => !h.excluded).reduce((s, h) => s + h.pct, 0), excludedNote: '' };
  }
  return { available: false, list: [], top10Pct: 0 };
}

// ---------------------------------------------------------------- verdict

// "No red flags" is not the same as "safe": a token with almost no trading or
// holders can pass every contract check and still be a coin-flip. Cap those.
function confidenceCap({ market, holderCount, poolUsd }) {
  const liq = market?.liquidityUsd ?? poolUsd ?? 0;
  const ageH = market?.pairCreatedAt ? (Date.now() - market.pairCreatedAt) / 36e5 : null;
  const reasons = [];
  if (!market) reasons.push('no DEX trading pair');
  else if (liq < 10000) reasons.push(`only $${fmt(liq)} of liquidity`);
  if (holderCount != null && holderCount < 50) reasons.push(`only ${holderCount} holder${holderCount === 1 ? '' : 's'}`);
  if (reasons.length) return { cap: 35, reason: `Not enough activity to judge: ${reasons.join(', ')}. Treat it as high risk.` };
  if (liq < 50000 || (holderCount != null && holderCount < 300) || (ageH != null && ageH < 24)) {
    return { cap: 60, reason: 'Very early or thinly traded token. Contract checks look fine but there is little history to go on.' };
  }
  return null;
}

function scoreChecks(checks, confidence = null) {
  let score = 100;
  let hasCritical = false;
  for (const c of checks) {
    if (!c.severity) continue;
    const w = SEVERITY_WEIGHT[c.severity] || 0;
    score -= c.status === 'fail' ? w : w / 2;
    if (c.status === 'fail' && c.severity === 'critical') hasCritical = true;
  }
  score = Math.max(0, Math.round(score));
  if (hasCritical) score = Math.min(score, 10);
  const capped = confidence && score > confidence.cap;
  if (capped) score = confidence.cap;
  const level = score >= 75 ? 'safe' : score >= 45 ? 'caution' : 'danger';
  const counts = {
    fail: checks.filter((c) => c.status === 'fail').length,
    warn: checks.filter((c) => c.status === 'warn').length,
    pass: checks.filter((c) => c.status === 'pass').length,
  };
  const order = { critical: 0, high: 1, medium: 2, low: 3 };
  const topIssues = checks
    .filter((c) => c.status === 'fail' || c.status === 'warn')
    .sort((a, b) => (a.status === b.status ? 0 : a.status === 'fail' ? -1 : 1) || order[a.severity] - order[b.severity])
    .slice(0, 4)
    .map((c) => ({ label: c.label, detail: c.detail, status: c.status, severity: c.severity }));
  const summary = capped
    ? confidence.reason
    : level === 'danger'
      ? hasCritical
        ? 'Critical red flag found. Treat this token as a likely scam.'
        : 'Several serious risks found. Be very careful with this token.'
      : level === 'caution'
        ? 'Some risks found. Read the flagged checks before you buy.'
        : counts.warn
          ? 'No major red flags. A few minor items are worth a look.'
          : 'No red flags found in the checks we ran.';
  return { score, level, summary, counts, topIssues, capped: !!capped };
}

// ---------------------------------------------------------------- main

async function scanToken({ address, chain }) {
  address = String(address || '').trim();
  const kind = addressKind(address);
  if (!kind) throw new ScanError('That does not look like a token address. Paste an EVM (0x…) or Solana mint address.');

  if (!chain || chain === 'auto') chain = await detectChain(address);
  if (!CHAINS[chain]) throw new ScanError(`Unsupported chain "${chain}".`);
  if (chain === 'solana' && kind !== 'solana') throw new ScanError('That is an EVM address. Pick an EVM chain or use auto-detect.');
  if (chain !== 'solana' && kind !== 'evm') throw new ScanError('That is a Solana address. Switch the chain to Solana or use auto-detect.');

  const sources = [];
  const track = (name, promise) =>
    promise.then(
      (v) => { sources.push({ name, ok: v != null }); return v; },
      (e) => { sources.push({ name, ok: false, error: e.message }); return null; },
    );

  let checks, holders, token, simulation = null;
  const pairsP = track('DexScreener', fetchDexPairs(chain, address));

  if (chain === 'solana') {
    const [gs, rc, pairs] = await Promise.all([
      track('GoPlus', fetchGoPlusSolana(address)),
      track('RugCheck', fetchRugCheck(address)),
      pairsP,
    ]);
    if (!gs && !rc && !pairs?.length) throw new ScanError('No data found for this mint on Solana. Check the address.', 404);
    const market = buildMarket(pairs || []);
    ({ checks, holders } = solanaChecks(gs, rc, market));
    token = {
      name: rc?.tokenMeta?.name || gs?.metadata?.name || market?.name || 'Unknown token',
      symbol: rc?.tokenMeta?.symbol || gs?.metadata?.symbol || market?.symbol || '???',
      decimals: rc?.token?.decimals ?? null,
      totalSupply: gs?.total_supply || (rc?.token ? rc.token.supply / 10 ** rc.token.decimals : null),
      holderCount: rc?.totalHolders || num(gs?.holder_count),
      image: market?.image || rc?.fileMeta?.image || null,
      creator: rc?.creator || null,
      poolUsd: rc?.totalMarketLiquidity || null,
      market,
    };
  } else {
    const [g, hp, pairs] = await Promise.all([
      track('GoPlus', fetchGoPlusEvm(chain, address)),
      CHAINS[chain].honeypot ? track('Honeypot.is', fetchHoneypot(chain, address)) : Promise.resolve(null),
      pairsP,
    ]);
    if (!g && !hp && !pairs?.length) throw new ScanError(`No data found for this contract on ${CHAINS[chain].name}. Check the address or pick another chain.`, 404);
    const market = buildMarket(pairs || []);
    ({ checks, holders } = evmChecks(g || {}, hp, market, address));
    if (hp?.simulationSuccess) {
      simulation = {
        source: 'Honeypot.is',
        isHoneypot: !!hp.honeypotResult?.isHoneypot,
        buyTax: hp.simulationResult?.buyTax ?? null,
        sellTax: hp.simulationResult?.sellTax ?? null,
        transferTax: hp.simulationResult?.transferTax ?? null,
        buyGas: hp.simulationResult?.buyGas ?? null,
        sellGas: hp.simulationResult?.sellGas ?? null,
        holdersTested: num(hp.holderAnalysis?.holders),
        holdersFailed: num(hp.holderAnalysis?.failed),
      };
    }
    token = {
      name: g?.token_name || hp?.token?.name || market?.name || 'Unknown token',
      symbol: g?.token_symbol || hp?.token?.symbol || market?.symbol || '???',
      decimals: hp?.token?.decimals ?? null,
      totalSupply: g?.total_supply || null,
      holderCount: num(g?.holder_count) || hp?.token?.totalHolders || null,
      image: market?.image || null,
      creator: g?.creator_address || null,
      owner: g?.owner_address || null,
      market,
    };
  }

  const market = token.market;
  delete token.market;
  const verdict = scoreChecks(checks, confidenceCap({ market, holderCount: token.holderCount != null ? Number(token.holderCount) : null, poolUsd: token.poolUsd }));
  delete token.poolUsd;
  return {
    address,
    chain: { id: chain, name: CHAINS[chain].name },
    links: {
      explorer: CHAINS[chain].explorer + address,
      addressExplorer: CHAINS[chain].addrExplorer,
      dexscreener: market?.pairUrl || `https://dexscreener.com/${CHAINS[chain].dex}/${address}`,
    },
    token,
    market,
    verdict,
    checks,
    holders,
    simulation,
    sources,
    scannedAt: new Date().toISOString(),
  };
}

function fmt(n) {
  if (n == null || !Number.isFinite(n)) return '—';
  const a = Math.abs(n);
  if (a >= 1e9) return (n / 1e9).toFixed(2) + 'B';
  if (a >= 1e6) return (n / 1e6).toFixed(2) + 'M';
  if (a >= 1e3) return (n / 1e3).toFixed(1) + 'K';
  return n.toFixed(0);
}
function fmtPct(n) {
  return n == null ? '—' : `${(+n).toFixed(n % 1 ? 1 : 0)}%`;
}

module.exports = { scanToken, detectChain, addressKind, ScanError, CHAINS, fmt };
