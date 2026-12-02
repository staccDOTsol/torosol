#!/usr/bin/env bun
/**
 * 59_launch_muleta_waver.ts - Generalized LaunchedLst Muleta / Band-Waver (#990/#1000).
 *
 * Makes any verified canonical `toroWtvp...` StakePool `LaunchedLst` (starting with
 * `stacc` `8DBGSYB2GZBHcWVnpUdMqyGhMxRbpo7nMFsaUPt7eLFq` and generalizing to `toroLST-ARpP`
 * and every future canonical SOL StakePool launch) actively climb via Muleta burn-arb waves:
 *
 *   1. Fee Drop (`setFeeRate` signed by `12Nqk2jy` feeAuthority):
 *      Drops `SOL/<LST>` (`HjMozQ1A`) to 2bp (`200`) and `<LST>/toroSOL` (`EB6gqgSx`) to 5bp (`500`)
 *      from the suffocating 100bp (`10000`) default, updating `state/protocol_kingmaker_rigs.json`
 *      so `Fleet v2.6.17` keeps SOL_ANCHOR pools nimble (2..10bp) without fighting back to 100bp.
 *   2. 1-TX Atomic Park + Walk + Anchor + Bot-Wakeup Trigger on `SOL/<LST>`:
 *      Reads live StakePool `nav = totalLamports / poolTokenSupply` and live epoch-active T22 fee
 *      (`decodeTransferFeeBodyForEpoch`), computes exact mint-and-sell breakeven
 *      `be = nav / (1 - t22Bps / 10_000)`, repositions existing `331n` LP into tight Muleta band
 *      `[be * 1.003, be * 1.009]` (`[1.031, 1.037]` @ `1.0076` NAV & `200bp` T22), walks spot to
 *      `be * 1.006` (`+60bp` above breakeven), and fires a 0.00005 SOL live SwapV2 bot-wakeup ping.
 *
 * HARD GUARDRAILS (FAIL-CLOSED):
 *   - Defaults to DRY_RUN=1. Live broadcast requires BOTH `DRY_RUN=0` AND `--execute`.
 *   - Strict fail-closed CLI parser (rejects unknown flags, NaN, conflicting flags, floor < 0.25 SOL).
 *   - Explicit-WL + canonical StakePool gate via `checkUnderlyingSafety` (`CANONICAL_SOL_STAKE_POOL_LST`).
 *   - Ephemeral WSOL account per tx (`assertNoCanonicalWsolTouch` blocks `331n` WSOL ATA `DrfWXM7a`!).
 *   - Protected account guard (`assertNoProtectedPoolTouch` blocks Flagship `3m5V1Ufe`, Holosol, ReserveStake).
 *   - Mandatory `sigVerify: true`, `replaceRecentBlockhash: false` preflight simulation checking
 *     BOTH `post331 >= floor331Sol` (min `0.25`) AND `post12N >= floor12NSol` (min `0.25`)!
 *   - `12Nqk2jy` pays all tx fees; `331n` temporary ephemeral WSOL rent is reclaimed atomically in-tx.
 *   - 0% proceeds split (principal LP management).
 *
 * Usage:
 *   DRY_RUN=1 bun run src/59_launch_muleta_waver.ts
 *   DRY_RUN=1 bun run src/59_launch_muleta_waver.ts --mint 8DBGSYB2GZBHcWVnpUdMqyGhMxRbpo7nMFsaUPt7eLFq
 *   DRY_RUN=0 bun run src/59_launch_muleta_waver.ts --execute
 */

import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  Signer,
  StakeProgram,
  SYSVAR_CLOCK_PUBKEY,
  SYSVAR_STAKE_HISTORY_PUBKEY,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createBurnInstruction,
  createCloseAccountInstruction,
  createInitializeAccountInstruction,
} from '@solana/spl-token'
import fs from 'node:fs'
import path from 'node:path'
import {
  RPC_URL,
  STATE_DIR,
  TOKEN_2022_PROGRAM,
  TOKEN_PROGRAM,
  WSOL_MINT,
  loadManagerKeypair,
  loadOrcaAuthKeypair,
} from './config'
import { parseStakePoolData } from './sanctum'
import {
  computeTightenedCuLimit,
  confirmByPolling,
  log,
  resolveEffectiveCuPriceMicroLamports,
  sendRawTransactionWithRebate,
} from './tx'
import {
  Q64,
  alignTickCeil,
  alignTickFloor,
  computeAmountsForLiquidity,
  computeLiquidityForAmounts,
  deriveAta,
  deriveOraclePda,
  derivePositionPda,
  deriveTickArrayPda,
  deriveWhirlpoolPda,
  getStartTickIndex,
  ixInitializeDynamicTickArray,
  ixRepositionLiquidityV2,
  ixSetFeeRate,
  ixSwapV2,
  orderMints,
  parsePosition,
  parseWhirlpool,
  priceToSqrtPriceX64,
  priceToTickIndex,
  sqrtPriceX64ToPrice,
  tickIndexToSqrtPriceX64,
} from './whirlpool'
import { computeT22BreakEvenMult, decodeTransferFeeBodyForEpoch } from './lib/epoch_fee_math'
import {
  TOROSOL_MINT_PK,
  checkUnderlyingSafety,
  deriveStakePoolWithdrawAuthority,
  discoverProtocolSnapshot,
} from './lib/underlying_safety'
import {
  KINGMAKER_CONFIG,
  KINGMAKER_TS,
  PROTOCOL_KINGMAKER_RIGS_FILE,
  assertNoCanonicalWsolTouch,
  assertNoProtectedPoolTouch,
  buildProtectedAccountSet,
} from './lib/auto_kingmaker_seeder'

// =============================================================================
// Constants & Defaults
// =============================================================================

export const DEFAULT_STACC_MINT = '8DBGSYB2GZBHcWVnpUdMqyGhMxRbpo7nMFsaUPt7eLFq'
export const HARD_MIN_FLOOR_331_SOL = 0.25
export const HARD_MIN_FLOOR_12N_SOL = 0.25
export const DEFAULT_SOL_POOL_FEE_BPS = 2 // 2bp (feeRate = 200) for ultra-low-friction Muleta arbs
export const DEFAULT_TORO_POOL_FEE_BPS = 5 // 5bp (feeRate = 500) on LST/toroSOL bridge
export const DEFAULT_SOL_DEPOSIT_FEE_BPS = 50 // 50bp (0.50%) SAME-SLOT realtime StakePool mint fee (#1000)
export const DEFAULT_SOL_WITHDRAWAL_FEE_BPS = 15 // 15bp (0.15%) max single-epoch SPL StakePool step-up from 0bp (#1000/#1003)
export const DEFAULT_BAND_LOW_PREMIUM_MULT = 1.003 // [be * 1.003, be * 1.009]
export const DEFAULT_BAND_HIGH_PREMIUM_MULT = 1.009
export const DEFAULT_WALK_EDGE_BPS = 60 // be * 1.006 (midpoint of [1.003, 1.009])
const TRIGGER_SWAP_LAMPORTS = 50_000n // 0.00005 SOL live curve wakeup ping
export const MIN_WAVE_SOL_ATOMS = 10_000_000n // 0.010 SOL threshold (>200x tx cost; unblocks smaller recoup cycles)
export const WALLET_LST_DUST_CUSHION_ATOMS = 5_000_000n // keep >= 0.005 LST dust cushion in wallet
export const RECOUP_POOL_NON_DECAY_ALPHA = 0.56 // >= 54% Lean-proved non-decay threshold through Epoch 1104 500bp (#1142/#1160)
const MIN_RESERVE_CUSHION_LAMPORTS = 100_000_000n // keep >= 0.10 SOL liquid in StakePool reserveStake
const MAX_RECOUP_WITHDRAWAL_FEE_BPS = 50 // fail-closed: skip auto-recoup if withdrawal fee > 50bp
const DEFAULT_MAX_RECOUP_SOL = 0.08
const DEFAULT_LOOP_INTERVAL_MS = 180_000
const DEFAULT_MINT_COOLDOWN_MS = 600_000
const DEFAULT_MAX_WAVES_PER_DAY = 24
const SPL_TOKEN_ACCOUNT_SIZE = 165
const SPL_TOKEN_ACCOUNT_RENT_LAM = 2_039_280 // constant mainnet rent-exempt minimum for 165B SPL token account
const PRIO_FEE_MICRO_LAMPORTS = 1_500 // tiered down further to 250 uL/CU on housekeeping via tx.ts (#1146/#1151)
const RECEIPT_FILE = path.join(STATE_DIR, 'launch_muleta_waver_receipt.json')
const STATE_FILE = path.join(STATE_DIR, 'launch_muleta_waver_state.json')

// =============================================================================
// Fail-Closed CLI Parser
// =============================================================================

export interface MuletaWaverCliOpts {
  mint: PublicKey
  allLaunchedLsts: boolean
  loop: boolean
  intervalMs: number
  cooldownMs: number
  maxWavesPerDay: number
  autoRecoup: boolean
  maxRecoupSol: number
  execute: boolean
  feeOnly: boolean
  solPoolFeeBps: number
  toroPoolFeeBps: number
  solDepositFeeBps: number
  solWithdrawalFeeBps: number
  skipStakePoolFees: boolean
  burnManagerFeeAtoms: bigint
  bandLowMult: number
  bandHighMult: number
  walkEdgeBps: number
  floor331Sol: number
  floor12NSol: number
  skipTriggerPing: boolean
}

export function parseMuletaWaverCli(
  argv: string[] = process.argv.slice(2),
  envDryRun: string | undefined = process.env.DRY_RUN,
): MuletaWaverCliOpts {
  let mintStr = DEFAULT_STACC_MINT
  let hasExplicitMint = false
  let allLaunchedLsts = false
  let loop = false
  let intervalMs = DEFAULT_LOOP_INTERVAL_MS
  let cooldownMs = DEFAULT_MINT_COOLDOWN_MS
  let maxWavesPerDay = DEFAULT_MAX_WAVES_PER_DAY
  let autoRecoup = true
  let maxRecoupSol = DEFAULT_MAX_RECOUP_SOL
  let hasExecute = false
  let hasDryRun = false
  let feeOnly = false
  let solPoolFeeBps = DEFAULT_SOL_POOL_FEE_BPS
  let toroPoolFeeBps = DEFAULT_TORO_POOL_FEE_BPS
  let solDepositFeeBps = DEFAULT_SOL_DEPOSIT_FEE_BPS
  let solWithdrawalFeeBps = DEFAULT_SOL_WITHDRAWAL_FEE_BPS
  let skipStakePoolFees = false
  let burnManagerFeeAtoms = 0n
  let bandLowMult = DEFAULT_BAND_LOW_PREMIUM_MULT
  let bandHighMult = DEFAULT_BAND_HIGH_PREMIUM_MULT
  let walkEdgeBps = DEFAULT_WALK_EDGE_BPS
  let floor331Sol = HARD_MIN_FLOOR_331_SOL
  let floor12NSol = HARD_MIN_FLOOR_12N_SOL
  let skipTriggerPing = false

  const parseStrictNum = (flag: string, raw: string | undefined): number => {
    if (!raw || raw.trim() === '' || raw.startsWith('--')) {
      throw new Error(`CLI BLOCK: missing numeric value for ${flag}`)
    }
    const n = Number(raw)
    if (!Number.isFinite(n)) throw new Error(`CLI BLOCK: non-finite value for ${flag}: ${raw}`)
    return n
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--execute') hasExecute = true
    else if (arg === '--dry-run' || arg === '--plan') hasDryRun = true
    else if (arg === '--fee-only') feeOnly = true
    else if (arg === '--all' || arg === '--all-launched-lsts') allLaunchedLsts = true
    else if (arg === '--loop') loop = true
    else if (arg === '--no-auto-recoup') autoRecoup = false
    else if (arg === '--skip-stake-pool-fees') skipStakePoolFees = true
    else if (arg === '--skip-trigger-ping') skipTriggerPing = true
    else if (arg === '--mint') {
      const v = argv[++i]
      if (!v || v.startsWith('--')) throw new Error('CLI BLOCK: missing pubkey after --mint')
      mintStr = v.trim()
      hasExplicitMint = true
    } else if (arg === '--interval-ms') intervalMs = parseStrictNum('--interval-ms', argv[++i])
    else if (arg === '--cooldown-ms') cooldownMs = parseStrictNum('--cooldown-ms', argv[++i])
    else if (arg === '--max-waves-per-day') maxWavesPerDay = parseStrictNum('--max-waves-per-day', argv[++i])
    else if (arg === '--max-recoup-sol') maxRecoupSol = parseStrictNum('--max-recoup-sol', argv[++i])
    else if (arg === '--sol-pool-fee-bps') solPoolFeeBps = parseStrictNum('--sol-pool-fee-bps', argv[++i])
    else if (arg === '--toro-pool-fee-bps') toroPoolFeeBps = parseStrictNum('--toro-pool-fee-bps', argv[++i])
    else if (arg === '--sol-deposit-fee-bps') solDepositFeeBps = parseStrictNum('--sol-deposit-fee-bps', argv[++i])
    else if (arg === '--sol-withdrawal-fee-bps') {
      solWithdrawalFeeBps = parseStrictNum('--sol-withdrawal-fee-bps', argv[++i])
    } else if (arg === '--burn-manager-fee-atoms') {
      const raw = argv[++i]
      if (!raw || !/^\d+$/.test(raw.trim())) {
        throw new Error(`CLI BLOCK: --burn-manager-fee-atoms must be a non-negative integer: ${raw}`)
      }
      burnManagerFeeAtoms = BigInt(raw.trim())
    } else if (arg === '--band-low-mult') bandLowMult = parseStrictNum('--band-low-mult', argv[++i])
    else if (arg === '--band-high-mult') bandHighMult = parseStrictNum('--band-high-mult', argv[++i])
    else if (arg === '--walk-edge-bps') walkEdgeBps = parseStrictNum('--walk-edge-bps', argv[++i])
    else if (arg === '--floor-331') floor331Sol = parseStrictNum('--floor-331', argv[++i])
    else if (arg === '--floor-12n') floor12NSol = parseStrictNum('--floor-12n', argv[++i])
    else throw new Error(`CLI BLOCK: unrecognized flag or argument: ${arg}`)
  }

  if (hasExecute && hasDryRun) throw new Error('CLI BLOCK: cannot pass both --execute and --dry-run/--plan')
  if (hasExecute && envDryRun !== '0') throw new Error('CLI BLOCK: --execute requires explicit DRY_RUN=0')
  if (allLaunchedLsts && hasExplicitMint) {
    throw new Error('CLI BLOCK: cannot pass both --all/--all-launched-lsts and --mint')
  }
  if (allLaunchedLsts && burnManagerFeeAtoms > 0n) {
    throw new Error('CLI BLOCK: --burn-manager-fee-atoms requires single explicit --mint')
  }
  if (!Number.isInteger(intervalMs) || intervalMs < 30_000 || intervalMs > 3_600_000) {
    throw new Error(`CLI BLOCK: --interval-ms=${intervalMs} must be integer within [30000, 3600000]`)
  }
  if (!Number.isInteger(cooldownMs) || cooldownMs < 60_000 || cooldownMs > 86_400_000) {
    throw new Error(`CLI BLOCK: --cooldown-ms=${cooldownMs} must be integer within [60000, 86400000]`)
  }
  if (!Number.isInteger(maxWavesPerDay) || maxWavesPerDay < 1 || maxWavesPerDay > 96) {
    throw new Error(`CLI BLOCK: --max-waves-per-day=${maxWavesPerDay} must be integer within [1, 96]`)
  }
  if (maxRecoupSol < 0.01 || maxRecoupSol > 0.25) {
    throw new Error(`CLI BLOCK: --max-recoup-sol=${maxRecoupSol} must be within [0.01, 0.25] SOL`)
  }
  if (solPoolFeeBps < 1 || solPoolFeeBps > 30) {
    throw new Error(`CLI BLOCK: --sol-pool-fee-bps=${solPoolFeeBps} must be within [1, 30] bp`)
  }
  if (toroPoolFeeBps < 1 || toroPoolFeeBps > 50) {
    throw new Error(`CLI BLOCK: --toro-pool-fee-bps=${toroPoolFeeBps} must be within [1, 50] bp`)
  }
  if (!Number.isInteger(solDepositFeeBps) || solDepositFeeBps < 0 || solDepositFeeBps > 500) {
    throw new Error(`CLI BLOCK: --sol-deposit-fee-bps=${solDepositFeeBps} must be integer within [0, 500] bp`)
  }
  if (!Number.isInteger(solWithdrawalFeeBps) || solWithdrawalFeeBps < 0 || solWithdrawalFeeBps > 500) {
    throw new Error(`CLI BLOCK: --sol-withdrawal-fee-bps=${solWithdrawalFeeBps} must be integer within [0, 500] bp`)
  }
  if (bandLowMult <= 1.0 || bandHighMult <= bandLowMult || bandHighMult > 1.05) {
    throw new Error(`CLI BLOCK: invalid Muleta band multipliers [${bandLowMult}, ${bandHighMult}]`)
  }
  if (walkEdgeBps < 10 || walkEdgeBps > 250) {
    throw new Error(`CLI BLOCK: --walk-edge-bps=${walkEdgeBps} must be within [10, 250] bp`)
  }
  if (floor331Sol < HARD_MIN_FLOOR_331_SOL) {
    throw new Error(`CLI BLOCK: --floor-331=${floor331Sol} < hard min ${HARD_MIN_FLOOR_331_SOL} SOL`)
  }
  if (floor12NSol < HARD_MIN_FLOOR_12N_SOL) {
    throw new Error(`CLI BLOCK: --floor-12n=${floor12NSol} < hard min ${HARD_MIN_FLOOR_12N_SOL} SOL`)
  }

  let mint: PublicKey
  try {
    mint = new PublicKey(mintStr)
  } catch {
    throw new Error(`CLI BLOCK: invalid base58 pubkey for --mint: ${mintStr}`)
  }

  return {
    mint,
    allLaunchedLsts,
    loop,
    intervalMs,
    cooldownMs,
    maxWavesPerDay,
    autoRecoup,
    maxRecoupSol,
    execute: hasExecute,
    feeOnly,
    solPoolFeeBps,
    toroPoolFeeBps,
    solDepositFeeBps,
    solWithdrawalFeeBps,
    skipStakePoolFees,
    burnManagerFeeAtoms,
    bandLowMult,
    bandHighMult,
    walkEdgeBps,
    floor331Sol,
    floor12NSol,
    skipTriggerPing,
  }
}

// =============================================================================
// Pure, Exported Muleta Geometry & Tick Math (Handles BOTH solIsA Orientations)
// =============================================================================

export interface LaunchMuletaGeometry {
  navSol: number
  t22Bps: number
  solDepositFeeBps: number
  breakEvenSol: number
  bandLowSol: number
  bandHighSol: number
  walkSpotSol: number
  solIsA: boolean
  tickSpacing: number
  currentTick: number
  currentSqrtPrice: bigint
  walkPriceBPerA: number
  walkTickExact: number
  walkSqrtPriceLimit: bigint
  walkAToB: boolean
  parkLow: number
  parkHigh: number
  anchorLow: number
  anchorHigh: number
  parkLiquidity: bigint
  parkReqA: bigint
  parkReqB: bigint
  anchorLiquidity: bigint
  anchorReqA: bigint
  anchorReqB: bigint
  existingSolAtoms: bigint
  existingLstAtoms: bigint
  releasedLstAtoms: bigint
  estWithheldLstAtoms: bigint
  spotAlreadyInBand: boolean
}

export function computeLaunchMuletaGeometry(args: {
  navSol: number
  t22Bps: number
  solDepositFeeBps?: number
  extraSolAtoms?: bigint
  extraLstAtoms?: bigint
  solIsA: boolean
  tickSpacing: number
  currentTick: number
  currentSqrtPrice: bigint
  posTickLower: number
  posTickUpper: number
  posLiquidity: bigint
  bandLowMult?: number
  bandHighMult?: number
  walkEdgeBps?: number
}): LaunchMuletaGeometry {
  const {
    navSol,
    t22Bps,
    solIsA,
    tickSpacing,
    currentTick,
    currentSqrtPrice,
    posTickLower,
    posTickUpper,
    posLiquidity,
  } = args
  const solDepositFeeBps = args.solDepositFeeBps ?? 0
  if (!Number.isFinite(navSol) || navSol <= 0) {
    throw new Error(`Invalid navSol: ${navSol}`)
  }
  if (!Number.isFinite(t22Bps) || t22Bps < 0 || t22Bps >= 5_000) {
    throw new Error(`Invalid t22Bps: ${t22Bps}`)
  }
  if (!Number.isFinite(solDepositFeeBps) || solDepositFeeBps < 0 || solDepositFeeBps >= 5_000) {
    throw new Error(`Invalid solDepositFeeBps: ${solDepositFeeBps}`)
  }
  if (posLiquidity <= 0n) {
    throw new Error('Existing LP position has zero liquidity')
  }

  const bandLowMult = args.bandLowMult ?? DEFAULT_BAND_LOW_PREMIUM_MULT
  const bandHighMult = args.bandHighMult ?? DEFAULT_BAND_HIGH_PREMIUM_MULT
  const walkEdgeBps = args.walkEdgeBps ?? DEFAULT_WALK_EDGE_BPS

  // Combined mint-and-sell breakeven accounts for BOTH same-slot StakePool SolDeposit fee
  // and epoch-active T22 transfer fee: net LST arriving in Orca vault per 1 SOL deposited is
  // (1 / navSol) * (1 - solDepositFeeBps/10_000) * (1 - t22Bps/10_000).
  const depositMult = 1 / (1 - solDepositFeeBps / 10_000)
  const beMult = computeT22BreakEvenMult(t22Bps) * depositMult
  const breakEvenSol = navSol * beMult
  const bandLowSol = breakEvenSol * bandLowMult
  const bandHighSol = breakEvenSol * bandHighMult
  const rawWalkSol = breakEvenSol * (1 + walkEdgeBps / 10_000)
  // Keep walkSpot strictly inside [bandLowSol + 10% width, bandHighSol - 10% width]
  const width = bandHighSol - bandLowSol
  const walkSpotSol = Math.min(bandHighSol - width * 0.1, Math.max(bandLowSol + width * 0.1, rawWalkSol))

  // Orca price = tokenB / tokenA
  const walkPriceBPerA = solIsA ? 1 / walkSpotSol : walkSpotSol
  const walkTickExact = priceToTickIndex(walkPriceBPerA, 9, 9)
  const walkSqrtPriceLimit = priceToSqrtPriceX64(walkPriceBPerA, 9, 9)
  const walkAToB = walkSqrtPriceLimit < currentSqrtPrice

  // Compute exact anchor band ticks enclosing [bandLowSol, bandHighSol]
  let anchorLow: number
  let anchorHigh: number
  if (solIsA) {
    // Higher SOL/LST => LOWER B/A price => MORE NEGATIVE tick
    anchorLow = alignTickFloor(priceToTickIndex(1 / bandHighSol, 9, 9), tickSpacing)
    anchorHigh = alignTickCeil(priceToTickIndex(1 / bandLowSol, 9, 9), tickSpacing)
  } else {
    // Higher SOL/LST => HIGHER B/A price => MORE POSITIVE tick
    anchorLow = alignTickFloor(priceToTickIndex(bandLowSol, 9, 9), tickSpacing)
    anchorHigh = alignTickCeil(priceToTickIndex(bandHighSol, 9, 9), tickSpacing)
  }
  if (anchorHigh <= anchorLow + tickSpacing) {
    anchorHigh = anchorLow + tickSpacing * 2
  }
  // Guarantee walkTickExact lies strictly inside (anchorLow, anchorHigh)
  if (walkTickExact <= anchorLow) anchorLow = alignTickFloor(walkTickExact - tickSpacing, tickSpacing)
  if (walkTickExact >= anchorHigh) anchorHigh = alignTickCeil(walkTickExact + tickSpacing, tickSpacing)

  // Park range MUST hold 100% LST (0 SOL) at currentSqrtPrice AND never overlap the walk segment
  // between currentTick and walkTickExact!
  //   - solIsA=true (A=SOL, B=LST): 100% B requires tickUpper <= min(currentTick, walkTickExact)
  //   - solIsA=false (A=LST, B=SOL): 100% A requires tickLower >= max(currentTick, walkTickExact)
  let parkLow: number
  let parkHigh: number
  if (solIsA) {
    const bound = Math.min(currentTick, walkTickExact)
    parkHigh = alignTickFloor(bound - tickSpacing * 4, tickSpacing)
    parkLow = parkHigh - tickSpacing * 16
  } else {
    const bound = Math.max(currentTick, walkTickExact)
    parkLow = alignTickCeil(bound + tickSpacing * 4, tickSpacing)
    parkHigh = parkLow + tickSpacing * 16
  }

  const existing = computeAmountsForLiquidity(currentSqrtPrice, posTickLower, posTickUpper, posLiquidity)
  const existingSolAtoms = solIsA ? existing.reqA : existing.reqB
  const existingLstAtoms = solIsA ? existing.reqB : existing.reqA
  const extraSolAtoms = args.extraSolAtoms ?? 0n
  const extraLstAtoms = args.extraLstAtoms ?? 0n

  // Retain 99.98% of LST inside the vault during park so delta_LST ~ 0 (~0 T22 fee during park!)
  const parkLstBudget = (existingLstAtoms * 9998n) / 10_000n
  const parkCalc = computeLiquidityForAmounts(
    currentSqrtPrice,
    parkLow,
    parkHigh,
    solIsA ? 0n : parkLstBudget,
    solIsA ? parkLstBudget : 0n,
  )
  if (parkCalc.liquidity <= 0n) {
    throw new Error(
      `Park liquidity is 0 (exLst=${existingLstAtoms}, park=[${parkLow},${parkHigh}], curTick=${currentTick})`,
    )
  }

  // Reserve trigger ping + small rounding cushion from available SOL (existing pool SOL + optional recouped SOL)
  const totalAvailSol = existingSolAtoms + extraSolAtoms
  const solBudgetForAnchor =
    totalAvailSol > TRIGGER_SWAP_LAMPORTS + 150_000n
      ? ((totalAvailSol - TRIGGER_SWAP_LAMPORTS) * 995n) / 1000n
      : (totalAvailSol * 990n) / 1000n
  // Recycle optional idle wallet LST (already net-of-T22-fee bounded by computeRecoupPlan) into the anchor
  // so repeated snipe/recoup cycles NEVER suffer geometric LP decay (#1121/#1126/#1142)!
  const lstBudgetForAnchor = ((solIsA ? parkCalc.reqB : parkCalc.reqA) * 9995n) / 10_000n + extraLstAtoms

  const anchorCalc = computeLiquidityForAmounts(
    walkSqrtPriceLimit,
    anchorLow,
    anchorHigh,
    solIsA ? solBudgetForAnchor : lstBudgetForAnchor,
    solIsA ? lstBudgetForAnchor : solBudgetForAnchor,
  )
  if (anchorCalc.liquidity <= 0n) {
    throw new Error(
      `Anchor liquidity is 0 (solBudget=${solBudgetForAnchor}, lstBudget=${lstBudgetForAnchor}, anchor=[${anchorLow},${anchorHigh}])`,
    )
  }

  const anchorLstUsed = solIsA ? anchorCalc.reqB : anchorCalc.reqA
  const releasedLstAtoms = existingLstAtoms > anchorLstUsed ? existingLstAtoms - anchorLstUsed : 0n
  const estWithheldLstAtoms = (releasedLstAtoms * BigInt(Math.round(t22Bps))) / 10_000n

  const curSpotSol = solIsA
    ? 1 / sqrtPriceX64ToPrice(currentSqrtPrice, 9, 9)
    : sqrtPriceX64ToPrice(currentSqrtPrice, 9, 9)
  const spotAlreadyInBand = curSpotSol >= bandLowSol && curSpotSol <= bandHighSol

  return {
    navSol,
    t22Bps,
    solDepositFeeBps,
    breakEvenSol,
    bandLowSol,
    bandHighSol,
    walkSpotSol,
    solIsA,
    tickSpacing,
    currentTick,
    currentSqrtPrice,
    walkPriceBPerA,
    walkTickExact,
    walkSqrtPriceLimit,
    walkAToB,
    parkLow,
    parkHigh,
    anchorLow,
    anchorHigh,
    parkLiquidity: parkCalc.liquidity,
    parkReqA: parkCalc.reqA,
    parkReqB: parkCalc.reqB,
    anchorLiquidity: anchorCalc.liquidity,
    anchorReqA: anchorCalc.reqA,
    anchorReqB: anchorCalc.reqB,
    existingSolAtoms,
    existingLstAtoms,
    releasedLstAtoms,
    estWithheldLstAtoms,
    spotAlreadyInBand,
  }
}

// =============================================================================
// On-Chain Helpers (StakePool SetFee + T22 Epoch-Active Fee + Position Lookup + Fail-Closed Sim)
// =============================================================================

const STAKE_POOL_IX_SET_FEE = 12
const STAKE_POOL_IX_WITHDRAW_SOL = 16
const STAKE_POOL_FEE_TYPE_SOL_DEPOSIT = 4 // Same-slot realtime
const STAKE_POOL_FEE_TYPE_SOL_WITHDRAWAL = 6 // Next-epoch (<=15bp from 0bp, <=1.5x thereafter)

export interface RecoupPlan {
  canRecoup: boolean
  reason: string
  recoupLstAtoms: bigint
  expectedSolLamports: bigint
  /** Net extra LST atoms recycled from idle wallet balance back into anchor to prevent LP decay (#1121/#1126/#1142). */
  extraLstToDepositAtoms: bigint
}

export function computeRecoupPlan(args: {
  navSol: number
  existingSolAtoms: bigint
  existingLstAtoms: bigint
  walletLstAtoms: bigint
  reserveLamports: bigint
  solWithdrawalFeeBps: number
  spLastUpdateEpoch: bigint
  currentEpoch: number
  maxRecoupSol: number
  t22Bps?: number
}): RecoupPlan {
  const {
    navSol,
    existingSolAtoms,
    existingLstAtoms,
    walletLstAtoms,
    reserveLamports,
    solWithdrawalFeeBps,
    spLastUpdateEpoch,
    currentEpoch,
    maxRecoupSol,
  } = args
  const t22Bps = args.t22Bps ?? 500 // conservative Epoch 1104 worst-case default if omitted
  if (existingSolAtoms >= MIN_WAVE_SOL_ATOMS) {
    return {
      canRecoup: false,
      reason: 'POOL_HAS_SUFFICIENT_SOL',
      recoupLstAtoms: 0n,
      expectedSolLamports: 0n,
      extraLstToDepositAtoms: 0n,
    }
  }
  if (solWithdrawalFeeBps > MAX_RECOUP_WITHDRAWAL_FEE_BPS) {
    return {
      canRecoup: false,
      reason: `WITHDRAWAL_FEE_TOO_HIGH(${solWithdrawalFeeBps}bp>${MAX_RECOUP_WITHDRAWAL_FEE_BPS}bp)`,
      recoupLstAtoms: 0n,
      expectedSolLamports: 0n,
      extraLstToDepositAtoms: 0n,
    }
  }
  if (spLastUpdateEpoch < BigInt(currentEpoch)) {
    return {
      canRecoup: false,
      reason: `STAKE_POOL_STALE_EPOCH(${spLastUpdateEpoch}<${currentEpoch})`,
      recoupLstAtoms: 0n,
      expectedSolLamports: 0n,
      extraLstToDepositAtoms: 0n,
    }
  }
  if (reserveLamports <= MIN_RESERVE_CUSHION_LAMPORTS + MIN_WAVE_SOL_ATOMS) {
    return {
      canRecoup: false,
      reason: 'RESERVE_LIQUIDITY_LOW',
      recoupLstAtoms: 0n,
      expectedSolLamports: 0n,
      extraLstToDepositAtoms: 0n,
    }
  }
  const availReserveSol = reserveLamports - MIN_RESERVE_CUSHION_LAMPORTS
  const maxByCapSol = BigInt(Math.floor(maxRecoupSol * LAMPORTS_PER_SOL))
  const usableWalletLst =
    walletLstAtoms > WALLET_LST_DUST_CUSHION_ATOMS
      ? walletLstAtoms - WALLET_LST_DUST_CUSHION_ATOMS
      : 0n
  const totalCombinedLst = existingLstAtoms + usableWalletLst
  // Non-decay sizing (#1121/#1126/#1142/#1160):
  // - Uses alpha=56% (>= 54% Epoch 1104 non-decay threshold) on existing pool LST, AND
  // - Counts combined pool + usable wallet LST (48% balanced SOL half) when idle wallet LST is
  //   recycled back into the anchor, unblocking decayed pools like ARpP8t (0.029 pool + 0.162 wallet)!
  const maxByPoolNonDecaySol = BigInt(Math.floor(Number(existingLstAtoms) * RECOUP_POOL_NON_DECAY_ALPHA * navSol))
  const maxByCombinedHalfSol = BigInt(Math.floor(Number(totalCombinedLst) * 0.48 * navSol))
  const maxByPoolOrCombinedSol =
    maxByCombinedHalfSol > maxByPoolNonDecaySol ? maxByCombinedHalfSol : maxByPoolNonDecaySol
  const netFactor = 1 - solWithdrawalFeeBps / 10_000
  const maxByWalletSol = BigInt(Math.floor(Number(usableWalletLst) * 0.85 * navSol * netFactor))
  const targetSol = [availReserveSol, maxByCapSol, maxByPoolOrCombinedSol, maxByWalletSol].reduce((a, b) =>
    a < b ? a : b,
  )
  if (targetSol < MIN_WAVE_SOL_ATOMS) {
    return {
      canRecoup: false,
      reason: `INSUFFICIENT_RECOUP_CAPACITY(target=${targetSol}<${MIN_WAVE_SOL_ATOMS})`,
      recoupLstAtoms: 0n,
      expectedSolLamports: 0n,
      extraLstToDepositAtoms: 0n,
    }
  }
  const recoupLstAtoms = BigInt(Math.floor(Number(targetSol) / (navSol * netFactor)))
  if (recoupLstAtoms <= 0n || recoupLstAtoms > usableWalletLst) {
    return {
      canRecoup: false,
      reason: 'INSUFFICIENT_WALLET_LST',
      recoupLstAtoms: 0n,
      expectedSolLamports: 0n,
      extraLstToDepositAtoms: 0n,
    }
  }
  const expectedSolLamports = BigInt(Math.floor(Number(recoupLstAtoms) * navSol * netFactor * 0.995))

  // Compute net extra LST atoms to recycle from remaining idle wallet balance back into anchor
  // ONLY when existing pool LST is below 1.10x the recouped SOL side (zero extra T22 transfer when pool is already balanced!).
  const remainingWalletLst = usableWalletLst > recoupLstAtoms ? usableWalletLst - recoupLstAtoms : 0n
  const safeNetBps = BigInt(Math.max(0, 10_000 - Math.ceil(Math.max(0, t22Bps)) - 50))
  const maxNetExtraLstFromWallet = (remainingWalletLst * safeNetBps) / 10_000n
  const desiredAnchorLst = BigInt(Math.ceil((Number(expectedSolLamports) / navSol) * 1.1))
  const lstShortfall = desiredAnchorLst > existingLstAtoms ? desiredAnchorLst - existingLstAtoms : 0n
  const extraLstToDepositAtoms =
    lstShortfall < maxNetExtraLstFromWallet ? lstShortfall : maxNetExtraLstFromWallet

  return {
    canRecoup: true,
    reason: extraLstToDepositAtoms > 0n ? 'OK_WITH_WALLET_LST_RECYCLE' : 'OK',
    recoupLstAtoms,
    expectedSolLamports,
    extraLstToDepositAtoms,
  }
}

export interface MintWaveState {
  lastWaveAtMs: number
  utcDay: string
  wavesToday: number
  lastNavSol: number
  totalWaves: number
}

export function shouldWaveMuleta(args: {
  existingSolAtoms: bigint
  spotAlreadyInBand: boolean
  posTickLower: number
  posTickUpper: number
  anchorLow: number
  anchorHigh: number
  tickSpacing: number
  nowMs: number
  cooldownMs: number
  maxWavesPerDay: number
  enforceCooldown: boolean
  mintState?: MintWaveState
}): { shouldWave: boolean; reason: string } {
  if (args.enforceCooldown && args.mintState) {
    const today = new Date(args.nowMs).toISOString().slice(0, 10)
    const wavesToday = args.mintState.utcDay === today ? args.mintState.wavesToday : 0
    if (wavesToday >= args.maxWavesPerDay) {
      return { shouldWave: false, reason: `DAILY_CAP_REACHED(${wavesToday}/${args.maxWavesPerDay})` }
    }
    const elapsed = args.nowMs - args.mintState.lastWaveAtMs
    if (elapsed >= 0 && elapsed < args.cooldownMs) {
      return { shouldWave: false, reason: `COOLDOWN(${Math.ceil((args.cooldownMs - elapsed) / 1000)}s_left)` }
    }
  }
  if (args.existingSolAtoms < MIN_WAVE_SOL_ATOMS) {
    return { shouldWave: true, reason: 'SNIPED_NEEDS_RECOUP' }
  }
  if (!args.spotAlreadyInBand) {
    return { shouldWave: true, reason: 'SPOT_OUTSIDE_MULETA_BAND' }
  }
  if (
    Math.abs(args.posTickLower - args.anchorLow) >= args.tickSpacing * 2 ||
    Math.abs(args.posTickUpper - args.anchorHigh) >= args.tickSpacing * 2
  ) {
    return { shouldWave: true, reason: 'BAND_DRIFTED_FROM_NAV' }
  }
  return { shouldWave: false, reason: 'ALREADY_LOADED_IN_BAND' }
}

function buildStakePoolWithdrawSolIx(args: {
  stakePoolProgram: PublicKey
  stakePool: PublicKey
  reserveStake: PublicKey
  burner: PublicKey
  burnerTokenAccount: PublicKey
  recipientSol: PublicKey
  managerFeeAccount: PublicKey
  poolMint: PublicKey
  poolTokens: bigint
}): TransactionInstruction {
  const [withdrawAuth] = deriveStakePoolWithdrawAuthority(args.stakePool, args.stakePoolProgram)
  const data = Buffer.alloc(9)
  data.writeUInt8(STAKE_POOL_IX_WITHDRAW_SOL, 0)
  data.writeBigUInt64LE(args.poolTokens, 1)
  return new TransactionInstruction({
    programId: args.stakePoolProgram,
    keys: [
      { pubkey: args.stakePool, isSigner: false, isWritable: true },
      { pubkey: withdrawAuth, isSigner: false, isWritable: false },
      { pubkey: args.burner, isSigner: true, isWritable: false },
      { pubkey: args.burnerTokenAccount, isSigner: false, isWritable: true },
      { pubkey: args.reserveStake, isSigner: false, isWritable: true },
      { pubkey: args.recipientSol, isSigner: false, isWritable: true },
      { pubkey: args.managerFeeAccount, isSigner: false, isWritable: true },
      { pubkey: args.poolMint, isSigner: false, isWritable: true },
      { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_STAKE_HISTORY_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: StakeProgram.programId, isSigner: false, isWritable: false },
      { pubkey: TOKEN_2022_PROGRAM, isSigner: false, isWritable: false },
    ],
    data,
  })
}

export function clampStakePoolWithdrawalStepBps(currentBps: number, targetBps: number): number {
  if (targetBps <= currentBps) return targetBps
  if (currentBps <= 0) return Math.min(targetBps, 15) // SP12tWFx 0->15bp max first-epoch cap (#1003)
  return Math.min(targetBps, Math.floor(currentBps * 1.5))
}

function buildStakePoolSetFeeIx(args: {
  stakePoolProgram: PublicKey
  stakePool: PublicKey
  manager: PublicKey
  feeTypeTag: 4 | 6
  numerator: bigint
  denominator: bigint
}): TransactionInstruction {
  const data = Buffer.alloc(18)
  data.writeUInt8(STAKE_POOL_IX_SET_FEE, 0)
  data.writeUInt8(args.feeTypeTag, 1)
  data.writeBigUInt64LE(args.denominator, 2)
  data.writeBigUInt64LE(args.numerator, 10)
  return new TransactionInstruction({
    programId: args.stakePoolProgram,
    keys: [
      { pubkey: args.stakePool, isSigner: false, isWritable: true },
      { pubkey: args.manager, isSigner: true, isWritable: false },
    ],
    data,
  })
}

function decodeStakePoolNextSolWithdrawalBps(buf: Buffer): number | null {
  try {
    // Walk Borsh fields starting at next_epoch_fee (offset 346) matching spl_stake_pool::state::StakePool
    let off = 346
    const skipOptFee = () => {
      const tag = buf.readUInt8(off++)
      if (tag !== 0) off += 16
    }
    const skipOptPk = () => {
      const tag = buf.readUInt8(off++)
      if (tag !== 0) off += 32
    }
    skipOptFee() // next_epoch_fee
    skipOptPk() // preferred_deposit_validator_vote_address
    skipOptPk() // preferred_withdraw_validator_vote_address
    off += 16 // stake_deposit_fee
    off += 16 // stake_withdrawal_fee
    skipOptFee() // next_stake_withdrawal_fee
    off += 1 // stake_referral_fee
    skipOptPk() // sol_deposit_authority
    off += 16 // sol_deposit_fee
    off += 1 // sol_referral_fee
    skipOptPk() // sol_withdraw_authority
    off += 16 // sol_withdrawal_fee
    const nextTag = buf.readUInt8(off++)
    if (nextTag === 0) return null
    const den = buf.readBigUInt64LE(off)
    const num = buf.readBigUInt64LE(off + 8)
    return den > 0n ? Math.round((Number(num) * 10_000) / Number(den)) : 0
  } catch {
    return null
  }
}

async function fetchActiveT22FeeBps(
  conn: Connection,
  mint: PublicKey,
  currentEpoch: number,
): Promise<{ activeFeeBps: number; scheduledFeeBps: number; newerEpoch: number }> {
  const info = await conn.getAccountInfo(mint, 'confirmed')
  if (!info) throw new Error(`Mint account not found: ${mint.toBase58()}`)
  if (!info.owner.equals(TOKEN_2022_PROGRAM)) {
    throw new Error(`Target mint ${mint.toBase58()} is not Token-2022 (owner=${info.owner.toBase58()})`)
  }
  const d = info.data
  if (d.length <= 166 || d[165] !== 1) {
    throw new Error(`Target T22 mint ${mint.toBase58()} has no TLV extensions`)
  }
  let off = 166
  while (off + 4 <= d.length) {
    const extType = d.readUInt16LE(off)
    const extLen = d.readUInt16LE(off + 2)
    off += 4
    if (extType === 0) break
    if (extType === 1 && extLen >= 108 && off + extLen <= d.length) {
      const dec = decodeTransferFeeBodyForEpoch(d.subarray(off, off + extLen), currentEpoch)
      return {
        activeFeeBps: dec.activeFeeBps,
        scheduledFeeBps: dec.scheduledFeeBps,
        newerEpoch: Number(dec.newerEpoch),
      }
    }
    off += extLen
  }
  throw new Error(`Target T22 mint ${mint.toBase58()} missing TransferFeeConfig extension`)
}

interface OwnedPositionInfo {
  ownerWallet: PublicKey
  positionPda: PublicKey
  positionMint: PublicKey
  positionTokenAta: PublicKey
  tokenProgram: PublicKey
  tickLowerIndex: number
  tickUpperIndex: number
  liquidity: bigint
}

async function findOwnedWhirlpoolPosition(
  conn: Connection,
  whirlpool: PublicKey,
  candidateOwners: PublicKey[],
): Promise<OwnedPositionInfo | null> {
  const candidates: Array<{
    ownerWallet: PublicKey
    positionPda: PublicKey
    positionMint: PublicKey
    positionTokenAta: PublicKey
    tokenProgram: PublicKey
  }> = []

  for (const owner of candidateOwners) {
    for (const prog of [TOKEN_2022_PROGRAM, TOKEN_PROGRAM]) {
      const resp = await conn.getParsedTokenAccountsByOwner(owner, { programId: prog }, 'confirmed')
      for (const acc of resp.value) {
        const info = (acc.account.data as { parsed?: { info?: { mint?: string; tokenAmount?: { amount?: string; decimals?: number } } } })?.parsed?.info
        if (!info?.mint) continue
        if (info.tokenAmount?.amount === '1' && info.tokenAmount?.decimals === 0) {
          const posMint = new PublicKey(info.mint)
          candidates.push({
            ownerWallet: owner,
            positionPda: derivePositionPda(posMint),
            positionMint: posMint,
            positionTokenAta: acc.pubkey,
            tokenProgram: prog,
          })
        }
      }
    }
  }

  let best: OwnedPositionInfo | null = null
  for (let i = 0; i < candidates.length; i += 100) {
    const chunk = candidates.slice(i, i + 100)
    const infos = await conn.getMultipleAccountsInfo(
      chunk.map((c) => c.positionPda),
      'confirmed',
    )
    for (let j = 0; j < chunk.length; j++) {
      const acc = infos[j]
      if (!acc || acc.data.length < 216) continue
      const parsed = parsePosition(acc.data)
      if (!parsed.whirlpool.equals(whirlpool)) continue
      if (!best || parsed.liquidity > best.liquidity) {
        best = {
          ...chunk[j]!,
          tickLowerIndex: parsed.tickLowerIndex,
          tickUpperIndex: parsed.tickUpperIndex,
          liquidity: parsed.liquidity,
        }
      }
    }
  }
  return best
}

interface SimSendResult {
  label: string
  wireBytes: number
  cu: number
  simOk: boolean
  post331Sol: number
  post12NSol: number
  sig: string | null
}

async function simAndOptionalSend(args: {
  conn: Connection
  label: string
  ixs: TransactionInstruction[]
  feePayer: Keypair
  signers: Signer[]
  managerPk: PublicKey
  orcaAuthPk: PublicKey
  canonicalWsol331: PublicKey
  protectedSet: Set<string>
  floor331Sol: number
  floor12NSol: number
  execute: boolean
  cuLimit?: number
  /** DRY_RUN-ONLY chained 12N SOL credit from a preceding simulated WithdrawSol tx (strictly forced 0n when execute=true!). */
  dryRunChainedCredit12NLamports?: bigint
}): Promise<SimSendResult> {
  const {
    conn,
    label,
    ixs,
    feePayer,
    signers,
    managerPk,
    orcaAuthPk,
    canonicalWsol331,
    protectedSet,
    floor331Sol,
    floor12NSol,
    execute,
  } = args

  // Hard invariant checks BEFORE signing or simulating
  assertNoCanonicalWsolTouch(ixs, canonicalWsol331, label)
  assertNoProtectedPoolTouch(ixs, label, protectedSet)

  const effectivePrio = resolveEffectiveCuPriceMicroLamports(label, PRIO_FEE_MICRO_LAMPORTS)
  const requestedCu = args.cuLimit ?? 260_000
  const buildV0Tx = (cuLimitToUse: number, blockhashStr: string): { vtx: VersionedTransaction; rawBytes: Uint8Array } => {
    const fullIxs = [
      ComputeBudgetProgram.setComputeUnitLimit({ units: cuLimitToUse }),
      ...(effectivePrio > 0 ? [ComputeBudgetProgram.setComputeUnitPrice({ microLamports: effectivePrio })] : []),
      ...ixs,
    ]
    const msg = new TransactionMessage({
      payerKey: feePayer.publicKey,
      recentBlockhash: blockhashStr,
      instructions: fullIxs,
    }).compileToV0Message()
    const built = new VersionedTransaction(msg)
    built.sign(uniqueSigners)
    return { vtx: built, rawBytes: built.serialize() }
  }

  const uniqueSigners: Signer[] = []
  const seen = new Set<string>()
  for (const s of [feePayer, ...signers]) {
    const k = s.publicKey.toBase58()
    if (!seen.has(k)) {
      seen.add(k)
      uniqueSigners.push(s)
    }
  }

  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed')
  let { vtx, rawBytes } = buildV0Tx(requestedCu, blockhash)
  if (rawBytes.length > 1_232) {
    throw new Error(`${label}: serialized v0 tx ${rawBytes.length}B > 1232B Solana packet limit`)
  }

  // Fail-closed preflight simulation with sigVerify: true and exact post-balance checks
  const sim = await conn.simulateTransaction(vtx, {
    sigVerify: true,
    replaceRecentBlockhash: false,
    commitment: 'confirmed',
    accounts: {
      encoding: 'base64',
      addresses: [managerPk.toBase58(), orcaAuthPk.toBase58()],
    },
  })

  if (sim.value.err) {
    const logsTail = (sim.value.logs ?? []).slice(-12).join('\n  ')
    throw new Error(`${label}: simulation failed: ${JSON.stringify(sim.value.err)}\n  ${logsTail}`)
  }

  const accRes = sim.value.accounts
  if (!accRes || accRes.length < 2 || !accRes[0] || !accRes[1]) {
    throw new Error(`${label}: FAIL-CLOSED - RPC simulation omitted post-balance accounts for 331n/12N`)
  }
  const post331Sol = accRes[0].lamports / LAMPORTS_PER_SOL
  const post12NSol = accRes[1].lamports / LAMPORTS_PER_SOL
  // In LIVE_EXECUTE, chained credit is ALWAYS 0 (preceding recoup tx has already confirmed on-chain!).
  const dryCredit12NSol = execute ? 0 : Number(args.dryRunChainedCredit12NLamports ?? 0n) / LAMPORTS_PER_SOL
  const checked12NSol = post12NSol + dryCredit12NSol
  if (post331Sol < floor331Sol) {
    throw new Error(
      `${label}: FAIL-CLOSED FLOOR BREACH - sim post331=${post331Sol.toFixed(6)} < ${floor331Sol} SOL`,
    )
  }
  if (checked12NSol < floor12NSol) {
    throw new Error(
      `${label}: FAIL-CLOSED FLOOR BREACH - sim post12N=${post12NSol.toFixed(6)}` +
        `${dryCredit12NSol > 0 ? ` (+${dryCredit12NSol.toFixed(5)} chained recoup = ${checked12NSol.toFixed(6)})` : ''} < ${floor12NSol} SOL`,
    )
  }

  const cu = sim.value.unitsConsumed ?? 0
  const tightenedCu = computeTightenedCuLimit(requestedCu, cu) ?? requestedCu
  const cuTag = tightenedCu < requestedCu ? `${cu}(tight=${tightenedCu}/${requestedCu})` : `${cu}`
  log(
    `[muleta-waver] SIM OK [${label}] bytes=${rawBytes.length} cu=${cuTag} prio=${effectivePrio}uL post331=${post331Sol.toFixed(5)} post12N=${post12NSol.toFixed(5)}` +
      `${dryCredit12NSol > 0 ? `(chained=${checked12NSol.toFixed(5)})` : ''}`,
  )

  if (!execute) {
    return { label, wireBytes: rawBytes.length, cu, simOk: true, post331Sol, post12NSol, sig: null }
  }

  if (tightenedCu < requestedCu) {
    const rebuilt = buildV0Tx(tightenedCu, blockhash)
    if (rebuilt.rawBytes.length <= 1_232) {
      rawBytes = rebuilt.rawBytes
    }
  }

  const sig = await sendRawTransactionWithRebate(conn, rawBytes, {
    skipPreflight: true,
    maxRetries: 5,
  })
  const conf = await confirmByPolling(conn, sig, lastValidBlockHeight, 90_000, Buffer.from(rawBytes))
  if (conf.err) {
    throw new Error(`${label}: tx failed on-chain (${sig}): ${JSON.stringify(conf.err)}`)
  }
  log(`[muleta-waver] CONFIRMED [${label}] https://solscan.io/tx/${sig}`)
  return { label, wireBytes: rawBytes.length, cu, simOk: true, post331Sol, post12NSol, sig }
}

// =============================================================================
// Persist Lowered Fee Rate Into state/protocol_kingmaker_rigs.json (Live Only)
// =============================================================================

function syncProtocolKingmakerRigFeeRates(
  updates: Array<{ whirlpool: string; feeRate: number; tickLower?: number; tickUpper?: number }>,
): void {
  if (!fs.existsSync(PROTOCOL_KINGMAKER_RIGS_FILE)) return
  const doc = JSON.parse(fs.readFileSync(PROTOCOL_KINGMAKER_RIGS_FILE, 'utf8')) as {
    updatedAtUtc?: string
    rigs?: Array<Record<string, unknown>>
  }
  if (!Array.isArray(doc.rigs)) return
  let changed = false
  for (const upd of updates) {
    for (const r of doc.rigs) {
      if (String(r.whirlpool) === upd.whirlpool) {
        r.feeRate = upd.feeRate
        r.feeBps = upd.feeRate / 100
        if (typeof upd.tickLower === 'number') r.tickLower = upd.tickLower
        if (typeof upd.tickUpper === 'number') r.tickUpper = upd.tickUpper
        changed = true
      }
    }
  }
  if (changed) {
    doc.updatedAtUtc = new Date().toISOString()
    const tmp = `${PROTOCOL_KINGMAKER_RIGS_FILE}.tmp.${process.pid}`
    fs.writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n')
    fs.renameSync(tmp, PROTOCOL_KINGMAKER_RIGS_FILE)
  }
}

// =============================================================================
// Per-Mint Wave State Persistence (Live Only - Strict ZERO_DRY_MUTATION!)
// =============================================================================

type WaveStateDoc = {
  updatedAtUtc: string
  mints: Record<string, MintWaveState>
}

function loadWaveState(): WaveStateDoc {
  if (!fs.existsSync(STATE_FILE)) {
    return { updatedAtUtc: new Date().toISOString(), mints: {} }
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) as Partial<WaveStateDoc>
    return {
      updatedAtUtc: String(parsed.updatedAtUtc || new Date().toISOString()),
      mints: parsed.mints && typeof parsed.mints === 'object' ? parsed.mints : {},
    }
  } catch {
    return { updatedAtUtc: new Date().toISOString(), mints: {} }
  }
}

function saveWaveState(doc: WaveStateDoc): void {
  doc.updatedAtUtc = new Date().toISOString()
  const tmp = `${STATE_FILE}.tmp.${process.pid}`
  fs.writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n')
  fs.renameSync(tmp, STATE_FILE)
}

// =============================================================================
// Single-Mint Generalized Muleta Execution
// =============================================================================

async function runSingleMintMuleta(args: {
  conn: Connection
  manager: Keypair
  orcaAuth: Keypair
  canonicalWsol331: PublicKey
  protectedSet: Set<string>
  snapshot: Awaited<ReturnType<typeof discoverProtocolSnapshot>>
  epochInfo: { epoch: number }
  mintPk: PublicKey
  opts: MuletaWaverCliOpts
  waveState: WaveStateDoc
}): Promise<{ mint: string; txCount: number; skippedReason: string | null }> {
  const {
    conn,
    manager,
    orcaAuth,
    canonicalWsol331,
    protectedSet,
    snapshot,
    epochInfo,
    mintPk,
    opts,
    waveState,
  } = args
  const mintStr = mintPk.toBase58()

  const safety = await checkUnderlyingSafety(conn, mintPk, { protocolSnapshot: snapshot })
  if (!safety.whitelisted || !safety.safe || safety.assetKind !== 'LAUNCHED_LST') {
    throw new Error(
      `SAFETY_REJECTED: ${mintStr} is not a verified canonical LaunchedLst (reasons=${safety.reasons.join(',')}, assetKind=${safety.assetKind})`,
    )
  }

  const lst = snapshot.launchedLstByMint.get(mintStr)
  if (!lst) throw new Error(`LaunchedLst PDA not found for ${mintStr}`)

  // Read live StakePool NAV + epoch-active T22 transfer fee + derive SOL/<LST> & <LST>/toroSOL pools
  const [mintA1, mintB1] = orderMints(WSOL_MINT, mintPk)
  const solPoolPk = deriveWhirlpoolPda(KINGMAKER_CONFIG, mintA1, mintB1, KINGMAKER_TS)
  const [mintA2, mintB2] = orderMints(mintPk, TOROSOL_MINT_PK)
  const toroPoolPk = deriveWhirlpoolPda(KINGMAKER_CONFIG, mintA2, mintB2, KINGMAKER_TS)

  const [spInfo, solWpInfo, toroWpInfo, feeInfo] = await Promise.all([
    conn.getAccountInfo(lst.stakePool, 'confirmed'),
    conn.getAccountInfo(solPoolPk, 'confirmed'),
    conn.getAccountInfo(toroPoolPk, 'confirmed'),
    fetchActiveT22FeeBps(conn, mintPk, epochInfo.epoch),
  ])

  if (!spInfo) throw new Error(`StakePool not found: ${lst.stakePool.toBase58()}`)
  const sp = parseStakePoolData(spInfo.data)
  const navSol = Number(sp.totalLamports) / Number(sp.poolTokenSupply)
  if (!Number.isFinite(navSol) || navSol < 1.0) {
    throw new Error(`Invalid StakePool NAV: ${navSol}`)
  }

  if (!solWpInfo) throw new Error(`SOL/<LST> Whirlpool not found on 2JFwRaPC ts=8: ${solPoolPk.toBase58()}`)
  const solWp = parseWhirlpool(solWpInfo.data)
  if (!solWp.whirlpoolsConfig.equals(KINGMAKER_CONFIG)) {
    throw new Error(`SOL/<LST> pool config mismatch: ${solWp.whirlpoolsConfig.toBase58()}`)
  }

  const toroWp = toroWpInfo ? parseWhirlpool(toroWpInfo.data) : null
  const solIsA = solWp.tokenMintA.equals(WSOL_MINT)
  const curSpotSol = solIsA
    ? 1 / sqrtPriceX64ToPrice(solWp.sqrtPrice, 9, 9)
    : sqrtPriceX64ToPrice(solWp.sqrtPrice, 9, 9)

  const curSolDepositFeeBps =
    sp.solDepositFee.denominator > 0n
      ? Math.round((Number(sp.solDepositFee.numerator) * 10_000) / Number(sp.solDepositFee.denominator))
      : 0
  const curSolWithdrawalFeeBps =
    sp.solWithdrawalFee.denominator > 0n
      ? Math.round((Number(sp.solWithdrawalFee.numerator) * 10_000) / Number(sp.solWithdrawalFee.denominator))
      : 0
  const queuedSolWithdrawalFeeBps = decodeStakePoolNextSolWithdrawalBps(spInfo.data)

  log(
    `[muleta-waver] [${mintStr.slice(0, 6)}] StakePool=${lst.stakePool.toBase58().slice(0, 8)} NAV=${navSol.toFixed(6)} SOL ` +
      `spFees=(dep=${curSolDepositFeeBps}bp, wd=${curSolWithdrawalFeeBps}bp, nextWd=${queuedSolWithdrawalFeeBps ?? 'none'}bp) ` +
      `activeT22=${feeInfo.activeFeeBps}bp (queued=${feeInfo.scheduledFeeBps}bp@ep${feeInfo.newerEpoch}) ` +
      `SOL/LST=${solPoolPk.toBase58().slice(0, 8)} spot=${curSpotSol.toFixed(6)} fee=${solWp.feeRate / 100}bp ` +
      `LST/toro=${toroPoolPk.toBase58().slice(0, 8)} fee=${toroWp ? toroWp.feeRate / 100 : 'missing'}bp`,
  )

  const txResults: SimSendResult[] = []
  const targetSolFeeRate = Math.round(opts.solPoolFeeBps * 100)
  const targetToroFeeRate = Math.round(opts.toroPoolFeeBps * 100)

  // ---------------------------------------------------------------------------
  // Phase 1a: Immediate Orca Fee Drop (`setFeeRate` via 12Nqk2jy feeAuthority)
  // ---------------------------------------------------------------------------
  const feeIxs: TransactionInstruction[] = []
  const rigUpdates: Array<{ whirlpool: string; feeRate: number; tickLower?: number; tickUpper?: number }> = []

  // Only DROP fees when above target (never raise a lower Fleet-detonated fee back up -> 0 fee ping-pong!)
  if (solWp.feeRate > targetSolFeeRate) {
    feeIxs.push(
      ixSetFeeRate({
        config: KINGMAKER_CONFIG,
        whirlpool: solPoolPk,
        feeAuthority: orcaAuth.publicKey,
        feeRate: targetSolFeeRate,
      }),
    )
  }
  rigUpdates.push({ whirlpool: solPoolPk.toBase58(), feeRate: Math.min(solWp.feeRate, targetSolFeeRate) })

  if (toroWp && toroWp.whirlpoolsConfig.equals(KINGMAKER_CONFIG)) {
    if (toroWp.feeRate > targetToroFeeRate) {
      feeIxs.push(
        ixSetFeeRate({
          config: KINGMAKER_CONFIG,
          whirlpool: toroPoolPk,
          feeAuthority: orcaAuth.publicKey,
          feeRate: targetToroFeeRate,
        }),
      )
    }
    rigUpdates.push({ whirlpool: toroPoolPk.toBase58(), feeRate: Math.min(toroWp.feeRate, targetToroFeeRate) })
  }

  if (feeIxs.length > 0) {
    const res = await simAndOptionalSend({
      conn,
      label: `${mintStr.slice(0, 6)}:fee-drop(${opts.solPoolFeeBps}bp/${opts.toroPoolFeeBps}bp)`,
      ixs: feeIxs,
      feePayer: orcaAuth,
      signers: [orcaAuth],
      managerPk: manager.publicKey,
      orcaAuthPk: orcaAuth.publicKey,
      canonicalWsol331,
      protectedSet,
      floor331Sol: opts.floor331Sol,
      floor12NSol: opts.floor12NSol,
      execute: opts.execute,
      cuLimit: 30_000,
    })
    txResults.push(res)
  } else {
    log(`[muleta-waver] [${mintStr.slice(0, 6)}] Fee rates already <= target (sol=${(solWp.feeRate / 100).toFixed(2)}bp, toro=${toroWp ? (toroWp.feeRate / 100).toFixed(2) : 'n/a'}bp)`)
  }

  // ---------------------------------------------------------------------------
  // Phase 1b (#1000/#1027): Realtime StakePool SolDeposit + Next-Epoch SolWithdrawal SetFee
  //   Supports BOTH 331n-managed (stacc) AND 12N-managed (toroLST-ARpP) StakePools!
  // ---------------------------------------------------------------------------
  let effectiveSolDepositFeeBps = curSolDepositFeeBps
  const targetWithdrawalStepBps = clampStakePoolWithdrawalStepBps(curSolWithdrawalFeeBps, opts.solWithdrawalFeeBps)
  const spManagerKp = sp.manager.equals(manager.publicKey)
    ? manager
    : sp.manager.equals(orcaAuth.publicKey)
      ? orcaAuth
      : null

  if (!opts.skipStakePoolFees && spManagerKp) {
    const spFeeIxs: TransactionInstruction[] = []
    if (curSolDepositFeeBps !== opts.solDepositFeeBps) {
      spFeeIxs.push(
        buildStakePoolSetFeeIx({
          stakePoolProgram: lst.stakePoolProgram,
          stakePool: lst.stakePool,
          manager: spManagerKp.publicKey,
          feeTypeTag: STAKE_POOL_FEE_TYPE_SOL_DEPOSIT,
          numerator: BigInt(opts.solDepositFeeBps),
          denominator: 10_000n,
        }),
      )
    }
    const effectiveQueuedWd = queuedSolWithdrawalFeeBps ?? curSolWithdrawalFeeBps
    if (effectiveQueuedWd !== targetWithdrawalStepBps) {
      spFeeIxs.push(
        buildStakePoolSetFeeIx({
          stakePoolProgram: lst.stakePoolProgram,
          stakePool: lst.stakePool,
          manager: spManagerKp.publicKey,
          feeTypeTag: STAKE_POOL_FEE_TYPE_SOL_WITHDRAWAL,
          numerator: BigInt(targetWithdrawalStepBps),
          denominator: 10_000n,
        }),
      )
    }
    if (opts.burnManagerFeeAtoms > 0n) {
      spFeeIxs.push(
        createBurnInstruction(
          sp.managerFeeAccount,
          mintPk,
          spManagerKp.publicKey,
          opts.burnManagerFeeAtoms,
          [],
          TOKEN_2022_PROGRAM,
        ),
      )
    }
    if (spFeeIxs.length > 0) {
      const spRes = await simAndOptionalSend({
        conn,
        label: `${mintStr.slice(0, 6)}:stakepool-set-fee(dep=${opts.solDepositFeeBps}bp,wd=${targetWithdrawalStepBps}bp)`,
        ixs: spFeeIxs,
        feePayer: orcaAuth,
        signers: spManagerKp.publicKey.equals(orcaAuth.publicKey) ? [orcaAuth] : [orcaAuth, spManagerKp],
        managerPk: manager.publicKey,
        orcaAuthPk: orcaAuth.publicKey,
        canonicalWsol331,
        protectedSet,
        floor331Sol: opts.floor331Sol,
        floor12NSol: opts.floor12NSol,
        execute: opts.execute,
        cuLimit: 60_000,
      })
      txResults.push(spRes)
      effectiveSolDepositFeeBps = opts.solDepositFeeBps
    } else {
      log(
        `[muleta-waver] [${mintStr.slice(0, 6)}] StakePool fees already at target (dep=${curSolDepositFeeBps}bp, wd=${curSolWithdrawalFeeBps}bp, nextWd=${queuedSolWithdrawalFeeBps ?? 'none'}bp)`,
      )
    }
  } else if (!opts.skipStakePoolFees) {
    log(
      `[muleta-waver] [${mintStr.slice(0, 6)}] Skipping StakePool SetFee: manager=${sp.manager.toBase58().slice(0, 8)} (external/PDA-managed)`,
    )
  }

  // ---------------------------------------------------------------------------
  // Phase 2: Capital-Neutral Recoup (if sniped) + 1-TX Atomic Park+Walk+Anchor + Ping
  // ---------------------------------------------------------------------------
  let geom: LaunchMuletaGeometry | null = null
  let skippedReason: string | null = null
  let recoupedSolLamports = 0n

  if (!opts.feeOnly) {
    const ownedPos = await findOwnedWhirlpoolPosition(conn, solPoolPk, [manager.publicKey, orcaAuth.publicKey])
    if (!ownedPos || ownedPos.liquidity <= 0n) {
      log(`[muleta-waver] [${mintStr.slice(0, 6)}] No owned active LP position on ${solPoolPk.toBase58().slice(0, 8)} - skipping wave`)
      return { mint: mintStr, txCount: txResults.length, skippedReason: 'NO_OWNED_POSITION' }
    }
    const posOwnerKp = ownedPos.ownerWallet.equals(manager.publicKey) ? manager : orcaAuth
    const posOwnerLstAta = deriveAta(posOwnerKp.publicKey, mintPk, TOKEN_2022_PROGRAM)

    // Probe existing position amounts before deciding whether recoup or wave is needed
    const existingAmts = computeAmountsForLiquidity(
      solWp.sqrtPrice,
      ownedPos.tickLowerIndex,
      ownedPos.tickUpperIndex,
      ownedPos.liquidity,
    )
    const existingSolAtoms = solIsA ? existingAmts.reqA : existingAmts.reqB
    const existingLstAtoms = solIsA ? existingAmts.reqB : existingAmts.reqA

    // Check if pool was sniped (< MIN_WAVE_SOL_ATOMS left) and needs capital-neutral StakePool WithdrawSol recoup
    let extraSolAtoms = 0n
    let extraLstAtoms = 0n
    let plannedRecoup: RecoupPlan | null = null
    if (existingSolAtoms < MIN_WAVE_SOL_ATOMS) {
      if (!opts.autoRecoup) {
        log(`[muleta-waver] [${mintStr.slice(0, 6)}] Pool SOL=${(Number(existingSolAtoms) / 1e9).toFixed(5)} < ${(Number(MIN_WAVE_SOL_ATOMS) / 1e9).toFixed(3)} and --no-auto-recoup set - skipping`)
        return { mint: mintStr, txCount: txResults.length, skippedReason: 'NEEDS_RECOUP_DISABLED' }
      }
      const [walletLstBal, reserveLamports] = await Promise.all([
        conn.getTokenAccountBalance(posOwnerLstAta, 'confirmed').catch(() => null),
        conn.getBalance(sp.reserveStake, 'confirmed'),
      ])
      const walletLstAtoms = BigInt(walletLstBal?.value.amount ?? '0')
      plannedRecoup = computeRecoupPlan({
        navSol,
        existingSolAtoms,
        existingLstAtoms,
        walletLstAtoms,
        reserveLamports: BigInt(reserveLamports),
        solWithdrawalFeeBps: curSolWithdrawalFeeBps,
        spLastUpdateEpoch: sp.lastUpdateEpoch,
        currentEpoch: epochInfo.epoch,
        maxRecoupSol: opts.maxRecoupSol,
        t22Bps: feeInfo.activeFeeBps,
      })
      if (!plannedRecoup.canRecoup) {
        log(`[muleta-waver] [${mintStr.slice(0, 6)}] Recoup blocked (${plannedRecoup.reason}) - skipping wave`)
        return { mint: mintStr, txCount: txResults.length, skippedReason: `RECOUP_BLOCKED:${plannedRecoup.reason}` }
      }
      extraSolAtoms = plannedRecoup.expectedSolLamports
      extraLstAtoms = plannedRecoup.extraLstToDepositAtoms
    }

    geom = computeLaunchMuletaGeometry({
      navSol,
      t22Bps: feeInfo.activeFeeBps,
      solDepositFeeBps: effectiveSolDepositFeeBps,
      extraSolAtoms,
      extraLstAtoms,
      solIsA,
      tickSpacing: solWp.tickSpacing,
      currentTick: solWp.tickCurrentIndex,
      currentSqrtPrice: solWp.sqrtPrice,
      posTickLower: ownedPos.tickLowerIndex,
      posTickUpper: ownedPos.tickUpperIndex,
      posLiquidity: ownedPos.liquidity,
      bandLowMult: opts.bandLowMult,
      bandHighMult: opts.bandHighMult,
      walkEdgeBps: opts.walkEdgeBps,
    })

    const decision = shouldWaveMuleta({
      existingSolAtoms,
      spotAlreadyInBand: geom.spotAlreadyInBand,
      posTickLower: ownedPos.tickLowerIndex,
      posTickUpper: ownedPos.tickUpperIndex,
      anchorLow: geom.anchorLow,
      anchorHigh: geom.anchorHigh,
      tickSpacing: solWp.tickSpacing,
      nowMs: Date.now(),
      cooldownMs: opts.cooldownMs,
      maxWavesPerDay: opts.maxWavesPerDay,
      enforceCooldown: opts.loop,
      mintState: waveState.mints[mintStr],
    })

    if (!decision.shouldWave) {
      skippedReason = decision.reason
      log(`[muleta-waver] [${mintStr.slice(0, 6)}] Skipping wave: ${decision.reason} (spot=${curSpotSol.toFixed(6)}, sol=${(Number(existingSolAtoms) / 1e9).toFixed(5)})`)
    } else {
      // Execute capital-neutral StakePool WithdrawSol recoup FIRST (if pool SOL was sniped).
      // Stage redeemed SOL into Keeper-isolated 12N (orcaAuth) so Keeper v2.73's 4s fast-tick
      // on 331n can NEVER sweep recouped SOL between Tx A and Tx B (#1035)!
      if (plannedRecoup && plannedRecoup.canRecoup) {
        const withdrawIx = buildStakePoolWithdrawSolIx({
          stakePoolProgram: lst.stakePoolProgram,
          stakePool: lst.stakePool,
          reserveStake: sp.reserveStake,
          burner: posOwnerKp.publicKey,
          burnerTokenAccount: posOwnerLstAta,
          recipientSol: orcaAuth.publicKey,
          managerFeeAccount: sp.managerFeeAccount,
          poolMint: mintPk,
          poolTokens: plannedRecoup.recoupLstAtoms,
        })
        const recRes = await simAndOptionalSend({
          conn,
          label: `${mintStr.slice(0, 6)}:recoup-withdraw-sol(${(Number(plannedRecoup.recoupLstAtoms) / 1e9).toFixed(4)}LST)`,
          ixs: [withdrawIx],
          feePayer: orcaAuth,
          signers: posOwnerKp.publicKey.equals(orcaAuth.publicKey) ? [orcaAuth] : [orcaAuth, posOwnerKp],
          managerPk: manager.publicKey,
          orcaAuthPk: orcaAuth.publicKey,
          canonicalWsol331,
          protectedSet,
          floor331Sol: opts.floor331Sol,
          floor12NSol: opts.floor12NSol,
          execute: opts.execute,
          cuLimit: 65_000,
        })
        txResults.push(recRes)
        recoupedSolLamports = plannedRecoup.expectedSolLamports
      }

      log(
        `[muleta-waver] [${mintStr.slice(0, 6)}] Muleta plan (${decision.reason}): be=${geom.breakEvenSol.toFixed(6)} ` +
          `(dep=${effectiveSolDepositFeeBps}bp, t22=${feeInfo.activeFeeBps}bp, extraSol=${(Number(extraSolAtoms) / 1e9).toFixed(5)}, extraLst=${(Number(extraLstAtoms) / 1e9).toFixed(5)}) ` +
          `band=[${geom.bandLowSol.toFixed(6)}, ${geom.bandHighSol.toFixed(6)}] ` +
          `walk=${geom.walkSpotSol.toFixed(6)} (tick ${geom.currentTick}->${geom.walkTickExact}, aToB=${geom.walkAToB}) ` +
          `park=[${geom.parkLow},${geom.parkHigh}] anchor=[${geom.anchorLow},${geom.anchorHigh}] ` +
          `exSol=${(Number(geom.existingSolAtoms) / 1e9).toFixed(5)} exLst=${(Number(geom.existingLstAtoms) / 1e9).toFixed(5)} ` +
          `ancL=${geom.anchorLiquidity.toString()} ancSol=${(Number(solIsA ? geom.anchorReqA : geom.anchorReqB) / 1e9).toFixed(5)} ` +
          `ancLst=${(Number(solIsA ? geom.anchorReqB : geom.anchorReqA) / 1e9).toFixed(5)} ` +
          `estWithheld=${(Number(geom.estWithheldLstAtoms) / 1e9).toFixed(6)}`,
      )

      const exLowSt = getStartTickIndex(ownedPos.tickLowerIndex, solWp.tickSpacing)
      const exHighSt = getStartTickIndex(ownedPos.tickUpperIndex, solWp.tickSpacing)
      const pkLowSt = getStartTickIndex(geom.parkLow, solWp.tickSpacing)
      const pkHighSt = getStartTickIndex(geom.parkHigh, solWp.tickSpacing)
      const anLowSt = getStartTickIndex(geom.anchorLow, solWp.tickSpacing)
      const anHighSt = getStartTickIndex(geom.anchorHigh, solWp.tickSpacing)
      const walkTa0 = getStartTickIndex(geom.currentTick, solWp.tickSpacing, 0)
      const walkEndSt = getStartTickIndex(geom.walkTickExact, solWp.tickSpacing, 0)
      const walkTa1 = walkEndSt !== walkTa0 ? walkEndSt : walkTa0
      const walkTa2 =
        walkEndSt === walkTa0 || walkEndSt === walkTa1
          ? walkTa1
          : getStartTickIndex(geom.currentTick, solWp.tickSpacing, geom.walkAToB ? -2 : 2)
      const trigTick = geom.walkTickExact
      const trigLimitTick = solIsA ? trigTick - 12 : trigTick + 12
      const trigTa0 = getStartTickIndex(trigTick, solWp.tickSpacing, 0)
      const trigTa1 = getStartTickIndex(trigLimitTick, solWp.tickSpacing, 0)

      const uniqueStarts = [...new Set([exLowSt, exHighSt, pkLowSt, pkHighSt, anLowSt, anHighSt, walkTa0, walkTa1, walkTa2, trigTa0, trigTa1])]
      const taPdas = uniqueStarts.map((st) => deriveTickArrayPda(solPoolPk, st))
      const taAndAtaInfos = await conn.getMultipleAccountsInfo([...taPdas, posOwnerLstAta], 'confirmed')
      const taInfos = taAndAtaInfos.slice(0, taPdas.length)
      const lstAtaInfo = taAndAtaInfos[taPdas.length]
      const rentEx165 = SPL_TOKEN_ACCOUNT_RENT_LAM
      const missingTaIxs: TransactionInstruction[] = []
      for (let i = 0; i < uniqueStarts.length; i++) {
        if (!taInfos[i]) {
          missingTaIxs.push(
            ixInitializeDynamicTickArray({
              whirlpool: solPoolPk,
              funder: orcaAuth.publicKey,
              startTickIndex: uniqueStarts[i]!,
            }),
          )
        }
      }
      if (missingTaIxs.length > 0) {
        const taRes = await simAndOptionalSend({
          conn,
          label: `${mintStr.slice(0, 6)}:init-dyn-tick-arrays(${missingTaIxs.length})`,
          ixs: missingTaIxs,
          feePayer: orcaAuth,
          signers: [orcaAuth],
          managerPk: manager.publicKey,
          orcaAuthPk: orcaAuth.publicKey,
          canonicalWsol331,
          protectedSet,
          floor331Sol: opts.floor331Sol,
          floor12NSol: opts.floor12NSol,
          execute: opts.execute,
          cuLimit: 120_000,
        })
        txResults.push(taRes)
      }

      // Build 1-TX atomic ephemeral-WSOL Park + Walk + Anchor (<= 1,232 B standard v0!).
      // Uses SystemProgram.createAccountWithSeed (saves 64B Ed25519 sig!) and closes atomically
      // inside the SAME tx; NEVER touches 331n's canonical WSOL ATA DrfWXM7a!
      const ephemSeed = `mw${(Date.now() % 1_000_000_000).toString(36)}`
      const ephemWsolPk = await PublicKey.createWithSeed(posOwnerKp.publicKey, ephemSeed, TOKEN_PROGRAM)
      const tokenProgramA = solIsA ? TOKEN_PROGRAM : TOKEN_2022_PROGRAM
      const tokenProgramB = solIsA ? TOKEN_2022_PROGRAM : TOKEN_PROGRAM
      const ownerAcctA = solIsA ? ephemWsolPk : posOwnerLstAta
      const ownerAcctB = solIsA ? posOwnerLstAta : ephemWsolPk

      const maxWithFee = (amt: bigint, isT22: boolean): bigint =>
        isT22
          ? (amt * 10_500n) / BigInt(10_000 - Math.min(4_900, Math.round(feeInfo.activeFeeBps))) + 50_000n
          : (amt * 103n) / 100n + 50_000n

      // When extraSolAtoms > 0 (post-recoup), stage SOL via Keeper-isolated 12N (orcaAuth) so 331n
      // native SOL is never raced by Keeper v2.73 (#1035). When extraSolAtoms === 0, single-signer
      // posOwnerKp saves 96B so even 3-tick-array waves fit cleanly <= 1,232B!
      const use12NStaging = extraSolAtoms > 0n
      const wavePayerKp = use12NStaging ? orcaAuth : posOwnerKp
      const waveCloseDestPk = use12NStaging ? orcaAuth.publicKey : posOwnerKp.publicKey
      const waveSigners =
        use12NStaging && !posOwnerKp.publicKey.equals(orcaAuth.publicKey)
          ? [orcaAuth, posOwnerKp]
          : [wavePayerKp]

      const waveIxs: TransactionInstruction[] = []
      if (!lstAtaInfo) {
        waveIxs.push(
          createAssociatedTokenAccountIdempotentInstruction(
            wavePayerKp.publicKey,
            posOwnerLstAta,
            posOwnerKp.publicKey,
            mintPk,
            TOKEN_2022_PROGRAM,
          ),
        )
      }
      waveIxs.push(
        // Ephemeral WSOL account funded with rent + recouped SOL (reclaimed in-tx by closeAccount!)
        SystemProgram.createAccountWithSeed({
          fromPubkey: wavePayerKp.publicKey,
          basePubkey: posOwnerKp.publicKey,
          seed: ephemSeed,
          newAccountPubkey: ephemWsolPk,
          lamports: rentEx165 + Number(extraSolAtoms),
          space: SPL_TOKEN_ACCOUNT_SIZE,
          programId: TOKEN_PROGRAM,
        }),
        createInitializeAccountInstruction(ephemWsolPk, WSOL_MINT, posOwnerKp.publicKey, TOKEN_PROGRAM),
        ixRepositionLiquidityV2({
          whirlpool: solPoolPk,
          tokenProgramA,
          tokenProgramB,
          positionAuthority: posOwnerKp.publicKey,
          funder: wavePayerKp.publicKey,
          position: ownedPos.positionPda,
          positionTokenAccount: ownedPos.positionTokenAta,
          tokenMintA: solWp.tokenMintA,
          tokenMintB: solWp.tokenMintB,
          tokenOwnerAccountA: ownerAcctA,
          tokenOwnerAccountB: ownerAcctB,
          tokenVaultA: solWp.tokenVaultA,
          tokenVaultB: solWp.tokenVaultB,
          existingTickArrayLower: deriveTickArrayPda(solPoolPk, exLowSt),
          existingTickArrayUpper: deriveTickArrayPda(solPoolPk, exHighSt),
          newTickArrayLower: deriveTickArrayPda(solPoolPk, pkLowSt),
          newTickArrayUpper: deriveTickArrayPda(solPoolPk, pkHighSt),
          newTickLowerIndex: geom.parkLow,
          newTickUpperIndex: geom.parkHigh,
          newLiquidityAmount: geom.parkLiquidity,
          existingRangeTokenMinA: 0n,
          existingRangeTokenMinB: 0n,
          newRangeTokenMaxA: maxWithFee(geom.parkReqA, !solIsA),
          newRangeTokenMaxB: maxWithFee(geom.parkReqB, solIsA),
        }),
        ixSwapV2({
          tokenProgramA,
          tokenProgramB,
          tokenAuthority: posOwnerKp.publicKey,
          whirlpool: solPoolPk,
          tokenMintA: solWp.tokenMintA,
          tokenMintB: solWp.tokenMintB,
          tokenOwnerAccountA: ownerAcctA,
          tokenVaultA: solWp.tokenVaultA,
          tokenOwnerAccountB: ownerAcctB,
          tokenVaultB: solWp.tokenVaultB,
          tickArray0: deriveTickArrayPda(solPoolPk, walkTa0),
          tickArray1: deriveTickArrayPda(solPoolPk, walkTa1),
          tickArray2: deriveTickArrayPda(solPoolPk, walkTa2),
          oracle: deriveOraclePda(solPoolPk),
          amount: 10_000_000n,
          otherAmountThreshold: 0n,
          sqrtPriceLimit: geom.walkSqrtPriceLimit,
          amountSpecifiedIsInput: true,
          aToB: geom.walkAToB,
        }),
        ixRepositionLiquidityV2({
          whirlpool: solPoolPk,
          tokenProgramA,
          tokenProgramB,
          positionAuthority: posOwnerKp.publicKey,
          funder: wavePayerKp.publicKey,
          position: ownedPos.positionPda,
          positionTokenAccount: ownedPos.positionTokenAta,
          tokenMintA: solWp.tokenMintA,
          tokenMintB: solWp.tokenMintB,
          tokenOwnerAccountA: ownerAcctA,
          tokenOwnerAccountB: ownerAcctB,
          tokenVaultA: solWp.tokenVaultA,
          tokenVaultB: solWp.tokenVaultB,
          existingTickArrayLower: deriveTickArrayPda(solPoolPk, pkLowSt),
          existingTickArrayUpper: deriveTickArrayPda(solPoolPk, pkHighSt),
          newTickArrayLower: deriveTickArrayPda(solPoolPk, anLowSt),
          newTickArrayUpper: deriveTickArrayPda(solPoolPk, anHighSt),
          newTickLowerIndex: geom.anchorLow,
          newTickUpperIndex: geom.anchorHigh,
          newLiquidityAmount: geom.anchorLiquidity,
          existingRangeTokenMinA: 0n,
          existingRangeTokenMinB: 0n,
          newRangeTokenMaxA: maxWithFee(geom.anchorReqA, !solIsA),
          newRangeTokenMaxB: maxWithFee(geom.anchorReqB, solIsA),
        }),
        createCloseAccountInstruction(ephemWsolPk, waveCloseDestPk, posOwnerKp.publicKey, [], TOKEN_PROGRAM),
      )

      const waveRes = await simAndOptionalSend({
        conn,
        label: `${mintStr.slice(0, 6)}:muleta-1tx-park+walk+anchor[${geom.anchorLow},${geom.anchorHigh}]`,
        ixs: waveIxs,
        feePayer: wavePayerKp,
        signers: waveSigners,
        managerPk: manager.publicKey,
        orcaAuthPk: orcaAuth.publicKey,
        canonicalWsol331,
        protectedSet,
        floor331Sol: opts.floor331Sol,
        floor12NSol: opts.floor12NSol,
        execute: opts.execute,
        cuLimit: 260_000,
        dryRunChainedCredit12NLamports: !opts.execute && use12NStaging ? recoupedSolLamports : 0n,
      })
      txResults.push(waveRes)

      if (!opts.skipTriggerPing) {
        // Post-wave live sqrtPrice check (#1146/#1151): external snipers (e.g. LionX7R6) frequently backrun
        // Launch-Muleta waves in slot +0/+1! Re-read live pool spot and skip the redundant 2-sig ping if already sniped!
        let alreadySniped = false
        if (opts.execute) {
          try {
            const postPoolAcc = await conn.getAccountInfo(solPoolPk, 'confirmed')
            if (postPoolAcc && postPoolAcc.data.length >= 245) {
              const postWp = parseWhirlpool(postPoolAcc.data)
              const postSpotSol = solIsA
                ? 1 / sqrtPriceX64ToPrice(postWp.sqrtPrice, 9, 9)
                : sqrtPriceX64ToPrice(postWp.sqrtPrice, 9, 9)
              const movedAwayFromWalk =
                postSpotSol < geom.bandLowSol ||
                Math.abs(postWp.tickCurrentIndex - geom.walkTickExact) >= solWp.tickSpacing * 2
              if (movedAwayFromWalk) {
                alreadySniped = true
                log(
                  `[muleta-waver] [${mintStr.slice(0, 6)}] Skipping bot-wakeup-ping: already sniped post-wave ` +
                    `(postSpot=${postSpotSol.toFixed(6)} vs bandLow=${geom.bandLowSol.toFixed(6)}, tick=${postWp.tickCurrentIndex} vs walk=${geom.walkTickExact})`,
                )
              }
            }
          } catch {
            // If post-wave check hits transient RPC hiccup, fall through to ping safely
          }
        }
        if (!alreadySniped) {
          const trigEphem = Keypair.generate()
          const trigLstAta = deriveAta(orcaAuth.publicKey, mintPk, TOKEN_2022_PROGRAM)
          const trigLstAtaInfo = await conn.getAccountInfo(trigLstAta, 'confirmed')
          const trigOwnerA = solIsA ? trigEphem.publicKey : trigLstAta
          const trigOwnerB = solIsA ? trigLstAta : trigEphem.publicKey
          const pingBaseTick = opts.execute ? trigTick : geom.currentTick
          const pingTa0 = getStartTickIndex(pingBaseTick, solWp.tickSpacing, 0)
          const pingLimitTick = solIsA ? pingBaseTick - 12 : pingBaseTick + 12
          const pingTa1 = getStartTickIndex(pingLimitTick, solWp.tickSpacing, 0)
          const trigIxs: TransactionInstruction[] = []
          if (!trigLstAtaInfo) {
            trigIxs.push(
              createAssociatedTokenAccountIdempotentInstruction(
                orcaAuth.publicKey,
                trigLstAta,
                orcaAuth.publicKey,
                mintPk,
                TOKEN_2022_PROGRAM,
              ),
            )
          }
          trigIxs.push(
            SystemProgram.createAccount({
              fromPubkey: orcaAuth.publicKey,
              newAccountPubkey: trigEphem.publicKey,
              lamports: rentEx165 + Number(TRIGGER_SWAP_LAMPORTS),
              space: SPL_TOKEN_ACCOUNT_SIZE,
              programId: TOKEN_PROGRAM,
            }),
            createInitializeAccountInstruction(trigEphem.publicKey, WSOL_MINT, orcaAuth.publicKey, TOKEN_PROGRAM),
            ixSwapV2({
              tokenProgramA,
              tokenProgramB,
              tokenAuthority: orcaAuth.publicKey,
              whirlpool: solPoolPk,
              tokenMintA: solWp.tokenMintA,
              tokenMintB: solWp.tokenMintB,
              tokenOwnerAccountA: trigOwnerA,
              tokenVaultA: solWp.tokenVaultA,
              tokenOwnerAccountB: trigOwnerB,
              tokenVaultB: solWp.tokenVaultB,
              tickArray0: deriveTickArrayPda(solPoolPk, pingTa0),
              tickArray1: deriveTickArrayPda(solPoolPk, pingTa1),
              tickArray2: deriveTickArrayPda(solPoolPk, pingTa1),
              oracle: deriveOraclePda(solPoolPk),
              amount: TRIGGER_SWAP_LAMPORTS,
              otherAmountThreshold: 0n,
              sqrtPriceLimit: tickIndexToSqrtPriceX64(pingLimitTick),
              amountSpecifiedIsInput: true,
              aToB: solIsA,
            }),
            createCloseAccountInstruction(trigEphem.publicKey, orcaAuth.publicKey, orcaAuth.publicKey, [], TOKEN_PROGRAM),
          )
          const trigRes = await simAndOptionalSend({
            conn,
            label: `${mintStr.slice(0, 6)}:bot-wakeup-ping(0.00005SOL)`,
            ixs: trigIxs,
            feePayer: orcaAuth,
            signers: [orcaAuth, trigEphem],
            managerPk: manager.publicKey,
            orcaAuthPk: orcaAuth.publicKey,
            canonicalWsol331,
            protectedSet,
            floor331Sol: opts.floor331Sol,
            floor12NSol: opts.floor12NSol,
            execute: opts.execute,
            cuLimit: 95_000,
          })
          txResults.push(trigRes)
        }
      }

      rigUpdates[0]!.tickLower = geom.anchorLow
      rigUpdates[0]!.tickUpper = geom.anchorHigh
    }
  }

  // Persist receipt, rig JSON & wave cooldown state ONLY on live execution (strict ZERO_DRY_MUTATION!)
  if (opts.execute && txResults.length > 0) {
    syncProtocolKingmakerRigFeeRates(rigUpdates)
    const nowMs = Date.now()
    const today = new Date(nowMs).toISOString().slice(0, 10)
    const prev = waveState.mints[mintStr]
    if (!skippedReason && !opts.feeOnly) {
      waveState.mints[mintStr] = {
        lastWaveAtMs: nowMs,
        utcDay: today,
        wavesToday: prev && prev.utcDay === today ? prev.wavesToday + 1 : 1,
        lastNavSol: navSol,
        totalWaves: (prev?.totalWaves ?? 0) + 1,
      }
      saveWaveState(waveState)
    }
    const receipt = {
      executedAtUtc: new Date(nowMs).toISOString(),
      mode: 'LIVE_EXECUTE',
      epoch: epochInfo.epoch,
      mint: mintStr,
      stakePool: lst.stakePool.toBase58(),
      solPool: solPoolPk.toBase58(),
      toroPool: toroPoolPk.toBase58(),
      preNavSol: navSol,
      activeT22Bps: feeInfo.activeFeeBps,
      solDepositFeeBps: effectiveSolDepositFeeBps,
      solWithdrawalFeeBpsTarget: targetWithdrawalStepBps,
      solPoolFeeBps: opts.solPoolFeeBps,
      toroPoolFeeBps: opts.toroPoolFeeBps,
      recoupedSolLamports: recoupedSolLamports.toString(),
      bandSol: geom ? [geom.bandLowSol, geom.bandHighSol] : null,
      walkSpotSol: geom?.walkSpotSol ?? null,
      anchorTicks: geom ? [geom.anchorLow, geom.anchorHigh] : null,
      canonicalWsol331Touched: false,
      proceedsSplitLamports: '0',
      txs: txResults,
    }
    const tmp = `${RECEIPT_FILE}.tmp.${process.pid}`
    fs.writeFileSync(tmp, JSON.stringify(receipt, null, 2) + '\n')
    fs.renameSync(tmp, RECEIPT_FILE)
    log(`[muleta-waver] [${mintStr.slice(0, 6)}] Live receipt saved -> ${path.basename(RECEIPT_FILE)}`)
  } else if (!opts.execute) {
    log(`[muleta-waver] [${mintStr.slice(0, 6)}] DRY_RUN complete (${txResults.length} simulated txs OK, 0 state mutations)`)
  }

  return { mint: mintStr, txCount: txResults.length, skippedReason }
}

// =============================================================================
// Main Generalized Orchestrator (Single Mint, --all, or Continuous --loop)
// =============================================================================

export async function runLaunchMuletaWaver(opts: MuletaWaverCliOpts): Promise<void> {
  const primaryConn = new Connection(RPC_URL, {
    commitment: 'confirmed',
    wsEndpoint: 'wss://localhost:1',
    disableRetryOnRateLimit: false,
  })
  const backupRpcUrl = (process.env.BACKUP_RPC_URL ?? '').trim()
  const backupConn =
    backupRpcUrl && backupRpcUrl !== RPC_URL
      ? new Connection(backupRpcUrl, {
          commitment: 'confirmed',
          wsEndpoint: 'wss://localhost:1',
          disableRetryOnRateLimit: false,
        })
      : null
  const conn = backupConn
    ? new Proxy(primaryConn, {
        get(target, prop, receiver) {
          const val = Reflect.get(target, prop, receiver)
          if (typeof val !== 'function') return val
          const name = String(prop)
          const isReadMethod = name.startsWith('get') || name === 'simulateTransaction'
          if (!isReadMethod) return val.bind(target)
          return async (...args: unknown[]) => {
            try {
              return await val.apply(target, args)
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err)
              if (
                msg.includes('429') ||
                msg.includes('Too Many Requests') ||
                msg.includes('ECONNRESET') ||
                msg.includes('fetch failed') ||
                msg.includes('502') ||
                msg.includes('503') ||
                msg.includes('504')
              ) {
                const bVal = (backupConn as any)[prop]
                if (typeof bVal === 'function') {
                  return await bVal.apply(backupConn, args)
                }
              }
              throw err
            }
          }
        },
      })
    : primaryConn
  const manager = loadManagerKeypair()
  const orcaAuth = loadOrcaAuthKeypair()
  const canonicalWsol331 = deriveAta(manager.publicKey, WSOL_MINT, TOKEN_PROGRAM)
  const protectedSet = buildProtectedAccountSet()

  let stopping = false
  if (opts.loop) {
    const onSig = () => {
      stopping = true
      log('[muleta-waver] Received stop signal, exiting after current pass...')
    }
    process.on('SIGINT', onSig)
    process.on('SIGTERM', onSig)
  }

  do {
    try {
      const waveState = loadWaveState()
      log(
        `[muleta-waver] mode=${opts.execute ? 'LIVE_EXECUTE' : 'DRY_RUN'} ` +
          `scope=${opts.allLaunchedLsts ? 'ALL_LAUNCHED_LSTS' : opts.mint.toBase58()} ` +
          `loop=${opts.loop} solPoolFee=${opts.solPoolFeeBps}bp toroPoolFee=${opts.toroPoolFeeBps}bp ` +
          `spFees=(dep=${opts.solDepositFeeBps}bp,wd=${opts.solWithdrawalFeeBps}bp) ` +
          `band=[be*${opts.bandLowMult}, be*${opts.bandHighMult}] walkEdge=+${opts.walkEdgeBps}bp ` +
          `floors=(331n>=${opts.floor331Sol}, 12N>=${opts.floor12NSol})`,
      )

      const [snapshot, epochInfo, bal331, bal12N] = await Promise.all([
        discoverProtocolSnapshot(conn),
        conn.getEpochInfo('confirmed'),
        conn.getBalance(manager.publicKey, 'confirmed'),
        conn.getBalance(orcaAuth.publicKey, 'confirmed'),
      ])

      const pre331Sol = bal331 / LAMPORTS_PER_SOL
      const pre12NSol = bal12N / LAMPORTS_PER_SOL
      log(`[muleta-waver] Epoch=${epochInfo.epoch} pre331=${pre331Sol.toFixed(5)} SOL pre12N=${pre12NSol.toFixed(5)} SOL`)

      if (pre331Sol < opts.floor331Sol || pre12NSol < opts.floor12NSol) {
        const msg = `ABORT: wallet floor breach (331n=${pre331Sol.toFixed(5)} < ${opts.floor331Sol} or 12N=${pre12NSol.toFixed(5)} < ${opts.floor12NSol})`
        if (!opts.loop) throw new Error(msg)
        log(`[muleta-waver] ${msg} - sleeping until next cycle`)
      } else {
        const targets: PublicKey[] = opts.allLaunchedLsts
          ? [...snapshot.launchedLstByMint.keys()].map((m) => new PublicKey(m))
          : [opts.mint]
        for (const mintPk of targets) {
          if (stopping) break
          try {
            await runSingleMintMuleta({
              conn,
              manager,
              orcaAuth,
              canonicalWsol331,
              protectedSet,
              snapshot,
              epochInfo,
              mintPk,
              opts,
              waveState,
            })
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err)
            if (!opts.allLaunchedLsts && !opts.loop) throw err
            log(`[muleta-waver] [${mintPk.toBase58().slice(0, 6)}] ERROR: ${msg}`)
          }
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (!opts.loop) throw err
      log(`[muleta-waver] Cycle RPC/runtime error (continuing loop): ${msg}`)
    }

    if (opts.loop && !stopping) {
      await new Promise((resolve) => setTimeout(resolve, opts.intervalMs))
    }
  } while (opts.loop && !stopping)
}

if (import.meta.main) {
  const opts = parseMuletaWaverCli()
  runLaunchMuletaWaver(opts).catch((err) => {
    console.error(`[muleta-waver] FATAL:`, err instanceof Error ? err.message : String(err))
    process.exit(1)
  })
}
