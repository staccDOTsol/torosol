import { byKnownDesc, derive, show } from '../lib/nullable'
import { useMemo, useState } from 'react'
import { ExternalLink, Flame } from 'lucide-react'
import { LINKS, shortAddr } from '../lib/constants'
import type { ArenaState, HolderEntry } from '../lib/types'

type LeaderboardFilter = 'active_humans' | 'all_time_humans' | 'vaults_and_op'

function formatCompactApr(aprPct: number): string {
  if (!Number.isFinite(aprPct)) return 'EARLY (<6h)'
  const sign = aprPct >= 0 ? '+' : ''
  const abs = Math.abs(aprPct)
  if (abs >= 1_000_000) return `${sign}${(aprPct / 1_000_000).toFixed(1)}M% APR`
  if (abs >= 100_000) return `${sign}${Math.round(aprPct / 1_000)}K% APR`
  return `${sign}${Math.round(aprPct).toLocaleString('en-US')}% APR`
}

function formatSignedSol(val: number): string {
  if (!Number.isFinite(val)) return '0.000 SOL'
  const sign = val >= 0 ? '+' : ''
  return `${sign}${val.toFixed(3)} SOL`
}

function formatHoldAge(days?: number): string {
  if (days === undefined || !Number.isFinite(days) || days <= 0) return '<1h'
  if (days < 1) return `${Math.max(1, Math.round(days * 24))}h`
  return `${days.toFixed(1)}d`
}

function resolveRole(h: HolderEntry): 'human' | 'operator' | 'vault' {
  if (h.role) return h.role
  if (h.isPool) return 'vault'
  if (h.isOperator) return 'operator'
  return 'human'
}

interface HolderLeaderboardProps {
  state: ArenaState | null
  navSol: number | null
}

export function HolderLeaderboard({ state, navSol }: HolderLeaderboardProps) {
  const worth = (h: { solValue?: number | null; amount: number }) => h.solValue ?? derive([navSol], (n) => h.amount * n)
  const [filter, setFilter] = useState<LeaderboardFilter>('active_humans')

  const allEntries: HolderEntry[] = useMemo(() => {
    if (state?.holderLeaderboard?.entries && state.holderLeaderboard.entries.length > 0) {
      return state.holderLeaderboard.entries
    }
    return state?.holders ?? []
  }, [state])

  const summary = state?.holderSummary ?? state?.holderLeaderboard?.summary ?? null

  const counts = useMemo(() => {
    let activeHumans = 0
    let allHumans = 0
    let vaultsAndOp = 0
    for (const e of allEntries) {
      const role = resolveRole(e)
      if (role === 'human') {
        allHumans += 1
        if (e.amount > 0.000001) activeHumans += 1
      } else {
        vaultsAndOp += 1
      }
    }
    return {
      activeHumans: summary?.activeHumans ?? activeHumans,
      allHumans: summary?.totalHumans ?? allHumans,
      exitedHumans: summary?.exitedHumans ?? Math.max(0, allHumans - activeHumans),
      allWithVaults: activeHumans + vaultsAndOp,
    }
  }, [allEntries, summary])

  const visibleEntries = useMemo(() => {
    if (filter === 'active_humans') {
      return allEntries
        .filter((e) => resolveRole(e) === 'human' && e.amount > 0.000001)
        .sort((a, b) => byKnownDesc(worth(a), worth(b)))
    }
    if (filter === 'all_time_humans') {
      return allEntries
        .filter((e) => resolveRole(e) === 'human')
        .sort((a, b) => (b.totalPnlSol ?? 0) - (a.totalPnlSol ?? 0) || b.amount - a.amount)
    }
    return allEntries
      .filter((e) => e.amount > 0.000001 || resolveRole(e) === 'vault' || resolveRole(e) === 'operator')
      .sort((a, b) => b.amount - a.amount || (b.totalPnlSol ?? 0) - (a.totalPnlSol ?? 0))
  }, [allEntries, filter, navSol])

  return (
    <div className="card holder-lb-card">
      <div className="sec-head" style={{ marginBottom: 4 }}>
        <div className="sec-title">
          <Flame size={18} style={{ color: 'var(--gold)' }} />
          <span>LIVE HOLDER LEADERBOARD ({visibleEntries.length})</span>
        </div>
        <a
          className="copy-mini"
          href={LINKS.SOLSCAN_MINT}
          target="_blank"
          rel="noreferrer"
          style={{ textDecoration: 'none' }}
        >
          ALL ON SOLSCAN <ExternalLink size={11} />
        </a>
      </div>

      <div className="holder-lb-subtitle">
        True Sanctum NAV value &amp; on-chain Avg Entry / Avg Exit (not broken DEX-spot or % supply)
      </div>

      {/* View Toggle Bar */}
      <div className="holder-lb-toggles" role="tablist" aria-label="Holder leaderboard view">
        <button
          type="button"
          role="tab"
          aria-selected={filter === 'active_humans'}
          className={`holder-lb-tab ${filter === 'active_humans' ? 'active' : ''}`}
          onClick={() => setFilter('active_humans')}
        >
          ACTIVE HUMANS ({counts.activeHumans})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={filter === 'all_time_humans'}
          className={`holder-lb-tab ${filter === 'all_time_humans' ? 'active' : ''}`}
          onClick={() => setFilter('all_time_humans')}
        >
          ALL-TIME ({counts.allHumans})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={filter === 'vaults_and_op'}
          className={`holder-lb-tab ${filter === 'vaults_and_op' ? 'active' : ''}`}
          onClick={() => setFilter('vaults_and_op')}
        >
          + VAULTS &amp; OP ({counts.allWithVaults})
        </button>
      </div>

      {/* Compact Human Summary Strip */}
      {summary && (
        <div className="holder-lb-summary">
          <span>
            Humans: <strong style={{ color: '#fff' }}>{summary.activeHumans} active</strong> · {summary.exitedHumans}{' '}
            exited
          </span>
          <span>
            Holdings: <strong className="gold">{summary.totalHumanSolValue.toFixed(2)} SOL</strong> (
            {summary.totalHumanToro.toFixed(2)} toro)
          </span>
          <span>
            Avg Entry: <strong style={{ color: '#fff' }}>{summary.humanWeightedAvgEntryNavSol.toFixed(4)}</strong>
          </span>
          <span>
            Net Profit:{' '}
            <strong className={summary.totalHumanPnlSol >= 0 ? 'pos' : 'neg'}>
              {formatSignedSol(summary.totalHumanPnlSol)}
            </strong>
          </span>
        </div>
      )}

      {/* Holder Rows */}
      <div className="holder-lb-list">
        {visibleEntries.length === 0 ? (
          <div className="holder-lb-empty">
            {!state
              ? 'Loading on-chain holder ledger...'
              : filter === 'active_humans'
                ? '0 active human positions'
                : filter === 'all_time_humans'
                  ? '0 historical human positions'
                  : '0 active vault or operator positions'}
          </div>
        ) : (
          visibleEntries.map((h, idx) => {
            const role = resolveRole(h)
            const isVault = role === 'vault'
            const isOp = role === 'operator'
            const isActive = h.amount > 0.000001
            const solVal = h.solValue ?? derive([navSol], (n) => h.amount * n)
            const avgEntry = h.avgEntryNavSol ?? null
            const avgExit = h.avgExitNavSol ?? null
            const isOg = role === 'human' && avgEntry !== null && avgEntry > 0 && avgEntry <= 1.05
            const isDiamond = role === 'human' && h.status === 'holding' && (h.outCount ?? 0) === 0
            const isPartial = role === 'human' && h.status === 'partial'
            const isExited = role === 'human' && (!isActive || h.status === 'exited')
            const pnlSol = h.totalPnlSol ?? 0
            const retPct = h.totalReturnPct ?? 0
            const aprReady =
              h.aprStatus !== 'early' &&
              h.simpleAprPct !== null &&
              h.simpleAprPct !== undefined &&
              Number.isFinite(h.simpleAprPct)

            return (
              <div
                key={`${h.owner}-${h.ata || idx}`}
                className={`holder-lb-row ${isVault ? 'is-vault' : ''} ${isExited ? 'is-exited' : ''}`}
              >
                {/* Col 1: Rank + Owner + Badges + Entry->Exit */}
                <div className="holder-lb-id">
                  <div className="holder-lb-id-top">
                    <span className={`holder-lb-rank ${idx < 3 ? 'top' : ''}`}>#{idx + 1}</span>
                    <a
                      href={`https://solscan.io/account/${h.owner}`}
                      target="_blank"
                      rel="noreferrer"
                      className="holder-lb-addr"
                      title={h.owner}
                    >
                      {shortAddr(h.owner, 5)}
                    </a>
                    {isOg && <span className="hl-badge hl-og">OG</span>}
                    {isDiamond && <span className="hl-badge hl-diamond">DIAMOND</span>}
                    {isPartial && <span className="hl-badge hl-partial">PARTIAL</span>}
                    {isExited && <span className="hl-badge hl-exited">EXITED</span>}
                    {isOp && <span className="hl-badge hl-op">OPERATOR</span>}
                    {isVault && <span className="hl-badge hl-vault">ORCA VAULT</span>}
                  </div>
                  <div className="holder-lb-id-sub">
                    {isVault ? (
                      <span>{h.vaultLabel || h.label || 'Orca Whirlpool Vault'}</span>
                    ) : isExited ? (
                      <span>
                        In <strong>{show(avgEntry, (n) => n.toFixed(4))}</strong> -&gt; Out{' '}
                        <strong>{show(avgExit, (n) => n.toFixed(4))}</strong> · {formatHoldAge(h.holdDays)}
                      </span>
                    ) : avgExit !== null && (h.totalOutToro ?? 0) > 0.000001 ? (
                      <span>
                        In <strong>{show(avgEntry, (n) => n.toFixed(4))}</strong> -&gt; Out <strong>{avgExit.toFixed(4)}</strong> ·{' '}
                        {formatHoldAge(h.holdDays)}
                      </span>
                    ) : (
                      <span>
                        In <strong>{show(avgEntry, (n) => n.toFixed(4))}</strong> -&gt; Holding · {formatHoldAge(h.holdDays)}
                      </span>
                    )}
                  </div>
                </div>

                {/* Col 2: True SOL Value + toroSOL bag */}
                <div className="holder-lb-val">
                  {isActive ? (
                    <>
                      <div className="holder-lb-sol">{show(solVal, (n) => n.toFixed(3))} SOL</div>
                      <div className="holder-lb-toro">{h.amount.toFixed(4)} toro</div>
                    </>
                  ) : (
                    <>
                      <div className="holder-lb-sol muted">Exited</div>
                      <div className="holder-lb-toro">{(h.totalInToro ?? 0).toFixed(3)} vol</div>
                    </>
                  )}
                </div>

                {/* Col 3: PnL + Personal APR */}
                <div className="holder-lb-pnl">
                  {isVault ? (
                    <>
                      <div className="holder-lb-pnl-val cyan">{h.pct.toFixed(2)}% supply</div>
                      <div className="holder-lb-apr muted">{isActive ? 'Active LP' : 'Idle Vault'}</div>
                    </>
                  ) : (
                    <>
                      <div className={`holder-lb-pnl-val ${pnlSol >= 0 ? 'pos' : 'neg'}`}>
                        {formatSignedSol(pnlSol)} ({retPct >= 0 ? '+' : ''}
                        {retPct.toFixed(1)}%)
                      </div>
                      <div className={`holder-lb-apr ${aprReady ? 'gold' : 'muted'}`}>
                        {aprReady ? formatCompactApr(h.simpleAprPct as number) : 'EARLY (<6h)'}
                      </div>
                    </>
                  )}
                </div>
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}
