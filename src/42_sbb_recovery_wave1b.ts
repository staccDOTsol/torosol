#!/usr/bin/env bun
/**
 * 42_sbb_recovery_wave1b.ts — Wave 1B Live Solana Recovery Sweeper (Hijack/T22 Bypasses + Clean Active Claims)
 *
 * Sweeps ALL verified, OPSEC-safe, still-live Wave 1B recoveries directly into 331n (feePayer) with
 * STRICT `deltaWallet === 0` on EVERY non-331n signer (including nonce-hijacked & Token-2022 mint wallets!):
 *
 *   - Lane B1 (`mpl-auction`):  Metaplex Auction `cancel_bid` via ephemeral `createAccountWithSeed` WSOL account
 *                               -> `CloseAccount(dest=331n)`. Bypasses 4 nonce-hijacked + 1 T22 mint wallets
 *                               (`mXU7y3`, `BfTKqc`, `94Q2ra`, `F9fER1`, `F9Z3JW`) with ZERO SOL touching wallet!
 *   - Lane B2 (`strata`):       Strata Token Bonding (`TBondmk…`) `transfer_reserves_native_v0` (burns Strata wSOL
 *                               straight into native SOL -> `331n`) + `transfer_reserves_v0` (dead BQpG burned &
 *                               closed) + `close_token_bonding_v0(refund=331n)` across hijacked `PoNA1q` & `99VXri`.
 *   - Lane B3 (`ah-bypass`):    Auction House `update_auction_house(sfbp=0)` + `sell` + `public_buy` + `execute_sale`
 *                               (1 micro-USDC self-trade, immediately returned!) + `withdraw_from_fee` on houses we
 *                               control (`DuKSLv`, `61aKTJ`, `4kWCif`) for hijacked `89VB5Umv` & T22 `6pyrvv`!
 *                               ZERO SOL touches `89VB5Umv` or `6pyrvv`, ZERO stranded ATA/fee rent!
 *   - Lane B4 (`dlmm`):         Meteora DLMM `remove_liquidity_by_range2(100%)` + `claim_fee2` + `close_position2`
 *                               (`rent_receiver=331n`) on `GnTdsyRz` (`45o331eK` keeping USDC+MANIFEST, `94EasWrq`
 *                               keeping USDC & burning/closing dead `GUxKzvR7` ephemeral token account).
 *   - Lane B5 (`raydium-lock`): Raydium LockrW (`LockrWmn…`) `collect_clmm_fees_and_rewards` on `2r5TXx47`
 *                               (`HZa1VBEy` + `7SLexfz5` on `EL5HLNXk`), unwrapping WSOL straight to `331n`.
 *   - Lane B6 (`serum`):        Serum v3 `CancelOrderV2` + `ConsumeEvents(3)` (Serum `[u64; 4]` LE-sorted event
 *                               queue owners!) + `SettleFunds` + burn/close dead `SF3oTvfW` + `CloseOpenOrders`
 *                               (`dest=331n`) on `4Nob9Ch4` (`DW9kzAmY` on `8afKwzHR`, recovering SOL rent + USDT).
 *   - Lane B7 (`orca`):         Orca Whirlpool `decrease_liquidity_v2(100%)` + `collect_fees_v2` +
 *                               `close_position_with_token_extensions(receiver=331n)` + burn/close dead `ENS6gbdv`
 *                               on `2jNjkERK` (`E5qbHACC` on `ABLZh4bM`, recovering SOL rent + USDC).
 *   - Split (`Fy61NW`):         Accrues 1% of every confirmed recovery into `state/proceeds_split_sbb_recovery.json`
 *                               via `lib_proceeds_split.ts` v2 and executes ONE combined >= $1.10 Swig-safe flush
 *                               via `flushCombinedProceedsSplits` at wave completion.
 *
 * HARD FAIL-CLOSED GUARDRAILS:
 *   1. Default is strictly DRY_RUN=1. LIVE broadcast requires BOTH `DRY_RUN=0` AND `--execute`
 *      (and NO `--dry-run` / `--plan`). `--dry-run` or `DRY_RUN=1` ALWAYS overrides `--execute`.
 *   2. ZERO DRY-RUN STATE MUTATION: Never writes `state/sbb_recovery_wave1b_state.json`,
 *      `state/proceeds_split_sbb_recovery.json`, or any lockfile under DRY_RUN=1 / --plan.
 *   3. STRICT OPSEC:
 *      - Loads vault keypairs strictly IN-MEMORY; NEVER prints, logs, or persists any secret bytes or local paths.
 *      - Always uses `feePayer = 331n` (~/hooked.json).
 *      - Asserts `simDeltaWallet === 0` (`postWalletLamports === preWalletLamports`) on EVERY non-331n signer!
 *      - Asserts `simDelta331 > 0` (strictly profitable net of tx fee + any rent!) on EVERY recovery tx!
 *      - Simulates EVERY tx with `sigVerify: true, replaceRecentBlockhash: false` inside a tight
 *        `preBefore === preAfter` balance bracket BEFORE broadcast.
 *      - NEVER touches any active `toroSOL` pool/position or `Holosol` stake.
 *
 * Usage:
 *   DRY_RUN=1 bun run src/42_sbb_recovery_wave1b.ts --plan
 *   DRY_RUN=1 bun run src/42_sbb_recovery_wave1b.ts
 *   DRY_RUN=0 bun run src/42_sbb_recovery_wave1b.ts --execute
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
  SYSVAR_RENT_PUBKEY,
  Transaction,
  TransactionInstruction,
} from '@solana/web3.js'
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createBurnInstruction,
  createCloseAccountInstruction,
  createInitializeAccount3Instruction,
  createTransferInstruction,
} from '@solana/spl-token'
import {
  ATA_PROGRAM,
  loadManagerKeypair,
  RPC_URL,
  STATE_DIR,
  TOKEN_2022_PROGRAM,
  TOKEN_PROGRAM,
  WSOL_MINT,
} from './config'
import {
  accruePendingProceedsSplit,
  flushCombinedProceedsSplits,
  PROCEEDS_SPLIT_RECIPIENT_STR,
} from './lib_proceeds_split'
import { confirmByPolling, createConnection, log, sleep } from './tx'
import { deriveAta } from './whirlpool'

// ------------------------------------------------------------------- constants & program IDs
export const SBB_WAVE1B_STATE_FILE = path.join(STATE_DIR, 'sbb_recovery_wave1b_state.json')

const MPL_AUCTION_PROGRAM = new PublicKey('auctxRXPeJoc4817jDhf4HbjnhEcr1cCXenosMhK5R8')
const MPL_METAPLEX_PROGRAM = new PublicKey('p1exdMJcjVao65QdewkaZRUnU6VPSXhus9n2GzWfh98')
const MPL_TOKEN_METADATA_PROGRAM = new PublicKey('metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s')
const STRATA_BONDING_PROGRAM = new PublicKey('TBondmkCYxaPCKG4CHYfVTcwQ8on31xnJrPzk8F8WsS')
const STRATA_WSOL_MINT = new PublicKey('wSo1i13zTR3wrdwvf5AMkQ8Xwa5X2X3XyUzqs5bvkBy')
const AUCTION_HOUSE_PROGRAM = new PublicKey('hausS13jsjafwWwGqZTUQRmWyvyxn9EQpqMwV1PBBmk')
const METEORA_DLMM_PROGRAM = new PublicKey('LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo')
const RAYDIUM_LOCKR_PROGRAM = new PublicKey('LockrWmn6K5twhz3y9w1dQERbmgSaRkfnTeTKbpofwE')
const RAYDIUM_CLMM_PROGRAM = new PublicKey('CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK')
const SERUM_V3_PROGRAM = new PublicKey('9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin')
const ORCA_WHIRLPOOL_PROGRAM = new PublicKey('whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc')
const MEMO_PROGRAM = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr')
const USDC_MINT = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')

const PROTECTED_TORO_FLAGSHIP = new Set<string>([
  '3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up',
  '88MWfACMczt7nw7EVgWZbbamprqEkq8YQz6N9PJzPCpB',
  '3X1zrKG6mkWPrbKNuBckNEwUKeQkEB3FEcbSAUdzzAfp',
  '559rsvoXeT68u3F43vK22w2uD93iJ9zT8pL6bJ9z9Y9u',
])

const VAULT_FILENAMES = [
  'local_vault.json',
  'gmail_vault.json',
  'gdrive_vault.json',
  'gdrive_ft_vault.json',
  'blindspot_vault.json',
  'local_p2_vault.json',
  'gmail_p2_vault.json',
] as const

const DEFAULT_LANES = ['mpl-auction', 'strata', 'ah-bypass', 'dlmm', 'raydium-lock', 'serum', 'orca'] as const
type LaneName = (typeof DEFAULT_LANES)[number]

// Verified zero-liquidity dead tokens safe to burn+close inside ephemeral accounts so zero ATA rent is stranded
const DEAD_BURN_MINTS = new Set<string>([
  'GUxKzvR7QmvA5M5j2LufNynVMa6hxjWkERDM7Vnpvvii',
  'ENS6gbdvhmCGPscuCu47Jjk2KkPP2iUNJfkqKDV2UY3w',
  'SF3oTvfWzEP3DTwGSvUXRrGTvr75pdZNnBLAH9bzMuX',
  'BQpGv6LVWG1JRm1NdjerNSFdChMdAULJr3x9t2Swpump', // dust (~$0.08 across 3 curves, far below 0.00204 SOL ATA rent)
])

const MPL_AUCTION_WALLETS = [
  'mXU7y3vPxVxPsmS9vduaTy81dQ2o8FvyvnXxFaiCLYC',
  'BfTKqcd3K8GFz2FrRMY7sDY5nqYuYazGPKoY26zSr2mR',
  '94Q2raRrn8ryFyquAv6S6uDpUQJHUBYp1MogA9h3mzWZ',
  'F9fER1Cb8hmjapWGZDukzcEYshAUDbSFpbXkj9QuBaQj',
  'F9Z3JWZhBmChENpmg96y7q6YBzu4eky9EYDByDzHPdbS',
] as const

const STRATA_WALLETS = [
  'PoNA1qzqHWar3g8Hy9cxA2Ubi3hV7q84dtXAxD77CSD',
  '99VXriv7RXJSypeJDBQtGRsak1n5o2NBzbtMXhHW2RNG',
] as const

const AH_BYPASS_TARGETS: ReadonlyArray<{
  label: string
  house: string
  buyer: string
  authority: string
}> = [
  {
    label: 'DuKSLv/89VB',
    house: 'DuKSLvL7iNkrB7a72XaQHEP7dtsqAuGpMMyvfnVHJsLK',
    buyer: '89VB5UmvopuCFmp5Mf8YPX28fGvvqn79afCgouQuPyhY',
    authority: '89VB5UmvopuCFmp5Mf8YPX28fGvvqn79afCgouQuPyhY',
  },
  {
    label: '61aKTJ/89VB',
    house: '61aKTJjyfYVDfCLcUkcF4YnNwzD5VfrJg8Ja47dJZdu1',
    buyer: '89VB5UmvopuCFmp5Mf8YPX28fGvvqn79afCgouQuPyhY',
    authority: 'D3e5jvhgDE58YMFC4kDjbe1XtfdWnRBWyERYJ3B2dgBE',
  },
  {
    label: '4kWCif/89VB',
    house: '4kWCif8bFVuntVbJrM39dU4m5MBGho66tcDG6pXay9yt',
    buyer: '89VB5UmvopuCFmp5Mf8YPX28fGvvqn79afCgouQuPyhY',
    authority: 'DDGbigvGH49guY7PaaSdaNd3FiF5fyMzywzkF35bjZz7',
  },
  {
    label: '4kWCif/6pyr',
    house: '4kWCif8bFVuntVbJrM39dU4m5MBGho66tcDG6pXay9yt',
    buyer: '6pyrvvkYqMYWmaugTFsy4kFVAdZhsNjSkwXtTvSCn1WH',
    authority: 'DDGbigvGH49guY7PaaSdaNd3FiF5fyMzywzkF35bjZz7',
  },
]

const DLMM_WALLET = 'GnTdsyRzW2pdAeWbfWwU2Uut6ghLfW6R1dsDUyDEUHUU'
const RAYDIUM_LOCK_WALLET = '2r5TXx47hG57HjzFznWnBjaGsTjq97you95Vbk7sheCJ'
const SERUM_WALLET = '4Nob9Ch4MZkcWELoizHKw7PYyszBbzr8LeQtVTBv1Pkw'
const ORCA_WALLET = '2jNjkERKPudtuxip8ikvpNjEsdj2KMDrECjq4nwbjVvv'

const RENT_ZERO_BYTE = 890_880n
const MIN_331_RESERVE_SOL = 0.25

// ------------------------------------------------------------------- Anchor & Base58 helpers
function anchorDisc(name: string): Buffer {
  return crypto.createHash('sha256').update(`global:${name}`).digest().subarray(0, 8)
}

function u64Le(v: bigint): Buffer {
  const b = Buffer.alloc(8)
  b.writeBigUInt64LE(v)
  return b
}

function u128Le(buf: Buffer, off: number): bigint {
  return buf.readBigUInt64LE(off) + (buf.readBigUInt64LE(off + 8) << 64n)
}

const DISC = {
  strataTransferReservesNative: anchorDisc('transfer_reserves_native_v0'),
  strataTransferReserves: anchorDisc('transfer_reserves_v0'),
  strataCloseBonding: anchorDisc('close_token_bonding_v0'),
  ahUpdate: anchorDisc('update_auction_house'),
  ahSell: anchorDisc('sell'),
  ahPublicBuy: anchorDisc('public_buy'),
  ahExecuteSale: anchorDisc('execute_sale'),
  ahWithdrawFromFee: anchorDisc('withdraw_from_fee'),
  dlmmRemoveLiqByRange2: anchorDisc('remove_liquidity_by_range2'),
  dlmmClaimFee2: anchorDisc('claim_fee2'),
  dlmmClosePosition2: anchorDisc('close_position2'),
  lockrCollectClmm: anchorDisc('collect_clmm_fees_and_rewards'),
  orcaDecreaseLiqV2: anchorDisc('decrease_liquidity_v2'),
  orcaCollectFeesV2: anchorDisc('collect_fees_v2'),
  orcaClosePosT22: anchorDisc('close_position_with_token_extensions'),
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
    for (const part of lanesRaw.split(',').map((s) => s.trim().toLowerCase())) {
      if ((DEFAULT_LANES as readonly string[]).includes(part)) lanes.add(part as LaneName)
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

// ------------------------------------------------------------------- RPC & Tx helpers
function round(n: number, d = 6): number {
  const f = 10 ** d
  return Math.round(n * f) / f
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`
  fs.writeFileSync(
    tmp,
    JSON.stringify(data, (_, v) => (typeof v === 'bigint' ? v.toString() : v), 2) + '\n',
    'utf8',
  )
  fs.renameSync(tmp, filePath)
}

async function rpcRetry<T>(fn: () => Promise<T>, label: string, maxAttempts = 7): Promise<T> {
  let lastErr: unknown
  for (let i = 0; i < maxAttempts; i++) {
    try {
      return await fn()
    } catch (e) {
      lastErr = e
      const msg = e instanceof Error ? e.message : String(e)
      const waitMs = (msg.includes('429') ? 750 : 400) * (i + 1) + Math.floor(Math.random() * 450)
      if (i + 1 < maxAttempts) await sleep(waitMs)
    }
  }
  throw new Error(`${label}: ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`)
}

async function rawRpc<T>(method: string, params: unknown[]): Promise<T> {
  return rpcRetry(async () => {
    const res = await fetch(RPC_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    })
    if (res.status === 429) throw new Error(`HTTP 429 on ${method}`)
    const j = (await res.json()) as { result?: T; error?: { code?: number; message?: string } }
    if (j.error) throw new Error(`${method} RPC error ${j.error.code}: ${j.error.message}`)
    if (j.result === undefined) throw new Error(`${method} empty result`)
    return j.result
  }, method)
}

async function fetchAccountsBatched(
  conn: Connection,
  pubkeys: PublicKey[],
): Promise<Array<Awaited<ReturnType<Connection['getAccountInfo']>>>> {
  const out: Array<Awaited<ReturnType<Connection['getAccountInfo']>>> = []
  for (let i = 0; i < pubkeys.length; i += 100) {
    const chunk = pubkeys.slice(i, i + 100)
    const res = await rpcRetry(() => conn.getMultipleAccountsInfo(chunk, 'confirmed'), 'getMultipleAccountsInfo')
    out.push(...res)
  }
  return out
}

interface SimExecResult {
  lane: LaneName
  label: string
  wallet: string
  extraSigners: string[]
  accountsClosed: string[]
  simOk: boolean
  simUnitsConsumed: number
  simDelta331Lamports: number
  simMaxSignerDeltaLamports: number
  simErr: string | null
  executed: boolean
  signature: string | null
  confirmedDelta331Lamports: number | null
  extraNotes: string | null
}

async function simulateAndMaybeExecuteTx(opts: {
  conn: Connection
  manager: Keypair
  extraSigners: Keypair[]
  ixs: TransactionInstruction[]
  cuLimit: number
  cuPriceMicroLamports?: number
  lane: LaneName
  label: string
  accountsClosed: string[]
  execute: boolean
  minNetLamports?: number
  extraNotes?: string | null
}): Promise<SimExecResult> {
  const {
    conn,
    manager,
    extraSigners,
    ixs,
    cuLimit,
    cuPriceMicroLamports = 20_000,
    lane,
    label,
    accountsClosed,
    execute,
    minNetLamports = 10_000,
    extraNotes = null,
  } = opts

  // Protect flagship toroSOL pools & Holosol stake from ever appearing in any tx
  for (const ix of ixs) {
    for (const k of ix.keys) {
      const pk = k.pubkey.toBase58()
      if (PROTECTED_TORO_FLAGSHIP.has(pk)) {
        throw new Error(`OPSEC ABORT: protected toroSOL account ${pk} referenced in ${label}`)
      }
    }
  }

  // Deduplicate non-331n signers
  const signerMap = new Map<string, Keypair>()
  for (const kp of extraSigners) {
    const pk = kp.publicKey.toBase58()
    if (pk !== manager.publicKey.toBase58()) signerMap.set(pk, kp)
  }
  const uniqueExtra = [...signerMap.values()]
  const primaryWallet = uniqueExtra[0]?.publicKey.toBase58() ?? manager.publicKey.toBase58()
  const extraSignerStrs = uniqueExtra.map((k) => k.publicKey.toBase58())

  const watchKeys = [manager.publicKey, ...uniqueExtra.map((k) => k.publicKey)]
  const watchKeyStrs = watchKeys.map((k) => k.toBase58())

  let pre331Lam = 0
  let preSignerLams: number[] = []
  let simDelta331 = 0
  let maxSignerDelta = 0
  let simUnits = 0
  let simErr: string | null = null
  let simOk = false
  let rawBytes: Buffer | null = null
  let lastValidBlockHeight = 0

  for (let attempt = 0; attempt < 3; attempt++) {
    const bh = await rpcRetry(() => conn.getLatestBlockhash('confirmed'), 'getLatestBlockhash')
    lastValidBlockHeight = bh.lastValidBlockHeight

    const tx = new Transaction({ feePayer: manager.publicKey, recentBlockhash: bh.blockhash })
    tx.add(
      ComputeBudgetProgram.setComputeUnitLimit({ units: cuLimit }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: cuPriceMicroLamports }),
      ...ixs,
    )
    tx.sign(manager, ...uniqueExtra)
    const ser = tx.serialize()
    rawBytes = ser
    const b64 = ser.toString('base64')

    const preBefore = await fetchAccountsBatched(conn, watchKeys)
    const pre331Before = preBefore[0]?.lamports ?? 0
    if (pre331Before < MIN_331_RESERVE_SOL * LAMPORTS_PER_SOL) {
      throw new Error(`GUARDRAIL ABORT: 331n balance ${(pre331Before / 1e9).toFixed(4)} < ${MIN_331_RESERVE_SOL} SOL`)
    }
    const preSignersBefore = uniqueExtra.map((_, i) => preBefore[i + 1]?.lamports ?? 0)

    const simRes = await rawRpc<{
      value: {
        err: unknown
        logs?: string[]
        unitsConsumed?: number
        accounts?: Array<{ lamports: number } | null> | null
      }
    }>('simulateTransaction', [
      b64,
      {
        encoding: 'base64',
        sigVerify: true,
        replaceRecentBlockhash: false,
        commitment: 'confirmed',
        accounts: { encoding: 'base64', addresses: watchKeyStrs },
      },
    ])

    const preAfter = await fetchAccountsBatched(conn, watchKeys)
    const pre331After = preAfter[0]?.lamports ?? 0
    const preSignersAfter = uniqueExtra.map((_, i) => preAfter[i + 1]?.lamports ?? 0)
    const bracketStable =
      pre331Before === pre331After && preSignersBefore.every((v, idx) => v === preSignersAfter[idx])
    if (!bracketStable) {
      if (attempt < 2) {
        await sleep(350)
        continue
      }
      simErr = 'CONCURRENT_BALANCE_MOVED'
      simOk = false
      break
    }

    pre331Lam = pre331Before
    preSignerLams = preSignersBefore
    const val = simRes.value
    simUnits = Number(val.unitsConsumed ?? 0)

    if (val.err) {
      const tail = (val.logs ?? []).slice(-3).join(' | ')
      simErr = `${JSON.stringify(val.err)}${tail ? ` :: ${tail}` : ''}`
      simOk = false
      break
    }

    if (!Array.isArray(val.accounts) || val.accounts.length !== watchKeys.length || !val.accounts[0]) {
      simErr = `SIM_POST_ACCOUNTS_MISSING (got ${Array.isArray(val.accounts) ? val.accounts.length : 'null'})`
      simOk = false
      break
    }

    const post331Lam = val.accounts[0].lamports
    simDelta331 = post331Lam - pre331Lam

    maxSignerDelta = 0
    let signerLeak: string | null = null
    for (let i = 0; i < uniqueExtra.length; i++) {
      const acct = val.accounts[i + 1]
      const postWalLam = acct ? acct.lamports : 0 // never mask null as preWalLam!
      const delta = postWalLam - preSignerLams[i]!
      if (Math.abs(delta) > Math.abs(maxSignerDelta)) maxSignerDelta = delta
      if (delta !== 0) {
        signerLeak = `OPSEC_WALLET_DELTA_NONZERO (${uniqueExtra[i]!.publicKey.toBase58().slice(0, 8)} delta=${delta})`
      }
    }

    if (signerLeak) {
      simErr = signerLeak
      simOk = false
      break
    }
    if (simDelta331 < minNetLamports) {
      simErr = `UNPROFITABLE_SIM_DELTA_331 (${simDelta331} < ${minNetLamports} lam)`
      simOk = false
      break
    }

    simOk = true
    simErr = null
    break
  }

  let executed = false
  let signature: string | null = null
  let confirmedDelta331: number | null = null

  if (simOk && execute && rawBytes) {
    const preLive331 = await rpcRetry(() => conn.getBalance(manager.publicKey, 'confirmed'), 'preLive331')
    signature = await rpcRetry(
      () => conn.sendRawTransaction(rawBytes!, { skipPreflight: true, maxRetries: 4 }),
      'sendRawTransaction',
      3,
    )
    const conf = await confirmByPolling(conn, signature, lastValidBlockHeight, 90_000, rawBytes)
    if (conf.err) {
      simOk = false
      simErr = `ONCHAIN_CONFIRM_ERR: ${JSON.stringify(conf.err)}`
    } else {
      executed = true
      const postLive331 = await rpcRetry(() => conn.getBalance(manager.publicKey, 'confirmed'), 'postLive331')
      confirmedDelta331 = postLive331 - preLive331
      // Credit exact bracket-verified simDelta331 so concurrent Keeper/Fleet txs never skew the 1% split
      if (simDelta331 > 0) {
        accruePendingProceedsSplit({
          source: 'sbb_recovery',
          grossLamports: simDelta331,
          label: `wave1b:${lane}:${label}`,
          dryRun: false,
        })
      }
    }
  }

  log(
    `[${lane}] ${label} | simOk=${simOk} cu=${simUnits} d331=${round(simDelta331 / LAMPORTS_PER_SOL)} SOL ` +
      `maxSignerDelta=${maxSignerDelta}${extraNotes ? ` (${extraNotes})` : ''}` +
      `${executed ? ` | CONFIRMED sig=${signature} liveDelta331=${round((confirmedDelta331 ?? 0) / LAMPORTS_PER_SOL)} SOL` : ''}` +
      `${simErr ? ` | ERR=${simErr}` : ''}`,
  )

  return {
    lane,
    label,
    wallet: primaryWallet,
    extraSigners: extraSignerStrs,
    accountsClosed,
    simOk,
    simUnitsConsumed: simUnits,
    simDelta331Lamports: simDelta331,
    simMaxSignerDeltaLamports: maxSignerDelta,
    simErr,
    executed,
    signature,
    confirmedDelta331Lamports: confirmedDelta331,
    extraNotes,
  }
}

// ------------------------------------------------------------------- Lane B1: Metaplex Auction cancel_bid (WSOL seed bypass)
interface MplPotCandidate {
  wallet: string
  pot: PublicKey
  potToken: PublicKey
  auction: PublicKey
  vault: PublicKey
  amountLamports: bigint
}

async function discoverMplAuctionPots(conn: Connection): Promise<MplPotCandidate[]> {
  const out: MplPotCandidate[] = []
  for (const w of MPL_AUCTION_WALLETS) {
    const pots = await rpcRetry(
      () =>
        conn.getProgramAccounts(MPL_AUCTION_PROGRAM, {
          filters: [{ dataSize: 97 }, { memcmp: { offset: 32, bytes: w } }],
        }),
      `mpl-pots-${w.slice(0, 8)}`,
    )
    if (!pots.length) continue
    const potTokens = pots.map((p) => new PublicKey(Buffer.from(p.account.data).subarray(0, 32)))
    const auctions = pots.map((p) => new PublicKey(Buffer.from(p.account.data).subarray(64, 96)))
    const amPdas = auctions.map(
      (a) => PublicKey.findProgramAddressSync([Buffer.from('metaplex'), a.toBuffer()], MPL_METAPLEX_PROGRAM)[0],
    )
    const infos = await fetchAccountsBatched(conn, [...potTokens, ...amPdas])
    for (let i = 0; i < pots.length; i++) {
      const pt = infos[i]
      const am = infos[pots.length + i]
      if (!pt || pt.data.length < 72 || !am || am.data.length < 129) continue
      const mint = new PublicKey(pt.data.subarray(0, 32))
      const amt = Buffer.from(pt.data).readBigUInt64LE(64)
      if (!mint.equals(WSOL_MINT) || amt < 5_000_000n) continue // skip dust / non-WSOL
      const vault = new PublicKey(am.data.subarray(97, 129))
      const [checkAuc] = PublicKey.findProgramAddressSync(
        [Buffer.from('auction'), MPL_AUCTION_PROGRAM.toBuffer(), vault.toBuffer()],
        MPL_AUCTION_PROGRAM,
      )
      if (!checkAuc.equals(auctions[i]!)) continue
      out.push({
        wallet: w,
        pot: pots[i]!.pubkey,
        potToken: potTokens[i]!,
        auction: auctions[i]!,
        vault,
        amountLamports: amt,
      })
    }
  }
  return out
}

async function runMplAuctionLane(
  conn: Connection,
  manager: Keypair,
  vaultResolver: ZeroLeakVaultResolver,
  execute: boolean,
  rentTok: number,
  planOnly: boolean,
): Promise<{ discovered: number; results: SimExecResult[] }> {
  const pots = await discoverMplAuctionPots(conn)
  const results: SimExecResult[] = []
  if (planOnly) {
    for (const c of pots) {
      log(
        `[PLAN][mpl-auction] ${c.wallet.slice(0, 8)} pot=${c.pot.toBase58().slice(0, 8)} WSOL=${round(Number(c.amountLamports) / 1e9)}`,
      )
    }
    return { discovered: pots.length, results }
  }

  for (const c of pots) {
    const kp = vaultResolver.resolve(c.wallet)
    if (!kp) {
      log(`[mpl-auction] SKIP ${c.wallet.slice(0, 8)} pot=${c.pot.toBase58().slice(0, 8)}: no signer`)
      continue
    }
    const [bmPda] = PublicKey.findProgramAddressSync(
      [Buffer.from('auction'), MPL_AUCTION_PROGRAM.toBuffer(), c.auction.toBuffer(), kp.publicKey.toBuffer(), Buffer.from('metadata')],
      MPL_AUCTION_PROGRAM,
    )
    const [extPda] = PublicKey.findProgramAddressSync(
      [Buffer.from('auction'), MPL_AUCTION_PROGRAM.toBuffer(), c.vault.toBuffer(), Buffer.from('extended')],
      MPL_AUCTION_PROGRAM,
    )
    const seed = `mw${c.pot.toBase58().slice(0, 12)}`
    const tempWsol = await PublicKey.createWithSeed(manager.publicKey, seed, TOKEN_PROGRAM)

    const ixs: TransactionInstruction[] = [
      SystemProgram.createAccountWithSeed({
        fromPubkey: manager.publicKey,
        newAccountPubkey: tempWsol,
        basePubkey: manager.publicKey,
        seed,
        lamports: rentTok,
        space: 165,
        programId: TOKEN_PROGRAM,
      }),
      createInitializeAccount3Instruction(tempWsol, WSOL_MINT, kp.publicKey, TOKEN_PROGRAM),
      new TransactionInstruction({
        programId: MPL_AUCTION_PROGRAM,
        keys: [
          { pubkey: kp.publicKey, isSigner: true, isWritable: true },
          { pubkey: tempWsol, isSigner: false, isWritable: true },
          { pubkey: c.pot, isSigner: false, isWritable: true },
          { pubkey: c.potToken, isSigner: false, isWritable: true },
          { pubkey: bmPda, isSigner: false, isWritable: true },
          { pubkey: c.auction, isSigner: false, isWritable: true },
          { pubkey: extPda, isSigner: false, isWritable: true },
          { pubkey: WSOL_MINT, isSigner: false, isWritable: true },
          { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
          { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
          { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
        ],
        data: Buffer.concat([Buffer.from([0]), c.vault.toBuffer()]),
      }),
      createCloseAccountInstruction(tempWsol, manager.publicKey, kp.publicKey, [], TOKEN_PROGRAM),
    ]

    const res = await simulateAndMaybeExecuteTx({
      conn,
      manager,
      extraSigners: [kp],
      ixs,
      cuLimit: 180_000,
      lane: 'mpl-auction',
      label: `${c.wallet.slice(0, 8)}:${c.pot.toBase58().slice(0, 8)}`,
      accountsClosed: [c.potToken.toBase58()],
      execute,
      extraNotes: `WSOL=${round(Number(c.amountLamports) / 1e9)}`,
    })
    // Expected: winning bids (e.g. 61Gki2u7 0.75 WSOL, DqCeQh8k 0.03 WSOL) fail with Custom:5 InvalidState; skip cleanly!
    if (res.simOk || !(res.simErr?.includes('"Custom":5') ?? false)) {
      results.push(res)
    } else {
      log(`[mpl-auction] SKIP winning-bid pot ${c.pot.toBase58().slice(0, 8)} (Custom:5 not cancelable)`)
    }
  }
  return { discovered: pots.length, results }
}

// ------------------------------------------------------------------- Lane B2: Strata Bonding Curves
interface StrataCurve {
  wallet: string
  curve: PublicKey
  baseMint: PublicKey
  targetMint: PublicKey
  generalAuthority: PublicKey | null
  reserveAuthority: PublicKey | null
  baseStorage: PublicKey
  amount: bigint
  totalRentLamports: number
}

function decodeStrataBonding(buf: Buffer) {
  let o = 8
  const baseMint = new PublicKey(buf.subarray(o, o + 32))
  o += 32
  const targetMint = new PublicKey(buf.subarray(o, o + 32))
  o += 32
  const readOptPk = () => {
    const tag = buf[o++]
    if (tag === 0) return null
    const p = new PublicKey(buf.subarray(o, o + 32))
    o += 32
    return p
  }
  const generalAuthority = readOptPk()
  const reserveAuthority = readOptPk()
  readOptPk() // curveAuthority
  const baseStorage = new PublicKey(buf.subarray(o, o + 32))
  return { baseMint, targetMint, generalAuthority, reserveAuthority, baseStorage }
}

async function discoverStrataCurves(conn: Connection): Promise<StrataCurve[]> {
  const out: StrataCurve[] = []
  for (const w of STRATA_WALLETS) {
    const raw = await rpcRetry(
      () =>
        conn.getProgramAccounts(STRATA_BONDING_PROGRAM, {
          filters: [{ memcmp: { offset: 73, bytes: w } }],
        }),
      `strata-${w.slice(0, 8)}`,
    )
    if (!raw.length) continue
    const decoded = raw.map((r) => ({
      pk: r.pubkey,
      lam: r.account.lamports,
      dec: decodeStrataBonding(Buffer.from(r.account.data)),
    }))
    const storages = await fetchAccountsBatched(
      conn,
      decoded.map((d) => d.dec.baseStorage),
    )
    for (let i = 0; i < decoded.length; i++) {
      const d = decoded[i]!
      const si = storages[i]
      const amt = si && si.data.length >= 72 ? Buffer.from(si.data).readBigUInt64LE(64) : 0n
      if (!d.dec.generalAuthority?.equals(new PublicKey(w))) continue
      const isCloseableEmpty = amt === 0n
      const isStrataWsolWithRes =
        amt > 0n && d.dec.baseMint.equals(STRATA_WSOL_MINT) && d.dec.reserveAuthority?.equals(new PublicKey(w))
      const isDeadBurnWithRes =
        amt > 0n &&
        DEAD_BURN_MINTS.has(d.dec.baseMint.toBase58()) &&
        d.dec.reserveAuthority?.equals(new PublicKey(w))
      if (!isCloseableEmpty && !isStrataWsolWithRes && !isDeadBurnWithRes) continue
      out.push({
        wallet: w,
        curve: d.pk,
        baseMint: d.dec.baseMint,
        targetMint: d.dec.targetMint,
        generalAuthority: d.dec.generalAuthority,
        reserveAuthority: d.dec.reserveAuthority,
        baseStorage: d.dec.baseStorage,
        amount: amt,
        totalRentLamports: d.lam + (si?.lamports ?? 0),
      })
    }
  }
  return out
}

async function runStrataLane(
  conn: Connection,
  manager: Keypair,
  vaultResolver: ZeroLeakVaultResolver,
  execute: boolean,
  rentTok: number,
  planOnly: boolean,
): Promise<{ discovered: number; results: SimExecResult[] }> {
  const curves = await discoverStrataCurves(conn)
  const results: SimExecResult[] = []
  if (planOnly) {
    for (const c of curves) {
      log(
        `[PLAN][strata] ${c.wallet.slice(0, 8)} curve=${c.curve.toBase58().slice(0, 8)} base=${c.baseMint.toBase58().slice(0, 8)} amt=${c.amount} rent=${round(c.totalRentLamports / 1e9)}`,
      )
    }
    return { discovered: curves.length, results }
  }

  const [statePda] = PublicKey.findProgramAddressSync([Buffer.from('state')], STRATA_BONDING_PROGRAM)
  const [solStoragePda] = PublicKey.findProgramAddressSync([Buffer.from('sol-storage')], STRATA_BONDING_PROGRAM)
  const [mintAuthPda] = PublicKey.findProgramAddressSync(
    [Buffer.from('wrapped-sol-authority')],
    STRATA_BONDING_PROGRAM,
  )

  // Group by wallet -> category (wsol-redeem+close, empty-close batches of 5, dead-spl-transfer+burn+close)
  const byWallet = new Map<string, StrataCurve[]>()
  for (const c of curves) {
    const arr = byWallet.get(c.wallet) ?? []
    arr.push(c)
    byWallet.set(c.wallet, arr)
  }

  for (const [w, list] of byWallet.entries()) {
    const kp = vaultResolver.resolve(w)
    if (!kp) {
      log(`[strata] SKIP ${w.slice(0, 8)}: no signer`)
      continue
    }

    // 1. Strata-wSOL curves (transfer_reserves_native_v0 + close_token_bonding_v0 -> 331n)
    const wsolCurves = list.filter((c) => c.amount > 0n && c.baseMint.equals(STRATA_WSOL_MINT))
    if (wsolCurves.length > 0) {
      const ixs: TransactionInstruction[] = []
      let sumWsol = 0n
      for (const c of wsolCurves) {
        sumWsol += c.amount
        ixs.push(
          new TransactionInstruction({
            programId: STRATA_BONDING_PROGRAM,
            keys: [
              { pubkey: c.curve, isSigner: false, isWritable: true },
              { pubkey: kp.publicKey, isSigner: true, isWritable: false },
              { pubkey: c.baseMint, isSigner: false, isWritable: false },
              { pubkey: c.baseStorage, isSigner: false, isWritable: true },
              { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
              { pubkey: manager.publicKey, isSigner: false, isWritable: true },
              { pubkey: statePda, isSigner: false, isWritable: false },
              { pubkey: STRATA_WSOL_MINT, isSigner: false, isWritable: true },
              { pubkey: mintAuthPda, isSigner: false, isWritable: false },
              { pubkey: solStoragePda, isSigner: false, isWritable: true },
              { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
            ],
            data: Buffer.concat([DISC.strataTransferReservesNative, u64Le(c.amount)]),
          }),
          new TransactionInstruction({
            programId: STRATA_BONDING_PROGRAM,
            keys: [
              { pubkey: manager.publicKey, isSigner: false, isWritable: true },
              { pubkey: c.curve, isSigner: false, isWritable: true },
              { pubkey: kp.publicKey, isSigner: true, isWritable: false },
              { pubkey: c.targetMint, isSigner: false, isWritable: true },
              { pubkey: c.baseStorage, isSigner: false, isWritable: true },
              { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
            ],
            data: DISC.strataCloseBonding,
          }),
        )
      }
      results.push(
        await simulateAndMaybeExecuteTx({
          conn,
          manager,
          extraSigners: [kp],
          ixs,
          cuLimit: 180_000 * wsolCurves.length,
          lane: 'strata',
          label: `${w.slice(0, 8)}:wsol(${wsolCurves.length})`,
          accountsClosed: wsolCurves.map((c) => c.curve.toBase58()),
          execute,
          extraNotes: `StrataWSOL=${round(Number(sumWsol) / 1e9)} + rent`,
        }),
      )
    }

    // 2. Empty curves (batched up to 5 per tx -> close_token_bonding_v0 refund=331n)
    const emptyCurves = list.filter((c) => c.amount === 0n)
    for (let i = 0; i < emptyCurves.length; i += 5) {
      const batch = emptyCurves.slice(i, i + 5)
      const ixs = batch.map(
        (c) =>
          new TransactionInstruction({
            programId: STRATA_BONDING_PROGRAM,
            keys: [
              { pubkey: manager.publicKey, isSigner: false, isWritable: true },
              { pubkey: c.curve, isSigner: false, isWritable: true },
              { pubkey: kp.publicKey, isSigner: true, isWritable: false },
              { pubkey: c.targetMint, isSigner: false, isWritable: true },
              { pubkey: c.baseStorage, isSigner: false, isWritable: true },
              { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
            ],
            data: DISC.strataCloseBonding,
          }),
      )
      results.push(
        await simulateAndMaybeExecuteTx({
          conn,
          manager,
          extraSigners: [kp],
          ixs,
          cuLimit: 80_000 * batch.length,
          lane: 'strata',
          label: `${w.slice(0, 8)}:empty-b${Math.floor(i / 5) + 1}(${batch.length})`,
          accountsClosed: batch.map((c) => c.curve.toBase58()),
          execute,
        }),
      )
    }

    // 3. Dead-SPL curves with reserveAuthority (transfer_reserves_v0 -> tempAcct -> close_token_bonding -> burn -> close)
    const deadCurves = list.filter((c) => c.amount > 0n && DEAD_BURN_MINTS.has(c.baseMint.toBase58()))
    const byMint = new Map<string, StrataCurve[]>()
    for (const c of deadCurves) {
      const m = c.baseMint.toBase58()
      const arr = byMint.get(m) ?? []
      arr.push(c)
      byMint.set(m, arr)
    }
    for (const [mintStr, mCurves] of byMint.entries()) {
      const mintPk = new PublicKey(mintStr)
      const seed = `sb${w.slice(0, 4)}${mintStr.slice(0, 6)}`
      const tempAcct = await PublicKey.createWithSeed(manager.publicKey, seed, TOKEN_PROGRAM)
      const ixs: TransactionInstruction[] = [
        SystemProgram.createAccountWithSeed({
          fromPubkey: manager.publicKey,
          newAccountPubkey: tempAcct,
          basePubkey: manager.publicKey,
          seed,
          lamports: rentTok,
          space: 165,
          programId: TOKEN_PROGRAM,
        }),
        createInitializeAccount3Instruction(tempAcct, mintPk, manager.publicKey, TOKEN_PROGRAM),
      ]
      let totAmt = 0n
      for (const c of mCurves) {
        totAmt += c.amount
        ixs.push(
          new TransactionInstruction({
            programId: STRATA_BONDING_PROGRAM,
            keys: [
              { pubkey: c.curve, isSigner: false, isWritable: true },
              { pubkey: kp.publicKey, isSigner: true, isWritable: false },
              { pubkey: mintPk, isSigner: false, isWritable: false },
              { pubkey: c.baseStorage, isSigner: false, isWritable: true },
              { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
              { pubkey: tempAcct, isSigner: false, isWritable: true },
            ],
            data: Buffer.concat([DISC.strataTransferReserves, u64Le(c.amount)]),
          }),
          new TransactionInstruction({
            programId: STRATA_BONDING_PROGRAM,
            keys: [
              { pubkey: manager.publicKey, isSigner: false, isWritable: true },
              { pubkey: c.curve, isSigner: false, isWritable: true },
              { pubkey: kp.publicKey, isSigner: true, isWritable: false },
              { pubkey: c.targetMint, isSigner: false, isWritable: true },
              { pubkey: c.baseStorage, isSigner: false, isWritable: true },
              { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
            ],
            data: DISC.strataCloseBonding,
          }),
        )
      }
      ixs.push(
        createBurnInstruction(tempAcct, mintPk, manager.publicKey, totAmt, [], TOKEN_PROGRAM),
        createCloseAccountInstruction(tempAcct, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM),
      )
      results.push(
        await simulateAndMaybeExecuteTx({
          conn,
          manager,
          extraSigners: [kp],
          ixs,
          cuLimit: 120_000 * mCurves.length + 60_000,
          lane: 'strata',
          label: `${w.slice(0, 8)}:dead-${mintStr.slice(0, 4)}(${mCurves.length})`,
          accountsClosed: mCurves.map((c) => c.curve.toBase58()),
          execute,
        }),
      )
    }
  }
  return { discovered: curves.length, results }
}

// ------------------------------------------------------------------- Lane B3: Auction House Self-Trade Escrow Bypass
async function runAhBypassLane(
  conn: Connection,
  manager: Keypair,
  vaultResolver: ZeroLeakVaultResolver,
  execute: boolean,
  planOnly: boolean,
): Promise<{ discovered: number; results: SimExecResult[] }> {
  const [usdcMeta] = PublicKey.findProgramAddressSync(
    [Buffer.from('metadata'), MPL_TOKEN_METADATA_PROGRAM.toBuffer(), USDC_MINT.toBuffer()],
    MPL_TOKEN_METADATA_PROGRAM,
  )
  const [progAsSigner, progAsSignerBump] = PublicKey.findProgramAddressSync(
    [Buffer.from('auction_house'), Buffer.from('signer')],
    AUCTION_HOUSE_PROGRAM,
  )
  const sellerUsdcAta = deriveAta(manager.publicKey, USDC_MINT, TOKEN_PROGRAM)

  const liveTargets: Array<{
    label: string
    housePk: PublicKey
    buyer: string
    authority: string
    escrowPk: PublicKey
    escrowBump: number
    ahFeePk: PublicKey
    ahTrePk: PublicKey
    priceLamports: bigint
    buyerAtaExists: boolean
    buyerUsdcAta: PublicKey
  }> = []

  for (const t of AH_BYPASS_TARGETS) {
    const housePk = new PublicKey(t.house)
    const buyerPk = new PublicKey(t.buyer)
    const [escrowPk, escrowBump] = PublicKey.findProgramAddressSync(
      [Buffer.from('auction_house'), housePk.toBuffer(), buyerPk.toBuffer()],
      AUCTION_HOUSE_PROGRAM,
    )
    const [ahFeePk] = PublicKey.findProgramAddressSync(
      [Buffer.from('auction_house'), housePk.toBuffer(), Buffer.from('fee_payer')],
      AUCTION_HOUSE_PROGRAM,
    )
    const [ahTrePk] = PublicKey.findProgramAddressSync(
      [Buffer.from('auction_house'), housePk.toBuffer(), Buffer.from('treasury')],
      AUCTION_HOUSE_PROGRAM,
    )
    const buyerUsdcAta = deriveAta(buyerPk, USDC_MINT, TOKEN_PROGRAM)
    const [houseInfo, escInfo, buyerAtaInfo] = await fetchAccountsBatched(conn, [housePk, escrowPk, buyerUsdcAta])
    if (!houseInfo || !escInfo) continue
    const authOnChain = new PublicKey(houseInfo.data.subarray(168, 200)).toBase58()
    if (authOnChain !== t.authority) continue
    const escrowLam = BigInt(escInfo.lamports)
    if (escrowLam <= RENT_ZERO_BYTE + 1_000_000n) continue // already drained down to rent-exempt
    liveTargets.push({
      label: t.label,
      housePk,
      buyer: t.buyer,
      authority: t.authority,
      escrowPk,
      escrowBump,
      ahFeePk,
      ahTrePk,
      priceLamports: escrowLam - RENT_ZERO_BYTE,
      buyerAtaExists: Boolean(buyerAtaInfo),
      buyerUsdcAta,
    })
  }

  const results: SimExecResult[] = []
  if (planOnly) {
    for (const t of liveTargets) {
      log(
        `[PLAN][ah-bypass] ${t.label} escrow=${t.escrowPk.toBase58().slice(0, 8)} price=${round(Number(t.priceLamports) / 1e9)} SOL`,
      )
    }
    return { discovered: liveTargets.length, results }
  }

  const tokenSize = 1n // 1 micro-USDC ($0.000001), immediately returned!
  const topup = 4_000_000 // temporary ahFeePk float, 100% withdrawn back to 331n at end of same tx!

  for (const t of liveTargets) {
    const buyerKp = vaultResolver.resolve(t.buyer)
    const authKp = vaultResolver.resolve(t.authority)
    if (!buyerKp || !authKp) {
      log(`[ah-bypass] SKIP ${t.label}: missing signer`)
      continue
    }

    const [sellerTs, sellerTsBump] = PublicKey.findProgramAddressSync(
      [
        Buffer.from('auction_house'),
        manager.publicKey.toBuffer(),
        t.housePk.toBuffer(),
        sellerUsdcAta.toBuffer(),
        WSOL_MINT.toBuffer(),
        USDC_MINT.toBuffer(),
        u64Le(t.priceLamports),
        u64Le(tokenSize),
      ],
      AUCTION_HOUSE_PROGRAM,
    )
    const [freeSellerTs, freeSellerTsBump] = PublicKey.findProgramAddressSync(
      [
        Buffer.from('auction_house'),
        manager.publicKey.toBuffer(),
        t.housePk.toBuffer(),
        sellerUsdcAta.toBuffer(),
        WSOL_MINT.toBuffer(),
        USDC_MINT.toBuffer(),
        u64Le(0n),
        u64Le(tokenSize),
      ],
      AUCTION_HOUSE_PROGRAM,
    )
    const [buyerTs, buyerTsBump] = PublicKey.findProgramAddressSync(
      [
        Buffer.from('auction_house'),
        buyerKp.publicKey.toBuffer(),
        t.housePk.toBuffer(),
        WSOL_MINT.toBuffer(),
        USDC_MINT.toBuffer(),
        u64Le(t.priceLamports),
        u64Le(tokenSize),
      ],
      AUCTION_HOUSE_PROGRAM,
    )

    const ixs: TransactionInstruction[] = [
      // 1. Set house sfbp=0, feeDest=331n, treDest=331n
      new TransactionInstruction({
        programId: AUCTION_HOUSE_PROGRAM,
        keys: [
          { pubkey: WSOL_MINT, isSigner: false, isWritable: false },
          { pubkey: manager.publicKey, isSigner: true, isWritable: true },
          { pubkey: authKp.publicKey, isSigner: true, isWritable: false },
          { pubkey: authKp.publicKey, isSigner: false, isWritable: false },
          { pubkey: manager.publicKey, isSigner: false, isWritable: true },
          { pubkey: manager.publicKey, isSigner: false, isWritable: true },
          { pubkey: manager.publicKey, isSigner: false, isWritable: false },
          { pubkey: t.housePk, isSigner: false, isWritable: true },
          { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
          { pubkey: ATA_PROGRAM, isSigner: false, isWritable: false },
          { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
        ],
        data: Buffer.concat([DISC.ahUpdate, Buffer.from([1, 0, 0]), Buffer.from([0]), Buffer.from([0])]),
      }),
      // 2. Float 0.004 SOL into ahFeePk so ahFeePk pays trade state rent (deltaBuyer === 0!)
      SystemProgram.transfer({ fromPubkey: manager.publicKey, toPubkey: t.ahFeePk, lamports: topup }),
      // 3. If buyer lacks USDC ATA (e.g., 6pyrvv T22 mint), create paid by 331n (closed back to 331n below!)
      ...(t.buyerAtaExists
        ? []
        : [
            createAssociatedTokenAccountIdempotentInstruction(
              manager.publicKey,
              t.buyerUsdcAta,
              buyerKp.publicKey,
              USDC_MINT,
              TOKEN_PROGRAM,
              ATA_PROGRAM,
            ),
          ]),
      // 4. Sell (331n lists 1 micro-USDC at price = escrowLam - RENT_ZERO)
      new TransactionInstruction({
        programId: AUCTION_HOUSE_PROGRAM,
        keys: [
          { pubkey: manager.publicKey, isSigner: true, isWritable: false },
          { pubkey: sellerUsdcAta, isSigner: false, isWritable: true },
          { pubkey: usdcMeta, isSigner: false, isWritable: false },
          { pubkey: authKp.publicKey, isSigner: true, isWritable: false },
          { pubkey: t.housePk, isSigner: false, isWritable: false },
          { pubkey: t.ahFeePk, isSigner: false, isWritable: true },
          { pubkey: sellerTs, isSigner: false, isWritable: true },
          { pubkey: freeSellerTs, isSigner: false, isWritable: true },
          { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
          { pubkey: progAsSigner, isSigner: false, isWritable: false },
          { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
        ],
        data: Buffer.concat([
          DISC.ahSell,
          Buffer.from([sellerTsBump, freeSellerTsBump, progAsSignerBump]),
          u64Le(t.priceLamports),
          u64Le(tokenSize),
        ]),
      }),
      // 5. PublicBuy (buyer bids using EXISTING escrow -> 0 SOL debited from buyer!)
      new TransactionInstruction({
        programId: AUCTION_HOUSE_PROGRAM,
        keys: [
          { pubkey: buyerKp.publicKey, isSigner: true, isWritable: false },
          { pubkey: buyerKp.publicKey, isSigner: false, isWritable: true },
          { pubkey: buyerKp.publicKey, isSigner: false, isWritable: false },
          { pubkey: WSOL_MINT, isSigner: false, isWritable: false },
          { pubkey: sellerUsdcAta, isSigner: false, isWritable: false },
          { pubkey: usdcMeta, isSigner: false, isWritable: false },
          { pubkey: t.escrowPk, isSigner: false, isWritable: true },
          { pubkey: authKp.publicKey, isSigner: true, isWritable: false },
          { pubkey: t.housePk, isSigner: false, isWritable: false },
          { pubkey: t.ahFeePk, isSigner: false, isWritable: true },
          { pubkey: buyerTs, isSigner: false, isWritable: true },
          { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
          { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
        ],
        data: Buffer.concat([
          DISC.ahPublicBuy,
          Buffer.from([buyerTsBump, t.escrowBump]),
          u64Le(t.priceLamports),
          u64Le(tokenSize),
        ]),
      }),
      // 6. ExecuteSale (100% of price -> 331n, trade state rent refunded to ahFeePk!)
      new TransactionInstruction({
        programId: AUCTION_HOUSE_PROGRAM,
        keys: [
          { pubkey: buyerKp.publicKey, isSigner: false, isWritable: true },
          { pubkey: manager.publicKey, isSigner: false, isWritable: true },
          { pubkey: sellerUsdcAta, isSigner: false, isWritable: true },
          { pubkey: USDC_MINT, isSigner: false, isWritable: false },
          { pubkey: usdcMeta, isSigner: false, isWritable: false },
          { pubkey: WSOL_MINT, isSigner: false, isWritable: false },
          { pubkey: t.escrowPk, isSigner: false, isWritable: true },
          { pubkey: manager.publicKey, isSigner: false, isWritable: true },
          { pubkey: t.buyerUsdcAta, isSigner: false, isWritable: true },
          { pubkey: authKp.publicKey, isSigner: true, isWritable: false },
          { pubkey: t.housePk, isSigner: false, isWritable: false },
          { pubkey: t.ahFeePk, isSigner: false, isWritable: true },
          { pubkey: t.ahTrePk, isSigner: false, isWritable: true },
          { pubkey: buyerTs, isSigner: false, isWritable: true },
          { pubkey: sellerTs, isSigner: false, isWritable: true },
          { pubkey: freeSellerTs, isSigner: false, isWritable: true },
          { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
          { pubkey: ATA_PROGRAM, isSigner: false, isWritable: false },
          { pubkey: progAsSigner, isSigner: false, isWritable: false },
          { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
        ],
        data: Buffer.concat([
          DISC.ahExecuteSale,
          Buffer.from([t.escrowBump, freeSellerTsBump, progAsSignerBump]),
          u64Le(t.priceLamports),
          u64Le(tokenSize),
        ]),
      }),
      // 7. Return 1 micro-USDC immediately to 331n (and close ATA if newly created!)
      createTransferInstruction(t.buyerUsdcAta, sellerUsdcAta, buyerKp.publicKey, tokenSize, [], TOKEN_PROGRAM),
      ...(t.buyerAtaExists
        ? []
        : [createCloseAccountInstruction(t.buyerUsdcAta, manager.publicKey, buyerKp.publicKey, [], TOKEN_PROGRAM)]),
      // 8. Withdraw entire 0.004 SOL temporary float from ahFeePk right back to 331n!
      new TransactionInstruction({
        programId: AUCTION_HOUSE_PROGRAM,
        keys: [
          { pubkey: authKp.publicKey, isSigner: true, isWritable: false },
          { pubkey: manager.publicKey, isSigner: false, isWritable: true },
          { pubkey: t.ahFeePk, isSigner: false, isWritable: true },
          { pubkey: t.housePk, isSigner: false, isWritable: false },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        ],
        data: Buffer.concat([DISC.ahWithdrawFromFee, u64Le(BigInt(topup))]),
      }),
    ]

    results.push(
      await simulateAndMaybeExecuteTx({
        conn,
        manager,
        extraSigners: [buyerKp, authKp],
        ixs,
        cuLimit: 320_000,
        lane: 'ah-bypass',
        label: t.label,
        accountsClosed: [t.escrowPk.toBase58()],
        execute,
        extraNotes: `escrowDrain=${round(Number(t.priceLamports) / 1e9)} SOL`,
      }),
    )
  }

  return { discovered: liveTargets.length, results }
}

// ------------------------------------------------------------------- Lane B4: GnTdsyRz Non-Empty Meteora DLMM
async function runDlmmLane(
  conn: Connection,
  manager: Keypair,
  vaultResolver: ZeroLeakVaultResolver,
  execute: boolean,
  rentTok: number,
  planOnly: boolean,
): Promise<{ discovered: number; results: SimExecResult[] }> {
  const posAccounts = await rpcRetry(
    () =>
      conn.getProgramAccounts(METEORA_DLMM_PROGRAM, {
        filters: [{ dataSize: 8120 }, { memcmp: { offset: 40, bytes: DLMM_WALLET } }],
      }),
    'dlmm-gn',
  )
  const results: SimExecResult[] = []
  if (planOnly) {
    for (const p of posAccounts) {
      log(`[PLAN][dlmm] ${DLMM_WALLET.slice(0, 8)} pos=${p.pubkey.toBase58()} rent=${round(p.account.lamports / 1e9)}`)
    }
    return { discovered: posAccounts.length, results }
  }
  if (!posAccounts.length) return { discovered: 0, results }

  const kp = vaultResolver.resolve(DLMM_WALLET)
  if (!kp) return { discovered: posAccounts.length, results }

  const [dlmmEvtAuth] = PublicKey.findProgramAddressSync([Buffer.from('__event_authority')], METEORA_DLMM_PROGRAM)

  for (const p of posAccounts) {
    const pd = Buffer.from(p.account.data)
    const lbPair = new PublicKey(pd.subarray(8, 40))
    const lo = pd.readInt32LE(7912)
    const hi = pd.readInt32LE(7916)
    const lbInfo = await rpcRetry(() => conn.getAccountInfo(lbPair, 'confirmed'), 'dlmm-lb')
    if (!lbInfo) continue
    const ld = Buffer.from(lbInfo.data)
    const mintX = new PublicKey(ld.subarray(88, 120))
    const mintY = new PublicKey(ld.subarray(120, 152))
    const resX = new PublicKey(ld.subarray(152, 184))
    const resY = new PublicKey(ld.subarray(184, 216))
    const [mXI, mYI] = await fetchAccountsBatched(conn, [mintX, mintY])
    if (!mXI || !mYI) continue
    const progX = mXI.owner
    const progY = mYI.owner

    const baPda = (idx: bigint) => {
      const b = Buffer.alloc(8)
      b.writeBigInt64LE(idx)
      return PublicKey.findProgramAddressSync([Buffer.from('bin_array'), lbPair.toBuffer(), b], METEORA_DLMM_PROGRAM)[0]
    }
    const baLo = baPda(BigInt(Math.floor(lo / 70)))
    const baHi = baPda(BigInt(Math.floor(hi / 70)))
    const [baExt] = PublicKey.findProgramAddressSync([Buffer.from('bitmap'), lbPair.toBuffer()], METEORA_DLMM_PROGRAM)
    const baExtInfo = await rpcRetry(() => conn.getAccountInfo(baExt, 'confirmed'), 'dlmm-baExt')

    const burnX = DEAD_BURN_MINTS.has(mintX.toBase58()) && progX.equals(TOKEN_PROGRAM)
    const seedX = `dx${p.pubkey.toBase58().slice(0, 10)}`
    const userX = burnX
      ? await PublicKey.createWithSeed(manager.publicKey, seedX, TOKEN_PROGRAM)
      : deriveAta(manager.publicKey, mintX, progX)
    const userY = deriveAta(manager.publicKey, mintY, progY)

    const remData = Buffer.alloc(22)
    DISC.dlmmRemoveLiqByRange2.copy(remData, 0)
    remData.writeInt32LE(lo, 8)
    remData.writeInt32LE(hi, 12)
    remData.writeUInt16LE(10_000, 16)
    remData.writeUInt32LE(0, 18)

    const cfData = Buffer.alloc(20)
    DISC.dlmmClaimFee2.copy(cfData, 0)
    cfData.writeInt32LE(lo, 8)
    cfData.writeInt32LE(hi, 12)
    cfData.writeUInt32LE(0, 16)

    const binKeys = [
      { pubkey: baLo, isSigner: false, isWritable: true },
      ...(baHi.equals(baLo) ? [] : [{ pubkey: baHi, isSigner: false, isWritable: true }]),
    ]

    const coreIxs: TransactionInstruction[] = [
      ...(burnX
        ? [
            SystemProgram.createAccountWithSeed({
              fromPubkey: manager.publicKey,
              newAccountPubkey: userX,
              basePubkey: manager.publicKey,
              seed: seedX,
              lamports: rentTok,
              space: 165,
              programId: TOKEN_PROGRAM,
            }),
            createInitializeAccount3Instruction(userX, mintX, manager.publicKey, TOKEN_PROGRAM),
          ]
        : [
            createAssociatedTokenAccountIdempotentInstruction(
              manager.publicKey,
              userX,
              manager.publicKey,
              mintX,
              progX,
              ATA_PROGRAM,
            ),
          ]),
      createAssociatedTokenAccountIdempotentInstruction(
        manager.publicKey,
        userY,
        manager.publicKey,
        mintY,
        progY,
        ATA_PROGRAM,
      ),
      new TransactionInstruction({
        programId: METEORA_DLMM_PROGRAM,
        keys: [
          { pubkey: p.pubkey, isSigner: false, isWritable: true },
          { pubkey: lbPair, isSigner: false, isWritable: true },
          { pubkey: baExtInfo ? baExt : METEORA_DLMM_PROGRAM, isSigner: false, isWritable: Boolean(baExtInfo) },
          { pubkey: userX, isSigner: false, isWritable: true },
          { pubkey: userY, isSigner: false, isWritable: true },
          { pubkey: resX, isSigner: false, isWritable: true },
          { pubkey: resY, isSigner: false, isWritable: true },
          { pubkey: mintX, isSigner: false, isWritable: false },
          { pubkey: mintY, isSigner: false, isWritable: false },
          { pubkey: kp.publicKey, isSigner: true, isWritable: false },
          { pubkey: progX, isSigner: false, isWritable: false },
          { pubkey: progY, isSigner: false, isWritable: false },
          { pubkey: MEMO_PROGRAM, isSigner: false, isWritable: false },
          { pubkey: dlmmEvtAuth, isSigner: false, isWritable: false },
          { pubkey: METEORA_DLMM_PROGRAM, isSigner: false, isWritable: false },
          ...binKeys,
        ],
        data: remData,
      }),
      new TransactionInstruction({
        programId: METEORA_DLMM_PROGRAM,
        keys: [
          { pubkey: lbPair, isSigner: false, isWritable: true },
          { pubkey: p.pubkey, isSigner: false, isWritable: true },
          { pubkey: kp.publicKey, isSigner: true, isWritable: false },
          { pubkey: resX, isSigner: false, isWritable: true },
          { pubkey: resY, isSigner: false, isWritable: true },
          { pubkey: userX, isSigner: false, isWritable: true },
          { pubkey: userY, isSigner: false, isWritable: true },
          { pubkey: mintX, isSigner: false, isWritable: false },
          { pubkey: mintY, isSigner: false, isWritable: false },
          { pubkey: progX, isSigner: false, isWritable: false },
          { pubkey: progY, isSigner: false, isWritable: false },
          { pubkey: MEMO_PROGRAM, isSigner: false, isWritable: false },
          { pubkey: dlmmEvtAuth, isSigner: false, isWritable: false },
          { pubkey: METEORA_DLMM_PROGRAM, isSigner: false, isWritable: false },
          ...binKeys,
        ],
        data: cfData,
      }),
      new TransactionInstruction({
        programId: METEORA_DLMM_PROGRAM,
        keys: [
          { pubkey: p.pubkey, isSigner: false, isWritable: true },
          { pubkey: kp.publicKey, isSigner: true, isWritable: false },
          { pubkey: manager.publicKey, isSigner: false, isWritable: true },
          { pubkey: dlmmEvtAuth, isSigner: false, isWritable: false },
          { pubkey: METEORA_DLMM_PROGRAM, isSigner: false, isWritable: false },
        ],
        data: DISC.dlmmClosePosition2,
      }),
    ]

    // If mintX is a verified dead token, probe exact received raw amount via simulation so we burn+close with zero rent!
    if (burnX) {
      const bh = await rpcRetry(() => conn.getLatestBlockhash('confirmed'), 'dlmm-probe-bh')
      const probeTx = new Transaction({ feePayer: manager.publicKey, recentBlockhash: bh.blockhash })
      probeTx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), ...coreIxs)
      probeTx.sign(manager, kp)
      const probeSim = await rawRpc<{ value: { err: unknown; accounts?: Array<{ data: [string, string] } | null> } }>(
        'simulateTransaction',
        [
          probeTx.serialize().toString('base64'),
          {
            encoding: 'base64',
            sigVerify: true,
            replaceRecentBlockhash: false,
            commitment: 'confirmed',
            accounts: { encoding: 'base64', addresses: [userX.toBase58()] },
          },
        ],
      )
      if (!probeSim.value.err && probeSim.value.accounts?.[0]?.data?.[0]) {
        const gotX = Buffer.from(probeSim.value.accounts[0].data[0], 'base64').readBigUInt64LE(64)
        if (gotX > 0n) coreIxs.push(createBurnInstruction(userX, mintX, manager.publicKey, gotX, [], TOKEN_PROGRAM))
        coreIxs.push(createCloseAccountInstruction(userX, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM))
      }
    }

    results.push(
      await simulateAndMaybeExecuteTx({
        conn,
        manager,
        extraSigners: [kp],
        ixs: coreIxs,
        cuLimit: 400_000,
        lane: 'dlmm',
        label: `${DLMM_WALLET.slice(0, 8)}:${p.pubkey.toBase58().slice(0, 8)}`,
        accountsClosed: [p.pubkey.toBase58()],
        execute,
        extraNotes: burnX ? `dead ${mintX.toBase58().slice(0, 6)} burned+closed + USDC` : `kept ${mintX.toBase58().slice(0, 6)} + USDC`,
      }),
    )
  }

  return { discovered: posAccounts.length, results }
}

// ------------------------------------------------------------------- Lane B5: 2r5TXx47 Raydium Locked CLMM Fees
async function runRaydiumLockLane(
  conn: Connection,
  manager: Keypair,
  vaultResolver: ZeroLeakVaultResolver,
  execute: boolean,
  rentTok: number,
  planOnly: boolean,
): Promise<{ discovered: number; results: SimExecResult[] }> {
  const wPk = new PublicKey(RAYDIUM_LOCK_WALLET)
  const [t1, t2] = await Promise.all([
    rpcRetry(() => conn.getParsedTokenAccountsByOwner(wPk, { programId: TOKEN_PROGRAM }), 'ray-t1'),
    rpcRetry(() => conn.getParsedTokenAccountsByOwner(wPk, { programId: TOKEN_2022_PROGRAM }), 'ray-t2'),
  ])
  const nfts = [...t1.value, ...t2.value].filter(
    (a) => a.account.data.parsed.info.tokenAmount.amount === '1' && a.account.data.parsed.info.tokenAmount.decimals === 0,
  )
  const lpPdas = nfts.map((n) => {
    const feeMint = new PublicKey(n.account.data.parsed.info.mint)
    const [lp] = PublicKey.findProgramAddressSync([Buffer.from('locked_position'), feeMint.toBuffer()], RAYDIUM_LOCKR_PROGRAM)
    return { feeMint, feeAta: n.pubkey, lp }
  })
  const lpInfos = await fetchAccountsBatched(conn, lpPdas.map((x) => x.lp))
  const locked: Array<{
    feeAta: PublicKey
    lp: PublicKey
    poolId: PublicKey
    posId: PublicKey
    lockedNftAcct: PublicKey
  }> = []
  for (let i = 0; i < lpPdas.length; i++) {
    const inf = lpInfos[i]
    if (!inf || !inf.owner.equals(RAYDIUM_LOCKR_PROGRAM)) continue
    const d = Buffer.from(inf.data)
    locked.push({
      feeAta: lpPdas[i]!.feeAta,
      lp: lpPdas[i]!.lp,
      poolId: new PublicKey(d.subarray(41, 73)),
      posId: new PublicKey(d.subarray(73, 105)),
      lockedNftAcct: new PublicKey(d.subarray(105, 137)),
    })
  }
  const results: SimExecResult[] = []
  if (!locked.length) return { discovered: 0, results }

  // Target positions with accrued SOL fees (check live via feeGrowthInside or sim)
  const poolId = locked[0]!.poolId
  const [poolInfo, ...posAndNftInfos] = await fetchAccountsBatched(conn, [
    poolId,
    ...locked.map((x) => x.posId),
    ...locked.map((x) => x.lockedNftAcct),
  ])
  if (!poolInfo) return { discovered: 0, results }
  const pd = Buffer.from(poolInfo.data)
  const mint0 = new PublicKey(pd.subarray(73, 105))
  const mint1 = new PublicKey(pd.subarray(105, 137))
  const vault0 = new PublicKey(pd.subarray(137, 169))
  const vault1 = new PublicKey(pd.subarray(169, 201))
  const ts = pd.readUInt16LE(235)
  const curTick = pd.readInt32LE(269)
  const fg0 = u128Le(pd, 317)
  const [m0I, m1I] = await fetchAccountsBatched(conn, [mint0, mint1])
  if (!m0I || !m1I || !mint0.equals(WSOL_MINT)) return { discovered: 0, results }
  const prog0 = m0I.owner
  const prog1 = m1I.owner

  const taStart = (tick: number) => Math.floor(tick / (ts * 60)) * ts * 60
  const taPda = (s: number) => {
    const b = Buffer.alloc(4)
    b.writeInt32BE(s)
    return PublicKey.findProgramAddressSync([Buffer.from('tick_array'), poolId.toBuffer(), b], RAYDIUM_CLMM_PROGRAM)[0]
  }
  const taStarts = new Set<number>()
  const posMeta = locked.map((x, idx) => {
    const posBuf = Buffer.from(posAndNftInfos[idx]!.data)
    const lnaBuf = Buffer.from(posAndNftInfos[locked.length + idx]!.data)
    const tl = posBuf.readInt32LE(73)
    const tu = posBuf.readInt32LE(77)
    taStarts.add(taStart(tl))
    taStarts.add(taStart(tu))
    return {
      ...x,
      tl,
      tu,
      liq: u128Le(posBuf, 81),
      fg0In: u128Le(posBuf, 97),
      owed0: posBuf.readBigUInt64LE(129),
      lockAuth: new PublicKey(lnaBuf.subarray(32, 64)),
    }
  })
  const taKeys = [...taStarts].map((s) => ({ s, pk: taPda(s) }))
  const taInfos = await fetchAccountsBatched(conn, taKeys.map((k) => k.pk))
  const taMap = new Map<number, Buffer>()
  taKeys.forEach((k, i) => {
    if (taInfos[i]) taMap.set(k.s, Buffer.from(taInfos[i]!.data))
  })
  const MASK = (1n << 128n) - 1n
  const sub128 = (a: bigint, b: bigint) => (a - b) & MASK
  const getTickFg0 = (tick: number) => {
    const st = taStart(tick)
    const buf = taMap.get(st)
    if (!buf) return 0n
    const idx = (tick - st) / ts
    return u128Le(buf, 44 + idx * 168 + 36)
  }

  const ata1 = deriveAta(manager.publicKey, mint1, prog1)
  const ata1Exists = Boolean(await rpcRetry(() => conn.getAccountInfo(ata1, 'confirmed'), 'ray-ata1'))
  const minEstFee0 = ata1Exists ? 150_000n : 3_000_000n

  const claimable = posMeta.filter((p) => {
    const loFg = getTickFg0(p.tl)
    const hiFg = getTickFg0(p.tu)
    const below = curTick >= p.tl ? loFg : sub128(fg0, loFg)
    const above = curTick < p.tu ? hiFg : sub128(fg0, hiFg)
    const inside = sub128(sub128(fg0, below), above)
    const rawDelta = sub128(inside, p.fg0In)
    const estFee0 = ((rawDelta * p.liq) >> 64n) + p.owed0
    // Only claim positions strictly profitable after any ATA creation rent (avoid in-range u128 wrap noise)
    return estFee0 > minEstFee0 && estFee0 < 1_000_000_000_000n
  })

  if (planOnly) {
    for (const p of claimable) {
      log(`[PLAN][raydium-lock] ${RAYDIUM_LOCK_WALLET.slice(0, 8)} pos=${p.posId.toBase58().slice(0, 8)} [${p.tl},${p.tu}]`)
    }
    return { discovered: claimable.length, results }
  }
  if (!claimable.length) return { discovered: 0, results }

  const kp = vaultResolver.resolve(RAYDIUM_LOCK_WALLET)
  if (!kp) return { discovered: claimable.length, results }

  // 1 tx per profitable position (each collect_clmm_fees_and_rewards uses 20 accounts, staying cleanly <= 1232B)
  for (const p of claimable) {
    const seed0 = `rl${p.posId.toBase58().slice(0, 10)}`
    const temp0 = await PublicKey.createWithSeed(manager.publicKey, seed0, prog0)
    const tlBuf = Buffer.alloc(4)
    tlBuf.writeInt32BE(p.tl)
    const tuBuf = Buffer.alloc(4)
    tuBuf.writeInt32BE(p.tu)
    const [protoPos] = PublicKey.findProgramAddressSync(
      [Buffer.from('position'), poolId.toBuffer(), tlBuf, tuBuf],
      RAYDIUM_CLMM_PROGRAM,
    )

    const ixs: TransactionInstruction[] = [
      SystemProgram.createAccountWithSeed({
        fromPubkey: manager.publicKey,
        newAccountPubkey: temp0,
        basePubkey: manager.publicKey,
        seed: seed0,
        lamports: rentTok,
        space: 165,
        programId: prog0,
      }),
      createInitializeAccount3Instruction(temp0, mint0, manager.publicKey, prog0),
      createAssociatedTokenAccountIdempotentInstruction(manager.publicKey, ata1, manager.publicKey, mint1, prog1, ATA_PROGRAM),
      new TransactionInstruction({
        programId: RAYDIUM_LOCKR_PROGRAM,
        keys: [
          { pubkey: p.lockAuth, isSigner: false, isWritable: false },
          { pubkey: kp.publicKey, isSigner: true, isWritable: false },
          { pubkey: p.feeAta, isSigner: false, isWritable: false },
          { pubkey: p.lp, isSigner: false, isWritable: false },
          { pubkey: RAYDIUM_CLMM_PROGRAM, isSigner: false, isWritable: false },
          { pubkey: p.lockedNftAcct, isSigner: false, isWritable: true },
          { pubkey: p.posId, isSigner: false, isWritable: true },
          { pubkey: poolId, isSigner: false, isWritable: true },
          { pubkey: protoPos, isSigner: false, isWritable: true },
          { pubkey: vault0, isSigner: false, isWritable: true },
          { pubkey: vault1, isSigner: false, isWritable: true },
          { pubkey: taPda(taStart(p.tl)), isSigner: false, isWritable: true },
          { pubkey: taPda(taStart(p.tu)), isSigner: false, isWritable: true },
          { pubkey: temp0, isSigner: false, isWritable: true },
          { pubkey: ata1, isSigner: false, isWritable: true },
          { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
          { pubkey: TOKEN_2022_PROGRAM, isSigner: false, isWritable: false },
          { pubkey: MEMO_PROGRAM, isSigner: false, isWritable: false },
          { pubkey: mint0, isSigner: false, isWritable: false },
          { pubkey: mint1, isSigner: false, isWritable: false },
        ],
        data: DISC.lockrCollectClmm,
      }),
      createCloseAccountInstruction(temp0, manager.publicKey, manager.publicKey, [], prog0),
    ]

    results.push(
      await simulateAndMaybeExecuteTx({
        conn,
        manager,
        extraSigners: [kp],
        ixs,
        cuLimit: 280_000,
        lane: 'raydium-lock',
        label: `${RAYDIUM_LOCK_WALLET.slice(0, 8)}:${p.posId.toBase58().slice(0, 8)}`,
        accountsClosed: [],
        execute,
        extraNotes: 'locked CLMM SOL fees',
      }),
    )
  }
  return { discovered: claimable.length, results }
}

// ------------------------------------------------------------------- Lane B6: 4Nob9Ch4 Active Serum v3 OO
function cmpSerumU64x4(a: PublicKey, b: PublicKey): number {
  const ba = a.toBuffer()
  const bb = b.toBuffer()
  for (let i = 0; i < 4; i++) {
    const va = ba.readBigUInt64LE(i * 8)
    const vb = bb.readBigUInt64LE(i * 8)
    if (va < vb) return -1
    if (va > vb) return 1
  }
  return 0
}

async function runSerumLane(
  conn: Connection,
  manager: Keypair,
  vaultResolver: ZeroLeakVaultResolver,
  execute: boolean,
  rentTok: number,
  planOnly: boolean,
): Promise<{ discovered: number; results: SimExecResult[] }> {
  const oos = await rpcRetry(
    () =>
      conn.getProgramAccounts(SERUM_V3_PROGRAM, {
        filters: [{ dataSize: 3228 }, { memcmp: { offset: 45, bytes: SERUM_WALLET } }],
      }),
    'serum-4n',
  )
  const results: SimExecResult[] = []
  if (planOnly) {
    for (const o of oos) {
      log(`[PLAN][serum] ${SERUM_WALLET.slice(0, 8)} oo=${o.pubkey.toBase58()} rent=${round(o.account.lamports / 1e9)}`)
    }
    return { discovered: oos.length, results }
  }
  if (!oos.length) return { discovered: 0, results }

  const kp = vaultResolver.resolve(SERUM_WALLET)
  if (!kp) return { discovered: oos.length, results }

  for (const oo of oos) {
    const ood = Buffer.from(oo.account.data)
    const mPk = new PublicKey(ood.subarray(13, 45))
    const mInfo = await rpcRetry(() => conn.getAccountInfo(mPk, 'confirmed'), 'serum-mkt')
    if (!mInfo) continue
    const md = Buffer.from(mInfo.data)
    const baseMint = new PublicKey(md.subarray(53, 85))
    const quoteMint = new PublicKey(md.subarray(85, 117))
    const baseVault = new PublicKey(md.subarray(117, 149))
    const quoteVault = new PublicKey(md.subarray(165, 197))
    const evtQ = new PublicKey(md.subarray(253, 285))
    const bids = new PublicKey(md.subarray(285, 317))
    const asks = new PublicKey(md.subarray(317, 349))
    const nonceBuf = u64Le(md.readBigUInt64LE(45))
    const vaultSigner = PublicKey.createProgramAddressSync([mPk.toBuffer(), nonceBuf], SERUM_V3_PROGRAM)

    const eqInfo = await rpcRetry(() => conn.getAccountInfo(evtQ, 'confirmed'), 'serum-eq')
    if (!eqInfo) continue
    const eqd = Buffer.from(eqInfo.data)
    const head = eqd.readUInt32LE(13)
    const count = eqd.readUInt32LE(21)
    const capacity = Math.floor((eqd.length - 37) / 88)
    const eqOwners = new Map<string, PublicKey>([[oo.pubkey.toBase58(), oo.pubkey]])
    for (let k = 0; k < Math.min(count, 20); k++) {
      const idx = (head + k) % capacity
      const owner = new PublicKey(eqd.subarray(37 + idx * 88 + 48, 37 + idx * 88 + 80))
      eqOwners.set(owner.toBase58(), owner)
    }
    const sortedOos = [...eqOwners.values()].sort(cmpSerumU64x4)

    const burnBase = DEAD_BURN_MINTS.has(baseMint.toBase58())
    const seedB = `sb${oo.pubkey.toBase58().slice(0, 10)}`
    const baseDest = burnBase
      ? await PublicKey.createWithSeed(manager.publicKey, seedB, TOKEN_PROGRAM)
      : deriveAta(manager.publicKey, baseMint, TOKEN_PROGRAM)
    const quoteAta = deriveAta(manager.publicKey, quoteMint, TOKEN_PROGRAM)

    const ixs: TransactionInstruction[] = []
    for (let i = 0; i < 128; i++) {
      if (!(ood[109 + (i >> 3)]! & (1 << (i & 7)))) {
        const isBid = Boolean(ood[125 + (i >> 3)]! & (1 << (i & 7)))
        const idLo = ood.readBigUInt64LE(141 + i * 16)
        const idHi = ood.readBigUInt64LE(141 + i * 16 + 8)
        const data = Buffer.alloc(25)
        data[0] = 0
        data.writeUInt32LE(11, 1) // CancelOrderV2
        data.writeUInt32LE(isBid ? 0 : 1, 5)
        data.writeBigUInt64LE(idLo, 9)
        data.writeBigUInt64LE(idHi, 17)
        ixs.push(
          new TransactionInstruction({
            programId: SERUM_V3_PROGRAM,
            keys: [
              { pubkey: mPk, isSigner: false, isWritable: true },
              { pubkey: bids, isSigner: false, isWritable: true },
              { pubkey: asks, isSigner: false, isWritable: true },
              { pubkey: oo.pubkey, isSigner: false, isWritable: true },
              { pubkey: kp.publicKey, isSigner: true, isWritable: false },
              { pubkey: evtQ, isSigner: false, isWritable: true },
            ],
            data,
          }),
        )
      }
    }

    if (burnBase) {
      ixs.push(
        SystemProgram.createAccountWithSeed({
          fromPubkey: manager.publicKey,
          newAccountPubkey: baseDest,
          basePubkey: manager.publicKey,
          seed: seedB,
          lamports: rentTok,
          space: 165,
          programId: TOKEN_PROGRAM,
        }),
        createInitializeAccount3Instruction(baseDest, baseMint, manager.publicKey, TOKEN_PROGRAM),
      )
    } else {
      ixs.push(
        createAssociatedTokenAccountIdempotentInstruction(
          manager.publicKey,
          baseDest,
          manager.publicKey,
          baseMint,
          TOKEN_PROGRAM,
          ATA_PROGRAM,
        ),
      )
    }
    ixs.push(
      createAssociatedTokenAccountIdempotentInstruction(
        manager.publicKey,
        quoteAta,
        manager.publicKey,
        quoteMint,
        TOKEN_PROGRAM,
        ATA_PROGRAM,
      ),
      // ConsumeEvents (tag 3, limit=32)
      new TransactionInstruction({
        programId: SERUM_V3_PROGRAM,
        keys: [
          ...sortedOos.map((pk) => ({ pubkey: pk, isSigner: false, isWritable: true })),
          { pubkey: mPk, isSigner: false, isWritable: true },
          { pubkey: evtQ, isSigner: false, isWritable: true },
          { pubkey: baseDest, isSigner: false, isWritable: true },
          { pubkey: quoteAta, isSigner: false, isWritable: true },
        ],
        data: Buffer.from([0, 3, 0, 0, 0, 32, 0]),
      }),
      // SettleFunds (tag 5)
      new TransactionInstruction({
        programId: SERUM_V3_PROGRAM,
        keys: [
          { pubkey: mPk, isSigner: false, isWritable: true },
          { pubkey: oo.pubkey, isSigner: false, isWritable: true },
          { pubkey: kp.publicKey, isSigner: true, isWritable: false },
          { pubkey: baseVault, isSigner: false, isWritable: true },
          { pubkey: quoteVault, isSigner: false, isWritable: true },
          { pubkey: baseDest, isSigner: false, isWritable: true },
          { pubkey: quoteAta, isSigner: false, isWritable: true },
          { pubkey: vaultSigner, isSigner: false, isWritable: false },
          { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
          { pubkey: quoteAta, isSigner: false, isWritable: true },
        ],
        data: Buffer.from([0, 5, 0, 0, 0]),
      }),
    )

    if (burnBase) {
      const baseTotal = ood.readBigUInt64LE(85)
      if (baseTotal > 0n) ixs.push(createBurnInstruction(baseDest, baseMint, manager.publicKey, baseTotal, [], TOKEN_PROGRAM))
      ixs.push(createCloseAccountInstruction(baseDest, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM))
    }

    // CloseOpenOrders (tag 14 -> dest=331n)
    ixs.push(
      new TransactionInstruction({
        programId: SERUM_V3_PROGRAM,
        keys: [
          { pubkey: oo.pubkey, isSigner: false, isWritable: true },
          { pubkey: kp.publicKey, isSigner: true, isWritable: false },
          { pubkey: manager.publicKey, isSigner: false, isWritable: true },
          { pubkey: mPk, isSigner: false, isWritable: false },
        ],
        data: Buffer.from([0, 14, 0, 0, 0]),
      }),
    )

    results.push(
      await simulateAndMaybeExecuteTx({
        conn,
        manager,
        extraSigners: [kp],
        ixs,
        cuLimit: 280_000,
        lane: 'serum',
        label: `${SERUM_WALLET.slice(0, 8)}:${oo.pubkey.toBase58().slice(0, 8)}`,
        accountsClosed: [oo.pubkey.toBase58()],
        execute,
        extraNotes: `quoteFree=${round(Number(ood.readBigUInt64LE(93)) / 1e6, 4)} USDT + rent`,
      }),
    )
  }

  return { discovered: oos.length, results }
}

// ------------------------------------------------------------------- Lane B7: 2jNjkERK Orca Whirlpool E5qbHACC
async function runOrcaLane(
  conn: Connection,
  manager: Keypair,
  vaultResolver: ZeroLeakVaultResolver,
  execute: boolean,
  rentTok: number,
  planOnly: boolean,
): Promise<{ discovered: number; results: SimExecResult[] }> {
  const wPk = new PublicKey(ORCA_WALLET)
  const [o1, o2] = await Promise.all([
    rpcRetry(() => conn.getParsedTokenAccountsByOwner(wPk, { programId: TOKEN_PROGRAM }), 'orca-t1'),
    rpcRetry(() => conn.getParsedTokenAccountsByOwner(wPk, { programId: TOKEN_2022_PROGRAM }), 'orca-t2'),
  ])
  const nfts = [...o1.value, ...o2.value].filter(
    (a) => a.account.data.parsed.info.tokenAmount.amount === '1' && a.account.data.parsed.info.tokenAmount.decimals === 0,
  )
  const posPdas = nfts.map((n) => {
    const nftMint = new PublicKey(n.account.data.parsed.info.mint)
    const [posPk] = PublicKey.findProgramAddressSync([Buffer.from('position'), nftMint.toBuffer()], ORCA_WHIRLPOOL_PROGRAM)
    return { nftMint, nftAta: n.pubkey, nftProg: n.account.owner, posPk }
  })
  const posInfos = await fetchAccountsBatched(conn, posPdas.map((x) => x.posPk))
  const live = posPdas
    .map((x, i) => ({ ...x, posInfo: posInfos[i] }))
    .filter((x) => x.posInfo && x.posInfo.owner.equals(ORCA_WHIRLPOOL_PROGRAM))

  const results: SimExecResult[] = []
  if (planOnly) {
    for (const p of live) {
      log(`[PLAN][orca] ${ORCA_WALLET.slice(0, 8)} pos=${p.posPk.toBase58()}`)
    }
    return { discovered: live.length, results }
  }
  if (!live.length) return { discovered: 0, results }

  const kp = vaultResolver.resolve(ORCA_WALLET)
  if (!kp) return { discovered: live.length, results }

  for (const p of live) {
    const pd = Buffer.from(p.posInfo!.data)
    const wpPk = new PublicKey(pd.subarray(8, 40))
    const liq = u128Le(pd, 72)
    const tl = pd.readInt32LE(88)
    const tu = pd.readInt32LE(92)
    const wpInfo = await rpcRetry(() => conn.getAccountInfo(wpPk, 'confirmed'), 'orca-wp')
    if (!wpInfo) continue
    const wd = Buffer.from(wpInfo.data)
    const ts = wd.readUInt16LE(41)
    const mintA = new PublicKey(wd.subarray(101, 133))
    const vaultA = new PublicKey(wd.subarray(133, 165))
    const mintB = new PublicKey(wd.subarray(181, 213))
    const vaultB = new PublicKey(wd.subarray(213, 245))
    const [mAI, mBI] = await fetchAccountsBatched(conn, [mintA, mintB])
    if (!mAI || !mBI) continue
    const progA = mAI.owner
    const progB = mBI.owner

    const taStart = (t: number) => Math.floor(t / (ts * 88)) * ts * 88
    const taPda = (s: number) =>
      PublicKey.findProgramAddressSync([Buffer.from('tick_array'), wpPk.toBuffer(), Buffer.from(String(s))], ORCA_WHIRLPOOL_PROGRAM)[0]
    const taLo = taPda(taStart(tl))
    const taHi = taPda(taStart(tu))

    const burnA = DEAD_BURN_MINTS.has(mintA.toBase58()) && progA.equals(TOKEN_PROGRAM)
    const seedA = `oa${p.posPk.toBase58().slice(0, 10)}`
    const userA = burnA
      ? await PublicKey.createWithSeed(manager.publicKey, seedA, TOKEN_PROGRAM)
      : deriveAta(manager.publicKey, mintA, progA)
    const userB = deriveAta(manager.publicKey, mintB, progB)

    const decData = Buffer.alloc(41)
    DISC.orcaDecreaseLiqV2.copy(decData, 0)
    decData.writeBigUInt64LE(liq & ((1n << 64n) - 1n), 8)
    decData.writeBigUInt64LE(liq >> 64n, 16)
    const cfData = Buffer.alloc(9)
    DISC.orcaCollectFeesV2.copy(cfData, 0)

    const coreIxs: TransactionInstruction[] = [
      ...(burnA
        ? [
            SystemProgram.createAccountWithSeed({
              fromPubkey: manager.publicKey,
              newAccountPubkey: userA,
              basePubkey: manager.publicKey,
              seed: seedA,
              lamports: rentTok,
              space: 165,
              programId: TOKEN_PROGRAM,
            }),
            createInitializeAccount3Instruction(userA, mintA, manager.publicKey, TOKEN_PROGRAM),
          ]
        : [
            createAssociatedTokenAccountIdempotentInstruction(
              manager.publicKey,
              userA,
              manager.publicKey,
              mintA,
              progA,
              ATA_PROGRAM,
            ),
          ]),
      createAssociatedTokenAccountIdempotentInstruction(
        manager.publicKey,
        userB,
        manager.publicKey,
        mintB,
        progB,
        ATA_PROGRAM,
      ),
      ...(liq > 0n
        ? [
            new TransactionInstruction({
              programId: ORCA_WHIRLPOOL_PROGRAM,
              keys: [
                { pubkey: wpPk, isSigner: false, isWritable: true },
                { pubkey: progA, isSigner: false, isWritable: false },
                { pubkey: progB, isSigner: false, isWritable: false },
                { pubkey: MEMO_PROGRAM, isSigner: false, isWritable: false },
                { pubkey: kp.publicKey, isSigner: true, isWritable: false },
                { pubkey: p.posPk, isSigner: false, isWritable: true },
                { pubkey: p.nftAta, isSigner: false, isWritable: false },
                { pubkey: mintA, isSigner: false, isWritable: false },
                { pubkey: mintB, isSigner: false, isWritable: false },
                { pubkey: userA, isSigner: false, isWritable: true },
                { pubkey: userB, isSigner: false, isWritable: true },
                { pubkey: vaultA, isSigner: false, isWritable: true },
                { pubkey: vaultB, isSigner: false, isWritable: true },
                { pubkey: taLo, isSigner: false, isWritable: true },
                { pubkey: taHi, isSigner: false, isWritable: true },
              ],
              data: decData,
            }),
          ]
        : []),
      new TransactionInstruction({
        programId: ORCA_WHIRLPOOL_PROGRAM,
        keys: [
          { pubkey: wpPk, isSigner: false, isWritable: false },
          { pubkey: kp.publicKey, isSigner: true, isWritable: false },
          { pubkey: p.posPk, isSigner: false, isWritable: true },
          { pubkey: p.nftAta, isSigner: false, isWritable: false },
          { pubkey: mintA, isSigner: false, isWritable: false },
          { pubkey: mintB, isSigner: false, isWritable: false },
          { pubkey: userA, isSigner: false, isWritable: true },
          { pubkey: vaultA, isSigner: false, isWritable: true },
          { pubkey: userB, isSigner: false, isWritable: true },
          { pubkey: vaultB, isSigner: false, isWritable: true },
          { pubkey: progA, isSigner: false, isWritable: false },
          { pubkey: progB, isSigner: false, isWritable: false },
          { pubkey: MEMO_PROGRAM, isSigner: false, isWritable: false },
        ],
        data: cfData,
      }),
      new TransactionInstruction({
        programId: ORCA_WHIRLPOOL_PROGRAM,
        keys: [
          { pubkey: kp.publicKey, isSigner: true, isWritable: false },
          { pubkey: manager.publicKey, isSigner: false, isWritable: true },
          { pubkey: p.posPk, isSigner: false, isWritable: true },
          { pubkey: p.nftMint, isSigner: false, isWritable: true },
          { pubkey: p.nftAta, isSigner: false, isWritable: true },
          { pubkey: p.nftProg, isSigner: false, isWritable: false },
        ],
        data: p.nftProg.equals(TOKEN_2022_PROGRAM) ? DISC.orcaClosePosT22 : anchorDisc('close_position'),
      }),
    ]

    if (burnA) {
      const bh = await rpcRetry(() => conn.getLatestBlockhash('confirmed'), 'orca-probe-bh')
      const probeTx = new Transaction({ feePayer: manager.publicKey, recentBlockhash: bh.blockhash })
      probeTx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: 300_000 }), ...coreIxs)
      probeTx.sign(manager, kp)
      const probeSim = await rawRpc<{ value: { err: unknown; accounts?: Array<{ data: [string, string] } | null> } }>(
        'simulateTransaction',
        [
          probeTx.serialize().toString('base64'),
          {
            encoding: 'base64',
            sigVerify: true,
            replaceRecentBlockhash: false,
            commitment: 'confirmed',
            accounts: { encoding: 'base64', addresses: [userA.toBase58()] },
          },
        ],
      )
      if (!probeSim.value.err && probeSim.value.accounts?.[0]?.data?.[0]) {
        const gotA = Buffer.from(probeSim.value.accounts[0].data[0], 'base64').readBigUInt64LE(64)
        if (gotA > 0n) coreIxs.push(createBurnInstruction(userA, mintA, manager.publicKey, gotA, [], TOKEN_PROGRAM))
        coreIxs.push(createCloseAccountInstruction(userA, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM))
      }
    }

    results.push(
      await simulateAndMaybeExecuteTx({
        conn,
        manager,
        extraSigners: [kp],
        ixs: coreIxs,
        cuLimit: 320_000,
        lane: 'orca',
        label: `${ORCA_WALLET.slice(0, 8)}:${p.posPk.toBase58().slice(0, 8)}`,
        accountsClosed: [p.posPk.toBase58(), p.nftAta.toBase58()],
        execute,
        extraNotes: burnA ? `dead ${mintA.toBase58().slice(0, 6)} burned+closed + USDC + T22 pos rent` : 'USDC + rent',
      }),
    )
  }

  return { discovered: live.length, results }
}

// ------------------------------------------------------------------- main
async function main() {
  const cli = parseCliArgs()
  const conn = createConnection()
  const manager = loadManagerKeypair()
  const vaultResolver = new ZeroLeakVaultResolver()
  const planOnly = cli.mode === 'plan'

  const start331Lam = await rpcRetry(() => conn.getBalance(manager.publicKey, 'confirmed'), 'start331')
  const rentTok = await rpcRetry(() => conn.getMinimumBalanceForRentExemption(165), 'rentTok')

  log(
    `=== Wave 1B SBB Recovery Sweeper === mode=${cli.mode.toUpperCase()} execute=${cli.execute} ` +
      `lanes=[${[...cli.lanes].join(',')}] feePayer=${manager.publicKey.toBase58().slice(0, 8)} ` +
      `start331=${round(start331Lam / LAMPORTS_PER_SOL)} SOL splitRecipient=${PROCEEDS_SPLIT_RECIPIENT_STR.slice(0, 8)}`,
  )

  const allResults: SimExecResult[] = []
  const discoveredByLane: Record<string, number> = {}

  if (cli.lanes.has('mpl-auction')) {
    const r = await runMplAuctionLane(conn, manager, vaultResolver, cli.execute, rentTok, planOnly)
    discoveredByLane['mpl-auction'] = r.discovered
    allResults.push(...r.results)
  }
  if (cli.lanes.has('strata')) {
    const r = await runStrataLane(conn, manager, vaultResolver, cli.execute, rentTok, planOnly)
    discoveredByLane['strata'] = r.discovered
    allResults.push(...r.results)
  }
  if (cli.lanes.has('ah-bypass')) {
    const r = await runAhBypassLane(conn, manager, vaultResolver, cli.execute, planOnly)
    discoveredByLane['ah-bypass'] = r.discovered
    allResults.push(...r.results)
  }
  if (cli.lanes.has('dlmm')) {
    const r = await runDlmmLane(conn, manager, vaultResolver, cli.execute, rentTok, planOnly)
    discoveredByLane['dlmm'] = r.discovered
    allResults.push(...r.results)
  }
  if (cli.lanes.has('raydium-lock')) {
    const r = await runRaydiumLockLane(conn, manager, vaultResolver, cli.execute, rentTok, planOnly)
    discoveredByLane['raydium-lock'] = r.discovered
    allResults.push(...r.results)
  }
  if (cli.lanes.has('serum')) {
    const r = await runSerumLane(conn, manager, vaultResolver, cli.execute, rentTok, planOnly)
    discoveredByLane['serum'] = r.discovered
    allResults.push(...r.results)
  }
  if (cli.lanes.has('orca')) {
    const r = await runOrcaLane(conn, manager, vaultResolver, cli.execute, rentTok, planOnly)
    discoveredByLane['orca'] = r.discovered
    allResults.push(...r.results)
  }

  const simPassed = allResults.filter((r) => r.simOk)
  const simFailed = allResults.filter((r) => !r.simOk)
  const confirmed = allResults.filter((r) => r.executed)
  const totalSimNetLam = simPassed.reduce((s, r) => s + r.simDelta331Lamports, 0)
  const totalConfirmedLam = confirmed.reduce((s, r) => s + (r.confirmedDelta331Lamports ?? r.simDelta331Lamports), 0)

  let splitFlush: unknown = null
  if (cli.execute && !cli.skipFlush && confirmed.length > 0) {
    splitFlush = await flushCombinedProceedsSplits({
      conn,
      manager,
      dryRun: false,
      label: 'sbb-wave1b-flush',
    })
  }

  const end331Lam = await rpcRetry(() => conn.getBalance(manager.publicKey, 'confirmed'), 'end331')

  const summary = {
    ts: new Date().toISOString(),
    mode: cli.mode,
    execute: cli.execute,
    feePayer: manager.publicKey.toBase58(),
    start331Sol: round(start331Lam / LAMPORTS_PER_SOL),
    end331Sol: round(end331Lam / LAMPORTS_PER_SOL),
    discoveredByLane,
    txCounts: {
      total: allResults.length,
      simOk: simPassed.length,
      simFailed: simFailed.length,
      confirmed: confirmed.length,
    },
    totalSimNetSol: round(totalSimNetLam / LAMPORTS_PER_SOL),
    totalConfirmedNetSol: round(totalConfirmedLam / LAMPORTS_PER_SOL),
    maxAbsSignerDeltaLamports: Math.max(0, ...allResults.map((r) => Math.abs(r.simMaxSignerDeltaLamports))),
    splitFlush,
    results: allResults,
  }

  // ZERO DRY-RUN STATE MUTATION: only persist state file on LIVE execute!
  if (cli.execute) {
    writeJsonAtomic(SBB_WAVE1B_STATE_FILE, summary)
    log(`State persisted -> ${path.basename(SBB_WAVE1B_STATE_FILE)}`)
  } else {
    log(`DRY-RUN / PLAN complete: ZERO state/split files mutated!`)
  }

  log(
    `SUMMARY: simOk=${simPassed.length}/${allResults.length} simFailed=${simFailed.length} ` +
      `confirmed=${confirmed.length} simNet=+${summary.totalSimNetSol} SOL ` +
      `confirmedNet=+${summary.totalConfirmedNetSol} SOL maxSignerDelta=${summary.maxAbsSignerDeltaLamports} ` +
      `end331=${summary.end331Sol} SOL`,
  )

  if (simFailed.length > 0 && !cli.execute) {
    process.exitCode = 1
  }
}

if (import.meta.main) {
  main().catch((e) => {
    console.error('[42_sbb_recovery_wave1b] FATAL:', e instanceof Error ? e.message : String(e))
    process.exit(1)
  })
}
