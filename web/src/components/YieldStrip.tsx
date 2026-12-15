import { show } from '../lib/nullable'
import { Flame, Sparkles, TrendingUp, Users } from 'lucide-react'
import type { ArenaState, YieldMetrics } from '../lib/types'

const FIRST_MINT_FALLBACK_UNIX = 1795549227
const FIRST_MINT_FALLBACK_ISO = '2026-11-24T19:40:27.000Z'

function formatLog10Mult(log10Val: number): string {
  if (!Number.isFinite(log10Val) || log10Val <= 0) return '1.0x'
  if (log10Val < 3) return `${Math.pow(10, log10Val).toFixed(1)}x`
  if (log10Val < 6) return `${(Math.pow(10, log10Val) / 1e3).toFixed(1)}K x`
  if (log10Val < 9) return `${(Math.pow(10, log10Val) / 1e6).toFixed(1)}M x`
  if (log10Val < 12) return `${(Math.pow(10, log10Val) / 1e9).toFixed(1)}B x`
  const exp = Math.floor(log10Val)
  const mant = Math.pow(10, log10Val - exp)
  return `${mant.toFixed(1)}e${exp}x`
}

function formatWhole(n: number): string {
  if (!Number.isFinite(n)) return '0'
  return Math.round(n).toLocaleString('en-US')
}

function computeFallbackYield(navSol: number | null): YieldMetrics | null {
  if (navSol === null) return null
  const nowSec = Math.floor(Date.now() / 1000)
  const elapsedDays = Math.max(0.25, (nowSec - FIRST_MINT_FALLBACK_UNIX) / 86400)
  const safeNav = navSol
  const gainPct = (safeNav - 1) * 100
  const simpleDailyPct = gainPct / elapsedDays
  const simpleAprPct = (safeNav - 1) * (365 / elapsedDays) * 100
  const simpleAnnualMult = 1 + (safeNav - 1) * (365 / elapsedDays)
  const compoundDailyPct = (Math.pow(safeNav, 1 / elapsedDays) - 1) * 100
  const compound30dMult = Math.pow(safeNav, 30 / elapsedDays)
  const compoundAnnualLog10 = (365 / elapsedDays) * Math.log10(safeNav)
  const netDirectGainPct = (safeNav * 0.995 - 1) * 100
  const netDirectSimpleAprPct = (safeNav * 0.995 - 1) * (365 / elapsedDays) * 100
  const vsStakingMultiple = simpleAprPct / 7.0
  return {
    firstMintUnixSec: FIRST_MINT_FALLBACK_UNIX,
    firstMintIso: FIRST_MINT_FALLBACK_ISO,
    elapsedDays,
    gainPct,
    simpleDailyPct,
    simpleAprPct,
    simpleAnnualMult,
    compoundDailyPct,
    compound30dMult,
    compoundAnnualLog10,
    netDirectGainPct,
    netDirectSimpleAprPct,
    vsStakingMultiple,
  }
}

interface YieldStripProps {
  state: ArenaState | null
  navSol: number | null
  solUsd: number | null
}

export function YieldStrip({ state, navSol, solUsd }: YieldStripProps) {
  const ym = state?.hero?.yieldMetrics ?? computeFallbackYield(navSol)
  const summary = state?.holderSummary ?? state?.holderLeaderboard?.summary ?? null

  const totalHumanPnlSol = summary?.totalHumanPnlSol ?? 0
  const realizedPnlSol = summary?.totalHumanRealizedPnlSol ?? 0
  const unrealizedPnlSol = summary?.totalHumanUnrealizedPnlSol ?? 0
  const totalHumans = summary?.totalHumans ?? 0
  const activeHumans = summary?.activeHumans ?? 0
  const supplyDrift = state?.backing.supplyDrift ?? null
  const driftLabel = supplyDrift === null ? 'drift —' : Math.abs(supplyDrift) < 0.0001 ? '0 drift' : `${supplyDrift.toFixed(4)} drift`

  if (!ym) {
    return (
      <section className="card yield-strip-card section-gap" aria-label="Since First Mint Real NAV Yield">
        <span className="micro-tag">NAV UNAVAILABLE</span>
      </section>
    )
  }

  return (
    <section className="card yield-strip-card section-gap" aria-label="Since First Mint Real NAV Yield">
      <div className="yield-strip-head">
        <div className="yield-strip-title">
          <TrendingUp size={15} style={{ color: 'var(--emerald)' }} />
          <span>SINCE FIRST MINT: REAL ON-CHAIN NAV YIELD (SIMPLE APR VS COMPOUNDING APY)</span>
        </div>
        <div className="yield-strip-pill">
          <span>GENESIS: NOV 24</span>
          <span className="yield-strip-sep">|</span>
          <span>1.0000 -&gt; {show(navSol, (n) => n.toFixed(4))} SOL</span>
        </div>
      </div>

      <div className="yield-strip-grid">
        {/* Tile 1: Since First Mint */}
        <div className="yield-tile yield-tile-emerald">
          <div className="yield-tile-label">
            <Flame size={12} style={{ color: 'var(--emerald)' }} />
            <span>SINCE FIRST MINT ({ym.elapsedDays.toFixed(2)}d)</span>
          </div>
          <div className="yield-tile-val pos">
            +{ym.gainPct.toFixed(2)}% <span className="yield-tile-unit">in SOL</span>
          </div>
          <div className="yield-tile-sub">
            Nov 24 -&gt; Live · +{ym.simpleDailyPct.toFixed(2)}%/d linear
          </div>
        </div>

        {/* Tile 2: Simple APR */}
        <div className="yield-tile yield-tile-gold">
          <div className="yield-tile-label">
            <Sparkles size={12} style={{ color: 'var(--gold)' }} />
            <span>SIMPLE APR (LINEAR 365D)</span>
          </div>
          <div className="yield-tile-val gold">+{formatWhole(ym.simpleAprPct)}% APR</div>
          <div className="yield-tile-sub">
            {ym.simpleAnnualMult.toFixed(1)}x/yr · ~{formatWhole(ym.vsStakingMultiple)}x SOL staking · +{formatWhole(ym.netDirectSimpleAprPct)}% net of exit
          </div>
        </div>

        {/* Tile 3: Compounding APY */}
        <div className="yield-tile yield-tile-cyan">
          <div className="yield-tile-label">
            <TrendingUp size={12} style={{ color: 'var(--cyan)' }} />
            <span>COMPOUNDING APY (+{ym.compoundDailyPct.toFixed(2)}%/d)</span>
          </div>
          <div className="yield-tile-val cyan">{ym.compound30dMult.toFixed(2)}x / 30d</div>
          <div className="yield-tile-sub">
            Math 365d: ~{formatLog10Mult(ym.compoundAnnualLog10)} at current pace
          </div>
        </div>

        {/* Tile 4: Human Holders Profit */}
        <div className="yield-tile yield-tile-profit">
          <div className="yield-tile-label">
            <Users size={12} style={{ color: 'var(--emerald)' }} />
            <span>HUMAN HOLDERS PROFIT</span>
          </div>
          <div className={`yield-tile-val ${totalHumanPnlSol >= 0 ? 'pos' : 'neg'}`}>
            {totalHumanPnlSol >= 0 ? '+' : ''}
            {totalHumanPnlSol.toFixed(2)} SOL
            {solUsd !== null && totalHumanPnlSol > 0 ? (
              <span className="yield-tile-unit"> (~${Math.round(totalHumanPnlSol * solUsd)})</span>
            ) : null}
          </div>
          <div className="yield-tile-sub">
            {summary
              ? `Real +${realizedPnlSol.toFixed(2)} · Unreal +${unrealizedPnlSol.toFixed(2)} · ${totalHumans} wallets (${activeHumans} active) · ${driftLabel}`
              : `100% SOL backed · ${driftLabel}`}
          </div>
        </div>
      </div>

      <div className="yield-strip-footnote">
        Realized on-chain floor climb since Nov 24; future growth depends on live fee burns and staking yield.
      </div>
    </section>
  )
}
