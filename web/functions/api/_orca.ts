import {
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from './_sol'
import {
  ADDR,
  readI32LE,
  readU16LE,
  readU64LE,
  readU128LE,
  writeU64LE,
} from './_shared'

export const ORCA_PROGRAM_PK = new PublicKey(ADDR.ORCA_PROGRAM)
export const ORCA_NFT_UPDATE_AUTH_PK = new PublicKey('3axbTs2z5GBy6usVbNVoqEgZMng3vZvMnAoX29BFfwhr')
export const TOKEN_PROGRAM_PK = new PublicKey(ADDR.TOKEN_PROGRAM)
export const TOKEN_2022_PROGRAM_PK = new PublicKey(ADDR.TOKEN_2022_PROGRAM)
export const ATA_PROGRAM_PK = new PublicKey(ADDR.ATA_PROGRAM)
export const MEMO_PROGRAM_PK = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr')
export const WSOL_MINT_PK = new PublicKey(ADDR.WSOL_MINT)
export const USDC_MINT_PK = new PublicKey(ADDR.USDC_MINT)
export const TORO_MINT_PK = new PublicKey(ADDR.TORO_MINT)
export const STAKE_POOL_PK = new PublicKey(ADDR.STAKE_POOL)

export const TICK_ARRAY_SIZE = 88
export const MAX_TICK_INDEX = 443636
export const MIN_TICK_INDEX = -443636
export const FULL_RANGE_ONLY_THRESHOLD = 32768
export const Q64 = 1n << 64n

export const ORCA_DISC = {
  initializeDynamicTickArray: Uint8Array.from([41, 33, 165, 200, 120, 231, 142, 50]),
  openPositionWithTokenExtensions: Uint8Array.from([212, 47, 95, 92, 114, 102, 131, 250]),
  increaseLiquidityV2: Uint8Array.from([133, 29, 89, 223, 69, 238, 176, 10]),
  decreaseLiquidityV2: Uint8Array.from([58, 127, 188, 62, 79, 82, 196, 96]),
  updateFeesAndRewards: Uint8Array.from([154, 230, 250, 13, 236, 209, 75, 223]),
  collectFeesV2: Uint8Array.from([207, 117, 95, 191, 229, 180, 226, 15]),
  closePositionWithTokenExtensions: Uint8Array.from([1, 182, 135, 59, 155, 25, 99, 223]),
  closePosition: Uint8Array.from([123, 134, 81, 0, 49, 68, 98, 98]),
} as const

export function concatU8(...parts: Uint8Array[]): Uint8Array {
  const len = parts.reduce((s, p) => s + p.length, 0)
  const out = new Uint8Array(len)
  let off = 0
  for (const p of parts) {
    out.set(p, off)
    off += p.length
  }
  return out
}

function writeI32LE(v: number): Uint8Array {
  const b = new Uint8Array(4)
  new DataView(b.buffer).setInt32(0, v, true)
  return b
}

function writeU128LE(v: bigint): Uint8Array {
  const lo = writeU64LE(v & 0xffffffffffffffffn)
  const hi = writeU64LE(v >> 64n)
  return concatU8(lo, hi)
}

export function isSplashPool(ts: number): boolean {
  return ts >= FULL_RANGE_ONLY_THRESHOLD
}

export function getFullRangeTicks(ts: number): { tickLower: number; tickUpper: number } {
  const m = Math.floor(MAX_TICK_INDEX / ts) * ts
  return { tickLower: -m, tickUpper: m }
}

export function getStartTickIndex(tickIndex: number, tickSpacing: number): number {
  const span = TICK_ARRAY_SIZE * tickSpacing
  return Math.floor(tickIndex / span) * span
}

export function derivePositionPda(positionMint: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [new TextEncoder().encode('position'), positionMint.toBytes()],
    ORCA_PROGRAM_PK,
  )[0]
}

export function deriveTickArrayPda(whirlpool: PublicKey, startTickIndex: number): PublicKey {
  return PublicKey.findProgramAddressSync(
    [new TextEncoder().encode('tick_array'), whirlpool.toBytes(), new TextEncoder().encode(String(startTickIndex))],
    ORCA_PROGRAM_PK,
  )[0]
}

export function tickIndexToSqrtPriceX64(tickIndex: number): bigint {
  const clamped = Math.max(MIN_TICK_INDEX, Math.min(MAX_TICK_INDEX, tickIndex))
  const sqrtP = Math.pow(1.0001, clamped / 2)
  const hi = Math.floor(sqrtP * 4294967296)
  const lo = Math.round((sqrtP * 4294967296 - hi) * 4294967296)
  return (BigInt(hi) << 32n) + BigInt(lo)
}

export function sqrtPriceX64ToPrice(sqrtPriceX64: bigint, decA: number, decB: number): number {
  const s = Number(sqrtPriceX64) / Number(Q64)
  return s * s * Math.pow(10, decA - decB)
}

export function tickIndexToPrice(tick: number, decA: number, decB: number): number {
  return Math.pow(1.0001, tick) * Math.pow(10, decA - decB)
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
  if (liquidity <= 0n || sqrtA >= sqrtB) return { reqA: 0n, reqB: 0n }
  if (sqrtPrice <= sqrtA) {
    return { reqA: ceilDiv(liquidity * (sqrtB - sqrtA) * Q64, sqrtA * sqrtB), reqB: 0n }
  }
  if (sqrtPrice >= sqrtB) {
    return { reqA: 0n, reqB: ceilDiv(liquidity * (sqrtB - sqrtA), Q64) }
  }
  return {
    reqA: ceilDiv(liquidity * (sqrtB - sqrtPrice) * Q64, sqrtPrice * sqrtB),
    reqB: ceilDiv(liquidity * (sqrtPrice - sqrtA), Q64),
  }
}

export interface EdgeWhirlpool {
  whirlpoolsConfig: PublicKey
  tickSpacing: number
  feeRate: number
  protocolFeeRate: number
  liquidity: bigint
  sqrtPrice: bigint
  tickCurrentIndex: number
  tokenMintA: PublicKey
  tokenVaultA: PublicKey
  tokenMintB: PublicKey
  tokenVaultB: PublicKey
}

export function parseWhirlpoolEdge(d: Uint8Array): EdgeWhirlpool {
  return {
    whirlpoolsConfig: new PublicKey(d.subarray(8, 40)),
    tickSpacing: readU16LE(d, 41),
    feeRate: readU16LE(d, 45),
    protocolFeeRate: readU16LE(d, 47),
    liquidity: readU128LE(d, 49),
    sqrtPrice: readU128LE(d, 65),
    tickCurrentIndex: readI32LE(d, 81),
    tokenMintA: new PublicKey(d.subarray(101, 133)),
    tokenVaultA: new PublicKey(d.subarray(133, 165)),
    tokenMintB: new PublicKey(d.subarray(181, 213)),
    tokenVaultB: new PublicKey(d.subarray(213, 245)),
  }
}

export interface EdgePosition {
  whirlpool: PublicKey
  positionMint: PublicKey
  liquidity: bigint
  tickLowerIndex: number
  tickUpperIndex: number
  feeOwedA: bigint
  feeOwedB: bigint
}

export function parsePositionEdge(d: Uint8Array): EdgePosition {
  return {
    whirlpool: new PublicKey(d.subarray(8, 40)),
    positionMint: new PublicKey(d.subarray(40, 72)),
    liquidity: readU128LE(d, 72),
    tickLowerIndex: readI32LE(d, 88),
    tickUpperIndex: readI32LE(d, 92),
    feeOwedA: readU64LE(d, 112),
    feeOwedB: readU64LE(d, 136),
  }
}

export interface EdgeMintInfo {
  tokenProgram: PublicKey
  isToken2022: boolean
  decimals: number
  transferFeeBps: number
}

export function parseMintEdge(ownerStr: string, d: Uint8Array, epoch: number): EdgeMintInfo {
  const isToken2022 = ownerStr === ADDR.TOKEN_2022_PROGRAM
  const decimals = d[44] ?? 9
  let transferFeeBps = 0
  if (isToken2022 && d.length > 165 && d[165] === 1) {
    let off = 166
    while (off + 4 <= d.length) {
      const extType = readU16LE(d, off)
      const extLen = readU16LE(d, off + 2)
      if (extType === 0) break
      if (extType === 1 && off + 4 + 108 <= d.length) {
        const base = off + 4
        const newerEpoch = readU64LE(d, base + 90)
        transferFeeBps = BigInt(epoch) >= newerEpoch ? readU16LE(d, base + 106) : readU16LE(d, base + 88)
        break
      }
      off += 4 + extLen
    }
  }
  return {
    tokenProgram: isToken2022 ? TOKEN_2022_PROGRAM_PK : TOKEN_PROGRAM_PK,
    isToken2022,
    decimals,
    transferFeeBps,
  }
}

export function ixSyncNativeEdge(wsolAta: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: TOKEN_PROGRAM_PK,
    keys: [{ pubkey: wsolAta, isSigner: false, isWritable: true }],
    data: Uint8Array.from([17]) as any,
  })
}

export function ixCloseAccountEdge(account: PublicKey, destination: PublicKey, owner: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: TOKEN_PROGRAM_PK,
    keys: [
      { pubkey: account, isSigner: false, isWritable: true },
      { pubkey: destination, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: true, isWritable: false },
    ],
    data: Uint8Array.from([9]) as any,
  })
}

export function ixInitDynamicTickArrayEdge(
  whirlpool: PublicKey,
  funder: PublicKey,
  startTickIndex: number,
): TransactionInstruction {
  return new TransactionInstruction({
    programId: ORCA_PROGRAM_PK,
    keys: [
      { pubkey: whirlpool, isSigner: false, isWritable: false },
      { pubkey: funder, isSigner: true, isWritable: true },
      { pubkey: deriveTickArrayPda(whirlpool, startTickIndex), isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: concatU8(ORCA_DISC.initializeDynamicTickArray, writeI32LE(startTickIndex), Uint8Array.from([1])) as any,
  })
}

export function ixOpenPositionT22Edge(args: {
  funder: PublicKey
  owner: PublicKey
  positionMint: PublicKey
  positionTokenAccount: PublicKey
  whirlpool: PublicKey
  tickLower: number
  tickUpper: number
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: ORCA_PROGRAM_PK,
    keys: [
      { pubkey: args.funder, isSigner: true, isWritable: true },
      { pubkey: args.owner, isSigner: false, isWritable: false },
      { pubkey: derivePositionPda(args.positionMint), isSigner: false, isWritable: true },
      { pubkey: args.positionMint, isSigner: true, isWritable: true },
      { pubkey: args.positionTokenAccount, isSigner: false, isWritable: true },
      { pubkey: args.whirlpool, isSigner: false, isWritable: false },
      { pubkey: TOKEN_2022_PROGRAM_PK, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: ATA_PROGRAM_PK, isSigner: false, isWritable: false },
      { pubkey: ORCA_NFT_UPDATE_AUTH_PK, isSigner: false, isWritable: false },
    ],
    data: concatU8(
      ORCA_DISC.openPositionWithTokenExtensions,
      writeI32LE(args.tickLower),
      writeI32LE(args.tickUpper),
      Uint8Array.from([1]),
    ) as any,
  })
}

export function ixIncreaseLiquidityV2Edge(args: {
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
  liquidity: bigint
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
    data: concatU8(
      ORCA_DISC.increaseLiquidityV2,
      writeU128LE(args.liquidity),
      writeU64LE(args.tokenMaxA),
      writeU64LE(args.tokenMaxB),
      Uint8Array.from([0]),
    ) as any,
  })
}

export function ixDecreaseLiquidityV2Edge(args: {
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
  liquidity: bigint
  tokenMinA: bigint
  tokenMinB: bigint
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
    data: concatU8(
      ORCA_DISC.decreaseLiquidityV2,
      writeU128LE(args.liquidity),
      writeU64LE(args.tokenMinA),
      writeU64LE(args.tokenMinB),
      Uint8Array.from([0]),
    ) as any,
  })
}

export function ixUpdateFeesAndRewardsEdge(
  whirlpool: PublicKey,
  position: PublicKey,
  tickArrayLower: PublicKey,
  tickArrayUpper: PublicKey,
): TransactionInstruction {
  return new TransactionInstruction({
    programId: ORCA_PROGRAM_PK,
    keys: [
      { pubkey: whirlpool, isSigner: false, isWritable: true },
      { pubkey: position, isSigner: false, isWritable: true },
      { pubkey: tickArrayLower, isSigner: false, isWritable: false },
      { pubkey: tickArrayUpper, isSigner: false, isWritable: false },
    ],
    data: ORCA_DISC.updateFeesAndRewards as any,
  })
}

export function ixCollectFeesV2Edge(args: {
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
    programId: ORCA_PROGRAM_PK,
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
    data: concatU8(ORCA_DISC.collectFeesV2, Uint8Array.from([0])) as any,
  })
}

export function ixClosePositionEdge(args: {
  positionAuthority: PublicKey
  receiver: PublicKey
  position: PublicKey
  positionMint: PublicKey
  positionTokenAccount: PublicKey
  isToken2022: boolean
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: ORCA_PROGRAM_PK,
    keys: [
      { pubkey: args.positionAuthority, isSigner: true, isWritable: false },
      { pubkey: args.receiver, isSigner: false, isWritable: true },
      { pubkey: args.position, isSigner: false, isWritable: true },
      { pubkey: args.positionMint, isSigner: false, isWritable: true },
      { pubkey: args.positionTokenAccount, isSigner: false, isWritable: true },
      {
        pubkey: args.isToken2022 ? TOKEN_2022_PROGRAM_PK : TOKEN_PROGRAM_PK,
        isSigner: false,
        isWritable: false,
      },
    ],
    data: (args.isToken2022 ? ORCA_DISC.closePositionWithTokenExtensions : ORCA_DISC.closePosition) as any,
  })
}

export const KNOWN_MINTS_EDGE: Record<string, string> = {
  [ADDR.WSOL_MINT]: 'SOL',
  [ADDR.USDC_MINT]: 'USDC',
  [ADDR.TORO_MINT]: 'toroSOL',
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB': 'USDT',
  'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn': 'JitoSOL',
  'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So': 'mSOL',
  '5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm': 'INF',
  '7C95pQAtX8M2U97Txut8JSKUp7VLJVyPVEL7xknUAWFy': 'FLY',
  'CaLyryATQhnVZaau425zAJ9fNf4uNWVa1GKD6JN94AX9': 'orca',
  'Gh34uRdnNKPDxFDkZCzaNVKTHsdk6Rjm26Kxwt5s1vQd': 'LADDERS',
  'HgUBLLQW8UULiZ58tfrtzMUTReARyX1MPFK3kBTo4VBQ': 'Supasexi',
  '8wZuSE7bRc43QLR1eWEtK7HtqYjTEUxwMmqqNoZciyrB': 'NGU',
  'Fr28jEWz2msSCKLaHzus2nCKrwqbpTx2EyDYtsVVpump': '100xbroker',
  'DX1TZFgxwwDjPRAcvP8sA5HXXJSvvPbJChFA2QcQoQU': 'ROACHY',
  'v62Jv9pwMTREWV9f6TetZfMafV254vo99p7HSF25BPr': 'GgsS',
  'FVMVJVbP5WVjcCpCSBWa7w38bZmiSJ6pA5e3i857VY5s': 'LAUNCHIT',
  'XEEu6i2pqjsZn63spYuyDCd5yizaE1pJ7iPbNPW1oMo': 'HOOK',
  '6x4VPGpYxnEM3jQJExEhRZdU59KL3ykXiMn9Nmw425ti': 'BTC',
  '8N4QZKcW4CaiK3XZjPC6Wfj2NM5iYZhK4Vh4rAqg5ots': 'LAUNCHIT',
  '11117YvaAYEGP4zHQTLNVQ5JsqWeisVhP9wtsXEfTy': 'SEXI',
  'pSYRpDqr847kB2nD5ZhjcPsHLV2ZpUxweXm1MwiSTcc': 'banpump',
  'DL8CcQBJT95hSyzJZE6x3PyafzjH2Xu8E1BdN7eWzwqF': 'movealong',
  [ADDR.TORO_KSH_MINT]: 'toro-kSH',
  [ADDR.BKSH_PUMP_MINT]: 'bKSH-PUMP',
  [ADDR.COMPANION_POL_MINT]: 'HQUD',
  [ADDR.JAR_MINT]: 'JAR',
}

export const OUR_CONFIG_SET_EDGE = new Set<string>([
  '2JFwRaPCGHEaMKBqHWzAx4bZS8ZRQ9GohUzG3fKYB52Z',
  '7f194XfjynGkn3ayWmfzBqBssBFyUep31We6GtXfFVC',
  '5gBdTqeTTZQ6TfjZPbugptaJay5sWgy5d6ywNs8da775',
  'BwfsBwGmTXWng9kwf4bvWVuKRjcwyHtEWtKrmvhPzTo',
  'ECvVf6PcyYfUeHFE2n64FPu83jnTRVycFjJPBPV1WMA',
  'qbRvfJSSnf7e1rdvb2RorSsVE3cWMtn37c6YNCnDkoh',
  '2L7Z3AcrZTXCQnHj4yAuDbgDrYsuHYz1diM5usq17PXS',
  'CuRxokDVEuCjovsSNkvUbkpTW3fCTYMbuFqPf3kpZgEz',
  '8hdTW4eVCHC2hJ29kf1HkU6MiBR6XsZ1ryi4VrjGg32F',
  '2LDbdSNMyuRQ9gCgUKjWm4Znq1US1X2R9aoSenuwkTqP',
  'HGYCRq6asBGsmY6bip7GTpRAhmsrWPmsm7yAxoGPRnku',
  '12yTE48QR6bGK4EMcyY8XsARbX1TRTEbwHYSuuxR1Hp8',
  'D8WBXfePEmWoK27pRoCKvzfsjZrWZJVmGN9tZguvnKBB',
  'HDE78Mg7ukJht34qd9yifnDGkdZoAFu5K5dSGQiHDDRq',
  'RTHQ6Q3ri1p9Ymis9wWw3uUfLJe1Pb8LFg5Ktqkcgav',
  'Cc7KdAPTFnb4h6TNRxura2BUABpLMT24MpKYKqATHPv2',
  '19zArjWiJ6n2V5qX7v3bC8rT4hL9pM2wS5fK1dG6nP4m',
])
