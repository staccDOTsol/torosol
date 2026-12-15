// GET /api/stream
// Real-time Server-Sent Events (SSE `text/event-stream`) + optional WebSocket upgrade (via ToroIndexerDO).
// Emits `event: snapshot | candle | protocol_event | asset | ping` matching exact #725 JSON contracts.
// ZERO KV writes!

import { ADDR, type WorkerEnv } from './_shared'
import {
  isValidTf,
  subscribeStreamDeltas,
  type CandleTf,
} from './_indexerStore'
import { handleGetCandles } from './candles'
import { handleGetEvents } from './events'
import { handleGetAssets } from './assets'

const SSE_HEARTBEAT_MS = 12_000
const SSE_MAX_LIFETIME_MS = 50_000 // Graceful close before CF Worker subrequest/wall ceiling; EventSource auto-reconnects

function formatSseFrame(event: string, data: unknown): Uint8Array {
  const line = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
  return new TextEncoder().encode(line)
}

export const onRequestGet: PagesFunction<WorkerEnv> = async ({ request, env }) => {
  const url = new URL(request.url)

  // If client requests WebSocket upgrade and SQLite Durable Object hub is bound, route directly to DO!
  const upgrade = request.headers.get('Upgrade')
  if (upgrade && upgrade.toLowerCase() === 'websocket' && env.TORO_INDEXER_DO) {
    const id = env.TORO_INDEXER_DO.idFromName('global-hub')
    const stub = env.TORO_INDEXER_DO.get(id)
    return stub.fetch(request)
  }

  const mint = String(url.searchParams.get('mint') || ADDR.TORO_MINT).trim() || ADDR.TORO_MINT
  const rawTf = String(url.searchParams.get('tf') || '15m').trim()
  const tf: CandleTf = isValidTf(rawTf) ? rawTf : '15m'
  const once = url.searchParams.get('once') === '1'

  let unsubscribe: (() => void) | null = null
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null
  let maxTimer: ReturnType<typeof setTimeout> | null = null

  const cleanup = () => {
    if (unsubscribe) {
      unsubscribe()
      unsubscribe = null
    }
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer)
      heartbeatTimer = null
    }
    if (maxTimer) {
      clearTimeout(maxTimer)
      maxTimer = null
    }
  }

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const safeEnqueue = (chunk: Uint8Array) => {
        try {
          controller.enqueue(chunk)
        } catch {
          cleanup()
        }
      }

      // Send retry advice & initial hydrated snapshot immediately
      safeEnqueue(new TextEncoder().encode('retry: 3000\n\n'))

      try {
        const [candles, events, assets] = await Promise.all([
          handleGetCandles(env, { mint, tf, limit: 60 }).catch(() => null),
          handleGetEvents(env, { mint, limit: 25 }).catch(() => null),
          handleGetAssets(env).catch(() => null),
        ])

        const latestCandle = candles?.candles?.[candles.candles.length - 1] ?? null
        safeEnqueue(
          formatSseFrame('snapshot', {
            mint,
            tf,
            updatedAt: new Date().toISOString(),
            candlesStatus: candles?.status ?? 'unavailable',
            lastTradeAt: candles?.lastTradeAt ?? null,
            latestSpotSol: null,
            latestNavFloorSol: null,
            latestCandle,
            totalBurntToroSol: events?.totalBurntToroSol ?? assets?.totalBurntToroSol ?? null,
            totalBurnsCount: events?.totalBurnsCount ?? 0,
            totalToroRigs: assets?.totalToroRigs ?? null,
            recentEvents: events?.events?.slice(0, 15) ?? [],
          }),
        )
      } catch {
        safeEnqueue(
          formatSseFrame('ping', { ts: Date.now(), status: 'degraded-snapshot' }),
        )
      }

      if (once) {
        cleanup()
        try {
          controller.close()
        } catch {}
        return
      }

      unsubscribe = subscribeStreamDeltas((delta) => {
        // Webhook rollups are not Atlas candles. Price bars reach clients only through /api/candles.
        if (delta.event === 'candle') return
        safeEnqueue(formatSseFrame(delta.event, delta.data))
      })

      heartbeatTimer = setInterval(() => {
        safeEnqueue(formatSseFrame('ping', { ts: Date.now(), mint, tf }))
      }, SSE_HEARTBEAT_MS)

      maxTimer = setTimeout(() => {
        cleanup()
        try {
          controller.close()
        } catch {}
      }, SSE_MAX_LIFETIME_MS)

      request.signal?.addEventListener('abort', () => {
        cleanup()
        try {
          controller.close()
        } catch {}
      })
    },
    cancel() {
      cleanup()
    },
  })

  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
    },
  })
}

export const onRequestOptions: PagesFunction = async () =>
  new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    },
  })
