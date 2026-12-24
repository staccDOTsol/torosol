import { RoundTripRisk } from './RoundTripRisk'
import { show } from '../lib/nullable'
import { useEffect, useState } from 'react'
import {
  ArrowRightLeft,
  ExternalLink,
  Flame,
  Search,
  Shield,
  TrendingUp,
  Wallet,
  Zap,
} from 'lucide-react'
import { fetchPortfolio } from '../lib/api'
import { CHAIN, formatUsd, shortAddr, timeAgo } from '../lib/constants'
import { isLikelyPubkey } from '../lib/router'
import type { PortfolioHoldingItem, PortfolioResponse } from '../lib/types'
import { TokenAvatar } from './TokenAvatar'

export interface PortfolioViewProps {
  routeWallet: string | null
  connectedWallet: string | null
  onOpenConnectWallet: () => void
  onSelectWallet: (wallet: string | null) => void
  onOpenToken: (mint: string, action?: 'trade' | 'mint' | 'wrap' | 'crank') => void
  onOpenShieldWrap: (mint: string) => void
  onOpenRouter: (inMint: string, outMint: string) => void
}

function MiniSpark({ points, idKey }: { points?: number[]; idKey: string }) {
  if (!Array.isArray(points) || points.length < 2) return null
  const vals = points
  const minV = Math.min(...vals) * 0.995
  const maxV = Math.max(...vals) * 1.005
  const span = Math.max(1e-6, maxV - minV)
  const w = 92
  const h = 28
  const coords = vals
    .map((v, i) => {
      const x = 2 + (i / Math.max(1, vals.length - 1)) * (w - 4)
      const y = 3 + (1 - (v - minV) / span) * (h - 6)
      return `${x.toFixed(1)},${y.toFixed(1)}`
    })
    .join(' ')
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="d4-mini-spark" role="img" aria-label={`spark-${idKey}`}>
      <polyline points={coords} fill="none" stroke="#00ff94" strokeWidth="2" strokeLinecap="round" />
    </svg>
  )
}

export function PortfolioView({
  routeWallet,
  connectedWallet,
  onOpenConnectWallet,
  onSelectWallet,
  onOpenToken,
  onOpenRouter,
}: PortfolioViewProps) {
  const activeWallet = routeWallet || connectedWallet || null
  const [searchInput, setSearchInput] = useState(routeWallet || '')
  const [showInspect, setShowInspect] = useState(false)
  const [data, setData] = useState<PortfolioResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setSearchInput(routeWallet || '')
    setShowInspect(false)
  }, [routeWallet])

  useEffect(() => {
    if (!activeWallet) {
      setData(null)
      setError(null)
      setLoading(false)
      return
    }
    const ctrl = new AbortController()
    setLoading(true)
    setError(null)
    fetchPortfolio(activeWallet, ctrl.signal)
      .then((res) => {
        setData(res)
      })
      .catch((e: any) => {
        if (e?.name !== 'AbortError') setError(e?.message || 'Could not load portfolio')
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false)
      })
    return () => ctrl.abort()
  }, [activeWallet])

  const submitInspect = (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = searchInput.trim()
    if (isLikelyPubkey(trimmed)) {
      onSelectWallet(trimmed)
      setShowInspect(false)
    }
  }

  const sum = data?.summary

  return (
    <section className="d4-locker-shell" aria-label="Portfolio">
      {/* Compact Header */}
      <div className="d4-tokens-head">
        <div>
          <h1 className="d4-title">Portfolio</h1>
          {activeWallet && (
            <div className="d4-sub">{shortAddr(activeWallet, 5)}</div>
          )}
        </div>
        {activeWallet && (
          <button
            type="button"
            className="copy-mini"
            onClick={() => setShowInspect((v) => !v)}
          >
            <Search size={12} /> {showInspect ? 'Close' : 'Inspect wallet'}
          </button>
        )}
      </div>

      {activeWallet && showInspect && (
        <form className="card d4-wallet-search" onSubmit={submitInspect}>
          <div className="d4-search-grow">
            <Search size={14} />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Paste any Solana wallet..."
              aria-label="Inspect wallet address"
            />
          </div>
          <button type="submit" className="copy-mini" style={{ padding: '8px 14px' }}>
            Inspect
          </button>
        </form>
      )}

      {/* Clean Empty State */}
      {!activeWallet && (
        <div className="card d4-locker-empty">
          <Wallet size={28} style={{ color: 'var(--gold)' }} />
          <h2>View Your Holdings</h2>
          <p className="d4-sub">Connect your wallet to see your SOL-backed floor value.</p>
          <div className="d4-pill-pair" style={{ justifyContent: 'center', marginTop: 8 }}>
            <button type="button" className="cta-primary" style={{ width: 'auto', paddingInline: 22 }} onClick={onOpenConnectWallet}>
              <Wallet size={15} /> Connect Wallet
            </button>
          </div>
          <form className="d4-wallet-search" style={{ maxWidth: 420, width: '100%', marginTop: 12 }} onSubmit={submitInspect}>
            <div className="d4-search-grow">
              <Search size={14} />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Or paste any wallet address..."
                aria-label="Inspect wallet address"
              />
            </div>
            <button type="submit" className="copy-mini" style={{ padding: '8px 14px' }}>
              View
            </button>
          </form>
        </div>
      )}

      {error && <div className="sim-box bad">{error}</div>}
      {loading && !data && activeWallet && (
        <div className="card d4-empty-row">Loading holdings for {shortAddr(activeWallet, 5)}...</div>
      )}

      {/* PORTFOLIO SUMMARY */}
      {data && sum && (
        <>
          <section className="card d4-crown-hero">
            <div className="d4-crown-top">
              <div className="d4-crown-badges">
                {sum.holderRank ? (
                  <span className="d4-stat-chip gold">Holder #{sum.holderRank}</span>
                ) : null}
                <span className="d4-stat-chip">{shortAddr(data.wallet, 5)}</span>
              </div>
              {sum.vsPlainSolDeltaSol !== null && sum.vsPlainSolDeltaSol > 0 && (
                <span className="d4-floor-badge">
                  <TrendingUp size={12} style={{ display: 'inline', verticalAlign: '-2px', marginRight: 4 }} />
                  +{sum.vsPlainSolDeltaSol.toFixed(3)} SOL gain
                </span>
              )}
            </div>

            <div className="d4-crown-main">
              <div>
                <span className="d4-node-step">FLOOR VALUE</span>
                <div className="d4-crown-odo">
                  <span>{show(sum.totalFloorValueSol, (n) => n.toFixed(4))}</span>
                  <span>SOL</span>
                </div>
                <div className="d4-crown-usd">{formatUsd(sum.totalFloorValueUsd)}</div>
              </div>

              <div className="d4-crown-scores">
                <div className="v2-mini-kpi gold">
                  <span className="v2-mini-lbl">FLOOR GAIN</span>
                  <strong className="v2-mini-val pos">{show(sum.autoFloorGainSol, (n) => `${n >= 0 ? '+' : ''}${n.toFixed(3)}`)} SOL</strong>
                  <span className="v2-mini-sub">{show(sum.autoFloorGainPct, (n) => `${n >= 0 ? '+' : ''}${n.toFixed(1)}%`)}</span>
                </div>
                <div className="v2-mini-kpi burn">
                  <span className="v2-mini-lbl">
                    <Flame size={11} style={{ display: 'inline', verticalAlign: '-1px', marginRight: 3 }} />
                    BURNED
                  </span>
                  <strong className="v2-mini-val">{sum.totalToroBurned.toFixed(3)}</strong>
                  <span className="v2-mini-sub">{sum.burnsCount} burns</span>
                </div>
                {sum.keeperBountiesSol > 0 && (
                  <div className="v2-mini-kpi">
                    <span className="v2-mini-lbl">
                      <Zap size={11} style={{ display: 'inline', verticalAlign: '-1px', marginRight: 3, color: 'var(--cyan)' }} />
                      BOUNTIES
                    </span>
                    <strong className="v2-mini-val" style={{ color: 'var(--cyan)' }}>+{sum.keeperBountiesSol.toFixed(4)} SOL</strong>
                    <span className="v2-mini-sub">{sum.cranksCount} cranks</span>
                  </div>
                )}
              </div>
            </div>

            {data.allocation.some((seg) => seg.pct !== null) && (
              <div className="d4-alloc-wrap">
                <div className="d4-split-bar">
                  {data.allocation.map((seg) => (
                    <div
                      key={`${seg.symbol}-${seg.mint}`}
                      className="d4-seg"
                      style={{
                        width: `${Math.max(4, seg.pct ?? 0)}%`,
                        background: seg.color || '#ffb800',
                        color: '#050508',
                      }}
                      title={`${seg.symbol}: ${show(seg.pct, (n) => n.toFixed(1))}%`}
                    >
                      {seg.pct !== null && seg.pct >= 14 ? `${seg.symbol} ${seg.pct.toFixed(0)}%` : ''}
                    </div>
                  ))}
                </div>
                <div className="d4-split-legend">
                  {data.allocation.map((seg) => (
                    <span key={`leg-${seg.symbol}-${seg.mint}`}>
                      <i style={{ background: seg.color || '#ffb800' }} />
                      {seg.symbol} {show(seg.pct, (n) => n.toFixed(1))}% ({seg.valueSol.toFixed(3)} SOL)
                    </span>
                  ))}
                </div>
              </div>
            )}
          </section>

          {/* Clean Holding Rows (1 Action Button + Clickable Row) */}
          <section className="card d4-holdings-card">
            <div className="d4-sec-h">
              <Shield size={15} style={{ color: 'var(--emerald)' }} />
              <strong>Holdings ({data.holdings.length})</strong>
            </div>

            {data.holdings.length === 0 ? (
              <div className="d4-empty-row">
                No balances yet.{' '}
                <button
                  type="button"
                  className="copy-mini"
                  style={{ marginLeft: 8 }}
                  onClick={() => onOpenToken(CHAIN.TORO_MINT, 'mint')}
                >
                  Buy toroSOL
                </button>
              </div>
            ) : (
              <div className="d4-holding-list">
                {data.holdings.map((h: PortfolioHoldingItem) => (
                  <div
                    key={h.mint}
                    className="d4-holding-row"
                    role="button"
                    tabIndex={0}
                    style={{ cursor: 'pointer' }}
                    onClick={() => onOpenToken(h.mint === CHAIN.WSOL_MINT ? CHAIN.TORO_MINT : h.mint, 'trade')}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        onOpenToken(h.mint === CHAIN.WSOL_MINT ? CHAIN.TORO_MINT : h.mint, 'trade')
                      }
                    }}
                  >
                    <div className="d4-holding-id">
                      <TokenAvatar
                        src={h.imageUrl}
                        mint={h.mint}
                        symbol={h.symbol}
                        name={h.name}
                        className="d4-avatar-xs"
                      />
                      <div>
                        <div className="d4-pill-pair" style={{ gap: 6 }}>
                          <strong className="d4-card-sym">{h.symbol}</strong>
                          {h.floorGainPct !== null && h.floorGainPct > 0 && (
                            <span className="micro-tag green">+{h.floorGainPct.toFixed(1)}%</span>
                          )}
                          {(h.wrapDepth ?? 0) >= 1 && (
                            <span className="micro-tag cyan">Wrapped</span>
                          )}
                        </div>
                        <div className="d4-card-kind">{h.balance.toFixed(4)} {h.symbol}</div>
                        {h.mint !== CHAIN.WSOL_MINT && <RoundTripRisk mint={h.mint} compact />}
                      </div>
                    </div>

                    <div className="d4-holding-spark">
                      <MiniSpark points={h.sparkline} idKey={h.mint} />
                    </div>

                    <div className="d4-holding-val">
                      <strong>{show(h.floorValueSol, (n) => n.toFixed(4))} SOL</strong>
                      <small>{formatUsd(h.floorValueUsd)}</small>
                    </div>

                    <div className="d4-holding-acts" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        className="d4-open-btn"
                        onClick={() =>
                          onOpenRouter(
                            CHAIN.WSOL_MINT,
                            h.mint === CHAIN.WSOL_MINT ? CHAIN.TORO_MINT : h.mint,
                          )
                        }
                        title={`Quick swap ${h.symbol}`}
                      >
                        <ArrowRightLeft size={12} /> Trade
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Compact Recent Wallet Activity */}
          {data.recentActivity.length > 0 && (
            <section className="card d4-activity-card">
              <div className="d4-sec-h">
                <Flame size={15} style={{ color: 'var(--gold)' }} />
                <strong>Recent Activity</strong>
              </div>
              <div className="d4-feed-list">
                {data.recentActivity.slice(0, 6).map((ev) => (
                  <a
                    key={ev.sig}
                    className="d4-feed-row"
                    href={`https://solscan.io/tx/${ev.sig}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <span className="d4-feed-kind" style={{ color: 'var(--gold)' }}>{ev.kind}</span>
                    <span className="d4-feed-detail">{ev.detail || ev.label}</span>
                    {ev.toroBurned > 0 && <span className="d4-feed-burn">-{ev.toroBurned.toFixed(4)}</span>}
                    <span className="d4-feed-time">{timeAgo(ev.blockTime)}</span>
                    <ExternalLink size={11} style={{ color: 'var(--muted)', flexShrink: 0 }} />
                  </a>
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </section>
  )
}
