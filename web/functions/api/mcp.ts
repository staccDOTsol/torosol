// Remote Stateless Streamable HTTP MCP Endpoint for https://torosol.fun/mcp
// Supports MCP 2025-03-26 & 2025-06-18 JSON-RPC 2.0, GET /api/mcp, GET /.well-known/mcp.json.
// Non-custodial tools (reads + quotes + simulated unsigned Solana txs),
// 3 resources, 2 prompts, ZERO npm deps, ZERO KV writes, ZERO server signing keys!

import { ADDR, rpcCall, type WorkerEnv } from './_shared'
import { buildArenaState } from './state'
import { handleGetAssets } from './assets'
import { handleGetCandles } from './candles'
import { handleGetEvents } from './events'
import { handleGetPortfolio } from './portfolio'
import { handleLpPools } from './lp-pools'
import { handleGetBounties } from './bounties'
import { handlePrepareRoute } from './prepare-route'
import { handlePrepareMint } from './prepare-mint'
import { handlePrepareBurn, type PrepareBurnRequest } from './prepare-burn'
import { handlePrepareCrank, type CrankActionKind } from './prepare-crank'
import { handlePrepareCreate } from './prepare-create'
import { handleDiscoverBlender } from './blender'
import { buildLlmsTxt } from './agentDiscovery'
import { blenderScenario } from './_blenderScenario'

export const MCP_PROTOCOL_VERSION = '2025-03-26'
export const MCP_SERVER_INFO = {
  name: 'torosol-mcp',
  version: '2.2.0',
}

export const MCP_CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers':
    'Content-Type, Accept, Authorization, Mcp-Protocol-Version, Mcp-Session-Id, Last-Event-ID',
  'Access-Control-Expose-Headers': 'Mcp-Session-Id, Mcp-Protocol-Version',
  'Mcp-Protocol-Version': MCP_PROTOCOL_VERSION,
}

interface McpToolDef {
  name: string
  description: string
  annotations: {
    readOnlyHint: boolean
    destructiveHint: boolean
    idempotentHint: boolean
    openWorldHint: boolean
  }
  inputSchema: Record<string, unknown>
}

export const MCP_TOOLS: McpToolDef[] = [
  {
    name: 'get_protocol_state',
    description: 'Fetch live toroSOL NAV, live epoch-scheduled fee telemetry, StakePool backing, 24h DEX volume, and Orca pools.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_assets',
    description: 'List all live toroSOL, LaunchedLst, and recursive PR #694 WrapVault assets with 3-rail fees, authorities, and sparklines.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', description: 'Optional filter: TOROSOL | LAUNCHED_LST | WRAPPED_SPL_T22' },
        q: { type: 'string', description: 'Optional search substring by symbol or mint' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_candles',
    description: 'Fetch real on-chain OHLCV candles with monotonic NAV floor overlay and burn markers.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        mint: { type: 'string', description: 'Solana mint address (defaults to toroSOL)' },
        tf: { type: 'string', enum: ['1m', '5m', '15m', '1h', '4h', '1d'], default: '15m' },
        limit: { type: 'integer', minimum: 10, maximum: 500, default: 120 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'list_events',
    description: 'Fetch live decoded Anchor emit_cpi! + Token-2022 Burn + Swap + 60/40 Crank events.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        mint: { type: 'string', description: 'Optional mint address filter' },
        kind: { type: 'string', description: 'Optional event kind filter (CRANK_60_40, BURN, SWAP, MINT, FEE_LEVER)' },
        limit: { type: 'integer', minimum: 1, maximum: 250, default: 50 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_portfolio',
    description: 'Inspect a Solana wallet across SOL, toroSOL, LaunchedLsts, and WrapVaults with auto floor gain and holder rank.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      required: ['wallet'],
      properties: { wallet: { type: 'string', description: 'Solana wallet public key' } },
      additionalProperties: false,
    },
  },
  {
    name: 'list_lp_pools',
    description: 'List live Orca Whirlpool CLMM pools in the toroSOL Kingmaker fleet with TVL, tick state, and fee rates.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_bounties',
    description: 'List live permissionless 62c8kgj1 searcher & keeper bounties (withheld balances, OOR pairs, bounty pools, Dutch auctions, RouterFeeVault).',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_tx_status',
    description: 'Check Solana mainnet confirmation status for a transaction signature.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      required: ['signature'],
      properties: { signature: { type: 'string', description: 'Base58 Solana transaction signature' } },
      additionalProperties: false,
    },
  },
  {
    name: 'quote_route',
    description: 'Get exact post-T22-fee and post-StakePool-fee quote across SOL, USDC, toroSOL, LaunchedLsts, and recursive Shield Wraps (read-only).',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      required: ['inMint', 'outMint', 'amount'],
      properties: {
        inMint: { type: 'string' },
        outMint: { type: 'string' },
        amount: { type: 'number' },
        slippageBps: { type: 'integer', default: 150 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'quote_exit',
    description: 'Quote instant StakePool / Sanctum SOL exit for toroSOL (read-only).',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      required: ['amount'],
      properties: {
        amount: { type: 'number', description: 'toroSOL amount to redeem (alias: toroAmount)' },
        toroAmount: { type: 'number', description: 'Alias for amount' },
        mint: { type: 'string', description: 'Optional; toroSOL only for instant exit quotes' },
        payer: { type: 'string', description: 'Optional wallet for balance-aware quotes' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'prepare_route',
    description: 'Build & simulate an unsigned non-custodial v0/0x81-v1 atomic swap, wrap, unwrap, or LST route transaction.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    inputSchema: {
      type: 'object',
      required: ['payer', 'inMint', 'outMint', 'amount'],
      properties: {
        payer: { type: 'string' },
        inMint: { type: 'string' },
        outMint: { type: 'string' },
        amount: { type: 'number' },
        slippageBps: { type: 'integer', default: 150 },
        txVersion: { type: 'string', enum: ['v0', 'v1'] },
        ref: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'prepare_mint_torosol',
    description: 'Build an unsigned 0% fee direct StakePool DepositSol transaction to mint toroSOL at exact NAV.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    inputSchema: {
      type: 'object',
      required: ['payer', 'solAmount'],
      properties: {
        payer: { type: 'string' },
        solAmount: { type: 'number' },
        referrer: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'prepare_burn_or_redeem',
    description: 'Build & simulate an unsigned burn-to-floor or instant StakePool/Sanctum redeem transaction.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    inputSchema: {
      type: 'object',
      required: ['payer'],
      properties: {
        payer: { type: 'string' },
        mode: { type: 'string', enum: ['burn', 'redeem', 'sink'], default: 'burn' },
        mint: { type: 'string' },
        amount: { type: 'number', description: 'toroSOL amount for burn/redeem, or SOL amount for sink' },
        toroAmount: { type: 'number', description: 'Alias for amount (burn/redeem)' },
        solAmount: { type: 'number', description: 'Alias for amount (sink)' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'prepare_crank',
    description: 'Build & simulate an unsigned permissionless 60/40 crank transaction earning a 1.5% on-chain caller bounty.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    inputSchema: {
      type: 'object',
      required: ['payer'],
      properties: {
        payer: { type: 'string' },
        mint: { type: 'string' },
        action: {
          type: 'string',
          enum: [
            'auto',
            'harvest_lst',
            'harvest_wrap',
            'crank_60_40',
            'crank_adaptive_fee',
            'handle_graph',
            'flush_router_fee_vault',
          ],
          default: 'auto',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'prepare_launch',
    description: 'Build & simulate unsigned launchpad transactions for a new StakePool T22 LST or PR #694 Shield Wrap.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    inputSchema: {
      type: 'object',
      required: ['creator', 'mode', 'name', 'symbol'],
      properties: {
        creator: { type: 'string' },
        mode: { type: 'string', enum: ['lst', 'wrap'] },
        name: { type: 'string' },
        symbol: { type: 'string' },
        underlyingMint: { type: 'string' },
        feeRegime: { type: 'string', enum: ['composable', 'balanced', 'burn-engine'] },
        seedSol: { type: 'number' },
        bootstrapPool: { type: 'boolean' },
        nonceHex: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'discover_blender',
    description: 'List confirmed Solana mainnet Blender vaults, receipt pools, venue banks, venue markets, and binary markets with their account links.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'simulate_delta_neutral_torosol_lp',
    description: 'Read confirmed Blender vault and toroSOL transfer-fee accounts. Optional caller-supplied inputs calculate a hypothetical allocation. Missing inputs or unobserved realized APR return null.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['cash_and_carry', 'clmm_delta_neutral', 'marginfi_hybrid_gamma'] },
        equityAmount: {type:'number',description:'Assumed quote-currency equity'},
        leverage: {type:'number',minimum:1,maximum:20}, wbBps: {type:'integer',minimum:0,maximum:10000},
        reserveBufferBps: {type:'integer'}, marginfiBorrowBps: {type:'integer'}, outOfRangeHedgeBps: {type:'integer'},
        torosolT22FeeBps: {type:'integer',description:'Assumed uncapped transfer-fee rate for the scenario'},
        lpFeeAprPct: {type:'number'}, fundingAprPct: {type:'number',description:'Signed annual funding received by a short'},
        torosolNavApyPct: {type:'number'}, marginfiBorrowAprPct: {type:'number'},
      },
      additionalProperties: false,
    },
  },
]

const MCP_RESOURCES = [
  {
    uri: 'torosol://protocol/state',
    name: 'Live Protocol State',
    description: 'Real-time toroSOL NAV, live epoch-scheduled fee schedule, StakePool backing, and Orca pools.',
    mimeType: 'application/json',
  },
  {
    uri: 'torosol://protocol/assets',
    name: 'Live Ecosystem Assets',
    description: 'All live toroSOL, LaunchedLst, and PR #694 WrapVault assets with 3-rail fees.',
    mimeType: 'application/json',
  },
  {
    uri: 'torosol://docs/llms',
    name: 'torosol.fun Agent Documentation',
    description: 'Canonical llms.txt reference for toroSOL and toro-protocol v2.2.',
    mimeType: 'text/plain',
  },
]

const MCP_PROMPTS = [
  {
    name: 'discover_best_toro_yield',
    description: 'Compare live toroSOL, LaunchedLst, and recursive WrapVault floors, live epoch-scheduled fees, and direct 0% mint quotes.',
    arguments: [
      { name: 'budgetSol', description: 'Optional SOL budget to quote', required: false },
    ],
  },
  {
    name: 'build_crank_or_swap_plan',
    description: 'Inspect live searcher bounties or quote an atomic route and prepare an unsigned simulated Solana transaction.',
    arguments: [
      { name: 'wallet', description: 'User Solana wallet public key', required: true },
      { name: 'goal', description: 'Goal: crank | mint | swap | launch', required: false },
    ],
  },
]

function mcpJson(payload: unknown, status = 200): Response {
  const isNullBody = status === 204 || status === 202
  return new Response(isNullBody ? null : JSON.stringify(payload), {
    status,
    headers: {
      ...(isNullBody ? {} : { 'Content-Type': 'application/json; charset=utf-8' }),
      'Cache-Control': 'no-store',
      ...MCP_CORS_HEADERS,
    },
  })
}

/**
 * Maps MCP `quote_exit` / `prepare_burn_or_redeem` arguments onto the exact `PrepareBurnRequest`
 * contract (`toroAmount` / `solAmount`, NOT `amount`). Accepts `amount` and `toroAmount` aliases.
 * MCP `mode: "sink"` maps to `burn_sol` (SOL -> burnt-toroSOL sink, disc 3).
 */
export function buildMcpBurnRequest(
  args: Record<string, any>,
  tool: 'quote_exit' | 'prepare_burn_or_redeem',
): PrepareBurnRequest {
  const rawAmount = args.toroAmount ?? args.amount ?? args.solAmount
  const amount = rawAmount !== undefined && rawAmount !== null && rawAmount !== '' ? Number(rawAmount) : NaN
  if (tool === 'quote_exit') {
    return {
      payer: args.payer ? String(args.payer) : ADDR.OPERATOR,
      mode: 'redeem',
      toroAmount: amount,
      quoteOnly: true,
    }
  }
  const rawMode = String(args.mode || 'burn').toLowerCase()
  const mode: 'burn' | 'burn_sol' | 'redeem' =
    rawMode === 'redeem' ? 'redeem' : rawMode === 'sink' || rawMode === 'burn_sol' ? 'burn_sol' : 'burn'
  return {
    payer: String(args.payer || ''),
    mode,
    ...(mode === 'burn_sol' ? { solAmount: amount } : { toroAmount: amount }),
    ...(args.quoteOnly === true ? { quoteOnly: true } : {}),
  }
}

async function executeMcpTool(env: WorkerEnv, name: string, args: Record<string, any>): Promise<unknown> {
  switch (name) {
    case 'get_protocol_state':
      return buildArenaState(env)
    case 'list_assets':
      return handleGetAssets(env, { kind: args.kind, q: args.q })
    case 'get_candles':
      return handleGetCandles(env, { mint: args.mint, tf: args.tf, limit: args.limit })
    case 'list_events':
      return handleGetEvents(env, { mint: args.mint, kind: args.kind, limit: args.limit })
    case 'get_portfolio':
      return handleGetPortfolio(env, String(args.wallet || ''))
    case 'list_lp_pools':
      return handleLpPools(env)
    case 'list_bounties':
      return handleGetBounties(env)
    case 'get_tx_status': {
      const sig = String(args.signature || '').trim()
      if (!sig || sig.length < 32) throw new Error('Invalid transaction signature')
      const res = await rpcCall<{ value: Array<Record<string, unknown> | null> }>(env, 'getSignatureStatuses', [
        [sig],
        { searchTransactionHistory: true },
      ])
      return { signature: sig, status: res?.value?.[0] ?? null }
    }
    case 'quote_route':
      return handlePrepareRoute(env, {
        inMint: String(args.inMint || ''),
        outMint: String(args.outMint || ''),
        amount: Number(args.amount),
        slippageBps: args.slippageBps !== undefined ? Number(args.slippageBps) : 150,
        quoteOnly: true,
      })
    case 'quote_exit':
      return handlePrepareBurn(env, buildMcpBurnRequest(args, 'quote_exit'))
    case 'prepare_route':
      return handlePrepareRoute(env, {
        payer: String(args.payer || ''),
        inMint: String(args.inMint || ''),
        outMint: String(args.outMint || ''),
        amount: Number(args.amount),
        slippageBps: args.slippageBps !== undefined ? Number(args.slippageBps) : 150,
        txVersion: args.txVersion === 'v1' ? 'v1' : 'v0',
        ref: args.ref ? String(args.ref) : undefined,
      })
    case 'prepare_mint_torosol':
      return handlePrepareMint(env, {
        payer: String(args.payer || ''),
        solAmount: Number(args.solAmount),
        referrer: args.referrer ? String(args.referrer) : undefined,
      })
    case 'prepare_burn_or_redeem':
      return handlePrepareBurn(env, buildMcpBurnRequest(args, 'prepare_burn_or_redeem'))
    case 'prepare_crank':
      return handlePrepareCrank(env, {
        payer: String(args.payer || ''),
        mint: args.mint ? String(args.mint) : undefined,
        action: (args.action ? String(args.action) : 'auto') as CrankActionKind,
      })
    case 'prepare_launch':
      return handlePrepareCreate(env, {
        creator: String(args.creator || ''),
        mode: args.mode === 'wrap' ? 'wrap' : 'lst',
        name: String(args.name || ''),
        symbol: String(args.symbol || ''),
        underlyingMint: args.underlyingMint ? String(args.underlyingMint) : undefined,
        feeRegime: args.feeRegime ? String(args.feeRegime) : undefined,
        seedSol: args.seedSol !== undefined ? Number(args.seedSol) : undefined,
        bootstrapPool: typeof args.bootstrapPool === 'boolean' ? args.bootstrapPool : undefined,
        nonceHex: args.nonceHex ? String(args.nonceHex) : undefined,
      })
    case 'discover_blender':
      return handleDiscoverBlender(env)
    case 'simulate_delta_neutral_torosol_lp':
      return blenderScenario(env, args)
    default:
      throw new Error(`Unknown MCP tool: ${name}`)
  }
}

async function handleSingleJsonRpc(
  env: WorkerEnv,
  req: Record<string, unknown>,
): Promise<Record<string, unknown> | null> {
  const id = req.id ?? null
  const method = typeof req.method === 'string' ? req.method : ''
  const params = (req.params && typeof req.params === 'object' ? req.params : {}) as Record<string, any>

  // Notifications have no id and require no JSON-RPC response object
  if (method.startsWith('notifications/')) {
    return null
  }

  try {
    switch (method) {
      case 'initialize':
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: MCP_PROTOCOL_VERSION,
            capabilities: {
              tools: { listChanged: false },
              resources: { subscribe: false, listChanged: false },
              prompts: { listChanged: false },
            },
            serverInfo: MCP_SERVER_INFO,
            instructions:
              'Non-custodial Solana mainnet MCP for torosol.fun and toro-protocol v2.2. Always check live fees with list_assets or quote_route before preparing unsigned transactions.',
          },
        }
      case 'ping':
        return { jsonrpc: '2.0', id, result: {} }
      case 'tools/list':
        return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } }
      case 'tools/call': {
        const toolName = String(params.name || '')
        const toolArgs = (params.arguments && typeof params.arguments === 'object' ? params.arguments : {}) as Record<string, any>
        const data = await executeMcpTool(env, toolName, toolArgs)
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(data) }],
            structuredContent: typeof data === 'object' && data !== null ? data : { value: data },
            isError: false,
          },
        }
      }
      case 'resources/list':
        return { jsonrpc: '2.0', id, result: { resources: MCP_RESOURCES } }
      case 'resources/read': {
        const uri = String(params.uri || '')
        if (uri === 'torosol://protocol/state') {
          const data = await buildArenaState(env)
          return {
            jsonrpc: '2.0',
            id,
            result: { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(data) }] },
          }
        }
        if (uri === 'torosol://protocol/assets') {
          const data = await handleGetAssets(env)
          return {
            jsonrpc: '2.0',
            id,
            result: { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(data) }] },
          }
        }
        if (uri === 'torosol://docs/llms') {
          const text = await buildLlmsTxt(env, false)
          return {
            jsonrpc: '2.0',
            id,
            result: { contents: [{ uri, mimeType: 'text/plain', text }] },
          }
        }
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32002, message: `Resource not found: ${uri}` },
        }
      }
      case 'prompts/list':
        return { jsonrpc: '2.0', id, result: { prompts: MCP_PROMPTS } }
      case 'prompts/get': {
        const promptName = String(params.name || '')
        const pArgs = (params.arguments && typeof params.arguments === 'object' ? params.arguments : {}) as Record<string, string>
        if (promptName === 'discover_best_toro_yield') {
          const budget = pArgs.budgetSol || '1'
          return {
            jsonrpc: '2.0',
            id,
            result: {
              description: 'Analyze live toroSOL ecosystem yields and direct 0% NAV mint options.',
              messages: [
                {
                  role: 'user',
                  content: {
                    type: 'text',
                    text: `Call list_assets and get_protocol_state, compare live floor gain, live epoch-scheduled fees, and call quote_route for ${budget} SOL into toroSOL and stacc.`,
                  },
                },
              ],
            },
          }
        }
        if (promptName === 'build_crank_or_swap_plan') {
          const wallet = pArgs.wallet || '<USER_SOLANA_WALLET>'
          const goal = pArgs.goal || 'crank'
          return {
            jsonrpc: '2.0',
            id,
            result: {
              description: 'Inspect live bounties or routes and build an unsigned simulated transaction.',
              messages: [
                {
                  role: 'user',
                  content: {
                    type: 'text',
                    text: `For wallet ${wallet} with goal=${goal}: inspect list_bounties and list_assets, verify live fees, then build a non-custodial simulated unsigned transaction using prepare_crank or prepare_route.`,
                  },
                },
              ],
            },
          }
        }
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: `Unknown prompt: ${promptName}` },
        }
      }
      default:
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Method not found: ${method}` },
        }
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err || 'MCP tool execution failed')
    if (method === 'tools/call') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify({ error: msg }) }],
          isError: true,
        },
      }
    }
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32000, message: msg },
    }
  }
}

export function buildMcpManifest(origin = 'https://torosol.fun') {
  return {
    name: MCP_SERVER_INFO.name,
    version: MCP_SERVER_INFO.version,
    protocolVersion: MCP_PROTOCOL_VERSION,
    transport: 'streamable-http',
    endpoint: `${origin}/mcp`,
    openapi: `${origin}/openapi.json`,
    llmsTxt: `${origin}/llms.txt`,
    actionsJson: `${origin}/actions.json`,
    custody: 'non-custodial',
    auth: 'none',
    kvWrites: 0,
    toolCount: MCP_TOOLS.length,
    tools: MCP_TOOLS.map((t) => ({
      name: t.name,
      description: t.description,
      readOnly: t.annotations.readOnlyHint,
    })),
    resources: MCP_RESOURCES.map((r) => r.uri),
    prompts: MCP_PROMPTS.map((p) => p.name),
  }
}

/** SEP-1649 style static MCP server card (`/.well-known/mcp/server-card.json`). */
export function buildMcpServerCard(origin = 'https://torosol.fun') {
  return {
    $schema: 'https://static.modelcontextprotocol.io/schemas/mcp-server-card/v1.json',
    version: '1.0',
    protocolVersion: MCP_PROTOCOL_VERSION,
    serverInfo: {
      name: MCP_SERVER_INFO.name,
      title: 'torosol.fun toroSOL MCP',
      version: MCP_SERVER_INFO.version,
    },
    description:
      'Non-custodial Solana mainnet MCP for toroSOL and toro-protocol: live NAV, candles, events, bounties, quotes, and unsigned transaction builders.',
    websiteUrl: origin,
    transport: { type: 'streamable-http', endpoint: `${origin}/mcp` },
    authentication: { required: false, schemes: [] },
    capabilities: { tools: { listChanged: false }, resources: { listChanged: false }, prompts: { listChanged: false } },
    tools: MCP_TOOLS.map((t) => ({ name: t.name, description: t.description, annotations: t.annotations })),
    resources: MCP_RESOURCES.map((r) => r.uri),
    prompts: MCP_PROMPTS.map((p) => p.name),
  }
}

function wellKnownJson(request: Request, payload: unknown, status = 200, maxAge = 300): Response {
  return new Response(request.method === 'HEAD' || status === 204 ? null : JSON.stringify(payload), {
    status,
    headers: {
      ...(status === 204 ? {} : { 'Content-Type': 'application/json; charset=utf-8' }),
      'Cache-Control': status === 200 ? `public, max-age=${maxAge}, s-maxage=${maxAge}` : 'public, max-age=60',
      'X-Content-Type-Options': 'nosniff',
      ...MCP_CORS_HEADERS,
    },
  })
}

export function buildWellKnownX402(origin = 'https://torosol.fun') {
  return {
    version: 1,
    x402Version: 2,
    name: 'torosol.fun',
    description:
      'Free non-custodial toroSOL StakePool, Token-2022 telemetry, and Blender mainnet archive APIs powered by Holosol x402 SuperRPC.',
    origin,
    pricingModel: 'free-public-read-api',
    resources: [] as string[],
    paymentRail: {
      provider: 'Holosol x402 SuperRPC',
      origin: 'https://holosol.xyz',
      manifest: 'https://holosol.xyz/.well-known/x402.json',
      alias: 'https://holosol.xyz/.well-known/x402',
      rpcEndpoint: 'https://holosol.xyz/rpc',
    },
    freeEndpoints: [
      `${origin}/api/state`,
      `${origin}/api/assets`,
      `${origin}/api/rpc/health`,
      `${origin}/api/candles`,
      `${origin}/api/events`,
      `${origin}/api/lp-pools`,
      `${origin}/api/bounties`,
      `${origin}/api/portfolio`,
      `${origin}/api/blender/discover`,
      `${origin}/api/blender/vault`,
      `${origin}/api/blender/simulate`,
      `${origin}/mcp`,
    ],
    discovery: {
      mcp: `${origin}/.well-known/mcp.json`,
      mcpEndpoint: `${origin}/mcp`,
      agentCard: `${origin}/.well-known/agent-card.json`,
      openapi: `${origin}/openapi.json`,
      llmsTxt: `${origin}/llms.txt`,
      actionsJson: `${origin}/actions.json`,
    },
  }
}

export function buildAgentCard(origin = 'https://torosol.fun') {
  return {
    name: 'torosol.fun (toroSOL StakePool + Blender Archive Agent)',
    description:
      'Non-custodial Solana mainnet agent for live toroSOL Sanctum StakePool NAV, Token-2022 transfer-fee telemetry, Orca pools, unsigned mint/redeem builders, and read-only Blender mainnet archive data, powered by Holosol x402 SuperRPC.',
    url: origin,
    version: MCP_SERVER_INFO.version,
    provider: {
      organization: 'torosol.fun',
      url: origin,
    },
    documentationUrl: `${origin}/llms-full.txt`,
    capabilities: {
      streaming: true,
      pushNotifications: false,
      stateTransitionHistory: false,
    },
    authentication: {
      schemes: ['none'],
      required: false,
      x402Manifest: `${origin}/.well-known/x402.json`,
      paymentRailManifest: 'https://holosol.xyz/.well-known/x402.json',
      mcpManifest: `${origin}/.well-known/mcp.json`,
    },
    defaultInputModes: ['application/json'],
    defaultOutputModes: ['application/json'],
    programStatus: {
      live: ['toroSOL Sanctum StakePool', 'Orca SOL/toroSOL CLMM pools'],
      closedReadOnlyArchive: [
        'toro-protocol 62c8kgj1',
        'Blender Vaults',
        'Blender Venue',
        'Blender Binary',
      ],
    },
    skills: [
      {
        id: 'torosol-stakepool-nav',
        name: 'Live toroSOL StakePool NAV & Token-2022 Telemetry',
        description:
          'Query live toroSOL StakePool backing, NAV floor, Token-2022 epoch-scheduled transfer fees, and Orca Whirlpool state.',
        tags: ['solana', 'torosol', 'stakepool', 'lst', 'token-2022', 'nav'],
        examples: [`GET ${origin}/api/state`, `GET ${origin}/api/assets`],
      },
      {
        id: 'torosol-mint-redeem-builder',
        name: 'Non-Custodial toroSOL StakePool Mint & Redeem Builder',
        description:
          'Construct unsigned 0% fee StakePool DepositSol mint transactions and instant StakePool/Sanctum redeem quotes.',
        tags: ['solana', 'non-custodial', 'unsigned-tx', 'mint', 'redeem'],
        examples: [
          `POST ${origin}/api/prepare-mint {"payer":"<pubkey>","solAmount":1}`,
          `POST ${origin}/mcp {"jsonrpc":"2.0","id":1,"method":"tools/list"}`,
        ],
      },
      {
        id: 'torosol-market-candles-events',
        name: 'On-Chain Candles, Decoded Events & Portfolio Inspector',
        description:
          'Fetch real on-chain OHLCV candles with monotonic NAV floor overlays, decoded protocol events, and wallet holdings.',
        tags: ['solana', 'ohlcv', 'events', 'portfolio', 'orca'],
        examples: [
          `GET ${origin}/api/candles?tf=15m&limit=120`,
          `GET ${origin}/api/portfolio?wallet=<pubkey>`,
        ],
      },
      {
        id: 'blender-mainnet-archive',
        name: 'BlenderVaults Mainnet Read-Only Archive & Scenario Math',
        description:
          'Inspect retired mainnet BlenderVaults, BlenderVenue, and BlenderBinary accounts and run optional scenario calculations.',
        tags: ['solana', 'blender', 'archive', 'read-only', 'quant'],
        examples: [
          `GET ${origin}/api/blender/discover`,
          `GET ${origin}/api/blender/vault`,
        ],
      },
    ],
  }
}

/**
 * Handles every `/.well-known/*` path not already routed (`actions.json`, `mcp.json`):
 * serves `/.well-known/x402`, `/.well-known/x402.json`, `/.well-known/agent-card.json`
 * (`/.well-known/agent.json`), `/.well-known/mcp/server-card.json`, and `/.well-known/glama.json`,
 * and returns a strict `404 application/json` for everything else (never SPA HTML), so RFC 9728
 * OAuth probes cleanly detect "no auth required".
 */
export function handleWellKnownDiscovery(request: Request, env: WorkerEnv, pathname: string): Response {
  if (request.method === 'OPTIONS') return wellKnownJson(request, null, 204)
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return wellKnownJson(request, { error: `Method ${request.method} not allowed` }, 405)
  }
  const origin = env.PUBLIC_ORIGIN ? env.PUBLIC_ORIGIN.replace(/\/$/, '') : 'https://torosol.fun'
  const path = pathname.replace(/\/+$/, '')

  if (path === '/.well-known/x402' || path === '/.well-known/x402.json') {
    return wellKnownJson(request, buildWellKnownX402(origin))
  }
  if (path === '/.well-known/agent-card.json' || path === '/.well-known/agent.json') {
    return wellKnownJson(request, buildAgentCard(origin))
  }
  if (path === '/.well-known/mcp/server-card.json' || path === '/.well-known/mcp/server-card') {
    return wellKnownJson(request, buildMcpServerCard(origin))
  }
  if (path === '/.well-known/glama.json') {
    const maintainerEmail = String((env as WorkerEnv & { GLAMA_MAINTAINER_EMAIL?: string }).GLAMA_MAINTAINER_EMAIL || '').trim()
    return wellKnownJson(request, {
      $schema: 'https://glama.ai/mcp/schemas/connector.json',
      ...(maintainerEmail ? { maintainers: [{ email: maintainerEmail }] } : {}),
      name: MCP_SERVER_INFO.name,
      url: `${origin}/mcp`,
      transport: 'streamable-http',
      repository: 'https://github.com/staccDOTsol/torosol',
    })
  }
  return wellKnownJson(
    request,
    {
      error: 'Not Found',
      path,
      hint:
        'No OAuth: torosol.fun MCP is public and unauthenticated. See /.well-known/mcp.json, /.well-known/agent-card.json, /.well-known/x402.json, /.well-known/mcp/server-card.json, /.well-known/actions.json',
    },
    404,
  )
}

export function handleWellKnownMcp(request: Request, env: WorkerEnv): Response {
  if (request.method === 'OPTIONS') return mcpJson(null, 204)
  const origin = env.PUBLIC_ORIGIN ? env.PUBLIC_ORIGIN.replace(/\/$/, '') : 'https://torosol.fun'
  const manifest = buildMcpManifest(origin)
  const res = new Response(request.method === 'HEAD' ? null : JSON.stringify(manifest), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'public, max-age=300, s-maxage=300',
      ...MCP_CORS_HEADERS,
    },
  })
  return res
}

export async function handleMcpEndpoint(request: Request, env: WorkerEnv): Promise<Response> {
  if (request.method === 'OPTIONS') return mcpJson(null, 204)
  if (request.method === 'GET' || request.method === 'HEAD') {
    const origin = env.PUBLIC_ORIGIN ? env.PUBLIC_ORIGIN.replace(/\/$/, '') : 'https://torosol.fun'
    return new Response(
      request.method === 'HEAD'
        ? null
        : JSON.stringify({
            ...buildMcpManifest(origin),
            jsonrpc: '2.0',
            note: 'Send MCP JSON-RPC 2.0 requests via POST /mcp.',
          }),
      {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'public, max-age=300, s-maxage=300',
          'X-Content-Type-Options': 'nosniff',
          ...MCP_CORS_HEADERS,
        },
      },
    )
  }
  if (request.method !== 'POST') {
    return mcpJson({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Method not allowed' } }, 405)
  }

  let parsed: unknown
  try {
    parsed = await request.json()
  } catch {
    return mcpJson({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error: invalid JSON' } }, 400)
  }

  if (Array.isArray(parsed)) {
    if (parsed.length === 0) {
      return mcpJson({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request: empty batch' } }, 400)
    }
    const results = (
      await Promise.all(
        parsed.slice(0, 16).map((item) =>
          item && typeof item === 'object'
            ? handleSingleJsonRpc(env, item as Record<string, unknown>)
            : Promise.resolve({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } }),
        ),
      )
    ).filter((r): r is Record<string, unknown> => r !== null)
    if (results.length === 0) return mcpJson(null, 202)
    return mcpJson(results, 200)
  }

  if (!parsed || typeof parsed !== 'object') {
    return mcpJson({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } }, 400)
  }

  const result = await handleSingleJsonRpc(env, parsed as Record<string, unknown>)
  if (result === null) return mcpJson(null, 202)
  return mcpJson(result, 200)
}
