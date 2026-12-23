import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, test } from 'bun:test'
import { ADDR, bytesToBase64, type WorkerEnv } from '../functions/api/_shared'
import {
  CANONICAL_TOROSOL_AVATAR_URL,
  CANONICAL_TOROSOL_METADATA_URL,
  detectImageMimeFromMagicBytes,
  resetMediaStoreForTest,
  resolveImageUrlFromMetadataUri,
  sanitizeTokenAvatarUrl,
} from '../functions/api/_mediaStore'
import { INITIAL_TOROSOL_ASSET, resetMemoryIndexerStoreForTest } from '../functions/api/_indexerStore'
import { handleMetadataUpload } from '../functions/api/metadata/upload'
import {
  onRequestGet as metaGet,
  onRequestHead as metaHead,
  onRequestOptions as metaOptions,
} from '../functions/api/meta/[hash]'
import {
  onRequestGet as imgGet,
  onRequestHead as imgHead,
  onRequestOptions as imgOptions,
} from '../functions/api/img/[hash]'
import { buildLlmsTxt, handleSitemapRoute } from '../functions/api/agentDiscovery'

const WEB_ROOT = path.resolve(import.meta.dir, '..')
const PUBLIC_DIR = path.join(WEB_ROOT, 'public')
const FUNCTIONS_DIR = path.join(WEB_ROOT, 'functions')

const VALID_PNG_BYTES = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
])

function createZeroWriteTrapKv(): { kv: KVNamespace; writes: number } {
  const tracker = { writes: 0 }
  const kv = {
    get: async () => null,
    getWithMetadata: async () => ({ value: null, metadata: null, cacheStatus: null }),
    list: async () => ({ keys: [], list_complete: true, cacheStatus: null }),
    put: async () => {
      tracker.writes++
      throw new Error('FORBIDDEN KV WRITE DETECTED!')
    },
    delete: async () => {
      tracker.writes++
      throw new Error('FORBIDDEN KV DELETE DETECTED!')
    },
  } as unknown as KVNamespace
  return {
    kv,
    get writes() {
      return tracker.writes
    },
  }
}

function collectFilesRecursive(dir: string): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...collectFilesRecursive(full))
    else out.push(full)
  }
  return out
}

beforeEach(() => {
  resetMediaStoreForTest()
  resetMemoryIndexerStoreForTest()
})

describe('Self-Hosted toroSOL Logo PNG, toro.json & Static Asset Headers', () => {
  test('public/toro-logo.png is a valid 512x512 PNG with proper magic bytes and size', () => {
    const logoPath = path.join(PUBLIC_DIR, 'toro-logo.png')
    expect(fs.existsSync(logoPath)).toBe(true)
    const raw = new Uint8Array(fs.readFileSync(logoPath))
    expect(raw.byteLength).toBeGreaterThan(10_000)
    expect(raw.byteLength).toBeLessThan(500_000)
    expect(detectImageMimeFromMagicBytes(raw)).toBe('image/png')

    // Verify PNG IHDR chunk dimensions are square 512x512
    const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
    const ihdrTag = new TextDecoder('ascii').decode(raw.subarray(12, 16))
    expect(ihdrTag).toBe('IHDR')
    expect(dv.getUint32(16, false)).toBe(512)
    expect(dv.getUint32(20, false)).toBe(512)
  })

  test('public/toro.json is spec-compliant, self-hosted, non-stale, and zero-Imgur / zero-em-dash', () => {
    const jsonPath = path.join(PUBLIC_DIR, 'toro.json')
    expect(fs.existsSync(jsonPath)).toBe(true)
    const rawText = fs.readFileSync(jsonPath, 'utf8')
    expect(rawText).not.toMatch(/[\u2014\u2013]/)
    expect(rawText).not.toContain('imgur.com')
    expect(rawText).not.toContain('vAs7XNs')
    expect(rawText).not.toContain('/Users/')
    expect(rawText).not.toMatch(/\b2%\b/)

    const parsed = JSON.parse(rawText) as {
      name: string
      symbol: string
      description: string
      image: string
      website: string
      external_url: string
      extensions: Record<string, string>
      properties: { files: Array<{ uri: string; type: string }>; category: string }
      tags: string[]
    }

    expect(parsed.name).toBe('toroSOL')
    expect(parsed.symbol).toBe('toroSOL')
    expect(parsed.image).toBe('https://torosol.fun/toro-logo.png')
    expect(parsed.website).toBe('https://torosol.fun/')
    expect(parsed.external_url).toBe('https://torosol.fun/')
    expect(parsed.extensions.website).toBe('https://torosol.fun/')
    expect(parsed.extensions.twitter).toBe('https://x.com/staccoverflow')
    expect(parsed.extensions.github).toBe('https://github.com/staccDOTsol/torosol')
    const rootToroJson = path.resolve(WEB_ROOT, '..', 'toro.json')
    if (fs.existsSync(rootToroJson)) {
      expect(JSON.parse(fs.readFileSync(rootToroJson, 'utf8'))).toEqual(parsed)
    }
    expect(parsed.properties.category).toBe('image')
    expect(parsed.properties.files[0]).toEqual({
      uri: 'https://torosol.fun/toro-logo.png',
      type: 'image/png',
    })
    expect(parsed.description).toContain('dynamic epoch-scheduled transfer-fee')
    expect(parsed.tags).toContain('token-2022')
    expect(parsed.tags).toContain('lst')
  })

  test('public/_headers serves CORS, CORP, nosniff, and exact MIME types for /toro.json and /toro-logo.png', () => {
    const headersPath = path.join(PUBLIC_DIR, '_headers')
    expect(fs.existsSync(headersPath)).toBe(true)
    const text = fs.readFileSync(headersPath, 'utf8')
    expect(text).toContain('/toro.json')
    expect(text).toContain('Content-Type: application/json; charset=utf-8')
    expect(text).toContain('/toro-logo.png')
    expect(text).toContain('Content-Type: image/png')
    expect(text).toContain('Access-Control-Allow-Origin: *')
    expect(text).toContain('Cross-Origin-Resource-Policy: cross-origin')
    expect(text).toContain('X-Content-Type-Options: nosniff')
  })

  test('functions/ and public/ contain zero Imgur URLs and canonical toroSOL constants point to torosol.fun', async () => {
    expect(CANONICAL_TOROSOL_AVATAR_URL).toBe('https://torosol.fun/toro-logo.png')
    expect(CANONICAL_TOROSOL_METADATA_URL).toBe('https://torosol.fun/toro.json')
    expect(INITIAL_TOROSOL_ASSET.imageUrl).toBe('https://torosol.fun/toro-logo.png')
    expect(INITIAL_TOROSOL_ASSET.metadataUrl).toBe('https://torosol.fun/toro.json')

    expect(sanitizeTokenAvatarUrl('https://torosol.fun/toro-logo.png', ADDR.TORO_MINT)).toBe(
      'https://torosol.fun/toro-logo.png',
    )
    expect(sanitizeTokenAvatarUrl('https://torosol.fun/og-torosol.png', ADDR.TORO_MINT)).toBe(
      'https://torosol.fun/toro-logo.png',
    )

    const trap = createZeroWriteTrapKv()
    const env: WorkerEnv = { TOROSOL_KV: trap.kv, PUBLIC_ORIGIN: 'https://torosol.fun' }
    // Zero-hop self-hosted toro.json resolution works even without mint argument and with 0 network/KV writes!
    expect(await resolveImageUrlFromMetadataUri(env, 'https://torosol.fun/toro.json')).toBe(
      'https://torosol.fun/toro-logo.png',
    )
    expect(await resolveImageUrlFromMetadataUri(env, '/toro.json')).toBe(
      'https://torosol.fun/toro-logo.png',
    )
    expect(trap.writes).toBe(0)

    const files = [...collectFilesRecursive(FUNCTIONS_DIR), path.join(PUBLIC_DIR, 'toro.json')]
    for (const file of files) {
      if (!file.endsWith('.ts') && !file.endsWith('.json')) continue
      const content = fs.readFileSync(file, 'utf8')
      expect(content).not.toContain('i.imgur.com')
      expect(content).not.toContain('vAs7XNs')
    }
  })
})

describe('Token Indexer Compatibility (Python-urllib, HEAD, OPTIONS, Default Website Extension, 0 KV Writes)', () => {
  test('/api/meta/:hash.json and /api/img/:hash serve HTTP 200 to Python-urllib and HEAD/OPTIONS with 0 KV writes', async () => {
    const trap = createZeroWriteTrapKv()
    const env: WorkerEnv = { TOROSOL_KV: trap.kv, PUBLIC_ORIGIN: 'https://torosol.fun' }

    const upRes = await handleMetadataUpload(
      new Request('https://torosol.fun/api/metadata/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.10' },
        body: JSON.stringify({
          name: 'Indexer Test LST',
          symbol: 'IDXSOL',
          description: 'Self-hosted metadata test',
          kind: 'lst',
          aggroPreset: 'balanced',
          imageBase64: `data:image/png;base64,${bytesToBase64(VALID_PNG_BYTES)}`,
        }),
      }),
      env,
    )
    expect(upRes.status).toBe(200)
    const uploaded = (await upRes.json()) as {
      imageHash: string
      metaHash: string
      imageUrl: string
      metadataUrl: string
      metadata: { website?: string; external_url: string; extensions?: Record<string, string> }
    }

    // Newly uploaded metadata always populates website + extensions.website so Jupiter/GeckoTerminal never show website=None
    expect(uploaded.metadata.website).toBe('https://torosol.fun/explore')
    expect(uploaded.metadata.extensions?.website).toBe('https://torosol.fun/explore')

    const indexerUserAgents = [
      'Python-urllib/3.11',
      'Python-urllib/3.12',
      'python-requests/2.31.0',
      'Go-http-client/1.1',
      'node-fetch/3.3.2',
      '',
    ]

    for (const ua of indexerUserAgents) {
      const headers = ua ? { 'User-Agent': ua } : undefined
      const metaRes = await metaGet({
        request: new Request(`https://torosol.fun/api/meta/${uploaded.metaHash}.json`, { headers }),
        env,
        params: { hash: `${uploaded.metaHash}.json` },
      } as any)
      expect(metaRes.status).toBe(200)
      expect(metaRes.headers.get('Content-Type')).toContain('application/json')
      expect(metaRes.headers.get('Access-Control-Allow-Origin')).toBe('*')
      expect(metaRes.headers.get('Cross-Origin-Resource-Policy')).toBe('cross-origin')
      expect(metaRes.headers.get('X-Content-Type-Options')).toBe('nosniff')
      const body = (await metaRes.json()) as { image: string; extensions?: Record<string, string> }
      expect(body.image).toBe(uploaded.imageUrl)
      expect(body.extensions?.website).toBe('https://torosol.fun/explore')

      const imgRes = await imgGet({
        request: new Request(`https://torosol.fun/api/img/${uploaded.imageHash}`, { headers }),
        env,
        params: { hash: uploaded.imageHash },
      } as any)
      expect(imgRes.status).toBe(200)
      expect(imgRes.headers.get('Content-Type')).toBe('image/png')
      expect(imgRes.headers.get('Access-Control-Allow-Origin')).toBe('*')
      expect(imgRes.headers.get('Cross-Origin-Resource-Policy')).toBe('cross-origin')
    }

    // Verify HEAD and OPTIONS handlers cleanly return empty body + headers
    const metaHeadRes = await metaHead({
      request: new Request(`https://torosol.fun/api/meta/${uploaded.metaHash}.json`, {
        method: 'HEAD',
        headers: { 'User-Agent': 'Python-urllib/3.11' },
      }),
      env,
      params: { hash: `${uploaded.metaHash}.json` },
    } as any)
    expect(metaHeadRes.status).toBe(200)
    expect(metaHeadRes.headers.get('Content-Type')).toContain('application/json')
    expect(await metaHeadRes.text()).toBe('')

    const imgHeadRes = await imgHead({
      request: new Request(`https://torosol.fun/api/img/${uploaded.imageHash}`, {
        method: 'HEAD',
        headers: { 'User-Agent': 'Python-urllib/3.11' },
      }),
      env,
      params: { hash: uploaded.imageHash },
    } as any)
    expect(imgHeadRes.status).toBe(200)
    expect(imgHeadRes.headers.get('Content-Type')).toBe('image/png')
    expect(await imgHeadRes.text()).toBe('')

    const metaOptRes = await metaOptions({ request: new Request('https://torosol.fun/api/meta/x', { method: 'OPTIONS' }) } as any)
    expect(metaOptRes.status).toBe(204)
    expect(metaOptRes.headers.get('Access-Control-Allow-Origin')).toBe('*')

    const imgOptRes = await imgOptions({ request: new Request('https://torosol.fun/api/img/x', { method: 'OPTIONS' }) } as any)
    expect(imgOptRes.status).toBe(204)
    expect(imgOptRes.headers.get('Access-Control-Allow-Origin')).toBe('*')

    expect(trap.writes).toBe(0)
  })

  test('llms.txt and sitemap.xml advertise self-hosted /toro.json with 0 KV writes', async () => {
    const trap = createZeroWriteTrapKv()
    const env: WorkerEnv = {
      TOROSOL_KV: trap.kv,
      PUBLIC_ORIGIN: 'https://torosol.fun',
      RPC_URL: process.env.HELIUS_RPC_URL || process.env.RPC_URL || 'https://api.mainnet-beta.solana.com',
    }
    const llms = await buildLlmsTxt(env, false)
    expect(llms).toContain('https://torosol.fun/toro.json')
    expect(llms).not.toMatch(/[\u2014\u2013]/)

    const sitemapRes = await handleSitemapRoute(new Request('https://torosol.fun/sitemap.xml'), env)
    expect(sitemapRes.status).toBe(200)
    const xml = await sitemapRes.text()
    expect(xml).toContain('https://torosol.fun/toro.json')
    expect(trap.writes).toBe(0)
  }, 15_000)
})
