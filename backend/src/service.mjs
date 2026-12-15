// Fetches market data into an `inputs` record, runs the pure engine on it, and enforces the user's mandate on the
// only transaction UNSHORTABLE builds (a sell order the wallet signs).
import { createHmac, createPrivateKey, createPublicKey, randomBytes, sign as edSign, timingSafeEqual, verify as edVerify } from 'node:crypto'
import { Fault, must, address, decode58, toAtomic, fromAtomic, USDC, USDT } from './core.mjs'
import * as A from './analytics.mjs'
import * as E from './engine.mjs'
import { HEDGES, JUPITER_PERPS_URL, SOLANA_VENUE, NO_EXECUTION, fundingInterval, DIRECT_COIN_IDS, DIRECT_MINTS } from './hedges.mjs'
import { parseMandate, mandateIssues } from './mandate.mjs'
import { checkSigned, split } from './tx.mjs'
import { store } from './store.mjs'

const STABLES = new Set([USDC, USDT])
const SELLING = ['sell_slow', 'hedge_sell_slow', 'sell_now']
function intIn(v, lo, hi, d, name) {
  if (v == null || v === '') return d
  const n = Number(v)
  must(Number.isInteger(n) && n >= lo && n <= hi, 'BAD_INPUT', `${name} must be a whole number from ${lo} to ${hi}`)
  return n
}
function numIn(v, lo, hi, d, name) {
  if (v == null || v === '') return d
  const n = Number(v)
  must(Number.isFinite(n) && n >= lo && n <= hi, 'BAD_INPUT', `${name} must be between ${lo} and ${hi}`)
  return n
}
const pct = (v, d = 1) => `${(v * 100).toFixed(d)}%`
const usd = (v) => `$${Math.round(v).toLocaleString('en-US')}`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
// Truncate (never round up) so a position is never worth more than the dollar amount entered.
function qtyForUsd(amountUsd, priceUsd, decimals) {
  const d = Math.min(decimals, 12),
    fixed = (amountUsd / priceUsd).toFixed(d + 2)
  return toAtomic(fixed.slice(0, d ? -2 : fixed.indexOf('.')).replace(/\.$/, ''), decimals)
}

export function service(p, now = () => Date.now(), opts = {}) {
  const secret = opts.secret ?? randomBytes(32)
  const fundingConfirmed = (() => {
    const v = String(opts.fundingConfirmed ?? '').trim()
    return v === '1' ? '1' : v ? v.split(',').map((x) => x.trim()).filter(Boolean) : []
  })()
  const settleWaitMs = opts.settleWaitMs ?? 8000,
    settlePollMs = opts.settlePollMs ?? 1000
  // Real execution is off unless the operator turns it on (and the server has a durable state file for it).
  const live = { on: !!opts.liveExecution, reason: opts.liveExecutionReason ?? 'Live selling is turned off on this server' }
  const state = store(opts.stateFile ?? null, now)

  // Evidence signing key, derived from the server secret: the evidence says which server fetched and computed it.
  const seed = createHmac('sha256', secret).update('unshortable evidence signing key v1').digest()
  const evidenceKey = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]), format: 'der', type: 'pkcs8' })
  const evidencePub = createPublicKey(evidenceKey).export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex')
  const pubKey = (hex) => createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(hex, 'hex')]), format: 'der', type: 'spki' })
  function signEvidence(ev) {
    return { ...ev, signer: evidencePub, signature: edSign(null, Buffer.from(ev.sha256, 'hex'), evidenceKey).toString('base64') }
  }

  // --- signed records (approvals and paper sessions) -------------------------------------------------------------
  const b64 = (s) => Buffer.from(s).toString('base64url')
  const mac = (kind, body) => createHmac('sha256', secret).update(kind + '.' + body).digest('base64url')
  const seal = (kind, claims) => {
    const body = b64(JSON.stringify(claims))
    return `${body}.${mac(kind, body)}`
  }
  function open(kind, token, code) {
    const [body, sig] = String(token || '').split('.')
    must(body && sig, code, 'Missing or malformed approval')
    const want = Buffer.from(mac(kind, body)),
      got = Buffer.from(sig)
    must(want.length === got.length && timingSafeEqual(want, got), code, 'Approval signature is not valid')
    return JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
  }

  // --- inputs ---------------------------------------------------------------------------------------------------
  function readRequest(input) {
    const mint = address(String(input.mint || '').trim())
    must(!STABLES.has(mint), 'STABLE', 'This is a stablecoin: there is nothing to hedge')
    const direct = DIRECT_MINTS.get(mint)
    must(!direct, 'DIRECT', `This is ${direct}, one of the hedge instruments: short its perp directly`)
    const params = {
      horizonDays: intIn(input.horizonDays, 1, 180, 30, 'Protection period (days)'),
      lookbackDays: intIn(input.lookbackDays, 90, 365, 180, 'History (days)'),
      participation: numIn(input.participation, 0.01, 0.5, 0.1, 'Sell rate'),
      feeBps: numIn(input.feeBps, 0, 100, 6, 'Hedge fees (bps)'),
    }
    const mandate = {
      maxExitSlippage: numIn(input.maxExitSlippagePct, 0.05, 90, 10, 'Max exit cost (%)') / 100,
      minEffectiveness: numIn(input.minEffectivenessPct, 0, 95, 25, 'Min hedge effectiveness (%)') / 100,
      maxCollateralUsd: numIn(input.maxCollateralUsd, 1, 1e12, null, 'Max collateral ($)'),
      carryPctYear: numIn(input.carryPctYear, -200, 200, null, 'Hedge carry (%/yr)'),
      maxTotalCostUsd: numIn(input.maxTotalCostUsd, 1, 1e12, null, 'Max total cost ($)'),
      maxLeverage: numIn(input.maxLeverage, 1, 20, 10, 'Max leverage'),
      allowSelling: !(input.allowSelling === false || input.allowSelling === 'false'),
      allowHedging: !(input.allowHedging === false || input.allowHedging === 'false'),
    }
    const wallet = input.wallet ? address(String(input.wallet)) : null
    return { mint, params, mandate, wallet }
  }

  async function quoteOne(mint, atomic, decimals, priceUsd, extra = {}) {
    const markUsd = fromAtomic(atomic, decimals) * priceUsd
    try {
      const q = await p.quote(mint, atomic)
      return { ...extra, atomic, markUsd, outUsd: Number(q.outAtomic) / 1e6, router: q.router ?? null, fetchedAt: q.fetchedAt ?? null }
    } catch (e) {
      return { ...extra, atomic, markUsd, error: e.code || 'QUOTE_FAILED', message: e.message }
    }
  }

  function tokenSeries(ohlcv, nowSec, cutoff) {
    const m = new Map()
    for (const c of ohlcv || []) {
      const t = Number(c[0]),
        close = Number(c[4]),
        vol = Number(c[5])
      if (!Number.isFinite(t) || !(close > 0) || t + A.DAY > nowSec) continue
      const k = Math.round(t / A.DAY) * A.DAY + A.DAY
      if (k >= cutoff) m.set(k, [k, close, Number.isFinite(vol) ? vol : 0])
    }
    return [...m.values()].sort((a, b) => a[0] - b[0])
  }

  async function gather(input, { qtyAtomic: fixedQty } = {}) {
    const req = readRequest(input)
    const { mint, params, mandate } = req
    const [tok, pool] = await Promise.all([p.token(mint), p.topPool(mint)])
    must(!(tok.coinId && DIRECT_COIN_IDS.has(tok.coinId)), 'DIRECT', `${tok.symbol} is one of the hedge instruments (or a wrapped version): short its perp directly`)
    let qtyAtomic = fixedQty
    if (!qtyAtomic) {
      if (input.usd != null && input.usd !== '') {
        const u = Number(input.usd)
        must(Number.isFinite(u) && u > 0, 'BAD_AMOUNT', 'Enter a positive amount')
        qtyAtomic = qtyForUsd(u, tok.priceUsd, tok.decimals)
      } else qtyAtomic = toAtomic(String(input.amount ?? ''), tok.decimals)
    }
    must(fromAtomic(qtyAtomic, tok.decimals) * tok.priceUsd >= 1, 'TOO_SMALL', 'Position is worth less than $1')

    const nowMs = now(),
      nowSec = Math.floor(nowMs / 1000),
      cutoff = nowSec - params.lookbackDays * A.DAY
    const [ohlcv, charts, perps, custody, direct] = await Promise.all([
      p.poolDaily(pool.top.address, mint, params.lookbackDays),
      Promise.all(HEDGES.map((h) => p.coinDaily(h.coinId, params.lookbackDays).catch(() => []))),
      p.perpTickers().catch(() => []),
      p.perpsCustodies ? p.perpsCustodies().catch(() => null) : null,
      tok.coinId && p.directPerps ? p.directPerps(tok.coinId).catch(() => []) : [],
    ])
    const series = { token: tokenSeries(ohlcv, nowSec, cutoff), hedges: {} }
    E.checkHistory(new Map(series.token.map((r) => [r[0], r[1]])), nowSec)

    const hedgeMeta = {}
    HEDGES.forEach((h, i) => {
      const c = A.closesFromMarketChart(charts[i])
      const rows = [...c.entries()].filter(([k]) => k >= cutoff - A.DAY).sort((a, b) => a[0] - b[0])
      const last = rows.length ? rows[rows.length - 1][0] : 0
      const stale = nowSec - last > 3 * A.DAY
      series.hedges[h.symbol] = stale ? [] : rows
      const venues = perps
        .filter((t) => t.coinId === h.coinId && !NO_EXECUTION.test(t.venue))
        .sort((a, b) => SOLANA_VENUE.test(b.venue) - SOLANA_VENUE.test(a.venue) || (b.openInterestUsd ?? 0) - (a.openInterestUsd ?? 0))
        .slice(0, 4)
        .map((t) => ({ ...t, solana: SOLANA_VENUE.test(t.venue), intervalHours: fundingInterval(t.venue) }))
      const jupiter = !!(h.custody && custody?.[h.symbol] === true)
      const execution = jupiter
        ? { venue: 'Jupiter Perps', costModel: 'borrow', url: JUPITER_PERPS_URL, solana: true, funding: null, confirmedBy: 'Solana RPC: Jupiter Perps custody account is live' }
        : venues[0]
          ? { venue: venues[0].venue, costModel: 'funding', url: null, solana: venues[0].solana, funding: { fundingRate: venues[0].fundingRate, intervalHours: venues[0].intervalHours, openInterestUsd: venues[0].openInterestUsd }, confirmedBy: 'CoinGecko derivatives: perpetual traded in the last 2 days' }
          : null
      hedgeMeta[h.symbol] = { coinId: h.coinId, stale, lastPrice: rows.length ? rows[rows.length - 1][1] : null, venues, execution }
    })

    // The token's own perps: if they exist, it is directly shortable and the user should know.
    const own = (direct || []).filter((t) => (t.openInterestUsd ?? 0) >= 250000 || (t.volume24hUsd ?? 0) >= 1000000).filter((t) => !(t.price > 0) || Math.abs(t.price / tok.priceUsd - 1) < 0.15)
    const directInfo = own.length
      ? { venues: own.slice(0, 4).map((t) => ({ venue: t.venue, symbol: t.symbol, openInterestUsd: t.openInterestUsd, volume24hUsd: t.volume24hUsd })), openInterestUsd: own.reduce((s, t) => s + (t.openInterestUsd ?? 0), 0) }
      : null

    const partial = { token: tok, pool: pool.top, qtyAtomic, params, series }
    const sp = E.slicePlan(partial)
    const [curve, slice] = await Promise.all([
      Promise.all(E.CURVE.map(([num, den]) => quoteOne(mint, E.mulDiv(qtyAtomic, num, den), tok.decimals, tok.priceUsd, { num, den }))),
      sp.sliceAtomic ? quoteOne(mint, sp.sliceAtomic, tok.decimals, tok.priceUsd) : null,
    ])
    return {
      inputs: {
        kind: 'unshortable.inputs',
        now: nowMs,
        mint,
        request: { usd: input.usd ?? null, amount: input.amount ?? null, mandateText: typeof input.mandateText === 'string' ? input.mandateText.slice(0, 600) : null, mandateConfirmed: input.mandateConfirmed === true },
        params,
        mandate,
        token: tok,
        pool: pool.top,
        qtyAtomic,
        series,
        hedgeMeta,
        quotes: { curve, slice, ...(p.swap ? { provider: p.swap.provider, network: p.swap.network } : {}) },
        fundingConfirmed,
        direct: directInfo,
        sources: [
          `/onchain/networks/solana/tokens/${mint}`,
          `/onchain/networks/solana/tokens/${mint}/pools`,
          `/onchain/networks/solana/pools/${pool.top.address}/ohlcv/day`,
          ...HEDGES.map((h) => `/coins/${h.coinId}/market_chart`),
          '/derivatives/exchanges/list',
          '/derivatives',
          p.swap?.provider === 'orca' ? 'Orca Whirlpools (' + p.swap.network + ')' : 'Jupiter /swap/v2/order (quotes)',
          'Solana RPC getMultipleAccounts (Jupiter Perps custody accounts)',
        ],
      },
      wallet: req.wallet,
    }
  }

  // --- analysis + approval --------------------------------------------------------------------------------------
  // A sell order can only be built from a signed approval, and an approval only exists for a VERIFIED selling
  // strategy. It is bound to the mint, the exact amount, the wallet (when known), the mandate's cost limit, the
  // evidence hash and a 15-minute expiry. Rejected or conditional strategies get no approval at all.
  function authorize(r, wallet, issues = [], replacePlan = false) {
    if (issues.length) return { allowed: false, live: live.on, reason: `Your written mandate has unresolved points: ${issues.join('; ')}` }
    const verified = r.options.filter((o) => SELLING.includes(o.id) && o.state === 'verified')
    const pick = verified.find((o) => o.recommended) ?? verified.find((o) => o.id !== 'sell_now') ?? verified[0]
    if (!pick) {
      const sellers = r.options.filter((o) => SELLING.includes(o.id))
      const why = sellers.map((o) => o.reasons[0]).find(Boolean)
      return { allowed: false, live: live.on, reason: sellers.length ? `No selling strategy passes your mandate${why ? `: ${why.charAt(0).toLowerCase() + why.slice(1)}` : ''}` : 'No sell route was found for this token' }
    }
    const amountAtomic = pick.id === 'sell_now' ? r.position.qtyAtomic : r.exit.slow?.sliceAtomic
    if (!amountAtomic) return { allowed: false, live: live.on, reason: 'No slice size could be set for this position' }
    // The dollar budget, split per order: what is left after the strategy's non-selling costs (hedge fees, resets,
    // carry), shared equally by the slices sold within the horizon. Every order kept inside its share keeps the whole
    // plan inside the budget, without the server having to remember earlier slices.
    let costBudgetUsd = null,
      budget = null
    if (r.mandate.maxTotalCostUsd > 0) {
      const slices = pick.id === 'sell_now' ? 1 : Math.min(r.exit.slow.days, r.params.horizonDays)
      const sellCost = pick.id === 'sell_now' ? Math.max(0, r.exit.sellNow.costUsd) : Math.max(0, r.exit.slow.sliceQuote?.costUsd ?? 0) * slices
      const otherCostUsd = Math.max(0, (pick.rankCostUsd ?? pick.costUsd) - sellCost)
      costBudgetUsd = Math.max(0, r.mandate.maxTotalCostUsd - otherCostUsd) / slices
      budget = { totalUsd: r.mandate.maxTotalCostUsd, otherCostUsd, slices, horizonDays: r.params.horizonDays }
    }
    const t = now()
    const claims = {
      v: 1,
      mint: r.token.mint,
      decimals: r.token.decimals,
      symbol: r.token.symbol,
      strategy: pick.id,
      amountAtomic,
      wallet: wallet ?? null,
      maxCostPct: r.mandate.maxExitSlippage,
      costBudgetUsd,
      budget,
      replacePlan: replacePlan === true && !!budget,
      evidence: r.evidence.sha256,
      iat: t,
      exp: t + 15 * 60000,
      nonce: randomBytes(9).toString('hex'),
    }
    return {
      allowed: true,
      live: live.on,
      liveReason: live.on ? null : live.reason,
      token: seal('order', claims),
      strategy: pick.id,
      label: pick.id === 'sell_now' ? 'Sell everything now' : `Sell today's slice (1 of ${r.exit.slow.days})`,
      amountAtomic,
      amount: fromAtomic(amountAtomic, r.token.decimals),
      maxCostPct: claims.maxCostPct,
      costBudgetUsd,
      wallet: claims.wallet,
      expiresAt: claims.exp,
      evidence: claims.evidence,
    }
  }

  async function analyze(input = {}) {
    const { inputs, wallet } = await gather(input)
    const r = E.compute(inputs)
    r.evidence = signEvidence(r.evidence)
    // A written mandate must be confirmed, free of conflicts and unread financial instructions, and agree with the
    // values actually used, before any sale can be approved.
    const text = typeof input.mandateText === 'string' ? input.mandateText.trim().slice(0, 600) : ''
    const confirmed = input.mandateConfirmed === true
    const issues = text ? mandateIssues(parseMandate(text), { request: input, token: r.token, position: r.position, confirmed: true }) : []
    // Every mandate, written or set in the form, must be explicitly confirmed before a sale can be approved.
    if (!confirmed) issues.push(text ? 'confirm that the filled-in fields match what you wrote' : 'confirm your mandate (the summary under the form) first')
    r.mandateCheck = { text: text || null, confirmed, issues }
    // The active budget plan for this wallet and token, if any, so the user sees what binds the next sale.
    const plan = wallet ? state.plan(`${wallet}:${r.token.mint}`) : null
    if (plan) {
      const sp = state.spent(`${wallet}:${r.token.mint}`, plan.start)
      r.budgetPlan = { budgetUsd: plan.budget, spentUsd: sp.cost, sold: sp.count, slices: plan.slices, endsAt: plan.end }
    } else r.budgetPlan = null
    const replace = input.replaceBudgetPlan === true
    if (replace && !(r.mandate.maxTotalCostUsd > 0)) issues.push('set a max total cost to replace the active budget plan')
    r.authorization = authorize(r, wallet, issues, replace)
    return r
  }

  // --- protected execution --------------------------------------------------------------------------------------
  // Pending orders are short-lived and in memory. Approval use is recorded in the durable store at execution, with a
  // synchronous check-and-set, so one approval executes at most one order, even across restarts.
  const orders = new Map() // requestId -> pending order
  const pendingByApproval = new Map() // approval nonce -> requestId (one pending order per approval)
  const prune = (m, t) => {
    for (const [k, v] of m) if (v.expires < t) m.delete(k)
  }

  // Strategy-level budget, per wallet + token, across every approval in the plan's window. The plan starts with the
  // first budgeted sale and keeps its ORIGINAL budget for its whole window (a later, lower budget tightens it; a
  // higher one cannot loosen it). The allowance for the next sale is what is left, shared by the slices still to
  // sell, so savings on cheap slices carry forward and the plan total can never exceed the budget.
  const DAY_MS = 86400000
  function allowance(c, taker, t) {
    const key = `${taker}:${c.mint}`
    const existing = state.plan(key)
    // An active plan binds every later sale of this token from this wallet, whether or not the new analysis
    // carries a budget, until it expires or the user explicitly replaces it.
    if (!c.budget && !existing) return null
    let plan = existing,
      changed = false
    if (!existing) {
      plan = { budget: c.budget.totalUsd, otherCostUsd: c.budget.otherCostUsd, slices: c.budget.slices, start: t, end: t + c.budget.horizonDays * DAY_MS }
      changed = true
    } else if (c.replacePlan && c.budget) {
      // Explicit replacement sets a new budget for the same window. Spending already made in it still counts.
      const sold = state.spent(key, existing.start).count
      plan = { ...existing, budget: c.budget.totalUsd, otherCostUsd: c.budget.otherCostUsd, slices: sold + c.budget.slices }
      changed = true
    }
    const budget = c.budget && !c.replacePlan ? Math.min(plan.budget, c.budget.totalUsd) : plan.budget
    const spent = state.spent(key, plan.start)
    const left = Math.max(1, plan.slices - spent.count)
    return { key, plan, isNew: changed, budget, spent: spent.cost, sold: spent.count, end: plan.end, usd: Math.max(0, budget - plan.otherCostUsd - spent.cost) / left }
  }

  async function order(b = {}) {
    must(live.on, 'EXECUTION_DISABLED', live.reason, 403)
    const t = now()
    const c = open('order', b.authorization, 'NO_APPROVAL')
    must(c.exp >= t, 'APPROVAL_EXPIRED', 'This approval has expired; run the analysis again')
    const taker = address(String(b.taker || ''))
    must(!c.wallet || c.wallet === taker, 'WALLET_MISMATCH', 'This approval was made for a different wallet; run the analysis again with this wallet connected')
    must(!state.isUsed(c.nonce), 'APPROVAL_USED', 'This approval was already used; run the analysis again for the next slice')
    const tradedMint = p.swap?.tradedMint?.(c.mint) ?? c.mint
    const held = (await p.holdings(taker, { fresh: true })).find((h) => h.mint === tradedMint)
    must(held && BigInt(held.atomic) >= BigInt(c.amountAtomic), 'INSUFFICIENT_BALANCE', `The connected wallet holds less than this slice of ${c.symbol}`, 422)
    const tok = await p.token(c.mint)
    const q = await p.quote(c.mint, c.amountAtomic, taker)
    must(q.transaction && q.requestId, 'NO_ROUTE', 'No signable route for this amount', 422)
    // Re-check the mandate on the fresh quote, and the worst case the transaction itself allows.
    const markUsd = fromAtomic(c.amountAtomic, tok.decimals) * tok.priceUsd
    const outUsd = Number(q.outAtomic) / 1e6
    const costPct = (markUsd - outUsd) / markUsd
    must(costPct <= c.maxCostPct, 'MANDATE_BLOCKED', `A fresh quote costs ${pct(costPct)}, above your ${pct(c.maxCostPct, 0)} limit. No order was built.`, 422)
    const al = allowance(c, taker, t)
    const hasBudget = al != null
    must(!hasBudget || markUsd - outUsd <= al.usd, 'MANDATE_BLOCKED', `A fresh quote costs ${usd(markUsd - outUsd)}, above this order's ${usd(al?.usd ?? 0)} share of your ${c.budget ? '' : 'active '}total cost budget (${usd(al?.spent ?? 0)} of ${usd(al?.budget ?? 0)} already used${c.budget ? '' : '; the plan stays binding until it ends or you replace it'}). No order was built.`, 422)
    // The floor is the stricter of the two limits; the transaction's own worst case must stay above it.
    const floorUsd = Math.max(markUsd * (1 - c.maxCostPct), hasBudget ? markUsd - al.usd : -Infinity)
    const floorAtomic = BigInt(Math.max(0, Math.ceil(floorUsd * 1e6)))
    must(q.minOutAtomic != null, 'MANDATE_BLOCKED', 'The provider did not state minimum proceeds, so your limit cannot be enforced. No order was built.', 422)
    must(BigInt(q.minOutAtomic) >= floorAtomic, 'MANDATE_BLOCKED', `The order's slippage setting allows proceeds down to ${usd(Number(q.minOutAtomic) / 1e6)}, below your floor of ${usd(Number(floorAtomic) / 1e6)}${hasBudget ? ' (from your cost limits)' : ''}. No order was built.`, 422)
    const tx = split(q.transaction)
    const pk = decode58(taker)
    must(tx.keys.slice(0, tx.required).some((k) => k.equals(pk)), 'NOT_SIGNER', 'The built transaction does not need the connected wallet to sign', 502)
    // Re-checked after the awaits above: the approval may have been used meanwhile.
    must(!state.isUsed(c.nonce), 'APPROVAL_USED', 'This approval was already used; run the analysis again for the next slice')
    prune(orders, t)
    // A new order from the same approval replaces the earlier one, which can then never execute.
    const sibling = pendingByApproval.get(c.nonce)
    if (sibling) orders.delete(sibling)
    must(orders.size < 1000, 'BUSY', 'Too many pending orders', 503)
    // The order dies with its approval: whichever expires first.
    const expires = Math.min(t + 120000, c.exp)
    orders.set(q.requestId, { transaction: q.transaction, taker, mint: q.tradedMint ?? c.mint, settleMint: p.swap?.settleMint ?? USDC, amountAtomic: c.amountAtomic, minOutAtomic: q.minOutAtomic, markUsd, nonce: c.nonce, approvalExp: c.exp, evidence: c.evidence, claims: c, expires })
    pendingByApproval.set(c.nonce, q.requestId)
    return { requestId: q.requestId, transaction: q.transaction, outUsd, minOutUsd: Number(q.minOutAtomic) / 1e6, floorUsd: Number(floorAtomic) / 1e6, costPct, expiresInSec: Math.round((expires - t) / 1000), approval: { strategy: c.strategy, amountAtomic: c.amountAtomic, maxCostPct: c.maxCostPct, costBudgetUsd: hasBudget ? al.usd : null, budgetUsed: hasBudget ? { spentUsd: al.spent, budgetUsd: al.budget, sold: al.sold, endsAt: al.end, replaced: !!c.replacePlan && !!c.budget } : null, wallet: c.wallet, expiresAt: c.exp, evidence: c.evidence } }
  }

  // Settlement is checked against the chain, not taken from the swap provider's word.
  function reconcile(tx, o) {
    if (tx.meta?.err) return { status: 'failed', verified: false, error: JSON.stringify(tx.meta.err).slice(0, 200) }
    const delta = (mint) => {
      let d = 0n
      for (const [list, sign] of [
        [tx.meta?.postTokenBalances, 1n],
        [tx.meta?.preTokenBalances, -1n],
      ])
        for (const b of list ?? []) if (b.owner === o.taker && b.mint === mint && /^\d+$/.test(b.uiTokenAmount?.amount ?? '')) d += sign * BigInt(b.uiTokenAmount.amount)
      return d
    }
    const sold = -delta(o.mint),
      received = delta(o.settleMint ?? USDC)
    const issues = []
    if (sold <= 0n) issues.push('no tokens left the wallet')
    if (sold > BigInt(o.amountAtomic)) issues.push('more tokens left the wallet than approved')
    if (received < BigInt(o.minOutAtomic)) issues.push('USDC received is below the order minimum')
    const receivedUsd = Number(received) / 1e6
    return {
      status: issues.length ? 'mismatch' : 'confirmed',
      verified: !issues.length,
      issues,
      slot: tx.slot ?? null,
      soldAtomic: sold.toString(),
      receivedUsd,
      costPct: o.markUsd > 0 ? 1 - receivedUsd / o.markUsd : null,
    }
  }
  async function settle(signature, o, waitMs) {
    const end = Date.now() + waitMs
    for (;;) {
      let tx = null
      try {
        tx = await p.transaction(signature)
      } catch {
        tx = null
      }
      if (tx) return reconcile(tx, o)
      if (Date.now() >= end) return { status: 'pending', verified: false }
      await sleep(settlePollMs)
    }
  }

  async function execute(b = {}) {
    must(live.on, 'EXECUTION_DISABLED', live.reason, 403)
    const t = now()
    const id = String(b.requestId || '')
    const o = orders.get(id)
    must(o, 'ORDER_EXPIRED', 'Order expired or replaced; build a new one')
    must(o.approvalExp >= t, 'APPROVAL_EXPIRED', 'The approval behind this order has expired; run the analysis again')
    must(o.expires >= t, 'ORDER_EXPIRED', 'Order expired; build a new one')
    checkSigned(o.transaction, String(b.signedTransaction || ''), o.taker)
    // From here to the consume call there is no await: the budget check, the reservation and the approval
    // check-and-set are atomic, and on disk before the swap.
    const worst = o.markUsd - Number(o.minOutAtomic) / 1e6
    const al = allowance(o.claims, o.taker, t)
    must(!al || worst <= al.usd + 1e-9, 'BUDGET_EXHAUSTED', `This sale could cost up to ${usd(worst)}, but only ${usd(al?.usd ?? 0)} of your total cost budget is left for it (${usd(al?.spent ?? 0)} of ${usd(al?.budget ?? 0)} used). Nothing was sent.`, 422)
    orders.delete(id)
    pendingByApproval.delete(o.nonce)
    must(state.consume(o.nonce, o.approvalExp), 'APPROVAL_USED', 'This approval was already used; run the analysis again for the next slice')
    if (al) {
      if (al.isNew) state.setPlan(al.key, al.plan)
      state.recordSpend(o.nonce, al.key, worst, t, al.plan.end)
    }
    const r = await p.execute(id, String(b.signedTransaction))
    must(r && typeof r.signature === 'string' && /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(r.signature), 'EXECUTE_FAILED', 'Swap was not accepted', 502)
    state.recordExecution(r.signature, { taker: o.taker, mint: o.mint, settleMint: o.settleMint, amountAtomic: o.amountAtomic, minOutAtomic: o.minOutAtomic, markUsd: o.markUsd, evidence: o.evidence, expires: t + 3600000 })
    const settlement = await settle(r.signature, o, settleWaitMs)
    // Once the chain confirms the real proceeds, the reservation becomes the actual cost (never below zero).
    if (al && settlement.status === 'confirmed' && settlement.costPct != null) state.recordSpend(o.nonce, al.key, Math.max(0, o.markUsd - settlement.receivedUsd), t, al.plan.end)
    return { status: r.status ?? null, signature: r.signature, error: r.error ?? null, settlement }
  }
  async function status(signature) {
    const o = state.execution(String(signature || ''))
    must(o, 'UNKNOWN_SIGNATURE', 'No recent order with this signature on this server', 404)
    return { signature, settlement: await settle(signature, o, 0) }
  }

  // --- paper protection sessions --------------------------------------------------------------------------------
  // A session is the plan the engine recommended, frozen at its start date and signed by the server. Checking it
  // replays the plan on real daily closes since then (paper only: nothing is traded), then reassesses the hedge with
  // fresh data and proposes the next actions. Stored by the browser; the server keeps nothing.
  async function createSession(input = {}) {
    const startDaysAgo = intIn(input.startDaysAgo, 0, 30, 0, 'Start (days ago)')
    let { inputs } = await gather(input)
    const lastDay = inputs.series.token[inputs.series.token.length - 1][0]
    const startDay = lastDay - startDaysAgo * A.DAY
    if (startDaysAgo > 0) {
      inputs = E.inputsAsOf(inputs, startDay)
      if (input.usd != null && input.usd !== '') inputs.qtyAtomic = qtyForUsd(Number(input.usd), inputs.token.priceUsd, inputs.token.decimals)
    }
    const r = E.compute(inputs)
    const rec = r.options.find((o) => o.recommended) ?? r.options[0]
    const hedgeLeg = rec.id === 'hedge' || rec.id === 'hedge_sell_slow'
    const s = {
      v: 1,
      id: randomBytes(6).toString('hex'),
      createdAt: now(),
      startDay,
      startDaysAgo,
      mint: r.token.mint,
      symbol: r.token.symbol,
      decimals: r.token.decimals,
      pool: r.history.pool.address,
      qtyAtomic: r.position.qtyAtomic,
      valueUsd: r.position.valueUsd,
      startPrice: r.token.priceUsd,
      horizonDays: r.params.horizonDays,
      lookbackDays: r.params.lookbackDays,
      mandate: r.mandate,
      plan: {
        strategy: rec.id,
        label: rec.label,
        expectedCostUsd: rec.costUsd,
        expectedRiskUsd: rec.riskUsd,
        holdRiskUsd: r.options[0].riskUsd,
        D: r.exit.slow?.days ?? null,
        sliceAtomic: r.exit.slow?.sliceAtomic ?? null,
        sliceCostPct: r.exit.slow?.sliceQuote?.costPct ?? null,
        sellNowCostPct: r.exit.sellNow.costPct ?? null,
        feesPct: r.params.feeBps / 10000,
        rebalance: r.params.rebalanceDays,
        hedge:
          hedgeLeg && r.ticket
            ? {
                symbol: r.ticket.symbol,
                coinId: HEDGES.find((h) => h.symbol === r.ticket.symbol).coinId,
                leverage: r.ticket.leverage,
                liquidationMove: r.ticket.liquidationMove,
                carryPerDayPct: r.ticket.carry.perDayUsd != null ? r.ticket.carry.perDayUsd / r.ticket.notionalUsd : 0,
                carryKnown: r.ticket.carry.perDayUsd != null,
                venue: r.ticket.execution?.venue ?? null,
              }
            : null,
      },
      evidence: r.evidence.sha256,
    }
    const token = seal('session', s)
    return { session: s, token, check: await checkSession({ token }) }
  }

  async function checkSession(b = {}) {
    const s = open('session', b.token, 'BAD_SESSION')
    const t = now(),
      nowSec = Math.floor(t / 1000)
    const plan = s.plan,
      H = s.horizonDays,
      h = plan.hedge
    const [ohlcv, chart] = await Promise.all([p.poolDaily(s.pool, s.mint, s.lookbackDays + 31), h ? p.coinDaily(h.coinId, s.lookbackDays + 31) : null])
    const rows = tokenSeries(ohlcv, nowSec, 0)
    const closes = new Map(rows.map((r) => [r[0], r[1]]))
    const hedgeCloses = h ? A.closesFromMarketChart(chart) : new Map([...closes.keys()].map((k) => [k, 1]))
    const a = A.alignedReturns(closes, hedgeCloses)
    const s0 = a.t.findIndex((d) => d > s.startDay)
    const elapsed = s0 < 0 ? 0 : Math.min(H, a.t.length - s0)
    const start = s0 < 0 ? a.t.length : s0
    const W = A.fitWindow(start)
    must(start >= W, 'SHORT_HISTORY', 'Not enough history before the session start to run the plan', 422)
    const sim = (id) =>
      A.simulate(a, start, elapsed, {
        id,
        valueUsd: s.valueUsd,
        D: plan.D,
        sliceCostPct: plan.sliceCostPct ?? 0,
        sellNowCostPct: plan.sellNowCostPct ?? 0,
        feesPct: plan.feesPct,
        carryPerDayPct: h?.carryPerDayPct ?? 0,
        window: W,
        rebalance: plan.rebalance,
        leverage: h?.leverage ?? 1,
        collateralBudget: s.mandate.maxCollateralUsd ?? null,
        close: elapsed >= H,
      })
    const run = sim(plan.strategy),
      hold = sim('hold')
    const lastRow = run.rows[run.rows.length - 1]

    // Reassess with everything known today.
    const proposals = []
    let reassess = null
    if (h) {
      const [row] = A.rankHedges(closes, [{ symbol: h.symbol, closes: hedgeCloses }], { rebalance: plan.rebalance })
      if (row && !row.insufficient) {
        const applied = lastRow.hedgeNotional > 0 ? lastRow.hedgeNotional / (s.valueUsd * lastRow.price * Math.max(lastRow.inventory, 1e-9)) : 0
        reassess = { decay: row.decay, recentVarianceRemoved: row.walkForward.recentVarianceRemoved, heldOutVarianceRemoved: row.walkForward.varianceRemoved, currentBeta: row.beta, appliedBeta: applied }
        if (row.decay.status === 'broken' && lastRow.hedgeNotional > 0) proposals.push({ kind: 'close_hedge', severity: 'high', text: `Close the ${h.symbol} short: ${row.decay.note.charAt(0).toLowerCase() + row.decay.note.slice(1)}` })
        else if (row.decay.status === 'weakening') proposals.push({ kind: 'watch', severity: 'medium', text: `Watch the ${h.symbol} hedge: ${row.decay.note.charAt(0).toLowerCase() + row.decay.note.slice(1)}` })
        if (applied > 0 && row.beta > 0 && Math.abs(row.beta / applied - 1) > 0.25 && row.decay.status !== 'broken')
          proposals.push({ kind: 'rebalance', severity: 'medium', text: `Reset the short from ${usd(lastRow.hedgeNotional)} to ${usd((lastRow.hedgeNotional * row.beta) / applied)}: the hedge ratio moved from ${applied.toFixed(2)} to ${row.beta.toFixed(2)}` })
      }
      if (lastRow.hedgeNotional > 0 && h.liquidationMove > 0) {
        const lastOpen = [...run.rows].reverse().find((r) => /opened|reset/.test(r.event ?? '')) ?? run.rows[0]
        const rise = lastRow.hedgePrice / lastOpen.hedgePrice - 1
        if (rise > 0.7 * h.liquidationMove) proposals.push({ kind: 'collateral', severity: 'high', text: `${h.symbol} is up ${pct(rise, 0)} since the short was sized; liquidation is near ${pct(h.liquidationMove, 0)}. Add collateral or reduce the short.` })
      }
      if (!h.carryKnown) proposals.push({ kind: 'carry', severity: 'low', text: `Carry on ${h.venue ?? 'the venue'} was unknown at the start, so this paper P&L leaves it out` })
    }
    const selling = ['sell_slow', 'hedge_sell_slow'].includes(plan.strategy)
    const soldSlices = run.rows.reduce((n, r) => n + ((r.event ?? '').match(/sold slice/g)?.length ?? 0), 0)
    let next = null
    if (selling && soldSlices < plan.D && elapsed < H) {
      const tok = await p.token(s.mint)
      const q = await quoteOne(s.mint, plan.sliceAtomic, tok.decimals, tok.priceUsd)
      const cost = q.error ? null : (q.markUsd - q.outUsd) / q.markUsd
      next = { slice: soldSlices + 1, of: plan.D, costPct: cost, withinMandate: cost != null && cost <= s.mandate.maxExitSlippage }
      proposals.unshift(
        cost == null
          ? { kind: 'slice', severity: 'medium', text: `Slice ${soldSlices + 1} of ${plan.D} is due, but no quote was available` }
          : next.withinMandate
            ? { kind: 'slice', severity: 'medium', text: `Slice ${soldSlices + 1} of ${plan.D} is due. A fresh quote costs ${pct(cost)}, inside your ${pct(s.mandate.maxExitSlippage, 0)} limit. Run a fresh analysis to approve it.` }
            : { kind: 'hold_slice', severity: 'high', text: `Skip today's slice: a fresh quote costs ${pct(cost)}, above your ${pct(s.mandate.maxExitSlippage, 0)} limit` },
      )
    }
    if (elapsed >= H) proposals.unshift({ kind: 'complete', severity: 'low', text: `The ${H}-day protection period is complete` })
    if (!proposals.length) proposals.push({ kind: 'none', severity: 'low', text: 'Nothing to do: the plan is on track' })

    const events = [{ t: s.startDay, text: `Plan started (paper): ${plan.label.toLowerCase()} for ${usd(s.valueUsd)} of ${s.symbol}${s.startDaysAgo ? `, backdated ${s.startDaysAgo} days` : ''}` }]
    for (const r of run.rows) if (r.event) events.push({ t: r.day === 0 ? s.startDay : r.t, text: `Day ${r.day}: ${r.event}` })
    events.push({ t: nowSec, text: `Reassessed with CoinGecko data${reassess ? `: ${h.symbol} hedge ${reassess.decay.status}, recent variance removed ${pct(reassess.recentVarianceRemoved ?? 0, 0)}` : ''}` })
    return {
      id: s.id,
      session: { id: s.id, symbol: s.symbol, mint: s.mint, valueUsd: s.valueUsd, startDay: s.startDay, startDaysAgo: s.startDaysAgo, horizonDays: H, plan, mandate: s.mandate, evidence: s.evidence, createdAt: s.createdAt },
      checkedAt: t,
      elapsedDays: elapsed,
      status: elapsed >= H ? 'complete' : 'active',
      paper: { net: lastRow.net, holdNet: hold.rows[hold.rows.length - 1].net, inventory: lastRow.inventory, hedgeNotional: lastRow.hedgeNotional, liquidated: run.liquidated },
      ledger: run.rows,
      holdPath: hold.rows.map((r) => r.net),
      reassess,
      next,
      proposals,
      events,
    }
  }

  // --- small endpoints ------------------------------------------------------------------------------------------
  async function parse(b = {}) {
    const text = String(b.text || '')
    must(text.trim().length >= 3 && text.length <= 600, 'BAD_INPUT', 'Describe the mandate in up to 600 characters')
    const out = parseMandate(text)
    out.token = null
    if (out.fields.token) {
      const hits = await p.search(out.fields.token).catch(() => [])
      const exact = hits.filter((x) => x.symbol.toUpperCase() === out.fields.token)
      out.token = (exact[0] ?? hits[0]) || null
      out.matches = hits.slice(0, 5)
      if (!out.token) out.unknown.push(`No Solana token found for "${out.fields.token}"`)
    }
    return out
  }
  function verify(ev) {
    const v = E.verifyEvidence(ev)
    let signatureValid = false
    try {
      signatureValid = !!(ev.signer && ev.signature && /^[0-9a-f]{64}$/.test(ev.signer) && edVerify(null, Buffer.from(String(ev.sha256), 'hex'), pubKey(ev.signer), Buffer.from(String(ev.signature), 'base64')))
    } catch {
      signatureValid = false
    }
    return { ...v, signed: !!ev.signature, signatureValid, signer: ev.signer ?? null, signerIsThisServer: signatureValid && ev.signer === evidencePub }
  }
  const info = () => ({ liveExecution: live.on, liveExecutionReason: live.on ? null : live.reason, durableState: state.durable, evidenceKey: evidencePub })
  async function holdings(owner) {
    const list = (await p.holdings(owner)).filter((h) => !STABLES.has(h.mint) && !DIRECT_MINTS.has(h.mint)).slice(0, 90)
    const info = {}
    for (let i = 0; i < list.length; i += 30) Object.assign(info, await p.tokensMulti(list.slice(i, i + 30).map((h) => h.mint)))
    return list
      .map((h) => {
        const t = info[h.mint],
          qty = fromAtomic(h.atomic, h.decimals)
        return { mint: h.mint, symbol: t?.symbol ?? null, name: t?.name ?? null, image: t?.image ?? null, qty, priceUsd: t?.priceUsd ?? null, valueUsd: t?.priceUsd != null ? qty * t.priceUsd : null }
      })
      .filter((h) => h.valueUsd != null && h.valueUsd >= 1)
      .sort((a, b) => b.valueUsd - a.valueUsd)
      .slice(0, 20)
  }
  async function search(q) {
    const s = String(q || '').trim()
    must(s.length >= 2 && s.length <= 40, 'BAD_QUERY', 'Type at least 2 characters')
    return p.search(s)
  }

  return { gather, analyze, order, execute, status, createSession, checkSession, parse, verify, holdings, search, info }
}
export { Fault }
