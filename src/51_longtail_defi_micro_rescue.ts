#!/usr/bin/env bun
/**
 * 51_longtail_defi_micro_rescue.ts — Long-Tail DeFi & Hidden LST Micro-Rescue Sweeper
 *
 * Recovers ~+0.049 SOL (~$3.50) across verified clean, locally-signable targets from #668/#669/#670/#672:
 *   1. empty-atas (6NvKjD47, clean 0-SOL EOA):
 *      - Dynamically scans SPL + Token-2022 ATAs and strictly filters: amount === 0, unfrozen,
 *        withheld === 0, closeAuthority === null || wallet, no ConfidentialTransferAccount,
 *        and never toroSOL (Gmd2K22W). (#672 confirmed 21/22 external gasless closeAuth + 1 CT -> 0.)
 *   2. musol (F2ic4VbR, clean 0-SOL EOA):
 *      - Cranks stale SPoo1Ku8 StakePool muPhLCLW (UpdateValidatorListBalance + UpdateStakePoolBalance),
 *        redeems 0.021045236 $0-quoted muSOL via WithdrawSol directly to 331n, transfers 55.57 BONK
 *        to 331n (guarded by live mgrBonkAta check, else burn), burns #670-cleared dead $0 BnusRWsC LP,
 *        and closes all 3 ATAs -> +0.027941 SOL in 1 atomic tx!
 *   3. marginfi (FK5odhCy, clean EOA, Marginfi v2 DaBLU4R6):
 *      - Tx 3A-1: Dynamically checks 331n balances for BONK/wBTC/mSOL (with automatic 0.01 USDC -> mint
 *        Jupiter fallback if src/50 already rebalanced mSOL), creates idempotent FK5odhCy temp ATAs,
 *        and calls Marginfi lending_account_repay(repay_all=true).
 *      - Tx 3A-2 (v0): Swaps 0.01 USDC (~0.00014 SOL, wrapAndUnwrapSol=false, strips unused 331n stSOL
 *        ATA setup ix -> NEVER touches Keeper's canonical 331n WSOL ATA!) -> stSOL directly into
 *        FK5odhCy's stSOL ATA + lending_account_repay(repay_all=true).
 *      - Tx 3B-1: Dynamically re-reads DaBLU4R6 post-repay (0 liabilities), withdraws assets in order
 *        JitoSOL -> SOL (via ephemeral WSOL closed in-tx) -> USDC passing exact RiskEngine remaining
 *        accounts [remainingBank, ...remainingBank.oracleKeys] decoded from Bank offset 610, then
 *        calls marginfi_account_close (+0.016982 SOL rent -> 331n).
 *      - Tx 3B-2: Refunds leftover BONK/wBTC/mSOL to live-verified 331n ATAs (else burns dust),
 *        burns leftover stSOL dust, and closes all 4 temp FK5odhCy ATAs -> 100% rent refunded to 331n!
 *
 * Security & OPSEC invariants:
 *   - Fail-closed CLI: defaults to DRY_RUN=1. Live sends require BOTH `DRY_RUN=0` AND `--execute`.
 *   - ZERO DRY-RUN STATE MUTATION: never writes state or accrues proceeds split unless live confirmed.
 *   - 331n is ALWAYS feePayer; deltaWallet === 0 on every non-331n signer; post331 >= 0.25 SOL.
 *   - Every tx pre-simulated with `sigVerify: true`, `replaceRecentBlockhash: false`, non-null `val.accounts`,
 *     and 5-attempt `preBefore === preAfter` lamport bracket retry loop (tolerating concurrent Keeper/Fleet).
 *   - Live sends confirmed via `confirmByPolling(..., rawBytes)` (90s timeout) with `conf.err === null` gate.
 *   - 1% proceeds split accrued per-lane NET (`dryRun: false`) via `lib_proceeds_split.ts` v2 (`>= $1.10`).
 *   - Zero hardcoded home paths; zero private key/secret prints.
 *
 * Usage:
 *   DRY_RUN=1 bun run src/51_longtail_defi_micro_rescue.ts --plan
 *   DRY_RUN=1 bun run src/51_longtail_defi_micro_rescue.ts --lane all
 *   DRY_RUN=0 bun run src/51_longtail_defi_micro_rescue.ts --lane all --execute
 */

import fs from 'fs'
import os from 'os'
import path from 'path'
import crypto from 'crypto'
import {
  AddressLookupTableAccount,
  ComputeBudgetProgram,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  StakeProgram,
  SYSVAR_CLOCK_PUBKEY,
  SYSVAR_STAKE_HISTORY_PUBKEY,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'
import {
  ExtensionType,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createBurnInstruction,
  createCloseAccountInstruction,
  createInitializeAccountInstruction,
  createTransferInstruction,
  getAssociatedTokenAddressSync,
  getExtensionTypes,
  getTransferFeeAmount,
  unpackAccount,
} from '@solana/spl-token'
import {
  PROCEEDS_SPLIT_RECIPIENT_STR,
  accruePendingProceedsSplit,
  flushCombinedProceedsSplits,
} from './lib_proceeds_split'

// ------------------------------------------------------------------- constants
const SCRIPT_VERSION = '1.0.0'
const ROOT_DIR = path.resolve(import.meta.dir, '..')
const STATE_DIR = path.join(ROOT_DIR, 'state')
const STATE_FILE = path.join(STATE_DIR, 'longtail_defi_micro_rescue_state.json')
const PROCEEDS_SOURCE = 'longtail_defi_micro_rescue'
const HOOKED_KEYPAIR_PATH = process.env.HOOKED_KEYPAIR_PATH || path.join(os.homedir(), 'hooked.json')
const VAULT_DIR = process.env.CLAIMS_VAULT_DIR || path.join(os.homedir(), 'claims_run_2026-11-24')

const VAULT_FILENAMES = [
  'local_vault.json',
  'gmail_vault.json',
  'gdrive_vault.json',
  'gdrive_ft_vault.json',
  'blindspot_vault.json',
  'local_p2_vault.json',
  'gmail_p2_vault.json',
] as const

const EXPECTED_MANAGER = '331nEBz4i3XjyaUHVyHnpw9xBoW7D6P1qMPnUPd76Mth'

// Targets
const WALLET_6NV = '6NvKjD476zgAjNavzhpQ1jD2ZAE6hBfdGKDbn5FrjbWw'
const WALLET_F2IC = 'F2ic4VbRxHPUcCAWJjnp2mothrcivqyWMwtfF7E7xA3N'
const WALLET_FK5 = 'FK5odhCycBgJjTws8i4AAFannhmbhao6KYzN6BEf5dDE'

// Strictly protected mints (NEVER touch!)
const TOROSOL_MINT = 'Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt'
const PROTECTED_MINTS = new Set<string>([TOROSOL_MINT])

// Lane #2: F2ic4VbR muSOL SPL StakePool + #670-cleared dead FUNZ2Hup LP (BnusRWsC) & BONK dust ATA
const SPL_STAKE_POOL_PROGRAM = new PublicKey('SPoo1Ku8WFXoNDMHPsrGSTSG1Y47rzgn41SLUNakuHy')
const MUSOL_POOL_PK = new PublicKey('muPhLCLW39JpRNwVSETMUmRzpq6ASfoMC6XBphCAENy')
const MUSOL_MINT_PK = new PublicKey('muSoLw3jb1Rz3vX2KT1QDZB7FwUCuTdhxzuvfRm5aWs')
const MUSOL_ATA_PK = new PublicKey('BPRe4gJJyHsvLM6hTFjcTtt4pPDFk2G8pwjyVMbDkftN')
const F2IC_BNUS_MINT_PK = new PublicKey('BnusRWsCkmWpErdqeQ3BZgy4ackEw31h5o1rb43SBFQ4')
const F2IC_BNUS_ATA_PK = new PublicKey('6YVbNYWLNxAhF11UwSaqJAFYoDdW6k7bTcmsh164YZyq')
const F2IC_BONK_ATA_PK = new PublicKey('5rcuJ4WvFd72Lpfiy2RrjZGuAUegGkbfcc2ByYj7AoN7')

// Lane #3: Marginfi v2 DaBLU4R6
const MARGINFI_PROGRAM = new PublicKey('MFv2hWf31Z9kbCa1snEPYctwafyhdvnV7FZnsebVacA')
const MARGINFI_GROUP_PK = new PublicKey('4qp6Fx6tnZkY5Wropq9wUYgtFxXKwE6viZxFHg3rdAG8')
const MARGINFI_ACC_PK = new PublicKey('DaBLU4R6wtZ2kcCKmVu1biTWkcgxpwy8dCEwQad3wZjr')

const WSOL_MINT = new PublicKey('So11111111111111111111111111111111111111112')
const BONK_MINT = new PublicKey('DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263')
const WBTC_MINT = new PublicKey('3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh')
const STSOL_MINT = new PublicKey('7dHbWXmci3dT8UFYWYZweBLXgycu7Y3iL6trKn1Y7ARj')
const MSOL_MINT = new PublicKey('mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So')
const JITOSOL_MINT = new PublicKey('J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn')
const USDC_MINT = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')

const MFI_LIAB_BANKS = [
  { sym: 'BONK', bank: new PublicKey('DeyH7QxWvnbbaVB4zFrf4hoq7Q8z1ZT14co42BGwGtfM'), mint: BONK_MINT, directTransferBuf: 10n },
  { sym: 'wBTC', bank: new PublicKey('BKsfDJCMbYep6gr9pq8PsmJbb5XGLHbAJzUV8vmorz7a'), mint: WBTC_MINT, directTransferBuf: 150n },
  { sym: 'mSOL', bank: new PublicKey('22DcjMZrMwC5Bpa5AGBsmjc5V9VuQrXG6N9ZtdUNyYGE'), mint: MSOL_MINT, directTransferBuf: 1500n },
  { sym: 'stSOL', bank: new PublicKey('7TZABdVVzqtGwgtqHM6VS8E34LtFq4dogNvTWEH9QaaM'), mint: STSOL_MINT, directTransferBuf: 0n },
] as const

// Order JitoSOL -> SOL -> USDC minimizes RiskEngine remaining_accounts on each sequential withdraw!
const MFI_ASSET_BANKS = [
  { sym: 'JitoSOL', bank: new PublicKey('Bohoc1ikHLD7xKJuzTyiTyCwzaL5N7ggJQu75A8mKYM8'), mint: JITOSOL_MINT },
  { sym: 'SOL', bank: new PublicKey('CCKtUs6Cgwo4aaQUmBPmyoApH2gUDErxNZCAntD6LYGh'), mint: WSOL_MINT },
  { sym: 'USDC', bank: new PublicKey('2s37akK2eyBbp8DZgCm7RtsaEz8eJP3Nxd4urLHQv7yB'), mint: USDC_MINT },
] as const

const MFI_BANK_ORACLE_KEYS_OFFSET = 610 // Bank.config.oracle_keys: [Pubkey; 5]
const MAX_BRACKET_RETRIES = 5
const BRACKET_RETRY_DELAY_MS = 500

const DEFAULT_LANES = ['empty-atas', 'musol', 'marginfi'] as const
type LaneName = (typeof DEFAULT_LANES)[number]

const PRIO_FEE_MICRO_LAMPORTS = Number(process.env.RESCUE51_PRIO_FEE ?? '5000')
const MAX_TX_BYTES = 1_232
const MIN_POST_331_LAMPORTS = Math.round(0.25 * LAMPORTS_PER_SOL)
const EMPTY_ATA_BATCH_SIZE = 11
const STSOL_USDC_SWAP_IN_RAW = 10_000n // 0.01 USDC (~0.00014 SOL) -> ~125,000 raw stSOL (114x the 1,092 liability); immune to src/50 mSOL rebalance!
const MSOL_USDC_FALLBACK_IN_RAW = 10_000n // 0.01 USDC fallback -> mSOL if src/50 already swept 331n mSOL ATA to 0
const JUP_API_BASE = 'https://lite-api.jup.ag/swap/v1'

function anchorDisc(name: string): Buffer {
  return crypto.createHash('sha256').update(`global:${name}`).digest().subarray(0, 8)
}

const DISC = {
  mfiRepay: anchorDisc('lending_account_repay'),
  mfiWithdraw: anchorDisc('lending_account_withdraw'),
  mfiCloseAccount: anchorDisc('marginfi_account_close'),
}

// ------------------------------------------------------------------- helpers
export function stringifySafe(value: unknown): string {
  return JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2)
}

export function writeJsonAtomic(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`
  fs.writeFileSync(tmpPath, `${stringifySafe(data)}\n`, { encoding: 'utf8', mode: 0o600 })
  fs.renameSync(tmpPath, filePath)
}

function round(n: number, dp = 6): number {
  const f = 10 ** dp
  return Math.round(n * f) / f
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

function log(msg: string): void {
  process.stderr.write(`${msg}\n`)
}

function loadEnvRpcUrl(): string {
  if (process.env.HELIUS_RPC_URL) return process.env.HELIUS_RPC_URL.trim()
  if (process.env.RPC_URL) return process.env.RPC_URL.trim()
  const envPath = path.join(ROOT_DIR, '.env')
  if (fs.existsSync(envPath)) {
    const raw = fs.readFileSync(envPath, 'utf8')
    const m = raw.match(/^(?:HELIUS_RPC_URL|RPC_URL)=(.+)$/m)
    if (m?.[1]) return m[1].trim().replace(/^['"]|['"]$/g, '')
  }
  throw new Error('RPC URL not configured (set HELIUS_RPC_URL or RPC_URL)')
}

function createConnection(): Connection {
  return new Connection(loadEnvRpcUrl(), { commitment: 'confirmed', confirmTransactionInitialTimeout: 60_000 })
}

function loadManagerKeypair(): Keypair {
  if (!fs.existsSync(HOOKED_KEYPAIR_PATH)) {
    throw new Error('Manager keypair file not found (set HOOKED_KEYPAIR_PATH)')
  }
  const arr = JSON.parse(fs.readFileSync(HOOKED_KEYPAIR_PATH, 'utf8')) as number[]
  const kp = Keypair.fromSecretKey(Uint8Array.from(arr))
  if (kp.publicKey.toBase58() !== EXPECTED_MANAGER) {
    throw new Error(`Unexpected manager pubkey: ${kp.publicKey.toBase58()}`)
  }
  return kp
}

async function rpcRetry<T>(fn: () => Promise<T>, label: string, maxAttempts = 5): Promise<T> {
  let lastErr: unknown
  for (let i = 0; i < maxAttempts; i++) {
    try {
      return await fn()
    } catch (err) {
      lastErr = err
      const msg = err instanceof Error ? err.message : String(err)
      if (i + 1 < maxAttempts && (msg.includes('429') || msg.includes('Too many') || msg.includes('502') || msg.includes('503') || msg.includes('fetch'))) {
        await sleep(500 * (i + 1))
        continue
      }
      throw new Error(`${label}: ${msg}`)
    }
  }
  throw new Error(`${label}: ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`)
}

// ------------------------------------------------------------------- zero-leak vault resolver
const B58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
const B58_MAP: Record<string, number> = {}
for (let i = 0; i < B58_ALPHABET.length; i++) B58_MAP[B58_ALPHABET[i]!] = i

function decodeBase58(s: string): Buffer | null {
  try {
    let n = 0n
    for (const ch of s) {
      const idx = B58_MAP[ch]
      if (idx === undefined) return null
      n = n * 58n + BigInt(idx)
    }
    const bytes: number[] = []
    while (n > 0n) {
      bytes.push(Number(n & 0xffn))
      n >>= 8n
    }
    for (const ch of s) {
      if (ch === '1') bytes.push(0)
      else break
    }
    return Buffer.from(bytes.reverse())
  } catch {
    return null
  }
}

function keypairFromRecord(rec: unknown): Keypair | null {
  if (!rec || typeof rec !== 'object') return null
  const r = rec as Record<string, unknown>
  if (typeof r.secret_b64 === 'string') {
    const raw = Buffer.from(r.secret_b64, 'base64')
    if (raw.length === 64) return Keypair.fromSecretKey(raw)
    if (raw.length === 32) return Keypair.fromSeed(raw)
  }
  if (typeof r.secret_b58 === 'string') {
    const raw = decodeBase58(r.secret_b58)
    if (raw?.length === 64) return Keypair.fromSecretKey(raw)
    if (raw?.length === 32) return Keypair.fromSeed(raw)
  }
  if (typeof r.secret_hex === 'string') {
    const raw = Buffer.from(r.secret_hex.replace(/^0x/, ''), 'hex')
    if (raw.length === 64) return Keypair.fromSecretKey(raw)
    if (raw.length === 32) return Keypair.fromSeed(raw)
  }
  if (Array.isArray(r.secret) && (r.secret.length === 64 || r.secret.length === 32)) {
    const raw = Uint8Array.from(r.secret as number[])
    return raw.length === 64 ? Keypair.fromSecretKey(raw) : Keypair.fromSeed(raw)
  }
  return null
}

class ZeroLeakVaultResolver {
  private readonly cache = new Map<string, Keypair>()
  private loaded = false

  private ensureLoaded(): void {
    if (this.loaded) return
    this.loaded = true
    const wanted = new Set<string>([WALLET_6NV, WALLET_F2IC, WALLET_FK5])

    const ingest = (node: unknown) => {
      if (!node || typeof node !== 'object') return
      if (Array.isArray(node)) {
        for (const x of node) ingest(x)
        return
      }
      const obj = node as Record<string, unknown>
      if (typeof obj.pubkey === 'string' && wanted.has(obj.pubkey) && !this.cache.has(obj.pubkey)) {
        const kp = keypairFromRecord(obj)
        if (kp && kp.publicKey.toBase58() === obj.pubkey) this.cache.set(obj.pubkey, kp)
      }
      for (const [k, v] of Object.entries(obj)) {
        if (wanted.has(k) && !this.cache.has(k)) {
          const kp = keypairFromRecord(v)
          if (kp && kp.publicKey.toBase58() === k) this.cache.set(k, kp)
          else if (typeof v === 'string') {
            const raw = Buffer.from(v, 'base64')
            if (raw.length === 64) {
              const kp2 = Keypair.fromSecretKey(raw)
              if (kp2.publicKey.toBase58() === k) this.cache.set(k, kp2)
            }
          }
        } else if (v && typeof v === 'object') {
          ingest(v)
        }
      }
    }

    for (const fname of VAULT_FILENAMES) {
      const fp = path.join(VAULT_DIR, fname)
      if (!fs.existsSync(fp)) continue
      try {
        ingest(JSON.parse(fs.readFileSync(fp, 'utf8')))
      } catch {
        // ignore unreadable vault file
      }
      if (this.cache.size === wanted.size) break
    }
  }

  resolve(pubkeyStr: string): Keypair | null {
    this.ensureLoaded()
    return this.cache.get(pubkeyStr) ?? null
  }
}

// ------------------------------------------------------------------- CLI (fail-closed)
interface CliArgs {
  mode: 'plan' | 'dry-run' | 'execute'
  execute: boolean
  lanes: Set<LaneName>
  skipFlush: boolean
}

function parseCliArgs(): CliArgs {
  const argv = process.argv.slice(2)
  let planFlag = false
  let dryRunFlag = false
  let executeFlag = false
  let skipFlush = false
  let laneRaw = 'all'

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!
    if (a === '--plan') {
      planFlag = true
    } else if (a === '--dry-run') {
      dryRunFlag = true
    } else if (a === '--execute') {
      executeFlag = true
    } else if (a === '--skip-flush') {
      skipFlush = true
    } else if (a === '--lane') {
      const next = argv[++i]
      if (!next) throw new Error('--lane requires a value (empty-atas|musol|marginfi|all)')
      laneRaw = next
    } else if (a.startsWith('--lane=')) {
      laneRaw = a.slice('--lane='.length)
    } else {
      throw new Error(`Unknown CLI argument: ${a}`)
    }
  }

  const envDryRun = process.env.DRY_RUN
  if (executeFlag && (dryRunFlag || planFlag)) {
    throw new Error('Cannot combine --execute with --dry-run or --plan')
  }
  if (executeFlag && envDryRun !== '0') {
    throw new Error('Refusing --execute without explicit DRY_RUN=0')
  }

  const lanes = new Set<LaneName>()
  for (const part of laneRaw.split(',').map((s) => s.trim()).filter(Boolean)) {
    if (part === 'all') {
      for (const l of DEFAULT_LANES) lanes.add(l)
    } else if ((DEFAULT_LANES as readonly string[]).includes(part)) {
      lanes.add(part as LaneName)
    } else {
      throw new Error(`Unknown lane: ${part} (allowed: ${DEFAULT_LANES.join(', ')}, all)`)
    }
  }
  if (lanes.size === 0) throw new Error('No lanes selected')

  const execute = executeFlag && envDryRun === '0'
  const mode: CliArgs['mode'] = planFlag ? 'plan' : execute ? 'execute' : 'dry-run'
  return { mode, execute, lanes, skipFlush }
}

// ------------------------------------------------------------------- tx engine
interface PlannedTx {
  lane: LaneName
  label: string
  wallet: Keypair
  ixs: TransactionInstruction[]
  extraSigners?: Keypair[]
  lookupTables?: AddressLookupTableAccount[]
  cuLimit: number
  expectedNetLamports: number
  allowNegativeDelta331?: boolean
  deferredPostPrior?: boolean
  deferredReason?: string
}

interface TxResult {
  lane: LaneName
  label: string
  status: 'SIM_OK' | 'CONFIRMED' | 'DEFERRED_DRY_RUN' | 'SKIPPED' | 'FAILED'
  simDelta331Lamports?: number
  simDelta331Sol?: number
  simDeltaWalletLamports?: number
  post331Sol?: number
  txBytes?: number
  cu?: number
  sig?: string
  error?: string
}

async function confirmByPolling(
  conn: Connection,
  sig: string,
  lastValidBlockHeight: number,
  rawTx: Uint8Array,
): Promise<{ ok: boolean; err?: string }> {
  const deadline = Date.now() + 90_000
  let lastRebroadcast = Date.now()
  while (Date.now() < deadline) {
    const st = await rpcRetry(() => conn.getSignatureStatuses([sig], { searchTransactionHistory: true }), 'getSigStatus')
    const val = st.value[0]
    if (val) {
      if (val.err) return { ok: false, err: stringifySafe(val.err) }
      if (val.confirmationStatus === 'confirmed' || val.confirmationStatus === 'finalized') {
        return { ok: true }
      }
    }
    const bh = await rpcRetry(() => conn.getBlockHeight('confirmed'), 'getBlockHeight')
    if (bh > lastValidBlockHeight + 8) {
      return { ok: false, err: `blockhash expired at height ${bh} > ${lastValidBlockHeight}` }
    }
    if (Date.now() - lastRebroadcast >= 4_000) {
      await conn.sendRawTransaction(rawTx, { skipPreflight: true, maxRetries: 0 }).catch(() => {})
      lastRebroadcast = Date.now()
    }
    await sleep(1_500)
  }
  return { ok: false, err: 'confirmation timeout' }
}

async function verifyCleanEoa(conn: Connection, pk: PublicKey): Promise<boolean> {
  if (!PublicKey.isOnCurve(pk.toBytes())) return false
  const info = await rpcRetry(() => conn.getAccountInfo(pk, 'confirmed'), `eoaCheck:${pk.toBase58().slice(0, 8)}`)
  if (!info) return true // 0-lamport clean EOA
  return info.owner.equals(SystemProgram.programId) && info.data.length === 0
}

async function simulateAndExecutePlan(
  conn: Connection,
  manager: Keypair,
  plan: PlannedTx,
  execute: boolean,
): Promise<TxResult> {
  if (plan.deferredPostPrior && !execute) {
    return {
      lane: plan.lane,
      label: plan.label,
      status: 'DEFERRED_DRY_RUN',
      error: plan.deferredReason ?? 'Depends on prior live tx confirmation',
    }
  }

  const allIxs: TransactionInstruction[] = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: plan.cuLimit }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIO_FEE_MICRO_LAMPORTS }),
    ...plan.ixs,
  ]

  const signersMap = new Map<string, Keypair>()
  signersMap.set(manager.publicKey.toBase58(), manager)
  signersMap.set(plan.wallet.publicKey.toBase58(), plan.wallet)
  for (const s of plan.extraSigners ?? []) signersMap.set(s.publicKey.toBase58(), s)
  const signers = [...signersMap.values()]

  // 5-attempt preBefore === preAfter bracket retry loop (tolerates concurrent Keeper/Fleet 331n activity)
  let rawBytes!: Uint8Array
  let lastValidBlockHeight = 0
  let preFpLam = 0
  let preWalLam = 0
  let sim!: Awaited<ReturnType<Connection['simulateTransaction']>>
  let bracketLocked = false

  for (let attempt = 1; attempt <= MAX_BRACKET_RETRIES; attempt++) {
    const [preBeforeFp, preBeforeWal] = await rpcRetry(
      () => conn.getMultipleAccountsInfo([manager.publicKey, plan.wallet.publicKey], 'confirmed'),
      `preBefore:${plan.label}`,
    )
    const bhInfo = await rpcRetry(() => conn.getLatestBlockhash('confirmed'), `blockhash:${plan.label}`)
    lastValidBlockHeight = bhInfo.lastValidBlockHeight

    let vtx: VersionedTransaction
    if (plan.lookupTables && plan.lookupTables.length > 0) {
      const msg = new TransactionMessage({
        payerKey: manager.publicKey,
        recentBlockhash: bhInfo.blockhash,
        instructions: allIxs,
      }).compileToV0Message(plan.lookupTables)
      vtx = new VersionedTransaction(msg)
      vtx.sign(signers)
      rawBytes = vtx.serialize()
    } else {
      const tx = new Transaction({ feePayer: manager.publicKey, recentBlockhash: bhInfo.blockhash })
      tx.add(...allIxs)
      tx.sign(...signers)
      rawBytes = tx.serialize()
      const msgLegacy = new TransactionMessage({
        payerKey: manager.publicKey,
        recentBlockhash: bhInfo.blockhash,
        instructions: allIxs,
      }).compileToLegacyMessage()
      vtx = new VersionedTransaction(msgLegacy)
      vtx.sign(signers)
    }

    if (rawBytes.length > MAX_TX_BYTES) {
      return {
        lane: plan.lane,
        label: plan.label,
        status: 'FAILED',
        txBytes: rawBytes.length,
        error: `tx too large: ${rawBytes.length} > ${MAX_TX_BYTES}`,
      }
    }

    sim = await rpcRetry(
      () =>
        conn.simulateTransaction(vtx, {
          sigVerify: true,
          replaceRecentBlockhash: false,
          commitment: 'confirmed',
          accounts: {
            encoding: 'base64',
            addresses: [manager.publicKey.toBase58(), plan.wallet.publicKey.toBase58()],
          },
        }),
      `sim:${plan.label}`,
    )

    const [preAfterFp, preAfterWal] = await rpcRetry(
      () => conn.getMultipleAccountsInfo([manager.publicKey, plan.wallet.publicKey], 'confirmed'),
      `preAfter:${plan.label}`,
    )

    preFpLam = preBeforeFp?.lamports ?? 0
    preWalLam = preBeforeWal?.lamports ?? 0
    if (preFpLam === (preAfterFp?.lamports ?? 0) && preWalLam === (preAfterWal?.lamports ?? 0)) {
      bracketLocked = true
      break
    }

    log(
      `[rescue51] [bracket retry ${attempt}/${MAX_BRACKET_RETRIES}] ${plan.label}: fp ${preFpLam}->${preAfterFp?.lamports ?? 0} wal ${preWalLam}->${preAfterWal?.lamports ?? 0}`,
    )
    if (attempt < MAX_BRACKET_RETRIES) await sleep(BRACKET_RETRY_DELAY_MS)
  }

  if (!bracketLocked) {
    return {
      lane: plan.lane,
      label: plan.label,
      status: 'FAILED',
      txBytes: rawBytes.length,
      error: `CONCURRENT_BALANCE_MOVED: preBefore !== preAfter after ${MAX_BRACKET_RETRIES} attempts`,
    }
  }

  if (sim.value.err) {
    const tail = (sim.value.logs ?? []).slice(-6).join(' | ')
    return {
      lane: plan.lane,
      label: plan.label,
      status: 'FAILED',
      txBytes: rawBytes.length,
      cu: sim.value.unitsConsumed ?? 0,
      error: `sim err: ${stringifySafe(sim.value.err)} logs=[${tail}]`,
    }
  }

  const postAccs = sim.value.accounts
  if (!postAccs || postAccs.length < 2 || postAccs[0] === null) {
    return {
      lane: plan.lane,
      label: plan.label,
      status: 'FAILED',
      txBytes: rawBytes.length,
      error: 'simulation missing non-null accounts[0] (manager)',
    }
  }
  const postFpLam = postAccs[0].lamports
  const postWalLam = postAccs[1]?.lamports ?? 0
  const deltaFpLam = postFpLam - preFpLam
  const deltaWalLam = postWalLam - preWalLam

  if (deltaWalLam !== 0) {
    return {
      lane: plan.lane,
      label: plan.label,
      status: 'FAILED',
      txBytes: rawBytes.length,
      simDelta331Sol: round(deltaFpLam / LAMPORTS_PER_SOL, 6),
      simDeltaWalletLamports: deltaWalLam,
      error: `OPSEC HALT: non-zero deltaWallet=${deltaWalLam}`,
    }
  }

  if (postFpLam < MIN_POST_331_LAMPORTS) {
    return {
      lane: plan.lane,
      label: plan.label,
      status: 'FAILED',
      txBytes: rawBytes.length,
      post331Sol: round(postFpLam / LAMPORTS_PER_SOL, 6),
      error: `post331 below 0.25 SOL hard floor: ${round(postFpLam / LAMPORTS_PER_SOL, 6)}`,
    }
  }

  if (!plan.allowNegativeDelta331 && deltaFpLam <= 0) {
    return {
      lane: plan.lane,
      label: plan.label,
      status: 'FAILED',
      txBytes: rawBytes.length,
      simDelta331Sol: round(deltaFpLam / LAMPORTS_PER_SOL, 6),
      error: `expected positive delta331, got ${deltaFpLam} lamports`,
    }
  }

  if (!execute) {
    return {
      lane: plan.lane,
      label: plan.label,
      status: 'SIM_OK',
      simDelta331Lamports: deltaFpLam,
      simDelta331Sol: round(deltaFpLam / LAMPORTS_PER_SOL, 6),
      simDeltaWalletLamports: deltaWalLam,
      post331Sol: round(postFpLam / LAMPORTS_PER_SOL, 6),
      txBytes: rawBytes.length,
      cu: sim.value.unitsConsumed ?? 0,
    }
  }

  const sig = await rpcRetry(
    () => conn.sendRawTransaction(rawBytes, { skipPreflight: true, maxRetries: 2 }),
    `send:${plan.label}`,
  )
  const conf = await confirmByPolling(conn, sig, lastValidBlockHeight, rawBytes)
  if (!conf.ok) {
    return {
      lane: plan.lane,
      label: plan.label,
      status: 'FAILED',
      simDelta331Lamports: deltaFpLam,
      simDelta331Sol: round(deltaFpLam / LAMPORTS_PER_SOL, 6),
      simDeltaWalletLamports: deltaWalLam,
      txBytes: rawBytes.length,
      cu: sim.value.unitsConsumed ?? 0,
      sig,
      error: conf.err,
    }
  }

  return {
    lane: plan.lane,
    label: plan.label,
    status: 'CONFIRMED',
    simDelta331Lamports: deltaFpLam,
    simDelta331Sol: round(deltaFpLam / LAMPORTS_PER_SOL, 6),
    simDeltaWalletLamports: deltaWalLam,
    post331Sol: round(postFpLam / LAMPORTS_PER_SOL, 6),
    txBytes: rawBytes.length,
    cu: sim.value.unitsConsumed ?? 0,
    sig,
  }
}

// ------------------------------------------------------------------- Lane #1: 6NvKjD47 empty ATAs
async function planEmptyAtasLane(
  conn: Connection,
  manager: Keypair,
  resolver: ZeroLeakVaultResolver,
): Promise<PlannedTx[]> {
  const walletKp = resolver.resolve(WALLET_6NV)
  if (!walletKp) throw new Error('Could not resolve 6NvKjD47 signer from local vaults')
  if (!(await verifyCleanEoa(conn, walletKp.publicKey))) {
    throw new Error('OPSEC HALT: 6NvKjD47 is not a clean SystemProgram EOA')
  }

  const [splRes, t22Res] = await Promise.all([
    rpcRetry(() => conn.getTokenAccountsByOwner(walletKp.publicKey, { programId: TOKEN_PROGRAM_ID }), '6Nv:spl'),
    rpcRetry(() => conn.getTokenAccountsByOwner(walletKp.publicKey, { programId: TOKEN_2022_PROGRAM_ID }), '6Nv:t22'),
  ])

  const closeTargets: { pubkey: PublicKey; programId: PublicKey; lamports: number }[] = []

  for (const { pubkey, account } of splRes.value) {
    const unpacked = unpackAccount(pubkey, account, TOKEN_PROGRAM_ID)
    const mint = unpacked.mint.toBase58()
    if (PROTECTED_MINTS.has(mint)) continue
    if (unpacked.amount !== 0n || unpacked.isFrozen) continue
    // Respect external gasless closeAuthority (cannot close unless closeAuthority is null or wallet itself!)
    if (unpacked.closeAuthority && !unpacked.closeAuthority.equals(walletKp.publicKey)) continue
    closeTargets.push({ pubkey, programId: TOKEN_PROGRAM_ID, lamports: account.lamports })
  }

  for (const { pubkey, account } of t22Res.value) {
    const unpacked = unpackAccount(pubkey, account, TOKEN_2022_PROGRAM_ID)
    const mint = unpacked.mint.toBase58()
    if (PROTECTED_MINTS.has(mint)) continue
    if (unpacked.amount !== 0n || unpacked.isFrozen) continue
    if (unpacked.closeAuthority && !unpacked.closeAuthority.equals(walletKp.publicKey)) continue
    const extTypes = getExtensionTypes(unpacked.tlvData)
    if (extTypes.includes(ExtensionType.ConfidentialTransferAccount)) continue
    const tfa = getTransferFeeAmount(unpacked)
    if ((tfa?.withheldAmount ?? 0n) !== 0n) continue
    closeTargets.push({ pubkey, programId: TOKEN_2022_PROGRAM_ID, lamports: account.lamports })
  }

  closeTargets.sort((a, b) => a.pubkey.toBase58().localeCompare(b.pubkey.toBase58()))

  const plans: PlannedTx[] = []
  for (let i = 0; i < closeTargets.length; i += EMPTY_ATA_BATCH_SIZE) {
    const batch = closeTargets.slice(i, i + EMPTY_ATA_BATCH_SIZE)
    const ixs = batch.map((t) =>
      createCloseAccountInstruction(t.pubkey, manager.publicKey, walletKp.publicKey, [], t.programId),
    )
    const lamSum = batch.reduce((s, t) => s + t.lamports, 0)
    plans.push({
      lane: 'empty-atas',
      label: `6NvKjD47_close_empty_batch_${Math.floor(i / EMPTY_ATA_BATCH_SIZE) + 1}_n${batch.length}`,
      wallet: walletKp,
      ixs,
      cuLimit: 80_000 + batch.length * 10_000,
      expectedNetLamports: lamSum,
    })
  }
  return plans
}

// ------------------------------------------------------------------- Lane #2: F2ic4VbR muSOL StakePool WithdrawSol
async function planMusolLane(
  conn: Connection,
  manager: Keypair,
  resolver: ZeroLeakVaultResolver,
): Promise<PlannedTx[]> {
  const walletKp = resolver.resolve(WALLET_F2IC)
  if (!walletKp) throw new Error('Could not resolve F2ic4VbR signer from local vaults')
  if (!(await verifyCleanEoa(conn, walletKp.publicKey))) {
    throw new Error('OPSEC HALT: F2ic4VbR is not a clean SystemProgram EOA')
  }

  const [epochInfo, poolInfo, ataInfo] = await Promise.all([
    rpcRetry(() => conn.getEpochInfo('confirmed'), 'musol:epoch'),
    rpcRetry(() => conn.getAccountInfo(MUSOL_POOL_PK, 'confirmed'), 'musol:pool'),
    rpcRetry(() => conn.getAccountInfo(MUSOL_ATA_PK, 'confirmed'), 'musol:ata'),
  ])
  if (!poolInfo) throw new Error('muSOL StakePool account not found')
  if (!ataInfo) return [] // Already redeemed & closed (idempotent!)

  const mint = new PublicKey(ataInfo.data.subarray(0, 32))
  const owner = new PublicKey(ataInfo.data.subarray(32, 64))
  const balance = ataInfo.data.readBigUInt64LE(64)
  if (!mint.equals(MUSOL_MINT_PK) || !owner.equals(walletKp.publicKey)) {
    throw new Error('muSOL ATA mint/owner mismatch')
  }
  if (balance === 0n) {
    return [
      {
        lane: 'musol',
        label: 'F2ic4VbR_close_empty_muSOL_ata',
        wallet: walletKp,
        ixs: [createCloseAccountInstruction(MUSOL_ATA_PK, manager.publicKey, walletKp.publicKey, [], TOKEN_PROGRAM_ID)],
        cuLimit: 50_000,
        expectedNetLamports: ataInfo.lamports,
      },
    ]
  }

  const b = poolInfo.data
  const validatorListPk = new PublicKey(b.subarray(98, 130))
  const reserveStakePk = new PublicKey(b.subarray(130, 162))
  const poolMintPk = new PublicKey(b.subarray(162, 194))
  const managerFeePk = new PublicKey(b.subarray(194, 226))
  const tokenProgramPk = new PublicKey(b.subarray(226, 258))
  const totalLamports = b.readBigUInt64LE(258)
  const poolSupply = b.readBigUInt64LE(266)
  const lastUpdateEpoch = Number(b.readBigUInt64LE(274))

  const [withdrawAuthorityPk] = PublicKey.findProgramAddressSync(
    [MUSOL_POOL_PK.toBuffer(), Buffer.from('withdraw')],
    SPL_STAKE_POOL_PROGRAM,
  )

  const ixs: TransactionInstruction[] = []

  if (lastUpdateEpoch < epochInfo.epoch) {
    const vlInfo = await rpcRetry(() => conn.getAccountInfo(validatorListPk, 'confirmed'), 'musol:valList')
    if (!vlInfo) throw new Error('muSOL ValidatorList account not found')
    const valCount = vlInfo.data.readUInt32LE(5)
    const valKeys: { pubkey: PublicKey; isSigner: boolean; isWritable: boolean }[] = [
      { pubkey: MUSOL_POOL_PK, isSigner: false, isWritable: false },
      { pubkey: withdrawAuthorityPk, isSigner: false, isWritable: false },
      { pubkey: validatorListPk, isSigner: false, isWritable: true },
      { pubkey: reserveStakePk, isSigner: false, isWritable: true },
      { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_STAKE_HISTORY_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: StakeProgram.programId, isSigner: false, isWritable: false },
    ]
    for (let i = 0; i < valCount; i++) {
      const o = 9 + i * 73
      const transientSeed = vlInfo.data.readBigUInt64LE(o + 24)
      const valSeed = vlInfo.data.readUInt32LE(o + 36)
      const votePk = new PublicKey(vlInfo.data.subarray(o + 41, o + 73))
      const valSeeds: Buffer[] = [votePk.toBuffer(), MUSOL_POOL_PK.toBuffer()]
      if (valSeed !== 0) {
        const vb = Buffer.alloc(4)
        vb.writeUInt32LE(valSeed, 0)
        valSeeds.push(vb)
      }
      const [valStakePk] = PublicKey.findProgramAddressSync(valSeeds, SPL_STAKE_POOL_PROGRAM)
      const tsBuf = Buffer.alloc(8)
      tsBuf.writeBigUInt64LE(transientSeed, 0)
      const [transStakePk] = PublicKey.findProgramAddressSync(
        [Buffer.from('transient'), votePk.toBuffer(), MUSOL_POOL_PK.toBuffer(), tsBuf],
        SPL_STAKE_POOL_PROGRAM,
      )
      valKeys.push(
        { pubkey: valStakePk, isSigner: false, isWritable: true },
        { pubkey: transStakePk, isSigner: false, isWritable: true },
      )
    }

    // Tag 6: UpdateValidatorListBalance { start_index: u32 (0), no_merge: bool (false) }
    const updValData = Buffer.alloc(6)
    updValData[0] = 6
    updValData.writeUInt32LE(0, 1)
    updValData[5] = 0
    ixs.push(new TransactionInstruction({ programId: SPL_STAKE_POOL_PROGRAM, keys: valKeys, data: updValData }))

    // Tag 7: UpdateStakePoolBalance
    ixs.push(
      new TransactionInstruction({
        programId: SPL_STAKE_POOL_PROGRAM,
        keys: [
          { pubkey: MUSOL_POOL_PK, isSigner: false, isWritable: true },
          { pubkey: withdrawAuthorityPk, isSigner: false, isWritable: false },
          { pubkey: validatorListPk, isSigner: false, isWritable: true },
          { pubkey: reserveStakePk, isSigner: false, isWritable: false },
          { pubkey: managerFeePk, isSigner: false, isWritable: true },
          { pubkey: poolMintPk, isSigner: false, isWritable: true },
          { pubkey: tokenProgramPk, isSigner: false, isWritable: false },
        ],
        data: Buffer.from([7]),
      }),
    )
  }

  // Tag 16: WithdrawSol(pool_tokens: u64) -> burns muSOL from BPRe4gJJ and sends SOL directly to 331n!
  const wdData = Buffer.alloc(9)
  wdData[0] = 16
  wdData.writeBigUInt64LE(balance, 1)
  ixs.push(
    new TransactionInstruction({
      programId: SPL_STAKE_POOL_PROGRAM,
      keys: [
        { pubkey: MUSOL_POOL_PK, isSigner: false, isWritable: true },
        { pubkey: withdrawAuthorityPk, isSigner: false, isWritable: false },
        { pubkey: walletKp.publicKey, isSigner: true, isWritable: false },
        { pubkey: MUSOL_ATA_PK, isSigner: false, isWritable: true },
        { pubkey: reserveStakePk, isSigner: false, isWritable: true },
        { pubkey: manager.publicKey, isSigner: false, isWritable: true },
        { pubkey: managerFeePk, isSigner: false, isWritable: true },
        { pubkey: poolMintPk, isSigner: false, isWritable: true },
        { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
        { pubkey: SYSVAR_STAKE_HISTORY_PUBKEY, isSigner: false, isWritable: false },
        { pubkey: StakeProgram.programId, isSigner: false, isWritable: false },
        { pubkey: tokenProgramPk, isSigner: false, isWritable: false },
      ],
      data: wdData,
    }),
  )

  // Close empty muSOL ATA -> +0.002039 SOL rent directly to 331n!
  ixs.push(createCloseAccountInstruction(MUSOL_ATA_PK, manager.publicKey, walletKp.publicKey, [], TOKEN_PROGRAM_ID))

  let extraRentLam = 0
  // Also reclaim F2ic4VbR's two #670-cleared dust ATAs (55.57 BONK -> live-verified 331n ATA or burn + dead $0 BnusRWsC LP burn)
  const mgrBonkAta = getAssociatedTokenAddressSync(BONK_MINT, manager.publicKey)
  const [bnusInfo, bonkInfo, mgrBonkInfo] = await rpcRetry(
    () => conn.getMultipleAccountsInfo([F2IC_BNUS_ATA_PK, F2IC_BONK_ATA_PK, mgrBonkAta], 'confirmed'),
    'musol:f2icExtraAtas',
  )
  if (bnusInfo) {
    const u = unpackAccount(F2IC_BNUS_ATA_PK, bnusInfo, TOKEN_PROGRAM_ID)
    if (u.mint.equals(F2IC_BNUS_MINT_PK) && u.owner.equals(walletKp.publicKey) && !u.isFrozen && (!u.closeAuthority || u.closeAuthority.equals(walletKp.publicKey))) {
      if (u.amount > 0n) ixs.push(createBurnInstruction(F2IC_BNUS_ATA_PK, F2IC_BNUS_MINT_PK, walletKp.publicKey, u.amount))
      ixs.push(createCloseAccountInstruction(F2IC_BNUS_ATA_PK, manager.publicKey, walletKp.publicKey, [], TOKEN_PROGRAM_ID))
      extraRentLam += bnusInfo.lamports
    }
  }
  if (bonkInfo) {
    const u = unpackAccount(F2IC_BONK_ATA_PK, bonkInfo, TOKEN_PROGRAM_ID)
    if (u.mint.equals(BONK_MINT) && u.owner.equals(walletKp.publicKey) && !u.isFrozen && (!u.closeAuthority || u.closeAuthority.equals(walletKp.publicKey))) {
      if (u.amount > 0n) {
        if (mgrBonkInfo) {
          ixs.push(createTransferInstruction(F2IC_BONK_ATA_PK, mgrBonkAta, walletKp.publicKey, u.amount))
        } else {
          ixs.push(createBurnInstruction(F2IC_BONK_ATA_PK, BONK_MINT, walletKp.publicKey, u.amount))
        }
      }
      ixs.push(createCloseAccountInstruction(F2IC_BONK_ATA_PK, manager.publicKey, walletKp.publicKey, [], TOKEN_PROGRAM_ID))
      extraRentLam += bonkInfo.lamports
    }
  }

  const estRedeemLam = poolSupply > 0n ? Number((balance * totalLamports) / poolSupply) : Number(balance)
  return [
    {
      lane: 'musol',
      label: 'F2ic4VbR_redeem_muSOL_and_close_atas',
      wallet: walletKp,
      ixs,
      cuLimit: 280_000,
      expectedNetLamports: estRedeemLam + ataInfo.lamports + extraRentLam,
    },
  ]
}

// ------------------------------------------------------------------- Lane #3: Marginfi v2 DaBLU4R6 (FK5odhCy)
interface MarginfiStateSnapshot {
  exists: boolean
  lamports: number
  activeLiabBanks: Set<string>
  activeAssetBanks: Set<string>
}

async function readMarginfiState(conn: Connection): Promise<MarginfiStateSnapshot> {
  const inf = await rpcRetry(() => conn.getAccountInfo(MARGINFI_ACC_PK, 'confirmed'), 'mfi:readAcc')
  const activeLiabBanks = new Set<string>()
  const activeAssetBanks = new Set<string>()
  if (!inf || inf.lamports === 0) {
    return { exists: false, lamports: 0, activeLiabBanks, activeAssetBanks }
  }
  for (let i = 0; i < 16; i++) {
    const off = 72 + i * 104
    if (inf.data[off] !== 1) continue
    const bank = new PublicKey(inf.data.subarray(off + 1, off + 33)).toBase58()
    const aLo = inf.data.readBigUInt64LE(off + 40)
    const aHi = inf.data.readBigInt64LE(off + 48)
    const lLo = inf.data.readBigUInt64LE(off + 56)
    const lHi = inf.data.readBigInt64LE(off + 64)
    if (lLo !== 0n || lHi !== 0n) activeLiabBanks.add(bank)
    if (aLo !== 0n || aHi !== 0n) activeAssetBanks.add(bank)
  }
  return { exists: true, lamports: inf.lamports, activeLiabBanks, activeAssetBanks }
}

function buildMfiRepayIx(
  authority: PublicKey,
  bankPk: PublicKey,
  signerTokenAcc: PublicKey,
  liqVault: PublicKey,
): TransactionInstruction {
  // lending_account_repay(amount: u64, repay_all: Option<bool>) -> amount=0, Some(true)=[1, 1]
  const data = Buffer.alloc(18)
  DISC.mfiRepay.copy(data, 0)
  data.writeBigUInt64LE(0n, 8)
  data[16] = 1 // Some
  data[17] = 1 // true
  return new TransactionInstruction({
    programId: MARGINFI_PROGRAM,
    keys: [
      { pubkey: MARGINFI_GROUP_PK, isSigner: false, isWritable: false },
      { pubkey: MARGINFI_ACC_PK, isSigner: false, isWritable: true },
      { pubkey: authority, isSigner: true, isWritable: false },
      { pubkey: bankPk, isSigner: false, isWritable: true },
      { pubkey: signerTokenAcc, isSigner: false, isWritable: true },
      { pubkey: liqVault, isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data,
  })
}

function buildMfiWithdrawIx(
  authority: PublicKey,
  bankPk: PublicKey,
  destTokenAcc: PublicKey,
  liqVaultAuth: PublicKey,
  liqVault: PublicKey,
  remainingAccounts: PublicKey[] = [],
): TransactionInstruction {
  const data = Buffer.alloc(18)
  DISC.mfiWithdraw.copy(data, 0)
  data.writeBigUInt64LE(0n, 8)
  data[16] = 1 // Some
  data[17] = 1 // true
  return new TransactionInstruction({
    programId: MARGINFI_PROGRAM,
    keys: [
      { pubkey: MARGINFI_GROUP_PK, isSigner: false, isWritable: false },
      { pubkey: MARGINFI_ACC_PK, isSigner: false, isWritable: true },
      { pubkey: authority, isSigner: true, isWritable: false },
      { pubkey: bankPk, isSigner: false, isWritable: true },
      { pubkey: destTokenAcc, isSigner: false, isWritable: true },
      { pubkey: liqVaultAuth, isSigner: false, isWritable: false },
      { pubkey: liqVault, isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      ...remainingAccounts.map((pubkey) => ({ pubkey, isSigner: false, isWritable: false })),
    ],
    data,
  })
}

interface JupIxJson {
  programId: string
  accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[]
  data: string
}

function deserializeJupIx(ix: JupIxJson): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(ix.programId),
    keys: ix.accounts.map((a) => ({
      pubkey: new PublicKey(a.pubkey),
      isSigner: a.isSigner,
      isWritable: a.isWritable,
    })),
    data: Buffer.from(ix.data, 'base64'),
  })
}

async function fetchJupUsdcToMintSwap(
  conn: Connection,
  userPk: PublicKey,
  outputMint: PublicKey,
  amountRaw: bigint,
  destTokenAta: PublicKey,
): Promise<{ ixs: TransactionInstruction[]; lookupTables: AddressLookupTableAccount[] }> {
  const qUrl = `${JUP_API_BASE}/quote?inputMint=${USDC_MINT.toBase58()}&outputMint=${outputMint.toBase58()}&amount=${amountRaw.toString()}&slippageBps=500`
  const quoteRes = await fetch(qUrl)
  if (!quoteRes.ok) throw new Error(`Jupiter quote failed: HTTP ${quoteRes.status}`)
  const quoteResponse = (await quoteRes.json()) as Record<string, unknown>
  if (!quoteResponse.outAmount) throw new Error(`Jupiter quote missing outAmount: ${stringifySafe(quoteResponse)}`)

  const swRes = await fetch(`${JUP_API_BASE}/swap-instructions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      quoteResponse,
      userPublicKey: userPk.toBase58(),
      destinationTokenAccount: destTokenAta.toBase58(),
      wrapAndUnwrapSol: false, // NEVER touch 331n's canonical WSOL ATA!
      useSharedAccounts: true,
    }),
  })
  if (!swRes.ok) throw new Error(`Jupiter swap-instructions failed: HTTP ${swRes.status}`)
  const swJson = (await swRes.json()) as {
    setupInstructions?: JupIxJson[]
    swapInstruction?: JupIxJson
    cleanupInstruction?: JupIxJson
    addressLookupTableAddresses?: string[]
  }
  if (!swJson.swapInstruction) throw new Error('Jupiter swap-instructions missing swapInstruction')

  const ATOKEN_PROG = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'
  const mgrOutAtaStr = getAssociatedTokenAddressSync(outputMint, userPk).toBase58()
  const ixs: TransactionInstruction[] = []
  for (const s of swJson.setupInstructions ?? []) {
    if (s.programId === ComputeBudgetProgram.programId.toBase58()) continue
    // Strip unused 331n output ATA creation since destinationTokenAccount is FK5odhCy's ATA!
    if (s.programId === ATOKEN_PROG && s.accounts[1]?.pubkey === mgrOutAtaStr) continue
    ixs.push(deserializeJupIx(s))
  }
  ixs.push(deserializeJupIx(swJson.swapInstruction))
  if (swJson.cleanupInstruction) ixs.push(deserializeJupIx(swJson.cleanupInstruction))

  const lookupTables: AddressLookupTableAccount[] = []
  const altAddrs = (swJson.addressLookupTableAddresses ?? []).map((a) => new PublicKey(a))
  if (altAddrs.length > 0) {
    const altInfos = await rpcRetry(() => conn.getMultipleAccountsInfo(altAddrs, 'confirmed'), 'jup:alts')
    for (let i = 0; i < altAddrs.length; i++) {
      const info = altInfos[i]
      if (!info) continue
      lookupTables.push(
        new AddressLookupTableAccount({
          key: altAddrs[i]!,
          state: AddressLookupTableAccount.deserialize(info.data),
        }),
      )
    }
  }
  return { ixs, lookupTables }
}

interface MfiBankMeta {
  liqVault: PublicKey
  liqVaultAuth: PublicKey
  oracleKeys: PublicKey[]
}

async function loadMfiBankVaults(conn: Connection): Promise<Map<string, MfiBankMeta>> {
  const allBanks = [...MFI_LIAB_BANKS.map((b) => b.bank), ...MFI_ASSET_BANKS.map((b) => b.bank)]
  const infos = await rpcRetry(() => conn.getMultipleAccountsInfo(allBanks, 'confirmed'), 'mfi:banks')
  const map = new Map<string, MfiBankMeta>()
  for (let i = 0; i < allBanks.length; i++) {
    const info = infos[i]
    if (!info) throw new Error(`Marginfi bank missing: ${allBanks[i]!.toBase58()}`)
    const bankPk = allBanks[i]!
    const liqVault = new PublicKey(info.data.subarray(112, 144))
    const [liqVaultAuth] = PublicKey.findProgramAddressSync(
      [Buffer.from('liquidity_vault_auth'), bankPk.toBuffer()],
      MARGINFI_PROGRAM,
    )
    const oracleKeys: PublicKey[] = []
    for (let k = 0; k < 5; k++) {
      const off = MFI_BANK_ORACLE_KEYS_OFFSET + k * 32
      if (off + 32 > info.data.length) break
      const pk = new PublicKey(info.data.subarray(off, off + 32))
      if (!pk.equals(PublicKey.default)) oracleKeys.push(pk)
    }
    map.set(bankPk.toBase58(), { liqVault, liqVaultAuth, oracleKeys })
  }
  return map
}

async function planMarginfiRepayDirectTxs(
  conn: Connection,
  manager: Keypair,
  walletKp: Keypair,
  snap: MarginfiStateSnapshot,
  bankVaults: Map<string, { liqVault: PublicKey; liqVaultAuth: PublicKey }>,
): Promise<PlannedTx[]> {
  const candidates = MFI_LIAB_BANKS.filter((b) => b.directTransferBuf > 0n && snap.activeLiabBanks.has(b.bank.toBase58()))
  if (candidates.length === 0) return []

  // Dynamically check 331n's live balances so src/51 never races with src/50's mSOL rebalance!
  const mgrAtas = candidates.map((b) => getAssociatedTokenAddressSync(b.mint, manager.publicKey))
  const mgrInfos = await rpcRetry(() => conn.getMultipleAccountsInfo(mgrAtas, 'confirmed'), 'mfi:mgrBalances')

  const directItems: typeof candidates = []
  const swapFallbackItems: typeof candidates = []
  for (let i = 0; i < candidates.length; i++) {
    const b = candidates[i]!
    const inf = mgrInfos[i]
    const bal = inf && inf.data.length >= 72 ? inf.data.readBigUInt64LE(64) : 0n
    if (bal >= b.directTransferBuf) directItems.push(b)
    else swapFallbackItems.push(b)
  }

  const out: PlannedTx[] = []
  if (directItems.length > 0) {
    const ixs: TransactionInstruction[] = []
    for (const b of directItems) {
      const mgrAta = getAssociatedTokenAddressSync(b.mint, manager.publicKey)
      const fkAta = getAssociatedTokenAddressSync(b.mint, walletKp.publicKey)
      const vault = bankVaults.get(b.bank.toBase58())!.liqVault
      ixs.push(
        createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, fkAta, walletKp.publicKey, b.mint),
        createTransferInstruction(mgrAta, fkAta, manager.publicKey, b.directTransferBuf),
        buildMfiRepayIx(walletKp.publicKey, b.bank, fkAta, vault),
      )
    }
    out.push({
      lane: 'marginfi',
      label: `FK5odhCy_mfi_repay_${directItems.map((d) => d.sym).join('_')}`,
      wallet: walletKp,
      ixs,
      cuLimit: 240_000,
      expectedNetLamports: -directItems.length * 1_488_440,
      allowNegativeDelta331: true,
    })
  }

  for (const b of swapFallbackItems) {
    const fkAta = getAssociatedTokenAddressSync(b.mint, walletKp.publicKey)
    const vault = bankVaults.get(b.bank.toBase58())!.liqVault
    const jup = await fetchJupUsdcToMintSwap(conn, manager.publicKey, b.mint, MSOL_USDC_FALLBACK_IN_RAW, fkAta)
    out.push({
      lane: 'marginfi',
      label: `FK5odhCy_mfi_swap_repay_${b.sym}`,
      wallet: walletKp,
      ixs: [
        createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, fkAta, walletKp.publicKey, b.mint),
        ...jup.ixs,
        buildMfiRepayIx(walletKp.publicKey, b.bank, fkAta, vault),
      ],
      lookupTables: jup.lookupTables,
      cuLimit: 360_000,
      expectedNetLamports: -1_500_000,
      allowNegativeDelta331: true,
    })
  }
  return out
}

async function planMarginfiRepayStSolTx(
  conn: Connection,
  manager: Keypair,
  walletKp: Keypair,
  snap: MarginfiStateSnapshot,
  bankVaults: Map<string, { liqVault: PublicKey; liqVaultAuth: PublicKey }>,
): Promise<PlannedTx | null> {
  const stSolBank = MFI_LIAB_BANKS.find((b) => b.sym === 'stSOL')!
  if (!snap.activeLiabBanks.has(stSolBank.bank.toBase58())) return null

  const fkStSolAta = getAssociatedTokenAddressSync(STSOL_MINT, walletKp.publicKey)
  const vault = bankVaults.get(stSolBank.bank.toBase58())!.liqVault
  const jup = await fetchJupUsdcToMintSwap(conn, manager.publicKey, STSOL_MINT, STSOL_USDC_SWAP_IN_RAW, fkStSolAta)

  const ixs: TransactionInstruction[] = [
    createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, fkStSolAta, walletKp.publicKey, STSOL_MINT),
    ...jup.ixs,
    buildMfiRepayIx(walletKp.publicKey, stSolBank.bank, fkStSolAta, vault),
  ]

  return {
    lane: 'marginfi',
    label: 'FK5odhCy_mfi_swap_repay_stSOL',
    wallet: walletKp,
    ixs,
    lookupTables: jup.lookupTables,
    cuLimit: 360_000,
    expectedNetLamports: -1_500_000, // temporary stSOL ATA rent refunded in Tx 3B-2
    allowNegativeDelta331: true,
  }
}

async function planMarginfiWithdrawCloseTxs(
  conn: Connection,
  manager: Keypair,
  walletKp: Keypair,
  snap: MarginfiStateSnapshot,
  bankVaults: Map<string, MfiBankMeta>,
  priorRepaysPlanned: boolean,
): Promise<PlannedTx[]> {
  if (!snap.exists) return []

  if (priorRepaysPlanned && snap.activeLiabBanks.size > 0) {
    return [
      {
        lane: 'marginfi',
        label: 'FK5odhCy_mfi_withdraw_jitosol',
        wallet: walletKp,
        ixs: [],
        cuLimit: 180_000,
        expectedNetLamports: -7_000,
        allowNegativeDelta331: true,
        deferredPostPrior: true,
        deferredReason: 'Runs dynamically after live repay txs confirm (0 liabilities)',
      },
      {
        lane: 'marginfi',
        label: 'FK5odhCy_mfi_withdraw_sol_usdc_close',
        wallet: walletKp,
        ixs: [],
        cuLimit: 320_000,
        expectedNetLamports: 20_997_000,
        deferredPostPrior: true,
        deferredReason: 'Runs dynamically after live repay txs confirm (0 liabilities)',
      },
    ]
  }
  if (snap.activeLiabBanks.size > 0) {
    throw new Error(`Marginfi DaBLU4R6 still has ${snap.activeLiabBanks.size} active liabilities before withdraw/close`)
  }

  // Verify live existence of 331n destination ATAs for non-SOL assets (JitoSOL, USDC)
  const nonSolAssets = MFI_ASSET_BANKS.filter((a) => a.sym !== 'SOL' && snap.activeAssetBanks.has(a.bank.toBase58()))
  const nonSolMgrAtas = nonSolAssets.map((a) => getAssociatedTokenAddressSync(a.mint, manager.publicKey))
  const nonSolMgrInfos = nonSolMgrAtas.length > 0
    ? await rpcRetry(() => conn.getMultipleAccountsInfo(nonSolMgrAtas, 'confirmed'), 'mfi:nonSolMgrAtas')
    : []
  const missingNonSolAtas = new Set<string>()
  for (let i = 0; i < nonSolAssets.length; i++) {
    if (!nonSolMgrInfos[i]) missingNonSolAtas.add(nonSolAssets[i]!.sym)
  }

  const activeOrdered = MFI_ASSET_BANKS.filter((a) => snap.activeAssetBanks.has(a.bank.toBase58()))
  const out: PlannedTx[] = []

  // Split JitoSOL withdraw into its own compact legacy tx (~530 B) so SOL+USDC+close stays ~930 B (300 B headroom below 1,232 B!)
  const jitoIdx = activeOrdered.findIndex((a) => a.sym === 'JitoSOL')
  if (jitoIdx !== -1 && activeOrdered.length > 1) {
    const jito = activeOrdered[jitoIdx]!
    const { liqVault, liqVaultAuth } = bankVaults.get(jito.bank.toBase58())!
    const remainingAccounts: PublicKey[] = []
    for (let j = 0; j < activeOrdered.length; j++) {
      if (j === jitoIdx) continue
      const other = activeOrdered[j]!
      const otherMeta = bankVaults.get(other.bank.toBase58())!
      remainingAccounts.push(other.bank, ...otherMeta.oracleKeys)
    }
    const mgrAta = getAssociatedTokenAddressSync(jito.mint, manager.publicKey)
    const jIxs: TransactionInstruction[] = []
    if (missingNonSolAtas.has(jito.sym)) {
      jIxs.push(createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, mgrAta, manager.publicKey, jito.mint))
    }
    jIxs.push(buildMfiWithdrawIx(walletKp.publicKey, jito.bank, mgrAta, liqVaultAuth, liqVault, remainingAccounts))
    out.push({
      lane: 'marginfi',
      label: 'FK5odhCy_mfi_withdraw_jitosol',
      wallet: walletKp,
      ixs: jIxs,
      cuLimit: 180_000,
      expectedNetLamports: -7_000,
      allowNegativeDelta331: true,
    })
  }

  const tailAssets = jitoIdx !== -1 && activeOrdered.length > 1
    ? activeOrdered.filter((a) => a.sym !== 'JitoSOL')
    : activeOrdered

  const ixs: TransactionInstruction[] = []
  const extraSigners: Keypair[] = []
  let expectedLam = 0

  const rent165 = tailAssets.some((a) => a.sym === 'SOL')
    ? await rpcRetry(() => conn.getMinimumBalanceForRentExemption(165), 'mfi:rent165')
    : 0

  for (let idx = 0; idx < tailAssets.length; idx++) {
    const a = tailAssets[idx]!
    const { liqVault, liqVaultAuth } = bankVaults.get(a.bank.toBase58())!

    // Marginfi v2 RiskEngine requires [otherBank, ...otherBank.oracleKeys] for EVERY remaining active balance!
    const remainingAccounts: PublicKey[] = []
    for (let j = idx + 1; j < tailAssets.length; j++) {
      const other = tailAssets[j]!
      const otherMeta = bankVaults.get(other.bank.toBase58())!
      remainingAccounts.push(other.bank, ...otherMeta.oracleKeys)
    }

    if (a.sym === 'SOL') {
      // Withdraw WSOL into ephemeral 331n-owned WSOL account (NEVER touches Keeper's canonical 331n WSOL ATA!)
      const ephemWsol = Keypair.generate()
      extraSigners.push(ephemWsol)
      ixs.push(
        SystemProgram.createAccount({
          fromPubkey: manager.publicKey,
          newAccountPubkey: ephemWsol.publicKey,
          lamports: rent165,
          space: 165,
          programId: TOKEN_PROGRAM_ID,
        }),
        createInitializeAccountInstruction(ephemWsol.publicKey, WSOL_MINT, manager.publicKey, TOKEN_PROGRAM_ID),
        buildMfiWithdrawIx(walletKp.publicKey, a.bank, ephemWsol.publicKey, liqVaultAuth, liqVault, remainingAccounts),
        createCloseAccountInstruction(ephemWsol.publicKey, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM_ID),
      )
      expectedLam += 4_015_000
    } else {
      const mgrAta = getAssociatedTokenAddressSync(a.mint, manager.publicKey)
      if (missingNonSolAtas.has(a.sym)) {
        ixs.push(createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, mgrAta, manager.publicKey, a.mint))
      }
      ixs.push(buildMfiWithdrawIx(walletKp.publicKey, a.bank, mgrAta, liqVaultAuth, liqVault, remainingAccounts))
    }
  }

  const [rebalanceFeePoolPk] = PublicKey.findProgramAddressSync(
    [Buffer.from('rebalance_fee_pool'), MARGINFI_ACC_PK.toBuffer()],
    MARGINFI_PROGRAM,
  )
  ixs.push(
    new TransactionInstruction({
      programId: MARGINFI_PROGRAM,
      keys: [
        { pubkey: MARGINFI_ACC_PK, isSigner: false, isWritable: true },
        { pubkey: walletKp.publicKey, isSigner: true, isWritable: false },
        { pubkey: manager.publicKey, isSigner: true, isWritable: true },
        { pubkey: rebalanceFeePoolPk, isSigner: false, isWritable: true },
      ],
      data: DISC.mfiCloseAccount,
    }),
  )
  expectedLam += snap.lamports

  out.push({
    lane: 'marginfi',
    label: 'FK5odhCy_mfi_withdraw_sol_usdc_close',
    wallet: walletKp,
    ixs,
    extraSigners,
    cuLimit: 320_000,
    expectedNetLamports: expectedLam,
  })
  return out
}

async function planMarginfiRefundTempAtasTx(
  conn: Connection,
  manager: Keypair,
  walletKp: Keypair,
  priorRepaysPlanned: boolean,
): Promise<PlannedTx | null> {
  const fkTempAtas = MFI_LIAB_BANKS.map((b) => ({
    sym: b.sym,
    mint: b.mint,
    fkAta: getAssociatedTokenAddressSync(b.mint, walletKp.publicKey),
    mgrAta: getAssociatedTokenAddressSync(b.mint, manager.publicKey),
  }))
  const [tempInfos, mgrInfos] = await Promise.all([
    rpcRetry(() => conn.getMultipleAccountsInfo(fkTempAtas.map((x) => x.fkAta), 'confirmed'), 'mfi:fkTempAtas'),
    rpcRetry(() => conn.getMultipleAccountsInfo(fkTempAtas.map((x) => x.mgrAta), 'confirmed'), 'mfi:mgrDestAtas'),
  ])
  const openTempCount = tempInfos.filter(Boolean).length

  if (openTempCount === 0 && !priorRepaysPlanned) return null
  if (priorRepaysPlanned && openTempCount === 0) {
    return {
      lane: 'marginfi',
      label: 'FK5odhCy_mfi_refund_temp_atas',
      wallet: walletKp,
      ixs: [],
      cuLimit: 180_000,
      expectedNetLamports: 4 * 1_488_440,
      deferredPostPrior: true,
      deferredReason: 'Refunds temporary FK5odhCy repay ATA rent after live repay txs confirm',
    }
  }

  const ixs: TransactionInstruction[] = []
  let expectedLam = 0
  for (let i = 0; i < fkTempAtas.length; i++) {
    const t = fkTempAtas[i]!
    const inf = tempInfos[i]
    if (!inf) continue
    const bal = inf.data.readBigUInt64LE(64)
    if (bal > 0n) {
      if (t.sym === 'stSOL' || !mgrInfos[i]) {
        // Burn residual stSOL dust or any dust whose 331n destination ATA is closed -> never strands temp ATA rent!
        ixs.push(createBurnInstruction(t.fkAta, t.mint, walletKp.publicKey, bal))
      } else {
        ixs.push(createTransferInstruction(t.fkAta, t.mgrAta, walletKp.publicKey, bal))
      }
    }
    ixs.push(createCloseAccountInstruction(t.fkAta, manager.publicKey, walletKp.publicKey, [], TOKEN_PROGRAM_ID))
    expectedLam += inf.lamports
  }
  if (ixs.length === 0) return null

  return {
    lane: 'marginfi',
    label: 'FK5odhCy_mfi_refund_temp_atas',
    wallet: walletKp,
    ixs,
    cuLimit: 180_000,
    expectedNetLamports: expectedLam,
  }
}

// ------------------------------------------------------------------- main
async function main() {
  const cli = parseCliArgs()
  const conn = createConnection()
  const manager = loadManagerKeypair()
  const resolver = new ZeroLeakVaultResolver()

  const start331 = await rpcRetry(() => conn.getBalance(manager.publicKey, 'confirmed'), 'getBalance:start')
  log(
    `[rescue51] v${SCRIPT_VERSION} mode=${cli.mode} execute=${cli.execute} lanes=${[...cli.lanes].join(',')} start331=${round(start331 / LAMPORTS_PER_SOL, 6)} SOL`,
  )

  const plans: PlannedTx[] = []

  if (cli.lanes.has('empty-atas')) {
    plans.push(...(await planEmptyAtasLane(conn, manager, resolver)))
  }

  if (cli.lanes.has('musol')) {
    plans.push(...(await planMusolLane(conn, manager, resolver)))
  }

  let mfiWalletKp: Keypair | null = null
  let mfiBankVaults: Map<string, MfiBankMeta> | null = null
  if (cli.lanes.has('marginfi')) {
    mfiWalletKp = resolver.resolve(WALLET_FK5)
    if (!mfiWalletKp) throw new Error('Could not resolve FK5odhCy signer from local vaults')
    if (!(await verifyCleanEoa(conn, mfiWalletKp.publicKey))) {
      throw new Error('OPSEC HALT: FK5odhCy is not a clean SystemProgram EOA')
    }
    const snap = await readMarginfiState(conn)
    mfiBankVaults = await loadMfiBankVaults(conn)
    const pDirectList = await planMarginfiRepayDirectTxs(conn, manager, mfiWalletKp, snap, mfiBankVaults)
    const pStSol = await planMarginfiRepayStSolTx(conn, manager, mfiWalletKp, snap, mfiBankVaults)
    plans.push(...pDirectList)
    if (pStSol) plans.push(pStSol)
    const priorRepays = pDirectList.length > 0 || Boolean(pStSol)
    const pCloseList = await planMarginfiWithdrawCloseTxs(
      conn,
      manager,
      mfiWalletKp,
      snap,
      mfiBankVaults,
      priorRepays,
    )
    const pRefund = await planMarginfiRefundTempAtasTx(conn, manager, mfiWalletKp, priorRepays)
    plans.push(...pCloseList)
    if (pRefund) plans.push(pRefund)
  }

  if (cli.mode === 'plan') {
    console.log(
      stringifySafe({
        version: SCRIPT_VERSION,
        mode: 'plan',
        execute: false,
        start331Sol: round(start331 / LAMPORTS_PER_SOL, 6),
        plannedCount: plans.length,
        plans: plans.map((p) => ({
          lane: p.lane,
          label: p.label,
          wallet: p.wallet.publicKey.toBase58(),
          ixCount: p.ixs.length,
          expectedNetSol: round(p.expectedNetLamports / LAMPORTS_PER_SOL, 6),
          deferredPostPrior: Boolean(p.deferredPostPrior),
        })),
      }),
    )
    return
  }

  const results: TxResult[] = []
  let mfiRepayFailed = false
  let mfiWithdrawFailed = false

  for (const plan of plans) {
    let effectivePlan = plan
    if (
      plan.lane === 'marginfi' &&
      (plan.label === 'FK5odhCy_mfi_withdraw_jitosol' || plan.label === 'FK5odhCy_mfi_withdraw_sol_usdc_close') &&
      cli.execute
    ) {
      if (mfiRepayFailed || mfiWithdrawFailed) {
        results.push({
          lane: 'marginfi',
          label: plan.label,
          status: 'SKIPPED',
          error: 'Prior Marginfi step failed; skipping withdraw/close',
        })
        continue
      }
      const freshSnap = await readMarginfiState(conn)
      const rebuiltList = await planMarginfiWithdrawCloseTxs(conn, manager, mfiWalletKp!, freshSnap, mfiBankVaults!, false)
      const matched = rebuiltList.find((p) => p.label === plan.label)
      if (!matched) continue
      effectivePlan = matched
    } else if (plan.lane === 'marginfi' && plan.label === 'FK5odhCy_mfi_refund_temp_atas' && cli.execute) {
      // ALWAYS run temp ATA refund cleanup even if withdraw/close had an issue, so zero rent is stranded!
      const rebuilt = await planMarginfiRefundTempAtasTx(conn, manager, mfiWalletKp!, false)
      if (!rebuilt) continue
      effectivePlan = rebuilt
    }

    const res = await simulateAndExecutePlan(conn, manager, effectivePlan, cli.execute)
    results.push(res)
    if (plan.lane === 'marginfi' && plan.label.includes('repay') && res.status === 'FAILED') {
      mfiRepayFailed = true
    } else if (plan.lane === 'marginfi' && plan.label.includes('withdraw') && res.status === 'FAILED') {
      mfiWithdrawFailed = true
    }
    log(
      `[rescue51] [${res.lane}] ${res.label} -> ${res.status} delta331=${res.simDelta331Sol ?? 0} SOL deltaWallet=${res.simDeltaWalletLamports ?? 0} bytes=${res.txBytes ?? 0} cu=${res.cu ?? 0}${res.sig ? ` sig=${res.sig}` : ''}${res.error ? ` err=${res.error}` : ''}`,
    )
    await sleep(350)
  }

  // Accrue 1% proceeds split per-lane on STRICTLY POSITIVE confirmed net lamports (avoids over-accruing on temp ATA rent round-trips!)
  if (cli.execute) {
    for (const lane of DEFAULT_LANES) {
      const confirmedLane = results.filter((r) => r.lane === lane && r.status === 'CONFIRMED')
      const laneNetLam = confirmedLane.reduce((s, r) => s + (r.simDelta331Lamports ?? 0), 0)
      if (laneNetLam > 0) {
        const anchorSig = confirmedLane[confirmedLane.length - 1]?.sig ?? 'confirmed'
        accruePendingProceedsSplit({
          source: PROCEEDS_SOURCE,
          grossLamports: BigInt(laneNetLam),
          label: `rescue51:${lane}:${anchorSig}`,
          dryRun: false,
        })
      }
    }
  }

  let flushSummary: unknown = null
  if (cli.execute && !cli.skipFlush) {
    flushSummary = await flushCombinedProceedsSplits({
      conn,
      manager,
      floorSol: 0.25,
      dryRun: false,
      label: `${PROCEEDS_SOURCE}:post-wave`,
    })
  }

  const end331 = await rpcRetry(() => conn.getBalance(manager.publicKey, 'confirmed'), 'getBalance:end')
  const okCount = results.filter((r) => r.status === 'SIM_OK' || r.status === 'CONFIRMED').length
  const deferredCount = results.filter((r) => r.status === 'DEFERRED_DRY_RUN').length
  const failCount = results.filter((r) => r.status === 'FAILED').length
  const totalSimNetSol = round(
    results
      .filter((r) => r.status === 'SIM_OK' || r.status === 'CONFIRMED')
      .reduce((s, r) => s + (r.simDelta331Sol ?? 0), 0),
    6,
  )

  const summary = {
    version: SCRIPT_VERSION,
    mode: cli.mode,
    execute: cli.execute,
    timestamp: new Date().toISOString(),
    feePayer: manager.publicKey.toBase58(),
    splitRecipient: PROCEEDS_SPLIT_RECIPIENT_STR,
    start331Sol: round(start331 / LAMPORTS_PER_SOL, 6),
    end331Sol: round(end331 / LAMPORTS_PER_SOL, 6),
    plannedCount: plans.length,
    okCount,
    deferredCount,
    failCount,
    totalSimNetSol,
    results,
    flushSummary,
  }

  // ZERO DRY-RUN STATE MUTATION: only write state receipt on LIVE execute!
  if (cli.execute) {
    writeJsonAtomic(STATE_FILE, summary)
  }

  console.log(stringifySafe(summary))
  if (failCount > 0) process.exitCode = 1
}

if (import.meta.main) {
  main().catch((err) => {
    console.error('[rescue51] FATAL:', err instanceof Error ? err.message : String(err))
    process.exit(1)
  })
}
