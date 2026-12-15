// Mandate-parser fuzz: generated plain-English mandates. A risk instruction the engine cannot enforce must never be
// silently dropped: it has to block approval (critical) until the user resolves it.
import { parseMandate, mandateIssues } from '../src/mandate.mjs'
function rng(seed) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296) }
const r = rng(7), pick = (xs) => xs[Math.floor(r() * xs.length)]
const num = () => pick(['8', 'eight', '12', 'twelve', '20', 'twenty', '5.5', '30', 'thirty'])
const supported = [
  () => `Protect $${pick(['50k', '100k', '250,000'])} of POPCAT for ${pick(['30', 'thirty', '14'])} days`,
  () => `never pay more than ${num()}% to exit`,
  () => `max $${pick(['60k', '20,000', '5000'])} collateral`,
  () => `keep total cost under $${pick(['1,300', '900', '2k'])}`,
  () => `don't sell any tokens`, () => `without selling my tokens`, () => `no hedging`,
]
const unenforceable = [
  () => `stop-loss at ${num()}%`, () => `take profit at ${num()}%`, () => `trailing stop ${num()}%`,
  () => `sell if the price drops below $${pick(['0.20', '1'])}`, () => `maximum drawdown of ${num()} percent`,
  () => `close everything if SOL falls ${num()}%`, () => `buy back when it dips`, () => `liquidate half if volume dries up`,
  () => `limit losses to ${num()}%`, () => `exit if funding goes negative`, () => `close the position when SOL drops ${num()}%`, () => `unwind if it crashes`, () => `sell half once BTC hits 120k`,
]
const join = (parts) => parts.join(pick([', ', '. ', ' and ', '; ']))
const N = 5000
let unenforceableCases = 0, silentlyDropped = 0, supportedOnly = 0, blockedSupported = 0
const drops = []
for (let i = 0; i < N; i++) {
  const n = 1 + Math.floor(r() * 3)
  const pool = [...supported].sort(() => r() - 0.5); const parts = pool.slice(0, n).map((f) => f())
  const bad = r() < 0.5
  if (bad) parts.splice(Math.floor(r() * (parts.length + 1)), 0, pick(unenforceable)())
  const text = join(parts)
  const parsed = parseMandate(text)
  const issues = mandateIssues(parsed, { confirmed: true })
  if (bad) {
    unenforceableCases++
    if (parsed.critical.length === 0) { silentlyDropped++; if (drops.length < 8) drops.push(text) }
  } else {
    supportedOnly++
    if (parsed.critical.length) blockedSupported++
  }
}
console.log(JSON.stringify({ mandates: N, withUnenforceableInstruction: unenforceableCases, silentlyDropped, supportedOnly, supportedWronglyBlocked: blockedSupported, examplesDropped: drops }, null, 1))
