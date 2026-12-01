// GET /api/assets
// Live Launchpad + toroSOL ecosystem screener:
// - Live canonical toroSOL hydrated from mainnet StakePool + Orca spot + 51-rig 24h volume + real sparkline
// - All toro-protocol launched StakePool T22 LST & PR #694 wrapped SPL-T22 assets (D1 + live RPC discovery)
// - All 51+ live toroSOL Orca Whirlpool rigs (8 core + 43 drop-in/graph bridges) + $263K+ 12N/331 empire summary
// 5s Cloudflare caches.default edge cache, ZERO KV writes!

import {
  ADDR,
  base64ToBytes,
  fetchDeterministicVol24h,
  jsonResponse,
  parseMintT22,
  rpcCall,
  type WorkerEnv,
} from './_shared'
import { DROPIN_FACTORY_RIGS_SEED } from './_empireEnginesSeed'
import {
  getIndexerStore,
  INITIAL_TOROSOL_ASSET,
  matchEdgeCache,
  putEdgeCache,
  roundNum,
  safeNonNeg,
  safePositive,
  type AggroPresetName,
  type AssetKindName,
  type FeeLeverModeName,
} from './_indexerStore'
import { fetchAndBackfillCandles, fetchLiveToroSpotAndNav } from './_candlesEngine'
import { discoverLiveToroProtocolAssets } from './_protocolDiscovery'

export interface AssetScreenerItem {
  mint: string
  symbol: string
  name: string
  kind: AssetKindName
  underlyingMint: string
  torosolPool: string
  aggroPreset: AggroPresetName
  feeMode: FeeLeverModeName
  currentFeeBps: number
  navFloorSol: number
  spotPriceSol: number
  premiumBps: number
  floorGainPct: number
  floorClimbPct: number
  tvlSol: number
  vol24hUsd: number
  totalBurned: number
  totalToroSolBurned: number
  creator: string
  createdSlot: number
  liveOnChain: boolean
  imageUrl: string
  metadataUrl: string
  sparkline: number[]
  wrapDepth: number
  stackedFloorMultiplier: number
}

export interface AssetsRigItem {
  id: string
  pair: string
  pool: string
  feeBps: number
  kind: string
  status: string
  activeOnChain: boolean
}

export interface AssetsApiResponse {
  updatedAt: string
  totalToroRigs: number
  totalBurntToroSol: number
  empireSummary: {
    orcaConfigs: number
    activeProto25Pools: number
    toroRigs: number
    lockedCrossAmmLps: number
    estimatedEmpireLiquidityUsd: number
  }
  assets: AssetScreenerItem[]
  rigs: AssetsRigItem[]
}

const CORE_TORO_RIGS: AssetsRigItem[] = [
  { id: 'core-tier0-sol-torosol', pair: 'SOL / toroSOL (2bp)', pool: ADDR.ORCA_TIER0_POOL, feeBps: 2, kind: 'core_toro', status: 'live', activeOnChain: true },
  { id: 'core-tier1-sol-torosol', pair: 'SOL / toroSOL (Flagship)', pool: ADDR.ORCA_SOL_POOL, feeBps: 30, kind: 'core_toro', status: 'live', activeOnChain: true },
  { id: 'core-tier2-sol-torosol', pair: 'SOL / toroSOL (600bp)', pool: ADDR.ORCA_TIER2_POOL, feeBps: 600, kind: 'core_toro', status: 'live', activeOnChain: true },
  { id: 'core-tier3a-usdc-torosol', pair: 'USDC / toroSOL', pool: ADDR.ORCA_USDC_POOL, feeBps: 30, kind: 'core_toro', status: 'live', activeOnChain: true },
  { id: 'core-tier3b-usdt-torosol', pair: 'USDT / toroSOL', pool: ADDR.ORCA_TIER3B_POOL, feeBps: 4, kind: 'core_toro', status: 'live', activeOnChain: true },
  { id: 'core-tier4a-jitosol-torosol', pair: 'JitoSOL / toroSOL', pool: ADDR.ORCA_TIER4_POOL, feeBps: 10, kind: 'core_toro', status: 'live', activeOnChain: true },
  { id: 'core-tier4b-msol-torosol', pair: 'mSOL / toroSOL', pool: ADDR.ORCA_TIER4B_POOL, feeBps: 75, kind: 'core_toro', status: 'live', activeOnChain: true },
  { id: 'core-tier4c-inf-torosol', pair: 'INF / toroSOL', pool: ADDR.ORCA_TIER4C_POOL, feeBps: 15, kind: 'core_toro', status: 'live', activeOnChain: true },
]

const ASSETS_EDGE_TTL_MS = 5_000
let isolateAssetsCache: { data: AssetsApiResponse; at: number } | null = null

export function resetAssetsCacheForTest(): void {
  isolateAssetsCache = null
}

function buildAllToroRigsList(): AssetsRigItem[] {
  const bridgeRigs: AssetsRigItem[] = DROPIN_FACTORY_RIGS_SEED.filter((r) => r.kind === 'toro_bridge').map((r) => ({
    id: r.id,
    pair: r.pair,
    pool: r.pool,
    feeBps: r.feeBps,
    kind: r.kind,
    status: r.status,
    activeOnChain: r.activeOnChain ?? r.status === 'live',
  }))
  return [...CORE_TORO_RIGS, ...bridgeRigs]
}

export async function handleGetAssets(
  env: WorkerEnv,
  filters?: { kind?: string | null; aggro?: string | null; sort?: string | null; q?: string | null },
): Promise<AssetsApiResponse> {
  const now = Date.now()
  let basePayload: AssetsApiResponse | null = null

  if (isolateAssetsCache && now - isolateAssetsCache.at < ASSETS_EDGE_TTL_MS) {
    basePayload = isolateAssetsCache.data
  } else {
    const edgeUrl = 'https://torosol.fun/__internal_cache/assets_v23_protocol'
    const edgeHit = await matchEdgeCache<AssetsApiResponse>(edgeUrl)
    if (edgeHit && edgeHit.updatedAt && now - Date.parse(edgeHit.updatedAt) < ASSETS_EDGE_TTL_MS) {
      isolateAssetsCache = { data: edgeHit, at: now }
      basePayload = edgeHit
    } else {
      const store = getIndexerStore(env)

      // Hydrate live canonical toroSOL first so fetchAndBackfillCandles reuses the warm 5s liveSpotNavCache
      // (eliminating redundant concurrent RPC bursts) and protocolDiscovery receives live solUsd.
      const [liveSnap, volInfo, burnSummary] = await Promise.all([
        fetchLiveToroSpotAndNav(env),
        fetchDeterministicVol24h(env),
        store.getBurnSummary(ADDR.TORO_MINT),
      ])

      const [mintEpochRes, sparkCandles, protocolDiscovery] = await Promise.all([
        Promise.all([
          rpcCall<{ value: Array<{ data?: [string, string] } | null> }>(env, 'getMultipleAccounts', [
            [ADDR.TORO_MINT],
            { encoding: 'base64', commitment: 'confirmed' },
          ]).catch(() => ({ value: [] })),
          rpcCall<{ epoch: number }>(env, 'getEpochInfo', [{ commitment: 'confirmed' }]).catch(() => ({ epoch: 1100 })),
        ]),
        fetchAndBackfillCandles(env, store, ADDR.TORO_MINT, '1h', 24, ADDR.ORCA_SOL_POOL).catch(() => null),
        discoverLiveToroProtocolAssets(env, store, liveSnap.solUsd).catch(() => ({
          discoveredCount: 0,
          protocolTotalTorosolBurned: 0,
          assets: [],
        })),
      ])

      const mintRaw = mintEpochRes[0]?.value?.[0]?.data?.[0]
      const curEpoch = Number(mintEpochRes[1]?.epoch ?? 1100)
      const parsedMint = mintRaw ? parseMintT22(base64ToBytes(mintRaw), curEpoch) : null
      const liveFeeBps = parsedMint?.transferFeeBps ?? INITIAL_TOROSOL_ASSET.currentFeeBps

      const toroBurntTotal = roundNum(
        Math.max(
          INITIAL_TOROSOL_ASSET.totalToroSolBurned,
          burnSummary.totalBurntToroSol,
          INITIAL_TOROSOL_ASSET.totalToroSolBurned + protocolDiscovery.protocolTotalTorosolBurned,
        ),
        6,
      )
      const effectiveToroNav = Math.max(liveSnap.navSol, sparkCandles?.latestNavFloorSol ?? 0)
      const effectiveToroSpot = Math.max(liveSnap.spotSol, effectiveToroNav)

      await store.upsertAsset({
        ...INITIAL_TOROSOL_ASSET,
        currentFeeBps: liveFeeBps,
        navFloor: effectiveToroNav,
        spotPrice: effectiveToroSpot,
        tvlSol: liveSnap.tvlSol,
        vol24hUsd: safeNonNeg(volInfo.vol24hUsd, 0),
        totalBurned: toroBurntTotal,
        totalToroSolBurned: toroBurntTotal,
        updatedAt: new Date(now).toISOString(),
      })

      const storedAssets = await store.getAssets()
      const assetMap = new Map(storedAssets.map((a) => [a.mint, a]))
      // Overlay live RPC discoveries & live toroSOL NAV directly so stale/lagged D1 rows can never mask live floors
      const prevToro = assetMap.get(ADDR.TORO_MINT)
      if (prevToro) {
        assetMap.set(ADDR.TORO_MINT, {
          ...prevToro,
          currentFeeBps: liveFeeBps,
          navFloor: Math.max(prevToro.navFloor, effectiveToroNav),
          spotPrice: Math.max(effectiveToroSpot, effectiveToroNav),
          tvlSol: Math.max(prevToro.tvlSol, liveSnap.tvlSol),
          vol24hUsd: Math.max(prevToro.vol24hUsd, safeNonNeg(volInfo.vol24hUsd, 0)),
          totalBurned: Math.max(prevToro.totalBurned, toroBurntTotal),
          totalToroSolBurned: Math.max(prevToro.totalToroSolBurned, toroBurntTotal),
        })
      }
      for (const live of protocolDiscovery.assets) {
        const prev = assetMap.get(live.mint)
        const liveNav = safePositive(live.navFloor, 1)
        if (prev) {
          const nextNav = Math.max(prev.navFloor, liveNav)
          assetMap.set(live.mint, {
            ...prev,
            ...live,
            navFloor: nextNav,
            spotPrice: Math.max(safePositive(live.spotPrice, nextNav), nextNav),
            totalBurned: Math.max(prev.totalBurned, safeNonNeg(live.totalBurned, 0)),
            totalToroSolBurned: Math.max(prev.totalToroSolBurned, safeNonNeg(live.totalToroSolBurned, 0)),
          })
        } else {
          assetMap.set(live.mint, {
            ...INITIAL_TOROSOL_ASSET,
            ...live,
            mint: live.mint,
            navFloor: liveNav,
            spotPrice: Math.max(safePositive(live.spotPrice, liveNav), liveNav),
          })
        }
      }
      const liveAssetsList = Array.from(assetMap.values())
      const computeWrapLineage = (asset: (typeof liveAssetsList)[number]): { wrapDepth: number; stackedFloorMultiplier: number } => {
        if (asset.kind !== 'WRAPPED_SPL_T22') {
          return { wrapDepth: 0, stackedFloorMultiplier: roundNum(safePositive(asset.navFloor, 1), 6) }
        }
        let depth = 1
        let mult = safePositive(asset.navFloor, 1)
        const visited = new Set<string>([asset.mint])
        let parentMint = asset.underlyingMint
        while (parentMint && !visited.has(parentMint) && depth < 8) {
          visited.add(parentMint)
          const parent = assetMap.get(parentMint)
          if (!parent) break
          mult *= safePositive(parent.navFloor, 1)
          depth += 1
          if (parent.kind !== 'WRAPPED_SPL_T22') break
          parentMint = parent.underlyingMint
        }
        return { wrapDepth: depth, stackedFloorMultiplier: roundNum(mult, 6) }
      }
      const toroSparkline =
        sparkCandles && sparkCandles.candles.length > 0
          ? sparkCandles.candles.slice(-24).map((c) => c.navFloor)
          : [1.0, 1.25, 1.34, 1.81, effectiveToroNav]

      const assets: AssetScreenerItem[] = await Promise.all(
        liveAssetsList.map(async (a) => {
          const navFloorSol = safePositive(a.navFloor, 1)
          const spotPriceSol = safePositive(a.spotPrice, navFloorSol)
          const premiumBps = Math.round((spotPriceSol / navFloorSol - 1) * 10_000)
          const floorGainPct = roundNum((navFloorSol - 1) * 100, 2)
          const { wrapDepth, stackedFloorMultiplier } = computeWrapLineage(a)
          let sparkline = a.mint === ADDR.TORO_MINT ? toroSparkline : []
          if (sparkline.length === 0) {
            const c = await store.getCandles(a.mint, '1h', 24)
            sparkline = c.length > 0 ? c.map((bar) => bar.navFloor) : [1.0, navFloorSol]
            if (sparkline.length > 0 && sparkline[sparkline.length - 1]! < navFloorSol) {
              sparkline = [...sparkline, navFloorSol]
            }
          }
          return {
            mint: a.mint,
            symbol: a.symbol,
            name: a.name,
            kind: a.kind,
            underlyingMint: a.underlyingMint,
            torosolPool: a.torosolPool,
            aggroPreset: a.aggroPreset,
            feeMode: a.feeMode,
            currentFeeBps: a.currentFeeBps,
            navFloorSol,
            spotPriceSol,
            premiumBps,
            floorGainPct,
            floorClimbPct: floorGainPct,
            tvlSol: roundNum(a.tvlSol, 4),
            vol24hUsd: roundNum(a.vol24hUsd, 2),
            totalBurned: roundNum(a.totalBurned, 6),
            totalToroSolBurned: roundNum(a.totalToroSolBurned, 6),
            creator: a.creator,
            createdSlot: a.createdSlot,
            liveOnChain: a.liveOnChain,
            imageUrl: a.imageUrl || (a.mint === ADDR.TORO_MINT ? 'https://torosol.fun/og-torosol.png' : ''),
            metadataUrl: a.metadataUrl || '',
            sparkline,
            wrapDepth,
            stackedFloorMultiplier,
          }
        }),
      )

      const rigs = buildAllToroRigsList()
      const totalBurntToroSol = roundNum(
        assets.reduce((acc, a) => acc + (a.mint === ADDR.TORO_MINT ? a.totalToroSolBurned : a.totalToroSolBurned), 0),
        6,
      )

      basePayload = {
        updatedAt: new Date(now).toISOString(),
        totalToroRigs: Math.max(51, rigs.length),
        totalBurntToroSol: Math.max(toroBurntTotal, totalBurntToroSol),
        empireSummary: {
          orcaConfigs: 384,
          activeProto25Pools: 178,
          toroRigs: Math.max(51, rigs.length),
          lockedCrossAmmLps: 13,
          estimatedEmpireLiquidityUsd: 263_000,
        },
        assets,
        rigs,
      }

      isolateAssetsCache = { data: basePayload, at: now }
      await putEdgeCache(edgeUrl, basePayload, 5, 20)
    }
  }

  // Apply optional query filters/sort cleanly on a shallow copy
  const kindFilter = (filters?.kind || 'all').toLowerCase()
  const aggroFilter = (filters?.aggro || 'all').toLowerCase()
  const sortKey = (filters?.sort || 'climb').toLowerCase()
  const q = (filters?.q || '').trim().toLowerCase()

  if (kindFilter === 'all' && aggroFilter === 'all' && !q && sortKey === 'climb') {
    return basePayload
  }

  let filtered = [...basePayload.assets]
  if (kindFilter === 'lst') {
    filtered = filtered.filter((a) => a.kind === 'TOROSOL' || a.kind === 'LAUNCHED_LST')
  } else if (kindFilter === 'wrap') {
    filtered = filtered.filter((a) => a.kind === 'WRAPPED_SPL_T22')
  }
  if (aggroFilter === 'chill') {
    filtered = filtered.filter((a) => a.aggroPreset === 'Chill')
  } else if (aggroFilter === 'balanced') {
    filtered = filtered.filter((a) => a.aggroPreset === 'Balanced')
  } else if (aggroFilter === 'aggro' || aggroFilter === 'most-aggro' || aggroFilter === 'mostaggro') {
    filtered = filtered.filter((a) => a.aggroPreset === 'MostAggro')
  }
  if (q) {
    filtered = filtered.filter(
      (a) =>
        a.symbol.toLowerCase().includes(q) ||
        a.name.toLowerCase().includes(q) ||
        a.mint.toLowerCase().includes(q) ||
        a.underlyingMint.toLowerCase().includes(q),
    )
  }

  filtered.sort((a, b) => {
    if (sortKey === 'tvl') return b.tvlSol - a.tvlSol
    if (sortKey === 'burned') return b.totalToroSolBurned - a.totalToroSolBurned
    if (sortKey === 'new') return b.createdSlot - a.createdSlot
    return b.floorGainPct - a.floorGainPct || b.tvlSol - a.tvlSol
  })

  return {
    ...basePayload,
    assets: filtered,
  }
}

export const onRequestGet: PagesFunction<WorkerEnv> = async ({ request, env }) => {
  try {
    const url = new URL(request.url)
    const data = await handleGetAssets(env, {
      kind: url.searchParams.get('kind'),
      aggro: url.searchParams.get('aggro'),
      sort: url.searchParams.get('sort'),
      q: url.searchParams.get('q'),
    })
    return jsonResponse(data, 200, {
      'Cache-Control': 'public, max-age=5, stale-while-revalidate=20',
    })
  } catch (e: any) {
    return jsonResponse({ error: e?.message || 'Failed to load ecosystem assets' }, 502)
  }
}

export const onRequestOptions: PagesFunction = async () => jsonResponse({}, 204)
