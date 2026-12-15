// GET /api/portfolio?wallet=<pubkey>
// Live Solana mainnet wallet portfolio inspector for /portfolio and /portfolio/:wallet.
// Reads native SOL + SPL Token + Token-2022 accounts + live toroSOL/launched_assets floor values,
// computes automatic floor gain vs plain SOL, live holder rank/percentile, and wallet burn/keeper scores.
// 5s Cloudflare caches.default edge cache, ZERO KV writes!

import { byKnownDesc, derive, finiteOrNull } from '../../src/lib/nullable'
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
  valueUsd: number | null
  pct: number | null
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
  navFloorSol: number | null
  spotPriceSol: number | null
  floorValueSol: number | null
  floorValueUsd: number | null
  spotValueSol: number | null
  autoFloorGainSol: number | null
  floorGainPct: number | null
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
  solUsd: number | null
  navSol: number | null
  spotSol: number | null
  summary: {
    nativeSol: number
    toroSolBalance: number
    toroSolFloorValueSol: number | null
    toroSolSpotValueSol: number | null
    totalFloorValueSol: number | null
    totalFloorValueUsd: number | null
    totalSpotValueSol: number | null
    totalSpotValueUsd: number | null
    autoFloorGainSol: number | null
    autoFloorGainUsd: number | null
    autoFloorGainPct: number | null
    vsPlainSolDeltaSol: number | null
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
    rpcCall<{ value?: number }>(env, 'getBalance', [wallet, { commitment: 'confirmed' }]).catch(() => null),
    rpcCall<{ value?: Array<{ account?: { data?: { parsed?: { info?: any } } } }> }>(
      env,
      'getTokenAccountsByOwner',
      [wallet, { programId: ADDR.TOKEN_PROGRAM }, { encoding: 'jsonParsed', commitment: 'confirmed' }],
    ).catch(() => null),
    rpcCall<{ value?: Array<{ account?: { data?: { parsed?: { info?: any } } } }> }>(
      env,
      'getTokenAccountsByOwner',
      [wallet, { programId: ADDR.TOKEN_2022_PROGRAM }, { encoding: 'jsonParsed', commitment: 'confirmed' }],
    ).catch(() => null),
    rpcCall<{ value?: Array<{ address?: string; uiAmount?: number }> }>(
      env,
      'getTokenLargestAccounts',
      [ADDR.TORO_MINT, { commitment: 'confirmed' }],
    ).catch(() => ({ value: [] })),
    fetchLiveToroSpotAndNav(env),
    handleGetAssets(env).catch(() => null),
    store.getEvents({ limit: 500 }),
  ])

  // An unread wallet is not an empty one.
  const lamports = finiteOrNull(balRes?.value)
  if (lamports === null || !Array.isArray(splAccsRes?.value) || !Array.isArray(t22AccsRes?.value)) {
    throw new Error('Wallet balances could not be read. Try again shortly.')
  }
  const nativeSol = roundNum(lamports / 1e9, 6)
  const { navSol, spotSol, solUsd } = liveSnap
  const usd = (sol: number | null) => derive([sol, solUsd], (x, p) => roundNum(x * p, 2))
  const r6 = (v: number | null) => derive([v], (x) => roundNum(x, 6))
  const plus = (a: number | null, b: number | null) => derive([a, b], (x, y) => x + y)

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
  // One holding with an unknown value makes the total unknown, not smaller.
  let totalFloorValueSol: number | null = nativeSol
  let totalSpotValueSol: number | null = nativeSol
  let autoFloorGainSol: number | null = 0

  // 1. Canonical toroSOL & all toro-protocol launched assets held by this wallet
  for (const [mint, tok] of byMint.entries()) {
    const knownAsset = assetByMint.get(mint)
    if (mint === ADDR.TORO_MINT) {
      toroSolBalance = roundNum(tok.amount, 6)
      const floorVal = derive([navSol], (n) => tok.amount * n)
      const spotVal = derive([spotSol], (x) => tok.amount * x)
      const gainSol = derive([navSol], (n) => tok.amount * (n - 1))
      totalFloorValueSol = plus(totalFloorValueSol, floorVal)
      totalSpotValueSol = plus(totalSpotValueSol, spotVal)
      autoFloorGainSol = plus(autoFloorGainSol, gainSol)
      holdings.push({
        mint,
        symbol: 'toroSOL',
        name: 'toroSOL',
        kind: 'TOROSOL',
        tokenProgram: 'token-2022',
        balance: toroSolBalance,
        decimals: tok.decimals,
        navFloorSol: r6(navSol),
        spotPriceSol: r6(spotSol),
        floorValueSol: r6(floorVal),
        floorValueUsd: usd(floorVal),
        spotValueSol: r6(spotVal),
        autoFloorGainSol: r6(gainSol),
        floorGainPct: derive([navSol], (n) => roundNum((n - 1) * 100, 2)),
        aggroPreset: knownAsset?.aggroPreset ?? 'MostAggro',
        imageUrl: sanitizeTokenAvatarUrl(knownAsset?.imageUrl, ADDR.TORO_MINT),
        sparkline: knownAsset?.sparkline ?? [],
      })
    } else if (knownAsset) {
      const aNav = knownAsset.navFloorSol
      const aSpot = knownAsset.spotPriceSol
      const stackedMult = knownAsset.stackedFloorMultiplier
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

      let floorVal: number | null
      let floorUsd: number | null
      let spotVal: number | null
      let gainSol: number | null
      let gainPct: number | null
      let unitNavSol: number | null
      let unitSpotSol: number | null

      if (isUsdWrapped) {
        floorUsd = derive([stackedMult], (m) => tok.amount * m)
        floorVal = derive([floorUsd, solUsd], (f, p) => f / p)
        spotVal = floorVal
        gainSol = derive([stackedMult, solUsd], (m, p) => (tok.amount * (m - 1)) / p)
        gainPct = derive([stackedMult], (m) => (m - 1) * 100)
        unitNavSol = derive([stackedMult, solUsd], (m, p) => m / p)
        unitSpotSol = unitNavSol
      } else {
        floorVal = derive([aNav], (n) => tok.amount * n)
        floorUsd = derive([floorVal, solUsd], (f, p) => f * p)
        spotVal = derive([aSpot], (x) => tok.amount * x)
        gainSol = derive([aNav], (n) => tok.amount * (n - 1))
        gainPct = derive([aNav], (n) => (n - 1) * 100)
        unitNavSol = aNav
        unitSpotSol = aSpot
      }

      totalFloorValueSol = plus(totalFloorValueSol, floorVal)
      totalSpotValueSol = plus(totalSpotValueSol, spotVal)
      autoFloorGainSol = plus(autoFloorGainSol, gainSol)
      holdings.push({
        mint,
        symbol: knownAsset.symbol,
        name: knownAsset.name,
        kind: knownAsset.kind,
        tokenProgram: tok.tokenProgram,
        balance: roundNum(tok.amount, 6),
        decimals: tok.decimals,
        navFloorSol: r6(unitNavSol),
        spotPriceSol: r6(unitSpotSol),
        floorValueSol: r6(floorVal),
        floorValueUsd: derive([floorUsd], (f) => roundNum(f, 2)),
        spotValueSol: r6(spotVal),
        autoFloorGainSol: r6(gainSol),
        floorGainPct: derive([gainPct], (g) => roundNum(g, 2)),
        aggroPreset: knownAsset.aggroPreset,
        imageUrl: sanitizeTokenAvatarUrl(knownAsset.imageUrl, mint),
        sparkline: knownAsset.sparkline,
      })
    } else if (mint === ADDR.WSOL_MINT) {
      totalFloorValueSol = plus(totalFloorValueSol, tok.amount)
      totalSpotValueSol = plus(totalSpotValueSol, tok.amount)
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
        floorValueUsd: usd(tok.amount),
        spotValueSol: roundNum(tok.amount, 6),
        autoFloorGainSol: 0,
        floorGainPct: 0,
      })
    } else if (tok.tokenProgram === 'token-2022' && tok.amount > 0 && assetsRes?.coinsRead !== true) {
      // Launched coins are Token-2022. While their list is unread this may be one, so the totals are unknown.
      totalFloorValueSol = null
      totalSpotValueSol = null
      autoFloorGainSol = null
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
      floorValueUsd: usd(nativeSol),
      spotValueSol: nativeSol,
      autoFloorGainSol: 0,
      floorGainPct: 0,
      sparkline: [1, 1, 1, 1],
    })
  }

  holdings.sort((a, b) => byKnownDesc(a.floorValueSol, b.floorValueSol))

  // Allocation breakdown for visual donut / bar infographic
  const allocation: PortfolioAllocationSlice[] = holdings
    .flatMap((h) => (h.floorValueSol !== null && h.floorValueSol > 0 ? [{ ...h, floorValueSol: h.floorValueSol }] : []))
    .slice(0, 6)
    .map((h, idx) => ({
      symbol: h.symbol,
      mint: h.mint,
      valueSol: h.floorValueSol,
      valueUsd: h.floorValueUsd,
      pct: derive([totalFloorValueSol], (t) => roundNum((h.floorValueSol / t) * 100, 1)),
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
      ? derive([navSol], (n) => roundNum(toroSolBalance * (n - seedRec.avgEntryNavSol), 6))
      : null

  const toroSolFloorValueSol = derive([navSol], (n) => roundNum(toroSolBalance * n, 6))
  const toroSolSpotValueSol = derive([spotSol], (x) => roundNum(toroSolBalance * x, 6))
  const autoFloorGainPct =
    toroSolBalance > 0.000001
      ? derive([navSol], (n) => roundNum((n - 1) * 100, 2))
      : derive([totalFloorValueSol, autoFloorGainSol], (total, gain) =>
          total - gain > 0 ? roundNum((gain / (total - gain)) * 100, 2) : 0,
        )

  const payload: PortfolioApiResponse = {
    wallet,
    updatedAt: new Date(now).toISOString(),
    solUsd: derive([solUsd], (p) => roundNum(p, 2)),
    navSol: r6(navSol),
    spotSol: r6(spotSol),
    summary: {
      nativeSol,
      toroSolBalance,
      toroSolFloorValueSol,
      toroSolSpotValueSol,
      totalFloorValueSol: r6(totalFloorValueSol),
      totalFloorValueUsd: usd(totalFloorValueSol),
      totalSpotValueSol: r6(totalSpotValueSol),
      totalSpotValueUsd: usd(totalSpotValueSol),
      autoFloorGainSol: r6(autoFloorGainSol),
      autoFloorGainUsd: usd(autoFloorGainSol),
      autoFloorGainPct,
      vsPlainSolDeltaSol: r6(autoFloorGainSol),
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
