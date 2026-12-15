// Wallet Standard: works with Phantom, Solflare, Backpack and any wallet that registers itself. No web3.js needed.
import { getWallets } from '@wallet-standard/app'
import type { Wallet, WalletAccount } from '@wallet-standard/base'
import { StandardConnect, StandardDisconnect, type StandardConnectFeature, type StandardDisconnectFeature } from '@wallet-standard/features'
import { SolanaSignTransaction, type SolanaSignTransactionFeature } from '@solana/wallet-standard-features'

export const CHAIN = 'solana:mainnet'
export type { Wallet, WalletAccount }

export function solanaWallets(): readonly Wallet[] {
  return getWallets()
    .get()
    .filter((w) => w.chains.some((c) => c.startsWith('solana:')) && StandardConnect in w.features && SolanaSignTransaction in w.features)
}
export function onWalletsChanged(cb: () => void) {
  const api = getWallets()
  const a = api.on('register', cb),
    b = api.on('unregister', cb)
  return () => {
    a()
    b()
  }
}
export async function connect(w: Wallet): Promise<WalletAccount> {
  const { accounts } = await (w.features[StandardConnect] as StandardConnectFeature[typeof StandardConnect]).connect()
  const acc = accounts.find((a) => a.chains.includes(CHAIN))
  if (!acc) throw new Error('The wallet has no Solana mainnet account')
  if (!isAddress(acc.address)) throw new Error('The wallet returned an invalid address')
  return acc
}
// The wallet's selected account can change (account switch, disconnect from the extension). Calls back with the
// new mainnet account, or null when there is none.
export function onAccountChange(w: Wallet, cb: (a: WalletAccount | null) => void) {
  const ev = w.features['standard:events'] as { on: (e: 'change', f: (p: { accounts?: readonly WalletAccount[] }) => void) => () => void } | undefined
  if (!ev) return () => {}
  return ev.on('change', (p) => {
    if (!p.accounts) return
    cb(p.accounts.find((a) => a.chains.includes(CHAIN) && isAddress(a.address)) ?? null)
  })
}
// A Solana address: base58 that decodes to exactly 32 bytes.
export function isAddress(s: string) {
  const A = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s)) return false
  let n = 0n
  for (const c of s) n = n * 58n + BigInt(A.indexOf(c))
  const bytes = (n === 0n ? 0 : Math.ceil(n.toString(16).length / 2)) + (s.match(/^1*/)?.[0].length ?? 0)
  return bytes === 32
}
export async function disconnect(w: Wallet) {
  const f = w.features[StandardDisconnect] as StandardDisconnectFeature[typeof StandardDisconnect] | undefined
  await f?.disconnect().catch(() => {})
}
export async function signTransaction(w: Wallet, account: WalletAccount, tx: Uint8Array): Promise<Uint8Array> {
  const f = w.features[SolanaSignTransaction] as SolanaSignTransactionFeature[typeof SolanaSignTransaction]
  const [out] = await f.signTransaction({ account, transaction: tx, chain: CHAIN })
  return out.signedTransaction
}
export const fromBase64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
export function toBase64(b: Uint8Array) {
  let s = ''
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000))
  return btoa(s)
}
export function walletError(e: unknown) {
  const m = String((e as Error)?.message || e)
  if (/reject|declin|cancel/i.test(m)) return 'Cancelled in your wallet. Nothing was signed.'
  return m || 'Wallet error'
}
