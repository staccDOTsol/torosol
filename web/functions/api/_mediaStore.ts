// Hosted Image & Spec-Compliant Token-2022 Metadata Store
// Security-hardened: strict magic-byte MIME validation (PNG/JPEG/WEBP/GIF ONLY; SVG/HTML hard-blocked!),
// <= 1.5 MB byte cap, per-IP sliding-window rate limiter, SHA-256 content-addressed storage across
// ToroIndexerDO SQLite (5M free writes/day, immune to D1 100k cap!) -> R2 (`TOROSOL_MEDIA`) ->
// D1 (`hosted_media` / `hosted_metadata`) -> Isolate Memory. ZERO KV writes!

import { ADDR, type WorkerEnv } from './_shared'
import { sha256Sync } from './_sol'

export const MAX_IMAGE_BYTES = 1_572_864 // 1.5 MiB exact
export const HASH_HEX_RE = /^[a-f0-9]{64}$/
export const CANONICAL_TOROSOL_AVATAR_URL = 'https://torosol.fun/toro-logo.png'
export const CANONICAL_TOROSOL_METADATA_URL = 'https://torosol.fun/toro.json'

export type AllowedImageMime = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'

export interface StoredMediaObject {
  hash: string
  contentType: AllowedImageMime
  bytes: number
  data: Uint8Array
  createdAt: string
}

export interface TokenMetadataJson {
  name: string
  symbol: string
  description: string
  image: string
  website?: string
  external_url: string
  attributes: Array<{ trait_type: string; value: string | number }>
  extensions?: Record<string, string>
  properties: {
    files: Array<{ uri: string; type: AllowedImageMime }>
    category: 'image'
    toro: {
      kind: 'lst' | 'wrap'
      aggroPreset: 'chill' | 'balanced' | 'most-aggro'
      underlyingMint?: string
      mint?: string
      pairedWith: 'toroSOL'
      polSplit: '60/40'
    }
  }
}

export interface StoredMetadataObject {
  hash: string
  imageHash: string
  mint: string
  name: string
  symbol: string
  kind: 'lst' | 'wrap'
  aggroPreset: 'chill' | 'balanced' | 'most-aggro'
  rawJson: string
  metadata: TokenMetadataJson
  createdAt: string
}

/**
 * Inspects binary magic bytes ONLY (ignores client-supplied Content-Type / filename!).
 * Explicitly blocks SVG, HTML, XML, JavaScript, and unknown payloads to eliminate stored-XSS vectors.
 */
export function detectImageMimeFromMagicBytes(bytes: Uint8Array): AllowedImageMime | null {
  if (!bytes || bytes.length < 12) return null

  // Reject any text/XML/SVG/HTML header prefix defensively
  const prefixAscii = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(64, bytes.length))).trimStart().toLowerCase()
  if (
    prefixAscii.startsWith('<svg') ||
    prefixAscii.startsWith('<?xml') ||
    prefixAscii.startsWith('<!doctype') ||
    prefixAscii.startsWith('<html') ||
    prefixAscii.startsWith('<script')
  ) {
    return null
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png'
  }

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }

  // GIF87a / GIF89a: 47 49 46 38 (37|39) 61
  if (
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return 'image/gif'
  }

  // WEBP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp'
  }

  return null
}

export function sha256Hex(bytes: Uint8Array): string {
  const digest = sha256Sync(bytes)
  let out = ''
  for (let i = 0; i < digest.length; i++) {
    out += digest[i]!.toString(16).padStart(2, '0')
  }
  return out
}

// ---------------------------------------------------------------------------
// Per-IP Sliding-Window Rate Limiter (In-Isolate Guard)
// ---------------------------------------------------------------------------

const RATE_WINDOW_MS = 10 * 60 * 1000 // 10 minutes
const RATE_MAX_UPLOADS = 30
const uploadRateBuckets = new Map<string, number[]>()

export function checkUploadRateLimit(clientKey: string, nowMs = Date.now()): { ok: boolean; remaining: number; retryAfterSec: number } {
  const key = clientKey || 'anon'
  const prev = (uploadRateBuckets.get(key) ?? []).filter((ts) => nowMs - ts < RATE_WINDOW_MS)
  if (prev.length >= RATE_MAX_UPLOADS) {
    const oldest = prev[0] ?? nowMs
    const retryAfterSec = Math.max(1, Math.ceil((oldest + RATE_WINDOW_MS - nowMs) / 1000))
    uploadRateBuckets.set(key, prev)
    return { ok: false, remaining: 0, retryAfterSec }
  }
  prev.push(nowMs)
  uploadRateBuckets.set(key, prev)
  if (uploadRateBuckets.size > 5_000) {
    const firstKey = uploadRateBuckets.keys().next().value
    if (firstKey) uploadRateBuckets.delete(firstKey)
  }
  return { ok: true, remaining: RATE_MAX_UPLOADS - prev.length, retryAfterSec: 0 }
}

export function resetMediaStoreForTest(): void {
  memMedia.clear()
  memMeta.clear()
  memMetaByMint.clear()
  resolvedUriImageCache.clear()
  uploadRateBuckets.clear()
  mediaD1CooldownUntil = 0
}

let mediaD1CooldownUntil = 0
function isMediaD1Available(env: WorkerEnv): boolean {
  return Boolean(env.TORO_DB) && Date.now() >= mediaD1CooldownUntil
}
function markMediaD1Error(err: unknown): void {
  const msg = String((err as { message?: string })?.message ?? err ?? '')
  if (msg.includes('7500') || msg.toLowerCase().includes('limit') || msg.toLowerCase().includes('exceeded')) {
    mediaD1CooldownUntil = Date.now() + 60_000
  }
}

// ---------------------------------------------------------------------------
// Tiered Storage: ToroIndexerDO SQLite (5M writes/day) -> R2 (`TOROSOL_MEDIA`) ->
// D1 (`hosted_media`/`hosted_metadata`, best-effort) -> Memory LRU. ZERO KV writes!
// ---------------------------------------------------------------------------

export type MediaStorageTier = 'do' | 'r2' | 'd1' | 'memory'

const MAX_MEM_MEDIA = 64
const MAX_MEM_META = 256
const memMedia = new Map<string, StoredMediaObject>()
const memMeta = new Map<string, StoredMetadataObject>()
const memMetaByMint = new Map<string, StoredMetadataObject>()

function getIndexerDoStub(env: WorkerEnv): DurableObjectStub | null {
  if (!env.TORO_INDEXER_DO) return null
  try {
    const id = env.TORO_INDEXER_DO.idFromName('global-hub')
    return env.TORO_INDEXER_DO.get(id)
  } catch {
    return null
  }
}

function putMemMedia(obj: StoredMediaObject): void {
  memMedia.set(obj.hash, obj)
  if (memMedia.size > MAX_MEM_MEDIA) {
    const first = memMedia.keys().next().value
    if (first) memMedia.delete(first)
  }
}

function putMemMeta(obj: StoredMetadataObject): void {
  memMeta.set(obj.hash, obj)
  if (obj.mint) memMetaByMint.set(obj.mint, obj)
  if (memMeta.size > MAX_MEM_META) {
    const first = memMeta.keys().next().value
    if (first) memMeta.delete(first)
  }
}

function hydrateMetadataRow(row: Record<string, unknown>, fallbackMint = ''): StoredMetadataObject | null {
  if (!row || typeof row.raw_json !== 'string') return null
  try {
    const metadata = JSON.parse(row.raw_json) as TokenMetadataJson
    return {
      hash: String(row.hash || ''),
      imageHash: String(row.image_hash || ''),
      mint: String(row.mint || fallbackMint),
      name: String(row.name || metadata.name || ''),
      symbol: String(row.symbol || metadata.symbol || ''),
      kind: (String(row.kind || 'lst') as 'lst' | 'wrap'),
      aggroPreset: (String(row.aggro_preset || 'most-aggro') as 'chill' | 'balanced' | 'most-aggro'),
      rawJson: row.raw_json,
      metadata,
      createdAt: String(row.created_at || ''),
    }
  } catch {
    return null
  }
}

export async function saveHostedMedia(
  env: WorkerEnv,
  obj: StoredMediaObject,
): Promise<MediaStorageTier> {
  putMemMedia(obj)
  let storage: MediaStorageTier = 'memory'

  // 1. Primary durable tier: ToroIndexerDO SQLite (5M free writes/day, never hits D1 100k cap!)
  const doStub = getIndexerDoStub(env)
  if (doStub) {
    try {
      const res = await doStub.fetch(`https://toro-do.internal/internal/media/${obj.hash}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-Content-Type': obj.contentType,
          'X-Created-At': obj.createdAt,
        },
        body: new Uint8Array(obj.data),
      })
      if (res.ok) storage = 'do'
    } catch {
      // Fall through cleanly to R2 / D1 / memory
    }
  }

  // 2. Co-primary durable object store: Cloudflare R2 (`TOROSOL_MEDIA`) if bound
  if (env.TOROSOL_MEDIA) {
    try {
      await env.TOROSOL_MEDIA.put(`img/${obj.hash}`, obj.data, {
        httpMetadata: {
          contentType: obj.contentType,
          cacheControl: 'public, max-age=31536000, immutable',
        },
        customMetadata: {
          bytes: String(obj.bytes),
          createdAt: obj.createdAt,
        },
      })
      if (storage === 'memory') storage = 'r2'
    } catch {
      // Retain DO / memory tier
    }
  }

  // 3. Best-effort D1 mirror (swallows free-tier 100k write-cap / 7500 errors cleanly)
  if (isMediaD1Available(env)) {
    try {
      await env.TORO_DB!
        .prepare(
          `INSERT OR IGNORE INTO hosted_media (hash, content_type, bytes, data, created_at)
           VALUES (?1, ?2, ?3, ?4, ?5)`,
        )
        .bind(obj.hash, obj.contentType, obj.bytes, obj.data, obj.createdAt)
        .run()
      if (storage === 'memory') storage = 'd1'
    } catch (err) {
      markMediaD1Error(err)
      // DO / R2 / memory fallback retained
    }
  }

  return storage
}

export async function loadHostedMedia(
  env: WorkerEnv,
  hash: string,
  waitUntil?: (p: Promise<unknown>) => void,
): Promise<StoredMediaObject | null> {
  if (!HASH_HEX_RE.test(hash)) return null

  const mem = memMedia.get(hash)
  if (mem) return mem

  // 1. Primary durable tier: ToroIndexerDO SQLite
  const doStub = getIndexerDoStub(env)
  if (doStub) {
    try {
      const res = await doStub.fetch(`https://toro-do.internal/internal/media/${hash}`, { method: 'GET' })
      if (res.ok) {
        const buf = new Uint8Array(await res.arrayBuffer())
        const mime = detectImageMimeFromMagicBytes(buf)
        if (mime) {
          const hydrated: StoredMediaObject = {
            hash,
            contentType: mime,
            bytes: buf.byteLength,
            data: buf,
            createdAt: res.headers.get('X-Created-At') ?? new Date().toISOString(),
          }
          putMemMedia(hydrated)
          return hydrated
        }
      }
    } catch {}
  }

  // 2. Cloudflare R2 (`TOROSOL_MEDIA`)
  if (env.TOROSOL_MEDIA) {
    try {
      const obj = await env.TOROSOL_MEDIA.get(`img/${hash}`)
      if (obj) {
        const buf = new Uint8Array(await obj.arrayBuffer())
        const mime = detectImageMimeFromMagicBytes(buf)
        if (mime) {
          const hydrated: StoredMediaObject = {
            hash,
            contentType: mime,
            bytes: buf.byteLength,
            data: buf,
            createdAt: obj.uploaded?.toISOString() ?? new Date().toISOString(),
          }
          putMemMedia(hydrated)
          return hydrated
        }
      }
    } catch {}
  }

  // 3. Cloudflare D1 read fallback (preserves all previously uploaded media & auto-migrates to DO SQLite!)
  if (isMediaD1Available(env)) {
    try {
      const row = await env.TORO_DB!
        .prepare('SELECT hash, content_type, bytes, data, created_at FROM hosted_media WHERE hash = ?1')
        .bind(hash)
        .first<{ hash: string; content_type: string; bytes: number; data: ArrayBuffer | Uint8Array | number[]; created_at: string }>()
      if (row && row.data) {
        const raw =
          row.data instanceof Uint8Array
            ? row.data
            : row.data instanceof ArrayBuffer
              ? new Uint8Array(row.data)
              : Uint8Array.from(row.data)
        const mime = detectImageMimeFromMagicBytes(raw)
        if (mime) {
          const hydrated: StoredMediaObject = {
            hash: row.hash,
            contentType: mime,
            bytes: raw.byteLength,
            data: raw,
            createdAt: row.created_at,
          }
          putMemMedia(hydrated)
          if (doStub) {
            const mirrorTask = doStub
              .fetch(`https://toro-do.internal/internal/media/${hydrated.hash}`, {
                method: 'PUT',
                headers: {
                  'Content-Type': 'application/octet-stream',
                  'X-Content-Type': hydrated.contentType,
                  'X-Created-At': hydrated.createdAt,
                },
                body: new Uint8Array(hydrated.data),
              })
              .catch(() => {})
            if (waitUntil) waitUntil(mirrorTask)
            else await mirrorTask
          }
          return hydrated
        }
      }
    } catch (err) {
      markMediaD1Error(err)
    }
  }

  return null
}

export async function saveHostedMetadata(
  env: WorkerEnv,
  obj: StoredMetadataObject,
): Promise<MediaStorageTier> {
  putMemMeta(obj)
  let storage: MediaStorageTier = 'memory'

  // 1. Primary durable tier: ToroIndexerDO SQLite (5M free writes/day!)
  const doStub = getIndexerDoStub(env)
  if (doStub) {
    try {
      const res = await doStub.fetch(`https://toro-do.internal/internal/meta/${obj.hash}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageHash: obj.imageHash,
          mint: obj.mint,
          name: obj.name,
          symbol: obj.symbol,
          kind: obj.kind,
          aggroPreset: obj.aggroPreset,
          rawJson: obj.rawJson,
          createdAt: obj.createdAt,
        }),
      })
      if (res.ok) storage = 'do'
    } catch {}
  }

  // 2. Co-primary Cloudflare R2 (`TOROSOL_MEDIA`)
  if (env.TOROSOL_MEDIA) {
    try {
      await env.TOROSOL_MEDIA.put(`meta/${obj.hash}.json`, obj.rawJson, {
        httpMetadata: {
          contentType: 'application/json; charset=utf-8',
          cacheControl: 'public, max-age=31536000, immutable',
        },
        customMetadata: {
          imageHash: obj.imageHash,
          mint: obj.mint,
          symbol: obj.symbol,
        },
      })
      if (storage === 'memory') storage = 'r2'
    } catch {}
  }

  // 3. Best-effort D1 mirror
  if (isMediaD1Available(env)) {
    try {
      await env.TORO_DB!
        .prepare(
          `INSERT OR IGNORE INTO hosted_metadata (hash, image_hash, mint, name, symbol, kind, aggro_preset, raw_json, created_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
        )
        .bind(
          obj.hash,
          obj.imageHash,
          obj.mint,
          obj.name,
          obj.symbol,
          obj.kind,
          obj.aggroPreset,
          obj.rawJson,
          obj.createdAt,
        )
        .run()
      if (storage === 'memory') storage = 'd1'
    } catch (err) {
      markMediaD1Error(err)
    }
  }

  return storage
}

export async function loadHostedMetadata(
  env: WorkerEnv,
  hash: string,
  waitUntil?: (p: Promise<unknown>) => void,
): Promise<StoredMetadataObject | null> {
  if (!HASH_HEX_RE.test(hash)) return null

  const mem = memMeta.get(hash)
  if (mem) return mem

  // 1. Primary durable tier: ToroIndexerDO SQLite
  const doStub = getIndexerDoStub(env)
  if (doStub) {
    try {
      const res = await doStub.fetch(`https://toro-do.internal/internal/meta/${hash}`, { method: 'GET' })
      if (res.ok) {
        const row = (await res.json()) as Record<string, unknown>
        const hydrated = hydrateMetadataRow(row)
        if (hydrated) {
          putMemMeta(hydrated)
          return hydrated
        }
      }
    } catch {}
  }

  // 2. Cloudflare R2 (`TOROSOL_MEDIA`)
  if (env.TOROSOL_MEDIA) {
    try {
      const obj = await env.TOROSOL_MEDIA.get(`meta/${hash}.json`)
      if (obj) {
        const rawJson = await obj.text()
        const metadata = JSON.parse(rawJson) as TokenMetadataJson
        const hydrated: StoredMetadataObject = {
          hash,
          imageHash: obj.customMetadata?.imageHash || '',
          mint: obj.customMetadata?.mint || '',
          name: metadata.name,
          symbol: metadata.symbol,
          kind: metadata.properties?.toro?.kind ?? 'lst',
          aggroPreset: metadata.properties?.toro?.aggroPreset ?? 'most-aggro',
          rawJson,
          metadata,
          createdAt: obj.uploaded?.toISOString() ?? new Date().toISOString(),
        }
        putMemMeta(hydrated)
        return hydrated
      }
    } catch {}
  }

  // 3. Cloudflare D1 read fallback (auto-migrates to ToroIndexerDO SQLite on read!)
  if (isMediaD1Available(env)) {
    try {
      const row = await env.TORO_DB!
        .prepare(
          'SELECT hash, image_hash, mint, name, symbol, kind, aggro_preset, raw_json, created_at FROM hosted_metadata WHERE hash = ?1',
        )
        .bind(hash)
        .first<Record<string, unknown>>()
      const hydrated = row ? hydrateMetadataRow(row) : null
      if (hydrated) {
        putMemMeta(hydrated)
        if (doStub) {
          const mirrorTask = doStub
            .fetch(`https://toro-do.internal/internal/meta/${hydrated.hash}`, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                imageHash: hydrated.imageHash,
                mint: hydrated.mint,
                name: hydrated.name,
                symbol: hydrated.symbol,
                kind: hydrated.kind,
                aggroPreset: hydrated.aggroPreset,
                rawJson: hydrated.rawJson,
                createdAt: hydrated.createdAt,
              }),
            })
            .catch(() => {})
          if (waitUntil) waitUntil(mirrorTask)
          else await mirrorTask
        }
        return hydrated
      }
    } catch (err) {
      markMediaD1Error(err)
    }
  }

  return null
}

export async function loadHostedMetadataByMint(
  env: WorkerEnv,
  mint: string,
): Promise<StoredMetadataObject | null> {
  if (!mint) return null
  const mem = memMetaByMint.get(mint)
  if (mem) return mem

  // 1. ToroIndexerDO SQLite
  const doStub = getIndexerDoStub(env)
  if (doStub) {
    try {
      const res = await doStub.fetch(
        `https://toro-do.internal/internal/meta-by-mint/${encodeURIComponent(mint)}`,
        { method: 'GET' },
      )
      if (res.ok) {
        const row = (await res.json()) as Record<string, unknown>
        const hydrated = hydrateMetadataRow(row, mint)
        if (hydrated) {
          putMemMeta(hydrated)
          return hydrated
        }
      }
    } catch {}
  }

  // 2. D1 read fallback
  if (isMediaD1Available(env)) {
    try {
      const row = await env.TORO_DB!
        .prepare(
          `SELECT hash, image_hash, mint, name, symbol, kind, aggro_preset, raw_json, created_at
           FROM hosted_metadata
           WHERE mint = ?1
           ORDER BY created_at DESC
           LIMIT 1`,
        )
        .bind(mint)
        .first<Record<string, unknown>>()
      const hydrated = row ? hydrateMetadataRow(row, mint) : null
      if (hydrated) {
        putMemMeta(hydrated)
        return hydrated
      }
    } catch (err) {
      markMediaD1Error(err)
    }
  }

  return null
}

// ---------------------------------------------------------------------------
// On-Chain TokenMetadata.uri -> Real Avatar Image URL Resolution
// ---------------------------------------------------------------------------

const DIRECT_IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif)(\?.*)?$/i
const CANONICAL_TORO_META_RE = /^(?:https:\/\/torosol\.fun)?\/toro\.json(?:[?#].*)?$/i
const SAME_ORIGIN_META_RE = /\/api\/meta\/([a-f0-9]{64})(?:\.json)?(?:[?#].*)?$/i
const SAME_ORIGIN_IMG_RE = /\/api\/(?:img|media)\/([a-f0-9]{64})(?:\.(?:png|jpe?g|webp|gif))?(?:[?#].*)?$/i
const OG_BANNER_PATH_RE = /(?:^|\/)(?:og-torosol\.png|api\/og\/)/i

const URI_IMAGE_OK_TTL_MS = 10 * 60 * 1000 // 10 minutes
const URI_IMAGE_MISS_TTL_MS = 60 * 1000 // 60 seconds
const MAX_REMOTE_METADATA_BYTES = 65_536
const resolvedUriImageCache = new Map<string, { url: string; at: number }>()

function isBlockedPrivateOrLocalHost(hostnameRaw: string): boolean {
  const host = hostnameRaw.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (!host || !host.includes('.')) return true
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.arpa') ||
    host === 'metadata.google.internal' ||
    host === 'host.docker.internal'
  ) {
    return true
  }
  // Block IPv6 literals (loopback ::1, link-local fe80::, ULA fc00::/7, IPv4-mapped ::ffff:, etc.)
  if (host.includes(':')) return true
  // Block numeric/hex/octal obfuscated IPv4 or RFC1918/loopback/link-local/CGNAT/multicast/reserved ranges
  if (/^(?:0x[0-9a-f]+|\d+)$/i.test(host)) return true
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])]
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19))
    ) {
      return true
    }
  }
  return false
}

/**
 * Strict SSRF guard for server-side off-origin metadata fetches:
 * HTTPS-only, default port 443, zero userinfo credentials, blocks RFC1918/loopback/link-local/IPv6/self-origin.
 */
export function isSafePublicHttpsUrl(rawUrl: string, selfHost?: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'https:') return false
    if (parsed.username || parsed.password) return false
    if (parsed.port && parsed.port !== '443') return false
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
    if (isBlockedPrivateOrLocalHost(host)) return false
    const normSelf = (selfHost || '').toLowerCase().replace(/\.$/, '')
    if (normSelf && (host === normSelf || host.endsWith(`.${normSelf}`))) return false
    if (host === 'torosol.fun' || host.endsWith('.torosol.fun')) return false
    return true
  } catch {
    return false
  }
}

/**
 * Streams a Response body via ReadableStream getReader() with a hard byte cap so hostile/giant
 * remote payloads cannot OOM the Worker isolate before length checks.
 */
export async function readResponseTextCapped(res: Response, maxBytes = MAX_REMOTE_METADATA_BYTES): Promise<string | null> {
  const clHeader = res.headers.get('Content-Length')
  if (clHeader !== null) {
    const cl = Number(clHeader)
    if (Number.isFinite(cl) && cl > maxBytes) {
      try {
        await res.body?.cancel()
      } catch {}
      return null
    }
  }
  if (!res.body) return ''
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        return null
      }
      chunks.push(value)
    }
  } catch {
    return null
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) {
    merged.set(c, offset)
    offset += c.byteLength
  }
  return new TextDecoder().decode(merged)
}

function normalizeSafeMediaUrl(raw: unknown): string {
  let s = String(raw ?? '').trim()
  if (!s) return ''
  if (s.startsWith('ipfs://')) {
    s = `https://ipfs.io/ipfs/${s.slice('ipfs://'.length).replace(/^ipfs\//, '')}`
  }
  if (s.startsWith('/api/img/') || s.startsWith('/api/media/')) {
    return s
  }
  if (!/^https:\/\//i.test(s)) return ''
  try {
    const parsed = new URL(s)
    if (parsed.protocol !== 'https:') return ''
    if (parsed.username || parsed.password) return ''
    if (parsed.port && parsed.port !== '443') return ''
    if (isBlockedPrivateOrLocalHost(parsed.hostname)) return ''
    if (/\.svg(\?|$)/i.test(parsed.pathname)) return ''
    return parsed.toString()
  } catch {
    return ''
  }
}

/**
 * Strips wide 1200x630 OG banners (`/og-torosol.png`, `/api/og/*`) so they NEVER masquerade
 * as circular/square token avatars. Returns the canonical square bull logo ONLY for `toroSOL`.
 */
export function sanitizeTokenAvatarUrl(rawUrl: string | undefined | null, mint?: string): string {
  const safe = normalizeSafeMediaUrl(rawUrl)
  if (safe && !OG_BANNER_PATH_RE.test(safe)) {
    return safe
  }
  if (mint === ADDR.TORO_MINT) {
    return CANONICAL_TOROSOL_AVATAR_URL
  }
  return ''
}

/**
 * Resolves a token's real avatar URL from its on-chain Token-2022 `TokenMetadata.uri` (and/or mint):
 *   1. Direct `/api/img/<hash>` or `.png/.jpg/.webp/.gif` URL -> returned immediately
 *   2. Hosted `/api/meta/<64-hex>.json` -> zero-hop `loadHostedMetadata(env, hash)` (DO/R2/D1/mem)
 *   3. Off-origin HTTPS/IPFS Metaplex JSON -> fast `2.5s` fetch extracting `json.image` (cached 10m)
 *   4. Mint lookup fallback in `loadHostedMetadataByMint(env, mint)`
 */
export async function resolveImageUrlFromMetadataUri(
  env: WorkerEnv,
  metadataUri: string | undefined | null,
  mint?: string,
): Promise<string> {
  const origin = (env.PUBLIC_ORIGIN || 'https://torosol.fun').replace(/\/$/, '')
  const trimmed = String(metadataUri ?? '').trim()

  if (trimmed) {
    // 0. Zero-hop canonical self-hosted flagship toroSOL metadata URI (`/toro.json`)
    if (CANONICAL_TORO_META_RE.test(trimmed)) {
      return CANONICAL_TOROSOL_AVATAR_URL
    }

    // 1. Direct hosted image route or direct raster image URL
    if (SAME_ORIGIN_IMG_RE.test(trimmed) || DIRECT_IMAGE_EXT_RE.test(trimmed)) {
      const safe = sanitizeTokenAvatarUrl(trimmed, mint)
      if (safe) return safe
    }

    // 2. Zero-hop hosted metadata JSON lookup (`/api/meta/<64-hex>.json`)
    const metaMatch = trimmed.match(SAME_ORIGIN_META_RE)
    if (metaMatch?.[1]) {
      const metaHash = metaMatch[1].toLowerCase()
      const hosted = await loadHostedMetadata(env, metaHash).catch(() => null)
      if (hosted) {
        const fromMeta = sanitizeTokenAvatarUrl(
          hosted.metadata?.image || (hosted.imageHash ? `${origin}/api/img/${hosted.imageHash}` : ''),
          mint,
        )
        if (fromMeta) return fromMeta
      }
    }

    // 3. Cached or fast off-origin HTTPS / IPFS JSON fetch (strict SSRF guard + no redirects + 65KB stream cap).
    // Strictly pinned immutable /api/meta/<64-hex> content-addressed JSON is also permitted on cold local miss.
    const normalizedUri = normalizeSafeMediaUrl(trimmed)
    let selfHost = ''
    try {
      selfHost = new URL(origin).hostname
    } catch {}
    const isPinnedImmutableMeta = /^https:\/\/torosol\.fun\/api\/meta\/[a-f0-9]{64}(?:\.json)?$/i.test(normalizedUri)
    if (normalizedUri && (isSafePublicHttpsUrl(normalizedUri, selfHost) || isPinnedImmutableMeta)) {
      const now = Date.now()
      const cached = resolvedUriImageCache.get(normalizedUri)
      if (cached) {
        const ttl = cached.url ? URI_IMAGE_OK_TTL_MS : URI_IMAGE_MISS_TTL_MS
        if (now - cached.at < ttl) {
          return cached.url || (mint === ADDR.TORO_MINT ? CANONICAL_TOROSOL_AVATAR_URL : '')
        }
      }

      let resolved = ''
      try {
        const res = await fetch(normalizedUri, {
          method: 'GET',
          redirect: 'error',
          headers: { Accept: 'application/json, image/*;q=0.8' },
          signal: AbortSignal.timeout(2_500),
        })
        if (res.ok) {
          const ct = (res.headers.get('Content-Type') || '').toLowerCase()
          if (ct.startsWith('image/') && !ct.includes('svg')) {
            try {
              await res.body?.cancel()
            } catch {}
            resolved = sanitizeTokenAvatarUrl(normalizedUri, mint)
          } else {
            const text = await readResponseTextCapped(res, MAX_REMOTE_METADATA_BYTES)
            if (text !== null && text.length > 0) {
              const parsed = JSON.parse(text) as { image?: unknown; properties?: { files?: Array<{ uri?: unknown }> } }
              const candidate =
                typeof parsed?.image === 'string'
                  ? parsed.image
                  : typeof parsed?.properties?.files?.[0]?.uri === 'string'
                    ? parsed.properties.files[0].uri
                    : ''
              resolved = sanitizeTokenAvatarUrl(candidate, mint)
            }
          }
        }
      } catch {
        resolved = ''
      }

      resolvedUriImageCache.set(normalizedUri, { url: resolved, at: now })
      if (resolvedUriImageCache.size > 512) {
        const first = resolvedUriImageCache.keys().next().value
        if (first) resolvedUriImageCache.delete(first)
      }
      if (resolved) return resolved
    }
  }

  // 4. Mint-keyed hosted metadata fallback
  if (mint) {
    const byMint = await loadHostedMetadataByMint(env, mint).catch(() => null)
    if (byMint) {
      const fromMint = sanitizeTokenAvatarUrl(
        byMint.metadata?.image || (byMint.imageHash ? `${origin}/api/img/${byMint.imageHash}` : ''),
        mint,
      )
      if (fromMint) return fromMint
    }
  }

  return mint === ADDR.TORO_MINT ? CANONICAL_TOROSOL_AVATAR_URL : ''
}
