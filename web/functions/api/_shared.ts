import {
  PublicKey,
  StakeProgram,
  SystemProgram,
  SYSVAR_CLOCK_PUBKEY,
  SYSVAR_STAKE_HISTORY_PUBKEY,
  TransactionInstruction,
} from './_sol'

export interface WorkerEnv {
  RPC_URL?: string
  RPC_URL_FALLBACK?: string
  HELIUS_RPC_URL?: string
  SOLANA_RPC_URL?: string
  RPC_ENDPOINT?: string
  HELIUS_API_KEY?: string
  HELIUS_WEBHOOK_SECRET?: string
  HOLOSOL_RPC_URL?: string
  HOLOSOL_API_KEY?: string
  HOLOSOL_FLEET_TOKEN?: string
  WS_RPC_URL?: string
  HELIUS_WS_URL?: string
  SOLANA_WS_URL?: string
  FLEET_JSON_URL?: string
  FLEET_INGEST_TOKEN?: string
  TOROSOL_KV?: KVNamespace
  TORO_DB?: D1Database
  TOROSOL_MEDIA?: R2Bucket
  TORO_INDEXER_DO?: DurableObjectNamespace
  /** Private Atlas candles reader (service binding). Absent means charts are unavailable, never synthesized. */
  PUBLIC_ORIGIN?: string
}

export const PUBLIC_RPC_RACE_POOL = [
  'https://solana-rpc.publicnode.com',
  'https://solana.api.pocket.network',
] as const

// Helius and leorpc were both answering 429. holosol replaces Helius, so neither is in the JSON-RPC or WS pools.
// HELIUS_RPC_URL is still used for token metadata (_tokenMeta.ts) and, last, for old transactions (below).
const EXCLUDED_RPC_HOSTS = /(^|\.)(helius-rpc\.com|leorpc\.com)$/i
export function isExcludedRpcUrl(u: string): boolean {
  try {
    return EXCLUDED_RPC_HOSTS.test(new URL(u).hostname)
  } catch {
    return false
  }
}

export const LAST_RESORT_DEFAULT_RPC = 'https://api.mainnet-beta.solana.com'

export const PUBLIC_WS_FAILOVER_POOL = [
  'wss://solana-rpc.publicnode.com',
] as const

export const LAST_RESORT_DEFAULT_WS = 'wss://api.mainnet-beta.solana.com'

export const HOLOSOL_HEALTH_URL = 'https://rpc.holosol.xyz/health'
export const HOLOSOL_DEFAULT_HTTP_URL = 'https://rpc.holosol.xyz/'
export const HOLOSOL_CHI1_HEALTH_URL = 'https://chi1.holosol.xyz/health'
export const HOLOSOL_CHI1_HTTP_URL = 'https://chi1.holosol.xyz/'
export const HOLOSOL_EDGE_RPC_URL = 'https://holosol.xyz/rpc'
export const HOLOSOL_WS_TICKET_URL = 'https://rpc.holosol.xyz/x402/ws-ticket'
export const HOLOSOL_DEFAULT_WS_URL = 'wss://rpc.holosol.xyz/ws'
export const HOLOSOL_HEALTH_TTL_MS = 300_000
export const HOLOSOL_HEALTH_TIMEOUT_MS = 1_200
const HOLOSOL_HEALTH_EDGE_CACHE_KEY = 'https://torosol.fun/__internal_cache/holosol_health_v2'

export const DEFAULT_RPC = PUBLIC_RPC_RACE_POOL[0]
export const RPC_COOLDOWN_MS = 120_000
/** About a minute of slots. An endpoint further behind the pool tip is treated as unhealthy. */
export const RPC_MAX_SLOT_LAG = 150
export const RPC_HEDGE_STAGGER_MS = 1_500

interface EndpointCooldown {
  untilMs: number
  reason: string
  status?: number
  trippedAtMs: number
}

export interface HolosolStatus {
  healthUrl: string
  rpcUrl: string
  activeRpcUrl?: string
  wsUrl: string
  authConfigured: boolean
  leafHealthy: boolean
  leafSlot: number
  autoPromoted: boolean
  plane?: string
  mode: 'catching-up' | 'promoted-live' | 'promoted-auth' | 'x402-payment-required' | 'unreachable'
  checkedAt: string
}

const rpcCooldownMap = new Map<string, EndpointCooldown>()
const gpaCooldownMap = new Map<string, EndpointCooldown>()
const wsCooldownMap = new Map<string, EndpointCooldown>()

let holosolCache: { status: HolosolStatus; atMs: number } | null = null
let activeHolosolKeyIdx = 0

export function resetRpcCircuitBreakersForTest(): void {
  rpcCooldownMap.clear()
  gpaCooldownMap.clear()
  wsCooldownMap.clear()
  holosolCache = null
  activeHolosolKeyIdx = 0
}

export function getHolosolApiKeys(env: WorkerEnv): string[] {
  const raw = String(env.HOLOSOL_FLEET_TOKEN || env.HOLOSOL_API_KEY || '')
  if (!raw.trim()) return []
  return Array.from(
    new Set(
      raw
        .split(/[\s,]+/)
        .map((k) => k.trim())
        .filter(Boolean),
    ),
  )
}

function getOrderedHolosolKeys(env: WorkerEnv): Array<{ idx: number; key: string }> {
  const keys = getHolosolApiKeys(env)
  if (keys.length === 0) return []
  const start = activeHolosolKeyIdx % keys.length
  const ordered: Array<{ idx: number; key: string }> = []
  for (let i = 0; i < keys.length; i += 1) {
    const idx = (start + i) % keys.length
    ordered.push({ idx, key: keys[idx]! })
  }
  return ordered
}

export function resolveHolosolCandidateUrls(env: WorkerEnv): {
  httpUrl: string
  wsUrl: string
  wsTicketUrl: string
  hasAuth: boolean
} {
  const customHttp = (env.HOLOSOL_RPC_URL || '').trim()
  const apiKey = getHolosolApiKeys(env)[0] || ''
  const httpUrl = customHttp || HOLOSOL_DEFAULT_HTTP_URL
  const wsUrl = customHttp
    ? customHttp.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:')
    : HOLOSOL_DEFAULT_WS_URL
  let wsTicketUrl = HOLOSOL_WS_TICKET_URL
  if (customHttp) {
    try {
      const u = new URL(customHttp)
      wsTicketUrl = `${u.protocol}//${u.host}/x402/ws-ticket`
    } catch {}
  }
  return {
    httpUrl,
    wsUrl,
    wsTicketUrl,
    hasAuth: Boolean(apiKey),
  }
}

export function isHolosolEndpoint(url: string, env: WorkerEnv): boolean {
  const customHttp = (env.HOLOSOL_RPC_URL || '').trim()
  if (customHttp && url === customHttp) return true
  try {
    const u = new URL(url)
    return (
      u.hostname === 'rpc.holosol.xyz' ||
      u.hostname === 'chi1.holosol.xyz' ||
      u.hostname === 'lt1.holosol.xyz' ||
      (u.hostname === 'holosol.xyz' && u.pathname.startsWith('/rpc'))
    )
  } catch {
    return false
  }
}

export function buildRpcRequestHeaders(
  env: WorkerEnv,
  url: string,
  overrideBearer?: string,
): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (isHolosolEndpoint(url, env)) {
    const token = (overrideBearer ?? getOrderedHolosolKeys(env)[0]?.key ?? '').trim()
    if (token) {
      headers['Authorization'] = `Bearer ${token}`
      headers['X-Holosol-Fleet-Token'] = token
    }
    headers['X-Holosol-App'] = 'torosol.fun'
    headers['User-Agent'] = 'torosol-worker/2.3 (stacc-fleet)'
  }
  return headers
}

async function raceHolosolTokenWave(
  env: WorkerEnv,
  url: string,
  entries: Array<{ idx: number; key: string }>,
  body: string,
  parentSignal: AbortSignal,
): Promise<{ okRes?: Response; last402?: Response }> {
  const controllers = entries.map(() => new AbortController())
  const onParentAbort = () => {
    for (const c of controllers) {
      try {
        c.abort()
      } catch {}
    }
  }
  if (parentSignal.aborted) {
    onParentAbort()
  } else {
    parentSignal.addEventListener('abort', onParentAbort, { once: true })
  }
  try {
    return await new Promise<{ okRes?: Response; last402?: Response }>((resolve, reject) => {
      let settled = false
      let remaining = entries.length
      let last402: Response | undefined
      let firstErr: unknown

      entries.forEach((entry, idx) => {
        fetch(url, {
          method: 'POST',
          headers: buildRpcRequestHeaders(env, url, entry.key),
          body,
          signal: controllers[idx]!.signal,
        }).then(
          (res) => {
            if (settled) {
              try {
                void res.body?.cancel()
              } catch {}
              return
            }
            if (res.status !== 402) {
              settled = true
              if (res.ok) activeHolosolKeyIdx = entry.idx
              controllers.forEach((c, j) => {
                if (j !== idx) {
                  try {
                    c.abort()
                  } catch {}
                }
              })
              resolve({ okRes: res })
              return
            }
            if (last402) {
              try {
                void last402.body?.cancel()
              } catch {}
            }
            last402 = res
            remaining -= 1
            if (remaining === 0) {
              settled = true
              resolve({ last402 })
            }
          },
          (err) => {
            if (settled) return
            if (!firstErr) firstErr = err
            remaining -= 1
            if (remaining === 0) {
              settled = true
              if (last402) resolve({ last402 })
              else reject(firstErr)
            }
          },
        )
      })
    })
  } finally {
    parentSignal.removeEventListener('abort', onParentAbort)
  }
}

async function fetchRpcWithHolosolReplicaRetry(
  env: WorkerEnv,
  url: string,
  body: string,
  signal: AbortSignal,
): Promise<Response> {
  if (!isHolosolEndpoint(url, env)) {
    return await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      signal,
    })
  }
  const ordered = getOrderedHolosolKeys(env)
  if (ordered.length <= 1) {
    return await fetch(url, {
      method: 'POST',
      headers: buildRpcRequestHeaders(env, url, ordered[0]?.key),
      body,
      signal,
    })
  }
  const isSendTx = body.includes('"sendTransaction"')
  // Fast path: try pinned replica token first (1 request, 1 credit)
  const first = ordered[0]!
  const firstRes = await fetch(url, {
    method: 'POST',
    headers: buildRpcRequestHeaders(env, url, first.key),
    body,
    signal,
  })
  if (firstRes.status !== 402) {
    if (firstRes.ok) activeHolosolKeyIdx = first.idx
    return firstRes
  }
  try {
    await firstRes.body?.cancel()
  } catch {}

  if (isSendTx) {
    // Sequential 402-only retry for sendTransaction (HTTP 402 rejects before execution, zero double-send risk)
    let lastRes: Response = firstRes
    for (let round = 0; round < 3; round += 1) {
      for (const entry of ordered) {
        const res = await fetch(url, {
          method: 'POST',
          headers: buildRpcRequestHeaders(env, url, entry.key),
          body,
          signal,
        })
        if (res.status !== 402) {
          if (res.ok) activeHolosolKeyIdx = entry.idx
          return res
        }
        try {
          await res.body?.cancel()
        } catch {}
        lastRes = res
      }
    }
    return lastRes
  }

  // Single bounded multi-token wave on 402 (avoids 4x-12x subrequest amplification!)
  const out = await raceHolosolTokenWave(env, url, [...ordered].reverse(), body, signal)
  if (out.okRes) return out.okRes
  return out.last402 ?? firstRes
}

export function isHolosolActivePrimary(env: WorkerEnv, now = Date.now()): boolean {
  if (!holosolCache?.status.autoPromoted) return false
  const cand = resolveHolosolCandidateUrls(env)
  return !isRpcTripped(cand.httpUrl, now)
}

export function getCachedHolosolStatus(env: WorkerEnv): HolosolStatus {
  if (holosolCache) return holosolCache.status
  const cand = resolveHolosolCandidateUrls(env)
  return {
    healthUrl: HOLOSOL_HEALTH_URL,
    rpcUrl: redactRpcUrl(cand.httpUrl),
    wsUrl: redactRpcUrl(cand.wsUrl),
    authConfigured: cand.hasAuth,
    leafHealthy: false,
    leafSlot: 0,
    autoPromoted: false,
    mode: 'catching-up',
    checkedAt: new Date(0).toISOString(),
  }
}

/** Highest slot the public pool reports right now, or 0 when none answers in time. */
async function publicTipSlot(timeoutMs: number): Promise<number> {
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getSlot', params: [] })
  const slots = await Promise.all(
    PUBLIC_RPC_RACE_POOL.map(async (url) => {
      try {
        const r = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body,
          signal: AbortSignal.timeout(timeoutMs),
        })
        if (!r.ok) return 0
        const j = (await r.json()) as { result?: unknown }
        return typeof j.result === 'number' && j.result > 0 ? j.result : 0
      } catch {
        return 0
      }
    }),
  )
  return Math.max(0, ...slots)
}

/** True when `slot` trails the public tip by more than RPC_MAX_SLOT_LAG. Unknown tip never blocks. */
function trailsPublicTip(slot: number, tip: number): boolean {
  return tip > 0 && slot > 0 && tip - slot > RPC_MAX_SLOT_LAG
}

export async function refreshHolosolHealth(env: WorkerEnv, force = false): Promise<HolosolStatus> {
  const now = Date.now()
  if (!force && holosolCache && now - holosolCache.atMs < HOLOSOL_HEALTH_TTL_MS) {
    return holosolCache.status
  }
  const cacheStorage = (globalThis as unknown as { caches?: { default?: Cache } }).caches?.default
  if (!force && cacheStorage) {
    try {
      const hit = await cacheStorage.match(new Request(HOLOSOL_HEALTH_EDGE_CACHE_KEY, { method: 'GET' }))
      if (hit) {
        const parsed = (await hit.json()) as { status?: HolosolStatus; atMs?: number }
        if (parsed?.status && typeof parsed.atMs === 'number' && now - parsed.atMs < HOLOSOL_HEALTH_TTL_MS) {
          holosolCache = { status: parsed.status, atMs: parsed.atMs }
          return parsed.status
        }
      }
    } catch {}
  }
  const persistHealthEdge = (st: HolosolStatus) => {
    const atMs = Date.now()
    holosolCache = { status: st, atMs }
    if (cacheStorage) {
      void cacheStorage
        .put(
          new Request(HOLOSOL_HEALTH_EDGE_CACHE_KEY, { method: 'GET' }),
          new Response(JSON.stringify({ status: st, atMs }), {
            headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=300' },
          }),
        )
        .catch(() => {})
    }
    return st
  }
  // Never store/share a pending network Promise across Cloudflare Worker requests: if a probe
  // outlives the request that created it, awaiting it from another request throws
  // "This promise was created by a request that has since ended". Cache resolved values only.
  const cand = resolveHolosolCandidateUrls(env)
  const checkedAt = new Date().toISOString()
  try {
    const res = await fetch(HOLOSOL_HEALTH_URL, {
      method: 'GET',
      headers: { Accept: 'application/json', 'User-Agent': 'torosol-worker/2.3 (stacc-fleet)' },
      signal: AbortSignal.timeout(HOLOSOL_HEALTH_TIMEOUT_MS),
    })
      if (!res.ok) {
        const st: HolosolStatus = {
          healthUrl: HOLOSOL_HEALTH_URL,
          rpcUrl: redactRpcUrl(cand.httpUrl),
          wsUrl: redactRpcUrl(cand.wsUrl),
          authConfigured: cand.hasAuth,
          leafHealthy: false,
          leafSlot: 0,
          autoPromoted: false,
          mode: 'unreachable',
          checkedAt,
        }
        return persistHealthEdge(st)
      }
      const data = (await res.json()) as {
        leaves?: Array<{ healthy?: boolean; slot?: number; rttMs?: number }>
      }
      const leaves = Array.isArray(data?.leaves) ? data.leaves : []
      const leafHealthy = leaves.some((l) => Boolean(l?.healthy) && Number(l?.slot || 0) > 0)
      const leafSlot = leaves.reduce((mx, l) => Math.max(mx, Number(l?.slot || 0) || 0), 0)

      let autoPromoted = false
      let plane: string | undefined = undefined
      let mode: HolosolStatus['mode'] = 'catching-up'

      if (leafHealthy && leafSlot > 0) {
        // Always verify HTTP 200 on getSlot (using Authorization: Bearer <HOLOSOL_API_KEY> when configured) before promoting
        try {
          const probe = await fetchRpcWithHolosolReplicaRetry(
            env,
            cand.httpUrl,
            JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getSlot', params: [] }),
            AbortSignal.timeout(HOLOSOL_HEALTH_TIMEOUT_MS),
          )
          const hdrPlane = probe.headers.get('X-Holosol-Plane') || probe.headers.get('x-holosol-plane')
          if (hdrPlane) plane = hdrPlane
          if (probe.status === 200) {
            const pj = (await probe.json()) as { result?: number; error?: unknown }
            if (!pj.error && typeof pj.result === 'number' && pj.result > 0) {
              const tip = await publicTipSlot(HOLOSOL_HEALTH_TIMEOUT_MS)
              if (trailsPublicTip(pj.result, tip)) {
                // Answers, but minutes behind the chain: keep it out of first place until it catches up.
                mode = 'catching-up'
                tripRpcEndpoint(cand.httpUrl, `behind by ${tip - pj.result} slots`)
              } else {
                autoPromoted = true
                mode = cand.hasAuth ? 'promoted-auth' : 'promoted-live'
                rpcCooldownMap.delete(cand.httpUrl)
              }
            } else {
              mode = 'unreachable'
            }
          } else if (probe.status === 402) {
            mode = 'x402-payment-required'
            tripRpcEndpoint(cand.httpUrl, 'HTTP 402', 402)
          } else {
            mode = 'unreachable'
            if (isTripWorthyHttpStatus(probe.status)) {
              tripRpcEndpoint(cand.httpUrl, `HTTP ${probe.status}`, probe.status)
            }
          }
        } catch {
          mode = 'unreachable'
        }
      }

      const st: HolosolStatus = {
        healthUrl: HOLOSOL_HEALTH_URL,
        rpcUrl: redactRpcUrl(cand.httpUrl),
        activeRpcUrl: cand.httpUrl,
        wsUrl: redactRpcUrl(cand.wsUrl),
        authConfigured: cand.hasAuth,
        leafHealthy,
        leafSlot,
        autoPromoted,
        ...(plane ? { plane } : {}),
        mode,
        checkedAt,
      }
      return persistHealthEdge(st)
    } catch {
      // Primary rpc.holosol.xyz unreachable/timed out: automatically fail over to sovereign chi1.holosol.xyz when fleet auth is configured
      if (cand.hasAuth) {
        try {
          const chiRes = await fetch(HOLOSOL_CHI1_HEALTH_URL, {
            method: 'GET',
            headers: { Accept: 'application/json', 'User-Agent': 'torosol-worker/2.3 (stacc-fleet)' },
            signal: AbortSignal.timeout(HOLOSOL_HEALTH_TIMEOUT_MS),
          })
          if (chiRes.ok) {
            const chiData = (await chiRes.json()) as {
              leaves?: Array<{ healthy?: boolean; slot?: number }>
            }
            const chiLeaves = Array.isArray(chiData?.leaves) ? chiData.leaves : []
            const chiHealthy = chiLeaves.some((l) => Boolean(l?.healthy) && Number(l?.slot || 0) > 0)
            const chiSlot = chiLeaves.reduce((mx, l) => Math.max(mx, Number(l?.slot || 0) || 0), 0)
            if (chiHealthy && chiSlot > 0) {
              const probe = await fetchRpcWithHolosolReplicaRetry(
                env,
                HOLOSOL_CHI1_HTTP_URL,
                JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getSlot', params: [] }),
                AbortSignal.timeout(HOLOSOL_HEALTH_TIMEOUT_MS),
              )
              if (probe.status === 200) {
                const pj = (await probe.json()) as { result?: number; error?: unknown }
                const tip =
                  !pj.error && typeof pj.result === 'number' && pj.result > 0
                    ? await publicTipSlot(HOLOSOL_HEALTH_TIMEOUT_MS)
                    : 0
                if (typeof pj.result === 'number' && trailsPublicTip(pj.result, tip)) {
                  tripRpcEndpoint(HOLOSOL_CHI1_HTTP_URL, `behind by ${tip - pj.result} slots`)
                } else if (!pj.error && typeof pj.result === 'number' && pj.result > 0) {
                  rpcCooldownMap.delete(HOLOSOL_CHI1_HTTP_URL)
                  const st: HolosolStatus = {
                    healthUrl: HOLOSOL_CHI1_HEALTH_URL,
                    rpcUrl: redactRpcUrl(HOLOSOL_CHI1_HTTP_URL),
                    activeRpcUrl: HOLOSOL_CHI1_HTTP_URL,
                    wsUrl: redactRpcUrl(cand.wsUrl),
                    authConfigured: true,
                    leafHealthy: true,
                    leafSlot: pj.result,
                    autoPromoted: true,
                    plane: 'chi1-failover',
                    mode: 'promoted-auth',
                    checkedAt,
                  }
                  return persistHealthEdge(st)
                }
              }
            }
          }
        } catch {}
      }
      const st: HolosolStatus = {
        healthUrl: HOLOSOL_HEALTH_URL,
        rpcUrl: redactRpcUrl(cand.httpUrl),
        wsUrl: redactRpcUrl(cand.wsUrl),
        authConfigured: cand.hasAuth,
        leafHealthy: false,
        leafSlot: 0,
        autoPromoted: false,
        mode: 'unreachable',
        checkedAt,
      }
      return persistHealthEdge(st)
    }
}

export async function ensureHolosolInitialized(env: WorkerEnv): Promise<void> {
  // Holosol (fleet-token authenticated) is promoted to primary only when a credential is configured;
  // Helius RPC_URL + public pool remain the automatic failover behind it.
  if (!env.HOLOSOL_RPC_URL && !env.HOLOSOL_API_KEY && !env.HOLOSOL_FLEET_TOKEN) return
  const now = Date.now()
  if (holosolCache && now - holosolCache.atMs < HOLOSOL_HEALTH_TTL_MS) return
  const apiKey = (env.HOLOSOL_FLEET_TOKEN || env.HOLOSOL_API_KEY || '').trim()
  if (apiKey || env.HOLOSOL_RPC_URL) {
    try {
      await refreshHolosolHealth(env, false)
    } catch {}
  }
}

export function maybeTriggerHolosolHealthRefresh(_env: WorkerEnv): void {
  // Intentionally no-op: unawaited background fetch() calls in Cloudflare Workers are cancelled
  // on request end and must never create cross-request promises. Refreshes happen synchronously
  // (bounded by HOLOSOL_HEALTH_TIMEOUT_MS) in ensureHolosolInitialized / probeRpcHealth.
}

export async function fetchHolosolWsTicketUrl(env: WorkerEnv): Promise<string | null> {
  const ordered = getOrderedHolosolKeys(env)
  if (ordered.length === 0) return null
  const cand = resolveHolosolCandidateUrls(env)
  if (isWsTripped(cand.wsUrl)) return null
  await ensureHolosolInitialized(env)
  if (!holosolCache?.status.autoPromoted) return null
  // Fleet token authenticates directly on wss://rpc.holosol.xyz/ws via Authorization: Bearer
  // (no /x402/ws-ticket call, avoiding 402 ticket noise on holo-gw).
  const fleetToken = (env.HOLOSOL_FLEET_TOKEN || '').trim()
  if (fleetToken) {
    return cand.wsUrl
  }
  try {
    const ticketSignal = AbortSignal.timeout(3_500)
    let res = await fetchRpcWithHolosolReplicaRetry(env, cand.wsTicketUrl, '{}', ticketSignal)
    const lastStatus = res.status
    if (res.ok) {
      const json = (await res.json()) as { ticket?: string; wsUrl?: string; url?: string }
      if (typeof json?.ticket === 'string' && json.ticket.length > 0) {
        const sep = cand.wsUrl.includes('?') ? '&' : '?'
        return `${cand.wsUrl}${sep}ticket=${encodeURIComponent(json.ticket)}`
      }
      const direct = typeof json?.wsUrl === 'string' ? json.wsUrl : typeof json?.url === 'string' ? json.url : ''
      if (direct.startsWith('ws://') || direct.startsWith('wss://')) {
        return direct
      }
      return null
    }
    if (isTripWorthyHttpStatus(lastStatus)) {
      tripWsEndpoint(cand.wsUrl, `WS ticket HTTP ${lastStatus}`, lastStatus)
    }
    return null
  } catch (e: any) {
    tripWsEndpoint(cand.wsUrl, e?.message || 'WS ticket fetch failed')
    return null
  }
}

export function redactRpcUrl(raw: string): string {
  try {
    const u = new URL(raw)
    const path = u.pathname && u.pathname !== '/' ? u.pathname : ''
    return `${u.protocol}//${u.host}${path}`
  } catch {
    return 'custom-rpc'
  }
}

export function isRpcTripped(url: string, now = Date.now()): boolean {
  const rec = rpcCooldownMap.get(url)
  if (!rec) return false
  if (rec.untilMs <= now) {
    rpcCooldownMap.delete(url)
    return false
  }
  return true
}

export function tripRpcEndpoint(url: string, reason: string, status?: number, now = Date.now()): void {
  rpcCooldownMap.set(url, {
    untilMs: now + RPC_COOLDOWN_MS,
    reason,
    status,
    trippedAtMs: now,
  })
  if (holosolCache && url.includes('rpc.holosol.xyz')) {
    holosolCache = {
      status: {
        ...holosolCache.status,
        autoPromoted: false,
        mode: status === 402 ? 'x402-payment-required' : 'unreachable',
      },
      atMs: now,
    }
  }
}

export function getRpcCooldownRemainingMs(url: string, now = Date.now()): number {
  const rec = rpcCooldownMap.get(url)
  if (!rec) return 0
  if (rec.untilMs <= now) {
    rpcCooldownMap.delete(url)
    return 0
  }
  return rec.untilMs - now
}

export function isGpaTripped(url: string, now = Date.now()): boolean {
  const rec = gpaCooldownMap.get(url)
  if (!rec) return false
  if (rec.untilMs <= now) {
    gpaCooldownMap.delete(url)
    return false
  }
  return true
}

export function tripGpaEndpoint(url: string, reason: string, status?: number, now = Date.now()): void {
  gpaCooldownMap.set(url, {
    untilMs: now + RPC_COOLDOWN_MS,
    reason,
    status,
    trippedAtMs: now,
  })
}

export function resolveHealthyGpaEndpoints(env: WorkerEnv, now = Date.now()): string[] {
  const all = resolveRpcEndpoints(env)
  return all.filter((u) => !isRpcTripped(u, now) && !isGpaTripped(u, now))
}

export function isWsTripped(url: string, now = Date.now()): boolean {
  const rec = wsCooldownMap.get(url)
  if (!rec) return false
  if (rec.untilMs <= now) {
    wsCooldownMap.delete(url)
    return false
  }
  return true
}

export function tripWsEndpoint(url: string, reason: string, status?: number, now = Date.now()): void {
  wsCooldownMap.set(url, {
    untilMs: now + RPC_COOLDOWN_MS,
    reason,
    status,
    trippedAtMs: now,
  })
}

function isTripWorthyHttpStatus(status: number): boolean {
  return status === 401 || status === 402 || status === 403 || status === 429 || status >= 500
}

function isTripWorthyJsonRpcError(err: { code?: number; message?: string } | undefined | null): boolean {
  if (!err) return false
  const code = Number(err.code)
  if (code === -32429 || code === -32005 || code === -32016 || code === 401 || code === 402 || code === 403 || code === 429) {
    return true
  }
  const msg = String(err.message || '')
  return /rate.?limit|too many requests|\b429\b|\b403\b|\b402\b|\b401\b|payment required|forbidden|unauthorized|api.?key|credit|quota|access denied|monthly limit|exceeded|usage limit/i.test(
    msg,
  )
}

function isMethodFailoverJsonRpcError(
  method: string,
  err: { code?: number; message?: string } | undefined | null,
): boolean {
  if (!err) return false
  if (isTripWorthyJsonRpcError(err)) return true
  const msg = String(err.message || '')
  const code = Number(err.code)
  if (code === -32603 || code === -32004 || code === -32005 || code === -32007 || code === -32009 || code === -32010) {
    return true
  }
  if (
    method === 'getProgramAccounts' &&
    (code === -32601 ||
      code === -32602 ||
      /excluded from account secondary indexes|deprioritized|scan aborted|disabled|not available|not allowed|too large|method not found|limit exceeded|timed? ?out/i.test(
        msg,
      ))
  ) {
    return true
  }
  if (
    /node is behind|slot was skipped|block not available|internal(?:\s+json-?rpc)?\s+error|server error|bad gateway|service unavailable|temporarily unavailable|try again|timed? ?out|gateway/i.test(
      msg,
    )
  ) {
    return true
  }
  return false
}

export function resolvePrimaryRpcEndpoints(env: WorkerEnv, now = Date.now()): string[] {
  const holosol = resolveHolosolCandidateUrls(env)
  const activeHolosolUrl = holosolCache?.status.activeRpcUrl || holosol.httpUrl
  const holosolPromoted = Boolean(holosolCache?.status.autoPromoted) && !isRpcTripped(activeHolosolUrl, now)
  const hasHolosolAuth = getHolosolApiKeys(env).length > 0
  const holosolRejected402 = holosolCache?.status.mode === 'x402-payment-required'
  // A fleet leaf that is still catching up serves state minutes old, so it is not asked first.
  const holosolCatchingUp = holosolCache?.status.mode === 'catching-up'
  const fleetFallbacks =
    hasHolosolAuth && !holosolRejected402 && !holosolCatchingUp
      ? [HOLOSOL_CHI1_HTTP_URL, HOLOSOL_EDGE_RPC_URL].filter((u) => !isRpcTripped(u, now))
      : []
  const raw = [
    ...(holosolPromoted ? [activeHolosolUrl] : []),
    ...fleetFallbacks,
    env.RPC_URL,
    env.SOLANA_RPC_URL,
    env.RPC_ENDPOINT,
    env.RPC_URL_FALLBACK,
    ...PUBLIC_RPC_RACE_POOL,
  ]
    .map((u) => (typeof u === 'string' ? u.trim() : ''))
    .filter(Boolean)
    .filter((u) => !isExcludedRpcUrl(u))
  return Array.from(new Set(raw))
}

/**
 * Public nodes drop transactions after about a day, and api.mainnet-beta refuses Workers with 403. So Helius is still
 * asked for old transactions, last and for history only. Without it, older trades are lost from the chart.
 */
export function historyFallbackEndpoints(env: WorkerEnv): string[] {
  const url = (env.HELIUS_RPC_URL || '').trim()
  return url.startsWith('https://') ? [url] : []
}

export function resolveRpcEndpoints(env: WorkerEnv): string[] {
  const raw = [
    ...resolvePrimaryRpcEndpoints(env),
    LAST_RESORT_DEFAULT_RPC,
  ]
    .map((u) => (typeof u === 'string' ? u.trim() : ''))
    .filter(Boolean)
  return Array.from(new Set(raw))
}

export function resolveHealthyRpcEndpoints(env: WorkerEnv, now = Date.now()): string[] {
  const all = resolveRpcEndpoints(env)
  const healthy = all.filter((u) => !isRpcTripped(u, now))
  return healthy.length > 0 ? healthy : all
}

function httpToWsUrl(url: string): string {
  return url.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:')
}

export function resolveWsEndpoints(env: WorkerEnv, now = Date.now()): string[] {
  const holosol = resolveHolosolCandidateUrls(env)
  const holosolPromoted = Boolean(holosolCache?.status.autoPromoted) && !holosol.hasAuth && !isWsTripped(holosol.wsUrl, now)
  const customHttpCandidates = [env.RPC_URL, env.SOLANA_RPC_URL, env.RPC_ENDPOINT]
    .map((u) => (typeof u === 'string' ? u.trim() : ''))
    .filter(Boolean)
    .map(httpToWsUrl)
  const raw = [
    ...(holosolPromoted ? [holosol.wsUrl] : []),
    ...PUBLIC_WS_FAILOVER_POOL,
    env.WS_RPC_URL,
    env.SOLANA_WS_URL,
    ...customHttpCandidates,
    LAST_RESORT_DEFAULT_WS,
  ]
    .map((u) => (typeof u === 'string' ? u.trim() : ''))
    .filter(Boolean)
    .filter((u) => !isExcludedRpcUrl(u))
  const unique = Array.from(new Set(raw))
  const healthy = unique.filter((u) => !isWsTripped(u, now))
  const tripped = unique.filter((u) => isWsTripped(u, now))
  return [...healthy, ...tripped]
}

export function resolveWsEndpoint(env: WorkerEnv): string {
  return resolveWsEndpoints(env)[0] || PUBLIC_WS_FAILOVER_POOL[0]
}

export const ADDR = {
  TORO_MINT: 'Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt',
  STAKE_POOL: '3X1zrKG6mkWPrbKNuBckNEwUKeQkEB3FEcbSAUdzzAfp',
  STAKE_POOL_PROGRAM: 'SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY',
  WITHDRAW_AUTH: 'yGRadR1WvSvozEPdJ318qvABDZ4nY1aAg1eovx6ia8k',
  RESERVE_STAKE: 'FewUSFpSCUorumAgnUjTTSG1zaQXTnKwNQjFo2fSRhuS',
  VALIDATOR_LIST: '9mzC5oFsYvDehZzJHVc39kZeGTekLXRrhP54R2UUUq5k',
  HOLOSOL_VOTE: 'MJnfCZPZFDjKVMDSiNAug4gdeURDM1CpJQtFyL23NL9',
  ORCA_SOL_POOL: '3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up',
  ORCA_USDC_POOL: '559rsvoXtSiwdXZJX6rYhvanz7frfrCb7V1HHSfEXAd3',
  ORCA_TIER0_POOL: 'ENoKoKnK5rooSn7Xu4vqdaJF2q3DxT3AfawLsFRfBy8A',
  ORCA_TIER0_CONFIG: '7f194XfjynGkn3ayWmfzBqBssBFyUep31We6GtXfFVC',
  ORCA_TIER2_POOL: '6hJBEo9zAQTa9pxJXQrpaH9qPjgWWmT4ZrJwTduq1rEi',
  ORCA_TIER2_CONFIG: '5gBdTqeTTZQ6TfjZPbugptaJay5sWgy5d6ywNs8da775',
  ORCA_TIER4_POOL: '8zudQbYNr1vbVVcGNxTNUQFiH9rRTMXvJWeVVC8gJib1',
  ORCA_TIER4_CONFIG: 'BwfsBwGmTXWng9kwf4bvWVuKRjcwyHtEWtKrmvhPzTo',
  ORCA_TIER4B_POOL: '4nvwGThsRNmWLE1sREmse7tKcK94HVHXHhecVmsnoLXu',
  ORCA_TIER4B_CONFIG: 'ECvVf6PcyYfUeHFE2n64FPu83jnTRVycFjJPBPV1WMA',
  ORCA_TIER3B_POOL: 'Acke3PCDWN34D9KEVps4dQ6LggW69Jj5ibsd3G9JbXQM',
  ORCA_TIER3B_CONFIG: 'qbRvfJSSnf7e1rdvb2RorSsVE3cWMtn37c6YNCnDkoh',
  ORCA_TIER4C_POOL: 'G4Az8rND3pNy4tC3JaZdn57ZvhUEFZQ9oxwqzMHsyX6u',
  ORCA_TIER4C_CONFIG: '2L7Z3AcrZTXCQnHj4yAuDbgDrYsuHYz1diM5usq17PXS',
  ORCA_BRIDGE_BUCKINGHAM_POOL: 'FvxCdprwg4X3NwDJdFs9uUUVnLgFoiFPjnBWcbUpxz8X',
  ORCA_BRIDGE_LIQENG_POOL: 'FtPsvqKxcgsdJcvVFTSafuZZVD2hVRLA26gTrX5SmsE2',
  ORCA_BRIDGE_TOKEN_POOL: '5YDXHw9FJwjMK1hp9q7bCMYmMbFF9n4P1PXhwApHv6Lb',
  ORCA_DROPIN_HYPE_POOL: 'FrBUDUUWnPE1RBq57SifgxqGnN1rNpBDu2zQsaBvMKYg',
  ORCA_DROPIN_WETH_POOL: '2oCcTmhR1a3XvtNaNoMk8QJXwyzoNfpZSnks8viKQfG9',
  ORCA_DROPIN_JUP_POOL: '8oTGbivm4YitjtUBPip8z6DX68JCtBGigy5xLnA8Rq3C',
  ORCA_DROPIN_BONK_POOL: 'CoLKiDQNvdVLELYSW4Cyt4L62TzWZVTGqK1VUuwP2Ykn',
  ORCA_DROPIN_CARDS_POOL: 'GHqif3iYrrCospeATqUWsS76J8xVQMbh2SU4Fk8cWCz1',
  ORCA_DROPIN_WBTC_POOL: '53djc522xmmR26GeKKcEgbXc5W54x1xrzCWFaNDEpbKb',
  ORCA_DROPIN_GRIFFAIN_POOL: 'CPzqRFWEodgJB7e4bAFB1E8gJnqyCVi4r9D1AaJjXSLP',
  ORCA_DROPIN_PENGU_POOL: 'MSV26Hm4BWYJKS5xU2XuA17cqkn9ozNyxPpADMae3mr',
  ORCA_DROPIN_MET_POOL: '8mQ1Akx3M3z1Yz68P4ExkJG8gTH8xeUhdQ7EN2XWGizT',
  ORCA_DROPIN_RAY_POOL: 'D7a9FVL9Ay9mypvpMoEdtKkGwwU4LF4SpG565JZ4dYm9',
  ORCA_DROPIN_TRUMP_POOL: '5eCxuxh6XWBZAJYCRJWJi8HtDuFtz7QPdzUShu3L7PUM',
  ORCA_DROPIN_KMNO_POOL: 'A3uCSM18ZusjGoUUbFeLr4nXhAJiXEAmDn1t3Fu6yTEc',
  ORCA_DROPIN_ORCA_POOL: 'Eh3GfrRZVgMmPs1iGsEAw3PrqzCL6Uqc3SdamDECpBBc',
  ORCA_DROPIN_WIF_POOL: '23HYbmfneiC9GNaYmxPksKhoGD9GVnwGoJaLXLF9Jmgv',
  ORCA_DROPIN_CBBTC_POOL: 'FhiZUz7AaQc6mfMe2Y1j5EKS63AdpzM947ZcpiSFMxDG',
  ORCA_DROPIN_JLP_POOL: 'BgAUpiWwxynjh2hDoyt9Spv2qtNxhcje6HYNyUietTRA',
  ORCA_DROPIN_JUPSOL_POOL: '4Gg5NEF7LuZvW6Kxv8SVRjq5NnDdxKP8MThezMs4k3Z8',
  ORCA_DROPIN_FARTCOIN_POOL: '3VXNcpJqDFhZXFi7iiGvdgcuK2ZzDCAA9ZSrf59raEzA',
  ORCA_DROPIN_MEW_POOL: '3YYVUUWfQM5HstpN6rZhDp1Fcj5wpqEMt99YuFdSJoKp',
  ORCA_DROPIN_PYTH_POOL: 'G5cFDZQP3cZ3TBAvnxNF2SnAzGDf91u2xktMCB7QBBQr',
  ORCA_DROPIN_ACT_POOL: 'CMGpB5amTRcC85b5KoWfLF7nYnBLFCoAnyjUaUBTfLem',
  ORCA_DROPIN_USELESS_POOL: 'GBfxpy6Hxd85um3NRrDcUH18abWKitTuJ4LyZNLhddQh',
  ORCA_DROPIN_HSOL_POOL: 'ArDJX6mtywep7Ca6E2PYGeLWtrJSRenf8cDbbFvB31Vx',
  ORCA_DROPIN_BOME_POOL: '7q8YMaPFED7PjfnFoG4M9AKHvsXb2bTJBxxwnFnfYwYk',
  ORCA_DROPIN_ME_POOL: 'Hw4CUobF5W6NYzbcwgguZMZNz8mepwhtXzDkTLePi22H',
  ORCA_DROPIN_CLOUD_POOL: '33AeTjXhHrZ4jG49CNnRu6pnSrY2GKmy4576ZLYd9baT',
  ORCA_DROPIN_POPCAT_POOL: '84XzvLxoE8DD6qLTpKxVJx14FhmitSbWdesmEPX3KRDc',
  ORCA_DROPIN_GOAT_POOL: '4T1qDdRbbGv7RpSXRiJNJeuMuWSZNGuWVG635baqSrb6',
  ORCA_DROPIN_PNUT_POOL: '6twFxrtE2NCQLLLuBY4EtQVzBbsbdf5UocU27Eq2oAiX',
  ORCA_DROPIN_SPX_POOL: 'CivhraXZ7GBQWA3kCGBgHAA473x54jzskWgocKQW2PV2',
  ORCA_DROPIN_HNT_POOL: '6fpVK9z7oFAnf2p8AUx5a7Y8nbreLmxBKJjF5HtEYjrA',
  ORCA_DROPIN_BSOL_POOL: '6h4VubRt8qJzLyYyw65893nErK5smS2w4Tp6u6MRkBN7',
  ORCA_DROPIN_SWARMS_POOL: '89jmDoBUvKMxDRLLkEWHPA6q72fKmaF5LmZtMYgF5Hnr',
  ORCA_DROPIN_ARC_POOL: 'DVgxodvGpU2YzE6qGDCtgXBPxnx5zQzNWig7fp57vbSg',
  ORCA_DROPIN_ZEREBRO_POOL: 'FUVkVB8yJkiNkK4i8gzawEKFVivW81hFQeJ1x3F3tVX',
  ORCA_DROPIN_ZBCN_POOL: '8Jh38Z4r2ZdBGcGSa5x56GzgJc2Wgbnva2t2RBgUfbVK',
  ORCA_DROPIN_MOODENG_POOL: 'BgxKsgK6HUrXJ2yTVGW4nU9vqgFcxHtbfwDfcLvNQQEn',
  ORCA_DROPIN_PIPPIN_POOL: 'J3pu5nkJpw3v7rQvErV5gQuurkt69MGf8Y7mmpkndAtV',
  ORCA_DROPIN_AVA_POOL: '9HNZs7XTfdScbD2gSK6UuTLbafHvhTCr33JRhc2y7PD3',
  ORCA_DROPIN_ORE_POOL: 'Vc86AV7jHnkA9kG8vMc2R66BHZ46YYHvfzRFFcsAPZp',
  // Legacy 62c8kgj1 monolith (CLOSED on mainnet, archived read-only; never target for txs)
  TORO_PROTOCOL_PROGRAM: '62c8kgj1MYxCsXqVkxBuTcdKZaBu5rwvkrH1uRpLAiHm',
  TORO_PROTOCOL_PROGRAM_DATA: '5unAQ14P36XYearPrS4SMvmcYgGoy34q275RjRKuXkqv',
  TORO_PROTOCOL_CONFIG: '3sfxQh1CJWFrxAGY9z5fVkS38xxMArPHq4aFgZQ6rKXs',
  // Wave 4 sBPFv3 toro_protocol replacement (LIVE on Solana mainnet slot 481081632 + Genesis PDAs live)
  TORO_PROTOCOL_V2_PROGRAM: '62sN5ruWpmEssLxmfwgvEPpsE9oAcUAhJgtWeDdNahHP',
  TORO_PROTOCOL_V2_PROGRAM_DATA: '5BB2Q8MtChtNcJVX89NNoy7nTZtUwi4DtvXUgDKhK3Sb',
  TORO_PROTOCOL_V2_DEPLOY_SIG: '4hMS8aKKyMZgM1oLh3hWRBCG9pWDJoaSrj2JAh3SpkDsipL67TwyY6SYWmJ7kFkHmouqk6Y4d8k2WN8tWMEh4nEi',
  TORO_PROTOCOL_V2_CONFIG: 'BGVjJcqdaGMJVZ1x8Ry4JqoF6bW2TQhtaJobZqKVVR1g',
  TORO_PROTOCOL_V2_ROUTER_CONFIG: '8v2QTCfHZUPs44UsyvLuMfKdnWTw1V85FyjFcePJppE8',
  TORO_PROTOCOL_V2_SINK_TOROSOL_ATA: '4NB3RfY8B2jPP98cz5mBxJJGjuJykyRpBCQVtoSqu3AR',
  // Live toroSOL-upgraded ray-gauges ve(3,3) sBPFv3 programs + genesis PDAs
  RAY_GAUGES_REACTOR_PROGRAM: '6cTQx6vvnJomCoKVa5buNyjzUGu2B8odyG4eD9D6mfwL',
  RAY_GAUGES_REACTOR_CONFIG: '9regUVRgfHNG9EyxK976HbmxdgUj9NWKk4A252uZHe9n',
  RAY_GAUGES_GAUGE_PROGRAM: '5KTyVWiK4uT5HXqZdg9Cr2vxERi6AFTjXvHjiYrc8YXH',
  RAY_GAUGES_GAUGE_CONFIG: 'DdQg2S1iNq6rPaFoq93LVEhRk1HJZZCoNQ4tANg45BsC',
  // Canonical sBPFv3 ecosystem rails (LIVE on Solana mainnet)
  WRAP_NAV_PINOCCHIO_PROGRAM: 'Fwd8W2RJ3ptGutucK1aTUYfe8iXj37WtjQBzUx7awF9K',
  DOUBLEMINT_V2_PROGRAM: 'HKiSnPXaozmjKS3LavS4ic6w5JghC15gQKX7RYAwC24V',
  TORO_ORCA_CONFIG: '2JFwRaPCGHEaMKBqHWzAx4bZS8ZRQ9GohUzG3fKYB52Z',
  // Live bootstrapped 62c8kgj1 assets
  TORO_KSH_MINT: '8ahJ2D1VBGACB5y6JTenzDitQqMdGfUfUvZ7m4CV2Cnt',
  TORO_KSH_VAULT: '7pPgetpi3mLJGYAyGZ9Fy98vNk7AGUHKXbFGjFZNgPP',
  BKSH_PUMP_MINT: '84ox7hwf6UuVgLCzJY1rN2zDBhLP56xmSfrw4qiETRJf',
  BKSH_PUMP_VAULT: 'M7TsrZLAQjY94JqAArqBsD8DvHXC7PCBKZZ1fk5HxTa',
  COMPANION_POL_MINT: 'HQUDtkKdeQmdkhrLuygvMwu8fHfSqtmQKg5jX9EyAsoG',
  COMPANION_POL_VAULT: '9wU9NJgsfBBoRHe1UbteLNd68fmjQWoVrc3hsHaz7Kpj',
  JAR_MINT: 'Vc4ymSnz1zT9aW66ByAZiLv9F7CQs1SKpDfDz4tatpm',
  // Live 6-edge 2JFwRaPC Orca POL Whirlpools (ts=256, 100bp, 0% Orca DAO cut)
  ORCA_POL_WSOL_HQUD_POOL: '7freVYQieYQrnQMHDm5SqRPej7NGqmVwaKKdMdZZ1241',
  ORCA_POL_USDC_HQUD_POOL: 'Be13HCKWjiLz3VYuQxaPGQz4ENeBFajWRuSDttBtzWh5',
  ORCA_POL_USDT_HQUD_POOL: '5zbquAfKFYgFaPwms69ubxRHdFECfvaYpCxeeNLtdm41',
  ORCA_POL_JAR_HQUD_POOL: 'BNezqt3ovFMhGTez7wL17f45U4TVgvEyQ3Ji3GpQY2Hk',
  ORCA_POL_TOROKSH_HQUD_POOL: '39baqrJm3nTpoDbSQeP3P9bTPEgViyRy6TMPnatGCh23',
  ORCA_POL_BKSHPUMP_HQUD_POOL: '7kdE6fSi31WqA1CFC7oV3PXxemu348L6Jcp9yzqStEaC',
  ORCA_PROGRAM: 'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc',
  OPERATOR: '331nEBz4i3XjyaUHVyHnpw9xBoW7D6P1qMPnUPd76Mth',
  MANAGER_FEE_ATA: 'DruV37zLUcsTdDmPzMWZSw2jXKBrogcTo9BYCc2TQgLj',
  TOKEN_2022_PROGRAM: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
  TOKEN_PROGRAM: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  ATA_PROGRAM: 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
  WSOL_MINT: 'So11111111111111111111111111111111111111112',
  USDC_MINT: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  USDT_MINT: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
  JITO_SOL_MINT: 'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn',
  MSOL_MINT: 'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So',
  INF_MINT: '5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm',
} as const

export const MONOLITH_CAPABILITIES = {
  programId: ADDR.TORO_PROTOCOL_PROGRAM,
  programData: ADDR.TORO_PROTOCOL_PROGRAM_DATA,
  protocolConfig: ADDR.TORO_PROTOCOL_CONFIG,
  moduleMask: 0x043f,
  moduleMaskHex: '0x043F',
  liveModuleCount: 6,
  totalModuleCount: 10,
  liveModules: [
    '0x01 wrap',
    '0x02 tranche',
    '0x03 lending',
    '0x04 perp',
    '0x05 bridge (POL ix26/27)',
    '0x06 longtail (bKSH-PUMP)',
    '0x07 toro_shim (ProtocolConfig)',
  ],
  appUrl: 'https://staccgoldmine.fun',
} as const

export const ORCA_POL_MESH_POOLS = [
  {
    id: 'pol-wsol-hqud',
    pair: 'WSOL / HQUD',
    pool: ADDR.ORCA_POL_WSOL_HQUD_POOL,
    quoteMint: ADDR.WSOL_MINT,
    quoteSymbol: 'SOL',
    baseMint: ADDR.COMPANION_POL_MINT,
    feeBps: 100,
    tickSpacing: 256,
    config: ADDR.TORO_ORCA_CONFIG,
  },
  {
    id: 'pol-usdc-hqud',
    pair: 'USDC / HQUD',
    pool: ADDR.ORCA_POL_USDC_HQUD_POOL,
    quoteMint: ADDR.USDC_MINT,
    quoteSymbol: 'USDC',
    baseMint: ADDR.COMPANION_POL_MINT,
    feeBps: 100,
    tickSpacing: 256,
    config: ADDR.TORO_ORCA_CONFIG,
  },
  {
    id: 'pol-usdt-hqud',
    pair: 'USDT / HQUD',
    pool: ADDR.ORCA_POL_USDT_HQUD_POOL,
    quoteMint: ADDR.USDT_MINT,
    quoteSymbol: 'USDT',
    baseMint: ADDR.COMPANION_POL_MINT,
    feeBps: 100,
    tickSpacing: 256,
    config: ADDR.TORO_ORCA_CONFIG,
  },
  {
    id: 'pol-jar-hqud',
    pair: 'JAR / HQUD',
    pool: ADDR.ORCA_POL_JAR_HQUD_POOL,
    quoteMint: ADDR.JAR_MINT,
    quoteSymbol: 'JAR',
    baseMint: ADDR.COMPANION_POL_MINT,
    feeBps: 100,
    tickSpacing: 256,
    config: ADDR.TORO_ORCA_CONFIG,
  },
  {
    id: 'pol-toroksh-hqud',
    pair: 'toro-kSH / HQUD',
    pool: ADDR.ORCA_POL_TOROKSH_HQUD_POOL,
    quoteMint: ADDR.TORO_KSH_MINT,
    quoteSymbol: 'toro-kSH',
    baseMint: ADDR.COMPANION_POL_MINT,
    feeBps: 100,
    tickSpacing: 256,
    config: ADDR.TORO_ORCA_CONFIG,
  },
  {
    id: 'pol-bkshpump-hqud',
    pair: 'bKSH-PUMP / HQUD',
    pool: ADDR.ORCA_POL_BKSHPUMP_HQUD_POOL,
    quoteMint: ADDR.BKSH_PUMP_MINT,
    quoteSymbol: 'bKSH-PUMP',
    baseMint: ADDR.COMPANION_POL_MINT,
    feeBps: 100,
    tickSpacing: 256,
    config: ADDR.TORO_ORCA_CONFIG,
  },
] as const

export const MONOLITH_BOOTSTRAPPED_ASSETS = [
  {
    mint: ADDR.TORO_KSH_MINT,
    vault: ADDR.TORO_KSH_VAULT,
    symbol: 'toro-kSH',
    name: 'toro-kSH (#1153 YES 20bp Wrap)',
    underlyingMint: ADDR.USDC_MINT,
    pool: ADDR.ORCA_POL_TOROKSH_HQUD_POOL,
    feeBps: 20,
    decimals: 6,
    module: '0x01 wrap',
    appUrl: 'https://staccgoldmine.fun',
  },
  {
    mint: ADDR.BKSH_PUMP_MINT,
    vault: ADDR.BKSH_PUMP_VAULT,
    symbol: 'bKSH-PUMP',
    name: 'bKSH-PUMP (12-Leg Kash Basket)',
    underlyingMint: ADDR.USDC_MINT,
    pool: ADDR.ORCA_POL_BKSHPUMP_HQUD_POOL,
    feeBps: 0,
    decimals: 6,
    module: '0x06 longtail',
    appUrl: 'https://staccgoldmine.fun',
  },
  {
    mint: ADDR.COMPANION_POL_MINT,
    vault: ADDR.COMPANION_POL_VAULT,
    symbol: 'HQUD',
    name: 'CompanionPolMint (1B Fixed 20bp POL)',
    underlyingMint: ADDR.WSOL_MINT,
    pool: ADDR.ORCA_POL_WSOL_HQUD_POOL,
    feeBps: 20,
    decimals: 6,
    module: '0x05 bridge (ix26/27)',
    appUrl: 'https://staccgoldmine.fun',
  },
] as const

export const RESERVE_STAKE_SPACE = 200
export const LEGACY_STAKE_RENT_LAMPORTS = 2_282_880n
export const RESERVE_SAFETY_CUSHION_LAMPORTS = 5_000_000n

/**
 * Single source of truth for withdrawable liquid SOL in ReserveStake.
 * Shared by both `/api/state` and `/api/prepare-burn` so UI and router never drift.
 */
export function computeLiquidReserveLamports(
  reserveLamports: bigint,
  reserveData: Uint8Array | null,
  currentRent: bigint = LEGACY_STAKE_RENT_LAMPORTS,
): bigint {
  let rentFloor = currentRent > LEGACY_STAKE_RENT_LAMPORTS ? currentRent : LEGACY_STAKE_RENT_LAMPORTS
  if (reserveData && reserveData.length === RESERVE_STAKE_SPACE && readU32LE(reserveData, 0) === 1) {
    const recorded = readU64LE(reserveData, 4)
    if (recorded > rentFloor) rentFloor = recorded
  }
  const floor = rentFloor + RESERVE_SAFETY_CUSHION_LAMPORTS
  return reserveLamports > floor ? reserveLamports - floor : 0n
}

export function jsonResponse(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  const isNullBody = status === 204 || status === 205 || status === 304
  return new Response(isNullBody ? null : JSON.stringify(data), {
    status,
    headers: {
      ...(isNullBody ? {} : { 'Content-Type': 'application/json; charset=utf-8' }),
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers':
        'Content-Type, Accept, Authorization, Mcp-Protocol-Version, Mcp-Session-Id, Last-Event-ID, X-Accept-Action-Version, X-Accept-Blockchain-Ids',
      'Access-Control-Expose-Headers': 'Mcp-Session-Id, Mcp-Protocol-Version, X-Action-Version, X-Blockchain-Ids',
      ...extraHeaders,
    },
  })
}

class RpcAttemptError extends Error {
  readonly retriable: boolean
  readonly tripEndpoint: boolean
  readonly httpStatus?: number

  constructor(message: string, opts: { retriable: boolean; tripEndpoint: boolean; httpStatus?: number }) {
    super(message)
    this.retriable = opts.retriable
    this.tripEndpoint = opts.tripEndpoint
    this.httpStatus = opts.httpStatus
  }
}

async function runHedgedPair<T>(
  urls: string[],
  attempt: (url: string, signal: AbortSignal) => Promise<T>,
  staggerMs = RPC_HEDGE_STAGGER_MS,
): Promise<T> {
  if (urls.length === 1) {
    const ac = new AbortController()
    return await attempt(urls[0]!, ac.signal)
  }

  return await new Promise<T>((resolve, reject) => {
    const primaryUrl = urls[0]!
    const secondaryUrl = urls[1]!
    const ac1 = new AbortController()
    const ac2 = new AbortController()
    let settled = false
    let secondaryStarted = false
    let failures = 0
    let lastErr: unknown = null
    let timer: ReturnType<typeof setTimeout> | null = null

    const finishSuccess = (val: T, loser: AbortController) => {
      if (settled) return
      settled = true
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      try {
        loser.abort()
      } catch {}
      resolve(val)
    }

    const handleFailure = (err: unknown, isPrimary: boolean) => {
      if (settled) return
      lastErr = err
      if (err instanceof RpcAttemptError && !err.retriable) {
        settled = true
        if (timer !== null) {
          clearTimeout(timer)
          timer = null
        }
        try {
          ;(isPrimary ? ac2 : ac1).abort()
        } catch {}
        reject(err)
        return
      }
      failures += 1
      if (isPrimary && !secondaryStarted) {
        if (timer !== null) {
          clearTimeout(timer)
          timer = null
        }
        startSecondary()
        return
      }
      if (failures >= 2) {
        settled = true
        if (timer !== null) {
          clearTimeout(timer)
          timer = null
        }
        reject(lastErr)
      }
    }

    const startSecondary = () => {
      if (settled || secondaryStarted) return
      secondaryStarted = true
      attempt(secondaryUrl, ac2.signal).then(
        (val) => finishSuccess(val, ac1),
        (err) => handleFailure(err, false),
      )
    }

    attempt(primaryUrl, ac1.signal).then(
      (val) => finishSuccess(val, ac2),
      (err) => handleFailure(err, true),
    )

    timer = setTimeout(() => {
      timer = null
      startSecondary()
    }, staggerMs)
  })
}

async function executeAcrossRpcPool<T>(
  env: WorkerEnv,
  attempt: (url: string, signal: AbortSignal) => Promise<T>,
  opts: { sequentialOnly?: boolean; isGpa?: boolean; history?: boolean; askLast?: ReadonlyMap<string, number> } = {},
): Promise<T> {
  await ensureHolosolInitialized(env)
  let endpoints = opts.isGpa ? resolveHealthyGpaEndpoints(env) : resolveHealthyRpcEndpoints(env)
  if (opts.history) endpoints.push(...historyFallbackEndpoints(env).filter((u) => !endpoints.includes(u)))
  if (opts.askLast?.size) {
    const now = Date.now()
    const last = (url: string) => (opts.askLast!.get(url) ?? 0) > now
    endpoints = [...endpoints.filter((u) => !last(u)), ...endpoints.filter(last)]
  }
  if (endpoints.length === 0) {
    throw new Error('All getProgramAccounts RPC endpoints in cooldown')
  }
  let lastErr: Error | null = null

  if (opts.sequentialOnly) {
    for (const url of endpoints) {
      const ac = new AbortController()
      try {
        return await attempt(url, ac.signal)
      } catch (e: any) {
        if (e instanceof RpcAttemptError && !e.retriable) throw e
        lastErr = e instanceof Error ? e : new Error(String(e))
      }
    }
    throw lastErr ?? new Error('All RPC endpoints failed')
  }

  for (let i = 0; i < endpoints.length; i += 2) {
    const pair = endpoints.slice(i, i + 2)
    try {
      return await runHedgedPair(pair, attempt, RPC_HEDGE_STAGGER_MS)
    } catch (e: any) {
      if (e instanceof RpcAttemptError && !e.retriable) throw e
      lastErr = e instanceof Error ? e : new Error(String(e))
    }
  }
  throw lastErr ?? new Error('All RPC endpoints failed')
}

function makeTimedSignal(parent: AbortSignal, timeoutMs: number): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController()
  const onParentAbort = () => controller.abort()
  if (parent.aborted) {
    controller.abort()
  } else {
    parent.addEventListener('abort', onParentAbort, { once: true })
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer)
      parent.removeEventListener('abort', onParentAbort)
    },
  }
}

export const MAX_GMA_CHUNK = 10

/** How long a node whose answer was rejected is asked after the others. */
export const ASK_LAST_MS = 10 * 60_000

/**
 * `accept` rejects an answer from a node that lacks the history asked for; the next node is tried instead.
 * `askLast` (node -> until when) remembers those nodes, so the next call asks them after the others. It never drops one.
 */
export async function rpcCall<T = any>(env: WorkerEnv, method: string, params: unknown[] = [], accept?: (result: T) => boolean, askLast?: Map<string, number>, tally?: Map<string, number>): Promise<T> {
  // Public mainnet RPCs enforce tight getMultipleAccounts batch caps (publicnode: 10, pocket: 20).
  // Transparently chunk >10 keys in parallel so every endpoint runs over 18ms publicnode with zero 403s!
  if (method === 'getMultipleAccounts' && Array.isArray(params[0]) && params[0].length > MAX_GMA_CHUNK) {
    const allKeys = params[0] as string[]
    const opts = params[1]
    const chunks: string[][] = []
    for (let i = 0; i < allKeys.length; i += MAX_GMA_CHUNK) {
      chunks.push(allKeys.slice(i, i + MAX_GMA_CHUNK))
    }
    const parts = await Promise.all(
      chunks.map((chunk) =>
        rpcCall<{ context?: unknown; value?: unknown[] }>(
          env,
          'getMultipleAccounts',
          opts !== undefined ? [chunk, opts] : [chunk],
        ),
      ),
    )
    const merged: unknown[] = []
    let context: unknown = undefined
    for (const part of parts) {
      if (context === undefined && part?.context !== undefined) context = part.context
      if (Array.isArray(part?.value)) merged.push(...part.value)
    }
    return { context, value: merged } as T
  }

  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
  const isGpa = method === 'getProgramAccounts'
  const timeoutMs = isGpa ? 3_200 : 10_000
  const sequentialOnly = method === 'sendTransaction'
  const tripFn = isGpa ? tripGpaEndpoint : tripRpcEndpoint

  return await executeAcrossRpcPool<T>(
    env,
    async (url, parentSignal) => {
      const { signal, cleanup } = makeTimedSignal(parentSignal, timeoutMs)
      // Host and outcome only. Node URLs and error texts can carry a key.
      const count = (outcome: string) => {
        if (!tally) return
        const key = `${new URL(url).hostname} ${outcome}`
        tally.set(key, (tally.get(key) ?? 0) + 1)
      }
      try {
        const r = await fetchRpcWithHolosolReplicaRetry(env, url, body, signal)
        if (!r.ok) {
          count(`HTTP ${r.status}`)
          const trip = isTripWorthyHttpStatus(r.status)
          if (trip) tripFn(url, `HTTP ${r.status}`, r.status)
          throw new RpcAttemptError(`RPC HTTP ${r.status}`, {
            retriable: trip || r.status === 408 || r.status === 400,
            tripEndpoint: trip,
            httpStatus: r.status,
          })
        }
        const j = (await r.json()) as { result?: T; error?: { message?: string; code?: number } }
        if (j.error) {
          count(`error ${Number(j.error.code) || 'unknown'}`)
          const msg = j.error.message || `RPC error ${j.error.code}`
          if (isTripWorthyJsonRpcError(j.error)) {
            tripFn(url, msg, Number(j.error.code) || undefined)
            throw new RpcAttemptError(msg, { retriable: true, tripEndpoint: true })
          }
          if (isMethodFailoverJsonRpcError(method, j.error)) {
            const shouldTrip = isGpa || Number(j.error.code) === -32603
            if (isGpa) tripGpaEndpoint(url, msg, Number(j.error.code) || undefined)
            else if (shouldTrip) tripRpcEndpoint(url, msg, Number(j.error.code) || undefined)
            throw new RpcAttemptError(msg, { retriable: true, tripEndpoint: shouldTrip })
          }
          throw new RpcAttemptError(msg, { retriable: Boolean(accept), tripEndpoint: false })
        }
        const accepted = !accept || accept(j.result as T)
        count(accepted ? 'ok' : j.result ? 'no log' : 'null')
        if (!accepted) {
          askLast?.set(url, Date.now() + ASK_LAST_MS)
          throw new RpcAttemptError(`${method}: node lacks the requested history`, { retriable: true, tripEndpoint: false })
        }
        return j.result as T
      } catch (e: any) {
        if (e instanceof RpcAttemptError) throw e
        count(parentSignal.aborted ? 'cancelled' : signal.aborted ? 'timeout' : 'failed')
        const msg = e?.message || 'RPC fetch failed'
        if (!parentSignal.aborted) {
          tripFn(url, msg)
        }
        throw new RpcAttemptError(msg, { retriable: true, tripEndpoint: !parentSignal.aborted })
      } finally {
        cleanup()
      }
    },
    { sequentialOnly, isGpa, history: Boolean(accept) && (method === 'getTransaction' || method === 'getSignaturesForAddress'), askLast },
  )
}

export async function rpcBatchCall<T = any>(
  env: WorkerEnv,
  calls: Array<{ method: string; params: unknown[] }>,
): Promise<Array<T | null>> {
  if (calls.length === 0) return []
  const payload = calls.map((c, idx) => ({
    jsonrpc: '2.0',
    id: idx + 1,
    method: c.method,
    params: c.params,
  }))
  const body = JSON.stringify(payload)

  try {
    return await executeAcrossRpcPool<Array<T | null>>(env, async (url, parentSignal) => {
      const { signal, cleanup } = makeTimedSignal(parentSignal, 10_000)
      try {
        const r = await fetchRpcWithHolosolReplicaRetry(env, url, body, signal)
        if (!r.ok) {
          const trip = isTripWorthyHttpStatus(r.status)
          if (trip) tripRpcEndpoint(url, `HTTP ${r.status}`, r.status)
          throw new RpcAttemptError(`RPC HTTP ${r.status}`, { retriable: true, tripEndpoint: trip, httpStatus: r.status })
        }
        const parsed = (await r.json()) as
          | Array<{ id?: number; result?: T; error?: { code?: number; message?: string } }>
          | { error?: { code?: number; message?: string } }
        if (!Array.isArray(parsed)) {
          const err = parsed && typeof parsed === 'object' ? parsed.error : undefined
          if (isTripWorthyJsonRpcError(err)) {
            tripRpcEndpoint(url, err?.message || 'Batch RPC rate-limited')
          }
          throw new RpcAttemptError(err?.message || 'Batch RPC unsupported or error', {
            retriable: true,
            tripEndpoint: isTripWorthyJsonRpcError(err),
          })
        }
        const allRateLimited =
          parsed.length > 0 && parsed.every((item) => Boolean(item?.error) && isTripWorthyJsonRpcError(item.error))
        if (allRateLimited) {
          const msg = parsed[0]?.error?.message || 'Batch RPC rate-limited'
          tripRpcEndpoint(url, msg)
          throw new RpcAttemptError(msg, { retriable: true, tripEndpoint: true })
        }
        const byId = new Map<number, T | null>()
        for (const item of parsed) {
          if (typeof item?.id === 'number') {
            byId.set(item.id, item.error ? null : (item.result ?? null))
          }
        }
        return calls.map((_, idx) => byId.get(idx + 1) ?? null)
      } catch (e: any) {
        if (e instanceof RpcAttemptError) throw e
        const msg = e?.message || 'Batch RPC fetch failed'
        if (!parentSignal.aborted) tripRpcEndpoint(url, msg)
        throw new RpcAttemptError(msg, { retriable: true, tripEndpoint: !parentSignal.aborted })
      } finally {
        cleanup()
      }
    })
  } catch {
    return calls.map(() => null)
  }
}

export async function proxyRpcRaw(
  env: WorkerEnv,
  rawText: string,
  parsed: unknown,
): Promise<{ status: number; text: string; endpoint: string; rttMs: number }> {
  // Auto-chunk single getMultipleAccounts >10 keys in proxy so browser @solana/web3.js never hits publicnode's 10-key 403!
  if (
    !Array.isArray(parsed) &&
    parsed &&
    typeof parsed === 'object' &&
    (parsed as Record<string, unknown>).method === 'getMultipleAccounts' &&
    Array.isArray((parsed as Record<string, unknown>).params) &&
    Array.isArray(((parsed as Record<string, unknown>).params as unknown[])[0]) &&
    (((parsed as Record<string, unknown>).params as unknown[])[0] as unknown[]).length > MAX_GMA_CHUNK
  ) {
    const started = Date.now()
    const reqObj = parsed as { id?: unknown; params: unknown[] }
    const result = await rpcCall(env, 'getMultipleAccounts', reqObj.params)
    return {
      status: 200,
      text: JSON.stringify({ jsonrpc: '2.0', id: reqObj.id ?? 1, result }),
      endpoint: redactRpcUrl(resolveHealthyRpcEndpoints(env)[0] || DEFAULT_RPC),
      rttMs: Math.max(0, Date.now() - started),
    }
  }

  const items = Array.isArray(parsed) ? parsed : [parsed]
  const methods = items.map((it) => String((it as Record<string, unknown>)?.method || ''))
  const sequentialOnly = methods.includes('sendTransaction')
  const hasGpa = methods.includes('getProgramAccounts')
  const primaryMethod = methods[0] || ''
  const tripFn = hasGpa ? tripGpaEndpoint : tripRpcEndpoint

  return await executeAcrossRpcPool(
    env,
    async (url, parentSignal) => {
      const started = Date.now()
      const { signal, cleanup } = makeTimedSignal(parentSignal, hasGpa ? 3_500 : 10_000)
      try {
        const upstream = await fetchRpcWithHolosolReplicaRetry(env, url, rawText, signal)
        if (isTripWorthyHttpStatus(upstream.status)) {
          tripFn(url, `HTTP ${upstream.status}`, upstream.status)
          throw new RpcAttemptError(`RPC HTTP ${upstream.status}`, {
            retriable: true,
            tripEndpoint: true,
            httpStatus: upstream.status,
          })
        }
        const resText = await upstream.text()
        try {
          const decoded = JSON.parse(resText) as
            | { error?: { code?: number; message?: string } }
            | Array<{ error?: { code?: number; message?: string } }>
          if (Array.isArray(decoded)) {
            if (decoded.length > 0 && decoded.every((it) => Boolean(it?.error) && isTripWorthyJsonRpcError(it.error))) {
              const msg = decoded[0]?.error?.message || 'RPC rate limited'
              tripFn(url, msg)
              throw new RpcAttemptError(msg, { retriable: true, tripEndpoint: true })
            }
          } else if (decoded && typeof decoded === 'object' && decoded.error) {
            if (isTripWorthyJsonRpcError(decoded.error)) {
              const msg = decoded.error.message || 'RPC rate limited'
              tripFn(url, msg)
              throw new RpcAttemptError(msg, { retriable: true, tripEndpoint: true })
            }
            if (isMethodFailoverJsonRpcError(primaryMethod, decoded.error)) {
              const shouldTrip = hasGpa || Number(decoded.error.code) === -32603
              if (hasGpa) tripGpaEndpoint(url, decoded.error.message || 'GPA rejected')
              else if (shouldTrip) tripRpcEndpoint(url, decoded.error.message || 'Internal JSON-RPC error', Number(decoded.error.code) || undefined)
              throw new RpcAttemptError(decoded.error.message || 'RPC method rejected', {
                retriable: true,
                tripEndpoint: shouldTrip,
              })
            }
          }
        } catch (e) {
          if (e instanceof RpcAttemptError) throw e
        }
        return {
          status: upstream.status,
          text: resText,
          endpoint: redactRpcUrl(url),
          rttMs: Math.max(0, Date.now() - started),
        }
      } catch (e: any) {
        if (e instanceof RpcAttemptError) throw e
        const msg = e?.message || 'RPC fetch failed'
        if (!parentSignal.aborted) tripFn(url, msg)
        throw new RpcAttemptError(msg, { retriable: true, tripEndpoint: !parentSignal.aborted })
      } finally {
        cleanup()
      }
    },
    { sequentialOnly, isGpa: hasGpa },
  )
}

export interface RpcEndpointHealthItem {
  endpoint: string
  ok: boolean
  httpStatus: number | null
  rttMs: number
  slot: number | null
  tripped: boolean
  cooldownRemainingMs: number
  error?: string
}

export async function probeRpcHealth(env: WorkerEnv): Promise<{
  ok: boolean
  checkedAt: string
  healthyCount: number
  totalCount: number
  fastestEndpoint: string | null
  fastestRttMs: number | null
  cooldownMs: number
  hedgeStaggerMs: number
  lastResortFallback: string
  holosol: HolosolStatus
  wsEndpoints: string[]
  endpoints: RpcEndpointHealthItem[]
}> {
  const holosol = await refreshHolosolHealth(env, true)
  const endpoints = resolvePrimaryRpcEndpoints(env)
  const payload = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getSlot', params: [{ commitment: 'confirmed' }] })

  const results = await Promise.all(
    endpoints.map(async (url): Promise<RpcEndpointHealthItem> => {
      const started = Date.now()
      const label = redactRpcUrl(url)
      try {
        const res = await fetchRpcWithHolosolReplicaRetry(env, url, payload, AbortSignal.timeout(3_500))
        const rttMs = Math.max(0, Date.now() - started)
        if (!res.ok) {
          if (isTripWorthyHttpStatus(res.status)) {
            tripRpcEndpoint(url, `HTTP ${res.status}`, res.status)
          }
          return {
            endpoint: label,
            ok: false,
            httpStatus: res.status,
            rttMs,
            slot: null,
            tripped: isRpcTripped(url),
            cooldownRemainingMs: getRpcCooldownRemainingMs(url),
            error: `HTTP ${res.status}`,
          }
        }
        const json = (await res.json()) as { result?: number; error?: { code?: number; message?: string } }
        if (json.error || typeof json.result !== 'number') {
          const msg = json.error?.message || 'Invalid getSlot response'
          if (isTripWorthyJsonRpcError(json.error)) {
            tripRpcEndpoint(url, msg)
          }
          return {
            endpoint: label,
            ok: false,
            httpStatus: res.status,
            rttMs,
            slot: null,
            tripped: isRpcTripped(url),
            cooldownRemainingMs: getRpcCooldownRemainingMs(url),
            error: msg,
          }
        }
        rpcCooldownMap.delete(url)
        return {
          endpoint: label,
          ok: true,
          httpStatus: res.status,
          rttMs,
          slot: json.result,
          tripped: false,
          cooldownRemainingMs: 0,
        }
      } catch (e: any) {
        const rttMs = Math.max(0, Date.now() - started)
        const msg = e?.message || 'Probe failed'
        tripRpcEndpoint(url, msg)
        return {
          endpoint: label,
          ok: false,
          httpStatus: null,
          rttMs,
          slot: null,
          tripped: isRpcTripped(url),
          cooldownRemainingMs: getRpcCooldownRemainingMs(url),
          error: msg,
        }
      }
    }),
  )

  // An endpoint that answers but trails the pool tip serves stale state: count it unhealthy and rest it.
  const tipSlot = results.reduce((mx, r) => (r.ok && typeof r.slot === 'number' ? Math.max(mx, r.slot) : mx), 0)
  results.forEach((r, i) => {
    if (!r.ok || typeof r.slot !== 'number' || tipSlot <= 0) return
    const behind = tipSlot - r.slot
    if (behind > RPC_MAX_SLOT_LAG) {
      tripRpcEndpoint(endpoints[i]!, `behind by ${behind} slots`)
      results[i] = {
        ...r,
        ok: false,
        tripped: true,
        cooldownRemainingMs: getRpcCooldownRemainingMs(endpoints[i]!),
        error: `behind by ${behind} slots`,
      }
    }
  })
  const healthy = results.filter((r) => r.ok).sort((a, b) => a.rttMs - b.rttMs)
  const holosolProbeResult = results.find((r) => r.endpoint === holosol.rpcUrl)
  let liveHolosol: HolosolStatus = getCachedHolosolStatus(env)
  if (holosolProbeResult && !holosolProbeResult.ok) {
    liveHolosol = {
      ...liveHolosol,
      autoPromoted: false,
      mode: holosolProbeResult.httpStatus === 402 ? 'x402-payment-required' : 'unreachable',
    }
    holosolCache = { status: liveHolosol, atMs: Date.now() }
  }
  const primaryWs = Array.from(
    new Set([
      ...(liveHolosol.autoPromoted ? [liveHolosol.wsUrl] : []),
      ...resolveWsEndpoints(env)
        .filter((u) => u !== LAST_RESORT_DEFAULT_WS && (liveHolosol.autoPromoted || !u.includes('rpc.holosol.xyz')))
        .map(redactRpcUrl),
    ]),
  )
  return {
    ok: healthy.length > 0,
    checkedAt: new Date().toISOString(),
    healthyCount: healthy.length,
    totalCount: results.length,
    fastestEndpoint: healthy[0]?.endpoint ?? null,
    fastestRttMs: healthy[0]?.rttMs ?? null,
    cooldownMs: RPC_COOLDOWN_MS,
    hedgeStaggerMs: RPC_HEDGE_STAGGER_MS,
    lastResortFallback: LAST_RESORT_DEFAULT_RPC,
    holosol: liveHolosol,
    wsEndpoints: primaryWs.length > 0 ? primaryWs : [LAST_RESORT_DEFAULT_WS],
    endpoints: results,
  }
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!)
  return btoa(bin)
}

export function readU64LE(buf: Uint8Array, off: number): bigint {
  let v = 0n
  for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(buf[off + i]!)
  return v
}

export function readU32LE(buf: Uint8Array, off: number): number {
  return (
    (buf[off]! | (buf[off + 1]! << 8) | (buf[off + 2]! << 16) | (buf[off + 3]! << 24)) >>> 0
  )
}

export function readI32LE(buf: Uint8Array, off: number): number {
  return buf[off]! | (buf[off + 1]! << 8) | (buf[off + 2]! << 16) | (buf[off + 3]! << 24)
}

export function readU16LE(buf: Uint8Array, off: number): number {
  return buf[off]! | (buf[off + 1]! << 8)
}

export function readU128LE(buf: Uint8Array, off: number): bigint {
  const lo = readU64LE(buf, off)
  const hi = readU64LE(buf, off + 8)
  return (hi << 64n) | lo
}

export function writeU64LE(v: bigint): Uint8Array {
  const out = new Uint8Array(8)
  let x = v
  for (let i = 0; i < 8; i++) {
    out[i] = Number(x & 0xffn)
    x >>= 8n
  }
  return out
}

export function writeU32LE(v: number): Uint8Array {
  const out = new Uint8Array(4)
  out[0] = v & 0xff
  out[1] = (v >>> 8) & 0xff
  out[2] = (v >>> 16) & 0xff
  out[3] = (v >>> 24) & 0xff
  return out
}

export function concatBytes(...arrs: Uint8Array[]): Uint8Array {
  const total = arrs.reduce((s, a) => s + a.length, 0)
  const out = new Uint8Array(total)
  let off = 0
  for (const a of arrs) {
    out.set(a, off)
    off += a.length
  }
  return out
}

export function deriveAta(owner: PublicKey, mint: PublicKey, tokenProgramId: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [owner.toBuffer(), tokenProgramId.toBuffer(), mint.toBuffer()],
    new PublicKey(ADDR.ATA_PROGRAM),
  )[0]
}

export function deriveWithdrawAuthority(stakePool: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [stakePool.toBuffer(), new TextEncoder().encode('withdraw')],
    new PublicKey(ADDR.STAKE_POOL_PROGRAM),
  )[0]
}

export function deriveValidatorStakeAccount(
  voteAccount: PublicKey,
  stakePool: PublicKey,
  seed?: number,
): PublicKey {
  const seeds: Uint8Array[] = [voteAccount.toBuffer(), stakePool.toBuffer()]
  if (seed && seed > 0) seeds.push(writeU32LE(seed))
  return PublicKey.findProgramAddressSync(seeds, new PublicKey(ADDR.STAKE_POOL_PROGRAM))[0]
}

export function deriveTransientStakeAccount(
  voteAccount: PublicKey,
  stakePool: PublicKey,
  transientSeedSuffix: bigint,
): PublicKey {
  return PublicKey.findProgramAddressSync(
    [
      new TextEncoder().encode('transient'),
      voteAccount.toBuffer(),
      stakePool.toBuffer(),
      writeU64LE(transientSeedSuffix),
    ],
    new PublicKey(ADDR.STAKE_POOL_PROGRAM),
  )[0]
}

export interface ParsedStakePool {
  manager: PublicKey
  staker: PublicKey
  validatorList: PublicKey
  reserveStake: PublicKey
  poolMint: PublicKey
  managerFeeAccount: PublicKey
  totalLamports: bigint
  poolTokenSupply: bigint
  lastUpdateEpoch: number
  navSol: number
  epochFeeBps: number
  solDepositFeeBps: number
  solWithdrawalFeeBps: number
  nextSolWithdrawalFeeBps: number | null
  solReferralFeePct: number
}

function feeFractionToBps(numerator: bigint, denominator: bigint): number {
  if (denominator <= 0n || numerator <= 0n) return 0
  return Math.min(10_000, Math.round((Number(numerator) * 10_000) / Number(denominator)))
}

export function parseStakePool(d: Uint8Array): ParsedStakePool {
  const totalLamports = readU64LE(d, 258)
  const poolTokenSupply = readU64LE(d, 266)
  const lastUpdateEpoch = Number(readU64LE(d, 274))

  // Sequential Borsh fee fields begin at offset 330 (matching toro-common/src/stake_pool.rs bit-for-bit!)
  let epochFeeBps = 0
  let solDepositFeeBps = 0
  let solWithdrawalFeeBps = 0
  let nextSolWithdrawalFeeBps: number | null = null
  let solReferralFeePct = 0

  if (d.length >= 346) {
    let o = 330
    const readFee = (): { num: bigint; den: bigint } | null => {
      if (o + 16 > d.length) return null
      const den = readU64LE(d, o)
      const num = readU64LE(d, o + 8)
      o += 16
      return { num, den }
    }
    const readFutureFee = (): { num: bigint; den: bigint } | null => {
      if (o >= d.length) return null
      const tag = d[o]!
      o += 1
      if (tag === 1 || tag === 2) {
        if (o + 16 > d.length) return null
        const den = readU64LE(d, o)
        const num = readU64LE(d, o + 8)
        o += 16
        return { num, den }
      }
      return null
    }
    const skipOptPk = (): boolean => {
      if (o >= d.length) return false
      const tag = d[o]!
      o += 1
      if (tag === 1) {
        if (o + 32 > d.length) return false
        o += 32
      }
      return true
    }

    const ef = readFee()
    if (ef) {
      epochFeeBps = feeFractionToBps(ef.num, ef.den)
      readFutureFee() // next_epoch_fee
      if (skipOptPk() && skipOptPk()) {
        // preferred_deposit_validator, preferred_withdraw_validator
        if (readFee() && readFee()) {
          // stake_deposit_fee, stake_withdrawal_fee
          readFutureFee() // next_stake_withdrawal_fee
          if (o < d.length) {
            o += 1 // stake_referral_fee
            if (skipOptPk()) {
              // sol_deposit_authority
              const sdf = readFee()
              if (sdf) solDepositFeeBps = feeFractionToBps(sdf.num, sdf.den)
              if (o < d.length) {
                solReferralFeePct = d[o]!
                o += 1
                if (skipOptPk()) {
                  // sol_withdraw_authority
                  const swf = readFee()
                  if (swf) solWithdrawalFeeBps = feeFractionToBps(swf.num, swf.den)
                  const nswf = readFutureFee()
                  if (nswf) nextSolWithdrawalFeeBps = feeFractionToBps(nswf.num, nswf.den)
                }
              }
            }
          }
        }
      }
    }
  }

  return {
    manager: new PublicKey(d.slice(1, 33)),
    staker: new PublicKey(d.slice(33, 65)),
    validatorList: new PublicKey(d.slice(98, 130)),
    reserveStake: new PublicKey(d.slice(130, 162)),
    poolMint: new PublicKey(d.slice(162, 194)),
    managerFeeAccount: new PublicKey(d.slice(194, 226)),
    totalLamports,
    poolTokenSupply,
    lastUpdateEpoch,
    navSol: poolTokenSupply > 0n ? Number(totalLamports) / Number(poolTokenSupply) : 1.0,
    epochFeeBps,
    solDepositFeeBps,
    solWithdrawalFeeBps,
    nextSolWithdrawalFeeBps,
    solReferralFeePct,
  }
}

export interface ParsedValidatorInfo {
  activeStakeLamports: bigint
  transientStakeLamports: bigint
  lastUpdateEpoch: bigint
  transientSeedSuffix: bigint
  validatorSeedSuffix: number
  status: number
  voteAccount: PublicKey
}

export function parseValidatorList(d: Uint8Array): ParsedValidatorInfo[] {
  if (d.length < 9) return []
  const count = readU32LE(d, 5)
  const out: ParsedValidatorInfo[] = []
  for (let i = 0; i < count; i++) {
    const off = 9 + i * 73
    if (off + 73 > d.length) break
    out.push({
      activeStakeLamports: readU64LE(d, off),
      transientStakeLamports: readU64LE(d, off + 8),
      lastUpdateEpoch: readU64LE(d, off + 16),
      transientSeedSuffix: readU64LE(d, off + 24),
      validatorSeedSuffix: readU32LE(d, off + 36),
      status: d[off + 40]!,
      voteAccount: new PublicKey(d.slice(off + 41, off + 73)),
    })
  }
  return out
}

export function parseWhirlpoolBasic(d: Uint8Array) {
  const tickSpacing = readU16LE(d, 41)
  const feeRate = readU16LE(d, 45)
  const protocolFeeRate = readU16LE(d, 47)
  const liquidity = readU128LE(d, 49)
  const sqrtPrice = readU128LE(d, 65)
  const tickCurrent = readI32LE(d, 81)
  const protocolFeeOwedA = readU64LE(d, 85)
  const protocolFeeOwedB = readU64LE(d, 93)
  const mintA = new PublicKey(d.slice(101, 133))
  const vaultA = new PublicKey(d.slice(133, 165))
  const mintB = new PublicKey(d.slice(181, 213))
  const vaultB = new PublicKey(d.slice(213, 245))
  return {
    tickSpacing,
    feeRate,
    protocolFeeRate,
    liquidity,
    sqrtPrice,
    tickCurrent,
    protocolFeeOwedA,
    protocolFeeOwedB,
    mintA,
    vaultA,
    mintB,
    vaultB,
  }
}

export function sqrtPriceX64ToPrice(sqrtPrice: bigint, decA: number, decB: number): number {
  const ratio = Number(sqrtPrice) / 2 ** 64
  return ratio * ratio * 10 ** (decA - decB)
}

/** `transferFeeBps` is null when a fee change is scheduled and the current epoch is not known. */
export function parseMintT22(d: Uint8Array, curEpoch: number | null) {
  const mintAuthOpt = readU32LE(d, 0)
  const mintAuthority = mintAuthOpt === 1 ? new PublicKey(d.slice(4, 36)).toBase58() : null
  const supply = readU64LE(d, 36)
  const freezeAuthOpt = readU32LE(d, 46)
  const freezeAuthority = freezeAuthOpt === 1 ? new PublicKey(d.slice(50, 82)).toBase58() : null
  let transferFeeBps: number | null = 0
  let nextEpochFeeBps: number | null = null
  let nextFeeEpoch: number | null = null
  // Not estimated: slot times vary, and an assumed one was off by 15 hours. The epoch itself is exact.
  const scheduledFeeEtaHours: number | null = null
  let withheldInMint = 0n
  let transferFeeConfigAuthority: string | null = null
  let withdrawWithheldAuthority: string | null = null
  const ZERO = '11111111111111111111111111111111'
  if (d.length > 165 && d[165] === 1) {
    let off = 166
    while (off + 4 <= d.length) {
      const type = readU16LE(d, off)
      const len = readU16LE(d, off + 2)
      if (type === 0) break
      if (off + 4 + len > d.length || (type === 1 && len !== 108)) throw new Error('Invalid mint extension length')
      if (type === 1) {
        const base = off + 4
        const cfgAuth = new PublicKey(d.slice(base, base + 32)).toBase58()
        const wdAuth = new PublicKey(d.slice(base + 32, base + 64)).toBase58()
        transferFeeConfigAuthority = cfgAuth === ZERO ? null : cfgAuth
        withdrawWithheldAuthority = wdAuth === ZERO ? null : wdAuth
        withheldInMint = readU64LE(d, base + 64)
        const olderBps = readU16LE(d, base + 88)
        const newerEpoch = readU64LE(d, base + 90)
        const newerBps = readU16LE(d, base + 106)
        if (curEpoch === null) {
          transferFeeBps = newerBps === olderBps ? newerBps : null
          break
        }
        transferFeeBps = BigInt(curEpoch) >= newerEpoch ? newerBps : olderBps
        if (newerEpoch > BigInt(curEpoch) && newerBps !== transferFeeBps) {
          nextEpochFeeBps = newerBps
          nextFeeEpoch = Number(newerEpoch)
        }
        break
      }
      off += 4 + len
    }
  }
  return {
    supply,
    mintAuthority,
    freezeAuthority,
    transferFeeBps,
    nextEpochFeeBps,
    nextFeeEpoch,
    scheduledFeeEtaHours,
    withheldInMint,
    transferFeeConfigAuthority: transferFeeConfigAuthority ?? '',
    withdrawWithheldAuthority: withdrawWithheldAuthority ?? '',
  }
}

/** Read the mint and epoch from the same confirmed bank. */
export async function fetchLiveTorosolT22FeeBps(env: WorkerEnv) {
  try {
    type Account = { owner: string; data: [string, string] }
    const result = await rpcCall<{context: {slot: number}; value: (Account | null)[]}>(
      env, 'getMultipleAccounts', [[ADDR.TORO_MINT, SYSVAR_CLOCK_PUBKEY.toBase58()], { encoding: 'base64', commitment: 'confirmed' }],
    )
    const [mint, clock] = result.value
    if (mint?.owner !== ADDR.TOKEN_2022_PROGRAM || clock?.owner !== 'Sysvar1111111111111111111111111111111111111') throw new Error('Invalid owner')
    const m = base64ToBytes(mint.data[0])
    const c = base64ToBytes(clock.data[0])
    if (c.length !== 40 || m[45] !== 1 || !(m.length === 82 || (m.length >= 166 && m[165] === 1))) throw new Error('Invalid account')
    const epoch = Number(readU64LE(c, 16))
    const { transferFeeBps: bps } = parseMintT22(m, epoch)
    if (bps === null || bps > 10_000) throw new Error('Invalid transfer fee')
    return { bps, epoch, slot: result.context.slot, source: 'onchain' as const }
  } catch {
    return { bps: null, epoch: null, slot: null, source: 'unavailable' as const }
  }
}

// ---------------------------------------------------------------------------
// Sanctum & Token-2022 Instructions
// ---------------------------------------------------------------------------

export function ixCreateAtaIdempotent(
  payer: PublicKey,
  ata: PublicKey,
  owner: PublicKey,
  mint: PublicKey,
  tokenProgramId: PublicKey,
): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(ADDR.ATA_PROGRAM),
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: ata, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: tokenProgramId, isSigner: false, isWritable: false },
    ],
    data: Uint8Array.from([1]),
  })
}

export function ixDepositSol(args: {
  stakePool: PublicKey
  reserveStake: PublicKey
  funder: PublicKey
  destinationTokenAccount: PublicKey
  managerFeeAccount: PublicKey
  referrerTokenAccount: PublicKey
  poolMint: PublicKey
  lamports: bigint
}): TransactionInstruction {
  const withdrawAuth = deriveWithdrawAuthority(args.stakePool)
  return new TransactionInstruction({
    programId: new PublicKey(ADDR.STAKE_POOL_PROGRAM),
    keys: [
      { pubkey: args.stakePool, isSigner: false, isWritable: true },
      { pubkey: withdrawAuth, isSigner: false, isWritable: false },
      { pubkey: args.reserveStake, isSigner: false, isWritable: true },
      { pubkey: args.funder, isSigner: true, isWritable: true },
      { pubkey: args.destinationTokenAccount, isSigner: false, isWritable: true },
      { pubkey: args.managerFeeAccount, isSigner: false, isWritable: true },
      { pubkey: args.referrerTokenAccount, isSigner: false, isWritable: true },
      { pubkey: args.poolMint, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: new PublicKey(ADDR.TOKEN_2022_PROGRAM), isSigner: false, isWritable: false },
    ],
    data: concatBytes(new Uint8Array([14]), writeU64LE(args.lamports)),
  })
}

export function ixBurnChecked2022(args: {
  account: PublicKey
  mint: PublicKey
  authority: PublicKey
  amount: bigint
  decimals?: number
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(ADDR.TOKEN_2022_PROGRAM),
    keys: [
      { pubkey: args.account, isSigner: false, isWritable: true },
      { pubkey: args.mint, isSigner: false, isWritable: true },
      { pubkey: args.authority, isSigner: true, isWritable: false },
    ],
    data: concatBytes(new Uint8Array([15]), writeU64LE(args.amount), new Uint8Array([args.decimals ?? 9])),
  })
}

export function ixUpdateValidatorListBalance(args: {
  stakePool: PublicKey
  validatorList: PublicKey
  reserveStake: PublicKey
  validatorPairs: { validatorStake: PublicKey; transientStake: PublicKey }[]
}): TransactionInstruction {
  const withdrawAuth = deriveWithdrawAuthority(args.stakePool)
  const data = new Uint8Array(6)
  data[0] = 6
  data.set(writeU32LE(0), 1)
  data[5] = 0
  const extraKeys = args.validatorPairs.flatMap((p) => [
    { pubkey: p.validatorStake, isSigner: false, isWritable: true },
    { pubkey: p.transientStake, isSigner: false, isWritable: true },
  ])
  return new TransactionInstruction({
    programId: new PublicKey(ADDR.STAKE_POOL_PROGRAM),
    keys: [
      { pubkey: args.stakePool, isSigner: false, isWritable: false },
      { pubkey: withdrawAuth, isSigner: false, isWritable: false },
      { pubkey: args.validatorList, isSigner: false, isWritable: true },
      { pubkey: args.reserveStake, isSigner: false, isWritable: true },
      { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_STAKE_HISTORY_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: StakeProgram.programId, isSigner: false, isWritable: false },
      ...extraKeys,
    ],
    data,
  })
}

export function ixUpdateStakePoolBalance(args: {
  stakePool: PublicKey
  validatorList: PublicKey
  reserveStake: PublicKey
  managerFeeAccount: PublicKey
  poolMint: PublicKey
}): TransactionInstruction {
  const withdrawAuth = deriveWithdrawAuthority(args.stakePool)
  return new TransactionInstruction({
    programId: new PublicKey(ADDR.STAKE_POOL_PROGRAM),
    keys: [
      { pubkey: args.stakePool, isSigner: false, isWritable: true },
      { pubkey: withdrawAuth, isSigner: false, isWritable: false },
      { pubkey: args.validatorList, isSigner: false, isWritable: true },
      { pubkey: args.reserveStake, isSigner: false, isWritable: false },
      { pubkey: args.managerFeeAccount, isSigner: false, isWritable: true },
      { pubkey: args.poolMint, isSigner: false, isWritable: true },
      { pubkey: new PublicKey(ADDR.TOKEN_2022_PROGRAM), isSigner: false, isWritable: false },
    ],
    data: Uint8Array.from([7]),
  })
}

let solUsdCache: { price: number; jitoPerSol: number | null; msolPerSol: number | null; infPerSol: number | null; at: number } | null = null

export function getCachedJitoPerSol(): number | null {
  return solUsdCache?.jitoPerSol ?? null
}

export function getCachedMsolPerSol(): number | null {
  return solUsdCache?.msolPerSol ?? null
}

export function getCachedInfPerSol(): number | null {
  return solUsdCache?.infPerSol ?? null
}

const ORCA_MAINNET_SOL_USDC_4BP = 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE'

const SOL_USD_MAX_AGE_MS = 10 * 60_000

export function resetSolUsdCacheForTest(): void {
  solUsdCache = null
}

/** Throws when no provider answered and nothing recent was measured. */
export async function fetchSolUsd(env?: WorkerEnv): Promise<number> {
  const now = Date.now()
  if (solUsdCache && now - solUsdCache.at < 30_000) return solUsdCache.price
  const setSolCache = (p: number, jito?: number, msol?: number, inf?: number): number => {
    solUsdCache = {
      price: p,
      jitoPerSol: jito ?? (solUsdCache?.jitoPerSol ?? null),
      msolPerSol: msol ?? (solUsdCache?.msolPerSol ?? null),
      infPerSol: inf ?? (solUsdCache?.infPerSol ?? null),
      at: now,
    }
    return p
  }
  try {
    const r = await fetch(
      `https://lite-api.jup.ag/price/v3?ids=${ADDR.WSOL_MINT},${ADDR.JITO_SOL_MINT},${ADDR.MSOL_MINT},${ADDR.INF_MINT}`,
      { signal: AbortSignal.timeout(5000) },
    )
    if (r.ok) {
      const j = (await r.json()) as Record<string, { usdPrice?: number }>
      const p = Number(j[ADDR.WSOL_MINT]?.usdPrice ?? 0)
      const jp = Number(j[ADDR.JITO_SOL_MINT]?.usdPrice ?? 0)
      const mp = Number(j[ADDR.MSOL_MINT]?.usdPrice ?? 0)
      const ip = Number(j[ADDR.INF_MINT]?.usdPrice ?? 0)
      if (Number.isFinite(p) && p > 1) {
        return setSolCache(
          p,
          Number.isFinite(jp) && jp > 1 ? jp / p : undefined,
          Number.isFinite(mp) && mp > 1 ? mp / p : undefined,
          Number.isFinite(ip) && ip > 1 ? ip / p : undefined,
        )
      }
    }
  } catch {}
  try {
    const r = await fetch('https://api.coinbase.com/v2/prices/SOL-USD/spot', {
      signal: AbortSignal.timeout(3500),
    })
    if (r.ok) {
      const j = (await r.json()) as { data?: { amount?: string } }
      const p = Number(j?.data?.amount ?? 0)
      if (Number.isFinite(p) && p > 1) return setSolCache(p)
    }
  } catch {}
  // Last: the on-chain Orca SOL/USDC 4bp Whirlpool fallback via Solana Mainnet RPC
  if (env) {
    try {
      const acc = await rpcCall<{ value: { data: [string, string] } | null }>(env, 'getAccountInfo', [
        ORCA_MAINNET_SOL_USDC_4BP,
        { encoding: 'base64', commitment: 'confirmed' },
      ])
      if (acc?.value?.data?.[0]) {
        const wp = parseWhirlpoolBasic(base64ToBytes(acc.value.data[0]))
        const p = sqrtPriceX64ToPrice(wp.sqrtPrice, 9, 6)
        if (Number.isFinite(p) && p > 5 && p < 5000) return setSolCache(p)
      }
    } catch {}
  }
  // A short provider outage may reuse the last measured price. There is no fixed price.
  if (solUsdCache && now - solUsdCache.at < SOL_USD_MAX_AGE_MS) return solUsdCache.price
  throw new Error('Live SOL/USD price is unavailable')
}

/** Live StakePool NAV, or an error. Quotes and transactions must never be priced on a substitute. */
export function requireStakePoolNav(sp: { navSol: number } | null | undefined): number {
  if (!sp || !Number.isFinite(sp.navSol) || sp.navSol <= 0) {
    throw new Error('Live toroSOL NAV is unavailable, so no quote was made. Try again shortly.')
  }
  return sp.navSol
}
