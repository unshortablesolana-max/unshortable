import test from 'node:test'
import assert from 'node:assert/strict'
import * as A from '../src/analytics.mjs'

const DAY = A.DAY
// Deterministic RNG + normal draws so results are reproducible.
function rng(seed) {
  let s = seed >>> 0
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296)
}
function normal(r) {
  return Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r())
}
const T0 = 1_760_000_000 - (1_760_000_000 % DAY)
// Price maps where token returns = beta(i) * hedge returns + noise.
function pair(n, beta, sx, se, seed = 7) {
  const r = rng(seed),
    x = new Map(),
    y = new Map()
  let px = 100,
    py = 1
  x.set(T0, px)
  y.set(T0, py)
  for (let i = 1; i <= n; i++) {
    const b = typeof beta === 'function' ? beta(i) : beta
    const rx = sx * normal(r),
      ry = b * rx + se * normal(r)
    px *= Math.exp(rx)
    py *= Math.exp(ry)
    x.set(T0 + i * DAY, px)
    y.set(T0 + i * DAY, py)
  }
  return { x, y }
}
const flatMap = (n, v = 1) => new Map(Array.from({ length: n + 1 }, (_, i) => [T0 + i * DAY, v]))

test('fit recovers a known beta and correlation; flat data is degenerate, not an error', () => {
  const { x, y } = pair(400, 1.5, 0.04, 0.03)
  const a = A.alignedReturns(y, x)
  const f = A.fit(a.y, a.x)
  assert.ok(Math.abs(f.beta - 1.5) < 0.12, `beta ${f.beta}`)
  assert.ok(Math.abs(f.r2 - 0.8) < 0.06, `r2 ${f.r2}`)
  const flat = A.fit(a.y, a.y.map(() => 0))
  assert.equal(flat.degenerate, true)
  assert.ok(Number.isNaN(flat.beta))
  assert.equal(A.varianceRemoved([1, 2], [0, 0]), null)
})

test('out-of-sample variance removed: high for a stable relationship, near zero for none', () => {
  const s = pair(300, 1.2, 0.04, 0.02)
  const a = A.alignedReturns(s.y, s.x)
  assert.ok(A.outOfSample(a.y, a.x).varianceRemoved > 0.7)
  const u = pair(300, 0, 0.04, 0.05, 11)
  const b = A.alignedReturns(u.y, u.x)
  assert.ok(A.outOfSample(b.y, b.x).varianceRemoved < 0.1)
  assert.equal(A.outOfSample(a.y.slice(0, 30), a.x.slice(0, 30)), null)
})

test('rankHedges: chosen on the selection half, graded on the held-out half', () => {
  const good = pair(200, 1.0, 0.04, 0.015, 3),
    bad = pair(200, 0.1, 0.04, 0.06, 5)
  const rows = A.rankHedges(good.y, [
    { symbol: 'NOISE', closes: bad.x },
    { symbol: 'SOL', closes: good.x },
  ])
  assert.equal(rows[0].symbol, 'SOL')
  assert.equal(rows[0].grade, 'strong')
  assert.equal(rows[0].decay.status, 'stable')
  assert.equal(rows[1].grade, 'none')
  const wf = rows[0].walkForward
  assert.equal(wf.selectionDays + wf.heldOutDays, wf.days)
  assert.ok(wf.selectionDays > 30 && wf.heldOutDays > 30)
  // The reported number is the held-out one, not the full-sample or selection one.
  assert.equal(rows[0].volCut, A.volCut(wf.varianceRemoved))
  assert.notEqual(wf.varianceRemoved, wf.selectionVarianceRemoved)
})

test('rankHedges: a held-out collapse is not hidden by a strong selection period', () => {
  // Strong relationship in the older half, none in the recent half.
  const { x, y } = pair(200, (i) => (i < 130 ? 1.2 : 0), 0.04, 0.02, 17)
  const [row] = A.rankHedges(y, [{ symbol: 'SOL', closes: x }])
  assert.ok(row.walkForward.selectionVarianceRemoved > 0.5, `selection ${row.walkForward.selectionVarianceRemoved}`)
  assert.ok(row.walkForward.varianceRemoved < 0.4, `held-out ${row.walkForward.varianceRemoved}`)
  assert.notEqual(row.grade, 'strong')
})

test('degenerate and adverse data: flat prices, negative beta', () => {
  const { x, y } = pair(200, 1, 0.04, 0.02, 4)
  const rows = A.rankHedges(y, [
    { symbol: 'FLAT', closes: flatMap(200, 5) },
    { symbol: 'SOL', closes: x },
  ])
  const flat = rows.find((r) => r.symbol === 'FLAT')
  assert.equal(flat.insufficient, true)
  assert.match(flat.reason, /did not move/)
  const flatToken = A.rankHedges(flatMap(200, 1), [{ symbol: 'SOL', closes: x }])
  assert.equal(flatToken[0].insufficient, true)
  // Negative beta: a short would add risk. Never graded as a hedge.
  const neg = pair(200, -1.2, 0.04, 0.01, 6)
  const [n] = A.rankHedges(neg.y, [{ symbol: 'SOL', closes: neg.x }])
  assert.equal(n.negativeBeta, true)
  assert.equal(n.grade, 'none')
  assert.ok(n.walkForward.varianceRemoved < 0.05, 'walk-forward never opens a long in place of a short')
  assert.equal(A.gradeFor(NaN), 'none')
  assert.equal(A.gradeFor(undefined), 'none')
})

test('volatility change from variance removed, including hedges that add risk', () => {
  assert.ok(Math.abs(A.volCut(0.7) - (1 - Math.sqrt(0.3))) < 1e-12)
  assert.equal(A.volCut(0), 0)
  // -400% variance removed = volatility up 124%, not clipped.
  assert.ok(Math.abs(A.volCut(-4) - (1 - Math.sqrt(5))) < 1e-12)
  assert.ok(A.volCut(-4) < -1.2)
  assert.equal(A.volCut(null), null)
  assert.equal(A.volCut(NaN), null)
})

test('decay: a flip is flagged broken, with a causal timeline; a stable hedge never is', () => {
  const { x, y } = pair(190, (i) => (i <= 150 ? 1.2 : -0.5), 0.04, 0.015, 21)
  const [row] = A.rankHedges(y, [{ symbol: 'SOL', closes: x }])
  assert.equal(row.decay.status, 'broken', JSON.stringify(row.decay))
  assert.ok(row.walkForward.recentVarianceRemoved < 0)
  assert.ok(row.decay.since, 'reports since when')
  // First broken day in the timeline comes after the regime change, within the 30-day lookback.
  const breakT = T0 + 151 * DAY
  const first = row.walkForward.timeline.find((d) => d.status === 'broken')
  assert.ok(first && first.t >= breakT && first.t <= breakT + 30 * DAY, `first broken ${first && (first.t - breakT) / DAY}`)
  const s = pair(190, 1.2, 0.04, 0.015, 22)
  const [ok] = A.rankHedges(s.y, [{ symbol: 'SOL', closes: s.x }])
  assert.ok(!ok.walkForward.timeline.some((d) => d.status === 'broken'))
})

test('series alignment skips gaps and incomplete candles', () => {
  const now = T0 + 3600
  const ohlcv = [
    [now - 3600, 1, 1, 1, 2, 0],
    [now - 3600 - DAY, 1, 1, 1, 1.5, 0],
    [now - 3600 - 2 * DAY, 1, 1, 1, 1.2, 0],
  ]
  const m = A.closesFromOhlcv(ohlcv, now)
  assert.equal(m.size, 2)
  assert.equal(m.get(now - 3600), 1.5)
  const mc = A.closesFromMarketChart([
    [(now - 3600) * 1000, 10],
    [(now - 3600 - DAY) * 1000 + 60000, 9],
    [now * 1000 + 5 * 3600 * 1000, 11],
  ])
  assert.deepEqual([...mc.keys()].sort(), [now - 3600 - DAY, now - 3600])
  assert.equal(A.logReturns(new Map([[0, 1], [DAY, 2], [3 * DAY, 3]])).r.length, 1)
})

test('funding sign for a short and liquidation distance', () => {
  assert.ok(Math.abs(A.shortFundingCost(10000, 0.01, 1, 1) + 24) < 1e-9)
  assert.ok(A.shortFundingCost(10000, -0.01, 8, 30) > 0)
  assert.equal(A.shortFundingCost(10000, NaN, 8, 30), null)
  assert.ok(Math.abs(A.liquidationMove(3) - (1 / 3 - 0.01)) < 1e-12)
})

test('discrete sell schedule matches the slices actually sold', () => {
  // Slice 1 now, then one per daily close: inventory through day k is 1 - k/D.
  assert.equal(A.schedule(2, 30).varianceDays, 0.25)
  assert.ok(Math.abs(A.schedule(5, 30).varianceDays - (0.64 + 0.36 + 0.16 + 0.04)) < 1e-12)
  assert.ok(Math.abs(A.schedule(5, 30).notionalDays - (0.8 + 0.6 + 0.4 + 0.2)) < 1e-12)
  const long = A.schedule(60, 30)
  assert.equal(long.slicesInHorizon, 30)
  assert.equal(long.unsoldAtHorizon, 0.5)
  // The schedule's variance equals the ledger's: sum of squared inventory held through each day.
  const { x, y } = pair(120, 1, 0.04, 0.02, 2)
  const a = A.alignedReturns(y, x)
  const run = A.simulate(a, 60, 30, { id: 'sell_slow', valueUsd: 1, D: 5, sliceCostPct: 0, window: 60 })
  const inv = run.rows.slice(0, 30).map((r) => r.inventory)
  assert.ok(Math.abs(inv.reduce((s, v) => s + v * v, 0) - A.schedule(5, 30).varianceDays) < 1e-12)
  const p = A.sellSlowlyPlan(100000, 50000, 0.1)
  assert.deepEqual([p.days, p.sliceUsd], [20, 5000])
  assert.equal(A.sellSlowlyPlan(1, 0, 0.1), null)
})

const MANDATE = { maxExitSlippage: 0.1, minEffectiveness: 0.25 }
const hedgeIn = (over = {}) => ({
  available: true,
  venue: 'Jupiter Perps',
  notional: 60000,
  feesUsd: 72,
  rebalanceFeesUsd: 0,
  carryPerDayUsd: 20,
  carryStatus: 'known',
  carrySource: 'venue',
  residSigmaDaily: 0.04,
  effectiveness: 0.55,
  decay: { status: 'stable' },
  governor: { ok: true },
  ...over,
})
const base = (over = {}) => ({
  valueUsd: 100000,
  horizonDays: 30,
  sigmaDaily: 0.06,
  sellNow: { costUsd: 15000, costPct: 0.15 },
  slow: { days: 20, sliceCostUsd: 200, sliceCostPct: 0.04 },
  hedge: hedgeIn(),
  mandate: MANDATE,
  ...over,
})
const byId = (o) => Object.fromEntries(o.map((x) => [x.id, x]))

test('strategies: common horizon, discrete sell-down risk, partial plans', () => {
  const o = byId(A.evaluateStrategies(base({ slow: { days: 60, sliceCostUsd: 100, sliceCostPct: 0.02 } })))
  assert.equal(o.sell_slow.costUsd, 3000, 'only slices sold within the horizon are costed')
  assert.equal(o.sell_slow.unsoldAtHorizon, 0.5)
  const two = byId(A.evaluateStrategies(base({ slow: { days: 2, sliceCostUsd: 100, sliceCostPct: 0.02 } })))
  assert.ok(Math.abs(two.sell_slow.riskUsd - 100000 * 0.06 * Math.sqrt(0.25) * A.Z95) < 1e-6)
})

test('unknown or assumed carry makes a hedge conditional and never recommended', () => {
  const unknown = byId(A.evaluateStrategies(base({ hedge: hedgeIn({ carryPerDayUsd: null, carryStatus: 'unknown' }) })))
  assert.equal(unknown.hedge.state, 'conditional')
  assert.ok(!unknown.hedge.recommended && !unknown.hedge_sell_slow.recommended)
  assert.equal(byId(A.evaluateStrategies(base({ hedge: hedgeIn({ carryStatus: 'assumed' }) }))).hedge.state, 'conditional')
  const review = A.evaluateStrategies({ valueUsd: 100000, horizonDays: 30, sigmaDaily: 0.06, sellNow: { costUsd: 15000, costPct: 0.15 }, slow: null, hedge: hedgeIn({ carryPerDayUsd: null, carryStatus: 'unknown' }), mandate: { maxExitSlippage: 0.2, minEffectiveness: 0.25 } })
  assert.equal(review.find((x) => x.recommended)?.id, 'sell_now')
  // A rate the user typed is labelled as theirs.
  const user = byId(A.evaluateStrategies(base({ hedge: hedgeIn({ carrySource: 'user' }) })))
  assert.ok(user.hedge.assumptions.some((a) => /entered by you/.test(a)))
})

test('mandate and evidence rejections', () => {
  const o = byId(A.evaluateStrategies(base()))
  assert.equal(o.sell_now.state, 'rejected')
  assert.equal(o.hedge.state, 'verified')
  assert.equal(A.evaluateStrategies(base()).filter((x) => x.recommended).length, 1)
  assert.equal(byId(A.evaluateStrategies(base({ hedge: hedgeIn({ effectiveness: 0.1 }) }))).hedge.state, 'rejected')
  assert.equal(byId(A.evaluateStrategies(base({ hedge: hedgeIn({ decay: { status: 'broken', note: 'x' } }) }))).hedge.state, 'rejected')
  assert.equal(byId(A.evaluateStrategies(base({ hedge: hedgeIn({ available: false }) }))).hedge.state, 'rejected')
  assert.equal(byId(A.evaluateStrategies(base({ hedge: hedgeIn({ governor: { ok: false, reason: 'cap' } }) }))).hedge_sell_slow.state, 'rejected')
  assert.equal(A.evaluateStrategies(base({ slow: null, hedge: hedgeIn({ effectiveness: 0 }) })).filter((x) => x.recommended).length, 0)
  assert.ok(!byId(A.evaluateStrategies(base({ slow: { days: 1, sliceCostUsd: 1, sliceCostPct: 0.01 } }))).sell_slow)
})

test('only verified strategies can dominate; funding income never buys a recommendation', () => {
  // A conditional hedge that is cheaper and safer must not mark the verified sell plan as dominated.
  const o = byId(A.evaluateStrategies(base({ slow: { days: 20, sliceCostUsd: 400, sliceCostPct: 0.04 }, hedge: hedgeIn({ carryPerDayUsd: null, carryStatus: 'unknown', feesUsd: 10, residSigmaDaily: 0.001 }) })))
  assert.equal(o.hedge.state, 'conditional')
  assert.equal(o.sell_slow.dominated, false)
  const inc = byId(A.evaluateStrategies(base({ hedge: hedgeIn({ carryPerDayUsd: -7 }) })))
  assert.ok(inc.hedge.costUsd < 0)
  assert.equal(inc.hedge.rankCostUsd, 72)
})

test('collateral governor', () => {
  const ok = A.collateralGovernor(60000, 30000, 0.3)
  assert.equal(ok.ok, true)
  assert.equal(ok.leverage, 2)
  assert.equal(A.collateralGovernor(60000, 20000, 0.4).ok, false)
  assert.equal(A.collateralGovernor(60000, 5000, 0).ok, false)
  assert.equal(A.collateralGovernor(60000, null, 0.3).leverage, 1)
})

test('ledger: fees, carry, resets and liquidation all reconcile to the strategy result', () => {
  const { x, y } = pair(200, 1.2, 0.04, 0.01, 13)
  const a = A.alignedReturns(y, x)
  const p = { valueUsd: 100000, D: 10, sliceCostPct: 0.03, sellNowCostPct: 0.15, feesPct: 0.0006, carryPerDayPct: 0.0003, window: 60, rebalance: 7 }
  for (const id of A.STRATEGIES) {
    const r = A.simulate(a, 100, 30, { ...p, id })
    const last = r.rows[r.rows.length - 1]
    assert.equal(r.net, last.net, id)
    assert.ok(Math.abs(last.net - (last.cash + 100000 * last.price * last.inventory + last.hedgePnl - last.fees - last.carry - 100000)) < 1e-6, id)
    if (id.startsWith('hedge')) {
      assert.ok(last.fees > 0 && last.carry > 0, `${id} charges fees and carry`)
      assert.equal(last.hedgeNotional, 0, 'closed at the end')
    }
  }
  // Resets cost fees: resetting weekly costs more than never resetting.
  const weekly = A.simulate(a, 100, 30, { ...p, id: 'hedge', rebalance: 7 }).rows.at(-1).fees
  const none = A.simulate(a, 100, 30, { ...p, id: 'hedge', rebalance: 30 }).rows.at(-1).fees
  assert.ok(weekly > none)
  // Liquidation: the hedge asset doubles in a week at 2x leverage. The loss stops at the posted collateral.
  const n = 100,
    t = [],
    yy = [],
    xx = []
  const r = rng(3)
  for (let i = 0; i < n; i++) {
    t.push(T0 + i * DAY)
    const rx = i >= 80 && i < 87 ? Math.log(1.12) : 0.03 * normal(r)
    xx.push(rx)
    yy.push(rx + 0.01 * normal(r))
  }
  const liq = A.simulate({ t, y: yy, x: xx }, 80, 15, { ...p, id: 'hedge', feesPct: 0, carryPerDayPct: 0, leverage: 2, rebalance: 30 })
  assert.equal(liq.liquidated, true)
  const ev = liq.rows.find((row) => /liquidated/.test(row.event ?? ''))
  assert.ok(ev, 'liquidation event recorded')
  const opened = liq.rows[0].hedgeNotional
  assert.ok(Math.abs(ev.hedgePnl + opened / 2) < 1e-6, `loss capped at collateral: ${ev.hedgePnl} vs ${-opened / 2}`)
  assert.equal(liq.rows.at(-1).hedgeNotional, 0)
})

test('replay: exact horizon, latest window ends today, ledger reconciles, no look-ahead', () => {
  const { x, y } = pair(300, 1.2, 0.04, 0.01, 13)
  const a = A.alignedReturns(y, x)
  const opts = { valueUsd: 100000, horizonDays: 90, sellNowCostPct: 0.15, slow: { days: 10, sliceCostPct: 0.03 }, feesPct: 0.0006, carryPerDayPct: 0.0003, raw: true }
  const r = A.replay(a, opts)
  assert.equal(r.horizonDays, 90, 'a 90-day request replays 90-day windows')
  assert.equal(r.to, a.t[a.t.length - 1], 'latest window ends on the latest day')
  assert.equal(r.ledger.rows.length, 91)
  assert.equal(r.ledger.result, r.ledger.rows.at(-1).net)
  assert.equal(r.raw.hedge_sell_slow.at(-1), r.ledger.rows.at(-1).net)
  assert.equal(r.summary.sell_now.median, -15000)
  const spread = (k) => r.summary[k].best - r.summary[k].worst
  assert.ok(spread('hedge') < spread('hold') * 0.7)
  // Truncating data after a window must not change that window's result.
  const short = { ...opts, horizonDays: 30 }
  const full = A.replay(a, short)
  const cut = A.replay({ t: a.t.slice(0, 250), y: a.y.slice(0, 250), x: a.x.slice(0, 250) }, short)
  const byStart = (rep) => Object.fromEntries(rep.raw.hedge.map((v, i, arr) => [rep.to - (arr.length - 1 - i) * 5 * DAY, v]))
  const f = byStart(full),
    c = byStart(cut)
  let shared = 0
  for (const k of Object.keys(c))
    if (k in f) {
      assert.ok(Math.abs(c[k] - f[k]) < 1e-9)
      shared++
    }
  assert.ok(shared > 10)
  // Not enough history: an explicit reason, not a silent shorter horizon.
  const tiny = A.replay({ t: a.t.slice(0, 120), y: a.y.slice(0, 120), x: a.x.slice(0, 120) }, opts)
  assert.equal(tiny.windows, 0)
  assert.match(tiny.reason, /90-day replay/)
})

test('drawdown, max rise and downside capture', () => {
  const m = new Map([
    [0, 100],
    [DAY, 150],
    [2 * DAY, 75],
    [3 * DAY, 90],
  ])
  assert.equal(A.maxDrawdown(m), -0.5)
  assert.equal(A.maxRise(m, 1), 0.5)
  const { x, y } = pair(200, 2, 0.04, 0.01, 9)
  const a = A.alignedReturns(y, x)
  const d = A.downsideCapture(a.y, a.x)
  assert.ok(d.ratio > 1.5 && d.ratio < 2.5 && d.tokenMove < d.hedgeMove)
})

test('decay history is causal: revealing one day at a time reproduces every earlier day exactly', () => {
  const r = rng(5),
    t = [],
    y = [],
    x = []
  for (let i = 0; i < 200; i++) {
    const rx = 0.04 * normal(r)
    t.push(T0 + i * DAY)
    x.push(rx)
    y.push((i < 150 ? 1.2 : 0.3) * rx + 0.02 * normal(r))
  }
  const full = A.walkForward(t, y, x, { window: 60, rebalance: 30 })
  let checked = 0
  for (const d of full.timeline) {
    const i = t.indexOf(d.t) + 1
    const p = A.walkForward(t.slice(0, i), y.slice(0, i), x.slice(0, i), { window: 60, rebalance: 30, detail: false })
    assert.equal(p.recentVarianceRemoved, d.recent, `day ${i}`)
    assert.equal(A.decayStatus({ ...p, timeline: [] }).status, d.status, `status day ${i}`)
    checked++
  }
  assert.ok(checked > 60)
  // Resets sit on fixed calendar days, so they do not move when data is added.
  assert.ok(t.filter((d) => A.isResetDay(d, 30)).every((d) => Math.round(d / DAY) % 30 === 0))
})

test('replay respects the collateral budget at every reset and reports the capital a hedge needed', () => {
  const t = [],
    y = [],
    x = []
  const r = rng(8)
  for (let i = 0; i < 130; i++) {
    t.push(T0 + i * DAY)
    const rx = i >= 80 ? 0.025 + 0.005 * normal(r) : 0.02 * normal(r)
    x.push(rx)
    y.push(rx + 0.005 * normal(r))
  }
  const a = { t, y, x }
  const base = { id: 'hedge', valueUsd: 100000, feesPct: 0.0006, carryPerDayPct: 0, window: 60, rebalance: 7, leverage: 2 }
  const free = A.simulate(a, 80, 40, base)
  const opened = free.rows[0].hedgeNotional / 2
  assert.ok(free.peakCollateral > opened * 1.2, `without a budget the hedge needed more: ${free.peakCollateral} vs ${opened}`)
  const capped = A.simulate(a, 80, 40, { ...base, collateralBudget: opened })
  assert.ok(capped.capped > 0)
  assert.ok(capped.peakCollateral <= opened + 1e-6, `never above the budget: ${capped.peakCollateral}`)
  assert.ok(capped.rows.some((row) => /capped/.test(row.event ?? '')))
  assert.ok(capped.rows.every((row) => row.deposited <= opened + 1e-6))
  const last = capped.rows.at(-1)
  assert.ok(Math.abs(last.net - (last.cash + 100000 * last.price * last.inventory + last.hedgePnl - last.fees - last.carry - 100000)) < 1e-6)
  const rep = A.replay(a, { valueUsd: 100000, horizonDays: 30, sellNowCostPct: 0.1, slow: null, feesPct: 0.0006, carryPerDayPct: 0, leverage: 2, collateralBudget: opened, rebalance: 7 })
  assert.ok(rep.summary.hedge.peakCollateral <= opened + 1e-6)
  assert.equal(rep.collateralBudget, opened)
})
