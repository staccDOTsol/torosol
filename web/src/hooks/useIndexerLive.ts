import { STATE_MAX_AGE_MS } from './useArenaLive'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  fetchAssets,
  fetchCandles,
  fetchProtocolEvents,
  normalizeLaunchedAsset,
  normalizeProtocolEvent,
} from '../lib/api'
import { CHAIN } from '../lib/constants'
import { derive, firstKnown } from '../lib/nullable'
import type {
  ArenaEvent,
  ArenaState,
  AssetsResponse,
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

function mapArenaEventToProtocolEvent(ev: ArenaEvent): ProtocolEventItem {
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
    navAfter: null, // today's NAV is not the NAV after this event
    feeBps: null,
    label: ev.label,
    detail: ev.detail,
    isNew: ev.isNew,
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
    const unreachable = (prev: CandlesResponse | null): CandlesResponse => {
      const kept = prev && prev.mint === mint && prev.tf === tf && prev.candles.length > 0 ? prev : null
      if (kept) return { ...kept, status: 'stale', reason: 'api_unreachable' }
      return {
        mint, tf, source: '', updatedAt: '', status: 'unavailable', reason: 'api_unreachable', lastTradeAt: null,
        latestSpotSol: null, latestNavFloorSol: null, candles: [], burnMarkers: [],
      }
    }
    try {
      const data = await fetchCandles(mint, tf, 300, signal)
      if (signal?.aborted) return
      setCandlesRes((prev) => (data && data.status !== 'unavailable' ? data : data?.reason ? { ...unreachable(prev), reason: data.reason } : unreachable(prev)))
    } catch {
      if (!signal?.aborted) setCandlesRes(unreachable)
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
        setAssetsRes((prev) => ({ ...data, assets: data.assets.map((a) => {
          const prior = prev?.assets.find((p) => p.mint === a.mint)
          return prior?.latestActivitySlot != null && (a.latestActivitySlot == null || prior.latestActivitySlot > a.latestActivitySlot)
            ? { ...a, latestActivitySlot: prior.latestActivitySlot, latestActivityAt: prior.latestActivityAt, latestActivitySignature: prior.latestActivitySignature, latestActivitySource: prior.latestActivitySource } : a
        }) }))
        if (data.totalBurntToroSol > 0) {
          setTotalBurntToroSol((prev) => Math.max(prev, data.totalBurntToroSol))
        }
      }
    } catch {
      // fall back to live on-chain toroSOL asset
    } finally {
      // Same limit as the main state: an old fee becomes unknown instead of staying on screen.
      setAssetsRes((prev) =>
        prev && Date.now() - Date.parse(prev.updatedAt) > STATE_MAX_AGE_MS && prev.assets.some((a) => a.currentFeeBps !== null)
          ? { ...prev, assets: prev.assets.map((a) => ({ ...a, currentFeeBps: null, feeRails: undefined })) }
          : prev)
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
      void refreshCandles(ctrl.signal)
      void refreshEvents(ctrl.signal)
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
          if (item.slot > 0 && item.sig && item.mint) setAssetsRes((prev) => prev ? { ...prev, assets: prev.assets.map((a) => a.mint === item.mint && item.slot > (a.latestActivitySlot ?? 0) ? { ...a, latestActivitySlot: item.slot, latestActivityAt: item.blockTime || null, latestActivitySignature: item.sig, latestActivitySource: 'indexed_event' } : a) } : prev)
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
            const nextAssets = idx >= 0 ? list.map((a, i) => (i !== idx ? a : a.latestActivitySlot != null && (item.latestActivitySlot == null || a.latestActivitySlot > item.latestActivitySlot) ? { ...item, latestActivitySlot: a.latestActivitySlot, latestActivityAt: a.latestActivityAt, latestActivitySignature: a.latestActivitySignature, latestActivitySource: a.latestActivitySource } : item)) : [item, ...list]
            return {
              updatedAt: new Date().toISOString(),
              totalToroRigs: prev?.totalToroRigs ?? 0,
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

  // Bars come from /api/candles only. The server marks them stale or unavailable itself.
  const effectiveCandles = candlesRes && candlesRes.mint === mint && candlesRes.tf === tf ? candlesRes : null

  // Merge live WebSocket / RPC events with /api/events without duplicates
  const mergedEvents: ProtocolEventItem[] = useMemo(() => {
    const byKey = new Map<string, ProtocolEventItem>()
    for (const ev of eventsRaw) {
      byKey.set(`${ev.sig}:${ev.ixIndex}`, ev)
    }
    if (mint === CHAIN.TORO_MINT) {
      for (const aev of arenaEvents) {
        const mapped = mapArenaEventToProtocolEvent(aev)
        const key = `${mapped.sig}:0`
        if (!byKey.has(key)) byKey.set(key, mapped)
      }
    }
    return Array.from(byKey.values())
      .sort((a, b) => (b.blockTime - a.blockTime) || (b.slot - a.slot))
      .slice(0, 100)
  }, [eventsRaw, arenaEvents, mint])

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
    const fromApi = assetsRes?.assets ?? []
    const apiToro = fromApi.find((a) => a.mint === CHAIN.TORO_MINT)
    // A failed newer read (null) falls through to the next measured source, never to a fixed number.
    const liveNav = firstKnown(state?.prices.navSol, apiToro?.navFloorSol, fleet?.summary.navSol)
    const liveSpot = firstKnown(state?.pools.solToro.spotSolPerToro || null, apiToro?.spotPriceSol)
    const liveTvlSol = firstKnown(state?.backing.tvlSol, apiToro?.tvlSol)
    const liveVol24h = firstKnown(state?.prices.vol24hUsd, apiToro?.vol24hUsd)
    const liveT22Bps = firstKnown(state?.backing.transferFeeBps, apiToro?.currentFeeBps)
    const burntEst = Math.max(totalBurntToroSol, apiToro?.totalToroSolBurned ?? 0)
    const sparkline = (fleet?.navHistory ?? [])
      .slice(-24)
      .map((p) => p.navSol)
      .filter((x): x is number => x !== null && Number.isFinite(x) && x > 0)

    const gainPct = derive([liveNav], (n) => Number(((n - 1) * 100).toFixed(2)))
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
      premiumBps: derive([liveSpot, liveNav], (x, n) => (n > 0 ? Math.round((x / n - 1) * 10_000) : NaN)),
      tvlSol: liveTvlSol,
      vol24hUsd: liveVol24h,
      totalBurned: burntEst,
      totalToroSolBurned: burntEst,
      creator: CHAIN.OPERATOR,
      createdSlot: 300_000_000,
      liveOnChain: true,
      imageUrl: 'https://torosol.fun/toro-logo.png',
      sparkline: sparkline.length >= 2 ? sparkline : undefined,
      floorGainPct: gainPct,
    }

    if (!apiToro) return [liveToroAsset, ...fromApi]
    return fromApi.map((a) =>
      a.mint === CHAIN.TORO_MINT
        ? {
            ...a,
            navFloorSol: liveNav,
            spotPriceSol: liveSpot,
            premiumBps: liveToroAsset.premiumBps,
            tvlSol: liveTvlSol,
            vol24hUsd: liveVol24h,
            currentFeeBps: liveT22Bps,
            totalToroSolBurned: burntEst,
            sparkline: a.sparkline && a.sparkline.length >= 2 ? a.sparkline : liveToroAsset.sparkline,
            floorGainPct: gainPct,
          }
        : a,
    )
  }, [assetsRes, state, fleet, totalBurntToroSol])

  const effectiveTotalBurnt = useMemo(() => {
    const fromAssets = assets.reduce((acc, a) => acc + (a.totalToroSolBurned || 0), 0)
    return Math.max(totalBurntToroSol, assetsRes?.totalBurntToroSol ?? 0, fromAssets)
  }, [assets, assetsRes?.totalBurntToroSol, totalBurntToroSol])

  const totalToroRigs = Math.max(
    assetsRes?.totalToroRigs ?? 0,
    fleet?.empireEngines?.keeper.activeToroRigs ?? 0,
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
    assetsCatalogAvailable: Boolean(assetsRes),
    totalToroRigs,
    streamStatus,
    refreshAll: () => {
      void refreshCandles()
      void refreshEvents()
      void refreshAssets()
    },
  }
}
