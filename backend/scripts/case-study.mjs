// Writes a market case study from LIVE data: a Markdown summary and the full evidence file.
// Run: npm run case-study -- <mint> [usd] [horizonDays]      Output: ../docs/case-studies/
import { mkdirSync, writeFileSync } from 'node:fs'
import { providers } from '../src/providers.mjs'
import { service } from '../src/service.mjs'

const [mint, usdArg = '100000', horizon = '30'] = process.argv.slice(2)
if (!mint) {
  console.error('Usage: npm run case-study -- <mint> [usd] [horizonDays]')
  process.exit(2)
}
const svc = service(providers(process.env), () => Date.now(), { fundingConfirmed: process.env.FUNDING_UNITS_CONFIRMED })
const r = await svc.analyze({ mint, usd: Number(usdArg), horizonDays: Number(horizon) })
const pct = (v, d = 1) => (v == null ? 'n/a' : `${(v * 100).toFixed(d)}%`)
const usd = (v) => (v == null ? 'n/a' : `$${Math.round(v).toLocaleString('en-US')}`)
const day = (s) => new Date(s * 1000).toISOString().slice(0, 10)
const date = new Date(r.generatedAt).toISOString().slice(0, 10)
const dir = new URL('../../docs/case-studies/', import.meta.url)
mkdirSync(dir, { recursive: true })
const base = `${r.token.symbol}-${date}`
const h = r.hedges.find((x) => x.symbol === r.best?.symbol)
const broken = h?.walkForward.timeline.filter((d) => d.status !== 'stable') ?? []
const md = `# ${r.token.symbol}: ${usd(r.position.valueUsd)} for ${r.params.horizonDays} days

Generated from live CoinGecko, Jupiter and Solana data on ${date} by UNSHORTABLE ${r.version}. Evidence hash \`${r.evidence.sha256}\` (file: \`${base}.evidence.json\`; check it with \`npm run verify-evidence\`).

- **History:** ${r.history.days} daily closes from ${r.history.pool.name} (${day(r.history.from)} to ${day(r.history.to)}), ${pct(r.history.volAnnual, 0)} annual volatility.
- **Selling at once:** costs ${pct(r.exit.sellNow.costPct)} (${usd(r.exit.sellNow.costUsd)}) on a live Jupiter quote.
- **Selling slowly:** ${r.exit.slow ? `${r.exit.slow.days} days at ${pct(r.params.participation, 0)} of a ${usd(r.volume.usedUsd)} day (${r.volume.basis}); each slice costs ${pct(r.exit.slow.sliceQuote?.costPct)}` : r.exit.slowUnavailable ?? 'not available'}.
- **Own perps:** ${r.direct ? r.direct.venues.map((v) => v.venue).join(', ') : 'none found'}.
- **Best hedge:** ${r.best ? `${r.best.symbol} (${r.best.grade}); held-out walk-forward variance removed ${pct(r.best.varianceRemoved, 0)}, swings cut ${pct(r.best.volCut, 0)}; decay ${r.best.decay.status}` : 'none'}${r.best?.skipped?.length ? `; skipped ${r.best.skipped.map((s) => `${s.symbol} (${s.why})`).join(', ')}` : ''}.
- **Decay monitor:** ${broken.length ? `flagged on ${broken.length} of the last ${h.walkForward.timeline.length} days (first ${day(broken[0].t)})` : 'never flagged in the held-out period'}.
- **Ticket:** ${r.ticket ? `short ${usd(r.ticket.notionalUsd)} of ${r.ticket.symbol} on ${r.ticket.execution?.venue ?? 'no venue'}, ${r.ticket.leverage.toFixed(1)}x, carry ${r.ticket.carry.status}` : 'none'}.

| Strategy | State | Cost | ${r.params.horizonDays}-day risk (95%) | Why |
|---|---|---|---|---|
${r.options.map((o) => `| ${o.label}${o.recommended ? ' (recommended)' : ''} | ${o.state} | ${usd(o.costUsd)} | ${usd(o.riskUsd)} | ${o.reasons.join('; ') || '-'} |`).join('\n')}

${r.replay?.windows ? `Replay: ${r.replay.windows} past ${r.replay.horizonDays}-day windows, ${day(r.replay.from)} to ${day(r.replay.to)}, today's exit costs applied.

| Strategy | Typical | Bad case (1 in 20) | Beat holding |
|---|---|---|---|
${Object.entries(r.replay.summary).map(([k, v]) => `| ${k} | ${usd(v.median)} | ${usd(v.p05)} | ${v.beatHold == null ? '-' : pct(v.beatHold, 0)} |`).join('\n')}` : `Replay: ${r.replay?.reason ?? 'none'}`}

Not financial advice. Daily data; real tails are fatter than the 95% normal figure.
`
writeFileSync(new URL(`${base}.md`, dir), md)
writeFileSync(new URL(`${base}.evidence.json`, dir), JSON.stringify(r.evidence))
console.log(`Wrote docs/case-studies/${base}.md and ${base}.evidence.json`)
