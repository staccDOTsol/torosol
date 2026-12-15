// Follow-ups that still failed on the owner's pin 5.
import { afterEach, expect, test } from 'bun:test'
import { ADDR } from '../functions/api/_shared'
import { handleGetCandles, resetCandlesCacheForTest } from '../functions/api/candles'
import { hydrateFleetOnChain, invalidateFleetCaches, onRequestGet as fleetGet } from '../functions/api/fleet'
import { resetLiveSpotNavCacheForTest } from '../functions/api/_candlesEngine'
import { resetAssetsCacheForTest } from '../functions/api/assets'
import { resetPortfolioCacheForTest } from '../functions/api/portfolio'
import worker from '../src/worker'
import { adaptFleetTelemetry } from '../functions/api/fleetAdapter'
import { buildArenaState } from '../functions/api/state'

const realFetch = globalThis.fetch
const realNow = Date.now
afterEach(() => {
  globalThis.fetch = realFetch
  Date.now = realNow
})
const env = { RPC_URL: 'http://127.0.0.1:1' } as any

/** A stake pool account holding `nav` SOL per token. Every other account is missing. */
const chain = (nav: number) => {
  const sp = Buffer.alloc(611)
  sp[0] = 1
  sp.writeBigUInt64LE(BigInt(Math.round(nav * 1e9)) * 10n, 258)
  sp.writeBigUInt64LE(10_000_000_000n, 266)
  globalThis.fetch = (async (u: any, init?: RequestInit) => {
    if (String(u?.url ?? u).includes('jup.ag')) return Response.json({ [ADDR.WSOL_MINT]: { usdPrice: 55 } })
    const q = JSON.parse(String(init?.body ?? '{}'))
    const reply = (id: number, result: unknown) => ({ jsonrpc: '2.0', id, result })
    const acc = (k: string) => (k === ADDR.STAKE_POOL ? { data: [sp.toString('base64'), 'base64'], lamports: 1, owner: ADDR.STAKE_POOL_PROGRAM } : null)
    if (q.method === 'getMultipleAccounts') return Response.json(reply(q.id, { value: q.params[0].map(acc) }))
    if (q.method === 'getAccountInfo') return Response.json(reply(q.id, { value: acc(q.params[0]) }))
    if (q.method === 'getEpochInfo') return Response.json(reply(q.id, { epoch: 1115, slotIndex: 1, slotsInEpoch: 432000, absoluteSlot: 1 }))
    return new Response('', { status: 500 })
  }) as any
}

test('an unread mint leaves supply drift unknown, not zero', async () => {
  chain(3.28)
  const s = await buildArenaState(env)
  expect(s.prices.navSol).toBeCloseTo(3.28, 6)
  expect(s.backing.supplyDrift).toBeNull()
})

/** The fleet route with the chain down, a GitHub document and an optional live KV document. */
const fleetRoute = async (github: object, kv: object | null, at: number) => {
  Date.now = () => at
  await invalidateFleetCaches()
  globalThis.fetch = (async (u: any) => {
    if (String(u?.url ?? u) === 'http://fleet.test/doc') return Response.json(github)
    throw new Error('down')
  }) as any
  const r = await fleetGet({ env: { ...env, FLEET_JSON_URL: 'http://fleet.test/doc', TOROSOL_KV: { get: async () => kv } } } as any)
  const body = (await r.json()) as any
  await invalidateFleetCaches()
  return body
}
const github = (updatedAt?: string) => ({ ...(updatedAt ? { updatedAt } : {}), headline: {}, toroSolKeeperSnapshot: { navSolPerToro: 2.17 } })

test('an undated or old fleet document cannot pass its NAV off as current', async () => {
  const t = realNow()
  for (const [k, doc] of [github(), github(new Date(t - 30 * 86400_000).toISOString())].entries()) {
    const body = await fleetRoute(doc, null, t + (k + 1) * 86400_000)
    expect(body.summary.navSol).toBeNull()
    expect(JSON.stringify([body.summary, body.kingmaker?.scorecard, body.levers])).not.toMatch(/2\.17|117/)
  }
})

test('a fresh live document does not lend its date to an older NAV, and keeps its own', async () => {
  const t = realNow() + 5 * 86400_000
  const updatedAt = new Date(t - 60_000).toISOString()
  expect((await fleetRoute(github(), { updatedAt, pools: [] }, t)).summary.navSol).toBeNull()
  expect((await fleetRoute(github(), github(updatedAt), t + 1000)).summary.navSol).toBe(2.17)
})

test('a live NAV below the last point is appended, not hidden', async () => {
  chain(3.2)
  const base = { updatedAt: new Date().toISOString(), summary: {}, pools: [], navHistory: [{ ts: new Date(Date.now() - 3600_000).toISOString(), navSol: 3.3, tvlSol: 1, fills: 1 }] }
  const out = await hydrateFleetOnChain(env, base, null)
  expect(out.navHistory.map((p: any) => p.navSol)).toEqual([3.3, 3.2])
})

test('candle times that are future, in milliseconds or fractional are refused', async () => {
  const t = Math.floor(Date.now() / 900_000) * 900
  const read = async (time: number) => {
    resetCandlesCacheForTest()
    const row = { time, open: 3, high: 3.1, low: 2.9, close: 3.05, volSol: 1 }
    const ATLAS = {
      fetch: async () =>
        Response.json({
          version: 'atlas.candles.v1', mint: ADDR.TORO_MINT, tf: '15m', status: 'ok', reason: null, source: 'geckoterminal',
          verification: 'single-source', observedAt: new Date().toISOString(), lastTradeAt: null, omittedBars: 0, candles: [row],
        }),
    }
    const out = await handleGetCandles({ ...env, ATLAS } as any, { mint: ADDR.TORO_MINT, tf: '15m' })
    resetCandlesCacheForTest()
    return [out.status, out.reason, out.candles.length]
  }
  expect(await read(t)).toEqual(['ok', null, 1])
  for (const bad of [t + 86400, t * 1000, t + 0.5, 0, -900]) expect(await read(bad)).toEqual(['unavailable', 'atlas_contract', 0])
})

test('locked positions: unmeasured value is null, a measured zero stays zero', () => {
  const rows = (doc: object) => (adaptFleetTelemetry(doc, null, null, null) as any).lockedLps as any[]
  expect(rows({}).filter((r) => r.venue === 'RAYDIUM_CLMM').map((r) => [r.tvlUsd, r.owedUsd])).toEqual(Array(8).fill([null, null]))
  const t22 = rows({ t22Authorities: [{ symbol: 'toroSOL', mint: 'a' }, { symbol: 'x', mint: 'b' }] })
  expect(t22.map((r) => [r.tvlUsd, r.owedUsd])).toEqual([[null, null], [null, null]])
  const ray = rows({ raydiumLockedLps: [{ tvlUsd: 0, owedUsd: 0 }, {}] })
  expect(ray.map((r) => [r.tvlUsd, r.owedUsd])).toEqual([[0, 0], [null, null]])
})

test('share text leaves unknown numbers out', async () => {
  resetAssetsCacheForTest()
  resetLiveSpotNavCacheForTest()
  resetPortfolioCacheForTest()
  // Balances can be read, NAV and prices cannot.
  const info = { mint: ADDR.TORO_MINT, tokenAmount: { uiAmount: 3, amount: '3000000000', decimals: 9 } }
  const held = [{ account: { data: { parsed: { info } } } }]
  globalThis.fetch = (async (_u: unknown, init?: RequestInit) => {
    const q = JSON.parse(String(init?.body ?? 'null'))
    if (q?.method === 'getBalance') return Response.json({ jsonrpc: '2.0', id: q.id, result: { value: 2e9 } })
    if (q?.method !== 'getTokenAccountsByOwner') throw new Error('down')
    const value = q.params[1]?.programId === ADDR.TOKEN_2022_PROGRAM ? held : []
    return Response.json({ jsonrpc: '2.0', id: q.id, result: { value } })
  }) as any
  const html = '<html><head><title>x</title></head><body></body></html>'
  const ASSETS = { fetch: async () => new Response(html, { headers: { 'content-type': 'text/html' } }) }
  const ctx = { waitUntil() {}, passThroughOnException() {} } as any
  for (const path of [`/portfolio/${ADDR.OPERATOR}`, `/token/${ADDR.TORO_MINT}`]) {
    const r = await worker.fetch(new Request(`https://torosol.fun${path}`), { ...env, ASSETS } as any, ctx)
    const head = (await r.text()).match(/<title>[^<]*|content="[^"]*"/g)!.join(' ')
    expect(head).toMatch(/Portfolio|toroSOL/)
    expect(head).not.toMatch(/\u2014|--|NaN|null/)
  }
})
