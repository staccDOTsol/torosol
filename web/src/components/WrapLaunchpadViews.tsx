import { RoundTripRisk } from './RoundTripRisk'
import { byKnownDesc, derive, finiteOrNull, firstKnown, needsNewLook, show } from '../lib/nullable'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  Check,
  Copy,
  ExternalLink,
  Flame,
  Search,
  Share2,
  Sparkles,
  Wallet,
} from 'lucide-react'
import { CHAIN, shortAddr } from '../lib/constants'
import type { AssetsResponse, ConnectedWallet } from '../lib/types'
import {
  announceWrapEvent,
  fmtBpsPct,
  isDeadProgramSymbol,
  paletteForSymbol,
  symDotText,
  type LaunchpadDish,
  type WrapLiveTapeItem,
  type WrapSubTab,
} from './WrapLaunchpadData'
import { TradingViewWrapChart } from './TradingViewWrapChart'
import { buildCurrentHowShareUrl } from './HowCursorTour'

interface StarterQuickCook {
  symbol: string
  wrapSymbol: string
  mint: string
  tag: string
  colors: readonly [string, string]
}

const QUICK_COOK_STARTERS: readonly StarterQuickCook[] = [
  { symbol: 'jitoSOL', wrapSymbol: 'xJITO', mint: 'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn', tag: 'lst', colors: ['#7AD8B0', '#3FA57A'] },
  { symbol: 'mSOL', wrapSymbol: 'xmSOL', mint: 'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So', tag: 'lst', colors: ['#6CCBFF', '#2E86DE'] },
  { symbol: 'INF', wrapSymbol: 'xINF', mint: '5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm', tag: 'lst', colors: ['#B5A8FF', '#7B6CF6'] },
  { symbol: 'jupSOL', wrapSymbol: 'xJUP', mint: 'jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v', tag: 'lst', colors: ['#9BE870', '#2EB872'] },
  { symbol: 'bSOL', wrapSymbol: 'xbSOL', mint: 'bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1', tag: 'lst', colors: ['#FFD66B', '#F0932B'] },
  { symbol: 'hSOL', wrapSymbol: 'xhSOL', mint: 'he1iusmfkpAdwvxLNGV8Y1iSbj4rUy6yMhEA3fotn9A', tag: 'lst', colors: ['#FF9A8B', '#FF6A88'] },
  { symbol: 'USDC', wrapSymbol: 'xUSDC', mint: CHAIN.USDC_MINT, tag: 'stable', colors: ['#7FB2FF', '#3D7BE0'] },
]

function fmtNum(n: number, decimals: number = 4): string {
  if (!Number.isFinite(n)) return '0'
  return n.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })
}

function fmtCompact(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0'
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`
  return n < 1 ? n.toFixed(4) : n.toFixed(2)
}

export function TokenDot({
  mint,
  sym,
  colors,
  cooked = false,
  small = false,
}: {
  mint?: string
  sym: string
  colors: readonly [string, string]
  cooked?: boolean
  small?: boolean
}) {
  const [imgErr, setImgErr] = useState(false)
  useEffect(() => {
    setImgErr(false)
  }, [mint])

  const iconSrc = mint && mint.length >= 32 ? `/api/token-icon/${encodeURIComponent(mint)}` : null

  return (
    <span
      className={`cc-dot ${cooked ? 'ck' : ''} ${small ? 'sm' : ''} ${iconSrc && !imgErr ? 'has-img' : ''}`}
      style={{ background: `linear-gradient(135deg, ${colors[0]}, ${colors[1]})` }}
    >
      {iconSrc && !imgErr ? (
        <img
          src={iconSrc}
          alt={sym}
          className="cc-dot-img"
          loading="lazy"
          decoding="async"
          onError={() => setImgErr(true)}
        />
      ) : (
        symDotText(sym)
      )}
    </span>
  )
}

/* ========================================================================= */
/* 1. CREAM-CANDY LIVE ACTIVITY TAPE (500ms SSE + Cross-Fleet Pulse)         */
/* ========================================================================= */

export function LiveActivityTape({
  connected,
  ticks,
  slot,
  navSol,
  items,
  onSelectMint,
}: {
  connected: boolean
  ticks: number
  slot: number
  navSol: number | null
  items: WrapLiveTapeItem[]
  onSelectMint: (mint: string) => void
}) {
  const gainPct = derive([navSol], (n) => (n - 1) * 100)
  return (
    <div
      className="cc-tape-bar"
      data-testid="wrap-live-tape"
      data-how-step="discover-tape"
      data-tape-live={connected ? '1' : '0'}
      data-tape-ticks={ticks}
    >
      <div className="cc-wrap cc-tape-inner">
        <div className="cc-tape-track" role="log" aria-live="polite" aria-label="Live wrap launchpad feed">
          <button
            type="button"
            className="cc-tape-pill nav"
            onClick={() => onSelectMint(CHAIN.TORO_MINT)}
          >
            <i className={`cc-live-dot ${connected ? 'on' : ''}`} />
            <span className="cc-tape-tag">🔥 LIVE</span>
            <b>
              toroSOL floor {show(navSol, (n) => n.toFixed(4))} SOL (+{show(gainPct, (n) => n.toFixed(1))}%)
            </b>
            {slot > 0 && <small>live on Solana</small>}
          </button>

          {items.slice(0, 10).map((ev) => (
            <button
              key={ev.id}
              type="button"
              className={`cc-tape-pill ${ev.kind.toLowerCase()} ${ev.isFresh ? 'fresh' : ''}`}
              onClick={() => onSelectMint(ev.mint || CHAIN.TORO_MINT)}
            >
              <span className="cc-tape-tag">
                {ev.kind === 'LAUNCH'
                  ? '🍳 NEW'
                  : ev.kind === 'CRANK'
                    ? '🔥 BURN'
                    : ev.kind === 'UNCOOK'
                      ? 'SOL OUT'
                      : '🍯 TRADE'}
              </span>
              <b>{ev.symbol}</b>
              <small>{ev.detail}</small>
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

/* ========================================================================= */
/* 1b. LIVE ON-CHAIN VAULT BOWL (100% REAL FLOOR STATE, ZERO SIM BUTTONS!)   */
/* ========================================================================= */

export function LiveVaultBowl({
  coinMint = CHAIN.TORO_MINT,
  coinSym = 'SOL',
  wrapSym = 'toroSOL',
  liveFloorSol = null,
  liveTicks = 0,
  compact = false,
  onBuyFlagship,
}: {
  coinMint?: string
  coinSym?: string
  wrapSym?: string
  liveFloorSol?: number | null
  liveTicks?: number
  compact?: boolean
  onBuyFlagship?: () => void
}) {
  const floorGainPct = derive([liveFloorSol], (n) => (n - 1) * 100)
  const totalTickets = 10
  // Exact visual ticket proportion derived from real on-chain backing ratio (10 / liveFloorSol)
  const aliveTickets = derive([liveFloorSol], (n) => Math.max(2, Math.min(totalTickets, Math.round(totalTickets / n)))) ?? totalTickets
  const [pulseSpark, setPulseSpark] = useState(false)

  useEffect(() => {
    if (liveTicks <= 0) return undefined
    setPulseSpark(true)
    const id = window.setTimeout(() => setPulseSpark(false), 650)
    return () => window.clearTimeout(id)
  }, [liveTicks])

  return (
    <div
      className={`cc-card cc-toy-card ${compact ? 'compact' : ''}`}
      data-testid="live-vault-bowl"
      data-how-step="discover-bowl"
    >
      <div className="cc-toy-top">
        <span className="cc-label">locked vault · live on Solana</span>
        <span className="cc-up-pill" data-testid="bowl-floor-pill">
          ▲ {show(floorGainPct, (n) => `${n >= 0 ? '+' : ''}${n.toFixed(1)}%`)} floor
        </span>
      </div>

      <div className="cc-toy-stage">
        <div className="cc-toy-tickets" aria-label={`${aliveTickets} of ${totalTickets} supply tickets remaining`}>
          {Array.from({ length: totalTickets }, (_, i) => {
            const isBurned = i >= aliveTickets
            const isActiveEdge = i === aliveTickets && pulseSpark
            return (
              <span
                key={i}
                className={`cc-toy-tk ${isBurned ? 'burned' : ''} ${isActiveEdge ? 'spark' : ''}`}
              >
                {isActiveEdge ? '🔥' : ''}
              </span>
            )
          })}
        </div>

        <div className="cc-toy-bowl-wrap">
          <div className="cc-toy-coins">
            {Array.from({ length: 10 }, (_, i) => (
              <span key={i} className="cc-toy-coin">
                <img
                  src={`/api/token-icon/${encodeURIComponent(coinMint)}`}
                  alt={coinSym}
                  className="cc-dot-img"
                  loading="lazy"
                />
              </span>
            ))}
          </div>
          <div className="cc-toy-bowl" />
        </div>
      </div>

      <div className="cc-toy-meter">
        <span className="cc-mono">
          1 {wrapSym} = <b data-testid="bowl-live-ratio">{show(liveFloorSol, (n) => n.toFixed(4))}</b> {coinSym}
        </span>
        <small>burned supply lifts floor</small>
      </div>

      <div className="cc-toy-foot">
        <span className="cc-toy-cap">same pot. fewer tickets. worth more.</span>
        {onBuyFlagship && (
          <button
            type="button"
            className="cc-btn p sm cc-toy-sim-btn"
            onClick={onBuyFlagship}
            data-testid="bowl-buy-cta"
          >
            buy toroSOL · 0.25 SOL -&gt;
          </button>
        )}
      </div>
    </div>
  )
}

/* ========================================================================= */
/* 2. 4-BOX CREAM-CANDY STATS STRIP (.cc-strip)                              */
/* ========================================================================= */

export function LaunchpadStatsStrip({
  dishes,
  navSol,
}: {
  dishes: LaunchpadDish[]
  navSol: number | null
}) {
  const wrapsCount = dishes.length
  const rawCount = useMemo(() => new Set(dishes.map((d) => d.underlyingMint)).size, [dishes])
  const bestBoost = useMemo(
    () => {
      const known = [derive([navSol], (n) => (n - 1) * 100), ...dishes.map((d) => d.boostPct)].filter((v) => v !== null && v !== undefined)
      return known.length > 0 ? Math.max(...known) : null
    },
    [dishes, navSol],
  )

  return (
    <div className="cc-card cc-strip" data-testid="launchpad-stats-strip">
      <div>
        <div className="cc-label">🍳 live wraps</div>
        <div className="cc-v">{wrapsCount}</div>
      </div>
      <div>
        <div className="cc-label">🍯 raw coins in pots</div>
        <div className="cc-v">{rawCount}</div>
      </div>
      <div>
        <div className="cc-label">📈 best floor slice</div>
        <div className="cc-v" style={{ color: 'var(--cc-good)' }}>
          {show(bestBoost, (b) => `${b >= 0 ? '+' : ''}${b.toFixed(1)}%`)}
        </div>
      </div>
    </div>
  )
}

/* ========================================================================= */
/* 3. DISH CARD (.cc-dish)                                                   */
/* ========================================================================= */

function MiniFloorSparkline({ pts }: { pts: number[] }) {
  const clean = pts.filter((v) => Number.isFinite(v) && v > 0)
  if (clean.length < 2) return null
  const arr = clean
  const lo = Math.min(...arr)
  const hi = Math.max(lo + 0.02, ...arr)
  const W = 92
  const H = 26
  const coords = arr
    .map((v, i) => {
      const x = (i / Math.max(1, arr.length - 1)) * (W - 4) + 2
      const y = H - 3 - ((v - lo) / (hi - lo)) * (H - 6)
      return `${x.toFixed(1)},${y.toFixed(1)}`
    })
    .join(' ')
  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="cc-mini-spark" aria-hidden="true">
      <polyline points={coords} fill="none" stroke="#2D8A66" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export function DishCard({
  dish,
  onOpenCoin,
  howAnchor,
}: {
  dish: LaunchpadDish
  onOpenCoin: (mint: string) => void
  howAnchor?: string
}) {
  return (
    <div
      role="button"
      tabIndex={0}
      className={`cc-card cc-dish ${dish.isNewStreamed ? 'fresh' : ''}`}
      onClick={() => onOpenCoin(dish.mint)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onOpenCoin(dish.mint)
        }
      }}
      data-testid={`dish-card-${dish.wrappedSymbol}`}
      {...(howAnchor ? { 'data-how-step': howAnchor } : {})}
    >
      <div className="cc-dish-top">
        <TokenDot mint={dish.mint} sym={dish.rawSymbol} colors={dish.colors} cooked />
        <div className="cc-dish-meta">
          <div className="cc-dish-nm">
            <span>{dish.isFlagship ? 'toroSOL' : dish.wrappedSymbol}</span>
            {dish.isNewStreamed && <em className="cc-new-dot">NEW</em>}
          </div>
          <div className="cc-dish-sub">
            {dish.name}
          </div>
        </div>
        <span className="cc-up">+{show(dish.boostPct, (n) => n.toFixed(1))}%</span>
      </div>

      <div className="cc-dish-mid-row">
        <div>
          <div className="cc-dish-big">{show(dish.backing, fmtNum)}</div>
          <div className="cc-dish-unit">
            {dish.rawSymbol} floor
          </div>
        </div>
        <MiniFloorSparkline pts={dish.sparkline} />
      </div>

      <div className="cc-dish-sub" title={dish.latestActivitySignature ? `Confirmed transaction ${dish.latestActivitySignature}` : 'No confirmed activity observed'}>
        {dish.latestActivitySlot ? `Last activity · #${dish.latestActivitySlot.toLocaleString('en-US')}` : 'Activity unavailable'}
      </div>
      <RoundTripRisk mint={dish.mint} amount={0.25} compact disabledReason={!dish.isLiveExecutable ? 'No executable trade route reported' : undefined} />
      <div className="cc-dish-foot">
        <span className="cc-fees">
          🔥 {fmtBpsPct(dish.transferFeeBps)} burn tax · {fmtBpsPct(dish.cookFeeBps)} in / {fmtBpsPct(dish.uncookFeeBps)} out
        </span>
        <button
          type="button"
          className="cc-btn p sm cc-dish-buy"
          onClick={(e) => {
            e.stopPropagation()
            onOpenCoin(dish.mint)
          }}
        >
          {dish.isLiveExecutable ? "Buy · 0.25 SOL" : "View · unavailable"}
        </button>
      </div>
    </div>
  )
}

/* ========================================================================= */
/* 4. DISCOVER / EXPLORE DEFAULT LANDING (/wrap & /wrap/explore)             */
/* ========================================================================= */

type ExploreFilterKey = 'all' | 'trending' | 'burn' | 'new'

export function ExploreMenuView({
  dishes,
  loading = false,
  catalogAvailable = true,
  navSol,
  liveTicks = 0,
  initialTab = 'all',
  initialQuery = '',
  onOpenCoin,
  onQuickCookUnderlying,
  onGoLaunch,
}: {
  dishes: LaunchpadDish[]
  loading?: boolean
  catalogAvailable?: boolean
  navSol: number | null
  liveTicks?: number
  initialTab?: ExploreFilterKey
  initialQuery?: string
  onOpenCoin: (mint: string, opts?: { side?: 'cook' | 'uncook' | 'crank'; amount?: string }) => void
  onQuickCookUnderlying: (mint: string) => void
  onGoLaunch: () => void
}) {
  const [query, setQuery] = useState(initialQuery)
  const [filter, setFilter] = useState<ExploreFilterKey>(initialTab)
  const [pastedMintInfo, setPastedMintInfo] = useState<{
    mint: string
    symbol: string
    name: string
    iconUrl: string
    wrappable: boolean
  } | null>(null)
  const [pastedBusy, setPastedBusy] = useState(false)

  // Keep Discover ?tab=&q= cleanly URL-synced for instant deep linking (#1084)
  useEffect(() => {
    if (typeof window === 'undefined') return
    if (window.location.pathname.startsWith('/wrap/how')) return
    const u = new URL(window.location.href)
    if (filter !== 'all') u.searchParams.set('tab', filter)
    else u.searchParams.delete('tab')
    if (query.trim()) u.searchParams.set('q', query.trim())
    else u.searchParams.delete('q')
    const next = u.pathname + (u.searchParams.toString() ? `?${u.searchParams.toString()}` : '')
    if (window.location.pathname + window.location.search !== next) {
      window.history.replaceState(null, '', next)
    }
  }, [filter, query])

  // Live DAS + on-chain lookup if user pastes ANY unlaunched Solana CA right in the Discover search bar!
  useEffect(() => {
    const q = query.trim()
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(q)) {
      setPastedMintInfo(null)
      setPastedBusy(false)
      return undefined
    }
    const alreadyLaunched = dishes.some((d) => d.mint === q || d.underlyingMint === q)
    if (alreadyLaunched) {
      setPastedMintInfo(null)
      setPastedBusy(false)
      return undefined
    }
    const ctrl = new AbortController()
    setPastedBusy(true)
    const t = window.setTimeout(async () => {
      try {
        const res = await fetch(`/api/mint-info?mint=${encodeURIComponent(q)}`, { signal: ctrl.signal })
        const json = (await res.json()) as any
        if (ctrl.signal.aborted) return
        if (json?.ok && json.found) {
          setPastedMintInfo({
            mint: json.mint || q,
            symbol: String(json.symbol || q.slice(0, 4).toUpperCase()),
            name: String(json.name || json.symbol || q.slice(0, 6)),
            iconUrl: String(json.iconUrl || `/api/token-icon/${q}`),
            wrappable: json.wrappable !== false,
          })
        } else {
          setPastedMintInfo(null)
        }
      } catch {
        if (!ctrl.signal.aborted) setPastedMintInfo(null)
      } finally {
        if (!ctrl.signal.aborted) setPastedBusy(false)
      }
    }, 180)
    return () => {
      window.clearTimeout(t)
      ctrl.abort()
    }
  }, [query, dishes])

  const filteredDishes = useMemo(() => {
    const q = query.trim().toLowerCase()
    let list = dishes.filter((d) => {
      if (!q) return true
      return (
        d.wrappedSymbol.toLowerCase().includes(q) ||
        d.rawSymbol.toLowerCase().includes(q) ||
        d.name.toLowerCase().includes(q) ||
        d.mint.toLowerCase().includes(q) ||
        d.underlyingMint.toLowerCase().includes(q)
      )
    })

    const isLiveNewWrap = (d: LaunchpadDish) => d.isLiveExecutable && !d.isFlagship
    list = [...list].sort((a, b) => {
      if (filter === 'new') {
        // Put genuinely newest LIVE Fwd8W2RJ & 62sN5ruW launches FIRST at Row 1, ABOVE old archived 62c8kgj1 coins!
        const liveDiff = (isLiveNewWrap(b) ? 1 : 0) - (isLiveNewWrap(a) ? 1 : 0)
        if (liveDiff !== 0) return liveDiff
        const freshDiff = (b.isNewStreamed ? 1 : 0) - (a.isNewStreamed ? 1 : 0)
        if (freshDiff !== 0) return freshDiff
        const slotDiff = b.createdSlot - a.createdSlot
        if (slotDiff !== 0) return slotDiff
        return byKnownDesc(a.transferFeeBps, b.transferFeeBps) || byKnownDesc(a.boostPct, b.boostPct)
      }
      if (filter === 'burn') {
        return byKnownDesc(a.transferFeeBps, b.transferFeeBps) || (b.isLiveExecutable ? 1 : 0) - (a.isLiveExecutable ? 1 : 0) || byKnownDesc(a.boostPct, b.boostPct)
      }
      if (filter === 'trending') {
        return (b.isLiveExecutable ? 1 : 0) - (a.isLiveExecutable ? 1 : 0) || byKnownDesc(a.tvlSol, b.tvlSol) || byKnownDesc(a.boostPct, b.boostPct)
      }
      // Identical to canonical Tokens: confirmed account activity first, never gain/flagship priority.
      return byKnownDesc(a.latestActivitySlot, b.latestActivitySlot) || a.mint.localeCompare(b.mint)
    })
    return list
  }, [dishes, query, filter])

  const launchedUnderlyings = useMemo(() => new Set(dishes.map((d) => d.underlyingMint)), [dishes])
  const unlaunchedStarters = useMemo(
    () => QUICK_COOK_STARTERS.filter((s) => !launchedUnderlyings.has(s.mint)),
    [launchedUnderlyings],
  )

  return (
    <section className="cc-wrap cc-section" data-testid="wrap-explore-view">
      {/* COMPACT LOVE-AT-FIRST-SIGHT HERO STRIP + INTERACTIVE MINT-BOWL TOY */}
      <div className="cc-discover-hero" data-testid="discover-hero">
        <div className="cc-discover-hero-left">
          <span className="cc-chip">
            <i />
            <span>on Solana mainnet · vault-backed design</span>
          </span>
          <h1 className="cc-display cc-discover-h1">
            Up-only <i>Solana</i> coins.
          </h1>
          <p className="cc-discover-lead">
            Explore vault-backed tokens and their actual on-chain activity. Backing per token is distinct from market price.
          </p>
          <div className="cc-trust-pills">
            <span>vault-backed design</span>
            <span>configured trade burn</span>
            <span>redemption subject to route availability</span>
          </div>
          <div className="cc-discover-ctas">
            <button
              type="button"
              className="cc-btn p"
              onClick={() => {
                if (pastedMintInfo?.mint) {
                  onQuickCookUnderlying(pastedMintInfo.mint)
                } else {
                  onGoLaunch()
                }
              }}
              data-testid="hero-launch-cta"
              data-how-step="discover-launch-cta"
            >
              <Sparkles size={15} />
              <span>{pastedMintInfo ? `+ launch x${pastedMintInfo.symbol.slice(0, 6).toUpperCase()}` : '+ launch a coin'}</span>
            </button>
            <button
              type="button"
              className="cc-btn s sm"
              onClick={() => onOpenCoin(CHAIN.TORO_MINT, { side: 'cook', amount: '0.25' })}
            >
              buy toroSOL · +{show(navSol, (n) => ((n - 1) * 100).toFixed(0))}%
            </button>
          </div>
        </div>

        <LiveVaultBowl
          coinMint={CHAIN.TORO_MINT}
          coinSym="SOL"
          wrapSym="toroSOL"
          liveFloorSol={navSol}
          liveTicks={liveTicks}
          compact
          onBuyFlagship={() => onOpenCoin(CHAIN.TORO_MINT, { side: 'cook', amount: '0.25' })}
        />
      </div>

      {/* LIVE COIN LAUNCHPAD BOARD */}
      <div className="cc-explore-controls" style={{ marginTop: 26 }}>
        <div className="cc-discover-bar">
          <div className="cc-filter-pills" role="group" aria-label="Filter coins">
            {(
              [
                ['all', 'Recent Activity'],
                ['trending', 'Top TVL'],
                ['burn', 'Highest Burn Tax'],
                ['new', 'Newest Launches'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={`cc-pill ${filter === key ? 'on' : ''}`}
                onClick={() => setFilter(key)}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="cc-paste-box cc-search-box" data-how-step="discover-search">
            <Search size={14} className="cc-paste-ico" />
            <input
              type="text"
              className="cc-paste-in"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="search coins or paste any Solana CA..."
              aria-label="Search coins or paste any Solana CA"
              data-testid="discover-search-input"
            />
            {pastedBusy && <span className="cc-badge lilac">scanning...</span>}
            {query && (
              <button type="button" className="cc-pill" onClick={() => setQuery('')}>
                clear
              </button>
            )}
          </div>
        </div>
      </div>

      {/* INSTANT SPOTLIGHT CARD WHEN PASTING ANY UNLAUNCHED SOLANA CA (e.g. BONK) */}
      {pastedMintInfo && (
        <div className="cc-card cc-spotlight" data-testid="unlaunched-ca-spotlight">
          <div className="cc-dish-top">
            <span className="cc-dot ck has-img">
              <img src={pastedMintInfo.iconUrl} alt={pastedMintInfo.symbol} className="cc-dot-img" />
            </span>
            <div className="cc-dish-meta">
              <div className="cc-dish-nm">
                <span>
                  No up-only wrapper for {pastedMintInfo.name} ({pastedMintInfo.symbol}) yet
                </span>
              </div>
              <div className="cc-dish-sub">
                Be first to lock the vault and turn every {pastedMintInfo.symbol} trade into permanent supply burns.
              </div>
            </div>
          </div>
          <button
            type="button"
            className="cc-btn p"
            onClick={() => onQuickCookUnderlying(pastedMintInfo.mint)}
          >
            <Sparkles size={14} />
            <span>Launch x{pastedMintInfo.symbol.slice(0, 6).toUpperCase()} in 1 click -&gt;</span>
          </button>
        </div>
      )}

      {/* Complete real catalog, including explicitly read-only assets. */}
      <div className="cc-sh" style={{ marginTop: 18 }}><div><h2 className="cc-display cc-h2">Tokens ({dishes.length})</h2><div className="cc-label">{loading ? 'Loading complete catalog…' : !catalogAvailable ? 'Catalog unavailable · partial on-chain view' : 'Mainnet catalog · confirmed activity order by default'}</div></div></div>
      <div className="cc-menu">
        {filteredDishes.map((dish, idx) => (
          <DishCard
            key={dish.mint}
            dish={dish}
            howAnchor={idx === 0 ? 'discover-card' : undefined}
            onOpenCoin={(m) => onOpenCoin(m, { side: 'cook', amount: '0.25' })}
          />
        ))}
        {!loading && filteredDishes.length === 0 && !pastedMintInfo && (
          <div className="cc-card cc-empty" style={{ gridColumn: '1 / -1' }}>
            <div style={{ font: '600 24px var(--cc-display)' }}>no live coin matches "{query}"</div>
            <button type="button" className="cc-btn p sm" onClick={onGoLaunch}>
              + launch it yourself -&gt;
            </button>
          </div>
        )}
      </div>

      {/* UNCLAIMED POPULAR COINS TO LAUNCH IN 1 CLICK */}
      {unlaunchedStarters.length > 0 && (
        <div style={{ marginTop: 32 }}>
          <div className="cc-sh">
            <div>
              <div className="cc-label">unclaimed coins · launch in 1 click</div>
              <h3 className="cc-display" style={{ fontSize: 'clamp(24px, 3.2vw, 34px)', margin: '4px 0 0' }}>
                be the first to make these <i>up-only</i>.
              </h3>
            </div>
          </div>
          <div className="cc-starter-grid">
            {unlaunchedStarters.map((s) => (
              <button
                key={s.mint}
                type="button"
                className="cc-card cc-starter-card"
                onClick={() => onQuickCookUnderlying(s.mint)}
              >
                <div className="cc-dish-top">
                  <TokenDot mint={s.mint} sym={s.symbol} colors={s.colors} />
                  <div className="cc-dish-meta">
                    <div className="cc-dish-nm">
                      <span>{s.wrapSymbol}</span>
                    </div>
                    <div className="cc-dish-sub">
                      wrap {s.symbol}
                    </div>
                  </div>
                </div>
                <span className="cc-pill on">launch -&gt;</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  )
}

/* ========================================================================= */
/* 5. COIN DETAIL & LIVE COOK/UNCOOK/CRANK VIEW (/wrap/coin/<mint>)          */
/* ========================================================================= */

export function CoinDetailView({
  dish,
  slot,
  initialSide = 'cook',
  initialAmount,
  initialOut = 'sol',
  walletConnected,
  walletAddress,
  onBackExplore,
  onOpenKitchens,
  onQuickCookUnderlying,
  onOpenConnectWallet,
  onRequestWalletAction,
  onSignAndBroadcast,
  onSignAndBroadcastBatch,
  onRefreshBalances,
  onCopyToast,
  onTapePush,
}: {
  dish: LaunchpadDish
  slot: number
  initialSide?: 'cook' | 'uncook' | 'crank'
  initialAmount?: string
  initialOut?: 'sol' | 'raw'
  walletConnected: boolean
  walletAddress: string | null
  onBackExplore: () => void
  onOpenKitchens: (filterMint?: string) => void
  onQuickCookUnderlying: (mint: string) => void
  onOpenConnectWallet: () => void
  onRequestWalletAction?: (cb: (w: ConnectedWallet) => void) => void
  onSignAndBroadcast?: (unsignedTxBase64: string, walletOverride?: ConnectedWallet) => Promise<string>
  onSignAndBroadcastBatch?: (
    unsignedTxsBase64: string[],
    walletOverride?: ConnectedWallet,
    onProgress?: (label: string) => void,
  ) => Promise<string[]>
  onRefreshBalances?: () => Promise<void> | void
  onCopyToast: (text: string, msg?: string) => void
  onTapePush: (item: WrapLiveTapeItem) => void
}) {
  const [side, setSide] = useState<'cook' | 'uncook' | 'crank'>(initialSide)
  const isUnderlyingSol = dish.isFlagship || dish.underlyingMint === CHAIN.WSOL_MINT
  const [payWithSol, setPayWithSol] = useState<boolean>(true) // Default = SOL IN (#1065)
  const [outputMode, setOutputMode] = useState<'sol' | 'raw'>(initialOut) // Default = SOL OUT (#1065)
  const [amtStr, setAmtStr] = useState(initialAmount || '0.25')
  const [walletBals, setWalletBals] = useState<{
    sol: number
    raw: number
    wrapped: number
  } | null>(null)
  const [pendingMaxFill, setPendingMaxFill] = useState(false)
  const [liveQuote, setLiveQuote] = useState<{
    netOut: number | null
    feeAmount: number | null
    feeBps: number | null
    backing: number | null
    outSymbol?: string
    playableNow: boolean
    readOnly?: boolean
    reason?: string
    pendingWithheld?: number
    floorLiftBps?: number
    fundingPlan?: {
      state: 'full-balance' | 'partial-topup' | 'sol-in'
      badge: string
      routeSummary: string
      usedHeldRawUi: number
      shortfallRawUi: number
      solNeededUi: number
    } | null
  } | null>(null)
  const [busy, setBusy] = useState(false)
  const [statusMsg, setStatusMsg] = useState<string | null>(null)
  const [errMsg, setErrMsg] = useState<string | null>(null)
  const [txSig, setTxSig] = useState<string | null>(null)

  // Batch fetch live SOL + underlying + wrapped wallet balances (#1065 + #1083)
  useEffect(() => {
    if (!walletConnected || !walletAddress) {
      setWalletBals(null)
      return undefined
    }
    const ctrl = new AbortController()
    const mintsCsv = Array.from(new Set([dish.underlyingMint, dish.mint, CHAIN.TORO_MINT])).join(',')
    fetch(`/api/wallet-balance?owner=${encodeURIComponent(walletAddress)}&mints=${encodeURIComponent(mintsCsv)}`, {
      signal: ctrl.signal,
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((json: any) => {
        if (ctrl.signal.aborted || !json) return
        const sol = Number(json.solBalance ?? 0)
        const raw =
          dish.underlyingMint === CHAIN.WSOL_MINT
            ? sol
            : Number(json.balances?.[dish.underlyingMint]?.ui ?? 0)
        const wrapped = Number(json.balances?.[dish.mint]?.ui ?? (dish.isFlagship ? json.toroBalance ?? 0 : 0))
        setWalletBals({ sol, raw, wrapped })
      })
      .catch(() => {})
    return () => ctrl.abort()
  }, [walletConnected, walletAddress, dish.mint, dish.underlyingMint, dish.isFlagship])

  // Keep Coin Detail ?side=&amount=&out= URL-synced (#1084)
  useEffect(() => {
    if (typeof window === 'undefined') return
    if (!window.location.pathname.startsWith('/wrap/coin/')) return
    const u = new URL(window.location.href)
    if (side === 'uncook') u.searchParams.set('side', 'sell')
    else if (side === 'crank') u.searchParams.set('side', 'crank')
    else u.searchParams.delete('side')
    if (amtStr.trim()) u.searchParams.set('amount', amtStr.trim())
    else u.searchParams.delete('amount')
    if (outputMode === 'raw') u.searchParams.set('out', 'raw')
    else u.searchParams.delete('out')
    const next = u.pathname + (u.searchParams.toString() ? `?${u.searchParams.toString()}` : '')
    if (window.location.pathname + window.location.search !== next) {
      window.history.replaceState(null, '', next)
    }
  }, [side, amtStr, outputMode])

  const amtNum = useMemo(() => {
    const v = parseFloat(amtStr.replace(/,/g, ''))
    return Number.isFinite(v) && v > 0 ? v : 0
  }, [amtStr])

  const computeMaxValue = useCallback((): number => {
    if (!walletBals) return 0
    if (side === 'uncook') {
      return Math.max(0, walletBals.wrapped)
    }
    if (isUnderlyingSol || payWithSol) {
      // Reserve 0.01 SOL gas/rent buffer so user never bricks tx (#1083)
      return Math.max(0, Number((walletBals.sol - 0.01).toFixed(6)))
    }
    return Math.max(0, walletBals.raw)
  }, [walletBals, side, isUnderlyingSol, payWithSol])

  // Auto-fill max right after user connects wallet from tapping `max` (#1083)
  useEffect(() => {
    if (!pendingMaxFill || !walletBals) return
    const m = computeMaxValue()
    if (m > 0) setAmtStr(m >= 1 ? m.toFixed(4).replace(/\.?0+$/, '') : m.toFixed(6).replace(/\.?0+$/, ''))
    setPendingMaxFill(false)
  }, [pendingMaxFill, walletBals, computeMaxValue])

  const handleMaxClick = () => {
    if (!walletConnected || !walletAddress) {
      setPendingMaxFill(true)
      onOpenConnectWallet()
      return
    }
    const m = computeMaxValue()
    if (m <= 0) {
      setErrMsg(
        side === 'uncook'
          ? `0 ${dish.wrappedSymbol} in connected wallet`
          : isUnderlyingSol || payWithSol
            ? 'Keep at least 0.01 SOL for Solana network fees'
            : `0 ${dish.rawSymbol} held (switch to SOL IN to buy with SOL)`,
      )
      return
    }
    setErrMsg(null)
    setAmtStr(m >= 1 ? m.toFixed(4).replace(/\.?0+$/, '') : m.toFixed(6).replace(/\.?0+$/, ''))
  }

  // Instant 0ms local estimate while debounced on-chain quote refreshes
  const instantEstimate = useMemo(() => {
    if (side === 'cook') {
      const gross = derive([dish.backing], (b) => amtNum / b)
      const fee = derive([gross, dish.cookFeeBps], (g, f) => (g * f) / 10_000)
      return { netOut: derive([gross, fee], (g, f) => Math.max(0, g - f)), feeAmount: fee, feeBps: dish.cookFeeBps }
    }
    const gross = derive([dish.backing], (b) => amtNum * b)
    const fee = derive([gross, dish.uncookFeeBps], (g, f) => (g * f) / 10_000)
    return { netOut: derive([gross, fee], (g, f) => Math.max(0, g - f)), feeAmount: fee, feeBps: dish.uncookFeeBps }
  }, [side, amtNum, dish])

  const toLiveQuote = (json: any) => ({
    netOut: amtNum > 0 ? finiteOrNull(json.quote.netOut ?? instantEstimate.netOut) : instantEstimate.netOut,
    feeAmount: amtNum > 0 ? finiteOrNull(json.quote.feeAmount ?? instantEstimate.feeAmount) : instantEstimate.feeAmount,
    feeBps: firstKnown(json.quote.feeBps, instantEstimate.feeBps),
    backing: finiteOrNull(json.quote.backing ?? dish.backing),
    outSymbol: typeof json.quote.outSymbol === 'string' ? json.quote.outSymbol : undefined,
    playableNow: Boolean(json.playableNow),
    readOnly: Boolean(json.readOnly),
    reason: typeof json.reason === 'string' ? json.reason : undefined,
    pendingWithheld: Number(json.quote.pendingWithheldToro ?? json.quote.totalPendingUi ?? 0),
    floorLiftBps: Number(json.quote.floorLiftBpsIfBurned ?? json.quote.floorLiftBps ?? 0),
    fundingPlan: json.fundingPlan ?? json.quote.fundingPlan ?? null,
  })

  useEffect(() => {
    const ctrl = new AbortController()
    const t = window.setTimeout(async () => {
      try {
        const res = await fetch('/api/prepare-wrap-trade', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ctrl.signal,
          body: JSON.stringify({
            action: side,
            mint: dish.mint,
            payer: walletAddress || undefined,
            amount: amtNum > 0 ? amtNum : 0.25,
            solInAmount: side === 'cook' && (isUnderlyingSol || payWithSol) ? (amtNum > 0 ? amtNum : 0.25) : undefined,
            fundingMode: side === 'cook' ? (isUnderlyingSol || payWithSol ? 'sol' : 'auto') : undefined,
            outputMode: side === 'uncook' ? outputMode : undefined,
            quoteOnly: true,
          }),
        })
        const json = (await res.json()) as any
        if (ctrl.signal.aborted) return
        if (json?.quote) {
          setLiveQuote(toLiveQuote(json))
        }
      } catch {}
    }, 180)
    return () => {
      window.clearTimeout(t)
      ctrl.abort()
    }
  }, [dish.mint, side, amtNum, payWithSol, outputMode, walletAddress, isUnderlyingSol])

  const shownOut = liveQuote?.netOut ?? instantEstimate.netOut
  const shownFee = liveQuote?.feeAmount ?? instantEstimate.feeAmount
  const shownFeeBps = liveQuote?.feeBps ?? instantEstimate.feeBps
  const isArchivedReadOnly = Boolean(liveQuote?.readOnly) || !dish.isLiveExecutable

  const executeTradeWithWallet = async (addr: string, walletOverride?: ConnectedWallet) => {
    if (side !== 'crank' && !(amtNum > 0)) {
      setErrMsg('Enter an amount above 0.')
      return
    }
    setBusy(true)
    setErrMsg(null)
    setTxSig(null)
    setStatusMsg(`building live ${side === 'cook' ? 'buy' : side === 'uncook' ? 'sell' : 'crank'} tx...`)
    try {
      const res = await fetch('/api/prepare-wrap-trade', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: side,
          mint: dish.mint,
          payer: addr,
          amount: amtNum,
          solInAmount: side === 'cook' && (isUnderlyingSol || payWithSol) ? amtNum : undefined,
          fundingMode: side === 'cook' ? (isUnderlyingSol || payWithSol ? 'sol' : 'auto') : undefined,
          outputMode: side === 'uncook' ? outputMode : undefined,
          slippageBps: 200,
        }),
      })
      const json = (await res.json()) as any
      if (!res.ok || !json?.ok) {
        throw new Error(json?.error || `Failed to prepare ${side} transaction`)
      }
      if (json.readOnly || (!json.unsignedTxBase64 && !json.walletTransactions?.length)) {
        throw new Error(json.reason || 'This vault is read-only; launch a fresh wrapper on /wrap/launch.')
      }
      const freshOut = finiteOrNull(json.quote?.netOut)
      if (side !== 'crank' && needsNewLook(shownOut, freshOut, 200)) {
        if (freshOut !== null) setLiveQuote(toLiveQuote(json))
        throw new Error(freshOut === null ? 'No live quote, so nothing was sent for signing. Try again shortly.' : `The price or fee changed. You now receive ${freshOut}. Check it and try again.`)
      }
      const steps: Array<{ step: number; totalSteps: number; label: string; unsignedTxBase64: string }> =
        Array.isArray(json.walletTransactions) && json.walletTransactions.length > 0
          ? json.walletTransactions
          : [{ step: 1, totalSteps: 1, label: side, unsignedTxBase64: json.unsignedTxBase64 }]
      const rawTxs = steps.map((s) => s.unsignedTxBase64)
      let sigs: string[]
      if (onSignAndBroadcastBatch) {
        setStatusMsg(
          json.composedVia
            ? 'approve 1 atomic tx (ETZVHjJs) in your wallet...'
            : 'approve once in your wallet...',
        )
        sigs = await onSignAndBroadcastBatch(rawTxs, walletOverride, (msg) => setStatusMsg(msg))
      } else {
        if (!onSignAndBroadcast) throw new Error('Wallet signer unavailable')
        if (rawTxs.length > 1) throw new Error('Single-approval batch signer unavailable')
        setStatusMsg('approve once in your wallet...')
        sigs = [await onSignAndBroadcast(rawTxs[0]!, walletOverride)]
      }
      const sig = sigs[sigs.length - 1] || ''
      setTxSig(sig)
      setStatusMsg(`confirmed on Solana mainnet!`)
      const kind = side === 'cook' ? 'COOK' : side === 'uncook' ? 'UNCOOK' : 'CRANK'
      onTapePush({
        id: `local-${sig.slice(0, 10)}-${Date.now()}`,
        tsMs: Date.now(),
        kind,
        symbol: dish.wrappedSymbol,
        mint: dish.mint,
        detail: `${side === 'cook' ? 'bought' : side === 'uncook' ? 'sold' : 'cranked'} ${amtNum} ${side === 'cook' ? (payWithSol ? 'SOL' : dish.rawSymbol) : dish.wrappedSymbol}`,
        badge: kind === 'CRANK' ? 'BURN' : kind,
        txSig: sig,
        isFresh: true,
      })
      void announceWrapEvent({
        kind,
        wrapVault: json.wrapVault,
        wrappedMint: dish.mint,
        unwrappedMint: dish.underlyingMint,
        symbol: dish.wrappedSymbol,
        name: dish.name,
        actor: addr,
        txSig: sig,
        amountIn: amtNum,
        amountOut: finiteOrNull(json.quote?.netOut ?? shownOut) ?? undefined,
        backing: dish.backing ?? undefined,
      })
      void onRefreshBalances?.()
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : 'Transaction cancelled')
      setStatusMsg(null)
    } finally {
      setBusy(false)
    }
  }

  const handleTradeClick = () => {
    if (isArchivedReadOnly) {
      onQuickCookUnderlying(dish.underlyingMint)
      return
    }
    if (!walletConnected || !walletAddress) {
      if (onRequestWalletAction) {
        onRequestWalletAction((w) => void executeTradeWithWallet(w.address, w))
      } else {
        onOpenConnectWallet()
      }
      return
    }
    void executeTradeWithWallet(walletAddress)
  }

  const shareUrl =
    typeof window !== 'undefined' ? `${window.location.origin}/wrap/coin/${dish.mint}` : `https://torosol.fun/wrap/coin/${dish.mint}`
  const xIntent = `https://x.com/intent/tweet?text=${encodeURIComponent(
    `${dish.wrappedSymbol} backing is ${show(dish.backing, (n) => n.toFixed(4))} ${dish.rawSymbol} (+${show(dish.boostPct, (n) => n.toFixed(1))}% up-only floor on Solana mainnet)\n\n${shareUrl}`,
  )}`

  const effectiveBurnPerVol = derive(
    [dish.transferFeeBps, dish.protocolSinkBps, dish.crankTipBps, dish.burnShareBps],
    (fee, sink, tip, burn) => (fee / 100) * Math.max(0, 1 - (sink + tip + dish.creatorHarvestBps) / 10_000) * (burn / 10_000),
  )

  return (
    <section className="cc-wrap cc-section" data-testid="wrap-coin-view">
      <button type="button" className="cc-back" onClick={onBackExplore}>
        <ArrowLeft size={14} />
        <span>explore menu</span>
      </button>

      <div className="cc-coinhead">
        <TokenDot mint={dish.mint} sym={dish.rawSymbol} colors={dish.colors} cooked />
        <div>
          <div className="cc-label">{dish.programBadge} · monotonic backing</div>
          <h1 className="cc-display cc-coin-h1">
            {dish.isFlagship ? (
              <>
                flagship <i>toroSOL</i>
              </>
            ) : (
              <>
                wrapped <i>{dish.wrappedSymbol}</i>
              </>
            )}
          </h1>
        </div>
      </div>

      <div className="cc-ca-row">
        <button
          type="button"
          className="cc-ca"
          onClick={() => onCopyToast(dish.mint, 'wrapped CA copied')}
        >
          <span>wrapped CA</span>
          <span className="cc-mono">{shortAddr(dish.mint, 5)}</span>
          <em>copy</em>
        </button>
        <button
          type="button"
          className="cc-ca"
          onClick={() => onCopyToast(dish.underlyingMint, `${dish.rawSymbol} CA copied`)}
        >
          <span>{dish.rawSymbol} CA</span>
          <span className="cc-mono">{shortAddr(dish.underlyingMint, 5)}</span>
          <em>copy</em>
        </button>
        <button
          type="button"
          className="cc-ca"
          onClick={() => onCopyToast(shareUrl, 'coin link copied')}
        >
          <Copy size={12} />
          <span>copy link</span>
        </button>
        <button
          type="button"
          className="cc-ca cc-how-share"
          data-testid="share-copy-how-btn"
          onClick={() => onCopyToast(`${shareUrl}?how=1`, 'copied ?how!')}
        >
          <Copy size={12} />
          <span>link ?how</span>
        </button>
        <a href={xIntent} target="_blank" rel="noreferrer" className="cc-ca">
          <Share2 size={12} />
          <span>post on x</span>
        </a>
      </div>

      <RoundTripRisk mint={dish.mint} amount={side === 'cook' && amtNum > 0 ? amtNum : 0.25} baseMint={side === 'cook' && !isUnderlyingSol && !payWithSol ? dish.underlyingMint : CHAIN.WSOL_MINT} baseSymbol={side === 'cook' && !isUnderlyingSol && !payWithSol ? dish.rawSymbol : 'SOL'} disabledReason={!dish.isLiveExecutable ? 'No executable trade route reported' : undefined} />
      <div className="cc-coin-split">
        {/* LEFT COLUMN: LIVE BACKING CARD + STAIR-STEP SVG + FDA RECIPE FACTS */}
        <div className="cc-coin-left">
          <div className="cc-card cc-nav-num" data-how-step="coin-floor">
            <div className="cc-label">
              {dish.rawSymbol} per {dish.isFlagship ? 'toroSOL' : dish.wrappedSymbol}
            </div>
            <div>
              <div className="cc-rl-big">{show(dish.backing, fmtNum)}</div>
              <div className="cc-mono" style={{ color: 'var(--cc-mute)', fontSize: 12, marginTop: 4 }}>
                {show(dish.backing, (n) => n.toFixed(7))} · live mainnet{slot > 0 ? ` · #${slot.toLocaleString('en-US')}` : ''}
              </div>
            </div>
            <TradingViewWrapChart
              mint={dish.mint}
              symbol={dish.isFlagship ? 'toroSOL' : dish.wrappedSymbol}
              rawSymbol={dish.rawSymbol}
              name={dish.name}
              theme="dark"
              defaultInterval={dish.isFlagship ? '15' : '1'}
              timeframes
            />
            <div className="cc-math">
              <div>
                <b>{show(dish.tvlSol, fmtCompact)} SOL</b>
                <small>pot value</small>
              </div>
              <div>
                <b>{fmtCompact(dish.totalBurned)}</b>
                <small>burned forever</small>
              </div>
              <div>
                <b style={{ color: 'var(--cc-good)' }}>+{show(dish.boostPct, (n) => n.toFixed(1))}%</b>
                <small>vs 1:1 launch</small>
              </div>
            </div>
          </div>

          {/* FDA Recipe Facts Nutrition Label */}
          <div className="cc-rl">
            <div className="cc-rl-t">
              <b>recipe facts</b>
              <span>
                {dish.wrappedSymbol} ({dish.rawSymbol})
                <br />
                per round trip
              </span>
            </div>
            <div className="cc-rule" />
            <div className="cc-label" style={{ color: 'var(--cc-ink)' }}>
              wrap/unwrap fee-only cost (not max risk)
            </div>
            <div className="cc-rl-big">{show(dish.roundTripPct, (n) => `${n.toFixed(2)}%`)}</div>
            <div style={{ fontSize: 12, marginTop: 4 }}>
              excludes swap, slippage, transfer and network costs. backing must rise <b>{show(dish.breakEvenPct, (n) => `+${n.toFixed(2)}%`)}</b> to break even.
            </div>
            <div className="cc-rule thin" />
            <div className="cc-rr">
              <span>
                cook fee <small>· stays in pot</small>
              </span>
              <b>{fmtBpsPct(dish.cookFeeBps)}</b>
            </div>
            <div className="cc-rr">
              <span>
                uncook fee <small>· stays in pot</small>
              </span>
              <b>{fmtBpsPct(dish.uncookFeeBps)}</b>
            </div>
            <div className="cc-rr">
              <span>
                t22 transfer tax <small>· every move</small>
              </span>
              <b>{fmtBpsPct(dish.transferFeeBps)}</b>
            </div>
            <div className="cc-rr in">
              <span>burns, feeds backing</span>
              <b>{show(effectiveBurnPerVol, (n) => `${n.toFixed(2)}% / vol`)}</b>
            </div>
            <div className="cc-rr in">
              <span>burn share of tax</span>
              <b>{fmtBpsPct(dish.burnShareBps)}</b>
            </div>
            <div className="cc-rr in">
              <span>creator cut</span>
              <b>{fmtBpsPct(dish.creatorHarvestBps)}</b>
            </div>
            <div className="cc-label" style={{ color: 'var(--cc-ink)', marginTop: 12 }}>
              backing behavior
            </div>
            <div className="cc-rr">
              <span>
                {dish.rawSymbol} per {dish.wrappedSymbol}
              </span>
              <span className="ok">designed to rise with burns</span>
            </div>
            <div className="cc-rr">
              <span>{dish.rawSymbol} dollar price</span>
              <span className="no">not covered ✗</span>
            </div>
            <p className="cc-rl-foot">
              backing = spendable escrow divided by wrapped supply on Solana mainnet. non-custodial, zero admin freeze.
            </p>
          </div>
        </div>

        {/* RIGHT STICKY COLUMN: LIVE COOK / UNCOOK / CRANK CARD + KITCHEN CARD */}
        <div className="cc-coin-right">
          <form
            className="cc-card cc-trade"
            data-testid="coin-trade-card"
            onSubmit={(e) => e.preventDefault()}
            {...({
              toolname: 'torosol_wrap_trade',
              tooldescription: 'Cook, unwrap, or crank this up-only Solana /wrap coin on torosol.fun',
            } as Record<string, string>)}
          >
            <div className="cc-seg" role="tablist" aria-label="Trade action">
              <button
                type="button"
                role="tab"
                aria-selected={side === 'cook'}
                className={side === 'cook' ? 'on' : ''}
                onClick={() => setSide('cook')}
              >
                buy
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={side === 'uncook'}
                className={side === 'uncook' ? 'on' : ''}
                onClick={() => setSide('uncook')}
              >
                sell
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={side === 'crank'}
                className={side === 'crank' ? 'on' : ''}
                onClick={() => setSide('crank')}
                data-how-step="coin-crank"
              >
                🔥 crank burn
              </button>
            </div>

            {side !== 'crank' ? (
              <>
                {side === 'cook' && !isUnderlyingSol && (
                  <div className="cc-fund-toggle">
                    <button
                      type="button"
                      className={`cc-pill ${payWithSol ? 'on' : ''}`}
                      onClick={() => setPayWithSol(true)}
                    >
                      SOL IN (default)
                    </button>
                    <button
                      type="button"
                      className={`cc-pill ${!payWithSol ? 'on' : ''}`}
                      onClick={() => setPayWithSol(false)}
                    >
                      {dish.rawSymbol} + top-up
                    </button>
                  </div>
                )}

                {side === 'uncook' && !isUnderlyingSol && (
                  <div className="cc-fund-toggle">
                    <button
                      type="button"
                      className={`cc-pill ${outputMode === 'sol' ? 'on' : ''}`}
                      onClick={() => setOutputMode('sol')}
                      data-testid="out-sol-toggle"
                    >
                      OUT: SOL (default)
                    </button>
                    <button
                      type="button"
                      className={`cc-pill ${outputMode === 'raw' ? 'on' : ''}`}
                      onClick={() => setOutputMode('raw')}
                      data-testid="out-raw-toggle"
                    >
                      OUT: {dish.rawSymbol}
                    </button>
                  </div>
                )}

                <div className="cc-box" data-how-step="coin-amount">
                  <div className="cc-box-top">
                    <span className="cc-label">
                      {side === 'cook' ? 'you pay' : 'you sell'}
                    </span>
                    <div className="cc-amt-chips">
                      {(side === 'cook' && (isUnderlyingSol || payWithSol)
                        ? ['0.05', '0.25', '1', '5']
                        : ['0.25', '1', '5']
                      ).map((v) => (
                        <button
                          key={v}
                          type="button"
                          className={`cc-amt-chip ${amtStr === v ? 'on' : ''}`}
                          onClick={() => setAmtStr(v)}
                        >
                          {v}
                        </button>
                      ))}
                      <button
                        type="button"
                        className="cc-amt-chip cc-max-chip"
                        onClick={handleMaxClick}
                        data-testid="coin-max-btn"
                        title={
                          walletConnected
                            ? `Fill max spendable balance${side === 'cook' && (isUnderlyingSol || payWithSol) ? ' (reserves 0.01 SOL gas)' : ''}`
                            : 'Connect wallet & fill max balance'
                        }
                      >
                        {walletConnected && walletBals
                          ? `max · ${computeMaxValue().toFixed(computeMaxValue() >= 10 ? 2 : 3)} ${
                              side === 'uncook'
                                ? dish.wrappedSymbol
                                : isUnderlyingSol || payWithSol
                                  ? 'SOL'
                                  : dish.rawSymbol
                            }`
                          : 'max'}
                      </button>
                    </div>
                  </div>
                  <div className="cc-box-row">
                    <input
                      className="cc-big-in"
                      inputMode="decimal"
                      value={amtStr}
                      onChange={(e) => setAmtStr(e.target.value)}
                      aria-label="Amount in"
                    />
                    <span className="cc-tok">
                      <TokenDot
                        mint={
                          side === 'cook'
                            ? isUnderlyingSol || payWithSol
                              ? CHAIN.WSOL_MINT
                              : dish.underlyingMint
                            : dish.mint
                        }
                        sym={side === 'cook' && (isUnderlyingSol || payWithSol) ? 'SOL' : dish.rawSymbol}
                        colors={dish.colors}
                        cooked={side === 'uncook'}
                        small
                      />
                      <span>
                        {side === 'cook'
                          ? isUnderlyingSol || payWithSol
                            ? 'SOL'
                            : dish.rawSymbol
                          : dish.wrappedSymbol}
                      </span>
                    </span>
                  </div>
                </div>

                {side === 'cook' && liveQuote?.fundingPlan && (
                  <div
                    className={`cc-funding-pill ${liveQuote.fundingPlan.state}`}
                    data-testid="funding-plan-badge"
                  >
                    <b>{liveQuote.fundingPlan.badge}</b>
                    <small>{liveQuote.fundingPlan.routeSummary}</small>
                  </div>
                )}

                <div className="cc-box">
                  <div className="cc-label">you get (live quote)</div>
                  <div className="cc-box-row">
                    <div className="cc-big-in" data-testid="coin-trade-out">
                      {show(shownOut, fmtNum)}
                    </div>
                    <span className="cc-tok">
                      <TokenDot
                        mint={
                          side === 'cook'
                            ? dish.mint
                            : outputMode === 'sol'
                              ? CHAIN.WSOL_MINT
                              : dish.underlyingMint
                        }
                        sym={side === 'uncook' && outputMode === 'sol' ? 'SOL' : dish.rawSymbol}
                        colors={dish.colors}
                        cooked={side === 'cook'}
                        small
                      />
                      <span>
                        {side === 'cook'
                          ? dish.wrappedSymbol
                          : outputMode === 'sol'
                            ? 'SOL'
                            : dish.rawSymbol}
                      </span>
                    </span>
                  </div>
                </div>

                <div className="cc-qrow">
                  <span>
                    {side === 'cook' ? 'entry' : 'exit'} fee ({fmtBpsPct(shownFeeBps)})
                  </span>
                  <b>
                    {show(shownFee, fmtNum)} {side === 'cook' ? dish.wrappedSymbol : dish.rawSymbol}
                  </b>
                </div>
                <div className="cc-qrow">
                  <span>on-chain floor</span>
                  <b>
                    1 {dish.wrappedSymbol} = {show(dish.backing, (n) => n.toFixed(4))} {dish.rawSymbol}
                  </b>
                </div>
              </>
            ) : (
              <div className="cc-box">
                <div className="cc-label">permissionless burn crank</div>
                <div style={{ font: '600 22px var(--cc-display)', marginTop: 6 }}>
                  harvest t22 fees &amp; lift floor.
                </div>
                <div className="cc-qrow" style={{ marginTop: 10 }}>
                  <span>pending withheld fees</span>
                  <b>{(liveQuote?.pendingWithheld ?? 0).toFixed(6)} {dish.wrappedSymbol}</b>
                </div>
                <div className="cc-qrow">
                  <span>floor lift if cranked</span>
                  <b>+{(liveQuote?.floorLiftBps ?? 0).toFixed(2)} bps</b>
                </div>
              </div>
            )}

            {isArchivedReadOnly && (
              <div className="cc-receipt err" role="status">
                <span>
                  {liveQuote?.reason || 'No executable trade route reported for this mint. Read-only view; you can configure a new wrapper.'}
                </span>
              </div>
            )}

            {errMsg && (
              <div className="cc-receipt err" role="status">
                <span>{errMsg}</span>
              </div>
            )}

            {statusMsg && !errMsg && (
              <div className="cc-receipt ok" role="status">
                <span>
                  {statusMsg}{' '}
                  {txSig && (
                    <a href={`https://solscan.io/tx/${txSig}`} target="_blank" rel="noreferrer" className="cc-pill">
                      solscan {shortAddr(txSig, 4)} <ExternalLink size={11} />
                    </a>
                  )}
                </span>
              </div>
            )}

            <button
              type="button"
              className="cc-btn p cc-trade-cta"
              disabled={busy}
              onClick={handleTradeClick}
              data-testid="coin-trade-cta"
              data-how-step="coin-cta"
            >
              {busy ? (
                <span>confirming...</span>
              ) : isArchivedReadOnly ? (
                <span>launch live {dish.rawSymbol} wrapper -&gt;</span>
              ) : side === 'crank' ? (
                <>
                  <Flame size={15} />
                  <span>{walletConnected ? `crank burn ${dish.wrappedSymbol} ->` : 'connect & crank burn ->'}</span>
                </>
              ) : side === 'cook' ? (
                <span>
                  {walletConnected
                    ? `buy ${dish.wrappedSymbol} with ${isUnderlyingSol || payWithSol ? 'SOL' : dish.rawSymbol} ->`
                    : `connect & buy ${dish.wrappedSymbol} ->`}
                </span>
              ) : (
                <span>
                  {walletConnected
                    ? `sell ${dish.wrappedSymbol} to ${outputMode === 'sol' ? 'SOL' : dish.rawSymbol} ->`
                    : `connect & sell to ${outputMode === 'sol' ? 'SOL' : dish.rawSymbol} ->`}
                </span>
              )}
            </button>

            <p className="cc-note">
              live on-chain quote from Solana mainnet. you sign in your own wallet, zero custody.
            </p>
          </form>

          <div className="cc-card" style={{ padding: 22 }} data-testid="give-it-a-kitchen-card">
            <div className="cc-label">next, optional</div>
            <div style={{ font: '600 28px/1 var(--cc-display)', letterSpacing: '-0.02em', margin: '8px 0' }}>
              give it a kitchen.
            </div>
            <p className="cc-muted" style={{ margin: '0 0 16px', lineHeight: 1.45, fontSize: 14 }}>
              pair {dish.wrappedSymbol} with toroSOL on Orca Whirlpools. traders pay LP fees and every swap feeds the burn.
            </p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="cc-btn s sm"
                data-testid="give-it-a-kitchen-btn"
                onClick={() => onOpenKitchens(dish.isFlagship ? dish.mint : dish.underlyingMint)}
              >
                {dish.rawSymbol} kitchens -&gt;
              </button>
              <button
                type="button"
                className="cc-pill on"
                onClick={() => onQuickCookUnderlying(dish.isFlagship ? dish.mint : dish.underlyingMint)}
              >
                + new {dish.rawSymbol} kitchen
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}

/* ========================================================================= */
/* 6. KITCHENS VIEW (/wrap/kitchens)                                         */
/* ========================================================================= */

export function KitchensView({
  dishes,
  rigs,
  deadMints,
  initialSort = 'tvl',
  filterMint,
  onClearFilterMint,
  onLaunchForMint,
  onOpenCoin,
  onCopyToast,
}: {
  dishes: LaunchpadDish[]
  rigs: NonNullable<AssetsResponse['rigs']>
  deadMints?: Set<string>
  initialSort?: 'tvl' | 'burnt' | 'launches'
  filterMint?: string
  onClearFilterMint?: () => void
  onLaunchForMint?: (mint?: string) => void
  onOpenCoin: (mint: string) => void
  onCopyToast?: (text: string, msg?: string) => void
}) {
  const [sortBy, setSortBy] = useState<'tvl' | 'burnt' | 'launches'>(initialSort)

  useEffect(() => {
    if (typeof window === 'undefined') return
    if (window.location.pathname !== '/wrap/kitchens') return
    const u = new URL(window.location.href)
    if (filterMint) u.searchParams.set('mint', filterMint)
    else u.searchParams.delete('mint')
    if (sortBy !== 'tvl') u.searchParams.set('sort', sortBy)
    else u.searchParams.delete('sort')
    const next = u.pathname + (u.searchParams.toString() ? `?${u.searchParams.toString()}` : '')
    if (window.location.pathname + window.location.search !== next) {
      window.history.replaceState(null, '', next)
    }
  }, [sortBy, filterMint])

  const filterCoinInfo = useMemo(() => {
    if (!filterMint) return null
    const exactDish = dishes.find((d) => d.mint === filterMint)
    if (exactDish) {
      return {
        mint: filterMint,
        symbol: exactDish.isFlagship ? 'toroSOL' : exactDish.wrappedSymbol,
        colors: exactDish.colors,
      }
    }
    const asUnderlying = dishes.find((d) => d.underlyingMint === filterMint)
    if (asUnderlying) {
      return {
        mint: filterMint,
        symbol: asUnderlying.rawSymbol,
        colors: paletteForSymbol(asUnderlying.rawSymbol, filterMint),
      }
    }
    const starter = QUICK_COOK_STARTERS.find((s) => s.mint === filterMint)
    if (starter) {
      return { mint: filterMint, symbol: starter.symbol, colors: starter.colors }
    }
    const knownSym =
      filterMint === CHAIN.WSOL_MINT
        ? 'SOL'
        : filterMint === CHAIN.USDC_MINT
          ? 'USDC'
          : filterMint === CHAIN.TORO_MINT
            ? 'toroSOL'
            : shortAddr(filterMint, 4)
    return { mint: filterMint, symbol: knownSym, colors: paletteForSymbol(knownSym, filterMint) }
  }, [filterMint, dishes])

  const kitchenCards = useMemo(() => {
    // Strictly exclude ALL archived/dead 62c8kgj1 rigs (HQUD, toroUSDC, toro2USDC, toroLST, toro-kSH, bKSH, stacc) (#1132)
    const liveRigs = rigs.filter((rig) => {
      if (!rig.activeOnChain) return false
      if (isDeadProgramSymbol(rig.pair) || isDeadProgramSymbol(rig.id)) return false
      return true
    })
    const fromRigs = liveRigs.slice(0, 24).map((rig) => {
      const pairClean = rig.pair.replace(/\s*\([^)]*\)/g, '').trim()
      const [leftSym = 'SOL', rightSym = 'toroSOL'] = pairClean.split('/').map((s) => s.trim())
      const matchDish = dishes.find(
        (d) =>
          d.isLiveExecutable &&
          (d.wrappedSymbol.toLowerCase() === leftSym.toLowerCase() || d.rawSymbol.toLowerCase() === leftSym.toLowerCase()),
      )
      const xferBps = matchDish?.transferFeeBps ?? null
      const burnShare = matchDish?.burnShareBps ?? null
      const burnedIntoFloorPct = derive([xferBps, burnShare], (x, s) => (x / 100) * (s / 10_000) * 0.885)
      const leftMint =
        leftSym.toLowerCase() === 'sol'
          ? CHAIN.WSOL_MINT
          : leftSym.toLowerCase() === 'usdc'
            ? CHAIN.USDC_MINT
            : leftSym.toLowerCase() === 'usdt'
              ? CHAIN.USDT_MINT
              : leftSym.toLowerCase() === 'jitosol'
                ? 'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn'
                : leftSym.toLowerCase() === 'msol'
                  ? 'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So'
                  : leftSym.toLowerCase() === 'inf'
                    ? '5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm'
                    : matchDish?.mint ?? CHAIN.WSOL_MINT
      return {
        id: rig.id,
        pair: rig.pair,
        pool: rig.pool,
        leftSym,
        rightSym,
        leftCol: paletteForSymbol(leftSym),
        rightCol: paletteForSymbol(rightSym, CHAIN.TORO_MINT),
        leftMint,
        rightMint: CHAIN.TORO_MINT,
        underlyingMint: matchDish?.underlyingMint ?? leftMint,
        feeBps: rig.feeBps,
        xferBps,
        burnedIntoFloorPct,
        mint: matchDish?.mint ?? CHAIN.TORO_MINT,
        active: rig.activeOnChain,
      }
    }).filter((k) => !deadMints?.has(k.mint) && !deadMints?.has(k.leftMint))
    const filtered = filterMint
      ? fromRigs.filter(
          (k) =>
            k.leftMint === filterMint ||
            k.mint === filterMint ||
            k.underlyingMint === filterMint ||
            (filterMint === CHAIN.TORO_MINT && (k.rightMint === CHAIN.TORO_MINT || k.leftMint === CHAIN.TORO_MINT)),
        )
      : fromRigs.slice(0, 12)
    return [...filtered].sort((a, b) => {
      if (sortBy === 'burnt') return byKnownDesc(a.xferBps, b.xferBps)
      if (sortBy === 'launches') return (b.active ? 1 : 0) - (a.active ? 1 : 0)
      return b.feeBps - a.feeBps
    })
  }, [rigs, dishes, deadMints, sortBy, filterMint])

  return (
    <section className="cc-wrap cc-section" data-testid="wrap-kitchens-view">
      <div className="cc-label">kitchens · orca whirlpools · 60/40 auto-lp</div>
      <h2 className="cc-display cc-h1" style={{ marginTop: 8 }}>
        pull up a <i>chair</i>.
      </h2>
      <p className="cc-lead" style={{ maxWidth: '42ch' }}>
        pair wrapped coins with toroSOL. traders pay pool fees, every cooked transfer feeds the burn floor.
      </p>

      {filterCoinInfo && (
        <div
          className="cc-card cc-kitchen-filter-bar"
          data-testid="kitchen-filter-bar"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 12,
            padding: '12px 18px',
            marginTop: 18,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <span className="cc-label">filtered by coin</span>
            <button
              type="button"
              className="cc-pill on"
              data-testid="kitchen-filter-pill"
              onClick={() => onClearFilterMint?.()}
              title="Clear coin filter"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
            >
              <TokenDot mint={filterCoinInfo.mint} sym={filterCoinInfo.symbol} colors={filterCoinInfo.colors} small />
              <span>{filterCoinInfo.symbol}</span>
              <span aria-hidden="true">×</span>
            </button>
          </div>
          <button
            type="button"
            className="cc-btn p sm"
            data-testid="kitchen-new-inherited-cta"
            onClick={() => onLaunchForMint?.(filterCoinInfo.mint)}
          >
            + new kitchen for {filterCoinInfo.symbol} -&gt;
          </button>
        </div>
      )}

      <div className="cc-flow" data-how-step="kitchens-flow">
        <div className="cc-card">
          <span className="cc-label">1</span>
          <b>pick a pair.</b>
          <span className="cc-muted">wrapped + toroSOL is the house special.</span>
        </div>
        <div className="cc-card">
          <span className="cc-label">2</span>
          <b>add liquidity.</b>
          <span className="cc-muted">ticks anchor above the rising floor.</span>
        </div>
        <div className="cc-card">
          <span className="cc-label">3</span>
          <b>collect fees.</b>
          <span className="cc-muted">take your LP share out anytime.</span>
        </div>
      </div>

      <div className="cc-sh" style={{ marginTop: 32 }}>
        <div>
          <div className="cc-label">
            house specials · {kitchenCards.length} live mainnet {kitchenCards.length === 1 ? 'pool' : 'pools'}
          </div>
          <h3 className="cc-display cc-h2">
            live <i>kitchens</i>.
          </h3>
        </div>
        <div className="cc-filter-pills">
          {(['tvl', 'burnt', 'launches'] as const).map((s) => (
            <button key={s} type="button" className={`cc-pill ${sortBy === s ? 'on' : ''}`} onClick={() => setSortBy(s)}>
              {s === 'tvl' ? 'top pools' : s === 'burnt' ? 'highest burn' : 'active'}
            </button>
          ))}
          <button
            type="button"
            className="cc-pill cc-how-share"
            data-testid="share-copy-how-btn"
            onClick={() => onCopyToast?.(buildCurrentHowShareUrl(1), 'copied ?how!')}
          >
            <Copy size={11} />
            <span>link ?how</span>
          </button>
          <button
            type="button"
            className="cc-btn p sm"
            data-testid="kitchen-header-new-cta"
            onClick={() => onLaunchForMint?.(filterCoinInfo?.mint)}
          >
            {filterCoinInfo ? `+ new ${filterCoinInfo.symbol} kitchen` : '+ new kitchen'}
          </button>
        </div>
      </div>

      <div className="cc-kt" data-how-step="kitchens-grid">
        {kitchenCards.length === 0 && filterCoinInfo ? (
          <div className="cc-card cc-empty" style={{ gridColumn: '1 / -1' }} data-testid="kitchen-empty-filtered">
            <TokenDot mint={filterCoinInfo.mint} sym={filterCoinInfo.symbol} colors={filterCoinInfo.colors} />
            <div style={{ font: '600 26px var(--cc-display)', marginTop: 8 }}>
              no kitchens for <i>{filterCoinInfo.symbol}</i> yet.
            </div>
            <p className="cc-muted" style={{ margin: '4px 0 12px', maxWidth: '38ch' }}>
              launch an up-only wrapper and pair it with toroSOL in 1 click.
            </p>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', justifyContent: 'center' }}>
              <button
                type="button"
                className="cc-btn p"
                data-testid="kitchen-first-cta"
                onClick={() => onLaunchForMint?.(filterCoinInfo.mint)}
              >
                be the first kitchen for {filterCoinInfo.symbol} -&gt;
              </button>
              <button type="button" className="cc-btn s sm" onClick={() => onClearFilterMint?.()}>
                show all kitchens
              </button>
            </div>
          </div>
        ) : (
          kitchenCards.map((k, idx) => (
            <div key={k.id} className="cc-card cc-kitchen">
              <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
                <span className="cc-pair">
                  <TokenDot mint={k.leftMint} sym={k.leftSym} colors={k.leftCol} />
                  <TokenDot mint={k.rightMint} sym={k.rightSym} colors={k.rightCol} cooked />
                </span>
                <div style={{ minWidth: 0 }}>
                  <h3>{k.pair}</h3>
                  <div className="cc-mono" style={{ fontSize: 11, color: 'var(--cc-mute)' }}>
                    pool {shortAddr(k.pool, 4)} · {fmtBpsPct(k.feeBps)} LP tier
                  </div>
                </div>
              </div>
              <div className="cc-qrow" style={{ padding: 0 }}>
                <span>each cooked move pays</span>
                <b>{fmtBpsPct(k.xferBps)}</b>
              </div>
              <div className="cc-qrow" style={{ padding: 0 }}>
                <span>burned into floor</span>
                <b style={{ color: 'var(--cc-good)' }}>{show(k.burnedIntoFloorPct, (n) => `${n.toFixed(2)}% / vol`)}</b>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="cc-btn p sm"
                  onClick={() => onOpenCoin(k.mint)}
                  {...(idx === 0 ? { 'data-how-step': 'kitchens-cta' } : {})}
                >
                  buy / sell -&gt;
                </button>
                <a
                  href={`https://www.orca.so/pools/${k.pool}`}
                  target="_blank"
                  rel="noreferrer"
                  className="cc-pill"
                >
                  orca pool <ExternalLink size={11} />
                </a>
              </div>
            </div>
          ))
        )}
      </div>
    </section>
  )
}

/* ========================================================================= */
/* 7. MY PLATE VIEW (/wrap/plate)                                            */
/* ========================================================================= */

interface PlateHolding {
  mint: string
  symbol: string
  balance: number
  backing: number | null
  rawSymbol: string
  redeemableRaw: number | null
  colors: readonly [string, string]
  isLivePlayable: boolean
  programBadge: string
}

export function MyPlateView({
  dishes,
  walletConnected,
  walletAddress,
  inspectWallet,
  onOpenConnectWallet,
  onOpenCoin,
  onGoExplore,
  onGoLaunch,
  onCopyToast,
}: {
  dishes: LaunchpadDish[]
  walletConnected: boolean
  walletAddress: string | null
  inspectWallet?: string
  onOpenConnectWallet: () => void
  onOpenCoin: (mint: string, opts?: { side?: 'cook' | 'uncook'; amount?: string }) => void
  onGoExplore: () => void
  onGoLaunch: () => void
  onCopyToast?: (text: string, msg?: string) => void
}) {
  const effectiveWallet = inspectWallet || (walletConnected ? walletAddress : null)
  const [holdings, setHoldings] = useState<PlateHolding[]>([])
  const [solBalance, setSolBalance] = useState<number | null>(null)
  const [loading, setLoading] = useState(false)
  const dishesRef = useRef(dishes)
  dishesRef.current = dishes

  // Stable key of live playable mints so 500ms SSE navSol ticks NEVER abort & restart balance fetches!
  const liveDishMintsKey = useMemo(
    () =>
      dishes
        .filter((d) => d.isLiveExecutable && d.mint !== CHAIN.WSOL_MINT)
        .map((d) => d.mint)
        .sort()
        .join(','),
    [dishes],
  )

  useEffect(() => {
    if (!effectiveWallet) {
      setHoldings([])
      setSolBalance(null)
      setLoading(false)
      return undefined
    }
    const ctrl = new AbortController()
    setLoading(true)
    const liveDishMints = liveDishMintsKey ? liveDishMintsKey.split(',').slice(0, 16) : []
    const balUrl =
      liveDishMints.length > 0
        ? `/api/wallet-balance?owner=${encodeURIComponent(effectiveWallet)}&mints=${encodeURIComponent(liveDishMints.join(','))}`
        : `/api/wallet-balance?owner=${encodeURIComponent(effectiveWallet)}`
    // Single 500ms targeted /api/wallet-balance call for all live playable mints (12x faster than legacy /api/portfolio!)
    fetch(balUrl, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((bal: any) => {
        if (ctrl.signal.aborted) return
        if (Number.isFinite(Number(bal?.solBalance))) setSolBalance(Number(bal.solBalance))
        const byMint = new Map<string, PlateHolding>()
        const currentDishes = dishesRef.current

        // Strictly LIVE playable vaults only (SP12tWFx, 62sN5ruW, Fwd8W2RJ; ZERO dead 62c8kgj1 & ZERO native SOL! #1132)
        const balEntries: Record<string, { ui?: number }> = bal?.balances ?? {}
        for (const d of currentDishes) {
          if (!d.isLiveExecutable || d.mint === CHAIN.WSOL_MINT) continue
          const ui = Number(balEntries[d.mint]?.ui ?? (d.mint === CHAIN.TORO_MINT ? bal?.toroBalance : 0) ?? 0)
          if (ui > 0) {
            byMint.set(d.mint, {
              mint: d.mint,
              symbol: d.isFlagship ? 'toroSOL' : d.wrappedSymbol,
              balance: ui,
              backing: d.backing,
              rawSymbol: d.rawSymbol,
              redeemableRaw: derive([d.backing], (b) => ui * b),
              colors: d.colors,
              isLivePlayable: true,
              programBadge: d.programBadge,
            })
          }
        }

        setHoldings(Array.from(byMint.values()))
      })
      .catch(() => {})
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false)
      })
    return () => ctrl.abort()
  }, [effectiveWallet, liveDishMintsKey])

  const liveHoldings = useMemo(() => holdings.filter((h) => h.isLivePlayable), [holdings])

  const createdByMe = useMemo(
    () => (effectiveWallet ? dishes.filter((d) => d.isLiveExecutable && d.creator === effectiveWallet) : []),
    [dishes, effectiveWallet],
  )

  return (
    <section className="cc-wrap cc-section" data-testid="wrap-plate-view">
      <div className="cc-label">my plate · live mainnet balances</div>
      <h2 className="cc-display cc-h1" style={{ marginTop: 8 }}>
        your <i>plate</i>.
      </h2>

      {!effectiveWallet ? (
        <div className="cc-card cc-empty" style={{ marginTop: 24 }} data-how-step="plate-head">
          <div className="cc-plate">empty</div>
          <div style={{ font: '600 30px var(--cc-display)', letterSpacing: '-0.02em' }}>
            connect to see it.
          </div>
          <p className="cc-muted" style={{ margin: 0, maxWidth: '38ch' }}>
            your up-only coins, live floor value, and 1-click sell to SOL.
          </p>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', justifyContent: 'center' }}>
            <button type="button" className="cc-btn p" onClick={onOpenConnectWallet} data-how-step="plate-cta">
              <Wallet size={15} />
              <span>connect wallet</span>
            </button>
            <button type="button" className="cc-btn s" onClick={onGoExplore}>
              discover coins
            </button>
            <button
              type="button"
              className="cc-btn s"
              data-testid="share-copy-how-btn"
              onClick={() => onCopyToast?.(buildCurrentHowShareUrl(1), 'copied ?how!')}
            >
              <Copy size={13} />
              <span>link ?how</span>
            </button>
          </div>
        </div>
      ) : (
        <div style={{ display: 'grid', gap: 20, marginTop: 22 }}>
          <div className="cc-card cc-plate-head" data-how-step="plate-head">
            <div>
              <div className="cc-label">{inspectWallet ? 'inspecting wallet' : 'connected wallet'}</div>
              <div className="cc-mono" style={{ fontSize: 15, fontWeight: 700, marginTop: 4 }}>
                {shortAddr(effectiveWallet, 6)}
              </div>
            </div>
            <div>
              <div className="cc-label">sol balance</div>
              <div className="cc-mono" style={{ fontSize: 18, fontWeight: 700, marginTop: 2 }}>
                {solBalance !== null ? `${solBalance.toFixed(4)} SOL` : loading ? 'loading...' : '0 SOL'}
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <button
                type="button"
                className="cc-btn s sm"
                data-testid="share-copy-how-btn"
                onClick={() => onCopyToast?.(buildCurrentHowShareUrl(1), 'copied ?how!')}
              >
                <Copy size={12} />
                <span>link ?how</span>
              </button>
              <button type="button" className="cc-btn p sm" onClick={onGoLaunch} data-how-step="plate-cta">
                + launch a coin -&gt;
              </button>
            </div>
          </div>

          {liveHoldings.length > 0 ? (
            <div className="cc-menu" data-testid="plate-live-holdings">
              {liveHoldings.map((h) => (
                <div key={h.mint} className="cc-card cc-dish static" data-testid={`plate-live-card-${h.symbol}`}>
                  <div className="cc-dish-top">
                    <TokenDot mint={h.mint} sym={h.rawSymbol} colors={h.colors} cooked />
                    <div className="cc-dish-meta">
                      <div className="cc-dish-nm">
                        <span>{h.symbol}</span>
                        <span className="cc-badge mint" style={{ marginLeft: 6, fontSize: 10 }}>
                          {h.programBadge}
                        </span>
                      </div>
                      <div className="cc-dish-sub">
                        {fmtNum(h.balance, 4)} held · floor {show(h.backing, fmtNum)} {h.rawSymbol}
                      </div>
                    </div>
                  </div>
                  <div className="cc-dish-mid">
                    <div className="cc-dish-big">{show(h.redeemableRaw, fmtNum)}</div>
                    <div className="cc-dish-unit">redeemable {h.rawSymbol}</div>
                  </div>
                  <RoundTripRisk mint={h.mint} compact />
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="cc-btn p sm"
                      onClick={() =>
                        onOpenCoin(h.mint, { side: 'uncook', amount: String(Number(h.balance.toFixed(6))) })
                      }
                    >
                      sell max ({fmtNum(h.balance, 3)}) to SOL -&gt;
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="cc-card cc-empty">
              <div className="cc-plate">{loading ? 'loading' : '0 live wraps'}</div>
              <div style={{ font: '600 26px var(--cc-display)' }}>
                {loading ? 'fetching mainnet balances...' : 'no live wrapped coins on your plate yet.'}
              </div>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', justifyContent: 'center' }}>
                <button type="button" className="cc-btn p sm" onClick={onGoExplore}>
                  discover coins -&gt;
                </button>
                <button type="button" className="cc-btn s sm" onClick={onGoLaunch}>
                  + launch a coin
                </button>
              </div>
            </div>
          )}

          {createdByMe.length > 0 && (
            <div>
              <div className="cc-label" style={{ marginBottom: 10 }}>
                recipes cooked by you ({createdByMe.length})
              </div>
              <div className="cc-menu">
                {createdByMe.map((d) => (
                  <DishCard key={d.mint} dish={d} onOpenCoin={onOpenCoin} />
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  )
}

/* ========================================================================= */
/* 8. MOBILE BOTTOM TABBAR (.cc-tabbar, verbatim WE ALL EAT.html)            */
/* ========================================================================= */

export function MobileTabbar({
  activeTab,
  onSelectTab,
}: {
  activeTab: WrapSubTab
  onSelectTab: (tab: Exclude<WrapSubTab, 'coin'>) => void
}) {
  const isDiscover = activeTab === 'explore' || activeTab === 'coin'
  return (
    <nav className="cc-tabbar" aria-label="Launchpad navigation" data-testid="mobile-tabbar">
      <button type="button" className={isDiscover ? 'on' : ''} onClick={() => onSelectTab('explore')}>
        discover
      </button>
      <button type="button" className={activeTab === 'launch' ? 'on' : ''} onClick={() => onSelectTab('launch')}>
        launch
      </button>
      <button type="button" className={activeTab === 'kitchens' ? 'on' : ''} onClick={() => onSelectTab('kitchens')}>
        kitchens
      </button>
      <button type="button" className={activeTab === 'plate' ? 'on' : ''} onClick={() => onSelectTab('plate')}>
        plate
      </button>
    </nav>
  )
}

export { Check }
