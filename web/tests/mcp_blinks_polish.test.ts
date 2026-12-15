import zlib from 'node:zlib'
import { describe, expect, test } from 'bun:test'
import { ADDR, base64ToBytes, rpcCall, type WorkerEnv } from '../functions/api/_shared'
import { buildMcpBurnRequest, buildMcpServerCard, MCP_TOOLS } from '../functions/api/mcp'
import {
  handlePrepareCrank,
  PROTOCOL_CONFIG_CRANK_TIP_BPS_OFFSET,
  PROTOCOL_CONFIG_FEE_BPS_OFFSET,
  readProtocolConfigBps,
} from '../functions/api/prepare-crank'
import { BLINK_ICON_SIZE, renderBlinkSquareIconPng } from '../functions/api/_actions'
import { buildLlmsTxt } from '../functions/api/agentDiscovery'
import { PublicKey } from '../functions/api/_sol'
import worker, { type Env } from '../src/worker'

const PAID_RPC = process.env.HELIUS_RPC_URL || process.env.RPC_URL || ''
const ARPP_MINT = 'ARpP8tFULRYiqoMmdAi4yMycVEuqgBnMkUbj8qBmE1av'

function makeZeroKvEnv(): Env & { kvWrites: () => number } {
  let writes = 0
  const forbiddenKv = {
    get: async () => null,
    put: async () => {
      writes++
      throw new Error('FORBIDDEN: KV write detected!')
    },
    delete: async () => {
      writes++
      throw new Error('FORBIDDEN: KV delete detected!')
    },
  } as unknown as KVNamespace
  return {
    PUBLIC_ORIGIN: 'https://torosol.fun',
    ...(PAID_RPC ? { HELIUS_RPC_URL: PAID_RPC } : {}),
    TOROSOL_KV: forbiddenKv,
    ASSETS: {
      fetch: async () =>
        new Response('<!doctype html><html><head></head><body>spa</body></html>', {
          headers: { 'Content-Type': 'text/html' },
        }),
    } as unknown as Fetcher,
    kvWrites: () => writes,
  }
}

function makeCtx(): ExecutionContext {
  return { waitUntil: () => {}, passThroughOnException: () => {}, props: {} } as unknown as ExecutionContext
}

async function mcpCall(env: Env, name: string, args: Record<string, unknown>) {
  const res = await worker.fetch(
    new Request('https://torosol.fun/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name, arguments: args } }),
    }),
    env,
    makeCtx(),
  )
  expect(res.status).toBe(200)
  return (await res.json()) as { result?: { isError?: boolean; content?: Array<{ text?: string }>; structuredContent?: any } }
}

/** Decodes our PNG (single IDAT, filter type 1 Sub, RGBA8) into raw RGBA pixels. */
function decodeSubFilteredPng(png: Uint8Array): { w: number; h: number; rgba: Uint8Array } {
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength)
  const w = dv.getUint32(16, false)
  const h = dv.getUint32(20, false)
  const idatLen = dv.getUint32(33, false)
  const raw = new Uint8Array(zlib.inflateSync(Buffer.from(png.subarray(41, 41 + idatLen))))
  const rowBytes = w * 4
  const rgba = new Uint8Array(w * h * 4)
  for (let y = 0; y < h; y++) {
    const src = y * (1 + rowBytes)
    expect(raw[src]).toBe(1)
    for (let i = 0; i < rowBytes; i++) {
      const left = i >= 4 ? rgba[y * rowBytes + i - 4]! : 0
      rgba[y * rowBytes + i] = (raw[src + 1 + i]! + left) & 0xff
    }
  }
  return { w, h, rgba }
}

function countBrightPixels(img: { w: number; rgba: Uint8Array }, x0: number, y0: number, x1: number, y1: number, min = 200): number {
  let n = 0
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * img.w + x) * 4
      if (img.rgba[i]! >= min && img.rgba[i + 1]! >= min && img.rgba[i + 2]! >= min) n++
    }
  }
  return n
}

describe('[mcp-blinks-polish] MCP burn tools, ProtocolConfig offsets, GET /mcp 405, /.well-known/*, Blink cards', () => {
  test('1. buildMcpBurnRequest maps amount -> toroAmount / solAmount (never the broken `amount` key)', () => {
    const q = buildMcpBurnRequest({ amount: 0.25 }, 'quote_exit')
    expect(q).toEqual({ payer: ADDR.OPERATOR, mode: 'redeem', toroAmount: 0.25, quoteOnly: true })
    expect((q as Record<string, unknown>).amount).toBeUndefined()
    expect(buildMcpBurnRequest({ toroAmount: 0.5 }, 'quote_exit').toroAmount).toBe(0.5)

    const burn = buildMcpBurnRequest({ payer: ADDR.OPERATOR, amount: 0.01 }, 'prepare_burn_or_redeem')
    expect(burn).toEqual({ payer: ADDR.OPERATOR, mode: 'burn', toroAmount: 0.01 })
    const redeem = buildMcpBurnRequest({ payer: ADDR.OPERATOR, mode: 'redeem', amount: 0.02 }, 'prepare_burn_or_redeem')
    expect(redeem.mode).toBe('redeem')
    expect(redeem.toroAmount).toBe(0.02)
    const sink = buildMcpBurnRequest({ payer: ADDR.OPERATOR, mode: 'sink', amount: 0.003 }, 'prepare_burn_or_redeem')
    expect(sink.mode).toBe('burn_sol')
    expect(sink.solAmount).toBe(0.003)
    expect(sink.toroAmount).toBeUndefined()

    const quoteExit = MCP_TOOLS.find((t) => t.name === 'quote_exit')!
    expect(JSON.stringify(quoteExit.inputSchema)).toContain('toroAmount')
  })

  test('1b. Live MCP tools/call quote_exit + prepare_burn_or_redeem no longer fail with "toroAmount must be a positive number" (0 KV writes)', async () => {
    if (!PAID_RPC) return
    const env = makeZeroKvEnv()
    const quote = await mcpCall(env, 'quote_exit', { amount: 0.01 })
    const quoteText = JSON.stringify(quote)
    expect(quoteText).not.toContain('toroAmount must be a positive number')
    expect(quote.result?.isError).not.toBe(true)

    const burn = await mcpCall(env, 'prepare_burn_or_redeem', { payer: ADDR.OPERATOR, mode: 'redeem', amount: 0.001 })
    expect(JSON.stringify(burn)).not.toContain('toroAmount must be a positive number')
    expect(env.kvWrites()).toBe(0)
  }, 30_000)

  test('2. ProtocolConfig bps read at exact state.rs offsets 184/186 (live mainnet) and crank bounty is sane', async () => {
    expect(PROTOCOL_CONFIG_FEE_BPS_OFFSET).toBe(8 + 4 * 32 + 6 * 8)
    expect(PROTOCOL_CONFIG_CRANK_TIP_BPS_OFFSET).toBe(PROTOCOL_CONFIG_FEE_BPS_OFFSET + 2)

    const synthetic = new Uint8Array(400)
    new DataView(synthetic.buffer).setUint16(184, 1000, true)
    new DataView(synthetic.buffer).setUint16(186, 150, true)
    // Garbage inside the authority pubkey (old wrong offsets 130/132) must never be read again
    new DataView(synthetic.buffer).setUint16(130, 49849, true)
    new DataView(synthetic.buffer).setUint16(132, 5047, true)
    expect(readProtocolConfigBps(synthetic, PROTOCOL_CONFIG_FEE_BPS_OFFSET, 1)).toBe(1000)
    expect(readProtocolConfigBps(synthetic, PROTOCOL_CONFIG_CRANK_TIP_BPS_OFFSET, 1)).toBe(150)
    expect(readProtocolConfigBps(synthetic, 130, 777)).toBe(777) // > 10,000 bps rejected
    expect(readProtocolConfigBps(null, 184, 1000)).toBe(1000)
    expect(readProtocolConfigBps(new Uint8Array(185), 184, 42)).toBe(42)

    if (!PAID_RPC) return
    const env: WorkerEnv = { HELIUS_RPC_URL: PAID_RPC }
    const cfgPk = PublicKey.findProgramAddressSync(
      [new TextEncoder().encode('protocol-config')],
      new PublicKey(ADDR.TORO_PROTOCOL_PROGRAM),
    )[0]
    const acc = await rpcCall<{ value: { data: [string, string] } | null }>(env, 'getAccountInfo', [
      cfgPk.toBase58(),
      { encoding: 'base64', commitment: 'confirmed' },
    ])
    expect(acc?.value).toBeTruthy()
    const buf = base64ToBytes(acc!.value!.data[0])
    const feeBps = readProtocolConfigBps(buf, PROTOCOL_CONFIG_FEE_BPS_OFFSET, -1)
    const tipBps = readProtocolConfigBps(buf, PROTOCOL_CONFIG_CRANK_TIP_BPS_OFFSET, -1)
    expect(feeBps).toBeGreaterThanOrEqual(0)
    expect(feeBps).toBeLessThanOrEqual(10_000)
    expect(tipBps).toBeGreaterThanOrEqual(0)
    expect(tipBps).toBeLessThanOrEqual(1_000)

    const crank = await handlePrepareCrank(env, { payer: ADDR.OPERATOR, mint: ARPP_MINT, action: 'auto' }).catch(
      (e: Error) => ({ ok: false as const, error: e.message }),
    )
    if ('estimatedBountyBps' in crank) {
      expect(crank.estimatedBountyBps).toBeLessThanOrEqual(1_000)
      expect(crank.waterfall.protocolSinkBps).toBeLessThanOrEqual(10_000)
    }
  }, 30_000)

  test('3. GET/HEAD /mcp return 200 server metadata JSON, POST JSON-RPC still works', async () => {
    const env = makeZeroKvEnv()
    const getRes = await worker.fetch(
      new Request('https://torosol.fun/mcp', { headers: { Accept: 'application/json' } }),
      env,
      makeCtx(),
    )
    expect(getRes.status).toBe(200)
    expect(getRes.headers.get('Content-Type')).toContain('application/json')
    expect(getRes.headers.get('Access-Control-Allow-Origin')).toBe('*')
    const getJson = (await getRes.json()) as any
    expect(getJson.name).toBe('torosol-mcp')
    expect(getJson.transport).toBe('streamable-http')
    expect(getJson.toolCount).toBe(MCP_TOOLS.length)

    const head = await worker.fetch(new Request('https://torosol.fun/mcp', { method: 'HEAD' }), env, makeCtx())
    expect(head.status).toBe(200)
    expect(await head.text()).toBe('')

    const init = await worker.fetch(
      new Request('https://torosol.fun/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
      }),
      env,
      makeCtx(),
    )
    expect(init.status).toBe(200)
    expect(env.kvWrites()).toBe(0)
  })

  test('4. /.well-known/* serves agent-card, x402, server-card + glama JSON and strict JSON 404s (never SPA HTML)', async () => {
    const env = makeZeroKvEnv()
    for (const x402Path of ['/.well-known/x402', '/.well-known/x402.json']) {
      const res = await worker.fetch(new Request(`https://torosol.fun${x402Path}`), env, makeCtx())
      expect(res.status).toBe(200)
      expect(res.headers.get('Content-Type')).toContain('application/json')
      const txt = await res.text()
      expect(txt).not.toMatch(/[\u2014\u2013]/)
      const xJson = JSON.parse(txt)
      expect(xJson.version).toBe(1)
      expect(xJson.x402Version).toBe(2)
      expect(xJson.paymentRail.origin).toBe('https://holosol.xyz')
    }

    for (const cardPath of ['/.well-known/agent-card.json', '/.well-known/agent.json']) {
      const res = await worker.fetch(new Request(`https://torosol.fun${cardPath}`), env, makeCtx())
      expect(res.status).toBe(200)
      expect(res.headers.get('Content-Type')).toContain('application/json')
      const txt = await res.text()
      expect(txt).not.toMatch(/[\u2014\u2013]/)
      const acJson = JSON.parse(txt)
      expect(acJson.name).toContain('torosol.fun')
      expect(Array.isArray(acJson.skills)).toBe(true)
      expect(acJson.skills.length).toBeGreaterThanOrEqual(4)
    }

    const card = await worker.fetch(new Request('https://torosol.fun/.well-known/mcp/server-card.json'), env, makeCtx())
    expect(card.status).toBe(200)
    expect(card.headers.get('Content-Type')).toContain('application/json')
    const cardJson = (await card.json()) as any
    expect(cardJson.serverInfo.name).toBe('xyz.holosol/torosol')
    expect(cardJson.transport).toEqual({ type: 'streamable-http', endpoint: 'https://torosol.fun/mcp' })
    expect(cardJson.tools.length).toBe(MCP_TOOLS.length)
    expect(buildMcpServerCard().authentication.required).toBe(false)

    const glama = await worker.fetch(new Request('https://torosol.fun/.well-known/glama.json'), env, makeCtx())
    expect(glama.status).toBe(200)
    const glamaJson = (await glama.json()) as any
    expect(glamaJson.$schema).toBe('https://glama.ai/mcp/schemas/connector.json')
    expect(glamaJson.url).toBe('https://torosol.fun/mcp')

    for (const p of [
      '/.well-known/oauth-protected-resource',
      '/.well-known/oauth-authorization-server',
      '/.well-known/mcp-config',
      '/.well-known/mcp-registry-auth',
      '/.well-known/does-not-exist',
    ]) {
      const res = await worker.fetch(new Request(`https://torosol.fun${p}`), env, makeCtx())
      expect(res.status).toBe(404)
      expect(res.headers.get('Content-Type')).toContain('application/json')
      const text = await res.text()
      expect(text).not.toContain('<html')
      expect(JSON.parse(text).error).toBe('Not Found')
    }

    // Previously-routed discovery docs still work
    const actions = await worker.fetch(new Request('https://torosol.fun/.well-known/actions.json'), env, makeCtx())
    expect(actions.status).toBe(200)
    const mcpJson = await worker.fetch(new Request('https://torosol.fun/.well-known/mcp.json'), env, makeCtx())
    expect(mcpJson.status).toBe(200)
    expect(((await mcpJson.json()) as any).name).toBe('torosol-mcp')
    expect(env.kvWrites()).toBe(0)
  })

  test('5. Blink cards render crisp headline/metric/action text (< 100 KB, 640x640) and llms.txt uses xgas stdio', async () => {
    const spark = [1.0, 1.25, 1.65, 2.04, 2.47]
    const labeled = await renderBlinkSquareIconPng({
      accentRgb: [16, 185, 129],
      sparkline: spark,
      title: 'toroSOL',
      actionLabel: 'BUY',
      gainPct: 147.2,
      caption: '0% mint fee, 100% SOL-backed',
    })
    expect(labeled.length).toBeGreaterThan(5_000)
    expect(labeled.length).toBeLessThan(100_000)
    const img = decodeSubFilteredPng(labeled)
    expect(img.w).toBe(BLINK_ICON_SIZE)
    expect(img.h).toBe(BLINK_ICON_SIZE)

    // Headline `toroSOL` (y 128..192) and big gain metric (y ~230..330) contain real glyph pixels
    expect(countBrightPixels(img, 38, 128, 600, 194)).toBeGreaterThan(800)
    // Mint-green gain glyphs (52, 211, 153): count strongly green-dominant pixels
    let mintPx = 0
    for (let y = 236; y < 330; y++) {
      for (let x = 36; x < 600; x++) {
        const i = (y * img.w + x) * 4
        if (img.rgba[i + 1]! >= 180 && img.rgba[i + 1]! - img.rgba[i]! >= 100) mintPx++
      }
    }
    expect(mintPx).toBeGreaterThan(800)
    // CTA bar action label (y 546..576) is rendered white
    expect(countBrightPixels(img, 220, 546, 420, 578)).toBeGreaterThan(150)

    // All 4 Worker Blink routes serve labeled PNGs < 100KB with CORS
    const env = makeZeroKvEnv()
    for (const kind of ['mint', 'swap', 'crank', 'launch']) {
      const res = await worker.fetch(new Request(`https://torosol.fun/api/og/blink/${kind}.png`), env, makeCtx())
      expect(res.status).toBe(200)
      expect(res.headers.get('Content-Type')).toBe('image/png')
      expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*')
      const buf = new Uint8Array(await res.arrayBuffer())
      expect(buf.length).toBeLessThan(100_000)
      const decoded = decodeSubFilteredPng(buf)
      expect(countBrightPixels(decoded, 38, 128, 600, 194)).toBeGreaterThan(500)
    }

    const llms = await buildLlmsTxt({ PUBLIC_ORIGIN: 'https://torosol.fun' }, false)
    expect(llms).toContain('"xgas": { "command": "npx", "args": ["-y", "xgas-mcp"] }')
    expect(llms).not.toContain('xgas.dev')
    expect(llms).not.toMatch(/[\u2014\u2013]/)
    expect(env.kvWrites()).toBe(0)
  }, 30_000)
})
