// Jupiter live market data (Tokens v2 + Price v3). Read-only; used for the live stats panel, never for decisions.
import { must, address } from './core.mjs'

// Solana mints whose Jupiter price stands in for each hedge instrument (BTC = cbBTC, ETH = Wormhole ETH).
export const LIVE_MINTS = {
  SOL: 'So11111111111111111111111111111111111111112',
  BTC: 'cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij',
  ETH: '7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs',
  JUP: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
  WIF: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',
  BONK: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
}
const n = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const s = (v, max = 80) => (typeof v === 'string' ? v.slice(0, max) : null)
const window_ = (w) =>
  w && typeof w === 'object'
    ? {
        priceChange: n(w.priceChange), // percent
        volumeChange: n(w.volumeChange),
        liquidityChange: n(w.liquidityChange),
        holderChange: n(w.holderChange),
        buyVolume: n(w.buyVolume),
        sellVolume: n(w.sellVolume),
        numBuys: n(w.numBuys),
        numSells: n(w.numSells),
        numTraders: n(w.numTraders),
        numNetBuyers: n(w.numNetBuyers),
        numOrganicBuyers: n(w.numOrganicBuyers),
      }
    : null

export function normalizeToken(t) {
  if (!t || typeof t !== 'object') return null
  return {
    mint: s(t.id, 64),
    name: s(t.name),
    symbol: s(t.symbol, 20),
    icon: typeof t.icon === 'string' && t.icon.startsWith('https://') ? t.icon.slice(0, 400) : null,
    usdPrice: n(t.usdPrice),
    liquidityUsd: n(t.liquidity),
    marketCapUsd: n(t.mcap),
    fdvUsd: n(t.fdv),
    holderCount: n(t.holderCount),
    organicScore: n(t.organicScore),
    organicScoreLabel: s(t.organicScoreLabel, 20),
    verified: t.isVerified === true,
    tags: Array.isArray(t.tags) ? t.tags.filter((x) => typeof x === 'string').slice(0, 8) : [],
    audit: t.audit && typeof t.audit === 'object'
      ? { mintAuthorityDisabled: t.audit.mintAuthorityDisabled ?? null, freezeAuthorityDisabled: t.audit.freezeAuthorityDisabled ?? null, topHoldersPercentage: n(t.audit.topHoldersPercentage) }
      : null,
    stats: { m5: window_(t.stats5m), h1: window_(t.stats1h), h6: window_(t.stats6h), h24: window_(t.stats24h) },
  }
}

export function jupiterLive(jup, request, cached) {
  const headers = () => {
    must(jup, 'CONFIG', 'Jupiter key not configured on the server', 503)
    return { 'x-api-key': jup, accept: 'application/json' }
  }
  const token = (mint) =>
    cached('jt:' + mint, 15000, async () => {
      address(mint)
      const r = await request('https://api.jup.ag/tokens/v2/search?query=' + encodeURIComponent(mint), { headers: headers() })
      return normalizeToken(Array.isArray(r) ? r.find((x) => x?.id === mint) : null)
    })
  const prices = (mints) => {
    const ids = [...new Set(mints.map(address))].sort()
    must(ids.length > 0 && ids.length <= 50, 'BAD_INPUT', 'Between 1 and 50 mints')
    return cached('jp:' + ids.join(','), 5000, async () => {
      const r = await request('https://api.jup.ag/price/v3?ids=' + ids.join(','), { headers: headers() })
      const out = {}
      for (const id of ids) {
        const p = r?.[id]
        if (p && n(p.usdPrice) != null) out[id] = { usdPrice: p.usdPrice, change24h: n(p.priceChange24h) }
      }
      return out
    })
  }
  // One snapshot for the UI: the token's stats plus live prices for it and every hedge instrument.
  async function snapshot(mint) {
    const ids = [...Object.values(LIVE_MINTS), ...(mint ? [address(mint)] : [])]
    const [tok, px] = await Promise.all([mint ? token(mint).catch(() => null) : null, prices(ids)])
    return {
      at: Date.now(),
      token: tok,
      price: mint ? (px[mint] ?? null) : null,
      hedges: Object.entries(LIVE_MINTS).map(([symbol, m]) => ({ symbol, mint: m, ...(px[m] ?? { usdPrice: null, change24h: null }) })),
    }
  }
  return { token, prices, snapshot }
}
