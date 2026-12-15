import { derive, show } from '../lib/nullable'
import { useMemo, useState } from 'react'
import {
  Check,
  ExternalLink,
  Flame,
  Grid,
  Link2,
  Network,
  Radar,
  Search,
  Sparkles,
  Zap,
} from 'lucide-react'
import { CHAIN, formatUsd, shortAddr } from '../lib/constants'
import { calcCrankWaterfall } from '../lib/protocolMath'
import { buildAbsoluteShareUrl } from '../lib/router'
import type {
  ArenaState,
  FleetTelemetryPayload,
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
  feeBps: number
  protoPct: number
  tvlUsd: number | null
  gapBps: number | null
  active: boolean
  regime: 'detonating' | 'stationary' | 'shock' | 'launched'
  mint?: string
}

export interface DynamicFleetmapProps {
  fleet: FleetTelemetryPayload | null
  state: ArenaState | null
  assets: LaunchedAssetItem[]
  indexerRigs?: Array<{
    id: string
    pair: string
    pool: string
    feeBps: number
    kind: string
    status: string
    activeOnChain?: boolean
  }>
  subview: FleetViewKey
  selectedRigPool: string | null
  totalToroRigs: number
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

function classifyRegime(feeBps: number, group: FleetNodeGroup): FleetNode['regime'] {
  if (group === 'launched') return 'launched'
  if (feeBps <= 5) return 'detonating'
  if (feeBps >= 60) return 'shock'
  return 'stationary'
}

function regimeColor(regime: FleetNode['regime']): string {
  if (regime === 'detonating') return '#00ff94'
  if (regime === 'shock') return '#ff4d6d'
  if (regime === 'launched') return '#00e5ff'
  return '#ffb800'
}

function regimeLabel(regime: FleetNode['regime']): string {
  if (regime === 'detonating') return 'FLASH 2BP'
  if (regime === 'shock') return 'SHOCK'
  if (regime === 'launched') return 'LAUNCHED'
  return 'ACTIVE'
}

export function DynamicFleetmap({
  fleet,
  state,
  assets,
  indexerRigs = [],
  subview,
  selectedRigPool,
  totalToroRigs,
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

  const navSol = state?.prices.navSol ?? fleet?.summary.navSol ?? null
  const navGainPct = state?.prices.navGainPct ?? fleet?.summary.navGainPct ?? null
  const tvlSol = state?.backing.tvlSol ?? null
  const protocolClosed = state?.protocol?.programClosed ?? true

  const nodes: FleetNode[] = useMemo(() => {
    const byPool = new Map<string, FleetNode>()

    for (const t of fleet?.kingmaker.sidePoolTiers ?? []) {
      if (!t.poolAddress) continue
      const feeBps = Number(t.feeBps ?? 30)
      byPool.set(t.poolAddress, {
        id: `core-${t.poolAddress}`,
        pool: t.poolAddress,
        pair: t.pair,
        group: 'core',
        feeBps,
        protoPct: 25,
        tvlUsd: t.poolAddress === CHAIN.ORCA_SOL_POOL ? (state?.pools.solToro.tvlUsd ?? null) : null,
        gapBps: t.radar?.spotVsNavBp ?? null,
        active: t.status.includes('LIVE'),
        regime: classifyRegime(feeBps, 'core'),
        mint: CHAIN.TORO_MINT,
      })
    }

    const combinedBridgeRigs = [
      ...(fleet?.empireEngines?.dropInFactory.rigs ?? []),
      ...indexerRigs,
    ]
    for (const r of combinedBridgeRigs) {
      if (!r.pool || byPool.has(r.pool)) continue
      const feeBps = Number(r.feeBps ?? 30)
      const grp: FleetNodeGroup = r.kind === 'core' ? 'core' : 'bridge'
      byPool.set(r.pool, {
        id: r.id || `bridge-${r.pool}`,
        pool: r.pool,
        pair: r.pair,
        group: grp,
        feeBps,
        protoPct: 25,
        tvlUsd: null,
        gapBps: null,
        active: Boolean(r.activeOnChain ?? r.status === 'live'),
        regime: classifyRegime(feeBps, grp),
        mint: CHAIN.TORO_MINT,
      })
    }

    for (const a of assets) {
      if (a.mint === CHAIN.TORO_MINT || !a.torosolPool || byPool.has(a.torosolPool)) continue
      byPool.set(a.torosolPool, {
        id: `launched-${a.mint}`,
        pool: a.torosolPool,
        pair: `${a.symbol} / toroSOL`,
        group: 'launched',
        feeBps: a.currentFeeBps,
        protoPct: 25,
        tvlUsd: derive([a.tvlSol, state?.prices.solUsd], (t, p) => t * p),
        gapBps: a.premiumBps,
        active: a.liveOnChain,
        regime: 'launched',
        mint: a.mint,
      })
    }

    for (const p of (fleet?.pools ?? []).slice(0, 20)) {
      if (!p.pool || byPool.has(p.pool)) continue
      const feeBps = Number(p.feeBps ?? 30)
      byPool.set(p.pool, {
        id: `emp-${p.pool}`,
        pool: p.pool,
        pair: p.pair,
        group: 'empire',
        feeBps,
        protoPct: p.protoPct ?? 25,
        tvlUsd: p.tvlUsd,
        gapBps: p.gapBps ?? null,
        active: Number(p.tvlUsd ?? 0) > 0 || (p.statuses ?? []).includes('LIVE FILLING'),
        regime: classifyRegime(feeBps, 'empire'),
      })
    }

    return Array.from(byPool.values())
  }, [fleet, indexerRigs, state?.pools.solToro.tvlUsd, state?.prices.solUsd, assets])

  const liveToroCount =
    totalToroRigs > 0
      ? totalToroRigs
      : nodes.filter((n) => n.group === 'core' || n.group === 'bridge' || n.group === 'launched').length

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
        const r = baseR + Math.min(4, Math.log10(Math.max(10, (n.tvlUsd ?? 0) + 10)))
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
      if (heatFilter === 'detonating' && n.regime !== 'detonating') return false
      if (heatFilter === 'most-aggro' && n.regime !== 'shock') return false
      if (q && !n.pair.toLowerCase().includes(q) && !n.pool.toLowerCase().includes(q)) return false
      return true
    })
  }, [nodes, heatFilter, heatSearch])

  const activeAsset = useMemo(() => {
    const m = activeNode?.mint
    if (m) {
      const hit = assets.find((a) => a.mint === m)
      if (hit) return hit
    }
    return assets.find((a) => a.hasManagedPair) ?? assets[0] ?? null
  }, [activeNode?.mint, assets])

  const waterfall = useMemo(
    () =>
      calcCrankWaterfall({
        protocolSinkBps: activeAsset?.protocolSinkBps ?? 1000,
        crankTipBps: activeAsset?.crankTipBps ?? 150,
        creatorHarvestBps: activeAsset?.creatorHarvestBps ?? 0,
        burnShareBps: activeAsset?.burnShareBps ?? 6000,
      }),
    [activeAsset],
  )
  const burnPctLabel = Math.round(((activeAsset?.burnShareBps ?? 6000) / 100))
  const lpPctLabel = Math.max(0, 100 - burnPctLabel)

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
      const targetMint = activeAsset?.mint || activeNode?.mint || CHAIN.TORO_MINT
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
            <span className="d4-stat-chip pos">FLOOR {show(navSol, (n) => n.toFixed(4))} SOL (+{show(navGainPct, (n) => String(Math.round(n)))}%)</span>
            <span className="d4-stat-chip cyan">{liveToroCount} Active Rigs</span>
            <span className="d4-stat-chip gold">TVL {show(tvlSol, (n) => n.toFixed(2))} SOL</span>
            <span className="d4-stat-chip pos">BLENDER 4/4 + TORO v2 LIVE</span>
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
              <span><i style={{ background: '#00ff94' }} /> 2bp Flash</span>
              <span><i style={{ background: '#ffb800' }} /> Active</span>
              <span><i style={{ background: '#ff4d6d' }} /> Shock</span>
              <span><i style={{ background: '#00e5ff' }} /> Launched</span>
            </div>

            <div className="v2-svg-stage">
              <svg viewBox="0 0 920 540" className="v2-constellation-svg" role="img" aria-label="Live toroSOL constellation fleetmap">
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
                  const col = regimeColor(n.regime)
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
                      strokeDasharray={n.regime === 'detonating' ? '5 4' : undefined}
                      className={n.regime === 'detonating' || n.group === 'core' ? 'v2-spoke-flow' : undefined}
                    />
                  )
                })}

                {radialLayout.placed.map((n) => {
                  const isSel = activeNode?.pool === n.pool
                  const col = regimeColor(n.regime)
                  const baseSym = n.pair.replace(/\s*\/\s*toroSOL/i, '').replace(/toroSOL\s*\/\s*/i, '').trim()
                  const feeStr =
                    n.feeBps >= 100
                      ? `${(n.feeBps / 100).toFixed(0)}%`
                      : `${(n.feeBps / 100).toFixed(n.feeBps % 10 === 0 ? 1 : 2)}%`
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
                      {(n.regime === 'detonating' || isSel) && (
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
                    +{show(navGainPct, (n) => n.toFixed(1))}%
                  </text>
                  <text y="23" textAnchor="middle" fill="#8b93a7" fontFamily="JetBrains Mono, monospace" fontSize="8.5">
                    {show(tvlSol, (n) => n.toFixed(1))} SOL · {liveToroCount}P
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
                    style={{ color: regimeColor(activeNode.regime), borderColor: regimeColor(activeNode.regime) }}
                  >
                    {regimeLabel(activeNode.regime)}
                  </span>
                </div>
                <div className="d4-kpi-pair">
                  <div className="v2-mini-kpi">
                    <span className="v2-mini-lbl">FEE</span>
                    <strong className="v2-mini-val">{activeNode.feeBps.toFixed(1)} bp</strong>
                  </div>
                  <div className="v2-mini-kpi">
                    <span className="v2-mini-lbl">RAKE</span>
                    <strong className="v2-mini-val pos">{activeNode.protoPct}%</strong>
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
                <span className="micro-tag green">+{waterfall.crankTipPct.toFixed(2)}% BOUNTY</span>
              </div>
              <div className="d4-split-bar sm">
                <div className="d4-seg sink" style={{ width: `${waterfall.protocolSinkPct}%` }} />
                <div className="d4-seg burn" style={{ width: `${waterfall.burnToNavPct}%` }} />
                <div className="d4-seg lp" style={{ width: `${waterfall.addPolLiqPct}%` }} />
              </div>
              <div className="d4-bar-labels">
                <span>{waterfall.protocolSinkPct.toFixed(0)}% Sink</span>
                <span className="gold">{burnPctLabel}% Burn</span>
                <span className="pos">{lpPctLabel}% LP</span>
              </div>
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
                <Sparkles size={13} /> {protocolClosed ? 'Hub Launch Closed (62c8kgj1)' : 'Plug New Token Into Hub'}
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
                  { k: 'detonating', l: '2bp Flash' },
                  { k: 'most-aggro', l: 'Shock' },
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
              />
            </div>
          </div>

          <div className="v2-heatmap-grid">
            {filteredHeatmapNodes.map((n) => {
              const col = regimeColor(n.regime)
              return (
                <div
                  key={n.pool}
                  className={`v2-heat-tile ${selectedRigPool === n.pool ? 'selected' : ''}`}
                  style={{ borderColor: selectedRigPool === n.pool ? col : undefined }}
                  onClick={() => onSelectRig(n.pool)}
                >
                  <div className="v2-heat-top">
                    <strong>{n.pair}</strong>
                    <span className="v2-heat-fee" style={{ color: col }}>
                      {n.feeBps.toFixed(n.feeBps < 10 ? 1 : 0)}bp
                    </span>
                  </div>
                  <div className="v2-heat-meta">
                    <span>{n.group.toUpperCase()}</span>
                    <span>·</span>
                    <span>{n.protoPct}% rake</span>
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
