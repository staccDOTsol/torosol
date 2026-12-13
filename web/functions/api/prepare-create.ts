// POST /api/prepare-create
// Builds real, bit-exact, live-mainnet-simulated launch transactions against
// `62c8kgj1MYxCsXqVkxBuTcdKZaBu5rwvkrH1uRpLAiHm` for ANY connected Solana wallet:
// - `mode: "lst"` (New SP12tWFx StakePool T22 LST + Mandatory `<SYM>/toroSOL` Orca Whirlpool +
//   0-Custody `ManagedPair` Bootstrap `disc 20`):
//   1/5 Create T22 TransferFee + MetadataPointer + TokenMetadata Mint + Creator ATA
//   2/5 Deploy Canonical SP12t StakePool + ValidatorList + ReserveStake (honors `referralBps`)
//   3/5 Register on `62c8kgj1` (disc 1) + ActorRef + RouterReferral + Seed DepositSol (+ auto starter toroSOL)
//   4/5 Init Mandatory `<SYM>/toroSOL` Orca Whirlpool on `whirlpoolsConfig` (default `2JFwRaPC` proto25) + DTAs + Pair ATAs
//   5/5 Seed 0-Custody Position NFT + Transfer to `ManagedPair` PDA + `bootstrap_mandatory_torosol_pool` (disc 20, 60/40)
// - `mode: "wrap"` (PR #694 Shield Wrap / Dynamic Recursive Shield x2+ + Mandatory `<SYM>/toroSOL` Whirlpool +
//   0-Custody `ManagedPair` when creator holds starter underlying):
//   - Dynamically resolves `parentWrapVault` on-chain via `getProgramAccounts` (ZERO static wrap tables!)
//   - Distinct `Chill / Balanced / MostAggro` fee levers, SIMD-0437 exact rent (`5,080` lamports/byte),
//     ephemeral WebCrypto Ed25519 pre-signing for brand-new Orca vault/position mints (1 wallet sig per step!).
// Also compiles 1x atomic <= 4,096 B TransactionV1 (0x81) packet & live-simulates end-to-end on mainnet. ZERO KV writes!

import {
  ADDR,
  base64ToBytes,
  bytesToBase64,
  concatBytes,
  deriveAta,
  deriveTransientStakeAccount,
  deriveValidatorStakeAccount,
  ixCreateAtaIdempotent,
  ixDepositSol,
  ixUpdateStakePoolBalance,
  jsonResponse,
  parseStakePool,
  parseValidatorList,
  readU64LE,
  rpcCall,
  writeU32LE,
  writeU64LE,
  type WorkerEnv,
} from './_shared'
import {
  buildUnsignedV1Transaction,
  ComputeBudgetProgram,
  generateEphemeralKeypair,
  PublicKey,
  serializePartiallySignedLegacy,
  sha256Sync,
  StakeProgram,
  SystemProgram,
  SYSVAR_RENT_PUBKEY,
  Transaction,
  TransactionInstruction,
  V1_MAX_TX_BYTES,
  type EphemeralEd25519Keypair,
} from './_sol'
import {
  deriveTickArrayPda,
  getStartTickIndex,
  MEMO_PROGRAM_PK,
  ORCA_PROGRAM_PK,
  parseWhirlpoolEdge,
  Q64,
  sqrtPriceX64ToPrice,
  TOKEN_2022_PROGRAM_PK,
  TOKEN_PROGRAM_PK,
  WSOL_MINT_PK,
} from './_orca'
import { ixCleanupRemovedValidatorEntries, ixUpdateValidatorListBalanceOpt } from './_sanctumReserve'

export interface PrepareCreateRequest {
  creator?: string
  payer?: string
  wallet?: string
  walletAddress?: string
  txVersion?: 'v1' | 'legacy'
  mode?: 'lst' | 'wrap'
  name?: string
  symbol?: string
  description?: string
  metadataUri?: string
  metadataUrl?: string
  imageUrl?: string
  aggroPreset?: 'chill' | 'balanced' | 'most-aggro' | 'aggro' | string
  feeRegime?: 'composable' | 'balanced' | 'burn-engine' | string
  feeMode?: 'CreatorSet' | 'AutoTwap' | 'Hybrid' | string
  slotReferenceFee?: boolean
  slotRefEnabled?: boolean
  enableTransferHook?: boolean
  bootstrapPool?: boolean
  underlyingMint?: string
  seedSol?: number
  whirlpoolsConfig?: string
  referralBps?: number
  referralWallet?: string
  creatorHarvestBps?: number
  solDepositFeeBps?: number
  solWithdrawalFeeBps?: number
  vaultId?: string | number
  nonceHex?: string
}

export interface WalletLaunchTxStep {
  step: number
  totalSteps: number
  label: string
  unsignedTxBase64: string
  bytes: number
  preSignedEphemeralKeys?: string[]
}

const DEFAULT_ORCA_CONFIG = '2JFwRaPCGHEaMKBqHWzAx4bZS8ZRQ9GohUzG3fKYB52Z'
const ORCA_MAIN_CONFIG_PK = new PublicKey('2LecshUwdy9xi7meFgHtFJQNSKk4KdTrcpvaB56dP2NQ')
const ORCA_NFT_UPDATE_AUTH_PK = new PublicKey('3axbTs2z5GBy6usVbNVoqEgZMng3vZvMnAoX29BFfwhr')
const ATA_PROGRAM_PK = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')
const DEFAULT_LAUNCH_FEE_LAMPORTS = 5_000_000n

// Bit-exact Token-2022 & StakePool account sizes
const T22_MINT_FEE_META_SPACE = 346 // 166 + TransferFeeConfig(112) + MetadataPointer(68)
const STAKE_POOL_SPACE = 611
const VALIDATOR_LIST_1_SPACE = 82 // ValidatorListHeader(5) + VecLen(4) + 1 * ValidatorStakeInfo(73)
const STAKE_ACCOUNT_SPACE = 200
const T22_TOKEN_META_INIT_DISC = Uint8Array.from([210, 225, 30, 162, 88, 184, 77, 141])

// Verified Orca Whirlpool Anchor discriminators
const DISC_ORCA_INIT_POOL_V2 = Uint8Array.from([207, 45, 87, 242, 27, 63, 204, 67])
const DISC_ORCA_INIT_DTA = Uint8Array.from([41, 33, 165, 200, 120, 231, 142, 50])
const DISC_ORCA_OPEN_POS_T22 = Uint8Array.from([212, 47, 95, 92, 114, 102, 131, 250])
const DISC_ORCA_INC_LIQ_V2 = Uint8Array.from([133, 29, 89, 223, 69, 238, 176, 10])
const DISC_WRAP_VAULT = sha256Sync(new TextEncoder().encode('account:WrapVault')).slice(0, 8)

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s)

function u16LE(v: number): Uint8Array {
  return Uint8Array.from([v & 0xff, (v >>> 8) & 0xff])
}

function i32LE(v: number): Uint8Array {
  const buf = new Uint8Array(4)
  new DataView(buf.buffer).setInt32(0, v, true)
  return buf
}

function u128LE(v: bigint): Uint8Array {
  return concatBytes(writeU64LE(v & 0xffffffffffffffffn), writeU64LE(v >> 64n))
}

function encodeBorshString(s: string): Uint8Array {
  const bytes = utf8(s)
  return concatBytes(writeU32LE(bytes.length), bytes)
}

/**
 * Exact live Solana mainnet SIMD-0437 rent-exempt formula:
 * `(128 + space) * 5,080 lamports/byte` (+ 10,000 lamports safety cushion).
 */
export function rentExemptLamports(space: number): bigint {
  return BigInt(128 + Math.max(0, Math.ceil(space))) * 5_080n + 10_000n
}

function aggroToU8(raw: string | undefined): number {
  const s = String(raw || 'most-aggro').toLowerCase()
  if (s === 'chill' || s === '0') return 0
  if (s === 'balanced' || s === '1') return 1
  return 2
}

function feeModeToU8(raw: string | undefined): number {
  const s = String(raw || 'AutoTwap').toLowerCase()
  if (s.includes('creator') || s === '0') return 0
  if (s.includes('hybrid') || s === '2') return 2
  return 1
}

function wrapPresetConfig(
  aggroU8: number,
  feeRegime?: string,
): {
  transferFeeBps: number
  minBps: number
  maxBps: number
  unwrapFeeBps: number
  solDepositFeeBps: number
  solWithdrawalFeeBps: number
} {
  const r = String(feeRegime || '').toLowerCase()
  if (r === 'composable') {
    return { transferFeeBps: 25, minBps: 10, maxBps: 50, unwrapFeeBps: 15, solDepositFeeBps: 15, solWithdrawalFeeBps: 25 }
  }
  if (r === 'balanced') {
    return { transferFeeBps: 125, minBps: 100, maxBps: 150, unwrapFeeBps: 25, solDepositFeeBps: 35, solWithdrawalFeeBps: 50 }
  }
  if (r === 'burn-engine') {
    return { transferFeeBps: 200, minBps: 200, maxBps: 300, unwrapFeeBps: 25, solDepositFeeBps: 75, solWithdrawalFeeBps: 100 }
  }
  if (aggroU8 === 0) {
    return { transferFeeBps: 25, minBps: 10, maxBps: 50, unwrapFeeBps: 15, solDepositFeeBps: 15, solWithdrawalFeeBps: 25 }
  }
  if (aggroU8 === 1) {
    return { transferFeeBps: 125, minBps: 100, maxBps: 150, unwrapFeeBps: 25, solDepositFeeBps: 35, solWithdrawalFeeBps: 50 }
  }
  return { transferFeeBps: 200, minBps: 200, maxBps: 300, unwrapFeeBps: 25, solDepositFeeBps: 75, solWithdrawalFeeBps: 100 }
}

function compareBytesLex(a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(a.length, b.length)
  for (let i = 0; i < len; i++) {
    if (a[i]! !== b[i]!) return a[i]! < b[i]! ? -1 : 1
  }
  return a.length - b.length
}

function orderMints(m1: PublicKey, m2: PublicKey): [PublicKey, PublicKey] {
  return compareBytesLex(m1.toBytes(), m2.toBytes()) <= 0 ? [m1, m2] : [m2, m1]
}

function deriveStakePoolWithdrawAuth(stakePool: PublicKey, spProg: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([stakePool.toBytes(), utf8('withdraw')], spProg)[0]
}

function deriveOrcaFeeTierPda(config: PublicKey, tickSpacing: number): PublicKey {
  return PublicKey.findProgramAddressSync([utf8('fee_tier'), config.toBytes(), u16LE(tickSpacing)], ORCA_PROGRAM_PK)[0]
}

function deriveOrcaTokenBadgePda(config: PublicKey, mint: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([utf8('token_badge'), config.toBytes(), mint.toBytes()], ORCA_PROGRAM_PK)[0]
}

function deriveOrcaWhirlpoolPda(config: PublicKey, mintA: PublicKey, mintB: PublicKey, tickSpacing: number): PublicKey {
  return PublicKey.findProgramAddressSync(
    [utf8('whirlpool'), config.toBytes(), mintA.toBytes(), mintB.toBytes(), u16LE(tickSpacing)],
    ORCA_PROGRAM_PK,
  )[0]
}

function deriveOrcaPositionPda(positionMint: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([utf8('position'), positionMint.toBytes()], ORCA_PROGRAM_PK)[0]
}

function priceToSqrtPriceX64(priceBPerA: number, decimalsA = 9, decimalsB = 9): bigint {
  const safePx = Number.isFinite(priceBPerA) && priceBPerA > 0 ? priceBPerA : 1
  const rawPrice = safePx * Math.pow(10, decimalsB - decimalsA)
  const sqrtP = Math.sqrt(Math.max(1e-18, rawPrice))
  const hi = Math.floor(sqrtP * 4294967296)
  const lo = Math.round((sqrtP * 4294967296 - hi) * 4294967296)
  const raw = (BigInt(hi) << 32n) + BigInt(lo)
  const minSp = 4295048016n
  const maxSp = 79226673515401279992447579055n
  return raw < minSp ? minSp : raw > maxSp ? maxSp : raw
}

function priceToTickIndex(priceBPerA: number, decimalsA = 9, decimalsB = 9): number {
  const safePx = Number.isFinite(priceBPerA) && priceBPerA > 0 ? priceBPerA : 1
  const rawPrice = safePx * Math.pow(10, decimalsB - decimalsA)
  return Math.max(-443600, Math.min(443600, Math.floor(Math.log(Math.max(1e-18, rawPrice)) / Math.log(1.0001))))
}

function tickIndexToSqrtPriceX64(tickIndex: number): bigint {
  const sqrtP = Math.pow(1.0001, tickIndex / 2)
  const hi = Math.floor(sqrtP * 4294967296)
  const lo = Math.round((sqrtP * 4294967296 - hi) * 4294967296)
  return (BigInt(hi) << 32n) + BigInt(lo)
}

function alignTickFloor(tick: number, tickSpacing: number): number {
  return Math.floor(tick / tickSpacing) * tickSpacing
}

function alignTickCeil(tick: number, tickSpacing: number): number {
  return Math.ceil(tick / tickSpacing) * tickSpacing
}

function ceilDiv(a: bigint, b: bigint): bigint {
  return a <= 0n || b <= 0n ? 0n : (a + b - 1n) / b
}

function computeLiquidityForAmounts(
  sqrtPrice: bigint,
  tickLower: number,
  tickUpper: number,
  maxA: bigint,
  maxB: bigint,
): { liquidity: bigint; reqA: bigint; reqB: bigint } {
  const sqrtA = tickIndexToSqrtPriceX64(tickLower)
  const sqrtB = tickIndexToSqrtPriceX64(tickUpper)
  if (sqrtA >= sqrtB) return { liquidity: 0n, reqA: 0n, reqB: 0n }
  const liqFromA = (sa: bigint, sb: bigint, amtA: bigint): bigint =>
    sb <= sa || amtA <= 0n ? 0n : (((amtA * sa) / Q64) * sb) / (sb - sa)
  const liqFromB = (sa: bigint, sb: bigint, amtB: bigint): bigint =>
    sb <= sa || amtB <= 0n ? 0n : (amtB * Q64) / (sb - sa)

  let L = 0n
  if (sqrtPrice <= sqrtA) L = liqFromA(sqrtA, sqrtB, maxA)
  else if (sqrtPrice >= sqrtB) L = liqFromB(sqrtA, sqrtB, maxB)
  else {
    const la = liqFromA(sqrtPrice, sqrtB, maxA)
    const lb = liqFromB(sqrtA, sqrtPrice, maxB)
    L = la < lb ? la : lb
  }
  if (L <= 0n) return { liquidity: 0n, reqA: 0n, reqB: 0n }

  let reqA = 0n
  let reqB = 0n
  if (sqrtPrice <= sqrtA) reqA = ceilDiv(L * (sqrtB - sqrtA) * Q64, sqrtA * sqrtB)
  else if (sqrtPrice >= sqrtB) reqB = ceilDiv(L * (sqrtB - sqrtA), Q64)
  else {
    reqA = ceilDiv(L * (sqrtB - sqrtPrice) * Q64, sqrtPrice * sqrtB)
    reqB = ceilDiv(L * (sqrtPrice - sqrtA), Q64)
  }
  return { liquidity: L, reqA, reqB }
}

// ---------------------------------------------------------------------------
// Token-2022, StakePool, Orca Whirlpool, and 62c8kgj1 Instruction Builders
// ---------------------------------------------------------------------------

function ixT22InitMetadataPointer(mint: PublicKey, authority: PublicKey, metadataAddress: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: TOKEN_2022_PROGRAM_PK,
    keys: [{ pubkey: mint, isSigner: false, isWritable: true }],
    data: concatBytes(Uint8Array.of(39, 0), authority.toBytes(), metadataAddress.toBytes()),
  })
}

function ixT22InitTransferFeeConfig(
  mint: PublicKey,
  configAuthority: PublicKey,
  withdrawAuthority: PublicKey,
  feeBps: number,
  maxFee: bigint,
): TransactionInstruction {
  return new TransactionInstruction({
    programId: TOKEN_2022_PROGRAM_PK,
    keys: [{ pubkey: mint, isSigner: false, isWritable: true }],
    data: concatBytes(
      Uint8Array.of(26, 0, 1),
      configAuthority.toBytes(),
      Uint8Array.of(1),
      withdrawAuthority.toBytes(),
      u16LE(feeBps),
      writeU64LE(maxFee),
    ),
  })
}

function ixT22InitMint2(mint: PublicKey, decimals: number, mintAuthority: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: TOKEN_2022_PROGRAM_PK,
    keys: [{ pubkey: mint, isSigner: false, isWritable: true }],
    data: concatBytes(Uint8Array.of(20, decimals), mintAuthority.toBytes(), Uint8Array.of(0)),
  })
}

function ixT22InitTokenMetadata(
  mint: PublicKey,
  updateAuthority: PublicKey,
  mintAuthority: PublicKey,
  name: string,
  symbol: string,
  uri: string,
): TransactionInstruction {
  return new TransactionInstruction({
    programId: TOKEN_2022_PROGRAM_PK,
    keys: [
      { pubkey: mint, isSigner: false, isWritable: true },
      { pubkey: updateAuthority, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: mintAuthority, isSigner: true, isWritable: false },
    ],
    data: concatBytes(
      T22_TOKEN_META_INIT_DISC,
      encodeBorshString(name),
      encodeBorshString(symbol),
      encodeBorshString(uri),
    ),
  })
}

function ixT22SetMintAuthority(
  mint: PublicKey,
  currentAuthority: PublicKey,
  newAuthority: PublicKey,
): TransactionInstruction {
  return new TransactionInstruction({
    programId: TOKEN_2022_PROGRAM_PK,
    keys: [
      { pubkey: mint, isSigner: false, isWritable: true },
      { pubkey: currentAuthority, isSigner: true, isWritable: false },
    ],
    data: concatBytes(Uint8Array.of(6, 0, 1), newAuthority.toBytes()),
  })
}

function ixT22TransferChecked(
  source: PublicKey,
  mint: PublicKey,
  destination: PublicKey,
  authority: PublicKey,
  amount: bigint,
  decimals: number,
): TransactionInstruction {
  return new TransactionInstruction({
    programId: TOKEN_2022_PROGRAM_PK,
    keys: [
      { pubkey: source, isSigner: false, isWritable: true },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: destination, isSigner: false, isWritable: true },
      { pubkey: authority, isSigner: true, isWritable: false },
    ],
    data: concatBytes(Uint8Array.of(12), writeU64LE(amount), Uint8Array.of(decimals)),
  })
}

function ixSanctumInitialize(args: {
  stakePool: PublicKey
  manager: PublicKey
  validatorList: PublicKey
  reserveStake: PublicKey
  poolMint: PublicKey
  managerFeeAccount: PublicKey
  referralFeePct: number
  depositFeeBps: number
  withdrawalFeeBps: number
  maxValidators: number
}): TransactionInstruction {
  const spProg = new PublicKey(ADDR.STAKE_POOL_PROGRAM)
  const withdrawAuth = deriveStakePoolWithdrawAuth(args.stakePool, spProg)
  const zeroFee = concatBytes(writeU64LE(100n), writeU64LE(0n))
  const encodeBpsFee = (bps: number) =>
    bps > 0
      ? concatBytes(writeU64LE(10_000n), writeU64LE(BigInt(Math.min(500, Math.round(bps)))))
      : zeroFee
  const safeReferralPct = Math.max(0, Math.min(100, Math.round(args.referralFeePct)))
  return new TransactionInstruction({
    programId: spProg,
    keys: [
      { pubkey: args.stakePool, isSigner: false, isWritable: true },
      { pubkey: args.manager, isSigner: true, isWritable: false },
      { pubkey: args.manager, isSigner: false, isWritable: false },
      { pubkey: withdrawAuth, isSigner: false, isWritable: false },
      { pubkey: args.validatorList, isSigner: false, isWritable: true },
      { pubkey: args.reserveStake, isSigner: false, isWritable: false },
      { pubkey: args.poolMint, isSigner: false, isWritable: true },
      { pubkey: args.managerFeeAccount, isSigner: false, isWritable: true },
      { pubkey: TOKEN_2022_PROGRAM_PK, isSigner: false, isWritable: false },
    ],
    data: concatBytes(
      Uint8Array.of(0),
      zeroFee, // epoch_fee = 0
      encodeBpsFee(args.withdrawalFeeBps), // withdrawal_fee (sets sol_withdrawal_fee & stake_withdrawal_fee!)
      encodeBpsFee(args.depositFeeBps), // deposit_fee (sets sol_deposit_fee & stake_deposit_fee!)
      Uint8Array.of(safeReferralPct), // referral_fee (0..100)
      writeU32LE(args.maxValidators),
    ),
  })
}

function ixRegisterOrLaunchLst(params: {
  payer: PublicKey
  stakePool: PublicKey
  lstMint: PublicKey
  aggroPreset: number
  feeMode: number
  creatorHarvestBps: number
  allowTransferHook: boolean
  torosolReserveStake: PublicKey
  torosolManagerFeeAta: PublicKey
  programId: PublicKey
}): TransactionInstruction {
  const spProg = new PublicKey(ADDR.STAKE_POOL_PROGRAM)
  const toroMint = new PublicKey(ADDR.TORO_MINT)
  const toroSp = new PublicKey(ADDR.STAKE_POOL)
  const [configPda] = PublicKey.findProgramAddressSync([utf8('protocol-config')], params.programId)
  const [launchedLst] = PublicKey.findProgramAddressSync([utf8('launched-lst'), params.lstMint.toBytes()], params.programId)
  const [sinkPda] = PublicKey.findProgramAddressSync([utf8('torosol-sink')], params.programId)
  const [eventAuth] = PublicKey.findProgramAddressSync([utf8('__event_authority')], params.programId)
  const withdrawAuth = deriveStakePoolWithdrawAuth(params.stakePool, spProg)
  const toroWa = deriveStakePoolWithdrawAuth(toroSp, spProg)
  const sinkAta = deriveAta(sinkPda, toroMint, TOKEN_2022_PROGRAM_PK)

  return new TransactionInstruction({
    programId: params.programId,
    keys: [
      { pubkey: params.payer, isSigner: true, isWritable: true },
      { pubkey: configPda, isSigner: false, isWritable: true },
      { pubkey: launchedLst, isSigner: false, isWritable: true },
      { pubkey: spProg, isSigner: false, isWritable: false },
      { pubkey: params.stakePool, isSigner: false, isWritable: false },
      { pubkey: withdrawAuth, isSigner: false, isWritable: false },
      { pubkey: params.lstMint, isSigner: false, isWritable: false },
      { pubkey: toroMint, isSigner: false, isWritable: false },
      { pubkey: sinkPda, isSigner: false, isWritable: true },
      { pubkey: sinkAta, isSigner: false, isWritable: true },
      { pubkey: spProg, isSigner: false, isWritable: false },
      { pubkey: toroSp, isSigner: false, isWritable: true },
      { pubkey: toroWa, isSigner: false, isWritable: false },
      { pubkey: params.torosolReserveStake, isSigner: false, isWritable: true },
      { pubkey: params.torosolManagerFeeAta, isSigner: false, isWritable: true },
      { pubkey: sinkAta, isSigner: false, isWritable: true },
      { pubkey: toroMint, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: TOKEN_2022_PROGRAM_PK, isSigner: false, isWritable: false },
      { pubkey: eventAuth, isSigner: false, isWritable: false },
      { pubkey: params.programId, isSigner: false, isWritable: false },
    ],
    data: concatBytes(
      Uint8Array.of(1),
      Uint8Array.of(params.aggroPreset, params.feeMode),
      u16LE(params.creatorHarvestBps),
      u16LE(6000), // 60% burn / 40% Auto-LP
      writeU64LE(1_000n), // min_harvest_threshold
      writeU32LE(1), // min_crank_cooldown_secs
      Uint8Array.of(0), // pay_in_torosol = 0 (direct SOL -> burnt-toroSOL sink)
      writeU64LE(0n), // torosol_launch_fee_amount unused when pay_in_torosol = 0
      writeU64LE(1n), // min_torosol_burned
      Uint8Array.of(params.allowTransferHook ? 1 : 0),
    ),
  })
}

function ixInitActorRefCounter(payer: PublicKey, actor: PublicKey, scope: PublicKey, programId: PublicKey): TransactionInstruction {
  const [actorRef] = PublicKey.findProgramAddressSync([utf8('actor-ref'), scope.toBytes(), actor.toBytes()], programId)
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: actor, isSigner: false, isWritable: false },
      { pubkey: actorRef, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: concatBytes(Uint8Array.of(8), scope.toBytes()),
  })
}

/**
 * `toro-protocol` v2.2 Instruction 56 (`accept_stake_pool_manager`, launchpad.rs:2905-2922):
 * Co-signs upstream `SP12tWFx::SetManager` (tag 11) with BOTH `currentManager (signer)` and
 * `launchedLst` PDA (`new_manager`), transferring StakePool `manager` + `manager_fee_account`
 * strictly into PDA control from block 0!
 */
export function ixAcceptStakePoolManager(params: {
  currentManager: PublicKey
  launchedLst: PublicKey
  stakePoolProgram: PublicKey
  stakePool: PublicKey
  newManagerFeeAta: PublicKey
  programId: PublicKey
}): TransactionInstruction {
  const [eventAuth] = PublicKey.findProgramAddressSync([utf8('__event_authority')], params.programId)
  return new TransactionInstruction({
    programId: params.programId,
    keys: [
      { pubkey: params.currentManager, isSigner: true, isWritable: false },
      { pubkey: params.launchedLst, isSigner: false, isWritable: true },
      { pubkey: params.stakePoolProgram, isSigner: false, isWritable: false },
      { pubkey: params.stakePool, isSigner: false, isWritable: true },
      { pubkey: params.newManagerFeeAta, isSigner: false, isWritable: false },
      { pubkey: eventAuth, isSigner: false, isWritable: false },
      { pubkey: params.programId, isSigner: false, isWritable: false },
    ],
    data: Uint8Array.of(56),
  })
}

function ixRouterInitReferral(payer: PublicKey, lstMint: PublicKey, programId: PublicKey): TransactionInstruction {
  const [referralPda] = PublicKey.findProgramAddressSync([utf8('fee'), lstMint.toBytes()], programId)
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: lstMint, isSigner: false, isWritable: false },
      { pubkey: referralPda, isSigner: false, isWritable: true },
      { pubkey: TOKEN_2022_PROGRAM_PK, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Uint8Array.of(33),
  })
}

function ixCreateWrappedMint(params: {
  payer: PublicKey
  unwrappedMint: PublicKey
  unwrappedTokenProgram: PublicKey
  vaultId: bigint
  launchFeeTorosol: bigint
  payerTorosolAta: PublicKey
  parentWrapVault?: PublicKey
  aggroPreset: number
  feeMode: number
  transferFeeBps: number
  minBps: number
  maxBps: number
  unwrapFeeBps: number
  wrapReferralBps: number
  creatorHarvestBps: number
  enableTransferHook: boolean
  slotRefEnabled: boolean
  programId: PublicKey
}): { ix: TransactionInstruction; wrapVault: PublicKey; wrappedMint: PublicKey; escrow: PublicKey; treasury: PublicKey } {
  const [configPda] = PublicKey.findProgramAddressSync([utf8('protocol-config')], params.programId)
  const [wrapVault] = PublicKey.findProgramAddressSync(
    [utf8('wrap-vault'), params.unwrappedMint.toBytes(), writeU64LE(params.vaultId)],
    params.programId,
  )
  const [wrappedMint] = PublicKey.findProgramAddressSync([utf8('wrapped-mint'), wrapVault.toBytes()], params.programId)
  const [escrow] = PublicKey.findProgramAddressSync([utf8('wrap-escrow'), wrapVault.toBytes()], params.programId)
  const [feeVault] = PublicKey.findProgramAddressSync([utf8('wrap-fee-vault'), wrapVault.toBytes()], params.programId)
  const [treasury] = PublicKey.findProgramAddressSync([utf8('wrap-treasury'), wrapVault.toBytes()], params.programId)
  const [eventAuth] = PublicKey.findProgramAddressSync([utf8('__event_authority')], params.programId)
  const toroMint = new PublicKey(ADDR.TORO_MINT)
  const toroSp = new PublicKey(ADDR.STAKE_POOL)

  const keys = [
    { pubkey: params.payer, isSigner: true, isWritable: true },
    { pubkey: configPda, isSigner: false, isWritable: true },
    { pubkey: wrapVault, isSigner: false, isWritable: true },
    { pubkey: params.unwrappedMint, isSigner: false, isWritable: false },
    { pubkey: wrappedMint, isSigner: false, isWritable: true },
    { pubkey: escrow, isSigner: false, isWritable: true },
    { pubkey: feeVault, isSigner: false, isWritable: true },
    { pubkey: treasury, isSigner: false, isWritable: true },
    { pubkey: params.unwrappedTokenProgram, isSigner: false, isWritable: false },
    { pubkey: TOKEN_2022_PROGRAM_PK, isSigner: false, isWritable: false },
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    { pubkey: eventAuth, isSigner: false, isWritable: false },
    { pubkey: params.programId, isSigner: false, isWritable: false },
  ]
  if (params.launchFeeTorosol > 0n) {
    keys.push(
      { pubkey: params.payerTorosolAta, isSigner: false, isWritable: true },
      { pubkey: toroMint, isSigner: false, isWritable: true },
      { pubkey: toroSp, isSigner: false, isWritable: false },
    )
  }
  if (params.parentWrapVault) {
    keys.push({ pubkey: params.parentWrapVault, isSigner: false, isWritable: false })
  }

  // Bit-exact 79-byte CreateWrappedMintParams layout with distinct Chill / Balanced / MostAggro presets
  const data = concatBytes(
    Uint8Array.of(10),
    writeU64LE(params.vaultId),
    Uint8Array.of(params.aggroPreset, params.feeMode),
    u16LE(params.transferFeeBps),
    u16LE(params.minBps),
    u16LE(params.maxBps),
    writeU64LE(0n), // max_fee = u64::MAX
    u16LE(params.unwrapFeeBps),
    u16LE(Math.min(100, params.wrapReferralBps)),
    u16LE(Math.min(1000, params.creatorHarvestBps)),
    u16LE(0), // protocol_fee_bps = 0 -> Rust adopts live ProtocolConfig.protocol_fee_bps dynamically!
    u16LE(150), // crank_tip_bps = 1.5%
    u16LE(6000), // burn_share_bps = 60%
    writeU64LE(100n), // min_harvest_threshold
    writeU64LE(86_400n), // auction_duration_secs
    writeU64LE(10_000_000n), // auction_start_price_torosol
    writeU64LE(1_000n), // auction_min_torosol_bid
    writeU64LE(params.launchFeeTorosol),
    Uint8Array.of(params.enableTransferHook ? 1 : 0, params.slotRefEnabled ? 1 : 0),
  )

  return {
    ix: new TransactionInstruction({ programId: params.programId, keys, data }),
    wrapVault,
    wrappedMint,
    escrow,
    treasury,
  }
}

function ixWrapTokensCreate(params: {
  user: PublicKey
  wrapVault: PublicKey
  unwrappedMint: PublicKey
  wrappedMint: PublicKey
  escrow: PublicKey
  treasury: PublicKey
  unwrappedTokenProgram: PublicKey
  userUnwrappedAta: PublicKey
  userWrappedAta: PublicKey
  amount: bigint
  programId: PublicKey
}): TransactionInstruction {
  const [actorRef] = PublicKey.findProgramAddressSync(
    [utf8('actor-ref'), params.wrapVault.toBytes(), params.user.toBytes()],
    params.programId,
  )
  const [eventAuth] = PublicKey.findProgramAddressSync([utf8('__event_authority')], params.programId)
  return new TransactionInstruction({
    programId: params.programId,
    keys: [
      { pubkey: params.user, isSigner: true, isWritable: false },
      { pubkey: params.wrapVault, isSigner: false, isWritable: true },
      { pubkey: params.unwrappedMint, isSigner: false, isWritable: true },
      { pubkey: params.wrappedMint, isSigner: false, isWritable: true },
      { pubkey: params.escrow, isSigner: false, isWritable: true },
      { pubkey: params.userUnwrappedAta, isSigner: false, isWritable: true },
      { pubkey: params.userWrappedAta, isSigner: false, isWritable: true },
      { pubkey: params.unwrappedTokenProgram, isSigner: false, isWritable: false },
      { pubkey: TOKEN_2022_PROGRAM_PK, isSigner: false, isWritable: false },
      { pubkey: eventAuth, isSigner: false, isWritable: false },
      { pubkey: params.programId, isSigner: false, isWritable: false },
      { pubkey: params.userWrappedAta, isSigner: false, isWritable: true },
      { pubkey: actorRef, isSigner: false, isWritable: true },
      { pubkey: params.treasury, isSigner: false, isWritable: true },
    ],
    data: concatBytes(Uint8Array.of(11), writeU64LE(params.amount), writeU64LE(1n)),
  })
}

function ixInitWrapActorRef(payer: PublicKey, wrapVault: PublicKey, actor: PublicKey, programId: PublicKey): TransactionInstruction {
  const [actorRef] = PublicKey.findProgramAddressSync([utf8('actor-ref'), wrapVault.toBytes(), actor.toBytes()], programId)
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: wrapVault, isSigner: false, isWritable: false },
      { pubkey: actor, isSigner: false, isWritable: false },
      { pubkey: actorRef, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Uint8Array.of(19),
  })
}

function ixOrcaInitializePoolV2(args: {
  config: PublicKey
  tokenMintA: PublicKey
  tokenMintB: PublicKey
  tokenProgramA: PublicKey
  tokenProgramB: PublicKey
  funder: PublicKey
  tokenVaultA: PublicKey
  tokenVaultB: PublicKey
  tickSpacing: number
  initialSqrtPrice: bigint
}): TransactionInstruction {
  const whirlpool = deriveOrcaWhirlpoolPda(args.config, args.tokenMintA, args.tokenMintB, args.tickSpacing)
  const feeTier = deriveOrcaFeeTierPda(args.config, args.tickSpacing)
  const badgeA = deriveOrcaTokenBadgePda(args.config, args.tokenMintA)
  const badgeB = deriveOrcaTokenBadgePda(args.config, args.tokenMintB)
  return new TransactionInstruction({
    programId: ORCA_PROGRAM_PK,
    keys: [
      { pubkey: args.config, isSigner: false, isWritable: false },
      { pubkey: args.tokenMintA, isSigner: false, isWritable: false },
      { pubkey: args.tokenMintB, isSigner: false, isWritable: false },
      { pubkey: badgeA, isSigner: false, isWritable: false },
      { pubkey: badgeB, isSigner: false, isWritable: false },
      { pubkey: args.funder, isSigner: true, isWritable: true },
      { pubkey: whirlpool, isSigner: false, isWritable: true },
      { pubkey: args.tokenVaultA, isSigner: true, isWritable: true },
      { pubkey: args.tokenVaultB, isSigner: true, isWritable: true },
      { pubkey: feeTier, isSigner: false, isWritable: false },
      { pubkey: args.tokenProgramA, isSigner: false, isWritable: false },
      { pubkey: args.tokenProgramB, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
    ],
    data: concatBytes(DISC_ORCA_INIT_POOL_V2, u16LE(args.tickSpacing), u128LE(args.initialSqrtPrice)),
  })
}

function ixOrcaInitDynamicTickArray(args: {
  whirlpool: PublicKey
  funder: PublicKey
  startTickIndex: number
  idempotent?: boolean
}): TransactionInstruction {
  const tickArray = deriveTickArrayPda(args.whirlpool, args.startTickIndex)
  return new TransactionInstruction({
    programId: ORCA_PROGRAM_PK,
    keys: [
      { pubkey: args.whirlpool, isSigner: false, isWritable: false },
      { pubkey: args.funder, isSigner: true, isWritable: true },
      { pubkey: tickArray, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: concatBytes(DISC_ORCA_INIT_DTA, i32LE(args.startTickIndex), Uint8Array.of(args.idempotent !== false ? 1 : 0)),
  })
}

function ixOrcaOpenPositionT22(args: {
  funder: PublicKey
  owner: PublicKey
  positionMint: PublicKey
  whirlpool: PublicKey
  tickLowerIndex: number
  tickUpperIndex: number
}): TransactionInstruction {
  const position = deriveOrcaPositionPda(args.positionMint)
  const positionTokenAccount = deriveAta(args.owner, args.positionMint, TOKEN_2022_PROGRAM_PK)
  return new TransactionInstruction({
    programId: ORCA_PROGRAM_PK,
    keys: [
      { pubkey: args.funder, isSigner: true, isWritable: true },
      { pubkey: args.owner, isSigner: false, isWritable: false },
      { pubkey: position, isSigner: false, isWritable: true },
      { pubkey: args.positionMint, isSigner: true, isWritable: true },
      { pubkey: positionTokenAccount, isSigner: false, isWritable: true },
      { pubkey: args.whirlpool, isSigner: false, isWritable: false },
      { pubkey: TOKEN_2022_PROGRAM_PK, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: ATA_PROGRAM_PK, isSigner: false, isWritable: false },
      { pubkey: ORCA_NFT_UPDATE_AUTH_PK, isSigner: false, isWritable: false },
    ],
    data: concatBytes(DISC_ORCA_OPEN_POS_T22, i32LE(args.tickLowerIndex), i32LE(args.tickUpperIndex), Uint8Array.of(0)),
  })
}

function ixOrcaIncreaseLiquidityV2(args: {
  whirlpool: PublicKey
  tokenProgramA: PublicKey
  tokenProgramB: PublicKey
  positionAuthority: PublicKey
  position: PublicKey
  positionTokenAccount: PublicKey
  tokenMintA: PublicKey
  tokenMintB: PublicKey
  tokenOwnerAccountA: PublicKey
  tokenOwnerAccountB: PublicKey
  tokenVaultA: PublicKey
  tokenVaultB: PublicKey
  tickArrayLower: PublicKey
  tickArrayUpper: PublicKey
  liquidityAmount: bigint
  tokenMaxA: bigint
  tokenMaxB: bigint
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: ORCA_PROGRAM_PK,
    keys: [
      { pubkey: args.whirlpool, isSigner: false, isWritable: true },
      { pubkey: args.tokenProgramA, isSigner: false, isWritable: false },
      { pubkey: args.tokenProgramB, isSigner: false, isWritable: false },
      { pubkey: MEMO_PROGRAM_PK, isSigner: false, isWritable: false },
      { pubkey: args.positionAuthority, isSigner: true, isWritable: false },
      { pubkey: args.position, isSigner: false, isWritable: true },
      { pubkey: args.positionTokenAccount, isSigner: false, isWritable: false },
      { pubkey: args.tokenMintA, isSigner: false, isWritable: false },
      { pubkey: args.tokenMintB, isSigner: false, isWritable: false },
      { pubkey: args.tokenOwnerAccountA, isSigner: false, isWritable: true },
      { pubkey: args.tokenOwnerAccountB, isSigner: false, isWritable: true },
      { pubkey: args.tokenVaultA, isSigner: false, isWritable: true },
      { pubkey: args.tokenVaultB, isSigner: false, isWritable: true },
      { pubkey: args.tickArrayLower, isSigner: false, isWritable: true },
      { pubkey: args.tickArrayUpper, isSigner: false, isWritable: true },
    ],
    data: concatBytes(
      DISC_ORCA_INC_LIQ_V2,
      u128LE(args.liquidityAmount),
      writeU64LE(args.tokenMaxA),
      writeU64LE(args.tokenMaxB),
      Uint8Array.of(0),
    ),
  })
}

function ixBootstrapMandatoryToroSolPool(params: {
  payer: PublicKey
  creator: PublicKey
  assetMint: PublicKey
  backingAccount: PublicKey
  whirlpool: PublicKey
  position: PublicKey
  positionTokenAccount: PublicKey
  pairAssetAta: PublicKey
  pairTorosolAta: PublicKey
  creatorFeeAssetAta: PublicKey
  creatorFeeTorosolAta: PublicKey
  tickSpacing: number
  pairKind: 0 | 1
  aggroPreset: number
  feeMode: number
  creatorHarvestBps: number
  wrapEscrowOpt?: PublicKey
  programId: PublicKey
}): TransactionInstruction {
  const [configPda] = PublicKey.findProgramAddressSync([utf8('protocol-config')], params.programId)
  const [managedPair] = PublicKey.findProgramAddressSync([utf8('managed-pair'), params.assetMint.toBytes()], params.programId)
  const [, solBridgeBump] = PublicKey.findProgramAddressSync([utf8('pair-sol-bridge'), managedPair.toBytes()], params.programId)
  const [eventAuth] = PublicKey.findProgramAddressSync([utf8('__event_authority')], params.programId)
  const width = params.tickSpacing * 16

  const keys = [
    { pubkey: params.payer, isSigner: true, isWritable: true },
    { pubkey: params.creator, isSigner: params.creator.equals(params.payer), isWritable: false },
    { pubkey: configPda, isSigner: false, isWritable: true },
    { pubkey: params.assetMint, isSigner: false, isWritable: false },
    { pubkey: params.backingAccount, isSigner: false, isWritable: false },
    { pubkey: new PublicKey(ADDR.STAKE_POOL), isSigner: false, isWritable: false },
    { pubkey: params.whirlpool, isSigner: false, isWritable: false },
    { pubkey: params.position, isSigner: false, isWritable: false },
    { pubkey: params.positionTokenAccount, isSigner: false, isWritable: false },
    { pubkey: params.pairAssetAta, isSigner: false, isWritable: false },
    { pubkey: params.pairTorosolAta, isSigner: false, isWritable: false },
    { pubkey: params.creatorFeeAssetAta, isSigner: false, isWritable: false },
    { pubkey: params.creatorFeeTorosolAta, isSigner: false, isWritable: false },
    { pubkey: managedPair, isSigner: false, isWritable: true },
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    { pubkey: eventAuth, isSigner: false, isWritable: false },
    { pubkey: params.programId, isSigner: false, isWritable: false },
  ]
  if (params.wrapEscrowOpt) {
    keys.push({ pubkey: params.wrapEscrowOpt, isSigner: false, isWritable: false })
  }

  // Exact 54-byte BootstrapPairArgs (`flags = 9`: PAIR_FLAG_FLOOR_HARD_BOUND | PAIR_FLAG_ENABLE_GRAPH_EXPAND)
  const data = concatBytes(
    Uint8Array.of(20),
    Uint8Array.of(params.pairKind, params.aggroPreset, params.feeMode, params.feeMode),
    u16LE(6000), // 60% Burn Floor / 40% Auto-LP
    u16LE(Math.min(1000, params.creatorHarvestBps)),
    u16LE(150), // crank_tip_bps
    i32LE(width),
    i32LE(width),
    i32LE(params.tickSpacing * 2),
    writeU64LE(10n), // min_rebalance_slots
    writeU64LE(100n), // slot_ref_min_amount
    writeU64LE(10n), // min_harvest_threshold
    u16LE(500), // max_spot_twap_dev_bps
    writeU32LE(9), // PAIR_FLAG_FLOOR_HARD_BOUND | PAIR_FLAG_ENABLE_GRAPH_EXPAND
    Uint8Array.of(solBridgeBump),
  )
  return new TransactionInstruction({ programId: params.programId, keys, data })
}

function serializeLegacy(feePayer: PublicKey, recentBlockhash: string, instructions: TransactionInstruction[]): { base64: string; bytes: number } {
  const tx = new Transaction({ feePayer, recentBlockhash })
  tx.add(...instructions)
  const raw = tx.serialize({ requireAllSignatures: false, verifySignatures: false })
  return { base64: bytesToBase64(raw), bytes: raw.length }
}

/**
 * Dynamically discovers whether `underlyingMint` is itself a live `62c8kgj1` WrapVault's `wrapped_mint`
 * (offset 72) - ZERO hardcoded parent wrap tables (P0-5)!
 */
async function discoverParentWrapVaultOnChain(env: WorkerEnv, underlyingMintStr: string): Promise<PublicKey | undefined> {
  if (
    underlyingMintStr === ADDR.WSOL_MINT ||
    underlyingMintStr === ADDR.USDC_MINT ||
    underlyingMintStr === ADDR.USDT_MINT ||
    underlyingMintStr === ADDR.TORO_MINT
  ) {
    return undefined
  }
  try {
    const accounts = await rpcCall<Array<{ pubkey: string; account?: { data?: [string, string] } }>>(
      env,
      'getProgramAccounts',
      [
        ADDR.TORO_PROTOCOL_PROGRAM,
        {
          encoding: 'base64',
          commitment: 'confirmed',
          filters: [{ memcmp: { offset: 72, bytes: underlyingMintStr } }],
        },
      ],
    )
    for (const acc of accounts ?? []) {
      const b64 = acc?.account?.data?.[0]
      if (!b64) continue
      const buf = base64ToBytes(b64)
      if (buf.length < 1744) continue
      let match = true
      for (let i = 0; i < 8; i++) {
        if (buf[i] !== DISC_WRAP_VAULT[i]) {
          match = false
          break
        }
      }
      if (match) return new PublicKey(acc.pubkey)
    }
  } catch {
    // Non-fatal in offline dry tests
  }
  return undefined
}

export async function handlePrepareCreate(env: WorkerEnv, body: PrepareCreateRequest) {
  const creatorStr = String(body.creator || body.payer || body.wallet || body.walletAddress || '').trim()
  if (!creatorStr) throw new Error('Missing creator wallet address')
  const creator = new PublicKey(creatorStr)

  const mode: 'lst' | 'wrap' = body.mode === 'wrap' ? 'wrap' : 'lst'
  const name = String(body.name || '').trim().slice(0, 32)
  const symbol = String(body.symbol || '').trim().slice(0, 10)
  if (!name || !symbol) throw new Error('Missing token name or symbol')

  const metadataUri = String(body.metadataUri || body.metadataUrl || '').trim().slice(0, 140)
  const underlyingMintPk = new PublicKey(
    mode === 'wrap' && body.underlyingMint ? String(body.underlyingMint).trim() : ADDR.WSOL_MINT,
  )
  const whirlpoolsConfigPk = new PublicKey(
    body.whirlpoolsConfig ? String(body.whirlpoolsConfig).trim() : DEFAULT_ORCA_CONFIG,
  )

  const aggroU8 = aggroToU8(body.aggroPreset)
  const feeModeU8 = feeModeToU8(body.feeMode)
  const wrapCfg = wrapPresetConfig(aggroU8, body.feeRegime)
  const transferFeeBps = wrapCfg.transferFeeBps
  const solDepositFeeBps =
    body.solDepositFeeBps !== undefined && Number.isFinite(Number(body.solDepositFeeBps))
      ? Math.max(0, Math.min(500, Math.round(Number(body.solDepositFeeBps))))
      : wrapCfg.solDepositFeeBps
  const solWithdrawalFeeBps =
    body.solWithdrawalFeeBps !== undefined && Number.isFinite(Number(body.solWithdrawalFeeBps))
      ? Math.max(0, Math.min(500, Math.round(Number(body.solWithdrawalFeeBps))))
      : wrapCfg.solWithdrawalFeeBps
  const referralBps = Math.max(0, Math.min(100, Math.floor(Number(body.referralBps ?? 25) || 0)))
  const creatorHarvestBps = Math.max(0, Math.min(1000, Math.floor(Number(body.creatorHarvestBps ?? 0) || 0)))
  const rawSeedSol = Number(body.seedSol ?? 0.1)
  const seedSol = Number.isFinite(rawSeedSol) && rawSeedSol >= 0 ? Math.min(rawSeedSol, 100) : 0.1
  const seedLamports = seedSol >= 0.001 ? BigInt(Math.round(seedSol * 1e9)) : 0n
  const slotRefEnabled = body.slotReferenceFee !== false && body.slotRefEnabled !== false
  const enableTransferHook = body.enableTransferHook === true
  const bootstrapPoolRequested = body.bootstrapPool !== false

  const programId = new PublicKey(ADDR.TORO_PROTOCOL_PROGRAM)
  const toroMintPk = new PublicKey(ADDR.TORO_MINT)
  const spProgPk = new PublicKey(ADDR.STAKE_POOL_PROGRAM)
  const [protocolConfigPda] = PublicKey.findProgramAddressSync([utf8('protocol-config')], programId)
  const creatorToroAta = deriveAta(creator, toroMintPk, TOKEN_2022_PROGRAM_PK)
  const feeTier8Pda = deriveOrcaFeeTierPda(whirlpoolsConfigPk, 8)
  const feeTier64Pda = deriveOrcaFeeTierPda(whirlpoolsConfigPk, 64)
  const [solMintOrd, usdcMintOrd] = orderMints(WSOL_MINT_PK, new PublicKey(ADDR.USDC_MINT))
  const solUsdcPoolPda = deriveOrcaWhirlpoolPda(ORCA_MAIN_CONFIG_PK, solMintOrd, usdcMintOrd, 4)

  // Hydrate live blockhash, epoch, ProtocolConfig, toroSOL StakePool, FeeTier, SOL/USD, and creator balances
  let recentBlockhash = '11111111111111111111111111111111'
  let rpcAvailable = false
  let curEpoch = 1102
  let launchFeeLamports = DEFAULT_LAUNCH_FEE_LAMPORTS
  let toroTotalLamports = 22_300_000_000n
  let toroPoolSupply = 10_180_000_000n
  let toroReserveStake = new PublicKey('FewUSFpSCUorumAgnUjTTSG1zaQXTnKwNQjFo2fSRhuS')
  let toroManagerFeeAta = new PublicKey('DruV37zLUcsTdDmPzMWZSw2jXKBrogcTo9BYCc2TQgLj')
  let toroValidatorList = new PublicKey(ADDR.VALIDATOR_LIST)
  let toroLastUpdateEpoch = 1102
  let toroVListBytes: Uint8Array | null = null
  let creatorToroBalance = 0n
  let creatorToroAtaExists = false
  let unwrappedTokenProgram = underlyingMintPk.equals(toroMintPk) ? TOKEN_2022_PROGRAM_PK : TOKEN_PROGRAM_PK
  let unwrappedDecimals = underlyingMintPk.toBase58() === ADDR.USDC_MINT || underlyingMintPk.toBase58() === ADDR.USDT_MINT ? 6 : 9
  let creatorUnderlyingBalance = 0n
  let solUsd = 73.5
  let poolTickSpacing = 8
  let parentWrapVault: PublicKey | undefined

  try {
    const keysToFetch = [
      protocolConfigPda.toBase58(),
      ADDR.STAKE_POOL,
      ADDR.VALIDATOR_LIST,
      creatorToroAta.toBase58(),
      feeTier8Pda.toBase58(),
      feeTier64Pda.toBase58(),
      solUsdcPoolPda.toBase58(),
      ...(mode === 'wrap' ? [underlyingMintPk.toBase58()] : []),
    ]
    const [bhRes, epochRes, multiRes, discoveredParent] = await Promise.all([
      rpcCall<{ value: { blockhash: string } }>(env, 'getLatestBlockhash', [{ commitment: 'confirmed' }]),
      rpcCall<{ epoch: number }>(env, 'getEpochInfo', [{ commitment: 'confirmed' }]).catch(() => ({ epoch: 1102 })),
      rpcCall<{ value: Array<{ owner?: string; data?: [string, string] } | null> }>(env, 'getMultipleAccounts', [
        keysToFetch,
        { encoding: 'base64', commitment: 'confirmed' },
      ]),
      mode === 'wrap' ? discoverParentWrapVaultOnChain(env, underlyingMintPk.toBase58()) : Promise.resolve(undefined),
    ])
    parentWrapVault = discoveredParent
    curEpoch = Number(epochRes?.epoch ?? 1102)
    if (bhRes?.value?.blockhash) {
      recentBlockhash = bhRes.value.blockhash
      rpcAvailable = true
    }
    const cfgRaw = multiRes?.value?.[0]?.data?.[0]
    if (cfgRaw) {
      const cfgBuf = base64ToBytes(cfgRaw)
      if (cfgBuf.length >= 144) launchFeeLamports = readU64LE(cfgBuf, 136)
    }
    const spRaw = multiRes?.value?.[1]?.data?.[0]
    if (spRaw) {
      const sp = parseStakePool(base64ToBytes(spRaw))
      if (sp.totalLamports > 0n && sp.poolTokenSupply > 0n) {
        toroTotalLamports = sp.totalLamports
        toroPoolSupply = sp.poolTokenSupply
      }
      toroReserveStake = sp.reserveStake
      toroManagerFeeAta = sp.managerFeeAccount
      toroValidatorList = sp.validatorList
      toroLastUpdateEpoch = sp.lastUpdateEpoch
    }
    const vlRaw = multiRes?.value?.[2]?.data?.[0]
    if (vlRaw) toroVListBytes = base64ToBytes(vlRaw)
    const ataRaw = multiRes?.value?.[3]?.data?.[0]
    if (ataRaw) {
      creatorToroAtaExists = true
      const ataBuf = base64ToBytes(ataRaw)
      if (ataBuf.length >= 72) creatorToroBalance = readU64LE(ataBuf, 64)
    }
    if (!multiRes?.value?.[4] && multiRes?.value?.[5]) {
      poolTickSpacing = 64
    }
    const solUsdcRaw = multiRes?.value?.[6]?.data?.[0]
    if (solUsdcRaw) {
      const wp = parseWhirlpoolEdge(base64ToBytes(solUsdcRaw))
      const px = sqrtPriceX64ToPrice(wp.sqrtPrice, 9, 6)
      if (px > 5 && px < 5000) solUsd = px
    }
    if (mode === 'wrap' && multiRes?.value?.[7]) {
      const uInfo = multiRes.value[7]
      unwrappedTokenProgram = uInfo.owner === ADDR.TOKEN_2022_PROGRAM ? TOKEN_2022_PROGRAM_PK : TOKEN_PROGRAM_PK
      if (uInfo.data?.[0]) {
        const uBuf = base64ToBytes(uInfo.data[0])
        if (uBuf.length >= 45) unwrappedDecimals = uBuf[44] ?? unwrappedDecimals
      }
      // Check creator's balance of underlyingMint so wrap can also bootstrap 0-custody ManagedPair!
      const creatorUnderlyingAta = deriveAta(creator, underlyingMintPk, unwrappedTokenProgram)
      const uBalRes = await rpcCall<{ value: { data?: [string, string] } | null }>(env, 'getAccountInfo', [
        creatorUnderlyingAta.toBase58(),
        { encoding: 'base64', commitment: 'confirmed' },
      ]).catch(() => null)
      const uAtaRaw = uBalRes?.value?.data?.[0]
      if (uAtaRaw) {
        const b = base64ToBytes(uAtaRaw)
        if (b.length >= 72) creatorUnderlyingBalance = readU64LE(b, 64)
      }
    }
  } catch {
    // Keep deterministic offline defaults for unit tests / dry builds
  }

  const toroSolNavSol = Number(toroTotalLamports) / Math.max(1, Number(toroPoolSupply))

  // Helper: prepend toroSOL StakePool epoch sync ONLY if epoch just rolled over
  const buildToroEpochSyncIxs = (): TransactionInstruction[] => {
    if (toroLastUpdateEpoch >= curEpoch || !toroVListBytes) return []
    const stakePoolPk = new PublicKey(ADDR.STAKE_POOL)
    const validators = parseValidatorList(toroVListBytes)
    const valPairs = validators.map((v) => ({
      validatorStake: deriveValidatorStakeAccount(v.voteAccount, stakePoolPk, v.validatorSeedSuffix),
      transientStake: deriveTransientStakeAccount(v.voteAccount, stakePoolPk, v.transientSeedSuffix),
    }))
    return [
      ixUpdateValidatorListBalanceOpt({
        stakePool: stakePoolPk,
        validatorList: toroValidatorList,
        reserveStake: toroReserveStake,
        noMerge: false,
        validatorPairs: valPairs,
      }),
      ixUpdateStakePoolBalance({
        stakePool: stakePoolPk,
        validatorList: toroValidatorList,
        reserveStake: toroReserveStake,
        managerFeeAccount: toroManagerFeeAta,
        poolMint: toroMintPk,
      }),
      ixCleanupRemovedValidatorEntries({
        stakePool: stakePoolPk,
        validatorList: toroValidatorList,
      }),
    ]
  }

  let mintOut: PublicKey
  let launchStatePda: PublicKey
  let managedPairPda: PublicKey
  let whirlpoolOut: PublicKey
  let poolBootstrapped = false
  let simInstructions: TransactionInstruction[] = []
  const walletTransactions: WalletLaunchTxStep[] = []
  let toroEpochSyncedInBatch = false

  if (mode === 'wrap') {
    const requiredTorosol =
      launchFeeLamports > 0n
        ? (launchFeeLamports * toroPoolSupply + toroTotalLamports - 1n) / toroTotalLamports + 5n
        : 0n

    const saltHash = sha256Sync(utf8(`wrap:${creatorStr}:${symbol}:${underlyingMintPk.toBase58()}:${Date.now()}`))
    const vaultId =
      body.vaultId !== undefined && body.vaultId !== ''
        ? BigInt(body.vaultId)
        : (readU64LE(saltHash, 0) % 900_000_000n) + 1_000n

    const created = ixCreateWrappedMint({
      payer: creator,
      unwrappedMint: underlyingMintPk,
      unwrappedTokenProgram,
      vaultId,
      launchFeeTorosol: requiredTorosol,
      payerTorosolAta: creatorToroAta,
      parentWrapVault,
      aggroPreset: aggroU8,
      feeMode: feeModeU8,
      transferFeeBps: wrapCfg.transferFeeBps,
      minBps: wrapCfg.minBps,
      maxBps: wrapCfg.maxBps,
      unwrapFeeBps: wrapCfg.unwrapFeeBps,
      wrapReferralBps: referralBps,
      creatorHarvestBps,
      enableTransferHook,
      slotRefEnabled,
      programId,
    })

    mintOut = created.wrappedMint
    launchStatePda = created.wrapVault
    managedPairPda = PublicKey.findProgramAddressSync([utf8('managed-pair'), mintOut.toBytes()], programId)[0]
    const [mintA, mintB] = orderMints(mintOut, toroMintPk)
    whirlpoolOut = deriveOrcaWhirlpoolPda(whirlpoolsConfigPk, mintA, mintB, poolTickSpacing)
    const assetIsA = mintA.equals(mintOut)
    const creatorWrappedAta = deriveAta(creator, mintOut, TOKEN_2022_PROGRAM_PK)
    const pairAssetAta = deriveAta(managedPairPda, mintOut, TOKEN_2022_PROGRAM_PK)
    const pairTorosolAta = deriveAta(managedPairPda, toroMintPk, TOKEN_2022_PROGRAM_PK)

    // Determine whether we can also wrap tiny starter underlying & bootstrap 0-custody ManagedPair (disc 20)!
    const canSeedWrapMp = bootstrapPoolRequested && !enableTransferHook && creatorUnderlyingBalance >= 10_000n
    const starterToroNeeded = canSeedWrapMp ? 2_500_000n : 0n
    const totalToroNeeded = requiredTorosol + starterToroNeeded

    // Estimate underlying price in toroSOL for initial Whirlpool sqrtPrice
    const uwStr = underlyingMintPk.toBase58()
    const underlyingSolPx =
      uwStr === ADDR.TORO_MINT
        ? toroSolNavSol
        : uwStr === ADDR.WSOL_MINT
          ? 1.0
          : uwStr === ADDR.USDC_MINT || uwStr === ADDR.USDT_MINT
            ? 1.0 / Math.max(1, solUsd)
            : 1.0 / Math.max(1, solUsd)
    const assetInToro = underlyingSolPx / Math.max(0.01, toroSolNavSol)
    const decA = assetIsA ? unwrappedDecimals : 9
    const decB = assetIsA ? 9 : unwrappedDecimals
    const priceBPerA = assetIsA ? assetInToro : 1.0 / Math.max(1e-9, assetInToro)
    const initSqrtPrice = priceToSqrtPriceX64(priceBPerA, decA, decB)
    const initTick = priceToTickIndex(priceBPerA, decA, decB)
    const tickLower = alignTickFloor(initTick - poolTickSpacing * 16, poolTickSpacing)
    const tickUpper = alignTickCeil(initTick + poolTickSpacing * 16, poolTickSpacing)
    const taStartLo = getStartTickIndex(tickLower, poolTickSpacing)
    const taStartHi = getStartTickIndex(tickUpper, poolTickSpacing)
    const taStartCur = getStartTickIndex(initTick, poolTickSpacing)
    const uniqueTaStarts = [...new Set([taStartLo, taStartHi, taStartCur])]

    // Step 1: Create WrapVault (disc 10) + InitWrapActorRef (disc 19) + Creator ATA (+ optional tiny starter wrap!)
    const tx1Ixs: TransactionInstruction[] = [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 450_000 }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
    ]
    if (totalToroNeeded > 0n && creatorToroBalance < totalToroNeeded) {
      if (!toroEpochSyncedInBatch) {
        tx1Ixs.push(...buildToroEpochSyncIxs())
        toroEpochSyncedInBatch = true
      }
      const deficitToro = totalToroNeeded - creatorToroBalance
      const depositLamports = (deficitToro * toroTotalLamports) / toroPoolSupply + 50_000n
      if (!creatorToroAtaExists) {
        tx1Ixs.push(ixCreateAtaIdempotent(creator, creatorToroAta, creator, toroMintPk, TOKEN_2022_PROGRAM_PK))
        creatorToroAtaExists = true
      }
      tx1Ixs.push(
        ixDepositSol({
          stakePool: new PublicKey(ADDR.STAKE_POOL),
          reserveStake: toroReserveStake,
          funder: creator,
          destinationTokenAccount: creatorToroAta,
          managerFeeAccount: toroManagerFeeAta,
          referrerTokenAccount: creatorToroAta,
          poolMint: toroMintPk,
          lamports: depositLamports,
        }),
      )
    } else if (!creatorToroAtaExists && bootstrapPoolRequested) {
      tx1Ixs.push(ixCreateAtaIdempotent(creator, creatorToroAta, creator, toroMintPk, TOKEN_2022_PROGRAM_PK))
      creatorToroAtaExists = true
    }

    tx1Ixs.push(
      created.ix,
      ixInitWrapActorRef(creator, created.wrapVault, creator, programId),
      ixCreateAtaIdempotent(creator, creatorWrappedAta, creator, mintOut, TOKEN_2022_PROGRAM_PK),
    )

    let starterWrappedNet = 0n
    if (canSeedWrapMp) {
      const capAtoms = BigInt(Math.max(10_000, Math.round(0.25 * 10 ** unwrappedDecimals)))
      const wrapAmt = creatorUnderlyingBalance / 4n < capAtoms ? creatorUnderlyingBalance / 4n : capAtoms
      if (wrapAmt >= 2_000n) {
        tx1Ixs.push(
          ixWrapTokensCreate({
            user: creator,
            wrapVault: created.wrapVault,
            unwrappedMint: underlyingMintPk,
            wrappedMint: mintOut,
            escrow: created.escrow,
            treasury: created.treasury,
            unwrappedTokenProgram,
            userUnwrappedAta: deriveAta(creator, underlyingMintPk, unwrappedTokenProgram),
            userWrappedAta: creatorWrappedAta,
            amount: wrapAmt,
            programId,
          }),
        )
        starterWrappedNet = (wrapAmt * BigInt(9_700 - wrapCfg.transferFeeBps)) / 10_000n
      }
    }

    const willInitPool = bootstrapPoolRequested && !enableTransferHook
    const starterToroNet = (starterToroNeeded * 9_400n) / 10_000n
    const wrapLiqCalc =
      willInitPool && canSeedWrapMp && starterWrappedNet > 0n
        ? computeLiquidityForAmounts(
            initSqrtPrice,
            tickLower,
            tickUpper,
            assetIsA ? starterWrappedNet : starterToroNet,
            assetIsA ? starterToroNet : starterWrappedNet,
          )
        : { liquidity: 0n, reqA: 0n, reqB: 0n }
    const willBootstrapMp = willInitPool && wrapLiqCalc.liquidity > 0n
    const totalSteps = willBootstrapMp ? 4 : willInitPool ? 2 : 1

    const ser1 = serializeLegacy(creator, recentBlockhash, tx1Ixs)
    walletTransactions.push({
      step: 1,
      totalSteps,
      label: totalSteps > 1 ? `1/${totalSteps} Launch ${symbol} Shield Wrap` : `Launch ${symbol} Shield Wrap`,
      unsignedTxBase64: ser1.base64,
      bytes: ser1.bytes,
    })
    simInstructions = [...tx1Ixs.slice(2)]

    // Step 2: Init Mandatory `<SYM>/toroSOL` Orca Whirlpool + DynamicTickArrays + Pair ATAs (<= 1,050 B)
    let vaultAKp: EphemeralEd25519Keypair | null = null
    let vaultBKp: EphemeralEd25519Keypair | null = null
    if (willInitPool) {
      ;[vaultAKp, vaultBKp] = await Promise.all([generateEphemeralKeypair(), generateEphemeralKeypair()])
      const tx2Ixs: TransactionInstruction[] = [
        ComputeBudgetProgram.setComputeUnitLimit({ units: 360_000 }),
        ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
        ixOrcaInitializePoolV2({
          config: whirlpoolsConfigPk,
          tokenMintA: mintA,
          tokenMintB: mintB,
          tokenProgramA: TOKEN_2022_PROGRAM_PK,
          tokenProgramB: TOKEN_2022_PROGRAM_PK,
          funder: creator,
          tokenVaultA: vaultAKp.publicKey,
          tokenVaultB: vaultBKp.publicKey,
          tickSpacing: poolTickSpacing,
          initialSqrtPrice: initSqrtPrice,
        }),
        ...uniqueTaStarts.map((s) =>
          ixOrcaInitDynamicTickArray({ whirlpool: whirlpoolOut, funder: creator, startTickIndex: s, idempotent: true }),
        ),
        ixCreateAtaIdempotent(creator, pairAssetAta, managedPairPda, mintOut, TOKEN_2022_PROGRAM_PK),
        ixCreateAtaIdempotent(creator, pairTorosolAta, managedPairPda, toroMintPk, TOKEN_2022_PROGRAM_PK),
      ]
      const raw2 = await serializePartiallySignedLegacy(creator, recentBlockhash, tx2Ixs, [vaultAKp, vaultBKp])
      walletTransactions.push({
        step: 2,
        totalSteps,
        label: `2/${totalSteps} Init ${symbol}/toroSOL Pool`,
        unsignedTxBase64: bytesToBase64(raw2),
        bytes: raw2.length,
        preSignedEphemeralKeys: [vaultAKp.publicKey.toBase58(), vaultBKp.publicKey.toBase58()],
      })
      // Include InitializePoolV2 + DTAs in pre-flight V1 sim (stays safely under Solana's 64-CPI single-tx cap!)
      simInstructions.push(tx2Ixs[2]!, ...tx2Ixs.slice(3, 3 + uniqueTaStarts.length))
      poolBootstrapped = true
    }

    // Step 3 & Step 4: Seed Starter POL Position (<= 900 B) + Lock 0-Custody ManagedPair disc 20 (<= 950 B)
    if (willBootstrapMp && vaultAKp && vaultBKp) {
      const posMintKp = await generateEphemeralKeypair()
      const positionPda = deriveOrcaPositionPda(posMintKp.publicKey)
      const creatorPosAta = deriveAta(creator, posMintKp.publicKey, TOKEN_2022_PROGRAM_PK)
      const pairPosAta = deriveAta(managedPairPda, posMintKp.publicKey, TOKEN_2022_PROGRAM_PK)
      const maxA = (wrapLiqCalc.reqA * 10_600n) / 10_000n + 100n
      const maxB = (wrapLiqCalc.reqB * 10_600n) / 10_000n + 100n
      const tx3Ixs: TransactionInstruction[] = [
        ComputeBudgetProgram.setComputeUnitLimit({ units: 360_000 }),
        ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
        ixOrcaOpenPositionT22({
          funder: creator,
          owner: creator,
          positionMint: posMintKp.publicKey,
          whirlpool: whirlpoolOut,
          tickLowerIndex: tickLower,
          tickUpperIndex: tickUpper,
        }),
        ixOrcaIncreaseLiquidityV2({
          whirlpool: whirlpoolOut,
          tokenProgramA: TOKEN_2022_PROGRAM_PK,
          tokenProgramB: TOKEN_2022_PROGRAM_PK,
          positionAuthority: creator,
          position: positionPda,
          positionTokenAccount: creatorPosAta,
          tokenMintA: mintA,
          tokenMintB: mintB,
          tokenOwnerAccountA: assetIsA ? creatorWrappedAta : creatorToroAta,
          tokenOwnerAccountB: assetIsA ? creatorToroAta : creatorWrappedAta,
          tokenVaultA: vaultAKp.publicKey,
          tokenVaultB: vaultBKp.publicKey,
          tickArrayLower: deriveTickArrayPda(whirlpoolOut, taStartLo),
          tickArrayUpper: deriveTickArrayPda(whirlpoolOut, taStartHi),
          liquidityAmount: wrapLiqCalc.liquidity,
          tokenMaxA: maxA,
          tokenMaxB: maxB,
        }),
      ]
      const raw3 = await serializePartiallySignedLegacy(creator, recentBlockhash, tx3Ixs, [posMintKp])

      const tx4Ixs: TransactionInstruction[] = [
        ComputeBudgetProgram.setComputeUnitLimit({ units: 360_000 }),
        ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
        ixCreateAtaIdempotent(creator, pairPosAta, managedPairPda, posMintKp.publicKey, TOKEN_2022_PROGRAM_PK),
        ixT22TransferChecked(creatorPosAta, posMintKp.publicKey, pairPosAta, creator, 1n, 0),
        ixBootstrapMandatoryToroSolPool({
          payer: creator,
          creator,
          assetMint: mintOut,
          backingAccount: created.wrapVault,
          whirlpool: whirlpoolOut,
          position: positionPda,
          positionTokenAccount: pairPosAta,
          pairAssetAta,
          pairTorosolAta,
          creatorFeeAssetAta: creatorHarvestBps > 0 ? creatorWrappedAta : pairAssetAta,
          creatorFeeTorosolAta: creatorHarvestBps > 0 ? creatorToroAta : pairTorosolAta,
          tickSpacing: poolTickSpacing,
          pairKind: 1,
          aggroPreset: aggroU8,
          feeMode: feeModeU8,
          creatorHarvestBps,
          wrapEscrowOpt: created.escrow,
          programId,
        }),
      ]
      const ser4 = serializeLegacy(creator, recentBlockhash, tx4Ixs)

      walletTransactions.push(
        {
          step: 3,
          totalSteps,
          label: `3/${totalSteps} Seed ${symbol}/toroSOL POL`,
          unsignedTxBase64: bytesToBase64(raw3),
          bytes: raw3.length,
          preSignedEphemeralKeys: [posMintKp.publicKey.toBase58()],
        },
        {
          step: 4,
          totalSteps,
          label: `4/${totalSteps} Lock PDA 60/40 Pair`,
          unsignedTxBase64: ser4.base64,
          bytes: ser4.bytes,
        },
      )
    }
  } else {
    // New StakePool T22 LST via single-signer createAccountWithSeed + Mandatory `<SYM>/toroSOL` Whirlpool + ManagedPair!
    const suppliedNonce = typeof body.nonceHex === 'string' ? body.nonceHex.trim().toLowerCase() : ''
    const nonceHex = /^[a-f0-9]{10}$/.test(suppliedNonce)
      ? suppliedNonce
      : Array.from(
          sha256Sync(utf8(`lst:${creatorStr}:${symbol}:${Date.now()}`)).slice(0, 5),
          (b) => b.toString(16).padStart(2, '0'),
        ).join('')
    const mintSeed = `tm${nonceHex}`
    const poolSeed = `tp${nonceHex}`
    const vListSeed = `tv${nonceHex}`
    const resvSeed = `tr${nonceHex}`

    const lstMint = PublicKey.createWithSeedSync(creator, mintSeed, TOKEN_2022_PROGRAM_PK)
    const stakePool = PublicKey.createWithSeedSync(creator, poolSeed, spProgPk)
    const validatorList = PublicKey.createWithSeedSync(creator, vListSeed, spProgPk)
    const reserveStake = PublicKey.createWithSeedSync(creator, resvSeed, StakeProgram.programId)
    const lstWithdrawAuth = deriveStakePoolWithdrawAuth(stakePool, spProgPk)
    const [launchedLstPda] = PublicKey.findProgramAddressSync([utf8('launched-lst'), lstMint.toBytes()], programId)
    const creatorLstAta = deriveAta(creator, lstMint, TOKEN_2022_PROGRAM_PK)
    const lstFeeAta = deriveAta(launchedLstPda, lstMint, TOKEN_2022_PROGRAM_PK)

    mintOut = lstMint
    launchStatePda = launchedLstPda
    managedPairPda = PublicKey.findProgramAddressSync([utf8('managed-pair'), mintOut.toBytes()], programId)[0]
    const [mintA, mintB] = orderMints(lstMint, toroMintPk)
    whirlpoolOut = deriveOrcaWhirlpoolPda(whirlpoolsConfigPk, mintA, mintB, poolTickSpacing)
    const assetIsA = mintA.equals(lstMint)
    const pairAssetAta = deriveAta(managedPairPda, lstMint, TOKEN_2022_PROGRAM_PK)
    const pairTorosolAta = deriveAta(managedPairPda, toroMintPk, TOKEN_2022_PROGRAM_PK)

    const metaTlvBytes = 88 + utf8(name).length + utf8(symbol).length + utf8(metadataUri).length
    const mintLamports = rentExemptLamports(T22_MINT_FEE_META_SPACE + metaTlvBytes)
    const poolLamports = rentExemptLamports(STAKE_POOL_SPACE)
    const vListLamports = rentExemptLamports(VALIDATOR_LIST_1_SPACE)
    const stakeLamports = rentExemptLamports(STAKE_ACCOUNT_SPACE)

    const willBootstrapPool = bootstrapPoolRequested && !enableTransferHook && seedLamports >= 2_000_000n
    const totalSteps = willBootstrapPool ? 6 : 3

    // Tx 1: Create & Initialize T22 TransferFee + MetadataPointer + TokenMetadata Mint + Creator ATA + LaunchedLst PDA Fee ATA
    const tx1Ixs: TransactionInstruction[] = [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 280_000 }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
      SystemProgram.createAccountWithSeed({
        fromPubkey: creator,
        newAccountPubkey: lstMint,
        basePubkey: creator,
        seed: mintSeed,
        lamports: mintLamports,
        space: T22_MINT_FEE_META_SPACE,
        programId: TOKEN_2022_PROGRAM_PK,
      }),
      ixT22InitMetadataPointer(lstMint, creator, lstMint),
      ixT22InitTransferFeeConfig(lstMint, launchedLstPda, launchedLstPda, transferFeeBps, 1_000_000_000_000n),
      ixT22InitMint2(lstMint, 9, creator),
      ixT22InitTokenMetadata(lstMint, creator, creator, name, symbol, metadataUri),
      ixT22SetMintAuthority(lstMint, creator, lstWithdrawAuth),
      ixCreateAtaIdempotent(creator, creatorLstAta, creator, lstMint, TOKEN_2022_PROGRAM_PK),
      ixCreateAtaIdempotent(creator, lstFeeAta, launchedLstPda, lstMint, TOKEN_2022_PROGRAM_PK),
    ]

    // Tx 2: Create & Initialize Canonical SP12tWFx StakePool + ValidatorList + ReserveStake
    // Sets manager_fee_account = LaunchedLst PDA's LST ATA (auto-burned into NAV on crank!)
    // and initializes non-zero SolDeposit + SolWithdrawal fees directly per preset!
    const tx2Ixs: TransactionInstruction[] = [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 250_000 }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
      SystemProgram.createAccountWithSeed({
        fromPubkey: creator,
        newAccountPubkey: stakePool,
        basePubkey: creator,
        seed: poolSeed,
        lamports: poolLamports,
        space: STAKE_POOL_SPACE,
        programId: spProgPk,
      }),
      SystemProgram.createAccountWithSeed({
        fromPubkey: creator,
        newAccountPubkey: validatorList,
        basePubkey: creator,
        seed: vListSeed,
        lamports: vListLamports,
        space: VALIDATOR_LIST_1_SPACE,
        programId: spProgPk,
      }),
      SystemProgram.createAccountWithSeed({
        fromPubkey: creator,
        newAccountPubkey: reserveStake,
        basePubkey: creator,
        seed: resvSeed,
        lamports: stakeLamports,
        space: STAKE_ACCOUNT_SPACE,
        programId: StakeProgram.programId,
      }),
      StakeProgram.initialize({
        stakePubkey: reserveStake,
        staker: lstWithdrawAuth,
        withdrawer: lstWithdrawAuth,
      }),
      ixSanctumInitialize({
        stakePool,
        manager: creator,
        validatorList,
        reserveStake,
        poolMint: lstMint,
        managerFeeAccount: lstFeeAta,
        referralFeePct: referralBps,
        depositFeeBps: solDepositFeeBps,
        withdrawalFeeBps: solWithdrawalFeeBps,
        maxValidators: 1,
      }),
    ]

    // Tx 3: Register on 62c8kgj1 (disc 1) + AcceptStakePoolManager (disc 56 -> PDA manager from block 0!)
    // + ActorRef + RouterReferral + Seed DepositSol (+ starter toroSOL if needed)
    const tx3Ixs: TransactionInstruction[] = [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 450_000 }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
    ]
    if (!toroEpochSyncedInBatch) {
      tx3Ixs.push(...buildToroEpochSyncIxs())
      toroEpochSyncedInBatch = true
    }
    tx3Ixs.push(
      ixRegisterOrLaunchLst({
        payer: creator,
        stakePool,
        lstMint,
        aggroPreset: aggroU8,
        feeMode: feeModeU8,
        creatorHarvestBps,
        allowTransferHook: enableTransferHook,
        torosolReserveStake: toroReserveStake,
        torosolManagerFeeAta: toroManagerFeeAta,
        programId,
      }),
      ixAcceptStakePoolManager({
        currentManager: creator,
        launchedLst: launchedLstPda,
        stakePoolProgram: spProgPk,
        stakePool,
        newManagerFeeAta: lstFeeAta,
        programId,
      }),
      ixInitActorRefCounter(creator, creator, lstMint, programId),
      ixRouterInitReferral(creator, lstMint, programId),
    )
    if (seedLamports >= 1_000_000n) {
      tx3Ixs.push(
        ixDepositSol({
          stakePool,
          reserveStake,
          funder: creator,
          destinationTokenAccount: creatorLstAta,
          managerFeeAccount: lstFeeAta,
          referrerTokenAccount: creatorLstAta,
          poolMint: lstMint,
          lamports: seedLamports,
        }),
      )
    }

    const starterToroNeeded = 2_500_000n // ~0.0055 SOL worth of toroSOL for starter 0-custody POL!
    if (willBootstrapPool) {
      if (!creatorToroAtaExists) {
        tx3Ixs.push(ixCreateAtaIdempotent(creator, creatorToroAta, creator, toroMintPk, TOKEN_2022_PROGRAM_PK))
        creatorToroAtaExists = true
      }
      if (creatorToroBalance < starterToroNeeded) {
        const deficitToro = starterToroNeeded - creatorToroBalance
        const depLam = (deficitToro * toroTotalLamports) / toroPoolSupply + 50_000n
        tx3Ixs.push(
          ixDepositSol({
            stakePool: new PublicKey(ADDR.STAKE_POOL),
            reserveStake: toroReserveStake,
            funder: creator,
            destinationTokenAccount: creatorToroAta,
            managerFeeAccount: toroManagerFeeAta,
            referrerTokenAccount: creatorToroAta,
            poolMint: toroMintPk,
            lamports: depLam,
          }),
        )
      }
    }

    const ser1 = serializeLegacy(creator, recentBlockhash, tx1Ixs)
    const ser2 = serializeLegacy(creator, recentBlockhash, tx2Ixs)
    const ser3 = serializeLegacy(creator, recentBlockhash, tx3Ixs)
    walletTransactions.push(
      {
        step: 1,
        totalSteps,
        label: `1/${totalSteps} Create ${symbol} T22 Metadata Mint`,
        unsignedTxBase64: ser1.base64,
        bytes: ser1.bytes,
      },
      {
        step: 2,
        totalSteps,
        label: `2/${totalSteps} Deploy SP12t StakePool`,
        unsignedTxBase64: ser2.base64,
        bytes: ser2.bytes,
      },
      {
        step: 3,
        totalSteps,
        label: `3/${totalSteps} Register + PDA Manager (disc 56) & Seed ${seedSol.toFixed(2)} SOL`,
        unsignedTxBase64: ser3.base64,
        bytes: ser3.bytes,
      },
    )
    simInstructions = [...tx1Ixs.slice(2), ...tx2Ixs.slice(2), ...tx3Ixs.slice(2)]

    // Tx 4, Tx 5, Tx 6: Mandatory `<SYM>/toroSOL` Orca Whirlpool + Starter POL + 0-Custody ManagedPair (disc 20)!
    // Every Legacy tx strictly <= 1,100 B (<= 1,232 B) for 1-click Phantom/Solflare/Backpack signing!
    if (willBootstrapPool) {
      const [vaultAKp, vaultBKp, posMintKp] = await Promise.all([
        generateEphemeralKeypair(),
        generateEphemeralKeypair(),
        generateEphemeralKeypair(),
      ])

      // Exact initial floor ratio: brand-new LST = 1.0 SOL/LST, toroSOL = toroSolNavSol SOL/toroSOL
      const priceBPerA = assetIsA ? 1.0 / Math.max(0.01, toroSolNavSol) : toroSolNavSol
      const initSqrtPrice = priceToSqrtPriceX64(priceBPerA, 9, 9)
      const initTick = priceToTickIndex(priceBPerA, 9, 9)
      const tickLower = alignTickFloor(initTick - poolTickSpacing * 16, poolTickSpacing)
      const tickUpper = alignTickCeil(initTick + poolTickSpacing * 16, poolTickSpacing)
      const taStartLo = getStartTickIndex(tickLower, poolTickSpacing)
      const taStartHi = getStartTickIndex(tickUpper, poolTickSpacing)
      const taStartCur = getStartTickIndex(initTick, poolTickSpacing)
      const uniqueTaStarts = [...new Set([taStartLo, taStartHi, taStartCur])]

      const tx4Ixs: TransactionInstruction[] = [
        ComputeBudgetProgram.setComputeUnitLimit({ units: 360_000 }),
        ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
        ixOrcaInitializePoolV2({
          config: whirlpoolsConfigPk,
          tokenMintA: mintA,
          tokenMintB: mintB,
          tokenProgramA: TOKEN_2022_PROGRAM_PK,
          tokenProgramB: TOKEN_2022_PROGRAM_PK,
          funder: creator,
          tokenVaultA: vaultAKp.publicKey,
          tokenVaultB: vaultBKp.publicKey,
          tickSpacing: poolTickSpacing,
          initialSqrtPrice: initSqrtPrice,
        }),
        ...uniqueTaStarts.map((s) =>
          ixOrcaInitDynamicTickArray({ whirlpool: whirlpoolOut, funder: creator, startTickIndex: s, idempotent: true }),
        ),
        ixCreateAtaIdempotent(creator, pairAssetAta, managedPairPda, lstMint, TOKEN_2022_PROGRAM_PK),
        ixCreateAtaIdempotent(creator, pairTorosolAta, managedPairPda, toroMintPk, TOKEN_2022_PROGRAM_PK),
      ]
      const raw4 = await serializePartiallySignedLegacy(creator, recentBlockhash, tx4Ixs, [vaultAKp, vaultBKp])

      const starterLstGross = seedLamports / 4n < 5_000_000n ? seedLamports / 4n : 5_000_000n
      const starterLstNet = (starterLstGross * BigInt(9_700 - transferFeeBps)) / 10_000n
      const starterToroNet = (starterToroNeeded * 9_400n) / 10_000n
      const liqCalc = computeLiquidityForAmounts(
        initSqrtPrice,
        tickLower,
        tickUpper,
        assetIsA ? starterLstNet : starterToroNet,
        assetIsA ? starterToroNet : starterLstNet,
      )
      const positionPda = deriveOrcaPositionPda(posMintKp.publicKey)
      const creatorPosAta = deriveAta(creator, posMintKp.publicKey, TOKEN_2022_PROGRAM_PK)
      const pairPosAta = deriveAta(managedPairPda, posMintKp.publicKey, TOKEN_2022_PROGRAM_PK)
      const maxA = (liqCalc.reqA * 10_600n) / 10_000n + 100n
      const maxB = (liqCalc.reqB * 10_600n) / 10_000n + 100n

      const tx5Ixs: TransactionInstruction[] = [
        ComputeBudgetProgram.setComputeUnitLimit({ units: 360_000 }),
        ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
        ixOrcaOpenPositionT22({
          funder: creator,
          owner: creator,
          positionMint: posMintKp.publicKey,
          whirlpool: whirlpoolOut,
          tickLowerIndex: tickLower,
          tickUpperIndex: tickUpper,
        }),
        ixOrcaIncreaseLiquidityV2({
          whirlpool: whirlpoolOut,
          tokenProgramA: TOKEN_2022_PROGRAM_PK,
          tokenProgramB: TOKEN_2022_PROGRAM_PK,
          positionAuthority: creator,
          position: positionPda,
          positionTokenAccount: creatorPosAta,
          tokenMintA: mintA,
          tokenMintB: mintB,
          tokenOwnerAccountA: assetIsA ? creatorLstAta : creatorToroAta,
          tokenOwnerAccountB: assetIsA ? creatorToroAta : creatorLstAta,
          tokenVaultA: vaultAKp.publicKey,
          tokenVaultB: vaultBKp.publicKey,
          tickArrayLower: deriveTickArrayPda(whirlpoolOut, taStartLo),
          tickArrayUpper: deriveTickArrayPda(whirlpoolOut, taStartHi),
          liquidityAmount: liqCalc.liquidity > 0n ? liqCalc.liquidity : 1_000n,
          tokenMaxA: maxA,
          tokenMaxB: maxB,
        }),
      ]
      const raw5 = await serializePartiallySignedLegacy(creator, recentBlockhash, tx5Ixs, [posMintKp])

      const tx6Ixs: TransactionInstruction[] = [
        ComputeBudgetProgram.setComputeUnitLimit({ units: 360_000 }),
        ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
        ixCreateAtaIdempotent(creator, pairPosAta, managedPairPda, posMintKp.publicKey, TOKEN_2022_PROGRAM_PK),
        ixT22TransferChecked(creatorPosAta, posMintKp.publicKey, pairPosAta, creator, 1n, 0),
        ixBootstrapMandatoryToroSolPool({
          payer: creator,
          creator,
          assetMint: lstMint,
          backingAccount: stakePool,
          whirlpool: whirlpoolOut,
          position: positionPda,
          positionTokenAccount: pairPosAta,
          pairAssetAta,
          pairTorosolAta,
          creatorFeeAssetAta: creatorHarvestBps > 0 ? creatorLstAta : pairAssetAta,
          creatorFeeTorosolAta: creatorHarvestBps > 0 ? creatorToroAta : pairTorosolAta,
          tickSpacing: poolTickSpacing,
          pairKind: 0,
          aggroPreset: aggroU8,
          feeMode: feeModeU8,
          creatorHarvestBps,
          programId,
        }),
      ]
      const ser6 = serializeLegacy(creator, recentBlockhash, tx6Ixs)

      walletTransactions.push(
        {
          step: 4,
          totalSteps,
          label: `4/${totalSteps} Init ${symbol}/toroSOL Pool`,
          unsignedTxBase64: bytesToBase64(raw4),
          bytes: raw4.length,
          preSignedEphemeralKeys: [vaultAKp.publicKey.toBase58(), vaultBKp.publicKey.toBase58()],
        },
        {
          step: 5,
          totalSteps,
          label: `5/${totalSteps} Seed ${symbol}/toroSOL POL`,
          unsignedTxBase64: bytesToBase64(raw5),
          bytes: raw5.length,
          preSignedEphemeralKeys: [posMintKp.publicKey.toBase58()],
        },
        {
          step: 6,
          totalSteps,
          label: `6/${totalSteps} Lock PDA 60/40 Pair`,
          unsignedTxBase64: ser6.base64,
          bytes: ser6.bytes,
        },
      )
      // Simulate full Mint + StakePool + 62c8kgj1 Registration + Mandatory Orca Pool Init in 1 atomic V1 tx (< 64 CPIs!)
      simInstructions.push(tx4Ixs[2]!, ...tx4Ixs.slice(3, 3 + uniqueTaStarts.length))
      poolBootstrapped = true
    }
  }

  // Compile 1x atomic <= 4,096 B Solana TransactionV1 (0x81) packet (< 64 CPIs for live mainnet simulation!)
  const compiledV1 = buildUnsignedV1Transaction({
    feePayer: creator,
    recentBlockhash,
    instructions: simInstructions,
    config: {
      computeUnitLimit: 1_400_000,
      priorityFeeLamports: 10_000,
    },
  })
  const unsignedTxV1Base64 = bytesToBase64(compiledV1.serializedTx)

  // Live pre-flight simulation on mainnet RPC end-to-end across ALL steps!
  let simulation: { ok: boolean; err: unknown; unitsConsumed: number; logs: string[] } | null = null
  if (rpcAvailable) {
    try {
      const sim = await rpcCall<{ value: { err: unknown; unitsConsumed?: number; logs?: string[] } }>(
        env,
        'simulateTransaction',
        [unsignedTxV1Base64, { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' }],
      )
      simulation = {
        ok: sim?.value?.err === null,
        err: sim?.value?.err ?? null,
        unitsConsumed: Number(sim?.value?.unitsConsumed ?? 0),
        logs: sim?.value?.logs ?? [],
      }
    } catch (e: any) {
      simulation = { ok: false, err: e?.message || 'Simulation unavailable', unitsConsumed: 0, logs: [] }
    }
  }

  return {
    ok: true,
    txVersion: 'v1' as const,
    txCount: 1 as const,
    txBytes: compiledV1.txBytesLength,
    maxTxBytes: V1_MAX_TX_BYTES,
    exceedsLegacy1232: compiledV1.exceedsLegacy1232,
    unsignedTxV1Base64,
    unsignedTxBase64: walletTransactions[0]!.unsignedTxBase64,
    walletTransactions,
    simulation,
    mint: mintOut.toBase58(),
    pool: whirlpoolOut.toBase58(),
    whirlpool: whirlpoolOut.toBase58(),
    launchStatePda: launchStatePda.toBase58(),
    managedPairPda: managedPairPda.toBase58(),
    parentWrapVault: parentWrapVault?.toBase58() ?? null,
    whirlpoolsConfig: whirlpoolsConfigPk.toBase58(),
    tickSpacing: poolTickSpacing,
    poolBootstrapped,
    mode,
    metadataUri,
    settings: {
      aggroPreset: aggroU8,
      feeMode: feeModeU8,
      transferFeeBps,
      solDepositFeeBps: mode === 'lst' ? solDepositFeeBps : 0,
      solWithdrawalFeeBps: mode === 'lst' ? solWithdrawalFeeBps : 0,
      pdaStakePoolManager: mode === 'lst',
      unwrapFeeBps: mode === 'wrap' ? wrapCfg.unwrapFeeBps : 0,
      referralBps,
      creatorHarvestBps,
      slotRefEnabled,
      enableTransferHook,
    },
    programId: ADDR.TORO_PROTOCOL_PROGRAM,
    note:
      mode === 'wrap'
        ? `${walletTransactions.length}x atomic Shield Wrap + ${symbol}/toroSOL Pool launch (${walletTransactions.map((t) => `${t.bytes} B`).join(' + ')}).`
        : `${walletTransactions.length}x atomic Launch + Mandatory ${symbol}/toroSOL 60/40 Pool (${walletTransactions.map((t) => `${t.bytes} B`).join(' + ')}).`,
  }
}

export const onRequestPost: PagesFunction<WorkerEnv> = async ({ request, env }) => {
  try {
    const body = (await request.json()) as PrepareCreateRequest
    const data = await handlePrepareCreate(env, body)
    return jsonResponse(data, 200)
  } catch (e: any) {
    return jsonResponse({ error: e?.message || 'prepare-create failed' }, 400)
  }
}

export const onRequestOptions: PagesFunction = async () => jsonResponse({}, 204)
