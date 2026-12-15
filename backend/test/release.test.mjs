import test from 'node:test'
import assert from 'node:assert/strict'
import { createApp } from '../src/server.mjs'
import { verifyEvidence } from '../src/engine.mjs'
import { readFileSync } from 'node:fs'
const fixtures=JSON.parse(readFileSync(new URL('../../web/src/examples.json',import.meta.url)))
for(const [i,fixture] of fixtures.entries()) test('Simulated decision '+i+' reproduces and detects a changed cost',()=>{
 const e=structuredClone(fixture.evidence)
 assert.ok(e.inputs.simulation && !e.signature)
 const result=verifyEvidence(e)
 assert.ok(result.hashValid && result.reproduced)
 assert.equal(e.outputs.decisions.find(o=>o.recommended)?.id,['sell_slow','sell_slow','hedge',undefined][i])
 e.outputs.decisions[0].costUsd+=1
 const altered=verifyEvidence(e)
 assert.ok(!altered.hashValid && !altered.reproduced)
})
test('API readiness needs both credentials and malformed static requests leave health available',async t=>{
 const env={COINGECKO_API_KEY:'fixture'}
 const server=createApp({env})
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
 t.after(()=>server.close())
 const call=(path,opts)=>fetch('http://127.0.0.1:'+server.address().port+path,opts)
 assert.equal((await (await call('/api/config')).json()).marketConfigured,false)
 assert.equal((await call('/%xx')).status,400)
 assert.equal((await call('/assets/gone.js')).status,404)
 assert.equal((await call('/',{method:'POST'})).status,405)
 assert.equal((await call('/api/health')).status,200)
})
