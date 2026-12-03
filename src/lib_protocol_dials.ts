#!/usr/bin/env bun
/**
 * lib_protocol_dials.ts — Wave 10 Universal All-Layer Realtime Protocol Auto-Dial Engine.
 *
 * Autonomous, closed-loop controller for EVERY protocol-layer fee & liquidity dial across toroSOL:
 *   1. Token-2022 Mint Transfer-Fee Auto-Dial   (evaluateT22TransferFeeDial: 125..250bp, ±25bp, >=6h cooldown, epoch+2 idempotent)
 *   2. Sanctum SP12tWFx LST Fee Auto-Dials      (evaluateSanctumLstFeeDials: SolDeposit 0..25bp instant; Sol/StakeWithdrawal 10..50bp <=1.5x cap)
 *   3. Orca Side-Rig Auto-Recenter Watcher      (evaluateSideRigRecenterDial: all 7 non-flagship rigs, atomic zero-rent-leak reposition + T22 self-recovery)
 *   4. Dynamic Flagship Band-Width Controller   (computeFlagshipBandDial: [1.0233x,1.0285x] calm max-L vs [1.0225x,1.0335x] organic-burst wide)
 *   5. External-LP Protocol-Rake Dial           (evaluateExternalLpProtoRakeDial: 25% solo -> 10% when external LPs supply >5% of active L)
 *
 * Hard Guardrails:
 *   - Every on-chain tx simulates with sigVerify: true via simulateOrSendTx() before broadcast.
 *   - 331 native SOL strictly >= 0.185 SOL for fee dials and >= 0.24 SOL for side-rig recentering.
 *   - NEVER touches flagship pool 3m5V1Ufe... / position 88MWfACM... with recenter or competing swaps.
 *   - Persists full live dial telemetry & history to state/protocol_dials_state.json atomically.
 *
 * Usage:
 *   DRY_RUN=1 bun run src/lib_protocol_dials.ts
 *   bun run src/lib_protocol_dials.ts --dry-run
 *   bun run src/lib_protocol_dials.ts --execute [--recenter-live]
 */
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from '@solana/web3.js'
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createCloseAccountInstruction,
  createSyncNativeInstruction,
} from '@solana/spl-token'
import fs from 'node:fs'
import path from 'node:path'
import {
  DeploymentState,
  KEEPER_STATE_FILE,
  MAX_TRANSFER_FEE_ATOMS,
  STATE_DIR,
  TOKEN_2022_PROGRAM,
  TOKEN_PROGRAM,
  WSOL_MINT,
  loadDeployment,
  loadManagerKeypair,
  loadOrcaAuthKeypair,
} from './config'
import {
  PoolFee,
  ixSetStakePoolFee,
  ixSetTransferFee,
  ixWithdrawWithheldFromAccounts,
  parseStakePoolData,
} from './sanctum'
import {
  createConnection,
  log,
  parseTokenBalanceAndWithheld,
  simulateOrSendTx,
} from './tx'
import {
  ParsedPosition,
  ParsedWhirlpool,
  alignTickCeil,
  alignTickFloor,
  computeAmountsForLiquidity,
  computeLiquidityForAmounts,
  deriveAta,
  deriveTickArrayPda,
  getStartTickIndex,
  ixCollectFeesV2,
  ixInitializeDynamicTickArray,
  ixRepositionLiquidityV2,
  ixSetProtocolFeeRate,
  ixUpdateFeesAndRewards,
  parsePosition,
  parseWhirlpool,
} from './whirlpool'
import { computeGraphBridgeTriggerBps, computeKeeperBandBounds } from './lib/epoch_fee_math'

// ------------------------------------------------------------------- constants & guardrails
export const PROTOCOL_DIALS_VERSION = '1.0.0'
export const PROTOCOL_DIALS_STATE_FILE = path.join(STATE_DIR, 'protocol_dials_state.json')
export const KINGMAKER_RIGS_FILE = path.join(STATE_DIR, 'kingmaker_rigs.json')
export const FLEET_TELEMETRY_FILE = path.join(STATE_DIR, 'fleet_telemetry.json')

export const PROTECTED_FLAGSHIP_POOL = '3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up'
export const PROTECTED_FLAGSHIP_POSITION = '88MWfACMczt7nw7EVgWZbbamprqEkq8YQz6N9PJzPCpB'

export const MIN_SOL_FEE_DIAL_GUARD = 0.185
export const MIN_SOL_RECENTER_GUARD = 0.24
export const KEEPER_TORO_CUSHION_ATOMS = 20_000_000n // preserve >= 0.020 toroSOL for keeper waves
export const RECENTER_SOL_WRAP_RESERVE_LAM = 1_500_000n // leave headroom for WSOL wrap cushion + fees
export const RECENTER_SOL_TOPUP_CUSHION_LAM = 500_000n
export const PRIO_FEE_MICRO_LAMPORTS = Number(process.env.PROTOCOL_DIALS_PRIO_FEE ?? '4000')

export function computeRecenterToroBudgetBps(t22Bps: number): bigint {
  const clamped = Math.max(0, Math.min(2_500, Math.round(t22Bps)))
  return BigInt(Math.max(5_000, 10_000 - clamped - 300))
}

export function computeRecenterSolWrapPlan(params: {
  neededSol: bigint
  releasedSol: bigint
  existingWsol: bigint
  extraSolLam: bigint
}): { rawShortfall: bigint; topUpLam: bigint; sufficient: boolean } {
  const availWsol = params.releasedSol + params.existingWsol
  const rawShortfall = params.neededSol > availWsol ? params.neededSol - availWsol : 0n
  if (rawShortfall === 0n) {
    return { rawShortfall: 0n, topUpLam: 0n, sufficient: true }
  }
  if (rawShortfall > params.extraSolLam) {
    return { rawShortfall, topUpLam: 0n, sufficient: false }
  }
  const desired = rawShortfall + RECENTER_SOL_TOPUP_CUSHION_LAM
  const topUpLam = desired <= params.extraSolLam ? desired : params.extraSolLam
  return { rawShortfall, topUpLam, sufficient: true }
}

// 3-Tier Auto-TWAP Aggro Presets (default: 'most-aggro' for live toroSOL!)
export type AggroPreset = 'chill' | 'balanced' | 'most-aggro'

export interface AggroPresetProfile {
  preset: AggroPreset
  t22MinBps: number
  t22MaxBps: number
  t22InitBps: number
  t22StepBps: number
  t22CooldownMs: number
  lpBaseBps: number
  lpElevatedBps: number
  lpShockBps: number
  lpFlashBps: number
  bridgeDetonCooldownMs: number
  /** Nominal 200bp reference trigger (use computeBridgeTriggerBpsForPreset with live T22 fees!). */
  bridgeTriggerDiscountBp: number
  /** Margin above (toroT22Bps + quoteT22Bps) for Graph Bridge flash detonation. */
  bridgeTriggerMarginBp: number
  /** Margin above (2 * toroT22Bps + quoteT22Bps) for Graph Bridge cross-pool double-burn detonation. */
  bridgeCrossMarginBp: number
}

export const AGGRO_PRESET_PROFILES: Record<AggroPreset, AggroPresetProfile> = {
  chill: {
    preset: 'chill',
    t22MinBps: 25,
    t22MaxBps: 100,
    t22InitBps: 50,
    t22StepBps: 15,
    t22CooldownMs: 6 * 3_600_000,
    lpBaseBps: 15,
    lpElevatedBps: 30,
    lpShockBps: 60,
    lpFlashBps: 2,
    bridgeDetonCooldownMs: 600_000,
    bridgeTriggerDiscountBp: 225,
    bridgeTriggerMarginBp: 25,
    bridgeCrossMarginBp: 45,
  },
  balanced: {
    preset: 'balanced',
    t22MinBps: 50,
    t22MaxBps: 250,
    t22InitBps: 150,
    t22StepBps: 35,
    t22CooldownMs: 6 * 3_600_000,
    lpBaseBps: 25,
    lpElevatedBps: 45,
    lpShockBps: 120,
    lpFlashBps: 2,
    bridgeDetonCooldownMs: 450_000,
    bridgeTriggerDiscountBp: 215,
    bridgeTriggerMarginBp: 15,
    bridgeCrossMarginBp: 45,
  },
  'most-aggro': {
    preset: 'most-aggro',
    t22MinBps: 150,
    t22MaxBps: 500, // strictly <= 500bp safe cap so Jupiter/DEX routing stays 100% healthy!
    t22InitBps: 300,
    t22StepBps: 75,
    t22CooldownMs: 2 * 3_600_000, // 2h fast TWAP ratchet
    lpBaseBps: 30,
    lpElevatedBps: 75,
    lpShockBps: 250, // 30..250bp shock capture!
    lpFlashBps: 2, // aggressive 2bp flash detonation!
    bridgeDetonCooldownMs: 240_000, // 4m fast re-detonation cooldown
    bridgeTriggerDiscountBp: 208, // nominal @200bp (live = toroT22Bps + quoteT22Bps + 8)
    bridgeTriggerMarginBp: 8,
    bridgeCrossMarginBp: 30,
  },
}

export function computeBridgeTriggerBpsForPreset(args: {
  toroT22Bps: number
  quoteT22Bps?: number
  preset?: AggroPreset
}): {
  trigBp: number
  crossTrigBp: number
  clearTrigBp: number
  clearCrossBp: number
} {
  const profile = AGGRO_PRESET_PROFILES[args.preset ?? ACTIVE_AGGRO_PRESET]
  return computeGraphBridgeTriggerBps({
    toroT22Bps: args.toroT22Bps,
    quoteT22Bps: args.quoteT22Bps ?? 0,
    triggerMarginBp: profile.bridgeTriggerMarginBp,
    crossMarginBp: profile.bridgeCrossMarginBp,
  })
}

export function resolveAggroPreset(raw?: string): AggroPreset {
  const v = (raw ?? process.env.AGGRO_PRESET ?? 'most-aggro').trim().toLowerCase()
  if (v === 'chill' || v === '0') return 'chill'
  if (v === 'balanced' || v === '1') return 'balanced'
  return 'most-aggro'
}

export const ACTIVE_AGGRO_PRESET: AggroPreset = resolveAggroPreset()
export const ACTIVE_AGGRO_PROFILE: AggroPresetProfile = AGGRO_PRESET_PROFILES[ACTIVE_AGGRO_PRESET]

// Dial bounds & cooldowns (driven by ACTIVE_AGGRO_PRESET; T22 strictly <= 500bp safe cap!)
export const T22_MIN_BPS = ACTIVE_AGGRO_PROFILE.t22MinBps
export const T22_MAX_BPS = Math.min(500, ACTIVE_AGGRO_PROFILE.t22MaxBps)
export const T22_STEP_BPS = ACTIVE_AGGRO_PROFILE.t22StepBps
export const T22_COOLDOWN_MS = ACTIVE_AGGRO_PROFILE.t22CooldownMs

export const LST_SOL_DEPOSIT_MIN_BPS = 0
export const LST_SOL_DEPOSIT_MAX_BPS = 25
export const LST_WITHDRAW_MIN_BPS = 10
export const LST_WITHDRAW_MAX_BPS = 50
export const LST_DEPOSIT_COOLDOWN_MS = 15 * 60_000 // 15m
export const LST_WITHDRAW_COOLDOWN_MS = 60 * 60_000 // 1h

export const RECENTER_EDGE_MARGIN_THRESHOLD_PCT = 10.0 // < 10% of band width from edge (rangeHealthPct < 20%)
export const RECENTER_COOLDOWN_MS = 45 * 60_000 // 45m per rig

export const EXTERNAL_LP_SHARE_THRESHOLD_PCT = 5.0
export const PROTO_RAKE_SOLO_BPS = 2500 // 25%
export const PROTO_RAKE_EXTERNAL_LP_BPS = 1000 // 10% (90% fees to LPs!)
export const PROTO_RAKE_COOLDOWN_MS = 30 * 60_000 // 30m per pool

export const MAX_DIAL_HISTORY = 100

// ------------------------------------------------------------------- types
export interface FullT22TransferFeeConfig {
  supply: bigint
  configAuthority: string | null
  withdrawWithheldAuthority: string | null
  withheldInMint: bigint
  olderEpoch: number
  olderBps: number
  olderMaxFee: bigint
  newerEpoch: number
  newerBps: number
  newerMaxFee: bigint
  activeBps: number
  pendingChange: boolean
}

export interface FullStakePoolFees {
  epochFee: PoolFee
  nextEpochFee: PoolFee | null
  stakeDepositFee: PoolFee
  stakeWithdrawalFee: PoolFee
  nextStakeWithdrawalFee: PoolFee | null
  solDepositFee: PoolFee
  solWithdrawalFee: PoolFee
  nextSolWithdrawalFee: PoolFee | null
}

export interface RigRecord {
  id: string
  rigKey: string
  tier: number
  tierLabel: string
  pair: string
  status: string
  config: string
  whirlpool: string
  tickSpacing: number
  feeRate: number
  feeBps: number
  protocolFeeRate: number
  tokenMintA: string
  tokenMintB: string
  tokenSymbolA: string
  tokenSymbolB: string
  tokenVaultA: string
  tokenVaultB: string
  position: string
  positionMint: string
  positionTokenAccount: string
  tickLower: number
  tickUpper: number
  currentTick: number
  liquidity: string
  poolLiquidity: string
  txSigs?: string[]
  recenteredAtUtc?: string
  [k: string]: unknown
}

export interface KingmakerRigsFile {
  updatedAtUtc?: string
  rigs: RigRecord[]
  [k: string]: unknown
}

export interface DialHistoryEntry {
  ts: string
  dial: 't22' | 'lst' | 'sideRigRecenter' | 'flagshipBand' | 'protoRake'
  target: string
  action: string
  from: string
  to: string
  reason: string
  dryRun: boolean
  simOk: boolean
  cu?: number
  sig?: string | null
}

export interface T22DialResult {
  currentActiveBps: number
  olderBps: number
  olderEpoch: number
  newerBps: number
  newerEpoch: number
  currentEpoch: number
  pendingChange: boolean
  targetBps: number
  externalFillsPerHr: number
  detonatorHitRate: number
  organic24hUsd: number
  action: 'hold' | 'schedule_change' | 'skipped_cooldown' | 'skipped_guard'
  reason: string
  dryRun: boolean
  simulated: boolean
  simOk: boolean
  cu?: number
  sig?: string | null
  lastChangeMs: number
}

export interface LstFeeDialResult {
  reserveSol: number
  tvlSol: number
  reserveRatio: number
  solDepositCurrentBps: number
  solDepositTargetBps: number
  solWithdrawalCurrentBps: number
  solWithdrawalNextBps: number | null
  solWithdrawalTargetBps: number
  stakeWithdrawalCurrentBps: number
  stakeWithdrawalNextBps: number | null
  stakeWithdrawalTargetBps: number
  stakeDepositBps: number
  epochFeeBps: number
  invariantsOk: boolean
  churnDetected: boolean
  action: 'hold' | 'update_fees' | 'skipped_cooldown' | 'skipped_guard'
  changesPlanned: string[]
  reason: string
  dryRun: boolean
  simulated: boolean
  simOk: boolean
  cu?: number
  sig?: string | null
  lastDepositChangeMs: number
  lastWithdrawChangeMs: number
}

export interface SideRigHealthEntry {
  id: string
  rigKey: string
  pair: string
  whirlpool: string
  position: string
  tickSpacing: number
  tickLower: number
  tickUpper: number
  tickCurrent: number
  inRange: boolean
  edgeMarginPct: number
  rangeHealthPct: number
  policy: 'balanced_recenter' | 'single_sided_ask_shield'
  needsRecenter: boolean
  proposedTicks: [number, number] | null
  proposedLiquidity: string | null
  action:
    | 'healthy'
    | 'recenter_ready'
    | 'recenter_executed'
    | 'needs_counter_liquidity'
    | 'skipped_cooldown'
    | 'skipped_guard'
    | 'sim_failed'
  reason: string
  dryRun: boolean
  simulated: boolean
  simOk: boolean
  cu?: number
  sig?: string | null
  lastRecenterMs: number
}

export interface SideRigRecenterDialResult {
  checkedCount: number
  outOfRangeCount: number
  nearEdgeCount: number
  recenterPlannedCount: number
  recenterExecutedCount: number
  rigs: SideRigHealthEntry[]
}

export interface FlagshipBandDialResult {
  mode: 'calm-max-L' | 'organic-burst-wide'
  bandLowMult: number
  bandHighMult: number
  bandWidthBps: number
  organicTurboActive: boolean
  minutesSinceLastOrganic: number | null
  spotPremiumBps: number | null
  reason: string
}

export interface ProtoRakePoolEntry {
  id: string
  pair: string
  whirlpool: string
  config: string
  isFlagship: boolean
  poolLiquidity: string
  ourPositionLiquidity: string
  ourPositionInRange: boolean
  externalLiquiditySharePct: number
  currentProtoRateBps: number
  targetProtoRateBps: number
  action: 'hold' | 'update_proto_rake' | 'skipped_cooldown' | 'skipped_guard'
  reason: string
  dryRun: boolean
  simulated: boolean
  simOk: boolean
  cu?: number
  sig?: string | null
  lastChangeMs: number
}

export interface ProtoRakeDialResult {
  checkedPools: number
  externalLpPoolsDetected: number
  updatesPlanned: number
  updatesExecuted: number
  pools: ProtoRakePoolEntry[]
}

export interface ProtocolDialsState {
  version: string
  updatedAt: string
  dryRun: boolean
  recenterDryRun: boolean
  slot: number
  epoch: number
  operatorSol: number
  navSol: number
  guardrails: {
    minSolFeeDial: number
    minSolRecenter: number
    protectedFlagshipPool: string
    sigVerifyRequired: boolean
  }
  t22: T22DialResult
  lst: LstFeeDialResult
  sideRigs: SideRigRecenterDialResult
  flagshipBand: FlagshipBandDialResult
  protoRake: ProtoRakeDialResult
  cooldowns: {
    t22LastChangeMs: number
    lstDepositLastChangeMs: number
    lstWithdrawLastChangeMs: number
    sideRigLastRecenterMs: Record<string, number>
    protoRakeLastChangeMs: Record<string, number>
  }
  summary: {
    totalActionsPlanned: number
    totalTxsSimulated: number
    totalTxsBroadcast: number
    allSimulationsPassed: boolean
  }
  dialHistory: DialHistoryEntry[]
}

export interface RunUniversalDialsOpts {
  conn?: Connection
  manager?: Keypair
  orcaAuth?: Keypair
  deployment?: DeploymentState
  /** Default true (simulation-only). Set false to broadcast fee/rake dials live. */
  dryRun?: boolean
  /** Default true (simulation-only even if dryRun=false, until explicitly enabled). */
  recenterDryRun?: boolean
  /** Optional explicit zero-burn deposit/withdraw churn signal from keeper/analytics. */
  zeroBurnChurnDetected?: boolean
  /** Optional override for live SOL balance check during tests. */
  nowMs?: number
  /** Whether to persist state/protocol_dials_state.json (default true). */
  persistState?: boolean
}

// ------------------------------------------------------------------- pure helpers & parsers
function round(n: number, decimals = 2): number {
  const f = 10 ** decimals
  return Math.round(n * f) / f
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n))
}

function readJsonSafe<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T
  } catch {
    return null
  }
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2))
  fs.renameSync(tmp, filePath)
}

export function feeToBps(fee: PoolFee | null | undefined): number {
  if (!fee || fee.denominator === 0n) return 0
  return round((Number(fee.numerator) / Number(fee.denominator)) * 10_000, 2)
}

function grossUpT22(netAtoms: bigint, t22Bps: number, extraBufferBps = 200): bigint {
  if (netAtoms <= 0n) return 0n
  const denom = BigInt(Math.max(1, 10_000 - t22Bps))
  const rawGross = (netAtoms * 10_000n + denom - 1n) / denom
  return (rawGross * BigInt(10_000 + extraBufferBps)) / 10_000n + 1_000n
}

/**
 * Parse full Token-2022 TransferFeeConfig extension (older + newer fees & activation epochs).
 */
export function parseFullT22TransferFeeConfig(
  d: Buffer,
  currentEpoch: number,
): FullT22TransferFeeConfig {
  const supply = d.readBigUInt64LE(36)
  let configAuthority: string | null = null
  let withdrawWithheldAuthority: string | null = null
  let withheldInMint = 0n
  let olderEpoch = 0
  let olderBps = 0
  let olderMaxFee = 0n
  let newerEpoch = 0
  let newerBps = 0
  let newerMaxFee = 0n

  if (d.length > 165 && d[165] === 1) {
    let off = 166
    while (off + 4 <= d.length) {
      const type = d.readUInt16LE(off)
      const len = d.readUInt16LE(off + 2)
      if (type === 0) break
      if (type === 1 /* TransferFeeConfig */ && off + 4 + 108 <= d.length) {
        const b = off + 4
        const cfgPk = new PublicKey(d.subarray(b, b + 32))
        const wdPk = new PublicKey(d.subarray(b + 32, b + 64))
        configAuthority = cfgPk.equals(PublicKey.default) ? null : cfgPk.toBase58()
        withdrawWithheldAuthority = wdPk.equals(PublicKey.default) ? null : wdPk.toBase58()
        withheldInMint = d.readBigUInt64LE(b + 64)
        olderEpoch = Number(d.readBigUInt64LE(b + 72))
        olderMaxFee = d.readBigUInt64LE(b + 80)
        olderBps = d.readUInt16LE(b + 88)
        newerEpoch = Number(d.readBigUInt64LE(b + 90))
        newerMaxFee = d.readBigUInt64LE(b + 98)
        newerBps = d.readUInt16LE(b + 106)
        break
      }
      off += 4 + len
    }
  }

  const activeBps = currentEpoch >= newerEpoch ? newerBps : olderBps
  const pendingChange = newerEpoch > currentEpoch && newerBps !== olderBps

  return {
    supply,
    configAuthority,
    withdrawWithheldAuthority,
    withheldInMint,
    olderEpoch,
    olderBps,
    olderMaxFee,
    newerEpoch,
    newerBps,
    newerMaxFee,
    activeBps,
    pendingChange,
  }
}

/**
 * Parse ALL SPL/Sanctum StakePool fee fields including FutureEpoch<Fee> scheduled next-epoch changes.
 */
export function parseFullStakePoolFees(d: Buffer): FullStakePoolFees {
  const readFee = (off: number): PoolFee => ({
    denominator: d.readBigUInt64LE(off),
    numerator: d.readBigUInt64LE(off + 8),
  })
  const readFutureFee = (off: number): [PoolFee | null, number] => {
    const tag = d[off]
    if (tag === 0) return [null, off + 1]
    return [readFee(off + 1), off + 17]
  }
  const skipOptPk = (off: number): number => (d[off] === 0 ? off + 1 : off + 33)

  let off = 330
  const epochFee = readFee(off)
  off += 16
  const [nextEpochFee, off1] = readFutureFee(off)
  off = off1
  off = skipOptPk(off) // preferred_deposit_validator
  off = skipOptPk(off) // preferred_withdraw_validator
  const stakeDepositFee = readFee(off)
  off += 16
  const stakeWithdrawalFee = readFee(off)
  off += 16
  const [nextStakeWithdrawalFee, off2] = readFutureFee(off)
  off = off2
  off += 1 // stake_referral_fee
  off = skipOptPk(off) // sol_deposit_authority
  const solDepositFee = readFee(off)
  off += 16
  off += 1 // sol_referral_fee
  off = skipOptPk(off) // sol_withdraw_authority
  const solWithdrawalFee = readFee(off)
  off += 16
  const [nextSolWithdrawalFee] = readFutureFee(off)

  return {
    epochFee,
    nextEpochFee,
    stakeDepositFee,
    stakeWithdrawalFee,
    nextStakeWithdrawalFee,
    solDepositFee,
    solWithdrawalFee,
    nextSolWithdrawalFee,
  }
}

/**
 * Compute SPL StakePool safe withdrawal fee target respecting the <= 1.5x per-epoch increase rule.
 */
export function computeSafeWithdrawalStepBps(currentBps: number, desiredBps: number): number {
  const clampedDesired = clamp(Math.round(desiredBps), LST_WITHDRAW_MIN_BPS, LST_WITHDRAW_MAX_BPS)
  if (clampedDesired <= currentBps) return clampedDesired
  // SPL StakePool enforces new_fee <= old_fee * 3 / 2 (strict integer floor)
  const maxStepUp = currentBps === 0 ? 15 : Math.floor((currentBps * 3) / 2)
  return clamp(Math.min(clampedDesired, maxStepUp), LST_WITHDRAW_MIN_BPS, LST_WITHDRAW_MAX_BPS)
}

/**
 * Compute rangeHealthPct (0% = OOR, 100% = dead center) and edgeMarginPct (% of total span to nearest edge).
 */
export function computeTickRangeHealth(
  tickLower: number,
  tickUpper: number,
  tickCurrent: number,
): { inRange: boolean; edgeMarginPct: number; rangeHealthPct: number } {
  const span = Math.max(1, tickUpper - tickLower)
  const inRange = tickCurrent >= tickLower && tickCurrent < tickUpper
  if (!inRange) {
    return { inRange: false, edgeMarginPct: 0, rangeHealthPct: 0 }
  }
  const distLower = tickCurrent - tickLower
  const distUpper = tickUpper - 1 - tickCurrent
  const distNearest = Math.max(0, Math.min(distLower, distUpper))
  const edgeMarginPct = round((distNearest / span) * 100, 2)
  const rangeHealthPct = round(Math.min(100, (distNearest / (span / 2)) * 100), 1)
  return { inRange: true, edgeMarginPct, rangeHealthPct }
}

interface TelemetryMetrics {
  externalFillsPerHr: number
  detonatorHitRate: number
  organic24hUsd: number
  organicTurboActive: boolean
  lastOrganicEventMs: number | null
  spotPremiumBps: number | null
}

function readExternalTelemetryMetrics(nowMs: number): TelemetryMetrics {
  const ft = readJsonSafe<Record<string, unknown>>(FLEET_TELEMETRY_FILE)
  const ks = readJsonSafe<Record<string, unknown>>(KEEPER_STATE_FILE)

  // Extract side-rig external fills + detonator hit rate from fleet_telemetry.json
  const rigs = Array.isArray(ft?.kingmakerRigs) ? (ft!.kingmakerRigs as Record<string, unknown>[]) : []
  const sideRigs = rigs.filter((r) => r.isProtectedFlagship !== true)
  const sideRigFills = sideRigs.reduce((s, r) => s + Number(r.arbFills ?? 0), 0)
  const sideRigVolUsd = sideRigs.reduce((s, r) => s + Number(r.inducedVolumeUsd ?? 0), 0)
  const headline = (ft?.headline ?? {}) as Record<string, unknown>
  const detonationsTotal = Number(headline.totalCascadeDetonations ?? 0)
  const meta = (ft?.meta ?? {}) as Record<string, unknown>
  const uptimeHours = Math.max(1.0, Number(meta.uptimeHours ?? 12.0))

  // Also inspect recentFills timestamps (last 6h rolling external fills on toroSOL side rigs)
  const recentFills = Array.isArray(ft?.recentFills) ? (ft!.recentFills as Record<string, unknown>[]) : []
  const toroPoolSet = new Set(sideRigs.map((r) => String(r.pool ?? '')))
  const sixHrAgo = nowMs - 6 * 3_600_000
  const recentToroSideFills6h = recentFills.filter((f) => {
    const pool = String(f.pool ?? '')
    const tsMs = Date.parse(String(f.ts ?? f.time ?? ''))
    return toroPoolSet.has(pool) && Number.isFinite(tsMs) && tsMs >= sixHrAgo
  }).length

  const externalFillsPerHr = round(
    recentToroSideFills6h > 0 ? recentToroSideFills6h / 6.0 : sideRigFills / uptimeHours,
    3,
  )
  const detonatorHitRate =
    detonationsTotal > 0 ? round(Math.min(1, sideRigFills / detonationsTotal), 3) : 0

  // Estimate organic 24h volume from keeper/captureModel or side-rig volume
  const captureModel = (ft?.captureModel ?? {}) as Record<string, unknown>
  const organic24hUsd = round(
    Number(captureModel.organicVol24hUsd ?? captureModel.estOrganic24hUsd ?? sideRigVolUsd),
    2,
  )

  const autoDials = (ks?.autoDials ?? {}) as Record<string, unknown>
  const organicTurboActive = Boolean(autoDials.organicTurboActive)
  const lastOrganicEventMs =
    typeof ks?.lastOrganicEventMs === 'number' && ks.lastOrganicEventMs > 0
      ? ks.lastOrganicEventMs
      : null

  const flagship = rigs.find((r) => r.isProtectedFlagship === true)
  const spotPremiumBps =
    typeof flagship?.premiumVsNavBps === 'number' ? round(flagship.premiumVsNavBps, 1) : null

  return {
    externalFillsPerHr,
    detonatorHitRate,
    organic24hUsd,
    organicTurboActive,
    lastOrganicEventMs,
    spotPremiumBps,
  }
}

function loadPrevState(): Partial<ProtocolDialsState> | null {
  return readJsonSafe<Partial<ProtocolDialsState>>(PROTOCOL_DIALS_STATE_FILE)
}

// ------------------------------------------------------------------- DIAL 1: Token-2022 Transfer Fee
/**
 * Epoch 1103/1104 Zeno activation-starvation guard:
 * SPL Token-2022 SetTransferFee ALWAYS overwrites newerTransferFee.epoch = currentEpoch + 2.
 * Whenever a pending fee change is already scheduled for next epoch or later
 * (cfg.pendingChange && cfg.newerEpoch >= currentEpoch + 1), hold strictly so an imminent
 * activation (e.g. Epoch 1104 450bp during Epoch 1103) is never deferred to Epoch+2 (1105).
 */
export function shouldHoldForPendingT22Activation(
  cfg: Pick<FullT22TransferFeeConfig, 'pendingChange' | 'newerEpoch'>,
  currentEpoch: number,
): boolean {
  return Boolean(cfg.pendingChange && cfg.newerEpoch >= currentEpoch + 1)
}

export async function evaluateT22TransferFeeDial(args: {
  conn: Connection
  manager: Keypair
  mint: PublicKey
  mintAccountData: Buffer
  currentEpoch: number
  operatorSol: number
  telemetry: TelemetryMetrics
  lastChangeMs: number
  nowMs: number
  dryRun: boolean
}): Promise<{ result: T22DialResult; historyEntry?: DialHistoryEntry }> {
  const cfg = parseFullT22TransferFeeConfig(args.mintAccountData, args.currentEpoch)
  // Base reference for step calculation is newerBps (handles epoch+2 scheduled value idempotently)
  const referenceBps = cfg.newerBps

  let targetBps = referenceBps
  let reason = `External velocity steady (${args.telemetry.externalFillsPerHr} fills/hr, hitRate=${args.telemetry.detonatorHitRate}, org24h=$${args.telemetry.organic24hUsd}, preset=${ACTIVE_AGGRO_PRESET}) — holding ${referenceBps}bp`

  if (
    referenceBps < ACTIVE_AGGRO_PROFILE.t22InitBps &&
    (ACTIVE_AGGRO_PRESET === 'most-aggro' || args.telemetry.externalFillsPerHr >= 0.5)
  ) {
    targetBps = clamp(ACTIVE_AGGRO_PROFILE.t22InitBps, T22_MIN_BPS, T22_MAX_BPS)
    reason = `Preset '${ACTIVE_AGGRO_PRESET}' init target (${ACTIVE_AGGRO_PROFILE.t22InitBps}bp, env ${T22_MIN_BPS}..${T22_MAX_BPS}bp) — step UP ${referenceBps}bp -> ${targetBps}bp for Epoch+2 Burn-to-NAV`
  } else if (args.telemetry.externalFillsPerHr >= 3.0 || args.telemetry.organic24hUsd >= 10_000) {
    targetBps = clamp(referenceBps + T22_STEP_BPS, T22_MIN_BPS, T22_MAX_BPS)
    reason = `High external velocity (${args.telemetry.externalFillsPerHr} fills/hr, org24h=$${args.telemetry.organic24hUsd}, preset=${ACTIVE_AGGRO_PRESET}) — step UP +${T22_STEP_BPS}bp to ${targetBps}bp to accelerate Burn-to-NAV`
  } else if (args.telemetry.externalFillsPerHr < 0.5 && args.telemetry.detonatorHitRate < 0.15) {
    targetBps = clamp(referenceBps - T22_STEP_BPS, T22_MIN_BPS, T22_MAX_BPS)
    reason = `Sluggish external velocity (${args.telemetry.externalFillsPerHr} fills/hr, hitRate=${args.telemetry.detonatorHitRate}, preset=${ACTIVE_AGGRO_PRESET}) — step DOWN -${T22_STEP_BPS}bp to ${targetBps}bp to cut cross-DEX arb friction`
  }

  // Zeno activation-starvation guard: never overwrite an already-pending Epoch+1/Epoch+2 fee activation.
  if (shouldHoldForPendingT22Activation(cfg, args.currentEpoch)) {
    return {
      result: {
        currentActiveBps: cfg.activeBps,
        olderBps: cfg.olderBps,
        olderEpoch: cfg.olderEpoch,
        newerBps: cfg.newerBps,
        newerEpoch: cfg.newerEpoch,
        currentEpoch: args.currentEpoch,
        pendingChange: cfg.pendingChange,
        targetBps: cfg.newerBps,
        externalFillsPerHr: args.telemetry.externalFillsPerHr,
        detonatorHitRate: args.telemetry.detonatorHitRate,
        organic24hUsd: args.telemetry.organic24hUsd,
        action: 'hold',
        reason: `Pending T22 change to ${cfg.newerBps}bp activates at Epoch ${cfg.newerEpoch} (cur=${args.currentEpoch}); holding to prevent Epoch+2 Zeno deferral (candidate=${targetBps}bp)`,
        dryRun: args.dryRun,
        simulated: false,
        simOk: true,
        lastChangeMs: args.lastChangeMs,
      },
    }
  }

  // Idempotency: skip if newerTransferFee already matches targetBps
  if (cfg.newerBps === targetBps) {
    return {
      result: {
        currentActiveBps: cfg.activeBps,
        olderBps: cfg.olderBps,
        olderEpoch: cfg.olderEpoch,
        newerBps: cfg.newerBps,
        newerEpoch: cfg.newerEpoch,
        currentEpoch: args.currentEpoch,
        pendingChange: cfg.pendingChange,
        targetBps,
        externalFillsPerHr: args.telemetry.externalFillsPerHr,
        detonatorHitRate: args.telemetry.detonatorHitRate,
        organic24hUsd: args.telemetry.organic24hUsd,
        action: 'hold',
        reason:
          cfg.pendingChange
            ? `Epoch+${cfg.newerEpoch - args.currentEpoch} change to ${cfg.newerBps}bp already scheduled on-chain (idempotent)`
            : reason,
        dryRun: args.dryRun,
        simulated: false,
        simOk: true,
        lastChangeMs: args.lastChangeMs,
      },
    }
  }

  // Authority & guardrails
  if (cfg.configAuthority !== args.manager.publicKey.toBase58()) {
    return {
      result: {
        currentActiveBps: cfg.activeBps,
        olderBps: cfg.olderBps,
        olderEpoch: cfg.olderEpoch,
        newerBps: cfg.newerBps,
        newerEpoch: cfg.newerEpoch,
        currentEpoch: args.currentEpoch,
        pendingChange: cfg.pendingChange,
        targetBps,
        externalFillsPerHr: args.telemetry.externalFillsPerHr,
        detonatorHitRate: args.telemetry.detonatorHitRate,
        organic24hUsd: args.telemetry.organic24hUsd,
        action: 'skipped_guard',
        reason: `transferFeeConfigAuthority (${cfg.configAuthority ?? 'none'}) != manager`,
        dryRun: args.dryRun,
        simulated: false,
        simOk: false,
        lastChangeMs: args.lastChangeMs,
      },
    }
  }

  const cooldownLeftMs = args.lastChangeMs + T22_COOLDOWN_MS - args.nowMs
  if (args.lastChangeMs > 0 && cooldownLeftMs > 0) {
    return {
      result: {
        currentActiveBps: cfg.activeBps,
        olderBps: cfg.olderBps,
        olderEpoch: cfg.olderEpoch,
        newerBps: cfg.newerBps,
        newerEpoch: cfg.newerEpoch,
        currentEpoch: args.currentEpoch,
        pendingChange: cfg.pendingChange,
        targetBps,
        externalFillsPerHr: args.telemetry.externalFillsPerHr,
        detonatorHitRate: args.telemetry.detonatorHitRate,
        organic24hUsd: args.telemetry.organic24hUsd,
        action: 'skipped_cooldown',
        reason: `Cooldown active (${(cooldownLeftMs / 60_000).toFixed(1)}m remaining of ${(T22_COOLDOWN_MS / 3_600_000).toFixed(1)}h) for ${cfg.newerBps}bp -> ${targetBps}bp`,
        dryRun: args.dryRun,
        simulated: false,
        simOk: true,
        lastChangeMs: args.lastChangeMs,
      },
    }
  }

  if (args.operatorSol < MIN_SOL_FEE_DIAL_GUARD) {
    return {
      result: {
        currentActiveBps: cfg.activeBps,
        olderBps: cfg.olderBps,
        olderEpoch: cfg.olderEpoch,
        newerBps: cfg.newerBps,
        newerEpoch: cfg.newerEpoch,
        currentEpoch: args.currentEpoch,
        pendingChange: cfg.pendingChange,
        targetBps,
        externalFillsPerHr: args.telemetry.externalFillsPerHr,
        detonatorHitRate: args.telemetry.detonatorHitRate,
        organic24hUsd: args.telemetry.organic24hUsd,
        action: 'skipped_guard',
        reason: `Operator SOL ${args.operatorSol.toFixed(4)} < ${MIN_SOL_FEE_DIAL_GUARD} guard`,
        dryRun: args.dryRun,
        simulated: false,
        simOk: false,
        lastChangeMs: args.lastChangeMs,
      },
    }
  }

  const ix = ixSetTransferFee({
    mint: args.mint,
    authority: args.manager.publicKey,
    bps: targetBps,
    maxFee: MAX_TRANSFER_FEE_ATOMS,
  })
  const sim = await simulateOrSendTx(args.conn, [ix], args.manager, [], {
    cuLimit: 60_000,
    cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
    dryRun: args.dryRun,
    label: `dial:t22-fee:${cfg.newerBps}bp->${targetBps}bp(ep${args.currentEpoch + 2})`,
  })

  const updatedChangeMs = !args.dryRun && sim.sig ? args.nowMs : args.lastChangeMs
  const historyEntry: DialHistoryEntry = {
    ts: new Date(args.nowMs).toISOString(),
    dial: 't22',
    target: args.mint.toBase58(),
    action: 'schedule_change',
    from: `${cfg.newerBps}bp`,
    to: `${targetBps}bp (ep ${args.currentEpoch + 2})`,
    reason,
    dryRun: args.dryRun,
    simOk: true,
    cu: sim.unitsConsumed,
    sig: sim.sig,
  }

  return {
    result: {
      currentActiveBps: cfg.activeBps,
      olderBps: cfg.olderBps,
      olderEpoch: cfg.olderEpoch,
      newerBps: cfg.newerBps,
      newerEpoch: cfg.newerEpoch,
      currentEpoch: args.currentEpoch,
      pendingChange: cfg.pendingChange,
      targetBps,
      externalFillsPerHr: args.telemetry.externalFillsPerHr,
      detonatorHitRate: args.telemetry.detonatorHitRate,
      organic24hUsd: args.telemetry.organic24hUsd,
      action: 'schedule_change',
      reason,
      dryRun: args.dryRun,
      simulated: true,
      simOk: true,
      cu: sim.unitsConsumed,
      sig: sim.sig,
      lastChangeMs: updatedChangeMs,
    },
    historyEntry,
  }
}

// ------------------------------------------------------------------- DIAL 2: Sanctum SP12tWFx LST Fee Dials
export async function evaluateSanctumLstFeeDials(args: {
  conn: Connection
  manager: Keypair
  stakePool: PublicKey
  stakePoolAccountData: Buffer
  reserveLamports: bigint
  operatorSol: number
  zeroBurnChurnDetected: boolean
  lastDepositChangeMs: number
  lastWithdrawChangeMs: number
  nowMs: number
  dryRun: boolean
}): Promise<{ result: LstFeeDialResult; historyEntry?: DialHistoryEntry }> {
  const sp = parseStakePoolData(args.stakePoolAccountData)
  const fullFees = parseFullStakePoolFees(args.stakePoolAccountData)

  const tvlSol = Number(sp.totalLamports) / LAMPORTS_PER_SOL
  const reserveSol = Number(args.reserveLamports) / LAMPORTS_PER_SOL
  const reserveRatio = tvlSol > 0 ? round(reserveSol / tvlSol, 4) : 0

  const solDepositCurrentBps = feeToBps(fullFees.solDepositFee)
  const solWithdrawalCurrentBps = feeToBps(fullFees.solWithdrawalFee)
  const solWithdrawalNextBps = fullFees.nextSolWithdrawalFee ? feeToBps(fullFees.nextSolWithdrawalFee) : null
  const stakeWithdrawalCurrentBps = feeToBps(fullFees.stakeWithdrawalFee)
  const stakeWithdrawalNextBps = fullFees.nextStakeWithdrawalFee ? feeToBps(fullFees.nextStakeWithdrawalFee) : null
  const stakeDepositBps = feeToBps(fullFees.stakeDepositFee)
  const epochFeeBps = feeToBps(fullFees.epochFee)
  const invariantsOk = stakeDepositBps === 0 && epochFeeBps === 0

  // 2a. SolDepositFee (instant same-block): 0bp normally; 15bp only on detected zero-burn churn
  const solDepositTargetBps = args.zeroBurnChurnDetected
    ? clamp(15, LST_SOL_DEPOSIT_MIN_BPS, LST_SOL_DEPOSIT_MAX_BPS)
    : 0

  // 2b. SolWithdrawalFee & StakeWithdrawalFee (next-epoch SPL rule w/ <=1.5x increase cap)
  let desiredWithdrawBps: number
  if (reserveRatio >= 0.65) {
    desiredWithdrawBps = 15
  } else if (reserveRatio >= 0.35) {
    desiredWithdrawBps = 25
  } else {
    desiredWithdrawBps = 50
  }

  const solWithdrawalTargetBps = computeSafeWithdrawalStepBps(solWithdrawalCurrentBps, desiredWithdrawBps)
  const stakeWithdrawalTargetBps = computeSafeWithdrawalStepBps(stakeWithdrawalCurrentBps, desiredWithdrawBps)

  const solWithdrawEffectiveTarget = solWithdrawalNextBps ?? solWithdrawalCurrentBps
  const stakeWithdrawEffectiveTarget = stakeWithdrawalNextBps ?? stakeWithdrawalCurrentBps

  const needSolDepositChange = solDepositCurrentBps !== solDepositTargetBps
  const needSolWithdrawChange = solWithdrawEffectiveTarget !== solWithdrawalTargetBps
  const needStakeWithdrawChange = stakeWithdrawEffectiveTarget !== stakeWithdrawalTargetBps

  const changesPlanned: string[] = []
  const ixs: TransactionInstruction[] = []

  const depositCooldownReady = args.lastDepositChangeMs === 0 || args.nowMs - args.lastDepositChangeMs >= LST_DEPOSIT_COOLDOWN_MS
  const withdrawCooldownReady = args.lastWithdrawChangeMs === 0 || args.nowMs - args.lastWithdrawChangeMs >= LST_WITHDRAW_COOLDOWN_MS

  if (needSolDepositChange && depositCooldownReady) {
    changesPlanned.push(`SolDeposit ${solDepositCurrentBps}bp->${solDepositTargetBps}bp`)
    ixs.push(
      ixSetStakePoolFee({
        stakePool: args.stakePool,
        manager: args.manager.publicKey,
        feeType: { kind: 'SolDeposit', fee: { numerator: BigInt(solDepositTargetBps), denominator: 10_000n } },
      }),
    )
  }
  if (needSolWithdrawChange && withdrawCooldownReady) {
    changesPlanned.push(`SolWithdrawal ${solWithdrawEffectiveTarget}bp->${solWithdrawalTargetBps}bp`)
    ixs.push(
      ixSetStakePoolFee({
        stakePool: args.stakePool,
        manager: args.manager.publicKey,
        feeType: { kind: 'SolWithdrawal', fee: { numerator: BigInt(solWithdrawalTargetBps), denominator: 10_000n } },
      }),
    )
  }
  if (needStakeWithdrawChange && withdrawCooldownReady) {
    changesPlanned.push(`StakeWithdrawal ${stakeWithdrawEffectiveTarget}bp->${stakeWithdrawalTargetBps}bp`)
    ixs.push(
      ixSetStakePoolFee({
        stakePool: args.stakePool,
        manager: args.manager.publicKey,
        feeType: { kind: 'StakeWithdrawal', fee: { numerator: BigInt(stakeWithdrawalTargetBps), denominator: 10_000n } },
      }),
    )
  }

  const anyDesired = needSolDepositChange || needSolWithdrawChange || needStakeWithdrawChange
  if (!anyDesired) {
    return {
      result: {
        reserveSol: round(reserveSol, 6),
        tvlSol: round(tvlSol, 6),
        reserveRatio,
        solDepositCurrentBps,
        solDepositTargetBps,
        solWithdrawalCurrentBps,
        solWithdrawalNextBps,
        solWithdrawalTargetBps,
        stakeWithdrawalCurrentBps,
        stakeWithdrawalNextBps,
        stakeWithdrawalTargetBps,
        stakeDepositBps,
        epochFeeBps,
        invariantsOk,
        churnDetected: args.zeroBurnChurnDetected,
        action: 'hold',
        changesPlanned: [],
        reason: `All LST fees already optimal for reserveRatio=${(reserveRatio * 100).toFixed(1)}% (SolDep=${solDepositCurrentBps}bp, SolWd=${solWithdrawEffectiveTarget}bp, StakeWd=${stakeWithdrawEffectiveTarget}bp, StakeDep=${stakeDepositBps}bp, Epoch=${epochFeeBps}bp)`,
        dryRun: args.dryRun,
        simulated: false,
        simOk: true,
        lastDepositChangeMs: args.lastDepositChangeMs,
        lastWithdrawChangeMs: args.lastWithdrawChangeMs,
      },
    }
  }

  if (ixs.length === 0) {
    return {
      result: {
        reserveSol: round(reserveSol, 6),
        tvlSol: round(tvlSol, 6),
        reserveRatio,
        solDepositCurrentBps,
        solDepositTargetBps,
        solWithdrawalCurrentBps,
        solWithdrawalNextBps,
        solWithdrawalTargetBps,
        stakeWithdrawalCurrentBps,
        stakeWithdrawalNextBps,
        stakeWithdrawalTargetBps,
        stakeDepositBps,
        epochFeeBps,
        invariantsOk,
        churnDetected: args.zeroBurnChurnDetected,
        action: 'skipped_cooldown',
        changesPlanned: [],
        reason: `Cooldown active for pending LST fee update (reserveRatio=${(reserveRatio * 100).toFixed(1)}%)`,
        dryRun: args.dryRun,
        simulated: false,
        simOk: true,
        lastDepositChangeMs: args.lastDepositChangeMs,
        lastWithdrawChangeMs: args.lastWithdrawChangeMs,
      },
    }
  }

  if (!sp.manager.equals(args.manager.publicKey) || args.operatorSol < MIN_SOL_FEE_DIAL_GUARD) {
    return {
      result: {
        reserveSol: round(reserveSol, 6),
        tvlSol: round(tvlSol, 6),
        reserveRatio,
        solDepositCurrentBps,
        solDepositTargetBps,
        solWithdrawalCurrentBps,
        solWithdrawalNextBps,
        solWithdrawalTargetBps,
        stakeWithdrawalCurrentBps,
        stakeWithdrawalNextBps,
        stakeWithdrawalTargetBps,
        stakeDepositBps,
        epochFeeBps,
        invariantsOk,
        churnDetected: args.zeroBurnChurnDetected,
        action: 'skipped_guard',
        changesPlanned,
        reason: !sp.manager.equals(args.manager.publicKey)
          ? `StakePool manager mismatch`
          : `Operator SOL ${args.operatorSol.toFixed(4)} < ${MIN_SOL_FEE_DIAL_GUARD} guard`,
        dryRun: args.dryRun,
        simulated: false,
        simOk: false,
        lastDepositChangeMs: args.lastDepositChangeMs,
        lastWithdrawChangeMs: args.lastWithdrawChangeMs,
      },
    }
  }

  const sim = await simulateOrSendTx(args.conn, ixs, args.manager, [], {
    cuLimit: 60_000 + ixs.length * 25_000,
    cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
    dryRun: args.dryRun,
    label: `dial:lst-fees:${changesPlanned.join(',')}`,
  })

  const didBroadcast = !args.dryRun && Boolean(sim.sig)
  const newDepMs = didBroadcast && needSolDepositChange ? args.nowMs : args.lastDepositChangeMs
  const newWdMs = didBroadcast && (needSolWithdrawChange || needStakeWithdrawChange) ? args.nowMs : args.lastWithdrawChangeMs
  const reason = `reserveRatio=${(reserveRatio * 100).toFixed(1)}% -> ${changesPlanned.join(', ')}`

  const historyEntry: DialHistoryEntry = {
    ts: new Date(args.nowMs).toISOString(),
    dial: 'lst',
    target: args.stakePool.toBase58(),
    action: 'update_fees',
    from: `dep=${solDepositCurrentBps}bp,wd=${solWithdrawalCurrentBps}/${stakeWithdrawalCurrentBps}bp`,
    to: `dep=${solDepositTargetBps}bp,wd=${solWithdrawalTargetBps}/${stakeWithdrawalTargetBps}bp`,
    reason,
    dryRun: args.dryRun,
    simOk: true,
    cu: sim.unitsConsumed,
    sig: sim.sig,
  }

  return {
    result: {
      reserveSol: round(reserveSol, 6),
      tvlSol: round(tvlSol, 6),
      reserveRatio,
      solDepositCurrentBps,
      solDepositTargetBps,
      solWithdrawalCurrentBps,
      solWithdrawalNextBps,
      solWithdrawalTargetBps,
      stakeWithdrawalCurrentBps,
      stakeWithdrawalNextBps,
      stakeWithdrawalTargetBps,
      stakeDepositBps,
      epochFeeBps,
      invariantsOk,
      churnDetected: args.zeroBurnChurnDetected,
      action: 'update_fees',
      changesPlanned,
      reason,
      dryRun: args.dryRun,
      simulated: true,
      simOk: true,
      cu: sim.unitsConsumed,
      sig: sim.sig,
      lastDepositChangeMs: newDepMs,
      lastWithdrawChangeMs: newWdMs,
    },
    historyEntry,
  }
}

// ------------------------------------------------------------------- DIAL 3: Orca Side-Rig Auto-Recenter Watcher
export async function evaluateSideRigRecenterDial(args: {
  conn: Connection
  manager: Keypair
  toroMint: PublicKey
  t22Bps: number
  rigsFile: KingmakerRigsFile | null
  wpByPool: Map<string, ParsedWhirlpool>
  posByAddress: Map<string, ParsedPosition>
  operatorSol: number
  lastRecenterMsMap: Record<string, number>
  nowMs: number
  dryRun: boolean
}): Promise<{
  result: SideRigRecenterDialResult
  updatedLastRecenterMs: Record<string, number>
  historyEntries: DialHistoryEntry[]
}> {
  const updatedLastRecenterMs: Record<string, number> = { ...args.lastRecenterMsMap }
  const historyEntries: DialHistoryEntry[] = []
  const rigEntries: SideRigHealthEntry[] = []

  if (!args.rigsFile || !Array.isArray(args.rigsFile.rigs)) {
    return {
      result: {
        checkedCount: 0,
        outOfRangeCount: 0,
        nearEdgeCount: 0,
        recenterPlannedCount: 0,
        recenterExecutedCount: 0,
        rigs: [],
      },
      updatedLastRecenterMs,
      historyEntries,
    }
  }

  // Filter strictly to non-flagship side rigs (NEVER touch 3m5V1Ufe / 88MWfACM!)
  const sideRigs = args.rigsFile.rigs.filter(
    (r) =>
      r.whirlpool !== PROTECTED_FLAGSHIP_POOL &&
      r.position !== PROTECTED_FLAGSHIP_POSITION &&
      r.status === 'live',
  )

  // Batch-read manager's toroSOL ATA + all counter-token ATAs + candidate tick arrays
  const toroAta = deriveAta(args.manager.publicKey, args.toroMint, TOKEN_2022_PROGRAM)
  const counterAtas = new Map<string, PublicKey>()
  for (const r of sideRigs) {
    const toroIsA = r.tokenMintA === args.toroMint.toBase58()
    const counterMintStr = toroIsA ? r.tokenMintB : r.tokenMintA
    if (!counterAtas.has(counterMintStr)) {
      counterAtas.set(counterMintStr, deriveAta(args.manager.publicKey, new PublicKey(counterMintStr), TOKEN_PROGRAM))
    }
  }

  const ataKeys = [toroAta, ...Array.from(counterAtas.values())]
  const ataAccs = await args.conn.getMultipleAccountsInfo(ataKeys, 'confirmed')
  const toroBalInfo = parseTokenBalanceAndWithheld(ataAccs[0]?.data)
  let walletToroSpendable = toroBalInfo.spendable

  const counterSpendable = new Map<string, bigint>()
  let idx = 1
  for (const [mintStr] of counterAtas.entries()) {
    const info = parseTokenBalanceAndWithheld(ataAccs[idx++]?.data)
    counterSpendable.set(mintStr, info.spendable)
  }

  let outOfRangeCount = 0
  let nearEdgeCount = 0
  let recenterPlannedCount = 0
  let recenterExecutedCount = 0
  let rigsFileDirty = false

  for (const r of sideRigs) {
    const wp = args.wpByPool.get(r.whirlpool)
    const pos = args.posByAddress.get(r.position)
    if (!wp || !pos) continue

    const health = computeTickRangeHealth(pos.tickLowerIndex, pos.tickUpperIndex, wp.tickCurrentIndex)
    if (!health.inRange) outOfRangeCount += 1
    else if (health.edgeMarginPct < RECENTER_EDGE_MARGIN_THRESHOLD_PCT) nearEdgeCount += 1

    const isFomoShield = r.tier === 2 || r.id === 'sol-toro-fomo-rig'
    const policy: 'balanced_recenter' | 'single_sided_ask_shield' = isFomoShield
      ? 'single_sided_ask_shield'
      : 'balanced_recenter'

    // For balanced rigs: trigger if OOR OR < 10% from either edge.
    // For single-sided FOMO ask shield (6hJBEo9z): trigger ONLY if strictly OOR (preserves intentional ask geometry).
    const needsRecenter = isFomoShield
      ? !health.inRange
      : !health.inRange || health.edgeMarginPct < RECENTER_EDGE_MARGIN_THRESHOLD_PCT

    const lastRecenterMs = updatedLastRecenterMs[r.whirlpool] ?? 0
    if (!needsRecenter) {
      rigEntries.push({
        id: r.id,
        rigKey: r.rigKey,
        pair: r.pair,
        whirlpool: r.whirlpool,
        position: r.position,
        tickSpacing: wp.tickSpacing,
        tickLower: pos.tickLowerIndex,
        tickUpper: pos.tickUpperIndex,
        tickCurrent: wp.tickCurrentIndex,
        inRange: health.inRange,
        edgeMarginPct: health.edgeMarginPct,
        rangeHealthPct: health.rangeHealthPct,
        policy,
        needsRecenter: false,
        proposedTicks: null,
        proposedLiquidity: null,
        action: 'healthy',
        reason: isFomoShield
          ? `FOMO ask shield armed in-range [${pos.tickLowerIndex},${pos.tickUpperIndex}] (cur=${wp.tickCurrentIndex})`
          : `Healthy range (health=${health.rangeHealthPct}%, edgeMargin=${health.edgeMarginPct}%)`,
        dryRun: args.dryRun,
        simulated: false,
        simOk: true,
        lastRecenterMs,
      })
      continue
    }

    const cooldownLeftMs = lastRecenterMs + RECENTER_COOLDOWN_MS - args.nowMs
    if (lastRecenterMs > 0 && cooldownLeftMs > 0) {
      rigEntries.push({
        id: r.id,
        rigKey: r.rigKey,
        pair: r.pair,
        whirlpool: r.whirlpool,
        position: r.position,
        tickSpacing: wp.tickSpacing,
        tickLower: pos.tickLowerIndex,
        tickUpper: pos.tickUpperIndex,
        tickCurrent: wp.tickCurrentIndex,
        inRange: health.inRange,
        edgeMarginPct: health.edgeMarginPct,
        rangeHealthPct: health.rangeHealthPct,
        policy,
        needsRecenter: true,
        proposedTicks: null,
        proposedLiquidity: null,
        action: 'skipped_cooldown',
        reason: `Recenter cooldown active (${(cooldownLeftMs / 60_000).toFixed(1)}m left of 45m)`,
        dryRun: args.dryRun,
        simulated: false,
        simOk: true,
        lastRecenterMs,
      })
      continue
    }

    if (args.operatorSol < MIN_SOL_RECENTER_GUARD) {
      rigEntries.push({
        id: r.id,
        rigKey: r.rigKey,
        pair: r.pair,
        whirlpool: r.whirlpool,
        position: r.position,
        tickSpacing: wp.tickSpacing,
        tickLower: pos.tickLowerIndex,
        tickUpper: pos.tickUpperIndex,
        tickCurrent: wp.tickCurrentIndex,
        inRange: health.inRange,
        edgeMarginPct: health.edgeMarginPct,
        rangeHealthPct: health.rangeHealthPct,
        policy,
        needsRecenter: true,
        proposedTicks: null,
        proposedLiquidity: null,
        action: 'skipped_guard',
        reason: `Operator SOL ${args.operatorSol.toFixed(4)} < ${MIN_SOL_RECENTER_GUARD} recenter guard`,
        dryRun: args.dryRun,
        simulated: false,
        simOk: false,
        lastRecenterMs,
      })
      continue
    }

    // Preserve exact span width while maximizing retained L (try symmetric 50/50 first, then
    // capital-preserving 65/35 & 80/20 tilts so we never strand one leg or shrink L < 50%!)
    const oldSpan = Math.max(wp.tickSpacing * 4, pos.tickUpperIndex - pos.tickLowerIndex)

    // Compute exact atoms released from old position + safely usable wallet balances
    const oldAmts = computeAmountsForLiquidity(
      wp.sqrtPrice,
      pos.tickLowerIndex,
      pos.tickUpperIndex,
      pos.liquidity,
    )
    const toroIsA = r.tokenMintA === args.toroMint.toBase58()
    const counterMintStr = toroIsA ? r.tokenMintB : r.tokenMintA
    const counterMintPk = new PublicKey(counterMintStr)
    const counterIsSol = counterMintPk.equals(WSOL_MINT)

    // Safe extra wallet balances (never breach 0.020 toroSOL keeper cushion or 0.24 SOL reserve!)
    const extraToroAvail =
      walletToroSpendable > KEEPER_TORO_CUSHION_ATOMS
        ? walletToroSpendable - KEEPER_TORO_CUSHION_ATOMS
        : 0n
    const extraSolLam = counterIsSol
      ? BigInt(Math.max(0, Math.floor((args.operatorSol - MIN_SOL_RECENTER_GUARD) * LAMPORTS_PER_SOL)))
      : 0n
    const wrapSpendableSolLam =
      extraSolLam > RECENTER_SOL_WRAP_RESERVE_LAM ? extraSolLam - RECENTER_SOL_WRAP_RESERVE_LAM : 0n
    const extraCounterAvail = (counterSpendable.get(counterMintStr) ?? 0n) + wrapSpendableSolLam

    // Released toroSOL (and collected toroSOL fees) lose t22Bps on exit into wallet (recovered in-tx AFTER reposition):
    const t22NetFactor = BigInt(Math.max(0, 10_000 - args.t22Bps))
    const releasedA = toroIsA ? (oldAmts.reqA * t22NetFactor) / 10_000n : oldAmts.reqA
    const releasedB = toroIsA ? oldAmts.reqB : (oldAmts.reqB * t22NetFactor) / 10_000n
    const netFeeA = toroIsA ? (pos.feeOwedA * t22NetFactor) / 10_000n : pos.feeOwedA
    const netFeeB = toroIsA ? pos.feeOwedB : (pos.feeOwedB * t22NetFactor) / 10_000n
    const availA = releasedA + netFeeA + (toroIsA ? extraToroAvail : extraCounterAvail)
    const availB = releasedB + netFeeB + (toroIsA ? extraCounterAvail : extraToroAvail)

    // Leave dynamic T22-aware headroom on the toroSOL leg (e.g. 8% at 500bp T22) + 5% on counter leg
    const toroBudgetBps = computeRecenterToroBudgetBps(args.t22Bps)
    const budgetA = toroIsA ? (availA * toroBudgetBps) / 10_000n : (availA * 95n) / 100n
    const budgetB = toroIsA ? (availB * 95n) / 100n : (availB * toroBudgetBps) / 10_000n

    let newLower = alignTickFloor(wp.tickCurrentIndex - Math.floor(oldSpan / 2), wp.tickSpacing)
    let newUpper = alignTickCeil(wp.tickCurrentIndex + Math.floor(oldSpan / 2), wp.tickSpacing)
    let newL = 0n
    const minAcceptableL = (pos.liquidity * 50n) / 100n // never shrink L by >50% during recenter!

    for (const lowerFrac of [0.5, 0.65, 0.35, 0.8, 0.2]) {
      let candLow = alignTickFloor(wp.tickCurrentIndex - Math.floor(oldSpan * lowerFrac), wp.tickSpacing)
      let candHigh = alignTickCeil(candLow + oldSpan, wp.tickSpacing)
      if (candLow >= wp.tickCurrentIndex) candLow -= wp.tickSpacing
      if (candHigh <= wp.tickCurrentIndex) candHigh += wp.tickSpacing
      const candHealth = computeTickRangeHealth(candLow, candHigh, wp.tickCurrentIndex)
      if (!candHealth.inRange || candHealth.edgeMarginPct < 15.0) continue
      const { liquidity: candL } = computeLiquidityForAmounts(wp.sqrtPrice, candLow, candHigh, budgetA, budgetB)
      if (candL > newL) {
        newL = candL
        newLower = candLow
        newUpper = candHigh
      }
      // Prefer symmetric 50/50 if it already preserves >= 85% of old L
      if (lowerFrac === 0.5 && candL * 100n >= pos.liquidity * 85n) break
    }

    if (newL <= 0n || newL < minAcceptableL) {
      rigEntries.push({
        id: r.id,
        rigKey: r.rigKey,
        pair: r.pair,
        whirlpool: r.whirlpool,
        position: r.position,
        tickSpacing: wp.tickSpacing,
        tickLower: pos.tickLowerIndex,
        tickUpper: pos.tickUpperIndex,
        tickCurrent: wp.tickCurrentIndex,
        inRange: health.inRange,
        edgeMarginPct: health.edgeMarginPct,
        rangeHealthPct: health.rangeHealthPct,
        policy,
        needsRecenter: true,
        proposedTicks: [newLower, newUpper],
        proposedLiquidity: newL.toString(),
        action: 'needs_counter_liquidity',
        reason: `Best tilt [${newLower},${newUpper}] yields L=${newL} < 50% of current L=${pos.liquidity} — waiting for counter-token/toroSOL balance before recenter`,
        dryRun: args.dryRun,
        simulated: false,
        simOk: true,
        lastRecenterMs,
      })
      continue
    }

    const newAmts = computeAmountsForLiquidity(wp.sqrtPrice, newLower, newUpper, newL)
    const wpPk = new PublicKey(r.whirlpool)
    const posPk = new PublicKey(r.position)
    const posTokenAta = new PublicKey(r.positionTokenAccount)
    const counterAta = counterAtas.get(counterMintStr)!
    const tokenProgramA = toroIsA ? TOKEN_2022_PROGRAM : TOKEN_PROGRAM
    const tokenProgramB = toroIsA ? TOKEN_PROGRAM : TOKEN_2022_PROGRAM
    const ownerAtaA = toroIsA ? toroAta : counterAta
    const ownerAtaB = toroIsA ? counterAta : toroAta
    const toroVault = toroIsA ? wp.tokenVaultA : wp.tokenVaultB

    const exStartLower = getStartTickIndex(pos.tickLowerIndex, wp.tickSpacing)
    const exStartUpper = getStartTickIndex(pos.tickUpperIndex, wp.tickSpacing)
    const newStartLower = getStartTickIndex(newLower, wp.tickSpacing)
    const newStartUpper = getStartTickIndex(newUpper, wp.tickSpacing)
    const exTaLowerPk = deriveTickArrayPda(wpPk, exStartLower)
    const exTaUpperPk = deriveTickArrayPda(wpPk, exStartUpper)
    const newTaLowerPk = deriveTickArrayPda(wpPk, newStartLower)
    const newTaUpperPk = deriveTickArrayPda(wpPk, newStartUpper)

    // Only initialize new dynamic tick arrays if missing on-chain (0 wasted rent when existing!)
    const candidateStarts = Array.from(new Set([newStartLower, newStartUpper]))
    const candidatePks = candidateStarts.map((s) => deriveTickArrayPda(wpPk, s))
    const taInfos = await args.conn.getMultipleAccountsInfo(candidatePks, 'confirmed')

    const ixs: TransactionInstruction[] = [
      createAssociatedTokenAccountIdempotentInstruction(
        args.manager.publicKey,
        counterAta,
        args.manager.publicKey,
        counterMintPk,
        TOKEN_PROGRAM,
      ),
    ]

    // Wrap extra native SOL into WSOL if this is a SOL-paired rig needing more than released SOL
    let wrappedSol = false
    if (counterIsSol) {
      const neededSol = toroIsA ? newAmts.reqB : newAmts.reqA
      const releasedSol = toroIsA ? releasedB + pos.feeOwedB : releasedA + pos.feeOwedA
      const existingWsol = counterSpendable.get(counterMintStr) ?? 0n
      const wrapPlan = computeRecenterSolWrapPlan({
        neededSol,
        releasedSol,
        existingWsol,
        extraSolLam,
      })
      if (!wrapPlan.sufficient) {
        rigEntries.push({
          id: r.id,
          rigKey: r.rigKey,
          pair: r.pair,
          whirlpool: r.whirlpool,
          position: r.position,
          tickSpacing: wp.tickSpacing,
          tickLower: pos.tickLowerIndex,
          tickUpper: pos.tickUpperIndex,
          tickCurrent: wp.tickCurrentIndex,
          inRange: health.inRange,
          edgeMarginPct: health.edgeMarginPct,
          rangeHealthPct: health.rangeHealthPct,
          policy,
          needsRecenter: true,
          proposedTicks: [newLower, newUpper],
          proposedLiquidity: newL.toString(),
          action: 'needs_counter_liquidity',
          reason: `SOL shortfall ${wrapPlan.rawShortfall} lam exceeds extraSolLam ${extraSolLam} lam - waiting for SOL balance before recenter`,
          dryRun: args.dryRun,
          simulated: false,
          simOk: true,
          lastRecenterMs,
        })
        continue
      }
      if (wrapPlan.topUpLam > 0n) {
        ixs.push(
          SystemProgram.transfer({
            fromPubkey: args.manager.publicKey,
            toPubkey: counterAta,
            lamports: Number(wrapPlan.topUpLam),
          }),
          createSyncNativeInstruction(counterAta, TOKEN_PROGRAM),
        )
        wrappedSol = true
      }
    }

    for (let t = 0; t < candidateStarts.length; t++) {
      if (!taInfos[t]) {
        ixs.push(
          ixInitializeDynamicTickArray({
            whirlpool: wpPk,
            funder: args.manager.publicKey,
            startTickIndex: candidateStarts[t]!,
            idempotent: true,
          }),
        )
      }
    }

    // Step 1: Update & collect accrued LP fees before repositioning
    ixs.push(
      ixUpdateFeesAndRewards({
        whirlpool: wpPk,
        position: posPk,
        tickArrayLower: exTaLowerPk,
        tickArrayUpper: exTaUpperPk,
      }),
      ixCollectFeesV2({
        whirlpool: wpPk,
        positionAuthority: args.manager.publicKey,
        position: posPk,
        positionTokenAccount: posTokenAta,
        tokenMintA: wp.tokenMintA,
        tokenMintB: wp.tokenMintB,
        tokenOwnerAccountA: ownerAtaA,
        tokenVaultA: wp.tokenVaultA,
        tokenOwnerAccountB: ownerAtaB,
        tokenVaultB: wp.tokenVaultB,
        tokenProgramA,
        tokenProgramB,
      }),
    )

    // Step 2: Atomic zero-rent-leak reposition keeping exact same Position NFT & PDA!
    const newMaxA = toroIsA ? grossUpT22(newAmts.reqA, args.t22Bps, 200) : (newAmts.reqA * 102n) / 100n + 1_000n
    const newMaxB = toroIsA ? (newAmts.reqB * 102n) / 100n + 1_000n : grossUpT22(newAmts.reqB, args.t22Bps, 200)
    ixs.push(
      ixRepositionLiquidityV2({
        whirlpool: wpPk,
        tokenProgramA,
        tokenProgramB,
        positionAuthority: args.manager.publicKey,
        funder: args.manager.publicKey,
        position: posPk,
        positionTokenAccount: posTokenAta,
        tokenMintA: wp.tokenMintA,
        tokenMintB: wp.tokenMintB,
        tokenOwnerAccountA: ownerAtaA,
        tokenOwnerAccountB: ownerAtaB,
        tokenVaultA: wp.tokenVaultA,
        tokenVaultB: wp.tokenVaultB,
        existingTickArrayLower: exTaLowerPk,
        existingTickArrayUpper: exTaUpperPk,
        newTickArrayLower: newTaLowerPk,
        newTickArrayUpper: newTaUpperPk,
        newTickLowerIndex: newLower,
        newTickUpperIndex: newUpper,
        newLiquidityAmount: newL,
        existingRangeTokenMinA: 0n,
        existingRangeTokenMinB: 0n,
        newRangeTokenMaxA: newMaxA,
        newRangeTokenMaxB: newMaxB,
      }),
      // Step 3: Atomically recover 100% of our own 2%+2% T22 reposition transfer fee!
      ixWithdrawWithheldFromAccounts({
        mint: args.toroMint,
        destination: toroAta,
        authority: args.manager.publicKey,
        sources: [toroAta, toroVault],
      }),
    )

    if (counterIsSol && wrappedSol) {
      ixs.push(
        createCloseAccountInstruction(
          counterAta,
          args.manager.publicKey,
          args.manager.publicKey,
          [],
          TOKEN_PROGRAM,
        ),
      )
    }

    recenterPlannedCount += 1
    try {
      const sim = await simulateOrSendTx(args.conn, ixs, args.manager, [], {
        cuLimit: 320_000,
        cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
        dryRun: args.dryRun,
        label: `dial:recenter:${r.id}:[${newLower},${newUpper}]`,
      })

      const didExec = !args.dryRun && Boolean(sim.sig)
      if (didExec) {
        recenterExecutedCount += 1
        updatedLastRecenterMs[r.whirlpool] = args.nowMs
        // Update kingmaker_rigs.json cleanly with confirmed post-tx range & liquidity
        r.tickLower = newLower
        r.tickUpper = newUpper
        r.currentTick = wp.tickCurrentIndex
        r.liquidity = newL.toString()
        r.recenteredAtUtc = new Date(args.nowMs).toISOString()
        if (sim.sig) {
          r.txSigs = Array.isArray(r.txSigs) ? [...r.txSigs, sim.sig] : [sim.sig]
        }
        rigsFileDirty = true
      }

      // Deduct projected extra toroSOL used so sequential dry-runs don't double-count wallet balance
      const toroDeltaNeeded = toroIsA
        ? newAmts.reqA > releasedA
          ? newAmts.reqA - releasedA
          : 0n
        : newAmts.reqB > releasedB
          ? newAmts.reqB - releasedB
          : 0n
      if (walletToroSpendable > toroDeltaNeeded) walletToroSpendable -= toroDeltaNeeded

      const reason = `Range health=${health.rangeHealthPct}% (edge=${health.edgeMarginPct}% < 10%) -> atomic zero-rent recenter [${pos.tickLowerIndex},${pos.tickUpperIndex}] -> [${newLower},${newUpper}] (L=${newL})`
      historyEntries.push({
        ts: new Date(args.nowMs).toISOString(),
        dial: 'sideRigRecenter',
        target: `${r.id} (${r.whirlpool.slice(0, 8)})`,
        action: didExec ? 'recenter_executed' : 'recenter_ready',
        from: `[${pos.tickLowerIndex},${pos.tickUpperIndex}]`,
        to: `[${newLower},${newUpper}]`,
        reason,
        dryRun: args.dryRun,
        simOk: true,
        cu: sim.unitsConsumed,
        sig: sim.sig,
      })

      rigEntries.push({
        id: r.id,
        rigKey: r.rigKey,
        pair: r.pair,
        whirlpool: r.whirlpool,
        position: r.position,
        tickSpacing: wp.tickSpacing,
        tickLower: didExec ? newLower : pos.tickLowerIndex,
        tickUpper: didExec ? newUpper : pos.tickUpperIndex,
        tickCurrent: wp.tickCurrentIndex,
        inRange: health.inRange,
        edgeMarginPct: health.edgeMarginPct,
        rangeHealthPct: health.rangeHealthPct,
        policy,
        needsRecenter: true,
        proposedTicks: [newLower, newUpper],
        proposedLiquidity: newL.toString(),
        action: didExec ? 'recenter_executed' : 'recenter_ready',
        reason,
        dryRun: args.dryRun,
        simulated: true,
        simOk: true,
        cu: sim.unitsConsumed,
        sig: sim.sig,
        lastRecenterMs: updatedLastRecenterMs[r.whirlpool] ?? lastRecenterMs,
      })
    } catch (e) {
      const msg = (e as Error).message.slice(0, 180)
      rigEntries.push({
        id: r.id,
        rigKey: r.rigKey,
        pair: r.pair,
        whirlpool: r.whirlpool,
        position: r.position,
        tickSpacing: wp.tickSpacing,
        tickLower: pos.tickLowerIndex,
        tickUpper: pos.tickUpperIndex,
        tickCurrent: wp.tickCurrentIndex,
        inRange: health.inRange,
        edgeMarginPct: health.edgeMarginPct,
        rangeHealthPct: health.rangeHealthPct,
        policy,
        needsRecenter: true,
        proposedTicks: [newLower, newUpper],
        proposedLiquidity: newL.toString(),
        action: 'sim_failed',
        reason: `Recenter simulation failed: ${msg}`,
        dryRun: args.dryRun,
        simulated: true,
        simOk: false,
        lastRecenterMs,
      })
    }
  }

  if (rigsFileDirty && !args.dryRun) {
    args.rigsFile.updatedAtUtc = new Date(args.nowMs).toISOString()
    writeJsonAtomic(KINGMAKER_RIGS_FILE, args.rigsFile)
  }

  return {
    result: {
      checkedCount: rigEntries.length,
      outOfRangeCount,
      nearEdgeCount,
      recenterPlannedCount,
      recenterExecutedCount,
      rigs: rigEntries,
    },
    updatedLastRecenterMs,
    historyEntries,
  }
}

// ------------------------------------------------------------------- DIAL 4A: Dynamic Flagship Band-Width Controller
export function computeFlagshipBandDial(args: {
  organicTurboActive: boolean
  lastOrganicEventMs: number | null
  spotPremiumBps: number | null
  t22Bps?: number
  nowMs?: number
}): FlagshipBandDialResult {
  const now = args.nowMs ?? Date.now()
  const t22Bps = args.t22Bps ?? 200
  const minutesSinceLastOrganic =
    args.lastOrganicEventMs !== null ? round((now - args.lastOrganicEventMs) / 60_000, 1) : null
  const recentOrganic = minutesSinceLastOrganic !== null && minutesSinceLastOrganic <= 15.0
  const widePremThreshBp = t22Bps + 60
  const widePremium = args.spotPremiumBps !== null && args.spotPremiumBps >= widePremThreshBp

  if (args.organicTurboActive || recentOrganic || widePremium) {
    const triggers: string[] = []
    if (args.organicTurboActive) triggers.push('organicTurboActive=true')
    if (recentOrganic) triggers.push(`lastOrganic=${minutesSinceLastOrganic}m ago`)
    if (widePremium) triggers.push(`spotPrem=${args.spotPremiumBps}bp>=${widePremThreshBp}bp`)
    const wide = computeKeeperBandBounds({ organicTurboActive: true, t22Bps })
    const bandWidthBps = Math.round((wide.bandHighMult / wide.bandLowMult - 1) * 10_000)
    return {
      mode: 'organic-burst-wide',
      bandLowMult: wide.bandLowMult,
      bandHighMult: wide.bandHighMult,
      bandWidthBps,
      organicTurboActive: args.organicTurboActive,
      minutesSinceLastOrganic,
      spotPremiumBps: args.spotPremiumBps,
      reason: `Organic burst active (${triggers.join(', ')}) -> wide [${wide.bandLowMult}x, ${wide.bandHighMult}x] absorption band (t22=${t22Bps}bp)`,
    }
  }

  const tight = computeKeeperBandBounds({ organicTurboActive: false, t22Bps })
  const bandWidthBps = Math.round((tight.bandHighMult / tight.bandLowMult - 1) * 10_000)
  return {
    mode: 'calm-max-L',
    bandLowMult: tight.bandLowMult,
    bandHighMult: tight.bandHighMult,
    bandWidthBps,
    organicTurboActive: args.organicTurboActive,
    minutesSinceLastOrganic,
    spotPremiumBps: args.spotPremiumBps,
    reason: `Calm regime -> tight [${tight.bandLowMult}x, ${tight.bandHighMult}x] max-L depth concentration (t22=${t22Bps}bp)`,
  }
}

// ------------------------------------------------------------------- DIAL 4B: External-LP Protocol-Rake Dial
export async function evaluateExternalLpProtoRakeDial(args: {
  conn: Connection
  manager: Keypair
  orcaAuth: Keypair
  allEightPools: Array<{
    id: string
    pair: string
    whirlpool: string
    config: string
    position: string
    isFlagship: boolean
  }>
  wpByPool: Map<string, ParsedWhirlpool>
  posByAddress: Map<string, ParsedPosition>
  operatorSol: number
  lastChangeMsMap: Record<string, number>
  nowMs: number
  dryRun: boolean
}): Promise<{
  result: ProtoRakeDialResult
  updatedLastChangeMs: Record<string, number>
  historyEntries: DialHistoryEntry[]
}> {
  const updatedLastChangeMs: Record<string, number> = { ...args.lastChangeMsMap }
  const historyEntries: DialHistoryEntry[] = []
  const poolEntries: ProtoRakePoolEntry[] = []

  let externalLpPoolsDetected = 0
  let updatesPlanned = 0
  let updatesExecuted = 0

  for (const p of args.allEightPools) {
    const wp = args.wpByPool.get(p.whirlpool)
    const pos = args.posByAddress.get(p.position)
    if (!wp) continue

    const ourInRange = Boolean(
      pos &&
        pos.liquidity > 0n &&
        wp.tickCurrentIndex >= pos.tickLowerIndex &&
        wp.tickCurrentIndex < pos.tickUpperIndex,
    )
    const ourActiveL = ourInRange && pos ? pos.liquidity : 0n
    const externalL = wp.liquidity > ourActiveL ? wp.liquidity - ourActiveL : 0n
    const externalSharePct =
      wp.liquidity > 0n ? round((Number(externalL) / Number(wp.liquidity)) * 100, 2) : 0

    const hasExternalLp = externalSharePct > EXTERNAL_LP_SHARE_THRESHOLD_PCT
    if (hasExternalLp) externalLpPoolsDetected += 1

    const targetProtoRateBps = hasExternalLp ? PROTO_RAKE_EXTERNAL_LP_BPS : PROTO_RAKE_SOLO_BPS
    const lastChangeMs = updatedLastChangeMs[p.whirlpool] ?? 0

    if (wp.protocolFeeRate === targetProtoRateBps) {
      poolEntries.push({
        id: p.id,
        pair: p.pair,
        whirlpool: p.whirlpool,
        config: p.config,
        isFlagship: p.isFlagship,
        poolLiquidity: wp.liquidity.toString(),
        ourPositionLiquidity: (pos?.liquidity ?? 0n).toString(),
        ourPositionInRange: ourInRange,
        externalLiquiditySharePct: externalSharePct,
        currentProtoRateBps: wp.protocolFeeRate,
        targetProtoRateBps,
        action: 'hold',
        reason: hasExternalLp
          ? `External LP share ${externalSharePct}% > 5% — protocol rake already at 10% (90% fees to LPs)`
          : `Solo pool (external LP share ${externalSharePct}% <= 5%) — holding 25% max protocol rake`,
        dryRun: args.dryRun,
        simulated: false,
        simOk: true,
        lastChangeMs,
      })
      continue
    }

    const cooldownLeftMs = lastChangeMs + PROTO_RAKE_COOLDOWN_MS - args.nowMs
    if (lastChangeMs > 0 && cooldownLeftMs > 0) {
      poolEntries.push({
        id: p.id,
        pair: p.pair,
        whirlpool: p.whirlpool,
        config: p.config,
        isFlagship: p.isFlagship,
        poolLiquidity: wp.liquidity.toString(),
        ourPositionLiquidity: (pos?.liquidity ?? 0n).toString(),
        ourPositionInRange: ourInRange,
        externalLiquiditySharePct: externalSharePct,
        currentProtoRateBps: wp.protocolFeeRate,
        targetProtoRateBps,
        action: 'skipped_cooldown',
        reason: `Proto-rake cooldown active (${(cooldownLeftMs / 60_000).toFixed(1)}m left of 30m)`,
        dryRun: args.dryRun,
        simulated: false,
        simOk: true,
        lastChangeMs,
      })
      continue
    }

    if (args.operatorSol < MIN_SOL_FEE_DIAL_GUARD) {
      poolEntries.push({
        id: p.id,
        pair: p.pair,
        whirlpool: p.whirlpool,
        config: p.config,
        isFlagship: p.isFlagship,
        poolLiquidity: wp.liquidity.toString(),
        ourPositionLiquidity: (pos?.liquidity ?? 0n).toString(),
        ourPositionInRange: ourInRange,
        externalLiquiditySharePct: externalSharePct,
        currentProtoRateBps: wp.protocolFeeRate,
        targetProtoRateBps,
        action: 'skipped_guard',
        reason: `Operator SOL ${args.operatorSol.toFixed(4)} < ${MIN_SOL_FEE_DIAL_GUARD} guard`,
        dryRun: args.dryRun,
        simulated: false,
        simOk: false,
        lastChangeMs,
      })
      continue
    }

    updatesPlanned += 1
    const ix = ixSetProtocolFeeRate({
      config: new PublicKey(p.config),
      whirlpool: new PublicKey(p.whirlpool),
      feeAuthority: args.orcaAuth.publicKey,
      protocolFeeRate: targetProtoRateBps,
    })

    const sim = await simulateOrSendTx(args.conn, [ix], args.manager, [args.orcaAuth], {
      cuLimit: 50_000,
      cuPriceMicroLamports: PRIO_FEE_MICRO_LAMPORTS,
      dryRun: args.dryRun,
      label: `dial:proto-rake:${p.id}:${wp.protocolFeeRate}->${targetProtoRateBps}`,
    })

    const didExec = !args.dryRun && Boolean(sim.sig)
    if (didExec) {
      updatesExecuted += 1
      updatedLastChangeMs[p.whirlpool] = args.nowMs
    }

    const reason = hasExternalLp
      ? `External LPs supply ${externalSharePct}% (>5%) of active L -> lower proto rake ${wp.protocolFeeRate / 100}% -> 10% (90% fees to LPs!)`
      : `External LP share dropped to ${externalSharePct}% (<=5%) -> restore 25% solo protocol rake`

    historyEntries.push({
      ts: new Date(args.nowMs).toISOString(),
      dial: 'protoRake',
      target: `${p.id} (${p.whirlpool.slice(0, 8)})`,
      action: 'update_proto_rake',
      from: `${wp.protocolFeeRate / 100}%`,
      to: `${targetProtoRateBps / 100}%`,
      reason,
      dryRun: args.dryRun,
      simOk: true,
      cu: sim.unitsConsumed,
      sig: sim.sig,
    })

    poolEntries.push({
      id: p.id,
      pair: p.pair,
      whirlpool: p.whirlpool,
      config: p.config,
      isFlagship: p.isFlagship,
      poolLiquidity: wp.liquidity.toString(),
      ourPositionLiquidity: (pos?.liquidity ?? 0n).toString(),
      ourPositionInRange: ourInRange,
      externalLiquiditySharePct: externalSharePct,
      currentProtoRateBps: wp.protocolFeeRate,
      targetProtoRateBps,
      action: 'update_proto_rake',
      reason,
      dryRun: args.dryRun,
      simulated: true,
      simOk: true,
      cu: sim.unitsConsumed,
      sig: sim.sig,
      lastChangeMs: updatedLastChangeMs[p.whirlpool] ?? lastChangeMs,
    })
  }

  return {
    result: {
      checkedPools: poolEntries.length,
      externalLpPoolsDetected,
      updatesPlanned,
      updatesExecuted,
      pools: poolEntries,
    },
    updatedLastChangeMs,
    historyEntries,
  }
}

// ------------------------------------------------------------------- MASTER ORCHESTRATOR
export async function runUniversalProtocolDials(
  opts: RunUniversalDialsOpts = {},
): Promise<ProtocolDialsState> {
  const nowMs = opts.nowMs ?? Date.now()
  const dryRun = opts.dryRun ?? true
  const recenterDryRun = opts.recenterDryRun ?? true
  const persistState = opts.persistState ?? true

  const dep = opts.deployment ?? loadDeployment()
  if (!dep) throw new Error('state/deployment.json not found')

  const conn = opts.conn ?? createConnection()
  const manager = opts.manager ?? loadManagerKeypair()
  const orcaAuth = opts.orcaAuth ?? loadOrcaAuthKeypair()
  const rigsFile = readJsonSafe<KingmakerRigsFile>(KINGMAKER_RIGS_FILE)
  const prev = loadPrevState()

  const mintPk = new PublicKey(dep.mint)
  const stakePoolPk = new PublicKey(dep.stakePool)
  const reserveStakePk = new PublicKey(dep.reserveStake)
  const flagshipPoolStr = dep.whirlpool ?? PROTECTED_FLAGSHIP_POOL
  const flagshipPosStr = dep.position ?? PROTECTED_FLAGSHIP_POSITION
  const flagshipConfigStr = dep.orcaConfig ?? '2JFwRaPCGHEaMKBqHWzAx4bZS8ZRQ9GohUzG3fKYB52Z'

  const allEightPools = [
    {
      id: 'sol-toro-flagship',
      pair: 'SOL / toroSOL',
      whirlpool: flagshipPoolStr,
      config: flagshipConfigStr,
      position: flagshipPosStr,
      isFlagship: true,
    },
    ...((rigsFile?.rigs ?? [])
      .filter((r) => r.whirlpool !== flagshipPoolStr && r.status === 'live')
      .map((r) => ({
        id: r.id,
        pair: r.pair,
        whirlpool: r.whirlpool,
        config: r.config,
        position: r.position,
        isFlagship: false,
      }))),
  ]

  // Single batched RPC snapshot for core accounts + all 8 whirlpools + all 8 positions
  const batchKeys: PublicKey[] = [
    mintPk,
    stakePoolPk,
    reserveStakePk,
    ...allEightPools.map((p) => new PublicKey(p.whirlpool)),
    ...allEightPools.map((p) => new PublicKey(p.position)),
  ]

  const [epochInfo, opLamports, accs] = await Promise.all([
    conn.getEpochInfo('confirmed'),
    conn.getBalance(manager.publicKey, 'confirmed'),
    conn.getMultipleAccountsInfo(batchKeys, 'confirmed'),
  ])

  const mintAcc = accs[0]
  const spAcc = accs[1]
  const reserveAcc = accs[2]
  if (!mintAcc || !spAcc || !reserveAcc) {
    throw new Error('Failed to load core on-chain accounts (mint / stakePool / reserveStake)')
  }

  const wpByPool = new Map<string, ParsedWhirlpool>()
  const posByAddress = new Map<string, ParsedPosition>()
  for (let i = 0; i < allEightPools.length; i++) {
    const p = allEightPools[i]!
    const wAcc = accs[3 + i]
    const pAcc = accs[3 + allEightPools.length + i]
    if (wAcc) wpByPool.set(p.whirlpool, parseWhirlpool(Buffer.from(wAcc.data)))
    if (pAcc) posByAddress.set(p.position, parsePosition(Buffer.from(pAcc.data)))
  }

  const sp = parseStakePoolData(Buffer.from(spAcc.data))
  const operatorSol = round(opLamports / LAMPORTS_PER_SOL, 6)
  const telemetry = readExternalTelemetryMetrics(nowMs)
  const prevCooldowns = prev?.cooldowns ?? {
    t22LastChangeMs: 0,
    lstDepositLastChangeMs: 0,
    lstWithdrawLastChangeMs: 0,
    sideRigLastRecenterMs: {},
    protoRakeLastChangeMs: {},
  }

  // 1. Token-2022 Transfer-Fee Auto-Dial
  const t22Eval = await evaluateT22TransferFeeDial({
    conn,
    manager,
    mint: mintPk,
    mintAccountData: Buffer.from(mintAcc.data),
    currentEpoch: epochInfo.epoch,
    operatorSol,
    telemetry,
    lastChangeMs: prevCooldowns.t22LastChangeMs ?? 0,
    nowMs,
    dryRun,
  })

  // 2. Sanctum SP12tWFx LST Fee Auto-Dials
  const lstEval = await evaluateSanctumLstFeeDials({
    conn,
    manager,
    stakePool: stakePoolPk,
    stakePoolAccountData: Buffer.from(spAcc.data),
    reserveLamports: BigInt(reserveAcc.lamports),
    operatorSol,
    zeroBurnChurnDetected: opts.zeroBurnChurnDetected ?? false,
    lastDepositChangeMs: prevCooldowns.lstDepositLastChangeMs ?? 0,
    lastWithdrawChangeMs: prevCooldowns.lstWithdrawLastChangeMs ?? 0,
    nowMs,
    dryRun,
  })

  // 3. Orca Side-Rig Auto-Recenter Watcher (7 non-flagship rigs, safe recenterDryRun default!)
  const recenterEval = await evaluateSideRigRecenterDial({
    conn,
    manager,
    toroMint: mintPk,
    t22Bps: t22Eval.result.currentActiveBps,
    rigsFile,
    wpByPool,
    posByAddress,
    operatorSol,
    lastRecenterMsMap: prevCooldowns.sideRigLastRecenterMs ?? {},
    nowMs,
    dryRun: dryRun || recenterDryRun,
  })

  // 4A. Dynamic Flagship Band-Width Controller
  const flagshipBand = computeFlagshipBandDial({
    organicTurboActive: telemetry.organicTurboActive,
    lastOrganicEventMs: telemetry.lastOrganicEventMs,
    spotPremiumBps: telemetry.spotPremiumBps,
    t22Bps: t22Eval.result.currentActiveBps,
    nowMs,
  })

  // 4B. External-LP Protocol-Rake Dial (all 8 toroSOL pools)
  const protoRakeEval = await evaluateExternalLpProtoRakeDial({
    conn,
    manager,
    orcaAuth,
    allEightPools,
    wpByPool,
    posByAddress,
    operatorSol,
    lastChangeMsMap: prevCooldowns.protoRakeLastChangeMs ?? {},
    nowMs,
    dryRun,
  })

  // Merge dial history (ring buffer)
  const newEntries: DialHistoryEntry[] = [
    ...(t22Eval.historyEntry ? [t22Eval.historyEntry] : []),
    ...(lstEval.historyEntry ? [lstEval.historyEntry] : []),
    ...recenterEval.historyEntries,
    ...protoRakeEval.historyEntries,
  ]
  const prevHistory = Array.isArray(prev?.dialHistory) ? prev!.dialHistory : []
  const dialHistory = [...newEntries, ...prevHistory].slice(0, MAX_DIAL_HISTORY)

  const totalActionsPlanned =
    (t22Eval.result.action === 'schedule_change' ? 1 : 0) +
    (lstEval.result.action === 'update_fees' ? 1 : 0) +
    recenterEval.result.recenterPlannedCount +
    protoRakeEval.result.updatesPlanned

  const totalTxsSimulated =
    (t22Eval.result.simulated ? 1 : 0) +
    (lstEval.result.simulated ? 1 : 0) +
    recenterEval.result.rigs.filter((r) => r.simulated).length +
    protoRakeEval.result.pools.filter((p) => p.simulated).length

  const totalTxsBroadcast =
    (t22Eval.result.sig ? 1 : 0) +
    (lstEval.result.sig ? 1 : 0) +
    recenterEval.result.rigs.filter((r) => Boolean(r.sig)).length +
    protoRakeEval.result.pools.filter((p) => Boolean(p.sig)).length

  const allSimulationsPassed =
    (!t22Eval.result.simulated || t22Eval.result.simOk) &&
    (!lstEval.result.simulated || lstEval.result.simOk) &&
    recenterEval.result.rigs.every((r) => !r.simulated || r.simOk) &&
    protoRakeEval.result.pools.every((p) => !p.simulated || p.simOk)

  const state: ProtocolDialsState = {
    version: PROTOCOL_DIALS_VERSION,
    updatedAt: new Date(nowMs).toISOString(),
    dryRun,
    recenterDryRun: dryRun || recenterDryRun,
    slot: epochInfo.absoluteSlot,
    epoch: epochInfo.epoch,
    operatorSol,
    navSol: round(sp.navSolPerToken, 6),
    guardrails: {
      minSolFeeDial: MIN_SOL_FEE_DIAL_GUARD,
      minSolRecenter: MIN_SOL_RECENTER_GUARD,
      protectedFlagshipPool: flagshipPoolStr,
      sigVerifyRequired: true,
    },
    t22: t22Eval.result,
    lst: lstEval.result,
    sideRigs: recenterEval.result,
    flagshipBand,
    protoRake: protoRakeEval.result,
    cooldowns: {
      t22LastChangeMs: t22Eval.result.lastChangeMs,
      lstDepositLastChangeMs: lstEval.result.lastDepositChangeMs,
      lstWithdrawLastChangeMs: lstEval.result.lastWithdrawChangeMs,
      sideRigLastRecenterMs: recenterEval.updatedLastRecenterMs,
      protoRakeLastChangeMs: protoRakeEval.updatedLastChangeMs,
    },
    summary: {
      totalActionsPlanned,
      totalTxsSimulated,
      totalTxsBroadcast,
      allSimulationsPassed,
    },
    dialHistory,
  }

  if (persistState) {
    writeJsonAtomic(PROTOCOL_DIALS_STATE_FILE, state)
  }

  return state
}

// ------------------------------------------------------------------- CLI entrypoint
async function cliMain() {
  const args = process.argv.slice(2)
  const hasExecute = args.includes('--execute')
  const envDry = process.env.DRY_RUN === '1' || process.env.DRY_RUN === 'true'
  const flagDry = args.includes('--dry-run')
  const dryRun = envDry || flagDry || !hasExecute
  const recenterDryRun = dryRun || !args.includes('--recenter-live')

  log(
    `=== lib_protocol_dials v${PROTOCOL_DIALS_VERSION} (${dryRun ? 'DRY-RUN' : 'LIVE'}, recenter=${recenterDryRun ? 'DRY-RUN' : 'LIVE'}) ===`,
  )

  const st = await runUniversalProtocolDials({ dryRun, recenterDryRun, persistState: true })

  log(
    `[snapshot] slot=${st.slot} epoch=${st.epoch} nav=${st.navSol.toFixed(6)} opSol=${st.operatorSol.toFixed(4)} SOL`,
  )
  log(
    `[dial:1:t22] active=${st.t22.currentActiveBps}bp newer=${st.t22.newerBps}bp(ep${st.t22.newerEpoch}) ` +
      `target=${st.t22.targetBps}bp action=${st.t22.action} sim=${st.t22.simulated ? `ok=${st.t22.simOk},cu=${st.t22.cu}` : 'n/a'} | ${st.t22.reason}`,
  )
  log(
    `[dial:2:lst] reserve=${st.lst.reserveSol.toFixed(4)}/${st.lst.tvlSol.toFixed(4)} SOL (${(st.lst.reserveRatio * 100).toFixed(1)}%) ` +
      `solDep=${st.lst.solDepositCurrentBps}->${st.lst.solDepositTargetBps}bp ` +
      `solWd=${st.lst.solWithdrawalCurrentBps}->${st.lst.solWithdrawalTargetBps}bp ` +
      `stakeWd=${st.lst.stakeWithdrawalCurrentBps}->${st.lst.stakeWithdrawalTargetBps}bp ` +
      `invariantsOk=${st.lst.invariantsOk} action=${st.lst.action}`,
  )
  log(
    `[dial:3:sideRigs] checked=${st.sideRigs.checkedCount} oor=${st.sideRigs.outOfRangeCount} ` +
      `nearEdge=${st.sideRigs.nearEdgeCount} planned=${st.sideRigs.recenterPlannedCount} exec=${st.sideRigs.recenterExecutedCount}`,
  )
  for (const r of st.sideRigs.rigs) {
    log(
      `   - ${r.rigKey} (${r.id} ${r.pair}): tick=${r.tickCurrent} [${r.tickLower},${r.tickUpper}] ` +
        `health=${r.rangeHealthPct}% edge=${r.edgeMarginPct}% action=${r.action}` +
        `${r.simulated ? ` simOk=${r.simOk} cu=${r.cu}` : ''} | ${r.reason}`,
    )
  }
  log(
    `[dial:4a:flagshipBand] mode=${st.flagshipBand.mode} [${st.flagshipBand.bandLowMult}x, ${st.flagshipBand.bandHighMult}x] ` +
      `(${st.flagshipBand.bandWidthBps}bp) | ${st.flagshipBand.reason}`,
  )
  log(
    `[dial:4b:protoRake] checked=${st.protoRake.checkedPools} extLpPools=${st.protoRake.externalLpPoolsDetected} ` +
      `planned=${st.protoRake.updatesPlanned} exec=${st.protoRake.updatesExecuted}`,
  )
  for (const p of st.protoRake.pools) {
    log(
      `   - ${p.id}: L=${p.poolLiquidity} ourL=${p.ourPositionLiquidity} extShare=${p.externalLiquiditySharePct}% ` +
        `proto=${p.currentProtoRateBps / 100}%->${p.targetProtoRateBps / 100}% action=${p.action}`,
    )
  }
  log(
    `[summary] planned=${st.summary.totalActionsPlanned} simulated=${st.summary.totalTxsSimulated} ` +
      `broadcast=${st.summary.totalTxsBroadcast} allSimOk=${st.summary.allSimulationsPassed} -> ${PROTOCOL_DIALS_STATE_FILE}`,
  )
}

if (import.meta.main) {
  cliMain().catch((e) => {
    console.error(e)
    process.exit(1)
  })
}
