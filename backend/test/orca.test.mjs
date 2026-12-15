import test from 'node:test'
import assert from 'node:assert/strict'
import { orca, parseTokenMap } from '../src/orca.mjs'
import { providers } from '../src/providers.mjs'

const A = '7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr', B = 'So11111111111111111111111111111111111111112', P = '11111111111111111111111111111111'
test('ORCA_TOKEN_MAP parses entries and rejects malformed ones', () => {
  assert.deepEqual(parseTokenMap(`${A}:${B}:${P}`).get(A), { mint: B, pool: P })
  assert.equal(parseTokenMap('').size, 0)
  assert.throws(() => parseTokenMap(`${A}:${B}`))
  assert.throws(() => parseTokenMap(`${A}:${B}:not-base58!`))
})
test('Orca refuses tokens without a configured pool, and settlement mint must be set', async () => {
  await assert.rejects(orca({ ORCA_QUOTE_MINT: B }).quote(A, '1000'), (e) => e.code === 'QUOTE_INVALID')
  await assert.rejects(orca({}).quote(A, '1000'), (e) => e.code === 'CONFIG')
})
test('SWAP_PROVIDER=orca swaps quote/execute, defaults to devnet RPC, and maps traded mints', () => {
  const p = providers({ SWAP_PROVIDER: 'orca', ORCA_QUOTE_MINT: B, ORCA_TOKEN_MAP: `${A}:${B}:${P}` })
  assert.equal(p.swap.provider, 'orca')
  assert.equal(p.swap.network, 'devnet')
  assert.equal(p.swap.settleMint, B)
  assert.equal(p.swap.tradedMint(A), B)
  assert.equal(providers({}).swap.provider, 'jupiter')
})
