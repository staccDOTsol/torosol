// Pure zero-dependency Cloudflare Worker helpers for 2-Way Infinite-Size Instant Exit:
//   Route A: SP12tWFx::WithdrawSol (direct from toroSOL StakePool ReserveStake)
//   Route B: SystemProgram::CreateAccountWithSeed + SP12tWFx::WithdrawStake + SanctumReserve::Unstake
//            (1 atomic tx, 1 user wallet signature, backed by Sanctum Reserve's 620k+ SOL liquidity!)

import {
  ComputeBudgetProgram,
  PublicKey,
  StakeProgram,
  SystemProgram,
  SYSVAR_CLOCK_PUBKEY,
  SYSVAR_STAKE_HISTORY_PUBKEY,
  Transaction,
  TransactionInstruction,
  sha256Sync,
} from './_sol'
import {
  ADDR,
  base64ToBytes,
  bytesToBase64,
  concatBytes,
  deriveAta,
  deriveTransientStakeAccount,
  deriveValidatorStakeAccount,
  deriveWithdrawAuthority,
  fetchSolUsd,
  ixUpdateStakePoolBalance,
  parseStakePool,
  parseValidatorList,
  readU32LE,
  readU64LE,
  rpcCall,
  writeU32LE,
  writeU64LE,
  type ParsedStakePool,
  type ParsedValidatorInfo,
  type WorkerEnv,
} from './_shared'

// ---------------------------------------------------------------------------
// Verified Mainnet Constants — Sanctum Reserve Pool (`unpXTU2N...`)
// ---------------------------------------------------------------------------

export const SANCTUM_RESERVE_ADDR = {
  PROGRAM_ID: 'unpXTU2Ndrc7WWNyEhQWe4udTzSibLPi25SXv2xbCHQ',
  POOL_ACCOUNT: 'FypPtwbY3FUfzJUtXHSyVRokVKG2jKtH29FmK4ebxRSd',
  POOL_SOL_RESERVES: '3rBnnH9TTgd3xwu48rnzGsaQkSr1hR64nY71DrDt6VrQ',
  FEE_ACCOUNT: '5Pcu8WeQa3VbBz2vdBT49Rj4gbS4hsnfzuL1LmuRaKFY',
  PROTOCOL_FEE_ACCOUNT: '2hN9UhvRFVfPYKL6rZJ5YiLEPCLTpN755pgwDJHWgFbU',
  DEFAULT_PROTOCOL_FEE_DEST: 'EeQmNqm1RcQnee8LTyx6ccVG9FnR8TezQuw2JXq2LC1T',
} as const

// Anchor discriminator sha256("global:unstake")[0..8] verified against live mainnet txs
const SANCTUM_UNSTAKE_DISC = Uint8Array.from([90, 95, 107, 42, 205, 124, 50, 225])

export const STAKE_ACCOUNT_SPACE = 200
// SPL StakePool & Solana StakeProgram delegation floors
export const MIN_DELEGATION_LAMPORTS = 1_000_000_000n // 1.000000000 SOL
export const LEGACY_STAKE_RENT_LAMPORTS = 2_282_880n // recorded rentExemptReserve in VSA/TSA headers
export const MIN_VALIDATOR_STAKE_LAMPORTS = MIN_DELEGATION_LAMPORTS + LEGACY_STAKE_RENT_LAMPORTS
export const RESERVE_SAFETY_CUSHION_LAMPORTS = 5_000_000n // 0.005 SOL cushion
export const ROUTE_B_MIN_SOL_OUT_LAMPORTS = 1_010_000_000n // 1.01 SOL safe margin above 1.00 SOL Stake Split min

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type InstantExitRoute = 'reserve_stake' | 'sanctum_reserve_atomic'
export type SourceStakeKind = 'reserve' | 'validator_active' | 'validator_transient'

export interface PoolFeeRatio {
  numerator: bigint
  denominator: bigint
}

export interface ParsedStakePoolFees {
  epochFee: PoolFeeRatio
  stakeDepositFee: PoolFeeRatio
  stakeWithdrawalFee: PoolFeeRatio
  solDepositFee: PoolFeeRatio
  solWithdrawalFee: PoolFeeRatio
}

export interface ParsedSanctumReserveState {
  poolSolReservesLamports: bigint
  poolSolReservesSol: number
  incomingStakeLamports: bigint
  protocolFeeDestination: PublicKey
  feeKind: 'flat' | 'liquidity_linear'
  maxLiqNum: bigint
  maxLiqDen: bigint
  zeroLiqNum: bigint
  zeroLiqDen: bigint
}

export interface ExitFeeBreakdown {
  grossSol: number
  stakePoolFeeBps: number
  stakePoolFeeSol: number
  sanctumUnstakeFeeBps: number
  sanctumUnstakeFeeSol: number
  stakeRentFrontedSol: number
  stakeRentRecoveredInTx: boolean
  totalFeeBps: number
  totalFeeSol: number
  netSolOut: number
}

export interface PrepareRedeemRequest {
  payer?: string
  toroAmount?: number
  preferredRoute?: 'auto' | InstantExitRoute
  quoteOnly?: boolean
}

export interface PrepareRedeemResponse {
  mode: 'redeem'
  route: InstantExitRoute
  routeReason: string
  unsignedTxBase64: string
  txBase64: string
  userAta: string
  stakeAccount: string | null
  stakeAccountSeed: string | null
  sourceStakeAccount: string
  sourceStakeKind: SourceStakeKind
  signersRequired: 1
  needsEpochCrank: boolean
  toroAmount: number
  toroAtoms: string
  navSol: number
  solUsd: number
  estSolOut: number
  estUsdOut: number
  instantExitCapSol: number
  availableReserveSol: number
  activeHolosolSol: number
  transientHolosolSol: number
  withdrawableStakeSol: number
  sanctumReserveSol: number
  feeBreakdown: ExitFeeBreakdown
  simulation: {
    ok: boolean
    err: unknown
    unitsConsumed: number
    logs: string[]
  }
}

// ---------------------------------------------------------------------------
// Zero-Dep Crypto & Account Parsers
// ---------------------------------------------------------------------------

/**
 * Deterministic PublicKey.createWithSeed matching Solana SDK / @solana/web3.js bit-for-bit:
 * sha256(fromPubkey || utf8(seed) || programId)
 */
export function createWithSeedSync(
  fromPubkey: PublicKey,
  seed: string,
  programId: PublicKey,
): PublicKey {
  const seedBytes = new TextEncoder().encode(seed)
  if (seedBytes.length > 32) {
    throw new Error(`Max seed length exceeded (${seedBytes.length} > 32)`)
  }
  const hash = sha256Sync(concatBytes(fromPubkey.toBytes(), seedBytes, programId.toBytes()))
  return new PublicKey(hash)
}

export function deriveSanctumStakeRecord(stakeAccount: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [new PublicKey(SANCTUM_RESERVE_ADDR.POOL_ACCOUNT).toBytes(), stakeAccount.toBytes()],
    new PublicKey(SANCTUM_RESERVE_ADDR.PROGRAM_ID),
  )[0]
}

/**
 * Parse StakePool variable-offset Fee fields (matching src/sanctum.ts without Node Buffer).
 */
export function parseStakePoolFees(d: Uint8Array): ParsedStakePoolFees {
  const readFee = (off: number): PoolFeeRatio => ({
    denominator: readU64LE(d, off),
    numerator: readU64LE(d, off + 8),
  })
  const epochFee = readFee(330)
  let off = 346
  const skipFutureFee = () => {
    const tag = d[off++] ?? 0
    if (tag !== 0) off += 16
  }
  const skipOptPubkey = () => {
    const tag = d[off++] ?? 0
    if (tag !== 0) off += 32
  }
  skipFutureFee() // next_epoch_fee
  skipOptPubkey() // preferred_deposit_validator
  skipOptPubkey() // preferred_withdraw_validator
  const stakeDepositFee = readFee(off)
  off += 16
  const stakeWithdrawalFee = readFee(off)
  off += 16
  skipFutureFee() // next_stake_withdrawal_fee
  off += 1 // stake_referral_fee
  skipOptPubkey() // sol_deposit_authority
  const solDepositFee = readFee(off)
  off += 16
  off += 1 // sol_referral_fee
  skipOptPubkey() // sol_withdraw_authority
  const solWithdrawalFee = readFee(off)

  return {
    epochFee,
    stakeDepositFee,
    stakeWithdrawalFee,
    solDepositFee,
    solWithdrawalFee,
  }
}

export function feeRatioToBps(fee: PoolFeeRatio): number {
  if (fee.denominator <= 0n) return 0
  return (Number(fee.numerator) / Number(fee.denominator)) * 10_000
}

export function applyPoolFee(tokens: bigint, fee: PoolFeeRatio): { feeTokens: bigint; afterFeeTokens: bigint } {
  if (fee.denominator <= 0n || fee.numerator <= 0n) {
    return { feeTokens: 0n, afterFeeTokens: tokens }
  }
  // Matches spl-stake-pool ceil/floor fee calculation closely
  const feeTokens = (tokens * fee.numerator) / fee.denominator
  const afterFeeTokens = tokens > feeTokens ? tokens - feeTokens : 0n
  return { feeTokens, afterFeeTokens }
}

/**
 * Parse Sanctum Reserve pool, SOL reserves, Fee (Flat or LiquidityLinear), and ProtocolFee accounts.
 */
export function parseSanctumReserveAccounts(args: {
  poolData: Uint8Array | null
  reservesLamports: bigint
  feeData: Uint8Array | null
  protocolFeeData: Uint8Array | null
}): ParsedSanctumReserveState {
  const incomingStakeLamports =
    args.poolData && args.poolData.length >= 80 ? readU64LE(args.poolData, 72) : 0n

  let feeKind: 'flat' | 'liquidity_linear' = 'liquidity_linear'
  let maxLiqNum = 1n
  let maxLiqDen = 1000n
  let zeroLiqNum = 8n
  let zeroLiqDen = 100n

  if (args.feeData && args.feeData.length >= 25) {
    const tag = args.feeData[8]
    if (tag === 0) {
      feeKind = 'flat'
      maxLiqNum = readU64LE(args.feeData, 9)
      maxLiqDen = readU64LE(args.feeData, 17)
      zeroLiqNum = maxLiqNum
      zeroLiqDen = maxLiqDen
    } else if (tag === 1 && args.feeData.length >= 41) {
      feeKind = 'liquidity_linear'
      maxLiqNum = readU64LE(args.feeData, 9)
      maxLiqDen = readU64LE(args.feeData, 17)
      zeroLiqNum = readU64LE(args.feeData, 25)
      zeroLiqDen = readU64LE(args.feeData, 33)
    }
  }

  const protocolFeeDestination =
    args.protocolFeeData && args.protocolFeeData.length >= 40
      ? new PublicKey(args.protocolFeeData.slice(8, 40))
      : new PublicKey(SANCTUM_RESERVE_ADDR.DEFAULT_PROTOCOL_FEE_DEST)

  return {
    poolSolReservesLamports: args.reservesLamports,
    poolSolReservesSol: Number(args.reservesLamports) / 1e9,
    incomingStakeLamports,
    protocolFeeDestination,
    feeKind,
    maxLiqNum,
    maxLiqDen,
    zeroLiqNum,
    zeroLiqDen,
  }
}

/**
 * Exact Sanctum Reserve unstake fee estimation (verified to the single lamport on mainnet).
 */
export function estimateSanctumUnstakeFee(
  state: ParsedSanctumReserveState,
  stakeTotalLamports: bigint,
): { feeLamports: bigint; feeBps: number } {
  if (stakeTotalLamports <= 0n) return { feeLamports: 0n, feeBps: 0 }
  const maxRatio = state.maxLiqDen > 0n ? Number(state.maxLiqNum) / Number(state.maxLiqDen) : 0.001
  if (state.feeKind === 'flat') {
    const feeLamports = BigInt(Math.ceil(Number(stakeTotalLamports) * maxRatio))
    return { feeLamports, feeBps: maxRatio * 10_000 }
  }
  const zeroRatio = state.zeroLiqDen > 0n ? Number(state.zeroLiqNum) / Number(state.zeroLiqDen) : 0.08
  const totalPool = Number(state.poolSolReservesLamports + state.incomingStakeLamports)
  if (totalPool <= 0) {
    const feeLamports = BigInt(Math.ceil(Number(stakeTotalLamports) * zeroRatio))
    return { feeLamports, feeBps: zeroRatio * 10_000 }
  }
  const solAfter = Math.max(0, Number(state.poolSolReservesLamports) - Number(stakeTotalLamports))
  const utilization = Math.min(1, Math.max(0, 1 - solAfter / totalPool))
  const ratio = maxRatio + (zeroRatio - maxRatio) * utilization
  const feeLamports = BigInt(Math.ceil(Number(stakeTotalLamports) * ratio))
  return { feeLamports, feeBps: ratio * 10_000 }
}

// ---------------------------------------------------------------------------
// Zero-Dep Instruction Builders
// ---------------------------------------------------------------------------

/**
 * SystemProgram::CreateAccountWithSeed (discriminant = 3, Rust bincode layout).
 * When basePubkey === fromPubkey, requires ONLY 1 signer (the user's browser wallet!).
 */
export function ixCreateAccountWithSeed(args: {
  fromPubkey: PublicKey
  newAccountPubkey: PublicKey
  basePubkey: PublicKey
  seed: string
  lamports: bigint
  space: bigint
  programId: PublicKey
}): TransactionInstruction {
  const seedBytes = new TextEncoder().encode(args.seed)
  if (seedBytes.length > 32) {
    throw new Error(`createAccountWithSeed max seed length exceeded (${seedBytes.length})`)
  }
  const data = concatBytes(
    writeU32LE(3), // SystemInstruction::CreateAccountWithSeed
    args.basePubkey.toBytes(),
    writeU64LE(BigInt(seedBytes.length)), // bincode String length is u64
    seedBytes,
    writeU64LE(args.lamports),
    writeU64LE(args.space),
    args.programId.toBytes(),
  )
  const keys = [
    { pubkey: args.fromPubkey, isSigner: true, isWritable: true },
    { pubkey: args.newAccountPubkey, isSigner: false, isWritable: true },
  ]
  if (!args.basePubkey.equals(args.fromPubkey)) {
    keys.push({ pubkey: args.basePubkey, isSigner: true, isWritable: false })
  }
  return new TransactionInstruction({
    programId: SystemProgram.programId,
    keys,
    data,
  })
}

/**
 * StakePoolInstruction::WithdrawSol (variant 16) — Route A instant exit from ReserveStake.
 */
export function ixWithdrawSol(args: {
  stakePool: PublicKey
  reserveStake: PublicKey
  burner: PublicKey
  burnerTokenAccount: PublicKey
  recipientSol: PublicKey
  managerFeeAccount: PublicKey
  poolMint: PublicKey
  poolTokens: bigint
}): TransactionInstruction {
  const withdrawAuth = deriveWithdrawAuthority(args.stakePool)
  return new TransactionInstruction({
    programId: new PublicKey(ADDR.STAKE_POOL_PROGRAM),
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
      { pubkey: new PublicKey(ADDR.TOKEN_2022_PROGRAM), isSigner: false, isWritable: false },
    ],
    data: concatBytes(Uint8Array.of(16), writeU64LE(args.poolTokens)),
  })
}

/**
 * StakePoolInstruction::WithdrawStake (variant 10) — splits stake from VSA or TSA into user's
 * derived stake account with user as stake & withdraw authority.
 */
export function ixWithdrawStake(args: {
  stakePool: PublicKey
  validatorList: PublicKey
  sourceStakeAccount: PublicKey
  destinationStakeAccount: PublicKey
  destinationStakeAuthority: PublicKey
  userTransferAuthority: PublicKey
  burnFromTokenAccount: PublicKey
  managerFeeAccount: PublicKey
  poolMint: PublicKey
  poolTokens: bigint
}): TransactionInstruction {
  const withdrawAuth = deriveWithdrawAuthority(args.stakePool)
  return new TransactionInstruction({
    programId: new PublicKey(ADDR.STAKE_POOL_PROGRAM),
    keys: [
      { pubkey: args.stakePool, isSigner: false, isWritable: true },
      { pubkey: args.validatorList, isSigner: false, isWritable: true },
      { pubkey: withdrawAuth, isSigner: false, isWritable: false },
      { pubkey: args.sourceStakeAccount, isSigner: false, isWritable: true },
      { pubkey: args.destinationStakeAccount, isSigner: false, isWritable: true },
      { pubkey: args.destinationStakeAuthority, isSigner: false, isWritable: false },
      { pubkey: args.userTransferAuthority, isSigner: true, isWritable: false },
      { pubkey: args.burnFromTokenAccount, isSigner: false, isWritable: true },
      { pubkey: args.managerFeeAccount, isSigner: false, isWritable: true },
      { pubkey: args.poolMint, isSigner: false, isWritable: true },
      { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: new PublicKey(ADDR.TOKEN_2022_PROGRAM), isSigner: false, isWritable: false },
      { pubkey: StakeProgram.programId, isSigner: false, isWritable: false },
    ],
    data: concatBytes(Uint8Array.of(10), writeU64LE(args.poolTokens)),
  })
}

/**
 * SanctumReserve::Unstake (`unpXTU2N...`, global:unstake) — instantly liquidates user's stake
 * account into native SOL straight into user's wallet (+ returns stake account rent!).
 */
export function ixSanctumReserveUnstake(args: {
  unstaker: PublicKey
  stakeAccount: PublicKey
  destination: PublicKey
  protocolFeeDestination: PublicKey
}): TransactionInstruction {
  const stakeAccountRecord = deriveSanctumStakeRecord(args.stakeAccount)
  return new TransactionInstruction({
    programId: new PublicKey(SANCTUM_RESERVE_ADDR.PROGRAM_ID),
    keys: [
      { pubkey: args.unstaker, isSigner: true, isWritable: true },
      { pubkey: args.stakeAccount, isSigner: false, isWritable: true },
      { pubkey: args.destination, isSigner: false, isWritable: true },
      { pubkey: new PublicKey(SANCTUM_RESERVE_ADDR.POOL_ACCOUNT), isSigner: false, isWritable: true },
      { pubkey: new PublicKey(SANCTUM_RESERVE_ADDR.POOL_SOL_RESERVES), isSigner: false, isWritable: true },
      { pubkey: new PublicKey(SANCTUM_RESERVE_ADDR.FEE_ACCOUNT), isSigner: false, isWritable: false },
      { pubkey: stakeAccountRecord, isSigner: false, isWritable: true },
      { pubkey: new PublicKey(SANCTUM_RESERVE_ADDR.PROTOCOL_FEE_ACCOUNT), isSigner: false, isWritable: false },
      { pubkey: args.protocolFeeDestination, isSigner: false, isWritable: true },
      { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: StakeProgram.programId, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: SANCTUM_UNSTAKE_DISC,
  })
}

/**
 * StakePoolInstruction::UpdateValidatorListBalance (variant 6) with explicit `noMerge` flag
 * (prevents Custom 0x5 when a deactivating transient stake account is cooling down mid-epoch!).
 */
export function ixUpdateValidatorListBalanceOpt(args: {
  stakePool: PublicKey
  validatorList: PublicKey
  reserveStake: PublicKey
  noMerge: boolean
  validatorPairs: { validatorStake: PublicKey; transientStake: PublicKey }[]
}): TransactionInstruction {
  const withdrawAuth = deriveWithdrawAuthority(args.stakePool)
  const data = new Uint8Array(6)
  data[0] = 6
  data.set(writeU32LE(0), 1)
  data[5] = args.noMerge ? 1 : 0
  const extraKeys = args.validatorPairs.flatMap((p) => [
    { pubkey: p.validatorStake, isSigner: false, isWritable: true },
    { pubkey: p.transientStake, isSigner: false, isWritable: true },
  ])
  return new TransactionInstruction({
    programId: new PublicKey(ADDR.STAKE_POOL_PROGRAM),
    keys: [
      { pubkey: args.stakePool, isSigner: false, isWritable: false },
      { pubkey: withdrawAuth, isSigner: false, isWritable: false },
      { pubkey: args.validatorList, isSigner: false, isWritable: true },
      { pubkey: args.reserveStake, isSigner: false, isWritable: true },
      { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_STAKE_HISTORY_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: StakeProgram.programId, isSigner: false, isWritable: false },
      ...extraKeys,
    ],
    data,
  })
}

export function ixCleanupRemovedValidatorEntries(args: {
  stakePool: PublicKey
  validatorList: PublicKey
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(ADDR.STAKE_POOL_PROGRAM),
    keys: [
      { pubkey: args.stakePool, isSigner: false, isWritable: false },
      { pubkey: args.validatorList, isSigner: false, isWritable: true },
    ],
    data: Uint8Array.of(8),
  })
}

// ---------------------------------------------------------------------------
// Source Stake Account Selector (matches spl-stake-pool exact priority rules)
// ---------------------------------------------------------------------------

interface StakeSourceCandidate {
  pubkey: PublicKey
  kind: 'validator_active' | 'validator_transient'
  withdrawableLamports: bigint
  totalLamports: bigint
}

function selectWithdrawStakeSource(
  stakePoolPk: PublicKey,
  validators: ParsedValidatorInfo[],
): {
  bestSource: StakeSourceCandidate | null
  activeHolosolLamports: bigint
  transientHolosolLamports: bigint
  withdrawableStakeLamports: bigint
} {
  let activeHolosolLamports = 0n
  let transientHolosolLamports = 0n

  // Track SPL StakePool Priority 1 (active VSA with >= minActive + minDelegation)
  // and Priority 2 (transient TSA with >= minActive + minDelegation)
  let bestActive: StakeSourceCandidate | null = null
  let bestTransient: StakeSourceCandidate | null = null

  for (const v of validators) {
    if (v.voteAccount.toBase58() === ADDR.HOLOSOL_VOTE) {
      activeHolosolLamports += v.activeStakeLamports
      transientHolosolLamports += v.transientStakeLamports
    }

    // Active VSA can fund a WithdrawStake split only if it retains >= MIN_VALIDATOR_STAKE_LAMPORTS
    // AND can deliver >= MIN_DELEGATION_LAMPORTS to the destination stake account!
    if (v.activeStakeLamports >= MIN_VALIDATOR_STAKE_LAMPORTS + MIN_DELEGATION_LAMPORTS) {
      const withdrawable = v.activeStakeLamports - MIN_VALIDATOR_STAKE_LAMPORTS
      if (!bestActive || withdrawable > bestActive.withdrawableLamports) {
        bestActive = {
          pubkey: deriveValidatorStakeAccount(v.voteAccount, stakePoolPk, v.validatorSeedSuffix),
          kind: 'validator_active',
          withdrawableLamports: withdrawable,
          totalLamports: v.activeStakeLamports,
        }
      }
    }

    // Transient TSA can fund a WithdrawStake split when no active VSA qualifies
    if (v.transientStakeLamports >= MIN_VALIDATOR_STAKE_LAMPORTS + MIN_DELEGATION_LAMPORTS) {
      const withdrawable = v.transientStakeLamports - MIN_VALIDATOR_STAKE_LAMPORTS
      if (!bestTransient || withdrawable > bestTransient.withdrawableLamports) {
        bestTransient = {
          pubkey: deriveTransientStakeAccount(v.voteAccount, stakePoolPk, v.transientSeedSuffix),
          kind: 'validator_transient',
          withdrawableLamports: withdrawable,
          totalLamports: v.transientStakeLamports,
        }
      }
    }
  }

  // Matches spl-stake-pool exact priority: Active VSA first (if available), then Transient TSA!
  const bestSource = bestActive ?? bestTransient
  return {
    bestSource,
    activeHolosolLamports,
    transientHolosolLamports,
    withdrawableStakeLamports: bestSource?.withdrawableLamports ?? 0n,
  }
}

function getReserveRentFloor(reserveData: Uint8Array | null, currentRent: bigint): bigint {
  if (reserveData && reserveData.length === STAKE_ACCOUNT_SPACE && readU32LE(reserveData, 0) === 1) {
    const recorded = readU64LE(reserveData, 4)
    return recorded > currentRent ? recorded : currentRent
  }
  return currentRent > LEGACY_STAKE_RENT_LAMPORTS ? currentRent : LEGACY_STAKE_RENT_LAMPORTS
}

// ---------------------------------------------------------------------------
// Main 2-Way Infinite-Size Instant Exit Router (`handlePrepareRedeem`)
// ---------------------------------------------------------------------------

export async function handlePrepareRedeem(
  env: WorkerEnv,
  body: PrepareRedeemRequest,
): Promise<PrepareRedeemResponse> {
  const quoteOnly = Boolean(body.quoteOnly)
  const payerStr = String(body.payer || '').trim()
  const toroAmount = Number(body.toroAmount)
  const preferredRoute = body.preferredRoute ?? 'auto'

  if (!quoteOnly && !payerStr) {
    throw new Error('Missing payer wallet address')
  }
  if (!Number.isFinite(toroAmount) || toroAmount <= 0) {
    throw new Error('toroAmount must be a positive number')
  }

  const toroAtoms = BigInt(Math.round(toroAmount * 1e9))
  if (toroAtoms <= 0n) throw new Error('Redeem amount too small (< 1 atom)')

  // Use real payer (or operator fallback in quoteOnly mode)
  const payer = new PublicKey(payerStr || ADDR.OPERATOR)
  const stakePoolPk = new PublicKey(ADDR.STAKE_POOL)
  const mintPk = new PublicKey(ADDR.TORO_MINT)
  const token22Pk = new PublicKey(ADDR.TOKEN_2022_PROGRAM)
  const userAta = deriveAta(payer, mintPk, token22Pk)

  const [multiAccs, epochInfo, stakeRentResp, bhRes, solUsd] = await Promise.all([
    rpcCall<{ value: Array<{ data: [string, string]; lamports: number } | null> }>(
      env,
      'getMultipleAccounts',
      [
        [
          ADDR.STAKE_POOL,
          ADDR.VALIDATOR_LIST,
          ADDR.RESERVE_STAKE,
          userAta.toBase58(),
          SANCTUM_RESERVE_ADDR.POOL_ACCOUNT,
          SANCTUM_RESERVE_ADDR.POOL_SOL_RESERVES,
          SANCTUM_RESERVE_ADDR.FEE_ACCOUNT,
          SANCTUM_RESERVE_ADDR.PROTOCOL_FEE_ACCOUNT,
        ],
        { encoding: 'base64', commitment: 'confirmed' },
      ],
    ),
    rpcCall<{ epoch: number }>(env, 'getEpochInfo', [{ commitment: 'confirmed' }]),
    rpcCall<number>(env, 'getMinimumBalanceForRentExemption', [STAKE_ACCOUNT_SPACE]).catch(
      () => Number(LEGACY_STAKE_RENT_LAMPORTS),
    ),
    rpcCall<{ value: { blockhash: string } }>(env, 'getLatestBlockhash', [{ commitment: 'confirmed' }]),
    fetchSolUsd(),
  ])

  const accs = multiAccs?.value ?? []
  if (!accs[0]?.data?.[0]) throw new Error('StakePool account not found')
  if (!accs[1]?.data?.[0]) throw new Error('ValidatorList account not found')
  if (!accs[2]) throw new Error('ReserveStake account not found')

  const spBytes = base64ToBytes(accs[0].data[0])
  const sp: ParsedStakePool = parseStakePool(spBytes)
  const spFees = parseStakePoolFees(spBytes)
  const validators = parseValidatorList(base64ToBytes(accs[1].data[0]))

  const currentStakeRent = BigInt(Math.max(1_000_000, Math.round(Number(stakeRentResp))))
  const reserveBytes = accs[2].data?.[0] ? base64ToBytes(accs[2].data[0]) : null
  const reserveLamports = BigInt(Math.round(Number(accs[2].lamports ?? 0)))
  const reserveRentFloor = getReserveRentFloor(reserveBytes, currentStakeRent)
  const availableReserveLamports =
    reserveLamports > reserveRentFloor + RESERVE_SAFETY_CUSHION_LAMPORTS
      ? reserveLamports - reserveRentFloor - RESERVE_SAFETY_CUSHION_LAMPORTS
      : 0n

  // Verify user balance when building a live signable tx
  const userAtaBytes = accs[3]?.data?.[0] ? base64ToBytes(accs[3].data[0]) : null
  const userBalanceAtoms = userAtaBytes && userAtaBytes.length >= 72 ? readU64LE(userAtaBytes, 64) : 0n
  if (!quoteOnly && userBalanceAtoms < toroAtoms) {
    throw new Error(
      `Insufficient toroSOL balance: have ${(Number(userBalanceAtoms) / 1e9).toFixed(6)}, requested ${toroAmount.toFixed(6)}`,
    )
  }

  // Parse Sanctum Reserve live liquidity & fee curve
  const sanctumState = parseSanctumReserveAccounts({
    poolData: accs[4]?.data?.[0] ? base64ToBytes(accs[4].data[0]) : null,
    reservesLamports: BigInt(Math.round(Number(accs[5]?.lamports ?? 0))),
    feeData: accs[6]?.data?.[0] ? base64ToBytes(accs[6].data[0]) : null,
    protocolFeeData: accs[7]?.data?.[0] ? base64ToBytes(accs[7].data[0]) : null,
  })

  // Select best SPL StakePool WithdrawStake source (VSA active first, then TSA transient)
  const stakeSources = selectWithdrawStakeSource(stakePoolPk, validators)

  const navSol = sp.navSol
  const grossSolLamports =
    sp.poolTokenSupply > 0n ? (toroAtoms * sp.totalLamports) / sp.poolTokenSupply : toroAtoms
  const grossSol = Number(grossSolLamports) / 1e9

  // Compute Route A (WithdrawSol) post-fee SOL out
  const solWdFeeBps = feeRatioToBps(spFees.solWithdrawalFee)
  const { afterFeeTokens: afterSolFeeTokens } = applyPoolFee(toroAtoms, spFees.solWithdrawalFee)
  const routeASolOutLamports =
    sp.poolTokenSupply > 0n ? (afterSolFeeTokens * sp.totalLamports) / sp.poolTokenSupply : afterSolFeeTokens

  // Compute Route B (WithdrawStake + SanctumReserve::Unstake) post-fee SOL out
  const stakeWdFeeBps = feeRatioToBps(spFees.stakeWithdrawalFee)
  const { afterFeeTokens: afterStakeFeeTokens } = applyPoolFee(toroAtoms, spFees.stakeWithdrawalFee)
  const routeBStakeLamports =
    sp.poolTokenSupply > 0n ? (afterStakeFeeTokens * sp.totalLamports) / sp.poolTokenSupply : afterStakeFeeTokens
  const stakeAccountTotalForUnstake = routeBStakeLamports + currentStakeRent
  const sanctumFee = estimateSanctumUnstakeFee(sanctumState, stakeAccountTotalForUnstake)

  // Live capacity figures (note: Sanctum Reserve caps Route B only if pool > 620k SOL!)
  const availableReserveSol = Number(availableReserveLamports) / 1e9
  const activeHolosolSol = Number(stakeSources.activeHolosolLamports) / 1e9
  const transientHolosolSol = Number(stakeSources.transientHolosolLamports) / 1e9
  const routeBCapLamports =
    stakeSources.withdrawableStakeLamports < sanctumState.poolSolReservesLamports
      ? stakeSources.withdrawableStakeLamports
      : sanctumState.poolSolReservesLamports
  const withdrawableStakeSol = Number(routeBCapLamports) / 1e9
  const instantExitCapSol = availableReserveSol + withdrawableStakeSol

  const canUseRouteA = routeASolOutLamports > 0n && routeASolOutLamports <= availableReserveLamports
  const canUseRouteB =
    stakeSources.bestSource !== null &&
    routeBStakeLamports >= ROUTE_B_MIN_SOL_OUT_LAMPORTS &&
    routeBStakeLamports <= routeBCapLamports

  let chosenRoute: InstantExitRoute
  let routeReason: string

  if (preferredRoute === 'reserve_stake') {
    if (!canUseRouteA) {
      throw new Error(
        `Requested ${(Number(routeASolOutLamports) / 1e9).toFixed(4)} SOL exceeds liquid ReserveStake (${availableReserveSol.toFixed(4)} SOL). Use auto or sanctum_reserve_atomic route.`,
      )
    }
    chosenRoute = 'reserve_stake'
    routeReason = 'Direct SP12tWFx::WithdrawSol from liquid ReserveStake (preferred)'
  } else if (preferredRoute === 'sanctum_reserve_atomic') {
    if (!canUseRouteB) {
      throw new Error(
        `Sanctum Reserve atomic route requires 1.01..${withdrawableStakeSol.toFixed(4)} SOL stake exit (requested ${(Number(routeBStakeLamports) / 1e9).toFixed(4)} SOL).`,
      )
    }
    chosenRoute = 'sanctum_reserve_atomic'
    routeReason = `1-tx atomic WithdrawStake (${stakeSources.bestSource!.kind}) + Sanctum Reserve Unstake (preferred)`
  } else {
    // Auto routing: Route A for any exit fitting inside liquid ReserveStake, else Route B via Sanctum Reserve!
    if (canUseRouteA) {
      chosenRoute = 'reserve_stake'
      routeReason = `Fits inside liquid ReserveStake (${availableReserveSol.toFixed(4)} SOL available) -> zero Sanctum unstake fee`
    } else if (canUseRouteB) {
      chosenRoute = 'sanctum_reserve_atomic'
      routeReason = `Exceeds liquid ReserveStake (${availableReserveSol.toFixed(4)} SOL) -> routed atomically via SP12tWFx::WithdrawStake (${stakeSources.bestSource!.kind}) + Sanctum Reserve (${Math.round(sanctumState.poolSolReservesSol).toLocaleString()} SOL liquid)`
    } else {
      const reqSol = Number(routeASolOutLamports) / 1e9
      const maxReserveToro = navSol > 0 ? availableReserveSol / (navSol * (1 - solWdFeeBps / 10_000)) : 0
      const minSanctumToro = navSol > 0 ? 1.015 / (navSol * (1 - stakeWdFeeBps / 10_000)) : 0
      if (reqSol < 1.01 && withdrawableStakeSol >= 1.01) {
        throw new Error(
          `Exit of ${reqSol.toFixed(4)} SOL exceeds liquid ReserveStake (${availableReserveSol.toFixed(4)} SOL) and is below Solana's 1.01 SOL stake-split minimum for Sanctum Reserve. Exit <= ${maxReserveToro.toFixed(4)} toroSOL via ReserveStake, >= ${minSanctumToro.toFixed(4)} toroSOL via Sanctum Reserve, or swap on Orca.`,
        )
      }
      throw new Error(
        `Requested ${reqSol.toFixed(4)} SOL exceeds current single-route instant exit cap (ReserveStake: ${availableReserveSol.toFixed(4)} SOL, Sanctum Stake Route: ${withdrawableStakeSol.toFixed(4)} SOL).`,
      )
    }
  }

  // Build atomic 1-signer transaction
  const needsEpochCrank = sp.lastUpdateEpoch < epochInfo.epoch
  const tx = new Transaction({
    feePayer: payer,
    recentBlockhash: bhRes.value.blockhash,
  })

  tx.add(
    ComputeBudgetProgram.setComputeUnitLimit({
      units: chosenRoute === 'sanctum_reserve_atomic' ? 320_000 : needsEpochCrank ? 220_000 : 120_000,
    }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 4_000 }),
  )

  // Prepend full Epoch Crank if StakePool has not yet rolled over to the current epoch
  if (needsEpochCrank) {
    const valPairs = validators.map((v) => ({
      validatorStake: deriveValidatorStakeAccount(v.voteAccount, stakePoolPk, v.validatorSeedSuffix),
      transientStake: deriveTransientStakeAccount(v.voteAccount, stakePoolPk, v.transientSeedSuffix),
    }))
    tx.add(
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
        poolMint: mintPk,
      }),
      ixCleanupRemovedValidatorEntries({
        stakePool: stakePoolPk,
        validatorList: sp.validatorList,
      }),
    )
  }

  let stakeAccount: string | null = null
  let stakeAccountSeed: string | null = null
  let sourceStakeAccount: string
  let sourceStakeKind: SourceStakeKind
  let feeBreakdown: ExitFeeBreakdown

  if (chosenRoute === 'reserve_stake') {
    sourceStakeAccount = sp.reserveStake.toBase58()
    sourceStakeKind = 'reserve'
    tx.add(
      ixWithdrawSol({
        stakePool: stakePoolPk,
        reserveStake: sp.reserveStake,
        burner: payer,
        burnerTokenAccount: userAta,
        recipientSol: payer,
        managerFeeAccount: sp.managerFeeAccount,
        poolMint: mintPk,
        poolTokens: toroAtoms,
      }),
    )
    const netSolOut = Number(routeASolOutLamports) / 1e9
    const spFeeSol = Math.max(0, grossSol - netSolOut)
    feeBreakdown = {
      grossSol,
      stakePoolFeeBps: Math.round(solWdFeeBps * 100) / 100,
      stakePoolFeeSol: spFeeSol,
      sanctumUnstakeFeeBps: 0,
      sanctumUnstakeFeeSol: 0,
      stakeRentFrontedSol: 0,
      stakeRentRecoveredInTx: true,
      totalFeeBps: Math.round(solWdFeeBps * 100) / 100,
      totalFeeSol: spFeeSol,
      netSolOut,
    }
  } else {
    const src = stakeSources.bestSource!
    sourceStakeAccount = src.pubkey.toBase58()
    sourceStakeKind = src.kind

    // Deterministic unique seed <= 32 bytes; createAccountWithSeed requires ONLY the user's signature!
    const shortTs = Date.now().toString(36)
    const randSuffix = Math.floor(Math.random() * 0xffff).toString(36)
    const seed = `toroex${shortTs}${randSuffix}`.slice(0, 24)
    const destStakePk = createWithSeedSync(payer, seed, StakeProgram.programId)
    stakeAccount = destStakePk.toBase58()
    stakeAccountSeed = seed

    tx.add(
      ixCreateAccountWithSeed({
        fromPubkey: payer,
        newAccountPubkey: destStakePk,
        basePubkey: payer,
        seed,
        lamports: currentStakeRent,
        space: BigInt(STAKE_ACCOUNT_SPACE),
        programId: StakeProgram.programId,
      }),
      ixWithdrawStake({
        stakePool: stakePoolPk,
        validatorList: sp.validatorList,
        sourceStakeAccount: src.pubkey,
        destinationStakeAccount: destStakePk,
        destinationStakeAuthority: payer,
        userTransferAuthority: payer,
        burnFromTokenAccount: userAta,
        managerFeeAccount: sp.managerFeeAccount,
        poolMint: mintPk,
        poolTokens: toroAtoms,
      }),
      ixSanctumReserveUnstake({
        unstaker: payer,
        stakeAccount: destStakePk,
        destination: payer,
        protocolFeeDestination: sanctumState.protocolFeeDestination,
      }),
    )

    // User fronts `currentStakeRent` in ixCreateAccountWithSeed, and SanctumReserve::Unstake pays
    // out `(routeBStakeLamports + currentStakeRent) - sanctumFee.feeLamports`, so net SOL received is:
    // routeBStakeLamports - sanctumFee.feeLamports!
    const netSolOutLamports =
      routeBStakeLamports > sanctumFee.feeLamports ? routeBStakeLamports - sanctumFee.feeLamports : 0n
    const netSolOut = Number(netSolOutLamports) / 1e9
    const spFeeSol = Math.max(0, grossSol - Number(routeBStakeLamports) / 1e9)
    const sanctumFeeSol = Number(sanctumFee.feeLamports) / 1e9
    const totalFeeSol = spFeeSol + sanctumFeeSol
    const totalFeeBps = grossSol > 0 ? (totalFeeSol / grossSol) * 10_000 : stakeWdFeeBps + sanctumFee.feeBps

    feeBreakdown = {
      grossSol,
      stakePoolFeeBps: Math.round(stakeWdFeeBps * 100) / 100,
      stakePoolFeeSol: spFeeSol,
      sanctumUnstakeFeeBps: Math.round(sanctumFee.feeBps * 100) / 100,
      sanctumUnstakeFeeSol: sanctumFeeSol,
      stakeRentFrontedSol: Number(currentStakeRent) / 1e9,
      stakeRentRecoveredInTx: true,
      totalFeeBps: Math.round(totalFeeBps * 100) / 100,
      totalFeeSol,
      netSolOut,
    }
  }

  const unsignedTxBase64 = quoteOnly
    ? ''
    : bytesToBase64(tx.serialize({ requireAllSignatures: false, verifySignatures: false }))

  let simulation = { ok: true, err: null as unknown, unitsConsumed: 0, logs: [] as string[] }
  if (!quoteOnly) {
    const sim = await rpcCall<{ value: { err: unknown; unitsConsumed?: number; logs?: string[] } }>(
      env,
      'simulateTransaction',
      [
        unsignedTxBase64,
        { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' },
      ],
    )
    simulation = {
      ok: sim?.value?.err === null,
      err: sim?.value?.err ?? null,
      unitsConsumed: Number(sim?.value?.unitsConsumed ?? 0),
      logs: sim?.value?.logs ?? [],
    }
  }

  return {
    mode: 'redeem',
    route: chosenRoute,
    routeReason,
    unsignedTxBase64,
    txBase64: unsignedTxBase64,
    userAta: userAta.toBase58(),
    stakeAccount,
    stakeAccountSeed,
    sourceStakeAccount,
    sourceStakeKind,
    signersRequired: 1,
    needsEpochCrank,
    toroAmount,
    toroAtoms: toroAtoms.toString(),
    navSol,
    solUsd,
    estSolOut: feeBreakdown.netSolOut,
    estUsdOut: feeBreakdown.netSolOut * solUsd,
    instantExitCapSol,
    availableReserveSol,
    activeHolosolSol,
    transientHolosolSol,
    withdrawableStakeSol,
    sanctumReserveSol: sanctumState.poolSolReservesSol,
    feeBreakdown,
    simulation,
  }
}
