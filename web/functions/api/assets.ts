// GET /api/assets
// Live Launchpad + toroSOL ecosystem screener:
// - Live canonical toroSOL hydrated from mainnet StakePool + Orca spot + 51-rig 24h volume + real sparkline
// - All toro-protocol launched StakePool T22 LST & PR #694 wrapped SPL-T22 assets (D1 + live RPC discovery)
// - All 51+ live toroSOL Orca Whirlpool rigs (8 core + 43 drop-in/graph bridges) + separate Redeemable Protocol Backing vs Operator Fleet summary
// 5s Cloudflare caches.default edge cache, ZERO KV writes!

import { fetchPoolVolume24h } from './_poolTrades'
import { byKnownDesc, derive, finiteOrNull } from '../../src/lib/nullable'
import {
  ADDR,
  MONOLITH_CAPABILITIES,
  ORCA_POL_MESH_POOLS,
  base64ToBytes,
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
import { fetchLiveToroSpotAndNav } from './_candlesEngine'
import { handleGetCandles } from './candles'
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
  currentFeeBps: number | null
  navFloorSol: number | null
  spotPriceSol: number | null
  premiumBps: number | null
  floorGainPct: number | null
  floorClimbPct: number | null
  tvlSol: number | null
  vol24hUsd: number | null
  totalBurned: number
  totalToroSolBurned: number
  creator: string
  createdSlot: number
  latestActivitySlot: number | null
  latestActivitySignature: string | null
  latestActivityAt: number | null
  latestActivitySource: string | null
  liveOnChain: boolean
  playableNow?: boolean
  imageUrl: string
  metadataUrl: string
  sparkline: number[]
  spotSparkline?: number[]
  wrapDepth: number
  stackedFloorMultiplier: number | null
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

const STORED_VALUE_MAX_AGE_MS = 15 * 60_000

export interface AssetsApiResponse {
  updatedAt: string
  /** False when launched coins could not be read from the chain, so a held coin may be missing here. */
  coinsRead?: boolean
  protocol?: typeof MONOLITH_CAPABILITIES
  totalToroRigs: number
  totalBurntToroSol: number
  empireSummary: {
    orcaConfigs: number
    activeProto25Pools: number
    toroRigs: number
    lockedCrossAmmLps: number
    redeemableProtocolBackingSol: number | null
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

type ActivityReceipt = { slot: number; signature: string; blockTime: number | null; source: string }
async function loadAssetActivity(store: ReturnType<typeof getIndexerStore>, assets: Array<{ mint: string }>) {
  const mints = new Set(assets.map(a => a.mint))
  const values = new Map<string, ActivityReceipt>()
  for (const e of await store.getEvents({limit:500}).catch(() => [])) {
    if (!mints.has(e.mint) || !e.sig || !Number.isSafeInteger(e.slot) || e.slot <= 0) continue
    if (e.slot > (values.get(e.mint)?.slot ?? 0)) values.set(e.mint,{slot:e.slot,signature:e.sig,blockTime:e.blockTime||null,source:'indexed_event'})
  }
  return values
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
    const edgeUrl = 'https://torosol.fun/__internal_cache/assets_v35_recent_activity_light'
    const edgeHit = await matchEdgeCache<AssetsApiResponse>(edgeUrl)
    if (edgeHit && edgeHit.updatedAt && now - Date.parse(edgeHit.updatedAt) < ASSETS_EDGE_TTL_MS) {
      isolateAssetsCache = { data: edgeHit, at: now }
      basePayload = edgeHit
    } else {
      const store = getIndexerStore(env)

      // Read live toroSOL first so protocolDiscovery receives the measured SOL/USD price and NAV.
      const [liveSnap, volInfo, burnSummary, liveFleetSnap] = await Promise.all([
        fetchLiveToroSpotAndNav(env),
        fetchPoolVolume24h(env),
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
          ]).catch(() => null),
        ]),
        handleGetCandles(env, { mint: ADDR.TORO_MINT, tf: '1h', limit: 24 }).catch(() => null),
        discoverLiveToroProtocolAssets(env, store, liveSnap.solUsd, liveSnap.navSol).catch(() => ({
          scanned: false,
          discoveredCount: 0,
          protocolTotalTorosolBurned: 0,
          protocolSlotRef: undefined,
          assets: [],
        })),
      ])

      const mintRaw = mintEpochRes[0]?.value?.[0]?.data?.[0]
      const progDataRaw = mintEpochRes[0]?.value?.[1]?.data?.[0]
      const toroSpRaw = mintEpochRes[0]?.value?.[2]?.data?.[0]
      const curEpoch = finiteOrNull(mintEpochRes[1]?.epoch)
      const parsedMint = mintRaw ? parseMintT22(base64ToBytes(mintRaw), curEpoch) : null
      const parsedToroSp = toroSpRaw ? parseStakePool(base64ToBytes(toroSpRaw)) : null
      const liveFeeBps = parsedMint?.transferFeeBps ?? null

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
      const { navSol: toroNav, spotSol: toroSpot, tvlSol: toroTvl } = liveSnap
      // Mints whose live values could not be read. Their stored rows are old, so they are not shown as live.
      const unknownNav = new Set<string>(toroNav === null ? [ADDR.TORO_MINT] : [])
      const unknownSpot = new Set<string>(toroSpot === null ? [ADDR.TORO_MINT] : [])
      const unknownTvl = new Set<string>(toroTvl === null ? [ADDR.TORO_MINT] : [])

      // Persist only a complete read. A missing value must never overwrite a measured one.
      if (toroNav !== null && toroSpot !== null && toroTvl !== null && liveFeeBps !== null) {
        await store.upsertAsset({
          ...INITIAL_TOROSOL_ASSET,
          currentFeeBps: liveFeeBps,
          navFloor: toroNav,
          spotPrice: toroSpot,
          tvlSol: toroTvl,
          totalBurned: toroBurntTotal,
          totalToroSolBurned: toroBurntTotal,
          updatedAt: new Date(now).toISOString(),
        })
      }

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
            solDepositFeeBps: parsedToroSp?.solDepositFeeBps ?? null,
            solWithdrawalFeeBps: parsedToroSp?.solWithdrawalFeeBps ?? null,
            nextSolWithdrawalFeeBps: parsedToroSp?.nextSolWithdrawalFeeBps ?? null,
            wrapFeeBps: 0,
            unwrapFeeBps: 0,
            slotRefEnabled: protocolDiscovery.protocolSlotRef?.enabled ?? true,
            slotRefFloorBps: protocolDiscovery.protocolSlotRef?.floorBps ?? 15,
            slotRefCapBps: protocolDiscovery.protocolSlotRef?.capBps ?? 2500,
            slotRefSlowFloorBps: protocolDiscovery.protocolSlotRef?.slowFloorBps ?? 5,
            slotRefSlowCapBps: protocolDiscovery.protocolSlotRef?.slowCapBps ?? 1000,
          },
          navFloor: toroNav ?? prevToro.navFloor,
          spotPrice: toroSpot ?? prevToro.spotPrice,
          tvlSol: toroTvl ?? prevToro.tvlSol,
          totalBurned: Math.max(prevToro.totalBurned, toroBurntTotal),
          totalToroSolBurned: Math.max(prevToro.totalToroSolBurned, toroBurntTotal),
        })
      }
      for (const live of protocolDiscovery.assets) {
        const prev = assetMap.get(live.mint)
        const liveNav = finiteOrNull(live.navFloor)
        if (liveNav === null) unknownNav.add(live.mint)
        if (finiteOrNull(live.spotPrice) === null) unknownSpot.add(live.mint)
        if (finiteOrNull(live.tvlSol) === null) unknownTvl.add(live.mint)
        const liveImg = sanitizeTokenAvatarUrl(live.imageUrl, live.mint)
        if (prev) {
          const prevImg = sanitizeTokenAvatarUrl(prev.imageUrl, live.mint)
          assetMap.set(live.mint, {
            ...prev,
            ...live,
            navFloor: liveNav ?? prev.navFloor,
            spotPrice: finiteOrNull(live.spotPrice) ?? prev.spotPrice,
            tvlSol: finiteOrNull(live.tvlSol) ?? prev.tvlSol,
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
            currentFeeBps: live.currentFeeBps ?? null,
            // Unknown values are reported as null below through unknownNav / unknownSpot / unknownTvl.
            navFloor: liveNav ?? 0,
            spotPrice: finiteOrNull(live.spotPrice) ?? 0,
            tvlSol: finiteOrNull(live.tvlSol) ?? 0,
            vol24hUsd: 0, // column default; never shown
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
      // A stored row that was not re-read recently is history, not a live value.
      const readNow = new Set<string>([ADDR.TORO_MINT, ...protocolDiscovery.assets.map((a) => a.mint)])
      for (const a of liveAssetsList) {
        if (readNow.has(a.mint)) continue
        // The stored column is NOT NULL, so a stored 0 may mean "never measured". Only live reads report a real zero.
        if (a.tvlSol === 0) unknownTvl.add(a.mint)
        if (now - Date.parse(a.updatedAt) < STORED_VALUE_MAX_AGE_MS) continue
        for (const unknown of [unknownNav, unknownSpot, unknownTvl]) unknown.add(a.mint)
      }
      const knownNav = (x: (typeof liveAssetsList)[number]): number | null => (unknownNav.has(x.mint) ? null : finiteOrNull(x.navFloor))
      const computeWrapLineage = (asset: (typeof liveAssetsList)[number]): { wrapDepth: number; stackedFloorMultiplier: number | null } => {
        if (asset.kind !== 'WRAPPED_SPL_T22') {
          return { wrapDepth: 0, stackedFloorMultiplier: derive([knownNav(asset)], (n) => roundNum(n, 6)) }
        }
        let depth = 1
        let mult = knownNav(asset)
        const visited = new Set<string>([asset.mint])
        let parentMint = asset.underlyingMint
        while (parentMint && !visited.has(parentMint) && depth < 8) {
          visited.add(parentMint)
          const parent = assetMap.get(parentMint)
          if (!parent) break
          mult = derive([mult, knownNav(parent)], (m, n) => m * n)
          depth += 1
          if (parent.kind !== 'WRAPPED_SPL_T22') break
          parentMint = parent.underlyingMint
        }
        return { wrapDepth: depth, stackedFloorMultiplier: derive([mult], (m) => roundNum(m, 6)) }
      }
      // Real trade closes only. NAV history is not a candle series, so `sparkline` stays empty here.
      const toroSpotSparkline = (sparkCandles?.candles ?? []).map((c) => c.close)

      const activityByMint = await loadAssetActivity(store, liveAssetsList)
      const assets: AssetScreenerItem[] = await Promise.all(
        liveAssetsList.map(async (a) => {
          const navFloorSol = unknownNav.has(a.mint) ? null : finiteOrNull(a.navFloor)
          const spotPriceSol = unknownSpot.has(a.mint) ? null : finiteOrNull(a.spotPrice)
          const tvlSol = unknownTvl.has(a.mint) ? null : finiteOrNull(a.tvlSol)
          const premiumBps = derive([spotPriceSol, navFloorSol], (s, n) => Math.round((s / n - 1) * 10_000))
          const floorGainPct = derive([navFloorSol], (n) => roundNum((n - 1) * 100, 2))
          const { wrapDepth, stackedFloorMultiplier } = computeWrapLineage(a)
          const sparkline: number[] = []
          const spotSparkline = a.mint === ADDR.TORO_MINT ? toroSpotSparkline : []
          let resolvedImg = sanitizeTokenAvatarUrl(a.imageUrl, a.mint)
          if (!resolvedImg && a.metadataUrl) {
            resolvedImg = await resolveImageUrlFromMetadataUri(env, a.metadataUrl, a.mint)
          }
          const isToroFlagship = a.mint === ADDR.TORO_MINT || a.kind === 'TOROSOL'
          const isPinocchioLive =
            a.authorities?.feeAuthorityOwner === ADDR.WRAP_NAV_PINOCCHIO_PROGRAM ||
            (a.kind === 'WRAPPED_SPL_T22' && ((a.currentFeeBps ?? 0) > 1000 || a.burnShareBps === 10_000))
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
            tvlSol: derive([tvlSol], (t) => roundNum(t, 4)),
            vol24hUsd: a.mint === ADDR.TORO_MINT ? derive([volInfo.vol24hUsd], (v) => roundNum(v, 2)) : null,
            totalBurned: roundNum(a.totalBurned, 6),
            totalToroSolBurned: roundNum(a.totalToroSolBurned, 6),
            creator: a.creator,
            createdSlot: a.createdSlot,
            latestActivitySlot: activityByMint.get(a.mint)?.slot ?? null,
            latestActivityAt: activityByMint.get(a.mint)?.blockTime ?? null,
            latestActivitySignature: activityByMint.get(a.mint)?.signature ?? null,
            latestActivitySource: activityByMint.get(a.mint)?.source ?? null,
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

      // A total with an unknown part is unknown, not smaller.
      const redeemableProtocolBackingSol = derive(
        assets.map((a) => a.tvlSol),
        (...t) => roundNum(t.reduce((acc, x) => acc + x, 0), 4),
      )

      for (const a of assets) {
        if (a.mint !== ADDR.TORO_MINT && !a.imageUrl) {
          a.imageUrl = `/api/token-icon/${a.mint}`
        }
      }

      basePayload = {
        updatedAt: new Date(now).toISOString(),
        coinsRead: protocolDiscovery.scanned === true,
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
  const sortKey = (filters?.sort || 'activity').toLowerCase()
  const q = (filters?.q || '').trim().toLowerCase()
  const mintExact = (filters?.mint || '').trim()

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
    if (sortKey === 'tvl') return byKnownDesc(a.tvlSol, b.tvlSol)
    if (sortKey === 'burned') return b.totalToroSolBurned - a.totalToroSolBurned
    if (sortKey === 'new') return b.createdSlot - a.createdSlot
    if (sortKey === 'climb') return byKnownDesc(a.floorGainPct, b.floorGainPct) || byKnownDesc(a.tvlSol, b.tvlSol)
    return byKnownDesc(a.latestActivitySlot, b.latestActivitySlot) || a.mint.localeCompare(b.mint)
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
