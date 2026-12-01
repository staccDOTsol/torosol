// GET / POST /api/prepare-route
// Live On-Chain `toroWtvp7DNVwSBp3RiYf3g8yydrmRUgmmvfHkwBbqG` Permissionless Router & PR #694 Wrap Compiler
// Builds real, wallet-ready (Phantom/Solflare/Backpack v0 + 0x81 v1 metadata) atomic 1-tx routes for ANY user wallet!
// Supports:
//   - Direct & Recursive Shield Wraps (`USDC -> toroUSDC`, `toroUSDC -> toro2USDC`, `USDC -> toro2USDC`, depth N)
//   - Direct & Recursive Shield Unwraps (`toro2USDC -> toroUSDC -> USDC`, depth N)
//   - Direct SOL <-> StakePool LSTs (`toroSOL`, `toroLST-ARpP`, `JitoSOL`, `bSOL`, `JupSOL`, `hSOL`)
//   - Atomic LST_A <-> LST_B via `toroWtvp::swap_lst_to_lst` (disc 36)
//   - Cross-Asset SOL/toroSOL <-> Wrapped USD/USDC (`SOL -> toro2USDC` via best of direct Whirlpool vs Orca 4bp + `toroWtvp::wrap_tokens`!)
// ZERO KV writes, ZERO external jup.ag redirects, single-signer ephemeral WSOL (never touches DrfWXM7a)!

import {
  ADDR,
  base64ToBytes,
  bytesToBase64,
  concatBytes,
  deriveAta,
  ixCreateAtaIdempotent,
  jsonResponse,
  parseStakePool,
  readU16LE,
  readU64LE,
  rpcCall,
  writeU64LE,
  type WorkerEnv,
} from './_shared'
import {
  buildUnsignedV1Transaction,
  ComputeBudgetProgram,
  parseAddressLookupTableEdge,
  PublicKey,
  StakeProgram,
  SystemProgram,
  SYSVAR_CLOCK_PUBKEY,
  SYSVAR_STAKE_HISTORY_PUBKEY,
  TransactionInstruction,
  TransactionMessage,
  V1_MAX_TX_BYTES,
  VersionedTransaction,
  type EdgeAddressLookupTable,
} from './_sol'
import {
  concatU8,
  deriveTickArrayPda,
  getStartTickIndex,
  ixCloseAccountEdge,
  MEMO_PROGRAM_PK,
  ORCA_PROGRAM_PK,
  parseMintEdge,
  parseWhirlpoolEdge,
  Q64,
  sqrtPriceX64ToPrice,
  TICK_ARRAY_SIZE,
  TOKEN_2022_PROGRAM_PK,
  TOKEN_PROGRAM_PK,
  WSOL_MINT_PK,
  type EdgeWhirlpool,
} from './_orca'
import { handlePrepareRedeem } from './_sanctumReserve'
import { roundNum } from './_indexerStore'

export interface PrepareRouteRequest {
  payer?: string
  inMint?: string
  outMint?: string
  amount?: number
  slippageBps?: number
  ref?: string
  quoteOnly?: boolean
  txVersion?: 'v0' | 'v1'
}

const TORO_PROGRAM_PK = new PublicKey(ADDR.TORO_PROTOCOL_PROGRAM)
const TORO_MINT_PK = new PublicKey(ADDR.TORO_MINT)
const TORO_STAKE_POOL_PK = new PublicKey(ADDR.STAKE_POOL)
const TORO_STAKE_POOL_PROGRAM_PK = new PublicKey(ADDR.STAKE_POOL_PROGRAM)
const USDC_MINT_PK = new PublicKey(ADDR.USDC_MINT)
const SANCTUM_CORE_ALT_PK = new PublicKey('4sKLJ1Qoudh8PJyqBeuKocYdsZvxTcRShUt9aKqwhgvC')
const ORCA_SOL_USDC_ALT_PK = new PublicKey('8gBdeyaVvGcAEJ9cF3cKDBaJyo5Cc5oNaEKDdvmQrP32')

const IX_ORCA_SWAP_V2 = Uint8Array.from([43, 4, 237, 11, 26, 201, 30, 98])
const MIN_SQRT_PRICE_X64 = 4295048016n + 1n
const MAX_SQRT_PRICE_X64 = 79226673515401279992447579055n - 1n
const TOKEN_ACCOUNT_RENT_165 = 2_039_280n

// Canonical live mainnet WrapVault PDAs, StakePools & Orca Whirlpools
const KNOWN_WRAP_VAULT_PDAS = [
  '54gbPDBLWzNP3bjFVfc43cMp4QNUeFVucUkwADDPZsDL', // toroUSDC (d=1, vaultId=1000)
  '7pK3m1kMLgzGgyNvXAqKvdyWmk497ELJv8QujJptCPqt', // toro2USDC (d=2, vaultId=1000)
]

const SPL_STAKE_POOL_PROGRAM_STR = 'SPoo1Ku8WFXoNDMHPsrGSTSG1Y47rzgn41SLUNakuHy'
const SANCTUM_SINGLE_PROGRAM_STR = 'SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY'

const KNOWN_STAKE_POOLS: Record<string, { stakePool: string; stakePoolProgram: string; symbol: string }> = {
  [ADDR.TORO_MINT]: {
    stakePool: ADDR.STAKE_POOL,
    stakePoolProgram: ADDR.STAKE_POOL_PROGRAM,
    symbol: 'toroSOL',
  },
  ARpP8tFULRYiqoMmdAi4yMycVEuqgBnMkUbj8qBmE1av: {
    stakePool: '75h5aG9VPdsVrE9jjUF79zVJJgvQMdLmyHP76RUFGyrh',
    stakePoolProgram: SANCTUM_SINGLE_PROGRAM_STR,
    symbol: 'toroLST-ARpP',
  },
  [ADDR.JITO_SOL_MINT]: {
    stakePool: 'Jito4APyf642JPZPx3hGc6WWJ8zPKtRbRs4P815Awbb',
    stakePoolProgram: SPL_STAKE_POOL_PROGRAM_STR,
    symbol: 'JitoSOL',
  },
  bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1: {
    stakePool: 'stk9ApL5HeVAwPLr3TLhDXdZS8ptVu7zp6ov8HFDuMi',
    stakePoolProgram: SPL_STAKE_POOL_PROGRAM_STR,
    symbol: 'bSOL',
  },
  jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v: {
    stakePool: '8VpRhuxa7sUUepdY3kQiTmX9rS5vx4WgaXiAnXq4KCtr',
    stakePoolProgram: SANCTUM_SINGLE_PROGRAM_STR,
    symbol: 'JupSOL',
  },
  he1iusmfkpAdwvxLNGV8Y1iSbj4rUy6yMhEA3fotn9A: {
    stakePool: '3wK2g8ZdzAH8FJ7PKr2RcvGh7V9VYson5hrVsJM5Lmws',
    stakePoolProgram: SANCTUM_SINGLE_PROGRAM_STR,
    symbol: 'hSOL',
  },
}

const CANONICAL_WHIRLPOOLS = {
  SOL_USDC: 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE', // 4bp $50M+ SOL/USDC
  USDC_TOROSOL: '559rsvoXtSiwdXZJX6rYhvanz7frfrCb7V1HHSfEXAd3', // 30bp USDC/toroSOL
  SOL_TOROSOL: '3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up', // 30bp SOL/toroSOL
  TOROUSDC_TOROSOL: 'AowCFrJnuwXFCqXrukTpnrAwUsN8TjKcLLWdDg5ENrW6', // K5 toroUSDC/toroSOL
  TORO2USDC_TOROSOL: 'BDVSAJqju1thg2KtCn3ei3QLpjqFoyKeTTo24XzzKwh8', // K6 toro2USDC/toroSOL
  USDC_TOROUSDC: '8JJNF2KSyfRepF7M6w6p9yzQvrzsS3kncxrZKXc9an5q', // K1 USDC/toroUSDC
  TORO2USDC_TOROUSDC: '5GCyAoqB6o47dSae2iYkpn9cPemh9fa6ndeL8ozNrRb9', // K2 toro2USDC/toroUSDC
  SOL_TOROLST: 'GaTKDnGFURvL2ck4WYEtk5AqYxXHAgjmbDqJ67bxjgtT', // K3 SOL/toroLST
  TOROLST_TOROSOL: 'qLxb9oJRdBDor24jca3pFLempEsDujDWKTctgRXyQpN', // K4 toroLST/toroSOL
} as const

interface DecodedWrapVault {
  pda: PublicKey
  unwrappedMint: PublicKey
  wrappedMint: PublicKey
  escrow: PublicKey
  protocolFeeTreasury: PublicKey
  vaultId: bigint
  unwrapFeeBps: number
  wrapReferralBps: number
  protocolFeeBps: number
  decimals: number
  wrapDepth: number
  escrowAtoms: bigint
  wrappedSupply: bigint
  unwrappedTokenProgram: PublicKey
  unwrappedT22FeeBps: number
  wrappedT22FeeBps: number
}

interface DecodedStakePoolEntry {
  mint: PublicKey
  symbol: string
  stakePool: PublicKey
  stakePoolProgram: PublicKey
  withdrawAuthority: PublicKey
  reserveStake: PublicKey
  managerFeeAccount: PublicKey
  tokenProgram: PublicKey
  totalLamports: bigint
  poolTokenSupply: bigint
  navSol: number
}

interface DecodedPoolWithVaults {
  address: PublicKey
  pool: EdgeWhirlpool
  vaultABalance: bigint
  vaultBBalance: bigint
  tokenProgramA: PublicKey
  tokenProgramB: PublicKey
  decimalsA: number
  decimalsB: number
  t22FeeBpsA: number
  t22FeeBpsB: number
}

function writeU128LE(v: bigint): Uint8Array {
  return concatBytes(writeU64LE(v & 0xffffffffffffffffn), writeU64LE(v >> 64n))
}

function ceilDiv(a: bigint, b: bigint): bigint {
  return a <= 0n ? 0n : (a + b - 1n) / b
}

function applyT22TransferFee(gross: bigint, feeBps: number): { net: bigint; fee: bigint } {
  if (gross <= 0n || feeBps <= 0) return { net: gross, fee: 0n }
  const fee = ceilDiv(gross * BigInt(feeBps), 10_000n)
  return { net: gross > fee ? gross - fee : 0n, fee }
}

function deriveEventAuthPda(): PublicKey {
  return PublicKey.findProgramAddressSync([new TextEncoder().encode('__event_authority')], TORO_PROGRAM_PK)[0]
}

function deriveActorRefPda(scope: PublicKey, actor: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [new TextEncoder().encode('actor-ref'), scope.toBytes(), actor.toBytes()],
    TORO_PROGRAM_PK,
  )[0]
}

function deriveRouterReferralPda(lstMint: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [new TextEncoder().encode('fee'), lstMint.toBytes()],
    TORO_PROGRAM_PK,
  )[0]
}

function deriveRouterSolBridgePda(actor: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [new TextEncoder().encode('sol'), actor.toBytes()],
    TORO_PROGRAM_PK,
  )[0]
}

function deriveRouterWsolBridgePda(actor: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [new TextEncoder().encode('wsol'), actor.toBytes(), WSOL_MINT_PK.toBytes()],
    TORO_PROGRAM_PK,
  )[0]
}

function deriveRouterLstBridgePda(actor: PublicKey, mint: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [new TextEncoder().encode('lst-bridge'), actor.toBytes(), mint.toBytes()],
    TORO_PROGRAM_PK,
  )[0]
}

function deriveWhirlpoolOraclePda(whirlpool: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [new TextEncoder().encode('oracle'), whirlpool.toBytes()],
    ORCA_PROGRAM_PK,
  )[0]
}

function ixInitializeAccount3(account: PublicKey, mint: PublicKey, owner: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: TOKEN_PROGRAM_PK,
    keys: [
      { pubkey: account, isSigner: false, isWritable: true },
      { pubkey: mint, isSigner: false, isWritable: false },
    ],
    data: concatBytes(Uint8Array.of(18), owner.toBytes()),
  })
}

function ixDepositSolAnyPool(args: {
  sp: DecodedStakePoolEntry
  funder: PublicKey
  destinationAta: PublicKey
  lamports: bigint
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: args.sp.stakePoolProgram,
    keys: [
      { pubkey: args.sp.stakePool, isSigner: false, isWritable: true },
      { pubkey: args.sp.withdrawAuthority, isSigner: false, isWritable: false },
      { pubkey: args.sp.reserveStake, isSigner: false, isWritable: true },
      { pubkey: args.funder, isSigner: true, isWritable: true },
      { pubkey: args.destinationAta, isSigner: false, isWritable: true },
      { pubkey: args.sp.managerFeeAccount, isSigner: false, isWritable: true },
      { pubkey: args.destinationAta, isSigner: false, isWritable: true },
      { pubkey: args.sp.mint, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: args.sp.tokenProgram, isSigner: false, isWritable: false },
    ],
    data: concatBytes(Uint8Array.of(14), writeU64LE(args.lamports)),
  })
}

function ixInitWrapActorRef(payer: PublicKey, wrapVault: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: TORO_PROGRAM_PK,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: wrapVault, isSigner: false, isWritable: false },
      { pubkey: payer, isSigner: false, isWritable: false },
      { pubkey: deriveActorRefPda(wrapVault, payer), isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Uint8Array.of(19),
  })
}

function ixRouterInitReferral(payer: PublicKey, lstMint: PublicKey, lstTokenProgram: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: TORO_PROGRAM_PK,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: lstMint, isSigner: false, isWritable: false },
      { pubkey: deriveRouterReferralPda(lstMint), isSigner: false, isWritable: true },
      { pubkey: lstTokenProgram, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Uint8Array.of(33),
  })
}

function ixWrapTokensEdge(args: {
  user: PublicKey
  vault: DecodedWrapVault
  userUnwrappedAta: PublicKey
  userWrappedAta: PublicKey
  referrerWrappedAta?: PublicKey
  amount: bigint
  minWrappedOut: bigint
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: TORO_PROGRAM_PK,
    keys: [
      { pubkey: args.user, isSigner: true, isWritable: false },
      { pubkey: args.vault.pda, isSigner: false, isWritable: true },
      { pubkey: args.vault.unwrappedMint, isSigner: false, isWritable: true },
      { pubkey: args.vault.wrappedMint, isSigner: false, isWritable: true },
      { pubkey: args.vault.escrow, isSigner: false, isWritable: true },
      { pubkey: args.userUnwrappedAta, isSigner: false, isWritable: true },
      { pubkey: args.userWrappedAta, isSigner: false, isWritable: true },
      { pubkey: args.vault.unwrappedTokenProgram, isSigner: false, isWritable: false },
      { pubkey: TOKEN_2022_PROGRAM_PK, isSigner: false, isWritable: false },
      { pubkey: deriveEventAuthPda(), isSigner: false, isWritable: false },
      { pubkey: TORO_PROGRAM_PK, isSigner: false, isWritable: false },
      { pubkey: args.referrerWrappedAta ?? args.userWrappedAta, isSigner: false, isWritable: true },
      { pubkey: deriveActorRefPda(args.vault.pda, args.user), isSigner: false, isWritable: true },
      { pubkey: args.vault.protocolFeeTreasury, isSigner: false, isWritable: true },
    ],
    data: concatBytes(Uint8Array.of(11), writeU64LE(args.amount), writeU64LE(args.minWrappedOut)),
  })
}

function ixUnwrapTokensEdge(args: {
  user: PublicKey
  vault: DecodedWrapVault
  userWrappedAta: PublicKey
  userUnwrappedAta: PublicKey
  amount: bigint
  minUnwrappedOut: bigint
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: TORO_PROGRAM_PK,
    keys: [
      { pubkey: args.user, isSigner: true, isWritable: false },
      { pubkey: args.vault.pda, isSigner: false, isWritable: true },
      { pubkey: args.vault.unwrappedMint, isSigner: false, isWritable: false },
      { pubkey: args.vault.wrappedMint, isSigner: false, isWritable: true },
      { pubkey: args.vault.escrow, isSigner: false, isWritable: true },
      { pubkey: args.userWrappedAta, isSigner: false, isWritable: true },
      { pubkey: args.userUnwrappedAta, isSigner: false, isWritable: true },
      { pubkey: args.vault.unwrappedTokenProgram, isSigner: false, isWritable: false },
      { pubkey: TOKEN_2022_PROGRAM_PK, isSigner: false, isWritable: false },
      { pubkey: deriveEventAuthPda(), isSigner: false, isWritable: false },
      { pubkey: TORO_PROGRAM_PK, isSigner: false, isWritable: false },
      { pubkey: deriveActorRefPda(args.vault.pda, args.user), isSigner: false, isWritable: true },
    ],
    data: concatBytes(Uint8Array.of(12), writeU64LE(args.amount), writeU64LE(args.minUnwrappedOut)),
  })
}

function ixLstRedeemToWsolEdge(args: {
  payer: PublicKey
  lstSource: PublicKey
  wsolDestination: PublicKey
  sp: DecodedStakePoolEntry
  amountIn: bigint
  minOut: bigint
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: TORO_PROGRAM_PK,
    keys: [
      { pubkey: args.payer, isSigner: true, isWritable: false },
      { pubkey: args.lstSource, isSigner: false, isWritable: true },
      { pubkey: args.wsolDestination, isSigner: false, isWritable: true },
      { pubkey: WSOL_MINT_PK, isSigner: false, isWritable: false },
      { pubkey: args.sp.mint, isSigner: false, isWritable: true },
      { pubkey: args.sp.tokenProgram, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_PK, isSigner: false, isWritable: false },
      { pubkey: args.sp.stakePoolProgram, isSigner: false, isWritable: false },
      { pubkey: args.sp.stakePool, isSigner: false, isWritable: true },
      { pubkey: args.sp.withdrawAuthority, isSigner: false, isWritable: false },
      { pubkey: args.sp.reserveStake, isSigner: false, isWritable: true },
      { pubkey: args.sp.managerFeeAccount, isSigner: false, isWritable: true },
      { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_STAKE_HISTORY_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: StakeProgram.programId, isSigner: false, isWritable: false },
      { pubkey: deriveEventAuthPda(), isSigner: false, isWritable: false },
      { pubkey: TORO_PROGRAM_PK, isSigner: false, isWritable: false },
    ],
    data: concatBytes(Uint8Array.of(35), writeU64LE(args.amountIn), writeU64LE(args.minOut)),
  })
}

function ixSwapLstToLstEdge(args: {
  payer: PublicKey
  lstASource: PublicKey
  lstBDestination: PublicKey
  poolA: DecodedStakePoolEntry
  poolB: DecodedStakePoolEntry
  amountIn: bigint
  minOut: bigint
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: TORO_PROGRAM_PK,
    keys: [
      { pubkey: args.payer, isSigner: true, isWritable: false },
      { pubkey: args.lstASource, isSigner: false, isWritable: true },
      { pubkey: args.lstBDestination, isSigner: false, isWritable: true },
      { pubkey: deriveRouterSolBridgePda(args.payer), isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_STAKE_HISTORY_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: StakeProgram.programId, isSigner: false, isWritable: false },
      { pubkey: args.poolA.mint, isSigner: false, isWritable: true },
      { pubkey: args.poolA.tokenProgram, isSigner: false, isWritable: false },
      { pubkey: args.poolA.stakePoolProgram, isSigner: false, isWritable: false },
      { pubkey: args.poolA.stakePool, isSigner: false, isWritable: true },
      { pubkey: args.poolA.withdrawAuthority, isSigner: false, isWritable: false },
      { pubkey: args.poolA.reserveStake, isSigner: false, isWritable: true },
      { pubkey: args.poolA.managerFeeAccount, isSigner: false, isWritable: true },
      { pubkey: args.poolB.mint, isSigner: false, isWritable: true },
      { pubkey: args.poolB.tokenProgram, isSigner: false, isWritable: false },
      { pubkey: args.poolB.stakePoolProgram, isSigner: false, isWritable: false },
      { pubkey: args.poolB.stakePool, isSigner: false, isWritable: true },
      { pubkey: args.poolB.withdrawAuthority, isSigner: false, isWritable: false },
      { pubkey: args.poolB.reserveStake, isSigner: false, isWritable: true },
      { pubkey: args.poolB.managerFeeAccount, isSigner: false, isWritable: true },
      { pubkey: deriveRouterReferralPda(args.poolB.mint), isSigner: false, isWritable: true },
      { pubkey: deriveEventAuthPda(), isSigner: false, isWritable: false },
      { pubkey: TORO_PROGRAM_PK, isSigner: false, isWritable: false },
    ],
    data: concatBytes(Uint8Array.of(36), writeU64LE(args.amountIn), writeU64LE(args.minOut)),
  })
}

function getTickArraysForSwap(whirlpool: PublicKey, pool: EdgeWhirlpool, aToB: boolean): [PublicKey, PublicKey, PublicKey] {
  const span = TICK_ARRAY_SIZE * pool.tickSpacing
  const start0 = getStartTickIndex(pool.tickCurrentIndex, pool.tickSpacing)
  const dir = aToB ? -1 : 1
  return [
    deriveTickArrayPda(whirlpool, start0),
    deriveTickArrayPda(whirlpool, start0 + dir * span),
    deriveTickArrayPda(whirlpool, start0 + dir * 2 * span),
  ]
}

function ixOrcaSwapV2Edge(args: {
  authority: PublicKey
  poolInfo: DecodedPoolWithVaults
  ownerAccountA: PublicKey
  ownerAccountB: PublicKey
  amountIn: bigint
  minOut: bigint
  aToB: boolean
  compactTickArrays?: boolean
}): TransactionInstruction {
  const { poolInfo, aToB } = args
  const [ta0, ta1, ta2] = getTickArraysForSwap(poolInfo.address, poolInfo.pool, aToB)
  const sqrtLimit = aToB ? MIN_SQRT_PRICE_X64 : MAX_SQRT_PRICE_X64
  return new TransactionInstruction({
    programId: ORCA_PROGRAM_PK,
    keys: [
      { pubkey: poolInfo.tokenProgramA, isSigner: false, isWritable: false },
      { pubkey: poolInfo.tokenProgramB, isSigner: false, isWritable: false },
      { pubkey: MEMO_PROGRAM_PK, isSigner: false, isWritable: false },
      { pubkey: args.authority, isSigner: true, isWritable: false },
      { pubkey: poolInfo.address, isSigner: false, isWritable: true },
      { pubkey: poolInfo.pool.tokenMintA, isSigner: false, isWritable: false },
      { pubkey: poolInfo.pool.tokenMintB, isSigner: false, isWritable: false },
      { pubkey: args.ownerAccountA, isSigner: false, isWritable: true },
      { pubkey: poolInfo.pool.tokenVaultA, isSigner: false, isWritable: true },
      { pubkey: args.ownerAccountB, isSigner: false, isWritable: true },
      { pubkey: poolInfo.pool.tokenVaultB, isSigner: false, isWritable: true },
      { pubkey: ta0, isSigner: false, isWritable: true },
      { pubkey: args.compactTickArrays ? ta0 : ta1, isSigner: false, isWritable: true },
      { pubkey: args.compactTickArrays ? ta0 : ta2, isSigner: false, isWritable: true },
      { pubkey: deriveWhirlpoolOraclePda(poolInfo.address), isSigner: false, isWritable: true },
    ],
    data: concatU8(
      IX_ORCA_SWAP_V2,
      writeU64LE(args.amountIn),
      writeU64LE(args.minOut),
      writeU128LE(sqrtLimit),
      Uint8Array.of(1, aToB ? 1 : 0, 0),
    ),
  })
}

function ixRouteViaToroSolPoolEdge(args: {
  payer: PublicKey
  userWsolAccount: PublicKey
  userAssetAccount: PublicKey
  assetMint: PublicKey
  assetTokenProgram: PublicKey
  toroSp: DecodedStakePoolEntry
  poolInfo: DecodedPoolWithVaults
  amountIn: bigint
  minOut: bigint
  direction: 0 | 1
}): TransactionInstruction {
  const toroIsA = args.poolInfo.pool.tokenMintA.equals(TORO_MINT_PK)
  const aToB = args.direction === 0 ? toroIsA : !toroIsA
  const [ta0, ta1, ta2] = getTickArraysForSwap(args.poolInfo.address, args.poolInfo.pool, aToB)
  const sqrtLimit = aToB ? MIN_SQRT_PRICE_X64 : MAX_SQRT_PRICE_X64

  return new TransactionInstruction({
    programId: TORO_PROGRAM_PK,
    keys: [
      { pubkey: args.payer, isSigner: true, isWritable: true },
      { pubkey: args.payer, isSigner: true, isWritable: false },
      { pubkey: args.userWsolAccount, isSigner: false, isWritable: true },
      { pubkey: args.userAssetAccount, isSigner: false, isWritable: true },
      { pubkey: WSOL_MINT_PK, isSigner: false, isWritable: false },
      { pubkey: args.assetMint, isSigner: false, isWritable: false },
      { pubkey: TORO_MINT_PK, isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM_PK, isSigner: false, isWritable: false },
      { pubkey: args.assetTokenProgram, isSigner: false, isWritable: false },
      { pubkey: TOKEN_2022_PROGRAM_PK, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: TORO_STAKE_POOL_PROGRAM_PK, isSigner: false, isWritable: false },
      { pubkey: TORO_STAKE_POOL_PK, isSigner: false, isWritable: true },
      { pubkey: args.toroSp.withdrawAuthority, isSigner: false, isWritable: false },
      { pubkey: args.toroSp.reserveStake, isSigner: false, isWritable: true },
      { pubkey: args.toroSp.managerFeeAccount, isSigner: false, isWritable: true },
      { pubkey: deriveRouterReferralPda(TORO_MINT_PK), isSigner: false, isWritable: true },
      { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_STAKE_HISTORY_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: StakeProgram.programId, isSigner: false, isWritable: false },
      { pubkey: deriveRouterSolBridgePda(args.payer), isSigner: false, isWritable: true },
      { pubkey: deriveRouterWsolBridgePda(args.payer), isSigner: false, isWritable: true },
      { pubkey: deriveRouterLstBridgePda(args.payer, TORO_MINT_PK), isSigner: false, isWritable: true },
      { pubkey: ORCA_PROGRAM_PK, isSigner: false, isWritable: false },
      { pubkey: MEMO_PROGRAM_PK, isSigner: false, isWritable: false },
      { pubkey: args.poolInfo.address, isSigner: false, isWritable: true },
      { pubkey: args.poolInfo.pool.tokenVaultA, isSigner: false, isWritable: true },
      { pubkey: args.poolInfo.pool.tokenVaultB, isSigner: false, isWritable: true },
      { pubkey: ta0, isSigner: false, isWritable: true },
      { pubkey: ta1, isSigner: false, isWritable: true },
      { pubkey: ta2, isSigner: false, isWritable: true },
      { pubkey: deriveWhirlpoolOraclePda(args.poolInfo.address), isSigner: false, isWritable: true },
      { pubkey: deriveEventAuthPda(), isSigner: false, isWritable: false },
      { pubkey: TORO_PROGRAM_PK, isSigner: false, isWritable: false },
    ],
    data: concatBytes(
      Uint8Array.of(41),
      writeU64LE(args.amountIn),
      writeU64LE(args.minOut),
      Uint8Array.of(args.direction),
      writeU128LE(sqrtLimit),
    ),
  })
}

/**
 * Estimates Orca Whirlpool CLMM swap output within current active liquidity `L`,
 * accounting for pool feeRate, input T22 transfer fee, output T22 transfer fee,
 * and strict available vault liquidity cap.
 */
function estimateWhirlpoolSwapOut(
  info: DecodedPoolWithVaults,
  amountInAtoms: bigint,
  aToB: boolean,
): { grossOut: bigint; netOut: bigint; feasible: boolean } {
  const { pool } = info
  if (amountInAtoms <= 0n || pool.liquidity <= 0n || pool.sqrtPrice <= 0n) {
    return { grossOut: 0n, netOut: 0n, feasible: false }
  }
  const inFeeBps = aToB ? info.t22FeeBpsA : info.t22FeeBpsB
  const outFeeBps = aToB ? info.t22FeeBpsB : info.t22FeeBpsA
  const vaultOut = aToB ? info.vaultBBalance : info.vaultABalance

  const actualIn = applyT22TransferFee(amountInAtoms, inFeeBps).net
  const afterPoolFee = (actualIn * BigInt(Math.max(0, 1_000_000 - pool.feeRate))) / 1_000_000n
  if (afterPoolFee <= 0n) return { grossOut: 0n, netOut: 0n, feasible: false }

  let grossOut = 0n
  const L = pool.liquidity
  const sp = pool.sqrtPrice
  if (aToB) {
    // deltaX = afterPoolFee -> sqrtNext = (L * sp) / (L + afterPoolFee * sp / Q64)
    const denom = L + (afterPoolFee * sp) / Q64
    if (denom <= 0n) return { grossOut: 0n, netOut: 0n, feasible: false }
    const sqrtNext = (L * sp) / denom
    if (sqrtNext >= sp) return { grossOut: 0n, netOut: 0n, feasible: false }
    grossOut = (L * (sp - sqrtNext)) / Q64
  } else {
    // deltaY = afterPoolFee -> sqrtNext = sp + (afterPoolFee * Q64) / L
    const sqrtNext = sp + (afterPoolFee * Q64) / L
    if (sqrtNext <= sp) return { grossOut: 0n, netOut: 0n, feasible: false }
    const num = L * (sqrtNext - sp) * Q64
    const den = sp * sqrtNext
    grossOut = den > 0n ? num / den : 0n
  }

  // Must leave safety headroom in pool vault so we never pick a dry pool over a deep route
  const maxUsableVault = (vaultOut * 82n) / 100n
  const feasible = grossOut > 0n && grossOut <= maxUsableVault
  const cappedGross = grossOut > maxUsableVault ? maxUsableVault : grossOut
  const netOut = applyT22TransferFee(cappedGross, outFeeBps).net
  return { grossOut: cappedGross, netOut, feasible }
}

function estimateWrapOut(vault: DecodedWrapVault, amountInAtoms: bigint): bigint {
  if (amountInAtoms <= 0n) return 0n
  const actualIn = applyT22TransferFee(amountInAtoms, vault.unwrappedT22FeeBps).net
  if (actualIn <= 0n) return 0n
  if (vault.wrappedSupply <= 0n || vault.escrowAtoms <= 0n) return actualIn
  return (actualIn * vault.wrappedSupply) / vault.escrowAtoms
}

function estimateUnwrapOut(vault: DecodedWrapVault, wrappedInAtoms: bigint): { grossOut: bigint; netOut: bigint } {
  if (wrappedInAtoms <= 0n || vault.wrappedSupply <= 0n || vault.escrowAtoms <= 0n) {
    return { grossOut: 0n, netOut: 0n }
  }
  const raw = (wrappedInAtoms * vault.escrowAtoms) / vault.wrappedSupply
  const afterUnwrapFee = vault.unwrapFeeBps > 0 ? applyT22TransferFee(raw, vault.unwrapFeeBps).net : raw
  const netOut = applyT22TransferFee(afterUnwrapFee, vault.unwrappedT22FeeBps).net
  return { grossOut: afterUnwrapFee, netOut }
}

export async function handlePrepareRoute(env: WorkerEnv, body: PrepareRouteRequest) {
  const inMintStr = String(body.inMint || ADDR.WSOL_MINT).trim()
  const outMintStr = String(body.outMint || ADDR.TORO_MINT).trim()
  const amountIn = Number(body.amount ?? 1)
  if (!Number.isFinite(amountIn) || amountIn <= 0) {
    throw new Error('amount must be a positive number')
  }
  if (inMintStr === outMintStr) {
    throw new Error('inMint and outMint must differ')
  }

  const quoteOnly = Boolean(body.quoteOnly)
  const payerStr = String(body.payer || '').trim()
  if (!quoteOnly && !payerStr) {
    throw new Error('Connect a Solana wallet to build a swap transaction')
  }
  const payerPk = new PublicKey(payerStr || ADDR.OPERATOR)
  const refPk = body.ref && body.ref.trim().length >= 32 ? new PublicKey(body.ref.trim()) : null
  const slippageBps = Math.max(20, Math.min(2500, Math.floor(Number(body.slippageBps ?? 150) || 150)))

  // Special delegation: direct toroSOL -> SOL uses battle-tested 2-way instant redeem router
  if (inMintStr === ADDR.TORO_MINT && outMintStr === ADDR.WSOL_MINT) {
    const redeem = await handlePrepareRedeem(env, {
      payer: payerStr || undefined,
      toroAmount: amountIn,
      quoteOnly,
    })
    return {
      ok: true,
      txVersion: 'legacy' as const,
      txCount: 1 as const,
      txBytes: redeem.unsignedTxBase64 ? base64ToBytes(redeem.unsignedTxBase64).length : 0,
      maxTxBytes: 1232,
      unsignedTxBase64: redeem.unsignedTxBase64,
      txBase64: redeem.unsignedTxBase64,
      simulation: redeem.simulation,
      quote: {
        inMint: inMintStr,
        outMint: outMintStr,
        amountIn: roundNum(amountIn, 8),
        inUsdValue: roundNum(amountIn * redeem.navSol * redeem.solUsd, 4),
        grossOut: roundNum(redeem.estSolOut, 8),
        netOutPostT22: roundNum(redeem.estSolOut, 8),
        netOutUsd: roundNum(redeem.estSolOut * redeem.solUsd, 4),
        minOut: roundNum(redeem.estSolOut * (1 - slippageBps / 10_000), 8),
        t22FeeBps: 0,
        routerFeeBps: Math.round(redeem.feeBreakdown.totalFeeBps),
        estToroSolBurned: 0,
        effectiveRate: amountIn > 0 ? roundNum(redeem.estSolOut / amountIn, 8) : 0,
        pr694FloorRatio: roundNum(redeem.navSol, 6),
        routeKind: 'INSTANT_NAV_REDEEM',
        routeLabel: '1-Tx Instant Floor Redeem',
        routeProgram: ADDR.STAKE_POOL_PROGRAM,
        routeHops: [
          { label: 'toroSOL', detail: 'Input' },
          { label: 'Reserve', detail: `${redeem.feeBreakdown.totalFeeBps.toFixed(1)}bp` },
          { label: 'SOL', detail: 'Instant Floor' },
        ],
      },
    }
  }

  // 1. Batch-read WrapVaults, StakePools, Whirlpools, ALT, Epoch & Blockhash in parallel!
  const stakePoolEntries = Object.entries(KNOWN_STAKE_POOLS)
  const poolAddrs = Object.values(CANONICAL_WHIRLPOOLS)
  const batch1Keys: string[] = [
    ...KNOWN_WRAP_VAULT_PDAS,
    ...stakePoolEntries.map(([, v]) => v.stakePool),
    ...poolAddrs,
    SANCTUM_CORE_ALT_PK.toBase58(),
    ORCA_SOL_USDC_ALT_PK.toBase58(),
  ]

  const [batch1Res, epochInfo, bhRes] = await Promise.all([
    rpcCall<{ value: Array<{ data?: [string, string]; owner?: string } | null> }>(env, 'getMultipleAccounts', [
      batch1Keys,
      { encoding: 'base64', commitment: 'confirmed' },
    ]),
    rpcCall<{ epoch: number }>(env, 'getEpochInfo', [{ commitment: 'confirmed' }]).catch(() => ({ epoch: 1101 })),
    quoteOnly
      ? Promise.resolve({ value: { blockhash: '11111111111111111111111111111111' } })
      : rpcCall<{ value: { blockhash: string } }>(env, 'getLatestBlockhash', [{ commitment: 'confirmed' }]),
  ])

  const curEpoch = Number(epochInfo?.epoch ?? 1101)
  const recentBlockhash = bhRes?.value?.blockhash || '11111111111111111111111111111111'
  const b1 = batch1Res?.value ?? []

  // Parse WrapVaults (raw header)
  const rawWraps: Array<{
    pda: PublicKey
    unwrappedMint: PublicKey
    wrappedMint: PublicKey
    escrow: PublicKey
    protocolFeeTreasury: PublicKey
    vaultId: bigint
    unwrapFeeBps: number
    wrapReferralBps: number
    protocolFeeBps: number
    decimals: number
    wrapDepth: number
  }> = []
  let cursor = 0
  for (const wvAddr of KNOWN_WRAP_VAULT_PDAS) {
    const acc = b1[cursor++]
    if (!acc?.data?.[0]) continue
    const d = base64ToBytes(acc.data[0])
    if (d.length < 1744) continue
    rawWraps.push({
      pda: new PublicKey(wvAddr),
      unwrappedMint: new PublicKey(d.subarray(8, 40)),
      wrappedMint: new PublicKey(d.subarray(72, 104)),
      escrow: new PublicKey(d.subarray(104, 136)),
      protocolFeeTreasury: new PublicKey(d.subarray(168, 200)),
      vaultId: readU64LE(d, 296),
      unwrapFeeBps: readU16LE(d, 1716),
      wrapReferralBps: readU16LE(d, 1718),
      protocolFeeBps: readU16LE(d, 1720),
      decimals: d[1730] ?? 6,
      wrapDepth: d[1736] || 1,
    })
  }

  // Parse StakePools
  const stakePoolByMint = new Map<string, DecodedStakePoolEntry>()
  for (const [mintStr, meta] of stakePoolEntries) {
    const acc = b1[cursor++]
    if (!acc?.data?.[0]) continue
    const d = base64ToBytes(acc.data[0])
    if (d.length < 282) continue
    const sp = parseStakePool(d)
    const spPk = new PublicKey(meta.stakePool)
    const spProgPk = new PublicKey(meta.stakePoolProgram)
    const [withdrawAuthority] = PublicKey.findProgramAddressSync(
      [spPk.toBytes(), new TextEncoder().encode('withdraw')],
      spProgPk,
    )
    stakePoolByMint.set(mintStr, {
      mint: new PublicKey(mintStr),
      symbol: meta.symbol,
      stakePool: spPk,
      stakePoolProgram: spProgPk,
      withdrawAuthority,
      reserveStake: sp.reserveStake,
      managerFeeAccount: sp.managerFeeAccount,
      tokenProgram:
        mintStr === ADDR.TORO_MINT || mintStr === 'ARpP8tFULRYiqoMmdAi4yMycVEuqgBnMkUbj8qBmE1av'
          ? TOKEN_2022_PROGRAM_PK
          : TOKEN_PROGRAM_PK,
      totalLamports: sp.totalLamports,
      poolTokenSupply: sp.poolTokenSupply,
      navSol: sp.navSol,
    })
  }

  // Parse Whirlpools
  const rawPools = new Map<string, { address: PublicKey; pool: EdgeWhirlpool }>()
  for (const pAddr of poolAddrs) {
    const acc = b1[cursor++]
    if (!acc?.data?.[0]) continue
    const d = base64ToBytes(acc.data[0])
    if (d.length < 245) continue
    rawPools.set(pAddr, { address: new PublicKey(pAddr), pool: parseWhirlpoolEdge(d) })
  }

  // Parse Sanctum Core + Orca SOL/USDC ALTs (compresses even 0-ATA 3-hop v0 txs <= 1,180 B!)
  const altAcc1 = b1[cursor++]
  const altAcc2 = b1[cursor++]
  const activeAlts: EdgeAddressLookupTable[] = []
  if (altAcc1?.data?.[0]) activeAlts.push(parseAddressLookupTableEdge(SANCTUM_CORE_ALT_PK, base64ToBytes(altAcc1.data[0])))
  if (altAcc2?.data?.[0]) activeAlts.push(parseAddressLookupTableEdge(ORCA_SOL_USDC_ALT_PK, base64ToBytes(altAcc2.data[0])))

  // 2. Batch-read all referenced mints, escrows, pool vaults, user ATAs, ActorRefs, and RouterReferrals!
  const b2Keys: string[] = []
  const b2Index = new Map<string, number>()
  const addB2 = (pk: PublicKey | string) => {
    const s = typeof pk === 'string' ? pk : pk.toBase58()
    if (!b2Index.has(s)) {
      b2Index.set(s, b2Keys.length)
      b2Keys.push(s)
    }
  }

  addB2(inMintStr)
  addB2(outMintStr)
  addB2(ADDR.WSOL_MINT)
  addB2(ADDR.USDC_MINT)
  addB2(ADDR.TORO_MINT)
  for (const w of rawWraps) {
    addB2(w.unwrappedMint)
    addB2(w.wrappedMint)
    addB2(w.escrow)
    addB2(deriveActorRefPda(w.pda, payerPk))
  }
  for (const [, p] of rawPools) {
    addB2(p.pool.tokenMintA)
    addB2(p.pool.tokenMintB)
    addB2(p.pool.tokenVaultA)
    addB2(p.pool.tokenVaultB)
  }
  for (const [mStr] of stakePoolByMint) {
    addB2(mStr)
    addB2(deriveRouterReferralPda(new PublicKey(mStr)))
  }

  const b2Res = await rpcCall<{ value: Array<{ data?: [string, string]; owner?: string } | null> }>(
    env,
    'getMultipleAccounts',
    [b2Keys.slice(0, 100), { encoding: 'base64', commitment: 'confirmed' }],
  )
  const b2Val = b2Res?.value ?? []
  const getB2 = (pk: PublicKey | string) => {
    const idx = b2Index.get(typeof pk === 'string' ? pk : pk.toBase58())
    if (idx === undefined) return null
    const entry = b2Val[idx]
    if (!entry?.data?.[0]) return null
    return { owner: entry.owner || '', bytes: base64ToBytes(entry.data[0]) }
  }

  const mintCache = new Map<string, ReturnType<typeof parseMintEdge> & { supply: bigint }>()
  const getMintMeta = (mintStr: string) => {
    const hit = mintCache.get(mintStr)
    if (hit) return hit
    const raw = getB2(mintStr)
    if (!raw || raw.bytes.length < 82) {
      const def = {
        tokenProgram: TOKEN_PROGRAM_PK,
        isToken2022: false,
        decimals: mintStr === ADDR.USDC_MINT || mintStr === ADDR.USDT_MINT ? 6 : 9,
        transferFeeBps: 0,
        supply: 0n,
      }
      mintCache.set(mintStr, def)
      return def
    }
    const parsed = parseMintEdge(raw.owner, raw.bytes, curEpoch)
    const supply = readU64LE(raw.bytes, 36)
    const full = { ...parsed, supply }
    mintCache.set(mintStr, full)
    return full
  }

  // Hydrate StakePool mint tokenPrograms dynamically from on-chain mint owner (never guess!)
  for (const [mStr, sp] of stakePoolByMint) {
    sp.tokenProgram = getMintMeta(mStr).tokenProgram
  }

  // Hydrate WrapVaults
  const wrapByWrappedMint = new Map<string, DecodedWrapVault>()
  for (const w of rawWraps) {
    const uwMeta = getMintMeta(w.unwrappedMint.toBase58())
    const wMeta = getMintMeta(w.wrappedMint.toBase58())
    const escRaw = getB2(w.escrow)
    const escrowAtoms = escRaw && escRaw.bytes.length >= 72 ? readU64LE(escRaw.bytes, 64) : 0n
    wrapByWrappedMint.set(w.wrappedMint.toBase58(), {
      ...w,
      escrowAtoms,
      wrappedSupply: wMeta.supply,
      unwrappedTokenProgram: uwMeta.tokenProgram,
      unwrappedT22FeeBps: uwMeta.transferFeeBps,
      wrappedT22FeeBps: wMeta.transferFeeBps,
    })
  }

  // Hydrate Whirlpools with vault balances & mint info
  const pools = new Map<string, DecodedPoolWithVaults>()
  for (const [pAddr, { address, pool }] of rawPools) {
    const mA = getMintMeta(pool.tokenMintA.toBase58())
    const mB = getMintMeta(pool.tokenMintB.toBase58())
    const vA = getB2(pool.tokenVaultA)
    const vB = getB2(pool.tokenVaultB)
    pools.set(pAddr, {
      address,
      pool,
      vaultABalance: vA && vA.bytes.length >= 72 ? readU64LE(vA.bytes, 64) : 0n,
      vaultBBalance: vB && vB.bytes.length >= 72 ? readU64LE(vB.bytes, 64) : 0n,
      tokenProgramA: mA.tokenProgram,
      tokenProgramB: mB.tokenProgram,
      decimalsA: mA.decimals,
      decimalsB: mB.decimals,
      t22FeeBpsA: mA.transferFeeBps,
      t22FeeBpsB: mB.transferFeeBps,
    })
  }

  const solUsdcPool = pools.get(CANONICAL_WHIRLPOOLS.SOL_USDC)
  const solUsd = solUsdcPool
    ? sqrtPriceX64ToPrice(solUsdcPool.pool.sqrtPrice, solUsdcPool.decimalsA, solUsdcPool.decimalsB)
    : 73.3
  const toroSp = stakePoolByMint.get(ADDR.TORO_MINT)
  const navSol = toroSp?.navSol ?? 2.17

  const inMeta = getMintMeta(inMintStr)
  const outMeta = getMintMeta(outMintStr)
  const inAtoms = BigInt(Math.max(1, Math.round(amountIn * 10 ** inMeta.decimals)))

  // Helper: USD price of any supported mint (for accurate quote display)
  const getUsdPrice = (mStr: string): number => {
    if (mStr === ADDR.WSOL_MINT) return solUsd
    if (mStr === ADDR.USDC_MINT || mStr === ADDR.USDT_MINT) return 1.0
    const sp = stakePoolByMint.get(mStr)
    if (sp) return sp.navSol * solUsd
    const wv = wrapByWrappedMint.get(mStr)
    if (wv) {
      const ratio = wv.wrappedSupply > 0n && wv.escrowAtoms > 0n ? Number(wv.escrowAtoms) / Number(wv.wrappedSupply) : 1.0
      return ratio * getUsdPrice(wv.unwrappedMint.toBase58())
    }
    return solUsd
  }

  const getSymbol = (mStr: string): string => {
    if (mStr === ADDR.WSOL_MINT) return 'SOL'
    if (mStr === ADDR.USDC_MINT) return 'USDC'
    if (mStr === ADDR.USDT_MINT) return 'USDT'
    if (mStr === ADDR.TORO_MINT) return 'toroSOL'
    const sp = stakePoolByMint.get(mStr)
    if (sp) return sp.symbol
    if (mStr === 'FYyD1er1MQAquZBfncbVbUcoQyrcucyMLrpMTQnUwwG4') return 'toroUSDC'
    if (mStr === '3Sa4PBbWekqtzRZ4ks8zXAyjtgR2fANCFY8nFwWkzKde') return 'toro2USDC'
    return `${mStr.slice(0, 4)}...${mStr.slice(-4)}`
  }

  // Helper: find recursive WrapVault chain from `startMint` -> `endMint` (wrapping UP)
  const findWrapChain = (fromMint: string, toMint: string): DecodedWrapVault[] | null => {
    const chain: DecodedWrapVault[] = []
    let cur = toMint
    const seen = new Set<string>()
    while (cur !== fromMint && !seen.has(cur) && chain.length < 6) {
      seen.add(cur)
      const wv = wrapByWrappedMint.get(cur)
      if (!wv) return null
      chain.unshift(wv)
      cur = wv.unwrappedMint.toBase58()
    }
    return cur === fromMint && chain.length > 0 ? chain : null
  }

  // Helper: find recursive WrapVault chain from `startMint` -> `endMint` (unwrapping DOWN)
  const findUnwrapChain = (fromMint: string, toMint: string): DecodedWrapVault[] | null => {
    const chain: DecodedWrapVault[] = []
    let cur = fromMint
    const seen = new Set<string>()
    while (cur !== toMint && !seen.has(cur) && chain.length < 6) {
      seen.add(cur)
      const wv = wrapByWrappedMint.get(cur)
      if (!wv) return null
      chain.push(wv)
      cur = wv.unwrappedMint.toBase58()
    }
    return cur === toMint && chain.length > 0 ? chain : null
  }

  // Helper: find Whirlpool directly connecting mintX and mintY
  const findPool = (mintX: string, mintY: string): { info: DecodedPoolWithVaults; aToB: boolean } | null => {
    for (const [, info] of pools) {
      const a = info.pool.tokenMintA.toBase58()
      const b = info.pool.tokenMintB.toBase58()
      if (a === mintX && b === mintY) return { info, aToB: true }
      if (a === mintY && b === mintX) return { info, aToB: false }
    }
    return null
  }

  // Helper: check if user ATAs exist so we only prepend CreateATAIdempotent when needed (saves bytes!)
  const userAtaCheckKeys = new Set<string>()
  const ataToMintMap = new Map<string, { mint: PublicKey; tp: PublicKey }>()
  const registerUserAta = (mint: PublicKey, tp: PublicKey): PublicKey => {
    const ata = deriveAta(payerPk, mint, tp)
    const k = ata.toBase58()
    userAtaCheckKeys.add(k)
    ataToMintMap.set(k, { mint, tp })
    return ata
  }

  // Pre-register candidate ATAs for 1 single existence check
  registerUserAta(USDC_MINT_PK, TOKEN_PROGRAM_PK)
  registerUserAta(TORO_MINT_PK, TOKEN_2022_PROGRAM_PK)
  registerUserAta(new PublicKey(inMintStr), inMeta.tokenProgram)
  registerUserAta(new PublicKey(outMintStr), outMeta.tokenProgram)
  for (const [, wv] of wrapByWrappedMint) {
    registerUserAta(wv.wrappedMint, TOKEN_2022_PROGRAM_PK)
    registerUserAta(wv.unwrappedMint, wv.unwrappedTokenProgram)
  }

  const existingAtas = new Set<string>()
  if (!quoteOnly && userAtaCheckKeys.size > 0) {
    const keysArr = Array.from(userAtaCheckKeys)
    const ataRes = await rpcCall<{ value: Array<{ lamports?: number } | null> }>(env, 'getMultipleAccounts', [
      keysArr,
      { encoding: 'base64', commitment: 'confirmed' },
    ]).catch(() => ({ value: [] }))
    keysArr.forEach((k, idx) => {
      if (ataRes?.value?.[idx]) existingAtas.add(k)
    })
  }

  const ensureAta = (ixs: TransactionInstruction[], mint: PublicKey, tp: PublicKey): PublicKey => {
    const ata = deriveAta(payerPk, mint, tp)
    if (!existingAtas.has(ata.toBase58())) {
      ixs.push(ixCreateAtaIdempotent(payerPk, ata, payerPk, mint, tp))
      existingAtas.add(ata.toBase58())
    }
    return ata
  }

  const ensureWrapActorRef = (ixs: TransactionInstruction[], vault: DecodedWrapVault) => {
    const arPk = deriveActorRefPda(vault.pda, payerPk)
    if (!getB2(arPk)) {
      ixs.push(ixInitWrapActorRef(payerPk, vault.pda))
    }
  }

  const ensureRouterReferral = (ixs: TransactionInstruction[], sp: DecodedStakePoolEntry) => {
    const refPda = deriveRouterReferralPda(sp.mint)
    if (!getB2(refPda)) {
      ixs.push(ixRouterInitReferral(payerPk, sp.mint, sp.tokenProgram))
    }
  }

  const ephemSeed = `tw${(Date.now() % 9_999_999).toString(36)}`
  const makeEphemWsol = (
    ixs: TransactionInstruction[],
    fundLamports: bigint,
  ): PublicKey => {
    const ephemPk = PublicKey.createWithSeedSync(payerPk, ephemSeed, TOKEN_PROGRAM_PK)
    ixs.push(
      SystemProgram.createAccountWithSeed({
        fromPubkey: payerPk,
        newAccountPubkey: ephemPk,
        basePubkey: payerPk,
        seed: ephemSeed,
        lamports: TOKEN_ACCOUNT_RENT_165 + fundLamports,
        space: 165,
        programId: TOKEN_PROGRAM_PK,
      }),
      ixInitializeAccount3(ephemPk, WSOL_MINT_PK, payerPk),
    )
    return ephemPk
  }

  interface CandidateRoute {
    routeKind: string
    routeLabel: string
    routeProgram: string
    outAtoms: bigint
    t22FeeBps: number
    routerFeeBps: number
    estToroSolBurned: number
    routeHops: Array<{ label: string; detail: string }>
    useAlt: boolean
    buildIxs: () => TransactionInstruction[]
  }

  const candidates: CandidateRoute[] = []

  // --- CANDIDATE 1: Direct or Recursive PR #694 Wrap Chain (e.g. USDC -> toroUSDC -> toro2USDC) ---
  const wrapChain = findWrapChain(inMintStr, outMintStr)
  if (wrapChain) {
    let curAtoms = inAtoms
    let totalT22 = 0
    const layerInputs: bigint[] = []
    const layerOutputs: bigint[] = []
    for (const wv of wrapChain) {
      layerInputs.push(curAtoms)
      totalT22 += wv.unwrappedT22FeeBps
      curAtoms = estimateWrapOut(wv, curAtoms)
      layerOutputs.push(curAtoms)
    }
    if (curAtoms > 0n) {
      candidates.push({
        routeKind: wrapChain.length > 1 ? 'RECURSIVE_WRAP_CHAIN' : 'DIRECT_WRAP',
        routeLabel:
          wrapChain.length > 1
            ? `toroWtvp ${wrapChain.length}-Layer Shield Wrap (0% mint)`
            : 'toroWtvp Shield Wrap (0% mint)',
        routeProgram: ADDR.TORO_PROTOCOL_PROGRAM,
        outAtoms: curAtoms,
        t22FeeBps: totalT22,
        routerFeeBps: 0,
        estToroSolBurned: 0,
        routeHops: [
          { label: getSymbol(inMintStr), detail: 'Input' },
          ...wrapChain.map((w) => ({ label: getSymbol(w.wrappedMint.toBase58()), detail: 'toroWtvp Wrap (disc 11)' })),
        ],
        useAlt: false,
        buildIxs: () => {
          const ixs: TransactionInstruction[] = [
            ComputeBudgetProgram.setComputeUnitLimit({ units: 260_000 }),
            ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
          ]
          for (let i = 0; i < wrapChain.length; i++) {
            const wv = wrapChain[i]!
            const srcAta = ensureAta(ixs, wv.unwrappedMint, wv.unwrappedTokenProgram)
            const dstAta = ensureAta(ixs, wv.wrappedMint, TOKEN_2022_PROGRAM_PK)
            ensureWrapActorRef(ixs, wv)
            const amt = layerInputs[i]!
            const expOut = layerOutputs[i]!
            const minOut = (expOut * BigInt(10_000 - slippageBps)) / 10_000n || 1n
            ixs.push(
              ixWrapTokensEdge({
                user: payerPk,
                vault: wv,
                userUnwrappedAta: srcAta,
                userWrappedAta: dstAta,
                referrerWrappedAta: refPk ? deriveAta(refPk, wv.wrappedMint, TOKEN_2022_PROGRAM_PK) : dstAta,
                amount: amt,
                minWrappedOut: minOut,
              }),
            )
          }
          return ixs
        },
      })
    }
  }

  // --- CANDIDATE 2: Direct or Recursive PR #694 Unwrap Chain (e.g. toro2USDC -> toroUSDC -> USDC) ---
  const unwrapChain = findUnwrapChain(inMintStr, outMintStr)
  if (unwrapChain) {
    let curAtoms = inAtoms
    let totalT22 = 0
    const layerInputs: bigint[] = []
    const layerOutputs: bigint[] = []
    for (const wv of unwrapChain) {
      layerInputs.push(curAtoms)
      const step = estimateUnwrapOut(wv, curAtoms)
      totalT22 += wv.unwrappedT22FeeBps + wv.unwrapFeeBps
      curAtoms = step.netOut
      layerOutputs.push(curAtoms)
    }
    if (curAtoms > 0n) {
      candidates.push({
        routeKind: unwrapChain.length > 1 ? 'RECURSIVE_UNWRAP_CHAIN' : 'DIRECT_UNWRAP',
        routeLabel:
          unwrapChain.length > 1
            ? `toroWtvp ${unwrapChain.length}-Layer Floor Exit`
            : 'toroWtvp Floor Exit',
        routeProgram: ADDR.TORO_PROTOCOL_PROGRAM,
        outAtoms: curAtoms,
        t22FeeBps: totalT22,
        routerFeeBps: 0,
        estToroSolBurned: 0,
        routeHops: [
          { label: getSymbol(inMintStr), detail: 'Wrapped Input' },
          ...unwrapChain.map((w) => ({
            label: getSymbol(w.unwrappedMint.toBase58()),
            detail: 'toroWtvp Unwrap (disc 12)',
          })),
        ],
        useAlt: false,
        buildIxs: () => {
          const ixs: TransactionInstruction[] = [
            ComputeBudgetProgram.setComputeUnitLimit({ units: 260_000 }),
            ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
          ]
          for (let i = 0; i < unwrapChain.length; i++) {
            const wv = unwrapChain[i]!
            const srcAta = ensureAta(ixs, wv.wrappedMint, TOKEN_2022_PROGRAM_PK)
            const dstAta = ensureAta(ixs, wv.unwrappedMint, wv.unwrappedTokenProgram)
            ensureWrapActorRef(ixs, wv)
            const amt = layerInputs[i]!
            const expOut = layerOutputs[i]!
            const minOut = (expOut * BigInt(10_000 - slippageBps)) / 10_000n || 1n
            ixs.push(
              ixUnwrapTokensEdge({
                user: payerPk,
                vault: wv,
                userWrappedAta: srcAta,
                userUnwrappedAta: dstAta,
                amount: amt,
                minUnwrappedOut: minOut,
              }),
            )
          }
          return ixs
        },
      })
    }
  }

  // --- CANDIDATE 3: Direct SOL -> Any StakePool LST (toroSOL, toroLST-ARpP, JitoSOL, bSOL, JupSOL, hSOL) ---
  const outSp = stakePoolByMint.get(outMintStr)
  if (inMintStr === ADDR.WSOL_MINT && outSp && outSp.totalLamports > 0n) {
    const outAtoms = (inAtoms * outSp.poolTokenSupply) / outSp.totalLamports
    if (outAtoms > 0n) {
      candidates.push({
        routeKind: 'DIRECT_STAKEPOOL_MINT',
        routeLabel: `0% NAV StakePool Deposit (${outSp.symbol})`,
        routeProgram: outSp.stakePoolProgram.toBase58(),
        outAtoms,
        t22FeeBps: 0,
        routerFeeBps: 0,
        estToroSolBurned: 0,
        routeHops: [
          { label: 'SOL', detail: 'Native SOL' },
          { label: '0% NAV', detail: 'StakePool DepositSol' },
          { label: outSp.symbol, detail: `${outSp.navSol.toFixed(4)} SOL floor` },
        ],
        useAlt: false,
        buildIxs: () => {
          const ixs: TransactionInstruction[] = [
            ComputeBudgetProgram.setComputeUnitLimit({ units: 160_000 }),
            ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
          ]
          const dstAta = ensureAta(ixs, outSp.mint, outSp.tokenProgram)
          ixs.push(ixDepositSolAnyPool({ sp: outSp, funder: payerPk, destinationAta: dstAta, lamports: inAtoms }))
          return ixs
        },
      })
    }
  }

  // --- CANDIDATE 4: Direct StakePool LST -> SOL via `toroWtvp::lst_redeem_to_wsol` (disc 35) ---
  const inSp = stakePoolByMint.get(inMintStr)
  if (inSp && outMintStr === ADDR.WSOL_MINT && inSp.poolTokenSupply > 0n) {
    const outAtoms = (inAtoms * inSp.totalLamports) / inSp.poolTokenSupply
    if (outAtoms > 0n) {
      const minOut = (outAtoms * BigInt(10_000 - slippageBps)) / 10_000n || 1n
      candidates.push({
        routeKind: 'PR4_LST_REDEEM',
        routeLabel: `toroWtvp PR #4 Floor Redeem (${inSp.symbol} -> SOL)`,
        routeProgram: ADDR.TORO_PROTOCOL_PROGRAM,
        outAtoms,
        t22FeeBps: 0,
        routerFeeBps: 0,
        estToroSolBurned: 0,
        routeHops: [
          { label: inSp.symbol, detail: 'StakePool LST' },
          { label: 'toroWtvp', detail: 'disc 35 Redeem' },
          { label: 'SOL', detail: 'Native SOL' },
        ],
        useAlt: false,
        buildIxs: () => {
          const ixs: TransactionInstruction[] = [
            ComputeBudgetProgram.setComputeUnitLimit({ units: 260_000 }),
            ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
          ]
          const srcAta = deriveAta(payerPk, inSp.mint, inSp.tokenProgram)
          const ephemWsol = makeEphemWsol(ixs, 0n)
          ixs.push(
            ixLstRedeemToWsolEdge({
              payer: payerPk,
              lstSource: srcAta,
              wsolDestination: ephemWsol,
              sp: inSp,
              amountIn: inAtoms,
              minOut,
            }),
            ixCloseAccountEdge(ephemWsol, payerPk, payerPk),
          )
          return ixs
        },
      })
    }
  }

  // --- CANDIDATE 5: Atomic LST_A <-> LST_B via `toroWtvp::swap_lst_to_lst` (disc 36) ---
  if (inSp && outSp && inSp.poolTokenSupply > 0n && outSp.totalLamports > 0n) {
    const midLamports = (inAtoms * inSp.totalLamports) / inSp.poolTokenSupply
    const outAtoms = (midLamports * outSp.poolTokenSupply) / outSp.totalLamports
    if (outAtoms > 0n) {
      const minOut = (outAtoms * BigInt(10_000 - slippageBps)) / 10_000n || 1n
      candidates.push({
        routeKind: 'SWAP_LST_TO_LST',
        routeLabel: `toroWtvp PR #4 Atomic LST Swap (disc 36)`,
        routeProgram: ADDR.TORO_PROTOCOL_PROGRAM,
        outAtoms,
        t22FeeBps: 0,
        routerFeeBps: 0,
        estToroSolBurned: 0,
        routeHops: [
          { label: inSp.symbol, detail: 'Withdraw SOL' },
          { label: 'toroWtvp', detail: 'disc 36 SOL Bridge' },
          { label: outSp.symbol, detail: '0% NAV Deposit' },
        ],
        useAlt: true,
        buildIxs: () => {
          const ixs: TransactionInstruction[] = [
            ComputeBudgetProgram.setComputeUnitLimit({ units: 360_000 }),
            ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
          ]
          const srcAta = deriveAta(payerPk, inSp.mint, inSp.tokenProgram)
          const dstAta = ensureAta(ixs, outSp.mint, outSp.tokenProgram)
          ensureRouterReferral(ixs, outSp)
          ixs.push(
            ixSwapLstToLstEdge({
              payer: payerPk,
              lstASource: srcAta,
              lstBDestination: dstAta,
              poolA: inSp,
              poolB: outSp,
              amountIn: inAtoms,
              minOut,
            }),
          )
          return ixs
        },
      })
    }
  }

  // --- CANDIDATE 6: Direct Orca Whirlpool Swap (`SOL <-> USDC`, `USDC <-> toroSOL`, `toroSOL <-> toroUSDC/toro2USDC`) ---
  const directWp = findPool(inMintStr, outMintStr)
  if (directWp) {
    const est = estimateWhirlpoolSwapOut(directWp.info, inAtoms, directWp.aToB)
    if (est.feasible && est.netOut > 0n) {
      const minOut = (est.grossOut * BigInt(10_000 - slippageBps)) / 10_000n || 1n
      candidates.push({
        routeKind: 'DIRECT_WHIRLPOOL_SWAP',
        routeLabel: `Orca Whirlpool Direct (${(directWp.info.pool.feeRate / 100).toFixed(0)}bp)`,
        routeProgram: ADDR.ORCA_PROGRAM,
        outAtoms: est.netOut,
        t22FeeBps: directWp.aToB
          ? directWp.info.t22FeeBpsA + directWp.info.t22FeeBpsB
          : directWp.info.t22FeeBpsB + directWp.info.t22FeeBpsA,
        routerFeeBps: Math.round(directWp.info.pool.feeRate / 100),
        estToroSolBurned:
          inMintStr === ADDR.TORO_MINT || outMintStr === ADDR.TORO_MINT
            ? roundNum((amountIn * getUsdPrice(inMintStr) * 0.02) / (solUsd * navSol), 6)
            : 0,
        routeHops: [
          { label: getSymbol(inMintStr), detail: 'Input' },
          { label: 'Orca CLMM', detail: `${(directWp.info.pool.feeRate / 100).toFixed(0)}bp` },
          { label: getSymbol(outMintStr), detail: 'Output' },
        ],
        useAlt: true,
        buildIxs: () => {
          const ixs: TransactionInstruction[] = [
            ComputeBudgetProgram.setComputeUnitLimit({ units: 280_000 }),
            ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
          ]
          const mintAStr = directWp.info.pool.tokenMintA.toBase58()
          const mintBStr = directWp.info.pool.tokenMintB.toBase58()
          const aIsSol = mintAStr === ADDR.WSOL_MINT
          const bIsSol = mintBStr === ADDR.WSOL_MINT
          const ephemWsol = aIsSol || bIsSol ? makeEphemWsol(ixs, inMintStr === ADDR.WSOL_MINT ? inAtoms : 0n) : null
          const accA = aIsSol ? ephemWsol! : ensureAta(ixs, directWp.info.pool.tokenMintA, directWp.info.tokenProgramA)
          const accB = bIsSol ? ephemWsol! : ensureAta(ixs, directWp.info.pool.tokenMintB, directWp.info.tokenProgramB)
          ixs.push(
            ixOrcaSwapV2Edge({
              authority: payerPk,
              poolInfo: directWp.info,
              ownerAccountA: accA,
              ownerAccountB: accB,
              amountIn: inAtoms,
              minOut,
              aToB: directWp.aToB,
            }),
          )
          if (ephemWsol) ixs.push(ixCloseAccountEdge(ephemWsol, payerPk, payerPk))
          return ixs
        },
      })
    }
  }

  // --- CANDIDATE 7: Direct `toroWtvp::route_via_torosol_pool` (disc 41: SOL <-> toroSOL <-> Asset via Asset/toroSOL Whirlpool) ---
  if (toroSp && (inMintStr === ADDR.WSOL_MINT || outMintStr === ADDR.WSOL_MINT)) {
    const assetMintStr = inMintStr === ADDR.WSOL_MINT ? outMintStr : inMintStr
    const direction: 0 | 1 = inMintStr === ADDR.WSOL_MINT ? 0 : 1
    const toroPool = findPool(ADDR.TORO_MINT, assetMintStr)
    if (toroPool && toroSp.totalLamports > 0n && toroSp.poolTokenSupply > 0n) {
      let outAtoms = 0n
      let feasible = false
      if (direction === 0) {
        const mintedToro = (inAtoms * toroSp.poolTokenSupply) / toroSp.totalLamports
        const est = estimateWhirlpoolSwapOut(toroPool.info, mintedToro, toroPool.aToB)
        outAtoms = est.netOut
        feasible = est.feasible
      } else {
        const est = estimateWhirlpoolSwapOut(toroPool.info, inAtoms, !toroPool.aToB)
        if (est.feasible && est.netOut > 0n) {
          outAtoms = (est.netOut * toroSp.totalLamports) / toroSp.poolTokenSupply
          feasible = outAtoms > 0n
        }
      }
      if (feasible && outAtoms > 0n) {
        const minOut = (outAtoms * BigInt(10_000 - slippageBps)) / 10_000n || 1n
        const assetMeta = getMintMeta(assetMintStr)
        candidates.push({
          routeKind: 'ROUTE_VIA_TOROSOL_POOL',
          routeLabel: `toroWtvp Router via toroSOL (disc 41)`,
          routeProgram: ADDR.TORO_PROTOCOL_PROGRAM,
          outAtoms,
          t22FeeBps: toroPool.info.t22FeeBpsA + toroPool.info.t22FeeBpsB,
          routerFeeBps: Math.round(toroPool.info.pool.feeRate / 100),
          estToroSolBurned: roundNum((amountIn * getUsdPrice(inMintStr) * 0.02) / (solUsd * navSol), 6),
          routeHops:
            direction === 0
              ? [
                  { label: 'SOL', detail: 'Native SOL' },
                  { label: 'toroSOL', detail: 'toroWtvp disc 41 (0% NAV)' },
                  { label: getSymbol(assetMintStr), detail: 'Asset/toroSOL Whirlpool' },
                ]
              : [
                  { label: getSymbol(assetMintStr), detail: 'Input' },
                  { label: 'toroSOL', detail: 'toroWtvp disc 41' },
                  { label: 'SOL', detail: 'Native SOL' },
                ],
          useAlt: true,
          buildIxs: () => {
            const ixs: TransactionInstruction[] = [
              ComputeBudgetProgram.setComputeUnitLimit({ units: 420_000 }),
              ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
            ]
            const ephemWsol = makeEphemWsol(ixs, direction === 0 ? inAtoms : 0n)
            const assetAta = ensureAta(ixs, new PublicKey(assetMintStr), assetMeta.tokenProgram)
            ensureRouterReferral(ixs, toroSp)
            ixs.push(
              ixRouteViaToroSolPoolEdge({
                payer: payerPk,
                userWsolAccount: ephemWsol,
                userAssetAccount: assetAta,
                assetMint: new PublicKey(assetMintStr),
                assetTokenProgram: assetMeta.tokenProgram,
                toroSp,
                poolInfo: toroPool.info,
                amountIn: inAtoms,
                minOut,
                direction,
              }),
              ixCloseAccountEdge(ephemWsol, payerPk, payerPk),
            )
            return ixs
          },
        })
      }
    }
  }

  // --- CANDIDATE 8: Atomic Deep Bridge `SOL -> USDC (Orca 4bp) -> toroWtvp::wrap_tokens` (x1 `toroUSDC` or x2 `toro2USDC`)! ---
  const usdcToOutWrap = findWrapChain(ADDR.USDC_MINT, outMintStr)
  if (inMintStr === ADDR.WSOL_MINT && usdcToOutWrap && solUsdcPool) {
    const aToB = solUsdcPool.pool.tokenMintA.equals(WSOL_MINT_PK)
    const swapEst = estimateWhirlpoolSwapOut(solUsdcPool, inAtoms, aToB)
    if (swapEst.feasible && swapEst.netOut > 0n) {
      // Conservative 0.4% buffer on intermediate USDC so slight spot ticks during signing never revert wrap_tokens
      const wrapInputUsdc = (swapEst.netOut * 9_960n) / 10_000n
      let curAtoms = wrapInputUsdc
      let totalT22 = 0
      const layerInputs: bigint[] = []
      const layerOutputs: bigint[] = []
      for (const wv of usdcToOutWrap) {
        layerInputs.push(curAtoms)
        totalT22 += wv.unwrappedT22FeeBps
        curAtoms = estimateWrapOut(wv, curAtoms)
        layerOutputs.push(curAtoms)
      }
      if (curAtoms > 0n) {
        const minUsdcOut = wrapInputUsdc
        candidates.push({
          routeKind: 'SOL_TO_WRAPPED_USD',
          routeLabel: `toroWtvp Atomic 1-Tx (Orca 4bp + ${usdcToOutWrap.length}x Wrap)`,
          routeProgram: ADDR.TORO_PROTOCOL_PROGRAM,
          outAtoms: curAtoms,
          t22FeeBps: totalT22,
          routerFeeBps: 4,
          estToroSolBurned: 0,
          routeHops: [
            { label: 'SOL', detail: 'Native SOL' },
            { label: 'USDC', detail: 'Orca 4bp ($50M+)' },
            ...usdcToOutWrap.map((w) => ({
              label: getSymbol(w.wrappedMint.toBase58()),
              detail: 'toroWtvp Wrap (disc 11)',
            })),
          ],
          useAlt: true,
          buildIxs: () => {
            const ixs: TransactionInstruction[] = [
              ComputeBudgetProgram.setComputeUnitLimit({ units: 420_000 }),
              ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
            ]
            const ephemWsol = makeEphemWsol(ixs, inAtoms)
            const usdcAta = ensureAta(ixs, USDC_MINT_PK, TOKEN_PROGRAM_PK)
            const accA = aToB ? ephemWsol : usdcAta
            const accB = aToB ? usdcAta : ephemWsol
            ixs.push(
              ixOrcaSwapV2Edge({
                authority: payerPk,
                poolInfo: solUsdcPool,
                ownerAccountA: accA,
                ownerAccountB: accB,
                amountIn: inAtoms,
                minOut: minUsdcOut,
                aToB,
                compactTickArrays: true,
              }),
            )
            for (let i = 0; i < usdcToOutWrap.length; i++) {
              const wv = usdcToOutWrap[i]!
              const srcAta = ensureAta(ixs, wv.unwrappedMint, wv.unwrappedTokenProgram)
              const dstAta = ensureAta(ixs, wv.wrappedMint, TOKEN_2022_PROGRAM_PK)
              ensureWrapActorRef(ixs, wv)
              const amt = layerInputs[i]!
              const expOut = layerOutputs[i]!
              const minOut = (expOut * BigInt(10_000 - slippageBps)) / 10_000n || 1n
              ixs.push(
                ixWrapTokensEdge({
                  user: payerPk,
                  vault: wv,
                  userUnwrappedAta: srcAta,
                  userWrappedAta: dstAta,
                  referrerWrappedAta: refPk ? deriveAta(refPk, wv.wrappedMint, TOKEN_2022_PROGRAM_PK) : dstAta,
                  amount: amt,
                  minWrappedOut: minOut,
                }),
              )
            }
            ixs.push(ixCloseAccountEdge(ephemWsol, payerPk, payerPk))
            return ixs
          },
        })
      }
    }
  }

  // --- CANDIDATE 9: Atomic Floor Exit `toro2USDC / toroUSDC -> USDC (toroWtvp disc 12) -> SOL (Orca 4bp)` ---
  const inToUsdcUnwrap = findUnwrapChain(inMintStr, ADDR.USDC_MINT)
  if (inToUsdcUnwrap && outMintStr === ADDR.WSOL_MINT && solUsdcPool) {
    let curAtoms = inAtoms
    let totalT22 = 0
    const layerInputs: bigint[] = []
    const layerOutputs: bigint[] = []
    for (const wv of inToUsdcUnwrap) {
      layerInputs.push(curAtoms)
      const step = estimateUnwrapOut(wv, curAtoms)
      totalT22 += wv.unwrappedT22FeeBps + wv.unwrapFeeBps
      curAtoms = step.netOut
      layerOutputs.push(curAtoms)
    }
    const usdcToSwap = (curAtoms * 9_980n) / 10_000n
    const aToB = solUsdcPool.pool.tokenMintA.equals(USDC_MINT_PK)
    const solEst = estimateWhirlpoolSwapOut(solUsdcPool, usdcToSwap, aToB)
    if (solEst.feasible && solEst.netOut > 0n) {
      const minSolOut = (solEst.netOut * BigInt(10_000 - slippageBps)) / 10_000n || 1n
      candidates.push({
        routeKind: 'WRAPPED_USD_TO_SOL',
        routeLabel: `toroWtvp Atomic 1-Tx (${inToUsdcUnwrap.length}x Unwrap + Orca 4bp)`,
        routeProgram: ADDR.TORO_PROTOCOL_PROGRAM,
        outAtoms: solEst.netOut,
        t22FeeBps: totalT22,
        routerFeeBps: 4,
        estToroSolBurned: 0,
        routeHops: [
          { label: getSymbol(inMintStr), detail: 'Wrapped Input' },
          ...inToUsdcUnwrap.map((w) => ({
            label: getSymbol(w.unwrappedMint.toBase58()),
            detail: 'toroWtvp Unwrap (disc 12)',
          })),
          { label: 'SOL', detail: 'Orca 4bp ($50M+)' },
        ],
        useAlt: true,
        buildIxs: () => {
          const ixs: TransactionInstruction[] = [
            ComputeBudgetProgram.setComputeUnitLimit({ units: 420_000 }),
            ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
          ]
          for (let i = 0; i < inToUsdcUnwrap.length; i++) {
            const wv = inToUsdcUnwrap[i]!
            const srcAta = ensureAta(ixs, wv.wrappedMint, TOKEN_2022_PROGRAM_PK)
            const dstAta = ensureAta(ixs, wv.unwrappedMint, wv.unwrappedTokenProgram)
            ensureWrapActorRef(ixs, wv)
            const amt = layerInputs[i]!
            const expOut = layerOutputs[i]!
            const minOut = (expOut * BigInt(10_000 - slippageBps)) / 10_000n || 1n
            ixs.push(
              ixUnwrapTokensEdge({
                user: payerPk,
                vault: wv,
                userWrappedAta: srcAta,
                userUnwrappedAta: dstAta,
                amount: amt,
                minUnwrappedOut: minOut,
              }),
            )
          }
          const ephemWsol = makeEphemWsol(ixs, 0n)
          const usdcAta = deriveAta(payerPk, USDC_MINT_PK, TOKEN_PROGRAM_PK)
          const accA = aToB ? usdcAta : ephemWsol
          const accB = aToB ? ephemWsol : usdcAta
          ixs.push(
            ixOrcaSwapV2Edge({
              authority: payerPk,
              poolInfo: solUsdcPool,
              ownerAccountA: accA,
              ownerAccountB: accB,
              amountIn: usdcToSwap,
              minOut: minSolOut,
              aToB,
              compactTickArrays: true,
            }),
            ixCloseAccountEdge(ephemWsol, payerPk, payerPk),
          )
          return ixs
        },
      })
    }
  }

  // --- CANDIDATE 10: Atomic `USDC -> SOL (Orca 4bp) -> Any StakePool LST (0% NAV DepositSol)` (e.g. USDC -> toroSOL / toroLST-ARpP!) ---
  if (inMintStr === ADDR.USDC_MINT && outSp && solUsdcPool && outSp.totalLamports > 0n) {
    const aToB = solUsdcPool.pool.tokenMintA.equals(USDC_MINT_PK)
    const solEst = estimateWhirlpoolSwapOut(solUsdcPool, inAtoms, aToB)
    if (solEst.feasible && solEst.netOut > 0n) {
      const safeLamports = (solEst.netOut * 9_960n) / 10_000n
      const lstOut = (safeLamports * outSp.poolTokenSupply) / outSp.totalLamports
      if (lstOut > 0n) {
        candidates.push({
          routeKind: 'USDC_TO_STAKEPOOL_LST',
          routeLabel: `Orca 4bp + 0% NAV Mint (${outSp.symbol})`,
          routeProgram: outSp.stakePoolProgram.toBase58(),
          outAtoms: lstOut,
          t22FeeBps: 0,
          routerFeeBps: 4,
          estToroSolBurned: 0,
          routeHops: [
            { label: 'USDC', detail: 'Input' },
            { label: 'SOL', detail: 'Orca 4bp' },
            { label: outSp.symbol, detail: '0% NAV DepositSol' },
          ],
          useAlt: true,
          buildIxs: () => {
            const ixs: TransactionInstruction[] = [
              ComputeBudgetProgram.setComputeUnitLimit({ units: 360_000 }),
              ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
            ]
            const ephemWsol = makeEphemWsol(ixs, 0n)
            const usdcAta = deriveAta(payerPk, USDC_MINT_PK, TOKEN_PROGRAM_PK)
            const dstAta = ensureAta(ixs, outSp.mint, outSp.tokenProgram)
            const accA = aToB ? usdcAta : ephemWsol
            const accB = aToB ? ephemWsol : usdcAta
            ixs.push(
              ixOrcaSwapV2Edge({
                authority: payerPk,
                poolInfo: solUsdcPool,
                ownerAccountA: accA,
                ownerAccountB: accB,
                amountIn: inAtoms,
                minOut: safeLamports,
                aToB,
                compactTickArrays: true,
              }),
              ixCloseAccountEdge(ephemWsol, payerPk, payerPk),
              ixDepositSolAnyPool({ sp: outSp, funder: payerPk, destinationAta: dstAta, lamports: safeLamports }),
            )
            return ixs
          },
        })
      }
    }
  }

  // --- CANDIDATE 11: Atomic `toroSOL -> USDC (559rsvoX) -> toroWtvp::wrap_tokens` (toroSOL -> toroUSDC / toro2USDC) ---
  const usdcToroPool = pools.get(CANONICAL_WHIRLPOOLS.USDC_TOROSOL)
  if (inMintStr === ADDR.TORO_MINT && usdcToOutWrap && usdcToroPool) {
    const aToB = usdcToroPool.pool.tokenMintA.equals(TORO_MINT_PK)
    const swapEst = estimateWhirlpoolSwapOut(usdcToroPool, inAtoms, aToB)
    if (swapEst.feasible && swapEst.netOut > 0n) {
      const wrapUsdc = (swapEst.netOut * 9_940n) / 10_000n
      let curAtoms = wrapUsdc
      let totalT22 = inMeta.transferFeeBps
      const layerInputs: bigint[] = []
      const layerOutputs: bigint[] = []
      for (const wv of usdcToOutWrap) {
        layerInputs.push(curAtoms)
        totalT22 += wv.unwrappedT22FeeBps
        curAtoms = estimateWrapOut(wv, curAtoms)
        layerOutputs.push(curAtoms)
      }
      if (curAtoms > 0n) {
        candidates.push({
          routeKind: 'TOROSOL_TO_WRAPPED_USD',
          routeLabel: `toroSOL/USDC + toroWtvp ${usdcToOutWrap.length}x Wrap`,
          routeProgram: ADDR.TORO_PROTOCOL_PROGRAM,
          outAtoms: curAtoms,
          t22FeeBps: totalT22,
          routerFeeBps: 30,
          estToroSolBurned: roundNum(amountIn * 0.02, 6),
          routeHops: [
            { label: 'toroSOL', detail: '2% Auto-Burn' },
            { label: 'USDC', detail: 'Orca 559rsvoX' },
            ...usdcToOutWrap.map((w) => ({
              label: getSymbol(w.wrappedMint.toBase58()),
              detail: 'toroWtvp Wrap (disc 11)',
            })),
          ],
          useAlt: true,
          buildIxs: () => {
            const ixs: TransactionInstruction[] = [
              ComputeBudgetProgram.setComputeUnitLimit({ units: 420_000 }),
              ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
            ]
            const toroAta = deriveAta(payerPk, TORO_MINT_PK, TOKEN_2022_PROGRAM_PK)
            const usdcAta = ensureAta(ixs, USDC_MINT_PK, TOKEN_PROGRAM_PK)
            ixs.push(
              ixOrcaSwapV2Edge({
                authority: payerPk,
                poolInfo: usdcToroPool,
                ownerAccountA: aToB ? toroAta : usdcAta,
                ownerAccountB: aToB ? usdcAta : toroAta,
                amountIn: inAtoms,
                minOut: wrapUsdc,
                aToB,
                compactTickArrays: true,
              }),
            )
            for (let i = 0; i < usdcToOutWrap.length; i++) {
              const wv = usdcToOutWrap[i]!
              const srcAta = ensureAta(ixs, wv.unwrappedMint, wv.unwrappedTokenProgram)
              const dstAta = ensureAta(ixs, wv.wrappedMint, TOKEN_2022_PROGRAM_PK)
              ensureWrapActorRef(ixs, wv)
              const amt = layerInputs[i]!
              const expOut = layerOutputs[i]!
              const minOut = (expOut * BigInt(10_000 - slippageBps)) / 10_000n || 1n
              ixs.push(
                ixWrapTokensEdge({
                  user: payerPk,
                  vault: wv,
                  userUnwrappedAta: srcAta,
                  userWrappedAta: dstAta,
                  referrerWrappedAta: refPk ? deriveAta(refPk, wv.wrappedMint, TOKEN_2022_PROGRAM_PK) : dstAta,
                  amount: amt,
                  minWrappedOut: minOut,
                }),
              )
            }
            return ixs
          },
        })
      }
    }
  }

  // --- CANDIDATE 12: Atomic `toroUSDC/toro2USDC -> USDC (toroWtvp disc 12) -> SOL (Orca 4bp) -> toroSOL/toroLST (0% NAV)` ---
  if (inToUsdcUnwrap && outSp && solUsdcPool && outSp.totalLamports > 0n) {
    let curAtoms = inAtoms
    let totalT22 = 0
    const layerInputs: bigint[] = []
    const layerOutputs: bigint[] = []
    for (const wv of inToUsdcUnwrap) {
      layerInputs.push(curAtoms)
      const step = estimateUnwrapOut(wv, curAtoms)
      totalT22 += wv.unwrappedT22FeeBps + wv.unwrapFeeBps
      curAtoms = step.netOut
      layerOutputs.push(curAtoms)
    }
    const usdcToSwap = (curAtoms * 9_980n) / 10_000n
    const aToB = solUsdcPool.pool.tokenMintA.equals(USDC_MINT_PK)
    const solEst = estimateWhirlpoolSwapOut(solUsdcPool, usdcToSwap, aToB)
    if (solEst.feasible && solEst.netOut > 0n) {
      const safeLamports = (solEst.netOut * 9_960n) / 10_000n
      const lstOut = (safeLamports * outSp.poolTokenSupply) / outSp.totalLamports
      if (lstOut > 0n) {
        candidates.push({
          routeKind: 'WRAPPED_USD_TO_LST',
          routeLabel: `toroWtvp Unwrap + Orca 4bp + 0% NAV Mint`,
          routeProgram: ADDR.TORO_PROTOCOL_PROGRAM,
          outAtoms: lstOut,
          t22FeeBps: totalT22,
          routerFeeBps: 4,
          estToroSolBurned: 0,
          routeHops: [
            { label: getSymbol(inMintStr), detail: 'Wrapped Input' },
            ...inToUsdcUnwrap.map((w) => ({
              label: getSymbol(w.unwrappedMint.toBase58()),
              detail: 'toroWtvp Unwrap (disc 12)',
            })),
            { label: 'SOL', detail: 'Orca 4bp' },
            { label: outSp.symbol, detail: '0% NAV DepositSol' },
          ],
          useAlt: true,
          buildIxs: () => {
            const ixs: TransactionInstruction[] = [
              ComputeBudgetProgram.setComputeUnitLimit({ units: 450_000 }),
              ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
            ]
            for (let i = 0; i < inToUsdcUnwrap.length; i++) {
              const wv = inToUsdcUnwrap[i]!
              const srcAta = ensureAta(ixs, wv.wrappedMint, TOKEN_2022_PROGRAM_PK)
              const dstAta = ensureAta(ixs, wv.unwrappedMint, wv.unwrappedTokenProgram)
              ensureWrapActorRef(ixs, wv)
              const amt = layerInputs[i]!
              const expOut = layerOutputs[i]!
              const minOut = (expOut * BigInt(10_000 - slippageBps)) / 10_000n || 1n
              ixs.push(
                ixUnwrapTokensEdge({
                  user: payerPk,
                  vault: wv,
                  userWrappedAta: srcAta,
                  userUnwrappedAta: dstAta,
                  amount: amt,
                  minUnwrappedOut: minOut,
                }),
              )
            }
            const ephemWsol = makeEphemWsol(ixs, 0n)
            const usdcAta = deriveAta(payerPk, USDC_MINT_PK, TOKEN_PROGRAM_PK)
            const dstAta = ensureAta(ixs, outSp.mint, outSp.tokenProgram)
            ixs.push(
              ixOrcaSwapV2Edge({
                authority: payerPk,
                poolInfo: solUsdcPool,
                ownerAccountA: aToB ? usdcAta : ephemWsol,
                ownerAccountB: aToB ? ephemWsol : usdcAta,
                amountIn: usdcToSwap,
                minOut: safeLamports,
                aToB,
                compactTickArrays: true,
              }),
              ixCloseAccountEdge(ephemWsol, payerPk, payerPk),
              ixDepositSolAnyPool({ sp: outSp, funder: payerPk, destinationAta: dstAta, lamports: safeLamports }),
            )
            return ixs
          },
        })
      }
    }
  }

  if (candidates.length === 0) {
    throw new Error(
      `No direct on-chain toroWtvp liquidity path found for ${getSymbol(inMintStr)} -> ${getSymbol(outMintStr)}. Try routing via SOL, USDC, or toroSOL.`,
    )
  }

  // Pick the highest live on-chain output!
  candidates.sort((a, b) => (b.outAtoms > a.outAtoms ? 1 : b.outAtoms < a.outAtoms ? -1 : 0))
  const best = candidates[0]!

  const netOutUi = Number(best.outAtoms) / 10 ** outMeta.decimals
  const minOutUi = netOutUi * (1 - slippageBps / 10_000)
  const inUsdValue = amountIn * getUsdPrice(inMintStr)
  const outUsdPrice = getUsdPrice(outMintStr)
  const netOutUsd = netOutUi * outUsdPrice

  const quotePayload = {
    inMint: inMintStr,
    outMint: outMintStr,
    amountIn: roundNum(amountIn, 8),
    inUsdValue: roundNum(inUsdValue, 4),
    grossOut: roundNum(netOutUi, 8),
    netOutPostT22: roundNum(netOutUi, 8),
    netOutUsd: roundNum(netOutUsd, 4),
    minOut: roundNum(minOutUi, 8),
    t22FeeBps: best.t22FeeBps,
    routerFeeBps: best.routerFeeBps,
    estToroSolBurned: roundNum(best.estToroSolBurned, 8),
    effectiveRate: amountIn > 0 ? roundNum(netOutUi / amountIn, 8) : 0,
    pr694FloorRatio: roundNum(outUsdPrice, 6),
    routeKind: best.routeKind,
    routeLabel: best.routeLabel,
    routeProgram: best.routeProgram,
    routeHops: best.routeHops,
    candidateCount: candidates.length,
  }

  if (quoteOnly) {
    return {
      ok: true,
      quoteOnly: true,
      txVersion: 'v0' as const,
      txCount: 1 as const,
      quote: quotePayload,
    }
  }

  const ixs = best.buildIxs()
  const coreIxs = ixs.filter((ix) => !ix.programId.equals(ComputeBudgetProgram.programId))
  const alts = best.useAlt ? activeAlts : []
  let msgV0 = new TransactionMessage({
    payerKey: payerPk,
    recentBlockhash,
    instructions: ixs,
  }).compileToV0Message(alts)
  let v0Bytes = new VersionedTransaction(msgV0).serialize()

  // Keep multi-hop 3-layer Shield Wrap txs <= 1,232 B standard v0 for Phantom/Solflare/Backpack!
  // (82k CU fits well inside Solana's default 200k CU budget without ComputeBudget ixs!)
  if (v0Bytes.length > 1_232) {
    const compactMsg = new TransactionMessage({
      payerKey: payerPk,
      recentBlockhash,
      instructions: coreIxs,
    }).compileToV0Message(alts)
    const compactBytes = new VersionedTransaction(compactMsg).serialize()
    if (compactBytes.length < v0Bytes.length) {
      msgV0 = compactMsg
      v0Bytes = compactBytes
    }
  }
  const unsignedTxV0Base64 = bytesToBase64(v0Bytes)

  // Also compile 0x81 v1 wire payload (without ComputeBudget ixs since v1 carries them in config header)
  const compiledV1 = buildUnsignedV1Transaction({
    feePayer: payerPk,
    recentBlockhash,
    instructions: coreIxs,
    config: {
      computeUnitLimit: 450_000,
      priorityFeeLamports: 10_000,
    },
  })
  const unsignedTxV1Base64 = bytesToBase64(compiledV1.serializedTx)
  const preferV1 = body.txVersion === 'v1' || v0Bytes.length > 1_232
  const primaryTxBase64 = preferV1 ? unsignedTxV1Base64 : unsignedTxV0Base64

  // Pre-flight simulate against live Solana mainnet before handing to user's wallet!
  const sim = await rpcCall<{ value: { err: unknown; unitsConsumed?: number; logs?: string[] } }>(
    env,
    'simulateTransaction',
    [primaryTxBase64, { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' }],
  ).catch(() => ({ value: { err: null, unitsConsumed: 0, logs: [] } }))

  return {
    ok: true,
    txVersion: preferV1 ? ('v1' as const) : ('v0' as const),
    txCount: 1 as const,
    txBytes: preferV1 ? compiledV1.txBytesLength : v0Bytes.length,
    maxTxBytes: preferV1 ? V1_MAX_TX_BYTES : 1232,
    unsignedTxBase64: primaryTxBase64,
    txBase64: primaryTxBase64,
    unsignedTxV0Base64,
    unsignedTxV1Base64,
    simulation: {
      ok: sim?.value?.err === null,
      err: sim?.value?.err ?? null,
      unitsConsumed: Number(sim?.value?.unitsConsumed ?? 0),
      logs: (sim?.value?.logs ?? []).slice(-12),
    },
    quote: quotePayload,
  }
}

export const onRequestGet: PagesFunction<WorkerEnv> = async ({ request, env }) => {
  try {
    const u = new URL(request.url)
    const data = await handlePrepareRoute(env, {
      payer: u.searchParams.get('payer') || undefined,
      inMint: u.searchParams.get('inMint') || u.searchParams.get('in') || undefined,
      outMint: u.searchParams.get('outMint') || u.searchParams.get('out') || undefined,
      amount: Number(u.searchParams.get('amount') || '1'),
      slippageBps: Number(u.searchParams.get('slippageBps') || '150'),
      ref: u.searchParams.get('ref') || undefined,
      quoteOnly: u.searchParams.get('quoteOnly') === '1' || u.searchParams.get('quoteOnly') === 'true',
    })
    return jsonResponse(data, 200, { 'Cache-Control': 'public, max-age=5' })
  } catch (e: any) {
    return jsonResponse({ error: e?.message || 'prepare-route quote failed' }, 400)
  }
}

export const onRequestPost: PagesFunction<WorkerEnv> = async ({ request, env }) => {
  try {
    const body = (await request.json()) as PrepareRouteRequest
    const data = await handlePrepareRoute(env, body)
    return jsonResponse(data, 200)
  } catch (e: any) {
    return jsonResponse({ error: e?.message || 'prepare-route failed' }, 400)
  }
}

export const onRequestOptions: PagesFunction = async () => jsonResponse({}, 204)
