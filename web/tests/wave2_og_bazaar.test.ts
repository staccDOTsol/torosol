import { describe, expect, it } from 'bun:test'
import { buildPaymentRequirements, verifyAndSettleX402Payment } from '../functions/api/_x402'
import { buildWellKnownX402 } from '../functions/api/mcp'
import { parseWrapSubRoute, serializeWrapSubRoute } from '../src/components/WrapLaunchpadData'
import workerDefault from '../src/worker'

const BONK_MINT = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263'

describe('Wave 2: x402 Bazaar settle forwarding + Cream-Candy OG + Discover default routing', () => {
  it('forwards server-built resource and extensions.bazaar inside paymentPayload on /verify and /settle (#1071)', async () => {
    const spec = {
      path: '/api/x402/game/kelly-allocator',
      gameId: 'torosol:kelly-allocator',
      priceUsdcMicro: 5000,
      description: 'Kelly sizing allocator across live toroSOL games',
      tags: ['solana', 'torosol', 'kelly'],
      exampleInput: { capitalSol: 1 },
      exampleOutput: { ok: true },
    }
    const reqs = buildPaymentRequirements(spec, 'https://torosol.fun') as any
    const clientPayload = {
      x402Version: 2,
      accepted: reqs.accepts[0],
      payload: { transaction: 'AQ==' },
    }
    const paymentHeader = btoa(JSON.stringify(clientPayload))

    const captured: Array<{ url: string; body: any }> = []
    const origFetch = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const body = init?.body ? JSON.parse(String(init.body)) : null
      captured.push({ url, body })
      if (url.endsWith('/verify')) {
        return new Response(JSON.stringify({ isValid: true, payer: 'TestPayer11111111111111111111111111111111111' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url.endsWith('/settle')) {
        return new Response(JSON.stringify({ success: true, transaction: '5FakeTxSig1111111111111111111111111111111111' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response('{}', { status: 404 })
    }) as typeof fetch

    try {
      const res = await verifyAndSettleX402Payment(paymentHeader, spec, 'https://torosol.fun')
      expect(res.ok).toBe(true)
      expect(captured.length).toBe(2)
      for (const call of captured) {
        expect(call.body.resource?.url).toBe('https://torosol.fun/api/x402/game/kelly-allocator')
        expect(call.body.paymentPayload?.resource?.url).toBe('https://torosol.fun/api/x402/game/kelly-allocator')
        expect(call.body.paymentPayload?.extensions?.bazaar).toBeDefined()
        expect(call.body.paymentPayload?.extensions?.bazaar?.info?.input?.method).toBe('POST')
      }
    } finally {
      globalThis.fetch = origFetch
    }
  })

  it('includes extra.facilitator on Base eip155:8453 in /.well-known/x402.json (#1071)', () => {
    const doc = buildWellKnownX402('https://torosol.fun') as any
    const baseAccepts = (doc.accepts as any[]).filter((a) => a.network === 'eip155:8453')
    expect(baseAccepts.length).toBeGreaterThan(0)
    for (const a of baseAccepts) {
      expect(a.extra?.facilitator).toBe('https://facilitator.payai.network')
    }
  })

  it('routes /wrap and /wrap/explore to Discover default and /wrap/launch?mint=<ca> to Launch Studio (#1067)', () => {
    expect(parseWrapSubRoute({ pathname: '/wrap', search: '', hash: '' })).toEqual({ tab: 'explore' })
    expect(parseWrapSubRoute({ pathname: '/wrap/explore', search: '', hash: '' })).toEqual({ tab: 'explore' })
    expect(parseWrapSubRoute({ pathname: '/wrap/launch', search: `?mint=${BONK_MINT}`, hash: '' })).toEqual({
      tab: 'launch',
      prefillMint: BONK_MINT,
    })
    expect(serializeWrapSubRoute({ tab: 'explore' })).toBe('/wrap')
    expect(serializeWrapSubRoute({ tab: 'launch', prefillMint: BONK_MINT })).toBe(`/wrap/launch?mint=${BONK_MINT}`)
  })

  it('injects Cream-Candy og-wrap.png and plain-English OG tags on GET /wrap (#1066)', async () => {
    const baseHtml = `<!doctype html><html><head><title>toroSOL</title><meta property="og:title" content="old" /><meta property="og:description" content="old" /><meta property="og:image" content="https://torosol.fun/og-torosol.png" /><meta name="twitter:title" content="old" /><meta name="twitter:description" content="old" /><meta name="twitter:image" content="https://torosol.fun/og-torosol.png" /><meta name="description" content="old" /></head><body><div id="root"></div></body></html>`
    const env: any = {
      ASSETS: {
        fetch: async () => new Response(baseHtml, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
      },
    }
    const res = await workerDefault.fetch(new Request('https://torosol.fun/wrap'), env, {
      waitUntil: () => {},
      passThroughOnException: () => {},
    } as any)
    expect(res.status).toBe(200)
    const html = await res.text()
    expect(html).toContain('https://torosol.fun/og-wrap.png')
    expect(html).toContain('Make any Solana coin go up-only')
    expect(html).not.toContain('og-torosol.png')
    expect(html).not.toContain('—')
  })
})
