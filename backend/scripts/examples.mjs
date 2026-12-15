import {compute, verifyEvidence} from '../src/engine.mjs'
import {service} from '../src/service.mjs'
import {DAY} from '../src/analytics.mjs'
import {readFileSync,writeFileSync} from 'node:fs'
import assert from 'node:assert/strict'

const MINT = '7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr'
const NOW = Date.UTC(2026,11,11,12)
function rng(seed) {
  let s = seed >>> 0
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296)
}
const normal = (r) => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r())

// Synthetic market: token = 1.4 x SOL + noise; others independent noise. $50k traded per day.
function market(broken, days = 200) {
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
    tok *= Math.exp((broken && i < 14 ? -1 : 1.4) * sol + 0.03 * normal(r))
    for (const k of Object.keys(px)) series[k].push([t * 1000 + 30000, px[k]])
    ohlcv.unshift([t - DAY, tok, tok, tok, tok, 50000])
  }
  return { series, ohlcv, tokPrice: tok }
}
const cases=[]
for(const allowSelling of [true,false]) for(const broken of [false,true]){
const m=market(broken)
const p={
    token: async (mint) => {
      if (mint !== MINT) throw Object.assign(new Error('Not covered'), { code: 'NOT_COVERED', status: 422 })
      return { mint, name: 'Test', symbol: 'TST', decimals: 6, priceUsd: m.tokPrice, volume24hUsd: 50000, liquidityUsd: 200000, coinId: null, fetchedAt: NOW }
    },
    topPool: async () => ({ top: { address: '58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2', name: 'TST / SOL', reserveUsd: 200000, volume24hUsd: 50000 }, count: 3, pools: [] }),
    poolDaily: async () => m.ohlcv,
    coinDaily: async (id) => m.series[id],
    directPerps: async () => [],
    perpTickers:async()=>[],perpsCustodies:async()=>({SOL:true,BTC:true,ETH:true}),
    quote:async(_,atomic)=>{
      const mark=Number(atomic)/1e6*m.tokPrice
      return {outAtomic:String(Math.floor(mark*(1-mark/400000)*1e6)),router:'simulation',fetchedAt:NOW}
    }
}
if(process.argv.includes("--test-server")){
  const {createApp}=await import("../src/server.mjs")
  createApp({p,clock:()=>NOW,env:{}}).listen(8791,"127.0.0.1")
  await new Promise(()=>{})
}
const a=await service(p,()=>NOW).analyze({allowSelling,mint:MINT,usd:100000,carryPctYear:12,maxExitSlippagePct:8,mandateConfirmed:true})
console.log(a.best,a.options.map(x=>[x.id,x.state,x.recommended,x.reasons]))
assert.equal(a.options.find(x=>x.id==="hedge").state,broken?"rejected":"verified")
assert.equal(a.options.find(x=>x.recommended)?.id,allowSelling?"sell_slow":broken?undefined:"hedge")
const {best,options,ticket,position,params,exit,hedges,mandate,replay,token}=a
const h=hedges.find(x=>x.symbol===best.symbol)
// Recompute with the simulation label inside the hash. Never ship a server signature for a fixture.
const evidence=compute({...a.evidence.inputs, simulation:'SYNTHETIC TST • NO LIVE QUOTES OR ORDERS'}).evidence
assert.deepEqual(evidence.outputs,a.evidence.outputs)
assert.ok(verifyEvidence(evidence).reproduced)
cases.push({evidence,generatedAt:NOW,best,options,ticket,position,params,hedges:[{symbol:h.symbol,grade:h.grade,decay:h.decay,walkForward:{timeline:h.walkForward.timeline,rolling:h.walkForward.rolling}}],mandate,replay,token})
}
const path = new URL('../../web/src/examples.json', import.meta.url)
const generated = JSON.stringify(cases)
if (process.argv.includes('--check')) {
  assert.ok(readFileSync(path, 'utf8') === generated,
    'Saved examples differ from the current engine. Reproduce on the CI Node version and review any changes before regenerating.')
  console.log('PASS: all four saved examples match exactly')
} else {
  writeFileSync(path, generated)
}
