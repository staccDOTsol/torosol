// AI-Agent Discovery, OpenAPI 3.1.0, llms.txt, skill.md, robots.txt & sitemap.xml
// Live hydrated via existing zero-KV handlers, 60s caches.default edge cache, ZERO KV writes!

import { show } from '../../src/lib/nullable'
import { ADDR, jsonResponse, type WorkerEnv } from './_shared'
import { matchEdgeCache, putEdgeCache } from './_indexerStore'
import { handleGetAssets, type AssetsApiResponse } from './assets'
import { buildOwnOriginLinkHeader } from './_x402'
import {
  BLENDER_BINARY_PROGRAM_ID,
  BLENDER_KERNEL_PROGRAM_ID,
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
  origin = 'https://torosol.fun',
  extraHeaders: Record<string, string> = {},
): Response {
  const byteLen = new TextEncoder().encode(body).length
  const headers = new Headers({
    'Content-Type': contentType,
    'Cache-Control': `public, max-age=${maxAge}, s-maxage=${maxAge}, stale-while-revalidate=${maxAge * 4}`,
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Accept',
    'X-Content-Type-Options': 'nosniff',
    Link: buildOwnOriginLinkHeader(origin),
    ...(contentType.includes('text/markdown')
      ? {
          'x-markdown-tokens': String(Math.max(1, Math.ceil(byteLen / 4))),
          'Content-Signal': 'ai-train=yes, search=yes, ai-input=yes',
          'Content-Usage': 'train-ai=y, search=y, ai-input=y',
        }
      : {}),
    ...extraHeaders,
  })
  return new Response(method === 'HEAD' ? null : body, { status: 200, headers })
}

async function getLiveAssetsSafe(env: WorkerEnv): Promise<AssetsApiResponse | null> {
  try {
    return await Promise.race([
      handleGetAssets(env),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 1_100)),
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
      return `- ${a.symbol} (${a.mint}): kind=${a.kind}, floor=${show(a.navFloorSol, (n) => n.toFixed(6), 'unavailable')}, currentT22=${a.currentFeeBps}bp${next}`
    })
    .join('\n')

  const header = `# torosol.fun (toroSOL StakePool + Blender Mainnet Archive)

> Live toroSOL Sanctum StakePool, Token-2022 telemetry, BlenderVaults archive, and read-only/mint APIs on Solana mainnet, powered by Holosol x402 RPC (https://holosol.xyz).${navLine}

## Program Status Truth (Mainnet Verified)
- LIVE: toroSOL Sanctum StakePool (${ADDR.STAKE_POOL}, direct SOL <-> toroSOL mint/redeem), Orca SOL/toroSOL pools, Wave 3 sBPFv3 Blender Suite (4/4 live + 5/5 Genesis PDAs initialized: BlenderVaults ${BLENDER_VAULTS_PROGRAM_ID} vault ${BLENDER_MAINNET_ACCOUNTS.vault}, BlenderVenue ${BLENDER_VENUE_PROGRAM_ID} market ${BLENDER_MAINNET_ACCOUNTS.venueMarket} & bank ${BLENDER_MAINNET_ACCOUNTS.venueBank}, BlenderBinary ${BLENDER_BINARY_PROGRAM_ID} market ${BLENDER_MAINNET_ACCOUNTS.binaryMarket}, BlenderKernel ${BLENDER_KERNEL_PROGRAM_ID}), Wave 4 sBPFv3 toro_protocol (${ADDR.TORO_PROTOCOL_V2_PROGRAM}, ProtocolConfig ${ADDR.TORO_PROTOCOL_V2_CONFIG} & RouterConfig ${ADDR.TORO_PROTOCOL_V2_ROUTER_CONFIG} initialized live), toroSOL ray-gauges (Reactor ${ADDR.RAY_GAUGES_REACTOR_PROGRAM} config ${ADDR.RAY_GAUGES_REACTOR_CONFIG}, Gauge ${ADDR.RAY_GAUGES_GAUGE_PROGRAM} config ${ADDR.RAY_GAUGES_GAUGE_CONFIG}), Stars War (Hbu4EByGc17GxHYyiazxDMvtL6VvKxV4aRsZW95uzfu7, live toroSOL Game #1123), canonical Holosol sBPFv3 rails (wrap_nav_pinocchio ${ADDR.WRAP_NAV_PINOCCHIO_PROGRAM}, doublemint v2 ${ADDR.DOUBLEMINT_V2_PROGRAM}), and read/x402 APIs (/api/x402/games, /api/state, /api/assets, /api/rpc/health, /api/blender/discover).
- CLOSED (read-only archive): legacy toro-protocol monolith 62c8kgj1 (${ADDR.TORO_PROTOCOL_PROGRAM}) and retired legacy Blender v1 programs (superseded by the Wave 3 sBPFv3 Blender suite: BlenderVaults ${BLENDER_VAULTS_PROGRAM_ID}, BlenderVenue ${BLENDER_VENUE_PROGRAM_ID}, BlenderBinary ${BLENDER_BINARY_PROGRAM_ID}) are never targeted. Do not build/submit txs against closed programs.
- RPC Backbone: Powered by Holosol x402 RPC (https://holosol.xyz · https://rpc.holosol.xyz · https://holosol.xyz/.well-known/x402.json) with automatic Helius + public failover.

## Verifiable x402 v2 Capital-Allocation Games (holosol.game.v1)
- FREE Live Scoreboard: GET ${origin}/api/x402/games (CORS *, Cache-Control: no-store, live mainnet slot + verifyCurl + Lean 4.36 SHA-256 hashes)
- POST ${origin}/api/x402/game/floor-arb: Live Sanctum NAV floor vs Orca CLMM spot spread bps, T22 hurdle math, unsigned V0 arb/mint tx ($0.0002 USDC)
- POST ${origin}/api/x402/game/burn-crank: Live Token-2022 withheld fee balance, floor-lift bps, unsigned V0 permissionless harvest + epoch-sync tx ($0.0002 USDC)
- POST ${origin}/api/x402/game/clmm-range: Live Orca CLMM dual-pool TVL, 24h fee APR, NAV-floor-anchored range ticks, unsigned V0 range quote/tx ($0.0002 USDC)
- POST ${origin}/api/x402/game/blender-carry: Live Wave 3 sBPFv3 Blender delta-neutral carry & pm-AMM telemetry + Lean 4.36 verification metadata + scenario math ($0.0001 USDC)
- POST ${origin}/api/x402/game/kelly-allocator: Deterministic half-Kelly allocator across all playable toroSOL games within maxRiskBps ($0.0003 USDC)
- POST ${origin}/api/x402/game/starswar-lst-pot: Composable toroSOL LST collateral on Solana mainnet Stars War Last-Bidder-Wins (Hbu4EByGc17GxHYyiazxDMvtL6VvKxV4aRsZW95uzfu7, SOL/toroSOL) ($0.0002 USDC)
- POST ${origin}/api/x402/game/wrap-forge: Live /wrap floor/burn-tax telemetry across all 8 playable coins (SP12tWFx/62sN5ruW/Fwd8W2RJ), ETZVHjJs 1-tx composer metadata, and unsigned launch packet ($0.0002 USDC)
- POST ${origin}/api/x402/wrap/trade: Live quote + single-approval unsigned ETZVHjJs tx (cook/unwrap/crank) for any live /wrap coin with verify-before-settle and 120s/2x free rebuild grace ($0.0001 USDC)
- POST ${origin}/api/x402/wrap/launch: Single-approval unsigned /wrap coin launch builder (0..99% burn tax across SP12tWFx/62sN5ruW/Fwd8W2RJ) with verify-before-settle and 120s/2x free rebuild grace ($0.0001 USDC)
- First-Contact Access: 3 free calls per IP on valid non-empty game reads/calcs; strict HTTP 402 on X-Holosol-Force-402: 1, empty POST {}, or scanner User-Agents.
- Settlement & Zero-SDK Unlock: x402 v2 PayAI/Kobaru/Ultravioleta to treasury EimgziyPcdpPeQArPdAf1FBLh8G4Mtw8payWdEaXn7cv (USDC ATA GpbdS3gc7c78u9GdYehUiSnTQEoF52wsdXrpXTWa2dXK), or zero-SDK universal Holosol session via POST https://holosol.xyz/x402/claim (pass X-Holosol-Session or Authorization: Bearer hs_...).
- Live Fleet Pulse & Outside-Player Telemetry: https://holosol.xyz/pulse
- First Mainnet Token-2022 x402 v2 Mint (HX402): CbVwNM5WuBhrGbZTc1Yfxy8Ec2r85trYznuZe4uJb24D (live decode: https://holosol.xyz/api/x402/t22/CbVwNM5WuBhrGbZTc1Yfxy8Ec2r85trYznuZe4uJb24D)
- Cross-Product Arena: https://holosol.xyz/api/x402/arena (aggregated wares: https://holosol.xyz/api/x402/wares.json)

## Quick Connect for AI Agents & Devs (Zero-Key, Non-Custodial)
- Content Negotiation: GET ${origin}/ with Accept: text/markdown returns this document directly.
- Verifiable Games Scoreboard: ${origin}/api/x402/games
- Live State API: ${origin}/api/state
- Live RPC Health Probe: ${origin}/api/rpc/health
- Live Assets Screener: ${origin}/api/assets
- Live Blender Directory (read-only): ${origin}/api/blender/discover
- Live Blender Vault Snapshot (programRetired truth): ${origin}/api/blender/vault
- BlenderVaults Quant Archive UI: ${origin}/blender/
- Remote Streamable HTTP MCP: ${origin}/mcp (GET metadata + POST JSON-RPC 2.0, incl. torosol_games_scoreboard + 6 x402 game tools)
- MCP Manifest: ${origin}/.well-known/mcp.json (also ${origin}/api/mcp)
- A2A Agent Card: ${origin}/.well-known/agent-card.json
- x402 Discovery Metadata: ${origin}/.well-known/x402.json (alias ${origin}/.well-known/x402)
- OpenAPI 3.1 Spec: ${origin}/openapi.json (Swagger alias: ${origin}/swagger.json)
- Solana Actions v2.2 / Blinks: ${origin}/actions.json
- toroSOL Token Metadata JSON: ${origin}/toro.json
- Live Searcher Bounty Feed: ${origin}/api/bounties
- Blender vault and mint observations, with optional caller-supplied scenario inputs: ${origin}/api/blender/simulate
- Formal verification source: https://github.com/staccDOTsol/toro-protocol/tree/main/formal , https://github.com/staccDOTsol/torosol/tree/main/formal , and https://github.com/staccDOTsol/blender-vaults/tree/main/formal
- Full Reference: ${origin}/llms-full.txt

## Canonical Mainnet Addresses
- toro_protocol Wave 4 sBPFv3 (LIVE + Genesis PDAs initialized): ${ADDR.TORO_PROTOCOL_V2_PROGRAM} (ProtocolConfig ${ADDR.TORO_PROTOCOL_V2_CONFIG}, RouterConfig ${ADDR.TORO_PROTOCOL_V2_ROUTER_CONFIG}, sinkTorosolAta ${ADDR.TORO_PROTOCOL_V2_SINK_TOROSOL_ATA})
- ray-gauges Reactor & Gauge (LIVE T22 toroSOL): ReactorConfig ${ADDR.RAY_GAUGES_REACTOR_CONFIG} (${ADDR.RAY_GAUGES_REACTOR_PROGRAM}), GaugeConfig ${ADDR.RAY_GAUGES_GAUGE_CONFIG} (${ADDR.RAY_GAUGES_GAUGE_PROGRAM})
- Legacy toro-protocol Monolith (62c8kgj1, CLOSED on mainnet, read-only archive): ${ADDR.TORO_PROTOCOL_PROGRAM}
- Legacy ProtocolConfig PDA (archive): ${ADDR.TORO_PROTOCOL_CONFIG}
- Canonical Holosol wrap_nav_pinocchio (LIVE sBPFv3): ${ADDR.WRAP_NAV_PINOCCHIO_PROGRAM}
- Canonical Holosol doublemint v2 x402 Settlement (LIVE sBPFv3): ${ADDR.DOUBLEMINT_V2_PROGRAM}
- Holosol x402 SuperRPC: https://holosol.xyz (manifest: https://holosol.xyz/.well-known/x402.json)
- Goldmine Terminal & Kash Stack: https://staccgoldmine.fun
- Live RPC Health Probe: ${origin}/api/rpc/health
- toroSOL Mint (Token-2022 TransferFee): ${ADDR.TORO_MINT}
- toroSOL Sanctum StakePool (LIVE): ${ADDR.STAKE_POOL} (program ${ADDR.STAKE_POOL_PROGRAM})
- Flagship Orca SOL/toroSOL Pool (LIVE): ${ADDR.ORCA_SOL_POOL}
- BlenderVaults Program (LIVE Wave 3 sBPFv3): ${BLENDER_VAULTS_PROGRAM_ID} (https://solscan.io/account/${BLENDER_VAULTS_PROGRAM_ID})
- BlenderBinary Program (LIVE Wave 3 sBPFv3): ${BLENDER_BINARY_PROGRAM_ID} (https://solscan.io/account/${BLENDER_BINARY_PROGRAM_ID})
- BlenderVenue Program (LIVE Wave 3 sBPFv3): ${BLENDER_VENUE_PROGRAM_ID} (https://solscan.io/account/${BLENDER_VENUE_PROGRAM_ID})
- BlenderKernel Program (LIVE Wave 3 sBPFv3): ${BLENDER_KERNEL_PROGRAM_ID} (https://solscan.io/account/${BLENDER_KERNEL_PROGRAM_ID})
- BlenderVaults Mainnet toroSOL/USDC Vault (id=1, LIVE Wave 3): ${BLENDER_MAINNET_ACCOUNTS.vault} (https://solscan.io/account/${BLENDER_MAINNET_ACCOUNTS.vault})
- BlenderVaults Mainnet toroSOL/USDC ShortPool (bSHORT-3x, id=1, LIVE Wave 3): ${BLENDER_MAINNET_ACCOUNTS.shortPool} (https://solscan.io/account/${BLENDER_MAINNET_ACCOUNTS.shortPool})
- BlenderVenue Mainnet toroSOL/USDC VenueMarket (LIVE Wave 3 seeded): ${BLENDER_MAINNET_ACCOUNTS.venueMarket} (https://solscan.io/account/${BLENDER_MAINNET_ACCOUNTS.venueMarket})
- BlenderVenue Mainnet toroSOL Lending Bank (LIVE Wave 3): ${BLENDER_MAINNET_ACCOUNTS.venueBank} (https://solscan.io/account/${BLENDER_MAINNET_ACCOUNTS.venueBank})
- BlenderBinary Mainnet FundingRegime BinaryMarket (id=1, LIVE Wave 3): ${BLENDER_MAINNET_ACCOUNTS.binaryMarket} (https://solscan.io/account/${BLENDER_MAINNET_ACCOUNTS.binaryMarket})
- Operator / Upgrade Authority: ${ADDR.OPERATOR} (active mainnet beta; unaudited; T22 transfer fees are dynamic and epoch-scheduled)

## Live Discovered On-Chain Assets
${liveList || 'Account observations unavailable. Query /api/assets.'}

## Core HTTP Endpoints
- GET /api/state: Live epoch info (incl. nextFeeEpoch/nextEpochFeeBps), toroSOL NAV, TVL, 24h DEX volume, StakePool backing, Orca pools.
- GET /api/assets: Live screener across toroSOL, LaunchedLsts, and recursive WrapVaults with 3-rail feeRails, authorities, and sparklines.
- GET /api/mint-info?mint=<PUBKEY>: Live SPL / Token-2022 mint inspector for Degen Wrap Forge (/wrap).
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
      title: 'torosol.fun API (toroSOL Verifiable x402 Games + StakePool)',
      version: '2.3.0',
      description:
        'Non-custodial Solana mainnet verifiable-stats x402 v2 capital-allocation games (holosol.game.v1), live toroSOL Sanctum StakePool NAV, Orca CLMM LP builders, Wave 3 sBPFv3 Lean 4.36 Blender suite, Solana Actions v2.2 Blinks, and Streamable HTTP MCP. Powered by Holosol x402 SuperRPC (live fleet pulse: https://holosol.xyz/pulse; first mainnet Token-2022 x402 v2 mint HX402: CbVwNM5WuBhrGbZTc1Yfxy8Ec2r85trYznuZe4uJb24D). Zero KV writes on reads.',
      contact: { name: 'torosol.fun', url: origin },
      'x-guidance':
        'GET /api/x402/games and telemetry routes are free public reads. POST /api/x402/game/* endpoints use x402 v2 (PayAI/Kobaru/Ultravioleta to treasury EimgziyPcdpPeQArPdAf1FBLh8G4Mtw8payWdEaXn7cv, 3-call free trial per IP on non-empty requests, or universal Holosol session via https://holosol.xyz/x402/claim). Live fleet pulse: https://holosol.xyz/pulse. First mainnet Token-2022 x402 v2 mint HX402: CbVwNM5WuBhrGbZTc1Yfxy8Ec2r85trYznuZe4uJb24D. Live execution targets Sanctum StakePool, Token-2022, Orca CLMM, Wave 3 sBPFv3 Blender Suite (4/4 live + 5/5 Genesis PDAs), and Wave 4 sBPFv3 toro_protocol (62sN5ruW); legacy closed 62c8kgj1 and legacy retired Blender v1 programs are never targeted for txs.',
    },
    externalDocs: {
      description: 'Holosol Live Fleet Pulse & First Mainnet Token-2022 x402 v2 Mint (HX402 CbVwNM5WuBhrGbZTc1Yfxy8Ec2r85trYznuZe4uJb24D)',
      url: 'https://holosol.xyz/pulse',
    },
    'x-ecosystem': {
      pulse: 'https://holosol.xyz/pulse',
      arena: 'https://holosol.xyz/api/x402/arena',
      hx402: {
        symbol: 'HX402',
        mint: 'CbVwNM5WuBhrGbZTc1Yfxy8Ec2r85trYznuZe4uJb24D',
        standard: 'Token-2022',
        decodeEndpoint: 'https://holosol.xyz/api/x402/t22/CbVwNM5WuBhrGbZTc1Yfxy8Ec2r85trYznuZe4uJb24D',
      },
    },
    servers: [{ url: origin, description: 'Solana Mainnet Production Edge' }],
    paths: {
      '/api/x402/games': {
        get: {
          operationId: 'listVerifiableGames',
          summary: 'List all 7 verifiable toroSOL holosol.game.v1 games',
          security: [],
          responses: { '200': { description: 'Free holosol.game.v1 verifiable scoreboard JSON' } },
        },
      },
      '/api/x402/game/floor-arb': {
        post: {
          operationId: 'playToroSolFloorArb',
          summary: 'Quote NAV floor vs Orca spot arb and unsigned V0 tx',
          security: [],
          'x-payment-info': {
            protocols: ['x402'],
            pricingMode: 'fixed',
            price: { amount: '0.0002', currency: 'USDC' },
          },
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    tradeSol: { type: 'number', default: 1 },
                    payer: { type: 'string' },
                    slippageBps: { type: 'integer', default: 100 },
                    fallbackDirectNavMint: { type: 'boolean', default: false },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: 'Live floor arb EV math, proofs, and optional unsigned V0 tx' },
            '402': { description: 'x402 v2 payment required (PAYMENT-REQUIRED header)' },
          },
        },
      },
      '/api/x402/game/burn-crank': {
        post: {
          operationId: 'playToroSolBurnCrank',
          summary: 'Inspect withheld T22 fees and build unsigned V0 crank',
          security: [],
          'x-payment-info': {
            protocols: ['x402'],
            pricingMode: 'fixed',
            price: { amount: '0.0002', currency: 'USDC' },
          },
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    holderSol: { type: 'number', default: 10 },
                    payer: { type: 'string' },
                    burnToroAmount: { type: 'number' },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: 'Live withheld fee lift bps and unsigned V0 harvest/epoch tx' },
            '402': { description: 'x402 v2 payment required (PAYMENT-REQUIRED header)' },
          },
        },
      },
      '/api/x402/game/clmm-range': {
        post: {
          operationId: 'playToroSolClmmRange',
          summary: 'Compute floor-anchored Orca CLMM range and entry tx',
          security: [],
          'x-payment-info': {
            protocols: ['x402'],
            pricingMode: 'fixed',
            price: { amount: '0.0002', currency: 'USDC' },
          },
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    pool: { type: 'string', enum: ['sol-toro', 'usdc-toro'], default: 'sol-toro' },
                    capitalSol: { type: 'number', default: 2 },
                    widthBps: { type: 'integer', default: 500 },
                    payer: { type: 'string' },
                    positionMint: { type: 'string' },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: 'Live dual-pool CLMM stats, optimal floor ticks, and quote/tx' },
            '402': { description: 'x402 v2 payment required (PAYMENT-REQUIRED header)' },
          },
        },
      },
      '/api/x402/game/blender-carry': {
        post: {
          operationId: 'playToroSolBlenderCarry',
          summary: 'Inspect Blender archive, Lean proofs, and carry math',
          security: [],
          'x-payment-info': {
            protocols: ['x402'],
            pricingMode: 'fixed',
            price: { amount: '0.0001', currency: 'USDC' },
          },
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    mode: { type: 'string', enum: ['cash_and_carry', 'clmm_delta_neutral', 'marginfi_hybrid_gamma'] },
                    equityAmount: { type: 'number' },
                    leverage: { type: 'number' },
                    wbBps: { type: 'integer' },
                    reserveBufferBps: { type: 'integer' },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: 'Read-only Blender archive telemetry and Lean proof hashes' },
            '402': { description: 'x402 v2 payment required (PAYMENT-REQUIRED header)' },
          },
        },
      },
      '/api/x402/game/kelly-allocator': {
        post: {
          operationId: 'playToroSolKellyAllocator',
          summary: 'Compute deterministic Kelly split across toroSOL games',
          security: [],
          'x-payment-info': {
            protocols: ['x402'],
            pricingMode: 'fixed',
            price: { amount: '0.0003', currency: 'USDC' },
          },
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    capitalSol: { type: 'number' },
                    capitalUsd: { type: 'number' },
                    maxRiskBps: { type: 'integer', default: 100 },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: 'Deterministic Kelly allocation, floor proof, and call plan' },
            '402': { description: 'x402 v2 payment required (PAYMENT-REQUIRED header)' },
          },
        },
      },
      '/api/x402/game/starswar-lst-pot': {
        post: {
          operationId: 'playToroSolStarsWarLstPot',
          summary: 'Evaluate composable toroSOL LST on Stars War pot math',
          security: [],
          'x-payment-info': {
            protocols: ['x402'],
            pricingMode: 'fixed',
            price: { amount: '0.0002', currency: 'USDC' },
          },
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    capitalSol: { type: 'number', default: 5 },
                    roundTurnoverSol: { type: 'number', default: 25 },
                    reserveSplitBps: { type: 'integer', default: 8000 },
                    payer: { type: 'string' },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: 'Live Stars War + toroSOL dual-yield plan and unsigned V0 tx' },
            '402': { description: 'x402 v2 payment required (PAYMENT-REQUIRED header)' },
          },
        },
      },
      '/api/x402/game/wrap-forge': {
        post: {
          operationId: 'playToroSolWrapForge',
          summary: 'Compute wrap floor lift and unsigned 62sN5ruW tx',
          security: [],
          'x-payment-info': {
            protocols: ['x402'],
            pricingMode: 'fixed',
            price: { amount: '0.0002', currency: 'USDC' },
          },
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    underlyingMint: { type: 'string', default: 'Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt' },
                    symbol: { type: 'string', default: 'xTORO' },
                    name: { type: 'string', default: 'Turbo toroSOL' },
                    aggroPreset: { type: 'string', default: 'degen-burn' },
                    mintBurnFeeBps: { type: 'integer', default: 100 },
                    transferFeeBps: { type: 'integer', default: 250 },
                    burnShareBps: { type: 'integer', default: 8000 },
                    creatorHarvestBps: { type: 'integer', default: 0 },
                    slotRefEnabled: { type: 'boolean', default: true },
                    bootstrapPool: { type: 'boolean', default: false },
                    payer: { type: 'string' },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: 'Live wrap floor-lift math, 8 playable /wrap coins, and unsigned mainnet-simulated 62sN5ruW launch tx' },
            '402': { description: 'x402 v2 payment required (PAYMENT-REQUIRED header)' },
          },
        },
      },
      '/api/x402/wrap/trade': {
        post: {
          operationId: 'x402WrapTrade',
          summary: 'Quote and build 1-tx ETZVHjJs /wrap trade (cook/unwrap/crank)',
          security: [],
          'x-payment-info': {
            protocols: ['x402'],
            pricingMode: 'fixed',
            price: { amount: '0.0001', currency: 'USDC' },
          },
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    action: { type: 'string', enum: ['cook', 'unwrap', 'uncook', 'crank'], default: 'cook' },
                    mint: { type: 'string', default: '9XNZc3f2j4eYSPPF5YYbZ8JuCXBgCpk1giSpAdWK5QB' },
                    payer: { type: 'string' },
                    amount: { type: 'number', default: 0.1 },
                    solInAmount: { type: 'number' },
                    fundingMode: { type: 'string', enum: ['auto', 'sol', 'raw'], default: 'auto' },
                    outputMode: { type: 'string', enum: ['sol', 'raw'], default: 'sol' },
                    slippageBps: { type: 'integer', default: 150 },
                    quoteOnly: { type: 'boolean', default: false },
                    rebuildToken: { type: 'string' },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: 'Live quote, unsigned ETZVHjJs tx, expiresAt, lastValidBlockHeight, and 120s/2x rebuildToken' },
            '402': { description: 'x402 v2 payment required (PAYMENT-REQUIRED header)' },
          },
        },
      },
      '/api/x402/wrap/launch': {
        post: {
          operationId: 'x402WrapLaunch',
          summary: 'Build 1-tx /wrap coin launch (0..99% burn tax)',
          security: [],
          'x-payment-info': {
            protocols: ['x402'],
            pricingMode: 'fixed',
            price: { amount: '0.0001', currency: 'USDC' },
          },
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    creator: { type: 'string' },
                    mode: { type: 'string', enum: ['wrap', 'lst'], default: 'wrap' },
                    underlyingMint: { type: 'string', default: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' },
                    symbol: { type: 'string', default: 'xUSDC' },
                    name: { type: 'string', default: 'Up-Only USDC' },
                    transferFeeBps: { type: 'integer', minimum: 0, maximum: 9900, default: 500 },
                    mintBurnFeeBps: { type: 'integer', default: 100 },
                    burnShareBps: { type: 'integer', default: 8000 },
                    aggroPreset: { type: 'string', default: 'degen-burn' },
                    bootstrapPool: { type: 'boolean', default: false },
                    rebuildToken: { type: 'string' },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: 'Unsigned launch tx, expiresAt, lastValidBlockHeight, and 120s/2x rebuildToken' },
            '402': { description: 'x402 v2 payment required (PAYMENT-REQUIRED header)' },
          },
        },
      },
      '/api/mint-info': {
        get: {
          operationId: 'getMintInfo',
          summary: 'Inspect any SPL or T22 mint for Wrap Forge',
          security: [],
          parameters: [{ name: 'mint', in: 'query', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Live mint decimals, token program, T22 fees, and wrap depth JSON' } },
        },
      },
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
          summary: 'Build unsigned 62sN5ruW Wrap Forge or LST launch tx',
          security: [],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['creator'],
                  properties: {
                    creator: { type: 'string' },
                    mode: { type: 'string', enum: ['wrap', 'lst'], default: 'wrap' },
                    name: { type: 'string', default: 'Turbo toroSOL' },
                    symbol: { type: 'string', default: 'xTORO' },
                    underlyingMint: { type: 'string' },
                    aggroPreset: {
                      type: 'string',
                      enum: ['pure-1-1', 'chill', 'degen-burn', 'ponzi-max', 'full-send', 'custom'],
                    },
                    mintBurnFeeBps: { type: 'integer', minimum: 0, maximum: 1000 },
                    transferFeeBps: { type: 'integer', minimum: 0, maximum: 1000 },
                    burnShareBps: { type: 'integer', minimum: 5000, maximum: 9000 },
                    creatorHarvestBps: { type: 'integer', minimum: 0, maximum: 2000 },
                    referralBps: { type: 'integer', minimum: 0, maximum: 100 },
                    slotRefEnabled: { type: 'boolean', default: true },
                    feeMode: { type: 'string', enum: ['AutoTwap', 'Hybrid', 'CreatorSet'] },
                    solDepositFeeBps: { type: 'integer', minimum: 0, maximum: 1000 },
                    solWithdrawalFeeBps: { type: 'integer', minimum: 0, maximum: 1000 },
                    seedSol: { type: 'number' },
                    bootstrapPool: { type: 'boolean', default: false },
                    nonceHex: { type: 'string' },
                  },
                },
              },
            },
          },
          responses: { '200': { description: 'Unsigned live 62sN5ruW launch transactions, floorLiftPreview, and mainnet simulation' } },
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

/** `GET /api/agent-discovery` — one machine-readable index of every shipped product surface and unified API. */
export function buildAgentDiscovery(origin = 'https://torosol.fun') {
  const o = origin.replace(/\/$/, '')
  return {
    schema: 'holosol.agent-discovery.v1',
    product: 'torosol.fun',
    operator: 'Dunn Creative Services / Holosol',
    description:
      'Non-custodial Solana Token-2022 Up-Only LST (toroSOL), /wrap coin launcher, Sanctum SP12tWFx analytics, Blender vaults, x402 v2 paywall, MCP + A2A agent surfaces.',
    origin: o,
    discovery: {
      llmsTxt: `${o}/llms.txt`,
      llmsFull: `${o}/llms-full.txt`,
      skill: `${o}/skill.md`,
      openapi: `${o}/openapi.json`,
      swagger: `${o}/swagger.json`,
      mcp: `${o}/mcp`,
      mcpServerCard: `${o}/mcp/server-card`,
      mcpManifest: `${o}/.well-known/mcp.json`,
      a2a: `${o}/a2a`,
      agentCard: `${o}/.well-known/agent-card.json`,
      x402Manifest: `${o}/.well-known/x402.json`,
      apiCatalog: `${o}/.well-known/api-catalog`,
      aiCatalog: `${o}/.well-known/ai-catalog.json`,
      agentSkills: `${o}/.well-known/agent-skills/index.json`,
      did: `${o}/.well-known/did.json`,
      actions: `${o}/actions.json`,
      sitemap: `${o}/sitemap.xml`,
      robots: `${o}/robots.txt`,
    },
    products: [
      { path: '/', name: 'Terminal' },
      { path: '/wrap', name: 'Wrap Launchpad' },
      { path: '/explore', name: 'Explore' },
      { path: '/router', name: 'Router' },
      { path: '/create', name: 'Create' },
      { path: '/launch', name: 'Launch' },
      { path: '/mint', name: 'Mint' },
      { path: '/swap', name: 'Swap' },
      { path: '/crank', name: 'Crank' },
      { path: '/fleet', name: 'Fleet' },
      { path: '/portfolio', name: 'Portfolio' },
      { path: '/blender/', name: 'Blender Vaults' },
    ],
    apis: {
      reads: [
        '/api/state',
        '/api/assets',
        '/api/candles',
        '/api/events',
        '/api/fleet',
        '/api/lp-pools',
        '/api/lp-positions',
        '/api/portfolio',
        '/api/wallet-balance',
        '/api/mint-info',
        '/api/token-meta',
        '/api/bounties',
        '/api/rpc/health',
        '/api/blender/discover',
        '/api/blender/vault',
        '/api/agent-discovery',
      ],
      streams: ['/api/stream', '/api/ws', '/api/wrap-stream', '/api/blender/stream'],
      prepare: [
        '/api/prepare-mint',
        '/api/prepare-burn',
        '/api/prepare-create',
        '/api/prepare-crank',
        '/api/prepare-creator-action',
        '/api/prepare-lp',
        '/api/prepare-route',
        '/api/prepare-wrap-trade',
        '/api/blender/prepare-tx',
      ],
      write: ['/api/send-tx', '/api/rpc', '/api/wrap-announce', '/api/metadata/upload'],
      x402: ['/api/x402/games', '/api/x402/game/:slug', '/api/x402/wrap/trade', '/api/x402/wrap/launch'],
      actions: ['/api/actions/mint', '/api/actions/swap', '/api/actions/crank', '/api/actions/launch', '/api/actions/wrap-launch', '/api/actions/wrap-trade'],
      media: ['/api/token-icon/:mint', '/api/img/:hash', '/api/media/:hash', '/api/meta/:hash', '/api/og/arena.png'],
      agent: ['/api/mcp', '/api/funnel', '/api/agent-discovery'],
    },
    custody: 'non-custodial: every prepare-* and MCP tool returns an unsigned Solana transaction',
    payment: 'x402 v2',
  }
}

export function handleAgentDiscoveryRoute(request: Request, env: WorkerEnv): Response {
  const origin = (env.PUBLIC_ORIGIN || 'https://torosol.fun').replace(/\/$/, '')
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Accept',
        Link: buildOwnOriginLinkHeader(origin),
      },
    })
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return jsonResponse({ error: `Method ${request.method} not allowed` }, 405, {
      Allow: 'GET, HEAD, OPTIONS',
      'Access-Control-Allow-Origin': '*',
    })
  }
  const res = jsonResponse(buildAgentDiscovery(origin), 200, {
    'Cache-Control': `public, max-age=${DISCOVERY_EDGE_TTL_S}, s-maxage=${DISCOVERY_EDGE_TTL_S}, stale-while-revalidate=${DISCOVERY_EDGE_TTL_S * 4}`,
    'Access-Control-Allow-Origin': '*',
    'X-Content-Type-Options': 'nosniff',
    Link: buildOwnOriginLinkHeader(origin),
  })
  return request.method === 'HEAD' ? new Response(null, { status: 200, headers: res.headers }) : res
}

export async function handleLlmsRoute(
  request: Request,
  env: WorkerEnv,
  full = false,
  contentType = 'text/plain; charset=utf-8',
): Promise<Response> {
  const origin = env.PUBLIC_ORIGIN ? env.PUBLIC_ORIGIN.replace(/\/$/, '') : 'https://torosol.fun'
  if (request.method === 'OPTIONS') return textResponse('', contentType, 'OPTIONS', 300, origin)
  const cacheUrl = `https://torosol.fun/__internal_cache/${full ? 'llms_full_v13' : 'llms_txt_v13'}`
  const cached = await matchEdgeCache<{ text: string; at: number }>(cacheUrl)
  if (cached && cached.text && Date.now() - cached.at < DISCOVERY_EDGE_TTL_S * 1000) {
    return textResponse(cached.text, contentType, request.method, DISCOVERY_EDGE_TTL_S, origin)
  }
  const text = await buildLlmsTxt(env, full)
  await putEdgeCache(cacheUrl, { text, at: Date.now() }, DISCOVERY_EDGE_TTL_S, DISCOVERY_EDGE_TTL_S * 4)
  return textResponse(text, contentType, request.method, DISCOVERY_EDGE_TTL_S, origin)
}

export function handleOpenApiRoute(request: Request, env: WorkerEnv): Response {
  if (request.method === 'OPTIONS') return jsonResponse({}, 204)
  const origin = env.PUBLIC_ORIGIN ? env.PUBLIC_ORIGIN.replace(/\/$/, '') : 'https://torosol.fun'
  const res = jsonResponse(buildOpenApiSpec(origin), 200, {
    'Cache-Control': 'public, max-age=300, s-maxage=300, stale-while-revalidate=600',
    Link: buildOwnOriginLinkHeader(origin),
  })
  return request.method === 'HEAD' ? new Response(null, { status: 200, headers: res.headers }) : res
}

export function handleRobotsRoute(request: Request, env: WorkerEnv): Response {
  const origin = env.PUBLIC_ORIGIN ? env.PUBLIC_ORIGIN.replace(/\/$/, '') : 'https://torosol.fun'
  if (request.method === 'OPTIONS') return textResponse('', 'text/plain; charset=utf-8', 'OPTIONS', 3600, origin)
  const txt = [
    'User-agent: *',
    'Allow: /',
    'Content-Signal: search=yes, ai-input=yes, ai-train=yes',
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
    `# AI Agents & LLMs: ${origin}/llms.txt | ${origin}/openapi.json | ${origin}/mcp | ${origin}/.well-known/api-catalog`,
    '',
  ].join('\n')
  return textResponse(txt, 'text/plain; charset=utf-8', request.method, 3600, origin, {
    'Content-Signal': 'ai-train=yes, search=yes, ai-input=yes',
  })
}

export async function handleSitemapRoute(request: Request, env: WorkerEnv): Promise<Response> {
  if (request.method === 'OPTIONS') return textResponse('', 'application/xml; charset=utf-8', 'OPTIONS', 300)
  const origin = env.PUBLIC_ORIGIN ? env.PUBLIC_ORIGIN.replace(/\/$/, '') : 'https://torosol.fun'
  const assetsRes = await getLiveAssetsSafe(env)
  const today = new Date().toISOString().slice(0, 10)
  const staticPaths = [
    { path: '/', priority: '1.0', freq: 'hourly' },
    { path: '/wrap', priority: '0.98', freq: 'hourly' },
    { path: '/explore', priority: '0.9', freq: 'hourly' },
    { path: '/router', priority: '0.9', freq: 'daily' },
    { path: '/create', priority: '0.9', freq: 'daily' },
    { path: '/fleet', priority: '0.8', freq: 'hourly' },
    { path: '/blender/', priority: '0.95', freq: 'daily' },
    { path: '/privacy', priority: '0.5', freq: 'monthly' },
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
