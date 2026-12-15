// Hedge-selection simulation through the real analysis service. Synthetic markets only.
import { service } from '../src/service.mjs'
import { DAY } from '../src/analytics.mjs'
const MINT = '7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr'
const NOW = Date.UTC(2026, 11, 11, 12)
function rng(seed) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296) }
const normal = (r) => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r())
const IDS = ['solana', 'bitcoin', 'ethereum', 'jupiter-exchange-solana', 'dogwifcoin', 'bonk']
// kind: 'none' (token independent), 'tracks' (beta*SOL + noise), 'breaks' (tracks, then last 14 days reverse)
function market(seed, kind, noise) {
  const r = rng(seed), today = Math.floor(NOW / 1000 / DAY) * DAY
  const series = Object.fromEntries(IDS.map((k) => [k, []])), ohlcv = []
  const px = { solana: 150, bitcoin: 90000, ethereum: 3000, 'jupiter-exchange-solana': 0.5, dogwifcoin: 1, bonk: 0.00002 }
  let tok = 0.2
  for (let i = 200; i >= 0; i--) {
    const t = today - i * DAY, sol = 0.04 * normal(r)
    for (const k of IDS) px[k] *= Math.exp(k === 'solana' ? sol : 0.035 * normal(r))
    const beta = kind === 'none' ? 0 : kind === 'breaks' && i < 14 ? -1 : 1.4
    tok *= Math.exp(beta * sol + noise * normal(r))
    for (const k of IDS) series[k].push([t * 1000 + 30000, px[k]])
    ohlcv.unshift([t - DAY, tok, tok, tok, tok, 50000])
  }
  return { series, ohlcv, tok }
}
function providers(m) {
  return {
    token: async (mint) => ({ mint, name: 'Test', symbol: 'TST', decimals: 6, priceUsd: m.tok, volume24hUsd: 50000, liquidityUsd: 200000, coinId: null, fetchedAt: NOW }),
    topPool: async () => ({ top: { address: '58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2', name: 'TST / SOL', reserveUsd: 200000, volume24hUsd: 50000 }, count: 3, pools: [] }),
    poolDaily: async () => m.ohlcv, coinDaily: async (id) => m.series[id],
    directPerps: async () => [], perpTickers: async () => [], perpsCustodies: async () => ({ SOL: true, BTC: true, ETH: true }),
    quote: async (_, atomic) => { const mark = (Number(atomic) / 1e6) * m.tok; return { outAtomic: String(Math.floor(mark * (1 - mark / 400000) * 1e6)), router: 'sim', fetchedAt: NOW } },
  }
}
const N = Number(process.argv[2] || 200)
const out = {}
for (const [kind, noise] of [['none', 0.05], ['tracks', 0.03], ['tracks', 0.06], ['breaks', 0.03]]) {
  const tally = { runs: 0, hedgePassed: 0, hedgeRecommended: 0, wrongInstrument: 0, rejectedReasons: {} }
  for (let s = 1; s <= N; s++) {
    const m = market(s * 7919 + noise * 1000, kind, noise)
    const a = await service(providers(m), () => NOW).analyze({ allowSelling: false, mint: MINT, usd: 100000, carryPctYear: 12, maxExitSlippagePct: 8, mandateConfirmed: true })
    const hedge = a.options.find((o) => o.id === 'hedge')
    tally.runs++
    if (hedge?.state === 'verified') { tally.hedgePassed++; if (a.best?.symbol !== 'SOL') tally.wrongInstrument++ }
    if (hedge?.recommended) tally.hedgeRecommended++
    if (hedge && hedge.state !== 'verified') for (const r of hedge.reasons) { const k = r.split(':')[0].slice(0, 70); tally.rejectedReasons[k] = (tally.rejectedReasons[k] || 0) + 1 }
  }
  out[`${kind} (noise ${noise})`] = tally
}
console.log(JSON.stringify(out, null, 1))
