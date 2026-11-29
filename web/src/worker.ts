import { jsonResponse, type WorkerEnv } from '../functions/api/_shared'
import * as fleet from '../functions/api/fleet'
import * as fleetIngest from '../functions/api/fleet-ingest'
import * as lpPools from '../functions/api/lp-pools'
import * as lpPositions from '../functions/api/lp-positions'
import * as prepareBurn from '../functions/api/prepare-burn'
import * as prepareLp from '../functions/api/prepare-lp'
import * as prepareMint from '../functions/api/prepare-mint'
import * as sendTx from '../functions/api/send-tx'
import * as state from '../functions/api/state'
import * as tx from '../functions/api/tx'
import * as walletBalance from '../functions/api/wallet-balance'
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
  '/api/prepare-burn': { POST: prepareBurn.onRequestPost, OPTIONS: prepareBurn.onRequestOptions },
  '/api/wallet-balance': { GET: walletBalance.onRequestGet },
  '/api/fleet': { GET: fleet.onRequestGet, OPTIONS: fleet.onRequestOptions },
  '/api/fleet-ingest': { POST: fleetIngest.onRequestPost, OPTIONS: fleetIngest.onRequestOptions },
  '/api/lp-pools': { GET: lpPools.onRequestGet, OPTIONS: lpPools.onRequestOptions },
  '/api/prepare-lp': { POST: prepareLp.onRequestPost, OPTIONS: prepareLp.onRequestOptions },
  '/api/lp-positions': { GET: lpPositions.onRequestGet, OPTIONS: lpPositions.onRequestOptions },
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url)
    const pathname =
      url.pathname.length > 1 && url.pathname.endsWith('/')
        ? url.pathname.slice(0, -1)
        : url.pathname

    if (pathname.startsWith('/api/')) {
      const route = API_ROUTES[pathname]
      if (!route) {
        return jsonResponse({ error: `Unknown API route: ${pathname}` }, 404)
      }

      if (request.method === 'OPTIONS') {
        if (route.OPTIONS) {
          return route.OPTIONS(buildContext(request, env, ctx, pathname))
        }
        return jsonResponse({}, 204)
      }

      const method = request.method === 'HEAD' ? 'GET' : request.method
      const handler =
        method === 'GET' ? route.GET : method === 'POST' ? route.POST : undefined

      if (!handler) {
        return jsonResponse({ error: `Method ${request.method} not allowed` }, 405)
      }

      const res = await handler(buildContext(request, env, ctx, pathname))
      if (request.method === 'HEAD') {
        return new Response(null, { status: res.status, headers: res.headers })
      }
      return res
    }

    return env.ASSETS.fetch(request)
  },
} satisfies ExportedHandler<Env>

function buildContext(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  functionPath: string,
): EventContext<WorkerEnv, string, Record<string, unknown>> {
  return {
    request: request as unknown as Request<unknown, IncomingRequestCfProperties<unknown>>,
    env,
    params: {},
    functionPath,
    waitUntil: (promise: Promise<unknown>) => ctx.waitUntil(promise),
    passThroughOnException: () => ctx.passThroughOnException(),
    next: () => env.ASSETS.fetch(request),
    data: {},
  }
}
