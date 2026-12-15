// Read-only live check of every external call UNSHORTABLE makes, with strict pass rules. Prints no keys.
// Run: npm run validate:live      Optional: UNSHORTABLE_TEST_MINT=<mint> (default POPCAT)
// Every check must pass for a green report. The report is written to live-validation.json (no keys inside).
import { providers } from '../src/providers.mjs'
import { service } from '../src/service.mjs'
import { compute } from '../src/engine.mjs'
import { HEDGES, NO_EXECUTION } from '../src/hedges.mjs'
import { toAtomic } from '../src/core.mjs'
import { writeFileSync, readFileSync } from 'node:fs'

const mint = process.env.UNSHORTABLE_TEST_MINT || '7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr'
const p = providers(process.env)
const svc = service(p, () => Date.now(), { secret: process.env.ORDER_SECRET || undefined, fundingConfirmed: process.env.FUNDING_UNITS_CONFIRMED })
const report = { at: new Date().toISOString(), mint, provider:p.swap.provider, network:p.swap.network, checks: [] }
console.log('Selected quote provider', report.provider, report.network)
const DAY = 86400
const ageDays = (sec) => (Date.now() / 1000 - sec) / DAY
function need(ok, why) {
  if (!ok) throw new Error(why)
}
async function check(name, fn) {
  const t = Date.now()
  try {
    const detail = await fn()
    report.checks.push({ name, status: 'pass', ms: Date.now() - t, detail })
    console.log('PASS', name)
  } catch (e) {
    report.checks.push({ name, status: 'fail', ms: Date.now() - t, error: `${e.code || ''} ${e.message}`.trim() })
    console.log('FAIL', name, '-', e.message)
  }
}

await check('CoinGecko token: identity, price, decimals', async () => {
  const t = await p.token(mint)
  need(t.mint === mint, 'returned a different mint')
  need(t.priceUsd > 0 && Number.isInteger(t.decimals), 'no price or decimals')
  return { symbol: t.symbol, priceUsd: t.priceUsd, volume24hUsd: t.volume24hUsd, coinId: t.coinId }
})
await check('CoinGecko top pool + daily OHLCV: 150+ days, fresh, with volume', async () => {
  const pool = await p.topPool(mint)
  const c = await p.poolDaily(pool.top.address, mint, 180)
  need(c.length >= 150, `only ${c.length} candles`)
  const newest = Math.max(...c.map((x) => Number(x[0])))
  need(ageDays(newest) <= 2.5, `newest candle is ${ageDays(newest).toFixed(1)} days old`)
  need(c.slice(0, 14).some((x) => Number(x[5]) > 0), 'no volume in recent candles')
  return { pool: pool.top.address, candles: c.length, newestFirst: Number(c[0][0]) > Number(c[c.length - 1][0]), newest: new Date(newest * 1000).toISOString() }
})
for (const h of HEDGES)
  await check(`CoinGecko market_chart ${h.symbol}: daily points, fresh`, async () => {
    const c = await p.coinDaily(h.coinId, 180)
    const midnight = c.filter(([ms]) => (ms / 1000) % DAY < 3600 || (ms / 1000) % DAY > DAY - 3600)
    need(midnight.length >= 150, `only ${midnight.length} daily points near 00:00 UTC`)
    need(ageDays(Math.max(...midnight.map(([ms]) => ms / 1000))) <= 2, 'latest daily point is stale')
    return { points: c.length, nearMidnight: midnight.length }
  })
await check('CoinGecko derivatives: a live non-Drift perp for JUP, WIF and BONK', async () => {
  const t = await p.perpTickers()
  const out = {}
  for (const h of HEDGES.filter((x) => !x.custody)) {
    const v = t.filter((x) => x.coinId === h.coinId && !NO_EXECUTION.test(x.venue))
    need(v.length, `no perpetual venue for ${h.symbol}`)
    out[h.symbol] = v.slice(0, 3).map((x) => ({ venue: x.venue, fundingRate: x.fundingRate, oiUsd: x.openInterestUsd }))
  }
  // Compare these funding_rate values with each venue's own site, then set FUNDING_UNITS_CONFIRMED.
  return out
})
await check('Solana RPC: reachable', async () => {
  const r = await p.rpcCall('getLatestBlockhash', [])
  need(r?.value?.blockhash, 'no blockhash')
  return { slot: r.context?.slot }
})
await check('Jupiter Perps: SOL, BTC and ETH custody accounts live', async () => {
  const c = await p.perpsCustodies()
  need(c.SOL && c.BTC && c.ETH, `custody check: ${JSON.stringify(c)}`)
  return c
})
await check('Jupiter quote: usable output and minimum', async () => {
  need(p.swap.provider === 'jupiter' && p.swap.network === 'mainnet', 'Submission requires Jupiter mainnet quotes')
  const t = await p.token(mint)
  const atomic = toAtomic((1000 / t.priceUsd).toFixed(Math.min(t.decimals, 9)), t.decimals)
  const q = await p.quote(mint, atomic)
  need(Number(q.outAtomic) > 0, 'zero output')
  need(q.minOutAtomic && Number(q.minOutAtomic) > 0 && Number(q.minOutAtomic) <= Number(q.outAtomic), 'missing or invalid minimum output')
  return { usdIn: 1000, outUsdc: Number(q.outAtomic) / 1e6, minOutUsdc: Number(q.minOutAtomic) / 1e6, router: q.router }
})
const examples = [...readFileSync(new URL('../../web/src/config.ts', import.meta.url), 'utf8').matchAll(/symbol: '([^']+)', mint: '([^']+)'/g)]
for (const [, sym, m] of examples)
  await check(`Example token ${sym}: identity and history`, async () => {
    const t = await p.token(m)
    need(t.symbol.toUpperCase() === sym.toUpperCase(), `mint resolves to ${t.symbol}, not ${sym}`)
    const pool = await p.topPool(m)
    const c = await p.poolDaily(pool.top.address, m, 180)
    need(c.length >= 150, `only ${c.length} days of history`)
    const own = t.coinId ? (await p.directPerps(t.coinId)).filter((x) => (x.openInterestUsd ?? 0) >= 250000) : []
    // Not a failure: a token with its own perps still works, but the app will say it is directly shortable.
    return { symbol: t.symbol, days: c.length, ownPerps: own.map((x) => x.venue) }
  })
let analysis = null
await check('Full analysis: finite numbers, every quote, live venue, fresh data, replay', async () => {
  analysis = await svc.analyze({ mint, usd: 25000 })
  const r = analysis
  need(r.diagnostics.nonFinite.length === 0, `non-finite values at ${r.diagnostics.nonFinite.join(', ')}`)
  need(r.exit.curve.map(c=>c.fraction).join(',') === '0.1,0.25,0.5,1', 'Unexpected quote sizes')
  const failed = r.exit.curve.filter((c) => c.error || !(c.outUsd > 0) || !Number.isFinite(c.costUsd))
  need(!failed.length, `${failed.length} exit quotes failed: ${failed.map((c) => c.message).join('; ')}`)
  need(!r.exit.slow || r.exit.slow.days < 2 || r.exit.slow.sliceQuote?.outUsd > 0, 'slice quote failed')
  need(r.best && r.ticket?.execution, 'no runnable hedge with a live venue')
  need(ageDays(r.history.to) <= 2.5, 'token history is stale')
  need(r.replay?.windows >= 3, `replay: ${r.replay?.reason ?? 'no windows'}`)
  return {
    historyDays: r.history.days,
    volume: r.volume,
    direct: r.direct,
    best: r.best,
    sellNowCostPct: r.exit.sellNow.costPct,
    slow: r.exit.slow && { days: r.exit.slow.days, sliceCostPct: r.exit.slow.sliceQuote?.costPct },
    strategies: r.options.map((o) => ({ id: o.id, state: o.state, recommended: !!o.recommended, costUsd: Math.round(o.costUsd), riskUsd: Math.round(o.riskUsd), reasons: o.reasons })),
    ticket: { symbol: r.ticket.symbol, venue: r.ticket.execution.venue, confirmedBy: r.ticket.execution.confirmedBy, carry: r.ticket.carry },
    replay: { windows: r.replay.windows, horizonDays: r.replay.horizonDays },
    approval: { allowed: r.authorization.allowed, strategy: r.authorization.strategy ?? null, reason: r.authorization.reason ?? null },
    evidenceSha256: r.evidence.sha256,
  }
})
await check('Evidence: hash intact, decisions reproduced from raw inputs, server signature valid', async () => {
  need(analysis, 'no analysis')
  const v = svc.verify(JSON.parse(JSON.stringify(analysis.evidence)))
  need(v.hashValid && v.reproduced, `hash ${v.hashValid}, reproduced ${v.reproduced}: ${v.differences.join(', ')}`)
  need(v.signatureValid && v.signerIsThisServer, 'evidence signature does not verify')
  need(compute(analysis.evidence.inputs).evidence.sha256 === analysis.evidence.sha256, 'recomputed hash differs')
  return { sha256: v.sha256, signer: v.signer }
})
const output=process.env.VALIDATION_REPORT || 'live-validation.json'
writeFileSync(output, JSON.stringify(report, null, 2))
const passed = report.checks.filter((c) => c.status === 'pass').length
console.log(`\n${passed}/${report.checks.length} passed. Report: ${output}`)
process.exitCode = passed === 18 && report.checks.length === 18 ? 0 : 1
