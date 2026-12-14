/* Sentinel — Solana long-tail token risk agent.
 * Single-page app, no build step. Talks to CoinGecko (live data) and to
 * public Solana RPC endpoints. Read-only: it never asks for a private key
 * or seed phrase and never moves money.
 */
'use strict';

/* ---------------- utils ---------------- */
const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtUsd = (v, d) => {
  if (v === null || v === undefined || !isFinite(v)) return '—';
  if (Math.abs(v) >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
  if (Math.abs(v) >= 1e6) return '$' + (v / 1e6).toFixed(2) + 'M';
  if (Math.abs(v) >= 1e3) return '$' + (v / 1e3).toFixed(2) + 'K';
  if (Math.abs(v) >= 1) return '$' + v.toFixed(2);
  if (Math.abs(v) > 0) return '$' + v.toPrecision(3);
  return '$0';
};
const fmtPct = (v) => (v === null || v === undefined || !isFinite(v)) ? '—' : (v >= 0 ? '+' : '') + v.toFixed(1) + '%';
const fmtNum = (v) => (v === null || v === undefined || !isFinite(v)) ? '—' : Math.round(v).toLocaleString('en-US');
const shortAddr = (a) => (a && a.length > 12) ? a.slice(0, 6) + '…' + a.slice(-4) : (a || '');
const isBase58Addr = (s) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test((s || '').trim());
const nowTime = () => new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/* ---------------- state ---------------- */
const CFG = window.SENTINEL_CONFIG || {};
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private mode */ } }
};

const state = {
  key: store.get('sentinel_cg_key', CFG.coingeckoApiKey || ''),
  keyType: store.get('sentinel_cg_key_type', CFG.coingeckoApiKeyType || 'demo'),
  keyInvalid: false,
  queueDepth: 0,
  lastFetchAt: null,
  rateLimitedUntil: 0,
  rpcInUse: CFG.solanaRpcs ? CFG.solanaRpcs[0] : '',
  rpcIndex: 0,
  watchlist: store.get('sentinel_watchlist', []),
  alerts: store.get('sentinel_alerts', []),
  history: store.get('sentinel_history', []),
  lastAnalysis: null,
  scanResults: []
};

/* ---------------- CoinGecko client ----------------
 * Keyless public endpoints are rate-limited (roughly 5-15 calls/min and
 * token_price allows only 1 contract address per call without a key).
 * We queue requests, space them out, and back off on 429 instead of
 * hammering the API. With a Demo/Pro key the spacing is tighter and
 * batch calls + onchain endpoints unlock.
 */
// Demo/keyless keys use the public host; paid plans (Analyst and up, i.e.
// "Pro" keys) must use the pro host — a Pro key sent to the public host is
// rejected. Host and header must always switch together.
function cgBase() {
  return (state.key && state.keyType === 'pro')
    ? 'https://pro-api.coingecko.com/api/v3'
    : 'https://api.coingecko.com/api/v3';
}
let cgChain = Promise.resolve();
let lastCgAt = 0;

function cgSpacingMs() { return state.key ? 2100 : 4000; }

function cgFetch(path) {
  const run = async () => {
    const wait = Math.max(0, lastCgAt + cgSpacingMs() - Date.now());
    if (wait > 0) await sleep(wait);
    let lastErr = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const headers = { 'Accept': 'application/json' };
        if (state.key) headers[state.keyType === 'pro' ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key'] = state.key;
        const res = await fetch(cgBase() + path, { headers });
        lastCgAt = Date.now();
        state.lastFetchAt = Date.now();
        if (res.status === 429) {
          const retryAfter = parseInt(res.headers.get('Retry-After') || '10', 10);
          const backoff = Math.min(60000, (isFinite(retryAfter) ? retryAfter * 1000 : 10000) * Math.pow(2, attempt));
          state.rateLimitedUntil = Date.now() + backoff;
          setStatus('Rate limited by CoinGecko — waiting ' + Math.round(backoff / 1000) + 's before retrying…', 'warn');
          await sleep(backoff);
          continue;
        }
        if (res.status === 401) {
          // A rejected key must not take the whole app down: core endpoints
          // work keyless, so retry once without the key on the public host.
          // Onchain endpoints 401 again keyless and still surface
          // KEY_REQUIRED, so they degrade to "not checked" as designed.
          if (state.key) {
            state.keyInvalid = true;
            const retry = await fetch('https://api.coingecko.com/api/v3' + path, { headers: { 'Accept': 'application/json' } });
            lastCgAt = Date.now();
            state.lastFetchAt = Date.now();
            if (retry.ok) return await retry.json();
            if (retry.status === 404) {
              const e = new Error('Not found on CoinGecko (404).');
              e.code = 'NOT_FOUND'; throw e;
            }
          }
          const e = new Error('CoinGecko returned 401 — this endpoint needs an API key.');
          e.code = 'KEY_REQUIRED'; throw e;
        }
        if (res.status === 404) {
          const e = new Error('Not found on CoinGecko (404).');
          e.code = 'NOT_FOUND'; throw e;
        }
        if (!res.ok) {
          const e = new Error('CoinGecko error ' + res.status);
          e.code = 'CG_' + res.status; throw e;
        }
        state.keyInvalid = false;
        return await res.json();
      } catch (err) {
        lastErr = err;
        if (err.code === 'KEY_REQUIRED' || err.code === 'NOT_FOUND') throw err;
        await sleep(2000 * (attempt + 1));
      }
    }
    throw lastErr || new Error('CoinGecko request failed');
  };
  state.queueDepth++;
  renderStatus();
  cgChain = cgChain.then(run).finally(() => { state.queueDepth--; renderStatus(); });
  return cgChain;
}

// No-key endpoints (verified working 2026-12-11)
const cgTokenPrice = (mint) => cgFetch('/simple/token_price/solana?contract_addresses=' + encodeURIComponent(mint) +
  '&vs_currencies=usd&include_24hr_vol=true&include_24hr_change=true&include_market_cap=true');
const cgContract = (mint) => cgFetch('/coins/solana/contract/' + encodeURIComponent(mint) +
  '?localization=false&tickers=false&market_data=true&community_data=false&developer_data=false&sparkline=false');
const cgSolPrice = () => cgFetch('/simple/price?ids=solana&vs_currencies=usd');
const cgMemeMarkets = (n) => cgFetch('/coins/markets?vs_currency=usd&category=solana-meme-coins&order=market_cap_asc&per_page=' + n + '&page=1&price_change_percentage=1h%2C24h');
const cgCoin = (id) => cgFetch('/coins/' + encodeURIComponent(id) + '?localization=false&tickers=false&market_data=false&community_data=false&developer_data=false&sparkline=false');

// Key-only onchain endpoints (need a Demo/Pro key; 401 without one)
const cgOnchainToken = (mint) => cgFetch('/onchain/networks/solana/tokens/' + encodeURIComponent(mint));
const cgOnchainTokenPools = (mint) => cgFetch('/onchain/networks/solana/tokens/' + encodeURIComponent(mint) + '/pools?page=1');
const cgOnchainPool = (pool) => cgFetch('/onchain/networks/solana/pools/' + encodeURIComponent(pool));
const cgOnchainNewPools = () => cgFetch('/onchain/networks/solana/new_pools?page=1');

/* ---------------- Solana RPC client ---------------- */
const RPCS = CFG.solanaRpcs || ['https://api.mainnet-beta.solana.com'];

async function solRpc(method, params) {
  let lastErr = null;
  for (let i = 0; i < RPCS.length; i++) {
    const url = RPCS[(state.rpcIndex + i) % RPCS.length];
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 20000);
      let res, j;
      try {
        res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
          signal: ctrl.signal
        });
        j = await res.json();
      } finally { clearTimeout(timer); }
      if (j.error) throw new Error('RPC error ' + (j.error.code || '') + ': ' + (j.error.message || 'unknown'));
      state.rpcInUse = url;
      state.rpcIndex = (state.rpcIndex + i) % RPCS.length;
      renderStatus();
      return j.result;
    } catch (e) {
      lastErr = e;
      setStatus('Solana RPC ' + url.replace('https://', '') + ' failed (' + (e.name === 'AbortError' ? 'timeout' : e.message) + ') — trying next…', 'warn');
    }
  }
  throw lastErr || new Error('All Solana RPC endpoints failed');
}

/* ---------------- status bar / toasts ---------------- */
function setStatus(msg, kind) {
  const el = $('#status-msg');
  if (el) { el.textContent = msg; el.className = 'status-msg ' + (kind || ''); }
}
function renderStatus() {
  const mode = $('#api-mode');
  if (mode) {
    mode.textContent = state.keyInvalid ? 'Key invalid — check your API key'
      : state.key ? (state.keyType === 'pro' ? 'Live · Pro key (full onchain checks)' : 'Live · Demo key (full onchain checks)')
      : 'Live · No key (basic checks — add a free Demo key for onchain depth)';
    mode.className = 'api-mode ' + (state.keyInvalid ? 'bad' : state.key ? 'key' : 'nokey');
  }
  const q = $('#queue-info');
  if (q) q.textContent = state.queueDepth > 0 ? state.queueDepth + ' request(s) queued…' : (state.lastFetchAt ? 'Last CoinGecko fetch ' + new Date(state.lastFetchAt).toLocaleTimeString() : '');
  const rpc = $('#rpc-info');
  if (rpc) rpc.textContent = 'Solana RPC: ' + state.rpcInUse.replace('https://', '');
  const badge = $('#watch-badge');
  if (badge) { badge.textContent = state.watchlist.length; badge.style.display = state.watchlist.length ? '' : 'none'; }
  const abadge = $('#alert-badge');
  const unseen = state.alerts.filter((a) => !a.seen).length;
  if (abadge) { abadge.textContent = unseen; abadge.style.display = unseen ? '' : 'none'; }
}
function toast(msg, kind) {
  const t = document.createElement('div');
  t.className = 'toast ' + (kind || '');
  t.textContent = msg;
  $('#toasts').appendChild(t);
  setTimeout(() => t.remove(), 6000);
}

/* ---------------- verdict rendering ---------------- */
function verdictClass(v) { return { 'SAFE': 'safe', 'CAUTION': 'caution', 'AVOID': 'avoid', 'NO DATA': 'nodata' }[v] || 'nodata'; }

function signalRow(s) {
  const chip = s.status === 'unknown' ? '<span class="chip unknown">not checked</span>'
    : '<span class="chip ' + s.status + '">' + s.status.toUpperCase() + '</span>';
  return '<tr><td>' + esc(s.label) + '<div class="sig-detail">' + esc(s.detail) + '</div></td>' +
    '<td class="num">' + esc(signalValue(s)) + '</td><td>' + chip + '</td>' +
    '<td class="num">×' + s.weight + '</td></tr>';
}
function signalValue(s) {
  const v = s.value;
  if (v === null || v === undefined) return '—';
  switch (s.id) {
    case 'mcap': case 'fdv': case 'reserveUsd': return fmtUsd(v);
    case 'vol_mcap': case 'fdv_mcap': case 'vol_liq': return (typeof v === 'number' ? v.toFixed(2) + '×' : '—');
    case 'vol24': case 'poolVol24': return fmtUsd(v);
    case 'chg24': case 'chg1h': case 'chg7d': case 'pool_chg1h': case 'ath': return fmtPct(v);
    case 'pool_age': return (typeof v === 'number' ? (v < 1 ? (v * 24).toFixed(1) + 'h' : v.toFixed(1) + ' days') : '—');
    case 'txns': return fmtNum(v);
    default: return String(v);
  }
}

function renderAnalysis(container, a) {
  const r = a.result;
  const top = r.topRisks.map((s) => '<li><b>' + esc(s.label) + ':</b> ' + esc(s.detail) + '</li>').join('');
  const rows = r.signals.map(signalRow).join('');
  const limited = r.limitedData
    ? '<div class="limited-note">⚠ Limited data — only ' + r.availableSignals + ' of ' + r.totalSignals + ' checks could run. ' +
      (state.key ? 'Some checks returned no data for this token.' : 'Add a free CoinGecko Demo API key in Settings to unlock onchain checks (liquidity, pool age, transactions).') +
      ' The verdict is capped so a token is never called SAFE on thin evidence.</div>' : '';
  container.innerHTML =
    '<div class="verdict-card ' + verdictClass(r.verdict) + '">' +
      '<div class="verdict-top"><span class="verdict-badge">' + r.verdict + '</span>' +
      '<span class="score">Risk score ' + r.score + ' / 100</span></div>' +
      '<div class="scorebar"><div class="scorefill ' + verdictClass(r.verdict) + '" style="width:' + Math.min(100, r.score) + '%"></div></div>' +
      '<div class="verdict-sub">' + (r.verdict === 'SAFE' ? 'No major red flags in the checks that could run. Still not a guarantee — check the rows below.' :
        r.verdict === 'CAUTION' ? 'Some warning signs. Size any position accordingly and watch it.' :
        r.verdict === 'AVOID' ? 'Multiple strong risk signals. The agent recommends staying away.' :
        'CoinGecko returned no usable data for this address. The agent refuses to guess.') + '</div>' +
      limited +
    '</div>' +
    '<div class="token-head">' +
      '<div><div class="token-name">' + esc(a.name || 'Unknown token') + ' <span class="muted">' + esc(a.symbol || '') + '</span></div>' +
      '<div class="muted mono">' + esc(a.mint) + '</div></div>' +
      '<div class="token-price"><div class="big">' + (a.price != null ? fmtUsd(a.price) : '—') + '</div>' +
      '<div class="muted">MCap ' + fmtUsd(a.mcap) + ' · 24h vol ' + fmtUsd(a.vol24) + '</div></div>' +
    '</div>' +
    (top ? '<div class="top-risks"><b>Biggest risks:</b><ul>' + top + '</ul></div>' : '') +
    '<table class="signals"><thead><tr><th>Check</th><th>Value</th><th>Status</th><th>Weight</th></tr></thead><tbody>' + rows + '</tbody></table>' +
    '<div class="links-row">' +
      (a.coinId ? '<a target="_blank" rel="noopener" href="https://www.coingecko.com/en/coins/' + esc(a.coinId) + '">CoinGecko ↗</a>' : '') +
      '<a target="_blank" rel="noopener" href="https://www.geckoterminal.com/solana/tokens/' + esc(a.mint) + '">GeckoTerminal ↗</a>' +
      '<a target="_blank" rel="noopener" href="https://solscan.io/token/' + esc(a.mint) + '">Solscan ↗</a>' +
      '<span class="muted">Data by <a target="_blank" rel="noopener" href="https://www.coingecko.com">CoinGecko</a> · fetched ' + nowTime() + '</span>' +
    '</div>' +
    '<div class="actions-row"><button class="btn primary" id="add-watch-btn">+ Add to watchlist</button>' +
    '<span class="muted small">Watchlist re-checks this token on a timer and alerts you if your thresholds are crossed.</span></div>';
  const btn = $('#add-watch-btn');
  if (btn) btn.onclick = () => { prefillWatchlist(a); switchTab('watchlist'); };
}

/* ---------------- analyse ---------------- */
async function analyseToken(mint, opts) {
  opts = opts || {};
  mint = (mint || '').trim();
  if (!isBase58Addr(mint)) throw new Error('That does not look like a Solana address (base58, 32–44 characters).');
  setStatus('Fetching live CoinGecko data for ' + shortAddr(mint) + '…', '');
  const result = { mint, name: null, symbol: null, coinId: null, price: null, mcap: null, vol24: null, signals: null, onchain: null };
  let contract = null, priceData = null;

  // 1) Rich coin data (works without a key for indexed tokens)
  try { contract = await cgContract(mint); }
  catch (e) { if (e.code !== 'NOT_FOUND') throw e; }

  // 2) Fallback / supplement: simple token price (works for any indexed mint)
  try {
    const tp = await cgTokenPrice(mint);
    priceData = tp && tp[mint] ? tp[mint] : null;
  } catch (e) { if (e.code !== 'NOT_FOUND') throw e; }

  if (!contract && !priceData) {
    // 3) Key mode: the token may exist on-chain even if CoinGecko's coin DB has no entry
    if (state.key) {
      try {
        const oc = await cgOnchainToken(mint);
        const attr = oc && oc.data && oc.data.attributes ? oc.data.attributes : null;
        if (attr) {
          result.name = attr.name; result.symbol = attr.symbol;
          result.price = parseFloat(attr.price_usd);
          result.mcap = parseFloat(attr.market_cap_usd);
          result.vol24 = attr.volume_usd ? parseFloat(attr.volume_usd.h24) : null;
          result.signals = {
            mcap: result.mcap, vol24: result.vol24,
            chg24: attr.price_change_percentage ? parseFloat(attr.price_change_percentage.h24) : null,
            chg1h: attr.price_change_percentage ? parseFloat(attr.price_change_percentage.h1) : null,
            chg7d: null, fdv: parseFloat(attr.fdv_usd), athChangePct: null
          };
          await addOnchainSignals(result, mint);
          result.result = SentinelRisk.scoreToken(result.signals);
          return finishAnalysis(result);
        }
      } catch (e) { if (e.code !== 'NOT_FOUND') throw e; }
    }
    const e = new Error('No data: CoinGecko has no entry for this address. It may be a brand-new or unindexed token — that alone is a risk signal. ' +
      (state.key ? '' : 'Add a free Demo API key in Settings and retry: with a key the agent can analyse any Solana mint via onchain data.'));
    e.code = 'NO_DATA'; throw e;
  }

  if (contract) {
    const md = contract.market_data || {};
    const usd = (o) => (o && typeof o.usd === 'number' ? o.usd : null);
    result.name = contract.name; result.symbol = (contract.symbol || '').toUpperCase();
    result.coinId = contract.id;
    result.price = usd(md.current_price);
    result.mcap = usd(md.market_cap);
    result.vol24 = usd(md.total_volume);
    result.signals = {
      mcap: result.mcap, vol24: result.vol24,
      chg24: usd(md.price_change_percentage_24h_in_currency),
      chg1h: usd(md.price_change_percentage_1h_in_currency),
      chg7d: usd(md.price_change_percentage_7d_in_currency),
      fdv: usd(md.fully_diluted_valuation),
      athChangePct: usd(md.ath_change_percentage)
    };
  } else if (priceData) {
    result.signals = {
      mcap: priceData.usd_market_cap, vol24: priceData.usd_24h_vol,
      chg24: priceData.usd_24h_change, chg1h: null, chg7d: null, fdv: null, athChangePct: null
    };
    result.price = priceData.usd; result.mcap = priceData.usd_market_cap; result.vol24 = priceData.usd_24h_vol;
  }

  // 4) Key mode: enrich with onchain pool data (liquidity, age, txns)
  if (state.key) await addOnchainSignals(result, mint);

  result.result = SentinelRisk.scoreToken(result.signals);
  return finishAnalysis(result);
}

async function addOnchainSignals(result, mint) {
  try {
    const pools = await cgOnchainTokenPools(mint);
    const list = (pools && pools.data) || [];
    if (list.length) {
      const top = list.slice().sort((a, b) => parseFloat(b.attributes.reserve_in_usd || 0) - parseFloat(a.attributes.reserve_in_usd || 0))[0];
      const at = top.attributes;
      result.signals.reserveUsd = parseFloat(at.reserve_in_usd);
      result.signals.poolCreatedAt = at.pool_created_at;
      result.signals.txns24 = at.transactions && at.transactions.h24 ? (at.transactions.h24.buys + at.transactions.h24.sells) : null;
      result.signals.poolVol24 = at.volume_usd ? parseFloat(at.volume_usd.h24) : null;
      result.signals.poolChg1h = at.price_change_percentage ? parseFloat(at.price_change_percentage.h1) : null;
      result.onchain = { pool: at.address, dex: (top.relationships && top.relationships.dex && top.relationships.dex.data || {}).id || '' };
    }
  } catch (e) {
    // Onchain enrichment is best-effort: the base verdict still stands.
    console.warn('onchain enrichment failed', e);
    setStatus('Onchain enrichment failed (' + (e.code || e.message) + ') — verdict uses basic checks.', 'warn');
  }
}

function finishAnalysis(result) {
  state.lastAnalysis = result;
  state.history.unshift({ mint: result.mint, name: result.name, symbol: result.symbol, verdict: result.result.verdict, score: result.result.score, at: Date.now() });
  state.history = state.history.slice(0, 10);
  store.set('sentinel_history', state.history);
  renderHistory();
  setStatus('Analysis done — live data from CoinGecko.', 'ok');
  return result;
}

async function analysePool(poolAddr) {
  if (!state.key) throw new Error('Pool analysis needs a CoinGecko Demo API key (onchain endpoints) — paste one in Settings.');
  const p = await cgOnchainPool(poolAddr);
  const at = p && p.data && p.data.attributes;
  if (!at) throw new Error('Pool not found.');
  const baseMint = p.data.relationships && p.data.relationships.base_token && p.data.relationships.base_token.data.id;
  const result = {
    mint: baseMint || poolAddr, name: at.name, symbol: '', coinId: null,
    price: parseFloat(at.base_token_price_usd), mcap: parseFloat(at.market_cap_usd), vol24: at.volume_usd ? parseFloat(at.volume_usd.h24) : null,
    signals: {
      mcap: parseFloat(at.market_cap_usd), vol24: at.volume_usd ? parseFloat(at.volume_usd.h24) : null,
      chg24: at.price_change_percentage ? parseFloat(at.price_change_percentage.h24) : null,
      chg1h: at.price_change_percentage ? parseFloat(at.price_change_percentage.h1) : null,
      chg7d: null, fdv: parseFloat(at.fdv_usd), athChangePct: null,
      reserveUsd: parseFloat(at.reserve_in_usd), poolCreatedAt: at.pool_created_at,
      txns24: at.transactions && at.transactions.h24 ? (at.transactions.h24.buys + at.transactions.h24.sells) : null,
      poolVol24: at.volume_usd ? parseFloat(at.volume_usd.h24) : null,
      poolChg1h: at.price_change_percentage ? parseFloat(at.price_change_percentage.h1) : null
    },
    onchain: { pool: poolAddr, dex: '' }
  };
  result.result = SentinelRisk.scoreToken(result.signals);
  return finishAnalysis(result);
}

function renderHistory() {
  const el = $('#history-list');
  if (!el) return;
  el.innerHTML = state.history.length ? state.history.map((h) =>
    '<button class="hist-item" data-mint="' + esc(h.mint) + '"><span class="chip ' + verdictClass(h.verdict) + '">' + h.verdict + '</span> ' +
    esc(h.name || shortAddr(h.mint)) + ' <span class="muted">(' + h.score + ')</span></button>').join('')
    : '<span class="muted">No analyses yet.</span>';
  el.querySelectorAll('.hist-item').forEach((b) => b.onclick = () => { $('#token-input').value = b.dataset.mint; runAnalysis(); });
}

/* ---------------- wallet ---------------- */
async function analyseWallet(addr) {
  addr = (addr || '').trim();
  if (!isBase58Addr(addr)) throw new Error('That does not look like a Solana wallet address (base58, 32–44 characters).');
  setStatus('Reading token accounts from Solana RPC (read-only)…', '');
  const box = $('#wallet-result');
  box.innerHTML = '<p class="muted">Fetching accounts…</p>';

  const [bal, accts] = await Promise.all([
    solRpc('getBalance', [addr]),
    solRpc('getTokenAccountsByOwner', [addr, { programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' }, { encoding: 'jsonParsed' }])
  ]);
  const solLamports = bal && typeof bal.value === 'number' ? bal.value : 0;
  const sol = solLamports / 1e9;
  let solPrice = null;
  try { const sp = await cgSolPrice(); solPrice = sp.solana && sp.solana.usd; } catch (e) { /* SOL price optional */ }

  const holdings = [];
  for (const a of (accts.value || [])) {
    try {
      const info = a.account.data.parsed.info;
      const amt = info.tokenAmount;
      const ui = parseFloat(amt.uiAmountString || amt.uiAmount || 0);
      if (ui > 0) holdings.push({ mint: info.mint, amount: ui, decimals: amt.decimals });
    } catch (e) { /* skip malformed */ }
  }
  holdings.sort((x, y) => y.amount - x.amount);
  const toPrice = holdings.slice(0, CFG.maxHoldingsPriced || 10);

  let total = sol * (solPrice || 0);
  let html = '<div class="wallet-summary"><div><b>SOL</b><div class="big">' + sol.toFixed(4) + ' SOL' +
    (solPrice ? ' ≈ ' + fmtUsd(sol * solPrice) : '') + '</div></div>' +
    '<div><b>Token accounts</b><div class="big">' + holdings.length + '</div></div>' +
    '<div><b>Estimated total value</b><div class="big" id="wallet-total">' + fmtUsd(total) + '</div></div></div>';

  if (!holdings.length) {
    html += '<p>No SPL token accounts with a balance found for this wallet. (Empty wallets are normal — this agent only reads, it never asks for keys.)</p>';
    if (toPrice.length === 0) { box.innerHTML = html + attributionLine(); return; }
  }
  html += '<table class="signals"><thead><tr><th>Token</th><th>Balance</th><th>Price</th><th>Value</th><th>Quick verdict</th></tr></thead><tbody id="holdings-body"></tbody></table>';
  html += '<p class="muted small">Priced top ' + toPrice.length + ' holding(s) via CoinGecko (keyless: one request per token). Quick verdicts use price/market-cap/volume only — run a full analysis for the complete check set. ' + (holdings.length > toPrice.length ? (holdings.length - toPrice.length) + ' smaller holding(s) not priced.' : '') + '</p>';
  html += attributionLine();
  box.innerHTML = html;

  // Price holdings one by one (keyless limit: 1 mint per token_price call).
  // Render each row as its data arrives so the user sees progress.
  const body = $('#holdings-body');
  for (const h of toPrice) {
    const row = document.createElement('tr');
    row.innerHTML = '<td class="mono">' + esc(shortAddr(h.mint)) + '</td><td class="num">' + fmtNum(h.amount) + '</td><td colspan="3" class="muted">pricing…</td>';
    body.appendChild(row);
    try {
      const tp = await cgTokenPrice(h.mint);
      const d = tp[h.mint];
      if (!d) {
        row.innerHTML = '<td class="mono">' + esc(shortAddr(h.mint)) + '</td><td class="num">' + fmtNum(h.amount) + '</td><td class="num">—</td><td class="num">—</td><td><span class="chip unknown">unpriced</span></td>';
        continue;
      }
      const value = h.amount * d.usd;
      total += value;
      const q = SentinelRisk.quickScore({ mcap: d.usd_market_cap, vol24: d.usd_24h_vol, chg24: d.usd_24h_change });
      row.innerHTML = '<td class="mono">' + esc(shortAddr(h.mint)) + '</td><td class="num">' + fmtNum(h.amount) + '</td>' +
        '<td class="num">' + fmtUsd(d.usd) + '</td><td class="num">' + fmtUsd(value) + '</td>' +
        '<td><button class="chip ' + verdictClass(q.verdict) + '" data-mint="' + esc(h.mint) + '">' + q.verdict + ' (' + q.score + ')</button> <span class="muted small">quick</span></td>';
      row.querySelector('button').onclick = (ev) => { $('#token-input').value = ev.currentTarget.dataset.mint; switchTab('analyse'); runAnalysis(); };
      const tot = $('#wallet-total'); if (tot) tot.textContent = fmtUsd(total);
      // Enrich the mint with a name when it is a top holding
      if (value >= 1) {
        cgContract(h.mint).then((c) => {
          if (c && c.name) row.cells[0].innerHTML = esc(c.name) + ' <span class="muted">(' + esc((c.symbol || '').toUpperCase()) + ')</span><div class="muted mono">' + esc(shortAddr(h.mint)) + '</div>';
        }).catch(() => { /* name enrichment is best-effort */ });
      }
    } catch (e) {
      row.innerHTML = '<td class="mono">' + esc(shortAddr(h.mint)) + '</td><td class="num">' + fmtNum(h.amount) + '</td><td class="num">error</td><td class="num">—</td><td><span class="chip unknown">check failed</span></td>';
    }
  }
  setStatus('Wallet analysis done.', 'ok');
}

function attributionLine() {
  return '<p class="muted small">Data by <a target="_blank" rel="noopener" href="https://www.coingecko.com">CoinGecko</a> · Solana data via public RPC · Read-only — Sentinel never asks for a private key or seed phrase.</p>';
}

/* ---------------- watchlist ---------------- */
function prefillWatchlist(a) {
  $('#watch-mint').value = a.mint;
  $('#watch-label').value = (a.name || '') + (a.symbol ? ' (' + a.symbol + ')' : '');
  if (a.price != null) $('#watch-baseline').textContent = 'Current price ' + fmtUsd(a.price) + ' will be stored as the baseline.';
}

function renderWatchlist() {
  const el = $('#watch-list');
  if (!el) return;
  if (!state.watchlist.length) {
    el.innerHTML = '<p class="muted">Watchlist is empty. Analyse a token, then add it — or paste a mint below.</p>';
  } else {
    el.innerHTML = state.watchlist.map((w) => {
      const last = w.lastCheck ? new Date(w.lastCheck).toLocaleTimeString() : 'never';
      return '<div class="watch-item"><div><b>' + esc(w.label || shortAddr(w.mint)) + '</b> <span class="muted mono">' + esc(shortAddr(w.mint)) + '</span>' +
        '<div class="muted small">Thresholds: −' + w.th24 + '% / 24h · −' + w.thBase + '% since added' + (w.th1h ? ' · −' + w.th1h + '% / 1h' : '') +
        '<br>Baseline ' + fmtUsd(w.baselinePrice) + ' · last price ' + (w.lastPrice != null ? fmtUsd(w.lastPrice) : '—') + ' · last check ' + last + '</div></div>' +
        '<div class="watch-actions"><button class="btn small" data-check="' + w.id + '">Check now</button>' +
        '<button class="btn small danger" data-remove="' + w.id + '">Remove</button></div></div>';
    }).join('');
    el.querySelectorAll('[data-check]').forEach((b) => b.onclick = () => checkWatchItem(state.watchlist.find((w) => w.id === b.dataset.check), true));
    el.querySelectorAll('[data-remove]').forEach((b) => b.onclick = () => {
      state.watchlist = state.watchlist.filter((w) => w.id !== b.dataset.remove);
      store.set('sentinel_watchlist', state.watchlist); renderWatchlist(); renderStatus();
    });
  }
  const al = $('#alert-list');
  if (al) {
    al.innerHTML = state.alerts.length ? state.alerts.slice(0, 20).map((a) =>
      '<div class="alert-item ' + (a.seen ? 'seen' : 'new') + '"><b>⚠ ' + esc(a.message) + '</b><div class="muted small">' +
      new Date(a.at).toLocaleString() + ' · ' + esc(a.label || shortAddr(a.mint)) + '</div></div>').join('')
      : '<p class="muted">No alerts yet. Alerts appear here the moment a threshold is crossed.</p>';
  }
  renderStatus();
}

function raiseAlert(w, message) {
  const a = { id: 'a' + Date.now() + Math.floor(Math.random() * 1000), mint: w.mint, label: w.label, message, at: Date.now(), seen: false };
  state.alerts.unshift(a);
  state.alerts = state.alerts.slice(0, 50);
  store.set('sentinel_alerts', state.alerts);
  renderWatchlist();
  toast('⚠ ' + message, 'warn');
  if (window.Notification && Notification.permission === 'granted') {
    try { new Notification('Sentinel alert', { body: message }); } catch (e) { /* ignore */ }
  }
}

async function checkWatchItem(w, manual) {
  if (!w) return;
  try {
    const tp = await cgTokenPrice(w.mint);
    const d = tp[w.mint];
    if (!d) { if (manual) toast('No price data for ' + shortAddr(w.mint) + ' right now.', 'warn'); return; }
    w.lastPrice = d.usd; w.lastCheck = Date.now();
    const chg24 = d.usd_24h_change;
    if (chg24 !== null && chg24 !== undefined && chg24 <= -w.th24) {
      raiseAlert(w, (w.label || shortAddr(w.mint)) + ' is down ' + Math.abs(chg24).toFixed(1) + '% in 24h (threshold −' + w.th24 + '%). Price now ' + fmtUsd(d.usd) + '.');
    }
    if (w.baselinePrice && d.usd < w.baselinePrice * (1 - w.thBase / 100)) {
      const drop = (1 - d.usd / w.baselinePrice) * 100;
      raiseAlert(w, (w.label || shortAddr(w.mint)) + ' is down ' + drop.toFixed(1) + '% since you added it (threshold −' + w.thBase + '%). Price now ' + fmtUsd(d.usd) + '.');
    }
    if (w.th1h) {
      try {
        const c = await cgContract(w.mint);
        const chg1h = c && c.market_data && c.market_data.price_change_percentage_1h_in_currency && c.market_data.price_change_percentage_1h_in_currency.usd;
        if (chg1h !== null && chg1h !== undefined && chg1h <= -w.th1h) {
          raiseAlert(w, (w.label || shortAddr(w.mint)) + ' is down ' + Math.abs(chg1h).toFixed(1) + '% in 1h (threshold −' + w.th1h + '%). Price now ' + fmtUsd(d.usd) + '.');
        }
      } catch (e) { /* 1h check is best-effort */ }
    }
    store.set('sentinel_watchlist', state.watchlist);
    renderWatchlist();
    if (manual) setStatus('Watchlist check done for ' + shortAddr(w.mint) + '.', 'ok');
  } catch (e) {
    if (manual) toast('Watchlist check failed: ' + e.message, 'warn');
  }
}

let watchTimer = null;
function startWatchTimer() {
  if (watchTimer) clearInterval(watchTimer);
  watchTimer = setInterval(async () => {
    if (!state.watchlist.length) return;
    setStatus('Watchlist re-check running…', '');
    for (const w of state.watchlist) await checkWatchItem(w, false);
    setStatus('Watchlist re-check done. Next in ' + Math.round((CFG.watchlistPollMs || 90000) / 1000) + 's.', 'ok');
  }, CFG.watchlistPollMs || 90000);
}

/* ---------------- scan ---------------- */
async function runScan() {
  const box = $('#scan-result');
  box.innerHTML = '<p class="muted">Scanning the long tail…</p>';
  try {
    if (state.key) {
      setStatus('Fetching newly created Solana pools (onchain)…', '');
      const res = await cgOnchainNewPools();
      const pools = (res && res.data) || [];
      const rows = [];
      for (const p of pools.slice(0, 12)) {
        const at = p.attributes;
        const base = (p.relationships && p.relationships.base_token && p.relationships.base_token.data || {});
        const r = SentinelRisk.scoreToken({
          mcap: parseFloat(at.market_cap_usd), vol24: at.volume_usd ? parseFloat(at.volume_usd.h24) : null,
          chg24: at.price_change_percentage ? parseFloat(at.price_change_percentage.h24) : null,
          chg1h: at.price_change_percentage ? parseFloat(at.price_change_percentage.h1) : null,
          chg7d: null, fdv: parseFloat(at.fdv_usd), athChangePct: null,
          reserveUsd: parseFloat(at.reserve_in_usd), poolCreatedAt: at.pool_created_at,
          txns24: at.transactions && at.transactions.h24 ? (at.transactions.h24.buys + at.transactions.h24.sells) : null,
          poolVol24: at.volume_usd ? parseFloat(at.volume_usd.h24) : null,
          poolChg1h: at.price_change_percentage ? parseFloat(at.price_change_percentage.h1) : null
        });
        rows.push({ name: base.symbol || at.name, mint: base.id, pool: at.address, price: parseFloat(at.base_token_price_usd), mcap: parseFloat(at.market_cap_usd), vol24: at.volume_usd ? parseFloat(at.volume_usd.h24) : null, chg24: at.price_change_percentage ? parseFloat(at.price_change_percentage.h24) : null, result: r });
      }
      renderScan(box, rows, 'Newly created Solana pools, straight from CoinGecko onchain data — scored with full checks (liquidity, pool age, transactions).');
    } else {
      setStatus('Fetching smallest-cap Solana meme coins…', '');
      const list = await cgMemeMarkets(15);
      const rows = list.map((c) => {
        const r = SentinelRisk.quickScore({ mcap: c.market_cap, vol24: c.total_volume, chg24: c.price_change_percentage_24h_in_currency });
        return { name: c.name, symbol: c.symbol, coinId: c.id, mint: null, price: c.current_price, mcap: c.market_cap, vol24: c.total_volume, chg24: c.price_change_percentage_24h_in_currency, chg1h: c.price_change_percentage_1h_in_currency, result: r };
      });
      rows.sort((a, b) => b.result.score - a.result.score);
      renderScan(box, rows, 'Smallest-cap Solana meme coins CoinGecko tracks, riskiest first. Most have no reliable market-cap data — that missing data is itself a risk signal. Add a free Demo API key in Settings to scan genuinely new pools instead.');
    }
    setStatus('Scan done — live data from CoinGecko.', 'ok');
  } catch (e) {
    box.innerHTML = '<p class="error">Scan failed: ' + esc(e.message) + '</p>';
    setStatus('Scan failed: ' + e.message, 'warn');
  }
}

function renderScan(box, rows, note) {
  if (!rows.length) { box.innerHTML = '<p class="muted">No pools found.</p>'; return; }
  box.innerHTML = '<p class="muted">' + esc(note) + '</p>' +
    rows.map((r) => '<div class="scan-item"><div><b>' + esc(r.name || 'Unknown') + '</b> ' + (r.symbol ? '<span class="muted">(' + esc(r.symbol.toUpperCase()) + ')</span> ' : '') +
      '<span class="chip ' + verdictClass(r.result.verdict) + '">' + r.result.verdict + ' (' + r.result.score + ')</span>' +
      '<div class="muted small">Price ' + fmtUsd(r.price) + ' · MCap ' + fmtUsd(r.mcap) + ' · 24h vol ' + fmtUsd(r.vol24) + ' · 24h ' + fmtPct(r.chg24) +
      (r.result.limitedData ? ' · <span class="warn-text">limited signals</span>' : '') + '</div></div>' +
      '<button class="btn small" data-analyse="' + esc(r.mint || '') + '" data-coin="' + esc(r.coinId || '') + '">Analyse →</button></div>').join('') +
    attributionLine();
  box.querySelectorAll('[data-analyse]').forEach((b) => b.onclick = async () => {
    let mint = b.dataset.analyse;
    if (!mint && b.dataset.coin) {
      setStatus('Resolving mint address for ' + b.dataset.coin + '…', '');
      try {
        const c = await cgCoin(b.dataset.coin);
        mint = c && c.platforms && c.platforms.solana;
      } catch (e) { toast('Could not resolve mint: ' + e.message, 'warn'); return; }
    }
    if (!mint) { toast('No Solana mint known for this entry.', 'warn'); return; }
    $('#token-input').value = mint;
    switchTab('analyse');
    runAnalysis();
  });
}

/* ---------------- tabs / wiring ---------------- */
function switchTab(name) {
  $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
  $$('.panel').forEach((p) => p.classList.toggle('active', p.id === 'panel-' + name));
  if (name === 'watchlist') renderWatchlist();
}

async function runAnalysis() {
  const mint = $('#token-input').value.trim();
  const box = $('#analyse-result');
  box.innerHTML = '<p class="muted">Analysing… (live CoinGecko data — this can take a few seconds on the keyless rate limit)</p>';
  try {
    let a;
    if ($('#pool-mode').checked) a = await analysePool(mint);
    else a = await analyseToken(mint);
    renderAnalysis(box, a);
  } catch (e) {
    box.innerHTML = '<p class="error">' + esc(e.message) + '</p>' +
      (e.code === 'KEY_REQUIRED' || e.code === 'NO_DATA'
        ? '<p class="muted">Get a free Demo API key at <a target="_blank" rel="noopener" href="https://www.coingecko.com/en/api">coingecko.com/en/api</a>, paste it in Settings below, and retry — onchain endpoints then unlock full analysis of any Solana mint.</p>' : '') +
      attributionLine();
    setStatus('Analysis failed: ' + e.message, 'warn');
  }
}

function init() {
  $$('.tab').forEach((t) => t.onclick = () => switchTab(t.dataset.tab));
  $('#analyse-btn').onclick = runAnalysis;
  $('#token-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') runAnalysis(); });
  $$('.preset').forEach((b) => b.onclick = () => { $('#token-input').value = b.dataset.mint; $('#pool-mode').checked = false; runAnalysis(); });
  $('#wallet-btn').onclick = async () => {
    try { await analyseWallet($('#wallet-input').value); }
    catch (e) { $('#wallet-result').innerHTML = '<p class="error">' + esc(e.message) + '</p>' + attributionLine(); setStatus('Wallet check failed: ' + e.message, 'warn'); }
  };
  $('#wallet-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#wallet-btn').click(); });
  $('#scan-btn').onclick = runScan;
  $('#watch-add-btn').onclick = async () => {
    const mint = $('#watch-mint').value.trim();
    if (!isBase58Addr(mint)) { toast('Enter a valid Solana mint address first.', 'warn'); return; }
    let baselinePrice = null;
    try {
      const tp = await cgTokenPrice(mint);
      if (tp[mint]) baselinePrice = tp[mint].usd;
    } catch (e) { /* baseline stays null; checks still use 24h change */ }
    const w = {
      id: 'w' + Date.now(), mint, label: $('#watch-label').value.trim(),
      th24: parseFloat($('#watch-th24').value) || 20,
      thBase: parseFloat($('#watch-thbase').value) || 25,
      th1h: parseFloat($('#watch-th1h').value) || 0,
      baselinePrice, lastPrice: baselinePrice, lastCheck: Date.now(), addedAt: Date.now()
    };
    state.watchlist.push(w);
    store.set('sentinel_watchlist', state.watchlist);
    renderWatchlist();
    toast('Added to watchlist' + (baselinePrice != null ? ' (baseline ' + fmtUsd(baselinePrice) + ')' : ''), 'ok');
    await checkWatchItem(w, false);
  };
  $('#watch-clear-alerts').onclick = () => {
    state.alerts.forEach((a) => a.seen = true);
    store.set('sentinel_alerts', state.alerts); renderWatchlist();
  };
  $('#notify-btn').onclick = async () => {
    if (!('Notification' in window)) { toast('This browser does not support notifications.', 'warn'); return; }
    const p = await Notification.requestPermission();
    toast(p === 'granted' ? 'Browser notifications on — alerts will pop up even when the tab is in the background.' : 'Notifications not enabled (' + p + '). Alerts still appear in the app.', p === 'granted' ? 'ok' : 'warn');
  };
  $('#save-key-btn').onclick = () => {
    state.key = $('#api-key-input').value.replace(/\s+/g, '');
    state.keyType = $('#api-key-type').value;
    state.keyInvalid = false;
    store.set('sentinel_cg_key', state.key);
    store.set('sentinel_cg_key_type', state.keyType);
    $('#api-key-input').value = '';
    renderStatus();
    toast(state.key ? 'API key saved in this browser only — full onchain checks unlocked.' : 'API key cleared — running keyless (basic checks).', 'ok');
  };
  $('#clear-key-btn').onclick = () => {
    state.key = ''; state.keyInvalid = false;
    store.set('sentinel_cg_key', '');
    renderStatus(); toast('API key cleared.', 'ok');
  };
  renderHistory();
  renderWatchlist();
  renderStatus();
  startWatchTimer();
}

document.addEventListener('DOMContentLoaded', init);
