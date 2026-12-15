import { useEffect, useId, useRef, useState } from 'react'
import { CHAIN } from '../lib/constants'
import { LightweightCandleChart } from './LightweightCandleChart'

declare global {
  interface Window {
    TradingView?: {
      widget: new (opts: Record<string, any>) => {
        remove: () => void
        onChartReady?: (cb: () => void) => void
      }
    }
  }
}

export interface TradingViewWrapChartProps {
  mint: string
  symbol: string
  rawSymbol: string
  name: string
  backing: number
  theme?: 'cream' | 'dark'
  defaultInterval?: '1' | '5' | '15' | '60' | '240' | '1D'
}

interface TvBar {
  time: number
  open: number
  high: number
  low: number
  close: number
  volume?: number
}

let tvScriptPromise: Promise<void> | null = null

// Change the cache key with scripts/charting-assets.sha256. Old unversioned 404s
// were cacheable for seven days, including in returning visitors' browsers.
const loaderUrl = '/charting_library/charting_library.standalone.js?v=1ec49293e259'

function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = src
    script.async = true
    script.dataset.tvCl = '1'
    const finish = () => {
      clearTimeout(timer)
      script.onload = script.onerror = null
      if (typeof window.TradingView?.widget === 'function') {
        resolve()
      } else {
        script.remove()
        reject(new Error('Chart unavailable'))
      }
    }
    const timer = setTimeout(finish, 8000)
    script.onload = script.onerror = finish
    document.head.appendChild(script)
  })
}

export function ensureTradingViewLibraryLoaded(): Promise<void> {
  if (typeof window === 'undefined' || typeof window.TradingView?.widget === 'function') return Promise.resolve()
  if (tvScriptPromise) return tvScriptPromise
  // No active load owns a leftover tag. Its load/error event may already have fired.
  document.querySelector('script[data-tv-cl="1"]')?.remove()
  tvScriptPromise = loadScript(loaderUrl)
    .catch(() => loadScript(loaderUrl + '&retry=' + Date.now()))
    .finally(() => { tvScriptPromise = null })
  return tvScriptPromise
}

// Script success does not guarantee that the iframe's own chunks finished.
export function watchChartReady(
  widget: { onChartReady?: (cb: () => void) => void },
  report: (ready: boolean) => void,
  timeoutMs = 8000,
) {
  let active = true
  const timer = setTimeout(() => report(false), timeoutMs)
  widget.onChartReady?.(() => {
    clearTimeout(timer)
    if (active) report(true)
  })
  return () => {
    active = false
    clearTimeout(timer)
  }
}

function resolutionToMs(resolution: string): number {
  const r = resolution.toUpperCase()
  if (r === '1') return 60_000
  if (r === '5') return 300_000
  if (r === '15') return 900_000
  if (r === '60') return 3_600_000
  if (r === '240') return 14_400_000
  if (r === '1D' || r === 'D') return 86_400_000
  return 900_000
}

export function TradingViewWrapChart({
  mint,
  symbol,
  rawSymbol,
  name,
  backing,
  theme = 'cream',
  defaultInterval = '15',
}: TradingViewWrapChartProps) {
  const rawId = useId()
  const containerId = `tv-wrap-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`
  const hostRef = useRef<HTMLDivElement | null>(null)
  const [ready, setReady] = useState(false)
  const [retry, setRetry] = useState(0)
  const [err, setErr] = useState<string | null>(null)

  const latestBackingRef = useRef<number>(backing)
  latestBackingRef.current = backing

  useEffect(() => {
    let disposed = false
    let stopWatching: (() => void) | undefined
    let tvWidget: { remove: () => void; onChartReady?: (cb: () => void) => void } | null = null
    const subscribers = new Map<
      string,
      { es: EventSource | null; resMs: number; onRealtime: (b: TvBar) => void }
    >()
    const lastBarByRes = new Map<string, TvBar>()

    const displayTicker = `${symbol}/${rawSymbol}`
    const fullDesc = `${name} (${rawSymbol} floor)`
    const isDark = theme === 'dark'

    const datafeed = {
      onReady: (cb: (cfg: Record<string, unknown>) => void) => {
        window.setTimeout(() => {
          cb({
            supported_resolutions: ['1', '5', '15', '60', '240', '1D'],
            supports_marks: false,
            supports_timescale_marks: false,
            supports_time: true,
            exchanges: [{ value: 'TOROSOL', name: 'toroSOL Mainnet', desc: 'Solana On-Chain Floor' }],
            symbols_types: [{ name: 'crypto', value: 'crypto' }],
          })
        }, 0)
      },
      searchSymbols: (
        _userInput: string,
        _exchange: string,
        _symbolType: string,
        onResult: (items: unknown[]) => void,
      ) => {
        onResult([])
      },
      resolveSymbol: (
        _symName: string,
        onResolve: (info: Record<string, unknown>) => void,
      ) => {
        window.setTimeout(() => {
          onResolve({
            name: displayTicker,
            ticker: mint,
            description: fullDesc,
            type: 'crypto',
            session: '24x7',
            timezone: 'Etc/UTC',
            exchange: 'SOLANA',
            minmov: 1,
            pricescale: 10_000,
            has_intraday: true,
            has_daily: true,
            has_weekly_and_monthly: false,
            supported_resolutions: ['1', '5', '15', '60', '240', '1D'],
            volume_precision: 4,
            data_status: 'streaming',
          })
        }, 0)
      },
      getBars: async (
        _symbolInfo: unknown,
        resolution: string,
        periodParams: { from: number; to: number; firstDataRequest?: boolean },
        onHistoryCallback: (bars: TvBar[], meta: { noData?: boolean }) => void,
        onErrorCallback: (reason: string) => void,
      ) => {
        try {
          const qs = new URLSearchParams({
            mint,
            resolution,
            limit: '300',
          })
          const res = await fetch(`/api/candles?${qs.toString()}`)
          if (!res.ok) throw new Error(`HTTP ${res.status}`)
          const json = (await res.json()) as {
            bars?: TvBar[]
            candles?: Array<{
              time: number
              open: number
              high: number
              low: number
              close: number
              volSol?: number
              swapsCount?: number
            }>
          }
          const rawBars: TvBar[] = Array.isArray(json.bars) && json.bars.length > 0
            ? json.bars
            : (json.candles ?? []).map((c) => ({
                time: c.time > 1e12 ? c.time : c.time * 1000,
                open: c.open,
                high: c.high,
                low: c.low,
                close: c.close,
                volume: c.volSol ?? c.swapsCount ?? 0,
              }))

          // Deduplicate + enforce strictly ascending timestamps for TradingView
          const byTime = new Map<number, TvBar>()
          for (const b of rawBars) {
            if (!Number.isFinite(b.time) || !Number.isFinite(b.close) || b.close <= 0) continue
            const tMs = b.time > 1e12 ? Math.floor(b.time) : Math.floor(b.time * 1000)
            byTime.set(tMs, {
              time: tMs,
              open: b.open,
              high: Math.max(b.open, b.high, b.close),
              low: Math.min(b.open, b.low, b.close),
              close: b.close,
              volume: Math.max(0, Number(b.volume ?? 0)),
            })
          }
          const sorted = Array.from(byTime.values()).sort((a, b) => a.time - b.time)
          if (sorted.length === 0) {
            onHistoryCallback([], { noData: true })
            return
          }
          const firstSec = Math.floor(sorted[0]!.time / 1000)
          if (!periodParams.firstDataRequest && periodParams.to < firstSec) {
            onHistoryCallback([], { noData: true })
            return
          }
          const filtered = periodParams.firstDataRequest
            ? sorted
            : sorted.filter((b) => {
                const s = Math.floor(b.time / 1000)
                return s >= periodParams.from && s <= periodParams.to
              })
          if (filtered.length > 0) {
            lastBarByRes.set(resolution, filtered[filtered.length - 1]!)
            onHistoryCallback(filtered, { noData: false })
          } else {
            onHistoryCallback([], { noData: true })
          }
        } catch (e) {
          onErrorCallback(e instanceof Error ? e.message : 'Candles error')
        }
      },
      subscribeBars: (
        _symbolInfo: unknown,
        resolution: string,
        onRealtimeCallback: (bar: TvBar) => void,
        subscriberUID: string,
      ) => {
        if (typeof EventSource === 'undefined') return
        const resMs = resolutionToMs(resolution)
        const es = new EventSource('/api/wrap-stream')

        const pushPrice = (price: number, volDelta = 0) => {
          if (disposed || !Number.isFinite(price) || price <= 0) return
          const nowBucket = Math.floor(Date.now() / resMs) * resMs
          const prev = lastBarByRes.get(resolution)
          let nextBar: TvBar
          if (prev && prev.time === nowBucket) {
            nextBar = {
              time: nowBucket,
              open: prev.open,
              high: Math.max(prev.high, price),
              low: Math.min(prev.low, price),
              close: price,
              volume: (prev.volume ?? 0) + volDelta,
            }
          } else {
            const open = prev ? prev.close : Math.min(price, latestBackingRef.current || price)
            const t = prev && nowBucket <= prev.time ? prev.time : nowBucket
            nextBar = {
              time: t,
              open,
              high: Math.max(open, price),
              low: Math.min(open, price),
              close: price,
              volume: volDelta,
            }
          }
          lastBarByRes.set(resolution, nextBar)
          onRealtimeCallback(nextBar)
        }

        const handleMsg = (ev: MessageEvent) => {
          try {
            const data = JSON.parse(String(ev.data)) as Record<string, any>
            if (mint === CHAIN.TORO_MINT) {
              const nav = Number(data.navSol ?? data.nav ?? 0)
              if (nav > 0) pushPrice(nav, 0)
              return
            }
            const evs: Array<Record<string, any>> = Array.isArray(data.events) ? data.events : []
            for (const item of evs) {
              if (item?.wrappedMint === mint || item?.mint === mint) {
                const b = Number(item.backing ?? 0)
                if (b > 0) pushPrice(b, Number(item.amountIn ?? 0))
                break
              }
            }
          } catch {}
        }

        es.addEventListener('tick', handleMsg as EventListener)
        es.addEventListener('snapshot', handleMsg as EventListener)
        subscribers.set(subscriberUID, { es, resMs, onRealtime: onRealtimeCallback })
      },
      unsubscribeBars: (subscriberUID: string) => {
        const sub = subscribers.get(subscriberUID)
        if (sub?.es) {
          try {
            sub.es.close()
          } catch {}
        }
        subscribers.delete(subscriberUID)
      },
    }

    setReady(false)
    setErr(null)

    void ensureTradingViewLibraryLoaded()
      .then(() => {
        if (disposed || !hostRef.current || !window.TradingView?.widget) return
        tvWidget = new window.TradingView.widget({
          symbol: displayTicker,
          interval: defaultInterval,
          container: hostRef.current,
          datafeed,
          library_path: '/charting_library/',
          locale: 'en',
          autosize: true,
          theme: isDark ? 'dark' : 'light',
          toolbar_bg: isDark ? '#0B1320' : '#FFF6E8',
          loading_screen: {
            backgroundColor: isDark ? '#060D17' : '#FFFCF6',
            foregroundColor: isDark ? '#10F5A0' : '#F06292',
          },
          disabled_features: [
            'header_symbol_search',
            'header_compare',
            'use_localstorage_for_settings',
            'popup_hints',
          ],
          enabled_features: ['hide_left_toolbar_by_default'],
          overrides: isDark
            ? {
                'paneProperties.backgroundType': 'solid',
                'paneProperties.background': '#060D17',
                'paneProperties.vertGridProperties.color': 'rgba(255,255,255,0.05)',
                'paneProperties.horzGridProperties.color': 'rgba(255,255,255,0.05)',
                'scalesProperties.textColor': '#94A3B8',
                'mainSeriesProperties.candleStyle.upColor': '#10F5A0',
                'mainSeriesProperties.candleStyle.borderUpColor': '#10F5A0',
                'mainSeriesProperties.candleStyle.wickUpColor': '#10F5A0',
                'mainSeriesProperties.candleStyle.downColor': '#F43F5E',
                'mainSeriesProperties.candleStyle.borderDownColor': '#F43F5E',
                'mainSeriesProperties.candleStyle.wickDownColor': '#F43F5E',
              }
            : {
                'paneProperties.backgroundType': 'solid',
                'paneProperties.background': '#FFFCF6',
                'paneProperties.vertGridProperties.color': 'rgba(58, 40, 30, 0.08)',
                'paneProperties.horzGridProperties.color': 'rgba(58, 40, 30, 0.08)',
                'scalesProperties.textColor': '#3A281E',
                'scalesProperties.lineColor': 'rgba(58, 40, 30, 0.16)',
                'scalesProperties.autoScale': true,
                'mainSeriesProperties.style': 3,
                'mainSeriesProperties.areaStyle.color1': 'rgba(16, 185, 129, 0.28)',
                'mainSeriesProperties.areaStyle.color2': 'rgba(16, 185, 129, 0.03)',
                'mainSeriesProperties.areaStyle.linecolor': '#10B981',
                'mainSeriesProperties.areaStyle.linewidth': 2,
                'mainSeriesProperties.areaStyle.priceSource': 'close',
                'mainSeriesProperties.candleStyle.upColor': '#10B981',
                'mainSeriesProperties.candleStyle.borderUpColor': '#059669',
                'mainSeriesProperties.candleStyle.wickUpColor': '#059669',
                'mainSeriesProperties.candleStyle.downColor': '#FF6B9D',
                'mainSeriesProperties.candleStyle.borderDownColor': '#F06292',
                'mainSeriesProperties.candleStyle.wickDownColor': '#F06292',
              },
        })
        stopWatching = watchChartReady(tvWidget, (isReady) => {
          setErr(isReady ? null : 'Chart unavailable')
          setReady(isReady)
        })
      })
      .catch((e) => {
        if (!disposed) setErr(e instanceof Error ? e.message : 'Chart load error')
      })

    return () => {
      disposed = true
      stopWatching?.()
      for (const sub of subscribers.values()) {
        try {
          sub.es?.close()
        } catch {}
      }
      subscribers.clear()
      if (tvWidget) {
        try {
          tvWidget.remove()
        } catch {}
      }
    }
  }, [mint, symbol, rawSymbol, name, theme, defaultInterval, retry])

  return (
    <div
      className={`cc-tv-chart-shell ${theme === 'dark' ? 'dark' : 'cream'}`}
      data-testid="tv-wrap-chart"
      data-tv-ready={ready ? '1' : '0'}
    >
      <div id={containerId} ref={hostRef} className="cc-tv-chart-host" style={err ? { display: 'none' } : undefined} />
      {err && <LightweightCandleChart mint={mint} resolution={defaultInterval} theme={theme} />}
      {err && (
        <div style={{ position: 'absolute', top: 6, right: 6, zIndex: 2 }}>
          <button type="button" className="copy-mini" onClick={() => setRetry((n) => n + 1)}>
            Retry full chart
          </button>
        </div>
      )}
    </div>
  )
}
