import { afterEach, expect, test } from 'bun:test'
import { ADDR, resetRpcCircuitBreakersForTest } from '../functions/api/_shared'
import { handlePrepareRoute, resetRouterDiscoveryCacheForTest } from '../functions/api/prepare-route'
import { clock, feeMint } from './_toroFeeRpc'

const real = globalThis.fetch
afterEach(() => { globalThis.fetch = real })
const COIN = '8DBGSYB2GZBHcWVnpUdMqyGhMxRbpo7nMFsaUPt7eLFq'

/** Serves toroSOL and its stake pool. Every other account is absent. `fail` lists methods the RPC refuses. */
function serve(fail: string[]) {
  resetRouterDiscoveryCacheForTest()
  resetRpcCircuitBreakersForTest()
  const pool = new Uint8Array(700), view = new DataView(pool.buffer)
  view.setBigUint64(258, 5_000_000_000n, true)
  view.setBigUint64(266, 4_000_000_000n, true)
  view.setBigUint64(274, 1114n, true)
  const accounts = new Map<string, [string, Uint8Array]>([
    [ADDR.STAKE_POOL, [ADDR.STAKE_POOL_PROGRAM, pool]],
    [ADDR.TORO_MINT, [ADDR.TOKEN_2022_PROGRAM, feeMint(500)]],
    ['SysvarC1ock11111111111111111111111111111111', ['Sysvar1111111111111111111111111111111111111', clock(1114)]],
  ])
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    const { id, method, params } = JSON.parse(String(init?.body ?? '{}'))
    const answer = (result: unknown) => Response.json({ jsonrpc: '2.0', id, result })
    if (fail.includes(method)) throw new Error('down')
    if (method === 'getProgramAccounts') return answer([])
    if (method === 'getEpochInfo') return answer({ epoch: 1114, absoluteSlot: 1, blockHeight: 1, slotIndex: 1, slotsInEpoch: 432_000 })
    if (method === 'getLatestBlockhash') return answer({ context: { slot: 1 }, value: { blockhash: COIN, lastValidBlockHeight: 1 } })
    if (method === 'getMultipleAccounts') return answer({ context: { slot: 1 }, value: params[0].map((k: string) => {
      const a = accounts.get(k)
      return a ? { owner: a[0], lamports: 1, data: [Buffer.from(a[1]).toString('base64'), 'base64'] } : null
    }) })
    if (String(_url).includes('coinbase')) return Response.json({ data: { amount: '100' }, price: '100' })
    throw new Error('down')
  }) as unknown as typeof fetch
}
const route = () => handlePrepareRoute({ RPC_URL: 'https://offline.invalid' } as any, { payer: ADDR.OPERATOR, inMint: ADDR.WSOL_MINT, outMint: COIN, amount: 0.05 })

test('a coin with no pool is "closed" only when every lookup answered', async () => {
  serve([])
  expect(await route()).toMatchObject({ readOnly: true, programClosed: true, quote: null })
})

test('a refused pool lookup is an error, not "closed"', async () => {
  serve(['getProgramAccounts'])
  await expect(route()).rejects.toThrow('could not be read on-chain')
})

test('a refused account read is an error, never a missing account or a 0% fee', async () => {
  serve(['getMultipleAccounts'])
  await expect(route()).rejects.toThrow('could not be read on-chain')
})
