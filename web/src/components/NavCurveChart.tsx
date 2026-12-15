import { show } from '../lib/nullable'
import { useMemo, useRef, useState } from 'react'
import { TrendingUp } from 'lucide-react'
import type { NavHistoryPoint } from '../lib/types'

interface NavCurveChartProps {
  points?: NavHistoryPoint[]
  liveNavSol: number | null
  liveNavGainPct: number | null
  liveTvlSol: number | null
  liveFills: number
  velocityBpsPerDay: number | null
}

function formatShortUtc(ts: string): string {
  const ms = Date.parse(ts)
  if (!Number.isFinite(ms)) return ts
  const d = new Date(ms)
  const mon = d.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' })
  const day = d.getUTCDate()
  const hh = String(d.getUTCHours()).padStart(2, '0')
  const mm = String(d.getUTCMinutes()).padStart(2, '0')
  return `${mon} ${day} · ${hh}:${mm}Z`
}

export function NavCurveChart(props: NavCurveChartProps) {
  const measured = (props.points ?? []).some((p) => p?.navSol !== null && Number.isFinite(p?.navSol))
  if (measured) return <NavCurve {...props} />
  return (
    <div className="card nav-curve-card" data-testid="nav-history-unavailable">
      <span className="micro-tag">NAV HISTORY UNAVAILABLE</span>
    </div>
  )
}

function NavCurve({
  points,
  liveNavSol,
  liveNavGainPct,
  liveTvlSol,
  liveFills,
  velocityBpsPerDay,
}: NavCurveChartProps) {
  const svgRef = useRef<SVGSVGElement | null>(null)
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)

  const series = useMemo<Array<NavHistoryPoint & { navSol: number }>>(() => {
    // Measured samples, in order, exactly as recorded. No launch point, no smoothing.
    const out = (points ?? [])
      .filter((p): p is NavHistoryPoint & { navSol: number } => typeof p?.ts === 'string' && p.navSol !== null && Number.isFinite(p.navSol) && p.navSol > 0)
      .map((p) => ({ ...p, pctFloor: (p.navSol - 1) * 100 }))
    const last = out[out.length - 1]
    if (last && liveNavSol !== null && Math.abs(liveNavSol - last.navSol) > 0.000005) {
      out.push({ ts: new Date().toISOString(), navSol: liveNavSol, pctFloor: (liveNavSol - 1) * 100, tvlSol: liveTvlSol, fills: liveFills, label: 'LIVE' })
    }
    return out
  }, [points, liveNavSol, liveTvlSol, liveFills])

  const W = 820
  const H = 236
  const PAD_L = 16
  const PAD_R = 64
  const PAD_T = 26
  const PAD_B = 26
  const plotW = W - PAD_L - PAD_R
  const plotH = H - PAD_T - PAD_B

  const { coords, yTicks, milestones } = useMemo(() => {
    const minNav = Math.min(1, ...series.map((p) => p.navSol))
    const rawMax = Math.max(...series.map((p) => p.navSol))
    const maxNav = Math.max(1.05, Math.ceil(rawMax * 20) / 20 + 0.01)
    const span = Math.max(0.05, maxNav - minNav)

    // Use index-blended X positioning so both early milestones and recent dense ticks are clearly legible
    const n = series.length
    const t0 = Date.parse(series[0]!.ts)
    const t1 = Date.parse(series[n - 1]!.ts)
    const tSpan = Number.isFinite(t0) && Number.isFinite(t1) && t1 > t0 ? t1 - t0 : 0

    const pts = series.map((p, idx) => {
      const idxFrac = n > 1 ? idx / (n - 1) : 1
      const tm = Date.parse(p.ts)
      const timeFrac = tSpan > 0 && Number.isFinite(tm) ? Math.max(0, Math.min(1, (tm - t0) / tSpan)) : idxFrac
      // 55% chronological + 45% index keeps dense live ticks readable while honoring real time progression
      const frac = 0.55 * timeFrac + 0.45 * idxFrac
      const x = PAD_L + frac * plotW
      const y = PAD_T + plotH - ((p.navSol - minNav) / span) * plotH
      return { x, y, idx, pt: p }
    })

    const tickStep = [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5].find((s) => span / s <= 6) ?? span / 5
    const ticks: Array<{ nav: number; y: number; label: string }> = []
    for (let v = minNav; v <= maxNav + 0.0001; v += tickStep) {
      const y = PAD_T + plotH - ((v - minNav) / span) * plotH
      if (y >= PAD_T - 4 && y <= PAD_T + plotH + 4) {
        ticks.push({ nav: v, y, label: `+${Math.round((v - 1) * 100)}%` })
      }
    }

    // Pick non-overlapping labeled milestone markers (min 66px horizontal separation)
    const labeled = pts.filter((c) => Boolean(c.pt.label))
    const chosen: typeof pts = []
    let lastX = -999
    for (let i = 0; i < labeled.length; i++) {
      const c = labeled[i]!
      const isLast = i === labeled.length - 1
      if (isLast && chosen.length > 0 && c.x - lastX < 62) {
        chosen.pop()
      }
      if (c.x - lastX >= 62 || isLast || i === 0) {
        chosen.push(c)
        lastX = c.x
      }
    }

    return { coords: pts, yTicks: ticks, milestones: chosen }
  }, [series, plotW, plotH])

  const linePath = useMemo(() => {
    return coords.map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' ')
  }, [coords])

  const areaPath = useMemo(() => {
    if (coords.length === 0) return ''
    const first = coords[0]!
    const last = coords[coords.length - 1]!
    return `${linePath} L ${last.x.toFixed(1)} ${(PAD_T + plotH).toFixed(1)} L ${first.x.toFixed(1)} ${(PAD_T + plotH).toFixed(1)} Z`
  }, [coords, linePath, plotH])

  const activeCoord = hoverIdx !== null && coords[hoverIdx] ? coords[hoverIdx]! : coords[coords.length - 1]!
  const activePt = activeCoord.pt

  const updatePointer = (clientX: number) => {
    const svg = svgRef.current
    if (!svg || coords.length === 0) return
    const rect = svg.getBoundingClientRect()
    if (rect.width <= 0) return
    const relX = ((clientX - rect.left) / rect.width) * W
    let bestIdx = coords.length - 1
    let bestDist = Infinity
    for (const c of coords) {
      const d = Math.abs(c.x - relX)
      if (d < bestDist) {
        bestDist = d
        bestIdx = c.idx
      }
    }
    setHoverIdx(bestIdx)
  }

  return (
    <div className="card nav-curve-card">
      <div className="sec-head" style={{ marginBottom: 10 }}>
        <div className="sec-title">
          <TrendingUp size={18} style={{ color: 'var(--emerald)' }} />
          NAV FLOOR HISTORY
        </div>
        <div className="tag-row">
          <span className="micro-tag green">{show(liveNavGainPct, (n) => `${n >= 0 ? '+' : ''}${n.toFixed(2)}%`)} FLOOR</span>
          {velocityBpsPerDay !== null && <span className="micro-tag gold">{`${velocityBpsPerDay >= 0 ? '+' : ''}${Math.round(velocityBpsPerDay)}`} bps/day</span>}
          <span className="micro-tag cyan">{series.length} RECORDED SAMPLES</span>
        </div>
      </div>

      {/* Interactive Crosshair Readout Bar (Zero Clipping on Desktop & 390px Mobile) */}
      <div className="nav-curve-readout">
        <div className="nav-readout-item">
          <span className="nav-readout-lbl">{hoverIdx !== null ? 'INSPECTED NAV' : liveNavSol === null ? 'LAST SAMPLED NAV' : 'LIVE FLOOR NAV'}</span>
          <strong className="pos">{activePt.navSol.toFixed(6)} SOL</strong>
        </div>
        <div className="nav-readout-item">
          <span className="nav-readout-lbl">FLOOR LIFT</span>
          <strong className="gold">{show(activePt.pctFloor, (n) => `${n >= 0 ? '+' : ''}${n.toFixed(2)}%`)}</strong>
        </div>
        <div className="nav-readout-item">
          <span className="nav-readout-lbl">POOL TVL</span>
          <strong>{show(activePt.tvlSol, (n) => n.toFixed(2))} SOL</strong>
        </div>
        <div className="nav-readout-item">
          <span className="nav-readout-lbl">WAVES / FILLS</span>
          <strong className="cyan">{activePt.fills.toLocaleString()}</strong>
        </div>
        <div className="nav-readout-item">
          <span className="nav-readout-lbl">{activePt.label ? `MILESTONE · ${activePt.label}` : 'TIMESTAMP'}</span>
          <strong style={{ color: 'var(--text)' }}>{formatShortUtc(activePt.ts)}</strong>
        </div>
      </div>

      <div className="nav-curve-svg-wrap">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${W} ${H}`}
          className="nav-curve-svg"
          role="img"
          aria-label="toroSOL NAV history"
          onMouseMove={(e) => updatePointer(e.clientX)}
          onMouseLeave={() => setHoverIdx(null)}
          onClick={(e) => updatePointer(e.clientX)}
          onTouchStart={(e) => {
            if (e.touches[0]) updatePointer(e.touches[0].clientX)
          }}
          onTouchMove={(e) => {
            if (e.touches[0]) updatePointer(e.touches[0].clientX)
          }}
        >
          <defs>
            <linearGradient id="navAreaGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#00ff94" stopOpacity="0.34" />
              <stop offset="55%" stopColor="#ffb800" stopOpacity="0.11" />
              <stop offset="100%" stopColor="#00ff94" stopOpacity="0.01" />
            </linearGradient>
            <linearGradient id="navStrokeGrad" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#ffb800" />
              <stop offset="55%" stopColor="#00e5ff" />
              <stop offset="100%" stopColor="#00ff94" />
            </linearGradient>
          </defs>

          {/* Full-canvas transparent hit target so hovering empty space above the curve scrubs smoothly */}
          <rect x="0" y="0" width="100%" height="100%" fill="transparent" />

          {/* Horizontal Gridlines & Right Y-Axis Floor Lift Labels */}
          {yTicks.map((t) => (
            <g key={t.nav.toFixed(3)}>
              <line
                x1={PAD_L}
                y1={t.y}
                x2={W - PAD_R}
                y2={t.y}
                stroke="rgba(255,255,255,0.07)"
                strokeDasharray="3 4"
              />
              <text
                x={W - PAD_R + 8}
                y={t.y + 3.5}
                fill="#8b93a7"
                fontFamily="JetBrains Mono, monospace"
                fontSize="10"
                fontWeight="600"
              >
                {t.label}
              </text>
            </g>
          ))}

          {/* Monotonic Area Fill + Glowing Line */}
          {areaPath && <path d={areaPath} fill="url(#navAreaGrad)" />}
          {linePath && (
            <path
              d={linePath}
              fill="none"
              stroke="url(#navStrokeGrad)"
              strokeWidth="2.6"
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          )}

          {/* Verified Milestone Nodes */}
          {milestones.map((m) => {
            const labelAnchor = m.x < 75 ? 'start' : m.x > W - PAD_R - 75 ? 'end' : 'middle'
            const labelY = m.y > PAD_T + 28 ? m.y - 11 : m.y + 17
            return (
              <g key={`ms-${m.idx}`}>
                <circle cx={m.x} cy={m.y} r="4" fill="#050508" stroke="#ffb800" strokeWidth="2" />
                <text
                  x={m.x}
                  y={labelY}
                  textAnchor={labelAnchor}
                  fill="#ffb800"
                  stroke="#050508"
                  strokeWidth="3.5"
                  strokeLinejoin="round"
                  paintOrder="stroke"
                  fontFamily="JetBrains Mono, monospace"
                  fontSize="9.5"
                  fontWeight="700"
                >
                  {m.pt.label}
                </text>
              </g>
            )
          })}

          {/* Active Hover/Tap Crosshair */}
          <line
            x1={activeCoord.x}
            y1={PAD_T}
            x2={activeCoord.x}
            y2={PAD_T + plotH}
            stroke="rgba(0, 255, 148, 0.5)"
            strokeWidth="1.2"
            strokeDasharray="3 3"
          />
          <circle cx={activeCoord.x} cy={activeCoord.y} r="7" fill="rgba(0,255,148,0.22)" />
          <circle cx={activeCoord.x} cy={activeCoord.y} r="4.2" fill="#00ff94" stroke="#050508" strokeWidth="1.6" />

          {/* Bottom Axis Start / End Timestamps */}
          <text x={PAD_L} y={H - 6} fill="#8b93a7" fontFamily="JetBrains Mono, monospace" fontSize="9.5">
            {formatShortUtc(series[0]!.ts)}
          </text>
          <text
            x={W - PAD_R}
            y={H - 6}
            textAnchor="end"
            fill="#00ff94"
            fontFamily="JetBrains Mono, monospace"
            fontSize="9.5"
            fontWeight="700"
          >
            {liveNavSol === null ? 'LAST' : 'LIVE'} · {formatShortUtc(series[series.length - 1]!.ts)}
          </text>
        </svg>
      </div>
      <div className="nav-curve-foot">
        <span>Unmodified Sanctum SP12tWFx backing + permanent T22 burn tax - floor can only climb.</span>
        <span style={{ color: 'var(--cyan)' }}>Hover or tap curve to inspect any sample</span>
      </div>
    </div>
  )
}
