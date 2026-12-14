# Sentinel — Solana Long-Tail Token Risk Agent

**Track:** AI Agents · **Hackathon:** Long Tail: a CoinGecko API Hackathon on Solana (Superteam Earn) · **Built:** 11–13 Dec 2026

Sentinel is an agent that watches the Solana long tail for you. Paste a token mint
(or a pool address, or a wallet address — all read-only) and it analyses the token
with **live CoinGecko data** and gives a transparent verdict — **SAFE / CAUTION / AVOID** —
with every check, weight and reason shown on screen. Then it keeps watching: add a
token to the watchlist with alert thresholds and Sentinel re-checks on a timer and
raises an actionable alert the moment a threshold is crossed.

**Live demo:** https://khsaleh0810-rgb.github.io/solana-token-sentinel/ (GitHub Pages)

> **Read-only by design — would you hand it your wallet?**
> Yes, because there is nothing to hand over. Sentinel never asks for a private key
> or seed phrase, never signs a transaction and never moves money. It only reads
> public data: CoinGecko prices and a public Solana RPC. No wallet connection at all.

## What it does

| Tab | What the agent does |
|---|---|
| **🔍 Analyse token** | Fetches live CoinGecko data for a Solana mint and scores 7 checks with visible weights (market cap, 24h volume vs market cap, absolute 24h volume, price moves 1h/24h/7d, FDV vs market cap, drawdown from ATH). With a free Demo API key it adds 5 onchain checks (top-pool liquidity, pool age, 24h transactions, volume vs liquidity, pool 1h move). A pool address can be analysed directly (key mode). |
| **👛 Wallet check** | Reads a wallet's SPL token accounts from a public Solana RPC, prices each holding live via CoinGecko, shows total value and a quick risk verdict per holding. |
| **⏰ Watchlist** | Add a token with thresholds (e.g. "alert me if it falls 20% in 24h or 25% since I added it"). Sentinel re-checks every 90s and raises alerts in-app (plus optional browser notifications) when a threshold is crossed. |
| **📡 Scan the long tail** | Without a key: the smallest-cap Solana meme coins CoinGecko tracks, riskiest first. With a key: genuinely newly created Solana pools from CoinGecko's onchain feed, scored with full checks. |

### The verdict, honestly

- Score < 30 → **SAFE** · 30–59 → **CAUTION** · ≥ 60 → **AVOID**.
- If fewer than half the checks can run (thin data), the verdict is **capped at CAUTION**
  and flagged "limited data" — a token is never called SAFE on thin evidence.
- If CoinGecko has no data at all for an address, the verdict is **NO DATA** — the agent
  refuses to guess. A brand-new/unindexed token is itself a risk signal.
- The agent also tells you what it does **not** check: token mint/freeze authorities,
  holder concentration and liquidity locks are out of scope for this build.

## Screenshots

| Analyse token | Wallet check |
|---|---|
| ![Analyse token tab](docs/screenshot-analyse.png) | ![Wallet check tab](docs/screenshot-wallet.png) |

| Watchlist | Scan the long tail |
|---|---|
| ![Watchlist tab](docs/screenshot-watchlist.png) | ![Scan the long tail tab](docs/screenshot-scan.png) |

## How CoinGecko API is used

CoinGecko is the core of every decision in this app — no cached, scraped or fake
CoinGecko data anywhere. Every data display carries a "Data by CoinGecko" credit.

| Endpoint | Used for | Needs key? |
|---|---|---|
| `GET /simple/token_price/solana` | Price, market cap, 24h volume, 24h change for a mint; watchlist re-checks; wallet pricing | No |
| `GET /coins/solana/contract/{mint}` | Full market data: FDV, supply, 1h/7d changes, ATH drawdown, market-cap/FDV ratio | No |
| `GET /coins/markets?category=solana-meme-coins&order=market_cap_asc` | Long-tail scan (smallest-cap Solana meme coins) | No |
| `GET /simple/price?ids=solana` | SOL price for wallet SOL balance | No |
| `GET /onchain/networks/solana/tokens/{mint}` | Any-mint price/FDV/market-cap/volume (also for tokens CoinGecko's coin DB has not indexed) | **Yes — Demo/Pro key** |
| `GET /onchain/networks/solana/tokens/{mint}/pools` | Top pools: liquidity (`reserve_in_usd`), pool age, 24h transactions & volume | **Yes — Demo/Pro key** |
| `GET /onchain/networks/solana/pools/{pool}` | Direct pool-address analysis | **Yes — Demo/Pro key** |
| `GET /onchain/networks/solana/new_pools` | New-pools scan | **Yes — Demo/Pro key** |

**Verified 11 Dec 2026:** all `/onchain/*` endpoints return `401` without a key, and
`/coins/list/new` is PRO-only. Keyless, `/simple/token_price/solana` allows only
**1 contract address per call** (error 10012 for batches) — so the app prices holdings
and watchlist items one at a time through a queue. Solana data comes from public RPC
endpoints (`api.mainnet-beta.solana.com`, with `solana.publicnode.com` and
`rpc.ankr.com/solana` as fallbacks) — no key needed.

### Rate limits (keyless)

CoinGecko's public API is shared and throttled. Sentinel queues requests (~4s apart
keyless, ~2s with a key) and backs off automatically on HTTP 429 (Retry-After aware,
up to 4 attempts). The status bar shows the queue and the last fetch time, so the
agent's waiting is visible instead of silent.

### API key (optional, free)

A free CoinGecko **Demo API key** unlocks the onchain endpoints above. Get one at
https://www.coingecko.com/en/api, paste it in the in-app **Settings** box (stored only
in your browser's localStorage, never sent anywhere except CoinGecko) or in `config.js`
for local use. **Never commit a key** — see `.env.example`.

## How Solana is used

Sentinel is built for Solana's long tail specifically:

- **Token analysis by mint or pool address** — paste a Solana mint (or, with a
  key, a DEX pool address) and the agent scores it from CoinGecko's Solana
  onchain data: top-pool liquidity, pool age, 24h transactions and volume.
- **Wallet check via public Solana RPC** — the app reads a wallet's SPL token
  accounts and SOL balance directly from public RPC endpoints
  (`api.mainnet-beta.solana.com`, with `solana.publicnode.com` and
  `rpc.ankr.com/solana` as fallbacks), then prices each holding via CoinGecko.
  Read-only: no wallet connection, no signing, no keys.
- **Long-tail scan** — the smallest-cap Solana meme coins CoinGecko tracks
  keyless, or genuinely newly created Solana pools from CoinGecko's onchain
  feed with a key, scored riskiest-first.

## Run it locally

```bash
# any static server works — the app is plain HTML + JS, no build step
python3 -m http.server 8123
# open http://localhost:8123/
```

Or open `index.html` directly — but some browsers block `fetch()` from `file://`,
so a local server is recommended.

## Tests

```bash
node tests/risk.test.mjs   # risk engine vs real CoinGecko fixtures (BONK, POPCAT, NUB + synthetics)
```

The risk engine (`risk.js`) is pure JS with no DOM or network dependencies, so it is
tested in Node against real API responses captured 11 Dec 2026 (in `tests/fixtures/`).
End-to-end browser checks (live API, no key) were run in jsdom during development;
see `DEMO.md` for the flows.

## Project layout

```
index.html    UI (4 tabs + settings)
styles.css    dark theme, no dependencies
app.js        CoinGecko client (queued, backoff), Solana RPC client, watchlist agent, scan
risk.js       transparent weighted risk engine (also unit-tested in Node)
config.js     API key (empty by default) + RPC list + poll interval
tests/        risk engine tests + real CoinGecko fixtures
DEMO.md       3-minute demo script for the submission video
.env.example  key configuration template (no real keys)
```

## Submission checklist

- [x] Public repo, live GitHub Pages demo
- [x] CoinGecko API is core; all data live; attribution on every display
- [x] README with setup steps, endpoint list, `.env.example`
- [x] 2–4 screenshots or GIFs in this README (required by the listing) — 4 tab screenshots in `docs/`
- [ ] Demo video (max 3 min) — script in `DEMO.md`, video to be recorded separately
- [ ] Submission form on Superteam Earn (hackathon page) — fill in repo + demo links

## Disclaimer

Sentinel is a hackathon demo, not financial advice. Verdicts are computed from live
CoinGecko data with the weights shown on screen — always do your own research. The
long tail is where most Solana losses happen; this agent exists to make the risk
visible before money moves.

## License

MIT
