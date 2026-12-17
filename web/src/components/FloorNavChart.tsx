import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AreaSeries,
  ColorType,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from 'lightweight-charts'

const PALETTE = {
  dark: { bg: '#060D17', text: '#94A3B8', grid: 'rgba(255,255,255,0.05)', line: '#10F5A0', top: 'rgba(16,245,160,0.32)', bottom: 'rgba(16,245,160,0.02)' },
  cream: { bg: '#FFFCF6', text: '#6B5546', grid: 'rgba(58,40,30,0.08)', line: '#10B981', top: 'rgba(16,185,129,0.28)', bottom: 'rgba(16,185,129,0.02)' },
} as const

interface RawNavPoint {
  time: UTCTimestamp
  navSol: number
}

interface NavState {
  raw: RawNavPoint[]
  navSol: number | null
  solUsd: number | null
  gainPct: number | null
}

const EMPTY_STATE: NavState = { raw: [], navSol: null, solUsd: null, gainPct: null }

/**
 * Live up-only floor / NAV chart built from real reserve-per-supply history (`/api/fleet` navHistory)
 * with USD equivalent inferred from live SOL/USD (`/api/state`). No trades required, no synthetic bars.
 * State and fleet load in parallel and update independently, so the HUD shows live SOL/USD numbers
 * as soon as `/api/state` answers even if the larger fleet payload is still in flight.
 */
export function FloorNavChart({ theme = 'dark' }: { theme?: 'dark' | 'cream' }) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const chartRef = useRef<IChartApi | null>(null)
  const seriesRef = useRef<ISeriesApi<'Area'> | null>(null)
  const [state, setState] = useState<NavState>(EMPTY_STATE)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let alive = true
    let retryTimer: number | null = null
    let intervalId: number | null = null
    let retryCount = 0

    const scheduleRetry = (needMore: boolean) => {
      if (!alive || !needMore || retryCount >= 8) return
      retryCount += 1
      if (retryTimer != null) window.clearTimeout(retryTimer)
      retryTimer = window.setTimeout(() => {
        retryTimer = null
        void read()
      }, retryCount <= 3 ? 900 : 2200)
    }

    const read = async () => {
      let fleetOk = false
      let fleetHasPoints = false
      let solUsdOk = false

      const loadFleet = (async () => {
        try {
          const fleetRes = await fetch('/api/fleet', { headers: { accept: 'application/json' }, cache: 'no-store' })
          if (!fleetRes.ok) throw new Error('fleet ' + fleetRes.status)
          const fleet = await fleetRes.json()
          const summary = (fleet?.summary || null) as Record<string, unknown> | null
          const rawList: unknown = fleet?.navHistory
          const list = Array.isArray(rawList) ? rawList : []
          const byTime = new Map<number, number>()
          for (const row of list) {
            const ts = Date.parse(String((row as { ts?: string })?.ts || ''))
            const nav = Number((row as { navSol?: number })?.navSol)
            if (!Number.isFinite(ts) || !Number.isFinite(nav) || nav <= 0) continue
            byTime.set(Math.floor(ts / 1000), nav)
          }
          const raw = [...byTime.entries()]
            .sort((a, b) => a[0] - b[0])
            .map(([t, navSol]) => ({ time: t as UTCTimestamp, navSol }))
          const navFromFleet = Number(summary?.navSol)
          const gainFromFleet = Number(summary?.navGainPct)
          fleetOk = true
          fleetHasPoints = raw.length > 0
          if (!alive) return
          setState((prev) => ({
            raw: raw.length > 0 ? raw : prev.raw,
            navSol: Number.isFinite(navFromFleet) && navFromFleet > 0 ? navFromFleet : prev.navSol,
            solUsd: prev.solUsd,
            gainPct: Number.isFinite(gainFromFleet) ? gainFromFleet : prev.gainPct,
          }))
          setFailed(raw.length === 0)
        } catch {
          fleetOk = false
        }
      })()

      const loadState = (async () => {
        try {
          const stateRes = await fetch('/api/state', { headers: { accept: 'application/json' }, cache: 'no-store' })
          if (!stateRes.ok) throw new Error('state ' + stateRes.status)
          const st = await stateRes.json()
          const prices = (st?.prices || null) as Record<string, unknown> | null
          const v = Number(prices?.solUsd)
          const navFromState = Number(prices?.navSol)
          const gainFromState = Number(prices?.navGainPct)
          const usd = Number.isFinite(v) && v > 0 ? v : null
          solUsdOk = usd != null
          if (!alive) return
          setState((prev) => ({
            raw: prev.raw,
            navSol: prev.navSol ?? (Number.isFinite(navFromState) && navFromState > 0 ? navFromState : null),
            solUsd: usd ?? prev.solUsd,
            gainPct: prev.gainPct ?? (Number.isFinite(gainFromState) ? gainFromState : null),
          }))
        } catch {
          solUsdOk = false
        }
      })()

      await Promise.all([loadFleet, loadState])
      if (!alive) return
      const needMore = !fleetOk || !fleetHasPoints || !solUsdOk
      if (needMore) scheduleRetry(true)
      else retryCount = 0
    }

    void read()
    intervalId = window.setInterval(() => void read(), 15000)
    return () => {
      alive = false
      if (retryTimer != null) window.clearTimeout(retryTimer)
      if (intervalId != null) window.clearInterval(intervalId)
    }
  }, [])

  const pts = useMemo(
    () => state.raw.map((p) => ({
      time: p.time,
      value: state.solUsd != null ? p.navSol * state.solUsd : p.navSol,
    })),
    [state.raw, state.solUsd],
  )

  useEffect(() => {
    const host = hostRef.current
    if (!host) return undefined
    const c = PALETTE[theme]
    const chart = createChart(host, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: c.bg }, textColor: c.text, attributionLogo: true },
      grid: { vertLines: { color: c.grid }, horzLines: { color: c.grid } },
      rightPriceScale: { borderColor: c.grid, scaleMargins: { top: 0.18, bottom: 0.12 } },
      timeScale: { borderColor: c.grid, timeVisible: true, secondsVisible: false, rightOffset: 2 },
      handleScale: false,
      handleScroll: false,
    })
    const series = chart.addSeries(AreaSeries, {
      lineColor: c.line,
      topColor: c.top,
      bottomColor: c.bottom,
      lineWidth: 3,
      priceLineVisible: true,
      lastValueVisible: true,
    })
    chartRef.current = chart
    seriesRef.current = series
    return () => {
      chartRef.current = null
      seriesRef.current = null
      chart.remove()
    }
  }, [theme])

  useEffect(() => {
    const series = seriesRef.current
    const chart = chartRef.current
    if (!series || !chart) return
    if (pts.length === 0) {
      series.setData([])
      return
    }
    series.setData(pts)
    chart.timeScale().fitContent()
  }, [pts])

  const usd = state.navSol != null && state.solUsd != null ? state.navSol * state.solUsd : null
  const usdSeries = state.solUsd != null

  return (
    <div className={`cc-nav-chart-shell ${theme}`} data-testid="floor-nav-chart">
      <div ref={hostRef} className="cc-nav-chart-host" />
      <div className="cc-nav-chart-hud">
        <span className="cc-nav-chart-k">{usdSeries ? 'Floor · reserve / supply · USD inferred' : 'Floor · reserve / supply'}</span>
        <div className="cc-nav-chart-vals">
          {state.navSol != null && <strong>{state.navSol.toFixed(4)} SOL</strong>}
          {usd != null && <span>≈ ${usd.toFixed(2)}</span>}
          {state.gainPct != null && <em>+{state.gainPct.toFixed(0)}%</em>}
        </div>
      </div>
      {failed && state.raw.length === 0 && (
        <div className="cc-nav-chart-empty">floor history syncing…</div>
      )}
    </div>
  )
}
