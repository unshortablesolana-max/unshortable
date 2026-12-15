// Offline check of an UNSHORTABLE evidence file:
//   hash        are the inputs and outputs exactly what was hashed?
//   reproduced  do the raw inputs give the same decisions when re-run?
//   signature   was it signed by the server key you expect? (get it from the live app's /api/config, evidenceKey)
// The hash and re-run prove integrity and reproducibility. Only the signature ties the file to a server; neither
// proves on their own that CoinGecko or Jupiter returned those inputs.
// Run: npm run verify-evidence -- path/to/evidence.json [--key <hex public key>]
import { readFileSync } from 'node:fs'
import { createPublicKey, verify } from 'node:crypto'
import { verifyEvidence } from '../src/engine.mjs'

const args = process.argv.slice(2)
const file = args.find((a) => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--key')
const key = args.includes('--key') ? args[args.indexOf('--key') + 1] : null
if (!file) {
  console.error('Usage: npm run verify-evidence -- <evidence.json> [--key <hex>]')
  process.exit(2)
}
const ev = JSON.parse(readFileSync(file, 'utf8'))
const v = verifyEvidence(ev)
let sigOk = false
try {
  const pk = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(ev.signer, 'hex')]), format: 'der', type: 'spki' })
  sigOk = verify(null, Buffer.from(ev.sha256, 'hex'), pk, Buffer.from(ev.signature, 'base64'))
} catch {
  sigOk = false
}
if (ev.inputs?.simulation) console.log('SYNTHETIC SIMULATION • NO LIVE QUOTES OR ORDERS')
console.log(`Evidence ${v.sha256}`)
console.log(`  version     ${v.version}, generated ${new Date(v.generatedAt).toISOString()}`)
console.log(`  hash        ${v.hashValid ? 'intact' : 'DOES NOT MATCH'}`)
console.log(`  reproduced  ${v.reproduced ? 'yes: the raw inputs give the same decisions' : 'NO'}`)
for (const d of v.differences) console.log(`    differs: ${d}`)
console.log(`  signature   ${!ev.signature ? 'none' : !sigOk ? 'INVALID' : key ? (key === ev.signer ? 'valid, from the expected server key' : 'valid, but from a DIFFERENT key than expected') : `valid for key ${ev.signer} (pass --key to check it is the server you expect)`}`)
process.exitCode = v.hashValid && v.reproduced && (!(ev.signature || ev.signer) || sigOk) && (!key || (sigOk && key === ev.signer)) ? 0 : 1
