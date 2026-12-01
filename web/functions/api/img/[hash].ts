// GET /api/img/:hash
// Serves content-addressed hosted token images (PNG/JPEG/WEBP/GIF) with immutable caching
// and strict anti-XSS security headers (`X-Content-Type-Options: nosniff`, `sandbox` CSP).

import { jsonResponse, type WorkerEnv } from '../_shared'
import { HASH_HEX_RE, loadHostedMedia } from '../_mediaStore'

function extractHashParam(request: Request, params?: Record<string, string | string[]>): string {
  const fromParam = typeof params?.hash === 'string' ? params.hash : ''
  if (fromParam) return fromParam.replace(/\.(png|jpe?g|webp|gif)$/i, '').toLowerCase()
  const pathname = new URL(request.url).pathname
  const tail = pathname.startsWith('/api/img/') ? pathname.slice('/api/img/'.length) : ''
  return tail.replace(/\.(png|jpe?g|webp|gif)$/i, '').toLowerCase()
}

export const onRequestGet: PagesFunction<WorkerEnv> = async ({ request, env, params }) => {
  const hash = extractHashParam(request, params as Record<string, string>)
  if (!HASH_HEX_RE.test(hash)) {
    return jsonResponse({ error: 'Invalid image hash' }, 400)
  }

  const media = await loadHostedMedia(env, hash)
  if (!media) {
    return jsonResponse({ error: 'Image not found' }, 404)
  }

  const body = new Uint8Array(media.data)
  return new Response(body, {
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
}

export const onRequestOptions: PagesFunction = async () => jsonResponse({}, 204)
