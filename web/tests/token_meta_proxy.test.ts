import { describe, expect, test } from 'bun:test'
import {
  expandGatewayCandidates,
  isSafeExternalUrl,
  isValidSolanaMint,
  renderCandyFallbackSvg,
  resetTokenMetaCacheForTest,
  resolveTokenMetadataBatch,
} from '../functions/api/_tokenMeta'
import { ADDR } from '../functions/api/_shared'
import worker, { type Env } from '../src/worker'

const makeCtx = () => ({ waitUntil() {}, passThroughOnException() {} }) as unknown as ExecutionContext

describe('DAS + On-Chain Token Metadata Resolver & Edge-Cached Image Proxy (0 KV writes)', () => {
  test('strict SSRF URL guard blocks HTTP, localhost, metadata IPs, private RFC1918, IPv6, and credentials', () => {
    expect(isSafeExternalUrl('https://storage.googleapis.com/token-metadata/JitoSOL-256.png')).toBe(true)
    expect(isSafeExternalUrl('https://raw.githubusercontent.com/solana-labs/token-list/main/logo.png')).toBe(true)

    const blocked = [
      'http://storage.googleapis.com/a.png',
      'https://localhost/a.png',
      'https://127.0.0.1/a.png',
      'https://169.254.169.254/latest/meta-data/',
      'https://10.0.0.1/secret.png',
      'https://172.16.0.1/secret.png',
      'https://192.168.1.1/secret.png',
      'https://100.64.0.1/cgnat.png',
      'https://[::1]/a.png',
      'https://0x7f000001/a.png',
      'https://2130706433/a.png',
      'https://user:pass@example.com/a.png',
      'https://service.internal/a.png',
      'javascript:alert(1)',
    ]
    for (const u of blocked) {
      expect(isSafeExternalUrl(u), u).toBe(false)
    }
  })

  test('rewrites ipfs://, legacy nftstorage.link, and ar:// into resilient multi-gateway HTTPS candidates', () => {
    const ipfs = expandGatewayCandidates('ipfs://bafkreiflz2xxkfn33qjch2wj55bvbn33q3s4mmb6bye5pt3mpgy4t2wg4e')
    expect(ipfs[0]).toContain('https://ipfs.filebase.io/ipfs/')
    expect(ipfs.some((u) => u.includes('gateway.pinata.cloud'))).toBe(true)
    expect(ipfs.some((u) => u.includes('dweb.link'))).toBe(true)

    const nft = expandGatewayCandidates(
      'https://bafkreiflz2xxkfn33qjch2wj55bvbn33q3s4mmb6bye5pt3mpgy4t2wg4e.ipfs.nftstorage.link/',
    )
    expect(nft[0]).toContain('https://ipfs.filebase.io/ipfs/bafkreiflz2xxkfn33qjch2wj55bvbn33q3s4mmb6bye5pt3mpgy4t2wg4e')

    const ar = expandGatewayCandidates('ar://hQiPZOsRZXGXBJd_82PhVdlM_hACsT_q6wqwf5cSY7I')
    expect(ar[0]).toBe('https://gateway.irys.xyz/hQiPZOsRZXGXBJd_82PhVdlM_hACsT_q6wqwf5cSY7I')
    expect(ar[1]).toBe('https://arweave.net/hQiPZOsRZXGXBJd_82PhVdlM_hACsT_q6wqwf5cSY7I')
  })

  test('resolves canonical flagship & LST metadata immediately and parses DAS getAssetBatch cleanly', async () => {
    resetTokenMetaCacheForTest()
    const origFetch = globalThis.fetch
    const BONK = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263'
    try {
      ;(globalThis as any).fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
        const u = String(input)
        if (u.includes('helius-mock.example')) {
          const body = JSON.parse(String(init?.body || '{}'))
          expect(body.method).toBe('getAssetBatch')
          return Response.json({
            jsonrpc: '2.0',
            id: 'das-batch',
            result: [
              {
                id: BONK,
                content: {
                  metadata: { name: 'Bonk', symbol: 'BONK', description: 'Solana dog coin' },
                  links: { image: 'https://arweave.net/hQiPZOsRZXGXBJd_82PhVdlM_hACsT_q6wqwf5cSY7I' },
                },
                token_info: { decimals: 5 },
              },
            ],
          })
        }
        return new Response('not found', { status: 404 })
      }

      const env = { HELIUS_RPC_URL: 'https://helius-mock.example/?api-key=test' } as Env
      const res = await resolveTokenMetadataBatch(env, [ADDR.TORO_MINT, ADDR.USDC_MINT, BONK])
      expect(res[ADDR.TORO_MINT]?.source).toBe('canonical')
      expect(res[ADDR.TORO_MINT]?.iconUrl).toBe(`/api/token-icon/${ADDR.TORO_MINT}`)
      expect(res[ADDR.USDC_MINT]?.symbol).toBe('USDC')
      expect(res[BONK]?.source).toBe('das')
      expect(res[BONK]?.symbol).toBe('BONK')
      expect(res[BONK]?.decimals).toBe(5)
      expect(res[BONK]?.imageUrl).toContain('arweave.net')
    } finally {
      globalThis.fetch = origFetch
      resetTokenMetaCacheForTest()
    }
  })

  test('GET /api/token-meta, /api/token-icon/:mint, and /api/img-proxy enforce SSRF and serve cached PNG bytes (0 KV writes)', async () => {
    resetTokenMetaCacheForTest()
    const origFetch = globalThis.fetch
    // Minimal valid 12-byte PNG header mock
    const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])
    let kvWrites = 0
    const env = {
      PUBLIC_ORIGIN: 'https://torosol.fun',
      TOROSOL_KV: {
        get: async () => null,
        put: async () => {
          kvWrites += 1
        },
        delete: async () => {
          kvWrites += 1
        },
      } as unknown as KVNamespace,
    } as Env

    try {
      ;(globalThis as any).fetch = async (input: RequestInfo | URL) => {
        const u = String(input)
        if (u.includes('logo.png')) {
          return new Response(fakePng, { status: 200, headers: { 'Content-Type': 'image/png' } })
        }
        return new Response('not found', { status: 404 })
      }

      // 1. /api/img-proxy blocks SSRF private metadata IP
      const ssrf = await worker.fetch(
        new Request('https://torosol.fun/api/img-proxy?u=https%3A%2F%2F169.254.169.254%2Flatest%2Fmeta-data%2F'),
        env,
        makeCtx(),
      )
      expect(ssrf.status).toBe(400)

      // 2. /api/token-icon/:mint rejects invalid pubkey
      const badMint = await worker.fetch(new Request('https://torosol.fun/api/token-icon/not-a-mint'), env, makeCtx())
      expect(badMint.status).toBe(400)

      // 3. /api/token-icon/<USDC> serves real PNG bytes with immutable cache & NO X-Icon-Fallback
      const usdcIcon = await worker.fetch(
        new Request(`https://torosol.fun/api/token-icon/${ADDR.USDC_MINT}`),
        env,
        makeCtx(),
      )
      expect(usdcIcon.status).toBe(200)
      expect(usdcIcon.headers.get('Content-Type')).toBe('image/png')
      expect(usdcIcon.headers.get('X-Icon-Fallback')).toBeNull()
      expect(usdcIcon.headers.get('Cache-Control')).toContain('immutable')

      // 4. /api/token-meta?mints=... returns batch metadata
      const metaRes = await worker.fetch(
        new Request(`https://torosol.fun/api/token-meta?mints=${ADDR.TORO_MINT},${ADDR.USDC_MINT}`),
        env,
        makeCtx(),
      )
      expect(metaRes.status).toBe(200)
      const metaJson = (await metaRes.json()) as any
      expect(metaJson.ok).toBe(true)
      expect(metaJson.count).toBe(2)
      expect(metaJson.tokens[ADDR.USDC_MINT].iconUrl).toBe(`/api/token-icon/${ADDR.USDC_MINT}`)

      // 5. Fallback candy SVG sanity
      const svg = renderCandyFallbackSvg('TEST', ADDR.TORO_MINT)
      expect(svg).toContain('<svg')
      expect(svg).toContain('TEST')
      expect(isValidSolanaMint(ADDR.TORO_MINT)).toBe(true)
      expect(kvWrites).toBe(0)
    } finally {
      globalThis.fetch = origFetch
      resetTokenMetaCacheForTest()
    }
  })
})
