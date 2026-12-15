import { describe, expect, test } from 'bun:test'
import { decodeSolanaTransaction } from '../functions/api/_anchorDecoder'
import { ADDR, resetRpcCircuitBreakersForTest, resolveRpcEndpoints, resolveWsEndpoints, rpcCall } from '../functions/api/_shared'

const ME = '331nEBz4i3XjyaUHVyHnpw9xBoW7D6P1qMPnUPd76Mth'
const POOL = 'PoolAuthority1111111111111111111111111111111'
const enhanced = (over: Record<string, unknown> = {}) => ({
  signature: 'sig',
  feePayer: ME,
  timestamp: 1_797_300_000,
  type: 'UNKNOWN',
  tokenTransfers: [{ mint: ADDR.TORO_MINT, tokenAmount: 1, fromUserAccount: POOL, toUserAccount: ME, toTokenAccount: 'x' }],
  nativeTransfers: [{ amount: 2.2e9 }],
  accountData: [{ account: ADDR.ORCA_SOL_POOL }],
  ...over,
})
const run = (tx: unknown) => {
  const r = decodeSolanaTransaction(tx as never, { currentNavSol: 2.2, solUsd: 70 } as never)
  return { kind: r.events[0]?.kind, swapTick: r.candleTick?.isSwap === true }
}

describe('swap, transfer and liquidity are told apart', () => {
  test('an Orca swap from the enhanced feed, which has no logs, is a swap', () => {
    expect(run(enhanced())).toEqual({ kind: 'SWAP', swapTick: true })
  })
  test('a plain wallet transfer is not a trade', () => {
    expect(run(enhanced({ accountData: [], nativeTransfers: [] }))).toEqual({ kind: 'TRANSFER', swapTick: false })
  })
  test('adding liquidity moves both legs through the pool and is still not a trade', () => {
    for (const type of ['ADD_LIQUIDITY', 'WITHDRAW_LIQUIDITY', 'OPEN_POSITION', 'COLLECT_FEES'])
      expect(run(enhanced({ type })).swapTick).toBe(false)
    const logs = { meta: { logMessages: ['Program log: Instruction: IncreaseLiquidityV2'] } }
    expect(run(enhanced(logs)).swapTick).toBe(false)
  })
  test('a swap with logs is still a swap', () => {
    expect(run(enhanced({ meta: { logMessages: ['Program log: Instruction: SwapV2'] } }))).toEqual({ kind: 'SWAP', swapTick: true })
  })
})

test('Helius and leorpc are in neither the RPC nor the WebSocket list', () => {
  const env = { HELIUS_API_KEY: 'k', HELIUS_RPC_URL: 'https://mainnet.helius-rpc.com/?api-key=k', RPC_URL: 'https://mainnet.helius-rpc.com/?api-key=k' } as never
  const all = [...resolveRpcEndpoints(env), ...resolveWsEndpoints(env)]
  expect(all.length).toBeGreaterThan(1)
  expect(all.filter((u) => /helius|leorpc/.test(u))).toEqual([])
})

test('Helius is asked last, and only for old transactions the public nodes dropped', async () => {
  const real = globalThis.fetch
  const asked: string[] = []
  globalThis.fetch = (async (input: unknown, init?: { body?: unknown }) => {
    const url = String((input as { url?: string })?.url ?? input)
    if (!String(init?.body ?? '').includes('"method"')) return new Response('{}', { status: 404 })
    asked.push(new URL(url).hostname)
    if (url.includes('mainnet-beta')) return new Response('', { status: 403 })
    return Response.json({ jsonrpc: '2.0', id: 1, result: url.includes('helius') ? { slot: 7 } : null })
  }) as typeof fetch
  try {
    const env = { HELIUS_RPC_URL: 'https://mainnet.helius-rpc.com/?api-key=k' } as never
    resetRpcCircuitBreakersForTest()
    expect(await rpcCall<{ slot: number }>(env, 'getTransaction', ['sig'], (t) => t !== null)).toEqual({ slot: 7 })
    expect(asked[0]).not.toContain('helius')
    asked.length = 0
    resetRpcCircuitBreakersForTest()
    await rpcCall(env, 'getSlot')
    await rpcCall(env, 'getTransaction', ['sig'])
    expect(asked.length).toBeGreaterThan(0)
    expect(asked.some((h) => h.includes('helius'))).toBe(false)
  } finally {
    globalThis.fetch = real
    resetRpcCircuitBreakersForTest()
  }
})
