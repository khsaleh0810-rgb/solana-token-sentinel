/* Sentinel — risk engine (pure, no DOM, no network).
 * Used by app.js in the browser and by tests/risk.test.mjs in Node.
 * A token is scored from live CoinGecko signals. Every signal carries a
 * weight so the user can see exactly how the verdict was built.
 * Verdicts: score < 30 SAFE, 30-59 CAUTION, >= 60 AVOID.
 * If less than half of the possible signal weight is available the verdict
 * is capped at CAUTION and flagged LIMITED DATA — we never call a token
 * SAFE on thin evidence. If no signal is available the verdict is NO DATA.
 */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.SentinelRisk = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DAY = 86400000;

  function num(v) {
    return (typeof v === 'number' && isFinite(v)) ? v : null;
  }

  // One signal: { id, label, weight, status, risk 0-100, value, detail }
  // status: 'good' | 'warn' | 'bad' | 'unknown'
  function sig(id, label, weight, status, risk, value, detail) {
    return { id: id, label: label, weight: weight, status: status, risk: risk, value: value, detail: detail };
  }
  function unknown(id, label, weight, detail) {
    return sig(id, label, weight, 'unknown', 0, null, detail);
  }

  // ---- No-key tier: signals from /coins/solana/contract/{mint} + /simple/token_price ----
  function marketCapSignal(mcap) {
    mcap = num(mcap);
    if (mcap === null) return unknown('mcap', 'Market cap', 20,
      'No market-cap data returned for this token.');
    if (mcap <= 0) return sig('mcap', 'Market cap', 20, 'bad', 85, mcap,
      'No reliable market-cap data — CoinGecko has no supply/market-cap for this token. Thin or unindexed token.');
    if (mcap < 1e6) return sig('mcap', 'Market cap', 20, 'bad', 90, mcap,
      'Micro-cap (< $1M). Tiny caps can be moved by a single trade and are the easiest to abandon.');
    if (mcap < 1e7) return sig('mcap', 'Market cap', 20, 'warn', 55, mcap,
      'Small cap ($1M–$10M). Real, but still thin — exits can be expensive.');
    if (mcap < 1e8) return sig('mcap', 'Market cap', 20, 'good', 20, mcap,
      'Mid cap ($10M–$100M).');
    return sig('mcap', 'Market cap', 20, 'good', 5, mcap, 'Large cap (> $100M).');
  }

  function volMcapSignal(vol24, mcap) {
    vol24 = num(vol24); mcap = num(mcap);
    if (vol24 === null || mcap === null || mcap <= 0) return unknown('vol_mcap', '24h volume / market cap', 15,
      'Cannot compute — volume or market-cap data missing.');
    var r = vol24 / mcap;
    if (r < 0.02) return sig('vol_mcap', '24h volume / market cap', 15, 'bad', 80, r,
      'Volume is under 2% of market cap in 24h. Almost no trading — hard to sell without moving the price.');
    if (r < 0.08) return sig('vol_mcap', '24h volume / market cap', 15, 'warn', 50, r,
      'Volume is 2–8% of market cap. Thin trading.');
    if (r <= 1.5) return sig('vol_mcap', '24h volume / market cap', 15, 'good', 10, r,
      'Healthy turnover for the size.');
    if (r <= 3) return sig('vol_mcap', '24h volume / market cap', 15, 'good', 20, r,
      'High turnover — active, but watch for churn.');
    return sig('vol_mcap', '24h volume / market cap', 15, 'warn', 55, r,
      'Volume is more than 3x the market cap in 24h. Extreme churn can mean wash trading or a pump in progress.');
  }

  function changeSignal(id, label, weight, pct, badDown, warnDown, warnUp, badUp) {
    pct = num(pct);
    if (pct === null) return unknown(id, label, weight, 'No price-change data for this window.');
    if (pct <= badDown) return sig(id, label, weight, 'bad', 85, pct, 'Sharp fall (' + pct.toFixed(1) + '%). Momentum is strongly down.');
    if (pct <= warnDown) return sig(id, label, weight, 'warn', 55, pct, 'Down ' + Math.abs(pct).toFixed(1) + '% — weakening.');
    if (pct >= badUp) return sig(id, label, weight, 'bad', 75, pct, 'Parabolic rise (+' + pct.toFixed(0) + '%). Buying the top of a spike is how most long-tail losses happen.');
    if (pct >= warnUp) return sig(id, label, weight, 'warn', 50, pct, 'Fast rise (+' + pct.toFixed(0) + '%). Could be real momentum or a pump — size positions accordingly.');
    return sig(id, label, weight, 'good', 10, pct, 'No extreme move (' + (pct >= 0 ? '+' : '') + pct.toFixed(1) + '%).');
  }

  function fdvMcapSignal(fdv, mcap) {
    fdv = num(fdv); mcap = num(mcap);
    if (fdv === null || mcap === null || mcap <= 0) return unknown('fdv_mcap', 'FDV / market cap', 15,
      'Cannot compute — FDV or market-cap data missing.');
    var r = fdv / mcap;
    if (r > 5) return sig('fdv_mcap', 'FDV / market cap', 15, 'bad', 80, r,
      'FDV is ' + r.toFixed(1) + 'x the market cap. Most supply is not circulating yet — future unlocks can dilute holders hard.');
    if (r > 2) return sig('fdv_mcap', 'FDV / market cap', 15, 'warn', 50, r,
      'FDV is ' + r.toFixed(1) + 'x the market cap. Meaningful dilution overhang.');
    if (r > 1.2) return sig('fdv_mcap', 'FDV / market cap', 15, 'good', 15, r,
      'FDV is close to market cap — little hidden dilution.');
    return sig('fdv_mcap', 'FDV / market cap', 15, 'good', 5, r, 'FDV ≈ market cap — supply is (nearly) fully circulating.');
  }

  function athSignal(athChangePct) {
    athChangePct = num(athChangePct);
    if (athChangePct === null) return unknown('ath', 'Drawdown from all-time high', 5, 'No ATH data.');
    if (athChangePct <= -97) return sig('ath', 'Drawdown from all-time high', 5, 'warn', 45, athChangePct,
      'Down ' + Math.abs(athChangePct).toFixed(0) + '% from its all-time high. Often a dead or abandoned token.');
    if (athChangePct <= -90) return sig('ath', 'Drawdown from all-time high', 5, 'good', 20, athChangePct,
      'Down ' + Math.abs(athChangePct).toFixed(0) + '% from ATH — common for altcoins, not decisive alone.');
    return sig('ath', 'Drawdown from all-time high', 5, 'good', 5, athChangePct,
      'Within ' + Math.abs(athChangePct).toFixed(0) + '% of its all-time high.');
  }

  // ---- Key tier: signals from CoinGecko onchain endpoints ----
  function liquiditySignal(reserveUsd) {
    reserveUsd = num(reserveUsd);
    if (reserveUsd === null) return unknown('liquidity', 'Top-pool liquidity', 20,
      'No pool liquidity data — add a CoinGecko Demo API key for onchain checks.');
    if (reserveUsd < 1e4) return sig('liquidity', 'Top-pool liquidity', 20, 'bad', 90, reserveUsd,
      'Under $10k of liquidity in the top pool. A single sell can crash the price — classic rug-pull territory.');
    if (reserveUsd < 5e4) return sig('liquidity', 'Top-pool liquidity', 20, 'warn', 60, reserveUsd,
      '$10k–$50k of liquidity. Thin — large orders will slip badly.');
    if (reserveUsd < 2.5e5) return sig('liquidity', 'Top-pool liquidity', 20, 'warn', 30, reserveUsd,
      '$50k–$250k of liquidity. Workable for small size.');
    return sig('liquidity', 'Top-pool liquidity', 20, 'good', 10, reserveUsd, 'Over $250k of liquidity in the top pool.');
  }

  function poolAgeSignal(poolCreatedAt) {
    if (!poolCreatedAt) return unknown('pool_age', 'Top-pool age', 15,
      'No pool creation date — add a CoinGecko Demo API key for onchain checks.');
    var ageMs = Date.now() - new Date(poolCreatedAt).getTime();
    if (!isFinite(ageMs) || ageMs < 0) return unknown('pool_age', 'Top-pool age', 15, 'Pool creation date is invalid.');
    var days = ageMs / DAY;
    if (days < 1) return sig('pool_age', 'Top-pool age', 15, 'bad', 85, days,
      'Pool is less than a day old. Brand-new pools are where most rugs happen.');
    if (days < 7) return sig('pool_age', 'Top-pool age', 15, 'warn', 60, days,
      'Pool is ' + days.toFixed(1) + ' days old. Still very young.');
    if (days < 30) return sig('pool_age', 'Top-pool age', 15, 'good', 30, days,
      'Pool is ' + Math.round(days) + ' days old.');
    return sig('pool_age', 'Top-pool age', 15, 'good', 5, days, 'Pool is ' + Math.round(days) + ' days old — established.');
  }

  function txnsSignal(txns24) {
    txns24 = num(txns24);
    if (txns24 === null) return unknown('txns', 'Transactions (24h)', 10,
      'No transaction data — add a CoinGecko Demo API key for onchain checks.');
    if (txns24 < 50) return sig('txns', 'Transactions (24h)', 10, 'bad', 80, txns24,
      'Fewer than 50 transactions in 24h. Almost nobody is trading it.');
    if (txns24 < 500) return sig('txns', 'Transactions (24h)', 10, 'warn', 50, txns24,
      'Only ' + txns24 + ' transactions in 24h. Quiet market.');
    return sig('txns', 'Transactions (24h)', 10, 'good', 10, txns24, txns24 + ' transactions in 24h — active.');
  }

  function volLiqSignal(vol24, reserveUsd) {
    vol24 = num(vol24); reserveUsd = num(reserveUsd);
    if (vol24 === null || reserveUsd === null || reserveUsd <= 0) return unknown('vol_liq', '24h volume / liquidity', 10,
      'Cannot compute — volume or liquidity data missing.');
    var r = vol24 / reserveUsd;
    if (r < 0.05) return sig('vol_liq', '24h volume / liquidity', 10, 'bad', 75, r,
      'Volume is under 5% of liquidity in 24h. The pool is effectively dead.');
    if (r > 5) return sig('vol_liq', '24h volume / liquidity', 10, 'warn', 55, r,
      'Volume is ' + r.toFixed(1) + 'x liquidity in 24h. Extreme churn — possible wash trading.');
    return sig('vol_liq', '24h volume / liquidity', 10, 'good', 10, r, 'Volume is proportionate to liquidity.');
  }

  function vol24Signal(vol24) {
    vol24 = num(vol24);
    if (vol24 === null) return unknown('vol24', '24h volume (absolute)', 10, 'No volume data.');
    if (vol24 < 1e3) return sig('vol24', '24h volume (absolute)', 10, 'bad', 85, vol24,
      'Under $1k traded in 24h. Effectively no market — you may not be able to sell at all.');
    if (vol24 < 1e4) return sig('vol24', '24h volume (absolute)', 10, 'warn', 60, vol24,
      '$1k–$10k traded in 24h. Very thin.');
    if (vol24 < 1e5) return sig('vol24', '24h volume (absolute)', 10, 'warn', 35, vol24,
      '$10k–$100k traded in 24h. Modest activity.');
    if (vol24 < 1e6) return sig('vol24', '24h volume (absolute)', 10, 'good', 15, vol24,
      '$100k–$1M traded in 24h. Active market.');
    return sig('vol24', '24h volume (absolute)', 10, 'good', 5, vol24, 'Over $1M traded in 24h.');
  }

  // input: flat object of raw values, e.g. { mcap, vol24, chg24, chg1h, chg7d, fdv, athChangePct,
  //   reserveUsd, poolCreatedAt, txns24, poolVol24, poolChg1h }
  // opts.capThin (default true): cap the verdict at CAUTION when coverage < 50%.
  //   Quick scores (wallet holdings, scan lists) pass capThin:false and show the
  //   limited-data flag instead, so a low score is never silently presented as SAFE.
  function scoreToken(input, opts) {
    input = input || {};
    opts = opts || {};
    var capThin = opts.capThin !== false;
    var signals = [
      marketCapSignal(input.mcap),
      volMcapSignal(input.vol24, input.mcap),
      vol24Signal(input.vol24),
      changeSignal('chg24', 'Price change (24h)', 10, input.chg24, -30, -15, 50, 150),
      changeSignal('chg1h', 'Price change (1h)', 10, input.chg1h, -15, -8, 30, 100),
      fdvMcapSignal(input.fdv, input.mcap),
      changeSignal('chg7d', 'Price change (7d)', 10, input.chg7d, -50, -25, 100, 300),
      athSignal(input.athChangePct),
      liquiditySignal(input.reserveUsd),
      poolAgeSignal(input.poolCreatedAt),
      txnsSignal(input.txns24),
      volLiqSignal(input.poolVol24, input.reserveUsd),
      changeSignal('pool_chg1h', 'Pool price change (1h)', 10, input.poolChg1h, -20, -10, 30, 100)
    ];

    var avail = signals.filter(function (s) { return s.status !== 'unknown'; });
    var totalWeight = signals.reduce(function (a, s) { return a + s.weight; }, 0);
    var availWeight = avail.reduce(function (a, s) { return a + s.weight; }, 0);
    var coverage = totalWeight ? availWeight / totalWeight : 0;

    var score = 0;
    if (availWeight > 0) {
      score = avail.reduce(function (a, s) { return a + s.risk * s.weight; }, 0) / availWeight;
    }
    score = Math.round(score * 10) / 10;

    var verdict, limited = false;
    if (avail.length === 0) {
      verdict = 'NO DATA';
    } else {
      if (coverage < 0.5) { limited = true; }
      if (score < 30) verdict = 'SAFE';
      else if (score < 60) verdict = 'CAUTION';
      else verdict = 'AVOID';
      if (limited && verdict === 'SAFE' && capThin) verdict = 'CAUTION'; // never SAFE on thin evidence
    }

    var worst = avail.slice().sort(function (a, b) { return (b.risk * b.weight) - (a.risk * a.weight); }).slice(0, 3);

    return {
      score: score,
      verdict: verdict,
      limitedData: limited,
      coverage: Math.round(coverage * 100),
      signals: signals,
      availableSignals: avail.length,
      totalSignals: signals.length,
      topRisks: worst
    };
  }

  // Quick score for wallet holdings / scan lists, from token_price-style data only.
  // No thin-data cap here: the UI shows the limited-signals flag next to the verdict.
  function quickScore(m) {
    m = m || {};
    return scoreToken({
      mcap: m.mcap, vol24: m.vol24, chg24: m.chg24,
      chg1h: null, chg7d: null, fdv: null, athChangePct: null
    }, { capThin: false });
  }

  return { scoreToken: scoreToken, quickScore: quickScore };
});
