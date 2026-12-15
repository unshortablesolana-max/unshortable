# UNSHORTABLE: hedge what you can't sell. Know when you shouldn't.

[Open the app](https://unshortable.onrender.com/) · [Watch the 2:36 demo](docs/recording/UNSHORTABLE.mp4) · [Try the simulation](https://unshortable.onrender.com/#demo) · [Submission commits](https://github.com/unshortablesolana-max/unshortable/commits/main/) · [Base revision 17d2615](https://github.com/unshortablesolana-max/unshortable/commit/17d2615d08d815fecca26990ff53532a8588179b)

**A $25,000 POPCAT position. Sell now or split it?** In the recorded paper run, Jupiter quoted $24,832.41 for the full position. Two daily sales had an estimated cost of $134.40 against the CoinGecko market price, about $33 less than an immediate exit. Waiting leaves exposure to price moves and changing liquidity.

The [recording](docs/RELEASE.md) uses a local paper build, a real CoinGecko snapshot and four Jupiter mainnet quotes. The $100,000 stress scenario is synthetic. No trade was placed.

**Decision engine 1.3.2** · [Quick deploy](START-HERE.md) · [Offline simulation](UNSHORTABLE-demo.html) · Paper mode by default.

**Trading & Financial Markets track · Solana · CoinGecko API**

**Try it in 30 seconds.** Select **Link breaks** on the home chart. The simulated SOL hedge changes from passing to rejected. Open **Try the $100k simulation**, choose **2 Break**, then **3 Sell** to see how permission to sell changes the decision. No wallet is needed. For a market case, use **Analyze $25k POPCAT** on a configured host. The position is hypothetical.

[Watch the 48-second simulation](UNSHORTABLE-1.3.2-Simulation.mp4) · [Follow the recording guide](docs/DEMO-SCRIPT.md)

You hold a Solana long-tail token you can't short, and selling it all at once moves the price. Treasuries holding their own token, funds with unlocked allocations, contributors paid in tokens and LPs all face this. UNSHORTABLE turns a protection mandate into a decision it can prove, and refuses to execute anything the mandate rejects.

1. **What does selling really cost?** The paper desk requests Jupiter quotes at 10%, 25%, 50% and 100% of the position against CoinGecko’s market price. Missing prices stay unavailable.
2. **Which liquid perp actually tracks it, and does it still?** SOL, BTC, ETH, JUP, WIF and BONK, tested walk-forward with no look-ahead. Instruments are **ranked on the older half** of the test and **graded on the newer, held-out half**, with recent stability and feasibility checks that can affect the final selection. A decay monitor rejects a hedge that stopped working, even when its long-run history looks good.
3. **What does my mandate allow?** Limits are written in plain English or set field by field: max exit cost, max collateral, max leverage, max total cost, minimum variance removed, carry rate, and whether selling and hedging are allowed at all. Every strategy (hold, sell now, sell slowly, hedge, hedge while selling) is measured over the same horizon and marked **policy passed**, **conditional** or **rejected**, with its reasons and the source of each cost input (live quote, historical data, your setting, your rate, venue data, assumed).
4. **Can it act safely?** Only a selling strategy that passes the policy gets a sell approval. The approval is signed by the server and bound to the token, the exact slice, the wallet and both cost limits: the percentage limit and this order's share of the dollar budget. An order dies with its approval, a second order from the same approval replaces the first, and the approval is used up at execution, recorded on disk before the swap is sent. The order is rebuilt on a fresh quote and refused if it breaks the limit, and its settlement is read back from the chain. **Real selling is off unless the operator turns it on.**
5. **How would it have played out, and how is it going?** A historical replay runs every strategy through one ledger: fees, carry, ratio resets and liquidation all included. A paper **protection session** runs the plan from a start date, re-tests the hedge with fresh data, and proposes the next step.
6. **Can I check it?** Every live analysis exports an evidence file with all raw inputs, signed by the server. Anyone can re-run it offline and get the same decisions, see exactly what was changed, and check which server produced it.

## Run the demo

From a Git clone or GitHub ZIP on Linux with Node 22.16.0 or 24.24.0, run `npm run build`, then `npm test`, then `npm start`. Open http://localhost:8787/#demo. No credentials are required for the simulation. For current data, configure CoinGecko Pro and the Jupiter paper profile in [Setup](START-HERE.md). Real trading is off by default.

**For reviewers** · [Recording guide](docs/DEMO-SCRIPT.md) · [Seeded market and safety tests](docs/synthetic/simulations.md) · [Example decision brief](docs/Example-Brief.pdf)

## Run the 48-second case without credentials

Open **UNSHORTABLE-demo.html** locally or watch [the captioned walkthrough](UNSHORTABLE-1.3.2-Simulation.mp4). These are synthetic scenarios. They cannot place orders. For the complete hosted interface, build the web app and start the backend as below. Use /#demo to open the case directly.

1. A treasury holds $100k of locked TST. A full exit would cost 25%. The SOL proxy passes but needs about $146k of collateral.
2. Select **Link breaks**. Only the final 14 daily relationships change. The last 30 days now show 48% more variance with the short. No active protection passes.
3. Select **Selling allowed**. The model selects a 20-day exit. Use the stress controls to see how an adverse SOL move can compound a token loss.

The four cases are computed at build preparation by the same analysis service with deterministic synthetic providers. The build verifies the exact saved examples without rewriting them. For intentional updates, regenerate on Linux with Node 22.16.0 using `node backend/scripts/examples.mjs`, review the decisions and rerun tests. Run `npm run build` and `python scripts/offline.py` to refresh the standalone demo. The sliders compute gross linear P&L interactively. They never issue an approval.

![Locked treasury simulation](docs/preview/locked.png)
![Broken relationship](docs/preview/broken.png)
![Two-market shock simulation](docs/preview/stress.png)

## Testing and release

See [release notes and judging guide](docs/RELEASE.md). The first ranking period is separate from grading, but recent decay can veto an instrument. Interpret results as diagnostics with selection effects.

## Live market workflow (requires configured server)
1. Open the live app.
2. Type a mandate, for example *"Protect $100k of POPCAT for 30 days. Never pay more than 8% to exit, max $60k collateral"*, press **Fill the form**, check the fields and tick the confirmation. Or pick a token and fill the fields yourself.
3. Press **Find my hedge**. Read the verdict, then tap each strategy on the **Strategy desk** to see why it passed or failed.
4. Check the **Hedge decay monitor**, the **Hedge finder** and the **Historical replay** (open its day-by-day ledger).
5. Press **Start paper session** (try "14 days ago") to see the plan monitored on real closes, with proposed next steps.
6. **Download evidence**, then **Verify an evidence file** with the same file. Edit any input in it and verify again.
7. Optional: **Connect wallet** (Phantom, Solflare, Backpack or any Wallet Standard wallet). If live selling is on and your mandate approves a sale, **Sell today's slice** builds a Jupiter order. You review the signed approval and the order, then sign it.

## How CoinGecko API is used
CoinGecko data drives every number except the exit quotes. All calls are made on the server; the key never reaches the browser.

| Endpoint | Used for |
|---|---|
| `/onchain/networks/solana/tokens/{mint}` | Market price, decimals, 24h volume, liquidity, CoinGecko coin id |
| `/onchain/networks/solana/tokens/{mint}/pools` | Deepest pool, whose history is the token's price series; pool 24h volume |
| `/onchain/networks/solana/pools/{pool}/ohlcv/day?token={mint}` | Daily closes and volumes (up to 365 days): volatility, hedge tests, typical daily volume |
| `/coins/{id}/market_chart?interval=daily` | Daily 00:00 UTC prices for the six hedge instruments |
| `/derivatives/exchanges/list` and `/derivatives?coin_ids=` | Live perp venues and funding for the hedge instruments; whether the token has perps of its own |
| `/onchain/search/pools` | Token search, and resolving the token named in a plain-English mandate |
| `/onchain/networks/solana/tokens/multi/{mints}` | Symbols and prices for a connected wallet's holdings |

"Data by CoinGecko API" links to coingecko.com/en/api on every screen that shows CoinGecko data.

## How Solana is used
- **On-chain data:** SPL and Token-2022 balances for the connected wallet. Jupiter Perps SOL, BTC and ETH markets are confirmed live on each analysis by reading their custody accounts (owner must be the Perps program `PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu`).
- **Wallet:** Wallet Standard; mainnet account required; account switches and disconnects are followed.
- **Protected transaction:** the only transaction UNSHORTABLE builds is a Jupiter sell order, and only from a server-signed approval. The server rebuilds it on a fresh quote and re-checks the mandate. It parses the whole transaction (legacy or v0 only), requires the wallet to be a required signer and verifies its Ed25519 signature. An order expires with its approval (whichever comes first). Each approval executes at most once: it is used up by a synchronous check-and-set written to `STATE_FILE` before the swap is sent, so it stays used across restarts. After Jupiter executes, the server reads the transaction back over RPC and checks the token and USDC balance changes against the approval.
- **Live execution switch:** real selling is off by default. It turns on only with `LIVE_EXECUTION=1` and both `ORDER_SECRET` and `STATE_FILE` set. Run a single instance while it is on. With it off, the app still shows what the mandate would approve, and paper sessions follow the plan.
- **Hedge venue:** SOL, BTC and ETH hedges are modeled against Jupiter Perps, priced with its borrow fee, which the user enters (it cannot be negative). JUP, WIF and BONK use the top live venue from CoinGecko's derivatives data. Drift is never used as an execution venue. UNSHORTABLE does not open perp positions.

## Method
- **Hedge ratio** = covariance ÷ variance of daily log returns. It is fitted on the previous 60 days (fewer for short histories) and **reset every min(horizon, 30) days**. The same rule drives the walk-forward test, the replay, the paper session and the ticket. In the walk-forward test, resets fall on fixed calendar days (UTC day number divisible by the period), so adding a day of data never changes an earlier day's result. A test checks that revealing data one day at a time reproduces the whole history exactly. A ratio of zero or below means no short.
- **Selection vs evaluation:** the walk-forward days are split in two. Instruments are ranked on the older half; grades, the mandate check and the headline use only the newer half. If the top-ranked instrument has no venue, has broken recently or fails the collateral check, the next one is tried, and the skipped ones are listed with the reason.
- **Swing change** = 1 − √(1 − variance removed), because dollar risk scales with volatility. 70% of variance removed is a 45% cut in swings. A negative value is a hedge that made swings bigger, and it is shown that way, not clipped.
- **Decay monitor:** variance removed over the last 30 days, judged against history: below 10% is *broken* and the hedge is rejected; below 60% of history is *weakening*. The status for each held-out day uses only data up to that day.
- **Common horizon and exact schedule:** every strategy is measured over the same H days. Selling uses the schedule the app runs: slice 1 now, then one slice at each daily close. Risk = 1.645 × daily volatility × √(Σ inventory²) × value. Slices are exact integer token amounts.
- **Typical day:** slices are sized on the lower of 24h volume and a typical day: the 14-day median of the deepest pool's volume, scaled up to all pools (1–10×). One spiky day can't stretch the plan.
- **States:** *policy passed* = every cost input known (observed live or supplied by you), and the mandate holds; *conditional* = a cost unknown or unconfirmed; *rejected* = a limit, a permitted-strategy rule ("do not sell", "do not hedge"), the total cost budget or the evidence fails. Each strategy lists its inputs and where each came from. Only strategies that pass are recommended, can mark others as dominated, or get a sell approval. Funding income never counts when ranking.
- **Written mandate:** the parser uses fixed rules, not a model. Common ways of saying "do not sell" or "do not hedge" are mapped ("without selling my tokens", "keep my tokens", "selling is not allowed", "no shorts"), and any other negated mention of selling or hedging blocks a sale until it is rephrased. Number words are read as numbers ("twenty percent" is 20%). A risk word in a clause that no field accounts for ("maximum drawdown", "risk limit", "beta") is an instruction the mandate can't express, and it blocks a sale. A field stated twice with different values is a conflict and is left unset. Each rule records exactly which words and numbers it used. A number left over inside a clause it otherwise read ("with a stop loss of 20%") is flagged as critical, and so is any instruction the mandate cannot express (stop-loss, take-profit, trailing, price triggers), and so are unread phrases that look financial. When a written mandate is sent with an analysis, a sale is approved only if the user confirmed the fields, nothing critical is left, and every value in the text matches the value actually used, including the position, compared against the token amount and dollar value actually analysed.
- **Explicit confirmation:** every mandate, written or set in the form, must be confirmed before a sale is approved. Changing any limit, the position or the text clears the confirmation. The confirmation is recorded in the signed evidence.
- **Cumulative budget at execution:** the total cost budget is tracked per wallet and token across every approval in a plan. The plan starts with the first budgeted sale and keeps its original budget for the protection period. It binds every later sale of that token from that wallet, even if a new analysis has no budget at all. A lower budget tightens it, and a higher one only applies if the user explicitly replaces the plan (earlier spending still counts). Each sale may use what is left, shared by the slices still to sell, after the strategy's non-selling costs. The worst case (from the order's minimum proceeds) is reserved in `STATE_FILE` before the swap is sent, in the same atomic step that uses up the approval. It is then corrected to the settled cost, so the plan total can never exceed the budget, across restarts too. The order's floor is the stricter of the percentage limit and the remaining dollar allowance.
- **One ledger:** the replay and paper sessions run every strategy through one daily ledger. It covers slice sales and costs, the short's P&L, fees on every trade (open, each reduction, each reset, close) and carry. The short also has its own margin account: deposits never exceed the collateral cap, a reset that would need more is cut down (and counted), and with no cap the peak collateral needed is reported. Liquidation is checked on daily closes, an approximation (intraday moves can liquidate earlier), and the loss stops at the margin. The last row of the ledger is the strategy's result.
- **Replay:** overlapping H-day windows every 5 days, the latest ending on the latest day. If the history is too short for H-day windows, it says so instead of shortening H. Past order books are not available, so today's exit costs are applied as percentages.
- **Evidence:** `{ inputs, outputs }` hashed with SHA-256 and signed with the server's Ed25519 key (derived from `ORDER_SECRET`; public key at `/api/config`). The inputs hold everything the engine read: price series, volumes, quotes, venue data, mandate, written mandate and time. `compute(inputs)` is a pure function, so re-running it reproduces the outputs exactly. The hash and re-run check internal consistency and reproducibility, and the signature shows which server produced it. None of them proves on its own what CoinGecko or Jupiter returned.
- **Data checks:** history older than 3 days is rejected; a flat price is refused (no measurable risk) instead of producing NaN; a flat hedge series is skipped; any non-finite number is reported in `diagnostics`.

## Setup
Requirements: Node 22.16+.

```bash
# backend
cd backend
npm ci
cp .env.example .env        # set COINGECKO_API_KEY, SOLANA_RPC_URL, ORDER_SECRET and optional JUPITER_API_KEY (and TRUST_PROXY behind a load balancer)
                            # real selling also needs LIVE_EXECUTION=1 and STATE_FILE; leave it off until it has been tested
npm test                    # 66 tests
npm run validate:live       # 18 strict live checks; writes live-validation.json; exits non-zero on any failure

# web
cd ../web
npm ci
npm run typecheck
npm run build               # outputs web/dist, served by the backend

# run
cd ../backend && npm start  # http://localhost:8787
```
Or build one container from the repo root: `docker build -t unshortable . && docker run -p 8787:8787 --env-file backend/.env unshortable`.

For development, run `npm start` in `backend` and `npm run dev` in `web` (Vite proxies `/api`).

Other scripts (in `backend`):
- `npm run verify-evidence -- file.json [--key <hex>]`: offline check that an evidence file is intact, reproduces its decisions, and was signed by the server key you expect.
- `npm run case-study -- <mint> [usd] [days]`: writes a case study from live data to `docs/case-studies/` (Markdown plus evidence).
- `npm run decay-latency [-- paths]`: synthetic test of how fast the decay monitor flags a broken hedge, revealing data one day at a time as a live monitor would see it. Seeded result in `docs/synthetic/decay-latency.json` (1,000 paths per case): no false "broken" flags on stable paths; a collapse in the hedge ratio flagged in a median of 19 days (90th percentile 25); a reversal in a median of 10 days. These are synthetic paths, not evidence about real markets: this is daily statistical monitoring, not real-time crash protection.

## Built during the hackathon
The original project records an 11 December 2026 start. The 1.3.2 release combines conditional-instruction handling, a one-click $25,000 market check, aligned indexed closes, printable policy briefs, unsigned reproducible simulation files and independent deployment checks. The December 14 update adds the treasury simulation, independent two-market stress test, stale-result invalidation, evidence browser checks and offline walkthrough.

## Limits
- Daily data: intraday moves, intraday liquidations and intraday hedging error are not measured.
- One hedge instrument at a time; no multi-asset baskets.
- Carry is held at today's rate. Jupiter's borrow fee is entered by the user, not fetched.
- The decay monitor uses a 30-day window, so it flags a broken hedge after days to weeks, not hours.
- The written-mandate parser covers the fields listed above and nothing else; anything it can't read blocks a sale until it is resolved.
- The replay applies today's exit costs to past windows, and the windows overlap, so they are not independent. A replay is evidence, not a forecast.
- Paper sessions are stored in the browser, trade nothing, and are re-checked when the app is opened or on request; nothing runs in the background. A backdated session is a counterfactual: historical prices, but today's exit costs, volumes and venues.
- Real selling requires a single server instance (the used-approval file is local), and has not been tested on mainnet by this build.
- Exit quotes are not guaranteed until executed. Not financial advice.
