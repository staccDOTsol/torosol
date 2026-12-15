import { Buffer } from 'buffer'
import { PublicKey, SystemProgram, TransactionInstruction, type AccountMeta } from '@solana/web3.js'
import { CHAIN, shortAddr } from './constants'
import { calcT22CeilingFee } from './protocolMath'
import type { LaunchedAssetItem } from './types'

// =============================================================================
// Canonical Mainnet Addresses for `62c8kgj1MYxCsXqVkxBuTcdKZaBu5rwvkrH1uRpLAiHm`
// =============================================================================

export const TORO_PROTOCOL_PROGRAM_PK = new PublicKey(CHAIN.TORO_PROTOCOL_PROGRAM)
export const TOKEN_PROGRAM_PK = new PublicKey(CHAIN.TOKEN_PROGRAM)
export const TOKEN_2022_PROGRAM_PK = new PublicKey(CHAIN.TOKEN_2022_PROGRAM)
export const ATA_PROGRAM_PK = new PublicKey(CHAIN.ATA_PROGRAM)
export const ORCA_WHIRLPOOL_PROGRAM_PK = new PublicKey(CHAIN.ORCA_PROGRAM)
export const MEMO_PROGRAM_PK = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr')
export const STAKE_PROGRAM_PK = new PublicKey('Stake11111111111111111111111111111111111111')
export const SYSVAR_CLOCK_PK = new PublicKey('SysvarC1ock11111111111111111111111111111111')
export const SYSVAR_STAKE_HISTORY_PK = new PublicKey('SysvarStakeHistory1111111111111111111111111')

export const WSOL_MINT_PK = new PublicKey(CHAIN.WSOL_MINT)
export const USDC_MINT_PK = new PublicKey(CHAIN.USDC_MINT)
export const TOROSOL_MINT_PK = new PublicKey(CHAIN.TORO_MINT)
export const TOROSOL_STAKE_POOL_PK = new PublicKey(CHAIN.STAKE_POOL)
export const TOROSOL_STAKE_POOL_PROGRAM_PK = new PublicKey(CHAIN.STAKE_POOL_PROGRAM)
export const TOROSOL_RESERVE_STAKE_PK = new PublicKey(CHAIN.RESERVE_STAKE)
export const TOROSOL_MANAGER_FEE_ATA_PK = new PublicKey(CHAIN.MANAGER_FEE_ATA)

export const MIN_SQRT_PRICE_X64 = 4295048016n + 1n
export const MAX_SQRT_PRICE_X64 = 79226673515401279992447579055n - 1n
export const IX_ORCA_SWAP_V2 = Uint8Array.from([43, 4, 237, 11, 26, 201, 30, 98])

// =============================================================================
// USD-Normalized Dynamic Token Catalog & Route Quote Engine
// ZERO static tables of 62c8kgj1 launches or WrapVaults: populated 100% from live on-chain discovery!
// =============================================================================

export interface RouterTokenOption {
  mint: string
  symbol: string
  name?: string
  imageUrl?: string
  accentColor?: string
  isProtocolLaunch?: boolean
  floorGainPct?: number
  tvlUsd?: number
  kind: 'NATIVE' | 'TOROSOL' | 'LST' | 'STABLE' | 'WRAPPED' | 'CUSTOM'
  decimals: number
  t22FeeBps: number
  usdPrice: number
  solPerToken: number
  floorInUnderlying: number
  stackedFloorMultiplier: number
  underlyingMint?: string
  rootUnderlyingMint?: string
  wrapDepth: number
  isWrap?: boolean
}

const USD_STABLE_MINTS = new Set<string>([
  CHAIN.USDC_MINT,
  CHAIN.USDT_MINT,
  '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo', // PYUSD
  '2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH', // USDG
  'USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA', // USDS
])

/**
 * Resolves the root underlying mint, recursive stacked floor multiplier, and USD price
 * for any asset (including depth-1/depth-2+ PR #694 Shield Wraps like `toroUSDC` & `toro2USDC`!).
 */
export function resolveAssetValuation(
  asset: LaunchedAssetItem,
  assetByMint: Map<string, LaunchedAssetItem>,
  solUsd: number,
  toroNavSol: number,
): {
  decimals: number
  usdPrice: number
  solPerToken: number
  rootUnderlyingMint: string
  wrapDepth: number
  stackedMultiplier: number
} {
  // No fixed fallback: an unknown price stays NaN and renders as unknown.
  const safeSolUsd = Number.isFinite(solUsd) && solUsd > 0 ? solUsd : Number.NaN
  const safeToroNav = Number.isFinite(toroNavSol) && toroNavSol > 0 ? toroNavSol : Number.NaN

  if (asset.mint === CHAIN.TORO_MINT) {
    const nav = asset.navFloorSol > 0 ? asset.navFloorSol : safeToroNav
    return {
      decimals: 9,
      usdPrice: nav * safeSolUsd,
      solPerToken: nav,
      rootUnderlyingMint: CHAIN.WSOL_MINT,
      wrapDepth: 0,
      stackedMultiplier: nav,
    }
  }

  if (asset.kind !== 'WRAPPED_SPL_T22') {
    // StakePool LST denominated in SOL
    const nav = asset.navFloorSol > 0 ? asset.navFloorSol : 1.0
    return {
      decimals: 9,
      usdPrice: nav * safeSolUsd,
      solPerToken: nav,
      rootUnderlyingMint: CHAIN.WSOL_MINT,
      wrapDepth: 0,
      stackedMultiplier: nav,
    }
  }

  // Walk recursive WrapVault chain (e.g. toro2USDC -> toroUSDC -> USDC)
  let cur: LaunchedAssetItem | undefined = asset
  let depth = 0
  let stacked = 1.0
  let rootMint = asset.underlyingMint || CHAIN.USDC_MINT
  const visited = new Set<string>()

  while (cur && cur.kind === 'WRAPPED_SPL_T22' && depth < 8 && !visited.has(cur.mint)) {
    visited.add(cur.mint)
    depth += 1
    const layerNav = cur.navFloorSol > 0 ? cur.navFloorSol : 1.0
    stacked *= layerNav
    rootMint = cur.underlyingMint || rootMint
    cur = assetByMint.get(rootMint)
  }

  const effectiveDepth = Math.max(depth, asset.wrapDepth ?? 1)
  const rawStacked = (asset as LaunchedAssetItem & { stackedFloorMultiplier?: number }).stackedFloorMultiplier
  const effectiveStacked = rawStacked && rawStacked > stacked ? rawStacked : stacked

  if (USD_STABLE_MINTS.has(rootMint)) {
    const usdPrice = effectiveStacked * 1.0
    return {
      decimals: 6,
      usdPrice,
      solPerToken: safeSolUsd > 0 ? usdPrice / safeSolUsd : 0,
      rootUnderlyingMint: rootMint,
      wrapDepth: effectiveDepth,
      stackedMultiplier: effectiveStacked,
    }
  }

  if (rootMint === CHAIN.TORO_MINT) {
    const solPerToken = effectiveStacked * safeToroNav
    return {
      decimals: 9,
      usdPrice: solPerToken * safeSolUsd,
      solPerToken,
      rootUnderlyingMint: rootMint,
      wrapDepth: effectiveDepth,
      stackedMultiplier: effectiveStacked,
    }
  }

  // Root is SOL or an LST denominated in SOL
  const rootAsset = assetByMint.get(rootMint)
  const rootSol = rootAsset && rootAsset.navFloorSol > 0 ? rootAsset.navFloorSol : 1.0
  const solPerToken = effectiveStacked * rootSol
  return {
    decimals: 9,
    usdPrice: solPerToken * safeSolUsd,
    solPerToken,
    rootUnderlyingMint: rootMint,
    wrapDepth: effectiveDepth,
    stackedMultiplier: effectiveStacked,
  }
}

export function buildRouterTokenCatalog(args: {
  assets: LaunchedAssetItem[]
  navSol: number
  solUsd: number
  t22Bps: number
}): RouterTokenOption[] {
  const { assets, navSol, solUsd, t22Bps } = args
  // No fixed fallback: an unknown price stays NaN and renders as unknown.
  const safeSolUsd = Number.isFinite(solUsd) && solUsd > 0 ? solUsd : Number.NaN
  const safeNav = Number.isFinite(navSol) && navSol > 0 ? navSol : Number.NaN
  const assetByMint = new Map<string, LaunchedAssetItem>()
  for (const a of assets) assetByMint.set(a.mint, a)

  const toroAsset = assetByMint.get(CHAIN.TORO_MINT)
  const liveToroNav = toroAsset && toroAsset.navFloorSol > 0 ? toroAsset.navFloorSol : safeNav
  const liveToroFeeBps =
    toroAsset && Number.isFinite(toroAsset.currentFeeBps) ? toroAsset.currentFeeBps : t22Bps

  const base: RouterTokenOption[] = [
    {
      mint: CHAIN.WSOL_MINT,
      symbol: 'SOL',
      name: 'Solana',
      accentColor: '#9945ff',
      kind: 'NATIVE',
      decimals: 9,
      t22FeeBps: 0,
      usdPrice: safeSolUsd,
      solPerToken: 1,
      floorInUnderlying: 1,
      stackedFloorMultiplier: 1,
      rootUnderlyingMint: CHAIN.WSOL_MINT,
      wrapDepth: 0,
    },
    {
      mint: CHAIN.TORO_MINT,
      symbol: toroAsset?.symbol || 'toroSOL',
      name: toroAsset?.name || 'toroSOL Flagship LST',
      imageUrl: toroAsset?.imageUrl,
      accentColor: '#ffb800',
      isProtocolLaunch: true,
      floorGainPct: Math.max(0, (liveToroNav - 1) * 100),
      tvlUsd: toroAsset ? toroAsset.tvlSol * safeSolUsd : undefined,
      kind: 'TOROSOL',
      decimals: 9,
      t22FeeBps: liveToroFeeBps,
      usdPrice: liveToroNav * safeSolUsd,
      solPerToken: liveToroNav,
      floorInUnderlying: liveToroNav,
      stackedFloorMultiplier: liveToroNav,
      underlyingMint: CHAIN.WSOL_MINT,
      rootUnderlyingMint: CHAIN.WSOL_MINT,
      wrapDepth: 0,
    },
    {
      mint: CHAIN.USDC_MINT,
      symbol: 'USDC',
      name: 'USD Coin',
      accentColor: '#2775ca',
      kind: 'STABLE',
      decimals: 6,
      t22FeeBps: 0,
      usdPrice: 1.0,
      solPerToken: 1 / safeSolUsd,
      floorInUnderlying: 1,
      stackedFloorMultiplier: 1,
      rootUnderlyingMint: CHAIN.USDC_MINT,
      wrapDepth: 0,
    },
    {
      mint: CHAIN.USDT_MINT,
      symbol: 'USDT',
      name: 'Tether USD',
      accentColor: '#26a17b',
      kind: 'STABLE',
      decimals: 6,
      t22FeeBps: 0,
      usdPrice: 1.0,
      solPerToken: 1 / safeSolUsd,
      floorInUnderlying: 1,
      stackedFloorMultiplier: 1,
      rootUnderlyingMint: CHAIN.USDT_MINT,
      wrapDepth: 0,
    },
  ]

  const seen = new Set(base.map((t) => t.mint))

  // Add all live discovered toro-protocol launches right after SOL / toroSOL / USDC / USDT
  for (const a of assets) {
    if (seen.has(a.mint)) continue
    seen.add(a.mint)
    const val = resolveAssetValuation(a, assetByMint, safeSolUsd, liveToroNav)
    const isWrap = a.kind === 'WRAPPED_SPL_T22'
    const layerFloor = a.navFloorSol > 0 ? a.navFloorSol : 1
    const gainPct = Math.max(0, (val.stackedMultiplier - 1) * 100)
    base.push({
      mint: a.mint,
      symbol: a.symbol,
      name: a.name || a.symbol,
      imageUrl: a.imageUrl,
      accentColor: isWrap ? '#06b6d4' : '#10b981',
      isProtocolLaunch: true,
      floorGainPct: gainPct,
      tvlUsd: a.tvlSol * safeSolUsd,
      kind: isWrap ? 'WRAPPED' : 'LST',
      decimals: val.decimals,
      t22FeeBps: a.currentFeeBps,
      usdPrice: val.usdPrice,
      solPerToken: val.solPerToken,
      floorInUnderlying: layerFloor,
      stackedFloorMultiplier: val.stackedMultiplier,
      underlyingMint: a.underlyingMint,
      rootUnderlyingMint: val.rootUnderlyingMint,
      wrapDepth: val.wrapDepth,
      isWrap,
    })
  }

  // Canonical external StakePool LSTs
  const extLsts: Array<{ mint: string; symbol: string; name: string; solPerToken: number; accent: string }> = [
    { mint: CHAIN.JITOSOL_MINT, symbol: 'JitoSOL', name: 'Jito Staked SOL', solPerToken: 1.24, accent: '#22c55e' },
    { mint: CHAIN.MSOL_MINT, symbol: 'mSOL', name: 'Marinade Staked SOL', solPerToken: 1.33, accent: '#38bdf8' },
    { mint: CHAIN.INF_MINT, symbol: 'INF', name: 'Sanctum Infinity', solPerToken: 1.38, accent: '#c084fc' },
    { mint: CHAIN.BSOL_MINT, symbol: 'bSOL', name: 'BlazeStake Staked SOL', solPerToken: 1.21, accent: '#f97316' },
    { mint: CHAIN.JUPSOL_MINT, symbol: 'JupSOL', name: 'Jupiter Staked SOL', solPerToken: 1.15, accent: '#84cc16' },
    { mint: CHAIN.HSOL_MINT, symbol: 'hSOL', name: 'Helius Staked SOL', solPerToken: 1.13, accent: '#ef4444' },
  ]
  for (const l of extLsts) {
    if (seen.has(l.mint)) continue
    seen.add(l.mint)
    base.push({
      mint: l.mint,
      symbol: l.symbol,
      name: l.name,
      accentColor: l.accent,
      kind: 'LST',
      decimals: 9,
      t22FeeBps: 0,
      usdPrice: l.solPerToken * safeSolUsd,
      solPerToken: l.solPerToken,
      floorInUnderlying: l.solPerToken,
      stackedFloorMultiplier: l.solPerToken,
      underlyingMint: CHAIN.WSOL_MINT,
      rootUnderlyingMint: CHAIN.WSOL_MINT,
      wrapDepth: 0,
    })
  }

  return base
}

export interface LocalRouteQuote {
  inUsdValue: number
  netReceived: number
  netReceivedUsd: number
  effectiveT22Bps: number
  poolFeeBps: number
  burntToroSink: number
  routeKind: string
  routeLabel: string
  hops: Array<{ label: string; detail: string; accent?: 'cyan' | 'gold' | 'green' }>
}

export function computeLocalRouteQuote(args: {
  inTok: RouterTokenOption
  outTok: RouterTokenOption
  amountIn: number
  catalog: RouterTokenOption[]
  navSol: number
  solUsd: number
}): LocalRouteQuote {
  const { inTok, outTok, amountIn, catalog, navSol } = args
  const amt = Number.isFinite(amountIn) && amountIn > 0 ? amountIn : 0
  const byMint = new Map(catalog.map((t) => [t.mint, t]))
  const inUsdValue = amt * inTok.usdPrice

  // 1. Direct SOL -> toroSOL or SOL -> LaunchedLst (0% NAV DepositSol)
  if (inTok.mint === CHAIN.WSOL_MINT && (outTok.mint === CHAIN.TORO_MINT || outTok.kind === 'LST')) {
    const netOut = outTok.usdPrice > 0 ? inUsdValue / outTok.usdPrice : 0
    return {
      inUsdValue,
      netReceived: netOut,
      netReceivedUsd: netOut * outTok.usdPrice,
      effectiveT22Bps: 0,
      poolFeeBps: 0,
      burntToroSink: 0,
      routeKind: 'DIRECT_STAKEPOOL_MINT',
      routeLabel: '0% NAV StakePool Mint',
      hops: [
        { label: inTok.symbol, detail: 'Native SOL' },
        { label: '0% NAV', detail: 'SP12tWFx DepositSol', accent: 'green' },
        { label: outTok.symbol, detail: `${outTok.floorInUnderlying.toFixed(4)} SOL floor`, accent: 'gold' },
      ],
    }
  }

  // 1b. Direct toroSOL -> SOL (Instant Sanctum SP12tWFx StakePool Reserve Redeem, zero 62c8kgj1)
  if (inTok.mint === CHAIN.TORO_MINT && outTok.mint === CHAIN.WSOL_MINT) {
    const withdrawFeeBps = 15
    const grossSol = amt * navSol
    const netSol = grossSol * (1 - withdrawFeeBps / 10_000)
    return {
      inUsdValue,
      netReceived: netSol,
      netReceivedUsd: netSol * outTok.usdPrice,
      effectiveT22Bps: 0,
      poolFeeBps: withdrawFeeBps,
      burntToroSink: 0,
      routeKind: 'INSTANT_NAV_REDEEM',
      routeLabel: 'Sanctum SP12tWFx Floor Redeem',
      hops: [
        { label: 'toroSOL', detail: 'Input' },
        { label: 'SP12tWFx', detail: '0.15% Reserve Redeem', accent: 'cyan' },
        { label: 'SOL', detail: 'Instant Floor', accent: 'green' },
      ],
    }
  }

  // 2. Direct or Recursive PR #694 Wrap Chain (e.g. USDC -> toroUSDC -> toro2USDC)
  const wrapChain: RouterTokenOption[] = []
  let cursor: RouterTokenOption | undefined = outTok
  const visitedWrap = new Set<string>()
  while (cursor && cursor.isWrap && cursor.underlyingMint && !visitedWrap.has(cursor.mint)) {
    visitedWrap.add(cursor.mint)
    wrapChain.unshift(cursor)
    if (cursor.underlyingMint === inTok.mint) break
    cursor = byMint.get(cursor.underlyingMint)
  }
  if (wrapChain.length > 0 && wrapChain[0]?.underlyingMint === inTok.mint) {
    let curAmt = amt
    let totalT22Bps = 0
    const hops: LocalRouteQuote['hops'] = [{ label: inTok.symbol, detail: 'Input' }]
    for (let i = 0; i < wrapChain.length; i++) {
      const layer = wrapChain[i]!
      const prevTok = i === 0 ? inTok : wrapChain[i - 1]!
      // Transferring T22 underlying into WrapVault escrow incurs prevTok's T22 transfer fee (burned into floor!)
      const feeBps = prevTok.t22FeeBps
      const afterFee = feeBps > 0 ? calcT22CeilingFee(curAmt, feeBps).net : curAmt
      totalT22Bps += feeBps
      curAmt = layer.floorInUnderlying > 0 ? afterFee / layer.floorInUnderlying : afterFee
      hops.push({
        label: layer.symbol,
        detail: `62c8kgj1 Wrap (0% mint)`,
        accent: i === wrapChain.length - 1 ? 'gold' : 'cyan',
      })
    }
    return {
      inUsdValue,
      netReceived: curAmt,
      netReceivedUsd: curAmt * outTok.usdPrice,
      effectiveT22Bps: totalT22Bps,
      poolFeeBps: 0,
      burntToroSink: 0,
      routeKind: wrapChain.length > 1 ? 'RECURSIVE_WRAP_CHAIN' : 'DIRECT_WRAP',
      routeLabel: wrapChain.length > 1 ? `62c8kgj1 ${wrapChain.length}-Layer Shield Wrap` : '62c8kgj1 0% Shield Wrap',
      hops,
    }
  }

  // 3. Direct or Recursive PR #694 Unwrap Chain (e.g. toro2USDC -> toroUSDC -> USDC)
  const unwrapChain: RouterTokenOption[] = []
  let uCur: RouterTokenOption | undefined = inTok
  const visitedUnwrap = new Set<string>()
  while (uCur && uCur.isWrap && uCur.underlyingMint && !visitedUnwrap.has(uCur.mint)) {
    visitedUnwrap.add(uCur.mint)
    unwrapChain.push(uCur)
    if (uCur.underlyingMint === outTok.mint) break
    uCur = byMint.get(uCur.underlyingMint)
  }
  if (unwrapChain.length > 0 && unwrapChain[unwrapChain.length - 1]?.underlyingMint === outTok.mint) {
    let curAmt = amt
    let totalT22Bps = 0
    const hops: LocalRouteQuote['hops'] = [{ label: inTok.symbol, detail: 'Wrapped input' }]
    for (let i = 0; i < unwrapChain.length; i++) {
      const layer = unwrapChain[i]!
      const nextTok = byMint.get(layer.underlyingMint!) ?? outTok
      // Unwrap burns wrapped token (0% T22 burn) and transfers underlying out of escrow (incurs underlying T22 if any)
      const grossUnderlying = curAmt * layer.floorInUnderlying
      const nextFeeBps = nextTok.t22FeeBps
      const netUnderlying = nextFeeBps > 0 ? calcT22CeilingFee(grossUnderlying, nextFeeBps).net : grossUnderlying
      totalT22Bps += nextFeeBps
      curAmt = netUnderlying
      hops.push({
        label: nextTok.symbol,
        detail: `62c8kgj1 Floor Unwrap`,
        accent: i === unwrapChain.length - 1 ? 'green' : 'cyan',
      })
    }
    return {
      inUsdValue,
      netReceived: curAmt,
      netReceivedUsd: curAmt * outTok.usdPrice,
      effectiveT22Bps: totalT22Bps,
      poolFeeBps: 0,
      burntToroSink: 0,
      routeKind: unwrapChain.length > 1 ? 'RECURSIVE_UNWRAP_CHAIN' : 'DIRECT_UNWRAP',
      routeLabel: unwrapChain.length > 1 ? `62c8kgj1 ${unwrapChain.length}-Layer Floor Exit` : '62c8kgj1 Floor Exit',
      hops,
    }
  }

  // 4. Cross-Asset SOL -> USD Shield Wrap (SOL -> USDC [Orca 4bp] -> toroUSDC -> toro2USDC)
  if (inTok.mint === CHAIN.WSOL_MINT && outTok.isWrap && USD_STABLE_MINTS.has(outTok.rootUnderlyingMint || '')) {
    const poolFeeBps = 4
    const usdcAfterSwap = inUsdValue * (1 - poolFeeBps / 10_000)
    const layers: RouterTokenOption[] = []
    let c: RouterTokenOption | undefined = outTok
    const seenL = new Set<string>()
    while (c && c.isWrap && !seenL.has(c.mint)) {
      seenL.add(c.mint)
      layers.unshift(c)
      if (USD_STABLE_MINTS.has(c.underlyingMint || '')) break
      c = c.underlyingMint ? byMint.get(c.underlyingMint) : undefined
    }
    let curAmt = usdcAfterSwap
    let totalT22Bps = 0
    const hops: LocalRouteQuote['hops'] = [
      { label: 'SOL', detail: 'Native SOL' },
      { label: 'USDC', detail: 'Orca 4bp', accent: 'cyan' },
    ]
    for (let i = 0; i < layers.length; i++) {
      const layer = layers[i]!
      const prevFee = i === 0 ? 0 : layers[i - 1]!.t22FeeBps
      const afterFee = prevFee > 0 ? calcT22CeilingFee(curAmt, prevFee).net : curAmt
      totalT22Bps += prevFee
      curAmt = layer.floorInUnderlying > 0 ? afterFee / layer.floorInUnderlying : afterFee
      hops.push({
        label: layer.symbol,
        detail: '62c8kgj1 Wrap',
        accent: i === layers.length - 1 ? 'gold' : 'cyan',
      })
    }
    return {
      inUsdValue,
      netReceived: curAmt,
      netReceivedUsd: curAmt * outTok.usdPrice,
      effectiveT22Bps: totalT22Bps,
      poolFeeBps,
      burntToroSink: 0,
      routeKind: 'SOL_TO_WRAPPED_USD',
      routeLabel: `62c8kgj1 Atomic 1-Tx (${hops.map((h) => h.label).join(' -> ')})`,
      hops,
    }
  }

  // 5. Cross-Asset USD Shield Wrap -> SOL (toro2USDC -> toroUSDC -> USDC -> SOL)
  if (inTok.isWrap && USD_STABLE_MINTS.has(inTok.rootUnderlyingMint || '') && outTok.mint === CHAIN.WSOL_MINT) {
    const poolFeeBps = 4
    let curAmt = amt
    let totalT22Bps = 0
    let c: RouterTokenOption | undefined = inTok
    const seenL = new Set<string>()
    const hops: LocalRouteQuote['hops'] = [{ label: inTok.symbol, detail: 'Wrapped input' }]
    while (c && c.isWrap && c.underlyingMint && !seenL.has(c.mint)) {
      seenL.add(c.mint)
      const nextTok = byMint.get(c.underlyingMint)
      const gross = curAmt * c.floorInUnderlying
      const nextFee = nextTok?.t22FeeBps ?? 0
      curAmt = nextFee > 0 ? calcT22CeilingFee(gross, nextFee).net : gross
      totalT22Bps += nextFee
      hops.push({
        label: nextTok?.symbol ?? 'USDC',
        detail: '62c8kgj1 Unwrap',
        accent: 'cyan',
      })
      if (USD_STABLE_MINTS.has(c.underlyingMint)) break
      c = nextTok
    }
    const netSol = outTok.usdPrice > 0 ? (curAmt * (1 - poolFeeBps / 10_000)) / outTok.usdPrice : 0
    hops.push({ label: 'SOL', detail: 'Orca 4bp', accent: 'green' })
    return {
      inUsdValue,
      netReceived: netSol,
      netReceivedUsd: netSol * outTok.usdPrice,
      effectiveT22Bps: totalT22Bps,
      poolFeeBps,
      burntToroSink: 0,
      routeKind: 'WRAPPED_USD_TO_SOL',
      routeLabel: `62c8kgj1 Atomic 1-Tx (${hops.map((h) => h.label).join(' -> ')})`,
      hops,
    }
  }

  // 6. LST_A <-> LST_B (atomic 62c8kgj1 swap_lst_to_lst disc 36)
  if (
    (inTok.kind === 'LST' || inTok.kind === 'TOROSOL') &&
    (outTok.kind === 'LST' || outTok.kind === 'TOROSOL')
  ) {
    const routerFeeBps = 10
    const effectiveT22Bps = inTok.t22FeeBps
    const afterIn = effectiveT22Bps > 0 ? calcT22CeilingFee(amt, effectiveT22Bps).net : amt
    const afterInUsd = afterIn * inTok.usdPrice
    const netOut = outTok.usdPrice > 0 ? (afterInUsd * (1 - routerFeeBps / 10_000)) / outTok.usdPrice : 0
    const burntToroSink = navSol > 0 && args.solUsd > 0 ? ((inUsdValue * routerFeeBps) / 10_000 / args.solUsd) / navSol : 0
    return {
      inUsdValue,
      netReceived: netOut,
      netReceivedUsd: netOut * outTok.usdPrice,
      effectiveT22Bps,
      poolFeeBps: routerFeeBps,
      burntToroSink,
      routeKind: 'SWAP_LST_TO_LST',
      routeLabel: '62c8kgj1 PR #4 LST-to-LST (disc 36)',
      hops: [
        { label: inTok.symbol, detail: 'StakePool Withdraw' },
        { label: '62c8kgj1', detail: 'disc 36 SOL Bridge', accent: 'gold' },
        { label: outTok.symbol, detail: '0% NAV Deposit', accent: 'green' },
      ],
    }
  }

  // 7. General USD-normalized multi-hop route via toroSOL / Orca / 62c8kgj1
  const poolFeeBps = inTok.mint === CHAIN.WSOL_MINT && outTok.mint === CHAIN.USDC_MINT ? 4 : 30
  const effectiveT22Bps = inTok.t22FeeBps + outTok.t22FeeBps
  const grossOut = outTok.usdPrice > 0 ? (inUsdValue * (1 - poolFeeBps / 10_000)) / outTok.usdPrice : 0
  const netOut = effectiveT22Bps > 0 ? calcT22CeilingFee(grossOut, effectiveT22Bps).net : grossOut
  const burntToroSink =
    navSol > 0 && args.solUsd > 0 && (inTok.mint === CHAIN.TORO_MINT || outTok.mint === CHAIN.TORO_MINT)
      ? ((inUsdValue * 0.002) / args.solUsd) / navSol
      : 0

  return {
    inUsdValue,
    netReceived: netOut,
    netReceivedUsd: netOut * outTok.usdPrice,
    effectiveT22Bps,
    poolFeeBps,
    burntToroSink,
    routeKind: 'TORO_PROTOCOL_ROUTE',
    routeLabel: '62c8kgj1 Closed (Read-Only)',
    hops: [
      { label: inTok.symbol, detail: 'Input' },
      { label: '62c8kgj1', detail: 'Closed · Read-Only', accent: 'gold' },
      { label: outTok.symbol, detail: 'Output', accent: 'green' },
    ],
  }
}

// =============================================================================
// Bit-Exact `62c8kgj1MYxCsXqVkxBuTcdKZaBu5rwvkrH1uRpLAiHm` PDA & Ix Builders
// (Synced with `toro-launchpad-v2/scripts/mainnet_e2e_litany.ts` & `#878`)
// =============================================================================

function u64le(v: bigint): Buffer {
  const b = Buffer.alloc(8)
  b.writeBigUInt64LE(v < 0n ? 0n : v, 0)
  return b
}

function u128le(v: bigint): Buffer {
  const b = Buffer.alloc(16)
  b.writeBigUInt64LE(v & 0xffffffffffffffffn, 0)
  b.writeBigUInt64LE(v >> 64n, 8)
  return b
}

export function deriveAtaPk(owner: PublicKey, mint: PublicKey, tokenProgram: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [owner.toBuffer(), tokenProgram.toBuffer(), mint.toBuffer()],
    ATA_PROGRAM_PK,
  )[0]
}

export function deriveEventAuthorityPda(programId = TORO_PROTOCOL_PROGRAM_PK): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([Buffer.from('__event_authority')], programId)
}

export function deriveActorRefPda(
  scope: PublicKey,
  actor: PublicKey,
  programId = TORO_PROTOCOL_PROGRAM_PK,
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([Buffer.from('actor-ref'), scope.toBuffer(), actor.toBuffer()], programId)
}

export function deriveWrapVaultPda(
  unwrappedMint: PublicKey,
  vaultId: bigint,
  programId = TORO_PROTOCOL_PROGRAM_PK,
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from('wrap-vault'), unwrappedMint.toBuffer(), u64le(vaultId)],
    programId,
  )
}

export function deriveWrapVaultSubPdas(
  unwrappedMint: PublicKey,
  vaultId: bigint,
  programId = TORO_PROTOCOL_PROGRAM_PK,
) {
  const [wrapVault] = deriveWrapVaultPda(unwrappedMint, vaultId, programId)
  const [wrappedMint] = PublicKey.findProgramAddressSync([Buffer.from('wrapped-mint'), wrapVault.toBuffer()], programId)
  const [escrow] = PublicKey.findProgramAddressSync([Buffer.from('wrap-escrow'), wrapVault.toBuffer()], programId)
  const [feeVault] = PublicKey.findProgramAddressSync([Buffer.from('wrap-fee-vault'), wrapVault.toBuffer()], programId)
  const [protocolFeeTreasury] = PublicKey.findProgramAddressSync(
    [Buffer.from('wrap-treasury'), wrapVault.toBuffer()],
    programId,
  )
  return { wrapVault, wrappedMint, escrow, feeVault, protocolFeeTreasury }
}

export function deriveRouterReferralPda(lstMint: PublicKey, programId = TORO_PROTOCOL_PROGRAM_PK): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([Buffer.from('fee'), lstMint.toBuffer()], programId)
}

export function deriveRouterSolBridgePda(actor: PublicKey, programId = TORO_PROTOCOL_PROGRAM_PK): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([Buffer.from('sol'), actor.toBuffer()], programId)
}

export function deriveRouterWsolBridgePda(
  actor: PublicKey,
  wsolMint = WSOL_MINT_PK,
  programId = TORO_PROTOCOL_PROGRAM_PK,
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([Buffer.from('wsol'), actor.toBuffer(), wsolMint.toBuffer()], programId)
}

export function deriveRouterLstBridgePda(
  actor: PublicKey,
  mint: PublicKey,
  programId = TORO_PROTOCOL_PROGRAM_PK,
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([Buffer.from('lst-bridge'), actor.toBuffer(), mint.toBuffer()], programId)
}

export function deriveStakePoolWithdrawAuthority(stakePool: PublicKey, stakePoolProgram: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([stakePool.toBuffer(), Buffer.from('withdraw')], stakePoolProgram)
}

export function ixInitWrapActorRef(params: {
  payer: PublicKey
  wrapVault: PublicKey
  actor: PublicKey
  programId?: PublicKey
}): TransactionInstruction {
  const programId = params.programId ?? TORO_PROTOCOL_PROGRAM_PK
  const [actorRef] = deriveActorRefPda(params.wrapVault, params.actor, programId)
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: params.payer, isSigner: true, isWritable: true },
      { pubkey: params.wrapVault, isSigner: false, isWritable: false },
      { pubkey: params.actor, isSigner: false, isWritable: false },
      { pubkey: actorRef, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([19]),
  })
}

export function ixWrapTokens(params: {
  user: PublicKey
  wrapVault: PublicKey
  unwrappedMint: PublicKey
  unwrappedTokenProgram: PublicKey
  wrappedMint: PublicKey
  escrow: PublicKey
  protocolFeeTreasury: PublicKey
  userUnwrappedAta: PublicKey
  userWrappedAta: PublicKey
  referrerWrappedAta?: PublicKey
  amount: bigint
  minWrappedOut: bigint
  programId?: PublicKey
}): TransactionInstruction {
  const programId = params.programId ?? TORO_PROTOCOL_PROGRAM_PK
  const [eventAuth] = deriveEventAuthorityPda(programId)
  const [actorRef] = deriveActorRefPda(params.wrapVault, params.user, programId)
  const keys: AccountMeta[] = [
    { pubkey: params.user, isSigner: true, isWritable: false },
    { pubkey: params.wrapVault, isSigner: false, isWritable: true },
    { pubkey: params.unwrappedMint, isSigner: false, isWritable: true },
    { pubkey: params.wrappedMint, isSigner: false, isWritable: true },
    { pubkey: params.escrow, isSigner: false, isWritable: true },
    { pubkey: params.userUnwrappedAta, isSigner: false, isWritable: true },
    { pubkey: params.userWrappedAta, isSigner: false, isWritable: true },
    { pubkey: params.unwrappedTokenProgram, isSigner: false, isWritable: false },
    { pubkey: TOKEN_2022_PROGRAM_PK, isSigner: false, isWritable: false },
    // Anchor v2 #[event_cpi] accounts MUST precede remaining_accounts
    { pubkey: eventAuth, isSigner: false, isWritable: false },
    { pubkey: programId, isSigner: false, isWritable: false },
    // PR #1508 remaining_accounts: [referrer_wrapped_ata, actor_ref, protocol_fee_treasury]
    { pubkey: params.referrerWrappedAta ?? params.userWrappedAta, isSigner: false, isWritable: true },
    { pubkey: actorRef, isSigner: false, isWritable: true },
    { pubkey: params.protocolFeeTreasury, isSigner: false, isWritable: true },
  ]
  return new TransactionInstruction({
    programId,
    keys,
    data: Buffer.concat([Buffer.from([11]), u64le(params.amount), u64le(params.minWrappedOut)]),
  })
}

export function ixUnwrapTokens(params: {
  user: PublicKey
  wrapVault: PublicKey
  unwrappedMint: PublicKey
  unwrappedTokenProgram: PublicKey
  wrappedMint: PublicKey
  escrow: PublicKey
  userWrappedAta: PublicKey
  userUnwrappedAta: PublicKey
  amount: bigint
  minUnwrappedOut: bigint
  programId?: PublicKey
}): TransactionInstruction {
  const programId = params.programId ?? TORO_PROTOCOL_PROGRAM_PK
  const [eventAuth] = deriveEventAuthorityPda(programId)
  const [actorRef] = deriveActorRefPda(params.wrapVault, params.user, programId)
  const keys: AccountMeta[] = [
    { pubkey: params.user, isSigner: true, isWritable: false },
    { pubkey: params.wrapVault, isSigner: false, isWritable: true },
    { pubkey: params.unwrappedMint, isSigner: false, isWritable: false },
    { pubkey: params.wrappedMint, isSigner: false, isWritable: true },
    { pubkey: params.escrow, isSigner: false, isWritable: true },
    { pubkey: params.userWrappedAta, isSigner: false, isWritable: true },
    { pubkey: params.userUnwrappedAta, isSigner: false, isWritable: true },
    { pubkey: params.unwrappedTokenProgram, isSigner: false, isWritable: false },
    { pubkey: TOKEN_2022_PROGRAM_PK, isSigner: false, isWritable: false },
    { pubkey: eventAuth, isSigner: false, isWritable: false },
    { pubkey: programId, isSigner: false, isWritable: false },
    { pubkey: actorRef, isSigner: false, isWritable: true },
  ]
  return new TransactionInstruction({
    programId,
    keys,
    data: Buffer.concat([Buffer.from([12]), u64le(params.amount), u64le(params.minUnwrappedOut)]),
  })
}

export function ixRouteViaToroSolPool(params: {
  payer: PublicKey
  userWsolAccount: PublicKey
  userAssetAccount: PublicKey
  assetMint: PublicKey
  assetTokenProgram: PublicKey
  whirlpool: PublicKey
  tokenVaultA: PublicKey
  tokenVaultB: PublicKey
  tickArray0: PublicKey
  tickArray1: PublicKey
  tickArray2: PublicKey
  oracle: PublicKey
  amountIn: bigint
  minOut: bigint
  direction: 0 | 1
  sqrtPriceLimit: bigint
  programId?: PublicKey
}): TransactionInstruction {
  const programId = params.programId ?? TORO_PROTOCOL_PROGRAM_PK
  const [toroWa] = deriveStakePoolWithdrawAuthority(TOROSOL_STAKE_POOL_PK, TOROSOL_STAKE_POOL_PROGRAM_PK)
  const [toroRef] = deriveRouterReferralPda(TOROSOL_MINT_PK, programId)
  const [solBridge] = deriveRouterSolBridgePda(params.payer, programId)
  const [wsolBridge] = deriveRouterWsolBridgePda(params.payer, WSOL_MINT_PK, programId)
  const [toroBridge] = deriveRouterLstBridgePda(params.payer, TOROSOL_MINT_PK, programId)
  const [eventAuth] = deriveEventAuthorityPda(programId)

  const keys: AccountMeta[] = [
    { pubkey: params.payer, isSigner: true, isWritable: true },
    { pubkey: params.payer, isSigner: true, isWritable: false },
    { pubkey: params.userWsolAccount, isSigner: false, isWritable: true },
    { pubkey: params.userAssetAccount, isSigner: false, isWritable: true },
    { pubkey: WSOL_MINT_PK, isSigner: false, isWritable: false },
    { pubkey: params.assetMint, isSigner: false, isWritable: false },
    { pubkey: TOROSOL_MINT_PK, isSigner: false, isWritable: true },
    { pubkey: TOKEN_PROGRAM_PK, isSigner: false, isWritable: false },
    { pubkey: params.assetTokenProgram, isSigner: false, isWritable: false },
    { pubkey: TOKEN_2022_PROGRAM_PK, isSigner: false, isWritable: false },
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    { pubkey: TOROSOL_STAKE_POOL_PROGRAM_PK, isSigner: false, isWritable: false },
    { pubkey: TOROSOL_STAKE_POOL_PK, isSigner: false, isWritable: true },
    { pubkey: toroWa, isSigner: false, isWritable: false },
    { pubkey: TOROSOL_RESERVE_STAKE_PK, isSigner: false, isWritable: true },
    { pubkey: TOROSOL_MANAGER_FEE_ATA_PK, isSigner: false, isWritable: true },
    { pubkey: toroRef, isSigner: false, isWritable: true },
    { pubkey: SYSVAR_CLOCK_PK, isSigner: false, isWritable: false },
    { pubkey: SYSVAR_STAKE_HISTORY_PK, isSigner: false, isWritable: false },
    { pubkey: STAKE_PROGRAM_PK, isSigner: false, isWritable: false },
    { pubkey: solBridge, isSigner: false, isWritable: true },
    { pubkey: wsolBridge, isSigner: false, isWritable: true },
    { pubkey: toroBridge, isSigner: false, isWritable: true },
    { pubkey: ORCA_WHIRLPOOL_PROGRAM_PK, isSigner: false, isWritable: false },
    { pubkey: MEMO_PROGRAM_PK, isSigner: false, isWritable: false },
    { pubkey: params.whirlpool, isSigner: false, isWritable: true },
    { pubkey: params.tokenVaultA, isSigner: false, isWritable: true },
    { pubkey: params.tokenVaultB, isSigner: false, isWritable: true },
    { pubkey: params.tickArray0, isSigner: false, isWritable: true },
    { pubkey: params.tickArray1, isSigner: false, isWritable: true },
    { pubkey: params.tickArray2, isSigner: false, isWritable: true },
    { pubkey: params.oracle, isSigner: false, isWritable: true },
    { pubkey: eventAuth, isSigner: false, isWritable: false },
    { pubkey: programId, isSigner: false, isWritable: false },
  ]
  const data = Buffer.concat([
    Buffer.from([41]),
    u64le(params.amountIn),
    u64le(params.minOut),
    Buffer.from([params.direction]),
    u128le(params.sqrtPriceLimit),
  ])
  return new TransactionInstruction({ programId, keys, data })
}

export function resolveFallbackTokenOption(mint: string, catalog: RouterTokenOption[]): RouterTokenOption {
  const hit = catalog.find((t) => t.mint === mint)
  if (hit) return hit
  return {
    mint,
    symbol: shortAddr(mint, 4),
    kind: 'CUSTOM',
    decimals: 9,
    t22FeeBps: 0,
    // Unknown mint: no invented price.
    usdPrice: Number.NaN,
    solPerToken: Number.NaN,
    floorInUnderlying: 1,
    stackedFloorMultiplier: 1,
    wrapDepth: 0,
  }
}
