import { useEffect, useRef, useState } from 'react'
import {
  CandlestickSeries,
  ColorType,
  HistogramSeries,
  createChart,
  type CandlestickData,
  type HistogramData,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
  type WhitespaceData,
} from 'lightweight-charts'
import { fetchCandles } from '../lib/api'
import type { CandleBar, CandlesResponse, CandleTimeframe } from '../lib/types'

// TradingView Lightweight Charts (Apache-2.0). Its NOTICE asks for attribution, so the logo stays on.

export interface TradingViewWrapChartProps {
  mint: string
  symbol: string
  rawSymbol: string
  name: string
  theme?: 'cream' | 'dark'
  defaultInterval?: '1' | '5' | '15' | '60' | '240' | '1D'
  /** Shows timeframe buttons in the chart. Leave off where the page has its own. */
  timeframes?: boolean
  /** Reserve/supply floor shown when there is no trade market yet. */
  floorValue?: number | null
  floorUnit?: string
  floorUsd?: number | null
}

const POLL_MS = 20_000
const KEEP_MS = 6 * 3600_000 // same limit as /api/candles
const MAX_SLOTS = 20_000 // 14 days of 1m buckets; older bars are left out, never squeezed together

const TFS: readonly CandleTimeframe[] = ['1m', '5m', '15m', '1h', '4h', '1d']
const TF_SEC: Record<CandleTimeframe, number> = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400 }

export function resolutionToTf(resolution: string): CandleTimeframe {
  const r = resolution.toUpperCase()
  if (r === '1') return '1m'
  if (r === '5') return '5m'
  if (r === '60') return '1h'
  if (r === '240') return '4h'
  if (r === '1D' || r === 'D') return '1d'
  return '15m'
}

export interface ChartFeed {
  status: CandlesResponse['status']
  lastTradeAt: string | null
  unreadTrades?: number | null
}

/** One short label for what the bars are. Quiet markets say when they last traded. */
export function feedLabel(feed: ChartFeed, nowMs: number): { text: string; tone: 'ok' | 'warn' | 'off' } {
  if (feed.status === 'no_market') return { text: 'NO MARKET YET', tone: 'off' }
  if (feed.status === 'unavailable') return { text: 'PRICE FEED UNAVAILABLE', tone: 'off' }
  const at = feed.lastTradeAt ? Date.parse(feed.lastTradeAt) : NaN
  const min = Number.isFinite(at) ? Math.max(0, Math.round((nowMs - at) / 60_000)) : null
  const ago =
    min === null ? '—'
    : min < 60 ? `${min}m ago`
    : min < 2880 ? `${Math.floor(min / 60)}h ago`
    : `${Math.floor(min / 1440)}d ago`
  const gap = feed.unreadTrades ? ` · ${feed.unreadTrades} TX UNREAD` : ''
  if (feed.status === 'stale') return { text: `STALE · last trade ${ago}${gap}`, tone: 'warn' }
  return { text: `LAST TRADE ${ago}${gap}`, tone: gap ? 'warn' : 'ok' }
}

export interface ChartSnapshot extends ChartFeed {
  mint: string
  tf: CandleTimeframe
  updatedAt: string
  candles: CandleBar[]
}

/**
 * What to show after a read. `res` is null when the API itself could not be reached: bars already read
 * for this mint and timeframe then stay as stale. An answer of unavailable or no_market has no bars.
 */
export function nextSnapshot(
  prev: ChartSnapshot | null,
  res: CandlesResponse | null,
  mint: string,
  tf: CandleTimeframe,
  nowMs: number,
): ChartSnapshot {
  if (res && res.mint === mint && res.tf === tf) {
    const { status, updatedAt } = res
    const hasBars = (status === 'ok' || status === 'stale') && res.candles.length > 0
    if (hasBars) return { mint, tf, status, updatedAt, lastTradeAt: res.lastTradeAt, unreadTrades: res.unreadTrades, candles: res.candles }
    return { mint, tf, status: status === 'no_market' ? status : 'unavailable', updatedAt, lastTradeAt: null, candles: [] }
  }
  const age = prev ? nowMs - Date.parse(prev.updatedAt) : NaN
  if (prev && prev.mint === mint && prev.tf === tf && prev.candles.length > 0 && age < KEEP_MS) return { ...prev, status: 'stale' }
  return { mint, tf, status: 'unavailable', updatedAt: '', lastTradeAt: null, candles: [] }
}

type Slot<T> = T | WhitespaceData<UTCTimestamp>

/**
 * One slot per bucket. The library spaces points by position, so a bucket without trades needs an
 * empty slot or the bars around it would touch and hide the quiet period.
 */
export function toSlots(candles: readonly CandleBar[], tf: CandleTimeframe): Array<CandleBar | { time: number }> {
  const step = TF_SEC[tf]
  const last = candles[candles.length - 1]
  if (!last) return []
  const oldest = last.time - (MAX_SLOTS - 1) * step
  const out: Array<CandleBar | { time: number }> = []
  let prev: number | null = null
  for (const c of candles) {
    if (c.time < oldest) continue
    if (prev !== null) for (let t = prev + step; t < c.time; t += step) out.push({ time: t })
    out.push(c)
    prev = c.time
  }
  return out
}

const isBar = (s: CandleBar | { time: number }): s is CandleBar => 'close' in s

/** First slot of the opening view: at least 160 slots, wider when trades are sparse, never over 480. */
export function viewStart(slots: ReadonlyArray<CandleBar | { time: number }>): number {
  let i = slots.length
  for (let bars = 0; i > 0 && bars < 40; ) if (isBar(slots[--i]!)) bars++
  return Math.max(0, slots.length - 480, Math.min(i, slots.length - 160))
}

/** Enough decimals to tell neighbouring prices apart, for tokens far below 1 as well. */
export function priceDecimals(price: number): number {
  if (!(price > 0)) return 4
  return Math.min(12, Math.max(4, 3 - Math.floor(Math.log10(price))))
}

const PALETTE = {
  dark: { bg: '#060D17', text: '#94A3B8', grid: 'rgba(255,255,255,0.05)', up: '#10F5A0', down: '#F43F5E', upVol: 'rgba(16,245,160,0.28)', downVol: 'rgba(244,63,94,0.28)' },
  cream: { bg: '#FFFCF6', text: '#3A281E', grid: 'rgba(58,40,30,0.08)', up: '#10B981', down: '#FF6B9D', upVol: 'rgba(16,185,129,0.28)', downVol: 'rgba(255,107,157,0.28)' },
} as const

interface Rendered {
  chart: IChartApi
  price: ISeriesApi<'Candlestick'>
  volume: ISeriesApi<'Histogram'>
}

export function TradingViewWrapChart({
  mint,
  symbol,
  rawSymbol,
  name,
  theme = 'cream',
  defaultInterval = '15',
  timeframes = false,
  floorValue = null,
  floorUnit = '',
  floorUsd = null,
}: TradingViewWrapChartProps) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const drawn = useRef<Rendered | null>(null)
  const framed = useRef('')
  const [tf, setTf] = useState<CandleTimeframe>(() => resolutionToTf(defaultInterval))
  const [snap, setSnap] = useState<ChartSnapshot | null>(null)
  const [reload, setReload] = useState(0)

  useEffect(() => setTf(resolutionToTf(defaultInterval)), [defaultInterval, mint])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const c = PALETTE[theme]
    const chart = createChart(host, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: c.bg }, textColor: c.text, attributionLogo: true },
      grid: { vertLines: { color: c.grid }, horzLines: { color: c.grid } },
      rightPriceScale: { borderColor: c.grid, scaleMargins: { top: timeframes ? 0.26 : 0.14, bottom: 0.22 } },
      timeScale: { borderColor: c.grid, timeVisible: true, secondsVisible: false, rightOffset: 4, minBarSpacing: 0.5 },
    })
    const price = chart.addSeries(CandlestickSeries, {
      upColor: c.up, wickUpColor: c.up, downColor: c.down, wickDownColor: c.down, borderVisible: false,
    })
    const volume = chart.addSeries(HistogramSeries, {
      priceScaleId: 'volume', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false,
    })
    volume.priceScale().applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } })
    drawn.current = { chart, price, volume }
    framed.current = ''
    return () => {
      drawn.current = null
      chart.remove()
    }
  }, [theme, timeframes])

  // History and updates both come from /api/candles. Each mint and timeframe has its own reads.
  useEffect(() => {
    const ctrl = new AbortController()
    let busy = false
    setSnap(null)
    const read = async () => {
      if (busy) return
      busy = true
      const res = await fetchCandles(mint, tf, 300, ctrl.signal).catch(() => null)
      busy = false
      if (!ctrl.signal.aborted) setSnap((prev) => nextSnapshot(prev, res, mint, tf, Date.now()))
    }
    void read()
    const timer = window.setInterval(() => void read(), POLL_MS)
    return () => {
      ctrl.abort()
      window.clearInterval(timer)
    }
  }, [mint, tf, reload])

  // A render can hold the previous series until its effect clears it. Never draw or label that one.
  const shown = snap && snap.mint === mint && snap.tf === tf ? snap : null

  useEffect(() => {
    const d = drawn.current
    if (!d) return
    const c = PALETTE[theme]
    const slots = shown ? toSlots(shown.candles, shown.tf) : []
    const last = shown?.candles[shown.candles.length - 1]
    if (last) {
      const precision = priceDecimals(last.close)
      d.price.applyOptions({ priceFormat: { type: 'price', precision, minMove: 10 ** -precision } })
    }
    d.price.setData(
      slots.map((s): Slot<CandlestickData<UTCTimestamp>> =>
        isBar(s)
          ? { time: s.time as UTCTimestamp, open: s.open, high: s.high, low: s.low, close: s.close }
          : { time: s.time as UTCTimestamp }),
    )
    d.volume.setData(
      slots.map((s): Slot<HistogramData<UTCTimestamp>> =>
        isBar(s)
          ? { time: s.time as UTCTimestamp, value: s.volSol, color: s.close >= s.open ? c.upVol : c.downVol }
          : { time: s.time as UTCTimestamp }),
    )
    // Frame a new series once. Later polls keep the reader's pan and zoom.
    const key = shown && slots.length > 0 ? `${shown.mint}|${shown.tf}` : ''
    if (key && framed.current !== key) {
      d.chart.timeScale().setVisibleLogicalRange({ from: viewStart(slots), to: slots.length + 3 })
    }
    framed.current = key
  }, [shown, theme, timeframes])

  const label = shown ? feedLabel(shown, Date.now()) : null
  const empty = shown !== null && shown.candles.length === 0

  return (
    <div
      className={`cc-tv-chart-shell ${theme === 'dark' ? 'dark' : 'cream'} ${empty ? 'is-empty' : ''} ${!shown ? 'is-loading' : ''}`}
      data-testid="tv-wrap-chart"
      data-tv-ready={shown && !empty ? '1' : '0'}
      aria-label={`${name}: ${symbol} price in ${rawSymbol}`}
    >
      <div ref={hostRef} className="cc-tv-chart-host" />
      {!empty && (
        <div className="cc-tv-bar">
          {timeframes && (
            <div className="cc-tv-tfs" role="group" aria-label="Timeframe">
              {TFS.map((t) => (
                <button key={t} type="button" aria-pressed={t === tf} onClick={() => setTf(t)}>
                  {t}
                </button>
              ))}
            </div>
          )}
          {label && !empty && (
            <span className={`cc-tv-feed ${label.tone}`} role="status" data-testid="chart-feed" data-feed-status={shown?.status}>
              {label.text}
            </span>
          )}
        </div>
      )}
      {label && empty && (
        <div className="cc-tv-empty" role="status" data-testid="chart-feed" data-feed-status={shown?.status}>
          {floorValue != null ? (
            <>
              <strong>FLOOR {floorValue.toFixed(4)} {floorUnit}</strong>
              {floorUsd != null && <span>≈ ${floorUsd.toFixed(2)} USD inferred · reserve / supply</span>}
              <span>{shown?.status === 'unavailable' ? 'Chart feed temporarily unavailable' : 'Chart appears after the first trade'}</span>
            </>
          ) : (
            <>
              <strong>{label.text}</strong>
              <span>{shown?.status === 'unavailable' ? 'Chart feed temporarily unavailable' : 'Chart appears after the first trade'}</span>
            </>
          )}
          {shown?.status === 'unavailable' && (
            <button type="button" className="copy-mini" onClick={() => setReload((n) => n + 1)}>
              Retry
            </button>
          )}
        </div>
      )}
    </div>
  )
}
