import { useEffect, useMemo, useState } from 'react'
import {
  ArrowDownUp,
  ArrowRight,
  Check,
  ChevronDown,
  ExternalLink,
  Flame,
  Share2,
  ShieldCheck,
  Wallet,
  Zap,
} from 'lucide-react'
import { CHAIN, formatUsd, shortAddr } from '../lib/constants'
import {
  buildRouterTokenCatalog,
  computeLocalRouteQuote,
  resolveFallbackTokenOption,
  type RouterTokenOption,
} from '../lib/protocolTx'
import { buildAbsoluteShareUrl, isLikelyPubkey } from '../lib/router'
import type {
  ArenaState,
  LaunchedAssetItem,
  PrepareMintResponse,
  PrepareRedeemResponse,
} from '../lib/types'

export interface RouterSwapViewProps {
  inMint: string
  outMint: string
  amount: string
  refWallet: string | null
  state: ArenaState | null
  assets: LaunchedAssetItem[]
  walletConnected: boolean
  walletAddress: string | null
  walletSolBalance: number | null
  walletToroBalance: number | null
  onOpenConnectWallet: () => void
  onSignAndBroadcast: (base64Tx: string) => Promise<string>
  onSyncQuery: (patch: { inMint?: string; outMint?: string; amount?: string; ref?: string | null }) => void
  onSelectTokenChart: (mint: string) => void
  onRefreshAfterTx: () => void
}

interface LiveRouteQuoteResponse {
  ok?: boolean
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
    amountIn: number
    inUsdValue: number
    grossOut: number
    netOutPostT22: number
    netOutUsd: number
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
  { label: 'toro-protocol Router', id: CHAIN.TORO_PROTOCOL_PROGRAM },
  { label: 'Sanctum Single', id: CHAIN.SANCTUM_SINGLE_PROGRAM },
  { label: 'SPL StakePool', id: CHAIN.SPL_STAKE_POOL_PROGRAM },
  { label: 'Sanctum Multi', id: CHAIN.SANCTUM_MULTI_PROGRAM },
]

export function RouterSwapView({
  inMint,
  outMint,
  amount,
  refWallet,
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
}: RouterSwapViewProps) {
  const [customIn, setCustomIn] = useState('')
  const [customOut, setCustomOut] = useState('')
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [txSig, setTxSig] = useState<string | null>(null)
  const [txErr, setTxErr] = useState<string | null>(null)
  const [liveRouteQuote, setLiveRouteQuote] = useState<LiveRouteQuoteResponse | null>(null)
  const [quoteLoading, setQuoteLoading] = useState(false)
  const [routeDetailsOpen, setRouteDetailsOpen] = useState(false)
  const [walletBalances, setWalletBalances] = useState<Record<string, number>>({})
  const [balanceTick, setBalanceTick] = useState(0)

  const navSol = state?.prices.navSol ?? 2.17
  const solUsd = state?.prices.solUsd ?? 73.3
  const t22Bps = state?.backing.transferFeeBps ?? 200

  const tokenCatalog: RouterTokenOption[] = useMemo(
    () => buildRouterTokenCatalog({ assets, navSol, solUsd, t22Bps }),
    [assets, navSol, solUsd, t22Bps],
  )

  const inTok = useMemo(() => resolveFallbackTokenOption(inMint, tokenCatalog), [inMint, tokenCatalog])
  const outTok = useMemo(() => resolveFallbackTokenOption(outMint, tokenCatalog), [outMint, tokenCatalog])
  const parsedAmt = Math.max(0, Number(amount) || 0)
  const isDirectMintToro = inMint === CHAIN.WSOL_MINT && outMint === CHAIN.TORO_MINT
  const isDirectRedeemToro = inMint === CHAIN.TORO_MINT && outMint === CHAIN.WSOL_MINT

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

  // Debounced live on-chain quote from /api/prepare-route (real CLMM + StakePool + toroWtvp WrapVault math!)
  useEffect(() => {
    setTxErr(null)
    if (parsedAmt <= 0 || inMint === outMint) {
      setLiveRouteQuote(null)
      setQuoteLoading(false)
      return
    }
    const ctrl = new AbortController()
    setQuoteLoading(true)
    const timer = window.setTimeout(async () => {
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
          if (!ctrl.signal.aborted && json?.ok && json.quote) {
            setLiveRouteQuote(json)
          }
        } else if (!ctrl.signal.aborted) {
          setLiveRouteQuote(null)
        }
      } catch {
        if (!ctrl.signal.aborted) setLiveRouteQuote(null)
      } finally {
        if (!ctrl.signal.aborted) setQuoteLoading(false)
      }
    }, 240)
    return () => {
      window.clearTimeout(timer)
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

  const displayInUsd = liveMatch ? liveMatch.inUsdValue : localQuote.inUsdValue
  const displayNetOut = liveMatch ? liveMatch.netOutPostT22 : localQuote.netReceived
  const displayNetOutUsd = liveMatch ? liveMatch.netOutUsd : localQuote.netReceivedUsd
  const displayT22Bps = liveMatch ? liveMatch.t22FeeBps : localQuote.effectiveT22Bps
  const displayRouterFeeBps = liveMatch ? liveMatch.routerFeeBps : localQuote.poolFeeBps
  const displayBurntToro = liveMatch ? liveMatch.estToroSolBurned : localQuote.burntToroSink
  const displayRouteLabel = liveMatch ? liveMatch.routeLabel : localQuote.routeLabel
  const displayRouteProgram = liveMatch ? liveMatch.routeProgram : CHAIN.TORO_PROTOCOL_PROGRAM
  const displayHops =
    liveMatch?.routeHops && liveMatch.routeHops.length >= 2
      ? liveMatch.routeHops
      : localQuote.hops

  const copyShare = () => {
    const url = buildAbsoluteShareUrl(
      `/router?in=${encodeURIComponent(inMint)}&out=${encodeURIComponent(outMint)}&amount=${encodeURIComponent(amount || '0.1')}`,
      walletAddress || refWallet || CHAIN.OPERATOR,
    )
    navigator.clipboard?.writeText(url).catch(() => {})
    setCopiedKey('share')
    window.setTimeout(() => setCopiedKey(null), 1400)
  }

  const applyBalanceFraction = (frac: number) => {
    if (selectedInBalance === null || selectedInBalance <= 0) return
    const reserve = inMint === CHAIN.WSOL_MINT ? 0.015 : 0
    const usable = Math.max(0, selectedInBalance - reserve) * frac
    const digits = inTok.decimals <= 6 ? 4 : 4
    onSyncQuery({ amount: usable > 0 ? usable.toFixed(digits).replace(/\.?0+$/, '') : '0' })
  }

  const handleExecute = async () => {
    setTxErr(null)
    setTxSig(null)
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

      // Execute directly on-chain via our live toroWtvp7DNVwSBp3RiYf3g8yydrmRUgmmvfHkwBbqG router!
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
            ? `Insufficient ${inTok.symbol} or SOL rent balance for this swap (${errStr}).`
            : `Pre-flight simulation failed: ${errStr}`,
        )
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

  return (
    <section className="d4-router-center" aria-label="toroWtvp Permissionless Router">
      <div className="card d4-swap-card">
        <div className="d4-create-head">
          <div>
            <h1 className="d4-title">toroWtvp Router</h1>
            <div className="d4-sub">On-chain PR #4 &amp; PR #694 Shield Wrap · 1 atomic in-wallet tx</div>
          </div>
          <button type="button" className="copy-mini" onClick={copyShare}>
            {copiedKey === 'share' ? <Check size={12} className="pos" /> : <Share2 size={12} />}
            {copiedKey === 'share' ? 'Copied' : 'Share'}
          </button>
        </div>

        {/* PAY BOX */}
        <div className="v2-swap-box">
          <div className="v2-swap-box-top">
            <span>PAY · {formatUsd(displayInUsd)}</span>
            <span className="mono muted">
              {selectedInBalance !== null
                ? `Bal: ${selectedInBalance.toFixed(inTok.decimals <= 6 ? 4 : 4)} ${inTok.symbol}`
                : formatUsd(displayInUsd)}
            </span>
          </div>
          <div className="v2-swap-input-row">
            <select
              aria-label="Pay token"
              className="v2-token-select"
              value={tokenCatalog.some((t) => t.mint === inMint) ? inMint : '__custom'}
              onChange={(e) => {
                if (e.target.value !== '__custom') onSyncQuery({ inMint: e.target.value })
              }}
            >
              {tokenCatalog.map((t) => (
                <option key={t.mint} value={t.mint}>{t.symbol}</option>
              ))}
              {!tokenCatalog.some((t) => t.mint === inMint) && <option value="__custom">{inTok.symbol}</option>}
            </select>
            <input
              type="number"
              min="0"
              step="0.05"
              value={amount}
              onChange={(e) => onSyncQuery({ amount: e.target.value })}
              className="v2-swap-amount"
              placeholder="0.0"
            />
          </div>
          <div className="d4-chip-row">
            {(inTok.kind === 'STABLE' || inTok.isWrap ? ['1', '5', '25', '100'] : ['0.05', '0.1', '0.5', '1.0']).map((v) => (
              <button key={v} type="button" className="copy-mini" onClick={() => onSyncQuery({ amount: v })}>
                {v}
              </button>
            ))}
            {selectedInBalance !== null && selectedInBalance > 0 && (
              <>
                <button type="button" className="copy-mini" onClick={() => applyBalanceFraction(0.5)}>
                  50%
                </button>
                <button type="button" className="copy-mini" onClick={() => applyBalanceFraction(1)}>
                  MAX
                </button>
              </>
            )}
          </div>
        </div>

        {/* FLIP */}
        <div className="v2-swap-flip-wrap">
          <button
            type="button"
            className="v2-flip-btn"
            onClick={() => onSyncQuery({ inMint: outMint, outMint: inMint })}
            aria-label="Flip tokens"
          >
            <ArrowDownUp size={15} />
          </button>
        </div>

        {/* GET BOX */}
        <div className="v2-swap-box out">
          <div className="v2-swap-box-top">
            <span>GET (AFTER FEES)</span>
            <span className="mono pos">
              {quoteLoading ? 'Quoting live...' : formatUsd(displayNetOutUsd)}
            </span>
          </div>
          <div className="v2-swap-input-row">
            <select
              aria-label="Receive token"
              className="v2-token-select"
              value={tokenCatalog.some((t) => t.mint === outMint) ? outMint : '__custom'}
              onChange={(e) => {
                if (e.target.value !== '__custom') onSyncQuery({ outMint: e.target.value })
              }}
            >
              {tokenCatalog.map((t) => (
                <option key={t.mint} value={t.mint}>{t.symbol}</option>
              ))}
              {!tokenCatalog.some((t) => t.mint === outMint) && <option value="__custom">{outTok.symbol}</option>}
            </select>
            <div className="v2-swap-out-readout">
              {displayNetOut > 0 ? displayNetOut.toFixed(4) : '0.0000'}
            </div>
          </div>
        </div>

        {/* LIVE ON-CHAIN HOP-FLOW DIAGRAM */}
        <div className="d4-hop-diagram" aria-label="On-chain toroWtvp swap route" style={{ flexWrap: 'wrap', rowGap: 6 }}>
          {displayHops.map((hop, idx) => (
            <div key={`${hop.label}-${idx}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              {idx > 0 && (
                <div className="d4-flow-connector sm gold" aria-hidden="true">
                  <span className="d4-flow-beam gold" />
                  <ArrowRight size={12} />
                </div>
              )}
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

        <div
          className="mono muted"
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 8,
            fontSize: 11,
            flexWrap: 'wrap',
          }}
        >
          <span>{displayRouteLabel}</span>
          <a
            href={`https://solscan.io/account/${displayRouteProgram}`}
            target="_blank"
            rel="noreferrer"
            style={{ color: 'var(--gold)', textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: 4 }}
          >
            {shortAddr(displayRouteProgram, 4)} <ExternalLink size={10} />
          </a>
        </div>

        {/* ONE PRIMARY IN-WALLET CTA (ZERO jup.ag REDIRECTS!) */}
        <button
          type="button"
          className="cta-primary d4-cta-glow"
          disabled={busy}
          onClick={() => void handleExecute()}
        >
          {walletConnected ? <Zap size={16} /> : <Wallet size={16} />}
          {busy
            ? 'Building & Signing In-Wallet...'
            : !walletConnected
              ? 'Connect Wallet to Swap'
              : isDirectMintToro
                ? `Mint ${displayNetOut.toFixed(4)} toroSOL (0% Fee)`
                : isDirectRedeemToro
                  ? `Redeem ${displayNetOut.toFixed(4)} SOL (1 Tx)`
                  : `Swap ${parsedAmt || 0} ${inTok.symbol} -> ${displayNetOut.toFixed(4)} ${outTok.symbol}`}
        </button>

        {txErr && <div className="sim-box bad">{txErr}</div>}
        {txSig && (
          <div className="sim-box ok d4-confirm-glow">
            Confirmed on Solana!{' '}
            <a href={`https://solscan.io/tx/${txSig}`} target="_blank" rel="noreferrer" style={{ color: 'var(--emerald)' }}>
              {shortAddr(txSig, 6)} <ExternalLink size={11} />
            </a>
          </div>
        )}

        {/* COLLAPSED ROUTE DETAILS DRAWER */}
        <div className="d4-drawer">
          <button
            type="button"
            className="d4-drawer-sum"
            aria-expanded={routeDetailsOpen}
            onClick={() => setRouteDetailsOpen((v) => !v)}
          >
            <span>Route Details &amp; Custom Mint</span>
            <ChevronDown size={15} />
          </button>
          {routeDetailsOpen && (
            <div className="d4-drawer-body">
              <div className="v2-kv-list">
                <div><span>Route</span><strong>{displayRouteLabel}</strong></div>
                <div><span>Pool / Router Fee</span><strong>{(displayRouterFeeBps / 100).toFixed(2)}%</strong></div>
                <div><span>T22 Transfer Fee</span><strong>{(displayT22Bps / 100).toFixed(2)}%</strong></div>
                <div>
                  <span>Unit Price</span>
                  <strong className="gold">
                    1 {outTok.symbol} = {formatUsd(outTok.usdPrice, 4)}
                  </strong>
                </div>
                <div>
                  <span>toroSOL Burned</span>
                  <strong className="gold">{displayBurntToro > 0 ? `+${displayBurntToro.toFixed(5)}` : '0% Wrap/Mint'}</strong>
                </div>
                <div>
                  <span>Program</span>
                  <strong className="pos">{shortAddr(displayRouteProgram, 5)}</strong>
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
                      if (isLikelyPubkey(customIn)) onSyncQuery({ inMint: customIn.trim() })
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
                      if (isLikelyPubkey(customOut)) onSyncQuery({ outMint: customOut.trim() })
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

              <button type="button" className="cta-sec" onClick={() => onSelectTokenChart(outMint)}>
                Open {outTok.symbol} Chart
              </button>
            </div>
          )}
        </div>
      </div>
    </section>
  )
}
