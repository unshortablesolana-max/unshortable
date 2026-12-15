// Plain-English mandate parser. Deterministic rules, not a model. Every field it fills is shown with the words it
// came from; a field stated twice with different values is a conflict (and left unset); anything it cannot read is
// listed, and unread phrases that look like financial instructions are flagged as critical. mandateIssues() turns
// all of that into the reasons a sale cannot be approved yet.
//   "Protect $100k of POPCAT for 30 days. Never pay more than 5% to exit, max $20k collateral,
//    hedge must cut swings by at least 30%, Jupiter borrow is 0.01%/hr, do not sell"
const NUM = String.raw`(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)`
const MULT = String.raw`\s*(k|thousand|m|mm|mn|million|b|bn|billion)?\b`
const SCALE = { k: 1e3, thousand: 1e3, m: 1e6, mm: 1e6, mn: 1e6, million: 1e6, b: 1e9, bn: 1e9, billion: 1e9 }
function UNITS_STOP() {
  return Object.fromEntries('zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand million billion percent'.split(' ').map((w) => [w, 1]))
}
const toNum = (n, m) => Number(n.replace(/,/g, '')) * (m ? SCALE[m.toLowerCase()] : 1)
const STOP = new Set([...Object.keys(UNITS_STOP()).map((w) => w.toUpperCase()), 'I', 'A', 'MY', 'THE', 'OF', 'IN', 'FOR', 'USD', 'USDC', 'USDT', 'DAYS', 'DAY', 'MAX', 'AND', 'TO', 'AT', 'MORE', 'THAN', 'NO', 'IT', 'ME', 'WE', 'OUR', 'TOKENS', 'TOKEN', 'WORTH', 'X'])
const CRITICAL = /\d|%|\$|\b(sell|selling|sale|hedge|hedging|short|exit|cost|collateral|margin|leverage|slippage|never|don'?t|do not|only|max|maximum|min|minimum|limit|budget|stop|liquidat|risk|loss|profit|trailing|target|buy (back|more|the dip)|rebuy|dca|unless|price|unwind|dump)/i
// "Do not sell" and "do not hedge" in their common forms.
const NEG = String.raw`(?:do not|don'?t|dont|never|no|not|won'?t|will not|cannot|can'?t|must not|should not|without|refuse to|avoid)`
const NO_SELL = new RegExp(
  String.raw`\b${NEG}\s+(?:any\s+|ever\s+)?(?:sell|selling|sale|sales|exit|exiting|dump|dumping|unload|unloading)\b|\bsell(?:ing)?\s+(?:is\s+|are\s+)?(?:not allowed|forbidden|prohibited|off|banned|off the table)\b|\bno (?:token )?sales\b|\bhold only\b|\b(?:only|just) hedge\b|\bhedge only\b|\bkeep (?:all |every |the whole )?(?:of )?(?:my |our |the )?(?:tokens?|position|bag|holdings?|stack)\b|\bhold (?:all|everything|the whole position)\b`,
)
const NO_HEDGE = new RegExp(String.raw`\b${NEG}\s+(?:any\s+)?(?:hedge|hedges|hedging|short|shorts|shorting|perps?)\b|\b(?:hedging|shorting|shorts?) (?:is |are )?(?:not allowed|forbidden|prohibited|off|banned)\b|\b(?:only|just) sell\b|\bsell only\b`)
// Instructions the mandate cannot express. Present anywhere, they block a sale until the text is changed.
const UNSUPPORTED = /\b(stop[- ]?loss(es)?|stop[- ]?out|stop|take[- ]?profit|trailing|price target|target price|if (the )?price|when (the )?price|if it (drops|falls|rises|goes|hits)|once it|buy back|rebuy|buy more|buy the dip|dca|limit order|unless|until the price|below \$|above \$|(?:if|when|once|whenever|should)\s+(?:[\w$.]+\s+){0,3}(?:falls?|drops?|dips?|declines?|rises?|pumps?|crash(?:es)?|tanks?|spikes?|goes\s+(?:up|down)|hits?|reaches?|breaks?)|close\s+(?:out\s+)?(?:everything|all|it|half|the\s+position|my\s+position|the\s+hedge|the\s+short))\b/i

export const RANGES = {
  horizonDays: [1, 180],
  maxExitSlippagePct: [0.05, 90],
  minEffectivenessPct: [0, 95],
  maxLeverage: [1, 20],
  carryPctYear: [-200, 200],
  maxCollateralUsd: [1, 1e12],
  maxTotalCostUsd: [1, 1e12],
}

// Number words become digits ("twenty percent" -> "20%", "two weeks" -> "2 weeks") so they go through the same rules
// as typed numbers, and are never mistaken for a token name.
const UNITS = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 }
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 }
const BIG = { hundred: 100, thousand: 1e3, million: 1e6, billion: 1e9 }
const WORD = Object.keys({ ...UNITS, ...TENS, ...BIG }).join('|')
export function normalizeNumbers(text) {
  return text
    .replace(new RegExp(String.raw`\b(?:(?:${WORD})(?:[\s-]+(?:and[\s-]+)?)?)*(?:${WORD})\b`, 'gi'), (m) => {
      let total = 0,
        cur = 0
      for (const w of m.toLowerCase().split(/[\s-]+/)) {
        if (w === 'and') continue
        if (w in UNITS) cur += UNITS[w]
        else if (w in TENS) cur += TENS[w]
        else if (w === 'hundred') cur = (cur || 1) * 100
        else {
          total += (cur || 1) * BIG[w]
          cur = 0
        }
      }
      return String(total + cur)
    })
    .replace(/\s*\b(?:per\s?cent|percent|pct)\b/gi, '%')
}

// Risk words, and which fields can account for them. A risk word in a clause that no field read from that clause
// explains ("maximum drawdown", "risk limit", "beta target") is an instruction the mandate can't express: it blocks.
const FIN = new Set('drawdown drawdowns loss losses stop profit target trailing risk limit limits cap max maximum min minimum threshold trigger rebalance rebalancing liquidation liquidate price below above exceed exceeds budget fee fees volatility variance beta delta exposure ratio leverage margin collateral slippage cost costs spend pay borrow carry funding rate %'.split(' '))
const EXPLAINS = {
  maxExitSlippagePct: 'exit slippage haircut price impact pay lose cost costs spend max maximum limit cap below %',
  maxCollateralUsd: 'collateral margin max maximum cap limit',
  carryPctYear: 'borrow carry funding rate %',
  minEffectivenessPct: 'effective effectiveness track swing swings volatility variance remove min minimum %',
  maxTotalCostUsd: 'spend budget cost costs fee fees pay max maximum total limit cap',
  maxLeverage: 'leverage max maximum cap limit',
}

export function parseMandate(text) {
  const src = normalizeNumbers(String(text || '').slice(0, 600))
  const fields = {},
    understood = [],
    conflicts = [],
    unknown = []
  let fired = new Set()
  const note = (field, value, words) => {
    fired.add(field)
    if (fields[field] !== undefined) {
      if (fields[field] !== value && !conflicts.some((c) => c.field === field)) conflicts.push({ field, values: [fields[field], value], words: [understood.find((u) => u.field === field)?.words, words.trim()] })
      return
    }
    fields[field] = value
    understood.push({ field, value, words: words.trim() })
  }
  const clauses = src
    .split(/\.(?=\s|$)|[;\n]|,(?!\d{3})|\band\b|\bbut\b|\bthen\b/i)
    .map((c) => c.trim())
    .filter(Boolean)
  let lastPctField = null
  for (const c of clauses) {
    const before = understood.length + conflicts.length
    fired = new Set()
    const lc = c.toLowerCase()
    // Character ranges of this clause that a rule actually used. Any number left outside them was not understood.
    const used = []
    const take = (m) => m && used.push([m.index, m.index + m[0].length])
    const pctM = lc.match(new RegExp(NUM + String.raw`\s*%`))
    const pct = pctM ? Number(pctM[1].replace(/,/g, '')) : null

    // Permitted strategies.
    const sellBanned = NO_SELL.test(lc)
    if (sellBanned) note('allowSelling', false, c)
    const hedgeBanned = NO_HEDGE.test(lc)
    if (hedgeBanned) note('allowHedging', false, c)
    if (/\bno leverage\b|\bwithout leverage\b|\bunlevered\b/.test(lc)) note('maxLeverage', 1, c)
    const lev = lc.match(/(\d+(?:\.\d+)?)\s*x\b/)
    if (lev && /lever|lev\b/.test(lc)) {
      note('maxLeverage', Number(lev[1]), c)
      take(lev)
    }

    // Percent limits, by keyword. A bare follow-up ("then maximum 1%") refers to the previous percent field.
    let pctField = null
    if (pct != null) {
      if (/borrow|carry|funding/.test(lc)) {
        const hourly = /(\/|per\s*)(h|hr|hour)\b|hourly/.test(lc),
          daily = /(\/|per\s*)(d|day)\b|daily/.test(lc)
        note('carryPctYear', Math.round((hourly ? pct * 24 * 365 : daily ? pct * 365 : pct) * 100) / 100, c)
        pctField = 'carryPctYear'
      } else if (/(effective|effectiveness|track|swing|volatility|variance|remove)/.test(lc)) {
        // "cut swings by 30%" is a volatility cut; the field is variance removed: 1 - (1 - cut)^2.
        note('minEffectivenessPct', Math.round((/swing|volatility/.test(lc) ? (1 - (1 - pct / 100) ** 2) * 100 : pct) * 10) / 10, c)
        pctField = 'minEffectivenessPct'
      } else if (/\b(exit\w*|slippage|haircuts?|price impact|pay|paying|pays|lose|losing|costs?|spend\w*)\b/.test(lc)) {
        note('maxExitSlippagePct', pct, c)
        pctField = 'maxExitSlippagePct'
      } else if (lastPctField && c.length <= 40 && !UNSUPPORTED.test(lc)) {
        note(lastPctField, pct, c)
        pctField = lastPctField
      }
    }
    if (pctField) take(pctM)
    lastPctField = pctField ?? lastPctField

    const dur = lc.match(new RegExp(NUM + String.raw`\s*(days?|d|weeks?|w|months?|mo)\b`)) || lc.match(/\b(a|one|two|three|six)\s+(days?|weeks?|months?)\b/) || lc.match(/\b(quarter)\b/)
    if (dur && !/collateral|margin/.test(lc)) {
      const words = { a: 1, one: 1, two: 2, three: 3, six: 6 }
      const n = dur[1] === 'quarter' ? 90 : Number(words[dur[1]] ?? String(dur[1]).replace(/,/g, ''))
      const unit = dur[2] ?? 'days'
      note('horizonDays', Math.round(/^w/.test(unit) ? n * 7 : /^mo/.test(unit) ? n * 30 : n), dur[0])
      take(dur)
    }

    // Dollar amounts, attributed by the words right around each one.
    const moneyRe = new RegExp(String.raw`\$\s*` + NUM + MULT + '|' + NUM + MULT + String.raw`\s*(?:usd|usdc|dollars?)\b`, 'g')
    for (const m of lc.matchAll(moneyRe)) {
      const value = toNum(m[1] ?? m[3], m[2] ?? m[4])
      const left = lc.slice(Math.max(0, m.index - 30), m.index),
        right = lc.slice(m.index + m[0].length, m.index + m[0].length + 20)
      take(m)
      if (/collateral|margin/.test(left + right)) note('maxCollateralUsd', value, c)
      else if (/(spend|budget|costs?|fees?|pay)\b[^$]{0,20}$/.test(left) || /^\s*(budget|in (total )?costs?|on (protection|hedging|fees))/.test(right)) note('maxTotalCostUsd', value, c)
      else if (fields.usd === undefined && fields.amount === undefined) note('usd', value, m[0])
      else if (fields.usd !== value) unknown.push(`${m[0].trim()} (amount not understood)`)
    }

    // Position in tokens and the token: "2.5m POPCAT", "3m tokens of X", "$WIF", "of POPCAT".
    if (!/collateral|margin/.test(lc)) {
      const qty = c.match(new RegExp(NUM + MULT + String.raw`\s+(?:tokens?\s+(?:of\s+)?)?\$?([A-Za-z][A-Za-z0-9]{1,14})\b`, 'i'))
      if (qty && !/^\$/.test(c.slice(qty.index - 1, qty.index)) && !/days?|weeks?|months?|usd|usdc|dollars?|x/i.test(qty[3]) && !STOP.has(qty[3].toUpperCase()) && !lc.slice(0, qty.index).trim().endsWith('$')) {
        note('amount', String(toNum(qty[1], qty[2])), qty[0])
        note('token', qty[3].toUpperCase(), qty[3])
        take(qty)
      }
      const sym = c.match(/\$([A-Za-z][A-Za-z0-9]{1,14})\b/) || c.match(/\b(?:of|in|holding|hold)\s+\$?([A-Za-z][A-Za-z0-9]{1,14})\b/i)
      if (sym && !STOP.has(sym[1].toUpperCase()) && !/^\d/.test(sym[1])) note('token', sym[1].toUpperCase(), sym[0])
    }
    // A negation near "sell" or "hedge" that no rule turned into a setting must never pass silently.
    const negated = /\b(not|no|never|without|n't|avoid|refuse|forbid|prohibit|ban)/.test(lc)
    if (negated && ((/\b(sell|selling|sale|sales)\b/.test(lc) && !sellBanned) || (/\b(hedg\w*|short\w*)\b/.test(lc) && !hedgeBanned))) {
      unknown.push(`${c} (not understood: a restriction on selling or hedging)`)
      continue
    }
    if (understood.length + conflicts.length === before && fired.size === 0) {
      if (/[a-z]{3}/i.test(c) && !/^(please|thanks|thank you|protect|hedge)$/i.test(c)) unknown.push(c)
      continue
    }
    // Part of the clause was read. Leftover numbers and unsupported instructions must not disappear with it.
    const left = []
    for (const m of lc.matchAll(/\d[\d,]*(?:\.\d+)?/g)) if (!used.some(([a, b]) => m.index >= a && m.index < b)) left.push(c.slice(m.index, m.index + m[0].length + (lc[m.index + m[0].length] === '%' ? 1 : 0)))
    const bad = lc.match(UNSUPPORTED)
    const explained = new Set([...fired].flatMap((f) => (EXPLAINS[f] ?? '').split(' ')))
    const badWords = bad ? bad[0].toLowerCase().split(/[\s-]+/) : []
    const words = [...new Set((lc.match(/[a-z]+/g) ?? []).filter((w) => FIN.has(w) && !explained.has(w) && !badWords.includes(w)))]
    if (left.length || bad || words.length) unknown.push(`${c} (not understood: ${[...new Set([...(bad ? [c.slice(bad.index, bad.index + bad[0].length)] : []), ...words, ...left])].join(', ')})`)
  }
  for (const [k, [lo, hi]] of Object.entries(RANGES))
    if (fields[k] !== undefined && (fields[k] < lo || fields[k] > hi)) {
      unknown.push(`${understood.find((u) => u.field === k).words} (outside ${lo}-${hi})`)
      delete fields[k]
    }
  if (fields.usd !== undefined && fields.amount !== undefined) {
    conflicts.push({ field: 'position', values: [fields.usd, fields.amount], words: ['dollar amount', 'token amount'] })
    delete fields.usd
    delete fields.amount
  }
  for (const c of conflicts) delete fields[c.field]
  return {
    fields,
    understood: understood.filter((u) => fields[u.field] !== undefined),
    conflicts,
    unknown,
    // Unread text blocks approval when it looks financial or is an instruction the mandate cannot express.
    critical: unknown.filter((u) => CRITICAL.test(u) || UNSUPPORTED.test(u)),
  }
}

const LABEL = {
  usd: 'position size',
  amount: 'token amount',
  token: 'token',
  horizonDays: 'protection period',
  maxExitSlippagePct: 'max exit cost',
  maxCollateralUsd: 'max collateral',
  minEffectivenessPct: 'min variance removed',
  carryPctYear: 'hedge carry',
  maxTotalCostUsd: 'max total cost',
  maxLeverage: 'max leverage',
  allowSelling: 'selling allowed',
  allowHedging: 'hedging allowed',
  position: 'position',
}
const DEFAULTS = { horizonDays: 30, maxExitSlippagePct: 10, minEffectivenessPct: 25, maxLeverage: 10, allowSelling: true, allowHedging: true }
const show = (v) => (v === null || v === undefined ? 'nothing' : typeof v === 'boolean' ? (v ? 'yes' : 'no') : String(v))

// Why a written mandate is not yet safe to act on, as short sentences. Empty = clean.
export function mandateIssues(parsed, { request = {}, token = null, position = null, confirmed = false } = {}) {
  const issues = []
  for (const c of parsed.conflicts) issues.push(`${LABEL[c.field] ?? c.field} is given two different values (${show(c.values[0])} and ${show(c.values[1])})`)
  for (const u of parsed.critical) issues.push(`"${u}" was not understood`)
  const used = (k) => {
    const v = request[k]
    if (k === 'allowSelling' || k === 'allowHedging') return v === undefined || v === null || v === '' ? DEFAULTS[k] : v !== false && v !== 'false'
    return v === undefined || v === null || v === '' ? (DEFAULTS[k] ?? null) : Number(v)
  }
  for (const [k, v] of Object.entries(parsed.fields)) {
    if (k === 'token') {
      if (token && token.symbol.toUpperCase() !== v) issues.push(`your text names ${v}, but the analysis is for ${token.symbol}`)
      continue
    }
    // The written position is compared with the position actually analysed, whichever way it was entered.
    if (k === 'amount') {
      const used = position ? position.qty : request.amount != null && request.amount !== '' ? Number(request.amount) : null
      if (used == null || Math.abs(used - Number(v)) > Math.max(1e-9, Math.abs(Number(v)) * 0.005)) issues.push(`your text says ${v} tokens, but the analysis used ${used == null ? 'no token amount' : Number(used.toPrecision(8))}`)
      continue
    }
    if (k === 'usd') {
      const used = position ? position.valueUsd : request.usd != null && request.usd !== '' ? Number(request.usd) : null
      if (used == null || Math.abs(used - v) > Math.max(1, v * 0.01)) issues.push(`your text says a $${v.toLocaleString('en-US')} position, but the analysis used ${used == null ? 'no dollar amount' : '$' + Math.round(used).toLocaleString('en-US')}`)
      continue
    }
    const u = used(k)
    const same = typeof v === 'boolean' ? u === v : u !== null && Math.abs(u - v) <= Math.max(1e-9, Math.abs(v) * 0.005)
    if (!same) issues.push(`your text sets ${LABEL[k]} to ${show(v)}, but the analysis used ${show(u)}`)
  }
  if (!confirmed) issues.push('confirm that the filled-in fields match what you wrote')
  return issues
}
