import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compute } from '../src/engine.mjs'
import { store } from '../src/store.mjs'
import { createApp } from '../src/server.mjs'
import { DAY } from '../src/analytics.mjs'
import { USDC } from '../src/core.mjs'

const MINT = '7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr'
const NOW = Date.UTC(2026, 11, 11, 12) // 11 Dec 2026 12:00 UTC
// Real selling needs all three: the switch, a fixed secret and a durable state file.
const liveEnv = (file = join(mkdtempSync(join(tmpdir(), 'us-')), 'state.jsonl')) => ({ LIVE_EXECUTION: '1', ORDER_SECRET: 'test-secret', STATE_FILE: file })
function rng(seed) {
  let s = seed >>> 0
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296)
}
const normal = (r) => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r())

// Synthetic market: token = 1.4 x SOL + noise; others independent noise. $50k traded per day.
function market(days = 200) {
  const r = rng(42),
    today = Math.floor(NOW / 1000 / DAY) * DAY
  const series = { solana: [], bitcoin: [], ethereum: [], 'jupiter-exchange-solana': [], dogwifcoin: [], bonk: [] }
  const ohlcv = []
  let px = { solana: 150, bitcoin: 90000, ethereum: 3000, 'jupiter-exchange-solana': 0.5, dogwifcoin: 1, bonk: 0.00002 },
    tok = 0.2
  for (let i = days; i >= 0; i--) {
    const t = today - i * DAY
    const sol = 0.04 * normal(r)
    for (const k of Object.keys(px)) px[k] *= Math.exp(k === 'solana' ? sol : 0.03 * normal(r))
    tok *= Math.exp(1.4 * sol + 0.03 * normal(r))
    for (const k of Object.keys(px)) series[k].push([t * 1000 + 30000, px[k]])
    ohlcv.unshift([t - DAY, tok, tok, tok, tok, 50000])
  }
  return { series, ohlcv, tokPrice: tok }
}

function mockProviders(over = {}) {
  const m = market()
  const calls = []
  const state = { price: m.tokPrice, impact: 400000, minOutShare: 0.99, lastOrder: null, settle: null, seq: 0, executes: 0 }
  const p = {
    calls,
    state,
    token: async (mint) => {
      if (mint !== MINT) throw Object.assign(new Error('Not covered'), { code: 'NOT_COVERED', status: 422 })
      return { mint, name: 'Test', symbol: 'TST', decimals: 6, priceUsd: state.price, volume24hUsd: 50000, liquidityUsd: 200000, coinId: null, fetchedAt: NOW }
    },
    topPool: async () => ({ top: { address: '58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2', name: 'TST / SOL', reserveUsd: 200000, volume24hUsd: 50000 }, count: 3, pools: [] }),
    poolDaily: async () => m.ohlcv,
    coinDaily: async (id) => m.series[id],
    perpTickers: async () => [
      { coinId: 'solana', venueId: 'binance_futures', venue: 'Binance (Futures)', symbol: 'SOLUSDT', fundingRate: 0.01, openInterestUsd: 9e8 },
      { coinId: 'solana', venueId: 'drift_protocol', venue: 'Drift Protocol', symbol: 'SOL-PERP', fundingRate: 0.001, openInterestUsd: 5e7 },
      { coinId: 'dogwifcoin', venueId: 'bybit', venue: 'Bybit', symbol: 'WIFUSDT', fundingRate: 0.005, openInterestUsd: 2e8 },
    ],
    perpsCustodies: async () => ({ SOL: true, BTC: true, ETH: true }),
    directPerps: async () => [],
    tokensMulti: async (mints) => Object.fromEntries(mints.map((x) => [x, { symbol: 'TST', name: 'Test', priceUsd: 2 }])),
    search: async (q) => [{ mint: MINT, symbol: q.toUpperCase(), name: 'Test', liquidityUsd: 1 }],
    // Price impact grows with size: proceeds = mark * (1 - value / 400k). minOut = proceeds * minOutShare.
    quote: async (mint, atomic, taker) => {
      calls.push(['quote', atomic, taker])
      const mark = (Number(atomic) / 1e6) * m.tokPrice
      const out = mark * (1 - Math.min(0.9, mark / state.impact))
      if (taker) state.lastOrder = { atomic, out: Math.floor(out * 1e6), taker }
      return { outAtomic: String(Math.floor(out * 1e6)), minOutAtomic: String(Math.floor(out * state.minOutShare * 1e6)), router: 'mock', transaction: taker ? over.tx : null, requestId: taker ? `req-${++state.seq}` : null, fetchedAt: NOW }
    },
    execute: async () => {
      state.executes++
      return { status: 'Success', signature: '5'.repeat(88) }
    },
    transaction: async () => {
      const o = state.lastOrder
      if (!o) return null
      const got = state.settle === 'short' ? Math.floor(o.out / 2) : o.out
      return {
        slot: 1,
        meta: {
          err: null,
          preTokenBalances: [
            { owner: o.taker, mint: MINT, uiTokenAmount: { amount: '50000000000000' } },
            { owner: o.taker, mint: USDC, uiTokenAmount: { amount: '0' } },
          ],
          postTokenBalances: [
            { owner: o.taker, mint: MINT, uiTokenAmount: { amount: String(50000000000000n - BigInt(o.atomic)) } },
            { owner: o.taker, mint: USDC, uiTokenAmount: { amount: String(got) } },
          ],
        },
      }
    },
    holdings: async () => [
      { mint: MINT, atomic: '50000000000000', decimals: 6 },
      { mint: USDC, atomic: '1000000', decimals: 6 },
    ],
    ...over,
  }
  return p
}
async function start(p, { env = {}, clock = () => NOW } = {}) {
  const s = createApp({ p, env, clock, webDir: '/nonexistent', serviceOptions: { settleWaitMs: 0, settlePollMs: 1 } })
  await new Promise((r) => s.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${s.address().port}`
  const call = async (path, b, headers = {}) => {
    const r = await fetch(base + path, { method: b ? 'POST' : 'GET', body: b ? JSON.stringify(b) : undefined, headers })
    return [r.status, await r.json()]
  }
  return { s, call }
}
const byId = (r) => Object.fromEntries(r.options.map((o) => [o.id, o]))

test('analyze: walk-forward hedge, live venue, governed strategies, reconciled replay, reproducible evidence', async () => {
  const { s, call } = await start(mockProviders())
  try {
    const [st, r] = await call('/api/analyze', { mint: MINT, usd: 100000, horizonDays: 30, lookbackDays: 180, mandateConfirmed: true })
    assert.equal(st, 200, JSON.stringify(r))
    assert.equal(r.version, '1.3.2')
    assert.equal(r.hedges[0].symbol, 'SOL')
    assert.ok(Math.abs(r.hedges[0].beta - 1.4) < 0.3, `beta ${r.hedges[0].beta}`)
    assert.equal(r.best.grade, 'strong')
    assert.ok(r.best.volCut < r.best.varianceRemoved)
    assert.equal(r.best.decay.status, 'stable')
    assert.deepEqual(r.diagnostics.nonFinite, [])
    assert.equal(r.exit.slow.days, 20)
    assert.equal(r.exit.slow.sliceAtomic, (BigInt(r.position.qtyAtomic) / 20n).toString(), 'exact integer slice')
    // SOL hedges open on Jupiter Perps, confirmed over RPC; borrow fee unknown -> conditional.
    assert.equal(r.ticket.execution.venue, 'Jupiter Perps')
    assert.match(r.ticket.execution.confirmedBy, /RPC/)
    assert.equal(r.ticket.carry.status, 'unknown')
    assert.equal(r.ticket.rebalanceDays, 30)
    const by = byId(r)
    assert.equal(by.sell_now.state, 'rejected')
    assert.equal(by.hedge.state, 'conditional')
    assert.equal(by.sell_slow.recommended, true)
    // Replay: the requested horizon, and its ledger is the strategy result.
    assert.equal(r.replay.horizonDays, 30)
    assert.ok(r.replay.windows >= 5)
    assert.equal(r.replay.ledger.result, r.replay.ledger.rows.at(-1).net)
    assert.equal(r.replay.paths.hold.length, 31)
    // Approval exists only for the verified selling strategy, for exactly one slice.
    assert.equal(r.authorization.allowed, true)
    assert.equal(r.authorization.strategy, 'sell_slow')
    assert.equal(r.authorization.amountAtomic, r.exit.slow.sliceAtomic)
    // Evidence: raw inputs included, hash intact, decisions reproduced from the inputs alone.
    assert.ok(r.evidence.inputs.series.token.length > 150)
    const [, v] = await call('/api/evidence/verify', r.evidence)
    assert.deepEqual([v.hashValid, v.reproduced], [true, true], JSON.stringify(v.differences))
    const forged = structuredClone(r.evidence)
    forged.outputs.decisions[0].state = 'rejected'
    const [, v2] = await call('/api/evidence/verify', forged)
    assert.equal(v2.hashValid, false)
    assert.equal(v2.reproduced, false)
    const edited = structuredClone(r.evidence)
    edited.inputs.quotes.curve[3].outUsd *= 2
    const [, v3] = await call('/api/evidence/verify', edited)
    assert.equal(v3.hashValid, false)
    assert.equal(v3.reproduced, false)
  } finally {
    s.close()
  }
})

test('analyze: carry validation, mandate effects, integer horizons, venue fallback and funding confirmation', async () => {
  const p = mockProviders()
  const { s, call } = await start(p)
  try {
    const [, r2] = await call('/api/analyze', { mint: MINT, usd: 100000, carryPctYear: 12 })
    assert.equal(r2.ticket.carry.status, 'known')
    assert.equal(r2.ticket.carry.source, 'user')
    assert.equal(byId(r2).hedge.state, 'verified')
    assert.ok(byId(r2).hedge.assumptions.some((a) => /entered by you/.test(a)))
    // Jupiter charges a borrow fee: a negative rate is refused, not turned into income.
    assert.equal((await call('/api/analyze', { mint: MINT, usd: 100000, carryPctYear: -25 }))[1].error, 'BAD_CARRY')
    assert.equal((await call('/api/analyze', { mint: MINT, usd: 100000, horizonDays: 30.5 }))[1].error, 'BAD_INPUT')
    assert.equal((await call('/api/analyze', { mint: MINT, usd: 100000, maxExitSlippagePct: 200 }))[1].error, 'BAD_INPUT')
    const [, r3] = await call('/api/analyze', { mint: MINT, usd: 100000, carryPctYear: 12, maxCollateralUsd: 9000 })
    assert.equal(byId(r3).hedge.state, 'rejected')
    assert.equal(r3.ticket.governor.ok, false)
    assert.equal(byId((await call('/api/analyze', { mint: MINT, usd: 100000, maxExitSlippagePct: 30 }))[1]).sell_now.state, 'verified')
    const [, r90] = await call('/api/analyze', { mint: MINT, usd: 100000, horizonDays: 90 })
    assert.equal(r90.replay.horizonDays, 90)
  } finally {
    s.close()
  }
  // Jupiter custody not confirmed: SOL executes at the CoinGecko venue (never Drift), funding assumed until confirmed.
  const q = mockProviders({ perpsCustodies: async () => ({ SOL: false, BTC: false, ETH: false }) })
  for (const [env, status] of [
    [{}, 'assumed'],
    [{ FUNDING_UNITS_CONFIRMED: 'Binance' }, 'known'],
  ]) {
    const { s: s2, call: c2 } = await start(q, { env })
    try {
      const [, r] = await c2('/api/analyze', { mint: MINT, usd: 100000 })
      assert.equal(r.ticket.execution.venue, 'Binance (Futures)')
      assert.equal(r.ticket.carry.status, status)
      assert.ok(!r.hedges.find((h) => h.symbol === 'SOL').venues.some((v) => /drift/i.test(v.venue)))
    } finally {
      s2.close()
    }
  }
})

test('analyze: refuses stablecoins, hedge instruments, bad input, stale, short and flat history', async () => {
  const p = mockProviders()
  const today = Math.floor(NOW / 1000 / DAY) * DAY
  const recent = Array.from({ length: 50 }, (_, i) => [today - (i + 1) * DAY, 1, 1, 1, 1 + i / 100, 1])
  const old = Array.from({ length: 120 }, (_, i) => [today - (i + 10) * DAY, 1, 1, 1, 1 + i / 100, 1])
  const flat = Array.from({ length: 150 }, (_, i) => [today - (i + 1) * DAY, 1, 1, 1, 1, 1])
  let rows = recent,
    coinId = null
  const { s, call } = await start({ ...p, poolDaily: async () => rows, token: async (m) => ({ ...(await p.token(m)), coinId }) })
  try {
    assert.equal((await call('/api/analyze', { mint: USDC, amount: '1' }))[1].error, 'STABLE')
    assert.equal((await call('/api/analyze', { mint: 'So11111111111111111111111111111111111111112', amount: '1' }))[1].error, 'DIRECT')
    assert.equal((await call('/api/analyze', { mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', amount: '1' }))[1].error, 'DIRECT')
    assert.equal((await call('/api/analyze', { mint: 'nope', amount: '1' }))[1].error, 'BAD_ADDRESS')
    assert.equal((await call('/api/analyze', { mint: MINT, amount: '-3' }))[1].error, 'BAD_AMOUNT')
    assert.equal((await call('/api/analyze', { mint: MINT, amount: '1000' }))[1].error, 'SHORT_HISTORY')
    rows = old
    assert.equal((await call('/api/analyze', { mint: MINT, amount: '1000' }))[1].error, 'STALE')
    rows = flat
    assert.equal((await call('/api/analyze', { mint: MINT, amount: '1000' }))[1].error, 'NO_VARIANCE')
    coinId = 'coinbase-wrapped-btc'
    assert.equal((await call('/api/analyze', { mint: MINT, amount: '1000' }))[1].error, 'DIRECT')
  } finally {
    s.close()
  }
})

test('analyze: own perps are flagged; flat hedge data is skipped; volume spikes do not stretch the plan', async () => {
  const p = mockProviders({
    directPerps: async () => [{ coinId: 'x', venue: 'Bybit', symbol: 'TSTUSDT', price: null, openInterestUsd: 3e6, volume24hUsd: 9e6 }],
  })
  const m = await p.coinDaily('bonk')
  const flatBonk = m.map(([t]) => [t, 0.00002])
  const { s, call } = await start({ ...p, coinDaily: async (id) => (id === 'bonk' ? flatBonk : p.coinDaily(id)), token: async (x) => ({ ...(await p.token(x)), volume24hUsd: 5e6, coinId: 'test-coin' }) })
  try {
    const [st, r] = await call('/api/analyze', { mint: MINT, usd: 100000 })
    assert.equal(st, 200, JSON.stringify(r))
    assert.equal(r.direct.venues[0].venue, 'Bybit')
    const bonk = r.hedges.find((h) => h.symbol === 'BONK')
    assert.equal(bonk.insufficient, true)
    assert.match(bonk.reason, /did not move/)
    // 24h volume spiked to $5m but the typical day is $50k: the plan uses the typical day.
    assert.equal(r.volume.usedUsd, 50000 * 10)
    assert.equal(r.volume.scale, 10)
  } finally {
    s.close()
  }
})

test('analyze: a huge position gets exact integer slices, never rounded up', async () => {
  const p = mockProviders()
  const { s, call } = await start(p)
  try {
    const [st, r] = await call('/api/analyze', { mint: MINT, usd: 100000000 })
    assert.equal(st, 200, JSON.stringify(r))
    assert.equal(r.exit.slow.days, 20000)
    const slice = BigInt(r.position.qtyAtomic) / 20000n
    assert.equal(r.exit.slow.sliceAtomic, slice.toString())
    assert.ok(p.calls.some(([k, a]) => k === 'quote' && a === slice.toString()), 'the slice quote is for the exact slice')
  } finally {
    s.close()
  }
})

// ---- execution -------------------------------------------------------------------------------------------------
function legacyTx(signerPub, extra = Buffer.alloc(0), header = [1, 0, 1]) {
  const msg = Buffer.concat([Buffer.from([...header, 2]), signerPub, Buffer.alloc(32, 7), Buffer.alloc(32, 9), Buffer.from([0]), extra])
  return { msg, unsigned: Buffer.concat([Buffer.from([header[0]]), Buffer.alloc(64 * header[0]), msg]) }
}
const b58 = (buf) => {
  const A = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
  let n = BigInt('0x' + buf.toString('hex')),
    s = ''
  while (n > 0n) {
    s = A[Number(n % 58n)] + s
    n /= 58n
  }
  return '1'.repeat(buf.findIndex((x) => x) === -1 ? buf.length : buf.findIndex((x) => x)) + s
}
function wallet() {
  const kp = generateKeyPairSync('ed25519')
  const pub = kp.publicKey.export({ type: 'spki', format: 'der' }).subarray(-32)
  return { kp, pub, address: b58(pub) }
}

test('execution: no approval, no order; approvals are bound to wallet, amount and the mandate', async () => {
  const w = wallet(),
    other = wallet()
  const { msg, unsigned } = legacyTx(w.pub)
  let t = NOW
  const p = mockProviders({ tx: unsigned.toString('base64') })
  const { s, call } = await start(p, { clock: () => t, env: liveEnv() })
  try {
    // A mandate that rejects every sale yields no approval, and the order endpoint refuses without one.
    const [, strict] = await call('/api/analyze', { mint: MINT, usd: 100000, maxExitSlippagePct: 0.5, wallet: w.address, mandateConfirmed: true })
    assert.equal(strict.authorization.allowed, false)
    assert.match(strict.authorization.reason, /No selling strategy passes your mandate/)
    assert.equal((await call('/api/slice/order', { mint: MINT, amount: '100', taker: w.address }))[1].error, 'NO_APPROVAL')

    const [, r] = await call('/api/analyze', { mint: MINT, usd: 100000, wallet: w.address, mandateConfirmed: true })
    const auth = r.authorization.token
    const tampered = auth.replace(/^./, (c) => (c === 'e' ? 'f' : 'e'))
    assert.equal((await call('/api/slice/order', { authorization: tampered, taker: w.address }))[1].error, 'NO_APPROVAL')
    assert.equal((await call('/api/slice/order', { authorization: auth, taker: other.address }))[1].error, 'WALLET_MISMATCH')
    // Fresh quote worse than the limit: blocked before anything is built.
    p.state.impact = 20000
    const [st0, b0] = await call('/api/slice/order', { authorization: auth, taker: w.address })
    assert.equal(st0, 422)
    assert.equal(b0.error, 'MANDATE_BLOCKED')
    p.state.impact = 400000
    // The transaction's own slippage floor is below the mandate: blocked.
    p.state.minOutShare = 0.5
    assert.equal((await call('/api/slice/order', { authorization: auth, taker: w.address }))[1].error, 'MANDATE_BLOCKED')
    p.state.minOutShare = 0.99

    const [st, o] = await call('/api/slice/order', { authorization: auth, taker: w.address })
    assert.equal(st, 200, JSON.stringify(o))
    assert.ok(o.costPct <= 0.1 && o.minOutUsd >= o.floorUsd)
    assert.equal(p.state.lastOrder.atomic, r.exit.slow.sliceAtomic, 'order is for the approved slice only')
    assert.equal(o.approval.evidence, r.evidence.sha256, 'the signed approval is shown before signing')
    // Unsigned and forged signatures are refused and do not use up the approval.
    assert.equal((await call('/api/slice/execute', { requestId: o.requestId, signedTransaction: o.transaction }))[1].error, 'NOT_SIGNED')
    const forged = Buffer.concat([Buffer.from([1]), Buffer.alloc(64, 5), msg])
    assert.equal((await call('/api/slice/execute', { requestId: o.requestId, signedTransaction: forged.toString('base64') }))[1].error, 'BAD_SIGNATURE')
    const signed = Buffer.concat([Buffer.from([1]), sign(null, msg, w.kp.privateKey), msg])
    // Two orders from one approval: the second replaces the first, which can never execute.
    const [, o2] = await call('/api/slice/order', { authorization: auth, taker: w.address })
    assert.notEqual(o2.requestId, o.requestId)
    assert.equal((await call('/api/slice/execute', { requestId: o.requestId, signedTransaction: signed.toString('base64') }))[1].error, 'ORDER_EXPIRED')
    const [ok, done] = await call('/api/slice/execute', { requestId: o2.requestId, signedTransaction: signed.toString('base64') })
    assert.equal(ok, 200, JSON.stringify(done))
    // Settlement is read back from the chain and checked against the approval.
    assert.equal(done.settlement.status, 'confirmed', JSON.stringify(done.settlement))
    assert.equal(done.settlement.soldAtomic, r.exit.slow.sliceAtomic)
    // One approval, one executed order.
    assert.equal(p.state.executes, 1)
    assert.equal((await call('/api/slice/order', { authorization: auth, taker: w.address }))[1].error, 'APPROVAL_USED')
    assert.equal((await call('/api/slice/execute', { requestId: o2.requestId, signedTransaction: signed.toString('base64') }))[1].error, 'ORDER_EXPIRED')
    assert.equal(p.state.executes, 1)
    p.state.settle = 'short'
    const [, st2] = await call('/api/slice/status?signature=' + '5'.repeat(88))
    assert.equal(st2.settlement.status, 'mismatch')
    // Approvals expire.
    const [, r2] = await call('/api/analyze', { mint: MINT, usd: 100000, wallet: w.address, mandateConfirmed: true })
    t += 16 * 60000
    assert.equal((await call('/api/slice/order', { authorization: r2.authorization.token, taker: w.address }))[1].error, 'APPROVAL_EXPIRED')
  } finally {
    s.close()
  }
})

test('execution: malformed or unexpected transactions are refused', async () => {
  const w = wallet()
  const cases = [
    [legacyTx(w.pub, Buffer.from([1])).unsigned, 'BAD_TX'], // trailing byte
    [Buffer.concat([Buffer.from([1]), Buffer.alloc(64), Buffer.from([0x81]), legacyTx(w.pub).msg]), 'BAD_TX'], // version 1
    [Buffer.concat([Buffer.from([1]), Buffer.alloc(64), legacyTx(w.pub, Buffer.alloc(0), [2, 0, 0]).msg]), 'BAD_TX'], // header says 2 signers, 1 signature
  ]
  for (const [tx, code] of cases) {
    const p = mockProviders({ tx: tx.toString('base64') })
    const { s, call } = await start(p, { env: liveEnv() })
    try {
      const [, r] = await call('/api/analyze', { mint: MINT, usd: 100000, wallet: w.address, mandateConfirmed: true })
      assert.equal((await call('/api/slice/order', { authorization: r.authorization.token, taker: w.address }))[1].error, code)
    } finally {
      s.close()
    }
  }
  // The wallet must be one of the transaction's required signers.
  const stranger = wallet()
  const p = mockProviders({ tx: legacyTx(stranger.pub).unsigned.toString('base64') })
  const { s, call } = await start(p, { env: liveEnv() })
  try {
    const [, r] = await call('/api/analyze', { mint: MINT, usd: 100000, wallet: w.address, mandateConfirmed: true })
    assert.equal((await call('/api/slice/order', { authorization: r.authorization.token, taker: w.address }))[1].error, 'NOT_SIGNER')
  } finally {
    s.close()
  }
})

test('execution: off unless switched on with a secret and a state file', async () => {
  const w = wallet()
  for (const [env, reason] of [
    [{}, /turned off/],
    [{ LIVE_EXECUTION: '1' }, /ORDER_SECRET/],
    [{ LIVE_EXECUTION: '1', ORDER_SECRET: 'x' }, /STATE_FILE/],
  ]) {
    const { s, call } = await start(mockProviders({ tx: legacyTx(w.pub).unsigned.toString('base64') }), { env })
    try {
      const [, cfg] = await call('/api/config')
      assert.equal(cfg.liveExecution, false)
      assert.match(cfg.liveExecutionReason, reason)
      const [, r] = await call('/api/analyze', { mint: MINT, usd: 100000, wallet: w.address, mandateConfirmed: true })
      assert.equal(r.authorization.allowed, true, 'the mandate decision is still shown')
      assert.equal(r.authorization.live, false)
      const [st, b] = await call('/api/slice/order', { authorization: r.authorization.token, taker: w.address })
      assert.deepEqual([st, b.error], [403, 'EXECUTION_DISABLED'])
    } finally {
      s.close()
    }
  }
})

test('execution: an order cannot outlive its approval, and used approvals survive a restart', async () => {
  const w = wallet()
  const { msg, unsigned } = legacyTx(w.pub)
  const signed = Buffer.concat([Buffer.from([1]), sign(null, msg, w.kp.privateKey), msg]).toString('base64')
  const file = join(mkdtempSync(join(tmpdir(), 'us-')), 'state.jsonl')
  let t = NOW
  const p = mockProviders({ tx: unsigned.toString('base64') })
  const a = await start(p, { clock: () => t, env: liveEnv(file) })
  let auth2
  try {
    // Order built one second before the approval expires; executed two seconds later: refused.
    const [, r] = await a.call('/api/analyze', { mint: MINT, usd: 100000, wallet: w.address, mandateConfirmed: true })
    t = r.authorization.expiresAt - 1000
    const [, o] = await a.call('/api/slice/order', { authorization: r.authorization.token, taker: w.address })
    assert.equal(o.expiresInSec, 1)
    t += 2000
    assert.equal((await a.call('/api/slice/execute', { requestId: o.requestId, signedTransaction: signed }))[1].error, 'APPROVAL_EXPIRED')
    assert.equal(p.state.executes, 0)
    // A fresh approval executes once.
    t = NOW + 3600000
    const [, r2] = await a.call('/api/analyze', { mint: MINT, usd: 100000, wallet: w.address, mandateConfirmed: true })
    auth2 = r2.authorization.token
    const [, o2] = await a.call('/api/slice/order', { authorization: auth2, taker: w.address })
    assert.equal((await a.call('/api/slice/execute', { requestId: o2.requestId, signedTransaction: signed }))[0], 200)
  } finally {
    a.s.close()
  }
  // New process, same state file and secret: the used approval is still used.
  const b = await start(mockProviders({ tx: unsigned.toString('base64') }), { clock: () => t, env: liveEnv(file) })
  try {
    assert.equal((await b.call('/api/slice/order', { authorization: auth2, taker: w.address }))[1].error, 'APPROVAL_USED')
    const [, st] = await b.call('/api/slice/status?signature=' + '5'.repeat(88))
    assert.ok(st.settlement, 'executed orders are remembered for settlement checks')
  } finally {
    b.s.close()
  }
  // The store itself: check-and-set, persisted.
  const f2 = join(mkdtempSync(join(tmpdir(), 'us-')), 's.jsonl')
  const st1 = store(f2, () => NOW)
  assert.equal(st1.consume('n1', NOW + 1000), true)
  assert.equal(st1.consume('n1', NOW + 1000), false)
  assert.equal(store(f2, () => NOW).isUsed('n1'), true)
  assert.equal(store(f2, () => NOW + 5000).isUsed('n1'), false, 'expired approvals are dropped on load')
})

test('written mandate: approval needs confirmation, no conflicts, no unread instructions, and matching values', async () => {
  const w = wallet()
  const { s, call } = await start(mockProviders({ tx: legacyTx(w.pub).unsigned.toString('base64') }), { env: liveEnv() })
  const go = (extra) => call('/api/analyze', { mint: MINT, usd: 100000, wallet: w.address, ...extra })
  try {
    const text = 'Protect $100k of TST for 30 days, never pay more than 10% to exit'
    let [, r] = await go({ mandateText: text })
    assert.equal(r.authorization.allowed, false)
    assert.match(r.authorization.reason, /confirm/)
    ;[, r] = await go({ mandateText: text, mandateConfirmed: true })
    assert.equal(r.authorization.allowed, true, JSON.stringify(r.mandateCheck))
    assert.equal(r.evidence.inputs.request.mandateText, text)
    ;[, r] = await go({ mandateText: text, mandateConfirmed: true, maxExitSlippagePct: 8 })
    assert.match(r.authorization.reason, /max exit cost to 10, but the analysis used 8/)
    ;[, r] = await go({ mandateText: 'Protect $100k of TST, maximum 5% exit cost, then maximum 1%', mandateConfirmed: true })
    assert.match(r.authorization.reason, /two different values/)
    ;[, r] = await go({ mandateText: 'Protect $100k of TST and stop if it drops 40%', mandateConfirmed: true })
    assert.match(r.authorization.reason, /not understood/)
    // "Do not sell": selling strategies are rejected, so nothing can be approved.
    ;[, r] = await go({ mandateText: 'Protect $100k of TST, do not sell', mandateConfirmed: true, allowSelling: false })
    const by = byId(r)
    for (const id of ['sell_now', 'sell_slow', 'hedge_sell_slow']) assert.equal(by[id].state, 'rejected', id)
    assert.match(by.sell_slow.reasons[0], /does not allow selling/)
    assert.equal(r.authorization.allowed, false)
  } finally {
    s.close()
  }
})

test('execution: the dollar cost budget is bound to the approval and enforced on fresh quotes and minimum proceeds', async () => {
  const w = wallet()
  const p = mockProviders({ tx: legacyTx(w.pub).unsigned.toString('base64') })
  const { s, call } = await start(p, { env: liveEnv() })
  try {
    // $5,000 position: selling at once costs $62.50 against a $70 budget, so it passes at analysis time.
    p.state.minOutShare = 0.999
    const [, r] = await call('/api/analyze', { mint: MINT, usd: 5000, maxTotalCostUsd: 70, wallet: w.address, mandateConfirmed: true })
    assert.equal(r.authorization.allowed, true, JSON.stringify(r.authorization))
    assert.equal(r.authorization.strategy, 'sell_now')
    assert.ok(Math.abs(r.authorization.costBudgetUsd - 70) < 1e-9)
    const auth = r.authorization.token
    // Liquidity worsens before the order: the fresh quote costs $125, inside the 10% limit but over the $70 budget.
    p.state.impact = 200000
    const [st, b] = await call('/api/slice/order', { authorization: auth, taker: w.address })
    assert.deepEqual([st, b.error], [422, 'MANDATE_BLOCKED'])
    assert.match(b.message, /share of your total cost budget/)
    // Quote fine, but the order's own minimum proceeds would allow a loss beyond the budget.
    p.state.impact = 400000
    p.state.minOutShare = 0.98
    const [, b2] = await call('/api/slice/order', { authorization: auth, taker: w.address })
    assert.equal(b2.error, 'MANDATE_BLOCKED')
    assert.match(b2.message, /from your cost limits/)
    // Back within both limits: the order is built, its floor is the budget floor, and the approval shows the budget.
    p.state.minOutShare = 0.999
    const [ok, o] = await call('/api/slice/order', { authorization: auth, taker: w.address })
    assert.equal(ok, 200, JSON.stringify(o))
    assert.ok(Math.abs(o.floorUsd - (5000 * (r.token.priceUsd / r.token.priceUsd) - 70)) < 1, `floor ${o.floorUsd}`)
    assert.ok(Math.abs(o.approval.costBudgetUsd - 70) < 1e-9)
    // A multi-slice plan gets an equal share per slice.
    const [, r2] = await call('/api/analyze', { mint: MINT, usd: 100000, maxTotalCostUsd: 8000, wallet: w.address, mandateConfirmed: true })
    assert.equal(r2.authorization.strategy, 'sell_slow')
    assert.ok(Math.abs(r2.authorization.costBudgetUsd - 8000 / 20) < 1e-9)
  } finally {
    s.close()
  }
})

test('every mandate must be confirmed before a sale is approved, written or not', async () => {
  const { s, call } = await start(mockProviders())
  try {
    let [, r] = await call('/api/analyze', { mint: MINT, usd: 100000 })
    assert.equal(r.authorization.allowed, false)
    assert.match(r.authorization.reason, /confirm your mandate/)
    assert.equal(r.mandateCheck.confirmed, false)
    ;[, r] = await call('/api/analyze', { mint: MINT, usd: 100000, mandateConfirmed: true })
    assert.equal(r.authorization.allowed, true)
    assert.equal(r.evidence.inputs.request.mandateConfirmed, true, 'the confirmation is part of the signed evidence')
    assert.equal((await call('/api/analyze', { mint: MINT, usd: 100000, mandateConfirmed: 'yes' }))[1].authorization.allowed, false, 'only an explicit true counts')
    // "Without selling my tokens" is enforced, not ignored.
    ;[, r] = await call('/api/analyze', { mint: MINT, usd: 100000, mandateText: 'Protect $100k of TST for 30 days without selling my tokens', mandateConfirmed: true, allowSelling: false })
    assert.equal(byId(r).sell_slow.state, 'rejected')
    assert.equal(r.authorization.allowed, false)
    // The text says no selling but the form still allows it: blocked as a mismatch.
    ;[, r] = await call('/api/analyze', { mint: MINT, usd: 100000, mandateText: 'Protect $100k of TST for 30 days without selling my tokens', mandateConfirmed: true })
    assert.match(r.authorization.reason, /selling allowed to no, but the analysis used yes/)
  } finally {
    s.close()
  }
})

test('cumulative budget: repeated approvals can never take a plan past its original budget, even after a restart', async () => {
  const w = wallet()
  const { msg, unsigned } = legacyTx(w.pub)
  const signed = Buffer.concat([Buffer.from([1]), sign(null, msg, w.kp.privateKey), msg]).toString('base64')
  const file = join(mkdtempSync(join(tmpdir(), 'us-')), 'state.jsonl')
  let t = NOW
  const p = mockProviders({ tx: unsigned.toString('base64') })
  p.state.minOutShare = 1 // worst case = quoted cost, to make the arithmetic exact
  // $100k in 20 slices of $5k, each costing $62.50 = $1,250 for the plan. Budget: $1,300.
  const sell = async (call, extra = {}) => {
    const [, r] = await call('/api/analyze', { mint: MINT, usd: 100000, maxTotalCostUsd: 1300, wallet: w.address, mandateConfirmed: true, ...extra })
    if (!r.authorization) return { error: r.error, message: r.message }
    if (!r.authorization.allowed) return { error: 'NOT_APPROVED', reason: r.authorization.reason }
    const [, o] = await call('/api/slice/order', { authorization: r.authorization.token, taker: w.address })
    if (o.error) return o
    const [, e] = await call('/api/slice/execute', { requestId: o.requestId, signedTransaction: signed })
    return e.error ? e : { ok: true, approval: o.approval }
  }
  let a = await start(p, { clock: () => t, env: liveEnv(file) })
  let done = 0
  try {
    for (let i = 0; i < 10; i++) {
      t += 60000
      const r = await sell(a.call)
      assert.equal(r.ok, true, JSON.stringify(r))
      done++
    }
    const last = (await sell(a.call)).approval
    done++
    assert.equal(last.budgetUsed.sold, 10)
    assert.ok(Math.abs(last.budgetUsed.spentUsd - 625) < 0.01, `spent ${last.budgetUsed.spentUsd}`)
    // Raising the budget later does not loosen the plan: the original $1,300 still applies.
    t += 60000
    const raised = await sell(a.call, { maxTotalCostUsd: 100000 })
    assert.equal(raised.ok, true)
    assert.ok(Math.abs(raised.approval.budgetUsed.budgetUsd - 1300) < 1e-6)
    done++
  } finally {
    a.s.close()
  }
  // Restart with the same state file: the spend survives.
  const p2 = mockProviders({ tx: unsigned.toString('base64') })
  p2.state.minOutShare = 1
  a = await start(p2, { clock: () => t, env: liveEnv(file) })
  try {
    let blocked = null
    for (let i = 0; i < 20 && !blocked; i++) {
      t += 60000
      const r = await sell(a.call)
      if (r.ok) done++
      else blocked = r
    }
    // 20 slices x $62.50 = $1,250 fit; the 21st would take the plan to $1,312.50 > $1,300.
    assert.equal(done, 20)
    assert.ok(['MANDATE_BLOCKED', 'BUDGET_EXHAUSTED'].includes(blocked.error), JSON.stringify(blocked))
    assert.match(blocked.message, /total cost budget/)
    // The plan lasts the 30-day protection period; after it, a new plan (and budget) can start.
    const key = `${w.address}:${MINT}`
    const plan = store(file, () => t).plan(key)
    assert.equal(plan.end - plan.start, 30 * 86400000)
    assert.equal(plan.budget, 1300)
    assert.equal(store(file, () => plan.end + 1).plan(key), null)
  } finally {
    a.s.close()
  }
})

test('budget plan stays binding when a later analysis omits the budget, until replaced explicitly', async () => {
  const w = wallet()
  const { msg, unsigned } = legacyTx(w.pub)
  const signed = Buffer.concat([Buffer.from([1]), sign(null, msg, w.kp.privateKey), msg]).toString('base64')
  let t = NOW
  const p = mockProviders({ tx: unsigned.toString('base64') })
  p.state.minOutShare = 1
  const { s, call } = await start(p, { clock: () => t, env: liveEnv() })
  const analyze = (extra) => call('/api/analyze', { mint: MINT, usd: 5000, wallet: w.address, mandateConfirmed: true, ...extra })
  try {
    // Sell $5,000 at once for $62.50 under a $70 budget.
    let [, r] = await analyze({ maxTotalCostUsd: 70 })
    let [, o] = await call('/api/slice/order', { authorization: r.authorization.token, taker: w.address })
    assert.equal((await call('/api/slice/execute', { requestId: o.requestId, signedTransaction: signed }))[0], 200)
    // A new analysis WITHOUT a budget: the $70 plan still binds, and only $7.50 is left.
    t += 60000
    ;[, r] = await analyze({})
    assert.ok(Math.abs(r.budgetPlan.budgetUsd - 70) < 1e-9 && r.budgetPlan.sold === 1, JSON.stringify(r.budgetPlan))
    ;[, o] = await call('/api/slice/order', { authorization: r.authorization.token, taker: w.address })
    assert.equal(o.error, 'MANDATE_BLOCKED')
    assert.match(o.message, /active total cost budget/)
    // A higher budget without explicit replacement does not loosen it.
    ;[, r] = await analyze({ maxTotalCostUsd: 200 })
    assert.equal((await call('/api/slice/order', { authorization: r.authorization.token, taker: w.address }))[1].error, 'MANDATE_BLOCKED')
    // Replacing without a budget is refused; replacing with one works, and earlier spending still counts.
    ;[, r] = await analyze({ replaceBudgetPlan: true })
    assert.match(r.authorization.reason, /max total cost to replace/)
    ;[, r] = await analyze({ maxTotalCostUsd: 200, replaceBudgetPlan: true })
    ;[, o] = await call('/api/slice/order', { authorization: r.authorization.token, taker: w.address })
    assert.equal(o.error, undefined, JSON.stringify(o))
    assert.equal(o.approval.budgetUsed.replaced, true)
    assert.ok(Math.abs(o.approval.costBudgetUsd - (200 - 62.5)) < 0.01, `allowance ${o.approval.costBudgetUsd}`)
    assert.equal((await call('/api/slice/execute', { requestId: o.requestId, signedTransaction: signed }))[0], 200)
    ;[, r] = await analyze({})
    assert.equal(r.budgetPlan.budgetUsd, 200)
    assert.ok(Math.abs(r.budgetPlan.spentUsd - 125) < 0.01)
  } finally {
    s.close()
  }
})

test('written mandate: the stated position is checked against the analysed one, and unsupported instructions block', async () => {
  const { s, call } = await start(mockProviders())
  const go = (text, extra = {}) => call('/api/analyze', { mint: MINT, usd: 100000, mandateText: text, mandateConfirmed: true, ...extra })
  try {
    let [, r] = await go('Protect 1,000 TST for 30 days')
    assert.equal(r.authorization.allowed, false)
    assert.match(r.authorization.reason, /1000 tokens, but the analysis used/)
    ;[, r] = await go('Protect $50k of TST for 30 days')
    assert.match(r.authorization.reason, /\$50,000 position, but the analysis used \$100,000/)
    ;[, r] = await go('Protect $100k of TST for 30 days with a stop loss of 20%')
    assert.equal(r.authorization.allowed, false)
    assert.match(r.authorization.reason, /stop loss, 20%/)
    ;[, r] = await go('Protect $100k of TST for 30 days with a maximum drawdown of twenty percent')
    assert.equal(r.authorization.allowed, false)
    assert.match(r.authorization.reason, /drawdown/)
    ;[, r] = await go('Protect $100k of TST for 30 days')
    assert.equal(r.authorization.allowed, true, r.authorization.reason)
  } finally {
    s.close()
  }
})

test('mandate controls: no hedging, total cost budget, leverage cap, input sources', async () => {
  const { s, call } = await start(mockProviders())
  try {
    let [, r] = await call('/api/analyze', { mint: MINT, usd: 100000, carryPctYear: 12, allowHedging: false })
    assert.equal(byId(r).hedge.state, 'rejected')
    assert.match(byId(r).hedge.reasons[0], /does not allow hedging/)
    ;[, r] = await call('/api/analyze', { mint: MINT, usd: 100000, maxTotalCostUsd: 1 })
    assert.ok(r.options.filter((o) => o.id !== 'hold').every((o) => o.state === 'rejected' || (o.rankCostUsd ?? o.costUsd) <= 1))
    assert.equal(byId(r).sell_slow.state, 'rejected')
    assert.match(byId(r).sell_slow.reasons.at(-1), /budget/)
    ;[, r] = await call('/api/analyze', { mint: MINT, usd: 100000, carryPctYear: 12, maxCollateralUsd: 20000, maxLeverage: 2 })
    assert.equal(r.ticket.governor.ok, false)
    assert.match(r.ticket.governor.reason, /leverage/)
    ;[, r] = await call('/api/analyze', { mint: MINT, usd: 100000, carryPctYear: 12 })
    assert.deepEqual(byId(r).hedge.inputs.map((i) => i.source), ['historical data', 'your setting', 'your rate'])
    assert.equal(byId(r).sell_now.inputs[0].source, 'live quote')
    assert.equal((await call('/api/analyze', { mint: MINT, usd: 100000, maxExitSlippagePct: 0.1 }))[0], 200, '0.1% limits are accepted')
  } finally {
    s.close()
  }
})

test('evidence: signed by the server; a recomputed forgery keeps a valid hash but loses the signature', async () => {
  const { s, call } = await start(mockProviders(), { env: { ORDER_SECRET: 'evidence-secret' } })
  try {
    const [, r] = await call('/api/analyze', { mint: MINT, usd: 100000 })
    const [, cfg] = await call('/api/config')
    assert.equal(r.evidence.signer, cfg.evidenceKey)
    const [, v] = await call('/api/evidence/verify', r.evidence)
    assert.deepEqual([v.hashValid, v.reproduced, v.signatureValid, v.signerIsThisServer], [true, true, true, true])
    // Edit the quotes, recompute decisions and hash: internally consistent, but not signed by this server.
    const inputs = structuredClone(r.evidence.inputs)
    inputs.quotes.curve[3].outUsd *= 1.5
    const forged = { ...compute(inputs).evidence, signer: r.evidence.signer, signature: r.evidence.signature }
    const [, f] = await call('/api/evidence/verify', forged)
    assert.deepEqual([f.hashValid, f.reproduced, f.signatureValid, f.signerIsThisServer], [true, true, false, false])
  } finally {
    s.close()
  }
})

test('paper protection session: backdated plan replays on real closes, reassesses and proposes', async () => {
  const { s, call } = await start(mockProviders())
  try {
    const [st, c] = await call('/api/session/create', { mint: MINT, usd: 100000, carryPctYear: 12, startDaysAgo: 14 })
    assert.equal(st, 200, JSON.stringify(c))
    const k = c.check
    assert.equal(k.elapsedDays, 14)
    assert.equal(k.ledger.length, 15)
    assert.equal(k.status, 'active')
    assert.ok(Math.abs(k.session.valueUsd - 100000) < 1, 'position worth the amount at the start date')
    assert.ok(k.events.length >= 3 && k.proposals.length >= 1)
    assert.equal(k.paper.net, k.ledger.at(-1).net)
    if (['sell_slow', 'hedge_sell_slow'].includes(k.session.plan.strategy)) assert.equal(k.proposals[0].kind === 'slice' || k.proposals[0].kind === 'hold_slice', true)
    const [, again] = await call('/api/session/check', { token: c.token })
    assert.equal(again.paper.net, k.paper.net)
    assert.equal((await call('/api/session/check', { token: c.token.slice(0, -2) + 'xx' }))[1].error, 'BAD_SESSION')
    const [, today] = await call('/api/session/create', { mint: MINT, usd: 100000 })
    assert.equal(today.check.elapsedDays, 0)
  } finally {
    s.close()
  }
})

test('plain-English mandate is parsed and the token resolved', async () => {
  const { s, call } = await start(mockProviders())
  try {
    const [st, r] = await call('/api/mandate/parse', { text: 'Protect $100k of TST for 30 days, never pay more than 5% to exit' })
    assert.equal(st, 200)
    assert.equal(r.fields.usd, 100000)
    assert.equal(r.token.mint, MINT)
    assert.equal(r.fields.maxExitSlippagePct, 5)
  } finally {
    s.close()
  }
})

test('holdings and search', async () => {
  const { s, call } = await start(mockProviders())
  try {
    const [st, r] = await call('/api/holdings?owner=' + MINT)
    assert.equal(st, 200)
    assert.deepEqual(r.holdings.map((h) => [h.mint, h.symbol, h.valueUsd]), [[MINT, 'TST', 100000000]])
    assert.equal((await call('/api/search?q=tst'))[1].results[0].symbol, 'TST')
    assert.equal((await call('/api/search?q=x'))[1].error, 'BAD_QUERY')
  } finally {
    s.close()
  }
})

test('server: rate limit ignores spoofed forwarding headers unless a proxy is trusted', async () => {
  const { s, call } = await start(mockProviders())
  try {
    assert.equal((await call('/api/nope', {}))[0], 404)
    assert.equal((await call('/api/health'))[1].version, '1.3.2')
    let last
    for (let i = 0; i < 25; i++) last = await call('/api/analyze', { mint: 'bad', amount: '1' }, { 'x-forwarded-for': `10.0.0.${i}` })
    assert.equal(last[0], 429, 'a new X-Forwarded-For per request does not reset the limit')
    const r = await fetch(`http://127.0.0.1:${s.address().port}/`)
    assert.equal(r.status, 404)
    assert.match(r.headers.get('content-security-policy'), /default-src 'self'/)
  } finally {
    s.close()
  }
  const { s: s2, call: c2 } = await start(mockProviders(), { env: { TRUST_PROXY: '1' } })
  try {
    let last
    for (let i = 0; i < 25; i++) last = await c2('/api/analyze', { mint: 'bad', amount: '1' }, { 'x-forwarded-for': `10.0.0.${i}` })
    assert.equal(last[0], 400, 'behind a trusted proxy each client is limited separately')
  } finally {
    s2.close()
  }
})
