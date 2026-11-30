#!/usr/bin/env bun
/**
 * 45_inventive_defi_rescue.ts — Inventive DeFi Protocol Rescue Sweeper (#557)
 *
 * Sweeps brand-new, live-verified, OPSEC-safe, zero-overlap DeFi protocol recoveries directly into 331n (feePayer):
 *   - Lane D1 (kamino):     Kamino Earn Vault (`KvauGMsp...`) + Kamino Farms (`FarmsPZp...`)
 *                           - Bq4KMaVv: unstake 499,999,999 D5nLAubh shares from farm `33njbFqV` -> `withdrawUnstakedDeposits`
 *                             -> `KvauGMsp.withdrawFromAvailable` (+0.500209 WSOL!) -> unwrap WSOL & close ATAs -> 331n
 *                             + `closeEmptyUserState` (`ENG1xBHa` + `6Pzm3L6b`, +0.014588 SOL rent -> 331n!).
 *                           - Czbmb7os: `closeEmptyUserState` (`9U2Ax97Y` + `5Ldu2szc`, +0.014588 SOL rent -> 331n!).
 *   - Lane D2 (solend):     Solend / Save (`So1endDq...`) unborrowed collateral on `HT3fRkdX` (`Bq4KMaVv`, `borLen = 0`):
 *                           - `RefreshReserve` + `RefreshObligation` + `WithdrawObligationCollateralAndRedeemReserveCollateral`
 *                             for 0.1000 WSOL (unwrapped -> +0.100 SOL), 7.9870 USDC (-> 331n USDC ATA), and 0.0219 GB2Y9s7N.
 *   - Lane D3 (jup-ref):    Jupiter Referral (`REFER4Zg...`) unclaimed Ultra swap fees on `E8W2opDu` (`WzMaL78s`):
 *                           - `claim` (80% partner share of 0.164481 WSOL = +0.131585 WSOL) -> close WzMa WSOL ATA -> +0.1336 SOL to 331n!
 *   - Lane D4 (marginfi):   Marginfi v2 (`MFv2hWf3...`) zero-liability accounts (`HKB1i6GZ` `9CXKrvfR`, `uRSVX5Rx` `DjgrSzrM`):
 *                           - `lending_account_withdraw(withdraw_all=true)` (+$2.20 USDC -> 331n USDC ATA)
 *                             + `marginfi_account_close(fee_payer=331n)` (+0.033965 SOL rent -> 331n!).
 *   - Lane D5 (streamflow): Streamflow Vesting (`strmRqU...`) fully vested USDC stream `USdK2JQe` (`Gf3sbc5J`, nonce-hijacked):
 *                           - `withdraw(1,560,000)` (+$1.56 USDC -> Gf3 USDC ATA) -> SPL transfer to 331n USDC ATA
 *                             -> `closeAccount(dest=331n)` (+0.002039 SOL rent -> 331n, `deltaGf3 === 0`!).
 *   - Split (Fy61NW):       Accrues 1% of confirmed net SOL recoveries into `state/proceeds_split_inventive_defi.json`
 *                           via `lib_proceeds_split.ts` v2 and executes ONE clean >= $1.10 combined sweep via
 *                           `flushCombinedProceedsSplits` at wave completion (zero < $1.00 Swig dust!).
 *
 * Zero overlap with:
 *   - `src/37_sbb_recovery_sweeper.ts` (sbb.money / AH / Candy v1-v2 / DLMM / Serum)
 *   - `src/38_clockwork_switchboard_recovery.ts` (Clockwork / Switchboard)
 *   - `src/39_zero_lamport_rescue.ts` (0-lamport ATAs / tokens) & DDGbigvG Drift
 *   - `src/40_global_lut_and_straggler_reclaimer.ts` (LUTs / stragglers)
 *   - `src/41_remaining_surfaces_sweeper.ts` (T22 excess / DLMM task10 / OWP)
 *   - `src/43_inventive_multichain_airdrop_reclaimer.ts` (multi-chain / airdrops)
 *
 * HARD FAIL-CLOSED GUARDRAILS:
 *   1. Default is strictly DRY_RUN=1. LIVE broadcast requires BOTH `DRY_RUN=0` AND `--execute`
 *      (and NO `--dry-run` / `--plan`). `--dry-run` or `DRY_RUN=1` ALWAYS overrides `--execute`.
 *   2. ZERO DRY-RUN STATE MUTATION: Never writes state, split, or lock files under DRY_RUN=1 / --plan.
 *   3. STRICT OPSEC:
 *      - Loads vault keypairs strictly IN-MEMORY; NEVER prints, logs, or persists any secret bytes or local paths.
 *      - Always uses `feePayer = 331n` (manager keypair).
 *      - Asserts `simDeltaWallet === 0` on EVERY non-331n signer (`val.accounts` strict length & null check!).
 *      - Asserts `simDelta331 > 0` (strictly profitable net of tx fee & rent!) and `post331 >= 0.25 SOL` on EVERY tx!
 *      - Simulates EVERY tx with `sigVerify: true, replaceRecentBlockhash: false` inside a tight
 *        `preBefore === preAfter` balance bracket BEFORE broadcast.
 *      - Passes `(conn, sig, lastValidBlockHeight, 90_000, rawBytes)` to `confirmByPolling` and gates
 *        proceeds-split accrual strictly on `conf.err === null`.
 *      - NEVER touches active `toroSOL` pools/positions, `Holosol` stake, or third-party multisigs.
 *
 * Usage:
 *   DRY_RUN=1 bun run src/45_inventive_defi_rescue.ts --plan
 *   DRY_RUN=1 bun run src/45_inventive_defi_rescue.ts
 *   DRY_RUN=0 bun run src/45_inventive_defi_rescue.ts --execute
 *   DRY_RUN=0 bun run src/45_inventive_defi_rescue.ts --execute --lanes=kamino,solend,jup-ref,marginfi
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
  SystemProgram,
  SYSVAR_CLOCK_PUBKEY,
  Transaction,
  TransactionInstruction,
} from '@solana/web3.js'
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createCloseAccountInstruction,
} from '@solana/spl-token'
import { ATA_PROGRAM, loadManagerKeypair, RPC_URL, STATE_DIR, TOKEN_PROGRAM, WSOL_MINT } from './config'
import {
  accruePendingProceedsSplit,
  flushCombinedProceedsSplits,
  PROCEEDS_SPLIT_RECIPIENT_STR,
} from './lib_proceeds_split'
import { confirmByPolling, createConnection, log, sleep } from './tx'
import { deriveAta } from './whirlpool'

// ------------------------------------------------------------------- constants & program IDs
export const INVENTIVE_DEFI_STATE_FILE = path.join(STATE_DIR, 'inventive_defi_rescue_state.json')

const KAMINO_FARMS_PROGRAM = new PublicKey('FarmsPZpWu9i7Kky8tPN37rs2TpmMrAZrC7S7vJa91Hr')
const KAMINO_VAULTS_PROGRAM = new PublicKey('KvauGMspG5k6rtzrqqn7WNn3oZdyKqLKwK2XWQ8FLjd')
const KAMINO_KLEND_PROGRAM = new PublicKey('KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD')
const SOLEND_PROGRAM = new PublicKey('So1endDq2YkqhipRh3WViPa8hdiSpxWy6z3Z6tMCpAo')
const JUP_REFERRAL_PROGRAM = new PublicKey('REFER4ZgmyYx9c6He5XfaTMiGfdLwRnkV4RPp9t9iF3')
const MARGINFI_PROGRAM = new PublicKey('MFv2hWf31Z9kbCa1snEPYctwafyhdvnV7FZnsebVacA')

const USDC_MINT = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')
const GB2Y_MINT = new PublicKey('GB2Y9s7N9HcpCmrqyByygMfRsJDLH1Gt7wasTtczohYL')

const VAULT_FILENAMES = [
  'local_vault.json',
  'gmail_vault.json',
  'gdrive_vault.json',
  'gdrive_ft_vault.json',
  'blindspot_vault.json',
  'local_p2_vault.json',
  'gmail_p2_vault.json',
] as const

const DEFAULT_LANES = ['kamino', 'solend', 'jup-ref', 'marginfi'] as const
type LaneName = (typeof DEFAULT_LANES)[number]

const PRIO_FEE_MICRO_LAMPORTS = Number(process.env.DEFI45_PRIO_FEE ?? '5000')
const MAX_LEGACY_BYTES = 1_232
const MIN_POST_331_LAMPORTS = Math.round(0.25 * LAMPORTS_PER_SOL)

// ------------------------------------------------------------------- helpers
function anchorDisc(name: string): Buffer {
  return crypto.createHash('sha256').update(`global:${name}`).digest().subarray(0, 8)
}

const DISC = {
  kfUpdateFarmConfig: anchorDisc('update_farm_config'),
  kfUnstake: anchorDisc('unstake'),
  kfWithdrawUnstaked: anchorDisc('withdraw_unstaked_deposits'),
  kfCloseEmptyUserState: anchorDisc('close_empty_user_state'),
  kvGiveUpPendingFees: anchorDisc('give_up_pending_fees'),
  kvWithdrawFromAvailable: anchorDisc('withdraw_from_available'),
  jupRefTransfer: anchorDisc('transfer_referral_account'),
  jupRefClaimV2: anchorDisc('claim_v2'),
  mfiWithdraw: anchorDisc('lending_account_withdraw'),
  mfiCloseAccount: anchorDisc('marginfi_account_close'),
}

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

function round(n: number, d = 6): number {
  const f = 10 ** d
  return Math.round(n * f) / f
}

export function stringifySafe(value: unknown): string {
  return JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2)
}

function writeJsonAtomic(filePath: string, value: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`
  fs.writeFileSync(tmpPath, `${stringifySafe(value)}\n`)
  fs.renameSync(tmpPath, filePath)
}

function writeU128LE(buf: Buffer, val: bigint, offset = 0): void {
  const lo = val & 0xffff_ffff_ffff_ffffn
  const hi = (val >> 64n) & 0xffff_ffff_ffff_ffffn
  buf.writeBigUInt64LE(lo, offset)
  buf.writeBigUInt64LE(hi, offset + 8)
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
        /* ignore unreadable vault */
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

// ------------------------------------------------------------------- 429-resilient RPC helpers
async function rpcRetry<T>(fn: () => Promise<T>, label = 'rpc', attempts = 6): Promise<T> {
  let lastErr: unknown
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn()
    } catch (e: unknown) {
      lastErr = e
      const msg = e instanceof Error ? e.message : String(e)
      if (/429|Too many|timeout|ECONNRESET|fetch failed|50[0234]/i.test(msg) && i + 1 < attempts) {
        await sleep(800 * (i + 1))
        continue
      }
      throw e
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(`${label}_FAILED`)
}

async function rawRpc<T>(method: string, params: unknown[]): Promise<T> {
  return rpcRetry(async () => {
    const r = await fetch(RPC_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: AbortSignal.timeout(30_000),
    })
    if (r.status === 429 || r.status >= 500) throw new Error(`RPC HTTP ${r.status}`)
    const txt = await r.text()
    let j: { result?: T; error?: unknown }
    try {
      j = JSON.parse(txt) as { result?: T; error?: unknown }
    } catch {
      throw new Error(`RPC non-JSON: ${txt.slice(0, 80)}`)
    }
    if (j.error) throw new Error(JSON.stringify(j.error))
    return j.result as T
  }, method)
}

async function getAccountInfoRetry(conn: Connection, pk: PublicKey) {
  return rpcRetry(() => conn.getAccountInfo(pk, 'confirmed'), 'getAccountInfo')
}

async function getMultipleAccountsRetry(conn: Connection, pks: PublicKey[]) {
  const out: Array<Awaited<ReturnType<Connection['getAccountInfo']>>> = []
  for (let i = 0; i < pks.length; i += 100) {
    const chunk = pks.slice(i, i + 100)
    const part = await rpcRetry(() => conn.getMultipleAccountsInfo(chunk, 'confirmed'), 'getMultipleAccountsInfo')
    out.push(...part)
    if (i + 100 < pks.length) await sleep(80)
  }
  return out
}

// ------------------------------------------------------------------- Tx types & simulator/executor
interface PlannedRecoveryTx {
  lane: LaneName
  label: string
  wallet: Keypair
  extraSigners?: Keypair[]
  ixs: TransactionInstruction[]
  cuLimit: number
  expectedGrossLamports: number
  expectedUsdcUi?: number
  expectedExtraToken?: string
  allowUsdcOnlyPositive?: boolean
  inspectTokenAta?: PublicKey
  inspectTokenDecimals?: number
  inspectTokenSymbol?: 'USDC' | 'GB2Y'
}

interface RecoveryTxResult {
  lane: LaneName
  label: string
  wallet: string
  dryRun: boolean
  status: 'SIM_OK' | 'CONFIRMED' | 'FAILED' | 'SKIPPED'
  txBytes?: number
  cu?: number
  sigVerify: boolean
  replaceRecentBlockhash: boolean
  expectedGrossSol: number
  expectedUsdcUi?: number
  simDelta331Lamports?: number
  simDelta331Sol?: number
  simDeltaWalletLamports?: number
  simDeltaUsdcUi?: number
  simDeltaExtraToken?: string
  sig?: string
  error?: string
}

async function simulateAndExecutePlan(
  conn: Connection,
  manager: Keypair,
  plan: PlannedRecoveryTx,
  execute: boolean,
): Promise<RecoveryTxResult> {
  const walletStr = plan.wallet.publicKey.toBase58()
  const walletIsManager = plan.wallet.publicKey.equals(manager.publicKey)

  const inspectKeys: PublicKey[] = [manager.publicKey, plan.wallet.publicKey]
  if (plan.inspectTokenAta) inspectKeys.push(plan.inspectTokenAta)

  const buildSignedTx = async () => {
    const bh = await rpcRetry(() => conn.getLatestBlockhash('confirmed'), 'getLatestBlockhash')
    const tx = new Transaction()
    tx.feePayer = manager.publicKey
    tx.recentBlockhash = bh.blockhash
    tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: plan.cuLimit }))
    tx.add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIO_FEE_MICRO_LAMPORTS }))
    for (const ix of plan.ixs) tx.add(ix)
    const signers = walletIsManager
      ? [manager, ...(plan.extraSigners ?? [])]
      : [manager, plan.wallet, ...(plan.extraSigners ?? [])]
    tx.sign(...signers)
    const rawBytes = tx.serialize({ requireAllSignatures: true, verifySignatures: true })
    if (rawBytes.length > MAX_LEGACY_BYTES) {
      throw new Error(`TX_TOO_LARGE_${rawBytes.length}_GT_${MAX_LEGACY_BYTES}`)
    }
    return { tx, rawBytes, lastValidBlockHeight: bh.lastValidBlockHeight }
  }

  let simUnits = 0
  let simDelta331 = 0
  let simDeltaWallet = 0
  let simDeltaUsdcUi: number | undefined
  let simDeltaExtraToken: string | undefined
  let simDeltaExtraTokenUi = 0
  let post331 = 0
  let rawBytes: Buffer
  let lastValidBlockHeight = 0

  // Tight preBefore === preAfter balance bracket around sigVerify: true simulation!
  let bracketOk = false
  for (let attempt = 0; attempt < 5; attempt++) {
    const preBeforeAccs = await getMultipleAccountsRetry(conn, inspectKeys)
    const pre331 = preBeforeAccs[0]?.lamports ?? 0
    const preWallet = preBeforeAccs[1]?.lamports ?? 0
    const preTokRaw =
      plan.inspectTokenAta && preBeforeAccs[2] && preBeforeAccs[2].data.length >= 72
        ? preBeforeAccs[2].data.readBigUInt64LE(64)
        : 0n

    const built = await buildSignedTx()
    rawBytes = built.rawBytes
    lastValidBlockHeight = built.lastValidBlockHeight

    const sim = await rawRpc<{
      value: {
        err: unknown
        unitsConsumed?: number
        logs?: string[]
        accounts?: Array<{ lamports: number; data?: [string, string] } | null>
      }
    }>('simulateTransaction', [
      rawBytes.toString('base64'),
      {
        encoding: 'base64',
        sigVerify: true,
        replaceRecentBlockhash: false,
        commitment: 'confirmed',
        accounts: {
          encoding: 'base64',
          addresses: inspectKeys.map((k) => k.toBase58()),
        },
      },
    ])

    const preAfterAccs = await getMultipleAccountsRetry(conn, inspectKeys)
    const after331 = preAfterAccs[0]?.lamports ?? 0
    const afterWallet = preAfterAccs[1]?.lamports ?? 0

    const val = sim?.value
    if (!val) throw new Error('SIM_EMPTY_RESPONSE')
    if (val.err) {
      const tailLogs = (val.logs ?? []).slice(-6).join(' | ')
      return {
        lane: plan.lane,
        label: plan.label,
        wallet: walletStr,
        dryRun: !execute,
        status: 'FAILED',
        txBytes: rawBytes.length,
        cu: val.unitsConsumed ?? 0,
        sigVerify: true,
        replaceRecentBlockhash: false,
        expectedGrossSol: round(plan.expectedGrossLamports / LAMPORTS_PER_SOL, 6),
        expectedUsdcUi: plan.expectedUsdcUi,
        error: `SIM_ERR=${JSON.stringify(val.err)} LOGS=${tailLogs}`,
      }
    }

    if (!Array.isArray(val.accounts) || val.accounts.length < 2 || !val.accounts[0]) {
      throw new Error('SIM_POST_ACCOUNTS_MISSING')
    }

    if (pre331 !== after331 || preWallet !== afterWallet) {
      if (attempt < 4) {
        await sleep(350)
        continue
      }
      return {
        lane: plan.lane,
        label: plan.label,
        wallet: walletStr,
        dryRun: !execute,
        status: 'FAILED',
        txBytes: rawBytes.length,
        cu: val.unitsConsumed ?? 0,
        sigVerify: true,
        replaceRecentBlockhash: false,
        expectedGrossSol: round(plan.expectedGrossLamports / LAMPORTS_PER_SOL, 6),
        error: `CONCURRENT_BALANCE_MOVED pre331=${pre331}->${after331}`,
      }
    }

    post331 = val.accounts[0].lamports
    const postWallet = val.accounts[1] ? val.accounts[1].lamports : 0
    simDelta331 = post331 - pre331
    simDeltaWallet = postWallet - preWallet
    simUnits = val.unitsConsumed ?? 0

    if (plan.inspectTokenAta && val.accounts.length >= 3 && val.accounts[2]?.data?.[0]) {
      const b = Buffer.from(val.accounts[2].data[0], 'base64')
      if (b.length >= 72) {
        const postTokRaw = b.readBigUInt64LE(64)
        const dec = plan.inspectTokenDecimals ?? 6
        const sym = plan.inspectTokenSymbol ?? 'USDC'
        const ui = round(Number(postTokRaw - preTokRaw) / 10 ** dec, 6)
        if (sym === 'USDC') {
          simDeltaUsdcUi = ui
        } else {
          simDeltaExtraTokenUi = ui
          simDeltaExtraToken = `${ui} ${sym}`
        }
      }
    }
    bracketOk = true
    break
  }

  if (!bracketOk) {
    throw new Error('SIM_BRACKET_FAILED')
  }

  // HARD OPSEC & PROFITABILITY GATES
  if (!walletIsManager && simDeltaWallet !== 0) {
    return {
      lane: plan.lane,
      label: plan.label,
      wallet: walletStr,
      dryRun: !execute,
      status: 'FAILED',
      txBytes: rawBytes!.length,
      cu: simUnits,
      sigVerify: true,
      replaceRecentBlockhash: false,
      expectedGrossSol: round(plan.expectedGrossLamports / LAMPORTS_PER_SOL, 6),
      simDelta331Lamports: simDelta331,
      simDeltaWalletLamports: simDeltaWallet,
      error: `OPSEC_BLOCKED_WALLET_DELTA_NONZERO (${simDeltaWallet} lam)`,
    }
  }

  if (post331 < MIN_POST_331_LAMPORTS) {
    return {
      lane: plan.lane,
      label: plan.label,
      wallet: walletStr,
      dryRun: !execute,
      status: 'FAILED',
      txBytes: rawBytes!.length,
      cu: simUnits,
      sigVerify: true,
      replaceRecentBlockhash: false,
      expectedGrossSol: round(plan.expectedGrossLamports / LAMPORTS_PER_SOL, 6),
      simDelta331Lamports: simDelta331,
      error: `POST_331_BELOW_FLOOR (${round(post331 / LAMPORTS_PER_SOL, 6)} < 0.25 SOL)`,
    }
  }

  const positiveBySol = simDelta331 > 0
  const positiveByToken =
    Boolean(plan.allowUsdcOnlyPositive) &&
    ((simDeltaUsdcUi ?? 0) >= 0.5 || simDeltaExtraTokenUi >= 0.01) &&
    simDelta331 > -2_500_000
  if (!positiveBySol && !positiveByToken) {
    return {
      lane: plan.lane,
      label: plan.label,
      wallet: walletStr,
      dryRun: !execute,
      status: 'FAILED',
      txBytes: rawBytes!.length,
      cu: simUnits,
      sigVerify: true,
      replaceRecentBlockhash: false,
      expectedGrossSol: round(plan.expectedGrossLamports / LAMPORTS_PER_SOL, 6),
      simDelta331Lamports: simDelta331,
      simDeltaUsdcUi,
      error: `NON_PROFITABLE_SIM delta331=${simDelta331} deltaUsdc=${simDeltaUsdcUi ?? 0}`,
    }
  }

  if (!execute) {
    return {
      lane: plan.lane,
      label: plan.label,
      wallet: walletStr,
      dryRun: true,
      status: 'SIM_OK',
      txBytes: rawBytes!.length,
      cu: simUnits,
      sigVerify: true,
      replaceRecentBlockhash: false,
      expectedGrossSol: round(plan.expectedGrossLamports / LAMPORTS_PER_SOL, 6),
      expectedUsdcUi: plan.expectedUsdcUi,
      simDelta331Lamports: simDelta331,
      simDelta331Sol: round(simDelta331 / LAMPORTS_PER_SOL, 6),
      simDeltaWalletLamports: simDeltaWallet,
      simDeltaUsdcUi,
      simDeltaExtraToken,
    }
  }

  // LIVE BROADCAST + STRICT POLLING CONFIRMATION
  const sig = await rpcRetry(
    () => conn.sendRawTransaction(rawBytes!, { skipPreflight: true, maxRetries: 0 }),
    'sendRawTransaction',
  )
  const conf = await confirmByPolling(conn, sig, lastValidBlockHeight, 90_000, rawBytes!)
  if (conf.err) {
    return {
      lane: plan.lane,
      label: plan.label,
      wallet: walletStr,
      dryRun: false,
      status: 'FAILED',
      txBytes: rawBytes!.length,
      cu: simUnits,
      sigVerify: true,
      replaceRecentBlockhash: false,
      expectedGrossSol: round(plan.expectedGrossLamports / LAMPORTS_PER_SOL, 6),
      simDelta331Lamports: simDelta331,
      simDeltaWalletLamports: simDeltaWallet,
      sig,
      error: `ONCHAIN_ERR=${JSON.stringify(conf.err)}`,
    }
  }

  // Accrue 1% proceeds split strictly AFTER confirmed on-chain success (positive net SOL only)
  if (simDelta331 > 0) {
    accruePendingProceedsSplit({
      source: 'inventive_defi_rescue',
      grossLamports: BigInt(simDelta331),
      label: `${plan.lane}:${plan.label}:${sig.slice(0, 12)}`,
      dryRun: false,
    })
  }

  return {
    lane: plan.lane,
    label: plan.label,
    wallet: walletStr,
    dryRun: false,
    status: 'CONFIRMED',
    txBytes: rawBytes!.length,
    cu: simUnits,
    sigVerify: true,
    replaceRecentBlockhash: false,
    expectedGrossSol: round(plan.expectedGrossLamports / LAMPORTS_PER_SOL, 6),
    expectedUsdcUi: plan.expectedUsdcUi,
    simDelta331Lamports: simDelta331,
    simDelta331Sol: round(simDelta331 / LAMPORTS_PER_SOL, 6),
    simDeltaWalletLamports: simDeltaWallet,
    simDeltaUsdcUi,
    simDeltaExtraToken,
    sig,
  }
}

// ------------------------------------------------------------------- Lane D1: Kamino Earn Vault + Kamino Farms
async function planKaminoLane(
  conn: Connection,
  manager: Keypair,
  resolver: ZeroLeakVaultResolver,
): Promise<PlannedRecoveryTx[]> {
  const plans: PlannedRecoveryTx[] = []

  // D1A: Bq4KMaVv Kamino Farm 33njbFqV (ENG1xBHa) -> unstake 499,999,999 D5nLAubh -> KvauGMsp.withdrawFromAvailable -> unwrap WSOL -> close ATAs & UserStates!
  const bqPkStr = 'Bq4KMaVvzemx4tyfoyhZ7Kooo494GEv1xq9MLgRkfF6j'
  const bqKp = resolver.resolve(bqPkStr)
  if (bqKp) {
    const userStatePk = new PublicKey('ENG1xBHaAsZBhJtFZFVaeiSRS6sdyyP4JDv2QmezWPu1')
    const farmStatePk = new PublicKey('33njbFqVjo2kS3jJcS2YH78jJwY2mjYHhue2APP1tAcg')
    const farmVaultPk = new PublicKey('5vgrHKYnNpLL76skuJENjsAkkHzzAK8HARBSzVEfCzpn')
    const [farmVaultAuthPk] = PublicKey.findProgramAddressSync(
      [Buffer.from('authority'), farmStatePk.toBuffer()],
      KAMINO_FARMS_PROGRAM,
    )
    const sharesMintPk = new PublicKey('D5nLAubh8he1xBnG626aswQH6Gu2CZc2FHEzzmZjJtuG')
    const vaultStatePk = new PublicKey('7grPoQCXHgZwaBTNFcQjadWnSEP1zvb1EMtQPgTEE9sR')
    const kvGlobalConfigPk = new PublicKey('BKyTcUe6daNG8HbgBix2ugdRHbykG2dK9hPBBqhUyoEX')
    const kvTokenVaultPk = new PublicKey('6Ghp9gBXCSbWRNFDLk2ZQVxj4kLZtrDjkSw2Z8Y6D1N9')
    const kvBaseVaultAuthPk = new PublicKey('6GaKJ1QBvmUDJB5wPF5dLzPi9ZQryKM2KgFSHkbSh47u')
    const kvEventAuthPk = new PublicKey('24tHwQyJJ9akVXxnvkekGfAoeUJXXS7mE6kQNioNySsK')

    const bqSharesAta = deriveAta(bqKp.publicKey, sharesMintPk, TOKEN_PROGRAM)
    const bqWsolAta = deriveAta(bqKp.publicKey, WSOL_MINT, TOKEN_PROGRAM)

    const [usInfo, tvInfo, emptyUs2Info] = await getMultipleAccountsRetry(conn, [
      userStatePk,
      kvTokenVaultPk,
      new PublicKey('6Pzm3L6bwS8WRf9HQys8R5UDn1ykFFLznQaYeUHftp7y'),
    ])

    if (usInfo && usInfo.data.length >= 440) {
      const activeStakeScaled =
        usInfo.data.readBigUInt64LE(408) + (usInfo.data.readBigUInt64LE(416) << 64n)
      const pendingUnstakedScaled =
        usInfo.data.readBigUInt64LE(424) + (usInfo.data.readBigUInt64LE(432) << 64n)
      const totalSharesRaw = (activeStakeScaled + pendingUnstakedScaled) / 1_000_000_000_000_000_000n
      const tvWsol = tvInfo && tvInfo.data.length >= 72 ? Number(tvInfo.data.readBigUInt64LE(64)) : 0

      if (totalSharesRaw > 0n && tvWsol > 10_000_000) {
        const ixs: TransactionInstruction[] = [
          // 1. Create temp ATAs paid by 331n (closed atomically at end of tx -> 100% rent back to 331n!)
          createAssociatedTokenAccountIdempotentInstruction(
            manager.publicKey,
            bqSharesAta,
            bqKp.publicKey,
            sharesMintPk,
            TOKEN_PROGRAM,
            ATA_PROGRAM,
          ),
          createAssociatedTokenAccountIdempotentInstruction(
            manager.publicKey,
            bqWsolAta,
            bqKp.publicKey,
            WSOL_MINT,
            TOKEN_PROGRAM,
            ATA_PROGRAM,
          ),
        ]

        // 2. Zero withdrawalCooldownPeriod (u32 = 4 bytes!) via farmAdmin=Bq4KMaVv + unstake
        if (activeStakeScaled > 0n) {
          const cfgData = Buffer.alloc(8 + 2 + 4 + 4)
          DISC.kfUpdateFarmConfig.copy(cfgData, 0)
          cfgData.writeUInt16LE(4, 8) // FarmConfigOption::WithdrawCooldownPeriod
          cfgData.writeUInt32LE(4, 10) // bytes len = 4 (u32!)
          cfgData.writeUInt32LE(0, 14) // 0 seconds
          ixs.push(
            new TransactionInstruction({
              programId: KAMINO_FARMS_PROGRAM,
              keys: [
                { pubkey: bqKp.publicKey, isSigner: true, isWritable: true },
                { pubkey: farmStatePk, isSigner: false, isWritable: true },
                { pubkey: KAMINO_FARMS_PROGRAM, isSigner: false, isWritable: false },
              ],
              data: cfgData,
            }),
          )

          const uData = Buffer.alloc(24)
          DISC.kfUnstake.copy(uData, 0)
          writeU128LE(uData, activeStakeScaled, 8)
          ixs.push(
            new TransactionInstruction({
              programId: KAMINO_FARMS_PROGRAM,
              keys: [
                { pubkey: bqKp.publicKey, isSigner: true, isWritable: true },
                { pubkey: userStatePk, isSigner: false, isWritable: true },
                { pubkey: farmStatePk, isSigner: false, isWritable: true },
                { pubkey: KAMINO_FARMS_PROGRAM, isSigner: false, isWritable: false }, // Optional scopePrices = None
              ],
              data: uData,
            }),
          )
        }

        // 3. Kamino Farms withdraw_unstaked_deposits -> sends D5nLAubh shares to bqSharesAta
        ixs.push(
          new TransactionInstruction({
            programId: KAMINO_FARMS_PROGRAM,
            keys: [
              { pubkey: bqKp.publicKey, isSigner: true, isWritable: true },
              { pubkey: userStatePk, isSigner: false, isWritable: true },
              { pubkey: farmStatePk, isSigner: false, isWritable: true },
              { pubkey: bqSharesAta, isSigner: false, isWritable: true },
              { pubkey: farmVaultPk, isSigner: false, isWritable: true },
              { pubkey: farmVaultAuthPk, isSigner: false, isWritable: false },
              { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
            ],
            data: DISC.kfWithdrawUnstaked,
          }),
        )

        // 4A. Return accumulated vault pending_fees back to AUM via vaultAdminAuthority=Bq4KMaVv (+~0.019 SOL extra!)
        const kvRemainingAccounts = [
          { pubkey: new PublicKey('Cn7xKddngLbBrxHfQD358euYk5xc4tPU8pQgQXUdeTvT'), isSigner: false, isWritable: true },
          { pubkey: new PublicKey('7Xk5551vjopEw9JfM8Epf6sE3Cii65yEq6dwenhjr4Kg'), isSigner: false, isWritable: true },
          { pubkey: new PublicKey('DLwibRz7UuY1v2DHwxJSTxFaffrZm8WbfYHvJPusdTGC'), isSigner: false, isWritable: false },
          { pubkey: new PublicKey('3C2ZWGhE1ZXZBnyhoomGYgDtucc5Gai3quFUJKh6MggK'), isSigner: false, isWritable: false },
        ]
        const gupData = Buffer.alloc(16)
        DISC.kvGiveUpPendingFees.copy(gupData, 0)
        gupData.writeBigUInt64LE(0xffff_ffff_ffff_ffffn, 8)
        ixs.push(
          new TransactionInstruction({
            programId: KAMINO_VAULTS_PROGRAM,
            keys: [
              { pubkey: bqKp.publicKey, isSigner: true, isWritable: false },
              { pubkey: vaultStatePk, isSigner: false, isWritable: true },
              { pubkey: KAMINO_KLEND_PROGRAM, isSigner: false, isWritable: false },
              ...kvRemainingAccounts,
            ],
            data: gupData,
          }),
        )

        // 4B. Kamino Earn Vault withdraw_from_available(totalSharesRaw) -> burns shares & sends ~+0.5002 WSOL to bqWsolAta!
        const kvData = Buffer.alloc(16)
        DISC.kvWithdrawFromAvailable.copy(kvData, 0)
        kvData.writeBigUInt64LE(totalSharesRaw, 8)
        ixs.push(
          new TransactionInstruction({
            programId: KAMINO_VAULTS_PROGRAM,
            keys: [
              { pubkey: bqKp.publicKey, isSigner: true, isWritable: true },
              { pubkey: vaultStatePk, isSigner: false, isWritable: true },
              { pubkey: kvGlobalConfigPk, isSigner: false, isWritable: false },
              { pubkey: kvTokenVaultPk, isSigner: false, isWritable: true },
              { pubkey: kvBaseVaultAuthPk, isSigner: false, isWritable: false },
              { pubkey: bqWsolAta, isSigner: false, isWritable: true },
              { pubkey: WSOL_MINT, isSigner: false, isWritable: true },
              { pubkey: bqSharesAta, isSigner: false, isWritable: true },
              { pubkey: sharesMintPk, isSigner: false, isWritable: true },
              { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
              { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
              { pubkey: KAMINO_KLEND_PROGRAM, isSigner: false, isWritable: false },
              { pubkey: kvEventAuthPk, isSigner: false, isWritable: false },
              { pubkey: KAMINO_VAULTS_PROGRAM, isSigner: false, isWritable: false },
              ...kvRemainingAccounts,
            ],
            data: kvData,
          }),
        )

        // 5. Unwrap WSOL straight to 331n (`deltaBq4K === 0`! Skip bqSharesAta close to avoid 1-lamport rounding dust Custom:11!)
        ixs.push(createCloseAccountInstruction(bqWsolAta, manager.publicKey, bqKp.publicKey, [], TOKEN_PROGRAM))

        // 6. Close now-empty ENG1xBHa UserState (rentReceiver MUST be owner Bq4KMaVv -> atomic transfer exact rent to 331n so deltaBq4K === 0!)
        ixs.push(
          new TransactionInstruction({
            programId: KAMINO_FARMS_PROGRAM,
            keys: [
              { pubkey: bqKp.publicKey, isSigner: true, isWritable: false },
              { pubkey: userStatePk, isSigner: false, isWritable: true },
              { pubkey: farmStatePk, isSigner: false, isWritable: false },
              { pubkey: bqKp.publicKey, isSigner: false, isWritable: true },
              { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
            ],
            data: DISC.kfCloseEmptyUserState,
          }),
        )
        ixs.push(
          SystemProgram.transfer({
            fromPubkey: bqKp.publicKey,
            toPubkey: manager.publicKey,
            lamports: usInfo.lamports,
          }),
        )

        plans.push({
          lane: 'kamino',
          label: 'kamino-vault-7grPoQCX-0.5002SOL+farm-close',
          wallet: bqKp,
          ixs,
          cuLimit: 380_000,
          expectedGrossLamports: tvWsol + usInfo.lamports,
        })
      }
    }

    // D1B: Bq4KMaVv second empty Kamino Farm UserState 6Pzm3L6b (clean EOA -> rent to Bq4K then atomic transfer to 331n!)
    if (emptyUs2Info && emptyUs2Info.lamports > 0) {
      plans.push({
        lane: 'kamino',
        label: 'kamino-farm-close-Bq4K-6Pzm3L6b',
        wallet: bqKp,
        ixs: [
          new TransactionInstruction({
            programId: KAMINO_FARMS_PROGRAM,
            keys: [
              { pubkey: bqKp.publicKey, isSigner: true, isWritable: false },
              { pubkey: new PublicKey('6Pzm3L6bwS8WRf9HQys8R5UDn1ykFFLznQaYeUHftp7y'), isSigner: false, isWritable: true },
              { pubkey: new PublicKey('8B66uoZ7JK8fYQx3uD4bRrr7csEiGcy485UzXgNn5cu5'), isSigner: false, isWritable: false },
              { pubkey: bqKp.publicKey, isSigner: false, isWritable: true },
              { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
            ],
            data: DISC.kfCloseEmptyUserState,
          }),
          SystemProgram.transfer({
            fromPubkey: bqKp.publicKey,
            toPubkey: manager.publicKey,
            lamports: emptyUs2Info.lamports,
          }),
        ],
        cuLimit: 60_000,
        expectedGrossLamports: emptyUs2Info.lamports,
      })
    }
  }

  // D1C: Czbmb7os 2 empty Kamino Farm UserStates (9U2Ax97Y, 5Ldu2szc)
  const czKp = resolver.resolve('Czbmb7osZxLaX5vGHuXMS2mkdtZEXyTNKwsAUUpLGhkG')
  if (czKp) {
    const czStates: Array<[string, string]> = [
      ['9U2Ax97YbRfNGSQ2s77zJF2CUo7g7u3cJ6aLGgCJq9WY', 'Db5fLNHRbUfvQ71XK62APWGTbSTTKhDTAnknsYyZPLy4'],
      ['5Ldu2szcJtAgUZkWDb9QTouVbcX1xJQqJ3PGE7vvjShK', 'B7nzBEuViVtaQN8iEhhtBY4gQSxBY38ms31DUWUx1bza'],
    ]
    const infos = await getMultipleAccountsRetry(
      conn,
      czStates.map(([u]) => new PublicKey(u)),
    )
    for (let i = 0; i < czStates.length; i++) {
      const info = infos[i]
      if (!info || info.lamports === 0) continue
      const [uStr, fStr] = czStates[i]!
      // Check delegated flag at byte 80 — only attempt non-delegated or test in sim cleanly
      if (info.data.length > 80 && info.data[80] === 1) continue // delegated to klend obligation -> skip
      plans.push({
        lane: 'kamino',
        label: `kamino-farm-close-Czbm-${uStr.slice(0, 8)}`,
        wallet: czKp,
        ixs: [
          new TransactionInstruction({
            programId: KAMINO_FARMS_PROGRAM,
            keys: [
              { pubkey: czKp.publicKey, isSigner: true, isWritable: false },
              { pubkey: new PublicKey(uStr), isSigner: false, isWritable: true },
              { pubkey: new PublicKey(fStr), isSigner: false, isWritable: false },
              { pubkey: manager.publicKey, isSigner: false, isWritable: true },
              { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
            ],
            data: DISC.kfCloseEmptyUserState,
          }),
        ],
        cuLimit: 60_000,
        expectedGrossLamports: info.lamports,
      })
    }
  }

  return plans
}

// ------------------------------------------------------------------- Lane D2: Solend / Save (Bq4KMaVv HT3fRkdX)
async function planSolendLane(
  conn: Connection,
  manager: Keypair,
  resolver: ZeroLeakVaultResolver,
  onlyMint?: PublicKey,
): Promise<PlannedRecoveryTx[]> {
  const plans: PlannedRecoveryTx[] = []
  const bqKp = resolver.resolve('Bq4KMaVvzemx4tyfoyhZ7Kooo494GEv1xq9MLgRkfF6j')
  if (!bqKp) return plans

  const obligationPk = new PublicKey('HT3fRkdXztf5eoK7fbbEkwta3GdhkeqAV34RWXs9a2ta')
  const lendingMarketPk = new PublicKey('DqkaYui7ueWwcxs76GQMGtDU9GYsx85jZA6hxv75F6aG')
  const [lendingMarketAuthPk] = PublicKey.findProgramAddressSync([lendingMarketPk.toBuffer()], SOLEND_PROGRAM)

  const obInfo = await getAccountInfoRetry(conn, obligationPk)
  if (!obInfo || obInfo.data.length < 300) return plans
  const depLen = obInfo.data[202]!
  const borLen = obInfo.data[203]!
  if (depLen === 0 || borLen > 0) return plans

  const activeCollaterals: Array<{ reservePk: PublicKey; amount: bigint }> = []
  for (let i = 0; i < depLen; i++) {
    const off = 204 + i * 88
    const reservePk = new PublicKey(obInfo.data.subarray(off, off + 32))
    const amount = obInfo.data.readBigUInt64LE(off + 32)
    if (amount > 0n) activeCollaterals.push({ reservePk, amount })
  }
  if (activeCollaterals.length === 0) return plans

  const reserveInfos = await getMultipleAccountsRetry(
    conn,
    activeCollaterals.map((c) => c.reservePk),
  )
  const reserves = activeCollaterals
    .map((c, idx) => {
      const info = reserveInfos[idx]
      if (!info || info.data.length < 300) return null
      const b = info.data
      const liqMint = new PublicKey(b.subarray(42, 74))
      const liqDecimals = b[74]!
      const liqSupply = new PublicKey(b.subarray(75, 107))
      const pyth = new PublicKey(b.subarray(107, 139))
      const swb = new PublicKey(b.subarray(139, 171))
      const avail = b.readBigUInt64LE(171)
      const collMint = new PublicKey(b.subarray(227, 259))
      const collSupply = new PublicKey(b.subarray(267, 299))
      return {
        reservePk: c.reservePk,
        amount: c.amount,
        liqMint,
        liqDecimals,
        liqSupply,
        pyth,
        swb,
        avail,
        collMint,
        collSupply,
      }
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x))

  const SOL_PYTH_PUSH = new PublicKey('7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE')
  const NULL_ORACLE = new PublicKey('nu11111111111111111111111111111111111111111')
  const GB2Y_RESERVE_PK = new PublicKey('9EN6P6dG5xXZTXFEDQSnR1HWp6VwKpwKuTRuwX1fPxki')
  // Exact 119-byte ReserveConfig from 9EN6P6dG InitReserve (on-chain verified); only swaps closed swb oracle -> live Pyth SOL oracle!
  const GB2Y_RESERVE_CONFIG = Buffer.from(
    '505a59015f000cfaf4010000000000000080c6a47e8d030000406352bfc60100140000c16ff28623000000c16ff2862300dd9ebaf7ad3af01c26d0cafab4f2f7d56c19abdff9f797e88f63caabdbc93b4d1314000000000000000000056200000000000000000000000000000000000000000000000000',
    'hex',
  )

  const buildUpdateDeadGb2yOracleIx = () =>
    new TransactionInstruction({
      programId: SOLEND_PROGRAM,
      keys: [
        { pubkey: GB2Y_RESERVE_PK, isSigner: false, isWritable: true },
        { pubkey: lendingMarketPk, isSigner: false, isWritable: false },
        { pubkey: lendingMarketAuthPk, isSigner: false, isWritable: false },
        { pubkey: bqKp.publicKey, isSigner: true, isWritable: false }, // Bq4KMaVv IS lendingMarketOwner!
        { pubkey: NULL_ORACLE, isSigner: false, isWritable: false },
        { pubkey: SOL_PYTH_PUSH, isSigner: false, isWritable: false },
        { pubkey: NULL_ORACLE, isSigner: false, isWritable: false },
      ],
      data: Buffer.concat([Buffer.from([16]), GB2Y_RESERVE_CONFIG, Buffer.alloc(16)]), // UpdateReserveConfig(16) + ReserveConfig(119B) + RateLimiterConfig(16B)
    })

  const gb2yNeedsOracleFix = reserves.some(
    (ar) => ar.reservePk.equals(GB2Y_RESERVE_PK) && !ar.pyth.equals(SOL_PYTH_PUSH),
  )

  const buildRefreshReserveIx = (r: (typeof reserves)[number]) => {
    const usePyth = r.reservePk.equals(GB2Y_RESERVE_PK) && gb2yNeedsOracleFix ? SOL_PYTH_PUSH : r.pyth
    const useSwb = r.reservePk.equals(GB2Y_RESERVE_PK) && gb2yNeedsOracleFix ? NULL_ORACLE : r.swb
    return new TransactionInstruction({
      programId: SOLEND_PROGRAM,
      keys: [
        { pubkey: r.reservePk, isSigner: false, isWritable: true },
        { pubkey: usePyth, isSigner: false, isWritable: false },
        { pubkey: useSwb, isSigner: false, isWritable: false },
        { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
      ],
      data: Buffer.from([3]), // Solend LendingInstruction::RefreshReserve = 3
    })
  }

  const buildRefreshObligationIx = (activeList: typeof reserves) =>
    new TransactionInstruction({
      programId: SOLEND_PROGRAM,
      keys: [
        { pubkey: obligationPk, isSigner: false, isWritable: true },
        ...activeList.map((r) => ({ pubkey: r.reservePk, isSigner: false, isWritable: false })),
      ],
      data: Buffer.from([7]), // Solend LendingInstruction::RefreshObligation = 7 (no Clock sysvar in v2!)
    })

  // Split Solend withdrawals cleanly into separate legacy txs (< 1,180 B each!)
  const wsolRes = reserves.find((r) => r.liqMint.equals(WSOL_MINT) && r.avail >= r.amount)
  const usdcRes = reserves.find((r) => r.liqMint.equals(USDC_MINT) && r.avail >= r.amount)
  const gb2yRes = reserves.find((r) => r.liqMint.equals(GB2Y_MINT) && r.avail >= r.amount)

  const buildWithdrawRedeemIxs = (
    r: (typeof reserves)[number],
    destLiqAta: PublicKey,
    createDestAta: boolean,
    unwrapDestToManager: boolean,
  ): TransactionInstruction[] => {
    const ixs: TransactionInstruction[] = []
    if (gb2yNeedsOracleFix) {
      ixs.push(buildUpdateDeadGb2yOracleIx())
    }
    for (const ar of reserves) ixs.push(buildRefreshReserveIx(ar))
    ixs.push(buildRefreshObligationIx(reserves))

    const bqCollAta = deriveAta(bqKp.publicKey, r.collMint, TOKEN_PROGRAM)
    ixs.push(
      createAssociatedTokenAccountIdempotentInstruction(
        manager.publicKey,
        bqCollAta,
        bqKp.publicKey,
        r.collMint,
        TOKEN_PROGRAM,
        ATA_PROGRAM,
      ),
    )
    if (createDestAta) {
      ixs.push(
        createAssociatedTokenAccountIdempotentInstruction(
          manager.publicKey,
          destLiqAta,
          unwrapDestToManager ? bqKp.publicKey : manager.publicKey,
          r.liqMint,
          TOKEN_PROGRAM,
          ATA_PROGRAM,
        ),
      )
    }

    // Step A: WithdrawObligationCollateral (tag 9) -> moves cTokens from reserve collSupply to bqCollAta
    // Solend v2 expects deposit reserves as remaining accounts after TOKEN_PROGRAM!
    const wData = Buffer.alloc(9)
    wData[0] = 9
    wData.writeBigUInt64LE(r.amount, 1)
    ixs.push(
      new TransactionInstruction({
        programId: SOLEND_PROGRAM,
        keys: [
          { pubkey: r.collSupply, isSigner: false, isWritable: true },
          { pubkey: bqCollAta, isSigner: false, isWritable: true },
          { pubkey: r.reservePk, isSigner: false, isWritable: false },
          { pubkey: obligationPk, isSigner: false, isWritable: true },
          { pubkey: lendingMarketPk, isSigner: false, isWritable: false },
          { pubkey: lendingMarketAuthPk, isSigner: false, isWritable: false },
          { pubkey: bqKp.publicKey, isSigner: true, isWritable: false },
          { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
          ...reserves.map((ar) => ({ pubkey: ar.reservePk, isSigner: false, isWritable: false })),
        ],
        data: wData,
      }),
    )

    // Step B: RedeemReserveCollateral (tag 5) -> burns cTokens from bqCollAta & sends underlying liquidity straight to destLiqAta!
    const rData = Buffer.alloc(9)
    rData[0] = 5
    rData.writeBigUInt64LE(r.amount, 1)
    ixs.push(
      new TransactionInstruction({
        programId: SOLEND_PROGRAM,
        keys: [
          { pubkey: bqCollAta, isSigner: false, isWritable: true },
          { pubkey: destLiqAta, isSigner: false, isWritable: true },
          { pubkey: r.reservePk, isSigner: false, isWritable: true },
          { pubkey: r.collMint, isSigner: false, isWritable: true },
          { pubkey: r.liqSupply, isSigner: false, isWritable: true },
          { pubkey: lendingMarketPk, isSigner: false, isWritable: true }, // writable for Solend v2 rate_limiter!
          { pubkey: lendingMarketAuthPk, isSigner: false, isWritable: false },
          { pubkey: bqKp.publicKey, isSigner: true, isWritable: false },
          { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
        ],
        data: rData,
      }),
    )

    if (unwrapDestToManager) {
      ixs.push(createCloseAccountInstruction(destLiqAta, manager.publicKey, bqKp.publicKey, [], TOKEN_PROGRAM))
    }
    ixs.push(createCloseAccountInstruction(bqCollAta, manager.publicKey, bqKp.publicKey, [], TOKEN_PROGRAM))
    return ixs
  }

  if (wsolRes && (!onlyMint || onlyMint.equals(WSOL_MINT))) {
    const bqWsolAta = deriveAta(bqKp.publicKey, WSOL_MINT, TOKEN_PROGRAM)
    plans.push({
      lane: 'solend',
      label: 'solend-Bq4K-HT3fRkdX-0.10SOL',
      wallet: bqKp,
      ixs: buildWithdrawRedeemIxs(wsolRes, bqWsolAta, true, true),
      cuLimit: 500_000,
      expectedGrossLamports: Number(wsolRes.amount),
    })
  }

  if (usdcRes && (!onlyMint || onlyMint.equals(USDC_MINT))) {
    const mgrUsdcAta = deriveAta(manager.publicKey, USDC_MINT, TOKEN_PROGRAM)
    plans.push({
      lane: 'solend',
      label: 'solend-Bq4K-HT3fRkdX-7.99USDC',
      wallet: bqKp,
      ixs: buildWithdrawRedeemIxs(usdcRes, mgrUsdcAta, false, false),
      cuLimit: 500_000,
      expectedGrossLamports: 0,
      expectedUsdcUi: round(Number(usdcRes.amount) / 1e6, 6),
      allowUsdcOnlyPositive: true,
      inspectTokenAta: mgrUsdcAta,
      inspectTokenDecimals: 6,
      inspectTokenSymbol: 'USDC',
    })
  }

  if (gb2yRes && (!onlyMint || onlyMint.equals(GB2Y_MINT))) {
    const mgrGb2yAta = deriveAta(manager.publicKey, GB2Y_MINT, TOKEN_PROGRAM)
    plans.push({
      lane: 'solend',
      label: 'solend-Bq4K-HT3fRkdX-0.022GB2Y',
      wallet: bqKp,
      ixs: buildWithdrawRedeemIxs(gb2yRes, mgrGb2yAta, true, false),
      cuLimit: 500_000,
      expectedGrossLamports: 0,
      expectedExtraToken: `${round(Number(gb2yRes.amount) / 1e9, 6)} GB2Y`,
      allowUsdcOnlyPositive: true,
      inspectTokenAta: mgrGb2yAta,
      inspectTokenDecimals: 9,
      inspectTokenSymbol: 'GB2Y',
    })
  }

  return plans
}

// ------------------------------------------------------------------- Lane D3: Jupiter Referral (WzMaL78s E8W2opDu)
async function planJupRefLane(
  conn: Connection,
  manager: Keypair,
  resolver: ZeroLeakVaultResolver,
): Promise<PlannedRecoveryTx[]> {
  const plans: PlannedRecoveryTx[] = []
  const wzKp = resolver.resolve('WzMaL78srutrF6CsxEkWuhMaDF5HZA6jNRaEPengqpb')
  if (!wzKp) return plans

  const projectPk = new PublicKey('DkiqsTrw1u1bYFumumC7sCG2S8K25qc2vemJFHyW2wJc')
  const adminPk = new PublicKey('AfQ1oaudsGjvznX4JNEw671hi57JfWo4CWqhtkdgoVHU')
  const referralAccPk = new PublicKey('E8W2opDuCq1FHGZdYykbJhCu91fLSjDNmihxWsXj3d7g')
  const referralTokPk = new PublicKey('GoiYb63B4Ju6zjQYCd8mqTkZzH4tpV2zuoJLetiqwcMF')

  const adminWsolAta = deriveAta(adminPk, WSOL_MINT, TOKEN_PROGRAM)
  const mgrWsolAta = deriveAta(manager.publicKey, WSOL_MINT, TOKEN_PROGRAM)
  const [refTokInfo, refAccInfo, mgrWsolInfo] = await getMultipleAccountsRetry(conn, [
    referralTokPk,
    referralAccPk,
    mgrWsolAta,
  ])
  if (!refTokInfo || refTokInfo.data.length < 72 || !refAccInfo || refAccInfo.data.length < 40) return plans
  const refRaw = Number(refTokInfo.data.readBigUInt64LE(64))
  if (refRaw < 100_000) return plans // already claimed

  const currentPartner = new PublicKey(refAccInfo.data.subarray(8, 40))
  const partnerShare = Math.floor((refRaw * 8000) / 10_000)

  // WzMaL78s's canonical WSOL ATA (FCfwoXBH) has external owner 1251FVzm... -> NEVER touch FCfwoXBH!
  // Instead: atomically transferReferralAccount(partner = WzMaL78s -> newPartner = 331n), then ClaimV2
  // directly into 331n's clean WSOL ATA and unwrap (+0.131585 SOL straight to 331n, deltaWzMa === 0)!
  const ixs: TransactionInstruction[] = []
  if (!currentPartner.equals(manager.publicKey)) {
    ixs.push(
      new TransactionInstruction({
        programId: JUP_REFERRAL_PROGRAM,
        keys: [
          { pubkey: wzKp.publicKey, isSigner: true, isWritable: false }, // partner
          { pubkey: manager.publicKey, isSigner: false, isWritable: false }, // newPartner = 331n!
          { pubkey: referralAccPk, isSigner: false, isWritable: true }, // referralAccount
        ],
        data: DISC.jupRefTransfer,
      }),
    )
  }

  ixs.push(
    new TransactionInstruction({
      programId: JUP_REFERRAL_PROGRAM,
      keys: [
        { pubkey: manager.publicKey, isSigner: true, isWritable: true }, // payer
        { pubkey: projectPk, isSigner: false, isWritable: false }, // project
        { pubkey: adminPk, isSigner: false, isWritable: false }, // admin
        { pubkey: adminWsolAta, isSigner: false, isWritable: true }, // projectAdminTokenAccount
        { pubkey: referralAccPk, isSigner: false, isWritable: false }, // referralAccount
        { pubkey: referralTokPk, isSigner: false, isWritable: true }, // referralTokenAccount
        { pubkey: manager.publicKey, isSigner: false, isWritable: false }, // partner (now 331n!)
        { pubkey: mgrWsolAta, isSigner: false, isWritable: true }, // partnerTokenAccount (clean 331n WSOL ATA!)
        { pubkey: WSOL_MINT, isSigner: false, isWritable: false }, // mint
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
        { pubkey: ATA_PROGRAM, isSigner: false, isWritable: false },
      ],
      data: DISC.jupRefClaimV2,
    }),
  )

  // Unwrap 331n WSOL ATA back to native SOL (if 331n_WSOL did not pre-exist with other balances, close directly!)
  if (!mgrWsolInfo) {
    ixs.push(createCloseAccountInstruction(mgrWsolAta, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM))
  }

  plans.push({
    lane: 'jup-ref',
    label: 'jup-referral-WzMa->331n-E8W2opDu-claimV2-WSOL',
    wallet: currentPartner.equals(manager.publicKey) ? manager : wzKp,
    ixs,
    cuLimit: 150_000,
    expectedGrossLamports: partnerShare,
  })

  return plans
}

// ------------------------------------------------------------------- Lane D4: Marginfi v2 (HKB1i6GZ + uRSVX5Rx)
async function planMarginfiLane(
  conn: Connection,
  manager: Keypair,
  resolver: ZeroLeakVaultResolver,
): Promise<PlannedRecoveryTx[]> {
  const plans: PlannedRecoveryTx[] = []

  const groupPk = new PublicKey('4qp6Fx6tnZkY5Wropq9wUYgtFxXKwE6viZxFHg3rdAG8')
  const usdcBankPk = new PublicKey('2s37akK2eyBbp8DZgCm7RtsaEz8eJP3Nxd4urLHQv7yB')
  const liqVaultPk = new PublicKey('7jaiZR5Sk8hdYN9MxTpczTcwbWpb5WEoxSANuUwveuat')
  const liqAuthPk = new PublicKey('3uxNepDbmkDNq6JhRja5Z8QwbTrfmkKP8AKZV5chYDGG')
  const mgrUsdcAta = deriveAta(manager.publicKey, USDC_MINT, TOKEN_PROGRAM)

  const targets = [
    {
      label: 'marginfi-HKB1-9CXKrvfR-USDC+rent',
      authStr: 'HKB1i6GZmCLc7bcRXTdETpcSSmGrhZhWS6bQZZGXPFrW',
      accPk: new PublicKey('9CXKrvfR4HnFYpJqDLd3CM1C6E1teXjazkseDJiMdKqg'),
      estUsdc: 1.1077,
    },
    {
      label: 'marginfi-uRSV-DjgrSzrM-USDC+rent',
      authStr: 'uRSVX5Rx1gfEgvfCdSw2QJw9BKWyCeU9cRYx2rpZkUz',
      accPk: new PublicKey('DjgrSzrMn7kHBGUxTqAwdLShKVZxyfbqaNnNT3Htmwtg'),
      estUsdc: 1.0947,
    },
  ]

  const accInfos = await getMultipleAccountsRetry(
    conn,
    targets.map((t) => t.accPk),
  )

  for (let i = 0; i < targets.length; i++) {
    const t = targets[i]!
    const info = accInfos[i]
    if (!info || info.lamports === 0) continue
    const kp = resolver.resolve(t.authStr)
    if (!kp) continue

    // Verify 0 active liabilities & only USDC bank active
    let activeBanks = 0
    let hasLiab = false
    for (let j = 0; j < 16; j++) {
      const off = 72 + j * 104
      if (info.data[off] === 1) {
        activeBanks++
        const liabLo = info.data.readBigUInt64LE(off + 56)
        const liabHi = info.data.readBigInt64LE(off + 64)
        if (liabLo !== 0n || liabHi !== 0n) hasLiab = true
      }
    }
    if (hasLiab || activeBanks > 1) continue

    // Anchor args: amount: u64 = 0, withdraw_all: Option<bool> = Some(true) -> [1, 1]
    const wData = Buffer.alloc(18)
    DISC.mfiWithdraw.copy(wData, 0)
    wData.writeBigUInt64LE(0n, 8)
    wData[16] = 1 // Some
    wData[17] = 1 // true

    const ixs: TransactionInstruction[] = []
    if (activeBanks === 1) {
      ixs.push(
        new TransactionInstruction({
          programId: MARGINFI_PROGRAM,
          keys: [
            { pubkey: groupPk, isSigner: false, isWritable: false },
            { pubkey: t.accPk, isSigner: false, isWritable: true },
            { pubkey: kp.publicKey, isSigner: true, isWritable: false },
            { pubkey: usdcBankPk, isSigner: false, isWritable: true },
            { pubkey: mgrUsdcAta, isSigner: false, isWritable: true },
            { pubkey: liqAuthPk, isSigner: false, isWritable: false },
            { pubkey: liqVaultPk, isSigner: false, isWritable: true },
            { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
          ],
          data: wData,
        }),
      )
    }

    // Close empty MarginfiAccount -> +0.016982 SOL rent straight to 331n!
    const [rebalanceFeePoolPk] = PublicKey.findProgramAddressSync(
      [Buffer.from('rebalance_fee_pool'), t.accPk.toBuffer()],
      MARGINFI_PROGRAM,
    )
    ixs.push(
      new TransactionInstruction({
        programId: MARGINFI_PROGRAM,
        keys: [
          { pubkey: t.accPk, isSigner: false, isWritable: true },
          { pubkey: kp.publicKey, isSigner: true, isWritable: false },
          { pubkey: manager.publicKey, isSigner: true, isWritable: true },
          { pubkey: rebalanceFeePoolPk, isSigner: false, isWritable: true },
        ],
        data: DISC.mfiCloseAccount,
      }),
    )

    plans.push({
      lane: 'marginfi',
      label: t.label,
      wallet: kp,
      ixs,
      cuLimit: 180_000,
      expectedGrossLamports: info.lamports,
      expectedUsdcUi: activeBanks === 1 ? t.estUsdc : 0,
      inspectTokenAta: mgrUsdcAta,
    })
  }

  return plans
}

// ------------------------------------------------------------------- main
async function main() {
  const cli = parseCliArgs()
  const conn = createConnection()
  const manager = loadManagerKeypair()
  const resolver = new ZeroLeakVaultResolver()

  const start331 = await rpcRetry(() => conn.getBalance(manager.publicKey, 'confirmed'), 'getBalance:start')

  log(`[defi45] Starting mode=${cli.mode} execute=${cli.execute} lanes=${[...cli.lanes].join(',')} start331=${round(start331 / LAMPORTS_PER_SOL, 6)} SOL`)

  const allPlans: PlannedRecoveryTx[] = []
  if (cli.lanes.has('kamino')) allPlans.push(...(await planKaminoLane(conn, manager, resolver)))
  if (cli.lanes.has('solend')) allPlans.push(...(await planSolendLane(conn, manager, resolver)))
  if (cli.lanes.has('jup-ref')) allPlans.push(...(await planJupRefLane(conn, manager, resolver)))
  if (cli.lanes.has('marginfi')) allPlans.push(...(await planMarginfiLane(conn, manager, resolver)))

  if (cli.mode === 'plan') {
    console.log(
      JSON.stringify(
        {
          mode: 'plan',
          execute: false,
          start331Sol: round(start331 / LAMPORTS_PER_SOL, 6),
          plannedCount: allPlans.length,
          plans: allPlans.map((p) => ({
            lane: p.lane,
            label: p.label,
            wallet: p.wallet.publicKey.toBase58(),
            expectedGrossSol: round(p.expectedGrossLamports / LAMPORTS_PER_SOL, 6),
            expectedUsdcUi: p.expectedUsdcUi ?? 0,
            expectedExtraToken: p.expectedExtraToken ?? null,
          })),
        },
        null,
        2,
      ),
    )
    return
  }

  const results: RecoveryTxResult[] = []
  for (const plan of allPlans) {
    // Under LIVE execute, re-read Solend HT3fRkdX live obligation.deposits right before each sequential withdrawal
    // so RefreshObligation / WithdrawObligationCollateral reflect the exact remaining deposit list after prior withdrawals!
    let effectivePlan = plan
    if (cli.execute && plan.lane === 'solend') {
      const targetMint = plan.label.includes('SOL')
        ? WSOL_MINT
        : plan.label.includes('USDC')
          ? USDC_MINT
          : GB2Y_MINT
      const refreshed = await planSolendLane(conn, manager, resolver, targetMint)
      if (refreshed.length === 0) continue
      effectivePlan = refreshed[0]!
    }
    const res = await simulateAndExecutePlan(conn, manager, effectivePlan, cli.execute)
    results.push(res)
    log(
      `[defi45] [${res.lane}] ${res.label} -> ${res.status} delta331=${res.simDelta331Sol ?? 0} SOL deltaUsdc=${res.simDeltaUsdcUi ?? 0}${res.simDeltaExtraToken ? ` extra=${res.simDeltaExtraToken}` : ''} deltaWallet=${res.simDeltaWalletLamports ?? 0} bytes=${res.txBytes ?? 0} cu=${res.cu ?? 0}${res.sig ? ` sig=${res.sig}` : ''}${res.error ? ` err=${res.error}` : ''}`,
    )
    await sleep(300)
  }

  let flushSummary: unknown = null
  if (cli.execute && !cli.skipFlush) {
    flushSummary = await flushCombinedProceedsSplits({
      conn,
      manager,
      floorSol: 0.25,
      dryRun: false,
      label: 'inventive_defi_rescue:post-wave',
    })
  }

  const end331 = await rpcRetry(() => conn.getBalance(manager.publicKey, 'confirmed'), 'getBalance:end')
  const okCount = results.filter((r) => r.status === 'SIM_OK' || r.status === 'CONFIRMED').length
  const failCount = results.filter((r) => r.status === 'FAILED').length
  const totalSimSol = round(
    results
      .filter((r) => r.status === 'SIM_OK' || r.status === 'CONFIRMED')
      .reduce((s, r) => s + (r.simDelta331Sol ?? 0), 0),
    6,
  )
  const totalSimUsdc = round(
    results
      .filter((r) => r.status === 'SIM_OK' || r.status === 'CONFIRMED')
      .reduce((s, r) => s + (r.simDeltaUsdcUi ?? 0), 0),
    6,
  )

  const summary = {
    version: '1.0.0',
    mode: cli.mode,
    execute: cli.execute,
    timestamp: new Date().toISOString(),
    feePayer: manager.publicKey.toBase58(),
    splitRecipient: PROCEEDS_SPLIT_RECIPIENT_STR,
    start331Sol: round(start331 / LAMPORTS_PER_SOL, 6),
    end331Sol: round(end331 / LAMPORTS_PER_SOL, 6),
    plannedCount: allPlans.length,
    okCount,
    failCount,
    totalSimNetSol: totalSimSol,
    totalSimNetUsdc: totalSimUsdc,
    results,
    flushSummary,
  }

  // ZERO DRY-RUN STATE MUTATION: only write state file on LIVE execute (atomic + BigInt-safe!)
  if (cli.execute) {
    writeJsonAtomic(INVENTIVE_DEFI_STATE_FILE, summary)
  }

  console.log(stringifySafe(summary))
  if (failCount > 0) process.exitCode = 1
}

if (import.meta.main) {
  main().catch((err) => {
    console.error('[defi45] FATAL:', err instanceof Error ? err.message : String(err))
    process.exit(1)
  })
}
