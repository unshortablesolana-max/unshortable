// Shared helpers: errors, validation, base58, decimal amounts. No I/O.
export const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
export const USDT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB'
export const SOL = 'So11111111111111111111111111111111111111112'
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'

export class Fault extends Error {
  constructor(code, message, status = 400) {
    super(message)
    this.code = code
    this.status = status
  }
}
export function must(ok, code, message, status = 400) {
  if (!ok) throw new Fault(code, message, status)
}

export function decode58(s) {
  if (typeof s !== 'string' || !s.length || s.length > 100) throw new Fault('BAD_ADDRESS', 'Invalid Solana address')
  let n = 0n
  for (const c of s) {
    const i = ALPHABET.indexOf(c)
    if (i < 0) throw new Fault('BAD_ADDRESS', 'Invalid Solana address')
    n = n * 58n + BigInt(i)
  }
  let h = n.toString(16)
  if (h.length % 2) h = '0' + h
  return Buffer.concat([Buffer.alloc(s.match(/^1*/)[0].length), n === 0n ? Buffer.alloc(0) : Buffer.from(h, 'hex')])
}
export function address(s) {
  must(decode58(s).length === 32, 'BAD_ADDRESS', 'Invalid Solana address')
  return s
}

// "1234.5678" with `decimals` -> atomic integer string, without floating point.
export function toAtomic(ui, decimals) {
  must(typeof ui === 'string' && /^\d{1,24}(\.\d{1,18})?$/.test(ui.trim()), 'BAD_AMOUNT', 'Enter a positive amount')
  const [w, f = ''] = ui.trim().split('.')
  const frac = (f + '0'.repeat(decimals)).slice(0, decimals)
  const v = BigInt(w + frac)
  must(v > 0n, 'BAD_AMOUNT', 'Enter a positive amount')
  must(v <= 18446744073709551615n, 'BAD_AMOUNT', 'Amount too large')
  return v.toString()
}
export function fromAtomic(atomic, decimals) {
  const s = BigInt(atomic).toString().padStart(decimals + 1, '0')
  return Number(s.slice(0, s.length - decimals) + '.' + s.slice(s.length - decimals))
}
export function num(v) {
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : null
}
