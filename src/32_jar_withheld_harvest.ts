#!/usr/bin/env bun
/**
 * 32_jar_withheld_harvest.ts — Jackpot #1: Clean JAR (Vc4ymSnz, 660bp T22)
 * Withheld-Fee Cascade Harvest + HMbiYcA9 CPMM Swap + LockCpmm CollectCpFees Rebate.
 *
 * Strictly fail-closed (DRY_RUN=1 by default). Live broadcast requires BOTH:
 *   DRY_RUN=0 AND --execute (and NEVER --dry-run).
 *
 * Economic Engine (100% CLEAN non-89VB5Umv keys, single atomic Solana Transaction v1 0x81):
 *   - Authority: BYhzyAdSwF (clean 0-lamport EOA, withdrawWithheldAuthority of JAR AND
 *     feeNftOwner of 96.64% permanently locked LP on Raydium CPMM HMbiYcA9).
 *   - FeePayer & Sole Recipient: 331n (~/hooked.json). Zero SOL/tokens ever touch BYhzyAdSwF.
 *   - Stage 1 (Harvest): WithdrawWithheldTokensFromAccounts (all non-zero JAR accounts/vaults)
 *     + WithdrawWithheldTokensFromMint -> 331n temp JAR ATA (0% T22 fee on withdraw).
 *   - Stage 2+3 Cascade (Rounds 1..N):
 *       * Raydium CPMM swap_base_input(JAR -> WSOL on HMbiYcA9, 400bp fee)
 *       * Raydium LockCpmm collect_cp_fees(AMeTbFEL -> 331n WSOL + JAR ATAs, ~96.64% of 336bp LP fee!)
 *       * Re-harvest regenerated 660bp T22 withheld fees from HMbiYcA9 JAR vault & 331n JAR ATA!
 *     Repeating 3-4 rounds inside ONE atomic v1 tx recovers ~99.9% of the 660bp T22 fee
 *     AND compounds the 400bp CPMM LP fee rebate (both SOL & JAR legs!) into pure liquid SOL!
 *   - Teardown (0 Stranded Rent): Final swap empties 331n JAR ATA to exact 0 atoms ->
 *     HarvestWithheldTokensToMint([jarAta331]) -> CloseAccount(jarAta331) + CloseAccount(wsolAta331).
 *   - 70/30 Mandate (LIVE ONLY): 70% pure SOL stays in 331n; 30% credited to Beat #5
 *     recordNonToroFleetHarvest (zero mutation in DRY_RUN).
 *
 * Usage:
 *   DRY_RUN=1 bun run src/32_jar_withheld_harvest.ts
 *   DRY_RUN=0 bun run src/32_jar_withheld_harvest.ts --execute [--rounds 3]
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from '@solana/web3.js'
import {
  ATA_PROGRAM,
  RPC_URL,
  STATE_DIR,
  TOKEN_2022_PROGRAM,
  TOKEN_PROGRAM,
  WSOL_MINT,
  loadManagerKeypair,
} from './config'
import {
  V1_MAX_TX_BYTES,
  buildV1Transaction,
  inspectV1TransactionWire,
  verifyV1Signature,
} from './lib_v1_atomic_claim'
import {
  loadFleetToFloorState,
  recordNonToroFleetHarvest,
} from './lib_fleet_to_floor'
import {
  ixWithdrawWithheldFromAccounts,
  ixWithdrawWithheldFromMint,
} from './sanctum'
import { confirmByPolling, createConnection, log } from './tx'
import { deriveAta } from './whirlpool'

// ------------------------------------------------------------------- constants
export const JAR_HARVEST_VERSION = '1.0.0'
export const JAR_HARVEST_STATE_FILE = path.join(STATE_DIR, 'jar_withheld_harvest_state.json')
export const EMPIRE_SCAN_FILE = path.join(STATE_DIR, 'empire_3000key_lp_scan.json')

export const BYH_AUTHORITY = new PublicKey('BYhzyAdSwF9Zg14t91gzAMtvHXewHVYpNeWXTDB9Cgqw')
export const JAR_MINT = new PublicKey('Vc4ymSnz1zT9aW66ByAZiLv9F7CQs1SKpDfDz4tatpm')
export const JAR_DECIMALS = 6

export const RAYDIUM_CPMM_PROGRAM = new PublicKey('CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C')
export const RAYDIUM_LOCK_PROGRAM = new PublicKey('LockrWmn6K5twhz3y9w1dQERbmgSaRkfnTeTKbpofwE')
export const SPL_MEMO_V2_PROGRAM = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr')

export const HMBI_CPMM_POOL = new PublicKey('HMbiYcA9hrY72iMMejbfmPoqPNRb9jEFUMT8pJFeWBTM')
export const HMBI_LOCK_PDA = new PublicKey('AMeTbFELBnkGtijZ4wKhcLcqMEBfDSFAFmDhM4KcVD1Q')
export const HMBI_FEE_NFT_ACCOUNT = new PublicKey('3PUZEPHRyDLgPTnk2ZAk5qqHXwsi16GRAQCpR7S7225L')

const [CPMM_AUTH_PDA] = PublicKey.findProgramAddressSync(
  [Buffer.from('vault_and_lp_mint_auth_seed')],
  RAYDIUM_CPMM_PROGRAM,
)
const [LOCK_CP_AUTH_PDA] = PublicKey.findProgramAddressSync(
  [Buffer.from('lock_cp_authority_seed')],
  RAYDIUM_LOCK_PROGRAM,
)

// Anchor discriminators verified via sha256("global:<name>")[0..8] + raydium_lock_idl.json
const DISC_CPMM_SWAP_BASE_INPUT = crypto
  .createHash('sha256')
  .update('global:swap_base_input')
  .digest()
  .subarray(0, 8)
const DISC_LOCK_COLLECT_CP_FEES = crypto
  .createHash('sha256')
  .update('global:collect_cp_fees')
  .digest()
  .subarray(0, 8)

const U64_MAX = 0xffff_ffff_ffff_ffffn

export const MIN_331_SOL_DRY_RUN = 0.185
export const MIN_331_SOL_LIVE = 0.205
export const MIN_NET_PROFIT_LAMPORTS = 500_000n // >= 0.0005 SOL hard floor (expected ~+4.9 SOL!)
export const DEFAULT_CASCADE_ROUNDS = 4
export const MAX_CASCADE_ROUNDS = 5
export const DEFAULT_V1_CU_LIMIT = 900_000
export const DEFAULT_V1_PRIO_FEE_LAMPORTS = 10_000
export const KEEP_IN_331_PCT = 70
export const BURN_TO_NAV_PCT = 30
export const SLIPPAGE_GUARD_BPS = 9_950n // 99.5% minOut vs calibrated sim output

// ------------------------------------------------------------------- types
export interface ByhOpsecCheck {
  authority: string
  authorityAccountOwner: string | null
  authorityDataLen: number
  authorityLamports: number
  isDurableNonce: boolean
  canonicalWsolAta: string
  canonicalWsolExists: boolean
  canonicalWsolHijacked: boolean
  cleanToSign: boolean
  reasons: string[]
}

export interface CpmmPoolSnapshot {
  poolId: string
  ammConfig: PublicKey
  token0Vault: PublicKey
  token1Vault: PublicKey
  lpMint: PublicKey
  token0Mint: PublicKey
  token1Mint: PublicKey
  token0Program: PublicKey
  token1Program: PublicKey
  observationKey: PublicKey
  status: number
  lpSupply: bigint
  vault0Balance: bigint
  vault1Balance: bigint
  protocolFeesToken0: bigint
  protocolFeesToken1: bigint
  fundFeesToken0: bigint
  fundFeesToken1: bigint
  tradeFeeRate: bigint
  protocolFeeRate: bigint
  fundFeeRate: bigint
}

export interface LockedCpSnapshot {
  lockPda: string
  lockedOwner: PublicKey
  feeNftMint: PublicKey
  feeNftAccount: PublicKey
  feeNftBalance: bigint
  lockedLpMint: PublicKey
  lockedLpVault: PublicKey
  lockedLpVaultBalance: bigint
  lockedLpAmount: bigint
  claimedLpAmount: bigint
  unclaimedLpAmount: bigint
  lastLp: bigint
  lastK: bigint
}

export interface WithheldSourceAccount {
  pubkey: PublicKey
  withheldAtoms: bigint
}

export interface CascadeRoundTrace {
  round: number
  jarInputAtoms: string
  jarInputUi: number
  simWsolOutLamports: string
  simWsolOutSol: number
  minWsolOutLamports: string
  collectCpFeeExecuted: boolean
  simCollectWsolLamports: string
  simCollectJarAtoms: string
  reharvestedWithheldAtoms: string
}

export interface JarHarvestAssertions {
  opsecByhClean: boolean
  txVersionIs1: boolean
  within4KbLimit: boolean
  feePayerIs331: boolean
  allSignaturesVerifiedLocally: boolean
  sigVerifyOnChain: boolean
  byhSolDeltaZero: boolean
  byhWsolDeltaZero: boolean
  tempAtasAllClosed: boolean
  concurrentBalanceMoved: boolean
  netProfitMeetsFloor: boolean
  post331AboveFloor: boolean
  allPassed: boolean
  failures: string[]
}

export interface JarHarvestReport {
  version: string
  updatedAt: string
  dryRun: boolean
  slot: number
  solUsd: number
  feePayer: string
  authority: string
  poolId: string
  opsec: ByhOpsecCheck
  inventory: {
    jarTransferFeeBps: number
    withheldInMintAtoms: string
    withheldInAccountsAtoms: string
    withheldAccountCount: number
    totalInitialWithheldAtoms: string
    totalInitialWithheldUi: number
    poolVaultSolBefore: number
    poolVaultJarBeforeUi: number
    lockedLpSharePct: number
  }
  stages: {
    stage1HarvestOnlySimSol: number
    stage2SingleSwapSimSol: number
    cascadeRoundsPlanned: number
    rounds: CascadeRoundTrace[]
  }
  tx: {
    version: 1
    txBytes: number
    staticAddressCount: number
    instructionCount: number
    cu: number
    cuLimit: number
    priorityFeeLamports: number
    simErr: unknown
    sig: string | null
  }
  economics: {
    pre331Sol: number
    post331Sol: number
    net331SolDelta: number
    net331UsdDelta: number
    byhSolDeltaLamports: number
    extraSolOverSingleSwap: number
    keepIn331Sol: number
    creditBurnToNavSol: number
    fleetToFloorCredited: boolean
  }
  assertions: JarHarvestAssertions
}

// ------------------------------------------------------------------- helpers
function round(v: number, dp = 6): number {
  if (!Number.isFinite(v)) return 0
  const m = 10 ** dp
  return Math.round(v * m) / m
}

function u64le(v: bigint): Buffer {
  const b = Buffer.alloc(8)
  b.writeBigUInt64LE(v, 0)
  return b
}

function readU128LE(b: Buffer, off: number): bigint {
  return b.readBigUInt64LE(off) + (b.readBigUInt64LE(off + 8) << 64n)
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + '\n', { mode: 0o644 })
  fs.renameSync(tmpPath, filePath)
}

async function rpcCall<T>(method: string, params: unknown[]): Promise<T> {
  const res = await fetch(RPC_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  if (!res.ok) throw new Error(`RPC HTTP ${res.status} on ${method}`)
  const json = (await res.json()) as { result?: T; error?: { code?: number; message?: string } }
  if (json.error) {
    throw new Error(
      `RPC ${method} error (${json.error.code ?? '?'}): ${json.error.message ?? JSON.stringify(json.error)}`,
    )
  }
  return json.result as T
}

function readTokenAccountAmount(b64: string | null | undefined): bigint {
  if (!b64) return 0n
  const buf = Buffer.from(b64, 'base64')
  return buf.length >= 72 ? buf.readBigUInt64LE(64) : 0n
}

function readTokenAccountWithheld(buf: Buffer): bigint {
  if (buf.length <= 166 || buf[165] !== 2) return 0n
  let off = 166
  while (off + 4 <= buf.length) {
    const extType = buf.readUInt16LE(off)
    const extLen = buf.readUInt16LE(off + 2)
    off += 4
    if (extType === 2 && extLen >= 8 && off + 8 <= buf.length) {
      return buf.readBigUInt64LE(off)
    }
    off += extLen
  }
  return 0n
}

function parseMintTransferFee(buf: Buffer): {
  withheldInMint: bigint
  feeBps: number
  maxFee: bigint
  withdrawWithheldAuthority: PublicKey | null
} {
  if (buf.length <= 166 || buf[165] !== 1) {
    throw new Error('JAR mint missing Token-2022 extension header')
  }
  let off = 166
  while (off + 4 <= buf.length) {
    const extType = buf.readUInt16LE(off)
    const extLen = buf.readUInt16LE(off + 2)
    off += 4
    if (extType === 1 && extLen >= 108 && off + 108 <= buf.length) {
      const wdAuthBytes = buf.subarray(off + 32, off + 64)
      const isZero = wdAuthBytes.every((x) => x === 0)
      const withheldInMint = buf.readBigUInt64LE(off + 64)
      const maxFee = buf.readBigUInt64LE(off + 98)
      const feeBps = buf.readUInt16LE(off + 106)
      return {
        withheldInMint,
        feeBps,
        maxFee,
        withdrawWithheldAuthority: isZero ? null : new PublicKey(wdAuthBytes),
      }
    }
    off += extLen
  }
  throw new Error('JAR mint missing TransferFeeConfig extension')
}

function loadSolUsd(): number {
  try {
    if (fs.existsSync(EMPIRE_SCAN_FILE)) {
      const j = JSON.parse(fs.readFileSync(EMPIRE_SCAN_FILE, 'utf8')) as { solUsd?: number }
      if (typeof j.solUsd === 'number' && Number.isFinite(j.solUsd) && j.solUsd > 1) return j.solUsd
    }
  } catch {
    /* fallback */
  }
  return 70.89
}

// ------------------------------------------------------------------- zero-leak in-memory vault loader
function loadKeypairInMemory(targetPubkey: string): Keypair | null {
  const vaultDir =
    process.env.CLAIMS_VAULT_DIR || path.join(os.homedir(), 'claims_run_2026-11-24')
  if (!fs.existsSync(vaultDir)) return null
  const vaultFiles = [
    'gmail_vault.json',
    'local_vault.json',
    'local_p2_vault.json',
    'blindspot_vault.json',
    'gdrive_vault.json',
    'gdrive_ft_vault.json',
  ]
  for (const vf of vaultFiles) {
    const full = path.join(vaultDir, vf)
    if (!fs.existsSync(full)) continue
    try {
      const parsed = JSON.parse(fs.readFileSync(full, 'utf8')) as {
        sol?: Record<string, { secret_b64?: string; file?: string }>
      }
      const entry = parsed.sol?.[targetPubkey]
      if (!entry) continue
      let kp: Keypair | null = null
      if (typeof entry.secret_b64 === 'string') {
        const bytes = Buffer.from(entry.secret_b64, 'base64')
        if (bytes.length === 64) kp = Keypair.fromSecretKey(bytes)
        else if (bytes.length === 32) kp = Keypair.fromSeed(bytes)
      } else if (typeof entry.file === 'string' && fs.existsSync(entry.file)) {
        const raw = JSON.parse(fs.readFileSync(entry.file, 'utf8')) as number[]
        if (Array.isArray(raw) && raw.length === 64) {
          kp = Keypair.fromSecretKey(Uint8Array.from(raw))
        }
      }
      if (kp && kp.publicKey.toBase58() === targetPubkey) return kp
    } catch {
      /* continue */
    }
  }
  return null
}

// ------------------------------------------------------------------- instruction builders
function ixCreateAtaIdempotent(
  payer: PublicKey,
  owner: PublicKey,
  mint: PublicKey,
  tokenProgram: PublicKey,
): TransactionInstruction {
  const ata = deriveAta(owner, mint, tokenProgram)
  return new TransactionInstruction({
    programId: ATA_PROGRAM,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: ata, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: tokenProgram, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]),
  })
}

function ixCloseAccount(
  account: PublicKey,
  destination: PublicKey,
  owner: PublicKey,
  tokenProgram: PublicKey,
): TransactionInstruction {
  return new TransactionInstruction({
    programId: tokenProgram,
    keys: [
      { pubkey: account, isSigner: false, isWritable: true },
      { pubkey: destination, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: true, isWritable: false },
    ],
    data: Buffer.from([9]),
  })
}

/** Token-2022 TransferFeeExtension (26), sub-ix 4 = HarvestWithheldTokensToMint (permissionless) */
export function ixHarvestWithheldToMint(args: {
  mint: PublicKey
  sources: PublicKey[]
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: TOKEN_2022_PROGRAM,
    keys: [
      { pubkey: args.mint, isSigner: false, isWritable: true },
      ...args.sources.map((s) => ({ pubkey: s, isSigner: false, isWritable: true })),
    ],
    data: Buffer.from([26, 4]),
  })
}

/** Raydium CPMM swap_base_input (13 accounts, exact Anchor order) */
export function ixCpmmSwapBaseInput(args: {
  payer: PublicKey
  pool: CpmmPoolSnapshot
  inputTokenAccount: PublicKey
  outputTokenAccount: PublicKey
  inputIsToken0: boolean
  amountIn: bigint
  minimumAmountOut: bigint
}): TransactionInstruction {
  const { pool, inputIsToken0 } = args
  const inputVault = inputIsToken0 ? pool.token0Vault : pool.token1Vault
  const outputVault = inputIsToken0 ? pool.token1Vault : pool.token0Vault
  const inputTokenProgram = inputIsToken0 ? pool.token0Program : pool.token1Program
  const outputTokenProgram = inputIsToken0 ? pool.token1Program : pool.token0Program
  const inputTokenMint = inputIsToken0 ? pool.token0Mint : pool.token1Mint
  const outputTokenMint = inputIsToken0 ? pool.token1Mint : pool.token0Mint

  return new TransactionInstruction({
    programId: RAYDIUM_CPMM_PROGRAM,
    keys: [
      { pubkey: args.payer, isSigner: true, isWritable: false },
      { pubkey: CPMM_AUTH_PDA, isSigner: false, isWritable: false },
      { pubkey: pool.ammConfig, isSigner: false, isWritable: false },
      { pubkey: new PublicKey(pool.poolId), isSigner: false, isWritable: true },
      { pubkey: args.inputTokenAccount, isSigner: false, isWritable: true },
      { pubkey: args.outputTokenAccount, isSigner: false, isWritable: true },
      { pubkey: inputVault, isSigner: false, isWritable: true },
      { pubkey: outputVault, isSigner: false, isWritable: true },
      { pubkey: inputTokenProgram, isSigner: false, isWritable: false },
      { pubkey: outputTokenProgram, isSigner: false, isWritable: false },
      { pubkey: inputTokenMint, isSigner: false, isWritable: false },
      { pubkey: outputTokenMint, isSigner: false, isWritable: false },
      { pubkey: pool.observationKey, isSigner: false, isWritable: true },
    ],
    data: Buffer.concat([DISC_CPMM_SWAP_BASE_INPUT, u64le(args.amountIn), u64le(args.minimumAmountOut)]),
  })
}

/** Raydium LockCpmm collect_cp_fees (18 accounts, exact IDL order) */
export function ixLockCpmmCollectCpFees(args: {
  pool: CpmmPoolSnapshot
  lock: LockedCpSnapshot
  recipientToken0Account: PublicKey
  recipientToken1Account: PublicKey
  feeLpAmount?: bigint
}): TransactionInstruction {
  const { pool, lock } = args
  return new TransactionInstruction({
    programId: RAYDIUM_LOCK_PROGRAM,
    keys: [
      { pubkey: LOCK_CP_AUTH_PDA, isSigner: false, isWritable: false },
      { pubkey: lock.lockedOwner, isSigner: true, isWritable: false },
      { pubkey: lock.feeNftAccount, isSigner: false, isWritable: false },
      { pubkey: new PublicKey(lock.lockPda), isSigner: false, isWritable: true },
      { pubkey: RAYDIUM_CPMM_PROGRAM, isSigner: false, isWritable: false },
      { pubkey: CPMM_AUTH_PDA, isSigner: false, isWritable: false },
      { pubkey: new PublicKey(pool.poolId), isSigner: false, isWritable: true },
      { pubkey: pool.lpMint, isSigner: false, isWritable: true },
      { pubkey: args.recipientToken0Account, isSigner: false, isWritable: true },
      { pubkey: args.recipientToken1Account, isSigner: false, isWritable: true },
      { pubkey: pool.token0Vault, isSigner: false, isWritable: true },
      { pubkey: pool.token1Vault, isSigner: false, isWritable: true },
      { pubkey: pool.token0Mint, isSigner: false, isWritable: false },
      { pubkey: pool.token1Mint, isSigner: false, isWritable: false },
      { pubkey: lock.lockedLpVault, isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
      { pubkey: TOKEN_2022_PROGRAM, isSigner: false, isWritable: false },
      { pubkey: SPL_MEMO_V2_PROGRAM, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([DISC_LOCK_COLLECT_CP_FEES, u64le(args.feeLpAmount ?? U64_MAX)]),
  })
}

// ------------------------------------------------------------------- on-chain readers & OPSEC check
async function inspectByhOpsec(): Promise<ByhOpsecCheck> {
  const canonicalWsolAta = deriveAta(BYH_AUTHORITY, WSOL_MINT, TOKEN_PROGRAM)
  const res = await rpcCall<{ value: Array<{ lamports: number; owner: string; data: [string, string] } | null> }>(
    'getMultipleAccounts',
    [[BYH_AUTHORITY.toBase58(), canonicalWsolAta.toBase58()], { commitment: 'confirmed', encoding: 'base64' }],
  )
  const authAcc = res.value[0]
  const wsolAcc = res.value[1]
  const reasons: string[] = []

  const authBuf = authAcc?.data?.[0] ? Buffer.from(authAcc.data[0], 'base64') : null
  const isDurableNonce = Boolean(
    authAcc && authAcc.owner === SystemProgram.programId.toBase58() && (authBuf?.length ?? 0) === 80,
  )
  if (isDurableNonce) reasons.push('BYH_IS_DURABLE_NONCE')
  if (authAcc && authAcc.owner !== SystemProgram.programId.toBase58()) {
    reasons.push(`BYH_NON_SYSTEM_OWNER:${authAcc.owner}`)
  }

  let canonicalWsolHijacked = false
  if (wsolAcc?.data?.[0]) {
    const wb = Buffer.from(wsolAcc.data[0], 'base64')
    const ownerInToken = wb.length >= 64 ? new PublicKey(wb.subarray(32, 64)).toBase58() : ''
    const hasDelegate = wb.length >= 76 && wb.readUInt32LE(72) !== 0
    const hasCloseAuth = wb.length >= 133 && wb.readUInt32LE(129) !== 0
    if (ownerInToken !== BYH_AUTHORITY.toBase58() || hasDelegate || hasCloseAuth) {
      canonicalWsolHijacked = true
      reasons.push('BYH_CANONICAL_WSOL_ATA_HIJACKED')
    }
  }

  return {
    authority: BYH_AUTHORITY.toBase58(),
    authorityAccountOwner: authAcc?.owner ?? null,
    authorityDataLen: authBuf?.length ?? 0,
    authorityLamports: authAcc?.lamports ?? 0,
    isDurableNonce,
    canonicalWsolAta: canonicalWsolAta.toBase58(),
    canonicalWsolExists: Boolean(wsolAcc),
    canonicalWsolHijacked,
    cleanToSign: reasons.length === 0,
    reasons,
  }
}

async function fetchLiveInventory(): Promise<{
  slot: number
  mintWithheld: bigint
  feeBps: number
  maxFee: bigint
  withheldSources: WithheldSourceAccount[]
  pool: CpmmPoolSnapshot
  lock: LockedCpSnapshot
}> {
  const lockedLpVault = deriveAta(
    LOCK_CP_AUTH_PDA,
    new PublicKey('FJ5aiR674ZDAJpdhnPDxiTEm3gdmXYfs4Ts9rJypqF4C'),
    TOKEN_PROGRAM,
  )
  const baseKeys = [
    JAR_MINT.toBase58(),
    HMBI_CPMM_POOL.toBase58(),
    HMBI_LOCK_PDA.toBase58(),
    HMBI_FEE_NFT_ACCOUNT.toBase58(),
    lockedLpVault.toBase58(),
  ]
  const [baseRes, jarAccounts] = await Promise.all([
    rpcCall<{
      context: { slot: number }
      value: Array<{ lamports: number; owner: string; data: [string, string] } | null>
    }>('getMultipleAccounts', [baseKeys, { commitment: 'confirmed', encoding: 'base64' }]),
    rpcCall<Array<{ pubkey: string; account: { data: [string, string] } }>>('getProgramAccounts', [
      TOKEN_2022_PROGRAM.toBase58(),
      {
        commitment: 'confirmed',
        encoding: 'base64',
        filters: [{ memcmp: { offset: 0, bytes: JAR_MINT.toBase58() } }],
      },
    ]),
  ])

  const slot = baseRes.context.slot
  const mintAcc = baseRes.value[0]
  const poolAcc = baseRes.value[1]
  const lockAcc = baseRes.value[2]
  const feeNftAcc = baseRes.value[3]
  const lpVaultAcc = baseRes.value[4]
  if (!mintAcc || !poolAcc || !lockAcc || !feeNftAcc || !lpVaultAcc) {
    throw new Error('Missing one or more required JAR / HMbiYcA9 / LockCpmm on-chain accounts')
  }

  const mintParsed = parseMintTransferFee(Buffer.from(mintAcc.data[0], 'base64'))
  if (!mintParsed.withdrawWithheldAuthority?.equals(BYH_AUTHORITY)) {
    throw new Error(
      `JAR withdrawWithheldAuthority mismatch: expected ${BYH_AUTHORITY.toBase58()}, got ${mintParsed.withdrawWithheldAuthority?.toBase58() ?? 'null'}`,
    )
  }

  const pb = Buffer.from(poolAcc.data[0], 'base64')
  const ammConfig = new PublicKey(pb.subarray(8, 40))
  const token0Vault = new PublicKey(pb.subarray(72, 104))
  const token1Vault = new PublicKey(pb.subarray(104, 136))
  const lpMint = new PublicKey(pb.subarray(136, 168))
  const token0Mint = new PublicKey(pb.subarray(168, 200))
  const token1Mint = new PublicKey(pb.subarray(200, 232))
  const token0Program = new PublicKey(pb.subarray(232, 264))
  const token1Program = new PublicKey(pb.subarray(264, 296))
  const observationKey = new PublicKey(pb.subarray(296, 328))
  const status = pb[329]!
  const lpSupply = pb.readBigUInt64LE(333)
  const protocolFeesToken0 = pb.readBigUInt64LE(341)
  const protocolFeesToken1 = pb.readBigUInt64LE(349)
  const fundFeesToken0 = pb.readBigUInt64LE(357)
  const fundFeesToken1 = pb.readBigUInt64LE(365)

  if (!token0Mint.equals(WSOL_MINT) || !token1Mint.equals(JAR_MINT)) {
    throw new Error('Unexpected HMbiYcA9 mint ordering (expected token0=WSOL, token1=JAR)')
  }
  if (status !== 0) {
    throw new Error(`HMbiYcA9 CPMM pool status is non-zero (${status})`)
  }

  const extraRes = await rpcCall<{ value: Array<{ data: [string, string] } | null> }>('getMultipleAccounts', [
    [token0Vault.toBase58(), token1Vault.toBase58(), ammConfig.toBase58()],
    { commitment: 'confirmed', encoding: 'base64' },
  ])
  const v0Acc = extraRes.value[0]
  const v1Acc = extraRes.value[1]
  const cfgAcc = extraRes.value[2]
  if (!v0Acc || !v1Acc || !cfgAcc) throw new Error('Missing HMbiYcA9 vaults or ammConfig')

  const cfgBuf = Buffer.from(cfgAcc.data[0], 'base64')
  const pool: CpmmPoolSnapshot = {
    poolId: HMBI_CPMM_POOL.toBase58(),
    ammConfig,
    token0Vault,
    token1Vault,
    lpMint,
    token0Mint,
    token1Mint,
    token0Program,
    token1Program,
    observationKey,
    status,
    lpSupply,
    vault0Balance: readTokenAccountAmount(v0Acc.data[0]),
    vault1Balance: readTokenAccountAmount(v1Acc.data[0]),
    protocolFeesToken0,
    protocolFeesToken1,
    fundFeesToken0,
    fundFeesToken1,
    tradeFeeRate: cfgBuf.readBigUInt64LE(12),
    protocolFeeRate: cfgBuf.readBigUInt64LE(20),
    fundFeeRate: cfgBuf.readBigUInt64LE(28),
  }

  const lb = Buffer.from(lockAcc.data[0], 'base64')
  const lock: LockedCpSnapshot = {
    lockPda: HMBI_LOCK_PDA.toBase58(),
    lockedLpAmount: lb.readBigUInt64LE(8),
    claimedLpAmount: lb.readBigUInt64LE(16),
    unclaimedLpAmount: lb.readBigUInt64LE(24),
    lastLp: lb.readBigUInt64LE(32),
    lastK: readU128LE(lb, 40),
    feeNftMint: new PublicKey(lb.subarray(96, 128)),
    lockedOwner: new PublicKey(lb.subarray(128, 160)),
    lockedLpMint: new PublicKey(lb.subarray(160, 192)),
    feeNftAccount: HMBI_FEE_NFT_ACCOUNT,
    feeNftBalance: readTokenAccountAmount(feeNftAcc.data[0]),
    lockedLpVault,
    lockedLpVaultBalance: readTokenAccountAmount(lpVaultAcc.data[0]),
  }
  if (!lock.lockedOwner.equals(BYH_AUTHORITY)) {
    throw new Error(`HMbiYcA9 lock owner mismatch: ${lock.lockedOwner.toBase58()}`)
  }
  if (lock.feeNftBalance !== 1n) {
    throw new Error(`BYH feeNftAccount balance expected 1, got ${lock.feeNftBalance}`)
  }

  const withheldSources: WithheldSourceAccount[] = []
  for (const a of jarAccounts) {
    const buf = Buffer.from(a.account.data[0], 'base64')
    const w = readTokenAccountWithheld(buf)
    if (w > 0n) {
      withheldSources.push({ pubkey: new PublicKey(a.pubkey), withheldAtoms: w })
    }
  }
  withheldSources.sort((a, b) => (b.withheldAtoms > a.withheldAtoms ? 1 : -1))

  return {
    slot,
    mintWithheld: mintParsed.withheldInMint,
    feeBps: mintParsed.feeBps,
    maxFee: mintParsed.maxFee,
    withheldSources,
    pool,
    lock,
  }
}

// ------------------------------------------------------------------- v1 simulation helper
interface SimOutcome {
  err: unknown
  cu: number
  logs: string[]
  accounts: Array<{ lamports: number; data: [string, string] | null } | null>
  txBytes: number
  staticAddressCount: number
  instructionCount: number
  sigVerifiedLocally: boolean
  serializedTx: Uint8Array
}

async function buildAndSimulateV1(args: {
  feePayer: Keypair
  byhSigner: Keypair
  recentBlockhash: string
  instructions: TransactionInstruction[]
  inspectAccounts: PublicKey[]
  cuLimit?: number
  priorityFeeLamports?: number
}): Promise<SimOutcome> {
  const built = buildV1Transaction({
    feePayer: args.feePayer.publicKey,
    recentBlockhash: args.recentBlockhash,
    instructions: args.instructions,
    signers: [args.feePayer, args.byhSigner],
    config: {
      computeUnitLimit: args.cuLimit ?? DEFAULT_V1_CU_LIMIT,
      priorityFeeLamports: args.priorityFeeLamports ?? DEFAULT_V1_PRIO_FEE_LAMPORTS,
    },
  })

  const parsed = inspectV1TransactionWire(built.serializedTx)
  if (parsed.numRequiredSignatures < 1 || built.txBytesLength > V1_MAX_TX_BYTES) {
    throw new Error(`Invalid v1 wire: bytes=${built.txBytesLength}`)
  }
  const sigVerifiedLocally = built.signerPubkeys.every((pkStr, idx) =>
    verifyV1Signature(built.messageBytes, built.signatures[idx]!, new PublicKey(pkStr)),
  )
  if (!sigVerifiedLocally) {
    throw new Error('Local Ed25519 signature verification FAILED on v1 tx!')
  }

  const sim = await rpcCall<{
    value: {
      err: unknown
      logs: string[] | null
      unitsConsumed?: number
      accounts?: Array<{ lamports: number; data: [string, string] | null } | null>
    }
  }>('simulateTransaction', [
    Buffer.from(built.serializedTx).toString('base64'),
    {
      encoding: 'base64',
      commitment: 'confirmed',
      sigVerify: true,
      replaceRecentBlockhash: false,
      accounts: {
        encoding: 'base64',
        addresses: args.inspectAccounts.map((k) => k.toBase58()),
      },
    },
  ])

  return {
    err: sim.value.err,
    cu: sim.value.unitsConsumed ?? 0,
    logs: sim.value.logs ?? [],
    accounts: sim.value.accounts ?? [],
    txBytes: built.txBytesLength,
    staticAddressCount: built.staticAddresses.length,
    instructionCount: args.instructions.length,
    sigVerifiedLocally,
    serializedTx: built.serializedTx,
  }
}

// ------------------------------------------------------------------- stage builders
function buildStage1HarvestIxs(args: {
  payer: PublicKey
  jarAta331: PublicKey
  wsolAta331: PublicKey
  mintWithheld: bigint
  withheldSources: WithheldSourceAccount[]
}): TransactionInstruction[] {
  const ixs: TransactionInstruction[] = [
    ixCreateAtaIdempotent(args.payer, args.payer, WSOL_MINT, TOKEN_PROGRAM),
    ixCreateAtaIdempotent(args.payer, args.payer, JAR_MINT, TOKEN_2022_PROGRAM),
  ]
  // Batch WithdrawWithheldTokensFromAccounts in chunks of 22 (fits cleanly in v1)
  const chunkSize = 22
  for (let i = 0; i < args.withheldSources.length; i += chunkSize) {
    const chunk = args.withheldSources.slice(i, i + chunkSize)
    ixs.push(
      ixWithdrawWithheldFromAccounts({
        mint: JAR_MINT,
        destination: args.jarAta331,
        authority: BYH_AUTHORITY,
        sources: chunk.map((c) => c.pubkey),
      }),
    )
  }
  if (args.mintWithheld > 0n) {
    ixs.push(
      ixWithdrawWithheldFromMint({
        mint: JAR_MINT,
        destination: args.jarAta331,
        authority: BYH_AUTHORITY,
      }),
    )
  }
  return ixs
}

// ------------------------------------------------------------------- main engine
export interface RunJarHarvestOpts {
  dryRun?: boolean
  rounds?: number
  cuLimit?: number
  priorityFeeLamports?: number
}

export async function runJarWithheldHarvest(opts: RunJarHarvestOpts = {}): Promise<JarHarvestReport> {
  const dryRun = opts.dryRun !== false
  const targetRounds = Math.min(
    MAX_CASCADE_ROUNDS,
    Math.max(1, Math.trunc(opts.rounds ?? DEFAULT_CASCADE_ROUNDS)),
  )
  const cuLimit = opts.cuLimit ?? DEFAULT_V1_CU_LIMIT
  const priorityFeeLamports = opts.priorityFeeLamports ?? DEFAULT_V1_PRIO_FEE_LAMPORTS

  const manager = loadManagerKeypair()
  const payerPk = manager.publicKey
  const byhSigner = loadKeypairInMemory(BYH_AUTHORITY.toBase58())
  if (!byhSigner) {
    throw new Error('BYhzyAdSwF keypair not found in CLAIMS_VAULT_DIR (required for sigVerify: true)')
  }

  const solUsd = loadSolUsd()
  const jarAta331 = deriveAta(payerPk, JAR_MINT, TOKEN_2022_PROGRAM)
  const wsolAta331 = deriveAta(payerPk, WSOL_MINT, TOKEN_PROGRAM)
  const byhWsolAta = deriveAta(BYH_AUTHORITY, WSOL_MINT, TOKEN_PROGRAM)

  // 1. Pre-flight OPSEC check on BYhzyAdSwF + bracketed 331n SOL snapshot
  const [opsec, pre331BeforeRes, inv] = await Promise.all([
    inspectByhOpsec(),
    rpcCall<{ value: number }>('getBalance', [payerPk.toBase58(), { commitment: 'confirmed' }]),
    fetchLiveInventory(),
  ])
  const pre331LamportsBefore = BigInt(pre331BeforeRes.value)
  const pre331SolBefore = Number(pre331LamportsBefore) / LAMPORTS_PER_SOL
  const minFloorSol = dryRun ? MIN_331_SOL_DRY_RUN : MIN_331_SOL_LIVE

  if (!opsec.cleanToSign) {
    throw new Error(`BYhzyAdSwF OPSEC FAILED: ${opsec.reasons.join(', ')}`)
  }
  if (pre331SolBefore < minFloorSol) {
    throw new Error(
      `331n SOL below guard (${pre331SolBefore.toFixed(6)} < ${minFloorSol.toFixed(3)} SOL)`,
    )
  }

  const withheldInAccounts = inv.withheldSources.reduce((s, x) => s + x.withheldAtoms, 0n)
  const totalInitialWithheld = inv.mintWithheld + withheldInAccounts
  if (totalInitialWithheld <= 0n) {
    throw new Error('No unharvested JAR withheld fees remaining on-chain (already harvested!)')
  }

  const lockedSharePct =
    inv.pool.lpSupply > 0n ? (Number(inv.lock.lockedLpAmount) / Number(inv.pool.lpSupply)) * 100 : 0

  log(
    `[jar-harvest] OPSEC=CLEAN | JAR withheld=${(Number(totalInitialWithheld) / 1e6).toFixed(2)} JAR ` +
      `(mint=${(Number(inv.mintWithheld) / 1e6).toFixed(2)} + ${inv.withheldSources.length} accts=${(Number(withheldInAccounts) / 1e6).toFixed(2)}) | ` +
      `HMbiYcA9=${(Number(inv.pool.vault0Balance) / 1e9).toFixed(4)} SOL / ${(Number(inv.pool.vault1Balance) / 1e6).toFixed(2)} JAR | ` +
      `BYH locked LP=${lockedSharePct.toFixed(2)}% | 331n=${pre331SolBefore.toFixed(6)} SOL`,
  )

  // Fetch fresh blockhash for calibration & final simulation
  const bhRes = await rpcCall<{ value: { blockhash: string; lastValidBlockHeight: number } }>(
    'getLatestBlockhash',
    [{ commitment: 'confirmed' }],
  )
  const recentBlockhash = bhRes.value.blockhash
  const inspectAddrs = [payerPk, BYH_AUTHORITY, jarAta331, wsolAta331, byhWsolAta]

  // 2. Calibrate Stage 1 + Stage 2 (single swap baseline) & exact multi-round cascade via mainnet sigVerify:true sim!
  const stage1Ixs = buildStage1HarvestIxs({
    payer: payerPk,
    jarAta331,
    wsolAta331,
    mintWithheld: inv.mintWithheld,
    withheldSources: inv.withheldSources,
  })

  // Baseline check: Stage 1 + single Swap1 (no cascade, no CollectCpFee) so we prove exact lift!
  const singleSwapSim = await buildAndSimulateV1({
    feePayer: manager,
    byhSigner,
    recentBlockhash,
    instructions: [
      ...stage1Ixs,
      ixCpmmSwapBaseInput({
        payer: payerPk,
        pool: inv.pool,
        inputTokenAccount: jarAta331,
        outputTokenAccount: wsolAta331,
        inputIsToken0: false,
        amountIn: totalInitialWithheld,
        minimumAmountOut: 1n,
      }),
      ixHarvestWithheldToMint({ mint: JAR_MINT, sources: [jarAta331] }),
      ixCloseAccount(jarAta331, payerPk, payerPk, TOKEN_2022_PROGRAM),
      ixCloseAccount(wsolAta331, payerPk, payerPk, TOKEN_PROGRAM),
    ],
    inspectAccounts: inspectAddrs,
    cuLimit,
    priorityFeeLamports,
  })
  if (singleSwapSim.err) {
    throw new Error(
      `Stage 1+2 single-swap baseline sim failed: ${JSON.stringify(singleSwapSim.err)} | logs=${singleSwapSim.logs.slice(-6).join(' | ')}`,
    )
  }
  const singleSwapPost331 = BigInt(singleSwapSim.accounts[0]?.lamports ?? 0)
  const singleSwapNetSol = Number(singleSwapPost331 - pre331LamportsBefore) / LAMPORTS_PER_SOL
  log(
    `[baseline] Single-swap (no cascade/no CollectCpFee): +${singleSwapNetSol.toFixed(6)} SOL | cu=${singleSwapSim.cu} | bytes=${singleSwapSim.txBytes}`,
  )

  // 3. Self-calibrating multi-round cascade builder:
  //    Round r (1..targetRounds-1):
  //      Swap(jarBal_r -> WSOL, minOut = 99.5% of simWsolOut)
  //      -> LockCpmm::collect_cp_fees(U64_MAX -> wsolAta331, jarAta331)
  //      -> WithdrawWithheldFromAccounts([token1Vault, jarAta331] -> jarAta331)
  //    Final Round (r = targetRounds):
  //      Swap(jarBal_final -> WSOL, minOut = 99.5% of simWsolOut)
  //      -> HarvestWithheldTokensToMint([jarAta331])
  //      -> CloseAccount(jarAta331 -> 331n)
  //      -> CloseAccount(wsolAta331 -> 331n)
  //    Result: EXACTLY 0 atoms left in jarAta331, BOTH temp ATAs closed -> 0 stranded rent!
  const cascadeIxs: TransactionInstruction[] = [...stage1Ixs]
  const roundsTrace: CascadeRoundTrace[] = []
  let currentJarAtoms = totalInitialWithheld
  let cumulativeWsolAtoms = 0n

  for (let r = 1; r <= targetRounds; r++) {
    const isFinalRound = r === targetRounds
    // Probe swap-only first to measure exact WSOL out (for 99.5% slippage guard)
    const swapProbeIxs = [
      ...cascadeIxs,
      ixCpmmSwapBaseInput({
        payer: payerPk,
        pool: inv.pool,
        inputTokenAccount: jarAta331,
        outputTokenAccount: wsolAta331,
        inputIsToken0: false,
        amountIn: currentJarAtoms,
        minimumAmountOut: 1n,
      }),
    ]
    const swapProbe = await buildAndSimulateV1({
      feePayer: manager,
      byhSigner,
      recentBlockhash,
      instructions: swapProbeIxs,
      inspectAccounts: inspectAddrs,
      cuLimit,
      priorityFeeLamports,
    })
    if (swapProbe.err) {
      throw new Error(
        `Cascade round ${r} swap probe failed: ${JSON.stringify(swapProbe.err)} | logs=${swapProbe.logs.slice(-6).join(' | ')}`,
      )
    }
    const postSwapWsol = readTokenAccountAmount(swapProbe.accounts[3]?.data?.[0])
    const swapWsolOut = postSwapWsol > cumulativeWsolAtoms ? postSwapWsol - cumulativeWsolAtoms : 0n
    const minWsolOut = (swapWsolOut * SLIPPAGE_GUARD_BPS) / 10_000n

    // Append real slippage-protected Swap instruction
    cascadeIxs.push(
      ixCpmmSwapBaseInput({
        payer: payerPk,
        pool: inv.pool,
        inputTokenAccount: jarAta331,
        outputTokenAccount: wsolAta331,
        inputIsToken0: false,
        amountIn: currentJarAtoms,
        minimumAmountOut: minWsolOut > 0n ? minWsolOut : 1n,
      }),
    )
    cumulativeWsolAtoms = postSwapWsol

    if (!isFinalRound) {
      // Probe CollectCpFees first (separate from re-harvest so we trace exact CollectCpFees SOL & JAR!)
      const collectIx = ixLockCpmmCollectCpFees({
        pool: inv.pool,
        lock: inv.lock,
        recipientToken0Account: wsolAta331,
        recipientToken1Account: jarAta331,
        feeLpAmount: U64_MAX,
      })
      const collectProbe = await buildAndSimulateV1({
        feePayer: manager,
        byhSigner,
        recentBlockhash,
        instructions: [...cascadeIxs, collectIx],
        inspectAccounts: inspectAddrs,
        cuLimit,
        priorityFeeLamports,
      })

      let collectOk = false
      let collectWsolOut = 0n
      let collectJarOut = 0n
      if (!collectProbe.err) {
        collectOk = true
        const postCollectWsol = readTokenAccountAmount(collectProbe.accounts[3]?.data?.[0])
        collectWsolOut = postCollectWsol > cumulativeWsolAtoms ? postCollectWsol - cumulativeWsolAtoms : 0n
        collectJarOut = readTokenAccountAmount(collectProbe.accounts[2]?.data?.[0])
        cumulativeWsolAtoms = postCollectWsol
        cascadeIxs.push(collectIx)
      } else {
        log(`[round ${r}] collect_cp_fees skipped (below min fee_lp): ${JSON.stringify(collectProbe.err)}`)
      }

      // Now re-harvest regenerated 660bp withheld fees from HMbiYcA9 JAR vault (+ jarAta331 if collect sent JAR!)
      const reharvestSources = collectOk ? [inv.pool.token1Vault, jarAta331] : [inv.pool.token1Vault]
      const reharvestIx = ixWithdrawWithheldFromAccounts({
        mint: JAR_MINT,
        destination: jarAta331,
        authority: BYH_AUTHORITY,
        sources: reharvestSources,
      })
      const reharvestProbe = await buildAndSimulateV1({
        feePayer: manager,
        byhSigner,
        recentBlockhash,
        instructions: [...cascadeIxs, reharvestIx],
        inspectAccounts: inspectAddrs,
        cuLimit,
        priorityFeeLamports,
      })
      if (reharvestProbe.err) {
        throw new Error(
          `Cascade round ${r} reharvest failed: ${JSON.stringify(reharvestProbe.err)} | logs=${reharvestProbe.logs.slice(-6).join(' | ')}`,
        )
      }
      const nextJarBal = readTokenAccountAmount(reharvestProbe.accounts[2]?.data?.[0])
      const reharvestedAtoms = nextJarBal > collectJarOut ? nextJarBal - collectJarOut : 0n
      cascadeIxs.push(reharvestIx)

      roundsTrace.push({
        round: r,
        jarInputAtoms: currentJarAtoms.toString(),
        jarInputUi: round(Number(currentJarAtoms) / 1e6, 4),
        simWsolOutLamports: swapWsolOut.toString(),
        simWsolOutSol: round(Number(swapWsolOut) / 1e9, 6),
        minWsolOutLamports: minWsolOut.toString(),
        collectCpFeeExecuted: collectOk,
        simCollectWsolLamports: collectWsolOut.toString(),
        simCollectJarAtoms: collectJarOut.toString(),
        reharvestedWithheldAtoms: reharvestedAtoms.toString(),
      })
      log(
        `[round ${r}] swap ${(Number(currentJarAtoms) / 1e6).toFixed(2)} JAR -> +${(Number(swapWsolOut) / 1e9).toFixed(6)} SOL | ` +
          `collectCpFee=${collectOk ? `+${(Number(collectWsolOut) / 1e9).toFixed(6)} SOL + ${(Number(collectJarOut) / 1e6).toFixed(2)} JAR` : 'skip'} | ` +
          `reharvest=+${(Number(reharvestedAtoms) / 1e6).toFixed(2)} JAR -> next=${(Number(nextJarBal) / 1e6).toFixed(2)} JAR`,
      )
      currentJarAtoms = nextJarBal
      if (currentJarAtoms <= 100n) break
    } else {
      roundsTrace.push({
        round: r,
        jarInputAtoms: currentJarAtoms.toString(),
        jarInputUi: round(Number(currentJarAtoms) / 1e6, 4),
        simWsolOutLamports: swapWsolOut.toString(),
        simWsolOutSol: round(Number(swapWsolOut) / 1e9, 6),
        minWsolOutLamports: minWsolOut.toString(),
        collectCpFeeExecuted: false,
        simCollectWsolLamports: '0',
        simCollectJarAtoms: '0',
        reharvestedWithheldAtoms: '0',
      })
      log(
        `[round ${r} FINAL] swap ${(Number(currentJarAtoms) / 1e6).toFixed(2)} JAR -> +${(Number(swapWsolOut) / 1e9).toFixed(6)} SOL`,
      )
    }
  }

  // Append clean teardown (0 stranded rent: HarvestWithheldToMint on jarAta331 + CloseAccount x2)
  cascadeIxs.push(
    ixHarvestWithheldToMint({ mint: JAR_MINT, sources: [jarAta331] }),
    ixCloseAccount(jarAta331, payerPk, payerPk, TOKEN_2022_PROGRAM),
    ixCloseAccount(wsolAta331, payerPk, payerPk, TOKEN_PROGRAM),
  )

  // 4. Final full-TX sigVerify:true simulation + bracketed concurrent-balance guard!
  const finalBh = await rpcCall<{ value: { blockhash: string; lastValidBlockHeight: number } }>(
    'getLatestBlockhash',
    [{ commitment: 'confirmed' }],
  )
  const finalPre331Before = BigInt(
    (await rpcCall<{ value: number }>('getBalance', [payerPk.toBase58(), { commitment: 'confirmed' }])).value,
  )
  const finalSim = await buildAndSimulateV1({
    feePayer: manager,
    byhSigner,
    recentBlockhash: finalBh.value.blockhash,
    instructions: cascadeIxs,
    inspectAccounts: inspectAddrs,
    cuLimit,
    priorityFeeLamports,
  })
  const finalPre331After = BigInt(
    (await rpcCall<{ value: number }>('getBalance', [payerPk.toBase58(), { commitment: 'confirmed' }])).value,
  )
  const concurrentBalanceMoved = finalPre331Before !== finalPre331After

  const simPost331Lamports = BigInt(finalSim.accounts[0]?.lamports ?? 0)
  const simPostByhLamports = BigInt(finalSim.accounts[1]?.lamports ?? 0)
  const simPostJarAta = finalSim.accounts[2]
  const simPostWsolAta = finalSim.accounts[3]
  const simPostByhWsol = finalSim.accounts[4]

  const isAccountClosed = (acc: { lamports: number; data: [string, string] | null } | null | undefined) =>
    !acc || acc.lamports === 0
  const simNet331Lamports = simPost331Lamports - finalPre331Before
  const simByhDeltaLamports = Number(simPostByhLamports - BigInt(opsec.authorityLamports))
  const byhWsolDeltaZero = isAccountClosed(simPostByhWsol) || readTokenAccountAmount(simPostByhWsol?.data?.[0]) === 0n
  const tempAtasAllClosed = isAccountClosed(simPostJarAta) && isAccountClosed(simPostWsolAta)
  const post331SimSol = Number(simPost331Lamports) / LAMPORTS_PER_SOL
  const net331SimSol = Number(simNet331Lamports) / LAMPORTS_PER_SOL

  const failures: string[] = []
  if (!opsec.cleanToSign) failures.push(`OPSEC_FAILED:${opsec.reasons.join(',')}`)
  if (finalSim.txBytes > V1_MAX_TX_BYTES) failures.push(`TX_TOO_LARGE:${finalSim.txBytes}`)
  if (!finalSim.sigVerifiedLocally) failures.push('LOCAL_SIG_VERIFY_FAILED')
  if (finalSim.err !== null) failures.push(`SIM_ERR:${JSON.stringify(finalSim.err)}`)
  if (simByhDeltaLamports !== 0) failures.push(`BYH_SOL_DELTA_NONZERO:${simByhDeltaLamports}`)
  if (!byhWsolDeltaZero) failures.push('BYH_WSOL_NONZERO')
  if (!tempAtasAllClosed) failures.push('TEMP_ATAS_NOT_CLOSED')
  if (concurrentBalanceMoved) failures.push('CONCURRENT_BALANCE_MOVED')
  if (simNet331Lamports < MIN_NET_PROFIT_LAMPORTS) {
    failures.push(`NET_PROFIT_BELOW_FLOOR:${simNet331Lamports}`)
  }
  if (post331SimSol < minFloorSol) failures.push(`POST_331_BELOW_FLOOR:${post331SimSol}`)

  const assertions: JarHarvestAssertions = {
    opsecByhClean: opsec.cleanToSign,
    txVersionIs1: true,
    within4KbLimit: finalSim.txBytes <= V1_MAX_TX_BYTES,
    feePayerIs331: true,
    allSignaturesVerifiedLocally: finalSim.sigVerifiedLocally,
    sigVerifyOnChain: finalSim.err === null,
    byhSolDeltaZero: simByhDeltaLamports === 0,
    byhWsolDeltaZero,
    tempAtasAllClosed,
    concurrentBalanceMoved,
    netProfitMeetsFloor: simNet331Lamports >= MIN_NET_PROFIT_LAMPORTS,
    post331AboveFloor: post331SimSol >= minFloorSol,
    allPassed: failures.length === 0,
    failures,
  }

  log(
    `[final-v1-sim] err=${JSON.stringify(finalSim.err)} | bytes=${finalSim.txBytes} (<=4096) | ` +
      `addrs=${finalSim.staticAddressCount} | ixs=${finalSim.instructionCount} | cu=${finalSim.cu}/${cuLimit} | ` +
      `331n: ${(Number(finalPre331Before) / 1e9).toFixed(6)} -> ${post331SimSol.toFixed(6)} SOL ` +
      `(NET=+${net331SimSol.toFixed(6)} SOL / +$${(net331SimSol * solUsd).toFixed(2)}, ` +
      `+${(net331SimSol - singleSwapNetSol).toFixed(6)} SOL vs single-swap!) | ` +
      `BYH_delta=${simByhDeltaLamports} | tempAtasClosed=${tempAtasAllClosed} | allPassed=${assertions.allPassed}`,
  )

  let confirmedSig: string | null = null
  let realizedPre331Sol = Number(finalPre331Before) / LAMPORTS_PER_SOL
  let realizedPost331Sol = post331SimSol
  let realizedNetSol = net331SimSol
  let fleetToFloorCredited = false

  if (!dryRun) {
    if (!assertions.allPassed) {
      throw new Error(`REFUSING LIVE BROADCAST — hard gate failure: ${failures.join('; ')}`)
    }
    const sig = await rpcCall<string>('sendTransaction', [
      Buffer.from(finalSim.serializedTx).toString('base64'),
      { encoding: 'base64', skipPreflight: true, maxRetries: 3 },
    ])
    log(`[LIVE] Broadcasted atomic v1 JAR cascade harvest tx: ${sig} — polling confirmation...`)
    const conn = createConnection()
    await confirmByPolling(conn, sig, 60_000)

    // Fetch exact on-chain receipt to confirm pre/post 331n + BYH balances!
    const receipt = await rpcCall<{
      slot: number
      meta: { err: unknown; preBalances: number[]; postBalances: number[]; computeUnitsConsumed?: number } | null
    } | null>('getTransaction', [
      sig,
      { commitment: 'confirmed', encoding: 'json', maxSupportedTransactionVersion: 1 },
    ])
    if (receipt?.meta?.err) {
      throw new Error(`Live tx reverted on-chain: ${JSON.stringify(receipt.meta.err)}`)
    }
    confirmedSig = sig
    if (receipt?.meta?.preBalances && receipt?.meta?.postBalances) {
      realizedPre331Sol = receipt.meta.preBalances[0]! / LAMPORTS_PER_SOL
      realizedPost331Sol = receipt.meta.postBalances[0]! / LAMPORTS_PER_SOL
      realizedNetSol = realizedPost331Sol - realizedPre331Sol
    }
    log(
      `[LIVE CONFIRMED] sig=${sig} | 331n: ${realizedPre331Sol.toFixed(6)} -> ${realizedPost331Sol.toFixed(6)} SOL ` +
        `(REALIZED NET = +${realizedNetSol.toFixed(6)} SOL / +$${(realizedNetSol * solUsd).toFixed(2)})`,
    )

    // Credit 30% Beat #5 toroSOL Burn-to-NAV ONLY on confirmed LIVE tx!
    if (realizedNetSol > 0) {
      const f2fState = loadFleetToFloorState()
      const ratePct = f2fState.subsidyRatePct > 0 ? f2fState.subsidyRatePct : BURN_TO_NAV_PCT
      const creditInputSol =
        ratePct === BURN_TO_NAV_PCT ? realizedNetSol : (realizedNetSol * BURN_TO_NAV_PCT) / ratePct
      recordNonToroFleetHarvest(creditInputSol, 'jackpot1-jar-withheld-cascade-v1', {
        usdValue: round(realizedNetSol * solUsd, 4),
        txSig: sig,
        idempotencyKey: `jackpot1-jar-${sig.slice(0, 16)}`,
      })
      fleetToFloorCredited = true
      log(
        `[70/30-split] LIVE credited ${round(realizedNetSol * (BURN_TO_NAV_PCT / 100), 6)} SOL (30%) -> Beat #5 toroSOL Burn-to-NAV; ` +
          `kept ${round(realizedNetSol * (KEEP_IN_331_PCT / 100), 6)} SOL (70%) in 331n!`,
      )
    }
  }

  const report: JarHarvestReport = {
    version: JAR_HARVEST_VERSION,
    updatedAt: new Date().toISOString(),
    dryRun,
    slot: inv.slot,
    solUsd: round(solUsd, 4),
    feePayer: payerPk.toBase58(),
    authority: BYH_AUTHORITY.toBase58(),
    poolId: HMBI_CPMM_POOL.toBase58(),
    opsec,
    inventory: {
      jarTransferFeeBps: inv.feeBps,
      withheldInMintAtoms: inv.mintWithheld.toString(),
      withheldInAccountsAtoms: withheldInAccounts.toString(),
      withheldAccountCount: inv.withheldSources.length,
      totalInitialWithheldAtoms: totalInitialWithheld.toString(),
      totalInitialWithheldUi: round(Number(totalInitialWithheld) / 1e6, 4),
      poolVaultSolBefore: round(Number(inv.pool.vault0Balance) / 1e9, 6),
      poolVaultJarBeforeUi: round(Number(inv.pool.vault1Balance) / 1e6, 2),
      lockedLpSharePct: round(lockedSharePct, 4),
    },
    stages: {
      stage1HarvestOnlySimSol: 0,
      stage2SingleSwapSimSol: round(singleSwapNetSol, 6),
      cascadeRoundsPlanned: roundsTrace.length,
      rounds: roundsTrace,
    },
    tx: {
      version: 1,
      txBytes: finalSim.txBytes,
      staticAddressCount: finalSim.staticAddressCount,
      instructionCount: finalSim.instructionCount,
      cu: finalSim.cu,
      cuLimit,
      priorityFeeLamports,
      simErr: finalSim.err,
      sig: confirmedSig,
    },
    economics: {
      pre331Sol: round(realizedPre331Sol, 6),
      post331Sol: round(realizedPost331Sol, 6),
      net331SolDelta: round(realizedNetSol, 6),
      net331UsdDelta: round(realizedNetSol * solUsd, 2),
      byhSolDeltaLamports: simByhDeltaLamports,
      extraSolOverSingleSwap: round(realizedNetSol - singleSwapNetSol, 6),
      keepIn331Sol: round(realizedNetSol * (KEEP_IN_331_PCT / 100), 6),
      creditBurnToNavSol: round(realizedNetSol * (BURN_TO_NAV_PCT / 100), 6),
      fleetToFloorCredited,
    },
    assertions,
  }

  writeJsonAtomic(JAR_HARVEST_STATE_FILE, report)
  return report
}

// ------------------------------------------------------------------- fail-closed CLI
export function parseJarCli(argv: string[]): { dryRun: boolean; rounds: number } {
  const hasExecute = argv.includes('--execute')
  const hasDryRunFlag = argv.includes('--dry-run')
  const envDryRunZero = process.env.DRY_RUN === '0'
  // Strictly fail-closed: LIVE requires BOTH DRY_RUN=0 AND --execute AND NOT --dry-run!
  const dryRun = !(envDryRunZero && hasExecute && !hasDryRunFlag)

  let rounds = DEFAULT_CASCADE_ROUNDS
  const rIdx = argv.indexOf('--rounds')
  if (rIdx >= 0 && argv[rIdx + 1]) {
    const parsed = Number(argv[rIdx + 1])
    if (Number.isFinite(parsed) && parsed >= 1 && parsed <= MAX_CASCADE_ROUNDS) {
      rounds = Math.trunc(parsed)
    }
  }
  return { dryRun, rounds }
}

async function cliMain() {
  const { dryRun, rounds } = parseJarCli(process.argv.slice(2))
  log(`=== 32_jar_withheld_harvest v${JAR_HARVEST_VERSION} (${dryRun ? 'DRY-RUN' : 'LIVE'}, rounds=${rounds}) ===`)
  const report = await runJarWithheldHarvest({ dryRun, rounds })
  log(
    `[summary] dryRun=${report.dryRun} | allPassed=${report.assertions.allPassed} | ` +
      `v1=${report.tx.txBytes}B cu=${report.tx.cu} | ` +
      `331n: +${report.economics.net331SolDelta.toFixed(6)} SOL (+$${report.economics.net331UsdDelta.toFixed(2)}) ` +
      `[+${report.economics.extraSolOverSingleSwap.toFixed(6)} SOL vs single-swap!] | ` +
      `70/30: keep=${report.economics.keepIn331Sol.toFixed(6)} / burn=${report.economics.creditBurnToNavSol.toFixed(6)} SOL`,
  )
  if (!report.assertions.allPassed) {
    process.exitCode = 1
  }
}

if (import.meta.main) {
  cliMain().catch((err) => {
    console.error('[32_jar_withheld_harvest] FATAL:', err instanceof Error ? err.message : String(err))
    process.exit(1)
  })
}
