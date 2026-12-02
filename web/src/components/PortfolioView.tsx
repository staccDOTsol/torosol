import { useEffect, useState } from 'react'
import {
  ArrowRightLeft,
  ArrowUpRight,
  Check,
  Crown,
  ExternalLink,
  Flame,
  RefreshCw,
  Search,
  Share2,
  Shield,
  TrendingUp,
  Wallet,
  Zap,
} from 'lucide-react'
import { fetchPortfolio } from '../lib/api'
import { CHAIN, formatUsd, shortAddr, timeAgo } from '../lib/constants'
import { buildAbsoluteShareUrl, isLikelyPubkey } from '../lib/router'
import type { PortfolioHoldingItem, PortfolioResponse } from '../lib/types'
import { Odometer } from './Odometer'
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
  const vals = Array.isArray(points) && points.length >= 2 ? points : [1, 1.55, 2.36]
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
  onOpenShieldWrap,
  onOpenRouter,
}: PortfolioViewProps) {
  const activeWallet = routeWallet || connectedWallet || null
  const [searchInput, setSearchInput] = useState(routeWallet || '')
  const [data, setData] = useState<PortfolioResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [tickKey, setTickKey] = useState(0)
  const [refreshNonce, setRefreshNonce] = useState(0)

  useEffect(() => {
    setSearchInput(routeWallet || '')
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
        setTickKey((k) => k + 1)
      })
      .catch((e: any) => {
        if (e?.name !== 'AbortError') setError(e?.message || 'Could not load locker')
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false)
      })
    return () => ctrl.abort()
  }, [activeWallet, refreshNonce])

  const submitInspect = (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = searchInput.trim()
    if (isLikelyPubkey(trimmed)) onSelectWallet(trimmed)
  }

  const copyCrownLink = () => {
    if (!activeWallet) return
    const url = buildAbsoluteShareUrl(`/portfolio/${activeWallet}`)
    navigator.clipboard?.writeText(url).catch(() => {})
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1500)
  }

  const sum = data?.summary

  return (
    <section className="d4-locker-shell" aria-label="Locker and Crown Stats">
      {/* Top Wallet Switcher Bar */}
      <div className="card d4-locker-bar">
        <div className="d4-locker-head">
          <div>
            <h1 className="d4-title">Locker &amp; Crown Stats</h1>
            <div className="d4-sub">Live SOL floor value vs holding plain SOL</div>
          </div>
          {activeWallet && (
            <div className="d4-pill-pair">
              <button type="button" className="copy-mini" onClick={copyCrownLink}>
                {copied ? <Check size={12} className="pos" /> : <Share2 size={12} />}
                {copied ? 'Crown Link Copied' : 'Share Crown Link'}
              </button>
              <button
                type="button"
                className="copy-mini"
                disabled={loading}
                onClick={() => setRefreshNonce((n) => n + 1)}
                title="Refresh locker"
                aria-label="Refresh locker"
              >
                <RefreshCw size={12} className={loading ? 'd4-spin' : ''} />
              </button>
            </div>
          )}
        </div>

        <form className="d4-wallet-search" onSubmit={submitInspect}>
          <div className="d4-search-grow">
            <Search size={14} />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Paste any Solana wallet to compare..."
              aria-label="Inspect wallet address"
            />
          </div>
          <button type="submit" className="copy-mini" style={{ padding: '8px 14px' }}>
            Inspect
          </button>
          {!connectedWallet && (
            <button type="button" className="cta-primary d4-cta-glow" style={{ width: 'auto', padding: '8px 16px' }} onClick={onOpenConnectWallet}>
              <Wallet size={14} /> Connect
            </button>
          )}
          <button
            type="button"
            className="copy-mini"
            style={{ padding: '8px 12px' }}
            onClick={() => onSelectWallet(CHAIN.OPERATOR)}
          >
            <Crown size={12} className="gold" /> View #1 Vault
          </button>
        </form>
      </div>

      {/* Empty State (Unconnected & No Route Wallet) */}
      {!activeWallet && (
        <div className="card d4-locker-empty">
          <Crown size={34} style={{ color: 'var(--gold)' }} />
          <h2>Check Your Floor Gain</h2>
          <p className="d4-sub">Connect your wallet or inspect any address to see live floor wins.</p>
          <div className="d4-pill-pair" style={{ justifyContent: 'center', marginTop: 8 }}>
            <button type="button" className="cta-primary d4-cta-glow" style={{ width: 'auto', paddingInline: 22 }} onClick={onOpenConnectWallet}>
              <Wallet size={15} /> Connect Wallet
            </button>
            <button type="button" className="cta-sec" onClick={() => onSelectWallet(CHAIN.OPERATOR)}>
              <Crown size={14} /> Inspect Live Vault (331n)
            </button>
          </div>
        </div>
      )}

      {error && <div className="sim-box bad">{error}</div>}
      {loading && !data && activeWallet && (
        <div className="card d4-empty-row">Scanning live mainnet SPL &amp; Token-2022 accounts for {shortAddr(activeWallet, 5)}...</div>
      )}

      {/* LIVE CROWN SCORE CARD */}
      {data && sum && (
        <>
          <section className="card d4-crown-hero">
            <div className="d4-crown-top">
              <div className="d4-crown-badges">
                <span className="d4-stat-chip gold">
                  <Crown size={13} />
                  {sum.holderRank ? `#${sum.holderRank} / ${sum.totalHolders}` : 'UNRANKED'} · {sum.holderTier}
                </span>
                <span className="d4-stat-chip">
                  {shortAddr(data.wallet, 5)}
                </span>
              </div>
              <span className="d4-floor-badge">
                <TrendingUp size={12} style={{ display: 'inline', verticalAlign: '-2px', marginRight: 4 }} />
                +{sum.vsPlainSolDeltaSol.toFixed(3)} SOL vs Plain SOL
              </span>
            </div>

            <div className="d4-crown-main">
              <div>
                <span className="d4-node-step">GUARANTEED FLOOR VALUE</span>
                <div className="d4-crown-odo">
                  <Odometer value={sum.totalFloorValueSol.toFixed(4)} flashTrigger={tickKey} />
                  <span>SOL</span>
                </div>
                <div className="d4-crown-usd">{formatUsd(sum.totalFloorValueUsd)}</div>
              </div>

              <div className="d4-crown-scores">
                <div className="v2-mini-kpi gold">
                  <span className="v2-mini-lbl">AUTO FLOOR GAIN</span>
                  <strong className="v2-mini-val pos">+{sum.autoFloorGainSol.toFixed(3)} SOL</strong>
                  <span className="v2-mini-sub">+{sum.autoFloorGainPct.toFixed(1)}% vs 1.0</span>
                </div>
                <div className="v2-mini-kpi burn">
                  <span className="v2-mini-lbl">
                    <Flame size={11} style={{ display: 'inline', verticalAlign: '-1px', marginRight: 3 }} />
                    ELIMS BURNED
                  </span>
                  <strong className="v2-mini-val">{sum.totalToroBurned.toFixed(3)}</strong>
                  <span className="v2-mini-sub">{sum.burnsCount} burns</span>
                </div>
                <div className="v2-mini-kpi">
                  <span className="v2-mini-lbl">
                    <Zap size={11} style={{ display: 'inline', verticalAlign: '-1px', marginRight: 3, color: 'var(--cyan)' }} />
                    BOUNTIES
                  </span>
                  <strong className="v2-mini-val" style={{ color: 'var(--cyan)' }}>+{sum.keeperBountiesSol.toFixed(4)} SOL</strong>
                  <span className="v2-mini-sub">{sum.cranksCount} cranks</span>
                </div>
              </div>
            </div>

            {/* Dynamic Visual Allocation Bar Infographic */}
            {data.allocation.length > 0 && (
              <div className="d4-alloc-wrap">
                <div className="d4-split-bar">
                  {data.allocation.map((seg) => (
                    <div
                      key={`${seg.symbol}-${seg.mint}`}
                      className="d4-seg"
                      style={{
                        width: `${Math.max(4, seg.pct)}%`,
                        background: seg.color || '#ffb800',
                        color: '#050508',
                      }}
                      title={`${seg.symbol}: ${seg.pct.toFixed(1)}%`}
                    >
                      {seg.pct >= 14 ? `${seg.symbol} ${seg.pct.toFixed(0)}%` : ''}
                    </div>
                  ))}
                </div>
                <div className="d4-split-legend">
                  {data.allocation.map((seg) => (
                    <span key={`leg-${seg.symbol}-${seg.mint}`}>
                      <i style={{ background: seg.color || '#ffb800' }} />
                      {seg.symbol} {seg.pct.toFixed(1)}% ({seg.valueSol.toFixed(3)} SOL)
                    </span>
                  ))}
                </div>
              </div>
            )}
          </section>

          {/* Clean Visual Holding Rows */}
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
                  Drop In Now
                </button>
              </div>
            ) : (
              <div className="d4-holding-list">
                {data.holdings.map((h: PortfolioHoldingItem) => (
                  <div key={h.mint} className="d4-holding-row">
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
                          {h.floorGainPct > 0 && (
                            <span className="micro-tag green">+{h.floorGainPct.toFixed(1)}%</span>
                          )}
                          {(h.wrapDepth ?? 0) >= 1 && (
                            <span className="micro-tag cyan">SHIELD x{h.wrapDepth}</span>
                          )}
                        </div>
                        <div className="d4-card-kind">{h.balance.toFixed(4)} {h.symbol}</div>
                      </div>
                    </div>

                    <div className="d4-holding-spark">
                      <MiniSpark points={h.sparkline} idKey={h.mint} />
                    </div>

                    <div className="d4-holding-val">
                      <strong>{h.floorValueSol.toFixed(4)} SOL</strong>
                      <small>{formatUsd(h.floorValueUsd)}</small>
                    </div>

                    <div className="d4-holding-acts">
                      <button
                        type="button"
                        className="copy-mini"
                        onClick={() =>
                          onOpenRouter(
                            CHAIN.WSOL_MINT,
                            h.mint === CHAIN.WSOL_MINT ? CHAIN.TORO_MINT : h.mint,
                          )
                        }
                        title={`Quick swap ${h.symbol} without leaving Locker`}
                      >
                        <ArrowRightLeft size={11} style={{ color: 'var(--gold)' }} /> Swap
                      </button>
                      <button
                        type="button"
                        className="copy-mini"
                        onClick={() => onOpenToken(h.mint === CHAIN.WSOL_MINT ? CHAIN.TORO_MINT : h.mint, 'trade')}
                      >
                        Chart <ArrowUpRight size={11} />
                      </button>
                      {h.mint !== CHAIN.WSOL_MINT && (
                        <button
                          type="button"
                          className="copy-mini"
                          onClick={() => onOpenRouter(h.mint, CHAIN.WSOL_MINT)}
                        >
                          Exit
                        </button>
                      )}
                      <button
                        type="button"
                        className="copy-mini"
                        onClick={() => onOpenShieldWrap(h.mint)}
                        title="Stack PR #694 Shield Wrap"
                      >
                        <Shield size={11} /> +1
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
                <strong>Your Elim &amp; Crank History</strong>
              </div>
              <div className="d4-feed-list">
                {data.recentActivity.slice(0, 8).map((ev) => (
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
