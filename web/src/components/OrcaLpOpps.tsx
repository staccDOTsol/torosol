import { byKnownDesc, derive, show, feePct } from '../lib/nullable'
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { Keypair } from '@solana/web3.js'
import {
  ArrowUpRight,
  CheckCircle2,
  Coins,
  ExternalLink,
  Flame,
  Layers,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Wallet,
  X,
  Zap,
} from 'lucide-react'
import { CHAIN, formatUsd, shortAddr } from '../lib/constants'
import type { FleetPoolRow } from '../lib/types'
import {
  computeAlignedTicksForPool,
  computeIlComparison,
  CURATED_ORCA_POOLS,
  fetchLiveLpPools,
  fetchWalletOrcaPositions,
  GENERIC_CLMM_PRESETS,
  IL_BENCHMARKS_FULL_RANGE,
  isSplashPool,
  KINGMAKER_SIDE_POOL_ROADMAP,
  mergeFleetIntoCatalog,
  orcaPoolDeepLink,
  prepareLpTransaction,
  quoteOrcaDeposit,
  signAndBroadcastOrcaTx,
  SOL_TORO_PRESETS,
  TORO_KINGMAKER_POOLS,
  USDC_TORO_PRESETS,
  type OrcaLpPoolMeta,
  type WalletOrcaPosition,
} from '../lib/orcaLp'
import './OrcaLpOpps.css'

export interface OrcaLpWalletProp {
  address: string | null
  connected: boolean
  wallet?: any
  account?: any
  openConnectModal: () => void
  signAndBroadcast?: (b64: string) => Promise<string>
}

export interface OrcaLpOppsProps {
  wallet: OrcaLpWalletProp
  navSol: number
  solUsd: number
  vol24hUsd: number | null
  toroTransferFeeBps: number | null
  fleetPools?: FleetPoolRow[]
  onTxConfirmed?: (evt: {
    kind: 'LP_OPEN' | 'LP_COLLECT' | 'LP_CLOSE'
    signature: string
    summary: string
  }) => void
}

type TxBannerState = {
  tone: 'info' | 'ok' | 'err'
  text: string
  signature?: string
  positionMint?: string
} | null

type FleetFilter = 'ALL' | 'LOW_IL' | 'DUAL' | 'SPLASH' | 'CLMM'

function fmtNum(v: number, dp = 4): string {
  if (!Number.isFinite(v)) return '—'
  if (Math.abs(v) >= 10_000) return v.toLocaleString('en-US', { maximumFractionDigits: 1 })
  if (Math.abs(v) >= 100) return v.toLocaleString('en-US', { maximumFractionDigits: 2 })
  if (Math.abs(v) < 0.0001 && v !== 0) return v.toExponential(2)
  return v.toFixed(dp)
}

export const OrcaLpOpps: React.FC<OrcaLpOppsProps> = ({
  wallet,
  navSol,
  solUsd,
  vol24hUsd,
  toroTransferFeeBps,
  fleetPools,
  onTxConfirmed,
}) => {
  // Live on-chain Orca pool hydration + merged fleet telemetry
  const [poolsLive, setPoolsLive] = useState(false)
  const [livePools, setLivePools] = useState<OrcaLpPoolMeta[]>(CURATED_ORCA_POOLS)
  const [poolsRefreshing, setPoolsRefreshing] = useState(false)

  const refreshPools = useCallback(async () => {
    setPoolsRefreshing(true)
    try {
      const fetched = await fetchLiveLpPools()
      if (fetched) setLivePools(fetched)
      setPoolsLive(fetched !== null)
    } finally {
      setPoolsRefreshing(false)
    }
  }, [])

  useEffect(() => {
    void refreshPools()
  }, [refreshPools])

  const allPools = useMemo(() => {
    const merged = mergeFleetIntoCatalog(livePools, fleetPools)
    // Keep toroSOL transfer fee synced with live state whether toroSOL is mintA (JitoSOL/toroSOL) or mintB (SOL/toroSOL, USDC/toroSOL)
    return merged.map((p) => ({
      ...p,
      t22FeeBpsA: p.mintA === CHAIN.TORO_MINT ? toroTransferFeeBps : p.t22FeeBpsA,
      t22FeeBpsB: p.mintB === CHAIN.TORO_MINT ? toroTransferFeeBps : p.t22FeeBpsB,
    }))
  }, [livePools, fleetPools, toroTransferFeeBps])

  // Selected live SOL / toroSOL Kingmaker tier (Tier 1 30bp Flagship | Tier 0 2bp Funnel | Tier 2 300bp FOMO Shield)
  const [selectedSolTier, setSelectedSolTier] = useState<0 | 1 | 2>(1)

  const solToroTiers = useMemo(() => {
    const t1 = allPools.find((p) => p.address === TORO_KINGMAKER_POOLS.TIER1_SOL_TORO) ?? CURATED_ORCA_POOLS[0]
    const t0 = allPools.find((p) => p.address === TORO_KINGMAKER_POOLS.TIER0_SOL_TORO) ?? CURATED_ORCA_POOLS[1]
    const t2 = allPools.find((p) => p.address === TORO_KINGMAKER_POOLS.TIER2_SOL_TORO) ?? CURATED_ORCA_POOLS[2]
    return { 0: t0, 1: t1, 2: t2 } as const
  }, [allPools])

  const solToroPool = solToroTiers[selectedSolTier]
  const usdcToroPool = useMemo(
    () => allPools.find((p) => p.address === TORO_KINGMAKER_POOLS.TIER3_USDC_TORO) ?? CURATED_ORCA_POOLS[3],
    [allPools],
  )
  const jitoToroPool = useMemo(
    () => allPools.find((p) => p.address === TORO_KINGMAKER_POOLS.TIER4_JITOSOL_TORO) ?? CURATED_ORCA_POOLS[5],
    [allPools],
  )
  const msolToroPool = useMemo(
    () => allPools.find((p) => p.address === TORO_KINGMAKER_POOLS.TIER4B_MSOL_TORO) ?? CURATED_ORCA_POOLS[6],
    [allPools],
  )
  const usdtToroPool = useMemo(
    () => allPools.find((p) => p.address === TORO_KINGMAKER_POOLS.TIER3B_USDT_TORO) ?? CURATED_ORCA_POOLS[4],
    [allPools],
  )
  const infToroPool = useMemo(
    () => allPools.find((p) => p.address === TORO_KINGMAKER_POOLS.TIER4C_INF_TORO) ?? CURATED_ORCA_POOLS[7],
    [allPools],
  )
  const fleetOnlyPools = useMemo(
    () =>
      allPools
        .filter((p) => p.tier === 'FLEET')
        .sort(
          (a, b) =>
            Number((b.rigTier ?? 99) <= 7) - Number((a.rigTier ?? 99) <= 7) ||
            (a.rigTier ?? 99) - (b.rigTier ?? 99) ||
            byKnownDesc(a.tvlUsd, b.tvlUsd),
        ),
    [allPools],
  )

  // Connected wallet Orca positions scanner (both SPL + Token-2022 Position NFTs!)
  const [positions, setPositions] = useState<WalletOrcaPosition[]>([])
  const [posLoading, setPosLoading] = useState(false)
  const [posBusyId, setPosBusyId] = useState<string | null>(null)
  const [posBanner, setPosBanner] = useState<TxBannerState>(null)

  const refreshPositions = useCallback(async () => {
    if (!wallet.connected || !wallet.address) {
      setPositions([])
      return
    }
    setPosLoading(true)
    try {
      const list = await fetchWalletOrcaPositions(wallet.address)
      setPositions(list)
    } finally {
      setPosLoading(false)
    }
  }, [wallet.connected, wallet.address])

  useEffect(() => {
    void refreshPositions()
  }, [refreshPositions])

  // ============================================================================
  // Flagship #1: SOL / toroSOL State (Virtually IL-Free Monotonic LST)
  // ============================================================================
  const [solPresetId, setSolPresetId] = useState<string>('arber-snipe')
  const [solAutoMint, setSolAutoMint] = useState<boolean>(true)
  const [solInputA, setSolInputA] = useState<string>('0.5')
  const [solInputB, setSolInputB] = useState<string>('0.2')
  const [solAnchor, setSolAnchor] = useState<'A' | 'B'>('A')
  const [solSlippageBps, setSolSlippageBps] = useState<number>(150)
  const [solBusy, setSolBusy] = useState<boolean>(false)
  const [solBanner, setSolBanner] = useState<TxBannerState>(null)
  const [ilSolUsdSwing, setIlSolUsdSwing] = useState<number>(-40)
  const [ilNavClimb, setIlNavClimb] = useState<number>(5)

  const solPreset = useMemo(
    () => SOL_TORO_PRESETS.find((p) => p.id === solPresetId) ?? SOL_TORO_PRESETS[0],
    [solPresetId],
  )

  const solTicks = useMemo(
    () =>
      computeAlignedTicksForPool({
        pool: solToroPool,
        lowPctVsRef: solPreset.lowPctVsRef,
        highPctVsRef: solPreset.highPctVsRef,
        refSolPerToro: navSol,
      }),
    [solToroPool, solPreset, navSol],
  )

  const solQuote = useMemo(
    () =>
      quoteOrcaDeposit({
        pool: solToroPool,
        tickLower: solTicks.tickLower,
        tickUpper: solTicks.tickUpper,
        inputAmountA: Math.max(0, Number(solInputA) || 0),
        inputAmountB: Math.max(0, Number(solInputB) || 0),
        inputAnchor: solAutoMint ? 'A' : solAnchor,
        slippageBps: solSlippageBps,
        autoMintToroSol: solAutoMint,
        navSol,
        solUsd,
        vol24hUsd,
      }),
    [solToroPool, solTicks, solInputA, solInputB, solAutoMint, solAnchor, solSlippageBps, navSol, solUsd, vol24hUsd],
  )

  const ilCompare = useMemo(
    () => computeIlComparison({ solUsdChangePct: ilSolUsdSwing, navClimbPct: ilNavClimb, clmmRangePct: 15 }),
    [ilSolUsdSwing, ilNavClimb],
  )

  // ============================================================================
  // Flagship #2: USDC / toroSOL State (WIDE OPEN L=0 -> 100% LP FEE SHARE!)
  // ============================================================================
  const [usdcPresetId, setUsdcPresetId] = useState<string>('balanced-runway')
  const [usdcAutoMint, setUsdcAutoMint] = useState<boolean>(false)
  const [usdcInputA, setUsdcInputA] = useState<string>('25')
  const [usdcInputB, setUsdcInputB] = useState<string>('0.25')
  const [usdcAnchor, setUsdcAnchor] = useState<'A' | 'B'>('A')
  const [usdcBusy, setUsdcBusy] = useState<boolean>(false)
  const [usdcBanner, setUsdcBanner] = useState<TxBannerState>(null)

  const usdcPreset = useMemo(
    () => USDC_TORO_PRESETS.find((p) => p.id === usdcPresetId) ?? USDC_TORO_PRESETS[1],
    [usdcPresetId],
  )

  const usdcTicks = useMemo(
    () =>
      computeAlignedTicksForPool({
        pool: usdcToroPool,
        lowPctVsRef: usdcPreset.lowPctVsRef,
        highPctVsRef: usdcPreset.highPctVsRef,
        refUsdPerToro: solUsd * navSol,
      }),
    [usdcToroPool, usdcPreset, solUsd, navSol],
  )

  const usdcQuote = useMemo(
    () =>
      quoteOrcaDeposit({
        pool: usdcToroPool,
        tickLower: usdcTicks.tickLower,
        tickUpper: usdcTicks.tickUpper,
        inputAmountA: Math.max(0, Number(usdcInputA) || 0),
        inputAmountB: Math.max(0, Number(usdcInputB) || 0),
        inputAnchor: usdcAnchor,
        slippageBps: 200,
        autoMintToroSol: usdcAutoMint,
        navSol,
        solUsd,
        vol24hUsd,
      }),
    [usdcToroPool, usdcTicks, usdcInputA, usdcInputB, usdcAnchor, usdcAutoMint, navSol, solUsd, vol24hUsd],
  )

  // ============================================================================
  // Fleet Table Filter + Universal Pool Deposit Modal State
  // ============================================================================
  const [fleetFilter, setFleetFilter] = useState<FleetFilter>('ALL')
  const [fleetSearch, setFleetSearch] = useState<string>('')
  // Follows the live list, so an open window sees a new price or fee.
  const [modalAddr, setModalAddr] = useState<string | null>(null)
  const modalPool = useMemo(() => allPools.find((p) => p.address === modalAddr) ?? null, [allPools, modalAddr])
  const [modalPresetId, setModalPresetId] = useState<string>('mid-25')
  const [modalAutoMint, setModalAutoMint] = useState<boolean>(false)
  const [modalInputA, setModalInputA] = useState<string>('0.2')
  const [modalInputB, setModalInputB] = useState<string>('10')
  const [modalAnchor, setModalAnchor] = useState<'A' | 'B'>('A')
  const [modalBusy, setModalBusy] = useState<boolean>(false)
  const [modalBanner, setModalBanner] = useState<TxBannerState>(null)

  const filteredFleet = useMemo(() => {
    const q = fleetSearch.trim().toLowerCase()
    return fleetOnlyPools.filter((p) => {
      if (fleetFilter === 'LOW_IL' && p.ilRisk !== 'IL-FREE LST' && p.ilRisk !== 'SOL/USD MODERATE' && p.ilRisk !== 'CORRELATED') {
        return false
      }
      if (fleetFilter === 'DUAL' && !p.dualControl) return false
      if (fleetFilter === 'SPLASH' && !isSplashPool(p.tickSpacing)) return false
      if (fleetFilter === 'CLMM' && isSplashPool(p.tickSpacing)) return false
      if (q) {
        const hay = `${p.pair} ${p.address} ${p.config} ${p.kingmakerRole}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [fleetOnlyPools, fleetFilter, fleetSearch])

  const modalPreset = useMemo(
    () => GENERIC_CLMM_PRESETS.find((p) => p.id === modalPresetId) ?? GENERIC_CLMM_PRESETS[1],
    [modalPresetId],
  )

  const modalTicks = useMemo(() => {
    if (!modalPool) return { tickLower: -427648, tickUpper: 427648, minHumanPrice: 0, maxHumanPrice: Infinity }
    return computeAlignedTicksForPool({
      pool: modalPool,
      lowPctVsRef: modalPreset.lowPctVsRef,
      highPctVsRef: modalPreset.highPctVsRef,
      refSolPerToro: navSol,
      refUsdPerToro: solUsd * navSol,
    })
  }, [modalPool, modalPreset, navSol, solUsd])

  const modalQuote = useMemo(() => {
    if (!modalPool) return null
    const hasToro = modalPool.mintA === CHAIN.TORO_MINT || modalPool.mintB === CHAIN.TORO_MINT
    return quoteOrcaDeposit({
      pool: modalPool,
      tickLower: modalTicks.tickLower,
      tickUpper: modalTicks.tickUpper,
      inputAmountA: Math.max(0, Number(modalInputA) || 0),
      inputAmountB: Math.max(0, Number(modalInputB) || 0),
      inputAnchor: modalAnchor,
      slippageBps: 200,
      autoMintToroSol: hasToro && modalAutoMint,
      navSol,
      solUsd,
      vol24hUsd,
    })
  }, [modalPool, modalTicks, modalInputA, modalInputB, modalAnchor, modalAutoMint, navSol, solUsd, vol24hUsd])

  // ============================================================================
  // Shared Browser-Wallet Execution Engine
  // ============================================================================

  const executeOpenPosition = useCallback(
    async (args: {
      pool: OrcaLpPoolMeta
      quote: ReturnType<typeof quoteOrcaDeposit>
      autoMintToroSol: boolean
      setBusy: (b: boolean) => void
      setBanner: (s: TxBannerState) => void
    }) => {
      const { pool, quote, autoMintToroSol, setBusy, setBanner } = args
      if (!wallet.connected || !wallet.address) {
        wallet.openConnectModal()
        return
      }
      if (!poolsLive) {
        setBanner({ tone: 'err', text: 'Live pool price unavailable, so no deposit was built. Reading it again now.' })
        void refreshPools()
        return
      }
      if (quote.liquidity <= 0n) {
        setBanner({ tone: 'err', text: 'Enter a deposit amount above 0 to compute valid liquidity.' })
        return
      }

      setBusy(true)
      setBanner({ tone: 'info', text: 'Generating Token-2022 Position NFT & simulating on Solana mainnet...' })
      try {
        // Ephemeral Position NFT keypair stays 100% client-side - server only sees its public key!
        const posMintKp = Keypair.generate()
        const wrapSolLamports =
          pool.mintA === CHAIN.WSOL_MINT
            ? quote.tokenMaxA
            : pool.mintB === CHAIN.WSOL_MINT
              ? quote.tokenMaxB
              : 0n

        const prep = await prepareLpTransaction({
          action: 'open_and_deposit',
          payer: wallet.address,
          poolAddress: pool.address,
          positionMint: posMintKp.publicKey.toBase58(),
          tickLower: quote.tickLower,
          tickUpper: quote.tickUpper,
          liquidity: quote.liquidity.toString(),
          tokenMaxA: quote.tokenMaxA.toString(),
          tokenMaxB: quote.tokenMaxB.toString(),
          wrapSolLamports: wrapSolLamports.toString(),
          autoMintSolLamports: autoMintToroSol ? quote.autoMintSolLamports.toString() : '0',
          quotedFeeBpsA: pool.t22FeeBpsA,
          quotedFeeBpsB: pool.t22FeeBpsB,
        })

        if (!prep.simulation.ok) {
          const tail = prep.simulation.logs.slice(-3).join(' · ')
          throw new Error(
            `Mainnet simulation rejected (${JSON.stringify(prep.simulation.err)})${tail ? ` - ${tail}` : ''}`,
          )
        }

        setBanner({
          tone: 'info',
          text: `Simulation OK (${prep.simulation.unitsConsumed.toLocaleString()} CU · ${prep.byteLength} B). Approve in browser wallet...`,
        })

        const sig = await signAndBroadcastOrcaTx({
          unsignedTxBase64: prep.unsignedTxBase64,
          connected: {
            name: wallet.wallet?.name ?? 'Solana Wallet',
            address: wallet.address,
            wallet: wallet.wallet,
            account: wallet.account,
          },
          extraSigners: [posMintKp],
          fallbackSignAndBroadcast: wallet.signAndBroadcast,
        })

        const summary = `Opened ${pool.pair} Orca LP (${fmtNum(quote.uiGrossA, 3)} ${pool.symbolA} + ${fmtNum(quote.uiGrossB, 3)} ${pool.symbolB})`
        setBanner({
          tone: 'ok',
          text: `${summary}!`,
          signature: sig,
          positionMint: posMintKp.publicKey.toBase58(),
        })
        onTxConfirmed?.({ kind: 'LP_OPEN', signature: sig, summary })
        void refreshPositions()
        void refreshPools()
      } catch (err: any) {
        setBanner({ tone: 'err', text: err?.message || 'LP transaction cancelled or failed' })
        void refreshPools() // the price or fee may have moved; the next try uses the new one
      } finally {
        setBusy(false)
      }
    },
    [wallet, onTxConfirmed, refreshPositions, refreshPools],
  )

  const executePositionAction = useCallback(
    async (pos: WalletOrcaPosition, action: 'collect_fees' | 'close_position') => {
      if (!wallet.connected || !wallet.address) {
        wallet.openConnectModal()
        return
      }
      setPosBusyId(`${pos.positionPda}:${action}`)
      setPosBanner({
        tone: 'info',
        text:
          action === 'collect_fees'
            ? `Simulating updateFeesAndRewards + collectFeesV2 on ${pos.pair}...`
            : `Simulating full withdraw + collect + close on ${pos.pair}...`,
      })
      try {
        const prep = await prepareLpTransaction({
          action,
          payer: wallet.address,
          poolAddress: pos.whirlpool,
          positionPda: pos.positionPda,
          positionMint: pos.positionMint,
          positionTokenAccount: pos.positionTokenAccount,
          positionTokenProgram: pos.positionTokenProgram,
        })
        if (!prep.simulation.ok) {
          throw new Error(`Simulation rejected: ${JSON.stringify(prep.simulation.err)}`)
        }
        setPosBanner({
          tone: 'info',
          text: `Simulation OK (${prep.simulation.unitsConsumed.toLocaleString()} CU). Approve in wallet...`,
        })
        const sig = await signAndBroadcastOrcaTx({
          unsignedTxBase64: prep.unsignedTxBase64,
          connected: {
            name: wallet.wallet?.name ?? 'Solana Wallet',
            address: wallet.address,
            wallet: wallet.wallet,
            account: wallet.account,
          },
          fallbackSignAndBroadcast: wallet.signAndBroadcast,
        })
        const summary =
          action === 'collect_fees'
            ? `Collected ${fmtNum(pos.feeOwedA, 5)} ${pos.symbolA} + ${fmtNum(pos.feeOwedB, 5)} ${pos.symbolB} from ${pos.pair}`
            : `Withdrew & closed ${pos.pair} Orca LP position`
        setPosBanner({ tone: 'ok', text: summary, signature: sig })
        onTxConfirmed?.({
          kind: action === 'collect_fees' ? 'LP_COLLECT' : 'LP_CLOSE',
          signature: sig,
          summary,
        })
        void refreshPositions()
      } catch (err: any) {
        setPosBanner({ tone: 'err', text: err?.message || 'Position action failed' })
      } finally {
        setPosBusyId(null)
      }
    },
    [wallet, onTxConfirmed, refreshPositions],
  )

  const openFleetModal = (pool: OrcaLpPoolMeta) => {
    setModalAddr(pool.address)
    const isTightKingmaker = pool.rigTier === 4 || pool.rigTier === 5 || pool.rigTier === 6 || pool.rigTier === 7
    const isStableA = pool.symbolA === 'USDC' || pool.symbolA === 'USDT'
    setModalPresetId(isSplashPool(pool.tickSpacing) ? 'full-range' : isTightKingmaker ? 'tight-10' : 'mid-25')
    setModalAutoMint(false)
    setModalInputA(isStableA ? '10' : isTightKingmaker ? '0.1' : '0.15')
    setModalInputB(pool.symbolB === 'USDC' || pool.symbolB === 'USDT' ? '10' : isTightKingmaker ? '0.1' : '100')
    setModalAnchor('A')
    setModalBanner(null)
  }

  return (
    <section className="lp-root" id="orca-lp-opps">
      {/* =====================================================================
          HERO BANNER: COMMUNITY LIQUIDITY RIG // SELF-KINGMAKING ORCA LPs
         ===================================================================== */}
      <div className="lp-banner">
        <div className="lp-banner-left">
          <div className="lp-kicker">
            <Sparkles size={13} />
            COMMUNITY LIQUIDITY RIG // 12Nqk2jy 384-CONFIG ORCA FLEET
          </div>
          <h2 className="lp-title">Browser-Wallet Orca LP Opportunities - Co-Kingmake toroSOL</h2>
          <p className="lp-subtitle">
            Deposit directly from Phantom, Solflare, or Backpack into our owned Orca Whirlpools (Token-2022 native,
            dynamic tick arrays, automatic transfer-fee gross-up). Start with{' '}
            <strong>virtually IL-free SOL / toroSOL</strong> - earning <strong>75% of every Muleta arb swap</strong>{' '}
            while every {feePct(toroTransferFeeBps)} burn permanently lifts the Sanctum SOL floor!
          </p>
          <div className="lp-zero-il-toll">
            <ShieldCheck size={13} style={{ flexShrink: 0, color: 'var(--emerald)' }} />
            <span>
              <strong>EXTERNAL LP ZERO-IL TOLL:</strong> LP earns Orca fees · protocol tolls{' '}
              <strong>{feePct(toroTransferFeeBps)} T22 + 25% rake</strong> → up-only NAV floor
            </span>
          </div>
        </div>
        <div className="lp-banner-stats">
          <div className="lp-stat-chip">
            <span className="lp-stat-chip-label">LP Fee Share</span>
            <span className="lp-stat-chip-val">75.0%</span>
          </div>
          <div className="lp-stat-chip">
            <span className="lp-stat-chip-label">Live 24h Flow</span>
            <span className="lp-stat-chip-val gold">{formatUsd(vol24hUsd, 0)}</span>
          </div>
          <div className="lp-stat-chip">
            <span className="lp-stat-chip-label">Our Orca Configs</span>
            <span className="lp-stat-chip-val cyan">384 / 137 LIVE</span>
          </div>
        </div>
      </div>

      {/* =====================================================================
          MY CONNECTED WALLET ORCA POSITIONS (SPL + T22 AUTO-DISCOVERY)
         ===================================================================== */}
      <div className="lp-positions-card">
        <div className="lp-section-head">
          <div className="lp-section-title">
            <Wallet size={16} color="var(--cyan)" />
            MY CONNECTED WALLET ORCA POSITIONS
            {wallet.connected && (
              <span className="lp-badge cyan">{positions.length} DETECTED</span>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            {wallet.connected ? (
              <button
                type="button"
                className="lp-btn-sm"
                onClick={() => void refreshPositions()}
                disabled={posLoading}
              >
                <RefreshCw size={12} className={posLoading ? 'lp-spin' : ''} />
                {posLoading ? 'SCANNING...' : 'SCAN WALLET NFTs'}
              </button>
            ) : (
              <button type="button" className="lp-btn-sm emerald" onClick={wallet.openConnectModal}>
                <Wallet size={12} /> CONNECT WALLET TO SCAN POSITIONS & COLLECT FEES
              </button>
            )}
          </div>
        </div>

        {posBanner && (
          <div className={`lp-status ${posBanner.tone}`}>
            <span>{posBanner.text}</span>
            {posBanner.signature && (
              <a href={`https://solscan.io/tx/${posBanner.signature}`} target="_blank" rel="noreferrer">
                SOLSCAN TX ↗
              </a>
            )}
          </div>
        )}

        {wallet.connected && positions.length === 0 && !posLoading && (
          <div style={{ fontSize: 12.5, color: 'var(--muted)', fontFamily: 'var(--font-mono)' }}>
            No Orca Whirlpool Position NFTs (Token-2022 or SPL) found in {shortAddr(wallet.address, 5)} yet.
            Open a virtually IL-free SOL / toroSOL or wide-open USDC / toroSOL LP below to start collecting 75% of swap fees!
          </div>
        )}

        {positions.length > 0 && (
          <div className="lp-pos-grid">
            {positions.map((pos) => {
              const collecting = posBusyId === `${pos.positionPda}:collect_fees`
              const closing = posBusyId === `${pos.positionPda}:close_position`
              return (
                <div key={pos.positionPda} className={`lp-pos-item ${pos.isOurConfig ? 'our-config' : ''}`}>
                  <div className="lp-pos-top">
                    <span className="lp-pos-pair">{pos.pair}</span>
                    <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                      {pos.isOurConfig && <span className="lp-badge emerald">OUR CONFIG</span>}
                      <span className={`lp-badge ${pos.inRange ? 'emerald' : 'gold'}`}>
                        {pos.isSplash ? 'SPLASH FULL' : pos.inRange ? 'IN RANGE' : 'OUT OF RANGE'}
                      </span>
                      <span className="lp-badge muted">{pos.isToken2022Position ? 'T22 NFT' : 'SPL NFT'}</span>
                    </div>
                  </div>
                  <div className="lp-pos-meta">
                    <div className="lp-pos-metric">
                      <div className="lp-pos-metric-k">Deposited Position</div>
                      <div className="lp-pos-metric-v">
                        {fmtNum(pos.amountA, 4)} {pos.symbolA}
                        <br />
                        {fmtNum(pos.amountB, 4)} {pos.symbolB}
                      </div>
                    </div>
                    <div className="lp-pos-metric">
                      <div className="lp-pos-metric-k">Live Uncollected Fees</div>
                      <div className="lp-pos-metric-v fees">
                        +{fmtNum(pos.feeOwedA, 6)} {pos.symbolA}
                        <br />+{fmtNum(pos.feeOwedB, 6)} {pos.symbolB}
                      </div>
                    </div>
                  </div>
                  <div style={{ fontSize: 10.5, fontFamily: 'var(--font-mono)', color: 'var(--muted)' }}>
                    Ticks [{pos.tickLower}, {pos.tickUpper}] · NFT{' '}
                    <a
                      href={`https://solscan.io/token/${pos.positionMint}`}
                      target="_blank"
                      rel="noreferrer"
                      style={{ color: 'var(--cyan)' }}
                    >
                      {shortAddr(pos.positionMint, 4)} ↗
                    </a>
                  </div>
                  <div className="lp-pos-actions">
                    <button
                      type="button"
                      className="lp-btn-sm emerald"
                      disabled={Boolean(posBusyId)}
                      onClick={() => void executePositionAction(pos, 'collect_fees')}
                    >
                      {collecting ? <Loader2 size={12} className="lp-spin" /> : <Coins size={12} />}
                      {collecting ? 'COLLECTING...' : 'COLLECT FEES'}
                    </button>
                    <button
                      type="button"
                      className="lp-btn-sm crimson"
                      disabled={Boolean(posBusyId)}
                      onClick={() => void executePositionAction(pos, 'close_position')}
                    >
                      {closing ? <Loader2 size={12} className="lp-spin" /> : <X size={12} />}
                      {closing ? 'CLOSING...' : 'WITHDRAW & CLOSE'}
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* =====================================================================
          FLAGSHIP DUO: #1 SOL/toroSOL (IL-FREE) + #2 USDC/toroSOL (WIDE OPEN L=0)
         ===================================================================== */}
      <div className="lp-flagship-grid">
        {/* FLAGSHIP #1: LIVE 3-TIER SOL / toroSOL CONSTELLATION */}
        <div className="lp-card flagship-emerald" id="lp-sol-toro-card">
          <div className="lp-badge-row">
            <span className="lp-badge emerald">
              <ShieldCheck size={12} /> VIRTUALLY IL-FREE (100% SOL-BACKED MONOTONIC LST)
            </span>
            <span className="lp-badge cyan">
              TIER {selectedSolTier} LIVE · ts={solToroPool.tickSpacing} · {(solToroPool.feeRate / 100).toFixed(solToroPool.feeRate % 100 === 0 ? 0 : 1)}bp FEE
            </span>
            <span className="lp-badge muted">25% PROTO → 75% TO LPs</span>
          </div>

          {/* Live Multi-Tier Rig Selector (Tier 1 Flagship | Tier 0 2bp Funnel | Tier 2 300bp FOMO Shield) */}
          <div className="lp-tier-switcher" role="tablist" aria-label="Select SOL/toroSOL Kingmaker tier">
            {(
              [
                {
                  t: 1 as const,
                  title: 'TIER 1 · 30bp MULETA',
                  sub: `3m5V · ts=8 · ${formatUsd(solToroTiers[1].tvlUsd, 0)} TVL`,
                  preset: 'arber-snipe',
                },
                {
                  t: 0 as const,
                  title: 'TIER 0 · 2bp FUNNEL',
                  sub: `ENoK · ts=4 · LIVE L>0`,
                  preset: 'arber-snipe',
                },
                {
                  t: 2 as const,
                  title: `TIER 2 · ${(solToroTiers[2].feeRate / 100).toFixed(0)}bp SHIELD`,
                  sub: `6hJB · ts=64 · FOMO FLIP`,
                  preset: 'fomo-shield',
                },
              ]
            ).map((opt) => (
              <button
                key={opt.t}
                type="button"
                role="tab"
                aria-selected={selectedSolTier === opt.t}
                className={`lp-tier-switch-btn ${selectedSolTier === opt.t ? 'active' : ''}`}
                onClick={() => {
                  setSelectedSolTier(opt.t)
                  setSolPresetId(opt.preset)
                  setSolBanner(null)
                }}
              >
                <strong>{opt.title}</strong>
                <span>{opt.sub}</span>
              </button>
            ))}
          </div>

          <div className="lp-pool-header">
            <div>
              <div className="lp-pool-name">
                SOL / toroSOL
                <span className="lp-badge emerald">TVL {formatUsd(solToroPool.tvlUsd, 0)}</span>
              </div>
              <div className="lp-pool-addr">
                <span>Pool {shortAddr(solToroPool.address, 5)} · Config {shortAddr(solToroPool.config, 5)}</span>
                <a href={`https://solscan.io/account/${solToroPool.address}`} target="_blank" rel="noreferrer">
                  Solscan ↗
                </a>
                <a href={orcaPoolDeepLink(solToroPool)} target="_blank" rel="noreferrer">
                  Orca ↗
                </a>
              </div>
            </div>
            <div style={{ textAlign: 'right', fontFamily: 'var(--font-mono)' }}>
              <div style={{ fontSize: 10, color: 'var(--muted)' }}>LIVE SANCTUM FLOOR</div>
              <div style={{ fontSize: 16, fontWeight: 800, color: 'var(--emerald)' }}>
                {navSol.toFixed(5)} SOL/toro
              </div>
            </div>
          </div>

          <div className="lp-why-grid">
            <div className="lp-why-tile">
              <strong>0% SOL/USD IL EXPOSURE</strong>
              Both legs are 100% SOL-denominated. SOL can drop -50% or 3x vs USD and your SOL/toroSOL ratio barely
              flinches.
            </div>
            <div className="lp-why-tile">
              <strong>MONOTONIC SANCTUM FLOOR</strong>
              Unmodified SP12tWFx backing + {feePct(toroTransferFeeBps)} T22 burn tax lifts NAV strictly upward (+{((navSol - 1) * 100).toFixed(1)}
              % since launch).
            </div>
            <div className="lp-why-tile">
              <strong>24/7 MULETA ARB FLOW</strong>
              1,519+ automated waves (98.7% snipe fill) push continuous swap volume right through active ticks - 75% of
              fees go straight to LPs!
            </div>
          </div>

          {/* Range Presets */}
          <div>
            <div className="lp-label">
              <span>1. SELECT CONCENTRATED RANGE BAND</span>
              <span style={{ color: 'var(--cyan)' }}>
                [{solTicks.minHumanPrice.toFixed(4)} .. {solTicks.maxHumanPrice.toFixed(4)} SOL/toro]
              </span>
            </div>
            <div className="lp-preset-grid">
              {SOL_TORO_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className={`lp-range-btn ${solPresetId === preset.id ? 'active' : ''}`}
                  onClick={() => {
                    setSolPresetId(preset.id)
                    if (preset.solOnlyHint) setSolAutoMint(true)
                  }}
                >
                  <div className="lp-range-btn-title">{preset.label}</div>
                  <div className="lp-range-btn-sub">{preset.sublabel}</div>
                </button>
              ))}
            </div>
          </div>

          {/* 1-Click Auto-Mint vs Dual Wallet Mode */}
          <div>
            <div className="lp-label">
              <span>2. DEPOSIT MODE & AMOUNT</span>
              <span style={{ color: 'var(--emerald)' }}>
                {solQuote.depositMode === 'SINGLE_A'
                  ? '100% SOL SINGLE-SIDED (0% T22 FEE!)'
                  : solAutoMint
                    ? 'ATOMIC 0% SANCTUM MINT + LP IN 1 TX'
                    : 'DIRECT WALLET SOL + toroSOL'}
              </span>
            </div>
            <div className="lp-mode-switch" style={{ marginBottom: 10 }}>
              <button
                type="button"
                className={`lp-mode-btn ${solAutoMint ? 'active' : ''}`}
                onClick={() => setSolAutoMint(true)}
              >
                <Zap size={11} style={{ verticalAlign: -1, marginRight: 4 }} />
                1-CLICK SOL ONLY (0% AUTO-MINT)
              </button>
              <button
                type="button"
                className={`lp-mode-btn ${!solAutoMint ? 'active' : ''}`}
                onClick={() => setSolAutoMint(false)}
              >
                DUAL WALLET (SOL + toroSOL)
              </button>
            </div>

            {solAutoMint ? (
              <div className="lp-input-wrap">
                <div className="lp-input-head">
                  <span>TOTAL SOL TO DEPLOY (SPLITS ATOMICALLY)</span>
                  <span>≈ {formatUsd((Number(solInputA) || 0) * solUsd, 2)}</span>
                </div>
                <input
                  className="lp-input-field"
                  type="number"
                  min="0.02"
                  step="0.05"
                  value={solInputA}
                  onChange={(e) => setSolInputA(e.target.value)}
                />
                <div className="lp-quick-row">
                  {['0.1', '0.25', '0.5', '1.0', '2.5'].map((v) => (
                    <button key={v} type="button" className="lp-quick-btn" onClick={() => setSolInputA(v)}>
                      {v} SOL
                    </button>
                  ))}
                  <span style={{ marginLeft: 'auto', fontSize: 10.5, fontFamily: 'var(--font-mono)', color: 'var(--muted)', alignSelf: 'center' }}>
                    Slippage: {(solSlippageBps / 100).toFixed(1)}%
                  </span>
                </div>
              </div>
            ) : (
              <div className="lp-inputs-row">
                <div className="lp-input-wrap">
                  <div className="lp-input-head">
                    <span>SOL (WSOL WRAP)</span>
                    <span>{solAnchor === 'A' ? 'ANCHOR' : 'PAIRED'}</span>
                  </div>
                  <input
                    className="lp-input-field"
                    type="number"
                    min="0"
                    step="0.05"
                    value={solAnchor === 'A' ? solInputA : fmtNum(solQuote.uiGrossA, 4)}
                    onChange={(e) => {
                      setSolAnchor('A')
                      setSolInputA(e.target.value)
                    }}
                  />
                </div>
                <div className="lp-input-wrap">
                  <div className="lp-input-head">
                    <span>toroSOL (INCL. {feePct(toroTransferFeeBps)} T22)</span>
                    <span>{solAnchor === 'B' ? 'ANCHOR' : 'PAIRED'}</span>
                  </div>
                  <input
                    className="lp-input-field"
                    type="number"
                    min="0"
                    step="0.05"
                    value={solAnchor === 'B' ? solInputB : fmtNum(solQuote.uiGrossB, 4)}
                    onChange={(e) => {
                      setSolAnchor('B')
                      setSolInputB(e.target.value)
                    }}
                  />
                </div>
              </div>
            )}
          </div>

          {/* Live Quote & Transfer-Fee Breakdown */}
          <div className="lp-quote-box">
            <div className="lp-quote-row">
              <span className="lp-quote-k">Computed Liquidity Δ (L)</span>
              <span className="lp-quote-v cyan">{solQuote.quotable ? solQuote.liquidity.toLocaleString() : '—'}</span>
            </div>
            <div className="lp-quote-row">
              <span className="lp-quote-k">Net Vault Deposit (SOL + toroSOL)</span>
              <span className="lp-quote-v">
                {fmtNum(solQuote.uiNetA, 4)} SOL + {fmtNum(solQuote.uiNetB, 4)} toroSOL
              </span>
            </div>
            <div className="lp-quote-row">
              <span className="lp-quote-k">
                T22 Transfer-Fee Gross-Up ({feePct(toroTransferFeeBps)})
              </span>
              <span className="lp-quote-v gold">
                +{fmtNum(solQuote.uiT22FeeB, 5)} toroSOL (burned → lifts floor!)
              </span>
            </div>
            {solAutoMint && solQuote.autoMintSolLamports > 0n && (
              <div className="lp-quote-row">
                <span className="lp-quote-k">Atomic Sanctum 0% Mint Leg</span>
                <span className="lp-quote-v emerald">
                  {(Number(solQuote.autoMintSolLamports) / 1e9).toFixed(4)} SOL → {fmtNum(solQuote.uiGrossB, 4)} toroSOL
                </span>
              </div>
            )}
            <div className="lp-quote-divider" />
            <div className="lp-quote-row">
              <span className="lp-quote-k">Projected Active Pool Share</span>
              <span className="lp-quote-v emerald">{show(solQuote.lpSharePct, (n) => n.toFixed(2))}% of active L</span>
            </div>
            <div className="lp-quote-row">
              <span className="lp-quote-k">Est. Daily LP Fees / APR (at {formatUsd(vol24hUsd, 0)}/d)</span>
              <span className="lp-quote-v emerald">
                {formatUsd(solQuote.estDailyFeesUsd, 2)}/day · {show(solQuote.estAprPct, (n) => n.toFixed(0))}% APR
              </span>
            </div>
          </div>

          {/* Interactive IL Comparison vs Volatile Pair */}
          <div className="lp-il-box">
            <div className="lp-label" style={{ marginBottom: 0 }}>
              <span>IMPERMANENT LOSS SIMULATOR // SOL/toroSOL vs VOLATILE PAIRS</span>
              <span style={{ color: 'var(--emerald)' }}>DUNN (2026) INVERSION</span>
            </div>
            <div className="lp-il-slider-row">
              <span>SOL/USD Move:</span>
              <input
                type="range"
                min={-60}
                max={150}
                step={5}
                value={ilSolUsdSwing}
                onChange={(e) => setIlSolUsdSwing(Number(e.target.value))}
              />
              <strong style={{ minWidth: 54, textAlign: 'right', color: ilSolUsdSwing < 0 ? '#ff627d' : 'var(--emerald)' }}>
                {ilSolUsdSwing >= 0 ? `+${ilSolUsdSwing}%` : `${ilSolUsdSwing}%`}
              </strong>
            </div>
            <div className="lp-il-slider-row">
              <span>toroSOL NAV Climb:</span>
              <input
                type="range"
                min={1}
                max={25}
                step={1}
                value={ilNavClimb}
                onChange={(e) => setIlNavClimb(Number(e.target.value))}
              />
              <strong style={{ minWidth: 54, textAlign: 'right', color: 'var(--emerald)' }}>+{ilNavClimb}%</strong>
            </div>
            <div className="lp-il-compare">
              <div className="lp-il-pill safe">
                <div style={{ fontSize: 10, color: 'var(--muted)' }}>SOL / toroSOL IL</div>
                <div className="lp-il-pill-val" style={{ color: 'var(--emerald)' }}>
                  {ilCompare.solToroFullIlPct.toFixed(3)}%
                </div>
                <div style={{ fontSize: 10, color: 'var(--muted)' }}>
                  CLMM ±8% IL: {ilCompare.solToroClmmIlPct.toFixed(2)}%
                </div>
              </div>
              <div className="lp-il-pill danger">
                <div style={{ fontSize: 10, color: 'var(--muted)' }}>VOLATILE SOL/USDC CLMM IL</div>
                <div className="lp-il-pill-val" style={{ color: '#ff627d' }}>
                  {ilCompare.volatileClmmIlPct.toFixed(2)}%
                </div>
                <div style={{ fontSize: 10, color: 'var(--muted)' }}>
                  Full-range IL: {ilCompare.volatileFullIlPct.toFixed(2)}%
                </div>
              </div>
            </div>
            <div className="lp-il-bench">
              {IL_BENCHMARKS_FULL_RANGE.map((b) => (
                <div key={b.scenario} className="lp-il-bench-item">
                  <span style={{ color: 'var(--muted)' }}>{b.scenario}</span>
                  <strong style={{ color: b.safe ? 'var(--emerald)' : '#ff627d' }}>{b.ilPct.toFixed(2)}%</strong>
                </div>
              ))}
            </div>
          </div>

          {solBanner && (
            <div className={`lp-status ${solBanner.tone}`}>
              <span>{solBanner.text}</span>
              <div style={{ display: 'flex', gap: 10 }}>
                {solBanner.signature && (
                  <a href={`https://solscan.io/tx/${solBanner.signature}`} target="_blank" rel="noreferrer">
                    SOLSCAN TX ↗
                  </a>
                )}
                {solBanner.positionMint && (
                  <a href={`https://solscan.io/token/${solBanner.positionMint}`} target="_blank" rel="noreferrer">
                    POSITION NFT ↗
                  </a>
                )}
              </div>
            </div>
          )}

          <button
            type="button"
            className="lp-cta emerald"
            disabled={solBusy || !solQuote?.quotable}
            onClick={() =>
              void executeOpenPosition({
                pool: solToroPool,
                quote: solQuote,
                autoMintToroSol: solAutoMint,
                setBusy: setSolBusy,
                setBanner: setSolBanner,
              })
            }
          >
            {solBusy ? (
              <>
                <Loader2 size={17} className="lp-spin" /> SIMULATING & SIGNING...
              </>
            ) : !wallet.connected ? (
              <>
                <Wallet size={17} /> CONNECT WALLET TO OPEN IL-FREE SOL / toroSOL LP
              </>
            ) : (
              <>
                <Flame size={17} />
                {solAutoMint
                  ? `1-CLICK MINT + OPEN SOL/toroSOL LP (${fmtNum(solQuote.totalSolNeeded, 3)} SOL)`
                  : `OPEN SOL/toroSOL LP (${fmtNum(solQuote.uiGrossA, 3)} SOL + ${fmtNum(solQuote.uiGrossB, 3)} toro)`}
              </>
            )}
          </button>
        </div>

        {/* FLAGSHIP #2: USDC / toroSOL (TIER 3 LIVE BRIDGE) */}
        <div className="lp-card flagship-gold" id="lp-usdc-toro-card">
          <div className="lp-badge-row">
            {BigInt(usdcToroPool.liquidity || '0') === 0n ? (
              <span className="lp-badge gold">
                <Zap size={12} /> WIDE OPEN (L=0) // EARN 100% OF LP FEES
              </span>
            ) : (
              <span className="lp-badge emerald">
                <CheckCircle2 size={12} /> LIVE TIER 3 ACTIVE // JUPITER DIRECT USDC ROUTING
              </span>
            )}
            <span className="lp-badge cyan">TIER 3 SIDE-POOL RIG · ts=64 · {(usdcToroPool.feeRate / 100).toFixed(0)}bp</span>
          </div>

          <div className="lp-pool-header">
            <div>
              <div className="lp-pool-name">
                USDC / toroSOL
                <span className={`lp-badge ${BigInt(usdcToroPool.liquidity || '0') > 0n ? 'emerald' : 'gold'}`}>
                  {BigInt(usdcToroPool.liquidity || '0') > 0n
                    ? `CLMM ACTIVE · ${formatUsd(usdcToroPool.tvlUsd, 2)}`
                    : 'RESTORE USDC ROUTING'}
                </span>
              </div>
              <div className="lp-pool-addr">
                <span>Pool {shortAddr(usdcToroPool.address, 5)} · Config {shortAddr(usdcToroPool.config, 5)}</span>
                <a href={`https://solscan.io/account/${usdcToroPool.address}`} target="_blank" rel="noreferrer">
                  Solscan ↗
                </a>
                <a href={orcaPoolDeepLink(usdcToroPool)} target="_blank" rel="noreferrer">
                  Orca ↗
                </a>
              </div>
            </div>
            <div style={{ textAlign: 'right', fontFamily: 'var(--font-mono)' }}>
              <div style={{ fontSize: 10, color: 'var(--muted)' }}>LIVE NAV USD</div>
              <div style={{ fontSize: 16, fontWeight: 800, color: 'var(--gold)' }}>
                {formatUsd(solUsd * navSol, 2)}/toro
              </div>
            </div>
          </div>

          <div className="lp-why-tile gold" style={{ fontSize: 12.5 }}>
            <strong>ZERO-BAIT MACRO TRIANGLE // +236.8bp CLEAR · JUPITER LIVE</strong>
            <code>559rsvoX</code> is LIVE on mainnet completing our zero-bait 3-venue loop:{' '}
            <strong>BSddxwYW SOL/USDC (3bp) ↔ Sanctum SP12tWFx (0bp) ↔ USDC/toroSOL (30bp)</strong>. Every ±2.5%
            SOL/USD swing triggers natural Jupiter arbs - deposit now while pool depth is thin to capture a massive
            share of <strong>75% LP swap fees</strong>!
          </div>

          {/* Range Presets */}
          <div>
            <div className="lp-label">
              <span>1. SELECT USD PRICE RUNWAY</span>
              <span style={{ color: 'var(--gold)' }}>
                [${usdcTicks.minHumanPrice.toFixed(1)} .. ${usdcTicks.maxHumanPrice.toFixed(1)} / toro]
              </span>
            </div>
            <div className="lp-preset-grid cols-3">
              {USDC_TORO_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className={`lp-range-btn ${usdcPresetId === preset.id ? 'active-gold' : ''}`}
                  onClick={() => setUsdcPresetId(preset.id)}
                >
                  <div className="lp-range-btn-title">{preset.label}</div>
                  <div className="lp-range-btn-sub">{preset.sublabel}</div>
                </button>
              ))}
            </div>
          </div>

          {/* USDC + toroSOL Inputs */}
          <div>
            <div className="lp-label">
              <span>2. DEPOSIT AMOUNTS</span>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer', color: 'var(--cyan)' }}>
                <input
                  type="checkbox"
                  checked={usdcAutoMint}
                  onChange={(e) => setUsdcAutoMint(e.target.checked)}
                />
                AUTO-MINT toroSOL FROM SOL (0%)
              </label>
            </div>
            <div className="lp-inputs-row">
              <div className="lp-input-wrap">
                <div className="lp-input-head">
                  <span>USDC</span>
                  <span>{usdcAnchor === 'A' ? 'ANCHOR' : 'PAIRED'}</span>
                </div>
                <input
                  className="lp-input-field"
                  type="number"
                  min="1"
                  step="5"
                  value={usdcAnchor === 'A' ? usdcInputA : fmtNum(usdcQuote.uiGrossA, 2)}
                  onChange={(e) => {
                    setUsdcAnchor('A')
                    setUsdcInputA(e.target.value)
                  }}
                />
                <div className="lp-quick-row">
                  {['10', '25', '50', '100'].map((v) => (
                    <button
                      key={v}
                      type="button"
                      className="lp-quick-btn"
                      onClick={() => {
                        setUsdcAnchor('A')
                        setUsdcInputA(v)
                      }}
                    >
                      ${v}
                    </button>
                  ))}
                </div>
              </div>
              <div className="lp-input-wrap">
                <div className="lp-input-head">
                  <span>{usdcAutoMint ? 'AUTO-MINT toroSOL' : `toroSOL (INCL. ${feePct(toroTransferFeeBps)} T22)`}</span>
                  <span>{usdcAnchor === 'B' ? 'ANCHOR' : 'PAIRED'}</span>
                </div>
                <input
                  className="lp-input-field"
                  type="number"
                  min="0"
                  step="0.05"
                  value={usdcAnchor === 'B' ? usdcInputB : fmtNum(usdcQuote.uiGrossB, 4)}
                  onChange={(e) => {
                    setUsdcAnchor('B')
                    setUsdcInputB(e.target.value)
                  }}
                />
              </div>
            </div>
          </div>

          <div className="lp-quote-box">
            <div className="lp-quote-row">
              <span className="lp-quote-k">Computed Liquidity Δ (L)</span>
              <span className="lp-quote-v cyan">{usdcQuote.quotable ? usdcQuote.liquidity.toLocaleString() : '—'}</span>
            </div>
            <div className="lp-quote-row">
              <span className="lp-quote-k">Net Vault Deposit</span>
              <span className="lp-quote-v">
                ${fmtNum(usdcQuote.uiNetA, 2)} USDC + {fmtNum(usdcQuote.uiNetB, 4)} toroSOL
              </span>
            </div>
            <div className="lp-quote-row">
              <span className="lp-quote-k">T22 Gross-Up ({feePct(toroTransferFeeBps)} burn floor lift)</span>
              <span className="lp-quote-v gold">+{fmtNum(usdcQuote.uiT22FeeB, 5)} toroSOL</span>
            </div>
            {usdcAutoMint && usdcQuote.autoMintSolLamports > 0n && (
              <div className="lp-quote-row">
                <span className="lp-quote-k">Atomic Sanctum SOL Needed</span>
                <span className="lp-quote-v emerald">
                  {(Number(usdcQuote.autoMintSolLamports) / 1e9).toFixed(4)} SOL (0% mint fee)
                </span>
              </div>
            )}
            <div className="lp-quote-divider" />
            <div className="lp-quote-row">
              <span className="lp-quote-k">Your Pool Share</span>
              <span className="lp-quote-v gold">{show(usdcQuote.lpSharePct, (n) => n.toFixed(1))}% OF ALL LP FEES</span>
            </div>
            <div className="lp-quote-row">
              <span className="lp-quote-k">
                {BigInt(usdcToroPool.liquidity || '0') > 0n ? 'Est. Daily LP Yield' : 'Est. Reactivated Yield'}
              </span>
              <span className="lp-quote-v emerald">
                {formatUsd(usdcQuote.estDailyFeesUsd, 2)}/day · {show(usdcQuote.estAprPct, (n) => n.toFixed(0))}% APR
              </span>
            </div>
          </div>

          {usdcBanner && (
            <div className={`lp-status ${usdcBanner.tone}`}>
              <span>{usdcBanner.text}</span>
              {usdcBanner.signature && (
                <a href={`https://solscan.io/tx/${usdcBanner.signature}`} target="_blank" rel="noreferrer">
                  SOLSCAN TX ↗
                </a>
              )}
            </div>
          )}

          <button
            type="button"
            className="lp-cta gold"
            disabled={usdcBusy || !usdcQuote?.quotable}
            onClick={() =>
              void executeOpenPosition({
                pool: usdcToroPool,
                quote: usdcQuote,
                autoMintToroSol: usdcAutoMint,
                setBusy: setUsdcBusy,
                setBanner: setUsdcBanner,
              })
            }
          >
            {usdcBusy ? (
              <>
                <Loader2 size={17} className="lp-spin" /> SIMULATING & SIGNING...
              </>
            ) : !wallet.connected ? (
              <>
                <Wallet size={17} />{' '}
                {BigInt(usdcToroPool.liquidity || '0') > 0n
                  ? 'CONNECT WALLET TO LP USDC / toroSOL'
                  : 'CONNECT WALLET TO REACTIVATE USDC / toroSOL'}
              </>
            ) : (
              <>
                <Zap size={17} /> DEPOSIT INTO USDC / toroSOL TIER 3 ({formatUsd(usdcQuote.depositUsd, 0)})
              </>
            )}
          </button>
        </div>
      </div>

      {/* =====================================================================
          8-RIG MAXIMUM KINGMAKER CONSTELLATION (8/8 LIVE · 98.8/98.8 KBI · 100% ROUTES!)
         ===================================================================== */}
      <div className="lp-card">
        <div className="lp-section-head">
          <div className="lp-section-title">
            <Layers size={16} color="var(--gold)" />
            SELF-KINGMAKING 8-RIG CONSTELLATION (8 / 8 LIVE · 98.12 FTDI · 100% ROUTE COVERAGE · 340 STANDBY)
          </div>
          <span className="lp-badge emerald">8 / 8 LIVE · 98.8 / 98.8 KBI</span>
        </div>
        <div className="lp-tiers-grid">
          {KINGMAKER_SIDE_POOL_ROADMAP.map((t) => {
            const isLive = t.status.startsWith('LIVE')
            return (
              <div
                key={t.tier}
                className={`lp-tier-tile ${isLive ? 'live' : ''}`}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                  <span className="lp-badge muted">{t.tier}</span>
                  <span className={`lp-badge ${isLive ? 'emerald' : 'cyan'}`}>{t.status}</span>
                </div>
                <div style={{ fontFamily: 'var(--font-display)', fontWeight: 700, fontSize: 15 }}>{t.pair}</div>
                <div style={{ fontFamily: 'var(--font-mono)', fontSize: 10.5, color: 'var(--cyan)' }}>
                  {t.spec} · Clear {t.clearBps}
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--muted)', lineHeight: 1.4, flex: 1 }}>{t.role}</div>
                <button
                  type="button"
                  className="lp-btn-sm emerald"
                  style={{ marginTop: 4, justifyContent: 'center' }}
                  onClick={() => {
                    const rt = t.rigTier
                    if (rt === 3) {
                      document.getElementById('lp-usdc-toro-card')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
                    } else if (rt === 4) {
                      openFleetModal(jitoToroPool)
                    } else if (rt === 5) {
                      openFleetModal(msolToroPool)
                    } else if (rt === 6) {
                      openFleetModal(usdtToroPool)
                    } else if (rt === 7) {
                      openFleetModal(infToroPool)
                    } else {
                      setSelectedSolTier(rt)
                      setSolPresetId(rt === 2 ? 'fomo-shield' : 'arber-snipe')
                      document.getElementById('lp-sol-toro-card')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
                    }
                  }}
                >
                  <Zap size={11} /> SELECT &amp; LP {t.tier}
                </button>
              </div>
            )
          })}
        </div>
      </div>

      {/* =====================================================================
          OUR-CONFIG ORCA FLEET LP OPPORTUNITIES TABLE (12Nqk2jy's 384 CONFIGS)
         ===================================================================== */}
      <div className="lp-card">
        <div className="lp-section-head">
          <div className="lp-section-title">
            <Coins size={16} color="var(--emerald)" />
            OUR-CONFIG ORCA FLEET LP OPPORTUNITIES (12Nqk2jy · 384 CONFIGS)
          </div>
          <button
            type="button"
            className="lp-btn-sm"
            onClick={() => void refreshPools()}
            disabled={poolsRefreshing}
          >
            <RefreshCw size={12} className={poolsRefreshing ? 'lp-spin' : ''} />
            REFRESH ON-CHAIN STATE
          </button>
        </div>

        <div className="lp-filter-bar">
          <div className="lp-filter-pills">
            {(
              [
                ['ALL', `ALL POOLS (${fleetOnlyPools.length})`],
                ['LOW_IL', 'LOW IL / MAJORS'],
                ['DUAL', 'DUAL-CONTROL (12N+331)'],
                ['SPLASH', 'SPLASH FULL-RANGE'],
                ['CLMM', 'CLMM CONCENTRATED'],
              ] as Array<[FleetFilter, string]>
            ).map(([key, lbl]) => (
              <button
                key={key}
                type="button"
                className={`lp-filter-pill ${fleetFilter === key ? 'active' : ''}`}
                onClick={() => setFleetFilter(key)}
              >
                {lbl}
              </button>
            ))}
          </div>
          <input
            className="lp-search"
            placeholder="Filter pair, pool, config..."
            value={fleetSearch}
            onChange={(e) => setFleetSearch(e.target.value)}
          />
        </div>

        <div className="lp-table-wrap">
          <table className="lp-table">
            <thead>
              <tr>
                <th>Pool & Config</th>
                <th>Type</th>
                <th>TVL</th>
                <th>Fee Lever</th>
                <th>Proto Rake</th>
                <th>Live Gap</th>
                <th>IL Risk</th>
                <th>Browser Wallet LP</th>
              </tr>
            </thead>
            <tbody>
              {filteredFleet.map((p) => {
                const splash = isSplashPool(p.tickSpacing)
                const t22Fee = derive([p.t22FeeBpsA, p.t22FeeBpsB], Math.max)
                return (
                  <tr key={p.address}>
                    <td>
                      <div className="lp-pair-cell">
                        <div className="lp-pair-main">
                          {p.pair}
                          {p.rigTier === 4 && <span className="lp-badge cyan">TIER 4A LIVE</span>}
                          {p.rigTier === 5 && <span className="lp-badge cyan">TIER 4B LIVE</span>}
                          {p.rigTier === 6 && <span className="lp-badge gold">TIER 3B LIVE</span>}
                          {p.rigTier === 7 && <span className="lp-badge cyan">TIER 4C LIVE</span>}
                          {p.dualControl && <span className="lp-badge emerald">DUAL-CONTROL</span>}
                          {p.hookBricked && <span className="lp-badge crimson">HOOK BRICKED</span>}
                          {t22Fee !== 0 && (
                            <span className="lp-badge gold">T22 {feePct(t22Fee)}</span>
                          )}
                        </div>
                        <div className="lp-pair-sub">
                          {shortAddr(p.address, 4)} · cfg {shortAddr(p.config, 4)} · {p.kingmakerRole}
                        </div>
                      </div>
                    </td>
                    <td>
                      <span className={`lp-badge ${splash ? 'cyan' : 'muted'}`}>
                        {splash ? 'SPLASH FULL' : `CLMM ts=${p.tickSpacing}`}
                      </span>
                    </td>
                    <td style={{ fontWeight: 700 }}>{formatUsd(p.tvlUsd, 2)}</td>
                    <td style={{ color: 'var(--cyan)', fontWeight: 700 }}>
                      {(p.feeRate / 100).toFixed(p.feeRate % 100 === 0 ? 0 : 1)}bp
                    </td>
                    <td>
                      <span className={`lp-badge ${p.protocolFeeRate >= 2500 ? 'emerald' : 'muted'}`}>
                        {(p.protocolFeeRate / 100).toFixed(0)}%
                      </span>
                    </td>
                    <td
                      style={{
                        color:
                          p.gapBps == null
                            ? 'var(--muted)'
                            : Math.abs(p.gapBps) >= 20
                              ? 'var(--gold)'
                              : 'var(--emerald)',
                        fontWeight: 700,
                      }}
                    >
                      {p.gapBps == null ? '--' : `${p.gapBps > 0 ? '+' : ''}${p.gapBps.toFixed(1)}bp`}
                    </td>
                    <td>
                      <span
                        className={`lp-badge ${
                          p.ilRisk === 'IL-FREE LST'
                            ? 'emerald'
                            : p.ilRisk === 'SOL/USD MODERATE' || p.ilRisk === 'CORRELATED'
                              ? 'gold'
                              : 'crimson'
                        }`}
                      >
                        {p.ilRisk}
                      </span>
                    </td>
                    <td>
                      <div style={{ display: 'flex', gap: 6 }}>
                        {p.hookBricked ? (
                          <button
                            type="button"
                            className="lp-btn-sm crimson"
                            disabled
                            title="TransferHook program 8h5bqpsB ProgramData is permanently closed on mainnet"
                          >
                            HOOK CLOSED
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="lp-btn-sm emerald"
                            onClick={() => openFleetModal(p)}
                          >
                            <Zap size={11} /> DEPOSIT LP
                          </button>
                        )}
                        <a
                          className="lp-btn-sm"
                          href={orcaPoolDeepLink(p)}
                          target="_blank"
                          rel="noreferrer"
                        >
                          ORCA <ExternalLink size={11} />
                        </a>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* =====================================================================
          UNIVERSAL OUR-CONFIG ORCA FLEET DEPOSIT MODAL
         ===================================================================== */}
      {modalPool && modalQuote && (
        <div className="lp-modal-backdrop" onClick={() => !modalBusy && setModalAddr(null)}>
          <div className="lp-modal" onClick={(e) => e.stopPropagation()}>
            <div className="lp-modal-head">
              <div>
                <div className="lp-badge-row" style={{ marginBottom: 6 }}>
                  <span className="lp-badge cyan">
                    {isSplashPool(modalPool.tickSpacing)
                      ? 'SPLASH POOL (FULL-RANGE [-427648, 427648])'
                      : `CLMM WHIRLPOOL ts=${modalPool.tickSpacing}`}
                  </span>
                  <span className="lp-badge emerald">
                    {(modalPool.feeRate / 100).toFixed(1)}bp FEE · {(modalPool.protocolFeeRate / 100).toFixed(0)}% RAKE
                  </span>
                </div>
                <div className="lp-pool-name">{modalPool.pair} - Browser Wallet LP</div>
                <div className="lp-pool-addr">
                  <span>Pool {shortAddr(modalPool.address, 6)} · Config {shortAddr(modalPool.config, 5)}</span>
                </div>
              </div>
              <button
                type="button"
                className="lp-icon-btn"
                onClick={() => !modalBusy && setModalAddr(null)}
                aria-label="Close deposit modal"
              >
                <X size={16} />
              </button>
            </div>

            {!isSplashPool(modalPool.tickSpacing) && (
              <div>
                <div className="lp-label">
                  <span>CONCENTRATED RANGE</span>
                  <span style={{ color: 'var(--cyan)' }}>
                    Ticks [{modalTicks.tickLower}, {modalTicks.tickUpper}]
                  </span>
                </div>
                <div className="lp-preset-grid">
                  {GENERIC_CLMM_PRESETS.map((pr) => (
                    <button
                      key={pr.id}
                      type="button"
                      className={`lp-range-btn ${modalPresetId === pr.id ? 'active' : ''}`}
                      onClick={() => setModalPresetId(pr.id)}
                    >
                      <div className="lp-range-btn-title">{pr.label}</div>
                      <div className="lp-range-btn-sub">{pr.sublabel}</div>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {(modalPool.mintA === CHAIN.TORO_MINT || modalPool.mintB === CHAIN.TORO_MINT) && (
              <div className="lp-label" style={{ marginBottom: 0 }}>
                <span>DEPOSIT MODE</span>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer', color: 'var(--cyan)' }}>
                  <input
                    type="checkbox"
                    checked={modalAutoMint}
                    onChange={(e) => setModalAutoMint(e.target.checked)}
                  />
                  AUTO-MINT toroSOL LEG FROM SOL (0% FEE)
                </label>
              </div>
            )}

            <div className="lp-inputs-row">
              <div className="lp-input-wrap">
                <div className="lp-input-head">
                  <span>
                    {modalPool.symbolA}
                    {modalPool.t22FeeBpsA !== 0 ? ` (T22 ${feePct(modalPool.t22FeeBpsA)})` : ''}
                  </span>
                  <span>{modalAnchor === 'A' ? 'ANCHOR' : 'PAIRED'}</span>
                </div>
                <input
                  className="lp-input-field"
                  type="number"
                  min="0"
                  step="any"
                  value={modalAnchor === 'A' ? modalInputA : fmtNum(modalQuote.uiGrossA, 5)}
                  onChange={(e) => {
                    setModalAnchor('A')
                    setModalInputA(e.target.value)
                  }}
                />
              </div>
              <div className="lp-input-wrap">
                <div className="lp-input-head">
                  <span>
                    {modalPool.symbolB}
                    {modalPool.t22FeeBpsB !== 0 ? ` (T22 ${feePct(modalPool.t22FeeBpsB)})` : ''}
                  </span>
                  <span>{modalAnchor === 'B' ? 'ANCHOR' : 'PAIRED'}</span>
                </div>
                <input
                  className="lp-input-field"
                  type="number"
                  min="0"
                  step="any"
                  value={modalAnchor === 'B' ? modalInputB : fmtNum(modalQuote.uiGrossB, 5)}
                  onChange={(e) => {
                    setModalAnchor('B')
                    setModalInputB(e.target.value)
                  }}
                />
              </div>
            </div>

            <div className="lp-quote-box">
              <div className="lp-quote-row">
                <span className="lp-quote-k">Liquidity Δ (L)</span>
                <span className="lp-quote-v cyan">{modalQuote.quotable ? modalQuote.liquidity.toLocaleString() : '—'}</span>
              </div>
              <div className="lp-quote-row">
                <span className="lp-quote-k">Net Vault Deposit</span>
                <span className="lp-quote-v">
                  {fmtNum(modalQuote.uiNetA, 5)} {modalPool.symbolA} + {fmtNum(modalQuote.uiNetB, 5)} {modalPool.symbolB}
                </span>
              </div>
              {(modalQuote.t22FeeA > 0n || modalQuote.t22FeeB > 0n) && (
                <div className="lp-quote-row">
                  <span className="lp-quote-k">Auto T22 Transfer-Fee Gross-Up</span>
                  <span className="lp-quote-v gold">
                    +{fmtNum(modalQuote.uiT22FeeA, 5)} {modalPool.symbolA} / +{fmtNum(modalQuote.uiT22FeeB, 5)}{' '}
                    {modalPool.symbolB}
                  </span>
                </div>
              )}
              <div className="lp-quote-row">
                <span className="lp-quote-k">Projected Pool Share</span>
                <span className="lp-quote-v emerald">{show(modalQuote.lpSharePct, (n) => n.toFixed(2))}%</span>
              </div>
            </div>

            {modalBanner && (
              <div className={`lp-status ${modalBanner.tone}`}>
                <span>{modalBanner.text}</span>
                {modalBanner.signature && (
                  <a href={`https://solscan.io/tx/${modalBanner.signature}`} target="_blank" rel="noreferrer">
                    SOLSCAN TX ↗
                  </a>
                )}
              </div>
            )}

            <button
              type="button"
              className="lp-cta emerald"
              disabled={modalBusy || !modalQuote?.quotable}
              onClick={() =>
                void executeOpenPosition({
                  pool: modalPool,
                  quote: modalQuote,
                  autoMintToroSol:
                    (modalPool.mintA === CHAIN.TORO_MINT || modalPool.mintB === CHAIN.TORO_MINT) && modalAutoMint,
                  setBusy: setModalBusy,
                  setBanner: setModalBanner,
                })
              }
            >
              {modalBusy ? (
                <>
                  <Loader2 size={16} className="lp-spin" /> SIMULATING & SIGNING...
                </>
              ) : !wallet.connected ? (
                <>
                  <Wallet size={16} /> CONNECT WALLET TO DEPOSIT LP
                </>
              ) : (
                <>
                  <CheckCircle2 size={16} /> OPEN {modalPool.pair} LP POSITION (TOKEN-2022 NFT)
                </>
              )}
            </button>

            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--muted)', fontFamily: 'var(--font-mono)' }}>
              <span>Executes openPositionWithTokenExtensions + increaseLiquidityV2</span>
              <a
                href={orcaPoolDeepLink(modalPool)}
                target="_blank"
                rel="noreferrer"
                style={{ color: 'var(--cyan)', display: 'inline-flex', alignItems: 'center', gap: 3 }}
              >
                Open on Orca <ArrowUpRight size={12} />
              </a>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}

export default OrcaLpOpps
