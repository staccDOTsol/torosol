// GET /api/token-meta?mints=<csv>
// Unified DAS + On-Chain T22 + Metaplex + Jupiter + Canonical token metadata batch endpoint.
// Cached in Cloudflare Edge Cache (`caches.default`) + ToroIndexerDO SQLite + RAM. ZERO KV writes!

import { jsonResponse, type WorkerEnv } from './_shared'
import { isValidSolanaMint, resolveTokenMetadataBatch } from './_tokenMeta'

const CACHE_HEADER = 'public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800'

function getCfCache(): Cache | null {
  return typeof caches !== 'undefined' ? ((caches as unknown as { default?: Cache }).default ?? null) : null
}

export const onRequestGet: PagesFunction<WorkerEnv> = async ({ request, env }) => {
  const url = new URL(request.url)
  const raw = String(url.searchParams.get('mints') || url.searchParams.get('mint') || '').trim()
  if (!raw) {
    return jsonResponse({ ok: false, error: 'Missing mints query parameter' }, 400, { 'Cache-Control': 'no-store' })
  }

  const mints = Array.from(new Set(raw.split(',').map((s) => s.trim()).filter(isValidSolanaMint))).slice(0, 50)
  if (mints.length === 0) {
    return jsonResponse({ ok: false, error: 'No valid Solana mint pubkeys provided' }, 400, {
      'Cache-Control': 'no-store',
    })
  }

  const origin = env.PUBLIC_ORIGIN ? env.PUBLIC_ORIGIN.replace(/\/$/, '') : url.origin
  const cacheKey = new Request(`${origin}/api/token-meta?mints=${encodeURIComponent(mints.slice().sort().join(','))}`)
  const cfCache = getCfCache()

  if (cfCache) {
    try {
      const hit = await cfCache.match(cacheKey)
      if (hit) {
        const hdrs = new Headers(hit.headers)
        hdrs.set('X-Edge-Cache', 'HIT')
        return new Response(request.method === 'HEAD' ? null : hit.body, { status: hit.status, headers: hdrs })
      }
    } catch {}
  }

  const tokens = await resolveTokenMetadataBatch(env, mints, origin)
  const res = jsonResponse(
    {
      ok: true,
      count: Object.keys(tokens).length,
      tokens,
    },
    200,
    {
      'Cache-Control': CACHE_HEADER,
      'Access-Control-Allow-Origin': '*',
      'X-Content-Type-Options': 'nosniff',
      'X-Edge-Cache': 'MISS',
    },
  )

  if (cfCache) {
    try {
      await cfCache.put(cacheKey, res.clone())
    } catch {}
  }
  return res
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
