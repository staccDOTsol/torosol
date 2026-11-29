import { ADDR, base64ToBytes, jsonResponse, readU64LE, rpcCall, type WorkerEnv } from './_shared'
import { KNOWN_MINTS_EDGE, parseMintEdge, parseWhirlpoolEdge, sqrtPriceX64ToPrice } from './_orca'

type RpcAccountInfo = { data: [string, string]; owner: string } | null

interface SeedSpec {
  address: string
  tier: 'FLAGSHIP_SOL_TORO' | 'FLAGSHIP_USDC_TORO' | 'FLEET'
  ilRisk: 'IL-FREE LST' | 'SOL/USD MODERATE' | 'CORRELATED' | 'HIGH VOL'
  dualControl: boolean
  kingmakerRole: string
  highlightBadge?: string
  gapBps: number | null
}

const SEED_POOLS: SeedSpec[] = [
  {
    address: ADDR.ORCA_SOL_POOL,
    tier: 'FLAGSHIP_SOL_TORO',
    ilRisk: 'IL-FREE LST',
    dualControl: true,
    kingmakerRole: 'Primary Community Liquidity Rig — 24/7 Muleta arber-induction flow + monotonic Sanctum floor',
    highlightBadge: 'VIRTUALLY IL-FREE (100% SOL-BACKED MONOTONIC LST)',
    gapBps: 235,
  },
  {
    address: ADDR.ORCA_USDC_POOL,
    tier: 'FLAGSHIP_USDC_TORO',
    ilRisk: 'SOL/USD MODERATE',
    dualControl: true,
    kingmakerRole: 'Side-Pool Rig #2 — Restores direct USDC ↔ toroSOL Jupiter routing & zero-bait triangle w/ BSddxwYW',
    highlightBadge: 'WIDE OPEN (L=0) // EARN 100% OF LP FEES + RESTORE USDC ROUTING',
    gapBps: -172,
  },
  {
    address: 'BSddxwYW73as8852ZTHRH13pbZEmZ96NBjayc5mSVtkZ',
    tier: 'FLEET',
    ilRisk: 'SOL/USD MODERATE',
    dualControl: false,
    kingmakerRole: 'Live-filling clearing-fee flagship (2bp dynamic lever, 25% proto rake, Splash Pool full-range)',
    gapBps: -1.7,
  },
  {
    address: 'FqQesD6AyRCQz9bpdHyaKbfg7sbQeEMnwkwwp9hPy273',
    tier: 'FLEET',
    ilRisk: 'HIGH VOL',
    dualControl: false,
    kingmakerRole: 'Triangular leg paired with SOL/FLY (B9jiKecd) — Splash Pool full-range',
    gapBps: null,
  },
  {
    address: 'CdvDD8WMKjXzXs3LCshha2QnnhPsd3WZ9nyU6sv7C7RM',
    tier: 'FLEET',
    ilRisk: 'HIGH VOL',
    dualControl: false,
    kingmakerRole: 'Active fee-hunt pool (+67.5bp gap) linked to 4-tier orca/Supasexi cluster',
    gapBps: 67.5,
  },
  {
    address: 'B9jiKecdvVtfBC4kkMnokKKhKXZrPrZA4eQpWVTtPduZ',
    tier: 'FLEET',
    ilRisk: 'HIGH VOL',
    dualControl: false,
    kingmakerRole: 'Triangular leg paired with FLY/USDC (FqQesD6A) — Splash Pool full-range',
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
]

let cacheMem: { at: number; payload: unknown } | null = null

export async function handleLpPools(env: WorkerEnv) {
  if (cacheMem && Date.now() - cacheMem.at < 12_000) {
    return cacheMem.payload
  }

  const SOL_USDC_ORACLE = 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE'
  const addrs = [SOL_USDC_ORACLE, ...SEED_POOLS.map((s) => s.address)]
  const [poolRes, epochInfo] = await Promise.all([
    rpcCall<{ value: RpcAccountInfo[] }>(env, 'getMultipleAccounts', [
      addrs,
      { encoding: 'base64', commitment: 'confirmed' },
    ]),
    rpcCall<{ epoch: number }>(env, 'getEpochInfo', [{ commitment: 'confirmed' }]),
  ])

  const oracleRaw = poolRes?.value?.[0]?.data?.[0]
  const solUsd = oracleRaw ? sqrtPriceX64ToPrice(parseWhirlpoolEdge(base64ToBytes(oracleRaw)).sqrtPrice, 9, 6) : 72.5

  const parsedPools = SEED_POOLS.map((spec, idx) => {
    const raw = poolRes?.value?.[idx + 1]?.data?.[0]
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

  const pools = parsedPools.map(({ spec, wp }, i) => {
    const mA = wp.tokenMintA.toBase58()
    const mB = wp.tokenMintB.toBase58()
    const infoA = mintMap.get(mA) ?? { decimals: 9, isToken2022: false, transferFeeBps: 0 }
    const infoB = mintMap.get(mB) ?? { decimals: 9, isToken2022: false, transferFeeBps: 0 }
    const symA = KNOWN_MINTS_EDGE[mA] ?? mA.slice(0, 6)
    const symB = KNOWN_MINTS_EDGE[mB] ?? mB.slice(0, 6)

    const vARaw = vaultsRes?.value?.[i * 2]?.data?.[0]
    const vBRaw = vaultsRes?.value?.[i * 2 + 1]?.data?.[0]
    const balA = vARaw ? Number(readU64LE(base64ToBytes(vARaw), 64)) / Math.pow(10, infoA.decimals) : 0
    const balB = vBRaw ? Number(readU64LE(base64ToBytes(vBRaw), 64)) / Math.pow(10, infoB.decimals) : 0

    const pBPerA = sqrtPriceX64ToPrice(wp.sqrtPrice, infoA.decimals, infoB.decimals)
    let tvlUsd = 0
    if (mA === ADDR.WSOL_MINT) {
      const pB = pBPerA > 0 ? solUsd / pBPerA : 0
      tvlUsd = balA * solUsd + balB * pB
    } else if (mA === ADDR.USDC_MINT) {
      const pB = pBPerA > 0 ? 1 / pBPerA : 0
      tvlUsd = balA + balB * pB
    } else if (mB === ADDR.USDC_MINT) {
      tvlUsd = balB + balA * pBPerA
    } else if (mB === ADDR.WSOL_MINT) {
      tvlUsd = balB * solUsd + balA * pBPerA * solUsd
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
      tvlUsd: Number.isFinite(tvlUsd) ? tvlUsd : 0,
      gapBps: spec.gapBps,
      tier: spec.tier,
      ilRisk: spec.ilRisk,
      dualControl: spec.dualControl,
      kingmakerRole: spec.kingmakerRole,
      highlightBadge: spec.highlightBadge,
    }
  })

  const payload = { fetchedAt: new Date().toISOString(), solUsd, pools }
  cacheMem = { at: Date.now(), payload }
  return payload
}

export const onRequestGet: PagesFunction<WorkerEnv> = async ({ env }) => {
  try {
    const payload = await handleLpPools(env)
    return jsonResponse(payload, 200, { 'Cache-Control': 'public, max-age=10' })
  } catch (e: any) {
    return jsonResponse({ error: e?.message || 'lp-pools failed', pools: [] }, 500)
  }
}

export const onRequestOptions: PagesFunction = async () => jsonResponse({}, 204)
