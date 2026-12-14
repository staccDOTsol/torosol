// Strictly cumulative multi-rail funnel telemetry for torosol.fun (#1324).
// Persisted atomically in ToroIndexerDO SQLite (ZERO KV writes!).

import type { WorkerEnv } from './_shared'

export interface ToroFunnelState {
  schema: 'holosol.funnel.v1'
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
}

export type ToroFunnelBucket = 'x402' | 'wrap' | 'mcp' | 'a2a' | 'trial'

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
])

export function createEmptyToroFunnel(origin = 'https://torosol.fun'): ToroFunnelState {
  const now = new Date().toISOString()
  return {
    schema: 'holosol.funnel.v1',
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
  bucket: ToroFunnelBucket,
  metric: string,
  delta = 1,
): Promise<void> {
  const key = `${bucket}.${metric}`
  if (!ALLOWED_TORO_FUNNEL_KEYS.has(key)) return
  const safeDelta = Number.isFinite(delta) && delta > 0 ? Math.floor(delta) : 1

  if (env.TORO_INDEXER_DO) {
    try {
      const stub = env.TORO_INDEXER_DO.get(env.TORO_INDEXER_DO.idFromName('global-v2'))
      const res = await stub.fetch('https://toro-do/internal/funnel-inc', {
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
  const target = isolateFallbackFunnel[bucket] as Record<string, number>
  target[metric] = (Number(target[metric]) || 0) + safeDelta
  isolateFallbackFunnel.updatedAt = new Date().toISOString()
}

export async function getToroFunnelSnapshot(env: WorkerEnv, origin: string): Promise<ToroFunnelState> {
  const cleanOrigin = origin.replace(/\/$/, '')
  if (env.TORO_INDEXER_DO) {
    try {
      const stub = env.TORO_INDEXER_DO.get(env.TORO_INDEXER_DO.idFromName('global-v2'))
      const res = await stub.fetch('https://toro-do/internal/funnel-get', { method: 'GET' })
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
  return { ...isolateFallbackFunnel, site: cleanOrigin }
}
