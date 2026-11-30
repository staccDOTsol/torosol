import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Activity,
  ArrowRightLeft,
  Check,
  Copy,
  ExternalLink,
  Flame,
  Layers,
  Radio,
  ShieldCheck,
  Sparkles,
  Volume2,
  VolumeX,
  Wallet,
  Waves,
  Zap,
} from 'lucide-react'
import { BurnToNavPanel } from './components/BurnToNavPanel'
import { DopamineCanvas, type DopamineCanvasHandle } from './components/DopamineCanvas'
import { FleetArbTab } from './components/FleetArbTab'
import { HolderLeaderboard } from './components/HolderLeaderboard'
import { Odometer } from './components/Odometer'
import { OrcaLpOpps } from './components/OrcaLpOpps'
import { YieldStrip } from './components/YieldStrip'
import { useArenaLive } from './hooks/useArenaLive'
import { useFleetData } from './hooks/useFleetData'
import { useSolanaWallet } from './hooks/useSolanaWallet'
import { arenaAudio } from './lib/audio'
import { CHAIN, formatUsd, LINKS, shortAddr, timeAgo } from './lib/constants'
import type { ArenaEvent, PrepareMintResponse, PrepareRedeemResponse } from './lib/types'

type PageTab = 'arena' | 'fleet'
type ActionTab = 'mint' | 'burn' | 'swap'
type MintSubTab = 'mint' | 'redeem'

function parsePageTabFromLocation(): { tab: PageTab; scrollToLp: boolean } {
  if (typeof window === 'undefined') return { tab: 'arena', scrollToLp: false }
  const params = new URLSearchParams(window.location.search)
  const tabParam = (params.get('tab') || '').trim().toLowerCase()
  const hash = window.location.hash.replace(/^#/, '').trim().toLowerCase()
  const pathname = window.location.pathname.replace(/^\/+|\/+$/g, '').toLowerCase()

  const isLp =
    tabParam === 'lp' ||
    hash === 'lp' ||
    hash === 'orca-lp-opps' ||
    pathname === 'lp'
  const isFleet =
    isLp ||
    tabParam === 'fleet' ||
    hash === 'fleet' ||
    pathname === 'fleet'

  return { tab: isFleet ? 'fleet' : 'arena', scrollToLp: isLp }
}

function getInitialActionTab(): ActionTab {
  if (typeof window === 'undefined') return 'mint'
  const params = new URLSearchParams(window.location.search)
  const q = (params.get('action') || '').trim().toLowerCase()
  if (q === 'burn') return 'burn'
  if (q === 'swap') return 'swap'
  return 'mint'
}

function getInitialMintSubTab(): MintSubTab {
  if (typeof window === 'undefined') return 'mint'
  const params = new URLSearchParams(window.location.search)
  const q = (params.get('action') || '').trim().toLowerCase()
  return q === 'redeem' ? 'redeem' : 'mint'
}

export function App() {
  const canvasRef = useRef<DopamineCanvasHandle | null>(null)
  const initialRoute = parsePageTabFromLocation()
  const [pageTab, setPageTab] = useState<PageTab>(initialRoute.tab)
  const [pendingScrollToLp, setPendingScrollToLp] = useState<boolean>(initialRoute.scrollToLp)
  const [actionTab, setActionTab] = useState<ActionTab>(getInitialActionTab)
  const [mintSubTab, setMintSubTab] = useState<MintSubTab>(getInitialMintSubTab)

  const [audioOn, setAudioOn] = useState(false)
  const [reducedFx, setReducedFx] = useState(false)
  const [flashClass, setFlashClass] = useState('')
  const [flashKey, setFlashKey] = useState(0)
  const [shakeClass, setShakeClass] = useState('')
  const [shakeKey, setShakeKey] = useState(0)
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
  const [redeemQuoteErr, setRedeemQuoteErr] = useState<string | null>(null)
  const [redeemBusy, setRedeemBusy] = useState(false)
  const [redeemErr, setRedeemErr] = useState<string | null>(null)
  const [redeemTx, setRedeemTx] = useState<string | null>(null)

  const [showWalletPicker, setShowWalletPicker] = useState(false)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [avatarFailed, setAvatarFailed] = useState(false)

  const wallet = useSolanaWallet()
  const fleetData = useFleetData()

  const handleDetonate = useCallback(
    (ev: ArenaEvent, combo: number) => {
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
      if (!reducedFx) {
        setShakeClass(ev.kind === 'BURN_CRANK' || ev.kind === 'BURN_TO_NAV' || combo >= 3 ? 'shake-heavy' : 'shake-mild')
        setShakeKey((k) => k + 1)
      }
      setOdoTrigger((t) => t + 1)
      const prefix = combo >= 2 ? `${combo}x ` : ''
      canvasRef.current?.detonate(ev.kind, `${prefix}${ev.label}`, ev.detail, combo)
      arenaAudio.playEvent(ev.kind, combo)
    },
    [reducedFx],
  )

  const handleSlotBeat = useCallback(() => {
    canvasRef.current?.pulseSlot()
  }, [])

  const live = useArenaLive({
    onDetonate: handleDetonate,
    onSlotBeat: handleSlotBeat,
  })

  useEffect(() => {
    if (!shakeClass) return
    const t = window.setTimeout(() => setShakeClass(''), 520)
    return () => window.clearTimeout(t)
  }, [shakeClass, shakeKey])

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
    if (actionTab !== 'mint' || mintSubTab !== 'redeem') return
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
  }, [actionTab, mintSubTab, redeemInput, wallet.connected?.address, liveLiquidReserveBucket])

  useEffect(() => {
    const syncFromUrl = () => {
      const next = parsePageTabFromLocation()
      setPageTab(next.tab)
      if (next.scrollToLp) setPendingScrollToLp(true)
    }
    window.addEventListener('popstate', syncFromUrl)
    window.addEventListener('hashchange', syncFromUrl)
    return () => {
      window.removeEventListener('popstate', syncFromUrl)
      window.removeEventListener('hashchange', syncFromUrl)
    }
  }, [])

  useEffect(() => {
    if (!pendingScrollToLp || pageTab !== 'fleet') return
    const timer = window.setTimeout(() => {
      const el = document.getElementById('orca-lp-opps') || document.querySelector('.lp-root')
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' })
      setPendingScrollToLp(false)
    }, 280)
    return () => window.clearTimeout(timer)
  }, [pendingScrollToLp, pageTab])

  const switchPageTab = (next: PageTab, scrollToLp = false) => {
    setPageTab(next)
    if (scrollToLp) setPendingScrollToLp(true)
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href)
      // Normalize /fleet or /lp pathname back to root while preserving clean ?tab= query param
      if (url.pathname.toLowerCase() === '/fleet' || url.pathname.toLowerCase() === '/lp') {
        url.pathname = '/'
      }
      url.hash = ''
      if (next === 'fleet') url.searchParams.set('tab', scrollToLp ? 'lp' : 'fleet')
      else url.searchParams.delete('tab')
      window.history.replaceState({}, '', url.toString())
    }
  }

  const toggleAudio = () => {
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
  const navSol = state?.prices.navSol ?? fleetData.fleet?.summary.navSol ?? 1.2825
  const navGainPct = state?.prices.navGainPct ?? (navSol - 1) * 100
  const solUsd = state?.prices.solUsd ?? 72.15
  const pendingWithheld = state?.backing.pendingWithheldToro ?? 0
  const burnPct = pendingWithheld > 0 ? Math.min(100, Math.max(6, (pendingWithheld / 0.03) * 100)) : 0
  const solAmtNum = Number(solInput)
  const estToroOut = Number.isFinite(solAmtNum) && solAmtNum > 0 && navSol > 0 ? solAmtNum / navSol : 0
  const overdrive = live.combo >= 3 || live.heat >= 70

  const holoSol = (state?.stakes ?? [])
    .filter((s) => s.voter === CHAIN.HOLOSOL_VOTE)
    .reduce((acc, s) => acc + s.sol, 0)
  const coolSol = (state?.stakes ?? [])
    .filter((s) => s.status === 'COOLED_DOWN' || s.status === 'DEACTIVATING')
    .reduce((acc, s) => acc + s.sol, 0)
  const reserveSol = state?.backing.reserveSol ?? 0
  const liquidReserveSol = state?.backing.liquidReserveSol ?? Math.max(0, reserveSol - 0.0073)
  const totalStakeBar = Math.max(1e-4, holoSol + coolSol + reserveSol)

  const vol24hUsd = state?.prices.vol24hUsd ?? 0
  const volBreakdown = state?.prices.vol24hBreakdown
  const volTrackedCount = volBreakdown?.trackedPoolCount ?? 48
  const volSourceRaw = (volBreakdown?.source ?? state?.prices.vol24hSource ?? '').toLowerCase()
  const volSourceLabel =
    volSourceRaw === 'geckoterminal-multi' ||
    volSourceRaw === 'geckoterminal-cached' ||
    volSourceRaw === 'gecko-cached' ||
    volSourceRaw === 'jupiter-pools' ||
    volSourceRaw === 'jupiter-token' ||
    volSourceRaw === 'jupiter-cached' ||
    volSourceRaw === 'jupiter-live'
      ? `${volTrackedCount}-RIG LIVE`
      : volSourceRaw === 'geckoterminal-token' ||
          volSourceRaw === 'live' ||
          volSourceRaw === 'cached' ||
          volSourceRaw.includes('live') ||
          volSourceRaw.includes('cached')
        ? 'LIVE'
        : volSourceRaw === 'stale-retained'
          ? 'SWR LIVE'
          : vol24hUsd > 0
            ? 'LIVE'
            : 'SYNCING'

  const lpWalletProp = {
    address: wallet.connected?.address ?? null,
    connected: Boolean(wallet.connected),
    wallet: wallet.connected?.wallet,
    account: wallet.connected?.account,
    openConnectModal: () => setShowWalletPicker(true),
    signAndBroadcast: wallet.signAndBroadcast,
  }

  return (
    <>
      <DopamineCanvas ref={canvasRef} reducedFx={reducedFx} />
      {flashClass && <div key={flashKey} className={`screen-flash ${flashClass}`} />}

      <div key={shakeKey > 0 ? `s-${shakeKey}` : 's-0'} className={`arena-shell ${shakeClass}`}>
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

            {/* Prominent Top-Level Site Tab Switcher */}
            <nav className="site-nav-switch" aria-label="Primary site sections">
              <button
                type="button"
                className={`site-nav-btn ${pageTab === 'arena' ? 'active' : ''}`}
                onClick={() => switchPageTab('arena')}
              >
                <Flame size={14} />
                ARENA // toroSOL
              </button>
              <button
                type="button"
                className={`site-nav-btn ${pageTab === 'fleet' ? 'active fleet-active' : ''}`}
                onClick={() => switchPageTab('fleet')}
              >
                <Layers size={14} />
                FLEET // 24/7 ARB INDUCTION
                <span className="nav-badge-count">{fleetData.fleet?.summary.totalConfigs ?? 384} CFGs</span>
              </button>
            </nav>

            <div className={`pill ${live.wsStatus === 'LIVE' ? 'pill-live' : 'pill-warn'}`}>
              <span className={`pulse-dot ${live.wsStatus === 'LIVE' ? '' : 'amber'}`} />
              <span>WS {live.wsStatus}</span>
              {live.liveSlot > 0 && <span style={{ opacity: 0.85 }}>#{live.liveSlot.toLocaleString()}</span>}
            </div>

            {state && (
              <div className="pill">
                <Radio size={13} />
                <span>EP {state.epoch.current}</span>
                <span style={{ color: 'var(--muted)' }}>{state.epoch.progressPct.toFixed(1)}%</span>
              </div>
            )}

            {live.combo >= 2 && (
              <div key={`c-${live.combo}`} className="combo-badge">
                <Flame size={14} />
                {live.combo}x {live.combo >= 4 ? 'BULL FRENZY' : 'COMBO'}
              </div>
            )}
          </div>

          <div className="hud-right">
            <button
              type="button"
              className={`hud-btn ${audioOn ? 'active-audio' : ''}`}
              onClick={toggleAudio}
              title="Toggle synthesized Web Audio arena sound FX"
            >
              {audioOn ? <Volume2 size={13} /> : <VolumeX size={13} />}
              {audioOn ? 'SFX ON' : 'SFX OFF'}
            </button>

            <button
              type="button"
              className="hud-btn"
              onClick={() => setReducedFx((r) => !r)}
              title="Switch between full screen-shake and calm FX"
            >
              <Sparkles size={13} />
              {reducedFx ? 'FX CALM' : 'FX MAX'}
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

        <div className="heat-bar-wrap" aria-hidden="true">
          <div className="heat-bar-fill" style={{ width: `${Math.max(4, live.heat)}%` }} />
        </div>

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
          {/* TAB 1: ARENA // toroSOL                                         */}
          {/* =============================================================== */}
          {pageTab === 'arena' ? (
            <>
              <section className="hero-grid">
                {/* Left: NAV Floor Hero + Fixed 24h DEX Volume Tile */}
                <div className={`card card-hero ${overdrive ? 'overdrive' : ''}`}>
                  <div className="eyebrow-row">
                    <div className="eyebrow">
                      <Flame size={14} /> MONOTONIC ON-CHAIN SOL BACKING FLOOR (NAV)
                    </div>
                    <div className="tag-row">
                      <span className="micro-tag green">100% SOL-BACKED</span>
                      <span className="micro-tag crimson">2.00% T22 BURN TAX</span>
                      <span className="micro-tag gold">FREEZE: REVOKED</span>
                      {state?.epoch.needsEpochCrank && (
                        <span className="micro-tag gold">EPOCH {state.epoch.current} CRANK READY</span>
                      )}
                    </div>
                  </div>

                  <div className="nav-stage">
                    <Odometer value={navSol.toFixed(6)} className="odometer-hero" flashTrigger={odoTrigger} />
                    <span className="nav-unit">SOL / toroSOL</span>
                    <span className="gain-chip">+{navGainPct.toFixed(2)}% FLOOR</span>
                  </div>

                  <div className="nav-subline">
                    <span>
                      FLOOR VALUE: <strong>${(navSol * solUsd).toFixed(2)} USD</strong>
                    </span>
                    <span>
                      SOL ORACLE: <strong>${solUsd.toFixed(2)}</strong>
                    </span>
                    <span>
                      WS LIVE EVENTS: <strong>{live.wsHits}</strong>
                    </span>
                    <span>
                      PROGRAM: <strong>SP12tWFx (UNMODIFIED)</strong>
                    </span>
                  </div>

                  <div className="burn-charge-box">
                    <div className="burn-charge-head">
                      <span className="burn-charge-title">
                        <Flame size={13} /> UNHARVESTED T22 BURN CHARGE (AWAITING NEXT SWEEP)
                      </span>
                      <span className="burn-charge-val">
                        {pendingWithheld > 0
                          ? `${pendingWithheld.toFixed(6)} toroSOL (~$${(pendingWithheld * navSol * solUsd).toFixed(2)})`
                          : '0.000000 toroSOL (FRESHLY SWEPT & BURNED)'}
                      </span>
                    </div>
                    <div className="bar-track">
                      <div className="bar-fill-burn" style={{ width: `${burnPct}%` }} />
                    </div>
                  </div>

                  {/* 4-Tile KPI Strip with FIXED Deterministic 24h DEX Volume */}
                  <div className="kpi-strip">
                    <div className="kpi-tile">
                      <div className="kpi-label">Stake Pool TVL</div>
                      <div className="kpi-val">{(state?.backing.tvlSol ?? 0).toFixed(3)} SOL</div>
                      <div className="kpi-sub">${(state?.backing.tvlUsd ?? 0).toFixed(2)} backed</div>
                    </div>

                    <div className="kpi-tile">
                      <div className="kpi-label">Mint Supply</div>
                      <div className="kpi-val">{(state?.backing.mintSupply ?? 0).toFixed(4)}</div>
                      <div className="kpi-sub">Book {(state?.backing.poolTokenSupply ?? 0).toFixed(4)}</div>
                    </div>

                    <div className="kpi-tile">
                      <div className="kpi-label">Active Holders</div>
                      <div className="kpi-val">{state?.backing.holderCount ?? 0}</div>
                      <div className="kpi-sub">{state?.backing.historicalAccounts ?? 0} total ATAs</div>
                    </div>

                    <div
                      className="kpi-tile vol-verified"
                      title={
                        volBreakdown
                          ? `24h DEX Volume (${volBreakdown.source}, age ${volBreakdown.cachedAgeSec}s). SOL/toroSOL: $${volBreakdown.solToroUsd.toFixed(2)} | USDC/toroSOL: $${volBreakdown.usdcToroUsd.toFixed(2)}. Never falls back to 10-tx window ($${(volBreakdown.recentWindowUsd ?? 0).toFixed(2)}).`
                          : 'Deterministic 24h Orca CLMM DEX Volume'
                      }
                    >
                      <div className="kpi-label">
                        <span>24h DEX Volume</span>
                        <span className="pos" style={{ fontSize: 9, fontWeight: 800 }}>
                          {volSourceLabel}
                        </span>
                      </div>
                      <div className="kpi-val pos">{vol24hUsd > 0 ? formatUsd(vol24hUsd) : '--'}</div>
                      <div className="kpi-sub">
                        {volBreakdown && vol24hUsd > 0 ? (
                          <>
                            {volTrackedCount}-Rig CLMM · SOL {formatUsd(volBreakdown.solToroUsd + (volBreakdown.tier0Usd ?? 0) + (volBreakdown.tier2Usd ?? 0), 0)} · USD {formatUsd(volBreakdown.usdcToroUsd + (volBreakdown.tier3bUsd ?? 0), 0)}
                            {(volBreakdown.tier4aUsd ?? 0) + (volBreakdown.tier4bUsd ?? 0) + (volBreakdown.tier4cUsd ?? 0) > 0
                              ? ` · LST ${formatUsd((volBreakdown.tier4aUsd ?? 0) + (volBreakdown.tier4bUsd ?? 0) + (volBreakdown.tier4cUsd ?? 0), 0)}`
                              : ''}
                          </>
                        ) : (
                          `${volTrackedCount}-Rig Orca CLMM (locked)`
                        )}
                      </div>
                    </div>
                  </div>

                  {/* 3-Cell Arb Strip */}
                  <div className="arb-strip">
                    <div className="arb-cell">
                      <div className="arb-name">Sanctum Direct Mint</div>
                      <div className="arb-price">{navSol.toFixed(4)} SOL</div>
                      <div className="arb-spread pos">0.00% deposit fee (NAV)</div>
                    </div>

                    <div className="arb-cell">
                      <div className="arb-name">Orca SOL / toroSOL</div>
                      <div className="arb-price">{(state?.pools.solToro.spotSolPerToro ?? navSol).toFixed(4)} SOL</div>
                      <div className={`arb-spread ${(state?.pools.solToro.spreadVsNavPct ?? 0) >= 0 ? 'gold' : 'pos'}`}>
                        {(state?.pools.solToro.spreadVsNavPct ?? 0) >= 0 ? '+' : ''}
                        {(state?.pools.solToro.spreadVsNavPct ?? 0).toFixed(2)}% vs NAV{' '}
                        {state?.pools.solToro.active ? '' : '(LP RESTOCKING)'}
                      </div>
                    </div>

                    <div className="arb-cell">
                      <div className="arb-name">Orca USDC / toroSOL</div>
                      <div className="arb-price">
                        ${(state?.pools.usdcToro.spotUsdPerToro ?? navSol * solUsd).toFixed(2)}
                      </div>
                      <div className={`arb-spread ${(state?.pools.usdcToro.spreadVsNavPct ?? 0) >= 0 ? 'gold' : 'pos'}`}>
                        {(state?.pools.usdcToro.spreadVsNavPct ?? 0) >= 0 ? '+' : ''}
                        {(state?.pools.usdcToro.spreadVsNavPct ?? 0).toFixed(2)}% vs NAV{' '}
                        {state?.pools.usdcToro.active ? '' : '(L=0 · LP OPEN)'}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Right: 3-Tab Action Card (MINT AT 0% NAV | BURN TO NAV | SWAP & POOLS) */}
                <div className={`card action-card ${overdrive ? 'overdrive' : ''}`}>
                  <div className="tab-bar">
                    <button
                      type="button"
                      className={`tab-btn ${actionTab === 'mint' ? 'active' : ''}`}
                      onClick={() => setActionTab('mint')}
                    >
                      <Zap size={13} /> MINT / REDEEM
                    </button>
                    <button
                      type="button"
                      className={`tab-btn burn-tab ${actionTab === 'burn' ? 'active' : ''}`}
                      onClick={() => setActionTab('burn')}
                    >
                      <Flame size={13} /> BURN TO NAV
                    </button>
                    <button
                      type="button"
                      className={`tab-btn ${actionTab === 'swap' ? 'active' : ''}`}
                      onClick={() => setActionTab('swap')}
                    >
                      <Waves size={13} /> SWAP &amp; POOLS
                    </button>
                  </div>

                  {actionTab === 'mint' && (
                    <>
                      <div className="mint-redeem-switch" role="tablist" aria-label="Mint or Instant Redeem mode">
                        <button
                          type="button"
                          role="tab"
                          aria-selected={mintSubTab === 'mint'}
                          className={`mr-btn ${mintSubTab === 'mint' ? 'active' : ''}`}
                          onClick={() => setMintSubTab('mint')}
                        >
                          <Zap size={12} /> MINT (0% FEE)
                        </button>
                        <button
                          type="button"
                          role="tab"
                          aria-selected={mintSubTab === 'redeem'}
                          className={`mr-btn mr-redeem ${mintSubTab === 'redeem' ? 'active' : ''}`}
                          onClick={() => setMintSubTab('redeem')}
                        >
                          <ArrowRightLeft size={12} /> INSTANT REDEEM
                        </button>
                      </div>

                      {mintSubTab === 'mint' ? (
                        <>
                          <div className="input-box">
                            <div className="input-top">
                              <span>DEPOSIT SOL DIRECT TO STAKE POOL</span>
                              <span>FEE: 0.00%</span>
                            </div>
                            <div className="amount-row">
                              <input
                                className="amount-input"
                                type="number"
                                min="0.001"
                                step="0.1"
                                value={solInput}
                                onChange={(e) => setSolInput(e.target.value)}
                                aria-label="SOL amount to deposit"
                              />
                              <span className="token-pill">SOL</span>
                            </div>
                            <div className="preset-row">
                              {['0.1', '0.5', '1.0', '5.0'].map((p) => (
                                <button key={p} type="button" className="preset-btn" onClick={() => setSolInput(p)}>
                                  {p} SOL
                                </button>
                              ))}
                            </div>
                          </div>

                          <div className="quote-box">
                            <div className="quote-row">
                              <span style={{ color: 'var(--muted)' }}>EST. MINT OUTPUT</span>
                              <strong className="pos">{estToroOut.toFixed(6)} toroSOL</strong>
                            </div>
                            <div className="quote-row">
                              <span style={{ color: 'var(--muted)' }}>RATE (NAV FLOOR)</span>
                              <span>1 toroSOL = {navSol.toFixed(6)} SOL</span>
                            </div>
                            <div className="quote-row">
                              <span style={{ color: 'var(--muted)' }}>MINT TAX / SLIPPAGE</span>
                              <span className="pos">0% (Mint skips T22 transfer fee)</span>
                            </div>
                          </div>

                          {state?.epoch.needsEpochCrank && (
                            <div className="sim-box bad">
                              Epoch {state.epoch.current} crank pending on StakePool (book at Epoch{' '}
                              {state.epoch.poolLastUpdateEpoch}). Simulate first to confirm live readiness.
                            </div>
                          )}

                          {mintPrep && (
                            <div className={`sim-box ${mintPrep.simulation.ok ? 'ok' : 'bad'}`}>
                              <div style={{ fontWeight: 700, marginBottom: 4 }}>
                                {mintPrep.simulation.ok
                                  ? `SIMULATION PASSED (${mintPrep.simulation.unitsConsumed.toLocaleString()} CU)`
                                  : `SIMULATION FAILED: ${JSON.stringify(mintPrep.simulation.err)}`}
                              </div>
                              <div>
                                Deposit {mintPrep.solAmount} SOL -&gt; ~{mintPrep.estimatedToroOut.toFixed(6)} toroSOL to
                                ATA {shortAddr(mintPrep.userAta, 5)}
                              </div>
                            </div>
                          )}

                          {mintErr && <div className="sim-box bad">{mintErr}</div>}

                          {mintTx && (
                            <div className="sim-box ok">
                              Minted!{' '}
                              <a
                                href={`https://solscan.io/tx/${mintTx}`}
                                target="_blank"
                                rel="noreferrer"
                                style={{ color: 'var(--emerald)' }}
                              >
                                View TX {shortAddr(mintTx, 6)} on Solscan
                              </a>
                            </div>
                          )}

                          {mintPrep && mintPrep.simulation.ok ? (
                            <button
                              type="button"
                              className="cta-primary"
                              disabled={mintBusy}
                              onClick={() => void executeMint()}
                            >
                              <Zap size={17} />
                              {mintBusy
                                ? 'AWAITING WALLET SIGNATURE...'
                                : `SIGN & MINT ${mintPrep.estimatedToroOut.toFixed(4)} toroSOL`}
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="cta-primary"
                              disabled={mintBusy}
                              onClick={() => void simulateMint()}
                            >
                              <ShieldCheck size={17} />
                              {mintBusy
                                ? 'SIMULATING ON MAINNET...'
                                : wallet.connected
                                  ? 'SIMULATE DIRECT MINT AT NAV'
                                  : 'CONNECT WALLET TO MINT AT 0% NAV'}
                            </button>
                          )}
                        </>
                      ) : (
                        <>
                          <div className="input-box">
                            <div className="input-top">
                              <span>INSTANT EXIT toroSOL -&gt; SOL</span>
                              <span>
                                {wallet.connected && wallet.toroBalance !== null
                                  ? `BAL: ${wallet.toroBalance.toFixed(4)} toro`
                                  : '1-TX · 1-SIGNER'}
                              </span>
                            </div>
                            <div className="amount-row">
                              <input
                                className="amount-input"
                                type="number"
                                min="0.001"
                                step="0.05"
                                value={redeemInput}
                                onChange={(e) => setRedeemInput(e.target.value)}
                                aria-label="toroSOL amount to redeem"
                              />
                              <span className="token-pill">toroSOL</span>
                            </div>
                            <div className="preset-row">
                              {['0.05', '0.15', '1.10'].map((p) => (
                                <button
                                  key={p}
                                  type="button"
                                  className={`preset-btn ${redeemInput === p ? 'active' : ''}`}
                                  onClick={() => setRedeemInput(p)}
                                >
                                  {p} toro
                                </button>
                              ))}
                              <button
                                type="button"
                                className="preset-btn"
                                onClick={() => {
                                  if (wallet.connected && wallet.toroBalance && wallet.toroBalance > 0) {
                                    setRedeemInput(wallet.toroBalance.toFixed(6).replace(/0+$/, '').replace(/\.$/, ''))
                                  } else {
                                    setRedeemInput('2.50')
                                  }
                                }}
                              >
                                {wallet.connected && wallet.toroBalance && wallet.toroBalance > 0 ? 'MAX' : '2.50 toro'}
                              </button>
                            </div>
                          </div>

                          <div className="redeem-route-row">
                            {redeemQuote ? (
                              <span
                                className={`redeem-route-pill ${
                                  redeemQuote.route === 'sanctum_reserve_atomic'
                                    ? 'sanctum'
                                    : redeemQuote.route === 'orca_jup_instant' ||
                                        redeemQuote.route === 'sanctum_bridge_atomic'
                                      ? 'midsize'
                                      : 'reserve'
                                }`}
                              >
                                {redeemQuote.routeLabel ||
                                  (redeemQuote.route === 'sanctum_reserve_atomic'
                                    ? `SANCTUM RESERVE ${Math.floor(redeemQuote.sanctumReserveSol / 1000)}k+ SOL (1-TX ATOMIC)`
                                    : redeemQuote.route === 'orca_jup_instant'
                                      ? 'ROUTE C · ORCA/JUP INSTANT (MID-SIZE)'
                                      : redeemQuote.route === 'sanctum_bridge_atomic'
                                        ? 'ROUTE C · SANCTUM 1-TX BRIDGE (MID-SIZE)'
                                        : 'RESERVE STAKE (INSTANT)')}
                              </span>
                            ) : (
                              <span className="redeem-route-pill reserve">
                                {redeemQuoteLoading ? 'ROUTING LIVE EXIT...' : '3-WAY AUTO ROUTER (1-TX)'}
                              </span>
                            )}
                            <span className="redeem-signer-tag">1 SIGNATURE</span>
                          </div>

                          <div className="quote-box">
                            <div className="quote-row">
                              <span style={{ color: 'var(--muted)' }}>EST. SOL OUTPUT</span>
                              <strong className="pos">
                                {redeemQuote
                                  ? `${redeemQuote.estSolOut.toFixed(6)} SOL (~$${redeemQuote.estUsdOut.toFixed(2)})`
                                  : redeemQuoteLoading
                                    ? 'Quoting...'
                                    : `${Math.max(0, (Number(redeemInput) || 0) * navSol * 0.995).toFixed(6)} SOL`}
                              </strong>
                            </div>
                            <div className="quote-row">
                              <span style={{ color: 'var(--muted)' }}>ALL-IN EXIT FEE</span>
                              <span>
                                {redeemQuote ? (
                                  redeemQuote.route === 'orca_jup_instant' ? (
                                    redeemQuote.feeBreakdown.totalFeeBps < 0 ? (
                                      <strong className="pos">
                                        +{Math.abs(redeemQuote.feeBreakdown.totalFeeBps).toFixed(1)} bps BONUS vs NAV
                                      </strong>
                                    ) : (
                                      `${redeemQuote.feeBreakdown.totalFeeBps.toFixed(1)} bps vs NAV (Orca/Jup)`
                                    )
                                  ) : (
                                    `${redeemQuote.feeBreakdown.totalFeeBps.toFixed(1)} bps (${redeemQuote.feeBreakdown.stakePoolFeeBps.toFixed(0)}bp pool${
                                      redeemQuote.feeBreakdown.sanctumUnstakeFeeBps > 0
                                        ? ` + ${redeemQuote.feeBreakdown.sanctumUnstakeFeeBps.toFixed(1)}bp Sanctum`
                                        : ''
                                    })`
                                  )
                                ) : (
                                  '50.0 bps (0.50% pool)'
                                )}
                              </span>
                            </div>
                            {redeemQuote?.route === 'sanctum_bridge_atomic' &&
                              redeemQuote.bridgeTopUpSol !== undefined && (
                                <div className="quote-row">
                                  <span style={{ color: 'var(--muted)' }}>ATOMIC BRIDGE TOP-UP</span>
                                  <span style={{ color: 'var(--gold)' }}>
                                    {redeemQuote.bridgeTopUpSol.toFixed(3)} SOL (returned in same tx)
                                  </span>
                                </div>
                              )}
                            <div className="quote-row">
                              <span style={{ color: 'var(--muted)' }}>INSTANT EXIT CAP</span>
                              <span className="cyan">
                                {redeemQuote
                                  ? `${redeemQuote.instantExitCapSol.toFixed(2)} SOL (Reserve ${redeemQuote.availableReserveSol.toFixed(3)} · Sanctum ${Math.floor(redeemQuote.sanctumReserveSol / 1000)}k+)`
                                  : `Reserve ${liquidReserveSol.toFixed(3)} SOL + Sanctum 620k+ SOL`}
                              </span>
                            </div>
                          </div>

                          {redeemQuote?.bridgeNeedsSolBalance ? (
                            <div className="sim-box bad">
                              Orca DEX depth is momentarily refilling; 1-tx Sanctum Atomic Bridge needs{' '}
                              {redeemQuote.bridgeNeedsSolBalance.toFixed(3)} SOL temporary wallet balance (returned in
                              same tx).
                            </div>
                          ) : null}

                          {redeemQuoteErr && <div className="sim-box bad">{redeemQuoteErr}</div>}
                          {redeemErr && <div className="sim-box bad">{redeemErr}</div>}

                          {redeemTx && (
                            <div className="sim-box ok">
                              Redeemed!{' '}
                              <a
                                href={`https://solscan.io/tx/${redeemTx}`}
                                target="_blank"
                                rel="noreferrer"
                                style={{ color: 'var(--emerald)' }}
                              >
                                View TX {shortAddr(redeemTx, 6)} on Solscan
                              </a>
                            </div>
                          )}

                          <button
                            type="button"
                            className="cta-primary cta-redeem"
                            disabled={
                              redeemBusy ||
                              redeemQuoteLoading ||
                              Boolean(redeemQuoteErr) ||
                              Boolean(wallet.connected && redeemQuote?.bridgeNeedsSolBalance)
                            }
                            onClick={() => void executeRedeem()}
                          >
                            <ArrowRightLeft size={17} />
                            {redeemBusy
                              ? 'PREPARING & AWAITING SIGNATURE...'
                              : wallet.connected
                                ? `REDEEM -> ${redeemQuote ? redeemQuote.estSolOut.toFixed(4) : ((Number(redeemInput) || 0) * navSol * 0.995).toFixed(4)} SOL`
                                : 'CONNECT WALLET TO REDEEM -> SOL'}
                          </button>
                        </>
                      )}

                      <div className="cta-secondary-grid">
                        <a className="cta-sec" href={LINKS.JUPITER} target="_blank" rel="noreferrer">
                          JUPITER <ExternalLink size={13} />
                        </a>
                        <button type="button" className="cta-sec" onClick={() => copyText('mint-cta', CHAIN.TORO_MINT)}>
                          {copiedKey === 'mint-cta' ? <Check size={13} className="pos" /> : <Copy size={13} />}
                          {copiedKey === 'mint-cta' ? 'MINT COPIED' : 'COPY MINT'}
                        </button>
                      </div>
                    </>
                  )}

                  {actionTab === 'burn' && (
                    <BurnToNavPanel
                      wallet={wallet}
                      state={state}
                      onOpenWalletPicker={() => setShowWalletPicker(true)}
                      onBurnConfirmed={({ signature, burnToro, navBefore, navAfter, deltaPct, actor }) => {
                        live.injectLocalEvent({
                          id: signature,
                          signature,
                          blockTime: Math.floor(Date.now() / 1000),
                          slot: live.liveSlot,
                          kind: 'BURN_TO_NAV',
                          label: 'BURN TO NAV FLOOR ↑',
                          detail: `Burned ${burnToro.toFixed(4)} toroSOL · NAV ${navBefore.toFixed(6)} → ${navAfter.toFixed(6)} (+${deltaPct.toFixed(3)}%)`,
                          toroDelta: -burnToro,
                          solDelta: 0,
                          actor,
                          err: false,
                        })
                        void live.refresh()
                        void wallet.refreshBalances()
                      }}
                    />
                  )}

                  {actionTab === 'swap' && (
                    <>
                      <div className="pool-card-mini">
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <strong>ORCA SOL / toroSOL (ts=8, 0.30%)</strong>
                          <span className={`micro-tag ${state?.pools.solToro.active ? 'green' : 'gold'}`}>
                            {state?.pools.solToro.active ? 'CLMM ACTIVE' : 'L = 0 RESTOCKING'}
                          </span>
                        </div>
                        <div style={{ color: 'var(--muted)' }}>
                          Vaults:{' '}
                          <strong style={{ color: '#fff' }}>{(state?.pools.solToro.vaultSol ?? 0).toFixed(4)} SOL</strong>{' '}
                          /{' '}
                          <strong style={{ color: '#fff' }}>
                            {(state?.pools.solToro.vaultToro ?? 0).toFixed(4)} toroSOL
                          </strong>
                        </div>
                        <div style={{ color: 'var(--muted)' }}>
                          Spot:{' '}
                          <strong className="gold">{(state?.pools.solToro.spotSolPerToro ?? 0).toFixed(4)} SOL</strong>{' '}
                          (Tick {state?.pools.solToro.tickCurrent ?? 0}) · <span className="pos">Virtually IL-Free</span>
                        </div>
                      </div>

                      <div className="pool-card-mini">
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <strong>ORCA USDC / toroSOL (ts=64, 0.30%)</strong>
                          <span className={`micro-tag ${state?.pools.usdcToro.active ? 'green' : 'crimson'}`}>
                            {state?.pools.usdcToro.active ? 'CLMM ACTIVE' : 'L = 0 · 100% LP SHARE OPEN'}
                          </span>
                        </div>
                        <div style={{ color: 'var(--muted)' }}>
                          Vaults:{' '}
                          <strong style={{ color: '#fff' }}>${(state?.pools.usdcToro.vaultUsdc ?? 0).toFixed(2)} USDC</strong>{' '}
                          /{' '}
                          <strong style={{ color: '#fff' }}>
                            {(state?.pools.usdcToro.vaultToro ?? 0).toFixed(4)} toroSOL
                          </strong>
                        </div>
                        <div style={{ color: 'var(--muted)' }}>
                          Spot: <strong className="gold">${(state?.pools.usdcToro.spotUsdPerToro ?? 0).toFixed(2)}</strong>{' '}
                          (Tick {state?.pools.usdcToro.tickCurrent ?? 0})
                        </div>
                      </div>

                      <button
                        type="button"
                        className="cta-primary"
                        onClick={() => switchPageTab('fleet', true)}
                      >
                        <Layers size={16} /> LP VIRTUALLY IL-FREE (75% FEES) → FLEET TAB
                      </button>

                      <a className="cta-primary cta-crimson" href={LINKS.JUPITER} target="_blank" rel="noreferrer">
                        TRADE toroSOL ON JUPITER <ExternalLink size={17} />
                      </a>

                      <div className="cta-secondary-grid">
                        <a className="cta-sec" href={LINKS.ORCA_APP} target="_blank" rel="noreferrer">
                          ORCA WHIRLPOOL <ExternalLink size={13} />
                        </a>
                        <a className="cta-sec" href={LINKS.ORCA_SOL_GECKO} target="_blank" rel="noreferrer">
                          GECKOTERMINAL <ExternalLink size={13} />
                        </a>
                      </div>

                      <button type="button" className="cta-sec" onClick={() => copyText('mint-swap', CHAIN.TORO_MINT)}>
                        {copiedKey === 'mint-swap' ? <Check size={13} className="pos" /> : <Copy size={13} />}
                        {copiedKey === 'mint-swap' ? 'COPIED MINT ADDRESS' : `MINT: ${CHAIN.TORO_MINT}`}
                      </button>
                    </>
                  )}
                </div>
              </section>

              {/* Since-First-Mint Yield Strip (Simple APR vs Compounding APY) */}
              <YieldStrip state={state} navSol={navSol} solUsd={solUsd} />

              {/* Live Mainnet Firehose */}
              <section className="card section-gap">
                <div className="sec-head">
                  <div className="sec-title">
                    <Activity size={18} style={{ color: 'var(--crimson)' }} />
                    LIVE MAINNET FIREHOSE (SANCTUM + MINT + ORCA WEBSOCKETS)
                  </div>
                  <div className="pill pill-live">
                    <span className="pulse-dot" />
                    <span>100% REAL ON-CHAIN</span>
                    {live.wsHits > 0 && <span>| {live.wsHits} LIVE HITS</span>}
                  </div>
                </div>

                <div className="tape-list">
                  {live.events.length === 0 ? (
                    <div style={{ fontFamily: 'var(--font-mono)', fontSize: 12.5, color: 'var(--muted)', padding: 14 }}>
                      Hydrating live mainnet signatures from StakePool, Token-2022 Mint, and Orca Whirlpools...
                    </div>
                  ) : (
                    live.events.map((ev) => (
                      <div key={ev.id || ev.signature} className={`tape-row ${ev.isNew ? 'fresh' : ''}`}>
                        <div>
                          <span className={`ev-badge ev-${ev.kind}`}>{ev.label}</span>
                        </div>
                        <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {ev.detail}
                          {ev.err && <span style={{ color: '#ff6b81', marginLeft: 8 }}>(reverted)</span>}
                        </div>
                        <div className="tape-hide-sm" style={{ color: 'var(--muted)' }}>
                          {ev.actor ? shortAddr(ev.actor, 4) : 'mainnet'}
                        </div>
                        <div style={{ color: 'var(--muted)', textAlign: 'right' }}>{timeAgo(ev.blockTime)}</div>
                        <div style={{ textAlign: 'right' }}>
                          <a
                            href={`https://solscan.io/tx/${ev.signature}`}
                            target="_blank"
                            rel="noreferrer"
                            style={{ color: 'var(--gold)' }}
                            title="Inspect transaction on Solscan"
                          >
                            <ExternalLink size={15} />
                          </a>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </section>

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
            </>
          ) : (
            /* =============================================================== */
            /* TAB 2: FLEET // 24/7 ARB INDUCTION + BROWSER-WALLET ORCA LPs    */
            /* =============================================================== */
            <FleetArbTab
              fleet={fleetData.fleet}
              state={state}
              loading={fleetData.loading}
              error={fleetData.error}
              onRefresh={() => void fleetData.refresh()}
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
              <span>toroSOL // Unmodified Sanctum SP12tWFx + Token-2022 2% Burn Floor + 384-Config Arb-Induction Fleet</span>
              <span style={{ color: 'var(--text)' }}>
                if you like real novel tekk:{' '}
                <a href={LINKS.AICHAT} target="_blank" rel="noreferrer" style={{ color: 'var(--gold)', textDecoration: 'underline' }}>
                  aichat.fyi
                </a>{' '}
                and/or{' '}
                <a href={LINKS.AGAVE} target="_blank" rel="noreferrer" style={{ color: 'var(--cyan)', textDecoration: 'underline' }}>
                  github.com/staccdotsol/agave
                </a>
              </span>
            </div>
            <div style={{ display: 'flex', gap: 14 }}>
              <a href={LINKS.GITHUB} target="_blank" rel="noreferrer">GitHub</a>
              <a href={LINKS.SOLSCAN_MINT} target="_blank" rel="noreferrer">Solscan</a>
              <a href={LINKS.JUPITER} target="_blank" rel="noreferrer">Jupiter</a>
              <a href={LINKS.ORCA_SOL_GECKO} target="_blank" rel="noreferrer">GeckoTerminal</a>
            </div>
          </footer>
        </main>
      </div>
    </>
  )
}
