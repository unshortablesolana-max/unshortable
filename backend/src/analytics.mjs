// UNSHORTABLE analytics. Pure functions: no network, no clocks except arguments. Every number the app shows that
// is not raw market data comes from here, so this file is what the tests check.
export const DAY = 86400

// --- series -------------------------------------------------------------------------------------------------
// Pool OHLCV day candle [t, o, h, l, c, v]: t is the UTC day start, close is the price at t + 1 day.
// Only completed candles are used (t + 1 day <= now).
export function closesFromOhlcv(list, nowSec) {
  const m = new Map()
  for (const c of list || []) {
    const t = Number(c[0]),
      close = Number(c[4])
    if (!Number.isFinite(t) || !(close > 0) || t + DAY > nowSec) continue
    m.set(Math.round(t / DAY) * DAY + DAY, close)
  }
  return m
}
// CoinGecko market_chart daily points sit at 00:00 UTC (ms). The latest point can be "now"; keep only points within
// one hour of midnight, keyed to that midnight.
export function closesFromMarketChart(prices) {
  const m = new Map()
  for (const [ms, p] of prices || []) {
    const s = Number(ms) / 1000,
      off = ((s % DAY) + DAY) % DAY
    if (!(Number(p) > 0) || Math.min(off, DAY - off) > 3600) continue
    m.set(Math.round(s / DAY) * DAY, Number(p))
  }
  return m
}
const sortedKeys = (m) => [...m.keys()].sort((a, b) => a - b)

export function logReturns(m) {
  const k = sortedKeys(m),
    t = [],
    r = []
  for (let i = 1; i < k.length; i++)
    if (k[i] - k[i - 1] === DAY) {
      t.push(k[i])
      r.push(Math.log(m.get(k[i]) / m.get(k[i - 1])))
    }
  return { t, r }
}
// Daily log returns of y (token) and x (hedge) on the same consecutive day pairs.
export function alignedReturns(yMap, xMap) {
  const t = [],
    y = [],
    x = []
  for (const k of sortedKeys(yMap)) {
    const p = k - DAY
    if (yMap.has(p) && xMap.has(k) && xMap.has(p)) {
      t.push(k)
      y.push(Math.log(yMap.get(k) / yMap.get(p)))
      x.push(Math.log(xMap.get(k) / xMap.get(p)))
    }
  }
  return { t, y, x }
}

// --- statistics ---------------------------------------------------------------------------------------------
// Daily log-return variance below this is treated as a flat price: no meaningful statistics can be drawn from it.
export const EPS = 1e-10
export const finite = (v) => (Number.isFinite(v) ? v : null)
export const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length
export function variance(a) {
  if (a.length < 2) return NaN
  const m = mean(a)
  return a.reduce((s, v) => s + (v - m) ** 2, 0) / (a.length - 1)
}
export function covariance(a, b) {
  const ma = mean(a),
    mb = mean(b)
  let s = 0
  for (let i = 0; i < a.length; i++) s += (a[i] - ma) * (b[i] - mb)
  return s / (a.length - 1)
}
export const isFlat = (a) => !(variance(a) > EPS)
export function quantile(a, q) {
  const s = [...a].sort((p, r) => p - r),
    i = (s.length - 1) * q,
    lo = Math.floor(i)
  return s[lo] + (s[Math.min(lo + 1, s.length - 1)] - s[lo]) * (i - lo)
}
export function fit(y, x) {
  const vx = variance(x),
    vy = variance(y)
  if (!(vx > EPS) || !(vy > EPS)) return { beta: NaN, rho: NaN, r2: NaN, residVar: NaN, vy, degenerate: true }
  const c = covariance(y, x)
  const beta = c / vx,
    rho = c / Math.sqrt(vx * vy)
  const resid = y.map((v, i) => v - beta * x[i])
  return { beta, rho, r2: rho * rho, residVar: variance(resid), vy }
}
// Share of `raw` variance removed in `hedged`. Null when there is no variance to remove.
export function varianceRemoved(hedged, raw) {
  const v = variance(raw)
  if (!(v > EPS) || hedged.length !== raw.length) return null
  return 1 - variance(hedged) / v
}

// Out-of-sample check: estimate the hedge ratio on the earlier half, apply it unchanged to the later half, and report
// how much of the later half's variance it actually removed. Can be negative: a hedge that adds risk.
export function outOfSample(y, x, trainShare = 0.5) {
  const n = y.length,
    s = Math.floor(n * trainShare)
  if (s < 20 || n - s < 15) return null
  const train = fit(y.slice(0, s), x.slice(0, s))
  if (!Number.isFinite(train.beta)) return null
  const yt = y.slice(s),
    xt = x.slice(s)
  const vr = varianceRemoved(yt.map((v, i) => v - train.beta * xt[i]), yt)
  return { betaTrain: train.beta, varianceRemoved: vr, trainDays: s, testDays: n - s }
}
export function rollingBeta(t, y, x, window = 30, step = 5) {
  const out = []
  for (let e = window; e <= y.length; e += step) {
    const f = fit(y.slice(e - window, e), x.slice(e - window, e))
    if (Number.isFinite(f.beta)) out.push({ t: t[e - 1], beta: f.beta })
  }
  return out
}
// On the hedge asset's worst 10% of days, how much did the token move per unit of the hedge's move?
export function downsideCapture(y, x, q = 0.1) {
  const cut = quantile(x, q),
    idx = x.map((v, i) => (v <= cut ? i : -1)).filter((i) => i >= 0)
  if (idx.length < 5) return null
  const mx = mean(idx.map((i) => x[i])),
    my = mean(idx.map((i) => y[i]))
  return { days: idx.length, hedgeMove: Math.expm1(mx), tokenMove: Math.expm1(my), ratio: mx !== 0 ? my / mx : null }
}
export function maxDrawdown(m) {
  let peak = -Infinity,
    dd = 0
  for (const k of sortedKeys(m)) {
    const p = m.get(k)
    peak = Math.max(peak, p)
    dd = Math.min(dd, p / peak - 1)
  }
  return dd
}
// Largest rise over any window of `days` (inclusive). Used to show how far the hedge asset has run against a short.
export function maxRise(m, days) {
  const k = sortedKeys(m)
  let best = 0
  for (let i = 0; i < k.length; i++)
    for (let j = i + 1; j < k.length && k[j] - k[i] <= days * DAY; j++)
      best = Math.max(best, m.get(k[j]) / m.get(k[i]) - 1)
  return best
}


// --- hedge evidence -----------------------------------------------------------------------------------------
// Variance removed (VR) is what regressions report. Dollar risk scales with volatility, so the change in day-to-day
// swings is 1 - sqrt(1 - VR): removing 70% of variance cuts volatility by about 45%. A negative VR is a hedge that
// added risk; the same formula then gives the (negative) cut, e.g. VR = -400% is a 124% increase in volatility.
export const volCut = (vr) => (Number.isFinite(vr) ? 1 - Math.sqrt(Math.max(0, 1 - Math.min(1, vr))) : null)

// Estimation window for hedge ratios: 60 days when the history allows, never less than 30.
export const fitWindow = (n) => (n >= 150 ? 60 : Math.max(30, Math.floor(n / 3)))
// How often the hedge ratio is reset. The same rule drives the walk-forward test, the replay and the ticket.
export const rebalanceDays = (horizonDays) => Math.max(1, Math.min(30, Math.round(horizonDays)))
const RECENT = 30

export function classifyDecay(recent, base) {
  if (!Number.isFinite(recent)) return 'unknown'
  if (recent < 0.1) return 'broken'
  if (Number.isFinite(base) && base > 0 && recent < 0.6 * base) return 'weakening'
  return 'stable'
}

/*
 Walk-forward test, no look-ahead. The hedge ratio is fitted on the `window` days before each reset and held until the
 next one. Resets fall on fixed calendar days (UTC day number divisible by `rebalance`), never on dates counted back
 from the end of the data, so adding a new day never changes any earlier day's result: the history is exactly what a
 monitor running each day would have computed. A ratio of zero or below means no short is opened.
 The evaluated days are split in two:
   selection half (older)  used only to rank and choose instruments
   held-out half (recent)  used only to report the chosen instrument's effectiveness and grade it
 so the headline number is never the one the choice was optimised on.
*/
export const isResetDay = (t, rebalance) => Math.round(t / DAY) % rebalance === 0
export function walkForward(t, y, x, { window = 60, rebalance = 30, detail = true } = {}) {
  const n = y.length
  if (n - window < 40) return null
  const beta = new Array(n).fill(0)
  const blocks = []
  let bb = 0
  for (let i = window; i < n; i++) {
    if (i === window || isResetDay(t[i], rebalance)) {
      const f = fit(y.slice(i - window, i), x.slice(i - window, i))
      bb = Number.isFinite(f.beta) && f.beta > 0 ? f.beta : 0
      blocks.push({ t: t[i], beta: bb })
    }
    beta[i] = bb
  }
  const days = [],
    hedged = [],
    raw = [],
    used = []
  for (let i = window; i < n; i++) {
    days.push(t[i])
    raw.push(y[i])
    hedged.push(y[i] - beta[i] * x[i])
    used.push(beta[i])
  }
  const m = hedged.length,
    sel = Math.floor(m / 2)
  const recentN = Math.min(RECENT, m - sel)
  const out = {
    window,
    rebalance,
    days: m,
    selectionDays: sel,
    heldOutDays: m - sel,
    selectionVarianceRemoved: varianceRemoved(hedged.slice(0, sel), raw.slice(0, sel)),
    varianceRemoved: varianceRemoved(hedged.slice(sel), raw.slice(sel)),
    fullVarianceRemoved: varianceRemoved(hedged, raw),
    recentVarianceRemoved: varianceRemoved(hedged.slice(-recentN), raw.slice(-recentN)),
    recentDays: recentN,
    currentBeta: fit(y.slice(-window), x.slice(-window)).beta,
    rolling: [],
    timeline: [],
  }
  if (!detail) return out
  for (let i = RECENT; i <= m; i += 2) out.rolling.push({ t: days[i - 1], eff: finite(varianceRemoved(hedged.slice(i - RECENT, i), raw.slice(i - RECENT, i))) })
  // Causal decay status for each held-out day: what the monitor would have said on that day.
  for (let i = Math.max(RECENT, sel); i <= m; i++) {
    const recent = varianceRemoved(hedged.slice(i - RECENT, i), raw.slice(i - RECENT, i))
    const base = varianceRemoved(hedged.slice(0, i), raw.slice(0, i))
    out.timeline.push({ t: days[i - 1], status: classifyDecay(recent, base), recent: finite(recent) })
  }
  // Average change in the ratio at each reset, relative to its level: what rebalancing will trade.
  const bs = blocks.map((b) => b.beta)
  const avg = bs.length ? mean(bs) : 0
  out.turnover = bs.length > 1 && avg > 0 ? mean(bs.slice(1).map((b, i) => Math.abs(b - bs[i]))) / avg : 0
  return out
}

export const GRADES = [
  { min: 0.5, grade: 'strong' },
  { min: 0.25, grade: 'partial' },
  { min: -Infinity, grade: 'none' },
]
export const gradeFor = (vr) => (Number.isFinite(vr) ? GRADES.find((g) => vr >= g.min).grade : 'none')

const pctTxt = (v) => `${Math.round(v * 100)}%`
// Is a hedge that worked over the history still working now?
export function decayStatus(wf) {
  if (!wf || !Number.isFinite(wf.recentVarianceRemoved)) return { status: 'unknown', note: 'Not enough history to test recent behaviour' }
  const all = wf.fullVarianceRemoved,
    recent = wf.recentVarianceRemoved,
    status = classifyDecay(recent, all)
  let since = null
  for (let i = wf.timeline.length - 1; i >= 0 && wf.timeline[i].status === status; i--) since = wf.timeline[i].t
  const note =
    status === 'broken'
      ? recent < 0
        ? `In the last ${wf.recentDays} days the hedge added risk (variance up ${pctTxt(Math.min(-recent, 99))}): it has stopped working`
        : `In the last ${wf.recentDays} days the hedge removed only ${pctTxt(recent)} of variance: it has stopped working`
      : status === 'weakening'
        ? `Variance removed in the last ${wf.recentDays} days (${pctTxt(recent)}) is well below its history (${pctTxt(all)})`
        : `Variance removed in the last ${wf.recentDays} days (${pctTxt(recent)}) is in line with its history (${pctTxt(all)})`
  return { status, note, since }
}

// candidates: [{ symbol, closes: Map }]. Ranked on the selection half only; graded on the held-out half.
export function rankHedges(tokenCloses, candidates, { rebalance = 30 } = {}) {
  const rows = []
  for (const c of candidates) {
    const a = alignedReturns(tokenCloses, c.closes)
    const n = a.y.length,
      window = fitWindow(n)
    if (n - window < 40) {
      rows.push({ symbol: c.symbol, days: n, insufficient: true, reason: `Only ${n} overlapping days` })
      continue
    }
    if (isFlat(a.x) || isFlat(a.y)) {
      rows.push({ symbol: c.symbol, days: n, insufficient: true, reason: isFlat(a.x) ? `${c.symbol} price did not move in this data` : 'The token price did not move in this data' })
      continue
    }
    const f = fit(a.y, a.x)
    const wf = walkForward(a.t, a.y, a.x, { window, rebalance })
    const roll = rollingBeta(a.t, a.y, a.x)
    const negative = !(wf.currentBeta > 0)
    rows.push({
      symbol: c.symbol,
      days: n,
      beta: wf.currentBeta,
      negativeBeta: negative,
      betaFullSample: f.beta,
      correlation: f.rho,
      r2: f.r2,
      walkForward: wf,
      volCut: volCut(wf.varianceRemoved),
      oos: outOfSample(a.y, a.x),
      decay: decayStatus(wf),
      rolling: roll,
      betaRange: roll.length ? [Math.min(...roll.map((r) => r.beta)), Math.max(...roll.map((r) => r.beta))] : null,
      downside: downsideCapture(a.y, a.x),
      maxRise30: maxRise(c.closes, 30),
      scatter: a.t.map((t, i) => [t, a.x[i], a.y[i]]),
      grade: negative ? 'none' : gradeFor(wf.varianceRemoved),
    })
  }
  const key = (r) => (r.insufficient ? -Infinity : (r.walkForward.selectionVarianceRemoved ?? -Infinity))
  rows.sort((p, q) => key(q) - key(p))
  return rows
}

// --- costs and risk -----------------------------------------------------------------------------------------
export const Z95 = 1.645
// Funding for a SHORT over `days`. ratePct: percent per interval; positive means longs pay shorts (income to the short).
export function shortFundingCost(notional, ratePct, intervalHours, days) {
  if (!Number.isFinite(ratePct) || !(intervalHours > 0)) return null
  return -notional * (ratePct / 100) * ((24 / intervalHours) * days)
}
// Approximate move in the hedge asset that liquidates an isolated short at `leverage` (venue rules differ).
export const liquidationMove = (leverage, maintenance = 0.01) => Math.max(0, 1 / leverage - maintenance)

export function sellSlowlyPlan(valueUsd, dailyVolumeUsd, participation) {
  if (!(dailyVolumeUsd > 0) || !(participation > 0) || !(valueUsd > 0)) return null
  const days = Math.max(1, Math.ceil(valueUsd / (dailyVolumeUsd * participation) - 1e-9))
  return { days, sliceUsd: valueUsd / days, participation }
}
/*
 Discrete sell schedule, the one the app actually runs: slice 1 is sold now, then one slice at each daily close.
 Inventory held through day k (k = 1..H) is max(0, 1 - k/D). Over a horizon of H days:
   varianceDays = sum of inventory^2   (scales daily variance into horizon variance)
   notionalDays = sum of inventory     (what a hedge sized to inventory is open for)
*/
export function schedule(D, H) {
  let varianceDays = 0,
    notionalDays = 0
  for (let k = 1; k <= H; k++) {
    const inv = Math.max(0, 1 - k / D)
    varianceDays += inv * inv
    notionalDays += inv
  }
  return { varianceDays, notionalDays, slicesInHorizon: Math.min(D, H), unsoldAtHorizon: Math.max(0, 1 - H / D) }
}

// Minimum leverage that fits the collateral cap, and whether that leverage survives the instrument's
// largest 30-day rise in the history.
export function collateralGovernor(notional, maxCollateralUsd, maxRise30, maxLeverage = 10) {
  const leverage = maxCollateralUsd > 0 ? Math.max(1, notional / maxCollateralUsd) : 1 // no cap: fully collateralised
  const liq = liquidationMove(leverage)
  if (leverage > maxLeverage) return { ok: false, leverage, liq, reason: `Your collateral cap would need ${leverage.toFixed(1)}x leverage` }
  if (Number.isFinite(maxRise30) && liq <= maxRise30)
    return {
      ok: false,
      leverage,
      liq,
      reason: `At ${leverage.toFixed(1)}x a ${Math.round(liq * 100)}% rise liquidates the short; the instrument rose ${Math.round(maxRise30 * 100)}% within 30 days in this history`,
    }
  return { ok: true, leverage, liq, collateralUsd: notional / leverage }
}

/*
 Strategy evaluation over ONE common horizon H, with states:
   verified    every cost input is observed or supplied by you, and the mandate holds
   conditional a cost input is unknown or rests on an unconfirmed assumption; never recommended
   rejected    breaks the mandate or the evidence; never recommended
 Only verified strategies can dominate others or be recommended.
 input:
   valueUsd, horizonDays, sigmaDaily, rebalanceDays,
   sellNow: { costUsd, costPct } | null
   slow: { days, sliceCostUsd, sliceCostPct } | null
   hedge: { available, venue, notional, feesUsd, rebalanceFeesUsd, carryPerDayUsd|null,
            carryStatus 'known'|'assumed'|'unknown', carrySource 'venue'|'user'|null,
            residSigmaDaily, effectiveness, decay, governor } | null
   mandate: { maxExitSlippage, minEffectiveness, allowSelling = true, allowHedging = true, maxTotalCostUsd = null }
 Each strategy also lists its cost inputs and where each came from (live quote, historical data, your setting, your
 rate, venue data, assumed, unknown), so a passed policy is never mistaken for independently observed costs.
*/
export function evaluateStrategies(p) {
  const H = p.horizonDays,
    V = p.valueUsd,
    m = p.mandate,
    R = p.rebalanceDays ?? rebalanceDays(H)
  const risk = (sigma, varDays) => V * sigma * Math.sqrt(varDays) * Z95
  const out = []
  const add = (o) => out.push({ reasons: [], assumptions: [], state: 'verified', ...o })
  const pct = (v, d = 1) => `${(v * 100).toFixed(d)}%`

  add({ id: 'hold', label: 'Hold, unhedged', costUsd: 0, riskUsd: risk(p.sigmaDaily, H), days: 0, baseline: true })

  if (p.sellNow && Number.isFinite(p.sellNow.costUsd)) {
    const o = { id: 'sell_now', label: 'Sell everything now', costUsd: p.sellNow.costUsd, riskUsd: 0, days: 0, reasons: [], assumptions: ['Live Jupiter quote; not guaranteed until executed'] }
    if (p.sellNow.costPct > m.maxExitSlippage) {
      o.state = 'rejected'
      o.reasons.push(`Exit cost ${pct(p.sellNow.costPct)} is above your ${pct(m.maxExitSlippage, 0)} limit`)
    }
    add(o)
  }

  const slow = p.slow && p.slow.days >= 2 && Number.isFinite(p.slow.sliceCostUsd) ? p.slow : null
  const sch = slow ? schedule(slow.days, H) : null
  const slowChecks = (o) => {
    o.assumptions.push('Slice 1 sells now, then one slice at each daily close; pool liquidity refills between slices')
    if (slow.sliceCostPct > m.maxExitSlippage) {
      o.state = 'rejected'
      o.reasons.push(`Each slice costs ${pct(slow.sliceCostPct)}, above your ${pct(m.maxExitSlippage, 0)} limit`)
    }
    if (sch.unsoldAtHorizon > 0) o.assumptions.push(`${Math.round(sch.unsoldAtHorizon * 100)}% still unsold at day ${H}; its later exit cost is not counted`)
  }
  if (slow) {
    const o = {
      id: 'sell_slow',
      label: `Sell over ${slow.days} days`,
      days: slow.days,
      costUsd: Math.max(0, slow.sliceCostUsd) * sch.slicesInHorizon,
      riskUsd: risk(p.sigmaDaily, sch.varianceDays),
      unsoldAtHorizon: sch.unsoldAtHorizon,
      reasons: [],
      assumptions: [],
    }
    slowChecks(o)
    add(o)
  }

  const h = p.hedge
  if (h) {
    const hedgeChecks = (o) => {
      if (!h.available) {
        o.state = 'rejected'
        o.reasons.push('No venue found to open this short')
      }
      if (!(h.effectiveness >= m.minEffectiveness)) {
        o.state = 'rejected'
        o.reasons.push(`Held-out walk-forward test removed ${Math.max(0, Math.round((h.effectiveness ?? 0) * 100))}% of variance; your minimum is ${Math.round(m.minEffectiveness * 100)}%`)
      }
      if (h.decay?.status === 'broken') {
        o.state = 'rejected'
        o.reasons.push(h.decay.note)
      }
      if (h.governor && !h.governor.ok) {
        o.state = 'rejected'
        o.reasons.push(h.governor.reason)
      }
      if (o.state !== 'rejected') {
        if (h.carryStatus === 'unknown') {
          o.state = 'conditional'
          o.reasons.push(`Carry cost on ${h.venue || 'the venue'} is unknown; enter it under your mandate`)
        } else if (h.carryStatus === 'assumed') {
          o.state = 'conditional'
          o.reasons.push('Funding units from CoinGecko are not yet confirmed for this venue')
        }
        if (h.decay?.status === 'weakening') o.assumptions.push(h.decay.note)
      }
      if (h.carrySource === 'user') o.assumptions.push('Carry rate entered by you, not fetched from the venue')
      o.assumptions.push(`Hedge ratio reset every ${R} days; today's carry rate held throughout`)
    }
    const carry = h.carryPerDayUsd
    const reb = h.rebalanceFeesUsd ?? 0
    const o = {
      id: 'hedge',
      label: `Hold and hedge for ${H} days`,
      costUsd: h.feesUsd + reb + (carry ?? 0) * H,
      rankCostUsd: h.feesUsd + reb + Math.max(0, carry ?? 0) * H,
      riskUsd: risk(h.residSigmaDaily, H),
      days: H,
      reasons: [],
      assumptions: [],
    }
    hedgeChecks(o)
    add(o)
    if (slow) {
      const share = sch.notionalDays / H
      const c = {
        id: 'hedge_sell_slow',
        label: `Hedge while selling over ${slow.days} days`,
        days: slow.days,
        costUsd: Math.max(0, slow.sliceCostUsd) * sch.slicesInHorizon + h.feesUsd + reb * share + (carry ?? 0) * sch.notionalDays,
        rankCostUsd: Math.max(0, slow.sliceCostUsd) * sch.slicesInHorizon + h.feesUsd + reb * share + Math.max(0, carry ?? 0) * sch.notionalDays,
        riskUsd: risk(h.residSigmaDaily, sch.varianceDays),
        unsoldAtHorizon: sch.unsoldAtHorizon,
        reasons: [],
        assumptions: ['Short reduced in step with each slice sold'],
      }
      slowChecks(c)
      hedgeChecks(c)
      add(c)
    }
  }

  // Permitted strategies and the total cost budget from the mandate.
  const SELLS = ['sell_now', 'sell_slow', 'hedge_sell_slow'],
    HEDGES_ = ['hedge', 'hedge_sell_slow']
  const carrySrc = h ? (h.carrySource === 'user' ? 'your rate' : h.carryStatus === 'known' ? 'venue data' : h.carryStatus === 'assumed' ? 'venue data, units assumed' : 'unknown') : null
  for (const o of out) {
    if (m.allowSelling === false && SELLS.includes(o.id)) {
      o.state = 'rejected'
      o.reasons.unshift('Your mandate does not allow selling')
    }
    if (m.allowHedging === false && HEDGES_.includes(o.id)) {
      o.state = 'rejected'
      o.reasons.unshift('Your mandate does not allow hedging')
    }
    const c = o.rankCostUsd ?? o.costUsd
    if (m.maxTotalCostUsd > 0 && c > m.maxTotalCostUsd) {
      o.state = 'rejected'
      o.reasons.push(`Expected cost $${Math.round(c).toLocaleString('en-US')} is above your $${Math.round(m.maxTotalCostUsd).toLocaleString('en-US')} budget`)
    }
    o.inputs = [
      ...(o.id === 'hold' ? [{ label: 'Volatility', source: 'historical data' }] : []),
      ...(o.id === 'sell_now' ? [{ label: 'Exit cost', source: 'live quote' }] : []),
      ...(SELLS.includes(o.id) && o.id !== 'sell_now' ? [{ label: 'Slice cost', source: 'live quote' }, { label: 'Daily volume', source: 'live data' }] : []),
      ...(HEDGES_.includes(o.id) ? [{ label: 'Hedge fit', source: 'historical data' }, { label: 'Fees', source: 'your setting' }, { label: 'Carry', source: carrySrc }] : []),
    ]
  }

  // Dominated: a VERIFIED strategy is no more expensive and leaves no more risk (strictly better on one).
  const rc = (o) => o.rankCostUsd ?? o.costUsd
  for (const o of out)
    o.dominated = out.some((q) => q !== o && q.state === 'verified' && rc(q) <= rc(o) && q.riskUsd <= o.riskUsd && (rc(q) < rc(o) || q.riskUsd < o.riskUsd))
  // Recommendation: verified only, most risk removed per dollar against holding.
  const base = out[0].riskUsd
  for (const o of out.slice(1)) {
    const c = rc(o)
    o.riskRemovedPerDollar = o.riskUsd >= base ? 0 : c > 0 ? (base - o.riskUsd) / c : Number.MAX_VALUE
  }
  const eligible = out.slice(1).filter((o) => o.state === 'verified' && o.riskRemovedPerDollar > 0)
  eligible.sort((a, b) => b.riskRemovedPerDollar - a.riskRemovedPerDollar)
  if (eligible[0]) eligible[0].recommended = true
  return out
}

// --- one ledger for every strategy ---------------------------------------------------------------------------
/*
 Runs one strategy over H days starting at index s of aligned daily returns {t, y, x}: y = token, x = hedge.
 Everything that touches P&L goes through this ledger: slice sales and their costs, the short's P&L, fees on every
 trade (open, each reduction, each ratio reset, close) and carry. The last row's `net` is the strategy result.
 The short has its own isolated margin account:
   margin    = collateral deposited (net of withdrawals) + the short's P&L so far
   deposited = what the user has put in. With a collateral budget it never exceeds the budget: a reset that would
               need more is cut down to what the budget can margin (event "reset capped"). Without a budget, top-ups
               are allowed and the peak is reported, so the capital the hedge really needed is visible.
 Liquidation is checked on DAILY CLOSES only (an approximation: intraday moves can liquidate earlier). It wipes the
 margin (the loss stops there) and the hedge is not reopened. Hedge ratios use only returns before each reset.
   p: { id, valueUsd, D, sliceCostPct, sellNowCostPct, feesPct, carryPerDayPct, window, rebalance, leverage,
        collateralBudget = null, maintenance = 0.01, close = true }
*/
export function simulate({ t, y, x }, s, H, p) {
  const V = p.valueUsd,
    id = p.id,
    D = p.D,
    fee = p.feesPct ?? 0,
    carryPct = p.carryPerDayPct ?? 0,
    lev = p.leverage ?? 1,
    mm = p.maintenance ?? 0.01,
    R = p.rebalance ?? 30,
    W = p.window ?? 60,
    budget = p.collateralBudget > 0 ? p.collateralBudget : null
  const selling = id === 'sell_slow' || id === 'hedge_sell_slow',
    hedging = id === 'hedge' || id === 'hedge_sell_slow'
  let P = 1,
    X = 1,
    inv = 1,
    cash = 0,
    units = 0,
    fees = 0,
    carry = 0,
    hedgePnl = 0,
    deposited = 0,
    peakDeposited = 0,
    capped = 0,
    sold = 0,
    liquidated = false
  const rows = []
  const margin = () => deposited + hedgePnl
  const betaAt = (i) => {
    const b = fit(y.slice(i - W, i), x.slice(i - W, i)).beta
    return Number.isFinite(b) && b > 0 ? b : 0
  }
  // Move the short to `target` units. Opens and resets re-margin it within the budget; reductions keep the margin.
  const trade = (target, kind, ev) => {
    if (kind === 'open' || kind === 'reset') {
      const have = margin()
      let need = (target * X) / lev - have
      if (need > 0 && budget != null) {
        const room = Math.max(0, budget - deposited)
        if (need > room + 1e-9) {
          target = Math.max(0, ((have + room) * lev) / X)
          need = room
          capped++
          ev?.push('reset capped by your collateral budget')
        }
      }
      deposited += need // negative = excess margin withdrawn
    }
    fees += Math.abs(target - units) * X * fee
    units = target
    if (units === 0) deposited -= margin() // close: whatever margin is left comes back
    peakDeposited = Math.max(peakDeposited, deposited)
  }
  const sellSlice = () => {
    sold++
    const f = sold >= D ? inv : 1 / D
    cash += V * P * f * (1 - p.sliceCostPct)
    inv = sold >= D ? 0 : inv - f
  }
  const row = (k, event) =>
    rows.push({ day: k, t: t[s + k - 1] ?? null, price: P, hedgePrice: X, inventory: inv, hedgeNotional: units * X, margin: units > 0 ? margin() : 0, deposited, cash, fees, carry, hedgePnl, net: cash + V * P * inv + hedgePnl - fees - carry - V, event })

  // Day 0: initial trades at today's prices.
  const ev0 = []
  if (id === 'sell_now') {
    cash = V * (1 - p.sellNowCostPct)
    inv = 0
    ev0.push('sold everything')
  }
  if (selling) {
    sellSlice()
    ev0.push(`sold slice 1/${D}`)
  }
  if (hedging) {
    const b = betaAt(s)
    if (b > 0) {
      trade((b * V * P * inv) / X, 'open', ev0)
      ev0.unshift(`opened short at ratio ${b.toFixed(2)}`)
    } else ev0.push('no short: ratio not positive')
  }
  row(0, ev0.join('; ') || null)

  for (let k = 1; k <= H; k++) {
    const ev = []
    const ry = Math.expm1(y[s + k - 1]),
      rx = Math.expm1(x[s + k - 1])
    carry += units * X * carryPct
    const X1 = X * (1 + rx)
    hedgePnl += units * (X - X1)
    X = X1
    P *= 1 + ry
    if (units > 0 && margin() <= mm * units * X) {
      hedgePnl -= margin() // isolated margin: the loss stops at what was deposited
      units = 0
      liquidated = true
      ev.push('short liquidated (daily close)')
    }
    if (k < H) {
      if (selling && sold < D) {
        const before = inv
        sellSlice()
        ev.push(`sold slice ${sold}/${D}`)
        if (id === 'hedge_sell_slow' && units > 0) trade(before > 0 ? (units * inv) / before : 0, 'reduce')
      }
      if (hedging && !liquidated && k % R === 0 && inv > 0) {
        const b = betaAt(s + k)
        const target = (b * V * P * inv) / X
        if (Math.abs(target - units) * X > 1e-9) {
          trade(target, units === 0 ? 'open' : 'reset', ev)
          ev.unshift(`reset ratio to ${b.toFixed(2)}`)
        }
      }
    } else if (units > 0 && p.close !== false) {
      trade(0, 'close')
      ev.push('closed short')
    }
    row(k, ev.join('; ') || null)
  }
  return { net: rows[rows.length - 1].net, rows, liquidated, peakCollateral: peakDeposited, capped }
}

// --- historical replay ----------------------------------------------------------------------------------------
// Every strategy over past H-day windows, each through the same ledger. Windows are anchored so the latest one ends
// on the most recent day. Exit costs use TODAY's quotes as percentages, because past order books are not available.
export const STRATEGIES = ['hold', 'sell_now', 'sell_slow', 'hedge', 'hedge_sell_slow']
export function replay({ t, y, x }, p) {
  const H = p.horizonDays,
    W = p.window ?? fitWindow(y.length),
    step = p.step ?? 5
  const n = y.length,
    starts = []
  for (let s = n - H; s >= W; s -= step) starts.unshift(s)
  const D = p.slow?.days >= 2 ? p.slow.days : null
  const ids = STRATEGIES.filter((k) => (k === 'sell_now' ? Number.isFinite(p.sellNowCostPct) : k.includes('slow') ? D : true))
  if (starts.length < 3) return { windows: 0, horizonDays: H, reason: `A ${H}-day replay needs at least ${W + H + 2 * step} days of overlapping history; this token has ${n}` }
  const res = Object.fromEntries(ids.map((k) => [k, []])),
    liq = Object.fromEntries(ids.map((k) => [k, 0])),
    peak = Object.fromEntries(ids.map((k) => [k, 0])),
    cap = Object.fromEntries(ids.map((k) => [k, 0]))
  const latest = {}
  for (const s of starts)
    for (const id of ids) {
      const r = simulate({ t, y, x }, s, H, {
        id,
        valueUsd: p.valueUsd,
        D,
        sliceCostPct: p.slow?.sliceCostPct ?? 0,
        sellNowCostPct: p.sellNowCostPct,
        feesPct: p.feesPct ?? 0,
        carryPerDayPct: p.carryPerDayPct ?? 0,
        window: W,
        rebalance: p.rebalance ?? rebalanceDays(H),
        leverage: p.leverage ?? 1,
        collateralBudget: p.collateralBudget ?? null,
      })
      res[id].push(r.net)
      if (r.liquidated) liq[id]++
      peak[id] = Math.max(peak[id], r.peakCollateral)
      if (r.capped) cap[id]++
      if (s === starts[starts.length - 1]) latest[id] = r
    }
  const summary = {}
  for (const k of ids) {
    const a = res[k]
    summary[k] = {
      median: quantile(a, 0.5),
      p05: quantile(a, 0.05),
      worst: Math.min(...a),
      best: Math.max(...a),
      beatHold: k === 'hold' ? null : a.filter((v, i) => v > res.hold[i]).length / a.length,
      liquidations: liq[k],
      peakCollateral: peak[k],
      cappedWindows: cap[k],
      windows: a.length,
    }
  }
  const ledgerId = D ? 'hedge_sell_slow' : 'hedge'
  const last = starts[starts.length - 1]
  return {
    windows: starts.length,
    horizonDays: H,
    window: W,
    step,
    rebalance: p.rebalance ?? rebalanceDays(H),
    collateralBudget: p.collateralBudget ?? null,
    from: t[starts[0]],
    to: t[last + H - 1],
    summary,
    // Latest window: every strategy's daily net value, and the full ledger of one of them.
    paths: Object.fromEntries(ids.map((k) => [k, latest[k].rows.map((r) => r.net)])),
    ledger: { strategy: ledgerId, start: t[last - 1] ?? t[last], rows: latest[ledgerId].rows, result: res[ledgerId][res[ledgerId].length - 1] },
    ...(p.raw ? { raw: res } : {}),
  }
}
