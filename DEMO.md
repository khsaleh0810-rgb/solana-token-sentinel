# DEMO.md — Sentinel demo video script (max 3 min)

Record a single screen capture with voiceover. No slides — show the working app
at https://khsaleh0810-rgb.github.io/solana-token-sentinel/ . Keep each flow tight;
total under 3:00.

## 0:00–0:20 — The problem (show the app, not slides)
- "Most Solana losses happen in the long tail — tiny tokens with thin liquidity,
  new pools, and no reliable data. Sentinel is an agent that checks a token
  *before* you touch it, and keeps watching it afterwards."
- Point at the header: "Read-only by design — it never asks for a private key,
  never signs anything. Would you hand it your wallet? There's nothing to hand over."

## 0:20–1:00 — Flow 1: analyse a healthy token (POPCAT)
- Click the POPCAT preset. Wait for the verdict.
- "Live CoinGecko data — price, market cap, volume, price changes. The agent scores
  seven checks with visible weights and explains each one."
- Point at the verdict: SAFE, score ~13/100, and one or two signal rows
  (mid-cap, healthy turnover, FDV ≈ market cap).

## 1:00–1:40 — Flow 2: analyse a tiny long-tail token (NUB)
- Click the NUB preset.
- "Same agent, different token. This one has no reliable market cap — CoinGecko has
  no supply data for it. That's itself a risk signal."
- Point at the verdict: CAUTION, score ~40, with the "limited data" note —
  "the agent caps the verdict when its data is thin. It never calls a token SAFE
  on thin evidence."

## 1:40–2:20 — Flow 3: the agent acts — watchlist alert
- On the NUB result, click "+ Add to watchlist". (Thresholds are pre-filled:
  alert at −20% in 24h, −25% since added.)
- Lower the 24h threshold to −5% so it is already crossed, click "Add to watchlist".
- "Sentinel re-checks every 90 seconds. The threshold is already crossed, so…"
- Switch to the Watchlist tab: the alert is there — "NUB is down ~10% in 24h".
- "That's the agent behaviour: it doesn't just display data, it acts on it."

## 2:20–2:50 — Flow 4: scan the long tail
- Open the Scan tab, click "Scan now".
- "The smallest-cap Solana meme coins CoinGecko tracks, riskiest first.
  Most have no market-cap data at all — and the agent flags exactly that."
- Click "Analyse →" on one row to show the scan feeding back into analysis.

## 2:50–3:00 — Close
- "Everything you saw is live CoinGecko data — no cached or fake data.
  With a free Demo API key it unlocks the onchain checks: pool liquidity,
  pool age, transactions, and the new-pools scan. Read-only, no keys, no trades.
  Sentinel — see the risk before you ape in."

## If the Demo key is available when recording
- Paste the key in Settings first, then redo Flow 2 with a pool-age/liquidity
  callout: "With the key, five more onchain checks run — top-pool liquidity,
  pool age, transactions." (Optional — the keyless flows above are the core demo.)

## Backup lines (if live data is slow on the day)
- CoinGecko's keyless API is rate-limited; the app queues requests and shows the
  queue in the status bar. If a call takes a few seconds, say so on camera —
  it demonstrates the agent recovering from rate limits instead of failing.
- If a token 404s, use the POPCAT preset — it is indexed and always resolves.
