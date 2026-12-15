# UNSHORTABLE 1.3.2 — developer handoff

## UX update

This source includes the earlier CI repair. Build and deploy from this folder. Keep the evidence version at 1.3.2. The engine, signed data format and approval checks are unchanged. Deploy the API and frontend together with Jupiter in paper mode. Use the updated recording guide in docs/DEMO-SCRIPT.md and the matching 48-second captioned insert. The insert uses the simulation only.

For local UI checks after building, run `node backend/scripts/examples.mjs --test-server` in a separate terminal. With Python Playwright and Chromium installed, run `python scripts/ux-check.py`, `python scripts/browser.py` and `python scripts/demo-check.py`. The first two use synthetic providers on loopback. Do not expose that test server.

## Fastest launch

From the repository root on Linux with Node 22.16.0 or Node 24.24.0, run `npm run build`, then `npm test`, then `npm start`. This also applies to GitHub source ZIPs. Default port 8787, or use the host's PORT. Open /#demo for the synthetic scenario. Open / for the desk. The offline HTML needs no server.

If pushing to GitHub, web/dist is intentionally ignored. Use Node 24 with build command `npm run build`, start command `npm start`, health path `/api/health`. Alternatively deploy the root Dockerfile via render.yaml. Do not deploy the synthetic test server. Use HTTPS.

### Server settings

- COINGECKO_API_KEY — CoinGecko Pro with on-chain, market chart and derivative access
- JUPITER_API_KEY — Jupiter swap quote access
- ORDER_SECRET — generate once with `openssl rand -hex 32` and keep stable for signatures and paper sessions
- SOLANA_RPC_URL — your mainnet RPC, optional public fallback
- SWAP_PROVIDER=jupiter — use mainnet quotes for the paper desk. The experimental Orca adapter is not covered by the wallet and quote labels in this demo.
- LIVE_EXECUTION=0 — keep off, no real orders. Leave FUNDING_UNITS_CONFIRMED unset unless checked.
- For local use only, copy backend/.env.example to backend/.env. Never commit keys or put them in web/.

### Release checks

1. Run `npm test`. From a second terminal run `node scripts/smoke.mjs https://YOUR-HOST` against the final site with no redirects. With no argument it checks localhost.
2. Run `npm run validate:live` with the same server settings. Inside the Docker container run `npm run validate:live` from /app with a writable working directory for its report, or validate locally with the same settings. Live checks consume API credits. Health and configured keys alone do not establish provider access.
3. Require 18/18 live checks before claiming a verified live case. Run `node scripts/smoke.mjs https://YOUR-HOST --case` to check the deployed analysis and independently verify its signature. Open /, click Analyze $25k POPCAT and export evidence. Start a paper session and reload. Record that result first. No wallet or real trade is necessary for this flow. Replace any failing market example with a supported mint and label it accurately.
4. Show /#demo separately. Keep the synthetic banner visible. Follow the two action buttons. Download a simulated evidence file and run `node backend/scripts/verify-evidence.mjs FILENAME.json`. Expect intact, reproduced, unsigned. The export covers the policy decision, not the independent slider stress. For live files add `--key PUBLIC_KEY` from the deployed /api/config evidenceKey.
5. Before submitting add public app, video and repository commit links to README. Check while signed out. Use the 48-second captioned simulation from this build inside the 2:36 recording script in docs. It is not the full entry.

## Handoff

Use docs/DEMO-SCRIPT.md or docs/UNSHORTABLE-1.3.2-Demo-Script.pdf. Only claim a live result you captured. The print brief is a decision record, not a trade receipt. The synthetic MP4 contains six captioned shots of the app, no audio. It starts at 01:36 in the edit. The standalone HTML does not provide live data. The sample PDF is from simulated data only.

## Verification scope

59 automated tests, 4 synthetic scenario replays, 3,000 seeded decay paths, production frontend build and Chromium checks. Demo widths 320, 390, 820 and 1440. Full UI using synthetic providers at 320, 390 and 1440. No live transaction. Two live checks passed (Solana RPC and Jupiter custody). Provider credentials were absent. Docker and Render were not run here. Treat the 95% downside as a model estimate. Reversal detection can lag.
