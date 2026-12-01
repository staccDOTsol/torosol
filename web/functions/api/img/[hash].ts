// GET /api/img/:hash
// Serves content-addressed hosted token images (PNG/JPEG/WEBP/GIF) with immutable caching
// and strict anti-XSS security headers (`X-Content-Type-Options: nosniff`, `sandbox` CSP).

import { jsonResponse, type WorkerEnv } from '../_shared'
import { HASH_HEX_RE, loadHostedMedia } from '../_mediaStore'

function extractHashParam(request: Request, params?: Record<string, string | string[]>): string {
  const fromParam = typeof params?.hash === 'string' ? params.hash : ''
  if (fromParam) return fromParam.replace(/\.(png|jpe?g|webp|gif)$/i, '').toLowerCase()
  const pathname = new URL(request.url).pathname
  const tail = pathname.startsWith('/api/img/')
    ? pathname.slice('/api/img/'.length)
    : pathname.startsWith('/api/media/')
      ? pathname.slice('/api/media/'.length)
      : ''
  return tail.replace(/\.(png|jpe?g|webp|gif)$/i, '').toLowerCase()
}

export const onRequestGet: PagesFunction<WorkerEnv> = async ({ request, env, params, waitUntil }) => {
  const hash = extractHashParam(request, params as Record<string, string>)
  if (!HASH_HEX_RE.test(hash)) {
    return jsonResponse({ error: 'Invalid image hash' }, 400)
  }

  // Serve directly from Cloudflare Edge Cache (0 DB / 0 DO reads after first hit!)
  const cfCache = typeof caches !== 'undefined' ? (caches as unknown as { default?: Cache }).default : null
  const cacheReq = new Request(`https://torosol.fun/__immutable_img_v1/${hash}`)
  if (cfCache) {
    try {
      const edgeHit = await cfCache.match(cacheReq)
      if (edgeHit) return edgeHit
    } catch {}
  }

  const media = await loadHostedMedia(env, hash, waitUntil)
  if (!media) {
    return jsonResponse({ error: 'Image not found' }, 404)
  }

  const body = new Uint8Array(media.data)
  const resp = new Response(body, {
    status: 200,
    headers: {
      'Content-Type': media.contentType,
      'Content-Length': String(media.bytes),
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'Access-Control-Allow-Origin': '*',
      ETag: `"${media.hash}"`,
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
