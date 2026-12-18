(() => {
  "use strict";

  const API = "/api";
  const RECENT_KEY = "tss-recent-v2";
  const $ = (s, el = document) => el.querySelector(s);

  const form = $("#scan-form");
  const input = $("#address");
  const chainSel = $("#chain");
  const btn = $("#scan-btn");
  const area = $("#report-area");
  const formError = $("#form-error");

  let current = null;
  let checkFilter = "issues";
  let inflight = null;

  // ------------------------------------------------------------ helpers
  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const safeUrl = (u) => (/^https?:\/\//i.test(u || "") ? esc(u) : null);
  const short = (a, n = 6) => (a && a.length > n * 2 + 1 ? `${a.slice(0, n)}…${a.slice(-4)}` : a || "");

  const ICON = {
    pass: '<svg viewBox="0 0 24 24"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>',
    fail: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>',
    warn: '<svg viewBox="0 0 24 24"><path d="M12 6v7"/><path d="M12 17.5v.5"/></svg>',
    unknown: '<svg viewBox="0 0 24 24"><path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6"/><path d="M12 17.5v.5"/></svg>',
    copy: '<svg viewBox="0 0 24 24"><rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6.5A2.5 2.5 0 0 0 13.5 4h-7A2.5 2.5 0 0 0 4 6.5v7A2.5 2.5 0 0 0 6.5 16H8"/></svg>',
    ext: '<svg viewBox="0 0 24 24"><path d="M14 4h6v6"/><path d="M20 4 11 13"/><path d="M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/></svg>',
    chart: '<svg viewBox="0 0 24 24"><path d="M4 19h16"/><path d="m5 15 4-5 4 3 6-7"/></svg>',
    globe: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.5 2.6 3.5 5.5 3.5 8.5s-1 5.9-3.5 8.5c-2.5-2.6-3.5-5.5-3.5-8.5s1-5.9 3.5-8.5z"/></svg>',
    x: '<svg viewBox="0 0 24 24" style="fill:currentColor;stroke:none"><path d="M17.75 3h3.07l-6.7 7.66L22 21h-6.17l-4.83-6.32L5.5 21H2.42l7.17-8.2L2 3h6.32l4.37 5.78L17.75 3Zm-1.08 16.2h1.7L7.4 4.73H5.58L16.67 19.2Z"/></svg>',
    send: '<svg viewBox="0 0 24 24"><path d="M21 4 3 11l6 2.5L11.5 20 21 4z"/><path d="m9 13.5 4-3"/></svg>',
    share: '<svg viewBox="0 0 24 24"><path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1 1"/><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1-1"/></svg>',
    refresh: '<svg viewBox="0 0 24 24"><path d="M20 11a8 8 0 0 0-14.3-4.9L4 8"/><path d="M4 4v4h4"/><path d="M4 13a8 8 0 0 0 14.3 4.9L20 16"/><path d="M20 20v-4h-4"/></svg>',
    search: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
  };
  const st = (status) => `<span class="st ${status}" aria-label="${status}">${ICON[status] || ICON.unknown}</span>`;

  function compact(n, prefix = "") {
    if (n == null || !isFinite(n)) return "—";
    const a = Math.abs(n);
    const f = (v, s) => prefix + v.toFixed(v >= 100 ? 0 : v >= 10 ? 1 : 2) + s;
    if (a >= 1e12) return f(n / 1e12, "T");
    if (a >= 1e9) return f(n / 1e9, "B");
    if (a >= 1e6) return f(n / 1e6, "M");
    if (a >= 1e3) return f(n / 1e3, "K");
    return prefix + n.toFixed(a >= 1 ? 0 : 2);
  }

  // $0.0₅1905 style for tiny prices
  function priceHtml(p) {
    if (p == null || !isFinite(p)) return "—";
    if (p >= 1) return "$" + p.toLocaleString("en-US", { maximumFractionDigits: p >= 1000 ? 2 : 4 });
    if (p >= 0.001) return "$" + p.toFixed(5).replace(/0+$/, "");
    const zeros = Math.floor(-Math.log10(p));
    const digits = (p * 10 ** (zeros + 1)).toFixed(3).replace(".", "").slice(0, 4).replace(/0+$/, "") || "0";
    return `$0.0<sub>${zeros}</sub>${digits}`;
  }

  const pct = (n, d = 2) => (n == null || !isFinite(n) ? "—" : `${n > 0 ? "+" : ""}${(+n).toFixed(d)}%`);
  const dir = (n) => (n > 0 ? "up" : n < 0 ? "down" : "flat");

  function ago(ts) {
    if (!ts) return "—";
    const h = (Date.now() - ts) / 36e5;
    if (h < 1) return `${Math.max(1, Math.round(h * 60))} min`;
    if (h < 48) return `${Math.round(h)} h`;
    const d = h / 24;
    if (d < 60) return `${Math.round(d)} days`;
    if (d < 730) return `${Math.round(d / 30.4)} months`;
    return `${(d / 365).toFixed(1)} years`;
  }

  function toast(msg) {
    const t = $("#toast");
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => t.classList.remove("show"), 1800);
  }

  async function copy(text, label = "Copied") {
    try {
      await navigator.clipboard.writeText(text);
      toast(label);
    } catch {
      toast("Copy failed");
    }
  }

  // ------------------------------------------------------------ theme
  $("#theme-toggle").addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    localStorage.setItem("tss-theme", next);
    document.querySelector('meta[name="theme-color"]').content = next === "dark" ? "#08090b" : "#f6f6f3";
    if (current) renderChart(current); // re-theme the embed
  });
  $("#year").textContent = new Date().getFullYear();

  // ------------------------------------------------------------ recent scans
  const getRecent = () => {
    try { return JSON.parse(localStorage.getItem(RECENT_KEY)) || []; } catch { return []; }
  };
  function saveRecent(r) {
    const list = getRecent().filter((x) => x.address.toLowerCase() !== r.address.toLowerCase());
    list.unshift({ address: r.address, chain: r.chain.id, chainName: r.chain.name, name: r.token.name, symbol: r.token.symbol, score: r.verdict.score, level: r.verdict.level, image: r.token.image });
    localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 8)));
  }
  function renderRecent() {
    const list = getRecent();
    $("#recent").hidden = !list.length;
    $("#recent-list").innerHTML = list
      .map(
        (r) => `<li><button type="button" data-chain="${esc(r.chain)}" data-address="${esc(r.address)}">
          ${avatar(r.image, r.symbol, 30)}
          <span style="min-width:0"><span class="r-name">${esc(r.name)}</span><br><span class="r-meta">${esc(r.symbol)} · ${esc(r.chainName)}</span></span>
          <span class="r-score" style="color:var(--${esc(r.level)})">${+r.score}</span>
        </button></li>`
      )
      .join("");
  }
  $("#clear-recent").addEventListener("click", () => {
    localStorage.removeItem(RECENT_KEY);
    renderRecent();
  });

  function avatar(img, symbol, size = 52) {
    const style = size !== 52 ? ` style="width:${size}px;height:${size}px;border-radius:${Math.round(size / 3.6)}px;font-size:${Math.round(size / 2.8)}px"` : "";
    const initials = String(symbol || "").replace(/[^a-z0-9]/gi, "").slice(0, 2).toUpperCase() || "?";
    const src = safeUrl(img);
    return `<span class="avatar"${style}>${src ? `<img src="${src}" alt="" loading="lazy" onerror="this.replaceWith(document.createTextNode('${initials}'))">` : initials}</span>`;
  }

  // ------------------------------------------------------------ scan flow
  function validate(addr) {
    return /^0x[a-fA-F0-9]{40}$/.test(addr) || /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(addr);
  }

  function setBusy(busy) {
    btn.disabled = busy;
    btn.innerHTML = busy ? '<span class="spinner" aria-hidden="true"></span><span>Scanning</span>' : `${ICON.search}<span>Scan</span>`;
  }

  async function scan(address, chain = "auto", { push = true } = {}) {
    address = address.trim();
    formError.hidden = true;
    if (!validate(address)) {
      formError.textContent = "That doesn't look like a token address. Paste a 0x… contract or a Solana mint address.";
      formError.hidden = false;
      input.focus();
      return;
    }
    input.value = address;
    chainSel.value = chain;
    if (push) history.pushState({ address, chain }, "", `/?chain=${encodeURIComponent(chain)}&address=${encodeURIComponent(address)}`);

    inflight?.abort();
    const ctrl = (inflight = new AbortController());
    document.body.classList.add("has-report");
    renderLoading(address);
    setBusy(true);

    try {
      const res = await fetch(`${API}/scan?chain=${encodeURIComponent(chain)}&address=${encodeURIComponent(address)}`, { signal: ctrl.signal });
      const data = await res.json().catch(() => ({ error: "The server sent an unreadable response." }));
      if (!res.ok) throw new Error(data.error || `Scan failed (${res.status})`);
      current = data;
      if (chain === "auto") {
        chainSel.value = data.chain.id;
        history.replaceState({ address, chain: data.chain.id }, "", `/?chain=${data.chain.id}&address=${encodeURIComponent(address)}`);
      }
      saveRecent(data);
      renderReport(data);
      document.title = `${data.token.symbol} · ${data.verdict.score}/100 · Token Safety Scanner`;
    } catch (err) {
      if (err.name === "AbortError") return;
      renderError(err.message, address, chain);
    } finally {
      if (inflight === ctrl) setBusy(false);
    }
  }

  function goHome({ push = true } = {}) {
    inflight?.abort();
    current = null;
    area.innerHTML = "";
    document.body.classList.remove("has-report");
    document.title = "Token Safety Scanner · Rug check any token";
    input.value = "";
    chainSel.value = "auto";
    setBusy(false);
    renderRecent();
    if (push) history.pushState({}, "", "/");
  }

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    scan(input.value, chainSel.value);
  });
  input.addEventListener("paste", () => setTimeout(() => validate(input.value.trim()) && scan(input.value, chainSel.value), 0));

  document.addEventListener("click", (e) => {
    const pick = e.target.closest("[data-address][data-chain]");
    if (pick && !pick.closest("#report-area")) {
      scan(pick.dataset.address, pick.dataset.chain);
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    const brand = e.target.closest(".brand");
    if (brand) {
      e.preventDefault();
      goHome();
      return;
    }
    const home = e.target.closest("[data-home-link]");
    if (home && document.body.classList.contains("has-report")) {
      e.preventDefault();
      goHome();
      setTimeout(() => $("#how").scrollIntoView({ behavior: "smooth" }), 30);
    }
  });

  window.addEventListener("popstate", () => {
    const p = new URLSearchParams(location.search);
    if (p.get("address")) scan(p.get("address"), p.get("chain") || "auto", { push: false });
    else goHome({ push: false });
  });

  // ------------------------------------------------------------ render: states
  function renderLoading(address) {
    const line = (w, h = 14) => `<div class="skel" style="width:${w};height:${h}px"></div>`;
    area.innerHTML = `
      <div class="loading-note"><span class="spinner"></span>Scanning <code class="mono">${esc(short(address, 8))}</code>: simulating trades, reading contract and holders…</div>
      <div class="report" aria-busy="true">
        <div class="col">
          <div class="card card-pad" style="display:flex;gap:16px;align-items:center"><div class="skel" style="width:52px;height:52px;border-radius:14px"></div><div style="flex:1;display:grid;gap:8px">${line("40%", 20)}${line("60%")}</div></div>
          <div class="card card-pad" style="display:flex;gap:26px;align-items:center"><div class="skel" style="width:136px;height:136px;border-radius:50%"></div><div style="flex:1;display:grid;gap:10px">${line("22%")}${line("80%", 20)}${line("50%")}</div></div>
          <div class="card card-pad" style="display:grid;gap:14px">${Array.from({ length: 6 }, (_, i) => line(`${92 - i * 7}%`)).join("")}</div>
        </div>
        <div class="col side"><div class="card card-pad" style="display:grid;gap:12px">${line("50%", 30)}${line("100%", 34)}${line("100%", 110)}</div></div>
      </div>`;
  }

  function renderError(message, address, chain) {
    area.innerHTML = `
      <div class="card error-card">
        ${st("fail")}
        <h2>Couldn't scan this token</h2>
        <p>${esc(message)}</p>
        <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap">
          <button class="btn" type="button" id="retry">${ICON.refresh} Try again</button>
          ${chain !== "auto" ? `<button class="btn" type="button" id="retry-auto">Try auto-detect</button>` : ""}
        </div>
      </div>`;
    $("#retry").onclick = () => scan(address, chain);
    const ra = $("#retry-auto");
    if (ra) ra.onclick = () => scan(address, "auto");
  }

  // ------------------------------------------------------------ render: report
  function renderReport(r) {
    area.innerHTML = `
      <div class="report">
        <div class="col">
          ${tokenHeader(r)}
          ${verdictCard(r)}
          <section class="card o-checks" id="checks-card"></section>
          ${r.market?.pairAddress ? `<section class="card o-chart"><div class="card-head"><h2>Price chart</h2><a class="btn" href="${safeUrl(r.market.pairUrl) || "#"}" target="_blank" rel="noopener">${ICON.chart} DexScreener</a></div><div class="chart-frame" id="chart"></div></section>` : ""}
          ${holdersCard(r)}
        </div>
        <aside class="col side">
          ${marketCard(r)}
          ${simulationCard(r)}
          ${sourcesCard(r)}
        </aside>
      </div>`;

    renderChecks(r);
    renderChart(r);

    area.querySelectorAll("[data-copy]").forEach((b) => (b.onclick = () => copy(b.dataset.copy, b.dataset.label || "Address copied")));
    $("#share-btn").onclick = () => copy(location.href, "Link copied");
    $("#rescan-btn").onclick = () => scan(r.address, r.chain.id, { push: false });

    requestAnimationFrame(() => {
      const arc = $(".gauge .arc");
      if (arc) arc.style.strokeDashoffset = arc.dataset.target;
    });
  }

  function tokenHeader(r) {
    const t = r.token;
    const m = r.market || {};
    const links = [`<a class="btn" href="${safeUrl(r.links.explorer)}" target="_blank" rel="noopener">${ICON.ext} Explorer</a>`];
    for (const w of (m.websites || []).slice(0, 1)) if (safeUrl(w.url)) links.push(`<a class="btn" href="${safeUrl(w.url)}" target="_blank" rel="noopener nofollow">${ICON.globe} Website</a>`);
    for (const s of m.socials || []) {
      if (!safeUrl(s.url)) continue;
      if (s.type === "twitter") links.push(`<a class="btn" href="${safeUrl(s.url)}" target="_blank" rel="noopener nofollow" aria-label="X / Twitter">${ICON.x}</a>`);
      if (s.type === "telegram") links.push(`<a class="btn" href="${safeUrl(s.url)}" target="_blank" rel="noopener nofollow" aria-label="Telegram">${ICON.send}</a>`);
    }
    return `
      <section class="card card-pad token-head">
        ${avatar(t.image, t.symbol)}
        <div class="token-id">
          <div class="token-title"><h1>${esc(t.name)}</h1><span class="pill">${esc(t.symbol)}</span><span class="pill">${esc(r.chain.name)}</span></div>
          <div class="addr-row"><code>${esc(r.address)}</code><button class="copy" type="button" data-copy="${esc(r.address)}" aria-label="Copy address">${ICON.copy}</button></div>
        </div>
        <div class="token-links">${links.join("")}</div>
      </section>`;
  }

  function verdictCard(r) {
    const v = r.verdict;
    const C = 2 * Math.PI * 58;
    const color = `var(--${v.level})`;
    const word = { safe: "Low risk", caution: "Caution", danger: "High risk" }[v.level];
    const issues = v.topIssues
      .map((i) => `<li>${st(i.status)}<div><b>${esc(i.label)}</b> <span>· ${esc(i.detail)}</span></div></li>`)
      .join("");
    return `
      <section class="card card-pad o-verdict">
        <div class="verdict">
          <div class="gauge" role="img" aria-label="Safety score ${v.score} out of 100">
            <svg viewBox="0 0 136 136"><circle class="track" cx="68" cy="68" r="58" stroke-width="10"/><circle class="arc" cx="68" cy="68" r="58" stroke-width="10" stroke="${color}" stroke-dasharray="${C}" stroke-dashoffset="${C}" data-target="${C * (1 - v.score / 100)}"/></svg>
            <div class="gauge-num"><div><strong>${v.score}</strong><span>of 100</span></div></div>
          </div>
          <div>
            <span class="level ${v.level}">${word}</span>
            <h2>${esc(v.summary)}</h2>
            <div class="counts">
              <span><i style="background:var(--danger)"></i>${v.counts.fail} failed</span>
              <span><i style="background:var(--caution)"></i>${v.counts.warn} warning${v.counts.warn === 1 ? "" : "s"}</span>
              <span><i style="background:var(--safe)"></i>${v.counts.pass} passed</span>
            </div>
          </div>
          ${issues ? `<ul class="top-issues">${issues}</ul>` : ""}
        </div>
      </section>`;
  }

  function renderChecks(r) {
    const card = $("#checks-card");
    const issues = r.checks.filter((c) => c.status === "fail" || c.status === "warn");
    if (!issues.length && checkFilter === "issues") checkFilter = "all";
    const shown = checkFilter === "issues" ? issues : r.checks;
    const order = { fail: 0, warn: 1, unknown: 2, pass: 3 };
    const groups = {};
    for (const c of shown) (groups[c.group] ||= []).push(c);
    const sevLabel = { critical: "Critical", high: "High", medium: "Medium", low: "Low" };

    const body = Object.entries(groups)
      .map(
        ([g, list]) => `<div class="group"><h3>${esc(g)}</h3>${list
          .sort((a, b) => order[a.status] - order[b.status])
          .map(
            (c) => `<div class="check">${st(c.status)}<div class="label">${esc(c.label)}</div><div class="detail"><span>${esc(c.detail)}</span>${c.status !== "pass" && c.severity ? `<span class="sev sev-${c.severity}">${sevLabel[c.severity]}</span>` : ""}</div></div>`
          )
          .join("")}</div>`
      )
      .join("");

    card.innerHTML = `
      <div class="card-head">
        <div><h2>Security checks</h2><div class="sub">${r.checks.length} checks run</div></div>
        <div class="seg" role="group" aria-label="Filter checks">
          <button type="button" data-f="issues" aria-pressed="${checkFilter === "issues"}">Issues (${issues.length})</button>
          <button type="button" data-f="all" aria-pressed="${checkFilter === "all"}">All</button>
        </div>
      </div>
      ${body || `<div class="checks-empty">${st("pass")}<p style="margin-top:8px">No issues found. Switch to “All” to see every check.</p></div>`}
      <div style="height:6px"></div>`;
    card.querySelectorAll("[data-f]").forEach((b) => (b.onclick = () => { checkFilter = b.dataset.f; renderChecks(r); }));
  }

  function renderChart(r) {
    const box = $("#chart");
    if (!box || !r.market?.pairAddress) return;
    const theme = document.documentElement.dataset.theme;
    const dexChain = { bsc: "bsc", ethereum: "ethereum", base: "base", arbitrum: "arbitrum", polygon: "polygon", avalanche: "avalanche", solana: "solana" }[r.chain.id];
    const src = `https://dexscreener.com/${dexChain}/${encodeURIComponent(r.market.pairAddress)}?embed=1&loadChartSettings=0&trades=0&tabs=0&info=0&chartLeftToolbar=0&chartDefaultOnMobile=1&chartTheme=${theme}&theme=${theme}&chartStyle=1&chartType=usd&interval=15`;
    box.innerHTML = `<iframe title="${esc(r.token.symbol)} price chart" src="${src}" loading="lazy" referrerpolicy="no-referrer"></iframe>`;
  }

  function holdersCard(r) {
    const h = r.holders;
    if (!h?.available || !h.list.length) return "";
    const palette = ["#6ea8ff", "#a78bfa", "#f472b6", "#fb923c", "#facc15", "#4ade80", "#2dd4bf", "#38bdf8", "#c084fc", "#f87171"];
    const max = Math.max(...h.list.map((x) => x.pct), 1);
    const segs = h.list.map((x, i) => `<span title="#${i + 1} · ${x.pct.toFixed(2)}%" style="width:${x.pct}%;background:${x.excluded ? "var(--text-3)" : palette[i]}"></span>`).join("");
    const rows = h.list
      .map(
        (x, i) => `<tr class="${x.excluded ? "excluded" : ""}">
          <td class="rank">${i + 1}</td>
          <td><a href="${safeUrl(r.links.addressExplorer + x.address)}" target="_blank" rel="noopener">${esc(short(x.address))}</a>${x.tag ? `<span class="tag">${esc(x.tag)}</span>` : ""}${x.insider ? `<span class="tag" style="color:var(--caution)">insider</span>` : ""}</td>
          <td><div class="share"><span class="bar"><i style="width:${(x.pct / max) * 100}%;${x.excluded ? "" : `background:${palette[i]}`}"></i></span><span class="num">${x.pct.toFixed(2)}%</span></div></td>
        </tr>`
      )
      .join("");
    const lvl = h.top10Pct > 50 ? "danger" : h.top10Pct > 25 ? "caution" : "safe";
    return `
      <section class="card o-holders">
        <div class="card-head">
          <div><h2>Top holders</h2><div class="sub">${h.excludedNote ? esc(h.excludedNote) + " " : ""}${r.token.holderCount ? `${Number(r.token.holderCount).toLocaleString()} holders total` : ""}</div></div>
          <span class="level ${lvl}" style="text-transform:none;letter-spacing:0">Top 10: ${h.top10Pct.toFixed(1)}%</span>
        </div>
        <div style="height:14px"></div>
        <div class="stack" aria-hidden="true">${segs}</div>
        <table class="htable"><thead><tr><th>#</th><th>Wallet</th><th style="text-align:right">Share of supply</th></tr></thead><tbody>${rows}</tbody></table>
      </section>`;
  }

  function marketCard(r) {
    const m = r.market;
    if (!m) {
      return `<section class="card card-pad o-market"><h2 style="font-size:15px;font-weight:600">Market</h2><p class="note">No DEX trading pair found for this token, so there is no price or liquidity data.</p></section>`;
    }
    const pc = m.priceChange || {};
    const tx = m.txns24h;
    const total = tx ? tx.buys + tx.sells : 0;
    const buyPct = total ? (tx.buys / total) * 100 : 50;
    const chg = (k, l) => `<div><small>${l}</small><b class="${dir(pc[k])}">${pc[k] == null ? "—" : pct(pc[k], 1)}</b></div>`;
    return `
      <section class="card card-pad o-market">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px">
          <span class="muted" style="font-size:13px">Price</span>
          ${pc.h24 != null ? `<span class="chg ${dir(pc.h24)}">${pct(pc.h24)} 24h</span>` : ""}
        </div>
        <div class="price" style="margin-top:4px">${priceHtml(m.priceUsd)}</div>
        <div class="changes">${chg("m5", "5m")}${chg("h1", "1h")}${chg("h6", "6h")}${chg("h24", "24h")}</div>
        <dl class="stats">
          <div><dt>Liquidity</dt><dd>${compact(m.liquidityUsd, "$")}</dd></div>
          <div><dt>Market cap</dt><dd>${compact(m.marketCap, "$")}</dd></div>
          <div><dt>FDV</dt><dd>${compact(m.fdv, "$")}</dd></div>
          <div><dt>Volume 24h</dt><dd>${compact(m.volume24h, "$")}</dd></div>
          <div><dt>Holders</dt><dd>${r.token.holderCount ? compact(+r.token.holderCount) : "—"}</dd></div>
          <div><dt>Trading for</dt><dd>${ago(m.pairCreatedAt)}</dd></div>
        </dl>
        ${tx ? `<div class="flow"><div class="flow-head"><span>Buys <b>${tx.buys.toLocaleString()}</b></span><span>24h txns</span><span><b>${tx.sells.toLocaleString()}</b> Sells</span></div><div class="flow-bar"><span class="b" style="width:${buyPct}%"></span><span class="s" style="width:${100 - buyPct}%"></span></div></div>` : ""}
        <div class="pool"><span>Main pool: ${esc(m.dex || "")} · ${esc(r.token.symbol)}/${esc(m.quoteSymbol || "")}</span><span>${m.pairCount} pool${m.pairCount === 1 ? "" : "s"}</span></div>
      </section>`;
  }

  function simulationCard(r) {
    const s = r.simulation;
    if (!s) return "";
    const t = (n) => (n == null ? "—" : `${(+n).toFixed(n % 1 ? 2 : 0)}%`);
    const color = (n) => (n > 10 ? "var(--danger)" : n > 5 ? "var(--caution)" : "inherit");
    return `
      <section class="card card-pad o-sim">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
          <h2 style="font-size:15px;font-weight:600">Trade simulation</h2>
          ${s.isHoneypot ? `<span class="level danger">Honeypot</span>` : `<span class="level safe">Sell works</span>`}
        </div>
        <ul class="kv">
          <li><span>Buy tax</span><b style="color:${color(s.buyTax)}">${t(s.buyTax)}</b></li>
          <li><span>Sell tax</span><b style="color:${color(s.sellTax)}">${t(s.sellTax)}</b></li>
          <li><span>Transfer tax</span><b>${t(s.transferTax)}</b></li>
          ${s.buyGas ? `<li><span>Gas (buy / sell)</span><b>${(+s.buyGas).toLocaleString()} / ${(+s.sellGas).toLocaleString()}</b></li>` : ""}
        </ul>
        ${s.holdersTested ? `<p class="note">${(s.holdersTested - (s.holdersFailed || 0)).toLocaleString()} of ${s.holdersTested.toLocaleString()} sampled holders could sell. Simulated by ${esc(s.source)}.</p>` : `<p class="note">Simulated by ${esc(s.source)}.</p>`}
      </section>`;
  }

  function sourcesCard(r) {
    const when = new Date(r.scannedAt);
    return `
      <section class="card card-pad o-sources">
        <h2 style="font-size:15px;font-weight:600;margin-bottom:10px">Data sources</h2>
        <ul class="sources">${r.sources
          .map((s) => `<li class="${s.ok ? "" : "off"}" ${s.error ? `title="${esc(s.error)}"` : ""}><i></i>${esc(s.name)}${s.ok ? "" : " · unavailable"}</li>`)
          .join("")}</ul>
        <p class="note">Scanned ${when.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}. Automated signals only, not financial advice.</p>
        <div class="side-actions">
          <button class="btn" type="button" id="rescan-btn">${ICON.refresh} Rescan</button>
          <button class="btn" type="button" id="share-btn">${ICON.share} Copy link</button>
        </div>
      </section>`;
  }

  // ------------------------------------------------------------ boot
  renderRecent();
  fetch(`${API}/health`)
    .then((r) => r.json())
    .then((h) => {
      if (h.telegramUrl) {
        const a = $("#bot-link");
        a.href = h.telegramUrl;
        a.hidden = false;
      }
    })
    .catch(() => {});

  const params = new URLSearchParams(location.search);
  if (params.get("address")) scan(params.get("address"), params.get("chain") || "auto", { push: false });
})();
