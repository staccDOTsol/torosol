import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowRightLeft,
  Check,
  ChevronDown,
  Compass,
  Copy,
  Crown,
  ExternalLink,
  Flame,
  Layers,
  Rocket,
  ShieldCheck,
  Sparkles,
  Volume2,
  VolumeX,
  Wallet,
  Zap,
} from 'lucide-react'
import { CreateLaunchpadView } from './components/CreateLaunchpadView'
import { DopamineCanvas, type DopamineCanvasHandle } from './components/DopamineCanvas'
import { ExploreDiscoveryView } from './components/ExploreDiscoveryView'
import { FleetArbTab } from './components/FleetArbTab'
import { HolderLeaderboard } from './components/HolderLeaderboard'
import { Odometer } from './components/Odometer'
import { OrcaLpOpps } from './components/OrcaLpOpps'
import { PortfolioView } from './components/PortfolioView'
import { RouterSwapView } from './components/RouterSwapView'
import { SwapModal, SwapModalContext, type SwapModalOpenOptions } from './components/SwapModal'
import { TerminalChartView } from './components/TerminalChartView'
import { YieldStrip } from './components/YieldStrip'
import { useArenaLive } from './hooks/useArenaLive'
import { useFleetData } from './hooks/useFleetData'
import { useIndexerLive } from './hooks/useIndexerLive'
import { useSolanaWallet } from './hooks/useSolanaWallet'
import { arenaAudio } from './lib/audio'
import { CHAIN, LINKS, formatUsd, shortAddr } from './lib/constants'
import { FX_STORAGE_KEY, FxContext, getInitialFxEnabled } from './lib/fxContext'
import { parseRouteFromLocation, pushRoute } from './lib/router'
import type {
  AppRoute,
  ArenaEvent,
  LaunchedAssetItem,
  PrepareMintResponse,
  PrepareRedeemResponse,
} from './lib/types'

type MintSubTab = 'mint' | 'redeem'

function getInitialMintSubTab(): MintSubTab {
  if (typeof window === 'undefined') return 'mint'
  const params = new URLSearchParams(window.location.search)
  const q = (params.get('action') || '').trim().toLowerCase()
  return q === 'redeem' ? 'redeem' : 'mint'
}

export function App() {
  const canvasRef = useRef<DopamineCanvasHandle | null>(null)
  const shellRef = useRef<HTMLDivElement | null>(null)
  const shakeTimerRef = useRef<number | null>(null)
  const [route, setRoute] = useState<AppRoute>(() => parseRouteFromLocation())
  const [mintSubTab, setMintSubTab] = useState<MintSubTab>(getInitialMintSubTab)
  const [proofsOpen, setProofsOpen] = useState(false)

  const [audioOn, setAudioOn] = useState(false)
  const [fxEnabled, setFxEnabled] = useState<boolean>(getInitialFxEnabled)
  const fxEnabledRef = useRef(fxEnabled)
  fxEnabledRef.current = fxEnabled
  const [flashClass, setFlashClass] = useState('')
  const [flashKey, setFlashKey] = useState(0)
  const [odoTrigger, setOdoTrigger] = useState(0)

  const [solInput, setSolInput] = useState('1.0')
  const [mintPrep, setMintPrep] = useState<PrepareMintResponse | null>(null)
  const [mintBusy, setMintBusy] = useState(false)
  const [mintErr, setMintErr] = useState<string | null>(null)
  const [mintTx, setMintTx] = useState<string | null>(null)

  // Wave 9C: 1-Click Infinite-Size Instant Redeem (ReserveStake + SanctumReserve 620k+ SOL)
  const [redeemInput, setRedeemInput] = useState('0.05')
  const [redeemQuote, setRedeemQuote] = useState<PrepareRedeemResponse | null>(null)
  const [redeemQuoteLoading, setRedeemQuoteLoading] = useState(false)
  const [, setRedeemQuoteErr] = useState<string | null>(null)
  const [redeemBusy, setRedeemBusy] = useState(false)
  const [redeemErr, setRedeemErr] = useState<string | null>(null)
  const [redeemTx, setRedeemTx] = useState<string | null>(null)

  const [showWalletPicker, setShowWalletPicker] = useState(false)
  const [swapModal, setSwapModal] = useState<{ open: boolean; inMint: string; outMint: string; amount: string }>({
    open: false,
    inMint: CHAIN.WSOL_MINT,
    outMint: CHAIN.TORO_MINT,
    amount: '0.05',
  })
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [avatarFailed, setAvatarFailed] = useState(false)

  const openSwapModal = useCallback((opts?: SwapModalOpenOptions) => {
    setSwapModal((prev) => ({
      open: true,
      inMint: opts?.inMint ?? CHAIN.WSOL_MINT,
      outMint: opts?.outMint ?? prev.outMint ?? CHAIN.TORO_MINT,
      amount: opts?.amount ?? '0.05',
    }))
  }, [])

  const closeSwapModal = useCallback(() => {
    setSwapModal((prev) => (prev.open ? { ...prev, open: false } : prev))
  }, [])

  const swapModalCtx = useMemo(
    () => ({ openSwapModal, closeSwapModal }),
    [openSwapModal, closeSwapModal],
  )

  const wallet = useSolanaWallet()
  const fleetData = useFleetData()

  const handleDetonate = useCallback((ev: ArenaEvent, combo: number) => {
    if (!fxEnabledRef.current) return
    const flash =
      ev.kind === 'BURN_CRANK' || ev.kind === 'BURN_TO_NAV'
        ? 'flash-burn'
        : ev.kind === 'MINT_NAV' || ev.kind === 'ORCA_BUY'
          ? 'flash-buy'
          : ev.kind === 'LP_SHIFT' || ev.kind === 'STAKE_CRANK'
            ? 'flash-lp'
            : 'flash-sell'
    setFlashClass(flash)
    setFlashKey((k) => k + 1)
    if (shellRef.current) {
      const cls = ev.kind === 'BURN_CRANK' || ev.kind === 'BURN_TO_NAV' || combo >= 3 ? 'shake-heavy' : 'shake-mild'
      const el = shellRef.current
      el.classList.remove('shake-mild', 'shake-heavy')
      void el.offsetWidth
      el.classList.add(cls)
      if (shakeTimerRef.current !== null) window.clearTimeout(shakeTimerRef.current)
      shakeTimerRef.current = window.setTimeout(() => {
        shellRef.current?.classList.remove('shake-mild', 'shake-heavy')
        shakeTimerRef.current = null
      }, 520)
    }
    setOdoTrigger((t) => t + 1)
    const prefix = combo >= 2 ? `${combo}x ` : ''
    canvasRef.current?.detonate(ev.kind, `${prefix}${ev.label}`, ev.detail, combo)
    arenaAudio.playEvent(ev.kind, combo)
  }, [])

  const handleSlotBeat = useCallback(() => {
    if (!fxEnabledRef.current) return
    canvasRef.current?.pulseSlot()
  }, [])

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.fx = fxEnabled ? 'on' : 'off'
    }
    arenaAudio.setMasterEnabled(fxEnabled)
    if (!fxEnabled) {
      if (shakeTimerRef.current !== null) {
        window.clearTimeout(shakeTimerRef.current)
        shakeTimerRef.current = null
      }
      shellRef.current?.classList.remove('shake-mild', 'shake-heavy')
      setFlashClass('')
      setAudioOn(false)
    }
  }, [fxEnabled])

  const live = useArenaLive({
    onDetonate: handleDetonate,
    onSlotBeat: handleSlotBeat,
  })

  useEffect(() => {
    return () => {
      if (shakeTimerRef.current !== null) window.clearTimeout(shakeTimerRef.current)
    }
  }, [])

  useEffect(() => {
    setMintPrep(null)
    setMintErr(null)
    setMintTx(null)
  }, [solInput, wallet.connected?.address])

  useEffect(() => {
    setRedeemErr(null)
    setRedeemTx(null)
  }, [redeemInput, wallet.connected?.address])

  // Sync live quote whenever amount, connected wallet, or on-chain liquid ReserveStake shifts
  const liveLiquidReserveBucket = Math.round(
    (live.state?.backing.liquidReserveSol ?? Math.max(0, (live.state?.backing.reserveSol ?? 0) - 0.0073)) * 100,
  )

  useEffect(() => {
    if (mintSubTab !== 'redeem') return
    const num = Number(redeemInput)
    if (!Number.isFinite(num) || num <= 0) {
      setRedeemQuote(null)
      setRedeemQuoteErr(null)
      setRedeemQuoteLoading(false)
      return
    }

    const ctrl = new AbortController()
    setRedeemQuoteLoading(true)
    setRedeemQuoteErr(null)
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch('/api/prepare-burn', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ctrl.signal,
          body: JSON.stringify({
            mode: 'redeem',
            ...(wallet.connected?.address ? { payer: wallet.connected.address } : {}),
            toroAmount: num,
            quoteOnly: true,
          }),
        })
        const json = (await res.json()) as PrepareRedeemResponse & { error?: string }
        if (!res.ok) throw new Error(json.error || 'Instant redeem quote unavailable')
        setRedeemQuote(json)
        setRedeemQuoteErr(null)
      } catch (e: any) {
        if (e?.name === 'AbortError') return
        setRedeemQuote(null)
        setRedeemQuoteErr(e?.message || 'Instant redeem quote failed')
      } finally {
        if (!ctrl.signal.aborted) setRedeemQuoteLoading(false)
      }
    }, 260)

    return () => {
      window.clearTimeout(timer)
      ctrl.abort()
    }
  }, [mintSubTab, redeemInput, wallet.connected?.address, liveLiquidReserveBucket])

  const navigate = useCallback((next: AppRoute, replace = false) => {
    setRoute(next)
    pushRoute(next, replace)
  }, [])

  // Normalize legacy /?tab=fleet, /lp, or ?action=burn URLs cleanly on mount + listen for Back/Forward
  useEffect(() => {
    if (typeof window !== 'undefined') {
      const qs = new URLSearchParams(window.location.search)
      const actionParam = (qs.get('action') || '').trim().toLowerCase()
      if (qs.has('tab') || window.location.pathname === '/lp' || actionParam === 'burn') {
        pushRoute(parseRouteFromLocation(), true)
      }
    }
    const syncFromUrl = () => {
      setRoute(parseRouteFromLocation())
      setMintSubTab(getInitialMintSubTab())
    }
    window.addEventListener('popstate', syncFromUrl)
    window.addEventListener('hashchange', syncFromUrl)
    return () => {
      window.removeEventListener('popstate', syncFromUrl)
      window.removeEventListener('hashchange', syncFromUrl)
    }
  }, [])

  const toggleFx = useCallback(() => {
    setFxEnabled((prev) => {
      const next = !prev
      fxEnabledRef.current = next
      try {
        window.localStorage.setItem(FX_STORAGE_KEY, next ? '1' : '0')
      } catch {
        // Ignore storage errors
      }
      if (typeof document !== 'undefined') {
        document.documentElement.dataset.fx = next ? 'on' : 'off'
      }
      arenaAudio.setMasterEnabled(next)
      if (!next) {
        if (shakeTimerRef.current !== null) {
          window.clearTimeout(shakeTimerRef.current)
          shakeTimerRef.current = null
        }
        shellRef.current?.classList.remove('shake-mild', 'shake-heavy')
        setFlashClass('')
        setAudioOn(false)
      }
      return next
    })
  }, [])

  const toggleAudio = () => {
    if (!fxEnabled) return
    if (audioOn) {
      arenaAudio.mute()
      setAudioOn(false)
    } else {
      arenaAudio.unlock()
      setAudioOn(true)
    }
  }

  const copyText = (key: string, text: string) => {
    void navigator.clipboard?.writeText(text)
    setCopiedKey(key)
    window.setTimeout(() => setCopiedKey((curr) => (curr === key ? null : curr)), 1400)
  }

  const simulateMint = async () => {
    if (!wallet.connected) {
      setShowWalletPicker(true)
      return
    }
    setMintBusy(true)
    setMintErr(null)
    setMintTx(null)
    try {
      const res = await fetch('/api/prepare-mint', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payer: wallet.connected.address, solAmount: Number(solInput) }),
      })
      const json = (await res.json()) as PrepareMintResponse & { error?: string }
      if (!res.ok) throw new Error(json.error || 'Simulation request failed')
      setMintPrep(json)
    } catch (e: any) {
      setMintErr(e?.message || 'Mint simulation failed')
    } finally {
      setMintBusy(false)
    }
  }

  const executeMint = async () => {
    if (!mintPrep || !wallet.connected) return
    setMintBusy(true)
    setMintErr(null)
    try {
      const sig = await wallet.signAndBroadcast(mintPrep.unsignedTxBase64)
      setMintTx(sig)
      live.injectLocalEvent({
        id: sig,
        signature: sig,
        blockTime: Math.floor(Date.now() / 1000),
        slot: live.liveSlot,
        kind: 'MINT_NAV',
        label: 'DIRECT 0% NAV MINT',
        detail: `${mintPrep.solAmount.toFixed(4)} SOL -> ${mintPrep.estimatedToroOut.toFixed(4)} toroSOL`,
        toroDelta: mintPrep.estimatedToroOut,
        solDelta: -mintPrep.solAmount,
        actor: wallet.connected.address,
        err: false,
      })
      setMintPrep(null)
      void live.refresh()
    } catch (e: any) {
      setMintErr(e?.message || 'Mint broadcast failed')
    } finally {
      setMintBusy(false)
    }
  }

  const executeRedeem = async () => {
    if (!wallet.connected) {
      setShowWalletPicker(true)
      return
    }
    const num = Number(redeemInput)
    if (!Number.isFinite(num) || num <= 0) {
      setRedeemErr('Enter a positive toroSOL amount to redeem')
      return
    }
    setRedeemBusy(true)
    setRedeemErr(null)
    setRedeemTx(null)
    try {
      const res = await fetch('/api/prepare-burn', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'redeem',
          payer: wallet.connected.address,
          toroAmount: num,
        }),
      })
      const json = (await res.json()) as PrepareRedeemResponse & { error?: string }
      if (!res.ok) throw new Error(json.error || 'Instant redeem prepare failed')
      setRedeemQuote(json)
      if (!json.simulation?.ok) {
        throw new Error(`Redeem simulation failed: ${JSON.stringify(json.simulation?.err ?? 'unknown')}`)
      }
      const b64 = json.txBase64 || json.unsignedTxBase64
      if (!b64) throw new Error('Missing transaction payload from redeem router')
      const sig = await wallet.signAndBroadcast(b64)
      setRedeemTx(sig)
      live.injectLocalEvent({
        id: sig,
        signature: sig,
        blockTime: Math.floor(Date.now() / 1000),
        slot: live.liveSlot,
        kind: 'REDEEM_NAV',
        label:
          json.route === 'sanctum_reserve_atomic'
            ? 'SANCTUM 1-TX REDEEM'
            : json.route === 'orca_jup_instant'
              ? 'ROUTE C · ORCA/JUP REDEEM'
              : json.route === 'sanctum_bridge_atomic'
                ? 'ROUTE C · SANCTUM BRIDGE'
                : 'INSTANT NAV REDEEM',
        detail: `${num.toFixed(4)} toroSOL -> ${json.estSolOut.toFixed(4)} SOL (${json.feeBreakdown.totalFeeBps.toFixed(1)}bp)`,
        toroDelta: -num,
        solDelta: json.estSolOut,
        actor: wallet.connected.address,
        err: false,
      })
      void live.refresh()
      void wallet.refreshBalances()
    } catch (e: any) {
      setRedeemErr(e?.message || 'Instant redeem failed')
    } finally {
      setRedeemBusy(false)
    }
  }

  const state = live.state
  const activeTerminalMint = route.view === 'terminal' ? route.mint : CHAIN.TORO_MINT
  const activeTerminalTf = route.view === 'terminal' ? route.tf : '15m'
  const indexer = useIndexerLive({
    mint: activeTerminalMint,
    tf: activeTerminalTf,
    state,
    fleet: fleetData.fleet,
    arenaEvents: live.events,
  })
  const activeTerminalAsset: LaunchedAssetItem = useMemo(() => {
    const hit = indexer.assets.find((a) => a.mint === activeTerminalMint)
    if (hit) return hit
    return (
      indexer.assets[0] ?? {
        mint: activeTerminalMint,
        symbol: activeTerminalMint === CHAIN.TORO_MINT ? 'toroSOL' : shortAddr(activeTerminalMint, 4),
        name: activeTerminalMint === CHAIN.TORO_MINT ? 'toroSOL // The Undying Bull' : `Asset ${shortAddr(activeTerminalMint, 5)}`,
        kind: activeTerminalMint === CHAIN.TORO_MINT ? 'TOROSOL' : 'LAUNCHED_LST',
        underlyingMint: CHAIN.WSOL_MINT,
        torosolPool: CHAIN.ORCA_SOL_POOL,
        aggroPreset: 'MostAggro',
        feeMode: 'AutoTwap',
        currentFeeBps: state?.backing.transferFeeBps ?? 200,
        navFloorSol: state?.prices.navSol ?? 2.36,
        spotPriceSol: state?.pools.solToro.spotSolPerToro ?? state?.prices.navSol ?? 2.38,
        premiumBps: 140,
        tvlSol: state?.backing.tvlSol ?? 22.6,
        vol24hUsd: state?.prices.vol24hUsd ?? 0,
        totalBurned: indexer.totalBurntToroSol,
        totalToroSolBurned: indexer.totalBurntToroSol,
        creator: CHAIN.OPERATOR,
        createdSlot: 0,
        liveOnChain: true,
      }
    )
  }, [indexer.assets, indexer.totalBurntToroSol, activeTerminalMint, state])

  const navSol = state?.prices.navSol ?? fleetData.fleet?.summary.navSol ?? 2.36
  const solUsd = state?.prices.solUsd ?? 72.15
  const solAmtNum = Number(solInput)
  const estToroOut = Number.isFinite(solAmtNum) && solAmtNum > 0 && navSol > 0 ? solAmtNum / navSol : 0
  const redeemAmtNum = Number(redeemInput)
  const estRedeemSolOut = redeemQuote
    ? redeemQuote.estSolOut
    : Number.isFinite(redeemAmtNum) && redeemAmtNum > 0
      ? redeemAmtNum * navSol * 0.995
      : 0
  const applySolBalanceFrac = (frac: number) => {
    if (wallet.solBalance === null || wallet.solBalance <= 0) return
    const usable = Math.max(0, wallet.solBalance - 0.015) * frac
    setSolInput(usable > 0 ? usable.toFixed(4).replace(/\.?0+$/, '') : '0')
  }
  const applyToroBalanceFrac = (frac: number) => {
    if (wallet.toroBalance === null || wallet.toroBalance <= 0) return
    const usable = Math.max(0, wallet.toroBalance) * frac
    setRedeemInput(usable > 0 ? usable.toFixed(4).replace(/\.?0+$/, '') : '0')
  }
  const heroYm = state?.hero?.yieldMetrics ?? null

  const holoSol = (state?.stakes ?? [])
    .filter((s) => s.voter === CHAIN.HOLOSOL_VOTE)
    .reduce((acc, s) => acc + s.sol, 0)
  const coolSol = (state?.stakes ?? [])
    .filter((s) => s.status === 'COOLED_DOWN' || s.status === 'DEACTIVATING')
    .reduce((acc, s) => acc + s.sol, 0)
  const reserveSol = state?.backing.reserveSol ?? 0
  const totalStakeBar = Math.max(1e-4, holoSol + coolSol + reserveSol)
  const vol24hUsd = state?.prices.vol24hUsd ?? 0

  const lpWalletProp = {
    address: wallet.connected?.address ?? null,
    connected: Boolean(wallet.connected),
    wallet: wallet.connected?.wallet,
    account: wallet.connected?.account,
    openConnectModal: () => setShowWalletPicker(true),
    signAndBroadcast: wallet.signAndBroadcast,
  }

  return (
    <FxContext.Provider value={fxEnabled}>
      <SwapModalContext.Provider value={swapModalCtx}>
      {fxEnabled && <DopamineCanvas ref={canvasRef} enabled={fxEnabled} />}
      {fxEnabled && flashClass && <div key={flashKey} className={`screen-flash ${flashClass}`} />}

      <div ref={shellRef} className="arena-shell" data-fx={fxEnabled ? 'on' : 'off'}>
        {/* =============================================================== */}
        {/* STICKY HUD BAR WITH TOP-LEVEL 2-TAB NAVIGATION                  */}
        {/* =============================================================== */}
        <header className="hud-bar">
          <div className="hud-left">
            <a className="brand-lockup" href={LINKS.GITHUB} target="_blank" rel="noreferrer">
              {avatarFailed ? (
                <div
                  className="brand-avatar"
                  style={{ display: 'grid', placeItems: 'center', background: '#160910', fontSize: 18 }}
                >
                  🐂
                </div>
              ) : (
                <img
                  src={LINKS.TOKEN_IMAGE}
                  alt="toroSOL"
                  className="brand-avatar"
                  onError={() => setAvatarFailed(true)}
                />
              )}
              <div>
                <div className="brand-title">toroSOL</div>
                <div className="brand-sub">THE UNDYING BULL</div>
              </div>
            </a>

            {/* 6-Route Fortnite Arena HUD Switcher */}
            <nav className="site-nav-switch" aria-label="Primary site sections">
              <button
                type="button"
                className={`site-nav-btn ${route.view === 'terminal' ? 'active' : ''}`}
                onClick={() => navigate({ view: 'terminal', mint: CHAIN.TORO_MINT, tf: '15m', action: 'trade', ref: null })}
              >
                <Flame size={13} />
                Arena
              </button>
              <button
                type="button"
                className={`site-nav-btn ${route.view === 'explore' ? 'active' : ''}`}
                onClick={() => navigate({ view: 'explore', sort: 'climb', kind: 'all', aggro: 'all', q: '' })}
              >
                <Compass size={13} />
                Leaderboard
              </button>
              <button
                type="button"
                className={`site-nav-btn ${route.view === 'create' ? 'active' : ''}`}
                onClick={() => navigate({ view: 'create', mode: 'lst', aggro: 'aggro', underlying: '' })}
              >
                <Rocket size={13} />
                Launch Pad
              </button>
              <button
                type="button"
                className={`site-nav-btn ${route.view === 'router' ? 'active' : ''}`}
                onClick={() => navigate({ view: 'router', inMint: CHAIN.WSOL_MINT, outMint: CHAIN.TORO_MINT, amount: '1.0', ref: null })}
              >
                <ArrowRightLeft size={13} />
                Swap
              </button>
              <button
                type="button"
                className={`site-nav-btn ${route.view === 'fleet' ? 'active fleet-active' : ''}`}
                onClick={() => navigate({ view: 'fleet', rig: null, subview: 'map' })}
              >
                <Layers size={13} />
                Battle Map
                <span className="nav-badge-count">{indexer.totalToroRigs}R</span>
              </button>
              <button
                type="button"
                className={`site-nav-btn ${route.view === 'portfolio' ? 'active' : ''}`}
                onClick={() => navigate({ view: 'portfolio', wallet: wallet.connected?.address ?? null })}
              >
                <Crown size={13} />
                Locker
              </button>
            </nav>

            {fxEnabled && live.combo >= 2 && (
              <div key={`c-${live.combo}`} className="combo-badge">
                <Flame size={14} />
                {live.combo}x {live.combo >= 4 ? 'FRENZY' : 'COMBO'}
              </div>
            )}
          </div>

          <div className="hud-right">
            {/* Flagship Live HUD Pill: toroSOL · ALIVE · ELIM · FLOOR */}
            <div className="d4-arena-hud-pill" title="Live mainnet toroSOL flagship telemetry">
              <span className="d4-hud-alive">
                <span className={`pulse-dot ${live.wsStatus === 'LIVE' ? '' : 'amber'}`} />
                <strong style={{ color: 'var(--gold)', marginRight: 2 }}>toroSOL</strong>
              </span>
              <span className="d4-hud-sep">·</span>
              <span className="d4-hud-alive">
                {state?.backing.holderCount ?? 76} ALIVE
              </span>
              <span className="d4-hud-sep">·</span>
              <span className="d4-hud-elim">
                <Odometer value={indexer.totalBurntToroSol.toFixed(2)} flashTrigger={fxEnabled ? odoTrigger : 0} /> ELIM
              </span>
              <span className="d4-hud-sep">·</span>
              <span className="d4-hud-floor">
                FLOOR <Odometer value={navSol.toFixed(3)} flashTrigger={fxEnabled ? odoTrigger : 0} /> SOL
              </span>
            </div>

            <button
              type="button"
              role="switch"
              aria-checked={fxEnabled}
              aria-label={fxEnabled ? 'FX enabled. Click to turn off all FX.' : 'FX disabled. Click to turn on FX.'}
              data-testid="fx-switch"
              className={`hud-btn fx-switch ${fxEnabled ? 'is-on' : 'is-off'}`}
              onClick={toggleFx}
              title={
                fxEnabled
                  ? 'FX: ON (click to turn off all particles, popups, shake, glows, animations, and sound)'
                  : 'FX: OFF (all visual and audio FX disabled)'
              }
            >
              <Sparkles size={12} aria-hidden="true" />
              <span className="fx-switch-label">{fxEnabled ? 'FX: ON' : 'FX: OFF'}</span>
              <span className="fx-switch-track" aria-hidden="true">
                <span className="fx-switch-thumb" />
              </span>
            </button>

            <button
              type="button"
              className={`hud-btn hud-audio-btn ${fxEnabled && audioOn ? 'active-audio' : ''}`}
              onClick={toggleAudio}
              disabled={!fxEnabled}
              aria-pressed={fxEnabled && audioOn}
              aria-label={fxEnabled && audioOn ? 'Mute arena sound FX' : 'Enable arena sound FX'}
              title={fxEnabled ? 'Toggle arena sound FX' : 'Sound FX disabled while FX is OFF'}
            >
              {fxEnabled && audioOn ? <Volume2 size={13} /> : <VolumeX size={13} />}
            </button>

            {wallet.connected ? (
              <button
                type="button"
                className="hud-btn wallet-btn connected"
                onClick={() => void wallet.disconnect()}
                title="Click to disconnect Solana wallet"
              >
                <Wallet size={13} />
                {shortAddr(wallet.connected.address, 4)}
                {wallet.toroBalance !== null && (
                  <span style={{ color: 'var(--gold)', marginLeft: 4 }}>
                    · {wallet.toroBalance.toFixed(3)} toro
                  </span>
                )}
              </button>
            ) : (
              <button
                type="button"
                className="hud-btn wallet-btn"
                onClick={() => setShowWalletPicker((v) => !v)}
              >
                <Wallet size={13} />
                CONNECT
              </button>
            )}
          </div>
        </header>

        {fxEnabled && (
          <div className="heat-bar-wrap" aria-hidden="true">
            <div className="heat-bar-fill" style={{ width: `${Math.max(4, live.heat)}%` }} />
          </div>
        )}

        <main className="container">
          {/* Global wallet picker modal/drawer when triggered from Header or Tab 2 */}
          {showWalletPicker && !wallet.connected && (
            <div className="wallet-picker" style={{ marginBottom: 16 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--gold)', fontWeight: 700 }}>
                  SELECT SOLANA WALLET (WALLET STANDARD - PHANTOM / SOLFLARE / BACKPACK)
                </div>
                <button type="button" className="copy-mini" onClick={() => setShowWalletPicker(false)}>
                  CLOSE
                </button>
              </div>
              {wallet.wallets.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                  No Solana browser wallet detected. Install Phantom, Solflare, or Backpack, or use Jupiter / Orca links.
                </div>
              ) : (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {wallet.wallets.map((w) => (
                    <button
                      key={w.name}
                      type="button"
                      className="cta-sec"
                      style={{ justifyContent: 'flex-start' }}
                      onClick={async () => {
                        await wallet.connect(w)
                        setShowWalletPicker(false)
                      }}
                    >
                      {w.icon && <img src={w.icon} alt="" style={{ width: 16, height: 16, borderRadius: 4 }} />}
                      <span>{w.name}</span>
                    </button>
                  ))}
                </div>
              )}
              {wallet.error && <div style={{ fontSize: 11, color: '#ff7b91' }}>{wallet.error}</div>}
            </div>
          )}

          {live.error && (
            <div className="sim-box bad" style={{ marginBottom: 14 }}>
              Live RPC sync notice: {live.error}. Retrying automatically.
            </div>
          )}

          {/* =============================================================== */}
          {/* ROUTE 1: TERMINAL & CHART (/ and /token/:mint)                  */}
          {/* =============================================================== */}
          {route.view === 'terminal' ? (
            <>
              <TerminalChartView
                mint={route.mint}
                asset={activeTerminalAsset}
                assets={indexer.assets}
                tf={route.tf}
                action={route.action}
                refWallet={route.ref}
                connectedWallet={wallet.connected?.address ?? null}
                state={state}
                candlesRes={indexer.candles}
                candlesLoading={indexer.candlesLoading}
                burnMarkers={indexer.burnMarkers}
                events={indexer.events}
                eventsSource={indexer.eventsSource}
                streamStatus={indexer.streamStatus}
                totalBurntToroSol={indexer.totalBurntToroSol}
                totalBurnsCount={indexer.totalBurnsCount}
                totalToroRigs={indexer.totalToroRigs}
                odoTrigger={fxEnabled ? odoTrigger : 0}
                onChangeTf={(nextTf) => navigate({ ...route, tf: nextTf }, true)}
                onChangeAction={(nextAction) => {
                  if (nextAction === 'mint') setMintSubTab('mint')
                  navigate({ ...route, action: nextAction }, true)
                }}
                onSelectAsset={(nextMint) =>
                  navigate({ view: 'terminal', mint: nextMint, tf: route.tf, action: 'trade', ref: route.ref })
                }
                onOpenRouter={(inM, outM) =>
                  openSwapModal({ inMint: inM, outMint: outM, amount: '0.05' })
                }
                onOpenCreateWrap={(underlyingMint) =>
                  navigate({ view: 'create', mode: 'wrap', aggro: 'aggro', underlying: underlyingMint })
                }
                onRefresh={() => {
                  void live.refresh()
                  void wallet.refreshBalances()
                  indexer.refreshAll()
                }}
                onOpenConnectWallet={() => setShowWalletPicker(true)}
                onSignAndBroadcast={wallet.signAndBroadcast}
                renderTokenSwapSlot={() => (
                  <RouterSwapView
                    variant="embedded"
                    defaultInMint={CHAIN.WSOL_MINT}
                    defaultOutMint={route.mint}
                    defaultAmount="0.05"
                    refWallet={route.ref}
                    state={state}
                    assets={indexer.assets}
                    walletConnected={Boolean(wallet.connected)}
                    walletAddress={wallet.connected?.address ?? null}
                    walletSolBalance={wallet.solBalance}
                    walletToroBalance={wallet.toroBalance}
                    onOpenConnectWallet={() => setShowWalletPicker(true)}
                    onSignAndBroadcast={wallet.signAndBroadcast}
                    onSelectTokenChart={(mint) =>
                      navigate({ view: 'terminal', mint, tf: route.tf, action: 'trade', ref: route.ref })
                    }
                    onOpenFullRouter={(inM, outM, amt) =>
                      navigate({ view: 'router', inMint: inM, outMint: outM, amount: amt || '0.05', ref: route.ref })
                    }
                    onRefreshAfterTx={() => {
                      void live.refresh()
                      void wallet.refreshBalances()
                      indexer.refreshAll()
                    }}
                    hideOpenChartButton
                  />
                )}
                renderMintRedeemSlot={() => (
                  <div className="v2-dock-panel">
                    <div className="mint-redeem-switch" role="tablist" aria-label="Choose action">
                      <button
                        type="button"
                        className={`mr-btn ${mintSubTab === 'mint' ? 'active' : ''}`}
                        onClick={() => setMintSubTab('mint')}
                      >
                        <Zap size={12} /> Drop In
                      </button>
                      <button
                        type="button"
                        className={`mr-btn mr-redeem ${mintSubTab === 'redeem' ? 'active' : ''}`}
                        onClick={() => setMintSubTab('redeem')}
                      >
                        <ArrowRightLeft size={12} /> Exit Floor
                      </button>
                    </div>

                    {mintSubTab === 'mint' ? (
                      <>
                        <div className="d4-input-card">
                          <div className="d4-input-top">
                            <span>
                              PAY SOL
                              {Number.isFinite(solAmtNum) && solAmtNum > 0 ? ` · ${formatUsd(solAmtNum * solUsd)}` : ''}
                            </span>
                            {wallet.solBalance !== null ? (
                              <span className="mono muted">Bal: {wallet.solBalance.toFixed(4)} SOL</span>
                            ) : (
                              <span className="pos">0% FEE</span>
                            )}
                          </div>
                          <div className="d4-input-row">
                            <input
                              className="d4-num-input"
                              type="number"
                              min="0.001"
                              step="0.1"
                              value={solInput}
                              onChange={(e) => setSolInput(e.target.value)}
                              aria-label="SOL amount"
                            />
                            <span className="token-pill">SOL</span>
                          </div>
                          <div className="d4-chip-row">
                            {['0.1', '0.5', '1.0', '5.0'].map((v) => (
                              <button key={v} type="button" className="copy-mini" onClick={() => setSolInput(v)}>
                                {v}
                              </button>
                            ))}
                            {wallet.solBalance !== null && wallet.solBalance > 0.015 && (
                              <>
                                <button type="button" className="copy-mini" onClick={() => applySolBalanceFrac(0.5)}>
                                  50%
                                </button>
                                <button type="button" className="copy-mini" onClick={() => applySolBalanceFrac(1)}>
                                  MAX
                                </button>
                              </>
                            )}
                          </div>
                        </div>

                        <div className="d4-out-pill">
                          <span>EST. RECEIVED (0% FEE · AT FLOOR)</span>
                          <strong className="pos">
                            {estToroOut.toFixed(4)} toroSOL
                            {estToroOut > 0 && (
                              <small className="d4-out-usd"> ({formatUsd(estToroOut * navSol * solUsd)})</small>
                            )}
                          </strong>
                        </div>
                        <div className="muted" style={{ fontSize: 11, lineHeight: 1.4, marginTop: -2 }}>
                          New mints enter at today&apos;s floor ({navSol.toFixed(4)} SOL); future floor growth depends strictly on future fee burns + base staking yield.
                        </div>

                        {mintErr && <div className="sim-box bad">{mintErr}</div>}
                        {mintTx && (
                          <div className="sim-box ok d4-confirm-glow">
                            Confirmed!{' '}
                            <a href={`https://solscan.io/tx/${mintTx}`} target="_blank" rel="noreferrer" style={{ color: 'var(--emerald)' }}>
                              {shortAddr(mintTx, 6)}
                            </a>
                          </div>
                        )}
                        {mintPrep && mintPrep.simulation.ok ? (
                          <button type="button" className="cta-primary d4-cta-glow" disabled={mintBusy} onClick={() => void executeMint()}>
                            <Zap size={15} />
                            {mintBusy ? 'Signing...' : `Drop In · ${mintPrep.estimatedToroOut.toFixed(4)} toroSOL`}
                          </button>
                        ) : (
                          <button type="button" className="cta-primary d4-cta-glow" disabled={mintBusy} onClick={() => void simulateMint()}>
                            <ShieldCheck size={15} />
                            {mintBusy ? 'Simulating...' : wallet.connected ? 'Drop In at 0% Floor (1 Tx)' : 'Drop In (Connect Wallet)'}
                          </button>
                        )}
                      </>
                    ) : (
                      <>
                        <div className="d4-input-card">
                          <div className="d4-input-top">
                            <span>
                              REDEEM toroSOL
                              {Number.isFinite(redeemAmtNum) && redeemAmtNum > 0
                                ? ` · ${formatUsd(redeemAmtNum * navSol * solUsd)}`
                                : ''}
                            </span>
                            {wallet.toroBalance !== null ? (
                              <span className="mono muted">Bal: {wallet.toroBalance.toFixed(4)}</span>
                            ) : (
                              <span>1-TX EXIT</span>
                            )}
                          </div>
                          <div className="d4-input-row">
                            <input
                              className="d4-num-input"
                              type="number"
                              min="0.001"
                              step="0.05"
                              value={redeemInput}
                              onChange={(e) => setRedeemInput(e.target.value)}
                              aria-label="toroSOL amount"
                            />
                            <span className="token-pill">toroSOL</span>
                          </div>
                          <div className="d4-chip-row">
                            {['0.05', '0.15', '0.50', '1.00'].map((v) => (
                              <button key={v} type="button" className="copy-mini" onClick={() => setRedeemInput(v)}>
                                {v}
                              </button>
                            ))}
                            {wallet.toroBalance !== null && wallet.toroBalance > 0 && (
                              <>
                                <button type="button" className="copy-mini" onClick={() => applyToroBalanceFrac(0.5)}>
                                  50%
                                </button>
                                <button type="button" className="copy-mini" onClick={() => applyToroBalanceFrac(1)}>
                                  MAX
                                </button>
                              </>
                            )}
                          </div>
                        </div>

                        <div className="d4-out-pill">
                          <span>YOU GET</span>
                          <strong className="pos">
                            {estRedeemSolOut.toFixed(4)} SOL
                            {estRedeemSolOut > 0 && (
                              <small className="d4-out-usd"> ({formatUsd(estRedeemSolOut * solUsd)})</small>
                            )}
                          </strong>
                        </div>

                        {redeemErr && <div className="sim-box bad">{redeemErr}</div>}
                        {redeemTx && (
                          <div className="sim-box ok d4-confirm-glow">
                            Confirmed!{' '}
                            <a href={`https://solscan.io/tx/${redeemTx}`} target="_blank" rel="noreferrer" style={{ color: 'var(--emerald)' }}>
                              {shortAddr(redeemTx, 6)}
                            </a>
                          </div>
                        )}
                        <button
                          type="button"
                          className="cta-primary cta-redeem d4-cta-glow"
                          disabled={redeemBusy || redeemQuoteLoading}
                          onClick={() => void executeRedeem()}
                        >
                          <ArrowRightLeft size={15} />
                          {redeemBusy ? 'Preparing...' : wallet.connected ? 'Exit at Floor -> SOL (1 Tx)' : 'Exit at Floor (Connect)'}
                        </button>
                      </>
                    )}
                  </div>
                )}
              />

              {route.mint === CHAIN.TORO_MINT && (
                <div className="card d4-proofs-drawer section-gap">
                  <button
                    type="button"
                    className="d4-drawer-sum"
                    aria-expanded={proofsOpen}
                    onClick={() => setProofsOpen((v) => !v)}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <ShieldCheck size={15} style={{ color: 'var(--emerald)' }} />
                      <span>
                        Proofs, Yield &amp; Holders ({state?.backing.holderCount ?? 75} Holders · 100% SOL Backed)
                      </span>
                      {heroYm && (
                        <span className="d4-yield-pace-chip">
                          +{heroYm.gainPct.toFixed(1)}% in {heroYm.elapsedDays.toFixed(1)}d · ~{Math.round(heroYm.vsStakingMultiple)}x staking
                        </span>
                      )}
                    </span>
                    <ChevronDown size={15} />
                  </button>
                  {proofsOpen && (
                  <div className="d4-proofs-inner">
                    <YieldStrip state={state} navSol={navSol} solUsd={solUsd} />
              {/* Proof Grid: Stake Backing + Holder Leaderboard */}
              <section className="proof-grid section-gap">
                <div className="card">
                  <div className="sec-head" style={{ marginBottom: 6 }}>
                    <div className="sec-title">
                      <ShieldCheck size={18} style={{ color: 'var(--emerald)' }} />
                      100% SOL BACKING &amp; VALIDATOR STAKE
                    </div>
                    <a className="copy-mini" href={LINKS.RECEIPTS} target="_blank" rel="noreferrer" style={{ textDecoration: 'none' }}>
                      RECEIPTS.MD <ExternalLink size={11} />
                    </a>
                  </div>

                  <div className="stake-bar" title="Holosol Active vs Cooldown vs Reserve">
                    <div className="stake-seg-holo" style={{ width: `${(holoSol / totalStakeBar) * 100}%` }} />
                    <div className="stake-seg-cool" style={{ width: `${(coolSol / totalStakeBar) * 100}%` }} />
                    <div className="stake-seg-res" style={{ width: `${Math.max(2, (reserveSol / totalStakeBar) * 100)}%` }} />
                  </div>

                  <div className="data-table">
                    {(state?.stakes ?? []).map((st) => (
                      <div key={st.address} className="data-row">
                        <div>
                          <div style={{ fontWeight: 700 }}>
                            {st.label}{' '}
                            <span
                              className={`micro-tag ${
                                st.status === 'ACTIVE'
                                  ? 'green'
                                  : st.status === 'COOLED_DOWN' || st.status.includes('COOLING')
                                    ? 'gold'
                                    : ''
                              }`}
                            >
                              {st.status}
                            </span>
                          </div>
                          <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 2 }}>
                            {shortAddr(st.address, 6)}
                            {st.activationEpoch !== null ? ` | act ep ${st.activationEpoch}` : ''}
                            {st.deactivationEpoch !== null ? ` | deact ep ${st.deactivationEpoch}` : ''}
                          </div>
                        </div>
                        <div style={{ textAlign: 'right' }}>
                          <div style={{ fontWeight: 800 }}>{st.sol.toFixed(4)} SOL</div>
                          <a
                            href={`https://solscan.io/account/${st.address}`}
                            target="_blank"
                            rel="noreferrer"
                            style={{ fontSize: 10.5, color: 'var(--gold)', textDecoration: 'none' }}
                          >
                            Solscan
                          </a>
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="sec-head" style={{ marginTop: 18, marginBottom: 10 }}>
                    <div style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5, color: 'var(--muted)', fontWeight: 700 }}>
                      VERIFIED MAINNET ADDRESSES
                    </div>
                  </div>

                  <div className="data-table">
                    {(
                      [
                        ['toroSOL Mint (T22)', CHAIN.TORO_MINT],
                        ['Sanctum StakePool', CHAIN.STAKE_POOL],
                        ['Holosol Vote', CHAIN.HOLOSOL_VOTE],
                        ['Tier 1 Flagship SOL/toro (30bp)', CHAIN.ORCA_SOL_POOL],
                        ['Tier 3A Bridge USDC/toro (30bp)', CHAIN.ORCA_USDC_POOL],
                        ['Tier 3B Bridge USDT/toro (4bp)', CHAIN.ORCA_TIER3B_USDT_POOL],
                        ['Tier 0 Funnel SOL/toro (2bp)', CHAIN.ORCA_TIER0_POOL],
                        ['Tier 2 FOMO Shield SOL/toro (600bp)', CHAIN.ORCA_TIER2_POOL],
                        ['Tier 4A LST JitoSOL/toro (10bp)', CHAIN.ORCA_TIER4_JITOSOL_POOL],
                        ['Tier 4B LST mSOL/toro (75bp)', CHAIN.ORCA_TIER4B_MSOL_POOL],
                        ['Tier 4C LST INF/toro (15bp)', CHAIN.ORCA_TIER4C_INF_POOL],
                      ] as const
                    ).map(([label, addr]) => (
                      <div key={addr} className="data-row" style={{ padding: '7px 10px' }}>
                        <span style={{ color: 'var(--muted)' }}>{label}</span>
                        <button type="button" className="copy-mini" onClick={() => copyText(addr, addr)}>
                          <span>{shortAddr(addr, 5)}</span>
                          {copiedKey === addr ? <Check size={11} className="pos" /> : <Copy size={11} />}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>

                <HolderLeaderboard state={state} navSol={navSol} />
              </section>
                  </div>
                  )}
                </div>
              )}
            </>
          ) : route.view === 'explore' ? (
            /* =============================================================== */
            /* ROUTE 2: EXPLORE & DISCOVERY (/explore)                         */
            /* =============================================================== */
            <ExploreDiscoveryView
              assets={indexer.assets}
              loading={indexer.assetsLoading}
              totalToroRigs={indexer.totalToroRigs}
              totalBurntToroSol={indexer.totalBurntToroSol}
              totalVol24hUsd={vol24hUsd}
              solUsd={solUsd}
              toroNavSol={navSol}
              sort={route.sort}
              kind={route.kind}
              aggro={route.aggro}
              query={route.q}
              walletAddress={wallet.connected?.address ?? null}
              onSyncFilters={(patch) =>
                navigate(
                  {
                    ...route,
                    sort: patch.sort ?? route.sort,
                    kind: patch.kind ?? route.kind,
                    aggro: patch.aggro ?? route.aggro,
                    q: patch.q ?? route.q,
                  },
                  true,
                )
              }
              onSelectToken={(mint, opts) =>
                navigate({
                  view: 'terminal',
                  mint,
                  tf: '15m',
                  action: opts?.action ?? 'trade',
                  ref: null,
                })
              }
              onNavigateCreate={(opts) =>
                navigate({
                  view: 'create',
                  mode: opts?.mode ?? 'lst',
                  aggro: opts?.aggro ?? 'aggro',
                  underlying: opts?.underlying ?? '',
                })
              }
              onOpenSwap={(inM, outM, amt) =>
                openSwapModal({ inMint: inM, outMint: outM, amount: amt || '0.05' })
              }
            />
          ) : route.view === 'create' ? (
            /* =============================================================== */
            /* ROUTE 3: LAUNCHPAD CREATE FLOW (/create)                        */
            /* =============================================================== */
            <CreateLaunchpadView
              initialMode={route.mode}
              initialAggro={route.aggro}
              initialUnderlying={route.underlying}
              assets={indexer.assets}
              walletAddress={wallet.connected?.address ?? null}
              walletConnected={Boolean(wallet.connected)}
              onOpenConnectWallet={() => setShowWalletPicker(true)}
              onSignAndBroadcast={wallet.signAndBroadcast}
              onRefreshBalances={wallet.refreshBalances}
              onSyncQuery={(patch) =>
                navigate(
                  {
                    ...route,
                    mode: patch.mode ?? route.mode,
                    aggro: patch.aggro ?? route.aggro,
                    underlying: patch.underlying ?? route.underlying,
                  },
                  true,
                )
              }
              onNavigateToken={(mint, opts) =>
                navigate({
                  view: 'terminal',
                  mint,
                  tf: '15m',
                  action: opts?.action ?? 'trade',
                  ref: wallet.connected?.address ?? null,
                })
              }
              onNavigateExplore={() =>
                navigate({ view: 'explore', sort: 'new', kind: 'all', aggro: 'all', q: '' })
              }
              toroNavSol={navSol}
              solUsd={solUsd}
            />
          ) : route.view === 'router' ? (
            /* =============================================================== */
            /* ROUTE 4: PERMISSIONLESS ROUTER (/router)                        */
            /* =============================================================== */
            <RouterSwapView
              inMint={route.inMint}
              outMint={route.outMint}
              amount={route.amount}
              refWallet={route.ref}
              state={state}
              assets={indexer.assets}
              walletConnected={Boolean(wallet.connected)}
              walletAddress={wallet.connected?.address ?? null}
              walletSolBalance={wallet.solBalance}
              walletToroBalance={wallet.toroBalance}
              onOpenConnectWallet={() => setShowWalletPicker(true)}
              onSignAndBroadcast={wallet.signAndBroadcast}
              onSyncQuery={(patch) =>
                navigate(
                  {
                    ...route,
                    inMint: patch.inMint ?? route.inMint,
                    outMint: patch.outMint ?? route.outMint,
                    amount: patch.amount ?? route.amount,
                    ref: patch.ref !== undefined ? patch.ref : route.ref,
                  },
                  true,
                )
              }
              onSelectTokenChart={(mint) =>
                navigate({ view: 'terminal', mint, tf: '15m', action: 'trade', ref: route.ref })
              }
              onRefreshAfterTx={() => {
                void live.refresh()
                void wallet.refreshBalances()
                indexer.refreshAll()
              }}
            />
          ) : route.view === 'portfolio' ? (
            /* =============================================================== */
            /* ROUTE 5: LOCKER & CROWN STATS (/portfolio & /portfolio/:wallet) */
            /* =============================================================== */
            <PortfolioView
              routeWallet={route.wallet}
              connectedWallet={wallet.connected?.address ?? null}
              onOpenConnectWallet={() => setShowWalletPicker(true)}
              onSelectWallet={(w) => navigate({ view: 'portfolio', wallet: w })}
              onOpenToken={(mint, act) =>
                navigate({ view: 'terminal', mint, tf: '15m', action: act ?? 'trade', ref: null })
              }
              onOpenShieldWrap={(mint) =>
                navigate({ view: 'create', mode: 'wrap', aggro: 'aggro', underlying: mint })
              }
              onOpenRouter={(inM, outM) =>
                openSwapModal({ inMint: inM, outMint: outM, amount: '0.05' })
              }
            />
          ) : (
            /* =============================================================== */
            /* ROUTE 6: DYNAMIC BATTLE MAP & 51+ RIG EMPIRE (/fleet)           */
            /* =============================================================== */
            <FleetArbTab
              fleet={fleetData.fleet}
              state={state}
              loading={fleetData.loading}
              error={fleetData.error}
              onRefresh={() => void fleetData.refresh()}
              subview={route.subview}
              selectedRigPool={route.rig}
              assets={indexer.assets}
              indexerRigs={indexer.rigs}
              totalToroRigs={indexer.totalToroRigs}
              onChangeSubview={(sv) => navigate({ ...route, subview: sv }, true)}
              onSelectRig={(pool) => navigate({ ...route, rig: pool }, true)}
              onOpenToken={(mint, act) =>
                navigate({ view: 'terminal', mint, tf: '15m', action: act ?? 'trade', ref: null })
              }
              onOpenCreate={() =>
                navigate({ view: 'create', mode: 'lst', aggro: 'aggro', underlying: '' })
              }
              walletAddress={wallet.connected?.address ?? null}
              walletConnected={Boolean(wallet.connected)}
              onOpenConnectWallet={() => setShowWalletPicker(true)}
              onSignAndBroadcast={wallet.signAndBroadcast}
              lpSection={
                <OrcaLpOpps
                  wallet={lpWalletProp}
                  navSol={navSol}
                  solUsd={solUsd}
                  vol24hUsd={vol24hUsd > 0 ? vol24hUsd : 6200}
                  toroTransferFeeBps={state?.backing.transferFeeBps ?? 200}
                  fleetPools={fleetData.fleet?.pools}
                  onTxConfirmed={(evt) => {
                    live.injectLocalEvent({
                      id: evt.signature,
                      signature: evt.signature,
                      blockTime: Math.floor(Date.now() / 1000),
                      slot: live.liveSlot,
                      kind: 'LP_SHIFT',
                      label: evt.kind === 'LP_COLLECT' ? 'LP FEES COLLECTED' : 'COMMUNITY ORCA LP',
                      detail: evt.summary,
                      toroDelta: 0,
                      solDelta: 0,
                      actor: wallet.connected?.address ?? '',
                      err: false,
                    })
                    void live.refresh()
                    void wallet.refreshBalances()
                  }}
                />
              }
            />
          )}

          {/* Footer Bar */}
          <footer className="footer-bar">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <span>
                toroSOL // Unmodified Sanctum SP12tWFx + Token-2022{' '}
                {((state?.backing.transferFeeBps ?? 200) / 100).toFixed(
                  (state?.backing.transferFeeBps ?? 200) % 100 === 0 ? 0 : 2,
                )}
                % Burn Floor + 384-Config Arb-Induction Fleet
              </span>
              <span style={{ color: 'var(--text)' }}>
                if you like real novel tekk:{' '}
                <a href={LINKS.GITHUB} target="_blank" rel="noreferrer" style={{ color: 'var(--emerald)', textDecoration: 'underline' }}>
                  github.com/staccDOTsol/torosol
                </a>{' '}
                ·{' '}
                <a href={LINKS.GITHUB_PROTOCOL} target="_blank" rel="noreferrer" style={{ color: 'var(--gold)', textDecoration: 'underline' }}>
                  github.com/staccDOTsol/toro-protocol
                </a>{' '}
                ·{' '}
                <a href={LINKS.AICHAT} target="_blank" rel="noreferrer" style={{ color: 'var(--gold)', textDecoration: 'underline' }}>
                  aichat.fyi
                </a>{' '}
                ·{' '}
                <a href={LINKS.AGAVE} target="_blank" rel="noreferrer" style={{ color: 'var(--cyan)', textDecoration: 'underline' }}>
                  github.com/staccdotsol/agave
                </a>
              </span>
            </div>
            <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
              <a href={LINKS.GITHUB} target="_blank" rel="noreferrer">torosol GH</a>
              <a href={LINKS.GITHUB_PROTOCOL} target="_blank" rel="noreferrer">toro-protocol GH</a>
              <a href={LINKS.SOLSCAN_MINT} target="_blank" rel="noreferrer">Solscan</a>
              <a href={LINKS.JUPITER} target="_blank" rel="noreferrer">Jupiter</a>
              <a href={LINKS.ORCA_SOL_GECKO} target="_blank" rel="noreferrer">GeckoTerminal</a>
            </div>
          </footer>
        </main>
      </div>

      <SwapModal
        open={swapModal.open}
        inMint={swapModal.inMint}
        outMint={swapModal.outMint}
        amount={swapModal.amount}
        refWallet={route.view === 'terminal' || route.view === 'router' ? route.ref : null}
        state={state}
        assets={indexer.assets}
        walletConnected={Boolean(wallet.connected)}
        walletAddress={wallet.connected?.address ?? null}
        walletSolBalance={wallet.solBalance}
        walletToroBalance={wallet.toroBalance}
        onClose={closeSwapModal}
        onOpenConnectWallet={() => setShowWalletPicker(true)}
        onSignAndBroadcast={wallet.signAndBroadcast}
        onSelectTokenChart={(mint) => {
          closeSwapModal()
          navigate({ view: 'terminal', mint, tf: '15m', action: 'trade', ref: null })
        }}
        onOpenFullRouter={(inM, outM, amt) => {
          closeSwapModal()
          navigate({ view: 'router', inMint: inM, outMint: outM, amount: amt || '0.05', ref: null })
        }}
        onRefreshAfterTx={() => {
          void live.refresh()
          void wallet.refreshBalances()
          indexer.refreshAll()
        }}
      />
      </SwapModalContext.Provider>
    </FxContext.Provider>
  )
}
