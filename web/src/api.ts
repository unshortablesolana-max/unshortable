export type Option = {
  id: 'hold' | 'sell_now' | 'sell_slow' | 'hedge' | 'hedge_sell_slow'
  label: string
  costUsd: number
  rankCostUsd?: number
  riskUsd: number
  days: number
  state: 'verified' | 'conditional' | 'rejected'
  reasons: string[]
  assumptions: string[]
  recommended?: boolean
  dominated?: boolean
  baseline?: boolean
  unsoldAtHorizon?: number
  inputs?: { label: string; source: string | null }[]
}
export type Venue = {
  coinId: string
  venueId: string
  venue: string
  symbol: string
  fundingRate: number | null
  openInterestUsd: number | null
  volume24hUsd: number | null
  solana: boolean
  intervalHours: number | null
}
export type Execution = {
  venue: string
  costModel: 'borrow' | 'funding'
  url: string | null
  solana: boolean
  funding: { fundingRate: number | null; intervalHours: number | null; openInterestUsd: number | null } | null
  confirmedBy: string
}
export type DecayStatus = 'stable' | 'weakening' | 'broken' | 'unknown'
export type Hedge = {
  symbol: string
  days: number
  insufficient?: boolean
  reason?: string
  stale?: boolean
  beta: number
  negativeBeta?: boolean
  betaFullSample: number
  correlation: number
  r2: number
  walkForward: {
    varianceRemoved: number | null
    selectionVarianceRemoved: number | null
    fullVarianceRemoved: number | null
    recentVarianceRemoved: number | null
    recentDays: number
    days: number
    selectionDays: number
    heldOutDays: number
    window: number
    rebalance: number
    currentBeta: number
    turnover: number
    rolling: { t: number; eff: number | null }[]
    timeline: { t: number; status: DecayStatus; recent: number | null }[]
  }
  volCut: number | null
  oos: { betaTrain: number; varianceRemoved: number | null; trainDays: number; testDays: number } | null
  decay: { status: DecayStatus; note: string; since: number | null }
  rolling: { t: number; beta: number }[]
  betaRange: [number, number] | null
  downside: { days: number; hedgeMove: number; tokenMove: number; ratio: number | null } | null
  maxRise30: number
  scatter: [number, number, number][]
  grade: 'strong' | 'partial' | 'none'
  price: number | null
  venues: Venue[]
  available: boolean
  execution: Execution | null
}
export type Quote = {
  fraction?: number
  markUsd?: number
  outUsd?: number
  costUsd?: number
  costPct?: number | null
  error?: string
  message?: string
}
export type ReplayStat = { median: number; p05: number; worst: number; best: number; beatHold: number | null; liquidations: number; peakCollateral: number; cappedWindows: number; windows: number }
export type LedgerRow = { day: number; t: number | null; price: number; hedgePrice: number; inventory: number; hedgeNotional: number; margin: number; deposited: number; cash: number; fees: number; carry: number; hedgePnl: number; net: number; event: string | null }
export type Authorization =
  | { allowed: true; live: boolean; liveReason: string | null; token: string; strategy: Option['id']; label: string; amountAtomic: string; amount: number; maxCostPct: number; costBudgetUsd: number | null; wallet: string | null; expiresAt: number; evidence: string }
  | { allowed: false; live: boolean; reason: string }
export type Analysis = {
  version: string
  generatedAt: number
  token: { mint: string; name: string; symbol: string; decimals: number; priceUsd: number; volume24hUsd: number; liquidityUsd: number; marketCapUsd: number | null; image: string | null; fetchedAt: number }
  position: { qty: number; qtyAtomic: string; valueUsd: number }
  params: { horizonDays: number; lookbackDays: number; participation: number; feeBps: number; rebalanceDays: number }
  mandate: { maxExitSlippage: number; minEffectiveness: number; maxCollateralUsd: number | null; carryPctYear: number | null; maxTotalCostUsd: number | null; maxLeverage: number; allowSelling: boolean; allowHedging: boolean }
  mandateCheck: { text: string | null; confirmed: boolean; issues: string[] } | null
  budgetPlan: { budgetUsd: number; spentUsd: number; sold: number; slices: number; endsAt: number } | null
  history: { days: number; from: number; to: number; pool: { address: string; name: string; reserveUsd: number }; sigmaDaily: number; volAnnual: number; maxDrawdown: number; closes: [number, number][] }
  volume: { h24Usd: number | null; median14PoolUsd: number | null; scale: number; usedUsd: number | null; basis: string }
  direct: { venues: { venue: string; symbol: string; openInterestUsd: number | null; volume24hUsd: number | null }[]; openInterestUsd: number } | null
  exit: {
    curve: (Quote & { fraction: number })[]
    sellNow: Quote
    slow: { days: number; sliceUsd: number; participation: number; sliceAtomic: string | null; sliceQuote: Quote | null } | null
    slowUnavailable: string | null
  }
  hedges: Hedge[]
  best: { symbol: string; grade: Hedge['grade']; varianceRemoved: number | null; selectionVarianceRemoved: number | null; volCut: number | null; decay: Hedge['decay']; skipped: { symbol: string; why: string }[] } | null
  ticket: {
    symbol: string
    notionalUsd: number
    units: number | null
    leverage: number
    collateralUsd: number
    liquidationMove: number
    maxRise30: number
    governor: { ok: boolean; leverage: number; liq: number; reason?: string }
    feeBps: number
    feesUsd: number
    rebalanceDays: number
    rebalanceFeesUsd: number
    execution: Execution | null
    carry: { perDayUsd: number | null; status: 'known' | 'assumed' | 'unknown'; source: 'user' | 'venue' | null; label: string | null }
  } | null
  options: Option[]
  replay:
    | {
        windows: number
        horizonDays: number
        reason?: string
        window: number
        step: number
        rebalance: number
        from: number
        to: number
        carryIncluded: boolean
        collateralBudget: number | null
        summary: Partial<Record<Option['id'], ReplayStat>>
        paths: Partial<Record<Option['id'], number[]>>
        ledger: { strategy: Option['id']; start: number; rows: LedgerRow[]; result: number }
      }
    | null
  authorization: Authorization
  diagnostics: { nonFinite: string[] }
  evidence: { kind: string; version: string; inputs: Record<string, unknown>; outputs: Record<string, unknown>; sha256: string; signer?: string; signature?: string }
  sources: string[]
}
export type Settlement = { status: 'confirmed' | 'pending' | 'failed' | 'mismatch'; verified: boolean; issues?: string[]; soldAtomic?: string; receivedUsd?: number; costPct?: number | null; error?: string }
export type Proposal = { kind: string; severity: 'high' | 'medium' | 'low'; text: string }
export type SessionCheck = {
  id: string
  session: {
    id: string
    symbol: string
    mint: string
    valueUsd: number
    startDay: number
    startDaysAgo: number
    horizonDays: number
    plan: { strategy: Option['id']; label: string; expectedCostUsd: number; expectedRiskUsd: number; holdRiskUsd: number; D: number | null; hedge: { symbol: string; venue: string | null; leverage: number; carryKnown: boolean } | null }
    mandate: Analysis['mandate']
    evidence: string
    createdAt: number
  }
  checkedAt: number
  elapsedDays: number
  status: 'active' | 'complete'
  paper: { net: number; holdNet: number; inventory: number; hedgeNotional: number; liquidated: boolean }
  ledger: LedgerRow[]
  holdPath: number[]
  reassess: { decay: Hedge['decay']; recentVarianceRemoved: number | null; heldOutVarianceRemoved: number | null; currentBeta: number; appliedBeta: number } | null
  next: { slice: number; of: number; costPct: number | null; withinMandate: boolean } | null
  proposals: Proposal[]
  events: { t: number; text: string }[]
}
export type Parsed = {
  fields: Partial<{ usd: number; amount: string; token: string; horizonDays: number; maxExitSlippagePct: number; maxCollateralUsd: number; minEffectivenessPct: number; carryPctYear: number; maxTotalCostUsd: number; maxLeverage: number; allowSelling: boolean; allowHedging: boolean }>
  understood: { field: string; value: unknown; words: string }[]
  conflicts: { field: string; values: unknown[]; words: (string | undefined)[] }[]
  unknown: string[]
  critical: string[]
  token: SearchResult | null
}
export type Verification = { hashValid: boolean; reproduced: boolean; differences: string[]; version: string; generatedAt: number; sha256: string; signed: boolean; signatureValid: boolean; signer: string | null; signerIsThisServer: boolean }
export type Approval = { strategy: Option['id']; amountAtomic: string; maxCostPct: number; costBudgetUsd: number | null; budgetUsed: { spentUsd: number; budgetUsd: number; sold: number; endsAt: number; replaced: boolean } | null; wallet: string | null; expiresAt: number; evidence: string }
export type Holding = { mint: string; symbol: string | null; name: string | null; image: string | null; qty: number; priceUsd: number | null; valueUsd: number | null }
export type SearchResult = { mint: string; symbol: string; name: string; liquidityUsd: number; image: string | null }

export type LiveWindow = { priceChange: number | null; volumeChange: number | null; liquidityChange: number | null; holderChange: number | null; buyVolume: number | null; sellVolume: number | null; numBuys: number | null; numSells: number | null; numTraders: number | null; numNetBuyers: number | null; numOrganicBuyers: number | null }
export type LiveToken = { mint: string; name: string | null; symbol: string | null; icon: string | null; usdPrice: number | null; liquidityUsd: number | null; marketCapUsd: number | null; fdvUsd: number | null; holderCount: number | null; organicScore: number | null; organicScoreLabel: string | null; verified: boolean; tags: string[]; audit: { mintAuthorityDisabled: boolean | null; freezeAuthorityDisabled: boolean | null; topHoldersPercentage: number | null } | null; stats: Record<'m5' | 'h1' | 'h6' | 'h24', LiveWindow | null> }
export type LivePrice = { usdPrice: number; change24h: number | null }
export type LiveSnapshot = { at: number; token: LiveToken | null; price: LivePrice | null; hedges: ({ symbol: string; mint: string } & (LivePrice | { usdPrice: null; change24h: null }))[] }

export class ApiError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}
async function call<T>(path: string, body?: unknown): Promise<T> {
  let r: Response
  try {
    r = await fetch(path, body === undefined ? undefined : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  } catch {
    throw new ApiError('NETWORK', 'Could not reach UNSHORTABLE. Check your connection.')
  }
  const j = await r.json().catch(() => ({}))
  if (!r.ok) throw new ApiError(j.error || 'ERROR', j.message || 'Something went wrong')
  return j as T
}
export const api = {
  live: (mint?: string | null) => call<LiveSnapshot>('/api/live' + (mint ? '?mint=' + encodeURIComponent(mint) : '')),
  analyze: (b: Record<string, unknown>) => call<Analysis>('/api/analyze', b),
  search: (q: string) => call<{ results: SearchResult[] }>('/api/search?q=' + encodeURIComponent(q)),
  holdings: (owner: string) => call<{ holdings: Holding[] }>('/api/holdings?owner=' + owner),
  parse: (text: string) => call<Parsed>('/api/mandate/parse', { text }),
  verify: (evidence: unknown) => call<Verification>('/api/evidence/verify', evidence),
  order: (b: { authorization: string; taker: string }) => call<{ requestId: string; transaction: string; outUsd: number; minOutUsd: number; floorUsd: number; costPct: number; expiresInSec: number; approval: Approval }>('/api/slice/order', b),
  execute: (b: { requestId: string; signedTransaction: string }) => call<{ status: string | null; signature: string; error: string | null; settlement: Settlement }>('/api/slice/execute', b),
  status: (signature: string) => call<{ signature: string; settlement: Settlement }>('/api/slice/status?signature=' + encodeURIComponent(signature)),
  sessionCreate: (b: Record<string, unknown>) => call<{ token: string; check: SessionCheck }>('/api/session/create', b),
  sessionCheck: (token: string) => call<SessionCheck>('/api/session/check', { token }),
}
