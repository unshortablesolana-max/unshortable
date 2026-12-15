// The decision engine as a pure function of its inputs. The service fetches market data into an `inputs` record;
// compute(inputs) turns it into the analysis. No network, no clock, no environment: the same inputs always give
// the same result, which is what makes the evidence file independently reproducible (verifyEvidence).
import { createHash } from 'node:crypto'
import * as A from './analytics.mjs'
import { must, fromAtomic } from './core.mjs'
import { HEDGES } from './hedges.mjs'

export const VERSION = '1.3.2'
const finite = A.finite

// --- shared helpers (also used by the service while gathering inputs) ------------------------------------------
export function tokenCloses(inputs) {
  return new Map(inputs.series.token.map((r) => [r[0], r[1]]))
}
// History checks: fresh data, enough days for a walk-forward test, and a price that actually moves.
export function checkHistory(closes, nowSec) {
  const last = Math.max(0, ...closes.keys())
  must(nowSec - last <= 3 * A.DAY, 'STALE', 'The token has no trading history in the last 3 days; its data is stale', 422)
  const tr = A.logReturns(closes)
  must(tr.r.length >= 80, 'SHORT_HISTORY', `Only ${tr.r.length} days of price history; at least 80 are needed for a walk-forward test`, 422)
  must(!A.isFlat(tr.r), 'NO_VARIANCE', 'The token price barely moved in this history, so there is no measurable risk to hedge', 422)
  return tr
}
// Daily volume used to size slices: the lower of the token's 24h volume and its typical day. The typical day is the
// 14-day median of the deepest pool's daily volume, scaled by the token's 24h volume across all pools versus that
// pool's (clamped to 1-10x). One spiky day therefore cannot stretch the plan.
export function dailyVolume(inputs) {
  const h24 = finite(inputs.token.volume24hUsd)
  const vols = inputs.series.token
    .slice(-14)
    .map((r) => r[2])
    .filter((v) => v > 0)
  const poolH24 = finite(inputs.pool?.volume24hUsd)
  const scale = h24 > 0 && poolH24 > 0 ? Math.min(10, Math.max(1, h24 / poolH24)) : 1
  const median14Pool = vols.length >= 7 ? A.quantile(vols, 0.5) : null
  const typical = median14Pool != null ? median14Pool * scale : null
  const usedUsd = h24 > 0 ? (typical > 0 ? Math.min(h24, typical) : h24) : typical
  return { h24Usd: h24, median14PoolUsd: median14Pool, scale, usedUsd: usedUsd > 0 ? usedUsd : null, basis: usedUsd === h24 ? '24h volume' : 'typical day (14-day median)' }
}
export const positionValue = (inputs) => fromAtomic(inputs.qtyAtomic, inputs.token.decimals) * inputs.token.priceUsd
// Slice plan in exact integer token units: slice = floor(position / days).
export function slicePlan(inputs) {
  const vol = dailyVolume(inputs)
  const plan = A.sellSlowlyPlan(positionValue(inputs), vol.usedUsd, inputs.params.participation)
  if (!plan) return { vol, plan: null, sliceAtomic: null, reason: 'No trading volume to size a sell plan' }
  if (plan.days < 2) return { vol, plan, sliceAtomic: null }
  const sliceAtomic = (BigInt(inputs.qtyAtomic) / BigInt(plan.days)).toString()
  if (sliceAtomic === '0') return { vol, plan: null, sliceAtomic: null, reason: `A ${plan.days}-day plan makes each slice smaller than one token unit` }
  return { vol, plan, sliceAtomic }
}
export const CURVE = [
  [1, 10],
  [1, 4],
  [1, 2],
  [1, 1],
]
export const mulDiv = (atomic, num, den) => ((BigInt(atomic) * BigInt(num)) / BigInt(den)).toString()

// A quote turned into a cost. costPct comes from the quote itself; costUsd scales it to the portion's value now.
function quoteView(q, portionUsd) {
  if (!q || q.error || !(q.markUsd > 0) || !Number.isFinite(q.outUsd)) return { error: q?.error ?? 'NO_QUOTE', message: q?.message ?? 'No quote' }
  const costPct = (q.markUsd - q.outUsd) / q.markUsd
  return { markUsd: q.markUsd, outUsd: q.outUsd, costPct, costUsd: costPct * portionUsd, router: q.router ?? null, fetchedAt: q.fetchedAt ?? null, atomic: q.atomic }
}

// Carry for a short of `notional` at the execution venue.
function carryFor(notional, ex, inputs) {
  const user = inputs.mandate.carryPctYear
  if (user != null) {
    must(ex?.costModel !== 'borrow' || user >= 0, 'BAD_CARRY', `${ex?.venue ?? 'This venue'} charges a borrow fee for shorts; it cannot be negative`)
    return { perDayUsd: (notional * user) / 100 / 365, status: 'known', source: 'user', label: `your rate for ${ex?.venue ?? 'the venue'} (${user}%/yr)` }
  }
  if (ex?.costModel === 'funding' && ex.funding?.fundingRate != null && ex.funding.intervalHours) {
    const ok = inputs.fundingConfirmed === '1' || (Array.isArray(inputs.fundingConfirmed) && inputs.fundingConfirmed.some((v) => ex.venue.toLowerCase().includes(v.toLowerCase())))
    return {
      perDayUsd: A.shortFundingCost(notional, ex.funding.fundingRate, ex.funding.intervalHours, 1),
      status: ok ? 'known' : 'assumed',
      source: 'venue',
      label: `${ex.venue} funding via CoinGecko, read as % per ${ex.funding.intervalHours}h`,
    }
  }
  return { perDayUsd: null, status: 'unknown', source: null, label: null }
}

// --- compute ------------------------------------------------------------------------------------------------
export function compute(inputs) {
  const { params, mandate, token: tok } = inputs
  const H = params.horizonDays,
    R = A.rebalanceDays(H),
    feesPct = params.feeBps / 10000
  const nowSec = Math.floor(inputs.now / 1000)
  const closes = tokenCloses(inputs)
  const tr = checkHistory(closes, nowSec)
  const sigmaDaily = Math.sqrt(A.variance(tr.r))
  const qty = fromAtomic(inputs.qtyAtomic, tok.decimals)
  const valueUsd = qty * tok.priceUsd
  must(valueUsd >= 1, 'TOO_SMALL', 'Position is worth less than $1')

  // Hedge candidates: ranked on the selection half of the walk-forward test, graded on the held-out half.
  const candidates = HEDGES.map((h) => ({ symbol: h.symbol, closes: new Map(inputs.series.hedges[h.symbol] ?? []) }))
  const ranked = A.rankHedges(closes, candidates, { rebalance: R })
  const hedges = ranked.map((r) => {
    const meta = inputs.hedgeMeta[r.symbol] ?? {}
    return { ...r, coinId: meta.coinId, stale: !!meta.stale, price: meta.lastPrice ?? null, venues: meta.venues ?? [], available: !!meta.execution, execution: meta.execution ?? null }
  })

  // Exits from live Jupiter quotes.
  const curve = inputs.quotes.curve.map((q) => ({ fraction: q.num / q.den, ...quoteView(q, (valueUsd * q.num) / q.den) }))
  const sellNow = curve[curve.length - 1]
  const sp = slicePlan(inputs)
  const slow = sp.plan
  const slowQuote = slow && slow.days > 1 ? quoteView(inputs.quotes.slice, valueUsd / slow.days) : slow ? sellNow : null

  // Choose the hedge: walk down the selection ranking to the first candidate that can actually be run (venue
  // available, not broken now, survives the collateral governor). Skipped candidates are reported with the reason.
  const skipped = []
  let best = null,
    governor = null
  for (const h of hedges) {
    if (h.insufficient || h.negativeBeta) continue
    const g = A.collateralGovernor(h.beta * valueUsd, mandate.maxCollateralUsd, h.maxRise30, mandate.maxLeverage ?? 10)
    const why = !h.available ? 'no venue to open the short' : h.decay.status === 'broken' ? 'stopped working recently' : !g.ok ? g.reason : null
    if (!why) {
      best = h
      governor = g
      break
    }
    skipped.push({ symbol: h.symbol, why })
  }
  if (!best) {
    // Nothing runnable: show the top-ranked usable candidate so its ticket can explain the rejection.
    best = hedges.find((h) => !h.insufficient && !h.negativeBeta) ?? null
    if (best) governor = A.collateralGovernor(best.beta * valueUsd, mandate.maxCollateralUsd, best.maxRise30, mandate.maxLeverage ?? 10)
  }

  let ticket = null
  if (best) {
    const notional = best.beta * valueUsd
    const ex = best.execution
    const carry = carryFor(notional, ex, inputs)
    const resets = Math.max(0, Math.ceil(H / R) - 1)
    ticket = {
      symbol: best.symbol,
      side: 'short',
      notionalUsd: notional,
      units: best.price ? notional / best.price : null,
      leverage: governor.leverage,
      collateralUsd: notional / governor.leverage,
      liquidationMove: governor.liq,
      maxRise30: best.maxRise30,
      governor,
      feeBps: params.feeBps,
      feesUsd: notional * 2 * feesPct,
      rebalanceDays: R,
      rebalanceFeesUsd: notional * feesPct * best.walkForward.turnover * resets,
      execution: ex,
      carry,
    }
  }

  const heldOut = best?.walkForward?.varianceRemoved ?? null
  const residSigmaDaily = best && Number.isFinite(heldOut) ? sigmaDaily * Math.sqrt(Math.max(0, 1 - heldOut)) : sigmaDaily
  const options = A.evaluateStrategies({
    valueUsd,
    horizonDays: H,
    sigmaDaily,
    rebalanceDays: R,
    sellNow: sellNow.costUsd != null ? { costUsd: sellNow.costUsd, costPct: sellNow.costPct } : null,
    slow: slow && slowQuote?.costUsd != null ? { days: slow.days, sliceCostUsd: Math.max(0, slowQuote.costUsd), sliceCostPct: Math.max(0, slowQuote.costPct) } : null,
    hedge: ticket
      ? {
          available: best.available,
          venue: ticket.execution?.venue,
          notional: ticket.notionalUsd,
          feesUsd: ticket.feesUsd,
          rebalanceFeesUsd: ticket.rebalanceFeesUsd,
          carryPerDayUsd: ticket.carry.perDayUsd,
          carryStatus: ticket.carry.status,
          carrySource: ticket.carry.source,
          residSigmaDaily,
          effectiveness: heldOut,
          decay: best.decay,
          governor: ticket.governor,
        }
      : null,
    mandate,
  })

  // Historical replay through the same ledger, with the same reset rule and the ticket's leverage.
  let replay = null
  if (best) {
    const c = candidates.find((x) => x.symbol === best.symbol)
    const a = A.alignedReturns(closes, c.closes)
    replay = A.replay(a, {
      valueUsd,
      horizonDays: H,
      window: best.walkForward.window,
      rebalance: R,
      sellNowCostPct: sellNow.costPct ?? null,
      slow: slow && slow.days >= 2 && slowQuote?.costPct != null ? { days: slow.days, sliceCostPct: Math.max(0, slowQuote.costPct) } : null,
      feesPct,
      carryPerDayPct: ticket?.carry.perDayUsd != null && ticket.notionalUsd > 0 ? ticket.carry.perDayUsd / ticket.notionalUsd : 0,
      leverage: ticket?.leverage ?? 1,
      collateralBudget: mandate.maxCollateralUsd ?? null,
    })
    replay.carryIncluded = ticket?.carry.perDayUsd != null
  }

  const result = {
    version: VERSION,
    generatedAt: inputs.now,
    token: tok,
    position: { qty, qtyAtomic: inputs.qtyAtomic, valueUsd },
    params: { ...params, rebalanceDays: R },
    mandate,
    history: {
      days: tr.r.length,
      from: tr.t[0],
      to: tr.t[tr.t.length - 1],
      pool: inputs.pool,
      sigmaDaily,
      volAnnual: sigmaDaily * Math.sqrt(365),
      maxDrawdown: A.maxDrawdown(closes),
      closes: [...closes.entries()].sort((a, b) => a[0] - b[0]),
    },
    volume: sp.vol,
    direct: inputs.direct ?? null,
    exit: { curve, sellNow, slow: slow ? { ...slow, sliceAtomic: sp.sliceAtomic, sliceQuote: slowQuote } : null, slowUnavailable: sp.reason ?? null },
    hedges,
    best: best
      ? {
          symbol: best.symbol,
          grade: best.grade,
          varianceRemoved: heldOut,
          selectionVarianceRemoved: best.walkForward.selectionVarianceRemoved,
          volCut: A.volCut(heldOut),
          decay: best.decay,
          skipped,
        }
      : null,
    ticket,
    options,
    replay,
    sources: inputs.sources,
  }
  result.diagnostics = { nonFinite: nonFinitePaths(result) }
  result.evidence = evidenceFor(inputs, result)
  return result
}

// Paths of NaN / Infinity values. A healthy analysis has none (validate:live requires it).
export function nonFinitePaths(obj, path = '', out = []) {
  if (out.length >= 20) return out
  if (typeof obj === 'number') {
    if (!Number.isFinite(obj)) out.push(path || '(root)')
  } else if (Array.isArray(obj)) obj.forEach((v, i) => nonFinitePaths(v, `${path}[${i}]`, out))
  else if (obj && typeof obj === 'object') for (const [k, v] of Object.entries(obj)) if (k !== 'evidence' && k !== 'diagnostics') nonFinitePaths(v, path ? `${path}.${k}` : k, out)
  return out
}

// --- evidence ---------------------------------------------------------------------------------------------------
// The decisions that matter, in a stable shape. Hash = sha256 of { kind, version, inputs, outputs }.
export function outputsOf(r) {
  return {
    valueUsd: r.position.valueUsd,
    sigmaDaily: r.history.sigmaDaily,
    volume: r.volume,
    best: r.best && { symbol: r.best.symbol, grade: r.best.grade, varianceRemoved: r.best.varianceRemoved, selectionVarianceRemoved: r.best.selectionVarianceRemoved, decay: r.best.decay.status, skipped: r.best.skipped },
    hedges: r.hedges.map((h) => (h.insufficient ? { symbol: h.symbol, insufficient: true } : { symbol: h.symbol, beta: h.beta, heldOut: h.walkForward.varianceRemoved, selection: h.walkForward.selectionVarianceRemoved, recent: h.walkForward.recentVarianceRemoved, decay: h.decay.status, grade: h.grade, venue: h.execution?.venue ?? null })),
    ticket: r.ticket && { symbol: r.ticket.symbol, notionalUsd: r.ticket.notionalUsd, leverage: r.ticket.leverage, collateralUsd: r.ticket.collateralUsd, carry: r.ticket.carry, governor: r.ticket.governor.ok, rebalanceDays: r.ticket.rebalanceDays },
    exit: { sellNowCostPct: r.exit.sellNow.costPct ?? null, slowDays: r.exit.slow?.days ?? null, sliceAtomic: r.exit.slow?.sliceAtomic ?? null, sliceCostPct: r.exit.slow?.sliceQuote?.costPct ?? null },
    decisions: r.options.map((o) => ({ id: o.id, state: o.state, recommended: !!o.recommended, dominated: !!o.dominated, costUsd: o.costUsd, riskUsd: o.riskUsd, reasons: o.reasons })),
    replay: r.replay && { windows: r.replay.windows, horizonDays: r.replay.horizonDays, summary: r.replay.summary ?? null, carryIncluded: r.replay.carryIncluded },
  }
}
const sha = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex')
function evidenceFor(inputs, r) {
  const body = { kind: 'unshortable.evidence', version: VERSION, inputs, outputs: outputsOf(r) }
  return { ...body, sha256: sha(body) }
}
// Independent check of an evidence file: is the hash intact, and do its raw inputs reproduce its decisions?
export function verifyEvidence(ev) {
  must(ev && ev.kind === 'unshortable.evidence' && ev.inputs && ev.outputs, 'BAD_EVIDENCE', 'Not an UNSHORTABLE evidence file')
  const { sha256, ...body } = ev
  const hashValid = sha({ kind: body.kind, version: body.version, inputs: body.inputs, outputs: body.outputs }) === sha256
  let reproduced = false,
    differences = []
  try {
    const again = outputsOf(compute(ev.inputs))
    const a = flat(ev.outputs),
      b = flat(again)
    differences = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]).slice(0, 20)
    reproduced = differences.length === 0
  } catch (e) {
    differences = [`recompute failed: ${e.message}`]
  }
  return { hashValid, reproduced, differences, version: ev.version, generatedAt: ev.inputs.now, sha256 }
}
function flat(o, p = '', out = {}) {
  if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) flat(v, p ? `${p}.${k}` : k, out)
  else out[p] = JSON.stringify(o)
  return out
}

// Inputs as they stood on an earlier day: history cut at that day, today's exit costs kept as percentages.
// Used to start a paper protection session in the past without look-ahead in the plan.
export function inputsAsOf(inputs, daySec) {
  const cut = (rows) => rows.filter((r) => r[0] <= daySec)
  const tokenRows = cut(inputs.series.token)
  must(tokenRows.length, 'SHORT_HISTORY', 'No history before that start date', 422)
  const startClose = tokenRows[tokenRows.length - 1][1]
  return {
    ...inputs,
    now: (daySec + 3600) * 1000,
    token: { ...inputs.token, priceUsd: startClose },
    series: { token: tokenRows, hedges: Object.fromEntries(Object.entries(inputs.series.hedges).map(([k, v]) => [k, cut(v)])) },
    hedgeMeta: Object.fromEntries(Object.entries(inputs.hedgeMeta).map(([k, m]) => [k, { ...m, lastPrice: (cut(inputs.series.hedges[k] ?? []).at(-1) ?? [])[1] ?? null }])),
  }
}
