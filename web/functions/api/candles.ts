// GET /api/candles?mint=...&tf=1m|5m|15m|1h|4h|1d&limit=300
// Reads real trades from Atlas (private service binding). There is no other source and no fallback:
// missing data is `unavailable`, data kept past its refresh is `stale`, quiet periods stay empty.

import type { AtlasCandlesPayload } from '../../atlas/candles'
import { ADDR, jsonResponse, type WorkerEnv } from './_shared'
import { getIndexerStore, isValidTf, matchEdgeCache, putEdgeCache, type CandleTf } from './_indexerStore'
import { extractBurnMarkers } from './_candlesEngine'

export type CandlesStatus = 'ok' | 'stale' | 'no_market' | 'unavailable'

export interface CandlesApiResponse {
  status: CandlesStatus
  reason: string | null
  mint: string
  tf: CandleTf
  source: string
  verification: 'two-source' | 'single-source' | null
  /** When Atlas last read the upstream. Null when nothing was read. */
  updatedAt: string | null
  /** Start of the newest bucket that contains a trade. Independent of `updatedAt`. */
  lastTradeAt: string | null
  lastTradePriceSol: number | null
  /** Impossible upstream bars that were left out. */
  omittedBars: number
  /** Candles carry trades only. Live pool spot and stake-pool NAV come from /api/state. */
  latestSpotSol: null
  latestNavFloorSol: null
  candles: Array<{
    time: number
    open: number
    high: number
    low: number
    close: number
    volSol: number
    navFloor: null
    volUsd: null
    burnsCount: null
    swapsCount: null
  }>
  bars: Array<{ time: number; open: number; high: number; low: number; close: number; volume: number }>
  noData: boolean
  burnMarkers: Array<{ time: number; toroBurned: number; navAfter: number | null; sig: string; label: string }>
}

const FRESH_MS = 15_000
const KEEP_SEC = 6 * 3600
const ATLAS_TIMEOUT_MS = 6_000
const lastGood = new Map<string, AtlasCandlesPayload>()

export function resetCandlesCacheForTest(): void {
  lastGood.clear()
}

export function resolveResolutionToTf(rawTf?: string | null, rawRes?: string | null): CandleTf {
  const res = String(rawRes || '').trim().toUpperCase()
  if (res === '1' || res === '1M') return '1m'
  if (res === '5' || res === '5M') return '5m'
  if (res === '15' || res === '15M') return '15m'
  if (res === '60' || res === '1H') return '1h'
  if (res === '240' || res === '4H') return '4h'
  if (res === '1D' || res === 'D') return '1d'
  const tf = String(rawTf || '15m').trim()
  return isValidTf(tf) ? tf : '15m'
}

/** Atlas already validates its upstreams. This refuses a broken answer instead of drawing it. */
function validRows(rows: AtlasCandlesPayload['candles']): boolean {
  const maxTime = Date.now() / 1000 + 60
  const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
  return (
    rows.length > 0 &&
    rows.every((c, i) => {
      if (!Number.isInteger(c?.time) || c.time <= 0 || c.time > maxTime || (i > 0 && c.time <= rows[i - 1]!.time)) return false
      if (!num(c.open) || !num(c.high) || !num(c.low) || !num(c.close) || !num(c.volSol)) return false
      const eps = c.high * 1e-9
      return c.low > 0 && c.volSol >= 0 && c.high + eps >= Math.max(c.open, c.close) && c.low - eps <= Math.min(c.open, c.close)
    })
  )
}

async function readAtlas(env: WorkerEnv, mint: string, tf: CandleTf): Promise<AtlasCandlesPayload | { reason: string }> {
  if (!env.ATLAS) return { reason: 'atlas_unbound' }
  try {
    const r = await env.ATLAS.fetch(`https://atlas.internal/v1/candles?mint=${encodeURIComponent(mint)}&tf=${tf}`, {
      signal: AbortSignal.timeout(ATLAS_TIMEOUT_MS),
    })
    if (!r.ok) return { reason: `atlas_http_${r.status}` }
    const p = (await r.json()) as AtlasCandlesPayload
    if (p?.version !== 'atlas.candles.v1' || p.mint !== mint || p.tf !== tf || !Array.isArray(p.candles)) {
      return { reason: 'atlas_contract' }
    }
    if (p.status === 'ok') {
      const at = Date.parse(p.observedAt ?? '')
      if (!Number.isFinite(at) || at > Date.now() + 60_000 || !validRows(p.candles)) return { reason: 'atlas_contract' }
    }
    return p
  } catch (e) {
    return { reason: e instanceof Error && e.name === 'TimeoutError' ? 'atlas_timeout' : 'atlas_unreachable' }
  }
}

const optInt = (v: string | number | null | undefined): number | null =>
  v != null && v !== '' && Number.isFinite(Number(v)) ? Math.floor(Number(v)) : null

export async function handleGetCandles(
  env: WorkerEnv,
  params: {
    mint?: string | null
    tf?: string | null
    resolution?: string | null
    limit?: string | number | null
    from?: string | number | null
    to?: string | number | null
  },
): Promise<CandlesApiResponse> {
  const mint = String(params.mint || ADDR.TORO_MINT).trim() || ADDR.TORO_MINT
  const tf = resolveResolutionToTf(params.tf, params.resolution)
  const limit = Math.max(10, Math.min(500, optInt(params.limit) ?? 300))
  const fromSec = optInt(params.from)
  const toSec = optInt(params.to)

  const now = Date.now()
  const age = (p: AtlasCandlesPayload) => now - Date.parse(p.observedAt ?? '')
  const key = `${mint}|${tf}`
  const edgeUrl = `https://torosol.fun/__internal_cache/atlas_candles_v1/${encodeURIComponent(mint)}/${tf}`

  let kept = lastGood.get(key) ?? null
  if (!kept || age(kept) >= FRESH_MS) {
    const edge = await matchEdgeCache<AtlasCandlesPayload>(edgeUrl)
    if (edge?.status === 'ok' && (!kept || age(edge) < age(kept))) kept = edge
  }
  if (kept && !(age(kept) < KEEP_SEC * 1000)) kept = null

  let status: CandlesStatus
  let reason: string | null = null
  let data: AtlasCandlesPayload | null = null
  if (kept && age(kept) < FRESH_MS) {
    status = 'ok'
    data = kept
  } else {
    const read = await readAtlas(env, mint, tf)
    if ('status' in read && read.status === 'ok') {
      status = 'ok'
      data = read
      lastGood.set(key, read)
      await putEdgeCache(edgeUrl, read, KEEP_SEC, 0)
    } else if ('status' in read && read.status === 'no_market') {
      status = 'no_market'
      reason = read.reason
    } else {
      reason = read.reason ?? 'unknown'
      status = kept ? 'stale' : 'unavailable'
      data = kept
    }
  }

  const rows = (data?.candles ?? [])
    .filter((c) => (fromSec === null || c.time >= fromSec) && (toSec === null || c.time <= toSec))
    .slice(-limit)
  const last = data?.candles[data.candles.length - 1]

  let burnMarkers: CandlesApiResponse['burnMarkers'] = []
  if (rows.length > 0) {
    // Read-only: recorded on-chain burn events, never a hydration or backfill.
    const events = await getIndexerStore(env).getEvents({ mint, limit: 200 }).catch(() => [])
    burnMarkers = extractBurnMarkers(events, tf, rows[0]!.time, rows[rows.length - 1]!.time)
  }

  return {
    status,
    reason,
    mint,
    tf,
    source: data?.source ? `atlas:${data.source}` : 'atlas',
    verification: data?.verification ?? null,
    updatedAt: data?.observedAt ?? null,
    lastTradeAt: data?.lastTradeAt ?? null,
    lastTradePriceSol: last?.close ?? null,
    omittedBars: data?.omittedBars ?? 0,
    latestSpotSol: null,
    latestNavFloorSol: null,
    candles: rows.map((c) => ({ ...c, navFloor: null, volUsd: null, burnsCount: null, swapsCount: null })),
    bars: rows.map((c) => ({ time: c.time * 1000, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volSol })),
    noData: rows.length === 0,
    burnMarkers,
  }
}

export const onRequestGet: PagesFunction<WorkerEnv> = async ({ request, env }) => {
  const q = new URL(request.url).searchParams
  const data = await handleGetCandles(env, {
    mint: q.get('mint'),
    tf: q.get('tf'),
    resolution: q.get('resolution'),
    limit: q.get('limit'),
    from: q.get('from'),
    to: q.get('to'),
  })
  return jsonResponse(data, data.status === 'unavailable' ? 503 : 200, {
    'Cache-Control': data.status === 'ok' ? 'public, max-age=5' : 'no-store',
  })
}

export const onRequestOptions: PagesFunction = async () => jsonResponse({}, 204)
