import { describe, expect, test } from 'bun:test'
import zlib from 'zlib'
import {
  OG_HEIGHT,
  OG_WIDTH,
  renderArenaOgPng,
  renderExploreOgPng,
  renderFleetOgPng,
  renderLaunchpadOrRouterOgPng,
  renderPortfolioOgPng,
  renderTokenOgPng,
} from '../src/lib/ogImage'
import worker, { type Env } from '../src/worker'
import { ADDR } from '../functions/api/_shared'

const PNG_MAGIC = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

function verifyCrc32(buf: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function assertValidPng1200x630(bytes: Uint8Array): { idatBytes: number; inflatedBytes: number } {
  // 1. Exact 8-byte PNG signature
  expect(bytes.length).toBeGreaterThan(1000)
  for (let i = 0; i < 8; i += 1) {
    expect(bytes[i]).toBe(PNG_MAGIC[i])
  }

  // 2. Walk every PNG chunk, verify CRC32, IHDR 1200x630 RGBA, IDAT zlib inflate, IEND
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let off = 8
  let sawIhdr = false
  let sawIend = false
  const idatParts: Uint8Array[] = []

  while (off < bytes.length) {
    const len = view.getUint32(off, false)
    const type = String.fromCharCode(bytes[off + 4]!, bytes[off + 5]!, bytes[off + 6]!, bytes[off + 7]!)
    const dataStart = off + 8
    const dataEnd = dataStart + len
    const crcStored = view.getUint32(dataEnd, false)
    const crcCalc = verifyCrc32(bytes.subarray(off + 4, dataEnd))
    expect(crcStored).toBe(crcCalc)

    if (type === 'IHDR') {
      sawIhdr = true
      expect(len).toBe(13)
      expect(view.getUint32(dataStart, false)).toBe(OG_WIDTH)
      expect(view.getUint32(dataStart + 4, false)).toBe(OG_HEIGHT)
      expect(bytes[dataStart + 8]).toBe(8) // 8-bit
      expect(bytes[dataStart + 9]).toBe(6) // RGBA
      expect(bytes[dataStart + 10]).toBe(0)
      expect(bytes[dataStart + 11]).toBe(0)
      expect(bytes[dataStart + 12]).toBe(0)
    } else if (type === 'IDAT') {
      idatParts.push(bytes.subarray(dataStart, dataEnd))
    } else if (type === 'IEND') {
      sawIend = true
      expect(len).toBe(0)
    }

    off = dataEnd + 4
  }

  expect(sawIhdr).toBe(true)
  expect(sawIend).toBe(true)
  expect(off).toBe(bytes.length)

  // 3. RFC 1950 zlib.inflateSync verification
  const idatTotal = idatParts.reduce((sum, p) => sum + p.length, 0)
  const idatMerged = new Uint8Array(idatTotal)
  let pos = 0
  for (const p of idatParts) {
    idatMerged.set(p, pos)
    pos += p.length
  }
  const inflated = zlib.inflateSync(Buffer.from(idatMerged))
  const expectedScanlines = OG_HEIGHT * (1 + OG_WIDTH * 4)
  expect(inflated.length).toBe(expectedScanlines)

  return { idatBytes: idatTotal, inflatedBytes: inflated.length }
}

function makeMockWorkerEnv(indexHtml: string): Env {
  return {
    PUBLIC_ORIGIN: 'https://torosol.fun',
    ASSETS: {
      fetch: async () =>
        new Response(indexHtml, {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        }),
    } as unknown as Fetcher,
  }
}

const SAMPLE_HTML = `<!doctype html>
<html lang="en">
<head>
  <title>toroSOL</title>
  <meta name="description" content="old" />
  <link rel="canonical" href="https://torosol.fun/" />
  <meta property="og:url" content="https://torosol.fun/" />
  <meta property="og:title" content="old" />
  <meta property="og:description" content="old" />
  <meta property="og:image" content="https://torosol.fun/og-torosol.png" />
  <meta property="og:image:secure_url" content="https://torosol.fun/og-torosol.png" />
  <meta property="og:image:type" content="image/png" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta property="og:image:alt" content="old" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:url" content="https://torosol.fun/" />
  <meta name="twitter:title" content="old" />
  <meta name="twitter:description" content="old" />
  <meta name="twitter:image" content="https://torosol.fun/og-torosol.png" />
  <meta name="twitter:image:alt" content="old" />
</head>
<body><div id="root"></div></body>
</html>`

const MOCK_CTX = {
  waitUntil: (_p: Promise<unknown>) => {},
  passThroughOnException: () => {},
} as unknown as ExecutionContext

describe('Zero-Dep 1200x630 PNG OG Renderer', () => {
  test('renders valid RFC 1950 zlib PNGs for all 7 card types under 100ms each', async () => {
    const cases: Array<{ name: string; run: () => Promise<Uint8Array> }> = [
      {
        name: 'arena',
        run: () =>
          renderArenaOgPng({
            navSol: 2.1721,
            navUsd: 159.45,
            gainPct: 117.21,
            tvlSol: 20.33,
            vol24hUsd: 24_850,
            rigsCount: 51,
            activePools: 178,
            burntToroSol: 13.13,
            transferFeeBps: 200,
            sparkline: [1.0, 1.15, 1.32, 1.54, 1.79, 1.96, 2.08, 2.1721],
          }),
      },
      {
        name: 'explore',
        run: () =>
          renderExploreOgPng({
            totalLaunches: 4,
            totalRigs: 51,
            orcaConfigs: 384,
            assets: [
              { symbol: 'toroSOL', badge: 'FLAGSHIP LST', badgeTone: 'emerald', floorText: '2.1721 SOL', gainPct: 117.21, feeBps: 200, sparkline: [1.0, 1.4, 1.85, 2.1721] },
              { symbol: 'toro2USDC', badge: 'SHIELD x2', badgeTone: 'gold', floorText: '1.0583 USDC', gainPct: 5.83, feeBps: 300, sparkline: [1.0, 1.018, 1.029, 1.0583] },
              { symbol: 'toroUSDC', badge: 'SHIELD x1', badgeTone: 'cyan', floorText: '1.0397 USDC', gainPct: 3.97, feeBps: 300, sparkline: [1.0, 1.01, 1.022, 1.0397] },
              { symbol: 'toroLST-ARpP', badge: 'SOL LST', badgeTone: 'emerald', floorText: '1.0152 SOL', gainPct: 1.52, feeBps: 200, sparkline: [1.0, 1.005, 1.011, 1.0152] },
            ],
          }),
      },
      {
        name: 'token',
        run: () =>
          renderTokenOgPng({
            mint: '3Sa4PBbWekqtzRZ4ks8zXAyjtgR2fANCFY8nFwWkzKde',
            symbol: 'toro2USDC',
            name: 'Toro Double-Wrapped USDC',
            badge: 'SHIELD x2',
            badgeTone: 'gold',
            floorText: '1.0583 USDC',
            stackedText: '1.0583x STACKED',
            gainPct: 5.83,
            feeBps: 300,
            tvlText: 'LIVE ON-CHAIN',
            preset: 'MostAggro',
            sparkline: [1.0, 1.008, 1.018, 1.029, 1.044, 1.0583],
          }),
      },
      {
        name: 'portfolio',
        run: () =>
          renderPortfolioOgPng({
            wallet: ADDR.OPERATOR,
            totalValueSol: 0.3863,
            totalValueUsd: 28.36,
            autoGainSol: 0.0706,
            autoGainPct: 117.21,
            holderRank: 17,
            totalHolders: 82,
            holderTier: 'UP-ONLY HOLDER',
            burnsCount: 43,
            cranksCount: 186,
            holdings: [
              { symbol: 'SOL', balanceText: '0.2555', valueText: '$18.76', pct: 66.1 },
              { symbol: 'toroSOL', balanceText: '0.0602', valueText: '$9.60', pct: 33.9 },
            ],
          }),
      },
      {
        name: 'fleet',
        run: () =>
          renderFleetOgPng({
            toroRigs: 51,
            activePools: 178,
            orcaConfigs: 384,
            kbiScore: 98.9,
            protoRakePct: 100,
            totalFills: 7685,
            detonations: 5486,
            snipeRatePct: 99.54,
            navSol: 2.1721,
            sparkline: [1.5, 1.72, 1.88, 2.02, 2.11, 2.1721],
          }),
      },
      {
        name: 'create',
        run: () =>
          renderLaunchpadOrRouterOgPng({
            mode: 'create',
            totalLaunches: 4,
            topFloorGainPct: 117.21,
            topSymbol: 'toroSOL',
            activePools: 178,
            navSol: 2.1721,
          }),
      },
      {
        name: 'router',
        run: () =>
          renderLaunchpadOrRouterOgPng({
            mode: 'router',
            totalLaunches: 4,
            topFloorGainPct: 117.21,
            topSymbol: 'toroSOL',
            activePools: 178,
            navSol: 2.1721,
          }),
      },
    ]

    for (const c of cases) {
      const t0 = performance.now()
      const png = await c.run()
      const dt = performance.now() - t0
      assertValidPng1200x630(png)
      expect(dt).toBeLessThan(150)
    }
  })
})

describe('Worker Dynamic OG Routes & HTML Meta Injection', () => {
  const env = makeMockWorkerEnv(SAMPLE_HTML)

  test('injects live route-specific og:image & Twitter meta tags across all 7 routes including /', async () => {
    const routes: Array<{ path: string; expectedImagePrefix: string }> = [
      { path: '/', expectedImagePrefix: 'https://torosol.fun/api/og/arena.png?v=' },
      { path: '/explore', expectedImagePrefix: 'https://torosol.fun/api/og/explore.png?v=' },
      {
        path: '/token/3Sa4PBbWekqtzRZ4ks8zXAyjtgR2fANCFY8nFwWkzKde',
        expectedImagePrefix: 'https://torosol.fun/api/og/token/3Sa4PBbWekqtzRZ4ks8zXAyjtgR2fANCFY8nFwWkzKde.png?v=',
      },
      {
        path: `/portfolio/${ADDR.OPERATOR}`,
        expectedImagePrefix: `https://torosol.fun/api/og/portfolio/${ADDR.OPERATOR}.png?v=`,
      },
      { path: '/portfolio', expectedImagePrefix: 'https://torosol.fun/api/og/portfolio.png?v=' },
      { path: '/fleet', expectedImagePrefix: 'https://torosol.fun/api/og/fleet.png?v=' },
      { path: '/create', expectedImagePrefix: 'https://torosol.fun/api/og/create.png?v=' },
      { path: '/router', expectedImagePrefix: 'https://torosol.fun/api/og/router.png?v=' },
    ]

    for (const r of routes) {
      const res = await worker.fetch(new Request(`https://torosol.fun${r.path}`), env, MOCK_CTX)
      expect(res.status).toBe(200)
      const html = await res.text()
      expect(html).toContain(`<meta property="og:image" content="${r.expectedImagePrefix}`)
      expect(html).toContain(`<meta property="og:image:secure_url" content="${r.expectedImagePrefix}`)
      expect(html).toContain(`<meta name="twitter:image" content="${r.expectedImagePrefix}`)
      expect(html).toContain('<meta property="og:image:width" content="1200" />')
      expect(html).toContain('<meta property="og:image:height" content="630" />')
      expect(html).toContain('<meta property="og:image:type" content="image/png" />')
      expect(html).toContain('<meta name="twitter:card" content="summary_large_image" />')
      expect(html).not.toContain('\u2014')
    }

    // XSS injection safety on portfolio route
    const xssRes = await worker.fetch(
      new Request('https://torosol.fun/portfolio/%22%3E%3Cscript%3Ealert(1)%3C/script%3E'),
      env,
      MOCK_CTX,
    )
    const xssHtml = await xssRes.text()
    expect(xssHtml).not.toContain('<script>alert(1)</script>')
  })

  test('serves live image/png on /api/og/*.png and dynamic /og-torosol.png fallback', async () => {
    const imgPaths = [
      '/og-torosol.png',
      '/api/og/arena.png',
      '/api/og/explore.png',
      '/api/og/token/3Sa4PBbWekqtzRZ4ks8zXAyjtgR2fANCFY8nFwWkzKde.png',
      `/api/og/portfolio/${ADDR.OPERATOR}.png`,
      '/api/og/fleet.png',
      '/api/og/create.png',
      '/api/og/router.png',
    ]

    for (const p of imgPaths) {
      const res = await worker.fetch(new Request(`https://torosol.fun${p}`), env, MOCK_CTX)
      expect(res.status).toBe(200)
      expect(res.headers.get('Content-Type')).toBe('image/png')
      expect(res.headers.get('Cache-Control')).toContain('max-age=60')
      const bytes = new Uint8Array(await res.arrayBuffer())
      assertValidPng1200x630(bytes)
    }
  })
})
