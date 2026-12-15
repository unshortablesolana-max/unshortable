# UNSHORTABLE 1.3.2 | Trading & Financial Markets

**Pitch** — When a treasury cannot sell its own token, a short on SOL might protect it or double its exposure. UNSHORTABLE tests the relationship, prices an exit and shows when neither meets the treasury’s rules.

## Test status

59 backend tests pass. The TypeScript and Vite production build passes. Four simulated mandate combinations have explicit decision assertions. Chromium was exercised at 320, 390 and 1440 px in the simulation. Full analysis, evidence export, altered-file rejection, 14-day paper sessions, reload and stale-result removal were checked at 390 and 1440 px with synthetic providers. No live wallet trade was attempted.

To repeat after web build, run `node backend/scripts/examples.mjs --test-server` in one terminal, then `python scripts/browser.py` in another with Python Playwright and Chromium installed. Set CHROME to a browser executable if necessary. The loopback test server supplies synthetic data to the ordinary app. Never deploy or present this test server as live. Rebuild the standalone demo with `python scripts/offline.py` after building web.

## Before entering

1. Under backend, copy .env.example to .env and configure CoinGecko Pro and Jupiter API keys, RPC URL and a random ORDER_SECRET. Keep live execution off. Use server secrets on the hosting service.
2. Run npm run validate:live. Only 2 of 18 checks passed here, for Solana connectivity and Jupiter custody. No CoinGecko or Jupiter credentials were supplied. Require all checks to pass before showing a live case. Investigate provider failures or unsupported tokens without substituting simulations.
3. Build the included Dockerfile from repo root. Serve the container over HTTPS on port 8787 or the host PORT. Check /api/health and /api/config then perform one real-data paper session. Do not enable selling for the hackathon.
4. Use the [2:36 recording guide](DEMO-SCRIPT.md) with the 48-second synthetic insert. Record the hosted analysis and signed-file check yourself.
5. Publish the public GitHub repo after checking eligibility and commit dates. Add app, video and commit links at the top of README. Verify all links signed out. Submit to the [Trading track](https://superteam.fun/earn/listing/long-tail-trading-and-financial-markets-with-coingecko-data/).

## Interpretation

The 95% measure is a normal approximation, not a worst-case cap. Simulated liquidation is approximate. The proxy may need more cash collateral than the original position. Fee assumptions, current liquidity and overlapping historical windows limit generalization. No automated perp execution is included.
