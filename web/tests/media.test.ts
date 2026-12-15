import { beforeEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { ADDR, bytesToBase64, rpcCall, type WorkerEnv } from '../functions/api/_shared'
import {
  CANONICAL_TOROSOL_AVATAR_URL,
  resetMediaStoreForTest,
  resolveImageUrlFromMetadataUri,
  sanitizeTokenAvatarUrl,
} from '../functions/api/_mediaStore'
import { resetMemoryIndexerStoreForTest } from '../functions/api/_indexerStore'
import { resetProtocolDiscoveryCacheForTest } from '../functions/api/_protocolDiscovery'
import { handleGetAssets, resetAssetsCacheForTest } from '../functions/api/assets'
import { handleMetadataUpload } from '../functions/api/metadata/upload'
import { onRequestGet as imgGet } from '../functions/api/img/[hash]'
import { onRequestGet as metaGet } from '../functions/api/meta/[hash]'
import worker, { ToroIndexerDO, type Env } from '../src/worker'
import { renderPortfolioOgPng, renderTokenOgPng } from '../src/lib/ogImage'

const STACC_MINT = '8DBGSYB2GZBHcWVnpUdMqyGhMxRbpo7nMFsaUPt7eLFq'
const STACC_SELFIE_IMG =
  'https://torosol.fun/api/img/b5215196910aa187150faa340d8026dcfebcf10ce6c448c7ff57250e390af203'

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

function createRealSqliteToroDoNamespace(): DurableObjectNamespace {
  const db = new Database(':memory:')
  const sqlShim = {
    exec: <T = Record<string, unknown>>(query: string, ...bindings: unknown[]) => {
      if (bindings.length === 0 && query.includes(';')) {
        db.exec(query)
        return { toArray: () => [] as T[] }
      }
      const trimmed = query.trim().toUpperCase()
      const stmt = db.query(query)
      if (trimmed.startsWith('SELECT')) {
        const rows = stmt.all(...(bindings as any[])) as T[]
        return { toArray: () => rows }
      }
      stmt.run(...(bindings as any[]))
      return { toArray: () => [] as T[] }
    },
  }
  const doState = {
    blockConcurrencyWhile: async (fn: () => Promise<void>) => {
      await fn()
    },
    storage: { sql: sqlShim },
    getWebSockets: () => [],
    acceptWebSocket: () => {},
  } as unknown as DurableObjectState

  const instance = new ToroIndexerDO(doState, {} as Env)
  return {
    idFromName: (name: string) => ({ toString: () => name }) as DurableObjectId,
    get: () =>
      ({
        fetch: (input: RequestInfo | URL, init?: RequestInit) =>
          instance.fetch(input instanceof Request ? input : new Request(String(input), init)),
      }) as unknown as DurableObjectStub,
  } as unknown as DurableObjectNamespace
}

function createWriteCappedD1(): D1Database {
  return {
    prepare: () => ({
      bind: () => ({
        run: async () => {
          throw new Error('D1_ERROR: write limit exceeded (code 7500)')
        },
        first: async () => null,
        all: async () => ({ results: [] }),
      }),
    }),
  } as unknown as D1Database
}

beforeEach(() => {
  resetMediaStoreForTest()
  resetMemoryIndexerStoreForTest()
  resetProtocolDiscoveryCacheForTest()
  resetAssetsCacheForTest()
})

// Needs live Solana mainnet. CI sets OFFLINE=1 because public RPCs refuse these reads at random.
const live = process.env.OFFLINE ? test.skip : test

describe('ToroIndexerDO SQLite Durable Media, Metadata & PDA Persistence', () => {
  test('persists uploaded image & metadata across cold isolates via DO SQLite even when D1 hits write cap 7500 (0 KV writes)', async () => {
    const trap = createZeroWriteTrapKv()
    const doNs = createRealSqliteToroDoNamespace()
    const env: WorkerEnv = {
      PUBLIC_ORIGIN: 'https://torosol.fun',
      TOROSOL_KV: trap.kv,
      TORO_DB: createWriteCappedD1(),
      TORO_INDEXER_DO: doNs,
    }

    const uploadReq = new Request('https://torosol.fun/api/metadata/upload', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '198.51.100.42',
      },
      body: JSON.stringify({
        name: 'stacc',
        symbol: 'stacc',
        description: 'Live selfie test token',
        kind: 'lst',
        aggroPreset: 'most-aggro',
        mint: STACC_MINT,
        imageBase64: `data:image/png;base64,${bytesToBase64(VALID_PNG_BYTES)}`,
      }),
    })

    const upRes = await handleMetadataUpload(uploadReq, env)
    expect(upRes.status).toBe(200)
    const uploaded = (await upRes.json()) as any
    expect(uploaded.ok).toBe(true)
    expect(uploaded.storage).toBe('do')
    expect(uploaded.imageUrl).toMatch(/^https:\/\/torosol\.fun\/api\/img\/[a-f0-9]{64}$/)
    expect(uploaded.metadataUrl).toMatch(/^https:\/\/torosol\.fun\/api\/meta\/[a-f0-9]{64}\.json$/)

    // Wipe in-isolate memory to prove cold-isolate recovery purely from ToroIndexerDO SQLite!
    resetMediaStoreForTest()

    const imgRes = await imgGet({
      request: new Request(`https://torosol.fun/api/img/${uploaded.imageHash}`),
      env,
      params: { hash: uploaded.imageHash },
    } as any)
    expect(imgRes.status).toBe(200)
    expect(imgRes.headers.get('Content-Type')).toBe('image/png')
    expect(imgRes.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(imgRes.headers.get('Content-Security-Policy')).toContain('sandbox')
    const imgBuf = new Uint8Array(await imgRes.arrayBuffer())
    expect(imgBuf.byteLength).toBe(VALID_PNG_BYTES.byteLength)

    // Also verify /api/media/:hash alias works cleanly
    const mediaAliasRes = await imgGet({
      request: new Request(`https://torosol.fun/api/media/${uploaded.imageHash}`),
      env,
      params: {},
    } as any)
    expect(mediaAliasRes.status).toBe(200)
    expect(mediaAliasRes.headers.get('Content-Type')).toBe('image/png')

    // Verify metadata JSON survives cold isolate
    resetMediaStoreForTest()
    const metaRes = await metaGet({
      request: new Request(`https://torosol.fun/api/meta/${uploaded.metaHash}.json`),
      env,
      params: { hash: `${uploaded.metaHash}.json` },
    } as any)
    expect(metaRes.status).toBe(200)
    const metaJson = (await metaRes.json()) as any
    expect(metaJson.image).toBe(uploaded.imageUrl)

    // Verify zero-hop metadata URI -> imageUrl hydration works across cold isolate!
    resetMediaStoreForTest()
    const resolvedImg = await resolveImageUrlFromMetadataUri(env, uploaded.metadataUrl, STACC_MINT)
    expect(resolvedImg).toBe(uploaded.imageUrl)

    // Verify mint-keyed fallback also recovers from DO SQLite!
    resetMediaStoreForTest()
    const resolvedByMint = await resolveImageUrlFromMetadataUri(env, '', STACC_MINT)
    expect(resolvedByMint).toBe(uploaded.imageUrl)

    // Verify dynamic PDA persistence inside ToroIndexerDO SQLite
    const stub = doNs.get(doNs.idFromName('global-hub'))
    const pdaSave = await stub.fetch('https://toro-do.internal/internal/pdas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pdas: [{ pubkey: 'GKezbAuppu8KsHwEqxT3ygDwssRGfxSfoahjNgmxNPHJ', kind: 'LaunchedLst' }],
      }),
    })
    expect(pdaSave.status).toBe(200)
    const pdaLoad = await stub.fetch('https://toro-do.internal/internal/pdas', { method: 'GET' })
    const pdaJson = (await pdaLoad.json()) as { pdas: string[] }
    expect(pdaJson.pdas).toContain('GKezbAuppu8KsHwEqxT3ygDwssRGfxSfoahjNgmxNPHJ')

    expect(trap.writes).toBe(0)
  })

  test('never lets og-torosol.png masquerade as a token avatar and blocks SVG/JS URLs', () => {
    expect(sanitizeTokenAvatarUrl('https://torosol.fun/og-torosol.png', STACC_MINT)).toBe('')
    expect(sanitizeTokenAvatarUrl('https://torosol.fun/api/og/arena.png', STACC_MINT)).toBe('')
    expect(sanitizeTokenAvatarUrl('https://torosol.fun/og-torosol.png', ADDR.TORO_MINT)).toBe(
      CANONICAL_TOROSOL_AVATAR_URL,
    )
    expect(sanitizeTokenAvatarUrl('https://evil.example/xss.svg', STACC_MINT)).toBe('')
    expect(sanitizeTokenAvatarUrl('javascript:alert(1)', STACC_MINT)).toBe('')
    expect(sanitizeTokenAvatarUrl(STACC_SELFIE_IMG, STACC_MINT)).toBe(STACC_SELFIE_IMG)
  })

  test('serves clean image/svg+xml on /favicon.ico and renders clean OG cards for stacc + toroLST-ARpP', async () => {
    const env = {
      PUBLIC_ORIGIN: 'https://torosol.fun',
      ASSETS: { fetch: async () => new Response('<html></html>', { headers: { 'Content-Type': 'text/html' } }) },
    } as unknown as Env
    const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext

    const favRes = await worker.fetch(new Request('https://torosol.fun/favicon.ico'), env, ctx)
    expect(favRes.status).toBe(200)
    expect(favRes.headers.get('Content-Type')).toContain('image/svg+xml')

    const portPng = await renderPortfolioOgPng({
      wallet: ADDR.OPERATOR,
      totalValueSol: 0.41,
      totalValueUsd: 30.1,
      autoGainSol: 0.07,
      autoGainPct: 117.9,
      holderRank: 17,
      totalHolders: 84,
      holderTier: 'UP-ONLY HOLDER',
      burnsCount: 44,
      cranksCount: 190,
      holdings: [
        { symbol: 'toroLST-ARpP', balanceText: '0.0266', valueText: '$1.99', pct: 25 },
        { symbol: 'stacc', balanceText: '0.0506', valueText: '$3.72', pct: 35 },
      ],
    })
    expect(portPng.byteLength).toBeGreaterThan(2000)

    const staccOg = await renderTokenOgPng({
      mint: STACC_MINT,
      symbol: 'stacc',
      name: 'stacc',
      badge: 'SOL LST',
      badgeTone: 'emerald',
      floorText: '1.0000 SOL',
      stackedText: '100% SOL STAKED',
      gainPct: 0,
      feeBps: 200,
      tvlText: '0.05 SOL',
      preset: 'MostAggro',
      sparkline: [1.0, 1.0],
    })
    expect(staccOg.byteLength).toBeGreaterThan(2000)
  })
})

describe('Live Mainnet Dynamic Discovery & Real Avatar Resolution (Zero Static Tables)', () => {
  live('reads the stacc selfie from its mint on-chain, and no listed asset falls back to og-torosol.png', async () => {
    const trap = createZeroWriteTrapKv()
    const env: WorkerEnv = {
      PUBLIC_ORIGIN: 'https://torosol.fun',
      TOROSOL_KV: trap.kv,
      TORO_INDEXER_DO: createRealSqliteToroDoNamespace(),
      RPC_URL: process.env.HELIUS_RPC_URL || process.env.RPC_URL || 'https://api.mainnet-beta.solana.com',
    }

    // No live program account names stacc any more, so start from its mint instead of program discovery.
    const { value } = await rpcCall(env, 'getAccountInfo', [STACC_MINT, { encoding: 'jsonParsed' }])
    const meta = value.data.parsed.info.extensions.find((e: any) => e.extension === 'tokenMetadata').state
    expect(meta.symbol).toBe('stacc')
    expect(await resolveImageUrlFromMetadataUri(env, meta.uri, STACC_MINT)).toBe(STACC_SELFIE_IMG)

    const { assets } = await handleGetAssets(env)
    expect(assets.find((a) => a.mint === ADDR.TORO_MINT)!.imageUrl).toBe(CANONICAL_TOROSOL_AVATAR_URL)
    for (const a of assets) expect(a.imageUrl).not.toContain('og-torosol.png')
    expect(trap.writes).toBe(0)
  }, 40_000)
})
