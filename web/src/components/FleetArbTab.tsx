import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { ChevronDown, ExternalLink, Layers, Lock, Radio, RefreshCw, Sliders, Zap } from 'lucide-react'
import { formatUsd, shortAddr, timeAgo } from '../lib/constants'
import {
  fleetAnnouncement, fleetCounts, fleetNav, fleetStatus, listedPositions, readFleetSnapshot, reportedFills, reportedNavHistory,
  reportedPoolTvl, signedActions, withPoolNames,
} from '../lib/fleetDisplay'
import type { ArenaState, FleetTelemetryPayload, FleetViewKey, LaunchedAssetItem, TokenActionKey } from '../lib/types'
import { DynamicFleetmap } from './DynamicFleetmap'
import { NavCurveChart } from './NavCurveChart'

interface FleetArbTabProps {
  fleet: FleetTelemetryPayload | null
  state: ArenaState | null
  loading: boolean
  error: string | null
  /** Required, so the page cannot quietly go back to trusting the visitor's clock. */
  clockOffsetMs: number
  onRefresh: () => void
  lpSection?: ReactNode
  subview?: FleetViewKey
  selectedRigPool?: string | null
  assets?: LaunchedAssetItem[]
  indexerRigs?: Array<{ id: string; pair: string; pool: string }>
  /** Still passed by App. It has a built-in minimum of 51, so it is never displayed here. */
  totalToroRigs?: number
  onChangeSubview?: (v: FleetViewKey) => void
  onSelectRig?: (pool: string | null) => void
  onOpenToken?: (mint: string, action?: TokenActionKey) => void
  onOpenCreate?: () => void
  walletAddress?: string | null
  walletConnected?: boolean
  onOpenConnectWallet?: () => void
  onSignAndBroadcast?: (unsignedTxBase64: string) => Promise<string>
}

function AccountLink({ address }: { address: string }) {
  return (
    <a href={`https://solscan.io/account/${address}`} target="_blank" rel="noreferrer" style={{ color: 'var(--cyan)', textDecoration: 'none' }}>
      {shortAddr(address, 4)} <ExternalLink size={10} style={{ display: 'inline' }} />
    </a>
  )
}

const Unavailable = ({ children }: { children: ReactNode }) => (
  <div className="sim-box" style={{ textAlign: 'center', color: 'var(--muted)' }}>{children}</div>
)

export function FleetArbTab({
  fleet,
  state,
  loading,
  error,
  clockOffsetMs,
  onRefresh,
  lpSection,
  subview = 'map',
  selectedRigPool = null,
  assets = [],
  indexerRigs = [],
  onChangeSubview,
  onSelectRig,
  onOpenToken,
  onOpenCreate,
  walletAddress,
  walletConnected,
  onOpenConnectWallet,
  onSignAndBroadcast,
}: FleetArbTabProps) {
  const [opsOpen, setOpsOpen] = useState(subview === 'dials')
  const [search, setSearch] = useState('')
  useEffect(() => {
    if (subview === 'dials') setOpsOpen(true)
  }, [subview])

  // Readings must expire even when no new response arrives to trigger a render.
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 5_000)
    return () => window.clearInterval(timer)
  }, [])
  // A reply can arrive between ticks and must not look like it came from the future.
  const at = Math.max(now, Date.now()) + clockOffsetMs

  const snapshot = withPoolNames(readFleetSnapshot(fleet, !!error, at), indexerRigs)
  const counts = fleetCounts(snapshot)
  const nav = fleetNav(state, fleet, snapshot, at)
  const status = fleetStatus(snapshot, loading, at)
  const fills = reportedFills(fleet, at).slice(0, 20)
  const actions = signedActions(fleet).slice(0, 6)
  const positions = listedPositions(fleet)
  const poolTvl = useMemo(() => reportedPoolTvl(fleet), [fleet])
  const navPoints = useMemo(() => reportedNavHistory(fleet, Date.now() + clockOffsetMs), [fleet, clockOffsetMs])

  const q = search.trim().toLowerCase()
  const pools = (snapshot?.pools ?? []).filter((p) => !q || p.pair.toLowerCase().includes(q) || p.pool.toLowerCase().includes(q))

  return (
    <div className="v2-fleet-page">
      <DynamicFleetmap
        snapshot={snapshot}
        counts={counts}
        nav={nav}
        poolTvl={poolTvl}
        status={status}
        announcement={fleetAnnouncement(snapshot, loading)}
        loading={loading}
        onRefresh={onRefresh}
        state={state}
        assets={assets}
        indexerRigs={indexerRigs}
        subview={subview}
        selectedRigPool={selectedRigPool}
        onChangeSubview={(v) => onChangeSubview?.(v)}
        onSelectRig={(pool) => onSelectRig?.(pool)}
        onOpenToken={(mint, act) => onOpenToken?.(mint, act)}
        onOpenCreate={() => onOpenCreate?.()}
        renderPolWalletSlot={() => lpSection ?? null}
        walletAddress={walletAddress}
        walletConnected={walletConnected}
        onOpenConnectWallet={onOpenConnectWallet}
        onSignAndBroadcast={onSignAndBroadcast}
        onRefreshAfterTx={onRefresh}
      />

      <div className="card d4-proofs-drawer section-gap">
        <button type="button" className="d4-drawer-sum" aria-expanded={opsOpen} onClick={() => setOpsOpen((v) => !v)}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <Sliders size={15} style={{ color: 'var(--cyan)' }} />
            Pool details &amp; LP{snapshot ? ` (${snapshot.pools.length} pools read)` : ''}
          </span>
          <ChevronDown size={15} />
        </button>
        {opsOpen && (
          <div className="d4-proofs-inner">
            <section className="card fleet-pools">
              <div className="sec-head">
                <div className="sec-title">
                  <Zap size={18} style={{ color: 'var(--emerald)' }} /> POOLS
                </div>
                <div className="tag-row">
                  <span className={`micro-tag ${snapshot && !snapshot.stale ? 'green' : 'gold'}`}>{status}</span>
                  <button type="button" className="copy-mini" onClick={onRefresh} disabled={loading}>
                    <RefreshCw size={11} /> {loading ? 'CHECKING' : 'REFRESH'}
                  </button>
                </div>
              </div>

              {!snapshot ? (
                <Unavailable>{status}</Unavailable>
              ) : (
                <>
                  <div className="fleet-kpi-grid">
                    <div className="fleet-kpi-card accent-cyan">
                      <div className="kpi-label"><span>Active toroSOL pools</span><Layers size={13} className="cyan" /></div>
                      <div className="fleet-kpi-big cyan">{counts.rigs ? `${counts.rigs.active} / ${counts.rigs.read}` : '—'}</div>
                      <div className="kpi-sub">{counts.rigs ? 'of pools read' : 'Unavailable'}</div>
                    </div>
                    <div className="fleet-kpi-card accent-emerald">
                      <div className="kpi-label"><span>At 25% protocol fee</span><Layers size={13} className="pos" /></div>
                      <div className="fleet-kpi-big pos">{counts.rake ? `${counts.rake.max} / ${counts.rake.read}` : '—'}</div>
                      <div className="kpi-sub">{counts.rake ? 'of pools read' : 'Unavailable'}</div>
                    </div>
                    <div className="fleet-kpi-card accent-gold">
                      <div className="kpi-label"><span>Reported fleet TVL</span><Layers size={13} className="gold" /></div>
                      <div className="fleet-kpi-big gold">{formatUsd(fleet?.summary.totalFleetTvlUsd)}</div>
                      <div className="kpi-sub">{fleet?.summary.totalFleetTvlUsd == null ? 'Unavailable' : 'Time not reported'}</div>
                    </div>
                  </div>
                  <div className="filter-bar" style={{ margin: '12px 0' }}>
                    <input
                      type="text"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Filter pair / pool..."
                      aria-label="Filter pools"
                      style={{
                        background: 'rgba(0,0,0,0.45)',
                        border: '1px solid var(--border)',
                        borderRadius: 8,
                        padding: '5px 10px',
                        color: '#fff',
                        fontFamily: 'var(--font-mono)',
                        fontSize: 11.5,
                        width: 190,
                      }}
                    />
                  </div>
                  <div className="pool-table-wrap">
                    <table className="pool-table">
                      <thead>
                        <tr><th>Pool</th><th>Fee</th><th>Rake</th><th>Liquidity</th></tr>
                      </thead>
                      <tbody>
                        {pools.map((p) => (
                          <tr key={p.pool}>
                            <td>
                              <div style={{ fontWeight: 800, color: '#fff' }}>{p.pair}</div>
                              <div style={{ fontSize: 10.5 }}><AccountLink address={p.pool} /></div>
                            </td>
                            <td className="gold" style={{ fontWeight: 700 }}>{Number(p.feeBps.toFixed(2))} bp</td>
                            <td>{p.protoPct == null ? '—' : `${p.protoPct}%`}</td>
                            <td className={p.active && !snapshot.stale ? 'pos' : ''}>
                              {p.active ? (snapshot.stale ? 'Last read active' : 'Active') : 'None in range'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </section>

            <section className="command-split section-gap">
              {/* Same live inputs as the release line. Only the samples are filtered here. */}
              <NavCurveChart
                points={navPoints}
                liveNavSol={nav && !nav.stale ? nav.navSol : null}
                liveNavGainPct={nav?.gainPct ?? null}
                liveTvlSol={nav?.tvlSol ?? null}
                liveFills={Number(fleet?.summary.totalArbFills)}
                velocityBpsPerDay={null /* The producer divides the whole gain by a fixed 5 days. */}
              />
              <div className="card fill-stream-card">
                <div className="sec-head" style={{ marginBottom: 10 }}>
                  <div className="sec-title">
                    <Radio size={18} style={{ color: 'var(--cyan)' }} /> REPORTED FILLS
                  </div>
                </div>
                <div className="fill-stream-list">
                  {fills.length === 0 ? (
                    <Unavailable>Fills unavailable</Unavailable>
                  ) : (
                    fills.map((f, idx) => (
                      <div key={`${f.at}-${f.pool}-${idx}`} className="fill-stream-row">
                        <div className="fill-stream-left">
                          <div className="fill-stream-pair">
                            <strong>{f.pair}</strong>
                            <span className="micro-tag cyan">{f.feeBps == null ? 'Fee —' : `${f.feeBps}bp`}</span>
                          </div>
                          <div className="fill-stream-meta">
                            <AccountLink address={f.pool} />
                            <span>· {timeAgo(Math.floor(f.at / 1000), at)}</span>
                          </div>
                        </div>
                        <div className="fill-stream-right">
                          <div style={{ fontWeight: 800 }}>{f.volUsd == null ? 'Volume —' : `Est. ${formatUsd(f.volUsd)}`}</div>
                          <div style={{ fontSize: 10, color: 'var(--muted)' }}>
                            {f.owedUsd == null ? 'Fees —' : `Fees $${f.owedUsd.toFixed(4)}`}
                          </div>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </section>

            {actions.length > 0 && (
              <section className="card section-gap">
                <div className="sec-title" style={{ marginBottom: 10 }}>TRANSACTIONS</div>
                <div className="data-table">
                  {actions.map((act) => (
                    <div key={act.signature} className="data-row">
                      <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {act.kind} {act.summary}
                      </span>
                      <a href={`https://solscan.io/tx/${act.signature}`} target="_blank" rel="noreferrer" style={{ color: 'var(--gold)', whiteSpace: 'nowrap' }}>
                        TX <ExternalLink size={11} style={{ display: 'inline' }} />
                      </a>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {positions.length > 0 && (
              <section className="card section-gap">
                <div className="sec-title" style={{ marginBottom: 10 }}>
                  <Lock size={18} style={{ color: 'var(--cyan)' }} /> LISTED POSITIONS ({positions.length})
                </div>
                <div className="locked-list">
                  {positions.map((p, i) => (
                    <div key={`${p.mint}-${i}`} className="data-row" style={{ flexWrap: 'wrap' }}>
                      <strong style={{ color: '#fff' }}>{p.pair}</strong>
                      <span>NFT/Mint <AccountLink address={p.mint} /></span>
                      <span>{p.wholePool ? 'Pool TVL' : 'Value'} {formatUsd(p.tvlUsd)} · Owed {formatUsd(p.owedUsd, 3)}</span>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {lpSection && subview !== 'pol' && <section id="orca-lp-opps" className="section-gap">{lpSection}</section>}
          </div>
        )}
      </div>
    </div>
  )
}
