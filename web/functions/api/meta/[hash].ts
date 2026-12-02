// GET /api/meta/:hash.json (also accepts /api/meta/:hash)
// Serves immutable Metaplex + Solana Token-2022 TokenMetadata JSON.

import { jsonResponse, type WorkerEnv } from '../_shared'
import { HASH_HEX_RE, loadHostedMetadata } from '../_mediaStore'

function extractMetaHash(request: Request, params?: Record<string, string | string[]>): string {
  const fromParam = typeof params?.hash === 'string' ? params.hash : ''
  if (fromParam) return fromParam.replace(/\.json$/i, '').toLowerCase()
  const pathname = new URL(request.url).pathname
  const tail = pathname.startsWith('/api/meta/') ? pathname.slice('/api/meta/'.length) : ''
  return tail.replace(/\.json$/i, '').toLowerCase()
}

export const onRequestGet: PagesFunction<WorkerEnv> = async ({ request, env, params, waitUntil }) => {
  const isHead = request.method === 'HEAD'
  const hash = extractMetaHash(request, params as Record<string, string>)
  if (!HASH_HEX_RE.test(hash)) {
    const errRes = jsonResponse({ error: 'Invalid metadata hash' }, 400)
    return isHead ? new Response(null, { status: 400, headers: errRes.headers }) : errRes
  }

  // Serve directly from Cloudflare Edge Cache (0 DB / 0 DO reads after first hit!)
  const cfCache = typeof caches !== 'undefined' ? (caches as unknown as { default?: Cache }).default : null
  const cacheReq = new Request(`https://torosol.fun/__immutable_meta_v2/${hash}.json`)
  if (cfCache) {
    try {
      const edgeHit = await cfCache.match(cacheReq)
      if (edgeHit) {
        return isHead ? new Response(null, { status: edgeHit.status, headers: edgeHit.headers }) : edgeHit
      }
    } catch {}
  }

  const record = await loadHostedMetadata(env, hash, waitUntil)
  if (!record) {
    const notFound = jsonResponse({ error: 'Metadata not found' }, 404)
    return isHead ? new Response(null, { status: 404, headers: notFound.headers }) : notFound
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'public, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'cross-origin',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Accept',
    ETag: `"${record.hash}"`,
  }
  const resp = new Response(record.rawJson, { status: 200, headers })
  if (cfCache) {
    try {
      await cfCache.put(cacheReq, resp.clone())
    } catch {}
  }
  return isHead ? new Response(null, { status: 200, headers }) : resp
}

export const onRequestHead: PagesFunction<WorkerEnv> = onRequestGet

export const onRequestOptions: PagesFunction = async () =>
  jsonResponse({}, 204, {
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Accept',
  })
