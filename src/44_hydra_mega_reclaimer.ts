#!/usr/bin/env bun
/**
 * 44_hydra_mega_reclaimer.ts — Wave 2 Live Metaplex Hydra + Codex SIMD-0194 Recovery Sweeper (#553)
 *
 * Recovers ~+5.04 SOL (~$358) of 100%-owned, zero-third-party-harm SOL directly into 331n (feePayer)
 * using Solana Transaction `v1` (`0x81`, <= 3,950 B, zero ALT) with local Ed25519 signature verification:
 *
 *   - Lane H1 (`staccNft138`, 1 tx -> +1.346 SOL):
 *       Metaplex Hydra NFT Fanout `6k4YMDPLN5zm1xh1F6273qD9Cd3AJMdF8hvcSUnZwkCM` ("staccNft138",
 *       authority = `JARehRjG` owned, live vault `2TE4u2xQ` = 1.352785 SOL, `totalMembers === 0`,
 *       `availShares === totalShares === 5,000 / 5,000 = 100% unallocated`!).
 *       Uses Anchor `init` pre-funding bypass (`331n` transfers exact 1,955,760 lamports rent to
 *       `voucherPda` so `process_add_member_nft` skips SystemProgram debit on program-owned `JARehRjG`!)
 *       followed atomically by `process_distribute_nft(distributeForMint=false, member=331n)` ->
 *       +1.346233 SOL net straight to `331n` with `deltaJAR === 0` (NFT `D79vMJwE` untouched in `331n`!).
 *
 *   - Lane H2 (`hydra-vouchers`, ~85 v1 txs, up to 26 vouchers/tx -> +3.688 SOL):
 *       1,886 owned `FanoutMembershipVoucher` accounts across 23 live-verified ZERO-VAULT
 *       (`nativeVault <= 0.005 SOL` — ZERO distributable member funds, 100% Stacc-paid voucher rent!)
 *       NFT & Wallet Hydra fanouts (`5sBpMQ` 1,516 vouchers = +2.965 SOL; `99VXri` 299 = +0.585 SOL;
 *       `F9fER1` 33 = +0.065 SOL; `JARehRjG` 25 = +0.049 SOL; `89VB5U` 8 = +0.016 SOL; `Gf3sbc` 5 = +0.010 SOL).
 *       For each non-anchor voucher `V_i`, atomically runs:
 *         `process_transfer_shares(V_i -> anchor)` (if live `shares > 0`) +
 *         `process_remove_member(voucher = V_i, destination = 331n)` ->
 *       100% of rent goes directly to `331n` with `deltaAuth === 0` even on nonce-hijacked/program-owned authorities!
 *       STRICTLY skips any funded vault (`> 0.005 SOL`) or Token-model fanout (`Custom:6022`).
 *
 *   - Lane H3 (`t22-w2`, 3 txs -> +0.010 SOL):
 *       6 newly discovered Codex pre-SIMD-0194 Token-2022 mints + 2 retained T22 ATAs via lossless
 *       `WithdrawExcessLamports [38](dest = 331n)` (`deltaAuth === 0`, zero token/metadata mutation).
 *
 *   - Split (`Fy61NW`):
 *       Accrues 1% of every confirmed recovery into `state/proceeds_split_hydra_mega.json` via
 *       `lib_proceeds_split.ts` v2 and executes ONE clean >= $1.10 combined sweep via
 *       `flushCombinedProceedsSplits` at wave completion (~+0.0504 SOL / ~$3.58 Swig-credited!).
 *
 * HARD FAIL-CLOSED GUARDRAILS:
 *   1. Default is strictly DRY_RUN=1. LIVE broadcast requires BOTH `DRY_RUN=0` AND `--execute`
 *      (and NO `--dry-run` / `--plan`). `--dry-run` or `DRY_RUN=1` ALWAYS overrides `--execute`.
 *   2. ZERO DRY-RUN STATE MUTATION: Never writes `state/hydra_mega_w2_state.json`,
 *      `state/proceeds_split_hydra_mega.json`, or any lockfile under DRY_RUN=1 / --plan.
 *   3. STRICT OPSEC:
 *      - Loads vault keypairs strictly IN-MEMORY; NEVER prints, logs, or persists any secret bytes or local paths.
 *      - Always uses `feePayer = 331n` (manager keypair), verified on `v1` wire header + local Ed25519 check.
 *      - Asserts `simDeltaSigner === 0` on EVERY non-331n signer (`val.accounts` strict length & null check!).
 *      - Asserts `simDelta331 > 0` and `post331 >= 0.25 SOL` on EVERY recovery tx.
 *      - Simulates EVERY tx with `sigVerify: true, replaceRecentBlockhash: false` inside a tight
 *        `preBefore === preAfter` balance bracket BEFORE broadcast.
 *      - Passes `(conn, sig, lastValidBlockHeight, 90_000, rawBytes)` to `confirmByPolling` and gates
 *        proceeds-split accrual strictly on `conf.err === null`.
 *      - NEVER touches active `toroSOL` pools/positions, `Holosol` stake, or funded third-party Hydra vaults!
 *
 * Usage:
 *   DRY_RUN=1 bun run src/44_hydra_mega_reclaimer.ts --plan
 *   DRY_RUN=1 bun run src/44_hydra_mega_reclaimer.ts
 *   DRY_RUN=0 bun run src/44_hydra_mega_reclaimer.ts --execute
 *   DRY_RUN=0 bun run src/44_hydra_mega_reclaimer.ts --execute --lanes=staccNft138,hydra-vouchers,t22-w2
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
  SYSVAR_RENT_PUBKEY,
  TransactionInstruction,
} from '@solana/web3.js'
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from '@solana/spl-token'
import { loadManagerKeypair, RPC_URL, STATE_DIR, WSOL_MINT } from './config'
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

// ------------------------------------------------------------------- constants & program IDs
export const HYDRA_W2_STATE_FILE = path.join(STATE_DIR, 'hydra_mega_w2_state.json')
export const HYDRA_MAX_V1_BYTES = 3_950
export const MIN_POST_331_LAMPORTS = 250_000_000n // Keep 331n >= 0.25 SOL strictly
export const DEFAULT_V1_PRIO_FEE_LAMPORTS = Number(process.env.HYDRA_PRIO_FEE_LAMPORTS ?? '5000')
export const ZERO_VAULT_MAX_LAMPORTS = 5_000_000 // <= 0.005 SOL strictly (empty rent-only vault)

const HYDRA_PROGRAM = new PublicKey('hyDQ4Nz1eYyegS6JfenyKwKzYxRsCWCriYSAjtzP4Vg')
const METAPLEX_METADATA_PROGRAM = new PublicKey('metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s')

const VAULT_FILENAMES = [
  'local_vault.json',
  'gmail_vault.json',
  'gdrive_vault.json',
  'gdrive_ft_vault.json',
  'blindspot_vault.json',
  'local_p2_vault.json',
  'gmail_p2_vault.json',
] as const

const DEFAULT_LANES = ['staccNft138', 'hydra-vouchers', 't22-w2'] as const
type LaneName = (typeof DEFAULT_LANES)[number]

function anchorDisc(name: string): Buffer {
  return crypto.createHash('sha256').update(`global:${name}`).digest().subarray(0, 8)
}

const DISC = {
  hydraAddMemberNft: anchorDisc('process_add_member_nft'),
  hydraDistributeNft: anchorDisc('process_distribute_nft'),
  hydraTransferShares: anchorDisc('process_transfer_shares'),
  hydraRemoveMember: anchorDisc('process_remove_member'),
}

const rentExemptMin = (len: number) => (128 + len) * 5080

// ------------------------------------------------------------------- Public On-Chain Targets
const STACC_NFT_138 = {
  fanout: new PublicKey('6k4YMDPLN5zm1xh1F6273qD9Cd3AJMdF8hvcSUnZwkCM'),
  vault: new PublicKey('2TE4u2xQxebuQZXey9xxKfjE8ED6zJsChPv7VSg2RdTE'),
  authority: 'JARehRjGUkkEShpjzfuV4ERJS25j8XhamL776FAktNGm',
  // Existing 331n SPL NFT with valid Metaplex Metadata (read-only during add/distribute; never moved or mutated!)
  nftMint: new PublicKey('D79vMJwE6LRLzjDmLKDNfw1qViMxwjDWLZ1QeJ4YPRtt'),
  nftAta: new PublicKey('MSWWsAYZNkkQEWjYGEjuT63pz4c7Rpi6Zhu7nvftHLJ'),
  voucherRentLamports: 1_955_760,
}

const ZERO_VAULT_HYDRA_AUTHORITIES = new Set<string>([
  '5sBpMQgTi7phxqRnErfbwx29vUsbUZoy1MLgY7aXuqeo',
  '99VXriv7RXJSypeJDBQtGRsak1n5o2NBzbtMXhHW2RNG',
  'F9fER1Cb8hmjapWGZDukzcEYshAUDbSFpbXkj9QuBaQj',
  'JARehRjGUkkEShpjzfuV4ERJS25j8XhamL776FAktNGm',
  '89VB5UmvopuCFmp5Mf8YPX28fGvvqn79afCgouQuPyhY',
  'Gf3sbc5Jb62jH7WcTr3WSNGDQLk1w6wcKMZXKK1SC1E6',
])

const T22_W2_MINTS = [
  '1GGLGe9uaMM6i1tD6CjmZuocbV8kYVs27F66hZWepd1',
  'cqKbvKhas6zHji1BDu9YNfmTVkYTwjXv8CcmWfGNws5',
  '23Cf1DBegunQ1ixecX1Xgm5EKVbEaRpDTZAJRjbDw1mz',
  '2fCLqDyW264jCGXEuhsoUqZVpNFTDvsxnKzp2Kan2nuc',
  'Ru1ruoNFB8z4NCBvawf9Au5zW4fQeQ5X36phEkxmx28',
  '3XhxcJy6MCV1H56oQmKMi9Ng26b3Sm71vY1bSCVcb8zX',
]

const T22_W2_ATAS = [
  'eMsyhQDATVRW9Crsmff2LQ4wDukRK2d2eSgsK2abYtg',
  'DCGCUpXH34gRk8jYdm3eimdojUHFEmp1BeRC774mVsNP',
]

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
  maxBatches: number | null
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

  const maxRaw = getVal('--max-batches')
  const maxBatches = maxRaw ? Math.max(1, Number(maxRaw)) : null

  return {
    mode,
    execute,
    explicitExecute,
    explicitDryRun,
    envDryRun,
    lanes,
    skipFlush: hasFlag('--skip-flush'),
    maxBatches,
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
    if (pks.length > 400) await sleep(50)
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

export interface PlannedV1Tx {
  lane: LaneName
  label: string
  wallet: string
  signerKps: Keypair[]
  expectedGrossLamports: number
  cuLimit: number
  ixs: TransactionInstruction[]
  closedTargetPks?: PublicKey[]
}

export interface ExecutedV1Receipt {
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
  targetsClosed: boolean
  sig: string | null
  error?: string
}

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
  const inspectTargets = (plan.closedTargetPks ?? []).slice(0, 4) // spot-check closure in accounts response
  const inspectPks = [manager.publicKey, ...nonPayerSigners.map((k) => k.publicKey), ...inspectTargets]
  const inspectAddrs = inspectPks.map((p) => p.toBase58())

  let rawBytes!: Uint8Array
  let txBase64 = ''
  let lastValidBlockHeight = 0
  let simUnits = 0
  let simDelta331 = 0
  let targetsClosed = true

  for (let attempt = 0; attempt < 4; attempt++) {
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
    if (compiled.txBytesLength > HYDRA_MAX_V1_BYTES || compiled.txBytesLength > V1_MAX_TX_BYTES) {
      throw new Error(`WIRE OVERFLOW [${plan.label}]: ${compiled.txBytesLength} B > ${HYDRA_MAX_V1_BYTES} B`)
    }
    for (let i = 0; i < compiled.signerPubkeys.length; i++) {
      if (!verifyV1Signature(compiled.messageBytes, compiled.signatures[i]!, new PublicKey(compiled.signerPubkeys[i]!))) {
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
        targetsClosed: false,
        sig: null,
        error: errStr,
      }
    }

    if (concurrentMoved) {
      if (attempt < 3) {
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
      targetsClosed: false,
      sig,
      error: errStr,
    }
  }
  log(`  [LIVE CONFIRMED] ${plan.label}: ${sig} (+${round(simDelta331 / LAMPORTS_PER_SOL, 6)} SOL -> 331n!)`)

  accruePendingProceedsSplit({
    source: 'hydra_mega',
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
    targetsClosed,
    sig,
  }
}

// ------------------------------------------------------------------- Lane Builders

/** Lane H1: staccNft138 100%-unallocated Hydra NFT vault (+1.346 SOL straight to 331n via Anchor pre-funding bypass!) */
async function planStaccNft138(
  conn: Connection,
  manager: Keypair,
  resolver: ZeroLeakVaultResolver,
): Promise<PlannedV1Tx[]> {
  const authKp = resolver.resolve(STACC_NFT_138.authority)
  if (!authKp) return []
  const [fanoutAcc, vaultAcc, ataAcc] = await getMultipleAccountsRetry(conn, [
    STACC_NFT_138.fanout,
    STACC_NFT_138.vault,
    STACC_NFT_138.nftAta,
  ])
  if (!fanoutAcc || !vaultAcc || !ataAcc) return []
  if (vaultAcc.lamports < 100_000_000) return [] // Already drained!

  const d = fanoutAcc.data
  const nameLen = d.readUInt32LE(40)
  let o = 44 + nameLen + 32
  const totalShares = d.readBigUInt64LE(o)
  o += 8
  const totalMembers = d.readBigUInt64LE(o)
  o += 8 + 8 + 8 + 2
  const availShares = d.readBigUInt64LE(o)
  // STRICT SAFETY GATE: ONLY execute when 100% unallocated (0 existing members, availShares === totalShares)
  if (totalMembers !== 0n || availShares !== totalShares || totalShares === 0n) {
    return []
  }

  const [metaPda] = PublicKey.findProgramAddressSync(
    [Buffer.from('metadata'), METAPLEX_METADATA_PROGRAM.toBuffer(), STACC_NFT_138.nftMint.toBuffer()],
    METAPLEX_METADATA_PROGRAM,
  )
  const [voucherPda] = PublicKey.findProgramAddressSync(
    [Buffer.from('fanout-membership'), STACC_NFT_138.fanout.toBuffer(), STACC_NFT_138.nftMint.toBuffer()],
    HYDRA_PROGRAM,
  )
  const [dummy1] = PublicKey.findProgramAddressSync(
    [Buffer.from('fanout-config'), STACC_NFT_138.fanout.toBuffer(), WSOL_MINT.toBuffer()],
    HYDRA_PROGRAM,
  )
  const [dummy2] = PublicKey.findProgramAddressSync(
    [Buffer.from('fanout-membership'), dummy1.toBuffer(), STACC_NFT_138.nftMint.toBuffer()],
    HYDRA_PROGRAM,
  )

  // Anchor `init` pre-funding bypass: 331n transfers exact voucher rent so `process_add_member_nft`
  // does NOT attempt SystemProgram debit on program-owned `JARehRjG` (`deltaJAR === 0`!)
  const ixPreFund = SystemProgram.transfer({
    fromPubkey: manager.publicKey,
    toPubkey: voucherPda,
    lamports: STACC_NFT_138.voucherRentLamports,
  })
  const addData = Buffer.alloc(16)
  DISC.hydraAddMemberNft.copy(addData, 0)
  addData.writeBigUInt64LE(totalShares, 8)
  const ixAdd = new TransactionInstruction({
    programId: HYDRA_PROGRAM,
    keys: [
      { pubkey: authKp.publicKey, isSigner: true, isWritable: true },
      { pubkey: STACC_NFT_138.fanout, isSigner: false, isWritable: true },
      { pubkey: voucherPda, isSigner: false, isWritable: true },
      { pubkey: STACC_NFT_138.nftMint, isSigner: false, isWritable: false },
      { pubkey: metaPda, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: addData,
  })
  const distData = Buffer.alloc(9)
  DISC.hydraDistributeNft.copy(distData, 0)
  distData[8] = 0 // distributeForMint = false (native SOL)
  const ixDist = new TransactionInstruction({
    programId: HYDRA_PROGRAM,
    keys: [
      { pubkey: manager.publicKey, isSigner: true, isWritable: true },
      { pubkey: manager.publicKey, isSigner: false, isWritable: true },
      { pubkey: STACC_NFT_138.nftAta, isSigner: false, isWritable: true },
      { pubkey: STACC_NFT_138.nftMint, isSigner: false, isWritable: false },
      { pubkey: voucherPda, isSigner: false, isWritable: true },
      { pubkey: STACC_NFT_138.fanout, isSigner: false, isWritable: true },
      { pubkey: STACC_NFT_138.vault, isSigner: false, isWritable: true },
      { pubkey: dummy1, isSigner: false, isWritable: true },
      { pubkey: dummy2, isSigner: false, isWritable: true },
      { pubkey: WSOL_MINT, isSigner: false, isWritable: false },
      { pubkey: manager.publicKey, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: distData,
  })

  return [
    {
      lane: 'staccNft138',
      label: 'hydra-unalloc:staccNft138:6k4YMD',
      wallet: STACC_NFT_138.authority,
      signerKps: [authKp],
      expectedGrossLamports: vaultAcc.lamports - STACC_NFT_138.voucherRentLamports - 7_500_000,
      cuLimit: 80_000,
      ixs: [ixPreFund, ixAdd, ixDist],
    },
  ]
}

/** Lane H2: 1,886 zero-vault owned Hydra NFT + Wallet vouchers packed <= 26 per v1 tx (~+3.688 SOL!) */
async function planHydraZeroVaultVouchers(
  conn: Connection,
  manager: Keypair,
  resolver: ZeroLeakVaultResolver,
): Promise<PlannedV1Tx[]> {
  const hydraCsvPath = path.join(
    os.homedir(),
    'Documents',
    'Codex',
    '2026-11-03',
    'task-10',
    'hydra_current_decoded',
    'hydra_all_accounts.csv',
  )
  if (!fs.existsSync(hydraCsvPath)) return []

  const lines = fs.readFileSync(hydraCsvPath, 'utf8').trim().split('\n').slice(1)
  const vaultPkByFanout = new Map<string, string>()
  const csvVaultSol = new Map<string, number>()
  const vouchersByFanout = new Map<string, Array<{ voucher: string; auth: string; model: string }>>()

  for (const l of lines) {
    const [account, type, auth, fanout, model, , , , , , solStr] = l.split(',')
    if (!auth || !fanout || !ZERO_VAULT_HYDRA_AUTHORITIES.has(auth)) continue
    if (type === 'NativeHoldingAccount') {
      vaultPkByFanout.set(fanout, account!)
      csvVaultSol.set(fanout, (csvVaultSol.get(fanout) ?? 0) + Number(solStr || 0))
    } else if (type === 'FanoutMembershipVoucher' && (model === 'NFT' || model === 'Wallet')) {
      const list = vouchersByFanout.get(fanout) ?? []
      list.push({ voucher: account!, auth, model })
      vouchersByFanout.set(fanout, list)
    }
  }

  // Filter strictly to zero-vault fanouts (CSV <= 0.005 SOL) with >= 2 vouchers
  const candidateFanouts = Array.from(vouchersByFanout.entries())
    .filter(([f, vs]) => vs.length >= 2 && (csvVaultSol.get(f) ?? 0) <= 0.005)
    .sort((a, b) => b[1].length - a[1].length)

  if (candidateFanouts.length === 0) return []

  // Live-verify EVERY fanout's account + NativeHoldingAccount on Helius RPC right now!
  const checkFanoutPks: PublicKey[] = []
  const checkVaultPks: PublicKey[] = []
  for (const [f] of candidateFanouts) {
    checkFanoutPks.push(new PublicKey(f))
    const vpk = vaultPkByFanout.get(f)
    checkVaultPks.push(
      vpk
        ? new PublicKey(vpk)
        : PublicKey.findProgramAddressSync([Buffer.from('fanout-native-account'), new PublicKey(f).toBuffer()], HYDRA_PROGRAM)[0],
    )
  }
  const [fanoutInfos, vaultInfos] = await Promise.all([
    getMultipleAccountsRetry(conn, checkFanoutPks),
    getMultipleAccountsRetry(conn, checkVaultPks),
  ])

  const safeFanouts: Array<{ fanoutPk: PublicKey; authStr: string; authKp: Keypair; model: string; voucherPks: PublicKey[] }> = []
  for (let i = 0; i < candidateFanouts.length; i++) {
    const [fStr, vs] = candidateFanouts[i]!
    const fAcc = fanoutInfos[i]
    const vAcc = vaultInfos[i]
    if (!fAcc || !fAcc.owner.equals(HYDRA_PROGRAM)) continue
    // HARD ETHICS & SAFETY GATE: vault lamports MUST be strictly <= 0.005 SOL live on-chain!
    if (vAcc && vAcc.lamports > ZERO_VAULT_MAX_LAMPORTS) continue
    // Verify live model byte is Wallet (0) or NFT (2), NEVER Token (1)
    const d = fAcc.data
    const authStr = new PublicKey(d.subarray(8, 40)).toBase58()
    const nLen = d.readUInt32LE(40)
    const modelByte = d[44 + nLen + 32 + 8 + 8 + 8 + 8 + 2 + 8]
    if (modelByte !== 0 && modelByte !== 2) continue
    const authKp = resolver.resolve(authStr)
    if (!authKp) continue
    safeFanouts.push({
      fanoutPk: new PublicKey(fStr),
      authStr,
      authKp,
      model: modelByte === 2 ? 'NFT' : 'Wallet',
      voucherPks: vs.map((v) => new PublicKey(v.voucher)),
    })
  }

  // Batch-fetch ALL live voucher accounts across all safe fanouts in one GMA pass!
  const allVoucherPks = safeFanouts.flatMap((sf) => sf.voucherPks)
  const allVoucherInfos = await getMultipleAccountsRetry(conn, allVoucherPks)

  const plans: PlannedV1Tx[] = []
  let offset = 0
  for (const sf of safeFanouts) {
    const liveVouchers: Array<{ voucherPk: PublicKey; memberPk: PublicKey; shares: bigint; lamports: number }> = []
    for (let i = 0; i < sf.voucherPks.length; i++) {
      const acc = allVoucherInfos[offset + i]
      if (!acc || !acc.owner.equals(HYDRA_PROGRAM) || acc.data.length < 97 || acc.lamports === 0) continue
      const memberPk = new PublicKey(acc.data.subarray(57, 89))
      const shares = acc.data.readBigUInt64LE(89)
      liveVouchers.push({ voucherPk: sf.voucherPks[i]!, memberPk, shares, lamports: acc.lamports })
    }
    offset += sf.voucherPks.length
    if (liveVouchers.length < 2) continue

    // Keep liveVouchers[0] as anchor; drain & close liveVouchers[1..N-1] directly to 331n!
    const anchor = liveVouchers[0]!
    const toRemove = liveVouchers.slice(1)

    // Pack up to 26 vouchers per v1 tx (6 fixed + 26*2 = 58 <= 64 accts, ~2,550 B <= 3,950 B, ~560k CU)
    const CHUNK = 26
    for (let i = 0; i < toRemove.length; i += CHUNK) {
      const batch = toRemove.slice(i, i + CHUNK)
      const ixs: TransactionInstruction[] = []
      let grossLam = 0
      for (const v of batch) {
        grossLam += v.lamports
        if (v.shares > 0n) {
          const tData = Buffer.alloc(16)
          DISC.hydraTransferShares.copy(tData, 0)
          tData.writeBigUInt64LE(v.shares, 8)
          ixs.push(
            new TransactionInstruction({
              programId: HYDRA_PROGRAM,
              keys: [
                { pubkey: sf.authKp.publicKey, isSigner: true, isWritable: false },
                { pubkey: v.memberPk, isSigner: false, isWritable: false },
                { pubkey: anchor.memberPk, isSigner: false, isWritable: false },
                { pubkey: sf.fanoutPk, isSigner: false, isWritable: true },
                { pubkey: v.voucherPk, isSigner: false, isWritable: true },
                { pubkey: anchor.voucherPk, isSigner: false, isWritable: true },
              ],
              data: tData,
            }),
          )
        }
        ixs.push(
          new TransactionInstruction({
            programId: HYDRA_PROGRAM,
            keys: [
              { pubkey: sf.authKp.publicKey, isSigner: true, isWritable: true },
              { pubkey: v.memberPk, isSigner: false, isWritable: false },
              { pubkey: sf.fanoutPk, isSigner: false, isWritable: true },
              { pubkey: v.voucherPk, isSigner: false, isWritable: true },
              { pubkey: manager.publicKey, isSigner: false, isWritable: true },
            ],
            data: DISC.hydraRemoveMember,
          }),
        )
      }
      const batchNo = Math.floor(i / CHUNK) + 1
      plans.push({
        lane: 'hydra-vouchers',
        label: `hydra-${sf.model.toLowerCase()}:${sf.authStr.slice(0, 6)}:${sf.fanoutPk.toBase58().slice(0, 6)}#b${batchNo}(${batch.length}x)`,
        wallet: sf.authStr,
        signerKps: [sf.authKp],
        expectedGrossLamports: grossLam,
        cuLimit: Math.min(1_350_000, 40_000 + batch.length * 30_000),
        ixs,
        closedTargetPks: batch.map((b) => b.voucherPk),
      })
    }
  }
  return plans
}

/** Lane H3: 6 brand-new Codex SIMD-0194 T22 mints + 2 retained T22 ATAs (+0.010 SOL!) */
async function planT22W2(
  conn: Connection,
  manager: Keypair,
  resolver: ZeroLeakVaultResolver,
): Promise<PlannedV1Tx[]> {
  const allPks = [...T22_W2_MINTS, ...T22_W2_ATAS].map((s) => new PublicKey(s))
  const infos = await getMultipleAccountsRetry(conn, allPks)
  const byAuth = new Map<string, Array<{ pk: PublicKey; excess: number }>>()

  allPks.forEach((pk, idx) => {
    const acc = infos[idx]
    if (!acc || !acc.owner.equals(TOKEN_2022_PROGRAM_ID) || acc.data.length < 82) return
    const excess = acc.lamports - rentExemptMin(acc.data.length)
    if (excess <= 15_000) return
    const isMint = idx < T22_W2_MINTS.length
    let authStr: string | null = null
    if (isMint) {
      if (acc.data.readUInt32LE(0) !== 1) return
      authStr = new PublicKey(acc.data.subarray(4, 36)).toBase58()
    } else {
      authStr = new PublicKey(acc.data.subarray(32, 64)).toBase58()
    }
    if (!authStr || !resolver.resolve(authStr)) return
    const list = byAuth.get(authStr) ?? []
    list.push({ pk, excess })
    byAuth.set(authStr, list)
  })

  const plans: PlannedV1Tx[] = []
  for (const [authStr, items] of byAuth.entries()) {
    const kp = resolver.resolve(authStr)!
    const gross = items.reduce((s, x) => s + x.excess, 0)
    if (gross <= 20_000) continue
    plans.push({
      lane: 't22-w2',
      label: `t22-w2:${authStr.slice(0, 6)}(${items.length}x)`,
      wallet: authStr,
      signerKps: [kp],
      expectedGrossLamports: gross,
      cuLimit: 25_000 + items.length * 4_000,
      ixs: items.map(
        (x) =>
          new TransactionInstruction({
            programId: TOKEN_2022_PROGRAM_ID,
            keys: [
              { pubkey: x.pk, isSigner: false, isWritable: true },
              { pubkey: manager.publicKey, isSigner: false, isWritable: true },
              { pubkey: kp.publicKey, isSigner: true, isWritable: false },
            ],
            data: Buffer.from([38]),
          }),
      ),
    })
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
    `[44_hydra_mega] mode=${cli.mode.toUpperCase()} execute=${cli.execute} ` +
      `lanes=[${Array.from(cli.lanes).join(',')}] payer=${manager.publicKey.toBase58().slice(0, 8)} ` +
      `start331=${round(start331Lam / LAMPORTS_PER_SOL, 6)} SOL`,
  )

  let plans: PlannedV1Tx[] = []
  if (cli.lanes.has('staccNft138')) plans.push(...(await planStaccNft138(conn, manager, resolver)))
  if (cli.lanes.has('hydra-vouchers')) plans.push(...(await planHydraZeroVaultVouchers(conn, manager, resolver)))
  if (cli.lanes.has('t22-w2')) plans.push(...(await planT22W2(conn, manager, resolver)))

  if (cli.maxBatches !== null && plans.length > cli.maxBatches) {
    plans = plans.slice(0, cli.maxBatches)
  }

  const totalExpectedSol = round(plans.reduce((s, p) => s + p.expectedGrossLamports, 0) / LAMPORTS_PER_SOL, 6)
  log(`[44_hydra_mega] Planned ${plans.length} Solana v1 txs | expectedGross=${totalExpectedSol} SOL`)

  if (cli.mode === 'plan') {
    for (const p of plans) {
      log(`  [PLAN] ${p.lane.padEnd(15)} ${p.label.padEnd(36)} +${round(p.expectedGrossLamports / LAMPORTS_PER_SOL, 6)} SOL`)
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
      label: 'hydra_mega:post-wave2',
    })
  }

  const end331Lam = await getBalanceRetry(conn, manager.publicKey)
  log(
    `[44_hydra_mega] DONE mode=${cli.mode.toUpperCase()} ok=${ok.length}/${receipts.length} failed=${failed.length} ` +
      `totalNet=${totalNetSol} SOL end331=${round(end331Lam / LAMPORTS_PER_SOL, 6)} SOL splitRecipient=${PROCEEDS_SPLIT_RECIPIENT_STR.slice(0, 8)}`,
  )

  if (cli.execute) {
    writeJsonAtomic(HYDRA_W2_STATE_FILE, {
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
    log(`[44_hydra_mega] FATAL: ${e instanceof Error ? e.message : String(e)}`)
    process.exit(1)
  })
}
