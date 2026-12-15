// GET /api/candles?mint=...&tf=1m|5m|15m|1h|4h|1d&limit=300
// Real on-chain OHLCV + Up-Only Floor NAV overlay series + Burn markers.
// 5s Cloudflare caches.default edge cache, ZERO KV writes!

import { ADDR, jsonResponse, rpcCall, type WorkerEnv } from './_shared'
import {
  getIndexerStore,
  isValidTf,
  matchEdgeCache,
  putEdgeCache,
  TF_SECONDS,
  type CandleTf,
} from './_indexerStore'
import { extractBurnMarkers, fetchAndBackfillCandles } from './_candlesEngine'
import { ensureRecentMainnetEventsHydrated } from './events'
import { discoverLiveToroProtocolAssets } from './_protocolDiscovery'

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
const SIG_GENESIS_TTL_MS = 15_000
const isolateCandlesCache = new Map<string, { data: CandlesApiResponse; at: number }>()
const isolateSigGenesisCache = new Map<
  string,
  { genesisSec: number; liftSec: number; txCount: number; at: number }
>()

export function resetCandlesCacheForTest(): void {
  isolateCandlesCache.clear()
  isolateSigGenesisCache.clear()
}

async function fetchMintOnChainGenesisSigs(
  env: WorkerEnv,
  mint: string,
): Promise<{ genesisSec: number; liftSec: number; txCount: number } | null> {
  const now = Date.now()
  const hit = isolateSigGenesisCache.get(mint)
  if (hit && now - hit.at < SIG_GENESIS_TTL_MS) {
    return { genesisSec: hit.genesisSec, liftSec: hit.liftSec, txCount: hit.txCount }
  }
  try {
    const sigs = await rpcCall<Array<{ signature?: string; blockTime?: number | null; err?: unknown }>>(
      env,
      'getSignaturesForAddress',
      [mint, { limit: 25, commitment: 'confirmed' }],
    )
    const times = (Array.isArray(sigs) ? sigs : [])
      .filter((s) => !s?.err && typeof s?.blockTime === 'number' && s.blockTime > 1_700_000_000)
      .map((s) => Math.floor(s.blockTime as number))
      .sort((a, b) => a - b)
    if (times.length === 0) return null
    const genesisSec = times[0]!
    const liftSec = times.length >= 2 ? times[times.length - 1]! : genesisSec
    const res = { genesisSec, liftSec, txCount: times.length }
    isolateSigGenesisCache.set(mint, { ...res, at: now })
    return res
  } catch {
    return null
  }
}

function resolveResolutionToTf(rawTf?: string | null, rawRes?: string | null): CandleTf {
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

export interface HonestCandlePoint {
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
}

export function buildHonestPostGenesisCandles(args: {
  existingCandles: HonestCandlePoint[]
  doWrapEvents: Array<{ tsMs: number; backing: number; amountIn: number; kind: string }>
  protocolEventTimesSec?: number[]
  sigGenesisSec?: number | null
  sigLiftSec?: number | null
  sigTxCount?: number
  tfSec: number
  nowSec: number
  liveFloor: number
  liveSpot: number
  limit: number
}): HonestCandlePoint[] {
  const {
    existingCandles,
    doWrapEvents,
    protocolEventTimesSec = [],
    sigGenesisSec = null,
    sigLiftSec = null,
    sigTxCount = 0,
    tfSec,
    nowSec,
    liveFloor,
    liveSpot,
    limit,
  } = args
  const nowBucket = Math.floor(nowSec / tfSec) * tfSec

  // Determine honest genesisSec strictly from REAL timestamps (on-chain getSignaturesForAddress, DO events, or D1 bars).
  // Never fabricate pre-launch bars before the coin existed!
  let genesisSec = nowBucket
  if (sigGenesisSec && sigGenesisSec > 1_700_000_000 && sigGenesisSec < genesisSec) {
    genesisSec = sigGenesisSec
  }
  for (const ev of doWrapEvents) {
    const s = Math.floor(ev.tsMs / 1000)
    if (s > 1_700_000_000 && s < genesisSec) genesisSec = s
  }
  for (const s of protocolEventTimesSec) {
    if (s > 1_700_000_000 && s < genesisSec) genesisSec = s
  }
  for (const c of existingCandles) {
    if (c.time > 1_700_000_000 && c.time < genesisSec) genesisSec = c.time
  }

  const rawGenesisBucket = Math.floor(genesisSec / tfSec) * tfSec
  const minAllowedBucket = nowBucket - Math.max(0, limit - 1) * tfSec
  const startBucket = Math.min(nowBucket, Math.max(rawGenesisBucket, minAllowedBucket))

  // When real on-chain signatures prove genesis was earlier than D1 snapshots, locate the exact trade lift bucket
  const rawLiftBucket =
    sigLiftSec && sigLiftSec >= genesisSec ? Math.floor(sigLiftSec / tfSec) * tfSec : startBucket
  const hasRealSigLift = Boolean(sigGenesisSec && liveFloor > 1.0 && doWrapEvents.length === 0)
  // If genesis and first lift happened inside the exact same minute AND we now have >= 2 minutes since genesis,
  // keep bar #0 at 1.0000 (launch genesis) and land the verified step lift on bar #1 so Area (close-series) shows the real climb!
  const effectiveLiftBucket =
    hasRealSigLift && startBucket < nowBucket && rawLiftBucket <= startBucket
      ? Math.min(nowBucket, startBucket + tfSec)
      : Math.min(nowBucket, Math.max(startBucket, rawLiftBucket))

  const existingByBucket = new Map<number, HonestCandlePoint>()
  for (const c of existingCandles) {
    if (c.time >= startBucket && c.time <= nowBucket) {
      existingByBucket.set(c.time, c)
    }
  }

  const evByBucket = new Map<
    number,
    { vol: number; burns: number; swaps: number; firstBacking: number; minBacking: number; maxBacking: number; lastBacking: number }
  >()
  for (const ev of doWrapEvents) {
    const b = Math.floor(ev.tsMs / 1000 / tfSec) * tfSec
    if (b < startBucket || b > nowBucket) continue
    const prev = evByBucket.get(b)
    const evBack = ev.backing > 0 ? Math.min(liveFloor, ev.backing) : 0
    if (!prev) {
      evByBucket.set(b, {
        vol: Math.max(0, ev.amountIn),
        burns: ev.kind === 'CRANK' ? 1 : 0,
        swaps: ev.kind === 'CRANK' ? 0 : 1,
        firstBacking: evBack,
        minBacking: evBack,
        maxBacking: evBack,
        lastBacking: evBack,
      })
    } else {
      prev.vol += Math.max(0, ev.amountIn)
      if (ev.kind === 'CRANK') prev.burns += 1
      else prev.swaps += 1
      if (evBack > 0) {
        if (prev.firstBacking === 0) prev.firstBacking = evBack
        prev.minBacking = prev.minBacking === 0 ? evBack : Math.min(prev.minBacking, evBack)
        prev.maxBacking = Math.max(prev.maxBacking, evBack)
        prev.lastBacking = evBack
      }
    }
  }

  const out: HonestCandlePoint[] = []
  const firstExisting = existingByBucket.get(startBucket)
  const firstEv = evByBucket.get(startBucket)
  const isFreshSingleBar = startBucket === nowBucket && existingCandles.length <= 1 && doWrapEvents.length <= 1
  let runningFloor = hasRealSigLift || isFreshSingleBar
    ? Math.min(1.0, liveFloor)
    : Math.min(
        liveFloor,
        firstExisting?.navFloor && firstExisting.navFloor > 0
          ? firstExisting.navFloor
          : firstEv?.firstBacking && firstEv.firstBacking > 0
            ? firstEv.firstBacking
            : 1.0,
      )
  let runningClose = hasRealSigLift || isFreshSingleBar
    ? Math.min(1.0, liveFloor)
    : firstExisting?.open && firstExisting.open > 0
      ? firstExisting.open
      : firstEv?.firstBacking && firstEv.firstBacking > 0
        ? firstEv.firstBacking
        : 1.0

  for (let t = startBucket; t <= nowBucket; t += tfSec) {
    const existing = existingByBucket.get(t)
    const evInfo = evByBucket.get(t)
    const isCurrent = t === nowBucket
    const open = out.length === 0 ? runningClose : out[out.length - 1]!.close

    let high = open
    let low = open
    let close = open
    let extraSwaps = 0

    if (hasRealSigLift) {
      if (t === startBucket && startBucket < effectiveLiftBucket) {
        // Honest genesis anchor bar at 1.0000
        runningFloor = Math.min(1.0, liveFloor)
        close = runningFloor
        high = runningFloor
        low = runningFloor
        extraSwaps = 1
      } else if (t === effectiveLiftBucket) {
        // Honest on-chain trade lift bar from 1.0000 -> liveFloor
        runningFloor = liveFloor
        close = liveFloor
        high = Math.max(open, liveFloor)
        low = Math.min(open, 1.0)
        extraSwaps = Math.max(1, sigTxCount - (startBucket < effectiveLiftBucket ? 1 : 0))
      } else if (t > effectiveLiftBucket) {
        // Quiet minute: hold the floor but emit no bar unless real activity lands here
        runningFloor = liveFloor
        close = liveFloor
        high = liveFloor
        low = liveFloor
        if (!existing && !evInfo && !isCurrent) {
          runningClose = close
          continue
        }
      }
    } else if (existing) {
      runningFloor = Math.min(liveFloor, Math.max(runningFloor, existing.navFloor))
      high = Math.max(open, existing.high, runningFloor)
      low = Math.min(open, existing.low)
      close = existing.close > 0 ? existing.close : runningFloor
    }

    if (evInfo) {
      if (evInfo.maxBacking > runningFloor) {
        runningFloor = Math.min(liveFloor, evInfo.maxBacking)
      }
      const evClose = evInfo.lastBacking > 0 ? Math.max(runningFloor, evInfo.lastBacking) : runningFloor
      high = Math.max(high, evClose, runningFloor)
      low = Math.min(low, evInfo.minBacking > 0 ? evInfo.minBacking : open)
      close = Math.max(close, evClose)
    }
    if (isCurrent) {
      runningFloor = liveFloor
      close = liveSpot
      high = Math.max(high, liveSpot, liveFloor)
      low = Math.min(low, liveSpot, open)
      if (startBucket === nowBucket && sigTxCount > 0 && extraSwaps === 0) {
        extraSwaps = sigTxCount
      }
    }

    runningClose = close
    out.push({
      time: t,
      open: Number(open.toFixed(8)),
      high: Number(Math.max(open, high, close).toFixed(8)),
      low: Number(Math.min(open, low, close).toFixed(8)),
      close: Number(close.toFixed(8)),
      navFloor: Number(runningFloor.toFixed(8)),
      volSol: Number(((existing?.volSol ?? 0) + (evInfo?.vol ?? 0)).toFixed(6)),
      volUsd: existing?.volUsd ?? 0,
      burnsCount: (existing?.burnsCount ?? 0) + (evInfo?.burns ?? 0),
      swapsCount: Math.max(existing?.swapsCount ?? 0, extraSwaps) + (evInfo?.swaps ?? 0),
    })
  }

  return out
}

type GapCandle = {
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
}

/**
 * Removes forward-filled bars: flat OHLC, no volume, no swaps, no burns and no floor step.
 * The current bucket is always kept so the live price shows. Gaps stay gaps.
 */
export function dropQuietFillBars<T extends GapCandle>(candles: T[], nowSec: number, tfSec: number): T[] {
  const curBucket = Math.floor(nowSec / tfSec) * tfSec
  const out: T[] = []
  let prevFloor: number | null = null
  for (const c of candles) {
    const flat = c.open === c.high && c.high === c.low && c.low === c.close
    const active =
      (c.volSol || 0) > 0 || (c.volUsd || 0) > 0 || (c.swapsCount || 0) > 0 || (c.burnsCount || 0) > 0
    const floorStep = prevFloor !== null && Math.abs((c.navFloor || 0) - prevFloor) > 1e-9
    const keep = !flat || active || floorStep || out.length === 0 || c.time >= curBucket
    if (keep) out.push(c)
    prevFloor = c.navFloor || 0
  }
  return out
}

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
): Promise<CandlesApiResponse & { bars?: Array<{ time: number; open: number; high: number; low: number; close: number; volume: number }>; noData?: boolean }> {
  const mint = String(params.mint || ADDR.TORO_MINT).trim() || ADDR.TORO_MINT
  const tf: CandleTf = resolveResolutionToTf(params.tf, params.resolution)
  const rawLimit = Number(params.limit ?? 300)
  const limit = Number.isFinite(rawLimit) ? Math.max(10, Math.min(500, Math.floor(rawLimit))) : 300
  const fromSec = params.from != null && params.from !== '' && Number.isFinite(Number(params.from)) ? Math.floor(Number(params.from)) : null
  const toSec = params.to != null && params.to !== '' && Number.isFinite(Number(params.to)) ? Math.floor(Number(params.to)) : null

  const cacheKey = `${mint}|${tf}|${limit}`
  const now = Date.now()
  let basePayload: CandlesApiResponse | null = null
  const memHit = isolateCandlesCache.get(cacheKey)
  if (memHit && now - memHit.at < CANDLES_EDGE_TTL_MS) {
    basePayload = memHit.data
  } else {
    const edgeUrl = `https://torosol.fun/__internal_cache/candles_v8_real_sig_genesis/${encodeURIComponent(mint)}/${tf}/${limit}`
    const edgeHit = await matchEdgeCache<CandlesApiResponse>(edgeUrl)
    if (edgeHit && edgeHit.updatedAt && now - Date.parse(edgeHit.updatedAt) < CANDLES_EDGE_TTL_MS) {
      isolateCandlesCache.set(cacheKey, { data: edgeHit, at: now })
      basePayload = edgeHit
    } else {
      const store = getIndexerStore(env)
      const asset = await store.getAsset(mint)
      let poolAddress = mint === ADDR.TORO_MINT ? ADDR.ORCA_SOL_POOL : asset?.torosolPool
      let assetNavFloor = mint === ADDR.TORO_MINT ? undefined : asset?.navFloor
      let assetSpotPrice = mint === ADDR.TORO_MINT ? undefined : asset?.spotPrice
      if (mint !== ADDR.TORO_MINT && (!asset || !(asset.navFloor > 0))) {
        const disc = await discoverLiveToroProtocolAssets(env, store).catch(() => null)
        const found = disc?.assets.find((a) => a.mint === mint)
        if (found) {
          if (!poolAddress && found.torosolPool) poolAddress = found.torosolPool
          if (typeof found.navFloor === 'number' && found.navFloor > 0) assetNavFloor = found.navFloor
          if (typeof found.spotPrice === 'number' && found.spotPrice > 0) assetSpotPrice = found.spotPrice
        }
      }

      // Also read recent wrap-feed events from DO for live Fwd8W2RJ & 62sN5ruW coins so floor stair-steps & volumes appear on TradingView!
      const doWrapEventsPromise =
        mint !== ADDR.TORO_MINT && env.TORO_INDEXER_DO
          ? (async () => {
              try {
                const stub = env.TORO_INDEXER_DO!.get(env.TORO_INDEXER_DO!.idFromName('global-hub'))
                const r = await stub.fetch('https://toro-do.internal/internal/wrap-feed', { method: 'GET' })
                if (!r.ok) return [] as Array<{ tsMs: number; backing: number; amountIn: number; kind: string }>
                const j = (await r.json()) as { events?: Array<Record<string, any>> }
                return (j.events ?? [])
                  .filter((e) => e?.wrappedMint === mint)
                  .map((e) => ({
                    tsMs: Number(e.tsMs || 0),
                    backing: Number(e.backing || 0),
                    amountIn: Number(e.amountIn || 0),
                    kind: String(e.kind || ''),
                  }))
                  .filter((e) => e.tsMs > 0)
                  .sort((a, b) => a.tsMs - b.tsMs)
              } catch {
                return [] as Array<{ tsMs: number; backing: number; amountIn: number; kind: string }>
              }
            })()
          : Promise.resolve([] as Array<{ tsMs: number; backing: number; amountIn: number; kind: string }>)

      const [result, events, doWrapEvents, sigGenesis] = await Promise.all([
        fetchAndBackfillCandles(env, store, mint, tf, limit, poolAddress, assetNavFloor, assetSpotPrice),
        ensureRecentMainnetEventsHydrated(env, store, mint),
        doWrapEventsPromise,
        mint !== ADDR.TORO_MINT ? fetchMintOnChainGenesisSigs(env, mint) : Promise.resolve(null),
      ])

      let candles = result.candles.map((c) => ({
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

      // Fold live DO wrap events (COOK/UNCOOK/CRANK/LAUNCH) into honest post-genesis bars ONLY (#1136: zero synthetic pre-launch bars!)
      const tfSec = TF_SECONDS[tf] || 900
      const maxEventBacking = doWrapEvents.reduce((m, e) => (e.backing > m ? e.backing : m), 0)
      const liveFloor = Math.max(
        1.0,
        assetNavFloor && assetNavFloor > 0 ? assetNavFloor : 0,
        result.latestNavFloorSol > 0 ? result.latestNavFloorSol : 0,
        maxEventBacking,
      )
      const liveSpot = Math.max(
        liveFloor,
        assetSpotPrice && assetSpotPrice > 0 ? assetSpotPrice : 0,
        result.latestSpotSol > 0 ? result.latestSpotSol : 0,
      )

      if (mint !== ADDR.TORO_MINT) {
        candles = buildHonestPostGenesisCandles({
          existingCandles: candles,
          doWrapEvents,
          protocolEventTimesSec: events.map((e) => Number(e.blockTime || 0)).filter((t) => t > 0),
          sigGenesisSec: sigGenesis?.genesisSec ?? null,
          sigLiftSec: sigGenesis?.liftSec ?? null,
          sigTxCount: sigGenesis?.txCount ?? 0,
          tfSec,
          nowSec: Math.floor(now / 1000),
          liveFloor,
          liveSpot,
          limit,
        })
      }

      // Show gaps honestly: drop flat bars with no recorded trade, burn or price move.
      candles = dropQuietFillBars(candles, Math.floor(now / 1000), tfSec)

      const minTs = candles.length > 0 ? candles[0]!.time : 0
      const maxTs = candles.length > 0 ? candles[candles.length - 1]!.time : 0
      const burnMarkers = extractBurnMarkers(events, tf, minTs, maxTs, result.candles)

      basePayload = {
        mint,
        tf,
        source: result.source,
        updatedAt: new Date(now).toISOString(),
        latestSpotSol: liveSpot,
        latestNavFloorSol: liveFloor,
        candles,
        burnMarkers,
      }

      isolateCandlesCache.set(cacheKey, { data: basePayload, at: now })
      await putEdgeCache(edgeUrl, basePayload, 5, 20)
    }
  }

  let outCandles = basePayload.candles
  if (fromSec !== null || toSec !== null) {
    outCandles = outCandles.filter(
      (c) => (fromSec === null || c.time >= fromSec) && (toSec === null || c.time <= toSec),
    )
  }
  const bars = outCandles.map((c) => ({
    time: c.time * 1000,
    open: c.open,
    high: c.high,
    low: c.low,
    close: c.close,
    volume: Number((c.volSol || 0).toFixed(6)),
  }))

  return {
    ...basePayload,
    candles: outCandles,
    bars,
    noData: outCandles.length === 0,
  }
}

export const onRequestGet: PagesFunction<WorkerEnv> = async ({ request, env }) => {
  try {
    const url = new URL(request.url)
    const data = await handleGetCandles(env, {
      mint: url.searchParams.get('mint'),
      tf: url.searchParams.get('tf'),
      resolution: url.searchParams.get('resolution'),
      limit: url.searchParams.get('limit'),
      from: url.searchParams.get('from'),
      to: url.searchParams.get('to'),
    })
    return jsonResponse(data, 200, {
      'Cache-Control': 'public, max-age=5, stale-while-revalidate=20',
    })
  } catch (e: any) {
    return jsonResponse({ error: e?.message || 'Failed to load candles' }, 502)
  }
}

export const onRequestOptions: PagesFunction = async () => jsonResponse({}, 204)
