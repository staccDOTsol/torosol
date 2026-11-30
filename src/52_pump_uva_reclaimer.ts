#!/usr/bin/env bun
/**
 * 52_pump_uva_reclaimer.ts — Pump.fun & PumpSwap Volume Accumulator + Creator Vault Reclaimer (#649 / #674)
 *
 * Reclaims ~+0.075 SOL (~$5.37) across 54 live PDAs on 42 clean, System-owned 0-byte local wallets
 * discovered by auditing all 1,313 historical owned wallets across Pump.fun & PumpSwap:
 *   - 37 Pump.fun `user_volume_accumulator` PDAs (`6EF8rrec...`): +0.054791 SOL
 *     via `close_user_volume_accumulator` + atomic `SystemProgram.transfer(w -> 331n)`.
 *   - 11 PumpSwap `user_volume_accumulator` PDAs (`pAMMBay...`): +0.017797 SOL
 *     via `close_user_volume_accumulator` + atomic `SystemProgram.transfer(w -> 331n)`.
 *   - 6 Pump.fun `creator-vault` PDAs above the 650,240-lamport rent floor: +0.002765 SOL
 *     via `collect_creator_fee` (+ atomic zero-net 890,880-lamport rent bridge when wallet+uvA+excess < 890,880)
 *     + atomic `SystemProgram.transfer(w -> 331n)`.
 *
 * Uses Solana Transaction `v1` (`0x81`, <= 3,950 B, zero ALT) with local Ed25519 signature verification
 * packing up to 5 clean wallets per tx (~9 Solana v1 txs total, 0 ATA rent, strictly `deltaWallet === 0`).
 *
 * HARD FAIL-CLOSED GUARDRAILS:
 *   1. Default is strictly DRY_RUN=1. LIVE broadcast requires BOTH `DRY_RUN=0` AND `--execute`
 *      (and NO `--dry-run` / `--plan`). `--dry-run`, `--plan`, or `DRY_RUN=1` ALWAYS overrides `--execute`.
 *   2. ZERO DRY-RUN STATE MUTATION: Never writes `state/pump_uva_reclaimer_state.json`,
 *      `state/proceeds_split_*.json`, or any lockfile under DRY_RUN=1 / --plan.
 *   3. STRICT OPSEC:
 *      - Loads vault keypairs strictly IN-MEMORY; NEVER prints, logs, or persists secrets or local paths.
 *      - Hard-blocks all 10 nonce-hijacked wallets AND all 5 Token-2022 mint wallets (`FORBIDDEN_WALLET_PREFIXES`).
 *      - Live-verifies EVERY non-331n target wallet is `owner === SystemProgram && data.length === 0`
 *        and checks every UVA's WSOL cashback ATA is empty before closing.
 *      - Always uses `feePayer = 331n`, verified on `v1` wire header + local Ed25519 check.
 *      - Simulates EVERY tx with `sigVerify: true, replaceRecentBlockhash: false` inside a tight
 *        `preBefore === preAfter` bracket (hard-aborts `CONCURRENT_BALANCE_MOVED` on final attempt).
 *      - Strict `val.accounts` length & non-null checks, `deltaSigners === 0`, every closed UVA PDA
 *        at `0` lamports, every collected CreatorVault at `650,240` lamports, `post331 >= 0.25 SOL`,
 *        `confirmByPolling(..., lastValidBlockHeight, 90_000, Buffer.from(rawBytes))` + `conf.err === null`
 *        gate, exact bracket-verified `BigInt(simDelta331)` credited to `lib_proceeds_split.ts` v2
 *        (`>= $1.10` Swig floor), and `BigInt`-safe atomic `writeJsonAtomic`.
 *
 * Usage:
 *   DRY_RUN=1 bun run src/52_pump_uva_reclaimer.ts --plan
 *   DRY_RUN=1 bun run src/52_pump_uva_reclaimer.ts
 *   DRY_RUN=0 bun run src/52_pump_uva_reclaimer.ts --execute
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from '@solana/web3.js'
import { getAssociatedTokenAddressSync } from '@solana/spl-token'
import { loadManagerKeypair, RPC_URL, STATE_DIR, TOKEN_PROGRAM } from './config'
import {
  accruePendingProceedsSplit,
  flushCombinedProceedsSplits,
  PROCEEDS_SPLIT_RECIPIENT_STR,
} from './lib_proceeds_split'
import {
  buildV1Transaction,
  inspectV1TransactionWire,
  V1_MAX_TX_BYTES,
  verifyV1Signature,
} from './lib_v1_atomic_claim'
import { confirmByPolling, createConnection, log, sleep } from './tx'

// ------------------------------------------------------------------- constants
export const PUMP_UVA_STATE_FILE = path.join(STATE_DIR, 'pump_uva_reclaimer_state.json')
export const MAX_V1_BYTES = 3_950
export const MIN_POST_331_LAMPORTS = 250_000_000n // Keep 331n >= 0.25 SOL strictly
export const DEFAULT_V1_PRIO_FEE_LAMPORTS = Number(process.env.PUMP_UVA_PRIO_FEE_LAMPORTS ?? '5000')
export const MAX_WALLETS_PER_BATCH = 5

const PUMP_PROGRAM = new PublicKey('6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P')
const PSWAP_PROGRAM = new PublicKey('pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA')
const WSOL_MINT = new PublicKey('So11111111111111111111111111111111111111112')
const SYSTEM_PROG_STR = SystemProgram.programId.toBase58()

const PUMP_UVA_DATA_LEN = 137
const PUMP_CREATOR_VAULT_RENT_FLOOR = 650_240
const ZERO_BYTE_ACCOUNT_RENT_EXEMPT = 890_880

const [PUMP_EVENT_AUTH] = PublicKey.findProgramAddressSync([Buffer.from('__event_authority')], PUMP_PROGRAM)
const [PSWAP_EVENT_AUTH] = PublicKey.findProgramAddressSync([Buffer.from('__event_authority')], PSWAP_PROGRAM)

function anchorDisc(name: string): Buffer {
  return crypto.createHash('sha256').update(`global:${name}`).digest().subarray(0, 8)
}

const DISC_CLOSE_UVA = anchorDisc('close_user_volume_accumulator')
const DISC_COLLECT_CREATOR_FEE = anchorDisc('collect_creator_fee')

const VAULT_FILENAMES = [
  'local_vault.json',
  'gmail_vault.json',
  'gdrive_vault.json',
  'gdrive_ft_vault.json',
  'blindspot_vault.json',
  'local_p2_vault.json',
  'gmail_p2_vault.json',
] as const

// Hard OPSEC blocklist: NEVER touch any of the 10 nonce-hijacked or 5 Token-2022 mint wallets
const FORBIDDEN_WALLET_PREFIXES = [
  '89VB5U',
  '99VXri',
  'PoNA1q',
  'mXU7y3',
  '7ihN8Q',
  'CMVfmx',
  '94Q2ra',
  'F9fER1',
  'F9Z3JW',
  'jbsdFg',
  '6pyrvv',
  '2ZS7w5',
  'HRtqsV',
  '13JjA8',
  'BfTKqc',
] as const

// 42 clean, System-owned 0-byte local wallets with verified live Pump.fun / PumpSwap UVAs or CreatorVault excess
const CLEAN_CANDIDATE_WALLETS: readonly string[] = [
  '331nEBz4i3XjyaUHVyHnpw9xBoW7D6P1qMPnUPd76Mth',
  'Dt6YNmMR9QzaZgpF7ehMTf7fvmR2G1M5c64vSGb1V9qH',
  'Czbmb7osZxLaX5vGHuXMS2mkdtZEXyTNKwsAUUpLGhkG',
  'HJRraDa75GDMx7CPy5PT93CHhLDhkpafm3wwHNtZtUXu',
  'GxrNu6KCirSboJcxsgMZBMhU3GsRSqh77gYRsKPWnn1L',
  'DDGbigvGH49guY7PaaSdaNd3FiF5fyMzywzkF35bjZz7',
  'WzMaL78srutrF6CsxEkWuhMaDF5HZA6jNRaEPengqpb',
  'EWMSUFaaeRN8Kn9K69JMZxW5UM4stsatQEpgwJeFHqMD',
  '12Nqk2jyA3XNe3rPxAaLFixytmohnMrBfCsdwrCfWNm2',
  '7M7UfkwP1tp5wBmMWMN8nXfN1VpfXHmcY8X3Dm8g2ixU',
  'EHSaV9AwZ2DofW7U2uNLmNxrgWevoATYaRXxSk3MpemE',
  'FK5odhCycBgJjTws8i4AAFannhmbhao6KYzN6BEf5dDE',
  '5PXxuZkvftsg5CAGjv5LL5tEtvBRskdx1AAjxw8hK2Qx',
  'ECp6S8uHQFixCQphpfXLEFV138N8CrwyLWM6T1B3pAAV',
  '7gBG7oqb2YCZXK26ab4gSnQZravmLyo37exFbrrD8YJZ',
  'APDwtv8mbpdcsgSjhaa97223egdbDs3ceEJ6CFhbwibe',
  '5HSxffiEuNCwcJyS4uGfG3NzbujehuQPDogXUgfMFWUc',
  '5BRJZy5QRQtZUNn5ikki5BxWEUtfTTtNZAH91g9hYdGi',
  '4QYjQMfKeLFAAgewHgmYwKxCaUPxjeQA8jrPCdkcWUFH',
  'EGa3ng1xcuB5X9tkK7czYczhD4PpAYAJF52Vo9F2Cn7',
  'D5TiyZRuNwPG22AS1kQC62aDwYMN3SWXyoRQfvEXmK3p',
  'HMdrFvvaY3JyFHdKmvuVFiLyaUqr1qkiNZjbSgRHyCwG',
  'GL32Uxob7KkecWaq1poSfZU6Rot8DT5V8DRb1pkmJQVR',
  '3gRyhg5xwUT1yD9VcyqmLx4FCUf7VhzJmm44imU8PEa6',
  'GADhxDU7VV6PojJUF3HEZ3gYWvVdCmMvtWUMAHvqFc5E',
  '5uqDFkWPRU4MNaXcqggsXbw617xZ9gD7kZ6qtBQjJrJy',
  '3XFi5DXQi6t1TiN9R6fcHBZibj2J3haNBCZLoHAZpCa4',
  '6oDKUHAh2ygxE6CJLGcBB59y1xWdwWFGkjgn2M9ebCmD',
  'C3vH5oTxnjUw6MNMb7D1Hb1Z6oL73aWMGpAhRqjKbu5t',
  'EMu1FTLrSYWHL3rHWR6YuHMzMj7QTc3CFgzprbC6Xwt7',
  'Pd26Mkm9jnGiyb7LZQ3abyxjusRK88Cm1qUF413SKrd',
  'EW2dDGZcSKKShSWfPx8GAeoTPq3G5ibGBVQzbXoRGRhP',
  '9oFjY8yDY33w4DijXk1Xx5Y1KCAXDhJdtP9f8PdF7Nt9',
  '4FMJ6PR86D8dgYRh3oHuP55Q1Rj96gVwdqm7rAA61N2K',
  'FyJZGR9WAzUTUJGtLXKxmbcqnY8CqnEKoUAvpvKmwfW',
  '5wyRsepEaokKpV3hrBqA4jisi29AZxp1W4B84theMna7',
  '7kNUpdM1tgd3LLd6Xvp8dw2UzCSD67fyKuLx9kSNij4s',
  'DCD4YkokBWgTfzLpekiRdfaBkGKeffrDkhStXs1T6dRt',
  'FDAUwdMqN2LQP3ebkuHN4S6crEE6uaJDSwoRSgWYVged',
  '82nDB3eVaLrznXj6vtSBiKgAbNeRrZTD51Nc57Q3X5zs',
  'HSwe2Y7i6CPuJGb27rBwUumt8HZ8sCpQvG4PBBiC5f4y',
  'CnkHq3wRSsegjpJJvvRWb1uiCJvPMAYW6b7P1Yq8FpCT',
] as const

// ------------------------------------------------------------------- Base58 + CLI (fail-closed)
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

export interface CliConfig {
  mode: 'plan' | 'dry-run' | 'execute'
  execute: boolean
  explicitExecute: boolean
  explicitDryRun: boolean
  envDryRun: string | undefined
  skipFlush: boolean
}

export function parseCliArgs(
  argv: string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
): CliConfig {
  const hasFlag = (f: string) => argv.includes(f)
  const isPlan = hasFlag('--plan')
  const explicitExecute = hasFlag('--execute')
  const explicitDryRun = hasFlag('--dry-run')
  const envDryRun = env.DRY_RUN
  const envAllowsLive = envDryRun === '0' || envDryRun?.toLowerCase() === 'false'
  const execute = !isPlan && !explicitDryRun && explicitExecute && envAllowsLive
  const mode: 'plan' | 'dry-run' | 'execute' = isPlan ? 'plan' : execute ? 'execute' : 'dry-run'

  return {
    mode,
    execute,
    explicitExecute,
    explicitDryRun,
    envDryRun,
    skipFlush: hasFlag('--skip-flush'),
  }
}

// ------------------------------------------------------------------- Zero-Leak Vault Resolver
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

  resolve(pub: string, manager: Keypair): Keypair | null {
    if (pub === manager.publicKey.toBase58()) return manager
    const cached = this.cache.get(pub)
    if (cached) return cached
    if (this.missing.has(pub)) return null

    const recs = this.ensureIndex().get(pub) ?? []
    for (const rec of recs) {
      if (typeof rec.secret_b64 === 'string') {
        try {
          const raw = Buffer.from(rec.secret_b64, 'base64')
          const kp =
            raw.length === 64 ? Keypair.fromSecretKey(raw) : raw.length === 32 ? Keypair.fromSeed(raw) : null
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
          if (Array.isArray(parsed) && parsed.length === 64 && typeof parsed[0] === 'number') {
            const kp = Keypair.fromSecretKey(Uint8Array.from(parsed))
            if (kp.publicKey.toBase58() === pub) {
              this.cache.set(pub, kp)
              return kp
            }
          }
        } catch {
          /* fall through to multi-key / text extractors */
        }
        for (const m of txt.matchAll(/\[\s*((?:\d{1,3}\s*,\s*){63}\d{1,3})\s*,?\s*\]/g)) {
          const nums = m[1]!.split(',').map((s) => Number(s.trim()))
          if (nums.length === 64 && nums.every((n) => n >= 0 && n <= 255)) {
            try {
              const kp = Keypair.fromSecretKey(Uint8Array.from(nums))
              this.cache.set(kp.publicKey.toBase58(), kp)
              if (kp.publicKey.toBase58() === pub) return kp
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
              this.cache.set(kp.publicKey.toBase58(), kp)
              if (kp.publicKey.toBase58() === pub) return kp
            } catch {
              /* continue */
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

// ------------------------------------------------------------------- RPC & persistence helpers
function round(n: number, d = 6): number {
  const f = 10 ** d
  return Math.round(n * f) / f
}

function writeJsonAtomic(fp: string, data: unknown): void {
  fs.mkdirSync(path.dirname(fp), { recursive: true })
  const tmp = `${fp}.tmp.${process.pid}.${Date.now()}`
  fs.writeFileSync(tmp, JSON.stringify(data, (_, v) => (typeof v === 'bigint' ? v.toString() : v), 2))
  fs.renameSync(tmp, fp)
}

async function rawRpc<T = unknown>(method: string, params: unknown[], retries = 6): Promise<T> {
  for (let i = 0; i < retries; i++) {
    try {
      const resp = await fetch(RPC_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      })
      if (resp.status === 429 || resp.status >= 500) {
        await sleep(800 * (i + 1))
        continue
      }
      const txt = await resp.text()
      if (!txt.startsWith('{')) {
        await sleep(800 * (i + 1))
        continue
      }
      const json = JSON.parse(txt) as { result?: T; error?: { code?: number; message?: string } }
      if (json.error) {
        const msg = String(json.error.message ?? '')
        if ((msg.includes('429') || json.error.code === -32429) && i < retries - 1) {
          await sleep(1000 * (i + 1))
          continue
        }
        throw new Error(`RPC ${method}: ${JSON.stringify(json.error)}`)
      }
      return json.result as T
    } catch (e) {
      if (i === retries - 1) throw e
      await sleep(700 * (i + 1))
    }
  }
  throw new Error(`RPC ${method} exhausted retries`)
}

async function getMultipleAccountsRetry(conn: Connection, pks: PublicKey[]) {
  const out: Array<Awaited<ReturnType<Connection['getAccountInfo']>>> = []
  for (let i = 0; i < pks.length; i += 100) {
    const chunk = pks.slice(i, i + 100)
    let got: Awaited<ReturnType<Connection['getMultipleAccountsInfo']>> | null = null
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        got = await conn.getMultipleAccountsInfo(chunk, 'confirmed')
        break
      } catch {
        if (attempt === 5) throw new Error('getMultipleAccountsInfo failed')
        await sleep(600 * (attempt + 1))
      }
    }
    out.push(...(got ?? chunk.map(() => null)))
  }
  return out
}

// ------------------------------------------------------------------- Instruction builders
function ixClosePumpUva(user: PublicKey, uva: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: PUMP_PROGRAM,
    keys: [
      { pubkey: user, isSigner: true, isWritable: true },
      { pubkey: uva, isSigner: false, isWritable: true },
      { pubkey: PUMP_EVENT_AUTH, isSigner: false, isWritable: false },
      { pubkey: PUMP_PROGRAM, isSigner: false, isWritable: false },
    ],
    data: DISC_CLOSE_UVA,
  })
}

function ixClosePswapUva(user: PublicKey, uva: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: PSWAP_PROGRAM,
    keys: [
      { pubkey: user, isSigner: true, isWritable: true },
      { pubkey: uva, isSigner: false, isWritable: true },
      { pubkey: PSWAP_EVENT_AUTH, isSigner: false, isWritable: false },
      { pubkey: PSWAP_PROGRAM, isSigner: false, isWritable: false },
    ],
    data: DISC_CLOSE_UVA,
  })
}

function ixCollectPumpCreatorFee(creator: PublicKey, creatorVault: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: PUMP_PROGRAM,
    keys: [
      { pubkey: creator, isSigner: false, isWritable: true },
      { pubkey: creatorVault, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: PUMP_EVENT_AUTH, isSigner: false, isWritable: false },
      { pubkey: PUMP_PROGRAM, isSigner: false, isWritable: false },
    ],
    data: DISC_COLLECT_CREATOR_FEE,
  })
}

// ------------------------------------------------------------------- Planning & Execution Types
interface WalletAction {
  wallet: string
  kp: Keypair
  walletLamports: number
  pumpUva: { pk: PublicKey; lamports: number } | null
  pswapUva: { pk: PublicKey; lamports: number } | null
  pumpCv: { pk: PublicKey; lamports: number; excess: number } | null
  totalGrossLamports: number
}

interface PlannedV1Tx {
  label: string
  wallets: string[]
  pdaCount: number
  pumpUvaCount: number
  pswapUvaCount: number
  pumpCvCount: number
  signerKps: Keypair[]
  ixs: TransactionInstruction[]
  closedUvaPks: PublicKey[]
  collectedCvPks: PublicKey[]
  expectedGrossLamports: number
  cuLimit: number
}

interface ExecutedV1Receipt {
  label: string
  wallets: string[]
  pdaCount: number
  pumpUvaCount: number
  pswapUvaCount: number
  pumpCvCount: number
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
  uvasClosed: boolean
  cvsAtFloor: boolean
  sig: string | null
  error?: string
}

// ------------------------------------------------------------------- Planner
async function planPumpUvaReclaims(
  conn: Connection,
  manager: Keypair,
  resolver: ZeroLeakVaultResolver,
): Promise<PlannedV1Tx[]> {
  const payerStr = manager.publicKey.toBase58()
  const uniqueWallets = [...new Set(CLEAN_CANDIDATE_WALLETS)].filter((w) => {
    if (FORBIDDEN_WALLET_PREFIXES.some((p) => w.startsWith(p))) {
      log(`  [OPSEC SKIP] forbidden wallet prefix: ${w.slice(0, 8)}`)
      return false
    }
    return true
  })

  const walletPks = uniqueWallets.map((w) => new PublicKey(w))
  const pumpUvaPks = walletPks.map(
    (w) => PublicKey.findProgramAddressSync([Buffer.from('user_volume_accumulator'), w.toBuffer()], PUMP_PROGRAM)[0],
  )
  const pswapUvaPks = walletPks.map(
    (w) => PublicKey.findProgramAddressSync([Buffer.from('user_volume_accumulator'), w.toBuffer()], PSWAP_PROGRAM)[0],
  )
  const pumpCvPks = walletPks.map(
    (w) => PublicKey.findProgramAddressSync([Buffer.from('creator-vault'), w.toBuffer()], PUMP_PROGRAM)[0],
  )
  const pumpUvaWsolAtas = pumpUvaPks.map((p) => getAssociatedTokenAddressSync(WSOL_MINT, p, true, TOKEN_PROGRAM))
  const pswapUvaWsolAtas = pswapUvaPks.map((p) => getAssociatedTokenAddressSync(WSOL_MINT, p, true, TOKEN_PROGRAM))

  const [wAccs, pUvaAccs, psUvaAccs, pCvAccs, pUvaWsolAccs, psUvaWsolAccs] = [
    await getMultipleAccountsRetry(conn, walletPks),
    await getMultipleAccountsRetry(conn, pumpUvaPks),
    await getMultipleAccountsRetry(conn, pswapUvaPks),
    await getMultipleAccountsRetry(conn, pumpCvPks),
    await getMultipleAccountsRetry(conn, pumpUvaWsolAtas),
    await getMultipleAccountsRetry(conn, pswapUvaWsolAtas),
  ]

  const actions: WalletAction[] = []

  for (let i = 0; i < uniqueWallets.length; i++) {
    const wStr = uniqueWallets[i]!
    const wAcc = wAccs[i]
    const wLam = wAcc?.lamports ?? 0
    const wOwner = wAcc ? wAcc.owner.toBase58() : SYSTEM_PROG_STR
    const wDataLen = wAcc ? wAcc.data.length : 0

    // Hard OPSEC safety check: every target wallet MUST be a plain System-owned 0-byte EOA
    if (wOwner !== SYSTEM_PROG_STR || wDataLen !== 0) {
      log(`  [OPSEC SKIP] non-plain wallet ${wStr.slice(0, 8)} owner=${wOwner.slice(0, 8)} len=${wDataLen}`)
      continue
    }

    let pumpUva: WalletAction['pumpUva'] = null
    const pAcc = pUvaAccs[i]
    if (pAcc && pAcc.owner.equals(PUMP_PROGRAM) && pAcc.data.length === PUMP_UVA_DATA_LEN && pAcc.lamports > 0) {
      const wsolAcc = pUvaWsolAccs[i]
      const wsolBal = wsolAcc && wsolAcc.data.length >= 72 ? wsolAcc.data.readBigUInt64LE(64) : 0n
      if (wsolBal > 0n) {
        log(`  [SKIP] pump UVA ${wStr.slice(0, 8)} has non-zero WSOL cashback (${wsolBal}); skipping close`)
      } else {
        pumpUva = { pk: pumpUvaPks[i]!, lamports: pAcc.lamports }
      }
    }

    let pswapUva: WalletAction['pswapUva'] = null
    const psAcc = psUvaAccs[i]
    if (psAcc && psAcc.owner.equals(PSWAP_PROGRAM) && psAcc.data.length === PUMP_UVA_DATA_LEN && psAcc.lamports > 0) {
      const wsolAcc = psUvaWsolAccs[i]
      const wsolBal = wsolAcc && wsolAcc.data.length >= 72 ? wsolAcc.data.readBigUInt64LE(64) : 0n
      if (wsolBal > 0n) {
        log(`  [SKIP] pswap UVA ${wStr.slice(0, 8)} has non-zero WSOL cashback (${wsolBal}); skipping close`)
      } else {
        pswapUva = { pk: pswapUvaPks[i]!, lamports: psAcc.lamports }
      }
    }

    let pumpCv: WalletAction['pumpCv'] = null
    const cvAcc = pCvAccs[i]
    if (
      cvAcc &&
      cvAcc.owner.equals(SystemProgram.programId) &&
      cvAcc.data.length === 0 &&
      cvAcc.lamports > PUMP_CREATOR_VAULT_RENT_FLOOR
    ) {
      const excess = cvAcc.lamports - PUMP_CREATOR_VAULT_RENT_FLOOR
      if (excess >= 50_000) {
        pumpCv = { pk: pumpCvPks[i]!, lamports: cvAcc.lamports, excess }
      }
    }

    const totalGrossLamports = (pumpUva?.lamports ?? 0) + (pswapUva?.lamports ?? 0) + (pumpCv?.excess ?? 0)
    if (totalGrossLamports <= 0) continue

    const kp = resolver.resolve(wStr, manager)
    if (!kp) {
      log(`  [SKIP] no local keypair for ${wStr.slice(0, 8)}`)
      continue
    }

    actions.push({
      wallet: wStr,
      kp,
      walletLamports: wLam,
      pumpUva,
      pswapUva,
      pumpCv,
      totalGrossLamports,
    })
  }

  // Sort deterministic: manager (331n) first, then highest gross descending
  actions.sort((a, b) => {
    if (a.wallet === payerStr) return -1
    if (b.wallet === payerStr) return 1
    return b.totalGrossLamports - a.totalGrossLamports
  })

  const plans: PlannedV1Tx[] = []
  let batchIdx = 0
  for (let i = 0; i < actions.length; i += MAX_WALLETS_PER_BATCH) {
    batchIdx++
    const slice = actions.slice(i, i + MAX_WALLETS_PER_BATCH)
    const ixs: TransactionInstruction[] = []
    const signerKps: Keypair[] = []
    const closedUvaPks: PublicKey[] = []
    const collectedCvPks: PublicKey[] = []
    let pumpUvaCount = 0
    let pswapUvaCount = 0
    let pumpCvCount = 0
    let expectedGrossLamports = 0

    for (const act of slice) {
      const isPayer = act.wallet === payerStr
      if (!isPayer) signerKps.push(act.kp)

      let runningLam = act.walletLamports
      let netInflowFromPdas = 0

      if (act.pumpUva) {
        ixs.push(ixClosePumpUva(act.kp.publicKey, act.pumpUva.pk))
        closedUvaPks.push(act.pumpUva.pk)
        runningLam += act.pumpUva.lamports
        netInflowFromPdas += act.pumpUva.lamports
        pumpUvaCount++
      }

      if (act.pswapUva) {
        ixs.push(ixClosePswapUva(act.kp.publicKey, act.pswapUva.pk))
        closedUvaPks.push(act.pswapUva.pk)
        runningLam += act.pswapUva.lamports
        netInflowFromPdas += act.pswapUva.lamports
        pswapUvaCount++
      }

      let tempTopup = 0
      if (act.pumpCv) {
        // Pump.fun collect_creator_fee requires creator.lamports + excess >= 890,880 rent exemption
        if (!isPayer && runningLam + act.pumpCv.excess < ZERO_BYTE_ACCOUNT_RENT_EXEMPT) {
          tempTopup = ZERO_BYTE_ACCOUNT_RENT_EXEMPT
          ixs.push(
            SystemProgram.transfer({
              fromPubkey: manager.publicKey,
              toPubkey: act.kp.publicKey,
              lamports: tempTopup,
            }),
          )
        }
        ixs.push(ixCollectPumpCreatorFee(act.kp.publicKey, act.pumpCv.pk))
        collectedCvPks.push(act.pumpCv.pk)
        netInflowFromPdas += act.pumpCv.excess
        pumpCvCount++
      }

      if (!isPayer && netInflowFromPdas + tempTopup > 0) {
        // Atomic exact sweep back to 331n so wallet ends at EXACT pre-tx lamports (deltaWallet === 0)
        ixs.push(
          SystemProgram.transfer({
            fromPubkey: act.kp.publicKey,
            toPubkey: manager.publicKey,
            lamports: netInflowFromPdas + tempTopup,
          }),
        )
      }

      expectedGrossLamports += act.totalGrossLamports
    }

    const pdaCount = pumpUvaCount + pswapUvaCount + pumpCvCount
    const cuLimit = Math.min(400_000, Math.max(80_000, pdaCount * 22_000 + slice.length * 10_000))
    plans.push({
      label: `pump-uva:b${batchIdx}(${slice.length}w/${pdaCount}pda)`,
      wallets: slice.map((a) => a.wallet),
      pdaCount,
      pumpUvaCount,
      pswapUvaCount,
      pumpCvCount,
      signerKps,
      ixs,
      closedUvaPks,
      collectedCvPks,
      expectedGrossLamports,
      cuLimit,
    })
  }

  return plans
}

// ------------------------------------------------------------------- V1 Sim & Live Executor
async function simulateAndMaybeExecuteV1Tx(args: {
  conn: Connection
  manager: Keypair
  plan: PlannedV1Tx
  execute: boolean
}): Promise<ExecutedV1Receipt> {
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

  const inspectPks = [
    manager.publicKey,
    ...nonPayerSigners.map((k) => k.publicKey),
    ...plan.closedUvaPks,
    ...plan.collectedCvPks,
  ]
  const inspectAddrs = inspectPks.map((p) => p.toBase58())
  const bracketPks = inspectPks.slice(0, 1 + nonPayerSigners.length)
  const uvaStartIdx = 1 + nonPayerSigners.length
  const cvStartIdx = uvaStartIdx + plan.closedUvaPks.length

  let rawBytes!: Uint8Array
  let txBase64 = ''
  let lastValidBlockHeight = 0
  let simUnits = 0
  let simDelta331 = 0
  let uvasClosed = true
  let cvsAtFloor = true

  for (let attempt = 0; attempt < 5; attempt++) {
    const bhResp = await rawRpc<{ value: { blockhash: string; lastValidBlockHeight: number } }>(
      'getLatestBlockhash',
      [{ commitment: 'confirmed' }],
    )
    lastValidBlockHeight = bhResp.value.lastValidBlockHeight

    const compiled = buildV1Transaction({
      feePayer: manager.publicKey,
      recentBlockhash: bhResp.value.blockhash,
      instructions: plan.ixs,
      config: {
        priorityFeeLamports: DEFAULT_V1_PRIO_FEE_LAMPORTS,
        computeUnitLimit: plan.cuLimit,
        loadedAccountsDataSizeLimit: 67_108_864,
      },
      signers: uniqueSigners,
    })

    const wire = inspectV1TransactionWire(compiled.serializedTx)
    if (wire.version !== 1 || wire.feePayer !== payerStr) {
      throw new Error(`OPSEC VIOLATION [${plan.label}]: invalid v1 wire header or feePayer`)
    }
    if (compiled.txBytesLength > MAX_V1_BYTES || compiled.txBytesLength > V1_MAX_TX_BYTES) {
      throw new Error(`WIRE OVERFLOW [${plan.label}]: ${compiled.txBytesLength} B > ${MAX_V1_BYTES} B`)
    }
    for (let i = 0; i < compiled.signerPubkeys.length; i++) {
      if (
        !verifyV1Signature(
          compiled.messageBytes,
          compiled.signatures[i]!,
          new PublicKey(compiled.signerPubkeys[i]!),
        )
      ) {
        throw new Error(`LOCAL ED25519 VERIFY FAILED [${plan.label}] signer[${i}]`)
      }
    }

    rawBytes = compiled.serializedTx
    txBase64 = Buffer.from(rawBytes).toString('base64')

    const preBefore = await getMultipleAccountsRetry(conn, bracketPks)
    const preLams = preBefore.map((a) => a?.lamports ?? 0)

    const simResp = await rawRpc<{
      value: {
        err: unknown
        unitsConsumed?: number
        logs?: string[]
        accounts?: Array<{ lamports: number } | null>
      }
    }>('simulateTransaction', [
      txBase64,
      {
        encoding: 'base64',
        sigVerify: true,
        replaceRecentBlockhash: false,
        commitment: 'confirmed',
        accounts: { encoding: 'base64', addresses: inspectAddrs },
      },
    ])

    const preAfter = await getMultipleAccountsRetry(conn, bracketPks)
    const concurrentMoved = preAfter.some((a, i) => (a?.lamports ?? 0) !== preLams[i])

    const val = simResp.value
    simUnits = val.unitsConsumed ?? 0
    if (val.err !== null) {
      const errStr = JSON.stringify(val.err)
      log(`  [SIM FAIL] ${plan.label}: ${errStr} | logs=${(val.logs ?? []).slice(-6).join(' | ')}`)
      return {
        label: plan.label,
        wallets: plan.wallets,
        pdaCount: plan.pdaCount,
        pumpUvaCount: plan.pumpUvaCount,
        pswapUvaCount: plan.pswapUvaCount,
        pumpCvCount: plan.pumpCvCount,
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
        uvasClosed: false,
        cvsAtFloor: false,
        sig: null,
        error: errStr,
      }
    }

    if (concurrentMoved) {
      if (attempt < 4) {
        log(`  [bracket retry] concurrent balance move during ${plan.label}; retrying...`)
        await sleep(500)
        continue
      }
      throw new Error(`CONCURRENT_BALANCE_MOVED on ${plan.label}`)
    }

    if (!Array.isArray(val.accounts) || val.accounts.length !== inspectAddrs.length || !val.accounts[0]) {
      throw new Error(`SIM_POST_ACCOUNTS_MISSING on ${plan.label}`)
    }

    const postFpLam = val.accounts[0].lamports
    simDelta331 = postFpLam - preLams[0]!
    if (BigInt(postFpLam) < MIN_POST_331_LAMPORTS) {
      throw new Error(`FLOOR_BREACH on ${plan.label}: post331=${postFpLam / LAMPORTS_PER_SOL}`)
    }

    for (let i = 1; i < 1 + nonPayerSigners.length; i++) {
      const postW = val.accounts[i] ? val.accounts[i]!.lamports : 0
      const dW = postW - preLams[i]!
      if (dW !== 0) {
        throw new Error(
          `OPSEC INVARIANT FAILED on ${plan.label}: signer ${inspectAddrs[i]!.slice(0, 8)} delta=${dW} (expected 0)`,
        )
      }
    }

    uvasClosed = true
    for (let i = uvaStartIdx; i < cvStartIdx; i++) {
      if (val.accounts[i] && val.accounts[i]!.lamports > 0) uvasClosed = false
    }
    if (plan.closedUvaPks.length > 0 && !uvasClosed) {
      throw new Error(`UVA_NOT_CLOSED on ${plan.label}`)
    }

    cvsAtFloor = true
    for (let i = cvStartIdx; i < inspectAddrs.length; i++) {
      const postCv = val.accounts[i] ? val.accounts[i]!.lamports : 0
      if (postCv !== PUMP_CREATOR_VAULT_RENT_FLOOR) cvsAtFloor = false
    }
    if (plan.collectedCvPks.length > 0 && !cvsAtFloor) {
      throw new Error(`CREATOR_VAULT_NOT_AT_FLOOR on ${plan.label}`)
    }

    if (simDelta331 <= 0) {
      throw new Error(`PROFIT GATE FAILED on ${plan.label}: simDelta331=${simDelta331} <= 0`)
    }
    break
  }

  log(
    `  [SIM OK] ${plan.label}: v1 bytes=${rawBytes.length} cu=${simUnits} sigVerify=true ` +
      `delta331=+${round(simDelta331 / LAMPORTS_PER_SOL, 6)} SOL deltaSigners=0 uvasClosed=${uvasClosed} cvsAtFloor=${cvsAtFloor}`,
  )

  if (!execute) {
    return {
      label: plan.label,
      wallets: plan.wallets,
      pdaCount: plan.pdaCount,
      pumpUvaCount: plan.pumpUvaCount,
      pswapUvaCount: plan.pswapUvaCount,
      pumpCvCount: plan.pumpCvCount,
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
      uvasClosed,
      cvsAtFloor,
      sig: null,
    }
  }

  const sig = await rawRpc<string>('sendTransaction', [
    txBase64,
    { encoding: 'base64', skipPreflight: true, maxRetries: 3 },
  ])
  log(`  [LIVE SENT] ${plan.label}: ${sig}`)
  const conf = await confirmByPolling(conn, sig, lastValidBlockHeight, 90_000, Buffer.from(rawBytes))
  if (conf.err) {
    const errStr = typeof conf.err === 'string' ? conf.err : JSON.stringify(conf.err)
    log(`  [LIVE FAILED] ${plan.label}: ${sig} err=${errStr}`)
    return {
      label: plan.label,
      wallets: plan.wallets,
      pdaCount: plan.pdaCount,
      pumpUvaCount: plan.pumpUvaCount,
      pswapUvaCount: plan.pswapUvaCount,
      pumpCvCount: plan.pumpCvCount,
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
      uvasClosed: false,
      cvsAtFloor: false,
      sig,
      error: errStr,
    }
  }

  log(`  [LIVE CONFIRMED] ${plan.label}: ${sig} (+${round(simDelta331 / LAMPORTS_PER_SOL, 6)} SOL -> 331n!)`)

  accruePendingProceedsSplit({
    source: 'pump_uva_reclaimer',
    grossLamports: BigInt(simDelta331),
    label: `${plan.label}:${sig.slice(0, 10)}`,
    dryRun: false,
  })

  return {
    label: plan.label,
    wallets: plan.wallets,
    pdaCount: plan.pdaCount,
    pumpUvaCount: plan.pumpUvaCount,
    pswapUvaCount: plan.pswapUvaCount,
    pumpCvCount: plan.pumpCvCount,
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
    uvasClosed,
    cvsAtFloor,
    sig,
  }
}

// ------------------------------------------------------------------- Main
async function main() {
  const cli = parseCliArgs()
  const manager = loadManagerKeypair()
  const conn = createConnection()
  const resolver = new ZeroLeakVaultResolver()

  const start331Lam = await conn.getBalance(manager.publicKey, 'confirmed')
  log(
    `[52_pump_uva_reclaimer] mode=${cli.mode} execute=${cli.execute} payer=${manager.publicKey.toBase58().slice(0, 8)} ` +
      `bal=${round(start331Lam / LAMPORTS_PER_SOL, 6)} SOL splitTo=${PROCEEDS_SPLIT_RECIPIENT_STR.slice(0, 8)}`,
  )

  if (BigInt(start331Lam) < MIN_POST_331_LAMPORTS) {
    throw new Error(`Insufficient 331n reserve: ${start331Lam / LAMPORTS_PER_SOL} SOL < 0.25 SOL`)
  }

  const plans = await planPumpUvaReclaims(conn, manager, resolver)
  const totalPdas = plans.reduce((s, p) => s + p.pdaCount, 0)
  const totalPumpUvas = plans.reduce((s, p) => s + p.pumpUvaCount, 0)
  const totalPswapUvas = plans.reduce((s, p) => s + p.pswapUvaCount, 0)
  const totalPumpCvs = plans.reduce((s, p) => s + p.pumpCvCount, 0)
  const totalExpectedGrossLam = plans.reduce((s, p) => s + p.expectedGrossLamports, 0)

  log(
    `[PLAN] txs=${plans.length} pdas=${totalPdas} (pumpUva=${totalPumpUvas} pswapUva=${totalPswapUvas} pumpCv=${totalPumpCvs}) ` +
      `expectedGross=+${round(totalExpectedGrossLam / LAMPORTS_PER_SOL, 6)} SOL`,
  )

  if (cli.mode === 'plan' || plans.length === 0) {
    for (const p of plans) {
      log(
        `  plan ${p.label}: expectedGross=+${round(p.expectedGrossLamports / LAMPORTS_PER_SOL, 6)} SOL ` +
          `(pumpUva=${p.pumpUvaCount} pswapUva=${p.pswapUvaCount} pumpCv=${p.pumpCvCount})`,
      )
    }
    return
  }

  const receipts: ExecutedV1Receipt[] = []
  for (const plan of plans) {
    const rec = await simulateAndMaybeExecuteV1Tx({ conn, manager, plan, execute: cli.execute })
    receipts.push(rec)
    if (cli.execute) await sleep(350)
  }

  const okReceipts = receipts.filter((r) => r.status === 'SIM_OK' || r.status === 'CONFIRMED')
  const failReceipts = receipts.filter((r) => r.status === 'FAILED')
  const totalNetLam = okReceipts.reduce((s, r) => s + r.simDelta331Lamports, 0)
  const totalPdasOk = okReceipts.reduce((s, r) => s + r.pdaCount, 0)

  let flushResult: unknown = null
  if (cli.execute && !cli.skipFlush && totalNetLam > 0) {
    flushResult = await flushCombinedProceedsSplits({
      conn,
      manager,
      dryRun: false,
      minSendUsd: 1.1,
      label: 'pump_uva_reclaimer',
    })
    log(`[SPLIT FLUSH] ${JSON.stringify(flushResult, (_, v) => (typeof v === 'bigint' ? v.toString() : v))}`)
  }

  const end331Lam = await conn.getBalance(manager.publicKey, 'confirmed')
  const summary = {
    updatedAt: new Date().toISOString(),
    mode: cli.mode,
    execute: cli.execute,
    payer: manager.publicKey.toBase58(),
    start331Sol: round(start331Lam / LAMPORTS_PER_SOL, 6),
    end331Sol: round(end331Lam / LAMPORTS_PER_SOL, 6),
    plannedTxs: plans.length,
    succeededTxs: okReceipts.length,
    failedTxs: failReceipts.length,
    reclaimedPdas: totalPdasOk,
    pumpUvas: totalPumpUvas,
    pswapUvas: totalPswapUvas,
    pumpCvs: totalPumpCvs,
    totalSimDelta331Lamports: totalNetLam,
    totalSimDelta331Sol: round(totalNetLam / LAMPORTS_PER_SOL, 6),
    splitFlush: flushResult,
    receipts,
  }

  log(
    `[SUMMARY] mode=${cli.mode} ok=${okReceipts.length}/${plans.length} fail=${failReceipts.length} ` +
      `pdas=${totalPdasOk} net331=+${summary.totalSimDelta331Sol} SOL ` +
      `331n=${summary.start331Sol} -> ${summary.end331Sol} SOL`,
  )

  // ZERO DRY-RUN STATE MUTATION: only persist receipt state after a LIVE run
  if (cli.execute) {
    writeJsonAtomic(PUMP_UVA_STATE_FILE, summary)
    log(`[STATE SAVED] ${path.basename(PUMP_UVA_STATE_FILE)}`)
  }
}

if (import.meta.main) {
  main().catch((e) => {
    console.error('[52_pump_uva_reclaimer] FATAL:', e)
    process.exit(1)
  })
}
