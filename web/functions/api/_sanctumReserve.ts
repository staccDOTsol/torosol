// Pure zero-dependency Cloudflare Worker helpers for 2-Way Infinite-Size Instant Exit:
//   Route A: SP12tWFx::WithdrawSol (direct from toroSOL StakePool ReserveStake)
//   Route B: SystemProgram::CreateAccountWithSeed + SP12tWFx::WithdrawStake + SanctumReserve::Unstake
//            (1 atomic tx, 1 user wallet signature, backed by Sanctum Reserve's 620k+ SOL liquidity!)

import { derive } from '../../src/lib/nullable'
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
  computeLiquidReserveLamports,
  concatBytes,
  deriveAta,
  deriveTransientStakeAccount,
  deriveValidatorStakeAccount,
  deriveWithdrawAuthority,
  fetchSolUsd,
  ixDepositSol,
  LEGACY_STAKE_RENT_LAMPORTS,
  parseStakePool,
  parseValidatorList,
  readU32LE,
  readU64LE,
  RESERVE_SAFETY_CUSHION_LAMPORTS,
  rpcCall,
  writeU32LE,
  writeU64LE,
  type ParsedStakePool,
  type ParsedValidatorInfo,
  type WorkerEnv,
} from './_shared'

// ---------------------------------------------------------------------------
// Verified Mainnet Constants - Sanctum Reserve Pool (`unpXTU2N...`)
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
export { LEGACY_STAKE_RENT_LAMPORTS, RESERVE_SAFETY_CUSHION_LAMPORTS }
export const MIN_VALIDATOR_STAKE_LAMPORTS = MIN_DELEGATION_LAMPORTS + LEGACY_STAKE_RENT_LAMPORTS
export const ROUTE_B_MIN_SOL_OUT_LAMPORTS = 1_010_000_000n // 1.01 SOL safe margin above 1.00 SOL Stake Split min
export const ROUTE_C_BRIDGE_TARGET_GROSS_LAMPORTS = 1_022_000_000n // ensures >= 1.015 SOL after 0.50% stake withdrawal fee

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type InstantExitRoute =
  | 'reserve_stake'
  | 'sanctum_reserve_atomic'
  | 'orca_jup_instant'
  | 'sanctum_bridge_atomic'
export type SourceStakeKind = 'reserve' | 'validator_active' | 'validator_transient' | 'dex_orca_jup'

export interface PoolFeeRatio {
  numerator: bigint
  denominator: bigint
}

export interface ParsedStakePoolFees {
  preferredWithdrawValidator: PublicKey | null
  solWithdrawAuthority: PublicKey | null
  solDepositAuthority: PublicKey | null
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
  routeLabel: string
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
  solUsd: number | null
  estSolOut: number
  estUsdOut: number | null
  instantExitCapSol: number
  availableReserveSol: number
  activeHolosolSol: number
  transientHolosolSol: number
  withdrawableStakeSol: number
  sanctumReserveSol: number
  bridgeTopUpSol?: number
  bridgeNeedsSolBalance?: number | null
  dexRouteLabels?: string[]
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
  const readOptPubkey = (): PublicKey | null => {
    const tag = d[off++]
    if (tag === 0) return null
    if (tag !== 1) throw new Error('Invalid stake pool authority tag')
    const value = new PublicKey(d.slice(off, off + 32))
    off += 32
    return value
  }
  skipFutureFee() // next_epoch_fee
  readOptPubkey() // preferred_deposit_validator
  const preferredWithdrawValidator = readOptPubkey()
  const stakeDepositFee = readFee(off)
  off += 16
  const stakeWithdrawalFee = readFee(off)
  off += 16
  skipFutureFee() // next_stake_withdrawal_fee
  off += 1 // stake_referral_fee
  const solDepositAuthority = readOptPubkey()
  const solDepositFee = readFee(off)
  off += 16
  off += 1 // sol_referral_fee
  const solWithdrawAuthority = readOptPubkey()
  const solWithdrawalFee = readFee(off)

  return {
    solDepositAuthority, solWithdrawAuthority, preferredWithdrawValidator,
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
  const feeTokens = (tokens * fee.numerator + fee.denominator - 1n) / fee.denominator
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
 * Mirrors FeeEnum::apply and SPL PreciseNumber rounding at each operation.
 */
export function estimateSanctumUnstakeFee(
  state: ParsedSanctumReserveState,
  stakeTotalLamports: bigint,
): { feeLamports: bigint; feeBps: number } {
  if (stakeTotalLamports <= 0n) return { feeLamports: 0n, feeBps: 0 }
  const one = 1_000_000_000_000n
  const div = (x: bigint, y: bigint) => (x * one + one / 2n) / y
  const mul = (x: bigint, y: bigint) => (x * y + one / 2n) / one
  const maxRatio = div(state.maxLiqNum * one, state.maxLiqDen * one)
  let ratio = maxRatio
  if (state.feeKind === 'liquidity_linear') {
    const zeroRatio = div(state.zeroLiqNum * one, state.zeroLiqDen * one)
    const slopeNumerator = zeroRatio - maxRatio
    if (slopeNumerator <= 0n) throw new Error('Invalid Sanctum liquidity fee slope')
    const liquidity = (state.poolSolReservesLamports + state.incomingStakeLamports) * one
    const numerator = div(mul(liquidity, maxRatio), slopeNumerator) + (state.incomingStakeLamports + stakeTotalLamports) * one
    const denominator = div(liquidity, slopeNumerator) + stakeTotalLamports * one
    ratio = div(numerator, denominator)
  }
  const feeLamports = (stakeTotalLamports * ratio + one - 1n) / one
  return { feeLamports, feeBps: Number(ratio) * 10_000 / Number(one) }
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
 * StakePoolInstruction::WithdrawSol (variant 16) - Route A instant exit from ReserveStake.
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
 * StakePoolInstruction::WithdrawStake (variant 10) - splits stake from VSA or TSA into user's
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
 * SanctumReserve::Unstake (`unpXTU2N...`, global:unstake) - instantly liquidates user's stake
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

export function selectWithdrawStakeSource(
  stakePoolPk: PublicKey,
  validators: ParsedValidatorInfo[],
  preferredVote: PublicKey | null,
  lamportsPerToken: bigint,
  currentRent: bigint,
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

  const rent = currentRent > LEGACY_STAKE_RENT_LAMPORTS ? currentRent : LEGACY_STAKE_RENT_LAMPORTS
  const minimumStake = MIN_DELEGATION_LAMPORTS + rent
  const threshold = minimumStake + lamportsPerToken
  const hasActive = validators.some(v => v.activeStakeLamports > threshold)
  const preferred = preferredVote && validators.find(v => v.voteAccount.equals(preferredVote))
  for (const v of validators) {
    if (v.voteAccount.toBase58() === ADDR.HOLOSOL_VOTE) {
      activeHolosolLamports += v.activeStakeLamports
      transientHolosolLamports += v.transientStakeLamports
    }

    if (v.status !== 0 || (preferredVote && !preferred)) continue
    if (preferred && preferred.activeStakeLamports > threshold && !v.voteAccount.equals(preferred.voteAccount)) continue

    // Active VSA can fund a WithdrawStake split only if it retains >= MIN_VALIDATOR_STAKE_LAMPORTS
    // AND can deliver >= MIN_DELEGATION_LAMPORTS to the destination stake account!
    if (v.activeStakeLamports >= minimumStake + MIN_DELEGATION_LAMPORTS) {
      const withdrawable = v.activeStakeLamports - minimumStake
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
    if (v.transientStakeLamports >= minimumStake + MIN_DELEGATION_LAMPORTS) {
      const withdrawable = v.transientStakeLamports - minimumStake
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
  const bestSource = hasActive ? bestActive : bestTransient
  return {
    bestSource,
    activeHolosolLamports,
    transientHolosolLamports,
    withdrawableStakeLamports: bestSource?.withdrawableLamports ?? 0n,
  }
}

const REDEEM_UNIT_PRICE = 4_000
const LIQUID_RESERVE_UNITS = 120_000
const UNSTAKE_UNITS = 320_000

function priorityFee(units: number): bigint {
  return (BigInt(units) * BigInt(REDEEM_UNIT_PRICE) + 999_999n) / 1_000_000n
}

export function preferLiquidReserve(netLiquid: bigint | null, netUnstake: bigint | null): boolean {
  // Both transactions require the same single base signature fee.
  return netLiquid !== null && (netUnstake === null ||
    netLiquid - priorityFee(LIQUID_RESERVE_UNITS) >= netUnstake - priorityFee(UNSTAKE_UNITS))
}

interface JupiterRouteQuote {
  rawQuote: any
  outLamports: bigint
  outSol: number
  routeLabels: string[]
  priceImpactPct: number
}

async function fetchJupiterMidSizeQuote(toroAtoms: bigint): Promise<JupiterRouteQuote | null> {
  try {
    const qUrl =
      `https://lite-api.jup.ag/swap/v1/quote` +
      `?inputMint=${ADDR.TORO_MINT}` +
      `&outputMint=${ADDR.WSOL_MINT}` +
      `&amount=${toroAtoms.toString()}` +
      `&slippageBps=200`
    const res = await fetch(qUrl, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(5500),
    })
    if (!res.ok) return null
    const rawQuote = (await res.json()) as any
    const outStr = String(rawQuote?.outAmount ?? '')
    if (!/^\d+$/.test(outStr)) return null
    const outLamports = BigInt(outStr)
    if (outLamports <= 0n) return null
    const routeLabels: string[] = (rawQuote?.routePlan ?? []).map((p: any) => {
      const label = p?.swapInfo?.label || 'Orca'
      const key = typeof p?.swapInfo?.ammKey === 'string' ? p.swapInfo.ammKey.slice(0, 8) : ''
      const pct = Number(p?.percent ?? 100)
      return key ? `${label}:${key} (${pct}%)` : `${label} (${pct}%)`
    })
    const priceImpactPct = Number(rawQuote?.priceImpactPct ?? 0)
    return {
      rawQuote,
      outLamports,
      outSol: Number(outLamports) / 1e9,
      routeLabels: routeLabels.length > 0 ? routeLabels : ['Orca Whirlpool'],
      priceImpactPct: Number.isFinite(priceImpactPct) ? priceImpactPct : 0,
    }
  } catch {
    return null
  }
}

async function buildJupiterSwapTx(rawQuote: any, payerStr: string): Promise<string | null> {
  try {
    const res = await fetch('https://lite-api.jup.ag/swap/v1/swap', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        quoteResponse: rawQuote,
        userPublicKey: payerStr,
        wrapAndUnwrapSol: true,
        dynamicComputeUnitLimit: true,
        prioritizationFeeLamports: 10_000,
      }),
      signal: AbortSignal.timeout(6500),
    })
    if (!res.ok) return null
    const j = (await res.json()) as { swapTransaction?: string }
    return typeof j?.swapTransaction === 'string' && j.swapTransaction.length > 0 ? j.swapTransaction : null
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------
// Main 3-Way Zero-Dead-Zone Infinite-Size Instant Exit Router (`handlePrepareRedeem`)
//   Route A: ReserveStake WithdrawSol (<= liquidReserveSol)
//   Route B: Sanctum Reserve 1-tx Atomic (>= 1.01 SOL up to withdrawableStakeSol / 620k+ SOL)
//   Route C: Mid-Size (liquidReserveSol < out < 1.01 SOL):
//            C1: Orca/Jupiter 1-tx Instant Swap (0 fronted SOL, often +bonus vs NAV!)
//            C2: Sanctum 1-tx Atomic Top-Up Bridge (DepositSol + WithdrawStake + Sanctum Unstake, 0 DEX needed!)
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

  const [multiAccs, epochInfo, stakeRentResp, bhRes, solUsd, recordRentResp] = await Promise.all([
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
          payer.toBase58(),
        ],
        { encoding: 'base64', commitment: 'confirmed' },
      ],
    ),
    rpcCall<{ epoch: number }>(env, 'getEpochInfo', [{ commitment: 'confirmed' }]),
    rpcCall<number>(env, 'getMinimumBalanceForRentExemption', [STAKE_ACCOUNT_SPACE]).catch(
      () => Number(LEGACY_STAKE_RENT_LAMPORTS),
    ),
    rpcCall<{ value: { blockhash: string } }>(env, 'getLatestBlockhash', [{ commitment: 'confirmed' }]),
    fetchSolUsd(env).catch(() => null),
    rpcCall<number>(env, 'getMinimumBalanceForRentExemption', [16]).catch(() => null),
  ])

  const accs = multiAccs?.value ?? []
  if (!accs[0]?.data?.[0]) throw new Error('StakePool account not found')
  if (!accs[1]?.data?.[0]) throw new Error('ValidatorList account not found')
  if (!accs[2]) throw new Error('ReserveStake account not found')

  const spBytes = base64ToBytes(accs[0].data[0])
  const sp: ParsedStakePool = parseStakePool(spBytes)
  const spFees = parseStakePoolFees(spBytes)
  const listBytes = base64ToBytes(accs[1].data[0])
  if (spBytes[0] !== 1 || listBytes.length < 9 || listBytes[0] !== 2 ||
      listBytes.length < 9 + readU32LE(listBytes, 5) * 73) throw new Error('Incomplete stake pool snapshot')
  const validators = parseValidatorList(listBytes)
  if (sp.lastUpdateEpoch !== epochInfo.epoch || validators.some(v => v.lastUpdateEpoch !== BigInt(epochInfo.epoch))) {
    throw new Error('Stake pool balances need an epoch refresh before this exit can be quoted')
  }

  const currentStakeRent = BigInt(Math.max(1_000_000, Math.round(Number(stakeRentResp))))
  const reserveBytes = accs[2].data?.[0] ? base64ToBytes(accs[2].data[0]) : null
  const reserveLamports = BigInt(Math.round(Number(accs[2].lamports ?? 0)))
  const availableReserveLamports = computeLiquidReserveLamports(reserveLamports, reserveBytes, currentStakeRent)
  const payerSolLamports = BigInt(Math.round(Number(accs[8]?.lamports ?? 0)))

  // Verify user balance when building a live signable tx
  const userAtaBytes = accs[3]?.data?.[0] ? base64ToBytes(accs[3].data[0]) : null
  const userBalanceAtoms = userAtaBytes && userAtaBytes.length >= 72 ? readU64LE(userAtaBytes, 64) : 0n
  if (!quoteOnly && userBalanceAtoms < toroAtoms) {
    throw new Error(
      `Insufficient toroSOL balance: have ${(Number(userBalanceAtoms) / 1e9).toFixed(6)}, requested ${toroAmount.toFixed(6)}`,
    )
  }

  // Parse Sanctum Reserve live liquidity & fee curve
  const feeData = accs[6]?.data?.[0] ? base64ToBytes(accs[6].data[0]) : null
  const poolData = accs[4]?.data?.[0] ? base64ToBytes(accs[4].data[0]) : null
  const protocolFeeData = accs[7]?.data?.[0] ? base64ToBytes(accs[7].data[0]) : null
  const feeDataPresent = !!feeData && ((feeData[8] === 0 && feeData.length >= 25) ||
    (feeData[8] === 1 && feeData.length >= 41))
  const reserveReady = !!poolData && poolData.length >= 80 && !!protocolFeeData &&
    protocolFeeData.length >= 88 && feeDataPresent && !!accs[5] && recordRentResp !== null
  const reserveBalance = BigInt(accs[5]?.lamports ?? 0)
  const recordRent = BigInt(recordRentResp ?? 0)
  const spendableReserve = reserveBalance > recordRent ? reserveBalance - recordRent : 0n
  const sanctumState = parseSanctumReserveAccounts({
    poolData, reservesLamports: spendableReserve, feeData, protocolFeeData,
  })

  // Select best SPL StakePool WithdrawStake source (VSA active first, then TSA transient)
  if (sp.poolTokenSupply === 0n || sp.totalLamports === 0n) throw new Error('Empty stake pool')
  const lamportsPerToken = (sp.totalLamports + sp.poolTokenSupply - 1n) / sp.poolTokenSupply
  const stakeSources = selectWithdrawStakeSource(stakePoolPk, validators, spFees.preferredWithdrawValidator, lamportsPerToken, currentStakeRent)

  const navSol = sp.navSol
  const grossSolLamports =
    sp.poolTokenSupply > 0n ? (toroAtoms * sp.totalLamports) / sp.poolTokenSupply : toroAtoms
  const grossSol = Number(grossSolLamports) / 1e9

  // Compute Route A (WithdrawSol) post-fee SOL out
  const managerFeeWaived = payerStr.length > 0 && userAta.equals(sp.managerFeeAccount)
  const solWdFeeBps = managerFeeWaived ? 0 : feeRatioToBps(spFees.solWithdrawalFee)
  const afterSolFeeTokens = managerFeeWaived ? toroAtoms : applyPoolFee(toroAtoms, spFees.solWithdrawalFee).afterFeeTokens
  const routeASolOutLamports =
    sp.poolTokenSupply > 0n ? (afterSolFeeTokens * sp.totalLamports) / sp.poolTokenSupply : afterSolFeeTokens

  // Compute Route B (WithdrawStake + SanctumReserve::Unstake) post-fee SOL out
  const stakeWdFeeBps = managerFeeWaived ? 0 : feeRatioToBps(spFees.stakeWithdrawalFee)
  const afterStakeFeeTokens = managerFeeWaived ? toroAtoms : applyPoolFee(toroAtoms, spFees.stakeWithdrawalFee).afterFeeTokens
  const routeBStakeLamports =
    sp.poolTokenSupply > 0n ? (afterStakeFeeTokens * sp.totalLamports) / sp.poolTokenSupply : afterStakeFeeTokens
  const stakeAccountTotalForUnstake = routeBStakeLamports + currentStakeRent
  const sanctumFee = reserveReady ? estimateSanctumUnstakeFee(sanctumState, stakeAccountTotalForUnstake) :
    { feeLamports: 0n, feeBps: 0 }
  const routeBNet = routeBStakeLamports - sanctumFee.feeLamports
  const protocolFeeDenominator = reserveReady ? readU64LE(protocolFeeData!, 80) : 0n
  const protocolFee = protocolFeeDenominator > 0n
    ? sanctumFee.feeLamports * readU64LE(protocolFeeData!, 72) / protocolFeeDenominator : 0n
  const reserveDebit = stakeAccountTotalForUnstake - sanctumFee.feeLamports + protocolFee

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

  const canUseRouteA = spFees.solWithdrawAuthority === null && routeASolOutLamports > 0n && routeASolOutLamports <= availableReserveLamports
  const canUseRouteB =
    reserveReady && protocolFeeDenominator > 0n && routeBNet > 0n && reserveDebit <= spendableReserve &&
    (!payerStr || payerSolLamports >= currentStakeRent + 5_000n + priorityFee(UNSTAKE_UNITS)) &&
    stakeSources.bestSource !== null &&
    routeBStakeLamports >= ROUTE_B_MIN_SOL_OUT_LAMPORTS &&
    routeBStakeLamports <= stakeSources.withdrawableStakeLamports
  const isMidSizeGap =
    !canUseRouteA && routeBStakeLamports < ROUTE_B_MIN_SOL_OUT_LAMPORTS
  const canUseBridgeRouteC2 =
    reserveReady && spFees.solDepositAuthority === null && ROUTE_C_BRIDGE_TARGET_GROSS_LAMPORTS + currentStakeRent <= spendableReserve &&
    stakeSources.bestSource !== null &&
    routeBCapLamports >= ROUTE_C_BRIDGE_TARGET_GROSS_LAMPORTS &&
    grossSolLamports > 0n &&
    grossSolLamports < ROUTE_C_BRIDGE_TARGET_GROSS_LAMPORTS

  interface PreparedJupiterExit {
    quote: JupiterRouteQuote
    swapBase64: string
    sim: { ok: boolean; err: unknown; unitsConsumed: number; logs: string[] }
  }

  let chosenRoute: InstantExitRoute
  let routeLabel: string
  let routeReason: string
  let preparedJup: PreparedJupiterExit | null = null

  const tryPrepareJupiter = async (): Promise<PreparedJupiterExit | null> => {
    const q = await fetchJupiterMidSizeQuote(toroAtoms)
    if (!q || q.outSol < grossSol * 0.9) return null
    if (quoteOnly) {
      return { quote: q, swapBase64: '', sim: { ok: true, err: null, unitsConsumed: 0, logs: [] } }
    }
    const swapB64 = await buildJupiterSwapTx(q.rawQuote, payer.toBase58())
    if (!swapB64) return null
    const sim = await rpcCall<{ value: { err: unknown; unitsConsumed?: number; logs?: string[] } }>(
      env,
      'simulateTransaction',
      [swapB64, { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' }],
    )
    if (sim?.value?.err !== null) return null
    return {
      quote: q,
      swapBase64: swapB64,
      sim: {
        ok: true,
        err: null,
        unitsConsumed: Number(sim?.value?.unitsConsumed ?? 0),
        logs: sim?.value?.logs ?? [],
      },
    }
  }

  if (preferredRoute === 'reserve_stake') {
    if (!canUseRouteA) {
      if (spFees.solWithdrawAuthority) throw new Error('The pool requires an additional authority for WithdrawSol')
      throw new Error(
        `Requested ${(Number(routeASolOutLamports) / 1e9).toFixed(4)} SOL exceeds liquid ReserveStake (${availableReserveSol.toFixed(4)} SOL). Switch to auto routing for 1-click instant exit.`,
      )
    }
    chosenRoute = 'reserve_stake'
    routeLabel = 'RESERVE STAKE (INSTANT)'
    routeReason = 'Direct SP12tWFx::WithdrawSol from liquid ReserveStake (preferred)'
  } else if (preferredRoute === 'sanctum_reserve_atomic') {
    if (!canUseRouteB) {
      throw new Error(
        `Sanctum Reserve direct route requires 1.01..${withdrawableStakeSol.toFixed(4)} SOL stake exit (requested ${(Number(routeBStakeLamports) / 1e9).toFixed(4)} SOL).`,
      )
    }
    chosenRoute = 'sanctum_reserve_atomic'
    routeLabel = `SANCTUM RESERVE ${Math.floor(sanctumState.poolSolReservesSol / 1000)}k+ SOL (1-TX ATOMIC)`
    routeReason = `1-tx atomic WithdrawStake (${stakeSources.bestSource!.kind}) + Sanctum Reserve Unstake (preferred)`
  } else if (preferredRoute === 'orca_jup_instant') {
    preparedJup = await tryPrepareJupiter()
    if (!preparedJup) {
      throw new Error('Orca/Jupiter DEX depth is momentarily refilling for this size. Switch to auto routing.')
    }
    chosenRoute = 'orca_jup_instant'
    routeLabel = 'ROUTE C · ORCA/JUP INSTANT (MID-SIZE)'
    routeReason = `1-tx direct DEX exit via ${preparedJup.quote.routeLabels.join(' + ')}`
  } else if (preferredRoute === 'sanctum_bridge_atomic') {
    if (!canUseBridgeRouteC2) {
      throw new Error('Sanctum 1-tx atomic bridge requires mid-size exit (< 1.02 SOL) and >= 1.03 SOL withdrawable stake.')
    }
    chosenRoute = 'sanctum_bridge_atomic'
    routeLabel = 'ROUTE C · SANCTUM 1-TX BRIDGE (MID-SIZE)'
    routeReason = '1-tx atomic DepositSol + WithdrawStake + Sanctum Reserve Unstake (preferred)'
  } else {
    // Compare the user's proceeds after pool and unstake fees; the temporary stake rent is returned.
    if (preferLiquidReserve(canUseRouteA ? routeASolOutLamports : null, canUseRouteB ? routeBNet : null)) {
      chosenRoute = 'reserve_stake'
      routeLabel = 'RESERVE STAKE (INSTANT)'
      routeReason = `Fits inside liquid ReserveStake (${availableReserveSol.toFixed(4)} SOL available) -> zero Sanctum unstake fee`
    } else if (canUseRouteB) {
      chosenRoute = 'sanctum_reserve_atomic'
      routeLabel = `SANCTUM RESERVE ${Math.floor(sanctumState.poolSolReservesSol / 1000)}k+ SOL (1-TX ATOMIC)`
      routeReason = `Routed atomically via SP12tWFx::WithdrawStake (${stakeSources.bestSource!.kind}) + Sanctum Reserve (${Math.round(sanctumState.poolSolReservesSol).toLocaleString()} SOL liquid)`
    } else if (isMidSizeGap) {
      // Mid-size exit (liquidReserveSol < out < 1.01 SOL): try Orca/Jup first (0 fronted SOL, often +bonus over NAV!),
      // then auto-fallback to 1-tx Atomic Sanctum Bridge (0 DEX liquidity needed)!
      preparedJup = await tryPrepareJupiter()
      if (preparedJup) {
        chosenRoute = 'orca_jup_instant'
        routeLabel = 'ROUTE C · ORCA/JUP INSTANT (MID-SIZE)'
        routeReason = `1-tx direct Orca/Jupiter exit via ${preparedJup.quote.routeLabels.join(' + ')} (0 SOL bridge needed)`
      } else if (canUseBridgeRouteC2) {
        chosenRoute = 'sanctum_bridge_atomic'
        routeLabel = 'ROUTE C · SANCTUM 1-TX BRIDGE (MID-SIZE)'
        routeReason = `1-tx atomic DepositSol + WithdrawStake (${stakeSources.bestSource!.kind}) + Sanctum Reserve Unstake (zero DEX dependency)`
      } else {
        throw new Error(
          `Mid-size exit (${(Number(routeASolOutLamports) / 1e9).toFixed(4)} SOL) has no live DEX quote and insufficient stake backing (${withdrawableStakeSol.toFixed(4)} SOL).`,
        )
      }
    } else {
      const reqSol = Number(routeASolOutLamports) / 1e9
      throw new Error(
        `Requested ${reqSol.toFixed(4)} SOL exceeds current single-route instant exit cap (ReserveStake: ${availableReserveSol.toFixed(4)} SOL, Sanctum Stake Route: ${withdrawableStakeSol.toFixed(4)} SOL).`,
      )
    }
  }


  // Fast return for Route C1 (Jupiter/Orca VersionedTransaction - already built & simulated!)
  if (chosenRoute === 'orca_jup_instant' && preparedJup) {
    const netSolOut = preparedJup.quote.outSol
    const totalFeeSol = grossSol - netSolOut
    const totalFeeBps = grossSol > 0 ? (totalFeeSol / grossSol) * 10_000 : 0
    const feeBreakdown: ExitFeeBreakdown = {
      grossSol,
      stakePoolFeeBps: 0,
      stakePoolFeeSol: 0,
      sanctumUnstakeFeeBps: 0,
      sanctumUnstakeFeeSol: 0,
      stakeRentFrontedSol: 0,
      stakeRentRecoveredInTx: true,
      totalFeeBps: Math.round(totalFeeBps * 100) / 100,
      totalFeeSol,
      netSolOut,
    }
    const txB64 = quoteOnly ? '' : preparedJup.swapBase64
    return {
      mode: 'redeem',
      route: 'orca_jup_instant',
      routeLabel,
      routeReason,
      unsignedTxBase64: txB64,
      txBase64: txB64,
      userAta: userAta.toBase58(),
      stakeAccount: null,
      stakeAccountSeed: null,
      sourceStakeAccount: ADDR.ORCA_SOL_POOL,
      sourceStakeKind: 'dex_orca_jup',
      signersRequired: 1,
      needsEpochCrank: false,
      toroAmount,
      toroAtoms: toroAtoms.toString(),
      navSol,
      solUsd,
      estSolOut: netSolOut,
      estUsdOut: derive([solUsd], (p) => netSolOut * p),
      instantExitCapSol,
      availableReserveSol,
      activeHolosolSol,
      transientHolosolSol,
      withdrawableStakeSol,
      sanctumReserveSol: sanctumState.poolSolReservesSol,
      dexRouteLabels: preparedJup.quote.routeLabels,
      feeBreakdown,
      simulation: preparedJup.sim,
    }
  }

  // Build atomic 1-signer legacy transaction (Route A, Route B, or Route C2)
  const tx = new Transaction({
    feePayer: payer,
    recentBlockhash: bhRes.value.blockhash,
  })

  tx.add(
    ComputeBudgetProgram.setComputeUnitLimit({
      units: chosenRoute === 'sanctum_bridge_atomic' ? 360_000 :
        chosenRoute === 'sanctum_reserve_atomic' ? UNSTAKE_UNITS : LIQUID_RESERVE_UNITS,
    }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: REDEEM_UNIT_PRICE }),
  )

  let stakeAccount: string | null = null
  let stakeAccountSeed: string | null = null
  let sourceStakeAccount: string
  let sourceStakeKind: SourceStakeKind
  let feeBreakdown: ExitFeeBreakdown
  let bridgeTopUpSol: number | undefined
  let bridgeNeedsSolBalance: number | null | undefined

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
  } else if (chosenRoute === 'sanctum_bridge_atomic') {
    const src = stakeSources.bestSource!
    sourceStakeAccount = src.pubkey.toBase58()
    sourceStakeKind = src.kind

    const topUpLamports =
      ROUTE_C_BRIDGE_TARGET_GROSS_LAMPORTS > grossSolLamports
        ? ROUTE_C_BRIDGE_TARGET_GROSS_LAMPORTS - grossSolLamports
        : 0n
    const requiredWalletSolLamports = topUpLamports + currentStakeRent + 5_000_000n
    bridgeTopUpSol = Number(topUpLamports) / 1e9

    if (payerStr && payerSolLamports < requiredWalletSolLamports) {
      bridgeNeedsSolBalance = Number(requiredWalletSolLamports) / 1e9
      if (!quoteOnly) {
        throw new Error(
          `Orca/Jupiter DEX depth is momentarily refilling; 1-tx Sanctum Atomic Bridge requires ${bridgeNeedsSolBalance.toFixed(3)} SOL temporary wallet balance (returned in same tx; wallet has ${(Number(payerSolLamports) / 1e9).toFixed(3)} SOL).`,
        )
      }
    } else {
      bridgeNeedsSolBalance = null
    }

    // Exact SPL StakePool DepositSol minted atoms (accounting for solDepositFee)
    const rawMintedTopUp = sp.totalLamports > 0n ? (topUpLamports * sp.poolTokenSupply) / sp.totalLamports : 0n
    const { afterFeeTokens: mintedTopUpAtoms } = applyPoolFee(rawMintedTopUp, spFees.solDepositFee)
    const totalWithdrawAtoms = toroAtoms + mintedTopUpAtoms
    const postDepositLamports = sp.totalLamports + topUpLamports
    const postDepositSupply = sp.poolTokenSupply + rawMintedTopUp
    const afterBridgeFeeTokens = managerFeeWaived ? totalWithdrawAtoms : applyPoolFee(totalWithdrawAtoms, spFees.stakeWithdrawalFee).afterFeeTokens
    const bridgeStakeLamports =
      postDepositSupply > 0n ? (afterBridgeFeeTokens * postDepositLamports) / postDepositSupply : 0n
    const bridgeSanctumFee = estimateSanctumUnstakeFee(sanctumState, bridgeStakeLamports + currentStakeRent)

    const shortTs = Date.now().toString(36)
    const randSuffix = Math.floor(Math.random() * 0xffff).toString(36)
    const seed = `torobrg${shortTs}${randSuffix}`.slice(0, 24)
    const destStakePk = createWithSeedSync(payer, seed, StakeProgram.programId)
    stakeAccount = destStakePk.toBase58()
    stakeAccountSeed = seed

    tx.add(
      ixDepositSol({
        stakePool: stakePoolPk,
        reserveStake: sp.reserveStake,
        funder: payer,
        destinationTokenAccount: userAta,
        managerFeeAccount: sp.managerFeeAccount,
        referrerTokenAccount: sp.managerFeeAccount,
        poolMint: mintPk,
        lamports: topUpLamports,
      }),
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
        poolTokens: totalWithdrawAtoms,
      }),
      ixSanctumReserveUnstake({
        unstaker: payer,
        stakeAccount: destStakePk,
        destination: payer,
        protocolFeeDestination: sanctumState.protocolFeeDestination,
      }),
    )

    // Net SOL gained by user = bridgeStakeLamports - bridgeSanctumFee - topUpLamports
    // (currentStakeRent fronted in createAccountWithSeed is returned inside SanctumReserve::Unstake)
    const totalOutBeforeTopUp =
      bridgeStakeLamports > bridgeSanctumFee.feeLamports ? bridgeStakeLamports - bridgeSanctumFee.feeLamports : 0n
    const netSolOutLamports = totalOutBeforeTopUp > topUpLamports ? totalOutBeforeTopUp - topUpLamports : 0n
    const netSolOut = Number(netSolOutLamports) / 1e9
    const sanctumFeeSol = Number(bridgeSanctumFee.feeLamports) / 1e9
    const totalFeeSol = Math.max(0, grossSol - netSolOut)
    const spFeeSol = Math.max(0, totalFeeSol - sanctumFeeSol)
    const totalFeeBps = grossSol > 0 ? (totalFeeSol / grossSol) * 10_000 : stakeWdFeeBps + bridgeSanctumFee.feeBps

    feeBreakdown = {
      grossSol,
      stakePoolFeeBps: Math.round((spFeeSol / Math.max(1e-9, grossSol)) * 10_000 * 100) / 100,
      stakePoolFeeSol: spFeeSol,
      sanctumUnstakeFeeBps: Math.round((sanctumFeeSol / Math.max(1e-9, grossSol)) * 10_000 * 100) / 100,
      sanctumUnstakeFeeSol: sanctumFeeSol,
      stakeRentFrontedSol: Number(currentStakeRent) / 1e9,
      stakeRentRecoveredInTx: true,
      totalFeeBps: Math.round(totalFeeBps * 100) / 100,
      totalFeeSol,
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
    routeLabel,
    routeReason,
    unsignedTxBase64,
    txBase64: unsignedTxBase64,
    userAta: userAta.toBase58(),
    stakeAccount,
    stakeAccountSeed,
    sourceStakeAccount,
    sourceStakeKind,
    signersRequired: 1,
    needsEpochCrank: false,
    toroAmount,
    toroAtoms: toroAtoms.toString(),
    navSol,
    solUsd,
    estSolOut: feeBreakdown.netSolOut,
    estUsdOut: derive([solUsd], (p) => feeBreakdown.netSolOut * p),
    instantExitCapSol,
    availableReserveSol,
    activeHolosolSol,
    transientHolosolSol,
    withdrawableStakeSol,
    sanctumReserveSol: sanctumState.poolSolReservesSol,
    ...(bridgeTopUpSol !== undefined ? { bridgeTopUpSol } : {}),
    ...(bridgeNeedsSolBalance !== undefined ? { bridgeNeedsSolBalance } : {}),
    feeBreakdown,
    simulation,
  }
}
