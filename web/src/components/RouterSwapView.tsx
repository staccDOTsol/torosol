import { RoundTripRisk } from './RoundTripRisk'
import { derive, show, feePct, needsNewLook } from '../lib/nullable'
import { useEffect, useMemo, useState } from 'react'
import {
  ArrowDownUp,
  ArrowRight,
  ChevronDown,
  ExternalLink,
  Flame,
  Maximize2,
  ShieldCheck,
  Wallet,
  X,
  Zap,
} from 'lucide-react'
import { CHAIN, LINKS, formatUsd, shortAddr } from '../lib/constants'
import {
  buildRouterTokenCatalog,
  computeLocalRouteQuote,
  resolveFallbackTokenOption,
  type RouterTokenOption,
} from '../lib/protocolTx'
import { isLikelyPubkey } from '../lib/router'
import { TokenSelector } from './TokenSelector'
import type {
  ArenaState,
  LaunchedAssetItem,
  PrepareMintResponse,
  PrepareRedeemResponse,
} from '../lib/types'

export interface RouterSwapViewProps {
  variant?: 'page' | 'embedded' | 'modal'
  inMint?: string
  outMint?: string
  amount?: string
  defaultInMint?: string
  defaultOutMint?: string
  defaultAmount?: string
  refWallet?: string | null
  state: ArenaState | null
  assets: LaunchedAssetItem[]
  walletConnected: boolean
  walletAddress: string | null
  walletSolBalance: number | null
  walletToroBalance: number | null
  onOpenConnectWallet: () => void
  onSignAndBroadcast: (base64Tx: string) => Promise<string>
  onSyncQuery?: (patch: { inMint?: string; outMint?: string; amount?: string; ref?: string | null }) => void
  onSelectTokenChart: (mint: string) => void
  onRefreshAfterTx: () => void
  onClose?: () => void
  onOpenFullRouter?: (inMint: string, outMint: string, amount: string) => void
  hideOpenChartButton?: boolean
}

interface LiveRouteQuoteResponse {
  ok?: boolean
  readOnly?: boolean
  programClosed?: boolean
  reason?: string
  error?: string
  txVersion?: 'v0' | 'v1' | 'legacy'
  txBytes?: number
  maxTxBytes?: number
  unsignedTxBase64?: string
  txBase64?: string
  simulation?: {
    ok: boolean
    err: unknown
    unitsConsumed?: number
    logs?: string[]
  }
  quote?: {
    inMint: string
    outMint: string
    inSymbol?: string
    outSymbol?: string
    amountIn: number
    inUsdValue: number | null
    grossOut: number
    netOutPostT22: number
    netOutUsd: number | null
    minOut: number
    t22FeeBps: number
    routerFeeBps: number
    estToroSolBurned: number
    effectiveRate: number
    pr694FloorRatio: number
    routeKind: string
    routeLabel: string
    routeProgram: string
    routeHops?: Array<{ label: string; detail: string }>
  }
}

const PINNED_STAKEPOOL_PROGRAMS = [
  { label: 'Sanctum Single (Live)', id: CHAIN.SANCTUM_SINGLE_PROGRAM },
  { label: 'Orca Whirlpools (Live)', id: CHAIN.ORCA_PROGRAM },
  { label: 'SPL StakePool', id: CHAIN.SPL_STAKE_POOL_PROGRAM },
  { label: 'Sanctum Multi', id: CHAIN.SANCTUM_MULTI_PROGRAM },
  { label: '62c8kgj1 Monolith (Closed)', id: CHAIN.TORO_PROTOCOL_PROGRAM },
]

export function RouterSwapView({
  variant = 'page',
  inMint: controlledInMint,
  outMint: controlledOutMint,
  amount: controlledAmount,
  defaultInMint,
  defaultOutMint,
  defaultAmount,
  refWallet = null,
  state,
  assets,
  walletConnected,
  walletAddress,
  walletSolBalance,
  walletToroBalance,
  onOpenConnectWallet,
  onSignAndBroadcast,
  onSyncQuery,
  onSelectTokenChart,
  onRefreshAfterTx,
  onClose,
  onOpenFullRouter,
  hideOpenChartButton = false,
}: RouterSwapViewProps) {
  const isControlled = Boolean(onSyncQuery && controlledInMint !== undefined && controlledOutMint !== undefined)
  const [localInMint, setLocalInMint] = useState<string>(defaultInMint || controlledInMint || CHAIN.WSOL_MINT)
  const [localOutMint, setLocalOutMint] = useState<string>(defaultOutMint || controlledOutMint || CHAIN.TORO_MINT)
  const [localAmount, setLocalAmount] = useState<string>(defaultAmount || controlledAmount || '0.05')

  useEffect(() => {
    if (isControlled) return
    if (defaultInMint) setLocalInMint(defaultInMint)
    if (defaultOutMint) setLocalOutMint(defaultOutMint)
    if (defaultAmount !== undefined) setLocalAmount(defaultAmount)
    setTxErr(null)
    setTxSig(null)
  }, [isControlled, defaultInMint, defaultOutMint, defaultAmount])

  const inMint = isControlled ? (controlledInMint || CHAIN.WSOL_MINT) : localInMint
  const outMint = isControlled ? (controlledOutMint || CHAIN.TORO_MINT) : localOutMint
  const amount = isControlled ? (controlledAmount ?? '0.05') : localAmount

  const applyQueryPatch = (patch: { inMint?: string; outMint?: string; amount?: string; ref?: string | null }) => {
    if (isControlled && onSyncQuery) {
      onSyncQuery(patch)
      return
    }
    if (patch.inMint !== undefined) setLocalInMint(patch.inMint)
    if (patch.outMint !== undefined) setLocalOutMint(patch.outMint)
    if (patch.amount !== undefined) setLocalAmount(patch.amount)
  }

  const [customIn, setCustomIn] = useState('')
  const [customOut, setCustomOut] = useState('')
  const [busy, setBusy] = useState(false)
  const [txSig, setTxSig] = useState<string | null>(null)
  const [txErr, setTxErr] = useState<string | null>(null)
  const [liveRouteQuote, setLiveRouteQuote] = useState<LiveRouteQuoteResponse | null>(null)
  const [quoteLoading, setQuoteLoading] = useState(false)
  const [routeDetailsOpen, setRouteDetailsOpen] = useState(false)
  const [walletBalances, setWalletBalances] = useState<Record<string, number>>({})
  const [balanceTick, setBalanceTick] = useState(0)

  const navSol = state?.prices.navSol ?? null
  const solUsd = state?.prices.solUsd ?? null
  const t22Bps = state?.backing.transferFeeBps ?? null

  const tokenCatalog: RouterTokenOption[] = useMemo(
    () => buildRouterTokenCatalog({ assets, navSol, solUsd, t22Bps }),
    [assets, navSol, solUsd, t22Bps],
  )

  const inTok = useMemo(() => resolveFallbackTokenOption(inMint, tokenCatalog), [inMint, tokenCatalog])
  const outTok = useMemo(() => resolveFallbackTokenOption(outMint, tokenCatalog), [outMint, tokenCatalog])
  const parsedAmt = Math.max(0, Number(amount) || 0)
  const isDirectMintToro = inMint === CHAIN.WSOL_MINT && outMint === CHAIN.TORO_MINT
  const isDirectRedeemToro = inMint === CHAIN.TORO_MINT && outMint === CHAIN.WSOL_MINT
  const protocolClosed = state?.protocol?.programClosed ?? true
  const routerNeedsClosedProtocol = !isDirectMintToro && !isDirectRedeemToro && protocolClosed

  // Optional 1-click helper chip when output is a Shield Wrap whose direct underlying differs from current Pay token
  const outUnderlyingOpt = useMemo(() => {
    if (!outTok.isWrap || !outTok.underlyingMint || outTok.underlyingMint === inMint) return null
    return tokenCatalog.find((t) => t.mint === outTok.underlyingMint) ?? null
  }, [outTok, inMint, tokenCatalog])

  // Fetch ALL live token balances for ANY connected wallet via /api/portfolio (SPL + Token-2022 + native SOL)
  useEffect(() => {
    if (!walletAddress) {
      setWalletBalances({})
      return
    }
    const ctrl = new AbortController()
    fetch(`/api/portfolio?wallet=${encodeURIComponent(walletAddress)}`, {
      signal: ctrl.signal,
      cache: 'no-store',
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: any) => {
        if (!j || ctrl.signal.aborted) return
        const next: Record<string, number> = {}
        if (Number.isFinite(j?.summary?.nativeSol)) {
          next[CHAIN.WSOL_MINT] = Number(j.summary.nativeSol)
        }
        for (const h of j?.holdings ?? []) {
          if (typeof h?.mint === 'string' && Number.isFinite(h?.balance)) {
            next[h.mint] = Number(h.balance)
          }
        }
        setWalletBalances(next)
      })
      .catch(() => {})
    return () => ctrl.abort()
  }, [walletAddress, balanceTick])

  // Merge live portfolio balances with top-bar live SOL & toroSOL balances for TokenSelector display
  const mergedBalances = useMemo(() => {
    const next: Record<string, number> = { ...walletBalances }
    if (walletSolBalance !== null) next[CHAIN.WSOL_MINT] = walletSolBalance
    if (walletToroBalance !== null) next[CHAIN.TORO_MINT] = walletToroBalance
    return next
  }, [walletBalances, walletSolBalance, walletToroBalance])

  // Resolve live wallet balance for the currently selected PAY token
  const selectedInBalance: number | null = useMemo(() => {
    if (!walletAddress) return null
    if (inMint === CHAIN.WSOL_MINT) {
      if (walletSolBalance !== null) return walletSolBalance
      if (walletBalances[CHAIN.WSOL_MINT] !== undefined) return walletBalances[CHAIN.WSOL_MINT]!
      return null
    }
    if (inMint === CHAIN.TORO_MINT) {
      if (walletToroBalance !== null) return walletToroBalance
      if (walletBalances[CHAIN.TORO_MINT] !== undefined) return walletBalances[CHAIN.TORO_MINT]!
      return null
    }
    return walletBalances[inMint] ?? 0
  }, [walletAddress, inMint, walletSolBalance, walletToroBalance, walletBalances])

  // Debounced live on-chain quote from /api/prepare-route (real CLMM + StakePool + 62c8kgj1 WrapVault math!)
  useEffect(() => {
    setTxErr(null)
    if (parsedAmt <= 0 || inMint === outMint) {
      setLiveRouteQuote(null)
      setQuoteLoading(false)
      return
    }
    const ctrl = new AbortController()
    setQuoteLoading(true)
    let timeoutId: number | null = null
    const timer = window.setTimeout(async () => {
      timeoutId = window.setTimeout(() => ctrl.abort(), 4000)
      try {
        const res = await fetch('/api/prepare-route', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ctrl.signal,
          body: JSON.stringify({
            ...(walletAddress ? { payer: walletAddress } : {}),
            inMint,
            outMint,
            amount: parsedAmt,
            slippageBps: 150,
            quoteOnly: true,
          }),
        })
        if (res.ok) {
          const json = (await res.json()) as LiveRouteQuoteResponse
          if (!ctrl.signal.aborted) {
            if (json?.ok && json.quote && !json.readOnly) {
              setLiveRouteQuote(json)
            } else {
              setLiveRouteQuote(null)
            }
          }
        } else if (!ctrl.signal.aborted) {
          setLiveRouteQuote(null)
        }
      } catch {
        if (!ctrl.signal.aborted) setLiveRouteQuote(null)
      } finally {
        if (timeoutId !== null) window.clearTimeout(timeoutId)
        setQuoteLoading(false)
      }
    }, 220)
    return () => {
      window.clearTimeout(timer)
      if (timeoutId !== null) window.clearTimeout(timeoutId)
      ctrl.abort()
    }
  }, [inMint, outMint, parsedAmt, walletAddress])

  // Local USD-normalized fallback quote (renders instantaneously on frame 0 before live RPC returns)
  const localQuote = useMemo(
    () =>
      computeLocalRouteQuote({
        inTok,
        outTok,
        amountIn: parsedAmt,
        catalog: tokenCatalog,
        navSol,
        solUsd,
      }),
    [inTok, outTok, parsedAmt, tokenCatalog, navSol, solUsd],
  )

  // Prefer live on-chain quote whenever it matches current inMint/outMint
  const liveMatch =
    liveRouteQuote?.quote &&
    liveRouteQuote.quote.inMint === inMint &&
    liveRouteQuote.quote.outMint === outMint
      ? liveRouteQuote.quote
      : null

  const displayInSym = liveMatch?.inSymbol || inTok.symbol
  const displayOutSym = liveMatch?.outSymbol || outTok.symbol
  const displayOutUnitUsd =
    liveMatch && liveMatch.netOutPostT22 > 0
      ? derive([liveMatch.netOutUsd], (u) => u / liveMatch.netOutPostT22)
      : outTok.usdPrice
  const displayInUsd = liveMatch ? liveMatch.inUsdValue : localQuote.inUsdValue
  const displayNetOut = liveMatch ? liveMatch.netOutPostT22 : localQuote.netReceived
  const displayNetOutUsd = liveMatch ? liveMatch.netOutUsd : localQuote.netReceivedUsd
  const displayT22Bps = liveMatch ? liveMatch.t22FeeBps : localQuote.effectiveT22Bps
  const displayRouterFeeBps = liveMatch ? liveMatch.routerFeeBps : localQuote.poolFeeBps
  const displayBurntToro = liveMatch ? liveMatch.estToroSolBurned : localQuote.burntToroSink
  const displayRouteLabel = liveMatch ? liveMatch.routeLabel : localQuote.routeLabel
  const displayRouteProgram = liveMatch
    ? liveMatch.routeProgram
    : isDirectMintToro || isDirectRedeemToro
      ? CHAIN.SANCTUM_SINGLE_PROGRAM
      : CHAIN.TORO_PROTOCOL_PROGRAM
  const routeTargetsClosed62c8 =
    routerNeedsClosedProtocol || (protocolClosed && displayRouteProgram === CHAIN.TORO_PROTOCOL_PROGRAM)
  const displayHops =
    liveMatch?.routeHops && liveMatch.routeHops.length >= 2
      ? liveMatch.routeHops
      : localQuote.hops

  const applyBalanceFraction = (frac: number) => {
    if (selectedInBalance === null || selectedInBalance <= 0) return
    const reserve = inMint === CHAIN.WSOL_MINT ? 0.015 : 0
    const usable = Math.max(0, selectedInBalance - reserve) * frac
    applyQueryPatch({ amount: usable > 0 ? usable.toFixed(4).replace(/\.?0+$/, '') : '0' })
  }

  const handleExecute = async () => {
    setTxErr(null)
    setTxSig(null)
    if (routeTargetsClosed62c8) {
      setTxErr('62c8kgj1 monolith is closed on mainnet (read-only). Direct SOL <-> toroSOL mint/redeem remains live.')
      return
    }
    if (!walletConnected || !walletAddress) {
      onOpenConnectWallet()
      return
    }
    if (!Number.isFinite(parsedAmt) || parsedAmt <= 0) {
      setTxErr('Enter an amount above 0.')
      return
    }
    if (inMint === outMint) {
      setTxErr('Select two different tokens to swap.')
      return
    }
    setBusy(true)
    try {
      if (isDirectMintToro) {
        const res = await fetch('/api/prepare-mint', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ payer: walletAddress, solAmount: parsedAmt, referrer: refWallet || undefined }),
        })
        const prep = (await res.json()) as PrepareMintResponse & { error?: string }
        if (!res.ok) throw new Error(prep.error || 'Mint prepare failed')
        const sig = await onSignAndBroadcast(prep.unsignedTxBase64)
        setTxSig(sig)
        setBalanceTick((t) => t + 1)
        onRefreshAfterTx()
        return
      }
      if (isDirectRedeemToro) {
        const res = await fetch('/api/prepare-burn', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: 'redeem', payer: walletAddress, toroAmount: parsedAmt }),
        })
        const prep = (await res.json()) as PrepareRedeemResponse & { error?: string }
        if (!res.ok) throw new Error(prep.error || 'Redeem prepare failed')
        const b64 = prep.unsignedTxBase64 || prep.txBase64
        if (!b64) throw new Error('Redeem route returned empty transaction payload')
        const sig = await onSignAndBroadcast(b64)
        setTxSig(sig)
        setBalanceTick((t) => t + 1)
        onRefreshAfterTx()
        return
      }

      // Execute directly on-chain via our live 62c8kgj1MYxCsXqVkxBuTcdKZaBu5rwvkrH1uRpLAiHm router!
      // NEVER redirects to jup.ag!
      const res = await fetch('/api/prepare-route', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          payer: walletAddress,
          inMint,
          outMint,
          amount: parsedAmt,
          slippageBps: 150,
          ref: refWallet || undefined,
          quoteOnly: false,
        }),
      })
      const json = (await res.json()) as LiveRouteQuoteResponse
      if (!res.ok) {
        throw new Error(json?.error || `On-chain route preparation failed (HTTP ${res.status})`)
      }
      if (json.quote) setLiveRouteQuote(json)
      if (json.simulation && !json.simulation.ok) {
        const errStr = typeof json.simulation.err === 'string' ? json.simulation.err : JSON.stringify(json.simulation.err)
        const isInsufficient = errStr.includes('"Custom":1') || errStr.toLowerCase().includes('insufficient')
        throw new Error(
          isInsufficient
            ? `Insufficient ${displayInSym} or SOL rent balance for this swap (${errStr}).`
            : `Pre-flight simulation failed: ${errStr}`,
        )
      }
      if (needsNewLook(displayNetOut, json.quote?.netOutPostT22, 150)) {
        throw new Error(json.quote ? `The price or fee changed. You now receive ${json.quote.netOutPostT22.toFixed(6)} ${displayOutSym}. Check it and swap again.` : 'No live quote, so nothing was sent for signing. Try again shortly.')
      }
      const b64 = json.unsignedTxBase64 || json.txBase64
      if (!b64) {
        throw new Error('Route builder returned no executable transaction payload.')
      }
      const sig = await onSignAndBroadcast(b64)
      setTxSig(sig)
      setBalanceTick((t) => t + 1)
      onRefreshAfterTx()
    } catch (e: any) {
      setTxErr(e?.message || 'Swap failed')
    } finally {
      setBusy(false)
    }
  }

  const isEmbedded = variant === 'embedded'
  const isModal = variant === 'modal'

  const inner = (
    <>
      <div className="d4-create-head">
        <div style={{ minWidth: 0, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {isEmbedded ? (
            <div className="d4-dock-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span>Buy {displayOutSym}</span>
            </div>
          ) : (
            <h1 className="d4-title" style={isModal ? { fontSize: 18 } : undefined}>
              Swap
            </h1>
          )}
          {routeTargetsClosed62c8 && (
            <span
              data-testid="monolith-closed-badge"
              style={{
                fontSize: 10.5,
                fontWeight: 700,
                padding: '2px 7px',
                borderRadius: 999,
                border: '1px solid rgba(245,196,81,0.45)',
                color: 'var(--gold)',
                background: 'rgba(245,196,81,0.1)',
                whiteSpace: 'nowrap',
              }}
            >
              62c8kgj1 CLOSED · READ-ONLY
            </span>
          )}
        </div>
        {(onOpenFullRouter && (isEmbedded || isModal)) || (isModal && onClose) ? (
          <div className="d4-pill-pair" style={{ gap: 6, flexShrink: 0 }}>
            {onOpenFullRouter && (isEmbedded || isModal) && (
              <button
                type="button"
                className="copy-mini"
                onClick={() => onOpenFullRouter(inMint, outMint, amount)}
                title="Open full Swap page"
                aria-label="Open full Swap page"
              >
                <Maximize2 size={12} />
              </button>
            )}
            {isModal && onClose && (
              <button
                type="button"
                className="d4-swap-modal-close"
                onClick={onClose}
                aria-label="Close swap modal"
              >
                <X size={16} />
              </button>
            )}
          </div>
        ) : null}
      </div>

      {/* PAY BOX */}
      <div className="v2-swap-box">
        <div className="v2-swap-box-top">
          <span>Pay</span>
          <span className="mono muted">
            {selectedInBalance !== null
              ? `Bal: ${selectedInBalance.toFixed(3)} ${displayInSym}`
              : formatUsd(displayInUsd)}
          </span>
        </div>
        <div className="v2-swap-input-row">
          <TokenSelector
            options={tokenCatalog}
            selectedMint={inMint}
            selectedOption={inTok}
            otherMint={outMint}
            title="Select Pay Token"
            ariaLabel="Pay token"
            testId="swap-pay-token-trigger"
            walletConnected={walletConnected}
            walletBalances={mergedBalances}
            allowCustomMint
            onSelect={(mint) => {
              if (mint === outMint) {
                applyQueryPatch({ inMint: outMint, outMint: inMint })
              } else {
                applyQueryPatch({ inMint: mint })
              }
            }}
          />
          <input
            type="number"
            min="0"
            step="0.05"
            value={amount}
            onChange={(e) => applyQueryPatch({ amount: e.target.value })}
            className="v2-swap-amount"
            placeholder="0.0"
            aria-label="Pay amount"
          />
        </div>
        <div className="d4-chip-row">
          {(selectedInBalance !== null && selectedInBalance > 0
            ? inTok.kind === 'STABLE' || inTok.isWrap
              ? ['5', '25']
              : ['0.1', '1']
            : inTok.kind === 'STABLE' || inTok.isWrap
              ? ['5', '25', '100']
              : ['0.1', '0.5', '1']
          ).map((v) => (
            <button key={v} type="button" className="copy-mini" onClick={() => applyQueryPatch({ amount: v })}>
              {v}
            </button>
          ))}
          {selectedInBalance !== null && selectedInBalance > 0 && (
            <button type="button" className="copy-mini" onClick={() => applyBalanceFraction(1)}>
              MAX
            </button>
          )}
          {outUnderlyingOpt && (
            <button
              type="button"
              className="copy-mini"
              onClick={() =>
                applyQueryPatch({
                  inMint: outUnderlyingOpt.mint,
                  amount: outUnderlyingOpt.kind === 'STABLE' || outUnderlyingOpt.isWrap ? '5' : '0.1',
                })
              }
              title={`Wrap directly from ${outUnderlyingOpt.symbol}`}
            >
              Use {outUnderlyingOpt.symbol}
            </button>
          )}
        </div>
      </div>

      {/* FLIP */}
      <div className="v2-swap-flip-wrap">
        <button
          type="button"
          className="v2-flip-btn"
          onClick={() => applyQueryPatch({ inMint: outMint, outMint: inMint })}
          aria-label="Flip tokens"
        >
          <ArrowDownUp size={15} />
        </button>
      </div>

      {/* GET BOX */}
      <div className="v2-swap-box out">
        <div className="v2-swap-box-top">
          <span>Receive</span>
          <span className="mono pos">
            {quoteLoading && !displayNetOutUsd ? 'Quoting...' : formatUsd(displayNetOutUsd)}
          </span>
        </div>
        <div className="v2-swap-input-row">
          <TokenSelector
            options={tokenCatalog}
            selectedMint={outMint}
            selectedOption={outTok}
            otherMint={inMint}
            title="Select Receive Token"
            ariaLabel="Receive token"
            testId="swap-receive-token-trigger"
            walletConnected={walletConnected}
            walletBalances={mergedBalances}
            allowCustomMint
            onSelect={(mint) => {
              if (mint === inMint) {
                applyQueryPatch({ inMint: outMint, outMint: inMint })
              } else {
                applyQueryPatch({ outMint: mint })
              }
            }}
          />
          <div className="v2-swap-out-readout">
            {show(displayNetOut, (n) => n.toFixed(4))}
          </div>
        </div>
      </div>

      {/* CLEAN 1-LINE RATE READOUT */}
      {parsedAmt > 0 && displayNetOut !== null && displayNetOut > 0 && (
        <div className="d4-rate-strip mono">
          <span>
            1 {displayInSym} = <strong>{(displayNetOut / parsedAmt).toFixed(4)}</strong> {displayOutSym}
          </span>
          <span className="muted">
            {isDirectMintToro
              ? '0% fee'
              : isDirectRedeemToro
                ? 'Floor exit'
                : `${feePct(displayT22Bps)} burn fee`}
          </span>
        </div>
      )}

      <RoundTripRisk mint={outMint} baseMint={inMint} amount={parsedAmt} baseSymbol={displayInSym} disabledReason={routeTargetsClosed62c8 ? 'Route is closed or read-only' : undefined} />

      {/* ONE PRIMARY IN-WALLET CTA */}
      <button
        type="button"
        className="cta-primary"
        disabled={busy || routeTargetsClosed62c8}
        onClick={() => void handleExecute()}
        style={routeTargetsClosed62c8 ? { opacity: 0.55 } : undefined}
      >
        {walletConnected ? <Zap size={16} /> : <Wallet size={16} />}
        {routeTargetsClosed62c8
          ? '62c8kgj1 Closed · Read-Only'
          : busy
            ? 'Confirming...'
            : !walletConnected
              ? 'Connect to Swap'
              : isDirectMintToro
                ? displayNetOut === null ? 'Buy toroSOL' : `Buy ${displayNetOut.toFixed(4)} toroSOL`
                : isDirectRedeemToro
                  ? displayNetOut === null ? 'Sell toroSOL' : `Sell for ${displayNetOut.toFixed(4)} SOL`
                  : `Swap ${parsedAmt || 0} ${displayInSym} -> ${displayOutSym}`}
      </button>

      {txErr && <div className="sim-box bad">{txErr}</div>}
      {txSig && (
        <div className="sim-box ok">
          Confirmed!{' '}
          <a href={`https://solscan.io/tx/${txSig}`} target="_blank" rel="noreferrer" style={{ color: 'var(--emerald)' }}>
            {shortAddr(txSig, 6)} <ExternalLink size={11} />
          </a>
        </div>
      )}

      {/* COLLAPSED DETAILS DRAWER */}
      <div className="d4-drawer">
        <button
          type="button"
          className="d4-drawer-sum"
          aria-expanded={routeDetailsOpen}
          onClick={() => setRouteDetailsOpen((v) => !v)}
        >
          <span>Details</span>
          <ChevronDown size={15} />
        </button>
        {routeDetailsOpen && (
          <div className="d4-drawer-body">
            <div className="d4-hop-diagram" aria-label="Swap route" style={{ flexWrap: 'wrap', rowGap: 6 }}>
              {displayHops.map((hop, idx) => (
                <div key={`${hop.label}-${idx}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  {idx > 0 && <ArrowRight size={12} style={{ color: 'var(--gold)' }} />}
                  <div
                    className={`d4-hop-pill ${
                      idx === displayHops.length - 1 ? 'out' : idx > 0 ? 'hub' : ''
                    }`}
                    title={hop.detail}
                  >
                    {idx > 0 && idx < displayHops.length - 1 && <Flame size={12} />}
                    <span>{hop.label}</span>
                  </div>
                </div>
              ))}
            </div>
            <div className="v2-kv-list">
              <div><span>Route</span><strong>{displayRouteLabel}</strong></div>
              <div><span>Pool Fee</span><strong>{(displayRouterFeeBps / 100).toFixed(2)}%</strong></div>
              <div><span>Transfer Burn Fee</span><strong>{feePct(displayT22Bps)}</strong></div>
              <div>
                <span>Unit Price</span>
                <strong className="gold">
                  1 {displayOutSym} = {formatUsd(displayOutUnitUsd, 4)}
                </strong>
              </div>
              <div>
                <span>Est. Burn</span>
                <strong className="gold">{displayBurntToro === null ? '—' : displayBurntToro > 0 ? `+${displayBurntToro.toFixed(5)} toroSOL` : '0%'}</strong>
              </div>
              <div>
                <span>Program</span>
                <a
                  href={`https://solscan.io/account/${displayRouteProgram}`}
                  target="_blank"
                  rel="noreferrer"
                  className="pos"
                  style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                >
                  {shortAddr(displayRouteProgram, 5)} <ExternalLink size={10} />
                </a>
              </div>
              <div>
                <span>Formal Proofs</span>
                <span style={{ display: 'inline-flex', gap: 8 }}>
                  <a
                    href={LINKS.LEAN_PROTOCOL}
                    target="_blank"
                    rel="noreferrer"
                    className="pos"
                    style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: 3 }}
                  >
                    Lean 4 / lean-svm <ExternalLink size={10} />
                  </a>
                  <a
                    href={LINKS.LEAN_TOROSOL}
                    target="_blank"
                    rel="noreferrer"
                    className="gold"
                    style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: 3 }}
                  >
                    Keeper Math <ExternalLink size={10} />
                  </a>
                </span>
              </div>
            </div>

            <div className="d4-custom-pair">
              <div className="v2-custom-row">
                <input
                  type="text"
                  placeholder="Custom Input Mint..."
                  value={customIn}
                  onChange={(e) => setCustomIn(e.target.value)}
                  className="v2-input"
                />
                <button
                  type="button"
                  className="copy-mini"
                  onClick={() => {
                    if (isLikelyPubkey(customIn)) applyQueryPatch({ inMint: customIn.trim() })
                  }}
                >
                  Set In
                </button>
              </div>
              <div className="v2-custom-row">
                <input
                  type="text"
                  placeholder="Custom Output Mint..."
                  value={customOut}
                  onChange={(e) => setCustomOut(e.target.value)}
                  className="v2-input"
                />
                <button
                  type="button"
                  className="copy-mini"
                  onClick={() => {
                    if (isLikelyPubkey(customOut)) applyQueryPatch({ outMint: customOut.trim() })
                  }}
                >
                  Set Out
                </button>
              </div>
            </div>

            <div className="v2-pinned-list">
              <div className="v2-pinned-hdr">
                <ShieldCheck size={13} style={{ color: 'var(--emerald)' }} />
                VERIFIED ON-CHAIN PROGRAMS
              </div>
              {PINNED_STAKEPOOL_PROGRAMS.map((p) => (
                <div key={p.id} className="v2-pinned-row">
                  <span>{p.label}</span>
                  <a href={`https://solscan.io/account/${p.id}`} target="_blank" rel="noreferrer" className="mono">
                    {shortAddr(p.id, 5)} <ExternalLink size={10} />
                  </a>
                </div>
              ))}
            </div>

            {!hideOpenChartButton && (
              <button
                type="button"
                className="cta-sec"
                onClick={() => {
                  onClose?.()
                  onSelectTokenChart(outMint)
                }}
              >
                Open {displayOutSym} Chart
              </button>
            )}
          </div>
        )}
      </div>
    </>
  )

  if (isEmbedded) {
    return (
      <div className="v2-dock-panel d4-swap-embedded" data-testid="inline-token-swap">
        {inner}
      </div>
    )
  }

  if (isModal) {
    return (
      <div className="card d4-swap-card d4-swap-modal-card" data-testid="swap-modal-card">
        {inner}
      </div>
    )
  }

  return (
    <section className="d4-router-center" aria-label="toroSOL Permissionless Swap Router">
      <div className="card d4-swap-card">{inner}</div>
    </section>
  )
}
