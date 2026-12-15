import { useEffect, useRef, useState } from 'react'
import { CandlestickSeries, ColorType, HistogramSeries, createChart, type UTCTimestamp } from 'lightweight-charts'

// Open-source (Apache-2.0) chart used whenever the licensed TradingView library is not served.
// Same /api/candles data, so the chart never goes blank because a gitignored file is missing.

export interface LightweightCandleChartProps {
  mint: string
  resolution: string
  theme?: 'cream' | 'dark'
  refreshMs?: number
}

interface ApiBar {
  time: number
  open: number
  high: number
  low: number
  close: number
  volume?: number
}

export function normalizeBars(raw: ApiBar[]): Array<ApiBar & { time: UTCTimestamp }> {
  const byTime = new Map<number, ApiBar>()
  for (const b of raw) {
    if (!b || !Number.isFinite(b.time) || !Number.isFinite(b.close) || b.close <= 0) continue
    const sec = b.time > 1e12 ? Math.floor(b.time / 1000) : Math.floor(b.time)
    byTime.set(sec, {
      time: sec,
      open: b.open,
      high: Math.max(b.open, b.high, b.close),
      low: Math.min(b.open, b.low, b.close),
      close: b.close,
      volume: Math.max(0, Number(b.volume ?? 0)),
    })
  }
  return Array.from(byTime.values())
    .sort((a, b) => a.time - b.time)
    .map((b) => ({ ...b, time: b.time as UTCTimestamp }))
}

export function LightweightCandleChart({ mint, resolution, theme = 'cream', refreshMs = 30_000 }: LightweightCandleChartProps) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'empty' | 'error'>('loading')

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const dark = theme === 'dark'
    const chart = createChart(host, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor: dark ? '#d6d3c4' : '#3b3426',
      },
      grid: {
        vertLines: { color: dark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.06)' },
        horzLines: { color: dark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.06)' },
      },
      timeScale: { timeVisible: true, secondsVisible: false },
      rightPriceScale: { borderVisible: false },
    })
    const candles = chart.addSeries(CandlestickSeries, {
      upColor: '#1f9d55',
      downColor: '#d64545',
      wickUpColor: '#1f9d55',
      wickDownColor: '#d64545',
      borderVisible: false,
      priceFormat: { type: 'price', precision: 6, minMove: 0.000001 },
    })
    const volume = chart.addSeries(HistogramSeries, {
      priceScaleId: 'vol',
      priceFormat: { type: 'volume' },
      color: dark ? 'rgba(214,211,196,0.35)' : 'rgba(59,52,38,0.25)',
    })
    chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } })

    let disposed = false
    let first = true
    const load = async () => {
      try {
        const qs = new URLSearchParams({ mint, resolution, limit: '300' })
        const res = await fetch(`/api/candles?${qs.toString()}`, { cache: 'no-store' })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const json = (await res.json()) as { bars?: ApiBar[]; candles?: Array<ApiBar & { volSol?: number }> }
        const raw: ApiBar[] = Array.isArray(json.bars) && json.bars.length > 0
          ? json.bars
          : (json.candles ?? []).map((c) => ({ ...c, volume: c.volSol ?? 0 }))
        const bars = normalizeBars(raw)
        if (disposed) return
        candles.setData(bars.map(({ volume: _v, ...b }) => b))
        volume.setData(bars.map((b) => ({ time: b.time, value: b.volume ?? 0 })))
        if (first && bars.length > 0) chart.timeScale().fitContent()
        first = false
        setStatus(bars.length > 0 ? 'ready' : 'empty')
      } catch {
        if (!disposed) setStatus((s) => (s === 'ready' ? s : 'error'))
      }
    }
    void load()
    const timer = setInterval(load, refreshMs)
    return () => {
      disposed = true
      clearInterval(timer)
      chart.remove()
    }
  }, [mint, resolution, theme, refreshMs])

  return (
    <div className="cc-tv-chart-host" data-testid="lw-candle-chart" data-lw-status={status} style={{ position: 'relative' }}>
      <div ref={hostRef} style={{ position: 'absolute', inset: 0 }} />
      {status !== 'ready' && (
        <div className="cc-tv-chart-err" role="status">
          <span>{status === 'loading' ? 'Loading chart' : status === 'empty' ? 'No trades recorded yet' : 'Chart data unavailable'}</span>
        </div>
      )}
    </div>
  )
}
