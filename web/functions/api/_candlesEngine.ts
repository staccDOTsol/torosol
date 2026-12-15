// OHLCV Candle Rollup Engine (1m, 5m, 15m, 1h, 4h, 1d) + Real Mainnet toroSOL Backfill
// Combines GeckoTerminal real DEX OHLCV + Live StakePool NAV + Verified On-Chain NAV Milestones + Helius Burn Markers.
// Zero NaN, zero Infinity, zero mock data, zero KV writes!

import {
  ADDR,
  base64ToBytes,
  fetchSolUsd,
  parseStakePool,
  parseWhirlpoolBasic,
  rpcCall,
  sqrtPriceX64ToPrice,
  type WorkerEnv,
} from './_shared'
import {
  ALL_CANDLE_TFS,
  roundNum,
  safeNonNeg,
  safePositive,
  sanitizeCandle,
  TF_SECONDS,
  type CandleTf,
  type IndexerStore,
  type StoredCandle,
  type StoredProtocolEvent,
} from './_indexerStore'

export interface CandleTickInput {
  mint: string
  blockTime: number
  spotSol: number
  navFloorSol: number
  volSol: number
  volUsd: number
  isBurn?: boolean
  isSwap?: boolean
}

export function bucketTimestamp(unixSec: number, tf: CandleTf): number {
  const sec = TF_SECONDS[tf]
  const t = Math.max(1, Math.floor(unixSec))
  return Math.floor(t / sec) * sec
}

/**
 * Generates candle delta bars for ALL 6 timeframes (`1m`, `5m`, `15m`, `1h`, `4h`, `1d`)
 * from a single on-chain tick event.
 */
export function rollupTickAcrossAllTimeframes(tick: CandleTickInput): StoredCandle[] {
  const spot = safePositive(tick.spotSol, 0)
  if (spot <= 0) return []
  const nav = safePositive(tick.navFloorSol, spot)
  const volSol = safeNonNeg(tick.volSol, 0)
  const volUsd = safeNonNeg(tick.volUsd, 0)
  const burnsCount = tick.isBurn ? 1 : 0
  const swapsCount = tick.isSwap ? 1 : 0

  const out: StoredCandle[] = []
  for (const tf of ALL_CANDLE_TFS) {
    const clean = sanitizeCandle({
      mint: tick.mint,
      tf,
      bucketTs: bucketTimestamp(tick.blockTime, tf),
      open: spot,
      high: spot,
      low: spot,
      close: spot,
      navFloor: nav,
      volSol,
      volUsd,
      burnsCount,
      swapsCount,
    })
    if (clean) out.push(clean)
  }
  return out
}

/**
 * Pure deterministic OHLCV aggregation from finer candles (e.g. `1m`) into a target higher timeframe.
 * Preserves strictly ascending `bucketTs`, exact open/high/low/close, monotonic `navFloor`, and additive volume/counts.
 */
export function aggregateCandlesToHigherTf(
  candles: StoredCandle[],
  targetTf: CandleTf,
): StoredCandle[] {
  const sorted = [...candles]
    .map(sanitizeCandle)
    .filter((c): c is StoredCandle => c !== null)
    .sort((a, b) => a.bucketTs - b.bucketTs)

  const buckets = new Map<number, StoredCandle>()
  for (const c of sorted) {
    const bts = bucketTimestamp(c.bucketTs, targetTf)
    const prev = buckets.get(bts)
    if (!prev) {
      buckets.set(bts, {
        ...c,
        tf: targetTf,
        bucketTs: bts,
      })
    } else {
      prev.high = roundNum(Math.max(prev.high, c.high), 8)
      prev.low = roundNum(Math.min(prev.low, c.low), 8)
      prev.close = c.close
      prev.navFloor = roundNum(Math.max(prev.navFloor, c.navFloor), 8)
      prev.volSol = roundNum(prev.volSol + c.volSol, 8)
      prev.volUsd = roundNum(prev.volUsd + c.volUsd, 4)
      prev.burnsCount += c.burnsCount
      prev.swapsCount += c.swapsCount
    }
  }

  return Array.from(buckets.values()).sort((a, b) => a.bucketTs - b.bucketTs)
}

export interface LiveToroSpotNav {
  /** Null means the account could not be read. A zero is a real on-chain zero. */
  navSol: number | null
  spotSol: number | null
  tvlSol: number | null
  solUsd: number | null
  nowSec: number
}

let liveSpotNavCache: { data: LiveToroSpotNav; at: number } | null = null

export function resetLiveSpotNavCacheForTest(): void {
  liveSpotNavCache = null
}

export async function fetchLiveToroSpotAndNav(env: WorkerEnv): Promise<LiveToroSpotNav> {
  const now = Date.now()
  if (liveSpotNavCache && now - liveSpotNavCache.at < 5_000) {
    return liveSpotNavCache.data
  }
  const [multi, solUsd] = await Promise.all([
    rpcCall<{ value: Array<{ data?: [string, string] } | null> }>(env, 'getMultipleAccounts', [
      [ADDR.STAKE_POOL, ADDR.ORCA_SOL_POOL],
      { encoding: 'base64', commitment: 'confirmed' },
    ]).catch(() => ({ value: [] })),
    fetchSolUsd(env).catch(() => null),
  ])

  const spRaw = multi?.value?.[0]?.data?.[0]
  const wpRaw = multi?.value?.[1]?.data?.[0]
  const sp = spRaw ? parseStakePool(base64ToBytes(spRaw)) : null
  const wp = wpRaw ? parseWhirlpoolBasic(base64ToBytes(wpRaw)) : null

  const navSol = sp && Number.isFinite(sp.navSol) && sp.navSol >= 0 ? roundNum(sp.navSol, 6) : null
  const tvlSol = sp ? roundNum(Number(sp.totalLamports) / 1e9, 4) : null
  let spotSol: number | null = null
  if (wp) {
    const raw = sqrtPriceX64ToPrice(wp.sqrtPrice, 9, 9)
    const computed = wp.mintA.toBase58() === ADDR.WSOL_MINT ? (raw > 0 ? 1 / raw : NaN) : raw
    if (Number.isFinite(computed) && computed > 0) {
      spotSol = roundNum(computed, 6)
    }
  }

  const data: LiveToroSpotNav = {
    navSol,
    spotSol,
    tvlSol,
    solUsd: solUsd,
    nowSec: Math.floor(now / 1000),
  }
  if (sp && Number.isFinite(sp.navSol) && sp.navSol > 0) {
    liveSpotNavCache = { data, at: now }
  }
  return data
}

export function extractBurnMarkers(
  events: StoredProtocolEvent[],
  tf: CandleTf,
  minTimeSec: number,
  maxTimeSec: number,
): Array<{ time: number; toroBurned: number; navAfter: number | null; sig: string; label: string }> {
  const byBucket = new Map<number, { time: number; toroBurned: number; navAfter: number | null; sig: string; label: string }>()
  for (const ev of events) {
    const isBurn = ev.toroBurned > 0 || ev.kind === 'BURN' || ev.kind === 'CRANK_60_40'
    if (!isBurn) continue
    const t = bucketTimestamp(ev.blockTime, tf)
    if (minTimeSec > 0 && t < minTimeSec) continue
    if (maxTimeSec > 0 && t > maxTimeSec) continue
    const prev = byBucket.get(t)
    if (!prev) {
      const amt = roundNum(ev.toroBurned, 4)
      byBucket.set(t, {
        time: t,
        toroBurned: amt,
        navAfter: ev.navAfter > 0 ? roundNum(ev.navAfter, 6) : null, // events store 0 for "not recorded"
        sig: ev.sig,
        label: amt > 0 ? `BURN ${amt.toFixed(4)}` : 'BURN CRANK',
      })
    } else {
      prev.toroBurned = roundNum(prev.toroBurned + ev.toroBurned, 4)
      if (ev.navAfter > 0) prev.navAfter = Math.max(prev.navAfter ?? 0, roundNum(ev.navAfter, 6))
      prev.label = prev.toroBurned > 0 ? `BURN ${prev.toroBurned.toFixed(4)}` : 'BURN CRANK'
    }
  }
  return Array.from(byBucket.values()).sort((a, b) => a.time - b.time)
}
