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
  const assetsRes = await getLiveAssetsSafe(env)
  const toro = assetsRes?.assets.find((a) => a.mint === ADDR.TORO_MINT)
  const navSol = toro?.navFloorSol ? toro.navFloorSol.toFixed(4) : '2.3600'
  const gainPct = toro?.navFloorSol ? ((toro.navFloorSol - 1) * 100).toFixed(2) : '136.00'
  const rigs = assetsRes?.totalToroRigs || 69
  const activePools = assetsRes?.empireSummary.activeProto25Pools || 195
  const liveList = (assetsRes?.assets ?? [])
    .map((a) => {
      const next =
        a.nextEpochFeeBps !== null && a.nextEpochFeeBps !== undefined && a.nextFeeEpoch
          ? `, scheduled ${a.nextEpochFeeBps}bp at Epoch ${a.nextFeeEpoch}`
          : ''
      return `- ${a.symbol} (${a.mint}): kind=${a.kind}, floor=${a.navFloorSol.toFixed(6)}, currentT22=${a.currentFeeBps}bp${next}`
    })
    .join('\n')

  const header = `# torosol.fun (toroSOL + toro-protocol v2.3 on Solana Mainnet)

> Up-only Sanctum StakePool LSTs, PR #694 Token-2022 Shield Wraps, permissionless 0% NAV router, BlenderVaults x Marginfi v2 delta-neutral interop, and automated 60/40 burn-and-POL launchpad on Solana mainnet. Live toroSOL floor: ${navSol} SOL (+${gainPct}%), ${rigs} Orca toroSOL rigs across ${activePools} active proto25 pools, 0 KV writes, 100% non-custodial unsigned transaction builders.

## Quick Connect for AI Agents (Zero-Key, Non-Custodial)
- Remote Streamable HTTP MCP: https://torosol.fun/mcp (16 non-custodial tools)
- MCP Manifest: https://torosol.fun/.well-known/mcp.json (also https://torosol.fun/api/mcp)
- OpenAPI 3.1 Spec: https://torosol.fun/openapi.json
- Solana Actions v2.2 / Blinks: https://torosol.fun/actions.json
- toroSOL Token Metadata JSON: https://torosol.fun/toro.json
- Live Searcher Bounty Feed: https://torosol.fun/api/bounties
- BlenderVaults 7-View Quant Terminal (Solana Mainnet UI): https://torosol.fun/blender/
- BlenderVaults Delta-Neutral Simulator: https://torosol.fun/api/blender/simulate?mode=marginfi_hybrid_gamma&equity=10&leverage=3
- BlenderVaults Live Vault State & Deposit/Withdraw Builder: GET https://torosol.fun/api/blender/vault & POST https://torosol.fun/api/blender/prepare-tx
- Formal Verification (194 Lean 4 + lean-svm Proofs, 0 sorry, sBPF v3 Certified): https://github.com/staccDOTsol/toro-protocol/tree/main/formal , https://github.com/staccDOTsol/torosol/tree/main/formal , and https://github.com/staccDOTsol/blender-vaults/tree/main/formal
- Full Reference: https://torosol.fun/llms-full.txt

## Canonical Mainnet Addresses
- toro-protocol Program (Anchor v2.2): ${ADDR.TORO_PROTOCOL_PROGRAM}
- toroSOL Mint (Token-2022 TransferFee): ${ADDR.TORO_MINT}
- toroSOL Sanctum StakePool: ${ADDR.STAKE_POOL} (program ${ADDR.STAKE_POOL_PROGRAM})
- Flagship Orca SOL/toroSOL Pool: ${ADDR.ORCA_SOL_POOL}
- BlenderVaults Program (Delta-Neutral Vaults, Solana Mainnet): ${BLENDER_VAULTS_PROGRAM_ID} (https://solscan.io/account/${BLENDER_VAULTS_PROGRAM_ID})
- BlenderBinary Program (OUT_OF_RANGE / FUNDING_NEG Gamma Shield, Solana Mainnet): ${BLENDER_BINARY_PROGRAM_ID} (https://solscan.io/account/${BLENDER_BINARY_PROGRAM_ID})
- BlenderVenue Program (Perp + CLMM Venue, Solana Mainnet): ${BLENDER_VENUE_PROGRAM_ID} (https://solscan.io/account/${BLENDER_VENUE_PROGRAM_ID})
- BlenderVaults Mainnet toroSOL/USDC Vault (id=1): ${BLENDER_MAINNET_ACCOUNTS.vault} (https://solscan.io/account/${BLENDER_MAINNET_ACCOUNTS.vault})
- BlenderVaults Mainnet toroSOL/USDC ShortPool (bSHORT-3x, id=1): ${BLENDER_MAINNET_ACCOUNTS.shortPool} (https://solscan.io/account/${BLENDER_MAINNET_ACCOUNTS.shortPool})
- BlenderVenue Mainnet toroSOL/USDC VenueMarket: ${BLENDER_MAINNET_ACCOUNTS.venueMarket} (https://solscan.io/account/${BLENDER_MAINNET_ACCOUNTS.venueMarket})
- BlenderVenue Mainnet toroSOL Lending Bank: ${BLENDER_MAINNET_ACCOUNTS.venueBank} (https://solscan.io/account/${BLENDER_MAINNET_ACCOUNTS.venueBank})
- BlenderBinary Mainnet FundingRegime BinaryMarket (id=1): ${BLENDER_MAINNET_ACCOUNTS.binaryMarket} (https://solscan.io/account/${BLENDER_MAINNET_ACCOUNTS.binaryMarket})
- Operator / Upgrade Authority: ${ADDR.OPERATOR} (active mainnet beta; unaudited; T22 transfer fees are dynamic and epoch-scheduled)

## Live Discovered On-Chain Assets
${liveList || `- toroSOL (${ADDR.TORO_MINT}): kind=TOROSOL, floor=${navSol}, currentT22=dynamic (query /api/assets)`}

## Core HTTP Endpoints
- GET /api/state: Live epoch info (incl. nextFeeEpoch/nextEpochFeeBps), toroSOL NAV, TVL, 24h DEX volume, StakePool backing, Orca pools.
- GET /api/assets: Live screener across toroSOL, LaunchedLsts, and recursive WrapVaults with 3-rail feeRails, authorities, and sparklines.
- GET /api/fleet: Live Kingmaker 384-config / ${activePools}-pool / ${rigs}-rig arb-induction telemetry.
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
      title: 'torosol.fun API (toroSOL + toro-protocol v2.2)',
      version: '2.2.0',
      description:
        'Non-custodial Solana mainnet indexer, live OHLCV charting, searcher bounty feed, Solana Actions v2.2 Blinks, and unsigned transaction builders for toroSOL and toro-protocol (toroWtvp7DNVwSBp3RiYf3g8yydrmRUgmmvfHkwBbqG). Zero KV writes on reads.',
      contact: { name: 'torosol.fun', url: origin },
    },
    servers: [{ url: origin, description: 'Solana Mainnet Production Edge' }],
    paths: {
      '/api/state': {
        get: {
          operationId: 'getProtocolState',
          summary: 'Live toroSOL NAV, epoch-scheduled fee telemetry, StakePool backing, 24h DEX volume, and Orca pools',
          responses: { '200': { description: 'Live protocol state JSON' } },
        },
      },
      '/api/assets': {
        get: {
          operationId: 'listAssets',
          summary: 'Live screener across toroSOL, LaunchedLsts, and recursive PR #694 WrapVaults with 3-rail fees & authorities',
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
          summary: 'Live Kingmaker 384-config / 195-pool / 69-rig arb-induction telemetry',
          responses: { '200': { description: 'Fleet telemetry JSON' } },
        },
      },
      '/api/candles': {
        get: {
          operationId: 'getCandles',
          summary: 'Real on-chain OHLCV candles with monotonic NAV floor overlay and historical burn markers',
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
          summary: 'Live decoded Anchor emit_cpi! + Token-2022 Burn + Swap + 60/40 Crank feed',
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
          summary: 'Live searcher and keeper bounty feed across toroWtvp LaunchedLsts, WrapVaults, ManagedPairs, and RouterFeeVault',
          responses: { '200': { description: 'Ranked crankable bounty targets JSON' } },
        },
      },
      '/api/portfolio': {
        get: {
          operationId: 'getPortfolio',
          summary: 'Live wallet balances, up-only floor gain vs plain SOL, holder rank, and burn score',
          parameters: [{ name: 'wallet', in: 'query', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Wallet portfolio JSON' } },
        },
      },
      '/api/lp-pools': {
        get: {
          operationId: 'listLpPools',
          summary: 'Live Orca Whirlpool CLMM pools with TVL, tick state, fee tiers, and T22 status',
          responses: { '200': { description: 'LP pools JSON' } },
        },
      },
      '/api/prepare-route': {
        post: {
          operationId: 'prepareRoute',
          summary: 'Quote or build simulated unsigned v0 / 0x81-v1 atomic swap, wrap, unwrap, or LST route transaction',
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
          summary: 'Build 0% direct NAV StakePool DepositSol unsigned transaction for toroSOL with auto epoch sync',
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
          summary: 'Build direct burn-to-floor or StakePool/Sanctum exit unsigned transaction',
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
          summary: 'Build permissionless 60/40 crank & 1.5% caller bounty unsigned transaction',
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
          summary: 'Build unsigned launchpad transactions for a new StakePool T22 LST or PR #694 Shield Wrap',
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
          summary: 'Lean-verified BlenderVaults x Marginfi v2 delta-neutral toroSOL LP simulator on Solana Mainnet (0 KV writes)',
          responses: { '200': { description: 'Solana Mainnet delta-neutral allocation, Marginfi borrow, net delta (0 bps), live mainnet program IDs, and APR breakdown' } },
        },
      },
      '/api/blender/vault': {
        get: {
          operationId: 'getBlenderVaultState',
          summary: 'Read live Solana Mainnet BlenderVault (DjZvjPia...) TVL, bVAULT share price, and optional wallet USDC/bVAULT balances (0 KV writes)',
          parameters: [{ name: 'wallet', in: 'query', schema: { type: 'string' } }],
          responses: { '200': { description: 'Live mainnet BlenderVault state and optional wallet balances' } },
        },
      },
      '/api/blender/prepare-tx': {
        post: {
          operationId: 'prepareBlenderVaultTx',
          summary: 'Build & simulate non-custodial Solana Mainnet BlenderVault deposit (USDC -> bVAULT) or withdraw (bVAULT -> USDC) unsigned transaction',
          responses: { '200': { description: 'Unsigned transaction base64 + mainnet simulation' } },
        },
      },
      '/mcp': {
        post: {
          operationId: 'mcpJsonRpc',
          summary: 'Remote Stateless Streamable HTTP MCP JSON-RPC 2.0 endpoint (16 non-custodial tools)',
          responses: { '200': { description: 'MCP JSON-RPC 2.0 response' } },
        },
        get: {
          operationId: 'getMcpManifest',
          summary: 'Remote MCP server manifest and tool directory',
          responses: { '200': { description: 'MCP server manifest JSON' } },
        },
      },
      '/actions.json': {
        get: {
          operationId: 'getActionsRules',
          summary: 'Solana Actions v2.2 / Dialect Blinks routing rules',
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
): Promise<Response> {
  if (request.method === 'OPTIONS') return textResponse('', 'text/plain; charset=utf-8', 'OPTIONS', 300)
  const cacheUrl = `https://torosol.fun/__internal_cache/${full ? 'llms_full_v5' : 'llms_txt_v5'}`
  const cached = await matchEdgeCache<{ text: string; at: number }>(cacheUrl)
  if (cached && cached.text && Date.now() - cached.at < DISCOVERY_EDGE_TTL_S * 1000) {
    return textResponse(cached.text, 'text/plain; charset=utf-8', request.method)
  }
  const text = await buildLlmsTxt(env, full)
  await putEdgeCache(cacheUrl, { text, at: Date.now() }, DISCOVERY_EDGE_TTL_S, DISCOVERY_EDGE_TTL_S * 4)
  return textResponse(text, 'text/plain; charset=utf-8', request.method)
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
