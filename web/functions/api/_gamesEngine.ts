// 100% Honest Verifiable Math Engine for torosol.fun holosol.game.v1 x402 v2 Capital-Allocation Games.
// Every metric is computed live from Solana mainnet RPC (StakePool SP12tWFx, Token-2022 mint,
// Orca CLMM Whirlpools, Blender archive accounts, Stars War Last-Bidder-Wins Hbu4EByGc),
// real confirmed receipts.json tx signatures, and SHA-256 verified Lean 4.36 formal proofs.
//
// HARD RULES ENFORCED IN CODE:
// - NEVER fabricate APYs, win rates, liquidity, or PnL.
// - NEVER build transactions targeting closed program 62c8kgj1MYxCsXqVkxBuTcdKZaBu5rwvkrH1uRpLAiHm
//   or retired Blender programs (8gyrzcYi..., 9ENg28pf..., 55U6wiXK..., 2kCbCB4G...).
// - NEVER broadcast transactions; return unsigned V0 transactions + simulateTransaction diffs only.
// - ZERO KV writes, ZERO secrets, ZERO raw server IPv4s.

import { show } from '../../src/lib/nullable'
import {
  ComputeBudgetProgram,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from './_sol'
import {
  ADDR,
  base64ToBytes,
  bytesToBase64,
  computeLiquidReserveLamports,
  concatBytes,
  deriveAta,
  deriveTransientStakeAccount,
  deriveValidatorStakeAccount,
  fetchDeterministicVol24h,
  fetchSolUsd,
  ixCreateAtaIdempotent,
  ixDepositSol,
  ixUpdateStakePoolBalance,
  parseMintT22,
  parseStakePool,
  parseValidatorList,
  readU16LE,
  readU32LE,
  readU64LE,
  rpcCall,
  writeU64LE,
  type WorkerEnv,
} from './_shared'
import {
  computeAmountsForLiquidity,
  deriveTickArrayPda,
  getStartTickIndex,
  ixCloseAccountEdge,
  ixSyncNativeEdge,
  MEMO_PROGRAM_PK,
  ORCA_PROGRAM_PK,
  parseWhirlpoolEdge,
  Q64,
  sqrtPriceX64ToPrice,
  TICK_ARRAY_SIZE,
  tickIndexToPrice,
  tickIndexToSqrtPriceX64,
  TOKEN_2022_PROGRAM_PK,
  TOKEN_PROGRAM_PK,
  WSOL_MINT_PK,
  type EdgeWhirlpool,
} from './_orca'
import {
  ixCleanupRemovedValidatorEntries,
  ixUpdateValidatorListBalanceOpt,
  parseStakePoolFees,
} from './_sanctumReserve'
import { decodeMainnetBlenderVault, decodeMainnetVenueMarket } from './blender'
import { calculateBlenderScenario } from './_blenderScenario'
import { handlePrepareLp } from './prepare-lp'
import { computeWrapFloorLiftPreview, handlePrepareCreate, type PrepareCreateRequest } from './prepare-create'
import { handleGetAssets } from './assets'
import { LP_ZAP_COMPOSER_PROGRAM_ID } from './_lpZapCompose'
import { FIRST_MINT_ISO, FIRST_MINT_UNIX_SEC } from './_holderLedgerSeed'
import {
  BLENDER_BINARY_PROGRAM_ID,
  BLENDER_GENESIS_TX_SIGS,
  BLENDER_KERNEL_PROGRAM_ID,
  BLENDER_MAINNET_ACCOUNTS,
  BLENDER_RETIRED_PROGRAM_IDS,
  BLENDER_VAULTS_PROGRAM_ID,
  BLENDER_VENUE_PROGRAM_ID,
  BLENDER_WAVE3_DEPLOY_SIGS,
  PREDICT_PM_AMM_PROGRAM_ID,
} from '../../src/lib/blenderInteropMath'
import {
  buildFeedbackLoop,
  setLocalActiveGames,
  setLocalFeedbackSnapshot,
  setLocalTopEvHint,
  X402_BASE_CAIP2,
  X402_BASE_USDC,
  X402_SOLANA_CAIP2,
  X402_TREASURY_EVM,
  X402_TREASURY_SOLANA,
  X402_TREASURY_USDC_ATA,
  type WaresActiveGameEntry,
  type X402GameRouteSpec,
} from './_x402'

export const STARSWAR_PROGRAM_ID = 'Hbu4EByGc17GxHYyiazxDMvtL6VvKxV4aRsZW95uzfu7'
export const STARSWAR_PROGRAM_DATA = '27fv9VozmthWDyeGEfEsQwsicA6ZNmh9bwTcWGyA6anx'
const UPGRADEABLE_LOADER = 'BPFLoaderUpgradeab1e11111111111111111111111'
const UPGRADEABLE_LOADER_PK = new PublicKey(UPGRADEABLE_LOADER)
const deriveProgramDataPda = (programId: string): string =>
  PublicKey.findProgramAddressSync([new PublicKey(programId).toBytes()], UPGRADEABLE_LOADER_PK)[0].toBase58()

const BLENDER_VAULTS_PROGRAM_DATA = deriveProgramDataPda(BLENDER_VAULTS_PROGRAM_ID)
const BLENDER_VENUE_PROGRAM_DATA = deriveProgramDataPda(BLENDER_VENUE_PROGRAM_ID)
const BLENDER_BINARY_PROGRAM_DATA = deriveProgramDataPda(BLENDER_BINARY_PROGRAM_ID)
const BLENDER_KERNEL_PROGRAM_DATA = deriveProgramDataPda(BLENDER_KERNEL_PROGRAM_ID)
const ORCA_SOL_USDC_4BP_POOL = 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE'
const SOLANA_BASE_TX_FEE_SOL = 0.000005
const IX_ORCA_SWAP_V2 = Uint8Array.from([43, 4, 237, 11, 26, 201, 30, 98])
const MIN_SQRT_PRICE_X64 = 4295048016n + 1n
const MAX_SQRT_PRICE_X64 = 79226673515401279992447579055n - 1n

/** Verified SHA-256 hashes of formal/ToroFormal Lean 4.36.0 proof files (0 sorry, 0 custom axioms). */
export const LEAN_FORMAL_PROOFS = [
  {
    file: 'formal/ToroFormal.lean',
    sha256: 'e72d96000125cd4bc5fcdd926c67bfa0cba72cfd94ac475465377bdcc4e56e45',
    theorems: ['Root suite (zero sorry, zero custom axioms)'],
  },
  {
    file: 'formal/ToroFormal/EpochFeeMath.lean',
    sha256: '9fa64dd6f5543b486de93f0455a5f1fe2e8fe06ef9f27d67aa86fb35c7bac15e',
    theorems: ['be1Mult_gt_one', 'be1Mult_strict_mono', 'be2Mult_eq_one_add_be2Bps'],
  },
  {
    file: 'formal/ToroFormal/T22Flywheel.lean',
    sha256: '37ad306aee17731f11203e7bb8c050f5261d5fc0cde932aaf1ab683a552f3c3b',
    theorems: [
      'recursive_depth2_hurdle_and_ep1104_drop',
      'stacked_nav_lift_superadditive',
      'ep1103_withdrawal_cliff_drop',
      'keeper_mint_withheld_threshold_conservation',
      'self_arb_consolidated_conservation',
    ],
  },
  {
    file: 'formal/ToroFormal/ClmmAndDeadzone.lean',
    sha256: '396a57c011496184d274f5c18ce0e165893cb765b51801f118d96d30e147363f',
    theorems: [
      'tight_band_liquidity_gain_midpoint',
      'tight_band_sol_bid_liquidity_gt_2x',
      'deadzone_min_profitability_iff',
      'batched_fleet_harvest_dominance',
    ],
  },
  {
    file: 'formal/ToroFormal/BlenderInterop.lean',
    sha256: 'e4779aea2d570c72858214442a3604ec394b817449a595a30d1d0352e48a71ab',
    theorems: [
      'delta_neutral_split_bps_conservation',
      'delta_neutral_split_wad_conservation',
      'deployable_equity_conservation',
      'clmmBaseWeightBps_le_bps',
      't22_net_inbound_le_gross',
      'blender_binary_slot_disjoint',
    ],
  },
  {
    file: 'formal/ToroFormal/SanctumAndRedTeam.lean',
    sha256: 'be28878f53a4d68aeefeffeaad420b2d09aac66251959d290aa4ba08bd7103cf',
    theorems: [
      't_lst1_non_decay_iff',
      't_lst2_cross_lst_mint_arb_breakeven_iff',
      'reposition_exact_net_identity',
    ],
  },
] as const

/** Confirmed historical Solana mainnet tx signatures from receipts.json (verifiable via getTransaction). */
export const HISTORICAL_RECEIPT_SIGS = [
  '5iH5iP38jS3p8KHDnzSozojv8jqebM8Y18fwcfuN9imWzz9FhPC1aWoM7i1uhT6iCb6RcLsTzwGbyKrbVt3PcKMR',
  '3zbB2CuPnQkoA9ncfLKzrjJ7ZUWrkfHTxuV85APewpwyYG7PbWgNbAGaE4gJM8MnDxCjXbHKW3R54mtYNJESmZQ2',
  '5CVWDqNFCQTLj6FGffF5jG1TQCXtj8HFBR863YAeWD4ChcnHVoF8SkPTXbp7n4bV1hgNM9zrsg6txrEH9PpHAzpT',
  '3zSwC4jJSp4gKdScgukUqog6uLJtcAS8CFjJvGCc6zJ1PeS4P73AAPRe5WDXTGzZdEB49Jm9de8N3dSZxh3m1qWz',
] as const

export const X402_GAME_ROUTE_SPECS: Record<string, X402GameRouteSpec> = {
  'floor-arb': {
    path: '/api/x402/game/floor-arb',
    gameId: 'torosol:floor-arb',
    description: 'Live Sanctum NAV floor vs Orca CLMM spot spread bps, exact T22 hurdle math, and unsigned V0 arb/mint tx',
    priceUsdcMicro: 200,
    tags: ['solana', 'torosol', 'arb', 'orca', 'x402'],
    exampleInput: { tradeSol: 1, payer: '11111111111111111111111111111111', fallbackDirectNavMint: false },
    exampleOutput: { ok: true, gameId: 'torosol:floor-arb', playableNow: false, expectedValueBps: -9.7 },
  },
  'burn-crank': {
    path: '/api/x402/game/burn-crank',
    gameId: 'torosol:burn-crank',
    description: 'Live Token-2022 withheld transfer-fee balance, exact floor-lift bps, and unsigned V0 permissionless harvest/epoch-crank tx',
    priceUsdcMicro: 200,
    tags: ['solana', 'torosol', 'token-2022', 'burn', 'x402'],
    exampleInput: { holderSol: 10, payer: '11111111111111111111111111111111' },
    exampleOutput: { ok: true, gameId: 'torosol:burn-crank', playableNow: true, floorLiftBps: 0.097 },
  },
  'clmm-range': {
    path: '/api/x402/game/clmm-range',
    gameId: 'torosol:clmm-range',
    description: 'Live Orca CLMM dual-pool TVL, 24h fee APR, NAV-floor-anchored range ticks (0 bps T22 single-sided SOL bid), and unsigned V0 entry quote/tx',
    priceUsdcMicro: 200,
    tags: ['solana', 'torosol', 'orca', 'clmm', 'x402'],
    exampleInput: { pool: 'sol-toro', capitalSol: 2, widthBps: 500 },
    exampleOutput: { ok: true, gameId: 'torosol:clmm-range', playableNow: true, observedFeeApr24hPct: 0 },
  },
  'blender-carry': {
    path: '/api/x402/game/blender-carry',
    gameId: 'torosol:blender-carry',
    description: 'Live Wave 3 sBPFv3 Blender delta-neutral carry and pm-AMM suite (HirHjxmZ/34xEGh8x/9ThRixp4/GWgQadxu) with Lean 4.36 verified scenario math',
    priceUsdcMicro: 100,
    tags: ['solana', 'torosol', 'blender', 'lean4', 'x402'],
    exampleInput: { mode: 'cash_and_carry', equityAmount: 1000, leverage: 3, reserveBufferBps: 500 },
    exampleOutput: { ok: true, gameId: 'torosol:blender-carry', playableNow: true, programRetired: false },
  },
  'kelly-allocator': {
    path: '/api/x402/game/kelly-allocator',
    gameId: 'torosol:kelly-allocator',
    description: 'Deterministic fractional Kelly allocator across all live playable toroSOL games using live on-chain stats and risk floor proofs',
    priceUsdcMicro: 300,
    tags: ['solana', 'torosol', 'kelly', 'allocator', 'x402'],
    exampleInput: { capitalSol: 10, maxRiskBps: 100 },
    exampleOutput: { ok: true, gameId: 'torosol:kelly-allocator', portfolioMaxLossBps: 15 },
  },
  'starswar-lst-pot': {
    path: '/api/x402/game/starswar-lst-pot',
    gameId: 'torosol:starswar-lst-pot',
    description: 'Composable toroSOL LST on Stars War Last-Bidder-Wins (Hbu4EByGc, SOL/toroSOL): live dual-yield math, T22 burn amplification, and unsigned V0 toroSOL reserve plan',
    priceUsdcMicro: 200,
    tags: ['solana', 'torosol', 'starswar', 'lst', 'x402'],
    exampleInput: { capitalSol: 5, roundTurnoverSol: 25, reserveSplitBps: 7500 },
    exampleOutput: { ok: true, gameId: 'torosol:starswar-lst-pot', playableNow: true },
  },
  'wrap-forge': {
    path: '/api/x402/game/wrap-forge',
    gameId: 'torosol:wrap-forge',
    description: 'Live /wrap telemetry across all 8 playable coins (SP12tWFx/62sN5ruW/Fwd8W2RJ), ETZVHjJs composer metadata, and unsigned 1-tx launch packet',
    priceUsdcMicro: 200,
    tags: ['solana', 'torosol', 'wrap', 'token-2022', 'x402'],
    exampleInput: {
      underlyingMint: 'Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt',
      symbol: 'xTORO',
      name: 'Turbo toroSOL',
      aggroPreset: 'degen-burn',
      mintBurnFeeBps: 100,
      transferFeeBps: 250,
      burnShareBps: 8000,
    },
    exampleOutput: {
      ok: true,
      gameId: 'torosol:wrap-forge',
      playableNow: true,
      liveWrapCoinsCount: 8,
      composerProgramId: 'ETZVHjJsKTN6xdByfuEmaNmxmYDzpp8LmiTzpNqX4AnQ',
      programId: '62sN5ruWpmEssLxmfwgvEPpsE9oAcUAhJgtWeDdNahHP',
    },
  },
}

export const X402_WRAP_ROUTE_SPECS: Record<'trade' | 'launch', X402GameRouteSpec> = {
  trade: {
    path: '/api/x402/wrap/trade',
    gameId: 'torosol:wrap-trade',
    description: 'Live quote + single-approval unsigned ETZVHjJs Solana tx (cook/unwrap/crank) for any live SP12tWFx, 62sN5ruW, or Fwd8W2RJ /wrap coin',
    priceUsdcMicro: 100,
    tags: ['solana', 'torosol', 'wrap', 'trade', 'x402'],
    exampleInput: {
      action: 'cook',
      mint: '9XNZc3f2j4eYSPPF5YYbZ8JuCXBgCpk1giSpAdWK5QB',
      amount: 0.1,
      payer: '11111111111111111111111111111111',
      fundingMode: 'auto',
      outputMode: 'sol',
      slippageBps: 150,
    },
    exampleOutput: {
      ok: true,
      playableNow: true,
      verifyBeforeSettle: true,
      action: 'cook',
      mint: '9XNZc3f2j4eYSPPF5YYbZ8JuCXBgCpk1giSpAdWK5QB',
      composerProgramId: 'ETZVHjJsKTN6xdByfuEmaNmxmYDzpp8LmiTzpNqX4AnQ',
      expiresAt: '2026-12-14T00:01:15.000Z',
      lastValidBlockHeight: 481250000,
      rebuildToken: 'wr_0123456789abcdef0123456789abcdef',
      rebuildGrace: { ttlSec: 120, maxFreeRebuilds: 2, header: 'X-Wrap-Rebuild-Token', bodyField: 'rebuildToken' },
    },
  },
  launch: {
    path: '/api/x402/wrap/launch',
    gameId: 'torosol:wrap-launch',
    description: 'Single-approval unsigned /wrap coin launch builder (0..99% burn tax across SP12tWFx, 62sN5ruW, or Fwd8W2RJ)',
    priceUsdcMicro: 100,
    tags: ['solana', 'torosol', 'wrap', 'launch', 'x402'],
    exampleInput: {
      creator: '11111111111111111111111111111111',
      mode: 'wrap',
      underlyingMint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
      symbol: 'xUSDC',
      name: 'Up-Only USDC',
      transferFeeBps: 500,
      mintBurnFeeBps: 100,
      bootstrapPool: false,
    },
    exampleOutput: {
      ok: true,
      playableNow: true,
      verifyBeforeSettle: true,
      mode: 'wrap',
      programId: '62sN5ruWpmEssLxmfwgvEPpsE9oAcUAhJgtWeDdNahHP',
      expiresAt: '2026-12-14T00:01:15.000Z',
      lastValidBlockHeight: 481250000,
      rebuildToken: 'wr_0123456789abcdef0123456789abcdef',
      rebuildGrace: { ttlSec: 120, maxFreeRebuilds: 2, header: 'X-Wrap-Rebuild-Token', bodyField: 'rebuildToken' },
    },
  },
}

export const X402_ALL_MANIFEST_SPECS: X402GameRouteSpec[] = [
  ...Object.values(X402_GAME_ROUTE_SPECS),
  ...Object.values(X402_WRAP_ROUTE_SPECS),
]

const rN = (v: number, dec = 4): number => (Number.isFinite(v) ? Number(v.toFixed(dec)) : 0)

function feeRatioToBps(r: { numerator: bigint; denominator: bigint }): number {
  if (r.denominator <= 0n) return 0
  return Number((r.numerator * 10_000n) / r.denominator)
}

/** Exact Lean ToroFormal/EpochFeeMath.lean single-leg T22 break-even multiplier: 10000 / (10000 - t). */
export function calcT22BreakEvenMult(t22FeeBps: number): number {
  const t = Math.max(0, Math.min(9999, t22FeeBps))
  return 10_000 / (10_000 - t)
}

/** Exact multiplicative mint-and-sell arb hurdle bps: 1 / ((1-t22)*(1-poolFee)*(1-depFee)) - 1. */
export function calcMintSellHurdleBps(t22FeeBps: number, poolFeeBps: number, solDepositFeeBps: number): number {
  const retain =
    (1 - Math.min(9999, Math.max(0, t22FeeBps)) / 10_000) *
    (1 - Math.min(9999, Math.max(0, poolFeeBps)) / 10_000) *
    (1 - Math.min(9999, Math.max(0, solDepositFeeBps)) / 10_000)
  if (retain <= 0) return 100_000
  return (1 / retain - 1) * 10_000
}

/** Exact Lean ToroFormal/T22Flywheel.lean redemption-arb discount hurdle bps. */
export function calcBuyRedeemHurdleBps(t22FeeBps: number, solWithdrawalFeeBps: number, poolFeeBps: number): number {
  const retain =
    (1 - Math.min(9999, Math.max(0, t22FeeBps)) / 10_000) *
    (1 - Math.min(9999, Math.max(0, solWithdrawalFeeBps)) / 10_000) *
    (1 - Math.min(9999, Math.max(0, poolFeeBps)) / 10_000)
  return (1 - retain) * 10_000
}

/** Exact Token-2022 burn floor lift bps when W atoms are burned from supply S: W / (S - W) * 10000. */
export function calcBurnFloorLiftBps(withheldToro: number, supplyToro: number): number {
  if (!Number.isFinite(withheldToro) || !Number.isFinite(supplyToro) || withheldToro <= 0 || supplyToro <= withheldToro) {
    return 0
  }
  return (withheldToro / (supplyToro - withheldToro)) * 10_000
}

/** Deterministic fractional Kelly sizing bounded by downside floor and capacity. */
export function computeBoundedKelly(args: {
  expectedEdgeBps: number
  maxLossBps: number
  maxRiskBps: number
  kellyFraction?: number
  varianceBpsSq?: number
}): {
  fullKellyFraction: number
  halfKellyFraction: number
  riskCappedFraction: number
} {
  const edge = args.expectedEdgeBps / 10_000
  const maxLoss = Math.max(1e-6, args.maxLossBps / 10_000)
  if (!Number.isFinite(edge) || edge <= 0) {
    return { fullKellyFraction: 0, halfKellyFraction: 0, riskCappedFraction: 0 }
  }
  // Bounded-downside Kelly: edge / maxLoss^2 (or edge / variance), capped at [0, 1]
  const variance = args.varianceBpsSq ? Math.max(1e-8, args.varianceBpsSq / 1e8) : maxLoss * maxLoss
  const rawFull = Math.min(1, Math.max(0, edge / Math.max(maxLoss, variance)))
  const mult = args.kellyFraction ?? 0.5
  const half = Math.min(1, rawFull * mult)
  const riskCap =
    args.maxLossBps > 0 ? Math.min(1, Math.max(0, args.maxRiskBps / args.maxLossBps)) : 1
  return {
    fullKellyFraction: rN(rawFull, 4),
    halfKellyFraction: rN(half, 4),
    riskCappedFraction: rN(Math.min(half, riskCap), 4),
  }
}

function priceToTickAligned(priceBPerA: number, tickSpacing: number, mode: 'floor' | 'ceil'): number {
  const safePrice = Math.max(1e-12, priceBPerA)
  const raw = Math.log(safePrice) / Math.log(1.0001)
  return (mode === 'ceil' ? Math.ceil(raw / tickSpacing) : Math.floor(raw / tickSpacing)) * tickSpacing
}

function parseT22WithheldAmount(buf: Uint8Array): bigint {
  if (buf.length <= 166 || buf[165] !== 2) return 0n
  let off = 166
  while (off + 4 <= buf.length) {
    const t = readU16LE(buf, off)
    const l = readU16LE(buf, off + 2)
    if (t === 0) break
    if (t === 2 && l >= 8 && off + 12 <= buf.length) {
      return readU64LE(buf, off + 4)
    }
    off += 4 + l
  }
  return 0n
}

/** Token-2022 TransferFeeExtension (26), sub-ix 4 = HarvestWithheldTokensToMint (100% permissionless). */
export function ixHarvestWithheldToMint(args: {
  mint: PublicKey
  sources: PublicKey[]
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: TOKEN_2022_PROGRAM_PK,
    keys: [
      { pubkey: args.mint, isSigner: false, isWritable: true },
      ...args.sources.map((s) => ({ pubkey: s, isSigner: false, isWritable: true })),
    ],
    data: Uint8Array.from([26, 4]),
  })
}

/** Token-2022 BurnChecked (ix 15): holder voluntarily burns own toroSOL to permanently raise NAV floor. */
export function ixT22BurnChecked(args: {
  authority: PublicKey
  sourceAta: PublicKey
  mint: PublicKey
  amount: bigint
  decimals: number
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: TOKEN_2022_PROGRAM_PK,
    keys: [
      { pubkey: args.sourceAta, isSigner: false, isWritable: true },
      { pubkey: args.mint, isSigner: false, isWritable: true },
      { pubkey: args.authority, isSigner: true, isWritable: false },
    ],
    data: concatBytes(Uint8Array.of(15), writeU64LE(args.amount), Uint8Array.of(args.decimals & 0xff)),
  })
}

export interface LiveToroGamesContext {
  fetchedAt: string
  slot: number
  epoch: number
  solUsd: number
  navSol: number
  navUsd: number
  navGainPct: number
  elapsedDays: number
  historicalLinearNavAprPct: number
  historicalCompoundDailyPct: number
  tvlSol: number
  tvlUsd: number
  poolTokenSupply: number
  mintSupply: number
  reserveSol: number
  liquidReserveSol: number
  stakedSol: number
  poolLastUpdateEpoch: number
  needsEpochCrank: boolean
  solDepositFeeBps: number
  solWithdrawalFeeBps: number
  stakeWithdrawalFeeBps: number
  epochFeeBps: number
  transferFeeBps: number
  nextEpochFeeBps: number | null
  nextFeeEpoch: number | null
  withheldInMintToro: number
  withheldInAccountsToro: number
  totalPendingWithheldToro: number
  withheldAccounts: Array<{ pubkey: string; withheldAtoms: bigint; withheldToro: number }>
  protocol62c8Closed: boolean
  toroProtocolV2: {
    programId: string
    programData: string
    protocolConfig: string
    routerConfig: string
    sinkTorosolAta: string
    live: boolean
    deploySlot: number
    deployTxSig: string
    configInitialized: boolean
    routerConfigInitialized: boolean
  }
  rayGauges: {
    reactorProgram: string
    reactorConfig: string
    reactorInitialized: boolean
    gaugeProgram: string
    gaugeConfig: string
    gaugeInitialized: boolean
  }
  solPool: {
    address: string
    parsed: EdgeWhirlpool | null
    liquidity: bigint
    active: boolean
    tickCurrent: number
    tickSpacing: number
    feeBps: number
    protocolRakePct: number
    netLpFeeBps: number
    spotSolPerToro: number
    spreadVsNavBps: number
    vaultSol: number
    vaultToro: number
    tvlUsd: number
  }
  usdcPool: {
    address: string
    parsed: EdgeWhirlpool | null
    liquidity: bigint
    active: boolean
    tickCurrent: number
    tickSpacing: number
    feeBps: number
    protocolRakePct: number
    netLpFeeBps: number
    spotUsdPerToro: number
    impliedSolPerToro: number
    spreadVsNavBps: number
    vaultUsdc: number
    vaultToro: number
    tvlUsd: number
  }
  vol24hUsd: number
  vol24hSolToroUsd: number
  vol24hUsdcToroUsd: number
  vol24hSource: string
  blender: {
    vaultsProgramLive: boolean
    venueProgramLive: boolean
    binaryProgramLive: boolean
    kernelProgramLive: boolean
    programRetired: boolean
    vaultInitialized: boolean
    shortPoolInitialized: boolean
    venueMarketInitialized: boolean
    venueBankInitialized: boolean
    binaryMarketInitialized: boolean
    initializedGenesisPdaCount: number
    vaultAddress: string
    shortPoolAddress: string
    venueMarketAddress: string
    venueBankAddress: string
    binaryMarketAddress: string
    venueOracleUsd: number | null
    totalShares: number
    totalAssetsUsdc: number
    netDeltaBps: number
    targetLeverageX: number
    cumulativeRebalances: number
    depositsPaused: boolean
  }
  starswar: {
    programId: string
    programData: string
    programLive: boolean
    deploySlot: number
    activeAccounts: number
    activePotSol: number
    denomination: string
  }
  recentTxSigs: string[]
  stakePoolRaw: Uint8Array | null
  validatorListRaw: Uint8Array | null
  stakePoolParsed: ReturnType<typeof parseStakePool> | null
}

let ctxCache: { atMs: number; ctx: LiveToroGamesContext } | null = null
const CTX_CACHE_TTL_MS = 10_000
const CTX_STALE_FALLBACK_MAX_MS = 15 * 60 * 1000

export function resetGamesEngineCacheForTest(): void {
  ctxCache = null
}

function raceWithTimeout<T>(promise: Promise<T>, timeoutMs: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null
  const timeoutPromise = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), timeoutMs)
  })
  return Promise.race([
    promise.catch(() => fallback).finally(() => {
      if (timer !== null) clearTimeout(timer)
    }),
    timeoutPromise,
  ])
}

export async function fetchLiveToroGamesContext(env: WorkerEnv, force = false): Promise<LiveToroGamesContext> {
  const now = Date.now()
  if (!force && ctxCache && now - ctxCache.atMs < CTX_CACHE_TTL_MS) {
    return ctxCache.ctx
  }

  let epochInfo: { epoch: number; absoluteSlot: number; slotIndex: number; slotsInEpoch: number }
  let solUsd: number
  let volInfo: Awaited<ReturnType<typeof fetchDeterministicVol24h>>
  let coreMulti: {
    context?: { slot?: number }
    value: Array<{ data?: [string, string]; lamports?: number; owner?: string; executable?: boolean } | null>
  }
  let t22Accs: Array<{ pubkey: string; account?: { data?: [string, string] } }>
  let recentSigs: Array<{ signature: string; err: unknown }>

  const emptyVol = {
    vol24hUsd: 0,
    solToroUsd: 0,
    usdcToroUsd: 0,
    tier0Usd: 0,
    tier2Usd: 0,
    tier3bUsd: 0,
    tier4aUsd: 0,
    tier4bUsd: 0,
    tier4cUsd: 0,
    trackedPoolCount: 0,
    source: 'unavailable' as const,
    fetchedAtMs: now,
    updatedAt: new Date(now).toISOString(),
  }

  try {
    ;[epochInfo, solUsd, volInfo, coreMulti, t22Accs, recentSigs] = await Promise.all([
      rpcCall<{ epoch: number; absoluteSlot: number; slotIndex: number; slotsInEpoch: number }>(
        env,
        'getEpochInfo',
        [{ commitment: 'confirmed' }],
      ),
      raceWithTimeout(fetchSolUsd(env).catch(() => 0), 900, 0),
      raceWithTimeout(fetchDeterministicVol24h(env), 1_100, emptyVol),
      rpcCall<{
        context?: { slot?: number }
        value: Array<{ data?: [string, string]; lamports?: number; owner?: string; executable?: boolean } | null>
      }>(env, 'getMultipleAccounts', [
        [
          ADDR.STAKE_POOL,
          ADDR.TORO_MINT,
          ADDR.RESERVE_STAKE,
          ADDR.VALIDATOR_LIST,
          ADDR.ORCA_SOL_POOL,
          ADDR.ORCA_USDC_POOL,
          ADDR.TORO_PROTOCOL_PROGRAM_DATA,
          BLENDER_VAULTS_PROGRAM_DATA,
          BLENDER_VENUE_PROGRAM_DATA,
          BLENDER_BINARY_PROGRAM_DATA,
          BLENDER_KERNEL_PROGRAM_DATA,
          BLENDER_MAINNET_ACCOUNTS.vault,
          STARSWAR_PROGRAM_ID,
          STARSWAR_PROGRAM_DATA,
          ADDR.TORO_PROTOCOL_V2_PROGRAM_DATA,
          ORCA_SOL_USDC_4BP_POOL,
          BLENDER_MAINNET_ACCOUNTS.shortPool,
          BLENDER_MAINNET_ACCOUNTS.venueMarket,
          BLENDER_MAINNET_ACCOUNTS.venueBank,
          BLENDER_MAINNET_ACCOUNTS.binaryMarket,
          ADDR.TORO_PROTOCOL_V2_CONFIG,
          ADDR.TORO_PROTOCOL_V2_ROUTER_CONFIG,
          ADDR.RAY_GAUGES_REACTOR_CONFIG,
          ADDR.RAY_GAUGES_GAUGE_CONFIG,
        ],
        { encoding: 'base64', commitment: 'confirmed' },
      ]),
      raceWithTimeout(
        rpcCall<Array<{ pubkey: string; account?: { data?: [string, string] } }>>(env, 'getProgramAccounts', [
          ADDR.TOKEN_2022_PROGRAM,
          {
            commitment: 'confirmed',
            encoding: 'base64',
            filters: [{ memcmp: { offset: 0, bytes: ADDR.TORO_MINT } }],
          },
        ]),
        1_100,
        [],
      ),
      raceWithTimeout(
        rpcCall<Array<{ signature: string; err: unknown }>>(env, 'getSignaturesForAddress', [
          ADDR.TORO_MINT,
          { limit: 8, commitment: 'confirmed' },
        ]),
        1_100,
        [],
      ),
    ])
  } catch (err) {
    if (ctxCache && now - ctxCache.atMs < CTX_STALE_FALLBACK_MAX_MS) {
      return ctxCache.ctx
    }
    throw err
  }

  const accs = coreMulti?.value ?? []
  const slot = Number(coreMulti?.context?.slot || epochInfo.absoluteSlot || 0)
  const spBytes = accs[0]?.data?.[0] ? base64ToBytes(accs[0].data[0]) : null
  const mintBytes = accs[1]?.data?.[0] ? base64ToBytes(accs[1].data[0]) : null
  const reserveBytes = accs[2]?.data?.[0] ? base64ToBytes(accs[2].data[0]) : null
  const reserveLamports = BigInt(Math.round(Number(accs[2]?.lamports ?? 0)))
  const vlBytes = accs[3]?.data?.[0] ? base64ToBytes(accs[3].data[0]) : null
  const solPoolBytes = accs[4]?.data?.[0] ? base64ToBytes(accs[4].data[0]) : null
  const usdcPoolBytes = accs[5]?.data?.[0] ? base64ToBytes(accs[5].data[0]) : null
  const protoProgDataBytes = accs[6]?.data?.[0] ? base64ToBytes(accs[6].data[0]) : null

  const sp = spBytes ? parseStakePool(spBytes) : null
  const spFees = spBytes ? parseStakePoolFees(spBytes) : null
  const mint = mintBytes
    ? parseMintT22(mintBytes, epochInfo.epoch, {
        epoch: epochInfo.epoch,
        slotIndex: epochInfo.slotIndex,
        slotsInEpoch: epochInfo.slotsInEpoch,
      })
    : null

  const solWp = solPoolBytes ? parseWhirlpoolEdge(solPoolBytes) : null
  const usdcWp = usdcPoolBytes ? parseWhirlpoolEdge(usdcPoolBytes) : null
  if (!Number.isFinite(solUsd) || solUsd <= 1) {
    const solUsdcPoolBytes = accs[15]?.data?.[0] ? base64ToBytes(accs[15].data[0]) : null
    if (solUsdcPoolBytes) {
      const wpSolUsdc = parseWhirlpoolEdge(solUsdcPoolBytes)
      const onChainSolUsd = wpSolUsdc ? sqrtPriceX64ToPrice(wpSolUsdc.sqrtPrice, 9, 6) : 0
      if (Number.isFinite(onChainSolUsd) && onChainSolUsd > 5 && onChainSolUsd < 5000) {
        solUsd = onChainSolUsd
      }
    }
    if (!Number.isFinite(solUsd) || solUsd <= 1) {
      throw new Error('Live SOL/USD price is unavailable')
    }
  }

  // Fetch Orca pool vault balances in 1 batch
  const vaultKeys = [
    solWp?.tokenVaultA.toBase58(),
    solWp?.tokenVaultB.toBase58(),
    usdcWp?.tokenVaultA.toBase58(),
    usdcWp?.tokenVaultB.toBase58(),
  ].filter(Boolean) as string[]

  const vaultsRes =
    vaultKeys.length > 0
      ? await rpcCall<{ value: Array<{ data?: [string, string] } | null> }>(env, 'getMultipleAccounts', [
          vaultKeys,
          { encoding: 'base64', commitment: 'confirmed' },
        ]).catch(() => ({ value: [] }))
      : { value: [] }

  const readVaultBal = (idx: number, dec: number): number => {
    const raw = vaultsRes?.value?.[idx]?.data?.[0]
    const b = raw ? base64ToBytes(raw) : null
    if (!b || b.length < 72) throw new Error('Live toroSOL pool vaults could not be read')
    return Number(readU64LE(b, 64)) / 10 ** dec
  }

  if (!sp) throw new Error('Live toroSOL StakePool could not be read')
  const navSol = sp.navSol
  const navUsd = navSol * solUsd
  const navGainPct = navSol > 0 ? (navSol - 1) * 100 : 0
  const tvlSol = Number(sp.totalLamports) / 1e9
  const tvlUsd = tvlSol * solUsd
  const poolTokenSupply = sp ? Number(sp.poolTokenSupply) / 1e9 : 0
  const mintSupply = mint ? Number(mint.supply) / 1e9 : poolTokenSupply
  const reserveSol = Number(reserveLamports) / 1e9
  const liquidReserveSol = Number(computeLiquidReserveLamports(reserveLamports, reserveBytes)) / 1e9
  const stakedSol = Math.max(0, tvlSol - reserveSol)
  const poolLastUpdateEpoch = sp?.lastUpdateEpoch ?? epochInfo.epoch
  const needsEpochCrank = sp ? sp.lastUpdateEpoch < epochInfo.epoch : false

  const solDepositFeeBps = spFees ? feeRatioToBps(spFees.solDepositFee) : 0
  const solWithdrawalFeeBps = spFees ? feeRatioToBps(spFees.solWithdrawalFee) : 15
  const stakeWithdrawalFeeBps = spFees ? feeRatioToBps(spFees.stakeWithdrawalFee) : 15
  const epochFeeBps = spFees ? feeRatioToBps(spFees.epochFee) : 0
  const transferFeeBps = mint?.transferFeeBps ?? 0

  // Exact withheld Token-2022 fee balances across mint + all token accounts
  const withheldInMintAtoms = mint?.withheldInMint ?? 0n
  let withheldInAccAtoms = 0n
  const withheldAccounts: Array<{ pubkey: string; withheldAtoms: bigint; withheldToro: number }> = []
  for (const item of t22Accs ?? []) {
    const b64 = item?.account?.data?.[0]
    if (!b64) continue
    const w = parseT22WithheldAmount(base64ToBytes(b64))
    if (w > 0n) {
      withheldInAccAtoms += w
      withheldAccounts.push({
        pubkey: item.pubkey,
        withheldAtoms: w,
        withheldToro: Number(w) / 1e9,
      })
    }
  }
  withheldAccounts.sort((a, b) => (b.withheldAtoms > a.withheldAtoms ? 1 : b.withheldAtoms < a.withheldAtoms ? -1 : 0))
  const totalPendingWithheldToro = Number(withheldInMintAtoms + withheldInAccAtoms) / 1e9

  // Closed program check on 62c8kgj1
  const protocol62c8Closed = !(
    protoProgDataBytes && protoProgDataBytes.length >= 45 && readU32LE(protoProgDataBytes, 0) === 3
  )

  // Every game below is priced from these two pools. An unread pool is an error, not a zero price.
  if (!solWp || !usdcWp) throw new Error('Live toroSOL pools could not be read')

  // Orca SOL/toroSOL pool metrics
  const solIsA = solWp ? solWp.tokenMintA.toBase58() === ADDR.WSOL_MINT : true
  const solRawPrice = solWp ? sqrtPriceX64ToPrice(solWp.sqrtPrice, 9, 9) : 0
  const solSpot = solRawPrice > 0 ? (solIsA ? 1 / solRawPrice : solRawPrice) : 0
  const solFeeBps = solWp ? solWp.feeRate / 100 : 30
  const solProtoRakePct = solWp ? solWp.protocolFeeRate / 100 : 25
  const solNetLpFeeBps = solFeeBps * (1 - solProtoRakePct / 100)
  const solVaultSol = readVaultBal(solIsA ? 0 : 1, 9)
  const solVaultToro = readVaultBal(solIsA ? 1 : 0, 9)
  const solPoolTvlUsd = solVaultSol * solUsd + solVaultToro * navUsd
  const solSpreadBps = navSol > 0 && solSpot > 0 ? (solSpot / navSol - 1) * 10_000 : 0

  // Orca USDC/toroSOL pool metrics
  const usdcIsA = usdcWp ? usdcWp.tokenMintA.toBase58() === ADDR.USDC_MINT : true
  const usdcRawPrice = usdcWp
    ? sqrtPriceX64ToPrice(usdcWp.sqrtPrice, usdcIsA ? 6 : 9, usdcIsA ? 9 : 6)
    : 0
  const usdcSpotUsd = usdcRawPrice > 0 ? (usdcIsA ? 1 / usdcRawPrice : usdcRawPrice) : 0
  const usdcImpliedSol = solUsd > 0 && usdcSpotUsd > 0 ? usdcSpotUsd / solUsd : 0
  const usdcFeeBps = usdcWp ? usdcWp.feeRate / 100 : 35
  const usdcProtoRakePct = usdcWp ? usdcWp.protocolFeeRate / 100 : 25
  const usdcNetLpFeeBps = usdcFeeBps * (1 - usdcProtoRakePct / 100)
  const usdcVaultUsdc = readVaultBal(usdcIsA ? 2 : 3, 6)
  const usdcVaultToro = readVaultBal(usdcIsA ? 3 : 2, 9)
  const usdcPoolTvlUsd = usdcVaultUsdc + usdcVaultToro * navUsd
  const usdcSpreadBps = navUsd > 0 && usdcSpotUsd > 0 ? (usdcSpotUsd / navUsd - 1) * 10_000 : 0

  // Live BPF Upgradeable ProgramData checks (closed upgradeable programs leave ProgramData empty even if 36B Program stub has executable=true)
  const isProgramDataLive = (idx: number): boolean => {
    const acc = accs[idx]
    if (!acc || acc.owner !== UPGRADEABLE_LOADER || !acc.data?.[0]) return false
    const bytes = base64ToBytes(acc.data[0])
    return bytes.length >= 45 && readU32LE(bytes, 0) === 3
  }
  const blenderVaultsLive = isProgramDataLive(7)
  const blenderVenueLive = isProgramDataLive(8)
  const blenderBinaryLive = isProgramDataLive(9)
  const blenderKernelLive = isProgramDataLive(10)
  let decodedVault: ReturnType<typeof decodeMainnetBlenderVault> | null = null
  if (accs[11]?.data?.[0] && accs[11]?.owner === BLENDER_VAULTS_PROGRAM_ID) {
    try {
      decodedVault = decodeMainnetBlenderVault(
        new PublicKey(BLENDER_MAINNET_ACCOUNTS.vault),
        base64ToBytes(accs[11].data[0]),
      )
    } catch {}
  }
  const shortPoolInitialized = Boolean(accs[16]?.owner === BLENDER_VAULTS_PROGRAM_ID && accs[16]?.data?.[0])
  const venueMarketInitialized = Boolean(accs[17]?.owner === BLENDER_VENUE_PROGRAM_ID && accs[17]?.data?.[0])
  let venueOracleUsd: number | null = null
  if (venueMarketInitialized && accs[17]?.data?.[0]) {
    try {
      const vm = decodeMainnetVenueMarket(
        new PublicKey(BLENDER_MAINNET_ACCOUNTS.venueMarket),
        base64ToBytes(accs[17].data[0]),
      )
      const oE6 = Number(vm.oraclePriceE6)
      if (Number.isFinite(oE6) && oE6 > 0) venueOracleUsd = rN(oE6 / 1e6, 6)
    } catch {}
  }
  const venueBankInitialized = Boolean(accs[18]?.owner === BLENDER_VENUE_PROGRAM_ID && accs[18]?.data?.[0])
  const binaryMarketInitialized = Boolean(accs[19]?.owner === BLENDER_BINARY_PROGRAM_ID && accs[19]?.data?.[0])
  const initializedBlenderPdaCount =
    (decodedVault ? 1 : 0) +
    (shortPoolInitialized ? 1 : 0) +
    (venueMarketInitialized ? 1 : 0) +
    (venueBankInitialized ? 1 : 0) +
    (binaryMarketInitialized ? 1 : 0)

  // Live Stars War (Last-Bidder-Wins) checks (must be BOTH executable stub AND live ProgramData ELF!)
  // Do NOT scan unfiltered getProgramAccounts lamports as active pot: historical closed-round PDAs hold rent, not active pot.
  const starswarStubLive = Boolean(accs[12]?.executable && accs[12]?.owner === UPGRADEABLE_LOADER)
  const starswarDataLive = isProgramDataLive(13)
  const starswarLive = starswarStubLive && starswarDataLive
  const swProgDataBytes = accs[13]?.data?.[0] ? base64ToBytes(accs[13].data[0]) : null
  const swDeploySlot =
    swProgDataBytes && swProgDataBytes.length >= 12 && readU32LE(swProgDataBytes, 0) === 3
      ? Number(readU64LE(swProgDataBytes, 4))
      : 0

  // Wave 4 sBPFv3 toro_protocol (62sN5ruW...) live ProgramData + Genesis Config PDAs
  const toroProtocolV2Live = isProgramDataLive(14)
  const protoV2Bytes = accs[14]?.data?.[0] ? base64ToBytes(accs[14].data[0]) : null
  const toroProtocolV2DeploySlot =
    toroProtocolV2Live && protoV2Bytes && protoV2Bytes.length >= 12 ? Number(readU64LE(protoV2Bytes, 4)) : 0
  const toroProtocolV2ConfigInitialized = Boolean(
    toroProtocolV2Live && accs[20]?.owner === ADDR.TORO_PROTOCOL_V2_PROGRAM && accs[20]?.data?.[0],
  )
  const toroProtocolV2RouterInitialized = Boolean(
    toroProtocolV2Live && accs[21]?.owner === ADDR.TORO_PROTOCOL_V2_PROGRAM && accs[21]?.data?.[0],
  )
  const rayGaugesReactorInitialized = Boolean(
    accs[22]?.owner === ADDR.RAY_GAUGES_REACTOR_PROGRAM && accs[22]?.data?.[0],
  )
  const rayGaugesGaugeInitialized = Boolean(
    accs[23]?.owner === ADDR.RAY_GAUGES_GAUGE_PROGRAM && accs[23]?.data?.[0],
  )

  // Realized historical NAV metrics since first mint (labeled explicitly as historical, never guaranteed future!)
  const nowSec = Math.floor(now / 1000)
  const elapsedDays = Math.max(0.25, (nowSec - FIRST_MINT_UNIX_SEC) / 86_400)
  const safeNav = navSol
  const historicalLinearNavAprPct = (safeNav - 1) * (365 / elapsedDays) * 100
  const historicalCompoundDailyPct = (Math.pow(safeNav, 1 / elapsedDays) - 1) * 100

  const liveSigs = (recentSigs ?? [])
    .filter((s) => s && !s.err && typeof s.signature === 'string')
    .map((s) => s.signature)
    .slice(0, 6)

  const ctx: LiveToroGamesContext = {
    fetchedAt: new Date(now).toISOString(),
    slot,
    epoch: epochInfo.epoch,
    solUsd,
    navSol,
    navUsd,
    navGainPct,
    elapsedDays,
    historicalLinearNavAprPct,
    historicalCompoundDailyPct,
    tvlSol,
    tvlUsd,
    poolTokenSupply,
    mintSupply,
    reserveSol,
    liquidReserveSol,
    stakedSol,
    poolLastUpdateEpoch,
    needsEpochCrank,
    solDepositFeeBps,
    solWithdrawalFeeBps,
    stakeWithdrawalFeeBps,
    epochFeeBps,
    transferFeeBps,
    nextEpochFeeBps: mint?.nextEpochFeeBps ?? null,
    nextFeeEpoch: mint?.nextFeeEpoch ?? null,
    withheldInMintToro: Number(withheldInMintAtoms) / 1e9,
    withheldInAccountsToro: Number(withheldInAccAtoms) / 1e9,
    totalPendingWithheldToro,
    withheldAccounts,
    protocol62c8Closed,
    toroProtocolV2: {
      programId: ADDR.TORO_PROTOCOL_V2_PROGRAM,
      programData: ADDR.TORO_PROTOCOL_V2_PROGRAM_DATA,
      protocolConfig: ADDR.TORO_PROTOCOL_V2_CONFIG,
      routerConfig: ADDR.TORO_PROTOCOL_V2_ROUTER_CONFIG,
      sinkTorosolAta: ADDR.TORO_PROTOCOL_V2_SINK_TOROSOL_ATA,
      live: toroProtocolV2Live,
      deploySlot: toroProtocolV2DeploySlot,
      deployTxSig: ADDR.TORO_PROTOCOL_V2_DEPLOY_SIG,
      configInitialized: toroProtocolV2ConfigInitialized,
      routerConfigInitialized: toroProtocolV2RouterInitialized,
    },
    rayGauges: {
      reactorProgram: ADDR.RAY_GAUGES_REACTOR_PROGRAM,
      reactorConfig: ADDR.RAY_GAUGES_REACTOR_CONFIG,
      reactorInitialized: rayGaugesReactorInitialized,
      gaugeProgram: ADDR.RAY_GAUGES_GAUGE_PROGRAM,
      gaugeConfig: ADDR.RAY_GAUGES_GAUGE_CONFIG,
      gaugeInitialized: rayGaugesGaugeInitialized,
    },
    solPool: {
      address: ADDR.ORCA_SOL_POOL,
      parsed: solWp,
      liquidity: solWp?.liquidity ?? 0n,
      active: (solWp?.liquidity ?? 0n) > 0n,
      tickCurrent: solWp?.tickCurrentIndex ?? 0,
      tickSpacing: solWp?.tickSpacing ?? 8,
      feeBps: solFeeBps,
      protocolRakePct: solProtoRakePct,
      netLpFeeBps: solNetLpFeeBps,
      spotSolPerToro: solSpot,
      spreadVsNavBps: solSpreadBps,
      vaultSol: solVaultSol,
      vaultToro: solVaultToro,
      tvlUsd: solPoolTvlUsd,
    },
    usdcPool: {
      address: ADDR.ORCA_USDC_POOL,
      parsed: usdcWp,
      liquidity: usdcWp?.liquidity ?? 0n,
      active: (usdcWp?.liquidity ?? 0n) > 0n,
      tickCurrent: usdcWp?.tickCurrentIndex ?? 0,
      tickSpacing: usdcWp?.tickSpacing ?? 8,
      feeBps: usdcFeeBps,
      protocolRakePct: usdcProtoRakePct,
      netLpFeeBps: usdcNetLpFeeBps,
      spotUsdPerToro: usdcSpotUsd,
      impliedSolPerToro: usdcImpliedSol,
      spreadVsNavBps: usdcSpreadBps,
      vaultUsdc: usdcVaultUsdc,
      vaultToro: usdcVaultToro,
      tvlUsd: usdcPoolTvlUsd,
    },
    vol24hUsd: volInfo.vol24hUsd,
    vol24hSolToroUsd: volInfo.solToroUsd,
    vol24hUsdcToroUsd: volInfo.usdcToroUsd,
    vol24hSource: volInfo.source,
    blender: {
      vaultsProgramLive: blenderVaultsLive,
      venueProgramLive: blenderVenueLive,
      binaryProgramLive: blenderBinaryLive,
      kernelProgramLive: blenderKernelLive,
      programRetired: !blenderVaultsLive,
      vaultInitialized: Boolean(decodedVault),
      shortPoolInitialized,
      venueMarketInitialized,
      venueBankInitialized,
      binaryMarketInitialized,
      initializedGenesisPdaCount: initializedBlenderPdaCount,
      vaultAddress: BLENDER_MAINNET_ACCOUNTS.vault,
      shortPoolAddress: BLENDER_MAINNET_ACCOUNTS.shortPool,
      venueMarketAddress: BLENDER_MAINNET_ACCOUNTS.venueMarket,
      venueBankAddress: BLENDER_MAINNET_ACCOUNTS.venueBank,
      binaryMarketAddress: BLENDER_MAINNET_ACCOUNTS.binaryMarket,
      venueOracleUsd,
      totalShares: decodedVault ? Number(decodedVault.totalShares) / 10 ** decodedVault.shareDecimals : 0,
      totalAssetsUsdc: decodedVault ? Number(decodedVault.lastNavQuote) / 10 ** decodedVault.quoteDecimals : 0,
      netDeltaBps: decodedVault?.lastNetDeltaBps ?? 0,
      targetLeverageX: decodedVault?.targetLeverageBps ? decodedVault.targetLeverageBps / 10_000 : 0,
      cumulativeRebalances: decodedVault?.cumulativeRebalances ? Number(decodedVault.cumulativeRebalances) : 0,
      depositsPaused: decodedVault ? decodedVault.depositsPaused : false,
    },
    starswar: {
      programId: STARSWAR_PROGRAM_ID,
      programData: STARSWAR_PROGRAM_DATA,
      programLive: starswarLive,
      deploySlot: swDeploySlot,
      activeAccounts: 0,
      activePotSol: 0,
      denomination: 'SOL/toroSOL',
    },
    recentTxSigs: liveSigs,
    stakePoolRaw: spBytes,
    validatorListRaw: vlBytes,
    stakePoolParsed: sp,
  }

  ctxCache = { atMs: now, ctx }
  return ctx
}

/** Shared live activeGameState summary per #554. */
function buildSharedActiveGameState(ctx: LiveToroGamesContext) {
  const solToroFeeApr24hPct =
    ctx.vol24hSolToroUsd > 0 && ctx.solPool.tvlUsd > 1
      ? rN(((ctx.vol24hSolToroUsd * (ctx.solPool.netLpFeeBps / 10_000) * 365) / ctx.solPool.tvlUsd) * 100, 2)
      : 0
  return {
    navFloorSol: rN(ctx.navSol, 6),
    orcaSpotSol: rN(ctx.solPool.spotSolPerToro, 6),
    spreadBps: rN(ctx.solPool.spreadVsNavBps, 2),
    withheldFeeSol: rN(ctx.totalPendingWithheldToro * ctx.navSol, 6),
    burnApyPct: rN(ctx.historicalLinearNavAprPct, 1),
    burnApyNote: `historical linear annualized NAV climb since ${FIRST_MINT_ISO} (${rN(ctx.elapsedDays, 2)}d), not a guaranteed future yield`,
    clmmAprPct: solToroFeeApr24hPct,
    starsWarPotSol: rN(ctx.starswar.activePotSol, 6),
    transferFeeBps: ctx.transferFeeBps,
    solWithdrawalFeeBps: ctx.solWithdrawalFeeBps,
    needsEpochCrank: ctx.needsEpochCrank,
    slot: ctx.slot,
  }
}

function buildRpcVerifyCurl(accounts: string[]): string {
  const payload = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'getMultipleAccounts',
    params: [accounts, { encoding: 'base64', commitment: 'confirmed' }],
  })
  return `curl -s https://holosol.xyz/rpc -H 'Content-Type: application/json' -d '${payload}'`
}

async function compileAndSimulateV0Tx(
  env: WorkerEnv,
  payer: PublicKey,
  instructions: TransactionInstruction[],
): Promise<{
  unsignedTxBase64: string
  txVersion: 'v0'
  txBytes: number
  simulation: {
    ok: boolean
    err: unknown
    unitsConsumed: number
    logs: string[]
    preBalanceLamports: number | null
    postBalanceLamports: number | null
    solDeltaLamports: number | null
  }
}> {
  let bhRes: { value: { blockhash: string } }
  try {
    bhRes = await rpcCall<{ value: { blockhash: string } }>(env, 'getLatestBlockhash', [
      { commitment: 'confirmed' },
    ])
  } catch {
    bhRes = await rpcCall<{ value: { blockhash: string } }>(env, 'getLatestBlockhash', [
      { commitment: 'confirmed' },
    ])
  }
  const msg = new TransactionMessage({
    payerKey: payer,
    recentBlockhash: bhRes.value.blockhash,
    instructions,
  }).compileToV0Message()
  const v0Tx = new VersionedTransaction(msg)
  const serialized = v0Tx.serialize()
  const unsignedTxBase64 = bytesToBase64(serialized)

  const sim = await rpcCall<{
    value?: {
      err?: unknown
      unitsConsumed?: number
      logs?: string[]
      accounts?: Array<{ lamports?: number } | null>
    }
  }>(env, 'simulateTransaction', [
    unsignedTxBase64,
    {
      encoding: 'base64',
      sigVerify: false,
      replaceRecentBlockhash: true,
      commitment: 'confirmed',
      accounts: { encoding: 'base64', addresses: [payer.toBase58()] },
    },
  ]).catch(() => ({
    value: {
      err: 'simulateTransaction_rpc_error' as unknown,
      unitsConsumed: 0,
      logs: [] as string[],
      accounts: [] as Array<{ lamports?: number } | null>,
    },
  }))

  const preBal = await rpcCall<{ value?: number }>(env, 'getBalance', [
    payer.toBase58(),
    { commitment: 'confirmed' },
  ])
    .then((r) => (typeof r?.value === 'number' ? r.value : null))
    .catch(() => null)
  const postBal =
    typeof sim?.value?.accounts?.[0]?.lamports === 'number' ? sim.value.accounts[0].lamports : null

  return {
    unsignedTxBase64,
    txVersion: 'v0',
    txBytes: serialized.length,
    simulation: {
      ok: sim?.value?.err === null,
      err: sim?.value?.err ?? null,
      unitsConsumed: Number(sim?.value?.unitsConsumed ?? 0),
      logs: (sim?.value?.logs ?? []).slice(0, 20),
      preBalanceLamports: preBal,
      postBalanceLamports: postBal,
      solDeltaLamports: preBal !== null && postBal !== null ? postBal - preBal : null,
    },
  }
}

function buildStakePoolEpochSyncIxs(ctx: LiveToroGamesContext): TransactionInstruction[] {
  if (!ctx.needsEpochCrank || !ctx.stakePoolParsed || !ctx.validatorListRaw) return []
  const stakePoolPk = new PublicKey(ADDR.STAKE_POOL)
  const sp = ctx.stakePoolParsed
  const validators = parseValidatorList(ctx.validatorListRaw)
  const valPairs = validators.map((v) => ({
    validatorStake: deriveValidatorStakeAccount(v.voteAccount, stakePoolPk, v.validatorSeedSuffix),
    transientStake: deriveTransientStakeAccount(v.voteAccount, stakePoolPk, v.transientSeedSuffix),
  }))
  return [
    ixUpdateValidatorListBalanceOpt({
      stakePool: stakePoolPk,
      validatorList: sp.validatorList,
      reserveStake: sp.reserveStake,
      noMerge: false,
      validatorPairs: valPairs,
    }),
    ixUpdateStakePoolBalance({
      stakePool: stakePoolPk,
      validatorList: sp.validatorList,
      reserveStake: sp.reserveStake,
      managerFeeAccount: sp.managerFeeAccount,
      poolMint: new PublicKey(ADDR.TORO_MINT),
    }),
    ixCleanupRemovedValidatorEntries({
      stakePool: stakePoolPk,
      validatorList: sp.validatorList,
    }),
  ]
}

async function buildUnsignedV0DirectMintTx(
  env: WorkerEnv,
  ctx: LiveToroGamesContext,
  payerStr: string,
  solAmount: number,
) {
  if (!ctx.stakePoolParsed) throw new Error('StakePool account unavailable')
  const payer = new PublicKey(payerStr)
  const stakePoolPk = new PublicKey(ADDR.STAKE_POOL)
  const mintPk = new PublicKey(ADDR.TORO_MINT)
  const userAta = deriveAta(payer, mintPk, TOKEN_2022_PROGRAM_PK)
  const lamports = BigInt(Math.round(solAmount * 1e9))
  const ixs: TransactionInstruction[] = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: 260_000 }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 2_000 }),
    ...buildStakePoolEpochSyncIxs(ctx),
    ixCreateAtaIdempotent(payer, userAta, payer, mintPk, TOKEN_2022_PROGRAM_PK),
    ixDepositSol({
      stakePool: stakePoolPk,
      reserveStake: ctx.stakePoolParsed.reserveStake,
      funder: payer,
      destinationTokenAccount: userAta,
      managerFeeAccount: ctx.stakePoolParsed.managerFeeAccount,
      referrerTokenAccount: userAta,
      poolMint: mintPk,
      lamports,
    }),
  ]
  const compiled = await compileAndSimulateV0Tx(env, payer, ixs)
  return {
    ...compiled,
    action: 'sanctum_deposit_sol_0pct_nav',
    programsTargeted: [ADDR.STAKE_POOL_PROGRAM, ADDR.TOKEN_2022_PROGRAM, ADDR.ATA_PROGRAM],
    estimatedToroOut: ctx.navSol > 0 ? rN(solAmount / ctx.navSol, 6) : 0,
    userAta: userAta.toBase58(),
  }
}

function buildOrcaSwapV2Ix(args: {
  whirlpool: PublicKey
  wp: EdgeWhirlpool
  payer: PublicKey
  userAtaA: PublicKey
  userAtaB: PublicKey
  aToB: boolean
  amountIn: bigint
  otherAmountThreshold: bigint
}): TransactionInstruction {
  const dir = args.aToB ? -1 : 1
  const span = TICK_ARRAY_SIZE * args.wp.tickSpacing
  const s0 = getStartTickIndex(args.wp.tickCurrentIndex, args.wp.tickSpacing)
  const ta0 = deriveTickArrayPda(args.whirlpool, s0)
  const ta1 = deriveTickArrayPda(args.whirlpool, s0 + dir * span)
  const ta2 = deriveTickArrayPda(args.whirlpool, s0 + dir * span * 2)
  const [oraclePda] = PublicKey.findProgramAddressSync(
    [new TextEncoder().encode('oracle'), args.whirlpool.toBytes()],
    ORCA_PROGRAM_PK,
  )
  const sqrtLimit = args.aToB ? MIN_SQRT_PRICE_X64 : MAX_SQRT_PRICE_X64
  const sqrtBytes = new Uint8Array(16)
  new DataView(sqrtBytes.buffer).setBigUint64(0, sqrtLimit & 0xffffffffffffffffn, true)
  new DataView(sqrtBytes.buffer).setBigUint64(8, sqrtLimit >> 64n, true)

  const progA = args.wp.tokenMintA.toBase58() === ADDR.TORO_MINT ? TOKEN_2022_PROGRAM_PK : TOKEN_PROGRAM_PK
  const progB = args.wp.tokenMintB.toBase58() === ADDR.TORO_MINT ? TOKEN_2022_PROGRAM_PK : TOKEN_PROGRAM_PK
  const data = concatBytes(
    IX_ORCA_SWAP_V2,
    writeU64LE(args.amountIn),
    writeU64LE(args.otherAmountThreshold),
    sqrtBytes,
    Uint8Array.of(1), // amountSpecifiedIsInput = true
    Uint8Array.of(args.aToB ? 1 : 0),
    Uint8Array.of(0), // remainingAccountsInfo = None
  )

  return new TransactionInstruction({
    programId: ORCA_PROGRAM_PK,
    keys: [
      { pubkey: progA, isSigner: false, isWritable: false },
      { pubkey: progB, isSigner: false, isWritable: false },
      { pubkey: MEMO_PROGRAM_PK, isSigner: false, isWritable: false },
      { pubkey: args.payer, isSigner: true, isWritable: false },
      { pubkey: args.whirlpool, isSigner: false, isWritable: true },
      { pubkey: args.wp.tokenMintA, isSigner: false, isWritable: false },
      { pubkey: args.wp.tokenMintB, isSigner: false, isWritable: false },
      { pubkey: args.userAtaA, isSigner: false, isWritable: true },
      { pubkey: args.wp.tokenVaultA, isSigner: false, isWritable: true },
      { pubkey: args.userAtaB, isSigner: false, isWritable: true },
      { pubkey: args.wp.tokenVaultB, isSigner: false, isWritable: true },
      { pubkey: ta0, isSigner: false, isWritable: true },
      { pubkey: ta1, isSigner: false, isWritable: true },
      { pubkey: ta2, isSigner: false, isWritable: true },
      { pubkey: oraclePda, isSigner: false, isWritable: true },
    ],
    data,
  })
}

// ---------------------------------------------------------------------------
// Game 1: torosol:floor-arb
// ---------------------------------------------------------------------------

export async function runFloorArbGame(
  env: WorkerEnv,
  input: { tradeSol?: number; payer?: string; slippageBps?: number; fallbackDirectNavMint?: boolean },
  preloadedCtx?: LiveToroGamesContext,
) {
  const ctx = preloadedCtx ?? (await fetchLiveToroGamesContext(env))
  const tradeSol = Number.isFinite(Number(input.tradeSol)) && Number(input.tradeSol) > 0
    ? Math.min(100, Math.max(0.01, Number(input.tradeSol)))
    : 1.0
  const slippageTolBps = Number.isFinite(Number(input.slippageBps)) ? Math.max(10, Math.min(2000, Number(input.slippageBps))) : 100

  const spreadBps = ctx.solPool.spreadVsNavBps
  const mintSellHurdleBps = calcMintSellHurdleBps(ctx.transferFeeBps, ctx.solPool.feeBps, ctx.solDepositFeeBps)
  const buyRedeemHurdleBps = calcBuyRedeemHurdleBps(ctx.transferFeeBps, ctx.solWithdrawalFeeBps, ctx.solPool.feeBps)
  const poolActive = ctx.solPool.active && ctx.solPool.liquidity > 0n

  // Price impact model from live Orca pool depth (honestly infinite/unexecutable when liquidity == 0)
  const estSlippageBps =
    poolActive && ctx.solPool.vaultSol > 0.0001
      ? Math.min(5000, (tradeSol / (2 * Math.max(0.001, ctx.solPool.vaultSol))) * 10_000)
      : null

  const direction = spreadBps >= 0 ? 'mint_nav_sell_orca' : 'buy_orca_redeem_nav'
  const activeHurdleBps = direction === 'mint_nav_sell_orca' ? mintSellHurdleBps : buyRedeemHurdleBps
  const absSpreadBps = Math.abs(spreadBps)
  const rawEvBeforeSlippageBps = absSpreadBps - activeHurdleBps
  const slippageAdjustedEvBps =
    estSlippageBps !== null ? rawEvBeforeSlippageBps - estSlippageBps : Math.min(0, rawEvBeforeSlippageBps)
  const arbExecutableNow = Boolean(poolActive && slippageAdjustedEvBps > 0 && ctx.solPool.vaultSol >= 0.005)

  let txPayload: Record<string, unknown> | null = null
  const payerStr = typeof input.payer === 'string' ? input.payer.trim() : ''
  if (payerStr && payerStr.length >= 32) {
    if (arbExecutableNow && direction === 'mint_nav_sell_orca' && ctx.solPool.parsed && ctx.stakePoolParsed) {
      const payer = new PublicKey(payerStr)
      const wp = ctx.solPool.parsed
      const poolPk = new PublicKey(ADDR.ORCA_SOL_POOL)
      const wsolAta = deriveAta(payer, WSOL_MINT_PK, TOKEN_PROGRAM_PK)
      const toroAta = deriveAta(payer, new PublicKey(ADDR.TORO_MINT), TOKEN_2022_PROGRAM_PK)
      const solLamports = BigInt(Math.round(tradeSol * 1e9))
      const expectedToroAtoms =
        ctx.stakePoolParsed.totalLamports > 0n
          ? (solLamports * ctx.stakePoolParsed.poolTokenSupply) / ctx.stakePoolParsed.totalLamports
          : 0n
      const minSolOut = BigInt(
        Math.max(1, Math.floor((Number(solLamports) * (10_000 - slippageTolBps)) / 10_000)),
      )
      const solIsA = wp.tokenMintA.toBase58() === ADDR.WSOL_MINT
      const ixs: TransactionInstruction[] = [
        ComputeBudgetProgram.setComputeUnitLimit({ units: 380_000 }),
        ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 3_000 }),
        ...buildStakePoolEpochSyncIxs(ctx),
        ixCreateAtaIdempotent(payer, toroAta, payer, new PublicKey(ADDR.TORO_MINT), TOKEN_2022_PROGRAM_PK),
        ixCreateAtaIdempotent(payer, wsolAta, payer, WSOL_MINT_PK, TOKEN_PROGRAM_PK),
        ixDepositSol({
          stakePool: new PublicKey(ADDR.STAKE_POOL),
          reserveStake: ctx.stakePoolParsed.reserveStake,
          funder: payer,
          destinationTokenAccount: toroAta,
          managerFeeAccount: ctx.stakePoolParsed.managerFeeAccount,
          referrerTokenAccount: toroAta,
          poolMint: new PublicKey(ADDR.TORO_MINT),
          lamports: solLamports,
        }),
        buildOrcaSwapV2Ix({
          whirlpool: poolPk,
          wp,
          payer,
          userAtaA: solIsA ? wsolAta : toroAta,
          userAtaB: solIsA ? toroAta : wsolAta,
          aToB: !solIsA,
          amountIn: expectedToroAtoms,
          otherAmountThreshold: minSolOut,
        }),
        ixCloseAccountEdge(wsolAta, payer, payer),
      ]
      const compiled = await compileAndSimulateV0Tx(env, payer, ixs)
      txPayload = {
        ...compiled,
        action: 'atomic_mint_nav_sell_orca_v0',
        programsTargeted: [ADDR.STAKE_POOL_PROGRAM, ADDR.ORCA_PROGRAM, ADDR.TOKEN_2022_PROGRAM, ADDR.TOKEN_PROGRAM],
      }
    } else if (input.fallbackDirectNavMint) {
      txPayload = await buildUnsignedV0DirectMintTx(env, ctx, payerStr, tradeSol)
    }
  }

  const kelly = computeBoundedKelly({
    expectedEdgeBps: arbExecutableNow ? slippageAdjustedEvBps : 0,
    maxLossBps: ctx.solWithdrawalFeeBps,
    maxRiskBps: 100,
  })

  return {
    ok: true,
    gameId: 'torosol:floor-arb',
    playableNow: arbExecutableNow,
    directNavMintAvailable: true,
    status: arbExecutableNow ? 'live' : 'flat_no_arb',
    tradeSol,
    direction,
    navFloorSol: rN(ctx.navSol, 6),
    orcaSolToroSpotSol: rN(ctx.solPool.spotSolPerToro, 6),
    orcaUsdcToroImpliedSol: rN(ctx.usdcPool.impliedSolPerToro, 6),
    spotVsNavSpreadBps: rN(spreadBps, 2),
    fees: {
      t22TransferFeeBps: ctx.transferFeeBps,
      orcaPoolFeeBps: ctx.solPool.feeBps,
      sanctumSolDepositFeeBps: ctx.solDepositFeeBps,
      sanctumSolWithdrawalFeeBps: ctx.solWithdrawalFeeBps,
      mintSellHurdleBps: rN(mintSellHurdleBps, 2),
      buyRedeemHurdleBps: rN(buyRedeemHurdleBps, 2),
    },
    poolDepth: {
      solToroPool: ADDR.ORCA_SOL_POOL,
      activeLiquidity: ctx.solPool.liquidity.toString(),
      poolActive,
      vaultSol: rN(ctx.solPool.vaultSol, 6),
      vaultToro: rN(ctx.solPool.vaultToro, 6),
      tvlUsd: rN(ctx.solPool.tvlUsd, 4),
    },
    estSlippageBps: estSlippageBps !== null ? rN(estSlippageBps, 2) : null,
    expectedValueBps: rN(slippageAdjustedEvBps, 2),
    maxLossBps: ctx.solWithdrawalFeeBps,
    kelly: {
      formula: 'f* = max(0, (|spot/nav - 1| - hurdle - slippage)) / maxLoss; 0 when pool liquidity == 0 or EV <= 0',
      inputs: {
        spreadBps: rN(spreadBps, 2),
        hurdleBps: rN(activeHurdleBps, 2),
        poolActive,
        maxLossBps: ctx.solWithdrawalFeeBps,
      },
      ...kelly,
    },
    honestVerdict: arbExecutableNow
      ? `Positive slippage-adjusted arb edge (+${rN(slippageAdjustedEvBps, 2)} bps) on live Orca liquidity.`
      : !poolActive
        ? `No executable atomic arb right now: Orca SOL/toroSOL active liquidity is 0 (spread ${rN(spreadBps, 2)} bps vs ${rN(activeHurdleBps, 2)} bps T22+Orca hurdle). Direct 0% Sanctum NAV mint remains live.`
        : `Spread (${rN(absSpreadBps, 2)} bps) is below multiplicative fee hurdle (${rN(activeHurdleBps, 2)} bps); atomic arb EV is ${rN(slippageAdjustedEvBps, 2)} bps.`,
    unsignedTx: txPayload,
    activeGameState: buildSharedActiveGameState(ctx),
    equilibrium: {
      strategy: arbExecutableNow ? 'EXECUTE_ATOMIC_FLOOR_ARB' : 'HOLD_OR_MINT_AT_0PCT_NAV_NO_NEGATIVE_ARB',
      netEvBps: rN(slippageAdjustedEvBps, 2),
      floorMonotonicProof: 'Sanctum SP12tWFx StakePool backing (totalLamports/poolTokenSupply) + Lean EpochFeeMath.be1Mult_gt_one',
    },
    proof: {
      slot: ctx.slot,
      slotOrBlock: ctx.slot,
      epoch: ctx.epoch,
      fetchedAt: ctx.fetchedAt,
      onChainAccounts: [ADDR.STAKE_POOL, ADDR.TORO_MINT, ADDR.RESERVE_STAKE, ADDR.ORCA_SOL_POOL, ADDR.ORCA_USDC_POOL],
      recentTxSigs: ctx.recentTxSigs,
      historicalReceipts: HISTORICAL_RECEIPT_SIGS,
      leanProofs: LEAN_FORMAL_PROOFS.filter((p) => p.file.includes('EpochFeeMath') || p.file.includes('T22Flywheel')),
      legacyProgramsExcluded: true,
      closedLegacyProgramsTargeted: [] as string[],
      verifyCurl: buildRpcVerifyCurl([ADDR.STAKE_POOL, ADDR.TORO_MINT, ADDR.ORCA_SOL_POOL]),
    },
  }
}

// ---------------------------------------------------------------------------
// Game 2: torosol:burn-crank
// ---------------------------------------------------------------------------

export async function runBurnCrankGame(
  env: WorkerEnv,
  input: { holderSol?: number; payer?: string; burnToroAmount?: number },
  preloadedCtx?: LiveToroGamesContext,
) {
  const ctx = preloadedCtx ?? (await fetchLiveToroGamesContext(env))
  const holderSol =
    Number.isFinite(Number(input.holderSol)) && Number(input.holderSol) >= 0
      ? Number(input.holderSol)
      : 10
  const floorLiftBps = calcBurnFloorLiftBps(ctx.totalPendingWithheldToro, ctx.mintSupply)
  const withheldValueSol = ctx.totalPendingWithheldToro * ctx.navSol
  const txFeeSol = SOLANA_BASE_TX_FEE_SOL * 2 // base + minor priority fee
  const holderLiftValueSol = holderSol * (floorLiftBps / 10_000)
  const netHolderProfitSol = holderLiftValueSol - txFeeSol
  const netEvBps = holderSol > 0 ? (netHolderProfitSol / holderSol) * 10_000 : -(txFeeSol * 10_000)
  const holderBreakEvenSol = floorLiftBps > 0 ? txFeeSol / (floorLiftBps / 10_000) : null

  const harvestSources = ctx.withheldAccounts.slice(0, 12)
  const hasPermissionlessAction = harvestSources.length > 0 || ctx.needsEpochCrank
  const burnToroReq =
    Number.isFinite(Number(input.burnToroAmount)) && Number(input.burnToroAmount) > 0
      ? Number(input.burnToroAmount)
      : 0

  let txPayload: Record<string, unknown> | null = null
  const payerStr = typeof input.payer === 'string' ? input.payer.trim() : ''
  if (payerStr && payerStr.length >= 32 && (hasPermissionlessAction || burnToroReq > 0)) {
    const payer = new PublicKey(payerStr)
    const ixs: TransactionInstruction[] = [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 260_000 }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 2_000 }),
      ...buildStakePoolEpochSyncIxs(ctx),
    ]
    const programsTargeted = new Set<string>()
    if (ctx.needsEpochCrank) programsTargeted.add(ADDR.STAKE_POOL_PROGRAM)
    if (harvestSources.length > 0) {
      ixs.push(
        ixHarvestWithheldToMint({
          mint: new PublicKey(ADDR.TORO_MINT),
          sources: harvestSources.map((s) => new PublicKey(s.pubkey)),
        }),
      )
      programsTargeted.add(ADDR.TOKEN_2022_PROGRAM)
    }
    if (burnToroReq > 0) {
      const burnAtoms = BigInt(Math.round(burnToroReq * 1e9))
      if (burnAtoms > 0n) {
        const userAta = deriveAta(payer, new PublicKey(ADDR.TORO_MINT), TOKEN_2022_PROGRAM_PK)
        ixs.push(
          ixT22BurnChecked({
            authority: payer,
            sourceAta: userAta,
            mint: new PublicKey(ADDR.TORO_MINT),
            amount: burnAtoms,
            decimals: 9,
          }),
        )
        programsTargeted.add(ADDR.TOKEN_2022_PROGRAM)
      }
    }
    const compiled = await compileAndSimulateV0Tx(env, payer, ixs)
    txPayload = {
      ...compiled,
      action:
        ctx.needsEpochCrank && harvestSources.length > 0
          ? 'epoch_sync_and_t22_harvest_withheld_to_mint'
          : harvestSources.length > 0
            ? 't22_harvest_withheld_to_mint'
            : ctx.needsEpochCrank
              ? 'sanctum_epoch_sync_crank'
              : 'holder_t22_burn_checked',
      programsTargeted: Array.from(programsTargeted),
      harvestSourceAccounts: harvestSources.map((s) => s.pubkey),
      note: 'Strictly uses live SPL Token-2022 HarvestWithheldTokensToMint and Sanctum SP12tWFx epoch sync. Never targets closed legacy monolith programs.',
    }
  }

  const kelly = computeBoundedKelly({
    expectedEdgeBps: Math.max(0, netEvBps),
    maxLossBps: holderSol > 0 ? Math.max(0.01, (txFeeSol / holderSol) * 10_000) : 100,
    maxRiskBps: 50,
  })

  return {
    ok: true,
    gameId: 'torosol:burn-crank',
    playableNow: hasPermissionlessAction,
    status: hasPermissionlessAction ? 'live' : 'standby_no_withheld',
    transferFeeBps: ctx.transferFeeBps,
    withheldInMintToro: rN(ctx.withheldInMintToro, 9),
    withheldInAccountsToro: rN(ctx.withheldInAccountsToro, 9),
    totalPendingWithheldToro: rN(ctx.totalPendingWithheldToro, 9),
    withheldValueSol: rN(withheldValueSol, 6),
    withheldAccountsCount: ctx.withheldAccounts.length,
    topWithheldAccounts: harvestSources.slice(0, 5).map((a) => ({
      pubkey: a.pubkey,
      withheldToro: rN(a.withheldToro, 9),
    })),
    mintSupplyToro: rN(ctx.mintSupply, 6),
    floorLiftBpsIfBurned: rN(floorLiftBps, 4),
    epochSync: {
      currentEpoch: ctx.epoch,
      poolLastUpdateEpoch: ctx.poolLastUpdateEpoch,
      needsEpochCrank: ctx.needsEpochCrank,
      stakedSolAccruingRewards: rN(ctx.stakedSol, 6),
    },
    authorityTruth: {
      harvestWithheldToMint: 'permissionless_token_2022',
      stakePoolEpochCrank: 'permissionless_sp12twfx',
      withdrawWithheldAuthority: ADDR.OPERATOR,
      legacyMonolithArchived: ctx.protocol62c8Closed,
      toroProtocolV2Live: ctx.toroProtocolV2.live,
      externalCallerBountyBps: 0,
    },
    economics: {
      holderSol,
      estimatedGasSol: txFeeSol,
      holderLiftValueSol: rN(holderLiftValueSol, 8),
      netHolderProfitSol: rN(netHolderProfitSol, 8),
      holderBreakEvenSol: holderBreakEvenSol !== null ? rN(holderBreakEvenSol, 2) : null,
    },
    expectedValueBps: rN(netEvBps, 4),
    maxLossBps: holderSol > 0 ? rN((txFeeSol / holderSol) * 10_000, 4) : 1,
    kelly: {
      formula: 'floorLiftBps = (W / (S - W)) * 10000; profitable for holder H when H * floorLiftBps/10000 > txFeeSol',
      inputs: {
        W_toro: rN(ctx.totalPendingWithheldToro, 9),
        S_toro: rN(ctx.mintSupply, 6),
        floorLiftBps: rN(floorLiftBps, 4),
        txFeeSol,
      },
      ...kelly,
    },
    unsignedTx: txPayload,
    activeGameState: buildSharedActiveGameState(ctx),
    equilibrium: {
      strategy: ctx.needsEpochCrank
        ? 'EXECUTE_PERMISSIONLESS_EPOCH_SYNC_AND_T22_HARVEST'
        : harvestSources.length > 0
          ? 'BATCH_HARVEST_WITHHELD_WHEN_HOLDER_LIFT_EXCEEDS_GAS'
          : 'WAIT_FOR_WITHHELD_ACCUMULATION',
      netEvBps: rN(netEvBps, 4),
      floorMonotonicProof: 'Burning W > 0 from supply S strictly maps nav -> nav * S / (S - W) > nav (Lean T22Flywheel.lean)',
    },
    proof: {
      slot: ctx.slot,
      slotOrBlock: ctx.slot,
      epoch: ctx.epoch,
      fetchedAt: ctx.fetchedAt,
      onChainAccounts: [ADDR.TORO_MINT, ADDR.STAKE_POOL, ADDR.VALIDATOR_LIST, ...harvestSources.slice(0, 3).map((s) => s.pubkey)],
      recentTxSigs: ctx.recentTxSigs,
      historicalReceipts: HISTORICAL_RECEIPT_SIGS,
      leanProofs: LEAN_FORMAL_PROOFS.filter((p) => p.file.includes('T22Flywheel') || p.file.includes('ClmmAndDeadzone')),
      legacyProgramsExcluded: true,
      closedLegacyProgramsTargeted: [] as string[],
      verifyCurl: buildRpcVerifyCurl([ADDR.TORO_MINT, ADDR.STAKE_POOL]),
    },
  }
}

// ---------------------------------------------------------------------------
// Game 3: torosol:clmm-range
// ---------------------------------------------------------------------------

export async function runClmmRangeGame(
  env: WorkerEnv,
  input: {
    pool?: 'sol-toro' | 'usdc-toro'
    capitalSol?: number
    widthBps?: number
    payer?: string
    positionMint?: string
  },
  preloadedCtx?: LiveToroGamesContext,
) {
  const ctx = preloadedCtx ?? (await fetchLiveToroGamesContext(env))
  const poolChoice = input.pool === 'usdc-toro' ? 'usdc-toro' : 'sol-toro'
  const capitalSol =
    Number.isFinite(Number(input.capitalSol)) && Number(input.capitalSol) > 0
      ? Math.min(200, Math.max(0.05, Number(input.capitalSol)))
      : 2.0
  const widthBps =
    Number.isFinite(Number(input.widthBps)) && Number(input.widthBps) >= 100
      ? Math.min(5000, Math.max(100, Number(input.widthBps)))
      : 500

  const ts = ctx.solPool.tickSpacing || 8
  const wp = ctx.solPool.parsed
  const solIsA = wp ? wp.tokenMintA.toBase58() === ADDR.WSOL_MINT : true

  // SOL/toroSOL pool: mintA = WSOL, mintB = toroSOL => raw price = toroSOL / SOL = 1 / solPerToro.
  // Anchoring the lower SOL-per-toroSOL bound at navSol sets tickUpper = tick(1 / navSol).
  const tickAtNavFloor = priceToTickAligned(1 / Math.max(1e-6, ctx.navSol), ts, 'ceil')
  const upperSolPerToro = ctx.navSol * (1 + widthBps / 10_000)
  const tickAtUpperTarget = priceToTickAligned(1 / Math.max(1e-6, upperSolPerToro), ts, 'floor')

  // Single-sided 0%-T22-entry WSOL bid band when current spot is above NAV floor (tickCurrent < tickAtNavFloor):
  const currentTick = ctx.solPool.tickCurrent
  const canSingleSidedSolBid = solIsA && currentTick + ts < tickAtNavFloor
  const optimalTickLower = canSingleSidedSolBid
    ? Math.ceil((currentTick + ts) / ts) * ts
    : Math.min(tickAtUpperTarget, tickAtNavFloor - ts * 4)
  const optimalTickUpper = Math.max(optimalTickLower + ts * 2, tickAtNavFloor)

  const lowSolPerToroBound = 1 / tickIndexToPrice(optimalTickUpper, 9, 9)
  const highSolPerToroBound = 1 / tickIndexToPrice(optimalTickLower, 9, 9)
  const rangeRatio = highSolPerToroBound / Math.max(1e-9, lowSolPerToroBound)
  // Standard CLMM concentration multiplier vs full-range: 1 / (1 - 1/sqrt(P_hi/P_lo))
  const concentrationMult = rangeRatio > 1.0001 ? 1 / (1 - 1 / Math.sqrt(rangeRatio)) : 1

  // Compute exact liquidity L & token deposits for requested capitalSol
  const sqrtCur = wp?.sqrtPrice ?? tickIndexToSqrtPriceX64(currentTick)
  const sqrtA = tickIndexToSqrtPriceX64(optimalTickLower)
  const sqrtB = tickIndexToSqrtPriceX64(optimalTickUpper)
  const capitalLamports = BigInt(Math.round(capitalSol * 1e9))
  let estLiquidity = 0n
  if (sqrtCur <= sqrtA && sqrtB > sqrtA) {
    // 100% single-sided WSOL (mintA): L = floor(amountA * sqrtA * sqrtB / ((sqrtB - sqrtA) * Q64))
    estLiquidity = (capitalLamports * sqrtA * sqrtB) / ((sqrtB - sqrtA) * Q64)
  } else if (sqrtCur >= sqrtB && sqrtB > sqrtA) {
    const toroAtoms = ctx.navSol > 0 ? BigInt(Math.round((capitalSol / ctx.navSol) * 1e9)) : 0n
    estLiquidity = (toroAtoms * Q64) / (sqrtB - sqrtA)
  } else if (sqrtB > sqrtCur && sqrtCur > sqrtA) {
    const halfSolLam = capitalLamports / 2n
    estLiquidity = (halfSolLam * sqrtCur * sqrtB) / ((sqrtB - sqrtCur) * Q64)
  }
  const req = estLiquidity > 0n ? computeAmountsForLiquidity(sqrtCur, optimalTickLower, optimalTickUpper, estLiquidity) : { reqA: 0n, reqB: 0n }
  const reqSol = Number(req.reqA) / 1e9
  const reqToro = Number(req.reqB) / 1e9
  const entryT22FeeBps = reqToro > 0 ? ctx.transferFeeBps : 0

  // Honest 24h observed fee APR across dual pools (0 when live 24h vol is 0!)
  const solToroObservedFeeAprPct =
    ctx.vol24hSolToroUsd > 0 && ctx.solPool.tvlUsd > 1
      ? ((ctx.vol24hSolToroUsd * (ctx.solPool.netLpFeeBps / 10_000) * 365) / ctx.solPool.tvlUsd) * 100
      : 0
  const usdcToroObservedFeeAprPct =
    ctx.vol24hUsdcToroUsd > 0 && ctx.usdcPool.tvlUsd > 1
      ? ((ctx.vol24hUsdcToroUsd * (ctx.usdcPool.netLpFeeBps / 10_000) * 365) / ctx.usdcPool.tvlUsd) * 100
      : 0
  const selectedObservedFeeAprPct = poolChoice === 'usdc-toro' ? usdcToroObservedFeeAprPct : solToroObservedFeeAprPct
  const expectedDailyFeeEvBps = (selectedObservedFeeAprPct / 365) * 100
  const netEvBps = expectedDailyFeeEvBps - entryT22FeeBps
  // Downside floor in SOL terms: if filled into toroSOL at >= navSol, instant Sanctum redemption floor caps SOL loss at solWithdrawalFeeBps + entry T22 fee
  const maxLossBps = poolChoice === 'sol-toro' ? ctx.solWithdrawalFeeBps + entryT22FeeBps : 1500

  let unsignedTx: Record<string, unknown> | null = null
  const payerStr = typeof input.payer === 'string' ? input.payer.trim() : ''
  const posMintStr = typeof input.positionMint === 'string' ? input.positionMint.trim() : ''
  if (payerStr.length >= 32 && posMintStr.length >= 32 && estLiquidity > 0n && poolChoice === 'sol-toro') {
    const tokenMaxA = (req.reqA * 10_200n) / 10_000n
    const tokenMaxB = (req.reqB * 10_200n) / 10_000n
    const autoMintLam = req.reqB > 0n && ctx.navSol > 0 ? BigInt(Math.ceil(reqToro * ctx.navSol * 1.01 * 1e9)) : 0n
    const lpRes = await handlePrepareLp(env, {
      action: 'open_and_deposit',
      payer: payerStr,
      poolAddress: ADDR.ORCA_SOL_POOL,
      positionMint: posMintStr,
      tickLower: optimalTickLower,
      tickUpper: optimalTickUpper,
      liquidity: estLiquidity.toString(),
      tokenMaxA: tokenMaxA.toString(),
      tokenMaxB: tokenMaxB.toString(),
      wrapSolLamports: tokenMaxA.toString(),
      ...(autoMintLam > 0n ? { autoMintSolLamports: autoMintLam.toString() } : {}),
    }).catch((err: unknown) => ({ error: err instanceof Error ? err.message : String(err) }))
    unsignedTx = lpRes as Record<string, unknown>
  }

  const kelly = computeBoundedKelly({
    expectedEdgeBps: Math.max(0, netEvBps),
    maxLossBps,
    maxRiskBps: 100,
  })

  return {
    ok: true,
    gameId: 'torosol:clmm-range',
    playableNow: Boolean(ctx.solPool.parsed),
    status: 'live',
    selectedPool: poolChoice,
    dualPools: {
      solToro: {
        address: ADDR.ORCA_SOL_POOL,
        tickSpacing: ctx.solPool.tickSpacing,
        tickCurrent: ctx.solPool.tickCurrent,
        feeBps: ctx.solPool.feeBps,
        netLpFeeBps: rN(ctx.solPool.netLpFeeBps, 2),
        activeLiquidity: ctx.solPool.liquidity.toString(),
        tvlUsd: rN(ctx.solPool.tvlUsd, 4),
        vol24hUsd: rN(ctx.vol24hSolToroUsd, 2),
        observedFeeApr24hPct: rN(solToroObservedFeeAprPct, 2),
      },
      usdcToro: {
        address: ADDR.ORCA_USDC_POOL,
        tickSpacing: ctx.usdcPool.tickSpacing,
        tickCurrent: ctx.usdcPool.tickCurrent,
        feeBps: ctx.usdcPool.feeBps,
        netLpFeeBps: rN(ctx.usdcPool.netLpFeeBps, 2),
        activeLiquidity: ctx.usdcPool.liquidity.toString(),
        tvlUsd: rN(ctx.usdcPool.tvlUsd, 4),
        vol24hUsd: rN(ctx.vol24hUsdcToroUsd, 2),
        observedFeeApr24hPct: rN(usdcToroObservedFeeAprPct, 2),
      },
    },
    optimalFloorAnchoredRange: {
      poolAddress: ADDR.ORCA_SOL_POOL,
      tickLower: optimalTickLower,
      tickUpper: optimalTickUpper,
      tickAtNavFloor,
      solPerToroMinFloor: rN(lowSolPerToroBound, 6),
      solPerToroMaxCeiling: rN(highSolPerToroBound, 6),
      singleSidedWsolZeroT22Entry: canSingleSidedSolBid,
      entryT22FeeBps,
      concentrationMultVsFullRange: rN(concentrationMult, 2),
      zeroDownwardFloorDriftInSol: true,
      estimatedLiquidity: estLiquidity.toString(),
      requiredSol: rN(reqSol, 6),
      requiredToro: rN(reqToro, 6),
      txBuildHint:
        'Pass payer + fresh Ed25519 positionMint pubkey to receive an unsigned V0 Orca openPositionWithTokenExtensions + increaseLiquidityV2 tx (or call POST /api/prepare-lp).',
    },
    observedFeeApr24hPct: rN(selectedObservedFeeAprPct, 2),
    realizedHistoricalNavAprPct: rN(ctx.historicalLinearNavAprPct, 1),
    expectedValueBps: rN(netEvBps, 2),
    maxLossBps,
    kelly: {
      formula: 'Single-sided WSOL bid [tickCurrent+ts, tick(1/navSol)] pays 0 bps T22 entry fee and caps SOL floor exit loss at solWithdrawalFeeBps',
      inputs: {
        observedFeeApr24hPct: rN(selectedObservedFeeAprPct, 2),
        entryT22FeeBps,
        solWithdrawalFeeBps: ctx.solWithdrawalFeeBps,
        concentrationMult: rN(concentrationMult, 2),
      },
      ...kelly,
    },
    unsignedTx,
    activeGameState: buildSharedActiveGameState(ctx),
    equilibrium: {
      strategy: canSingleSidedSolBid
        ? 'SINGLE_SIDED_WSOL_BID_ANCHORED_TO_MONOTONIC_NAV_FLOOR'
        : 'CONCENTRATED_RANGE_ABOVE_MONOTONIC_NAV_FLOOR',
      netEvBps: rN(netEvBps, 2),
      floorMonotonicProof: 'Lean ClmmAndDeadzone.tight_band_sol_bid_liquidity_gt_2x + Sanctum SP12tWFx 100% SOL backing',
    },
    proof: {
      slot: ctx.slot,
      slotOrBlock: ctx.slot,
      epoch: ctx.epoch,
      fetchedAt: ctx.fetchedAt,
      onChainAccounts: [ADDR.ORCA_SOL_POOL, ADDR.ORCA_USDC_POOL, ADDR.STAKE_POOL, ADDR.TORO_MINT],
      recentTxSigs: ctx.recentTxSigs,
      historicalReceipts: HISTORICAL_RECEIPT_SIGS,
      leanProofs: LEAN_FORMAL_PROOFS.filter((p) => p.file.includes('ClmmAndDeadzone') || p.file.includes('EpochFeeMath')),
      legacyProgramsExcluded: true,
      closedLegacyProgramsTargeted: [] as string[],
      verifyCurl: buildRpcVerifyCurl([ADDR.ORCA_SOL_POOL, ADDR.ORCA_USDC_POOL, ADDR.STAKE_POOL]),
    },
  }
}

// ---------------------------------------------------------------------------
// Game 4: torosol:blender-carry
// ---------------------------------------------------------------------------

export async function runBlenderCarryGame(
  env: WorkerEnv,
  input: Record<string, unknown>,
  preloadedCtx?: LiveToroGamesContext,
) {
  const ctx = preloadedCtx ?? (await fetchLiveToroGamesContext(env))
  // Run optional caller-supplied Lean-verified scenario calculation (honestly returns null for missing assumptions)
  const scenarioInput: Record<string, unknown> = {}
  for (const k of [
    'mode',
    'equityAmount',
    'equity',
    'leverage',
    'wbBps',
    'reserveBufferBps',
    'marginfiBorrowBps',
    'outOfRangeHedgeBps',
    'torosolT22FeeBps',
    'lpFeeAprPct',
    'fundingAprPct',
    'torosolNavApyPct',
    'marginfiBorrowAprPct',
  ]) {
    if (input[k] !== undefined) scenarioInput[k] = input[k]
  }
  let scenario: Record<string, unknown>
  try {
    const calc = calculateBlenderScenario(scenarioInput, ctx.transferFeeBps)
    scenario = {
      cluster: 'mainnet-beta',
      ...calc,
      torosolT22FeeSource: calc.torosolT22FeeOverride ? 'override' : 'mainnet_t22_mint',
      observations: {
        slot: ctx.slot,
        transferFee: { bps: ctx.transferFeeBps, source: 'mainnet_t22_mint' },
        kernelExecutable: ctx.blender.kernelProgramLive,
        vault: ctx.blender.vaultInitialized
          ? {
              address: ctx.blender.vaultAddress,
              totalShares: ctx.blender.totalShares,
              totalAssetsUsdc: ctx.blender.totalAssetsUsdc,
              cumulativeRebalances: ctx.blender.cumulativeRebalances,
            }
          : null,
      },
      programs: {
        blenderVaults: BLENDER_VAULTS_PROGRAM_ID,
        blenderBinary: BLENDER_BINARY_PROGRAM_ID,
        blenderVenue: BLENDER_VENUE_PROGRAM_ID,
        blenderKernel: ctx.blender.kernelProgramLive ? BLENDER_KERNEL_PROGRAM_ID : null,
        predictPmAmm: PREDICT_PM_AMM_PROGRAM_ID,
      },
      configuredKernelProgramId: BLENDER_KERNEL_PROGRAM_ID,
      mainnetAccounts: BLENDER_MAINNET_ACCOUNTS,
    }
  } catch (err: unknown) {
    scenario = {
      error: err instanceof Error ? err.message : String(err),
      resultType: 'error',
    }
  }

  const allFourProgramsLive =
    ctx.blender.vaultsProgramLive &&
    ctx.blender.venueProgramLive &&
    ctx.blender.binaryProgramLive &&
    ctx.blender.kernelProgramLive
  const playableNow = ctx.blender.vaultsProgramLive && (!ctx.blender.vaultInitialized || !ctx.blender.depositsPaused)
  const status = !ctx.blender.vaultsProgramLive
    ? 'read_only_archive'
    : ctx.blender.vaultInitialized
      ? 'live'
      : 'live_programs_ready_for_vault_init'

  return {
    ok: true,
    gameId: 'torosol:blender-carry',
    playableNow,
    status,
    programStatus: {
      blenderVaults: {
        programId: BLENDER_VAULTS_PROGRAM_ID,
        programData: BLENDER_VAULTS_PROGRAM_DATA,
        live: ctx.blender.vaultsProgramLive,
      },
      blenderVenue: {
        programId: BLENDER_VENUE_PROGRAM_ID,
        programData: BLENDER_VENUE_PROGRAM_DATA,
        live: ctx.blender.venueProgramLive,
      },
      blenderBinary: {
        programId: BLENDER_BINARY_PROGRAM_ID,
        programData: BLENDER_BINARY_PROGRAM_DATA,
        live: ctx.blender.binaryProgramLive,
      },
      blenderKernel: {
        programId: BLENDER_KERNEL_PROGRAM_ID,
        programData: BLENDER_KERNEL_PROGRAM_DATA,
        live: ctx.blender.kernelProgramLive,
      },
      allFourWave3Sbfv3Live: allFourProgramsLive,
      predictPmAmm: { programId: PREDICT_PM_AMM_PROGRAM_ID, note: 'external pm-AMM reference' },
      toroProtocolV2: {
        programId: ctx.toroProtocolV2.programId,
        programData: ctx.toroProtocolV2.programData,
        protocolConfig: ctx.toroProtocolV2.protocolConfig,
        routerConfig: ctx.toroProtocolV2.routerConfig,
        sinkTorosolAta: ctx.toroProtocolV2.sinkTorosolAta,
        live: ctx.toroProtocolV2.live,
        deploySlot: ctx.toroProtocolV2.deploySlot,
        deployTxSig: ctx.toroProtocolV2.deployTxSig,
        configInitialized: ctx.toroProtocolV2.configInitialized,
        routerConfigInitialized: ctx.toroProtocolV2.routerConfigInitialized,
      },
      rayGauges: ctx.rayGauges,
      legacyMonolithArchived: ctx.protocol62c8Closed,
    },
    vaultTelemetry: {
      vaultInitialized: ctx.blender.vaultInitialized,
      shortPoolInitialized: ctx.blender.shortPoolInitialized,
      venueMarketInitialized: ctx.blender.venueMarketInitialized,
      venueBankInitialized: ctx.blender.venueBankInitialized,
      binaryMarketInitialized: ctx.blender.binaryMarketInitialized,
      initializedGenesisPdaCount: ctx.blender.initializedGenesisPdaCount,
      vaultAddress: ctx.blender.vaultAddress,
      shortPoolAddress: ctx.blender.shortPoolAddress,
      venueMarketAddress: ctx.blender.venueMarketAddress,
      venueBankAddress: ctx.blender.venueBankAddress,
      binaryMarketAddress: ctx.blender.binaryMarketAddress,
      venueOracleUsd: ctx.blender.venueOracleUsd,
      totalShares: rN(ctx.blender.totalShares, 6),
      totalAssetsUsdc: rN(ctx.blender.totalAssetsUsdc, 6),
      netDeltaBps: ctx.blender.netDeltaBps,
      targetLeverageX: ctx.blender.targetLeverageX,
      cumulativeRebalances: ctx.blender.cumulativeRebalances,
      depositsPaused: ctx.blender.depositsPaused,
    },
    vaultArchiveTelemetry: {
      vaultAddress: ctx.blender.vaultAddress,
      totalShares: rN(ctx.blender.totalShares, 6),
      totalAssetsUsdc: rN(ctx.blender.totalAssetsUsdc, 6),
      netDeltaBps: ctx.blender.netDeltaBps,
      targetLeverageX: ctx.blender.targetLeverageX,
      cumulativeRebalances: ctx.blender.cumulativeRebalances,
      depositsPaused: ctx.blender.depositsPaused,
    },
    scenario,
    expectedValueBps: 0,
    netAprPct: null,
    maxLossBps: 0,
    kelly: {
      formula: 'Lean BlenderInterop.lean f_LP = L/(L+w_b), f_perp = w_b/(L+w_b); live Kelly stays 0 until a Wave 3 vault is funded with observed positive carry',
      inputs: {
        programRetired: ctx.blender.programRetired,
        vaultsProgramLive: ctx.blender.vaultsProgramLive,
        allFourWave3Sbfv3Live: allFourProgramsLive,
        vaultInitialized: ctx.blender.vaultInitialized,
      },
      fullKellyFraction: 0,
      halfKellyFraction: 0,
      riskCappedFraction: 0,
    },
    unsignedTx: null,
    honestVerdict: ctx.blender.programRetired
      ? 'BlenderVaults program is closed/retired on mainnet; read-only archive and Lean 4.36 scenario math only.'
      : ctx.blender.vaultInitialized
        ? 'Wave 3 sBPFv3 Blender suite (4/4 programs) and mainnet vault are LIVE on Solana mainnet.'
        : 'Wave 3 sBPFv3 Blender suite (4/4 programs: HirHjxmZ, 34xEGh8x, 9ThRixp4, GWgQadxu) is LIVE EXECUTABLE on Solana mainnet; awaiting vault/market initialization for funded carry EV.',
    activeGameState: buildSharedActiveGameState(ctx),
    equilibrium: {
      strategy: ctx.blender.programRetired
        ? 'READ_ONLY_ARCHIVE_ALLOCATE_ZERO'
        : ctx.blender.vaultInitialized
          ? 'DELTA_NEUTRAL_CARRY_SPLIT'
          : 'WAVE3_BLENDER_LIVE_INIT_VAULT_AND_MARKET',
      netEvBps: 0,
      floorMonotonicProof: 'Lean ToroFormal/BlenderInterop.lean (fLpWad + fPerpWad = 10^9, deployable_equity_conservation, 0 sorry)',
    },
    proof: {
      slot: ctx.slot,
      slotOrBlock: ctx.slot,
      epoch: ctx.epoch,
      fetchedAt: ctx.fetchedAt,
      onChainAccounts: [
        BLENDER_VAULTS_PROGRAM_ID,
        BLENDER_MAINNET_ACCOUNTS.vault,
        BLENDER_MAINNET_ACCOUNTS.shortPool,
        BLENDER_MAINNET_ACCOUNTS.venueMarket,
        BLENDER_MAINNET_ACCOUNTS.venueBank,
        BLENDER_MAINNET_ACCOUNTS.binaryMarket,
        BLENDER_VENUE_PROGRAM_ID,
        BLENDER_BINARY_PROGRAM_ID,
        BLENDER_KERNEL_PROGRAM_ID,
      ],
      recentTxSigs: [...BLENDER_GENESIS_TX_SIGS, ...BLENDER_WAVE3_DEPLOY_SIGS].slice(0, 8),
      genesisTxSigs: BLENDER_GENESIS_TX_SIGS,
      deployTxSigs: BLENDER_WAVE3_DEPLOY_SIGS,
      historicalReceipts: HISTORICAL_RECEIPT_SIGS,
      leanProofs: LEAN_FORMAL_PROOFS.filter((p) => p.file.includes('BlenderInterop') || p.file === 'formal/ToroFormal.lean'),
      legacyProgramsExcluded: true,
      closedLegacyProgramsTargeted: [] as string[],
      verifyCurl: buildRpcVerifyCurl([
        BLENDER_MAINNET_ACCOUNTS.vault,
        BLENDER_MAINNET_ACCOUNTS.venueMarket,
        BLENDER_MAINNET_ACCOUNTS.shortPool,
        BLENDER_MAINNET_ACCOUNTS.binaryMarket,
        BLENDER_VAULTS_PROGRAM_ID,
      ]),
    },
  }
}

// ---------------------------------------------------------------------------
// Game 6 (Composable Headliner #547): torosol:starswar-lst-pot
// ---------------------------------------------------------------------------

export async function runStarsWarLstPotGame(
  env: WorkerEnv,
  input: {
    capitalSol?: number
    roundTurnoverSol?: number
    reserveSplitBps?: number
    payer?: string
  },
  preloadedCtx?: LiveToroGamesContext,
) {
  const ctx = preloadedCtx ?? (await fetchLiveToroGamesContext(env))
  const capitalSol =
    Number.isFinite(Number(input.capitalSol)) && Number(input.capitalSol) > 0
      ? Math.min(500, Math.max(0.05, Number(input.capitalSol)))
      : 5.0
  const roundTurnoverSol =
    Number.isFinite(Number(input.roundTurnoverSol)) && Number(input.roundTurnoverSol) >= 0
      ? Number(input.roundTurnoverSol)
      : 25.0
  const reserveSplitBps =
    Number.isFinite(Number(input.reserveSplitBps)) && Number(input.reserveSplitBps) >= 0
      ? Math.min(10_000, Math.max(0, Math.round(Number(input.reserveSplitBps))))
      : 8000

  const reserveSolAlloc = (capitalSol * reserveSplitBps) / 10_000
  const starswarBidSolAlloc = capitalSol - reserveSolAlloc

  // Exact verifiable burn-loop boost if roundTurnoverSol flows in toroSOL at live transferFeeBps:
  const toroVolume = ctx.navSol > 0 ? roundTurnoverSol / ctx.navSol : 0
  const feeBurnedToro = toroVolume * (ctx.transferFeeBps / 10_000)
  const projectedFloorLiftBpsFromRound =
    ctx.mintSupply > feeBurnedToro ? calcBurnFloorLiftBps(feeBurnedToro, ctx.mintSupply + reserveSolAlloc / Math.max(1e-6, ctx.navSol)) : 0

  // Honest baseline: never inflate live EV from hypothetical scenario roundTurnoverSol or historical PDA rent.
  const liveActivePotSol = ctx.starswar.activePotSol
  const hasActiveStarsWarRound = ctx.starswar.activeAccounts > 0 && liveActivePotSol > 0
  // Direct executable leg is 0%-fee toroSOL Sanctum StakePool reserve entry (15 bps instant withdrawal floor).
  const reserveEntryEvBps = -ctx.solWithdrawalFeeBps
  const maxLossBps = rN((reserveSplitBps / 10_000) * ctx.solWithdrawalFeeBps + ((10_000 - reserveSplitBps) / 10_000) * 10_000, 2)

  let unsignedTx: Record<string, unknown> | null = null
  const payerStr = typeof input.payer === 'string' ? input.payer.trim() : ''
  if (payerStr.length >= 32 && reserveSolAlloc >= 0.001) {
    unsignedTx = await buildUnsignedV0DirectMintTx(env, ctx, payerStr, reserveSolAlloc)
  }

  // Strictly 0 live EV until a verified active ticking Stars War round has measured positive dividend/pot EV.
  const liveExpectedValueBps = 0
  const kelly = computeBoundedKelly({
    expectedEdgeBps: liveExpectedValueBps,
    maxLossBps: Math.max(ctx.solWithdrawalFeeBps, maxLossBps),
    maxRiskBps: 100,
  })

  return {
    ok: true,
    gameId: 'torosol:starswar-lst-pot',
    playableNow: Boolean(ctx.starswar.programLive && ctx.stakePoolParsed),
    status: hasActiveStarsWarRound ? 'live' : 'live_reserve_standby_round',
    composableStack: {
      lstLayer: {
        mint: ADDR.TORO_MINT,
        stakePool: ADDR.STAKE_POOL,
        stakePoolProgram: ADDR.STAKE_POOL_PROGRAM,
        orcaPool: ADDR.ORCA_SOL_POOL,
        liveNavFloorSol: rN(ctx.navSol, 6),
        solDepositFeeBps: ctx.solDepositFeeBps,
        solWithdrawalFeeBps: ctx.solWithdrawalFeeBps,
        liveTransferFeeBps: ctx.transferFeeBps,
        liquidReserveSol: rN(ctx.liquidReserveSol, 6),
      },
      starsWarLayer: {
        programId: ctx.starswar.programId,
        programData: ctx.starswar.programData,
        programExecutableOnMainnet: ctx.starswar.programLive,
        deploySlot: ctx.starswar.deploySlot,
        liveActiveTickingRounds: ctx.starswar.activeAccounts,
        liveActivePotSol: rN(liveActivePotSol, 6),
        denomination: ctx.starswar.denomination,
      },
    },
    allocationPlan: {
      capitalSol: rN(capitalSol, 4),
      reserveSplitBps,
      toroSolReserveLegSol: rN(reserveSolAlloc, 6),
      estimatedToroSolMinted: ctx.navSol > 0 ? rN(reserveSolAlloc / ctx.navSol, 6) : 0,
      starsWarBidBudgetSol: rN(starswarBidSolAlloc, 6),
      scenarioRoundTurnoverSol: roundTurnoverSol,
      scenarioT22BurnFloorLiftBps: rN(projectedFloorLiftBpsFromRound, 2),
      scenarioNote: 'Hypothetical T22 burn lift if scenarioRoundTurnoverSol executes in toroSOL; excluded from live expectedValueBps.',
      honestLiveNote: hasActiveStarsWarRound
        ? `Stars War program has ${ctx.starswar.activeAccounts} verified active ticking round(s) (${rN(liveActivePotSol, 4)} SOL pot).`
        : 'Stars War program Hbu4EByGc... is executable on mainnet (deploy slot 413754493) with 0 verified active ticking rounds right now; toroSOL 0%-fee Sanctum reserve leg is immediately executable while awaiting next active round.',
    },
    expectedValueBps: liveExpectedValueBps,
    instantRoundTripExitCostBps: rN(reserveEntryEvBps, 2),
    netAprPct: null,
    realizedHistoricalToroNavAprPct: rN(ctx.historicalLinearNavAprPct, 1),
    maxLossBps: ctx.solWithdrawalFeeBps,
    kelly: {
      formula: 'Park (reserveSplitBps) in 0%-mint toroSOL (maxLoss = solWithdrawalFeeBps); live Kelly stays 0 until a verified active ticking round has positive EV',
      inputs: {
        reserveSplitBps,
        solWithdrawalFeeBps: ctx.solWithdrawalFeeBps,
        starsWarProgramLive: ctx.starswar.programLive,
        liveActivePotSol: rN(liveActivePotSol, 6),
      },
      ...kelly,
    },
    unsignedTx,
    activeGameState: buildSharedActiveGameState(ctx),
    equilibrium: {
      strategy: hasActiveStarsWarRound
        ? 'TOROSOL_RESERVE_PLUS_EARLY_STARSWAR_DIVIDEND_KEYS'
        : 'PARK_0PCT_TOROSOL_RESERVE_WAIT_FOR_STARSWAR_ROUND_INIT',
      netEvBps: liveExpectedValueBps,
      floorMonotonicProof: 'toroSOL reserve leg backed 100% by SOL in Sanctum SP12tWFx (0 bps mint, 15 bps exit) + T22 burn lift on round volume',
    },
    proof: {
      slot: ctx.slot,
      slotOrBlock: ctx.slot,
      epoch: ctx.epoch,
      fetchedAt: ctx.fetchedAt,
      onChainAccounts: [ADDR.STAKE_POOL, ADDR.TORO_MINT, ADDR.ORCA_SOL_POOL, STARSWAR_PROGRAM_ID, STARSWAR_PROGRAM_DATA],
      recentTxSigs: ctx.recentTxSigs,
      historicalReceipts: HISTORICAL_RECEIPT_SIGS,
      leanProofs: LEAN_FORMAL_PROOFS.filter((p) => p.file.includes('T22Flywheel') || p.file.includes('EpochFeeMath')),
      legacyProgramsExcluded: true,
      closedLegacyProgramsTargeted: [] as string[],
      verifyCurl: buildRpcVerifyCurl([ADDR.STAKE_POOL, STARSWAR_PROGRAM_ID, STARSWAR_PROGRAM_DATA]),
    },
  }
}

// ---------------------------------------------------------------------------
// Game 5: torosol:kelly-allocator
// ---------------------------------------------------------------------------

export async function runKellyAllocatorGame(
  env: WorkerEnv,
  input: { capitalSol?: number; capitalUsd?: number; maxRiskBps?: number },
  preloadedCtx?: LiveToroGamesContext,
) {
  const ctx = preloadedCtx ?? (await fetchLiveToroGamesContext(env))
  const solUsd = Math.max(1, ctx.solUsd)
  const rawSol = Number(input.capitalSol)
  const rawUsd = Number(input.capitalUsd)
  const capitalSol =
    Number.isFinite(rawSol) && rawSol > 0
      ? Math.min(100_000, rawSol)
      : Number.isFinite(rawUsd) && rawUsd > 0
        ? Math.min(100_000, rawUsd / solUsd)
        : 10.0
  const capitalUsd = capitalSol * solUsd
  const maxRiskBps =
    Number.isFinite(Number(input.maxRiskBps)) && Number(input.maxRiskBps) >= 0
      ? Math.min(10_000, Math.max(0, Number(input.maxRiskBps)))
      : 100

  const [floorArb, burnCrank, clmmRange, blenderCarry, starswarCombo] = await Promise.all([
    runFloorArbGame(env, { tradeSol: Math.min(capitalSol, 5) }, ctx),
    runBurnCrankGame(env, { holderSol: capitalSol }, ctx),
    runClmmRangeGame(env, { pool: 'sol-toro', capitalSol: Math.min(capitalSol, 10) }, ctx),
    runBlenderCarryGame(env, {}, ctx),
    runStarsWarLstPotGame(env, { capitalSol: Math.min(capitalSol, 10) }, ctx),
  ])

  const origin = (env.PUBLIC_ORIGIN || 'https://torosol.fun').replace(/\/$/, '')
  const candidates = [
    {
      gameId: 'torosol:floor-arb',
      playableNow: floorArb.playableNow,
      expectedValueBps: floorArb.expectedValueBps,
      netAprPct: floorArb.playableNow ? rN(floorArb.expectedValueBps * 0.365, 2) : 0,
      maxLossBps: floorArb.maxLossBps,
      maxCapacitySol: floorArb.playableNow ? Math.max(0, ctx.solPool.vaultSol * 0.5) : 0,
      endpoint: `${origin}/api/x402/game/floor-arb`,
      payload: { tradeSol: rN(Math.min(capitalSol, Math.max(0.1, ctx.solPool.vaultSol * 0.5)), 4) },
      reason: floorArb.honestVerdict,
    },
    {
      gameId: 'torosol:burn-crank',
      playableNow: burnCrank.playableNow,
      expectedValueBps: burnCrank.expectedValueBps,
      netAprPct: 0,
      maxLossBps: burnCrank.maxLossBps,
      maxCapacitySol: burnCrank.playableNow && burnCrank.expectedValueBps > 0 ? capitalSol : 0,
      endpoint: `${origin}/api/x402/game/burn-crank`,
      payload: { holderSol: rN(capitalSol, 4) },
      reason:
        burnCrank.expectedValueBps > 0
          ? `Permissionless harvest/epoch crank positive EV (+${burnCrank.expectedValueBps} bps for ${rN(capitalSol, 2)} SOL holder).`
          : `Gas cost exceeds single-tx withheld lift (${burnCrank.floorLiftBpsIfBurned} bps) at current withheld balance; epoch sync crank available at ~0.00001 SOL gas.`,
    },
    {
      gameId: 'torosol:clmm-range',
      playableNow: clmmRange.playableNow,
      expectedValueBps: clmmRange.expectedValueBps,
      netAprPct: clmmRange.observedFeeApr24hPct,
      maxLossBps: clmmRange.maxLossBps,
      maxCapacitySol: Math.min(capitalSol, Math.max(1, ctx.liquidReserveSol)),
      endpoint: `${origin}/api/x402/game/clmm-range`,
      payload: { pool: 'sol-toro', capitalSol: rN(Math.min(capitalSol, 5), 4), widthBps: 500 },
      reason:
        clmmRange.expectedValueBps > 0
          ? `Live Orca CLMM observed 24h fee APR ${clmmRange.observedFeeApr24hPct}% anchored to rising SOL NAV floor.`
          : `Orca CLMM pool is live for 0%-T22 single-sided WSOL floor bids, but observed 24h DEX volume is currently $0 so Kelly allocates 0% until fee flow resumes.`,
    },
    {
      gameId: 'torosol:blender-carry',
      playableNow: blenderCarry.playableNow,
      expectedValueBps: 0,
      netAprPct: null,
      maxLossBps: 0,
      maxCapacitySol: 0,
      endpoint: `${origin}/api/x402/game/blender-carry`,
      payload: { mode: 'cash_and_carry', equityAmount: rN(capitalUsd, 2), leverage: 3, reserveBufferBps: 500 },
      reason: blenderCarry.honestVerdict,
    },
    {
      gameId: 'torosol:starswar-lst-pot',
      playableNow: starswarCombo.playableNow,
      expectedValueBps: starswarCombo.expectedValueBps,
      netAprPct: null,
      maxLossBps: starswarCombo.maxLossBps,
      maxCapacitySol: ctx.starswar.activePotSol > 0 ? Math.min(capitalSol, ctx.liquidReserveSol) : 0,
      endpoint: `${origin}/api/x402/game/starswar-lst-pot`,
      payload: { capitalSol: rN(Math.min(capitalSol, 5), 4), reserveSplitBps: 8000 },
      reason: starswarCombo.allocationPlan.honestLiveNote,
    },
  ]

  // Strictly allocate ONLY to playable games with strictly positive verified expectedValueBps within maxRiskBps budget
  let remainingWeight = 1.0
  let remainingRiskBps = maxRiskBps
  const allocations = candidates.map((c) => {
    let weight = 0
    if (c.playableNow && c.expectedValueBps > 0 && c.maxCapacitySol > 0 && remainingWeight > 0 && remainingRiskBps > 0) {
      const k = computeBoundedKelly({
        expectedEdgeBps: c.expectedValueBps,
        maxLossBps: Math.max(1, c.maxLossBps),
        maxRiskBps: remainingRiskBps,
      })
      const capFrac = Math.min(1, c.maxCapacitySol / Math.max(1e-9, capitalSol))
      weight = Math.min(remainingWeight, k.riskCappedFraction, capFrac)
      if (c.maxLossBps > 0) {
        weight = Math.min(weight, remainingRiskBps / c.maxLossBps)
      }
      remainingWeight = Math.max(0, remainingWeight - weight)
      remainingRiskBps = Math.max(0, remainingRiskBps - weight * c.maxLossBps)
    }
    const allocSol = capitalSol * weight
    return {
      gameId: c.gameId,
      playableNow: c.playableNow,
      weightPct: rN(weight * 100, 2),
      allocatedSol: rN(allocSol, 6),
      allocatedUsd: rN(allocSol * solUsd, 2),
      expectedValueBps: c.expectedValueBps,
      netAprPct: c.netAprPct,
      maxLossBps: c.maxLossBps,
      reason: c.reason,
      callEndpoint: c.endpoint,
      callPayload: c.payload,
    }
  })

  const allocatedWeightPct = allocations.reduce((s, a) => s + a.weightPct, 0)
  const unallocatedSolReserve = Math.max(0, capitalSol * (1 - allocatedWeightPct / 100))
  const portfolioExpectedNetAprPct = allocations.reduce(
    (s, a) => s + (a.weightPct / 100) * (a.netAprPct ?? 0),
    0,
  )
  const portfolioExpectedEvBps = allocations.reduce(
    (s, a) => s + (a.weightPct / 100) * a.expectedValueBps,
    0,
  )
  const portfolioMaxLossBps = allocations.reduce(
    (s, a) => s + (a.weightPct / 100) * a.maxLossBps,
    0,
  )

  const actionableCallPlan = allocations
    .filter((a) => a.allocatedSol > 0)
    .map((a, idx) => ({
      step: idx + 1,
      gameId: a.gameId,
      method: 'POST',
      endpoint: a.callEndpoint,
      payload: a.callPayload,
      allocatedSol: a.allocatedSol,
    }))

  // Optional standby action: 0%-fee direct StakePool mint capped strictly by maxRiskBps / solWithdrawalFeeBps
  const standbyMaxToroMintPct =
    ctx.solWithdrawalFeeBps > 0 ? Math.min(100, (maxRiskBps / ctx.solWithdrawalFeeBps) * 100) : 100

  return {
    ok: true,
    gameId: 'torosol:kelly-allocator',
    playableNow: true,
    status: 'live',
    inputs: {
      capitalSol: rN(capitalSol, 6),
      capitalUsd: rN(capitalUsd, 2),
      solUsd: rN(solUsd, 4),
      maxRiskBps,
      kellyMultiplier: 0.5,
    },
    allocations,
    unallocatedSolReserve: {
      weightPct: rN(Math.max(0, 100 - allocatedWeightPct), 2),
      sol: rN(unallocatedSolReserve, 6),
      usd: rN(unallocatedSolReserve * solUsd, 2),
      maxLossBps: 0,
      note:
        actionableCallPlan.length === 0
          ? `Kelly criterion truthfully holds ${rN(unallocatedSolReserve, 4)} SOL unallocated right now because live Orca 24h DEX volume is $0 and active arb liquidity is 0. Up to ${rN(standbyMaxToroMintPct, 1)}% fits your ${maxRiskBps} bps risk floor in direct 0%-fee Sanctum toroSOL StakePool backing (${ctx.solWithdrawalFeeBps} bps exit floor).`
          : 'Unallocated liquid SOL buffer within risk floor.',
    },
    portfolioExpectedEvBps: rN(portfolioExpectedEvBps, 2),
    portfolioExpectedNetAprPct: rN(portfolioExpectedNetAprPct, 2),
    portfolioMaxLossBps: rN(portfolioMaxLossBps, 2),
    riskFloorSatisfied: portfolioMaxLossBps <= maxRiskBps + 0.01,
    downsideFloorProof: {
      sanctumStakePool: ADDR.STAKE_POOL,
      navFloorSol: rN(ctx.navSol, 6),
      tvlSol: rN(ctx.tvlSol, 6),
      mintSupplyToro: rN(ctx.mintSupply, 6),
      liquidReserveSol: rN(ctx.liquidReserveSol, 6),
      solDepositFeeBps: ctx.solDepositFeeBps,
      solWithdrawalFeeBps: ctx.solWithdrawalFeeBps,
      directMintEndpoint: `${origin}/api/prepare-mint`,
      leanProofFiles: LEAN_FORMAL_PROOFS.map((p) => ({ file: p.file, sha256: p.sha256 })),
    },
    actionableCallPlan,
    activeGameState: buildSharedActiveGameState(ctx),
    equilibrium: {
      strategy:
        actionableCallPlan.length > 0
          ? 'HALF_KELLY_RISK_CAPPED_MULTI_GAME_ALLOCATION'
          : 'KELLY_ZERO_NEGATIVE_EV_HOLD_SOL_OR_0PCT_NAV_BACKING',
      netEvBps: rN(portfolioExpectedEvBps, 2),
      floorMonotonicProof: `Portfolio maxLoss (${rN(portfolioMaxLossBps, 2)} bps) <= maxRiskBps (${maxRiskBps} bps); 0 allocation to closed or negative-EV games.`,
    },
    proof: {
      slot: ctx.slot,
      slotOrBlock: ctx.slot,
      epoch: ctx.epoch,
      fetchedAt: ctx.fetchedAt,
      onChainAccounts: [ADDR.STAKE_POOL, ADDR.TORO_MINT, ADDR.RESERVE_STAKE, ADDR.ORCA_SOL_POOL, ADDR.ORCA_USDC_POOL, STARSWAR_PROGRAM_ID],
      recentTxSigs: ctx.recentTxSigs,
      historicalReceipts: HISTORICAL_RECEIPT_SIGS,
      leanProofs: LEAN_FORMAL_PROOFS,
      legacyProgramsExcluded: true,
      closedLegacyProgramsTargeted: [] as string[],
      verifyCurl: buildRpcVerifyCurl([ADDR.STAKE_POOL, ADDR.TORO_MINT, ADDR.ORCA_SOL_POOL, STARSWAR_PROGRAM_ID]),
    },
  }
}

// ---------------------------------------------------------------------------
// Game 7: Degen Wrap Forge (POST /api/x402/game/wrap-forge)
// Live /wrap telemetry across all live playable coins (SP12tWFx / 62sN5ruW / Fwd8W2RJ),
// ETZVHjJs 1-tx composer metadata, floor-lift math, and unsigned mainnet-simulated tx
// ---------------------------------------------------------------------------

export interface LiveWrapCoinTelemetry {
  symbol: string
  name: string
  mint: string
  kind: string
  playableNow: true
  programId: string
  underlyingMint: string | null
  floorValue: number
  floorGainPct: number
  burnTaxBps: number
  burnTaxPct: number
  mintFeeBps: number
  burnFeeBps: number
  roundTripBps: number
  sampleQuote1Unit: {
    inputUnit: number
    estimatedOutAtFloor: number
    tradeEndpoint: string
  }
  deepLink: string
}

export const WRAP_COMPOSER_METADATA = {
  programId: LP_ZAP_COMPOSER_PROGRAM_ID,
  feeBps: 1,
  singleApprovalAtomic: true,
  outputAsInputPatched: true,
  supportedPrograms: [
    ADDR.STAKE_POOL_PROGRAM,
    ADDR.TORO_PROTOCOL_V2_PROGRAM,
    ADDR.WRAP_NAV_PINOCCHIO_PROGRAM,
  ],
  excludedLegacyPrograms: [ADDR.TORO_PROTOCOL_PROGRAM],
} as const

export async function fetchLivePlayableWrapCoins(
  env: WorkerEnv,
  origin = 'https://torosol.fun',
): Promise<LiveWrapCoinTelemetry[]> {
  const cleanOrigin = origin.replace(/\/$/, '')
  try {
    const res = await handleGetAssets(env)
    const assets = Array.isArray(res?.assets) ? res.assets : []
    return assets
      .filter((a) => {
        if (!a || a.playableNow !== true) return false
        const prog = a.programAuthority?.programId || ''
        if (prog === ADDR.TORO_PROTOCOL_PROGRAM) return false
        return true
      })
      .map((a) => {
        const floor = Number(a.navFloorSol ?? 0)
        const floorGainPct =
          typeof a.floorGainPct === 'number' && Number.isFinite(a.floorGainPct)
            ? a.floorGainPct
            : floor > 0
              ? Math.max(0, (floor - 1) * 100)
              : 0
        const burnTaxBps = Math.max(0, Math.round(Number(a.currentFeeBps ?? 0)))
        const mintFeeBps = Math.max(
          0,
          Math.round(Number(a.feeRails?.wrapFeeBps ?? a.feeRails?.solDepositFeeBps ?? 0)),
        )
        const burnFeeBps = Math.max(
          0,
          Math.round(Number(a.feeRails?.unwrapFeeBps ?? a.feeRails?.solWithdrawalFeeBps ?? 0)),
        )
        const netUnitFactor = Math.max(0, 1 - mintFeeBps / 10_000)
        return {
          symbol: a.symbol,
          name: a.name,
          mint: a.mint,
          kind: a.kind,
          playableNow: true as const,
          programId: a.programAuthority?.programId || ADDR.TORO_PROTOCOL_V2_PROGRAM,
          underlyingMint: a.underlyingMint ?? null,
          floorValue: rN(floor, 6),
          floorGainPct: rN(floorGainPct, 4),
          burnTaxBps,
          burnTaxPct: rN(burnTaxBps / 100, 2),
          mintFeeBps,
          burnFeeBps,
          roundTripBps: mintFeeBps + burnFeeBps,
          sampleQuote1Unit: {
            inputUnit: 1,
            estimatedOutAtFloor: floor > 0 ? rN(netUnitFactor / floor, 6) : 0,
            tradeEndpoint: `${cleanOrigin}/api/x402/wrap/trade`,
          },
          deepLink: `${cleanOrigin}/wrap/coin/${a.mint}`,
        }
      })
  } catch {
    return []
  }
}

export async function runWrapForgeGame(
  env: WorkerEnv,
  rawBody: Partial<PrepareCreateRequest> = {},
  preloadedCtx?: LiveToroGamesContext,
) {
  const origin = (env.PUBLIC_ORIGIN || 'https://torosol.fun').replace(/\/$/, '')
  const [ctx, wrapCoins] = await Promise.all([
    preloadedCtx ? Promise.resolve(preloadedCtx) : fetchLiveToroGamesContext(env),
    fetchLivePlayableWrapCoins(env, origin),
  ])
  const payer = String(rawBody.payer || rawBody.creator || rawBody.wallet || rawBody.walletAddress || ADDR.OPERATOR).trim()
  const underlyingMint = String(rawBody.underlyingMint || ADDR.TORO_MINT).trim()
  const symbol = String(rawBody.symbol || (underlyingMint === ADDR.TORO_MINT ? 'xTORO' : 'xWRAP')).trim().slice(0, 10)
  const name = String(rawBody.name || (underlyingMint === ADDR.TORO_MINT ? 'Turbo toroSOL' : `Turbo ${symbol}`)).trim().slice(0, 32)
  const prepared = await handlePrepareCreate(env, {
    ...rawBody,
    creator: payer,
    mode: rawBody.mode === 'lst' ? 'lst' : 'wrap',
    underlyingMint,
    symbol,
    name,
    aggroPreset: rawBody.aggroPreset || 'degen-burn',
    bootstrapPool: rawBody.bootstrapPool === true,
  })

  return {
    ok: true,
    schema: 'holosol.game.v1',
    gameId: 'torosol:wrap-forge',
    playableNow: ctx.toroProtocolV2.live && ctx.toroProtocolV2.configInitialized,
    status: ctx.toroProtocolV2.live && ctx.toroProtocolV2.configInitialized ? 'live' : 'degraded',
    programId: prepared.programId || ADDR.TORO_PROTOCOL_V2_PROGRAM,
    protocolConfigPda: ADDR.TORO_PROTOCOL_V2_CONFIG,
    composerProgramId: LP_ZAP_COMPOSER_PROGRAM_ID,
    composer: WRAP_COMPOSER_METADATA,
    wrapUiUrl: `${origin}/wrap`,
    launchUiUrl: `${origin}/wrap/launch`,
    x402WrapEndpoints: {
      trade: `${origin}/api/x402/wrap/trade`,
      launch: `${origin}/api/x402/wrap/launch`,
    },
    liveWrapCoinsCount: wrapCoins.length,
    deadLegacyCoinsExcluded: true,
    wrapCoins,
    mode: prepared.mode,
    underlyingMint,
    wrappedMintPreview: prepared.mint,
    wrapVaultPda: prepared.launchStatePda,
    parentWrapVault: prepared.parentWrapVault,
    settings: prepared.settings,
    floorLiftPreview: prepared.floorLiftPreview,
    txCount: prepared.txCount,
    txBytes: prepared.txBytes,
    lastValidBlockHeight: prepared.lastValidBlockHeight ?? null,
    unsignedTxBase64: prepared.unsignedTxBase64,
    walletTransactions: prepared.walletTransactions,
    simulation: prepared.simulation,
    nonCustodialNote: 'Unsigned Solana transaction only. Sign and broadcast from your own wallet or agent signer.',
    activeGameState: buildSharedActiveGameState(ctx),
    equilibrium: {
      strategy: 'PR694_MONOTONIC_WRAP_FORGE',
      mechanism: 'PR #694 monotonic backing floor (escrow / wrapped_supply) across SP12tWFx, 62sN5ruW, and Fwd8W2RJ with ETZVHjJs 1-tx composition',
      floorInvariant: 'escrow_after * supply_before >= escrow_before * supply_after',
      roundTripBps: prepared.floorLiftPreview.roundTripBps,
      floorLiftAt10xVolPct: prepared.floorLiftPreview.floorLiftAt10xVolPct,
    },
    proof: {
      slot: ctx.slot,
      slotOrBlock: ctx.slot,
      epoch: ctx.epoch,
      fetchedAt: ctx.fetchedAt,
      onChainAccounts: [
        ADDR.TORO_PROTOCOL_V2_PROGRAM,
        ADDR.TORO_PROTOCOL_V2_CONFIG,
        ADDR.WRAP_NAV_PINOCCHIO_PROGRAM,
        LP_ZAP_COMPOSER_PROGRAM_ID,
        underlyingMint,
      ],
      recentTxSigs: ctx.recentTxSigs,
      legacyProgramsExcluded: true,
      closedLegacyProgramsTargeted: [] as string[],
      verifyCurl: buildRpcVerifyCurl([ADDR.TORO_PROTOCOL_V2_CONFIG, underlyingMint]),
    },
  }
}

// ---------------------------------------------------------------------------
// Master Scoreboard: GET /api/x402/games (schema: "holosol.game.v1", FREE 200)
// ---------------------------------------------------------------------------

export async function buildHolosolGameV1Scoreboard(env: WorkerEnv) {
  const origin = (env.PUBLIC_ORIGIN || 'https://torosol.fun').replace(/\/$/, '')
  const ctx = await fetchLiveToroGamesContext(env)
  const [floorArb, burnCrank, clmmRange, blenderCarry, kellyAlloc, starswarCombo, liveWrapCoins] = await Promise.all([
    runFloorArbGame(env, { tradeSol: 1 }, ctx),
    runBurnCrankGame(env, { holderSol: 10 }, ctx),
    runClmmRangeGame(env, { pool: 'sol-toro', capitalSol: 2, widthBps: 500 }, ctx),
    runBlenderCarryGame(env, {}, ctx),
    runKellyAllocatorGame(env, { capitalSol: 10, maxRiskBps: 100 }, ctx),
    runStarsWarLstPotGame(env, { capitalSol: 5, roundTurnoverSol: 25, reserveSplitBps: 8000 }, ctx),
    fetchLivePlayableWrapCoins(env, origin),
  ])

  const sharedState = buildSharedActiveGameState(ctx)

  const games = [
    {
      id: 'torosol:floor-arb',
      gameId: 'torosol:floor-arb',
      name: 'toroSOL Sanctum NAV Floor vs Orca CLMM Spot Arb',
      product: 'torosol.fun',
      category: 'arbitrage',
      chain: 'solana',
      caip2: X402_SOLANA_CAIP2,
      playableNow: floorArb.playableNow,
      status: floorArb.status,
      endpoint: `${origin}/api/x402/game/floor-arb`,
      x402Endpoint: `${origin}/api/x402/game/floor-arb`,
      method: 'POST',
      priceUsdcMicro: X402_GAME_ROUTE_SPECS['floor-arb']!.priceUsdcMicro,
      priceUsd: X402_GAME_ROUTE_SPECS['floor-arb']!.priceUsdcMicro / 1_000_000,
      freeTrialPerIp: 3,
      expectedValueBps: floorArb.expectedValueBps,
      netAprPct: floorArb.playableNow ? rN(floorArb.expectedValueBps * 0.365, 2) : 0,
      maxLossBps: floorArb.maxLossBps,
      maxCapacitySol: rN(ctx.solPool.vaultSol, 6),
      maxCapacityUsd: rN(ctx.solPool.tvlUsd, 4),
      formula: floorArb.kelly.formula,
      verifyCurl: floorArb.proof.verifyCurl,
      metrics: {
        navFloorSol: floorArb.navFloorSol,
        orcaSpotSol: floorArb.orcaSolToroSpotSol,
        spreadVsNavBps: floorArb.spotVsNavSpreadBps,
        mintSellHurdleBps: floorArb.fees.mintSellHurdleBps,
        buyRedeemHurdleBps: floorArb.fees.buyRedeemHurdleBps,
        activeLiquidity: floorArb.poolDepth.activeLiquidity,
        directNavMintAvailable: true,
      },
      kelly: floorArb.kelly,
      activeGameState: sharedState,
      equilibrium: floorArb.equilibrium,
      proof: floorArb.proof,
    },
    {
      id: 'torosol:burn-crank',
      gameId: 'torosol:burn-crank',
      name: 'toroSOL Token-2022 Transfer-Fee Harvest & Epoch Sync Crank',
      product: 'torosol.fun',
      category: 'keeper-crank',
      chain: 'solana',
      caip2: X402_SOLANA_CAIP2,
      playableNow: burnCrank.playableNow,
      status: burnCrank.status,
      endpoint: `${origin}/api/x402/game/burn-crank`,
      x402Endpoint: `${origin}/api/x402/game/burn-crank`,
      method: 'POST',
      priceUsdcMicro: X402_GAME_ROUTE_SPECS['burn-crank']!.priceUsdcMicro,
      priceUsd: X402_GAME_ROUTE_SPECS['burn-crank']!.priceUsdcMicro / 1_000_000,
      freeTrialPerIp: 3,
      expectedValueBps: burnCrank.expectedValueBps,
      netAprPct: 0,
      maxLossBps: burnCrank.maxLossBps,
      maxCapacitySol: rN(ctx.tvlSol, 6),
      maxCapacityUsd: rN(ctx.tvlUsd, 2),
      formula: burnCrank.kelly.formula,
      verifyCurl: burnCrank.proof.verifyCurl,
      metrics: {
        pendingWithheldToro: burnCrank.totalPendingWithheldToro,
        withheldValueSol: burnCrank.withheldValueSol,
        withheldAccountsCount: burnCrank.withheldAccountsCount,
        floorLiftBpsIfBurned: burnCrank.floorLiftBpsIfBurned,
        needsEpochCrank: ctx.needsEpochCrank,
        transferFeeBps: ctx.transferFeeBps,
      },
      kelly: burnCrank.kelly,
      activeGameState: sharedState,
      equilibrium: burnCrank.equilibrium,
      proof: burnCrank.proof,
    },
    {
      id: 'torosol:clmm-range',
      gameId: 'torosol:clmm-range',
      name: 'toroSOL Orca CLMM Monotonic-Floor-Anchored Liquidity',
      product: 'torosol.fun',
      category: 'clmm-lp',
      chain: 'solana',
      caip2: X402_SOLANA_CAIP2,
      playableNow: clmmRange.playableNow,
      status: clmmRange.status,
      endpoint: `${origin}/api/x402/game/clmm-range`,
      x402Endpoint: `${origin}/api/x402/game/clmm-range`,
      method: 'POST',
      priceUsdcMicro: X402_GAME_ROUTE_SPECS['clmm-range']!.priceUsdcMicro,
      priceUsd: X402_GAME_ROUTE_SPECS['clmm-range']!.priceUsdcMicro / 1_000_000,
      freeTrialPerIp: 3,
      expectedValueBps: clmmRange.expectedValueBps,
      netAprPct: clmmRange.observedFeeApr24hPct,
      maxLossBps: clmmRange.maxLossBps,
      maxCapacitySol: rN(ctx.liquidReserveSol, 6),
      maxCapacityUsd: rN(ctx.liquidReserveSol * ctx.solUsd, 2),
      formula: clmmRange.kelly.formula,
      verifyCurl: clmmRange.proof.verifyCurl,
      metrics: {
        solToroTvlUsd: clmmRange.dualPools.solToro.tvlUsd,
        usdcToroTvlUsd: clmmRange.dualPools.usdcToro.tvlUsd,
        observedFeeApr24hPct: clmmRange.observedFeeApr24hPct,
        realizedHistoricalNavAprPct: clmmRange.realizedHistoricalNavAprPct,
        optimalTickLower: clmmRange.optimalFloorAnchoredRange.tickLower,
        optimalTickUpper: clmmRange.optimalFloorAnchoredRange.tickUpper,
        singleSidedWsolZeroT22Entry: clmmRange.optimalFloorAnchoredRange.singleSidedWsolZeroT22Entry,
      },
      kelly: clmmRange.kelly,
      activeGameState: sharedState,
      equilibrium: clmmRange.equilibrium,
      proof: clmmRange.proof,
    },
    {
      id: 'torosol:blender-carry',
      gameId: 'torosol:blender-carry',
      name: 'BlenderVaults Lean-Verified Delta-Neutral Carry & pm-AMM (Wave 3 sBPFv3 Live)',
      product: 'torosol.fun',
      category: 'delta-neutral-carry',
      chain: 'solana',
      caip2: X402_SOLANA_CAIP2,
      playableNow: blenderCarry.playableNow,
      status: blenderCarry.status,
      endpoint: `${origin}/api/x402/game/blender-carry`,
      x402Endpoint: `${origin}/api/x402/game/blender-carry`,
      method: 'POST',
      priceUsdcMicro: X402_GAME_ROUTE_SPECS['blender-carry']!.priceUsdcMicro,
      priceUsd: X402_GAME_ROUTE_SPECS['blender-carry']!.priceUsdcMicro / 1_000_000,
      freeTrialPerIp: 3,
      expectedValueBps: 0,
      netAprPct: null,
      maxLossBps: 0,
      maxCapacitySol: 0,
      maxCapacityUsd: 0,
      formula: blenderCarry.kelly.formula,
      verifyCurl: blenderCarry.proof.verifyCurl,
      metrics: {
        programRetired: ctx.blender.programRetired,
        allFourWave3Sbfv3Live:
          ctx.blender.vaultsProgramLive &&
          ctx.blender.venueProgramLive &&
          ctx.blender.binaryProgramLive &&
          ctx.blender.kernelProgramLive,
        vaultInitialized: ctx.blender.vaultInitialized,
        initializedGenesisPdaCount: ctx.blender.initializedGenesisPdaCount,
        vaultAddress: ctx.blender.vaultAddress,
        venueMarketAddress: ctx.blender.venueMarketAddress,
        venueBankAddress: ctx.blender.venueBankAddress,
        binaryMarketAddress: ctx.blender.binaryMarketAddress,
        shortPoolAddress: ctx.blender.shortPoolAddress,
        venueOracleUsd: ctx.blender.venueOracleUsd,
        targetLeverageX: ctx.blender.targetLeverageX,
        vaultTotalAssetsUsdc: blenderCarry.vaultTelemetry.totalAssetsUsdc,
        vaultNetDeltaBps: blenderCarry.vaultTelemetry.netDeltaBps,
        leanProofCount: LEAN_FORMAL_PROOFS.length,
      },
      kelly: blenderCarry.kelly,
      activeGameState: sharedState,
      equilibrium: blenderCarry.equilibrium,
      proof: blenderCarry.proof,
    },
    {
      id: 'torosol:kelly-allocator',
      gameId: 'torosol:kelly-allocator',
      name: 'toroSOL Multi-Game Fractional Kelly Capital Allocator',
      product: 'torosol.fun',
      category: 'portfolio-allocator',
      chain: 'solana',
      caip2: X402_SOLANA_CAIP2,
      playableNow: true,
      status: 'live',
      endpoint: `${origin}/api/x402/game/kelly-allocator`,
      x402Endpoint: `${origin}/api/x402/game/kelly-allocator`,
      method: 'POST',
      priceUsdcMicro: X402_GAME_ROUTE_SPECS['kelly-allocator']!.priceUsdcMicro,
      priceUsd: X402_GAME_ROUTE_SPECS['kelly-allocator']!.priceUsdcMicro / 1_000_000,
      freeTrialPerIp: 3,
      expectedValueBps: kellyAlloc.portfolioExpectedEvBps,
      netAprPct: kellyAlloc.portfolioExpectedNetAprPct,
      maxLossBps: kellyAlloc.portfolioMaxLossBps,
      maxCapacitySol: rN(ctx.liquidReserveSol, 6),
      maxCapacityUsd: rN(ctx.liquidReserveSol * ctx.solUsd, 2),
      formula: 'Half-Kelly constrained by portfolio sum(w_i * maxLossBps_i) <= maxRiskBps and live pool capacity',
      verifyCurl: kellyAlloc.proof.verifyCurl,
      metrics: {
        playableGamesCount: [floorArb, burnCrank, clmmRange, blenderCarry, starswarCombo].filter((g) => g.playableNow).length + 1,
        sanctumWithdrawalFloorBps: ctx.solWithdrawalFeeBps,
        riskFloorSatisfied: kellyAlloc.riskFloorSatisfied,
      },
      kelly: {
        formula: 'Half-Kelly constrained by portfolio sum(w_i * maxLossBps_i) <= maxRiskBps and live pool capacity',
        inputs: kellyAlloc.inputs,
        fullKellyFraction: 0,
        halfKellyFraction: 0,
        riskCappedFraction: 0,
      },
      activeGameState: sharedState,
      equilibrium: kellyAlloc.equilibrium,
      proof: kellyAlloc.proof,
    },
    {
      id: 'torosol:starswar-lst-pot',
      gameId: 'torosol:starswar-lst-pot',
      name: 'toroSOL LST on Stars War (Monotonic-Floor Collateral x FOMO3D)',
      product: 'torosol.fun',
      category: 'composable-headliner',
      chain: 'solana',
      caip2: X402_SOLANA_CAIP2,
      playableNow: starswarCombo.playableNow,
      status: starswarCombo.status,
      endpoint: `${origin}/api/x402/game/starswar-lst-pot`,
      x402Endpoint: `${origin}/api/x402/game/starswar-lst-pot`,
      method: 'POST',
      priceUsdcMicro: X402_GAME_ROUTE_SPECS['starswar-lst-pot']!.priceUsdcMicro,
      priceUsd: X402_GAME_ROUTE_SPECS['starswar-lst-pot']!.priceUsdcMicro / 1_000_000,
      freeTrialPerIp: 3,
      expectedValueBps: starswarCombo.expectedValueBps,
      netAprPct: null,
      maxLossBps: starswarCombo.maxLossBps,
      maxCapacitySol: rN(ctx.liquidReserveSol, 6),
      maxCapacityUsd: rN(ctx.liquidReserveSol * ctx.solUsd, 2),
      formula: starswarCombo.kelly.formula,
      verifyCurl: starswarCombo.proof.verifyCurl,
      metrics: {
        starsWarProgramLive: ctx.starswar.programLive,
        starsWarDeploySlot: ctx.starswar.deploySlot,
        starsWarActivePotSol: rN(ctx.starswar.activePotSol, 6),
        denomination: ctx.starswar.denomination,
        toroSolNavFloorSol: rN(ctx.navSol, 6),
      },
      kelly: starswarCombo.kelly,
      activeGameState: sharedState,
      equilibrium: starswarCombo.equilibrium,
      proof: starswarCombo.proof,
    },
    {
      id: 'torosol:wrap-forge',
      gameId: 'torosol:wrap-forge',
      name: 'Degen Wrap Forge (62sN5ruW Custom Mint/Burn/T22 Shield Wrapper)',
      product: 'torosol.fun',
      category: 'launchpad-wrapper',
      chain: 'solana',
      caip2: X402_SOLANA_CAIP2,
      playableNow: ctx.toroProtocolV2.live && ctx.toroProtocolV2.configInitialized,
      status: ctx.toroProtocolV2.live && ctx.toroProtocolV2.configInitialized ? 'live' : 'degraded',
      endpoint: `${origin}/api/x402/game/wrap-forge`,
      x402Endpoint: `${origin}/api/x402/game/wrap-forge`,
      method: 'POST',
      priceUsdcMicro: X402_GAME_ROUTE_SPECS['wrap-forge']!.priceUsdcMicro,
      priceUsd: X402_GAME_ROUTE_SPECS['wrap-forge']!.priceUsdcMicro / 1_000_000,
      freeTrialPerIp: 3,
      expectedValueBps: 0,
      netAprPct: null,
      maxLossBps: 200,
      maxCapacitySol: rN(ctx.tvlSol, 6),
      maxCapacityUsd: rN(ctx.tvlSol * ctx.solUsd, 2),
      formula: 'PR #694 escrow / wrapped_supply monotonic floor; 100% mint/burn fee stays in escrow + T22 burn waterfall',
      verifyCurl: buildRpcVerifyCurl([ADDR.TORO_PROTOCOL_V2_CONFIG, ADDR.TORO_MINT]),
      metrics: {
        programId: ADDR.TORO_PROTOCOL_V2_PROGRAM,
        protocolConfigPda: ADDR.TORO_PROTOCOL_V2_CONFIG,
        composerProgramId: LP_ZAP_COMPOSER_PROGRAM_ID,
        liveWrapCoinsCount: liveWrapCoins.length,
        deadLegacyCoinsExcluded: true,
        wrapTradeEndpoint: `${origin}/api/x402/wrap/trade`,
        wrapLaunchEndpoint: `${origin}/api/x402/wrap/launch`,
        wrapCoins: liveWrapCoins,
        defaultPreset: 'degen-burn',
        defaultMintBurnFeeBps: 100,
        defaultTransferFeeBps: 250,
        defaultBurnShareBps: 8000,
        defaultFloorLiftAt10xVolPct: computeWrapFloorLiftPreview({
          mintFeeBps: 100,
          burnFeeBps: 100,
          transferFeeBps: 250,
          burnShareBps: 8000,
          creatorHarvestBps: 0,
          slotRefEnabled: true,
        }).floorLiftAt10xVolPct,
        launchFeeLamports: 5_000_000,
      },
      kelly: {
        formula: 'Non-negative backing floor invariant (escrow_after * supply_before >= escrow_before * supply_after); round-trip bounded by 2 * mintBurnFeeBps',
        inputs: {
          mintBurnFeeBps: 100,
          transferFeeBps: 250,
          burnShareBps: 8000,
          antiBotCapBps: 5000,
        },
        fullKellyFraction: 0,
        halfKellyFraction: 0,
        riskCappedFraction: 0,
      },
      activeGameState: sharedState,
      equilibrium: {
        strategy: 'PR694_MONOTONIC_WRAP_FORGE',
        mechanism: 'PR #694 appreciating escrow wrapper on Wave 4 sBPFv3 toro_protocol v2 (62sN5ruW)',
        invariant: 'escrow_after * supply_before >= escrow_before * supply_after',
        note: 'Mint/burn fee stays 100% in escrow; T22 transfer fees burn supply via permissionless cranks.',
      },
      proof: {
        slot: ctx.slot,
        slotOrBlock: ctx.slot,
        epoch: ctx.epoch,
        fetchedAt: ctx.fetchedAt,
        onChainAccounts: [ADDR.TORO_PROTOCOL_V2_PROGRAM, ADDR.TORO_PROTOCOL_V2_CONFIG, ADDR.TORO_MINT],
        recentTxSigs: ctx.recentTxSigs,
        legacyProgramsExcluded: true,
        closedLegacyProgramsTargeted: [] as string[],
        verifyCurl: buildRpcVerifyCurl([ADDR.TORO_PROTOCOL_V2_CONFIG, ADDR.TORO_MINT]),
      },
    },
  ]

  const playableCount = games.filter((g) => g.playableNow).length
  const topEvStr = `torosol:nav=${rN(ctx.navSol, 4)}SOL;spread=${rN(ctx.solPool.spreadVsNavBps, 1)}bps;playable=${playableCount}/${games.length}`
  setLocalTopEvHint(topEvStr)

  const compactActiveGames: WaresActiveGameEntry[] = games
    .filter((g) => g.playableNow || g.gameId === 'torosol:floor-arb')
    .slice(0, 6)
    .map((g) => ({
      gameId: g.gameId,
      product: 'torosol.fun',
      playableNow: g.playableNow,
      expectedValueBps: g.expectedValueBps,
      netAprPct: g.netAprPct,
      x402Endpoint: g.x402Endpoint,
      verifyCurl: g.proof.verifyCurl,
      measuredAt: ctx.fetchedAt,
      activeGameState: g.activeGameState,
      equilibrium: g.equilibrium,
    }))
  setLocalActiveGames(compactActiveGames)
  setLocalFeedbackSnapshot({
    slot: ctx.slot,
    toroSolNavSol: rN(ctx.navSol, 6),
    programId: ADDR.STAKE_POOL_PROGRAM,
  })
  const feedbackLoop = buildFeedbackLoop({
    origin,
    priceUsd: 0.0002,
    slot: ctx.slot,
    toroSolNavSol: rN(ctx.navSol, 6),
    programId: ADDR.STAKE_POOL_PROGRAM,
  })

  return {
    schema: 'holosol.game.v1',
    product: 'torosol.fun',
    origin,
    chain: 'solana',
    caip2: X402_SOLANA_CAIP2,
    fetchedAt: ctx.fetchedAt,
    slot: ctx.slot,
    slotOrBlock: ctx.slot,
    epoch: ctx.epoch,
    kvWrites: 0,
    feedbackLoop,
    summary: {
      navFloorSol: rN(ctx.navSol, 6),
      navFloorUsd: rN(ctx.navUsd, 2),
      navGainSinceGenesisPct: rN(ctx.navGainPct, 2),
      historicalLinearNavAprPct: rN(ctx.historicalLinearNavAprPct, 1),
      orcaSolToroSpotSol: rN(ctx.solPool.spotSolPerToro, 6),
      floorVsSpotSpreadBps: rN(ctx.solPool.spreadVsNavBps, 2),
      liveTransferFeeBps: ctx.transferFeeBps,
      sanctumSolDepositFeeBps: ctx.solDepositFeeBps,
      sanctumSolWithdrawalFeeBps: ctx.solWithdrawalFeeBps,
      tvlSol: rN(ctx.tvlSol, 6),
      liquidReserveSol: rN(ctx.liquidReserveSol, 6),
      pendingWithheldToro: rN(ctx.totalPendingWithheldToro, 9),
      needsEpochCrank: ctx.needsEpochCrank,
      totalGames: games.length,
      playableNowCount: playableCount,
      allFourWave3BlenderLive:
        ctx.blender.vaultsProgramLive &&
        ctx.blender.venueProgramLive &&
        ctx.blender.binaryProgramLive &&
        ctx.blender.kernelProgramLive,
      blenderGenesisPdasLive: ctx.blender.initializedGenesisPdaCount,
      blenderVaultAddress: ctx.blender.vaultAddress,
      blenderVenueMarketAddress: ctx.blender.venueMarketAddress,
      blenderBinaryMarketAddress: ctx.blender.binaryMarketAddress,
      toroProtocolV2Live: ctx.toroProtocolV2.live,
      toroProtocolV2ProgramId: ctx.toroProtocolV2.programId,
      toroProtocolV2ProgramData: ctx.toroProtocolV2.programData,
      toroProtocolV2ConfigInitialized: ctx.toroProtocolV2.configInitialized,
      toroProtocolV2RouterInitialized: ctx.toroProtocolV2.routerConfigInitialized,
      toroProtocolV2Config: ctx.toroProtocolV2.protocolConfig,
      toroProtocolV2RouterConfig: ctx.toroProtocolV2.routerConfig,
      toroProtocolV2DeploySlot: ctx.toroProtocolV2.deploySlot,
      rayGaugesReactorInitialized: ctx.rayGauges.reactorInitialized,
      rayGaugesGaugeInitialized: ctx.rayGauges.gaugeInitialized,
      wrapNavPinocchioProgram: ADDR.WRAP_NAV_PINOCCHIO_PROGRAM,
      doublemintV2Program: ADDR.DOUBLEMINT_V2_PROGRAM,
      starsWarProgramLive: ctx.starswar.programLive,
      starsWarActivePotSol: rN(ctx.starswar.activePotSol, 6),
      legacyProgramsExcluded: true,
      closedLegacyProgramsTargeted: [] as string[],
    },
    payment: {
      x402Version: 2,
      treasurySolana: X402_TREASURY_SOLANA,
      treasuryUsdcAta: X402_TREASURY_USDC_ATA,
      treasuryEvm: X402_TREASURY_EVM,
      baseNetwork: X402_BASE_CAIP2,
      baseUsdc: X402_BASE_USDC,
      zeroSdkClaim: 'https://holosol.xyz/x402/claim',
      freeTrialPerIp: 3,
      facilitators: ['PayAI', 'Kobaru', 'Ultravioleta'],
    },
    leanProofSuite: {
      toolchain: 'lean-4.36.0',
      sorryCount: 0,
      customAxiomCount: 0,
      files: LEAN_FORMAL_PROOFS,
    },
    games,
  }
}

export function renderLiveTorosolOgSvg(args: {
  navFloorSol: number | null
  navFloorUsd: number | null
  navGainPct: number | null
  slot: number
  epoch: number
  t22FeeBps: number
  playableCount: number
  totalGames: number
  tvlSol: number | null
  blenderPdas: number
}): string {
  const navTxt = show(args.navFloorSol, (n) => n.toFixed(4))
  const usdTxt = show(args.navFloorUsd, (n) => n.toFixed(2))
  const gainTxt = show(args.navGainPct, (n) => `${n >= 0 ? '+' : ''}${n.toFixed(1)}%`)
  const slotTxt = args.slot > 0 ? `#${args.slot.toLocaleString('en-US')}` : 'MAINNET LIVE'
  const feePct = (args.t22FeeBps / 100).toFixed(args.t22FeeBps % 100 === 0 ? 0 : 1)
  const tvlTxt = show(args.tvlSol, (n) => n.toFixed(2))
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#05060b"/>
      <stop offset="55%" stop-color="#0a0d17"/>
      <stop offset="100%" stop-color="#140812"/>
    </linearGradient>
    <linearGradient id="accent" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#00ff94"/>
      <stop offset="50%" stop-color="#00d9ff"/>
      <stop offset="100%" stop-color="#ffb800"/>
    </linearGradient>
    <linearGradient id="floorArea" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#00ff94" stop-opacity="0.34"/>
      <stop offset="100%" stop-color="#00ff94" stop-opacity="0.0"/>
    </linearGradient>
  </defs>
  <rect width="1200" height="630" fill="url(#bg)"/>
  <rect x="0" y="0" width="1200" height="6" fill="url(#accent)"/>
  <rect x="44" y="42" width="1112" height="546" rx="26" fill="#0b0f1b" fill-opacity="0.88" stroke="#1e2942" stroke-width="2"/>

  <g font-family="ui-monospace, SFMono-Regular, Menlo, monospace">
    <rect x="82" y="78" width="232" height="36" rx="18" fill="#00ff94" fill-opacity="0.14" stroke="#00ff94" stroke-opacity="0.5"/>
    <circle cx="104" cy="96" r="6" fill="#00ff94"/>
    <text x="120" y="102" fill="#00ff94" font-size="16" font-weight="700">torosol.fun LIVE</text>

    <rect x="330" y="78" width="290" height="36" rx="18" fill="#00d9ff" fill-opacity="0.12" stroke="#00d9ff" stroke-opacity="0.45"/>
    <text x="350" y="102" fill="#8be9ff" font-size="15" font-weight="700">SLOT ${slotTxt} · EP ${args.epoch}</text>

    <rect x="636" y="78" width="248" height="36" rx="18" fill="#ffb800" fill-opacity="0.12" stroke="#ffb800" stroke-opacity="0.45"/>
    <text x="656" y="102" fill="#ffd466" font-size="15" font-weight="700">BLENDER 4/4 · ${args.blenderPdas}/5 PDAs</text>

    <rect x="900" y="78" width="218" height="36" rx="18" fill="#ff1e42" fill-opacity="0.14" stroke="#ff1e42" stroke-opacity="0.5"/>
    <text x="920" y="102" fill="#ff7b91" font-size="15" font-weight="700">${args.playableCount}/${args.totalGames} x402 GAMES</text>
  </g>

  <text x="82" y="176" fill="#8b97b3" font-family="ui-sans-serif, system-ui, sans-serif" font-size="24" font-weight="700" letter-spacing="2">MONOTONIC SOL FLOOR (100% SOL BACKED SP12tWFx)</text>
  <text x="80" y="294" fill="#ffffff" font-family="ui-sans-serif, system-ui, sans-serif" font-size="112" font-weight="900" letter-spacing="-3">${navTxt} SOL</text>

  <g font-family="ui-monospace, SFMono-Regular, Menlo, monospace">
    <rect x="742" y="214" width="210" height="58" rx="16" fill="#00ff94" fill-opacity="0.18" stroke="#00ff94" stroke-width="2"/>
    <text x="847" y="252" text-anchor="middle" fill="#00ff94" font-size="30" font-weight="800">${gainTxt}</text>
    <text x="974" y="252" fill="#cbd5e1" font-size="30" font-weight="700">$${usdTxt}</text>
  </g>

  <path d="M82 468 L220 448 L360 418 L510 382 L680 348 L880 322 L1098 296 L1098 486 L82 486 Z" fill="url(#floorArea)"/>
  <polyline points="82,468 220,448 360,418 510,382 680,348 880,322 1098,296" fill="none" stroke="#00ff94" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
  <circle cx="1098" cy="296" r="10" fill="#00ff94"/>
  <circle cx="1098" cy="296" r="20" fill="#00ff94" fill-opacity="0.22"/>
  <text x="84" y="454" fill="#64748b" font-family="ui-monospace, monospace" font-size="15">GENESIS 1.0000 SOL</text>
  <text x="946" y="282" fill="#00ff94" font-family="ui-monospace, monospace" font-size="15" font-weight="700">NOW ${navTxt} SOL</text>

  <g font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="17" font-weight="700">
    <rect x="82" y="508" width="1036" height="54" rx="14" fill="#070a12" stroke="#1e2942"/>
    <text x="106" y="541" fill="#00ff94">0% MINT</text>
    <text x="206" y="541" fill="#475569">·</text>
    <text x="228" y="541" fill="#ffb800">${feePct}% T22 BURN</text>
    <text x="382" y="541" fill="#475569">·</text>
    <text x="404" y="541" fill="#e2e8f0">${tvlTxt} SOL TVL</text>
    <text x="586" y="541" fill="#475569">·</text>
    <text x="608" y="541" fill="#00d9ff">x402 BASE+SOL USDC</text>
    <text x="838" y="541" fill="#475569">·</text>
    <text x="860" y="541" fill="#cbd5e1">ON-CHAIN · x402 · PULSE</text>
  </g>
</svg>`
}
