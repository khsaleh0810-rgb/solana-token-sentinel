// Sentinel risk-engine tests — run with: node tests/risk.test.mjs
// Fixtures are real CoinGecko responses captured 2026-12-11 (no key).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const risk = require('../risk.js');
const dir = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const load = (n) => JSON.parse(readFileSync(join(dir, n), 'utf8'));

function fromContract(d) {
  const md = d.market_data || {};
  const usd = (o) => (o && typeof o.usd === 'number' ? o.usd : null);
  return {
    mcap: usd(md.market_cap),
    vol24: usd(md.total_volume),
    chg24: usd(md.price_change_percentage_24h_in_currency),
    chg1h: usd(md.price_change_percentage_1h_in_currency),
    chg7d: usd(md.price_change_percentage_7d_in_currency),
    fdv: usd(md.fully_diluted_valuation),
    athChangePct: usd(md.ath_change_percentage),
  };
}

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + '  ' + name + (extra !== undefined ? '  -> ' + extra : ''));
  if (!cond) failures++;
}

for (const [file, label] of [['bonk-contract.json', 'BONK'], ['popcat-contract.json', 'POPCAT'], ['nub-contract.json', 'NUB']]) {
  const d = load(file);
  const r = risk.scoreToken(fromContract(d));
  console.log(`\n${label} (${d.name} / ${d.symbol}): score=${r.score} verdict=${r.verdict} coverage=${r.coverage}% signals=${r.availableSignals}/${r.totalSignals}`);
  for (const s of r.signals) {
    if (s.status !== 'unknown') console.log(`  [${s.status.toUpperCase().padEnd(4)}] ${s.label} (w${s.weight}, risk ${s.risk}): ${s.detail}`);
    else console.log(`  [????] ${s.label}: ${s.detail}`);
  }
}

// Assertions on the known tokens (based on the live data above)
const bonk = risk.scoreToken(fromContract(load('bonk-contract.json')));
check('BONK is SAFE (large cap, healthy turnover)', bonk.verdict === 'SAFE', bonk.verdict + ' ' + bonk.score);
check('BONK score < 30', bonk.score < 30, bonk.score);

const pop = risk.scoreToken(fromContract(load('popcat-contract.json')));
check('POPCAT is SAFE or CAUTION (mid cap)', pop.verdict === 'SAFE' || pop.verdict === 'CAUTION', pop.verdict + ' ' + pop.score);
check('POPCAT score < 60', pop.score < 60, pop.score);

const nub = risk.scoreToken(fromContract(load('nub-contract.json')));
console.log('\nNUB raw:', JSON.stringify(fromContract(load('nub-contract.json'))));
check('NUB is CAUTION or AVOID (micro-cap long tail)', nub.verdict === 'CAUTION' || nub.verdict === 'AVOID', nub.verdict + ' ' + nub.score);

// Synthetic: a token with no data at all
const empty = risk.scoreToken({});
check('empty input -> NO DATA', empty.verdict === 'NO DATA', empty.verdict);

// Synthetic: micro-cap with no volume and a crash — must be AVOID
const ruggy = risk.scoreToken({ mcap: 400000, vol24: 200, chg24: -45, chg1h: -22, chg7d: -80, fdv: 4000000, athChangePct: -99, reserveUsd: 3000, poolCreatedAt: new Date(Date.now() - 5 * 3600e3).toISOString(), txns24: 12, poolVol24: 150, poolChg1h: -25 });
check('synthetic rug-profile -> AVOID', ruggy.verdict === 'AVOID', ruggy.verdict + ' ' + ruggy.score);
check('synthetic rug-profile score >= 60', ruggy.score >= 60, ruggy.score);

// Synthetic: healthy large cap with full onchain data — must be SAFE even with full coverage
const healthy = risk.scoreToken({ mcap: 2e8, vol24: 2e7, chg24: 2.5, chg1h: 0.4, chg7d: 8, fdv: 2.1e8, athChangePct: -40, reserveUsd: 5e6, poolCreatedAt: new Date(Date.now() - 400 * 86400e3).toISOString(), txns24: 12000, poolVol24: 3e6, poolChg1h: 0.3 });
check('synthetic healthy + full onchain -> SAFE', healthy.verdict === 'SAFE', healthy.verdict + ' ' + healthy.score);
check('synthetic healthy coverage 100%', healthy.coverage === 100, healthy.coverage);

// Quick score (token_price only) — BONK from the batch fixture
const tp = load('token-price.json');
const bonkTp = tp['DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263'];
const q = risk.quickScore({ mcap: bonkTp.usd_market_cap, vol24: bonkTp.usd_24h_vol, chg24: bonkTp.usd_24h_change });
check('quickScore BONK (token_price only) is SAFE', q.verdict === 'SAFE', q.verdict + ' ' + q.score);
check('quickScore BONK flags limited signals', q.limitedData === true, 'limited=' + q.limitedData);

// Scan fixture: meme markets ascending — every entry must score without crashing,
// and volume must differentiate: the $838k-volume token must score well below the $10-volume one
const memes = load('meme-markets.json');
let scored = 0;
const scanScores = {};
for (const c of memes) {
  const r = risk.quickScore({ mcap: c.market_cap, vol24: c.total_volume, chg24: c.price_change_percentage_24h_in_currency });
  scored++;
  scanScores[c.symbol] = r.score;
  console.log(`  scan ${c.symbol}: mcap=${c.market_cap} vol=${Math.round(c.total_volume || 0)} chg24=${c.price_change_percentage_24h_in_currency} -> ${r.verdict} (${r.score})`);
}
check('scan fixture: all 8 entries scored', scored === 8, scored);
check('scan: high-volume token scores below near-zero-volume token', scanScores['great'] < scanScores['crodie'], 'great=' + scanScores['great'] + ' crodie=' + scanScores['crodie']);

console.log(failures === 0 ? '\nALL TESTS PASSED' : `\n${failures} TEST(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
