// AI-Agent Discovery, OpenAPI 3.1.0, llms.txt, skill.md, robots.txt & sitemap.xml
// Live hydrated via existing zero-KV handlers, 60s caches.default edge cache, ZERO KV writes!

import { ADDR, jsonResponse, type WorkerEnv } from './_shared'
import { matchEdgeCache, putEdgeCache } from './_indexerStore'
import { handleGetAssets, type AssetsApiResponse } from './assets'
import {
  BLENDER_BINARY_PROGRAM_ID,
  BLENDER_MAINNET_ACCOUNTS,
  BLENDER_VAULTS_PROGRAM_ID,
  BLENDER_VENUE_PROGRAM_ID,
} from '../../src/lib/blenderInteropMath'

const DISCOVERY_EDGE_TTL_S = 60

function textResponse(
  body: string,
  contentType: string,
  method: string,
  maxAge = DISCOVERY_EDGE_TTL_S,
): Response {
  const headers = new Headers({
    'Content-Type': contentType,
    'Cache-Control': `public, max-age=${maxAge}, s-maxage=${maxAge}, stale-while-revalidate=${maxAge * 4}`,
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Accept',
    'X-Content-Type-Options': 'nosniff',
  })
  return new Response(method === 'HEAD' ? null : body, { status: 200, headers })
}

async function getLiveAssetsSafe(env: WorkerEnv): Promise<AssetsApiResponse | null> {
  try {
    return await Promise.race([
      handleGetAssets(env),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 2_200)),
    ])
  } catch {
    return null
  }
}

export async function buildLlmsTxt(env: WorkerEnv, full = false): Promise<string> {
  const origin = (env.PUBLIC_ORIGIN || 'https://torosol.fun').replace(/\/$/, '')
  const assetsRes = await getLiveAssetsSafe(env)
  const toro = assetsRes?.assets.find((a) => a.mint === ADDR.TORO_MINT)
  const nav = toro?.navFloorSol
  const navLine = typeof nav === 'number' && Number.isFinite(nav) && nav > 0 ? ' Live toroSOL NAV: ' + nav.toFixed(4) + ' SOL.' : ''
  const liveList = (assetsRes?.assets ?? [])
    .map((a) => {
      const next =
        a.nextEpochFeeBps !== null && a.nextEpochFeeBps !== undefined && a.nextFeeEpoch
          ? `, scheduled ${a.nextEpochFeeBps}bp at Epoch ${a.nextFeeEpoch}`
          : ''
      return `- ${a.symbol} (${a.mint}): kind=${a.kind}, floor=${a.navFloorSol.toFixed(6)}, currentT22=${a.currentFeeBps}bp${next}`
    })
    .join('\n')

  const header = `# torosol.fun (toroSOL StakePool + Blender Mainnet Archive)

> Live toroSOL Sanctum StakePool, Token-2022 telemetry, BlenderVaults archive, and read-only/mint APIs on Solana mainnet, powered by Holosol x402 RPC (https://holosol.xyz).${navLine}

## Program Status Truth (Mainnet Verified)
- LIVE: toroSOL Sanctum StakePool (${ADDR.STAKE_POOL}, direct SOL <-> toroSOL mint/redeem), Orca SOL/toroSOL pools, read APIs (/api/state, /api/assets, /api/rpc/health, /api/blender/discover).
- CLOSED (read-only archive): toro-protocol monolith 62c8kgj1 (${ADDR.TORO_PROTOCOL_PROGRAM}), Blender Vaults (${BLENDER_VAULTS_PROGRAM_ID}), Blender Venue (${BLENDER_VENUE_PROGRAM_ID}), Blender Binary (${BLENDER_BINARY_PROGRAM_ID}), Blender Pool Router, Blender Tranches, and Blender Kernel. Do not build/submit txs against closed programs.
- RPC Backbone: Powered by Holosol x402 RPC (https://holosol.xyz · https://rpc.holosol.xyz · https://holosol.xyz/.well-known/x402.json) with automatic Helius + public failover.

## Quick Connect for AI Agents & Devs (Zero-Key, Non-Custodial)
- Content Negotiation: GET ${origin}/ with Accept: text/markdown returns this document directly.
- Live State API: ${origin}/api/state
- Live RPC Health Probe: ${origin}/api/rpc/health
- Live Assets Screener: ${origin}/api/assets
- Live Blender Directory (read-only): ${origin}/api/blender/discover
- Live Blender Vault Snapshot (programRetired truth): ${origin}/api/blender/vault
- BlenderVaults Quant Archive UI: ${origin}/blender/
- Remote Streamable HTTP MCP: ${origin}/mcp (GET metadata + POST JSON-RPC 2.0, non-custodial tools)
- MCP Manifest: ${origin}/.well-known/mcp.json (also ${origin}/api/mcp)
- A2A Agent Card: ${origin}/.well-known/agent-card.json
- x402 Discovery Metadata: ${origin}/.well-known/x402.json (alias ${origin}/.well-known/x402)
- OpenAPI 3.1 Spec: ${origin}/openapi.json
- Solana Actions v2.2 / Blinks: ${origin}/actions.json
- toroSOL Token Metadata JSON: ${origin}/toro.json
- Live Searcher Bounty Feed: ${origin}/api/bounties
- Blender vault and mint observations, with optional caller-supplied scenario inputs: ${origin}/api/blender/simulate
- Formal verification source: https://github.com/staccDOTsol/toro-protocol/tree/main/formal , https://github.com/staccDOTsol/torosol/tree/main/formal , and https://github.com/staccDOTsol/blender-vaults/tree/main/formal
- Full Reference: ${origin}/llms-full.txt

## Canonical Mainnet Addresses
- toro-protocol Monolith (62c8kgj1, CLOSED on mainnet, read-only archive): ${ADDR.TORO_PROTOCOL_PROGRAM}
- ProtocolConfig PDA (archive): ${ADDR.TORO_PROTOCOL_CONFIG}
- Holosol x402 SuperRPC: https://holosol.xyz (manifest: https://holosol.xyz/.well-known/x402.json)
- Goldmine Terminal & Kash Stack: https://staccgoldmine.fun
- Live RPC Health Probe: ${origin}/api/rpc/health
- toroSOL Mint (Token-2022 TransferFee): ${ADDR.TORO_MINT}
- toroSOL Sanctum StakePool (LIVE): ${ADDR.STAKE_POOL} (program ${ADDR.STAKE_POOL_PROGRAM})
- Flagship Orca SOL/toroSOL Pool (LIVE): ${ADDR.ORCA_SOL_POOL}
- BlenderVaults Program (CLOSED / retired): ${BLENDER_VAULTS_PROGRAM_ID} (https://solscan.io/account/${BLENDER_VAULTS_PROGRAM_ID})
- BlenderBinary Program (CLOSED / retired): ${BLENDER_BINARY_PROGRAM_ID} (https://solscan.io/account/${BLENDER_BINARY_PROGRAM_ID})
- BlenderVenue Program (CLOSED / retired): ${BLENDER_VENUE_PROGRAM_ID} (https://solscan.io/account/${BLENDER_VENUE_PROGRAM_ID})
- BlenderVaults Mainnet toroSOL/USDC Vault (id=1, archive): ${BLENDER_MAINNET_ACCOUNTS.vault} (https://solscan.io/account/${BLENDER_MAINNET_ACCOUNTS.vault})
- BlenderVaults Mainnet toroSOL/USDC ShortPool (bSHORT-3x, id=1, archive): ${BLENDER_MAINNET_ACCOUNTS.shortPool} (https://solscan.io/account/${BLENDER_MAINNET_ACCOUNTS.shortPool})
- BlenderVenue Mainnet toroSOL/USDC VenueMarket (archive): ${BLENDER_MAINNET_ACCOUNTS.venueMarket} (https://solscan.io/account/${BLENDER_MAINNET_ACCOUNTS.venueMarket})
- BlenderVenue Mainnet toroSOL Lending Bank (archive): ${BLENDER_MAINNET_ACCOUNTS.venueBank} (https://solscan.io/account/${BLENDER_MAINNET_ACCOUNTS.venueBank})
- BlenderBinary Mainnet FundingRegime BinaryMarket (id=1, archive): ${BLENDER_MAINNET_ACCOUNTS.binaryMarket} (https://solscan.io/account/${BLENDER_MAINNET_ACCOUNTS.binaryMarket})
- Operator / Upgrade Authority: ${ADDR.OPERATOR} (active mainnet beta; unaudited; T22 transfer fees are dynamic and epoch-scheduled)

## Live Discovered On-Chain Assets
${liveList || 'Account observations unavailable. Query /api/assets.'}

## Core HTTP Endpoints
- GET /api/state: Live epoch info (incl. nextFeeEpoch/nextEpochFeeBps), toroSOL NAV, TVL, 24h DEX volume, StakePool backing, Orca pools.
- GET /api/assets: Live screener across toroSOL, LaunchedLsts, and recursive WrapVaults with 3-rail feeRails, authorities, and sparklines.
- GET /api/fleet: Current fleet telemetry.
- GET /api/candles?mint=<MINT>&tf=1m|5m|15m|1h|4h|1d&limit=200: Real OHLCV + monotonic NAV floor + burn markers.
- GET /api/events?mint=<MINT>&limit=50: Live decoded Anchor emit_cpi! + Token-2022 Burn + Swap + 60/40 Crank tape.
- GET /api/bounties: Live searcher bounty feed (withheld T22 balances, ManagedPair OOR ticks, keeper bounty pools, Dutch auctions, RouterFeeVault).
- GET /api/portfolio?wallet=<PUBKEY>: Live wallet balances, floor gain vs plain SOL, holder rank, burn score.
- POST /api/prepare-route: Permissionless dynamic quote & simulated v0/0x81-v1 atomic swap/wrap/unwrap/LST tx builder.
- POST /api/prepare-mint: Direct 0% fee StakePool DepositSol tx builder with automatic epoch sync.
- POST /api/prepare-burn: Direct burn-to-floor (disc 3/4) or instant StakePool/Sanctum redeem tx builder.
- POST /api/prepare-crank: Permissionless 60/40 crank & 1.5% caller bounty tx builder (auto|harvest_lst|harvest_wrap|crank_60_40|crank_adaptive_fee|handle_graph|flush_router_fee_vault).
- POST /api/prepare-create: Launchpad tx builder for new SP12t StakePool T22 LSTs or PR #694 Shield Wraps (any connected wallet).

## Multi-Server MCP Snippet (Solana toroSOL + Cross-Chain xgas)
\`\`\`json
{
  "mcpServers": {
    "torosol": { "type": "http", "url": "https://torosol.fun/mcp" },
    "xgas": { "command": "npx", "args": ["-y", "xgas-mcp"] }
  }
}
\`\`\`
`

  if (!full) return header

  return `${header}
## Protocol Mechanics & Dynamic Fees
1. Up-Only Floor Math: Every Token-2022 transfer on toroSOL, LaunchedLsts, or WrapVaults withholds a dynamic epoch-scheduled transfer fee. Permissionless cranks harvest withheld fees and permanently burn 60% of harvested supply while compounding 40% into PDA-owned Orca POL (plus 1.5% caller bounty). Reducing circulating supply while keeping staked SOL / escrowed underlying intact strictly raises the redeemable floor per token.
2. Live Fee Rails: NEVER assume static 2% fees. Always query GET /api/assets or POST /api/prepare-route (quoteOnly: true) for live currentFeeBps, nextEpochFeeBps, solDepositFeeBps, solWithdrawalFeeBps, wrapFeeBps, unwrapFeeBps, and PR #1508 SlotReferenceFee bounds.
3. Self-CPI Event Wire Format: toro-protocol uses Anchor v2 emit_cpi! with EVENT_IX_TAG_LE = [0xe4, 0x45, 0xa5, 0x2e, 0x51, 0xcb, 0x9a, 0x1d] + 8-byte Anchor event discriminator + Pod/wincode body.
4. Key toro-protocol v2.2 1-Byte Instruction Discriminators:
   - disc 1: launch_lst
   - disc 2: crank_harvest_and_burn (LST T22 withheld -> 60/40 + 1.5% tip)
   - disc 3: burn_to_torosol_sink
   - disc 4: burn_lst_direct
   - disc 9: deposit_sol_with_referral
   - disc 10: create_wrapped_mint (PR #694 Shield Wrap)
   - disc 11: wrap_tokens (0% mint)
   - disc 12: unwrap_tokens
   - disc 13: wrap_crank_harvest_and_burn
   - disc 15: settle_wrap_fee_auction (Dutch auction)
   - disc 20: bootstrap_mandatory_torosol_pool
   - disc 21: crank_60_40 (ManagedPair LP fee collect -> 60% burn / 40% POL)
   - disc 23: recenter_to_floor
   - disc 24: crank_adaptive_fee
   - disc 27: swap_managed_pair (PR #1508 SlotReferenceFee)
   - disc 30: handle_graph (50/50 depth/width POL compounding)
   - disc 34: lst_mint_from_wsol
   - disc 35: lst_redeem_to_wsol
   - disc 36: swap_lst_to_lst
   - disc 47: flush_router_fee_vault_to_sink
   - disc 56: accept_stake_pool_manager (v2.2 block-0 PDA StakePool handover)

## Solana Actions v2.2 / Blinks Endpoints
- GET /actions.json and /.well-known/actions.json
- GET/POST /api/actions/mint (and /api/actions/mint/:target)
- GET/POST /api/actions/swap (and /api/actions/swap/:pair)
- GET/POST /api/actions/crank (and /api/actions/crank/:mint)
- GET/POST /api/actions/launch (and POST /api/actions/launch/next)
- GET/POST /api/actions/deposit (Mainnet BlenderVaults USDC -> bVAULT Blink)
- GET/POST /api/actions/short (Mainnet BlenderVaults bSHORT-3x Blink)
- GET/POST /api/actions/long (Mainnet BlenderVaults bLONG-3x Blink)
- GET/POST /api/actions/hedge (Mainnet BlenderBinary Gaussian pm-AMM Blink)

## External Keeper & Searcher Quickstart
\`\`\`bash
npx @staccdot/toro-keeper --rpc "$HELIUS_RPC_URL" --keypair ./keeper.json --execute
curl -s https://torosol.fun/api/bounties | jq '.bounties[0]'
\`\`\`

## Disclosures
- Live mainnet beta; smart contracts are unaudited.
- Upgrade authority (${ADDR.OPERATOR}) and T22 fee config authorities are inspectable live via GET /api/assets.
- All /api/prepare-* and /mcp tools are 100% non-custodial: they return unsigned base64 Solana transactions and simulation logs for user or agent local signing.
`
}

export function buildOpenApiSpec(origin = 'https://torosol.fun') {
  return {
    openapi: '3.1.0',
    info: {
      title: 'torosol.fun API (toroSOL StakePool + Blender Archive)',
      version: '2.2.0',
      description:
        'Non-custodial Solana mainnet indexer, live toroSOL Sanctum StakePool NAV, OHLCV charting, Blender read-only archive, Solana Actions v2.2 Blinks, and unsigned transaction builders. Powered by Holosol x402 SuperRPC. Zero KV writes on reads.',
      contact: { name: 'torosol.fun', url: origin },
      'x-guidance':
        'All torosol.fun HTTP endpoints and /mcp tools are free, public, and non-custodial (zero API keys, zero server signing). Live mainnet execution covers toroSOL Sanctum StakePool mint/redeem and Orca SOL/toroSOL pools; toro-protocol 62c8kgj1 and Blender programs are closed read-only archives. RPC traffic runs on Holosol x402 SuperRPC (https://holosol.xyz/.well-known/x402.json).',
    },
    servers: [{ url: origin, description: 'Solana Mainnet Production Edge' }],
    paths: {
      '/api/state': {
        get: {
          operationId: 'getProtocolState',
          summary: 'Fetch live toroSOL NAV, fee telemetry, and StakePool state',
          security: [],
          responses: { '200': { description: 'Live protocol state JSON' } },
        },
      },
      '/api/rpc/health': {
        get: {
          operationId: 'getRpcHealth',
          summary: 'Check live Solana RPC health and Holosol failover status',
          security: [],
          responses: { '200': { description: 'Live RPC pool health JSON' } },
        },
      },
      '/api/assets': {
        get: {
          operationId: 'listAssets',
          summary: 'List toroSOL, LaunchedLst, and WrapVault assets with fees',
          security: [],
          parameters: [
            { name: 'kind', in: 'query', schema: { type: 'string' } },
            { name: 'q', in: 'query', schema: { type: 'string' } },
          ],
          responses: { '200': { description: 'Asset list and empire summary JSON' } },
        },
      },
      '/api/fleet': {
        get: {
          operationId: 'getFleetTelemetry',
          summary: 'Fetch current toroSOL fleet telemetry',
          security: [],
          responses: { '200': { description: 'Fleet telemetry JSON' } },
        },
      },
      '/api/candles': {
        get: {
          operationId: 'getCandles',
          summary: 'Fetch on-chain OHLCV candles with NAV floor and burns',
          security: [],
          parameters: [
            { name: 'mint', in: 'query', schema: { type: 'string', default: ADDR.TORO_MINT } },
            { name: 'tf', in: 'query', schema: { type: 'string', enum: ['1m', '5m', '15m', '1h', '4h', '1d'], default: '15m' } },
            { name: 'limit', in: 'query', schema: { type: 'integer', default: 200, minimum: 10, maximum: 500 } },
          ],
          responses: { '200': { description: 'Candles and burn markers JSON' } },
        },
      },
      '/api/events': {
        get: {
          operationId: 'listEvents',
          summary: 'List decoded Anchor, Token-2022 Burn, Swap, and Crank events',
          security: [],
          parameters: [
            { name: 'mint', in: 'query', schema: { type: 'string' } },
            { name: 'kind', in: 'query', schema: { type: 'string' } },
            { name: 'limit', in: 'query', schema: { type: 'integer', default: 100, minimum: 1, maximum: 250 } },
          ],
          responses: { '200': { description: 'Decoded on-chain protocol events JSON' } },
        },
      },
      '/api/bounties': {
        get: {
          operationId: 'listBounties',
          summary: 'List searcher and keeper bounties across protocol pools',
          security: [],
          responses: { '200': { description: 'Ranked crankable bounty targets JSON' } },
        },
      },
      '/api/portfolio': {
        get: {
          operationId: 'getPortfolio',
          summary: 'Inspect wallet balances, floor gain, and holder rank',
          security: [],
          parameters: [{ name: 'wallet', in: 'query', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Wallet portfolio JSON' } },
        },
      },
      '/api/lp-pools': {
        get: {
          operationId: 'listLpPools',
          summary: 'List live Orca Whirlpool CLMM pools and tick state',
          security: [],
          responses: { '200': { description: 'LP pools JSON' } },
        },
      },
      '/api/prepare-route': {
        post: {
          operationId: 'prepareRoute',
          summary: 'Quote or build unsigned swap, wrap, or LST route tx',
          security: [],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['inMint', 'outMint', 'amount'],
                  properties: {
                    payer: { type: 'string' },
                    inMint: { type: 'string' },
                    outMint: { type: 'string' },
                    amount: { type: 'number' },
                    slippageBps: { type: 'integer', default: 150 },
                    quoteOnly: { type: 'boolean', default: false },
                    txVersion: { type: 'string', enum: ['v0', 'v1'] },
                    ref: { type: 'string' },
                  },
                },
              },
            },
          },
          responses: { '200': { description: 'Quote + unsigned tx base64 + mainnet simulation' } },
        },
      },
      '/api/prepare-mint': {
        post: {
          operationId: 'prepareMintToroSol',
          summary: 'Build unsigned 0% fee StakePool DepositSol mint tx',
          security: [],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['payer', 'solAmount'],
                  properties: {
                    payer: { type: 'string' },
                    solAmount: { type: 'number' },
                    referrer: { type: 'string' },
                  },
                },
              },
            },
          },
          responses: { '200': { description: 'Unsigned tx base64 + quote' } },
        },
      },
      '/api/prepare-burn': {
        post: {
          operationId: 'prepareBurnOrRedeem',
          summary: 'Build unsigned burn-to-floor or StakePool redeem tx',
          security: [],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['payer'],
                  properties: {
                    payer: { type: 'string' },
                    mode: { type: 'string', enum: ['burn', 'redeem', 'sink'], default: 'burn' },
                    mint: { type: 'string' },
                    amount: { type: 'number' },
                    quoteOnly: { type: 'boolean' },
                  },
                },
              },
            },
          },
          responses: { '200': { description: 'Unsigned tx base64 + simulation' } },
        },
      },
      '/api/prepare-crank': {
        post: {
          operationId: 'prepareCrank',
          summary: 'Build unsigned 60/40 crank tx (archived 62c8kgj1)',
          security: [],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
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
                    },
                  },
                },
              },
            },
          },
          responses: { '200': { description: 'Unsigned crank tx base64 + simulation' } },
        },
      },
      '/api/prepare-create': {
        post: {
          operationId: 'prepareLaunch',
          summary: 'Build unsigned launchpad tx (archived 62c8kgj1)',
          security: [],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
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
                },
              },
            },
          },
          responses: { '200': { description: 'Unsigned launch transactions + simulation' } },
        },
      },
      '/api/blender/simulate': {
        get: {
          operationId: 'simulateDeltaNeutralTorosolLp',
          summary: 'Read Blender archive accounts and optional scenario math',
          security: [],
          responses: { '200': { description: 'Confirmed vault and mint observations. Optional scenario outputs are nullable when assumptions are missing.' } },
        },
      },
      '/api/blender/discover': {
        get: {
          operationId: 'discoverBlender',
          summary: 'List mainnet Blender archive accounts and program status',
          security: [],
          responses: { '200': { description: 'Confirmed Blender accounts grouped by type' }, '503': { description: 'Mainnet RPC unavailable' } },
        },
      },
      '/api/blender/vault': {
        get: {
          operationId: 'getBlenderVaultState',
          summary: 'Read mainnet Blender archive vault and wallet balances',
          security: [],
          parameters: ['vault', 'wallet'].map(name => ({ name, in: 'query', schema: { type: 'string' } })),
          responses: { '200': { description: 'Live mainnet BlenderVault state and optional wallet balances' } },
        },
      },
      '/api/blender/prepare-tx': {
        post: {
          operationId: 'prepareBlenderVaultTx',
          summary: 'Build unsigned Blender vault tx (archived read-only)',
          security: [],
          responses: { '200': { description: 'Unsigned transaction base64 + mainnet simulation' } },
        },
      },
      '/mcp': {
        post: {
          operationId: 'mcpJsonRpc',
          summary: 'Call stateless Streamable HTTP MCP JSON-RPC 2.0 endpoint',
          security: [],
          responses: { '200': { description: 'MCP JSON-RPC 2.0 response' } },
        },
        get: {
          operationId: 'getMcpManifest',
          summary: 'Fetch remote MCP server metadata and tool directory',
          security: [],
          responses: { '200': { description: 'MCP server manifest JSON' } },
        },
      },
      '/actions.json': {
        get: {
          operationId: 'getActionsRules',
          summary: 'Fetch Solana Actions v2.2 and Dialect Blinks rules',
          security: [],
          responses: { '200': { description: 'Actions rules JSON' } },
        },
      },
    },
  }
}

export async function handleLlmsRoute(
  request: Request,
  env: WorkerEnv,
  full = false,
  contentType = 'text/plain; charset=utf-8',
): Promise<Response> {
  if (request.method === 'OPTIONS') return textResponse('', contentType, 'OPTIONS', 300)
  const cacheUrl = `https://torosol.fun/__internal_cache/${full ? 'llms_full_v7' : 'llms_txt_v7'}`
  const cached = await matchEdgeCache<{ text: string; at: number }>(cacheUrl)
  if (cached && cached.text && Date.now() - cached.at < DISCOVERY_EDGE_TTL_S * 1000) {
    return textResponse(cached.text, contentType, request.method)
  }
  const text = await buildLlmsTxt(env, full)
  await putEdgeCache(cacheUrl, { text, at: Date.now() }, DISCOVERY_EDGE_TTL_S, DISCOVERY_EDGE_TTL_S * 4)
  return textResponse(text, contentType, request.method)
}

export function handleOpenApiRoute(request: Request, env: WorkerEnv): Response {
  if (request.method === 'OPTIONS') return jsonResponse({}, 204)
  const origin = env.PUBLIC_ORIGIN ? env.PUBLIC_ORIGIN.replace(/\/$/, '') : 'https://torosol.fun'
  const res = jsonResponse(buildOpenApiSpec(origin), 200, {
    'Cache-Control': 'public, max-age=300, s-maxage=300, stale-while-revalidate=600',
  })
  return request.method === 'HEAD' ? new Response(null, { status: 200, headers: res.headers }) : res
}

export function handleRobotsRoute(request: Request, env: WorkerEnv): Response {
  if (request.method === 'OPTIONS') return textResponse('', 'text/plain; charset=utf-8', 'OPTIONS', 3600)
  const origin = env.PUBLIC_ORIGIN ? env.PUBLIC_ORIGIN.replace(/\/$/, '') : 'https://torosol.fun'
  const txt = [
    'User-agent: *',
    'Allow: /',
    '',
    'User-agent: GPTBot',
    'Allow: /',
    '',
    'User-agent: OAI-SearchBot',
    'Allow: /',
    '',
    'User-agent: ClaudeBot',
    'Allow: /',
    '',
    'User-agent: PerplexityBot',
    'Allow: /',
    '',
    'User-agent: Google-Extended',
    'Allow: /',
    '',
    `Sitemap: ${origin}/sitemap.xml`,
    `# AI Agents & LLMs: ${origin}/llms.txt | ${origin}/openapi.json | ${origin}/mcp`,
    '',
  ].join('\n')
  return textResponse(txt, 'text/plain; charset=utf-8', request.method, 3600)
}

export async function handleSitemapRoute(request: Request, env: WorkerEnv): Promise<Response> {
  if (request.method === 'OPTIONS') return textResponse('', 'application/xml; charset=utf-8', 'OPTIONS', 300)
  const origin = env.PUBLIC_ORIGIN ? env.PUBLIC_ORIGIN.replace(/\/$/, '') : 'https://torosol.fun'
  const assetsRes = await getLiveAssetsSafe(env)
  const today = new Date().toISOString().slice(0, 10)
  const staticPaths = [
    { path: '/', priority: '1.0', freq: 'hourly' },
    { path: '/explore', priority: '0.9', freq: 'hourly' },
    { path: '/router', priority: '0.9', freq: 'daily' },
    { path: '/create', priority: '0.9', freq: 'daily' },
    { path: '/fleet', priority: '0.8', freq: 'hourly' },
    { path: '/blender/', priority: '0.95', freq: 'daily' },
    { path: '/portfolio', priority: '0.7', freq: 'daily' },
    { path: '/llms.txt', priority: '0.8', freq: 'hourly' },
    { path: '/openapi.json', priority: '0.8', freq: 'daily' },
    { path: '/actions.json', priority: '0.8', freq: 'daily' },
    { path: '/toro.json', priority: '0.8', freq: 'daily' },
  ]
  const tokenUrls = (assetsRes?.assets ?? []).map((a) => ({
    path: `/token/${encodeURIComponent(a.mint)}`,
    priority: a.mint === ADDR.TORO_MINT ? '0.95' : '0.85',
    freq: 'hourly',
  }))
  const entries = [...staticPaths, ...tokenUrls]
    .map(
      (u) =>
        `  <url><loc>${origin}${u.path}</loc><lastmod>${today}</lastmod><changefreq>${u.freq}</changefreq><priority>${u.priority}</priority></url>`,
    )
    .join('\n')
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries}\n</urlset>\n`
  return textResponse(xml, 'application/xml; charset=utf-8', request.method, 300)
}
