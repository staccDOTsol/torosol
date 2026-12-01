import { jsonResponse, type WorkerEnv } from '../functions/api/_shared'
import { injectOgTagsIntoHtml, resolveDynamicOgTags } from '../functions/api/_ogInject'
import {
  getIndexerStore,
  type StoredCandle,
  type StoredProtocolEvent,
} from '../functions/api/_indexerStore'
import * as assets from '../functions/api/assets'
import * as candles from '../functions/api/candles'
import * as events from '../functions/api/events'
import * as fleet from '../functions/api/fleet'
import * as fleetIngest from '../functions/api/fleet-ingest'
import * as imgRoute from '../functions/api/img/[hash]'
import * as lpPools from '../functions/api/lp-pools'
import * as lpPositions from '../functions/api/lp-positions'
import * as metaRoute from '../functions/api/meta/[hash]'
import * as metadataUpload from '../functions/api/metadata/upload'
import * as portfolio from '../functions/api/portfolio'
import * as prepareBurn from '../functions/api/prepare-burn'
import * as prepareCreate from '../functions/api/prepare-create'
import * as prepareLp from '../functions/api/prepare-lp'
import * as prepareMint from '../functions/api/prepare-mint'
import * as prepareRoute from '../functions/api/prepare-route'
import * as sendTx from '../functions/api/send-tx'
import * as state from '../functions/api/state'
import * as stream from '../functions/api/stream'
import * as tx from '../functions/api/tx'
import * as walletBalance from '../functions/api/wallet-balance'
import * as webhookHelius from '../functions/api/webhook/helius'
import * as ws from '../functions/api/ws'

export interface Env extends WorkerEnv {
  ASSETS: Fetcher
}

type RouteHandler = PagesFunction<WorkerEnv>

interface RouteEntry {
  GET?: RouteHandler
  POST?: RouteHandler
  OPTIONS?: RouteHandler
}

const API_ROUTES: Record<string, RouteEntry> = {
  '/api/state': { GET: state.onRequestGet, OPTIONS: state.onRequestOptions },
  '/api/ws': { GET: ws.onRequestGet },
  '/api/tx': { GET: tx.onRequestGet },
  '/api/send-tx': { POST: sendTx.onRequestPost, OPTIONS: sendTx.onRequestOptions },
  '/api/prepare-mint': { POST: prepareMint.onRequestPost, OPTIONS: prepareMint.onRequestOptions },
  '/api/prepare-burn': {
    GET: prepareBurn.onRequestGet,
    POST: prepareBurn.onRequestPost,
    OPTIONS: prepareBurn.onRequestOptions,
  },
  '/api/prepare-create': { POST: prepareCreate.onRequestPost, OPTIONS: prepareCreate.onRequestOptions },
  '/api/prepare-route': {
    GET: prepareRoute.onRequestGet,
    POST: prepareRoute.onRequestPost,
    OPTIONS: prepareRoute.onRequestOptions,
  },
  '/api/wallet-balance': { GET: walletBalance.onRequestGet },
  '/api/fleet': { GET: fleet.onRequestGet, OPTIONS: fleet.onRequestOptions },
  '/api/fleet-ingest': { POST: fleetIngest.onRequestPost, OPTIONS: fleetIngest.onRequestOptions },
  '/api/lp-pools': { GET: lpPools.onRequestGet, OPTIONS: lpPools.onRequestOptions },
  '/api/prepare-lp': { POST: prepareLp.onRequestPost, OPTIONS: prepareLp.onRequestOptions },
  '/api/lp-positions': { GET: lpPositions.onRequestGet, OPTIONS: lpPositions.onRequestOptions },
  // Indexer v2 & Hosted Media/Metadata APIs (0 KV writes)
  '/api/candles': { GET: candles.onRequestGet, OPTIONS: candles.onRequestOptions },
  '/api/events': { GET: events.onRequestGet, OPTIONS: events.onRequestOptions },
  '/api/assets': { GET: assets.onRequestGet, OPTIONS: assets.onRequestOptions },
  '/api/portfolio': { GET: portfolio.onRequestGet, OPTIONS: portfolio.onRequestOptions },
  '/api/stream': { GET: stream.onRequestGet, OPTIONS: stream.onRequestOptions },
  '/api/webhook/helius': { POST: webhookHelius.onRequestPost, OPTIONS: webhookHelius.onRequestOptions },
  '/api/metadata/upload': { POST: metadataUpload.onRequestPost, OPTIONS: metadataUpload.onRequestOptions },
}

// ---------------------------------------------------------------------------
// SQLite-Backed Durable Object (`ToroIndexerDO`) for Real-Time Fanout & State
// ---------------------------------------------------------------------------

export class ToroIndexerDO {
  private readonly state: DurableObjectState
  private readonly env: Env

  constructor(state: DurableObjectState, env: Env) {
    this.state = state
    this.env = env
    this.state.blockConcurrencyWhile(async () => {
      try {
        this.state.storage.sql.exec(`
          CREATE TABLE IF NOT EXISTS do_recent_events (
            sig TEXT NOT NULL,
            ix_index INTEGER NOT NULL,
            block_time INTEGER NOT NULL,
            payload TEXT NOT NULL,
            PRIMARY KEY (sig, ix_index)
          );
          CREATE INDEX IF NOT EXISTS idx_do_events_time ON do_recent_events (block_time DESC);
        `)
      } catch {
        // Non-SQLite DO fallback gracefully tolerated
      }
    })
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)

    // WebSocket Hibernation fanout for live terminal streams
    if (request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
      const pair = new WebSocketPair()
      const [client, server] = Object.values(pair) as [WebSocket, WebSocket]
      this.state.acceptWebSocket(server)
      try {
        const recent = this.state.storage.sql
          .exec<{ payload: string }>(
            'SELECT payload FROM do_recent_events ORDER BY block_time DESC LIMIT 20',
          )
          .toArray()
          .map((r) => JSON.parse(r.payload))
        server.send(
          JSON.stringify({
            event: 'snapshot',
            data: { recentEvents: recent, updatedAt: new Date().toISOString() },
          }),
        )
      } catch {}
      return new Response(null, { status: 101, webSocket: client } as ResponseInit)
    }

    // Internal delta ingestion from POST /api/webhook/helius
    if (url.pathname === '/internal/ingest' && request.method === 'POST') {
      const body = (await request.json().catch(() => null)) as {
        events?: StoredProtocolEvent[]
        candles?: StoredCandle[]
      } | null
      const evs = Array.isArray(body?.events) ? body!.events : []
      const cands = Array.isArray(body?.candles) ? body!.candles : []

      try {
        for (const ev of evs) {
          this.state.storage.sql.exec(
            `INSERT OR REPLACE INTO do_recent_events (sig, ix_index, block_time, payload)
             VALUES (?1, ?2, ?3, ?4)`,
            ev.sig,
            ev.ixIndex,
            ev.blockTime,
            JSON.stringify(ev),
          )
        }
        // Keep bounded ring of latest 250 events inside DO SQLite
        this.state.storage.sql.exec(`
          DELETE FROM do_recent_events
          WHERE rowid NOT IN (
            SELECT rowid FROM do_recent_events ORDER BY block_time DESC LIMIT 250
          )
        `)
      } catch {}

      const sockets = this.state.getWebSockets()
      for (const sock of sockets) {
        try {
          for (const ev of evs) {
            sock.send(JSON.stringify({ event: 'protocol_event', data: ev }))
          }
          for (const c of cands) {
            sock.send(JSON.stringify({ event: 'candle', data: c }))
          }
        } catch {}
      }

      return jsonResponse({ ok: true, clients: sockets.length, events: evs.length, candles: cands.length }, 200)
    }

    return jsonResponse({ ok: true, role: 'ToroIndexerDO', hasDb: Boolean(this.env.TORO_DB) }, 200)
  }

  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    if (typeof message === 'string' && message === 'ping') {
      try {
        ws.send(JSON.stringify({ event: 'ping', data: { ts: Date.now() } }))
      } catch {}
    }
  }

  webSocketClose(ws: WebSocket, code: number, reason: string): void {
    try {
      ws.close(code, reason)
    } catch {}
  }
}

// ---------------------------------------------------------------------------
// Main Cloudflare Worker Fetch + Scheduled Cron Handler
// ---------------------------------------------------------------------------

function matchDynamicApiRoute(pathname: string): { route: RouteEntry; params: Record<string, string> } | null {
  if (pathname.startsWith('/api/img/')) {
    const hash = pathname.slice('/api/img/'.length)
    return {
      route: { GET: imgRoute.onRequestGet, OPTIONS: imgRoute.onRequestOptions },
      params: { hash },
    }
  }
  if (pathname.startsWith('/api/meta/')) {
    const hash = pathname.slice('/api/meta/'.length)
    return {
      route: { GET: metaRoute.onRequestGet, OPTIONS: metaRoute.onRequestOptions },
      params: { hash },
    }
  }
  return null
}

function isDeepLinkOgPath(pathname: string): boolean {
  return (
    pathname.startsWith('/token/') ||
    pathname === '/create' ||
    pathname === '/explore' ||
    pathname === '/router' ||
    pathname === '/fleet' ||
    pathname === '/portfolio' ||
    pathname.startsWith('/portfolio/')
  )
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url)
    const pathname =
      url.pathname.length > 1 && url.pathname.endsWith('/')
        ? url.pathname.slice(0, -1)
        : url.pathname

    if (pathname.startsWith('/api/')) {
      const staticRoute = API_ROUTES[pathname]
      const dynamicMatch = staticRoute ? null : matchDynamicApiRoute(pathname)
      const route = staticRoute ?? dynamicMatch?.route
      const params = dynamicMatch?.params ?? {}

      if (!route) {
        return jsonResponse({ error: `Unknown API route: ${pathname}` }, 404)
      }

      if (request.method === 'OPTIONS') {
        if (route.OPTIONS) {
          return route.OPTIONS(buildContext(request, env, ctx, pathname, params))
        }
        return jsonResponse({}, 204)
      }

      const method = request.method === 'HEAD' ? 'GET' : request.method
      const handler =
        method === 'GET' ? route.GET : method === 'POST' ? route.POST : undefined

      if (!handler) {
        return jsonResponse({ error: `Method ${request.method} not allowed` }, 405)
      }

      const res = await handler(buildContext(request, env, ctx, pathname, params))
      if (request.method === 'HEAD') {
        return new Response(null, { status: res.status, headers: res.headers })
      }
      return res
    }

    // Serve SPA asset + inject dynamic OG / Twitter cards on deep links (`/token/:mint`, `/create`, etc.)
    const assetRes = await env.ASSETS.fetch(request)
    const contentType = assetRes.headers.get('Content-Type') || ''
    if (
      (request.method === 'GET' || request.method === 'HEAD') &&
      contentType.includes('text/html') &&
      isDeepLinkOgPath(pathname)
    ) {
      try {
        const og = await resolveDynamicOgTags(pathname, env)
        if (og) {
          const rawHtml = await assetRes.text()
          const injected = injectOgTagsIntoHtml(rawHtml, og)
          const headers = new Headers(assetRes.headers)
          headers.delete('Content-Length')
          headers.set('Cache-Control', 'public, max-age=30, stale-while-revalidate=120')
          if (request.method === 'HEAD') {
            return new Response(null, { status: assetRes.status, headers })
          }
          return new Response(injected, { status: assetRes.status, headers })
        }
      } catch (err) {
        console.error(
          JSON.stringify({
            message: 'og_inject_failed',
            pathname,
            error: err instanceof Error ? err.message : String(err),
          }),
        )
      }
    }

    return assetRes
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    // Periodic mainnet sync (0 KV writes — D1/memory only)
    const job = (async () => {
      const store = getIndexerStore(env)
      await Promise.all([
        events.ensureRecentMainnetEventsHydrated(env, store),
        candles.handleGetCandles(env, { tf: '1m', limit: 60 }),
        candles.handleGetCandles(env, { tf: '15m', limit: 120 }),
        assets.handleGetAssets(env),
      ])
    })().catch((err) => {
      console.error(
        JSON.stringify({
          message: 'scheduled_indexer_sync_failed',
          error: err instanceof Error ? err.message : String(err),
        }),
      )
    })
    ctx.waitUntil(job)
  },
} satisfies ExportedHandler<Env>

function buildContext(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  functionPath: string,
  params: Record<string, string> = {},
): EventContext<WorkerEnv, string, Record<string, unknown>> {
  return {
    request: request as unknown as Request<unknown, IncomingRequestCfProperties<unknown>>,
    env,
    params,
    functionPath,
    waitUntil: (promise: Promise<unknown>) => ctx.waitUntil(promise),
    passThroughOnException: () => ctx.passThroughOnException(),
    next: () => env.ASSETS.fetch(request),
    data: {},
  }
}
