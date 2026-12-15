import { afterEach, describe, expect, test } from 'bun:test'
import { ADDR, fetchLiveTorosolT22FeeBps } from '../functions/api/_shared'
import { PublicKey } from '../functions/api/_sol'
import {
  buildBlenderDepositIx,
  buildBlenderWithdrawIx,
  BLENDER_IX_DISCRIM,
  decodeBlenderSimulationError,
} from '../functions/api/blender'
import { handleGetBounties, resetBountiesCacheForTest } from '../functions/api/bounties'
import { cleanEventForDisplay } from '../functions/api/events'
import { MCP_PROTOCOL_VERSION, MCP_TOOLS } from '../functions/api/mcp'
import { BLENDER_MAINNET_ACCOUNTS } from '../src/lib/blenderInteropMath'
import worker, { type Env } from '../src/worker'
import { serveToroFee } from './_toroFeeRpc'

let restoreFetch = () => {}
afterEach(() => { restoreFetch(); restoreFetch = () => {} })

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
  const nonMainnetTag = ['dev', 'net'].join('')

  test('1. /llms.txt, /llms-full.txt, /skill.md, /openapi.json, /robots.txt, /sitemap.xml & /.well-known/mcp.json serve cleanly', async () => {
    for (const path of ['/llms.txt', '/llms-full.txt', '/skill.md', '/robots.txt']) {
      const res = await worker.fetch(new Request(`https://torosol.fun${path}`), env, makeCtx())
      expect(res.status).toBe(200)
      expect(res.headers.get('Content-Type')).toContain('text/plain')
      const txt = await res.text()
      expect(txt.length).toBeGreaterThan(100)
      expect(txt).not.toContain('\u2014')
      expect(txt.toLowerCase()).not.toContain(nonMainnetTag)
      if (path !== '/robots.txt') {
        expect(txt).toContain(ADDR.TORO_PROTOCOL_PROGRAM)
        expect(txt).toContain('HirHjxmZgxUyigcAPQQVwhu2Q1JxSAtxPcjhHfUKdBkM')
        expect(txt).toContain('9ThRixp46TwtAhjxn2apyojMogQr3vvXUCBCsNrhFSgC')
        expect(txt).toContain('34xEGh8xQdeovFrvP4owSYFsSFWRXyPbfeRe23qHWsbT')
        expect(txt).toContain(BLENDER_MAINNET_ACCOUNTS.vault)
        expect(txt).toContain(BLENDER_MAINNET_ACCOUNTS.venueMarket)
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
    expect(openapi.info.contact?.url).toBe('https://torosol.fun')
    expect(typeof openapi.info['x-guidance']).toBe('string')
    expect(openapi.servers).toHaveLength(1)
    expect(openapi.servers[0].url).toBe('https://torosol.fun')
    expect(openapi.paths['/api/bounties']).toBeDefined()
    expect(openapi.paths['/api/rpc/health']).toBeDefined()
    expect(openapi.paths['/mcp']).toBeDefined()
    expect(openapi.paths['/actions.json']).toBeDefined()
    for (const [p, item] of Object.entries(openapi.paths as Record<string, Record<string, any>>)) {
      for (const m of ['get', 'post', 'put', 'patch', 'delete']) {
        if (!item[m]) continue
        expect(Array.isArray(item[m].security)).toBe(true)
        expect(item[m].summary.length).toBeLessThanOrEqual(63)
        expect(item[m].summary).not.toMatch(/[\u2014\u2013]/)
      }
      expect(p.startsWith('/')).toBe(true)
    }

    const sitemapRes = await worker.fetch(new Request('https://torosol.fun/sitemap.xml'), env, makeCtx())
    expect(sitemapRes.status).toBe(200)
    expect(sitemapRes.headers.get('Content-Type')).toContain('application/xml')
    const xml = await sitemapRes.text()
    expect(xml).toContain('<urlset')
    expect(xml).toContain('https://torosol.fun/llms.txt')

    // Content negotiation: Accept: text/markdown on GET / returns llms.txt directly
    const mdRes = await worker.fetch(
      new Request('https://torosol.fun/', { headers: { Accept: 'text/markdown' } }),
      env,
      makeCtx(),
    )
    expect(mdRes.status).toBe(200)
    expect(mdRes.headers.get('Content-Type')).toContain('text/markdown')
    expect(mdRes.headers.get('Vary')).toContain('Accept')
    const mdTxt = await mdRes.text()
    expect(mdTxt).toContain('# torosol.fun')
    expect(mdTxt).toContain('CLOSED (read-only archive)')
    expect(mdTxt).toContain('https://torosol.fun/api/rpc/health')
    expect(mdTxt).not.toContain('null/api/rpc/health')
    expect(mdTxt).not.toContain('\u2014')

    // HTML response on GET / must also emit Vary: Accept to prevent CDN cache collision
    const htmlRes = await worker.fetch(
      new Request('https://torosol.fun/', { headers: { Accept: 'text/html' } }),
      env,
      makeCtx(),
    )
    expect(htmlRes.status).toBe(200)
    expect(htmlRes.headers.get('Vary')).toContain('Accept')

    for (const mcpPath of ['/.well-known/mcp.json', '/api/mcp']) {
      const res = await worker.fetch(new Request(`https://torosol.fun${mcpPath}`), env, makeCtx())
      expect(res.status).toBe(200)
      const json = (await res.json()) as any
      expect(json.name).toBe('torosol-mcp')
      expect(json.custody).toBe('non-custodial')
      expect(json.kvWrites).toBe(0)
      expect(json.toolCount).toBe(MCP_TOOLS.length)
      expect(MCP_TOOLS.some((tool) => tool.name === 'discover_blender')).toBe(true)
    }
    // GET /mcp returns link-checker-safe 200 server metadata JSON
    const getMcp = await worker.fetch(new Request('https://torosol.fun/mcp'), env, makeCtx())
    expect(getMcp.status).toBe(200)
    const getMcpJson = (await getMcp.json()) as any
    expect(getMcpJson.name).toBe('torosol-mcp')
    expect(getMcpJson.toolCount).toBe(MCP_TOOLS.length)
  }, 20_000)

  test('2. POST /mcp Streamable HTTP JSON-RPC 2.0 handles initialize, tools/list, resources, prompts & OPTIONS CORS', async () => {
    // Separate live reads of the fee can disagree when one is rate limited, so all of them get the same answer.
    restoreFetch = serveToroFee()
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
    expect(listJson.result.tools.length).toBe(MCP_TOOLS.length)
    expect(listJson.result.tools.some((t: any) => t.name === 'list_bounties')).toBe(true)
    expect(listJson.result.tools.some((t: any) => t.name === 'prepare_route')).toBe(true)
    expect(listJson.result.tools.some((t: any) => t.name === 'simulate_delta_neutral_torosol_lp')).toBe(true)
    expect(listText).not.toContain('100 in Epoch 1104')

    const liveFee = await fetchLiveTorosolT22FeeBps(env)
    if (liveFee.source === 'onchain') {
      expect(liveFee.bps).toBeGreaterThanOrEqual(0)
      expect(liveFee.bps).toBeLessThanOrEqual(10000)
    } else expect(liveFee.bps).toBeNull()
    if (PAID_RPC) {
      expect(liveFee.source).toBe('onchain')
      expect(liveFee.epoch).toBeGreaterThanOrEqual(1104)
    }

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
    expect(simText.toLowerCase()).not.toContain(nonMainnetTag)
    const simJson = JSON.parse(simText)
    const parsedSim = JSON.parse(simJson.result.content[0].text)
    expect(parsedSim.cluster).toBe('mainnet-beta')
    expect(parsedSim.netDeltaBps).toBeNull()
    expect(parsedSim.fLpPct).toBeNull()
    expect(parsedSim.torosolT22FeeBps).toBe(liveFee.bps)
    expect(parsedSim.torosolT22FeeSource).toBe(liveFee.source)
    expect(parsedSim.programs.blenderVaults).toBe('HirHjxmZgxUyigcAPQQVwhu2Q1JxSAtxPcjhHfUKdBkM')
    expect(parsedSim.programs.blenderBinary).toBe('9ThRixp46TwtAhjxn2apyojMogQr3vvXUCBCsNrhFSgC')
    expect(parsedSim.programs.blenderVenue).toBe('34xEGh8xQdeovFrvP4owSYFsSFWRXyPbfeRe23qHWsbT')

    const restSim = await worker.fetch(
      new Request('https://torosol.fun/api/blender/simulate?mode=marginfi_hybrid_gamma&equity=10&leverage=3'),
      env,
      makeCtx(),
    )
    expect(restSim.status).toBe(200)
    const restText = await restSim.text()
    expect(restText).not.toContain('\u2014')
    expect(restText.toLowerCase()).not.toContain(nonMainnetTag)
    const restJson = JSON.parse(restText)
    expect(restJson.ok).toBe(true)
    expect(restJson.kvWrites).toBe(0)
    expect(restJson.cluster).toBe('mainnet-beta')
    expect(restJson.netDeltaBps).toBeNull()
    expect(restJson.fLpPct).toBeNull()
    expect(restJson.torosolT22FeeBps).toBe(liveFee.bps)
    expect(restJson.torosolT22FeeSource).toBe(liveFee.source)
    expect(restJson.programs.blenderVaults).toBe('HirHjxmZgxUyigcAPQQVwhu2Q1JxSAtxPcjhHfUKdBkM')
    expect(restJson.programs.blenderBinary).toBe('9ThRixp46TwtAhjxn2apyojMogQr3vvXUCBCsNrhFSgC')
    expect(restJson.programs.blenderVenue).toBe('34xEGh8xQdeovFrvP4owSYFsSFWRXyPbfeRe23qHWsbT')
    expect(restJson.mainnetAccounts.vault).toBe(BLENDER_MAINNET_ACCOUNTS.vault)
    expect(restJson.mainnetAccounts.venueMarket).toBe(BLENDER_MAINNET_ACCOUNTS.venueMarket)
    expect(restJson.mainnetAccounts.binaryMarket).toBe(BLENDER_MAINNET_ACCOUNTS.binaryMarket)

    const overrideZeroSim = await worker.fetch(
      new Request('https://torosol.fun/api/blender/simulate?mode=marginfi_hybrid_gamma&equity=10&leverage=3&reserveBufferBps=200&wbBps=5000&torosolT22FeeBps=0'),
      env,
      makeCtx(),
    )
    expect(overrideZeroSim.status).toBe(200)
    const overrideZeroJson = (await overrideZeroSim.json()) as any
    expect(overrideZeroJson.torosolT22FeeBps).toBe(0)
    expect(overrideZeroJson.torosolT22FeeSource).toBe('override')
    expect(overrideZeroJson.t22InboundFeeCost).toBe(0)

    const override100Sim = await worker.fetch(
      new Request('https://torosol.fun/api/blender/simulate?mode=marginfi_hybrid_gamma&equity=10&leverage=3&reserveBufferBps=200&wbBps=5000&torosolT22FeeBps=100'),
      env,
      makeCtx(),
    )
    expect(override100Sim.status).toBe(200)
    const override100Json = (await override100Sim.json()) as any
    expect(override100Json.torosolT22FeeBps).toBe(100)
    expect(override100Json.torosolT22FeeSource).toBe('override')
    expect(override100Json.t22InboundFeeCost).toBeCloseTo(0.042, 4)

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

  test.skipIf(!PAID_RPC)('3. Live Mainnet GET /api/bounties & MCP tools/call (list_bounties + quote_route) return real on-chain data (0 KV writes)', async () => {
    resetBountiesCacheForTest()

    const bounties = await handleGetBounties(env)
    expect(bounties.programId).toBe(ADDR.TORO_PROTOCOL_PROGRAM)
    expect(bounties.prepareCrankEndpoint).toBe('/api/prepare-crank')
    expect(bounties.bounties.length).toBeGreaterThanOrEqual(4)
    expect(bounties.routerFeeVault.address.length).toBeGreaterThanOrEqual(32)
    // An unknown NAV is allowed, but not for toroSOL itself.
    expect(bounties.bounties.find((b) => b.mint === ADDR.TORO_MINT)?.navFloor).toBeGreaterThan(0.5)
    for (const b of bounties.bounties) {
      if (b.navFloor !== null) expect(b.navFloor).toBeGreaterThan(0.5)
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

  test('4. Unified /blender/ routing, /api/rpc allowlist, bit-exact deposit/withdraw ixs, and Recent Activity 0.0000 cleanup', async () => {
    // 1. /blender redirects cleanly to /blender/ and /blender/ fetches /blender/index.html from ASSETS
    const redir = await worker.fetch(new Request('https://torosol.fun/blender'), env, makeCtx())
    expect(redir.status).toBe(301)
    expect(redir.headers.get('Location')).toBe('https://torosol.fun/blender/')

    const fetchedUrls: string[] = []
    const blenderEnv: Env = {
      ...env,
      ASSETS: {
        fetch: async (req: Request) => {
          fetchedUrls.push(new URL(req.url).pathname)
          return new Response('<html><body>blender-terminal</body></html>', {
            headers: { 'Content-Type': 'text/html' },
          })
        },
      } as unknown as Fetcher,
    }
    const blenderPage = await worker.fetch(new Request('https://torosol.fun/blender/'), blenderEnv, makeCtx())
    expect(blenderPage.status).toBe(200)
    expect(fetchedUrls[0]).toBe('/blender/')
    const blenderSub = await worker.fetch(new Request('https://torosol.fun/blender/vaults'), blenderEnv, makeCtx())
    expect(blenderSub.status).toBe(200)
    expect(fetchedUrls[1]).toBe('/blender/')

    // 2. /api/rpc rejects disallowed methods
    const badRpc = await worker.fetch(
      new Request('https://torosol.fun/api/rpc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'requestAirdrop', params: [] }),
      }),
      env,
      makeCtx(),
    )
    expect(badRpc.status).toBe(403)

    // 3. Bit-exact Anchor v2 1-byte deposit (15 accounts, disc=5) and withdraw (24 accounts, disc=6)
    const dummyVault = {
      address: new PublicKey(BLENDER_MAINNET_ACCOUNTS.vault),
      venueProgram: new PublicKey('34xEGh8xQdeovFrvP4owSYFsSFWRXyPbfeRe23qHWsbT'),
      venueMarket: new PublicKey(BLENDER_MAINNET_ACCOUNTS.venueMarket),
      quoteMint: new PublicKey(ADDR.USDC_MINT),
      baseMint: new PublicKey(ADDR.TORO_MINT),
      shareMint: new PublicKey(BLENDER_MAINNET_ACCOUNTS.vaultShareMint),
      quoteVault: new PublicKey(ADDR.ORCA_SOL_POOL),
      baseVault: new PublicKey(ADDR.ORCA_USDC_POOL),
      shortPool: new PublicKey(BLENDER_MAINNET_ACCOUNTS.shortPool),
      shortReceiptVault: new PublicKey(ADDR.STAKE_POOL),
      perpPosition: new PublicKey(BLENDER_MAINNET_ACCOUNTS.perpPosition),
      lpPosition: new PublicKey(BLENDER_MAINNET_ACCOUNTS.lpPosition),
      quoteTokenProgram: new PublicKey(ADDR.TOKEN_PROGRAM),
      baseTokenProgram: new PublicKey(ADDR.TOKEN_2022_PROGRAM),
      shareTokenProgram: new PublicKey(ADDR.TOKEN_2022_PROGRAM),
      vaultId: 1n,
      totalShares: 0n,
      lastNavQuote: 0n,
      withdrawFeeBps: 10,
      quoteDecimals: 6,
      baseDecimals: 9,
      shareDecimals: 9,
      depositsPaused: false,
    }
    const userPk = new PublicKey(ADDR.OPERATOR)
    const depIx = buildBlenderDepositIx({
      depositor: userPk,
      vault: dummyVault,
      depositorQuoteAccount: userPk,
      depositorShareAccount: userPk,
      quoteIn: 10_000_000n,
      minSharesOut: 9_900_000_000n,
    })
    expect(depIx.programId.toBase58()).toBe('HirHjxmZgxUyigcAPQQVwhu2Q1JxSAtxPcjhHfUKdBkM')
    expect(depIx.keys.length).toBe(17)
    expect(depIx.keys.slice(-2).every(k => !k.isSigner && !k.isWritable)).toBe(true)
    expect(depIx.data.length).toBe(17)
    expect(depIx.data[0]).toBe(BLENDER_IX_DISCRIM.deposit)

    const wdIx = buildBlenderWithdrawIx({
      withdrawer: userPk,
      vault: dummyVault,
      withdrawerQuoteAccount: userPk,
      withdrawerShareAccount: userPk,
      sharesIn: 1_000_000_000n,
      minQuoteOut: 990_000n,
    })
    expect(wdIx.programId.toBase58()).toBe('HirHjxmZgxUyigcAPQQVwhu2Q1JxSAtxPcjhHfUKdBkM')
    expect(wdIx.keys.length).toBe(24)
    expect(wdIx.data.length).toBe(17)
    expect(wdIx.data[0]).toBe(BLENDER_IX_DISCRIM.withdraw)

    // 4. Recent Activity 0.0000 noise filtering and rewriting
    const baseEv = {
      sig: 'test1',
      ixIndex: 0,
      slot: 1,
      blockTime: 1,
      kind: 'CRANK_60_40',
      decodeSource: 'emit_cpi',
      mint: ADDR.TORO_MINT,
      symbol: 'toroSOL',
      actor: ADDR.OPERATOR,
      amountIn: 0,
      amountOut: 0,
      toroBurned: 0,
      navAfter: 2.87,
      feeBps: 200,
      label: '60/40 CRANK',
      detail: 'Burned 0.000000 toroSOL + 0.0000 asset, added POL delta 0',
      rawJson: '{}',
    }
    expect(cleanEventForDisplay(baseEv)).toBeNull()
    const cleanMint = cleanEventForDisplay({
      ...baseEv,
      kind: 'MINT',
      amountOut: 0.0103,
      detail: '0.0000 SOL -> 0.0103 toroSOL',
    })
    expect(cleanMint?.detail).toBe('Minted 0.0103 toroSOL (0% NAV)')
    const cleanSwap = cleanEventForDisplay({
      ...baseEv,
      kind: 'SWAP',
      amountIn: 0.0946,
      detail: '0.0000 toroSOL (0.0946 SOL leg)',
    })
    expect(cleanSwap?.detail).toBe('Orca swap (0.0946 SOL)')

    // 5. Human-readable VaultError & SPL simulation error decoder
    expect(decodeBlenderSimulationError({ InstructionError: [1, { Custom: 12005 }] }, [], 'deposit')).toContain(
      'oracle refresh',
    )
    expect(decodeBlenderSimulationError({ InstructionError: [1, { Custom: 1 }] }, [], 'deposit')).toContain(
      'Insufficient USDC',
    )
    expect(decodeBlenderSimulationError('AccountNotFound', [], 'withdraw')).toContain('bVAULT')
  })

  test('5. All 4 Blender Solana Actions v2.2 Blinks endpoints (/api/actions/{deposit,short,long,hedge}) serve GET & POST', async () => {
    for (const kind of ['deposit', 'short', 'long', 'hedge'] as const) {
      const getRes = await worker.fetch(new Request(`https://torosol.fun/api/actions/${kind}`), env, makeCtx())
      expect(getRes.status).toBe(200)
      expect(getRes.headers.get('X-Action-Version')).toBe('2.4')
      expect(getRes.headers.get('X-Blockchain-Ids')).toBe('solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp')
      const getText = await getRes.text()
      expect(getText).not.toContain('\u2014')
      expect(getText.toLowerCase()).not.toContain(nonMainnetTag)
      const getJson = JSON.parse(getText)
      expect(getJson.type).toBe('action')
      expect(Array.isArray(getJson.links.actions)).toBe(true)

      const postRes = await worker.fetch(
        new Request(`https://torosol.fun/api/actions/${kind}?amount=1`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ account: ADDR.OPERATOR }),
        }),
        env,
        makeCtx(),
      )
      // Wave 3 sBPFv3 programs are live on mainnet; POST returns 200 once a Wave 3 vault/pool/market is initialized,
      // or cleanly refuses legacy v1 accounts with HTTP 400 (never targeting retired 8gyrzcYi/9ENg28pf/55U6wiXK!).
      expect([200, 400]).toContain(postRes.status)
      if (postRes.status === 200) {
        expect(postRes.headers.get('X-Action-Version')).toBe('2.4')
        const postJson = (await postRes.json()) as any
        expect(postJson.type).toBe('transaction')
        expect(typeof postJson.transaction).toBe('string')
        expect(postJson.transaction.length).toBeGreaterThan(100)
      }
    }

    // BinaryMarket #1 enforces unit_collateral = 1.00 USDC on mainnet; < 1 USDC must return clean HTTP 400
    const subUnitHedge = await worker.fetch(
      new Request('https://torosol.fun/api/actions/hedge?amount=0.1', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ account: ADDR.OPERATOR }),
      }),
      env,
      makeCtx(),
    )
    expect(subUnitHedge.status).toBe(400)
  }, 20_000)
})
