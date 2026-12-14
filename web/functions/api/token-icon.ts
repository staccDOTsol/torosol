// GET /api/token-icon/:mint & GET /api/img-proxy?u=<url>
// Same-Origin Cloudflare Edge-Cached (`caches.default`) Token Icon & SSRF-Safe Image Proxy.
// Resolves real logos via DAS + T22 + Metaplex + Jupiter + Canonical URLs, proxies bytes
// through torosol.fun with strict HTTPS/private-IP SSRF guards and 2 MiB cap. ZERO KV writes!

import { ADDR, MONOLITH_BOOTSTRAPPED_ASSETS, jsonResponse, type WorkerEnv } from './_shared'
import {
  fetchProxiedImageBytes,
  isSafeExternalUrl,
  isValidSolanaMint,
  renderCandyFallbackSvg,
  resolveTokenMetadataBatch,
} from './_tokenMeta'
import { getIndexerStore } from './_indexerStore'
import { discoverLiveToroProtocolAssets } from './_protocolDiscovery'

const ICON_IMMUTABLE_CC = 'public, max-age=86400, s-maxage=604800, immutable'
const FALLBACK_SHORT_CC = 'public, max-age=300, s-maxage=300'

function getCfCache(): Cache | null {
  return typeof caches !== 'undefined' ? ((caches as unknown as { default?: Cache }).default ?? null) : null
}

function imageResponse(
  body: Uint8Array | string,
  contentType: string,
  cacheControl: string,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Cache-Control': cacheControl,
      'Access-Control-Allow-Origin': '*',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders,
    },
  })
}

export async function handleGetTokenIcon(
  request: Request,
  env: WorkerEnv & { ASSETS?: Fetcher },
  mintRaw: string,
): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
      },
    })
  }
  const mint = decodeURIComponent(mintRaw || '').replace(/\.(png|jpg|jpeg|webp|svg)$/i, '').trim()
  if (!isValidSolanaMint(mint)) {
    return jsonResponse({ ok: false, error: 'Invalid Solana mint pubkey' }, 400, { 'Cache-Control': 'no-store' })
  }

  const url = new URL(request.url)
  const origin = env.PUBLIC_ORIGIN ? env.PUBLIC_ORIGIN.replace(/\/$/, '') : url.origin
  const cacheKey = new Request(`${origin}/api/token-icon/${mint}`)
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

  const resolvedMap = await resolveTokenMetadataBatch(env, [mint], origin)
  const meta = resolvedMap[mint]
  let imageUrl = meta?.imageUrl ?? null
  let metaSource: string = meta?.source ?? 'fallback'

  // If this mint is a discovered WrapVault/LST without its own uploaded image,
  // inherit the underlying token's real logo (e.g. toroUSDC -> real USDC logo inside pink candy ring!)
  if (!imageUrl && mint !== ADDR.TORO_MINT) {
    try {
      const store = getIndexerStore(env)
      let storedAssets = await store.getAssets().catch(() => [])
      let hit = storedAssets.find((a) => a.mint === mint)
      if (!hit) {
        const boot = MONOLITH_BOOTSTRAPPED_ASSETS.find((b) => b.mint === mint)
        if (boot) {
          hit = { mint: boot.mint, underlyingMint: boot.underlyingMint, imageUrl: '' } as any
        }
      }
      if (!hit) {
        const disc = await discoverLiveToroProtocolAssets(env, store).catch(() => null)
        const dHit = disc?.assets?.find((a) => a.mint === mint)
        if (dHit) hit = dHit as any
      }
      if (hit?.imageUrl && hit.imageUrl.startsWith('http') && !hit.imageUrl.includes('/api/token-icon/')) {
        imageUrl = hit.imageUrl
        metaSource = 'indexer'
      } else if (hit?.underlyingMint && isValidSolanaMint(hit.underlyingMint)) {
        // Resolve recursive wrap underlying (e.g. toro2USDC -> toroUSDC -> USDC)
        let uMint = hit.underlyingMint
        const parentHit = storedAssets.find((a) => a.mint === uMint)
        if (parentHit?.underlyingMint && isValidSolanaMint(parentHit.underlyingMint)) {
          uMint = parentHit.underlyingMint
        }
        const underMap = await resolveTokenMetadataBatch(env, [uMint], origin)
        const underImg = underMap[uMint]?.imageUrl
        if (underImg) {
          imageUrl = underImg
          metaSource = `underlying:${underMap[uMint]!.source}`
        }
      }
    } catch {}
  }

  if (imageUrl) {
    const proxied = await fetchProxiedImageBytes(imageUrl, origin, env)
    if (proxied) {
      const res = imageResponse(proxied.bytes, proxied.contentType, ICON_IMMUTABLE_CC, {
        'X-Token-Meta-Source': metaSource,
        'X-Edge-Cache': 'MISS',
      })
      if (cfCache) {
        try {
          await cfCache.put(cacheKey, res.clone())
        } catch {}
      }
      return request.method === 'HEAD' ? new Response(null, { status: 200, headers: res.headers }) : res
    }
  }

  // Honest crisp candy SVG fallback ONLY when no image exists anywhere on-chain/DAS/URI
  const svg = renderCandyFallbackSvg(meta?.symbol || mint.slice(0, 3), mint)
  const fallbackRes = imageResponse(svg, 'image/svg+xml; charset=utf-8', FALLBACK_SHORT_CC, {
    'X-Icon-Fallback': '1',
    'X-Token-Meta-Source': metaSource,
    'X-Edge-Cache': 'MISS',
  })
  if (cfCache) {
    try {
      await cfCache.put(cacheKey, fallbackRes.clone())
    } catch {}
  }
  return request.method === 'HEAD' ? new Response(null, { status: 200, headers: fallbackRes.headers }) : fallbackRes
}

export async function handleGetImgProxy(
  request: Request,
  env: WorkerEnv & { ASSETS?: Fetcher },
): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
      },
    })
  }
  const url = new URL(request.url)
  const target = String(url.searchParams.get('u') || '').trim()
  if (!target) {
    return jsonResponse({ ok: false, error: 'Missing u query parameter' }, 400, { 'Cache-Control': 'no-store' })
  }
  const isSchemeAllowed = target.startsWith('ipfs://') || target.startsWith('ar://') || isSafeExternalUrl(target)
  if (!isSchemeAllowed) {
    return jsonResponse({ ok: false, error: 'Blocked URL scheme or private/loopback host' }, 400, {
      'Cache-Control': 'no-store',
    })
  }

  const origin = env.PUBLIC_ORIGIN ? env.PUBLIC_ORIGIN.replace(/\/$/, '') : url.origin
  const cacheKey = new Request(`${origin}/api/img-proxy?u=${encodeURIComponent(target)}`)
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

  const proxied = await fetchProxiedImageBytes(target, origin, env)
  if (!proxied) {
    return jsonResponse({ ok: false, error: 'Upstream image unavailable or invalid MIME' }, 502, {
      'Cache-Control': 'no-store',
    })
  }

  const res = imageResponse(proxied.bytes, proxied.contentType, ICON_IMMUTABLE_CC, {
    'X-Edge-Cache': 'MISS',
  })
  if (cfCache) {
    try {
      await cfCache.put(cacheKey, res.clone())
    } catch {}
  }
  return request.method === 'HEAD' ? new Response(null, { status: 200, headers: res.headers }) : res
}
