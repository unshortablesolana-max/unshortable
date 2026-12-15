# Ship UNSHORTABLE in paper mode

[App](https://unshortable.onrender.com/) · [2:36 walkthrough](docs/recording/UNSHORTABLE.mp4) · [Production checks](docs/RELEASE.md)

## Update the existing Render service

1. Deploy the reviewed revision from this folder using the root Dockerfile. If this is a native Node service, use Node 24, build with `npm run build` and start with `npm start`.
2. In **Environment**, retain the existing server-side CoinGecko Pro key and persistent random ORDER_SECRET. Set the following values explicitly on the service. Changes to render.yaml alone do not reset dashboard settings.

```dotenv
LIVE_EXECUTION=0
PAPER_QUOTE_PROVIDER=jupiter
SWAP_PROVIDER=jupiter
SOLANA_NETWORK=mainnet
SOLANA_RPC_URL=https://api.mainnet-beta.solana.com
```

A dedicated mainnet RPC is preferable under load. Remove any obsolete devnet overrides including PAPER_MAINNET_RPC_URL. A dedicated JUPITER_API_KEY is optional in this paper profile. Remove an invalid key rather than copying one from another product. Public Jupiter reads are paced at one start per 2.1 seconds, keyed reads at one per 1.05 seconds. Parallel identical reads share work. A rejected key is reported to the UI. No fallback changes provider or network mid-request.

The Docker image defaults to the Jupiter paper profile even if a legacy SWAP_PROVIDER is left over. For an intentional Orca test deployment use PAPER_QUOTE_PROVIDER=native with a complete Orca configuration. The paper override never reroutes live transactions. Leave execution off on this service.

## Verify before submitting

* Set RUN_LIVE_VALIDATION=1 for one deployment with LIVE_EXECUTION=0. In Render logs, look for the final **18/18 passed** line. Remove RUN_LIVE_VALIDATION afterwards so cold starts do not repeat the requests. Alternatively, use `npm run validate:live` in the Render shell from /app for Docker or from the project root on native Node. No public endpoint triggers this check.
* Open [config](https://unshortable.onrender.com/api/config). Require marketConfigured true, paperQuoteProfile true, swap.provider jupiter, swap.network mainnet and liveExecution false. Provider configuration alone does not prove quotes work.
* Run `node scripts/smoke.mjs https://unshortable.onrender.com --case` from the source directory. It checks the deployed HTML, paper mode, four usable POPCAT quote sizes, slice, evidence signature and recomputation. Allow a cold host to start. The historical record and current quotes may differ.
* Open the app while signed out, click **Analyze $25k POPCAT**, then **Exit curve**. Check all four proceeds. Use **Review evidence**, download and verify. Leave funding units unconfirmed unless separately established. No trade or wallet is needed.

If a provider fails, check credentials, RPC network, availability and quota. A new market result can legitimately differ from the recording. Preserve the previous deployment settings privately for rollback. Do not publish secrets, sessions or .env files.
