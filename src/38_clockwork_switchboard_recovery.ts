#!/usr/bin/env bun
/**
 * 38_clockwork_switchboard_recovery.ts — Clockwork (v1/v2) + Switchboard (v2/Attestation/On-Demand)
 * Live Mainnet Recovery & Audit Engine (Solana Transaction v1, sigVerify: true).
 *
 * Dynamically discovers LIVE owned accounts on Helius RPC across:
 *   1. Switchboard Attestation (`sbattyXr...`) `FunctionRequestAccountData` -> `FunctionRequestClose`
 *      (reclaims request rent + unwraps WSOL escrow directly into `331n` native SOL, batched in `v1` txs)
 *   2. Switchboard Attestation (`sbattyXr...`) childless `FunctionAccountData` (`numReq=0, numRout=0, numSvc=0`)
 *      -> `FunctionClose` (reclaims 0.028056 SOL/function straight to `331n`)
 *   3. Switchboard On-Demand (`SBondMDrc...`) `PullFeedAccountData` / `RandomnessAccountData`
 *      -> `pull_feed_close` / `randomness_close` (closes source + reward_escrow + deactivates LUT -> `331n`)
 *   4. Clockwork v1 (`3XXuUFfwe...`) `Thread` -> `thread_delete` (closes threads straight to `331n`)
 *
 * IRON-LAW OPSEC & FAIL-CLOSED GUARDRAILS:
 *   - Default mode is STRICT `DRY_RUN=1` (`DRY_RUN=1` or `--dry-run` ALWAYS overrides `--execute`;
 *     live broadcast requires BOTH `DRY_RUN=0` AND `--execute`).
 *   - STRICT: ZERO state-file writes and ZERO lockfiles created under `DRY_RUN=1`.
 *   - `feePayer === 331n` ALWAYS, destination === `331n` ALWAYS; NEVER fund any non-331n authority.
 *   - Solana Transaction `v1` (`0x81`, <= 3,950 B safety cap, zero ALT) with local Ed25519 signature check
 *     + bracketed `preBefore -> simulateTransaction({ sigVerify: true, replaceRecentBlockhash: false }) -> preAfter`.
 *   - Asserts `err === null`, `authoritySolDelta === 0`, `tempWsolClosed === true`, `targetsClosed === true`,
 *     `delta331Lamports > 0`, and `post331SolLamports >= 0.25 SOL`.
 *   - On live confirmed recovery ONLY: records `1%` SOL split via `recordAndFlushProceedsSplit`
 *     (`lib_proceeds_split.ts` v2.0.0 >= $1.10 USD batched Swig sweep; ZERO dust transfers).
 *   - NEVER prints, logs, or persists private keys, secrets, or local home paths.
 *
 * Usage:
 *   DRY_RUN=1 bun run src/38_clockwork_switchboard_recovery.ts
 *   DRY_RUN=1 bun run src/38_clockwork_switchboard_recovery.ts --lanes=att-requests,att-functions,ondemand,clockwork-v1
 *   DRY_RUN=0 bun run src/38_clockwork_switchboard_recovery.ts --execute
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  AddressLookupTableProgram,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from '@solana/web3.js'
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  NATIVE_MINT,
  TOKEN_PROGRAM_ID,
  createCloseAccountInstruction,
  createInitializeAccount3Instruction,
  getAssociatedTokenAddressSync,
} from '@solana/spl-token'
import { RPC_URL, STATE_DIR, loadManagerKeypair } from './config'
import { confirmByPolling, createConnection, log, sleep } from './tx'
import {
  LEAKED_OWNER_89VB,
  SAFE_RECIPIENT_331,
  V1_MAX_TX_BYTES,
  buildV1Transaction,
  inspectV1TransactionWire,
  verifyV1Signature,
} from './lib_v1_atomic_claim'
import {
  PROCEEDS_SPLIT_BPS,
  PROCEEDS_SPLIT_RECIPIENT_STR,
  recordAndFlushProceedsSplit,
} from './lib_proceeds_split'

// ------------------------------------------------------------------- constants & program IDs
export const CW_SB_RECOVERY_VERSION = '1.0.0'
export const CW_SB_PROCEEDS_SOURCE = 'cw_sb_recovery'
export const CW_SB_STATE_FILE = path.join(STATE_DIR, 'cw_sb_recovery_state.json')
export const CW_SB_MAX_TX_BYTES = 3_950
export const HARD_MIN_POST_SOL_LAMPORTS = 250_000_000n // Keep 331n >= 0.25 SOL strictly
export const DEFAULT_PRIORITY_FEE_LAMPORTS = 5_000

export const SB_ATTESTATION_PROGRAM = new PublicKey('sbattyXrzedoNATfc4L31wC9Mhxsi1BmFhTiN8gDshx')
export const SB_ONDEMAND_PROGRAM = new PublicKey('SBondMDrcV3K4kxZR1HNVT7osZxAHVHgYXL5Ze1oMUv')
export const CLOCKWORK_V1_PROGRAM = new PublicKey('3XXuUFfweXBwFgFfYaejLvZE4cGZiHgKiGfMtdxNzYmv')

const [SB_ATT_STATE] = PublicKey.findProgramAddressSync([Buffer.from('STATE')], SB_ATTESTATION_PROGRAM)
const [SB_OD_STATE] = PublicKey.findProgramAddressSync([Buffer.from('STATE')], SB_ONDEMAND_PROGRAM)

// Verified Anchor account discriminators
const DISC_ACC_ATT_REQUEST = Buffer.from([8, 14, 177, 85, 144, 65, 148, 246])
const DISC_ACC_ATT_FUNCTION = Buffer.from([76, 139, 47, 44, 240, 182, 148, 200])
const DISC_ACC_OD_PULL_FEED = Buffer.from([196, 27, 108, 196, 10, 215, 219, 40])
const DISC_ACC_OD_RANDOMNESS = Buffer.from([10, 66, 229, 135, 220, 239, 217, 114])

// Verified Anchor instruction discriminators
const DISC_IX_ATT_REQUEST_CLOSE = Buffer.from([5, 221, 34, 111, 136, 82, 119, 101])
const DISC_IX_ATT_FUNCTION_CLOSE = Buffer.from([94, 164, 174, 42, 156, 29, 244, 236])
const DISC_IX_OD_PULL_FEED_CLOSE = Buffer.from([19, 134, 50, 142, 177, 215, 196, 83])
const DISC_IX_OD_RANDOMNESS_CLOSE = Buffer.from([146, 101, 14, 74, 225, 246, 0, 156])
const DISC_IX_CW1_THREAD_DELETE = Buffer.from([146, 6, 95, 17, 35, 98, 44, 140])

// Owned authorities matched across the 95,095-key global Clockwork & Switchboard census
const OWNED_ATT_AUTHORITIES = [
  'CaXvt6DsYGZevj7AmVd5FFYboyd8vLAEioPaQ7qbydMb',
  'PoNA1qzqHWar3g8Hy9cxA2Ubi3hV7q84dtXAxD77CSD',
  'jbsdFgLWLcYWfPqBWAktzeyJ9EDLxyxpU4vYHhTAUJP',
  'Gf3sbc5Jb62jH7WcTr3WSNGDQLk1w6wcKMZXKK1SC1E6',
  '7ihN8QaTfNoDTRTQGULCzbUT3PHwPDTu5Brcu4iT2paP',
] as const

const OWNED_ONDEMAND_AUTHORITIES = [
  'BYhzyAdSwF9Zg14t91gzAMtvHXewHVYpNeWXTDB9Cgqw',
  'WzMaL78srutrF6CsxEkWuhMaDF5HZA6jNRaEPengqpb',
  'Bq4KMaVvzemx4tyfoyhZ7Kooo494GEv1xq9MLgRkfF6j',
] as const

const OWNED_CW1_AUTHORITIES = [
  'CU6ZmvPTiEs95LTUSKfN93NvcL2zJ3KQNvySiETAkC9G',
] as const

export type RecoveryLaneName = 'att-requests' | 'att-functions' | 'ondemand' | 'clockwork-v1'
const ALL_LANES: RecoveryLaneName[] = ['att-requests', 'att-functions', 'ondemand', 'clockwork-v1']

// ------------------------------------------------------------------- zero-leak in-memory vault resolver
class InMemoryVaultResolver {
  private readonly cache = new Map<string, Keypair>()
  private readonly loaded = new Set<string>()
  private readonly vaultDir: string
  private readonly vaultCache = new Map<string, Record<string, { secret_b64?: string; file?: string }>>()

  constructor(manager: Keypair) {
    this.cache.set(manager.publicKey.toBase58(), manager)
    this.vaultDir = process.env.CLAIMS_VAULT_DIR || path.join(os.homedir(), 'claims_run_2026-11-24')
  }

  resolve(pubkeyStr: string): Keypair | null {
    const hit = this.cache.get(pubkeyStr)
    if (hit) return hit
    if (this.loaded.has(pubkeyStr)) return null
    this.loaded.add(pubkeyStr)

    if (!fs.existsSync(this.vaultDir)) return null
    const vaultFiles = [
      'gmail_vault.json',
      'local_vault.json',
      'local_p2_vault.json',
      'blindspot_vault.json',
      'gdrive_vault.json',
      'gdrive_ft_vault.json',
    ]
    for (const vf of vaultFiles) {
      const full = path.join(this.vaultDir, vf)
      if (!fs.existsSync(full)) continue
      let solMap = this.vaultCache.get(vf)
      if (!solMap) {
        try {
          const parsed = JSON.parse(fs.readFileSync(full, 'utf8')) as {
            sol?: Record<string, { secret_b64?: string; file?: string }>
          }
          solMap = parsed.sol ?? {}
          this.vaultCache.set(vf, solMap)
        } catch {
          solMap = {}
          this.vaultCache.set(vf, solMap)
        }
      }
      const entry = solMap[pubkeyStr]
      if (!entry) continue
      let kp: Keypair | null = null
      try {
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
      } catch {
        kp = null
      }
      if (kp && kp.publicKey.toBase58() === pubkeyStr) {
        this.cache.set(pubkeyStr, kp)
        return kp
      }
    }
    return null
  }
}

// ------------------------------------------------------------------- RPC helpers (429-resilient)
let lastRpcMs = 0
async function rpcCall<T = any>(method: string, params: unknown[], skipPace = false): Promise<T> {
  const urls = [RPC_URL, process.env.BACKUP_RPC_URL].filter((u): u is string => Boolean(u))
  let lastErr: Error | null = null
  for (let attempt = 1; attempt <= 10; attempt++) {
    if (!skipPace) {
      const gap = lastRpcMs + 280 - Date.now()
      if (gap > 0) await sleep(gap)
    }
    lastRpcMs = Date.now()
    const url = urls[(attempt - 1) % urls.length]!
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: AbortSignal.timeout(30_000),
      })
      if (res.status === 429 || res.status >= 500) {
        lastErr = new Error(`RPC HTTP ${res.status} on ${method}`)
        if (attempt < 10) {
          await sleep(Math.min(6_000, 900 * attempt) + Math.floor(Math.random() * 400))
          continue
        }
        throw lastErr
      }
      if (!res.ok) throw new Error(`RPC HTTP ${res.status} on ${method}`)
      const j = (await res.json()) as { result?: T; error?: { code?: number; message?: string } }
      if (j.error) {
        const msg = `RPC ${method} error (${j.error.code ?? '?'}): ${j.error.message ?? JSON.stringify(j.error)}`
        if (j.error.code === 429 || j.error.code === -32429) {
          lastErr = new Error(msg)
          if (attempt < 10) {
            await sleep(Math.min(6_000, 900 * attempt) + Math.floor(Math.random() * 400))
            continue
          }
        }
        throw new Error(msg)
      }
      return j.result as T
    } catch (e) {
      lastErr = e instanceof Error ? e : new Error(String(e))
      if (attempt < 10 && (lastErr.message.includes('429') || lastErr.message.includes('timeout'))) {
        await sleep(Math.min(6_000, 900 * attempt) + Math.floor(Math.random() * 400))
        continue
      }
      throw lastErr
    }
  }
  throw lastErr ?? new Error(`RPC failed on ${method}`)
}

function encodeBase58Bytes(buf: Buffer): string {
  // Base58 encoding using standard PublicKey alphabet (no external dep needed for 8-byte disc)
  const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
  let x = BigInt('0x' + buf.toString('hex'))
  let out = ''
  while (x > 0n) {
    const rem = Number(x % 58n)
    out = ALPHABET[rem]! + out
    x /= 58n
  }
  for (let i = 0; i < buf.length && buf[i] === 0; i++) out = '1' + out
  return out
}

const DISC_B58_ATT_REQUEST = encodeBase58Bytes(DISC_ACC_ATT_REQUEST)
const DISC_B58_ATT_FUNCTION = encodeBase58Bytes(DISC_ACC_ATT_FUNCTION)
const DISC_B58_OD_PULL_FEED = encodeBase58Bytes(DISC_ACC_OD_PULL_FEED)
const DISC_B58_OD_RANDOMNESS = encodeBase58Bytes(DISC_ACC_OD_RANDOMNESS)

// ------------------------------------------------------------------- Types & CLI
export interface BatchExecutionResult {
  batchId: string
  lane: RecoveryLaneName
  authority: string
  accounts: string[]
  status: 'simulated_pass' | 'confirmed_live' | 'failed' | 'skipped'
  reason: string
  txVersion: 1
  txBytes: number
  cu: number
  delta331Lamports: bigint
  deltaAuthorityLamports: bigint
  tempWsolClosed: boolean
  allTargetsClosed: boolean
  sig: string | null
}

export interface RecoveryRunReport {
  version: string
  generatedAt: string
  dryRun: boolean
  feePayer: string
  proceedsSplitRecipient: string
  proceedsSplitBps: number
  discovered: {
    attRequestsCloseable: number
    attRequestsPendingBlocked: number
    attFunctionsChildless: number
    attFunctionsBlockedChildren: number
    onDemandPullFeeds: number
    onDemandRandomness: number
    clockworkV1Threads: number
  }
  totals: {
    batchesPlanned: number
    batchesPassedSim: number
    batchesConfirmedLive: number
    batchesFailed: number
    accountsCloseable: number
    accountsConfirmedClosed: number
    projectedOrRealizedNet331Lamports: string
    projectedOrRealizedNet331Sol: number
    proceedsSplitRecorded: boolean
    proceedsSplitPendingSol: number
    proceedsSplitFlushedSig: string | null
  }
  batches: BatchExecutionResult[]
}

export function parseCli(
  argv: string[],
  env: Record<string, string | undefined> = process.env,
): { dryRun: boolean; lanes: Set<RecoveryLaneName>; maxRequestsPerBatch: number; json: boolean } {
  const hasExecute = argv.includes('--execute')
  const flagDry = argv.includes('--dry-run')
  // Strictly fail-closed: DRY_RUN=1 (default when DRY_RUN !== '0') or --dry-run ALWAYS overrides --execute
  const envDry = env.DRY_RUN !== '0'
  const dryRun = envDry || flagDry || !hasExecute

  let lanes = new Set<RecoveryLaneName>(ALL_LANES)
  let maxRequestsPerBatch = 16
  for (const a of argv) {
    if (a.startsWith('--lanes=')) {
      const parsed = a
        .slice('--lanes='.length)
        .split(',')
        .map((s) => s.trim())
        .filter((s): s is RecoveryLaneName => ALL_LANES.includes(s as RecoveryLaneName))
      if (parsed.length > 0) lanes = new Set(parsed)
    } else if (a.startsWith('--batch-size=')) {
      const n = Number(a.slice('--batch-size='.length))
      if (Number.isInteger(n) && n >= 1 && n <= 20) maxRequestsPerBatch = n
    }
  }
  return { dryRun, lanes, maxRequestsPerBatch, json: argv.includes('--json') }
}

// ------------------------------------------------------------------- Instruction builders
function ixAttestationRequestClose(args: {
  request: PublicKey
  authority: PublicKey
  escrow: PublicKey
  fn: PublicKey
  solDest: PublicKey
  escrowDest: PublicKey
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: SB_ATTESTATION_PROGRAM,
    keys: [
      { pubkey: args.request, isSigner: false, isWritable: true },
      { pubkey: args.authority, isSigner: true, isWritable: false },
      { pubkey: args.escrow, isSigner: false, isWritable: true },
      { pubkey: args.fn, isSigner: false, isWritable: true },
      { pubkey: args.solDest, isSigner: false, isWritable: true },
      { pubkey: args.escrowDest, isSigner: false, isWritable: true },
      { pubkey: SB_ATT_STATE, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: DISC_IX_ATT_REQUEST_CLOSE,
  })
}

function ixAttestationFunctionClose(args: {
  fn: PublicKey
  authority: PublicKey
  lut: PublicKey
  escrowWallet: PublicKey
  solDest: PublicKey
  escrowDest: PublicKey
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: SB_ATTESTATION_PROGRAM,
    keys: [
      { pubkey: args.fn, isSigner: false, isWritable: true },
      { pubkey: args.authority, isSigner: true, isWritable: false },
      { pubkey: args.lut, isSigner: false, isWritable: true },
      { pubkey: args.escrowWallet, isSigner: false, isWritable: true },
      { pubkey: args.solDest, isSigner: false, isWritable: true },
      { pubkey: args.escrowDest, isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: AddressLookupTableProgram.programId, isSigner: false, isWritable: false },
    ],
    data: DISC_IX_ATT_FUNCTION_CLOSE,
  })
}

function ixOnDemandPullFeedClose(args: {
  pullFeed: PublicKey
  authority: PublicKey
  payer: PublicKey
  lutSlot: bigint
}): { ix: TransactionInstruction; rewardEscrow: PublicKey; lut: PublicKey } {
  const [lutSigner] = PublicKey.findProgramAddressSync(
    [Buffer.from('LutSigner'), args.pullFeed.toBuffer()],
    SB_ONDEMAND_PROGRAM,
  )
  const [, lut] = AddressLookupTableProgram.createLookupTable({
    authority: lutSigner,
    payer: PublicKey.default,
    recentSlot: args.lutSlot,
  })
  const rewardEscrow = getAssociatedTokenAddressSync(NATIVE_MINT, args.pullFeed, true)
  const ix = new TransactionInstruction({
    programId: SB_ONDEMAND_PROGRAM,
    keys: [
      { pubkey: args.pullFeed, isSigner: false, isWritable: true },
      { pubkey: rewardEscrow, isSigner: false, isWritable: true },
      { pubkey: lut, isSigner: false, isWritable: true },
      { pubkey: lutSigner, isSigner: false, isWritable: false },
      { pubkey: args.payer, isSigner: true, isWritable: true },
      { pubkey: SB_OD_STATE, isSigner: false, isWritable: false },
      { pubkey: args.authority, isSigner: true, isWritable: true },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: ASSOCIATED_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: AddressLookupTableProgram.programId, isSigner: false, isWritable: false },
    ],
    data: DISC_IX_OD_PULL_FEED_CLOSE,
  })
  return { ix, rewardEscrow, lut }
}

function ixOnDemandRandomnessClose(args: {
  randomness: PublicKey
  authority: PublicKey
  lutSlot: bigint
}): { ix: TransactionInstruction; rewardEscrow: PublicKey; lut: PublicKey } {
  const [lutSigner] = PublicKey.findProgramAddressSync(
    [Buffer.from('LutSigner'), args.randomness.toBuffer()],
    SB_ONDEMAND_PROGRAM,
  )
  const [, lut] = AddressLookupTableProgram.createLookupTable({
    authority: lutSigner,
    payer: PublicKey.default,
    recentSlot: args.lutSlot,
  })
  const rewardEscrow = getAssociatedTokenAddressSync(NATIVE_MINT, args.randomness, true)
  const ix = new TransactionInstruction({
    programId: SB_ONDEMAND_PROGRAM,
    keys: [
      { pubkey: args.randomness, isSigner: false, isWritable: true },
      { pubkey: rewardEscrow, isSigner: false, isWritable: true },
      { pubkey: args.authority, isSigner: true, isWritable: true },
      { pubkey: SB_OD_STATE, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: NATIVE_MINT, isSigner: false, isWritable: false },
      { pubkey: lut, isSigner: false, isWritable: true },
      { pubkey: lutSigner, isSigner: false, isWritable: false },
      { pubkey: AddressLookupTableProgram.programId, isSigner: false, isWritable: false },
    ],
    data: DISC_IX_OD_RANDOMNESS_CLOSE,
  })
  return { ix, rewardEscrow, lut }
}

function ixClockworkV1ThreadDelete(args: {
  authority: PublicKey
  closeTo: PublicKey
  thread: PublicKey
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: CLOCKWORK_V1_PROGRAM,
    keys: [
      { pubkey: args.authority, isSigner: true, isWritable: false },
      { pubkey: args.closeTo, isSigner: false, isWritable: true },
      { pubkey: args.thread, isSigner: false, isWritable: true },
    ],
    data: DISC_IX_CW1_THREAD_DELETE,
  })
}

// ------------------------------------------------------------------- Universal v1 simulate & broadcast engine
async function executeV1RecoveryBatch(args: {
  batchId: string
  lane: RecoveryLaneName
  authorityPk: PublicKey
  authorityKp: Keypair
  manager: Keypair
  instructions: TransactionInstruction[]
  targetAccounts: PublicKey[]
  tempWsolAccount: PublicKey | null
  computeUnitLimit: number
  dryRun: boolean
}): Promise<BatchExecutionResult> {
  const {
    batchId,
    lane,
    authorityPk,
    authorityKp,
    manager,
    instructions,
    targetAccounts,
    tempWsolAccount,
    computeUnitLimit,
    dryRun,
  } = args
  const payerPk = manager.publicKey
  const isDistinctAuth = !authorityPk.equals(payerPk)
  const signers = isDistinctAuth ? [manager, authorityKp] : [manager]

  // Hard pre-build OPSEC check: NEVER touch 89VB5Umv with SystemProgram, NEVER transfer SOL from 331n to authority!
  for (const ix of instructions) {
    if (!ix.programId.equals(SystemProgram.programId)) continue
    for (const k of ix.keys) {
      if (k.pubkey.equals(LEAKED_OWNER_89VB)) {
        throw new Error(`OPSEC VIOLATION [${batchId}]: SystemProgram ix references leaked 89VB5Umv!`)
      }
    }
    if (ix.data.length >= 4 && ix.data.readUInt32LE(0) === 2) {
      const dest = ix.keys[1]?.pubkey
      if (isDistinctAuth && dest && dest.equals(authorityPk)) {
        throw new Error(`OPSEC VIOLATION [${batchId}]: SystemProgram.transfer targets authority!`)
      }
    }
  }

  // Build deterministic inspection list (bracketed preBefore / sim / preAfter!)
  const inspectList: string[] = [payerPk.toBase58()]
  const idxAuth = isDistinctAuth ? inspectList.push(authorityPk.toBase58()) - 1 : -1
  const idxTemp = tempWsolAccount ? inspectList.push(tempWsolAccount.toBase58()) - 1 : -1
  const targetIndices: number[] = []
  for (const t of targetAccounts) {
    const s = t.toBase58()
    let idx = inspectList.indexOf(s)
    if (idx < 0) idx = inspectList.push(s) - 1
    targetIndices.push(idx)
  }

  let pre331 = 0n
  let preAuth = 0n
  let bhResp!: { value: { blockhash: string; lastValidBlockHeight: number } }
  let compiled!: ReturnType<typeof buildV1Transaction>
  let wire!: ReturnType<typeof inspectV1TransactionWire>
  let txBase64 = ''
  let simVal!: {
    err: unknown
    unitsConsumed?: number
    logs?: string[]
    accounts?: Array<{ lamports: number } | null>
  }
  let concurrentMoved = false

  for (let attempt = 0; attempt < 5; attempt++) {
    const [preBefore, bh] = await Promise.all([
      rpcCall<{ value: Array<{ lamports: number } | null> }>(
        'getMultipleAccounts',
        [inspectList, { encoding: 'base64', commitment: 'confirmed' }],
        true,
      ),
      rpcCall<{ value: { blockhash: string; lastValidBlockHeight: number } }>(
        'getLatestBlockhash',
        [{ commitment: 'confirmed' }],
        true,
      ),
    ])
    bhResp = bh
    pre331 = BigInt(preBefore.value[0]?.lamports ?? 0)
    preAuth = idxAuth >= 0 ? BigInt(preBefore.value[idxAuth]?.lamports ?? 0) : 0n

    compiled = buildV1Transaction({
      feePayer: payerPk,
      recentBlockhash: bh.value.blockhash,
      instructions,
      config: {
        priorityFeeLamports: DEFAULT_PRIORITY_FEE_LAMPORTS,
        computeUnitLimit,
        loadedAccountsDataSizeLimit: 67_108_864,
      },
      signers,
    })
    wire = inspectV1TransactionWire(compiled.serializedTx)
    if (wire.version !== 1 || wire.feePayer !== payerPk.toBase58()) {
      throw new Error(`OPSEC VIOLATION [${batchId}]: invalid v1 wire header or feePayer`)
    }
    if (compiled.txBytesLength > CW_SB_MAX_TX_BYTES || compiled.txBytesLength > V1_MAX_TX_BYTES) {
      throw new Error(`TX OVER SIZE CAP [${batchId}]: ${compiled.txBytesLength} B > ${CW_SB_MAX_TX_BYTES} B`)
    }
    for (let i = 0; i < compiled.signerPubkeys.length; i++) {
      const ok = verifyV1Signature(
        compiled.messageBytes,
        compiled.signatures[i]!,
        new PublicKey(compiled.signerPubkeys[i]!),
      )
      if (!ok) throw new Error(`Local v1 Ed25519 signature check failed [${batchId}] signer[${i}]`)
    }

    txBase64 = Buffer.from(compiled.serializedTx).toString('base64')
    const simResp = await rpcCall<{
      value: {
        err: unknown
        unitsConsumed?: number
        logs?: string[]
        accounts?: Array<{ lamports: number } | null>
      }
    }>(
      'simulateTransaction',
      [
        txBase64,
        {
          encoding: 'base64',
          sigVerify: true,
          replaceRecentBlockhash: false,
          commitment: 'confirmed',
          accounts: { encoding: 'base64', addresses: inspectList },
        },
      ],
      true,
    )
    simVal = simResp.value

    const preAfter = await rpcCall<{ value: Array<{ lamports: number } | null> }>(
      'getMultipleAccounts',
      [inspectList, { encoding: 'base64', commitment: 'confirmed' }],
      true,
    )
    const after331 = BigInt(preAfter.value[0]?.lamports ?? 0)
    const afterAuth = idxAuth >= 0 ? BigInt(preAfter.value[idxAuth]?.lamports ?? 0) : 0n
    concurrentMoved = after331 !== pre331 || afterAuth !== preAuth
    if (!concurrentMoved) break
    if (attempt < 4) {
      log(`[${batchId}] concurrent balance move detected during sim bracket (attempt ${attempt + 1}/5) — retrying cleanly...`)
      await sleep(1_200)
    }
  }

  const postAccountsPresent = Array.isArray(simVal.accounts) && simVal.accounts.length === inspectList.length
  const postAccs = postAccountsPresent ? simVal.accounts! : []
  const post331 = postAccs[0] ? BigInt(postAccs[0].lamports) : 0n
  const postAuth = idxAuth >= 0 ? BigInt(postAccs[idxAuth]?.lamports ?? 0) : 0n
  const delta331 = post331 - pre331
  const deltaAuth = postAuth - preAuth
  const tempWsolClosed =
    idxTemp < 0 || !postAccs[idxTemp] || Number(postAccs[idxTemp]?.lamports ?? 0) === 0
  const allTargetsClosed =
    postAccountsPresent &&
    targetIndices.every((idx) => !postAccs[idx] || Number(postAccs[idx]?.lamports ?? 0) === 0)

  const failures: string[] = []
  if (concurrentMoved) failures.push('CONCURRENT_BALANCE_MOVED')
  if (simVal.err !== null) failures.push(`SIM_ERR:${JSON.stringify(simVal.err)}`)
  if (!postAccountsPresent || !postAccs[0]) failures.push('SIM_POST_ACCOUNTS_MISSING')
  if (isDistinctAuth && deltaAuth !== 0n) failures.push(`AUTH_SOL_DELTA_NONZERO:${deltaAuth}`)
  if (!tempWsolClosed) failures.push('TEMP_WSOL_NOT_CLOSED')
  if (!allTargetsClosed) failures.push('TARGET_NOT_CLOSED')
  if (delta331 <= 0n) failures.push(`NOT_NET_POSITIVE:${delta331}`)
  if (post331 < HARD_MIN_POST_SOL_LAMPORTS) {
    failures.push(`POST_331_BELOW_0_25:${(Number(post331) / 1e9).toFixed(6)}`)
  }

  const cu = Number(simVal.unitsConsumed ?? 0)
  if (failures.length > 0) {
    log(`[${batchId}] SIM FAILED: ${failures.join(' | ')}`)
    for (const l of (simVal.logs ?? []).slice(-6)) log(`  | ${l}`)
    return {
      batchId,
      lane,
      authority: authorityPk.toBase58(),
      accounts: targetAccounts.map((t) => t.toBase58()),
      status: 'failed',
      reason: failures.join(' | '),
      txVersion: 1,
      txBytes: compiled.txBytesLength,
      cu,
      delta331Lamports: delta331,
      deltaAuthorityLamports: deltaAuth,
      tempWsolClosed,
      allTargetsClosed,
      sig: null,
    }
  }

  log(
    `[${batchId}] v1 SIM OK (sigVerify=true, ${dryRun ? 'DRY-RUN' : 'BROADCASTING'}) ` +
      `accts=${targetAccounts.length} bytes=${compiled.txBytesLength}B cu=${cu} ` +
      `331n=+${(Number(delta331) / LAMPORTS_PER_SOL).toFixed(6)} SOL ` +
      `authDelta=${deltaAuth} tempClosed=${tempWsolClosed} targetsClosed=${allTargetsClosed}`,
  )

  if (dryRun) {
    return {
      batchId,
      lane,
      authority: authorityPk.toBase58(),
      accounts: targetAccounts.map((t) => t.toBase58()),
      status: 'simulated_pass',
      reason: `v1 SIM OK (sigVerify=true): +${(Number(delta331) / LAMPORTS_PER_SOL).toFixed(6)} SOL across ${targetAccounts.length} account(s)`,
      txVersion: 1,
      txBytes: compiled.txBytesLength,
      cu,
      delta331Lamports: delta331,
      deltaAuthorityLamports: deltaAuth,
      tempWsolClosed,
      allTargetsClosed,
      sig: null,
    }
  }

  const conn = createConnection()
  const sig = await rpcCall<string>('sendTransaction', [
    txBase64,
    { encoding: 'base64', skipPreflight: true, maxRetries: 2 },
  ])
  log(`[${batchId}] SENT v1 tx ${sig}`)
  const conf = await confirmByPolling(
    conn,
    sig,
    bhResp.value.lastValidBlockHeight,
    90_000,
    Buffer.from(compiled.serializedTx),
  )
  if (conf.err) {
    const errMsg = `TX FAILED (${sig}): ${JSON.stringify(conf.err)}`
    log(`[${batchId}] ${errMsg}`)
    return {
      batchId,
      lane,
      authority: authorityPk.toBase58(),
      accounts: targetAccounts.map((t) => t.toBase58()),
      status: 'failed',
      reason: errMsg,
      txVersion: 1,
      txBytes: compiled.txBytesLength,
      cu,
      delta331Lamports: 0n,
      deltaAuthorityLamports: 0n,
      tempWsolClosed,
      allTargetsClosed: false,
      sig,
    }
  }

  log(
    `[${batchId}] CONFIRMED ${sig} (+${(Number(delta331) / LAMPORTS_PER_SOL).toFixed(6)} SOL -> 331n, closed ${targetAccounts.length} accts)`,
  )
  return {
    batchId,
    lane,
    authority: authorityPk.toBase58(),
    accounts: targetAccounts.map((t) => t.toBase58()),
    status: 'confirmed_live',
    reason: `CONFIRMED ${sig}: +${(Number(delta331) / LAMPORTS_PER_SOL).toFixed(6)} SOL`,
    txVersion: 1,
    txBytes: compiled.txBytesLength,
    cu,
    delta331Lamports: delta331,
    deltaAuthorityLamports: deltaAuth,
    tempWsolClosed,
    allTargetsClosed,
    sig,
  }
}

// ------------------------------------------------------------------- Main discovery & recovery orchestrator
export async function runClockworkSwitchboardRecovery(opts: {
  dryRun?: boolean
  lanes?: Set<RecoveryLaneName>
  maxRequestsPerBatch?: number
} = {}): Promise<RecoveryRunReport> {
  const dryRun = opts.dryRun ?? true
  const lanes = opts.lanes ?? new Set<RecoveryLaneName>(ALL_LANES)
  const maxRequestsPerBatch = opts.maxRequestsPerBatch ?? 16
  const manager = loadManagerKeypair()
  if (!manager.publicKey.equals(SAFE_RECIPIENT_331)) {
    throw new Error('MANAGER_KEYPAIR does not match expected 331nEBz4... safe feePayer!')
  }
  const payerPk = manager.publicKey
  const vault = new InMemoryVaultResolver(manager)
  const rent165 = await rpcCall<number>('getMinimumBalanceForRentExemption', [
    165,
    { commitment: 'confirmed' },
  ])

  const discovered = {
    attRequestsCloseable: 0,
    attRequestsPendingBlocked: 0,
    attFunctionsChildless: 0,
    attFunctionsBlockedChildren: 0,
    onDemandPullFeeds: 0,
    onDemandRandomness: 0,
    clockworkV1Threads: 0,
  }
  const batches: BatchExecutionResult[] = []

  // =========================================================================
  // LANE 1: Switchboard Attestation FunctionRequestClose
  // =========================================================================
  if (lanes.has('att-requests')) {
    const reqsByAuth = new Map<
      string,
      Array<{ pubkey: PublicKey; fn: PublicKey; escrow: PublicKey; lamports: number }>
    >()
    for (const authStr of OWNED_ATT_AUTHORITIES) {
      const res = await rpcCall<Array<{ pubkey: string; account: { lamports: number; data: [string, string] } }>>(
        'getProgramAccounts',
        [
          SB_ATTESTATION_PROGRAM.toBase58(),
          {
            encoding: 'base64',
            commitment: 'confirmed',
            filters: [
              { memcmp: { offset: 0, bytes: DISC_B58_ATT_REQUEST } },
              { memcmp: { offset: 10, bytes: authStr } },
            ],
          },
        ],
      )
      for (const acc of res) {
        const b = Buffer.from(acc.account.data[0], 'base64')
        if (b.length < 170) continue
        const status = b[9]!
        // status === 1 (RequestPending) fails on retired Attestation program with IllegalExecuteAttempt(6029)
        if (status === 1) {
          discovered.attRequestsPendingBlocked += 1
          continue
        }
        const fn = new PublicKey(b.subarray(74, 106))
        const escrow = new PublicKey(b.subarray(106, 138))
        const list = reqsByAuth.get(authStr) ?? []
        list.push({ pubkey: new PublicKey(acc.pubkey), fn, escrow, lamports: acc.account.lamports })
        reqsByAuth.set(authStr, list)
        discovered.attRequestsCloseable += 1
      }
    }

    for (const [authStr, items] of reqsByAuth.entries()) {
      const authKp = vault.resolve(authStr)
      const authPk = new PublicKey(authStr)
      if (!authKp) {
        log(`[att-requests] SKIPPING ${authStr.slice(0, 8)} (${items.length} accts): signer not in local vault`)
        continue
      }
      // Deterministic sort by pubkey
      items.sort((a, b) => a.pubkey.toBase58().localeCompare(b.pubkey.toBase58()))

      const runChunk = async (
        chunk: typeof items,
        label: string,
      ): Promise<void> => {
        const seed =
          'sbr' +
          crypto
            .createHash('sha256')
            .update(`${label}:${chunk[0]!.pubkey.toBase58()}:${chunk.length}`)
            .digest('hex')
            .slice(0, 26)
        const tempWsol = await PublicKey.createWithSeed(payerPk, seed, TOKEN_PROGRAM_ID)
        const ixs: TransactionInstruction[] = [
          SystemProgram.createAccountWithSeed({
            fromPubkey: payerPk,
            basePubkey: payerPk,
            seed,
            newAccountPubkey: tempWsol,
            lamports: rent165,
            space: 165,
            programId: TOKEN_PROGRAM_ID,
          }),
          createInitializeAccount3Instruction(tempWsol, NATIVE_MINT, authPk),
          ...chunk.map((item) =>
            ixAttestationRequestClose({
              request: item.pubkey,
              authority: authPk,
              escrow: item.escrow,
              fn: item.fn,
              solDest: payerPk,
              escrowDest: tempWsol,
            }),
          ),
          createCloseAccountInstruction(tempWsol, payerPk, authPk),
        ]
        const res = await executeV1RecoveryBatch({
          batchId: label,
          lane: 'att-requests',
          authorityPk: authPk,
          authorityKp: authKp,
          manager,
          instructions: ixs,
          targetAccounts: chunk.map((c) => c.pubkey),
          tempWsolAccount: tempWsol,
          computeUnitLimit: Math.min(1_200_000, 45_000 * chunk.length + 30_000),
          dryRun,
        })
        if (
          res.status === 'failed' &&
          chunk.length > 1 &&
          !res.reason.includes('CONCURRENT_BALANCE_MOVED')
        ) {
          // Bisect automatically to isolate any single blocked request without losing the rest!
          const mid = Math.ceil(chunk.length / 2)
          log(`[${label}] batch failed — bisecting into ${mid} + ${chunk.length - mid}...`)
          await runChunk(chunk.slice(0, mid), `${label}a`)
          await runChunk(chunk.slice(mid), `${label}b`)
          return
        }
        batches.push(res)
      }

      let bIdx = 0
      for (let i = 0; i < items.length; i += maxRequestsPerBatch) {
        bIdx += 1
        await runChunk(items.slice(i, i + maxRequestsPerBatch), `att-req-${authStr.slice(0, 6)}-b${bIdx}`)
      }
    }
  }

  // =========================================================================
  // LANE 2: Switchboard Attestation FunctionClose (strictly childless functions)
  // =========================================================================
  if (lanes.has('att-functions')) {
    const fnsByAuth = new Map<
      string,
      Array<{ pubkey: PublicKey; lut: PublicKey; escrowWallet: PublicKey; lamports: number }>
    >()
    for (const authStr of OWNED_ATT_AUTHORITIES) {
      const res = await rpcCall<Array<{ pubkey: string; account: { lamports: number; data: [string, string] } }>>(
        'getProgramAccounts',
        [
          SB_ATTESTATION_PROGRAM.toBase58(),
          {
            encoding: 'base64',
            commitment: 'confirmed',
            filters: [
              { memcmp: { offset: 0, bytes: DISC_B58_ATT_FUNCTION } },
              { memcmp: { offset: 2521, bytes: authStr } },
            ],
          },
        ],
      )
      for (const acc of res) {
        const b = Buffer.from(acc.account.data[0], 'base64')
        if (b.length < 3000) continue
        const numRequests = b.readBigUInt64LE(2725)
        const numRoutines = b.readBigUInt64LE(2880)
        const numServices = b.readBigUInt64LE(2947)
        if (numRequests !== 0n || numRoutines !== 0n || numServices !== 0n) {
          discovered.attFunctionsBlockedChildren += 1
          continue
        }
        const lut = new PublicKey(b.subarray(2589, 2621))
        const escrowWallet = new PublicKey(b.subarray(2751, 2783))
        const list = fnsByAuth.get(authStr) ?? []
        list.push({ pubkey: new PublicKey(acc.pubkey), lut, escrowWallet, lamports: acc.account.lamports })
        fnsByAuth.set(authStr, list)
        discovered.attFunctionsChildless += 1
      }
    }

    for (const [authStr, items] of fnsByAuth.entries()) {
      const authKp = vault.resolve(authStr)
      const authPk = new PublicKey(authStr)
      if (!authKp) {
        log(`[att-functions] SKIPPING ${authStr.slice(0, 8)} (${items.length} accts): signer not in local vault`)
        continue
      }
      items.sort((a, b) => a.pubkey.toBase58().localeCompare(b.pubkey.toBase58()))

      for (let i = 0; i < items.length; i += 6) {
        const chunk = items.slice(i, i + 6)
        const label = `att-fn-${authStr.slice(0, 6)}-b${Math.floor(i / 6) + 1}`
        const seed =
          'sbf' +
          crypto
            .createHash('sha256')
            .update(`${label}:${chunk[0]!.pubkey.toBase58()}:${chunk.length}`)
            .digest('hex')
            .slice(0, 26)
        const tempWsol = await PublicKey.createWithSeed(payerPk, seed, TOKEN_PROGRAM_ID)
        const ixs: TransactionInstruction[] = [
          SystemProgram.createAccountWithSeed({
            fromPubkey: payerPk,
            basePubkey: payerPk,
            seed,
            newAccountPubkey: tempWsol,
            lamports: rent165,
            space: 165,
            programId: TOKEN_PROGRAM_ID,
          }),
          createInitializeAccount3Instruction(tempWsol, NATIVE_MINT, payerPk),
          ...chunk.map((item) =>
            ixAttestationFunctionClose({
              fn: item.pubkey,
              authority: authPk,
              lut: item.lut,
              escrowWallet: item.escrowWallet,
              solDest: payerPk,
              escrowDest: tempWsol,
            }),
          ),
          createCloseAccountInstruction(tempWsol, payerPk, payerPk),
        ]
        const res = await executeV1RecoveryBatch({
          batchId: label,
          lane: 'att-functions',
          authorityPk: authPk,
          authorityKp: authKp,
          manager,
          instructions: ixs,
          targetAccounts: chunk.map((c) => c.pubkey),
          tempWsolAccount: tempWsol,
          computeUnitLimit: 60_000 * chunk.length + 30_000,
          dryRun,
        })
        batches.push(res)
      }
    }
  }

  // =========================================================================
  // LANE 3: Switchboard On-Demand PullFeedClose & RandomnessClose
  // =========================================================================
  if (lanes.has('ondemand')) {
    for (const authStr of OWNED_ONDEMAND_AUTHORITIES) {
      const [pullRes, randRes] = await Promise.all([
        rpcCall<Array<{ pubkey: string; account: { lamports: number; data: [string, string] } }>>(
          'getProgramAccounts',
          [
            SB_ONDEMAND_PROGRAM.toBase58(),
            {
              encoding: 'base64',
              commitment: 'confirmed',
              filters: [
                { memcmp: { offset: 0, bytes: DISC_B58_OD_PULL_FEED } },
                { memcmp: { offset: 2056, bytes: authStr } },
              ],
            },
          ],
        ),
        rpcCall<Array<{ pubkey: string; account: { lamports: number; data: [string, string] } }>>(
          'getProgramAccounts',
          [
            SB_ONDEMAND_PROGRAM.toBase58(),
            {
              encoding: 'base64',
              commitment: 'confirmed',
              filters: [
                { dataSize: 480 },
                { memcmp: { offset: 0, bytes: DISC_B58_OD_RANDOMNESS } },
                { memcmp: { offset: 8, bytes: authStr } },
              ],
            },
          ],
        ),
      ])

      const authKp = pullRes.length || randRes.length ? vault.resolve(authStr) : null
      const authPk = new PublicKey(authStr)

      for (const acc of pullRes) {
        discovered.onDemandPullFeeds += 1
        if (!authKp) continue
        const b = Buffer.from(acc.account.data[0], 'base64')
        if (b.length < 2232) continue
        const lutSlot = b.readBigUInt64LE(2224)
        const feedPk = new PublicKey(acc.pubkey)
        const built = ixOnDemandPullFeedClose({ pullFeed: feedPk, authority: authPk, payer: payerPk, lutSlot })
        const res = await executeV1RecoveryBatch({
          batchId: `od-pull-${authStr.slice(0, 6)}-${acc.pubkey.slice(0, 6)}`,
          lane: 'ondemand',
          authorityPk: authPk,
          authorityKp: authKp,
          manager,
          instructions: [built.ix],
          targetAccounts: [feedPk, built.rewardEscrow],
          tempWsolAccount: null,
          computeUnitLimit: 120_000,
          dryRun,
        })
        batches.push(res)
      }

      for (const acc of randRes) {
        discovered.onDemandRandomness += 1
        if (!authKp) continue
        const b = Buffer.from(acc.account.data[0], 'base64')
        if (b.length !== 480) continue
        const lutSlot = b.readBigUInt64LE(184)
        const randPk = new PublicKey(acc.pubkey)
        const built = ixOnDemandRandomnessClose({ randomness: randPk, authority: authPk, lutSlot })
        const escInfo = await rpcCall<{ value: { lamports: number } | null }>('getAccountInfo', [
          built.rewardEscrow.toBase58(),
          { encoding: 'base64', commitment: 'confirmed' },
        ])
        const expectedAuthGain = BigInt(acc.account.lamports + (escInfo.value?.lamports ?? 0))
        const ixs = [built.ix]
        if (!authPk.equals(payerPk) && !authPk.equals(LEAKED_OWNER_89VB) && expectedAuthGain > 0n) {
          ixs.push(
            SystemProgram.transfer({
              fromPubkey: authPk,
              toPubkey: payerPk,
              lamports: expectedAuthGain,
            }),
          )
        }
        const res = await executeV1RecoveryBatch({
          batchId: `od-rand-${authStr.slice(0, 6)}-${acc.pubkey.slice(0, 6)}`,
          lane: 'ondemand',
          authorityPk: authPk,
          authorityKp: authKp,
          manager,
          instructions: ixs,
          targetAccounts: [randPk, built.rewardEscrow],
          tempWsolAccount: null,
          computeUnitLimit: 120_000,
          dryRun,
        })
        batches.push(res)
      }
    }
  }

  // =========================================================================
  // LANE 4: Clockwork v1 ThreadDelete
  // =========================================================================
  if (lanes.has('clockwork-v1')) {
    for (const authStr of OWNED_CW1_AUTHORITIES) {
      const res = await rpcCall<Array<{ pubkey: string; account: { lamports: number; data: [string, string] } }>>(
        'getProgramAccounts',
        [
          CLOCKWORK_V1_PROGRAM.toBase58(),
          {
            encoding: 'base64',
            commitment: 'confirmed',
            filters: [{ memcmp: { offset: 8, bytes: authStr } }],
          },
        ],
      )
      if (res.length === 0) continue
      discovered.clockworkV1Threads += res.length
      const authKp = vault.resolve(authStr)
      const authPk = new PublicKey(authStr)
      if (!authKp) {
        log(`[clockwork-v1] SKIPPING ${authStr.slice(0, 8)} (${res.length} threads): signer not in local vault`)
        continue
      }
      const threadPks = res.map((r) => new PublicKey(r.pubkey)).sort((a, b) => a.toBase58().localeCompare(b.toBase58()))
      const ixs = threadPks.map((t) =>
        ixClockworkV1ThreadDelete({ authority: authPk, closeTo: payerPk, thread: t }),
      )
      const batchRes = await executeV1RecoveryBatch({
        batchId: `cw1-del-${authStr.slice(0, 6)}`,
        lane: 'clockwork-v1',
        authorityPk: authPk,
        authorityKp: authKp,
        manager,
        instructions: ixs,
        targetAccounts: threadPks,
        tempWsolAccount: null,
        computeUnitLimit: 40_000 * threadPks.length + 20_000,
        dryRun,
      })
      batches.push(batchRes)
    }
  }

  // Summarize totals & record 1% proceeds split ONLY on live confirmed recovery!
  const activeBatches = batches.filter((b) => b.status === 'simulated_pass' || b.status === 'confirmed_live')
  const confirmedBatches = batches.filter((b) => b.status === 'confirmed_live')
  const totalNetLam = activeBatches.reduce((s, b) => s + b.delta331Lamports, 0n)
  const confirmedNetLam = confirmedBatches.reduce((s, b) => s + b.delta331Lamports, 0n)

  let proceedsSplitRecorded = false
  let proceedsSplitPendingSol = 0
  let proceedsSplitFlushedSig: string | null = null

  if (!dryRun && confirmedNetLam > 0n) {
    const conn = createConnection()
    const idempKey = `cw-sb-${confirmedBatches.map((b) => b.sig?.slice(0, 10)).join('-')}`
    const splitRes = await recordAndFlushProceedsSplit({
      conn,
      manager,
      source: CW_SB_PROCEEDS_SOURCE,
      grossLamports: confirmedNetLam,
      bps: PROCEEDS_SPLIT_BPS,
      label: 'cw-sb-recovery',
      idempotencyKey: idempKey,
      dryRun: false,
    })
    proceedsSplitRecorded = true
    proceedsSplitPendingSol = splitRes.state.pendingSol
    proceedsSplitFlushedSig = splitRes.flush?.sig ?? null
    log(
      `[proceeds-split] Recorded 1% of ${(Number(confirmedNetLam) / 1e9).toFixed(6)} SOL ` +
        `(source=${CW_SB_PROCEEDS_SOURCE}, pending=${proceedsSplitPendingSol.toFixed(6)} SOL, ` +
        `flushAction=${splitRes.flush?.action ?? 'none'}${proceedsSplitFlushedSig ? `, sig=${proceedsSplitFlushedSig}` : ''})`,
    )
  }

  const report: RecoveryRunReport = {
    version: CW_SB_RECOVERY_VERSION,
    generatedAt: new Date().toISOString(),
    dryRun,
    feePayer: payerPk.toBase58(),
    proceedsSplitRecipient: PROCEEDS_SPLIT_RECIPIENT_STR,
    proceedsSplitBps: PROCEEDS_SPLIT_BPS,
    discovered,
    totals: {
      batchesPlanned: batches.length,
      batchesPassedSim: batches.filter((b) => b.status === 'simulated_pass').length,
      batchesConfirmedLive: confirmedBatches.length,
      batchesFailed: batches.filter((b) => b.status === 'failed').length,
      accountsCloseable: activeBatches.reduce((s, b) => s + b.accounts.length, 0),
      accountsConfirmedClosed: confirmedBatches.reduce((s, b) => s + b.accounts.length, 0),
      projectedOrRealizedNet331Lamports: totalNetLam.toString(),
      projectedOrRealizedNet331Sol: Number((Number(totalNetLam) / LAMPORTS_PER_SOL).toFixed(6)),
      proceedsSplitRecorded,
      proceedsSplitPendingSol,
      proceedsSplitFlushedSig,
    },
    batches,
  }

  // STRICT: ZERO disk writes under DRY_RUN=1!
  if (!dryRun) {
    fs.mkdirSync(STATE_DIR, { recursive: true })
    const tmp = `${CW_SB_STATE_FILE}.${process.pid}.${Date.now()}.tmp`
    fs.writeFileSync(
      tmp,
      JSON.stringify(report, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2) + '\n',
      { mode: 0o644 },
    )
    fs.renameSync(tmp, CW_SB_STATE_FILE)
  }

  return report
}

// ------------------------------------------------------------------- CLI entrypoint
async function cliMain() {
  const { dryRun, lanes, maxRequestsPerBatch, json } = parseCli(process.argv.slice(2))
  log(
    `=== 38_clockwork_switchboard_recovery v${CW_SB_RECOVERY_VERSION} (${dryRun ? 'DRY-RUN' : 'EXECUTE'}) ` +
      `| lanes=${[...lanes].join(',')} | batchSize=${maxRequestsPerBatch} ` +
      `| split=${PROCEEDS_SPLIT_BPS}bps->${PROCEEDS_SPLIT_RECIPIENT_STR.slice(0, 6)}.. ===`,
  )
  const report = await runClockworkSwitchboardRecovery({ dryRun, lanes, maxRequestsPerBatch })
  log(
    `[summary] discovered={attReq:${report.discovered.attRequestsCloseable} (blocked:${report.discovered.attRequestsPendingBlocked}), ` +
      `attFn:${report.discovered.attFunctionsChildless} (blocked:${report.discovered.attFunctionsBlockedChildren}), ` +
      `odPull:${report.discovered.onDemandPullFeeds}, odRand:${report.discovered.onDemandRandomness}, ` +
      `cw1:${report.discovered.clockworkV1Threads}} | ` +
      `batches=${report.totals.batchesPlanned} (simPass=${report.totals.batchesPassedSim} liveOk=${report.totals.batchesConfirmedLive} fail=${report.totals.batchesFailed}) | ` +
      `net331=+${report.totals.projectedOrRealizedNet331Sol.toFixed(6)} SOL`,
  )
  if (json) {
    console.log(JSON.stringify(report, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2))
  }
  if (report.totals.batchesFailed > 0) {
    process.exitCode = 1
  }
}

if (import.meta.main) {
  cliMain().catch((err) => {
    console.error(err instanceof Error ? err.message : err)
    process.exit(1)
  })
}
