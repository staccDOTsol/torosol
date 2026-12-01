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
import { calcPr694WrapPreview, calcT22CeilingFee } from '../lib/protocolMath'
import { buildAbsoluteShareUrl, isLikelyPubkey } from '../lib/router'
import { estimateV1AtomicPacket } from '../lib/txv1'
import type {
  ArenaState,
  LaunchedAssetItem,
  PrepareMintResponse,
  PrepareRedeemResponse,
} from '../lib/types'

interface TokenOption {
  mint: string
  symbol: string
  kind: 'NATIVE' | 'TOROSOL' | 'LST' | 'STABLE' | 'WRAPPED' | 'CUSTOM'
  t22FeeBps: number
  solPerToken: number
  isWrap?: boolean
}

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

const PINNED_STAKEPOOL_PROGRAMS = [
  { label: 'SPL StakePool', id: CHAIN.SPL_STAKE_POOL_PROGRAM },
  { label: 'Sanctum Single', id: CHAIN.SANCTUM_SINGLE_PROGRAM },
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
  const [liveRedeemQuote, setLiveRedeemQuote] = useState<PrepareRedeemResponse | null>(null)
  const [quoteLoading, setQuoteLoading] = useState(false)
  const [routeDetailsOpen, setRouteDetailsOpen] = useState(false)

  const navSol = state?.prices.navSol ?? 2.12
  const solUsd = state?.prices.solUsd ?? 71.5
  const t22Bps = state?.backing.transferFeeBps ?? 200

  const tokenCatalog: TokenOption[] = useMemo(() => {
    const base: TokenOption[] = [
      { mint: CHAIN.WSOL_MINT, symbol: 'SOL', kind: 'NATIVE', t22FeeBps: 0, solPerToken: 1 },
      { mint: CHAIN.TORO_MINT, symbol: 'toroSOL', kind: 'TOROSOL', t22FeeBps: t22Bps, solPerToken: navSol },
      { mint: CHAIN.JITOSOL_MINT, symbol: 'JitoSOL', kind: 'LST', t22FeeBps: 0, solPerToken: 1.24 },
      { mint: CHAIN.MSOL_MINT, symbol: 'mSOL', kind: 'LST', t22FeeBps: 0, solPerToken: 1.33 },
      { mint: CHAIN.INF_MINT, symbol: 'INF', kind: 'LST', t22FeeBps: 0, solPerToken: 1.38 },
      { mint: CHAIN.BSOL_MINT, symbol: 'bSOL', kind: 'LST', t22FeeBps: 0, solPerToken: 1.21 },
      { mint: CHAIN.JUPSOL_MINT, symbol: 'JupSOL', kind: 'LST', t22FeeBps: 0, solPerToken: 1.15 },
      { mint: CHAIN.HSOL_MINT, symbol: 'hSOL', kind: 'LST', t22FeeBps: 0, solPerToken: 1.13 },
      { mint: CHAIN.USDC_MINT, symbol: 'USDC', kind: 'STABLE', t22FeeBps: 0, solPerToken: solUsd > 0 ? 1 / solUsd : 0.014 },
      { mint: CHAIN.USDT_MINT, symbol: 'USDT', kind: 'STABLE', t22FeeBps: 0, solPerToken: solUsd > 0 ? 1 / solUsd : 0.014 },
    ]
    const seen = new Set(base.map((t) => t.mint))
    for (const a of assets) {
      if (seen.has(a.mint)) continue
      seen.add(a.mint)
      base.push({
        mint: a.mint,
        symbol: a.symbol,
        kind: a.kind === 'WRAPPED_SPL_T22' ? 'WRAPPED' : 'LST',
        t22FeeBps: a.currentFeeBps,
        solPerToken: a.navFloorSol || a.spotPriceSol || 1,
        isWrap: a.kind === 'WRAPPED_SPL_T22',
      })
    }
    return base
  }, [assets, navSol, solUsd, t22Bps])

  const resolveToken = (mint: string): TokenOption =>
    tokenCatalog.find((t) => t.mint === mint) ?? {
      mint,
      symbol: shortAddr(mint, 4),
      kind: 'CUSTOM',
      t22FeeBps: 0,
      solPerToken: 1,
    }

  const inTok = resolveToken(inMint)
  const outTok = resolveToken(outMint)
  const parsedAmt = Math.max(0, Number(amount) || 0)
  const isDirectMintToro = inMint === CHAIN.WSOL_MINT && outMint === CHAIN.TORO_MINT
  const isDirectRedeemToro = inMint === CHAIN.TORO_MINT && outMint === CHAIN.WSOL_MINT

  useEffect(() => {
    if (!isDirectRedeemToro || parsedAmt <= 0) {
      setLiveRedeemQuote(null)
      setQuoteLoading(false)
      return
    }
    const ctrl = new AbortController()
    setQuoteLoading(true)
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch('/api/prepare-burn', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ctrl.signal,
          body: JSON.stringify({
            mode: 'redeem',
            ...(walletAddress ? { payer: walletAddress } : {}),
            toroAmount: parsedAmt,
            quoteOnly: true,
          }),
        })
        if (res.ok) setLiveRedeemQuote((await res.json()) as PrepareRedeemResponse)
      } catch {} finally {
        if (!ctrl.signal.aborted) setQuoteLoading(false)
      }
    }, 240)
    return () => {
      window.clearTimeout(timer)
      ctrl.abort()
    }
  }, [isDirectRedeemToro, parsedAmt, walletAddress])

  const routeQuote = useMemo(() => {
    const inSolValue = parsedAmt * inTok.solPerToken
    const routerFeeBps = isDirectMintToro ? 0 : isDirectRedeemToro ? 50 : 10
    let grossOut = outTok.solPerToken > 0 ? inSolValue / outTok.solPerToken : 0
    if (isDirectRedeemToro && liveRedeemQuote) grossOut = liveRedeemQuote.estSolOut
    const routerFeeSol = (inSolValue * routerFeeBps) / 10_000
    const burntToroSink = navSol > 0 ? (routerFeeSol * 0.85) / navSol : 0
    const afterRouterOut =
      isDirectRedeemToro && liveRedeemQuote
        ? liveRedeemQuote.estSolOut
        : Math.max(0, grossOut * (1 - routerFeeBps / 10_000))
    const effectiveT22Bps = isDirectMintToro ? 0 : Math.max(inTok.t22FeeBps, outTok.t22FeeBps)
    const t22Calc =
      isDirectRedeemToro && liveRedeemQuote
        ? { fee: 0, net: liveRedeemQuote.estSolOut }
        : calcT22CeilingFee(afterRouterOut, effectiveT22Bps)
    const pr694 = calcPr694WrapPreview({
      amountIn: parsedAmt,
      escrowBefore: Math.max(100, (state?.backing.tvlSol ?? 20.1) * 10),
      wrappedSupplyBefore: Math.max(100, ((state?.backing.tvlSol ?? 20.1) * 10) / Math.max(1, navSol)),
      underlyingT22Bps: inTok.t22FeeBps,
      wrapReferralBps: refWallet ? 20 : 0,
    })
    const v1Est = estimateV1AtomicPacket({ instructions: 5, uniqueAccounts: 18, avgDataBytes: 24 })
    return {
      inUsdValue: inSolValue * solUsd,
      burntToroSink,
      effectiveT22Bps,
      netReceived: t22Calc.net,
      netReceivedUsd: t22Calc.net * outTok.solPerToken * solUsd,
      pr694Ratio: pr694.ratioBefore,
      v1Est,
      pr4Tag: isDirectMintToro ? 'tag 34 Mint' : isDirectRedeemToro ? 'tag 35 Redeem' : 'tag 36 Multi-Hop',
    }
  }, [parsedAmt, inTok, outTok, isDirectMintToro, isDirectRedeemToro, liveRedeemQuote, navSol, solUsd, state?.backing.tvlSol, refWallet])

  const copyShare = () => {
    const url = buildAbsoluteShareUrl(
      `/router?in=${encodeURIComponent(inMint)}&out=${encodeURIComponent(outMint)}&amount=${encodeURIComponent(amount || '1.0')}`,
      walletAddress || refWallet || CHAIN.OPERATOR,
    )
    navigator.clipboard?.writeText(url).catch(() => {})
    setCopiedKey('share')
    window.setTimeout(() => setCopiedKey(null), 1400)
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
        setTxSig(await onSignAndBroadcast(prep.unsignedTxBase64))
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
        setTxSig(await onSignAndBroadcast(prep.unsignedTxBase64))
        onRefreshAfterTx()
        return
      }
      const res = await fetch('/api/prepare-route', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payer: walletAddress, inMint, outMint, amount: parsedAmt, ref: refWallet || undefined }),
      })
      if (res.ok) {
        const json = await res.json()
        if (json?.txBase64) {
          setTxSig(await onSignAndBroadcast(json.txBase64))
          onRefreshAfterTx()
          return
        }
      }
      window.open(`https://jup.ag/swap/${inMint}-${outMint}`, '_blank', 'noopener,noreferrer')
    } catch (e: any) {
      setTxErr(e?.message || 'Swap failed')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="d4-router-center" aria-label="Swap Any Token">
      <div className="card d4-swap-card">
        <div className="d4-create-head">
          <div>
            <h1 className="d4-title">Instant Swap</h1>
            <div className="d4-sub">Any LST or token · 1 atomic tx</div>
          </div>
          <button type="button" className="copy-mini" onClick={copyShare}>
            {copiedKey === 'share' ? <Check size={12} className="pos" /> : <Share2 size={12} />}
            {copiedKey === 'share' ? 'Copied' : 'Share'}
          </button>
        </div>

        {/* PAY BOX */}
        <div className="v2-swap-box">
          <div className="v2-swap-box-top">
            <span>PAY</span>
            <span className="mono muted">
              {inMint === CHAIN.WSOL_MINT && walletSolBalance !== null
                ? `${walletSolBalance.toFixed(3)} SOL`
                : inMint === CHAIN.TORO_MINT && walletToroBalance !== null
                  ? `${walletToroBalance.toFixed(3)} toro`
                  : formatUsd(routeQuote.inUsdValue)}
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
            {['0.1', '0.5', '1.0', '5.0'].map((v) => (
              <button key={v} type="button" className="copy-mini" onClick={() => onSyncQuery({ amount: v })}>
                {v}
              </button>
            ))}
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
              {quoteLoading ? 'Quoting...' : formatUsd(routeQuote.netReceivedUsd)}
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
              {routeQuote.netReceived > 0 ? routeQuote.netReceived.toFixed(4) : '0.0000'}
            </div>
          </div>
        </div>

        {/* LIVE ANIMATED VISUAL HOP-FLOW DIAGRAM */}
        <div className="d4-hop-diagram" aria-label="Visual swap route">
          <div className="d4-hop-pill">{inTok.symbol}</div>
          <div className="d4-flow-connector sm" aria-hidden="true">
            <span className="d4-flow-beam" />
            <ArrowRight size={13} />
          </div>
          <div className="d4-hop-pill hub">
            <Flame size={13} />
            <span>{isDirectMintToro ? '0% Floor' : 'toroSOL Burn'}</span>
          </div>
          <div className="d4-flow-connector sm gold" aria-hidden="true">
            <span className="d4-flow-beam gold" />
            <ArrowRight size={13} />
          </div>
          <div className="d4-hop-pill out">
            {outTok.symbol}
          </div>
        </div>

        {/* ONE GLOWING PRIMARY CTA */}
        <button
          type="button"
          className="cta-primary d4-cta-glow"
          disabled={busy}
          onClick={() => void handleExecute()}
        >
          {walletConnected ? <Zap size={16} /> : <Wallet size={16} />}
          {busy
            ? 'Swapping...'
            : !walletConnected
              ? 'Connect Wallet to Swap'
              : isDirectMintToro
                ? `Mint ${routeQuote.netReceived.toFixed(4)} toroSOL (0% Fee)`
                : isDirectRedeemToro
                  ? `Redeem ${routeQuote.netReceived.toFixed(4)} SOL (1 Tx)`
                  : `Swap to ${outTok.symbol} in 1 Tx`}
        </button>

        {txErr && <div className="sim-box bad">{txErr}</div>}
        {txSig && (
          <div className="sim-box ok d4-confirm-glow">
            Confirmed!{' '}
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
              <div><span>Mode</span><strong>{routeQuote.pr4Tag}</strong></div>
              <div><span>T22 Fee</span><strong>{(routeQuote.effectiveT22Bps / 100).toFixed(2)}%</strong></div>
              <div><span>PR #694 Floor Rate</span><strong className="gold">{routeQuote.pr694Ratio.toFixed(4)}x</strong></div>
              <div><span>toroSOL Burned</span><strong className="gold">{routeQuote.burntToroSink > 0 ? `+${routeQuote.burntToroSink.toFixed(5)}` : '0% Mint'}</strong></div>
              <div><span>Anti-Bot Fee</span><strong className="pos">Humans 0bp</strong></div>
              <div><span>Atomic Wire</span><strong>TxV1 (0x81) ~{routeQuote.v1Est.estBytes} / 4096 B</strong></div>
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
                PINNED STAKEPOOL PROGRAMS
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
