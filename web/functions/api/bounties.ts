// GET /api/bounties
// Live machine-readable Searcher & Keeper Bounty Feed for 62c8kgj1MYxCsXqVkxBuTcdKZaBu5rwvkrH1uRpLAiHm.
// 5s Cloudflare caches.default edge cache, ZERO KV writes, ZERO custodial keys!
// Points searchers directly to POST /api/prepare-crank and `npx @staccdot/toro-keeper`.

import { derive } from '../../src/lib/nullable'
import {
  ADDR,
  base64ToBytes,
  jsonResponse,
  readU16LE,
  readU64LE,
  rpcCall,
  type WorkerEnv,
} from './_shared'
import { PublicKey } from './_sol'
import { parseWhirlpoolEdge } from './_orca'
import {
  matchEdgeCache,
  putEdgeCache,
  roundNum,
  safeNonNeg,
} from './_indexerStore'
import { handleGetAssets } from './assets'

export interface DutchAuctionState {
  active: boolean
  treasury: string
  startTs: number
  durationSecs: number
  startPriceTorosol: number
  minBidTorosol: number
  currentAskTorosol: number
}

export interface SearcherBountyItem {
  mint: string
  symbol: string
  kind: string
  managedPairPda: string
  whirlpool: string
  recommendedAction: string
  crankDisc: number
  crankTipBps: number
  keeperBountyBps: number
  burnShareBps: number
  addLiqShareBps: number
  pendingWithheldAtoms: string
  pendingLiftPct: number
  pendingAddLiqAssetAtoms: string
  pendingAddLiqTorosolAtoms: string
  keeperBountyPoolAssetAtoms: string
  keeperBountyPoolTorosolAtoms: string
  pairTickLower: number | null
  pairTickUpper: number | null
  poolTickCurrent: number | null
  inRange: boolean | null
  oorTicks: number
  dutchAuction: DutchAuctionState | null
  navFloor: number | null
  currentFeeBps: number | null
  nextEpochFeeBps: number | null
  nextFeeEpoch: number | null
  prepareCrankBody: {
    mint: string
    action: string
  }
}

export interface BountiesApiResponse {
  updatedAt: string
  programId: string
  prepareCrankEndpoint: string
  keeperQuickstart: string
  source: string
  summary: {
    totalTargets: number
    oorPairCount: number
    pendingWithheldTargets: number
    graphReadyTargets: number
    routerFeeVaultSol: number
    routerFeeVaultFlushable: boolean
    protocolTotalTorosolBurned: number
  }
  routerFeeVault: {
    address: string
    lamports: number
    sol: number
    flushable: boolean
    prepareCrankBody: {
      mint: string
      action: 'flush_router_fee_vault'
    }
  }
  bounties: SearcherBountyItem[]
}

const BOUNTIES_TTL_MS = 5_000
const BOUNTIES_EDGE_URL = 'https://torosol.fun/__internal_cache/bounties_v1'
let isolateBountiesCache: { data: BountiesApiResponse; at: number } | null = null

export function resetBountiesCacheForTest(): void {
  isolateBountiesCache = null
}

const TORO_PROGRAM_PK = new PublicKey(ADDR.TORO_PROTOCOL_PROGRAM)
const utf8 = (s: string) => new TextEncoder().encode(s)
const ROUTER_FEE_VAULT_PK = PublicKey.findProgramAddressSync([utf8('router-fee-vault')], TORO_PROGRAM_PK)[0]
const RENT_EXEMPT_0_LAMPORTS = 890_880

function readI32LE(buf: Uint8Array, off: number): number {
  return new DataView(buf.buffer, buf.byteOffset, buf.byteLength).getInt32(off, true)
}

function readI64LE(buf: Uint8Array, off: number): bigint {
  return new DataView(buf.buffer, buf.byteOffset, buf.byteLength).getBigInt64(off, true)
}

export async function handleGetBounties(env: WorkerEnv): Promise<BountiesApiResponse> {
  const now = Date.now()
  if (isolateBountiesCache && now - isolateBountiesCache.at < BOUNTIES_TTL_MS) {
    return isolateBountiesCache.data
  }

  const edgeHit = await matchEdgeCache<BountiesApiResponse>(BOUNTIES_EDGE_URL)
  if (edgeHit && edgeHit.updatedAt && now - Date.parse(edgeHit.updatedAt) < BOUNTIES_TTL_MS) {
    isolateBountiesCache = { data: edgeHit, at: now }
    return edgeHit
  }

  const assetsRes = await handleGetAssets(env)
  const nonToroAssets = assetsRes.assets.filter((a) => a.mint !== ADDR.TORO_MINT)

  // Batch fetch RouterFeeVault + all ManagedPair PDAs + all Whirlpools + WrapVault PDAs in 1 RPC call
  const fetchKeys: string[] = [ROUTER_FEE_VAULT_PK.toBase58()]
  const keyIndex = new Map<string, number>()
  const addKey = (pk: string | undefined): number => {
    if (!pk || pk.length < 32) return -1
    const existing = keyIndex.get(pk)
    if (existing !== undefined) return existing
    const idx = fetchKeys.length
    fetchKeys.push(pk)
    keyIndex.set(pk, idx)
    return idx
  }

  const assetMeta = nonToroAssets.map((a) => {
    const mpIdx = addKey(a.managedPairPda)
    const wpIdx = addKey(a.torosolPool)
    let wrapVaultPda = ''
    if (a.kind === 'WRAPPED_SPL_T22' && a.underlyingMint) {
      try {
        const uPk = new PublicKey(a.underlyingMint)
        const vId = BigInt(a.vaultId || '0')
        const vIdBuf = new Uint8Array(8)
        new DataView(vIdBuf.buffer).setBigUint64(0, vId, true)
        wrapVaultPda = PublicKey.findProgramAddressSync(
          [utf8('wrap-vault'), uPk.toBytes(), vIdBuf],
          TORO_PROGRAM_PK,
        )[0].toBase58()
      } catch {}
    }
    const wvIdx = addKey(wrapVaultPda)
    return { asset: a, mpIdx, wpIdx, wvIdx }
  })

  const multi = await rpcCall<{
    value: Array<{ data?: [string, string]; lamports?: number; owner?: string } | null>
  }>(env, 'getMultipleAccounts', [fetchKeys, { encoding: 'base64', commitment: 'confirmed' }]).catch(() => ({
    value: [],
  }))

  const routerVaultAcc = multi?.value?.[0]
  const routerLamports = Math.max(0, Number(routerVaultAcc?.lamports ?? 0))
  const routerExcessLamports = Math.max(0, routerLamports - RENT_EXEMPT_0_LAMPORTS)
  const routerSol = roundNum(routerExcessLamports / 1e9, 6)
  const routerFlushable = routerExcessLamports >= 1_000_000

  const nowSec = Math.floor(now / 1000)
  const bounties: SearcherBountyItem[] = []

  for (const item of assetMeta) {
    const a = item.asset
    const mpRaw = item.mpIdx >= 0 ? multi?.value?.[item.mpIdx]?.data?.[0] : undefined
    const wpRaw = item.wpIdx >= 0 ? multi?.value?.[item.wpIdx]?.data?.[0] : undefined
    const wvRaw = item.wvIdx >= 0 ? multi?.value?.[item.wvIdx]?.data?.[0] : undefined

    const mpBuf = mpRaw ? base64ToBytes(mpRaw) : null
    const wpParsed = wpRaw ? parseWhirlpoolEdge(base64ToBytes(wpRaw)) : null
    const wvBuf = wvRaw ? base64ToBytes(wvRaw) : null

    let pendingAddLiqAsset = 0n
    let pendingAddLiqTorosol = 0n
    let keeperBountyPoolAsset = 0n
    let keeperBountyPoolTorosol = 0n
    let tickLower: number | null = null
    let tickUpper: number | null = null
    let crankTipBps = a.crankTipBps ?? 150
    let keeperBountyBps = 50
    let burnShareBps = a.burnShareBps ?? 6000

    if (mpBuf && mpBuf.length >= 1624) {
      burnShareBps = readU16LE(mpBuf, 1104) || burnShareBps
      pendingAddLiqAsset = readU64LE(mpBuf, 1264)
      pendingAddLiqTorosol = readU64LE(mpBuf, 1272)
      keeperBountyPoolAsset = readU64LE(mpBuf, 1376)
      keeperBountyPoolTorosol = readU64LE(mpBuf, 1384)
      tickLower = readI32LE(mpBuf, 1416)
      tickUpper = readI32LE(mpBuf, 1420)
      crankTipBps = readU16LE(mpBuf, 1452) || crankTipBps
      keeperBountyBps = readU16LE(mpBuf, 1460) || keeperBountyBps
    }

    const poolTickCurrent = wpParsed ? wpParsed.tickCurrentIndex : null
    let inRange: boolean | null = null
    let oorTicks = 0
    if (poolTickCurrent !== null && tickLower !== null && tickUpper !== null) {
      inRange = poolTickCurrent >= tickLower && poolTickCurrent <= tickUpper
      if (poolTickCurrent < tickLower) oorTicks = tickLower - poolTickCurrent
      else if (poolTickCurrent > tickUpper) oorTicks = poolTickCurrent - tickUpper
    }

    let dutchAuction: DutchAuctionState | null = null
    if (wvBuf && wvBuf.length >= 424) {
      const treasury = new PublicKey(wvBuf.subarray(168, 200)).toBase58()
      const startTs = Number(readI64LE(wvBuf, 392))
      const durationSecs = Number(readU64LE(wvBuf, 400))
      const startPrice = Number(readU64LE(wvBuf, 408)) / 1e9
      const minBid = Number(readU64LE(wvBuf, 416)) / 1e9
      const active = startTs > 0 && durationSecs > 0
      let currentAsk = startPrice
      if (active) {
        const elapsed = Math.max(0, nowSec - startTs)
        const frac = Math.min(1, elapsed / Math.max(1, durationSecs))
        currentAsk = Math.max(minBid, startPrice - (startPrice - minBid) * frac)
      }
      dutchAuction = {
        active,
        treasury,
        startTs,
        durationSecs,
        startPriceTorosol: roundNum(startPrice, 6),
        minBidTorosol: roundNum(minBid, 6),
        currentAskTorosol: roundNum(currentAsk, 6),
      }
    }

    const pendingWithheld = BigInt(a.pendingWithheldAtoms || '0')
    let recommendedAction = a.kind === 'WRAPPED_SPL_T22' ? 'harvest_wrap' : 'harvest_lst'
    let crankDisc = a.kind === 'WRAPPED_SPL_T22' ? 13 : 2

    if (pendingAddLiqAsset > 100n || pendingAddLiqTorosol > 100n) {
      recommendedAction = 'handle_graph'
      crankDisc = 30
    } else if (pendingWithheld === 0n && a.hasManagedPair) {
      recommendedAction = 'crank_60_40'
      crankDisc = 21
    }

    bounties.push({
      mint: a.mint,
      symbol: a.symbol,
      kind: a.kind,
      managedPairPda: a.managedPairPda || '',
      whirlpool: a.torosolPool || '',
      recommendedAction,
      crankDisc,
      crankTipBps,
      keeperBountyBps,
      burnShareBps,
      addLiqShareBps: Math.max(0, 10_000 - burnShareBps),
      pendingWithheldAtoms: pendingWithheld.toString(),
      pendingLiftPct: safeNonNeg(a.pendingLiftPct, 0),
      pendingAddLiqAssetAtoms: pendingAddLiqAsset.toString(),
      pendingAddLiqTorosolAtoms: pendingAddLiqTorosol.toString(),
      keeperBountyPoolAssetAtoms: keeperBountyPoolAsset.toString(),
      keeperBountyPoolTorosolAtoms: keeperBountyPoolTorosol.toString(),
      pairTickLower: tickLower,
      pairTickUpper: tickUpper,
      poolTickCurrent,
      inRange,
      oorTicks,
      dutchAuction,
      navFloor: derive([a.navFloorSol], (n) => roundNum(n, 6)),
      currentFeeBps: a.currentFeeBps,
      nextEpochFeeBps: a.nextEpochFeeBps ?? null,
      nextFeeEpoch: a.nextFeeEpoch ?? null,
      prepareCrankBody: {
        mint: a.mint,
        action: recommendedAction,
      },
    })
  }

  // Rank highest-priority searcher opportunities first: pending withheld / graph surplus / OOR ticks
  bounties.sort((a, b) => {
    const scoreA =
      (BigInt(a.pendingWithheldAtoms) > 0n ? 1000 : 0) +
      (BigInt(a.pendingAddLiqTorosolAtoms) > 100n || BigInt(a.pendingAddLiqAssetAtoms) > 100n ? 500 : 0) +
      (a.oorTicks > 0 ? 200 : 0) +
      Number(BigInt(a.keeperBountyPoolTorosolAtoms) > 0n ? 100 : 0)
    const scoreB =
      (BigInt(b.pendingWithheldAtoms) > 0n ? 1000 : 0) +
      (BigInt(b.pendingAddLiqTorosolAtoms) > 100n || BigInt(b.pendingAddLiqAssetAtoms) > 100n ? 500 : 0) +
      (b.oorTicks > 0 ? 200 : 0) +
      Number(BigInt(b.keeperBountyPoolTorosolAtoms) > 0n ? 100 : 0)
    return scoreB - scoreA
  })

  const payload: BountiesApiResponse = {
    updatedAt: new Date(now).toISOString(),
    programId: ADDR.TORO_PROTOCOL_PROGRAM,
    prepareCrankEndpoint: '/api/prepare-crank',
    keeperQuickstart: 'npx @staccdot/toro-keeper --rpc "$RPC" --keypair ./k.json --execute',
    source: 'onchain-live',
    summary: {
      totalTargets: bounties.length,
      oorPairCount: bounties.filter((b) => b.inRange === false).length,
      pendingWithheldTargets: bounties.filter((b) => BigInt(b.pendingWithheldAtoms) > 0n).length,
      graphReadyTargets: bounties.filter(
        (b) => BigInt(b.pendingAddLiqAssetAtoms) > 100n || BigInt(b.pendingAddLiqTorosolAtoms) > 100n,
      ).length,
      routerFeeVaultSol: routerSol,
      routerFeeVaultFlushable: routerFlushable,
      protocolTotalTorosolBurned: assetsRes.totalBurntToroSol,
    },
    routerFeeVault: {
      address: ROUTER_FEE_VAULT_PK.toBase58(),
      lamports: routerLamports,
      sol: routerSol,
      flushable: routerFlushable,
      prepareCrankBody: {
        mint: ADDR.TORO_MINT,
        action: 'flush_router_fee_vault',
      },
    },
    bounties,
  }

  isolateBountiesCache = { data: payload, at: now }
  await putEdgeCache(BOUNTIES_EDGE_URL, payload, 5, 20)
  return payload
}

export const onRequestGet: PagesFunction<WorkerEnv> = async ({ env }) => {
  try {
    const data = await handleGetBounties(env)
    return jsonResponse(data, 200, {
      'Cache-Control': 'public, max-age=5, s-maxage=5, stale-while-revalidate=20',
    })
  } catch (e: unknown) {
    return jsonResponse({ error: e instanceof Error ? e.message : 'Failed to load live bounties' }, 502)
  }
}

export const onRequestOptions: PagesFunction = async () => jsonResponse({}, 204)
