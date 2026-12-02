import { useEffect, useMemo, useRef, useState } from 'react'
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  createChart,
  createSeriesMarkers,
  type CandlestickData,
  type HistogramData,
  type IChartApi,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type LineData,
  type LogicalRange,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts'
import {
  ArrowRight,
  ArrowRightLeft,
  Check,
  ChevronDown,
  Crown,
  ExternalLink,
  Flame,
  Link2,
  Share2,
  Shield,
  TrendingUp,
  Zap,
} from 'lucide-react'
import { CHAIN, formatUsd, timeAgo } from '../lib/constants'
import { AGGRO_PRESETS, calcCrankWaterfall } from '../lib/protocolMath'
import { buildRouterTokenCatalog, resolveFallbackTokenOption } from '../lib/protocolTx'
import { buildAbsoluteShareUrl, buildTokenPath } from '../lib/router'
import { Odometer } from './Odometer'
import { TokenAvatar } from './TokenAvatar'
import { TokenSelector } from './TokenSelector'
import type {
  ArenaState,
  CandleBar,
  CandleBurnMarker,
  CandlesResponse,
  CandleTimeframe,
  LaunchedAssetItem,
  ProtocolEventItem,
  TokenActionKey,
} from '../lib/types'

const TIMEFRAMES: CandleTimeframe[] = ['1m', '5m', '15m', '1h', '4h', '1d']
const EVENT_FILTERS = ['ALL', 'BURN', 'SWAP', 'MINT', 'REDEEM'] as const

export interface TerminalChartViewProps {
  mint: string
  asset: LaunchedAssetItem
  assets: LaunchedAssetItem[]
  tf: CandleTimeframe
  action: TokenActionKey
  refWallet: string | null
  connectedWallet: string | null
  state: ArenaState | null
  candlesRes: CandlesResponse | null
  candlesLoading: boolean
  burnMarkers: CandleBurnMarker[]
  events: ProtocolEventItem[]
  eventsSource: string
  streamStatus: 'SSE LIVE' | 'POLLING'
  totalBurntToroSol: number
  totalBurnsCount: number
  totalToroRigs: number
  odoTrigger?: number
  onChangeTf: (tf: CandleTimeframe) => void
  onChangeAction: (action: TokenActionKey) => void
  onSelectAsset: (mint: string) => void
  onOpenRouter: (inMint: string, outMint: string) => void
  onOpenCreateWrap: (underlyingMint: string) => void
  onRefresh: () => void
  onOpenConnectWallet?: () => void
  onSignAndBroadcast?: (unsignedTxBase64: string) => Promise<string>
  renderMintRedeemSlot: () => React.ReactNode
  renderTokenSwapSlot?: () => React.ReactNode
}

interface CrosshairReadout {
  close: number
  navFloor: number
  volSol: number
}

function eventColor(kind: string): string {
  if (kind.includes('BURN') || kind.includes('CRANK')) return 'var(--gold)'
  if (kind.includes('MINT') || kind.includes('LAUNCH') || kind.includes('WRAP')) return 'var(--emerald)'
  if (kind.includes('REDEEM') || kind.includes('UNWRAP')) return '#ff7b91'
  return 'var(--cyan)'
}

export function TerminalChartView({
  mint,
  asset,
  assets,
  tf,
  action,
  refWallet,
  connectedWallet,
  state,
  candlesRes,
  candlesLoading,
  burnMarkers,
  events,
  streamStatus,
  totalBurntToroSol,
  totalToroRigs,
  odoTrigger = 0,
  onChangeTf,
  onChangeAction,
  onSelectAsset,
  onOpenRouter,
  onOpenCreateWrap,
  onRefresh,
  onOpenConnectWallet,
  onSignAndBroadcast,
  renderMintRedeemSlot,
  renderTokenSwapSlot,
}: TerminalChartViewProps) {
  const chartWrapRef = useRef<HTMLDivElement | null>(null)
  const chartRef = useRef<IChartApi | null>(null)
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick', Time> | null>(null)
  const floorSeriesRef = useRef<ISeriesApi<'Line', Time> | null>(null)
  const volSeriesRef = useRef<ISeriesApi<'Histogram', Time> | null>(null)
  const markersPluginRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null)
  const barByTimeRef = useRef<Map<number, CandleBar>>(new Map())
  const barTimesRef = useRef<number[]>([])
  const lastFittedKeyRef = useRef<string | null>(null)
  const lastFittedSourceRef = useRef<string>('')
  const userModifiedViewportRef = useRef<boolean>(false)
  const lastChartSizeRef = useRef<{ w: number; h: number }>({ w: 0, h: 0 })
  const lastMarkersSigRef = useRef<string>('')
  const prevSeriesMetaRef = useRef<{ key: string; firstTime: number; lastTime: number; len: number } | null>(null)

  const [hoverReadout, setHoverReadout] = useState<CrosshairReadout | null>(null)
  const [eventFilter, setEventFilter] = useState<(typeof EVENT_FILTERS)[number]>('ALL')
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [moreOpen, setMoreOpen] = useState(action === 'crank' || action === 'wrap')
  const [securityOpen, setSecurityOpen] = useState(false)
  const [cranking, setCranking] = useState(false)
  const [crankMsg, setCrankMsg] = useState<{ ok: boolean; text: string; sig?: string } | null>(null)
  const [creatorOpen, setCreatorOpen] = useState(false)
  const [creatorFeeDraft, setCreatorFeeDraft] = useState<number>(asset.currentFeeBps || 200)
  const [creatorBusy, setCreatorBusy] = useState(false)
  const [creatorMsg, setCreatorMsg] = useState<{ ok: boolean; text: string; sig?: string } | null>(null)
  const [confirmRenounce, setConfirmRenounce] = useState(false)

  useEffect(() => {
    setCreatorFeeDraft(asset.currentFeeBps || 200)
    setConfirmRenounce(false)
    setCreatorMsg(null)
    setCrankMsg(null)
  }, [mint, asset.currentFeeBps])

  useEffect(() => {
    if (action === 'crank' || action === 'wrap') setMoreOpen(true)
  }, [action])

  const solUsd = state?.prices.solUsd ?? 72.15
  const solUsdRef = useRef(solUsd)
  solUsdRef.current = solUsd
  const isToroSol = mint === CHAIN.TORO_MINT
  const isWrapAsset = asset.kind === 'WRAPPED_SPL_T22'
  const formatFloorMetric = (v: number) => (isWrapAsset ? `${v.toFixed(4)}x` : `${v.toFixed(4)} SOL`)
  const yieldMetrics = isToroSol ? state?.hero?.yieldMetrics ?? null : null
  const latestSpot =
    candlesRes?.latestSpotSol || asset.spotPriceSol || (isToroSol ? state?.pools.solToro.spotSolPerToro : 0) || 0
  const latestFloor =
    candlesRes?.latestNavFloorSol || asset.navFloorSol || (isToroSol ? state?.prices.navSol : 1) || 0
  const floorGainPct = latestFloor > 0 ? (latestFloor - 1) * 100 : asset.floorGainPct ?? 0
  const vol24hUsd = isToroSol ? (asset.vol24hUsd || state?.prices.vol24hUsd || 0) : (asset.vol24hUsd || 0)
  const assetElimDisplay = isToroSol ? totalBurntToroSol : asset.totalBurned
  const presetSpec = AGGRO_PRESETS[asset.aggroPreset] ?? AGGRO_PRESETS.MostAggro
  const waterfall = useMemo(
    () =>
      calcCrankWaterfall({
        protocolSinkBps: asset.protocolSinkBps ?? 1000,
        crankTipBps: asset.crankTipBps ?? 150,
        creatorHarvestBps: asset.creatorHarvestBps ?? 0,
        burnShareBps: asset.burnShareBps ?? 6000,
      }),
    [asset.protocolSinkBps, asset.crankTipBps, asset.creatorHarvestBps, asset.burnShareBps],
  )
  const burnSharePctLabel = Math.round((asset.burnShareBps ?? 6000) / 100)
  const lpSharePctLabel = Math.max(0, 100 - burnSharePctLabel)
  const isActiveOnChainCreator = Boolean(
    connectedWallet && asset.onChainCreator && !asset.creatorRenounced && connectedWallet === asset.onChainCreator,
  )
  const liveFeeBps = isToroSol
    ? (state?.backing.transferFeeBps ?? asset.currentFeeBps ?? 200)
    : (asset.currentFeeBps ?? 200)
  const nextEpochFeeBps = isToroSol
    ? (state?.backing.nextEpochFeeBps ?? asset.nextEpochFeeBps ?? null)
    : (asset.nextEpochFeeBps ?? null)
  const nextFeeEpoch = isToroSol
    ? (state?.backing.nextFeeEpoch ?? asset.nextFeeEpoch ?? null)
    : (asset.nextFeeEpoch ?? null)
  const scheduledFeeEtaHours = isToroSol
    ? (state?.backing.scheduledFeeEtaHours ?? asset.scheduledFeeEtaHours ?? null)
    : (asset.scheduledFeeEtaHours ?? null)
  const pendingLiftPct = asset.pendingLiftPct ?? 0
  const shortPk = (pk: string | null | undefined) =>
    pk ? `${pk.slice(0, 6)}...${pk.slice(-4)}` : 'Revoked (None)'

  const handleRunCrank = async () => {
    setCrankMsg(null)
    if (!connectedWallet) {
      onOpenConnectWallet?.()
      return
    }
    if (!onSignAndBroadcast) {
      setCrankMsg({ ok: false, text: 'Wallet signing unavailable' })
      return
    }
    setCranking(true)
    try {
      const res = await fetch('/api/prepare-crank', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payer: connectedWallet, mint, action: 'auto' }),
      })
      const json = (await res.json().catch(() => ({}))) as {
        error?: string
        label?: string
        unsignedTxBase64?: string
        simulation?: { ok: boolean; err: unknown }
      }
      if (!res.ok || !json.unsignedTxBase64) {
        throw new Error(json?.error || `Crank prepare failed (HTTP ${res.status})`)
      }
      if (json.simulation && !json.simulation.ok) {
        throw new Error('No pending fees ready to crank on-chain yet for this token.')
      }
      const sig = await onSignAndBroadcast(json.unsignedTxBase64)
      setCrankMsg({ ok: true, text: `${json.label || '60/40 Crank confirmed'}!`, sig })
      onRefresh()
    } catch (e: any) {
      setCrankMsg({ ok: false, text: e?.message || 'Crank failed' })
    } finally {
      setCranking(false)
    }
  }

  const handleCreatorAction = async (kind: 'set_fee' | 'renounce') => {
    setCreatorMsg(null)
    if (!connectedWallet || !onSignAndBroadcast) return
    if (kind === 'renounce' && !confirmRenounce) {
      setConfirmRenounce(true)
      return
    }
    setCreatorBusy(true)
    try {
      const res = await fetch('/api/prepare-creator-action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          payer: connectedWallet,
          mint,
          scope: 'auto',
          action: kind,
          newFeeBps: kind === 'set_fee' ? creatorFeeDraft : undefined,
          zeroCreatorHarvest: kind === 'renounce' ? true : undefined,
        }),
      })
      const json = (await res.json().catch(() => ({}))) as {
        error?: string
        label?: string
        unsignedTxBase64?: string
        simulation?: { ok: boolean; err: unknown }
      }
      if (!res.ok || !json.unsignedTxBase64) {
        throw new Error(json?.error || `Creator action failed (HTTP ${res.status})`)
      }
      if (json.simulation && !json.simulation.ok) {
        const errStr = typeof json.simulation.err === 'string' ? json.simulation.err : JSON.stringify(json.simulation.err)
        throw new Error(`Mainnet simulation rejected: ${errStr}`)
      }
      const sig = await onSignAndBroadcast(json.unsignedTxBase64)
      setCreatorMsg({ ok: true, text: `${json.label || 'Creator action confirmed'}!`, sig })
      setConfirmRenounce(false)
      onRefresh()
    } catch (e: any) {
      setCreatorMsg({ ok: false, text: e?.message || 'Creator action failed' })
    } finally {
      setCreatorBusy(false)
    }
  }

  const copyText = (key: string, value: string) => {
    navigator.clipboard?.writeText(value).catch(() => {})
    setCopiedId(key)
    window.setTimeout(() => setCopiedId((curr) => (curr === key ? null : curr)), 1400)
  }

  useEffect(() => {
    const el = chartWrapRef.current
    if (!el) return

    const initialW = Math.max(280, el.clientWidth)
    const initialH = window.innerWidth < 640 ? 290 : 395
    lastChartSizeRef.current = { w: initialW, h: initialH }

    const chart = createChart(el, {
      width: initialW,
      height: initialH,
      layout: {
        background: { type: ColorType.Solid, color: '#07080d' },
        textColor: '#8b93a7',
        fontFamily: "'JetBrains Mono', ui-monospace, monospace",
        fontSize: 11,
      },
      grid: {
        vertLines: { color: 'rgba(255,255,255,0.035)' },
        horzLines: { color: 'rgba(255,255,255,0.05)' },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: 'rgba(255, 184, 0, 0.45)', style: LineStyle.Dashed, labelBackgroundColor: '#171925' },
        horzLine: { color: 'rgba(0, 255, 148, 0.45)', style: LineStyle.Dashed, labelBackgroundColor: '#171925' },
      },
      rightPriceScale: {
        borderColor: 'rgba(255,255,255,0.08)',
        scaleMargins: { top: 0.1, bottom: 0.22 },
      },
      timeScale: {
        borderColor: 'rgba(255,255,255,0.08)',
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 4,
      },
    })

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: '#00ff94',
      downColor: '#ff1e42',
      borderVisible: false,
      wickUpColor: '#00ff94',
      wickDownColor: '#ff4966',
      priceFormat: { type: 'price', precision: 4, minMove: 0.0001 },
    })

    const floorSeries = chart.addSeries(LineSeries, {
      color: '#ffb800',
      lineWidth: 2,
      lineStyle: LineStyle.Solid,
      crosshairMarkerVisible: true,
      crosshairMarkerRadius: 4,
      lastValueVisible: true,
      priceLineVisible: true,
      priceLineColor: 'rgba(255, 184, 0, 0.6)',
      priceLineStyle: LineStyle.Dotted,
      title: 'FLOOR',
      priceFormat: { type: 'price', precision: 4, minMove: 0.0001 },
    })

    const volSeries = chart.addSeries(HistogramSeries, {
      priceFormat: { type: 'volume' },
      priceScaleId: '',
      color: 'rgba(0, 229, 255, 0.22)',
    })
    volSeries.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } })

    const markersPlugin = createSeriesMarkers(candleSeries, [])

    chart.subscribeCrosshairMove((param) => {
      if (!param || !param.time) {
        setHoverReadout(null)
        return
      }
      const t = typeof param.time === 'number' ? param.time : Number(param.time)
      const bar = barByTimeRef.current.get(t)
      if (bar) setHoverReadout({ close: bar.close, navFloor: bar.navFloor, volSol: bar.volSol })
    })

    // Only genuine user DOM gestures lock the viewport (never async rAF range notifications from our own setData/fitContent!)
    const markUserInteraction = () => {
      if (lastFittedKeyRef.current !== null && barTimesRef.current.length > 1) {
        userModifiedViewportRef.current = true
      }
    }
    el.addEventListener('wheel', markUserInteraction, { passive: true })
    el.addEventListener('pointerdown', markUserInteraction, { passive: true })
    el.addEventListener('touchstart', markUserInteraction, { passive: true })

    chartRef.current = chart
    candleSeriesRef.current = candleSeries
    floorSeriesRef.current = floorSeries
    volSeriesRef.current = volSeries
    markersPluginRef.current = markersPlugin

    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect
      if (!rect || rect.width <= 0) return
      const nextW = Math.floor(rect.width)
      const nextH = window.innerWidth < 640 ? 290 : 395
      if (nextW === lastChartSizeRef.current.w && nextH === lastChartSizeRef.current.h) return
      lastChartSizeRef.current = { w: nextW, h: nextH }
      const savedRange = userModifiedViewportRef.current ? chart.timeScale().getVisibleLogicalRange() : null
      chart.applyOptions({ width: nextW, height: nextH })
      if (savedRange) {
        chart.timeScale().setVisibleLogicalRange(savedRange)
      }
    })
    ro.observe(el)

    return () => {
      ro.disconnect()
      el.removeEventListener('wheel', markUserInteraction)
      el.removeEventListener('pointerdown', markUserInteraction)
      el.removeEventListener('touchstart', markUserInteraction)
      markersPlugin.setMarkers([])
      chart.remove()
      chartRef.current = null
      candleSeriesRef.current = null
      floorSeriesRef.current = null
      volSeriesRef.current = null
      markersPluginRef.current = null
      lastFittedKeyRef.current = null
      lastFittedSourceRef.current = ''
      userModifiedViewportRef.current = false
      prevSeriesMetaRef.current = null
      lastMarkersSigRef.current = ''
    }
  }, [])

  // OHLCV + Floor + Volume updates: fit cleanly through initial hydration, NEVER reset post-load user viewport!
  useEffect(() => {
    const chart = chartRef.current
    const candleSeries = candleSeriesRef.current
    const floorSeries = floorSeriesRef.current
    const volSeries = volSeriesRef.current
    if (!chart || !candleSeries || !floorSeries || !volSeries) return

    // Ignore stale candles belonging to a previous mint/tf during route switch
    if (candlesRes && (candlesRes.mint !== mint || candlesRes.tf !== tf)) return

    const viewKey = `${mint}:${tf}:SOL`
    const rawBars = candlesRes?.candles ?? []
    const tfSecMap: Record<CandleTimeframe, number> = {
      '1m': 60,
      '5m': 300,
      '15m': 900,
      '1h': 3600,
      '4h': 14400,
      '1d': 86400,
    }
    let bars: CandleBar[] = rawBars
    let effectiveSource = candlesRes?.source ?? ''
    if (bars.length < 2) {
      const floorVal =
        bars[0]?.navFloor ||
        candlesRes?.latestNavFloorSol ||
        asset.navFloorSol ||
        (isToroSol ? state?.prices.navSol ?? 0 : 1.0)
      if (floorVal > 0) {
        const spotVal = bars[0]?.close || candlesRes?.latestSpotSol || asset.spotPriceSol || floorVal
        const step = tfSecMap[tf] || 900
        const nowB = Math.floor(Date.now() / 1000 / step) * step
        const startF = Math.min(floorVal, 1.0)
        bars = [3, 2, 1, 0].map((idx, pos) => {
          const f = startF + (floorVal - startF) * (pos / 3)
          const cVal = idx === 0 ? spotVal : f
          return {
            time: nowB - idx * step,
            open: f,
            high: Math.max(f, cVal),
            low: Math.min(f, cVal),
            close: cVal,
            navFloor: f,
            volSol: idx === 0 ? (bars[0]?.volSol ?? 0) : 0,
            volUsd: idx === 0 ? (bars[0]?.volUsd ?? 0) : 0,
            burnsCount: 0,
            swapsCount: 0,
          }
        })
        effectiveSource = 'fresh-launch-floor-baseline'
      }
    }
    const prevMeta = prevSeriesMetaRef.current
    const isSameViewKey = prevMeta?.key === viewKey

    if (bars.length === 0) {
      if (!isSameViewKey) {
        barByTimeRef.current = new Map()
        barTimesRef.current = []
        candleSeries.setData([])
        floorSeries.setData([])
        volSeries.setData([])
        lastFittedKeyRef.current = null
        lastFittedSourceRef.current = ''
        userModifiedViewportRef.current = false
        prevSeriesMetaRef.current = null
      }
      return
    }

    const curSolUsd = solUsdRef.current
    const toCandle = (b: CandleBar): CandlestickData<Time> => ({
      time: b.time as UTCTimestamp,
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
    })
    const toFloor = (b: CandleBar): LineData<Time> => ({
      time: b.time as UTCTimestamp,
      value: b.navFloor,
    })
    const toVol = (b: CandleBar): HistogramData<Time> => ({
      time: b.time as UTCTimestamp,
      value: b.volSol > 0 ? b.volSol : b.volUsd > 0 && curSolUsd > 0 ? b.volUsd / curSolUsd : 0,
      color: b.close >= b.open ? 'rgba(0, 255, 148, 0.25)' : 'rgba(255, 30, 66, 0.25)',
    })

    const map = new Map<number, CandleBar>()
    const times: number[] = []
    for (const b of bars) {
      map.set(b.time, b)
      times.push(b.time)
    }
    const firstTime = times[0]!
    const lastTime = times[times.length - 1]!
    const nextSource = effectiveSource
    const isFallback = (src: string) =>
      src === '' || src === 'onchain-nav-history' || src === 'fresh-launch-floor-baseline'

    // Fast-path incremental tip update: preserves exact zoom, pan, and Y-axis scale with zero relayout
    const canIncrementalUpdate =
      isSameViewKey &&
      lastFittedKeyRef.current === viewKey &&
      !isFallback(lastFittedSourceRef.current) &&
      prevMeta !== null &&
      firstTime === prevMeta.firstTime &&
      bars.length >= prevMeta.len &&
      bars.length - prevMeta.len <= 2 &&
      lastTime >= prevMeta.lastTime

    if (canIncrementalUpdate) {
      barByTimeRef.current = map
      barTimesRef.current = times
      const startIdx = Math.max(0, prevMeta.len - 1)
      let incrementalOk = true
      try {
        for (let i = startIdx; i < bars.length; i++) {
          const b = bars[i]!
          candleSeries.update(toCandle(b))
          floorSeries.update(toFloor(b))
          volSeries.update(toVol(b))
        }
      } catch {
        incrementalOk = false
      }
      if (incrementalOk) {
        prevSeriesMetaRef.current = { key: viewKey, firstTime, lastTime, len: bars.length }
        return
      }
    }

    // Full series load or backfill hydration
    const alreadyFittedForKey = lastFittedKeyRef.current === viewKey
    const prevRange: LogicalRange | null = alreadyFittedForKey ? chart.timeScale().getVisibleLogicalRange() : null
    const prevFirstTime = prevMeta?.key === viewKey ? prevMeta.firstTime : null
    const prevTimes = prevMeta?.key === viewKey ? barTimesRef.current : []

    const candleData: CandlestickData<Time>[] = []
    const floorData: LineData<Time>[] = []
    const volData: HistogramData<Time>[] = []
    for (const b of bars) {
      candleData.push(toCandle(b))
      floorData.push(toFloor(b))
      volData.push(toVol(b))
    }

    barByTimeRef.current = map
    barTimesRef.current = times

    // Allow clean fit through initial hydration stages (1-bar fallback -> fleet navHistory -> real /api/candles)
    // until user interacts OR real candles have been fitted once for this viewKey
    const isFallbackGrowth =
      alreadyFittedForKey &&
      !userModifiedViewportRef.current &&
      isFallback(lastFittedSourceRef.current) &&
      isFallback(nextSource) &&
      bars.length > (prevMeta?.len ?? 0)
    const isRealCandlesHydration =
      alreadyFittedForKey &&
      !userModifiedViewportRef.current &&
      isFallback(lastFittedSourceRef.current) &&
      !isFallback(nextSource)

    candleSeries.setData(candleData)
    floorSeries.setData(floorData)
    volSeries.setData(volData)

    if (!alreadyFittedForKey) {
      userModifiedViewportRef.current = false
      chart.timeScale().fitContent()
      lastFittedKeyRef.current = viewKey
      lastFittedSourceRef.current = nextSource
    } else if (isFallbackGrowth || isRealCandlesHydration) {
      chart.timeScale().fitContent()
      lastFittedSourceRef.current = nextSource
    } else if (prevRange !== null) {
      // Shift logical range if the rolling window added or dropped bars on the left so the exact same window stays in view
      let shift = 0
      if (prevFirstTime !== null && firstTime < prevFirstTime) {
        const added = times.findIndex((t) => t >= prevFirstTime)
        if (added > 0) shift = added
      } else if (prevFirstTime !== null && firstTime > prevFirstTime && prevTimes.length > 0) {
        const dropped = prevTimes.findIndex((t) => t >= firstTime)
        if (dropped > 0) shift = -dropped
      }
      chart.timeScale().setVisibleLogicalRange({
        from: prevRange.from + shift,
        to: prevRange.to + shift,
      })
    }

    prevSeriesMetaRef.current = { key: viewKey, firstTime, lastTime, len: bars.length }
  }, [candlesRes, mint, tf])

  // Burn markers update independently: NEVER touches setData or timeScale viewport!
  useEffect(() => {
    const markersPlugin = markersPluginRef.current
    if (!markersPlugin) return
    const times = barTimesRef.current
    if (times.length === 0 || burnMarkers.length === 0) {
      if (lastMarkersSigRef.current !== '') {
        lastMarkersSigRef.current = ''
        markersPlugin.setMarkers([])
      }
      return
    }
    const firstT = times[0]!
    const lastT = times[times.length - 1]!
    const seen = new Set<number>()
    const markers: SeriesMarker<Time>[] = []
    for (const m of burnMarkers) {
      if (m.time < firstT || m.time > lastT || seen.has(m.time)) continue
      seen.add(m.time)
      markers.push({
        time: m.time as UTCTimestamp,
        position: 'belowBar',
        color: '#ffb800',
        shape: 'arrowUp',
        text: 'BURN',
      })
    }
    const sig = markers.map((m) => String(m.time)).join(',')
    if (sig === lastMarkersSigRef.current) return
    lastMarkersSigRef.current = sig
    markersPlugin.setMarkers(markers)
  }, [burnMarkers, candlesRes, mint, tf])

  const filteredEvents = useMemo(() => {
    if (eventFilter === 'ALL') return events
    return events.filter((ev) => ev.kind.toUpperCase().includes(eventFilter))
  }, [events, eventFilter])

  const tokenDeepLink = buildAbsoluteShareUrl(buildTokenPath(mint, { tf, action }))
  const refShareLink = buildAbsoluteShareUrl(
    buildTokenPath(mint, { tf, action, ref: connectedWallet || refWallet || CHAIN.OPERATOR }),
  )

  const displaySpot = hoverReadout?.close ?? latestSpot
  const displayFloor = hoverReadout?.navFloor ?? latestFloor

  return (
    <div className="v2-terminal-wrap">
      {/* 3-NODE ANIMATED ARENA INFOGRAPHIC: Exit last, get the best price */}
      <section className="card d4-flow-banner" aria-label="How floor rises">
        <div className="d4-hook-strip">
          <span className="d4-hook-tag">
            <Crown size={12} style={{ color: 'var(--gold)' }} />
            Exit last, get the best price
          </span>
          <span className="muted mono" style={{ fontSize: 11 }}>
            {asset.kind === 'WRAPPED_SPL_T22' ? '100% Escrow-backed · Programmatic Vault' : '100% SOL-backed · Programmatic Pool'}
          </span>
        </div>
        <div className="d4-flow-nodes">
          <div className="d4-flow-node cyan">
            <div className="d4-node-icon"><Zap size={18} /></div>
            <div className="d4-node-copy">
              <span className="d4-node-step">1. DROP IN</span>
              {isToroSol ? (
                <>
                  <strong>{totalToroRigs} Operator Rigs</strong>
                  <small title="Declared Keeper-Induced Arb Flow + Organic DEX Tape">
                    {vol24hUsd > 0 ? `${formatUsd(vol24hUsd, 0)} 24h (Arb + Organic)` : 'Declared Arb + Organic'}
                  </small>
                </>
              ) : (
                <>
                  <strong>
                    {asset.tvlSol > 0 ? `${asset.tvlSol.toFixed(2)} SOL TVL` : 'Live On-Chain Pools'}
                  </strong>
                  <small>
                    {vol24hUsd > 0
                      ? `${formatUsd(vol24hUsd, 0)} 24h DEX Tape`
                      : asset.hasManagedPair
                        ? 'PDA POL + Orca Pools'
                        : 'Live On-Chain Pools'}
                  </small>
                </>
              )}
            </div>
          </div>

          <div className="d4-flow-connector" aria-hidden="true">
            <span className="d4-flow-beam" />
            <ArrowRight size={15} />
          </div>

          <div className="d4-flow-node burn">
            <div className="d4-node-icon"><Flame size={18} /></div>
            <div className="d4-node-copy">
              <span className="d4-node-step">2. TRADES ELIM SUPPLY</span>
              <strong className="d4-odo-inline">
                <Odometer
                  value={assetElimDisplay.toFixed(isToroSol || assetElimDisplay >= 1 ? 3 : 4)}
                  flashTrigger={odoTrigger}
                />{' '}
                {isToroSol ? 'ELIM' : `${asset.symbol} ELIM`}
              </strong>
              <small>{(liveFeeBps / 100).toFixed(liveFeeBps % 100 === 0 ? 0 : 2)}% Live T22 Fee</small>
            </div>
          </div>

          <div className="d4-flow-connector gold" aria-hidden="true">
            <span className="d4-flow-beam gold" />
            <ArrowRight size={15} />
          </div>

          <div className="d4-flow-node floor">
            <div className="d4-node-icon"><TrendingUp size={18} /></div>
            <div className="d4-node-copy">
              <span className="d4-node-step">3. HISTORICAL FLOOR</span>
              <strong className="pos d4-odo-inline">
                +<Odometer value={floorGainPct.toFixed(2)} flashTrigger={odoTrigger} />%
              </strong>
              <small>
                {yieldMetrics
                  ? `${yieldMetrics.elapsedDays.toFixed(1)}d · +${yieldMetrics.simpleDailyPct.toFixed(1)}%/d · ~${Math.round(yieldMetrics.vsStakingMultiple)}x SOL staking`
                  : isWrapAsset && (asset.wrapDepth ?? 0) >= 2 && asset.stackedFloorMultiplier
                    ? `Entry: ${formatFloorMetric(latestFloor)} (${asset.stackedFloorMultiplier.toFixed(4)}x stacked)`
                    : latestFloor > 0
                      ? `Entry Floor: ${formatFloorMetric(latestFloor)}`
                      : isWrapAsset
                        ? '100% Escrow'
                        : '100% SOL'}
              </small>
            </div>
          </div>
        </div>
        <div className="muted" style={{ fontSize: 11, marginTop: 6, lineHeight: 1.4 }}>
          Historical floor since inception (+{floorGainPct.toFixed(2)}%). New mints enter at today&apos;s floor ({latestFloor > 0 ? formatFloorMetric(latestFloor) : isWrapAsset ? '1.0000x' : '1.0000 SOL'}); future floor growth depends strictly on future fee burns + base staking yield.
        </div>

        {/* LIVE "WINNING" RACE BAR */}
        <div className="d4-race-wrap" aria-label="Floor performance vs SOL">
          <div className="d4-race-row">
            <span className="d4-race-lbl gold">
              <Crown size={12} /> {asset.symbol}
            </span>
            <div className="d4-race-track">
              <div
                className="d4-race-fill win"
                style={{ width: `${Math.min(100, Math.max(18, floorGainPct))}%` }}
              />
            </div>
            <strong className="d4-race-val pos">+{floorGainPct.toFixed(1)}%</strong>
          </div>
          <div className="d4-race-row">
            <span className="d4-race-lbl muted">Avg LST</span>
            <div className="d4-race-track">
              <div className="d4-race-fill lst" style={{ width: `${Math.min(100, Math.max(4, (7 / Math.max(10, floorGainPct)) * 100))}%` }} />
            </div>
            <strong className="d4-race-val muted">+7.0%</strong>
          </div>
          <div className="d4-race-row">
            <span className="d4-race-lbl muted">Plain SOL</span>
            <div className="d4-race-track">
              <div className="d4-race-fill sol" style={{ width: '3%' }} />
            </div>
            <strong className="d4-race-val muted">+0.0%</strong>
          </div>
        </div>
      </section>

      {/* MAIN 2-COLUMN STAGE: TRADINGVIEW CHART + 1 CLEAN ACTION CARD */}
      <section className="v2-terminal-grid">
        <div className="card v2-chart-card">
          {/* Compact Asset & Price Header */}
          <div className="d4-chart-top">
            <div className="d4-asset-pill">
              <TokenAvatar
                src={asset.imageUrl}
                mint={asset.mint}
                symbol={asset.symbol}
                name={asset.name}
                accentColor={presetSpec.accent}
                className="d4-avatar-xs"
                enlargeable
                loading="eager"
              />
              <strong className="d4-sym">{asset.symbol}</strong>
              <span className="micro-tag green">+{floorGainPct.toFixed(1)}% FLOOR</span>
              {(asset.wrapDepth ?? 0) >= 1 && (
                <span className="micro-tag cyan">
                  <Shield size={10} style={{ marginRight: 3 }} />
                  SHIELD x{asset.wrapDepth}
                </span>
              )}
              <span className="micro-tag" style={{ borderColor: presetSpec.accent, color: presetSpec.accent }}>
                ONLY UP
              </span>
              {assets.length > 1 && (
                <TokenSelector
                  variant="compact"
                  title="Switch Token Chart"
                  ariaLabel="Switch token"
                  testId="chart-token-switcher"
                  allowCustomMint={false}
                  options={buildRouterTokenCatalog({
                    assets,
                    navSol: state?.prices.navSol ?? 2.36,
                    solUsd: state?.prices.solUsd ?? 72.15,
                    t22Bps: state?.backing.transferFeeBps ?? liveFeeBps,
                  }).filter((opt) => assets.some((a) => a.mint === opt.mint))}
                  selectedMint={mint}
                  selectedOption={resolveFallbackTokenOption(
                    mint,
                    buildRouterTokenCatalog({
                      assets,
                      navSol: state?.prices.navSol ?? 2.36,
                      solUsd: state?.prices.solUsd ?? 72.15,
                      t22Bps: state?.backing.transferFeeBps ?? liveFeeBps,
                    }),
                  )}
                  onSelect={(nextMint) => onSelectAsset(nextMint)}
                />
              )}
            </div>

            <div className="d4-chart-actions">
              <button
                type="button"
                className="copy-mini"
                onClick={() => onOpenRouter(CHAIN.WSOL_MINT, mint)}
                title={`Quick swap ${asset.symbol} without leaving this page`}
                data-testid="chart-quick-swap-btn"
              >
                <ArrowRightLeft size={12} style={{ color: 'var(--gold)' }} />
                SWAP
              </button>
              <button type="button" className="copy-mini" onClick={() => onOpenCreateWrap(mint)} title="Stack PR #694 Shield Wrap">
                <Shield size={12} style={{ color: 'var(--cyan)' }} />
                +1 SHIELD
              </button>
              <button type="button" className="copy-mini" onClick={() => copyText('dl', tokenDeepLink)} title="Copy link">
                {copiedId === 'dl' ? <Check size={12} /> : <Link2 size={12} />}
                {copiedId === 'dl' ? 'COPIED' : 'LINK'}
              </button>
              <button type="button" className="copy-mini" onClick={() => copyText('ref', refShareLink)} title="Share referral link">
                {copiedId === 'ref' ? <Check size={12} /> : <Share2 size={12} />}
                {copiedId === 'ref' ? 'COPIED' : 'SHARE'}
              </button>
            </div>
          </div>

          {/* Crisp Numeric Strip + Timeframes */}
          <div className="v2-chart-toolbar">
            <div className="d4-live-nums">
              <span>
                DEX SPOT <b>{displaySpot > 0 ? formatFloorMetric(displaySpot) : '...'}</b>
              </span>
              <span className="gold">
                ON-CHAIN FLOOR <b>{displayFloor > 0 ? formatFloorMetric(displayFloor) : '...'}</b>
                {pendingLiftPct >= 0.01 && (
                  <small style={{ marginLeft: 6, color: 'var(--emerald)', fontWeight: 700 }}>
                    (+{pendingLiftPct.toFixed(2)}% pending)
                  </small>
                )}
              </span>
              <span className="d4-fee-rail-pill">
                T22 <b>{(liveFeeBps / 100).toFixed(liveFeeBps % 100 === 0 ? 0 : 2)}%</b>
                {nextEpochFeeBps != null && nextEpochFeeBps !== liveFeeBps && (
                  <small className="d4-fee-next">
                    Ep {nextFeeEpoch}
                    {scheduledFeeEtaHours != null ? ` ~${scheduledFeeEtaHours.toFixed(1)}h` : ''}: {(nextEpochFeeBps / 100).toFixed(nextEpochFeeBps % 100 === 0 ? 0 : 1)}%
                  </small>
                )}
              </span>
              {asset.feeRails && (
                <span
                  className="d4-fee-rail-pill muted"
                  title="Live on-chain Mint/Deposit fee, Burn/Exit fee, and PR #1508 anti-bot slot ratchet"
                >
                  MINT{' '}
                  <b>
                    {isWrapAsset ? asset.feeRails.wrapFeeBps : asset.feeRails.solDepositFeeBps}bp
                  </b>
                  {' · '}EXIT{' '}
                  <b>
                    {isWrapAsset ? asset.feeRails.unwrapFeeBps : asset.feeRails.solWithdrawalFeeBps}bp
                  </b>
                  {asset.feeRails.slotRefEnabled ? ` · #1508 ${asset.feeRails.slotRefFloorBps}bp+` : ''}
                </span>
              )}
              <span className={`d4-live-dot ${streamStatus === 'SSE LIVE' ? 'on' : ''}`}>
                <i /> LIVE
              </span>
            </div>

            <div className="v2-tf-group" role="tablist" aria-label="Timeframes">
              {TIMEFRAMES.map((t) => (
                <button
                  key={t}
                  type="button"
                  role="tab"
                  aria-selected={tf === t}
                  className={`v2-tf-btn ${tf === t ? 'active' : ''}`}
                  onClick={() => onChangeTf(t)}
                >
                  {t}
                </button>
              ))}
            </div>
          </div>

          <div ref={chartWrapRef} className="v2-lw-chart-container" />

          <div className="d4-chart-legend">
            <span><i style={{ background: '#00ff94' }} /> Spot Candles</span>
            <span><i style={{ background: '#ffb800' }} /> Gold Floor (Only Up)</span>
            <span><i style={{ background: '#ff1e42' }} /> {burnMarkers.length} Burns</span>
            {candlesLoading && <span className="muted">Syncing...</span>}
          </div>
        </div>

        {/* 1 CLEAN OPINIONATED ACTION CARD */}
        <aside className="card v2-action-dock">
          {isToroSol ? (
            renderMintRedeemSlot()
          ) : renderTokenSwapSlot ? (
            renderTokenSwapSlot()
          ) : (
            <div className="v2-dock-panel">
              <div className="d4-dock-title">Trade {asset.symbol}</div>
              <div className="d4-kpi-pair">
                <div className="v2-mini-kpi">
                  <span className="v2-mini-lbl">SPOT</span>
                  <strong className="v2-mini-val">{formatFloorMetric(latestSpot)}</strong>
                </div>
                <div className="v2-mini-kpi gold">
                  <span className="v2-mini-lbl">FLOOR</span>
                  <strong className="v2-mini-val">{formatFloorMetric(latestFloor)}</strong>
                </div>
              </div>
              <button
                type="button"
                className="cta-primary"
                onClick={() => onOpenRouter(CHAIN.WSOL_MINT, mint)}
              >
                <Zap size={15} />
                Swap in 1 Tx
              </button>
            </div>
          )}

          {/* Collapsed Pro Drawer (Wrap / 60-40 Crank / Links) */}
          <div className="d4-drawer">
            <button
              type="button"
              className="d4-drawer-sum"
              aria-expanded={moreOpen}
              onClick={() => setMoreOpen((v) => !v)}
            >
              <span>More Actions &amp; 60/40 Crank</span>
              <ChevronDown size={14} />
            </button>
            {moreOpen && (
            <div className="d4-drawer-body">
              <div
                className="v2-waterfall-bar"
                title={`${waterfall.protocolSinkPct.toFixed(1)}% Sink / ${waterfall.crankTipPct.toFixed(1)}% Tip / ${waterfall.burnToNavPct.toFixed(1)}% Burn / ${waterfall.addPolLiqPct.toFixed(1)}% LP`}
              >
                <div style={{ width: `${waterfall.protocolSinkPct}%`, background: '#ff1e42' }} />
                <div style={{ width: `${waterfall.burnToNavPct}%`, background: '#ffb800' }} />
                <div style={{ width: `${waterfall.addPolLiqPct}%`, background: '#00ff94' }} />
              </div>
              <div className="d4-bar-labels">
                <span>{waterfall.protocolSinkPct.toFixed(1)}% Sink</span>
                <span>{waterfall.crankTipPct.toFixed(1)}% Tip</span>
                <span className="gold">{burnSharePctLabel}% Burn</span>
                <span className="pos">{lpSharePctLabel}% LP</span>
              </div>
              <button
                type="button"
                className="cta-primary d4-cta-glow"
                disabled={cranking}
                onClick={() => void handleRunCrank()}
                data-testid="run-60-40-crank-btn"
              >
                <Flame size={14} />
                {cranking
                  ? 'Simulating & Signing Crank...'
                  : connectedWallet
                    ? `Run ${burnSharePctLabel}/${lpSharePctLabel} Crank (1 Tx)`
                    : 'Connect Wallet to Crank'}
              </button>
              {crankMsg && (
                <div className={`sim-box ${crankMsg.ok ? 'ok' : 'bad'}`}>
                  {crankMsg.text}
                  {crankMsg.sig && (
                    <>
                      {' '}
                      <a
                        href={`https://solscan.io/tx/${crankMsg.sig}`}
                        target="_blank"
                        rel="noreferrer"
                        style={{ color: 'var(--emerald)', textDecoration: 'underline' }}
                      >
                        Solscan
                      </a>
                    </>
                  )}
                </div>
              )}
              <div className="v2-dock-btn-row">
                <button type="button" className="cta-sec" onClick={() => onOpenRouter(CHAIN.WSOL_MINT, mint)}>
                  <ArrowRightLeft size={13} /> Router
                </button>
                <button type="button" className="cta-sec" onClick={() => onOpenCreateWrap(mint)}>
                  <Shield size={13} /> +1 Shield Wrap
                </button>
              </div>
              <div className="d4-tiny-meta">
                <span>
                  {asset.creatorRenounced
                    ? 'Creator Renounced (PDA-Owned)'
                    : asset.hasManagedPair
                      ? 'PDA-Managed Pair Live (Mainnet Beta)'
                      : 'On-Chain Verified'}
                </span>
                <a href={`https://solscan.io/token/${mint}`} target="_blank" rel="noreferrer">
                  Solscan <ExternalLink size={10} />
                </a>
              </div>
            </div>
            )}
          </div>

          {/* Collapsible Live On-Chain Authorities & Security Disclosure Card (100% live RPC data!) */}
          <div className="d4-drawer" data-testid="authorities-security-card">
            <button
              type="button"
              className="d4-drawer-sum"
              aria-expanded={securityOpen}
              onClick={() => setSecurityOpen((v) => !v)}
            >
              <span>On-Chain Authorities &amp; Security</span>
              <ChevronDown size={14} />
            </button>
            {securityOpen && (
              <div className="d4-drawer-body" style={{ fontSize: 11, gap: 6 }}>
                <div className="d4-tiny-meta">
                  <span className="muted">Mint Auth</span>
                  <code title={asset.authorities?.mintAuthority || 'Revoked'}>
                    {shortPk(asset.authorities?.mintAuthority)}
                  </code>
                </div>
                <div className="d4-tiny-meta">
                  <span className="muted">Freeze Auth</span>
                  <code className={!asset.authorities?.freezeAuthority ? 'pos' : ''}>
                    {shortPk(asset.authorities?.freezeAuthority)}
                  </code>
                </div>
                <div className="d4-tiny-meta">
                  <span className="muted">Fee Config Auth</span>
                  <span style={{ textAlign: 'right' }}>
                    {asset.authorities?.transferFeeConfigAuthority ? (
                      <>
                        <strong
                          style={{
                            color: asset.authorities.feeAuthorityKind === 'EOA Wallet' ? 'var(--gold)' : 'var(--emerald)',
                          }}
                        >
                          {asset.authorities.feeAuthorityKind}
                        </strong>{' '}
                        <code title={asset.authorities.transferFeeConfigAuthority}>
                          {shortPk(asset.authorities.transferFeeConfigAuthority)}
                        </code>
                      </>
                    ) : (
                      <code>Revoked (None)</code>
                    )}
                  </span>
                </div>
                <div className="d4-tiny-meta">
                  <span className="muted">Withdraw Withheld</span>
                  <code title={asset.authorities?.withdrawWithheldAuthority || ''}>
                    {shortPk(asset.authorities?.withdrawWithheldAuthority)}
                  </code>
                </div>
                {asset.feeRails && (
                  <div
                    data-testid="live-fee-rails"
                    style={{
                      borderTop: '1px solid rgba(255,255,255,0.08)',
                      paddingTop: 6,
                      display: 'grid',
                      gap: 4,
                    }}
                  >
                    <div className="d4-tiny-meta">
                      <span className="muted">Transfer Fee (T22)</span>
                      <strong>
                        {(asset.feeRails.transferFeeBps / 100).toFixed(2)}% ({asset.feeRails.transferFeeBps}bp)
                      </strong>
                    </div>
                    <div className="d4-tiny-meta">
                      <span className="muted">
                        {asset.kind === 'WRAPPED_SPL_T22' ? 'Wrap / Mint Fee' : 'SolDeposit / Mint Fee'}
                      </span>
                      <strong>
                        {asset.kind === 'WRAPPED_SPL_T22'
                          ? `${(asset.feeRails.wrapFeeBps / 100).toFixed(2)}% (${asset.feeRails.wrapFeeBps}bp)`
                          : `${(asset.feeRails.solDepositFeeBps / 100).toFixed(2)}% (${asset.feeRails.solDepositFeeBps}bp)`}
                      </strong>
                    </div>
                    <div className="d4-tiny-meta">
                      <span className="muted">
                        {asset.kind === 'WRAPPED_SPL_T22' ? 'Unwrap / Burn Fee' : 'SolWithdraw / Exit Fee'}
                      </span>
                      <strong>
                        {asset.kind === 'WRAPPED_SPL_T22'
                          ? `${(asset.feeRails.unwrapFeeBps / 100).toFixed(2)}% (${asset.feeRails.unwrapFeeBps}bp)`
                          : `${(asset.feeRails.solWithdrawalFeeBps / 100).toFixed(2)}% (${asset.feeRails.solWithdrawalFeeBps}bp)`}
                        {asset.feeRails.nextSolWithdrawalFeeBps != null &&
                          asset.feeRails.nextSolWithdrawalFeeBps !== asset.feeRails.solWithdrawalFeeBps && (
                            <small className="gold" style={{ marginLeft: 4 }}>
                              (next {asset.feeRails.nextSolWithdrawalFeeBps}bp)
                            </small>
                          )}
                      </strong>
                    </div>
                    <div className="d4-tiny-meta">
                      <span className="muted">PR #1508 Slot Ratchet</span>
                      <strong className={asset.feeRails.slotRefEnabled ? 'pos' : 'muted'}>
                        {asset.feeRails.slotRefEnabled
                          ? `ON · Humans 0bp · Bots ${asset.feeRails.slotRefFloorBps}..${asset.feeRails.slotRefCapBps}bp`
                          : 'OFF'}
                      </strong>
                    </div>
                  </div>
                )}
                {asset.programAuthority && (
                  <>
                    <div className="d4-tiny-meta" style={{ borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: 6 }}>
                      <span className="muted">Program Upgrade Auth</span>
                      <span style={{ textAlign: 'right' }}>
                        <code title={asset.programAuthority.upgradeAuthority || 'Immutable'}>
                          {shortPk(asset.programAuthority.upgradeAuthority)}
                        </code>
                        {asset.programAuthority.upgradeAuthority && (
                          <small className="gold" style={{ display: 'block', fontSize: 10 }}>
                            Upgradeable during v2.x rollout (slot {asset.programAuthority.lastDeploySlot})
                          </small>
                        )}
                      </span>
                    </div>
                    <div className="d4-tiny-meta">
                      <span className="muted">Audit Status</span>
                      <span className="gold">{asset.programAuthority.auditStatus}</span>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>

          {/* Collapsible Creator Controls (rendered ONLY for active unrenounced on-chain creator!) */}
          {isActiveOnChainCreator && (
            <div className="d4-drawer" data-testid="creator-controls-drawer">
              <button
                type="button"
                className="d4-drawer-sum"
                aria-expanded={creatorOpen}
                onClick={() => setCreatorOpen((v) => !v)}
              >
                <span>Creator Controls (Bounded Levers)</span>
                <ChevronDown size={14} />
              </button>
              {creatorOpen && (
                <div className="d4-drawer-body">
                  <div className="d4-adv-row">
                    <span>Transfer Fee: {(creatorFeeDraft / 100).toFixed(2)}% ({creatorFeeDraft}bp)</span>
                    <input
                      type="range"
                      min={50}
                      max={500}
                      step={25}
                      value={creatorFeeDraft}
                      onChange={(e) => setCreatorFeeDraft(Number(e.target.value))}
                    />
                  </div>
                  <button
                    type="button"
                    className="cta-sec"
                    disabled={creatorBusy}
                    onClick={() => void handleCreatorAction('set_fee')}
                  >
                    {creatorBusy ? 'Signing...' : `Update Bounded Fee -> ${(creatorFeeDraft / 100).toFixed(2)}% (1 Tx)`}
                  </button>
                  <button
                    type="button"
                    className="cta-sec"
                    disabled={creatorBusy}
                    style={{
                      borderColor: confirmRenounce ? '#ff1e42' : 'rgba(255,30,66,0.45)',
                      color: '#ff6b81',
                    }}
                    onClick={() => void handleCreatorAction('renounce')}
                  >
                    {confirmRenounce
                      ? 'Confirm Permanent Renounce (Irreversible!)'
                      : 'Renounce Creator Authority Forever'}
                  </button>
                  {confirmRenounce && (
                    <button
                      type="button"
                      className="copy-mini"
                      onClick={() => setConfirmRenounce(false)}
                    >
                      Cancel
                    </button>
                  )}
                  {creatorMsg && (
                    <div className={`sim-box ${creatorMsg.ok ? 'ok' : 'bad'}`}>
                      {creatorMsg.text}
                      {creatorMsg.sig && (
                        <>
                          {' '}
                          <a
                            href={`https://solscan.io/tx/${creatorMsg.sig}`}
                            target="_blank"
                            rel="noreferrer"
                            style={{ color: 'var(--emerald)', textDecoration: 'underline' }}
                          >
                            Solscan
                          </a>
                        </>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </aside>
      </section>

      {/* COMPACT LIVE ELIM FEED */}
      <section className="card d4-activity-card">
        <div className="v2-tape-head">
          <div className="d4-sec-h">
            <Flame size={15} style={{ color: 'var(--gold)' }} />
            <strong>ELIM FEED</strong>
            <span className="micro-tag green">{filteredEvents.length} LIVE</span>
          </div>
          <div className="v2-filter-pills">
            {EVENT_FILTERS.map((f) => (
              <button
                key={f}
                type="button"
                className={`v2-filter-pill ${eventFilter === f ? 'active' : ''}`}
                onClick={() => setEventFilter(f)}
              >
                {f}
              </button>
            ))}
          </div>
        </div>

        <div className="d4-feed-list">
          {filteredEvents.length === 0 ? (
            <div className="d4-empty-row">Listening on Solana mainnet...</div>
          ) : (
            filteredEvents.slice(0, 10).map((ev) => (
              <a
                key={`${ev.sig}:${ev.ixIndex}`}
                className={`d4-feed-row ${ev.isNew ? 'v2-row-flash' : ''}`}
                href={`https://solscan.io/tx/${ev.sig}`}
                target="_blank"
                rel="noreferrer"
              >
                <span className="d4-feed-kind" style={{ color: eventColor(ev.kind) }}>
                  {ev.kind}
                </span>
                <span className="d4-feed-detail">{ev.detail || ev.label}</span>
                {ev.toroBurned > 0 && (
                  <span className="d4-feed-burn">-{ev.toroBurned.toFixed(4)}</span>
                )}
                <span className="d4-feed-time">{timeAgo(ev.blockTime)}</span>
                <ExternalLink size={11} style={{ color: 'var(--muted)', flexShrink: 0 }} />
              </a>
            ))
          )}
        </div>
      </section>
    </div>
  )
}
