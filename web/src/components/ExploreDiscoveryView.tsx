import { byKnownDesc, derive, firstKnown, show } from '../lib/nullable'
import { useMemo } from 'react'
import { PlusCircle, Search } from 'lucide-react'
import { CHAIN, formatUsd } from '../lib/constants'
import { AGGRO_PRESETS } from '../lib/protocolMath'
import { aggroPresetToSlug } from '../lib/router'
import type {
  AggroPresetKey,
  ExploreDiscoveryViewProps,
  ExploreKindFilter,
  ExploreSortKey,
  LaunchedAssetItem,
} from '../lib/types'
import { TokenAvatar } from './TokenAvatar'
import { RoundTripRisk } from './RoundTripRisk'
import { useTokenActivity } from '../hooks/useTokenActivity'
import './ExploreDiscoveryView.css'

function getAggroColor(preset: AggroPresetKey): string {
  return AGGRO_PRESETS[preset]?.accent || '#ffb800'
}

const computeFloorGainPct = (asset: LaunchedAssetItem): number | null =>
  firstKnown(asset.floorGainPct, derive([asset.navFloorSol], (n) => Number(((n - 1) * 100).toFixed(2))))

/** Measured points only. An asset without history has no line. */
function buildSparklinePoints(asset: LaunchedAssetItem): { floor: number[]; spot: number[] } {
  const real = (xs: number[] | undefined) => (Array.isArray(xs) && xs.length >= 2 ? xs : [])
  return { floor: real(asset.sparkline), spot: real(asset.spotSparkline) }
}

function FloorSpotSparkline({ asset, idSuffix }: { asset: LaunchedAssetItem; idSuffix: string }) {
  const { floor, spot } = useMemo(() => buildSparklinePoints(asset), [asset])
  const all = [...floor, ...spot]
  if (all.length === 0) return <div className="d4-spark-none">No history</div>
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
    assets: rawAssets,
    loading,
    solUsd,
    sort,
    kind,
    aggro,
    query,
    onSyncFilters,
    onSelectToken,
    onNavigateCreate,
    onOpenSwap,
  } = props

  const assets = useTokenActivity(rawAssets)
  const showFilterBar = assets.length > 12

  const filteredAssets = useMemo(() => {
    const q = showFilterBar ? query.trim().toLowerCase() : ''
    const list = assets.filter((a) => {
      if (showFilterBar) {
        if (kind === 'lst' && a.kind === 'WRAPPED_SPL_T22') return false
        if (kind === 'wrap' && a.kind !== 'WRAPPED_SPL_T22') return false
        if (aggro !== 'all' && aggroPresetToSlug(a.aggroPreset) !== aggro) return false
        if (q) {
          const hay = `${a.symbol} ${a.name} ${a.mint}`.toLowerCase()
          if (!hay.includes(q)) return false
        }
      }
      return true
    })

    list.sort((a, b) => {
      if (!showFilterBar || sort === 'activity') return byKnownDesc(a.latestActivitySlot, b.latestActivitySlot) || a.mint.localeCompare(b.mint)
      if (sort === 'tvl') return byKnownDesc(a.tvlSol, b.tvlSol)
      if (showFilterBar && sort === 'burned') return (b.totalToroSolBurned || 0) - (a.totalToroSolBurned || 0)
      if (showFilterBar && sort === 'new') return (b.createdSlot || 0) - (a.createdSlot || 0)
      return byKnownDesc(computeFloorGainPct(a), computeFloorGainPct(b))
    })
    return list
  }, [assets, kind, aggro, query, sort, showFilterBar])

  return (
    <section className="d4-explore-shell" aria-label="Tokens">
      {/* Crisp 1-Line Header */}
      <div className="d4-tokens-head">
        <div className="d4-pill-pair">
          <h1 className="d4-title">Tokens</h1>
          {assets.length > 0 && <span className="d4-count-pill">{assets.length}</span>}
        </div>
        <button
          type="button"
          className="cta-primary d4-tokens-launch-btn"
          onClick={() => onNavigateCreate({ mode: 'lst', aggro: 'balanced' })}
        >
          <PlusCircle size={15} /> Launch Token
        </button>
      </div>

      {/* Only show filters/search once there are >12 tokens */}
      {showFilterBar && (
        <div className="d4-filter-bar">
          <div className="v2-filter-pills">
            {(
              [
                { k: 'all', l: 'All' },
                { k: 'lst', l: 'SOL-Backed' },
                { k: 'wrap', l: 'Wrapped' },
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
                { k: 'activity', l: 'Recent Activity' },
                { k: 'climb', l: 'Top Gain' },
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
      )}

      {/* Clean Auto-Fit Token Cards Grid (1 Primary Action Per Card) */}
      {loading && filteredAssets.length === 0 ? (
        <div className="card d4-empty-row">Loading tokens...</div>
      ) : filteredAssets.length === 0 ? (
        <div className="card d4-empty-row">
          <span>No tokens found.</span>
          <button
            type="button"
            className="copy-mini"
            style={{ marginLeft: 10 }}
            onClick={() => onNavigateCreate({ mode: 'lst', aggro: 'balanced' })}
          >
            Launch Token
          </button>
        </div>
      ) : (
        <div className="d4-asset-grid">
          {filteredAssets.map((a) => {
            const gainPct = computeFloorGainPct(a)
            const floorText =
              a.kind === 'WRAPPED_SPL_T22'
                ? show(a.navFloorSol, (n) => `${n.toFixed(2)}x`)
                : show(a.navFloorSol, (n) => `${n.toFixed(2)} SOL`)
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
                    <AssetAvatar asset={a} />
                    <strong className="d4-card-sym">{a.symbol}</strong>
                  </div>
                  <span className="d4-floor-badge">{show(gainPct, (n) => `${n >= 0 ? '+' : ''}${n.toFixed(1)}%`)}</span>
                </div>

                <div className="d4-spark-box">
                  <FloorSpotSparkline asset={a} idSuffix={a.mint} />
                </div>

                <div className="d4-card-activity" title={a.latestActivitySignature ? `Confirmed transaction ${a.latestActivitySignature}` : 'No confirmed activity observed'}>
                  <span>{a.mint.slice(0, 5)}…{a.mint.slice(-4)}</span>
                  <span>{a.latestActivitySlot ? `Last activity · #${a.latestActivitySlot.toLocaleString('en-US')}` : 'Activity unavailable'}</span>
                </div>
                <RoundTripRisk mint={a.mint} amount={0.1} compact disabledReason={a.playableNow === false ? "No executable trade route reported" : undefined} />
                <div className="d4-card-clean-foot">
                  <div className="d4-card-clean-stats">
                    <span>
                      Floor <strong className="pos">{floorText}</strong>
                    </span>
                    <span className="muted">·</span>
                    <span>
                      TVL <strong>{formatUsd(derive([a.tvlSol, solUsd], (t, p) => t * p), 0)}</strong>
                    </span>
                  </div>
                  <button
                    type="button"
                    className="d4-open-btn"
                    onClick={(e) => {
                      e.stopPropagation()
                      if (a.playableNow === false) { onSelectToken(a.mint, { action: 'trade' }); return }
                      if (onOpenSwap) {
                        onOpenSwap(CHAIN.WSOL_MINT, a.mint, '0.1')
                      } else {
                        onSelectToken(a.mint, { action: 'trade' })
                      }
                    }}
                  >
                    {a.playableNow === false ? 'View' : 'Buy'}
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
