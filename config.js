/* Sentinel configuration.
 * The app works with NO key (public CoinGecko endpoints) and unlocks the
 * full onchain checks when a free CoinGecko Demo API key (or a Pro key)
 * is supplied. Keys are NEVER committed: put yours in the in-app
 * Settings box instead (stored only in your browser's localStorage),
 * or copy this file locally and fill it in without committing it.
 */
window.SENTINEL_CONFIG = {
  // Optional: paste a CoinGecko Demo API key here for local use only.
  // Leave empty to run keyless. Never commit a real key.
  coingeckoApiKey: '',
  // 'demo' or 'pro' — decides which header is sent (x-cg-demo-api-key / x-cg-pro-api-key)
  coingeckoApiKeyType: 'demo',
  // Solana RPC endpoints, tried in order. Public, no key needed.
  solanaRpcs: [
    'https://api.mainnet-beta.solana.com',
    'https://solana.publicnode.com',
    'https://rpc.ankr.com/solana'
  ],
  // How often the watchlist re-checks (ms). 90s keeps us inside the
  // keyless CoinGecko rate limit even with several watched tokens.
  watchlistPollMs: 90000,
  // Max token holdings priced per wallet analysis (keyless: 1 request each)
  maxHoldingsPriced: 10
};
