// POST /api/metadata/upload
// Accepts multipart/form-data OR application/json image + Token-2022 TokenMetadata fields.
// Enforces <= 1.5 MB cap, strict magic-byte MIME validation (PNG/JPG/WEBP/GIF ONLY - SVG rejected!),
// per-IP rate limiting, SHA-256 content addressing across R2 -> D1 -> Memory. ZERO KV writes!

import { base64ToBytes, jsonResponse, type WorkerEnv } from '../_shared'
import { isSafeExternalUrl } from '../_tokenMeta'
import {
  checkUploadRateLimit,
  detectImageMimeFromMagicBytes,
  MAX_IMAGE_BYTES,
  saveHostedMedia,
  saveHostedMetadata,
  sha256Hex,
  type AllowedImageMime,
  type TokenMetadataJson,
} from '../_mediaStore'

const BASE58_PUBKEY_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/

function cleanText(raw: unknown, maxLen: number): string {
  return String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .trim()
    .slice(0, maxLen)
}

function cleanSafeHttpsUrl(raw: unknown, maxLen = 200): string | undefined {
  const s = String(raw ?? '').trim().slice(0, maxLen)
  if (!s) return undefined
  if (s.startsWith('@') && s.length <= 64) return s
  try {
    const u = new URL(s.startsWith('http://') || s.startsWith('https://') ? s : `https://${s}`)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return undefined
    return u.toString()
  } catch {
    return undefined
  }
}

function normalizeAggroSlug(raw: unknown): 'chill' | 'balanced' | 'most-aggro' {
  const s = String(raw ?? '').trim().toLowerCase()
  if (s === 'chill' || s === '0') return 'chill'
  if (s === 'balanced' || s === '1') return 'balanced'
  return 'most-aggro'
}

function aggroLabel(slug: 'chill' | 'balanced' | 'most-aggro'): string {
  if (slug === 'chill') return 'Chill'
  if (slug === 'balanced') return 'Balanced'
  return 'MostAggro'
}

function decodeImageBase64Input(raw: string): Uint8Array {
  let b64 = raw.trim()
  const commaIdx = b64.indexOf(',')
  if (b64.startsWith('data:') && commaIdx > 0) {
    const header = b64.slice(0, commaIdx).toLowerCase()
    if (header.includes('svg') || header.includes('html') || header.includes('xml')) {
      throw new Error('Unsupported image format: SVG/XML uploads are blocked for security')
    }
    b64 = b64.slice(commaIdx + 1)
  }
  // Quick size pre-check before base64 decode (~4/3 expansion)
  if (b64.length > Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 128) {
    throw new Error('Image exceeds 1.5 MB hard size limit')
  }
  return base64ToBytes(b64)
}

export async function handleMetadataUpload(
  request: Request,
  env: WorkerEnv,
): Promise<Response> {
  const clientIp =
    request.headers.get('CF-Connecting-IP') ||
    request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ||
    'local'
  const rate = checkUploadRateLimit(clientIp)
  if (!rate.ok) {
    return jsonResponse(
      { error: 'Rate limit exceeded. Try again shortly.', retryAfterSec: rate.retryAfterSec },
      429,
      { 'Retry-After': String(rate.retryAfterSec) },
    )
  }

  const ct = (request.headers.get('Content-Type') || '').toLowerCase()
  let imageBytes: Uint8Array | null = null
  let fields: Record<string, unknown> = {}

  try {
    if (ct.includes('multipart/form-data')) {
      const form = await request.formData()
      const fileEntry = form.get('file') ?? form.get('image')
      if (fileEntry && typeof fileEntry !== 'string') {
        const blob = fileEntry as unknown as Blob
        if (blob.size > MAX_IMAGE_BYTES) {
          return jsonResponse({ error: 'Image exceeds 1.5 MB hard size limit' }, 413)
        }
        imageBytes = new Uint8Array(await blob.arrayBuffer())
      }

      const metaJsonRaw = form.get('metadata')
      if (typeof metaJsonRaw === 'string' && metaJsonRaw.trim()) {
        try {
          const parsedMeta = JSON.parse(metaJsonRaw)
          if (parsedMeta && typeof parsedMeta === 'object') {
            fields = { ...(parsedMeta as Record<string, unknown>) }
          }
        } catch {
          return jsonResponse({ error: 'Invalid metadata JSON field in form-data' }, 400)
        }
      }

      for (const key of [
        'name',
        'symbol',
        'description',
        'externalUrl',
        'twitter',
        'telegram',
        'website',
        'kind',
        'aggroPreset',
        'underlyingMint',
        'mint',
        'imageUrl',
        'fallbackImageUrl',
        'imageBase64',
        'imageDataUrl',
      ]) {
        const val = form.get(key)
        if (typeof val === 'string' && val.length > 0) fields[key] = val
      }

      if (!imageBytes && (typeof fields.imageBase64 === 'string' || typeof fields.imageDataUrl === 'string')) {
        imageBytes = decodeImageBase64Input(String(fields.imageBase64 || fields.imageDataUrl))
      }
    } else {
      const rawBuf = await request.arrayBuffer()
      if (rawBuf.byteLength === 0) {
        return jsonResponse({ error: 'Empty request body' }, 400)
      }
      if (rawBuf.byteLength > MAX_IMAGE_BYTES * 2) {
        return jsonResponse({ error: 'Request payload too large' }, 413)
      }
      const parsed = JSON.parse(new TextDecoder().decode(rawBuf))
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return jsonResponse({ error: 'Expected JSON object body' }, 400)
      }
      fields = parsed as Record<string, unknown>
      const rawImg = fields.imageBase64 ?? fields.imageDataUrl ?? fields.imageDataBase64
      if (typeof rawImg === 'string' && rawImg.trim()) {
        imageBytes = decodeImageBase64Input(rawImg)
      }
    }
  } catch (e: any) {
    const msg = String(e?.message || 'Malformed upload payload')
    return jsonResponse({ error: msg }, msg.includes('1.5 MB') ? 413 : 400)
  }

  // Optional: remote HTTPS imageUrl fetch (for pasted PNG/JPG/WebP/GIF URLs)
  let remoteHostedFallbackUrl = ''
  if ((!imageBytes || imageBytes.byteLength === 0) && typeof fields.imageUrl === 'string' && fields.imageUrl.trim()) {
    const candidate = fields.imageUrl.trim().slice(0, 500)
    if (isSafeExternalUrl(candidate)) {
      try {
        const imgRes = await fetch(candidate, {
          redirect: 'follow',
          headers: { Accept: 'image/gif,image/webp,image/png,image/jpeg,*/*;q=0.5', 'User-Agent': 'torosol-meta/1 (stacc-fleet)' },
          signal: AbortSignal.timeout(6_000),
        })
        if (imgRes.ok) {
          const ab = await imgRes.arrayBuffer()
          if (ab.byteLength > 0 && ab.byteLength <= MAX_IMAGE_BYTES) {
            const bytes = new Uint8Array(ab)
            if (detectImageMimeFromMagicBytes(bytes)) {
              imageBytes = bytes
            }
          } else if (ab.byteLength > MAX_IMAGE_BYTES) {
            return jsonResponse({ error: 'Remote image exceeds 1.5 MB hard size limit' }, 413)
          }
        }
      } catch {
        // Fall through to validation error below
      }
    }
  }
  if ((!imageBytes || imageBytes.byteLength === 0) && typeof fields.fallbackImageUrl === 'string') {
    const fb = fields.fallbackImageUrl.trim().slice(0, 300)
    if (fb.startsWith('https://torosol.fun/api/token-icon/') || fb.startsWith('https://torosol.fun/api/img/') || fb === 'https://torosol.fun/toro-logo.png') {
      remoteHostedFallbackUrl = fb
    }
  }

  if ((!imageBytes || imageBytes.byteLength === 0) && !remoteHostedFallbackUrl) {
    return jsonResponse({ error: 'Missing image file (PNG, JPEG, WEBP, or GIF up to 1.5 MB)' }, 400)
  }
  if (imageBytes && imageBytes.byteLength > MAX_IMAGE_BYTES) {
    return jsonResponse({ error: 'Image exceeds 1.5 MB hard size limit' }, 413)
  }

  let detectedMime: AllowedImageMime = 'image/png'
  if (imageBytes) {
    const checked = detectImageMimeFromMagicBytes(imageBytes)
    if (!checked) {
      return jsonResponse(
        { error: 'Unsupported or unsafe image format. Only PNG, JPEG, WEBP, and GIF magic bytes are allowed (SVG blocked).' },
        415,
      )
    }
    detectedMime = checked
  }

  const name = cleanText(fields.name, 64)
  const symbol = cleanText(fields.symbol, 16)
  const description = cleanText(fields.description, 400)
  if (!name || !symbol) {
    return jsonResponse({ error: 'Both name and symbol are required' }, 400)
  }

  const kind: 'lst' | 'wrap' = String(fields.kind || 'lst').toLowerCase() === 'wrap' ? 'wrap' : 'lst'
  const aggroPreset = normalizeAggroSlug(fields.aggroPreset)
  const underlyingMintRaw = cleanText(fields.underlyingMint, 48)
  const underlyingMint = underlyingMintRaw && BASE58_PUBKEY_RE.test(underlyingMintRaw) ? underlyingMintRaw : undefined
  const mintRaw = cleanText(fields.mint, 48)
  const mint = mintRaw && BASE58_PUBKEY_RE.test(mintRaw) ? mintRaw : undefined

  const origin = (env.PUBLIC_ORIGIN || 'https://torosol.fun').replace(/\/$/, '')
  const imageHash = imageBytes ? sha256Hex(imageBytes) : ''
  const imagePath = imageHash ? `/api/img/${imageHash}` : ''
  const imageUrl = imagePath ? `${origin}${imagePath}` : remoteHostedFallbackUrl

  const externalUrl =
    cleanSafeHttpsUrl(fields.externalUrl) ||
    (mint ? `${origin}/token/${mint}` : kind === 'wrap' ? `${origin}/wrap` : `${origin}/explore`)
  const twitter = cleanSafeHttpsUrl(fields.twitter)
  const telegram = cleanSafeHttpsUrl(fields.telegram)
  const website = cleanSafeHttpsUrl(fields.website) || externalUrl

  const extensions: Record<string, string> = { website }
  if (twitter) extensions.twitter = twitter
  if (telegram) extensions.telegram = telegram

  const metadata: TokenMetadataJson = {
    name,
    symbol,
    description:
      description ||
      `${name} (${symbol}) launched on torosol.fun. Every trade burns supply while the locked vault stays full.`,
    image: imageUrl,
    website,
    external_url: externalUrl,
    attributes: [
      {
        trait_type: 'Kind',
        value: kind === 'wrap' ? 'Up-Only Appreciating Wrapper' : 'Up-Only StakePool LST',
      },
      { trait_type: 'AggroPreset', value: aggroLabel(aggroPreset) },
      { trait_type: 'PairedAsset', value: 'toroSOL' },
      { trait_type: 'POLSplit', value: '60% Burn / 40% Add-Liq' },
      ...(underlyingMint ? [{ trait_type: 'UnderlyingMint', value: underlyingMint }] : []),
    ],
    ...(Object.keys(extensions).length > 0 ? { extensions } : {}),
    properties: {
      files: [{ uri: imageUrl, type: detectedMime }],
      category: 'image',
      toro: {
        kind,
        aggroPreset,
        ...(underlyingMint ? { underlyingMint } : {}),
        ...(mint ? { mint } : {}),
        pairedWith: 'toroSOL',
        polSplit: '60/40',
      },
    },
  }

  const rawJson = JSON.stringify(metadata)
  const metaHash = sha256Hex(new TextEncoder().encode(rawJson))
  const metadataPath = `/api/meta/${metaHash}.json`
  const metadataUrl = `${origin}${metadataPath}`
  const createdAt = new Date().toISOString()

  const mediaStorage = imageBytes
    ? await saveHostedMedia(env, {
        hash: imageHash,
        contentType: detectedMime,
        bytes: imageBytes.byteLength,
        data: imageBytes,
        createdAt,
      })
    : 'existing'

  await saveHostedMetadata(env, {
    hash: metaHash,
    imageHash,
    mint: mint ?? '',
    name,
    symbol,
    kind,
    aggroPreset,
    rawJson,
    metadata,
    createdAt,
  })

  return jsonResponse(
    {
      ok: true,
      hash: metaHash,
      imageHash,
      metaHash,
      imageUrl,
      metadataUrl,
      imagePath,
      metadataPath,
      contentType: detectedMime,
      bytes: imageBytes?.byteLength ?? 0,
      storage: mediaStorage,
      metadata,
    },
    200,
    {
      'X-RateLimit-Remaining': String(rate.remaining),
    },
  )
}

export const onRequestPost: PagesFunction<WorkerEnv> = async ({ request, env }) =>
  handleMetadataUpload(request, env)

export const onRequestOptions: PagesFunction = async () =>
  jsonResponse({}, 204, { 'Access-Control-Allow-Headers': 'Content-Type' })
