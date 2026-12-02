import { useCallback, useMemo, useState } from 'react'
import {
  ArrowRightLeft,
  ArrowUpRight,
  Check,
  Crown,
  Flame,
  PlusCircle,
  Search,
  Share2,
  Shield,
  TrendingUp,
} from 'lucide-react'
import { CHAIN, formatUsd } from '../lib/constants'
import { AGGRO_PRESETS } from '../lib/protocolMath'
import { aggroPresetToSlug, buildAbsoluteShareUrl, buildTokenPath } from '../lib/router'
import type {
  AggroPresetKey,
  ExploreDiscoveryViewProps,
  ExploreKindFilter,
  ExploreSortKey,
  LaunchedAssetItem,
} from '../lib/types'
import { TokenAvatar } from './TokenAvatar'
import './ExploreDiscoveryView.css'

function getAggroColor(preset: AggroPresetKey): string {
  return AGGRO_PRESETS[preset]?.accent || '#ffb800'
}

function computeFloorGainPct(asset: LaunchedAssetItem): number {
  if (typeof asset.floorGainPct === 'number' && Number.isFinite(asset.floorGainPct)) {
    return asset.floorGainPct
  }
  return asset.navFloorSol > 0 ? Number(((asset.navFloorSol - 1) * 100).toFixed(2)) : 0
}

function buildSparklinePoints(asset: LaunchedAssetItem): { floor: number[]; spot: number[] } {
  if (Array.isArray(asset.sparkline) && asset.sparkline.length >= 3) {
    const floor = asset.sparkline
    const mult = 1 + Math.max(0, asset.premiumBps || 0) / 10_000
    const spot = floor.map((v, i) => Number((v * mult * (1 + Math.sin(i * 1.1) * 0.006)).toFixed(6)))
    return { floor, spot }
  }
  const endFloor = Math.max(1, asset.navFloorSol || 1)
  const startFloor = Math.max(1, 1 + (endFloor - 1) * 0.35)
  const endSpot = Math.max(endFloor, asset.spotPriceSol || endFloor)
  const n = 10
  const floor: number[] = []
  const spot: number[] = []
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1)
    const f = startFloor + (endFloor - startFloor) * Math.pow(t, 1.2)
    floor.push(f)
    spot.push(Math.max(f, f + (endSpot - endFloor) * (0.4 + 0.6 * t)))
  }
  return { floor, spot }
}

function FloorSpotSparkline({ asset, idSuffix }: { asset: LaunchedAssetItem; idSuffix: string }) {
  const { floor, spot } = useMemo(() => buildSparklinePoints(asset), [asset])
  const all = [...floor, ...spot]
  const minV = Math.min(...all) * 0.995
  const maxV = Math.max(...all) * 1.005
  const span = Math.max(1e-6, maxV - minV)
  const w = 240
  const h = 62
  const padX = 4
  const padY = 6

  const toCoords = (vals: number[]) =>
    vals
      .map((v, i) => {
        const x = padX + (i / Math.max(1, vals.length - 1)) * (w - padX * 2)
        const y = padY + (1 - (v - minV) / span) * (h - padY * 2)
        return `${x.toFixed(1)},${y.toFixed(1)}`
      })
      .join(' ')

  const floorLine = toCoords(floor)
  const spotLine = toCoords(spot)
  const gradId = `d4Spk-${idSuffix.replace(/[^a-zA-Z0-9]/g, '').slice(0, 10)}`

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="edv-spark-svg" style={{ height: h }} role="img" aria-label={`${asset.symbol} floor curve`}>
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#00ff94" stopOpacity="0.28" />
          <stop offset="100%" stopColor="#00ff94" stopOpacity="0.0" />
        </linearGradient>
      </defs>
      <polygon points={`${padX},${h - padY} ${floorLine} ${w - padX},${h - padY}`} fill={`url(#${gradId})`} />
      <polyline points={spotLine} fill="none" stroke="#ffb800" strokeWidth="1.5" strokeDasharray="3 2.5" opacity="0.88" />
      <polyline points={floorLine} fill="none" stroke="#00ff94" strokeWidth="2.2" />
    </svg>
  )
}

function AssetAvatar({ asset }: { asset: LaunchedAssetItem }) {
  return (
    <TokenAvatar
      src={asset.imageUrl}
      mint={asset.mint}
      symbol={asset.symbol}
      name={asset.name}
      accentColor={getAggroColor(asset.aggroPreset)}
      className="edv-avatar-sm"
    />
  )
}

export function ExploreDiscoveryView(props: ExploreDiscoveryViewProps) {
  const {
    assets,
    loading,
    totalToroRigs,
    totalBurntToroSol,
    totalVol24hUsd,
    solUsd,
    toroNavSol,
    sort,
    kind,
    aggro,
    query,
    walletAddress,
    onSyncFilters,
    onSelectToken,
    onNavigateCreate,
    onOpenSwap,
  } = props

  const [copiedMint, setCopiedMint] = useState<string | null>(null)

  const copyShare = useCallback((mint: string) => {
    const url = buildAbsoluteShareUrl(buildTokenPath(mint), walletAddress)
    navigator.clipboard?.writeText(url).catch(() => {})
    setCopiedMint(mint)
    window.setTimeout(() => setCopiedMint((c) => (c === mint ? null : c)), 1400)
  }, [walletAddress])

  const filteredAssets = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = assets.filter((a) => {
      if (kind === 'lst' && a.kind === 'WRAPPED_SPL_T22') return false
      if (kind === 'wrap' && a.kind !== 'WRAPPED_SPL_T22') return false
      if (aggro !== 'all' && aggroPresetToSlug(a.aggroPreset) !== aggro) return false
      if (q) {
        const hay = `${a.symbol} ${a.name} ${a.mint}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })

    list.sort((a, b) => {
      if (sort === 'tvl') return (b.tvlSol || 0) - (a.tvlSol || 0)
      if (sort === 'burned') return (b.totalToroSolBurned || 0) - (a.totalToroSolBurned || 0)
      if (sort === 'new') return (b.createdSlot || 0) - (a.createdSlot || 0)
      return computeFloorGainPct(b) - computeFloorGainPct(a)
    })
    return list
  }, [assets, kind, aggro, query, sort])

  const topGainPct = toroNavSol > 0 ? (toroNavSol - 1) * 100 : 135.9
  const safeSolUsd = solUsd > 0 ? solUsd : 72.15

  return (
    <section className="d4-explore-shell" aria-label="Explore Up-Only Tokens">
      {/* Compact Leaderboard Hero + Winning Race Bar */}
      <div className="card d4-explore-hero">
        <div className="d4-explore-hero-left" style={{ flex: 1, minWidth: 260 }}>
          <div className="d4-pill-pair">
            <h1 className="d4-title">Leaderboard</h1>
            <span className="d4-stat-chip gold">
              <Crown size={12} /> VICTORY CROWN
            </span>
            {assets.length > 0 && (
              <span className="d4-stat-chip">
                {assets.length} Live On-Chain
              </span>
            )}
          </div>
          <div className="d4-stat-pills">
            <span
              className="d4-stat-chip pos"
              title="Historical Floor Since Inception. New mints enter at today's floor; future floor growth depends strictly on future fee burns + base staking yield."
            >
              <TrendingUp size={13} /> +{topGainPct.toFixed(1)}% Historical Floor
            </span>
            <span className="d4-stat-chip gold">
              <Flame size={13} /> {totalBurntToroSol.toFixed(2)} ELIM
            </span>
            <span className="d4-stat-chip cyan">
              {totalToroRigs} Operator Rigs
            </span>
            {totalVol24hUsd > 0 && (
              <span
                className="d4-stat-chip"
                title="Declared Keeper-Induced Arb Flow + Organic DEX Tape across tracked Orca pools"
              >
                {formatUsd(totalVol24hUsd, 0)} 24h (Arb + Organic)
              </span>
            )}
          </div>
          <div className="muted" style={{ fontSize: 11, marginTop: 4 }}>
            Historical floor since inception shown above. New mints enter at today&apos;s on-chain floor; future growth depends on fee burns + staking yield.
          </div>
          <div className="d4-race-wrap compact" aria-label="toroSOL vs SOL race">
            <div className="d4-race-row">
              <span className="d4-race-lbl gold"><Crown size={11} /> toroSOL</span>
              <div className="d4-race-track">
                <div className="d4-race-fill win" style={{ width: `${Math.min(100, Math.max(20, topGainPct))}%` }} />
              </div>
              <strong className="d4-race-val pos">+{topGainPct.toFixed(1)}%</strong>
            </div>
            <div className="d4-race-row">
              <span className="d4-race-lbl muted">Plain SOL</span>
              <div className="d4-race-track">
                <div className="d4-race-fill sol" style={{ width: '3%' }} />
              </div>
              <strong className="d4-race-val muted">+0.0%</strong>
            </div>
          </div>
        </div>

        <button
          type="button"
          className="cta-primary d4-cta-glow"
          style={{ width: 'auto', paddingInline: 20 }}
          onClick={() => onNavigateCreate({ mode: 'lst', aggro: 'aggro' })}
        >
          <PlusCircle size={16} /> Launch Pad
        </button>
      </div>

      {/* 1 Minimal Filter Pill Bar */}
      <div className="d4-filter-bar">
        <div className="v2-filter-pills">
          {(
            [
              { k: 'all', l: 'All' },
              { k: 'lst', l: 'LST' },
              { k: 'wrap', l: 'Wrap' },
            ] as Array<{ k: ExploreKindFilter; l: string }>
          ).map((f) => (
            <button
              key={f.k}
              type="button"
              className={`v2-filter-pill ${kind === f.k ? 'active' : ''}`}
              onClick={() => onSyncFilters({ kind: f.k })}
            >
              {f.l}
            </button>
          ))}
        </div>

        <div className="v2-filter-pills">
          {(
            [
              { k: 'climb', l: 'Fastest' },
              { k: 'tvl', l: 'Top TVL' },
              { k: 'burned', l: 'Most Burned' },
            ] as Array<{ k: ExploreSortKey; l: string }>
          ).map((s) => (
            <button
              key={s.k}
              type="button"
              className={`v2-filter-pill ${sort === s.k ? 'active' : ''}`}
              onClick={() => onSyncFilters({ sort: s.k })}
            >
              {s.l}
            </button>
          ))}
        </div>

        <div className="v2-search-box">
          <Search size={13} />
          <input
            type="text"
            value={query}
            onChange={(e) => onSyncFilters({ q: e.target.value })}
            placeholder="Search token..."
            aria-label="Search tokens"
          />
        </div>
      </div>

      {/* Clean Visual Sparkline Cards Grid */}
      {loading && filteredAssets.length === 0 ? (
        <div className="card d4-empty-row">Loading live mainnet tokens...</div>
      ) : filteredAssets.length === 0 ? (
        <div className="card d4-empty-row">
          <span>No matching tokens yet.</span>
          <button
            type="button"
            className="copy-mini"
            style={{ marginLeft: 10 }}
            onClick={() => onNavigateCreate({ mode: 'lst', aggro: 'aggro' })}
          >
            Launch First Token
          </button>
        </div>
      ) : (
        <div className="d4-asset-grid">
          {filteredAssets.map((a, idx) => {
            const gainPct = computeFloorGainPct(a)
            const rank = idx + 1
            const depth = a.wrapDepth ?? (a.kind === 'WRAPPED_SPL_T22' ? 1 : 0)
            return (
              <div
                key={a.mint}
                className="card d4-asset-card"
                onClick={() => onSelectToken(a.mint, { action: 'trade' })}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    onSelectToken(a.mint, { action: 'trade' })
                  }
                }}
              >
                <div className="d4-card-head">
                  <div className="d4-card-id">
                    <span className={`d4-rank-pill ${rank === 1 ? 'gold' : ''}`}>
                      {rank === 1 ? <Crown size={11} /> : `#${rank}`}
                    </span>
                    <AssetAvatar asset={a} />
                    <div>
                      <div className="d4-pill-pair" style={{ gap: 5 }}>
                        <strong className="d4-card-sym">{a.symbol}</strong>
                        {depth >= 1 && (
                          <span className="micro-tag cyan">
                            SHIELD x{depth}
                          </span>
                        )}
                      </div>
                      <div className="d4-card-kind">
                        {rank === 1 ? 'VICTORY CROWN · ELIM LEADER' : a.kind === 'WRAPPED_SPL_T22' ? 'SHIELD WRAP' : 'LST'}
                      </div>
                    </div>
                  </div>
                  <span className="d4-floor-badge">+{gainPct.toFixed(1)}% FLOOR</span>
                </div>

                <div className="d4-spark-box">
                  <FloorSpotSparkline asset={a} idSuffix={a.mint} />
                </div>

                <div className="d4-card-metrics">
                  <div>
                    <span>{a.kind === 'WRAPPED_SPL_T22' ? 'VAULT FLOOR' : 'FLOOR'}</span>
                    <strong className="pos">
                      {a.kind === 'WRAPPED_SPL_T22'
                        ? `${a.navFloorSol.toFixed(4)}x`
                        : `${a.navFloorSol.toFixed(4)} SOL`}
                      {a.kind === 'WRAPPED_SPL_T22' &&
                        depth >= 2 &&
                        a.stackedFloorMultiplier &&
                        a.stackedFloorMultiplier > a.navFloorSol + 0.0005 && (
                          <small style={{ display: 'block', fontSize: 10, color: 'var(--cyan)', fontWeight: 700 }}>
                            {a.stackedFloorMultiplier.toFixed(4)}x stacked
                          </small>
                        )}
                      {(a.pendingLiftPct ?? 0) >= 0.01 && (
                        <small style={{ display: 'block', fontSize: 10, color: 'var(--gold)', fontWeight: 600 }}>
                          +{a.pendingLiftPct!.toFixed(2)}% pending
                        </small>
                      )}
                    </strong>
                  </div>
                  <div>
                    <span>TVL</span>
                    <strong>{formatUsd(a.tvlSol * safeSolUsd, 0)}</strong>
                  </div>
                  <div>
                    <span>FEE / ELIM</span>
                    <strong className="gold">
                      {a.totalToroSolBurned.toFixed(2)}
                      <small style={{ display: 'block', fontSize: 10, color: 'var(--muted)', fontWeight: 600 }}>
                        {(a.currentFeeBps / 100).toFixed(a.currentFeeBps % 100 === 0 ? 0 : 2)}%
                        {a.nextEpochFeeBps != null && a.nextEpochFeeBps !== a.currentFeeBps
                          ? ` -> ${(a.nextEpochFeeBps / 100).toFixed(a.nextEpochFeeBps % 100 === 0 ? 0 : 1)}% ep ${a.nextFeeEpoch}`
                          : ' T22'}
                      </small>
                    </strong>
                  </div>
                </div>

                <div className="d4-card-foot" onClick={(e) => e.stopPropagation()}>
                  <div className="d4-pill-pair" style={{ gap: 6 }}>
                    <button
                      type="button"
                      className="copy-mini"
                      onClick={() => copyShare(a.mint)}
                      title="Copy referral link"
                    >
                      {copiedMint === a.mint ? <Check size={11} className="pos" /> : <Share2 size={11} />}
                      {copiedMint === a.mint ? 'Copied' : 'Share'}
                    </button>
                    <button
                      type="button"
                      className="copy-mini"
                      onClick={() => onNavigateCreate({ mode: 'wrap', aggro: 'aggro', underlying: a.mint })}
                      title="Stack PR #694 Shield Wrap"
                    >
                      <Shield size={11} style={{ color: 'var(--cyan)' }} />
                      +1 Shield
                    </button>
                    {onOpenSwap && (
                      <button
                        type="button"
                        className="copy-mini"
                        onClick={() => onOpenSwap(CHAIN.WSOL_MINT, a.mint, '0.05')}
                        title={`Quick swap ${a.symbol} in-place`}
                      >
                        <ArrowRightLeft size={11} style={{ color: 'var(--gold)' }} />
                        Swap
                      </button>
                    )}
                  </div>
                  <button
                    type="button"
                    className="d4-open-btn"
                    onClick={() => onSelectToken(a.mint, { action: 'trade' })}
                  >
                    Drop In <ArrowUpRight size={13} />
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
