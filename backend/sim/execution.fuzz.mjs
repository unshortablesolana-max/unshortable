// Randomized adversarial simulation of UNSHORTABLE's real-selling path (live mode on, simulated Jupiter + chain).
// Checks the safety rules hold under random sequences: replays, double-taps, expiries, tampering, wrong wallets,
// budget changes and omissions, explicit replacement, liquidity shocks and server restarts. Synthetic data only.
import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../src/server.mjs'
import { store } from '../src/store.mjs'
import { DAY } from '../src/analytics.mjs'

const MINT = '7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr'
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const NOW = Date.UTC(2026, 11, 11, 12)
function rng(seed) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296) }
const normal = (r) => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r())

function market() {
  const r = rng(42), today = Math.floor(NOW / 1000 / DAY) * DAY
  const ids = ['solana', 'bitcoin', 'ethereum', 'jupiter-exchange-solana', 'dogwifcoin', 'bonk']
  const series = Object.fromEntries(ids.map((k) => [k, []])), ohlcv = []
  const px = { solana: 150, bitcoin: 90000, ethereum: 3000, 'jupiter-exchange-solana': 0.5, dogwifcoin: 1, bonk: 0.00002 }
  let tok = 0.2
  for (let i = 200; i >= 0; i--) {
    const t = today - i * DAY, sol = 0.04 * normal(r)
    for (const k of ids) px[k] *= Math.exp(k === 'solana' ? sol : 0.03 * normal(r))
    tok *= Math.exp(1.4 * sol + 0.03 * normal(r))
    for (const k of ids) series[k].push([t * 1000 + 30000, px[k]])
    ohlcv.unshift([t - DAY, tok, tok, tok, tok, 50000])
  }
  return { series, ohlcv, tok }
}
const M = market()

const b58 = (buf) => {
  const A = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
  let n = BigInt('0x' + buf.toString('hex')), s = ''
  while (n > 0n) { s = A[Number(n % 58n)] + s; n /= 58n }
  const z = buf.findIndex((x) => x)
  return '1'.repeat(z === -1 ? buf.length : z) + s
}
function wallet() {
  const kp = generateKeyPairSync('ed25519')
  const pub = kp.publicKey.export({ type: 'spki', format: 'der' }).subarray(-32)
  const msg = Buffer.concat([Buffer.from([1, 0, 1, 2]), pub, Buffer.alloc(32, 7), Buffer.alloc(32, 9), Buffer.from([0])])
  const unsigned = Buffer.concat([Buffer.from([1]), Buffer.alloc(64), msg]).toString('base64')
  const signed = Buffer.concat([Buffer.from([1]), sign(null, msg, kp.privateKey), msg]).toString('base64')
  return { address: b58(pub), unsigned, signed }
}

function providers(sim) {
  return {
    token: async (mint) => ({ mint, name: 'Test', symbol: 'TST', decimals: 6, priceUsd: M.tok, volume24hUsd: 50000, liquidityUsd: 200000, coinId: null, fetchedAt: NOW }),
    topPool: async () => ({ top: { address: '58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2', name: 'TST / SOL', reserveUsd: 200000, volume24hUsd: 50000 }, count: 3, pools: [] }),
    poolDaily: async () => M.ohlcv,
    coinDaily: async (id) => M.series[id],
    perpTickers: async () => [], perpsCustodies: async () => ({ SOL: true, BTC: true, ETH: true }), directPerps: async () => [],
    quote: async (mint, atomic, taker) => {
      const mark = (Number(atomic) / 1e6) * M.tok
      const out = mark * (1 - Math.min(0.9, mark / sim.impact))
      const id = taker ? `req-${++sim.seq}` : null
      if (taker) sim.quotes.set(id, { atomic, out: Math.floor(out * 1e6), minOut: Math.floor(out * sim.minOutShare * 1e6), taker })
      return { outAtomic: String(Math.floor(out * 1e6)), minOutAtomic: String(Math.floor(out * sim.minOutShare * 1e6)), router: 'sim', transaction: taker ? sim.walletsByAddr.get(taker)?.unsigned ?? null : null, requestId: id, fetchedAt: NOW }
    },
    execute: async (requestId) => {
      sim.executes.push(requestId)
      const sig = b58(Buffer.from(Array.from({ length: 64 }, () => 1 + Math.floor(Math.random() * 255))))
      sim.sigs.set(sig, requestId)
      return { status: 'Success', signature: sig }
    },
    transaction: async (sig) => {
      const q = sim.quotes.get(sim.sigs.get(sig))
      if (!q || Math.random() < 0.3) return null // sometimes not yet visible
      // On-chain minimum is enforced by the swap program: proceeds land between minOut and the quote.
      const got = q.minOut + Math.floor(Math.random() * (q.out - q.minOut + 1))
      return { slot: 1, meta: { err: null,
        preTokenBalances: [{ owner: q.taker, mint: MINT, uiTokenAmount: { amount: '50000000000000' } }, { owner: q.taker, mint: USDC, uiTokenAmount: { amount: '0' } }],
        postTokenBalances: [{ owner: q.taker, mint: MINT, uiTokenAmount: { amount: String(50000000000000n - BigInt(q.atomic)) } }, { owner: q.taker, mint: USDC, uiTokenAmount: { amount: String(got) } }] } }
    },
    holdings: async () => [{ mint: MINT, atomic: '50000000000000', decimals: 6 }],
  }
}

async function boot(sim, file, clock) {
  const s = createApp({ p: providers(sim), env: { LIVE_EXECUTION: '1', ORDER_SECRET: 'fuzz-secret', STATE_FILE: file, TRUST_PROXY: '1' }, clock, webDir: '/nonexistent', serviceOptions: { settleWaitMs: 0, settlePollMs: 1 } })
  await new Promise((r) => s.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${s.address().port}`
  const call = async (path, b, i = 0) => {
    const r = await fetch(base + path, { method: 'POST', body: JSON.stringify(b), headers: { 'x-forwarded-for': `10.9.${(i >> 8) & 255}.${i & 255}` } })
    return [r.status, await r.json()]
  }
  return { s, call }
}

const pick = (r, xs) => xs[Math.floor(r() * xs.length)]
const SEQUENCES = Number(process.argv[2] || 300), STEPS = Number(process.argv[3] || 40)
const totals = { sequences: 0, steps: 0, executed: 0, refused: {}, violations: [] }
for (let seq = 1; seq <= SEQUENCES; seq++) {
  const r = rng(1000 + seq)
  const file = join(mkdtempSync(join(tmpdir(), 'usfuzz-')), 'state.jsonl')
  let t = NOW
  const clock = () => t
  const me = wallet(), other = wallet()
  const sim = { impact: 400000, minOutShare: 0.99, seq: 0, quotes: new Map(), sigs: new Map(), executes: [], walletsByAddr: new Map([[me.address, me], [other.address, other]]) }
  let app = await boot(sim, file, clock)
  let auth = null, ord = null, ip = 0
  const okExecByApproval = new Map()
  const note = (code) => (totals.refused[code] = (totals.refused[code] || 0) + 1)
  // A NEW spend must never take a plan past its budget. (A user may explicitly lower a budget below what was
  // already spent; that alone is not a violation, but nothing more may be spent after it.)
  let prev = { start: null, cost: 0 }
  const check = (label) => {
    const st = store(file, clock)
    const key = `${me.address}:${MINT}`
    const plan = st.plan(key)
    if (!plan) { prev = { start: null, cost: 0 }; return }
    const spent = st.spent(key, plan.start).cost
    const grew = plan.start === prev.start ? spent > prev.cost + 1e-9 : spent > 1e-9
    if (grew && spent + plan.otherCostUsd > plan.budget + 1e-6)
      totals.violations.push(`seq ${seq} ${label}: spend rose to $${spent.toFixed(2)} (+ other $${plan.otherCostUsd.toFixed(2)}) over budget $${plan.budget.toFixed(2)}`)
    totals.maxBudgetUse = Math.max(totals.maxBudgetUse || 0, (spent + plan.otherCostUsd) / plan.budget)
    prev = { start: plan.start, cost: spent }
  }
  try {
    for (let step = 0; step < STEPS; step++) {
      totals.steps++
      const action = pick(r, ['analyze', 'analyze', 'order', 'order', 'execute', 'execute', 'double', 'replay', 'time', 'shock', 'restart', 'tamper', 'wrongwallet', 'race', 'race'])
      if (action === 'analyze') {
        const budget = pick(r, [undefined, undefined, 50 + Math.floor(r() * 400), 100000])
        const body = { mint: MINT, usd: pick(r, [2000, 5000, 10000, 20000]), wallet: me.address, mandateConfirmed: true, maxExitSlippagePct: pick(r, [5, 10, 25]) }
        if (budget !== undefined) body.maxTotalCostUsd = budget
        if (r() < 0.15) body.replaceBudgetPlan = true
        const [, a] = await app.call('/api/analyze', body, ip++)
        auth = a?.authorization?.allowed ? a.authorization.token : null
      } else if (action === 'order' && auth) {
        const [, o] = await app.call('/api/slice/order', { authorization: auth, taker: me.address }, ip++)
        if (o.error) note(o.error); else ord = { ...o, auth }
      } else if ((action === 'execute' || action === 'replay') && ord) {
        const [st, e] = await app.call('/api/slice/execute', { requestId: ord.requestId, signedTransaction: me.signed }, ip++)
        if (st === 200) { totals.executed++; okExecByApproval.set(ord.auth, (okExecByApproval.get(ord.auth) || 0) + 1) } else note(e.error)
        if (action === 'execute') ord = null // the user moves on; "replay" keeps it to try again
      } else if (action === 'double' && ord) {
        const both = await Promise.all([0, 1].map(() => app.call('/api/slice/execute', { requestId: ord.requestId, signedTransaction: me.signed }, ip++)))
        for (const [st, e] of both) if (st === 200) { totals.executed++; okExecByApproval.set(ord.auth, (okExecByApproval.get(ord.auth) || 0) + 1) } else note(e.error)
      } else if (action === 'tamper' && auth) {
        const bad = auth.slice(0, -3) + (auth.slice(-3) === 'AAA' ? 'BBB' : 'AAA')
        const [st, o] = await app.call('/api/slice/order', { authorization: bad, taker: me.address }, ip++)
        if (st === 200) totals.violations.push(`seq ${seq}: tampered approval accepted`); else note(o.error)
      } else if (action === 'wrongwallet' && auth) {
        const [st, o] = await app.call('/api/slice/order', { authorization: auth, taker: other.address }, ip++)
        if (st === 200) totals.violations.push(`seq ${seq}: approval used by another wallet`); else note(o.error)
        if (ord) {
          const [st2, e] = await app.call('/api/slice/execute', { requestId: ord.requestId, signedTransaction: other.signed }, ip++)
          if (st2 === 200) totals.violations.push(`seq ${seq}: order executed with another wallet's signature`); else note(e.error)
        }
      } else if (action === 'race') {
        // Two separate approvals and orders under one tight budget, executed at the same instant.
        const budget = 60 + Math.floor(r() * 120)
        const pair = []
        for (let k = 0; k < 2; k++) {
          const [, a] = await app.call('/api/analyze', { mint: MINT, usd: 5000, wallet: me.address, mandateConfirmed: true, maxTotalCostUsd: budget, replaceBudgetPlan: k === 0 && r() < 0.5 }, ip++)
          if (!a?.authorization?.allowed) continue
          const [, o] = await app.call('/api/slice/order', { authorization: a.authorization.token, taker: me.address }, ip++)
          if (!o.error) pair.push({ ...o, auth: a.authorization.token })
          else note(o.error)
        }
        const res = await Promise.all(pair.map((o) => app.call('/api/slice/execute', { requestId: o.requestId, signedTransaction: me.signed }, ip++)))
        res.forEach(([st, e], k) => { if (st === 200) { totals.executed++; totals.raceExecuted = (totals.raceExecuted || 0) + 1; okExecByApproval.set(pair[k].auth, (okExecByApproval.get(pair[k].auth) || 0) + 1) } else note(e.error) })
      } else if (action === 'time') {
        t += pick(r, [30_000, 3 * 60_000, 20 * 60_000, 2 * DAY * 1000, 31 * DAY * 1000])
      } else if (action === 'shock') {
        sim.impact = pick(r, [400000, 200000, 80000, 1000000])
        sim.minOutShare = pick(r, [0.99, 0.97, 0.9])
      } else if (action === 'restart') {
        app.s.close()
        app = await boot(sim, file, clock)
        ord = null // pending orders are in memory and die with the process
      }
      check(action)
    }
  } finally {
    app.s.close()
  }
  for (const [a, n] of okExecByApproval) if (n > 1) totals.violations.push(`seq ${seq}: one approval executed ${n} times`)
  if (sim.executes.length !== [...okExecByApproval.values()].reduce((x, y) => x + y, 0)) totals.violations.push(`seq ${seq}: swaps sent (${sim.executes.length}) differ from successful executions`)
  totals.sequences++
}
console.log(JSON.stringify(totals, null, 1))
process.exit(totals.violations.length ? 1 : 0)
