// Unknown is null all the way from the read to the screen. Zero always means a measured zero.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { ADDR, fetchSolUsd, requireStakePoolNav, resetSolUsdCacheForTest } from '../functions/api/_shared'
import { backingInSol, wrapNav } from '../functions/api/_protocolDiscovery'
import { sanitizeNavHistory } from '../functions/api/fleetAdapter'
import { getIndexerStore, resetMemoryIndexerStoreForTest } from '../functions/api/_indexerStore'
import { handleGetMintInfo } from '../functions/api/mint-info'
import { handleGetPortfolio, resetPortfolioCacheForTest } from '../functions/api/portfolio'
import { handlePrepareRoute } from '../functions/api/prepare-route'
import { handlePrepareWrapTrade } from '../functions/api/prepare-wrap-trade'
import { HolderLeaderboard } from '../src/components/HolderLeaderboard'
import { NavCurveChart } from '../src/components/NavCurveChart'
import { formatUsd } from '../src/lib/constants'
import { byKnownDesc, derive, finiteOrNull, firstKnown, show } from '../src/lib/nullable'
import { CURATED_ORCA_POOLS, fetchLiveLpPools, quoteOrcaDeposit } from '../src/lib/orcaLp'

const realFetch = globalThis.fetch
const realNow = Date.now
const dead = { RPC_URL: 'http://127.0.0.1:1' } as any
const WALLET = ADDR.OPERATOR
const USER = 'So11111111111111111111111111111111111111112'

beforeEach(() => resetSolUsdCacheForTest())
afterEach(() => {
  globalThis.fetch = realFetch
  Date.now = realNow
  resetSolUsdCacheForTest()
  resetPortfolioCacheForTest()
  resetMemoryIndexerStoreForTest()
})
const down = () => { globalThis.fetch = (async () => { throw new Error('down') }) as any }

describe('null math', () => {
  test('missing inputs never become zero', () => {
    for (const v of [null, undefined, '', 'x', NaN, Infinity, false]) expect(finiteOrNull(v)).toBeNull()
    expect(finiteOrNull(0)).toBe(0)
    expect(finiteOrNull('0')).toBe(0)
    expect(derive([2, null], (a, b) => a * b)).toBeNull()
    expect(derive([2, 0], (a, b) => a * b)).toBe(0)
    expect(derive([2, 0], (a, b) => a / b)).toBeNull()
  })

  test('a real zero beats a later candidate and sorts above unknown', () => {
    expect(firstKnown(null, 0, 5)).toBe(0)
    expect([null, 0, 3].sort(byKnownDesc)).toEqual([3, 0, null])
  })

  test('zero prints as zero, unknown prints as a dash', () => {
    expect(formatUsd(0)).toBe('$0.00')
    expect(formatUsd(null)).toBe('—')
    expect(show(0, (n) => n.toFixed(2))).toBe('0.00')
    expect(show(null, (n) => n.toFixed(2))).toBe('—')
  })
})

describe('NAV and TVL reads', () => {
  test('a token count is never reported as SOL', () => {
    expect(backingInSol(ADDR.USDC_MINT, 100, 50, 3)).toBe(2)
    expect(backingInSol(ADDR.USDC_MINT, 100, null, 3)).toBeUndefined()
    expect(backingInSol(ADDR.TORO_MINT, 2, 50, null)).toBeUndefined()
    expect(backingInSol('Other', 1000, 50, 3)).toBeUndefined()
    expect(backingInSol('Other', 0, null, null)).toBe(0)
  })

  test('an unread wrap vault has no NAV; an empty one has its on-chain start of 1', () => {
    expect(wrapNav(false, 0n, 0n)).toBeUndefined()
    expect(wrapNav(true, 0n, 0n)).toBe(1)
  })

  test('NAV history keeps missing TVL unknown and real zero as zero', () => {
    const out = sanitizeNavHistory([
      { ts: '2026-12-01T00:00:00Z', navSol: 2, fills: 1 },
      { ts: '2026-12-02T00:00:00Z', navSol: 2.1, tvlSol: 0, fills: 2 },
      { ts: '2026-12-03T00:00:00Z', tvlSol: 9, fills: 3 },
    ])
    expect(out.map((p) => p.tvlSol)).toEqual([null, 0])
  })

  test('a measured zero TVL replaces an older value; a patch without TVL leaves it alone', async () => {
    const store = getIndexerStore(dead)
    await store.upsertAsset({ mint: 'T', navFloor: 1.2, spotPrice: 1.2, tvlSol: 9 })
    expect((await store.upsertAsset({ mint: 'T', navFloor: 1.2 })).tvlSol).toBe(9)
    expect((await store.upsertAsset({ mint: 'T', tvlSol: 0 })).tvlSol).toBe(0)
  })
})

describe('missing and stale inputs', () => {
  test('SOL/USD reuses a recent measurement, then fails; there is no fixed price', async () => {
    down()
    expect(fetchSolUsd()).rejects.toThrow('unavailable')
    globalThis.fetch = (async () => Response.json({ [ADDR.WSOL_MINT]: { usdPrice: 57 } })) as any
    expect(await fetchSolUsd()).toBe(57)
    down()
    const t = realNow()
    Date.now = () => t + 5 * 60_000
    expect(await fetchSolUsd()).toBe(57)
    Date.now = () => t + 11 * 60_000
    expect(fetchSolUsd()).rejects.toThrow('unavailable')
  })

  test('quotes and transactions refuse without a live NAV', async () => {
    for (const bad of [null, undefined, { navSol: 0 }, { navSol: NaN }]) expect(() => requireStakePoolNav(bad)).toThrow('unavailable')
    expect(requireStakePoolNav({ navSol: 3.28 })).toBe(3.28)
    down()
    for (const run of [
      () => handlePrepareRoute(dead, { inMint: ADDR.WSOL_MINT, outMint: ADDR.TORO_MINT, amount: 1, quoteOnly: true } as any),
      () => handlePrepareWrapTrade(dead, { action: 'cook', mint: ADDR.TORO_MINT, amount: 1, quoteOnly: true } as any),
      () => handlePrepareWrapTrade(dead, { action: 'uncook', mint: ADDR.TORO_MINT, amount: 1, quoteOnly: true } as any),
    ]) {
      const r: any = await run().catch((e) => ({ ok: false, error: String(e) }))
      expect(r.ok).not.toBe(true)
      expect(r.quote?.netOut ?? r.quote?.netOutPostT22 ?? null).toBeNull()
    }
  })

  test('an unread wallet is an error, not an empty portfolio', async () => {
    down()
    expect(handleGetPortfolio(dead, WALLET)).rejects.toThrow('could not be read')
  })

  test('LP pools that cannot be read are null, not the static catalog', async () => {
    down()
    expect(await fetchLiveLpPools()).toBeNull()
    expect(CURATED_ORCA_POOLS.every((p) => p.tvlUsd === null)).toBe(true)
  })

  test('LP fee estimates need a measured volume; zero volume earns zero', () => {
    const pool = { ...CURATED_ORCA_POOLS.find((p) => p.tier === 'FLAGSHIP_SOL_TORO')!, liquidity: '1000000000', t22FeeBpsA: 0, t22FeeBpsB: 500 }
    const q = (vol24hUsd: number | null) =>
      quoteOrcaDeposit({
        pool, tickLower: pool.tickCurrent - 800, tickUpper: pool.tickCurrent + 800, inputAmountA: 1, inputAmountB: 0.3,
        inputAnchor: 'A', slippageBps: 100, autoMintToroSol: false, navSol: 3.28, solUsd: 57, vol24hUsd,
      } as any)
    expect(q(null)).toMatchObject({ estDailyFeesUsd: null, estAprPct: null })
    expect(q(0)).toMatchObject({ estDailyFeesUsd: 0, estAprPct: 0 })
    expect(q(1000).estDailyFeesUsd!).toBeGreaterThan(0)
  })
})

describe('rendered text', () => {
  const holder = (over: object) => ({
    owner: USER, amount: 2, sharePct: 10, rank: 1, role: 'human', isPool: false, isOperator: false, ...over,
  })
  const board = (navSol: number | null, over: object = {}) =>
    renderToStaticMarkup(<HolderLeaderboard state={{ holders: [holder(over)] } as any} navSol={navSol} />)

  test('holder value is a dash without NAV and a number with it', () => {
    expect(board(null)).toContain('— SOL')
    expect(board(null)).not.toContain('0.000 SOL</div>')
    expect(board(3)).toContain('6.000 SOL')
    expect(board(null, { solValue: 0 })).toContain('0.000 SOL')
  })

  test('NAV chart draws measured points only', () => {
    const chart = (points: any[]) =>
      renderToStaticMarkup(
        <NavCurveChart points={points} liveNavSol={null} liveNavGainPct={null} liveTvlSol={null} liveFills={0} velocityBpsPerDay={null} />,
      )
    expect(chart([])).toContain('NAV HISTORY UNAVAILABLE')
    expect(chart([])).not.toContain('<path')
    const html = chart([
      { ts: '2026-12-01T00:00:00Z', navSol: 2, pctFloor: 100, tvlSol: null, fills: 0 },
      { ts: '2026-12-02T00:00:00Z', navSol: 2.1, pctFloor: 110, tvlSol: null, fills: 0 },
    ])
    expect(html).toContain('—')
    expect(html).not.toContain('NaN')
  })
})

test('a coin that is not a wrap has no backing, never a default 1.0', async () => {
  const real = globalThis.fetch
  globalThis.fetch = (async (_u: unknown, init?: RequestInit) => {
    const q = init?.body ? JSON.parse(String(init.body)) : null
    if (q?.method !== 'getAccountInfo' && q?.method !== 'getMultipleAccounts') throw new Error('down')
    const mint = new Uint8Array(82)
    mint[36] = 1 // supply
    mint[44] = 6
    mint[45] = 1
    const acc = { owner: ADDR.TOKEN_PROGRAM, data: [btoa(String.fromCharCode(...mint)), 'base64'] }
    const value = q.method === 'getAccountInfo' ? (q.params[0] === ADDR.USDC_MINT ? acc : null) : q.params[0].map((k: string) => (k === ADDR.USDC_MINT ? acc : null))
    return Response.json({ jsonrpc: '2.0', id: q.id, result: { value } })
  }) as any
  try {
    const info = (await handleGetMintInfo({ RPC_URL: 'http://127.0.0.1:1' } as any, ADDR.USDC_MINT)) as any
    expect(info).toMatchObject({ found: true, isWrapVault: false, backing: null })
  } finally {
    globalThis.fetch = real
  }
})
