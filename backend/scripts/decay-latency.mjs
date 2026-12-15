// How fast does the hedge-decay monitor notice a broken hedge, and how often does it cry wolf?
// Synthetic, seeded paths: 200 days, token beta 1.2 to the hedge, regime change at day 150. Data is revealed ONE DAY
// AT A TIME and the monitor is re-run from scratch on what is known that day, exactly as a live monitor would.
// Run: npm run decay-latency [-- paths]     Writes decay-latency.json. Synthetic: not evidence about real markets.
import { writeFileSync } from 'node:fs'
import { walkForward, decayStatus, DAY, quantile } from '../src/analytics.mjs'

const N = Number(process.argv[2] || 1000)
const BREAK = 150,
  DAYS = 200,
  WINDOW = 60,
  REBALANCE = 30,
  FIRST = WINDOW + 40, // first day the monitor has enough data
  T0 = 1_700_000_000 - (1_700_000_000 % DAY)
function rng(seed) {
  let s = seed >>> 0
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296)
}
const normal = (r) => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r())
const SCENARIOS = {
  stable: () => 1.2,
  collapse: (i) => (i < BREAK ? 1.2 : 0.3),
  reversal: (i) => (i < BREAK ? 1.2 : -0.5),
}
const out = { method: 'incremental: one day revealed at a time', paths: N, days: DAYS, breakDay: BREAK, window: WINDOW, rebalance: REBALANCE, scenarios: {} }
const started = Date.now()
for (const [name, beta] of Object.entries(SCENARIOS)) {
  const lat = { broken: [], flagged: [] }
  let falseBrokenDays = 0,
    falseWarnDays = 0,
    pathsWithFalseBroken = 0,
    preDays = 0,
    missed = 0
  for (let k = 0; k < N; k++) {
    const r = rng(1000 * k + name.length),
      t = [],
      y = [],
      x = []
    for (let i = 1; i <= DAYS; i++) {
      const rx = 0.04 * normal(r)
      t.push(T0 + i * DAY)
      x.push(rx)
      y.push(beta(i) * rx + 0.02 * normal(r))
    }
    let broken = null,
      flagged = null,
      fb = 0
    for (let d = FIRST; d <= DAYS; d++) {
      const status = decayStatus({ ...walkForward(t.slice(0, d), y.slice(0, d), x.slice(0, d), { window: WINDOW, rebalance: REBALANCE, detail: false }), timeline: [] }).status
      const before = name === 'stable' || d < BREAK
      if (before) {
        preDays++
        if (status === 'broken') fb++
        if (status !== 'stable') falseWarnDays++
      } else {
        if (broken == null && status === 'broken') broken = d - BREAK
        if (flagged == null && status !== 'stable') flagged = d - BREAK
      }
    }
    falseBrokenDays += fb
    if (fb) pathsWithFalseBroken++
    if (name !== 'stable') {
      if (broken != null) lat.broken.push(broken)
      else missed++
      if (flagged != null) lat.flagged.push(flagged)
    }
  }
  const s = (a) => (a.length ? { median: quantile(a, 0.5), p90: quantile(a, 0.9), max: Math.max(...a) } : null)
  out.scenarios[name] = {
    falseBrokenShareOfMonitoredDays: preDays ? falseBrokenDays / preDays : 0,
    falseWarningShareOfMonitoredDays: preDays ? falseWarnDays / preDays : 0,
    pathsWithAnyFalseBroken: pathsWithFalseBroken / N,
    ...(name === 'stable' ? {} : { detectedBroken: (N - missed) / N, daysToBroken: s(lat.broken), daysToFirstWarning: s(lat.flagged) }),
  }
  console.log(name.padEnd(9), JSON.stringify(out.scenarios[name]))
}
writeFileSync('decay-latency.json', JSON.stringify(out, null, 2))
console.log(`Written decay-latency.json (synthetic paths, ${((Date.now() - started) / 1000).toFixed(0)}s)`)
