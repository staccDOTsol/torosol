// GET /api/candles?mint=...&tf=1m|5m|15m|1h|4h|1d&limit=300
// Real on-chain OHLCV + Up-Only Floor NAV overlay series + Burn markers.
// 5s Cloudflare caches.default edge cache, ZERO KV writes!

import { ADDR, jsonResponse, type WorkerEnv } from './_shared'
import {
  getIndexerStore,
  isValidTf,
  matchEdgeCache,
  putEdgeCache,
  type CandleTf,
} from './_indexerStore'
import { extractBurnMarkers, fetchAndBackfillCandles } from './_candlesEngine'
import { ensureRecentMainnetEventsHydrated } from './events'

export interface CandlesApiResponse {
  mint: string
  tf: CandleTf
  source: string
  updatedAt: string
  latestSpotSol: number
  latestNavFloorSol: number
  candles: Array<{
    time: number
    open: number
    high: number
    low: number
    close: number
    navFloor: number
    volSol: number
    volUsd: number
    burnsCount: number
    swapsCount: number
  }>
  burnMarkers: Array<{
    time: number
    toroBurned: number
    navAfter: number
    sig: string
    label: string
  }>
}

const CANDLES_EDGE_TTL_MS = 5_000
const isolateCandlesCache = new Map<string, { data: CandlesApiResponse; at: number }>()

export function resetCandlesCacheForTest(): void {
  isolateCandlesCache.clear()
}

export async function handleGetCandles(
  env: WorkerEnv,
  params: { mint?: string | null; tf?: string | null; limit?: string | number | null },
): Promise<CandlesApiResponse> {
  const mint = String(params.mint || ADDR.TORO_MINT).trim() || ADDR.TORO_MINT
  const rawTf = String(params.tf || '15m').trim()
  const tf: CandleTf = isValidTf(rawTf) ? rawTf : '15m'
  const rawLimit = Number(params.limit ?? 300)
  const limit = Number.isFinite(rawLimit) ? Math.max(10, Math.min(500, Math.floor(rawLimit))) : 300

  const cacheKey = `${mint}|${tf}|${limit}`
  const now = Date.now()
  const memHit = isolateCandlesCache.get(cacheKey)
  if (memHit && now - memHit.at < CANDLES_EDGE_TTL_MS) {
    return memHit.data
  }

  const edgeUrl = `https://torosol.fun/__internal_cache/candles_v2/${encodeURIComponent(mint)}/${tf}/${limit}`
  const edgeHit = await matchEdgeCache<CandlesApiResponse>(edgeUrl)
  if (edgeHit && edgeHit.updatedAt && now - Date.parse(edgeHit.updatedAt) < CANDLES_EDGE_TTL_MS) {
    isolateCandlesCache.set(cacheKey, { data: edgeHit, at: now })
    return edgeHit
  }

  const store = getIndexerStore(env)
  const asset = await store.getAsset(mint)
  const poolAddress = mint === ADDR.TORO_MINT ? ADDR.ORCA_SOL_POOL : asset?.torosolPool

  // Ensure live mainnet events are hydrated in parallel so burn markers are populated on first load
  const [result, events] = await Promise.all([
    fetchAndBackfillCandles(env, store, mint, tf, limit, poolAddress),
    ensureRecentMainnetEventsHydrated(env, store, mint),
  ])

  const candles = result.candles.map((c) => ({
    time: c.bucketTs,
    open: c.open,
    high: c.high,
    low: c.low,
    close: c.close,
    navFloor: c.navFloor,
    volSol: c.volSol,
    volUsd: c.volUsd,
    burnsCount: c.burnsCount,
    swapsCount: c.swapsCount,
  }))

  const minTs = candles.length > 0 ? candles[0]!.time : 0
  const maxTs = candles.length > 0 ? candles[candles.length - 1]!.time : 0
  const burnMarkers = extractBurnMarkers(events, tf, minTs, maxTs)

  const payload: CandlesApiResponse = {
    mint,
    tf,
    source: result.source,
    updatedAt: new Date(now).toISOString(),
    latestSpotSol: result.latestSpotSol,
    latestNavFloorSol: result.latestNavFloorSol,
    candles,
    burnMarkers,
  }

  isolateCandlesCache.set(cacheKey, { data: payload, at: now })
  await putEdgeCache(edgeUrl, payload, 5, 20)
  return payload
}

export const onRequestGet: PagesFunction<WorkerEnv> = async ({ request, env }) => {
  try {
    const url = new URL(request.url)
    const data = await handleGetCandles(env, {
      mint: url.searchParams.get('mint'),
      tf: url.searchParams.get('tf'),
      limit: url.searchParams.get('limit'),
    })
    return jsonResponse(data, 200, {
      'Cache-Control': 'public, max-age=5, stale-while-revalidate=20',
    })
  } catch (e: any) {
    return jsonResponse({ error: e?.message || 'Failed to load candles' }, 502)
  }
}

export const onRequestOptions: PagesFunction = async () => jsonResponse({}, 204)
