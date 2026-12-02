// GET /api/portfolio?wallet=<pubkey>
// Live Solana mainnet wallet portfolio inspector for /portfolio and /portfolio/:wallet.
// Reads native SOL + SPL Token + Token-2022 accounts + live toroSOL/launched_assets floor values,
// computes automatic floor gain vs plain SOL, live holder rank/percentile, and wallet burn/keeper scores.
// 5s Cloudflare caches.default edge cache, ZERO KV writes!

import { ADDR, jsonResponse, rpcCall, type WorkerEnv } from './_shared'
import { PublicKey } from './_sol'
import { ALL_ORCA_VAULT_OWNERS, HOLDER_LEDGER_SEED } from './_holderLedgerSeed'
import {
  getIndexerStore,
  matchEdgeCache,
  putEdgeCache,
  roundNum,
  safeNonNeg,
  safePositive,
} from './_indexerStore'
import { fetchLiveToroSpotAndNav } from './_candlesEngine'
import { sanitizeTokenAvatarUrl } from './_mediaStore'
import { handleGetAssets, type AssetScreenerItem } from './assets'

export interface PortfolioAllocationSlice {
  symbol: string
  mint: string
  valueSol: number
  valueUsd: number
  pct: number
  color: string
}

export interface PortfolioHoldingItem {
  mint: string
  symbol: string
  name: string
  kind: 'TOROSOL' | 'LAUNCHED_LST' | 'WRAPPED_SPL_T22' | 'NATIVE_SOL' | 'SPL_TOKEN'
  tokenProgram: 'token-2022' | 'spl-token' | 'native'
  balance: number
  decimals: number
  navFloorSol: number
  spotPriceSol: number
  floorValueSol: number
  floorValueUsd: number
  spotValueSol: number
  autoFloorGainSol: number
  floorGainPct: number
  aggroPreset?: string
  imageUrl?: string
  sparkline?: number[]
}

export interface PortfolioActivityItem {
  sig: string
  kind: string
  blockTime: number
  toroBurned: number
  amountIn: number
  amountOut: number
  label: string
  detail: string
}

export interface PortfolioApiResponse {
  wallet: string
  updatedAt: string
  solUsd: number
  navSol: number
  spotSol: number
  summary: {
    nativeSol: number
    toroSolBalance: number
    toroSolFloorValueSol: number
    toroSolSpotValueSol: number
    totalFloorValueSol: number
    totalFloorValueUsd: number
    totalSpotValueSol: number
    totalSpotValueUsd: number
    autoFloorGainSol: number
    autoFloorGainUsd: number
    autoFloorGainPct: number
    vsPlainSolDeltaSol: number
    holderRank: number | null
    totalHolders: number
    holderPercentile: number | null
    holderTier: string
    totalToroBurned: number
    burnsCount: number
    keeperBountiesSol: number
    cranksCount: number
    costBasisSol: number | null
    unrealizedPnlSol: number | null
    realizedPnlSol: number | null
  }
  allocation: PortfolioAllocationSlice[]
  holdings: PortfolioHoldingItem[]
  recentActivity: PortfolioActivityItem[]
}

const PORTFOLIO_EDGE_TTL_MS = 5_000
const isolatePortfolioCache = new Map<string, { data: PortfolioApiResponse; at: number }>()

const ALLOC_COLORS = ['#f59e0b', '#10b981', '#38bdf8', '#a855f7', '#fb7185', '#94a3b8']

export function resetPortfolioCacheForTest(): void {
  isolatePortfolioCache.clear()
}

function classifyHolderTier(rank: number | null, percentile: number | null, toroBal: number): string {
  if (toroBal <= 0.000001) return 'SOL OBSERVER'
  if (rank === 1) return '#1 APEX BULL'
  if (rank !== null && rank <= 3) return 'PODIUM BULL'
  if (percentile !== null && percentile >= 90) return 'TOP 10% BULL'
  if (percentile !== null && percentile >= 75) return 'TOP 25% BULL'
  return 'UP-ONLY HOLDER'
}

interface ParsedTokenAcc {
  mint: string
  amount: number
  decimals: number
  tokenProgram: 'token-2022' | 'spl-token'
}

function parseTokenAccountList(
  raw: { value?: Array<{ account?: { data?: { parsed?: { info?: any } } } }> } | null,
  tokenProgram: 'token-2022' | 'spl-token',
): ParsedTokenAcc[] {
  const out: ParsedTokenAcc[] = []
  for (const item of raw?.value ?? []) {
    const info = item?.account?.data?.parsed?.info
    if (!info || typeof info.mint !== 'string') continue
    const uiAmt = safeNonNeg(info.tokenAmount?.uiAmount, 0)
    const decimals = Math.max(0, Math.floor(safeNonNeg(info.tokenAmount?.decimals, 9)))
    if (uiAmt > 0) {
      out.push({ mint: info.mint, amount: uiAmt, decimals, tokenProgram })
    }
  }
  return out
}

export async function handleGetPortfolio(
  env: WorkerEnv,
  walletRaw: string,
): Promise<PortfolioApiResponse> {
  const wallet = String(walletRaw || '').trim()
  if (!wallet) throw new Error('Missing wallet address')
  // Strict Solana PublicKey validation (throws on invalid base58/length)
  new PublicKey(wallet)

  const now = Date.now()
  const memHit = isolatePortfolioCache.get(wallet)
  if (memHit && now - memHit.at < PORTFOLIO_EDGE_TTL_MS) {
    return memHit.data
  }

  const edgeUrl = `https://torosol.fun/__internal_cache/portfolio_v4/${encodeURIComponent(wallet)}`
  const edgeHit = await matchEdgeCache<PortfolioApiResponse>(edgeUrl)
  if (edgeHit && edgeHit.updatedAt && now - Date.parse(edgeHit.updatedAt) < PORTFOLIO_EDGE_TTL_MS) {
    isolatePortfolioCache.set(wallet, { data: edgeHit, at: now })
    return edgeHit
  }

  const store = getIndexerStore(env)

  const [balRes, splAccsRes, t22AccsRes, largestRes, liveSnap, assetsRes, allEvents] = await Promise.all([
    rpcCall<{ value?: number }>(env, 'getBalance', [wallet, { commitment: 'confirmed' }]).catch(() => ({ value: 0 })),
    rpcCall<{ value?: Array<{ account?: { data?: { parsed?: { info?: any } } } }> }>(
      env,
      'getTokenAccountsByOwner',
      [wallet, { programId: ADDR.TOKEN_PROGRAM }, { encoding: 'jsonParsed', commitment: 'confirmed' }],
    ).catch(() => ({ value: [] })),
    rpcCall<{ value?: Array<{ account?: { data?: { parsed?: { info?: any } } } }> }>(
      env,
      'getTokenAccountsByOwner',
      [wallet, { programId: ADDR.TOKEN_2022_PROGRAM }, { encoding: 'jsonParsed', commitment: 'confirmed' }],
    ).catch(() => ({ value: [] })),
    rpcCall<{ value?: Array<{ address?: string; uiAmount?: number }> }>(
      env,
      'getTokenLargestAccounts',
      [ADDR.TORO_MINT, { commitment: 'confirmed' }],
    ).catch(() => ({ value: [] })),
    fetchLiveToroSpotAndNav(env),
    handleGetAssets(env).catch(() => null),
    store.getEvents({ limit: 500 }),
  ])

  const nativeSol = roundNum(safeNonNeg(balRes?.value, 0) / 1e9, 6)
  const navSol = safePositive(liveSnap.navSol, 2.12)
  const spotSol = safePositive(liveSnap.spotSol, navSol)
  const solUsd = safePositive(liveSnap.solUsd, 72.5)

  const assetByMint = new Map<string, AssetScreenerItem>()
  for (const a of assetsRes?.assets ?? []) {
    assetByMint.set(a.mint, a)
  }

  // Merge balances across all SPL & Token-2022 accounts for this wallet
  const byMint = new Map<string, ParsedTokenAcc>()
  for (const acc of [
    ...parseTokenAccountList(t22AccsRes, 'token-2022'),
    ...parseTokenAccountList(splAccsRes, 'spl-token'),
  ]) {
    const prev = byMint.get(acc.mint)
    if (prev) prev.amount += acc.amount
    else byMint.set(acc.mint, { ...acc })
  }

  const holdings: PortfolioHoldingItem[] = []
  let toroSolBalance = 0
  let totalFloorValueSol = nativeSol
  let totalSpotValueSol = nativeSol
  let autoFloorGainSol = 0

  // 1. Canonical toroSOL & all toro-protocol launched assets held by this wallet
  for (const [mint, tok] of byMint.entries()) {
    const knownAsset = assetByMint.get(mint)
    if (mint === ADDR.TORO_MINT) {
      toroSolBalance = roundNum(tok.amount, 6)
      const floorVal = tok.amount * navSol
      const spotVal = tok.amount * spotSol
      const gainSol = tok.amount * Math.max(0, navSol - 1)
      totalFloorValueSol += floorVal
      totalSpotValueSol += spotVal
      autoFloorGainSol += gainSol
      holdings.push({
        mint,
        symbol: 'toroSOL',
        name: 'toroSOL',
        kind: 'TOROSOL',
        tokenProgram: 'token-2022',
        balance: toroSolBalance,
        decimals: tok.decimals,
        navFloorSol: roundNum(navSol, 6),
        spotPriceSol: roundNum(spotSol, 6),
        floorValueSol: roundNum(floorVal, 6),
        floorValueUsd: roundNum(floorVal * solUsd, 2),
        spotValueSol: roundNum(spotVal, 6),
        autoFloorGainSol: roundNum(gainSol, 6),
        floorGainPct: roundNum((navSol - 1) * 100, 2),
        aggroPreset: knownAsset?.aggroPreset ?? 'MostAggro',
        imageUrl: sanitizeTokenAvatarUrl(knownAsset?.imageUrl, ADDR.TORO_MINT),
        sparkline: knownAsset?.sparkline ?? [1.0, 1.34, 1.81, navSol],
      })
    } else if (knownAsset) {
      const aNav = safePositive(knownAsset.navFloorSol, 1)
      const aSpot = safePositive(knownAsset.spotPriceSol, aNav)
      const stackedMult = safePositive(knownAsset.stackedFloorMultiplier, aNav)
      const USD_MINTS = new Set([
        ADDR.USDC_MINT,
        ADDR.USDT_MINT,
        '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo',
        '2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH',
        'USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA',
      ])
      let rootMint = knownAsset.underlyingMint
      let cursor: AssetScreenerItem | undefined = knownAsset
      const seen = new Set<string>()
      for (let d = 0; d < 8 && cursor && cursor.kind === 'WRAPPED_SPL_T22'; d += 1) {
        if (seen.has(cursor.mint)) break
        seen.add(cursor.mint)
        rootMint = cursor.underlyingMint
        const parent = assetByMint.get(cursor.underlyingMint)
        if (!parent) break
        cursor = parent
      }
      const isUsdWrapped =
        knownAsset.kind === 'WRAPPED_SPL_T22' &&
        (USD_MINTS.has(rootMint) || knownAsset.symbol.toUpperCase().includes('USD'))

      let floorVal: number
      let floorUsd: number
      let spotVal: number
      let gainSol: number
      let gainPct: number
      let unitNavSol: number
      let unitSpotSol: number

      if (isUsdWrapped) {
        floorUsd = tok.amount * stackedMult
        floorVal = solUsd > 0 ? floorUsd / solUsd : 0
        spotVal = floorVal
        gainSol = solUsd > 0 ? (tok.amount * Math.max(0, stackedMult - 1)) / solUsd : 0
        gainPct = (stackedMult - 1) * 100
        unitNavSol = solUsd > 0 ? stackedMult / solUsd : 0
        unitSpotSol = unitNavSol
      } else {
        floorVal = tok.amount * aNav
        floorUsd = floorVal * solUsd
        spotVal = tok.amount * aSpot
        gainSol = tok.amount * Math.max(0, aNav - 1)
        gainPct = (aNav - 1) * 100
        unitNavSol = aNav
        unitSpotSol = aSpot
      }

      totalFloorValueSol += floorVal
      totalSpotValueSol += spotVal
      autoFloorGainSol += gainSol
      holdings.push({
        mint,
        symbol: knownAsset.symbol,
        name: knownAsset.name,
        kind: knownAsset.kind,
        tokenProgram: tok.tokenProgram,
        balance: roundNum(tok.amount, 6),
        decimals: tok.decimals,
        navFloorSol: roundNum(unitNavSol, 6),
        spotPriceSol: roundNum(unitSpotSol, 6),
        floorValueSol: roundNum(floorVal, 6),
        floorValueUsd: roundNum(floorUsd, 2),
        spotValueSol: roundNum(spotVal, 6),
        autoFloorGainSol: roundNum(gainSol, 6),
        floorGainPct: roundNum(gainPct, 2),
        aggroPreset: knownAsset.aggroPreset,
        imageUrl: sanitizeTokenAvatarUrl(knownAsset.imageUrl, mint),
        sparkline: knownAsset.sparkline,
      })
    } else if (mint === ADDR.WSOL_MINT) {
      totalFloorValueSol += tok.amount
      totalSpotValueSol += tok.amount
      holdings.push({
        mint,
        symbol: 'wSOL',
        name: 'Wrapped SOL',
        kind: 'SPL_TOKEN',
        tokenProgram: 'spl-token',
        balance: roundNum(tok.amount, 6),
        decimals: 9,
        navFloorSol: 1,
        spotPriceSol: 1,
        floorValueSol: roundNum(tok.amount, 6),
        floorValueUsd: roundNum(tok.amount * solUsd, 2),
        spotValueSol: roundNum(tok.amount, 6),
        autoFloorGainSol: 0,
        floorGainPct: 0,
      })
    }
  }

  // Always include native SOL row so wallet overview shows full SOL + toroSOL allocation cleanly
  if (nativeSol > 0 || holdings.length === 0) {
    holdings.push({
      mint: ADDR.WSOL_MINT,
      symbol: 'SOL',
      name: 'Solana',
      kind: 'NATIVE_SOL',
      tokenProgram: 'native',
      balance: nativeSol,
      decimals: 9,
      navFloorSol: 1,
      spotPriceSol: 1,
      floorValueSol: nativeSol,
      floorValueUsd: roundNum(nativeSol * solUsd, 2),
      spotValueSol: nativeSol,
      autoFloorGainSol: 0,
      floorGainPct: 0,
      sparkline: [1, 1, 1, 1],
    })
  }

  holdings.sort((a, b) => b.floorValueSol - a.floorValueSol)

  // Allocation breakdown for visual donut / bar infographic
  const allocation: PortfolioAllocationSlice[] = holdings
    .filter((h) => h.floorValueSol > 0)
    .slice(0, 6)
    .map((h, idx) => ({
      symbol: h.symbol,
      mint: h.mint,
      valueSol: h.floorValueSol,
      valueUsd: h.floorValueUsd,
      pct: totalFloorValueSol > 0 ? roundNum((h.floorValueSol / totalFloorValueSol) * 100, 1) : 0,
      color: ALLOC_COLORS[idx % ALLOC_COLORS.length]!,
    }))

  // Holder rank & percentile against live largest accounts + verified human holder ledger
  const vaultOwnerSet = new Set<string>(ALL_ORCA_VAULT_OWNERS)
  const peerBalances: number[] = []
  for (const [owner, rec] of Object.entries(HOLDER_LEDGER_SEED)) {
    if (vaultOwnerSet.has(owner) || rec.role === 'vault') continue
    const bal = owner === wallet ? toroSolBalance : safeNonNeg(rec.snapshotToro, 0)
    if (bal > 0.000001) peerBalances.push(bal)
  }
  // Incorporate live largest account entries when peerBalances is small
  if (peerBalances.length === 0 && Array.isArray(largestRes?.value)) {
    for (const item of largestRes.value) {
      const amt = safeNonNeg(item?.uiAmount, 0)
      if (amt > 0.000001) peerBalances.push(amt)
    }
  }
  if (toroSolBalance > 0.000001 && !HOLDER_LEDGER_SEED[wallet]) {
    peerBalances.push(toroSolBalance)
  }
  peerBalances.sort((a, b) => b - a)

  const totalHolders = Math.max(peerBalances.length, 1)
  let holderRank: number | null = null
  let holderPercentile: number | null = null
  if (toroSolBalance > 0.000001) {
    const idx = peerBalances.findIndex((b) => toroSolBalance >= b - 1e-7)
    holderRank = idx >= 0 ? idx + 1 : totalHolders
    holderPercentile = roundNum(((totalHolders - holderRank + 1) / totalHolders) * 100, 1)
  }

  // Wallet burn & keeper bounty score from indexed protocol_events
  let totalToroBurned = 0
  let burnsCount = 0
  let keeperBountiesSol = 0
  let cranksCount = 0
  const recentActivity: PortfolioActivityItem[] = []

  for (const ev of allEvents) {
    if (ev.actor !== wallet) continue
    if (ev.toroBurned > 0) totalToroBurned += ev.toroBurned
    if (ev.kind === 'BURN' || ev.toroBurned > 0) burnsCount++
    if (ev.kind === 'CRANK_60_40' || ev.kind === 'MANAGE_LIQ' || ev.kind === 'GRAPH_HANDLED') {
      cranksCount++
      if (ev.kind === 'GRAPH_HANDLED' && ev.amountOut > 0) {
        keeperBountiesSol += ev.amountOut
      }
    }
    if (recentActivity.length < 15) {
      recentActivity.push({
        sig: ev.sig,
        kind: ev.kind,
        blockTime: ev.blockTime,
        toroBurned: ev.toroBurned,
        amountIn: ev.amountIn,
        amountOut: ev.amountOut,
        label: ev.label,
        detail: ev.detail,
      })
    }
  }

  // Optional cost-basis enrichment from verified holder ledger
  const seedRec = HOLDER_LEDGER_SEED[wallet]
  const costBasisSol = seedRec ? roundNum(seedRec.costBasisSol, 6) : null
  const realizedPnlSol = seedRec ? roundNum(seedRec.realizedPnlSol, 6) : null
  const unrealizedPnlSol =
    seedRec && toroSolBalance > 0.000001
      ? roundNum(toroSolBalance * (navSol - seedRec.avgEntryNavSol), 6)
      : null

  const toroSolFloorValueSol = roundNum(toroSolBalance * navSol, 6)
  const toroSolSpotValueSol = roundNum(toroSolBalance * spotSol, 6)
  const basePrincipalSol = Math.max(0, totalFloorValueSol - autoFloorGainSol)
  const autoFloorGainPct =
    toroSolBalance > 0.000001
      ? roundNum((navSol - 1) * 100, 2)
      : basePrincipalSol > 0
        ? roundNum((autoFloorGainSol / basePrincipalSol) * 100, 2)
        : 0

  const payload: PortfolioApiResponse = {
    wallet,
    updatedAt: new Date(now).toISOString(),
    solUsd: roundNum(solUsd, 2),
    navSol: roundNum(navSol, 6),
    spotSol: roundNum(spotSol, 6),
    summary: {
      nativeSol,
      toroSolBalance,
      toroSolFloorValueSol,
      toroSolSpotValueSol,
      totalFloorValueSol: roundNum(totalFloorValueSol, 6),
      totalFloorValueUsd: roundNum(totalFloorValueSol * solUsd, 2),
      totalSpotValueSol: roundNum(totalSpotValueSol, 6),
      totalSpotValueUsd: roundNum(totalSpotValueSol * solUsd, 2),
      autoFloorGainSol: roundNum(autoFloorGainSol, 6),
      autoFloorGainUsd: roundNum(autoFloorGainSol * solUsd, 2),
      autoFloorGainPct,
      vsPlainSolDeltaSol: roundNum(autoFloorGainSol, 6),
      holderRank,
      totalHolders,
      holderPercentile,
      holderTier: classifyHolderTier(holderRank, holderPercentile, toroSolBalance),
      totalToroBurned: roundNum(totalToroBurned, 6),
      burnsCount,
      keeperBountiesSol: roundNum(keeperBountiesSol, 6),
      cranksCount,
      costBasisSol,
      unrealizedPnlSol,
      realizedPnlSol,
    },
    allocation,
    holdings,
    recentActivity,
  }

  isolatePortfolioCache.set(wallet, { data: payload, at: now })
  await putEdgeCache(edgeUrl, payload, 5, 15)
  return payload
}

export const onRequestGet: PagesFunction<WorkerEnv> = async ({ request, env }) => {
  try {
    const url = new URL(request.url)
    const wallet = url.searchParams.get('wallet') || ''
    if (!wallet.trim()) {
      return jsonResponse({ error: 'Missing required query param: wallet' }, 400)
    }
    const data = await handleGetPortfolio(env, wallet)
    return jsonResponse(data, 200, {
      'Cache-Control': 'public, max-age=5, stale-while-revalidate=15',
    })
  } catch (e: any) {
    const msg = String(e?.message || 'Failed to load portfolio')
    const isClientErr = /invalid|missing|base58|public key/i.test(msg)
    return jsonResponse({ error: msg }, isClientErr ? 400 : 502)
  }
}

export const onRequestOptions: PagesFunction = async () => jsonResponse({}, 204)
