import { describe, expect, test } from 'bun:test'
import { ADDR } from '../functions/api/_shared'
import { handleGetBounties, resetBountiesCacheForTest } from '../functions/api/bounties'
import { MCP_PROTOCOL_VERSION, MCP_TOOLS } from '../functions/api/mcp'
import worker, { type Env } from '../src/worker'

const PAID_RPC = process.env.HELIUS_RPC_URL || process.env.RPC_URL || ''

function makeZeroKvEnv(): Env {
  const forbiddenKv = {
    get: async () => null,
    put: async () => {
      throw new Error('FORBIDDEN: KV write detected!')
    },
    delete: async () => {
      throw new Error('FORBIDDEN: KV delete detected!')
    },
  } as unknown as KVNamespace

  return {
    PUBLIC_ORIGIN: 'https://torosol.fun',
    ...(PAID_RPC ? { HELIUS_RPC_URL: PAID_RPC } : {}),
    TOROSOL_KV: forbiddenKv,
    ASSETS: { fetch: async () => new Response('<html><head></head><body>ok</body></html>', { headers: { 'Content-Type': 'text/html' } }) } as unknown as Fetcher,
  }
}

function makeCtx(): ExecutionContext {
  return {
    waitUntil: () => {},
    passThroughOnException: () => {},
    props: {},
  } as unknown as ExecutionContext
}

describe('Remote Stateless MCP, AI-Agent Discovery & Live Searcher Bounties (0 KV writes, 0 em dashes)', () => {
  const env = makeZeroKvEnv()

  test('1. /llms.txt, /llms-full.txt, /skill.md, /openapi.json, /robots.txt, /sitemap.xml & /.well-known/mcp.json serve cleanly', async () => {
    for (const path of ['/llms.txt', '/llms-full.txt', '/skill.md', '/robots.txt']) {
      const res = await worker.fetch(new Request(`https://torosol.fun${path}`), env, makeCtx())
      expect(res.status).toBe(200)
      expect(res.headers.get('Content-Type')).toContain('text/plain')
      const txt = await res.text()
      expect(txt.length).toBeGreaterThan(100)
      expect(txt).not.toContain('\u2014')
      if (path !== '/robots.txt') {
        expect(txt).toContain(ADDR.TORO_PROTOCOL_PROGRAM)
        expect(txt).toContain('https://torosol.fun/mcp')
      } else {
        expect(txt).toContain('Sitemap: https://torosol.fun/sitemap.xml')
      }
    }

    const openapiRes = await worker.fetch(new Request('https://torosol.fun/openapi.json'), env, makeCtx())
    expect(openapiRes.status).toBe(200)
    const openapiText = await openapiRes.text()
    expect(openapiText).not.toContain('\u2014')
    const openapi = JSON.parse(openapiText)
    expect(openapi.openapi).toBe('3.1.0')
    expect(openapi.paths['/api/bounties']).toBeDefined()
    expect(openapi.paths['/mcp']).toBeDefined()
    expect(openapi.paths['/actions.json']).toBeDefined()

    const sitemapRes = await worker.fetch(new Request('https://torosol.fun/sitemap.xml'), env, makeCtx())
    expect(sitemapRes.status).toBe(200)
    expect(sitemapRes.headers.get('Content-Type')).toContain('application/xml')
    const xml = await sitemapRes.text()
    expect(xml).toContain('<urlset')
    expect(xml).toContain('https://torosol.fun/llms.txt')

    for (const mcpPath of ['/.well-known/mcp.json', '/api/mcp']) {
      const res = await worker.fetch(new Request(`https://torosol.fun${mcpPath}`), env, makeCtx())
      expect(res.status).toBe(200)
      const json = (await res.json()) as any
      expect(json.name).toBe('torosol-mcp')
      expect(json.custody).toBe('non-custodial')
      expect(json.kvWrites).toBe(0)
      expect(json.toolCount).toBe(MCP_TOOLS.length)
      expect(json.toolCount).toBe(16)
    }
    // Streamable HTTP: stateless server offers no GET SSE stream -> 405 + Allow: POST, OPTIONS
    const getMcp = await worker.fetch(new Request('https://torosol.fun/mcp'), env, makeCtx())
    expect(getMcp.status).toBe(405)
    expect(getMcp.headers.get('Allow')).toBe('POST, OPTIONS')
  }, 20_000)

  test('2. POST /mcp Streamable HTTP JSON-RPC 2.0 handles initialize, tools/list, resources, prompts & OPTIONS CORS', async () => {
    const opt = await worker.fetch(new Request('https://torosol.fun/mcp', { method: 'OPTIONS' }), env, makeCtx())
    expect(opt.status).toBe(204)
    expect(opt.headers.get('Access-Control-Allow-Headers')).toContain('Mcp-Protocol-Version')
    expect(opt.headers.get('Access-Control-Allow-Headers')).toContain('Mcp-Session-Id')

    const initRes = await worker.fetch(
      new Request('https://torosol.fun/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
      }),
      env,
      makeCtx(),
    )
    expect(initRes.status).toBe(200)
    const initJson = (await initRes.json()) as any
    expect(initJson.result.protocolVersion).toBe(MCP_PROTOCOL_VERSION)
    expect(initJson.result.serverInfo.name).toBe('torosol-mcp')

    const listRes = await worker.fetch(
      new Request('https://torosol.fun/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
      }),
      env,
      makeCtx(),
    )
    expect(listRes.status).toBe(200)
    const listText = await listRes.text()
    expect(listText).not.toContain('\u2014')
    const listJson = JSON.parse(listText)
    expect(listJson.result.tools.length).toBe(16)
    expect(listJson.result.tools.some((t: any) => t.name === 'list_bounties')).toBe(true)
    expect(listJson.result.tools.some((t: any) => t.name === 'prepare_route')).toBe(true)
    expect(listJson.result.tools.some((t: any) => t.name === 'simulate_delta_neutral_torosol_lp')).toBe(true)

    const simRes = await worker.fetch(
      new Request('https://torosol.fun/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 21,
          method: 'tools/call',
          params: {
            name: 'simulate_delta_neutral_torosol_lp',
            arguments: { equityAmount: 10, leverage: 3, mode: 'marginfi_hybrid_gamma' },
          },
        }),
      }),
      env,
      makeCtx(),
    )
    expect(simRes.status).toBe(200)
    const simText = await simRes.text()
    expect(simText).not.toContain('\u2014')
    const simJson = JSON.parse(simText)
    const parsedSim = JSON.parse(simJson.result.content[0].text)
    expect(parsedSim.netDeltaBps).toBe(0)
    expect(parsedSim.fLpPct).toBeGreaterThan(0)
    expect(parsedSim.programs.blenderVaults).toBe('AQeDeGx8Q6q8UBNXT5KjN88DTxHUb3Ema7UxMD4KDw86')

    const restSim = await worker.fetch(
      new Request('https://torosol.fun/api/blender/simulate?mode=marginfi_hybrid_gamma&equity=10&leverage=3'),
      env,
      makeCtx(),
    )
    expect(restSim.status).toBe(200)
    const restText = await restSim.text()
    expect(restText).not.toContain('\u2014')
    const restJson = JSON.parse(restText)
    expect(restJson.ok).toBe(true)
    expect(restJson.kvWrites).toBe(0)
    expect(restJson.netDeltaBps).toBe(0)
    expect(restJson.fLpPct).toBeGreaterThan(0)

    const resRead = await worker.fetch(
      new Request('https://torosol.fun/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'resources/read',
          params: { uri: 'torosol://docs/llms' },
        }),
      }),
      env,
      makeCtx(),
    )
    expect(resRead.status).toBe(200)
    const resReadJson = (await resRead.json()) as any
    expect(resReadJson.result.contents[0].text).toContain(ADDR.TORO_PROTOCOL_PROGRAM)

    const promptRes = await worker.fetch(
      new Request('https://torosol.fun/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 4,
          method: 'prompts/get',
          params: { name: 'discover_best_toro_yield', arguments: { budgetSol: '2' } },
        }),
      }),
      env,
      makeCtx(),
    )
    expect(promptRes.status).toBe(200)
    const promptJson = (await promptRes.json()) as any
    expect(promptJson.result.messages[0].content.text).toContain('2 SOL')
  }, 20_000)

  test('3. Live Mainnet GET /api/bounties & MCP tools/call (list_bounties + quote_route) return real on-chain data (0 KV writes)', async () => {
    if (!PAID_RPC) return
    resetBountiesCacheForTest()

    const bounties = await handleGetBounties(env)
    expect(bounties.programId).toBe(ADDR.TORO_PROTOCOL_PROGRAM)
    expect(bounties.prepareCrankEndpoint).toBe('/api/prepare-crank')
    expect(bounties.bounties.length).toBeGreaterThanOrEqual(4)
    expect(bounties.routerFeeVault.address.length).toBeGreaterThanOrEqual(32)
    for (const b of bounties.bounties) {
      expect(b.navFloor).toBeGreaterThan(0.5)
      expect(b.prepareCrankBody.mint).toBe(b.mint)
      expect(typeof b.recommendedAction).toBe('string')
    }

    const apiRes = await worker.fetch(new Request('https://torosol.fun/api/bounties'), env, makeCtx())
    expect(apiRes.status).toBe(200)
    const apiText = await apiRes.text()
    expect(apiText).not.toContain('\u2014')

    const callRes = await worker.fetch(
      new Request('https://torosol.fun/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 5,
          method: 'tools/call',
          params: {
            name: 'quote_route',
            arguments: {
              inMint: ADDR.WSOL_MINT,
              outMint: ADDR.TORO_MINT,
              amount: 0.1,
            },
          },
        }),
      }),
      env,
      makeCtx(),
    )
    expect(callRes.status).toBe(200)
    const callJson = (await callRes.json()) as any
    expect(callJson.result.isError).toBe(false)
    expect(callJson.result.structuredContent.ok).toBe(true)
    expect(callJson.result.structuredContent.quote.netOutPostT22).toBeGreaterThan(0)
  }, 30_000)
})
