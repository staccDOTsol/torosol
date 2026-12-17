import { derive, firstKnown, show, feePct } from '../lib/nullable'
import { useEffect, useMemo, useState } from 'react'
import {
  ArrowRightLeft,
  Check,
  ChevronDown,
  Copy,
  ExternalLink,
  Flame,
  Share2,
  Shield,
  Zap,
} from 'lucide-react'
import { CHAIN, FORMAL_PROOFS, LINKS, formatUsd, timeAgo } from '../lib/constants'
import { AGGRO_PRESETS, calcCrankWaterfall } from '../lib/protocolMath'
import { buildRouterTokenCatalog, resolveFallbackTokenOption } from '../lib/protocolTx'
import { buildAbsoluteShareUrl, buildTokenPath } from '../lib/router'
import { buildCurrentHowShareUrl } from './HowCursorTour'
import { TokenAvatar } from './TokenAvatar'
import { TokenSelector } from './TokenSelector'
import { TradingViewWrapChart } from './TradingViewWrapChart'
import { FloorNavChart } from './FloorNavChart'
import { usePhone } from '../hooks/usePhone'
import type {
  ArenaState,
  CandleBurnMarker,
  CandlesResponse,
  CandleTimeframe,
  LaunchedAssetItem,
  ProtocolEventItem,
  TokenActionKey,
} from '../lib/types'

const TIMEFRAMES: CandleTimeframe[] = ['15m', '1h', '4h', '1d']

export interface TerminalChartViewProps {
  mint: string
  asset: LaunchedAssetItem
  assets: LaunchedAssetItem[]
  tf: CandleTimeframe
  action: TokenActionKey
  refWallet: string | null
  connectedWallet: string | null
  state: ArenaState | null
  candlesRes: CandlesResponse | null
  candlesLoading: boolean
  burnMarkers: CandleBurnMarker[]
  events: ProtocolEventItem[]
  eventsSource: string
  streamStatus: 'SSE LIVE' | 'POLLING'
  totalBurntToroSol: number
  totalBurnsCount: number
  totalToroRigs: number
  odoTrigger?: number
  onChangeTf: (tf: CandleTimeframe) => void
  onChangeAction: (action: TokenActionKey) => void
  onSelectAsset: (mint: string) => void
  onOpenRouter: (inMint: string, outMint: string) => void
  onOpenCreateWrap: (underlyingMint: string) => void
  onRefresh: () => void
  onOpenConnectWallet?: () => void
  onSignAndBroadcast?: (unsignedTxBase64: string) => Promise<string>
  renderMintRedeemSlot: () => React.ReactNode
  renderTokenSwapSlot?: () => React.ReactNode
  renderExtraDetailsSlot?: () => React.ReactNode
}

interface CrosshairReadout {
  close: number
  navFloor: number
  volSol: number
}

function eventColor(kind: string): string {
  if (kind.includes('BURN') || kind.includes('CRANK')) return 'var(--gold)'
  if (kind.includes('MINT') || kind.includes('LAUNCH') || kind.includes('WRAP')) return 'var(--emerald)'
  if (kind.includes('REDEEM') || kind.includes('UNWRAP')) return '#ff7b91'
  return 'var(--cyan)'
}

function humanEventKind(kind: string): string {
  const k = kind.toUpperCase()
  if (k.includes('CRANK') || k.includes('BURN')) return 'Burn'
  if (k.includes('MINT')) return 'Buy'
  if (k.includes('REDEEM')) return 'Sell'
  if (k.includes('UNWRAP')) return 'Unwrap'
  if (k.includes('WRAP')) return 'Wrap'
  if (k.includes('FEE')) return 'Fee'
  if (k.includes('LAUNCH')) return 'Launch'
  if (k.includes('SWAP') || k.includes('ORCA')) return 'Swap'
  return 'Trade'
}

export function TerminalChartView({
  mint,
  asset,
  assets,
  tf,
  action,
  refWallet,
  connectedWallet,
  state,
  candlesRes,
  candlesLoading,
  burnMarkers,
  events,
  totalBurntToroSol,
  onChangeTf,
  onSelectAsset,
  onOpenRouter,
  onOpenCreateWrap,
  onRefresh,
  onOpenConnectWallet,
  onSignAndBroadcast,
  renderMintRedeemSlot,
  renderTokenSwapSlot,
  renderExtraDetailsSlot,
}: TerminalChartViewProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [detailsOpen, setDetailsOpen] = useState(action === 'crank' || action === 'wrap')
  const [cranking, setCranking] = useState(false)
  const [crankMsg, setCrankMsg] = useState<{ ok: boolean; text: string; sig?: string } | null>(null)
  const [creatorFeeDraft, setCreatorFeeDraft] = useState<number | null>(asset.currentFeeBps)
  const [creatorBusy, setCreatorBusy] = useState(false)
  const [creatorMsg, setCreatorMsg] = useState<{ ok: boolean; text: string; sig?: string } | null>(null)
  const [confirmRenounce, setConfirmRenounce] = useState(false)

  useEffect(() => {
    setCreatorFeeDraft(asset.currentFeeBps)
    setConfirmRenounce(false)
    setCreatorMsg(null)
    setCrankMsg(null)
  }, [mint, asset.currentFeeBps])

  useEffect(() => {
    if (action === 'crank' || action === 'wrap') setDetailsOpen(true)
  }, [action])

  const phone = usePhone()
  const isToroSol = mint === CHAIN.TORO_MINT
  const isWrapAsset = asset.kind === 'WRAPPED_SPL_T22'
  const formatFloorMetric = (v: number | null) => show(v, (n) => (isWrapAsset ? `${n.toFixed(4)}x` : `${n.toFixed(4)} SOL`))
  const latestSpot =
    firstKnown(asset.spotPriceSol, isToroSol ? state?.pools.solToro.spotSolPerToro || null : null)
  const latestFloor =
    firstKnown(asset.navFloorSol, isToroSol ? state?.prices.navSol : null)
  const floorGainPct = derive([latestFloor], (n) => (n - 1) * 100)
  const vol24hUsd = firstKnown(asset.vol24hUsd, isToroSol ? state?.prices.vol24hUsd : null)
  const assetElimDisplay = isToroSol ? totalBurntToroSol : asset.totalBurned
  const presetSpec = AGGRO_PRESETS[asset.aggroPreset] ?? AGGRO_PRESETS.MostAggro
  const waterfall = useMemo(
    () =>
      calcCrankWaterfall({
        protocolSinkBps: asset.protocolSinkBps ?? 1000,
        crankTipBps: asset.crankTipBps ?? 150,
        creatorHarvestBps: asset.creatorHarvestBps ?? 0,
        burnShareBps: asset.burnShareBps ?? 6000,
      }),
    [asset.protocolSinkBps, asset.crankTipBps, asset.creatorHarvestBps, asset.burnShareBps],
  )
  const burnSharePctLabel = Math.round((asset.burnShareBps ?? 6000) / 100)
  const lpSharePctLabel = Math.max(0, 100 - burnSharePctLabel)
  const isActiveOnChainCreator = Boolean(
    connectedWallet && asset.onChainCreator && !asset.creatorRenounced && connectedWallet === asset.onChainCreator,
  )
  const liveFeeBps = isToroSol
    ? firstKnown(state?.backing.transferFeeBps, asset.currentFeeBps)
    : firstKnown(asset.currentFeeBps)
  const nextEpochFeeBps = isToroSol
    ? (state?.backing.nextEpochFeeBps ?? asset.nextEpochFeeBps ?? null)
    : (asset.nextEpochFeeBps ?? null)
  const nextFeeEpoch = isToroSol
    ? (state?.backing.nextFeeEpoch ?? asset.nextFeeEpoch ?? null)
    : (asset.nextFeeEpoch ?? null)
  const scheduledFeeEtaHours = isToroSol
    ? (state?.backing.scheduledFeeEtaHours ?? asset.scheduledFeeEtaHours ?? null)
    : (asset.scheduledFeeEtaHours ?? null)
  const pendingLiftPct = asset.pendingLiftPct ?? 0
  const shortPk = (pk: string | null | undefined) =>
    pk ? `${pk.slice(0, 6)}...${pk.slice(-4)}` : 'Revoked (None)'

  const protocolClosed = state?.protocol?.programClosed ?? true

  const handleRunCrank = async () => {
    setCrankMsg(null)
    if (protocolClosed) {
      setCrankMsg({ ok: false, text: '62c8kgj1 monolith is closed on mainnet (read-only).' })
      return
    }
    if (!connectedWallet) {
      onOpenConnectWallet?.()
      return
    }
    if (!onSignAndBroadcast) {
      setCrankMsg({ ok: false, text: 'Wallet signing unavailable' })
      return
    }
    setCranking(true)
    try {
      const res = await fetch('/api/prepare-crank', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payer: connectedWallet, mint, action: 'auto' }),
      })
      const json = (await res.json().catch(() => ({}))) as {
        error?: string
        label?: string
        unsignedTxBase64?: string
        simulation?: { ok: boolean; err: unknown }
      }
      if (!res.ok || !json.unsignedTxBase64) {
        throw new Error(json?.error || `Crank prepare failed (HTTP ${res.status})`)
      }
      if (json.simulation && !json.simulation.ok) {
        throw new Error('No pending fees ready to crank on-chain yet for this token.')
      }
      const sig = await onSignAndBroadcast(json.unsignedTxBase64)
      setCrankMsg({ ok: true, text: `${json.label || '60/40 Crank confirmed'}!`, sig })
      onRefresh()
    } catch (e: any) {
      setCrankMsg({ ok: false, text: e?.message || 'Crank failed' })
    } finally {
      setCranking(false)
    }
  }

  const handleCreatorAction = async (kind: 'set_fee' | 'renounce') => {
    setCreatorMsg(null)
    if (protocolClosed) {
      setCreatorMsg({ ok: false, text: '62c8kgj1 monolith is closed on mainnet (read-only).' })
      return
    }
    if (!connectedWallet || !onSignAndBroadcast) return
    if (kind === 'renounce' && !confirmRenounce) {
      setConfirmRenounce(true)
      return
    }
    setCreatorBusy(true)
    try {
      const res = await fetch('/api/prepare-creator-action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          payer: connectedWallet,
          mint,
          scope: 'auto',
          action: kind,
          newFeeBps: kind === 'set_fee' ? creatorFeeDraft : undefined,
          zeroCreatorHarvest: kind === 'renounce' ? true : undefined,
        }),
      })
      const json = (await res.json().catch(() => ({}))) as {
        error?: string
        label?: string
        unsignedTxBase64?: string
        simulation?: { ok: boolean; err: unknown }
      }
      if (!res.ok || !json.unsignedTxBase64) {
        throw new Error(json?.error || `Creator action failed (HTTP ${res.status})`)
      }
      if (json.simulation && !json.simulation.ok) {
        const errStr = typeof json.simulation.err === 'string' ? json.simulation.err : JSON.stringify(json.simulation.err)
        throw new Error(`Mainnet simulation rejected: ${errStr}`)
      }
      const sig = await onSignAndBroadcast(json.unsignedTxBase64)
      setCreatorMsg({ ok: true, text: `${json.label || 'Creator action confirmed'}!`, sig })
      setConfirmRenounce(false)
      onRefresh()
    } catch (e: any) {
      setCreatorMsg({ ok: false, text: e?.message || 'Creator action failed' })
    } finally {
      setCreatorBusy(false)
    }
  }

  const copyText = (key: string, value: string) => {
    navigator.clipboard?.writeText(value).catch(() => {})
    setCopiedId(key)
    window.setTimeout(() => setCopiedId((curr) => (curr === key ? null : curr)), 1400)
  }

  const tvInterval: '1' | '5' | '15' | '60' | '240' | '1D' =
    tf === '1m' ? '1' : tf === '5m' ? '5' : tf === '15m' ? '15' : tf === '1h' ? '60' : tf === '4h' ? '240' : '1D'
  const rawBaseSym = isToroSol
    ? 'SOL'
    : asset.underlyingMint === CHAIN.USDC_MINT
      ? 'USDC'
      : asset.underlyingMint === CHAIN.TORO_MINT
        ? 'toroSOL'
        : 'SOL'

  const refShareLink = buildAbsoluteShareUrl(
    buildTokenPath(mint, { tf, action, ref: connectedWallet || refWallet || CHAIN.OPERATOR }),
  )

  const displaySpot = latestSpot
  const displayFloor = latestFloor
  const tokenCatalog = useMemo(
    () =>
      buildRouterTokenCatalog({
        assets,
        navSol: state?.prices.navSol ?? null,
        solUsd: state?.prices.solUsd ?? null,
        t22Bps: liveFeeBps,
      }),
    [assets, state?.prices.navSol, state?.prices.solUsd, liveFeeBps],
  )

  const composableDock = (
      <section className="card x402-composable-card" aria-label="Live Composable toroSOL Protocols">
        <div className="x402-comp-block">
          <div className="x402-comp-head">
            <div className="x402-comp-title">
              <Shield size={15} style={{ color: 'var(--emerald)' }} />
              <strong>Wave 3 Blender Suite</strong>
              <span className="x402-live-pill emerald">
                <i className="x402-dot" />
                4/4 sBPFv3 LIVE
              </span>
            </div>
            <a href="/blender/" className="x402-jump-chip emerald">
              <span>Open /blender/</span>
              <ExternalLink size={11} />
            </a>
          </div>
          <div className="x402-prog-row">
            {[
              ['Vault #1', CHAIN.BLENDER_TOROSOL_VAULT],
              ['Venue Mkt', CHAIN.BLENDER_TOROSOL_VENUE_MARKET],
              ['Short 3x', CHAIN.BLENDER_TOROSOL_SHORT_POOL],
              ['Binary #1', CHAIN.BLENDER_TOROSOL_BINARY_MARKET],
            ].map(([lbl, addr]) => (
              <a
                key={addr}
                href={`https://solscan.io/account/${addr}`}
                target="_blank"
                rel="noreferrer"
                className="x402-prog-chip"
              >
                <span>{lbl}</span>
                <code>{addr.slice(0, 6)}...</code>
              </a>
            ))}
          </div>
        </div>

        <div className="x402-comp-divider" aria-hidden="true" />

        <div className="x402-comp-block">
          <div className="x402-comp-head">
            <div className="x402-comp-title">
              <Flame size={15} style={{ color: 'var(--gold)' }} />
              <strong>Stars War · toroSOL Pot</strong>
              <span className="x402-live-pill gold">LIVE ON MAINNET</span>
            </div>
            <a
              href="https://starswar.holosol.xyz"
              target="_blank"
              rel="noreferrer"
              className="x402-jump-chip gold"
            >
              <span>Play live</span>
              <ExternalLink size={11} />
            </a>
          </div>
          <div className="x402-prog-row">
            <a
              href="https://solscan.io/account/EX9XUyZ7aVTn8j2JY9nFK7pPzxgWroeoZwa6By5rRp45"
              target="_blank"
              rel="noreferrer"
              className="x402-prog-chip gold"
            >
              <span>Pot PDA</span>
              <code>EX9XUy...Rp45</code>
            </a>
            <a
              href={`https://solscan.io/account/${CHAIN.TORO_PROTOCOL_V2_CONFIG}`}
              target="_blank"
              rel="noreferrer"
              className="x402-prog-chip cyan"
            >
              <span>toro_protocol v2 Config</span>
              <code>BGVjJc...VR1g</code>
            </a>
          </div>
        </div>
      </section>
  )

  return (
    <div className="v2-terminal-wrap">
      {/* COMPACT HERO STRIP (<= 76px): Token + Floor + 1 Plain Sentence */}
      <section className={`card d4-hero-strip ${isToroSol ? 'is-toro' : ''}`} aria-label="Token summary">
        <div className="d4-hero-left">
          <TokenAvatar
            src={asset.imageUrl}
            mint={asset.mint}
            symbol={asset.symbol}
            name={asset.name}
            accentColor={presetSpec.accent}
            className="d4-avatar-xs"
            enlargeable
            loading="eager"
          />
          <div className="d4-hero-id">
            <div className="d4-hero-title-row">
              <h1 className="d4-sym">{asset.symbol}</h1>
              <span className="micro-tag green">{show(floorGainPct, (n) => `${n >= 0 ? '+' : ''}${n.toFixed(1)}%`)}</span>
              {assets.length > 1 && (
                <TokenSelector
                  variant="compact"
                  title="Switch Token"
                  ariaLabel="Switch token"
                  testId="chart-token-switcher"
                  allowCustomMint={false}
                  options={tokenCatalog.filter((opt) => assets.some((a) => a.mint === opt.mint))}
                  selectedMint={mint}
                  selectedOption={resolveFallbackTokenOption(mint, tokenCatalog)}
                  onSelect={(nextMint) => onSelectAsset(nextMint)}
                />
              )}
            </div>
            <div className="d4-hero-sub">
              {isWrapAsset
                ? `100% escrow-backed · ${feePct(liveFeeBps)} T22 burn -> floor up-only`
                : `100% SOL-backed (SP12tWFx) · ${feePct(liveFeeBps)} T22 burn -> floor up-only`}
            </div>
          </div>
        </div>

        <div className="d4-hero-prices">
          <div className="d4-hero-stat">
            <span>Floor</span>
            <strong className="gold">{formatFloorMetric(displayFloor)}</strong>
          </div>
          <div className="d4-hero-stat">
            <span>Price</span>
            <strong>{formatFloorMetric(displaySpot)}</strong>
          </div>
        </div>
      </section>

      {/* MAIN 2-COLUMN STAGE: CHART LEFT, BUY/SELL RIGHT (MOBILE: BUY FIRST!) */}
      <section className={`v2-terminal-grid ${isToroSol ? 'is-toro' : ''}`}>
        <div className="card v2-chart-card">
          {/* Clean Chart Toolbar: Hover Prices + 4 Timeframes + Swap/Share */}
          <div className="v2-chart-toolbar">
            <div className="d4-live-nums">
              <span>
                Price <b>{formatFloorMetric(displaySpot)}</b>
              </span>
              <span className="gold">
                Floor <b>{formatFloorMetric(displayFloor)}</b>
              </span>
            </div>

            <div className="d4-chart-right-tools">
              <div className="v2-tf-group" role="tablist" aria-label="Timeframe">
                {TIMEFRAMES.map((t) => (
                  <button
                    key={t}
                    type="button"
                    role="tab"
                    aria-selected={tf === t}
                    className={`v2-tf-btn ${tf === t ? 'active' : ''}`}
                    onClick={() => onChangeTf(t)}
                  >
                    {t}
                  </button>
                ))}
              </div>
              <button
                type="button"
                className="copy-mini"
                onClick={() => onOpenRouter(CHAIN.WSOL_MINT, mint)}
                title={`Swap ${asset.symbol}`}
                data-testid="chart-quick-swap-btn"
              >
                <ArrowRightLeft size={12} />
                Swap
              </button>
              <button
                type="button"
                className="copy-mini"
                onClick={() => copyText('how', buildCurrentHowShareUrl(1))}
                title="Copy shareable ?how tour link"
                data-testid="share-copy-how-btn"
              >
                {copiedId === 'how' ? <Check size={12} className="pos" /> : <Copy size={12} />}
                <span>{copiedId === 'how' ? 'copied ?how!' : 'link ?how'}</span>
              </button>
              <button
                type="button"
                className="copy-mini"
                onClick={() => copyText('ref', refShareLink)}
                title="Copy share link"
                aria-label="Share token link"
              >
                {copiedId === 'ref' ? <Check size={12} className="pos" /> : <Share2 size={12} />}
              </button>
            </div>
          </div>

          <div className="v2-lw-chart-container" data-how-step="term-floor">
            {isToroSol ? (
              <FloorNavChart theme="dark" />
            ) : (
              <TradingViewWrapChart
                mint={mint}
                symbol={asset.symbol}
                rawSymbol={rawBaseSym}
                name={asset.name}
                theme="dark"
                defaultInterval={tvInterval}
              />
            )}
          </div>

          <div className="d4-chart-legend">
            <span><i style={{ background: '#10F5A0' }} /> {isToroSol ? 'Floor / NAV · reserve per supply · USD inferred' : 'Pool trades'}</span>
            {burnMarkers.length > 0 && <span><i style={{ background: '#ffb800', borderRadius: '50%' }} /> Burns ({burnMarkers.length})</span>}
            {candlesLoading && <span className="muted">Syncing...</span>}
          </div>
        </div>

        {/* 1 CLEAN ACTION CARD (NO STACKED DRAWERS) */}
        <aside className="card v2-action-dock" data-how-step="term-trade">
          {isToroSol ? (
            renderMintRedeemSlot()
          ) : renderTokenSwapSlot ? (
            renderTokenSwapSlot()
          ) : (
            <div className="v2-dock-panel">
              <div className="d4-dock-title">Buy {asset.symbol}</div>
              <div className="d4-kpi-pair">
                <div className="v2-mini-kpi">
                  <span className="v2-mini-lbl">PRICE</span>
                  <strong className="v2-mini-val">{formatFloorMetric(latestSpot)}</strong>
                </div>
                <div className="v2-mini-kpi gold">
                  <span className="v2-mini-lbl">FLOOR</span>
                  <strong className="v2-mini-val">{formatFloorMetric(latestFloor)}</strong>
                </div>
              </div>
              <button
                type="button"
                className="cta-primary"
                onClick={() => onOpenRouter(CHAIN.WSOL_MINT, mint)}
              >
                <Zap size={15} />
                Buy {asset.symbol}
              </button>
            </div>
          )}
        </aside>
      </section>

      {/* ONE SINGLE COLLAPSED DETAILS DRAWER (ALL ON-CHAIN PROOF, FEES, CRANK, AUTHORITIES & CREATOR) */}
      <section className="card d4-details-card" data-testid="authorities-security-card">
        <button
          type="button"
          className="d4-drawer-sum"
          aria-expanded={detailsOpen}
          onClick={() => setDetailsOpen((v) => !v)}
        >
          <span>Details, Fees &amp; On-Chain Proof</span>
          <ChevronDown size={15} />
        </button>

        {detailsOpen && (
          <div className="d4-details-body">
            <p className="d4-details-note">
              Historical floor gain since launch is {show(floorGainPct, (n) => `${n >= 0 ? '+' : ''}${n.toFixed(2)}%`)}. New buys enter at today&apos;s on-chain floor ({formatFloorMetric(latestFloor)}); future floor growth depends strictly on future fee burns and staking yield.
            </p>

            <div className="d4-details-grid">
              {/* Column 1: Fees, Crank & Quick Actions */}
              <div className="d4-details-panel">
                <div className="d4-details-h">Fees &amp; Supply Burn</div>
                <div className="d4-tiny-meta">
                  <span className="muted">Total Burned</span>
                  <strong>{assetElimDisplay.toFixed(isToroSol || assetElimDisplay >= 1 ? 3 : 4)} {asset.symbol}</strong>
                </div>
                {vol24hUsd !== null && vol24hUsd > 0 && (
                  <div className="d4-tiny-meta">
                    <span className="muted">24h Volume</span>
                    <strong>{formatUsd(vol24hUsd, 0)}</strong>
                  </div>
                )}
                <div className="d4-tiny-meta">
                  <span className="muted">Transfer Fee</span>
                  <strong>
                    {feePct(liveFeeBps)}
                    {nextEpochFeeBps != null && nextEpochFeeBps !== liveFeeBps && (
                      <small className="gold" style={{ marginLeft: 5 }}>
                        (Next Ep {nextFeeEpoch}
                        {scheduledFeeEtaHours != null ? ` ~${scheduledFeeEtaHours.toFixed(1)}h` : ''}: {(nextEpochFeeBps / 100).toFixed(nextEpochFeeBps % 100 === 0 ? 0 : 1)}%)
                      </small>
                    )}
                  </strong>
                </div>
                {pendingLiftPct >= 0.01 && (
                  <div className="d4-tiny-meta">
                    <span className="muted">Pending Floor Lift</span>
                    <strong className="pos">+{pendingLiftPct.toFixed(2)}%</strong>
                  </div>
                )}

                <div
                  className="v2-waterfall-bar"
                  title={`${waterfall.protocolSinkPct.toFixed(1)}% Sink / ${waterfall.crankTipPct.toFixed(1)}% Tip / ${waterfall.burnToNavPct.toFixed(1)}% Burn / ${waterfall.addPolLiqPct.toFixed(1)}% LP`}
                >
                  <div style={{ width: `${waterfall.protocolSinkPct}%`, background: '#ff1e42' }} />
                  <div style={{ width: `${waterfall.burnToNavPct}%`, background: '#ffb800' }} />
                  <div style={{ width: `${waterfall.addPolLiqPct}%`, background: '#00ff94' }} />
                </div>
                <div className="d4-bar-labels">
                  <span>{waterfall.protocolSinkPct.toFixed(1)}% Sink</span>
                  <span>{waterfall.crankTipPct.toFixed(1)}% Tip</span>
                  <span className="gold">{burnSharePctLabel}% Burn</span>
                  <span className="pos">{lpSharePctLabel}% LP</span>
                </div>

                <button
                  type="button"
                  className="cta-sec"
                  disabled={protocolClosed || cranking}
                  onClick={() => void handleRunCrank()}
                  data-testid="run-60-40-crank-btn"
                  style={protocolClosed ? { opacity: 0.55 } : undefined}
                >
                  <Flame size={14} />
                  {protocolClosed
                    ? 'Legacy Crank Archived · v2 (62sN5ruW) Live'
                    : cranking
                      ? 'Confirming Crank...'
                      : connectedWallet
                        ? `Harvest & Burn (${burnSharePctLabel}/${lpSharePctLabel})`
                        : 'Connect Wallet to Crank'}
                </button>
                {crankMsg && (
                  <div className={`sim-box ${crankMsg.ok ? 'ok' : 'bad'}`}>
                    {crankMsg.text}
                    {crankMsg.sig && (
                      <>
                        {' '}
                        <a
                          href={`https://solscan.io/tx/${crankMsg.sig}`}
                          target="_blank"
                          rel="noreferrer"
                          style={{ color: 'var(--emerald)', textDecoration: 'underline' }}
                        >
                          Solscan
                        </a>
                      </>
                    )}
                  </div>
                )}

                <div className="v2-dock-btn-row">
                  <button type="button" className="cta-sec" onClick={() => onOpenCreateWrap(mint)}>
                    <Shield size={13} /> Wrap Token
                  </button>
                  <a
                    className="cta-sec"
                    href={`https://solscan.io/token/${mint}`}
                    target="_blank"
                    rel="noreferrer"
                    style={{ textDecoration: 'none' }}
                  >
                    Solscan <ExternalLink size={12} />
                  </a>
                </div>
              </div>

              {/* Column 2: On-Chain Authorities & Fee Rails */}
              <div className="d4-details-panel">
                <div className="d4-details-h">On-Chain Authorities &amp; Security</div>
                <div className="d4-tiny-meta">
                  <span className="muted">Mint Auth</span>
                  <code title={asset.authorities?.mintAuthority || 'Revoked'}>
                    {shortPk(asset.authorities?.mintAuthority)}
                  </code>
                </div>
                <div className="d4-tiny-meta">
                  <span className="muted">Freeze Auth</span>
                  <code className={!asset.authorities?.freezeAuthority ? 'pos' : ''}>
                    {shortPk(asset.authorities?.freezeAuthority)}
                  </code>
                </div>
                <div className="d4-tiny-meta">
                  <span className="muted">Fee Config Auth</span>
                  <span style={{ textAlign: 'right' }}>
                    {asset.authorities?.transferFeeConfigAuthority ? (
                      <>
                        <strong
                          style={{
                            color: asset.authorities.feeAuthorityKind === 'EOA Wallet' ? 'var(--gold)' : 'var(--emerald)',
                          }}
                        >
                          {asset.authorities.feeAuthorityKind}
                        </strong>{' '}
                        <code title={asset.authorities.transferFeeConfigAuthority}>
                          {shortPk(asset.authorities.transferFeeConfigAuthority)}
                        </code>
                      </>
                    ) : (
                      <code>Revoked (None)</code>
                    )}
                  </span>
                </div>
                <div className="d4-tiny-meta">
                  <span className="muted">Withdraw Withheld</span>
                  <code title={asset.authorities?.withdrawWithheldAuthority || ''}>
                    {shortPk(asset.authorities?.withdrawWithheldAuthority)}
                  </code>
                </div>
                {asset.feeRails && (
                  <div
                    data-testid="live-fee-rails"
                    style={{
                      borderTop: '1px solid rgba(255,255,255,0.08)',
                      paddingTop: 6,
                      display: 'grid',
                      gap: 4,
                    }}
                  >
                    <div className="d4-tiny-meta">
                      <span className="muted">Transfer Fee</span>
                      <strong>
                        {feePct(asset.feeRails.transferFeeBps)}
                      </strong>
                    </div>
                    <div className="d4-tiny-meta">
                      <span className="muted">{isWrapAsset ? 'Wrap Fee' : 'Mint Fee'}</span>
                      <strong>
                        {isWrapAsset
                          ? show(asset.feeRails.wrapFeeBps, (n) => `${(n / 100).toFixed(2)}%`)
                          : show(asset.feeRails.solDepositFeeBps, (n) => `${(n / 100).toFixed(2)}%`)}
                      </strong>
                    </div>
                    <div className="d4-tiny-meta">
                      <span className="muted">{isWrapAsset ? 'Unwrap Fee' : 'Redeem Fee'}</span>
                      <strong>
                        {isWrapAsset
                          ? show(asset.feeRails.unwrapFeeBps, (n) => `${(n / 100).toFixed(2)}%`)
                          : show(asset.feeRails.solWithdrawalFeeBps, (n) => `${(n / 100).toFixed(2)}%`)}
                        {asset.feeRails.nextSolWithdrawalFeeBps != null &&
                          asset.feeRails.nextSolWithdrawalFeeBps !== asset.feeRails.solWithdrawalFeeBps && (
                            <small className="gold" style={{ marginLeft: 4 }}>
                              (next {(asset.feeRails.nextSolWithdrawalFeeBps / 100).toFixed(2)}%)
                            </small>
                          )}
                      </strong>
                    </div>
                    <div className="d4-tiny-meta">
                      <span className="muted">Bot Protection</span>
                      <strong className={asset.feeRails.slotRefEnabled ? 'pos' : 'muted'}>
                        {asset.feeRails.slotRefEnabled
                          ? `ON (0% humans, ${(asset.feeRails.slotRefFloorBps / 100).toFixed(2)}%..${(asset.feeRails.slotRefCapBps / 100).toFixed(2)}% bots)`
                          : 'OFF'}
                      </strong>
                    </div>
                  </div>
                )}
                {asset.programAuthority && (
                  <>
                    <div className="d4-tiny-meta" style={{ borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: 6 }}>
                      <span className="muted">Program Upgrade Auth</span>
                      <code title={asset.programAuthority.upgradeAuthority || 'Immutable'}>
                        {shortPk(asset.programAuthority.upgradeAuthority)}
                      </code>
                    </div>
                    <div className="d4-tiny-meta">
                      <span className="muted">Audit Status</span>
                      <span className="gold">{asset.programAuthority.auditStatus}</span>
                    </div>
                  </>
                )}

                {isActiveOnChainCreator && (
                  <div
                    data-testid="creator-controls-drawer"
                    style={{
                      borderTop: '1px solid rgba(255,255,255,0.08)',
                      paddingTop: 8,
                      display: 'grid',
                      gap: 6,
                    }}
                  >
                    <div className="d4-details-h">Creator Controls</div>
                    <div className="d4-adv-row">
                      <span>Transfer Fee: {feePct(creatorFeeDraft)}</span>
                      <input
                        type="range"
                        min={50}
                        max={500}
                        step={25}
                        value={creatorFeeDraft ?? 50}
                        onChange={(e) => setCreatorFeeDraft(Number(e.target.value))}
                      />
                    </div>
                    <button
                      type="button"
                      className="cta-sec"
                      disabled={protocolClosed || creatorBusy || creatorFeeDraft === null}
                      onClick={() => void handleCreatorAction('set_fee')}
                      style={protocolClosed ? { opacity: 0.55 } : undefined}
                    >
                      {protocolClosed
                        ? '62c8kgj1 Closed · Read-Only'
                        : creatorBusy
                          ? 'Signing...'
                          : `Update Fee -> ${feePct(creatorFeeDraft)}`}
                    </button>
                    <button
                      type="button"
                      className="cta-sec"
                      disabled={protocolClosed || creatorBusy}
                      style={{
                        borderColor: confirmRenounce ? '#ff1e42' : 'rgba(255,30,66,0.45)',
                        color: '#ff6b81',
                        ...(protocolClosed ? { opacity: 0.55 } : {}),
                      }}
                      onClick={() => void handleCreatorAction('renounce')}
                    >
                      {protocolClosed
                        ? '62c8kgj1 Closed · Read-Only'
                        : confirmRenounce
                          ? 'Confirm Permanent Renounce'
                          : 'Renounce Creator Authority'}
                    </button>
                    {confirmRenounce && (
                      <button type="button" className="copy-mini" onClick={() => setConfirmRenounce(false)}>
                        Cancel
                      </button>
                    )}
                    {creatorMsg && (
                      <div className={`sim-box ${creatorMsg.ok ? 'ok' : 'bad'}`}>
                        {creatorMsg.text}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            <div className="d4-details-panel" style={{ marginTop: 10 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <div className="d4-details-h" style={{ margin: 0 }}>
                  Formal Verification ({FORMAL_PROOFS.totalTheorems} Lean 4 + lean-svm Proofs · 0 sorry · sBPF v3 Certified)
                </div>
                <div style={{ display: 'flex', gap: 10, fontSize: 11.5 }}>
                  <a href={LINKS.LEAN_PROTOCOL} target="_blank" rel="noreferrer" className="pos" style={{ textDecoration: 'none' }}>
                    toro-protocol/formal <ExternalLink size={10} />
                  </a>
                  <a href={LINKS.LEAN_TOROSOL} target="_blank" rel="noreferrer" className="gold" style={{ textDecoration: 'none' }}>
                    torosol/formal <ExternalLink size={10} />
                  </a>
                  <a href={LINKS.LEAN_BLENDER} target="_blank" rel="noreferrer" className="pos" style={{ textDecoration: 'none' }}>
                    blender-vaults/formal <ExternalLink size={10} />
                  </a>
                </div>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                {[...FORMAL_PROOFS.protocol, ...FORMAL_PROOFS.torosol].map((p) => (
                  <a
                    key={p.url}
                    href={p.url}
                    target="_blank"
                    rel="noreferrer"
                    className="copy-mini"
                    style={{ textDecoration: 'none', fontSize: 11 }}
                  >
                    <span>{p.name}</span>
                    <ExternalLink size={10} />
                  </a>
                ))}
              </div>
            </div>

            {renderExtraDetailsSlot && renderExtraDetailsSlot()}
          </div>
        )}
      </section>

      {/* Other toroSOL apps. On phones they sit behind one row. */}
      {phone ? (
        <details className="card x402-phone-more apps">
          <summary>More toroSOL apps</summary>
          {composableDock}
        </details>
      ) : (
        composableDock
      )}

      {/* CLEAN RECENT ACTIVITY FEED (NO FILTER TABS, PLAIN LABELS) */}
      <section className="card d4-activity-card">
        <div className="d4-sec-h">
          <Flame size={15} style={{ color: 'var(--gold)' }} />
          <strong>Recent Activity</strong>
        </div>

        <div className="d4-feed-list">
          {(() => {
            const cleanFeed = events
              .map((ev) => {
                let d = String(ev.detail || ev.label || '').trim()
                const crankM = /^Burned\s+([0-9.]+)\s+toroSOL\s+\+\s+([0-9.]+)\s+asset,\s+added POL delta\s+(\d+)$/i.exec(d)
                if (crankM) {
                  const bt = Number(crankM[1])
                  const ba = Number(crankM[2])
                  const pd = Number(crankM[3])
                  if (bt <= 0 && ba <= 0 && pd <= 0) return null
                  const parts: string[] = []
                  if (bt > 0) parts.push(`Burned ${bt >= 0.0001 ? bt.toFixed(4) : bt.toFixed(6).replace(/0+$/, '')} toroSOL`)
                  if (ba > 0) parts.push(`${parts.length ? '+' : 'Burned'} ${ba.toFixed(4)} asset`)
                  if (pd > 0) parts.push(`+POL ${crankM[3]}`)
                  d = parts.join(' · ')
                }
                const mintM = /^0\.0+\s+SOL\s*->\s*([0-9.]+)\s+toroSOL$/i.exec(d)
                if (mintM) {
                  if (Number(mintM[1]) <= 0) return null
                  d = `Minted ${Number(mintM[1]).toFixed(4)} toroSOL (0% NAV)`
                }
                const swapM = /^0\.0+\s+toroSOL\s*\(([0-9.]+)\s+SOL(?:\s+leg)?\)$/i.exec(d)
                if (swapM) {
                  if (Number(swapM[1]) <= 0) return null
                  d = `Orca swap (${Number(swapM[1]).toFixed(4)} SOL)`
                }
                if (/^0\.0+\s+toroSOL(?:\s+transfer.*)?$/i.test(d)) return null
                return { ...ev, detail: d }
              })
              .filter((ev): ev is ProtocolEventItem => ev !== null)
              .slice(0, 6)

            if (cleanFeed.length === 0) {
              return <div className="d4-empty-row">Listening for live Solana transactions...</div>
            }
            return cleanFeed.map((ev) => (
              <a
                key={`${ev.sig}:${ev.ixIndex}`}
                className="d4-feed-row"
                href={`https://solscan.io/tx/${ev.sig}`}
                target="_blank"
                rel="noreferrer"
              >
                <span className="d4-feed-kind" style={{ color: eventColor(ev.kind) }}>
                  {humanEventKind(ev.kind)}
                </span>
                <span className="d4-feed-detail">{ev.detail || ev.label}</span>
                {ev.toroBurned >= 0.000001 && (
                  <span className="d4-feed-burn">
                    -{ev.toroBurned >= 0.0001 ? ev.toroBurned.toFixed(4) : ev.toroBurned.toFixed(6).replace(/0+$/, '')}
                  </span>
                )}
                <span className="d4-feed-time">{timeAgo(ev.blockTime)}</span>
                <ExternalLink size={11} style={{ color: 'var(--muted)', flexShrink: 0 }} />
              </a>
            ))
          })()}
        </div>
      </section>
    </div>
  )
}
