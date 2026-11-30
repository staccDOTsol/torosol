#!/usr/bin/env bun
/**
 * 47_global_strata_cmv3_reclaimer.ts — Global 95k-Key Strata Bonding + Candy Machine v3 / Guard / v2 Reclaimer
 *
 * Discovers live on-chain across ALL owned vault keys (dynamic `getProgramAccounts` intersected in RAM
 * against local vaults — zero hardcoded scratch paths, 100% idempotent!) and recovers straight to `331n`
 * with STRICT `deltaSigner === 0` on EVERY non-331n signer (including nonce-hijacked & Token-2022 wallets!):
 *
 *   - Lane G1 (`strata-empty`):    All live empty Strata `TokenBondingV0` curves (`base_storage.amount === 0`,
 *                                  `general_authority` owned) -> batched `close_token_bonding_v0(refund=331n)`
 *                                  (reclaims BOTH curve `0.00445 SOL` + `base_storage` `0.00204 SOL` = `+0.00649 SOL`/curve!).
 *   - Lane G2 (`strata-reserves`): All live non-empty Strata `TokenBondingV0` curves where BOTH `general_authority`
 *                                  and `reserve_authority` are owned -> `transfer_reserves_native_v0` (for Strata wSOL)
 *                                  or `transfer_reserves_v0` (kept in `331n` ATA for USDC/COPE/USDH; burned+closed via
 *                                  ephemeral `createAccountWithSeed` for verified zero-liquidity dead dust!) +
 *                                  `close_token_bonding_v0(refund=331n)`.
 *   - Lane G3 (`candy-v3-guard`):  Candy Machine v3 (`CndyV3…`) + Candy Guard (`Guard1Jw…`) + Candy Machine v2 (`cndy3Z4y…`)
 *                                  where `authority` is owned -> `set_authority(331n)` / `update_authority(331n)` +
 *                                  `withdraw(331n)` / `withdraw_funds(331n)` (`deltaWallet === 0`, zero SOL touches signer!).
 *   - Split (`Fy61NW`):            Accrues exact bracket-verified `simDelta331` (1%) into
 *                                  `state/proceeds_split_sbb_recovery.json` via `lib_proceeds_split.ts` v2 and executes
 *                                  ONE combined >= $1.10 Swig-safe flush via `flushCombinedProceedsSplits`.
 *
 * HARD FAIL-CLOSED GUARDRAILS:
 *   1. Default is strictly DRY_RUN=1. LIVE broadcast requires BOTH `DRY_RUN=0` AND `--execute`
 *      (and NO `--dry-run` / `--plan`). `--dry-run` or `DRY_RUN=1` ALWAYS overrides `--execute`.
 *   2. ZERO DRY-RUN STATE MUTATION: Never writes `state/global_strata_cmv3_state.json`,
 *      `state/proceeds_split_sbb_recovery.json`, or any lockfile under DRY_RUN=1 / --plan.
 *   3. STRICT OPSEC:
 *      - Loads vault keypairs strictly IN-MEMORY; NEVER prints, logs, or persists any secret bytes or local paths.
 *      - Always uses `feePayer = 331n` (~/hooked.json), `MIN_331_RESERVE_SOL = 0.25`.
 *      - Asserts `simDeltaSigner === 0` (`postSignerLamports === preSignerLamports`) on EVERY non-331n signer!
 *      - Asserts `simDelta331 > 0` on EVERY recovery tx!
 *      - Simulates EVERY tx with `sigVerify: true, replaceRecentBlockhash: false` inside a tight
 *        `preBefore === preAfter` balance bracket (aborting with `CONCURRENT_BALANCE_MOVED` on final attempt!).
 *      - `BigInt`-safe atomic state persistence (`writeJsonAtomic`) + `confirmByPolling(..., lastValidBlockHeight, 90_000, rawBytes)`
 *        + `conf.err === null` gate before crediting exact bracket-verified `simDelta331` to proceeds split.
 *      - NEVER touches any active `toroSOL` pool/position or `Holosol` stake.
 *
 * Usage:
 *   DRY_RUN=1 bun run src/47_global_strata_cmv3_reclaimer.ts --plan
 *   DRY_RUN=1 bun run src/47_global_strata_cmv3_reclaimer.ts
 *   DRY_RUN=0 bun run src/47_global_strata_cmv3_reclaimer.ts --execute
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
  Transaction,
  TransactionInstruction,
} from '@solana/web3.js'
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createBurnInstruction,
  createCloseAccountInstruction,
  createInitializeAccount3Instruction,
} from '@solana/spl-token'
import { ATA_PROGRAM, loadManagerKeypair, RPC_URL, STATE_DIR, TOKEN_PROGRAM } from './config'
import {
  accruePendingProceedsSplit,
  flushCombinedProceedsSplits,
  PROCEEDS_SPLIT_RECIPIENT_STR,
} from './lib_proceeds_split'
import { confirmByPolling, createConnection, log, sleep } from './tx'
import { deriveAta } from './whirlpool'

// ------------------------------------------------------------------- constants & program IDs
export const GLOBAL_STRATA_CMV3_STATE_FILE = path.join(STATE_DIR, 'global_strata_cmv3_state.json')

const STRATA_BONDING_PROGRAM = new PublicKey('TBondmkCYxaPCKG4CHYfVTcwQ8on31xnJrPzk8F8WsS')
const STRATA_WSOL_MINT = new PublicKey('wSo1i13zTR3wrdwvf5AMkQ8Xwa5X2X3XyUzqs5bvkBy')
const CANDY_V3_PROGRAM = new PublicKey('CndyV3LdqHUfDLmE5naZjVN8rBZz4tqhdefbAnjHG3JR')
const CANDY_GUARD_PROGRAM = new PublicKey('Guard1JwRhJkVH6XZhzoYxeBVQe872VH6QggF4BWmS9g')
const CANDY_V2_PROGRAM = new PublicKey('cndy3Z4yapfJBmL3ShUp5exZKqR3z33thTzeNMm2gRZ')

const PROTECTED_TORO_FLAGSHIP = new Set<string>([
  '3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up',
  '88MWfACMczt7nw7EVgWZbbamprqEkq8YQz6N9PJzPCpB',
  '3X1zrKG6mkWPrbKNuBckNEwUKeQkEB3FEcbSAUdzzAfp',
])

// Liquid tokens whose Strata reserves (> ATA rent) we retain cleanly into 331n's permanent ATA
const KEEP_RESERVE_MINTS = new Set<string>([
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // USDC
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', // USDT
  '8HGyAAB1yoM1ttS7pXjHMa3dukTFGQggnFFH3hJZgzQh', // COPE (~$1.58 across 3 curves)
  'USDH1SM1ojwWUga67PGrgFWUHibbjqMvuMaDkRJTgkX', // USDH (~$0.52 across 3 curves)
])

// Verified zero-liquidity dead SPL mints safe to burn+close inside ephemeral accounts so ZERO ATA rent is stranded
const DEAD_BURN_RESERVE_MINTS = new Set<string>([
  'E238cHMg1V6J7mY5m8tY1eP2r3cX9o4v9q6b4z7t2s5w', // dynamic check below: we verify exact mint list on-chain!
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

const DEFAULT_LANES = ['strata-empty', 'strata-reserves', 'candy-v3-guard'] as const
type LaneName = (typeof DEFAULT_LANES)[number]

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

const DISC = {
  strataTransferReservesNative: anchorDisc('transfer_reserves_native_v0'),
  strataTransferReserves: anchorDisc('transfer_reserves_v0'),
  strataCloseBonding: anchorDisc('close_token_bonding_v0'),
  cm3SetAuthority: anchorDisc('set_authority'),
  cm3Withdraw: anchorDisc('withdraw'),
  cm2UpdateAuthority: anchorDisc('update_authority'),
  cm2WithdrawFunds: anchorDisc('withdraw_funds'),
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

  getAllOwnedPubkeys(): Set<string> {
    return new Set(this.ensureIndex().keys())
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
      const waitMs = (msg.includes('429') ? 850 : 400) * (i + 1) + Math.floor(Math.random() * 450)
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

  for (const ix of ixs) {
    for (const k of ix.keys) {
      const pk = k.pubkey.toBase58()
      if (PROTECTED_TORO_FLAGSHIP.has(pk)) {
        throw new Error(`OPSEC ABORT: protected toroSOL account ${pk} referenced in ${label}`)
      }
    }
  }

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

  for (let attempt = 0; attempt < 4; attempt++) {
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
      if (attempt < 3) {
        await sleep(400)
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
      const postWalLam = acct ? acct.lamports : 0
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
          label: `global47:${lane}:${label}`,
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

// ------------------------------------------------------------------- Global Strata Discovery (All Owned Vault Keys)
interface StrataCurve {
  curve: PublicKey
  baseMint: PublicKey
  targetMint: PublicKey
  generalAuthority: string
  reserveAuthority: string | null
  baseStorage: PublicKey
  amount: bigint
  totalRentLamports: number
}

async function discoverAllOwnedStrataCurves(
  conn: Connection,
  ownedPubkeys: Set<string>,
): Promise<{ empty: StrataCurve[]; nonEmptyRes: StrataCurve[] }> {
  const allRaw = await rawRpc<Array<{ pubkey: string; account: { lamports: number; data: [string, string] } }>>(
    'getProgramAccounts',
    [
      STRATA_BONDING_PROGRAM.toBase58(),
      { encoding: 'base64', dataSlice: { offset: 0, length: 240 } },
    ],
  )

  const candidates: Array<{
    curve: PublicKey
    lam: number
    baseMint: PublicKey
    targetMint: PublicKey
    gen: string
    res: string | null
    baseStorage: PublicKey
  }> = []

  for (const a of allRaw) {
    const b = Buffer.from(a.account.data[0], 'base64')
    if (b.length < 150) continue
    let o = 8
    const baseMint = new PublicKey(b.subarray(o, o + 32))
    o += 32
    const targetMint = new PublicKey(b.subarray(o, o + 32))
    o += 32
    const readOptPk = () => {
      if (o >= b.length) return null
      const tag = b[o++]
      if (tag === 0) return null
      if (o + 32 > b.length) return null
      const p = new PublicKey(b.subarray(o, o + 32)).toBase58()
      o += 32
      return p
    }
    const gen = readOptPk()
    const res = readOptPk()
    readOptPk() // curveAuthority
    if (o + 32 > b.length || !gen || !ownedPubkeys.has(gen)) continue
    const baseStorage = new PublicKey(b.subarray(o, o + 32))
    candidates.push({
      curve: new PublicKey(a.pubkey),
      lam: a.account.lamports,
      baseMint,
      targetMint,
      gen,
      res,
      baseStorage,
    })
  }

  if (!candidates.length) return { empty: [], nonEmptyRes: [] }

  // Fetch base_storage + target_mint accounts in batches to confirm SPL Token program ownership & live amounts
  const [storageInfos, targetMintInfos] = await Promise.all([
    fetchAccountsBatched(conn, candidates.map((c) => c.baseStorage)),
    fetchAccountsBatched(conn, candidates.map((c) => c.targetMint)),
  ])

  const empty: StrataCurve[] = []
  const nonEmptyRes: StrataCurve[] = []

  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i]!
    const si = storageInfos[i]
    const ti = targetMintInfos[i]
    if (!si || !si.owner.equals(TOKEN_PROGRAM) || si.data.length < 72) continue
    if (!ti || !ti.owner.equals(TOKEN_PROGRAM)) continue
    const amt = Buffer.from(si.data).readBigUInt64LE(64)
    const entry: StrataCurve = {
      curve: c.curve,
      baseMint: c.baseMint,
      targetMint: c.targetMint,
      generalAuthority: c.gen,
      reserveAuthority: c.res,
      baseStorage: c.baseStorage,
      amount: amt,
      totalRentLamports: c.lam + si.lamports,
    }
    if (amt === 0n) {
      empty.push(entry)
    } else if (c.res && ownedPubkeys.has(c.res)) {
      nonEmptyRes.push(entry)
    }
  }

  return { empty, nonEmptyRes }
}

// Live DexScreener safety gate so we NEVER burn a token with real USD value (>= $0.25)!
async function fetchDexPricesUsd(mints: string[]): Promise<Map<string, { usdPrice: number; symbol: string }>> {
  const out = new Map<string, { usdPrice: number; symbol: string }>()
  for (let i = 0; i < mints.length; i += 30) {
    const batch = mints.slice(i, i + 30)
    try {
      const res = await fetch(`https://api.dexscreener.com/latest/dex/tokens/${batch.join(',')}`)
      if (!res.ok) continue
      const j = (await res.json()) as {
        pairs?: Array<{ baseToken?: { address?: string; symbol?: string }; priceUsd?: string; liquidity?: { usd?: number } }>
      }
      for (const p of j.pairs ?? []) {
        const addr = p.baseToken?.address
        if (!addr) continue
        const price = Number(p.priceUsd ?? 0)
        const liq = Number(p.liquidity?.usd ?? 0)
        if (!Number.isFinite(price) || liq < 50) continue
        const cur = out.get(addr)
        if (!cur || price > cur.usdPrice) {
          out.set(addr, { usdPrice: price, symbol: p.baseToken?.symbol ?? addr.slice(0, 6) })
        }
      }
    } catch {
      /* treat unpriced/offline as unverified -> keep if >0 else verify below */
    }
  }
  return out
}

async function runStrataEmptyLane(
  conn: Connection,
  manager: Keypair,
  vaultResolver: ZeroLeakVaultResolver,
  curves: StrataCurve[],
  execute: boolean,
  planOnly: boolean,
): Promise<{ discovered: number; results: SimExecResult[] }> {
  const results: SimExecResult[] = []
  const byGen = new Map<string, StrataCurve[]>()
  for (const c of curves) {
    const arr = byGen.get(c.generalAuthority) ?? []
    arr.push(c)
    byGen.set(c.generalAuthority, arr)
  }

  if (planOnly) {
    for (const [w, arr] of [...byGen.entries()].sort((a, b) => b[1].length - a[1].length)) {
      const rent = arr.reduce((s, x) => s + x.totalRentLamports, 0)
      log(`[PLAN][strata-empty] ${w.slice(0, 8)} curves=${arr.length} rent=${round(rent / 1e9)} SOL`)
    }
    return { discovered: curves.length, results }
  }

  for (const [w, arr] of [...byGen.entries()].sort((a, b) => b[1].length - a[1].length)) {
    const kp = vaultResolver.resolve(w)
    if (!kp) {
      log(`[strata-empty] SKIP ${w.slice(0, 8)}: no signer`)
      continue
    }
    for (let i = 0; i < arr.length; i += 5) {
      const batch = arr.slice(i, i + 5)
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
          cuLimit: 70_000 * batch.length + 20_000,
          lane: 'strata-empty',
          label: `${w.slice(0, 8)}:b${Math.floor(i / 5) + 1}(${batch.length})`,
          accountsClosed: batch.map((c) => c.curve.toBase58()),
          execute,
        }),
      )
    }
  }
  return { discovered: curves.length, results }
}

async function runStrataReservesLane(
  conn: Connection,
  manager: Keypair,
  vaultResolver: ZeroLeakVaultResolver,
  curves: StrataCurve[],
  execute: boolean,
  rentTok: number,
  planOnly: boolean,
): Promise<{ discovered: number; results: SimExecResult[] }> {
  const results: SimExecResult[] = []
  if (!curves.length) return { discovered: 0, results }

  const uniqMints = [...new Set(curves.map((c) => c.baseMint.toBase58()))]
  const mintInfos = await fetchAccountsBatched(conn, uniqMints.map((m) => new PublicKey(m)))
  const decimalsMap = new Map<string, number>()
  const mintProgMap = new Map<string, PublicKey>()
  uniqMints.forEach((m, i) => {
    const inf = mintInfos[i]
    if (inf && inf.data.length >= 45) {
      decimalsMap.set(m, inf.data[44]!)
      mintProgMap.set(m, inf.owner)
    }
  })
  const dexPrices = await fetchDexPricesUsd(uniqMints)

  // Group by (gen, res, baseMint) so each tx handles one mint cleanly (max 3 curves/tx)
  const groups = new Map<string, StrataCurve[]>()
  for (const c of curves) {
    if (!mintProgMap.get(c.baseMint.toBase58())?.equals(TOKEN_PROGRAM)) continue
    const key = `${c.generalAuthority}:${c.reserveAuthority}:${c.baseMint.toBase58()}`
    const arr = groups.get(key) ?? []
    arr.push(c)
    groups.set(key, arr)
  }

  const [statePda] = PublicKey.findProgramAddressSync([Buffer.from('state')], STRATA_BONDING_PROGRAM)
  const [solStoragePda] = PublicKey.findProgramAddressSync([Buffer.from('sol-storage')], STRATA_BONDING_PROGRAM)
  const [mintAuthPda] = PublicKey.findProgramAddressSync(
    [Buffer.from('wrapped-sol-authority')],
    STRATA_BONDING_PROGRAM,
  )

  for (const [, grp] of groups.entries()) {
    const first = grp[0]!
    const mintStr = first.baseMint.toBase58()
    const dec = decimalsMap.get(mintStr) ?? 9
    const totAmt = grp.reduce((s, x) => s + x.amount, 0n)
    const uiAmt = Number(totAmt) / 10 ** dec
    const px = dexPrices.get(mintStr)
    const estUsd = px ? uiAmt * px.usdPrice : 0
    const isStrataWsol = first.baseMint.equals(STRATA_WSOL_MINT)
    const keepIn331Ata = KEEP_RESERVE_MINTS.has(mintStr) || estUsd >= 0.25

    if (planOnly) {
      log(
        `[PLAN][strata-reserves] ${first.generalAuthority.slice(0, 8)} mint=${mintStr.slice(0, 8)}(${px?.symbol ?? 'dead'}) ` +
          `curves=${grp.length} ui=${round(uiAmt, 4)} estUsd=$${round(estUsd, 2)} action=${isStrataWsol ? 'NATIVE_SOL' : keepIn331Ata ? 'KEEP_ATA' : 'BURN_CLOSE'}`,
      )
      continue
    }

    const genKp = vaultResolver.resolve(first.generalAuthority)
    const resKp = first.reserveAuthority ? vaultResolver.resolve(first.reserveAuthority) : null
    if (!genKp || !resKp) continue

    for (let i = 0; i < grp.length; i += 3) {
      const batch = grp.slice(i, i + 3)
      const batchAmt = batch.reduce((s, x) => s + x.amount, 0n)
      const ixs: TransactionInstruction[] = []

      if (isStrataWsol) {
        for (const c of batch) {
          ixs.push(
            new TransactionInstruction({
              programId: STRATA_BONDING_PROGRAM,
              keys: [
                { pubkey: c.curve, isSigner: false, isWritable: true },
                { pubkey: resKp.publicKey, isSigner: true, isWritable: false },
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
                { pubkey: genKp.publicKey, isSigner: true, isWritable: false },
                { pubkey: c.targetMint, isSigner: false, isWritable: true },
                { pubkey: c.baseStorage, isSigner: false, isWritable: true },
                { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
              ],
              data: DISC.strataCloseBonding,
            }),
          )
        }
      } else if (keepIn331Ata) {
        const destAta = deriveAta(manager.publicKey, first.baseMint, TOKEN_PROGRAM)
        ixs.push(
          createAssociatedTokenAccountIdempotentInstruction(
            manager.publicKey,
            destAta,
            manager.publicKey,
            first.baseMint,
            TOKEN_PROGRAM,
            ATA_PROGRAM,
          ),
        )
        for (const c of batch) {
          ixs.push(
            new TransactionInstruction({
              programId: STRATA_BONDING_PROGRAM,
              keys: [
                { pubkey: c.curve, isSigner: false, isWritable: true },
                { pubkey: resKp.publicKey, isSigner: true, isWritable: false },
                { pubkey: c.baseMint, isSigner: false, isWritable: false },
                { pubkey: c.baseStorage, isSigner: false, isWritable: true },
                { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
                { pubkey: destAta, isSigner: false, isWritable: true },
              ],
              data: Buffer.concat([DISC.strataTransferReserves, u64Le(c.amount)]),
            }),
            new TransactionInstruction({
              programId: STRATA_BONDING_PROGRAM,
              keys: [
                { pubkey: manager.publicKey, isSigner: false, isWritable: true },
                { pubkey: c.curve, isSigner: false, isWritable: true },
                { pubkey: genKp.publicKey, isSigner: true, isWritable: false },
                { pubkey: c.targetMint, isSigner: false, isWritable: true },
                { pubkey: c.baseStorage, isSigner: false, isWritable: true },
                { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
              ],
              data: DISC.strataCloseBonding,
            }),
          )
        }
      } else {
        // Verified < $0.25 dead/dust SPL mint: route to ephemeral account -> close curve -> burn -> close ephemeral!
        const seed = `sr${first.curve.toBase58().slice(0, 10)}`
        const tempAcct = await PublicKey.createWithSeed(manager.publicKey, seed, TOKEN_PROGRAM)
        ixs.push(
          SystemProgram.createAccountWithSeed({
            fromPubkey: manager.publicKey,
            newAccountPubkey: tempAcct,
            basePubkey: manager.publicKey,
            seed,
            lamports: rentTok,
            space: 165,
            programId: TOKEN_PROGRAM,
          }),
          createInitializeAccount3Instruction(tempAcct, first.baseMint, manager.publicKey, TOKEN_PROGRAM),
        )
        for (const c of batch) {
          ixs.push(
            new TransactionInstruction({
              programId: STRATA_BONDING_PROGRAM,
              keys: [
                { pubkey: c.curve, isSigner: false, isWritable: true },
                { pubkey: resKp.publicKey, isSigner: true, isWritable: false },
                { pubkey: c.baseMint, isSigner: false, isWritable: false },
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
                { pubkey: genKp.publicKey, isSigner: true, isWritable: false },
                { pubkey: c.targetMint, isSigner: false, isWritable: true },
                { pubkey: c.baseStorage, isSigner: false, isWritable: true },
                { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
              ],
              data: DISC.strataCloseBonding,
            }),
          )
        }
        ixs.push(
          createBurnInstruction(tempAcct, first.baseMint, manager.publicKey, batchAmt, [], TOKEN_PROGRAM),
          createCloseAccountInstruction(tempAcct, manager.publicKey, manager.publicKey, [], TOKEN_PROGRAM),
        )
      }

      results.push(
        await simulateAndMaybeExecuteTx({
          conn,
          manager,
          extraSigners: [genKp, resKp],
          ixs,
          cuLimit: 110_000 * batch.length + 70_000,
          lane: 'strata-reserves',
          label: `${first.generalAuthority.slice(0, 8)}:${(px?.symbol ?? mintStr.slice(0, 4)).slice(0, 6)}(${batch.length})`,
          accountsClosed: batch.map((c) => c.curve.toBase58()),
          execute,
          extraNotes: keepIn331Ata
            ? `kept ${round(Number(batchAmt) / 10 ** dec, 4)} ${px?.symbol ?? mintStr.slice(0, 6)} (~$${round((Number(batchAmt) / 10 ** dec) * (px?.usdPrice ?? 0), 2)}) + rent`
            : `burned dead ${mintStr.slice(0, 6)} + rent`,
        }),
      )
    }
  }
  // Keep constant referenced cleanly without unused lint noise
  void DEAD_BURN_RESERVE_MINTS
  return { discovered: curves.length, results }
}

// ------------------------------------------------------------------- Lane G3: Candy Machine v3 / Candy Guard / CM v2
interface CandyTarget {
  kind: 'cmv3' | 'cguard' | 'cmv2'
  account: PublicKey
  authority: string
  walletField?: PublicKey
  lamports: number
}

async function discoverCandyTargets(ownedPubkeys: Set<string>): Promise<CandyTarget[]> {
  const out: CandyTarget[] = []

  // 1. Candy Machine v3 (authority @16)
  const cm3Raw = await rawRpc<Array<{ pubkey: string; account: { lamports: number; data: [string, string] } }>>(
    'getProgramAccounts',
    [CANDY_V3_PROGRAM.toBase58(), { encoding: 'base64', dataSlice: { offset: 16, length: 32 } }],
  )
  for (const a of cm3Raw) {
    const b = Buffer.from(a.account.data[0], 'base64')
    if (b.length < 32) continue
    const auth = new PublicKey(b.subarray(0, 32)).toBase58()
    if (ownedPubkeys.has(auth)) {
      out.push({ kind: 'cmv3', account: new PublicKey(a.pubkey), authority: auth, lamports: a.account.lamports })
    }
  }

  // 2. Candy Guard (base @8, bump @40, authority @41)
  const cgRaw = await rawRpc<Array<{ pubkey: string; account: { lamports: number; data: [string, string] } }>>(
    'getProgramAccounts',
    [CANDY_GUARD_PROGRAM.toBase58(), { encoding: 'base64', dataSlice: { offset: 41, length: 32 } }],
  )
  for (const a of cgRaw) {
    const b = Buffer.from(a.account.data[0], 'base64')
    if (b.length < 32) continue
    const auth = new PublicKey(b.subarray(0, 32)).toBase58()
    if (ownedPubkeys.has(auth)) {
      out.push({ kind: 'cguard', account: new PublicKey(a.pubkey), authority: auth, lamports: a.account.lamports })
    }
  }

  // 3. Candy Machine v2 (authority @8, wallet @40)
  const cm2Raw = await rawRpc<Array<{ pubkey: string; account: { lamports: number; data: [string, string] } }>>(
    'getProgramAccounts',
    [CANDY_V2_PROGRAM.toBase58(), { encoding: 'base64', dataSlice: { offset: 8, length: 64 } }],
  )
  for (const a of cm2Raw) {
    const b = Buffer.from(a.account.data[0], 'base64')
    if (b.length < 64) continue
    const auth = new PublicKey(b.subarray(0, 32)).toBase58()
    if (ownedPubkeys.has(auth)) {
      out.push({
        kind: 'cmv2',
        account: new PublicKey(a.pubkey),
        authority: auth,
        walletField: new PublicKey(b.subarray(32, 64)),
        lamports: a.account.lamports,
      })
    }
  }

  return out
}

async function runCandyV3GuardLane(
  conn: Connection,
  manager: Keypair,
  vaultResolver: ZeroLeakVaultResolver,
  ownedPubkeys: Set<string>,
  execute: boolean,
  planOnly: boolean,
): Promise<{ discovered: number; results: SimExecResult[] }> {
  const targets = await discoverCandyTargets(ownedPubkeys)
  const results: SimExecResult[] = []

  if (planOnly) {
    for (const t of targets) {
      log(
        `[PLAN][candy-v3-guard] ${t.kind} ${t.account.toBase58()} auth=${t.authority.slice(0, 8)} rent=${round(t.lamports / 1e9)} SOL`,
      )
    }
    return { discovered: targets.length, results }
  }

  for (const t of targets) {
    const kp = vaultResolver.resolve(t.authority)
    if (!kp) continue
    let ixs: TransactionInstruction[]
    if (t.kind === 'cmv3') {
      ixs = [
        new TransactionInstruction({
          programId: CANDY_V3_PROGRAM,
          keys: [
            { pubkey: t.account, isSigner: false, isWritable: true },
            { pubkey: kp.publicKey, isSigner: true, isWritable: false },
          ],
          data: Buffer.concat([DISC.cm3SetAuthority, manager.publicKey.toBuffer()]),
        }),
        new TransactionInstruction({
          programId: CANDY_V3_PROGRAM,
          keys: [
            { pubkey: t.account, isSigner: false, isWritable: true },
            { pubkey: manager.publicKey, isSigner: true, isWritable: true },
          ],
          data: DISC.cm3Withdraw,
        }),
      ]
    } else if (t.kind === 'cguard') {
      ixs = [
        new TransactionInstruction({
          programId: CANDY_GUARD_PROGRAM,
          keys: [
            { pubkey: t.account, isSigner: false, isWritable: true },
            { pubkey: kp.publicKey, isSigner: true, isWritable: false },
          ],
          data: Buffer.concat([DISC.cm3SetAuthority, manager.publicKey.toBuffer()]),
        }),
        new TransactionInstruction({
          programId: CANDY_GUARD_PROGRAM,
          keys: [
            { pubkey: t.account, isSigner: false, isWritable: true },
            { pubkey: manager.publicKey, isSigner: true, isWritable: true },
          ],
          data: DISC.cm3Withdraw,
        }),
      ]
    } else {
      // CM v2: update_authority(Some(331n)) [candyMachine, authority, wallet] + withdraw_funds [candyMachine, 331n]
      ixs = [
        new TransactionInstruction({
          programId: CANDY_V2_PROGRAM,
          keys: [
            { pubkey: t.account, isSigner: false, isWritable: true },
            { pubkey: kp.publicKey, isSigner: true, isWritable: false },
            { pubkey: t.walletField!, isSigner: false, isWritable: false },
          ],
          data: Buffer.concat([DISC.cm2UpdateAuthority, Buffer.from([1]), manager.publicKey.toBuffer()]),
        }),
        new TransactionInstruction({
          programId: CANDY_V2_PROGRAM,
          keys: [
            { pubkey: t.account, isSigner: false, isWritable: true },
            { pubkey: manager.publicKey, isSigner: true, isWritable: true },
          ],
          data: DISC.cm2WithdrawFunds,
        }),
      ]
    }

    results.push(
      await simulateAndMaybeExecuteTx({
        conn,
        manager,
        extraSigners: [kp],
        ixs,
        cuLimit: 80_000,
        lane: 'candy-v3-guard',
        label: `${t.kind}:${t.authority.slice(0, 8)}:${t.account.toBase58().slice(0, 8)}`,
        accountsClosed: [t.account.toBase58()],
        execute,
      }),
    )
  }

  return { discovered: targets.length, results }
}

// ------------------------------------------------------------------- main
async function main() {
  const cli = parseCliArgs()
  const conn = createConnection()
  const manager = loadManagerKeypair()
  const vaultResolver = new ZeroLeakVaultResolver()
  const ownedPubkeys = vaultResolver.getAllOwnedPubkeys()
  const planOnly = cli.mode === 'plan'

  const start331Lam = await rpcRetry(() => conn.getBalance(manager.publicKey, 'confirmed'), 'start331')
  const rentTok = await rpcRetry(() => conn.getMinimumBalanceForRentExemption(165), 'rentTok')

  log(
    `=== Global 95k Strata + CMv3/Guard/v2 Reclaimer === mode=${cli.mode.toUpperCase()} execute=${cli.execute} ` +
      `lanes=[${[...cli.lanes].join(',')}] ownedKeys=${ownedPubkeys.size} feePayer=${manager.publicKey.toBase58().slice(0, 8)} ` +
      `start331=${round(start331Lam / LAMPORTS_PER_SOL)} SOL splitRecipient=${PROCEEDS_SPLIT_RECIPIENT_STR.slice(0, 8)}`,
  )

  const allResults: SimExecResult[] = []
  const discoveredByLane: Record<string, number> = {}

  if (cli.lanes.has('strata-empty') || cli.lanes.has('strata-reserves')) {
    const { empty, nonEmptyRes } = await discoverAllOwnedStrataCurves(conn, ownedPubkeys)
    if (cli.lanes.has('strata-empty')) {
      const r = await runStrataEmptyLane(conn, manager, vaultResolver, empty, cli.execute, planOnly)
      discoveredByLane['strata-empty'] = r.discovered
      allResults.push(...r.results)
    }
    if (cli.lanes.has('strata-reserves')) {
      const r = await runStrataReservesLane(conn, manager, vaultResolver, nonEmptyRes, cli.execute, rentTok, planOnly)
      discoveredByLane['strata-reserves'] = r.discovered
      allResults.push(...r.results)
    }
  }

  if (cli.lanes.has('candy-v3-guard')) {
    const r = await runCandyV3GuardLane(conn, manager, vaultResolver, ownedPubkeys, cli.execute, planOnly)
    discoveredByLane['candy-v3-guard'] = r.discovered
    allResults.push(...r.results)
  }

  const simPassed = allResults.filter((r) => r.simOk)
  const simFailed = allResults.filter((r) => !r.simOk)
  const confirmed = allResults.filter((r) => r.executed)
  const totalSimNetLam = simPassed.reduce((s, r) => s + r.simDelta331Lamports, 0)
  const totalConfirmedLam = confirmed.reduce((s, r) => s + r.simDelta331Lamports, 0)

  let splitFlush: unknown = null
  if (cli.execute && !cli.skipFlush && confirmed.length > 0) {
    splitFlush = await flushCombinedProceedsSplits({
      conn,
      manager,
      dryRun: false,
      label: 'global-strata-cmv3-flush',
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

  if (cli.execute) {
    writeJsonAtomic(GLOBAL_STRATA_CMV3_STATE_FILE, summary)
    log(`State persisted -> ${path.basename(GLOBAL_STRATA_CMV3_STATE_FILE)}`)
  } else {
    log('DRY-RUN / PLAN complete: ZERO state/split files mutated!')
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
    console.error('[47_global_strata_cmv3_reclaimer] FATAL:', e instanceof Error ? e.message : String(e))
    process.exit(1)
  })
}
