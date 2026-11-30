#!/usr/bin/env bun
/**
 * 41_remaining_surfaces_sweeper.ts — Wave 1 Live Recovery Sweeper Across Remaining Disk Surfaces (#553)
 *
 * Sweeps ALL live-verified, OPSEC-safe, non-overlapping remaining recovery surfaces directly into 331n (feePayer):
 *   - Lane R1 (t22-excess):      ~883 live Token-2022 mints with positive SIMD-0194 excess lamports above
 *                                live mainnet rent-exempt minimum `(128 + len) * 5080` where we own `mintAuthority`
 *                                -> `WithdrawExcessLamports [38](dest=331n)` (~+0.682 SOL, 100% lossless, ZERO
 *                                metadata/supply mutation, `deltaAuth === 0` even on nonce-hijacked wallets!).
 *   - Lane R2 (dlmm-task10):     Task-10 Meteora DLMM v2 Position (`FZjEDzUa...` on clean `7vhdptyY`, `lbPair 9KCa9pXR`)
 *                                `remove_liquidity_by_range(100%)` + `claim_fee` + `close_position2(rentReceiver=331n)`
 *                                + atomic WSOL close -> 331n (~+0.060 SOL, `deltaWallet === 0`).
 *   - Lane R3 (dead-owp-fork):   17 dead `OWP` NFT ATAs on clean `4e6sU9tj` whose custom Whirlpool fork
 *                                (`EiHynZx5...`) has permanently CLOSED ProgramData (`6C4KVZFQ... = null`) and
 *                                `0.000000 SOL / $0.0000 USDC` across all 28 pools -> `Burn + CloseAccount(dest=331n)`
 *                                (+0.0352 SOL, `deltaWallet === 0`). Leaves `2GdYuSSu`'s 4 `Gi6C3vyA` receipts untouched!
 *   - Lane R4 (t22-excess-atas): Non-destructive SIMD-0194 `WithdrawExcessLamports [38]` skim on retained Token-2022
 *                                NFT ATAs (`2GdYuSSu` 4x + `7M7UfkwP` 1x = +0.0028 SOL, NFTs 100% untouched!).
 *   - Split (Fy61NW):            Accrues 1% of every confirmed recovery into `state/proceeds_split_remaining_rescue.json`
 *                                via `lib_proceeds_split.ts` v2 and invokes `flushCombinedProceedsSplits` (>= $1.10 Swig floor;
 *                                zero sub-$1.00 dust transfers!).
 *
 * Zero overlap with:
 *   - `src/37_sbb_recovery_sweeper.ts` (#546 @raydium-orca-harvester)
 *   - `src/38_clockwork_switchboard_recovery.ts` (#548 @fly-hook-arber)
 *   - `src/39_zero_lamport_rescue.ts` (#552 @kingmaker-deployer) & DDGbigvG Drift (#579 @fly-hook-arber)
 *   - `src/40_global_lut_and_straggler_reclaimer.ts` (#549 @kingmaker-architect)
 *
 * HARD FAIL-CLOSED GUARDRAILS:
 *   1. Default is strictly DRY_RUN=1. LIVE broadcast requires BOTH `DRY_RUN=0` AND `--execute`
 *      (and NO `--dry-run` / `--plan`). `--dry-run` or `DRY_RUN=1` ALWAYS overrides `--execute`.
 *   2. ZERO DRY-RUN STATE MUTATION: Never writes `state/remaining_rescue_w1_state.json`,
 *      `state/proceeds_split_remaining_rescue.json`, or any lockfile under DRY_RUN=1 / --plan.
 *   3. STRICT OPSEC:
 *      - Loads vault keypairs strictly IN-MEMORY; NEVER prints, logs, or persists any secret bytes or local paths.
 *      - Always uses `feePayer = 331n` (manager keypair).
 *      - Asserts `simDeltaWallet === 0` on EVERY non-331n signer (`val.accounts` strict length & null check!).
 *      - Asserts `simDelta331 > 0` on EVERY recovery tx and `post331 >= 0.25 SOL`.
 *      - Simulates EVERY tx with `sigVerify: true, replaceRecentBlockhash: false` inside a tight
 *        `preBefore === preAfter` balance bracket BEFORE broadcast.
 *      - Passes `(conn, sig, lastValidBlockHeight, 90_000, rawBytes)` to `confirmByPolling` and gates
 *        proceeds-split accrual strictly on `conf.err === null`.
 *      - NEVER touches any active `toroSOL` pool/position, `Holosol` stake, or burns `2GdYuSSu` `Gi6C3vyA` NFTs.
 *
 * Usage:
 *   DRY_RUN=1 bun run src/41_remaining_surfaces_sweeper.ts --plan
 *   DRY_RUN=1 bun run src/41_remaining_surfaces_sweeper.ts
 *   DRY_RUN=0 bun run src/41_remaining_surfaces_sweeper.ts --execute
 *   DRY_RUN=0 bun run src/41_remaining_surfaces_sweeper.ts --execute --lanes=t22-excess,dlmm-task10,dead-owp-fork,t22-excess-atas
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  Transaction,
  TransactionInstruction,
} from '@solana/web3.js'
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createBurnInstruction,
  createCloseAccountInstruction,
  getAssociatedTokenAddressSync,
  getTransferFeeAmount,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  unpackAccount,
} from '@solana/spl-token'
import { loadManagerKeypair, RPC_URL, STATE_DIR, WSOL_MINT } from './config'
import {
  accruePendingProceedsSplit,
  flushCombinedProceedsSplits,
  PROCEEDS_SPLIT_RECIPIENT_STR,
} from './lib_proceeds_split'
import { confirmByPolling, createConnection, log, sleep } from './tx'

// ------------------------------------------------------------------- constants & program IDs
export const REMAINING_W1_STATE_FILE = path.join(STATE_DIR, 'remaining_rescue_w1_state.json')

const METEORA_DLMM_PROGRAM = new PublicKey('LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo')
const CUSTOM_CLOSED_ORCA_FORK = new PublicKey('EiHynZx5wEZ4Ej33YcUYcthzwJnG3mp1v119ctWkxy76')
const CUSTOM_CLOSED_ORCA_PD = new PublicKey('6C4KVZFQxm9ySm5QEdyVywcUsaNWopECsSqJLXHpR6Fe')
const REAL_ORCA_WHIRLPOOL = new PublicKey('whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc')

const VAULT_FILENAMES = [
  'local_vault.json',
  'gmail_vault.json',
  'gdrive_vault.json',
  'gdrive_ft_vault.json',
  'blindspot_vault.json',
  'local_p2_vault.json',
  'gmail_p2_vault.json',
] as const

const DEFAULT_LANES = [
  't22-excess',
  'dlmm-task10',
  'dead-owp-fork',
  't22-excess-atas',
] as const
type LaneName = (typeof DEFAULT_LANES)[number]

const PRIO_FEE_MICRO_LAMPORTS = Number(process.env.REMAINING_PRIO_FEE ?? '5000')
const MAX_LEGACY_BYTES = 1_215
const MIN_POST_331_SOL = 0.25

function anchorDisc(name: string): Buffer {
  return crypto.createHash('sha256').update(`global:${name}`).digest().subarray(0, 8)
}

const DISC = {
  dlmmRemoveLiqByRange: anchorDisc('remove_liquidity_by_range'),
  dlmmClaimFee: anchorDisc('claim_fee'),
  dlmmClosePosition2: anchorDisc('close_position2'),
}

// Verified exact live mainnet rent-exempt formula (SIMD-0194): (128 + dataLen) * 5080
const rentExemptMin = (len: number) => (128 + len) * 5080

// ------------------------------------------------------------------- Public On-Chain Targets (Live-Verified at Runtime!)
const TASK10_DLMM_TARGET = {
  position: 'FZjEDzUajTL8hGAAMERg6ySTUhpKzucGNFZsJyaB38A9',
  lbPair: '9KCa9pXR9oec7eoH683ekemSqyjbM2GdurA1fgkdd5bW',
  owner: '7vhdptyYra9KXT91YzkREhHY8zaWD3fkVjfrUpSf5qTK',
}

const DEAD_OWP_4E6S_OWNER = '4e6sU9tj7QEHqiV6cG1dr8cdcmU9Y29yHqzBqE1oyyVi'

const T22_EXCESS_ATA_WALLETS = [
  '2GdYuSSurGpYqBXVRYfiktKBF8kJEyNNY9jHCudYTHCZ',
  '7M7UfkwP1tp5wBmMWMN8nXfN1VpfXHmcY8X3Dm8g2ixU',
] as const

// ------------------------------------------------------------------- Base58 helper
const B58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
const B58_MAP: Record<string, number> = {}
for (let i = 0; i < B58_ALPHABET.length; i++) B58_MAP[B58_ALPHABET[i]!] = i

function decodeBase58(s: string): Buffer | null {
  try {
    let n = 0n
    for (let i = 0; i < s.length; i++) {
      const v = B58_MAP[s[i]!]
      if (v === undefined) return null
      n = n * 58n + BigInt(v)
    }
    const bytes: number[] = []
    while (n > 0n) {
      bytes.push(Number(n & 0xffn))
      n >>= 8n
    }
    bytes.reverse()
    let leadingZeros = 0
    while (leadingZeros < s.length && s[leadingZeros] === '1') leadingZeros++
    return Buffer.concat([Buffer.alloc(leadingZeros, 0), Buffer.from(bytes)])
  } catch {
    return null
  }
}

// ------------------------------------------------------------------- CLI (strict fail-closed)
export interface CliConfig {
  mode: 'plan' | 'dry-run' | 'execute'
  execute: boolean
  explicitExecute: boolean
  explicitDryRun: boolean
  envDryRun: string | undefined
  lanes: Set<LaneName>
  skipFlush: boolean
}

export function parseCliArgs(argv: string[] = process.argv.slice(2), env: NodeJS.ProcessEnv = process.env): CliConfig {
  const hasFlag = (f: string) => argv.includes(f)
  const getVal = (name: string): string | null => {
    const eq = `${name}=`
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i]!
      if (a.startsWith(eq)) return a.slice(eq.length)
      if (a === name && i + 1 < argv.length) return argv[i + 1]!
    }
    return null
  }

  const isPlan = hasFlag('--plan')
  const explicitExecute = hasFlag('--execute')
  const explicitDryRun = hasFlag('--dry-run')
  const envDryRun = env.DRY_RUN
  const envAllowsLive = envDryRun === '0' || envDryRun?.toLowerCase() === 'false'
  const execute = !isPlan && !explicitDryRun && explicitExecute && envAllowsLive
  const mode: 'plan' | 'dry-run' | 'execute' = isPlan ? 'plan' : execute ? 'execute' : 'dry-run'

  const lanesRaw = getVal('--lanes')
  const lanes = new Set<LaneName>()
  if (lanesRaw) {
    for (const tok of lanesRaw.split(',').map((s) => s.trim()).filter(Boolean)) {
      if (!(DEFAULT_LANES as readonly string[]).includes(tok)) {
        throw new Error(`Unknown lane '${tok}'. Allowed: ${DEFAULT_LANES.join(', ')}`)
      }
      lanes.add(tok as LaneName)
    }
  } else {
    for (const l of DEFAULT_LANES) lanes.add(l)
  }

  return {
    mode,
    execute,
    explicitExecute,
    explicitDryRun,
    envDryRun,
    lanes,
    skipFlush: hasFlag('--skip-flush'),
  }
}

// ------------------------------------------------------------------- In-Memory Zero-Leak Vault Resolver
class ZeroLeakVaultResolver {
  private readonly vaultDir: string
  private readonly cache = new Map<string, Keypair>()
  private readonly missing = new Set<string>()
  private vaultIndex: Map<string, Array<{ secret_b64?: string; file?: string }>> | null = null

  constructor() {
    this.vaultDir = process.env.CLAIMS_VAULT_DIR || path.join(os.homedir(), 'claims_run_2026-11-24')
    const idPath = path.join(os.homedir(), '.config', 'solana', 'id.json')
    if (fs.existsSync(idPath)) {
      try {
        const raw = JSON.parse(fs.readFileSync(idPath, 'utf8'))
        if (Array.isArray(raw) && raw.length === 64) {
          const kp = Keypair.fromSecretKey(Uint8Array.from(raw))
          this.cache.set(kp.publicKey.toBase58(), kp)
        }
      } catch {
        /* ignore */
      }
    }
  }

  private ensureIndex(): Map<string, Array<{ secret_b64?: string; file?: string }>> {
    if (this.vaultIndex) return this.vaultIndex
    this.vaultIndex = new Map()
    if (!fs.existsSync(this.vaultDir)) return this.vaultIndex
    for (const fn of VAULT_FILENAMES) {
      const fp = path.join(this.vaultDir, fn)
      if (!fs.existsSync(fp)) continue
      try {
        const parsed = JSON.parse(fs.readFileSync(fp, 'utf8')) as {
          sol?: Record<string, { secret_b64?: string; file?: string }>
        }
        for (const [pub, rec] of Object.entries(parsed.sol ?? {})) {
          const list = this.vaultIndex.get(pub) ?? []
          list.push({ secret_b64: rec?.secret_b64, file: rec?.file })
          this.vaultIndex.set(pub, list)
        }
      } catch {
        /* ignore */
      }
    }
    return this.vaultIndex
  }

  resolve(pub: string): Keypair | null {
    const cached = this.cache.get(pub)
    if (cached) return cached
    if (this.missing.has(pub)) return null

    const recs = this.ensureIndex().get(pub) ?? []
    for (const rec of recs) {
      if (typeof rec.secret_b64 === 'string') {
        try {
          const raw = Buffer.from(rec.secret_b64, 'base64')
          const kp = raw.length === 64 ? Keypair.fromSecretKey(raw) : raw.length === 32 ? Keypair.fromSeed(raw) : null
          if (kp && kp.publicKey.toBase58() === pub) {
            this.cache.set(pub, kp)
            return kp
          }
        } catch {
          /* continue */
        }
      }
    }
    for (const rec of recs) {
      if (typeof rec.file !== 'string') continue
      const fullPath = path.isAbsolute(rec.file) ? rec.file : path.join(os.homedir(), rec.file)
      if (!fs.existsSync(fullPath)) continue
      try {
        const txt = fs.readFileSync(fullPath, 'utf8')
        try {
          const parsed = JSON.parse(txt)
          if (Array.isArray(parsed) && parsed.length === 64) {
            const kp = Keypair.fromSecretKey(Uint8Array.from(parsed))
            if (kp.publicKey.toBase58() === pub) {
              this.cache.set(pub, kp)
              return kp
            }
          }
        } catch {
          for (const m of txt.matchAll(/\[\s*((?:\d{1,3}\s*,\s*){63}\d{1,3})\s*,?\s*\]/g)) {
            const nums = m[1]!.split(',').map((s) => Number(s.trim()))
            if (nums.length === 64 && nums.every((n) => n >= 0 && n <= 255)) {
              try {
                const kp = Keypair.fromSecretKey(Uint8Array.from(nums))
                if (kp.publicKey.toBase58() === pub) {
                  this.cache.set(pub, kp)
                  return kp
                }
              } catch {
                /* continue */
              }
            }
          }
          for (const m of txt.matchAll(/(?<![1-9A-HJ-NP-Za-km-z])[1-9A-HJ-NP-Za-km-z]{85,90}(?![1-9A-HJ-NP-Za-km-z])/g)) {
            const b = decodeBase58(m[0]!)
            if (b && b.length === 64) {
              try {
                const kp = Keypair.fromSecretKey(b)
                if (kp.publicKey.toBase58() === pub) {
                  this.cache.set(pub, kp)
                  return kp
                }
              } catch {
                /* continue */
              }
            }
          }
        }
      } catch {
        /* continue */
      }
    }
    this.missing.add(pub)
    return null
  }
}

// ------------------------------------------------------------------- RPC & Tx helpers
function round(n: number, d = 6): number {
  const f = 10 ** d
  return Math.round(n * f) / f
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`
  const serialized = JSON.stringify(data, (_, v) => (typeof v === 'bigint' ? v.toString() : v), 2)
  fs.writeFileSync(tmp, serialized + '\n', 'utf8')
  fs.renameSync(tmp, filePath)
}

async function rawRpc<T>(method: string, params: unknown[]): Promise<T> {
  for (let attempt = 1; attempt <= 8; attempt++) {
    const res = await fetch(RPC_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    })
    if (res.status === 429 || res.status >= 500) {
      await sleep(500 * attempt + Math.floor(Math.random() * 250))
      continue
    }
    const json = (await res.json()) as { result?: T; error?: { code: number; message: string } }
    if (json.error) {
      if (attempt < 8 && (json.error.code === 429 || json.error.code === -32005)) {
        await sleep(500 * attempt + Math.floor(Math.random() * 250))
        continue
      }
      throw new Error(`RPC ${method} error ${json.error.code}: ${json.error.message}`)
    }
    return json.result as T
  }
  throw new Error(`RPC ${method} failed after retries`)
}

async function getMultipleAccountsRetry(conn: Connection, pks: PublicKey[]) {
  if (pks.length === 0) return []
  const out: Array<Awaited<ReturnType<Connection['getAccountInfo']>>> = []
  for (let i = 0; i < pks.length; i += 100) {
    const chunk = pks.slice(i, i + 100)
    let fetched: Array<Awaited<ReturnType<Connection['getAccountInfo']>>> | null = null
    for (let attempt = 1; attempt <= 8; attempt++) {
      try {
        fetched = await conn.getMultipleAccountsInfo(chunk, 'confirmed')
        break
      } catch (e) {
        if (attempt === 8) throw e
        await sleep(450 * attempt + Math.floor(Math.random() * 250))
      }
    }
    if (fetched) out.push(...fetched)
    if (pks.length > 300) await sleep(60)
  }
  return out
}

async function getBalanceRetry(conn: Connection, pk: PublicKey): Promise<number> {
  for (let attempt = 1; attempt <= 8; attempt++) {
    try {
      return await conn.getBalance(pk, 'confirmed')
    } catch (e) {
      if (attempt === 8) throw e
      await sleep(450 * attempt + Math.floor(Math.random() * 250))
    }
  }
  throw new Error(`getBalance failed for ${pk.toBase58().slice(0, 8)}`)
}

async function getLatestBlockhashRetry(conn: Connection) {
  for (let attempt = 1; attempt <= 8; attempt++) {
    try {
      return await conn.getLatestBlockhash('confirmed')
    } catch (e) {
      if (attempt === 8) throw e
      await sleep(450 * attempt + Math.floor(Math.random() * 250))
    }
  }
  throw new Error('getLatestBlockhash failed after retries')
}

export interface PlannedRecoveryTx {
  lane: LaneName
  label: string
  wallet: string
  signerKps: Keypair[]
  expectedGrossLamports: number
  cuLimit: number
  ixs: TransactionInstruction[]
}

export interface ExecutedTxReceipt {
  lane: LaneName
  label: string
  wallet: string
  dryRun: boolean
  status: 'SIM_OK' | 'CONFIRMED' | 'FAILED'
  txBytes: number
  cu: number
  sigVerify: true
  replaceRecentBlockhash: false
  expectedGrossSol: number
  simDelta331Lamports: number
  simDelta331Sol: number
  simDeltaWalletLamports: number
  sig: string | null
  error?: string
}

async function simulateAndMaybeExecuteTx(args: {
  conn: Connection
  manager: Keypair
  plan: PlannedRecoveryTx
  execute: boolean
}): Promise<ExecutedTxReceipt> {
  const { conn, manager, plan, execute } = args
  const payerStr = manager.publicKey.toBase58()
  const uniqueSigners: Keypair[] = [manager]
  const seenSigner = new Set<string>([payerStr])
  for (const kp of plan.signerKps) {
    const k = kp.publicKey.toBase58()
    if (!seenSigner.has(k)) {
      seenSigner.add(k)
      uniqueSigners.push(kp)
    }
  }
  const nonPayerSigners = uniqueSigners.filter((k) => !k.publicKey.equals(manager.publicKey))
  const inspectPks = [manager.publicKey, ...nonPayerSigners.map((k) => k.publicKey)]
  const inspectAddrs = inspectPks.map((p) => p.toBase58())

  const budgetIxs: TransactionInstruction[] = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: plan.cuLimit }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIO_FEE_MICRO_LAMPORTS }),
  ]

  let rawBytes!: Buffer
  let lastValidBlockHeight = 0
  let simUnits = 0
  let simDelta331 = 0
  let maxAbsNonPayerDelta = 0

  for (let attempt = 0; attempt < 3; attempt++) {
    const bh = await getLatestBlockhashRetry(conn)
    lastValidBlockHeight = bh.lastValidBlockHeight
    const tx = new Transaction({ feePayer: manager.publicKey, recentBlockhash: bh.blockhash })
    tx.add(...budgetIxs, ...plan.ixs)
    tx.sign(...uniqueSigners)
    rawBytes = tx.serialize()
    if (rawBytes.length > MAX_LEGACY_BYTES) {
      throw new Error(`Wire overflow on ${plan.label}: ${rawBytes.length} > ${MAX_LEGACY_BYTES}`)
    }

    const preBefore = await getMultipleAccountsRetry(conn, inspectPks)
    const preLams = preBefore.map((a) => a?.lamports ?? 0)

    const simResp = await rawRpc<{
      value: {
        err: unknown
        unitsConsumed?: number
        logs?: string[]
        accounts?: Array<{ lamports: number } | null>
      }
    }>('simulateTransaction', [
      rawBytes.toString('base64'),
      {
        encoding: 'base64',
        sigVerify: true,
        replaceRecentBlockhash: false,
        commitment: 'confirmed',
        accounts: { encoding: 'base64', addresses: inspectAddrs },
      },
    ])

    const preAfter = await getMultipleAccountsRetry(conn, inspectPks)
    const concurrentMoved = preAfter.some((a, i) => (a?.lamports ?? 0) !== preLams[i])

    const val = simResp.value
    simUnits = val.unitsConsumed ?? 0
    if (val.err !== null) {
      const errStr = JSON.stringify(val.err)
      log(`  [SIM FAIL] ${plan.label}: ${errStr} | logs=${(val.logs ?? []).slice(-6).join(' | ')}`)
      return {
        lane: plan.lane,
        label: plan.label,
        wallet: plan.wallet,
        dryRun: !execute,
        status: 'FAILED',
        txBytes: rawBytes.length,
        cu: simUnits,
        sigVerify: true,
        replaceRecentBlockhash: false,
        expectedGrossSol: round(plan.expectedGrossLamports / LAMPORTS_PER_SOL, 6),
        simDelta331Lamports: 0,
        simDelta331Sol: 0,
        simDeltaWalletLamports: 0,
        sig: null,
        error: errStr,
      }
    }

    if (concurrentMoved) {
      if (attempt < 2) {
        log(`  [bracket retry] concurrent balance move during ${plan.label}; retrying...`)
        await sleep(450)
        continue
      }
      throw new Error(`CONCURRENT_BALANCE_MOVED on ${plan.label}`)
    }

    if (!Array.isArray(val.accounts) || val.accounts.length < inspectPks.length || !val.accounts[0]) {
      throw new Error(`SIM_POST_ACCOUNTS_MISSING on ${plan.label}`)
    }

    const postFpLam = val.accounts[0].lamports
    simDelta331 = postFpLam - preLams[0]!
    if (postFpLam < Math.round(MIN_POST_331_SOL * LAMPORTS_PER_SOL)) {
      throw new Error(`FLOOR_BREACH on ${plan.label}: post331=${postFpLam / LAMPORTS_PER_SOL}`)
    }

    maxAbsNonPayerDelta = 0
    for (let i = 1; i < inspectPks.length; i++) {
      const postW = val.accounts[i] ? val.accounts[i]!.lamports : 0
      const dW = postW - preLams[i]!
      if (dW !== 0) {
        throw new Error(
          `OPSEC INVARIANT FAILED on ${plan.label}: signer ${inspectAddrs[i]!.slice(0, 8)} delta=${dW} (expected 0)`,
        )
      }
      maxAbsNonPayerDelta = Math.max(maxAbsNonPayerDelta, Math.abs(dW))
    }

    if (simDelta331 <= 0) {
      throw new Error(`PROFIT GATE FAILED on ${plan.label}: simDelta331=${simDelta331} <= 0`)
    }
    break
  }

  log(
    `  [SIM OK] ${plan.label}: bytes=${rawBytes.length} cu=${simUnits} sigVerify=true ` +
      `delta331=+${round(simDelta331 / LAMPORTS_PER_SOL, 6)} SOL deltaSigners=${maxAbsNonPayerDelta}`,
  )

  if (!execute) {
    return {
      lane: plan.lane,
      label: plan.label,
      wallet: plan.wallet,
      dryRun: true,
      status: 'SIM_OK',
      txBytes: rawBytes.length,
      cu: simUnits,
      sigVerify: true,
      replaceRecentBlockhash: false,
      expectedGrossSol: round(plan.expectedGrossLamports / LAMPORTS_PER_SOL, 6),
      simDelta331Lamports: simDelta331,
      simDelta331Sol: round(simDelta331 / LAMPORTS_PER_SOL, 6),
      simDeltaWalletLamports: 0,
      sig: null,
    }
  }

  const sig = await rawRpc<string>('sendTransaction', [
    rawBytes.toString('base64'),
    { encoding: 'base64', skipPreflight: true, maxRetries: 3 },
  ])
  log(`  [LIVE SENT] ${plan.label}: ${sig}`)
  const conf = await confirmByPolling(conn, sig, lastValidBlockHeight, 90_000, rawBytes)
  if (conf.err) {
    const errStr = typeof conf.err === 'string' ? conf.err : JSON.stringify(conf.err)
    log(`  [LIVE FAILED] ${plan.label}: ${sig} err=${errStr}`)
    return {
      lane: plan.lane,
      label: plan.label,
      wallet: plan.wallet,
      dryRun: false,
      status: 'FAILED',
      txBytes: rawBytes.length,
      cu: simUnits,
      sigVerify: true,
      replaceRecentBlockhash: false,
      expectedGrossSol: round(plan.expectedGrossLamports / LAMPORTS_PER_SOL, 6),
      simDelta331Lamports: 0,
      simDelta331Sol: 0,
      simDeltaWalletLamports: 0,
      sig,
      error: errStr,
    }
  }
  log(`  [LIVE CONFIRMED] ${plan.label}: ${sig} (+${round(simDelta331 / LAMPORTS_PER_SOL, 6)} SOL -> 331n!)`)

  accruePendingProceedsSplit({
    source: 'remaining_rescue',
    grossLamports: BigInt(simDelta331),
    label: `${plan.label}:${sig.slice(0, 10)}`,
    dryRun: false,
  })

  return {
    lane: plan.lane,
    label: plan.label,
    wallet: plan.wallet,
    dryRun: false,
    status: 'CONFIRMED',
    txBytes: rawBytes.length,
    cu: simUnits,
    sigVerify: true,
    replaceRecentBlockhash: false,
    expectedGrossSol: round(plan.expectedGrossLamports / LAMPORTS_PER_SOL, 6),
    simDelta331Lamports: simDelta331,
    simDelta331Sol: round(simDelta331 / LAMPORTS_PER_SOL, 6),
    simDeltaWalletLamports: 0,
    sig,
  }
}

// ------------------------------------------------------------------- Lane Builders

/** Lane R1: Token-2022 SIMD-0194 WithdrawExcessLamports [38] across all owned live surplus mints (~883 mints -> +0.682 SOL!) */
async function planT22ExcessMints(
  conn: Connection,
  manager: Keypair,
  resolver: ZeroLeakVaultResolver,
): Promise<PlannedRecoveryTx[]> {
  const candSet = new Set<string>()
  const home = os.homedir()
  const t10Dir = path.join(home, 'Documents', 'Codex', '2026-11-03', 'task-10')
  const claimsDir = process.env.CLAIMS_VAULT_DIR || path.join(home, 'claims_run_2026-11-24')

  const t10NonFee = path.join(t10Dir, 'token22_nonfee_roles_fresh_readonly.public.json')
  if (fs.existsSync(t10NonFee)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(t10NonFee, 'utf8')) as { checked?: Record<string, unknown> }
      for (const pk of Object.keys(parsed.checked ?? {})) candSet.add(pk)
    } catch {
      /* ignore */
    }
  }
  if (fs.existsSync(t10Dir)) {
    try {
      for (const f of fs.readdirSync(t10Dir)) {
        const m = f.match(/^token22_continuation_mint_([1-9A-HJ-NP-Za-km-z]{32,44})\.public\.json$/)
        if (m) candSet.add(m[1]!)
      }
    } catch {
      /* ignore */
    }
  }
  for (const fn of ['wave2_scan_report.json', 'solana_scan_report.json']) {
    const fp = path.join(claimsDir, fn)
    if (!fs.existsSync(fp)) continue
    try {
      const parsed = JSON.parse(fs.readFileSync(fp, 'utf8')) as {
        sol_others?: Array<{ pub?: string; owner?: string }>
        t22_auth_hits?: Array<{ mint?: string }>
      }
      for (const x of parsed.sol_others ?? []) {
        if (x.owner === TOKEN_2022_PROGRAM_ID.toBase58() && x.pub) candSet.add(x.pub)
      }
      for (const x of parsed.t22_auth_hits ?? []) {
        if (x.mint) candSet.add(x.mint)
      }
    } catch {
      /* ignore */
    }
  }
  const treasurePath = path.join(STATE_DIR, 'creative_treasure_audit.json')
  if (fs.existsSync(treasurePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(treasurePath, 'utf8')) as {
        pillar1_token2022AndTransferHooks?: { withheldAccountsRawScan?: Array<{ mint?: string }> }
      }
      for (const x of parsed.pillar1_token2022AndTransferHooks?.withheldAccountsRawScan ?? []) {
        if (x.mint) candSet.add(x.mint)
      }
    } catch {
      /* ignore */
    }
  }

  const candList = Array.from(candSet)
  if (candList.length === 0) return []
  const infos = await getMultipleAccountsRetry(conn, candList.map((m) => new PublicKey(m)))

  const byAuth = new Map<string, Array<{ mint: PublicKey; excess: number }>>()
  candList.forEach((pkStr, idx) => {
    const acc = infos[idx]
    if (!acc || !acc.owner.equals(TOKEN_2022_PROGRAM_ID) || acc.data.length < 82) return
    if (acc.data.length > 165 && acc.data[165] !== 1) return
    const excess = acc.lamports - rentExemptMin(acc.data.length)
    if (excess <= 20_000) return
    if (acc.data.readUInt32LE(0) !== 1) return
    const authStr = new PublicKey(acc.data.subarray(4, 36)).toBase58()
    const kp = resolver.resolve(authStr)
    if (!kp) return
    const list = byAuth.get(authStr) ?? []
    list.push({ mint: new PublicKey(pkStr), excess })
    byAuth.set(authStr, list)
  })

  // Batch 20 mints per tx (each ix adds 1 unique pubkey = 32B + 7B ix = 39B -> 20*39 + ~300B = ~1,080B <= 1,215B!)
  const plans: PlannedRecoveryTx[] = []
  const sortedAuths = Array.from(byAuth.entries()).sort(
    (a, b) => b[1].reduce((s, x) => s + x.excess, 0) - a[1].reduce((s, x) => s + x.excess, 0),
  )
  for (const [authStr, items] of sortedAuths) {
    const kp = resolver.resolve(authStr)!
    for (let i = 0; i < items.length; i += 20) {
      const batch = items.slice(i, i + 20)
      const gross = batch.reduce((s, x) => s + x.excess, 0)
      if (gross <= 20_000) continue
      const ixs = batch.map(
        (x) =>
          new TransactionInstruction({
            programId: TOKEN_2022_PROGRAM_ID,
            keys: [
              { pubkey: x.mint, isSigner: false, isWritable: true },
              { pubkey: manager.publicKey, isSigner: false, isWritable: true },
              { pubkey: kp.publicKey, isSigner: true, isWritable: false },
            ],
            data: Buffer.from([38]),
          }),
      )
      const batchNo = Math.floor(i / 20) + 1
      plans.push({
        lane: 't22-excess',
        label: `t22-excess:${authStr.slice(0, 6)}#b${batchNo}(${batch.length}x)`,
        wallet: authStr,
        signerKps: [kp],
        expectedGrossLamports: gross,
        cuLimit: 25_000 + batch.length * 4_000,
        ixs,
      })
    }
  }
  return plans
}

/** Lane R2: Task-10 Meteora DLMM v2 non-empty position (`FZjEDzUa...` on `7vhdptyY`) */
async function planDlmmTask10(
  conn: Connection,
  manager: Keypair,
  resolver: ZeroLeakVaultResolver,
): Promise<PlannedRecoveryTx[]> {
  const posPk = new PublicKey(TASK10_DLMM_TARGET.position)
  const lbPairPk = new PublicKey(TASK10_DLMM_TARGET.lbPair)
  const [posAcc, lbAcc] = await getMultipleAccountsRetry(conn, [posPk, lbPairPk])
  if (!posAcc || !lbAcc || posAcc.data.length < 7920) return []

  const ownerPk = new PublicKey(posAcc.data.subarray(40, 72))
  const ownerKp = resolver.resolve(ownerPk.toBase58())
  if (!ownerKp) return []

  const lowerBinId = posAcc.data.readInt32LE(7912)
  const upperBinId = posAcc.data.readInt32LE(7916)
  const tokenXMint = new PublicKey(lbAcc.data.subarray(88, 120))
  const tokenYMint = new PublicKey(lbAcc.data.subarray(120, 152))
  const reserveX = new PublicKey(lbAcc.data.subarray(152, 184))
  const reserveY = new PublicKey(lbAcc.data.subarray(184, 216))

  const deriveBA = (idx: number) => {
    const b = Buffer.alloc(8)
    b.writeBigInt64LE(BigInt(idx), 0)
    return PublicKey.findProgramAddressSync([Buffer.from('bin_array'), lbPairPk.toBuffer(), b], METEORA_DLMM_PROGRAM)[0]
  }
  const baLower = deriveBA(Math.floor(lowerBinId / 70))
  const baUpper = deriveBA(Math.floor(upperBinId / 70))
  const [eventAuth] = PublicKey.findProgramAddressSync([Buffer.from('__event_authority')], METEORA_DLMM_PROGRAM)

  let hasLiq = false
  for (let i = 0; i < 70; i++) {
    if (posAcc.data.readBigUInt64LE(72 + i * 16) > 0n || posAcc.data.readBigUInt64LE(72 + i * 16 + 8) > 0n) {
      hasLiq = true
      break
    }
  }

  const userTokenX = getAssociatedTokenAddressSync(tokenXMint, ownerPk, true, TOKEN_PROGRAM_ID)
  const userTokenY = getAssociatedTokenAddressSync(tokenYMint, ownerPk, true, TOKEN_PROGRAM_ID)
  const ixs: TransactionInstruction[] = []

  if (hasLiq) {
    ixs.push(
      createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, userTokenX, ownerPk, tokenXMint, TOKEN_PROGRAM_ID),
      createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, userTokenY, ownerPk, tokenYMint, TOKEN_PROGRAM_ID),
    )
    const rmData = Buffer.alloc(8 + 4 + 4 + 2)
    DISC.dlmmRemoveLiqByRange.copy(rmData, 0)
    rmData.writeInt32LE(lowerBinId, 8)
    rmData.writeInt32LE(upperBinId, 12)
    rmData.writeUInt16LE(10_000, 16)
    ixs.push(
      new TransactionInstruction({
        programId: METEORA_DLMM_PROGRAM,
        keys: [
          { pubkey: posPk, isSigner: false, isWritable: true },
          { pubkey: lbPairPk, isSigner: false, isWritable: true },
          { pubkey: METEORA_DLMM_PROGRAM, isSigner: false, isWritable: false },
          { pubkey: userTokenX, isSigner: false, isWritable: true },
          { pubkey: userTokenY, isSigner: false, isWritable: true },
          { pubkey: reserveX, isSigner: false, isWritable: true },
          { pubkey: reserveY, isSigner: false, isWritable: true },
          { pubkey: tokenXMint, isSigner: false, isWritable: false },
          { pubkey: tokenYMint, isSigner: false, isWritable: false },
          { pubkey: baLower, isSigner: false, isWritable: true },
          { pubkey: baUpper, isSigner: false, isWritable: true },
          { pubkey: ownerPk, isSigner: true, isWritable: false },
          { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
          { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
          { pubkey: eventAuth, isSigner: false, isWritable: false },
          { pubkey: METEORA_DLMM_PROGRAM, isSigner: false, isWritable: false },
        ],
        data: rmData,
      }),
    )
    ixs.push(
      new TransactionInstruction({
        programId: METEORA_DLMM_PROGRAM,
        keys: [
          { pubkey: lbPairPk, isSigner: false, isWritable: true },
          { pubkey: posPk, isSigner: false, isWritable: true },
          { pubkey: baLower, isSigner: false, isWritable: true },
          { pubkey: baUpper, isSigner: false, isWritable: true },
          { pubkey: ownerPk, isSigner: true, isWritable: false },
          { pubkey: reserveX, isSigner: false, isWritable: true },
          { pubkey: reserveY, isSigner: false, isWritable: true },
          { pubkey: userTokenX, isSigner: false, isWritable: true },
          { pubkey: userTokenY, isSigner: false, isWritable: true },
          { pubkey: tokenXMint, isSigner: false, isWritable: false },
          { pubkey: tokenYMint, isSigner: false, isWritable: false },
          { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
          { pubkey: eventAuth, isSigner: false, isWritable: false },
          { pubkey: METEORA_DLMM_PROGRAM, isSigner: false, isWritable: false },
        ],
        data: DISC.dlmmClaimFee,
      }),
    )
  }

  ixs.push(
    new TransactionInstruction({
      programId: METEORA_DLMM_PROGRAM,
      keys: [
        { pubkey: posPk, isSigner: false, isWritable: true },
        { pubkey: ownerPk, isSigner: true, isWritable: false },
        { pubkey: manager.publicKey, isSigner: false, isWritable: true },
        { pubkey: eventAuth, isSigner: false, isWritable: false },
        { pubkey: METEORA_DLMM_PROGRAM, isSigner: false, isWritable: false },
      ],
      data: DISC.dlmmClosePosition2,
    }),
  )

  if (hasLiq && tokenYMint.equals(WSOL_MINT)) {
    ixs.push(createCloseAccountInstruction(userTokenY, manager.publicKey, ownerPk, [], TOKEN_PROGRAM_ID))
  }

  return [
    {
      lane: 'dlmm-task10',
      label: `dlmm-task10:${ownerPk.toBase58().slice(0, 6)}:${posPk.toBase58().slice(0, 6)}`,
      wallet: ownerPk.toBase58(),
      signerKps: [ownerKp],
      expectedGrossLamports: posAcc.lamports,
      cuLimit: 1_200_000,
      ixs,
    },
  ]
}

/** Lane R3: 17 dead OWP Token-2022 NFTs on 4e6sU9tj belonging strictly to closed fork EiHynZx5 */
async function planDeadOwpFork(
  conn: Connection,
  manager: Keypair,
  resolver: ZeroLeakVaultResolver,
): Promise<PlannedRecoveryTx[]> {
  const [pdCheck] = await getMultipleAccountsRetry(conn, [CUSTOM_CLOSED_ORCA_PD])
  if (pdCheck !== null) {
    log('  [SAFETY SKIP] dead-owp-fork: EiHynZx5 ProgramData is NOT null — refusing to burn!')
    return []
  }

  const ownerPk = new PublicKey(DEAD_OWP_4E6S_OWNER)
  const ownerKp = resolver.resolve(DEAD_OWP_4E6S_OWNER)
  if (!ownerKp) return []

  const t22Accts = await rawRpc<{
    value: Array<{ pubkey: string; account: { lamports: number; data: [string, string] } }>
  }>('getTokenAccountsByOwner', [
    DEAD_OWP_4E6S_OWNER,
    { programId: TOKEN_2022_PROGRAM_ID.toBase58() },
    { encoding: 'base64' },
  ])

  const candidates: Array<{
    ata: PublicKey
    mint: PublicKey
    amount: bigint
    lamports: number
    forkPda: PublicKey
    realPda: PublicKey
  }> = []

  for (const row of t22Accts.value ?? []) {
    const buf = Buffer.from(row.account.data[0], 'base64')
    try {
      const ua = unpackAccount(
        new PublicKey(row.pubkey),
        { data: buf, executable: false, lamports: row.account.lamports, owner: TOKEN_2022_PROGRAM_ID },
        TOKEN_2022_PROGRAM_ID,
      )
      if (ua.isFrozen) continue
      const tfa = getTransferFeeAmount(ua)
      if (tfa && tfa.withheldAmount > 0n) continue
      if (ua.amount !== 1n) continue
      const [forkPda] = PublicKey.findProgramAddressSync([Buffer.from('position'), ua.mint.toBuffer()], CUSTOM_CLOSED_ORCA_FORK)
      const [realPda] = PublicKey.findProgramAddressSync([Buffer.from('position'), ua.mint.toBuffer()], REAL_ORCA_WHIRLPOOL)
      candidates.push({ ata: ua.address, mint: ua.mint, amount: ua.amount, lamports: row.account.lamports, forkPda, realPda })
    } catch {
      /* ignore */
    }
  }
  if (candidates.length === 0) return []

  const checkPks = candidates.flatMap((c) => [c.forkPda, c.realPda])
  const infos = await getMultipleAccountsRetry(conn, checkPks)
  const verifiedDead = candidates.filter((_, idx) => {
    const forkAcc = infos[idx * 2]
    const realAcc = infos[idx * 2 + 1]
    return !!forkAcc && forkAcc.owner.equals(CUSTOM_CLOSED_ORCA_FORK) && realAcc === null
  })
  if (verifiedDead.length === 0) return []

  const plans: PlannedRecoveryTx[] = []
  for (let i = 0; i < verifiedDead.length; i += 7) {
    const batch = verifiedDead.slice(i, i + 7)
    const ixs: TransactionInstruction[] = []
    let gross = 0
    for (const item of batch) {
      gross += item.lamports
      ixs.push(createBurnInstruction(item.ata, item.mint, ownerPk, item.amount, [], TOKEN_2022_PROGRAM_ID))
      ixs.push(createCloseAccountInstruction(item.ata, manager.publicKey, ownerPk, [], TOKEN_2022_PROGRAM_ID))
    }
    plans.push({
      lane: 'dead-owp-fork',
      label: `dead-owp-fork:4e6sU9#b${Math.floor(i / 7) + 1}(${batch.length}x)`,
      wallet: DEAD_OWP_4E6S_OWNER,
      signerKps: [ownerKp],
      expectedGrossLamports: gross,
      cuLimit: 50_000 + batch.length * 18_000,
      ixs,
    })
  }
  return plans
}

/** Lane R4: Non-destructive SIMD-0194 WithdrawExcessLamports [38] on retained Token-2022 ATAs (leaves NFTs 100% intact!) */
async function planT22ExcessAtas(
  manager: Keypair,
  resolver: ZeroLeakVaultResolver,
): Promise<PlannedRecoveryTx[]> {
  const plans: PlannedRecoveryTx[] = []
  for (const w of T22_EXCESS_ATA_WALLETS) {
    const kp = resolver.resolve(w)
    if (!kp) continue
    const res = await rawRpc<{
      value: Array<{ pubkey: string; account: { lamports: number; data: [string, string] } }>
    }>('getTokenAccountsByOwner', [w, { programId: TOKEN_2022_PROGRAM_ID.toBase58() }, { encoding: 'base64' }])

    const items: Array<{ ata: PublicKey; excess: number }> = []
    for (const row of res.value ?? []) {
      const buf = Buffer.from(row.account.data[0], 'base64')
      const excess = row.account.lamports - rentExemptMin(buf.length)
      if (excess <= 20_000) continue
      items.push({ ata: new PublicKey(row.pubkey), excess })
    }
    if (items.length === 0) continue

    for (let i = 0; i < items.length; i += 20) {
      const batch = items.slice(i, i + 20)
      const gross = batch.reduce((s, x) => s + x.excess, 0)
      if (gross <= 20_000) continue
      const ixs = batch.map(
        (x) =>
          new TransactionInstruction({
            programId: TOKEN_2022_PROGRAM_ID,
            keys: [
              { pubkey: x.ata, isSigner: false, isWritable: true },
              { pubkey: manager.publicKey, isSigner: false, isWritable: true },
              { pubkey: kp.publicKey, isSigner: true, isWritable: false },
            ],
            data: Buffer.from([38]),
          }),
      )
      plans.push({
        lane: 't22-excess-atas',
        label: `t22-excess-atas:${w.slice(0, 6)}(${batch.length}x)`,
        wallet: w,
        signerKps: [kp],
        expectedGrossLamports: gross,
        cuLimit: 25_000 + batch.length * 4_000,
        ixs,
      })
    }
  }
  return plans
}

// ------------------------------------------------------------------- Main
async function main() {
  const cli = parseCliArgs()
  const conn = createConnection()
  const manager = loadManagerKeypair()
  const resolver = new ZeroLeakVaultResolver()
  const start331Lam = await getBalanceRetry(conn, manager.publicKey)

  log(
    `[41_remaining_surfaces] mode=${cli.mode.toUpperCase()} execute=${cli.execute} ` +
      `lanes=[${Array.from(cli.lanes).join(',')}] payer=${manager.publicKey.toBase58().slice(0, 8)} ` +
      `start331=${round(start331Lam / LAMPORTS_PER_SOL, 6)} SOL`,
  )

  const plans: PlannedRecoveryTx[] = []
  if (cli.lanes.has('t22-excess')) plans.push(...(await planT22ExcessMints(conn, manager, resolver)))
  if (cli.lanes.has('dlmm-task10')) plans.push(...(await planDlmmTask10(conn, manager, resolver)))
  if (cli.lanes.has('dead-owp-fork')) plans.push(...(await planDeadOwpFork(conn, manager, resolver)))
  if (cli.lanes.has('t22-excess-atas')) plans.push(...(await planT22ExcessAtas(manager, resolver)))

  const totalExpectedSol = round(plans.reduce((s, p) => s + p.expectedGrossLamports, 0) / LAMPORTS_PER_SOL, 6)
  log(`[41_remaining_surfaces] Planned ${plans.length} txs | expectedGross=${totalExpectedSol} SOL`)

  if (cli.mode === 'plan') {
    for (const p of plans) {
      log(`  [PLAN] ${p.lane.padEnd(16)} ${p.label.padEnd(32)} +${round(p.expectedGrossLamports / LAMPORTS_PER_SOL, 6)} SOL`)
    }
    return
  }

  const receipts: ExecutedTxReceipt[] = []
  for (const plan of plans) {
    try {
      const r = await simulateAndMaybeExecuteTx({ conn, manager, plan, execute: cli.execute })
      receipts.push(r)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      log(`  [ERROR] ${plan.label}: ${msg}`)
      receipts.push({
        lane: plan.lane,
        label: plan.label,
        wallet: plan.wallet,
        dryRun: !cli.execute,
        status: 'FAILED',
        txBytes: 0,
        cu: 0,
        sigVerify: true,
        replaceRecentBlockhash: false,
        expectedGrossSol: round(plan.expectedGrossLamports / LAMPORTS_PER_SOL, 6),
        simDelta331Lamports: 0,
        simDelta331Sol: 0,
        simDeltaWalletLamports: 0,
        sig: null,
        error: msg,
      })
    }
  }

  const ok = receipts.filter((r) => r.status === 'SIM_OK' || r.status === 'CONFIRMED')
  const failed = receipts.filter((r) => r.status === 'FAILED')
  const totalNetLam = ok.reduce((s, r) => s + r.simDelta331Lamports, 0)
  const totalNetSol = round(totalNetLam / LAMPORTS_PER_SOL, 6)

  let flushSummary: unknown = null
  if (cli.execute && ok.length > 0 && !cli.skipFlush) {
    flushSummary = await flushCombinedProceedsSplits({
      conn,
      manager,
      floorSol: MIN_POST_331_SOL,
      dryRun: false,
      label: 'remaining_rescue:post-wave1',
    })
  }

  const end331Lam = await getBalanceRetry(conn, manager.publicKey)
  log(
    `[41_remaining_surfaces] DONE mode=${cli.mode.toUpperCase()} ok=${ok.length}/${receipts.length} failed=${failed.length} ` +
      `totalNet=${totalNetSol} SOL end331=${round(end331Lam / LAMPORTS_PER_SOL, 6)} SOL splitRecipient=${PROCEEDS_SPLIT_RECIPIENT_STR.slice(0, 8)}`,
  )

  if (cli.execute) {
    writeJsonAtomic(REMAINING_W1_STATE_FILE, {
      schemaVersion: '1.0.0',
      executedAtUtc: new Date().toISOString(),
      payer: manager.publicKey.toBase58(),
      start331Sol: round(start331Lam / LAMPORTS_PER_SOL, 6),
      end331Sol: round(end331Lam / LAMPORTS_PER_SOL, 6),
      okCount: ok.length,
      failedCount: failed.length,
      totalNetSol,
      flushSummary,
      receipts,
    })
  }

  if (failed.length > 0) process.exitCode = 1
}

if (import.meta.main) {
  main().catch((e) => {
    log(`[41_remaining_surfaces] FATAL: ${e instanceof Error ? e.message : String(e)}`)
    process.exit(1)
  })
}
