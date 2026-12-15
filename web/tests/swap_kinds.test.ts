import { describe, expect, test } from 'bun:test'
import { decodeSolanaTransaction } from '../functions/api/_anchorDecoder'
import { ADDR, resolveRpcEndpoints, resolveWsEndpoints } from '../functions/api/_shared'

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
