import { assertFeesAsQuoted, byKnownDesc, derive } from './nullable'
import { Buffer } from 'buffer'
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'
import { CHAIN } from './constants'
import type { ConnectedWallet, FleetPoolRow, SimulationResult } from './types'

// ============================================================================
// Constants & Verified Mainnet Anchor Discriminators
// ============================================================================

export const ORCA_WHIRLPOOL_PROGRAM_PK = new PublicKey(CHAIN.ORCA_PROGRAM)
export const ORCA_NFT_UPDATE_AUTH_PK = new PublicKey('3axbTs2z5GBy6usVbNVoqEgZMng3vZvMnAoX29BFfwhr')
export const TOKEN_PROGRAM_PK = new PublicKey(CHAIN.TOKEN_PROGRAM)
export const TOKEN_2022_PROGRAM_PK = new PublicKey(CHAIN.TOKEN_2022_PROGRAM)
export const ATA_PROGRAM_PK = new PublicKey(CHAIN.ATA_PROGRAM)
export const MEMO_PROGRAM_PK = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr')
export const SANCTUM_STAKE_POOL_PROGRAM_PK = new PublicKey(CHAIN.STAKE_POOL_PROGRAM)
export const WSOL_MINT_PK = new PublicKey(CHAIN.WSOL_MINT)
export const USDC_MINT_PK = new PublicKey(CHAIN.USDC_MINT)
export const TORO_MINT_PK = new PublicKey(CHAIN.TORO_MINT)
export const STAKE_POOL_PK = new PublicKey(CHAIN.STAKE_POOL)
export const RESERVE_STAKE_PK = new PublicKey(CHAIN.RESERVE_STAKE)
export const MANAGER_FEE_ATA_PK = new PublicKey(CHAIN.MANAGER_FEE_ATA)

export const DISC = {
  initializeDynamicTickArray: Uint8Array.from([41, 33, 165, 200, 120, 231, 142, 50]),
  openPositionWithTokenExtensions: Uint8Array.from([212, 47, 95, 92, 114, 102, 131, 250]),
  increaseLiquidityV2: Uint8Array.from([133, 29, 89, 223, 69, 238, 176, 10]),
  decreaseLiquidityV2: Uint8Array.from([58, 127, 188, 62, 79, 82, 196, 96]),
  updateFeesAndRewards: Uint8Array.from([154, 230, 250, 13, 236, 209, 75, 223]),
  collectFeesV2: Uint8Array.from([207, 117, 95, 191, 229, 180, 226, 15]),
  closePositionWithTokenExtensions: Uint8Array.from([1, 182, 135, 59, 155, 25, 99, 223]),
  closePosition: Uint8Array.from([123, 134, 81, 0, 49, 68, 98, 98]),
} as const

export const TICK_ARRAY_SIZE = 88
export const MIN_TICK_INDEX = -443636
export const MAX_TICK_INDEX = 443636
export const FULL_RANGE_ONLY_TICK_SPACING_THRESHOLD = 32768
export const Q64 = 1n << 64n
export const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'

export const DEFAULT_PUBLIC_RPC =
  typeof window !== 'undefined' && window.location?.origin
    ? `${window.location.origin}/api/rpc`
    : 'https://solana-rpc.publicnode.com'

// ============================================================================
// Binary Encoding / Decoding Helpers (Browser + Edge Safe)
// ============================================================================

function concatBytes(...arrays: Uint8Array[]): Buffer {
  const total = arrays.reduce((sum, a) => sum + a.length, 0)
  const out = Buffer.allocUnsafe(total)
  let off = 0
  for (const a of arrays) {
    out.set(a, off)
    off += a.length
  }
  return out
}

function i32le(v: number): Uint8Array {
  const b = new Uint8Array(4)
  new DataView(b.buffer).setInt32(0, v, true)
  return b
}

function u64le(v: bigint): Uint8Array {
  const b = new Uint8Array(8)
  new DataView(b.buffer).setBigUint64(0, v, true)
  return b
}

function u128le(v: bigint): Uint8Array {
  const b = new Uint8Array(16)
  const dv = new DataView(b.buffer)
  dv.setBigUint64(0, v & 0xffffffffffffffffn, true)
  dv.setBigUint64(8, v >> 64n, true)
  return b
}

function readU16LE(d: Uint8Array, off: number): number {
  return new DataView(d.buffer, d.byteOffset, d.byteLength).getUint16(off, true)
}

function readI32LE(d: Uint8Array, off: number): number {
  return new DataView(d.buffer, d.byteOffset, d.byteLength).getInt32(off, true)
}

function readU64LE(d: Uint8Array, off: number): bigint {
  return new DataView(d.buffer, d.byteOffset, d.byteLength).getBigUint64(off, true)
}

function readU128LE(d: Uint8Array, off: number): bigint {
  return readU64LE(d, off) + (readU64LE(d, off + 8) << 64n)
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i])
  return btoa(bin)
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export function encodeBase58(bytes: Uint8Array): string {
  let num = 0n
  for (let i = 0; i < bytes.length; i++) num = (num << 8n) + BigInt(bytes[i])
  let out = ''
  while (num > 0n) {
    out = BASE58_ALPHABET[Number(num % 58n)] + out
    num /= 58n
  }
  for (let i = 0; i < bytes.length && bytes[i] === 0; i++) out = '1' + out
  return out || '1'
}

// ============================================================================
// PDA Derivations
// ============================================================================

export function derivePositionPda(positionMint: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from('position'), positionMint.toBuffer()],
    ORCA_WHIRLPOOL_PROGRAM_PK,
  )[0]
}

export function getStartTickIndex(tickIndex: number, tickSpacing: number, offset = 0): number {
  const ticksInArray = TICK_ARRAY_SIZE * tickSpacing
  const base = Math.floor(tickIndex / ticksInArray) * ticksInArray
  return base + offset * ticksInArray
}

export function deriveTickArrayPda(whirlpool: PublicKey, startTickIndex: number): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from('tick_array'), whirlpool.toBuffer(), Buffer.from(String(startTickIndex), 'utf-8')],
    ORCA_WHIRLPOOL_PROGRAM_PK,
  )[0]
}

export function deriveAta(owner: PublicKey, mint: PublicKey, tokenProgram: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [owner.toBuffer(), tokenProgram.toBuffer(), mint.toBuffer()],
    ATA_PROGRAM_PK,
  )[0]
}

export function deriveWithdrawAuthority(stakePool: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [stakePool.toBuffer(), Buffer.from('withdraw')],
    SANCTUM_STAKE_POOL_PROGRAM_PK,
  )[0]
}

// ============================================================================
// CLMM & Splash Pool Math + Exact Token-2022 Transfer Fee Math
// ============================================================================

export function isSplashPool(tickSpacing: number): boolean {
  return tickSpacing >= FULL_RANGE_ONLY_TICK_SPACING_THRESHOLD
}

export function getFullRangeTicks(tickSpacing: number): { tickLower: number; tickUpper: number } {
  const maxAligned = Math.floor(MAX_TICK_INDEX / tickSpacing) * tickSpacing
  return { tickLower: -maxAligned, tickUpper: maxAligned }
}

export function sqrtPriceX64ToPrice(sqrtPriceX64: bigint, decimalsA: number, decimalsB: number): number {
  const sqrtP = Number(sqrtPriceX64) / Number(Q64)
  return sqrtP * sqrtP * Math.pow(10, decimalsA - decimalsB)
}

export function priceToTickIndex(priceBPerA: number, decimalsA: number, decimalsB: number): number {
  const rawPrice = Math.max(1e-30, priceBPerA * Math.pow(10, decimalsB - decimalsA))
  return Math.floor(Math.log(rawPrice) / Math.log(1.0001))
}

export function tickIndexToPrice(tickIndex: number, decimalsA: number, decimalsB: number): number {
  return Math.pow(1.0001, tickIndex) * Math.pow(10, decimalsA - decimalsB)
}

export function tickIndexToSqrtPriceX64(tickIndex: number): bigint {
  const clamped = Math.max(MIN_TICK_INDEX, Math.min(MAX_TICK_INDEX, tickIndex))
  const sqrtP = Math.pow(1.0001, clamped / 2)
  const hi = Math.floor(sqrtP * 4294967296)
  const lo = Math.round((sqrtP * 4294967296 - hi) * 4294967296)
  return (BigInt(hi) << 32n) + BigInt(lo)
}

export function alignTickFloor(tick: number, tickSpacing: number): number {
  if (isSplashPool(tickSpacing)) return getFullRangeTicks(tickSpacing).tickLower
  const aligned = Math.floor(tick / tickSpacing) * tickSpacing
  const minAligned = Math.ceil(MIN_TICK_INDEX / tickSpacing) * tickSpacing
  const maxAligned = Math.floor(MAX_TICK_INDEX / tickSpacing) * tickSpacing
  return Math.max(minAligned, Math.min(maxAligned - tickSpacing, aligned))
}

export function alignTickCeil(tick: number, tickSpacing: number): number {
  if (isSplashPool(tickSpacing)) return getFullRangeTicks(tickSpacing).tickUpper
  const aligned = Math.ceil(tick / tickSpacing) * tickSpacing
  const minAligned = Math.ceil(MIN_TICK_INDEX / tickSpacing) * tickSpacing
  const maxAligned = Math.floor(MAX_TICK_INDEX / tickSpacing) * tickSpacing
  return Math.max(minAligned + tickSpacing, Math.min(maxAligned, aligned))
}

function ceilDiv(a: bigint, b: bigint): bigint {
  return a === 0n ? 0n : (a + b - 1n) / b
}

export function computeAmountsForLiquidity(
  sqrtPrice: bigint,
  tickLower: number,
  tickUpper: number,
  liquidity: bigint,
): { reqA: bigint; reqB: bigint } {
  const sqrtA = tickIndexToSqrtPriceX64(tickLower)
  const sqrtB = tickIndexToSqrtPriceX64(tickUpper)
  let reqA = 0n
  let reqB = 0n
  if (liquidity <= 0n || sqrtA >= sqrtB) return { reqA: 0n, reqB: 0n }
  if (sqrtPrice <= sqrtA) {
    reqA = ceilDiv(liquidity * (sqrtB - sqrtA) * Q64, sqrtA * sqrtB)
  } else if (sqrtPrice >= sqrtB) {
    reqB = ceilDiv(liquidity * (sqrtB - sqrtA), Q64)
  } else {
    reqA = ceilDiv(liquidity * (sqrtB - sqrtPrice) * Q64, sqrtPrice * sqrtB)
    reqB = ceilDiv(liquidity * (sqrtPrice - sqrtA), Q64)
  }
  return { reqA, reqB }
}

export function computeLiquidityForAmounts(
  sqrtPrice: bigint,
  tickLower: number,
  tickUpper: number,
  maxA: bigint,
  maxB: bigint,
): { liquidity: bigint; reqA: bigint; reqB: bigint } {
  const sqrtA = tickIndexToSqrtPriceX64(tickLower)
  const sqrtB = tickIndexToSqrtPriceX64(tickUpper)
  if (sqrtA >= sqrtB) throw new Error(`Invalid tick range: [${tickLower}, ${tickUpper}]`)

  const liqFromA = (sa: bigint, sb: bigint, amtA: bigint): bigint => {
    if (sb <= sa || amtA <= 0n) return 0n
    const num = (amtA * sa) / Q64
    return (num * sb) / (sb - sa)
  }
  const liqFromB = (sa: bigint, sb: bigint, amtB: bigint): bigint => {
    if (sb <= sa || amtB <= 0n) return 0n
    return (amtB * Q64) / (sb - sa)
  }

  let liquidity: bigint
  if (sqrtPrice <= sqrtA) {
    liquidity = liqFromA(sqrtA, sqrtB, maxA)
  } else if (sqrtPrice >= sqrtB) {
    liquidity = liqFromB(sqrtA, sqrtB, maxB)
  } else {
    const la = liqFromA(sqrtPrice, sqrtB, maxA)
    const lb = liqFromB(sqrtA, sqrtPrice, maxB)
    liquidity = la < lb ? la : lb
  }

  const { reqA, reqB } = computeAmountsForLiquidity(sqrtPrice, tickLower, tickUpper, liquidity)
  return { liquidity, reqA, reqB }
}

/**
 * Compute liquidity solely from one desired leg (Token A or Token B) and derive the paired leg!
 * Super handy for interactive UI inputs where user types SOL amount and gets exact paired toroSOL.
 */
export function computeLiquidityFromSingleLeg(
  sqrtPrice: bigint,
  tickLower: number,
  tickUpper: number,
  leg: 'A' | 'B',
  netAmount: bigint,
): { liquidity: bigint; reqA: bigint; reqB: bigint } {
  const sqrtA = tickIndexToSqrtPriceX64(tickLower)
  const sqrtB = tickIndexToSqrtPriceX64(tickUpper)
  if (sqrtA >= sqrtB || netAmount <= 0n) return { liquidity: 0n, reqA: 0n, reqB: 0n }

  let liquidity = 0n
  if (leg === 'A') {
    if (sqrtPrice >= sqrtB) return { liquidity: 0n, reqA: 0n, reqB: 0n }
    const low = sqrtPrice <= sqrtA ? sqrtA : sqrtPrice
    liquidity = ((netAmount * low) / Q64) * sqrtB / (sqrtB - low)
  } else {
    if (sqrtPrice <= sqrtA) return { liquidity: 0n, reqA: 0n, reqB: 0n }
    const high = sqrtPrice >= sqrtB ? sqrtB : sqrtPrice
    liquidity = (netAmount * Q64) / (high - sqrtA)
  }
  const { reqA, reqB } = computeAmountsForLiquidity(sqrtPrice, tickLower, tickUpper, liquidity)
  return { liquidity, reqA, reqB }
}

/** Exact SPL Token-2022 transfer fee calculation (matches spl-token-2022 Rust ceiling fee) */
export function calcTransferFee(grossAmount: bigint, feeBps: number, maxFee: bigint): bigint {
  if (feeBps <= 0 || grossAmount <= 0n) return 0n
  if (feeBps >= 10_000) return grossAmount < maxFee ? grossAmount : maxFee
  const raw = ceilDiv(grossAmount * BigInt(feeBps), 10_000n)
  return raw > maxFee ? maxFee : raw
}

export function calcNetFromGross(grossAmount: bigint, feeBps: number, maxFee: bigint): bigint {
  const fee = calcTransferFee(grossAmount, feeBps, maxFee)
  return grossAmount > fee ? grossAmount - fee : 0n
}

/** Exact SPL Token-2022 inverse transfer fee: gross required so vault receives `netAmount` */
export function calcGrossFromNet(netAmount: bigint, feeBps: number, maxFee: bigint): bigint {
  if (feeBps <= 0 || netAmount <= 0n) return netAmount
  if (feeBps >= 10_000) return netAmount + maxFee
  const denom = BigInt(10_000 - feeBps)
  const preFee = ceilDiv(netAmount * 10_000n, denom)
  const fee = preFee - netAmount
  if (fee >= maxFee) return netAmount + maxFee
  // Verify forward check to avoid off-by-1 rounding edge cases
  let candidate = preFee
  while (calcNetFromGross(candidate, feeBps, maxFee) < netAmount) candidate += 1n
  return candidate
}

// ============================================================================
// On-Chain Account Parsers
// ============================================================================

export interface ParsedWhirlpool {
  whirlpoolsConfig: PublicKey
  tickSpacing: number
  feeRate: number
  protocolFeeRate: number
  liquidity: bigint
  sqrtPrice: bigint
  tickCurrentIndex: number
  protocolFeeOwedA: bigint
  protocolFeeOwedB: bigint
  tokenMintA: PublicKey
  tokenVaultA: PublicKey
  feeGrowthGlobalA: bigint
  tokenMintB: PublicKey
  tokenVaultB: PublicKey
  feeGrowthGlobalB: bigint
}

export function parseWhirlpool(data: Uint8Array): ParsedWhirlpool {
  return {
    whirlpoolsConfig: new PublicKey(data.subarray(8, 40)),
    tickSpacing: readU16LE(data, 41),
    feeRate: readU16LE(data, 45),
    protocolFeeRate: readU16LE(data, 47),
    liquidity: readU128LE(data, 49),
    sqrtPrice: readU128LE(data, 65),
    tickCurrentIndex: readI32LE(data, 81),
    protocolFeeOwedA: readU64LE(data, 85),
    protocolFeeOwedB: readU64LE(data, 93),
    tokenMintA: new PublicKey(data.subarray(101, 133)),
    tokenVaultA: new PublicKey(data.subarray(133, 165)),
    feeGrowthGlobalA: readU128LE(data, 165),
    tokenMintB: new PublicKey(data.subarray(181, 213)),
    tokenVaultB: new PublicKey(data.subarray(213, 245)),
    feeGrowthGlobalB: readU128LE(data, 245),
  }
}

export interface ParsedPosition {
  whirlpool: PublicKey
  positionMint: PublicKey
  liquidity: bigint
  tickLowerIndex: number
  tickUpperIndex: number
  feeOwedA: bigint
  feeOwedB: bigint
}

export function parsePosition(data: Uint8Array): ParsedPosition {
  return {
    whirlpool: new PublicKey(data.subarray(8, 40)),
    positionMint: new PublicKey(data.subarray(40, 72)),
    liquidity: readU128LE(data, 72),
    tickLowerIndex: readI32LE(data, 88),
    tickUpperIndex: readI32LE(data, 92),
    feeOwedA: readU64LE(data, 112),
    feeOwedB: readU64LE(data, 136),
  }
}

export interface ParsedMintInfo {
  mint: PublicKey
  tokenProgram: PublicKey
  isToken2022: boolean
  decimals: number
  supply: bigint
  transferFeeBps: number
  maxTransferFee: bigint
}

export function parseMintAccount(
  mint: PublicKey,
  owner: PublicKey,
  data: Uint8Array,
  currentEpoch: number,
): ParsedMintInfo {
  const isToken2022 = owner.equals(TOKEN_2022_PROGRAM_PK)
  const supply = readU64LE(data, 36)
  const decimals = data[44] ?? 9
  let transferFeeBps = 0
  let maxTransferFee = 0n
  if (isToken2022 && data.length > 165 && data[165] === 1) {
    let off = 166
    while (off + 4 <= data.length) {
      const extType = readU16LE(data, off)
      const extLen = readU16LE(data, off + 2)
      if (extType === 0) break
      if (extType === 1 /* TransferFeeConfig */ && off + 4 + 108 <= data.length) {
        const base = off + 4
        const olderMaxFee = readU64LE(data, base + 80)
        const olderBps = readU16LE(data, base + 88)
        const newerEpoch = readU64LE(data, base + 90)
        const newerMaxFee = readU64LE(data, base + 98)
        const newerBps = readU16LE(data, base + 106)
        if (BigInt(currentEpoch) >= newerEpoch) {
          transferFeeBps = newerBps
          maxTransferFee = newerMaxFee
        } else {
          transferFeeBps = olderBps
          maxTransferFee = olderMaxFee
        }
        break
      }
      off += 4 + extLen
    }
  }
  return {
    mint,
    tokenProgram: isToken2022 ? TOKEN_2022_PROGRAM_PK : TOKEN_PROGRAM_PK,
    isToken2022,
    decimals,
    supply,
    transferFeeBps,
    maxTransferFee,
  }
}

export function parseStakePoolQuick(data: Uint8Array): {
  reserveStake: PublicKey
  managerFeeAccount: PublicKey
  totalLamports: bigint
  poolTokenSupply: bigint
  navSolPerToken: number
} {
  const reserveStake = new PublicKey(data.subarray(130, 162))
  const managerFeeAccount = new PublicKey(data.subarray(194, 226))
  const totalLamports = readU64LE(data, 258)
  const poolTokenSupply = readU64LE(data, 266)
  const navSolPerToken = poolTokenSupply > 0n ? Number(totalLamports) / Number(poolTokenSupply) : 1.0
  return { reserveStake, managerFeeAccount, totalLamports, poolTokenSupply, navSolPerToken }
}

// ============================================================================
// Zero-Dep SPL Token, Sanctum StakePool, and Orca Whirlpool Instructions
// ============================================================================

export function ixCreateAtaIdempotent(args: {
  payer: PublicKey
  ata: PublicKey
  owner: PublicKey
  mint: PublicKey
  tokenProgram: PublicKey
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: ATA_PROGRAM_PK,
    keys: [
      { pubkey: args.payer, isSigner: true, isWritable: true },
      { pubkey: args.ata, isSigner: false, isWritable: true },
      { pubkey: args.owner, isSigner: false, isWritable: false },
      { pubkey: args.mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: args.tokenProgram, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]), // CreateIdempotent
  })
}

export function ixSyncNative(wsolAta: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: TOKEN_PROGRAM_PK,
    keys: [{ pubkey: wsolAta, isSigner: false, isWritable: true }],
    data: Buffer.from([17]), // SyncNative
  })
}

export function ixCloseTokenAccount(args: {
  account: PublicKey
  destination: PublicKey
  owner: PublicKey
  tokenProgram?: PublicKey
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: args.tokenProgram ?? TOKEN_PROGRAM_PK,
    keys: [
      { pubkey: args.account, isSigner: false, isWritable: true },
      { pubkey: args.destination, isSigner: false, isWritable: true },
      { pubkey: args.owner, isSigner: true, isWritable: false },
    ],
    data: Buffer.from([9]), // CloseAccount
  })
}

/** Sanctum SPL Stake Pool DepositSol (variant 14) - 0.00% mint fee for toroSOL */
export function ixSanctumDepositSol(args: {
  stakePool: PublicKey
  reserveStake: PublicKey
  funder: PublicKey
  destinationTokenAccount: PublicKey
  managerFeeAccount: PublicKey
  referrerTokenAccount: PublicKey
  poolMint: PublicKey
  lamports: bigint
}): TransactionInstruction {
  const withdrawAuth = deriveWithdrawAuthority(args.stakePool)
  return new TransactionInstruction({
    programId: SANCTUM_STAKE_POOL_PROGRAM_PK,
    keys: [
      { pubkey: args.stakePool, isSigner: false, isWritable: true },
      { pubkey: withdrawAuth, isSigner: false, isWritable: false },
      { pubkey: args.reserveStake, isSigner: false, isWritable: true },
      { pubkey: args.funder, isSigner: true, isWritable: true },
      { pubkey: args.destinationTokenAccount, isSigner: false, isWritable: true },
      { pubkey: args.managerFeeAccount, isSigner: false, isWritable: true },
      { pubkey: args.referrerTokenAccount, isSigner: false, isWritable: true },
      { pubkey: args.poolMint, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: TOKEN_2022_PROGRAM_PK, isSigner: false, isWritable: false },
    ],
    data: concatBytes(Uint8Array.from([14]), u64le(args.lamports)),
  })
}

export function ixInitializeDynamicTickArray(args: {
  whirlpool: PublicKey
  funder: PublicKey
  startTickIndex: number
  idempotent?: boolean
}): TransactionInstruction {
  const tickArray = deriveTickArrayPda(args.whirlpool, args.startTickIndex)
  return new TransactionInstruction({
    programId: ORCA_WHIRLPOOL_PROGRAM_PK,
    keys: [
      { pubkey: args.whirlpool, isSigner: false, isWritable: false },
      { pubkey: args.funder, isSigner: true, isWritable: true },
      { pubkey: tickArray, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: concatBytes(
      DISC.initializeDynamicTickArray,
      i32le(args.startTickIndex),
      Uint8Array.from([args.idempotent ?? true ? 1 : 0]),
    ),
  })
}

export function ixOpenPositionWithTokenExtensions(args: {
  funder: PublicKey
  owner: PublicKey
  positionMint: PublicKey
  whirlpool: PublicKey
  tickLowerIndex: number
  tickUpperIndex: number
  withTokenMetadata?: boolean
}): TransactionInstruction {
  const position = derivePositionPda(args.positionMint)
  const positionTokenAccount = deriveAta(args.owner, args.positionMint, TOKEN_2022_PROGRAM_PK)
  return new TransactionInstruction({
    programId: ORCA_WHIRLPOOL_PROGRAM_PK,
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
    data: concatBytes(
      DISC.openPositionWithTokenExtensions,
      i32le(args.tickLowerIndex),
      i32le(args.tickUpperIndex),
      Uint8Array.from([args.withTokenMetadata ?? true ? 1 : 0]),
    ),
  })
}

export function ixIncreaseLiquidityV2(args: {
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
    programId: ORCA_WHIRLPOOL_PROGRAM_PK,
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
      DISC.increaseLiquidityV2,
      u128le(args.liquidityAmount),
      u64le(args.tokenMaxA),
      u64le(args.tokenMaxB),
      Uint8Array.from([0]), // RemainingAccountsInfo = None
    ),
  })
}

export function ixDecreaseLiquidityV2(args: {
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
  tokenMinA: bigint
  tokenMinB: bigint
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: ORCA_WHIRLPOOL_PROGRAM_PK,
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
      DISC.decreaseLiquidityV2,
      u128le(args.liquidityAmount),
      u64le(args.tokenMinA),
      u64le(args.tokenMinB),
      Uint8Array.from([0]),
    ),
  })
}

export function ixUpdateFeesAndRewards(args: {
  whirlpool: PublicKey
  position: PublicKey
  tickArrayLower: PublicKey
  tickArrayUpper: PublicKey
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: ORCA_WHIRLPOOL_PROGRAM_PK,
    keys: [
      { pubkey: args.whirlpool, isSigner: false, isWritable: true },
      { pubkey: args.position, isSigner: false, isWritable: true },
      { pubkey: args.tickArrayLower, isSigner: false, isWritable: false },
      { pubkey: args.tickArrayUpper, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(DISC.updateFeesAndRewards),
  })
}

export function ixCollectFeesV2(args: {
  whirlpool: PublicKey
  positionAuthority: PublicKey
  position: PublicKey
  positionTokenAccount: PublicKey
  tokenMintA: PublicKey
  tokenMintB: PublicKey
  tokenOwnerAccountA: PublicKey
  tokenVaultA: PublicKey
  tokenOwnerAccountB: PublicKey
  tokenVaultB: PublicKey
  tokenProgramA: PublicKey
  tokenProgramB: PublicKey
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: ORCA_WHIRLPOOL_PROGRAM_PK,
    keys: [
      { pubkey: args.whirlpool, isSigner: false, isWritable: false },
      { pubkey: args.positionAuthority, isSigner: true, isWritable: false },
      { pubkey: args.position, isSigner: false, isWritable: true },
      { pubkey: args.positionTokenAccount, isSigner: false, isWritable: false },
      { pubkey: args.tokenMintA, isSigner: false, isWritable: false },
      { pubkey: args.tokenMintB, isSigner: false, isWritable: false },
      { pubkey: args.tokenOwnerAccountA, isSigner: false, isWritable: true },
      { pubkey: args.tokenVaultA, isSigner: false, isWritable: true },
      { pubkey: args.tokenOwnerAccountB, isSigner: false, isWritable: true },
      { pubkey: args.tokenVaultB, isSigner: false, isWritable: true },
      { pubkey: args.tokenProgramA, isSigner: false, isWritable: false },
      { pubkey: args.tokenProgramB, isSigner: false, isWritable: false },
      { pubkey: MEMO_PROGRAM_PK, isSigner: false, isWritable: false },
    ],
    data: concatBytes(DISC.collectFeesV2, Uint8Array.from([0])),
  })
}

export function ixClosePositionWithTokenExtensions(args: {
  positionAuthority: PublicKey
  receiver: PublicKey
  position: PublicKey
  positionMint: PublicKey
  positionTokenAccount: PublicKey
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: ORCA_WHIRLPOOL_PROGRAM_PK,
    keys: [
      { pubkey: args.positionAuthority, isSigner: true, isWritable: false },
      { pubkey: args.receiver, isSigner: false, isWritable: true },
      { pubkey: args.position, isSigner: false, isWritable: true },
      { pubkey: args.positionMint, isSigner: false, isWritable: true },
      { pubkey: args.positionTokenAccount, isSigner: false, isWritable: true },
      { pubkey: TOKEN_2022_PROGRAM_PK, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(DISC.closePositionWithTokenExtensions),
  })
}

export function ixClosePositionLegacy(args: {
  positionAuthority: PublicKey
  receiver: PublicKey
  position: PublicKey
  positionMint: PublicKey
  positionTokenAccount: PublicKey
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: ORCA_WHIRLPOOL_PROGRAM_PK,
    keys: [
      { pubkey: args.positionAuthority, isSigner: true, isWritable: false },
      { pubkey: args.receiver, isSigner: false, isWritable: true },
      { pubkey: args.position, isSigner: false, isWritable: true },
      { pubkey: args.positionMint, isSigner: false, isWritable: true },
      { pubkey: args.positionTokenAccount, isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM_PK, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(DISC.closePosition),
  })
}

// ============================================================================
// Curated Our-Config (12Nqk2jy) Orca LP Opportunities Catalog
// ============================================================================

export type IlRiskTag = 'IL-FREE LST' | 'SOL/USD MODERATE' | 'CORRELATED' | 'HIGH VOL'

export const TORO_KINGMAKER_POOLS = {
  TIER0_SOL_TORO: 'ENoKoKnK5rooSn7Xu4vqdaJF2q3DxT3AfawLsFRfBy8A',
  TIER0_CONFIG: '7f194XfjynGkn3ayWmfzBqBssBFyUep31We6GtXfFVC',
  TIER1_SOL_TORO: CHAIN.ORCA_SOL_POOL,
  TIER1_CONFIG: CHAIN.ORCA_CONFIG,
  TIER2_SOL_TORO: '6hJBEo9zAQTa9pxJXQrpaH9qPjgWWmT4ZrJwTduq1rEi',
  TIER2_CONFIG: '5gBdTqeTTZQ6TfjZPbugptaJay5sWgy5d6ywNs8da775',
  TIER3_USDC_TORO: CHAIN.ORCA_USDC_POOL,
  TIER3_CONFIG: CHAIN.ORCA_CONFIG,
  TIER3B_USDT_TORO: 'Acke3PCDWN34D9KEVps4dQ6LggW69Jj5ibsd3G9JbXQM',
  TIER3B_CONFIG: 'qbRvfJSSnf7e1rdvb2RorSsVE3cWMtn37c6YNCnDkoh',
  USDT_MINT: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
  TIER4_JITOSOL_TORO: '8zudQbYNr1vbVVcGNxTNUQFiH9rRTMXvJWeVVC8gJib1',
  TIER4_CONFIG: 'BwfsBwGmTXWng9kwf4bvWVuKRjcwyHtEWtKrmvhPzTo',
  JITOSOL_MINT: 'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn',
  TIER4B_MSOL_TORO: '4nvwGThsRNmWLE1sREmse7tKcK94HVHXHhecVmsnoLXu',
  TIER4B_CONFIG: 'ECvVf6PcyYfUeHFE2n64FPu83jnTRVycFjJPBPV1WMA',
  MSOL_MINT: 'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So',
  TIER4C_INF_TORO: 'G4Az8rND3pNy4tC3JaZdn57ZvhUEFZQ9oxwqzMHsyX6u',
  TIER4C_CONFIG: '2L7Z3AcrZTXCQnHj4yAuDbgDrYsuHYz1diM5usq17PXS',
  INF_MINT: '5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm',
} as const

export interface OrcaLpPoolMeta {
  address: string
  config: string
  pair: string
  symbolA: string
  symbolB: string
  mintA: string
  mintB: string
  decimalsA: number
  decimalsB: number
  isToken2022A: boolean
  isToken2022B: boolean
  /** Null when the live fee has not been read. Nothing is quoted then. */
  t22FeeBpsA: number | null
  t22FeeBpsB: number | null
  tickSpacing: number
  feeRate: number // hundredths of a bp (3000 = 30bp = 0.30%)
  protocolFeeRate: number // hundredths of a % (2500 = 25%)
  liquidity: string
  sqrtPrice: string
  tickCurrent: number
  tvlUsd: number | null
  gapBps: number | null
  tier: 'FLAGSHIP_SOL_TORO' | 'FLAGSHIP_USDC_TORO' | 'FLEET'
  rigTier?: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7
  ilRisk: IlRiskTag
  dualControl: boolean
  hookBricked?: boolean
  kingmakerRole: string
  highlightBadge?: string
}

export const KNOWN_MINT_SYMBOLS: Record<string, { symbol: string; decimals: number; t22?: boolean; feeBps?: number | null }> = {
  [CHAIN.WSOL_MINT]: { symbol: 'SOL', decimals: 9, t22: false, feeBps: 0 },
  [CHAIN.USDC_MINT]: { symbol: 'USDC', decimals: 6, t22: false, feeBps: 0 },
  [CHAIN.TORO_MINT]: { symbol: 'toroSOL', decimals: 9, t22: true, feeBps: null },
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB': { symbol: 'USDT', decimals: 6, t22: false, feeBps: 0 },
  'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn': { symbol: 'JitoSOL', decimals: 9, t22: false, feeBps: 0 },
  'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So': { symbol: 'mSOL', decimals: 9, t22: false, feeBps: 0 },
  '5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm': { symbol: 'INF', decimals: 9, t22: false, feeBps: 0 },
  '7C95pQAtX8M2U97Txut8JSKUp7VLJVyPVEL7xknUAWFy': { symbol: 'FLY', decimals: 6, t22: true, feeBps: 0 },
  'CaLyryATQhnVZaau425zAJ9fNf4uNWVa1GKD6JN94AX9': { symbol: 'orca', decimals: 9, t22: false, feeBps: 0 },
  'Gh34uRdnNKPDxFDkZCzaNVKTHsdk6Rjm26Kxwt5s1vQd': { symbol: 'LADDERS', decimals: 6, t22: true, feeBps: 0 },
  'HgUBLLQW8UULiZ58tfrtzMUTReARyX1MPFK3kBTo4VBQ': { symbol: 'Supasexi', decimals: 9, t22: false, feeBps: 0 },
  '8wZuSE7bRc43QLR1eWEtK7HtqYjTEUxwMmqqNoZciyrB': { symbol: 'NGU', decimals: 9, t22: true, feeBps: 690 },
  'Fr28jEWz2msSCKLaHzus2nCKrwqbpTx2EyDYtsVVpump': { symbol: '100xbroker', decimals: 6, t22: true, feeBps: 0 },
  'DX1TZFgxwwDjPRAcvP8sA5HXXJSvvPbJChFA2QcQoQU': { symbol: 'ROACHY', decimals: 9, t22: true, feeBps: 4990 },
  'v62Jv9pwMTREWV9f6TetZfMafV254vo99p7HSF25BPr': { symbol: 'GgsS', decimals: 9, t22: false, feeBps: 0 },
  'FVMVJVbP5WVjcCpCSBWa7w38bZmiSJ6pA5e3i857VY5s': { symbol: 'LAUNCHIT', decimals: 6, t22: true, feeBps: 0 },
  'XEEu6i2pqjsZn63spYuyDCd5yizaE1pJ7iPbNPW1oMo': { symbol: 'HOOK', decimals: 9, t22: true, feeBps: 0 },
  '6x4VPGpYxnEM3jQJExEhRZdU59KL3ykXiMn9Nmw425ti': { symbol: 'BTC', decimals: 6, t22: true, feeBps: 0 },
  '8N4QZKcW4CaiK3XZjPC6Wfj2NM5iYZhK4Vh4rAqg5ots': { symbol: 'LAUNCHIT', decimals: 6, t22: true, feeBps: 0 },
  '11117YvaAYEGP4zHQTLNVQ5JsqWeisVhP9wtsXEfTy': { symbol: 'SEXI', decimals: 6, t22: false, feeBps: 0 },
  'pSYRpDqr847kB2nD5ZhjcPsHLV2ZpUxweXm1MwiSTcc': { symbol: 'banpump', decimals: 9, t22: false, feeBps: 0 },
  'DL8CcQBJT95hSyzJZE6x3PyafzjH2Xu8E1BdN7eWzwqF': { symbol: 'movealong', decimals: 9, t22: true, feeBps: 0 },
}

export const CURATED_ORCA_POOLS: OrcaLpPoolMeta[] = [
  {
    address: CHAIN.ORCA_SOL_POOL,
    config: CHAIN.ORCA_CONFIG,
    pair: 'SOL / toroSOL',
    symbolA: 'SOL',
    symbolB: 'toroSOL',
    mintA: CHAIN.WSOL_MINT,
    mintB: CHAIN.TORO_MINT,
    decimalsA: 9,
    decimalsB: 9,
    isToken2022A: false,
    isToken2022B: true,
    t22FeeBpsA: 0,
    t22FeeBpsB: null, // toroSOL: read live
    tickSpacing: 8,
    feeRate: 3000,
    protocolFeeRate: 2500,
    liquidity: '963686185850',
    sqrtPrice: '16114200000000000000',
    tickCurrent: -2705,
    tvlUsd: null,
    gapBps: 235,
    tier: 'FLAGSHIP_SOL_TORO',
    rigTier: 1,
    ilRisk: 'IL-FREE LST',
    dualControl: true,
    kingmakerRole: 'Tier 1 Flagship Community Rig - 24/7 Muleta arber-induction flow + monotonic Sanctum floor (ts=8, 30bp)',
    highlightBadge: 'VIRTUALLY IL-FREE (100% SOL-BACKED MONOTONIC LST)',
  },
  {
    address: 'ENoKoKnK5rooSn7Xu4vqdaJF2q3DxT3AfawLsFRfBy8A',
    config: '7f194XfjynGkn3ayWmfzBqBssBFyUep31We6GtXfFVC',
    pair: 'SOL / toroSOL',
    symbolA: 'SOL',
    symbolB: 'toroSOL',
    mintA: CHAIN.WSOL_MINT,
    mintB: CHAIN.TORO_MINT,
    decimalsA: 9,
    decimalsB: 9,
    isToken2022A: false,
    isToken2022B: true,
    t22FeeBpsA: 0,
    t22FeeBpsB: null, // toroSOL: read live
    tickSpacing: 4,
    feeRate: 200,
    protocolFeeRate: 2500,
    liquidity: '1308598763',
    sqrtPrice: '16056500000000000000',
    tickCurrent: -2777,
    tvlUsd: null,
    gapBps: 206.1,
    tier: 'FLAGSHIP_SOL_TORO',
    rigTier: 0,
    ilRisk: 'IL-FREE LST',
    dualControl: true,
    kingmakerRole: 'Tier 0 Ultra-Tight 2bp Arber Funnel (ts=4, standby 12N config 7f194Xfj, +206.1bp clear)',
    highlightBadge: 'LIVE TIER 0 // 2.00bp ULTRA-TIGHT IL-FREE ARBER FUNNEL',
  },
  {
    address: '6hJBEo9zAQTa9pxJXQrpaH9qPjgWWmT4ZrJwTduq1rEi',
    config: '5gBdTqeTTZQ6TfjZPbugptaJay5sWgy5d6ywNs8da775',
    pair: 'SOL / toroSOL',
    symbolA: 'SOL',
    symbolB: 'toroSOL',
    mintA: CHAIN.WSOL_MINT,
    mintB: CHAIN.TORO_MINT,
    decimalsA: 9,
    decimalsB: 9,
    isToken2022A: false,
    isToken2022B: true,
    t22FeeBpsA: 0,
    t22FeeBpsB: null, // toroSOL: read live
    tickSpacing: 64,
    feeRate: 60000,
    protocolFeeRate: 2500,
    liquidity: '323276373',
    sqrtPrice: '15972000000000000000',
    tickCurrent: -2882,
    tvlUsd: null,
    gapBps: 209.2,
    tier: 'FLAGSHIP_SOL_TORO',
    rigTier: 2,
    ilRisk: 'IL-FREE LST',
    dualControl: true,
    kingmakerRole: 'Tier 2 FOMO Capture Shield & 600bp→5bp Cascade Detonator (ts=64, Orca max 600bp, cfg 5gBdTqeT)',
    highlightBadge: 'LIVE TIER 2 // 600bp ORCA-MAX FOMO SHIELD & DETONATOR',
  },
  {
    address: CHAIN.ORCA_USDC_POOL,
    config: CHAIN.ORCA_CONFIG,
    pair: 'USDC / toroSOL',
    symbolA: 'USDC',
    symbolB: 'toroSOL',
    mintA: CHAIN.USDC_MINT,
    mintB: CHAIN.TORO_MINT,
    decimalsA: 6,
    decimalsB: 9,
    isToken2022A: false,
    isToken2022B: true,
    t22FeeBpsA: 0,
    t22FeeBpsB: null, // toroSOL: read live
    tickSpacing: 64,
    feeRate: 3000,
    protocolFeeRate: 2500,
    liquidity: '208975587',
    sqrtPrice: '61224000000000000000',
    tickCurrent: 23983,
    tvlUsd: null,
    gapBps: 236.8,
    tier: 'FLAGSHIP_USDC_TORO',
    rigTier: 3,
    ilRisk: 'SOL/USD MODERATE',
    dualControl: true,
    kingmakerRole: 'Tier 3A Live USD Bridge - Direct Jupiter USDC↔toroSOL routing + zero-bait BSddxwYW triangle (+236.8bp)',
    highlightBadge: 'LIVE TIER 3A // DIRECT JUPITER USDC ROUTING + ZERO-BAIT TRIANGLE',
  },
  {
    address: 'Acke3PCDWN34D9KEVps4dQ6LggW69Jj5ibsd3G9JbXQM',
    config: 'qbRvfJSSnf7e1rdvb2RorSsVE3cWMtn37c6YNCnDkoh',
    pair: 'USDT / toroSOL',
    symbolA: 'USDT',
    symbolB: 'toroSOL',
    mintA: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
    mintB: CHAIN.TORO_MINT,
    decimalsA: 6,
    decimalsB: 9,
    isToken2022A: false,
    isToken2022B: true,
    t22FeeBpsA: 0,
    t22FeeBpsB: null, // toroSOL: read live
    tickSpacing: 8,
    feeRate: 400,
    protocolFeeRate: 2500,
    liquidity: '328562520',
    sqrtPrice: '60180000000000000000',
    tickCurrent: 23635,
    tvlUsd: null,
    gapBps: 208.0,
    tier: 'FLEET',
    rigTier: 6,
    ilRisk: 'SOL/USD MODERATE',
    dualControl: true,
    kingmakerRole: 'Tier 3B LIVE Tight-Band USDT Bridge (ts=8, 4bp, ±4% W=8% 3x TVL/W density, cfg qbRvfJSS, DIRECT Jupiter!)',
    highlightBadge: 'LIVE TIER 3B // 4bp ULTRA-DENSE USDT DOUBLE-BURN BRIDGE',
  },
  {
    address: '8zudQbYNr1vbVVcGNxTNUQFiH9rRTMXvJWeVVC8gJib1',
    config: 'BwfsBwGmTXWng9kwf4bvWVuKRjcwyHtEWtKrmvhPzTo',
    pair: 'toroSOL / JitoSOL',
    symbolA: 'toroSOL',
    symbolB: 'JitoSOL',
    mintA: CHAIN.TORO_MINT,
    mintB: 'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn',
    decimalsA: 9,
    decimalsB: 9,
    isToken2022A: true,
    isToken2022B: false,
    t22FeeBpsA: null, // toroSOL: read live
    t22FeeBpsB: 0,
    tickSpacing: 8,
    feeRate: 1000,
    protocolFeeRate: 2500,
    liquidity: '1525664449',
    sqrtPrice: '18423700000000000000',
    tickCurrent: -25,
    tvlUsd: null,
    gapBps: 215.0,
    tier: 'FLEET',
    rigTier: 4,
    ilRisk: 'IL-FREE LST',
    dualControl: true,
    kingmakerRole: 'Tier 4A LIVE Correlated-LST Rig (ts=8, 10bp, cfg BwfsBwGm, LIVE on Jupiter SOL→JitoSOL→toroSOL!)',
    highlightBadge: 'LIVE TIER 4A // VIRTUALLY IL-FREE CORRELATED LST BRIDGE',
  },
  {
    address: '4nvwGThsRNmWLE1sREmse7tKcK94HVHXHhecVmsnoLXu',
    config: 'ECvVf6PcyYfUeHFE2n64FPu83jnTRVycFjJPBPV1WMA',
    pair: 'mSOL / toroSOL',
    symbolA: 'mSOL',
    symbolB: 'toroSOL',
    mintA: 'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So',
    mintB: CHAIN.TORO_MINT,
    decimalsA: 9,
    decimalsB: 9,
    isToken2022A: false,
    isToken2022B: true,
    t22FeeBpsA: 0,
    t22FeeBpsB: null, // toroSOL: read live
    tickSpacing: 16,
    feeRate: 7500,
    protocolFeeRate: 2500,
    liquidity: '953402880',
    sqrtPrice: '19152700000000000000',
    tickCurrent: 752,
    tvlUsd: null,
    gapBps: 281.0,
    tier: 'FLEET',
    rigTier: 5,
    ilRisk: 'IL-FREE LST',
    dualControl: true,
    kingmakerRole: 'Tier 4B LIVE Marinade LST Rig (ts=16, 75bp, cfg ECvVf6Pc - 5/5 FTDI buckets, DIRECT Jupiter!)',
    highlightBadge: 'LIVE TIER 4B // 75bp CORRELATED LST BRIDGE (5/5 FTDI BUCKETS)',
  },
  {
    address: 'G4Az8rND3pNy4tC3JaZdn57ZvhUEFZQ9oxwqzMHsyX6u',
    config: '2L7Z3AcrZTXCQnHj4yAuDbgDrYsuHYz1diM5usq17PXS',
    pair: 'INF / toroSOL',
    symbolA: 'INF',
    symbolB: 'toroSOL',
    mintA: '5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm',
    mintB: CHAIN.TORO_MINT,
    decimalsA: 9,
    decimalsB: 9,
    isToken2022A: false,
    isToken2022B: true,
    t22FeeBpsA: 0,
    t22FeeBpsB: null, // toroSOL: read live
    tickSpacing: 8,
    feeRate: 1500,
    protocolFeeRate: 2500,
    liquidity: '2299397890',
    sqrtPrice: '19418000000000000000',
    tickCurrent: 1028,
    tvlUsd: null,
    gapBps: 220.0,
    tier: 'FLEET',
    rigTier: 7,
    ilRisk: 'IL-FREE LST',
    dualControl: true,
    kingmakerRole: 'Tier 4C LIVE Sanctum Infinity LST Rig (ts=8, 15bp, ±1.8% W=3.6% ultra-dense, cfg 2L7Z3Acr, DIRECT Jupiter!)',
    highlightBadge: 'LIVE TIER 4C // 15bp ULTRA-DENSE INF CORRELATED LST (8/8 COMPLETE!)',
  },
  {
    address: 'BSddxwYW73as8852ZTHRH13pbZEmZ96NBjayc5mSVtkZ',
    config: 'CuRxokDVEuCjovsSNkvUbkpTW3fCTYMbuFqPf3kpZgEz',
    pair: 'SOL / USDC',
    symbolA: 'SOL',
    symbolB: 'USDC',
    mintA: CHAIN.WSOL_MINT,
    mintB: CHAIN.USDC_MINT,
    decimalsA: 9,
    decimalsB: 6,
    isToken2022A: false,
    isToken2022B: false,
    t22FeeBpsA: 0,
    t22FeeBpsB: 0,
    tickSpacing: 32896,
    feeRate: 300,
    protocolFeeRate: 2500,
    liquidity: '1026380348',
    sqrtPrice: '4966867946602014908',
    tickCurrent: -26287,
    tvlUsd: null,
    gapBps: -1.7,
    tier: 'FLEET',
    ilRisk: 'SOL/USD MODERATE',
    dualControl: false,
    kingmakerRole: 'Live-filling clearing-fee flagship (3.0bp stationary lever, 25% proto rake, Splash Pool full-range)',
  },
  {
    address: 'FqQesD6AyRCQz9bpdHyaKbfg7sbQeEMnwkwwp9hPy273',
    config: '8hdTW4eVCHC2hJ29kf1HkU6MiBR6XsZ1ryi4VrjGg32F',
    pair: 'FLY / USDC',
    symbolA: 'FLY',
    symbolB: 'USDC',
    mintA: '7C95pQAtX8M2U97Txut8JSKUp7VLJVyPVEL7xknUAWFy',
    mintB: CHAIN.USDC_MINT,
    decimalsA: 6,
    decimalsB: 6,
    isToken2022A: true,
    isToken2022B: false,
    t22FeeBpsA: 0,
    t22FeeBpsB: 0,
    tickSpacing: 32896,
    feeRate: 60000,
    protocolFeeRate: 2500,
    liquidity: '2802408882',
    sqrtPrice: '3140739504307075408',
    tickCurrent: -35411,
    tvlUsd: null,
    gapBps: null,
    tier: 'FLEET',
    ilRisk: 'HIGH VOL',
    dualControl: false,
    hookBricked: true,
    kingmakerRole: 'FLY TransferHook (8h5bqpsB) ProgramData permanently closed - parked at 600bp, non-transferable',
  },
  {
    address: 'CdvDD8WMKjXzXs3LCshha2QnnhPsd3WZ9nyU6sv7C7RM',
    config: '2LDbdSNMyuRQ9gCgUKjWm4Znq1US1X2R9aoSenuwkTqP',
    pair: 'orca / USDC',
    symbolA: 'orca',
    symbolB: 'USDC',
    mintA: 'CaLyryATQhnVZaau425zAJ9fNf4uNWVa1GKD6JN94AX9',
    mintB: CHAIN.USDC_MINT,
    decimalsA: 9,
    decimalsB: 6,
    isToken2022A: false,
    isToken2022B: false,
    t22FeeBpsA: 0,
    t22FeeBpsB: 0,
    tickSpacing: 32896,
    feeRate: 4200,
    protocolFeeRate: 2500,
    liquidity: '1130082074103',
    sqrtPrice: '1079413028919822',
    tickCurrent: -194935,
    tvlUsd: null,
    gapBps: 67.5,
    tier: 'FLEET',
    ilRisk: 'HIGH VOL',
    dualControl: false,
    kingmakerRole: 'Meteora-calibrated 42bp extraction Splash Pool (+67.5bp gap) linked to 4-tier orca/Supasexi cluster',
  },
  {
    address: 'B9jiKecdvVtfBC4kkMnokKKhKXZrPrZA4eQpWVTtPduZ',
    config: 'HGYCRq6asBGsmY6bip7GTpRAhmsrWPmsm7yAxoGPRnku',
    pair: 'SOL / FLY',
    symbolA: 'SOL',
    symbolB: 'FLY',
    mintA: CHAIN.WSOL_MINT,
    mintB: '7C95pQAtX8M2U97Txut8JSKUp7VLJVyPVEL7xknUAWFy',
    decimalsA: 9,
    decimalsB: 6,
    isToken2022A: false,
    isToken2022B: true,
    t22FeeBpsA: 0,
    t22FeeBpsB: 0,
    tickSpacing: 32896,
    feeRate: 60000,
    protocolFeeRate: 2500,
    liquidity: '8109950081',
    sqrtPrice: '37382331436703973839',
    tickCurrent: 14126,
    tvlUsd: null,
    gapBps: null,
    tier: 'FLEET',
    ilRisk: 'HIGH VOL',
    dualControl: false,
    hookBricked: true,
    kingmakerRole: 'FLY TransferHook (8h5bqpsB) ProgramData permanently closed - parked at 600bp, non-transferable',
  },
  {
    address: 'BAYPKxy6uttiRJRSJ57rYxhpakvAJkKqB1CLYuNNWyXC',
    config: '12yTE48QR6bGK4EMcyY8XsARbX1TRTEbwHYSuuxR1Hp8',
    pair: 'SOL / LADDERS',
    symbolA: 'SOL',
    symbolB: 'LADDERS',
    mintA: CHAIN.WSOL_MINT,
    mintB: 'Gh34uRdnNKPDxFDkZCzaNVKTHsdk6Rjm26Kxwt5s1vQd',
    decimalsA: 9,
    decimalsB: 6,
    isToken2022A: false,
    isToken2022B: true,
    t22FeeBpsA: 0,
    t22FeeBpsB: 0,
    tickSpacing: 128,
    feeRate: 10000,
    protocolFeeRate: 2500,
    liquidity: '1014725236043',
    sqrtPrice: '855180064789889478742',
    tickCurrent: 76732,
    tvlUsd: null,
    gapBps: null,
    tier: 'FLEET',
    ilRisk: 'HIGH VOL',
    dualControl: false,
    kingmakerRole: '1.00% high-fee LadderLaunch CLMM rig (25% proto rake)',
  },
  {
    address: '8mUyhDY8eF7QPAYyEM4Lyt2NaahTNPPasLXDGU4GG4JS',
    config: 'D8WBXfePEmWoK27pRoCKvzfsjZrWZJVmGN9tZguvnKBB',
    pair: 'orca / Supasexi',
    symbolA: 'orca',
    symbolB: 'Supasexi',
    mintA: 'CaLyryATQhnVZaau425zAJ9fNf4uNWVa1GKD6JN94AX9',
    mintB: 'HgUBLLQW8UULiZ58tfrtzMUTReARyX1MPFK3kBTo4VBQ',
    decimalsA: 9,
    decimalsB: 9,
    isToken2022A: false,
    isToken2022B: false,
    t22FeeBpsA: 0,
    t22FeeBpsB: 0,
    tickSpacing: 16,
    feeRate: 1250,
    protocolFeeRate: 2500,
    liquidity: '153891610534579046',
    sqrtPrice: '48174984147809009924',
    tickCurrent: 19200,
    tvlUsd: null,
    gapBps: null,
    tier: 'FLEET',
    ilRisk: 'CORRELATED',
    dualControl: false,
    kingmakerRole: 'Tight ts=16 multi-fee cluster (12.5bp..100bp dispersed fee ladder)',
  },
  {
    address: 'EEEEBfiPZbNDNnzwAgJJSHqsWz7u4iuDfTWfpzfZqgzT',
    config: 'HDE78Mg7ukJht34qd9yifnDGkdZoAFu5K5dSGQiHDDRq',
    pair: 'GgsS / USDC',
    symbolA: 'GgsS',
    symbolB: 'USDC',
    mintA: 'v62Jv9pwMTREWV9f6TetZfMafV254vo99p7HSF25BPr',
    mintB: CHAIN.USDC_MINT,
    decimalsA: 9,
    decimalsB: 6,
    isToken2022A: false,
    isToken2022B: false,
    t22FeeBpsA: 0,
    t22FeeBpsB: 0,
    tickSpacing: 32896,
    feeRate: 50,
    protocolFeeRate: 2500,
    liquidity: '181690449251',
    sqrtPrice: '1293786072540211',
    tickCurrent: -191311,
    tvlUsd: null,
    gapBps: -5.6,
    tier: 'FLEET',
    ilRisk: 'HIGH VOL',
    dualControl: false,
    kingmakerRole: 'Ultra-low 0.5bp clearing funnel Splash Pool (25% proto rake)',
  },
  {
    address: 'H2mo3scnwH3yd95taYwdq8KBZphWVKV8tpzRVavH31uw',
    config: '12yTE48QR6bGK4EMcyY8XsARbX1TRTEbwHYSuuxR1Hp8',
    pair: 'SOL / LAUNCHIT',
    symbolA: 'SOL',
    symbolB: 'LAUNCHIT',
    mintA: CHAIN.WSOL_MINT,
    mintB: 'FVMVJVbP5WVjcCpCSBWa7w38bZmiSJ6pA5e3i857VY5s',
    decimalsA: 9,
    decimalsB: 6,
    isToken2022A: false,
    isToken2022B: true,
    t22FeeBpsA: 0,
    t22FeeBpsB: 0,
    tickSpacing: 128,
    feeRate: 3000,
    protocolFeeRate: 2500,
    liquidity: '1035019740763',
    sqrtPrice: '903411220694392266529',
    tickCurrent: 77829,
    tvlUsd: null,
    gapBps: null,
    tier: 'FLEET',
    ilRisk: 'HIGH VOL',
    dualControl: false,
    kingmakerRole: '12N feeAuth + 25% proto rake CLMM (0.30%..1.00%, custom locker ProgramData closed)',
  },
  {
    address: 'FnfJEV3FgH3H2kxYkvhJLkywXF8dvXJZCYBp4LHGV4jr',
    config: 'HDE78Mg7ukJht34qd9yifnDGkdZoAFu5K5dSGQiHDDRq',
    pair: 'HOOK / USDC',
    symbolA: 'HOOK',
    symbolB: 'USDC',
    mintA: 'XEEu6i2pqjsZn63spYuyDCd5yizaE1pJ7iPbNPW1oMo',
    mintB: CHAIN.USDC_MINT,
    decimalsA: 9,
    decimalsB: 6,
    isToken2022A: true,
    isToken2022B: false,
    t22FeeBpsA: 0,
    t22FeeBpsB: 0,
    tickSpacing: 32896,
    feeRate: 50,
    protocolFeeRate: 2500,
    liquidity: '164705794111',
    sqrtPrice: '2385620591795885',
    tickCurrent: -179073,
    tvlUsd: null,
    gapBps: null,
    tier: 'FLEET',
    ilRisk: 'HIGH VOL',
    dualControl: true,
    kingmakerRole: 'HOOK triangular leg #1 (0.5bp funnel paired w/ SOL/HOOK 9zST8JLN)',
  },
  {
    address: '9zST8JLNeJXH518mDmAQRiKfYtoG8AymytyoEK8pkdfa',
    config: 'HDE78Mg7ukJht34qd9yifnDGkdZoAFu5K5dSGQiHDDRq',
    pair: 'SOL / HOOK',
    symbolA: 'SOL',
    symbolB: 'HOOK',
    mintA: CHAIN.WSOL_MINT,
    mintB: 'XEEu6i2pqjsZn63spYuyDCd5yizaE1pJ7iPbNPW1oMo',
    decimalsA: 9,
    decimalsB: 9,
    isToken2022A: false,
    isToken2022B: true,
    t22FeeBpsA: 0,
    t22FeeBpsB: 0,
    tickSpacing: 128,
    feeRate: 200,
    protocolFeeRate: 2500,
    liquidity: '370171646579',
    sqrtPrice: '38329217535994732928745',
    tickCurrent: 152789,
    tvlUsd: null,
    gapBps: null,
    tier: 'FLEET',
    ilRisk: 'HIGH VOL',
    dualControl: true,
    kingmakerRole: 'HOOK triangular leg #2 (SOL ↔ HOOK ↔ USDC, 2bp clearing lever)',
  },
  {
    address: 'BKSM7jo6KKmrHSgi58xgUmN7hDdm6TsvYB4iKZS3eEU6',
    config: '12yTE48QR6bGK4EMcyY8XsARbX1TRTEbwHYSuuxR1Hp8',
    pair: 'SOL / BTC',
    symbolA: 'SOL',
    symbolB: 'BTC',
    mintA: CHAIN.WSOL_MINT,
    mintB: '6x4VPGpYxnEM3jQJExEhRZdU59KL3ykXiMn9Nmw425ti',
    decimalsA: 9,
    decimalsB: 6,
    isToken2022A: false,
    isToken2022B: true,
    t22FeeBpsA: 0,
    t22FeeBpsB: 0,
    tickSpacing: 128,
    feeRate: 10000,
    protocolFeeRate: 2500,
    liquidity: '1036131279137',
    sqrtPrice: '903273172617901231320',
    tickCurrent: 76700,
    tvlUsd: null,
    gapBps: null,
    tier: 'FLEET',
    ilRisk: 'HIGH VOL',
    dualControl: false,
    kingmakerRole: '12N feeAuth + 25% proto rake CLMM (1.00% fee, custom locker ProgramData closed)',
  },
  {
    address: 'cmjPwV9UZ2NetwqzLybsmQkNMCMUktnNnEP3t4YQaNU',
    config: 'RTHQ6Q3ri1p9Ymis9wWw3uUfLJe1Pb8LFg5Ktqkcgav',
    pair: 'NGU / 100xbroker',
    symbolA: 'NGU',
    symbolB: '100xbroker',
    mintA: '8wZuSE7bRc43QLR1eWEtK7HtqYjTEUxwMmqqNoZciyrB',
    mintB: 'Fr28jEWz2msSCKLaHzus2nCKrwqbpTx2EyDYtsVVpump',
    decimalsA: 9,
    decimalsB: 6,
    isToken2022A: true,
    isToken2022B: true,
    t22FeeBpsA: 690,
    t22FeeBpsB: 0,
    tickSpacing: 128,
    feeRate: 300,
    protocolFeeRate: 2500,
    liquidity: '85738336025',
    sqrtPrice: '3110162843143289873247',
    tickCurrent: 102555,
    tvlUsd: null,
    gapBps: null,
    tier: 'FLEET',
    ilRisk: 'HIGH VOL',
    dualControl: true,
    kingmakerRole: 'Raydium locked-CLMM cross-venue overlap on 100xbroker (auto 6.90% T22 fee handled)',
  },
]

// ============================================================================
// Range Presets & IL Comparison Math
// ============================================================================

export interface RangePreset {
  id: string
  label: string
  sublabel: string
  lowPctVsRef: number // e.g. 0 means 1.00 * NAV (for SOL/toroSOL) or spot
  highPctVsRef: number // e.g. +3.5 means 1.035 * NAV
  solOnlyHint?: boolean
}

export const SOL_TORO_PRESETS: RangePreset[] = [
  {
    id: 'arber-snipe',
    label: 'ARBER SNIPE',
    sublabel: '[NAV, +3.5%] · Max Muleta Fee Density',
    lowPctVsRef: 0,
    highPctVsRef: 3.5,
  },
  {
    id: 'drift-bull',
    label: 'DRIFT-PROOF BULL',
    sublabel: '[NAV -1%, +8%] · Months of Floor Climb',
    lowPctVsRef: -1,
    highPctVsRef: 8,
  },
  {
    id: 'wide-passive',
    label: 'WIDE PASSIVE',
    sublabel: '[-5%, +20%] · Set & Forget Correlated LST',
    lowPctVsRef: -5,
    highPctVsRef: 20,
  },
  {
    id: 'fomo-shield',
    label: 'FOMO ASK SHIELD',
    sublabel: '[NAV +2.8%, +18%] · Tier 2 Breakout Capture',
    lowPctVsRef: 2.8,
    highPctVsRef: 18,
  },
]

export const USDC_TORO_PRESETS: RangePreset[] = [
  {
    id: 'tight-tri',
    label: 'TIGHT TRIANGLE',
    sublabel: '±4% around spot · Max Arb Depth',
    lowPctVsRef: -4,
    highPctVsRef: 4,
  },
  {
    id: 'balanced-runway',
    label: 'BALANCED RUNWAY',
    sublabel: '±12% around spot · SOL/USD Cushion',
    lowPctVsRef: -12,
    highPctVsRef: 12,
  },
  {
    id: 'wide-usd',
    label: 'WIDE USD BAND',
    sublabel: '±25% around spot · Passive Routing',
    lowPctVsRef: -25,
    highPctVsRef: 25,
  },
]

export const GENERIC_CLMM_PRESETS: RangePreset[] = [
  { id: 'tight-10', label: 'TIGHT ±10%', sublabel: 'High fee density', lowPctVsRef: -10, highPctVsRef: 10 },
  { id: 'mid-25', label: 'BALANCED ±25%', sublabel: 'Standard CLMM band', lowPctVsRef: -25, highPctVsRef: 25 },
  { id: 'wide-60', label: 'WIDE ±60%', sublabel: 'Low maintenance', lowPctVsRef: -60, highPctVsRef: 60 },
  { id: 'full-range', label: 'FULL RANGE', sublabel: 'Zero out-of-range risk', lowPctVsRef: -99, highPctVsRef: 9999 },
]

/**
 * Convert human price range [minHumanPrice, maxHumanPrice] into Orca aligned ticks.
 * - For SOL/toroSOL (mintA=SOL, mintB=toroSOL): Orca priceBPerA = toroSOL/SOL = 1 / (SOL per toroSOL),
 *   so HIGHER SOL/toroSOL = LOWER Orca tick!
 * - For USDC/toroSOL (mintA=USDC, mintB=toroSOL): Orca priceBPerA = toroSOL/USDC = 1 / (USD per toroSOL),
 *   so HIGHER USD/toroSOL = LOWER Orca tick!
 */
export function computeAlignedTicksForPool(args: {
  pool: OrcaLpPoolMeta
  lowPctVsRef: number
  highPctVsRef: number
  refSolPerToro?: number
  refUsdPerToro?: number
}): { tickLower: number; tickUpper: number; minHumanPrice: number; maxHumanPrice: number } {
  const { pool, lowPctVsRef, highPctVsRef } = args
  if (isSplashPool(pool.tickSpacing) || highPctVsRef >= 5000) {
    const full = getFullRangeTicks(pool.tickSpacing)
    return { ...full, minHumanPrice: 0, maxHumanPrice: Infinity }
  }

  const sqrtP = BigInt(pool.sqrtPrice || '0')
  const spotBPerA = sqrtP > 0n
    ? sqrtPriceX64ToPrice(sqrtP, pool.decimalsA, pool.decimalsB)
    : tickIndexToPrice(pool.tickCurrent, pool.decimalsA, pool.decimalsB)

  // Inverted human price display for SOL/toroSOL, USDC/toroSOL, and USDT/toroSOL (quote per toroSOL)
  const isToroQuoteInverted =
    pool.mintB === CHAIN.TORO_MINT &&
    (pool.mintA === CHAIN.WSOL_MINT ||
      pool.mintA === CHAIN.USDC_MINT ||
      pool.mintA === TORO_KINGMAKER_POOLS.USDT_MINT)
  if (isToroQuoteInverted) {
    const spotQuotePerToro = spotBPerA > 0 ? 1 / spotBPerA : 1.3
    const refQuotePerToro =
      pool.mintA === CHAIN.WSOL_MINT
        ? (args.refSolPerToro ?? spotQuotePerToro)
        : (args.refUsdPerToro ?? spotQuotePerToro)
    const minQuote = Math.max(1e-6, refQuotePerToro * (1 + lowPctVsRef / 100))
    const maxQuote = Math.max(minQuote * 1.002, refQuotePerToro * (1 + highPctVsRef / 100))
    const pLowBPerA = 1 / maxQuote
    const pHighBPerA = 1 / minQuote
    let tickLower = alignTickFloor(priceToTickIndex(pLowBPerA, pool.decimalsA, pool.decimalsB), pool.tickSpacing)
    let tickUpper = alignTickCeil(priceToTickIndex(pHighBPerA, pool.decimalsA, pool.decimalsB), pool.tickSpacing)
    if (tickUpper <= tickLower) tickUpper = tickLower + pool.tickSpacing
    return {
      tickLower,
      tickUpper,
      minHumanPrice: 1 / tickIndexToPrice(tickUpper, pool.decimalsA, pool.decimalsB),
      maxHumanPrice: 1 / tickIndexToPrice(tickLower, pool.decimalsA, pool.decimalsB),
    }
  }

  // Standard priceBPerA pool
  const minP = Math.max(1e-18, spotBPerA * Math.max(0.02, 1 + lowPctVsRef / 100))
  const maxP = Math.max(minP * 1.01, spotBPerA * (1 + highPctVsRef / 100))
  let tickLower = alignTickFloor(priceToTickIndex(minP, pool.decimalsA, pool.decimalsB), pool.tickSpacing)
  let tickUpper = alignTickCeil(priceToTickIndex(maxP, pool.decimalsA, pool.decimalsB), pool.tickSpacing)
  if (tickUpper <= tickLower) tickUpper = tickLower + pool.tickSpacing
  return {
    tickLower,
    tickUpper,
    minHumanPrice: tickIndexToPrice(tickLower, pool.decimalsA, pool.decimalsB),
    maxHumanPrice: tickIndexToPrice(tickUpper, pool.decimalsA, pool.decimalsB),
  }
}

/**
 * Compute real concentrated CLMM Impermanent Loss vs HODL for:
 *  (1) SOL / toroSOL (completely immune to SOL/USD moves; only tiny monotonic NAV climb)
 *  (2) Volatile SOL / USDC pair (full exposure to SOL/USD swings, amplified by CLMM concentration!)
 */
export function computeIlComparison(args: {
  solUsdChangePct: number // e.g. -40% or +80%
  navClimbPct: number // e.g. +5% monotonic toroSOL floor rise
  clmmRangePct?: number // e.g. 8% range on volatile pair vs full-range
}): {
  solToroFullIlPct: number
  solToroClmmIlPct: number
  volatileFullIlPct: number
  volatileClmmIlPct: number
} {
  const fullRangeIl = (ratio: number): number => {
    const r = Math.max(0.01, ratio)
    return ((2 * Math.sqrt(r)) / (1 + r) - 1) * 100
  }
  const clmmIl = (ratio: number, halfWidthPct: number): number => {
    const r = Math.max(0.01, ratio)
    const pa = Math.max(0.05, 1 - halfWidthPct / 100)
    const pb = 1 + halfWidthPct / 100
    const s0 = 1
    const sa = Math.sqrt(pa)
    const sb = Math.sqrt(pb)
    const s = Math.sqrt(r)
    // Initial amounts for L = 1 at P0 = 1: x0 = (1/s0 - 1/sb), y0 = (s0 - sa)
    const x0 = 1 / s0 - 1 / sb
    const y0 = s0 - sa
    const vHold = x0 * r + y0
    let x1 = 0
    let y1 = 0
    if (s <= sa) {
      x1 = 1 / sa - 1 / sb
      y1 = 0
    } else if (s >= sb) {
      x1 = 0
      y1 = sb - sa
    } else {
      x1 = 1 / s - 1 / sb
      y1 = s - sa
    }
    const vLp = x1 * r + y1
    return vHold > 0 ? ((vLp - vHold) / vHold) * 100 : 0
  }

  const navRatio = 1 + args.navClimbPct / 100
  const usdRatio = Math.max(0.05, 1 + args.solUsdChangePct / 100)
  return {
    solToroFullIlPct: fullRangeIl(navRatio),
    solToroClmmIlPct: clmmIl(navRatio, 8),
    volatileFullIlPct: fullRangeIl(usdRatio),
    volatileClmmIlPct: clmmIl(usdRatio, args.clmmRangePct ?? 15),
  }
}

// ============================================================================
// Live Quote Calculator
// ============================================================================

export interface LpQuoteResult {
  /** False when the pool price or a transfer fee has not been read: amounts are NaN and no deposit may be built. */
  quotable: boolean
  tickLower: number
  tickUpper: number
  isSplash: boolean
  inRange: boolean
  depositMode: 'DUAL' | 'SINGLE_A' | 'SINGLE_B'
  liquidity: bigint
  reqNetA: bigint
  reqNetB: bigint
  grossA: bigint
  grossB: bigint
  t22FeeA: bigint
  t22FeeB: bigint
  tokenMaxA: bigint
  tokenMaxB: bigint
  autoMintSolLamports: bigint
  totalSolNeeded: number
  uiNetA: number
  uiNetB: number
  uiGrossA: number
  uiGrossB: number
  uiT22FeeA: number
  uiT22FeeB: number
  depositUsd: number
  lpSharePct: number
  estDailyFeesUsd: number | null
  estAprPct: number | null
}

export function quoteOrcaDeposit(args: {
  pool: OrcaLpPoolMeta
  tickLower: number
  tickUpper: number
  inputAmountA: number // UI units of Token A (or TOTAL SOL budget if autoMintToroSol on SOL/toroSOL!)
  inputAmountB: number // UI units of Token B
  inputAnchor: 'A' | 'B' | 'BOTH'
  slippageBps: number
  autoMintToroSol: boolean
  navSol: number
  solUsd: number
  /** Measured 24h volume. Without it fee and APR estimates are null. */
  vol24hUsd: number | null
}): LpQuoteResult {
  const { pool, tickLower, tickUpper, slippageBps, autoMintToroSol, navSol, solUsd, vol24hUsd } = args
  const sqrtP = BigInt(pool.sqrtPrice || '0')
  const sqrtA = tickIndexToSqrtPriceX64(tickLower)
  const sqrtB = tickIndexToSqrtPriceX64(tickUpper)
  const inRange = sqrtP > sqrtA && sqrtP < sqrtB
  const depositMode: 'DUAL' | 'SINGLE_A' | 'SINGLE_B' =
    sqrtP <= sqrtA ? 'SINGLE_A' : sqrtP >= sqrtB ? 'SINGLE_B' : 'DUAL'

  const scaleA = Math.pow(10, pool.decimalsA)
  const scaleB = Math.pow(10, pool.decimalsB)
  const maxFeeCap = 100_000_000_000_000n // 100k toroSOL cap

  const isSolToro = pool.mintA === CHAIN.WSOL_MINT && pool.mintB === CHAIN.TORO_MINT
  const isUsdcToro = pool.mintA === CHAIN.USDC_MINT && pool.mintB === CHAIN.TORO_MINT

  // Every amount below depends on the pool price and both transfer fees. Without them, there is no quote.
  const feeA = pool.t22FeeBpsA
  const feeB = pool.t22FeeBpsB
  if (BigInt(pool.sqrtPrice || '0') <= 0n || feeA === null || feeB === null) {
    return {
      quotable: false,
      tickLower,
      tickUpper,
      isSplash: isSplashPool(pool.tickSpacing),
      inRange,
      depositMode,
      liquidity: 0n,
      reqNetA: 0n,
      reqNetB: 0n,
      grossA: 0n,
      grossB: 0n,
      t22FeeA: 0n,
      t22FeeB: 0n,
      tokenMaxA: 0n,
      tokenMaxB: 0n,
      autoMintSolLamports: 0n,
      totalSolNeeded: NaN,
      uiNetA: NaN,
      uiNetB: NaN,
      uiGrossA: NaN,
      uiGrossB: NaN,
      uiT22FeeA: NaN,
      uiT22FeeB: NaN,
      depositUsd: NaN,
      lpSharePct: NaN,
      estDailyFeesUsd: null,
      estAprPct: null,
    }
  }

  let liquidity = 0n
  let reqNetA = 0n
  let reqNetB = 0n

  if (autoMintToroSol && isSolToro && args.inputAmountA > 0) {
    // User enters TOTAL SOL budget -> solve exact split between WSOL leg + Sanctum 0% mint -> toroSOL leg (incl. the live mint T22 fee, pool.t22FeeBpsB)
    const totalSolAtoms = BigInt(Math.floor(args.inputAmountA * 1e9))
    if (depositMode === 'SINGLE_A') {
      const res = computeLiquidityFromSingleLeg(sqrtP, tickLower, tickUpper, 'A', totalSolAtoms)
      liquidity = res.liquidity
      reqNetA = res.reqA
      reqNetB = res.reqB
    } else if (depositMode === 'SINGLE_B') {
      const grossToroBudget = BigInt(Math.floor((args.inputAmountA / Math.max(0.01, navSol)) * 0.994 * 1e9))
      const netToroBudget = calcNetFromGross(grossToroBudget, feeB, maxFeeCap)
      const res = computeLiquidityFromSingleLeg(sqrtP, tickLower, tickUpper, 'B', netToroBudget)
      liquidity = res.liquidity
      reqNetA = res.reqA
      reqNetB = res.reqB
    } else {
      // Test unit liquidity to get exact SOL-cost ratio of leg A vs leg B (including T22 fee gross-up + 0.5% mint cushion)
      const probeL = 1_000_000_000_000n
      const probe = computeAmountsForLiquidity(sqrtP, tickLower, tickUpper, probeL)
      const probeGrossB = calcGrossFromNet(probe.reqB, feeB, maxFeeCap)
      const solCostA = Number(probe.reqA)
      const solCostB = Number(probeGrossB) * navSol * 1.005
      const fracA = solCostA / Math.max(1, solCostA + solCostB)
      const solLegA = BigInt(Math.floor(Number(totalSolAtoms) * fracA * 0.992))
      const res = computeLiquidityFromSingleLeg(sqrtP, tickLower, tickUpper, 'A', solLegA)
      liquidity = res.liquidity
      reqNetA = res.reqA
      reqNetB = res.reqB
    }
  } else if (args.inputAnchor === 'A') {
    const grossInA = BigInt(Math.max(0, Math.floor(args.inputAmountA * scaleA)))
    const netInA = calcNetFromGross(grossInA, feeA, maxFeeCap)
    const res = computeLiquidityFromSingleLeg(sqrtP, tickLower, tickUpper, 'A', netInA)
    liquidity = res.liquidity
    reqNetA = res.reqA
    reqNetB = res.reqB
  } else if (args.inputAnchor === 'B') {
    const grossInB = BigInt(Math.max(0, Math.floor(args.inputAmountB * scaleB)))
    const netInB = calcNetFromGross(grossInB, feeB, maxFeeCap)
    const res = computeLiquidityFromSingleLeg(sqrtP, tickLower, tickUpper, 'B', netInB)
    liquidity = res.liquidity
    reqNetA = res.reqA
    reqNetB = res.reqB
  } else {
    const grossInA = BigInt(Math.max(0, Math.floor(args.inputAmountA * scaleA)))
    const grossInB = BigInt(Math.max(0, Math.floor(args.inputAmountB * scaleB)))
    const netInA = calcNetFromGross(grossInA, feeA, maxFeeCap)
    const netInB = calcNetFromGross(grossInB, feeB, maxFeeCap)
    const res = computeLiquidityForAmounts(sqrtP, tickLower, tickUpper, netInA, netInB)
    liquidity = res.liquidity
    reqNetA = res.reqA
    reqNetB = res.reqB
  }

  const grossA = calcGrossFromNet(reqNetA, feeA, maxFeeCap)
  const grossB = calcGrossFromNet(reqNetB, feeB, maxFeeCap)
  const t22FeeA = grossA > reqNetA ? grossA - reqNetA : 0n
  const t22FeeB = grossB > reqNetB ? grossB - reqNetB : 0n

  const slipMult = BigInt(10_000 + Math.max(50, slippageBps))
  const tokenMaxA = grossA > 0n ? (grossA * slipMult) / 10_000n + 1_000n : 0n
  const tokenMaxB = grossB > 0n ? (grossB * slipMult) / 10_000n + 1_000n : 0n

  const toroGrossLeg =
    pool.mintA === CHAIN.TORO_MINT ? grossA : pool.mintB === CHAIN.TORO_MINT ? grossB : 0n
  const autoMintSolLamports =
    autoMintToroSol && toroGrossLeg > 0n
      ? BigInt(Math.ceil((Number(toroGrossLeg) / 1e9) * navSol * 1.005 * 1e9))
      : 0n

  const uiNetA = Number(reqNetA) / scaleA
  const uiNetB = Number(reqNetB) / scaleB
  const uiGrossA = Number(grossA) / scaleA
  const uiGrossB = Number(grossB) / scaleB
  const uiT22FeeA = Number(t22FeeA) / scaleA
  const uiT22FeeB = Number(t22FeeB) / scaleB

  const totalSolNeeded =
    (pool.mintA === CHAIN.WSOL_MINT ? uiGrossA : 0) +
    (pool.mintB === CHAIN.WSOL_MINT ? uiGrossB : 0) +
    Number(autoMintSolLamports) / 1e9

  // USD valuation of deposit
  const spotBPerA = sqrtPriceX64ToPrice(sqrtP, pool.decimalsA, pool.decimalsB)
  let priceUsdA = 0
  let priceUsdB = 0
  if (pool.mintA === CHAIN.WSOL_MINT) {
    priceUsdA = solUsd
    priceUsdB = pool.mintB === CHAIN.TORO_MINT ? solUsd * navSol : spotBPerA > 0 ? solUsd / spotBPerA : 0
  } else if (pool.mintA === CHAIN.USDC_MINT) {
    priceUsdA = 1
    priceUsdB = pool.mintB === CHAIN.TORO_MINT ? solUsd * navSol : spotBPerA > 0 ? 1 / spotBPerA : 0
  } else if (pool.mintB === CHAIN.USDC_MINT) {
    priceUsdB = 1
    priceUsdA = spotBPerA
  } else if (pool.mintB === CHAIN.WSOL_MINT) {
    priceUsdB = solUsd
    priceUsdA = spotBPerA * solUsd
  } else if (pool.mintA === CHAIN.TORO_MINT) {
    priceUsdA = solUsd * navSol
    priceUsdB = spotBPerA > 0 ? priceUsdA / spotBPerA : priceUsdA
  } else if (pool.mintB === CHAIN.TORO_MINT) {
    priceUsdB = solUsd * navSol
    priceUsdA = spotBPerA * priceUsdB
  }
  const depositUsd = uiGrossA * priceUsdA + uiGrossB * priceUsdB

  const existingL = BigInt(pool.liquidity || '0')
  const totalL = existingL + liquidity
  const lpSharePct = totalL > 0n && inRange ? (Number(liquidity) / Number(totalL)) * 100 : existingL === 0n && liquidity > 0n ? 100 : 0

  // Fee APR calculation: (1 - protocolRake) * swapFee * dailyVolume * lpShare
  const lpFeeFraction = (pool.feeRate / 1_000_000) * (1 - pool.protocolFeeRate / 10_000)
  // Only the SOL / toroSOL flagship has a measured volume. Other pools get no estimate.
  const dailyVolUsd = pool.tier === 'FLAGSHIP_SOL_TORO' ? vol24hUsd : null
  const estDailyFeesUsd = derive([dailyVolUsd], (v) => v * lpFeeFraction * (lpSharePct / 100))
  const estAprPct = derive([estDailyFeesUsd], (f) => (depositUsd > 0 ? Math.min(9999, (f * 365 * 100) / depositUsd) : 0))

  return {
    quotable: true,
    tickLower,
    tickUpper,
    isSplash: isSplashPool(pool.tickSpacing),
    inRange,
    depositMode,
    liquidity,
    reqNetA,
    reqNetB,
    grossA,
    grossB,
    t22FeeA,
    t22FeeB,
    tokenMaxA,
    tokenMaxB,
    autoMintSolLamports,
    totalSolNeeded,
    uiNetA,
    uiNetB,
    uiGrossA,
    uiGrossB,
    uiT22FeeA,
    uiT22FeeB,
    depositUsd,
    lpSharePct,
    estDailyFeesUsd,
    estAprPct,
  }
}

// ============================================================================
// API Types & Client Calls (Cloudflare Pages Functions + Client RPC Fallback)
// ============================================================================

export interface PrepareLpOpenRequest {
  action: 'open_and_deposit'
  payer: string
  poolAddress: string
  positionMint: string // client-generated ephemeral public key (NEVER private key!)
  tickLower: number
  tickUpper: number
  liquidity: string
  tokenMaxA: string
  tokenMaxB: string
  wrapSolLamports: string
  autoMintSolLamports?: string
  /** Transfer fees the amounts above were sized with. */
  quotedFeeBpsA?: number | null
  quotedFeeBpsB?: number | null
}

export interface PrepareLpCollectRequest {
  action: 'collect_fees'
  payer: string
  poolAddress: string
  positionPda: string
  positionMint: string
  positionTokenAccount: string
  positionTokenProgram: string
}

export interface PrepareLpCloseRequest {
  action: 'close_position'
  payer: string
  poolAddress: string
  positionPda: string
  positionMint: string
  positionTokenAccount: string
  positionTokenProgram: string
}

export type PrepareLpRequest = PrepareLpOpenRequest | PrepareLpCollectRequest | PrepareLpCloseRequest

export interface PrepareLpResponse {
  unsignedTxBase64: string
  positionPda?: string
  positionMint?: string
  byteLength: number
  dynamicTickArraysCreated?: number
  simulation: SimulationResult
}

export interface WalletOrcaPosition {
  positionPda: string
  positionMint: string
  positionTokenAccount: string
  positionTokenProgram: string
  isToken2022Position: boolean
  whirlpool: string
  config: string
  isOurConfig: boolean
  pair: string
  symbolA: string
  symbolB: string
  mintA: string
  mintB: string
  decimalsA: number
  decimalsB: number
  tickSpacing: number
  isSplash: boolean
  tickLower: number
  tickUpper: number
  tickCurrent: number
  inRange: boolean
  liquidity: string
  amountA: number
  amountB: number
  feeOwedA: number
  feeOwedB: number
  feeOwedRawA: string
  feeOwedRawB: string
  minHumanPrice: number
  maxHumanPrice: number
  spotHumanPrice: number
}

/**
 * Direct client-side RPC tx builder (used both as fallback if /api/prepare-lp isn't running
 * in static Vite preview AND directly in mainnet verification scripts!).
 */
export async function buildLpTxOnChain(
  conn: Connection,
  req: PrepareLpRequest,
): Promise<PrepareLpResponse> {
  const payer = new PublicKey(req.payer)
  const poolPk = new PublicKey(req.poolAddress)
  const [wpAcc, epochInfo, bh] = await Promise.all([
    conn.getAccountInfo(poolPk, 'confirmed'),
    conn.getEpochInfo('confirmed'),
    conn.getLatestBlockhash('confirmed'),
  ])
  if (!wpAcc) throw new Error(`Whirlpool account not found: ${req.poolAddress}`)
  const wp = parseWhirlpool(wpAcc.data)

  const [mintAAcc, mintBAcc] = await conn.getMultipleAccountsInfo([wp.tokenMintA, wp.tokenMintB], 'confirmed')
  if (!mintAAcc || !mintBAcc) throw new Error('Failed to load pool mint accounts')
  const mintA = parseMintAccount(wp.tokenMintA, mintAAcc.owner, mintAAcc.data, epochInfo.epoch)
  const mintB = parseMintAccount(wp.tokenMintB, mintBAcc.owner, mintBAcc.data, epochInfo.epoch)
  if (req.action === 'open_and_deposit') assertFeesAsQuoted([req.quotedFeeBpsA, req.quotedFeeBpsB], [mintA.transferFeeBps, mintB.transferFeeBps])

  const userAtaA = deriveAta(payer, wp.tokenMintA, mintA.tokenProgram)
  const userAtaB = deriveAta(payer, wp.tokenMintB, mintB.tokenProgram)
  const hasWsolA = wp.tokenMintA.equals(WSOL_MINT_PK)
  const hasWsolB = wp.tokenMintB.equals(WSOL_MINT_PK)
  const wsolAta = hasWsolA ? userAtaA : hasWsolB ? userAtaB : null

  const existingWsolAcc = wsolAta ? await conn.getAccountInfo(wsolAta, 'confirmed') : null
  const existingWsolBal = existingWsolAcc && existingWsolAcc.data.length >= 72 ? readU64LE(existingWsolAcc.data, 64) : 0n
  const shouldUnwrapWsol = Boolean(wsolAta && existingWsolBal === 0n)

  const ixs: TransactionInstruction[] = []
  let dynamicTickArraysCreated = 0
  let positionPdaStr: string | undefined

  if (req.action === 'open_and_deposit') {
    const positionMint = new PublicKey(req.positionMint)
    const positionPda = derivePositionPda(positionMint)
    positionPdaStr = positionPda.toBase58()
    const posTokenAta = deriveAta(payer, positionMint, TOKEN_2022_PROGRAM_PK)

    const tickLower = isSplashPool(wp.tickSpacing) ? getFullRangeTicks(wp.tickSpacing).tickLower : req.tickLower
    const tickUpper = isSplashPool(wp.tickSpacing) ? getFullRangeTicks(wp.tickSpacing).tickUpper : req.tickUpper
    const startLow = getStartTickIndex(tickLower, wp.tickSpacing)
    const startUp = getStartTickIndex(tickUpper, wp.tickSpacing)
    const taLow = deriveTickArrayPda(poolPk, startLow)
    const taUp = deriveTickArrayPda(poolPk, startUp)

    const [taLowAcc, taUpAcc, ataAAcc, ataBAcc] = await conn.getMultipleAccountsInfo(
      [taLow, taUp, userAtaA, userAtaB],
      'confirmed',
    )

    // Create missing user ATAs idempotently
    if (!ataAAcc || hasWsolA) {
      ixs.push(ixCreateAtaIdempotent({ payer, ata: userAtaA, owner: payer, mint: wp.tokenMintA, tokenProgram: mintA.tokenProgram }))
    }
    if (!ataBAcc || hasWsolB) {
      ixs.push(ixCreateAtaIdempotent({ payer, ata: userAtaB, owner: payer, mint: wp.tokenMintB, tokenProgram: mintB.tokenProgram }))
    }

    // Optional 1-click Sanctum 0%-fee DepositSol to mint exact toroSOL leg atomically (mintA OR mintB)!
    const autoMintLam = BigInt(req.autoMintSolLamports ?? '0')
    const toroAtaTarget = wp.tokenMintA.equals(TORO_MINT_PK)
      ? userAtaA
      : wp.tokenMintB.equals(TORO_MINT_PK)
        ? userAtaB
        : null
    if (autoMintLam > 0n && toroAtaTarget) {
      const spAcc = await conn.getAccountInfo(STAKE_POOL_PK, 'confirmed')
      if (!spAcc) throw new Error('Sanctum stake pool not found')
      const sp = parseStakePoolQuick(spAcc.data)
      ixs.push(
        ixSanctumDepositSol({
          stakePool: STAKE_POOL_PK,
          reserveStake: sp.reserveStake,
          funder: payer,
          destinationTokenAccount: toroAtaTarget,
          managerFeeAccount: sp.managerFeeAccount,
          referrerTokenAccount: toroAtaTarget,
          poolMint: TORO_MINT_PK,
          lamports: autoMintLam,
        }),
      )
    }

    // Wrap exact needed WSOL shortfall
    const desiredWrap = BigInt(req.wrapSolLamports || '0')
    if (wsolAta && desiredWrap > existingWsolBal) {
      const topUp = desiredWrap - existingWsolBal
      if (topUp > 0n) {
        ixs.push(SystemProgram.transfer({ fromPubkey: payer, toPubkey: wsolAta, lamports: topUp }))
        ixs.push(ixSyncNative(wsolAta))
      }
    }

    // Initialize missing dynamic tick arrays (148 B each, idempotent)
    if (!taLowAcc) {
      ixs.push(ixInitializeDynamicTickArray({ whirlpool: poolPk, funder: payer, startTickIndex: startLow, idempotent: true }))
      dynamicTickArraysCreated++
    }
    if (!taUpAcc && !taUp.equals(taLow)) {
      ixs.push(ixInitializeDynamicTickArray({ whirlpool: poolPk, funder: payer, startTickIndex: startUp, idempotent: true }))
      dynamicTickArraysCreated++
    }

    ixs.push(
      ixOpenPositionWithTokenExtensions({
        funder: payer,
        owner: payer,
        positionMint,
        whirlpool: poolPk,
        tickLowerIndex: tickLower,
        tickUpperIndex: tickUpper,
        withTokenMetadata: true,
      }),
      ixIncreaseLiquidityV2({
        whirlpool: poolPk,
        tokenProgramA: mintA.tokenProgram,
        tokenProgramB: mintB.tokenProgram,
        positionAuthority: payer,
        position: positionPda,
        positionTokenAccount: posTokenAta,
        tokenMintA: wp.tokenMintA,
        tokenMintB: wp.tokenMintB,
        tokenOwnerAccountA: userAtaA,
        tokenOwnerAccountB: userAtaB,
        tokenVaultA: wp.tokenVaultA,
        tokenVaultB: wp.tokenVaultB,
        tickArrayLower: taLow,
        tickArrayUpper: taUp,
        liquidityAmount: BigInt(req.liquidity),
        tokenMaxA: BigInt(req.tokenMaxA),
        tokenMaxB: BigInt(req.tokenMaxB),
      }),
    )

    if (shouldUnwrapWsol && wsolAta) {
      ixs.push(ixCloseTokenAccount({ account: wsolAta, destination: payer, owner: payer, tokenProgram: TOKEN_PROGRAM_PK }))
    }
  } else if (req.action === 'collect_fees' || req.action === 'close_position') {
    const posPda = new PublicKey(req.positionPda)
    const posMint = new PublicKey(req.positionMint)
    const posTokenAta = new PublicKey(req.positionTokenAccount)
    const posTokenProg = new PublicKey(req.positionTokenProgram)
    positionPdaStr = posPda.toBase58()

    const posAcc = await conn.getAccountInfo(posPda, 'confirmed')
    if (!posAcc) throw new Error(`Position account not found: ${req.positionPda}`)
    const pos = parsePosition(posAcc.data)
    const taLow = deriveTickArrayPda(poolPk, getStartTickIndex(pos.tickLowerIndex, wp.tickSpacing))
    const taUp = deriveTickArrayPda(poolPk, getStartTickIndex(pos.tickUpperIndex, wp.tickSpacing))

    ixs.push(
      ixCreateAtaIdempotent({ payer, ata: userAtaA, owner: payer, mint: wp.tokenMintA, tokenProgram: mintA.tokenProgram }),
      ixCreateAtaIdempotent({ payer, ata: userAtaB, owner: payer, mint: wp.tokenMintB, tokenProgram: mintB.tokenProgram }),
    )

    if (pos.liquidity > 0n) {
      ixs.push(ixUpdateFeesAndRewards({ whirlpool: poolPk, position: posPda, tickArrayLower: taLow, tickArrayUpper: taUp }))
    }

    if (req.action === 'close_position' && pos.liquidity > 0n) {
      ixs.push(
        ixDecreaseLiquidityV2({
          whirlpool: poolPk,
          tokenProgramA: mintA.tokenProgram,
          tokenProgramB: mintB.tokenProgram,
          positionAuthority: payer,
          position: posPda,
          positionTokenAccount: posTokenAta,
          tokenMintA: wp.tokenMintA,
          tokenMintB: wp.tokenMintB,
          tokenOwnerAccountA: userAtaA,
          tokenOwnerAccountB: userAtaB,
          tokenVaultA: wp.tokenVaultA,
          tokenVaultB: wp.tokenVaultB,
          tickArrayLower: taLow,
          tickArrayUpper: taUp,
          liquidityAmount: pos.liquidity,
          tokenMinA: 0n,
          tokenMinB: 0n,
        }),
      )
    }

    ixs.push(
      ixCollectFeesV2({
        whirlpool: poolPk,
        positionAuthority: payer,
        position: posPda,
        positionTokenAccount: posTokenAta,
        tokenMintA: wp.tokenMintA,
        tokenMintB: wp.tokenMintB,
        tokenOwnerAccountA: userAtaA,
        tokenVaultA: wp.tokenVaultA,
        tokenOwnerAccountB: userAtaB,
        tokenVaultB: wp.tokenVaultB,
        tokenProgramA: mintA.tokenProgram,
        tokenProgramB: mintB.tokenProgram,
      }),
    )

    if (req.action === 'close_position') {
      if (posTokenProg.equals(TOKEN_2022_PROGRAM_PK)) {
        ixs.push(
          ixClosePositionWithTokenExtensions({
            positionAuthority: payer,
            receiver: payer,
            position: posPda,
            positionMint: posMint,
            positionTokenAccount: posTokenAta,
          }),
        )
      } else {
        ixs.push(
          ixClosePositionLegacy({
            positionAuthority: payer,
            receiver: payer,
            position: posPda,
            positionMint: posMint,
            positionTokenAccount: posTokenAta,
          }),
        )
      }
    }

    if (shouldUnwrapWsol && wsolAta) {
      ixs.push(ixCloseTokenAccount({ account: wsolAta, destination: payer, owner: payer, tokenProgram: TOKEN_PROGRAM_PK }))
    }
  }

  // Add ComputeBudget limit if transaction fits comfortably under 1232 bytes
  const withCuIxs = [ComputeBudgetProgram.setComputeUnitLimit({ units: 420_000 }), ...ixs]
  let msg = new TransactionMessage({ payerKey: payer, recentBlockhash: bh.blockhash, instructions: withCuIxs }).compileToV0Message()
  let vtx = new VersionedTransaction(msg)
  let raw = vtx.serialize()
  if (raw.length > 1232) {
    // Fallback without explicit ComputeBudget ix (default 200k CU covers open+inc+autoMint ~160k CU)
    msg = new TransactionMessage({ payerKey: payer, recentBlockhash: bh.blockhash, instructions: ixs }).compileToV0Message()
    vtx = new VersionedTransaction(msg)
    raw = vtx.serialize()
  }

  const sim = await conn.simulateTransaction(vtx, { sigVerify: false })
  return {
    unsignedTxBase64: bytesToBase64(raw),
    positionPda: positionPdaStr,
    positionMint: req.positionMint,
    byteLength: raw.length,
    dynamicTickArraysCreated,
    simulation: {
      ok: sim.value.err === null,
      err: sim.value.err,
      unitsConsumed: sim.value.unitsConsumed ?? 0,
      logs: (sim.value.logs ?? []).slice(-18),
    },
  }
}

export async function prepareLpTransaction(req: PrepareLpRequest): Promise<PrepareLpResponse> {
  try {
    const res = await fetch('/api/prepare-lp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
    })
    const ct = res.headers.get('content-type') ?? ''
    if (ct.includes('application/json')) {
      const json = (await res.json()) as PrepareLpResponse & { error?: string }
      if (!res.ok) throw new Error(json.error || `LP preparation failed (${res.status})`)
      return json
    }
  } catch (err) {
    // Only fall back to direct client RPC if /api/prepare-lp endpoint is absent (404 / static preview)
    const msg = err instanceof Error ? err.message : String(err)
    if (!msg.includes('404') && !msg.includes('Failed to fetch') && !msg.includes('Unexpected token')) {
      throw err
    }
  }
  const conn = new Connection(DEFAULT_PUBLIC_RPC, 'confirmed')
  return buildLpTxOnChain(conn, req)
}

/** Null when live pool state could not be read. Deposits must not be sized from the static catalog. */
export async function fetchLiveLpPools(): Promise<OrcaLpPoolMeta[] | null> {
  try {
    const res = await fetch('/api/lp-pools', { cache: 'no-store' })
    const ct = res.headers.get('content-type') ?? ''
    if (res.ok && ct.includes('application/json')) {
      const data = (await res.json()) as { pools?: OrcaLpPoolMeta[] }
      if (Array.isArray(data.pools) && data.pools.length > 0) return data.pools
    }
  } catch {
    // reported as null
  }
  return null
}

export async function fetchWalletOrcaPositions(owner: string): Promise<WalletOrcaPosition[]> {
  try {
    const res = await fetch(`/api/lp-positions?owner=${encodeURIComponent(owner)}`, { cache: 'no-store' })
    const ct = res.headers.get('content-type') ?? ''
    if (res.ok && ct.includes('application/json')) {
      const data = (await res.json()) as { positions?: WalletOrcaPosition[] }
      if (Array.isArray(data.positions)) return data.positions
    }
  } catch {
    // fallback below
  }
  return []
}

// ============================================================================
// Wallet Standard Multi-Signer Execution (Phantom / Solflare / Backpack)
// ============================================================================

/**
 * Signs & broadcasts an Orca LP transaction via Wallet Standard.
 * When opening a new Position NFT, `extraSigners` contains the client-generated ephemeral
 * `positionMint` Keypair (whose secret key NEVER leaves the browser!).
 *
 * Pre-signs with `extraSigners` before calling the wallet so both `solana:signAndSendTransaction`
 * and `solana:signTransaction` work cleanly, and re-verifies/re-applies `extraSigners` on the
 * wallet-returned transaction before broadcasting to `/api/send-tx`.
 */
export async function signAndBroadcastOrcaTx(args: {
  unsignedTxBase64: string
  connected: ConnectedWallet
  extraSigners?: Keypair[]
  fallbackSignAndBroadcast?: (unsignedTxBase64: string) => Promise<string>
}): Promise<string> {
  const { unsignedTxBase64, connected, extraSigners = [], fallbackSignAndBroadcast } = args
  const rawBytes = base64ToBytes(unsignedTxBase64)
  const vtx = VersionedTransaction.deserialize(rawBytes)

  if (extraSigners.length > 0) {
    vtx.sign(extraSigners)
  }

  const preSignedBytes = vtx.serialize()
  const features = connected.wallet?.features ?? {}

  if ('solana:signTransaction' in features) {
    const signFeature = features['solana:signTransaction']
    const [res] = await signFeature.signTransaction({
      transaction: preSignedBytes,
      account: connected.account,
      chain: 'solana:mainnet',
    })
    const signedVtx = VersionedTransaction.deserialize(res.signedTransaction)
    // Defensive check: ensure every extraSigner signature slot is populated
    if (extraSigners.length > 0) {
      const keys = signedVtx.message.staticAccountKeys
      const missing: Keypair[] = []
      for (const kp of extraSigners) {
        const idx = keys.findIndex((k) => k.equals(kp.publicKey))
        if (idx >= 0) {
          const sig = signedVtx.signatures[idx]
          if (!sig || sig.every((b) => b === 0)) missing.push(kp)
        }
      }
      if (missing.length > 0) signedVtx.sign(missing)
    }

    const signedBase64 = bytesToBase64(signedVtx.serialize())
    const sendRes = await fetch('/api/send-tx', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ signedTxBase64: signedBase64 }),
    })
    const sendJson = (await sendRes.json().catch(() => ({}))) as { signature?: string; error?: string }
    if (!sendRes.ok || !sendJson.signature) {
      throw new Error(sendJson.error || `Transaction broadcast failed (${sendRes.status})`)
    }
    return sendJson.signature
  }

  if ('solana:signAndSendTransaction' in features) {
    const signSendFeature = features['solana:signAndSendTransaction']
    const [res] = await signSendFeature.signAndSendTransaction({
      transaction: preSignedBytes,
      account: connected.account,
      chain: 'solana:mainnet',
    })
    return encodeBase58(res.signature)
  }

  if (extraSigners.length === 0 && fallbackSignAndBroadcast) {
    return fallbackSignAndBroadcast(unsignedTxBase64)
  }

  throw new Error('Connected wallet does not support Solana transaction signing')
}

/** Merge live /api/fleet rows into our curated catalog so newly active pools appear automatically */
export function mergeFleetIntoCatalog(
  basePools: OrcaLpPoolMeta[],
  fleetRows?: FleetPoolRow[] | null,
): OrcaLpPoolMeta[] {
  const byAddr = new Map<string, OrcaLpPoolMeta>()
  for (const p of basePools) byAddr.set(p.address, { ...p })

  if (fleetRows) {
    for (const row of fleetRows) {
      const existing = byAddr.get(row.pool)
      if (existing) {
        existing.feeRate = row.feeRate || existing.feeRate
        existing.protocolFeeRate = row.protoRate || existing.protocolFeeRate
        existing.tvlUsd = row.tvlUsd ?? existing.tvlUsd
        existing.gapBps = row.gapBps ?? existing.gapBps
        existing.dualControl = row.dualControl || existing.dualControl
      } else if ((row.tvlUsd ?? 0) >= 5 && row.mintA && row.mintB) {
        const metaA = KNOWN_MINT_SYMBOLS[row.mintA]
        const metaB = KNOWN_MINT_SYMBOLS[row.mintB]
        const parts = row.pair.split('/').map((s) => s.trim())
        const symA = metaA?.symbol ?? parts[0] ?? row.mintA.slice(0, 6)
        const symB = metaB?.symbol ?? parts[1] ?? row.mintB.slice(0, 6)
        byAddr.set(row.pool, {
          address: row.pool,
          config: row.config,
          pair: `${symA} / ${symB}`,
          symbolA: symA,
          symbolB: symB,
          mintA: row.mintA,
          mintB: row.mintB,
          decimalsA: metaA?.decimals ?? 9,
          decimalsB: metaB?.decimals ?? 6,
          isToken2022A: metaA?.t22 ?? false,
          isToken2022B: metaB?.t22 ?? false,
          t22FeeBpsA: metaA?.feeBps ?? null,
          t22FeeBpsB: metaB?.feeBps ?? null,
          tickSpacing: row.tickSpacing || 128,
          feeRate: row.feeRate || 300,
          protocolFeeRate: row.protoRate || 2500,
          liquidity: '1000000',
          sqrtPrice: '0',
          tickCurrent: 0,
          tvlUsd: row.tvlUsd,
          gapBps: row.gapBps,
          tier: 'FLEET',
          ilRisk:
            (row.mintA === CHAIN.WSOL_MINT && row.mintB === CHAIN.USDC_MINT)
              ? 'SOL/USD MODERATE'
              : 'HIGH VOL',
          dualControl: row.dualControl,
          kingmakerRole: row.actionNote || `12Nqk2jy fleet config pool (${row.protoPct}% proto rake)`,
        })
      }
    }
  }

  return Array.from(byAddr.values()).sort((a, b) => {
    const rank = (t: OrcaLpPoolMeta['tier']) =>
      t === 'FLAGSHIP_SOL_TORO' ? 0 : t === 'FLAGSHIP_USDC_TORO' ? 1 : 2
    const rd = rank(a.tier) - rank(b.tier)
    if (rd !== 0) return rd
    return byKnownDesc(a.tvlUsd, b.tvlUsd)
  })
}

export function orcaPoolDeepLink(pool: Pick<OrcaLpPoolMeta, 'address' | 'mintA' | 'mintB'>): string {
  return `https://www.orca.so/pools?tokens=${pool.mintA}&tokens=${pool.mintB}`
}

export const IL_BENCHMARKS_FULL_RANGE = [
  { scenario: 'SOL/toroSOL +2% NAV drift', ratio: '1.02x', ilPct: -0.0049, safe: true },
  { scenario: 'SOL/toroSOL +5% NAV drift', ratio: '1.05x', ilPct: -0.0297, safe: true },
  { scenario: 'SOL/toroSOL +10% NAV drift', ratio: '1.10x', ilPct: -0.1134, safe: true },
  { scenario: 'SOL/toroSOL +28.12% realized', ratio: '1.281x', ilPct: -0.7629, safe: true },
  { scenario: 'Volatile token -50% dump', ratio: '0.50x', ilPct: -5.7191, safe: false },
  { scenario: 'Memecoin crash -80%', ratio: '0.20x', ilPct: -25.4644, safe: false },
  { scenario: 'Memecoin rug -95%', ratio: '0.05x', ilPct: -57.4082, safe: false },
] as const

export const KINGMAKER_SIDE_POOL_ROADMAP = [
  {
    tier: 'TIER 0',
    pair: 'SOL / toroSOL',
    poolAddress: 'ENoKoKnK5rooSn7Xu4vqdaJF2q3DxT3AfawLsFRfBy8A',
    rigTier: 0 as const,
    spec: 'ENoKoKnK · ts=4 · 2bp funnel · 25% proto',
    status: 'LIVE ON-CHAIN',
    clearBps: '+206.1bp',
    il: 'IL-FREE LST',
    role: 'LIVE on standby 12N config 7f194Xfj; ultra-tight 2bp funnel feeding cross-tier double-burn cascades (3.96% burn).',
  },
  {
    tier: 'TIER 1',
    pair: 'SOL / toroSOL',
    poolAddress: CHAIN.ORCA_SOL_POOL,
    rigTier: 1 as const,
    spec: '3m5V1Ufe · ts=8 · 30bp · 25% proto',
    status: 'LIVE FLAGSHIP',
    clearBps: '+234.8bp',
    il: 'IL-FREE LST',
    role: 'Keeper-powered Muleta engine (98.8% snipe fill, 1,556+ waves) - 75% of swap fees go straight to LPs.',
  },
  {
    tier: 'TIER 2',
    pair: 'SOL / toroSOL',
    poolAddress: '6hJBEo9zAQTa9pxJXQrpaH9qPjgWWmT4ZrJwTduq1rEi',
    rigTier: 2 as const,
    spec: '6hJBEo9z · ts=64 · 600bp FOMO Max',
    status: 'LIVE ON-CHAIN',
    clearBps: '+209.2bp flip',
    il: 'IL-FREE LST',
    role: 'LIVE at Orca-max 600bp on config 5gBdTqeT [NAV+2.8%, +18%]; 600bp→5bp fee flip detonates instant Sanctum arb cascades.',
  },
  {
    tier: 'TIER 3A',
    pair: 'USDC / toroSOL',
    poolAddress: CHAIN.ORCA_USDC_POOL,
    rigTier: 3 as const,
    spec: '559rsvoX · ts=64 · 30bp · JUP DIRECT',
    status: 'LIVE ACTIVE',
    clearBps: '+236.8bp',
    il: 'SOL/USD MODERATE',
    role: 'Deepened 2.12x (L=209M)! Zero-bait macro triangle with BSddxwYW SOL/USDC (2.96bp) + Sanctum 0% mint.',
  },
  {
    tier: 'TIER 3B',
    pair: 'USDT / toroSOL',
    poolAddress: 'Acke3PCDWN34D9KEVps4dQ6LggW69Jj5ibsd3G9JbXQM',
    rigTier: 6 as const,
    spec: 'Acke3PCD · ts=8 · 4bp · ±4% DENSE',
    status: 'LIVE ON-CHAIN',
    clearBps: '+208.0bp',
    il: 'SOL/USD MODERATE',
    role: 'LIVE on config qbRvfJSS! 3x denser TVL/W (±4% band), 4bp macro USD double-burn funnel - both-way DIRECT Jupiter live.',
  },
  {
    tier: 'TIER 4A',
    pair: 'toroSOL / JitoSOL',
    poolAddress: '8zudQbYNr1vbVVcGNxTNUQFiH9rRTMXvJWeVVC8gJib1',
    rigTier: 4 as const,
    spec: '8zudQbYN · ts=8 · 10bp · JUP DIRECT',
    status: 'LIVE ON-CHAIN',
    clearBps: '+215.0bp',
    il: 'IL-FREE LST',
    role: 'LIVE on config BwfsBwGm! Deepened 2.54x (L=1.53B) - virtually IL-free correlated LST bridge routing direct on Jupiter.',
  },
  {
    tier: 'TIER 4B',
    pair: 'mSOL / toroSOL',
    poolAddress: '4nvwGThsRNmWLE1sREmse7tKcK94HVHXHhecVmsnoLXu',
    rigTier: 5 as const,
    spec: '4nvwGThs · ts=16 · 75bp · JUP DIRECT',
    status: 'LIVE ON-CHAIN',
    clearBps: '+281.0bp',
    il: 'IL-FREE LST',
    role: 'LIVE on config ECvVf6Pc! Fills the 5th/5th FTDI bucket (75bp) - direct 2-way Jupiter mSOL↔toroSOL live.',
  },
  {
    tier: 'TIER 4C',
    pair: 'INF / toroSOL',
    poolAddress: 'G4Az8rND3pNy4tC3JaZdn57ZvhUEFZQ9oxwqzMHsyX6u',
    rigTier: 7 as const,
    spec: 'G4Az8rND · ts=8 · 15bp · ±1.8% DENSE',
    status: 'LIVE ON-CHAIN',
    clearBps: '+220.0bp',
    il: 'IL-FREE LST',
    role: 'LIVE on config 2L7Z3Acr! Ultra-dense ±1.8% Sanctum Infinity LST bridge (L=2.30B, 0% IL) completing 8/8 · 100% RouteCov · 98.8 KBI!',
  },
] as const

