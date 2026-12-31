// POST /api/prepare-create
// Builds real, bit-exact, live-mainnet-simulated launch transactions against
// LIVE Wave 4 sBPFv3 `toro_protocol` v2 (`62sN5ruWpmEssLxmfwgvEPpsE9oAcUAhJgtWeDdNahHP`)
// (`ProtocolConfig` `BGVjJcqdaGMJVZ1x8Ry4JqoF6bW2TQhtaJobZqKVVR1g`) for ANY connected Solana wallet:
// - `mode: "wrap"` (PR #694 Shield Wrap / Recursive Shield x2+ with full custom degen fee knobs):
//   * Custom `aggroPreset = 255` (CUSTOM) or meme presets (`pure-1-1`, `chill`, `degen-burn`, `ponzi-max`, `full-send`)
//   * Realtime Mint/Wrap + Burn/Unwrap fee (`0..1000 bps`, symmetric on `create_wrapped_mint`, retained 100% in escrow)
//   * Custom Token-2022 `transferFeeBps` (`0..1000 bps`), `burnShareBps` (`5000..9000`), `creatorHarvestBps` (`0..2000`),
//     `referralBps` (`0..100`), PR #1508 quadratic anti-bot `SlotReferenceFee` (up to 50%)
//   * Defaults to 1-tx pure wrap launch (`bootstrapPool: false`) so ANY wallet with ~0.04 SOL launches in 1 signature;
//     `bootstrapPool: true` optionally builds `<SYM>/toroSOL` Orca Whirlpool + 0-custody `ManagedPair` (disc 20)
// - `mode: "lst"` (New SP12tWFx StakePool T22 LST with independent `solDepositFeeBps` 0..1000 & `solWithdrawalFeeBps` 0..1000)
// ZERO KV writes!

import { derive, finiteOrNull } from '../../src/lib/nullable'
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
  type WorkerEnv, fetchLiveTorosolT22FeeBps } from './_shared'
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
import { buildPinocchioCreateWrapTx, PINOCCHIO_BACKPOINTER_LEN } from './_pinocchioWrap'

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
  aggroPreset?: 'pure-1-1' | 'chill' | 'balanced' | 'most-aggro' | 'aggro' | 'degen-burn' | 'ponzi-max' | 'full-send' | 'custom' | string
  feeRegime?: 'composable' | 'balanced' | 'burn-engine' | string
  feeMode?: 'CreatorSet' | 'AutoTwap' | 'Hybrid' | string
  transferFeeBps?: number
  minTransferFeeBps?: number
  maxTransferFeeBps?: number
  mintBurnFeeBps?: number
  unwrapFeeBps?: number
  burnShareBps?: number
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

export interface WrapFloorLiftPreview {
  roundTripBps: number
  mintFeeBps: number
  burnFeeBps: number
  transferFeeBps: number
  burnShareBps: number
  protocolSinkBps: number
  keeperTipBps: number
  creatorHarvestBps: number
  effectiveT22BurnPerVolBps: number
  floorLiftAt1xVolPct: number
  floorLiftAt10xVolPct: number
  antiBotMaxBps: number
}

export function computeWrapFloorLiftPreview(args: {
  mintFeeBps: number
  burnFeeBps: number
  transferFeeBps: number
  burnShareBps: number
  creatorHarvestBps: number
  slotRefEnabled: boolean
  protocolSinkBps?: number
  keeperTipBps?: number
}): WrapFloorLiftPreview {
  const mintFeeBps = Math.max(0, Math.min(9500, Math.round(args.mintFeeBps)))
  const burnFeeBps = Math.max(0, Math.min(9500, Math.round(args.burnFeeBps)))
  const transferFeeBps = Math.max(0, Math.min(9900, Math.round(args.transferFeeBps)))
  const burnShareBps = Math.max(5000, Math.min(10_000, Math.round(args.burnShareBps)))
  const protocolSinkBps = args.protocolSinkBps ?? (transferFeeBps > 1000 ? 0 : 1000)
  const keeperTipBps = args.keeperTipBps ?? (transferFeeBps > 1000 ? 0 : 150)
  const creatorHarvestBps = Math.max(0, Math.min(2000, Math.round(args.creatorHarvestBps)))
  const topCutBps = Math.min(4000, protocolSinkBps + keeperTipBps + creatorHarvestBps)
  const netRemainderShare = Math.max(0, 1 - topCutBps / 10_000)
  const effectiveBurnFrac = Math.min(0.95, (transferFeeBps / 10_000) * netRemainderShare * (burnShareBps / 10_000))
  const retainPer1x = Math.max(0.05, 1 - effectiveBurnFrac)
  const avgMintBurnRetention = (mintFeeBps + burnFeeBps) / 20_000
  const lift1x = Math.min(99_999, ((1 + avgMintBurnRetention) / retainPer1x - 1) * 100)
  const lift10x = Math.min(99_999, ((1 + avgMintBurnRetention) / Math.pow(retainPer1x, 10) - 1) * 100)
  return {
    roundTripBps: mintFeeBps + burnFeeBps,
    mintFeeBps,
    burnFeeBps,
    transferFeeBps,
    burnShareBps,
    protocolSinkBps,
    keeperTipBps,
    creatorHarvestBps,
    effectiveT22BurnPerVolBps: Number((effectiveBurnFrac * 10_000).toFixed(2)),
    floorLiftAt1xVolPct: Number(lift1x.toFixed(2)),
    floorLiftAt10xVolPct: Number(lift10x.toFixed(2)),
    antiBotMaxBps: args.slotRefEnabled ? 5000 : 0,
  }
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

const AGGRO_PRESET_CUSTOM = 255

function resolveDegenFeePreset(body: PrepareCreateRequest, mode: 'lst' | 'wrap' = 'wrap'): {
  presetKey: string
  aggroU8: number
  lstAggroU8: number
  transferFeeBps: number
  minBps: number
  maxBps: number
  unwrapFeeBps: number
  burnShareBps: number
  solDepositFeeBps: number
  solWithdrawalFeeBps: number
  defaultSlotRef: boolean
} {
  const rawPreset = String(body.aggroPreset || '').trim().toLowerCase()
  const rawRegime = String(body.feeRegime || '').trim().toLowerCase()
  const feeModeU8 = feeModeToU8(body.feeMode)

  let presetKey = 'degen-burn'
  let lstAggroU8 = 2
  let baseT22 = 250
  let baseMintBurn = 100
  let baseBurnShare = 8000
  let baseDep = 100
  let baseWdr = 100
  const defaultSlotRef = true

  if (rawPreset === 'pure-1-1' || rawPreset === 'pure') {
    presetKey = 'pure-1-1'
    lstAggroU8 = 0
    baseT22 = 50
    baseMintBurn = 0
    baseBurnShare = 6000
    baseDep = 0
    baseWdr = 0
  } else if (rawPreset === 'chill' || rawPreset === '0' || rawRegime === 'composable') {
    presetKey = 'chill'
    lstAggroU8 = 0
    baseT22 = 100
    baseMintBurn = 25
    baseBurnShare = 6000
    baseDep = 25
    baseWdr = 25
  } else if (rawPreset === 'balanced' || rawPreset === '1' || rawRegime === 'balanced') {
    presetKey = 'balanced'
    lstAggroU8 = 1
    baseT22 = 125
    baseMintBurn = 25
    baseBurnShare = 6000
    baseDep = 35
    baseWdr = 50
  } else if (rawPreset === 'spicy-10' || rawPreset === 'spicy') {
    presetKey = 'spicy-10'
    lstAggroU8 = 2
    baseT22 = 1000
    baseMintBurn = 100
    baseBurnShare = 9000
    baseDep = 500
    baseWdr = 500
  } else if (rawPreset === 'ponzi-25' || rawPreset === 'ponzi25') {
    presetKey = 'ponzi-25'
    lstAggroU8 = 2
    baseT22 = 2500
    baseMintBurn = 0
    baseBurnShare = 10_000
    baseDep = 2500
    baseWdr = 2500
  } else if (rawPreset === 'nuclear-50' || rawPreset === 'nuke-50' || rawPreset === 'nuclear') {
    presetKey = 'nuclear-50'
    lstAggroU8 = 2
    baseT22 = 5000
    baseMintBurn = 0
    baseBurnShare = 10_000
    baseDep = 5000
    baseWdr = 5000
  } else if (rawPreset === 'full-send-90' || rawPreset === 'send-90' || rawPreset === '90') {
    presetKey = 'full-send-90'
    lstAggroU8 = 2
    baseT22 = 9000
    baseMintBurn = 0
    baseBurnShare = 10_000
    baseDep = 9000
    baseWdr = 9000
  } else if (rawPreset === 'ponzi-max' || rawPreset === 'ponzi') {
    presetKey = 'ponzi-max'
    lstAggroU8 = 2
    baseT22 = 690
    baseMintBurn = 500
    baseBurnShare = 9000
    baseDep = 500
    baseWdr = 500
  } else if (rawPreset === 'full-send' || rawPreset === 'fullsend' || rawPreset === '10-10') {
    presetKey = 'full-send'
    lstAggroU8 = 2
    baseT22 = 1000
    baseMintBurn = 1000
    baseBurnShare = 9000
    baseDep = 1000
    baseWdr = 1000
  } else if (rawPreset === 'most-aggro' || rawPreset === 'aggro' || rawPreset === '2' || rawRegime === 'burn-engine') {
    presetKey = 'most-aggro'
    lstAggroU8 = 2
    baseT22 = 200
    baseMintBurn = 25
    baseBurnShare = 6000
    baseDep = 75
    baseWdr = 100
  } else if (rawPreset === 'custom' || rawPreset === '255') {
    presetKey = 'custom'
    lstAggroU8 = 2
    baseT22 = 250
    baseMintBurn = 100
    baseBurnShare = 8000
    baseDep = 100
    baseWdr = 100
  } else {
    // Default: DEGEN BURN (1.0% Mint/Burn, 2.5% T22 Tax, 80% Burn, Anti-Bot ON)
    presetKey = 'degen-burn'
    lstAggroU8 = 2
    baseT22 = 250
    baseMintBurn = 100
    baseBurnShare = 8000
    baseDep = 100
    baseWdr = 100
  }

  const clampBps = (val: unknown, min: number, max: number, fallback: number): number => {
    if (val === undefined || val === null || val === '') return fallback
    const n = Number(val)
    if (!Number.isFinite(n)) return fallback
    return Math.max(min, Math.min(max, Math.round(n)))
  }

  const maxT22Cap = mode === 'lst' ? 9500 : 9900
  const transferFeeBps = clampBps(body.transferFeeBps, 0, maxT22Cap, baseT22)
  const usesPinocchio = mode === 'wrap' && transferFeeBps > 1000
  const defaultMin = feeModeU8 === 0 || usesPinocchio ? transferFeeBps : Math.max(0, Math.min(transferFeeBps, Math.round(transferFeeBps * 0.5)))
  const defaultMax = feeModeU8 === 0 || usesPinocchio ? transferFeeBps : Math.min(1000, Math.max(transferFeeBps, Math.round(transferFeeBps * 1.5)))
  const minBps = Math.min(transferFeeBps, clampBps(body.minTransferFeeBps, 0, transferFeeBps, defaultMin))
  const maxBps = Math.max(transferFeeBps, clampBps(body.maxTransferFeeBps, transferFeeBps, maxT22Cap, defaultMax))
  const unwrapFeeBps = usesPinocchio
    ? 0
    : clampBps(
        body.mintBurnFeeBps !== undefined ? body.mintBurnFeeBps : body.unwrapFeeBps,
        0,
        1000,
        baseMintBurn,
      )
  const burnShareBps = usesPinocchio ? 10_000 : clampBps(body.burnShareBps, 5000, 9000, baseBurnShare)
  const solDepositFeeBps = clampBps(body.solDepositFeeBps, 0, 9500, baseDep)
  const solWithdrawalFeeBps = clampBps(body.solWithdrawalFeeBps, 0, 9500, baseWdr)

  // Always pass AGGRO_PRESET_CUSTOM (255) on 62sN5ruW create_wrapped_mint so exact custom T22/min/max bounds apply on-chain
  return {
    presetKey,
    aggroU8: AGGRO_PRESET_CUSTOM,
    lstAggroU8,
    transferFeeBps,
    minBps,
    maxBps,
    unwrapFeeBps,
    burnShareBps,
    solDepositFeeBps,
    solWithdrawalFeeBps,
    defaultSlotRef: usesPinocchio ? false : defaultSlotRef,
  }
}

function feeModeToU8(raw: string | undefined): number {
  const s = String(raw || 'AutoTwap').toLowerCase()
  if (s.includes('creator') || s === 'locked' || s === '0') return 0
  if (s.includes('hybrid') || s === '2') return 2
  return 1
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
      ? concatBytes(writeU64LE(10_000n), writeU64LE(BigInt(Math.min(9_500, Math.round(bps)))))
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
  burnShareBps: number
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
      u16LE(Math.max(5000, Math.min(9000, params.burnShareBps))), // 50%..90% burn / remainder Auto-LP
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
  creatorFeeAccount?: PublicKey
  aggroPreset: number
  feeMode: number
  transferFeeBps: number
  minBps: number
  maxBps: number
  unwrapFeeBps: number
  burnShareBps: number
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
  if (params.creatorFeeAccount && params.creatorHarvestBps > 0) {
    keys.push({ pubkey: params.creatorFeeAccount, isSigner: false, isWritable: false })
  }

  // Bit-exact 79-byte CreateWrappedMintParams layout verified byte-for-byte against wrap.rs:235-275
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
    u16LE(Math.min(2000, params.creatorHarvestBps)),
    u16LE(0), // protocol_fee_bps = 0 -> Rust adopts live ProtocolConfig.protocol_fee_bps dynamically!
    u16LE(150), // crank_tip_bps = 1.5%
    u16LE(Math.max(5000, Math.min(9000, params.burnShareBps))), // burn_share_bps (5000..9000)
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

/**
 * Computes Orca Whirlpool `IncreaseLiquidityV2` `tokenMax` accounting for Token-2022 transfer-fee
 * gross-up (`ceil(req * 10000 / (10000 - feeBps))`) + 3% slippage buffer + 1,000 atoms.
 * Prevents Orca `0x1781` (`TokenMaxExceeded`) at any T22 fee (e.g. 10% spicy = 1.1111x gross!).
 */
export function calcT22OrcaTokenMax(reqNet: bigint, feeBps: number): bigint {
  if (reqNet <= 0n) return 1_000n
  const keep = BigInt(Math.max(100, 10_000 - Math.max(0, Math.min(9_900, Math.round(feeBps)))))
  const grossUp = (reqNet * 10_000n + keep - 1n) / keep
  return (grossUp * 10_300n) / 10_000n + 1_000n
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
  burnShareBps: number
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
    u16LE(Math.max(5000, Math.min(9000, params.burnShareBps))), // Burn Floor / Auto-LP split
    u16LE(Math.min(2000, params.creatorHarvestBps)),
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
 * Dynamically discovers whether `underlyingMint` is itself a live `62sN5ruW` WrapVault's `wrapped_mint`
 * (offset 72) - ZERO hardcoded parent wrap tables!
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
        ADDR.TORO_PROTOCOL_V2_PROGRAM,
        {
          encoding: 'base64',
          commitment: 'confirmed',
          filters: [{ dataSize: 1744 }, { memcmp: { offset: 72, bytes: underlyingMintStr } }],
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

/** Market price in SOL, or null when there is none. Never a default: it sets a new pool's opening price. */
async function readMarketPriceSol(mint: string): Promise<number | null> {
  try {
    const r = await fetch(`https://lite-api.jup.ag/price/v3?ids=${mint},${ADDR.WSOL_MINT}`, { signal: AbortSignal.timeout(3_500) })
    if (!r.ok) return null
    const j = (await r.json()) as Record<string, { usdPrice?: number } | undefined>
    const px = derive([finiteOrNull(j?.[mint]?.usdPrice), finiteOrNull(j?.[ADDR.WSOL_MINT]?.usdPrice)], (a, b) => a / b)
    return px !== null && px > 0 ? px : null
  } catch {
    return null
  }
}

/** The live toroSOL transfer fee. Amounts signed by a wallet are never built from an assumed fee. */
async function requireToroFee(env: WorkerEnv): Promise<number> {
  const { bps } = await fetchLiveTorosolT22FeeBps(env)
  if (bps === null) throw new Error('The live toroSOL transfer fee could not be read. Try again in a moment.')
  return bps
}

/** `dryBuild` is for tests only: it builds with fixed defaults and a blockhash that can never land. */
export async function handlePrepareCreate(env: WorkerEnv, body: PrepareCreateRequest, dryBuild = false) {
  const creatorStr = String(body.creator || body.payer || body.wallet || body.walletAddress || '').trim()
  if (!creatorStr) throw new Error('Missing creator wallet address')
  const creator = new PublicKey(creatorStr)

  const mode: 'lst' | 'wrap' = body.mode === 'lst' ? 'lst' : 'wrap'
  const name = String(body.name || (mode === 'wrap' ? 'Turbo toroSOL' : 'Apex Toro SOL')).trim().slice(0, 32)
  const symbol = String(body.symbol || (mode === 'wrap' ? 'xTORO' : 'apexSOL')).trim().slice(0, 10)
  if (!name || !symbol) throw new Error('Missing token name or symbol')

  const metadataUri = String(body.metadataUri || body.metadataUrl || '').trim().slice(0, 140)
  const underlyingMintPk = new PublicKey(
    mode === 'wrap' && body.underlyingMint ? String(body.underlyingMint).trim() : mode === 'wrap' ? ADDR.TORO_MINT : ADDR.WSOL_MINT,
  )
  const whirlpoolsConfigPk = new PublicKey(
    body.whirlpoolsConfig ? String(body.whirlpoolsConfig).trim() : DEFAULT_ORCA_CONFIG,
  )

  const feeModeU8 = feeModeToU8(body.feeMode)
  const resolved = resolveDegenFeePreset(body, mode)
  const usesPinocchioWrap = mode === 'wrap' && resolved.transferFeeBps > 1000
  const aggroU8 = mode === 'wrap' ? resolved.aggroU8 : resolved.lstAggroU8
  const transferFeeBps = resolved.transferFeeBps
  const solDepositFeeBps = resolved.solDepositFeeBps
  const solWithdrawalFeeBps = resolved.solWithdrawalFeeBps
  const burnShareBps = resolved.burnShareBps
  const referralBps = Math.max(0, Math.min(100, Math.floor(Number(body.referralBps ?? 25) || 0)))
  const creatorHarvestBps = Math.max(0, Math.min(2000, Math.floor(Number(body.creatorHarvestBps ?? 0) || 0)))
  const rawSeedSol = Number(body.seedSol ?? 0.1)
  const seedSol = Number.isFinite(rawSeedSol) && rawSeedSol >= 0 ? Math.min(rawSeedSol, 100) : 0.1
  const seedLamports = seedSol >= 0.001 ? BigInt(Math.round(seedSol * 1e9)) : 0n
  const slotRefEnabled =
    body.slotReferenceFee === false || body.slotRefEnabled === false ? false : resolved.defaultSlotRef
  const enableTransferHook = body.enableTransferHook === true
  // Default false for fast 1-tx pure wrap launch (~0.04 SOL, 1 wallet signature); true optionally builds Orca Whirlpool
  const bootstrapPoolRequested = mode === 'wrap' ? body.bootstrapPool === true : body.bootstrapPool !== false

  const programId = new PublicKey(ADDR.TORO_PROTOCOL_V2_PROGRAM)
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
  let lastValidBlockHeight: number | null = null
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
  let solUsd: number | null = null
  let toroStakePoolRead = false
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
      rpcCall<{ value: { blockhash: string; lastValidBlockHeight?: number } }>(env, 'getLatestBlockhash', [{ commitment: 'confirmed' }]),
      rpcCall<{ epoch: number }>(env, 'getEpochInfo', [{ commitment: 'confirmed' }]),
      rpcCall<{ value: Array<{ owner?: string; data?: [string, string] } | null> }>(env, 'getMultipleAccounts', [
        keysToFetch,
        { encoding: 'base64', commitment: 'confirmed' },
      ]),
      mode === 'wrap' ? discoverParentWrapVaultOnChain(env, underlyingMintPk.toBase58()) : Promise.resolve(undefined),
    ])
    parentWrapVault = discoveredParent
    curEpoch = Number(epochRes.epoch)
    if (bhRes?.value?.blockhash) {
      recentBlockhash = bhRes.value.blockhash
      if (typeof bhRes.value.lastValidBlockHeight === 'number' && Number.isFinite(bhRes.value.lastValidBlockHeight)) {
        lastValidBlockHeight = bhRes.value.lastValidBlockHeight
      }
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
        toroStakePoolRead = true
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

  // The defaults above only serve offline dry builds, whose blockhash can never land. With a live blockhash,
  // fees, deposits and pool prices need the measured NAV.
  if (!rpcAvailable && !dryBuild) throw new Error('Solana could not be read, so no launch was built. Try again shortly.')
  if (rpcAvailable && !toroStakePoolRead) throw new Error('toroSOL NAV could not be read. Try again shortly.')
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

  if (mode === 'wrap' && usesPinocchioWrap) {
    // High-burn (10.01%..99% T22) auto-routes to live wrap_nav_pinocchio (Fwd8W2RJ) in 1 atomic tx!
    const pinocchio = await buildPinocchioCreateWrapTx({
      payer: creator,
      unwrappedMint: underlyingMintPk,
      unwrappedTokenProgram,
      decimals: unwrappedDecimals,
      transferFeeBps,
      name,
      symbol,
      uri: metadataUri || `https://torosol.fun/wrap`,
      recentBlockhash,
      mintRentLamports: rentExemptLamports(T22_MINT_FEE_META_SPACE),
      backpointerRentLamports: rentExemptLamports(PINOCCHIO_BACKPOINTER_LEN),
    })

    const txB64 = bytesToBase64(pinocchio.serializedBytes)
    let simulation: { ok: boolean; err: unknown; unitsConsumed: number; logs: string[] } | null = null
    if (rpcAvailable) {
      try {
        const sim = await rpcCall<{ value: { err: unknown; unitsConsumed?: number; logs?: string[] } }>(
          env,
          'simulateTransaction',
          [txB64, { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' }],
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

    const floorLiftPreview = computeWrapFloorLiftPreview({
      mintFeeBps: 0,
      burnFeeBps: 0,
      transferFeeBps,
      burnShareBps: 10_000,
      creatorHarvestBps: 0,
      slotRefEnabled: false,
      protocolSinkBps: 0,
      keeperTipBps: 0,
    })

    return {
      ok: true,
      playableNow: true,
      engine: 'wrap_nav_pinocchio' as const,
      txVersion: 'legacy' as const,
      txCount: 1,
      txBytes: pinocchio.serializedBytes.length,
      maxTxBytes: 1232,
      exceedsLegacy1232: pinocchio.serializedBytes.length > 1232,
      unsignedTxV1Base64: txB64,
      unsignedTxBase64: txB64,
      lastValidBlockHeight,
      walletTransactions: [
        {
          step: 1,
          totalSteps: 1,
          label: `Launch ${symbol} (${(transferFeeBps / 100).toFixed(transferFeeBps % 100 ? 1 : 0)}% Burn on Fwd8W2RJ)`,
          unsignedTxBase64: txB64,
          bytes: pinocchio.serializedBytes.length,
          preSignedEphemeralKeys: [pinocchio.wrappedMint.toBase58()],
        },
      ],
      simulation,
      mint: pinocchio.wrappedMint.toBase58(),
      pool: '',
      whirlpool: '',
      launchStatePda: pinocchio.backpointerPda.toBase58(),
      managedPairPda: pinocchio.mintAuthorityPda.toBase58(),
      escrow: pinocchio.escrowAta.toBase58(),
      parentWrapVault: null,
      whirlpoolsConfig: whirlpoolsConfigPk.toBase58(),
      tickSpacing: 0,
      poolBootstrapped: false,
      mode: 'wrap' as const,
      metadataUri,
      floorLiftPreview,
      settings: {
        presetKey: resolved.presetKey,
        aggroPreset: AGGRO_PRESET_CUSTOM,
        feeMode: 0,
        transferFeeBps,
        minTransferFeeBps: transferFeeBps,
        maxTransferFeeBps: transferFeeBps,
        mintBurnFeeBps: 0,
        unwrapFeeBps: 0,
        burnShareBps: 10_000,
        solDepositFeeBps: 0,
        solWithdrawalFeeBps: 0,
        pdaStakePoolManager: false,
        referralBps: 0,
        creatorHarvestBps: 0,
        slotRefEnabled: false,
        enableTransferHook: false,
      },
      programId: ADDR.WRAP_NAV_PINOCCHIO_PROGRAM,
      protocolConfigPda: pinocchio.backpointerPda.toBase58(),
      note: `1x atomic Fwd8W2RJ ultra-high-burn wrapper for ${symbol} (${(transferFeeBps / 100).toFixed(transferFeeBps % 100 ? 1 : 0)}% T22 burn, 100% burned to floor, ${pinocchio.serializedBytes.length} B).`,
    }
  }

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

    const [wrapVaultPreview] = PublicKey.findProgramAddressSync(
      [utf8('wrap-vault'), underlyingMintPk.toBytes(), writeU64LE(vaultId)],
      programId,
    )
    const [wrappedMintPreview] = PublicKey.findProgramAddressSync([utf8('wrapped-mint'), wrapVaultPreview.toBytes()], programId)
    const creatorWrappedAtaPreview = deriveAta(creator, wrappedMintPreview, TOKEN_2022_PROGRAM_PK)

    const created = ixCreateWrappedMint({
      payer: creator,
      unwrappedMint: underlyingMintPk,
      unwrappedTokenProgram,
      vaultId,
      launchFeeTorosol: requiredTorosol,
      payerTorosolAta: creatorToroAta,
      parentWrapVault,
      creatorFeeAccount: creatorHarvestBps > 0 ? creatorWrappedAtaPreview : undefined,
      aggroPreset: aggroU8,
      feeMode: feeModeU8,
      transferFeeBps: resolved.transferFeeBps,
      minBps: resolved.minBps,
      maxBps: resolved.maxBps,
      unwrapFeeBps: resolved.unwrapFeeBps,
      burnShareBps,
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
    const opensPool = bootstrapPoolRequested && !enableTransferHook
    const underlyingSolPx =
      uwStr === ADDR.TORO_MINT
        ? toroSolNavSol
        : uwStr === ADDR.WSOL_MINT || !opensPool
          ? 1.0 // without a pool this price is not used
          : uwStr === ADDR.USDC_MINT || uwStr === ADDR.USDT_MINT
            ? derive([solUsd], (p) => 1.0 / p)
            : await readMarketPriceSol(uwStr)
    if (underlyingSolPx === null) {
      throw new Error("This coin's price could not be read, so its pool cannot be opened. Launch without a pool, or try again shortly.")
    }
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
      const depositLamports = (deficitToro * toroTotalLamports) / toroPoolSupply + 100_000n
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
        // Account for underlying T22 transfer fee (toroSOL, read live), wrap entry fee, AND outgoing T22 transfer fee into Orca vault
        const underlyingKeepBps = underlyingMintPk.equals(toroMintPk) ? BigInt(10_000 - (await requireToroFee(env))) : 10_000n
        const wrapKeepBps = BigInt(Math.max(100, 10_000 - Math.round(resolved.unwrapFeeBps || 0)))
        const estCreatorWrappedBal = (wrapAmt * underlyingKeepBps * wrapKeepBps) / 100_000_000n
        starterWrappedNet = (estCreatorWrappedBal * BigInt(Math.max(100, 9_800 - resolved.transferFeeBps))) / 10_000n
      }
    }

    const willInitPool = bootstrapPoolRequested && !enableTransferHook
    // Only a seeded pool moves toroSOL, so only that needs the fee.
    const toroTransferFeeBps = willInitPool && canSeedWrapMp ? await requireToroFee(env) : 0
    const starterToroNet = (starterToroNeeded * BigInt(Math.max(100, 9_800 - toroTransferFeeBps))) / 10_000n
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
      const feeBpsA = assetIsA ? resolved.transferFeeBps : toroTransferFeeBps
      const feeBpsB = assetIsA ? toroTransferFeeBps : resolved.transferFeeBps
      const maxA = calcT22OrcaTokenMax(wrapLiqCalc.reqA, feeBpsA)
      const maxB = calcT22OrcaTokenMax(wrapLiqCalc.reqB, feeBpsB)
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
          aggroPreset: resolved.lstAggroU8,
          feeMode: feeModeU8,
          burnShareBps,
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

    const highFeeStandaloneLst =
      transferFeeBps > 1000 || solDepositFeeBps > 1000 || solWithdrawalFeeBps > 1000
    const starterToroNeeded = 2_500_000n // ~0.0055 SOL worth of toroSOL for starter 0-custody POL!
    const willBootstrapPool =
      !highFeeStandaloneLst && bootstrapPoolRequested && !enableTransferHook && seedLamports >= 2_000_000n
    const totalSteps = highFeeStandaloneLst ? 2 : willBootstrapPool ? 6 : 3
    const feeConfigAuth = highFeeStandaloneLst ? creator : launchedLstPda
    const poolManagerFeeAta = highFeeStandaloneLst ? creatorLstAta : lstFeeAta

    // Tx 1: Create & Initialize T22 TransferFee + MetadataPointer + TokenMetadata Mint + Creator ATA (+ LaunchedLst PDA Fee ATA)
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
      ixT22InitTransferFeeConfig(lstMint, feeConfigAuth, feeConfigAuth, transferFeeBps, 1_000_000_000_000n),
      ixT22InitMint2(lstMint, 9, creator),
      ixT22InitTokenMetadata(lstMint, creator, creator, name, symbol, metadataUri),
      ixT22SetMintAuthority(lstMint, creator, lstWithdrawAuth),
      ixCreateAtaIdempotent(creator, creatorLstAta, creator, lstMint, TOKEN_2022_PROGRAM_PK),
      ...(highFeeStandaloneLst
        ? []
        : [ixCreateAtaIdempotent(creator, lstFeeAta, launchedLstPda, lstMint, TOKEN_2022_PROGRAM_PK)]),
    ]

    // Tx 2: Create & Initialize Canonical SP12tWFx StakePool + ValidatorList + ReserveStake (+ Seed DepositSol if standalone)
    const tx2Ixs: TransactionInstruction[] = [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 280_000 }),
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
        managerFeeAccount: poolManagerFeeAta,
        referralFeePct: referralBps,
        depositFeeBps: solDepositFeeBps,
        withdrawalFeeBps: solWithdrawalFeeBps,
        maxValidators: 1,
      }),
      ...(highFeeStandaloneLst && seedLamports >= 1_000_000n
        ? [
            ixDepositSol({
              stakePool,
              reserveStake,
              funder: creator,
              destinationTokenAccount: creatorLstAta,
              managerFeeAccount: poolManagerFeeAta,
              referrerTokenAccount: creatorLstAta,
              poolMint: lstMint,
              lamports: seedLamports,
            }),
          ]
        : []),
    ]

    if (highFeeStandaloneLst) {
      launchStatePda = stakePool
      const ser1 = serializeLegacy(creator, recentBlockhash, tx1Ixs)
      const ser2 = serializeLegacy(creator, recentBlockhash, tx2Ixs)
      walletTransactions.push(
        {
          step: 1,
          totalSteps: 2,
          label: `1/2 Create ${symbol} T22 Mint (${(transferFeeBps / 100).toFixed(transferFeeBps % 100 ? 1 : 0)}% Burn)`,
          unsignedTxBase64: ser1.base64,
          bytes: ser1.bytes,
        },
        {
          step: 2,
          totalSteps: 2,
          label: `2/2 Deploy SP12tWFx Pool (${(solDepositFeeBps / 100).toFixed(0)}% in / ${(solWithdrawalFeeBps / 100).toFixed(0)}% out)`,
          unsignedTxBase64: ser2.base64,
          bytes: ser2.bytes,
        },
      )
      simInstructions = [...tx1Ixs.slice(2), ...tx2Ixs.slice(2)]
    } else {
      // Tx 3: Register on 62sN5ruW (disc 1) + AcceptStakePoolManager (disc 56 -> PDA manager from block 0!)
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
          burnShareBps,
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
    }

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

      const toroTransferFeeBps = await requireToroFee(env)
      const starterLstGross = seedLamports / 4n < 5_000_000n ? seedLamports / 4n : 5_000_000n
      const lstPostDeposit = (starterLstGross * BigInt(Math.max(100, 10_000 - resolved.solDepositFeeBps))) / 10_000n
      const starterLstNet = (lstPostDeposit * BigInt(Math.max(100, 9_800 - transferFeeBps))) / 10_000n
      const starterToroNet = (starterToroNeeded * BigInt(Math.max(100, 9_800 - toroTransferFeeBps))) / 10_000n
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
      const feeBpsA = assetIsA ? transferFeeBps : toroTransferFeeBps
      const feeBpsB = assetIsA ? toroTransferFeeBps : transferFeeBps
      const maxA = calcT22OrcaTokenMax(liqCalc.reqA, feeBpsA)
      const maxB = calcT22OrcaTokenMax(liqCalc.reqB, feeBpsB)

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
          burnShareBps,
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

  // Live pre-flight simulation on mainnet RPC!
  // For 1-tx pure wrap launches, simulate the exact Legacy tx the wallet signs (walletTransactions[0]);
  // for multi-step launches, simulate atomic V1. Fall back to Step 1 legacy only when the RPC returns no
  // simulation result at all (e.g. V1 wire unsupported), and then say that only Step 1 was simulated.
  // An atomic simulation that ran and failed is reported as failed: a later step may call a closed program.
  let simulation: { ok: boolean; err: unknown; unitsConsumed: number; logs: string[]; scope?: 'atomic' | 'step1' } | null = null
  const primarySimTxBase64 =
    walletTransactions.length === 1 ? walletTransactions[0]!.unsignedTxBase64 : unsignedTxV1Base64
  if (rpcAvailable) {
    try {
      let sim = await rpcCall<{ value: { err: unknown; unitsConsumed?: number; logs?: string[] } }>(
        env,
        'simulateTransaction',
        [primarySimTxBase64, { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' }],
      )
      let scope: 'atomic' | 'step1' = 'atomic'
      if (primarySimTxBase64 !== walletTransactions[0]!.unsignedTxBase64 && !sim?.value) {
        const fallbackSim = await rpcCall<{ value: { err: unknown; unitsConsumed?: number; logs?: string[] } }>(
          env,
          'simulateTransaction',
          [
            walletTransactions[0]!.unsignedTxBase64,
            { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' },
          ],
        ).catch(() => null)
        if (fallbackSim?.value) {
          sim = fallbackSim
          scope = 'step1'
        }
      }
      simulation = {
        ok: Boolean(sim?.value) && sim?.value?.err === null,
        err: sim?.value ? (sim.value.err ?? null) : 'Simulation returned no result',
        unitsConsumed: Number(sim?.value?.unitsConsumed ?? 0),
        logs: sim?.value?.logs ?? [],
        scope,
      }
    } catch (e: any) {
      simulation = { ok: false, err: e?.message || 'Simulation unavailable', unitsConsumed: 0, logs: [] }
    }
  }

  const floorLiftPreview = computeWrapFloorLiftPreview({
    mintFeeBps: mode === 'wrap' ? resolved.unwrapFeeBps : solDepositFeeBps,
    burnFeeBps: mode === 'wrap' ? resolved.unwrapFeeBps : solWithdrawalFeeBps,
    transferFeeBps,
    burnShareBps,
    creatorHarvestBps,
    slotRefEnabled,
  })

  return {
    ok: true,
    playableNow: true,
    txVersion: walletTransactions.length === 1 ? ('legacy' as const) : ('v1' as const),
    txCount: walletTransactions.length,
    txBytes: walletTransactions.length === 1 ? walletTransactions[0]!.bytes : compiledV1.txBytesLength,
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
    lastValidBlockHeight,
    whirlpoolsConfig: whirlpoolsConfigPk.toBase58(),
    tickSpacing: poolTickSpacing,
    poolBootstrapped,
    mode,
    metadataUri,
    floorLiftPreview,
    settings: {
      presetKey: resolved.presetKey,
      aggroPreset: aggroU8,
      feeMode: feeModeU8,
      transferFeeBps,
      minTransferFeeBps: resolved.minBps,
      maxTransferFeeBps: resolved.maxBps,
      mintBurnFeeBps: mode === 'wrap' ? resolved.unwrapFeeBps : solDepositFeeBps,
      unwrapFeeBps: mode === 'wrap' ? resolved.unwrapFeeBps : 0,
      burnShareBps,
      solDepositFeeBps: mode === 'lst' ? solDepositFeeBps : 0,
      solWithdrawalFeeBps: mode === 'lst' ? solWithdrawalFeeBps : 0,
      pdaStakePoolManager: mode === 'lst',
      referralBps,
      creatorHarvestBps,
      slotRefEnabled,
      enableTransferHook,
    },
    programId:
      mode === 'lst' && (transferFeeBps > 1000 || solDepositFeeBps > 1000 || solWithdrawalFeeBps > 1000)
        ? ADDR.STAKE_POOL_PROGRAM
        : ADDR.TORO_PROTOCOL_V2_PROGRAM,
    engine:
      mode === 'lst' && (transferFeeBps > 1000 || solDepositFeeBps > 1000 || solWithdrawalFeeBps > 1000)
        ? ('sanctum_stake_pool' as const)
        : ('toro_protocol_v2' as const),
    protocolConfigPda: protocolConfigPda.toBase58(),
    note:
      mode === 'wrap'
        ? poolBootstrapped
          ? `${walletTransactions.length}x atomic 62sN5ruW Shield Wrap + ${symbol}/toroSOL Pool launch (${walletTransactions.map((t) => `${t.bytes} B`).join(' + ')}).`
          : `1x atomic 62sN5ruW Shield Wrap launch for ${symbol} (${walletTransactions[0]!.bytes} B, 1 wallet signature).`
        : `${walletTransactions.length}x atomic 62sN5ruW Launch + ${symbol}/toroSOL 60/40 Pool (${walletTransactions.map((t) => `${t.bytes} B`).join(' + ')}).`,
  }
}

export const onRequestPost: PagesFunction<WorkerEnv> = async ({ request, env }) => {
  try {
    const body = (await request.json().catch(() => null)) as PrepareCreateRequest | null
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return jsonResponse({ ok: false, error: 'Request body must be a JSON object' }, 400, {
        'Cache-Control': 'no-store',
      })
    }
    const result = await handlePrepareCreate(env, body)
    return jsonResponse(result, 200, { 'Cache-Control': 'no-store' })
  } catch (err: unknown) {
    return jsonResponse(
      { ok: false, error: err instanceof Error ? err.message : 'Failed to prepare launch transaction' },
      400,
      { 'Cache-Control': 'no-store' },
    )
  }
}

export const onRequestOptions: PagesFunction = async () => jsonResponse({}, 204)
