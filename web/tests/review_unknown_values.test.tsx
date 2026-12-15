// Review findings on top of unknown_values.test.tsx: each case failed on the pinned owner candidate.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { resolveDynamicOgTags } from '../functions/api/_ogInject'
import { ADDR } from '../functions/api/_shared'
import { handleGetPortfolio, resetPortfolioCacheForTest } from '../functions/api/portfolio'
import { resetLiveSpotNavCacheForTest } from '../functions/api/_candlesEngine'
import { resetProtocolDiscoveryCacheForTest } from '../functions/api/_protocolDiscovery'
import { resetAssetsCacheForTest } from '../functions/api/assets'
import { handlePrepareCreate } from '../functions/api/prepare-create'
import { getIndexerStore, resetMemoryIndexerStoreForTest } from '../functions/api/_indexerStore'
import { handleGetCandles, resetCandlesCacheForTest } from '../functions/api/candles'
import { hydrateFleetOnChain } from '../functions/api/fleet'
import { sanitizeNavHistory } from '../functions/api/fleetAdapter'
import { YieldStrip } from '../src/components/YieldStrip'
import { LaunchpadStatsStrip } from '../src/components/WrapLaunchpadViews'
import { resolveFallbackTokenOption } from '../src/lib/protocolTx'

const realFetch = globalThis.fetch
const dead = { RPC_URL: 'http://127.0.0.1:1' } as any
const reset = () => {
  globalThis.fetch = realFetch
  resetMemoryIndexerStoreForTest()
  resetCandlesCacheForTest()
  resetPortfolioCacheForTest()
  resetAssetsCacheForTest()
  resetLiveSpotNavCacheForTest()
  resetProtocolDiscoveryCacheForTest()
}
beforeEach(reset)
afterEach(reset)

/** An RPC that answers, with the accounts the code asks for missing. */
const rpc = (answers: Record<string, (params: any[]) => unknown>) => {
  globalThis.fetch = (async (_u: unknown, init?: RequestInit) => {
    const q = init?.body ? JSON.parse(String(init.body)) : null
    const answer = q && answers[q.method]
    if (!answer) throw new Error('down')
    return Response.json({ jsonrpc: '2.0', id: q.id, result: answer(q.params) })
  }) as any
}

describe('transactions and totals', () => {
  test('a launch pool is never priced from a fixed NAV or SOL price', async () => {
    rpc({
      getLatestBlockhash: () => ({ value: { blockhash: ADDR.OPERATOR, lastValidBlockHeight: 1 } }),
      getMultipleAccounts: ([keys]) => ({ value: keys.map(() => null) }),
    })
    const launch = (over: object) =>
      handlePrepareCreate(dead, { creator: ADDR.OPERATOR, name: 'Test', symbol: 'TST', bootstrapPool: true, seedSol: 1, ...over } as any)
    expect(launch({ mode: 'lst', aggroPreset: 'chill' })).rejects.toThrow('could not be read')
    expect(launch({ mode: 'wrap', underlyingMint: ADDR.USDC_MINT, aggroPreset: 'chill' })).rejects.toThrow('could not be read')
  })

  test('portfolio totals are unknown when held tokens cannot be priced', async () => {
    const held = { account: { data: { parsed: { info: { mint: ADDR.STAKE_POOL, tokenAmount: { uiAmount: 5, amount: '5000000000', decimals: 9 } } } } } }
    const answers = (accounts: unknown[]) => ({
      getBalance: () => ({ value: 2_000_000_000 }),
      getTokenAccountsByOwner: ([, f]: any[]) => ({ value: f.programId === ADDR.TOKEN_2022_PROGRAM ? accounts : [] }),
    })
    rpc(answers([held]))
    expect((await handleGetPortfolio(dead, ADDR.OPERATOR)).summary.totalFloorValueSol).toBeNull()
    resetPortfolioCacheForTest()
    rpc(answers([]))
    expect((await handleGetPortfolio(dead, ADDR.OPERATOR)).summary.totalFloorValueSol).toBe(2)
  })
})

describe('stored and stale NAV', () => {
  test('the toroSOL link preview never advertises the stored placeholder NAV', async () => {
    const og = await resolveDynamicOgTags(`/token/${ADDR.TORO_MINT}`, dead)
    expect(`${og!.title} ${og!.description}`).not.toMatch(/1\.0000 SOL|\+0\.00%/)
  })

  test('a measured NAV still shows in the link preview', async () => {
    await getIndexerStore(dead).upsertAsset({ mint: ADDR.TORO_MINT, navFloor: 3.28, spotPrice: 3.3 })
    expect((await resolveDynamicOgTags(`/token/${ADDR.TORO_MINT}`, dead))!.title).toContain('3.2800 SOL Floor')
  })

  test('fleet NAV from an old snapshot is unknown when the chain cannot be read', async () => {
    globalThis.fetch = (async () => { throw new Error('down') }) as any
    const base = (updatedAt?: string) => ({ updatedAt, summary: { navSol: 2.17, navGainPct: 117 }, pools: [] })
    const old = await hydrateFleetOnChain(dead, base('2026-11-01T00:00:00Z'), null)
    expect(old.summary).toMatchObject({ navSol: null, navGainPct: null })
    expect((await hydrateFleetOnChain(dead, base(undefined), null)).summary.navSol).toBeNull()
    const recent = await hydrateFleetOnChain(dead, base(new Date(Date.now() - 60_000).toISOString()), null)
    expect(recent.summary.navSol).toBe(2.17)
  })

  test('NAV history keeps a measured drop', () => {
    const h = sanitizeNavHistory([
      { ts: '2026-12-01T00:00:00Z', navSol: 3.3, fills: 1 },
      { ts: '2026-12-02T00:00:00Z', navSol: 3.2, fills: 2 },
    ])
    expect(h.map((p) => p.navSol)).toEqual([3.3, 3.2])
  })
})

describe('unknown on screen', () => {
  const strip = (supplyDrift: number | null) =>
    renderToStaticMarkup(<YieldStrip state={{ backing: { supplyDrift } } as any} navSol={3.28} solUsd={55} />)
  test('supply drift: unread is a dash, measured zero is zero', () => {
    expect(strip(0)).toContain('0 drift')
    expect(strip(null)).not.toContain('0 drift')
  })

  test('best boost: no known value is a dash, not +0.0%', () => {
    const html = (navSol: number | null) => renderToStaticMarkup(<LaunchpadStatsStrip dishes={[]} navSol={navSol} />)
    expect(html(null)).not.toContain('0.0%')
    expect(html(1)).toContain('0.0%')
  })

  test('a token missing from the catalog has no price', () => {
    expect(resolveFallbackTokenOption('So11111111111111111111111111111111111111113', [])).toMatchObject({ usdPrice: null, solPerToken: null })
  })
})

describe('candle route input', () => {
  const row = { time: 1_796_999_400, open: 3, high: 3.1, low: 2.9, close: 3, volSol: 1 }
  const read = (over: object, candles: unknown[] = [row]) =>
    handleGetCandles(
      { ...dead, ATLAS: { fetch: async () => Response.json({
        version: 'atlas.candles.v1', status: 'ok', reason: null, mint: ADDR.TORO_MINT, tf: '15m', source: 'geckoterminal',
        verification: 'single-source', observedAt: new Date().toISOString(), lastTradeAt: null, candles, ...over }) } } as any,
      { tf: '15m' },
    )
  test('a broken row is refused, never repaired into a price', async () => {
    expect((await read({})).status).toBe('ok')
    for (const bad of [{ ...row, close: null }, { ...row, volSol: undefined }, { ...row, low: 0 }, { ...row, high: 2 }]) {
      resetCandlesCacheForTest()
      expect(await read({}, [bad])).toMatchObject({ status: 'unavailable', reason: 'atlas_contract', candles: [] })
    }
    resetCandlesCacheForTest()
    expect((await read({}, [row, row])).status).toBe('unavailable')
  })
  test('an observation from the future is not fresh data', async () => {
    expect((await read({ observedAt: new Date(Date.now() + 3600_000).toISOString() })).status).toBe('unavailable')
  })
})
