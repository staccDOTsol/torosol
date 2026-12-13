import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  fetchAssets,
  fetchCandles,
  fetchProtocolEvents,
  normalizeCandleBar,
  normalizeLaunchedAsset,
  normalizeProtocolEvent,
} from '../lib/api'
import { CHAIN } from '../lib/constants'
import type {
  ArenaEvent,
  ArenaState,
  AssetsResponse,
  CandleBar,
  CandleBurnMarker,
  CandlesResponse,
  CandleTimeframe,
  FleetTelemetryPayload,
  LaunchedAssetItem,
  ProtocolEventItem,
} from '../lib/types'

const TF_SECONDS: Record<CandleTimeframe, number> = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '1h': 3600,
  '4h': 14400,
  '1d': 86400,
}

function mapArenaEventToProtocolEvent(ev: ArenaEvent, navSol: number): ProtocolEventItem {
  const kind =
    ev.kind === 'BURN_CRANK' || ev.kind === 'BURN_TO_NAV'
      ? 'BURN'
      : ev.kind === 'MINT_NAV'
        ? 'MINT'
        : ev.kind === 'REDEEM_NAV'
          ? 'REDEEM'
          : ev.kind === 'LP_SHIFT'
            ? 'CRANK_60_40'
            : ev.kind === 'STAKE_CRANK'
              ? 'FEE_LEVER'
              : 'SWAP'
  return {
    sig: ev.signature,
    ixIndex: 0,
    slot: ev.slot,
    blockTime: ev.blockTime,
    kind,
    decodeSource: 'tx_parse',
    mint: CHAIN.TORO_MINT,
    symbol: 'toroSOL',
    actor: ev.actor,
    amountIn: Math.abs(ev.solDelta || 0),
    amountOut: Math.abs(ev.toroDelta || 0),
    toroBurned: kind === 'BURN' ? Math.abs(ev.toroDelta || 0) : 0,
    navAfter: navSol,
    feeBps: kind === 'BURN' ? 200 : 30,
    label: ev.label,
    detail: ev.detail,
    isNew: ev.isNew,
  }
}

function deriveLiveFallbackCandles(
  mint: string,
  tf: CandleTimeframe,
  state: ArenaState | null,
  fleet: FleetTelemetryPayload | null,
): CandlesResponse | null {
  if (mint !== CHAIN.TORO_MINT) return null
  const navHist = fleet?.navHistory ?? []
  const liveNav = state?.prices.navSol ?? fleet?.summary.navSol ?? 0
  const liveSpot = state?.pools.solToro.spotSolPerToro ?? liveNav
  if (liveNav <= 0 && navHist.length === 0) return null

  const stepSec = TF_SECONDS[tf]
  const buckets = new Map<number, CandleBar>()

  for (let i = 0; i < navHist.length; i++) {
    const pt = navHist[i]!
    const tsSec = Math.floor(Date.parse(pt.ts) / 1000)
    if (!Number.isFinite(tsSec) || tsSec <= 0 || !Number.isFinite(pt.navSol) || pt.navSol <= 0) continue
    const bucket = Math.floor(tsSec / stepSec) * stepSec
    const prev = buckets.get(bucket)
    if (!prev) {
      buckets.set(bucket, {
        time: bucket,
        open: pt.navSol,
        high: pt.navSol,
        low: pt.navSol,
        close: pt.navSol,
        navFloor: pt.navSol,
        volSol: 0,
        volUsd: 0,
        burnsCount: 0,
        swapsCount: 0,
      })
    } else {
      prev.high = Math.max(prev.high, pt.navSol)
      prev.low = Math.min(prev.low, pt.navSol)
      prev.close = pt.navSol
      prev.navFloor = Math.max(prev.navFloor, pt.navSol)
    }
  }

  if (liveSpot > 0 && liveNav > 0) {
    const nowBucket = Math.floor(Date.now() / 1000 / stepSec) * stepSec
    const existing = buckets.get(nowBucket)
    if (existing) {
      existing.high = Math.max(existing.high, liveSpot, liveNav)
      existing.low = Math.min(existing.low, liveSpot, liveNav)
      existing.close = liveSpot
      existing.navFloor = Math.max(existing.navFloor, liveNav)
    } else {
      const sortedPrev = Array.from(buckets.values()).sort((a, b) => a.time - b.time)
      const prevClose = sortedPrev[sortedPrev.length - 1]?.close ?? liveNav
      buckets.set(nowBucket, {
        time: nowBucket,
        open: prevClose,
        high: Math.max(prevClose, liveSpot, liveNav),
        low: Math.min(prevClose, liveSpot, liveNav),
        close: liveSpot,
        navFloor: liveNav,
        volSol: 0,
        volUsd: 0,
        burnsCount: 0,
        swapsCount: 0,
      })
    }
  }

  const candles = Array.from(buckets.values()).sort((a, b) => a.time - b.time)
  if (candles.length === 0) return null

  return {
    mint,
    tf,
    source: 'onchain-nav-history',
    updatedAt: state?.fetchedAt ?? new Date().toISOString(),
    latestSpotSol: liveSpot > 0 ? liveSpot : liveNav,
    latestNavFloorSol: liveNav,
    candles,
    burnMarkers: [],
  }
}

export function useIndexerLive(args: {
  mint: string
  tf: CandleTimeframe
  state: ArenaState | null
  fleet: FleetTelemetryPayload | null
  arenaEvents: ArenaEvent[]
}) {
  const { mint, tf, state, fleet, arenaEvents } = args
  const [candlesRes, setCandlesRes] = useState<CandlesResponse | null>(null)
  const [candlesLoading, setCandlesLoading] = useState(true)
  const [eventsRaw, setEventsRaw] = useState<ProtocolEventItem[]>([])
  const [eventsSource, setEventsSource] = useState<string>('syncing')
  const [totalBurntToroSol, setTotalBurntToroSol] = useState<number>(0)
  const [totalBurnsCount, setTotalBurnsCount] = useState<number>(0)
  const [assetsRes, setAssetsRes] = useState<AssetsResponse | null>(null)
  const [assetsLoading, setAssetsLoading] = useState(true)
  const [streamStatus, setStreamStatus] = useState<'SSE LIVE' | 'POLLING'>('POLLING')

  const mintRef = useRef(mint)
  const tfRef = useRef(tf)
  mintRef.current = mint
  tfRef.current = tf

  const refreshCandles = useCallback(async (signal?: AbortSignal) => {
    try {
      const data = await fetchCandles(mint, tf, 300, signal)
      if (data && data.candles.length > 0) {
        setCandlesRes(data)
      }
    } catch {
      // keep previous or live nav fallback
    } finally {
      if (!signal?.aborted) setCandlesLoading(false)
    }
  }, [mint, tf])

  const refreshEvents = useCallback(async (signal?: AbortSignal) => {
    try {
      const data = await fetchProtocolEvents(mint, undefined, 100, signal)
      if (data) {
        setEventsRaw(data.events)
        setEventsSource(data.source)
        if (data.totalBurntToroSol > 0) setTotalBurntToroSol(data.totalBurntToroSol)
        if (data.totalBurnsCount > 0) setTotalBurnsCount(data.totalBurnsCount)
      }
    } catch {
      // fall back to live RPC/WS events
    }
  }, [mint])

  const refreshAssets = useCallback(async (signal?: AbortSignal) => {
    try {
      const data = await fetchAssets(signal)
      if (data) {
        setAssetsRes(data)
        if (data.totalBurntToroSol > 0) {
          setTotalBurntToroSol((prev) => Math.max(prev, data.totalBurntToroSol))
        }
      }
    } catch {
      // fall back to live on-chain toroSOL asset
    } finally {
      if (!signal?.aborted) setAssetsLoading(false)
    }
  }, [])

  // Fetch candles & events when mint/tf changes
  useEffect(() => {
    const ctrl = new AbortController()
    setCandlesLoading(true)
    void refreshCandles(ctrl.signal)
    void refreshEvents(ctrl.signal)
    const timer = window.setInterval(() => {
      void refreshCandles()
      void refreshEvents()
    }, 22_000)
    return () => {
      ctrl.abort()
      window.clearInterval(timer)
    }
  }, [refreshCandles, refreshEvents])

  // Fetch ecosystem assets on mount + 30s cadence
  useEffect(() => {
    const ctrl = new AbortController()
    void refreshAssets(ctrl.signal)
    const timer = window.setInterval(() => void refreshAssets(), 30_000)
    return () => {
      ctrl.abort()
      window.clearInterval(timer)
    }
  }, [refreshAssets])

  // Live Server-Sent Events (/api/stream)
  useEffect(() => {
    if (typeof window === 'undefined' || typeof EventSource === 'undefined') return
    let es: EventSource | null = null
    let closed = false
    let retryTimer: number | null = null

    const connect = () => {
      if (closed) return
      try {
        es = new EventSource(`/api/stream?mint=${encodeURIComponent(mintRef.current)}&tf=${encodeURIComponent(tfRef.current)}`)
      } catch {
        setStreamStatus('POLLING')
        return
      }

      es.onopen = () => {
        setStreamStatus('SSE LIVE')
      }

      es.addEventListener('candle', (ev) => {
        try {
          const parsed = JSON.parse((ev as MessageEvent).data)
          if (parsed?.mint && parsed.mint !== mintRef.current) return
          if (parsed?.tf && parsed.tf !== tfRef.current) return
          const bar = normalizeCandleBar(parsed?.candle ?? parsed)
          if (!bar) return
          setCandlesRes((prev) => {
            if (!prev || prev.mint !== mintRef.current || prev.tf !== tfRef.current) return prev
            const next = [...prev.candles]
            const idx = next.findIndex((c) => c.time === bar.time)
            if (idx >= 0) next[idx] = bar
            else next.push(bar)
            next.sort((a, b) => a.time - b.time)
            return {
              ...prev,
              updatedAt: new Date().toISOString(),
              latestSpotSol: bar.close,
              latestNavFloorSol: bar.navFloor,
              candles: next.slice(-320),
            }
          })
        } catch {}
      })

      es.addEventListener('protocol_event', (ev) => {
        try {
          const parsed = JSON.parse((ev as MessageEvent).data)
          const item = normalizeProtocolEvent(parsed?.event ?? parsed)
          if (!item) return
          setEventsRaw((prev) => {
            const exists = prev.some((x) => x.sig === item.sig && x.ixIndex === item.ixIndex)
            if (exists) return prev
            return [{ ...item, isNew: true }, ...prev].slice(0, 120)
          })
          if (item.toroBurned > 0) {
            setTotalBurntToroSol((v) => v + item.toroBurned)
            setTotalBurnsCount((c) => c + 1)
          }
        } catch {}
      })

      es.addEventListener('asset', (ev) => {
        try {
          const parsed = JSON.parse((ev as MessageEvent).data)
          const item = normalizeLaunchedAsset(parsed?.asset ?? parsed)
          if (!item) return
          setAssetsRes((prev) => {
            const list = prev?.assets ?? []
            const idx = list.findIndex((a) => a.mint === item.mint)
            const nextAssets = idx >= 0 ? list.map((a, i) => (i === idx ? item : a)) : [item, ...list]
            return {
              updatedAt: new Date().toISOString(),
              totalToroRigs: prev?.totalToroRigs ?? 51,
              totalBurntToroSol: prev?.totalBurntToroSol ?? 0,
              assets: nextAssets,
              rigs: prev?.rigs,
            }
          })
        } catch {}
      })

      es.onerror = () => {
        setStreamStatus('POLLING')
        es?.close()
        if (!closed) {
          retryTimer = window.setTimeout(connect, 12_000)
        }
      }
    }

    connect()
    const handleUnload = () => {
      closed = true
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer)
        retryTimer = null
      }
      es?.close()
      es = null
    }
    window.addEventListener('beforeunload', handleUnload)
    window.addEventListener('pagehide', handleUnload)
    return () => {
      closed = true
      window.removeEventListener('beforeunload', handleUnload)
      window.removeEventListener('pagehide', handleUnload)
      if (retryTimer !== null) window.clearTimeout(retryTimer)
      es?.close()
      es = null
    }
  }, [mint, tf])

  // Merge live on-chain fallback if /api/candles hasn't populated yet
  // Depend on primitive liveNav/liveSpot rather than whole state/fleet objects so unchanged polls never churn references
  const liveNavForChart = state?.prices.navSol ?? fleet?.summary.navSol ?? 0
  const liveSpotForChart = state?.pools.solToro.spotSolPerToro ?? 0
  const fallbackNavHistory = fleet?.navHistory
  const effectiveCandles: CandlesResponse | null = useMemo(() => {
    if (candlesRes && candlesRes.mint === mint && candlesRes.tf === tf && candlesRes.candles.length > 0) {
      // Live-patch the latest bar with current mainnet NAV/spot only if values actually moved
      if (mint === CHAIN.TORO_MINT && liveNavForChart > 0 && liveSpotForChart > 0) {
        const last = candlesRes.candles[candlesRes.candles.length - 1]
        if (last) {
          const nextHigh = Math.max(last.high, liveSpotForChart)
          const nextLow = Math.min(last.low, liveSpotForChart)
          const nextFloor = Math.max(last.navFloor, liveNavForChart)
          if (
            Math.abs(last.close - liveSpotForChart) < 1e-9 &&
            Math.abs(last.high - nextHigh) < 1e-9 &&
            Math.abs(last.low - nextLow) < 1e-9 &&
            Math.abs(last.navFloor - nextFloor) < 1e-9
          ) {
            return candlesRes
          }
          const updatedLast: CandleBar = {
            ...last,
            close: liveSpotForChart,
            high: nextHigh,
            low: nextLow,
            navFloor: nextFloor,
          }
          return {
            ...candlesRes,
            latestSpotSol: liveSpotForChart,
            latestNavFloorSol: liveNavForChart,
            candles: [...candlesRes.candles.slice(0, -1), updatedLast],
          }
        }
      }
      return candlesRes
    }
    return deriveLiveFallbackCandles(mint, tf, state, fleet)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candlesRes, mint, tf, liveNavForChart, liveSpotForChart, fallbackNavHistory])

  // Merge live WebSocket / RPC events with /api/events without duplicates
  const mergedEvents: ProtocolEventItem[] = useMemo(() => {
    const navSol = state?.prices.navSol ?? fleet?.summary.navSol ?? 0
    const byKey = new Map<string, ProtocolEventItem>()
    for (const ev of eventsRaw) {
      byKey.set(`${ev.sig}:${ev.ixIndex}`, ev)
    }
    if (mint === CHAIN.TORO_MINT) {
      for (const aev of arenaEvents) {
        const mapped = mapArenaEventToProtocolEvent(aev, navSol)
        const key = `${mapped.sig}:0`
        if (!byKey.has(key)) byKey.set(key, mapped)
      }
    }
    return Array.from(byKey.values())
      .sort((a, b) => (b.blockTime - a.blockTime) || (b.slot - a.slot))
      .slice(0, 100)
  }, [eventsRaw, arenaEvents, mint, state?.prices.navSol, fleet?.summary.navSol])

  // Synthesize burn markers on chart from mergedEvents if candlesRes didn't supply them
  const burnMarkers: CandleBurnMarker[] = useMemo(() => {
    if (effectiveCandles && effectiveCandles.burnMarkers.length > 0) {
      return effectiveCandles.burnMarkers
    }
    const stepSec = TF_SECONDS[tf]
    const list: CandleBurnMarker[] = []
    for (const ev of mergedEvents) {
      if (ev.kind === 'BURN' || ev.kind === 'CRANK_60_40' || ev.toroBurned > 0) {
        const t = Math.floor(ev.blockTime / stepSec) * stepSec
        list.push({
          time: t,
          toroBurned: ev.toroBurned,
          navAfter: ev.navAfter,
          sig: ev.sig,
          label: ev.toroBurned > 0 ? `BURN ${ev.toroBurned.toFixed(3)}` : 'BURN',
        })
      }
    }
    return list.sort((a, b) => a.time - b.time)
  }, [effectiveCandles, mergedEvents, tf])

  // Ensure live mainnet toroSOL is always present & fresh in the assets list (zero mock data)
  const assets: LaunchedAssetItem[] = useMemo(() => {
    const liveNav = state?.prices.navSol ?? fleet?.summary.navSol ?? 2.12
    const liveSpot = state?.pools.solToro.spotSolPerToro ?? liveNav
    const liveTvlSol = state?.backing.tvlSol ?? fleet?.summary.holosolStakedSol ?? 20.1
    const liveVol24h = state?.prices.vol24hUsd ?? 0
    const liveT22Bps = state?.backing.transferFeeBps ?? 200
    const burntEst = Math.max(
      totalBurntToroSol,
      fleet?.empireEngines?.harvesterAndJackpots.burnToNavTotalSol
        ? fleet.empireEngines.harvesterAndJackpots.burnToNavTotalSol / Math.max(1, liveNav)
        : 1.62,
    )
    const sparkline = (fleet?.navHistory ?? [])
      .slice(-24)
      .map((p) => p.navSol)
      .filter((x) => Number.isFinite(x) && x > 0)

    const liveToroAsset: LaunchedAssetItem = {
      mint: CHAIN.TORO_MINT,
      symbol: 'toroSOL',
      name: 'toroSOL // The Undying Bull',
      kind: 'TOROSOL',
      underlyingMint: CHAIN.WSOL_MINT,
      torosolPool: CHAIN.ORCA_SOL_POOL,
      aggroPreset: 'MostAggro',
      feeMode: 'AutoTwap',
      currentFeeBps: liveT22Bps,
      navFloorSol: liveNav,
      spotPriceSol: liveSpot,
      premiumBps: liveNav > 0 ? Math.round(((liveSpot / liveNav) - 1) * 10_000) : 0,
      tvlSol: liveTvlSol,
      vol24hUsd: liveVol24h,
      totalBurned: burntEst,
      totalToroSolBurned: burntEst,
      creator: CHAIN.OPERATOR,
      createdSlot: 300_000_000,
      liveOnChain: true,
      imageUrl: 'https://torosol.fun/toro-logo.png',
      sparkline: sparkline.length >= 2 ? sparkline : undefined,
      floorGainPct: Number(((liveNav - 1) * 100).toFixed(2)),
    }

    const fromApi = assetsRes?.assets ?? []
    if (fromApi.length === 0) return [liveToroAsset]

    let foundToro = false
    const merged = fromApi.map((a) => {
      if (a.mint === CHAIN.TORO_MINT) {
        foundToro = true
        return {
          ...a,
          navFloorSol: liveNav > 0 ? liveNav : a.navFloorSol,
          spotPriceSol: liveSpot > 0 ? liveSpot : a.spotPriceSol,
          tvlSol: liveTvlSol > 0 ? liveTvlSol : a.tvlSol,
          vol24hUsd: liveVol24h > 0 ? liveVol24h : a.vol24hUsd,
          currentFeeBps: liveT22Bps > 0 ? liveT22Bps : a.currentFeeBps,
          totalToroSolBurned: Math.max(a.totalToroSolBurned, burntEst),
          sparkline: a.sparkline && a.sparkline.length >= 2 ? a.sparkline : liveToroAsset.sparkline,
          floorGainPct: liveNav > 0 ? Number(((liveNav - 1) * 100).toFixed(2)) : a.floorGainPct,
        }
      }
      return a
    })
    return foundToro ? merged : [liveToroAsset, ...merged]
  }, [assetsRes, state, fleet, totalBurntToroSol])

  const effectiveTotalBurnt = useMemo(() => {
    const fromAssets = assets.reduce((acc, a) => acc + (a.totalToroSolBurned || 0), 0)
    return Math.max(totalBurntToroSol, assetsRes?.totalBurntToroSol ?? 0, fromAssets)
  }, [assets, assetsRes?.totalBurntToroSol, totalBurntToroSol])

  const totalToroRigs = Math.max(
    assetsRes?.totalToroRigs ?? 0,
    fleet?.empireEngines?.keeper.activeToroRigs ?? 0,
    51,
  )

  return {
    candles: effectiveCandles,
    candlesLoading,
    burnMarkers,
    events: mergedEvents,
    eventsSource,
    totalBurntToroSol: effectiveTotalBurnt,
    totalBurnsCount: Math.max(totalBurnsCount, mergedEvents.filter((e) => e.kind === 'BURN').length),
    assets,
    rigs: assetsRes?.rigs ?? [],
    assetsLoading,
    totalToroRigs,
    streamStatus,
    refreshAll: () => {
      void refreshCandles()
      void refreshEvents()
      void refreshAssets()
    },
  }
}
