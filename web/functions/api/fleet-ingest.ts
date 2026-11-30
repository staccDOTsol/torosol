import { jsonResponse, type WorkerEnv } from './_shared'
import { invalidateFleetCaches } from './fleet'

const MAX_BODY_BYTES = 262_144 // 256 KiB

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

export const onRequestPost: PagesFunction<WorkerEnv> = async ({ request, env }) => {
  if (!env.FLEET_INGEST_TOKEN) {
    return jsonResponse({ error: 'Fleet ingest disabled: FLEET_INGEST_TOKEN not configured' }, 503)
  }
  if (!env.TOROSOL_KV) {
    return jsonResponse({ error: 'Fleet ingest unavailable: TOROSOL_KV not bound' }, 503)
  }

  const auth = request.headers.get('Authorization') || ''
  const prefix = 'Bearer '
  if (!auth.startsWith(prefix)) {
    return jsonResponse({ error: 'Unauthorized' }, 401)
  }
  const providedToken = auth.slice(prefix.length)
  if (!providedToken || !timingSafeEqualStr(providedToken, env.FLEET_INGEST_TOKEN)) {
    return jsonResponse({ error: 'Unauthorized' }, 401)
  }

  const clHeader = request.headers.get('Content-Length')
  if (clHeader !== null) {
    const cl = Number(clHeader)
    if (!Number.isFinite(cl) || cl < 0 || cl > MAX_BODY_BYTES) {
      return jsonResponse({ error: 'Payload too large (max 256KB)' }, 413)
    }
  }

  let rawBytes: ArrayBuffer
  try {
    rawBytes = await request.arrayBuffer()
  } catch {
    return jsonResponse({ error: 'Failed to read request body' }, 400)
  }
  if (rawBytes.byteLength === 0) {
    return jsonResponse({ error: 'Empty request body' }, 400)
  }
  if (rawBytes.byteLength > MAX_BODY_BYTES) {
    return jsonResponse({ error: 'Payload too large (max 256KB)' }, 413)
  }

  const rawJson = new TextDecoder().decode(rawBytes)
  let body: any
  try {
    body = JSON.parse(rawJson)
  } catch {
    return jsonResponse({ error: 'Invalid JSON body' }, 400)
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return jsonResponse({ error: 'Expected JSON object' }, 400)
  }

  // Accept BOTH flat ingest schema ({ updatedAt, totalArbFillsObserved, pools })
  // and full 08_fleet_inducer.ts fleet-telemetry.json ({ meta.updatedAt, headline.totalArbFillsObserved, watchedPools })
  const updatedAt =
    typeof body.updatedAt === 'string'
      ? body.updatedAt
      : typeof body.meta?.updatedAt === 'string'
        ? body.meta.updatedAt
        : null
  const fills =
    typeof body.totalArbFillsObserved === 'number'
      ? body.totalArbFillsObserved
      : typeof body.headline?.totalArbFillsObserved === 'number'
        ? body.headline.totalArbFillsObserved
        : typeof body.summary?.totalArbFills === 'number'
          ? body.summary.totalArbFills
          : null
  const pools = Array.isArray(body.pools)
    ? body.pools
    : Array.isArray(body.watchedPools)
      ? body.watchedPools
      : null

  if (
    !updatedAt ||
    Number.isNaN(Date.parse(updatedAt)) ||
    fills === null ||
    !Number.isFinite(fills) ||
    fills < 0 ||
    !pools
  ) {
    return jsonResponse(
      {
        error:
          'Invalid schema: require string updatedAt, numeric totalArbFillsObserved, and array pools/watchedPools',
      },
      400,
    )
  }

  try {
    await env.TOROSOL_KV.put('fleet_telemetry_v2', rawJson)
  } catch (err: any) {
    const detail = String(err?.message || err || 'unknown error').slice(0, 240)
    const isLimit = /limit|quota|429|exceeded|rate/i.test(detail)
    return jsonResponse(
      { ok: false, error: 'kv_write_failed', detail },
      isLimit ? 429 : 503,
    )
  }
  await invalidateFleetCaches()

  return jsonResponse({ ok: true, updatedAt, fills }, 200)
}

export const onRequestOptions: PagesFunction = async () => jsonResponse({}, 204)
