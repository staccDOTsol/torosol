import { derive, finiteOrNull, firstKnown } from '../lib/nullable'
import { useEffect, useRef, useState } from 'react'
import { CHAIN } from '../lib/constants'
import type { LaunchedAssetItem, ProtocolEventItem } from '../lib/types'
import { usePulseSse, type LivePulsePlay } from '../hooks/usePulseSse'

export type WrapSubTab = 'launch' | 'explore' | 'coin' | 'kitchens' | 'plate'

export interface WrapSubRoute {
  tab: WrapSubTab
  mint?: string
  prefillMint?: string
  exploreTab?: 'all' | 'trending' | 'burn' | 'new'
  searchQuery?: string
  coinSide?: 'cook' | 'uncook' | 'crank'
  coinAmount?: string
  coinOut?: 'sol' | 'raw'
  kitchenSort?: 'tvl' | 'burnt' | 'launches'
  kitchenMint?: string
  plateWallet?: string
  howOpen?: boolean
  howStep?: number
}

export interface WrapLiveTapeItem {
  id: string
  tsMs: number
  kind: 'LAUNCH' | 'COOK' | 'UNCOOK' | 'CRANK' | 'PULSE' | 'NAV'
  symbol: string
  mint: string
  detail: string
  badge: string
  txSig?: string
  isFresh?: boolean
}

export interface LaunchpadDish {
  mint: string
  underlyingMint: string
  rawSymbol: string
  wrappedSymbol: string
  name: string
  kind: 'TOROSOL' | 'WRAPPED_SPL_T22' | 'LAUNCHED_LST'
  /** Null = escrow or supply not read. */
  backing: number | null
  boostPct: number | null
  /** Null = this fee or split was not read. It is never filled with a usual rate. */
  cookFeeBps: number | null
  uncookFeeBps: number | null
  transferFeeBps: number | null
  burnShareBps: number | null
  protocolSinkBps: number | null
  crankTipBps: number | null
  creatorHarvestBps: number
  roundTripPct: number | null
  breakEvenPct: number | null
  tvlSol: number | null
  totalBurned: number
  totalToroSolBurned: number
  createdSlot: number
  latestActivitySlot?: number | null
  latestActivitySignature?: string | null
  creator: string
  pool: string
  wrapDepth: number
  sparkline: number[]
  colors: readonly [string, string]
  isNewStreamed?: boolean
  isFlagship?: boolean
  isLiveExecutable: boolean
  programBadge: string
}

const KNOWN_UNDERLYING_SYMBOLS: Record<string, { sym: string; colors: readonly [string, string] }> = {
  [CHAIN.TORO_MINT]: { sym: 'toroSOL', colors: ['#FF8FB1', '#F06292'] },
  [CHAIN.WSOL_MINT]: { sym: 'SOL', colors: ['#9945FF', '#14F195'] },
  [CHAIN.USDC_MINT]: { sym: 'USDC', colors: ['#7FB2FF', '#3D7BE0'] },
  [CHAIN.USDT_MINT]: { sym: 'USDT', colors: ['#62D9B3', '#26A17B'] },
  J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn: { sym: 'jitoSOL', colors: ['#7AD8B0', '#3FA57A'] },
  mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: { sym: 'mSOL', colors: ['#6CCBFF', '#2E86DE'] },
  '5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm': { sym: 'INF', colors: ['#B5A8FF', '#7B6CF6'] },
  jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v: { sym: 'jupSOL', colors: ['#9BE870', '#2EB872'] },
  bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1: { sym: 'bSOL', colors: ['#FFD66B', '#F0932B'] },
  he1iusmfkpAdwvxLNGV8Y1iSbj4rUy6yMhEA3fotn9A: { sym: 'hSOL', colors: ['#FF9A8B', '#FF6A88'] },
}

const FALLBACK_PALETTES: ReadonlyArray<readonly [string, string]> = [
  ['#FF8FB1', '#F06292'],
  ['#7AD8B0', '#3FA57A'],
  ['#7FB2FF', '#3D7BE0'],
  ['#B5A8FF', '#7B6CF6'],
  ['#FFD66B', '#F0932B'],
  ['#FFCBA4', '#FF9A5C'],
]

export function paletteForSymbol(sym: string, mint?: string): readonly [string, string] {
  if (mint && KNOWN_UNDERLYING_SYMBOLS[mint]) return KNOWN_UNDERLYING_SYMBOLS[mint]!.colors
  const low = sym.toLowerCase()
  if (low.includes('toro')) return ['#FF8FB1', '#F06292']
  if (low.includes('usdc')) return ['#7FB2FF', '#3D7BE0']
  if (low.includes('jito')) return ['#7AD8B0', '#3FA57A']
  if (low.includes('msol')) return ['#6CCBFF', '#2E86DE']
  if (low.includes('inf')) return ['#B5A8FF', '#7B6CF6']
  if (low.includes('sol')) return ['#9945FF', '#14F195']
  let hash = 0
  for (let i = 0; i < sym.length; i++) hash = (hash * 31 + sym.charCodeAt(i)) >>> 0
  return FALLBACK_PALETTES[hash % FALLBACK_PALETTES.length]!
}

export function fmtBpsPct(bps: number | null): string {
  if (bps === null) return '—'
  const pct = bps / 100
  if (Number.isInteger(pct)) return `${pct}%`
  return `${pct.toFixed(pct * 10 === Math.round(pct * 10) ? 1 : 2)}%`
}

export function symDotText(sym: string): string {
  const clean = sym.replace(/[^A-Za-z0-9]/g, '')
  if (!clean) return 'TOK'
  return clean.length > 4 ? clean.slice(0, 3).toUpperCase() : clean.toUpperCase()
}

export function parseWrapSubRoute(loc?: { pathname: string; search?: string; hash: string }): WrapSubRoute {
  const pathname = (loc?.pathname ?? (typeof window !== 'undefined' ? window.location.pathname : '/wrap'))
    .replace(/\/+$/, '') || '/wrap'
  const search = loc?.search ?? (typeof window !== 'undefined' ? window.location.search : '')
  const hash = (loc?.hash ?? (typeof window !== 'undefined' ? window.location.hash : '')).replace(/^#/, '').trim()
  const qs = new URLSearchParams(search)
  const prefillRaw = (qs.get('mint') || qs.get('u') || '').trim()
  const prefillMint = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(prefillRaw) ? prefillRaw : undefined
  const howPathMatch = pathname.match(/^\/wrap\/how(?:\/(\d+))?$/)
  const howOpen = Boolean(howPathMatch) || qs.has('how')
  const howRaw = howPathMatch?.[1] ?? qs.get('how')
  const howStep = howRaw && /^\d+$/.test(howRaw) ? Math.max(1, parseInt(howRaw, 10)) : howOpen ? 1 : undefined

  if (pathname === '/wrap/kitchens' || hash === 'kitchens') {
    const sortRaw = (qs.get('sort') || '').toLowerCase()
    const kitchenSort =
      sortRaw === 'burnt' || sortRaw === 'launches' || sortRaw === 'tvl' ? sortRaw : undefined
    return {
      tab: 'kitchens',
      ...(kitchenSort ? { kitchenSort } : {}),
      ...(prefillMint ? { kitchenMint: prefillMint } : {}),
      ...(howOpen ? { howOpen, howStep } : {}),
    }
  }
  if (
    pathname === '/wrap/launch' ||
    pathname === '/create' ||
    pathname === '/launch' ||
    hash === 'launch' ||
    Boolean(prefillMint) ||
    qs.has('p') ||
    qs.has('vibe') ||
    qs.has('t22') ||
    qs.has('mode')
  ) {
    return { tab: 'launch', prefillMint, ...(howOpen ? { howOpen, howStep } : {}) }
  }
  if (pathname === '/wrap/plate' || hash === 'plate') {
    const pw = (qs.get('wallet') || '').trim()
    const plateWallet = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(pw) ? pw : undefined
    return { tab: 'plate', ...(plateWallet ? { plateWallet } : {}), ...(howOpen ? { howOpen, howStep } : {}) }
  }
  const pathCoin = pathname.match(/^\/wrap\/coin\/([1-9A-HJ-NP-Za-km-z]{6,48})$/)
  if (pathCoin) {
    const sRaw = (qs.get('side') || '').toLowerCase()
    const coinSide =
      sRaw === 'sell' || sRaw === 'uncook'
        ? 'uncook'
        : sRaw === 'crank'
          ? 'crank'
          : sRaw === 'buy' || sRaw === 'cook'
            ? 'cook'
            : undefined
    const coinAmount = (qs.get('amount') || '').trim() || undefined
    const outRaw = (qs.get('out') || '').toLowerCase()
    const coinOut = outRaw === 'raw' ? 'raw' : outRaw === 'sol' ? 'sol' : undefined
    return {
      tab: 'coin',
      mint: pathCoin[1],
      ...(coinSide ? { coinSide } : {}),
      ...(coinAmount ? { coinAmount } : {}),
      ...(coinOut ? { coinOut } : {}),
      ...(howOpen ? { howOpen, howStep } : {}),
    }
  }
  if (hash.startsWith('coin-') && hash.length > 5) {
    return { tab: 'coin', mint: hash.slice(5), ...(howOpen ? { howOpen, howStep } : {}) }
  }
  // DEFAULT LANDING (/wrap & /wrap/explore & /wrap/how) = LIVE DISCOVER / EXPLORE LAUNCHPAD BOARD (#1067)
  const tabRaw = (qs.get('tab') || '').toLowerCase()
  const exploreTab =
    tabRaw === 'trending' || tabRaw === 'burn' || tabRaw === 'new' || tabRaw === 'all' ? tabRaw : undefined
  const searchQuery = (qs.get('q') || '').trim() || undefined
  return {
    tab: 'explore',
    ...(exploreTab ? { exploreTab } : {}),
    ...(searchQuery ? { searchQuery } : {}),
    ...(howOpen ? { howOpen, howStep } : {}),
  }
}

export function serializeWrapSubRoute(sub: WrapSubRoute): string {
  const qs = new URLSearchParams()
  if (sub.howOpen) qs.set('how', String(sub.howStep || 1))
  if (sub.tab === 'launch') {
    if (sub.prefillMint) qs.set('mint', sub.prefillMint)
    const s = qs.toString()
    return s ? `/wrap/launch?${s}` : '/wrap/launch'
  }
  if (sub.tab === 'kitchens') {
    if (sub.kitchenMint) qs.set('mint', sub.kitchenMint)
    if (sub.kitchenSort && sub.kitchenSort !== 'tvl') qs.set('sort', sub.kitchenSort)
    const s = qs.toString()
    return s ? `/wrap/kitchens?${s}` : '/wrap/kitchens'
  }
  if (sub.tab === 'plate') {
    if (sub.plateWallet) qs.set('wallet', sub.plateWallet)
    const s = qs.toString()
    return s ? `/wrap/plate?${s}` : '/wrap/plate'
  }
  if (sub.tab === 'coin' && sub.mint) {
    if (sub.coinSide === 'uncook') qs.set('side', 'sell')
    else if (sub.coinSide === 'crank') qs.set('side', 'crank')
    if (sub.coinAmount) qs.set('amount', sub.coinAmount)
    if (sub.coinOut === 'raw') qs.set('out', 'raw')
    const s = qs.toString()
    return s ? `/wrap/coin/${sub.mint}?${s}` : `/wrap/coin/${sub.mint}`
  }
  if (sub.exploreTab && sub.exploreTab !== 'all') qs.set('tab', sub.exploreTab)
  if (sub.searchQuery) qs.set('q', sub.searchQuery)
  const s = qs.toString()
  return s ? `/wrap?${s}` : '/wrap'
}

const DEAD_LEGACY_SYMBOL_RE =
  /\b(torousdc|toro2usdc|torolst|toro-ksh|bksh-pump|bksh|hqud|stacc)\b/i

const DEAD_LEGACY_MINTS = new Set<string>([
  'FYyD1er1V81X1y6sS5n7vL6oK5N3E8kE8P1W6rF2p4t1',
  '8DBGSYB2bV17J56eM8T8J5v7k2M8N4p2x5w9z8u7r6q1',
  'ARpP8tFU',
  '3Sa4PBbW',
  '8ahJ2D1V',
  '84ox7hwf',
  'HQUDtkKd',
])

export function isDeadProgramSymbol(text: string): boolean {
  const s = String(text || '').trim()
  if (!s) return false
  return DEAD_LEGACY_SYMBOL_RE.test(s)
}

export function isLivePlayableAsset(a: LaunchedAssetItem, freshMints?: Set<string>): boolean {
  const isToro = a.mint === CHAIN.TORO_MINT || a.kind === 'TOROSOL'
  if (isToro) return true
  if (a.playableNow === false) return false
  const progId = a.programAuthority?.programId || a.authorities?.feeAuthorityOwner || ''
  if (progId.startsWith('62c8kgj1')) return false
  if (a.playableNow === true) return true
  if (freshMints?.has(a.mint)) return true
  if (progId === '62sN5ruWpmEssLxmfwgvEPpsE9oAcUAhJgtWeDdNahHP') return true
  if (progId === 'Fwd8W2RJ3ptGutucK1aTUYfe8iXj37WtjQBzUx7awF9K') return true
  const feeBps = firstKnown(a.currentFeeBps, a.feeRails?.transferFeeBps)
  if (a.kind === 'WRAPPED_SPL_T22' && feeBps !== null && feeBps > 1000) return true
  if (a.kind === 'WRAPPED_SPL_T22' && Number(a.createdSlot ?? 0) >= 481_000_000) return true
  return false
}

function roundTrip(inBps: number | null, outBps: number | null) {
  const rtFrac = derive([inBps, outBps], (i, o) => 1 - (1 - i / 10_000) * (1 - o / 10_000))
  return {
    roundTripPct: derive([rtFrac], (f) => f * 100),
    breakEvenPct: derive([rtFrac], (f) => (f >= 0.99 ? 9900 : (1 / (1 - f) - 1) * 100)),
  }
}

export function assetToDish(
  a: LaunchedAssetItem,
  toroNavSol: number | null,
  freshMints: Set<string>,
): LaunchpadDish {
  const isToro = a.mint === CHAIN.TORO_MINT || a.kind === 'TOROSOL'
  const backing = isToro ? firstKnown(toroNavSol, a.navFloorSol) : a.navFloorSol
  const boostPct = derive([backing], (b) => (b - 1) * 100)

  const cookFeeBps = isToro
    ? 0
    : firstKnown(a.feeRails?.wrapFeeBps, a.feeRails?.solDepositFeeBps)
  const uncookFeeBps = isToro
    ? 15
    : firstKnown(a.feeRails?.unwrapFeeBps, a.feeRails?.solWithdrawalFeeBps)
  const transferFeeBps = firstKnown(a.currentFeeBps, a.feeRails?.transferFeeBps)
  const burnShareBps = isToro ? 10_000 : finiteOrNull(a.burnShareBps)
  const protocolSinkBps = isToro ? 0 : finiteOrNull(a.protocolSinkBps)
  const crankTipBps = isToro ? 0 : finiteOrNull(a.crankTipBps)
  const creatorHarvestBps = Number(a.creatorHarvestBps ?? 0)

  const { roundTripPct, breakEvenPct } = roundTrip(cookFeeBps, uncookFeeBps)

  const underlyingMint = a.underlyingMint || (isToro ? CHAIN.WSOL_MINT : CHAIN.TORO_MINT)
  const rawMeta = KNOWN_UNDERLYING_SYMBOLS[underlyingMint]
  const rawSymbol = isToro
    ? 'SOL'
    : rawMeta?.sym || (a.symbol.startsWith('x') && a.symbol.length > 2 ? a.symbol.slice(1) : a.symbol)

  const progId = a.programAuthority?.programId || a.authorities?.feeAuthorityOwner || ''
  const isDeadProg = !isToro && progId.startsWith('62c8kgj1')
  const isPinocchio =
    !isDeadProg &&
    (progId === 'Fwd8W2RJ3ptGutucK1aTUYfe8iXj37WtjQBzUx7awF9K' ||
      (a.kind === 'WRAPPED_SPL_T22' && transferFeeBps !== null && transferFeeBps > 1000))
  const isV2 =
    !isDeadProg &&
    !isPinocchio &&
    (progId === '62sN5ruWpmEssLxmfwgvEPpsE9oAcUAhJgtWeDdNahHP' ||
      freshMints.has(a.mint) ||
      (a.kind === 'WRAPPED_SPL_T22' && Number(a.createdSlot ?? 0) >= 481_000_000))
  const isLiveExecutable = isLivePlayableAsset(a, freshMints)

  return {
    mint: a.mint,
    underlyingMint,
    rawSymbol,
    wrappedSymbol: a.symbol || 'xWRAP',
    name: a.name || a.symbol || 'Wrapped Token',
    kind: a.kind,
    backing,
    boostPct,
    cookFeeBps,
    uncookFeeBps,
    transferFeeBps,
    burnShareBps,
    protocolSinkBps,
    crankTipBps,
    creatorHarvestBps,
    roundTripPct,
    breakEvenPct,
    tvlSol: a.tvlSol,
    totalBurned: Number(a.totalBurned ?? 0),
    totalToroSolBurned: Number(a.totalToroSolBurned ?? 0),
    createdSlot: Number(a.createdSlot ?? 0),
    latestActivitySlot: a.latestActivitySlot,
    latestActivitySignature: a.latestActivitySignature,
    creator: a.creator || '',
    pool: a.torosolPool || '',
    wrapDepth: Math.max(1, Number(a.wrapDepth ?? 1)),
    sparkline: Array.isArray(a.sparkline) && a.sparkline.length >= 2 ? a.sparkline : [],
    colors: paletteForSymbol(a.symbol || rawSymbol, isToro ? CHAIN.TORO_MINT : underlyingMint),
    isNewStreamed: freshMints.has(a.mint),
    isFlagship: isToro,
    isLiveExecutable,
    programBadge: isToro ? 'SP12tWFx live' : isPinocchio ? 'Fwd8W2RJ live' : isV2 ? '62sN5ruW live' : 'archive view',
  }
}

export interface DirectCoinMintInfo {
  ok?: boolean
  found?: boolean
  mint?: string
  symbol?: string
  name?: string
  existingT22FeeBps?: number
  isWrapVault?: boolean
  wrapVaultPda?: string | null
  wrapEngine?: 'toro_protocol_v2' | 'wrap_nav_pinocchio' | null
  underlyingMint?: string | null
  underlyingSymbol?: string | null
  backing?: number | null
  wrapDepth?: number
  programId?: string
}

export interface DirectCoinQuoteInfo {
  ok?: boolean
  playableNow?: boolean
  engine?: string
  programId?: string
  mint?: string
  unwrappedMint?: string
  rawSymbol?: string
  wrapVault?: string
  quote?: {
    backing?: number
    transferFeeBps?: number
    feeBps?: number
    burnShareBps?: number
  }
}

export function buildDirectCoinDish(
  mint: string,
  mintInfo: DirectCoinMintInfo | null,
  tradeQuote: DirectCoinQuoteInfo | null,
): LaunchpadDish | null {
  if (!mintInfo?.found && !tradeQuote?.ok) return null
  const isToro = mint === CHAIN.TORO_MINT
  const progId = tradeQuote?.programId || mintInfo?.programId || ''
  const isPinocchio =
    progId === 'Fwd8W2RJ3ptGutucK1aTUYfe8iXj37WtjQBzUx7awF9K' ||
    tradeQuote?.engine === 'wrap_nav_pinocchio' ||
    mintInfo?.wrapEngine === 'wrap_nav_pinocchio'
  const isV2 =
    progId === '62sN5ruWpmEssLxmfwgvEPpsE9oAcUAhJgtWeDdNahHP' ||
    mintInfo?.wrapEngine === 'toro_protocol_v2'
  const backing = finiteOrNull(tradeQuote?.quote?.backing ?? mintInfo?.backing)
  const boostPct = derive([backing], (b) => (b - 1) * 100)
  const transferFeeBps = firstKnown(tradeQuote?.quote?.transferFeeBps, mintInfo?.existingT22FeeBps)
  const cookFeeBps = isPinocchio ? 0 : finiteOrNull(tradeQuote?.quote?.feeBps)
  const uncookFeeBps = isPinocchio ? 0 : cookFeeBps
  const burnShareBps = firstKnown(tradeQuote?.quote?.burnShareBps, isPinocchio || isToro ? 10_000 : null)
  const underlyingMint =
    tradeQuote?.unwrappedMint ||
    mintInfo?.underlyingMint ||
    (isToro ? CHAIN.WSOL_MINT : CHAIN.TORO_MINT)
  const rawMeta = KNOWN_UNDERLYING_SYMBOLS[underlyingMint]
  const wrappedSymbol = mintInfo?.symbol || `${mint.slice(0, 4)}..${mint.slice(-3)}`
  const rawSymbol =
    tradeQuote?.rawSymbol ||
    mintInfo?.underlyingSymbol ||
    rawMeta?.sym ||
    (isToro ? 'SOL' : underlyingMint.slice(0, 4).toUpperCase())
  const { roundTripPct, breakEvenPct } = roundTrip(cookFeeBps, uncookFeeBps)
  const isLiveExecutable = Boolean(tradeQuote?.playableNow ?? (isToro || isPinocchio || isV2))

  return {
    mint,
    underlyingMint,
    rawSymbol,
    wrappedSymbol,
    name: mintInfo?.name || wrappedSymbol,
    kind: isToro ? 'TOROSOL' : 'WRAPPED_SPL_T22',
    backing,
    boostPct,
    cookFeeBps,
    uncookFeeBps,
    transferFeeBps,
    burnShareBps,
    protocolSinkBps: isPinocchio || isToro ? 0 : null,
    crankTipBps: isPinocchio || isToro ? 0 : null,
    creatorHarvestBps: 0,
    roundTripPct,
    breakEvenPct,
    tvlSol: null,
    totalBurned: 0,
    totalToroSolBurned: 0,
    createdSlot: 0,
    creator: '',
    pool: '',
    wrapDepth: Math.max(1, Number(mintInfo?.wrapDepth ?? 1)),
    sparkline: [],
    colors: paletteForSymbol(wrappedSymbol || rawSymbol, isToro ? CHAIN.TORO_MINT : underlyingMint),
    isNewStreamed: true,
    isFlagship: isToro,
    isLiveExecutable,
    programBadge: isToro
      ? 'SP12tWFx live'
      : isPinocchio
        ? 'Fwd8W2RJ live'
        : isV2
          ? '62sN5ruW live'
          : 'on-chain view',
  }
}

export async function announceWrapEvent(payload: {
  kind: 'LAUNCH' | 'COOK' | 'UNCOOK' | 'CRANK'
  wrapVault?: string
  wrappedMint: string
  unwrappedMint?: string
  symbol: string
  name?: string
  actor?: string
  txSig?: string
  amountIn?: number
  amountOut?: number
  backing?: number
  feeSummary?: string
  pulseDetail?: string
  imageUrl?: string
  metadataUrl?: string
}): Promise<void> {
  const source = typeof navigator !== 'undefined' && navigator.webdriver ? 'house' : 'outside'
  const tasks: Promise<unknown>[] = [
    fetch('/api/wrap-announce', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }).catch(() => null),
    fetch('https://holosol.xyz/pulse/api/ingest', {
      method: 'POST',
      keepalive: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        origin: 'torosol.fun',
        kind: 'onchain_sim',
        action: `${payload.kind}_${payload.symbol}`,
        amount: payload.pulseDetail || `${payload.kind} ${payload.symbol}`,
        txSig: payload.txSig || null,
        ...(payload.actor ? { player: `${payload.actor.slice(0, 4)}..${payload.actor.slice(-4)}` } : {}),
        source,
      }),
    }).catch(() => null),
  ]
  await Promise.allSettled(tasks)
}

export function useWrapLaunchpadStream(opts: {
  fallbackNavSol: number | null
  fallbackSolUsd: number | null
  recentProtocolEvents?: ProtocolEventItem[]
  deadMints?: Set<string>
  onNewLaunch?: (mint: string) => void
}) {
  const pulse = usePulseSse()
  const [localConnected, setLocalConnected] = useState(false)
  const [localTicks, setLocalTicks] = useState(0)
  const [localSlot, setLocalSlot] = useState(0)
  const [localNavSol, setLocalNavSol] = useState<number | null>(opts.fallbackNavSol)
  const [localSolUsd, setLocalSolUsd] = useState<number | null>(opts.fallbackSolUsd)
  const [streamEvents, setStreamEvents] = useState<WrapLiveTapeItem[]>([])
  const [freshMints, setFreshMints] = useState<Set<string>>(() => new Set())
  const onNewLaunchRef = useRef(opts.onNewLaunch)
  onNewLaunchRef.current = opts.onNewLaunch

  const pushTapeItem = (item: WrapLiveTapeItem, markFreshMint = false) => {
    setStreamEvents((prev) => {
      if (prev.some((x) => x.id === item.id)) return prev
      return [{ ...item, isFresh: true }, ...prev].slice(0, 32)
    })
    if (markFreshMint && item.mint) {
      setFreshMints((prev) => {
        const next = new Set(prev)
        next.add(item.mint)
        return next
      })
    }
  }

  // Subscribe to local dedicated /api/wrap-stream (500ms ticks + live wrap_event)
  useEffect(() => {
    if (typeof window === 'undefined' || typeof EventSource === 'undefined') return undefined
    let closed = false
    let es: EventSource | null = null
    let retryId: number | null = null

    const connect = () => {
      if (closed) return
      try {
        es = new EventSource('/api/wrap-stream')
      } catch {
        return
      }
      es.onopen = () => {
        if (!closed) setLocalConnected(true)
      }
      es.addEventListener('snapshot', (ev) => {
        if (closed) return
        try {
          const d = JSON.parse((ev as MessageEvent).data)
          setLocalConnected(true)
          if (Number(d.slot) > 0) setLocalSlot(Number(d.slot))
          setLocalNavSol(finiteOrNull(d.navSol))
          setLocalSolUsd(finiteOrNull(d.solUsd))
          setLocalTicks((t) => t + 1)
          if (Array.isArray(d.recentEvents) && d.recentEvents.length > 0) {
            const mapped: WrapLiveTapeItem[] = d.recentEvents.map((r: any) => ({
              id: String(r.id || `we-${r.tsMs}`),
              tsMs: Number(r.tsMs || Date.now()),
              kind: r.kind || 'LAUNCH',
              symbol: String(r.symbol || 'xWRAP'),
              mint: String(r.wrappedMint || CHAIN.TORO_MINT),
              detail:
                r.kind === 'LAUNCH'
                  ? `cooked ${r.symbol} (${r.feeSummary || '62sN5ruW'})`
                  : `${String(r.kind || 'COOK').toLowerCase()} ${r.symbol}${r.amountIn ? ` (${Number(r.amountIn).toFixed(2)})` : ''}`,
              badge:
                r.kind === 'LAUNCH'
                  ? 'NEW'
                  : r.kind === 'CRANK'
                    ? 'BURN'
                    : r.kind === 'UNCOOK'
                      ? 'UNCOOK'
                      : 'COOK',
              txSig: r.txSig,
            }))
            setStreamEvents((prev) => {
              const seen = new Set(prev.map((x) => x.id))
              const merged = [...prev]
              for (const m of mapped) {
                if (!seen.has(m.id)) merged.push(m)
              }
              return merged.sort((a, b) => b.tsMs - a.tsMs).slice(0, 32)
            })
          }
        } catch {}
      })
      es.addEventListener('tick', (ev) => {
        if (closed) return
        try {
          const d = JSON.parse((ev as MessageEvent).data)
          setLocalConnected(true)
          if (Number(d.slot) > 0) setLocalSlot(Number(d.slot))
          setLocalNavSol(finiteOrNull(d.navSol))
          setLocalSolUsd(finiteOrNull(d.solUsd))
          setLocalTicks((t) => t + 1)
        } catch {}
      })
      es.addEventListener('wrap_event', (ev) => {
        if (closed) return
        try {
          const r = JSON.parse((ev as MessageEvent).data)
          const item: WrapLiveTapeItem = {
            id: String(r.id || `we-${Date.now()}`),
            tsMs: Number(r.tsMs || Date.now()),
            kind: r.kind || 'LAUNCH',
            symbol: String(r.symbol || 'xWRAP'),
            mint: String(r.wrappedMint || CHAIN.TORO_MINT),
            detail:
              r.kind === 'LAUNCH'
                ? `new wrap ${r.symbol} (${r.feeSummary || '62sN5ruW'})`
                : `${String(r.kind || 'COOK').toLowerCase()} ${r.symbol}${r.amountIn ? ` (${Number(r.amountIn).toFixed(2)})` : ''}`,
            badge:
              r.kind === 'LAUNCH'
                ? 'NEW'
                : r.kind === 'CRANK'
                  ? 'BURN'
                  : r.kind === 'UNCOOK'
                    ? 'UNCOOK'
                    : 'COOK',
            txSig: r.txSig,
            isFresh: true,
          }
          pushTapeItem(item, r.kind === 'LAUNCH')
          if (r.kind === 'LAUNCH' && onNewLaunchRef.current) {
            onNewLaunchRef.current(item.mint)
          }
        } catch {}
      })
      es.onerror = () => {
        if (closed) return
        setLocalConnected(false)
        es?.close()
        es = null
        retryId = window.setTimeout(connect, 2000)
      }
    }

    connect()
    return () => {
      closed = true
      if (retryId !== null) window.clearTimeout(retryId)
      es?.close()
    }
  }, [])

  // Merge live cross-fleet Holosol Pulse events into plain-English human feed (strictly scrub workers.dev & internal probes #1073)
  const lastPulseIdRef = useRef<string>('')
  useEffect(() => {
    const newest: LivePulsePlay | undefined = pulse.livePlays[0]
    if (!newest || newest.key === lastPulseIdRef.current) return
    lastPulseIdRef.current = newest.key
    const rawOrigin = String(newest.origin || '')
    const rawAction = String(newest.action || '')
    const rawDetail = String(newest.detail || '')
    const combinedRaw = `${rawOrigin} ${rawAction} ${rawDetail}`
    if (
      /workers\.dev|x402\s*402|x402scan|COMBO_P4|FTL_LP|wave0-games|http\s*402|\b402\b|probe|health|bazaar/i.test(
        combinedRaw,
      )
    ) {
      return
    }
    const isToro =
      rawOrigin.toLowerCase().includes('torosol') ||
      rawAction.toLowerCase().includes('toro') ||
      rawAction.toLowerCase().includes('wrap') ||
      rawAction.toLowerCase().includes('forge') ||
      rawAction.toLowerCase().includes('cook') ||
      rawAction.toLowerCase().includes('burn')
    if (!isToro) return
    const cleanAction = rawAction
      .replace(/^FORGE_SIM_|^FORGED_|^FORGE_TAP_|^LAUNCH_|^COOK_|^UNCOOK_/i, '')
      .replace(/_/g, ' ')
      .trim()
    const cleanDetail = `${cleanAction || 'toroSOL'} · floor up`.slice(0, 48)
    pushTapeItem(
      {
        id: `pulse-${newest.key}`,
        tsMs: newest.tsMs || Date.now(),
        kind: rawAction.toUpperCase().includes('BURN') ? 'CRANK' : 'COOK',
        symbol: 'toroSOL',
        mint: CHAIN.TORO_MINT,
        detail: cleanDetail,
        badge: rawAction.toUpperCase().includes('BURN') ? 'BURN' : 'TRADE',
        txSig: newest.txSig,
        isFresh: true,
      },
      false,
    )
  }, [pulse.livePlays])

  // Seed tape with real recent on-chain protocol events if empty on first paint,
  // strictly hiding ALL dead 62c8kgj1 program coins (#1132)!
  const isDeadItem = (mint: string, sym: string, detail: string) => {
    if (mint && (opts.deadMints?.has(mint) || DEAD_LEGACY_MINTS.has(mint))) return true
    if (isDeadProgramSymbol(sym) || isDeadProgramSymbol(detail)) return true
    return false
  }
  const cleanStreamEvents = streamEvents.filter((ev) => !isDeadItem(ev.mint, ev.symbol, ev.detail))
  const seededEvents: WrapLiveTapeItem[] = cleanStreamEvents.length > 0
    ? cleanStreamEvents
    : (opts.recentProtocolEvents || [])
        .filter((ev) => !isDeadItem(ev.mint || '', ev.symbol || '', ev.label || ''))
        .slice(0, 8)
        .map((ev) => {
          const k = String(ev.kind || '').toUpperCase()
          const mappedKind: WrapLiveTapeItem['kind'] =
            k === 'BURN' ? 'CRANK' : k === 'MINT' ? 'COOK' : k === 'REDEEM' || k === 'UNWRAP' ? 'UNCOOK' : 'PULSE'
          const rawLabel = String(ev.label || `${ev.kind || 'trade'} ${ev.symbol || 'toroSOL'}`)
            .replace(/_/g, ' ')
            .toLowerCase()
          return {
            id: `proto-${ev.sig}-${ev.ixIndex}`,
            tsMs: (ev.blockTime || Math.floor(Date.now() / 1000)) * 1000,
            kind: mappedKind,
            symbol: ev.symbol || 'toroSOL',
            mint: ev.mint || CHAIN.TORO_MINT,
            detail: rawLabel.replace(/^torosol\s+/i, '').trim() || 'live transfer',
            badge: mappedKind === 'CRANK' ? 'BURN' : mappedKind === 'COOK' ? 'COOK' : 'TRADE',
            txSig: ev.sig,
          }
        })

  const combinedSlot = Math.max(localSlot, pulse.slot)
  const combinedNav = firstKnown(localNavSol, opts.fallbackNavSol, pulse.toroSolNavSol || null)
  const combinedTicks = localTicks + pulse.tickSeq
  const isLive = localConnected || pulse.connected

  return {
    connected: isLive,
    localConnected,
    pulseConnected: pulse.connected,
    ticks: combinedTicks,
    slot: combinedSlot,
    navSol: combinedNav,
    solUsd: firstKnown(localSolUsd, opts.fallbackSolUsd),
    tapeItems: seededEvents,
    freshMints,
    pushTapeItem,
  }
}
