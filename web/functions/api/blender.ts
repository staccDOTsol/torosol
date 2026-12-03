// Live Solana Mainnet BlenderVaults read + unsigned deposit/withdraw tx builder
// Bit-exact Anchor v2 1-byte discriminators (deposit=5, withdraw=6) matching staccDOTsol/blender-vaults
// 100% non-custodial, 0 KV writes, strict Solana Mainnet only.

import { PublicKey, Transaction, TransactionInstruction } from './_sol'
import {
  base64ToBytes,
  bytesToBase64,
  deriveAta,
  ixCreateAtaIdempotent,
  jsonResponse,
  readU64LE,
  rpcCall,
  type WorkerEnv,
} from './_shared'
import {
  BLENDER_MAINNET_ACCOUNTS,
  BLENDER_VAULTS_PROGRAM_ID,
  BLENDER_VENUE_PROGRAM_ID,
  previewDeposit,
  previewRedeem,
} from '../../src/lib/blenderInteropMath'

const ANCHOR_DISC_SIZE = 8
const BLENDER_VAULT_PAYLOAD_SIZE = 800

const VAULT_OFF = {
  venueProgram: 64,
  venueMarket: 96,
  quoteMint: 160,
  baseMint: 192,
  shareMint: 224,
  quoteVault: 256,
  baseVault: 288,
  shortPool: 320,
  shortReceiptVault: 352,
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
  withdrawFeeBps: 764,
  lastNetDeltaBps: 780,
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
  quoteTokenProgram: PublicKey
  baseTokenProgram: PublicKey
  shareTokenProgram: PublicKey
  vaultId: bigint
  totalShares: bigint
  lastNavQuote: bigint
  cumulativeRebalances?: bigint
  targetLeverageBps?: number
  withdrawFeeBps: number
  lastNetDeltaBps?: number
  quoteDecimals: number
  baseDecimals: number
  shareDecimals: number
  depositsPaused: boolean
}

function readPubkeyAt(bytes: Uint8Array, offset: number): PublicKey {
  return new PublicKey(bytes.subarray(offset, offset + 32))
}

function readU16At(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! | (bytes[offset + 1]! << 8)
}

function readI16At(bytes: Uint8Array, offset: number): number {
  const u = readU16At(bytes, offset)
  return u >= 0x8000 ? u - 0x10000 : u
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

function encodeDiscU64U64(disc: number, a: bigint, b: bigint): Uint8Array {
  const buf = new Uint8Array(17)
  buf[0] = disc & 0xff
  const dv = new DataView(buf.buffer)
  dv.setBigUint64(1, a, true)
  dv.setBigUint64(9, b, true)
  return buf
}

export function decodeMainnetBlenderVault(address: PublicKey, rawAccountBytes: Uint8Array): DecodedMainnetBlenderVault {
  if (rawAccountBytes.length < ANCHOR_DISC_SIZE + BLENDER_VAULT_PAYLOAD_SIZE) {
    throw new Error(`Invalid BlenderVault account length: ${rawAccountBytes.length}`)
  }
  const p = rawAccountBytes.subarray(ANCHOR_DISC_SIZE)
  return {
    address,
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
    quoteTokenProgram: readPubkeyAt(p, VAULT_OFF.quoteTokenProgram),
    baseTokenProgram: readPubkeyAt(p, VAULT_OFF.baseTokenProgram),
    shareTokenProgram: readPubkeyAt(p, VAULT_OFF.shareTokenProgram),
    vaultId: readU64LE(p, VAULT_OFF.vaultId),
    totalShares: readU64LE(p, VAULT_OFF.totalShares),
    lastNavQuote: readU64LE(p, VAULT_OFF.lastNavQuote),
    cumulativeRebalances: readU64LE(p, VAULT_OFF.cumulativeRebalances),
    targetLeverageBps: readU32At(p, VAULT_OFF.targetLeverageBps),
    withdrawFeeBps: readU16At(p, VAULT_OFF.withdrawFeeBps),
    lastNetDeltaBps: readI16At(p, VAULT_OFF.lastNetDeltaBps),
    quoteDecimals: p[VAULT_OFF.quoteDecimals]!,
    baseDecimals: p[VAULT_OFF.baseDecimals]!,
    shareDecimals: p[VAULT_OFF.shareDecimals]!,
    depositsPaused: p[VAULT_OFF.depositsPaused]! !== 0,
  }
}

export function buildBlenderDepositIx(args: {
  depositor: PublicKey
  vault: DecodedMainnetBlenderVault
  depositorQuoteAccount: PublicKey
  depositorShareAccount: PublicKey
  quoteIn: bigint
  minSharesOut: bigint
  programId?: PublicKey
}): TransactionInstruction {
  const programId = args.programId ?? new PublicKey(BLENDER_VAULTS_PROGRAM_ID)
  const v = args.vault
  return new TransactionInstruction({
    programId,
    keys: [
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
    ],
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

export async function handleGetBlenderVault(env: WorkerEnv, walletStr?: string | null) {
  const vaultPk = new PublicKey(BLENDER_MAINNET_ACCOUNTS.vault)
  const vaultAcc = await rpcCall<{ value: { data?: [string, string] } | null }>(env, 'getAccountInfo', [
    vaultPk.toBase58(),
    { encoding: 'base64', commitment: 'confirmed' },
  ])
  const vaultRaw = vaultAcc?.value?.data?.[0]
  if (!vaultRaw) throw new Error('Mainnet BlenderVault account not found')
  const vault = decodeMainnetBlenderVault(vaultPk, base64ToBytes(vaultRaw))

  const keysToFetch = [
    vault.quoteVault.toBase58(),
    vault.venueMarket.toBase58(),
    vault.shortPool.toBase58(),
    BLENDER_MAINNET_ACCOUNTS.binaryMarket,
  ]
  let walletPk: PublicKey | null = null
  let walletQuoteAta: PublicKey | null = null
  let walletShareAta: PublicKey | null = null
  let walletShortAta: PublicKey | null = null

  if (walletStr && walletStr.trim().length >= 32) {
    walletPk = new PublicKey(walletStr.trim())
    walletQuoteAta = deriveAta(walletPk, vault.quoteMint, vault.quoteTokenProgram)
    walletShareAta = deriveAta(walletPk, vault.shareMint, vault.shareTokenProgram)
    walletShortAta = deriveAta(
      walletPk,
      new PublicKey(BLENDER_MAINNET_ACCOUNTS.shortShareMint),
      vault.shareTokenProgram,
    )
    keysToFetch.push(walletQuoteAta.toBase58(), walletShareAta.toBase58(), walletShortAta.toBase58())
  }

  const multiRes = await rpcCall<{ value: Array<{ data?: [string, string] } | null> }>(env, 'getMultipleAccounts', [
    keysToFetch,
    { encoding: 'base64', commitment: 'confirmed' },
  ])
  const quoteVaultRaw = readSplTokenBalance(multiRes?.value?.[0]?.data?.[0])
  const totalAssetsRaw = vault.lastNavQuote > quoteVaultRaw ? vault.lastNavQuote : quoteVaultRaw
  const quoteScale = 10 ** vault.quoteDecimals
  const shareScale = 10 ** vault.shareDecimals

  const oneShareRaw = BigInt(shareScale)
  const sharePriceQuoteRaw = previewRedeem(oneShareRaw, totalAssetsRaw, vault.totalShares)
  const sharePriceUsdc = Number(sharePriceQuoteRaw) / quoteScale

  // Live on-chain VenueMarket (FwX2X3...) oracle price & funding rate
  let oraclePriceUsd: number | null = null
  let oracleAgeSecs: number | null = null
  let fundingBpsPerDay: number | null = null
  const venueRawB64 = multiRes?.value?.[1]?.data?.[0]
  if (venueRawB64) {
    const venueBytes = base64ToBytes(venueRawB64)
    if (venueBytes.length >= ANCHOR_DISC_SIZE + 456) {
      const mp = venueBytes.subarray(ANCHOR_DISC_SIZE)
      const oracleE6 = Number(readU64LE(mp, 288))
      if (oracleE6 > 0) oraclePriceUsd = Number((oracleE6 / 1e6).toFixed(6))
      const lastOracleTs = Number(readI64LE(mp, 304))
      if (lastOracleTs > 0) oracleAgeSecs = Math.max(0, Math.floor(Date.now() / 1000) - lastOracleTs)
      fundingBpsPerDay = Number(readI64LE(mp, 320))
    }
  }

  // Live on-chain ShortPool (Gnsbrq...) NAV & leverage
  let shortPoolNavUsdc = 0
  let shortPoolLeverageX = 3
  const shortRawB64 = multiRes?.value?.[2]?.data?.[0]
  if (shortRawB64) {
    const shortBytes = base64ToBytes(shortRawB64)
    if (shortBytes.length >= ANCHOR_DISC_SIZE + 400) {
      const sp = shortBytes.subarray(ANCHOR_DISC_SIZE)
      shortPoolNavUsdc = Number(readU64LE(sp, 336)) / 1e6
      const levBps = readU32At(sp, 360)
      if (levBps > 0) shortPoolLeverageX = levBps / 10_000
    }
  }

  // Live on-chain BinaryMarket #1 (HnmDxS...) unit collateral & supply
  let binaryUnitUsdc = 1
  let binaryCirculation = 0
  let binarySettled = false
  const binRawB64 = multiRes?.value?.[3]?.data?.[0]
  if (binRawB64) {
    const binBytes = base64ToBytes(binRawB64)
    if (binBytes.length >= ANCHOR_DISC_SIZE + 496) {
      const bp = binBytes.subarray(ANCHOR_DISC_SIZE)
      const unitRaw = Number(readU64LE(bp, 360))
      if (unitRaw > 0) binaryUnitUsdc = unitRaw / 1e6
      binaryCirculation = Number(readU64LE(bp, 368))
      binarySettled = bp[486]! !== 0
    }
  }

  const walletUsdcRaw = walletPk ? readSplTokenBalance(multiRes?.value?.[4]?.data?.[0]) : 0n
  const walletShareRaw = walletPk ? readSplTokenBalance(multiRes?.value?.[5]?.data?.[0]) : 0n
  const walletShortRaw = walletPk ? readSplTokenBalance(multiRes?.value?.[6]?.data?.[0]) : 0n

  return {
    ok: true,
    kvWrites: 0,
    cluster: 'mainnet-beta' as const,
    programId: BLENDER_VAULTS_PROGRAM_ID,
    vault: vault.address.toBase58(),
    shareMint: vault.shareMint.toBase58(),
    quoteMint: vault.quoteMint.toBase58(),
    baseMint: vault.baseMint.toBase58(),
    quoteSymbol: 'USDC',
    shareSymbol: 'bVAULT',
    quoteDecimals: vault.quoteDecimals,
    shareDecimals: vault.shareDecimals,
    totalSharesRaw: vault.totalShares.toString(),
    totalShares: Number(vault.totalShares) / shareScale,
    totalAssetsUsdc: Number(totalAssetsRaw) / quoteScale,
    sharePriceUsdc: Number(sharePriceUsdc.toFixed(6)),
    withdrawFeeBps: vault.withdrawFeeBps,
    depositsPaused: vault.depositsPaused,
    netDeltaBps: vault.lastNetDeltaBps ?? 0,
    cumulativeRebalances: Number(vault.cumulativeRebalances ?? 0n),
    targetLeverageX: vault.targetLeverageBps ? vault.targetLeverageBps / 10_000 : 3,
    oraclePriceUsd,
    oracleAgeSecs,
    fundingBpsPerDay,
    shortPoolNavUsdc,
    shortPoolLeverageX,
    binaryUnitUsdc,
    binaryCirculation,
    binarySettled,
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
  const vaultPk = new PublicKey(BLENDER_MAINNET_ACCOUNTS.vault)

  const [vaultAcc, bhRes] = await Promise.all([
    rpcCall<{ value: { data?: [string, string] } | null }>(env, 'getAccountInfo', [
      vaultPk.toBase58(),
      { encoding: 'base64', commitment: 'confirmed' },
    ]),
    rpcCall<{ value: { blockhash: string } }>(env, 'getLatestBlockhash', [{ commitment: 'confirmed' }]),
  ])

  const vaultRaw = vaultAcc?.value?.data?.[0]
  if (!vaultRaw) throw new Error('Mainnet BlenderVault account not found')
  const vault = decodeMainnetBlenderVault(vaultPk, base64ToBytes(vaultRaw))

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

  const simErr = sim?.value?.err ?? null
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

export const onRequestGetVault: PagesFunction<WorkerEnv> = async ({ request, env }) => {
  try {
    const url = new URL(request.url)
    const wallet = url.searchParams.get('wallet')
    const data = await handleGetBlenderVault(env, wallet)
    return jsonResponse(data, 200, { 'Cache-Control': 'no-store' })
  } catch (e: any) {
    return jsonResponse({ ok: false, error: e?.message || 'Failed to load mainnet BlenderVault' }, 400)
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
    }
    const data = await handlePrepareBlenderTx(env, body)
    return jsonResponse(data, 200, { 'Cache-Control': 'no-store' })
  } catch (e: any) {
    return jsonResponse({ ok: false, error: e?.message || 'Failed to prepare BlenderVault tx' }, 400)
  }
}

export const onRequestOptions: PagesFunction = async () => jsonResponse({}, 204)
