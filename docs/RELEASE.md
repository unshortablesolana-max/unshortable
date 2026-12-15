# UNSHORTABLE · Trading & Financial Markets

The recorded case uses the 1.3.2 decision engine. Market data, price timing, allowed costs and venue availability can change the chosen plan.

## Reproduce the release checks

From a clean checkout with Node 22.16.0 or 24.24.0, run `npm run build`, then `npm test`. The build checks all four saved scenarios against the engine and runs TypeScript and Vite. For the standalone HTML use `python scripts/offline.py` after building.

With Python Playwright and Chromium installed, run `node backend/scripts/examples.mjs --test-server` in a separate terminal. Set CHROME to the browser executable if needed. This server supplies synthetic data on loopback. Never deploy it.

```sh
python scripts/browser.py
python scripts/ux-check.py
python scripts/quote-check.py
python scripts/demo-check.py
node backend/scripts/decay-latency.mjs 1000
```

The release candidate passed 66 Node tests, the production build and four fixture checks on Node 24.24.0. Chromium passed the evidence, changed-cost rejection, reload and paper-session flows at 320, 390 and 1440 px. Guided simulation, navigation, quote failure and refresh passed at 320, 390, 820 and 1440 px. The seeded monitor test ran 1,000 paths per regime. The median time to flag a reversal was 10 days. These are synthetic tests.

## Public service

[Deployment steps](../START-HERE.md) cover the strict live checks. A local run without a CoinGecko Pro key did not pass. Only the deployed validator with the appropriate credentials and mainnet RPC can establish the service result. No wallet transaction was attempted.

For diagnosis, `node scripts/check-quotes.mjs https://unshortable.onrender.com` verifies a fresh market record from the public host before asking the local Jupiter adapter to price the same amounts. This makes additional read-only provider requests. It reports the hosted and local counts separately. It does not replace the hosted smoke test or live validator.

## Recorded case

At 21:48 UTC on 15 December 2026 the public host supplied the signed POPCAT market inputs. That deployment used an incomplete Orca configuration. A local paper instance used the same token and hedge price series, queried mainnet RPC and obtained new Jupiter quotes for all four sizes. The decision file was signed by the local instance. A separate backdated paper session uses current liquidity assumptions. No historical order books or realized returns are claimed.

The video has AI narration, edited loading time and a separately marked synthetic stress scenario. A signed record demonstrates consistency and the signing key. It cannot independently authenticate upstream prices.
