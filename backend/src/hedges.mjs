// Hedge instruments UNSHORTABLE tests. Each must be liquid, have long daily history on CoinGecko, and be shortable
// as a perpetual somewhere. `custody` is the instrument's Jupiter Perps custody account: SOL, ETH and BTC markets
// are confirmed live on each analysis by reading those accounts over Solana RPC. Other instruments execute on the
// venues CoinGecko's derivatives data lists for them.
export const HEDGES = [
  { symbol: 'SOL', coinId: 'solana', custody: '7xS2gz2bTp3fwCC7knJvUWTEU9Tycczu6VhJYKgi1wdz' },
  { symbol: 'BTC', coinId: 'bitcoin', custody: '5Pv3gM9JrFFH883SWAhvJC9RPYmo8UNxuFtv5bMMALkm' },
  { symbol: 'ETH', coinId: 'ethereum', custody: 'AQCGyheWPLeo6Qp9WpYS9m3Qj479t7R636N9ey1rEjEn' },
  { symbol: 'JUP', coinId: 'jupiter-exchange-solana', custody: null },
  { symbol: 'WIF', coinId: 'dogwifcoin', custody: null },
  { symbol: 'BONK', coinId: 'bonk', custody: null },
]
export const JUPITER_PERPS_PROGRAM = 'PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu'
export const JUPITER_PERPS_URL = 'https://jup.ag/perps'

// Tokens that are themselves hedge instruments (or wrapped versions of them): short their perp directly.
export const DIRECT_COIN_IDS = new Set([
  ...HEDGES.map((h) => h.coinId),
  'wrapped-solana',
  'wrapped-bitcoin',
  'coinbase-wrapped-btc',
  'weth',
  'ethereum-wormhole',
  'wrapped-eth',
])
export const DIRECT_MINTS = new Map([
  ['So11111111111111111111111111111111111111112', 'SOL'],
  ['JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', 'JUP'],
  ['EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm', 'WIF'],
  ['DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', 'BONK'],
  ['cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij', 'BTC'],
  ['3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh', 'BTC'],
  ['7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs', 'ETH'],
])

// Derivatives venues to query (matched against CoinGecko's /derivatives/exchanges/list names and ids).
export const VENUE_PATTERN = /drift|jupiter|phoenix|hyperliquid|binance.?futures|bybit|okx|okex/i
export const SOLANA_VENUE = /drift|jupiter|phoenix|zeta|flash/i
// Drift was exploited on 1 April 2026; it is shown as data only, never as an execution venue.
export const NO_EXECUTION = /drift/i
// CoinGecko does not document funding_rate units or interval. These are assumptions to confirm per venue with
// scripts/validate-live.mjs; the UI labels every carry figure that depends on them.
export function fundingInterval(name = '') {
  if (/hyperliquid|drift/i.test(name)) return 1
  if (/binance|bybit|okx|okex|bitget|gate|kucoin|mexc/i.test(name)) return 8
  return null
}
