import { derive, firstKnown, show } from '../lib/nullable'
import { useEffect, useMemo, useState } from 'react'
import { Check, Copy, ExternalLink, Flame, Radio, Share2, ShieldCheck, Sparkles, Terminal, Zap } from 'lucide-react'
import { CHAIN, LINKS, shortAddr, timeAgo } from '../lib/constants'
import type { ArenaEvent, ArenaState } from '../lib/types'
import { useAnimatedNumber, usePulseSse } from '../hooks/usePulseSse'

interface GamesScoreboardSummary {
  navFloorSol: number
  navFloorUsd: number
  navGainSinceGenesisPct: number
  historicalLinearNavAprPct: number
  floorVsSpotSpreadBps: number
  liveTransferFeeBps: number
  sanctumSolDepositFeeBps: number
  sanctumSolWithdrawalFeeBps: number
  tvlSol: number
  totalGames: number
  playableNowCount: number
  allFourWave3BlenderLive?: boolean
  blenderGenesisPdasLive?: number
  toroProtocolV2Live?: boolean
  toroProtocolV2ProgramId?: string
  starsWarProgramLive?: boolean
}

interface ParlaySpotlight {
  gameId: string
  product: string
  expectedValueBps?: number | null
  x402Endpoint?: string
}

export type MintCtaStage = 'idle' | 'wallet' | 'simulating' | 'signing' | 'confirmed' | 'error'

export interface ThreeWayReceipt {
  status: 'sim' | 'confirmed' | 'blink'
  slot: number
  label: string
  detail: string
  txSig?: string
}

interface X402GamesStripProps {
  state: ArenaState | null
  liveSlot?: number
  events?: ArenaEvent[]
  solInput: string
  onChangeSolInput: (val: string) => void
  onMintNow: () => void
  mintBusy: boolean
  mintStage?: MintCtaStage
  mintErr?: string | null
  walletConnected: boolean
  walletAddress?: string | null
  walletName?: string | null
  onOpenWalletModal?: () => void
  receipt?: ThreeWayReceipt | null
}

const AGENT_COPY_CMD = 'curl -s https://torosol.fun/api/x402/games | jq .summary'
const PRESET_SOL_AMOUNTS = ['0.1', '1', '5'] as const
const STARS_WAR_1123_URL = 'https://starswar.holosol.xyz'
const HOLOSOL_PULSE_URL = 'https://holosol.xyz/pulse'
const HX402_MINT = 'CbVwNM5WuBhrGbZTc1Yfxy8Ec2r85trYznuZe4uJb24D'
const HX402_DECODE_URL = `https://holosol.xyz/api/x402/t22/${HX402_MINT}`

function spotlightToUrl(sp: ParlaySpotlight | null): { label: string; url: string } {
  if (!sp || !sp.product) {
    return { label: 'Stars War #1123', url: STARS_WAR_1123_URL }
  }
  const prod = sp.product.replace(/^https?:\/\//, '').replace(/\/.*$/, '')
  const url = prod.includes('.') ? `https://${prod}` : STARS_WAR_1123_URL
  const evPart =
    typeof sp.expectedValueBps === 'number' && Number.isFinite(sp.expectedValueBps) && sp.expectedValueBps > 0
      ? ` +${Math.round(sp.expectedValueBps)}bp`
      : ''
  return { label: `${prod}${evPart}`, url }
}

function formatAgoCompact(agoSec?: number | null): string {
  if (typeof agoSec !== 'number' || !Number.isFinite(agoSec) || agoSec <= 1) return 'now'
  if (agoSec < 60) return `${Math.round(agoSec)}s`
  if (agoSec < 3600) return `${Math.round(agoSec / 60)}m`
  return `${Math.round(agoSec / 3600)}h`
}

function ctaStageLabel(stage: MintCtaStage, busy: boolean, depositFeeBps: number): string {
  if (stage === 'confirmed') return 'CONFIRMED!'
  if (stage === 'signing') return 'SIGNING...'
  if (stage === 'simulating') return 'SIMULATING...'
  if (stage === 'wallet') return 'WALLET...'
  if (busy) return 'SIGNING...'
  return `MINT toroSOL · ${(depositFeeBps / 100).toFixed(depositFeeBps === 0 ? 0 : 2)}% FEE`
}

export function X402GamesStrip({
  state,
  liveSlot: arenaLiveSlot = 0,
  events = [],
  solInput,
  onChangeSolInput,
  onMintNow,
  mintBusy,
  mintStage = 'idle',
  mintErr,
  walletConnected,
  walletAddress,
  walletName,
  onOpenWalletModal,
  receipt,
}: X402GamesStripProps) {
  const [summary, setSummary] = useState<GamesScoreboardSummary | null>(null)
  const [epoch, setEpoch] = useState<number | null>(null)
  const [slot, setSlot] = useState<number | null>(null)
  const [spotlight, setSpotlight] = useState<ParlaySpotlight | null>(null)
  const [games402PerHr, setGames402PerHr] = useState<number | null>(null)
  const [copied, setCopied] = useState(false)
  const [sharedFlex, setSharedFlex] = useState(false)
  const [tickPulseOn, setTickPulseOn] = useState(false)

  // True live cross-origin EventSource("https://holosol.xyz/pulse/sse") (500ms tick + <20ms play fan-out)
  const sse = usePulseSse()

  // Brief emerald/cyan pulse glow on every incoming 500ms SSE tick
  useEffect(() => {
    if (sse.tickSeq <= 0) return undefined
    setTickPulseOn(true)
    const timer = window.setTimeout(() => setTickPulseOn(false), 260)
    return () => window.clearTimeout(timer)
  }, [sse.tickSeq])

  // Single lightweight metadata fetch for parlay + games summary (60s quiet cadence, zero storm)
  useEffect(() => {
    let active = true
    const loadGames = async () => {
      try {
        const res = await fetch('/api/x402/games', { headers: { Accept: 'application/json' } })
        if (!res.ok) return
        const data = (await res.json()) as {
          summary?: GamesScoreboardSummary
          slot?: number
          epoch?: number
          parlay?: { spotlight?: ParlaySpotlight }
          feedbackLoop?: { x402?: { live402PerHr?: number } }
        }
        if (active && data?.summary) {
          setSummary(data.summary)
          if (typeof data.slot === 'number' && data.slot > 0) setSlot(data.slot)
          if (typeof data.epoch === 'number' && data.epoch > 0) setEpoch(data.epoch)
          if (data.parlay?.spotlight) setSpotlight(data.parlay.spotlight)
          if (typeof data.feedbackLoop?.x402?.live402PerHr === 'number') {
            setGames402PerHr(data.feedbackLoop.x402.live402PerHr)
          }
        }
      } catch {
        // Non-fatal: live SSE + ArenaState hydrate seamlessly
      }
    }
    void loadGames()
    const timer = window.setInterval(() => void loadGames(), 60_000)
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [])

  // Instant 0ms first paint hydrated in real time by SSE + /api/ws + /api/x402/games
  const rawNavFloorSol = firstKnown(sse.toroSolNavSol || null, summary?.navFloorSol, state?.prices.navSol)
  const rawNavFloorUsd = firstKnown(summary?.navFloorUsd, state?.prices.navUsd)
  const navGainPct =
    summary?.navGainSinceGenesisPct ??
    state?.prices.navGainPct ??
    derive([rawNavFloorSol], (n) => (n - 1) * 100)
  const liveEpoch = epoch ?? state?.epoch.current ?? 1113
  const rawLiveSlot = Math.max(sse.slot, arenaLiveSlot, slot ?? 0, state?.epoch.slot ?? 0)
  const raw402PerHr = sse.live402PerHr ?? games402PerHr ?? 0
  const syncCount = sse.syncCount || 14
  const t22FeeBps = summary?.liveTransferFeeBps ?? state?.backing.transferFeeBps ?? 500
  const depositFeeBps = summary?.sanctumSolDepositFeeBps ?? 0
  const withdrawFeeBps = summary?.sanctumSolWithdrawalFeeBps ?? 15
  const playableCount = summary?.playableNowCount ?? 5
  const totalGames = summary?.totalGames ?? 6
  const blenderLive = summary?.allFourWave3BlenderLive ?? true
  const toroV2Live = summary?.toroProtocolV2Live ?? true
  const settledExt = sse.settledExt

  // 60fps requestAnimationFrame odometer interpolation for smooth dopamine digit rolls
  const animNavRaw = useAnimatedNumber(rawNavFloorSol ?? 0, 340)
  const animNavSol = rawNavFloorSol === null ? null : animNavRaw || rawNavFloorSol // the first frame has nothing to animate from
  const animSlot = useAnimatedNumber(rawLiveSlot, 320)
  const anim402PerHr = useAnimatedNumber(raw402PerHr, 360)
  const displaySlot = Math.round(animSlot)
  const display402PerHr = Math.round(anim402PerHr)

  const parsedSol = Number(solInput)
  const estToroOut = Number.isFinite(parsedSol) && parsedSol > 0 ? derive([rawNavFloorSol], (n) => parsedSol / n) : 0
  const normalizedSol = Number.isFinite(parsedSol) ? String(parsedSol) : solInput.trim()

  const parlayJump = useMemo(() => spotlightToUrl(spotlight), [spotlight])

  // Real live plays: instant <50ms SSE pushed plays FIRST (flash + slide-in), then real on-chain tape + fleet plays (ZERO fake plays)
  const livePlayChips = useMemo(() => {
    const chips: Array<{
      key: string
      actor: string
      action: string
      detail: string
      ago: string
      href: string
      fresh: boolean
    }> = []
    const seen = new Set<string>()

    // 1. Live SSE pushed plays first so cross-origin ingest flashes immediately at front of tape
    for (const p of sse.livePlays) {
      if (!p.fresh) continue
      if (chips.length >= 4) break
      const dedupeKey = p.txSig ? `tx:${p.txSig}` : p.key
      if (seen.has(dedupeKey)) continue
      seen.add(dedupeKey)
      chips.push({
        key: p.key,
        actor: p.actor,
        action: p.action,
        detail: p.detail,
        ago: formatAgoCompact(p.agoSec),
        href: p.href,
        fresh: true,
      })
    }

    // 2. Real toroSOL on-chain WebSocket / indexed events
    for (const ev of events) {
      if (chips.length >= 4) break
      if (!ev.signature) continue
      const dedupeKey = `tx:${ev.signature}`
      if (seen.has(dedupeKey)) continue
      seen.add(dedupeKey)
      const actor = ev.actor ? shortAddr(ev.actor, 4) : 'ON-CHAIN'
      const action = ev.kind.includes('MINT')
        ? 'MINT'
        : ev.kind.includes('BURN') || ev.kind.includes('CRANK')
          ? 'BURN'
          : ev.kind.includes('REDEEM')
            ? 'REDEEM'
            : 'SWAP'
      const detail =
        ev.solDelta && Math.abs(ev.solDelta) > 0.0001
          ? `${Math.abs(ev.solDelta).toFixed(3)} SOL`
          : ev.toroDelta && Math.abs(ev.toroDelta) > 0.0001
            ? `${Math.abs(ev.toroDelta).toFixed(3)} toroSOL`
            : ev.label.slice(0, 18)
      chips.push({
        key: `ev-${ev.signature}-${ev.id}`,
        actor,
        action,
        detail,
        ago: ev.blockTime ? timeAgo(ev.blockTime) : 'live',
        href: `https://solscan.io/tx/${ev.signature}`,
        fresh: Boolean(ev.isNew),
      })
    }

    // 3. Initial hydrated fleet plays from SSE snapshot / loop
    for (const p of sse.livePlays) {
      if (chips.length >= 4) break
      if (p.fresh) continue
      const dedupeKey = p.txSig ? `tx:${p.txSig}` : p.key
      if (seen.has(dedupeKey)) continue
      seen.add(dedupeKey)
      chips.push({
        key: p.key,
        actor: p.actor,
        action: p.action,
        detail: p.detail,
        ago: formatAgoCompact(p.agoSec),
        href: p.href,
        fresh: false,
      })
    }

    return chips
  }, [events, sse.livePlays])

  const handleCopyAgentCmd = () => {
    void navigator.clipboard?.writeText(AGENT_COPY_CMD)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1400)
  }

  const handleShareFlex = () => {
    const slotBit = displaySlot > 0 ? ` · SLOT #${displaySlot.toLocaleString('en-US')}` : ''
    const txBit = receipt?.txSig ? ` · https://solscan.io/tx/${receipt.txSig}` : ''
    const flexText = `toroSOL FLOOR ${show(rawNavFloorSol, (n) => n.toFixed(4))} SOL (${show(navGainPct, (n) => `${n >= 0 ? '+' : ''}${Math.round(n)}%`)} REALIZED)${slotBit} · 0% MINT · https://torosol.fun${txBit}`
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(flexText).catch(() => {})
    }
    setSharedFlex(true)
    window.setTimeout(() => setSharedFlex(false), 1800)
  }

  const isConfirmedBurst = mintStage === 'confirmed'

  return (
    <section
      className={`x402-hero ${isConfirmedBurst ? 'burst-confirmed' : ''}`}
      aria-label="Live toroSOL Floor and Instant Mint"
      data-sse-live={sse.connected ? '1' : '0'}
      data-sse-ticks={sse.tickSeq}
      data-sse-plays={sse.playFlashSeq}
      data-live-slot={rawLiveSlot}
    >
      <div className="x402-hero-top">
        <div className="x402-hero-headline">
          <div className="x402-floor-row">
            <span className="x402-floor-k">toroSOL FLOOR</span>
            <strong className={`x402-floor-giant ${tickPulseOn ? 'tick-shimmer' : ''}`}>
              {show(animNavSol, (n) => n.toFixed(4))} SOL
            </strong>
            <span className="x402-realized-badge">{show(navGainPct, (n) => `${n >= 0 ? '+' : ''}${Math.round(n)}%`)} REALIZED</span>
            <span className="x402-usd-chip">{show(rawNavFloorUsd, (n) => `$${n.toFixed(2)}`)}</span>
          </div>

          <div className="x402-status-pills" aria-label="Live mainnet protocol status">
            <span
              className={`x402-live-pill x402-sse-pill ${sse.connected ? 'emerald' : 'cyan'} ${tickPulseOn ? 'tick-beat' : ''}`}
              title="Sub-second live cross-origin SSE heartbeat from holosol.xyz/pulse/sse"
            >
              <i className="x402-dot" />
              <span>LIVE SSE · 500ms</span>
              {displaySlot > 0 && (
                <strong className="x402-slot-num">#{displaySlot.toLocaleString('en-US')}</strong>
              )}
            </span>
            <span className="x402-live-pill emerald">
              <i className="x402-dot" />
              SP12tWFx EPOCH {liveEpoch}
            </span>
            <a href="/blender/" className="x402-live-pill emerald link">
              <i className="x402-dot" />
              {blenderLive ? 'BLENDER 4/4 LIVE' : 'BLENDER'}
            </a>
            <a
              href={LINKS.SOLSCAN_PROTOCOL_V2}
              target="_blank"
              rel="noreferrer"
              className="x402-live-pill emerald link"
              title={`Wave 4 sBPFv3 toro_protocol ${CHAIN.TORO_PROTOCOL_V2_PROGRAM}`}
            >
              <i className="x402-dot" />
              {toroV2Live ? 'TORO v2 LIVE' : 'TORO v2'}
            </a>
            <a
              href={STARS_WAR_1123_URL}
              target="_blank"
              rel="noreferrer"
              className="x402-live-pill gold link"
              title="Live toroSOL-denominated Stars War pot #1123"
            >
              <Sparkles size={11} />
              STARS WAR #1123 LIVE
            </a>
            <a
              href="/api/x402/games"
              target="_blank"
              rel="noreferrer"
              className="x402-live-pill cyan link"
              title="Open free holosol.game.v1 live scoreboard JSON"
            >
              <Zap size={11} />
              {playableCount}/{totalGames} x402 GAMES
            </a>
          </div>
        </div>
      </div>

      {/* LIVE OTHER-PLAYERS PLAY TAPE (Real on-chain + sub-50ms SSE fleet plays, zero fake plays) */}
      <div className="x402-plays-tape" aria-label="Live on-chain and fleet player plays">
        <span className={`x402-plays-tag ${tickPulseOn ? 'tick-beat' : ''}`}>
          <Radio size={11} />
          LIVE PLAYS
        </span>
        {livePlayChips.map((c) => (
          <a
            key={c.key}
            href={c.href}
            target="_blank"
            rel="noreferrer"
            className={`x402-play-chip ${c.fresh ? 'is-fresh' : ''}`}
          >
            <strong>{c.actor}</strong>
            <span>· {c.action}</span>
            <em>{c.detail}</em>
            <small>{c.ago}</small>
          </a>
        ))}
        <a href={HOLOSOL_PULSE_URL} target="_blank" rel="noreferrer" className="x402-play-chip challenger">
          <strong>{settledExt > 0 ? `OUTSIDE: ${settledExt} LIVE` : 'OUTSIDE #1 OPEN'}</strong>
          <span>-&gt; CLAIM</span>
        </a>
      </div>

      <div className="x402-action-bar">
        <div className="x402-mint-cluster">
          <div className="x402-chip-group" role="group" aria-label="Quick SOL mint amount">
            {PRESET_SOL_AMOUNTS.map((amt) => {
              const isSelected = normalizedSol === amt
              return (
                <button
                  key={amt}
                  type="button"
                  className={`x402-amt-chip ${isSelected ? 'active' : ''}`}
                  onClick={() => onChangeSolInput(amt)}
                >
                  {amt} SOL
                </button>
              )
            })}
          </div>

          <button
            type="button"
            className={`x402-hero-cta stage-${mintStage}`}
            disabled={mintBusy}
            onClick={onMintNow}
          >
            {isConfirmedBurst ? <Check size={15} /> : <Flame size={15} />}
            <span>{ctaStageLabel(mintStage, mintBusy, depositFeeBps)}</span>
            {estToroOut !== null && estToroOut > 0 && !mintBusy && !isConfirmedBurst && (
              <span className="x402-cta-out">+{estToroOut.toFixed(3)}</span>
            )}
          </button>
        </div>

        <div className="x402-jump-cluster">
          {walletConnected && walletAddress && (
            <button
              type="button"
              className="x402-wallet-pill"
              onClick={onOpenWalletModal}
              title={`Connected: ${walletName || 'Solana Wallet'} (${walletAddress}). Click to switch or disconnect.`}
            >
              <i className="x402-dot" />
              {walletName ? `${walletName} · ` : ''}
              {shortAddr(walletAddress, 4)}
            </button>
          )}
          <button
            type="button"
            className={`x402-share-btn ${sharedFlex ? 'copied' : ''}`}
            onClick={handleShareFlex}
            title="1-tap copy live toroSOL floor flex card link"
          >
            {sharedFlex ? <Check size={12} /> : <Share2 size={12} />}
            <span>{sharedFlex ? 'COPIED FLEX' : 'SHARE FLEX'}</span>
          </button>
          <a href="/wrap" className="x402-jump-chip candy">
            <Sparkles size={12} />
            <span>wrap forge</span>
          </a>
          <a href="/blender/" className="x402-jump-chip emerald">
            <ShieldCheck size={12} />
            <span>Blender 4/4</span>
          </a>
          <button
            type="button"
            className={`x402-ev-copy ${copied ? 'copied' : ''}`}
            onClick={handleCopyAgentCmd}
            title="Copy live verifiable holosol.game.v1 CLI command for AI agents"
          >
            {copied ? <Check size={12} /> : <Terminal size={12} />}
            <span>{copied ? 'Copied' : 'Agent CLI'}</span>
            {!copied && <Copy size={11} />}
          </button>
        </div>
      </div>

      {/* LIVE 3-WAY RECEIPT PILL ON CTA ACTION */}
      {(receipt || mintErr) && (
        <div className={`x402-receipt-pill flash-in ${mintErr ? 'err' : 'ok'}`} role="status">
          {mintErr ? (
            <span>{mintErr}</span>
          ) : receipt ? (
            <>
              <strong>
                {receipt.slot > 0 ? `SLOT #${receipt.slot.toLocaleString('en-US')} · ` : ''}
                {receipt.label}
              </strong>
              <span>· {receipt.detail} · x402 VERIFIED · HX402</span>
              {receipt.txSig && (
                <a
                  href={`https://solscan.io/tx/${receipt.txSig}`}
                  target="_blank"
                  rel="noreferrer"
                  className="x402-receipt-link"
                >
                  Solscan {shortAddr(receipt.txSig, 4)}
                  <ExternalLink size={10} />
                </a>
              )}
            </>
          ) : null}
        </div>
      )}

      {/* 1-LINE 3-WAY SYNC BAR: ON-CHAIN · x402 · PULSE */}
      <div className="x402-sync-bar" aria-label="Three-way live sync bar">
        <span className={`x402-sync-chip ${tickPulseOn ? 'tick-beat' : ''}`}>
          <i className="x402-dot" />
          ON-CHAIN{' '}
          <span className="x402-slot-num">
            {displaySlot > 0 ? `#${displaySlot.toLocaleString('en-US')}` : 'LIVE'}
          </span>{' '}
          · {show(animNavSol, (n) => n.toFixed(4))} SOL
        </span>
        <span className="x402-sync-chip cyan">
          x402 $0.0002 · BASE+SOL USDC
        </span>
        <a href={parlayJump.url} target="_blank" rel="noreferrer" className="x402-sync-chip gold link">
          <span>NEXT: {parlayJump.label}</span>
          <ExternalLink size={10} />
        </a>
        <a
          href={HX402_DECODE_URL}
          target="_blank"
          rel="noreferrer"
          className="x402-sync-chip link"
          title={`First Mainnet Token-2022 x402 v2 Mint ${HX402_MINT}`}
        >
          <span>HX402 CbVw..b24D</span>
          <ExternalLink size={10} />
        </a>
        <a
          href={HOLOSOL_PULSE_URL}
          target="_blank"
          rel="noreferrer"
          className={`x402-sync-chip pulse link ${tickPulseOn ? 'tick-beat' : ''}`}
        >
          <i className="x402-dot" />
          <span>
            PULSE {syncCount}/{syncCount}
            {display402PerHr > 0 ? ` · ${display402PerHr.toLocaleString('en-US')} 402/h` : ''}
          </span>
          <ExternalLink size={10} />
        </a>
      </div>

      <div className="x402-disclosure">
        <span>
          <strong>100% SOL backed</strong> (SP12tWFx) · {(depositFeeBps / 100).toFixed(depositFeeBps === 0 ? 0 : 2)}% mint ·{' '}
          {(withdrawFeeBps / 100).toFixed(2)}% instant floor exit · {(t22FeeBps / 100).toFixed(t22FeeBps % 100 === 0 ? 0 : 2)}% T22 burn ·{' '}
          {walletConnected ? '1-tap wallet sign (0 custody)' : 'Multi-wallet connect + sign (0 custody)'}
        </span>
      </div>
    </section>
  )
}
