// Explicit container profile for the public paper desk. Never reroute an order.
import { Fault, must } from './core.mjs'
import { setTimeout as sleep } from 'node:timers/promises'

export function quotePolicy(env) {
  const live = env.LIVE_EXECUTION === '1' || env.LIVE_EXECUTION === 'true'
  const paper = !live && env.PAPER_QUOTE_PROVIDER === 'jupiter'
  const orca = !paper && env.SWAP_PROVIDER === 'orca'
  const key = env.JUPITER_API_KEY?.trim()
  const mainnet = 'https://api.mainnet-beta.solana.com'
  const devnet = 'https://api.devnet.solana.com'
  // A legacy devnet RPC cannot be used to verify mainnet custody accounts.
  const legacy = env.SWAP_PROVIDER === 'orca' || env.SOLANA_NETWORK === 'devnet' || /devnet|testnet/i.test(env.SOLANA_RPC_URL || '')
  const rpc = paper && legacy ? env.PAPER_MAINNET_RPC_URL || mainnet
    : env.SOLANA_RPC_URL || (orca && env.SOLANA_NETWORK !== 'mainnet' ? devnet : mainnet)
  return { orca, key, paper, rpc, ready: orca ? Boolean(env.ORCA_QUOTE_MINT?.trim() && env.ORCA_TOKEN_MAP?.trim()) : Boolean(key || paper) }
}

// One bounded queue per service. Share only outstanding identical reads. Never cache
// an order, reuse a completed quote, send a taker keylessly or retry a signed call.
export function quoteQueue(interval, now = Date.now, delay = sleep) {
  const pending = new Map()
  let next = 0
  return function schedule(id, run) {
    if (pending.has(id)) return pending.get(id)
    const start = now(), slot = Math.max(start, next)
    must(slot - start <= 13000 && pending.size < 16, 'QUOTE_BUSY', 'Quote queue busy. Retry in a few seconds.', 503)
    next = slot + interval
    const task = (async () => {
      if (slot > start) await delay(slot - start)
      return run()
    })().finally(() => pending.delete(id))
    pending.set(id, task)
    return task
  }
}

export function quoteFailure(status) {
  if (status === 401 || status === 403) return new Fault('QUOTE_AUTH', 'Jupiter did not authorize this server. Check the server key.', 502)
  if (status === 429) return new Fault('QUOTE_RATE', 'Jupiter rate limit reached. Wait a few seconds and retry.', 503)
  return new Fault('QUOTE_UPSTREAM', 'Jupiter quote unavailable (HTTP ' + status + ').', 502)
}
