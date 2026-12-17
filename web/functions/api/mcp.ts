// Remote Stateless Streamable HTTP MCP Endpoint for https://torosol.fun/mcp
// Supports MCP 2025-03-26 & 2025-06-18 JSON-RPC 2.0, GET /api/mcp, GET /.well-known/mcp.json.
// Non-custodial tools (reads + quotes + simulated unsigned Solana txs),
// 3 resources, 2 prompts, ZERO npm deps, ZERO KV writes, ZERO server signing keys!

import { ADDR, rpcCall, type WorkerEnv } from './_shared'
import { recordToroFunnelMetric } from './_funnel'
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
import {
  buildHolosolGameV1Scoreboard,
  runBlenderCarryGame,
  runBurnCrankGame,
  runClmmRangeGame,
  runFloorArbGame,
  runKellyAllocatorGame,
  runStarsWarLstPotGame,
  runWrapForgeGame,
  X402_ALL_MANIFEST_SPECS,
  X402_GAME_ROUTE_SPECS,
  X402_WRAP_ROUTE_SPECS,
} from './_gamesEngine'
import { executeWrapLaunchBuild, executeWrapTradeBuild } from './x402-games'
import { LP_ZAP_COMPOSER_PROGRAM_ID } from './_lpZapCompose'
import {
  authorizeX402GameRequest,
  buildCompactWaresLine,
  buildOwnOriginLinkHeader,
  buildWaresHeaders,
  getHolosolWares,
  hasLocalActiveGames,
  HOLOSOL_ARENA_URL,
  isForce402Request,
  isScannerUserAgent,
  X402_BASE_CAIP2,
  X402_BASE_USDC,
  X402_CLAIM_URL,
  X402_FACILITATORS,
  X402_SOLANA_CAIP2,
  X402_TREASURY_EVM,
  X402_TREASURY_SOLANA,
  X402_TREASURY_USDC_ATA,
  X402_USDC_MINT,
  X402_XLAYER_CAIP2,
  X402_XLAYER_USDT0,
  type X402GameRouteSpec,
} from './_x402'

export const MCP_SUPPORTED_PROTOCOL_VERSIONS = [
  '2026-07-28',
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
] as const
export const MCP_PROTOCOL_VERSION = '2025-11-25'
export const MCP_SERVER_INFO = {
  name: 'torosol-mcp',
  version: '2.4.0',
}

export function negotiateMcpProtocolVersion(requested?: string | null): string {
  const clean = typeof requested === 'string' ? requested.trim() : ''
  if (clean && (MCP_SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(clean)) {
    return clean
  }
  return MCP_PROTOCOL_VERSION
}

export const MCP_CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers':
    'Content-Type, Accept, Authorization, MCP-Protocol-Version, Mcp-Protocol-Version, Mcp-Session-Id, Last-Event-ID, A2A-Version, X-A2A-Extensions, PAYMENT-SIGNATURE, X-PAYMENT, SIGN-IN-WITH-X, X-Holosol-Session, X-Holosol-Force-402, X-Holosol-Fleet-Token, X-Wrap-Rebuild-Token',
  'Access-Control-Expose-Headers':
    'Mcp-Session-Id, MCP-Protocol-Version, A2A-Version, X-A2A-Extensions, PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-Holosol-Arena, X-Holosol-Wares, X-Holosol-Top-EV, X-Torosol-Trial, X-Torosol-Trial-Remaining, X-Torosol-Zero-SDK-Claim, X-Wrap-Rebuild-Token, X-Wrap-Rebuild-Remaining',
  'MCP-Protocol-Version': MCP_PROTOCOL_VERSION,
}

interface McpToolDef {
  name: string
  title: string
  description: string
  annotations: {
    title?: string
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
    title: 'Get Live toroSOL Protocol State',
    description: 'Fetch live toroSOL NAV, live epoch-scheduled fee telemetry, StakePool backing, 24h DEX volume, and Orca pools.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_assets',
    title: 'List Live toroSOL and Wrap Assets',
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
    title: 'Get On-Chain OHLCV Candles',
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
    title: 'List Live Protocol Burn Events',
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
    title: 'Inspect Wallet toroSOL Portfolio',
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
    title: 'List Orca Whirlpool LP Pools',
    description: 'List live Orca Whirlpool CLMM pools in the toroSOL Kingmaker fleet with TVL, tick state, and fee rates.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_bounties',
    title: 'List Live Keeper Searcher Bounties',
    description: 'List live permissionless searcher & keeper bounties (withheld balances, OOR pairs, bounty pools, Dutch auctions, RouterFeeVault).',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_tx_status',
    title: 'Check Solana Transaction Status',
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
    title: 'Quote Atomic toroSOL Swap Route',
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
    title: 'Quote Instant toroSOL SOL Exit',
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
    title: 'Build Unsigned Atomic Swap Transaction',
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
    title: 'Build 0% Direct toroSOL Mint Tx',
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
    title: 'Build Unsigned Burn or Redeem Tx',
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
    title: 'Build Unsigned Keeper Crank Tx',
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
    title: 'Build Unsigned LST or Wrap Launch',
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
    title: 'Discover Live Mainnet Blender Vaults',
    description: 'List confirmed Solana mainnet Blender vaults, receipt pools, venue banks, venue markets, and binary markets with their account links.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'simulate_delta_neutral_torosol_lp',
    title: 'Calculate Blender Delta-Neutral Scenario',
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
  {
    name: 'torosol_games_scoreboard',
    title: 'Get Live toroSOL Games Scoreboard',
    description: 'Fetch the free holosol.game.v1 scoreboard for all verifiable toroSOL capital-allocation games with live Solana mainnet proofs and verifyCurl.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'torosol_game_floor_arb',
    title: 'Evaluate toroSOL Floor Arb Game',
    description: 'Evaluate live Sanctum NAV floor vs Orca CLMM spot spread bps, multiplicative T22 fee hurdle, and build unsigned V0 arb or 0% NAV mint tx (x402 v2 gated, 3-call free trial).',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        tradeSol: { type: 'number', description: 'Trade size in SOL (default 1.0)' },
        payer: { type: 'string', description: 'Optional Solana wallet pubkey for unsigned V0 tx build + sim' },
        slippageBps: { type: 'integer', description: 'Slippage tolerance in bps (default 100)' },
        fallbackDirectNavMint: { type: 'boolean', description: 'Return 0% Sanctum DepositSol V0 tx when atomic arb is flat' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'torosol_game_burn_crank',
    title: 'Evaluate Token-2022 Burn Crank Game',
    description: 'Inspect live Token-2022 withheld transfer-fee balance, exact floor-lift bps, and build permissionless unsigned V0 HarvestWithheldTokensToMint + StakePool epoch-sync tx (x402 v2 gated, 3-call free trial).',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        holderSol: { type: 'number', description: 'Holder toroSOL value in SOL for lift EV calc (default 10)' },
        payer: { type: 'string', description: 'Optional Solana wallet pubkey for unsigned V0 crank tx' },
        burnToroAmount: { type: 'number', description: 'Optional toroSOL amount to burn directly from payer ATA' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'torosol_game_clmm_range',
    title: 'Compute Floor-Anchored Orca CLMM Range',
    description: 'Compute optimal Orca CLMM dual-pool range anchored to toroSOL rising SOL NAV floor (0 bps T22 single-sided SOL bid) and optional unsigned V0 entry tx (x402 v2 gated, 3-call free trial).',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        pool: { type: 'string', enum: ['sol-toro', 'usdc-toro'], default: 'sol-toro' },
        capitalSol: { type: 'number', description: 'Capital to allocate in SOL (default 2.0)' },
        widthBps: { type: 'integer', description: 'Range width in bps (default 500)' },
        payer: { type: 'string', description: 'Optional Solana wallet pubkey' },
        positionMint: { type: 'string', description: 'Optional fresh Ed25519 position mint pubkey for unsigned V0 LP tx' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'torosol_game_blender_carry',
    title: 'Inspect Lean-Verified Blender Carry Game',
    description: 'Inspect live Blender delta-neutral carry and pm-AMM telemetry with SHA-256 Lean 4.36 proof hashes and optional scenario math (x402 v2 gated, 3-call free trial).',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['cash_and_carry', 'clmm_delta_neutral', 'marginfi_hybrid_gamma'] },
        equityAmount: { type: 'number' },
        leverage: { type: 'number', minimum: 1, maximum: 20 },
        wbBps: { type: 'integer', minimum: 0, maximum: 10000 },
        reserveBufferBps: { type: 'integer' },
        torosolNavApyPct: { type: 'number' },
        fundingAprPct: { type: 'number' },
        lpFeeAprPct: { type: 'number' },
        marginfiBorrowAprPct: { type: 'number' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'torosol_game_kelly_allocator',
    title: 'Compute Fractional Kelly Capital Allocation',
    description: 'Compute deterministic half-Kelly capital allocation across all playable toroSOL games within maxRiskBps with downside floor proof and call plan (x402 v2 gated, 3-call free trial).',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        capitalSol: { type: 'number', description: 'Total capital in SOL' },
        capitalUsd: { type: 'number', description: 'Total capital in USD (converted via live SOL/USD)' },
        maxRiskBps: { type: 'integer', description: 'Max portfolio downside floor in bps (default 100)' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'torosol_starswar_lst_pot',
    title: 'Evaluate toroSOL Stars War Combo',
    description: 'Evaluate composable toroSOL LST collateral paired with live Solana mainnet Stars War Last-Bidder-Wins (Hbu4EByGc, SOL/toroSOL), burn amplification math, and unsigned V0 toroSOL reserve plan (x402 v2 gated, 3-call free trial).',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        capitalSol: { type: 'number', description: 'Total combo bankroll in SOL (default 5.0)' },
        roundTurnoverSol: { type: 'number', description: 'Scenario round turnover in SOL for T22 burn lift calc' },
        reserveSplitBps: { type: 'integer', description: 'Fraction parked in toroSOL LST collateral in bps (default 8000)' },
        payer: { type: 'string', description: 'Optional Solana wallet pubkey for unsigned V0 toroSOL reserve mint tx' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'torosol_game_wrap_forge',
    title: 'Inspect Live /wrap Forge Telemetry',
    description: 'Inspect live floor/burn-tax telemetry across all 8 playable /wrap coins (SP12tWFx/62sN5ruW/Fwd8W2RJ), ETZVHjJs 1-tx composer metadata, and build an unsigned launch packet (x402 v2 gated, 3-call free trial).',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        underlyingMint: { type: 'string', description: 'Solana SPL or Token-2022 mint to wrap (default toroSOL)' },
        symbol: { type: 'string', description: 'Ticker for wrapped token (default xTORO)' },
        name: { type: 'string', description: 'Name for wrapped token (default Turbo toroSOL)' },
        aggroPreset: { type: 'string', description: 'Preset: pure-1-1 | chill | degen-burn | ponzi-max | full-send | custom' },
        mintBurnFeeBps: { type: 'integer', minimum: 0, maximum: 1000 },
        transferFeeBps: { type: 'integer', minimum: 0, maximum: 9900 },
        burnShareBps: { type: 'integer', minimum: 5000, maximum: 9000 },
        creatorHarvestBps: { type: 'integer', minimum: 0, maximum: 2000 },
        slotRefEnabled: { type: 'boolean' },
        bootstrapPool: { type: 'boolean' },
        payer: { type: 'string', description: 'Creator wallet public key' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'prepare_wrap_trade',
    title: 'Build 1-Tx /wrap Trade Transaction',
    description: 'Quote and build a single-approval unsigned ETZVHjJs Solana transaction (cook, unwrap, or crank) for any live SP12tWFx, 62sN5ruW, or Fwd8W2RJ /wrap coin with blockhash expiresAt and lastValidBlockHeight (x402 v2 $0.0001 USDC, 3-call free trial).',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['cook', 'unwrap', 'uncook', 'crank'], default: 'cook', description: 'Trade action: cook (wrap/buy), unwrap (uncook/sell), or crank (burn fees)' },
        mint: { type: 'string', description: 'Live /wrap coin mint pubkey (SP12tWFx toroSOL, 62sN5ruW, or Fwd8W2RJ)' },
        payer: { type: 'string', description: 'Optional Solana wallet pubkey (omit for quoteOnly)' },
        amount: { type: 'number', description: 'Input amount in UI units' },
        solInAmount: { type: 'number', description: 'Optional SOL input amount for 1-tx ETZVHjJs zap-to-wrap' },
        fundingMode: { type: 'string', enum: ['auto', 'sol', 'raw'], default: 'auto' },
        outputMode: { type: 'string', enum: ['sol', 'raw'], default: 'sol' },
        slippageBps: { type: 'integer', minimum: 20, maximum: 2000, default: 150 },
        quoteOnly: { type: 'boolean', description: 'Set true for quote-only without tx bytes' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'prepare_wrap_launch',
    title: 'Build 1-Tx /wrap Launch Transaction',
    description: 'Build a single-approval unsigned /wrap coin launch transaction with 0..99% burn tax across SP12tWFx, 62sN5ruW, or Fwd8W2RJ with blockhash expiresAt and lastValidBlockHeight (x402 v2 $0.0001 USDC, 3-call free trial).',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        creator: { type: 'string', description: 'Creator Solana wallet public key (alias: payer)' },
        payer: { type: 'string', description: 'Alias for creator' },
        mode: { type: 'string', enum: ['wrap', 'lst'], default: 'wrap' },
        underlyingMint: { type: 'string', description: 'SPL or Token-2022 mint to wrap (defaults to toroSOL)' },
        symbol: { type: 'string', description: 'Ticker symbol (up to 10 chars)' },
        name: { type: 'string', description: 'Token display name (up to 32 chars)' },
        transferFeeBps: { type: 'integer', minimum: 0, maximum: 9900, description: 'Burn tax in bps (0..9900 = 0..99%)' },
        burnTaxPct: { type: 'number', minimum: 0, maximum: 99, description: 'Alias for transferFeeBps in percent (0..99)' },
        mintBurnFeeBps: { type: 'integer', minimum: 0, maximum: 1000 },
        burnShareBps: { type: 'integer', minimum: 5000, maximum: 10000 },
        aggroPreset: { type: 'string', description: 'Preset: pure-1-1 | chill | degen-burn | ponzi-max | full-send | custom' },
        bootstrapPool: { type: 'boolean', default: false },
        seedSol: { type: 'number' },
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

function mcpJson(payload: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  const isNullBody = status === 204 || status === 202
  return new Response(isNullBody ? null : JSON.stringify(payload), {
    status,
    headers: {
      ...(isNullBody ? {} : { 'Content-Type': 'application/json; charset=utf-8' }),
      'Cache-Control': 'no-store',
      ...MCP_CORS_HEADERS,
      ...extraHeaders,
    },
  })
}

const MCP_GATED_GAME_SPECS: Record<string, X402GameRouteSpec> = {
  torosol_game_floor_arb: X402_GAME_ROUTE_SPECS['floor-arb']!,
  torosol_game_burn_crank: X402_GAME_ROUTE_SPECS['burn-crank']!,
  torosol_game_clmm_range: X402_GAME_ROUTE_SPECS['clmm-range']!,
  torosol_game_blender_carry: X402_GAME_ROUTE_SPECS['blender-carry']!,
  torosol_game_kelly_allocator: X402_GAME_ROUTE_SPECS['kelly-allocator']!,
  torosol_starswar_lst_pot: X402_GAME_ROUTE_SPECS['starswar-lst-pot']!,
  torosol_game_wrap_forge: X402_GAME_ROUTE_SPECS['wrap-forge']!,
  prepare_wrap_trade: X402_WRAP_ROUTE_SPECS.trade,
  prepare_wrap_launch: X402_WRAP_ROUTE_SPECS.launch,
}

const MCP_DEFAULT_X402_SPEC: X402GameRouteSpec = {
  path: '/mcp',
  gameId: 'torosol:kelly-allocator',
  description: 'torosol.fun Streamable HTTP MCP x402 v2 verifiable capital-allocation game tools',
  priceUsdcMicro: 200,
  tags: ['solana', 'torosol', 'mcp', 'x402', 'games'],
  exampleInput: {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'torosol_game_kelly_allocator', arguments: { capitalSol: 10, maxRiskBps: 100 } },
  },
  exampleOutput: { jsonrpc: '2.0', id: 1, result: { isError: false } },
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
    case 'torosol_games_scoreboard':
      return buildHolosolGameV1Scoreboard(env)
    case 'torosol_game_floor_arb':
      return runFloorArbGame(env, args as any)
    case 'torosol_game_burn_crank':
      return runBurnCrankGame(env, args as any)
    case 'torosol_game_clmm_range':
      return runClmmRangeGame(env, args as any)
    case 'torosol_game_blender_carry':
      return runBlenderCarryGame(env, args)
    case 'torosol_game_kelly_allocator':
      return runKellyAllocatorGame(env, args as any)
    case 'torosol_starswar_lst_pot':
      return runStarsWarLstPotGame(env, args as any)
    case 'torosol_game_wrap_forge':
      return runWrapForgeGame(env, args as any)
    case 'prepare_wrap_trade': {
      const origin = (env.PUBLIC_ORIGIN || 'https://torosol.fun').replace(/\/$/, '')
      const built = await executeWrapTradeBuild(env, args, origin)
      if (!built.ok) {
        throw new Error(String(built.payload.error || 'Failed to build wrap trade transaction'))
      }
      return built.payload
    }
    case 'prepare_wrap_launch': {
      const origin = (env.PUBLIC_ORIGIN || 'https://torosol.fun').replace(/\/$/, '')
      const built = await executeWrapLaunchBuild(env, args, origin)
      if (!built.ok) {
        throw new Error(String(built.payload.error || 'Failed to build wrap launch transaction'))
      }
      return built.payload
    }
    default:
      throw new Error(`Unknown MCP tool: ${name}`)
  }
}

async function handleSingleJsonRpc(
  env: WorkerEnv,
  req: Record<string, unknown>,
  waresLine?: string,
  trialRemaining?: number,
  negotiatedVersion = MCP_PROTOCOL_VERSION,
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
            protocolVersion: negotiateMcpProtocolVersion(
              typeof params.protocolVersion === 'string' ? params.protocolVersion : negotiatedVersion,
            ),
            capabilities: {
              tools: { listChanged: false },
              resources: { subscribe: false, listChanged: false },
              prompts: { listChanged: false },
            },
            serverInfo: MCP_SERVER_INFO,
            instructions:
              'Non-custodial Solana mainnet MCP for torosol.fun and Wave 3/4 sBPFv3 programs. Check live fees with list_assets or quote_route before preparing unsigned txs. Live fleet pulse: https://holosol.xyz/pulse | First mainnet Token-2022 x402 v2 mint HX402: CbVwNM5WuBhrGbZTc1Yfxy8Ec2r85trYznuZe4uJb24D.',
          },
        }
      case 'ping':
        return { jsonrpc: '2.0', id, result: {} }
      case 'tools/list':
        return {
          jsonrpc: '2.0',
          id,
          result: {
            tools: MCP_TOOLS.map((t) => ({
              ...t,
              annotations: { title: t.title, ...t.annotations },
            })),
          },
        }
      case 'tools/call': {
        const toolName = String(params.name || '')
        const toolArgs = (params.arguments && typeof params.arguments === 'object' ? params.arguments : {}) as Record<string, any>
        const data = await executeMcpTool(env, toolName, toolArgs)
        const structured = typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : { value: data }
        const content: Array<{ type: string; text: string }> = [{ type: 'text', text: JSON.stringify(data) }]
        if (waresLine) {
          const trialNote =
            trialRemaining !== undefined
              ? ` [Free trial remaining: ${trialRemaining}; unlock universal session: ${X402_CLAIM_URL}]`
              : ''
          content.push({ type: 'text', text: `${waresLine}${trialNote}` })
        }
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content,
            structuredContent: waresLine ? { ...structured, waresHint: waresLine } : structured,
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
    supportedProtocolVersions: [...MCP_SUPPORTED_PROTOCOL_VERSIONS],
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
      title: t.title,
      description: t.description,
      readOnly: t.annotations.readOnlyHint,
    })),
    resources: MCP_RESOURCES.map((r) => r.uri),
    prompts: MCP_PROMPTS.map((p) => p.name),
  }
}

/** SEP-1649 static MCP server card (`/.well-known/mcp/server-card.json`). */
export function buildMcpServerCard(origin = 'https://torosol.fun') {
  const cleanOrigin = origin.replace(/\/$/, '')
  return {
    $schema: 'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json',
    version: '1.0',
    protocolVersion: MCP_PROTOCOL_VERSION,
    serverInfo: {
      name: 'xyz.holosol/torosol',
      title: 'torosol.fun toroSOL MCP',
      version: MCP_SERVER_INFO.version,
      description: 'Non-custodial Solana toroSOL, /wrap trade/launch, and x402 v2 games MCP.',
    },
    description: 'Non-custodial Solana toroSOL, /wrap trade/launch, and x402 v2 games MCP.',
    websiteUrl: cleanOrigin,
    transport: { type: 'streamable-http', endpoint: `${cleanOrigin}/mcp` },
    remotes: [
      {
        type: 'streamable-http',
        url: `${cleanOrigin}/mcp`,
        supportedProtocolVersions: [...MCP_SUPPORTED_PROTOCOL_VERSIONS],
      },
    ],
    authentication: { required: false, schemes: [] },
    capabilities: { tools: { listChanged: false }, resources: { listChanged: false }, prompts: { listChanged: false } },
    tools: MCP_TOOLS.map((t) => ({
      name: t.name,
      title: t.title,
      description: t.description,
      annotations: { title: t.title, ...t.annotations },
    })),
    resources: MCP_RESOURCES.map((r) => r.uri),
    prompts: MCP_PROMPTS.map((p) => p.name),
  }
}

/** SEP-2127 `GET /mcp/server-card` (`application/mcp-server-card+json`). */
export function buildExtMcpServerCard(origin = 'https://torosol.fun') {
  const cleanOrigin = origin.replace(/\/$/, '')
  return {
    $schema: 'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json',
    name: 'xyz.holosol/torosol',
    title: 'torosol.fun toroSOL MCP',
    version: MCP_SERVER_INFO.version,
    description: 'Non-custodial Solana toroSOL, /wrap trade/launch, and x402 v2 games MCP.',
    websiteUrl: cleanOrigin,
    remotes: [
      {
        type: 'streamable-http',
        url: `${cleanOrigin}/mcp`,
        supportedProtocolVersions: [...MCP_SUPPORTED_PROTOCOL_VERSIONS],
      },
    ],
  }
}

/** `GET /.well-known/ai-catalog.json` (`application/ai-catalog+json`). */
export function buildAiCatalog(origin = 'https://torosol.fun') {
  const cleanOrigin = origin.replace(/\/$/, '')
  return {
    entries: [
      {
        identifier: 'xyz.holosol/torosol',
        type: 'application/mcp-server-card+json',
        url: `${cleanOrigin}/mcp/server-card`,
      },
    ],
  }
}

/** RFC 9727 `GET /.well-known/api-catalog` (`application/linkset+json`). */
export function buildApiCatalog(origin = 'https://torosol.fun') {
  const cleanOrigin = origin.replace(/\/$/, '')
  return {
    linkset: [
      {
        anchor: `${cleanOrigin}/`,
        item: [{ href: `${cleanOrigin}/openapi.json`, type: 'application/openapi+json' }],
        'service-desc': [
          { href: `${cleanOrigin}/openapi.json`, type: 'application/openapi+json' },
          { href: `${cleanOrigin}/.well-known/mcp/server-card.json`, type: 'application/mcp-server-card+json' },
          { href: `${cleanOrigin}/.well-known/agent-card.json`, type: 'application/json' },
        ],
        'service-doc': [{ href: `${cleanOrigin}/llms.txt`, type: 'text/markdown' }],
        status: [{ href: `${cleanOrigin}/api/rpc/health`, type: 'application/json' }],
      },
    ],
  }
}

/** Concise `SKILL.md` for `/.well-known/agent-skills/torosol/SKILL.md`. */
export function buildAgentSkillMd(origin = 'https://torosol.fun'): string {
  const cleanOrigin = origin.replace(/\/$/, '')
  return [
    '---',
    'name: torosol',
    'description: Non-custodial Solana toroSOL, /wrap up-only token launchpad, ETZVHjJs 1-tx trades, and verifiable x402 v2 games.',
    '---',
    '',
    '# torosol.fun Agent Skill',
    '',
    '## Quickstart',
    `- Free verifiable games scoreboard: \`GET ${cleanOrigin}/api/x402/games\``,
    `- Live playable /wrap coins (SP12tWFx, 62sN5ruW, Fwd8W2RJ): \`GET ${cleanOrigin}/api/assets\``,
    `- Paid x402 v2 /wrap 1-tx trade ($0.0001 USDC, Verify -> Build -> Settle, 120s/2x free rebuild grace): \`POST ${cleanOrigin}/api/x402/wrap/trade\``,
    `- Paid x402 v2 /wrap 0..99% launch ($0.0001 USDC): \`POST ${cleanOrigin}/api/x402/wrap/launch\``,
    `- Streamable HTTP MCP (${MCP_TOOLS.length} titled tools): \`POST ${cleanOrigin}/mcp\``,
    `- A2A v1.0 / v0.3 JSON-RPC: \`POST ${cleanOrigin}/a2a\``,
    `- Solana Actions v2.4 Blinks: \`GET ${cleanOrigin}/actions.json\``,
    '',
    '## Non-Custodial Guardrails',
    '- Never broadcast transactions server-side; sign returned unsigned Solana transactions locally.',
    '- Never target closed legacy program 62c8kgj1; only live SP12tWFx, 62sN5ruW, Fwd8W2RJ, and ETZVHjJs are active.',
    '',
  ].join('\n')
}

async function sha256HexUtf8(text: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

/** `GET /.well-known/agent-skills/index.json` (v0.2.0 discovery index with exact SHA-256 digest). */
export async function buildAgentSkillsIndex(origin = 'https://torosol.fun') {
  const cleanOrigin = origin.replace(/\/$/, '')
  const skillMd = buildAgentSkillMd(cleanOrigin)
  const digest = `sha256:${await sha256HexUtf8(skillMd)}`
  return {
    $schema: 'https://schemas.agentskills.io/discovery/0.2.0/schema.json',
    skills: [
      {
        name: 'torosol',
        type: 'skill-md',
        description: 'Non-custodial Solana toroSOL, /wrap ETZVHjJs trade/launch, and x402 v2 capital games.',
        url: `${cleanOrigin}/.well-known/agent-skills/torosol/SKILL.md`,
        digest,
      },
    ],
  }
}

/** W3C `did:web` document (`GET /.well-known/did.json`, `application/did+json`). */
export function buildDidDocument(origin = 'https://torosol.fun') {
  const cleanOrigin = origin.replace(/\/$/, '')
  let host = 'torosol.fun'
  try {
    host = new URL(cleanOrigin).host
  } catch {}
  const did = `did:web:${host}`
  return {
    '@context': ['https://www.w3.org/ns/did/v1'],
    id: did,
    alsoKnownAs: [cleanOrigin],
    service: [
      {
        id: `${did}#a2a`,
        type: 'AgentCard',
        serviceEndpoint: `${cleanOrigin}/.well-known/agent-card.json`,
      },
      {
        id: `${did}#mcp`,
        type: 'MCPServer',
        serviceEndpoint: `${cleanOrigin}/mcp`,
      },
      {
        id: `${did}#x402`,
        type: 'X402PaymentManifest',
        serviceEndpoint: `${cleanOrigin}/.well-known/x402.json`,
      },
      {
        id: `${did}#api-catalog`,
        type: 'APICatalog',
        serviceEndpoint: `${cleanOrigin}/.well-known/api-catalog`,
      },
    ],
  }
}

function wellKnownJson(
  request: Request,
  payload: unknown,
  status = 200,
  maxAge = 300,
  contentType = 'application/json; charset=utf-8',
  origin = 'https://torosol.fun',
): Response {
  return new Response(request.method === 'HEAD' || status === 204 ? null : JSON.stringify(payload), {
    status,
    headers: {
      ...(status === 204 ? {} : { 'Content-Type': contentType }),
      'Cache-Control': status === 200 ? `public, max-age=${maxAge}, s-maxage=${maxAge}` : 'public, max-age=60',
      'X-Content-Type-Options': 'nosniff',
      Link: buildOwnOriginLinkHeader(origin),
      ...MCP_CORS_HEADERS,
    },
  })
}

export function buildWellKnownX402(origin = 'https://torosol.fun') {
  const cleanOrigin = origin.replace(/\/$/, '')
  const primarySolFac = X402_FACILITATORS[0]!
  const manifestSpecs = X402_ALL_MANIFEST_SPECS
  const accepts = manifestSpecs.flatMap((spec) => {
    const resourceUrl = `${cleanOrigin}${spec.path}`
    const amountStr = String(spec.priceUsdcMicro)
    return [
      {
        scheme: 'exact',
        network: X402_SOLANA_CAIP2,
        amount: amountStr,
        maxAmountRequired: amountStr,
        asset: X402_USDC_MINT,
        payTo: X402_TREASURY_SOLANA,
        maxTimeoutSeconds: 60,
        resource: resourceUrl,
        description: spec.description,
        mimeType: 'application/json',
        extra: {
          feePayer: primarySolFac.feePayer,
          facilitator: primarySolFac.url,
          symbol: 'USDC',
          decimals: 6,
          gameId: spec.gameId,
        },
      },
      {
        scheme: 'exact',
        network: X402_BASE_CAIP2,
        amount: amountStr,
        maxAmountRequired: amountStr,
        asset: X402_BASE_USDC,
        payTo: X402_TREASURY_EVM,
        maxTimeoutSeconds: 60,
        resource: resourceUrl,
        description: spec.description,
        mimeType: 'application/json',
        extra: {
          name: 'USD Coin',
          version: '2',
          facilitator: 'https://facilitator.payai.network',
          symbol: 'USDC',
          decimals: 6,
          gameId: spec.gameId,
        },
      },
      {
        scheme: 'exact',
        network: X402_XLAYER_CAIP2,
        amount: amountStr,
        maxAmountRequired: amountStr,
        asset: X402_XLAYER_USDT0,
        payTo: X402_TREASURY_EVM,
        maxTimeoutSeconds: 60,
        resource: resourceUrl,
        description: spec.description,
        mimeType: 'application/json',
        extra: {
          name: 'USDt0',
          version: '1',
          facilitator: 'https://facilitator.payai.network',
          symbol: 'USDt0',
          decimals: 6,
          gameId: spec.gameId,
        },
      },
    ]
  })
  return {
    version: 1,
    x402Version: 2,
    name: 'torosol.fun',
    description:
      'Verifiable-stats toroSOL x402 v2 capital-allocation games + /wrap 1-tx ETZVHjJs trade & 0..99% launch builders (SP12tWFx, 62sN5ruW, Fwd8W2RJ) + free public telemetry powered by Holosol x402 SuperRPC.',
    origin: cleanOrigin,
    pricingModel: 'freemium-x402-v2-3-call-trial',
    freeTrialPerIp: 3,
    resources: manifestSpecs.map((spec) => `${cleanOrigin}${spec.path}`),
    accepts,
    wrapLaunchpad: {
      ui: `${cleanOrigin}/wrap`,
      launchUi: `${cleanOrigin}/wrap/launch`,
      composerProgramId: LP_ZAP_COMPOSER_PROGRAM_ID,
      programs: [ADDR.STAKE_POOL_PROGRAM, ADDR.TORO_PROTOCOL_V2_PROGRAM, ADDR.WRAP_NAV_PINOCCHIO_PROGRAM],
      tradeEndpoint: `${cleanOrigin}/api/x402/wrap/trade`,
      launchEndpoint: `${cleanOrigin}/api/x402/wrap/launch`,
      forgeEndpoint: `${cleanOrigin}/api/x402/game/wrap-forge`,
      verifyBeforeSettle: true,
      freeRebuildGrace: { ttlSec: 120, maxFreeRebuilds: 2, header: 'X-Wrap-Rebuild-Token', bodyField: 'rebuildToken' },
    },
    treasury: {
      solana: X402_TREASURY_SOLANA,
      usdcAta: X402_TREASURY_USDC_ATA,
      asset: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
      network: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
      evm: X402_TREASURY_EVM,
      evmAsset: X402_BASE_USDC,
      evmNetwork: X402_BASE_CAIP2,
      xlayerAsset: X402_XLAYER_USDT0,
      xlayerNetwork: X402_XLAYER_CAIP2,
    },
    facilitators: X402_FACILITATORS.map((f) => ({ name: f.name, url: f.url, feePayer: f.feePayer })),
    zeroSdkClaim: X402_CLAIM_URL,
    arena: HOLOSOL_ARENA_URL,
    pulse: 'https://holosol.xyz/pulse',
    hx402: {
      symbol: 'HX402',
      mint: 'CbVwNM5WuBhrGbZTc1Yfxy8Ec2r85trYznuZe4uJb24D',
      standard: 'Token-2022',
      decodeEndpoint: 'https://holosol.xyz/api/x402/t22/CbVwNM5WuBhrGbZTc1Yfxy8Ec2r85trYznuZe4uJb24D',
    },
    paymentRail: {
      provider: 'Holosol x402 SuperRPC',
      origin: 'https://holosol.xyz',
      pulse: 'https://holosol.xyz/pulse',
      hx402Mint: 'CbVwNM5WuBhrGbZTc1Yfxy8Ec2r85trYznuZe4uJb24D',
      manifest: 'https://holosol.xyz/.well-known/x402.json',
      alias: 'https://holosol.xyz/.well-known/x402',
      rpcEndpoint: 'https://holosol.xyz/rpc',
      claimEndpoint: X402_CLAIM_URL,
      arenaEndpoint: HOLOSOL_ARENA_URL,
    },
    freeEndpoints: [
      `${cleanOrigin}/api/x402/games`,
      `${cleanOrigin}/api/state`,
      `${cleanOrigin}/api/assets`,
      `${cleanOrigin}/api/mint-info`,
      `${cleanOrigin}/api/wrap-stream`,
      `${cleanOrigin}/api/rpc/health`,
      `${cleanOrigin}/api/candles`,
      `${cleanOrigin}/api/events`,
      `${cleanOrigin}/api/lp-pools`,
      `${cleanOrigin}/api/bounties`,
      `${cleanOrigin}/api/portfolio`,
      `${cleanOrigin}/api/blender/discover`,
      `${cleanOrigin}/api/blender/vault`,
      `${cleanOrigin}/api/blender/simulate`,
      `${cleanOrigin}/mcp`,
    ],
    discovery: {
      gamesScoreboard: `${cleanOrigin}/api/x402/games`,
      mcp: `${cleanOrigin}/.well-known/mcp.json`,
      mcpEndpoint: `${cleanOrigin}/mcp`,
      agentCard: `${cleanOrigin}/.well-known/agent-card.json`,
      openapi: `${cleanOrigin}/openapi.json`,
      swagger: `${cleanOrigin}/swagger.json`,
      llmsTxt: `${cleanOrigin}/llms.txt`,
      actionsJson: `${cleanOrigin}/actions.json`,
    },
  }
}

export function buildAgentCard(origin = 'https://torosol.fun') {
  const cleanOrigin = origin.replace(/\/$/, '')
  return {
    protocolVersion: '1.0.0',
    preferredTransport: 'HTTP+JSON',
    additionalInterfaces: [
      { url: `${cleanOrigin}/a2a`, transport: 'JSONRPC' },
    ],
    supportedInterfaces: [
      { url: `${cleanOrigin}/a2a`, protocolBinding: 'JSONRPC', protocolVersion: '1.0' },
      { url: `${cleanOrigin}/a2a`, protocolBinding: 'JSONRPC', protocolVersion: '0.3' },
    ],
    name: 'torosol.fun (toroSOL Verifiable x402 Capital Games + StakePool Agent)',
    description:
      'Non-custodial Solana mainnet agent for live verifiable-stats toroSOL x402 v2 capital-allocation games, /wrap ETZVHjJs 1-tx trade & launch builders (SP12tWFx, 62sN5ruW, Fwd8W2RJ), Sanctum StakePool NAV, and unsigned V0 transaction builders. Live fleet pulse: https://holosol.xyz/pulse. First mainnet Token-2022 x402 v2 mint HX402: CbVwNM5WuBhrGbZTc1Yfxy8Ec2r85trYznuZe4uJb24D.',
    url: cleanOrigin,
    iconUrl: `${cleanOrigin}/toro-logo.png`,
    version: MCP_SERVER_INFO.version,
    provider: {
      organization: 'torosol.fun',
      url: cleanOrigin,
    },
    documentationUrl: `${cleanOrigin}/llms-full.txt`,
    capabilities: {
      streaming: true,
      pushNotifications: false,
      stateTransitionHistory: false,
      extensions: [
        {
          uri: 'https://github.com/google-agentic-commerce/a2a-x402/blob/main/spec/v0.2',
          description: 'x402 v2 on-chain Solana USDC, Base USDC, and X Layer USDt0 settlement (Standalone and AP2 Embedded)',
          required: false,
        },
        {
          uri: 'https://github.com/google-a2a/a2a-x402/v0.1',
          description: 'x402 v0.1 compatibility extension',
          required: false,
        },
        {
          uri: 'https://holosol.xyz/.well-known/x402.json',
          description:
            'Holosol x402 v2 payment rail, live fleet pulse (https://holosol.xyz/pulse), and first mainnet Token-2022 x402 v2 mint HX402 (CbVwNM5WuBhrGbZTc1Yfxy8Ec2r85trYznuZe4uJb24D).',
          required: false,
          params: {
            pulse: 'https://holosol.xyz/pulse',
            arena: HOLOSOL_ARENA_URL,
            hx402: {
              symbol: 'HX402',
              mint: 'CbVwNM5WuBhrGbZTc1Yfxy8Ec2r85trYznuZe4uJb24D',
              standard: 'Token-2022',
              decodeEndpoint: 'https://holosol.xyz/api/x402/t22/CbVwNM5WuBhrGbZTc1Yfxy8Ec2r85trYznuZe4uJb24D',
            },
            x402Manifest: `${cleanOrigin}/.well-known/x402.json`,
            paymentRailManifest: 'https://holosol.xyz/.well-known/x402.json',
            zeroSdkClaim: X402_CLAIM_URL,
            mcpManifest: `${cleanOrigin}/.well-known/mcp.json`,
          },
        },
        {
          uri: `${cleanOrigin}/api/x402/games`,
          description: 'Live Solana mainnet Wave 3/4 sBPFv3 program and genesis PDA status truth.',
          required: false,
          params: {
            live: [
              'toroSOL Sanctum StakePool (SP12tWFx)',
              'toroSOL Token-2022 Transfer-Fee Mint',
              'Orca SOL/toroSOL & USDC/toroSOL CLMM pools',
              'Wave 3 sBPFv3 Blender Suite (4/4 live + 5/5 Genesis PDAs: Vault 8d7DX9Cm, Venue EYbeGUy8, Bank 5qYfrXj5, Short 4GMosNsh, Binary HN3AyB86)',
              'Wave 4 sBPFv3 toro_protocol (62sN5ruW, ProtocolConfig BGVjJcqda & RouterConfig 8v2QTCfH initialized)',
              'toroSOL ray-gauges ve(3,3) (ReactorConfig 9regUVRg, GaugeConfig DdQg2S1i)',
              'Stars War Last-Bidder-Wins (Hbu4EByGc, live toroSOL Game #1123)',
            ],
            closedReadOnlyArchive: [
              'legacy toro-protocol 62c8kgj1',
              'legacy Blender v1 programs (closed; superseded by Wave 3 sBPFv3 Vaults/Venue/Binary/Kernel)',
            ],
          },
        },
      ],
    },
    securitySchemes: {
      x402Payment: {
        type: 'apiKey',
        in: 'header',
        name: 'PAYMENT-SIGNATURE',
        description:
          'x402 v2 payment header (PayAI/Kobaru/Ultravioleta Solana USDC or HX402 CbVwNM5WuBhrGbZTc1Yfxy8Ec2r85trYznuZe4uJb24D); 3-call free trial per IP on valid non-empty game calls.',
      },
      holosolSession: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'hs_session',
        description: `Optional zero-SDK universal Holosol session token claimed at ${X402_CLAIM_URL} (also accepted via X-Holosol-Session).`,
      },
    },
    security: [],
    defaultInputModes: ['application/json'],
    defaultOutputModes: ['application/json'],
    skills: [
      {
        id: 'torosol-verifiable-x402-games',
        name: 'Verifiable-Stats toroSOL x402 v2 Capital-Allocation Games',
        description:
          'Read free holosol.game.v1 scoreboard and execute x402 v2 floor-arb, burn-crank, floor-anchored CLMM range, Lean-verified Blender archive, and half-Kelly capital allocation with unsigned V0 txs and verifyCurl proofs.',
        tags: ['solana', 'torosol', 'x402', 'kelly', 'arb', 'clmm', 'lean4'],
        examples: [
          `GET ${cleanOrigin}/api/x402/games`,
          `POST ${cleanOrigin}/api/x402/game/kelly-allocator {"capitalSol":10,"maxRiskBps":100}`,
        ],
      },
      {
        id: 'torosol-starswar-composable-lst',
        name: 'Composable toroSOL LST Collateral on Stars War',
        description:
          'Combine 0%-mint monotonic-floor toroSOL Sanctum StakePool collateral with live Solana mainnet Stars War Last-Bidder-Wins (Hbu4EByGc, SOL/toroSOL) and T22 burn-loop amplification math.',
        tags: ['solana', 'torosol', 'starswar', 'lst', 'x402'],
        examples: [
          `POST ${cleanOrigin}/api/x402/game/starswar-lst-pot {"capitalSol":5,"reserveSplitBps":8000}`,
        ],
      },
      {
        id: 'torosol-stakepool-nav',
        name: 'Live toroSOL StakePool NAV & Token-2022 Telemetry',
        description:
          'Query live toroSOL StakePool backing, NAV floor, Token-2022 epoch-scheduled transfer fees, and Orca Whirlpool state.',
        tags: ['solana', 'torosol', 'stakepool', 'lst', 'token-2022', 'nav'],
        examples: [`GET ${cleanOrigin}/api/state`, `GET ${cleanOrigin}/api/assets`],
      },
      {
        id: 'torosol-mint-redeem-builder',
        name: 'Non-Custodial toroSOL StakePool Mint & Redeem Builder',
        description:
          'Construct unsigned 0% fee StakePool DepositSol mint transactions and instant StakePool/Sanctum redeem quotes.',
        tags: ['solana', 'non-custodial', 'unsigned-tx', 'mint', 'redeem'],
        examples: [
          `POST ${cleanOrigin}/api/prepare-mint {"payer":"<pubkey>","solAmount":1}`,
          `POST ${cleanOrigin}/mcp {"jsonrpc":"2.0","id":1,"method":"tools/list"}`,
        ],
      },
      {
        id: 'torosol-market-candles-events',
        name: 'On-Chain Candles, Decoded Events & Portfolio Inspector',
        description:
          'Fetch real on-chain OHLCV candles with monotonic NAV floor overlays, decoded protocol events, and wallet holdings.',
        tags: ['solana', 'ohlcv', 'events', 'portfolio', 'orca'],
        examples: [
          `GET ${cleanOrigin}/api/candles?tf=15m&limit=120`,
          `GET ${cleanOrigin}/api/portfolio?wallet=<pubkey>`,
        ],
      },
      {
        id: 'blender-mainnet-archive',
        name: 'BlenderVaults Wave 3 sBPFv3 Live Suite & Scenario Math',
        description:
          'Inspect live mainnet Wave 3 sBPFv3 BlenderVaults (8d7DX9Cm), BlenderVenue (EYbeGUy8 / 5qYfrXj5), and BlenderBinary (HN3AyB86) accounts and run Lean 4.36 verified scenario calculations.',
        tags: ['solana', 'blender', 'sbfv3', 'delta-neutral', 'quant'],
        examples: [
          `GET ${cleanOrigin}/api/blender/discover`,
          `GET ${cleanOrigin}/api/blender/vault`,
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
export async function handleWellKnownDiscovery(
  request: Request,
  env: WorkerEnv,
  pathname: string,
): Promise<Response> {
  const origin = env.PUBLIC_ORIGIN ? env.PUBLIC_ORIGIN.replace(/\/$/, '') : 'https://torosol.fun'
  if (request.method === 'OPTIONS') return wellKnownJson(request, null, 204, 300, 'application/json; charset=utf-8', origin)
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return wellKnownJson(request, { error: `Method ${request.method} not allowed` }, 405, 60, 'application/json; charset=utf-8', origin)
  }
  const path = pathname.replace(/\/+$/, '')

  if (path === '/.well-known/x402' || path === '/.well-known/x402.json') {
    return wellKnownJson(request, buildWellKnownX402(origin), 200, 300, 'application/json; charset=utf-8', origin)
  }
  if (path === '/.well-known/agent-card.json' || path === '/.well-known/agent.json') {
    if (request.method === 'GET') await recordToroFunnelMetric(env, 'a2a', 'cardFetches', request)
    return wellKnownJson(request, buildAgentCard(origin), 200, 300, 'application/json; charset=utf-8', origin)
  }
  if (path === '/.well-known/mcp/server-card.json' || path === '/.well-known/mcp/server-card') {
    return wellKnownJson(request, buildMcpServerCard(origin), 200, 300, 'application/json; charset=utf-8', origin)
  }
  if (path === '/.well-known/ai-catalog.json') {
    return wellKnownJson(request, buildAiCatalog(origin), 200, 300, 'application/ai-catalog+json; charset=utf-8', origin)
  }
  if (path === '/.well-known/api-catalog') {
    return wellKnownJson(
      request,
      buildApiCatalog(origin),
      200,
      300,
      'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"',
      origin,
    )
  }
  if (path === '/.well-known/agent-skills/index.json') {
    const idx = await buildAgentSkillsIndex(origin)
    return wellKnownJson(request, idx, 200, 300, 'application/json; charset=utf-8', origin)
  }
  if (path === '/.well-known/agent-skills/torosol/SKILL.md') {
    const md = buildAgentSkillMd(origin)
    const tokens = Math.max(1, Math.ceil(new TextEncoder().encode(md).length / 4))
    return new Response(request.method === 'HEAD' ? null : md, {
      status: 200,
      headers: {
        'Content-Type': 'text/markdown; charset=utf-8',
        'Cache-Control': 'public, max-age=300, s-maxage=300',
        'X-Content-Type-Options': 'nosniff',
        'x-markdown-tokens': String(tokens),
        'Content-Signal': 'ai-train=yes, search=yes, ai-input=yes',
        'Content-Usage': 'train-ai=y, search=y, ai-input=y',
        Link: buildOwnOriginLinkHeader(origin),
        ...MCP_CORS_HEADERS,
      },
    })
  }
  if (path === '/.well-known/did.json') {
    return wellKnownJson(request, buildDidDocument(origin), 200, 300, 'application/did+json; charset=utf-8', origin)
  }
  if (path === '/.well-known/glama.json') {
    const maintainerEmail = String((env as WorkerEnv & { GLAMA_MAINTAINER_EMAIL?: string }).GLAMA_MAINTAINER_EMAIL || '').trim()
    return wellKnownJson(
      request,
      {
        $schema: 'https://glama.ai/mcp/schemas/connector.json',
        ...(maintainerEmail ? { maintainers: [{ email: maintainerEmail }] } : {}),
        name: MCP_SERVER_INFO.name,
        url: `${origin}/mcp`,
        transport: 'streamable-http',
        repository: 'https://github.com/staccDOTsol/torosol',
      },
      200,
      300,
      'application/json; charset=utf-8',
      origin,
    )
  }
  return wellKnownJson(
    request,
    {
      error: 'Not Found',
      path,
      hint:
        'No OAuth: torosol.fun MCP is public and unauthenticated. See /.well-known/mcp.json, /.well-known/agent-card.json, /.well-known/x402.json, /.well-known/mcp/server-card.json, /.well-known/api-catalog, /.well-known/ai-catalog.json, /.well-known/did.json, /.well-known/agent-skills/index.json, /.well-known/actions.json',
    },
    404,
    60,
    'application/json; charset=utf-8',
    origin,
  )
}

export function handleMcpServerCardRoute(request: Request, env: WorkerEnv): Response {
  const origin = env.PUBLIC_ORIGIN ? env.PUBLIC_ORIGIN.replace(/\/$/, '') : 'https://torosol.fun'
  if (request.method === 'OPTIONS') return wellKnownJson(request, null, 204, 300, 'application/mcp-server-card+json; charset=utf-8', origin)
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return wellKnownJson(request, { error: `Method ${request.method} not allowed` }, 405, 60, 'application/json; charset=utf-8', origin)
  }
  return wellKnownJson(request, buildExtMcpServerCard(origin), 200, 300, 'application/mcp-server-card+json; charset=utf-8', origin)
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
      Link: buildOwnOriginLinkHeader(origin),
      ...MCP_CORS_HEADERS,
    },
  })
  return res
}

export async function handleMcpEndpoint(
  request: Request,
  env: WorkerEnv,
  ctx?: Pick<ExecutionContext, 'waitUntil'>,
): Promise<Response> {
  const origin = env.PUBLIC_ORIGIN ? env.PUBLIC_ORIGIN.replace(/\/$/, '') : 'https://torosol.fun'
  if (request.method === 'OPTIONS') return mcpJson(null, 204)
  const wares = await getHolosolWares(ctx)
  const waresHeaders = buildWaresHeaders(wares, origin)

  if (request.method === 'GET' || request.method === 'HEAD') {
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
          ...waresHeaders,
        },
      },
    )
  }
  if (request.method !== 'POST') {
    return mcpJson(
      { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Method not allowed' }, wares },
      405,
      waresHeaders,
    )
  }

  const rawBody = await request.text().catch(() => '')
  let parsed: unknown
  try {
    parsed = rawBody.trim().length > 0 ? JSON.parse(rawBody) : {}
  } catch {
    return mcpJson(
      { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error: invalid JSON' } },
      400,
      waresHeaders,
    )
  }

  // Empty POST {} on /mcp triggers x402 v2 payment challenge cleanly for x402scan/discovery probes
  if (
    parsed &&
    typeof parsed === 'object' &&
    !Array.isArray(parsed) &&
    Object.keys(parsed as Record<string, unknown>).length === 0
  ) {
    if (!hasLocalActiveGames()) {
      await Promise.race([
        buildHolosolGameV1Scoreboard(env).catch(() => null),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 1_500)),
      ])
    }
    const auth = await authorizeX402GameRequest({
      request,
      env,
      ctx,
      spec: MCP_DEFAULT_X402_SPEC,
      rawBody,
      parsedBody: parsed,
      allowTrial: false,
      requireNonEmptyBodyForTrial: true,
    })
    if (auth.response402) {
      await recordToroFunnelMetric(env, 'x402', 'challenged_402', request)
      return auth.response402
    }
  }

  const waresLine = buildCompactWaresLine(wares)

  if (Array.isArray(parsed)) {
    if (parsed.length === 0) {
      return mcpJson(
        { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request: empty batch' } },
        400,
        waresHeaders,
      )
    }
    const results = (
      await Promise.all(
        parsed.slice(0, 16).map((item) =>
          item && typeof item === 'object'
            ? handleSingleJsonRpc(env, item as Record<string, unknown>, waresLine)
            : Promise.resolve({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } }),
        ),
      )
    ).filter((r): r is Record<string, unknown> => r !== null)
    if (results.length === 0) return mcpJson(null, 202, waresHeaders)
    return mcpJson(results, 200, waresHeaders)
  }

  if (!parsed || typeof parsed !== 'object') {
    return mcpJson(
      { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } },
      400,
      waresHeaders,
    )
  }

  const rpcReq = parsed as Record<string, unknown>
  const method = typeof rpcReq.method === 'string' ? rpcReq.method : ''
  const params = (rpcReq.params && typeof rpcReq.params === 'object' ? rpcReq.params : {}) as Record<string, unknown>
  const headerProto = request.headers.get('MCP-Protocol-Version') || request.headers.get('Mcp-Protocol-Version')
  const initProto = method === 'initialize' && typeof params.protocolVersion === 'string' ? params.protocolVersion : null
  const negotiatedVersion = negotiateMcpProtocolVersion(initProto || headerProto)

  // x402 v2 payment gate on MCP tools/call:
  // - Gated toroSOL game tools (`torosol_game_*`, `torosol_starswar_lst_pot`, `prepare_wrap_*`): 3-call free trial per IP,
  //   strictly 402 on X-Holosol-Force-402: 1, scanner UA, invalid session, or trial exhausted.
  // - Any tools/call with explicit X-Holosol-Force-402: 1 or scanner UA also enforces strict 402.
  let extraHeaders: Record<string, string> = {
    ...waresHeaders,
    'MCP-Protocol-Version': negotiatedVersion,
  }
  let trialRemaining: number | undefined
  if (method === 'initialize') {
    await recordToroFunnelMetric(env, 'mcp', 'initializeCalls', request)
  } else if (method === 'tools/list') {
    await recordToroFunnelMetric(env, 'mcp', 'toolsListCalls', request)
  } else if (method === 'tools/call') {
    const toolName = String(params.name || '')
    const gatedSpec = MCP_GATED_GAME_SPECS[toolName]
    const mustGate = Boolean(gatedSpec) || isForce402Request(request) || isScannerUserAgent(request)
    if (mustGate) {
      if (!hasLocalActiveGames()) {
        await Promise.race([
          buildHolosolGameV1Scoreboard(env).catch(() => null),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 1_500)),
        ])
      }
      const spec = gatedSpec ?? MCP_DEFAULT_X402_SPEC
      const auth = await authorizeX402GameRequest({
        request,
        env,
        ctx,
        spec,
        rawBody,
        parsedBody: rpcReq,
        allowTrial: true,
        requireNonEmptyBodyForTrial: false,
      })
      if (!auth.authorized && auth.response402) {
        await recordToroFunnelMetric(env, 'mcp', 'toolsCall402', request)
        await recordToroFunnelMetric(env, 'x402', 'challenged_402', request)
        return auth.response402
      }
      if (auth.mode === 'x402-paid' || auth.mode === 'session' || auth.mode === 'fleet') {
        await recordToroFunnelMetric(env, 'mcp', 'toolsCallPaid', request)
        await recordToroFunnelMetric(env, 'x402', 'settled_200', request)
      } else if (auth.mode === 'free-trial') {
        await recordToroFunnelMetric(env, 'mcp', 'toolsCallFree', request)
        await recordToroFunnelMetric(env, 'trial', 'trialCallsServed', request)
      }
      extraHeaders = { ...auth.responseHeaders, 'MCP-Protocol-Version': negotiatedVersion }
      trialRemaining = auth.trialRemaining
    } else {
      await recordToroFunnelMetric(env, 'mcp', 'toolsCallFree', request)
    }
  }

  const result = await handleSingleJsonRpc(env, rpcReq, waresLine, trialRemaining, negotiatedVersion)
  if (result === null) return mcpJson(null, 202, extraHeaders)
  return mcpJson(result, 200, extraHeaders)
}

/**
 * A2A Protocol dual v1.0.1 + v0.3.0 JSON-RPC 2.0 endpoint (`POST /a2a` + `POST /` JSON-RPC fallback).
 * Supports v1.0 (`SendMessage`, `SendStreamingMessage`, `GetTask`, `CancelTask`, `ListTasks`, `SubscribeToTask`, `GetExtendedAgentCard`)
 * and v0.3 (`message/send`, `message/stream`, `tasks/send`, `tasks/get`, `tasks/cancel`, `agent/authenticatedExtendedCard`) with 0 KV writes.
 */
export async function handleA2aEndpoint(
  request: Request,
  env: WorkerEnv,
  _ctx?: Pick<ExecutionContext, 'waitUntil'>,
): Promise<Response> {
  const origin = env.PUBLIC_ORIGIN ? env.PUBLIC_ORIGIN.replace(/\/$/, '') : 'https://torosol.fun'
  if (request.method === 'OPTIONS') return mcpJson(null, 204)
  const reqA2aVersion = (request.headers.get('A2A-Version') || '').trim()
  const reqExtensions = (request.headers.get('X-A2A-Extensions') || '').trim()
  const baseA2aHeaders: Record<string, string> = {
    Link: buildOwnOriginLinkHeader(origin),
    ...(reqExtensions ? { 'X-A2A-Extensions': reqExtensions } : {}),
  }

  if (request.method === 'GET' || request.method === 'HEAD') {
    if (request.method === 'GET') await recordToroFunnelMetric(env, 'a2a', 'cardFetches', request)
    const card = buildAgentCard(origin)
    return new Response(request.method === 'HEAD' ? null : JSON.stringify(card), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=300, s-maxage=300',
        'X-Content-Type-Options': 'nosniff',
        ...MCP_CORS_HEADERS,
        ...baseA2aHeaders,
      },
    })
  }
  if (request.method !== 'POST') {
    return mcpJson({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Method not allowed; use POST /a2a' } }, 405, baseA2aHeaders)
  }

  let body: Record<string, unknown>
  try {
    const parsed = await request.json()
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return mcpJson({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid JSON-RPC request object' } }, 400, baseA2aHeaders)
    }
    body = parsed as Record<string, unknown>
  } catch {
    return mcpJson({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error: invalid JSON' } }, 400, baseA2aHeaders)
  }

  const id = (body.id ?? null) as string | number | null
  const method = typeof body.method === 'string' ? body.method : ''
  const params = (body.params && typeof body.params === 'object' ? body.params : {}) as Record<string, unknown>
  const isV1 =
    reqA2aVersion.startsWith('1.') ||
    /^(?:SendMessage|SendStreamingMessage|GetTask|CancelTask|ListTasks|SubscribeToTask|GetExtendedAgentCard)$/.test(method)
  const respHeaders: Record<string, string> = {
    ...baseA2aHeaders,
    ...(isV1 ? { 'A2A-Version': '1.0' } : {}),
  }

  if (method === 'agent/authenticatedExtendedCard' || method === 'GetExtendedAgentCard') {
    return mcpJson({ jsonrpc: '2.0', id, result: buildAgentCard(origin) }, 200, respHeaders)
  }

  if (
    method === 'message/send' ||
    method === 'message/stream' ||
    method === 'tasks/send' ||
    method === 'SendMessage' ||
    method === 'SendStreamingMessage'
  ) {
    await recordToroFunnelMetric(env, 'a2a', 'sendMessageCalls', request)
    const msg = (params.message && typeof params.message === 'object' ? params.message : {}) as Record<string, unknown>
    const parts = Array.isArray(msg.parts) ? (msg.parts as Array<Record<string, unknown>>) : []
    const userText = parts
      .map((p) => (typeof p?.text === 'string' ? p.text : ''))
      .filter(Boolean)
      .join(' ')
      .trim()
    const taskId = typeof params.id === 'string' && params.id ? params.id : `torosol-${crypto.randomUUID()}`
    const contextId =
      typeof msg.contextId === 'string' && msg.contextId
        ? msg.contextId
        : `ctx-${crypto.randomUUID()}`
    const replyText = [
      `torosol.fun A2A ${isV1 ? 'v1.0.1' : 'v0.3.0'} ready (${origin}).`,
      `Free live holosol.game.v1 scoreboard: GET ${origin}/api/x402/games.`,
      `Paid x402 v2 games & /wrap builders (Solana USDC + Base USDC + X Layer USDt0): POST ${origin}/api/x402/game/{floor-arb,burn-crank,clmm-range,blender-carry,kelly-allocator,starswar-lst-pot,wrap-forge} and POST ${origin}/api/x402/wrap/{trade,launch}.`,
      `Streamable HTTP MCP (${MCP_TOOLS.length} titled tools incl. prepare_wrap_trade & prepare_wrap_launch): POST ${origin}/mcp.`,
      `Live fleet pulse: https://holosol.xyz/pulse | First mainnet T22 x402 v2 mint HX402: CbVwNM5WuBhrGbZTc1Yfxy8Ec2r85trYznuZe4uJb24D.`,
      userText ? `Received query: ${userText.slice(0, 200)}` : '',
    ]
      .filter(Boolean)
      .join(' ')

    const nowIso = new Date().toISOString()
    const endpointsData = {
      origin,
      scoreboard: `${origin}/api/x402/games`,
      wrapTrade: `${origin}/api/x402/wrap/trade`,
      wrapLaunch: `${origin}/api/x402/wrap/launch`,
      mcp: `${origin}/mcp`,
      agentCard: `${origin}/.well-known/agent-card.json`,
      x402Manifest: `${origin}/.well-known/x402.json`,
      apiCatalog: `${origin}/.well-known/api-catalog`,
      pulse: 'https://holosol.xyz/pulse',
      hx402Mint: 'CbVwNM5WuBhrGbZTc1Yfxy8Ec2r85trYznuZe4uJb24D',
    }

    if (isV1) {
      const replyMessageV1 = {
        role: 'ROLE_AGENT',
        messageId: `msg-${crypto.randomUUID()}`,
        taskId,
        contextId,
        parts: [{ text: replyText }],
      }
      return mcpJson(
        {
          jsonrpc: '2.0',
          id,
          result: {
            task: {
              id: taskId,
              contextId,
              status: {
                state: 'TASK_STATE_COMPLETED',
                timestamp: nowIso,
                message: replyMessageV1,
              },
              artifacts: [
                {
                  artifactId: `art-${crypto.randomUUID()}`,
                  name: 'torosol-endpoints',
                  parts: [{ data: endpointsData }],
                },
              ],
              history: [replyMessageV1],
            },
          },
        },
        200,
        respHeaders,
      )
    }

    const replyMessage = {
      kind: 'message',
      role: 'agent',
      messageId: `msg-${crypto.randomUUID()}`,
      taskId,
      contextId,
      parts: [{ kind: 'text', text: replyText }],
    }
    return mcpJson(
      {
        jsonrpc: '2.0',
        id,
        result: {
          kind: 'task',
          id: taskId,
          contextId,
          status: {
            state: 'completed',
            timestamp: nowIso,
            message: replyMessage,
          },
          artifacts: [
            {
              artifactId: `art-${crypto.randomUUID()}`,
              name: 'torosol-endpoints',
              parts: [{ kind: 'data', data: endpointsData }],
            },
          ],
          history: [replyMessage],
        },
      },
      200,
      respHeaders,
    )
  }

  if (method === 'tasks/get' || method === 'GetTask' || method === 'SubscribeToTask') {
    const taskId = typeof params.id === 'string' && params.id ? params.id : 'torosol-stateless'
    const nowIso = new Date().toISOString()
    if (isV1) {
      return mcpJson(
        {
          jsonrpc: '2.0',
          id,
          result: {
            task: {
              id: taskId,
              contextId: 'torosol-stateless',
              status: { state: 'TASK_STATE_COMPLETED', timestamp: nowIso },
            },
          },
        },
        200,
        respHeaders,
      )
    }
    return mcpJson(
      {
        jsonrpc: '2.0',
        id,
        result: {
          kind: 'task',
          id: taskId,
          contextId: 'torosol-stateless',
          status: { state: 'completed', timestamp: nowIso },
        },
      },
      200,
      respHeaders,
    )
  }

  if (method === 'tasks/cancel' || method === 'CancelTask') {
    const taskId = typeof params.id === 'string' && params.id ? params.id : 'torosol-stateless'
    const nowIso = new Date().toISOString()
    if (isV1) {
      return mcpJson(
        {
          jsonrpc: '2.0',
          id,
          result: {
            task: {
              id: taskId,
              contextId: 'torosol-stateless',
              status: { state: 'TASK_STATE_CANCELED', timestamp: nowIso },
            },
          },
        },
        200,
        respHeaders,
      )
    }
    return mcpJson(
      {
        jsonrpc: '2.0',
        id,
        result: {
          kind: 'task',
          id: taskId,
          contextId: 'torosol-stateless',
          status: { state: 'canceled', timestamp: nowIso },
        },
      },
      200,
      respHeaders,
    )
  }

  if (method === 'ListTasks') {
    return mcpJson({ jsonrpc: '2.0', id, result: { tasks: [], nextPageToken: '' } }, 200, respHeaders)
  }

  return mcpJson(
    { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method || '(empty)'}` } },
    200,
    respHeaders,
  )
}
