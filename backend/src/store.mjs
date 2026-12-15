// Idempotency records for real execution: consumed approval nonces and executed orders.
// Kept in memory and, when STATE_FILE is set, in an append-only JSON-lines file that is written BEFORE a swap is
// sent. A consumed approval therefore stays consumed across restarts. The file belongs to one server process: run a
// single instance while live execution is on (the server refuses to enable it without a state file).
import { appendFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

export function store(file, now = () => Date.now()) {
  const used = new Map() // approval nonce -> approval expiry (ms)
  const executed = new Map() // signature -> order record
  // Strategy-level cost budget, per wallet + token: the plan (original budget, window) and every sale's cost in it.
  const plans = new Map() // key -> { budget, otherCostUsd, slices, start, end }
  const spends = new Map() // id -> { key, cost, at, end }
  if (file && existsSync(file)) {
    const t = now()
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue
      try {
        const r = JSON.parse(line)
        if (r.k === 'used' && r.exp >= t) used.set(r.nonce, r.exp)
        if (r.k === 'exec' && r.o?.expires >= t) executed.set(r.sig, r.o)
        if (r.k === 'plan' && r.p?.end >= t) plans.set(r.key, r.p)
        if (r.k === 'spend' && r.end >= t) spends.set(r.id, { key: r.key, cost: r.cost, at: r.at, end: r.end })
      } catch {
        /* a torn last line from a crash is ignored */
      }
    }
  }
  const write = (rec) => {
    if (!file) return
    mkdirSync(dirname(file), { recursive: true })
    appendFileSync(file, JSON.stringify(rec) + '\n')
  }
  const prune = () => {
    const t = now()
    for (const [k, v] of used) if (v < t) used.delete(k)
    for (const [k, v] of executed) if (v.expires < t) executed.delete(k)
    for (const [k, v] of plans) if (v.end < t) plans.delete(k)
    for (const [k, v] of spends) if (v.end < t) spends.delete(k)
  }
  return {
    durable: !!file,
    isUsed: (nonce) => used.has(nonce),
    // Check-and-set with no await in between (atomic within the process), persisted before returning.
    consume(nonce, exp) {
      prune()
      if (used.has(nonce)) return false
      used.set(nonce, exp)
      write({ k: 'used', nonce, exp, at: now() })
      return true
    },
    recordExecution(signature, o) {
      executed.set(signature, o)
      write({ k: 'exec', sig: signature, o })
    },
    execution: (signature) => executed.get(signature),
    plan: (key) => {
      const p = plans.get(key)
      return p && p.end >= now() ? p : null
    },
    setPlan(key, p) {
      plans.set(key, p)
      write({ k: 'plan', key, p })
    },
    // Sales recorded against a plan since it started: total cost and count.
    spent(key, since) {
      let cost = 0,
        count = 0
      for (const v of spends.values())
        if (v.key === key && v.at >= since) {
          cost += v.cost
          count++
        }
      return { cost, count }
    },
    // Recorded before the swap is sent (worst case), then corrected to the settled cost.
    recordSpend(id, key, cost, at, end) {
      spends.set(id, { key, cost, at, end })
      write({ k: 'spend', id, key, cost, at, end })
    },
  }
}
