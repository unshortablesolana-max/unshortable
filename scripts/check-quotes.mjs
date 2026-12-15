// Standalone proof for the read-only Jupiter adapter using a fresh public price snapshot.
// This does not verify the server's deployed quote configuration.
import { providers } from '../backend/src/providers.mjs'
import { verifyEvidence } from '../backend/src/engine.mjs'
import { verify, createPublicKey } from 'node:crypto'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
const base = new URL(process.argv[2] || 'https://unshortable.onrender.com')
const mint='7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr'
async function get(path, body) {
  const r=await fetch(new URL(path,base),{redirect:'error',signal:AbortSignal.timeout(75000),...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})})
  assert.ok(r.ok, path+' returned '+r.status)
  return r.json()
}
const cfg=await get('/api/config')
assert.equal(cfg.liveExecution,false)
const a=await get('/api/analyze',{mint,usd:25000}), ev=a.evidence
const k=createPublicKey({key:Buffer.from('302a300506032b6570032100'+cfg.evidenceKey,'hex'),type:'spki',format:'der'})
assert.ok(ev.signer===cfg.evidenceKey && verify(null,Buffer.from(ev.sha256,'hex'),k,Buffer.from(ev.signature,'base64')))
const v=verifyEvidence(ev)
assert.ok(v.hashValid && v.reproduced && !ev.inputs.simulation && ev.inputs.mint===mint && ev.inputs.request.usd===25000)
assert.ok(Math.abs(Date.now()-ev.inputs.now)<120000,'Stale snapshot')
const {curve,slice}=ev.inputs.quotes
assert.deepEqual(curve.map(q=>q.num/q.den),[.1,.25,.5,1])
const desk={server:base.origin,at:new Date(ev.inputs.now).toISOString(),hash:ev.sha256,swap:cfg.swap,quotes:curve.filter(q=>q.outUsd>0&&!q.error).length}
console.log('Hosted desk',desk)
const p=providers({PAPER_QUOTE_PROVIDER:'jupiter',LIVE_EXECUTION:'0',JUPITER_API_KEY:process.env.JUPITER_API_KEY})
const rows=await Promise.all([...curve,...(slice?[slice]:[])].map(async q=>{
  const r=await p.quote(mint,q.atomic)
  return {size:q.num?q.num/q.den:'slice',atomic:q.atomic,markUsd:q.markUsd,outUsdc:Number(r.outAtomic)/1e6,minUsdc:Number(r.minOutAtomic)/1e6,router:r.router,at:new Date(r.fetchedAt).toISOString()}
}))
console.table(rows)
console.log('PASS independent Jupiter quote adapter. This is separate from the hosted desk.')
if(process.env.QUOTE_REPORT)writeFileSync(process.env.QUOTE_REPORT,JSON.stringify({desk,mint,provider:'Jupiter mainnet, read-only',rows},null,2))
