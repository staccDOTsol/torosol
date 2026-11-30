#!/usr/bin/env bun
/**
 * 40_global_lut_and_straggler_reclaimer.ts — Global LUT + Empty ATA + PumpSwap Creator Fee Reclaimer
 *
 * Built from the expanded 95,092-pubkey mega-corpus global census + live RPC audit (#549):
 *   - Lane 1 (empty-atas):
 *       Dynamically scans clean signable owned authorities (WzMaL78s, 12Nqk2jy) for empty
 *       SPL & Token-2022 ATAs (amount === 0, not frozen, withheldAmount === 0), strictly
 *       EXCLUDING active toroSOL rigs, persistent base mints, and Sanctum LST managerFeeAccounts.
 *       Batches CloseAccount(ata, dest=331n, auth) into legacy txs <= 1,215 B (feePayer = 331n).
 *   - Lane 2 (pumpswap-creator-fees):
 *       Dynamically checks PumpSwap (pAMMBa...) creator_vault WSOL ATAs on clean signable EOAs
 *       (WzMaL78s, HJRraDa7) and executes atomic 1-tx createATAIdem + collect_coin_creator_fee +
 *       closeAccount(wsolAta -> 331n) with deltaAuthority === 0.
 *   - Lane 3 (alt-reclaim):
 *       Dynamically scans all 10 global LUT-census matched authorities for any remaining live
 *       Address Lookup Tables (excluding any active toroSOL fleet LUTs). Closes any cooled-down
 *       ALTs (dest = 331n) and deactivates any active unused ALTs for signable authorities,
 *       cleanly reporting any unsignable straggler (e.g. HyF5AZ pending mnemonic recovery).
 *   - Proceeds Split (Fy61NW):
 *       Accrues 1% (100 bps) of confirmed live net recoveries into
 *       `state/proceeds_split_global_rent_reclaim.json` via `lib_proceeds_split.ts` v2.0.0 and
 *       invokes `flushCombinedProceedsSplits` (strictly >= $1.10 USD Swig-safe batching; zero dust!).
 *
 * HARD FAIL-CLOSED GUARDRAILS:
 *   1. Default is strictly DRY_RUN=1. LIVE broadcast requires BOTH `DRY_RUN=0` AND `--execute`
 *      (without `--dry-run` or `--plan`).
 *   2. ZERO DRY-RUN STATE MUTATION: Never writes state/global_rent_reclaim_state.json,
 *      state/proceeds_split_global_rent_reclaim.json, or any lockfile under DRY_RUN=1 / --plan.
 *   3. STRICT OPSEC:
 *      - Loads signing keys strictly IN-MEMORY; NEVER logs secrets or local paths.
 *      - feePayer = 331n (~/hooked.json), destination = 331n on every reclaim.
 *      - Enforces clean EOA check (`owner === SystemProgram` or unallocated, `dataLen === 0`) on
 *        any wallet touching creator WSOL ATAs (blocks nonce-hijacked / T22 mint wallets).
 *      - Simulates EVERY tx with `sigVerify: true, replaceRecentBlockhash: false` inside a tight
 *        `preBefore === preAfter` 331n balance bracket, strictly asserting `val.accounts` non-null,
 *        `simDeltaAuthority === 0`, and `simDelta331 > 0` (for rent/fee claims).
 *      - Uses `confirmByPolling` + strict `conf.err === null` check BEFORE accruing proceeds split
 *        or recording state.
 *
 * Usage:
 *   DRY_RUN=1 bun run src/40_global_lut_and_straggler_reclaimer.ts --plan
 *   DRY_RUN=1 bun run src/40_global_lut_and_straggler_reclaimer.ts
 *   DRY_RUN=0 bun run src/40_global_lut_and_straggler_reclaimer.ts --execute
 *   DRY_RUN=0 bun run src/40_global_lut_and_straggler_reclaimer.ts --execute --lanes=empty-atas,pumpswap-creator-fees
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  AddressLookupTableProgram,
  ComputeBudgetProgram,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  VersionedTransaction,
} from '@solana/web3.js'
import {
  ACCOUNT_SIZE,
  createAssociatedTokenAccountIdempotentInstruction,
  createCloseAccountInstruction,
  createInitializeAccountInstruction,
} from '@solana/spl-token'
import {
  loadManagerKeypair,
  loadOrcaAuthKeypair,
  RPC_URL,
  STATE_DIR,
  TOKEN_2022_PROGRAM,
  TOKEN_PROGRAM,
  USDC_MINT,
  WSOL_MINT,
} from './config'
import {
  accruePendingProceedsSplit,
  flushCombinedProceedsSplits,
  PROCEEDS_SPLIT_RECIPIENT_STR,
} from './lib_proceeds_split'
import { confirmByPolling, createConnection, log, sleep } from './tx'
import { deriveAta } from './whirlpool'

const USDT_MINT_STR = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB'
const TOROSOL_MINT_STR = 'toroN6Q6A6fD9P3h3e4i8cE3J9V8V5zS7wK6F5V5Z4' // also dynamically loaded from state/

export const GLOBAL_RENT_RECLAIM_STATE_FILE = path.join(STATE_DIR, 'global_rent_reclaim_state.json')
const SPLIT_SOURCE = 'global_rent_reclaim'

const PUMPSWAP_PROGRAM = new PublicKey('pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA')
const ALT_PROGRAM = AddressLookupTableProgram.programId
const PSWAP_COLLECT_COIN_CREATOR_FEE_DISC = Buffer.from([160, 57, 89, 42, 181, 139, 43, 66])
const U64_MAX = (1n << 64n) - 1n

const PRIO_FEE_MICRO_LAMPORTS = Number(process.env.GLOBAL_RECLAIM_PRIO_FEE ?? '5000')
const MAX_LEGACY_BYTES = 1_215
const MIN_PUMPSWAP_CLAIM_LAMPORTS = 100_000n // >= 0.0001 SOL (> 15x gas)

const DEFAULT_LANES = ['empty-atas', 'pumpswap-creator-fees', 'alt-reclaim'] as const
type LaneName = (typeof DEFAULT_LANES)[number]

const VAULT_FILENAMES = [
  'local_vault.json',
  'gmail_vault.json',
  'gdrive_vault.json',
  'gdrive_ft_vault.json',
  'blindspot_vault.json',
  'local_p2_vault.json',
  'gmail_p2_vault.json',
] as const

// Clean, signable authorities verified on-chain for empty ATA rent reclaim
const EMPTY_ATA_WALLETS = [
  'WzMaL78srutrF6CsxEkWuhMaDF5HZA6jNRaEPengqpb',
  '12Nqk2jyA3XNe3rPxAaLFixytmohnMrBfCsdwrCfWNm2',
] as const

// Clean, signable authorities with verified live PumpSwap creator_vault WSOL balances
const PUMPSWAP_CREATOR_WALLETS = [
  'WzMaL78srutrF6CsxEkWuhMaDF5HZA6jNRaEPengqpb',
  'HJRraDa75GDMx7CPy5PT93CHhLDhkpafm3wwHNtZtUXu',
] as const

// All 10 LUT authorities matched against the 70.7 MB global LUT census across 95,092 pubkeys
const LUT_CENSUS_AUTHORITIES = [
  '5PXxuZkvftsg5CAGjv5LL5tEtvBRskdx1AAjxw8hK2Qx',
  'HSwe2Y7i6CPuJGb27rBwUumt8HZ8sCpQvG4PBBiC5f4y',
  'GnTdsyRzW2pdAeWbfWwU2Uut6ghLfW6R1dsDUyDEUHUU',
  'JARekenxSxDMtKs4ZmQT2beo7eE7UwdWAtFBMGa3C2tg',
  'DDGbigvGH49guY7PaaSdaNd3FiF5fyMzywzkF35bjZz7',
  'EGa3ng1xcuB5X9tkK7czYczhD4PpAYAJF52Vo9F2Cn7',
  '2HDozvLZ8JPC8tuj5gKicAX3UX92AaKqXKkNGTyQgxC5',
  'BYhzyAdSwF9Zg14t91gzAMtvHXewHVYpNeWXTDB9Cgqw',
  '331nEBz4i3XjyaUHVyHnpw9xBoW7D6P1qMPnUPd76Mth',
  'HyF5AZbWCfQV1EoGk1f3dBA9oUeMrWjx5QXNRreDzYwc',
] as const

// Strictly protected ATAs (active Sanctum LST managerFeeAccounts) & persistent mints — NEVER close!
const PROTECTED_ATAS = new Set<string>([
  'E4crNCP6egpzV7nHaV5SrXMPFJuK3ppzvFa7e8fwsN3u', // 7UWBHuD4 LST managerFeeAccount
  'FTG5U9SqDixXiqkVJxouWpbbPnEDT5UvfRqTAbH4XxGa', // 9jDqMeko LST managerFeeAccount
  'Edh318UtmD8htGjb2Ewptpif4h3ZLvPHk5rCjQHZdu9w', // 3LQjR7rG LST managerFeeAccount
])

const PROTECTED_MINTS = new Set<string>([
  WSOL_MINT.toBase58(),
  TOROSOL_MINT_STR,
  USDC_MINT.toBase58(),
  USDT_MINT_STR,
  '9ueWe3AEUUCQdN86uCx5S5CQGt9q8MtQ5BhaRzK7A4d2', // 7UWBHuD4 LST mint
  'EfXXRLkJwP8PGrq8wyKpq7DtPcVZT12hdxoorwz6gorw', // 9jDqMeko LST mint
  '5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm', // INF
  'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn', // JitoSOL
  'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So', // mSOL
  'bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1', // bSOL
])

// Active toroSOL fleet LUTs (if any ever exist on 331n/12N) — dynamically augmented from state/
const PROTECTED_LUTS = new Set<string>()

// ------------------------------------------------------------------- CLI (fail-closed)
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

// ------------------------------------------------------------------- RPC retry pool
class ResilientRpc {
  readonly primary: Connection
  readonly backup: Connection | null

  constructor() {
    this.primary = createConnection()
    const bUrl = (process.env.BACKUP_RPC_URL ?? '').trim()
    this.backup = bUrl && bUrl !== RPC_URL ? new Connection(bUrl, 'confirmed') : null
  }

  async call<T>(fn: (c: Connection) => Promise<T>, label: string, maxAttempts = 6): Promise<T> {
    let lastErr: unknown = null
    for (let i = 0; i < maxAttempts; i++) {
      const c = i % 2 === 1 && this.backup ? this.backup : this.primary
      try {
        return await fn(c)
      } catch (e) {
        lastErr = e
        const msg = String(e)
        const retryable = msg.includes('429') || msg.includes('-32005') || msg.includes('503') || msg.includes('fetch') || msg.includes('timeout')
        if (!retryable || i + 1 >= maxAttempts) break
        await sleep(450 * (i + 1) + Math.floor(Math.random() * 250))
      }
    }
    throw new Error(`RPC failed [${label}]: ${String(lastErr)}`)
  }
}

// ------------------------------------------------------------------- Zero-Leak In-Memory Signer Loader
class ZeroLeakSignerLoader {
  private readonly cache = new Map<string, Keypair>()
  private readonly missing = new Set<string>()
  private readonly vaultDir: string
  private vaultIndex: Map<string, Array<{ secret_b64?: string; file?: string }>> | null = null

  constructor(manager: Keypair, orcaAuth: Keypair | null) {
    this.cache.set(manager.publicKey.toBase58(), manager)
    if (orcaAuth) this.cache.set(orcaAuth.publicKey.toBase58(), orcaAuth)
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
          list.push(rec)
          this.vaultIndex.set(pub, list)
        }
      } catch {
        // skip unreadable vault
      }
    }
    return this.vaultIndex
  }

  private tryLoadKeypairFile(fp: string, expectedPub: string): Keypair | null {
    try {
      if (!fs.existsSync(fp)) return null
      const rawText = fs.readFileSync(fp, 'utf8').trim()
      if (rawText.startsWith('[')) {
        const arr = JSON.parse(rawText) as number[]
        if (Array.isArray(arr) && arr.length === 64) {
          const kp = Keypair.fromSecretKey(Uint8Array.from(arr))
          if (kp.publicKey.toBase58() === expectedPub) return kp
        }
      }
    } catch {
      // ignore parse errors
    }
    return null
  }

  resolve(pubkey: string): Keypair | null {
    if (this.cache.has(pubkey)) return this.cache.get(pubkey)!
    if (this.missing.has(pubkey)) return null
    const idx = this.ensureIndex()
    const recs = idx.get(pubkey) ?? []
    for (const rec of recs) {
      if (rec.secret_b64) {
        try {
          const kp = Keypair.fromSecretKey(Buffer.from(rec.secret_b64, 'base64'))
          if (kp.publicKey.toBase58() === pubkey) {
            this.cache.set(pubkey, kp)
            return kp
          }
        } catch {
          // try next
        }
      }
      if (rec.file) {
        const abs = path.isAbsolute(rec.file) ? rec.file : path.join(os.homedir(), rec.file)
        const kp = this.tryLoadKeypairFile(abs, pubkey)
        if (kp) {
          this.cache.set(pubkey, kp)
          return kp
        }
      }
    }
    this.missing.add(pubkey)
    return null
  }
}

// ------------------------------------------------------------------- Dynamic Protection Loader
function loadDynamicProtectedSets(): { protectedMints: Set<string>; protectedAtas: Set<string>; protectedLuts: Set<string> } {
  const protectedMints = new Set(PROTECTED_MINTS)
  const protectedAtas = new Set(PROTECTED_ATAS)
  const protectedLuts = new Set(PROTECTED_LUTS)

  // Protect EVERY mint / ATA / LUT referenced by active toroSOL fleet state files
  const activeFiles = ['kingmaker_rigs.json', 'graph_bridge_rigs.json', 'dropin_factory_ledger.json', 'fleet_inducer_state.json']
  const b58Re = /[1-9A-HJ-NP-Za-km-z]{32,44}/g
  for (const fn of activeFiles) {
    const fp = path.join(STATE_DIR, fn)
    if (!fs.existsSync(fp)) continue
    try {
      const txt = fs.readFileSync(fp, 'utf8')
      for (const m of txt.match(b58Re) ?? []) {
        protectedMints.add(m)
        protectedAtas.add(m)
        protectedLuts.add(m)
      }
    } catch {
      // ignore
    }
  }

  // Also load any Sanctum LST managerFeeAccounts from local Codex audit if present
  const otherPath = path.join(os.homedir(), 'Documents', 'Codex', '2026-10-31', 'task', 'other_recovery.public.json')
  if (fs.existsSync(otherPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(otherPath, 'utf8')) as { lst_pools?: unknown }
      const walk = (obj: unknown): void => {
        if (!obj || typeof obj !== 'object') return
        if (Array.isArray(obj)) {
          for (const v of obj) walk(v)
          return
        }
        for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
          if ((k === 'manager_fee_account' || k === 'source_token_account' || k === 'pool_mint') && typeof v === 'string') {
            protectedAtas.add(v)
            protectedMints.add(v)
          } else {
            walk(v)
          }
        }
      }
      walk(parsed.lst_pools)
    } catch {
      // ignore
    }
  }
  return { protectedMints, protectedAtas, protectedLuts }
}

// ------------------------------------------------------------------- Tx helpers (sigVerify + bracket + confirmByPolling)
interface SimAndSendResult {
  label: string
  lane: LaneName
  authority: string
  status: 'SIM_OK' | 'CONFIRMED' | 'FAILED'
  bytes: number
  cu: number
  sigVerify: true
  pre331Lamports: number
  post331Lamports: number
  simDelta331Lamports: number
  preAuthLamports: number
  postAuthLamports: number
  simDeltaAuthLamports: number
  concurrentBalanceMoved: boolean
  sig: string | null
  error?: string
}

function measureLegacyBytes(ixs: TransactionInstruction[], feePayer: PublicKey, extraSigners: Keypair[]): number {
  const tx = new Transaction()
  tx.feePayer = feePayer
  tx.recentBlockhash = '11111111111111111111111111111111'
  tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }))
  tx.add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIO_FEE_MICRO_LAMPORTS }))
  for (const ix of ixs) tx.add(ix)
  const msgBytes = tx.compileMessage().serialize().length
  const uniqueSigners = new Set<string>([feePayer.toBase58(), ...extraSigners.map((s) => s.publicKey.toBase58())])
  return 1 + uniqueSigners.size * 64 + msgBytes
}

async function simulateAndMaybeBroadcast(
  rpc: ResilientRpc,
  args: {
    label: string
    lane: LaneName
    ixs: TransactionInstruction[]
    manager: Keypair
    authorityKp: Keypair
    extraSigners?: Keypair[]
    cuLimit: number
    requirePositive331Delta: boolean
    execute: boolean
  },
): Promise<SimAndSendResult> {
  const { label, lane, ixs, manager, authorityKp, extraSigners = [], cuLimit, requirePositive331Delta, execute } = args
  const feePayerStr = manager.publicKey.toBase58()
  const authStr = authorityKp.publicKey.toBase58()
  const authIs331 = authStr === feePayerStr
  const signers: Keypair[] = [...(authIs331 ? [manager] : [manager, authorityKp]), ...extraSigners]

  const buildSigned = (blockhash: string) => {
    const tx = new Transaction()
    tx.feePayer = manager.publicKey
    tx.recentBlockhash = blockhash
    tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: cuLimit }))
    tx.add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIO_FEE_MICRO_LAMPORTS }))
    for (const ix of ixs) tx.add(ix)
    const vtx = new VersionedTransaction(tx.compileMessage())
    vtx.sign(signers)
    const raw = Buffer.from(vtx.serialize())
    return { vtx, raw }
  }

  let pre331 = 0
  let preAuth = 0
  let post331 = 0
  let postAuth = 0
  let cu = 0
  let rawBytes = Buffer.alloc(0)
  let lastValidBlockHeight = 0
  let concurrentMoved = false

  for (let attempt = 0; attempt < 3; attempt++) {
    const [bal331Before, balAuthBefore, bh] = await Promise.all([
      rpc.call((c) => c.getBalance(manager.publicKey, 'confirmed'), `${label}:bal331Before`),
      authIs331
        ? Promise.resolve(0)
        : rpc.call((c) => c.getBalance(authorityKp.publicKey, 'confirmed'), `${label}:balAuthBefore`),
      rpc.call((c) => c.getLatestBlockhash('confirmed'), `${label}:bh`),
    ])
    pre331 = bal331Before
    preAuth = authIs331 ? bal331Before : balAuthBefore
    lastValidBlockHeight = bh.lastValidBlockHeight

    const built = buildSigned(bh.blockhash)
    rawBytes = built.raw
    if (rawBytes.length > 1232) {
      throw new Error(`TX_EXCEEDS_1232B [${label}]: ${rawBytes.length} B`)
    }

    const inspectAddrs = authIs331 ? [feePayerStr] : [feePayerStr, authStr]
    const simResp = await rpc.call(
      (c) =>
        c.simulateTransaction(built.vtx, {
          sigVerify: true,
          replaceRecentBlockhash: false,
          commitment: 'confirmed',
          accounts: {
            encoding: 'base64',
            addresses: inspectAddrs,
          },
        }),
      `${label}:sim`,
    )
    const val = simResp.value
    if (val.err) {
      return {
        label,
        lane,
        authority: authStr,
        status: 'FAILED',
        bytes: rawBytes.length,
        cu: val.unitsConsumed ?? 0,
        sigVerify: true,
        pre331Lamports: pre331,
        post331Lamports: pre331,
        simDelta331Lamports: 0,
        preAuthLamports: preAuth,
        postAuthLamports: preAuth,
        simDeltaAuthLamports: 0,
        concurrentBalanceMoved: false,
        sig: null,
        error: `SIM_ERR:${JSON.stringify(val.err)} logs=${(val.logs ?? []).slice(-6).join(' | ')}`,
      }
    }

    const expectedLen = inspectAddrs.length
    if (!Array.isArray(val.accounts) || val.accounts.length < expectedLen || !val.accounts[0]) {
      throw new Error(`SIM_POST_ACCOUNTS_MISSING [${label}]: got ${val.accounts?.length ?? 0}, expected ${expectedLen}`)
    }
    post331 = val.accounts[0].lamports
    postAuth = authIs331 ? post331 : val.accounts[1] ? val.accounts[1].lamports : 0
    cu = val.unitsConsumed ?? 0

    const bal331After = await rpc.call((c) => c.getBalance(manager.publicKey, 'confirmed'), `${label}:bal331After`)
    concurrentMoved = bal331Before !== bal331After
    if (!concurrentMoved) break
    log(`  [retry-bracket] ${label}: 331n moved mid-sim (${bal331Before} -> ${bal331After}); retrying...`)
    await sleep(500)
  }

  const simDelta331 = post331 - pre331
  const simDeltaAuth = authIs331 ? 0 : postAuth - preAuth

  // Strict OPSEC & profitability gates BEFORE broadcast
  if (!authIs331 && simDeltaAuth !== 0) {
    return {
      label,
      lane,
      authority: authStr,
      status: 'FAILED',
      bytes: rawBytes.length,
      cu,
      sigVerify: true,
      pre331Lamports: pre331,
      post331Lamports: post331,
      simDelta331Lamports: simDelta331,
      preAuthLamports: preAuth,
      postAuthLamports: postAuth,
      simDeltaAuthLamports: simDeltaAuth,
      concurrentBalanceMoved: concurrentMoved,
      sig: null,
      error: `OPSEC_BLOCK: simDeltaAuth=${simDeltaAuth} !== 0 on ${authStr}`,
    }
  }
  if (requirePositive331Delta && simDelta331 <= 0) {
    return {
      label,
      lane,
      authority: authStr,
      status: 'FAILED',
      bytes: rawBytes.length,
      cu,
      sigVerify: true,
      pre331Lamports: pre331,
      post331Lamports: post331,
      simDelta331Lamports: simDelta331,
      preAuthLamports: preAuth,
      postAuthLamports: postAuth,
      simDeltaAuthLamports: simDeltaAuth,
      concurrentBalanceMoved: concurrentMoved,
      sig: null,
      error: `UNPROFITABLE_BLOCK: simDelta331=${simDelta331} <= 0`,
    }
  }

  log(
    `SIM OK [${label}] bytes=${rawBytes.length} cu=${cu} delta331=${simDelta331 >= 0 ? '+' : ''}${(simDelta331 / LAMPORTS_PER_SOL).toFixed(6)} SOL ` +
      `deltaAuth=${simDeltaAuth} sigVerify=true (${execute ? 'BROADCASTING' : 'DRY-RUN'})`,
  )

  if (!execute) {
    return {
      label,
      lane,
      authority: authStr,
      status: 'SIM_OK',
      bytes: rawBytes.length,
      cu,
      sigVerify: true,
      pre331Lamports: pre331,
      post331Lamports: post331,
      simDelta331Lamports: simDelta331,
      preAuthLamports: preAuth,
      postAuthLamports: postAuth,
      simDeltaAuthLamports: simDeltaAuth,
      concurrentBalanceMoved: concurrentMoved,
      sig: null,
    }
  }

  // LIVE broadcast + strict confirmByPolling + conf.err check
  const sig = await rpc.primary.sendRawTransaction(rawBytes, { skipPreflight: true, maxRetries: 3 })
  log(`SENT [${label}] ${sig}`)
  const conf = await confirmByPolling(rpc.primary, sig, lastValidBlockHeight, 90_000, rawBytes)
  if (conf.err) {
    log(`FAILED ON-CHAIN [${label}] ${sig}: ${JSON.stringify(conf.err)}`)
    return {
      label,
      lane,
      authority: authStr,
      status: 'FAILED',
      bytes: rawBytes.length,
      cu,
      sigVerify: true,
      pre331Lamports: pre331,
      post331Lamports: post331,
      simDelta331Lamports: simDelta331,
      preAuthLamports: preAuth,
      postAuthLamports: postAuth,
      simDeltaAuthLamports: simDeltaAuth,
      concurrentBalanceMoved: concurrentMoved,
      sig,
      error: `CONF_ERR:${JSON.stringify(conf.err)}`,
    }
  }
  log(`CONFIRMED [${label}] ${sig} (+${(simDelta331 / LAMPORTS_PER_SOL).toFixed(6)} SOL -> 331n)`)
  return {
    label,
    lane,
    authority: authStr,
    status: 'CONFIRMED',
    bytes: rawBytes.length,
    cu,
    sigVerify: true,
    pre331Lamports: pre331,
    post331Lamports: post331,
    simDelta331Lamports: simDelta331,
    preAuthLamports: preAuth,
    postAuthLamports: postAuth,
    simDeltaAuthLamports: simDeltaAuth,
    concurrentBalanceMoved: concurrentMoved,
    sig,
  }
}

const jsonReplacer = (_k: string, v: unknown) => (typeof v === 'bigint' ? v.toString() : v)

function writeJsonAtomic(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 })
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(data, jsonReplacer, 2), { mode: 0o600 })
  fs.renameSync(tmp, filePath)
}

// ------------------------------------------------------------------- Main
async function main(): Promise<void> {
  const cli = parseCliArgs()
  const rpc = new ResilientRpc()
  const manager = loadManagerKeypair()
  let orcaAuth: Keypair | null = null
  try {
    orcaAuth = loadOrcaAuthKeypair()
  } catch {
    orcaAuth = null
  }
  const signers = new ZeroLeakSignerLoader(manager, orcaAuth)
  const { protectedMints, protectedAtas, protectedLuts } = loadDynamicProtectedSets()

  log(
    `=== 40_global_lut_and_straggler_reclaimer | mode=${cli.mode.toUpperCase()} lanes=[${[...cli.lanes].join(',')}] ` +
      `feePayer=${manager.publicKey.toBase58().slice(0, 8)}.. splitRecipient=${PROCEEDS_SPLIT_RECIPIENT_STR.slice(0, 8)}.. ===`,
  )
  if (!cli.execute && (cli.explicitExecute || cli.explicitDryRun || cli.envDryRun !== '0')) {
    log('[guardrail] Fail-closed: BOTH DRY_RUN=0 AND --execute (without --dry-run/--plan) required for live -> FORCING DRY-RUN')
  }

  const results: SimAndSendResult[] = []
  const auditSummary: Record<string, unknown> = {
    mode: cli.mode,
    dryRun: !cli.execute,
    lanes: [...cli.lanes],
    stateMutated: false,
  }

  let totalPlannedNetLamports = 0
  let totalConfirmedNetLamports = 0
  let totalAccruedSplitLamports = 0n

  // =========================================================================
  // LANE 1: EMPTY SPL & TOKEN-2022 ATAs (WzMaL78s, 12Nqk2jy)
  // =========================================================================
  if (cli.lanes.has('empty-atas')) {
    const emptyLaneInfo: Array<Record<string, unknown>> = []
    for (const walletStr of EMPTY_ATA_WALLETS) {
      const kp = signers.resolve(walletStr)
      if (!kp) {
        log(`[empty-atas] SKIP ${walletStr.slice(0, 8)}: no local signer`)
        emptyLaneInfo.push({ wallet: walletStr, status: 'missing_signer' })
        continue
      }
      const ownerPk = new PublicKey(walletStr)
      const closeables: Array<{ ata: PublicKey; mint: string; program: PublicKey; lamports: number }> = []
      let protectedSkipped = 0
      let withheldSkipped = 0
      let externalCloseAuthSkipped = 0
      let confidentialSkipped = 0

      for (const prog of [TOKEN_PROGRAM, TOKEN_2022_PROGRAM]) {
        const resp = await rpc.call(
          (c) => c.getParsedTokenAccountsByOwner(ownerPk, { programId: prog }, 'confirmed'),
          `empty-atas:${walletStr.slice(0, 6)}:${prog.toBase58().slice(0, 6)}`,
        )
        for (const item of resp.value) {
          const parsed = (item.account.data as { parsed?: { info?: Record<string, unknown> } })?.parsed?.info
          if (!parsed) continue
          const tokenAmt = (parsed.tokenAmount as { amount?: string } | undefined)?.amount ?? '1'
          const state = String(parsed.state ?? '')
          const mint = String(parsed.mint ?? '')
          if (BigInt(tokenAmt) !== 0n || state === 'frozen') continue

          const closeAuthority = typeof parsed.closeAuthority === 'string' ? parsed.closeAuthority : null
          if (closeAuthority && closeAuthority !== walletStr) {
            externalCloseAuthSkipped++
            continue
          }

          const ataStr = item.pubkey.toBase58()
          if (protectedAtas.has(ataStr) || protectedMints.has(mint)) {
            protectedSkipped++
            continue
          }
          let withheld = 0n
          let hasConfidential = false
          const exts = parsed.extensions as Array<{ extension?: string; state?: { withheldAmount?: string | number } }> | undefined
          if (Array.isArray(exts)) {
            for (const ext of exts) {
              if (ext.extension === 'transferFeeAmount') {
                withheld += BigInt(ext.state?.withheldAmount ?? 0)
              } else if (ext.extension === 'confidentialTransferAccount') {
                hasConfidential = true
              }
            }
          }
          if (withheld > 0n) {
            withheldSkipped++
            continue
          }
          if (hasConfidential) {
            confidentialSkipped++
            continue
          }
          closeables.push({ ata: item.pubkey, mint, program: prog, lamports: item.account.lamports })
        }
      }

      const estLam = closeables.reduce((s, a) => s + a.lamports, 0)
      log(
        `[empty-atas] ${walletStr.slice(0, 8)}: closeable=${closeables.length} (${(estLam / LAMPORTS_PER_SOL).toFixed(6)} SOL) ` +
          `extCloseAuthSkipped=${externalCloseAuthSkipped} confidentialSkipped=${confidentialSkipped} protectedSkipped=${protectedSkipped} withheldSkipped=${withheldSkipped}`,
      )
      emptyLaneInfo.push({
        wallet: walletStr,
        closeableCount: closeables.length,
        estLamports: estLam,
        estSol: Number((estLam / LAMPORTS_PER_SOL).toFixed(6)),
        externalCloseAuthSkipped,
        confidentialSkipped,
        protectedSkipped,
        withheldSkipped,
      })

      if (cli.mode === 'plan' || closeables.length === 0) continue

      // Dynamically batch CloseAccount ixs to stay strictly <= 1,215 B
      const batches: Array<typeof closeables> = []
      let cur: typeof closeables = []
      for (const item of closeables) {
        const trial = [...cur, item]
        const trialIxs = trial.map((x) =>
          createCloseAccountInstruction(x.ata, manager.publicKey, ownerPk, [], x.program),
        )
        const bytesEst = measureLegacyBytes(trialIxs, manager.publicKey, [kp])
        if (cur.length > 0 && (bytesEst > MAX_LEGACY_BYTES || trial.length > 22)) {
          batches.push(cur)
          cur = [item]
        } else {
          cur = trial
        }
      }
      if (cur.length > 0) batches.push(cur)

      for (let bIdx = 0; bIdx < batches.length; bIdx++) {
        const batch = batches[bIdx]!
        const ixs = batch.map((x) =>
          createCloseAccountInstruction(x.ata, manager.publicKey, ownerPk, [], x.program),
        )
        const res = await simulateAndMaybeBroadcast(rpc, {
          label: `empty-atas:${walletStr.slice(0, 6)}:batch${bIdx + 1}/${batches.length}(${batch.length})`,
          lane: 'empty-atas',
          ixs,
          manager,
          authorityKp: kp,
          cuLimit: Math.min(400_000, 15_000 + batch.length * 10_000),
          requirePositive331Delta: true,
          execute: cli.execute,
        })
        results.push(res)
        if (res.status === 'SIM_OK' || res.status === 'CONFIRMED') {
          totalPlannedNetLamports += res.simDelta331Lamports
        }
        if (res.status === 'CONFIRMED' && res.simDelta331Lamports > 0) {
          totalConfirmedNetLamports += res.simDelta331Lamports
          const splitSt = accruePendingProceedsSplit({
            source: SPLIT_SOURCE,
            grossLamports: BigInt(res.simDelta331Lamports),
            label: res.label,
            dryRun: false,
          })
          totalAccruedSplitLamports = BigInt(splitSt.pendingLamports)
        }
      }
    }
    auditSummary.emptyAtas = emptyLaneInfo
  }

  // =========================================================================
  // LANE 2: PUMPSWAP CREATOR FEE VAULTS (WzMaL78s, HJRraDa7)
  // =========================================================================
  if (cli.lanes.has('pumpswap-creator-fees')) {
    const [eventAuthority] = PublicKey.findProgramAddressSync([Buffer.from('__event_authority')], PUMPSWAP_PROGRAM)
    const psLaneInfo: Array<Record<string, unknown>> = []

    for (const walletStr of PUMPSWAP_CREATOR_WALLETS) {
      const kp = signers.resolve(walletStr)
      if (!kp) {
        psLaneInfo.push({ wallet: walletStr, status: 'missing_signer' })
        continue
      }
      const creatorPk = new PublicKey(walletStr)

      // Strict OPSEC clean-wallet gate: verify NOT nonce-hijacked (dataLen=80) and NOT T22 mint!
      const creatorAcc = await rpc.call((c) => c.getAccountInfo(creatorPk, 'confirmed'), `pswap:opsec:${walletStr.slice(0, 6)}`)
      const isCleanEoa =
        creatorAcc === null ||
        (creatorAcc.owner.equals(SystemProgram.programId) && creatorAcc.data.length === 0)
      if (!isCleanEoa) {
        log(`[pumpswap] OPSEC HARD-BLOCK ${walletStr.slice(0, 8)}: owner=${creatorAcc?.owner.toBase58()} len=${creatorAcc?.data.length}`)
        psLaneInfo.push({ wallet: walletStr, status: 'opsec_blocked_dirty_wallet' })
        continue
      }

      const [vaultAuth] = PublicKey.findProgramAddressSync([Buffer.from('creator_vault'), creatorPk.toBuffer()], PUMPSWAP_PROGRAM)
      const vaultAta = deriveAta(vaultAuth, WSOL_MINT, TOKEN_PROGRAM)
      const vaultInfo = await rpc.call((c) => c.getAccountInfo(vaultAta, 'confirmed'), `pswap:vault:${walletStr.slice(0, 6)}`)
      const amountLam = vaultInfo && vaultInfo.data.length >= 72 ? vaultInfo.data.readBigUInt64LE(64) : 0n
      log(`[pumpswap] ${walletStr.slice(0, 8)}: creatorVault=${vaultAuth.toBase58().slice(0, 8)} amount=${(Number(amountLam) / LAMPORTS_PER_SOL).toFixed(6)} SOL`)
      psLaneInfo.push({
        wallet: walletStr,
        vaultAuth: vaultAuth.toBase58(),
        vaultAta: vaultAta.toBase58(),
        amountLamports: amountLam.toString(),
        amountSol: Number((Number(amountLam) / LAMPORTS_PER_SOL).toFixed(6)),
      })

      if (cli.mode === 'plan' || amountLam < MIN_PUMPSWAP_CLAIM_LAMPORTS) continue

      // Check whether canonical WSOL ATA has been hijacked (owner !== creatorPk, e.g. WzMaL78s -> 1251FVzm...)!
      // If hijacked, bypass it cleanly with a brand-new ephemeral WSOL token account owned by creatorPk,
      // created & closed atomically to 331n in the SAME tx so the attacker receives 0 lamports!
      const canonicalWsolAta = deriveAta(creatorPk, WSOL_MINT, TOKEN_PROGRAM)
      const canonicalInfo = await rpc.call((c) => c.getAccountInfo(canonicalWsolAta, 'confirmed'), `pswap:ata:${walletStr.slice(0, 6)}`)
      const canonicalOwner =
        canonicalInfo && canonicalInfo.data.length >= 64
          ? new PublicKey(canonicalInfo.data.subarray(32, 64)).toBase58()
          : null
      const canonicalHijacked = canonicalOwner !== null && canonicalOwner !== walletStr

      let destWsolAcc = canonicalWsolAta
      const extraSigners: Keypair[] = []
      const ixs: TransactionInstruction[] = []

      if (canonicalHijacked) {
        const ephemKp = Keypair.generate()
        extraSigners.push(ephemKp)
        destWsolAcc = ephemKp.publicKey
        const tokRent = await rpc.call((c) => c.getMinimumBalanceForRentExemption(ACCOUNT_SIZE), 'pswap:tokRent')
        log(
          `[pumpswap] ${walletStr.slice(0, 8)}: canonical WSOL ATA hijacked by ${canonicalOwner.slice(0, 8)} -> using EPHEMERAL WSOL bypass!`,
        )
        ixs.push(
          SystemProgram.createAccount({
            fromPubkey: manager.publicKey,
            newAccountPubkey: ephemKp.publicKey,
            lamports: tokRent,
            space: ACCOUNT_SIZE,
            programId: TOKEN_PROGRAM,
          }),
          createInitializeAccountInstruction(ephemKp.publicKey, WSOL_MINT, creatorPk, TOKEN_PROGRAM),
        )
      } else {
        ixs.push(
          createAssociatedTokenAccountIdempotentInstruction(
            manager.publicKey,
            canonicalWsolAta,
            creatorPk,
            WSOL_MINT,
            TOKEN_PROGRAM,
          ),
        )
      }

      ixs.push(
        new TransactionInstruction({
          programId: PUMPSWAP_PROGRAM,
          keys: [
            { pubkey: WSOL_MINT, isSigner: false, isWritable: false },
            { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
            { pubkey: creatorPk, isSigner: false, isWritable: false },
            { pubkey: vaultAuth, isSigner: false, isWritable: false },
            { pubkey: vaultAta, isSigner: false, isWritable: true },
            { pubkey: destWsolAcc, isSigner: false, isWritable: true },
            { pubkey: eventAuthority, isSigner: false, isWritable: false },
            { pubkey: PUMPSWAP_PROGRAM, isSigner: false, isWritable: false },
          ],
          data: PSWAP_COLLECT_COIN_CREATOR_FEE_DISC,
        }),
        createCloseAccountInstruction(destWsolAcc, manager.publicKey, creatorPk, [], TOKEN_PROGRAM),
      )

      const res = await simulateAndMaybeBroadcast(rpc, {
        label: `pumpswap-creator-fee:${walletStr.slice(0, 6)}${canonicalHijacked ? ':ephem-bypass' : ''}`,
        lane: 'pumpswap-creator-fees',
        ixs,
        manager,
        authorityKp: kp,
        extraSigners,
        cuLimit: 120_000,
        requirePositive331Delta: true,
        execute: cli.execute,
      })
      results.push(res)
      if (res.status === 'SIM_OK' || res.status === 'CONFIRMED') {
        totalPlannedNetLamports += res.simDelta331Lamports
      }
      if (res.status === 'CONFIRMED' && res.simDelta331Lamports > 0) {
        totalConfirmedNetLamports += res.simDelta331Lamports
        const splitSt = accruePendingProceedsSplit({
          source: SPLIT_SOURCE,
          grossLamports: BigInt(res.simDelta331Lamports),
          label: res.label,
          dryRun: false,
        })
        totalAccruedSplitLamports = BigInt(splitSt.pendingLamports)
      }
    }
    auditSummary.pumpSwapCreatorFees = psLaneInfo
  }

  // =========================================================================
  // LANE 3: LIVE ADDRESS LOOKUP TABLES ACROSS ALL 10 CENSUS-MATCHED AUTHORITIES
  // =========================================================================
  if (cli.lanes.has('alt-reclaim')) {
    const curSlot = await rpc.call((c) => c.getSlot('confirmed'), 'alt:getSlot')
    const altAudit: Array<Record<string, unknown>> = []

    for (const authStr of LUT_CENSUS_AUTHORITIES) {
      const rows = await rpc.call(
        (c) =>
          c.getProgramAccounts(ALT_PROGRAM, {
            commitment: 'confirmed',
            dataSlice: { offset: 0, length: 56 },
            filters: [{ memcmp: { offset: 22, bytes: authStr } }],
          }),
        `alt:gpa:${authStr.slice(0, 6)}`,
      )
      const closeReady: Array<{ pk: PublicKey; lamports: number }> = []
      const activeUnused: Array<{ pk: PublicKey; lamports: number }> = []
      let coolingCount = 0
      let protectedCount = 0

      for (const r of rows) {
        const raw = r.account.data
        if (raw.length < 56 || raw[21] !== 1) continue
        const parsedAuth = new PublicKey(raw.subarray(22, 54)).toBase58()
        if (parsedAuth !== authStr) continue
        const lutStr = r.pubkey.toBase58()
        if (protectedLuts.has(lutStr)) {
          protectedCount++
          continue
        }
        const deactSlot = raw.readBigUInt64LE(4)
        if (deactSlot === U64_MAX) {
          activeUnused.push({ pk: r.pubkey, lamports: r.account.lamports })
        } else if (BigInt(curSlot) > deactSlot + 512n) {
          closeReady.push({ pk: r.pubkey, lamports: r.account.lamports })
        } else {
          coolingCount++
        }
      }

      const kp = signers.resolve(authStr)
      const totLam = [...closeReady, ...activeUnused].reduce((s, x) => s + x.lamports, 0)
      if (rows.length > 0) {
        log(
          `[alt-reclaim] ${authStr.slice(0, 8)}: live=${rows.length} (ready=${closeReady.length}, active=${activeUnused.length}, cool=${coolingCount}, prot=${protectedCount}) ` +
            `sol=${(totLam / LAMPORTS_PER_SOL).toFixed(6)} signer=${kp ? 'READY' : 'MISSING_LOCAL_VAULT'}`,
        )
      }
      altAudit.push({
        authority: authStr,
        liveCount: rows.length,
        closeReady: closeReady.length,
        activeUnused: activeUnused.length,
        cooling: coolingCount,
        protected: protectedCount,
        lamports: totLam,
        signerAvailable: kp !== null,
      })

      if (!kp || cli.mode === 'plan') continue
      const authPk = new PublicKey(authStr)

      // Close cooled-down ALTs -> 331n
      if (closeReady.length > 0) {
        const ixs = closeReady.slice(0, 18).map((x) =>
          AddressLookupTableProgram.closeLookupTable({
            lookupTable: x.pk,
            authority: authPk,
            recipient: manager.publicKey,
          }),
        )
        const res = await simulateAndMaybeBroadcast(rpc, {
          label: `alt-close:${authStr.slice(0, 6)}(${ixs.length})`,
          lane: 'alt-reclaim',
          ixs,
          manager,
          authorityKp: kp,
          cuLimit: 120_000,
          requirePositive331Delta: true,
          execute: cli.execute,
        })
        results.push(res)
        if (res.status === 'SIM_OK' || res.status === 'CONFIRMED') totalPlannedNetLamports += res.simDelta331Lamports
        if (res.status === 'CONFIRMED' && res.simDelta331Lamports > 0) {
          totalConfirmedNetLamports += res.simDelta331Lamports
          const splitSt = accruePendingProceedsSplit({
            source: SPLIT_SOURCE,
            grossLamports: BigInt(res.simDelta331Lamports),
            label: res.label,
            dryRun: false,
          })
          totalAccruedSplitLamports = BigInt(splitSt.pendingLamports)
        }
      }

      // Deactivate active unused ALTs (if any signable!)
      if (activeUnused.length > 0) {
        const ixs = activeUnused.slice(0, 18).map((x) =>
          AddressLookupTableProgram.deactivateLookupTable({
            lookupTable: x.pk,
            authority: authPk,
          }),
        )
        const res = await simulateAndMaybeBroadcast(rpc, {
          label: `alt-deactivate:${authStr.slice(0, 6)}(${ixs.length})`,
          lane: 'alt-reclaim',
          ixs,
          manager,
          authorityKp: kp,
          cuLimit: 120_000,
          requirePositive331Delta: false,
          execute: cli.execute,
        })
        results.push(res)
      }
    }
    auditSummary.altReclaim = altAudit
  }

  // Combined >= $1.10 Swig-safe proceeds split flush (ONLY on confirmed live execution!)
  let flushSummary: unknown = null
  if (cli.execute && totalConfirmedNetLamports > 0 && !cli.skipFlush) {
    try {
      flushSummary = await flushCombinedProceedsSplits({
        conn: rpc.primary,
        manager,
        dryRun: false,
      })
    } catch (e) {
      log(`[proceeds-split] combined flush deferred (${String(e).slice(0, 120)}) — Keeper will auto-flush once >= $1.10`)
      flushSummary = { action: 'deferred_error', error: String(e).slice(0, 120) }
    }
  }

  // Persist state ONLY on live --execute (ZERO dry-run state mutation!)
  const failedCount = results.filter((r) => r.status === 'FAILED').length
  const passedCount = results.filter((r) => r.status === 'SIM_OK' || r.status === 'CONFIRMED').length
  if (cli.execute) {
    const stateDoc = {
      schemaVersion: '1.0.0',
      updatedAtUtc: new Date().toISOString(),
      recipient: manager.publicKey.toBase58(),
      splitRecipient: PROCEEDS_SPLIT_RECIPIENT_STR,
      totalConfirmedNetLamports,
      totalConfirmedNetSol: Number((totalConfirmedNetLamports / LAMPORTS_PER_SOL).toFixed(9)),
      accruedSplitPendingLamports: totalAccruedSplitLamports.toString(),
      flushSummary,
      txs: results,
    }
    writeJsonAtomic(GLOBAL_RENT_RECLAIM_STATE_FILE, stateDoc)
    auditSummary.stateMutated = true
  }

  auditSummary.txCount = results.length
  auditSummary.passedCount = passedCount
  auditSummary.failedCount = failedCount
  auditSummary.totalPlannedNetLamports = totalPlannedNetLamports
  auditSummary.totalPlannedNetSol = Number((totalPlannedNetLamports / LAMPORTS_PER_SOL).toFixed(6))
  auditSummary.totalConfirmedNetLamports = totalConfirmedNetLamports
  auditSummary.totalConfirmedNetSol = Number((totalConfirmedNetLamports / LAMPORTS_PER_SOL).toFixed(6))
  auditSummary.flushSummary = flushSummary
  auditSummary.txs = results

  console.log(JSON.stringify(auditSummary, jsonReplacer, 2))
  if (failedCount > 0) process.exit(1)
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(`[40_global_lut_and_straggler_reclaimer FATAL] ${String(err)}`)
    process.exit(1)
  })
}
