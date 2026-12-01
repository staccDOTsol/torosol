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
  const hash = extractMetaHash(request, params as Record<string, string>)
  if (!HASH_HEX_RE.test(hash)) {
    return jsonResponse({ error: 'Invalid metadata hash' }, 400)
  }

  // Serve directly from Cloudflare Edge Cache (0 DB / 0 DO reads after first hit!)
  const cfCache = typeof caches !== 'undefined' ? (caches as unknown as { default?: Cache }).default : null
  const cacheReq = new Request(`https://torosol.fun/__immutable_meta_v1/${hash}.json`)
  if (cfCache) {
    try {
      const edgeHit = await cfCache.match(cacheReq)
      if (edgeHit) return edgeHit
    } catch {}
  }

  const record = await loadHostedMetadata(env, hash, waitUntil)
  if (!record) {
    return jsonResponse({ error: 'Metadata not found' }, 404)
  }

  const resp = new Response(record.rawJson, {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
      'Access-Control-Allow-Origin': '*',
      ETag: `"${record.hash}"`,
    },
  })
  if (cfCache) {
    try {
      await cfCache.put(cacheReq, resp.clone())
    } catch {}
  }
  return resp
}

export const onRequestOptions: PagesFunction = async () => jsonResponse({}, 204)
