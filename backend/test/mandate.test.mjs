import test from 'node:test'
import assert from 'node:assert/strict'
import { parseMandate, mandateIssues, normalizeNumbers } from '../src/mandate.mjs'

test('mandate parser reads a plain-English mandate into fields, with the words it used', () => {
  const r = parseMandate('Protect $100k of POPCAT for 30 days. Never pay more than 5% to exit, max $20k collateral, hedge must cut swings by at least 30%, Jupiter borrow is 0.01%/hr')
  assert.deepEqual(r.fields, { usd: 100000, token: 'POPCAT', horizonDays: 30, maxExitSlippagePct: 5, maxCollateralUsd: 20000, minEffectivenessPct: 51, carryPctYear: 87.6 })
  assert.equal(r.unknown.length, 0, JSON.stringify(r.unknown))
  assert.ok(r.understood.every((u) => u.words.length > 0))
})

test('mandate parser: token amounts, cashtags, weeks, variance wording and unknown phrases', () => {
  const r = parseMandate('I hold 2.5m $WIF; protect for 2 weeks; slippage under 8%; hedge effectiveness 40%; carry 12% a year; buy me lunch')
  assert.equal(r.fields.amount, '2500000')
  assert.equal(r.fields.token, 'WIF')
  assert.equal(r.fields.horizonDays, 14)
  assert.equal(r.fields.maxExitSlippagePct, 8)
  assert.equal(r.fields.minEffectivenessPct, 40)
  assert.equal(r.fields.carryPctYear, 12)
  assert.deepEqual(r.unknown, ['buy me lunch'])
  const big = parseMandate('protect 1,250,000 USD in JTO over a quarter')
  assert.equal(big.fields.usd, 1250000)
  assert.equal(big.fields.token, 'JTO')
  assert.equal(big.fields.horizonDays, 90)
  // Out-of-range values are refused, not clamped.
  const bad = parseMandate('protect $5k of RAY for 400 days')
  assert.equal(bad.fields.horizonDays, undefined)
  assert.ok(bad.unknown.some((u) => /outside/.test(u)))
})

test('mandate parser: permitted strategies, conflicts, small limits, budgets and leverage', () => {
  assert.deepEqual(parseMandate('Do not sell any tokens').fields, { allowSelling: false })
  assert.deepEqual(parseMandate('no shorts, max 3x leverage').fields, { allowHedging: false, maxLeverage: 3 })
  assert.equal(parseMandate('no leverage').fields.maxLeverage, 1)
  // The same limit stated twice with different values is a conflict and is left unset.
  const c = parseMandate('Maximum 5% exit cost, then maximum 1%')
  assert.equal(c.fields.maxExitSlippagePct, undefined)
  assert.deepEqual(c.conflicts[0].values, [5, 1])
  assert.equal(parseMandate('Maximum 0.1% exit cost').fields.maxExitSlippagePct, 0.1)
  // Position and exit limit in one clause: both read.
  assert.deepEqual(parseMandate('Protect $100k with max 5% exit cost').fields, { usd: 100000, maxExitSlippagePct: 5 })
  assert.equal(parseMandate('spend at most $2,000 on protection').fields.maxTotalCostUsd, 2000)
  assert.equal(parseMandate('never pay more than $500 to exit').fields.maxTotalCostUsd, 500)
  // Unread phrases that look like financial instructions are critical.
  const u = parseMandate('protect $10k of TST, stop if it drops 40%, buy me lunch')
  assert.deepEqual(u.critical, ['stop if it drops 40%'])
  assert.ok(u.unknown.includes('buy me lunch'))
})

test('mandate issues: what stops a written mandate from approving a sale', () => {
  const p = parseMandate('Protect $100k of TST for 30 days, max exit cost 5%')
  assert.deepEqual(mandateIssues(p, { request: { usd: 100000, maxExitSlippagePct: 5 }, token: { symbol: 'TST' }, confirmed: true }), [])
  assert.match(mandateIssues(p, { request: { usd: 100000, maxExitSlippagePct: 5 }, token: { symbol: 'TST' } }).join(), /confirm/)
  assert.match(mandateIssues(p, { request: { usd: 100000 }, token: { symbol: 'TST' }, confirmed: true }).join(), /max exit cost to 5, but the analysis used 10/)
  assert.match(mandateIssues(p, { request: { usd: 100000, maxExitSlippagePct: 5 }, token: { symbol: 'WIF' }, confirmed: true }).join(), /names TST/)
  assert.match(mandateIssues(parseMandate('do not sell'), { request: {}, confirmed: true }).join(), /selling allowed to no, but the analysis used yes/)
})

test('mandate parser: numbers and instructions inside a recognised clause are never dropped silently', () => {
  const r = parseMandate('Protect $100k of TST for 30 days with a stop loss of 20%')
  assert.deepEqual(r.fields, { horizonDays: 30, usd: 100000, token: 'TST' })
  assert.equal(r.critical.length, 1)
  assert.match(r.critical[0], /not understood: stop loss, 20%/)
  assert.deepEqual(parseMandate('protect $50k of RAY for 30 days and take profit at 2x').critical, ['take profit at 2x'])
  const t = parseMandate('Protect $100k with max 5% exit cost and 20% trailing stop')
  assert.equal(t.fields.maxExitSlippagePct, 5)
  assert.deepEqual(t.critical, ['20% trailing stop'])
  // A fully read mandate leaves nothing behind.
  for (const ok of ['Protect $100k of POPCAT for 30 days. Never pay more than 5% to exit, max $20k collateral, hedge must cut swings by at least 30%, Jupiter borrow is 0.01%/hr', 'I hold 2.5m $WIF; protect for 2 weeks; slippage under 8%', 'spend at most $2,000 on protection, max 3x leverage, no shorts'])
    assert.deepEqual(parseMandate(ok).critical, [], ok)
})

test('mandate issues: the written position must match the analysed position however it was entered', () => {
  const pos = { qty: 389000, valueUsd: 100000 }
  assert.match(mandateIssues(parseMandate('Protect 1,000 TST'), { request: { usd: 100000 }, token: { symbol: 'TST' }, position: pos, confirmed: true }).join(), /1000 tokens, but the analysis used 389000/)
  assert.deepEqual(mandateIssues(parseMandate('Protect 389,000 TST'), { request: { usd: 100000 }, token: { symbol: 'TST' }, position: pos, confirmed: true }), [])
  assert.match(mandateIssues(parseMandate('Protect $20k of TST'), { request: { amount: '389000' }, token: { symbol: 'TST' }, position: pos, confirmed: true }).join(), /\$20,000 position/)
})

test('mandate parser: common ways of saying "do not sell" or "do not hedge" are enforced, and unmapped ones block', () => {
  for (const t of ['Protect $100k of TST for 30 days without selling my tokens', 'I will not sell', 'we cannot sell before March', 'selling is not allowed', 'no token sales', 'keep my tokens', 'hold only, never exit'])
    assert.equal(parseMandate(t).fields.allowSelling, false, t)
  for (const t of ['no shorts', 'without hedging', "don't hedge", 'hedging is not allowed', 'avoid perps']) assert.equal(parseMandate(t).fields.allowHedging, false, t)
  // Not a selling restriction: unchanged.
  assert.equal(parseMandate('Never pay more than 5% to exit').fields.allowSelling, undefined)
  // A restriction it cannot map is never dropped silently.
  assert.match(parseMandate('protect $10k, selling should only happen if it pumps').critical.join(), /selling should only happen/)
})

test('mandate parser: number words are read as numbers, and risk instructions it cannot express block', () => {
  assert.equal(normalizeNumbers('twenty percent'), '20%')
  assert.equal(normalizeNumbers('one hundred and fifty thousand'), '150000')
  assert.deepEqual(parseMandate('protect fifty thousand dollars of WIF for two weeks').fields, { usd: 50000, token: 'WIF', horizonDays: 14 })
  assert.equal(parseMandate('never pay more than five percent to exit').fields.maxExitSlippagePct, 5)
  // Never a token called TWENTY.
  const d = parseMandate('maximum drawdown of twenty percent')
  assert.equal(d.fields.token, undefined)
  assert.equal(d.critical.length, 1)
  const e = parseMandate('Protect $100k of TST for 30 days with a maximum drawdown of twenty percent')
  assert.match(e.critical[0], /drawdown/)
  for (const t of ['Protect $100k of TST, risk limit of 5%', 'Protect $100k of TST and keep beta under 1', 'Protect $100k of TST with a loss threshold'])
    assert.equal(parseMandate(t).critical.length, 1, t)
})

test('conditional sell-off instructions are flagged, never misread as an exit-cost limit', () => {
  for (const t of ['close everything if SOL falls 8%', 'Protect $100k of POPCAT for 30 days, close the position when SOL drops 15%', 'sell half once BTC hits 120k', 'unwind if it crashes'])
    assert.ok(parseMandate(t).critical.length > 0, t)
  const closeIf = parseMandate('close everything if SOL falls 8%')
  assert.equal(closeIf.fields.maxExitSlippagePct, undefined) // "close" is not "lose"
  assert.equal(parseMandate('never lose more than 8% to exit').fields.maxExitSlippagePct, 8)
  assert.equal(parseMandate('never pay more than 5% to exit').fields.maxExitSlippagePct, 5)
})

test('repeating an instruction with the same value is understood; different values stay a conflict', () => {
  for (const t of ['no hedging and no hedging', 'max $60k collateral, max $60k collateral', "don't sell any tokens and without selling my tokens", 'Protect $100k of POPCAT for 30 days, Protect $100k of POPCAT for thirty days']) {
    const r = parseMandate(t)
    assert.deepEqual(r.critical, [], t)
    assert.deepEqual(r.unknown, [], t)
  }
  assert.equal(parseMandate('max $60k collateral, max $20k collateral').conflicts.length, 1)
})
