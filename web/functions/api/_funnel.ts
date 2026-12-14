// Strictly cumulative multi-rail funnel telemetry for torosol.fun (#1324 + #1334).
// Persisted atomically in ToroIndexerDO SQLite (ZERO KV writes!).
// Internal worker/probe traffic routes strictly into `staccInternal` and never inflates external counters.

import type { WorkerEnv } from './_shared'

export interface ToroFunnelState {
  schema: 'holosol.funnel.v1'
  ok: true
  site: string
  storage: 'ToroIndexerDO'
  cumulative: true
  kvWrites: 0
  startedAt: string
  updatedAt: string
  x402: {
    challenged_402: number
    settled_200: number
  }
  wrap: {
    trade402: number
    tradePaid: number
    launch402: number
    launchPaid: number
  }
  mcp: {
    initializeCalls: number
    toolsListCalls: number
    toolsCallFree: number
    toolsCall402: number
    toolsCallPaid: number
  }
  a2a: {
    cardFetches: number
    sendMessageCalls: number
  }
  trial: {
    trialCallsServed: number
  }
  staccInternal: {
    total: number
    x402: number
    wrap: number
    mcp: number
    a2a: number
    trial: number
  }
}

export type ToroFunnelBucket = 'x402' | 'wrap' | 'mcp' | 'a2a' | 'trial' | 'staccInternal'

const INTERNAL_UA_RE =
  /stacc-fleet|adv-proto-verify|adv-ui-e2e|holosol-|surebets-x402|torosol-worker|torosol-funnel-verify|staccstake-/i

export function isStaccInternalRequest(request?: Request): boolean {
  if (!request) return false
  const caller = (request.headers.get('X-Holosol-Caller') || '').trim().toLowerCase()
  if (caller === 'stacc-fleet') return true
  const probe = (request.headers.get('X-Holosol-Probe') || '').trim()
  if (probe === '1' || probe.toLowerCase() === 'true') return true
  const ua = request.headers.get('User-Agent') || ''
  return INTERNAL_UA_RE.test(ua)
}

export const ALLOWED_TORO_FUNNEL_KEYS = new Set<string>([
  'x402.challenged_402',
  'x402.settled_200',
  'wrap.trade402',
  'wrap.tradePaid',
  'wrap.launch402',
  'wrap.launchPaid',
  'mcp.initializeCalls',
  'mcp.toolsListCalls',
  'mcp.toolsCallFree',
  'mcp.toolsCall402',
  'mcp.toolsCallPaid',
  'a2a.cardFetches',
  'a2a.sendMessageCalls',
  'trial.trialCallsServed',
  'staccInternal.total',
  'staccInternal.x402',
  'staccInternal.wrap',
  'staccInternal.mcp',
  'staccInternal.a2a',
  'staccInternal.trial',
])

export function createEmptyToroFunnel(origin = 'https://torosol.fun'): ToroFunnelState {
  const now = new Date().toISOString()
  return {
    schema: 'holosol.funnel.v1',
    ok: true,
    site: origin,
    storage: 'ToroIndexerDO',
    cumulative: true,
    kvWrites: 0,
    startedAt: now,
    updatedAt: now,
    x402: { challenged_402: 0, settled_200: 0 },
    wrap: { trade402: 0, tradePaid: 0, launch402: 0, launchPaid: 0 },
    mcp: {
      initializeCalls: 0,
      toolsListCalls: 0,
      toolsCallFree: 0,
      toolsCall402: 0,
      toolsCallPaid: 0,
    },
    a2a: { cardFetches: 0, sendMessageCalls: 0 },
    trial: { trialCallsServed: 0 },
    staccInternal: { total: 0, x402: 0, wrap: 0, mcp: 0, a2a: 0, trial: 0 },
  }
}

export function applyToroFunnelRows(
  rows: Array<{ k: string; v: number }>,
  origin: string,
  startedAt?: string,
  updatedAt?: string,
): ToroFunnelState {
  const state = createEmptyToroFunnel(origin)
  if (startedAt) state.startedAt = startedAt
  if (updatedAt) state.updatedAt = updatedAt
  for (const row of rows) {
    if (!ALLOWED_TORO_FUNNEL_KEYS.has(row.k)) continue
    const [bucket, metric] = row.k.split('.') as [ToroFunnelBucket, string]
    const target = state[bucket] as Record<string, number> | undefined
    if (target && Object.prototype.hasOwnProperty.call(target, metric)) {
      target[metric] = Math.max(0, Math.floor(Number(row.v) || 0))
    }
  }
  return state
}

let isolateFallbackFunnel: ToroFunnelState | null = null

export async function recordToroFunnelMetric(
  env: WorkerEnv,
  bucket: Exclude<ToroFunnelBucket, 'staccInternal'>,
  metric: string,
  request?: Request,
  delta = 1,
): Promise<void> {
  const internal = isStaccInternalRequest(request)
  const effectiveBucket: ToroFunnelBucket = internal ? 'staccInternal' : bucket
  const effectiveMetric = internal ? bucket : metric
  const key = `${effectiveBucket}.${effectiveMetric}`
  if (!ALLOWED_TORO_FUNNEL_KEYS.has(key)) return
  const safeDelta = Number.isFinite(delta) && delta > 0 ? Math.floor(delta) : 1

  if (env.TORO_INDEXER_DO) {
    try {
      const stub = env.TORO_INDEXER_DO.get(env.TORO_INDEXER_DO.idFromName('global-v2'))
      const res = await stub.fetch('https://toro-do/internal/funnel-inc-v2', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key, delta: safeDelta }),
      })
      if (res.ok) return
    } catch {
      // Fallback cleanly to local isolate counter in unit tests or transient DO hiccup
    }
  }

  if (!isolateFallbackFunnel) {
    isolateFallbackFunnel = createEmptyToroFunnel((env.PUBLIC_ORIGIN || 'https://torosol.fun').replace(/\/$/, ''))
  }
  const target = isolateFallbackFunnel[effectiveBucket] as Record<string, number>
  target[effectiveMetric] = (Number(target[effectiveMetric]) || 0) + safeDelta
  if (effectiveBucket === 'staccInternal' && effectiveMetric !== 'total') {
    isolateFallbackFunnel.staccInternal.total = (Number(isolateFallbackFunnel.staccInternal.total) || 0) + safeDelta
  }
  isolateFallbackFunnel.updatedAt = new Date().toISOString()
}

export async function getToroFunnelSnapshot(env: WorkerEnv, origin: string): Promise<ToroFunnelState> {
  const cleanOrigin = origin.replace(/\/$/, '')
  if (env.TORO_INDEXER_DO) {
    try {
      const stub = env.TORO_INDEXER_DO.get(env.TORO_INDEXER_DO.idFromName('global-v2'))
      const res = await stub.fetch('https://toro-do/internal/funnel-get-v2', { method: 'GET' })
      if (res.ok) {
        const data = (await res.json()) as {
          rows?: Array<{ k: string; v: number }>
          startedAt?: string
          updatedAt?: string
        }
        return applyToroFunnelRows(data.rows ?? [], cleanOrigin, data.startedAt, data.updatedAt)
      }
    } catch {
      // Fallback cleanly to local isolate counter
    }
  }
  if (!isolateFallbackFunnel) {
    isolateFallbackFunnel = createEmptyToroFunnel(cleanOrigin)
  }
  return { ...isolateFallbackFunnel, ok: true, site: cleanOrigin }
}
