// POST /api/webhook/helius
// Authenticated Helius Enhanced Webhook + raw Solana tx batch ingestion endpoint.
// Extracts Anchor `emit!` logs + truncation-proof self-CPI `emit_cpi!` inner instructions
// + live Token-2022 Burn / StakePool NAV / Orca Swap facts -> upserts protocol_events,
// rolls 1m/5m/15m/1h/4h/1d candles, updates launched_assets, and broadcasts live deltas!
// ZERO KV writes!

import { fetchSolUsd, jsonResponse, type WorkerEnv } from '../_shared'
import { decodeSolanaTransaction } from '../_anchorDecoder'
import { fetchLiveToroSpotAndNav, rollupTickAcrossAllTimeframes } from '../_candlesEngine'
import {
  getIndexerStore,
  publishStreamDelta,
  type StoredCandle,
  type StoredProtocolEvent,
} from '../_indexerStore'
import { resetCandlesCacheForTest } from '../candles'
import { resetEventsCacheForTest } from '../events'
import { resetAssetsCacheForTest } from '../assets'

const MAX_WEBHOOK_BYTES = 1_048_576 // 1 MiB

function timingSafeEqualStr(a: string, b: string): boolean {
  const enc = new TextEncoder()
  const ab = enc.encode(a)
  const bb = enc.encode(b)
  const maxLen = Math.max(ab.length, bb.length)
  let diff = ab.length ^ bb.length
  for (let i = 0; i < maxLen; i++) {
    diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0)
  }
  return diff === 0
}

function extractProvidedSecret(request: Request): string {
  const auth = request.headers.get('Authorization') || ''
  if (auth.startsWith('Bearer ')) return auth.slice('Bearer '.length).trim()
  if (auth.trim()) return auth.trim()
  return (request.headers.get('X-Webhook-Secret') || '').trim()
}

export async function handleHeliusWebhook(
  request: Request,
  env: WorkerEnv,
): Promise<Response> {
  // Strictly fail-closed on HELIUS_WEBHOOK_SECRET only (never share FLEET_INGEST_TOKEN across trust boundaries!)
  const expectedSecret = (env.HELIUS_WEBHOOK_SECRET || '').trim()
  if (!expectedSecret) {
    return jsonResponse(
      { error: 'Webhook disabled: HELIUS_WEBHOOK_SECRET not configured' },
      503,
    )
  }

  const provided = extractProvidedSecret(request)
  if (!provided || !timingSafeEqualStr(provided, expectedSecret)) {
    return jsonResponse({ error: 'Unauthorized' }, 401)
  }

  const clHeader = request.headers.get('Content-Length')
  if (clHeader !== null) {
    const cl = Number(clHeader)
    if (!Number.isFinite(cl) || cl < 0 || cl > MAX_WEBHOOK_BYTES) {
      return jsonResponse({ error: 'Payload too large (max 1 MiB)' }, 413)
    }
  }

  let rawBytes: ArrayBuffer
  try {
    rawBytes = await request.arrayBuffer()
  } catch {
    return jsonResponse({ error: 'Failed to read request body' }, 400)
  }
  if (rawBytes.byteLength === 0) {
    return jsonResponse({ error: 'Empty webhook body' }, 400)
  }
  if (rawBytes.byteLength > MAX_WEBHOOK_BYTES) {
    return jsonResponse({ error: 'Payload too large (max 1 MiB)' }, 413)
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder().decode(rawBytes))
  } catch {
    return jsonResponse({ error: 'Invalid JSON payload' }, 400)
  }

  const txBatch: any[] = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as any).transactions)
      ? (parsed as any).transactions
      : parsed && typeof parsed === 'object'
        ? [parsed]
        : []

  if (txBatch.length === 0) {
    return jsonResponse({ ok: true, processedTxs: 0, indexedEvents: 0, rolledCandles: 0 }, 200)
  }

  const store = getIndexerStore(env)
  const [solUsd, liveSnap] = await Promise.all([
    fetchSolUsd(env).catch(() => null),
    fetchLiveToroSpotAndNav(env).catch(() => ({
      navSol: null,
      spotSol: null,
      tvlSol: null,
      solUsd: null,
      nowSec: Math.floor(Date.now() / 1000),
    })),
  ])

  const allEvents: StoredProtocolEvent[] = []
  const allCandles: StoredCandle[] = []
  let updatedAssets = 0

  for (const tx of txBatch) {
    const decoded = decodeSolanaTransaction(tx, {
      solUsd: solUsd ?? liveSnap.solUsd ?? undefined,
      currentNavSol: liveSnap.navSol ?? undefined,
    })

    for (const ev of decoded.events) {
      allEvents.push(ev)
    }

    for (const assetPatch of decoded.assetUpserts) {
      const saved = await store.upsertAsset(assetPatch)
      updatedAssets++
      publishStreamDelta({ event: 'asset', data: saved })
    }

    if (decoded.candleTick) {
      const bars = rollupTickAcrossAllTimeframes(decoded.candleTick)
      for (const bar of bars) allCandles.push(bar)
    }
  }

  const indexedEvents = allEvents.length > 0 ? await store.upsertEvents(allEvents) : 0
  const rolledCandles = allCandles.length > 0 ? await store.upsertCandles(allCandles, 'accumulate') : 0

  // Broadcast live deltas to in-isolate SSE streams + optional Durable Object hub
  for (const ev of allEvents) {
    publishStreamDelta({
      event: 'protocol_event',
      data: {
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
      },
    })
  }
  for (const bar of allCandles) {
    publishStreamDelta({
      event: 'candle',
      data: {
        mint: bar.mint,
        tf: bar.tf,
        time: bar.bucketTs,
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
        navFloor: bar.navFloor,
        volSol: bar.volSol,
        volUsd: bar.volUsd,
        burnsCount: bar.burnsCount,
        swapsCount: bar.swapsCount,
      },
    })
  }

  // Forward delta batch to SQLite-backed Durable Object if bound (multi-PoP live fanout)
  if (env.TORO_INDEXER_DO && (allEvents.length > 0 || allCandles.length > 0)) {
    try {
      const id = env.TORO_INDEXER_DO.idFromName('global-hub')
      const stub = env.TORO_INDEXER_DO.get(id)
      await stub.fetch('https://toro-indexer-do/internal/ingest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ events: allEvents, candles: allCandles }),
      })
    } catch {
      // Non-fatal if DO migration not yet active
    }
  }

  // Invalidate short isolate read caches so immediate GETs see fresh webhook data
  if (indexedEvents > 0 || rolledCandles > 0 || updatedAssets > 0) {
    resetCandlesCacheForTest()
    resetEventsCacheForTest()
    resetAssetsCacheForTest()
  }

  return jsonResponse(
    {
      ok: true,
      backend: store.backend,
      processedTxs: txBatch.length,
      indexedEvents,
      rolledCandles,
      updatedAssets,
    },
    200,
  )
}

export const onRequestPost: PagesFunction<WorkerEnv> = async ({ request, env }) =>
  handleHeliusWebhook(request, env)

export const onRequestOptions: PagesFunction = async () =>
  jsonResponse({}, 204, { 'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Webhook-Secret' })
