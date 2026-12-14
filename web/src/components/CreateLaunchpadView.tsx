import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  Copy,
  ExternalLink,
  ImagePlus,
  Search,
  Share2,
  Wallet,
  X,
} from 'lucide-react'
import { CHAIN, shortAddr } from '../lib/constants'
import { isLikelyPubkey } from '../lib/router'
import { useAnimatedNumber } from '../hooks/usePulseSse'
import type { ConnectedWallet, CreateLaunchpadViewProps, FeeLeverModeKey } from '../lib/types'
import {
  announceWrapEvent,
  assetToDish,
  buildDirectCoinDish,
  isLivePlayableAsset,
  parseWrapSubRoute,
  serializeWrapSubRoute,
  useWrapLaunchpadStream,
  type DirectCoinMintInfo,
  type DirectCoinQuoteInfo,
  type LaunchpadDish,
  type WrapSubRoute,
} from './WrapLaunchpadData'
import {
  CoinDetailView,
  DishCard,
  ExploreMenuView,
  KitchensView,
  LaunchpadStatsStrip,
  LiveActivityTape,
  MobileTabbar,
  MyPlateView,
  TokenDot,
} from './WrapLaunchpadViews'
import {
  HowCursorTour,
  buildCurrentHowShareUrl,
  readHowStepFromUrl,
  type HowTourView,
} from './HowCursorTour'
import './CreateLaunchpadView.css'

type DegenPresetId =
  | 'pure-1-1'
  | 'chill'
  | 'spicy-10'
  | 'ponzi-25'
  | 'nuclear-50'
  | 'full-send-90'
  | 'degen-burn'
  | 'ponzi-max'
  | 'full-send'
  | 'custom'
type LaunchCtaStage = 'idle' | 'wallet' | 'preparing' | 'signing' | 'confirmed' | 'error'

interface DefaultForgeAsset {
  symbol: string
  coinTag: string
  wrapSymbol: string
  wrapName: string
  mint: string
  tag: string
  wrapDepth: number
  colors: [string, string]
}

interface MintInfoSnapshot {
  ok: boolean
  found?: boolean
  mint?: string
  symbol?: string
  name?: string
  decimals?: number
  imageUrl?: string | null
  iconUrl?: string
  metaSource?: string
  isToken2022?: boolean
  existingT22FeeBps?: number
  isWrapVault?: boolean
  wrapDepth?: number
  nextWrapDepth?: number
  wrappable?: boolean
  unsupportedReasons?: string[]
  error?: string
}

const DEFAULT_FORGE_ASSETS: readonly DefaultForgeAsset[] = [
  { symbol: 'toroSOL', coinTag: 'TORO', wrapSymbol: 'xTORO', wrapName: 'Turbo toroSOL', mint: CHAIN.TORO_MINT, tag: 'flagship', wrapDepth: 1, colors: ['#FF8FB1', '#F06292'] },
  { symbol: 'SOL', coinTag: 'SOL', wrapSymbol: 'xSOL', wrapName: 'Turbo SOL', mint: CHAIN.WSOL_MINT, tag: 'native', wrapDepth: 1, colors: ['#9945FF', '#14F195'] },
  { symbol: 'jitoSOL', coinTag: 'JITO', wrapSymbol: 'xJITO', wrapName: 'Turbo jitoSOL', mint: CHAIN.JITOSOL_MINT, tag: 'lst', wrapDepth: 1, colors: ['#7AD8B0', '#3FA57A'] },
  { symbol: 'USDC', coinTag: 'USDC', wrapSymbol: 'xUSDC', wrapName: 'Turbo USDC', mint: CHAIN.USDC_MINT, tag: 'stable', wrapDepth: 1, colors: ['#7FB2FF', '#3D7BE0'] },
  { symbol: 'BONK', coinTag: 'BONK', wrapSymbol: 'xBONK', wrapName: 'Turbo BONK', mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', tag: 'meme', wrapDepth: 1, colors: ['#FFB03A', '#FF7849'] },
  { symbol: 'mSOL', coinTag: 'MSOL', wrapSymbol: 'xmSOL', wrapName: 'Turbo mSOL', mint: CHAIN.MSOL_MINT, tag: 'lst', wrapDepth: 1, colors: ['#6DD5FA', '#2980B9'] },
  { symbol: 'INF', coinTag: 'INF', wrapSymbol: 'xINF', wrapName: 'Turbo INF', mint: CHAIN.INF_MINT, tag: 'lst', wrapDepth: 1, colors: ['#B5A8FF', '#7B68EE'] },
  { symbol: 'jupSOL', coinTag: 'JUP', wrapSymbol: 'xJUP', wrapName: 'Turbo jupSOL', mint: CHAIN.JUPSOL_MINT, tag: 'lst', wrapDepth: 1, colors: ['#9BE15D', '#00B894'] },
  { symbol: 'bSOL', coinTag: 'BSOL', wrapSymbol: 'xbSOL', wrapName: 'Turbo bSOL', mint: CHAIN.BSOL_MINT, tag: 'lst', wrapDepth: 1, colors: ['#FFD15C', '#F39C12'] },
  { symbol: 'hSOL', coinTag: 'HSOL', wrapSymbol: 'xhSOL', wrapName: 'Turbo hSOL', mint: CHAIN.HSOL_MINT, tag: 'lst', wrapDepth: 1, colors: ['#FFB085', '#FF6B6B'] },
]

const ICONIC_COINS_COUNT = 5

interface MemePresetSpec {
  id: Exclude<DegenPresetId, 'custom'>
  label: string
  badge: string
  mintBurnBps: number
  t22Bps: number
  burnShareBps: number
  antiBot: boolean
}

const MEME_PRESETS: readonly MemePresetSpec[] = [
  { id: 'pure-1-1', label: 'pure 1:1', badge: '0.5% burn', mintBurnBps: 0, t22Bps: 50, burnShareBps: 6000, antiBot: true },
  { id: 'chill', label: 'chill', badge: '1% burn', mintBurnBps: 25, t22Bps: 100, burnShareBps: 6000, antiBot: true },
  { id: 'spicy-10', label: 'spicy', badge: '10% burn', mintBurnBps: 100, t22Bps: 1000, burnShareBps: 9000, antiBot: true },
  { id: 'ponzi-25', label: 'ponzi', badge: '25% burn', mintBurnBps: 0, t22Bps: 2500, burnShareBps: 10000, antiBot: false },
  { id: 'nuclear-50', label: 'nuclear', badge: '50% burn', mintBurnBps: 0, t22Bps: 5000, burnShareBps: 10000, antiBot: false },
  { id: 'full-send-90', label: 'full send', badge: '90% burn', mintBurnBps: 0, t22Bps: 9000, burnShareBps: 10000, antiBot: false },
]

// Smooth non-linear slider mapping: steps 0..40 -> 0..10% (0.25% precision), steps 41..129 -> 11..99% (1% steps)
function sliderPosToBps(pos: number, maxBps: number): number {
  const clamped = Math.max(0, Math.round(pos))
  const bps = clamped <= 40 ? clamped * 25 : 1000 + (clamped - 40) * 100
  return Math.min(maxBps, bps)
}

function bpsToSliderPos(bps: number, maxBps: number): number {
  const safe = Math.max(0, Math.min(maxBps, Math.round(bps)))
  if (safe <= 1000) return Math.round(safe / 25)
  return 40 + Math.round((safe - 1000) / 100)
}

const STORY_STEPS: ReadonlyArray<{ cap: string; em?: string; suffix?: string; ph: number; note?: string }> = [
  { cap: 'any coin.', ph: 0 },
  { cap: 'wrap it.', ph: 1 },
  { cap: 'moves ', em: 'burn', suffix: '.', ph: 2 },
  { cap: 'pot stays.', ph: 3 },
  { cap: 'your slice ', em: 'grows', suffix: '.', ph: 4 },
  { cap: 'never down.', ph: 5, note: 'counted in the coin, not dollars' },
  { cap: 'unwrap anytime.', ph: 6 },
  { cap: 'your turn.', ph: 4 },
]

const STORY_CYCLE_TICKERS = ['TORO', 'JITO', 'MSOL', 'SOL', 'USDC'] as const

function fmtPct(bps: number): string {
  const pct = bps / 100
  if (Number.isInteger(pct)) return `${pct}%`
  return `${pct.toFixed(pct * 10 === Math.round(pct * 10) ? 1 : 2)}%`
}

function symShort(s: string): string {
  const clean = s.replace(/[^A-Za-z0-9]/g, '')
  if (!clean) return 'TOK'
  return clean.length > 4 ? clean.slice(0, 3).toUpperCase() : clean.toUpperCase()
}

function autoWrapMeta(sym: string): { wrapSymbol: string; wrapName: string; coinTag: string } {
  const clean = sym.replace(/[^A-Za-z0-9]/g, '').slice(0, 7) || 'MEME'
  const lower = clean.toLowerCase()
  const known = DEFAULT_FORGE_ASSETS.find((a) => a.symbol.toLowerCase() === lower)
  if (known) return { wrapSymbol: known.wrapSymbol, wrapName: known.wrapName, coinTag: known.coinTag }
  const upper = clean.length <= 5 ? clean.toUpperCase() : clean
  return {
    wrapSymbol: `x${upper}`.slice(0, 10),
    wrapName: `Turbo ${clean}`.slice(0, 32),
    coinTag: symShort(clean),
  }
}

function calcFloorLiftStats(args: {
  mintFeeBps: number
  burnFeeBps: number
  t22Bps: number
  burnShareBps: number
  creatorCutBps: number
}) {
  const isPinocchioHigh = args.t22Bps > 1000
  const topCutBps = isPinocchioHigh ? 0 : Math.min(4000, 1000 + 150 + args.creatorCutBps)
  const netRemainder = Math.max(0, 1 - topCutBps / 10_000)
  const effectiveBurnShare = isPinocchioHigh ? 1.0 : args.burnShareBps / 10_000
  const effectiveBurnFrac = Math.min(0.95, (args.t22Bps / 10_000) * netRemainder * effectiveBurnShare)
  const retainPer1x = Math.max(0.05, 1 - effectiveBurnFrac)
  const avgMintBurnRetention = (args.mintFeeBps + args.burnFeeBps) / 20_000
  const floorLift1x = Math.min(99_999, ((1 + avgMintBurnRetention) / retainPer1x - 1) * 100)
  const floorLift10x = Math.min(99_999, ((1 + avgMintBurnRetention) / Math.pow(retainPer1x, 10) - 1) * 100)
  const rtFrac = 1 - (1 - args.mintFeeBps / 10_000) * (1 - args.burnFeeBps / 10_000)
  const roundTripPct = rtFrac * 100
  const breakEvenPct = rtFrac >= 0.99 ? 9900 : (1 / (1 - rtFrac) - 1) * 100
  return {
    floorLift1x,
    floorLift10x,
    projectedRatio10x: Math.min(99.99, 1 + floorLift10x / 100),
    roundTripPct,
    breakEvenPct,
    effectiveBurnPct: effectiveBurnFrac * 100,
    protocolAndLpPct: isPinocchioHigh ? 0 : Math.max(0, 100 - (1 - topCutBps / 10_000) * (args.burnShareBps / 100)),
  }
}

function readInitialForgeParams(initialMode: 'lst' | 'wrap', initialUnderlying: string) {
  const fallback = {
    mode: initialMode,
    underlying: isLikelyPubkey(initialUnderlying) ? initialUnderlying : CHAIN.TORO_MINT,
    preset: 'spicy-10' as DegenPresetId,
    mintBurnBps: 100,
    lstMintBps: 100,
    lstBurnBps: 100,
    t22Bps: 1000,
    burnShareBps: 9000,
    antiBot: true,
    feeMode: 'AutoTwap' as FeeLeverModeKey,
    creatorCutBps: 0,
    bootstrapPool: false,
    symbol: initialMode === 'wrap' ? 'xTORO' : 'apexSOL',
    name: initialMode === 'wrap' ? 'Turbo toroSOL' : 'Apex Toro SOL',
    seedSol: '0.1',
  }
  if (typeof window === 'undefined') return fallback
  try {
    const qs = new URLSearchParams(window.location.search)
    const qMode = (qs.get('mode') || '').toLowerCase()
    const mode: 'lst' | 'wrap' = qMode === 'lst' ? 'lst' : initialMode
    const qU = (qs.get('mint') || qs.get('u') || qs.get('underlying') || '').trim()
    const underlying = isLikelyPubkey(qU) ? qU : fallback.underlying
    const matchedAsset = DEFAULT_FORGE_ASSETS.find((a) => a.mint === underlying)

    const qPreset = (qs.get('vibe') || qs.get('p') || '').toLowerCase()
    const foundPreset = MEME_PRESETS.find((p) => p.id === qPreset)
    const preset: DegenPresetId = foundPreset ? foundPreset.id : qPreset === 'custom' ? 'custom' : 'spicy-10'

    const clampInt = (key: string, min: number, max: number, def: number) => {
      const raw = qs.get(key)
      if (raw === null || raw === '') return def
      const n = Number(raw)
      return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : def
    }

    const baseMb = foundPreset ? foundPreset.mintBurnBps : 100
    const baseT22 = foundPreset ? foundPreset.t22Bps : 1000
    const baseBurn = foundPreset ? foundPreset.burnShareBps : 9000

    const maxT22 = mode === 'lst' ? 9500 : 9900
    const feeParam = qs.get('fee') ?? qs.get('mb')
    const mintBurnBps = feeParam !== null ? Math.max(0, Math.min(1000, Math.round(Number(feeParam) || baseMb))) : baseMb
    const lstMintBps = clampInt('mf', 0, 9500, mode === 'lst' && feeParam !== null ? Math.min(9500, Math.round(Number(feeParam) || baseMb)) : baseMb)
    const lstBurnBps = clampInt('bf', 0, 9500, lstMintBps)
    const t22Bps = clampInt('t22', 0, maxT22, baseT22)
    const burnShareBps = clampInt('burn', 5000, 10000, baseBurn)
    const creatorCutBps = clampInt('creator', 0, 2000, clampInt('cc', 0, 2000, 0))
    const antiBot = qs.get('ab') === '0' ? false : t22Bps <= 1000
    const fmRaw = (qs.get('fm') || '').toLowerCase()
    const feeMode: FeeLeverModeKey = fmRaw === 'locked' || fmRaw === 'creatorset' ? 'CreatorSet' : fmRaw === 'hybrid' ? 'Hybrid' : 'AutoTwap'
    const bootstrapPool = qs.get('pool') === '1'
    const symbol = (qs.get('sym') || '').trim().slice(0, 10) || (mode === 'wrap' ? matchedAsset?.wrapSymbol || 'xTORO' : 'apexSOL')
    const name = (qs.get('name') || '').trim().slice(0, 32) || (mode === 'wrap' ? matchedAsset?.wrapName || 'Turbo toroSOL' : 'Apex Toro SOL')
    const seedSol = (qs.get('amount') || '').trim() || '0.1'

    return {
      mode,
      underlying,
      preset,
      mintBurnBps,
      lstMintBps,
      lstBurnBps,
      t22Bps,
      burnShareBps,
      antiBot,
      feeMode,
      creatorCutBps,
      bootstrapPool,
      symbol,
      name,
      seedSol,
    }
  } catch {
    return fallback
  }
}

/* ---------- Live Animated Mint-Bowl Pot Scene ---------- */
const potXY = (i: number): [number, number] => [29 + (i % 4) * 14, 63 + Math.floor(i / 4) * 10]
// Centered symmetric 2-row coin grid above mint bowl (both row 0 & row 1 centered on x=50%)
const looseXY = (i: number): [number, number] => {
  const row = Math.floor(i / 6)
  const col = i % 6
  return row === 0 ? [15 + col * 14, 12] : [17.5 + col * 13, 27]
}
const rowXY = (k: number, m: number): [number, number] => [50 + (k - (m - 1) / 2) * 7.4, 31]

function PotScene({
  coinTag,
  coinMint,
  customCoinImgSrc,
  wrapSym,
  phase,
  burnCount,
  targetRatio,
  showChart,
}: {
  coinTag: string
  coinMint?: string
  customCoinImgSrc?: string | null
  wrapSym: string
  phase: number
  burnCount: number
  targetRatio: number
  showChart?: boolean
}) {
  const [coinImgErr, setCoinImgErr] = useState(false)
  useEffect(() => {
    setCoinImgErr(false)
  }, [coinMint, customCoinImgSrc])
  const coinIconSrc =
    customCoinImgSrc ||
    (coinMint && coinMint.length >= 32 ? `/api/token-icon/${encodeURIComponent(coinMint)}` : null)
  const burned = phase >= 2
  const out = phase === 6
  const safeBurn = Math.max(1, Math.min(7, burnCount))
  const burnSet = useMemo(() => {
    const order = [1, 4, 7, 10, 2, 6, 9]
    return new Set(order.slice(0, safeBurn))
  }, [safeBurn])

  const aliveIdx = useMemo(() => {
    const arr: number[] = []
    for (let i = 0; i < 12; i++) {
      if (!(burned && burnSet.has(i))) arr.push(i)
    }
    return arr
  }, [burned, burnSet])

  const rawMeter = phase < 2 ? 1.0 : targetRatio
  const animMeter = useAnimatedNumber(rawMeter, 520)

  const outCoinsText = Math.min(9.99, targetRatio).toFixed(2)
  const remainPotText = Math.max(1, 12 - targetRatio).toFixed(1)

  return (
    <div className="cc-pot-scene" aria-hidden="true">
      {!showChart ? (
        <>
          <div className={`cc-bowl ${phase === 3 ? 'glow' : ''}`} />
          <div className={`cc-pot-tag t-pot ${phase === 0 ? 'hide' : ''}`}>
            pot <b>{out ? remainPotText : '12'}</b> <span>{coinTag}</span>
          </div>
          <div className={`cc-pot-tag t-chip ${phase === 0 ? 'hide' : ''}`}>
            <b>{phase < 2 ? 12 : out ? Math.max(1, aliveIdx.length - 1) : aliveIdx.length}</b> {wrapSym}
          </div>
          <div className={`cc-pot-tag t-out ${!out ? 'hide' : ''}`}>
            <b>{outCoinsText}</b> {coinTag} out
          </div>

          {Array.from({ length: 12 }, (_, i) => {
            const [lx, ly] =
              phase === 0
                ? looseXY(i)
                : out && i === 11
                  ? [84, 9]
                  : out && i === 10
                    ? [74, 9]
                    : potXY(i)
            return (
              <div
                key={`coin-${i}`}
                className={`cc-coin ${out && i === 10 ? 'half' : ''} ${coinIconSrc && !coinImgErr ? 'has-img' : ''}`}
                style={{
                  left: `${lx}%`,
                  top: `${ly}%`,
                  transitionDelay: phase === 1 ? `${i * 35}ms` : '0ms',
                }}
              >
                {coinIconSrc && !coinImgErr ? (
                  <img
                    src={coinIconSrc}
                    alt={coinTag}
                    className="cc-coin-img"
                    loading="lazy"
                    decoding="async"
                    onError={() => setCoinImgErr(true)}
                  />
                ) : (
                  coinTag
                )}
              </div>
            )
          })}

          {Array.from({ length: 12 }, (_, i) => {
            const isBurning = burned && burnSet.has(i)
            const alivePos = aliveIdx.indexOf(i)
            const isExitChip = out && alivePos === aliveIdx.length - 1
            const m = out ? Math.max(1, aliveIdx.length - 1) : aliveIdx.length
            const [cx, cy] =
              phase === 0 || isBurning
                ? rowXY(i, 12)
                : isExitChip
                  ? [64, 9]
                  : rowXY(alivePos, m)
            return (
              <div
                key={`chip-${i}`}
                className={`cc-chipk ${phase === 0 ? 'gone' : isBurning ? 'burn' : ''}`}
                style={{
                  left: `${cx}%`,
                  top: `${cy}%`,
                  transitionDelay: phase === 2 && !isBurning ? '520ms' : '0ms',
                }}
              />
            )
          })}

          <div
            className={`cc-meter ${phase === 0 ? 'hide' : ''}`}
            style={{ transform: `translate(-50%, 100%) scale(${phase === 4 ? 1.18 : 1})` }}
          >
            <span className="cc-meter-num">{animMeter.toFixed(2)}</span>
            <span className="cc-meter-unit">
              {coinTag} / {wrapSym}
            </span>
          </div>
        </>
      ) : (
        <svg className="cc-story-chart" viewBox="0 0 400 400" role="img" aria-label="Floor backing only steps up">
          <line x1="40" y1="330" x2="390" y2="330" stroke="#C2A98E" strokeDasharray="4 6" />
          <text x="0" y="334" className="cc-chart-txt">1.00</text>
          <text x="0" y="94" className="cc-chart-txt">{targetRatio.toFixed(2)}</text>
          <path
            className="cc-story-line"
            d="M40 330 H90 V298 H150 V262 H200 V240 H215 V196 H275 V150 H320 V120 H345 V90 H390"
            fill="none"
            stroke="#F06292"
            strokeWidth="6"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
          <circle cx="390" cy="90" r="9" fill="#F06292" />
          <text x="40" y="370" className="cc-chart-txt">per {wrapSym}, over time</text>
        </svg>
      )}
    </div>
  )
}

/* ---------- Live Stair-Step Floor SVG Chart inside Recipe Facts ---------- */
function StairFloorChart({ baseSym, wrapSym, targetRatio }: { baseSym: string; wrapSym: string; targetRatio: number }) {
  const W = 420
  const H = 122
  const pad = 42
  const lo = 1.0
  const hi = Math.max(1.04, targetRatio) + Math.max(0.02, (targetRatio - 1) * 0.14)
  const y = (v: number) => H - 22 - ((v - lo) / (hi - lo)) * (H - 36)
  const step1 = 1 + (targetRatio - 1) * 0.22
  const step2 = 1 + (targetRatio - 1) * 0.56
  const x0 = pad
  const x1 = pad + (W - pad - 14) * 0.28
  const x2 = pad + (W - pad - 14) * 0.62
  const x3 = W - 14
  const d = `M${x0} ${y(1)} H${x1} V${y(step1)} H${x2} V${y(step2)} H${x3 - 34} V${y(targetRatio)} H${x3}`

  return (
    <svg
      className="cc-stair-svg"
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label={`${baseSym} per ${wrapSym}: 1.00 start to ${targetRatio.toFixed(2)} at 10x volume`}
    >
      <line x1={pad} y1={y(1)} x2={x3} y2={y(1)} stroke="#C2A98E" strokeDasharray="4 6" />
      <text x="0" y={y(1) + 4} className="cc-chart-txt">1.00</text>
      <text x="0" y={Math.max(14, y(targetRatio) + 4)} className="cc-chart-txt">
        {targetRatio.toFixed(2)}
      </text>
      <path d={d} fill="none" stroke="#F06292" strokeWidth="3.5" strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={x3} cy={y(targetRatio)} r="5.5" fill="#F06292" />
      <text x={x0} y={H - 4} className="cc-chart-txt">launch 1:1</text>
      <text x={x2 - 18} y={H - 4} className="cc-chart-txt">0 drops</text>
      <text x={x3 - 48} y={H - 4} className="cc-chart-txt">10x vol</text>
    </svg>
  )
}

export function CreateLaunchpadView(props: CreateLaunchpadViewProps) {
  const {
    initialMode,
    initialUnderlying,
    assets = [],
    rigs = [],
    events = [],
    walletAddress,
    walletConnected,
    onOpenConnectWallet,
    onConnectOneTap,
    onRequestWalletLaunch,
    onSignAndBroadcast,
    onSignAndBroadcastBatch,
    onRefreshBalances,
    onRefreshAssets,
    onNavigateToken,
    toroNavSol,
    solUsd,
  } = props

  const init = useMemo(() => readInitialForgeParams(initialMode, initialUnderlying), [initialMode, initialUnderlying])
  const [subRoute, setSubRoute] = useState<WrapSubRoute>(() => parseWrapSubRoute())

  useEffect(() => {
    if (typeof window === 'undefined') return undefined
    const sync = () => setSubRoute(parseWrapSubRoute())
    window.addEventListener('popstate', sync)
    window.addEventListener('hashchange', sync)
    return () => {
      window.removeEventListener('popstate', sync)
      window.removeEventListener('hashchange', sync)
    }
  }, [])

  const goSubRoute = useCallback((next: WrapSubRoute) => {
    setSubRoute(next)
    if (typeof window !== 'undefined') {
      const nextUrl = serializeWrapSubRoute(next)
      if (window.location.pathname + window.location.search + window.location.hash !== nextUrl) {
        window.history.pushState(null, '', nextUrl)
      }
      window.scrollTo({ top: 0, behavior: 'smooth' })
    }
  }, [])

  const deadMintsSet = useMemo(() => {
    const s = new Set<string>()
    for (const a of assets) {
      if (a?.mint && !isLivePlayableAsset(a)) s.add(a.mint)
    }
    return s
  }, [assets])

  const wrapStream = useWrapLaunchpadStream({
    fallbackNavSol: toroNavSol,
    fallbackSolUsd: solUsd,
    recentProtocolEvents: events,
    deadMints: deadMintsSet,
    onNewLaunch: () => onRefreshAssets?.(),
  })

  // Strictly LIVE PLAYABLE COINS ONLY across all /wrap* views (SP12tWFx, 62sN5ruW, Fwd8W2RJ; ZERO dead 62c8kgj1 coins! #1132)
  const liveDishes = useMemo(() => {
    const mapped = assets
      .filter((a) => isLivePlayableAsset(a, wrapStream.freshMints))
      .map((a) => assetToDish(a, wrapStream.navSol || toroNavSol, wrapStream.freshMints))
      .filter((d) => d.isLiveExecutable)
    if (!mapped.some((d) => d.mint === CHAIN.TORO_MINT)) {
      mapped.unshift(
        assetToDish(
          {
            mint: CHAIN.TORO_MINT,
            symbol: 'toroSOL',
            name: 'toroSOL',
            kind: 'TOROSOL',
            underlyingMint: CHAIN.WSOL_MINT,
            torosolPool: CHAIN.ORCA_SOL_POOL,
            aggroPreset: 'MostAggro',
            feeMode: 'AutoTwap',
            currentFeeBps: 500,
            navFloorSol: wrapStream.navSol || toroNavSol || 3.285,
            spotPriceSol: wrapStream.navSol || toroNavSol || 3.285,
            premiumBps: 0,
            tvlSol: 20,
            vol24hUsd: 0,
            totalBurned: 1.62,
            totalToroSolBurned: 1.62,
            creator: '',
            createdSlot: 0,
            liveOnChain: true,
            playableNow: true,
          },
          wrapStream.navSol || toroNavSol,
          wrapStream.freshMints,
        ),
      )
    }
    return mapped.sort(
      (a, b) => (b.isNewStreamed ? 1 : 0) - (a.isNewStreamed ? 1 : 0) || b.boostPct - a.boostPct,
    )
  }, [assets, wrapStream.navSol, wrapStream.freshMints, toroNavSol])

  const matchedLiveDish = useMemo(() => {
    if (!subRoute.mint) return liveDishes[0] ?? null
    return (
      liveDishes.find((d) => d.mint === subRoute.mint || d.mint.startsWith(subRoute.mint!)) ??
      null
    )
  }, [liveDishes, subRoute.mint])

  // Direct on-chain resolver for newly launched / Fwd8W2RJ / uncached coins on /wrap/coin/:mint
  // NEVER silently falls back to flagship toroSOL!
  const [directCoinDish, setDirectCoinDish] = useState<LaunchpadDish | null>(null)
  const [directCoinLoading, setDirectCoinLoading] = useState<boolean>(false)
  const [directCoinNotFound, setDirectCoinNotFound] = useState<boolean>(false)

  useEffect(() => {
    if (subRoute.tab !== 'coin' || !subRoute.mint) {
      setDirectCoinDish(null)
      setDirectCoinLoading(false)
      setDirectCoinNotFound(false)
      return undefined
    }
    if (matchedLiveDish) {
      setDirectCoinDish(null)
      setDirectCoinLoading(false)
      setDirectCoinNotFound(false)
      return undefined
    }
    const targetMint = subRoute.mint.trim()
    if (!isLikelyPubkey(targetMint)) {
      setDirectCoinDish(null)
      setDirectCoinLoading(false)
      setDirectCoinNotFound(true)
      return undefined
    }
    const ctrl = new AbortController()
    setDirectCoinLoading(true)
    setDirectCoinNotFound(false)
    setDirectCoinDish(null)
    void (async () => {
      try {
        // Render immediately on first response (mint-info OR prepare-wrap-trade) without waiting for the slower one!
        let latestInfo: DirectCoinMintInfo | null = null
        let latestQuote: DirectCoinQuoteInfo | null = null
        const publishIfReady = () => {
          if (ctrl.signal.aborted) return
          const built = buildDirectCoinDish(targetMint, latestInfo, latestQuote)
          if (built) {
            setDirectCoinDish(built)
            setDirectCoinNotFound(false)
            setDirectCoinLoading(false)
          }
        }
        const infoP = fetch(`/api/mint-info?mint=${encodeURIComponent(targetMint)}`, { signal: ctrl.signal })
          .then((r) => r.json() as Promise<DirectCoinMintInfo>)
          .then((d) => {
            latestInfo = d
            publishIfReady()
            return d
          })
          .catch(() => null)
        const quoteP = fetch('/api/prepare-wrap-trade', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'cook', mint: targetMint, quoteOnly: true }),
          signal: ctrl.signal,
        })
          .then((r) => r.json() as Promise<DirectCoinQuoteInfo>)
          .then((d) => {
            latestQuote = d
            publishIfReady()
            return d
          })
          .catch(() => null)
        await Promise.all([infoP, quoteP])
        if (ctrl.signal.aborted) return
        const finalBuilt = buildDirectCoinDish(targetMint, latestInfo, latestQuote)
        if (finalBuilt) {
          setDirectCoinDish(finalBuilt)
          setDirectCoinNotFound(false)
        } else {
          setDirectCoinDish(null)
          setDirectCoinNotFound(true)
        }
      } catch {
        if (!ctrl.signal.aborted) {
          setDirectCoinDish(null)
          setDirectCoinNotFound(true)
        }
      } finally {
        if (!ctrl.signal.aborted) setDirectCoinLoading(false)
      }
    })()
    return () => ctrl.abort()
  }, [subRoute.tab, subRoute.mint, matchedLiveDish])

  const activeCoinDish = matchedLiveDish ?? directCoinDish

  const [mode, setMode] = useState<'lst' | 'wrap'>(init.mode)
  const [underlyingMint, setUnderlyingMint] = useState<string>(init.underlying)
  const [customMintInput, setCustomMintInput] = useState<string>(() =>
    DEFAULT_FORGE_ASSETS.some((a) => a.mint === init.underlying) ? '' : init.underlying,
  )
  const [preset, setPreset] = useState<DegenPresetId>(init.preset)
  const [mintBurnBps, setMintBurnBps] = useState<number>(init.mintBurnBps)
  const [lstMintBps, setLstMintBps] = useState<number>(init.lstMintBps)
  const [lstBurnBps, setLstBurnBps] = useState<number>(init.lstBurnBps)
  const [t22Bps, setT22Bps] = useState<number>(init.t22Bps)
  const [burnShareBps, setBurnShareBps] = useState<number>(init.burnShareBps)
  const [antiBot, setAntiBot] = useState<boolean>(init.antiBot)
  const [feeMode, setFeeMode] = useState<FeeLeverModeKey>(init.feeMode)
  const [creatorCutBps, setCreatorCutBps] = useState<number>(init.creatorCutBps)
  const [bootstrapPool, setBootstrapPool] = useState<boolean>(init.bootstrapPool)
  const [symbol, setSymbol] = useState<string>(init.symbol)
  const [name, setName] = useState<string>(init.name)
  const [seedSol, setSeedSol] = useState<string>(init.seedSol)
  const [showMoreCoins, setShowMoreCoins] = useState<boolean>(false)
  const [showKnobs, setShowKnobs] = useState<boolean>(false)

  // Launchpad Metadata + Image / Animated GIF Uploader state (#1077)
  const [mediaFile, setMediaFile] = useState<File | null>(null)
  const [mediaPreviewUrl, setMediaPreviewUrl] = useState<string | null>(null)
  const [mediaIsGif, setMediaIsGif] = useState<boolean>(false)
  const [mediaUrlInput, setMediaUrlInput] = useState<string>('')
  const [showMediaUrlBox, setShowMediaUrlBox] = useState<boolean>(false)
  const [mediaDragOver, setMediaDragOver] = useState<boolean>(false)
  const [mediaErr, setMediaErr] = useState<string | null>(null)
  const [showSocials, setShowSocials] = useState<boolean>(false)
  const [bioDesc, setBioDesc] = useState<string>('')
  const [socialX, setSocialX] = useState<string>('')
  const [socialTg, setSocialTg] = useState<string>('')
  const [socialWeb, setSocialWeb] = useState<string>('')
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  // Live SOL balance for `max` pill on Launch Studio seed SOL input (#1083)
  const [walletSolBal, setWalletSolBal] = useState<number | null>(null)
  const [pendingSeedMax, setPendingSeedMax] = useState<boolean>(false)
  useEffect(() => {
    if (!walletConnected || !walletAddress) {
      setWalletSolBal(null)
      return undefined
    }
    const ctrl = new AbortController()
    fetch(`/api/wallet-balance?owner=${encodeURIComponent(walletAddress)}`, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((json: any) => {
        if (!ctrl.signal.aborted && Number.isFinite(Number(json?.solBalance))) {
          setWalletSolBal(Number(json.solBalance))
        }
      })
      .catch(() => {})
    return () => ctrl.abort()
  }, [walletConnected, walletAddress])

  useEffect(() => {
    if (!pendingSeedMax || walletSolBal === null) return
    const spendable = Math.max(0.01, Number((walletSolBal - 0.01).toFixed(4)))
    if (walletSolBal > 0.015) setSeedSol(String(spendable))
    setPendingSeedMax(false)
  }, [pendingSeedMax, walletSolBal])

  const handlePickMediaFile = useCallback((file: File | null) => {
    setMediaErr(null)
    if (!file) return
    const okTypes = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
    if (!okTypes.includes(file.type)) {
      setMediaErr('PNG, JPG, WEBP, or animated GIF only (no SVG)')
      return
    }
    if (file.size > 1_572_864) {
      setMediaErr('Max image/GIF size is 1.5 MB')
      return
    }
    setMediaFile(file)
    setMediaUrlInput('')
    setMediaIsGif(file.type === 'image/gif')
    // Preserve raw animated GIF object URL untouched (NEVER canvas-flatten!)
    const objUrl = URL.createObjectURL(file)
    setMediaPreviewUrl((prev) => {
      if (prev && prev.startsWith('blob:')) URL.revokeObjectURL(prev)
      return objUrl
    })
  }, [])

  const clearUploadedMedia = useCallback(() => {
    setMediaFile(null)
    setMediaIsGif(false)
    setMediaUrlInput('')
    setMediaErr(null)
    setMediaPreviewUrl((prev) => {
      if (prev && prev.startsWith('blob:')) URL.revokeObjectURL(prev)
      return null
    })
  }, [])

  const applyPastedMediaUrl = useCallback((rawUrl: string) => {
    setMediaUrlInput(rawUrl)
    setMediaErr(null)
    const trimmed = rawUrl.trim()
    if (!trimmed) {
      setMediaPreviewUrl(null)
      setMediaIsGif(false)
      return
    }
    if (!/^https:\/\/.+/i.test(trimmed)) return
    setMediaFile(null)
    setMediaIsGif(/\.gif(\?|$)/i.test(trimmed))
    setMediaPreviewUrl(`/api/img-proxy?url=${encodeURIComponent(trimmed)}`)
  }, [])

  // LMGTFY-style animated cursor `?how` / `/wrap/how` tour state (#1084..#1087)
  const initialHow = useMemo(() => readHowStepFromUrl(), [])
  const [howTourOpen, setHowTourOpen] = useState<boolean>(initialHow.open)
  const [howTourInitialStep, setHowTourInitialStep] = useState<number>(initialHow.stepIdx)

  const openHowTour = useCallback(() => {
    setHowTourInitialStep(0)
    setHowTourOpen(true)
    if (typeof window !== 'undefined') {
      const u = new URL(window.location.href)
      if (!u.pathname.startsWith('/wrap/how')) {
        u.searchParams.set('how', '1')
        window.history.pushState(null, '', u.pathname + '?' + u.searchParams.toString())
      }
    }
  }, [])

  const closeHowTour = useCallback(() => {
    setHowTourOpen(false)
    if (typeof window !== 'undefined') {
      const u = new URL(window.location.href)
      if (u.pathname.startsWith('/wrap/how')) {
        window.history.replaceState(null, '', '/wrap')
      } else if (u.searchParams.has('how')) {
        u.searchParams.delete('how')
        const qs = u.searchParams.toString()
        window.history.replaceState(null, '', u.pathname + (qs ? `?${qs}` : ''))
      }
    }
  }, [])

  const syncHowStepToUrl = useCallback((step1Based: number) => {
    if (typeof window === 'undefined') return
    const u = new URL(window.location.href)
    if (u.pathname.startsWith('/wrap/how')) {
      const target = step1Based > 1 ? `/wrap/how/${step1Based}` : '/wrap/how'
      if (u.pathname !== target) window.history.replaceState(null, '', target)
    } else if (u.searchParams.has('how')) {
      u.searchParams.set('how', String(step1Based))
      const next = u.pathname + '?' + u.searchParams.toString()
      if (window.location.pathname + window.location.search !== next) {
        window.history.replaceState(null, '', next)
      }
    }
  }, [])

  // Prefill launch studio when navigating to /wrap/launch?mint=<ca>
  useEffect(() => {
    const pre = subRoute.prefillMint
    if (!pre || !isLikelyPubkey(pre)) return
    setMode('wrap')
    const known = DEFAULT_FORGE_ASSETS.find((a) => a.mint === pre)
    if (known) {
      setUnderlyingMint(known.mint)
      setCustomMintInput('')
      setMintInfo(null)
      setSymbol(known.wrapSymbol)
      setName(known.wrapName)
    } else {
      setUnderlyingMint(pre)
      setCustomMintInput(pre)
    }
  }, [subRoute.prefillMint])

  // Sync ?how on browser back/forward
  useEffect(() => {
    if (typeof window === 'undefined') return undefined
    const onPop = () => {
      const h = readHowStepFromUrl()
      setHowTourOpen(h.open)
      setHowTourInitialStep(h.stepIdx)
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  const [mintInfo, setMintInfo] = useState<MintInfoSnapshot | null>(null)
  const [mintLookupBusy, setMintLookupBusy] = useState(false)
  const [ctaStage, setCtaStage] = useState<LaunchCtaStage>('idle')
  const [launchStatus, setLaunchStatus] = useState<string | null>(null)
  const [launchErr, setLaunchErr] = useState<string | null>(null)
  const [launchOutcome, setLaunchOutcome] = useState<{
    mint: string
    wrapVaultPda: string
    signatures: string[]
    txBytes: number
    simCu: number
  } | null>(null)
  const [toastMsg, setToastMsg] = useState<string | null>(null)
  const toastTimerRef = useRef<number | null>(null)

  // Live mint-bowl animation loop (phases 1 -> 2 -> 3 -> 4)
  const [heroPhase, setHeroPhase] = useState<number>(2)
  useEffect(() => {
    if (typeof window === 'undefined') return undefined
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      setHeroPhase(4)
      return undefined
    }
    const seq = [1, 2, 3, 4]
    let idx = 1
    const t = window.setInterval(() => {
      idx = (idx + 1) % seq.length
      setHeroPhase(seq[idx]!)
    }, 2400)
    return () => window.clearInterval(t)
  }, [])

  // Interactive 8-step story overlay state
  const [storyOpen, setStoryOpen] = useState(false)
  const [storyStep, setStoryStep] = useState(0)
  const [storyTickerIdx, setStoryTickerIdx] = useState(0)
  const storyPointerX = useRef<number | null>(null)

  useEffect(() => {
    if (!storyOpen || storyStep !== 0) return undefined
    const t = window.setInterval(() => {
      setStoryTickerIdx((i) => (i + 1) % STORY_CYCLE_TICKERS.length)
    }, 800)
    return () => window.clearInterval(t)
  }, [storyOpen, storyStep])

  useEffect(() => {
    if (!storyOpen) return undefined
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setStoryOpen(false)
      else if (e.key === 'ArrowRight' || e.key === ' ' || e.key === 'Enter') {
        e.preventDefault()
        setStoryStep((s) => Math.min(STORY_STEPS.length - 1, s + 1))
      } else if (e.key === 'ArrowLeft') {
        setStoryStep((s) => Math.max(0, s - 1))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [storyOpen])

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg)
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => setToastMsg(null), 1600)
  }, [])

  // Live discovered on-chain wrap candidates for recursive wrap^2 stacking (strictly LIVE 62sN5ruW/Fwd8W2RJ only! #1132)
  const recursiveWrapAssets = useMemo<DefaultForgeAsset[]>(() => {
    const knownMints = new Set(DEFAULT_FORGE_ASSETS.map((a) => a.mint))
    const out: DefaultForgeAsset[] = []
    for (const a of assets) {
      if (!a?.mint || knownMints.has(a.mint) || out.length >= 6) continue
      if (!isLivePlayableAsset(a, wrapStream.freshMints)) continue
      if (a.kind !== 'WRAPPED_SPL_T22' && a.kind !== 'LAUNCHED_LST') continue
      knownMints.add(a.mint)
      const meta = autoWrapMeta(a.symbol || 'WRAP')
      const depth = a.kind === 'WRAPPED_SPL_T22' ? Math.max(1, a.wrapDepth ?? 1) + 1 : 2
      out.push({
        symbol: a.symbol,
        coinTag: meta.coinTag,
        wrapSymbol: meta.wrapSymbol,
        wrapName: meta.wrapName,
        mint: a.mint,
        tag: `wrap^${depth}`,
        wrapDepth: depth,
        colors: ['#FFCBA4', '#FF9A5C'],
      })
    }
    return out
  }, [assets, wrapStream.freshMints])

  const allForgeAssets = useMemo(
    () => [...DEFAULT_FORGE_ASSETS, ...recursiveWrapAssets],
    [recursiveWrapAssets],
  )

  const selectedKnownAsset = useMemo(
    () => allForgeAssets.find((a) => a.mint === underlyingMint) ?? null,
    [allForgeAssets, underlyingMint],
  )

  // Live GET /api/mint-info lookup whenever user pastes ANY custom Solana mint
  useEffect(() => {
    const trimmed = customMintInput.trim()
    if (!isLikelyPubkey(trimmed)) {
      setMintInfo(null)
      setMintLookupBusy(false)
      return undefined
    }
    setUnderlyingMint(trimmed)
    const ctrl = new AbortController()
    setMintLookupBusy(true)
    const t = window.setTimeout(async () => {
      try {
        const res = await fetch(`/api/mint-info?mint=${encodeURIComponent(trimmed)}`, {
          signal: ctrl.signal,
          headers: { Accept: 'application/json' },
        })
        const json = (await res.json()) as MintInfoSnapshot
        if (ctrl.signal.aborted) return
        setMintInfo(json)
        if (json.ok && json.symbol) {
          const auto = autoWrapMeta(json.symbol)
          setSymbol(auto.wrapSymbol)
          setName(auto.wrapName)
        }
      } catch {
        if (!ctrl.signal.aborted) setMintInfo({ ok: false, error: 'Mint lookup failed' })
      } finally {
        if (!ctrl.signal.aborted) setMintLookupBusy(false)
      }
    }, 180)
    return () => {
      window.clearTimeout(t)
      ctrl.abort()
    }
  }, [customMintInput])

  const applyPreset = (spec: MemePresetSpec) => {
    setPreset(spec.id)
    setMintBurnBps(spec.mintBurnBps)
    setLstMintBps(spec.mintBurnBps)
    setLstBurnBps(spec.mintBurnBps)
    setT22Bps(spec.t22Bps)
    setBurnShareBps(spec.burnShareBps)
    setAntiBot(spec.antiBot)
    setHeroPhase(2)
  }

  const selectUnderlyingAsset = (asset: DefaultForgeAsset) => {
    setMode('wrap')
    setUnderlyingMint(asset.mint)
    setCustomMintInput('')
    setMintInfo(null)
    setSymbol(asset.wrapSymbol)
    setName(asset.wrapName)
    setHeroPhase(1)
  }

  const activeMintFeeBps = mode === 'wrap' ? mintBurnBps : lstMintBps
  const activeBurnFeeBps = mode === 'wrap' ? mintBurnBps : lstBurnBps

  const liveStats = useMemo(
    () =>
      calcFloorLiftStats({
        mintFeeBps: activeMintFeeBps,
        burnFeeBps: activeBurnFeeBps,
        t22Bps,
        burnShareBps,
        creatorCutBps,
      }),
    [activeMintFeeBps, activeBurnFeeBps, t22Bps, burnShareBps, creatorCutBps],
  )

  const animLift10x = useAnimatedNumber(liveStats.floorLift10x, 260)
  const animRoundTrip = useAnimatedNumber(liveStats.roundTripPct, 220)
  const animBreakEven = useAnimatedNumber(liveStats.breakEvenPct, 240)
  const animSlot = useAnimatedNumber(wrapStream.slot, 300)
  const liveNavDisplay = wrapStream.navSol || toroNavSol || 3.2851
  const animNav = useAnimatedNumber(liveNavDisplay, 320)

  const baseSym =
    mode === 'lst'
      ? 'SOL'
      : selectedKnownAsset?.symbol || mintInfo?.symbol || shortAddr(underlyingMint, 3)
  const baseCoinTag =
    mode === 'lst'
      ? 'SOL'
      : selectedKnownAsset?.coinTag || (mintInfo?.symbol ? symShort(mintInfo.symbol) : 'COIN')
  const wrapSymClean = symbol.trim() || (mode === 'wrap' ? 'xTORO' : 'apexSOL')
  const burnChipsCount = Math.max(1, Math.min(7, Math.round((t22Bps / 1000) * 6 + 1)))

  const shareConfigUrl = useMemo(() => {
    const origin = typeof window !== 'undefined' ? window.location.origin : 'https://torosol.fun'
    const qs = new URLSearchParams()
    if (mode === 'lst') qs.set('mode', 'lst')
    if (mode === 'wrap' && underlyingMint !== CHAIN.TORO_MINT) qs.set('u', underlyingMint)
    qs.set('p', preset)
    if (mode === 'wrap') {
      qs.set('mb', String(mintBurnBps))
    } else {
      qs.set('mf', String(lstMintBps))
      qs.set('bf', String(lstBurnBps))
    }
    qs.set('t22', String(t22Bps))
    qs.set('burn', String(burnShareBps))
    if (!antiBot) qs.set('ab', '0')
    if (feeMode !== 'AutoTwap') qs.set('fm', feeMode === 'CreatorSet' ? 'locked' : 'hybrid')
    if (creatorCutBps > 0) qs.set('cc', String(creatorCutBps))
    if (bootstrapPool) qs.set('pool', '1')
    if (symbol.trim()) qs.set('sym', symbol.trim())
    if (name.trim()) qs.set('name', name.trim())
    return `${origin}/wrap/launch?${qs.toString()}`
  }, [
    mode,
    underlyingMint,
    preset,
    mintBurnBps,
    lstMintBps,
    lstBurnBps,
    t22Bps,
    burnShareBps,
    antiBot,
    feeMode,
    creatorCutBps,
    bootstrapPool,
    symbol,
    name,
  ])

  const xShareHref = useMemo(() => {
    const origin = typeof window !== 'undefined' ? window.location.origin : 'https://torosol.fun'
    const shareUrl = launchOutcome?.mint ? `${origin}/wrap/coin/${launchOutcome.mint}` : `${origin}/wrap`
    const txLine = launchOutcome?.signatures[0] ? ` · https://solscan.io/tx/${launchOutcome.signatures[0]}` : ''
    const tweet =
      mode === 'wrap'
        ? `just made ${wrapSymClean} (up-only ${baseSym}) on toroSOL: ${fmtPct(t22Bps)} trade burn, locked vault, floor only climbs (+${liveStats.floorLift10x.toFixed(1)}% at 10x vol). make yours in 1 click: ${shareUrl}${txLine}`
        : `just launched ${wrapSymClean} on toroSOL: ${fmtPct(t22Bps)} trade burn, locked SOL vault, floor only climbs (+${liveStats.floorLift10x.toFixed(1)}% at 10x vol). launch yours: ${shareUrl}${txLine}`
    return `https://x.com/intent/tweet?text=${encodeURIComponent(tweet)}`
  }, [
    wrapSymClean,
    baseSym,
    launchOutcome,
    mode,
    t22Bps,
    liveStats.floorLift10x,
  ])

  const emitForgePulse = useCallback(
    (payload: { kind: 'ui_cta' | 'onchain_sim'; action: string; txSig?: string | null; player?: string }) => {
      try {
        void fetch('https://holosol.xyz/pulse/api/ingest', {
          method: 'POST',
          keepalive: true,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            origin: 'torosol.fun',
            kind: payload.kind,
            slot: wrapStream.slot || 0,
            action: payload.action,
            amount: `${wrapSymClean} ${fmtPct(t22Bps)}`,
            evBps: Math.round(liveStats.floorLift10x * 100),
            txSig: payload.txSig ?? null,
            ...(payload.player ? { player: payload.player } : {}),
            source: typeof navigator !== 'undefined' && navigator.webdriver ? 'house' : 'outside',
          }),
        }).catch(() => {})
      } catch {}
    },
    [wrapStream.slot, wrapSymClean, t22Bps, liveStats.floorLift10x],
  )

  const copyText = (val: string, label = 'copied') => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(val).catch(() => {})
    }
    showToast(label)
  }

  const runLaunchWithWallet = useCallback(
    async (activeWallet: ConnectedWallet) => {
      const cleanSym = symbol.trim().slice(0, 10) || (mode === 'wrap' ? 'xTORO' : 'apexSOL')
      const cleanName = name.trim().slice(0, 32) || (mode === 'wrap' ? `Turbo ${cleanSym}` : `${cleanSym} LST`)
      if (mode === 'wrap' && !isLikelyPubkey(underlyingMint)) {
        setLaunchErr('Paste a valid Solana mint address first')
        return
      }
      if (mintInfo && mintInfo.ok && mintInfo.wrappable === false) {
        setLaunchErr(`Mint blocked on 62sN5ruW: ${(mintInfo.unsupportedReasons || []).join(', ')}`)
        return
      }

      setCtaStage('preparing')
      setLaunchErr(null)
      setLaunchOutcome(null)

      try {
        // Upload user-provided PNG/JPG/WebP/animated GIF + bio/socials cleanly via /api/metadata/upload (#1077)
        let uploadedMetaUrl = ''
        let uploadedImgUrl = ''
        const hasCustomMeta = Boolean(
          mediaFile || mediaUrlInput.trim() || bioDesc.trim() || socialX.trim() || socialTg.trim() || socialWeb.trim(),
        )
        if (hasCustomMeta) {
          setLaunchStatus('uploading coin pic / gif & metadata...')
          const fd = new FormData()
          if (mediaFile) fd.append('file', mediaFile)
          else if (mediaUrlInput.trim()) fd.append('imageUrl', mediaUrlInput.trim())
          else {
            const fallbackMint = mode === 'wrap' ? underlyingMint : CHAIN.WSOL_MINT
            fd.append('fallbackImageUrl', `https://torosol.fun/api/token-icon/${fallbackMint}`)
          }
          fd.append('name', cleanName)
          fd.append('symbol', cleanSym)
          fd.append('kind', mode)
          if (mode === 'wrap') fd.append('underlyingMint', underlyingMint)
          if (bioDesc.trim()) fd.append('description', bioDesc.trim())
          if (socialX.trim()) fd.append('twitter', socialX.trim())
          if (socialTg.trim()) fd.append('telegram', socialTg.trim())
          if (socialWeb.trim()) fd.append('website', socialWeb.trim())
          const upRes = await fetch('/api/metadata/upload', { method: 'POST', body: fd })
          const upJson = (await upRes.json()) as { ok?: boolean; error?: string; metadataUrl?: string; imageUrl?: string }
          if (!upRes.ok || !upJson.ok) {
            throw new Error(upJson.error || 'Metadata upload failed')
          }
          uploadedMetaUrl = upJson.metadataUrl || ''
          uploadedImgUrl = upJson.imageUrl || ''
        }

        setLaunchStatus('preparing on-chain launch tx...')
        const res = await fetch('/api/prepare-create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            creator: activeWallet.address,
            mode,
            name: cleanName,
            symbol: cleanSym,
            metadataUrl: uploadedMetaUrl || undefined,
            imageUrl: uploadedImgUrl || undefined,
            description: bioDesc.trim() || undefined,
            underlyingMint: mode === 'wrap' ? underlyingMint : CHAIN.WSOL_MINT,
            aggroPreset: preset,
            feeMode,
            transferFeeBps: t22Bps,
            mintBurnFeeBps: mintBurnBps,
            unwrapFeeBps: mintBurnBps,
            burnShareBps,
            solDepositFeeBps: lstMintBps,
            solWithdrawalFeeBps: lstBurnBps,
            creatorHarvestBps: creatorCutBps,
            referralBps: 25,
            slotRefEnabled: antiBot,
            bootstrapPool,
            seedSol: mode === 'lst' ? Number(seedSol) || 0.1 : 0,
          }),
        })
        const json = (await res.json()) as {
          ok?: boolean
          error?: string
          mint?: string
          launchStatePda?: string
          txBytes?: number
          simulation?: { ok: boolean; err: unknown; unitsConsumed: number } | null
          walletTransactions?: Array<{ step: number; totalSteps: number; label: string; unsignedTxBase64: string; bytes: number }>
        }
        if (!res.ok || !json.ok || !json.walletTransactions?.length) {
          throw new Error(json.error || 'Could not build launch transaction')
        }
        if (json.simulation && !json.simulation.ok) {
          throw new Error(`Pre-flight check failed: ${JSON.stringify(json.simulation.err ?? 'insufficient SOL (~0.04 SOL needed)')}`)
        }

        emitForgePulse({
          kind: 'onchain_sim',
          action: `FORGE_SIM_${cleanSym}`,
          player: shortAddr(activeWallet.address, 4),
        })

        setCtaStage('signing')
        const rawTxs = json.walletTransactions.map((s) => s.unsignedTxBase64)
        let sigs: string[]
        if (onSignAndBroadcastBatch) {
          setLaunchStatus('approve once in your wallet...')
          sigs = await onSignAndBroadcastBatch(rawTxs, activeWallet, (msg) => setLaunchStatus(msg))
        } else {
          if (!onSignAndBroadcast) throw new Error('Wallet signer unavailable')
          if (rawTxs.length > 1) throw new Error('Single-approval batch signer unavailable')
          setLaunchStatus('approve once in your wallet...')
          sigs = [await onSignAndBroadcast(rawTxs[0]!, activeWallet)]
        }

        setCtaStage('confirmed')
        setHeroPhase(3)
        setLaunchStatus(null)
        setLaunchOutcome({
          mint: json.mint || '',
          wrapVaultPda: json.launchStatePda || '',
          signatures: sigs,
          txBytes: json.txBytes || json.walletTransactions[0]!.bytes,
          simCu: json.simulation?.unitsConsumed ?? 0,
        })
        const feeTag = `${fmtPct(t22Bps)} burn${mode === 'wrap' && t22Bps <= 1000 ? ` · ${fmtPct(mintBurnBps)} in/out` : ''}`
        wrapStream.pushTapeItem(
          {
            id: `launch-${(sigs[0] || json.mint || Date.now().toString()).slice(0, 12)}-${Date.now()}`,
            tsMs: Date.now(),
            kind: 'LAUNCH',
            symbol: cleanSym,
            mint: json.mint || CHAIN.TORO_MINT,
            detail: `new coin ${cleanSym} (${feeTag})`,
            badge: 'NEW',
            txSig: sigs[0],
            isFresh: true,
          },
          true,
        )
        void announceWrapEvent({
          kind: 'LAUNCH',
          wrapVault: json.launchStatePda || '',
          wrappedMint: json.mint || '',
          unwrappedMint: mode === 'wrap' ? underlyingMint : CHAIN.WSOL_MINT,
          symbol: cleanSym,
          name: cleanName,
          actor: activeWallet.address,
          txSig: sigs[0] || '',
          backing: 1.0,
          feeSummary: feeTag,
          pulseDetail: `LAUNCHED ${cleanSym} (${feeTag})`,
          imageUrl: uploadedImgUrl || undefined,
          metadataUrl: uploadedMetaUrl || undefined,
        })
        showToast(`launched ${cleanSym}!`)
        void onRefreshBalances?.()
        onRefreshAssets?.()
        window.setTimeout(() => {
          setCtaStage((curr) => (curr === 'confirmed' ? 'idle' : curr))
        }, 3000)
      } catch (e: unknown) {
        setCtaStage('error')
        setLaunchStatus(null)
        setLaunchErr(e instanceof Error ? e.message : 'Launch failed')
        window.setTimeout(() => {
          setCtaStage((curr) => (curr === 'error' ? 'idle' : curr))
        }, 1600)
      }
    },
    [
      symbol,
      name,
      mode,
      underlyingMint,
      mintInfo,
      preset,
      feeMode,
      t22Bps,
      mintBurnBps,
      burnShareBps,
      lstMintBps,
      lstBurnBps,
      creatorCutBps,
      antiBot,
      bootstrapPool,
      seedSol,
      emitForgePulse,
      onSignAndBroadcast,
      onRefreshBalances,
      showToast,
      mediaFile,
      mediaUrlInput,
      bioDesc,
      socialX,
      socialTg,
      socialWeb,
    ],
  )

  const handlePrimaryLaunchClick = async () => {
    setLaunchErr(null)
    setCtaStage('wallet')
    emitForgePulse({
      kind: 'ui_cta',
      action: `FORGE_TAP_${wrapSymClean}`,
      player: walletAddress ? shortAddr(walletAddress, 4) : undefined,
    })

    if (onConnectOneTap) {
      try {
        const connected = await onConnectOneTap()
        if (connected) {
          void runLaunchWithWallet(connected)
          return
        }
      } catch {
        setCtaStage('idle')
        return
      }
    }

    setCtaStage('idle')
    if (onRequestWalletLaunch) {
      onRequestWalletLaunch((pickedWallet) => {
        void runLaunchWithWallet(pickedWallet)
      })
    } else {
      onOpenConnectWallet()
    }
  }

  const ctaBusy = ctaStage === 'wallet' || ctaStage === 'preparing' || ctaStage === 'signing'
  const usesPinocchioEngine = mode === 'wrap' && t22Bps > 1000
  const maxT22Bps = mode === 'lst' ? 9500 : 9900
  const maxSliderPos = bpsToSliderPos(maxT22Bps, maxT22Bps)
  const engineBadgeText =
    mode === 'lst'
      ? t22Bps > 1000 || lstMintBps > 1000 || lstBurnBps > 1000
        ? 'SP12tWFx StakePool · 0..95% fees · 1 approval'
        : 'SP12tWFx + 62sN5ruW · PDA auto-burn · 1 approval'
      : usesPinocchioEngine
        ? 'Fwd8W2RJ Pinocchio · 10.01..99% burn · 100% to floor · 1 tx'
        : '62sN5ruW toro v2 · full knobs + anti-bot · 1 tx'

  const ctaLabel =
    ctaStage === 'confirmed'
      ? `launched ${wrapSymClean}!`
      : ctaStage === 'signing'
        ? 'approve in wallet...'
        : ctaStage === 'preparing'
          ? 'preparing tx...'
          : ctaStage === 'wallet'
            ? 'connecting wallet...'
            : mode === 'wrap'
              ? bootstrapPool && !usesPinocchioEngine
                ? `launch ${wrapSymClean} + pool ->`
                : `launch ${wrapSymClean} ->`
              : `launch ${wrapSymClean} ->`

  const curStory = STORY_STEPS[storyStep] ?? STORY_STEPS[0]!
  const storyCoinTag = storyStep === 0 ? STORY_CYCLE_TICKERS[storyTickerIdx]! : baseCoinTag

  const visibleForgeAssets = useMemo(
    () => (showMoreCoins ? allForgeAssets : allForgeAssets.slice(0, ICONIC_COINS_COUNT)),
    [allForgeAssets, showMoreCoins],
  )

  return (
    <div
      className="cc-world"
      data-sse-live={wrapStream.connected ? '1' : '0'}
      data-sse-ticks={wrapStream.ticks}
      data-live-slot={wrapStream.slot}
      data-wrap-tab={subRoute.tab}
    >
      <div className="cc-bg" aria-hidden="true" />

      {/* STICKY FROSTED-CREAM HEADER */}
      <header className="cc-header">
        <div className="cc-wrap cc-nav">
          <a
            href="/wrap"
            className="cc-logo"
            onClick={(e) => {
              e.preventDefault()
              goSubRoute({ tab: 'explore' })
            }}
          >
            <svg width="34" height="34" viewBox="0 0 34 34" aria-hidden="true">
              <circle cx="13" cy="10" r="5" fill="#FFC93C" stroke="#C48F12" strokeWidth="1.5" />
              <rect x="18" y="6" width="8" height="8" rx="2.5" fill="#F06292" />
              <path d="M3 15h28c0 9-6 15-14 15S3 24 3 15z" fill="#B8EFD4" stroke="#3A2418" strokeWidth="2.5" strokeLinejoin="round" />
            </svg>
            <b>toroSOL</b>
            <em>up-only coins</em>
          </a>

          <nav className="cc-links" aria-label="Launchpad navigation">
            <a
              href="/wrap"
              className={subRoute.tab === 'explore' || subRoute.tab === 'coin' ? 'on' : ''}
              onClick={(e) => {
                e.preventDefault()
                goSubRoute({ tab: 'explore' })
              }}
            >
              discover
            </a>
            <a
              href={subRoute.kitchenMint ? `/wrap/launch?mint=${encodeURIComponent(subRoute.kitchenMint)}` : '/wrap/launch'}
              className={`cc-nav-launch-cta ${subRoute.tab === 'launch' ? 'active' : ''}`}
              onClick={(e) => {
                e.preventDefault()
                const inheritedMint =
                  subRoute.tab === 'kitchens'
                    ? subRoute.kitchenMint
                    : subRoute.tab === 'coin' && activeCoinDish
                      ? activeCoinDish.isFlagship
                        ? activeCoinDish.mint
                        : activeCoinDish.underlyingMint
                      : undefined
                goSubRoute({ tab: 'launch', ...(inheritedMint ? { prefillMint: inheritedMint } : {}) })
              }}
            >
              + launch a coin
            </a>
            <a
              href="/wrap/kitchens"
              className={subRoute.tab === 'kitchens' ? 'on' : ''}
              onClick={(e) => {
                e.preventDefault()
                goSubRoute({ tab: 'kitchens' })
              }}
            >
              kitchens
            </a>
            <a
              href="/wrap/plate"
              className={subRoute.tab === 'plate' ? 'on' : ''}
              onClick={(e) => {
                e.preventDefault()
                goSubRoute({ tab: 'plate' })
              }}
            >
              my plate
            </a>
            <a
              href="/"
              className="cc-link-term"
              onClick={(e) => {
                e.preventDefault()
                onNavigateToken(CHAIN.TORO_MINT, { action: 'trade' })
              }}
            >
              terminal ↗
            </a>
          </nav>

          <div className="cc-navr">
            <div className="cc-how-group">
              <button
                type="button"
                className="cc-how-pill"
                aria-label="Interactive page tour"
                title="Play interactive ?how tour on this page"
                data-testid="header-how-btn"
                onClick={openHowTour}
              >
                ? how
              </button>
              <button
                type="button"
                className="cc-how-copy"
                aria-label="Copy ?how tour link"
                title="Copy shareable ?how tour link"
                data-testid="header-copy-how-btn"
                onClick={() => copyText(buildCurrentHowShareUrl(1), 'copied ?how!')}
              >
                <Copy size={11} />
                <span>link ?how</span>
              </button>
            </div>

            <button
              type="button"
              className="cc-btn p sm"
              onClick={onOpenConnectWallet}
            >
              <Wallet size={13} />
              <span>{walletConnected && walletAddress ? shortAddr(walletAddress, 4) : 'connect'}</span>
            </button>
          </div>
        </div>
      </header>

      {/* REALTIME CREAM-CANDY LIVE ACTIVITY TAPE (500ms SSE) */}
      <LiveActivityTape
        connected={wrapStream.connected}
        ticks={wrapStream.ticks}
        slot={Math.round(animSlot)}
        navSol={animNav}
        items={wrapStream.tapeItems}
        onSelectMint={(mint) => goSubRoute({ tab: 'coin', mint })}
      />

      {/* VIEW ROUTER: DISCOVER DEFAULT (/wrap), LAUNCH (/wrap/launch), COIN, KITCHENS, PLATE */}
      {subRoute.tab === 'explore' ? (
        <ExploreMenuView
          dishes={liveDishes}
          navSol={animNav}
          liveTicks={wrapStream.ticks}
          initialTab={subRoute.exploreTab}
          initialQuery={subRoute.searchQuery}
          onOpenCoin={(mint, opts) =>
            goSubRoute({ tab: 'coin', mint, coinSide: opts?.side, coinAmount: opts?.amount })
          }
          onQuickCookUnderlying={(uMint) => {
            goSubRoute({ tab: 'launch', prefillMint: uMint })
          }}
          onGoLaunch={() => goSubRoute({ tab: 'launch' })}
        />
      ) : subRoute.tab === 'coin' && activeCoinDish ? (
        <CoinDetailView
          key={activeCoinDish.mint}
          dish={activeCoinDish}
          slot={Math.round(animSlot)}
          initialSide={subRoute.coinSide}
          initialAmount={subRoute.coinAmount}
          initialOut={subRoute.coinOut}
          walletConnected={walletConnected}
          walletAddress={walletAddress}
          onBackExplore={() => goSubRoute({ tab: 'explore' })}
          onOpenKitchens={(filterMint) =>
            goSubRoute({ tab: 'kitchens', ...(filterMint ? { kitchenMint: filterMint } : {}) })
          }
          onQuickCookUnderlying={(uMint) => {
            goSubRoute({ tab: 'launch', prefillMint: uMint })
          }}
          onOpenConnectWallet={onOpenConnectWallet}
          onRequestWalletAction={onRequestWalletLaunch}
          onSignAndBroadcast={onSignAndBroadcast}
          onSignAndBroadcastBatch={onSignAndBroadcastBatch}
          onRefreshBalances={onRefreshBalances}
          onCopyToast={copyText}
          onTapePush={(item) => wrapStream.pushTapeItem(item, false)}
        />
      ) : subRoute.tab === 'coin' ? (
        <section className="cc-wrap cc-main" data-testid="coin-direct-status">
          <div className="cc-card cc-panel" style={{ maxWidth: 640, margin: '24px auto', textAlign: 'center' }}>
            {directCoinLoading || (!directCoinNotFound && subRoute.mint) ? (
              <>
                <span className="cc-label">resolving on-chain coin</span>
                <h2 className="cc-display" style={{ margin: '6px 0' }}>
                  loading <i>{subRoute.mint ? shortAddr(subRoute.mint, 5) : 'coin'}</i> from Solana...
                </h2>
                <p className="cc-lead" style={{ margin: '0 auto' }}>
                  reading live Token-2022 burn tax, vault escrow backing, and uploaded art
                </p>
              </>
            ) : (
              <>
                <span className="cc-label">coin not found</span>
                <h2 className="cc-display" style={{ margin: '6px 0' }}>
                  no live mint at <i>{subRoute.mint ? shortAddr(subRoute.mint, 5) : 'that link'}</i>
                </h2>
                <div style={{ display: 'flex', justifyContent: 'center', gap: 10, marginTop: 14 }}>
                  <button
                    type="button"
                    className="cc-btn p sm"
                    onClick={() => goSubRoute({ tab: 'explore' })}
                  >
                    back to discover
                  </button>
                  <button
                    type="button"
                    className="cc-btn s sm"
                    onClick={() => goSubRoute({ tab: 'launch' })}
                  >
                    + launch a coin
                  </button>
                </div>
              </>
            )}
          </div>
        </section>
      ) : subRoute.tab === 'kitchens' ? (
        <KitchensView
          dishes={liveDishes}
          rigs={rigs}
          deadMints={deadMintsSet}
          initialSort={subRoute.kitchenSort}
          filterMint={subRoute.kitchenMint}
          onClearFilterMint={() => goSubRoute({ tab: 'kitchens' })}
          onLaunchForMint={(m) => goSubRoute({ tab: 'launch', ...(m ? { prefillMint: m } : {}) })}
          onOpenCoin={(mint) => goSubRoute({ tab: 'coin', mint })}
          onCopyToast={copyText}
        />
      ) : subRoute.tab === 'plate' ? (
        <MyPlateView
          dishes={liveDishes}
          walletConnected={walletConnected}
          walletAddress={walletAddress}
          inspectWallet={subRoute.plateWallet}
          onOpenConnectWallet={onOpenConnectWallet}
          onOpenCoin={(mint, opts) =>
            goSubRoute({ tab: 'coin', mint, coinSide: opts?.side, coinAmount: opts?.amount })
          }
          onGoExplore={() => goSubRoute({ tab: 'explore' })}
          onGoLaunch={() => goSubRoute({ tab: 'launch' })}
          onCopyToast={copyText}
        />
      ) : (
      /* LAUNCH CREATOR STUDIO (/wrap/launch) */
      <main className="cc-wrap cc-main" data-testid="wrap-launch-view">
        <div className="cc-forge-grid">
          {/* LEFT COLUMN: COIN PICKER, PIC/GIF + IDENTITY + SOCIALS, 6 WIDE VIBES, COLLAPSED KNOBS, 1 CTA */}
          <div className="cc-left-col">
            <span className="cc-scoop s1" aria-hidden="true" />
            <span className="cc-scoop s2" aria-hidden="true" />

            <div className="cc-hero-head">
              <div className="cc-chip-row">
                <span className="cc-chip">
                  <i />
                  <span>live on solana · locked vault (no rug)</span>
                </span>
                <button
                  type="button"
                  className="cc-pill"
                  onClick={openHowTour}
                >
                  how it works
                </button>
              </div>

              <h1 className="cc-display cc-h1">
                make any coin <i>up-only</i>.
              </h1>
              <p className="cc-lead">
                wrap any coin. every trade burns supply. price floor only climbs.
              </p>
            </div>

            {/* MODE SEGMENT + COIN PICKER (wrap) OR NAME & PIC/GIF (new sol coin) */}
            <div className="cc-card cc-panel">
              <div className="cc-panel-top">
                <span className="cc-label">
                  {mode === 'wrap' ? '1 · pick a coin' : '1 · name & pic / gif'}
                </span>
                <div className="cc-seg" role="tablist" aria-label="Launch mode">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={mode === 'wrap'}
                    className={mode === 'wrap' ? 'on' : ''}
                    onClick={() => {
                      setMode('wrap')
                      const known = DEFAULT_FORGE_ASSETS.find((a) => a.mint === underlyingMint)
                      if (known) {
                        setSymbol(known.wrapSymbol)
                        setName(known.wrapName)
                      }
                    }}
                  >
                    wrap any coin
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={mode === 'lst'}
                    className={mode === 'lst' ? 'on' : ''}
                    onClick={() => {
                      setMode('lst')
                      if (t22Bps > 9500) setT22Bps(9500)
                      if (symbol.startsWith('x')) {
                        setSymbol('apexSOL')
                        setName('Apex Toro SOL')
                      }
                    }}
                  >
                    new sol coin
                  </button>
                </div>
              </div>

              {mode === 'wrap' && (
                <div className="cc-section-row" data-how-step="launch-coin">
                  <div className="cc-token-strip" role="group" aria-label="Popular Solana coins">
                    {visibleForgeAssets.map((a) => {
                      const active = underlyingMint === a.mint && !customMintInput.trim()
                      return (
                        <button
                          key={a.mint}
                          type="button"
                          className={`cc-token-pill ${active ? 'on' : ''}`}
                          onClick={() => selectUnderlyingAsset(a)}
                        >
                          <TokenDot mint={a.mint} sym={a.symbol} colors={a.colors} cooked={active} />
                          <span className="cc-token-meta">
                            <b>{a.symbol}</b>
                            <small>{a.wrapSymbol}</small>
                          </span>
                        </button>
                      )
                    })}
                    {allForgeAssets.length > ICONIC_COINS_COUNT && (
                      <button
                        type="button"
                        className="cc-pill cc-more-coins-btn"
                        onClick={() => setShowMoreCoins((v) => !v)}
                      >
                        {showMoreCoins ? 'show less' : `+ ${allForgeAssets.length - ICONIC_COINS_COUNT} more`}
                      </button>
                    )}
                  </div>

                  <div className="cc-paste-box">
                    <Search size={15} className="cc-paste-ico" />
                    <input
                      type="text"
                      className="cc-paste-in"
                      value={customMintInput}
                      onChange={(e) => setCustomMintInput(e.target.value)}
                      placeholder="paste any Solana coin address..."
                      aria-label="Paste any Solana coin address"
                    />
                    {mintLookupBusy && <span className="cc-badge lilac">scanning...</span>}
                    {!mintLookupBusy && mintInfo && (
                      <span className={`cc-badge ${mintInfo.ok && mintInfo.wrappable ? 'mint' : 'bad'}`} data-testid="pasted-mint-badge">
                        {mintInfo.ok && mintInfo.iconUrl && (
                          <img src={mintInfo.iconUrl} alt={mintInfo.symbol || ''} className="cc-paste-icon-img cc-dot-img" />
                        )}
                        {mintInfo.ok
                          ? mintInfo.wrappable
                            ? `${mintInfo.symbol}${mintInfo.name && mintInfo.name !== mintInfo.symbol ? ` (${mintInfo.name})` : ''} · ready ✓`
                            : `cannot wrap: ${(mintInfo.unsupportedReasons || []).join(', ')}`
                          : mintInfo.error || 'not found'}
                      </span>
                    )}
                    {!mintLookupBusy && !mintInfo && selectedKnownAsset && (
                      <span className="cc-badge mint">
                        <img
                          src={`/api/token-icon/${encodeURIComponent(selectedKnownAsset.mint)}`}
                          alt={selectedKnownAsset.symbol}
                          className="cc-paste-icon-img cc-dot-img"
                        />
                        {selectedKnownAsset.symbol} · ready ✓
                      </span>
                    )}
                  </div>
                </div>
              )}

              {/* COIN IDENTITY + IMAGE / ANIMATED GIF DROPZONE + BIO & SOCIALS (#1077) */}
              <div className="cc-identity-card" data-how-step="launch-identity">
                <div className="cc-media-row">
                  <div
                    role="button"
                    tabIndex={0}
                    data-testid="media-dropzone"
                    data-how-step="launch-media"
                    className={`cc-media-drop ${mediaDragOver ? 'drag' : ''} ${mediaPreviewUrl ? 'has-img' : ''}`}
                    onClick={() => fileInputRef.current?.click()}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        fileInputRef.current?.click()
                      }
                    }}
                    onDragOver={(e) => {
                      e.preventDefault()
                      setMediaDragOver(true)
                    }}
                    onDragLeave={() => setMediaDragOver(false)}
                    onDrop={(e) => {
                      e.preventDefault()
                      setMediaDragOver(false)
                      handlePickMediaFile(e.dataTransfer.files?.[0] ?? null)
                    }}
                    title="Upload PNG, JPG, WEBP, or animated GIF (up to 1.5 MB)"
                  >
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      style={{ display: 'none' }}
                      data-testid="media-file-input"
                      onChange={(e) => handlePickMediaFile(e.target.files?.[0] ?? null)}
                    />
                    {mediaPreviewUrl ? (
                      <>
                        <img
                          src={mediaPreviewUrl}
                          alt={wrapSymClean}
                          className="cc-media-preview-img"
                          data-testid="media-preview-img"
                        />
                        {mediaIsGif && <span className="cc-gif-tag">GIF</span>}
                        <button
                          type="button"
                          className="cc-media-clear"
                          aria-label="Remove uploaded image"
                          onClick={(e) => {
                            e.stopPropagation()
                            clearUploadedMedia()
                          }}
                        >
                          <X size={11} />
                        </button>
                      </>
                    ) : (
                      <div className="cc-media-placeholder">
                        <ImagePlus size={18} />
                        <span>pic / gif</span>
                      </div>
                    )}
                  </div>

                  <div className="cc-id-stack">
                    <div className="cc-id-pair">
                      <input
                        type="text"
                        className="cc-field sym"
                        maxLength={10}
                        value={symbol}
                        onChange={(e) => setSymbol(e.target.value)}
                        placeholder={mode === 'wrap' ? 'xTORO' : 'apexSOL'}
                        aria-label="Coin ticker"
                      />
                      <input
                        type="text"
                        className="cc-field name"
                        maxLength={32}
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder={mode === 'wrap' ? 'Turbo toroSOL' : 'Apex Toro SOL'}
                        aria-label="Coin name"
                      />
                    </div>

                    <div className="cc-meta-mini-row">
                      <button
                        type="button"
                        className={`cc-pill sm-pill ${showMediaUrlBox ? 'on' : ''}`}
                        onClick={() => setShowMediaUrlBox((v) => !v)}
                      >
                        paste pic/gif url
                      </button>
                      <button
                        type="button"
                        className={`cc-pill sm-pill ${showSocials || bioDesc || socialX || socialTg || socialWeb ? 'on' : ''}`}
                        onClick={() => setShowSocials((v) => !v)}
                        data-testid="bio-socials-toggle"
                      >
                        + bio &amp; socials (x · tg · web) {showSocials ? '▴' : '▾'}
                      </button>
                    </div>
                  </div>
                </div>

                {showMediaUrlBox && (
                  <input
                    type="url"
                    className="cc-field cc-meta-full"
                    value={mediaUrlInput}
                    onChange={(e) => applyPastedMediaUrl(e.target.value)}
                    placeholder="https://... direct PNG, JPG, WEBP, or GIF URL"
                    aria-label="Paste image or GIF URL"
                  />
                )}

                {mediaErr && <div className="cc-media-err">{mediaErr}</div>}

                {showSocials && (
                  <div className="cc-socials-drawer" data-testid="bio-socials-drawer">
                    <input
                      type="text"
                      className="cc-field cc-meta-full"
                      maxLength={280}
                      value={bioDesc}
                      onChange={(e) => setBioDesc(e.target.value)}
                      placeholder="short bio / lore for your coin..."
                      aria-label="Coin bio"
                    />
                    <div className="cc-socials-grid">
                      <input
                        type="text"
                        className="cc-field"
                        value={socialX}
                        onChange={(e) => setSocialX(e.target.value)}
                        placeholder="x.com/handle"
                        aria-label="X Twitter link"
                      />
                      <input
                        type="text"
                        className="cc-field"
                        value={socialTg}
                        onChange={(e) => setSocialTg(e.target.value)}
                        placeholder="t.me/group"
                        aria-label="Telegram link"
                      />
                      <input
                        type="text"
                        className="cc-field"
                        value={socialWeb}
                        onChange={(e) => setSocialWeb(e.target.value)}
                        placeholder="website.xyz"
                        aria-label="Website URL"
                      />
                    </div>
                  </div>
                )}

                {mode === 'lst' && (
                  <div className="cc-seed-row">
                    <span className="cc-label">initial sol seed</span>
                    <div className="cc-seed-input-wrap">
                      <input
                        type="number"
                        className="cc-field seed"
                        min={0.01}
                        step={0.05}
                        value={seedSol}
                        onChange={(e) => setSeedSol(e.target.value)}
                        placeholder="0.1"
                        aria-label="Initial SOL seed"
                      />
                      <span className="cc-mono" style={{ fontSize: 12, color: 'var(--cc-mute)' }}>SOL</span>
                      <button
                        type="button"
                        className="cc-amt-chip cc-max-chip"
                        data-testid="launch-seed-max-btn"
                        onClick={() => {
                          if (!walletConnected || !walletAddress) {
                            setPendingSeedMax(true)
                            onOpenConnectWallet()
                            return
                          }
                          if (walletSolBal !== null && walletSolBal > 0.015) {
                            setSeedSol(Math.max(0.01, Number((walletSolBal - 0.01).toFixed(4))).toString())
                          }
                        }}
                      >
                        {walletConnected && walletSolBal !== null
                          ? `max · ${Math.max(0, walletSolBal - 0.01).toFixed(3)} SOL`
                          : 'max'}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* 6 WIDE ONE-TAP BURN INTENSITY VIBES (0.5% -> 90%!) */}
              <div className="cc-section-row" data-how-step="launch-presets">
                <span className="cc-label">2 · pick burn intensity (0% to {mode === 'lst' ? '95%' : '99%'})</span>
                <div className="cc-presets cc-presets-6" role="group" aria-label="Burn intensity presets">
                  {MEME_PRESETS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      data-preset={p.id}
                      className={`cc-preset ${preset === p.id ? 'on' : ''}`}
                      onClick={() => applyPreset(p)}
                    >
                      <b>{p.label}</b>
                      <small>{p.badge}</small>
                    </button>
                  ))}
                </div>
              </div>

              {/* COLLAPSED TUNE KNOBS ACCORDION (DEFAULT CLEAN; 1 CLICK FOR FULL 0..99% SLIDERS + % INPUT) */}
              <button
                type="button"
                className="cc-accordion-toggle"
                aria-expanded={showKnobs}
                onClick={() => setShowKnobs((v) => !v)}
                data-testid="tune-knobs-toggle"
              >
                <span>
                  tune knobs · burn {fmtPct(t22Bps)}
                  {usesPinocchioEngine
                    ? ' · 100% to floor'
                    : ` · in/out ${fmtPct(activeMintFeeBps)} · creator ${fmtPct(creatorCutBps)}`}
                </span>
                <b>{showKnobs ? 'hide ▴' : 'edit ▾'}</b>
              </button>

              {showKnobs && (
                <div className="cc-knobs-drawer" data-testid="tune-knobs-drawer">
                  <div className="cc-sliders">
                    {/* 1. BURN TAX PER TRADE (0..99% wrap / 0..95% new sol coin) */}
                    <div className="cc-slider-box">
                      <div className="cc-slider-head">
                        <span>burn tax per trade (0% to {mode === 'lst' ? '95%' : '99%'})</span>
                        <div className="cc-pct-input-wrap">
                          <input
                            type="number"
                            className="cc-pct-in"
                            min={0}
                            max={mode === 'lst' ? 95 : 99}
                            step={0.25}
                            value={Number((t22Bps / 100).toFixed(2))}
                            aria-label="Burn tax percentage"
                            data-testid="t22-pct-input"
                            onChange={(e) => {
                              const pct = Math.max(0, Math.min(mode === 'lst' ? 95 : 99, Number(e.target.value) || 0))
                              setT22Bps(Math.round(pct * 100))
                              setPreset('custom')
                            }}
                          />
                          <span>%</span>
                        </div>
                      </div>
                      <input
                        type="range"
                        className="cc-slider"
                        min={0}
                        max={maxSliderPos}
                        step={1}
                        value={bpsToSliderPos(t22Bps, maxT22Bps)}
                        aria-label="Burn tax per trade slider"
                        data-testid="t22-slider"
                        onChange={(e) => {
                          setT22Bps(sliderPosToBps(Number(e.target.value), maxT22Bps))
                          setPreset('custom')
                        }}
                      />
                      <small>
                        {usesPinocchioEngine
                          ? 'above 10% routes to Fwd8W2RJ Pinocchio: 100% of trade tax burns straight to the floor!'
                          : 'every swap and transfer burns supply forever'}
                      </small>
                    </div>

                    {/* 2. ENTRY + EXIT FEE (ALWAYS VISIBLE & TUNABLE!) */}
                    {mode === 'wrap' && (
                      <div className={`cc-slider-box ${usesPinocchioEngine ? 'cc-knob-v2-note' : ''}`}>
                        <div className="cc-slider-head">
                          <span>entry + exit fee (0% to 10%)</span>
                          <div className="cc-pct-input-wrap">
                            <input
                              type="number"
                              className="cc-pct-in"
                              min={0}
                              max={10}
                              step={0.25}
                              value={Number((mintBurnBps / 100).toFixed(2))}
                              aria-label="Entry and exit fee percentage"
                              data-testid="entry-exit-pct-input"
                              onChange={(e) => {
                                const pct = Math.max(0, Math.min(10, Number(e.target.value) || 0))
                                if (usesPinocchioEngine) {
                                  setT22Bps(1000)
                                  showToast('burn set to 10% (62sN5ruW) for entry/exit fee')
                                }
                                setMintBurnBps(Math.round(pct * 100))
                                setPreset('custom')
                              }}
                            />
                            <span>%</span>
                          </div>
                        </div>
                        <input
                          type="range"
                          className="cc-slider"
                          min={0}
                          max={1000}
                          step={5}
                          value={mintBurnBps}
                          aria-label="Entry and exit fee bps"
                          data-testid="entry-exit-slider"
                          onChange={(e) => {
                            if (usesPinocchioEngine) {
                              setT22Bps(1000)
                              showToast('burn set to 10% (62sN5ruW) for entry/exit fee')
                            }
                            setMintBurnBps(Number(e.target.value))
                            setPreset('custom')
                          }}
                        />
                        <small>
                          {usesPinocchioEngine
                            ? 'requires <=10% burn on 62sN5ruW · drag or type to clamp burn to 10% & enable'
                            : '100% stays locked in the vault to push the floor up for holders'}
                        </small>
                      </div>
                    )}

                    {mode === 'lst' && (
                      <div className="cc-slider-split">
                        <div className="cc-slider-box">
                          <div className="cc-slider-head">
                            <span>entry fee (0..95%)</span>
                            <div className="cc-pct-input-wrap">
                              <input
                                type="number"
                                className="cc-pct-in"
                                min={0}
                                max={95}
                                step={0.5}
                                value={Number((lstMintBps / 100).toFixed(2))}
                                aria-label="Entry fee percentage"
                                data-testid="lst-entry-pct-input"
                                onChange={(e) => {
                                  const pct = Math.max(0, Math.min(95, Number(e.target.value) || 0))
                                  setLstMintBps(Math.round(pct * 100))
                                  setPreset('custom')
                                }}
                              />
                              <span>%</span>
                            </div>
                          </div>
                          <input
                            type="range"
                            className="cc-slider"
                            min={0}
                            max={bpsToSliderPos(9500, 9500)}
                            step={1}
                            value={bpsToSliderPos(lstMintBps, 9500)}
                            aria-label="Entry fee bps"
                            data-testid="lst-entry-slider"
                            onChange={(e) => {
                              setLstMintBps(sliderPosToBps(Number(e.target.value), 9500))
                              setPreset('custom')
                            }}
                          />
                          <small>paid on SOL deposit straight into holder floor</small>
                        </div>
                        <div className="cc-slider-box">
                          <div className="cc-slider-head">
                            <span>exit fee (0..95%)</span>
                            <div className="cc-pct-input-wrap">
                              <input
                                type="number"
                                className="cc-pct-in"
                                min={0}
                                max={95}
                                step={0.5}
                                value={Number((lstBurnBps / 100).toFixed(2))}
                                aria-label="Exit fee percentage"
                                data-testid="lst-exit-pct-input"
                                onChange={(e) => {
                                  const pct = Math.max(0, Math.min(95, Number(e.target.value) || 0))
                                  setLstBurnBps(Math.round(pct * 100))
                                  setPreset('custom')
                                }}
                              />
                              <span>%</span>
                            </div>
                          </div>
                          <input
                            type="range"
                            className="cc-slider"
                            min={0}
                            max={bpsToSliderPos(9500, 9500)}
                            step={1}
                            value={bpsToSliderPos(lstBurnBps, 9500)}
                            aria-label="Exit fee bps"
                            data-testid="lst-exit-slider"
                            onChange={(e) => {
                              setLstBurnBps(sliderPosToBps(Number(e.target.value), 9500))
                              setPreset('custom')
                            }}
                          />
                          <small>paid on SOL exit straight into holder floor</small>
                        </div>
                      </div>
                    )}

                    {/* 3. BURN VS AUTO-LIQUIDITY SPLIT (ALWAYS VISIBLE & TUNABLE!) */}
                    <div className={`cc-slider-box ${usesPinocchioEngine ? 'cc-knob-v2-note' : ''}`}>
                      <div className="cc-slider-head">
                        <span>
                          burn vs auto-liquidity ({usesPinocchioEngine ? '100% burn' : `${Math.round(Math.min(9000, burnShareBps) / 100)}% burn · ${100 - Math.round(Math.min(9000, burnShareBps) / 100)}% pool`})
                        </span>
                        <div className="cc-pct-input-wrap">
                          <input
                            type="number"
                            className="cc-pct-in"
                            min={50}
                            max={90}
                            step={1}
                            value={Math.round(Math.max(5000, Math.min(9000, burnShareBps)) / 100)}
                            aria-label="Burn share percentage"
                            data-testid="burn-split-pct-input"
                            onChange={(e) => {
                              const pct = Math.max(50, Math.min(90, Math.round(Number(e.target.value) || 50)))
                              if (usesPinocchioEngine) {
                                setT22Bps(1000)
                                showToast('burn set to 10% (62sN5ruW) for burn/LP split')
                              }
                              setBurnShareBps(pct * 100)
                              setPreset('custom')
                            }}
                          />
                          <span>%</span>
                        </div>
                      </div>
                      <input
                        type="range"
                        className="cc-slider"
                        min={5000}
                        max={9000}
                        step={100}
                        value={Math.max(5000, Math.min(9000, burnShareBps))}
                        aria-label="Burn versus Auto-LP share bps"
                        data-testid="burn-split-slider"
                        onChange={(e) => {
                          if (usesPinocchioEngine) {
                            setT22Bps(1000)
                            showToast('burn set to 10% (62sN5ruW) for burn/LP split')
                          }
                          setBurnShareBps(Number(e.target.value))
                          setPreset('custom')
                        }}
                      />
                      <small>
                        {usesPinocchioEngine
                          ? 'above 10% burns 100% straight to floor · drag to clamp burn to 10% & split LP'
                          : '50% to 90% permanent supply burn (min 10% auto-liquidity)'}
                      </small>
                    </div>

                    {/* 4. CREATOR CUT (REAL TUNABLE SLIDER + % INPUT, 0%..20%!) */}
                    <div className={`cc-slider-box ${usesPinocchioEngine ? 'cc-knob-v2-note' : ''}`}>
                      <div className="cc-slider-head">
                        <span>creator cut (0% to 20%)</span>
                        <div className="cc-pct-input-wrap">
                          <input
                            type="number"
                            className="cc-pct-in"
                            min={0}
                            max={20}
                            step={0.5}
                            value={Number((creatorCutBps / 100).toFixed(1))}
                            aria-label="Creator cut percentage"
                            data-testid="creator-cut-pct-input"
                            onChange={(e) => {
                              const pct = Math.max(0, Math.min(20, Number(e.target.value) || 0))
                              if (usesPinocchioEngine) {
                                setT22Bps(1000)
                                showToast('burn set to 10% (62sN5ruW) for creator cut')
                              }
                              setCreatorCutBps(Math.round(pct * 100))
                              setPreset('custom')
                            }}
                          />
                          <span>%</span>
                        </div>
                      </div>
                      <input
                        type="range"
                        className="cc-slider"
                        min={0}
                        max={2000}
                        step={50}
                        value={creatorCutBps}
                        aria-label="Creator cut bps slider"
                        data-testid="creator-cut-slider"
                        onChange={(e) => {
                          if (usesPinocchioEngine) {
                            setT22Bps(1000)
                            showToast('burn set to 10% (62sN5ruW) for creator cut')
                          }
                          setCreatorCutBps(Number(e.target.value))
                          setPreset('custom')
                        }}
                      />
                      <small>
                        {usesPinocchioEngine
                          ? 'requires <=10% burn on 62sN5ruW · drag or type to clamp burn to 10% & earn creator cut'
                          : 'share of harvested trade fees sent straight to your creator wallet'}
                      </small>
                    </div>
                  </div>

                  {/* 5. INTERACTIVE TOGGLE PILLS (ALWAYS VISIBLE & RESPONSIVE!) */}
                  <div className="cc-quick-pills" data-testid="tune-knobs-pills">
                    <button
                      type="button"
                      className={`cc-pill ${antiBot && !usesPinocchioEngine ? 'on' : ''}`}
                      data-testid="knob-antibot-btn"
                      onClick={() => {
                        if (usesPinocchioEngine) {
                          setT22Bps(1000)
                          setAntiBot(true)
                          setPreset('custom')
                          showToast('burn set to 10% (62sN5ruW) · anti-bot shield on')
                          return
                        }
                        setAntiBot((v) => !v)
                      }}
                    >
                      anti-bot shield: {antiBot && !usesPinocchioEngine ? 'on' : 'off'}
                    </button>
                    <button
                      type="button"
                      className={`cc-pill ${feeMode === 'AutoTwap' && !usesPinocchioEngine ? 'on' : ''}`}
                      data-testid="knob-feemode-btn"
                      onClick={() => {
                        if (usesPinocchioEngine) {
                          setT22Bps(1000)
                          setFeeMode((m) => (m === 'AutoTwap' ? 'CreatorSet' : 'AutoTwap'))
                          setPreset('custom')
                          showToast('burn set to 10% (62sN5ruW) for fee mode')
                          return
                        }
                        setFeeMode((m) => (m === 'AutoTwap' ? 'CreatorSet' : 'AutoTwap'))
                      }}
                    >
                      {feeMode === 'AutoTwap' ? 'auto-adjust' : 'locked fees'}
                    </button>
                    <button
                      type="button"
                      className={`cc-pill ${bootstrapPool && !usesPinocchioEngine ? 'on' : ''}`}
                      data-testid="knob-pool-btn"
                      onClick={() => {
                        if (usesPinocchioEngine) {
                          setT22Bps(1000)
                          setBootstrapPool(true)
                          setPreset('custom')
                          showToast('burn set to 10% (62sN5ruW) · + liquidity pool on')
                          return
                        }
                        setBootstrapPool((v) => !v)
                      }}
                    >
                      + liquidity pool: {bootstrapPool && !usesPinocchioEngine ? 'on' : 'off'}
                    </button>
                  </div>
                </div>
              )}

              {/* ENGINE BADGE + 1 UNMISTAKABLE SQUISHY CANDY CTA */}
              <div className="cc-launch-row">
                <div className="cc-engine-badge" data-testid="launch-engine-badge">
                  <span>engine: {engineBadgeText}</span>
                </div>

                <div className="cc-cta-row">
                  <button
                    type="button"
                    className={`cc-btn p cc-launch-btn ${ctaStage === 'confirmed' ? 'done' : ''}`}
                    disabled={ctaBusy}
                    onClick={() => void handlePrimaryLaunchClick()}
                    data-how-step="launch-cta"
                    data-testid="launch-primary-cta"
                  >
                    {ctaStage === 'confirmed' && <Check size={16} />}
                    <span>{ctaLabel}</span>
                  </button>

                  <button
                    type="button"
                    className="cc-btn s sm"
                    onClick={() => copyText(shareConfigUrl, 'recipe link copied')}
                  >
                    <Copy size={13} />
                    <span>copy recipe link</span>
                  </button>

                  <button
                    type="button"
                    className="cc-btn s sm"
                    data-testid="share-copy-how-btn"
                    onClick={() => {
                      const u = new URL(shareConfigUrl)
                      u.searchParams.set('how', '1')
                      copyText(u.toString(), 'copied ?how!')
                    }}
                  >
                    <Copy size={13} />
                    <span>link ?how</span>
                  </button>

                  <a
                    href={xShareHref}
                    target="_blank"
                    rel="noreferrer"
                    className="cc-btn s sm"
                  >
                    <Share2 size={13} />
                    <span>post on x</span>
                  </a>
                </div>
              </div>

              {(launchStatus || launchErr || launchOutcome) && (
                <div className={`cc-receipt ${launchErr ? 'err' : 'ok'}`} role="status">
                  {launchErr ? (
                    <span>{launchErr}</span>
                  ) : launchStatus ? (
                    <span>{launchStatus}</span>
                  ) : launchOutcome ? (
                    <div className="cc-receipt-body">
                      <b>
                        cooked {wrapSymClean} on{' '}
                        {usesPinocchioEngine
                          ? 'Fwd8W2RJ'
                          : mode === 'lst' && (t22Bps > 1000 || lstMintBps > 1000 || lstBurnBps > 1000)
                            ? 'SP12tWFx'
                            : '62sN5ruW'}{' '}
                        ({launchOutcome.txBytes} B · {launchOutcome.simCu.toLocaleString('en-US')} CU)
                      </b>
                      <div className="cc-receipt-actions">
                        {launchOutcome.signatures[0] && (
                          <a
                            href={`https://solscan.io/tx/${launchOutcome.signatures[0]}`}
                            target="_blank"
                            rel="noreferrer"
                            className="cc-pill"
                          >
                            solscan tx {shortAddr(launchOutcome.signatures[0], 4)} <ExternalLink size={11} />
                          </a>
                        )}
                        {launchOutcome.mint && (
                          <button
                            type="button"
                            className="cc-pill on"
                            onClick={() => goSubRoute({ tab: 'coin', mint: launchOutcome.mint })}
                          >
                            open wrapped {wrapSymClean} -&gt;
                          </button>
                        )}
                        <a href={xShareHref} target="_blank" rel="noreferrer" className="cc-pill on">
                          post on x <ExternalLink size={11} />
                        </a>
                        <button
                          type="button"
                          className="cc-pill"
                          onClick={() => copyText(launchOutcome.mint, 'mint copied')}
                        >
                          mint {shortAddr(launchOutcome.mint, 4)}
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>
              )}
            </div>
          </div>

          {/* RIGHT COLUMN: LIVE ANIMATED MINT-BOWL SCENE + FDA RECIPE FACTS NUTRITION LABEL */}
          <div className="cc-right-col">
            <div className="cc-card cc-pot-card">
              <div className="cc-pot-card-top">
                <span className="cc-label">live floor preview</span>
                <span className="cc-up-pill" data-testid="forge-lift-10x">
                  +{animLift10x.toFixed(2)}% @ 10x vol
                </span>
              </div>
              <PotScene
                coinTag={baseCoinTag}
                coinMint={mode === 'wrap' ? underlyingMint : CHAIN.WSOL_MINT}
                customCoinImgSrc={mediaPreviewUrl}
                wrapSym={wrapSymClean}
                phase={heroPhase}
                burnCount={burnChipsCount}
                targetRatio={liveStats.projectedRatio10x}
              />
              <div className="cc-trust-pills" style={{ marginTop: 48, justifyContent: 'center' }}>
                <span>vault locked forever</span>
                <span>every trade burns supply</span>
                <span>redeem to SOL anytime</span>
              </div>
            </div>

            {/* FDA-STYLE "RECIPE FACTS" NUTRITION LABEL */}
            <div className="cc-rl" aria-label="Recipe Facts nutrition label">
              <div className="cc-rl-t">
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  {mediaPreviewUrl ? (
                    <span className="cc-dot ck sm has-img">
                      <img src={mediaPreviewUrl} alt={wrapSymClean} className="cc-dot-img" />
                    </span>
                  ) : (
                    <TokenDot
                      mint={mode === 'wrap' ? underlyingMint : CHAIN.WSOL_MINT}
                      sym={baseSym}
                      colors={selectedKnownAsset?.colors ?? ['#FF8FB1', '#F06292']}
                      cooked
                      small
                    />
                  )}
                  <b>coin facts</b>
                </div>
                <span>
                  {wrapSymClean} ({baseSym})
                  <br />
                  per round trip
                </span>
              </div>
              <div className="cc-rule" />
              <div className="cc-label" style={{ color: 'var(--cc-ink)' }}>
                in and out costs
              </div>
              <div className="cc-rl-big-row">
                <div className="cc-rl-big" data-testid="forge-round-trip">
                  {animRoundTrip.toFixed(2)}%
                </div>
                <span className="cc-up-pill">+{animLift10x.toFixed(1)}% @ 10x</span>
              </div>
              <div className="cc-rl-be">
                buy then sell. floor must climb <b>+{animBreakEven.toFixed(2)}%</b> to break even.
              </div>
              <div className="cc-rule thin" />

              <div className="cc-rr">
                <span>
                  entry fee <small>· stays in vault</small>
                </span>
                <b>{fmtPct(activeMintFeeBps)}</b>
              </div>
              <div className="cc-rr">
                <span>
                  exit fee <small>· stays in vault</small>
                </span>
                <b>{fmtPct(activeBurnFeeBps)}</b>
              </div>
              <div className="cc-rr">
                <span>
                  trade burn tax <small>· every trade</small>
                </span>
                <b>{fmtPct(t22Bps)}</b>
              </div>
              <div className="cc-rr in">
                <span>burns, lifts floor</span>
                <b>{liveStats.effectiveBurnPct.toFixed(2)}% / vol</b>
              </div>
              <div className="cc-rr in">
                <span>auto-liquidity &amp; protocol</span>
                <b>{liveStats.protocolAndLpPct.toFixed(1)}% of tax</b>
              </div>
              <div className="cc-rr in">
                <span>creator cut</span>
                <b>{fmtPct(creatorCutBps)}</b>
              </div>
              <div className="cc-rr">
                <span>anti-bot shield</span>
                <b>{antiBot ? 'up to 50%' : 'off'}</b>
              </div>

              <div className="cc-label" style={{ color: 'var(--cc-ink)', marginTop: 12 }}>
                what it guarantees
              </div>
              <div className="cc-rr">
                <span>
                  {baseSym} per {wrapSymClean}
                </span>
                <span className="ok">only rises ✓</span>
              </div>
              <div className="cc-rr">
                <span>{baseSym} dollar price</span>
                <span className="no">not covered ✗</span>
              </div>

              <div className="cc-rl-chart-wrap">
                <StairFloorChart
                  baseSym={baseSym}
                  wrapSym={wrapSymClean}
                  targetRatio={liveStats.projectedRatio10x}
                />
              </div>

              <p>
                floor = vault balance / circulating supply (~0.04 SOL Solana account rent + 0.005 SOL toroSOL burn). 10x lift models 1x entry/exit plus 10x trade turnover. Non-custodial, vault locked on Solana.
              </p>
            </div>
          </div>
        </div>

        {/* LIVE LAUNCHPAD DISCOVERY BELOW FORGE HERO: 4-BOX STATS STRIP + TODAY'S MENU */}
        <section className="cc-launch-discovery" aria-label="Live wraps menu">
          <LaunchpadStatsStrip dishes={liveDishes} navSol={animNav} />
          <div className="cc-sh" style={{ marginTop: 28 }}>
            <div>
              <div className="cc-label">today's menu · live mainnet discovery</div>
              <h2 className="cc-display cc-h2">
                pick a <i>dish</i>.
              </h2>
            </div>
            <button type="button" className="cc-pill on" onClick={() => goSubRoute({ tab: 'explore' })}>
              full menu ({liveDishes.length}) -&gt;
            </button>
          </div>
          <div className="cc-menu">
            {liveDishes.slice(0, 4).map((d) => (
              <DishCard key={d.mint} dish={d} onOpenCoin={(mint) => goSubRoute({ tab: 'coin', mint })} />
            ))}
          </div>
        </section>
      </main>
      )}

      {/* MOBILE BOTTOM TABBAR (verbatim WE ALL EAT.html 1-thumb nav) */}
      <MobileTabbar
        activeTab={subRoute.tab}
        onSelectTab={(tab) => goSubRoute({ tab })}
      />

      <footer className="cc-footer">
        <div className="cc-wrap cc-footer-in">
          <span>solana mainnet · 62sN5ruW · your coins, your call</span>
          <button
            type="button"
            className="cc-ca"
            onClick={() => copyText(CHAIN.TORO_PROTOCOL_V2_PROGRAM, '62sN5ruW copied')}
          >
            program <span>{shortAddr(CHAIN.TORO_PROTOCOL_V2_PROGRAM, 5)}</span>
            <em>copy</em>
          </button>
          <span>
            <a href="https://holosol.xyz/pulse" target="_blank" rel="noreferrer">
              holosol pulse
            </a>{' '}
            ·{' '}
            <a href="/api/x402/games" target="_blank" rel="noreferrer">
              x402 games
            </a>
          </span>
        </div>
      </footer>

      {/* INTERACTIVE 8-STEP STORY OVERLAY */}
      {storyOpen && (
        <div
          className="cc-story"
          role="dialog"
          aria-modal="true"
          aria-label="How wrapping works"
          onPointerDown={(e) => {
            storyPointerX.current = e.clientX
          }}
          onPointerUp={(e) => {
            const target = e.target as HTMLElement
            if (target.closest('.cc-story-x') || target.closest('.cc-story-cta')) return
            const dx = storyPointerX.current === null ? 0 : e.clientX - storyPointerX.current
            if (Math.abs(dx) > 40) {
              setStoryStep((s) => Math.max(0, Math.min(STORY_STEPS.length - 1, s + (dx < 0 ? 1 : -1))))
            } else {
              const stepDir = e.clientX < window.innerWidth * 0.3 ? -1 : 1
              setStoryStep((s) => Math.max(0, Math.min(STORY_STEPS.length - 1, s + stepDir)))
            }
          }}
        >
          <div className="cc-story-bg2" aria-hidden="true" />
          <div className="cc-bars">
            {STORY_STEPS.map((_, idx) => (
              <i key={idx} className={idx <= storyStep ? 'on' : ''}>
                <b />
              </i>
            ))}
            <button
              type="button"
              className="cc-story-x"
              aria-label="Close story"
              onClick={() => setStoryOpen(false)}
            >
              ×
            </button>
          </div>
          <div className="cc-sw">
            <PotScene
              coinTag={storyCoinTag}
              wrapSym={wrapSymClean}
              phase={curStory.ph}
              burnCount={burnChipsCount}
              targetRatio={Math.max(1.25, liveStats.projectedRatio10x)}
              showChart={curStory.ph === 5}
            />
            <h2 className="cc-cap">
              {curStory.cap}
              {curStory.em && <i>{curStory.em}</i>}
              {curStory.suffix || ''}
            </h2>
            <div className="cc-sn">{curStory.note || 'tap or press arrow keys'}</div>
            <button
              type="button"
              className={`cc-btn p cc-story-cta ${storyStep !== STORY_STEPS.length - 1 ? 'hide' : ''}`}
              onClick={() => setStoryOpen(false)}
            >
              cook {wrapSymClean} now -&gt;
            </button>
          </div>
        </div>
      )}

      {/* LMGTFY ANIMATED CURSOR CONTEXT-AWARE ?how TOUR (#1084..#1087) */}
      <HowCursorTour
        open={howTourOpen}
        view={
          (subRoute.tab === 'explore'
            ? 'discover'
            : subRoute.tab) as HowTourView
        }
        coinSym={activeCoinDish?.wrappedSymbol}
        initialStep={howTourInitialStep}
        onClose={closeHowTour}
        onStepUrlSync={syncHowStepToUrl}
        onCopyToast={showToast}
      />

      {/* CREAM-CANDY TOAST */}
      <div className={`cc-toast ${toastMsg ? 'on' : ''}`} role="status" aria-live="polite">
        {toastMsg || ''}
      </div>
    </div>
  )
}
