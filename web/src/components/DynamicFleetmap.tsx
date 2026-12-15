import { useMemo, useState } from 'react'
import {
  Check,
  ExternalLink,
  Flame,
  Grid,
  Link2,
  Network,
  RefreshCw,
  Radar,
  Search,
  Sparkles,
  Zap,
} from 'lucide-react'
import { CHAIN, formatUsd, shortAddr } from '../lib/constants'
import { assetTvlUsd, bountySplit, isPubkey, type fleetCounts, type FleetNav, type FleetSnapshot } from '../lib/fleetDisplay'
import { buildAbsoluteShareUrl } from '../lib/router'
import type {
  ArenaState,
  FleetViewKey,
  LaunchedAssetItem,
} from '../lib/types'

export type FleetNodeGroup = 'core' | 'bridge' | 'launched' | 'empire'
export type HeatmapFilter = 'all' | 'core' | 'bridge' | 'detonating' | 'most-aggro' | 'empire'

export interface FleetNode {
  id: string
  pool: string
  pair: string
  group: FleetNodeGroup
  /** null fields were not read on-chain in the current snapshot. */
  feeBps: number | null
  protoPct: number | null
  active: boolean | null
  /** Reported or derived value; null when an input is unknown. */
  tvlUsd: number | null
  regime: 'low' | 'mid' | 'high' | 'unread'
  mint?: string
}

export interface DynamicFleetmapProps {
  snapshot: FleetSnapshot | null
  counts: ReturnType<typeof fleetCounts>
  nav: FleetNav | null
  poolTvl: Map<string, number>
  status: string
  announcement: string
  loading: boolean
  onRefresh: () => void
  state: ArenaState | null
  assets: LaunchedAssetItem[]
  indexerRigs?: Array<{ id: string; pair: string; pool: string }>
  subview: FleetViewKey
  selectedRigPool: string | null
  onChangeSubview: (v: FleetViewKey) => void
  onSelectRig: (pool: string | null) => void
  onOpenToken: (mint: string, action?: 'trade' | 'mint' | 'wrap' | 'crank') => void
  onOpenCreate: () => void
  renderPolWalletSlot: () => React.ReactNode
  walletAddress?: string | null
  walletConnected?: boolean
  onOpenConnectWallet?: () => void
  onSignAndBroadcast?: (unsignedTxBase64: string) => Promise<string>
  onRefreshAfterTx?: () => void
}

function classifyRegime(feeBps: number): FleetNode['regime'] {
  return feeBps <= 5 ? 'low' : feeBps >= 60 ? 'high' : 'mid'
}

const regimeColors: Record<FleetNode['regime'], string> = {
  low: '#00ff94', mid: '#ffb800', high: '#ff4d6d', unread: '#8b93a7',
}

const formatBps = (bps: number | null) => (bps == null ? '—' : `${Number(bps.toFixed(2))} bp`)

export function DynamicFleetmap({
  snapshot,
  counts,
  nav,
  poolTvl,
  status,
  announcement,
  loading,
  onRefresh,
  state,
  assets,
  indexerRigs = [],
  subview,
  selectedRigPool,
  onChangeSubview,
  onSelectRig,
  onOpenToken,
  onOpenCreate,
  renderPolWalletSlot,
  walletAddress,
  walletConnected,
  onOpenConnectWallet,
  onSignAndBroadcast,
  onRefreshAfterTx,
}: DynamicFleetmapProps) {
  const [hoveredPool, setHoveredPool] = useState<string | null>(null)
  const [heatFilter, setHeatFilter] = useState<HeatmapFilter>('all')
  const [heatSearch, setHeatSearch] = useState('')
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [cranking, setCranking] = useState(false)
  const [crankResult, setCrankResult] = useState<{ ok: boolean; msg: string; sig?: string } | null>(null)

  const programClosed = state?.protocol?.programClosed
  // Unknown status keeps the action disabled without claiming the program is closed.
  const protocolClosed = programClosed ?? true

  const nodes: FleetNode[] = useMemo(() => {
    const byPool = new Map<string, FleetNode>()
    const tvlOf = (pool: string) =>
      (pool === CHAIN.ORCA_SOL_POOL ? state?.pools.solToro.tvlUsd : poolTvl.get(pool)) ?? null
    for (const p of snapshot?.pools ?? []) {
      byPool.set(p.pool, {
        id: p.pool, pool: p.pool, pair: p.pair, group: p.group, feeBps: p.feeBps, protoPct: p.protoPct,
        active: p.active, tvlUsd: tvlOf(p.pool), regime: classifyRegime(p.feeBps), mint: p.toro ? CHAIN.TORO_MINT : undefined,
      })
    }
    // Registry entries supply identity only. Their rates and live flags can be defaults.
    const unread = { feeBps: null, protoPct: null, active: null, regime: 'unread' as const }
    for (const a of assets) {
      // The normalizer points assets without a pool at the flagship pool.
      if (a.mint === CHAIN.TORO_MINT || a.torosolPool === CHAIN.ORCA_SOL_POOL || !isPubkey(a.torosolPool)) continue
      const read = byPool.get(a.torosolPool)
      byPool.set(a.torosolPool, {
        ...(read ?? { ...unread, id: `launched-${a.mint}`, pool: a.torosolPool }),
        pair: `${a.symbol} / toroSOL`, group: 'launched', mint: a.mint, tvlUsd: assetTvlUsd(a, state),
      })
    }
    for (const r of indexerRigs) {
      if (!isPubkey(r?.pool) || byPool.has(r.pool)) continue
      byPool.set(r.pool, { ...unread, tvlUsd: tvlOf(r.pool), id: r.id || r.pool, pool: r.pool, pair: r.pair, group: 'bridge', mint: CHAIN.TORO_MINT })
    }
    return Array.from(byPool.values())
  }, [snapshot, poolTvl, state, indexerRigs, assets])

  const regimeLabel = (n: FleetNode) =>
    n.active == null ? 'NOT READ' : snapshot?.stale ? 'STALE' : n.active ? 'ACTIVE' : 'NO LIQUIDITY'

  const radialLayout = useMemo(() => {
    const cx = 460
    const cy = 270
    const coreNodes = nodes.filter((n) => n.group === 'core')
    const launchedNodes = nodes.filter((n) => n.group === 'launched')
    const bridgeNodes = nodes.filter((n) => n.group === 'bridge')
    const empireNodes = nodes.filter((n) => n.group === 'empire')

    const placed: Array<FleetNode & { x: number; y: number; r: number }> = []
    const placeRing = (list: FleetNode[], rx: number, ry: number, baseR: number, offset: number) => {
      const count = list.length
      if (count === 0) return
      list.forEach((n, idx) => {
        const theta = offset + (idx / count) * Math.PI * 2
        const r = baseR + (n.tvlUsd === null ? 1 : Math.min(4, Math.log10(Math.max(10, n.tvlUsd + 10))))
        placed.push({ ...n, x: cx + Math.cos(theta) * rx, y: cy + Math.sin(theta) * ry, r })
      })
    }

    placeRing([...coreNodes, ...launchedNodes], 134, 98, 7.5, -Math.PI / 2)
    if (bridgeNodes.length <= 24) {
      placeRing(bridgeNodes, 258, 172, 5.2, -Math.PI / 2 + 0.14)
    } else {
      const half = Math.ceil(bridgeNodes.length / 2)
      placeRing(bridgeNodes.slice(0, half), 230, 152, 5.0, -Math.PI / 2 + 0.1)
      placeRing(bridgeNodes.slice(half), 316, 200, 4.8, -Math.PI / 2 + 0.24)
    }
    placeRing(empireNodes, 402, 238, 4.4, 0.08)

    return { cx, cy, placed }
  }, [nodes])

  const activeNode = useMemo(() => {
    const target = hoveredPool || selectedRigPool
    if (target) {
      const hit = nodes.find((n) => n.pool === target)
      if (hit) return hit
    }
    return nodes.find((n) => n.pool === CHAIN.ORCA_SOL_POOL) ?? nodes[0] ?? null
  }, [hoveredPool, selectedRigPool, nodes])

  const filteredHeatmapNodes = useMemo(() => {
    const q = heatSearch.trim().toLowerCase()
    return nodes.filter((n) => {
      if (heatFilter === 'core' && n.group !== 'core') return false
      if (heatFilter === 'bridge' && n.group !== 'bridge') return false
      if (heatFilter === 'empire' && n.group !== 'empire') return false
      if (heatFilter === 'detonating' && n.regime !== 'low') return false
      if (heatFilter === 'most-aggro' && n.regime !== 'high') return false
      if (q && !n.pair.toLowerCase().includes(q) && !n.pool.toLowerCase().includes(q)) return false
      return true
    })
  }, [nodes, heatFilter, heatSearch])

  // Transaction target for the claim handler below. Do not use it to describe the selected pool.
  const activeAsset = useMemo(() => {
    const m = activeNode?.mint
    if (m) {
      const hit = assets.find((a) => a.mint === m)
      if (hit) return hit
    }
    return null
  }, [activeNode?.mint, assets])

  const split = bountySplit(assets.find((a) => a.mint === activeNode?.mint))

  const handleClaimBounty = async () => {
    setCrankResult(null)
    if (!walletConnected || !walletAddress) {
      onOpenConnectWallet?.()
      return
    }
    if (!onSignAndBroadcast) {
      setCrankResult({ ok: false, msg: 'Wallet signing unavailable' })
      return
    }
    setCranking(true)
    try {
      const targetMint = activeAsset?.mint
      if (!targetMint) throw new Error('This pool has no claimable token.')
      const res = await fetch('/api/prepare-crank', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payer: walletAddress, mint: targetMint, action: 'auto' }),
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
        throw new Error('No pending fees accrued on-chain yet for this pool.')
      }
      const sig = await onSignAndBroadcast(json.unsignedTxBase64)
      setCrankResult({ ok: true, msg: `${json.label || 'Crank confirmed'}!`, sig })
      onRefreshAfterTx?.()
    } catch (e: any) {
      setCrankResult({ ok: false, msg: e?.message || 'Crank failed' })
    } finally {
      setCranking(false)
    }
  }

  const copyText = (key: string, val: string) => {
    navigator.clipboard?.writeText(val).catch(() => {})
    setCopiedId(key)
    window.setTimeout(() => setCopiedId((c) => (c === key ? null : c)), 1400)
  }

  const isHeatmap = subview === 'heatmap'

  return (
    <div className="v2-fleetmap-root">
      {/* Compact Visual Header + 1 Map / Heatmap Pill Toggle */}
      <section className="card d4-fleet-head">
        <div className="d4-fleet-head-left">
          <h1 className="d4-title">Network</h1>
          <div className="d4-stat-pills">
            <span className={`d4-stat-chip ${nav && !nav.stale ? 'pos' : ''}`}>
              {nav ? `${nav.stale ? 'Stale NAV' : 'NAV'} ${nav.navSol.toFixed(4)} SOL (${nav.gainPct >= 0 ? '+' : ''}${nav.gainPct.toFixed(1)}%)` : 'NAV unavailable'}
            </span>
            {counts.rigs && (
              <span className="d4-stat-chip cyan">{`${counts.rigs.active} of ${counts.rigs.read} toroSOL pools active`}</span>
            )}
            {nav?.tvlSol != null && <span className="d4-stat-chip gold">{nav.stale ? 'Stale backing' : 'Backing'} {nav.tvlSol.toFixed(2)} SOL</span>}
            <span className="d4-stat-chip">{status}</span>
            <span role="status" style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clipPath: 'inset(50%)', whiteSpace: 'nowrap' }}>{announcement}</span>
            {(!snapshot || snapshot.stale) && (
              <button type="button" className="copy-mini" onClick={onRefresh} disabled={loading}>
                <RefreshCw size={11} /> {loading ? 'Checking' : 'Retry'}
              </button>
            )}
          </div>
        </div>

        <div className="v2-tf-group" role="tablist" aria-label="Fleetmap view">
          <button
            type="button"
            role="tab"
            aria-selected={!isHeatmap}
            className={`v2-tf-btn ${!isHeatmap ? 'active' : ''}`}
            onClick={() => onChangeSubview('map')}
          >
            <Network size={13} style={{ display: 'inline', verticalAlign: '-2px', marginRight: 5 }} />
            Map
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={isHeatmap}
            className={`v2-tf-btn ${isHeatmap ? 'active' : ''}`}
            onClick={() => onChangeSubview('heatmap')}
          >
            <Grid size={13} style={{ display: 'inline', verticalAlign: '-2px', marginRight: 5 }} />
            Heatmap ({nodes.length})
          </button>
        </div>
      </section>

      {/* MAIN VISUAL STAGE: CONSTELLATION MAP OR HEATMAP */}
      {!isHeatmap ? (
        <section className="v2-map-grid">
          <div className="card v2-constellation-card">
            <div className="v2-map-legend">
              <span><i style={{ background: '#00ff94' }} /> ≤5 bp</span>
              <span><i style={{ background: '#ffb800' }} /> 5–60 bp</span>
              <span><i style={{ background: '#ff4d6d' }} /> ≥60 bp</span>
              <span><i style={{ background: '#8b93a7' }} /> Not read</span>
            </div>

            <div className="v2-svg-stage">
              <svg viewBox="0 0 920 540" className="v2-constellation-svg" role="img" aria-label="toroSOL pool map">
                <defs>
                  <radialGradient id="toroHubGlow" cx="50%" cy="50%" r="50%">
                    <stop offset="0%" stopColor="rgba(255, 184, 0, 0.44)" />
                    <stop offset="55%" stopColor="rgba(255, 30, 66, 0.16)" />
                    <stop offset="100%" stopColor="rgba(5, 5, 8, 0)" />
                  </radialGradient>
                </defs>

                <ellipse cx={radialLayout.cx} cy={radialLayout.cy} rx="134" ry="98" fill="none" stroke="rgba(255,184,0,0.14)" strokeDasharray="4 6" />
                <ellipse cx={radialLayout.cx} cy={radialLayout.cy} rx="230" ry="152" fill="none" stroke="rgba(0,255,148,0.1)" strokeDasharray="3 7" />
                <ellipse cx={radialLayout.cx} cy={radialLayout.cy} rx="316" ry="200" fill="none" stroke="rgba(0,229,255,0.08)" strokeDasharray="3 8" />
                <ellipse cx={radialLayout.cx} cy={radialLayout.cy} rx="402" ry="238" fill="none" stroke="rgba(255,255,255,0.06)" />
                <circle cx={radialLayout.cx} cy={radialLayout.cy} r="76" fill="url(#toroHubGlow)" />

                {radialLayout.placed.map((n) => {
                  const isSel = activeNode?.pool === n.pool
                  const col = regimeColors[n.regime]
                  return (
                    <line
                      key={`spoke-${n.pool}`}
                      x1={radialLayout.cx}
                      y1={radialLayout.cy}
                      x2={n.x}
                      y2={n.y}
                      stroke={col}
                      strokeOpacity={isSel ? 0.9 : n.group === 'core' ? 0.36 : n.group === 'empire' ? 0.12 : 0.2}
                      strokeWidth={isSel ? 2.2 : n.group === 'core' ? 1.3 : 0.8}
                      strokeDasharray={n.regime === 'low' ? '5 4' : undefined}
                      className={n.regime === 'low' || n.group === 'core' ? 'v2-spoke-flow' : undefined}
                    />
                  )
                })}

                {radialLayout.placed.map((n) => {
                  const isSel = activeNode?.pool === n.pool
                  const col = regimeColors[n.regime]
                  const baseSym = n.pair.replace(/\s*\/\s*toroSOL/i, '').replace(/toroSOL\s*\/\s*/i, '').trim()
                  const feeStr = n.feeBps == null ? '—' : `${Number((n.feeBps / 100).toFixed(2))}%`
                  const shortSym =
                    baseSym.toUpperCase() === 'SOL'
                      ? `SOL ${feeStr}`
                      : baseSym.slice(0, 8)
                  return (
                    <g
                      key={`node-${n.pool}`}
                      transform={`translate(${n.x.toFixed(1)}, ${n.y.toFixed(1)})`}
                      className="v2-map-node"
                      onMouseEnter={() => setHoveredPool(n.pool)}
                      onMouseLeave={() => setHoveredPool(null)}
                      onClick={() => onSelectRig(n.pool)}
                      style={{ cursor: 'pointer' }}
                    >
                      {(n.regime === 'low' || isSel) && (
                        <circle
                          r={n.r + 5}
                          fill="none"
                          stroke={col}
                          strokeOpacity={isSel ? 0.95 : 0.45}
                          strokeWidth={isSel ? 1.8 : 1.1}
                          className="v2-node-pulse"
                        />
                      )}
                      <circle
                        r={isSel ? n.r + 2 : n.r}
                        fill={col}
                        fillOpacity={n.active ? 0.94 : 0.4}
                        stroke="#050508"
                        strokeWidth={1.4}
                      />
                      {(n.group === 'core' || n.group === 'launched' || isSel) && (
                        <text
                          y={n.r + 12}
                          textAnchor="middle"
                          fill="#f4f6fb"
                          fontSize="9.5"
                          fontFamily="JetBrains Mono, monospace"
                          fontWeight={isSel ? 700 : 500}
                        >
                          {shortSym}
                        </text>
                      )}
                    </g>
                  )
                })}

                {/* Center toroSOL Core */}
                <g
                  transform={`translate(${radialLayout.cx}, ${radialLayout.cy})`}
                  style={{ cursor: 'pointer' }}
                  onClick={() => onOpenToken(CHAIN.TORO_MINT, 'trade')}
                >
                  <circle r="48" fill="#0d0e15" stroke="#ffb800" strokeWidth="2.4" />
                  <circle r="54" fill="none" stroke="rgba(255, 30, 66, 0.5)" strokeWidth="1.2" strokeDasharray="6 4" />
                  <text y="-8" textAnchor="middle" fill="#ffb800" fontFamily="Chakra Petch, sans-serif" fontSize="13.5" fontWeight="700">
                    toroSOL
                  </text>
                  <text y="8" textAnchor="middle" fill="#00ff94" fontFamily="JetBrains Mono, monospace" fontSize="10.5" fontWeight="700">
                    {nav ? `${nav.navSol.toFixed(4)} SOL` : '—'}
                  </text>
                  <text y="23" textAnchor="middle" fill="#8b93a7" fontFamily="JetBrains Mono, monospace" fontSize="8.5">
                    {nav ? (nav.stale ? 'STALE NAV' : 'NAV') : 'NAV unavailable'}
                  </text>
                </g>
              </svg>
            </div>
          </div>

          {/* Right Column: Compact Node Inspect + 1-Click Crank & Earn Bounty Card */}
          <aside className="d4-fleet-side">
            {activeNode && (
              <div className="card v2-inspect-card">
                <div className="v2-inspect-head">
                  <strong className="d4-card-sym">{activeNode.pair}</strong>
                  <span
                    className="micro-tag"
                    style={{ color: regimeColors[activeNode.regime], borderColor: regimeColors[activeNode.regime] }}
                  >
                    {regimeLabel(activeNode)}
                  </span>
                </div>
                <div className="d4-kpi-pair">
                  <div className="v2-mini-kpi">
                    <span className="v2-mini-lbl">FEE</span>
                    <strong className="v2-mini-val">{formatBps(activeNode.feeBps)}</strong>
                  </div>
                  <div className="v2-mini-kpi">
                    <span className="v2-mini-lbl">RAKE</span>
                    <strong className="v2-mini-val">{activeNode.protoPct == null ? '—' : `${activeNode.protoPct}%`}</strong>
                  </div>
                </div>
                <div className="v2-dock-btn-row">
                  <button
                    type="button"
                    className="cta-sec"
                    onClick={() => onOpenToken(activeNode.mint || CHAIN.TORO_MINT, 'trade')}
                  >
                    <Radar size={13} /> Chart
                  </button>
                  <button
                    type="button"
                    className="cta-sec"
                    onClick={() => copyText('rig', buildAbsoluteShareUrl(`/fleet?view=map&rig=${activeNode.pool}`))}
                  >
                    {copiedId === 'rig' ? <Check size={12} className="pos" /> : <Link2 size={12} />}
                    {copiedId === 'rig' ? 'Copied' : 'Link'}
                  </button>
                </div>
                <div className="d4-tiny-meta">
                  <span>{shortAddr(activeNode.pool, 5)}</span>
                  <a href={`https://solscan.io/account/${activeNode.pool}`} target="_blank" rel="noreferrer">
                    Solscan <ExternalLink size={10} />
                  </a>
                </div>
              </div>
            )}

            {/* 1-Click Visual Crank & Earn Bounty Card */}
            <div className="card d4-bounty-card">
              <div className="v2-inspect-head">
                <strong className="d4-card-sym">
                  <Flame size={15} style={{ display: 'inline', verticalAlign: '-2px', color: 'var(--gold)', marginRight: 5 }} />
                  Claim Bounty
                </strong>
                <span className="micro-tag">{split ? `${split.tip.toFixed(2)}% bounty` : 'Bounty —'}</span>
              </div>
              {split ? (
                <>
                  <div className="d4-split-bar sm">
                    <div className="d4-seg sink" style={{ width: `${split.sink}%` }} />
                    <div className="d4-seg burn" style={{ width: `${split.burn}%` }} />
                    <div className="d4-seg lp" style={{ width: `${split.lp}%` }} />
                  </div>
                  <div className="d4-bar-labels">
                    <span>{split.sink.toFixed(1)}% Sink</span>
                    <span className="gold">{split.burn.toFixed(1)}% Burn</span>
                    <span className="pos">{split.lp.toFixed(1)}% LP</span>
                    <span>{split.creator.toFixed(1)}% Creator</span>
                  </div>
                </>
              ) : (
                <div className="d4-bar-labels"><span>Fee split unavailable</span></div>
              )}
              <button
                type="button"
                className="cta-primary d4-cta-glow"
                disabled
                style={{ opacity: 0.55 }}
                onClick={() => void handleClaimBounty()}
              >
                <Zap size={15} />
                62c8kgj1 Closed · Read-Only
              </button>
              {crankResult && (
                <div className={`sim-box ${crankResult.ok ? 'ok d4-confirm-glow' : 'bad'}`}>
                  {crankResult.msg}
                  {crankResult.sig && (
                    <>
                      {' '}
                      <a
                        href={`https://solscan.io/tx/${crankResult.sig}`}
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
              <button
                type="button"
                className="cta-sec"
                disabled={protocolClosed}
                style={protocolClosed ? { opacity: 0.55 } : undefined}
                onClick={protocolClosed ? undefined : onOpenCreate}
              >
                <Sparkles size={13} /> {programClosed === undefined ? 'Hub launch status unavailable' : programClosed ? 'Hub Launch Closed (62c8kgj1)' : 'Plug New Token Into Hub'}
              </button>
            </div>
          </aside>
        </section>
      ) : (
        /* CLEAN AUTO-TILED HEATMAP */
        <section className="card v2-heatmap-card">
          <div className="v2-heatmap-controls">
            <div className="v2-filter-pills">
              {(
                [
                  { k: 'all', l: `All (${nodes.length})` },
                  { k: 'core', l: 'Core' },
                  { k: 'bridge', l: 'Bridges' },
                  { k: 'detonating', l: '≤5 bp' },
                  { k: 'most-aggro', l: '≥60 bp' },
                  { k: 'empire', l: 'Empire' },
                ] as const
              ).map((f) => (
                <button
                  key={f.k}
                  type="button"
                  className={`v2-filter-pill ${heatFilter === f.k ? 'active' : ''}`}
                  onClick={() => setHeatFilter(f.k)}
                >
                  {f.l}
                </button>
              ))}
            </div>
            <div className="v2-search-box">
              <Search size={13} />
              <input
                type="text"
                value={heatSearch}
                onChange={(e) => setHeatSearch(e.target.value)}
                placeholder="Filter pool..."
                aria-label="Filter pools"
              />
            </div>
          </div>

          {nodes.length === 0 && <div className="sim-box">{status}</div>}
          <div className="v2-heatmap-grid">
            {filteredHeatmapNodes.map((n) => {
              const col = regimeColors[n.regime]
              return (
                <div
                  key={n.pool}
                  className={`v2-heat-tile ${selectedRigPool === n.pool ? 'selected' : ''}`}
                  style={{ borderColor: selectedRigPool === n.pool ? col : undefined }}
                  role="button"
                  tabIndex={0}
                  aria-pressed={selectedRigPool === n.pool}
                  onClick={() => onSelectRig(n.pool)}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter' && e.key !== ' ') return
                    e.preventDefault()
                    onSelectRig(n.pool)
                  }}
                >
                  <div className="v2-heat-top">
                    <strong>{n.pair}</strong>
                    <span className="v2-heat-fee" style={{ color: col }}>
                      {formatBps(n.feeBps)}
                    </span>
                  </div>
                  <div className="v2-heat-meta">
                    <span>{n.group.toUpperCase()}</span>
                    <span>·</span>
                    <span>{n.active && !snapshot?.stale && n.protoPct != null ? `${n.protoPct}% protocol` : regimeLabel(n)}</span>
                    {n.tvlUsd !== null && n.tvlUsd > 0 && (
                      <>
                        <span>·</span>
                        <span>{formatUsd(n.tvlUsd, 0)}</span>
                      </>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </section>
      )}

      {/* When deep-linked directly to /fleet?view=pol, surface LP Ops cleanly right away */}
      {subview === 'pol' && <div className="section-gap">{renderPolWalletSlot()}</div>}
    </div>
  )
}
