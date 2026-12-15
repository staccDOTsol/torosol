// Live Solana Mainnet BlenderVaults read, permissionless discovery, and unsigned deposit/withdraw tx builder.
// Bit-exact Anchor v2 1-byte discriminators (deposit=5, withdraw=6) matching staccDOTsol/blender-vaults.
// 100% non-custodial, 0 KV writes, strict Solana Mainnet only.

import { PublicKey, Transaction, TransactionInstruction } from './_sol'
import {
  ADDR,
  base64ToBytes,
  bytesToBase64,
  deriveAta,
  ixCreateAtaIdempotent,
  jsonResponse,
  readU64LE,
  rpcCall,
  type WorkerEnv,
} from './_shared'
import { matchEdgeCache, putEdgeCache } from './_indexerStore'
import {
  BLENDER_BINARY_PROGRAM_ID,
  BLENDER_KERNEL_PROGRAM_ID,
  BLENDER_MAINNET_ACCOUNTS,
  BLENDER_VAULTS_PROGRAM_ID,
  BLENDER_VENUE_PROGRAM_ID,
  PREDICT_PM_AMM_PROGRAM_ID,
  previewDeposit,
  previewRedeem,
} from '../../src/lib/blenderInteropMath'

const EMPTY_ADDRESS = new PublicKey(new Uint8Array(32))
const ANCHOR_DISC_SIZE = 8
const BLENDER_VAULT_PAYLOAD_SIZE = 800
const SHORT_POOL_PAYLOAD_SIZE = 400
const VENUE_MARKET_PAYLOAD_SIZE = 456
const VENUE_BANK_PAYLOAD_SIZE = 200
const BINARY_MARKET_PAYLOAD_SIZE = 496

// Exact sha256("account:<TypeName>")[0..8] discriminators verified on live Solana Mainnet
export const BLENDER_ACCOUNT_DISC = {
  BlenderVault: Uint8Array.from([0x0f, 0x72, 0xd3, 0xb2, 0xf4, 0x07, 0x29, 0x12]),
  LeveragedShortPool: Uint8Array.from([0x17, 0x8a, 0x4c, 0xed, 0x14, 0x82, 0x67, 0xa7]),
  VenueMarket: Uint8Array.from([0x7e, 0x1b, 0x74, 0xec, 0xf0, 0x51, 0x00, 0x1c]),
  VenueBank: Uint8Array.from([0xb2, 0x80, 0xcd, 0xb7, 0x74, 0x95, 0x55, 0x85]),
  BinaryMarket: Uint8Array.from([0x0b, 0x27, 0xd7, 0xc6, 0x9e, 0x4f, 0xfe, 0x92]),
} as const

const VAULT_OFF = {
  authority: 0,
  venueProgram: 64,
  venueMarket: 96,
  quoteMint: 160,
  baseMint: 192,
  shareMint: 224,
  quoteVault: 256,
  baseVault: 288,
  shortPool: 320,
  shortReceiptVault: 352,
  activeHedgeMarket: 480,
  perpPosition: 384,
  lpPosition: 416,
  quoteTokenProgram: 544,
  baseTokenProgram: 576,
  shareTokenProgram: 608,
  vaultId: 640,
  totalShares: 648,
  lastNavQuote: 656,
  cumulativeRebalances: 688,
  targetLeverageBps: 716,
  maxOracleStalenessSecs: 732,
  reserveBufferBps: 750,
  withdrawFeeBps: 764,
  maxOracleConfBps: 770,
  maxMarkDeviationBps: 772,
  lastNetDeltaBps: 780,
  strategyKind: 782,
  ammMode: 783,
  venueKind: 784,
  fundingMode: 785,
  quoteDecimals: 786,
  baseDecimals: 787,
  shareDecimals: 788,
  depositsPaused: 790,
} as const

export const BLENDER_IX_DISCRIM = {
  deposit: 5,
  withdraw: 6,
} as const

const VAULT_ERROR_MESSAGES: Record<number, string> = {
  6000: 'Unauthorized vault caller',
  6001: 'Vault deposits are currently paused on-chain',
  6002: 'Amount must be greater than zero',
  6003: 'Amount is too small to mint shares',
  6004: 'Slippage tolerance exceeded - please retry',
  6005: 'Vault oracle refresh in progress - please retry in a few seconds',
  6006: 'Oracle confidence interval too wide - please retry shortly',
  6007: 'Mark price deviates too far from oracle - please retry shortly',
  6008: 'Rebalance cooldown active',
  6009: 'No rebalance trigger condition active',
  6010: 'Post-rebalance slippage ceiling exceeded',
  6011: 'Post-rebalance net delta exceeds tolerance',
  6012: 'Post-rebalance margin ratio below safe floor',
  6013: 'Parameter exceeds immutable hard protocol ceiling',
  6014: 'Invalid strategy or risk configuration',
  6015: 'Vault is insolvent',
  6016: 'Binary hedge allocation exceeds budget cap',
  6017: 'Reentrancy guard triggered',
  6018: 'Invalid venue program or account binding',
  6019: 'Unsupported token program',
  6020: 'Aliased source and destination accounts',
  6021: 'Arithmetic overflow or underflow',
}

export function decodeBlenderSimulationError(
  err: unknown,
  logs: string[] | undefined,
  action: 'deposit' | 'withdraw',
): string | null {
  if (err === null || err === undefined) return null
  const logJoined = (logs ?? []).join('\n').toLowerCase()
  if (typeof err === 'string') {
    if (err === 'AccountNotFound') {
      return action === 'deposit'
        ? 'No USDC balance or SOL fee account found in this wallet'
        : 'No bVAULT share balance found in this wallet'
    }
    if (err === 'InsufficientFundsForRent') {
      return 'Insufficient SOL balance for account rent and transaction fee'
    }
    return `Mainnet simulation rejected: ${err}`
  }
  const ixErr = (err as Record<string, unknown>)?.InstructionError
  if (Array.isArray(ixErr) && ixErr.length >= 2) {
    const inner = ixErr[1]
    if (typeof inner === 'string') {
      if (inner === 'InsufficientFunds') {
        return action === 'deposit' ? 'Insufficient USDC or SOL balance' : 'Insufficient bVAULT or SOL balance'
      }
      if (inner === 'InvalidAccountData' || inner === 'UninitializedAccount') {
        return action === 'deposit'
          ? 'No USDC token account found in this wallet'
          : 'No bVAULT share account found in this wallet'
      }
      return `Mainnet simulation rejected: ${inner}`
    }
    if (inner && typeof inner === 'object' && 'Custom' in inner) {
      const code = Number((inner as Record<string, unknown>).Custom)
      const normalized = code >= 12000 && code <= 12021 ? code - 6000 : code
      if (normalized === 6003 && action === 'withdraw') {
        return 'Insufficient bVAULT share balance for this withdrawal'
      }
      if (VAULT_ERROR_MESSAGES[normalized]) {
        return VAULT_ERROR_MESSAGES[normalized]!
      }
      if (code === 1 || logJoined.includes('insufficient funds')) {
        return action === 'deposit'
          ? 'Insufficient USDC balance for this deposit'
          : 'Insufficient bVAULT share balance for this withdrawal'
      }
      return `On-chain program error (code ${code})`
    }
  }
  if (logJoined.includes('insufficient funds')) {
    return action === 'deposit'
      ? 'Insufficient USDC balance for this deposit'
      : 'Insufficient bVAULT share balance for this withdrawal'
  }
  return 'Mainnet simulation failed - verify wallet balance and retry'
}

export interface DecodedMainnetBlenderVault {
  address: PublicKey
  authority?: PublicKey
  venueProgram: PublicKey
  venueMarket: PublicKey
  quoteMint: PublicKey
  baseMint: PublicKey
  shareMint: PublicKey
  quoteVault: PublicKey
  baseVault: PublicKey
  shortPool: PublicKey
  shortReceiptVault: PublicKey
  perpPosition: PublicKey
  lpPosition: PublicKey
  activeHedgeMarket?: PublicKey
  quoteTokenProgram: PublicKey
  baseTokenProgram: PublicKey
  shareTokenProgram: PublicKey
  vaultId: bigint
  totalShares: bigint
  lastNavQuote: bigint
  cumulativeRebalances?: bigint
  targetLeverageBps?: number
  maxOracleStalenessSecs?: number
  reserveBufferBps?: number
  withdrawFeeBps: number
  maxOracleConfBps?: number
  maxMarkDeviationBps?: number
  lastNetDeltaBps?: number
  strategyKind?: number
  ammMode?: number
  venueKind?: number
  fundingMode?: number
  quoteDecimals: number
  baseDecimals: number
  shareDecimals: number
  depositsPaused: boolean
}

export interface DecodedMainnetShortPool {
  address: PublicKey
  authority: PublicKey
  venueProgram: PublicKey
  venueMarket: PublicKey
  perpPosition: PublicKey
  quoteMint: PublicKey
  baseMint: PublicKey
  shortShareMint: PublicKey
  quoteVault: PublicKey
  quoteTokenProgram: PublicKey
  shareTokenProgram: PublicKey
  poolId: bigint
  totalShares: bigint
  lastNavQuote: bigint
  lastRebalanceTs: bigint
  cumulativeRebalances: bigint
  targetLeverageBps: number
  quoteDecimals: number
  baseDecimals: number
  shareDecimals: number
  depositsPaused: boolean
}

export interface DecodedMainnetVenueMarket {
  address: PublicKey
  authority: PublicKey
  baseMint: PublicKey
  quoteMint: PublicKey
  baseVault: PublicKey
  quoteVault: PublicKey
  perpVault: PublicKey
  baseTokenProgram: PublicKey
  quoteTokenProgram: PublicKey
  oracleFeed: PublicKey
  oraclePriceE6: bigint
  markPriceE6: bigint
  lastOracleTs: bigint
  lastFundingTs: bigint
  fundingRateBpsPerDay: bigint
  longOiBase: bigint
  shortOiBase: bigint
  ammBaseReserve: bigint
  ammQuoteReserve: bigint
  oracleConfBps: number
  maintMarginBps: number
  initMarginBps: number
  perpTakerFeeBps: number
  ammFeeBps: number
  ammKind: number
  baseDecimals: number
  quoteDecimals: number
}

export interface DecodedMainnetVenueBank {
  address: PublicKey
  creator: PublicKey
  mint: PublicKey
  vault: PublicKey
  tokenProgram: PublicKey
  totalDeposits: bigint
  totalBorrows: bigint
  lastAccrualTs: bigint
  baseRateBps: number
  slopeRateBps: number
  maxUtilizationBps: number
  collateralWeightBps: number
  decimals: number
}

export interface DecodedMainnetBinaryMarket {
  address: PublicKey
  creator: PublicKey
  decider: PublicKey
  oracleAccount: PublicKey
  collateralMint: PublicKey
  collateralEscrow: PublicKey
  passMint: PublicKey
  failMint: PublicKey
  ammPassVault: PublicKey
  ammFailVault: PublicKey
  tokenProgram: PublicKey
  externalPmAmmPool: PublicKey
  marketId: bigint
  unitCollateral: bigint
  circulation: bigint
  mintEndSlot: bigint
  decideEndSlot: bigint
  expiryTs: bigint
  ammPassReserve: bigint
  ammFailReserve: bigint
  ammLiquidityL: bigint
  totalVolumeQuote: bigint
  totalFeesQuote: bigint
  ammFeeBps: number
  predicateKind: number
  decision: number
  ammCurve: number
  collateralDecimals: number
  settled: boolean
}

function matchesDisc(bytes: Uint8Array, expected: Uint8Array): boolean {
  if (bytes.length < ANCHOR_DISC_SIZE) return false
  for (let i = 0; i < ANCHOR_DISC_SIZE; i += 1) {
    if (bytes[i] !== expected[i]) return false
  }
  return true
}

function readPubkeyAt(bytes: Uint8Array, offset: number): PublicKey {
  return new PublicKey(bytes.subarray(offset, offset + 32))
}

function readU16At(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! | (bytes[offset + 1]! << 8)
}

function readU32At(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset]! |
      (bytes[offset + 1]! << 8) |
      (bytes[offset + 2]! << 16) |
      (bytes[offset + 3]! << 24)) >>>
    0
  )
}

function readI64LE(bytes: Uint8Array, offset: number): bigint {
  const u = readU64LE(bytes, offset)
  return u >= 1n << 63n ? u - (1n << 64n) : u
}

function u64LeBytes(v: bigint): Uint8Array {
  const b = new Uint8Array(8)
  new DataView(b.buffer).setBigUint64(0, v, true)
  return b
}

function encodeDiscU64U64(disc: number, a: bigint, b: bigint): Uint8Array {
  const buf = new Uint8Array(17)
  buf[0] = disc & 0xff
  const dv = new DataView(buf.buffer)
  dv.setBigUint64(1, a, true)
  dv.setBigUint64(9, b, true)
  return buf
}

export function decodeMainnetBlenderVault(address: PublicKey, rawAccountBytes: Uint8Array): DecodedMainnetBlenderVault {
  if (!matchesDisc(rawAccountBytes, BLENDER_ACCOUNT_DISC.BlenderVault) || rawAccountBytes.length !== ANCHOR_DISC_SIZE + BLENDER_VAULT_PAYLOAD_SIZE) {
    throw new Error(`Invalid BlenderVault account length: ${rawAccountBytes.length}`)
  }
  const p = rawAccountBytes.subarray(ANCHOR_DISC_SIZE)
  return {
    address,
    authority: readPubkeyAt(p, VAULT_OFF.authority),
    venueProgram: readPubkeyAt(p, VAULT_OFF.venueProgram),
    venueMarket: readPubkeyAt(p, VAULT_OFF.venueMarket),
    quoteMint: readPubkeyAt(p, VAULT_OFF.quoteMint),
    baseMint: readPubkeyAt(p, VAULT_OFF.baseMint),
    shareMint: readPubkeyAt(p, VAULT_OFF.shareMint),
    quoteVault: readPubkeyAt(p, VAULT_OFF.quoteVault),
    baseVault: readPubkeyAt(p, VAULT_OFF.baseVault),
    shortPool: readPubkeyAt(p, VAULT_OFF.shortPool),
    shortReceiptVault: readPubkeyAt(p, VAULT_OFF.shortReceiptVault),
    perpPosition: readPubkeyAt(p, VAULT_OFF.perpPosition),
    lpPosition: readPubkeyAt(p, VAULT_OFF.lpPosition),
    activeHedgeMarket: readPubkeyAt(p, VAULT_OFF.activeHedgeMarket),
    quoteTokenProgram: readPubkeyAt(p, VAULT_OFF.quoteTokenProgram),
    baseTokenProgram: readPubkeyAt(p, VAULT_OFF.baseTokenProgram),
    shareTokenProgram: readPubkeyAt(p, VAULT_OFF.shareTokenProgram),
    vaultId: readU64LE(p, VAULT_OFF.vaultId),
    totalShares: readU64LE(p, VAULT_OFF.totalShares),
    lastNavQuote: readU64LE(p, VAULT_OFF.lastNavQuote),
    cumulativeRebalances: readU64LE(p, VAULT_OFF.cumulativeRebalances),
    targetLeverageBps: readU32At(p, VAULT_OFF.targetLeverageBps),
    maxOracleStalenessSecs: readU32At(p, VAULT_OFF.maxOracleStalenessSecs),
    reserveBufferBps: readU16At(p, VAULT_OFF.reserveBufferBps),
    withdrawFeeBps: readU16At(p, VAULT_OFF.withdrawFeeBps),
    maxOracleConfBps: readU16At(p, VAULT_OFF.maxOracleConfBps),
    maxMarkDeviationBps: readU16At(p, VAULT_OFF.maxMarkDeviationBps),
    lastNetDeltaBps: readU16At(p, VAULT_OFF.lastNetDeltaBps),
    strategyKind: p[VAULT_OFF.strategyKind]!,
    ammMode: p[VAULT_OFF.ammMode]!,
    venueKind: p[VAULT_OFF.venueKind]!,
    fundingMode: p[VAULT_OFF.fundingMode]!,
    quoteDecimals: p[VAULT_OFF.quoteDecimals]!,
    baseDecimals: p[VAULT_OFF.baseDecimals]!,
    shareDecimals: p[VAULT_OFF.shareDecimals]!,
    depositsPaused: p[VAULT_OFF.depositsPaused]! !== 0,
  }
}

export function decodeMainnetShortPool(address: PublicKey, rawAccountBytes: Uint8Array): DecodedMainnetShortPool {
  if (!matchesDisc(rawAccountBytes, BLENDER_ACCOUNT_DISC.LeveragedShortPool) || rawAccountBytes.length !== ANCHOR_DISC_SIZE + SHORT_POOL_PAYLOAD_SIZE) {
    throw new Error(`Invalid LeveragedShortPool account length: ${rawAccountBytes.length}`)
  }
  const sp = rawAccountBytes.subarray(ANCHOR_DISC_SIZE)
  return {
    address,
    authority: readPubkeyAt(sp, 0),
    venueProgram: readPubkeyAt(sp, 32),
    venueMarket: readPubkeyAt(sp, 64),
    perpPosition: readPubkeyAt(sp, 96),
    quoteMint: readPubkeyAt(sp, 128),
    baseMint: readPubkeyAt(sp, 160),
    shortShareMint: readPubkeyAt(sp, 192),
    quoteVault: readPubkeyAt(sp, 224),
    quoteTokenProgram: readPubkeyAt(sp, 256),
    shareTokenProgram: readPubkeyAt(sp, 288),
    poolId: readU64LE(sp, 320),
    totalShares: readU64LE(sp, 328),
    lastNavQuote: readU64LE(sp, 336),
    lastRebalanceTs: readI64LE(sp, 344),
    cumulativeRebalances: readU64LE(sp, 352),
    targetLeverageBps: readU32At(sp, 360),
    quoteDecimals: sp[393]!,
    baseDecimals: sp[394]!,
    shareDecimals: sp[395]!,
    depositsPaused: sp[397]! !== 0,
  }
}

export function decodeMainnetVenueMarket(address: PublicKey, rawAccountBytes: Uint8Array): DecodedMainnetVenueMarket {
  if (!matchesDisc(rawAccountBytes, BLENDER_ACCOUNT_DISC.VenueMarket) || rawAccountBytes.length !== ANCHOR_DISC_SIZE + VENUE_MARKET_PAYLOAD_SIZE) {
    throw new Error(`Invalid VenueMarket account length: ${rawAccountBytes.length}`)
  }
  const mp = rawAccountBytes.subarray(ANCHOR_DISC_SIZE)
  return {
    address,
    authority: readPubkeyAt(mp, 0),
    baseMint: readPubkeyAt(mp, 32),
    quoteMint: readPubkeyAt(mp, 64),
    baseVault: readPubkeyAt(mp, 96),
    quoteVault: readPubkeyAt(mp, 128),
    perpVault: readPubkeyAt(mp, 160),
    baseTokenProgram: readPubkeyAt(mp, 192),
    quoteTokenProgram: readPubkeyAt(mp, 224),
    oracleFeed: readPubkeyAt(mp, 256),
    oraclePriceE6: readU64LE(mp, 288),
    markPriceE6: readU64LE(mp, 296),
    lastOracleTs: readI64LE(mp, 304),
    lastFundingTs: readI64LE(mp, 312),
    fundingRateBpsPerDay: readI64LE(mp, 320),
    longOiBase: readU64LE(mp, 328),
    shortOiBase: readU64LE(mp, 336),
    ammBaseReserve: readU64LE(mp, 344),
    ammQuoteReserve: readU64LE(mp, 352),
    oracleConfBps: readU16At(mp, 440),
    maintMarginBps: readU16At(mp, 442),
    initMarginBps: readU16At(mp, 444),
    perpTakerFeeBps: readU16At(mp, 446),
    ammFeeBps: readU16At(mp, 448),
    ammKind: mp[450]!,
    baseDecimals: mp[451]!,
    quoteDecimals: mp[452]!,
  }
}

export function decodeMainnetVenueBank(address: PublicKey, rawAccountBytes: Uint8Array): DecodedMainnetVenueBank {
  if (!matchesDisc(rawAccountBytes, BLENDER_ACCOUNT_DISC.VenueBank) || rawAccountBytes.length !== ANCHOR_DISC_SIZE + VENUE_BANK_PAYLOAD_SIZE) {
    throw new Error(`Invalid VenueBank account length: ${rawAccountBytes.length}`)
  }
  const bp = rawAccountBytes.subarray(ANCHOR_DISC_SIZE)
  return {
    address,
    creator: readPubkeyAt(bp, 0),
    mint: readPubkeyAt(bp, 32),
    vault: readPubkeyAt(bp, 64),
    tokenProgram: readPubkeyAt(bp, 96),
    totalDeposits: readU64LE(bp, 128),
    totalBorrows: readU64LE(bp, 136),
    lastAccrualTs: readI64LE(bp, 144),
    baseRateBps: readU16At(bp, 184),
    slopeRateBps: readU16At(bp, 186),
    maxUtilizationBps: readU16At(bp, 188),
    collateralWeightBps: readU16At(bp, 190),
    decimals: bp[192]!,
  }
}

export function decodeMainnetBinaryMarket(address: PublicKey, rawAccountBytes: Uint8Array): DecodedMainnetBinaryMarket {
  if (!matchesDisc(rawAccountBytes, BLENDER_ACCOUNT_DISC.BinaryMarket) || rawAccountBytes.length !== ANCHOR_DISC_SIZE + BINARY_MARKET_PAYLOAD_SIZE) {
    throw new Error(`Invalid BinaryMarket account length: ${rawAccountBytes.length}`)
  }
  const bp = rawAccountBytes.subarray(ANCHOR_DISC_SIZE)
  return {
    address,
    creator: readPubkeyAt(bp, 0),
    decider: readPubkeyAt(bp, 32),
    oracleAccount: readPubkeyAt(bp, 64),
    collateralMint: readPubkeyAt(bp, 96),
    collateralEscrow: readPubkeyAt(bp, 128),
    passMint: readPubkeyAt(bp, 160),
    failMint: readPubkeyAt(bp, 192),
    ammPassVault: readPubkeyAt(bp, 224),
    ammFailVault: readPubkeyAt(bp, 256),
    tokenProgram: readPubkeyAt(bp, 288),
    externalPmAmmPool: readPubkeyAt(bp, 320),
    marketId: readU64LE(bp, 352),
    unitCollateral: readU64LE(bp, 360),
    circulation: readU64LE(bp, 368),
    mintEndSlot: readU64LE(bp, 376),
    decideEndSlot: readU64LE(bp, 384),
    expiryTs: readI64LE(bp, 392),
    ammPassReserve: readU64LE(bp, 424),
    ammFailReserve: readU64LE(bp, 432),
    ammLiquidityL: readU64LE(bp, 440),
    totalVolumeQuote: readU64LE(bp, 448),
    totalFeesQuote: readU64LE(bp, 456),
    ammFeeBps: readU16At(bp, 480),
    predicateKind: bp[482]!,
    decision: bp[483]!,
    ammCurve: bp[484]!,
    collateralDecimals: bp[485]!,
    settled: bp[486]! !== 0,
  }
}

/**
 * Derives the mandatory P0 remaining_accounts `[short_perp_position, short_quote_vault]`
 * required by `blender_vaults::deposit` whenever `vault.uses_short_pool()` is true.
 */
export function deriveShortPoolRemainingAccounts(args: {
  shortPool: PublicKey
  venueMarket: PublicKey
  venueProgram?: PublicKey
  vaultsProgram?: PublicKey
}): { shortPerpPosition: PublicKey; shortQuoteVault: PublicKey } {
  const enc = new TextEncoder()
  const venueProgram = args.venueProgram ?? new PublicKey(BLENDER_VENUE_PROGRAM_ID)
  const vaultsProgram = args.vaultsProgram ?? new PublicKey(BLENDER_VAULTS_PROGRAM_ID)
  const [shortPerpPosition] = PublicKey.findProgramAddressSync(
    [enc.encode('perp_pos'), args.venueMarket.toBytes(), args.shortPool.toBytes()],
    venueProgram,
  )
  const [shortQuoteVault] = PublicKey.findProgramAddressSync(
    [enc.encode('short_qvault'), args.shortPool.toBytes()],
    vaultsProgram,
  )
  return { shortPerpPosition, shortQuoteVault }
}

export function buildBlenderDepositIx(args: {
  depositor: PublicKey
  vault: DecodedMainnetBlenderVault
  depositorQuoteAccount: PublicKey
  depositorShareAccount: PublicKey
  quoteIn: bigint
  minSharesOut: bigint
  programId?: PublicKey
  shortPerpPosition?: PublicKey
  shortQuoteVault?: PublicKey
}): TransactionInstruction {
  const programId = args.programId ?? new PublicKey(BLENDER_VAULTS_PROGRAM_ID)
  const v = args.vault
  const keys = [
    { pubkey: args.depositor, isSigner: true, isWritable: false },
    { pubkey: v.address, isSigner: false, isWritable: true },
    { pubkey: v.shareMint, isSigner: false, isWritable: true },
    { pubkey: v.quoteVault, isSigner: false, isWritable: true },
    { pubkey: v.baseVault, isSigner: false, isWritable: false },
    { pubkey: v.quoteMint, isSigner: false, isWritable: false },
    { pubkey: args.depositorQuoteAccount, isSigner: false, isWritable: true },
    { pubkey: args.depositorShareAccount, isSigner: false, isWritable: true },
    { pubkey: v.venueMarket, isSigner: false, isWritable: false },
    { pubkey: v.perpPosition, isSigner: false, isWritable: false },
    { pubkey: v.lpPosition, isSigner: false, isWritable: false },
    { pubkey: v.shortPool, isSigner: false, isWritable: false },
    { pubkey: v.shortReceiptVault, isSigner: false, isWritable: false },
    { pubkey: v.quoteTokenProgram, isSigner: false, isWritable: false },
    { pubkey: v.shareTokenProgram, isSigner: false, isWritable: false },
  ]

  // P0 UPG-2.1 compatibility: ALWAYS attach [short_perp_position, short_quote_vault]
  // in remaining_accounts when vault.uses_short_pool() so deposit marks shortPool NAV live!
  const usesShortPool = !v.shortPool.equals(EMPTY_ADDRESS)
  if (usesShortPool) {
    const derived = deriveShortPoolRemainingAccounts({
      shortPool: v.shortPool,
      venueMarket: v.venueMarket,
      venueProgram: v.venueProgram ?? new PublicKey(BLENDER_VENUE_PROGRAM_ID),
      vaultsProgram: programId,
    })
    keys.push(
      { pubkey: args.shortPerpPosition ?? derived.shortPerpPosition, isSigner: false, isWritable: false },
      { pubkey: args.shortQuoteVault ?? derived.shortQuoteVault, isSigner: false, isWritable: false },
    )
  }

  return new TransactionInstruction({
    programId,
    keys,
    data: encodeDiscU64U64(BLENDER_IX_DISCRIM.deposit, args.quoteIn, args.minSharesOut),
  })
}

export function buildBlenderWithdrawIx(args: {
  withdrawer: PublicKey
  vault: DecodedMainnetBlenderVault
  withdrawerQuoteAccount: PublicKey
  withdrawerShareAccount: PublicKey
  sharesIn: bigint
  minQuoteOut: bigint
  programId?: PublicKey
}): TransactionInstruction {
  const programId = args.programId ?? new PublicKey(BLENDER_VAULTS_PROGRAM_ID)
  const v = args.vault
  const venueProgram = v.venueProgram ?? new PublicKey(BLENDER_VENUE_PROGRAM_ID)
  const enc = new TextEncoder()

  const [venueBaseVault] = PublicKey.findProgramAddressSync(
    [enc.encode('venue_base_vault'), v.venueMarket.toBytes()],
    venueProgram,
  )
  const [venueQuoteVault] = PublicKey.findProgramAddressSync(
    [enc.encode('venue_quote_vault'), v.venueMarket.toBytes()],
    venueProgram,
  )
  const [venuePerpVault] = PublicKey.findProgramAddressSync(
    [enc.encode('venue_perp_vault'), v.venueMarket.toBytes()],
    venueProgram,
  )
  const [shortShareMint] = PublicKey.findProgramAddressSync(
    [enc.encode('short_mint'), v.shortPool.toBytes()],
    programId,
  )
  const [shortQuoteVault] = PublicKey.findProgramAddressSync(
    [enc.encode('short_qvault'), v.shortPool.toBytes()],
    programId,
  )
  const [shortPerpPosition] = PublicKey.findProgramAddressSync(
    [enc.encode('perp_pos'), v.venueMarket.toBytes(), v.shortPool.toBytes()],
    venueProgram,
  )

  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: args.withdrawer, isSigner: true, isWritable: false },
      { pubkey: v.address, isSigner: false, isWritable: true },
      { pubkey: v.shareMint, isSigner: false, isWritable: true },
      { pubkey: v.quoteVault, isSigner: false, isWritable: true },
      { pubkey: v.baseVault, isSigner: false, isWritable: true },
      { pubkey: v.quoteMint, isSigner: false, isWritable: false },
      { pubkey: v.baseMint, isSigner: false, isWritable: false },
      { pubkey: args.withdrawerQuoteAccount, isSigner: false, isWritable: true },
      { pubkey: args.withdrawerShareAccount, isSigner: false, isWritable: true },
      { pubkey: v.venueMarket, isSigner: false, isWritable: true },
      { pubkey: venueBaseVault, isSigner: false, isWritable: true },
      { pubkey: venueQuoteVault, isSigner: false, isWritable: true },
      { pubkey: venuePerpVault, isSigner: false, isWritable: true },
      { pubkey: v.perpPosition, isSigner: false, isWritable: true },
      { pubkey: v.lpPosition, isSigner: false, isWritable: true },
      { pubkey: v.shortPool, isSigner: false, isWritable: true },
      { pubkey: shortShareMint, isSigner: false, isWritable: true },
      { pubkey: shortQuoteVault, isSigner: false, isWritable: true },
      { pubkey: shortPerpPosition, isSigner: false, isWritable: true },
      { pubkey: v.shortReceiptVault, isSigner: false, isWritable: true },
      { pubkey: venueProgram, isSigner: false, isWritable: false },
      { pubkey: v.quoteTokenProgram, isSigner: false, isWritable: false },
      { pubkey: v.baseTokenProgram, isSigner: false, isWritable: false },
      { pubkey: v.shareTokenProgram, isSigner: false, isWritable: false },
    ],
    data: encodeDiscU64U64(BLENDER_IX_DISCRIM.withdraw, args.sharesIn, args.minQuoteOut),
  })
}

function readSplTokenBalance(dataB64: string | undefined): bigint {
  if (!dataB64) return 0n
  const bytes = base64ToBytes(dataB64)
  if (bytes.length < 72) return 0n
  return readU64LE(bytes, 64)
}

function readVaultCash(vault: DecodedMainnetBlenderVault, account: {owner?: string; data?: [string, string]} | null | undefined): bigint {
  if (account?.owner !== vault.quoteTokenProgram.toBase58() || account.data?.[1] !== 'base64') {
    throw new Error('Mainnet vault custody account unavailable')
  }
  const data = base64ToBytes(account.data[0])
  if (data.length < 165 || (data[108] !== 1 && data[108] !== 2) ||
      !readPubkeyAt(data, 0).equals(vault.quoteMint) || !readPubkeyAt(data, 32).equals(vault.address)) {
    throw new Error('Mainnet vault custody account does not match the selected vault')
  }
  return readU64LE(data, 64)
}

function vaultShareNav(assets: bigint, shares: bigint, quoteScale: number, shareScale: number): number | null {
  return shares > 0n ? Number(((Number(assets) / quoteScale) / (Number(shares) / shareScale)).toFixed(6)) : null
}

export async function readBlenderAccount(env: WorkerEnv, address: PublicKey, program: string): Promise<Uint8Array> {
  const { value } = await rpcCall<{ value: { data: [string, string]; owner: string } | null }>(env, 'getAccountInfo', [
    address.toBase58(), { encoding: 'base64', commitment: 'confirmed' },
  ])
  if (!value || value.owner !== program || value.data?.[1] !== 'base64') {
    throw new Error('Selected mainnet account is missing or has the wrong program owner')
  }
  return base64ToBytes(value.data[0])
}

export async function readBlenderVault(env: WorkerEnv, address?: string | null): Promise<DecodedMainnetBlenderVault> {
  const pubkey = new PublicKey(address == null ? BLENDER_MAINNET_ACCOUNTS.vault : address.trim())
  return decodeMainnetBlenderVault(pubkey, await readBlenderAccount(env, pubkey, BLENDER_VAULTS_PROGRAM_ID))
}

export async function handleGetBlenderVault(
  env: WorkerEnv,
  walletStr?: string | null,
  vaultStr?: string | null,
) {
  const vault = await readBlenderVault(env, vaultStr)
  const vaultPk = vault.address

  const enc = new TextEncoder()
  const [kernelGuardPda] = PublicKey.findProgramAddressSync(
    [enc.encode('kernel_guard'), vaultPk.toBytes()],
    new PublicKey(BLENDER_VAULTS_PROGRAM_ID),
  )

  const usesShortPool = !vault.shortPool.equals(EMPTY_ADDRESS)
  const [shortShareMintPda] = usesShortPool
    ? PublicKey.findProgramAddressSync(
        [enc.encode('short_mint'), vault.shortPool.toBytes()],
        new PublicKey(BLENDER_VAULTS_PROGRAM_ID),
      )
    : [null]

  const [blenderProgDataPda] = PublicKey.findProgramAddressSync(
    [new PublicKey(BLENDER_VAULTS_PROGRAM_ID).toBytes()],
    new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111'),
  )

  const keysToFetch = [
    vault.quoteVault.toBase58(),
    vault.venueMarket.toBase58(),
    vault.shortPool.toBase58(),
    (vault.activeHedgeMarket ?? EMPTY_ADDRESS).toBase58(),
    kernelGuardPda.toBase58(),
    BLENDER_KERNEL_PROGRAM_ID,
    blenderProgDataPda.toBase58(),
  ]
  let walletPk: PublicKey | null = null
  let walletQuoteAta: PublicKey | null = null
  let walletShareAta: PublicKey | null = null

  if (walletStr != null) {
    walletPk = new PublicKey(walletStr.trim())
    walletQuoteAta = deriveAta(walletPk, vault.quoteMint, vault.quoteTokenProgram)
    walletShareAta = deriveAta(walletPk, vault.shareMint, vault.shareTokenProgram)
    keysToFetch.push(walletQuoteAta.toBase58(), walletShareAta.toBase58())
    if (shortShareMintPda) {
      const walletShortAta = deriveAta(walletPk, shortShareMintPda, vault.shareTokenProgram)
      keysToFetch.push(walletShortAta.toBase58())
    }
  }

  const multiRes = await rpcCall<{ value: Array<{ data?: [string, string]; owner?: string; executable?: boolean } | null> }>(
    env,
    'getMultipleAccounts',
    [keysToFetch, { encoding: 'base64', commitment: 'confirmed' }],
  )
  const quoteVaultRaw = readVaultCash(vault, multiRes?.value?.[0])
  const totalAssetsRaw = vault.lastNavQuote > quoteVaultRaw ? vault.lastNavQuote : quoteVaultRaw
  const quoteScale = 10 ** vault.quoteDecimals
  const shareScale = 10 ** vault.shareDecimals

  const sharePriceUsdc = vaultShareNav(totalAssetsRaw, vault.totalShares, quoteScale, shareScale)
  const freeCashUsdc = Number(quoteVaultRaw) / quoteScale
  const freeCashRatioBps =
    totalAssetsRaw > 0n ? Math.min(10_000, Math.round((Number(quoteVaultRaw) * 10_000) / Number(totalAssetsRaw))) : null

  // Live on-chain VenueMarket oracle price, confidence band, mark deviation, and funding rate
  let oraclePriceUsd: number | null = null
  let markPriceUsd: number | null = null
  let oracleAgeSecs: number | null = null
  let oracleConfBps: number | null = null
  let markDeviationBps: number | null = null
  let fundingBpsPerDay: number | null = null
  const venueRawB64 = multiRes?.value?.[1]?.data?.[0]
  if (venueRawB64) {
    const venueBytes = base64ToBytes(venueRawB64)
    if (venueBytes.length >= ANCHOR_DISC_SIZE + VENUE_MARKET_PAYLOAD_SIZE) {
      const vm = decodeMainnetVenueMarket(vault.venueMarket, venueBytes)
      const oracleE6 = Number(vm.oraclePriceE6)
      const markE6 = Number(vm.markPriceE6)
      if (oracleE6 > 0) oraclePriceUsd = Number((oracleE6 / 1e6).toFixed(6))
      if (markE6 > 0) markPriceUsd = Number((markE6 / 1e6).toFixed(6))
      if (oracleE6 > 0 && markE6 > 0) {
        markDeviationBps = Math.round((Math.abs(markE6 - oracleE6) * 10_000) / oracleE6)
      }
      const lastOracleTs = Number(vm.lastOracleTs)
      if (lastOracleTs > 0) oracleAgeSecs = Math.max(0, Math.floor(Date.now() / 1000) - lastOracleTs)
      oracleConfBps = vm.oracleConfBps
      fundingBpsPerDay = Number(vm.fundingRateBpsPerDay)
    }
  }

  const maxOracleStalenessSecs = vault.maxOracleStalenessSecs || 600
  const maxOracleConfBps = vault.maxOracleConfBps || 500
  const maxMarkDeviationBps = vault.maxMarkDeviationBps || 500
  const oracleFresh = oracleAgeSecs !== null && oracleAgeSecs <= maxOracleStalenessSecs
  const confWithinBand = oracleConfBps === null || oracleConfBps <= maxOracleConfBps
  const markWithinBand = markDeviationBps === null || markDeviationBps <= maxMarkDeviationBps
  const quoteBandSafe = oracleFresh && confWithinBand && markWithinBand

  let preflightMessage: string | null = null
  if (vault.depositsPaused) {
    preflightMessage = 'Vault deposits are currently paused on-chain'
  } else if (!oracleFresh) {
    preflightMessage = 'Oracle refreshing - retry in 5s'
  } else if (!confWithinBand) {
    preflightMessage = `Oracle confidence wide (${oracleConfBps}bp > ${maxOracleConfBps}bp) - retry shortly`
  } else if (!markWithinBand) {
    preflightMessage = `Mark deviates from oracle (${markDeviationBps}bp > ${maxMarkDeviationBps}bp) - retry shortly`
  }
  const preflightReady = preflightMessage === null

  // Live on-chain ShortPool NAV & leverage
  const shortRawB64 = multiRes?.value?.[2]?.data?.[0]
  const pool = usesShortPool && shortRawB64 ? decodeMainnetShortPool(vault.shortPool, base64ToBytes(shortRawB64)) : null
  const binRawB64 = multiRes?.value?.[3]?.data?.[0]
  const hedge = vault.activeHedgeMarket && !vault.activeHedgeMarket.equals(EMPTY_ADDRESS) && binRawB64
    ? decodeMainnetBinaryMarket(vault.activeHedgeMarket, base64ToBytes(binRawB64))
    : null

  const kernelGuardAcc = multiRes?.value?.[4]
  const kernelProgAcc = multiRes?.value?.[5]
  const blenderProgDataAcc = multiRes?.value?.[6]
  const blenderProgDataBytes = blenderProgDataAcc?.data?.[0] ? base64ToBytes(blenderProgDataAcc.data[0]) : null
  const programRetired = !(
    blenderProgDataAcc &&
    blenderProgDataAcc.owner === 'BPFLoaderUpgradeab1e11111111111111111111111' &&
    blenderProgDataBytes &&
    blenderProgDataBytes.length >= 45 &&
    new DataView(blenderProgDataBytes.buffer, blenderProgDataBytes.byteOffset).getUint32(0, true) === 3
  )
  const kernelProgramLive = Boolean(kernelProgAcc?.executable && kernelProgAcc.owner === 'BPFLoaderUpgradeab1e11111111111111111111111')
  const guardBytes = kernelGuardAcc?.data?.[0] ? base64ToBytes(kernelGuardAcc.data[0]) : null
  const kernelGuardInitialized = kernelGuardAcc?.owner === BLENDER_KERNEL_PROGRAM_ID && guardBytes?.length === 128 &&
    new DataView(guardBytes.buffer, guardBytes.byteOffset).getUint32(0, true) === 0x424c4e44

  const walletUsdcRaw = walletPk ? readSplTokenBalance(multiRes?.value?.[7]?.data?.[0]) : 0n
  const walletShareRaw = walletPk ? readSplTokenBalance(multiRes?.value?.[8]?.data?.[0]) : 0n
  const walletShortRaw = walletPk ? readSplTokenBalance(multiRes?.value?.[9]?.data?.[0]) : 0n

  const effectivePreflightMessage = programRetired
    ? 'Vaults program closed on-chain (read-only archive)'
    : preflightMessage

  return {
    ok: true,
    kvWrites: 0,
    cluster: 'mainnet-beta' as const,
    programId: BLENDER_VAULTS_PROGRAM_ID,
    programRetired,
    predictPmAmmProgramId: PREDICT_PM_AMM_PROGRAM_ID,
    kernelProgramId: BLENDER_KERNEL_PROGRAM_ID,
    kernelGuardPda: kernelGuardPda.toBase58(),
    kernelProgramLive,
    kernelGuardInitialized,
    vault: vault.address.toBase58(),
    shareMint: vault.shareMint.toBase58(),
    quoteMint: vault.quoteMint.toBase58(),
    baseMint: vault.baseMint.toBase58(),
    shortPool: vault.shortPool.toBase58(),
    usesShortPool,
    quoteSymbol: vault.quoteMint.toBase58() === ADDR.USDC_MINT ? 'USDC' : vault.quoteMint.toBase58(),
    shareSymbol: 'bVAULT',
    quoteDecimals: vault.quoteDecimals,
    shareDecimals: vault.shareDecimals,
    totalSharesRaw: vault.totalShares.toString(),
    totalShares: Number(vault.totalShares) / shareScale,
    totalAssetsUsdc: Number(totalAssetsRaw) / quoteScale,
    freeCashUsdc: Number(freeCashUsdc.toFixed(6)),
    freeCashRatioBps,
    reserveBufferBps: vault.reserveBufferBps ?? null,
    sharePriceUsdc,
    withdrawFeeBps: vault.withdrawFeeBps,
    depositsPaused: vault.depositsPaused,
    netDeltaBps: vault.cumulativeRebalances && vault.cumulativeRebalances > 0n ? vault.lastNetDeltaBps ?? null : null,
    cumulativeRebalances: Number(vault.cumulativeRebalances ?? 0n),
    targetLeverageX: vault.targetLeverageBps == null ? null : vault.targetLeverageBps / 10_000,
    oraclePriceUsd,
    markPriceUsd,
    oracleAgeSecs,
    oracleConfBps,
    markDeviationBps,
    maxOracleStalenessSecs,
    maxOracleConfBps,
    maxMarkDeviationBps,
    oracleFresh,
    quoteBandSafe,
    preflightReady: !programRetired && preflightReady,
    preflightMessage: effectivePreflightMessage,
    fundingBpsPerDay,
    shortPoolNavUsdc: pool ? Number(pool.lastNavQuote) / 10 ** pool.quoteDecimals : null,
    shortPoolLeverageX: pool ? pool.targetLeverageBps / 10_000 : null,
    binaryMarket: hedge?.address.toBase58() ?? null,
    binaryUnitUsdc: hedge ? Number(hedge.unitCollateral) / 10 ** hedge.collateralDecimals : null,
    binaryCirculation: hedge ? Number(hedge.circulation) : null,
    binarySettled: hedge?.settled ?? null,
    ...(walletPk
      ? {
          wallet: walletPk.toBase58(),
          walletUsdcBalance: Number(walletUsdcRaw) / quoteScale,
          walletUsdcRaw: walletUsdcRaw.toString(),
          walletShareBalance: Number(walletShareRaw) / shareScale,
          walletShareRaw: walletShareRaw.toString(),
          walletShareAta: walletShareAta?.toBase58(),
          walletShortBalance: Number(walletShortRaw) / shareScale,
        }
      : {}),
  }
}

export async function handlePrepareBlenderTx(
  env: WorkerEnv,
  body: {
    payer?: string
    action?: string
    amount?: number
    sharesRaw?: string
    slippageBps?: number
    vault?: string
  },
) {
  const payerStr = String(body.payer || '').trim()
  if (!payerStr || payerStr.length < 32) throw new Error('Missing or invalid payer pubkey')
  const action = String(body.action || 'deposit').toLowerCase()
  if (action !== 'deposit' && action !== 'withdraw') {
    throw new Error('action must be deposit or withdraw')
  }
  const slippageBps = Math.max(0, Math.min(2_000, Math.round(Number(body.slippageBps ?? 100))))

  const payer = new PublicKey(payerStr)
  const [vault, bhRes] = await Promise.all([
    readBlenderVault(env, body.vault),
    rpcCall<{ value: { blockhash: string } }>(env, 'getLatestBlockhash', [{ commitment: 'confirmed' }]),
  ])

  const quoteScale = 10 ** vault.quoteDecimals
  const shareScale = 10 ** vault.shareDecimals
  const payerQuoteAta = deriveAta(payer, vault.quoteMint, vault.quoteTokenProgram)
  const payerShareAta = deriveAta(payer, vault.shareMint, vault.shareTokenProgram)

  const quoteVaultAcc = await rpcCall<{ value: { data?: [string, string] } | null }>(env, 'getAccountInfo', [
    vault.quoteVault.toBase58(),
    { encoding: 'base64', commitment: 'confirmed' },
  ])
  const quoteVaultRaw = readSplTokenBalance(quoteVaultAcc?.value?.data?.[0])
  const totalAssetsRaw = vault.lastNavQuote > quoteVaultRaw ? vault.lastNavQuote : quoteVaultRaw

  const tx = new Transaction({
    feePayer: payer,
    recentBlockhash: bhRes.value.blockhash,
  })

  let estimatedOut = 0
  let minOutRaw = 0n
  let inputRaw = 0n

  if (action === 'deposit') {
    if (vault.depositsPaused) throw new Error('BlenderVault deposits are currently paused on-chain')
    const amountUsdc = Number(body.amount)
    if (!Number.isFinite(amountUsdc) || amountUsdc < 0.01 || amountUsdc > 1_000_000) {
      throw new Error('Deposit amount must be between 0.01 and 1,000,000 USDC')
    }
    inputRaw = BigInt(Math.round(amountUsdc * quoteScale))
    const expectedShares = previewDeposit(inputRaw, totalAssetsRaw, vault.totalShares)
    minOutRaw = (expectedShares * BigInt(10_000 - slippageBps)) / 10_000n
    estimatedOut = Number(expectedShares) / shareScale

    tx.add(
      ixCreateAtaIdempotent(payer, payerShareAta, payer, vault.shareMint, vault.shareTokenProgram),
      buildBlenderDepositIx({
        depositor: payer,
        vault,
        depositorQuoteAccount: payerQuoteAta,
        depositorShareAccount: payerShareAta,
        quoteIn: inputRaw,
        minSharesOut: minOutRaw,
      }),
    )
  } else {
    if (body.sharesRaw && /^\d+$/.test(body.sharesRaw.trim())) {
      inputRaw = BigInt(body.sharesRaw.trim())
    } else {
      const amountShares = Number(body.amount)
      if (!Number.isFinite(amountShares) || amountShares <= 0 || amountShares > 1_000_000_000) {
        throw new Error('Withdraw shares amount must be > 0')
      }
      inputRaw = BigInt(Math.round(amountShares * shareScale))
    }
    if (inputRaw <= 0n) throw new Error('Withdraw shares amount must be > 0')
    const grossQuoteOut = previewRedeem(inputRaw, totalAssetsRaw, vault.totalShares)
    const netAfterFee = (grossQuoteOut * BigInt(10_000 - vault.withdrawFeeBps)) / 10_000n
    minOutRaw = (netAfterFee * BigInt(10_000 - slippageBps)) / 10_000n
    estimatedOut = Number(netAfterFee) / quoteScale

    tx.add(
      ixCreateAtaIdempotent(payer, payerQuoteAta, payer, vault.quoteMint, vault.quoteTokenProgram),
      buildBlenderWithdrawIx({
        withdrawer: payer,
        vault,
        withdrawerQuoteAccount: payerQuoteAta,
        withdrawerShareAccount: payerShareAta,
        sharesIn: inputRaw,
        minQuoteOut: minOutRaw,
      }),
    )
  }

  const unsignedBytes = tx.serialize({ requireAllSignatures: false, verifySignatures: false })
  const unsignedTxBase64 = bytesToBase64(unsignedBytes)

  const sim = await rpcCall<{ value: { err: unknown; unitsConsumed?: number; logs?: string[] } }>(
    env,
    'simulateTransaction',
    [unsignedTxBase64, { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' }],
  )

  if (!sim?.value || !('err' in sim.value)) throw new Error('Mainnet did not return a simulation result')
  const simErr = sim.value.err
  const simLogs = sim?.value?.logs ?? []
  const errorMessage = decodeBlenderSimulationError(simErr, simLogs, action)

  return {
    ok: true,
    kvWrites: 0,
    cluster: 'mainnet-beta' as const,
    action,
    programId: BLENDER_VAULTS_PROGRAM_ID,
    vault: vault.address.toBase58(),
    shareMint: vault.shareMint.toBase58(),
    quoteMint: vault.quoteMint.toBase58(),
    usesShortPool: !vault.shortPool.equals(EMPTY_ADDRESS),
    inputRaw: inputRaw.toString(),
    estimatedOut,
    minOutRaw: minOutRaw.toString(),
    unsignedTxBase64,
    simulation: {
      ok: simErr === null,
      err: simErr,
      errorMessage,
      unitsConsumed: Number(sim?.value?.unitsConsumed ?? 0),
      logs: simLogs,
    },
  }
}

// ---------------------------------------------------------------------------
// Permissionless Mainnet Directory: GET /api/blender/discover (30s cache, 0 KV)
// ---------------------------------------------------------------------------

export interface DiscoveredBlenderVault {
  rawAccountData: string
  address: string
  vaultId: string
  totalAssetsRaw: string
  freeCashRaw: string
  authority: string
  quoteMint: string
  baseMint: string
  shareMint: string
  quoteVault: string
  shortPool: string
  usesShortPool: boolean
  venueMarket: string
  totalSharesRaw: string
  totalShares: number
  tvlQuote: number
  freeCashQuote: number
  freeCashRatioBps: number | null
  sharePriceQuote: number | null
  targetLeverageX: number | null
  withdrawFeeBps: number
  netDeltaBps: number | null
  cumulativeRebalances: number
  depositsPaused: boolean
  strategyKind: number
  quoteDecimals: number
  shareDecimals: number
  deepLink: string
  blinkUrl: string
}

export interface DiscoveredBlenderShortPool {
  rawAccountData: string
  address: string
  kind: 'short' | 'long'
  poolId: string
  authority: string
  quoteMint: string
  baseMint: string
  shareMint: string
  venueMarket: string
  totalSharesRaw: string
  totalShares: number
  navQuote: number
  targetLeverageX: number
  cumulativeRebalances: number
  depositsPaused: boolean
  quoteDecimals: number
  shareDecimals: number
  deepLink: string
  blinkUrl: string
}

export interface DiscoveredBlenderVenueMarket {
  rawAccountData: string
  address: string
  authority: string
  baseMint: string
  quoteMint: string
  oraclePriceUsd: number | null
  markPriceUsd: number | null
  oracleAgeSecs: number | null
  oracleConfBps: number
  fundingBpsPerDay: number
  ammFeeBps: number
  ammKind: number
  longOiBase: string
  shortOiBase: string
  baseDecimals: number
  quoteDecimals: number
  deepLink: string
}

export interface DiscoveredBlenderVenueBank {
  rawAccountData: string
  address: string
  creator: string
  mint: string
  vault: string
  tokenProgram: string
  totalDepositsRaw: string
  totalDeposits: number
  totalBorrowsRaw: string
  totalBorrows: number
  utilizationBps: number
  baseRateBps: number
  slopeRateBps: number
  maxUtilizationBps: number
  collateralWeightBps: number
  decimals: number
  deepLink: string
}

export interface DiscoveredBlenderBinaryMarket {
  rawAccountData: string
  address: string
  marketId: string
  creator: string
  collateralMint: string
  passMint: string
  failMint: string
  unitCollateral: number
  circulation: number
  ammPassReserve: string
  ammFailReserve: string
  ammFeeBps: number
  totalVolumeQuote: number
  totalFeesQuote: number
  predicateKind: number
  decision: number
  settled: boolean
  expiryTs: number
  collateralDecimals: number
  deepLink: string
  blinkUrl: string
}

export interface BlenderDiscoverResponse {
  ok: true
  kvWrites: 0
  cluster: 'mainnet-beta'
  cached: boolean
  fetchedAt: string
  programs: {
    blenderVaults: string
    blenderVenue: string
    blenderBinary: string
    blenderKernel: string
    predictPmAmm: string
  }
  /** True when at least one program could not be read. */
  degraded?: boolean
  /** Null means the program could not be read. Zero means it was read and is empty. */
  counts: {
    vaults: number | null
    shortPools: number | null
    longPools: number | null
    venueMarkets: number | null
    venueBanks: number | null
    binaryMarkets: number | null
    total: number | null
  }
  vaults: DiscoveredBlenderVault[]
  shortPools: DiscoveredBlenderShortPool[]
  venueMarkets: DiscoveredBlenderVenueMarket[]
  venueBanks: DiscoveredBlenderVenueBank[]
  binaryMarkets: DiscoveredBlenderBinaryMarket[]
}

const DISCOVER_CACHE_TTL_MS = 30_000
const DISCOVER_CACHE_PATH = '/__internal_cache/blender_discover_v3'
let discoverMemCache: { at: number; origin: string; data: BlenderDiscoverResponse } | null = null

export function resetBlenderDiscoverCacheForTest(): void {
  discoverMemCache = null
}

type GpaRow = { pubkey: string; account?: { data?: [string, string] } }

async function fetchProgramAccounts(env: WorkerEnv, programId: string): Promise<GpaRow[]> {
  const rows = await rpcCall<GpaRow[]>(env, 'getProgramAccounts', [
    programId, { encoding: 'base64', commitment: 'confirmed' },
  ])
  if (!Array.isArray(rows)) throw new Error('Mainnet program accounts unavailable')
  return rows
}

export function classifyPoolKind(pool: DecodedMainnetShortPool, vaultsProg: PublicKey): 'short' | 'long' {
  const enc = new TextEncoder()
  const [longPda] = PublicKey.findProgramAddressSync(
    [enc.encode('long_pool'), pool.quoteMint.toBytes(), pool.baseMint.toBytes(), u64LeBytes(pool.poolId)],
    vaultsProg,
  )
  if (longPda.equals(pool.address)) return 'long'
  const [shortPda] = PublicKey.findProgramAddressSync(
    [enc.encode('short_pool'), pool.quoteMint.toBytes(), pool.baseMint.toBytes(), u64LeBytes(pool.poolId)], vaultsProg,
  )
  if (shortPda.equals(pool.address)) return 'short'
  throw new Error('Unrecognized receipt pool address')
}

export async function handleDiscoverBlender(env: WorkerEnv, fresh = false): Promise<BlenderDiscoverResponse> {
  const origin = env.PUBLIC_ORIGIN ? env.PUBLIC_ORIGIN.replace(/\/$/, '') : 'https://torosol.fun'
  const cacheUrl = origin + DISCOVER_CACHE_PATH
  const nowMs = Date.now()
  if (!fresh && discoverMemCache?.origin === origin && nowMs - discoverMemCache.at < DISCOVER_CACHE_TTL_MS) {
    return { ...discoverMemCache.data, cached: true }
  }
  const edgeCached = fresh ? null : await matchEdgeCache<{ at: number; data: BlenderDiscoverResponse }>(cacheUrl)
  if (edgeCached?.data && nowMs - edgeCached.at < DISCOVER_CACHE_TTL_MS) {
    discoverMemCache = { ...edgeCached, origin }
    return { ...edgeCached.data, cached: true }
  }

  const vaultsProg = new PublicKey(BLENDER_VAULTS_PROGRAM_ID)

  let gpaFailedCount = 0
  const safeFetchProgramAccounts = async (programId: string): Promise<{ rows: GpaRow[]; failed: boolean }> => {
    try {
      return { rows: await fetchProgramAccounts(env, programId), failed: false }
    } catch {
      gpaFailedCount += 1
      return { rows: [], failed: true }
    }
  }

  // Run sequentially to avoid concurrent getProgramAccounts burst 429s on rate-limited mainnet RPCs
  const vaultGpa = await safeFetchProgramAccounts(BLENDER_VAULTS_PROGRAM_ID)
  const venueGpa = await safeFetchProgramAccounts(BLENDER_VENUE_PROGRAM_ID)
  const binaryGpa = await safeFetchProgramAccounts(BLENDER_BINARY_PROGRAM_ID)
  let vaultProgRows = vaultGpa.rows
  let venueProgRows = venueGpa.rows
  let binaryProgRows = binaryGpa.rows

  // If all 3 GPA calls failed transiently and we have a last-known-good snapshot, serve it instead of flashing empty
  if (gpaFailedCount === 3) {
    if (discoverMemCache?.origin === origin && discoverMemCache.data) {
      return { ...discoverMemCache.data, cached: true }
    }
    if (edgeCached?.data) {
      return { ...edgeCached.data, cached: true }
    }
  }

  // On partial GPA rate-limiting (1-2 of 3 programs failed), backfill canonical Wave 3 genesis PDAs via getMultipleAccounts
  if (gpaFailedCount > 0 && gpaFailedCount < 3) {
    const backfillSpecs: Array<{ pubkey: string; owner: string; bucket: 'vault' | 'venue' | 'binary' }> = []
    if (vaultGpa.failed) {
      backfillSpecs.push(
        { pubkey: BLENDER_MAINNET_ACCOUNTS.vault, owner: BLENDER_VAULTS_PROGRAM_ID, bucket: 'vault' },
        { pubkey: BLENDER_MAINNET_ACCOUNTS.shortPool, owner: BLENDER_VAULTS_PROGRAM_ID, bucket: 'vault' },
      )
    }
    if (venueGpa.failed) {
      backfillSpecs.push(
        { pubkey: BLENDER_MAINNET_ACCOUNTS.venueMarket, owner: BLENDER_VENUE_PROGRAM_ID, bucket: 'venue' },
        { pubkey: BLENDER_MAINNET_ACCOUNTS.venueBank, owner: BLENDER_VENUE_PROGRAM_ID, bucket: 'venue' },
      )
    }
    if (binaryGpa.failed) {
      backfillSpecs.push(
        { pubkey: BLENDER_MAINNET_ACCOUNTS.binaryMarket, owner: BLENDER_BINARY_PROGRAM_ID, bucket: 'binary' },
      )
    }
    if (backfillSpecs.length > 0) {
      try {
        const bf = await rpcCall<{ value: Array<{ data?: [string, string]; owner?: string } | null> }>(
          env,
          'getMultipleAccounts',
          [backfillSpecs.map((s) => s.pubkey), { encoding: 'base64', commitment: 'confirmed' }],
        )
        const vals = bf?.value ?? []
        for (let i = 0; i < backfillSpecs.length; i += 1) {
          const spec = backfillSpecs[i]!
          const acc = vals[i]
          if (!acc?.data?.[0] || acc.owner !== spec.owner) continue
          const row: GpaRow = { pubkey: spec.pubkey, account: { data: acc.data } }
          if (spec.bucket === 'vault') vaultProgRows = [...vaultProgRows, row]
          else if (spec.bucket === 'venue') venueProgRows = [...venueProgRows, row]
          else binaryProgRows = [...binaryProgRows, row]
        }
      } catch {}
    }
  }

  const decodedVaults: { state: DecodedMainnetBlenderVault; rawAccountData: string }[] = []
  const shortPools: DiscoveredBlenderShortPool[] = []

  for (const row of vaultProgRows) {
    const b64 = row?.account?.data?.[0]
    if (!b64 || !row.pubkey) continue
    const bytes = base64ToBytes(b64)
    if (
      bytes.length === ANCHOR_DISC_SIZE + BLENDER_VAULT_PAYLOAD_SIZE &&
      matchesDisc(bytes, BLENDER_ACCOUNT_DISC.BlenderVault)
    ) {
      decodedVaults.push({ state: decodeMainnetBlenderVault(new PublicKey(row.pubkey), bytes), rawAccountData: b64 })
    } else if (
      bytes.length === ANCHOR_DISC_SIZE + SHORT_POOL_PAYLOAD_SIZE &&
      matchesDisc(bytes, BLENDER_ACCOUNT_DISC.LeveragedShortPool)
    ) {
      const sp = decodeMainnetShortPool(new PublicKey(row.pubkey), bytes)
      const kind = classifyPoolKind(sp, vaultsProg)
      const qScale = 10 ** sp.quoteDecimals
      const sScale = 10 ** sp.shareDecimals
      const addr = sp.address.toBase58()
      shortPools.push({
        rawAccountData: b64,
        address: addr,
        kind,
        poolId: sp.poolId.toString(),
        authority: sp.authority.toBase58(),
        quoteMint: sp.quoteMint.toBase58(),
        baseMint: sp.baseMint.toBase58(),
        shareMint: sp.shortShareMint.toBase58(),
        venueMarket: sp.venueMarket.toBase58(),
        totalSharesRaw: sp.totalShares.toString(),
        totalShares: Number(sp.totalShares) / sScale,
        navQuote: Number(sp.lastNavQuote) / qScale,
        targetLeverageX: sp.targetLeverageBps / 10_000,
        cumulativeRebalances: Number(sp.cumulativeRebalances),
        depositsPaused: sp.depositsPaused,
        quoteDecimals: sp.quoteDecimals,
        shareDecimals: sp.shareDecimals,
        deepLink: `${origin}/blender/?tab=terminal&pool=${addr}`,
        blinkUrl: `${origin}/api/actions/${kind}?pool=${addr}`,
      })
    }
  }

  const quoteVaultBalances: bigint[] = []
  for (let start = 0; start < decodedVaults.length; start += 100) {
    const keys = decodedVaults.slice(start, start + 100).map(({ state }) => state.quoteVault.toBase58())
    const { value } = await rpcCall<{ value: Array<{ data: [string, string] } | null> }>(env, 'getMultipleAccounts', [
      keys, { encoding: 'base64', commitment: 'confirmed' },
    ])
    if (value?.length !== keys.length) throw new Error('Mainnet returned an incomplete vault balance batch')
    for (const [index, account] of value.entries()) {
      quoteVaultBalances.push(readVaultCash(decodedVaults[start + index]!.state, account))
    }
  }

  const vaults: DiscoveredBlenderVault[] = decodedVaults.map(({ state: v, rawAccountData }, index) => {
    const addr = v.address.toBase58()
    const qScale = 10 ** v.quoteDecimals
    const sScale = 10 ** v.shareDecimals
    const freeCashRaw = quoteVaultBalances[index]!
    const totalAssetsRaw = v.lastNavQuote > freeCashRaw ? v.lastNavQuote : freeCashRaw
    const freeCashRatioBps =
      totalAssetsRaw > 0n ? Math.min(10_000, Math.round((Number(freeCashRaw) * 10_000) / Number(totalAssetsRaw))) : null
    return {
      address: addr,
      vaultId: v.vaultId.toString(),
      rawAccountData,
      totalAssetsRaw: totalAssetsRaw.toString(),
      freeCashRaw: freeCashRaw.toString(),
      authority: (v.authority ?? EMPTY_ADDRESS).toBase58(),
      quoteMint: v.quoteMint.toBase58(),
      baseMint: v.baseMint.toBase58(),
      shareMint: v.shareMint.toBase58(),
      quoteVault: v.quoteVault.toBase58(),
      shortPool: v.shortPool.toBase58(),
      usesShortPool: !v.shortPool.equals(EMPTY_ADDRESS),
      venueMarket: v.venueMarket.toBase58(),
      totalSharesRaw: v.totalShares.toString(),
      totalShares: Number(v.totalShares) / sScale,
      tvlQuote: Number((Number(totalAssetsRaw) / qScale).toFixed(6)),
      freeCashQuote: Number((Number(freeCashRaw) / qScale).toFixed(6)),
      freeCashRatioBps,
      sharePriceQuote: vaultShareNav(totalAssetsRaw, v.totalShares, qScale, sScale),
      targetLeverageX: v.targetLeverageBps == null ? null : v.targetLeverageBps / 10_000,
      withdrawFeeBps: v.withdrawFeeBps,
      netDeltaBps: v.cumulativeRebalances && v.cumulativeRebalances > 0n ? v.lastNetDeltaBps ?? null : null,
      cumulativeRebalances: Number(v.cumulativeRebalances ?? 0n),
      depositsPaused: v.depositsPaused,
      strategyKind: v.strategyKind ?? 0,
      quoteDecimals: v.quoteDecimals,
      shareDecimals: v.shareDecimals,
      deepLink: `${origin}/blender/?tab=terminal&instrument=vault&address=${addr}`,
      blinkUrl: `${origin}/api/actions/deposit?vault=${addr}`,
    }
  })

  const venueMarkets: DiscoveredBlenderVenueMarket[] = []
  const venueBanks: DiscoveredBlenderVenueBank[] = []
  const nowSec = Math.floor(nowMs / 1000)

  for (const row of venueProgRows) {
    const b64 = row?.account?.data?.[0]
    if (!b64 || !row.pubkey) continue
    const bytes = base64ToBytes(b64)
    if (
      bytes.length === ANCHOR_DISC_SIZE + VENUE_MARKET_PAYLOAD_SIZE &&
      matchesDisc(bytes, BLENDER_ACCOUNT_DISC.VenueMarket)
    ) {
      const vm = decodeMainnetVenueMarket(new PublicKey(row.pubkey), bytes)
      const addr = vm.address.toBase58()
      const oE6 = Number(vm.oraclePriceE6)
      const mE6 = Number(vm.markPriceE6)
      const lastTs = Number(vm.lastOracleTs)
      venueMarkets.push({
        rawAccountData: b64,
        address: addr,
        authority: vm.authority.toBase58(),
        baseMint: vm.baseMint.toBase58(),
        quoteMint: vm.quoteMint.toBase58(),
        oraclePriceUsd: oE6 > 0 ? Number((oE6 / 1e6).toFixed(6)) : null,
        markPriceUsd: mE6 > 0 ? Number((mE6 / 1e6).toFixed(6)) : null,
        oracleAgeSecs: lastTs > 0 ? Math.max(0, nowSec - lastTs) : null,
        oracleConfBps: vm.oracleConfBps,
        fundingBpsPerDay: Number(vm.fundingRateBpsPerDay),
        ammFeeBps: vm.ammFeeBps,
        ammKind: vm.ammKind,
        longOiBase: vm.longOiBase.toString(),
        shortOiBase: vm.shortOiBase.toString(),
        baseDecimals: vm.baseDecimals,
        quoteDecimals: vm.quoteDecimals,
        deepLink: `${origin}/blender/?tab=terminal&instrument=venue&address=${addr}`,
      })
    } else if (
      bytes.length === ANCHOR_DISC_SIZE + VENUE_BANK_PAYLOAD_SIZE &&
      matchesDisc(bytes, BLENDER_ACCOUNT_DISC.VenueBank)
    ) {
      const vb = decodeMainnetVenueBank(new PublicKey(row.pubkey), bytes)
      const addr = vb.address.toBase58()
      const scale = 10 ** vb.decimals
      const utilBps =
        vb.totalDeposits > 0n
          ? Math.min(10_000, Math.round((Number(vb.totalBorrows) * 10_000) / Number(vb.totalDeposits)))
          : 0
      venueBanks.push({
        rawAccountData: b64,
        address: addr,
        creator: vb.creator.toBase58(),
        mint: vb.mint.toBase58(),
        vault: vb.vault.toBase58(),
        tokenProgram: vb.tokenProgram.toBase58(),
        totalDepositsRaw: vb.totalDeposits.toString(),
        totalDeposits: Number(vb.totalDeposits) / scale,
        totalBorrowsRaw: vb.totalBorrows.toString(),
        totalBorrows: Number(vb.totalBorrows) / scale,
        utilizationBps: utilBps,
        baseRateBps: vb.baseRateBps,
        slopeRateBps: vb.slopeRateBps,
        maxUtilizationBps: vb.maxUtilizationBps,
        collateralWeightBps: vb.collateralWeightBps,
        decimals: vb.decimals,
        deepLink: `${origin}/blender/?tab=terminal&instrument=bank&address=${addr}`,
      })
    }
  }

  const binaryMarkets: DiscoveredBlenderBinaryMarket[] = []
  for (const row of binaryProgRows) {
    const b64 = row?.account?.data?.[0]
    if (!b64 || !row.pubkey) continue
    const bytes = base64ToBytes(b64)
    if (
      bytes.length === ANCHOR_DISC_SIZE + BINARY_MARKET_PAYLOAD_SIZE &&
      matchesDisc(bytes, BLENDER_ACCOUNT_DISC.BinaryMarket)
    ) {
      const bm = decodeMainnetBinaryMarket(new PublicKey(row.pubkey), bytes)
      const addr = bm.address.toBase58()
      const scale = 10 ** bm.collateralDecimals
      binaryMarkets.push({
        rawAccountData: b64,
        address: addr,
        marketId: bm.marketId.toString(),
        creator: bm.creator.toBase58(),
        collateralMint: bm.collateralMint.toBase58(),
        passMint: bm.passMint.toBase58(),
        failMint: bm.failMint.toBase58(),
        unitCollateral: Number(bm.unitCollateral) / scale,
        circulation: Number(bm.circulation),
        ammPassReserve: bm.ammPassReserve.toString(),
        ammFailReserve: bm.ammFailReserve.toString(),
        ammFeeBps: bm.ammFeeBps,
        totalVolumeQuote: Number(bm.totalVolumeQuote) / scale,
        totalFeesQuote: Number(bm.totalFeesQuote) / scale,
        predicateKind: bm.predicateKind,
        decision: bm.decision,
        settled: bm.settled,
        expiryTs: Number(bm.expiryTs),
        collateralDecimals: bm.collateralDecimals,
        deepLink: `${origin}/blender/?tab=terminal&instrument=binary&address=${addr}`,
        blinkUrl: `${origin}/api/actions/hedge?market=${addr}`,
      })
    }
  }

  // Deterministic ordering: highest TVL / activity first, then address tiebreaker
  vaults.sort((a, b) => b.tvlQuote - a.tvlQuote || a.address.localeCompare(b.address))
  shortPools.sort((a, b) => b.navQuote - a.navQuote || a.address.localeCompare(b.address))
  venueMarkets.sort((a, b) => (b.oraclePriceUsd ?? 0) - (a.oraclePriceUsd ?? 0) || a.address.localeCompare(b.address))
  venueBanks.sort((a, b) => b.totalDeposits - a.totalDeposits || a.address.localeCompare(b.address))
  binaryMarkets.sort((a, b) => b.circulation - a.circulation || a.address.localeCompare(b.address))

  const shortCount = shortPools.filter((p) => p.kind === 'short').length
  const longCount = shortPools.filter((p) => p.kind === 'long').length

  const payload: BlenderDiscoverResponse = {
    ok: true,
    kvWrites: 0,
    cluster: 'mainnet-beta',
    cached: false,
    fetchedAt: new Date(nowMs).toISOString(),
    programs: {
      blenderVaults: BLENDER_VAULTS_PROGRAM_ID,
      blenderVenue: BLENDER_VENUE_PROGRAM_ID,
      blenderBinary: BLENDER_BINARY_PROGRAM_ID,
      blenderKernel: BLENDER_KERNEL_PROGRAM_ID,
      predictPmAmm: PREDICT_PM_AMM_PROGRAM_ID,
    },
    counts: {
      vaults: vaultGpa.failed ? null : vaults.length,
      shortPools: vaultGpa.failed ? null : shortCount,
      longPools: vaultGpa.failed ? null : longCount,
      venueMarkets: venueGpa.failed ? null : venueMarkets.length,
      venueBanks: venueGpa.failed ? null : venueBanks.length,
      binaryMarkets: binaryGpa.failed ? null : binaryMarkets.length,
      total:
        gpaFailedCount > 0
          ? null
          : vaults.length + shortPools.length + venueMarkets.length + venueBanks.length + binaryMarkets.length,
    },
    vaults,
    shortPools,
    venueMarkets,
    venueBanks,
    binaryMarkets,
  }

  if (gpaFailedCount === 0) {
    discoverMemCache = { origin, at: nowMs, data: payload }
    await putEdgeCache(cacheUrl, { at: nowMs, data: payload }, 30, 60)
    return payload
  }
  return { ...payload, degraded: true }
}

export const onRequestGetVault: PagesFunction<WorkerEnv> = async ({ request, env }) => {
  try {
    const url = new URL(request.url)
    const wallet = url.searchParams.get('wallet')
    const vault = url.searchParams.get('vault')
    const data = await handleGetBlenderVault(env, wallet, vault)
    return jsonResponse(data, 200, { 'Cache-Control': 'no-store' })
  } catch (e: any) {
    return jsonResponse({ ok: false, error: e?.message || 'Failed to load mainnet BlenderVault' }, 400)
  }
}

export const onRequestGetDiscover: PagesFunction<WorkerEnv> = async ({ request, env }) => {
  try {
    const fresh = new URL(request.url).searchParams.get('fresh') === '1'
    const data = await handleDiscoverBlender(env, fresh)
    const isDegraded = Boolean(data.degraded)
    return jsonResponse(data, 200, {
      'Cache-Control': isDegraded || fresh ? 'no-store' : 'public, max-age=30, s-maxage=30, stale-while-revalidate=60',
    })
  } catch {
    if (discoverMemCache?.data) {
      return jsonResponse({ ...discoverMemCache.data, cached: true }, 200, {
        'Cache-Control': 'public, max-age=15',
      })
    }
    return jsonResponse(
      {
        ok: true,
        kvWrites: 0,
        cluster: 'mainnet-beta',
        cached: false,
        degraded: true,
        programsRetired: false,
        fetchedAt: new Date().toISOString(),
        programs: {
          blenderVaults: BLENDER_VAULTS_PROGRAM_ID,
          blenderVenue: BLENDER_VENUE_PROGRAM_ID,
          blenderBinary: BLENDER_BINARY_PROGRAM_ID,
          blenderKernel: BLENDER_KERNEL_PROGRAM_ID,
          predictPmAmm: PREDICT_PM_AMM_PROGRAM_ID,
        },
        counts: { vaults: null, shortPools: null, longPools: null, venueMarkets: null, venueBanks: null, binaryMarkets: null, total: null },
        vaults: [],
        shortPools: [],
        venueMarkets: [],
        venueBanks: [],
        binaryMarkets: [],
      },
      200,
      { 'Cache-Control': 'no-store' },
    )
  }
}

export const onRequestPostPrepareTx: PagesFunction<WorkerEnv> = async ({ request, env }) => {
  try {
    const body = (await request.json()) as {
      payer?: string
      action?: string
      amount?: number
      sharesRaw?: string
      slippageBps?: number
      vault?: string
    }
    const data = await handlePrepareBlenderTx(env, body)
    return jsonResponse(data, 200, { 'Cache-Control': 'no-store' })
  } catch (e: any) {
    return jsonResponse({ ok: false, error: e?.message || 'Failed to prepare BlenderVault tx' }, 400)
  }
}

export const onRequestOptions: PagesFunction = async () => jsonResponse({}, 204)
