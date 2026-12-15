import { quotePolicy, quoteQueue, quoteFailure } from './quote-policy.mjs'
// All network access. Keys stay here; nothing secret is returned to the browser.
import { Fault, must, address, USDC } from './core.mjs'
import { HEDGES, VENUE_PATTERN, JUPITER_PERPS_PROGRAM } from './hedges.mjs'
import { orca } from './orca.mjs'
import { jupiterLive } from './jupiter.mjs'

const TOKEN_PROGRAMS = ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EH9SbSWm3StPdKVnXa1u']

export function providers(env = {}, fetcher = fetch) {
  const cg = env.COINGECKO_API_KEY?.trim()
  const { key: jup, paper, orca: useOrca, rpc } = quotePolicy(env)
  const schedule = quoteQueue(jup ? 1050 : 2100)
  const maxPerMinute = Number(env.UPSTREAM_MAX_PER_MINUTE || 300)
  let windowStart = Date.now(),
    used = 0,
    active = 0
  const cache = new Map()

  async function request(url, opts = {}) {
    if (Date.now() - windowStart >= 60000) {
      windowStart = Date.now()
      used = 0
    }
    must(++used <= maxPerMinute, 'UPSTREAM_BUDGET', 'Data budget used up for this minute; try again shortly', 429)
    must(active < 16, 'UPSTREAM_BUSY', 'Busy; try again shortly', 503)
    active++
    try {
      const r = await fetcher(url, { ...opts, signal: AbortSignal.timeout(12000), redirect: 'error' })
      if (!r.ok && url.startsWith('https://api.jup.ag/swap/v2/order?')) throw quoteFailure(r.status)
      if (!r.ok) throw new Fault('UPSTREAM', `Data provider unavailable (${r.status})`, 502)
      return await r.json()
    } catch (e) {
      if (e instanceof Fault) throw e
      throw new Fault('UPSTREAM', 'Data provider request failed', 502)
    } finally {
      active--
    }
  }
  // Cache with in-flight de-duplication.
  async function cached(key, ttlMs, fn) {
    const hit = cache.get(key)
    if (hit && (hit.pending || Date.now() - hit.at < ttlMs)) return hit.pending ?? hit.value
    const pending = fn()
      .then((value) => {
        if (cache.size > 2000) cache.clear()
        cache.set(key, { at: Date.now(), value })
        return value
      })
      .catch((e) => {
        cache.delete(key)
        throw e
      })
    cache.set(key, { pending })
    return pending
  }
  const gecko = (path) => {
    must(cg, 'CONFIG', 'CoinGecko key not configured on the server', 503)
    return request('https://pro-api.coingecko.com/api/v3' + path, {
      headers: { 'x-cg-pro-api-key': cg, accept: 'application/json' },
    })
  }

  // Token market data (CoinGecko onchain).
  const token = (mint) =>
    cached('tok:' + mint, 30000, async () => {
      address(mint)
      const r = await gecko(`/onchain/networks/solana/tokens/${mint}`)
      const a = r?.data?.attributes
      must(a && a.address === mint && a.price_usd != null, 'NOT_COVERED', 'CoinGecko has no market data for this mint', 422)
      const decimals = Number(a.decimals)
      must(Number.isInteger(decimals) && decimals >= 0 && decimals <= 18, 'NOT_COVERED', 'Token decimals unavailable', 422)
      return {
        mint,
        name: String(a.name || '').slice(0, 80),
        symbol: String(a.symbol || '?').slice(0, 20),
        decimals,
        priceUsd: Number(a.price_usd),
        volume24hUsd: Number(a.volume_usd?.h24 ?? NaN),
        liquidityUsd: Number(a.total_reserve_in_usd ?? NaN),
        marketCapUsd: a.market_cap_usd == null ? null : Number(a.market_cap_usd),
        fdvUsd: a.fdv_usd == null ? null : Number(a.fdv_usd),
        image: typeof a.image_url === 'string' && a.image_url.startsWith('https://') ? a.image_url : null,
        coinId: typeof a.coingecko_coin_id === 'string' && a.coingecko_coin_id ? a.coingecko_coin_id : null,
        fetchedAt: Date.now(),
      }
    })
  // Deepest pool for the token: its daily history is the token's price series.
  const topPool = (mint) =>
    cached('pool:' + mint, 600000, async () => {
      const r = await gecko(`/onchain/networks/solana/tokens/${mint}/pools?include=dex`)
      const pools = (r?.data || [])
        .map((p) => ({
          address: String(p?.attributes?.address || ''),
          name: String(p?.attributes?.name || '').slice(0, 80),
          reserveUsd: Number(p?.attributes?.reserve_in_usd ?? 0),
          volume24hUsd: Number(p?.attributes?.volume_usd?.h24 ?? 0),
          createdAt: p?.attributes?.pool_created_at ?? null,
          dex: String(p?.relationships?.dex?.data?.id || ''),
        }))
        .filter((p) => p.address)
      must(pools.length, 'NOT_COVERED', 'No DEX pool found for this token', 422)
      pools.sort((a, b) => b.reserveUsd - a.reserveUsd)
      return { top: pools[0], count: pools.length, pools: pools.slice(0, 5) }
    })
  const poolDaily = (pool, mint, days) =>
    cached(`ohlcv:${pool}:${mint}:${days}`, 900000, async () => {
      const r = await gecko(
        `/onchain/networks/solana/pools/${pool}/ohlcv/day?limit=${Math.min(1000, days + 2)}&currency=usd&token=${mint}`,
      )
      return r?.data?.attributes?.ohlcv_list ?? []
    })
  const coinDaily = (coinId, days) =>
    cached(`chart:${coinId}:${days}`, 1800000, async () => {
      const r = await gecko(`/coins/${coinId}/market_chart?vs_currency=usd&days=${days + 2}&interval=daily`)
      return r?.prices ?? []
    })
  const derivativeVenues = () =>
    cached('dvenues', 86400000, async () => {
      const r = await gecko('/derivatives/exchanges/list')
      return (Array.isArray(r) ? r : []).filter((v) => VENUE_PATTERN.test(`${v.id} ${v.name}`)).slice(0, 12)
    })
  const tickers = (coinIds) =>
    cached('perps:' + coinIds.join(','), 600000, async () => {
      const venues = await derivativeVenues()
      const names = Object.fromEntries(venues.map((v) => [v.id, v.name]))
      const qs = new URLSearchParams({
        coin_ids: coinIds.join(','),
        exchange_ids: venues.map((v) => v.id).join(','),
        contract_type: 'perpetual',
        order: 'open_interest_desc',
        per_page: '250',
      })
      const rows = await gecko('/derivatives?' + qs)
      const fresh = Date.now() / 1000 - 2 * 86400
      return (Array.isArray(rows) ? rows : [])
        .filter((t) => t.coin_id && coinIds.includes(t.coin_id) && (!t.last_traded_at || t.last_traded_at > fresh) && !t.expired_at)
        .map((t) => ({
          coinId: t.coin_id,
          venueId: t.exchange_id,
          venue: names[t.exchange_id] || t.market || t.exchange_id,
          symbol: String(t.symbol || ''),
          price: t.price == null ? null : Number(t.price),
          fundingRate: t.funding_rate == null ? null : Number(t.funding_rate),
          openInterestUsd: t.open_interest == null ? null : Number(t.open_interest),
          volume24hUsd: t.volume_24h == null ? null : Number(t.volume_24h),
          lastTradedAt: t.last_traded_at ?? null,
        }))
    })
  const perpTickers = () => tickers(HEDGES.map((h) => h.coinId))
  // Perpetual markets on the token itself (it is then directly shortable).
  const directPerps = (coinId) => tickers([coinId])
  // Jupiter Perps markets confirmed live: the custody accounts exist and are owned by the Perps program.
  const perpsCustodies = () =>
    cached('custody', 600000, async () => {
      const list = HEDGES.filter((h) => h.custody)
      const r = await rpcCall('getMultipleAccounts', [list.map((h) => h.custody), { encoding: 'base64', dataSlice: { offset: 0, length: 0 } }])
      return Object.fromEntries(list.map((h, i) => [h.symbol, r?.value?.[i]?.owner === JUPITER_PERPS_PROGRAM]))
    })

  // Symbol, name and price for up to 30 mints in one call.
  const tokensMulti = (mints) =>
    cached('multi:' + mints.join(','), 30000, async () => {
      const r = await gecko(`/onchain/networks/solana/tokens/multi/${mints.join(',')}`)
      const out = {}
      for (const t of r?.data ?? []) {
        const a = t?.attributes
        if (a?.address) out[a.address] = { symbol: String(a.symbol || '?').slice(0, 20), name: String(a.name || '').slice(0, 80), priceUsd: a.price_usd == null ? null : Number(a.price_usd), image: typeof a.image_url === 'string' && a.image_url.startsWith('https://') ? a.image_url : null }
      }
      return out
    })
  // Token search by name or symbol, via Solana pool search. Returns distinct base tokens ranked by pool liquidity.
  const search = (q) =>
    cached('search:' + q.toLowerCase(), 300000, async () => {
      const r = await gecko(`/onchain/search/pools?network=solana&include=base_token&query=${encodeURIComponent(q)}`)
      const tokens = Object.fromEntries((r?.included ?? []).filter((x) => x?.type === 'token').map((x) => [x.id, x.attributes]))
      const seen = new Map()
      for (const p of r?.data ?? []) {
        const id = p?.relationships?.base_token?.data?.id,
          a = tokens[id]
        if (!a?.address) continue
        const reserve = Number(p?.attributes?.reserve_in_usd ?? 0)
        const prev = seen.get(a.address)
        if (!prev || prev.liquidityUsd < reserve)
          seen.set(a.address, { mint: a.address, symbol: String(a.symbol || '?').slice(0, 20), name: String(a.name || '').slice(0, 80), liquidityUsd: reserve, image: typeof a.image_url === 'string' && a.image_url.startsWith('https://') ? a.image_url : null })
      }
      return [...seen.values()].sort((a, b) => b.liquidityUsd - a.liquidityUsd).slice(0, 8)
    })

  // Jupiter: quote (no taker) or signable order (with taker). Proceeds in USDC atomic units.
  async function quote(mint, amountAtomic, taker) {
    must(!paper || !taker, 'PAPER_ONLY', 'Paper quotes cannot build orders', 403)
    must(jup || paper, 'CONFIG', 'Jupiter key not configured on the server', 503)
    const qs = new URLSearchParams({ inputMint: mint, outputMint: USDC, amount: amountAtomic })
    if (taker) qs.set('taker', address(taker))
    const read = () => request('https://api.jup.ag/swap/v2/order?' + qs, { headers: jup ? { 'x-api-key': jup } : {} })
    const r = taker ? await read() : await schedule(qs.toString(), read)
    must(
      r && r.inputMint === mint && r.outputMint === USDC && r.inAmount === amountAtomic && typeof r.outAmount === 'string' &&
      /^[1-9]\d{0,19}$/.test(r.outAmount) && BigInt(r.outAmount) <= 18446744073709551615n &&
      (!r.swapMode || r.swapMode === 'ExactIn') && !r.errorCode,
      'QUOTE_INVALID',
      'No valid Jupiter route for this amount',
      422,
    )
    must(typeof r.otherAmountThreshold === 'string' && /^[1-9]\d{0,19}$/.test(r.otherAmountThreshold) &&
      BigInt(r.otherAmountThreshold) <= BigInt(r.outAmount), 'QUOTE_INVALID', 'Jupiter did not return a valid minimum output', 422)
    return {
      outAtomic: String(r.outAmount),
      minOutAtomic: r.otherAmountThreshold,
      router: r.router ?? null,
      transaction: typeof r.transaction === 'string' ? r.transaction : null,
      requestId: typeof r.requestId === 'string' ? r.requestId : null,
      fetchedAt: Date.now(),
    }
  }
  const execute = async (requestId, signedTransaction) => {
    must(!paper && jup, 'PAPER_ONLY', 'Execution is disabled for paper quotes', 403)
    return request('https://api.jup.ag/swap/v2/execute', {
      method: 'POST',
      headers: { 'x-api-key': jup, 'content-type': 'application/json' },
      body: JSON.stringify({ requestId, signedTransaction }),
    })
  }

  async function rpcCall(method, params, { nullable = false } = {}) {
    const r = await request(rpc, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    })
    must(!r.error && (nullable || r.result), 'RPC', 'Solana RPC request failed', 502)
    return r.result ?? null
  }
  // A landed transaction, parsed: null while it is not yet confirmed.
  const transaction = (signature) => rpcCall('getTransaction', [signature, { encoding: 'jsonParsed', commitment: 'confirmed', maxSupportedTransactionVersion: 0 }], { nullable: true })
  // SPL and Token-2022 balances for a wallet, summed per mint.
  const holdings = (owner, { fresh = false } = {}) =>
    cached('hold:' + owner + (fresh ? ':' + Date.now() : ''), fresh ? 0 : 30000, async () => {
      address(owner)
      const lists = await Promise.all(
        TOKEN_PROGRAMS.map((programId) => rpcCall('getTokenAccountsByOwner', [owner, { programId }, { encoding: 'jsonParsed' }])),
      )
      const sum = new Map()
      for (const l of lists)
        for (const a of l?.value ?? []) {
          const info = a?.account?.data?.parsed?.info,
            amt = info?.tokenAmount
          if (!info?.mint || !amt || !/^\d+$/.test(amt.amount) || amt.amount === '0') continue
          const prev = sum.get(info.mint)
          sum.set(info.mint, {
            mint: info.mint,
            atomic: (BigInt(prev?.atomic ?? 0) + BigInt(amt.amount)).toString(),
            decimals: amt.decimals,
          })
        }
      return [...sum.values()]
    })

  const live = jupiterLive(jup, request, cached)

  // SWAP_PROVIDER=orca: quotes, orders and sends go through Orca Whirlpools (devnet-capable, no key) instead of Jupiter.
  // Market data (CoinGecko) is unchanged. Only the RPC moves to the swap's cluster.
  if (useOrca) {
    const o = orca(env, rpcCall)
    return { token, topPool, poolDaily, coinDaily, perpTickers, directPerps, perpsCustodies, tokensMulti, search, live, quote: o.quote, execute: o.execute, holdings, transaction, rpcCall, swap: { provider: 'orca', network: o.network, settleMint: o.quoteMint, tradedMint: (m) => o.traded(m)?.mint ?? null } }
  }
  return { token, topPool, poolDaily, coinDaily, perpTickers, directPerps, perpsCustodies, tokensMulti, search, live, quote, execute, holdings, transaction, rpcCall, swap: { provider: 'jupiter', network: 'mainnet', settleMint: USDC } }
}
