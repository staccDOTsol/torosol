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
  ArrowRightLeft,
  Check,
  ChevronDown,
  ExternalLink,
  Flame,
  Share2,
  Shield,
  Zap,
} from 'lucide-react'
import { CHAIN, FORMAL_PROOFS, LINKS, formatUsd, timeAgo } from '../lib/constants'
import { AGGRO_PRESETS, calcCrankWaterfall } from '../lib/protocolMath'
import { simulateDeltaNeutralTorosolLp } from '../lib/blenderInteropMath'
import { buildRouterTokenCatalog, resolveFallbackTokenOption } from '../lib/protocolTx'
import { buildAbsoluteShareUrl, buildTokenPath } from '../lib/router'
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

const TIMEFRAMES: CandleTimeframe[] = ['15m', '1h', '4h', '1d']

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
  renderExtraDetailsSlot?: () => React.ReactNode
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

function humanEventKind(kind: string): string {
  const k = kind.toUpperCase()
  if (k.includes('CRANK') || k.includes('BURN')) return 'Burn'
  if (k.includes('MINT')) return 'Buy'
  if (k.includes('REDEEM')) return 'Sell'
  if (k.includes('UNWRAP')) return 'Unwrap'
  if (k.includes('WRAP')) return 'Wrap'
  if (k.includes('FEE')) return 'Fee'
  if (k.includes('LAUNCH')) return 'Launch'
  if (k.includes('SWAP') || k.includes('ORCA')) return 'Swap'
  return 'Trade'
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
  totalBurntToroSol,
  onChangeTf,
  onSelectAsset,
  onOpenRouter,
  onOpenCreateWrap,
  onRefresh,
  onOpenConnectWallet,
  onSignAndBroadcast,
  renderMintRedeemSlot,
  renderTokenSwapSlot,
  renderExtraDetailsSlot,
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
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [detailsOpen, setDetailsOpen] = useState(action === 'crank' || action === 'wrap')
  const [cranking, setCranking] = useState(false)
  const [crankMsg, setCrankMsg] = useState<{ ok: boolean; text: string; sig?: string } | null>(null)
  const [creatorFeeDraft, setCreatorFeeDraft] = useState<number>(asset.currentFeeBps || 200)
  const [creatorBusy, setCreatorBusy] = useState(false)
  const [creatorMsg, setCreatorMsg] = useState<{ ok: boolean; text: string; sig?: string } | null>(null)
  const [confirmRenounce, setConfirmRenounce] = useState(false)
  const [blenderPreset, setBlenderPreset] = useState<'cc' | 'dn' | 'hybrid'>('hybrid')
  const [blenderActionTab, setBlenderActionTab] = useState<'deposit' | 'withdraw'>('deposit')
  const [blenderAmount, setBlenderAmount] = useState('1')
  const [blenderAmountDirty, setBlenderAmountDirty] = useState(false)
  const [blenderBusy, setBlenderBusy] = useState(false)
  const [blenderMsg, setBlenderMsg] = useState<{ ok: boolean; text: string; sig?: string } | null>(null)
  const [blenderVaultInfo, setBlenderVaultInfo] = useState<{
    totalAssetsUsdc: number
    sharePriceUsdc: number
    walletUsdcBalance: number
    walletShareBalance: number
    walletShareRaw: string
  } | null>(null)

  const formatMaxUsdc = (bal: number): string => {
    const floored = Math.floor(bal * 100) / 100
    return floored >= 0.01 ? floored.toFixed(2) : bal > 0 ? bal.toFixed(4) : '0'
  }

  const refreshBlenderVault = async (walletAddr: string | null) => {
    try {
      const qs = walletAddr ? `?wallet=${encodeURIComponent(walletAddr)}` : ''
      const res = await fetch(`/api/blender/vault${qs}`)
      if (!res.ok) return
      const j = (await res.json()) as {
        ok?: boolean
        totalAssetsUsdc?: number
        sharePriceUsdc?: number
        walletUsdcBalance?: number
        walletShareBalance?: number
        walletShareRaw?: string
      }
      if (!j.ok) return
      const nextInfo = {
        totalAssetsUsdc: Number(j.totalAssetsUsdc ?? 0),
        sharePriceUsdc: Number(j.sharePriceUsdc ?? 1),
        walletUsdcBalance: Number(j.walletUsdcBalance ?? 0),
        walletShareBalance: Number(j.walletShareBalance ?? 0),
        walletShareRaw: String(j.walletShareRaw ?? '0'),
      }
      setBlenderVaultInfo(nextInfo)
      if (walletAddr && !blenderAmountDirty && blenderActionTab === 'deposit') {
        if (nextInfo.walletUsdcBalance >= 0.01 && nextInfo.walletUsdcBalance < 1) {
          setBlenderAmount(formatMaxUsdc(nextInfo.walletUsdcBalance))
        } else if (nextInfo.walletUsdcBalance >= 10) {
          setBlenderAmount('10')
        } else if (nextInfo.walletUsdcBalance >= 1) {
          setBlenderAmount('1')
        }
      }
    } catch {
      // Non-fatal background refresh
    }
  }

  useEffect(() => {
    setBlenderAmountDirty(false)
    void refreshBlenderVault(connectedWallet)
  }, [connectedWallet])

  const parsedBlenderAmt = Number(blenderAmount)
  const blenderBalanceInsufficient =
    Boolean(connectedWallet && blenderVaultInfo && Number.isFinite(parsedBlenderAmt) && parsedBlenderAmt > 0) &&
    (blenderActionTab === 'deposit'
      ? parsedBlenderAmt > (blenderVaultInfo?.walletUsdcBalance ?? 0) + 1e-6
      : parsedBlenderAmt > (blenderVaultInfo?.walletShareBalance ?? 0) + 1e-9)

  const handleBlenderTx = async () => {
    setBlenderMsg(null)
    if (!connectedWallet) {
      onOpenConnectWallet?.()
      return
    }
    if (!onSignAndBroadcast) {
      setBlenderMsg({ ok: false, text: 'Wallet signing unavailable' })
      return
    }
    const amt = Number(blenderAmount)
    if (!Number.isFinite(amt) || amt <= 0) {
      setBlenderMsg({
        ok: false,
        text: blenderActionTab === 'deposit' ? 'Enter a USDC amount >= 0.01' : 'Enter a bVAULT share amount > 0',
      })
      return
    }
    if (blenderActionTab === 'deposit' && amt < 0.01) {
      setBlenderMsg({ ok: false, text: 'Minimum deposit is 0.01 USDC' })
      return
    }
    if (blenderVaultInfo) {
      if (blenderActionTab === 'deposit' && amt > blenderVaultInfo.walletUsdcBalance + 1e-6) {
        setBlenderMsg({
          ok: false,
          text: `Insufficient USDC (wallet has ${blenderVaultInfo.walletUsdcBalance.toFixed(2)} USDC). Click Use Max to adjust.`,
        })
        return
      }
      if (blenderActionTab === 'withdraw' && amt > blenderVaultInfo.walletShareBalance + 1e-9) {
        setBlenderMsg({
          ok: false,
          text: `Insufficient bVAULT (wallet has ${blenderVaultInfo.walletShareBalance.toFixed(4)} bVAULT).`,
        })
        return
      }
    }
    setBlenderBusy(true)
    try {
      const useMaxRaw =
        blenderActionTab === 'withdraw' &&
        blenderVaultInfo &&
        blenderVaultInfo.walletShareRaw !== '0' &&
        Math.abs(amt - blenderVaultInfo.walletShareBalance) < 1e-6
      const res = await fetch('/api/blender/prepare-tx', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          payer: connectedWallet,
          action: blenderActionTab,
          amount: amt,
          ...(useMaxRaw ? { sharesRaw: blenderVaultInfo.walletShareRaw } : {}),
          slippageBps: 100,
        }),
      })
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean
        error?: string
        unsignedTxBase64?: string
        estimatedOut?: number
        simulation?: { ok: boolean; err: unknown; errorMessage?: string | null }
      }
      if (!res.ok || !json.unsignedTxBase64) {
        throw new Error(json?.error || `BlenderVaults prepare failed (HTTP ${res.status})`)
      }
      if (json.simulation && !json.simulation.ok) {
        throw new Error(
          json.simulation.errorMessage ||
            (blenderActionTab === 'deposit'
              ? 'Mainnet deposit simulation failed - verify USDC and SOL balance and retry'
              : 'Mainnet withdraw simulation failed - verify bVAULT and SOL balance and retry'),
        )
      }
      const sig = await onSignAndBroadcast(json.unsignedTxBase64)
      setBlenderMsg({
        ok: true,
        text:
          blenderActionTab === 'deposit'
            ? `Deposited ${amt} USDC into mainnet BlenderVault (~${Number(json.estimatedOut ?? 0).toFixed(4)} bVAULT)`
            : `Withdrew ${amt} bVAULT (~${Number(json.estimatedOut ?? 0).toFixed(4)} USDC)`,
        sig,
      })
      void refreshBlenderVault(connectedWallet)
      onRefresh()
    } catch (e: any) {
      setBlenderMsg({ ok: false, text: e?.message || 'BlenderVaults transaction failed' })
    } finally {
      setBlenderBusy(false)
    }
  }

  useEffect(() => {
    setCreatorFeeDraft(asset.currentFeeBps || 200)
    setConfirmRenounce(false)
    setCreatorMsg(null)
    setCrankMsg(null)
  }, [mint, asset.currentFeeBps])

  useEffect(() => {
    if (action === 'crank' || action === 'wrap') setDetailsOpen(true)
  }, [action])

  const solUsd = state?.prices.solUsd ?? 72.15
  const solUsdRef = useRef(solUsd)
  solUsdRef.current = solUsd
  const isToroSol = mint === CHAIN.TORO_MINT
  const isWrapAsset = asset.kind === 'WRAPPED_SPL_T22'
  const formatFloorMetric = (v: number) => (isWrapAsset ? `${v.toFixed(4)}x` : `${v.toFixed(4)} SOL`)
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
    const initialH = window.innerWidth < 640 ? 235 : 390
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
      const nextH = window.innerWidth < 640 ? 235 : 390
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
    const toCandle = (b: CandleBar): CandlestickData<Time> => {
      const floorRef = b.navFloor > 0 ? b.navFloor : Math.min(b.open, b.close)
      const safeLow =
        floorRef > 1.15 && b.low < floorRef * 0.72
          ? Math.min(b.open, b.close, floorRef * 0.96)
          : b.low
      const safeHigh =
        floorRef > 0 && b.high > floorRef * 1.35
          ? Math.max(b.open, b.close, floorRef * 1.15)
          : b.high
      return {
        time: b.time as UTCTimestamp,
        open: b.open,
        high: Math.max(b.open, b.close, safeHigh),
        low: Math.min(b.open, b.close, safeLow),
        close: b.close,
      }
    }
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
    const eligible: number[] = []
    for (const m of burnMarkers) {
      if (m.time < firstT || m.time > lastT || seen.has(m.time)) continue
      seen.add(m.time)
      eligible.push(m.time)
    }
    eligible.sort((a, b) => a - b)
    const step = Math.max(1, Math.ceil(eligible.length / 12))
    const markers: SeriesMarker<Time>[] = []
    for (let i = 0; i < eligible.length; i += step) {
      markers.push({
        time: eligible[i]! as UTCTimestamp,
        position: 'belowBar',
        color: '#ffb800',
        shape: 'circle',
        size: 0.6,
        text: '',
      })
    }
    const sig = markers.map((m) => String(m.time)).join(',')
    if (sig === lastMarkersSigRef.current) return
    lastMarkersSigRef.current = sig
    markersPlugin.setMarkers(markers)
  }, [burnMarkers, candlesRes, mint, tf])

  const refShareLink = buildAbsoluteShareUrl(
    buildTokenPath(mint, { tf, action, ref: connectedWallet || refWallet || CHAIN.OPERATOR }),
  )

  const displaySpot = hoverReadout?.close ?? latestSpot
  const displayFloor = hoverReadout?.navFloor ?? latestFloor
  const tokenCatalog = useMemo(
    () =>
      buildRouterTokenCatalog({
        assets,
        navSol: state?.prices.navSol ?? 2.36,
        solUsd: state?.prices.solUsd ?? 72.15,
        t22Bps: state?.backing.transferFeeBps ?? liveFeeBps,
      }),
    [assets, state?.prices.navSol, state?.prices.solUsd, state?.backing.transferFeeBps, liveFeeBps],
  )

  return (
    <div className="v2-terminal-wrap">
      {/* COMPACT HERO STRIP (<= 76px): Token + Floor + 1 Plain Sentence */}
      <section className="card d4-hero-strip" aria-label="Token summary">
        <div className="d4-hero-left">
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
          <div className="d4-hero-id">
            <div className="d4-hero-title-row">
              <h1 className="d4-sym">{asset.symbol}</h1>
              <span className="micro-tag green">+{floorGainPct.toFixed(1)}%</span>
              {assets.length > 1 && (
                <TokenSelector
                  variant="compact"
                  title="Switch Token"
                  ariaLabel="Switch token"
                  testId="chart-token-switcher"
                  allowCustomMint={false}
                  options={tokenCatalog.filter((opt) => assets.some((a) => a.mint === opt.mint))}
                  selectedMint={mint}
                  selectedOption={resolveFallbackTokenOption(mint, tokenCatalog)}
                  onSelect={(nextMint) => onSelectAsset(nextMint)}
                />
              )}
            </div>
            <div className="d4-hero-sub">
              {isWrapAsset
                ? '100% escrow-backed. Fees burn supply so the floor rises.'
                : '100% SOL-backed. Fees burn supply so the floor rises.'}
            </div>
          </div>
        </div>

        <div className="d4-hero-prices">
          <div className="d4-hero-stat">
            <span>Floor</span>
            <strong className="gold">{displayFloor > 0 ? formatFloorMetric(displayFloor) : '...'}</strong>
          </div>
          <div className="d4-hero-stat">
            <span>Price</span>
            <strong>{displaySpot > 0 ? formatFloorMetric(displaySpot) : '...'}</strong>
          </div>
        </div>
      </section>

      {/* MAIN 2-COLUMN STAGE: CHART LEFT, BUY/SELL RIGHT (MOBILE: BUY FIRST!) */}
      <section className="v2-terminal-grid">
        <div className="card v2-chart-card">
          {/* Clean Chart Toolbar: Hover Prices + 4 Timeframes + Swap/Share */}
          <div className="v2-chart-toolbar">
            <div className="d4-live-nums">
              <span>
                Price <b>{displaySpot > 0 ? formatFloorMetric(displaySpot) : '...'}</b>
              </span>
              <span className="gold">
                Floor <b>{displayFloor > 0 ? formatFloorMetric(displayFloor) : '...'}</b>
              </span>
            </div>

            <div className="d4-chart-right-tools">
              <div className="v2-tf-group" role="tablist" aria-label="Timeframe">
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
              <button
                type="button"
                className="copy-mini"
                onClick={() => onOpenRouter(CHAIN.WSOL_MINT, mint)}
                title={`Swap ${asset.symbol}`}
                data-testid="chart-quick-swap-btn"
              >
                <ArrowRightLeft size={12} />
                Swap
              </button>
              <button
                type="button"
                className="copy-mini"
                onClick={() => copyText('ref', refShareLink)}
                title="Copy share link"
                aria-label="Share token link"
              >
                {copiedId === 'ref' ? <Check size={12} className="pos" /> : <Share2 size={12} />}
              </button>
            </div>
          </div>

          <div ref={chartWrapRef} className="v2-lw-chart-container" />

          <div className="d4-chart-legend">
            <span><i style={{ background: '#00ff94' }} /> Price</span>
            <span><i style={{ background: '#ffb800' }} /> Floor</span>
            {burnMarkers.length > 0 && <span><i style={{ background: '#ffb800', borderRadius: '50%' }} /> Burns ({burnMarkers.length})</span>}
            {candlesLoading && <span className="muted">Syncing...</span>}
          </div>
        </div>

        {/* 1 CLEAN ACTION CARD (NO STACKED DRAWERS) */}
        <aside className="card v2-action-dock">
          {isToroSol ? (
            renderMintRedeemSlot()
          ) : renderTokenSwapSlot ? (
            renderTokenSwapSlot()
          ) : (
            <div className="v2-dock-panel">
              <div className="d4-dock-title">Buy {asset.symbol}</div>
              <div className="d4-kpi-pair">
                <div className="v2-mini-kpi">
                  <span className="v2-mini-lbl">PRICE</span>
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
                Buy {asset.symbol}
              </button>
            </div>
          )}
        </aside>
      </section>

      {/* ONE SINGLE COLLAPSED DETAILS DRAWER (ALL ON-CHAIN PROOF, FEES, CRANK, AUTHORITIES & CREATOR) */}
      <section className="card d4-details-card" data-testid="authorities-security-card">
        <button
          type="button"
          className="d4-drawer-sum"
          aria-expanded={detailsOpen}
          onClick={() => setDetailsOpen((v) => !v)}
        >
          <span>Details, Fees &amp; On-Chain Proof</span>
          <ChevronDown size={15} />
        </button>

        {detailsOpen && (
          <div className="d4-details-body">
            <p className="d4-details-note">
              Historical floor gain since launch is +{floorGainPct.toFixed(2)}%. New buys enter at today&apos;s on-chain floor ({latestFloor > 0 ? formatFloorMetric(latestFloor) : isWrapAsset ? '1.0000x' : '1.0000 SOL'}); future floor growth depends strictly on future fee burns and staking yield.
            </p>

            <div className="d4-details-grid">
              {/* Column 1: Fees, Crank & Quick Actions */}
              <div className="d4-details-panel">
                <div className="d4-details-h">Fees &amp; Supply Burn</div>
                <div className="d4-tiny-meta">
                  <span className="muted">Total Burned</span>
                  <strong>{assetElimDisplay.toFixed(isToroSol || assetElimDisplay >= 1 ? 3 : 4)} {asset.symbol}</strong>
                </div>
                {vol24hUsd > 0 && (
                  <div className="d4-tiny-meta">
                    <span className="muted">24h Volume</span>
                    <strong>{formatUsd(vol24hUsd, 0)}</strong>
                  </div>
                )}
                <div className="d4-tiny-meta">
                  <span className="muted">Transfer Fee</span>
                  <strong>
                    {(liveFeeBps / 100).toFixed(liveFeeBps % 100 === 0 ? 0 : 2)}%
                    {nextEpochFeeBps != null && nextEpochFeeBps !== liveFeeBps && (
                      <small className="gold" style={{ marginLeft: 5 }}>
                        (Next Ep {nextFeeEpoch}
                        {scheduledFeeEtaHours != null ? ` ~${scheduledFeeEtaHours.toFixed(1)}h` : ''}: {(nextEpochFeeBps / 100).toFixed(nextEpochFeeBps % 100 === 0 ? 0 : 1)}%)
                      </small>
                    )}
                  </strong>
                </div>
                {pendingLiftPct >= 0.01 && (
                  <div className="d4-tiny-meta">
                    <span className="muted">Pending Floor Lift</span>
                    <strong className="pos">+{pendingLiftPct.toFixed(2)}%</strong>
                  </div>
                )}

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
                  className="cta-sec"
                  disabled={cranking}
                  onClick={() => void handleRunCrank()}
                  data-testid="run-60-40-crank-btn"
                >
                  <Flame size={14} />
                  {cranking
                    ? 'Confirming Crank...'
                    : connectedWallet
                      ? `Harvest & Burn (${burnSharePctLabel}/${lpSharePctLabel})`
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
                  <button type="button" className="cta-sec" onClick={() => onOpenCreateWrap(mint)}>
                    <Shield size={13} /> Wrap Token
                  </button>
                  <a
                    className="cta-sec"
                    href={`https://solscan.io/token/${mint}`}
                    target="_blank"
                    rel="noreferrer"
                    style={{ textDecoration: 'none' }}
                  >
                    Solscan <ExternalLink size={12} />
                  </a>
                </div>
              </div>

              {/* Column 2: On-Chain Authorities & Fee Rails */}
              <div className="d4-details-panel">
                <div className="d4-details-h">On-Chain Authorities &amp; Security</div>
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
                      <span className="muted">Transfer Fee</span>
                      <strong>
                        {(asset.feeRails.transferFeeBps / 100).toFixed(2)}% ({asset.feeRails.transferFeeBps}bp)
                      </strong>
                    </div>
                    <div className="d4-tiny-meta">
                      <span className="muted">{isWrapAsset ? 'Wrap Fee' : 'Mint Fee'}</span>
                      <strong>
                        {isWrapAsset
                          ? `${(asset.feeRails.wrapFeeBps / 100).toFixed(2)}%`
                          : `${(asset.feeRails.solDepositFeeBps / 100).toFixed(2)}%`}
                      </strong>
                    </div>
                    <div className="d4-tiny-meta">
                      <span className="muted">{isWrapAsset ? 'Unwrap Fee' : 'Redeem Fee'}</span>
                      <strong>
                        {isWrapAsset
                          ? `${(asset.feeRails.unwrapFeeBps / 100).toFixed(2)}%`
                          : `${(asset.feeRails.solWithdrawalFeeBps / 100).toFixed(2)}%`}
                        {asset.feeRails.nextSolWithdrawalFeeBps != null &&
                          asset.feeRails.nextSolWithdrawalFeeBps !== asset.feeRails.solWithdrawalFeeBps && (
                            <small className="gold" style={{ marginLeft: 4 }}>
                              (next {(asset.feeRails.nextSolWithdrawalFeeBps / 100).toFixed(2)}%)
                            </small>
                          )}
                      </strong>
                    </div>
                    <div className="d4-tiny-meta">
                      <span className="muted">Bot Protection</span>
                      <strong className={asset.feeRails.slotRefEnabled ? 'pos' : 'muted'}>
                        {asset.feeRails.slotRefEnabled
                          ? `ON (0% humans, ${(asset.feeRails.slotRefFloorBps / 100).toFixed(2)}%..${(asset.feeRails.slotRefCapBps / 100).toFixed(2)}% bots)`
                          : 'OFF'}
                      </strong>
                    </div>
                  </div>
                )}
                {asset.programAuthority && (
                  <>
                    <div className="d4-tiny-meta" style={{ borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: 6 }}>
                      <span className="muted">Program Upgrade Auth</span>
                      <code title={asset.programAuthority.upgradeAuthority || 'Immutable'}>
                        {shortPk(asset.programAuthority.upgradeAuthority)}
                      </code>
                    </div>
                    <div className="d4-tiny-meta">
                      <span className="muted">Audit Status</span>
                      <span className="gold">{asset.programAuthority.auditStatus}</span>
                    </div>
                  </>
                )}

                {isActiveOnChainCreator && (
                  <div
                    data-testid="creator-controls-drawer"
                    style={{
                      borderTop: '1px solid rgba(255,255,255,0.08)',
                      paddingTop: 8,
                      display: 'grid',
                      gap: 6,
                    }}
                  >
                    <div className="d4-details-h">Creator Controls</div>
                    <div className="d4-adv-row">
                      <span>Transfer Fee: {(creatorFeeDraft / 100).toFixed(2)}%</span>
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
                      {creatorBusy ? 'Signing...' : `Update Fee -> ${(creatorFeeDraft / 100).toFixed(2)}%`}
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
                        ? 'Confirm Permanent Renounce'
                        : 'Renounce Creator Authority'}
                    </button>
                    {confirmRenounce && (
                      <button type="button" className="copy-mini" onClick={() => setConfirmRenounce(false)}>
                        Cancel
                      </button>
                    )}
                    {creatorMsg && (
                      <div className={`sim-box ${creatorMsg.ok ? 'ok' : 'bad'}`}>
                        {creatorMsg.text}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            <div className="d4-details-panel" style={{ marginTop: 10 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <div className="d4-details-h" style={{ margin: 0 }}>
                  Formal Verification ({FORMAL_PROOFS.totalTheorems} Lean 4 + lean-svm Proofs · 0 sorry · sBPF v3 Certified)
                </div>
                <div style={{ display: 'flex', gap: 10, fontSize: 11.5 }}>
                  <a href={LINKS.LEAN_PROTOCOL} target="_blank" rel="noreferrer" className="pos" style={{ textDecoration: 'none' }}>
                    toro-protocol/formal <ExternalLink size={10} />
                  </a>
                  <a href={LINKS.LEAN_TOROSOL} target="_blank" rel="noreferrer" className="gold" style={{ textDecoration: 'none' }}>
                    torosol/formal <ExternalLink size={10} />
                  </a>
                  <a href={LINKS.LEAN_BLENDER} target="_blank" rel="noreferrer" className="pos" style={{ textDecoration: 'none' }}>
                    blender-vaults/formal <ExternalLink size={10} />
                  </a>
                </div>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                {[...FORMAL_PROOFS.protocol, ...FORMAL_PROOFS.torosol].map((p) => (
                  <a
                    key={p.url}
                    href={p.url}
                    target="_blank"
                    rel="noreferrer"
                    className="copy-mini"
                    style={{ textDecoration: 'none', fontSize: 11 }}
                  >
                    <span>{p.name}</span>
                    <ExternalLink size={10} />
                  </a>
                ))}
              </div>
            </div>

            {renderExtraDetailsSlot && renderExtraDetailsSlot()}
          </div>
        )}
      </section>

      {/* DELTA-NEUTRAL VAULTS (BLENDERVAULTS X MARGINFI V2) - TOP-LEVEL 1-CLICK PRESETS */}
      {(() => {
        const presetCfg =
          blenderPreset === 'cc'
            ? {
                mode: 'cash_and_carry' as const,
                leverage: 1,
                label: '1x Cash & Carry',
                hedgeLabel: '100% Spot + Perp Short',
              }
            : blenderPreset === 'dn'
              ? {
                  mode: 'clmm_delta_neutral' as const,
                  leverage: 2,
                  label: '2x CLMM DN',
                  hedgeLabel: 'AutoFlip Bidirectional',
                }
              : {
                  mode: 'marginfi_hybrid_gamma' as const,
                  leverage: 3,
                  label: '3x Marginfi Hybrid',
                  hedgeLabel: 'Marginfi v2 + OUT_OF_RANGE Binary',
                }
        const liveTorosolT22FeeBps =
          (isToroSol && typeof asset.currentFeeBps === 'number' ? asset.currentFeeBps : undefined) ??
          (typeof state?.backing?.transferFeeBps === 'number' ? state.backing.transferFeeBps : undefined) ??
          500
        const sim = simulateDeltaNeutralTorosolLp({
          mode: presetCfg.mode,
          equityAmount: 10,
          leverage: presetCfg.leverage,
          torosolT22FeeBps: liveTorosolT22FeeBps,
          torosolNavApyPct: isToroSol && floorGainPct > 0 ? Number(floorGainPct.toFixed(2)) : undefined,
          lpFeeAprPct: 42,
          fundingAprPct: 11,
          marginfiBorrowAprPct: 6.5,
          outOfRangeHedgeBps: 150,
        })
        const simApiUrl = `/api/blender/simulate?mode=${presetCfg.mode}&equity=10&leverage=${presetCfg.leverage}&torosolT22FeeBps=${liveTorosolT22FeeBps}`
        return (
          <section className="card d4-activity-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <div className="d4-sec-h" style={{ margin: 0 }}>
                <Shield size={15} style={{ color: 'var(--emerald)' }} />
                <strong>Delta-Neutral Vaults (BlenderVaults x Marginfi v2)</strong>
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                {(
                  [
                    ['cc', '1x Cash & Carry'],
                    ['dn', '2x CLMM DN'],
                    ['hybrid', '3x Marginfi Hybrid'],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    className="copy-mini"
                    onClick={() => setBlenderPreset(id)}
                    style={{
                      fontSize: 11.5,
                      borderColor: blenderPreset === id ? 'var(--gold)' : undefined,
                      color: blenderPreset === id ? 'var(--gold)' : undefined,
                    }}
                  >
                    {label}
                  </button>
                ))}
                <a
                  href="/blender/"
                  className="copy-mini"
                  style={{
                    fontSize: 11.5,
                    fontWeight: 700,
                    textDecoration: 'none',
                    borderColor: 'rgba(0,255,148,0.55)',
                    color: 'var(--emerald)',
                    background: 'rgba(0,255,148,0.08)',
                  }}
                >
                  Open 7-View Terminal -&gt;
                </a>
              </div>
            </div>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
                gap: 10,
                marginTop: 10,
                fontSize: 12,
              }}
            >
              <div>
                <div style={{ color: 'var(--muted)', fontSize: 11 }}>LP / Perp / Borrow</div>
                <div style={{ fontWeight: 600 }}>
                  {sim.fLpPct.toFixed(1)}% / {sim.fPerpPct.toFixed(1)}% / {sim.marginfiBorrowAmount.toFixed(1)} SOL
                </div>
              </div>
              <div>
                <div style={{ color: 'var(--muted)', fontSize: 11 }}>Net Delta</div>
                <div className="pos" style={{ fontWeight: 600 }}>
                  {sim.netDeltaBps} bps (Neutral)
                </div>
              </div>
              <div>
                <div style={{ color: 'var(--muted)', fontSize: 11 }}>Projected Net APR</div>
                <div className="gold" style={{ fontWeight: 600 }}>
                  {sim.projectedNetAprPct.toFixed(2)}%
                </div>
              </div>
              <div>
                <div style={{ color: 'var(--muted)', fontSize: 11 }}>Gamma Protection</div>
                <div style={{ fontWeight: 600 }}>{presetCfg.hedgeLabel}</div>
              </div>
            </div>

            {/* LIVE MAINNET DEPOSIT / WITHDRAW BAR (toroSOL/USDC BlenderVault DjZvjPia...) */}
            <div
              style={{
                marginTop: 12,
                padding: '10px 12px',
                borderRadius: 10,
                border: '1px solid rgba(255,255,255,0.08)',
                background: 'rgba(11, 13, 21, 0.72)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 11 }}>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    className="copy-mini"
                    onClick={() => {
                      setBlenderActionTab('deposit')
                      setBlenderAmountDirty(false)
                      const bal = blenderVaultInfo?.walletUsdcBalance ?? 0
                      setBlenderAmount(bal >= 0.01 && bal < 1 ? formatMaxUsdc(bal) : bal >= 10 ? '10' : '1')
                      setBlenderMsg(null)
                    }}
                    style={{
                      fontSize: 11,
                      fontWeight: 600,
                      borderColor: blenderActionTab === 'deposit' ? 'var(--emerald)' : undefined,
                      color: blenderActionTab === 'deposit' ? 'var(--emerald)' : undefined,
                    }}
                  >
                    Deposit USDC
                  </button>
                  <button
                    type="button"
                    className="copy-mini"
                    onClick={() => {
                      setBlenderActionTab('withdraw')
                      setBlenderAmountDirty(false)
                      setBlenderAmount(
                        blenderVaultInfo && blenderVaultInfo.walletShareBalance > 0
                          ? blenderVaultInfo.walletShareBalance.toFixed(4)
                          : '0',
                      )
                      setBlenderMsg(null)
                    }}
                    style={{
                      fontSize: 11,
                      fontWeight: 600,
                      borderColor: blenderActionTab === 'withdraw' ? 'var(--gold)' : undefined,
                      color: blenderActionTab === 'withdraw' ? 'var(--gold)' : undefined,
                    }}
                  >
                    Withdraw bVAULT
                  </button>
                </div>
                <span style={{ color: 'var(--muted)' }}>
                  {connectedWallet && blenderVaultInfo
                    ? `Wallet: ${blenderVaultInfo.walletUsdcBalance.toFixed(2)} USDC · ${blenderVaultInfo.walletShareBalance.toFixed(4)} bVAULT (6gVze9WA...)`
                    : `Live toroSOL/USDC Vault · bVAULT share 6gVze9WA... · TVL $${(blenderVaultInfo?.totalAssetsUsdc ?? 0).toFixed(2)}`}
                </span>
              </div>

              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <input
                  type="number"
                  min="0"
                  step="any"
                  value={blenderAmount}
                  onChange={(e) => {
                    setBlenderAmountDirty(true)
                    setBlenderAmount(e.target.value)
                    setBlenderMsg(null)
                  }}
                  aria-label={blenderActionTab === 'deposit' ? 'USDC deposit amount' : 'bVAULT withdraw amount'}
                  placeholder={blenderActionTab === 'deposit' ? '0.10 USDC' : '1.0 bVAULT'}
                  style={{
                    flex: '1 1 110px',
                    minWidth: 96,
                    padding: '7px 10px',
                    borderRadius: 8,
                    border: '1px solid rgba(255,255,255,0.14)',
                    background: 'rgba(7, 8, 13, 0.9)',
                    color: '#fff',
                    fontFamily: 'var(--font-mono)',
                    fontSize: 12.5,
                  }}
                />
                <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                  {blenderActionTab === 'deposit'
                    ? (['0.10', '1', '10', '25'] as const).map((v) => (
                        <button
                          key={v}
                          type="button"
                          className="copy-mini"
                          onClick={() => {
                            setBlenderAmountDirty(true)
                            setBlenderAmount(v)
                            setBlenderMsg(null)
                          }}
                          style={{ fontSize: 11 }}
                        >
                          ${v}
                        </button>
                      ))
                    : ([
                        ['25%', 0.25],
                        ['50%', 0.5],
                        ['Max', 1],
                      ] as const).map(([lbl, frac]) => (
                        <button
                          key={lbl}
                          type="button"
                          className="copy-mini"
                          onClick={() => {
                            setBlenderAmountDirty(true)
                            setBlenderMsg(null)
                            const bal = blenderVaultInfo?.walletShareBalance ?? 0
                            setBlenderAmount(bal > 0 ? (bal * frac).toFixed(6).replace(/0+$/, '').replace(/\.$/, '') : '0')
                          }}
                          style={{ fontSize: 11 }}
                        >
                          {lbl}
                        </button>
                      ))}
                  {blenderActionTab === 'deposit' && connectedWallet && (blenderVaultInfo?.walletUsdcBalance ?? 0) >= 0.01 && (
                    <button
                      type="button"
                      className="copy-mini"
                      onClick={() => {
                        setBlenderAmountDirty(true)
                        setBlenderMsg(null)
                        setBlenderAmount(formatMaxUsdc(blenderVaultInfo?.walletUsdcBalance ?? 0))
                      }}
                      style={{ fontSize: 11, borderColor: 'rgba(0,255,148,0.45)', color: 'var(--emerald)' }}
                    >
                      Max
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  className="cta-primary"
                  disabled={blenderBusy}
                  onClick={() => void handleBlenderTx()}
                  style={{ padding: '7px 14px', fontSize: 12, whiteSpace: 'nowrap' }}
                >
                  {blenderBusy
                    ? 'Building tx...'
                    : !connectedWallet
                      ? 'Connect Wallet to Deposit'
                      : blenderActionTab === 'deposit'
                        ? `Deposit ${blenderAmount || '0'} USDC`
                        : `Withdraw ${blenderAmount || '0'} bVAULT`}
                </button>
              </div>

              {blenderBalanceInsufficient && blenderVaultInfo && (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 11.5, color: 'var(--gold)' }}>
                  <span>
                    {blenderActionTab === 'deposit'
                      ? `Insufficient USDC (wallet has ${blenderVaultInfo.walletUsdcBalance.toFixed(2)} USDC)`
                      : `Insufficient bVAULT (wallet has ${blenderVaultInfo.walletShareBalance.toFixed(4)} bVAULT)`}
                  </span>
                  {blenderActionTab === 'deposit' && blenderVaultInfo.walletUsdcBalance >= 0.01 && (
                    <button
                      type="button"
                      className="copy-mini"
                      onClick={() => {
                        setBlenderAmountDirty(true)
                        setBlenderMsg(null)
                        setBlenderAmount(formatMaxUsdc(blenderVaultInfo.walletUsdcBalance))
                      }}
                      style={{ fontSize: 11, borderColor: 'var(--gold)', color: 'var(--gold)' }}
                    >
                      Use Max ({formatMaxUsdc(blenderVaultInfo.walletUsdcBalance)} USDC)
                    </button>
                  )}
                  {blenderActionTab === 'withdraw' && blenderVaultInfo.walletShareBalance > 0 && (
                    <button
                      type="button"
                      className="copy-mini"
                      onClick={() => {
                        setBlenderAmountDirty(true)
                        setBlenderMsg(null)
                        setBlenderAmount(blenderVaultInfo.walletShareBalance.toFixed(6).replace(/0+$/, '').replace(/\.$/, ''))
                      }}
                      style={{ fontSize: 11, borderColor: 'var(--gold)', color: 'var(--gold)' }}
                    >
                      Set Max
                    </button>
                  )}
                </div>
              )}

              {blenderMsg && (
                <div className={`sim-box ${blenderMsg.ok ? 'ok' : 'bad'}`} style={{ fontSize: 11.5 }}>
                  <span>{blenderMsg.text}</span>
                  {blenderMsg.sig && (
                    <>
                      {' '}
                      <a
                        href={`https://solscan.io/tx/${blenderMsg.sig}`}
                        target="_blank"
                        rel="noreferrer"
                        style={{ color: 'var(--emerald)', textDecoration: 'underline' }}
                      >
                        View Solscan Tx
                      </a>
                    </>
                  )}
                </div>
              )}
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 10, fontSize: 11 }}>
              <span style={{ color: 'var(--muted)' }}>
                10 SOL ref · T22 fee {liveTorosolT22FeeBps / 100}% · {sim.effectiveLpExposurePct.toFixed(1)}% effective LP · Mainnet live
              </span>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                <a href={simApiUrl} target="_blank" rel="noreferrer" className="pos" style={{ textDecoration: 'none' }}>
                  JSON API <ExternalLink size={10} />
                </a>
                <a href={LINKS.SOLSCAN_BLENDER_VAULTS} target="_blank" rel="noreferrer" className="gold" style={{ textDecoration: 'none' }}>
                  Mainnet Program <ExternalLink size={10} />
                </a>
                <a href={LINKS.SOLSCAN_BLENDER_VAULT_MAINNET} target="_blank" rel="noreferrer" className="pos" style={{ textDecoration: 'none' }}>
                  Mainnet Vault <ExternalLink size={10} />
                </a>
                <a href={LINKS.BLENDER_VAULTS} target="_blank" rel="noreferrer" className="gold" style={{ textDecoration: 'none' }}>
                  blender-vaults <ExternalLink size={10} />
                </a>
                <a
                  href="https://github.com/staccDOTsol/torosol/blob/main/formal/ToroFormal/BlenderInterop.lean"
                  target="_blank"
                  rel="noreferrer"
                  className="pos"
                  style={{ textDecoration: 'none' }}
                >
                  BlenderInterop.lean <ExternalLink size={10} />
                </a>
              </div>
            </div>
          </section>
        )
      })()}

      {/* CLEAN RECENT ACTIVITY FEED (NO FILTER TABS, PLAIN LABELS) */}
      <section className="card d4-activity-card">
        <div className="d4-sec-h">
          <Flame size={15} style={{ color: 'var(--gold)' }} />
          <strong>Recent Activity</strong>
        </div>

        <div className="d4-feed-list">
          {(() => {
            const cleanFeed = events
              .map((ev) => {
                let d = String(ev.detail || ev.label || '').trim()
                const crankM = /^Burned\s+([0-9.]+)\s+toroSOL\s+\+\s+([0-9.]+)\s+asset,\s+added POL delta\s+(\d+)$/i.exec(d)
                if (crankM) {
                  const bt = Number(crankM[1])
                  const ba = Number(crankM[2])
                  const pd = Number(crankM[3])
                  if (bt <= 0 && ba <= 0 && pd <= 0) return null
                  const parts: string[] = []
                  if (bt > 0) parts.push(`Burned ${bt >= 0.0001 ? bt.toFixed(4) : bt.toFixed(6).replace(/0+$/, '')} toroSOL`)
                  if (ba > 0) parts.push(`${parts.length ? '+' : 'Burned'} ${ba.toFixed(4)} asset`)
                  if (pd > 0) parts.push(`+POL ${crankM[3]}`)
                  d = parts.join(' · ')
                }
                const mintM = /^0\.0+\s+SOL\s*->\s*([0-9.]+)\s+toroSOL$/i.exec(d)
                if (mintM) {
                  if (Number(mintM[1]) <= 0) return null
                  d = `Minted ${Number(mintM[1]).toFixed(4)} toroSOL (0% NAV)`
                }
                const swapM = /^0\.0+\s+toroSOL\s*\(([0-9.]+)\s+SOL(?:\s+leg)?\)$/i.exec(d)
                if (swapM) {
                  if (Number(swapM[1]) <= 0) return null
                  d = `Orca swap (${Number(swapM[1]).toFixed(4)} SOL)`
                }
                if (/^0\.0+\s+toroSOL(?:\s+transfer.*)?$/i.test(d)) return null
                return { ...ev, detail: d }
              })
              .filter((ev): ev is ProtocolEventItem => ev !== null)
              .slice(0, 6)

            if (cleanFeed.length === 0) {
              return <div className="d4-empty-row">Listening for live Solana transactions...</div>
            }
            return cleanFeed.map((ev) => (
              <a
                key={`${ev.sig}:${ev.ixIndex}`}
                className="d4-feed-row"
                href={`https://solscan.io/tx/${ev.sig}`}
                target="_blank"
                rel="noreferrer"
              >
                <span className="d4-feed-kind" style={{ color: eventColor(ev.kind) }}>
                  {humanEventKind(ev.kind)}
                </span>
                <span className="d4-feed-detail">{ev.detail || ev.label}</span>
                {ev.toroBurned >= 0.000001 && (
                  <span className="d4-feed-burn">
                    -{ev.toroBurned >= 0.0001 ? ev.toroBurned.toFixed(4) : ev.toroBurned.toFixed(6).replace(/0+$/, '')}
                  </span>
                )}
                <span className="d4-feed-time">{timeAgo(ev.blockTime)}</span>
                <ExternalLink size={11} style={{ color: 'var(--muted)', flexShrink: 0 }} />
              </a>
            ))
          })()}
        </div>
      </section>
    </div>
  )
}
