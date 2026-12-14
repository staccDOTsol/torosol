// GET /api/wrap-stream
// Dedicated sub-second Cream-Candy Launchpad SSE stream (`text/event-stream`, `CORS: *`, `retry: 1500`).
// Streams 500ms lightweight slot + toroSOL NAV + live wrap launch/cook/uncook/crank heartbeats
// backed by ToroIndexerDO SQLite + 4s shared isolate cache so 1,000 open tabs cause ZERO RPC storms.
// ZERO KV writes!

import { ADDR, rpcCall, type WorkerEnv } from './_shared'
import { matchEdgeCache, putEdgeCache, subscribeStreamDeltas } from './_indexerStore'
import { fetchLiveToroSpotAndNav } from './_candlesEngine'
import { handleGetAssets } from './assets'
import type { WrapLiveEventRecord } from './wrap-announce'

const TICK_MS = 500
const MAX_STREAM_MS = 45_000
const SNAPSHOT_CACHE_TTL_MS = 12_000
const WRAP_STREAM_EDGE_CACHE_KEY = 'https://torosol.fun/__internal_cache/wrap_stream_snap_v1'

interface SharedWrapStreamSnapshot {
  ts: number
  slot: number
  navSol: number
  solUsd: number
  wrapsCount: number
  rawCoinsCount: number
  bestSlicePct: number
  timesFell: number
  recentEvents: WrapLiveEventRecord[]
  latestEventId: string
  fetchedAtMs: number
}

// Never store or share a pending Promise across Cloudflare Worker requests:
// with handle_cross_request_promise_resolution, awaiting a promise created by an
// ended request throws and drops settlement. Cache resolved snapshot values only.
let sharedSnapCache: SharedWrapStreamSnapshot | null = null

export function resetWrapStreamCacheForTest(): void {
  sharedSnapCache = null
}

async function fetchDoWrapFeed(env: WorkerEnv): Promise<{ events: WrapLiveEventRecord[] }> {
  if (!env.TORO_INDEXER_DO) return { events: [] }
  try {
    const id = env.TORO_INDEXER_DO.idFromName('global-hub')
    const stub = env.TORO_INDEXER_DO.get(id)
    const res = await stub.fetch('https://toro-do.internal/internal/wrap-feed', { method: 'GET' })
    if (!res.ok) return { events: [] }
    const json = (await res.json()) as { events?: WrapLiveEventRecord[] }
    return { events: Array.isArray(json.events) ? json.events : [] }
  } catch {
    return { events: [] }
  }
}

async function getSharedWrapSnapshot(env: WorkerEnv, forceRefresh = false): Promise<SharedWrapStreamSnapshot> {
  const now = Date.now()
  if (!forceRefresh && sharedSnapCache && now - sharedSnapCache.fetchedAtMs < SNAPSHOT_CACHE_TTL_MS) {
    return sharedSnapCache
  }
  if (!forceRefresh) {
    const edgeHit = await matchEdgeCache<SharedWrapStreamSnapshot>(WRAP_STREAM_EDGE_CACHE_KEY).catch(() => null)
    if (edgeHit && typeof edgeHit.fetchedAtMs === 'number' && now - edgeHit.fetchedAtMs < SNAPSHOT_CACHE_TTL_MS) {
      sharedSnapCache = edgeHit
      return edgeHit
    }
  }

  const [liveSpotNav, liveSlot, assetsRes, doFeed] = await Promise.all([
    fetchLiveToroSpotAndNav(env).catch(() => null),
    rpcCall<number>(env, 'getSlot', [{ commitment: 'confirmed' }]).catch(() => sharedSnapCache?.slot ?? 0),
    handleGetAssets(env).catch(() => null),
    fetchDoWrapFeed(env),
  ])

  const allAssets = assetsRes?.assets ?? []
  const wrapsOnly = allAssets.filter((a) => a.kind === 'WRAPPED_SPL_T22' || a.mint === ADDR.TORO_MINT)
  const rawSet = new Set(wrapsOnly.map((a) => a.underlyingMint || ADDR.WSOL_MINT))
  const bestSlicePct = wrapsOnly.reduce((best, a) => {
    const gain = Number(a.floorGainPct ?? 0)
    return Number.isFinite(gain) && gain > best ? gain : best
  }, 0)

  const recentEvents = doFeed.events.slice(0, 24)
  const snap: SharedWrapStreamSnapshot = {
    ts: Date.now(),
    slot: Number(liveSlot || sharedSnapCache?.slot || 0),
    navSol: Number(liveSpotNav?.navSol ?? sharedSnapCache?.navSol ?? 3.2848),
    solUsd: Number(liveSpotNav?.solUsd ?? sharedSnapCache?.solUsd ?? 80),
    wrapsCount: Math.max(1, wrapsOnly.length),
    rawCoinsCount: Math.max(1, rawSet.size),
    bestSlicePct: Number(bestSlicePct.toFixed(2)),
    timesFell: 0,
    recentEvents,
    latestEventId: recentEvents[0]?.id ?? '',
    fetchedAtMs: Date.now(),
  }
  sharedSnapCache = snap
  await putEdgeCache(WRAP_STREAM_EDGE_CACHE_KEY, snap, 12, 60).catch(() => {})
  return snap
}

function sseFrame(event: string, data: unknown): Uint8Array {
  return new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}

export const onRequestGet: PagesFunction<WorkerEnv> = async ({ request, env }) => {
  const url = new URL(request.url)
  const once = url.searchParams.get('once') === '1'

  let unsub: (() => void) | null = null
  let tickTimer: ReturnType<typeof setInterval> | null = null
  let maxTimer: ReturnType<typeof setTimeout> | null = null
  let closed = false

  const cleanup = () => {
    closed = true
    if (unsub) {
      unsub()
      unsub = null
    }
    if (tickTimer) {
      clearInterval(tickTimer)
      tickTimer = null
    }
    if (maxTimer) {
      clearTimeout(maxTimer)
      maxTimer = null
    }
  }

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const enqueue = (chunk: Uint8Array) => {
        if (closed) return
        try {
          controller.enqueue(chunk)
        } catch {
          cleanup()
        }
      }

      try {
        enqueue(new TextEncoder().encode('retry: 1500\n\n'))

        const snap = await getSharedWrapSnapshot(env).catch(
          (): SharedWrapStreamSnapshot =>
            sharedSnapCache ?? {
              ts: Date.now(),
              slot: 0,
              navSol: 3.2848,
              solUsd: 80,
              wrapsCount: 1,
              rawCoinsCount: 1,
              bestSlicePct: 0,
              timesFell: 0,
              recentEvents: [],
              latestEventId: '',
              fetchedAtMs: Date.now(),
            },
        )
        if (closed) return
        let lastSeenEventId = snap.latestEventId
        let seq = 0

        enqueue(
          sseFrame('snapshot', {
            ts: Date.now(),
            slot: snap.slot,
            navSol: snap.navSol,
            solUsd: snap.solUsd,
            wrapsCount: snap.wrapsCount,
            rawCoinsCount: snap.rawCoinsCount,
            bestSlicePct: snap.bestSlicePct,
            timesFell: 0,
            recentEvents: snap.recentEvents,
          }),
        )

        if (once) {
          enqueue(
            sseFrame('tick', {
              ts: Date.now(),
              seq: 1,
              slot: snap.slot,
              navSol: snap.navSol,
              solUsd: snap.solUsd,
              wrapsCount: snap.wrapsCount,
              latestEventId: lastSeenEventId,
            }),
          )
          cleanup()
          try {
            controller.close()
          } catch {}
          return
        }

        // Immediate in-isolate pubsub for < 50ms fanout on wrap_announce / protocol events
        unsub = subscribeStreamDeltas((delta) => {
          if (delta.event === 'wrap_event' && delta.data) {
            const ev = delta.data as WrapLiveEventRecord
            if (ev.id && ev.id !== lastSeenEventId) {
              lastSeenEventId = ev.id
              enqueue(sseFrame('wrap_event', ev))
            }
          } else if (delta.event === 'protocol_event' && delta.data) {
            enqueue(sseFrame('protocol_event', delta.data))
          }
        })

        // 500ms lightweight tick heartbeat (0 RPC per tick; refreshes shared cache every 12s max)
        tickTimer = setInterval(async () => {
          if (closed) return
          try {
            seq += 1
            const cur = sharedSnapCache ?? snap
            // Smooth Solana ~400ms slot progression between authoritative RPC refreshes
            const estSlot = cur.slot > 0 ? cur.slot + Math.floor((Date.now() - cur.fetchedAtMs) / 400) : 0
            enqueue(
              sseFrame('tick', {
                ts: Date.now(),
                seq,
                slot: estSlot,
                navSol: cur.navSol,
                solUsd: cur.solUsd,
                wrapsCount: cur.wrapsCount,
                latestEventId: lastSeenEventId,
              }),
            )

            // Every 8th tick (4s), check DO SQLite feed for cross-isolate launches/trades (0 RPC!)
            if (seq % 8 === 0 && !closed) {
              const feed = await fetchDoWrapFeed(env)
              const newest = feed.events[0]
              if (newest && newest.id !== lastSeenEventId) {
                lastSeenEventId = newest.id
                enqueue(sseFrame('wrap_event', newest))
              }
            }

            // Every 24th tick (12s), refresh shared snapshot safely within this request
            if (seq % 24 === 0 && !closed) {
              void getSharedWrapSnapshot(env).catch(() => {})
            }
          } catch {}
        }, TICK_MS)

        maxTimer = setTimeout(() => {
          cleanup()
          try {
            controller.close()
          } catch {}
        }, MAX_STREAM_MS)

        request.signal?.addEventListener('abort', () => {
          cleanup()
          try {
            controller.close()
          } catch {}
        })
      } catch {
        cleanup()
        try {
          controller.close()
        } catch {}
      }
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
