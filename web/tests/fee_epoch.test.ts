import { afterEach, beforeEach, expect, test } from 'bun:test'
import { PublicKey } from '@solana/web3.js'
import { ADDR, resetRpcCircuitBreakersForTest } from '../functions/api/_shared'
import { handlePrepareLp } from '../functions/api/prepare-lp'
import { assertFeesAsQuoted, needsNewLook } from '../src/lib/nullable'
import { mergeFleetIntoCatalog, quoteOrcaDeposit } from '../src/lib/orcaLp'
import { feeMint } from './_toroFeeRpc'

// Synthetic rates on purpose: nothing may depend on today's fee.
const OLD = 730
const NEW = 240
const SWITCH = 2000
const env = { RPC_URL: 'https://node.test' } as any
const realFetch = globalThis.fetch
const reset = () => { globalThis.fetch = realFetch; resetRpcCircuitBreakersForTest() }
beforeEach(reset)
afterEach(reset)

const b64 = (d: Uint8Array): [string, string] => [Buffer.from(d).toString('base64'), 'base64']
const pool = () => {
  const d = new Uint8Array(653)
  new DataView(d.buffer).setUint16(41, 64, true)
  d.set(new PublicKey(ADDR.WSOL_MINT).toBytes(), 101)
  d.set(new PublicKey(ADDR.TORO_MINT).toBytes(), 181)
  return d
}
const solMint = () => { const d = new Uint8Array(82); d[44] = 9; d[45] = 1; return d }

/** Serves one pool whose toroSOL fee switches at epoch SWITCH. Counts simulations, the last step of a build. */
function chain(epoch: number) {
  const seen = { simulated: 0 }
  globalThis.fetch = (async (_u: unknown, init?: RequestInit) => {
    const q = JSON.parse(String(init!.body))
    const ok = (result: unknown) => Response.json({ jsonrpc: '2.0', id: q.id, result })
    const keys: string[] = q.params?.[0] ?? []
    if (q.method === 'getEpochInfo') return ok({ epoch })
    if (q.method === 'getLatestBlockhash') return ok({ value: { blockhash: ADDR.TORO_MINT } })
    if (q.method === 'getAccountInfo') return ok({ value: { owner: ADDR.TORO_MINT, data: b64(pool()) } })
    if (q.method === 'simulateTransaction') { seen.simulated++; return ok({ value: { err: null, unitsConsumed: 1, logs: [] } }) }
    if (q.method === 'getMultipleAccounts')
      return ok({ value: keys.map((k) =>
        k === ADDR.TORO_MINT ? { owner: ADDR.TOKEN_2022_PROGRAM, data: b64(feeMint(OLD, NEW, SWITCH)) }
        : k === ADDR.WSOL_MINT ? { owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', data: b64(solMint()) } : null) })
    throw new Error('unexpected ' + q.method)
  }) as unknown as typeof fetch
  return seen
}
const deposit = (quotedFeeBpsB?: number | null) =>
  handlePrepareLp(env, {
    action: 'open_and_deposit', payer: ADDR.OPERATOR, poolAddress: ADDR.ORCA_SOL_POOL, positionMint: ADDR.USDC_MINT,
    tickLower: -640, tickUpper: 640, liquidity: '1000', tokenMaxA: '10', tokenMaxB: '10', quotedFeeBpsA: 0, quotedFeeBpsB,
  })

test('a deposit sized before the epoch switch is refused after it, and the new fee is stated', async () => {
  const before = chain(SWITCH - 1)
  expect((await deposit(OLD)).simulation.ok).toBe(true)
  expect(before.simulated).toBe(1)
  reset()
  const after = chain(SWITCH)
  await expect(deposit(OLD)).rejects.toThrow('changed from 7.3% to 2.4%')
  expect(after.simulated).toBe(0)
  expect((await deposit(NEW)).simulation.ok).toBe(true)
})

test('an unread epoch builds nothing', async () => {
  chain(null as any)
  const serve = globalThis.fetch
  globalThis.fetch = (async (u: any, init: any) => {
    if (JSON.parse(init.body).method === 'getEpochInfo') throw new Error('down')
    return serve(u, init)
  }) as any
  await expect(deposit(OLD)).rejects.toThrow()
})

test('a measured zero fee that becomes a real one is a change', () => {
  expect(() => assertFeesAsQuoted([0, 0], [0, NEW])).toThrow('from 0% to 2.4%')
  expect(() => assertFeesAsQuoted([0, NEW], [0, NEW])).not.toThrow()
})

test('a worse trade than the one on screen is shown again before signing', () => {
  expect(needsNewLook(100, 99, 150)).toBe(false) // within accepted slippage
  expect(needsNewLook(100, 104, 150)).toBe(false) // better
  expect(needsNewLook(100, 98, 150)).toBe(true)
  for (const unread of [null, undefined, NaN]) {
    expect(needsNewLook(unread, 100, 150)).toBe(true)
    expect(needsNewLook(100, unread, 150)).toBe(true)
  }
})

test('a listed pool without a live price has no quote, even when both fees are known', () => {
  const row = { pool: 'fleetOnly', config: 'c', pair: 'NGU/USDC', mintA: '8wZuSE7bRc43QLR1eWEtK7HtqYjTEUxwMmqqNoZciyrB', mintB: ADDR.USDC_MINT, tvlUsd: 29, tickSpacing: 64, feeRate: 300, protoRate: 2500 }
  const pool = mergeFleetIntoCatalog([], [row as any])[0]!
  expect([pool.t22FeeBpsA === null, pool.t22FeeBpsB === null]).toEqual([false, false])
  const quote = (sqrtPrice: string) => quoteOrcaDeposit({
    pool: { ...pool, sqrtPrice }, tickLower: -640, tickUpper: 640, inputAmountA: 1, inputAmountB: 1, inputAnchor: 'A',
    slippageBps: 150, autoMintToroSol: false, navSol: 3, solUsd: 50, vol24hUsd: null,
  })
  expect(quote(pool.sqrtPrice)).toMatchObject({ quotable: false, liquidity: 0n, tokenMaxA: 0n, tokenMaxB: 0n })
  expect(quote((2n ** 64n).toString()).liquidity > 0n).toBe(true)
})
