import test from 'node:test'
import assert from 'node:assert/strict'
import { USDC } from '../src/core.mjs'
import { createApp } from '../src/server.mjs'
import { providers } from '../src/providers.mjs'
import { quoteQueue, quotePolicy } from '../src/quote-policy.mjs'

const mint='7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr'
const env={PAPER_QUOTE_PROVIDER:'jupiter',SWAP_PROVIDER:'orca',SOLANA_NETWORK:'devnet',SOLANA_RPC_URL:'https://api.devnet.solana.com',LIVE_EXECUTION:'0'}
const result={inputMint:mint,outputMint:USDC,inAmount:'10000',outAmount:'200',otherAmountThreshold:'195',swapMode:'ExactIn'}
const reply=(extra={})=>Response.json({...result,...extra})

test('Public container profile keeps a stale Orca override off the mainnet paper desk',async t=>{
  const server=createApp({env:{...env,COINGECKO_API_KEY:'cg-test-value'}})
  await new Promise(r=>server.listen(0,'127.0.0.1',r))
  t.after(()=>server.close())
  const cfg=await (await fetch('http://127.0.0.1:'+server.address().port+'/api/config')).json()
  assert.deepEqual(cfg.swap,{provider:'jupiter',network:'mainnet'})
  assert.equal(cfg.marketConfigured,true)
  assert.equal(cfg.paperQuoteProfile,true)
  assert.equal(cfg.liveExecution,false)
  assert(!JSON.stringify(cfg).includes('cg-test-value'))
  assert.equal(quotePolicy(env).rpc,'https://api.mainnet-beta.solana.com')
})
test('No accidental rerouting for an explicitly native or live Orca deployment',()=>{
  assert.equal(providers({...env,PAPER_QUOTE_PROVIDER:'native'}).swap.provider,'orca')
  for (const live of ['true','1']) assert.equal(providers({...env,LIVE_EXECUTION:live}).swap.provider,'orca')
  assert.equal(quotePolicy({SWAP_PROVIDER:'orca'}).ready,false)
})
test('Keyless reads have no API key, taker or wallet and identical concurrent reads share one request',async()=>{
  let calls=0
  const p=providers(env,async (url,opts)=>{
    calls++
    assert.equal(new URL(url).origin,'https://api.jup.ag')
    assert.equal(new URL(url).searchParams.has('taker'),false)
    assert.deepEqual(opts.headers,{})
    return reply()
  })
  const results=await Promise.all([p.quote(mint,'10000'),p.quote(mint,'10000')])
  assert.equal(results[1].minOutAtomic,'195')
  assert.equal(calls,1)
})
test('A paper profile cannot request a transaction or submit a signed payload even with a key',async()=>{
  let network=0
  const p=providers({...env,JUPITER_API_KEY:'example'},async()=>{network++;return reply()})
  await assert.rejects(p.quote(mint,'10000',mint),{code:'PAPER_ONLY'})
  await assert.rejects(p.execute('id','payload'),{code:'PAPER_ONLY'})
  assert.equal(network,0)
})
test('Reject wrong mint, input, exact-out swaps, zero output and unusable minimums',async()=>{
  for(const extra of [{inputMint:USDC},{outputMint:mint},{swapMode:'ExactOut'},{inAmount:'123'},{outAmount:'0'},{outAmount:'18446744073709551616'},{otherAmountThreshold:null},{otherAmountThreshold:'201'},{otherAmountThreshold:'0'}]){
    const p=providers(env,async()=>reply(extra))
    await assert.rejects(p.quote(mint,'10000'),{code:'QUOTE_INVALID'})
  }
})
test('Auth failures and rate limits are explicit and do not leak key material or retry',async()=>{
  for (const [status,code] of [[401,'QUOTE_AUTH'],[403,'QUOTE_AUTH'],[429,'QUOTE_RATE'],[502,'QUOTE_UPSTREAM']]){
    let calls=0
    const p=providers({...env,JUPITER_API_KEY:' example-key '},async(_,o)=>{
      assert.equal(o.headers['x-api-key'],'example-key');calls++
      return new Response('example-key',{status})
    })
    await assert.rejects(p.quote(mint,'10000'),e=>e.code===code&&!e.message.includes('example-key'))
    assert.equal(calls,1)
  }
})
test('Paper queue paces distinct sizes, drops completed reads and bounds waits',async()=>{
  const times=[], run=quoteQueue(2100,()=>0,async ms=>times.push(ms))
  await Promise.all([1,2,3,4].map(i=>run(i,()=>i)))
  assert.deepEqual(times,[2100,4200,6300])
  assert.equal(await run(1,()=>9),9)
  await run(5,()=>1); await run(6,()=>1)
  assert.throws(()=>run(7,()=>1),{code:'QUOTE_BUSY'})
})
