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
import { buildAbsoluteShareUrl, buildTokenPath } from '../lib/router'
import { estimateV1AtomicPacket } from '../lib/txv1'
import { Odometer } from './Odometer'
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
  renderMintRedeemSlot: () => React.ReactNode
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
  renderMintRedeemSlot,
}: TerminalChartViewProps) {
  const chartWrapRef = useRef<HTMLDivElement | null>(null)
  const chartRef = useRef<IChartApi | null>(null)
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick', Time> | null>(null)
  const floorSeriesRef = useRef<ISeriesApi<'Line', Time> | null>(null)
  const volSeriesRef = useRef<ISeriesApi<'Histogram', Time> | null>(null)
  const markersPluginRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null)
  const barByTimeRef = useRef<Map<number, CandleBar>>(new Map())

  const [hoverReadout, setHoverReadout] = useState<CrosshairReadout | null>(null)
  const [eventFilter, setEventFilter] = useState<(typeof EVENT_FILTERS)[number]>('ALL')
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [moreOpen, setMoreOpen] = useState(action === 'crank' || action === 'wrap')

  useEffect(() => {
    if (action === 'crank' || action === 'wrap') setMoreOpen(true)
  }, [action])

  const solUsd = state?.prices.solUsd ?? 71.5
  const isToroSol = mint === CHAIN.TORO_MINT
  const latestSpot = candlesRes?.latestSpotSol || asset.spotPriceSol || state?.pools.solToro.spotSolPerToro || 0
  const latestFloor = candlesRes?.latestNavFloorSol || asset.navFloorSol || state?.prices.navSol || 0
  const floorGainPct = latestFloor > 0 ? (latestFloor - 1) * 100 : asset.floorGainPct ?? 0
  const vol24hUsd = asset.vol24hUsd || state?.prices.vol24hUsd || 0
  const presetSpec = AGGRO_PRESETS[asset.aggroPreset] ?? AGGRO_PRESETS.MostAggro
  const waterfall = useMemo(() => calcCrankWaterfall({ protocolSinkBps: 1000, crankTipBps: 50, creatorHarvestBps: 0 }), [])
  const v1CrankEst = useMemo(() => estimateV1AtomicPacket({ instructions: 5, uniqueAccounts: 18, avgDataBytes: 32 }), [])

  const copyText = (key: string, value: string) => {
    navigator.clipboard?.writeText(value).catch(() => {})
    setCopiedId(key)
    window.setTimeout(() => setCopiedId((curr) => (curr === key ? null : curr)), 1400)
  }

  useEffect(() => {
    const el = chartWrapRef.current
    if (!el) return

    const chart = createChart(el, {
      width: Math.max(280, el.clientWidth),
      height: window.innerWidth < 640 ? 290 : 395,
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

    chartRef.current = chart
    candleSeriesRef.current = candleSeries
    floorSeriesRef.current = floorSeries
    volSeriesRef.current = volSeries
    markersPluginRef.current = markersPlugin

    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect
      if (!rect || rect.width <= 0) return
      chart.applyOptions({
        width: Math.floor(rect.width),
        height: window.innerWidth < 640 ? 290 : 395,
      })
    })
    ro.observe(el)

    return () => {
      ro.disconnect()
      markersPlugin.setMarkers([])
      chart.remove()
      chartRef.current = null
      candleSeriesRef.current = null
      floorSeriesRef.current = null
      volSeriesRef.current = null
      markersPluginRef.current = null
    }
  }, [])

  useEffect(() => {
    const candleSeries = candleSeriesRef.current
    const floorSeries = floorSeriesRef.current
    const volSeries = volSeriesRef.current
    const markersPlugin = markersPluginRef.current
    if (!candleSeries || !floorSeries || !volSeries || !markersPlugin) return

    const bars = candlesRes?.candles ?? []
    const map = new Map<number, CandleBar>()
    const candleData: CandlestickData<Time>[] = []
    const floorData: LineData<Time>[] = []
    const volData: HistogramData<Time>[] = []

    for (const b of bars) {
      map.set(b.time, b)
      const t = b.time as UTCTimestamp
      candleData.push({ time: t, open: b.open, high: b.high, low: b.low, close: b.close })
      floorData.push({ time: t, value: b.navFloor })
      volData.push({
        time: t,
        value: b.volSol > 0 ? b.volSol : b.volUsd > 0 && solUsd > 0 ? b.volUsd / solUsd : 0,
        color: b.close >= b.open ? 'rgba(0, 255, 148, 0.25)' : 'rgba(255, 30, 66, 0.25)',
      })
    }
    barByTimeRef.current = map

    candleSeries.setData(candleData)
    floorSeries.setData(floorData)
    volSeries.setData(volData)

    if (bars.length > 0 && burnMarkers.length > 0) {
      const firstT = bars[0]!.time
      const lastT = bars[bars.length - 1]!.time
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
      markersPlugin.setMarkers(markers)
    } else {
      markersPlugin.setMarkers([])
    }

    if (candleData.length > 0) chartRef.current?.timeScale().fitContent()
  }, [candlesRes, burnMarkers, solUsd])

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
            100% SOL-backed · Zero rugs
          </span>
        </div>
        <div className="d4-flow-nodes">
          <div className="d4-flow-node cyan">
            <div className="d4-node-icon"><Zap size={18} /></div>
            <div className="d4-node-copy">
              <span className="d4-node-step">1. DROP IN</span>
              <strong>{totalToroRigs} Live Rigs</strong>
              <small>{vol24hUsd > 0 ? `${formatUsd(vol24hUsd, 0)} 24h` : '24/7 Arbs'}</small>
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
                <Odometer value={totalBurntToroSol.toFixed(3)} flashTrigger={odoTrigger} /> ELIM
              </strong>
              <small>{(asset.currentFeeBps / 100).toFixed(0)}% Auto-Burn</small>
            </div>
          </div>

          <div className="d4-flow-connector gold" aria-hidden="true">
            <span className="d4-flow-beam gold" />
            <ArrowRight size={15} />
          </div>

          <div className="d4-flow-node floor">
            <div className="d4-node-icon"><TrendingUp size={18} /></div>
            <div className="d4-node-copy">
              <span className="d4-node-step">3. FLOOR ONLY RISES</span>
              <strong className="pos d4-odo-inline">
                +<Odometer value={floorGainPct.toFixed(2)} flashTrigger={odoTrigger} />%
              </strong>
              <small>{latestFloor > 0 ? `${latestFloor.toFixed(4)} SOL` : '100% SOL'}</small>
            </div>
          </div>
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
              <div className="d4-avatar-xs">
                {asset.imageUrl ? <img src={asset.imageUrl} alt={asset.symbol} /> : asset.symbol.slice(0, 2)}
              </div>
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
                <select
                  aria-label="Switch token"
                  className="v2-asset-select"
                  value={mint}
                  onChange={(e) => onSelectAsset(e.target.value)}
                >
                  {assets.map((a) => (
                    <option key={a.mint} value={a.mint}>
                      {a.symbol}
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div className="d4-chart-actions">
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
                SPOT <b>{displaySpot > 0 ? `${displaySpot.toFixed(4)} SOL` : '...'}</b>
              </span>
              <span className="gold">
                FLOOR <b>{displayFloor > 0 ? `${displayFloor.toFixed(4)} SOL` : '...'}</b>
              </span>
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
          ) : (
            <div className="v2-dock-panel">
              <div className="d4-dock-title">Trade {asset.symbol}</div>
              <div className="d4-kpi-pair">
                <div className="v2-mini-kpi">
                  <span className="v2-mini-lbl">SPOT</span>
                  <strong className="v2-mini-val">{latestSpot.toFixed(4)} SOL</strong>
                </div>
                <div className="v2-mini-kpi gold">
                  <span className="v2-mini-lbl">FLOOR</span>
                  <strong className="v2-mini-val">{latestFloor.toFixed(4)} SOL</strong>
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
              <div className="v2-waterfall-bar" title="10% Sink / 54% Burn / 36% LP">
                <div style={{ width: `${waterfall.protocolSinkPct}%`, background: '#ff1e42' }} />
                <div style={{ width: `${waterfall.burnToNavPct}%`, background: '#ffb800' }} />
                <div style={{ width: `${waterfall.addPolLiqPct}%`, background: '#00ff94' }} />
              </div>
              <div className="d4-bar-labels">
                <span>10% Sink</span>
                <span className="gold">60% Burn</span>
                <span className="pos">40% LP</span>
              </div>
              <div className="v2-dock-btn-row">
                <button type="button" className="cta-sec" onClick={() => onOpenRouter(CHAIN.WSOL_MINT, mint)}>
                  <ArrowRightLeft size={13} /> Router
                </button>
                <button type="button" className="cta-sec" onClick={() => onOpenCreateWrap(mint)}>
                  <Shield size={13} /> +1 Shield Wrap
                </button>
              </div>
              <div className="d4-tiny-meta">
                <span>1-TX (0x81) ~{v1CrankEst.estBytes}B</span>
                <a href={`https://solscan.io/token/${mint}`} target="_blank" rel="noreferrer">
                  Solscan <ExternalLink size={10} />
                </a>
              </div>
            </div>
            )}
          </div>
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
