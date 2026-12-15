// Orca Whirlpools swap adapter: the same quote()/execute() contract as the Jupiter path, with no API key.
// Used when SWAP_PROVIDER=orca (e.g. on devnet, where Jupiter does not run).
//
// The analysis always runs on mainnet market data (CoinGecko has no devnet markets). ORCA_TOKEN_MAP maps each
// analysed mainnet mint to the token and Whirlpool that are actually traded:
//   ORCA_TOKEN_MAP=<mainnetMint>:<tradedMint>:<whirlpool>[,<mainnetMint>:<tradedMint>:<whirlpool>...]
// The traded token must have the same decimals as the analysed one, so approved amounts carry over unchanged.
// ORCA_QUOTE_MINT is the stablecoin received (devnet has no canonical USDC; use the one your pool trades against).
//
// The SDK is loaded lazily, so the default Jupiter/mainnet server still runs on Node built-ins alone.
import { randomUUID } from 'node:crypto'
import { Fault, must, address } from './core.mjs'

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/

export function parseTokenMap(text = '') {
  const map = new Map()
  for (const part of String(text).split(',').map((s) => s.trim()).filter(Boolean)) {
    const [from, to, pool, ...rest] = part.split(':').map((s) => s.trim())
    if (rest.length || ![from, to, pool].every((x) => BASE58.test(x || ''))) throw new Error(`ORCA_TOKEN_MAP entry is not <mint>:<tradedMint>:<whirlpool>: ${part}`)
    map.set(from, { mint: to, pool })
  }
  return map
}

export function orca(env = {}, rpcCall) {
  const network = env.SOLANA_NETWORK === 'mainnet' ? 'mainnet' : 'devnet'
  const rpcUrl = env.SOLANA_RPC_URL || (network === 'devnet' ? 'https://api.devnet.solana.com' : 'https://api.mainnet-beta.solana.com')
  const tokens = parseTokenMap(env.ORCA_TOKEN_MAP)
  const quoteMint = env.ORCA_QUOTE_MINT || null
  const slippageBps = Math.min(5000, Math.max(1, Number(env.ORCA_SLIPPAGE_BPS || 100)))
  let sdk = null
  const load = async () =>
    (sdk ??= await Promise.all([import('@orca-so/whirlpools'), import('@solana/kit')]).then(([w, kit]) => ({ w, kit, rpc: kit.createSolanaRpc(rpcUrl) })))

  // Which mint is really traded for an analysed mint (identity when unmapped).
  const traded = (mint) => tokens.get(mint) ?? null

  async function quote(mint, amountAtomic, taker) {
    must(quoteMint, 'CONFIG', 'ORCA_QUOTE_MINT is not configured on the server', 503)
    const route = traded(mint)
    must(route, 'QUOTE_INVALID', 'No Orca pool is configured for this token (see ORCA_TOKEN_MAP)', 422)
    const { w, kit, rpc } = await load()
    // Without a taker (analysis quotes), a throwaway no-op signer stands in: nothing is built for signing.
    const owner = kit.createNoopSigner(kit.address(taker ? address(taker) : '11111111111111111111111111111111'))
    let res
    try {
      res = await w.swapInstructions(rpc, { inputAmount: BigInt(amountAtomic), mint: kit.address(route.mint) }, kit.address(route.pool), {
        slippageToleranceBps: slippageBps,
        signer: owner,
        whirlpoolDeployment: w.WhirlpoolDeployment[network],
      })
    } catch (e) {
      throw new Fault('QUOTE_INVALID', `No valid Orca route for this amount (${String(e?.message || e).slice(0, 120)})`, 422)
    }
    const out = res.quote?.tokenEstOut,
      min = res.quote?.tokenMinOut
    must(typeof out === 'bigint' && out > 0n && typeof min === 'bigint', 'QUOTE_INVALID', 'No valid Orca route for this amount', 422)
    const result = { outAtomic: out.toString(), minOutAtomic: min.toString(), router: 'orca-whirlpools', transaction: null, requestId: null, fetchedAt: Date.now(), tradedMint: route.mint }
    if (!taker) return result

    // Build the unsigned transaction the wallet signs: the taker pays fees and is the only signer we cannot supply.
    const { value: blockhash } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send()
    const msg = kit.pipe(
      kit.createTransactionMessage({ version: 0 }),
      (m) => kit.setTransactionMessageFeePayerSigner(owner, m),
      (m) => kit.setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
      (m) => kit.appendTransactionMessageInstructions(res.instructions, m),
    )
    // Signs with any extra keypair the SDK generated (e.g. a temporary token account); the no-op taker adds nothing.
    const tx = await kit.partiallySignTransactionMessageWithSigners(msg)
    return { ...result, transaction: kit.getBase64EncodedWireTransaction(tx), requestId: randomUUID() }
  }

  // The checked, wallet-signed transaction is sent straight to the cluster; settlement is read back separately.
  async function execute(_requestId, signedTransaction) {
    const signature = await rpcCall('sendTransaction', [signedTransaction, { encoding: 'base64', preflightCommitment: 'confirmed' }])
    return { status: 'Success', signature: String(signature) }
  }

  return { quote, execute, traded, quoteMint, network, rpcUrl }
}
