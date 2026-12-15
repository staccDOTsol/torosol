// GET /api/candles?mint=...&tf=1m|5m|15m|1h|4h|1d&limit=300
// Bars are built from the pool's own swaps on Solana (_poolTrades.ts). There is no other source and no fallback:
// missing data is `unavailable`, data kept past its refresh is `stale`, quiet periods stay empty.

import { ADDR, jsonResponse, type WorkerEnv } from './_shared'
import { getIndexerStore, isValidTf, type CandleTf } from './_indexerStore'
import { barsFromTrades, missingTimes, loadPoolTrades, type TradeBar, type TradeBook } from './_poolTrades'
import { extractBurnMarkers } from './_candlesEngine'

export type CandlesStatus = 'ok' | 'stale' | 'no_market' | 'unavailable'

export interface CandlesApiResponse {
  status: CandlesStatus
  reason: string | null
  mint: string
  tf: CandleTf
  source: string
  /** When the newest trades were last read from Solana. Null when nothing was read. */
  updatedAt: string | null
  /** Time of the newest trade. Independent of `updatedAt`. */
  lastTradeAt: string | null
  lastTradePriceSol: number | null
  /** Transactions in the returned period that could not be read, so any trades in them are missing from the bars. */
  unreadTrades: number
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

const FRESH_MS = 6 * 60_000 // one cron run and a little more
const KEEP_MS = 6 * 3600_000
const TF_SEC: Record<CandleTf, number> = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 14_400, '1d': 86_400 }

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

  let status: CandlesStatus
  let reason: string | null = null
  let bars: TradeBar[] = []
  let book: TradeBook | null = null
  if (mint !== ADDR.TORO_MINT) {
    status = 'no_market'
    reason = 'no_reviewed_market'
  } else {
    book = await loadPoolTrades(env).catch(() => null)
    const age = book ? Date.now() - book.readAt : Infinity
    if (book && age < KEEP_MS) bars = barsFromTrades(book, TF_SEC[tf])
    if (bars.length === 0) {
      status = 'unavailable'
      reason = !book ? 'trades_unread' : age < KEEP_MS ? 'history_too_short' : 'trades_too_old'
      book = null
    } else {
      status = age < FRESH_MS ? 'ok' : 'stale'
      if (status === 'stale') reason = 'trades_not_refreshed'
    }
  }

  const rows = bars
    .filter((c) => (fromSec === null || c.time >= fromSec) && (toSec === null || c.time <= toSec))
    .slice(-limit)
  const lastTrade = book?.trades[book.trades.length - 1]
  // The period the caller asked for, in whole bars. `limit` may start it later.
  const missingFrom = rows.length === limit ? rows[0]!.time : (fromSec ?? 0)
  const missingTo = toSec === null ? Infinity : (Math.floor(toSec / TF_SEC[tf]) + 1) * TF_SEC[tf]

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
    source: 'solana:orca',
    updatedAt: book ? new Date(book.readAt).toISOString() : null,
    lastTradeAt: lastTrade ? new Date(lastTrade[0] * 1000).toISOString() : null,
    lastTradePriceSol: lastTrade?.[3] ?? null,
    unreadTrades: book ? missingTimes(book).filter((t) => t >= missingFrom && t < missingTo).length : 0,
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
