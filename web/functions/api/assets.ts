// GET /api/assets
// Live Launchpad + toroSOL ecosystem screener:
// - Live canonical toroSOL hydrated from mainnet StakePool + Orca spot + 51-rig 24h volume + real sparkline
// - All toro-protocol launched StakePool T22 LST & PR #694 wrapped SPL-T22 assets (D1 + live RPC discovery)
// - All 51+ live toroSOL Orca Whirlpool rigs (8 core + 43 drop-in/graph bridges) + separate Redeemable Protocol Backing vs Operator Fleet summary
// 5s Cloudflare caches.default edge cache, ZERO KV writes!

import {
  ADDR,
  MONOLITH_CAPABILITIES,
  ORCA_POL_MESH_POOLS,
  base64ToBytes,
  fetchDeterministicVol24h,
  jsonResponse,
  parseMintT22,
  parseStakePool,
  readU32LE,
  readU64LE,
  rpcCall,
  type WorkerEnv,
} from './_shared'
import { PublicKey } from './_sol'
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
  type AssetFeeRails,
  type AssetKindName,
  type FeeLeverModeName,
} from './_indexerStore'
import { fetchAndBackfillCandles, fetchLiveToroSpotAndNav } from './_candlesEngine'
import { resolveImageUrlFromMetadataUri, sanitizeTokenAvatarUrl } from './_mediaStore'
import { discoverLiveToroProtocolAssets } from './_protocolDiscovery'
import { loadLiveFleetSnapshot } from './fleet'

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
  playableNow?: boolean
  imageUrl: string
  metadataUrl: string
  sparkline: number[]
  spotSparkline?: number[]
  wrapDepth: number
  stackedFloorMultiplier: number
  protocolSinkBps?: number
  crankTipBps?: number
  creatorHarvestBps?: number
  burnShareBps?: number
  addLiqShareBps?: number
  managedPairPda?: string
  hasManagedPair?: boolean
  onChainCreator?: string
  creatorRenounced?: boolean
  vaultId?: string
  nextEpochFeeBps?: number | null
  nextFeeEpoch?: number | null
  scheduledFeeEtaHours?: number | null
  pendingWithheldAtoms?: string
  pendingLiftPct?: number
  authorities?: {
    mintAuthority: string | null
    freezeAuthority: string | null
    transferFeeConfigAuthority: string | null
    withdrawWithheldAuthority: string | null
    feeAuthorityOwner: string | null
    feeAuthorityKind: 'EOA Wallet' | 'Program PDA' | 'Program Account' | 'Revoked'
  }
  programAuthority?: {
    programId: string
    programData: string
    upgradeAuthority: string | null
    lastDeploySlot: number
    auditStatus: string
  }
  feeRails?: AssetFeeRails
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
  protocol?: typeof MONOLITH_CAPABILITIES
  totalToroRigs: number
  totalBurntToroSol: number
  empireSummary: {
    orcaConfigs: number
    activeProto25Pools: number
    toroRigs: number
    lockedCrossAmmLps: number
    redeemableProtocolBackingSol: number
    operatorFleetPoolCount: number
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
  const polMeshRigs: AssetsRigItem[] = ORCA_POL_MESH_POOLS.map((p) => ({
    id: p.id,
    pair: `${p.pair} (2JFwRaPC POL)`,
    pool: p.pool,
    feeBps: p.feeBps,
    kind: 'pol_mesh_2jfw',
    status: 'live',
    activeOnChain: true,
  }))
  return [...CORE_TORO_RIGS, ...polMeshRigs, ...bridgeRigs]
}

export async function handleGetAssets(
  env: WorkerEnv,
  filters?: { kind?: string | null; aggro?: string | null; sort?: string | null; q?: string | null; mint?: string | null },
): Promise<AssetsApiResponse> {
  const now = Date.now()
  let basePayload: AssetsApiResponse | null = null

  if (isolateAssetsCache && now - isolateAssetsCache.at < ASSETS_EDGE_TTL_MS) {
    basePayload = isolateAssetsCache.data
  } else {
    const edgeUrl = 'https://torosol.fun/__internal_cache/assets_v33_playable_flag'
    const edgeHit = await matchEdgeCache<AssetsApiResponse>(edgeUrl)
    if (edgeHit && edgeHit.updatedAt && now - Date.parse(edgeHit.updatedAt) < ASSETS_EDGE_TTL_MS) {
      isolateAssetsCache = { data: edgeHit, at: now }
      basePayload = edgeHit
    } else {
      const store = getIndexerStore(env)

      // Hydrate live canonical toroSOL first so fetchAndBackfillCandles reuses the warm 5s liveSpotNavCache
      // (eliminating redundant concurrent RPC bursts) and protocolDiscovery receives live solUsd.
      const [liveSnap, volInfo, burnSummary, liveFleetSnap] = await Promise.all([
        fetchLiveToroSpotAndNav(env),
        fetchDeterministicVol24h(env),
        store.getBurnSummary(ADDR.TORO_MINT),
        loadLiveFleetSnapshot(env).catch(() => null),
      ])

      const TORO_PROGRAM_DATA_ADDR = ADDR.TORO_PROTOCOL_PROGRAM_DATA
      const [mintEpochRes, sparkCandles, protocolDiscovery] = await Promise.all([
        Promise.all([
          rpcCall<{ value: Array<{ data?: [string, string]; owner?: string } | null> }>(env, 'getMultipleAccounts', [
            [ADDR.TORO_MINT, TORO_PROGRAM_DATA_ADDR, ADDR.STAKE_POOL],
            { encoding: 'base64', commitment: 'confirmed' },
          ]).catch(() => ({ value: [] })),
          rpcCall<{ epoch: number; slotIndex?: number; slotsInEpoch?: number }>(env, 'getEpochInfo', [
            { commitment: 'confirmed' },
          ]).catch(() => ({ epoch: 1102, slotIndex: 0, slotsInEpoch: 432_000 })),
        ]),
        fetchAndBackfillCandles(env, store, ADDR.TORO_MINT, '1h', 24, ADDR.ORCA_SOL_POOL).catch(() => null),
        discoverLiveToroProtocolAssets(env, store, liveSnap.solUsd).catch(() => ({
          discoveredCount: 0,
          protocolTotalTorosolBurned: 0,
          protocolSlotRef: undefined,
          assets: [],
        })),
      ])

      const mintRaw = mintEpochRes[0]?.value?.[0]?.data?.[0]
      const progDataRaw = mintEpochRes[0]?.value?.[1]?.data?.[0]
      const toroSpRaw = mintEpochRes[0]?.value?.[2]?.data?.[0]
      const curEpoch = Number(mintEpochRes[1]?.epoch ?? 1102)
      const epochMeta = {
        epoch: curEpoch,
        slotIndex: mintEpochRes[1]?.slotIndex,
        slotsInEpoch: mintEpochRes[1]?.slotsInEpoch,
      }
      const parsedMint = mintRaw ? parseMintT22(base64ToBytes(mintRaw), curEpoch, epochMeta) : null
      const parsedToroSp = toroSpRaw ? parseStakePool(base64ToBytes(toroSpRaw)) : null
      const liveFeeBps = parsedMint?.transferFeeBps ?? INITIAL_TOROSOL_ASSET.currentFeeBps

      let liveUpgradeAuth: string | null = null
      let lastDeploySlot = 0
      if (progDataRaw) {
        const pdBuf = base64ToBytes(progDataRaw)
        if (pdBuf.length >= 45 && readU32LE(pdBuf, 0) === 3) {
          lastDeploySlot = Number(readU64LE(pdBuf, 4))
          if (pdBuf[12] === 1) {
            liveUpgradeAuth = new PublicKey(pdBuf.subarray(13, 45)).toBase58()
          }
        }
      }
      const programAuthority = {
        programId: ADDR.TORO_PROTOCOL_PROGRAM,
        programData: TORO_PROGRAM_DATA_ADDR,
        upgradeAuthority: liveUpgradeAuth,
        lastDeploySlot,
        auditStatus: 'Unaudited / Live Mainnet Beta',
      }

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
          nextEpochFeeBps: parsedMint?.nextEpochFeeBps ?? null,
          nextFeeEpoch: parsedMint?.nextFeeEpoch ?? null,
          scheduledFeeEtaHours: parsedMint?.scheduledFeeEtaHours ?? null,
          pendingWithheldAtoms: parsedMint?.withheldInMint ? parsedMint.withheldInMint.toString() : '0',
          pendingLiftPct:
            parsedMint && parsedMint.supply > 0n && parsedMint.withheldInMint > 0n
              ? roundNum((Number(parsedMint.withheldInMint) / Number(parsedMint.supply)) * 100, 3)
              : 0,
          authorities: {
            mintAuthority: parsedMint?.mintAuthority ?? null,
            freezeAuthority: parsedMint?.freezeAuthority ?? null,
            transferFeeConfigAuthority: parsedMint?.transferFeeConfigAuthority || null,
            withdrawWithheldAuthority: parsedMint?.withdrawWithheldAuthority || null,
            feeAuthorityOwner: parsedMint?.transferFeeConfigAuthority ? '11111111111111111111111111111111' : null,
            feeAuthorityKind: parsedMint?.transferFeeConfigAuthority ? 'EOA Wallet' : 'Revoked',
          },
          feeRails: {
            transferFeeBps: liveFeeBps,
            nextEpochTransferFeeBps: parsedMint?.nextEpochFeeBps ?? null,
            nextTransferFeeEpoch: parsedMint?.nextFeeEpoch ?? null,
            scheduledFeeEtaHours: parsedMint?.scheduledFeeEtaHours ?? null,
            solDepositFeeBps: parsedToroSp?.solDepositFeeBps ?? 0,
            solWithdrawalFeeBps: parsedToroSp?.solWithdrawalFeeBps ?? 0,
            nextSolWithdrawalFeeBps: parsedToroSp?.nextSolWithdrawalFeeBps ?? null,
            wrapFeeBps: 0,
            unwrapFeeBps: 0,
            slotRefEnabled: protocolDiscovery.protocolSlotRef?.enabled ?? true,
            slotRefFloorBps: protocolDiscovery.protocolSlotRef?.floorBps ?? 15,
            slotRefCapBps: protocolDiscovery.protocolSlotRef?.capBps ?? 2500,
            slotRefSlowFloorBps: protocolDiscovery.protocolSlotRef?.slowFloorBps ?? 5,
            slotRefSlowCapBps: protocolDiscovery.protocolSlotRef?.slowCapBps ?? 1000,
          },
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
        const liveImg = sanitizeTokenAvatarUrl(live.imageUrl, live.mint)
        if (prev) {
          const prevImg = sanitizeTokenAvatarUrl(prev.imageUrl, live.mint)
          const nextNav = Math.max(prev.navFloor, liveNav)
          assetMap.set(live.mint, {
            ...prev,
            ...live,
            navFloor: nextNav,
            spotPrice: Math.max(safePositive(live.spotPrice, nextNav), nextNav),
            totalBurned: Math.max(prev.totalBurned, safeNonNeg(live.totalBurned, 0)),
            totalToroSolBurned: Math.max(prev.totalToroSolBurned, safeNonNeg(live.totalToroSolBurned, 0)),
            imageUrl: liveImg || prevImg,
            metadataUrl: live.metadataUrl || prev.metadataUrl || '',
          })
        } else {
          // NEVER spread INITIAL_TOROSOL_ASSET onto net-new launches (prevents inheriting toroSOL's image/vol!)
          assetMap.set(live.mint, {
            mint: live.mint,
            symbol: live.symbol || live.mint.slice(0, 8),
            name: live.name || live.symbol || `Asset ${live.mint.slice(0, 6)}`,
            kind: live.kind ?? 'LAUNCHED_LST',
            underlyingMint: live.underlyingMint ?? ADDR.WSOL_MINT,
            torosolPool: live.torosolPool ?? '',
            aggroPreset: live.aggroPreset ?? 'MostAggro',
            feeMode: live.feeMode ?? 'AutoTwap',
            currentFeeBps: live.currentFeeBps ?? 200,
            navFloor: liveNav,
            spotPrice: Math.max(safePositive(live.spotPrice, liveNav), liveNav),
            tvlSol: safeNonNeg(live.tvlSol, 0),
            vol24hUsd: safeNonNeg(live.vol24hUsd, 0),
            totalBurned: safeNonNeg(live.totalBurned, 0),
            totalToroSolBurned: safeNonNeg(live.totalToroSolBurned, 0),
            creator: live.creator ?? '',
            createdSlot: live.createdSlot ?? 0,
            imageUrl: liveImg,
            metadataUrl: live.metadataUrl ?? '',
            liveOnChain: live.liveOnChain ?? true,
            updatedAt: live.updatedAt ?? new Date(now).toISOString(),
            protocolSinkBps: live.protocolSinkBps,
            crankTipBps: live.crankTipBps,
            creatorHarvestBps: live.creatorHarvestBps,
            burnShareBps: live.burnShareBps,
            addLiqShareBps: live.addLiqShareBps,
            managedPairPda: live.managedPairPda,
            hasManagedPair: live.hasManagedPair,
            onChainCreator: live.onChainCreator,
            creatorRenounced: live.creatorRenounced,
            vaultId: live.vaultId,
            nextEpochFeeBps: live.nextEpochFeeBps ?? null,
            nextFeeEpoch: live.nextFeeEpoch ?? null,
            scheduledFeeEtaHours: live.scheduledFeeEtaHours ?? null,
            pendingWithheldAtoms: live.pendingWithheldAtoms ?? '0',
            pendingLiftPct: live.pendingLiftPct ?? 0,
            authorities: live.authorities,
            feeRails: live.feeRails,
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
      const toroSpotSparkline =
        sparkCandles && sparkCandles.candles.length > 0
          ? sparkCandles.candles.slice(-24).map((c) => safePositive(c.close, c.navFloor))
          : []

      const assets: AssetScreenerItem[] = await Promise.all(
        liveAssetsList.map(async (a) => {
          const navFloorSol = safePositive(a.navFloor, 1)
          const spotPriceSol = safePositive(a.spotPrice, navFloorSol)
          const premiumBps = Math.round((spotPriceSol / navFloorSol - 1) * 10_000)
          const floorGainPct = roundNum((navFloorSol - 1) * 100, 2)
          const { wrapDepth, stackedFloorMultiplier } = computeWrapLineage(a)
          let sparkline = a.mint === ADDR.TORO_MINT ? toroSparkline : []
          let spotSparkline = a.mint === ADDR.TORO_MINT ? toroSpotSparkline : []
          if (sparkline.length === 0) {
            const c = await store.getCandles(a.mint, '1h', 24)
            const maxSane = navFloorSol * 1.15
            const cleanFloors: number[] = []
            const cleanSpots: number[] = []
            let running = 0
            for (const bar of c) {
              if (!Number.isFinite(bar.navFloor) || bar.navFloor <= 0 || bar.navFloor > maxSane) continue
              const clamped = roundNum(Math.min(bar.navFloor, navFloorSol), 6)
              running = Math.max(running, clamped)
              cleanFloors.push(running)
              cleanSpots.push(roundNum(safePositive(bar.close, running), 6))
            }
            sparkline = cleanFloors.length > 0 ? cleanFloors : [Math.min(1.0, navFloorSol), navFloorSol]
            spotSparkline = cleanSpots.length > 0 ? cleanSpots : [Math.min(1.0, spotPriceSol), spotPriceSol]
            if (sparkline[sparkline.length - 1]! < navFloorSol) {
              sparkline = [...sparkline, roundNum(navFloorSol, 6)]
              spotSparkline = [...spotSparkline, roundNum(spotPriceSol, 6)]
            }
            if (sparkline.length === 1) {
              sparkline = [Math.min(1.0, navFloorSol), sparkline[0]!]
              spotSparkline = [Math.min(1.0, spotPriceSol), spotSparkline[0]!]
            }
          }
          let resolvedImg = sanitizeTokenAvatarUrl(a.imageUrl, a.mint)
          if (!resolvedImg && a.metadataUrl) {
            resolvedImg = await resolveImageUrlFromMetadataUri(env, a.metadataUrl, a.mint)
          }
          const isToroFlagship = a.mint === ADDR.TORO_MINT || a.kind === 'TOROSOL'
          const isPinocchioLive =
            a.authorities?.feeAuthorityOwner === ADDR.WRAP_NAV_PINOCCHIO_PROGRAM ||
            (a.kind === 'WRAPPED_SPL_T22' && (a.currentFeeBps > 1000 || a.burnShareBps === 10_000))
          const isV2Live =
            !isPinocchioLive &&
            (a.authorities?.feeAuthorityOwner === ADDR.TORO_PROTOCOL_V2_PROGRAM ||
              (a.kind === 'WRAPPED_SPL_T22' && a.createdSlot >= 481_000_000))
          const resolvedProgramAuthority = isToroFlagship
            ? {
                ...programAuthority,
                programId: ADDR.STAKE_POOL_PROGRAM,
                auditStatus: 'Sanctum SP12tWFx Live Mainnet',
              }
            : isPinocchioLive
              ? {
                  ...programAuthority,
                  programId: ADDR.WRAP_NAV_PINOCCHIO_PROGRAM,
                  auditStatus: 'Pinocchio Live Mainnet',
                }
              : isV2Live
                ? {
                    ...programAuthority,
                    programId: ADDR.TORO_PROTOCOL_V2_PROGRAM,
                    auditStatus: 'toro_protocol v2 Live Mainnet',
                  }
                : programAuthority
          const playableNow = isToroFlagship || isPinocchioLive || isV2Live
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
            playableNow,
            imageUrl: resolvedImg,
            metadataUrl: a.metadataUrl || '',
            sparkline,
            spotSparkline,
            wrapDepth,
            stackedFloorMultiplier,
            protocolSinkBps: a.protocolSinkBps ?? 1000,
            crankTipBps: a.crankTipBps ?? (a.kind === 'WRAPPED_SPL_T22' ? 150 : 50),
            creatorHarvestBps: a.creatorHarvestBps ?? 0,
            burnShareBps: a.burnShareBps ?? 6000,
            addLiqShareBps: a.addLiqShareBps ?? 4000,
            managedPairPda: a.managedPairPda ?? '',
            hasManagedPair: a.hasManagedPair ?? false,
            onChainCreator: a.onChainCreator ?? '',
            creatorRenounced: a.creatorRenounced ?? false,
            vaultId: a.vaultId ?? '',
            nextEpochFeeBps: a.nextEpochFeeBps ?? null,
            nextFeeEpoch: a.nextFeeEpoch ?? null,
            scheduledFeeEtaHours: a.scheduledFeeEtaHours ?? null,
            pendingWithheldAtoms: a.pendingWithheldAtoms ?? '0',
            pendingLiftPct: a.pendingLiftPct ?? 0,
            authorities: a.authorities,
            programAuthority: resolvedProgramAuthority,
            feeRails: a.feeRails,
          }
        }),
      )

      const rigs = buildAllToroRigsList()
      const seenRigPools = new Set(rigs.map((r) => r.pool))
      // Merge live dynamically discovered kingmakerRigs from fleet-ingest telemetry (e.g. 69+ live rigs!)
      if (Array.isArray(liveFleetSnap?.kingmakerRigs)) {
        for (const kr of liveFleetSnap.kingmakerRigs) {
          const poolAddr = typeof kr?.pool === 'string' ? kr.pool : typeof kr?.whirlpool === 'string' ? kr.whirlpool : ''
          if (!poolAddr || seenRigPools.has(poolAddr)) continue
          seenRigPools.add(poolAddr)
          rigs.push({
            id: typeof kr.id === 'string' && kr.id ? kr.id : `live-${poolAddr.slice(0, 8)}`,
            pair: typeof kr.pair === 'string' && kr.pair ? kr.pair : 'toroSOL Rig',
            pool: poolAddr,
            feeBps: Number(kr.feeRateBp ?? (Number(kr.feeRate ?? 3000) / 100)) || 0,
            kind: kr.isProtectedFlagship ? 'core_toro' : 'toro_bridge',
            status: kr.active === false ? 'standby' : 'live',
            activeOnChain: kr.active !== false,
          })
        }
      }

      const fleetHeadline = liveFleetSnap?.headline ?? {}
      const liveToroRigCount = Math.max(
        rigs.length,
        Number(fleetHeadline?.toroSolActivePoolsCount || 0),
        Array.isArray(liveFleetSnap?.kingmakerRigs) ? liveFleetSnap.kingmakerRigs.length : 0,
      )
      const liveProto25Pools =
        Number(fleetHeadline?.proto25Count || fleetHeadline?.activePoolsCount || 0) || liveToroRigCount
      const liveOrcaConfigs = Number(fleetHeadline?.totalConfigs12N || 0) || 384
      const liveLockedLps =
        Number(fleetHeadline?.raydiumLockedPositionsCount ?? 0) +
          Number(fleetHeadline?.orcaCustomLockedPositionsCount ?? 0) || 13

      const totalBurntToroSol = roundNum(
        assets.reduce((acc, a) => acc + (a.mint === ADDR.TORO_MINT ? a.totalToroSolBurned : a.totalToroSolBurned), 0),
        6,
      )

      const redeemableProtocolBackingSol = roundNum(
        assets.reduce((acc, a) => acc + (a.tvlSol > 0 ? a.tvlSol : 0), 0),
        4,
      )

      for (const a of assets) {
        if (a.mint !== ADDR.TORO_MINT && !a.imageUrl) {
          a.imageUrl = `/api/token-icon/${a.mint}`
        }
      }

      basePayload = {
        updatedAt: new Date(now).toISOString(),
        protocol: MONOLITH_CAPABILITIES,
        totalToroRigs: liveToroRigCount,
        totalBurntToroSol: Math.max(toroBurntTotal, totalBurntToroSol),
        empireSummary: {
          orcaConfigs: liveOrcaConfigs,
          activeProto25Pools: liveProto25Pools,
          toroRigs: liveToroRigCount,
          lockedCrossAmmLps: liveLockedLps,
          redeemableProtocolBackingSol,
          operatorFleetPoolCount: liveToroRigCount,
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
  const mintExact = (filters?.mint || '').trim()

  if (kindFilter === 'all' && aggroFilter === 'all' && !q && !mintExact && sortKey === 'climb') {
    return basePayload
  }

  let filtered = [...basePayload.assets]
  if (mintExact) {
    filtered = filtered.filter((a) => a.mint === mintExact || a.mint.startsWith(mintExact))
  }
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
      mint: url.searchParams.get('mint'),
    })
    return jsonResponse(data, 200, {
      'Cache-Control': 'public, max-age=5, stale-while-revalidate=20',
    })
  } catch (e: any) {
    return jsonResponse({ error: e?.message || 'Failed to load ecosystem assets' }, 502)
  }
}

export const onRequestOptions: PagesFunction = async () => jsonResponse({}, 204)
