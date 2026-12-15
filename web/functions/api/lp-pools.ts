import { derive, finiteOrNull } from '../../src/lib/nullable'
import { ADDR, base64ToBytes, jsonResponse, parseStakePool, readU64LE, rpcCall, type WorkerEnv } from './_shared'
import { KNOWN_MINTS_EDGE, parseMintEdge, parseWhirlpoolEdge, sqrtPriceX64ToPrice } from './_orca'
import { matchEdgeCache, putEdgeCache } from './_indexerStore'

type RpcAccountInfo = { data: [string, string]; owner: string } | null

interface SeedSpec {
  address: string
  tier: 'FLAGSHIP_SOL_TORO' | 'FLAGSHIP_USDC_TORO' | 'FLEET'
  rigTier?: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7
  ilRisk: 'IL-FREE LST' | 'SOL/USD MODERATE' | 'CORRELATED' | 'HIGH VOL'
  dualControl: boolean
  hookBricked?: boolean
  kingmakerRole: string
  highlightBadge?: string
  gapBps: number | null
}

const SEED_POOLS: SeedSpec[] = [
  {
    address: ADDR.ORCA_SOL_POOL,
    tier: 'FLAGSHIP_SOL_TORO',
    rigTier: 1,
    ilRisk: 'IL-FREE LST',
    dualControl: true,
    kingmakerRole: 'Tier 1 Flagship Community Rig - 24/7 Muleta arber-induction flow + monotonic Sanctum floor (ts=8, 30bp)',
    highlightBadge: 'VIRTUALLY IL-FREE (100% SOL-BACKED MONOTONIC LST)',
    gapBps: 235,
  },
  {
    address: 'ENoKoKnK5rooSn7Xu4vqdaJF2q3DxT3AfawLsFRfBy8A',
    tier: 'FLAGSHIP_SOL_TORO',
    rigTier: 0,
    ilRisk: 'IL-FREE LST',
    dualControl: true,
    kingmakerRole: 'Tier 0 Ultra-Tight 2bp Arber Funnel (ts=4, standby 12N config 7f194Xfj, +206.1bp clear)',
    highlightBadge: 'LIVE TIER 0 // 2.00bp ULTRA-TIGHT IL-FREE ARBER FUNNEL',
    gapBps: 206.1,
  },
  {
    address: '6hJBEo9zAQTa9pxJXQrpaH9qPjgWWmT4ZrJwTduq1rEi',
    tier: 'FLAGSHIP_SOL_TORO',
    rigTier: 2,
    ilRisk: 'IL-FREE LST',
    dualControl: true,
    kingmakerRole: 'Tier 2 FOMO Capture & 600bp→5bp Cascade Detonator (ts=64, Orca max 600bp, cfg 5gBdTqeT)',
    highlightBadge: 'LIVE TIER 2 // 600bp ORCA-MAX FOMO SHIELD & DETONATOR',
    gapBps: 209.2,
  },
  {
    address: ADDR.ORCA_USDC_POOL,
    tier: 'FLAGSHIP_USDC_TORO',
    rigTier: 3,
    ilRisk: 'SOL/USD MODERATE',
    dualControl: true,
    kingmakerRole: 'Tier 3A Live USD Bridge - Direct Jupiter USDC↔toroSOL routing + zero-bait BSddxwYW triangle (+236.8bp)',
    highlightBadge: 'LIVE TIER 3A // DIRECT JUPITER USDC ROUTING + ZERO-BAIT TRIANGLE',
    gapBps: 236.8,
  },
  {
    address: 'Acke3PCDWN34D9KEVps4dQ6LggW69Jj5ibsd3G9JbXQM',
    tier: 'FLEET',
    rigTier: 6,
    ilRisk: 'SOL/USD MODERATE',
    dualControl: true,
    kingmakerRole: 'Tier 3B LIVE Tight-Band USDT Bridge (ts=8, 4bp, ±4% W=8% 3x TVL/W density, cfg qbRvfJSS, DIRECT Jupiter!)',
    highlightBadge: 'LIVE TIER 3B // 4bp ULTRA-DENSE USDT DOUBLE-BURN BRIDGE',
    gapBps: 208.0,
  },
  {
    address: '8zudQbYNr1vbVVcGNxTNUQFiH9rRTMXvJWeVVC8gJib1',
    tier: 'FLEET',
    rigTier: 4,
    ilRisk: 'IL-FREE LST',
    dualControl: true,
    kingmakerRole: 'Tier 4A LIVE Correlated-LST Rig (toroSOL/JitoSOL, ts=8, 10bp, cfg BwfsBwGm, LIVE on Jupiter!)',
    highlightBadge: 'LIVE TIER 4A // VIRTUALLY IL-FREE CORRELATED LST BRIDGE',
    gapBps: 215.0,
  },
  {
    address: '4nvwGThsRNmWLE1sREmse7tKcK94HVHXHhecVmsnoLXu',
    tier: 'FLEET',
    rigTier: 5,
    ilRisk: 'IL-FREE LST',
    dualControl: true,
    kingmakerRole: 'Tier 4B LIVE Marinade LST Rig (mSOL/toroSOL, ts=16, 75bp, cfg ECvVf6Pc - 5/5 FTDI buckets, DIRECT Jupiter!)',
    highlightBadge: 'LIVE TIER 4B // 75bp CORRELATED LST BRIDGE (5/5 FTDI BUCKETS)',
    gapBps: 281.0,
  },
  {
    address: 'G4Az8rND3pNy4tC3JaZdn57ZvhUEFZQ9oxwqzMHsyX6u',
    tier: 'FLEET',
    rigTier: 7,
    ilRisk: 'IL-FREE LST',
    dualControl: true,
    kingmakerRole: 'Tier 4C LIVE Sanctum Infinity LST Rig (INF/toroSOL, ts=8, 15bp, ±1.8% W=3.6% ultra-dense, cfg 2L7Z3Acr, DIRECT Jupiter!)',
    highlightBadge: 'LIVE TIER 4C // 15bp ULTRA-DENSE INF CORRELATED LST (8/8 COMPLETE!)',
    gapBps: 220.0,
  },
  {
    address: 'BSddxwYW73as8852ZTHRH13pbZEmZ96NBjayc5mSVtkZ',
    tier: 'FLEET',
    ilRisk: 'SOL/USD MODERATE',
    dualControl: false,
    kingmakerRole: 'Live-filling clearing-fee flagship (3.0bp stationary lever, 25% proto rake, Splash Pool full-range)',
    gapBps: -1.7,
  },
  {
    address: 'FqQesD6AyRCQz9bpdHyaKbfg7sbQeEMnwkwwp9hPy273',
    tier: 'FLEET',
    ilRisk: 'HIGH VOL',
    dualControl: false,
    hookBricked: true,
    kingmakerRole: 'FLY TransferHook (8h5bqpsB) ProgramData permanently closed - parked at 600bp, non-transferable',
    gapBps: null,
  },
  {
    address: 'CdvDD8WMKjXzXs3LCshha2QnnhPsd3WZ9nyU6sv7C7RM',
    tier: 'FLEET',
    ilRisk: 'HIGH VOL',
    dualControl: false,
    kingmakerRole: 'Meteora-calibrated 42bp extraction Splash Pool (+67.5bp gap) linked to 4-tier orca/Supasexi cluster',
    gapBps: 67.5,
  },
  {
    address: 'B9jiKecdvVtfBC4kkMnokKKhKXZrPrZA4eQpWVTtPduZ',
    tier: 'FLEET',
    ilRisk: 'HIGH VOL',
    dualControl: false,
    hookBricked: true,
    kingmakerRole: 'FLY TransferHook (8h5bqpsB) ProgramData permanently closed - parked at 600bp, non-transferable',
    gapBps: null,
  },
  {
    address: 'BAYPKxy6uttiRJRSJ57rYxhpakvAJkKqB1CLYuNNWyXC',
    tier: 'FLEET',
    ilRisk: 'HIGH VOL',
    dualControl: false,
    kingmakerRole: '1.00% high-fee LadderLaunch CLMM rig (25% proto rake)',
    gapBps: null,
  },
  {
    address: '8mUyhDY8eF7QPAYyEM4Lyt2NaahTNPPasLXDGU4GG4JS',
    tier: 'FLEET',
    ilRisk: 'CORRELATED',
    dualControl: false,
    kingmakerRole: 'Tight ts=16 multi-fee cluster (12.5bp..100bp dispersed fee ladder)',
    gapBps: null,
  },
  {
    address: 'EEEEBfiPZbNDNnzwAgJJSHqsWz7u4iuDfTWfpzfZqgzT',
    tier: 'FLEET',
    ilRisk: 'HIGH VOL',
    dualControl: false,
    kingmakerRole: 'Ultra-low 0.5bp clearing funnel Splash Pool (25% proto rake)',
    gapBps: -5.6,
  },
  {
    address: 'H2mo3scnwH3yd95taYwdq8KBZphWVKV8tpzRVavH31uw',
    tier: 'FLEET',
    ilRisk: 'HIGH VOL',
    dualControl: false,
    kingmakerRole: '12N feeAuth + 25% proto rake CLMM (0.30%..1.00%, custom locker ProgramData closed)',
    gapBps: null,
  },
  {
    address: 'FnfJEV3FgH3H2kxYkvhJLkywXF8dvXJZCYBp4LHGV4jr',
    tier: 'FLEET',
    ilRisk: 'HIGH VOL',
    dualControl: true,
    kingmakerRole: 'HOOK triangular leg #1 (0.5bp funnel paired w/ SOL/HOOK 9zST8JLN)',
    gapBps: null,
  },
  {
    address: '9zST8JLNeJXH518mDmAQRiKfYtoG8AymytyoEK8pkdfa',
    tier: 'FLEET',
    ilRisk: 'HIGH VOL',
    dualControl: true,
    kingmakerRole: 'HOOK triangular leg #2 (SOL ↔ HOOK ↔ USDC, 2bp clearing lever)',
    gapBps: null,
  },
  {
    address: 'BKSM7jo6KKmrHSgi58xgUmN7hDdm6TsvYB4iKZS3eEU6',
    tier: 'FLEET',
    ilRisk: 'HIGH VOL',
    dualControl: false,
    kingmakerRole: '12N feeAuth + 25% proto rake CLMM (1.00% fee, custom locker ProgramData closed)',
    gapBps: null,
  },
  {
    address: 'cmjPwV9UZ2NetwqzLybsmQkNMCMUktnNnEP3t4YQaNU',
    tier: 'FLEET',
    ilRisk: 'HIGH VOL',
    dualControl: true,
    kingmakerRole: 'Raydium locked-CLMM cross-venue overlap on 100xbroker (auto 6.90% T22 fee handled)',
    gapBps: null,
  },
  {
    address: ADDR.ORCA_POL_WSOL_HQUD_POOL,
    tier: 'FLEET',
    ilRisk: 'HIGH VOL',
    dualControl: true,
    kingmakerRole: '62c8kgj1 6-Edge POL Hub (WSOL/HQUD, 2JFwRaPC ts=256, 100bp, 0% Orca DAO cut)',
    highlightBadge: 'LIVE 62c8kgj1 POL MESH // WSOL / HQUD',
    gapBps: null,
  },
  {
    address: ADDR.ORCA_POL_USDC_HQUD_POOL,
    tier: 'FLEET',
    ilRisk: 'HIGH VOL',
    dualControl: true,
    kingmakerRole: '62c8kgj1 6-Edge POL Hub (USDC/HQUD, 2JFwRaPC ts=256, 100bp, closes 8Pnv6wtW triangle)',
    gapBps: null,
  },
  {
    address: ADDR.ORCA_POL_USDT_HQUD_POOL,
    tier: 'FLEET',
    ilRisk: 'HIGH VOL',
    dualControl: true,
    kingmakerRole: '62c8kgj1 6-Edge POL Hub (USDT/HQUD, 2JFwRaPC ts=256, 100bp, closes GMHYkP8i triangle)',
    gapBps: null,
  },
  {
    address: ADDR.ORCA_POL_JAR_HQUD_POOL,
    tier: 'FLEET',
    ilRisk: 'HIGH VOL',
    dualControl: true,
    kingmakerRole: '62c8kgj1 6-Edge POL Hub (JAR/HQUD, 2JFwRaPC ts=256, 100bp, closes HMbiYcA9 triangle)',
    gapBps: null,
  },
  {
    address: ADDR.ORCA_POL_TOROKSH_HQUD_POOL,
    tier: 'FLEET',
    ilRisk: 'HIGH VOL',
    dualControl: true,
    kingmakerRole: '62c8kgj1 6-Edge POL Hub (toro-kSH/HQUD, 2JFwRaPC ts=256, 100bp, Kash #1153 20bp T22)',
    gapBps: null,
  },
  {
    address: ADDR.ORCA_POL_BKSHPUMP_HQUD_POOL,
    tier: 'FLEET',
    ilRisk: 'HIGH VOL',
    dualControl: true,
    kingmakerRole: '62c8kgj1 6-Edge POL Hub (bKSH-PUMP/HQUD, 2JFwRaPC ts=256, 100bp, 12-leg Kash basket)',
    gapBps: null,
  },
]

const LP_POOLS_TTL_MS = 30_000
const LP_POOLS_EDGE_URL = 'https://torosol.fun/__internal_cache/lp_pools_v3_62c8kgj1'
let cacheMem: { at: number; payload: unknown } | null = null

export async function handleLpPools(env: WorkerEnv) {
  const now = Date.now()
  if (cacheMem && now - cacheMem.at < LP_POOLS_TTL_MS) {
    return cacheMem.payload
  }
  const edgeHit = await matchEdgeCache<{ fetchedAt?: string }>(LP_POOLS_EDGE_URL)
  if (edgeHit && edgeHit.fetchedAt && now - Date.parse(edgeHit.fetchedAt) < LP_POOLS_TTL_MS) {
    cacheMem = { at: now, payload: edgeHit }
    return edgeHit
  }

  const SOL_USDC_ORACLE = 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE'
  const addrs = [SOL_USDC_ORACLE, ADDR.STAKE_POOL, ...SEED_POOLS.map((s) => s.address)]
  const [poolRes, epochInfo] = await Promise.all([
    rpcCall<{ value: RpcAccountInfo[] }>(env, 'getMultipleAccounts', [
      addrs,
      { encoding: 'base64', commitment: 'confirmed' },
    ]),
    rpcCall<{ epoch: number }>(env, 'getEpochInfo', [{ commitment: 'confirmed' }]),
  ])

  const oracleRaw = poolRes?.value?.[0]?.data?.[0]
  const solUsd = oracleRaw ? sqrtPriceX64ToPrice(parseWhirlpoolEdge(base64ToBytes(oracleRaw)).sqrtPrice, 9, 6) : null
  const spRaw = poolRes?.value?.[1]?.data?.[0]
  const toroNavSol = spRaw ? parseStakePool(base64ToBytes(spRaw)).navSol : null

  const parsedPools = SEED_POOLS.map((spec, idx) => {
    const raw = poolRes?.value?.[idx + 2]?.data?.[0]
    if (!raw) return null
    return { spec, wp: parseWhirlpoolEdge(base64ToBytes(raw)) }
  }).filter((x): x is NonNullable<typeof x> => x !== null)

  // Batch fetch all unique mints + vaults
  const mintSet = new Set<string>()
  const vaultList: string[] = []
  for (const { wp } of parsedPools) {
    mintSet.add(wp.tokenMintA.toBase58())
    mintSet.add(wp.tokenMintB.toBase58())
    vaultList.push(wp.tokenVaultA.toBase58(), wp.tokenVaultB.toBase58())
  }
  const mintArr = Array.from(mintSet)
  const [mintsRes, vaultsRes] = await Promise.all([
    rpcCall<{ value: RpcAccountInfo[] }>(env, 'getMultipleAccounts', [
      mintArr,
      { encoding: 'base64', commitment: 'confirmed' },
    ]),
    rpcCall<{ value: RpcAccountInfo[] }>(env, 'getMultipleAccounts', [
      vaultList,
      { encoding: 'base64', commitment: 'confirmed' },
    ]),
  ])

  const mintMap = new Map<string, ReturnType<typeof parseMintEdge>>()
  mintArr.forEach((m, i) => {
    const acc = mintsRes?.value?.[i]
    if (acc?.data?.[0]) {
      mintMap.set(m, parseMintEdge(acc.owner, base64ToBytes(acc.data[0]), epochInfo.epoch))
    }
  })

  // A missing mint would otherwise be listed with a 0% transfer fee.
  if (mintArr.some((m) => !mintMap.has(m))) throw new Error('LP pool tokens could not be read. Try again shortly.')

  const pools = parsedPools.map(({ spec, wp }, i) => {
    const mA = wp.tokenMintA.toBase58()
    const mB = wp.tokenMintB.toBase58()
    const infoA = mintMap.get(mA)!
    const infoB = mintMap.get(mB)!
    const symA = KNOWN_MINTS_EDGE[mA] ?? mA.slice(0, 6)
    const symB = KNOWN_MINTS_EDGE[mB] ?? mB.slice(0, 6)

    const vARaw = vaultsRes?.value?.[i * 2]?.data?.[0]
    const vBRaw = vaultsRes?.value?.[i * 2 + 1]?.data?.[0]
    const balA = vARaw ? Number(readU64LE(base64ToBytes(vARaw), 64)) / Math.pow(10, infoA.decimals) : 0
    const balB = vBRaw ? Number(readU64LE(base64ToBytes(vBRaw), 64)) / Math.pow(10, infoB.decimals) : 0

    const pBPerA = sqrtPriceX64ToPrice(wp.sqrtPrice, infoA.decimals, infoB.decimals)
    // Unknown until both vaults and a price are read. A measured empty pool is 0.
    const toroUsd = derive([toroNavSol, solUsd], (n, p) => n * p)
    let tvlUsd: number | null = null
    if (!vARaw || !vBRaw) {
      tvlUsd = null
    } else if (mA === ADDR.WSOL_MINT) {
      tvlUsd = derive([solUsd], (p) => balA * p + balB * (pBPerA > 0 ? p / pBPerA : 0))
    } else if (mA === ADDR.USDC_MINT) {
      const pB = pBPerA > 0 ? 1 / pBPerA : 0
      tvlUsd = balA + balB * pB
    } else if (mB === ADDR.USDC_MINT) {
      tvlUsd = balB + balA * pBPerA
    } else if (mB === ADDR.WSOL_MINT) {
      tvlUsd = derive([solUsd], (p) => balB * p + balA * pBPerA * p)
    } else if (mA === ADDR.TORO_MINT) {
      tvlUsd = derive([toroUsd], (p) => balA * p + balB * (pBPerA > 0 ? p / pBPerA : 0))
    } else if (mB === ADDR.TORO_MINT) {
      tvlUsd = derive([toroUsd], (p) => balB * p + balA * pBPerA * p)
    }

    return {
      address: spec.address,
      config: wp.whirlpoolsConfig.toBase58(),
      pair: `${symA} / ${symB}`,
      symbolA: symA,
      symbolB: symB,
      mintA: mA,
      mintB: mB,
      decimalsA: infoA.decimals,
      decimalsB: infoB.decimals,
      isToken2022A: infoA.isToken2022,
      isToken2022B: infoB.isToken2022,
      t22FeeBpsA: infoA.transferFeeBps,
      t22FeeBpsB: infoB.transferFeeBps,
      tickSpacing: wp.tickSpacing,
      feeRate: wp.feeRate,
      protocolFeeRate: wp.protocolFeeRate,
      liquidity: wp.liquidity.toString(),
      sqrtPrice: wp.sqrtPrice.toString(),
      tickCurrent: wp.tickCurrentIndex,
      tvlUsd: finiteOrNull(tvlUsd),
      gapBps: spec.gapBps,
      tier: spec.tier,
      rigTier: spec.rigTier,
      ilRisk: spec.ilRisk,
      dualControl: spec.dualControl,
      hookBricked: spec.hookBricked ?? false,
      kingmakerRole: spec.kingmakerRole,
      highlightBadge: spec.highlightBadge,
    }
  })

  const payload = { fetchedAt: new Date().toISOString(), solUsd, pools }
  cacheMem = { at: Date.now(), payload }
  await putEdgeCache(LP_POOLS_EDGE_URL, payload, 30, 120)
  return payload
}

export const onRequestGet: PagesFunction<WorkerEnv> = async ({ env }) => {
  try {
    const payload = await handleLpPools(env)
    return jsonResponse(payload, 200, {
      'Cache-Control': 'public, max-age=15, s-maxage=30, stale-while-revalidate=120',
    })
  } catch (e: any) {
    return jsonResponse({ error: e?.message || 'lp-pools failed', pools: [] }, 500)
  }
}

export const onRequestOptions: PagesFunction = async () => jsonResponse({}, 204)
