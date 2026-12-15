import { afterEach, describe, expect, test } from 'bun:test'
import { PublicKey } from '@solana/web3.js'
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { ADDR } from '../functions/api/_shared'
import { buildLiveFleetFallback, DEFAULT_LOCKED_LPS, hydrateFleetOnChain } from '../functions/api/fleet'
import { adaptFleetTelemetry } from '../functions/api/fleetAdapter'
import { FleetArbTab } from '../src/components/FleetArbTab'
import { normalizeLaunchedAsset } from '../src/lib/api'
import { CHAIN } from '../src/lib/constants'
import {
  bountySplit, clockOffset, readFleetReply, fleetAnnouncement, fleetCounts, fleetNav, fleetStatus, listedPositions, readFleetSnapshot, reportedFills,
  reportedNavHistory, reportedPoolTvl, signedActions, withPoolNames,
} from '../src/lib/fleetDisplay'

// Synthetic values only. Network access is replaced, never used.
const realFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = realFetch })
const iso = (ms: number) => new Date(ms).toISOString()
const clone = <T,>(v: T): T => structuredClone(v)

const poolA = ADDR.ORCA_SOL_POOL, poolB = ADDR.ORCA_USDC_POOL
const rig = (pool: string, over = {}) => ({
  pool, mintA: CHAIN.WSOL_MINT, mintB: CHAIN.TORO_MINT, feeRate: 1234, feeBps: 12.34,
  protoRate: 2500, protoPct: 25, liquidity: '5', active: true, ...over,
})
const payload = (over = {}, at = Date.now()) => ({
  source: 'onchain-live', onChainHydratedAt: iso(at), baselineSource: 'do', summary: {},
  kingmaker: { sidePoolTiers: [] }, kingmakerRigs: [rig(poolA), rig(poolB, { liquidity: '0', active: false })], ...over,
}) as any
const read = (over = {}, failed = false) => { const now = Date.now(); return readFleetSnapshot(payload(over, now), failed, now) }

const render = (fleet: any, props = {}) => renderToStaticMarkup(
  <FleetArbTab clockOffsetMs={0} fleet={fleet} state={null} loading={false} error={null} onRefresh={() => {}} subview="dials" totalToroRigs={51} {...props} />)
// Every constant the old shell or the producer could show in place of a reading.
const invented = /\b(?:384|331 |1,?554|1,?539|1,?530|2,?066|1,?867|2,?484|178\+|130\+?|137\+?|108)\b|\b51\b|3\.2849|228\.5|23\.69|8\.42|98\.8|99%|RIGS LIVE|ENGINES LIVE|4\/4|60% Burn|40% LP|1\.50%|10% Sink|2\.96bp|\$(?:950|140|48|587)\b|NaN|Infinity|undefined/

/** Account bytes for the producer's own parsers. */
function chain(whirlpools: Record<string, { fee: number; proto: number; liquidity: bigint }>) {
  const accounts = new Map<string, Uint8Array>()
  const pool = new Uint8Array(700), view = new DataView(pool.buffer)
  view.setBigUint64(258, 5_000_000_000n, true)
  view.setBigUint64(266, 4_000_000_000n, true)
  accounts.set(ADDR.STAKE_POOL, pool)
  for (const [address, w] of Object.entries(whirlpools)) {
    const d = new Uint8Array(653), v = new DataView(d.buffer)
    v.setUint16(41, 8, true); v.setUint16(45, w.fee, true); v.setUint16(47, w.proto, true)
    v.setBigUint64(49, w.liquidity, true); v.setBigUint64(73, 1n, true)
    d.set(new PublicKey(ADDR.WSOL_MINT).toBytes(), 101); d.set(new PublicKey(ADDR.TORO_MINT).toBytes(), 181)
    accounts.set(address, d)
  }
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    if (!init?.body) return new Response('', { status: 503 })
    const call = JSON.parse(String(init.body))
    if (call.method !== 'getMultipleAccounts') return new Response('', { status: 503 })
    const value = call.params[0].map((k: string) => accounts.has(k)
      ? { data: [Buffer.from(accounts.get(k)!).toString('base64'), 'base64'], lamports: 1 } : null)
    return Response.json({ jsonrpc: '2.0', id: call.id, result: { context: { slot: 1 }, value } })
  }) as unknown as typeof fetch
}
const env = { HELIUS_RPC_URL: 'https://offline.invalid', RPC_URL: 'https://offline.invalid' } as any

describe('the real producer, offline', () => {
  test('telemetry without figures yields nothing, although the API still fills its counts', () => {
    const adapted = adaptFleetTelemetry({ headline: {}, meta: { updatedAt: iso(Date.now()) } }, null, null, null)
    expect(adapted.summary).toMatchObject({ totalConfigs: 384, activePools: 130, totalFleetTvlUsd: null, navSol: null })
    adapted.baselineSource = 'do'
    const now = Date.now()
    for (const doc of [adapted, { ...adapted, source: 'onchain-live', onChainHydratedAt: iso(now) }]) {
      expect(readFleetSnapshot(doc, false, now)).toBeNull()
      expect(reportedNavHistory(doc, now)).toEqual([])
      expect(reportedFills(doc, now)).toEqual([])
      expect(signedActions(doc)).toEqual([])
      expect(listedPositions(doc)).toEqual([])
      expect(render(doc)).not.toMatch(invented)
    }
  })

  test('a chain read passes through: active, true zero liquidity and true zero fee', async () => {
    chain({
      [ADDR.ORCA_SOL_POOL]: { fee: 777, proto: 2500, liquidity: 9n },
      [ADDR.ORCA_USDC_POOL]: { fee: 0, proto: 0, liquidity: 0n },
    })
    const adapted = adaptFleetTelemetry({ headline: {}, meta: { updatedAt: iso(Date.now()) } }, null, null, null)
    const doc = await hydrateFleetOnChain(env, adapted, null)
    expect(doc.source).toBe('onchain-live')
    const snapshot = readFleetSnapshot(doc, false, Date.now())!
    expect(snapshot.pools.map(p => [p.pool, p.active, p.feeBps, p.protoPct]).sort()).toEqual([
      [ADDR.ORCA_SOL_POOL, true, 7.77, 25], [ADDR.ORCA_USDC_POOL, false, 0, 0],
    ].sort())
    // Every other core pool still says LIVE FILLING in this payload. None may be counted.
    expect(doc.kingmaker.sidePoolTiers.filter((t: any) => t.status === 'LIVE FILLING').length).toBeGreaterThan(2)
    expect(fleetCounts(snapshot)).toEqual({ rigs: { active: 1, read: 2 }, rake: { max: 1, read: 2 } })
    const html = render(doc)
    expect(html).toContain('1 of 2 toroSOL pools active')
    expect(html).toContain('7.77 bp')
    expect(html).toContain('>0 bp<')
    expect(html).not.toMatch(invented)
  })

  test('RPC failure and the built-in cold fallback are unavailable', async () => {
    globalThis.fetch = (async () => new Response('', { status: 503 })) as unknown as typeof fetch
    const cold = await buildLiveFleetFallback(env) as any
    cold.baselineSource = 'fallback'
    expect(cold.pools.length).toBeGreaterThan(5)
    for (const doc of [cold, { ...cold, source: 'onchain-live', onChainHydratedAt: iso(Date.now()) }]) {
      expect(readFleetSnapshot(doc, false, Date.now())).toBeNull()
      expect(reportedNavHistory(doc, Date.now())).toEqual([])
      const html = render(doc)
      expect(html).toContain('Pool data unavailable')
      expect(html).not.toContain('pools active')
      expect(html).not.toMatch(invented)
    }
  })
})

describe('snapshot boundary', () => {
  test('missing and malformed replies never become zero', () => {
    const now = Date.now()
    for (const bad of [null, undefined, [], 'x', 7, {}, { error: 'x' }, payload({ kingmakerRigs: null }), payload({ kingmakerRigs: [] }),
      payload({ kingmakerRigs: [null, 3, 'x', []] }), payload({ source: 'rpc-fallback' }), payload({ error: 'partial' }),
      payload({ onChainHydratedAt: undefined }), payload({ onChainHydratedAt: 'oops' }), payload({}, now + 60_000)]) {
      const snapshot = readFleetSnapshot(bad, false, now)
      expect(snapshot).toBeNull()
      expect(fleetCounts(snapshot)).toEqual({ rigs: null, rake: null })
    }
    for (const over of [{ pool: 'short' }, { liquidity: undefined }, { liquidity: 5 }, { liquidity: '-1' }, { liquidity: String(1n << 128n) },
      { feeRate: null }, { feeRate: '1234' }, { feeBps: NaN }, { feeBps: 99 }, { protoRate: undefined }, { protoPct: 12 },
      { active: false }, { active: 'yes' }]) {
      expect(read({ kingmakerRigs: [rig(poolA, over)] })).toBeNull()
    }
  })

  test('partial replies keep good rows and count only those', () => {
    const snapshot = read({ kingmakerRigs: [rig(poolA), rig(poolB, { feeRate: undefined })] })
    expect(fleetCounts(snapshot)).toEqual({ rigs: { active: 1, read: 1 }, rake: { max: 1, read: 1 } })
  })

  test('conflicting readings of one pool remove it, and a third cannot restore it', () => {
    const conflict = rig(poolA, { feeRate: 200, feeBps: 2 })
    expect(read({ kingmakerRigs: [rig(poolA), conflict, rig(poolA), rig(poolB)] })?.pools.map(p => p.pool)).toEqual([poolB])
    const dropIn = (over = {}) => ({ empireEngines: { dropInFactory: { rigs: [
      { pool: poolA, pair: 'A / toroSOL', kind: 'toro_bridge', feeBps: 12.3, activeOnChain: true, status: 'live', ...over }] } } })
    expect(read(dropIn())?.pools).toHaveLength(2)
    expect(read(dropIn({ activeOnChain: false }))?.pools.map(p => p.pool)).toEqual([poolB])
    // A listed pool marked live without a chain read is not evidence.
    expect(read({ kingmakerRigs: [], ...dropIn({ activeOnChain: undefined }) })).toBeNull()
  })

  test('true zero active pools is shown as zero', () => {
    const doc = payload({ kingmakerRigs: [rig(poolB, { liquidity: '0', active: false })] })
    expect(render(doc)).toContain('0 of 1 toroSOL pools active')
  })

  test('expired or failed refreshes are labelled stale and keep their original time', () => {
    const now = Date.now()
    expect(readFleetSnapshot(payload({}, now - 89_999), false, now)?.stale).toBe(false)
    const old = readFleetSnapshot(payload({}, now - 90_000), false, now)
    expect(old?.stale).toBe(true)
    expect(fleetStatus(old, false, now)).toBe('Stale · last read 1m ago')
    expect(read({}, true)?.stale).toBe(true)
    const html = render(payload({}, now), { error: 'Fleet HTTP 502' })
    expect(html).toContain('Stale · last read')
    expect(html).toContain('Last read active')
    expect(html).toContain('Retry')
  })
})

describe('NAV, history, fills and lists', () => {
  const state = (over = {}) => ({
    fetchedAt: iso(Date.now()), prices: { navSol: 1.25, solUsd: 100 },
    backing: { tvlSol: 5, poolTokenSupply: 4, transferFeeBps: 200 }, ...over,
  }) as any
  const nav = (st: unknown, fleet: unknown = null, now = Date.now()) => fleetNav(st, fleet, readFleetSnapshot(fleet, false, now), now)
  test('NAV comes from one coherent state reply', () => {
    expect(nav(state())).toEqual({ navSol: 1.25, gainPct: 25, tvlSol: 5, stale: false })
    expect(nav(null)).toBeNull()
    expect(nav(state({ prices: { navSol: null } }))).toBeNull()
    expect(nav(state({ fetchedAt: iso(Date.now() + 60_000) }))).toBeNull()
    expect(nav(state({ prices: { navSol: 1.2804 }, backing: { tvlSol: 6.417, poolTokenSupply: 5.011 } }))).toBeNull()
    expect(nav(state({ prices: { navSol: 0.9 }, backing: { tvlSol: 3.6, poolTokenSupply: 4 } }))?.gainPct).toBeCloseTo(-10)
  })
  test('a retained state keeps its measured NAV and is labelled stale, never current', () => {
    for (const over of [{ stale: true }, { fetchedAt: iso(Date.now() - 90_000) }]) {
      expect(nav(state(over))).toMatchObject({ navSol: 1.25, stale: true })
      const html = render(payload(), { state: { ...state(over), pools: { solToro: { tvlUsd: null } } } })
      expect(html).toContain('Stale NAV 1.2500 SOL')
      expect(html).toContain('Stale backing 5.00 SOL')
    }
  })
  test('without state, the fleet NAV is current only with a fresh chain read', () => {
    const summary = { navSol: 1.3 }
    expect(nav(null, payload({ summary }))).toMatchObject({ navSol: 1.3, tvlSol: null, stale: false })
    expect(nav(null, payload({ summary, source: 'rpc-fallback' }))).toMatchObject({ navSol: 1.3, stale: true })
    expect(nav(null, payload({ summary }, Date.now() - 90_000))?.stale).toBe(true)
    expect(nav(null, payload({ summary: { navSol: null } }))).toBeNull()
    expect(render(payload({ summary }))).not.toContain('Backing')
  })
  test('locked positions: unmeasured is a dash, measured zero is zero, built-in rows stay out', () => {
    const row = (over = {}) => ({ nftMint: poolA, pool: poolB, pair: 'P', tvlUsd: null, owedUsd: null, ...over })
    expect(render(payload({ lockedLps: [row()] }))).toContain('Value — · Owed —')
    expect(render(payload({ lockedLps: [row({ tvlUsd: 0, owedUsd: 0 })] }))).toContain('Value $0.00 · Owed $0.000')
    // The built-in Orca rows still carry fixed amounts such as $19.10.
    expect(DEFAULT_LOCKED_LPS.some(r => r.tvlUsd !== null)).toBe(true)
    expect(listedPositions({ lockedLps: DEFAULT_LOCKED_LPS })).toEqual([])
  })
  test('pool and fleet values show when reported and a dash when not', () => {
    expect([...reportedPoolTvl({ pools: [{ pool: poolA, tvlUsd: 0 }, { pool: poolB, tvlUsd: null }, { pool: 'x', tvlUsd: 5 }] })]).toEqual([[poolA, 0]])
    const pools = [{ pool: poolB, tvlUsd: 321 }]
    expect(render(payload({ pools }), { subview: 'heatmap' })).toContain('$321')
    const own = ADDR.ORCA_TIER0_POOL
    const assets = [{ ...normalizeLaunchedAsset({ mint: poolB, torosolPool: own, symbol: 'X' })!, tvlSol: 2 }]
    const priced = { ...state(), pools: { solToro: { tvlUsd: 77 } } }
    const html = render(payload(), { subview: 'heatmap', assets, state: priced })
    expect(html).toContain('$200')
    expect(html).toContain('$77')
    const unknown = { ...priced, prices: { navSol: 1.25, solUsd: null }, pools: { solToro: { tvlUsd: null } } }
    expect(render(payload(), { subview: 'heatmap', assets, state: unknown })).not.toMatch(/\$\d/)
    expect(render(payload({ summary: { totalFleetTvlUsd: 12 } }))).toContain('$12.00')
    expect(render(payload())).toMatch(/Reported fleet TVL.*?>—<.*?Unavailable/s)
  })
  test('history keeps a decline, rejects bad points and needs a known source', () => {
    const now = Date.now()
    const point = (age: number, navSol: unknown) => ({ ts: iso(now - age), navSol, fills: 1 })
    const navHistory = [point(1000, 1.1), point(3000, 1.2), point(2000, NaN), point(-5000, 1.3), { ts: 'x', navSol: 1, fills: 1 },
      { ts: iso(now - 500), navSol: 1.4 }, null]
    expect(reportedNavHistory(payload({ navHistory }), now).map(p => p.navSol)).toEqual([1.2, 1.1])
    expect(render(payload({ navHistory }))).toContain('RECORDED SAMPLES')
    for (const baselineSource of [undefined, 'fallback']) expect(reportedNavHistory(payload({ navHistory, baselineSource }), now)).toEqual([])
  })
  test('fill amounts of zero are unknown, and no fill is synthesized from an action', () => {
    const now = Date.now()
    const recentFills = [{ ts: iso(now - 5000), pool: poolA, pair: 'A', feeBps: 0, estVolUsd: 0, owedUsd: 0.5 }, { ts: 'x', pool: poolA }]
    expect(reportedFills(payload({ recentFills }), now)).toEqual([{ at: now - 5000, pool: poolA, pair: 'A', feeBps: null, volUsd: null, owedUsd: 0.5 }])
    const recentActions = [{ ts: iso(now), kind: 'ARB_FILL', pool: poolA, summary: 'x' }, { kind: 'A', summary: 'b', signature: '1'.repeat(88) }]
    expect(reportedFills(payload({ recentActions }), now)).toEqual([])
    expect(signedActions(payload({ recentActions }))).toHaveLength(1)
  })
})

describe('bounty split', () => {
  const asset = (over = {}) => normalizeLaunchedAsset({ mint: poolB, torosolPool: poolA, symbol: 'X',
    protocolSinkBps: 800, crankTipBps: 100, creatorHarvestBps: 50, burnShareBps: 7000, ...over })!
  test('uses exact values that add up to the whole fee', () => {
    const split = bountySplit(asset())!
    expect(split).toEqual({ tip: 1, sink: 8, creator: 0.5, burn: 63.35, lp: 27.15 })
    expect(Object.values(split).reduce((a, b) => a + b)).toBeCloseTo(100)
    // The shared waterfall helper would raise this to 5% and cut the burn to 90%.
    expect(bountySplit(asset({ protocolSinkBps: 0, burnShareBps: 10_000 }))).toMatchObject({ sink: 0, lp: 0 })
  })
  test('missing, substituted or invalid parts withhold the whole split', () => {
    for (const over of [{ protocolSinkBps: null }, { crankTipBps: undefined }, { burnShareBps: 'x' }, { creatorHarvestBps: 1.5 },
      { protocolSinkBps: 1000 }, { crankTipBps: 150 }, { crankTipBps: 50 }, { creatorHarvestBps: 0 }, { burnShareBps: 6000 },
      { burnShareBps: 10_001 }, { protocolSinkBps: -1 }, { protocolSinkBps: 9000, crankTipBps: 900, creatorHarvestBps: 200 }]) {
      expect(bountySplit(asset(over))).toBeNull()
    }
    expect(bountySplit(null)).toBeNull()
  })
  test('the selected pool never borrows another token’s split', () => {
    const own = ADDR.ORCA_TIER0_POOL
    const doc = payload({ kingmakerRigs: [rig(poolB), rig(own)] })
    const managed = asset({ mint: CHAIN.USDC_MINT, torosolPool: own, hasManagedPair: true })
    expect(render(doc, { assets: [managed], selectedRigPool: own })).toContain('63.4% Burn')
    expect(render(doc, { assets: [managed], selectedRigPool: poolB })).toContain('Fee split unavailable')
    // An asset without its own pool is normalized to the flagship and must not relabel it.
    const orphan = asset({ mint: CHAIN.USDC_MINT, torosolPool: undefined })
    const html = render(payload(), { assets: [orphan], selectedRigPool: poolA })
    expect(html).toContain('Fee split unavailable')
    expect(html).not.toContain('X / toroSOL')
  })
})

describe('first render', () => {
  test('checking, then unavailable, with no figures', () => {
    for (const loading of [true, false]) {
      const html = render(null, { loading, assets: [normalizeLaunchedAsset({ mint: CHAIN.TORO_MINT })!],
        indexerRigs: [{ id: 'x', pair: 'X / toroSOL', pool: poolB, feeBps: 30, status: 'live', activeOnChain: true }] })
      expect(html).toContain(loading ? 'Checking pools' : 'Pool data unavailable')
      for (const s of ['NAV unavailable', 'Fee split unavailable', 'NOT READ', 'Hub launch status unavailable']) {
        expect(html).toContain(s)
      }
      expect(html).not.toMatch(invented)
      expect(html).not.toMatch(/pools active|Backing|>30 bp<|>25%<|>ACTIVE</)
    }
  })
  test('fleet sources hold no numeric fallback for a missing reading', () => {
    for (const file of ['components/FleetArbTab.tsx', 'components/DynamicFleetmap.tsx', 'components/NavCurveChart.tsx', 'lib/fleetDisplay.ts']) {
      const source = readFileSync(new URL('../src/' + file, import.meta.url), 'utf8')
      expect(source).not.toMatch(/\?\?\s*-?\d|\|\|\s*\d/)
    }
  })
})

describe('after the independent review', () => {
  const at = () => Math.floor(Date.now() / 1000) * 1000
  test('a visitor clock that is minutes off neither blanks nor ages the page', () => {
    for (const skew of [-600_000, -25_000, 0, 120_000]) {
      const site = at(), visitor = site + skew
      const offset = clockOffset(new Date(site).toUTCString(), visitor)!
      const snapshot = readFleetSnapshot(payload({}, site), false, visitor + offset)
      expect(snapshot?.stale).toBe(false)
      // Expiry still works on the site's clock.
      expect(readFleetSnapshot(payload({}, site - 90_000), false, visitor + offset)?.stale).toBe(true)
    }
    expect(clockOffset(null, 1)).toBeNull()
    expect(clockOffset('x', 1)).toBeNull()
    expect(render(payload({}, Date.now() + 60_000))).toContain('Pool data unavailable')
    expect(render(payload({}, Date.now() + 60_000), { clockOffsetMs: 62_000 })).toContain('1 of 2 toroSOL pools active')
  })
  test('a reply sets the clock, and a bad one changes nothing', async () => {
    const now = at(), date = new Date(now).toUTCString()
    const reply = (body: unknown, init: ResponseInit = { headers: { date } }) => readFleetReply(Response.json(body, init), now - 300_000)
    expect(await reply(payload({}, now))).toMatchObject({ offset: 302_000, fleet: { source: 'onchain-live' } })
    expect((await reply(payload(), {})).offset).toBeNull()
    for (const bad of [null, {}, { summary: {} }, { kingmaker: {} }]) expect(reply(bad)).rejects.toThrow('incomplete')
    expect(reply(payload(), { status: 503 })).rejects.toThrow('503')
    const hook = readFileSync(new URL('../src/hooks/useFleetData.ts', import.meta.url), 'utf8')
    expect(hook).toContain('setClockOffsetMs(reply.offset)')
    expect(readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')).toContain('clockOffsetMs={fleetData.clockOffsetMs}')
  })
  test('fill ages use the site clock too', () => {
    const site = Date.now() + 600_000 // the visitor is ten minutes slow
    const recentFills = [{ ts: iso(site - 120_000), pool: poolA, pair: 'A' }]
    const html = render(payload({ recentFills }, site - 1000), { clockOffsetMs: 600_000 })
    expect(html).toContain('2m ago')
    expect(html).not.toContain('JUST NOW')
  })
  test('the announced status has no age, so it does not repeat', () => {
    const html = render(payload())
    expect(html.match(/role="status"[^>]*>([^<]*)</)?.[1]).toBe('Pool data is current')
    expect(fleetAnnouncement(read({}, true), false)).toBe('Pool data is stale')
    expect(fleetAnnouncement(null, true)).toBe('Checking pools')
    expect(fleetAnnouncement(null, false)).toBe('Pool data unavailable')
  })
  test('the registry names a pool but never rates it', () => {
    const named = withPoolNames(read({ kingmakerRigs: [rig(poolB)] }), [null, { pool: poolB, pair: 'N / toroSOL', feeBps: 99, active: false }])!
    expect(named.pools[0]).toMatchObject({ pair: 'N / toroSOL', feeBps: 12.34, active: true })
    expect(render(payload(), { indexerRigs: [null, { id: 'n', pool: poolB, pair: 'N / toroSOL' }] })).toContain('N / toroSOL')
    expect(withPoolNames(null, [])).toBeNull()
    expect(withPoolNames(read(), [{ pool: poolB, pair: 'toroSOL Rig' }])!.pools.some(p => p.pair === 'toroSOL Rig')).toBe(false)
  })
  test('labelled history points are dropped and real samples stay', () => {
    const now = Date.now(), p = (age: number, navSol: number, label?: string) => ({ ts: iso(now - age), navSol, fills: 1, label })
    const navHistory = [p(9000, 1, 'Launch 1.00'), p(8000, 1.32, '8/8 KBI 98.8'), p(2000, 3.1), p(1000, 3.2)]
    expect(reportedNavHistory(payload({ navHistory }), now).map(x => x.navSol)).toEqual([3.1, 3.2])
    const html = render(payload({ navHistory, summary: { navSol: 3.2, navVelocityBpsPerDay: 4579 } }))
    expect(html).not.toContain('bps/day')
    expect(html).toContain('LIVE FLOOR NAV')
    expect(html).toMatch(/>LIVE ·? ?/)
    const stale = render(payload({ navHistory, summary: { navSol: 3.2 } }), { error: 'x' })
    expect(stale).toContain('LAST SAMPLED NAV')
    expect(stale).not.toMatch(/LIVE(?:<!-- -->)? · /)
  })
  test('a whole pool value is not called the value of a position', () => {
    const row = { nftMint: poolA, pool: poolB, pair: 'P', tvlUsd: 22.77, owedUsd: null }
    expect(render(payload({ lockedLps: [{ ...row, venue: 'ORCA_CUSTOM_LOCK' }] }))).toContain('Pool TVL $22.77')
    expect(render(payload({ lockedLps: [{ ...row, venue: 'RAYDIUM_CLMM' }] }))).toContain('Value $22.77')
  })
  test('a tile shows the protocol rate only for a pool that is active now', () => {
    const tile = (doc: any, props = {}) => render(doc, { subview: 'heatmap', ...props })
    expect(tile(payload({ kingmakerRigs: [rig(poolA)] }))).toContain('25% protocol')
    expect(tile(payload({ kingmakerRigs: [rig(poolA, { liquidity: '0', active: false })] }))).toContain('NO LIQUIDITY')
    const failed = tile(payload({ kingmakerRigs: [rig(poolA)] }), { error: 'x' })
    expect(failed).toContain('STALE')
    expect(failed).not.toContain('25% protocol')
  })
  test('the LP section shows once on each route that offers it', () => {
    const lpSection = <p>LP FLOW</p>
    for (const subview of ['dials', 'pol']) expect(render(payload(), { subview, lpSection }).split('LP FLOW')).toHaveLength(2)
  })
  test('claiming stays off while the program is closed or unknown, and never borrows a token', () => {
    for (const programClosed of [true, null]) {
      const html = render(payload(), { state: { prices: {}, backing: {}, pools: { solToro: {} }, protocol: { programClosed } } })
      expect(html).toMatch(/<button[^>]*disabled=""[^>]*>(?:(?!<\/button>).)*(?:CLOSED|UNAVAILABLE)/is)
    }
    const source = readFileSync(new URL('../src/components/DynamicFleetmap.tsx', import.meta.url), 'utf8')
    expect(source).toContain('const targetMint = activeAsset?.mint\n')
    expect(source).not.toMatch(/assets\[0\]|hasManagedPair/)
  })
})
