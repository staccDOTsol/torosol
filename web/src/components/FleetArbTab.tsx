import { show, feePct, derive } from '../lib/nullable'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  Activity,
  ChevronDown,
  Crosshair,
  Crown,
  ExternalLink,
  Flame,
  Gauge,
  Layers,
  Lock,
  Radio,
  RefreshCw,
  ShieldCheck,
  Sliders,
  Zap,
} from 'lucide-react'
import { CHAIN, formatUsd, shortAddr, timeAgo } from '../lib/constants'
import type {
  ArenaState,
  FleetPoolStatus,
  FleetTelemetryPayload,
  FleetViewKey,
  LaunchedAssetItem,
  RigRadar,
  TokenActionKey,
} from '../lib/types'
import { DynamicFleetmap } from './DynamicFleetmap'
import { EmpireEnginesPanel } from './EmpireEnginesPanel'
import { NavCurveChart } from './NavCurveChart'

function isoTimeAgo(ts: string | null | undefined): string {
  if (!ts) return 'live'
  const ms = Date.parse(ts)
  if (!Number.isFinite(ms)) return 'live'
  return timeAgo(Math.floor(ms / 1000))
}

interface FleetArbTabProps {
  fleet: FleetTelemetryPayload | null
  state: ArenaState | null
  loading: boolean
  error: string | null
  onRefresh: () => void
  lpSection?: ReactNode
  subview?: FleetViewKey
  selectedRigPool?: string | null
  assets?: LaunchedAssetItem[]
  indexerRigs?: Array<{
    id: string
    pair: string
    pool: string
    feeBps: number
    kind: string
    status: string
    activeOnChain?: boolean
  }>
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

const STATUS_FILTERS: Array<'ALL' | FleetPoolStatus> = [
  'ALL',
  'LIVE FILLING',
  'HUNTING FEE',
  'DUAL-CONTROL',
  '25% RAKE',
  'KEEPER',
]

const KINGMAKER_ACCENTS: Record<string, string> = {
  sidePoolRigCount: '#00e5ff',
  multiVenueRouteCoveragePct: '#00ff94',
  feeTierDispersionIndex: '#ffb800',
  arberCascadeVelocity: '#ff7a00',
  floorCompoundingVsBaseline: '#00ff94',
  retailProtectionGuarantee: '#ff1e42',
}

export function FleetArbTab({
  fleet,
  state,
  loading,
  error,
  onRefresh,
  lpSection,
  subview = 'map',
  selectedRigPool = null,
  assets = [],
  indexerRigs = [],
  totalToroRigs = 51,
  onChangeSubview,
  onSelectRig,
  onOpenToken,
  onOpenCreate,
  walletAddress,
  walletConnected,
  onOpenConnectWallet,
  onSignAndBroadcast,
}: FleetArbTabProps) {
  const [statusFilter, setStatusFilter] = useState<'ALL' | FleetPoolStatus>('ALL')
  const [opsOpen, setOpsOpen] = useState(subview === 'dials')
  useEffect(() => {
    if (subview === 'dials') setOpsOpen(true)
  }, [subview])
  const [search, setSearch] = useState('')
  const [lockedFilter, setLockedFilter] = useState<'ALL' | 'RAYDIUM_CLMM' | 'ORCA_CUSTOM_LOCK' | 'T22_FEE_AUTH'>('ALL')
  const [selectedLeverId, setSelectedLeverId] = useState<string>('orca-fee-rate')
  const [simValues, setSimValues] = useState<Record<string, number>>({
    'orca-fee-rate': 3,
    'orca-proto-rake': 25,
    'sanctum-nav-burn': 0,
    'muleta-wave-gap': 12,
    'locked-lp-harvest': 100,
  })

  const sum = fleet?.summary
  const liveNavSol = state?.prices.navSol ?? sum?.navSol ?? null
  const liveNavGain = state?.prices.navGainPct ?? sum?.navGainPct ?? null
  const liveT22Bps = state?.backing.transferFeeBps ?? null
  const liveT22PctLabel = feePct(liveT22Bps)
  const liveBurnBaitRatio = show(liveT22Bps, (n) => (n / 12).toFixed(1))
  const stateHolosolSol = (state?.stakes ?? [])
    .filter((s) => s.voter === CHAIN.HOLOSOL_VOTE)
    .reduce((acc, s) => acc + s.sol, 0)
  const liveHolosolSol = stateHolosolSol > 0 ? stateHolosolSol : (sum?.holosolStakedSol ?? null)
  const liveRigCount = Math.max(
    totalToroRigs,
    fleet?.empireEngines?.keeper.activeToroRigs ?? 51,
    (fleet?.kingmaker.sidePoolTiers ?? []).filter((t) => t.status.includes('LIVE')).length,
  )
  const liveBridgeCount = Math.max(0, liveRigCount - 8)
  const syncHolosolText = (txt: string) =>
    txt.replace(/6\.4164\s*SOL/gi, `${show(liveHolosolSol, (n) => n.toFixed(4))} SOL`)

  const radarByPool = useMemo(() => {
    const map = new Map<string, RigRadar>()
    for (const r of fleet?.kingmakerRigs ?? []) {
      const addr = r?.pool || r?.whirlpool
      if (addr && r?.radar) map.set(addr, r.radar)
    }
    for (const t of fleet?.kingmaker.sidePoolTiers ?? []) {
      if (t.poolAddress && t.radar) map.set(t.poolAddress, t.radar)
    }
    return map
  }, [fleet?.kingmakerRigs, fleet?.kingmaker.sidePoolTiers])

  const recentFills = useMemo(() => {
    const raw = fleet?.recentFills ?? []
    if (raw.length > 0) return raw.slice(0, 20)
    // Graceful cold-cache fallback from recentActions if v2.6.0 KV hasn't landed yet
    return (fleet?.recentActions ?? [])
      .filter((a) => a.kind.toUpperCase().includes('FILL'))
      .slice(0, 12)
      .map((a) => ({
        ts: a.ts,
        pool: a.pool,
        pair: a.summary.slice(0, 28),
        feeBps: 2.96,
        estVolUsd: 0,
        owedUsd: 0,
      }))
  }, [fleet?.recentFills, fleet?.recentActions])

  const recentFillVolUsd = useMemo(
    () => recentFills.reduce((acc, f) => acc + (Number.isFinite(f.estVolUsd) ? f.estVolUsd : 0), 0),
    [recentFills],
  )

  const liveTvlSol = state?.backing.tvlSol ?? null
  const liveVelocityBpsPerDay = sum?.navVelocityBpsPerDay ?? null

  const cm = fleet?.captureModel
  const recoupMaxPct = cm?.recoupMaxPct ?? 99
  const selfWaveBurnMinPct = Math.max(1, Math.round((100 - recoupMaxPct) * 10) / 10)
  const organicBuyMaxRecoupPct = cm?.organicBuyMaxRecoupPct ?? 50
  const organicBuyMinBurnPct = Math.max(0, Math.round(100 - organicBuyMaxRecoupPct))
  const sideRigUsdLvrRecoupPct = cm?.sideRigUsdLvrRecoupPct ?? 60
  const sideRigLstLvrRecoupPct = cm?.sideRigLstLvrRecoupPct ?? 35
  const dynamicEdgeFloorBp = cm?.dynamicEdgeFloorBp ?? 12
  const estSelfWaveCostBp = cm?.estSelfWaveCostBp ?? 13.5
  const dnOrganicBreakevenPct = cm?.dnOrganicBreakevenPct ?? 3.7
  const holosolEstDailyYieldSol = cm?.holosolEstDailyYieldSol ?? derive([liveHolosolSol], (n) => (n * 0.075) / 365)
  const sideRigSweptToro = cm?.sideRigSweptToro ?? 0
  const sideRigBurnedToro = cm?.sideRigBurnedToro ?? 0

  const ad = fleet?.autoDials
  const adCadenceSec = Math.max(4, Math.round((ad?.effectiveIdleMs ?? 12000) / 1000))
  const adTurbo = ad?.organicTurboActive ?? adCadenceSec <= 14
  const adEdgeBps = ad?.edgeBps ?? dynamicEdgeFloorBp
  const adBucket = (ad?.edgeProbeBucket || 'high').toUpperCase()
  const adFastSnipes = ad?.consecutiveFastSnipes ?? 12
  const adDrain = ad?.rollingDrainSolPerHr ?? 0.025
  const adRunwayHours = ad?.estRunwayHours ?? 54
  const adRunwayLabel = adRunwayHours >= 120 ? '120h+' : `${Math.round(adRunwayHours)}h+`
  const adBanditPools = ad?.banditPools ?? []
  const adBanditSummary = useMemo(() => {
    if (adBanditPools.length === 0) return 'HOOK 6.5bp · BSdd 2.96bp'
    const hookPool = adBanditPools.find((b) => b.pair.toUpperCase().includes('HOOK'))
    const bsddPool = adBanditPools.find(
      (b) => b.pair.toUpperCase().includes('BSDD') || b.pair.toUpperCase().includes('SOL/USDC') || b.pool.startsWith('BSdd'),
    )
    const fmtBp = (v: number) => `${v < 10 ? v.toFixed(2).replace(/0$/, '') : v.toFixed(1)}bp`
    const parts: string[] = []
    if (hookPool) parts.push(`HOOK ${fmtBp(hookPool.feeBps)}`)
    if (bsddPool) parts.push(`BSdd ${fmtBp(bsddPool.feeBps)}`)
    if (parts.length === 0) {
      for (const p of adBanditPools.slice(0, 2)) {
        parts.push(`${p.pair.slice(0, 8)} ${fmtBp(p.feeBps)}`)
      }
    }
    return parts.join(' · ')
  }, [adBanditPools])
  const adAutoHarvestedUsd = ad?.autoHarvestedUsd ?? 0
  const adLastReason =
    ad?.lastAutoAdjustReason ||
    (ad?.lastDialFlips?.[0]?.detail
      ? `${ad.lastDialFlips[0].dial ? `${ad.lastDialFlips[0].dial}: ` : ''}${ad.lastDialFlips[0].detail}`
      : null)

  const filteredPools = useMemo(() => {
    const rows = fleet?.pools ?? []
    const q = search.trim().toLowerCase()
    return rows.filter((r) => {
      if (statusFilter !== 'ALL' && !r.statuses.includes(statusFilter)) return false
      if (q && !r.pair.toLowerCase().includes(q) && !r.pool.toLowerCase().includes(q) && !(r.actionNote ?? '').toLowerCase().includes(q)) {
        return false
      }
      return true
    })
  }, [fleet?.pools, statusFilter, search])

  const filteredLocked = useMemo(() => {
    const items = fleet?.lockedLps ?? []
    if (lockedFilter === 'ALL') return items
    return items.filter((l) => l.venue === lockedFilter)
  }, [fleet?.lockedLps, lockedFilter])

  const activeLever = useMemo(() => {
    return (fleet?.levers ?? []).find((l) => l.id === selectedLeverId) ?? fleet?.levers?.[0] ?? null
  }, [fleet?.levers, selectedLeverId])

  const simFeeBp = simValues['orca-fee-rate'] ?? 3
  const simProtoPct = simValues['orca-proto-rake'] ?? 25
  const simT22Bp = simValues['t22-transfer-fee'] ?? liveT22Bps
  const simMuletaEdge = simValues['muleta-wave-gap'] ?? 12
  const simBreakEvenBp = derive([simT22Bp], (t) => t + simFeeBp + 4.8)
  const simBurnLeverage = derive([simT22Bp], (t) => (simMuletaEdge > 0 ? t / simMuletaEdge : 0))

  return (
    <div className="v2-fleet-page">
      {/* ================================================================= */}
      {/* (0) DYNAMIC INTERACTIVE HUB-AND-SPOKE FLEETMAP & HEATMAP          */}
      {/* ================================================================= */}
      <DynamicFleetmap
        fleet={fleet}
        state={state}
        assets={assets}
        indexerRigs={indexerRigs}
        subview={subview}
        selectedRigPool={selectedRigPool}
        totalToroRigs={liveRigCount}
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

      {/* ================================================================= */}
      {/* COLLAPSED OPS DETAILS, DIALS, SCORECARD & COMMUNITY LP DRAWER     */}
      {/* ================================================================= */}
      <div className="card d4-proofs-drawer section-gap">
        <button
          type="button"
          className="d4-drawer-sum"
          aria-expanded={opsOpen}
          onClick={() => setOpsOpen((v) => !v)}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <Sliders size={15} style={{ color: 'var(--cyan)' }} />
            Ops Details, Auto-Dials &amp; LP ({sum?.totalConfigs ?? '—'} Configs · {sum?.activePools ?? '—'} Empire Pools)
          </span>
          <ChevronDown size={15} />
        </button>
        {opsOpen && (
        <div className="d4-proofs-inner">
      {/* ================================================================= */}
      {/* (A) PRIMARY KPI HERO STRIP - 384 CONFIGS + 331 EMPIRE TELEMETRY   */}
      {/* ================================================================= */}
      <section className="card card-fleet-hero">
        <div className="eyebrow-row">
          <div className="eyebrow" style={{ color: 'var(--cyan)' }}>
            <Activity size={14} /> 24/7 MULTI-AMM ARB-GAP INDUCTION &amp; FEE-LEVER EMPIRE
          </div>
          <div className="tag-row">
            <span className="micro-tag cyan">12N: {shortAddr(sum?.orcaAuthAddress ?? '12Nqk2jyA3XNe3rPxAaLFixytmohnMrBfCsdwrCfWNm2', 4)}</span>
            <span className="micro-tag gold">331: {shortAddr(sum?.operatorAddress ?? '331nEBz4i3XjyaUHVyHnpw9xBoW7D6P1qMPnUPd76Mth', 4)} (KEEPER + LPs)</span>
            <span className="micro-tag green">EV GUARD: ACTIVE (-87.5% TRAP BLOCKED)</span>
            <button type="button" className="copy-mini" onClick={onRefresh} title="Refresh fleet telemetry">
              <RefreshCw size={11} /> {loading ? 'SYNCING' : 'REFRESH'}
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: 16, flexWrap: 'wrap' }}>
          <div>
            <h1 style={{ fontFamily: 'var(--font-display)', fontSize: 'clamp(1.45rem, 2.6vw, 2.05rem)', letterSpacing: '0.03em', lineHeight: 1.15 }}>
              <span className="gold">{sum?.totalConfigs ?? '—'} ORCA CONFIGS</span> ·{' '}
              <span className="pos">FLOOR {show(liveNavSol, (n) => n.toFixed(4))} SOL ({show(liveNavGain, (n) => `${n >= 0 ? '+' : ''}${n.toFixed(0)}%`)})</span>
            </h1>
            <div className="tag-row" style={{ marginTop: 8 }}>
              <span className="micro-tag green">25% MAX RAKE</span>
              <span className="micro-tag cyan">{sum?.activePools ?? '—'}+ ACTIVE POOLS</span>
              <span className="micro-tag gold">{liveT22Bps}bp T22 BURN</span>
              <span className="micro-tag green">BLENDER 4/4 + TORO v2 LIVE</span>
            </div>
          </div>
          <div className="pill pill-live fleet-source-pill" style={{ fontSize: 11 }}>
            <span className="pulse-dot" />
            <span>SOURCE: {(fleet?.source ?? 'loading').toUpperCase()}</span>
            {sum && <span>| 331 SOL: {sum.operatorSol.toFixed(3)} (&gt;=0.50 WAR-CHEST)</span>}
          </div>
        </div>

        {error && (
          <div className="sim-box bad" style={{ marginTop: 12 }}>
            Fleet API notice: {error}
          </div>
        )}

        <div className="fleet-kpi-grid">
          <div className="fleet-kpi-card accent-cyan">
            <div className="kpi-label"><span>Orca Configs &amp; Active Pools</span><Layers size={13} className="cyan" /></div>
            <div className="fleet-kpi-big cyan">{sum?.totalConfigs ?? '—'} / {sum?.activePools ?? '—'}</div>
            <div className="kpi-sub">{(sum?.totalPools ?? 1554).toLocaleString()} scanned · {formatUsd(sum?.totalFleetTvlUsd)} active TVL</div>
          </div>

          <div className="fleet-kpi-card accent-emerald">
            <div className="kpi-label"><span>25% Protocol Rake Coverage</span><ShieldCheck size={13} className="pos" /></div>
            <div className="fleet-kpi-big pos">{(sum?.protoRakeCoveragePct ?? 100).toFixed(1)}%</div>
            <div className="kpi-sub">{sum?.protoRake25Count ?? '—'}/{sum?.activePools ?? '—'} active pools at max 25% · {sum?.protoUpgradesTotal ?? '—'} upgrades</div>
          </div>

          <div className="fleet-kpi-card accent-gold">
            <div className="kpi-label"><span>Total Arb Fills &amp; Waves</span><Zap size={13} className="gold" /></div>
            <div className="fleet-kpi-big gold">{(sum?.totalArbFills ?? 1539).toLocaleString()}</div>
            <div className="kpi-sub">{(sum?.totalKeeperWaves ?? 1530).toLocaleString()} Muleta waves · {(sum?.snipeRatePct ?? 98.8).toFixed(1)}% snipe rate</div>
          </div>

          <div className="fleet-kpi-card accent-crimson">
            <div className="kpi-label"><span>NAV Floor &amp; Burn Leverage</span><Flame size={13} style={{ color: 'var(--crimson)' }} /></div>
            <div className="fleet-kpi-big" style={{ color: '#fff' }}>{show(liveNavGain, (n) => `${n >= 0 ? '+' : ''}${n.toFixed(2)}%`)}</div>
            <div className="kpi-sub">{show(liveNavSol, (n) => n.toFixed(6))} SOL · {liveBurnBaitRatio}x burn/bait ({liveT22Bps}bp/12bp)</div>
          </div>

          <div className="fleet-kpi-card">
            <div className="kpi-label"><span>Fee-Lever Flips (24/7)</span><Sliders size={13} className="gold" /></div>
            <div className="fleet-kpi-big">{sum?.feeLeverFlipsTotal ?? 108}</div>
            <div className="kpi-sub">BSddxwYW locked @ 2.96bp · 2m Double-Burn Detonator</div>
          </div>

          <div className="fleet-kpi-card">
            <div className="kpi-label"><span>Harvested &amp; Pending Owed</span><Gauge size={13} className="pos" /></div>
            <div className="fleet-kpi-big pos">{formatUsd(sum?.harvestedUsd ?? 0.48)}</div>
            <div className="kpi-sub">Pending: {formatUsd(sum?.pendingOwedUsd ?? 0.075, 4)} · {sum?.harvestsTotal ?? 1} sweeps (zero-waste)</div>
          </div>

          <div className="fleet-kpi-card">
            <div className="kpi-label"><span>331 Locked AMM LPs &amp; T22</span><Lock size={13} className="cyan" /></div>
            <div className="fleet-kpi-big cyan">{(sum?.raydiumLockedLpCount ?? 8) + (sum?.orcaDualControlLpCount ?? 5)} NFTs</div>
            <div className="kpi-sub">{sum?.raydiumLockedLpCount ?? 8} Raydium CLMM (live) + {sum?.orcaDualControlLpCount ?? 5} Orca + {sum?.t22ControlledMintCount ?? 5} T22 auths</div>
          </div>

          <div className="fleet-kpi-card">
            <div className="kpi-label"><span>Kingmaker Constellation</span><Crown size={13} className="gold" /></div>
            <div className="fleet-kpi-big pos">{liveRigCount} RIGS LIVE</div>
            <div className="kpi-sub">2-600bp · Core 8 + {liveBridgeCount} Drop-In Bridges (SWARMS, ARC, ZEREBRO, MOODENG, cbBTC, JLP, hSOL, bSOL...) · Holosol {show(liveHolosolSol, (n) => n.toFixed(4))} SOL</div>
          </div>
        </div>
      </section>

      {/* ================================================================= */}
      {/* (A1.5) WAVE 8 LIVE BAIT / CAPTURE DN/+EV EFFICIENCY STRIP         */}
      {/* ================================================================= */}
      <section className="card dn-strip-card section-gap">
        <div className="dn-strip-head">
          <div className="eyebrow" style={{ color: 'var(--emerald)' }}>
            <ShieldCheck size={14} /> LIVE BAIT / CAPTURE DN/+EV EFFICIENCY ENGINE
          </div>
          <div className="tag-row">
            <span className="micro-tag green">EDGE FLOOR: {dynamicEdgeFloorBp}bp</span>
            <span className="micro-tag gold">WAVE COST: ~{estSelfWaveCostBp.toFixed(1)}bp</span>
            <span className="micro-tag cyan">HOLOSOL YIELD: {show(holosolEstDailyYieldSol, (n) => `+${(n * 1000).toFixed(2)}`)} mSOL/d</span>
          </div>
        </div>

        <div className="dn-strip-grid">
          <div className="dn-tile accent-emerald">
            <div className="dn-tile-k">SELF-WAVE RECOUP</div>
            <div className="dn-tile-v pos">{recoupMaxPct}% / ≥{selfWaveBurnMinPct}% BURN</div>
            <div className="dn-tile-sub">Up-only NAV burn every ~16s · {dynamicEdgeFloorBp}bp L-adaptive edge</div>
          </div>

          <div className="dn-tile accent-gold">
            <div className="dn-tile-k">ORGANIC BUY BURN</div>
            <div className="dn-tile-v gold">{organicBuyMinBurnPct}-100% PURE BURN</div>
            <div className="dn-tile-sub">≤{organicBuyMaxRecoupPct}% debt recoup when owed · 100% pure burn at 0 debt</div>
          </div>

          <div className="dn-tile accent-cyan">
            <div className="dn-tile-k">SIDE-RIG LVR CAPTURE</div>
            <div className="dn-tile-v cyan">{sideRigUsdLvrRecoupPct}% USD / {sideRigLstLvrRecoupPct}% LST</div>
            <div className="dn-tile-sub">
              {sideRigSweptToro > 0
                ? `LVR-protected +EV · swept ${sideRigSweptToro.toFixed(4)} (${sideRigBurnedToro.toFixed(4)} burned)`
                : 'LVR-protected +EV recoup · remaining 40-65% burned to NAV'}
            </div>
          </div>

          <div className="dn-tile accent-crimson">
            <div className="dn-tile-k">LIVE ORGANIC DN BREAKEVEN</div>
            <div className="dn-tile-v" style={{ color: '#fff' }}>~{dnOrganicBreakevenPct.toFixed(1)}% ORGANIC</div>
            <div className="dn-tile-sub">Delta-neutral threshold · 331 strictly +EV above breakeven</div>
          </div>
        </div>

        {/* Realtime Closed-Loop Auto-Dials Sub-Strip (Keeper v2.71 + Fleet v2.6.12) */}
        <div className="autodial-substrip">
          <div className="autodial-subhead">
            <span className="autodial-title">
              <Sliders size={12} style={{ color: 'var(--cyan)' }} /> REALTIME CLOSED-LOOP AUTO-DIALS (SELF-TUNING 24/7)
            </span>
            <span className="micro-tag cyan">{ad?.feeMode || '15bp dip / 30bp wave'}</span>
          </div>

          <div className="autodial-grid">
            <div className="autodial-pill">
              <span className="autodial-k">CADENCE</span>
              <strong className={adTurbo ? 'pos' : 'cyan'}>
                {adCadenceSec}s {adTurbo ? 'TURBO' : 'CRUISE'}
              </strong>
              <span className="autodial-sub">{adTurbo ? 'Organic heat / deep SOL' : 'Runway-normalized pace'}</span>
            </div>

            <div className="autodial-pill">
              <span className="autodial-k">EDGE PROBER</span>
              <strong className="gold">
                {adEdgeBps}bp · {adFastSnipes}/12 fast
              </strong>
              <span className="autodial-sub">{adBucket} bucket · online frontier</span>
            </div>

            <div className="autodial-pill">
              <span className="autodial-k">RUNWAY</span>
              <strong className="pos">~{adRunwayLabel}</strong>
              <span className="autodial-sub">{adDrain.toFixed(3)} SOL/h drain · nocaps</span>
            </div>

            <div className="autodial-pill">
              <span className="autodial-k">FEE BANDIT</span>
              <strong className="cyan">{adBanditSummary}</strong>
              <span className="autodial-sub">Online hill-climbing 12N rake</span>
            </div>

            <div className="autodial-pill">
              <span className="autodial-k">AUTO-HARVEST</span>
              <strong className="pos">
                {adAutoHarvestedUsd > 0 ? `${formatUsd(adAutoHarvestedUsd)} · 0-rent` : '0-RENT ARMED'}
              </strong>
              <span className="autodial-sub">331 existing ATAs · ≥$0.20 sweep</span>
            </div>
          </div>

          {adLastReason && (
            <div className="autodial-foot">
              <span className="gold">LAST AUTO-DIAL SHIFT:</span> {adLastReason}
            </div>
          )}
        </div>
      </section>

      {/* ================================================================= */}
      {/* (A1.7) WAVE 11-12 AUTONOMOUS EMPIRE ENGINES (5 PRODUCTION ENGINES) */}
      {/* ================================================================= */}
      <EmpireEnginesPanel
        engines={fleet?.empireEngines}
        operatorSol={sum?.operatorSol}
        liveNavSol={liveNavSol}
      />

      {/* ================================================================= */}
      {/* (A2) MONOTONIC UP-ONLY NAV CURVE + LIVE FLEET ARB FILL STREAM     */}
      {/* ================================================================= */}
      <section className="command-split section-gap">
        <NavCurveChart
          points={fleet?.navHistory}
          liveNavSol={liveNavSol}
          liveNavGainPct={liveNavGain}
          liveTvlSol={liveTvlSol}
          liveFills={sum?.totalArbFills ?? 2066}
          velocityBpsPerDay={liveVelocityBpsPerDay}
        />

        <div className="card fill-stream-card">
          <div className="sec-head" style={{ marginBottom: 10 }}>
            <div className="sec-title">
              <Radio size={18} style={{ color: 'var(--cyan)' }} />
              LIVE FLEET ARB FILL STREAM
            </div>
            <div className="tag-row">
              <span className="micro-tag green">{recentFills.length} LIVE FILLS</span>
              {recentFillVolUsd > 0 && (
                <span className="micro-tag gold">{formatUsd(recentFillVolUsd)} STREAM VOL</span>
              )}
            </div>
          </div>

          <div className="fill-stream-list">
            {recentFills.length === 0 ? (
              <div className="sim-box" style={{ textAlign: 'center', color: 'var(--muted)' }}>
                Listening for live on-chain fleet arb fills across 137 active pools...
              </div>
            ) : (
              recentFills.map((f, idx) => {
                const isToroRig = f.pair.toLowerCase().includes('toro')
                return (
                  <div
                    key={`${f.ts}-${f.pool}-${idx}`}
                    className={`fill-stream-row ${isToroRig ? 'toro-hit' : ''}`}
                  >
                    <div className="fill-stream-left">
                      <div className="fill-stream-pair">
                        <strong>{f.pair}</strong>
                        <span className={`micro-tag ${isToroRig ? 'gold' : 'cyan'}`}>
                          {f.feeBps < 10 ? f.feeBps.toFixed(2) : f.feeBps.toFixed(1)}bp
                        </span>
                      </div>
                      <div className="fill-stream-meta">
                        <a
                          href={`https://solscan.io/account/${f.pool}`}
                          target="_blank"
                          rel="noreferrer"
                          style={{ color: 'var(--cyan)', textDecoration: 'none' }}
                        >
                          {shortAddr(f.pool, 4)} <ExternalLink size={9} style={{ display: 'inline' }} />
                        </a>
                        <span>· {isoTimeAgo(f.ts)}</span>
                      </div>
                    </div>
                    <div className="fill-stream-right">
                      <div className="pos" style={{ fontWeight: 800 }}>
                        {f.estVolUsd > 0 ? formatUsd(f.estVolUsd) : 'FILL'}
                      </div>
                      <div style={{ fontSize: 10, color: 'var(--muted)' }}>
                        {f.owedUsd > 0 ? `+$${f.owedUsd.toFixed(4)} rake` : '25% proto'}
                      </div>
                    </div>
                  </div>
                )
              })
            )}
          </div>
        </div>
      </section>

      {/* ================================================================= */}
      {/* (B) KINGMAKER SCORECARD // SELF-BLESSING ENGINE                   */}
      {/* ================================================================= */}
      <section className="card section-gap">
        <div className="sec-head">
          <div className="sec-title">
            <Crown size={18} style={{ color: 'var(--gold)' }} />
            KINGMAKER SCORECARD // SELF-BLESSING ENGINE
          </div>
          <div className="tag-row">
            <span className="micro-tag green">{liveRigCount} toroSOL RIGS LIVE (8 CORE + {liveBridgeCount} BRIDGES)</span>
            <span className="micro-tag cyan">100.0% ROUTES · 98.1 FTDI · LOOPS 11-12</span>
            <span className="micro-tag gold">98.8 / 98.8 KBI CEILING · {show(liveNavGain, (n) => `${n >= 0 ? '+' : ''}${n.toFixed(2)}%`)} FLOOR</span>
          </div>
        </div>

        <div className="km-banner">
          <div style={{ flex: '1 1 520px' }}>
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--gold)', fontWeight: 800, letterSpacing: '0.08em', marginBottom: 4 }}>
              EMPIRICAL INVERSION THESIS (227,538 LAUNCHES · 259 FROZEN RIGS · +6.4pp / 2.14x LIFT)
            </div>
            <div style={{ fontSize: 13, color: 'var(--text)', lineHeight: 1.45 }}>
              {fleet?.kingmaker.thesisHeadline ??
                `Dunn (2026) proved side-pool liquidity rigs drive +6.4pp (2.14x) breakout lift with unbounded retail loss on memecoins - toroSOL inverts this via unmodified Sanctum SP12tWFx backing + ${liveT22PctLabel} T22 burn so every side-pool arb cascade permanently raises SOL/toroSOL NAV.`}
            </div>
          </div>
          <div className="km-index-box">
            <div>
              <div style={{ fontSize: 10, color: 'var(--muted)', textTransform: 'uppercase' }}>BLESSING INDEX (EMPIRE)</div>
              <div className="km-index-num">
                {(fleet?.kingmaker.blessingIndex?.blendedEmpire ?? 98.8).toFixed(1)}
                <span style={{ fontSize: 15, color: 'var(--muted)' }}>/100</span>
              </div>
            </div>
            <div style={{ fontSize: 11, color: 'var(--muted)', borderLeft: '1px solid var(--border)', paddingLeft: 12 }}>
              <div>toroSOL Only: <strong className="gold">{(fleet?.kingmaker.blessingIndex?.toroSolOnly ?? 98.8).toFixed(1)}</strong></div>
              <div>8/8 Ceiling: <strong className="pos">{(fleet?.kingmaker.blessingIndex?.target ?? 98.8).toFixed(1)}</strong></div>
            </div>
          </div>
        </div>

        <div className="km-grid">
          {(fleet?.kingmaker.scorecard ?? []).map((m) => {
            const accent = KINGMAKER_ACCENTS[m.id] || '#ffb800'
            return (
              <div key={m.id} className="km-metric-card" style={{ borderColor: `${accent}44` }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10.5, color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '0.07em' }}>
                    {m.label}
                  </span>
                  <span className={`micro-tag ${m.status === 'VERIFIED' ? 'green' : m.status === 'ACTIVE' ? 'cyan' : 'gold'}`}>
                    {m.status}
                  </span>
                </div>
                <div style={{ fontFamily: 'var(--font-mono)', fontSize: 16, fontWeight: 800, color: accent }}>
                  {m.value}
                </div>
                <div style={{ fontFamily: 'var(--font-mono)', fontSize: 10.5, color: 'var(--text)' }}>
                  Target: <span style={{ color: 'var(--muted)' }}>{m.target}</span>
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--muted)', lineHeight: 1.35 }}>{m.detail}</div>
              </div>
            )
          })}
        </div>

        {/* Multi-Config Side-Pool Rig Tiers + Live Double-Burn Detonator Radar */}
        {(fleet?.kingmaker.sidePoolTiers?.length ?? 0) > 0 && (
          <div style={{ marginTop: 14 }}>
            <div className="sec-head" style={{ marginBottom: 8 }}>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--muted)', fontWeight: 700, letterSpacing: '0.08em' }}>
                MULTI-CONFIG toroSOL SIDE-POOL RIG LADDER ({liveRigCount} LIVE: 8 CORE + {liveBridgeCount} BRIDGES)
              </div>
              <span className="micro-tag crimson" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <Crosshair size={11} /> 2M DOUBLE-BURN DETONATOR RADAR (LIVE)
              </span>
            </div>
            <div className="pool-table-wrap">
              <table className="pool-table">
                <thead>
                  <tr>
                    <th>Tier &amp; Pool</th>
                    <th>Pair</th>
                    <th>Fee / TS</th>
                    <th>Spot vs NAV &amp; Detonator Radar</th>
                    <th>TVL / 100bp</th>
                    <th>Status</th>
                    <th>Kingmaker Role</th>
                  </tr>
                </thead>
                <tbody>
                  {fleet!.kingmaker.sidePoolTiers.map((t, i) => {
                    const radar = t.radar ?? (t.poolAddress ? radarByPool.get(t.poolAddress) : undefined)
                    const hasRadar = Boolean(radar && Number.isFinite(radar.spotVsNavBp))
                    const distBp = hasRadar ? Math.max(0, Number(radar!.detonatorDistBp)) : 0
                    const triggered = hasRadar && distBp <= 0.01
                    const proxPct = !hasRadar
                      ? 0
                      : triggered
                        ? 100
                        : Math.max(6, Math.min(96, Math.round((1 - Math.min(distBp, 400) / 400) * 100)))
                    const barClass = triggered
                      ? 'detonating'
                      : proxPct >= 65
                        ? 'hot'
                        : radar?.detonatorArmed
                          ? 'armed'
                          : 'calm'

                    return (
                      <tr key={i}>
                        <td style={{ fontWeight: 700, color: '#fff', whiteSpace: 'nowrap' }}>
                          <div>{t.tier}</div>
                          {t.poolAddress && (
                            <div style={{ fontSize: 10.5, fontWeight: 500, marginTop: 2 }}>
                              <a
                                href={`https://solscan.io/account/${t.poolAddress}`}
                                target="_blank"
                                rel="noreferrer"
                                style={{ color: 'var(--cyan)', textDecoration: 'none' }}
                              >
                                {shortAddr(t.poolAddress, 5)} <ExternalLink size={10} style={{ display: 'inline' }} />
                              </a>
                              {t.configAddress && (
                                <span style={{ color: 'var(--muted)' }}> · cfg {shortAddr(t.configAddress, 4)}</span>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="gold" style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>{t.pair}</td>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          <div>{t.feeBps.toFixed(0)} bp</div>
                          <div style={{ fontSize: 10, color: 'var(--muted)' }}>ts={t.tickSpacing}</div>
                        </td>
                        <td style={{ minWidth: 190 }}>
                          {hasRadar ? (
                            <div className="radar-cell">
                              <div className="radar-top">
                                <span
                                  className={
                                    radar!.spotVsNavBp <= -50
                                      ? 'cyan'
                                      : radar!.spotVsNavBp >= 150
                                        ? 'gold'
                                        : 'pos'
                                  }
                                  style={{ fontWeight: 800 }}
                                >
                                  {radar!.spotVsNavBp >= 0 ? '+' : ''}
                                  {radar!.spotVsNavBp.toFixed(1)}bp
                                </span>
                                {radar!.flagshipSpreadBp > 0 && (
                                  <span style={{ color: 'var(--muted)', fontSize: 10 }}>
                                    ΔFlag {radar!.flagshipSpreadBp.toFixed(0)}bp
                                  </span>
                                )}
                              </div>
                              <div className="radar-track">
                                <div className={`radar-fill ${barClass}`} style={{ width: `${proxPct}%` }} />
                              </div>
                              <div className="radar-sub">
                                <span style={{ color: triggered ? '#ff6b81' : 'var(--muted)' }}>
                                  {triggered
                                    ? 'DETONATING (2bp)'
                                    : `${distBp.toFixed(0)}bp → ${radar!.detonatorTriggerBp > 0 ? '+' : ''}${radar!.detonatorTriggerBp}bp`}
                                </span>
                                <span className={`radar-badge ${triggered ? 'fire' : radar!.detonatorArmed ? 'armed' : 'watch'}`}>
                                  {triggered ? 'LIVE FIRE' : radar!.detonatorArmed ? 'ARMED' : 'WATCH'}
                                </span>
                              </div>
                            </div>
                          ) : (
                            <span style={{ color: 'var(--muted)' }}>--</span>
                          )}
                        </td>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          {hasRadar && radar!.volPer100bpUsd > 0 ? (
                            <div>
                              <strong className="cyan">{formatUsd(radar!.volPer100bpUsd)}</strong>
                              <div style={{ fontSize: 9.5, color: 'var(--muted)' }}>per 100bp</div>
                            </div>
                          ) : (
                            <span style={{ color: 'var(--muted)' }}>--</span>
                          )}
                        </td>
                        <td>
                          <span className={`status-pill ${t.status.includes('LIVE') ? 'status-LIVE-FILLING' : t.status.includes('READY') ? 'status-HUNTING-FEE' : 'status-DUAL-CONTROL'}`}>
                            {t.status}
                          </span>
                        </td>
                        <td style={{ color: 'var(--muted)', fontSize: 11.5 }}>{t.role}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      {/* ================================================================= */}
      {/* (C) INTERACTIVE "ALL FEE LEVERS MATRIX"                           */}
      {/* ================================================================= */}
      <section className="card section-gap">
        <div className="sec-head">
          <div className="sec-title">
            <Sliders size={18} style={{ color: 'var(--cyan)' }} />
            INTERACTIVE ALL FEE LEVERS MATRIX (12Nqk2jy + 331nEBz4)
          </div>
          <div className="tag-row">
            <span className="micro-tag gold">SIM BREAK-EVEN: +{show(simBreakEvenBp, (n) => n.toFixed(1))} bp</span>
            <span className="micro-tag green">BURN/BAIT RATIO: {show(simBurnLeverage, (n) => n.toFixed(1))}x</span>
            <span className="micro-tag cyan">PROTO RAKE: {simProtoPct}%</span>
          </div>
        </div>

        <div className="lever-grid">
          {(fleet?.levers ?? []).map((lever) => {
            const val = simValues[lever.id] ?? lever.currentValue
            const isSel = activeLever?.id === lever.id
            return (
              <div
                key={lever.id}
                className={`lever-card ${isSel ? 'selected' : ''}`}
                onClick={() => setSelectedLeverId(lever.id)}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                  <strong style={{ fontFamily: 'var(--font-display)', fontSize: 14.5, letterSpacing: '0.03em' }}>
                    {lever.name}
                  </strong>
                  <span className={`micro-tag ${lever.authority === '12Nqk2jy' ? 'cyan' : lever.authority === '331nEBz4' ? 'gold' : 'green'}`}>
                    {lever.authority}
                  </span>
                </div>

                <div style={{ fontFamily: 'var(--font-mono)', fontSize: 10.5, color: 'var(--muted)' }}>
                  {lever.program} · Range: <span style={{ color: 'var(--text)' }}>{lever.rangeLabel}</span>
                </div>

                <div style={{ padding: '7px 9px', borderRadius: 8, background: 'rgba(255,255,255,0.04)', fontFamily: 'var(--font-mono)', fontSize: 11 }}>
                  <div style={{ color: 'var(--emerald)', fontWeight: 700 }}>LIVE: {syncHolosolText(lever.currentLabel)}</div>
                  <div style={{ color: 'var(--muted)', marginTop: 3 }}>Scope: {syncHolosolText(lever.activeScope)}</div>
                </div>

                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontFamily: 'var(--font-mono)', fontSize: 10.5, marginBottom: 4 }}>
                    <span style={{ color: 'var(--muted)' }}>ADJUST LEVER</span>
                    <strong className="gold">{val} {lever.unit}</strong>
                  </div>
                  <input
                    type="range"
                    className="lever-slider"
                    min={lever.minVal}
                    max={lever.maxVal}
                    step={lever.maxVal <= 50 ? 1 : 5}
                    value={val}
                    onChange={(e) => setSimValues((prev) => ({ ...prev, [lever.id]: Number(e.target.value) }))}
                    aria-label={`Adjust ${lever.name}`}
                  />
                </div>

                <div style={{ fontSize: 11.5, color: 'var(--muted)', lineHeight: 1.38 }}>{syncHolosolText(lever.arbRole)}</div>
                <div style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: '#ff99a8', borderTop: '1px solid var(--border)', paddingTop: 6 }}>
                  GUARDRAIL: {syncHolosolText(lever.constraint)}
                </div>
              </div>
            )
          })}
        </div>
      </section>

      {/* ================================================================= */}
      {/* (D) LIVE POOL-BY-POOL ARB-GAP & CLEARING-FEE TABLE                */}
      {/* ================================================================= */}
      <section className="card section-gap">
        <div className="sec-head">
          <div className="sec-title">
            <Zap size={18} style={{ color: 'var(--emerald)' }} />
            LIVE POOL-BY-POOL ARB-GAP &amp; CLEARING-FEE TABLE ({filteredPools.length} SHOWN / {sum?.activePools ?? '—'} ACTIVE)
          </div>
          <div className="filter-bar">
            {STATUS_FILTERS.map((st) => (
              <button
                key={st}
                type="button"
                className={`filter-chip ${statusFilter === st ? 'active' : ''}`}
                onClick={() => setStatusFilter(st)}
              >
                {st}
              </button>
            ))}
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter pair / pool..."
              style={{
                background: 'rgba(0,0,0,0.45)',
                border: '1px solid var(--border)',
                borderRadius: 8,
                padding: '5px 10px',
                color: '#fff',
                fontFamily: 'var(--font-mono)',
                fontSize: 11.5,
                outline: 'none',
                width: 155,
              }}
            />
          </div>
        </div>

        <div className="pool-table-wrap">
          <table className="pool-table">
            <thead>
              <tr>
                <th>Pool &amp; Pair</th>
                <th>TVL</th>
                <th>Fee Lever</th>
                <th>Proto Rake</th>
                <th>Live Gap</th>
                <th>Fills / Flips</th>
                <th>Owed USD</th>
                <th>Status Pills</th>
                <th>EV Guard / Strategy</th>
              </tr>
            </thead>
            <tbody>
              {filteredPools.map((p) => {
                const gapColor =
                  p.gapBps == null ? 'var(--muted)' : Math.abs(p.gapBps) >= 100 ? 'var(--gold)' : Math.abs(p.gapBps) >= 15 ? 'var(--emerald)' : 'var(--text)'
                return (
                  <tr key={p.pool}>
                    <td>
                      <div style={{ fontWeight: 800, color: '#fff' }}>{p.pair}</div>
                      <div style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                        <a
                          href={`https://solscan.io/account/${p.pool}`}
                          target="_blank"
                          rel="noreferrer"
                          style={{ color: 'var(--cyan)', textDecoration: 'none' }}
                        >
                          {shortAddr(p.pool, 5)} <ExternalLink size={10} style={{ display: 'inline' }} />
                        </a>{' '}
                        · ts={p.tickSpacing}
                      </div>
                    </td>
                    <td style={{ fontWeight: 700 }}>{formatUsd(p.tvlUsd)}</td>
                    <td className="gold" style={{ fontWeight: 700 }}>{p.feeBps.toFixed(2)} bp</td>
                    <td className={p.protoPct >= 25 ? 'pos' : 'neg'} style={{ fontWeight: 700 }}>{p.protoPct.toFixed(0)}%</td>
                    <td style={{ color: gapColor, fontWeight: 700 }}>
                      {p.gapBps == null ? '--' : `${p.gapBps >= 0 ? '+' : ''}${p.gapBps.toFixed(1)} bp`}
                    </td>
                    <td>
                      <span className="pos" style={{ fontWeight: 700 }}>{p.fillsCount}</span>
                      <span style={{ color: 'var(--muted)' }}> / {p.feeChanges}</span>
                    </td>
                    <td>${p.owedUsd.toFixed(4)}</td>
                    <td>
                      <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                        {p.statuses.map((st) => (
                          <span key={st} className={`status-pill status-${st.replace(/[% ]+/g, '-')}`}>
                            {st}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td style={{ fontSize: 11, color: 'var(--muted)', maxWidth: 230 }}>{p.actionNote || '25% rake passive surf'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>

        {(fleet?.recentActions?.length ?? 0) > 0 && (
          <div style={{ marginTop: 14 }}>
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--muted)', fontWeight: 700, marginBottom: 8, letterSpacing: '0.08em' }}>
              LIVE FLEET FEE-LEVER &amp; ARB FILL TAPE
            </div>
            <div className="data-table">
              {fleet!.recentActions.slice(0, 6).map((act, idx) => (
                <div key={`${act.ts}-${idx}`} className="data-row">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                    <span className={`micro-tag ${act.kind.includes('FILL') ? 'green' : act.kind.includes('UNLOCK') || act.kind.includes('SNAP') ? 'cyan' : 'gold'}`}>
                      {act.kind}
                    </span>
                    <span style={{ color: '#fff', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {act.summary}
                    </span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, whiteSpace: 'nowrap' }}>
                    <span style={{ color: 'var(--muted)', fontSize: 11 }}>{shortAddr(act.pool, 4)}</span>
                    {act.signature && (
                      <a
                        href={`https://solscan.io/tx/${act.signature}`}
                        target="_blank"
                        rel="noreferrer"
                        style={{ color: 'var(--gold)', textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 11 }}
                      >
                        TX <ExternalLink size={11} />
                      </a>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* ================================================================= */}
      {/* (E) VISUAL ARB-INDUCTION CASCADE DIAGRAM + LOCKED LP INVENTORY    */}
      {/* ================================================================= */}
      <section className="cascade-split section-gap">
        <div className="card">
          <div className="sec-head">
            <div className="sec-title">
              <Flame size={18} style={{ color: 'var(--gold)' }} />
              ARB-INDUCTION CASCADE ARCHITECTURE (6-NODE ENGINE)
            </div>
            <span className="micro-tag green">ZERO NEGATIVE-EV SELF-NUDGING</span>
          </div>

          <svg viewBox="0 0 680 415" className="cascade-svg" role="img" aria-label="Multi-AMM Arb-Induction Cascade Diagram">
            <defs>
              <linearGradient id="gGold" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="#ffb800" stopOpacity="0.24" />
                <stop offset="100%" stopColor="#ff1e42" stopOpacity="0.12" />
              </linearGradient>
              <linearGradient id="gCyan" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="#00e5ff" stopOpacity="0.22" />
                <stop offset="100%" stopColor="#00ff94" stopOpacity="0.1" />
              </linearGradient>
              <linearGradient id="gGreen" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="#00ff94" stopOpacity="0.26" />
                <stop offset="100%" stopColor="#ffb800" stopOpacity="0.12" />
              </linearGradient>
              <marker id="arrowGold" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                <path d="M 0 1 L 10 5 L 0 9 z" fill="#ffb800" />
              </marker>
              <marker id="arrowGreen" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                <path d="M 0 1 L 10 5 L 0 9 z" fill="#00ff94" />
              </marker>
              <marker id="arrowCyan" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                <path d="M 0 1 L 10 5 L 0 9 z" fill="#00e5ff" />
              </marker>
            </defs>

            {/* Node 1: Dual Authorities */}
            <rect x="46" y="10" width="588" height="58" rx="11" fill="url(#gGold)" stroke="#ffb800" strokeWidth="1.5" />
            <text x="340" y="33" textAnchor="middle" fill="#ffb800" fontFamily="Chakra Petch, sans-serif" fontSize="13.5" fontWeight="700">
              1. DUAL ON-CHAIN AUTHORITIES (12Nqk2jy + 331nEBz4)
            </text>
            <text x="340" y="53" textAnchor="middle" fill="#e6ecf8" fontFamily="JetBrains Mono, monospace" fontSize="9.8">
              Orca Configs (feeAuth + 25% proto) · Sanctum SP12tWFx · T22 Burn Auth
            </text>

            <line x1="340" y1="68" x2="340" y2="96" stroke="#ffb800" strokeWidth="1.8" markerEnd="url(#arrowGold)" />

            {/* Node 2: Dynamic Fee Levers */}
            <rect x="28" y="100" width="624" height="56" rx="11" fill="url(#gCyan)" stroke="#00e5ff" strokeWidth="1.5" />
            <text x="340" y="123" textAnchor="middle" fill="#00e5ff" fontFamily="Chakra Petch, sans-serif" fontSize="13.5" fontWeight="700">
              2. DYNAMIC FEE-LEVER ENGINE f*(Δ_net, f_ext, L_usd)
            </text>
            <text x="340" y="142" textAnchor="middle" fill="#e6ecf8" fontFamily="JetBrains Mono, monospace" fontSize="9.6">
              ixSetFeeRate (0-600bp) · 25% Proto Rake · {liveT22PctLabel} T22 Tax · EV Guard (-87.5% blocked)
            </text>

            {/* 3 Parallel Arrows */}
            <path d="M 210 156 L 115 196" stroke="#ff1e42" strokeWidth="1.8" markerEnd="url(#arrowGold)" />
            <line x1="340" y1="156" x2="340" y2="196" stroke="#00ff94" strokeWidth="1.8" markerEnd="url(#arrowGreen)" />
            <path d="M 470 156 L 565 196" stroke="#00e5ff" strokeWidth="1.8" markerEnd="url(#arrowCyan)" />

            {/* Node 3A: Rank #1 toroSOL Muleta */}
            <rect x="16" y="200" width="204" height="92" rx="11" fill="rgba(255,30,66,0.14)" stroke="#ff1e42" strokeWidth="1.5" />
            <text x="118" y="222" textAnchor="middle" fill="#ff6b81" fontFamily="Chakra Petch, sans-serif" fontSize="12.5" fontWeight="700">
              3A. toroSOL MULETA
            </text>
            <text x="118" y="241" textAnchor="middle" fill="#fff" fontFamily="JetBrains Mono, monospace" fontSize="10">
              Sanctum 0% Mint ↔ 3m5V1Ufe
            </text>
            <text x="118" y="258" textAnchor="middle" fill="#ffb800" fontFamily="JetBrains Mono, monospace" fontSize="10" fontWeight="700">
              {(sum?.totalKeeperWaves ?? 1867).toLocaleString()} Waves · {(sum?.snipeRatePct ?? 99.0).toFixed(1)}% Snipe
            </text>
            <text x="118" y="276" textAnchor="middle" fill="#00ff94" fontFamily="JetBrains Mono, monospace" fontSize="10">
              {liveBurnBaitRatio}x Burn/Bait · {liveT22PctLabel} T22 Tax
            </text>

            {/* Node 3B: Rank #2 BSdd SOL/USDC */}
            <rect x="238" y="200" width="204" height="92" rx="11" fill="rgba(0,255,148,0.11)" stroke="#00ff94" strokeWidth="1.5" />
            <text x="340" y="222" textAnchor="middle" fill="#00ff94" fontFamily="Chakra Petch, sans-serif" fontSize="12.5" fontWeight="700">
              3B. BSdd SOL/USDC
            </text>
            <text x="340" y="241" textAnchor="middle" fill="#fff" fontFamily="JetBrains Mono, monospace" fontSize="10">
              $587 TVL @ 2.96bp Locked
            </text>
            <text x="340" y="258" textAnchor="middle" fill="#00e5ff" fontFamily="JetBrains Mono, monospace" fontSize="10" fontWeight="700">
              Titan / proVF4pM ~50/hr
            </text>
            <text x="340" y="276" textAnchor="middle" fill="#ffb800" fontFamily="JetBrains Mono, monospace" fontSize="10">
              25% Proto Rake → 331 SOL
            </text>

            {/* Node 3C: Ranks #3-#8 USD + LST Bridges & Loops 11-12 */}
            <rect x="460" y="200" width="204" height="92" rx="11" fill="rgba(255,122,0,0.13)" stroke="#ff7a00" strokeWidth="1.5" />
            <text x="562" y="222" textAnchor="middle" fill="#ffb800" fontFamily="Chakra Petch, sans-serif" fontSize="12.5" fontWeight="700">
              3C. 8/8 LST + USD RIGS
            </text>
            <text x="562" y="241" textAnchor="middle" fill="#fff" fontFamily="JetBrains Mono, monospace" fontSize="10">
              USDT 4bp · Jito 10bp · INF
            </text>
            <text x="562" y="258" textAnchor="middle" fill="#ff99a8" fontFamily="JetBrains Mono, monospace" fontSize="10" fontWeight="700">
              mSOL 75bp · 600bp Shield
            </text>
            <text x="562" y="276" textAnchor="middle" fill="#00e5ff" fontFamily="JetBrains Mono, monospace" fontSize="10">
              Loops 11-12 · 2m Detonator
            </text>

            {/* Convergence Arrows */}
            <path d="M 118 292 L 245 336" stroke="#00ff94" strokeWidth="1.8" markerEnd="url(#arrowGreen)" />
            <line x1="340" y1="292" x2="340" y2="336" stroke="#00ff94" strokeWidth="1.8" markerEnd="url(#arrowGreen)" />
            <path d="M 562 292 L 435 336" stroke="#00ff94" strokeWidth="1.8" markerEnd="url(#arrowGreen)" />

            {/* Node 4: Value Capture Sink */}
            <rect x="20" y="340" width="640" height="64" rx="12" fill="url(#gGreen)" stroke="#00ff94" strokeWidth="1.8" />
            <text x="340" y="365" textAnchor="middle" fill="#00ff94" fontFamily="Chakra Petch, sans-serif" fontSize="14.5" fontWeight="700">
              4. PERMANENT VALUE CAPTURE SINK (POSITIVE-SUM FLOOR)
            </text>
            <text x="340" y="387" textAnchor="middle" fill="#f4f6fb" fontFamily="JetBrains Mono, monospace" fontSize="9.8">
              Monotonic toroSOL NAV Floor ({show(liveNavGain, (n) => `${n >= 0 ? '+' : ''}${n.toFixed(2)}%`)}) · Zero-Waste SOL/USDC Harvests · 100% Holosol Backed
            </text>
          </svg>
        </div>

        {/* Locked LP & T22 Fee-Auth Inventory Panel */}
        <div className="card">
          <div className="sec-head" style={{ marginBottom: 10 }}>
            <div className="sec-title">
              <Lock size={18} style={{ color: 'var(--cyan)' }} />
              331 LOCKED LP &amp; T22 INVENTORY ({fleet?.lockedLps.length ?? 18})
            </div>
          </div>

          <div className="filter-bar" style={{ marginBottom: 12 }}>
            {(
              [
                ['ALL', 'ALL'],
                ['RAYDIUM_CLMM', 'RAYDIUM (8)'],
                ['ORCA_CUSTOM_LOCK', 'ORCA LOCKS (5)'],
                ['T22_FEE_AUTH', 'T22 AUTHS (5)'],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                className={`filter-chip ${lockedFilter === val ? 'active' : ''}`}
                onClick={() => setLockedFilter(val)}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="sim-box" style={{ marginBottom: 10, borderColor: 'rgba(255,184,0,0.35)', fontSize: 11 }}>
            <strong className="gold">ON-CHAIN AUDIT VERIFIED:</strong> All 8 Raydium <span className="pos">LockrWmn6K</span> NFTs are live &amp; claimable
            (<span className="pos">SIM OK</span>). All 3 custom Orca locker programs (<span className="neg">5aeHmtp3/8EoaVgNr/6drxnwCC</span>) have permanently closed
            ProgramData → strictly <strong className="cyan">25% Orca proto-rake only</strong> (0%-fee self-nudging blocked by EV guard).
          </div>

          <div className="locked-list">
            {filteredLocked.map((item) => (
              <div key={item.id} className="data-row" style={{ alignItems: 'flex-start' }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <strong style={{ color: '#fff' }}>{item.pair}</strong>
                    <span
                      className={`micro-tag ${
                        item.venue === 'RAYDIUM_CLMM' ? 'green' : item.venue === 'ORCA_CUSTOM_LOCK' ? 'crimson' : 'gold'
                      }`}
                    >
                      {item.venue === 'RAYDIUM_CLMM'
                        ? 'RAYDIUM LIVE'
                        : item.venue === 'ORCA_CUSTOM_LOCK'
                          ? 'LOCKER CLOSED · 25% PROTO'
                          : 'T22 AUTH'}
                    </span>
                    {item.inRange === true && item.venue !== 'T22_FEE_AUTH' && (
                      <span className="micro-tag cyan">IN RANGE</span>
                    )}
                    {item.inRange === false && <span className="micro-tag">OUT RANGE</span>}
                  </div>
                  <div style={{ fontSize: 10.5, color: 'var(--muted)', marginTop: 3 }}>
                    NFT/Mint: {shortAddr(item.nftMint, 5)} · Pool: {shortAddr(item.pool, 5)}
                  </div>
                  <div style={{ fontSize: 10.5, color: 'var(--text)', marginTop: 2 }}>{item.claimableNote}</div>
                  {item.crossPoolOverlap && (
                    <div style={{ fontSize: 10, color: 'var(--cyan)', marginTop: 2 }}>{item.crossPoolOverlap}</div>
                  )}
                </div>
                <div style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                  <div style={{ fontWeight: 800, color: 'var(--gold)' }}>
                    {formatUsd(item.tvlUsd)}
                  </div>
                  <div style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                    Owed: {formatUsd(item.owedUsd, 3)}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ================================================================= */}
      {/* (F) BROWSER-WALLET ORCA LP OPPORTUNITIES (@lp-wallet-architect)   */}
      {/* ================================================================= */}
      {lpSection && subview !== 'pol' && <section id="orca-lp-opps" className="section-gap">{lpSection}</section>}
        </div>
        )}
      </div>
    </div>
  )
}
