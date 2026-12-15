import assert from 'node:assert/strict'
const base = new URL(process.argv[2] || 'http://localhost:8787')
async function read(path) {
  const res = await fetch(new URL(path,base),{redirect:'error',signal:AbortSignal.timeout(30000)})
  assert.equal(res.status,200,path)
  return res
}
const health = await (await read('/api/health')).json()
assert.equal(health.version,'1.3.2')
assert.ok(health.ok)
const config = await (await read('/api/config')).json()
assert.equal(config.liveExecution,false,'Disable real orders for the demo')
const page = await (await read('/')).text()
const files = [...page.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)]
assert.ok(files.length>=2)
for(const [,file] of files) assert.match((await read(file)).headers.get('content-type'),/javascript|css/)
console.log('PASS',health.version,'web assets and paper mode.',config.marketConfigured?'Market configured. Run live validation.':'Simulation only. Check the server configuration.')
// Optional: read-only market analysis, local replay and server verification. No wallet, approval or order.
if(process.argv.includes('--case')){
  assert.equal(config.marketConfigured,true,'Check provider credentials and paper profile')
  assert.equal(config.swap?.provider,'jupiter','Expected Jupiter. Check the Render paper profile.')
  assert.equal(config.swap?.network,'mainnet','Exit quotes need mainnet pricing')
  const post=async(path,body)=>{
    const r=await fetch(new URL('/api/'+path,base),{method:'POST',redirect:'error',signal:AbortSignal.timeout(75000),headers:{'content-type':'application/json'},body:JSON.stringify(body)})
    const payload=await r.json()
    assert.equal(r.status,200,path+' failed: '+(payload.error||r.status))
    return payload
  }
  const mint='7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr'
  const a=await post('analyze',{mint,usd:25000,horizonDays:30,mandateConfirmed:false})
  assert.equal(a.token.mint,mint)
  assert.equal(a.token.symbol.toUpperCase(),'POPCAT','Use the real market server for --case')
  assert.equal(a.authorization.allowed,false)
  assert.equal(a.version,health.version)
  assert.equal(a.diagnostics.nonFinite.length,0)
  assert.deepEqual(a.exit.curve.map(q=>q.fraction),[.1,.25,.5,1])
  assert.ok(a.exit.curve.every(q=>!q.error && q.outUsd>0 && Number.isFinite(q.costUsd)),'Incomplete Jupiter quotes')
  if (a.exit.slow?.days>=2) assert.ok(a.exit.slow.sliceQuote?.outUsd>0,'Missing slice quote')
  console.table(a.exit.curve.map(q=>({percent:q.fraction*100,usdc:q.outUsd,cost:q.costUsd})))
  const ev=a.evidence
  assert.ok(!ev.inputs.simulation && ev.signer===config.evidenceKey)
  const {verifyEvidence}=await import('../backend/src/engine.mjs')
  const local=verifyEvidence(ev)
  assert.ok(local.hashValid && local.reproduced,'Local replay failed')
  const {verify,createPublicKey}=await import('node:crypto')
  const key=createPublicKey({key:Buffer.from('302a300506032b6570032100'+config.evidenceKey,'hex'),type:'spki',format:'der'})
  assert.ok(verify(null,Buffer.from(ev.sha256,'hex'),key,Buffer.from(ev.signature,'base64')),'Signature failed')
  const v=await post('evidence/verify',ev)
  assert.ok(v.hashValid && v.reproduced && v.signatureValid && v.signerIsThisServer)
  console.log('PASS POPCAT analysis, 4 exit quotes, local replay and signature',ev.sha256)
}
