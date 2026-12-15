// GET /api/events?mint=...&kind=...&limit=100
// Live decoded Anchor (`emit!` + truncation-proof `emit_cpi!`) + Token-2022 Burn + Swap + 60/40 Crank tape.
// 100% real on-chain mainnet facts (0 mock/fake events), 5s edge cache, ZERO KV writes!

import { ADDR, jsonResponse, rpcBatchCall, rpcCall, type WorkerEnv } from './_shared'
import {
  getIndexerStore,
  matchEdgeCache,
  putEdgeCache,
  type IndexerStore,
  type StoredProtocolEvent,
} from './_indexerStore'
import { decodeSolanaTransaction } from './_anchorDecoder'
import { fetchLiveToroSpotAndNav, rollupTickAcrossAllTimeframes } from './_candlesEngine'

export interface EventsApiResponse {
  updatedAt: string
  source: string
  totalBurntToroSol: number
  totalBurnsCount: number
  events: Array<{
    sig: string
    ixIndex: number
    slot: number
    blockTime: number
    kind: string
    decodeSource: string
    mint: string
    symbol: string
    actor: string
    amountIn: number
    amountOut: number
    toroBurned: number
    navAfter: number
    feeBps: number
    label: string
    detail: string
  }>
}

const EVENTS_EDGE_TTL_MS = 5_000
const RPC_HYDRATE_COOLDOWN_MS = 15_000
const isolateEventsCache = new Map<string, { data: EventsApiResponse; at: number }>()
let lastRpcHydrateAt = 0

function fmtFeedQty(n: number): string {
  const a = Math.abs(n)
  if (!Number.isFinite(a) || a === 0) return '0'
  if (a >= 0.0001) return a.toFixed(4)
  if (a >= 0.000001) return a.toFixed(6).replace(/0+$/, '')
  return a.toFixed(8).replace(/0+$/, '')
}

export function cleanEventForDisplay(ev: StoredProtocolEvent): StoredProtocolEvent | null {
  let detail = String(ev.detail || '').trim()

  // Filter pure 0-delta no-op 60/40 cranks (all three counters zero)
  const zeroCrankMatch = /^Burned\s+([0-9.]+)\s+toroSOL\s+\+\s+([0-9.]+)\s+asset,\s+added POL delta\s+(\d+)$/i.exec(detail)
  if (zeroCrankMatch) {
    const bToro = Number(zeroCrankMatch[1])
    const bAsset = Number(zeroCrankMatch[2])
    const polDelta = Number(zeroCrankMatch[3])
    if (bToro <= 0 && bAsset <= 0 && polDelta <= 0) return null
    const parts: string[] = []
    if (bToro > 0) parts.push(`Burned ${fmtFeedQty(bToro)} toroSOL`)
    if (bAsset > 0) parts.push(`${parts.length ? '+' : 'Burned'} ${fmtFeedQty(bAsset)} asset`)
    if (polDelta > 0) parts.push(`+POL ${zeroCrankMatch[3]}`)
    detail = parts.join(' · ')
  }

  // Rewrite legacy "0.0000 SOL -> X toroSOL" mint rows cleanly
  const zeroSolMint = /^0\.0+\s+SOL\s*->\s*([0-9.]+)\s+toroSOL$/i.exec(detail)
  if (zeroSolMint) {
    const outAmt = Number(zeroSolMint[1])
    if (outAmt <= 0) return null
    detail = `Minted ${fmtFeedQty(outAmt)} toroSOL (0% NAV)`
  }

  // Rewrite legacy "0.0000 toroSOL (Y SOL leg)" swap rows cleanly
  const zeroToroSwap = /^0\.0+\s+toroSOL\s*\(([0-9.]+)\s+SOL(?:\s+leg)?\)$/i.exec(detail)
  if (zeroToroSwap) {
    const solAmt = Number(zeroToroSwap[1])
    if (solAmt <= 0) return null
    detail = `Orca swap (${fmtFeedQty(solAmt)} SOL)`
  }

  // Rewrite legacy "X toroSOL (0.0000 SOL leg)" swap rows cleanly
  const zeroSolSwap = /^([0-9.]+)\s+toroSOL\s*\(0\.0+\s+SOL(?:\s+leg)?\)$/i.exec(detail)
  if (zeroSolSwap) {
    const toroAmt = Number(zeroSolSwap[1])
    if (toroAmt <= 0) return null
    detail = `${fmtFeedQty(toroAmt)} toroSOL swap`
  }

  // Rewrite legacy "0.0000" emit_cpi GraphHandled rows using their real numeric amountIn / amountOut
  const legacyGraph = /^Routed\s+([0-9.]+)\s+to\s+([A-Za-z0-9]+)\s+\(edges=(\d+)(?:,\s*bounty=([0-9.]+))?\)$/i.exec(detail)
  if (legacyGraph) {
    const routedAmt = ev.amountIn > 0 ? ev.amountIn : Number(legacyGraph[1])
    const bountyAmt = ev.amountOut > 0 ? ev.amountOut : Number(legacyGraph[4] || 0)
    if (routedAmt <= 0 && bountyAmt <= 0) return null
    detail = `Routed ${fmtFeedQty(routedAmt)} to ${legacyGraph[2]} (edges=${legacyGraph[3]}${bountyAmt > 0 ? `, bounty=${fmtFeedQty(bountyAmt)}` : ''})`
  }

  // Rewrite legacy "Burned 0.0000 wrapped + 0.0000 toroSOL (floor X)" rows using real numeric fields
  const legacyWrapBurn = /^Burned\s+([0-9.]+)\s+wrapped\s+\+\s+([0-9.]+)\s+toroSOL\s+\(floor\s+([0-9.]+)\)$/i.exec(detail)
  if (legacyWrapBurn) {
    const burnedWrapped = ev.amountOut > 0 ? ev.amountOut : Number(legacyWrapBurn[1])
    const burnedToro = ev.toroBurned > 0 ? ev.toroBurned : Number(legacyWrapBurn[2])
    const floorStr = ev.navAfter > 0 ? ev.navAfter.toFixed(6) : legacyWrapBurn[3]
    if (burnedWrapped <= 0 && burnedToro <= 0 && ev.amountIn <= 0) return null
    if (burnedWrapped > 0 || burnedToro > 0) {
      const parts: string[] = []
      if (burnedWrapped > 0) parts.push(`${fmtFeedQty(burnedWrapped)} wrapped`)
      if (burnedToro > 0) parts.push(`${fmtFeedQty(burnedToro)} toroSOL`)
      detail = `Burned ${parts.join(' + ')} (floor ${floorStr})`
    } else {
      detail = `Harvested ${fmtFeedQty(ev.amountIn)} wrapped fees (floor ${floorStr})`
    }
  }

  // Drop pure 0.0000 transfer/burn/crank noise rows
  if (/^0\.0+\s+toroSOL(?:\s+transfer.*)?$/i.test(detail)) return null
  if (/^Burned\s+0\.0+\s+toroSOL/i.test(detail) && ev.toroBurned <= 0 && ev.amountIn <= 0 && ev.amountOut <= 0) {
    return null
  }
  if (
    (ev.kind === 'CRANK_60_40' || ev.kind === 'BURN') &&
    ev.toroBurned <= 0 &&
    ev.amountIn <= 0 &&
    ev.amountOut <= 0 &&
    (detail === '60/40 Crank fee sweep' || detail.startsWith('Burn to NAV floor'))
  ) {
    return null
  }

  return detail === ev.detail ? ev : { ...ev, detail }
}

export function resetEventsCacheForTest(): void {
  isolateEventsCache.clear()
  lastRpcHydrateAt = 0
}

/**
 * Auto-hydrates real mainnet `toroSOL` transactions from Helius/Solana RPC when the store is cold or stale.
 * Strictly read-only RPC + D1/memory persistence (ZERO KV writes!).
 */
export async function ensureRecentMainnetEventsHydrated(
  env: WorkerEnv,
  store: IndexerStore,
  mint?: string,
): Promise<StoredProtocolEvent[]> {
  const targetMint = mint || ADDR.TORO_MINT
  const existing = await store.getEvents({ mint: targetMint, limit: 100 })
  const now = Date.now()
  if (existing.length >= 12 && now - lastRpcHydrateAt < RPC_HYDRATE_COOLDOWN_MS) {
    return existing
  }
  if (now - lastRpcHydrateAt < RPC_HYDRATE_COOLDOWN_MS && existing.length > 0) {
    return existing
  }
  lastRpcHydrateAt = now

  try {
    const [mintSigs, protoSigs, liveSnap] = await Promise.all([
      rpcCall<Array<{ signature: string; slot: number; blockTime?: number; err: unknown }>>(
        env,
        'getSignaturesForAddress',
        [targetMint, { limit: 16, commitment: 'confirmed' }],
      ).catch(() => []),
      rpcCall<Array<{ signature: string; slot: number; blockTime?: number; err: unknown }>>(
        env,
        'getSignaturesForAddress',
        [ADDR.TORO_PROTOCOL_PROGRAM, { limit: 24, commitment: 'confirmed' }],
      ).catch(() => []),
      fetchLiveToroSpotAndNav(env),
    ])

    const seenSigs = new Set(existing.map((e) => e.sig))
    const mergedSigs = [...(protoSigs ?? []), ...(mintSigs ?? [])]
    const freshSigs: Array<{ signature: string; slot: number; blockTime?: number; err: unknown }> = []
    for (const s of mergedSigs) {
      if (!s || s.err || !s.signature || seenSigs.has(s.signature)) continue
      seenSigs.add(s.signature)
      freshSigs.push(s)
      if (freshSigs.length >= 24) break
    }

    if (freshSigs.length > 0) {
      // Batch getTransaction calls (8 per JSON-RPC batch) to stay well within CF subrequest limits & avoid 429 bursts
      const txList: Array<{ sig: string; tx: any } | null> = []
      for (let i = 0; i < freshSigs.length; i += 8) {
        const chunk = freshSigs.slice(i, i + 8)
        const batchRes = await rpcBatchCall(
          env,
          chunk.map((s) => ({
            method: 'getTransaction',
            params: [
              s.signature,
              { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'confirmed' },
            ],
          })),
        )
        for (let j = 0; j < chunk.length; j++) {
          const tx = batchRes[j]
          if (tx) txList.push({ sig: chunk[j]!.signature, tx })
        }
      }

      const newEvents: StoredProtocolEvent[] = []
      for (const item of txList) {
        if (!item?.tx) continue
        const decoded = decodeSolanaTransaction(item.tx, {
          fallbackSignature: item.sig,
          solUsd: liveSnap.solUsd ?? undefined,
          currentNavSol: liveSnap.navSol ?? undefined,
        })
        for (const ev of decoded.events) newEvents.push(ev)
        for (const assetPatch of decoded.assetUpserts) {
          await store.upsertAsset(assetPatch)
        }
        if (decoded.candleTick) {
          const bars = rollupTickAcrossAllTimeframes(decoded.candleTick)
          if (bars.length > 0) await store.upsertCandles(bars, 'accumulate')
        }
      }

      if (newEvents.length > 0) {
        await store.upsertEvents(newEvents)
      }
    }
  } catch {
    // Gracefully return existing stored events if RPC is unavailable
  }

  return store.getEvents({ mint: targetMint, limit: 100 })
}

export async function handleGetEvents(
  env: WorkerEnv,
  params: { mint?: string | null; kind?: string | null; limit?: string | number | null },
): Promise<EventsApiResponse> {
  const mint = params.mint ? String(params.mint).trim() : undefined
  const kind = params.kind && params.kind !== 'ALL' ? String(params.kind).trim().toUpperCase() : undefined
  const rawLimit = Number(params.limit ?? 100)
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(250, Math.floor(rawLimit))) : 100

  const cacheKey = `${mint ?? '*'}|${kind ?? '*'}|${limit}`
  const now = Date.now()
  const memHit = isolateEventsCache.get(cacheKey)
  if (memHit && now - memHit.at < EVENTS_EDGE_TTL_MS) {
    return memHit.data
  }

  const edgeUrl = `https://torosol.fun/__internal_cache/events_v26/${encodeURIComponent(mint ?? 'all')}/${encodeURIComponent(kind ?? 'all')}/${limit}`
  const edgeHit = await matchEdgeCache<EventsApiResponse>(edgeUrl)
  if (edgeHit && edgeHit.updatedAt && now - Date.parse(edgeHit.updatedAt) < EVENTS_EDGE_TTL_MS) {
    isolateEventsCache.set(cacheKey, { data: edgeHit, at: now })
    return edgeHit
  }

  const store = getIndexerStore(env)
  await ensureRecentMainnetEventsHydrated(env, store, mint)
  const fetchLimit = Math.min(250, Math.max(limit * 3, 40))
  const [rawRows, burnSummary] = await Promise.all([
    store.getEvents({ mint, kind, limit: fetchLimit }),
    store.getBurnSummary(mint),
  ])
  const rows = rawRows
    .map(cleanEventForDisplay)
    .filter((ev): ev is StoredProtocolEvent => ev !== null)
    .slice(0, limit)

  const payload: EventsApiResponse = {
    updatedAt: new Date(now).toISOString(),
    source: store.backend === 'd1' ? 'd1+helius-live' : 'helius-live',
    totalBurntToroSol: burnSummary.totalBurntToroSol,
    totalBurnsCount: burnSummary.totalBurnsCount,
    events: rows.map((ev) => ({
      sig: ev.sig,
      ixIndex: ev.ixIndex,
      slot: ev.slot,
      blockTime: ev.blockTime,
      kind: ev.kind,
      decodeSource: ev.decodeSource,
      mint: ev.mint,
      symbol: ev.symbol,
      actor: ev.actor,
      amountIn: ev.amountIn,
      amountOut: ev.amountOut,
      toroBurned: ev.toroBurned,
      navAfter: ev.navAfter,
      feeBps: ev.feeBps,
      label: ev.label,
      detail: ev.detail,
    })),
  }

  isolateEventsCache.set(cacheKey, { data: payload, at: now })
  await putEdgeCache(edgeUrl, payload, 5, 15)
  return payload
}

export const onRequestGet: PagesFunction<WorkerEnv> = async ({ request, env }) => {
  try {
    const url = new URL(request.url)
    const data = await handleGetEvents(env, {
      mint: url.searchParams.get('mint'),
      kind: url.searchParams.get('kind'),
      limit: url.searchParams.get('limit'),
    })
    return jsonResponse(data, 200, {
      'Cache-Control': 'public, max-age=5, stale-while-revalidate=15',
    })
  } catch (e: any) {
    return jsonResponse({ error: e?.message || 'Failed to load protocol events' }, 502)
  }
}

export const onRequestOptions: PagesFunction = async () => jsonResponse({}, 204)
