# Randomized simulations (synthetic)

## 1.3.2 rerun

Machine-readable results for [800 selection cases](selection.json), [5,000 mandates](mandate.json) and [40,000 simulated execution steps](execution.json) are included here. The earlier 1.3.1 results below are retained for comparison. All providers in these tests are synthetic.

Three seeded simulations run the real backend code against synthetic markets and a simulated Jupiter and chain. They show how the rules behave. They are not evidence about real markets or real liquidity. Run them from `backend/`.

## 1. Hedge selection: `node sim/selection.sim.mjs 200`

200 synthetic 200-day markets per case, through the full analysis service. The mandate locks sales, so a hedge is the only active protection.

| Case | Hedge passed policy | Wrong instrument |
|---|---|---|
| Token tracks nothing | 0 / 200 | 0 |
| Token = 1.4 × SOL + moderate noise | 197 / 200 | 0 |
| Token = 1.4 × SOL + heavy noise | 186 / 200 | 0 |
| Tracks SOL, last 14 days reversed | 13 / 200 | 0 |

The tracking cases that did not pass were rejected for a stated reason. Most often, a 1x short would have been liquidated by SOL's rise over the window, or the held-out test fell short of the 25% minimum. In the reversal case, 187 of 200 broken hedges were rejected. The 13 that passed reflect the daily monitor's lag: a reversal takes a median of 10 days to flag (see `decay-latency.json`).

## 2. Real-selling safety: `node sim/execution.fuzz.mjs 1000 40`

Live selling is switched on against simulated Jupiter and chain. 1,000 random sequences of 40 steps each (40,000 steps) mix the following:

- analyses with and without budgets, and explicit budget replacement
- orders and executes, including double-taps and replayed executes
- tampered approvals, and another wallet's approval or signature
- time jumps past order and approval expiry, and 30-day plan rollovers
- liquidity shocks and server restarts on the same state file
- two approvals obtained under one tight budget and executed at the same instant

Result, all run on v1.3.1:

- **0 violations.**
- **One sale per approval:** an approval never executed twice.
- **No unexplained swaps:** every swap sent matched a successful execution.
- **Budgets held:** no new spend took a plan past its budget. The highest use was 99.9% of budget.
- **Refusals as designed:** 1,433 tampered or missing approvals, 1,110 wrong wallets, 888 expired approvals, 472 expired orders, 207 reused approvals, 90 altered transactions, and 621 sales stopped at the final budget check, most of them simultaneous-approval races.

## 3. Mandate parser: `node sim/mandate.fuzz.mjs`

The fuzz generates 5,000 mandates from supported clauses. Half of them also contain an instruction the mandate cannot express, such as a stop-loss, take-profit, trailing stop, drawdown, "close everything if SOL falls 8%" or "unwind if it crashes".

| | 1.3.0 | 1.3.1 |
|---|---|---|
| Unenforceable instruction not flagged | 532 of 2,528 | 0 |
| Supported-only mandate wrongly blocked | 136 of 2,472 | 0 |

The misses in 1.3.0 came from two causes. "close" matched the exit-cost keyword "lose", so the 8% became a max exit cost. And conditional triggers were only recognised in the form "if it falls". The wrong blocks came from a repeated instruction (for example "don't sell" plus "without selling") being reported as not understood.
