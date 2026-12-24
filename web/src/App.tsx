import { RoundTripRisk } from './components/RoundTripRisk'
import { derive, show, feePct } from './lib/nullable'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowRightLeft,
  Check,
  Compass,
  Copy,
  ExternalLink,
  Flame,
  Rocket,
  ShieldCheck,
  Wallet,
  X,
  Zap,
} from 'lucide-react'
import { CreateLaunchpadView } from './components/CreateLaunchpadView'
import { HowCursorTour, buildCurrentHowShareUrl, readHowStepFromUrl } from './components/HowCursorTour'
import { ExploreDiscoveryView } from './components/ExploreDiscoveryView'
import { FleetArbTab } from './components/FleetArbTab'
import { HolderLeaderboard } from './components/HolderLeaderboard'
import { OrcaLpOpps } from './components/OrcaLpOpps'
import { PortfolioView } from './components/PortfolioView'
import { RouterSwapView } from './components/RouterSwapView'
import { SwapModal, SwapModalContext, type SwapModalOpenOptions } from './components/SwapModal'
import { TerminalChartView } from './components/TerminalChartView'
import { X402GamesStrip, type MintCtaStage, type ThreeWayReceipt } from './components/X402GamesStrip'
import { YieldStrip } from './components/YieldStrip'
import { useArenaLive } from './hooks/useArenaLive'
import { useFleetData } from './hooks/useFleetData'
import { useIndexerLive } from './hooks/useIndexerLive'
import { useSolanaWallet } from './hooks/useSolanaWallet'
import { CHAIN, LINKS, formatUsd, shortAddr } from './lib/constants'
import { FxContext } from './lib/fxContext'
import { resolveHypeBacklink } from './lib/hypeLink'
import { parseRouteFromLocation, pushRoute } from './lib/router'
import type {
  AppRoute,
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
  const hypeLink = useMemo(() => resolveHypeBacklink(), [])
  const [route, setRoute] = useState<AppRoute>(() => parseRouteFromLocation())
  const [mintSubTab, setMintSubTab] = useState<MintSubTab>(getInitialMintSubTab)
  const [walletMenuOpen, setWalletMenuOpen] = useState(false)
  const initialTermHow = useMemo(() => readHowStepFromUrl(), [])
  const [termHowOpen, setTermHowOpen] = useState<boolean>(initialTermHow.open)
  const [termHowStep, setTermHowStep] = useState<number>(initialTermHow.stepIdx)
  const [termHowCopied, setTermHowCopied] = useState(false)

  useEffect(() => {
    if (typeof window === 'undefined') return undefined
    const onPop = () => {
      const h = readHowStepFromUrl()
      setTermHowOpen(h.open)
      setTermHowStep(h.stepIdx)
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  const [solInput, setSolInput] = useState('1')
  const [mintBusy, setMintBusy] = useState(false)
  const [mintStage, setMintStage] = useState<MintCtaStage>('idle')
  const [mintErr, setMintErr] = useState<string | null>(null)
  const [mintTx, setMintTx] = useState<string | null>(null)
  const [threeWayReceipt, setThreeWayReceipt] = useState<ThreeWayReceipt | null>(null)

  // 1-Click Instant Redeem (ReserveStake + SanctumReserve)
  const [redeemInput, setRedeemInput] = useState('0.5')
  const [redeemQuote, setRedeemQuote] = useState<PrepareRedeemResponse | null>(null)
  const [redeemQuoteLoading, setRedeemQuoteLoading] = useState(false)
  const [, setRedeemQuoteErr] = useState<string | null>(null)
  const [redeemBusy, setRedeemBusy] = useState(false)
  const [redeemErr, setRedeemErr] = useState<string | null>(null)
  const [redeemTx, setRedeemTx] = useState<string | null>(null)

  const [showWalletPicker, setShowWalletPicker] = useState(false)
  const walletDialogRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!showWalletPicker) return
    const opener = document.activeElement as HTMLElement | null
    const page = document.getElementById('root')
    walletDialogRef.current?.focus()
    page?.setAttribute('inert', '') // the chooser is outside #root, so the page behind it cannot take focus
    return () => {
      page?.removeAttribute('inert')
      opener?.focus?.()
    }
  }, [showWalletPicker])
  const [pendingWalletAction, setPendingWalletAction] = useState<'mint' | 'redeem' | 'launch' | null>(null)
  const pendingLaunchCbRef = useRef<((w: import('./lib/types').ConnectedWallet) => void) | null>(null)

  useEffect(() => {
    if (!showWalletPicker) return undefined
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowWalletPicker(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [showWalletPicker])
  const [swapModal, setSwapModal] = useState<{ open: boolean; inMint: string; outMint: string; amount: string }>({
    open: false,
    inMint: CHAIN.WSOL_MINT,
    outMint: CHAIN.TORO_MINT,
    amount: '0.1',
  })
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [avatarFailed, setAvatarFailed] = useState(false)

  const openSwapModal = useCallback((opts?: SwapModalOpenOptions) => {
    setSwapModal((prev) => ({
      open: true,
      inMint: opts?.inMint ?? CHAIN.WSOL_MINT,
      outMint: opts?.outMint ?? prev.outMint ?? CHAIN.TORO_MINT,
      amount: opts?.amount ?? '0.1',
    }))
  }, [])

  const closeSwapModal = useCallback(() => {
    setSwapModal((prev) => (prev.open ? { ...prev, open: false } : prev))
  }, [])

  const swapModalCtx = useMemo(
    () => ({ openSwapModal, closeSwapModal }),
    [openSwapModal, closeSwapModal],
  )

  const noop = useCallback(() => {}, [])
  const wallet = useSolanaWallet()
  const fleetData = useFleetData()
  const live = useArenaLive({ onDetonate: noop, onSlotBeat: noop })

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.fx = 'off'
    }
  }, [])

  useEffect(() => {
    setMintErr(null)
    setMintTx(null)
  }, [solInput, wallet.connected?.address])

  useEffect(() => {
    setRedeemErr(null)
    setRedeemTx(null)
  }, [redeemInput, wallet.connected?.address])

  useEffect(() => {
    setWalletMenuOpen(false)
  }, [wallet.connected?.address, route.view])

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

  const copyText = (key: string, text: string) => {
    void navigator.clipboard?.writeText(text)
    setCopiedKey(key)
    window.setTimeout(() => setCopiedKey((curr) => (curr === key ? null : curr)), 1400)
  }

  const emitPulseLoopBeacon = useCallback(
    (payload: {
      kind: 'ui_cta' | 'onchain_sim' | 'x402_paid'
      slot?: number
      evBps?: number
      txSig?: string | null
      action?: string
      amount?: string
      player?: string
    }) => {
      try {
        void fetch('https://holosol.xyz/pulse/api/ingest', {
          method: 'POST',
          keepalive: true,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            origin: 'torosol.fun',
            kind: payload.kind,
            slot: payload.slot ?? live.liveSlot ?? 0,
            evBps: payload.evBps ?? 0,
            txSig: payload.txSig ?? null,
            ...(payload.action ? { action: payload.action } : {}),
            ...(payload.amount ? { amount: payload.amount } : {}),
            ...(payload.player ? { player: payload.player } : {}),
            source: typeof navigator !== 'undefined' && navigator.webdriver ? 'house' : 'outside',
          }),
        }).catch(() => {})
      } catch {
        // Non-fatal fire-and-forget beacon
      }
    },
    [live.liveSlot],
  )

  const executeBuyMint = async (walletOverride?: import('./lib/types').ConnectedWallet | null) => {
    const num = Number(solInput)
    if (!Number.isFinite(num) || num <= 0) {
      setMintErr('Enter a positive SOL amount')
      return
    }
    setMintBusy(true)
    setMintStage(walletOverride || wallet.connected ? 'simulating' : 'wallet')
    setMintErr(null)
    setMintTx(null)
    emitPulseLoopBeacon({
      kind: 'ui_cta',
      slot: live.liveSlot,
      action: 'MINT_TAP',
      amount: `${num} SOL`,
    })
    try {
      const activeWallet = walletOverride ?? (await wallet.connectOneTap())
      if (!activeWallet) {
        // 2+ wallets installed (no remembered choice) or 0 installed: open neutral Multi-Wallet Modal
        setMintStage('idle')
        setPendingWalletAction('mint')
        setShowWalletPicker(true)
        return
      }
      setMintStage('simulating')
      const res = await fetch('/api/prepare-mint', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payer: activeWallet.address, solAmount: num, referrer: route.view === 'terminal' ? route.ref ?? undefined : undefined }),
      })
      const json = (await res.json()) as PrepareMintResponse & { error?: string }
      if (!res.ok) throw new Error(json.error || 'Could not prepare buy transaction')
      if (json.simulation && !json.simulation.ok) {
        throw new Error(`Simulation failed: ${JSON.stringify(json.simulation.err ?? 'insufficient balance')}`)
      }
      setThreeWayReceipt({
        status: 'sim',
        slot: live.liveSlot,
        label: 'SIM OK',
        detail: `${json.solAmount.toFixed(3)} SOL -> +${json.estimatedToroOut.toFixed(4)} toroSOL`,
      })
      setMintStage('signing')
      emitPulseLoopBeacon({
        kind: 'onchain_sim',
        slot: live.liveSlot,
        action: 'MINT_SIM',
        amount: `${json.solAmount.toFixed(3)} SOL`,
        player: shortAddr(activeWallet.address, 4),
      })
      const sig = await wallet.signAndBroadcast(json.unsignedTxBase64, activeWallet)
      setMintTx(sig)
      setMintStage('confirmed')
      window.setTimeout(() => {
        setMintStage((curr) => (curr === 'confirmed' ? 'idle' : curr))
      }, 2400)
      setThreeWayReceipt({
        status: 'confirmed',
        slot: live.liveSlot,
        label: 'TX CONFIRMED',
        detail: `${json.solAmount.toFixed(3)} SOL -> +${json.estimatedToroOut.toFixed(4)} toroSOL`,
        txSig: sig,
      })
      emitPulseLoopBeacon({
        kind: 'onchain_sim',
        slot: live.liveSlot,
        action: 'MINT_CONFIRMED',
        amount: `${json.solAmount.toFixed(3)} SOL`,
        player: shortAddr(activeWallet.address, 4),
        txSig: sig,
      })
      live.injectLocalEvent({
        id: sig,
        signature: sig,
        blockTime: Math.floor(Date.now() / 1000),
        slot: live.liveSlot,
        kind: 'MINT_NAV',
        label: 'Buy toroSOL',
        detail: `${json.solAmount.toFixed(4)} SOL -> ${json.estimatedToroOut.toFixed(4)} toroSOL`,
        toroDelta: json.estimatedToroOut,
        solDelta: -json.solAmount,
        actor: activeWallet.address,
        err: false,
      })
      void live.refresh()
      void wallet.refreshBalances()
    } catch (e: any) {
      setMintStage('error')
      window.setTimeout(() => {
        setMintStage((curr) => (curr === 'error' ? 'idle' : curr))
      }, 1600)
      setMintErr(e?.message || 'Buy transaction failed')
    } finally {
      setMintBusy(false)
    }
  }

  const executeRedeem = async (walletOverride?: import('./lib/types').ConnectedWallet | null) => {
    const num = Number(redeemInput)
    if (!Number.isFinite(num) || num <= 0) {
      setRedeemErr('Enter a positive toroSOL amount to redeem')
      return
    }
    setRedeemBusy(true)
    setRedeemErr(null)
    setRedeemTx(null)
    emitPulseLoopBeacon({ kind: 'ui_cta', slot: live.liveSlot })
    try {
      const activeWallet = walletOverride ?? (await wallet.connectOneTap())
      if (!activeWallet) {
        setPendingWalletAction('redeem')
        setShowWalletPicker(true)
        return
      }
      const res = await fetch('/api/prepare-burn', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'redeem',
          payer: activeWallet.address,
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
      const sig = await wallet.signAndBroadcast(b64, activeWallet)
      setRedeemTx(sig)
      setThreeWayReceipt({
        status: 'confirmed',
        slot: live.liveSlot,
        label: 'REDEEM CONFIRMED',
        detail: `${num.toFixed(4)} toroSOL -> ${json.estSolOut.toFixed(4)} SOL`,
        txSig: sig,
      })
      emitPulseLoopBeacon({ kind: 'onchain_sim', slot: live.liveSlot, txSig: sig })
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
        actor: activeWallet.address,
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
        currentFeeBps: state?.backing.transferFeeBps ?? null,
        navFloorSol: state?.prices.navSol ?? null,
        spotPriceSol: state?.pools.solToro.spotSolPerToro || null,
        premiumBps: null,
        tvlSol: state?.backing.tvlSol ?? null,
        vol24hUsd: state?.prices.vol24hUsd ?? null,
        totalBurned: indexer.totalBurntToroSol,
        totalToroSolBurned: indexer.totalBurntToroSol,
        creator: CHAIN.OPERATOR,
        createdSlot: 0,
        liveOnChain: true,
      }
    )
  }, [indexer.assets, indexer.totalBurntToroSol, activeTerminalMint, state])

  const navSol = state?.prices.navSol ?? fleetData.fleet?.summary.navSol ?? null
  const solUsd = state?.prices.solUsd ?? null
  const usd = (sol: number | null) => formatUsd(derive([sol, solUsd], (x, p) => x * p))
  const solAmtNum = Number(solInput)
  const estToroOut = Number.isFinite(solAmtNum) && solAmtNum > 0 ? derive([navSol], (n) => solAmtNum / n) : 0
  const redeemAmtNum = Number(redeemInput)
  const estRedeemSolOut = redeemQuote
    ? redeemQuote.estSolOut
    : Number.isFinite(redeemAmtNum) && redeemAmtNum > 0
      ? derive([navSol], (n) => redeemAmtNum * n * 0.995)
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

  const holoSol = (state?.stakes ?? [])
    .filter((s) => s.voter === CHAIN.HOLOSOL_VOTE)
    .reduce((acc, s) => acc + s.sol, 0)
  const coolSol = (state?.stakes ?? [])
    .filter((s) => s.status === 'COOLED_DOWN' || s.status === 'DEACTIVATING')
    .reduce((acc, s) => acc + s.sol, 0)
  const reserveSol = state?.backing.reserveSol ?? 0
  const totalStakeBar = Math.max(1e-4, holoSol + coolSol + reserveSol)
  const vol24hUsd = state?.prices.vol24hUsd ?? null

  const lpWalletProp = {
    address: wallet.connected?.address ?? null,
    connected: Boolean(wallet.connected),
    wallet: wallet.connected?.wallet,
    account: wallet.connected?.account,
    openConnectModal: () => setShowWalletPicker(true),
    signAndBroadcast: wallet.signAndBroadcast,
  }

  return (
    <FxContext.Provider value={false}>
      <SwapModalContext.Provider value={swapModalCtx}>
      <div className="arena-shell" data-fx="off">
        {/* CANONICAL PRIMARY HEADER: shared by all routes */}
        <header className="hud-bar">
          <div className="hud-left">
            <a
              className="brand-lockup"
              href="/"
              onClick={(e) => {
                e.preventDefault()
                navigate({ view: 'terminal', mint: CHAIN.TORO_MINT, tf: '15m', action: 'trade', ref: null })
              }}
            >
              {avatarFailed ? (
                <div
                  className="brand-avatar"
                  style={{ display: 'grid', placeItems: 'center', background: '#160910', fontSize: 16 }}
                >
                  T
                </div>
              ) : (
                <img
                  src={LINKS.TOKEN_IMAGE}
                  alt="toroSOL"
                  className="brand-avatar"
                  onError={() => setAvatarFailed(true)}
                />
              )}
              <span className="brand-title">toroSOL</span>
            </a>

            <nav className="site-nav-switch" aria-label="Primary navigation">
              <button
                type="button"
                className={`site-nav-btn ${route.view === 'terminal' ? 'active' : ''}`}
                onClick={() => navigate({ view: 'terminal', mint: CHAIN.TORO_MINT, tf: '15m', action: 'trade', ref: null })}
              >
                <Flame size={13} />
                Buy
              </button>
              <a
                href="/wrap/launch"
                className={`site-nav-btn ${route.view === 'create' ? 'active' : ''}`}
                style={{ textDecoration: 'none' }}
                onClick={(e) => {
                  e.preventDefault()
                  if (route.view === 'create') {
                    window.history.pushState(null, '', '/wrap/launch')
                    window.dispatchEvent(new PopStateEvent('popstate'))
                  } else {
                    navigate({ view: 'create', mode: 'wrap', aggro: 'aggro', underlying: CHAIN.TORO_MINT })
                    window.history.replaceState(null, '', '/wrap/launch')
                  }
                }}
              >
                Create
              </a>
              <button
                type="button"
                className={`site-nav-btn ${route.view === 'explore' ? 'active' : ''}`}
                onClick={() => navigate({ view: 'explore', sort: 'activity', kind: 'all', aggro: 'all', q: '' })}
              >
                <Compass size={13} />
                Tokens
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
                className={`site-nav-btn ${route.view === 'fleet' ? 'active' : ''}`}
                onClick={() => navigate({ view: 'fleet', rig: null, subview: 'map' })}
              >
                <Rocket size={13} />
                Fleet
              </button>
              <a
                href="/blender/"
                className="site-nav-btn"
                style={{ textDecoration: 'none' }}
              >
                <ShieldCheck size={13} />
                Blender
              </a>
              <a
                href={LINKS.STACCGOLDMINE}
                target="_blank"
                rel="noreferrer"
                className="site-nav-btn"
                style={{ textDecoration: 'none' }}
              >
                <Zap size={13} />
                Goldmine
              </a>
            </nav>
          </div>

          <div className="hud-right">
            <div className="hud-how-group">
              <button
                type="button"
                className="hud-how-btn"
                data-testid="header-how-btn"
                title="Play interactive ?how tour"
                onClick={() => {
                  if (route.view === 'create') { window.dispatchEvent(new Event('torosol:wrap-how')); return }
                  setTermHowStep(0)
                  setTermHowOpen(true)
                  if (typeof window !== 'undefined') {
                    const u = new URL(window.location.href)
                    u.searchParams.set('how', '1')
                    window.history.pushState(null, '', u.pathname + '?' + u.searchParams.toString())
                  }
                }}
              >
                ? how
              </button>
              <button
                type="button"
                className="hud-how-copy"
                data-testid="header-copy-how-btn"
                title="Copy shareable ?how tour link"
                onClick={() => {
                  const link = buildCurrentHowShareUrl(1)
                  navigator.clipboard?.writeText(link).catch(() => {})
                  setTermHowCopied(true)
                  window.setTimeout(() => setTermHowCopied(false), 1500)
                }}
              >
                {termHowCopied ? <Check size={11} className="pos" /> : <Copy size={11} />}
                <span>{termHowCopied ? 'copied ?how!' : 'link ?how'}</span>
              </button>
            </div>
            {wallet.connected ? (
              <div className="d4-wallet-wrap">
                <button
                  type="button"
                  className="hud-btn wallet-btn connected"
                  aria-expanded={walletMenuOpen}
                  onClick={() => setWalletMenuOpen((v) => !v)}
                >
                  <Wallet size={13} />
                  <span>{shortAddr(wallet.connected.address, 4)}</span>
                </button>
                {walletMenuOpen && (
                  <div className="d4-wallet-menu" role="menu">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setWalletMenuOpen(false)
                        navigate({ view: 'portfolio', wallet: wallet.connected?.address ?? null })
                      }}
                    >
                      Portfolio
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="danger"
                      onClick={() => {
                        setWalletMenuOpen(false)
                        void wallet.disconnect()
                      }}
                    >
                      Disconnect
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <button
                type="button"
                className="hud-btn wallet-btn"
                onClick={() => setShowWalletPicker(true)}
              >
                <Wallet size={13} />
                <span>Connect</span>
              </button>
            )}
          </div>
        </header>

        <main className="container">
          {route.view === 'terminal' && (
          <X402GamesStrip
            state={state}
            liveSlot={live.liveSlot}
            events={live.events}
            solInput={solInput}
            onChangeSolInput={(v) => {
              setSolInput(v)
              setMintSubTab('mint')
            }}
            onMintNow={() => {
              setMintSubTab('mint')
              if (route.view !== 'terminal') {
                navigate({ view: 'terminal', mint: CHAIN.TORO_MINT, tf: '15m', action: 'mint', ref: null })
              }
              void executeBuyMint()
            }}
            mintBusy={mintBusy}
            mintStage={mintStage}
            mintErr={mintErr}
            walletConnected={Boolean(wallet.connected)}
            walletAddress={wallet.connected?.address ?? null}
            refWallet={route.ref}
            walletName={wallet.connected?.name ?? null}
            onOpenWalletModal={() => {
              setPendingWalletAction(null)
              setShowWalletPicker(true)
            }}
            receipt={threeWayReceipt}
            slim={route.view !== 'terminal' || route.mint !== CHAIN.TORO_MINT}
          />
          )}

          {live.error && (
            <div className="sim-box bad" style={{ marginBottom: 14 }}>
              Live RPC sync notice: {live.error}. Retrying automatically.
            </div>
          )}

          {/* =============================================================== */}
          {/* ROUTE 1: TERMINAL & CHART (/ and /token/:mint)                  */}
          {/* =============================================================== */}
          {route.view === 'create' ? (
            <CreateLaunchpadView
              initialMode={route.mode}
              initialAggro={route.aggro}
              initialUnderlying={route.underlying}
              assets={indexer.assets}
              assetsLoading={indexer.assetsLoading}
              assetsCatalogAvailable={indexer.assetsCatalogAvailable}
              rigs={indexer.rigs}
              events={indexer.events}
              walletAddress={wallet.connected?.address ?? null}
              walletConnected={Boolean(wallet.connected)}
              onOpenConnectWallet={() => {
                pendingLaunchCbRef.current = null
                setPendingWalletAction(null)
                setShowWalletPicker(true)
              }}
              onConnectOneTap={wallet.connectOneTap}
              onRequestWalletLaunch={(cb) => {
                pendingLaunchCbRef.current = cb
                setPendingWalletAction('launch')
                setShowWalletPicker(true)
              }}
              onSignAndBroadcast={wallet.signAndBroadcast}
              onSignAndBroadcastBatch={wallet.signAndBroadcastBatch}
              onRefreshBalances={wallet.refreshBalances}
              onRefreshAssets={indexer.refreshAll}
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
                navigate({ view: 'explore', sort: 'activity', kind: 'all', aggro: 'all', q: '' })
              }
              toroNavSol={navSol}
              solUsd={solUsd}
            />
          ) : route.view === 'terminal' ? (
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
                odoTrigger={0}
                onChangeTf={(nextTf) => navigate({ ...route, tf: nextTf }, true)}
                onChangeAction={(nextAction) => {
                  if (nextAction === 'mint') setMintSubTab('mint')
                  navigate({ ...route, action: nextAction }, true)
                }}
                onSelectAsset={(nextMint) =>
                  navigate({ view: 'terminal', mint: nextMint, tf: route.tf, action: 'trade', ref: route.ref })
                }
                onOpenRouter={(inM, outM) =>
                  openSwapModal({ inMint: inM, outMint: outM, amount: '0.1' })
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
                    defaultAmount="0.1"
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
                      navigate({ view: 'router', inMint: inM, outMint: outM, amount: amt || '0.1', ref: route.ref })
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
                    <div className="mint-redeem-switch" role="tablist" aria-label="Buy or sell">
                      <button
                        type="button"
                        role="tab"
                        aria-selected={mintSubTab === 'mint'}
                        className={`mr-btn ${mintSubTab === 'mint' ? 'active' : ''}`}
                        onClick={() => setMintSubTab('mint')}
                      >
                        Buy
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={mintSubTab === 'redeem'}
                        className={`mr-btn mr-redeem ${mintSubTab === 'redeem' ? 'active' : ''}`}
                        onClick={() => setMintSubTab('redeem')}
                      >
                        Sell
                      </button>
                    </div>

                    <RoundTripRisk mint={mintSubTab === 'mint' ? CHAIN.TORO_MINT : CHAIN.WSOL_MINT} baseMint={mintSubTab === 'mint' ? CHAIN.WSOL_MINT : CHAIN.TORO_MINT} baseSymbol={mintSubTab === 'mint' ? 'SOL' : 'toroSOL'} amount={mintSubTab === 'mint' ? solAmtNum : redeemAmtNum} compact />
                    {mintSubTab === 'mint' ? (
                      <>
                        <div className="d4-input-card">
                          <div className="d4-input-top">
                            <span>Pay</span>
                            <span className="mono muted">
                              {wallet.solBalance !== null
                                ? `Bal: ${wallet.solBalance.toFixed(3)} SOL`
                                : Number.isFinite(solAmtNum) && solAmtNum > 0
                                  ? usd(solAmtNum)
                                  : '$0.00'}
                            </span>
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
                            {(['0.1', '1', '5'] as const).map((v) => (
                              <button
                                key={v}
                                type="button"
                                className={`copy-mini ${Number(solInput) === Number(v) ? 'x402-dock-chip-active' : ''}`}
                                onClick={() => setSolInput(v)}
                              >
                                {v} SOL
                              </button>
                            ))}
                            {wallet.solBalance !== null && wallet.solBalance > 0.015 && (
                              <button type="button" className="copy-mini" onClick={() => applySolBalanceFrac(1)}>
                                MAX
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="d4-out-pill">
                          <span>You receive</span>
                          <strong className="pos">
                            {show(estToroOut, (n) => n.toFixed(4))} toroSOL
                            {estToroOut !== null && estToroOut > 0 && (
                              <small className="d4-out-usd"> ({usd(solAmtNum)})</small>
                            )}
                          </strong>
                        </div>

                        {mintErr && <div className="sim-box bad">{mintErr}</div>}
                        {mintTx && (
                          <div className="sim-box ok">
                            Confirmed!{' '}
                            <a href={`https://solscan.io/tx/${mintTx}`} target="_blank" rel="noreferrer" style={{ color: 'var(--emerald)' }}>
                              {shortAddr(mintTx, 6)}
                            </a>
                          </div>
                        )}
                        <button
                          type="button"
                          className="cta-primary"
                          data-how-step="term-cta"
                          disabled={mintBusy}
                          onClick={() => void executeBuyMint()}
                        >
                          <Zap size={15} />
                          {mintBusy ? 'Confirming...' : `MINT toroSOL · ${feePct(state?.backing.solDepositFeeBps)} FEE`}
                        </button>
                        <div className="d4-micro-note">
                          SP12tWFx 100% SOL · {feePct(state?.backing.solDepositFeeBps)} mint · {feePct(state?.backing.solWithdrawalFeeBps)} floor exit · non-custodial wallet sign
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="d4-input-card">
                          <div className="d4-input-top">
                            <span>Sell</span>
                            <span className="mono muted">
                              {wallet.toroBalance !== null
                                ? `Bal: ${wallet.toroBalance.toFixed(3)}`
                                : Number.isFinite(redeemAmtNum) && redeemAmtNum > 0
                                  ? usd(derive([navSol], (n) => redeemAmtNum * n))
                                  : '$0.00'}
                            </span>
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
                            {(wallet.toroBalance !== null && wallet.toroBalance > 0
                              ? ['0.5', '1']
                              : ['0.1', '0.5', '1']
                            ).map((v) => (
                              <button key={v} type="button" className="copy-mini" onClick={() => setRedeemInput(v)}>
                                {v}
                              </button>
                            ))}
                            {wallet.toroBalance !== null && wallet.toroBalance > 0 && (
                              <button type="button" className="copy-mini" onClick={() => applyToroBalanceFrac(1)}>
                                MAX
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="d4-out-pill">
                          <span>You receive</span>
                          <strong className="pos">
                            {show(estRedeemSolOut, (n) => n.toFixed(4))} SOL
                            {estRedeemSolOut !== null && estRedeemSolOut > 0 && (
                              <small className="d4-out-usd"> ({usd(estRedeemSolOut)})</small>
                            )}
                          </strong>
                        </div>

                        {redeemErr && <div className="sim-box bad">{redeemErr}</div>}
                        {redeemTx && (
                          <div className="sim-box ok">
                            Confirmed!{' '}
                            <a href={`https://solscan.io/tx/${redeemTx}`} target="_blank" rel="noreferrer" style={{ color: 'var(--emerald)' }}>
                              {shortAddr(redeemTx, 6)}
                            </a>
                          </div>
                        )}
                        <button
                          type="button"
                          className="cta-primary cta-redeem"
                          disabled={redeemBusy || redeemQuoteLoading}
                          onClick={() => void executeRedeem()}
                        >
                          <ArrowRightLeft size={15} />
                          {redeemBusy ? 'Confirming...' : 'Sell for SOL'}
                        </button>
                        <div className="d4-micro-note">
                          Redeems directly at the on-chain SOL floor
                        </div>
                      </>
                    )}
                  </div>
                )}
                renderExtraDetailsSlot={
                  route.mint === CHAIN.TORO_MINT
                    ? () => (
                        <div className="d4-proofs-inner">
                          <YieldStrip state={state} navSol={navSol} solUsd={solUsd} />
                          <section className="proof-grid">
                            <div className="card">
                              <div className="sec-head" style={{ marginBottom: 6 }}>
                                <div className="sec-title">
                                  <ShieldCheck size={16} style={{ color: 'var(--emerald)' }} />
                                  100% SOL Backing &amp; Validator Stake
                                </div>
                                <a className="copy-mini" href={LINKS.RECEIPTS} target="_blank" rel="noreferrer" style={{ textDecoration: 'none' }}>
                                  Receipts <ExternalLink size={11} />
                                </a>
                              </div>

                              <div className="stake-bar" title="Active vs Cooldown vs Reserve">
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

                              <div className="sec-head" style={{ marginTop: 14, marginBottom: 8 }}>
                                <div style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--muted)', fontWeight: 700 }}>
                                  VERIFIED ADDRESSES
                                </div>
                              </div>

                              <div className="data-table">
                                {(
                                  [
                                    ['toroSOL Mint', CHAIN.TORO_MINT],
                                    ['StakePool', CHAIN.STAKE_POOL],
                                    ['Validator Vote', CHAIN.HOLOSOL_VOTE],
                                    ['SOL / toroSOL Pool', CHAIN.ORCA_SOL_POOL],
                                    ['USDC / toroSOL Pool', CHAIN.ORCA_USDC_POOL],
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
                      )
                    : undefined
                }
              />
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
              clockOffsetMs={fleetData.clockOffsetMs}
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
              lpSection={navSol === null || solUsd === null ? (
                <div className="card" data-testid="lp-unavailable"><span className="micro-tag">LP UNAVAILABLE · no live price</span></div>
              ) : (
                <OrcaLpOpps
                  wallet={lpWalletProp}
                  navSol={navSol}
                  solUsd={solUsd}
                  vol24hUsd={vol24hUsd}
                  toroTransferFeeBps={state?.backing.transferFeeBps ?? null}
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
              )}
            />
          )}

          {/* Quiet Single-Line Footer */}
          <footer className="footer-bar">
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                flexWrap: 'wrap',
              }}
            >
              <span>toroSOL · SOL-backed on Solana</span>
              <span aria-hidden="true" style={{ opacity: 0.35 }}>|</span>
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '2px 10px',
                  borderRadius: 999,
                  border: '1px solid rgba(16, 229, 160, 0.24)',
                  background: 'rgba(10, 14, 16, 0.72)',
                  color: '#cbd5e1',
                  fontSize: 11,
                }}
              >
                <span
                  aria-hidden="true"
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: 999,
                    background: '#10e5a0',
                    display: 'inline-block',
                    flexShrink: 0,
                  }}
                />
                <span>
                  Powered by{' '}
                  <a
                    href={LINKS.HOLOSOL}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ color: '#10e5a0', fontWeight: 600 }}
                  >
                    Holosol x402 RPC (holosol.xyz)
                  </a>
                  {' · '}
                  <a
                    href={LINKS.NOFLOWERS}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ color: '#f5c451', fontWeight: 600 }}
                  >
                    NOFLOWERS (noflowers.fyi)
                  </a>
                </span>
              </span>
            </div>
            <div className="footer-links">
              <a
                href="/portfolio"
                onClick={(e) => {
                  e.preventDefault()
                  navigate({ view: 'portfolio', wallet: wallet.connected?.address ?? null })
                }}
              >
                Portfolio
              </a>
              <a
                href="/fleet"
                onClick={(e) => {
                  e.preventDefault()
                  navigate({ view: 'fleet', rig: null, subview: 'map' })
                }}
              >
                Network
              </a>
              <a href={LINKS.HOLOSOL} target="_blank" rel="noopener noreferrer">holosol.xyz</a>
              <a href="https://holosol.xyz/.well-known/x402.json" target="_blank" rel="noopener noreferrer">x402.json</a>
              <a href="/api/rpc/health" target="_blank" rel="noopener noreferrer">RPC Health</a>
              <a href="/.well-known/mcp.json" target="_blank" rel="noopener noreferrer">MCP</a>
              <a href={LINKS.GITHUB} target="_blank" rel="noreferrer">GitHub</a>
              {import.meta.env.VITE_RELEASE && (
                <a href={`${LINKS.GITHUB}/releases/tag/${import.meta.env.VITE_RELEASE}`} target="_blank" rel="noreferrer">
                  {import.meta.env.VITE_RELEASE}
                </a>
              )}
              <a href={LINKS.STACCGOLDMINE} target="_blank" rel="noreferrer">staccgoldmine.fun</a>
              <a href={LINKS.SOLSCAN_PROTOCOL_V2} target="_blank" rel="noreferrer" title="Wave 4 sBPFv3 toro_protocol live executable on Solana mainnet">
                {`${CHAIN.TORO_PROTOCOL_V2_PROGRAM.slice(0, 8)}...${CHAIN.TORO_PROTOCOL_V2_PROGRAM.slice(-4)} (v2 live)`}
              </a>
              <a href={LINKS.GITHUB_PROTOCOL} target="_blank" rel="noreferrer">Protocol</a>
              <a href={LINKS.LEAN_PROTOCOL} target="_blank" rel="noreferrer">Proofs</a>
              <a href={LINKS.SOLSCAN_MINT} target="_blank" rel="noreferrer">Solscan</a>
              <a
                href="/llms.txt"
                target="_blank"
                rel="noreferrer"
                title="Machine-readable developer & AI agent docs (also via Accept: text/markdown on /)"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  padding: '2px 8px',
                  borderRadius: 999,
                  border: '1px solid rgba(16,229,160,0.45)',
                  background: 'rgba(16,229,160,0.08)',
                  color: '#10e5a0',
                  fontWeight: 700,
                }}
              >
                DEV · /llms.txt
              </a>
              {hypeLink && (
                <a
                  href={hypeLink.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  title="No Flowers (NOFLOWERS) discovery funnel"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '2px 9px',
                    borderRadius: 999,
                    border: '1px solid rgba(255,255,255,0.16)',
                    background: 'rgba(10,10,12,0.72)',
                    color: '#e5e7eb',
                  }}
                >
                  <span
                    aria-hidden="true"
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: 999,
                      background: '#10e5a0',
                      display: 'inline-block',
                    }}
                  />
                  {hypeLink.label}
                </a>
              )}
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

      {showWalletPicker &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="d4-wallet-modal-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label="Choose Solana Wallet"
            onClick={() => {
              pendingLaunchCbRef.current = null
              setPendingWalletAction(null)
              setShowWalletPicker(false)
            }}
          >
            <div
              ref={walletDialogRef}
              className="d4-wallet-modal-card"
              tabIndex={-1}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="d4-wallet-modal-head">
                <div className="d4-wallet-modal-title">
                  <Wallet size={16} style={{ color: 'var(--gold)' }} />
                  <span>{wallet.connected ? 'Switch Solana Wallet' : 'Choose Solana Wallet'}</span>
                </div>
                <button
                  type="button"
                  className="d4-swap-modal-close"
                  aria-label="Close wallet dialog"
                  onClick={() => {
                    pendingLaunchCbRef.current = null
                    setPendingWalletAction(null)
                    setShowWalletPicker(false)
                  }}
                >
                  <X size={15} />
                </button>
              </div>

              {wallet.wallets.length > 0 ? (
                <div className="d4-wallet-modal-list">
                  {wallet.wallets.map((w) => {
                    const isCurrent = wallet.connected?.name === w.name
                    return (
                      <button
                        key={w.name}
                        type="button"
                        className="d4-wallet-modal-item"
                        onClick={async () => {
                          const nextAction = pendingWalletAction
                          const nextLaunchCb = pendingLaunchCbRef.current
                          pendingLaunchCbRef.current = null
                          setPendingWalletAction(null)
                          const nextWallet = await wallet.connect(w)
                          setShowWalletPicker(false)
                          if (nextWallet && nextAction === 'mint') {
                            void executeBuyMint(nextWallet)
                          } else if (nextWallet && nextAction === 'redeem') {
                            void executeRedeem(nextWallet)
                          } else if (nextWallet && nextAction === 'launch' && nextLaunchCb) {
                            nextLaunchCb(nextWallet)
                          }
                        }}
                      >
                        <span className="d4-wallet-modal-item-left">
                          {w.icon ? (
                            <img src={w.icon} alt="" className="d4-wallet-modal-icon" />
                          ) : (
                            <Wallet size={18} style={{ color: 'var(--gold)' }} />
                          )}
                          <span>{w.name}</span>
                        </span>
                        <span className="d4-wallet-modal-tag">
                          {isCurrent ? 'Active' : pendingWalletAction ? 'Connect & Sign' : 'Connect'}
                        </span>
                      </button>
                    )
                  })}
                  {wallet.connected && (
                    <button
                      type="button"
                      className="d4-wallet-modal-item"
                      onClick={async () => {
                        setPendingWalletAction(null)
                        await wallet.disconnect()
                        setShowWalletPicker(false)
                      }}
                    >
                      <span className="d4-wallet-modal-item-left">
                        <X size={16} style={{ color: '#ff7b91' }} />
                        <span>Disconnect {shortAddr(wallet.connected.address, 4)}</span>
                      </span>
                      <span className="d4-wallet-modal-tag">Exit</span>
                    </button>
                  )}
                </div>
              ) : (
                <div className="d4-wallet-modal-list">
                  {[
                    {
                      name: 'Dial.to Solana Blink (0% Mint)',
                      url: `https://dial.to/?action=${encodeURIComponent(`solana-action:https://torosol.fun/api/actions/mint?amount=${Number(solInput) || 1}`)}`,
                      tag: 'Open Blink',
                    },
                    { name: 'Backpack', url: 'https://backpack.app/downloads', tag: 'Install' },
                    { name: 'Solflare', url: 'https://solflare.com/download', tag: 'Install' },
                    { name: 'Phantom', url: 'https://phantom.app/download', tag: 'Install' },
                    { name: 'Jupiter Wallet', url: 'https://jup.ag', tag: 'Install' },
                  ].map((item) => (
                    <a
                      key={item.name}
                      href={item.url}
                      target="_blank"
                      rel="noreferrer"
                      className="d4-wallet-modal-item"
                      onClick={() => {
                        setPendingWalletAction(null)
                        setShowWalletPicker(false)
                      }}
                    >
                      <span className="d4-wallet-modal-item-left">
                        <Wallet size={16} style={{ color: 'var(--gold)' }} />
                        <span>{item.name}</span>
                      </span>
                      <span className="d4-wallet-modal-tag">
                        {item.tag} <ExternalLink size={11} />
                      </span>
                    </a>
                  ))}
                </div>
              )}

              {wallet.error && (
                <div className="sim-box bad" style={{ fontSize: 12 }}>
                  {wallet.error}
                </div>
              )}
            </div>
          </div>,
          document.body,
        )}
        {route.view !== 'create' && termHowOpen && (
          <HowCursorTour
            open={termHowOpen}
            view="terminal"
            initialStep={termHowStep}
            onClose={() => {
              setTermHowOpen(false)
              if (typeof window !== 'undefined') {
                const u = new URL(window.location.href)
                if (u.searchParams.has('how')) {
                  u.searchParams.delete('how')
                  const qs = u.searchParams.toString()
                  window.history.replaceState(null, '', u.pathname + (qs ? `?${qs}` : ''))
                }
              }
            }}
            onStepUrlSync={(step1) => {
              if (typeof window === 'undefined') return
              const u = new URL(window.location.href)
              if (u.searchParams.has('how')) {
                u.searchParams.set('how', String(step1))
                window.history.replaceState(null, '', u.pathname + '?' + u.searchParams.toString())
              }
            }}
          />
        )}
      </SwapModalContext.Provider>
    </FxContext.Provider>
  )
}
