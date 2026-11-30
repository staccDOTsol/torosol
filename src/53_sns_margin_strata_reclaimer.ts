#!/usr/bin/env bun
/**
 * 53_sns_margin_strata_reclaimer.ts — Non-Destructive Bonfida SNS Sub-Records,
 * Tensor TSwap Empty Margin, and Strata Bonding Curve Atomic Reclaimer (#675 / #677)
 *
 * Strictly NON-DESTRUCTIVE (zero NFT burns, zero `.sol` TLD domains, zero active-rig ATA touches):
 *   1. Bonfida SNS (`namesLPne`) zeroed non-`.sol` sub-records (11 accounts across 7 local signers):
 *      - Strictly EXCLUDES `H92Tpqm1` (VoIP record) & `BiXYdFLG` (`jrsfiend`) via hard blocklist
 *        AND live-verifies `parent !== SOL_TLD`, `class === SystemProgram`, and 100% zero payload bytes.
 *      - `DeleteNameRegistry(ix=3, refundTarget=331n)` reclaims 100% of rent straight to `331n`
 *        with `deltaOwner === 0` (100% hijack-safe even on nonce-hijacked / T22-mint owners).
 *      - Expected gross: +0.059306 SOL (~$4.25).
 *   2. Tensor TSwap (`TSWAPaqy`) empty MarginAccount (`3cqg34X2` owned by clean EOA `E5kD72fg`):
 *      - Strictly EXCLUDES hijacked `ERCHruns` (`89VB5U`) & `H8qoqXP2` (`BjNXgz`).
 *      - Live-verifies `poolsAttached === 0` and owner is clean SystemProgram EOA.
 *      - Atomic `TSWAP::closeMarginAccount` + `SystemProgram.transfer(owner -> 331n, lamports)` so `deltaOwner === 0`.
 *      - Expected gross: +0.001886 SOL (~$0.14).
 *   3. Strata Bonding Curve (`TBondmkC` `FycGgJeE`, `Gx4HcxPu` `6EXgXUUM`) 100% atomic drain + closure:
 *      - Uses TWO fresh ephemeral Keypair token accounts (`ephemUsdc`, `ephemWsol`, owned by `331n`)
 *        so `331n`'s canonical USDC and WSOL ATAs are NEVER touched.
 *      - Single atomic Solana `v1` tx: `updateTokenBondingV0` (0% royalties) -> `SPL::Burn` excess above
 *        `supplyFromBonding` -> `TBondmkC::sellV1` (reclaims 100% of `baseStorage` USDC = 0.654289 USDC!) ->
 *        `CloseAccount(SRC_ATA -> 331n)` -> `TBondmkC::closeTokenBondingV0(refund=331n)` (+0.006494 SOL
 *        curve + baseStorage rent!) -> `Orca::swapV2` on `SOL_USDC_ORACLE_POOL` (`Czfq3xZZ`, 0.04% fee)
 *        swapping `ephemUsdc -> ephemWsol` -> `CloseAccount(ephemUsdc & ephemWsol -> 331n)`.
 *      - Expected net: ~+0.0176 SOL (~$1.26) pure SOL to `331n` with `deltaGx4 === 0` and ALL 5 accounts closed!
 *
 * HARD FAIL-CLOSED GUARDRAILS:
 *   1. Default is strictly DRY_RUN=1. LIVE broadcast requires BOTH `DRY_RUN=0` AND `--execute`
 *      (and NO `--dry-run` / `--plan`). `--dry-run` or `DRY_RUN=1` ALWAYS overrides `--execute`.
 *   2. ZERO DRY-RUN STATE MUTATION: Never writes `state/sns_margin_strata_reclaimer_state.json`,
 *      `state/proceeds_split_sns_margin_strata.json`, or any lockfile under DRY_RUN=1 / --plan.
 *   3. STRICT OPSEC:
 *      - Loads vault keypairs strictly IN-MEMORY; NEVER prints, logs, or persists secrets or local paths.
 *      - Always uses `feePayer = 331n`, verified on Solana `v1` (`0x81`) wire header + local Ed25519 check.
 *      - Simulates EVERY tx with `sigVerify: true, replaceRecentBlockhash: false` inside a 5-attempt
 *        `preBefore === preAfter` bracket (hard-aborts `CONCURRENT_BALANCE_MOVED` on final retry).
 *      - Strict `val.accounts` non-null checks, `deltaSigners === 0` across ALL non-payer signers,
 *        `targetsClosed === true` across ALL closed accounts, `post331 >= 0.25 SOL`, `simDelta331 > 0`.
 *      - Live confirmation via `confirmByPolling(..., lastValidBlockHeight, 90_000, Buffer.from(rawBytes))`
 *        + strict `conf.err === null` gate, exact bracket-verified `BigInt(simDelta331)` ->
 *        `lib_proceeds_split.ts` v2 (`>= $1.10` Swig floor -> `Fy61NW`), and `BigInt`-safe `writeJsonAtomic`.
 *
 * Usage:
 *   DRY_RUN=1 bun run src/53_sns_margin_strata_reclaimer.ts --plan
 *   DRY_RUN=1 bun run src/53_sns_margin_strata_reclaimer.ts
 *   DRY_RUN=0 bun run src/53_sns_margin_strata_reclaimer.ts --execute
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  SYSVAR_CLOCK_PUBKEY,
  TransactionInstruction,
} from '@solana/web3.js'
import {
  loadManagerKeypair,
  RPC_URL,
  SOL_USDC_ORACLE_POOL,
  STATE_DIR,
  TOKEN_PROGRAM,
  USDC_MINT,
  WSOL_MINT,
} from './config'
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
import {
  deriveOraclePda,
  deriveTickArrayPda,
  getStartTickIndex,
  ixSwapV2,
  parseWhirlpool,
  sqrtPriceX64ToPrice,
} from './whirlpool'

// ------------------------------------------------------------------- Constants & Program IDs
export const SNS_MARGIN_STRATA_STATE_FILE = path.join(STATE_DIR, 'sns_margin_strata_reclaimer_state.json')
export const MAX_V1_BYTES = 3_950
export const MIN_POST_331_LAMPORTS = 250_000_000n // Strictly keep 331n >= 0.25 SOL
export const DEFAULT_V1_PRIO_FEE_LAMPORTS = Number(process.env.SNS53_PRIO_FEE_LAMPORTS ?? '5000')

const SYSTEM_PROG_STR = SystemProgram.programId.toBase58()
const BONFIDA_SNS_PROGRAM = new PublicKey('namesLPneVptA9Z5rqUDD9tMTWEJwofgaYwp8cawRkX')
const SOL_TLD_PARENT = new PublicKey('58PwtjSDuFHuUkYjH9BYnnQKHfwo9reZhC2zMJv9JPkx')

const TENSOR_TSWAP_PROGRAM = new PublicKey('TSWAPaqyCSx2KABk68Shruf4rp7CxcNi8hAsbdwmHbN')
const [TSWAP_PDA] = PublicKey.findProgramAddressSync([], TENSOR_TSWAP_PROGRAM)
const TSWAP_CLOSE_MARGIN_DISC = Buffer.from('69d729efa6cf0167', 'hex')

const STRATA_BONDING_PROGRAM = new PublicKey('TBondmkCYxaPCKG4CHYfVTcwQ8on31xnJrPzk8F8WsS')
const STRATA_PROGRAM_STATE = new PublicKey('ALPLjzXKSeGBTxv8t4BweeyjeK1U4nDm8VfkXm1TWyGg')
const STRATA_UPDATE_BONDING_DISC = Buffer.from('0ab5534a7cd37b30', 'hex')
const STRATA_SELL_V1_DISC = Buffer.from('1381ec1f63d413d0', 'hex')
const STRATA_CLOSE_BONDING_DISC = Buffer.from('a05e9f4ac16b7aa8', 'hex')

const ORCA_MAX_SQRT_PRICE = 79226673515401279992447579055n
const SPL_TOKEN_ACCOUNT_SIZE = 165

const VAULT_FILENAMES = [
  'local_vault.json',
  'gmail_vault.json',
  'gdrive_vault.json',
  'gdrive_ft_vault.json',
  'blindspot_vault.json',
  'local_p2_vault.json',
  'gmail_p2_vault.json',
] as const

// Hard OPSEC / preservation blocklists
const FORBIDDEN_SNS_ACCOUNTS = new Set<string>([
  'H92Tpqm1A1BwRNxvpBLKYvAqyTSy5nogPetuXX36UpjU', // VoIP SIP record (+8835200...)
  'BiXYdFLGki6sC8j3QEkDuRx1pjDQV5juPXzVe79Dxp1V', // jrsfiend record
])

const FORBIDDEN_HIJACKED_MARGIN_ACCOUNTS = new Set<string>([
  'ERCHrunsNX3Ek428XWXcMcDFyZ2MtuoMjoXUMjBm3Xqs', // 89VB5Umv nonce-hijacked
  'H8qoqXP2C3DRAnXYgZ9wKk3PFNbJ8Qx4gsPW8wbzp9oC', // BjNXgzwa nonce-hijacked
])
const FORBIDDEN_HIJACKED_PREFIXES = [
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
  'BjNXgz',
] as const

// 11 live-verified zeroed non-`.sol` Bonfida SNS sub-records (children ordered BEFORE parents!)
const ZEROED_SNS_TARGETS: readonly { account: string; expectedOwner: string }[] = [
  { account: 'B6g2TjGkhhmDG88yssCtYAXEnktt4UbL4y5esPu4HAca', expectedOwner: 'F9fER1Cb8hmjapWGZDukzcEYshAUDbSFpbXkj9QuBaQj' },
  { account: 'AE34cDJc2Gh3c4XhLH9RUssd9xKav4e5WRz8yctVdFgW', expectedOwner: '9jLcDLWy9NcdHr9TtTpVQhB5MEbywQCKEa3VzYSfN2ve' },
  { account: 'AdZQB6keuZkT96py9ZJ51Wq9H7zRE3Mzg5fsV7HYHhdw', expectedOwner: '9jLcDLWy9NcdHr9TtTpVQhB5MEbywQCKEa3VzYSfN2ve' },
  { account: '4A3Yt6zdBjtEwmrzrZKii6Jv4yVQUtox2et1HtYynaKG', expectedOwner: 'F9Z3JWZhBmChENpmg96y7q6YBzu4eky9EYDByDzHPdbS' },
  { account: 'GJTZJ1UDAG88GuWHn3DAb5RbjHxSMC55CZL5unUxEC8C', expectedOwner: '89VB5UmvopuCFmp5Mf8YPX28fGvvqn79afCgouQuPyhY' },
  { account: '3Fsa2bgX4SyDMBqowTYk6Mf4gouNLouhbBSAhcP2xS2p', expectedOwner: '99VXriv7RXJSypeJDBQtGRsak1n5o2NBzbtMXhHW2RNG' },
  { account: '67kmjxudWRmhmq2eZWp8pNFqrggRYr4e34qz1bgWLsQN', expectedOwner: '99VXriv7RXJSypeJDBQtGRsak1n5o2NBzbtMXhHW2RNG' },
  { account: 'DVpzAQDczeuu1hAapRuB1hb3zLuqVhU6AfH2egbDEtmt', expectedOwner: 'AwC5ssyGQfaZg34emRP94fK7UWycvCVsFJmRLzvLR8p6' },
  { account: 'EgnJ4iAZyWefR3XbprRjJmUvZkgdyadxjs7FDoV5FHun', expectedOwner: 'AwC5ssyGQfaZg34emRP94fK7UWycvCVsFJmRLzvLR8p6' },
  // Child `8jpaVdna` (parent=HwoY7wiX) strictly BEFORE parent `HwoY7wiX`!
  { account: '8jpaVdnaudjWHs3m1Arg51zBvgATuEFeFavyKf49hhAM', expectedOwner: 'GCbkDHcTAXWPG8E1TZx775gLbkekQL9pd7eEEiF1fRoQ' },
  { account: 'HwoY7wiXecxcx3h27kT6n2zmBWu5SS33FPSgRwTXc4PS', expectedOwner: 'GCbkDHcTAXWPG8E1TZx775gLbkekQL9pd7eEEiF1fRoQ' },
]

// 1 clean-EOA empty Tensor TSwap Margin account
const CLEAN_TSWAP_MARGIN = {
  account: '3cqg34X2CeosU9ssEKfDVpAYzgJtaANKC8y6GMyLYLTb',
  expectedOwner: 'E5kD72fg28dcyNmxJNUzEJeDqccQnGWEtYH8aQUUNhXP',
}

// 1 Strata Bonding Curve owned by clean EOA Gx4HcxPu
const STRATA_TARGET = {
  owner: 'Gx4HcxPuayBJMJ215K6YoJ9DDeVx7amsbV4aZaJ2V2dd',
  tokenBonding: 'FycGgJeEZuq6aryeyAGGMuoxv2JvqBstPk6d7p2y3Z6P',
  srcAta: '5DFHbuEcHQsPmk2t845E8rSf5FRaX6L913uKA3SxXh8y',
  targetMint: '6EXgXUUMsEL6VxvY5Tf2XY2FsESWJf7NVXipeRLspYWD',
}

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
          const kp =
            raw.length === 64
              ? Keypair.fromSecretKey(raw)
              : raw.length === 32
                ? Keypair.fromSeed(raw)
                : null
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
          for (const m of txt.matchAll(
            /(?<![1-9A-HJ-NP-Za-km-z])[1-9A-HJ-NP-Za-km-z]{85,90}(?![1-9A-HJ-NP-Za-km-z])/g,
          )) {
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

// ------------------------------------------------------------------- Low-Level Helpers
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

// ------------------------------------------------------------------- Instruction Builders
function ixDeleteNameRegistry(nameAccount: PublicKey, nameOwner: PublicKey, refundTarget: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: BONFIDA_SNS_PROGRAM,
    keys: [
      { pubkey: nameAccount, isSigner: false, isWritable: true },
      { pubkey: nameOwner, isSigner: true, isWritable: false },
      { pubkey: refundTarget, isSigner: false, isWritable: true },
    ],
    data: Buffer.from([3]), // NameRegistryInstruction::Delete = 3
  })
}

function ixTswapCloseMargin(marginAccount: PublicKey, owner: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: TENSOR_TSWAP_PROGRAM,
    keys: [
      { pubkey: TSWAP_PDA, isSigner: false, isWritable: false },
      { pubkey: marginAccount, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: true, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: TSWAP_CLOSE_MARGIN_DISC,
  })
}

function ixSplInitializeAccount3(account: PublicKey, mint: PublicKey, owner: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: TOKEN_PROGRAM,
    keys: [
      { pubkey: account, isSigner: false, isWritable: true },
      { pubkey: mint, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([Buffer.from([18]), owner.toBuffer()]),
  })
}

function ixSplBurn(account: PublicKey, mint: PublicKey, authority: PublicKey, amount: bigint): TransactionInstruction {
  const data = Buffer.alloc(9)
  data[0] = 8
  data.writeBigUInt64LE(amount, 1)
  return new TransactionInstruction({
    programId: TOKEN_PROGRAM,
    keys: [
      { pubkey: account, isSigner: false, isWritable: true },
      { pubkey: mint, isSigner: false, isWritable: true },
      { pubkey: authority, isSigner: true, isWritable: false },
    ],
    data,
  })
}

function ixSplCloseAccount(account: PublicKey, destination: PublicKey, authority: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: TOKEN_PROGRAM,
    keys: [
      { pubkey: account, isSigner: false, isWritable: true },
      { pubkey: destination, isSigner: false, isWritable: true },
      { pubkey: authority, isSigner: true, isWritable: false },
    ],
    data: Buffer.from([9]),
  })
}

// ------------------------------------------------------------------- Planners
export interface PlannedV1Tx {
  lane: 'sns' | 'tswap_margin' | 'strata'
  label: string
  wallet: string
  signerKps: Keypair[]
  itemCount: number
  expectedGrossLamports: number
  cuLimit: number
  ixs: TransactionInstruction[]
  closedTargetPks: PublicKey[]
}

export interface ExecutedV1Receipt {
  lane: 'sns' | 'tswap_margin' | 'strata'
  label: string
  wallet: string
  itemCount: number
  dryRun: boolean
  status: 'SIM_OK' | 'CONFIRMED' | 'FAILED'
  txBytes: number
  cu: number
  sigVerify: true
  replaceRecentBlockhash: false
  expectedGrossSol: number
  simDelta331Lamports: number
  simDelta331Sol: number
  simDeltaSignersLamports: number
  targetsClosed: boolean
  sig: string | null
  error?: string
}

async function planBonfidaSns(
  conn: Connection,
  manager: Keypair,
  resolver: ZeroLeakVaultResolver,
): Promise<PlannedV1Tx[]> {
  const pks = ZEROED_SNS_TARGETS.map((t) => new PublicKey(t.account))
  const infos = await getMultipleAccountsRetry(conn, pks)
  const byOwner = new Map<string, Array<{ pk: PublicKey; lamports: number }>>()

  ZEROED_SNS_TARGETS.forEach((target, idx) => {
    if (FORBIDDEN_SNS_ACCOUNTS.has(target.account)) {
      throw new Error(`OPSEC BLOCKLIST VIOLATION: forbidden SNS record ${target.account.slice(0, 8)}`)
    }
    const acc = infos[idx]
    if (!acc || acc.lamports === 0) return // Already closed (idempotent)
    if (!acc.owner.equals(BONFIDA_SNS_PROGRAM) || acc.data.length < 96) return

    const parent = new PublicKey(acc.data.subarray(0, 32))
    const owner = new PublicKey(acc.data.subarray(32, 64))
    const nameClass = new PublicKey(acc.data.subarray(64, 96))
    const payload = acc.data.subarray(96)

    // Hard safety gates: NEVER delete top-level `.sol` domains, non-system-class records, or non-zero payloads!
    if (parent.equals(SOL_TLD_PARENT)) {
      throw new Error(`SNS SAFETY ABORT: ${target.account.slice(0, 8)} is a top-level .sol domain`)
    }
    if (!nameClass.equals(SystemProgram.programId)) {
      throw new Error(`SNS SAFETY ABORT: ${target.account.slice(0, 8)} has non-zero class ${nameClass.toBase58().slice(0, 8)}`)
    }
    if (payload.some((b) => b !== 0)) {
      throw new Error(`SNS SAFETY ABORT: ${target.account.slice(0, 8)} has non-zero payload bytes`)
    }
    const ownerStr = owner.toBase58()
    if (ownerStr !== target.expectedOwner) {
      throw new Error(`SNS OWNER MISMATCH: ${target.account.slice(0, 8)} owner=${ownerStr.slice(0, 8)}`)
    }
    if (!resolver.resolve(ownerStr)) {
      throw new Error(`SNS MISSING SIGNER: cannot resolve vault keypair for ${ownerStr.slice(0, 8)}`)
    }

    const list = byOwner.get(ownerStr) ?? []
    list.push({ pk: pks[idx]!, lamports: acc.lamports })
    byOwner.set(ownerStr, list)
  })

  const plans: PlannedV1Tx[] = []
  const sortedOwners = Array.from(byOwner.entries()).sort(
    (a, b) => b[1].reduce((s, x) => s + x.lamports, 0) - a[1].reduce((s, x) => s + x.lamports, 0),
  )

  for (const [ownerStr, items] of sortedOwners) {
    const kp = resolver.resolve(ownerStr)!
    const gross = items.reduce((s, x) => s + x.lamports, 0)
    plans.push({
      lane: 'sns',
      label: `sns:${ownerStr.slice(0, 6)}(${items.length}x)`,
      wallet: ownerStr,
      signerKps: [kp],
      itemCount: items.length,
      expectedGrossLamports: gross,
      cuLimit: 15_000 + items.length * 10_000,
      ixs: items.map((x) => ixDeleteNameRegistry(x.pk, kp.publicKey, manager.publicKey)),
      closedTargetPks: items.map((x) => x.pk),
    })
  }
  return plans
}

async function planTensorMargin(
  conn: Connection,
  manager: Keypair,
  resolver: ZeroLeakVaultResolver,
): Promise<PlannedV1Tx[]> {
  if (FORBIDDEN_HIJACKED_MARGIN_ACCOUNTS.has(CLEAN_TSWAP_MARGIN.account)) {
    throw new Error(`OPSEC BLOCKLIST VIOLATION: forbidden margin ${CLEAN_TSWAP_MARGIN.account.slice(0, 8)}`)
  }
  if (FORBIDDEN_HIJACKED_PREFIXES.some((p) => CLEAN_TSWAP_MARGIN.expectedOwner.startsWith(p))) {
    throw new Error(`OPSEC BLOCKLIST VIOLATION: hijacked margin owner ${CLEAN_TSWAP_MARGIN.expectedOwner.slice(0, 8)}`)
  }

  const marginPk = new PublicKey(CLEAN_TSWAP_MARGIN.account)
  const ownerPk = new PublicKey(CLEAN_TSWAP_MARGIN.expectedOwner)
  const [marginAcc, ownerAcc] = await getMultipleAccountsRetry(conn, [marginPk, ownerPk])

  if (!marginAcc || marginAcc.lamports === 0) return [] // Already closed (idempotent)
  if (!marginAcc.owner.equals(TENSOR_TSWAP_PROGRAM) || marginAcc.data.length < 79) return []

  const decodedOwner = new PublicKey(marginAcc.data.subarray(8, 40))
  const poolsAttached = marginAcc.data.readUInt32LE(75)
  if (!decodedOwner.equals(ownerPk)) {
    throw new Error(`MARGIN OWNER MISMATCH: ${decodedOwner.toBase58().slice(0, 8)}`)
  }
  if (poolsAttached !== 0) {
    throw new Error(`MARGIN NOT EMPTY: poolsAttached=${poolsAttached}`)
  }
  // Strictly verify owner is clean SystemProgram EOA (NEVER a nonce-hijacked account!)
  if (ownerAcc && (!ownerAcc.owner.equals(SystemProgram.programId) || ownerAcc.data.length !== 0)) {
    throw new Error(`MARGIN OWNER NON-EOA ABORT: ${ownerPk.toBase58().slice(0, 8)}`)
  }

  const kp = resolver.resolve(CLEAN_TSWAP_MARGIN.expectedOwner)
  if (!kp) throw new Error(`MARGIN MISSING SIGNER: ${CLEAN_TSWAP_MARGIN.expectedOwner.slice(0, 8)}`)

  return [
    {
      lane: 'tswap_margin',
      label: `tswap-margin:${CLEAN_TSWAP_MARGIN.expectedOwner.slice(0, 6)}(1x)`,
      wallet: CLEAN_TSWAP_MARGIN.expectedOwner,
      signerKps: [kp],
      itemCount: 1,
      expectedGrossLamports: marginAcc.lamports,
      cuLimit: 30_000,
      ixs: [
        ixTswapCloseMargin(marginPk, kp.publicKey),
        SystemProgram.transfer({
          fromPubkey: kp.publicKey,
          toPubkey: manager.publicKey,
          lamports: marginAcc.lamports,
        }),
      ],
      closedTargetPks: [marginPk],
    },
  ]
}

interface ParsedTokenBondingV0 {
  baseMint: PublicKey
  targetMint: PublicKey
  generalAuthority: PublicKey | null
  baseStorage: PublicKey
  curve: PublicKey
  sellFrozen: boolean
  supplyFromBonding: bigint
}

function decodeTokenBondingV0(data: Buffer): ParsedTokenBondingV0 {
  let off = 8
  const readPk = () => {
    const p = new PublicKey(data.subarray(off, off + 32))
    off += 32
    return p
  }
  const readOptPk = () => (data[off++] === 1 ? readPk() : null)
  const baseMint = readPk()
  const targetMint = readPk()
  const generalAuthority = readOptPk()
  readOptPk() // reserveAuthority
  readOptPk() // curveAuthority
  const baseStorage = readPk()
  readPk() // buyBaseRoyalties
  readPk() // buyTargetRoyalties
  readPk() // sellBaseRoyalties
  readPk() // sellTargetRoyalties
  off += 16 // 4x u32 royalty percentages
  const curve = readPk()
  if (data[off++] === 1) off += 8 // mintCap
  if (data[off++] === 1) off += 8 // purchaseCap
  off += 8 // goLiveUnixTime
  if (data[off++] === 1) off += 8 // freezeBuyUnixTime
  off += 8 // createdAtUnixTime
  off += 1 // buyFrozen
  const sellFrozen = data[off++] === 1
  off += 2 // index u16
  off += 3 // bumpSeed, baseStorageBumpSeed, targetMintAuthorityBumpSeed
  if (data[off++] === 1) off += 1 // baseStorageAuthorityBumpSeed
  off += 8 // reserveBalanceFromBonding
  const supplyFromBonding = data.readBigUInt64LE(off)
  return { baseMint, targetMint, generalAuthority, baseStorage, curve, sellFrozen, supplyFromBonding }
}

async function planStrataCurveDrain(
  conn: Connection,
  manager: Keypair,
  resolver: ZeroLeakVaultResolver,
): Promise<PlannedV1Tx[]> {
  if (FORBIDDEN_HIJACKED_PREFIXES.some((p) => STRATA_TARGET.owner.startsWith(p))) {
    throw new Error(`OPSEC BLOCKLIST VIOLATION: hijacked Strata owner`)
  }
  const ownerPk = new PublicKey(STRATA_TARGET.owner)
  const tbPk = new PublicKey(STRATA_TARGET.tokenBonding)
  const srcAtaPk = new PublicKey(STRATA_TARGET.srcAta)
  const targetMintPk = new PublicKey(STRATA_TARGET.targetMint)

  const [ownerAcc, tbAcc, srcAcc, oracleAcc] = await getMultipleAccountsRetry(conn, [
    ownerPk,
    tbPk,
    srcAtaPk,
    SOL_USDC_ORACLE_POOL,
  ])

  if (!tbAcc && !srcAcc) return [] // Already closed (idempotent)
  if (!tbAcc || !srcAcc) {
    log(`[53_sns] Strata partial state (tb=${!!tbAcc} src=${!!srcAcc}); skipping`)
    return []
  }
  if (!tbAcc.owner.equals(STRATA_BONDING_PROGRAM)) return []
  if (ownerAcc && (!ownerAcc.owner.equals(SystemProgram.programId) || ownerAcc.data.length !== 0)) {
    throw new Error(`STRATA OWNER NON-EOA ABORT: ${ownerPk.toBase58().slice(0, 8)}`)
  }
  if (!oracleAcc) throw new Error('SOL_USDC_ORACLE_POOL missing')

  const tb = decodeTokenBondingV0(tbAcc.data)
  if (!tb.generalAuthority || !tb.generalAuthority.equals(ownerPk)) {
    throw new Error('STRATA GENERAL AUTHORITY MISMATCH')
  }
  if (!tb.baseMint.equals(USDC_MINT) || !tb.targetMint.equals(targetMintPk)) {
    throw new Error('STRATA MINT MISMATCH')
  }
  if (tb.sellFrozen) throw new Error('STRATA SELL FROZEN')

  const [bsAcc] = await getMultipleAccountsRetry(conn, [tb.baseStorage])
  if (!bsAcc || bsAcc.data.length < 72) throw new Error('STRATA BASE STORAGE MISSING')

  const srcBal = srcAcc.data.readBigUInt64LE(64)
  const bsUsdcAmt = bsAcc.data.readBigUInt64LE(64)
  if (srcBal < tb.supplyFromBonding || bsUsdcAmt === 0n) {
    log(`[53_sns] Strata insufficient balance/reserve (src=${srcBal} sup=${tb.supplyFromBonding} usdc=${bsUsdcAmt}); skipping`)
    return []
  }

  const kp = resolver.resolve(STRATA_TARGET.owner)
  if (!kp) throw new Error(`STRATA MISSING SIGNER: ${STRATA_TARGET.owner.slice(0, 8)}`)

  // Parse live Orca SOL/USDC oracle pool (SOL=A, USDC=B) for direct atomic USDC -> SOL swap
  const wp = parseWhirlpool(oracleAcc.data)
  if (!wp.tokenMintA.equals(WSOL_MINT) || !wp.tokenMintB.equals(USDC_MINT)) {
    throw new Error('ORCA ORACLE POOL MINT ORDER MISMATCH')
  }
  const solUsd = sqrtPriceX64ToPrice(wp.sqrtPrice, 9, 6)
  if (!(solUsd > 5 && solUsd < 10_000)) {
    throw new Error(`ORCA ORACLE SANITY FAIL: solUsd=${solUsd}`)
  }
  const expectedSwapLamports = Math.floor((Number(bsUsdcAmt) / 1e6 / solUsd) * LAMPORTS_PER_SOL)
  const minSwapLamports = BigInt(Math.floor(expectedSwapLamports * 0.98)) // 2% slippage protection

  const ta0 = deriveTickArrayPda(SOL_USDC_ORACLE_POOL, getStartTickIndex(wp.tickCurrentIndex, wp.tickSpacing, 0))
  const ta1 = deriveTickArrayPda(SOL_USDC_ORACLE_POOL, getStartTickIndex(wp.tickCurrentIndex, wp.tickSpacing, 1))
  const ta2 = deriveTickArrayPda(SOL_USDC_ORACLE_POOL, getStartTickIndex(wp.tickCurrentIndex, wp.tickSpacing, 2))
  const oraclePda = deriveOraclePda(SOL_USDC_ORACLE_POOL)

  // TWO fresh ephemeral Keypair token accounts (NEVER touches 331n canonical USDC or WSOL ATAs!)
  const ephemUsdc = Keypair.generate()
  const ephemWsol = Keypair.generate()
  const rentTok = await conn.getMinimumBalanceForRentExemption(SPL_TOKEN_ACCOUNT_SIZE, 'confirmed')

  // updateTokenBondingV0: generalAuthority=Some(Gx4), all 4 royalties=0, buyFrozen=true
  const updData = Buffer.alloc(58)
  STRATA_UPDATE_BONDING_DISC.copy(updData, 0)
  updData[8] = 1
  ownerPk.toBuffer().copy(updData, 9)
  updData[57] = 1
  const ixUpdateBonding = new TransactionInstruction({
    programId: STRATA_BONDING_PROGRAM,
    keys: [
      { pubkey: tbPk, isSigner: false, isWritable: true },
      { pubkey: ownerPk, isSigner: true, isWritable: false },
      { pubkey: USDC_MINT, isSigner: false, isWritable: false },
      { pubkey: targetMintPk, isSigner: false, isWritable: false },
      { pubkey: ephemUsdc.publicKey, isSigner: false, isWritable: false },
      { pubkey: srcAtaPk, isSigner: false, isWritable: false },
      { pubkey: ephemUsdc.publicKey, isSigner: false, isWritable: false },
      { pubkey: srcAtaPk, isSigner: false, isWritable: false },
    ],
    data: updData,
  })

  // sellV1(targetAmount = supplyFromBonding, minimumPrice = bsUsdcAmt) -> 100% of USDC to ephemUsdc!
  const sellData = Buffer.alloc(24)
  STRATA_SELL_V1_DISC.copy(sellData, 0)
  sellData.writeBigUInt64LE(tb.supplyFromBonding, 8)
  sellData.writeBigUInt64LE(bsUsdcAmt, 16)
  const ixSellV1 = new TransactionInstruction({
    programId: STRATA_BONDING_PROGRAM,
    keys: [
      { pubkey: tbPk, isSigner: false, isWritable: true },
      { pubkey: tb.curve, isSigner: false, isWritable: false },
      { pubkey: USDC_MINT, isSigner: false, isWritable: false },
      { pubkey: targetMintPk, isSigner: false, isWritable: true },
      { pubkey: tb.baseStorage, isSigner: false, isWritable: true },
      { pubkey: ephemUsdc.publicKey, isSigner: false, isWritable: true },
      { pubkey: srcAtaPk, isSigner: false, isWritable: true },
      { pubkey: ownerPk, isSigner: true, isWritable: false },
      { pubkey: srcAtaPk, isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: STRATA_PROGRAM_STATE, isSigner: false, isWritable: false },
      { pubkey: ephemUsdc.publicKey, isSigner: false, isWritable: true },
    ],
    data: sellData,
  })

  // closeTokenBondingV0(refund = 331n) -> closes TokenBondingV0 + baseStorage straight to 331n!
  const ixCloseBonding = new TransactionInstruction({
    programId: STRATA_BONDING_PROGRAM,
    keys: [
      { pubkey: manager.publicKey, isSigner: false, isWritable: true },
      { pubkey: tbPk, isSigner: false, isWritable: true },
      { pubkey: ownerPk, isSigner: true, isWritable: false },
      { pubkey: targetMintPk, isSigner: false, isWritable: true },
      { pubkey: tb.baseStorage, isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
    ],
    data: STRATA_CLOSE_BONDING_DISC,
  })

  // Direct Orca SwapV2 (USDC -> WSOL on canonical Czfq3xZZ, 0.04% fee, zero Jupiter/ALT dependency)
  const ixOrcaSwapUsdcToSol = ixSwapV2({
    tokenProgramA: TOKEN_PROGRAM,
    tokenProgramB: TOKEN_PROGRAM,
    tokenAuthority: manager.publicKey,
    whirlpool: SOL_USDC_ORACLE_POOL,
    tokenMintA: WSOL_MINT,
    tokenMintB: USDC_MINT,
    tokenOwnerAccountA: ephemWsol.publicKey,
    tokenVaultA: wp.tokenVaultA,
    tokenOwnerAccountB: ephemUsdc.publicKey,
    tokenVaultB: wp.tokenVaultB,
    tickArray0: ta0,
    tickArray1: ta1,
    tickArray2: ta2,
    oracle: oraclePda,
    amount: bsUsdcAmt,
    otherAmountThreshold: minSwapLamports,
    sqrtPriceLimit: ORCA_MAX_SQRT_PRICE,
    amountSpecifiedIsInput: true,
    aToB: false, // B (USDC) -> A (WSOL)
  })

  const ixs: TransactionInstruction[] = [
    SystemProgram.createAccount({
      fromPubkey: manager.publicKey,
      newAccountPubkey: ephemUsdc.publicKey,
      lamports: rentTok,
      space: SPL_TOKEN_ACCOUNT_SIZE,
      programId: TOKEN_PROGRAM,
    }),
    ixSplInitializeAccount3(ephemUsdc.publicKey, USDC_MINT, manager.publicKey),
    SystemProgram.createAccount({
      fromPubkey: manager.publicKey,
      newAccountPubkey: ephemWsol.publicKey,
      lamports: rentTok,
      space: SPL_TOKEN_ACCOUNT_SIZE,
      programId: TOKEN_PROGRAM,
    }),
    ixSplInitializeAccount3(ephemWsol.publicKey, WSOL_MINT, manager.publicKey),
    ixUpdateBonding,
  ]
  const excess = srcBal - tb.supplyFromBonding
  if (excess > 0n) {
    ixs.push(ixSplBurn(srcAtaPk, targetMintPk, ownerPk, excess))
  }
  ixs.push(
    ixSellV1,
    ixSplCloseAccount(srcAtaPk, manager.publicKey, ownerPk),
    ixCloseBonding,
    ixOrcaSwapUsdcToSol,
    ixSplCloseAccount(ephemUsdc.publicKey, manager.publicKey, manager.publicKey),
    ixSplCloseAccount(ephemWsol.publicKey, manager.publicKey, manager.publicKey),
  )

  const expectedGross = srcAcc.lamports + tbAcc.lamports + bsAcc.lamports + expectedSwapLamports
  return [
    {
      lane: 'strata',
      label: `strata:${STRATA_TARGET.owner.slice(0, 6)}(6EXg+curve+orca)`,
      wallet: STRATA_TARGET.owner,
      signerKps: [kp, ephemUsdc, ephemWsol],
      itemCount: 3, // srcAta + tokenBonding + baseStorage + USDC swap
      expectedGrossLamports: expectedGross,
      cuLimit: 240_000,
      ixs,
      closedTargetPks: [srcAtaPk, tbPk, tb.baseStorage, ephemUsdc.publicKey, ephemWsol.publicKey],
    },
  ]
}

// ------------------------------------------------------------------- v1 Sim + Live Executor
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
  // Inspect 100% of closedTargetPks (all <= 5 per tx) — zero slicing!
  const inspectTargets = plan.closedTargetPks
  const inspectPks = [manager.publicKey, ...nonPayerSigners.map((k) => k.publicKey), ...inspectTargets]
  const inspectAddrs = inspectPks.map((p) => p.toBase58())

  let rawBytes!: Uint8Array
  let txBase64 = ''
  let lastValidBlockHeight = 0
  let simUnits = 0
  let simDelta331 = 0
  let targetsClosed = true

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

    const preBefore = await getMultipleAccountsRetry(conn, inspectPks.slice(0, 1 + nonPayerSigners.length))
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

    const preAfter = await getMultipleAccountsRetry(conn, inspectPks.slice(0, 1 + nonPayerSigners.length))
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
        itemCount: plan.itemCount,
        dryRun: !execute,
        status: 'FAILED',
        txBytes: rawBytes.length,
        cu: simUnits,
        sigVerify: true,
        replaceRecentBlockhash: false,
        expectedGrossSol: round(plan.expectedGrossLamports / LAMPORTS_PER_SOL, 6),
        simDelta331Lamports: 0,
        simDelta331Sol: 0,
        simDeltaSignersLamports: 0,
        targetsClosed: false,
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

    if (!Array.isArray(val.accounts) || val.accounts.length < inspectPks.length || !val.accounts[0]) {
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

    targetsClosed = true
    for (let i = 1 + nonPayerSigners.length; i < inspectPks.length; i++) {
      if (val.accounts[i] && val.accounts[i]!.lamports > 0) targetsClosed = false
    }
    if (inspectTargets.length > 0 && !targetsClosed) {
      throw new Error(`TARGET_NOT_CLOSED on ${plan.label}`)
    }
    if (simDelta331 <= 0) {
      throw new Error(`PROFIT GATE FAILED on ${plan.label}: simDelta331=${simDelta331} <= 0`)
    }
    break
  }

  log(
    `  [SIM OK] ${plan.label}: v1 bytes=${rawBytes.length} cu=${simUnits} sigVerify=true ` +
      `delta331=+${round(simDelta331 / LAMPORTS_PER_SOL, 6)} SOL deltaSigners=0 closed=${targetsClosed}`,
  )

  if (!execute) {
    return {
      lane: plan.lane,
      label: plan.label,
      wallet: plan.wallet,
      itemCount: plan.itemCount,
      dryRun: true,
      status: 'SIM_OK',
      txBytes: rawBytes.length,
      cu: simUnits,
      sigVerify: true,
      replaceRecentBlockhash: false,
      expectedGrossSol: round(plan.expectedGrossLamports / LAMPORTS_PER_SOL, 6),
      simDelta331Lamports: simDelta331,
      simDelta331Sol: round(simDelta331 / LAMPORTS_PER_SOL, 6),
      simDeltaSignersLamports: 0,
      targetsClosed,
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
      lane: plan.lane,
      label: plan.label,
      wallet: plan.wallet,
      itemCount: plan.itemCount,
      dryRun: false,
      status: 'FAILED',
      txBytes: rawBytes.length,
      cu: simUnits,
      sigVerify: true,
      replaceRecentBlockhash: false,
      expectedGrossSol: round(plan.expectedGrossLamports / LAMPORTS_PER_SOL, 6),
      simDelta331Lamports: 0,
      simDelta331Sol: 0,
      simDeltaSignersLamports: 0,
      targetsClosed: false,
      sig,
      error: errStr,
    }
  }
  log(`  [LIVE CONFIRMED] ${plan.label}: ${sig} (+${round(simDelta331 / LAMPORTS_PER_SOL, 6)} SOL -> 331n!)`)

  accruePendingProceedsSplit({
    source: 'sns_margin_strata',
    grossLamports: BigInt(simDelta331),
    label: `${plan.label}:${sig.slice(0, 10)}`,
    dryRun: false,
  })

  return {
    lane: plan.lane,
    label: plan.label,
    wallet: plan.wallet,
    itemCount: plan.itemCount,
    dryRun: false,
    status: 'CONFIRMED',
    txBytes: rawBytes.length,
    cu: simUnits,
    sigVerify: true,
    replaceRecentBlockhash: false,
    expectedGrossSol: round(plan.expectedGrossLamports / LAMPORTS_PER_SOL, 6),
    simDelta331Lamports: simDelta331,
    simDelta331Sol: round(simDelta331 / LAMPORTS_PER_SOL, 6),
    simDeltaSignersLamports: 0,
    targetsClosed,
    sig,
  }
}

// ------------------------------------------------------------------- Main
async function main() {
  const cli = parseCliArgs()
  const conn = createConnection()
  const manager = loadManagerKeypair()
  const resolver = new ZeroLeakVaultResolver()
  const start331Lam = await getBalanceRetry(conn, manager.publicKey)

  log(
    `[53_sns_margin_strata] mode=${cli.mode.toUpperCase()} execute=${cli.execute} ` +
      `payer=${manager.publicKey.toBase58().slice(0, 8)} start331=${round(start331Lam / LAMPORTS_PER_SOL, 6)} SOL`,
  )

  const snsPlans = await planBonfidaSns(conn, manager, resolver)
  const marginPlans = await planTensorMargin(conn, manager, resolver)
  const strataPlans = await planStrataCurveDrain(conn, manager, resolver)
  const plans: PlannedV1Tx[] = [...snsPlans, ...marginPlans, ...strataPlans]

  const totalExpectedSol = round(plans.reduce((s, p) => s + p.expectedGrossLamports, 0) / LAMPORTS_PER_SOL, 6)
  log(
    `[53_sns_margin_strata] Planned ${plans.length} Solana v1 txs ` +
      `(sns=${snsPlans.length}, margin=${marginPlans.length}, strata=${strataPlans.length}) | expectedGross=${totalExpectedSol} SOL`,
  )

  if (cli.mode === 'plan') {
    for (const p of plans) {
      log(`  [PLAN] ${p.label.padEnd(34)} +${round(p.expectedGrossLamports / LAMPORTS_PER_SOL, 6)} SOL`)
    }
    return
  }

  const receipts: ExecutedV1Receipt[] = []
  for (const plan of plans) {
    try {
      const r = await simulateAndMaybeExecuteV1Tx({ conn, manager, plan, execute: cli.execute })
      receipts.push(r)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      log(`  [ERROR] ${plan.label}: ${msg}`)
      receipts.push({
        lane: plan.lane,
        label: plan.label,
        wallet: plan.wallet,
        itemCount: plan.itemCount,
        dryRun: !cli.execute,
        status: 'FAILED',
        txBytes: 0,
        cu: 0,
        sigVerify: true,
        replaceRecentBlockhash: false,
        expectedGrossSol: round(plan.expectedGrossLamports / LAMPORTS_PER_SOL, 6),
        simDelta331Lamports: 0,
        simDelta331Sol: 0,
        simDeltaSignersLamports: 0,
        targetsClosed: false,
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
      floorSol: Number(MIN_POST_331_LAMPORTS) / LAMPORTS_PER_SOL,
      dryRun: false,
      label: 'sns_margin_strata:post-sweep',
    })
  }

  const end331Lam = await getBalanceRetry(conn, manager.publicKey)
  log(
    `[53_sns_margin_strata] DONE mode=${cli.mode.toUpperCase()} ok=${ok.length}/${receipts.length} failed=${failed.length} ` +
      `totalNet=${totalNetSol} SOL end331=${round(end331Lam / LAMPORTS_PER_SOL, 6)} SOL splitRecipient=${PROCEEDS_SPLIT_RECIPIENT_STR.slice(0, 8)}`,
  )

  if (cli.execute) {
    writeJsonAtomic(SNS_MARGIN_STRATA_STATE_FILE, {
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
    log(`[53_sns_margin_strata] FATAL: ${e instanceof Error ? e.message : String(e)}`)
    process.exit(1)
  })
}
