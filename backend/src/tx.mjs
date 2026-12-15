// Strict Solana wire-format checks for the one transaction UNSHORTABLE asks a wallet to sign (a Jupiter sell slice).
// The whole message is parsed (header, keys, blockhash, instructions, address-table lookups) and must be consumed
// exactly; anything unexpected is refused rather than guessed at.
import { createPublicKey, verify } from 'node:crypto'
import { decode58, Fault } from './core.mjs'

const bad = (why) => new Fault('BAD_TX', `Malformed transaction (${why})`)
function compact(b, o) {
  let v = 0,
    s = 0,
    i = o
  for (;;) {
    if (i >= b.length) throw bad('truncated length')
    const x = b[i++]
    v |= (x & 0x7f) << s
    if (!(x & 0x80)) break
    s += 7
    if (s > 14) throw bad('length too long')
  }
  return [v, i]
}
function take(b, o, n, what) {
  if (o + n > b.length) throw bad(`truncated ${what}`)
  return [b.subarray(o, o + n), o + n]
}

export function parseMessage(message) {
  let o = 0,
    version = 'legacy'
  if (message[0] & 0x80) {
    version = message[0] & 0x7f
    if (version !== 0) throw bad(`unsupported version ${version}`)
    o = 1
  }
  let header
  ;[header, o] = take(message, o, 3, 'header')
  const [required, readonlySigned, readonlyUnsigned] = header
  let nk
  ;[nk, o] = compact(message, o)
  if (nk < 1 || nk > 256) throw bad('account count')
  const keys = []
  for (let i = 0; i < nk; i++) {
    let k
    ;[k, o] = take(message, o, 32, 'account key')
    keys.push(k)
  }
  if (required < 1 || required > nk) throw bad('signer count')
  if (readonlySigned >= required) throw bad('fee payer must be writable')
  if (readonlyUnsigned > nk - required) throw bad('readonly count')
  ;[, o] = take(message, o, 32, 'blockhash')
  let ni
  ;[ni, o] = compact(message, o)
  const instructions = []
  for (let i = 0; i < ni; i++) {
    const program = message[o++]
    let na, accounts, nd, data
    ;[na, o] = compact(message, o)
    ;[accounts, o] = take(message, o, na, 'instruction accounts')
    ;[nd, o] = compact(message, o)
    ;[data, o] = take(message, o, nd, 'instruction data')
    instructions.push({ program, accounts: [...accounts], dataLength: data.length })
  }
  let loaded = 0
  if (version === 0) {
    let nl
    ;[nl, o] = compact(message, o)
    for (let i = 0; i < nl; i++) {
      let w, r
      ;[, o] = take(message, o, 32, 'lookup table')
      ;[w, o] = compact(message, o)
      ;[, o] = take(message, o, w, 'writable indexes')
      ;[r, o] = compact(message, o)
      ;[, o] = take(message, o, r, 'readonly indexes')
      loaded += w + r
    }
  }
  if (o !== message.length) throw bad('trailing bytes')
  const total = nk + loaded
  for (const ins of instructions) {
    if (ins.program === undefined || ins.program >= nk) throw bad('program index')
    if (ins.accounts.some((a) => a >= total)) throw bad('account index')
  }
  return { version, required, keys, instructions }
}

export function split(b64) {
  const b = Buffer.from(String(b64 || ''), 'base64')
  if (b.length < 66 || b.length > 1232) throw bad('size')
  const [n, o] = compact(b, 0)
  const start = o + 64 * n
  if (n < 1 || start >= b.length) throw bad('signatures')
  const sigs = []
  for (let i = 0; i < n; i++) sigs.push(b.subarray(o + 64 * i, o + 64 * (i + 1)))
  const message = b.subarray(start)
  const parsed = parseMessage(message)
  if (parsed.required !== n) throw bad('signature count does not match the header')
  return { sigs, message, ...parsed }
}

// The signed transaction must carry the exact message Jupiter built, and the connected wallet must be one of its
// required signers with a valid Ed25519 signature. Other required signatures (e.g. a gasless fee payer) may still be
// empty: Jupiter adds them on execute.
export function checkSigned(original, signed, taker) {
  const a = split(original),
    b = split(signed)
  if (!a.message.equals(b.message)) throw new Fault('TX_CHANGED', 'Wallet returned a different transaction')
  const pk = decode58(taker),
    i = b.keys.findIndex((k) => k.equals(pk))
  if (i < 0 || i >= b.required) throw new Fault('NOT_SIGNER', 'The connected wallet is not a signer of this transaction')
  if (b.sigs[i].every((x) => x === 0)) throw new Fault('NOT_SIGNED', 'Transaction is not signed by the connected wallet')
  const key = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), pk]), format: 'der', type: 'spki' })
  if (!verify(null, b.message, key, b.sigs[i])) throw new Fault('BAD_SIGNATURE', 'Signature does not match the connected wallet')
}
